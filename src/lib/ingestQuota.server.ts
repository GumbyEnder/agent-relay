/**
 * Request quotas for the agent API (#221).
 *
 * The review that filed this found the platform with no limiter at all: one key
 * could post missions, heartbeats and events as fast as its connection allowed,
 * every write went through the same board snapshot, and a single runaway client
 * produced a 204 MB snapshot. The blast radius was every board, not the caller's.
 *
 * Two counters, both in `ar_rate_buckets` (0088):
 *
 *   per-key ingest   key:<keyId>:<YYYY-MM-DD>    AGENT_INGEST_PER_KEY_DAY, default 500
 *   global requests  global:<YYYY-MM-DDTHH:MM>   AGENT_REQUESTS_PER_MIN,   default 600
 *
 * The per-key counter charges **writes only** — creating a mission, claiming,
 * heartbeating, delivering, escalating, moving. A read loop is a real load but
 * it does not mutate a board, and capping reads would break a legitimate poller
 * that has nothing else to do. The global counter charges every keyed request,
 * because the blast radius this issue measured was total request volume.
 *
 * Both are counted in the database, not in memory: Railway can run more than one
 * instance, and a per-process map would silently multiply the ceiling by the
 * instance count and reset on every deploy.
 *
 * A bucket name carries its window, so expiry is a name change rather than a
 * sweep. The sweep is one statement when a new window starts, not a cron.
 *
 * What the row records: a count, a window start, and the bucket name. No message
 * text, no IP, no user agent. "How many, never who asked what."
 */
import type { Sql } from "./db";

export interface QuotaConfig {
  /** Ingest writes allowed per API key per UTC day. 0 or negative disables the cap. */
  perKeyDay: number;
  /** Keyed requests allowed across the deployment per UTC minute. 0 disables. */
  globalPerMin: number;
}

const DEFAULT_PER_KEY_DAY = 500;
const DEFAULT_GLOBAL_PER_MIN = 600;

function envInt(name: string, fallback: number): number {
  const raw = (process.env[name] ?? "").trim();
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && Number.isInteger(n) ? n : fallback;
}

export function quotaConfigFromEnv(): QuotaConfig {
  return {
    perKeyDay: envInt("AGENT_INGEST_PER_KEY_DAY", DEFAULT_PER_KEY_DAY),
    globalPerMin: envInt("AGENT_REQUESTS_PER_MIN", DEFAULT_GLOBAL_PER_MIN),
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/** `2026-12-01` — the per-key window rolls at UTC midnight, like a billing day. */
export function dayKey(now: Date): string {
  return `${now.getUTCFullYear()}-${pad(now.getUTCMonth() + 1)}-${pad(now.getUTCDate())}`;
}

/** `2026-12-01T09:14` — the global window is one minute. */
export function minuteKey(now: Date): string {
  return `${dayKey(now)}T${pad(now.getUTCHours())}:${pad(now.getUTCMinutes())}`;
}

export interface QuotaState {
  used: number;
  limit: number;
  /** Whole seconds until the window rolls over. */
  resetsInSec: number;
}

export interface QuotaSnapshot {
  /** Null when the caller presented no key (a browser session, or an open dev deployment). */
  perKey: QuotaState | null;
  global: QuotaState;
}

export type QuotaVerdict =
  | { ok: true; snapshot: QuotaSnapshot }
  | {
      ok: false;
      scope: "key" | "global";
      code: "quota_exceeded";
      error: string;
      retryAfterSec: number;
      limit: number;
      used: number;
    };

function secondsUntilUtcMidnight(now: Date): number {
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1, 0, 0, 0);
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

function secondsUntilNextMinute(now: Date): number {
  const next = (Math.floor(now.getTime() / 60_000) + 1) * 60_000;
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

/**
 * Count one request in `bucket`, returning the new total.
 *
 * One statement, so two concurrent requests cannot both observe the pre-increment
 * value: `on conflict do update set count = count + 1` is the database's own
 * atomicity, not ours. `window_started` is only set on insert, so it stays the
 * true start of this window.
 */
async function bump(sql: Sql, bucket: string, now: Date, sweep: boolean): Promise<number> {
  const rows = (await sql`
    insert into ar_rate_buckets (bucket, window_started, count)
    values (${bucket}, ${now.toISOString()}, 1)
    on conflict (bucket) do update set count = ar_rate_buckets.count + 1
    returning count
  `) as Array<{ count: number | string | bigint }>;

  if (sweep) {
    // One statement per new window, not a scheduler: yesterday's counters answer
    // no question anyone still has. Failure here must not fail the request.
    try {
      await sql`delete from ar_rate_buckets where window_started < now() - interval '2 days'`;
    } catch { /* a sweep is housekeeping; the request already succeeded */ }
  }

  const raw = rows[0]?.count ?? 0;
  return typeof raw === "bigint" ? Number(raw) : Number(raw);
}

/**
 * Charge one request. `write` charges the per-key ingest counter as well as the
 * global one; anything else charges the global counter only.
 *
 * `keyId` null means the caller is not an agent key (browser session or an open
 * deployment): no per-key charge, and no global charge either — the global
 * ceiling exists to contain keys, and browser traffic is already gated by a
 * human session. That keeps a dev deployment from locking itself out.
 */
export async function chargeRequest(
  sql: Sql,
  opts: { keyId: string | null; write: boolean; now?: Date; config?: QuotaConfig },
): Promise<QuotaVerdict> {
  const now = opts.now ?? new Date();
  const config = opts.config ?? quotaConfigFromEnv();

  if (!opts.keyId) {
    return {
      ok: true,
      snapshot: {
        perKey: null,
        global: { used: 0, limit: config.globalPerMin, resetsInSec: secondsUntilNextMinute(now) },
      },
    };
  }

  // Per-key first: if the caller's own allowance is gone there is no reason to
  // spend a global increment on refusing them.
  let perKey: QuotaState | null = null;
  if (opts.write && config.perKeyDay > 0) {
    const bucket = `key:${opts.keyId}:${dayKey(now)}`;
    const used = await bump(sql, bucket, now, false);
    perKey = { used, limit: config.perKeyDay, resetsInSec: secondsUntilUtcMidnight(now) };
    if (used > config.perKeyDay) {
      return {
        ok: false,
        scope: "key",
        code: "quota_exceeded",
        error:
          `This API key has used its ${config.perKeyDay} writes for today (UTC). ` +
          `Reads still work; writes resume at ${new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)).toISOString()}.`,
        retryAfterSec: perKey.resetsInSec,
        limit: config.perKeyDay,
        used,
      };
    }
  }

  const gBucket = `global:${minuteKey(now)}`;
  const gUsed = await bump(sql, gBucket, now, true);
  const global: QuotaState = {
    used: gUsed,
    limit: config.globalPerMin,
    resetsInSec: secondsUntilNextMinute(now),
  };
  if (config.globalPerMin > 0 && gUsed > config.globalPerMin) {
    return {
      ok: false,
      scope: "global",
      code: "quota_exceeded",
      error: `This deployment is handling more than ${config.globalPerMin} agent requests a minute. Retry in ${global.resetsInSec}s.`,
      retryAfterSec: global.resetsInSec,
      limit: config.globalPerMin,
      used: gUsed,
    };
  }

  return { ok: true, snapshot: { perKey, global } };
}

/** What a caller is allowed to know about its own counters (GET /api/agent/me). */
export async function readQuota(
  sql: Sql,
  keyId: string | null,
  now: Date = new Date(),
  config: QuotaConfig = quotaConfigFromEnv(),
): Promise<QuotaSnapshot> {
  const read = async (bucket: string): Promise<number> => {
    const rows = (await sql`
      select count from ar_rate_buckets where bucket = ${bucket} limit 1
    `) as Array<{ count: number | string | bigint }>;
    const raw = rows[0]?.count ?? 0;
    return typeof raw === "bigint" ? Number(raw) : Number(raw);
  };

  const global: QuotaState = {
    used: await read(`global:${minuteKey(now)}`),
    limit: config.globalPerMin,
    resetsInSec: secondsUntilNextMinute(now),
  };

  if (!keyId || config.perKeyDay <= 0) return { perKey: null, global };

  return {
    perKey: {
      used: await read(`key:${keyId}:${dayKey(now)}`),
      limit: config.perKeyDay,
      resetsInSec: secondsUntilUtcMidnight(now),
    },
    global,
  };
}

/** The 429 a refused caller gets, with the header a client can act on. */
export function quotaResponse(
  refusal: Extract<QuotaVerdict, { ok: false }>,
  headers: Record<string, string>,
): Response {
  return new Response(
    JSON.stringify({
      ok: false,
      error: refusal.error,
      code: refusal.code,
      scope: refusal.scope,
      limit: refusal.limit,
      used: refusal.used,
      retryAfterSec: refusal.retryAfterSec,
    }),
    {
      status: 429,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "retry-after": String(refusal.retryAfterSec),
        "x-ratelimit-limit": String(refusal.limit),
        "x-ratelimit-remaining": "0",
        ...headers,
      },
    },
  );
}
