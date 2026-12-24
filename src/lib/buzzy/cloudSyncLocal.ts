/**
 * The computer's half of "the cloud comes down; this computer stays here" (cloudSync.ts).
 *
 * Runs only in the BeeZilla app on a person's computer (BZ_RUNTIME=local):
 *   - LINK: startLink asks the cloud for a code, the person says yes on the website, and
 *     checkLink collects the key (sealed at rest with userKeys.sealSecret).
 *   - DOWN, BY ITSELF: pullNow brings down every kind in SYNC_KINDS, in order, about once a
 *     minute (ensureCloudPuller). Nothing here is deleted or written over by it: a row the
 *     person changed here since it last came down keeps this computer's version, and the
 *     cloud's waits in buzzy_sync_map.cloud_row until they pick one (resolveConflict).
 *   - UP, ONLY WHEN CHOSEN: pushUnits is the one function that sends anything of the person's
 *     to the cloud. It refuses without `confirm: true`, and is called only by the Push route
 *     (after the Cloud page's question) and by acceptOffer (the person's own press of Yes
 *     under BeeZilla's offer). scripts/test-cloud-sync-guard.mjs keeps it that way. In Lockdown
 *     it sends nothing, asked again before every request.
 */
import { createHash, randomBytes } from "node:crypto";
import { hostname } from "node:os";
import { getSql, type Sql } from "@/lib/db";
import { canSeal, noSealWords, openSecret, sealSecret } from "./userKeys";
import { cleanWhiteboard, getWhiteboard, ownsBoard, saveWhiteboard } from "./whiteboards";
import { saveOrchestrationGraph } from "./graphs";
import { ORCH_SCHEMA } from "./orchestration";
import { plainLine } from "./cloudSyncCloud";
import { CODE_MONKEY, CREATURES, defaultName } from "./agents";
import { LOCKDOWN_CODE, lockdownNow } from "./lockdown";
import {
  COMES_DOWN, KIND, NEVER_OVERWRITTEN, PUSH_CHOICE_PREFIX, PUSH_CUT_SHORT, PUSH_DECLINE, PUSH_NO, PUSH_OFF, PUSH_OFF_THERE,
  PUSH_QUESTION, PUSH_YES, STAYS_HERE, STARTER_SQL, SYNC_KINDS, boardHash, cloudUrl, filesComingDown, filesGoingUp, filesNamed,
  isLocalRuntime, isoOf, jsonOf, keyOf, keyValues, rewriteFiles, rowHash, stableJson, type PushUnitKind, type Row, type SyncKind,
} from "./cloudSync";

type Fetch = typeof fetch;
export interface Deps {
  /** The network (tests hand in a fake that answers as the cloud would). */
  fetch?: Fetch;
  /** Where the cloud is (default: cloudUrl()). */
  cloud?: string | null;
}
export type Refusal = { ok: false; status: number; code: string; error: string };
const refuse = (status: number, code: string, error: string): Refusal => ({ ok: false, status, code, error });

/** How far back each round looks again, for a row the cloud wrote while the last round read. */
const OVERLAP_MS = 60_000;
/** A row that has to wait (its conversation is not here yet, a file failed) gets this many rounds. */
const WAIT_ROUNDS = 3;
/** A round stops here and the next goes on (a first round can have a lot of files to fetch). */
const ROUND_MS = 50_000;
const CALL_MS = 30_000;
const FILE_CALL_MS = 120_000;
/** Rows per push request (the cloud takes up to PUSH_MAX_ROWS, 2000). */
const PUSH_BATCH = 500;

const NOT_LINKED = "This computer isn't linked to a BeeZilla account yet. Link it on the Cloud page.";

// ── Talking to the cloud ───────────────────────────────────────────────────

interface LinkRow {
  user_id: string;
  cloud_url: string;
  device_id: string | null;
  token_sealed: string | null;
  cloud_email: string | null;
  cloud_account: string | null;
  pending_code_sealed: string | null;
  pending_user_code: string | null;
  pending_verify_url: string | null;
  pending_expires_at: unknown;
  linked_at: unknown;
  cursors: unknown;
  last_pull_at: unknown;
  last_pull_ok: boolean | null;
  last_pull_note: string;
  brought_down: number;
}

async function readLink(sql: Sql, userId: string): Promise<LinkRow | null> {
  const rows = await sql<LinkRow>`SELECT * FROM buzzy_sync_link WHERE user_id = ${userId} LIMIT 1`;
  return rows[0] ?? null;
}

async function call(
  deps: Deps,
  base: string,
  path: string,
  o: { method?: string; key?: string | null; json?: unknown; bytes?: Uint8Array; headers?: Record<string, string>; ms?: number; raw?: boolean },
): Promise<{ status: number; body: any; bytes?: Uint8Array; headers?: Headers }> {
  const doFetch = deps.fetch ?? fetch;
  const headers: Record<string, string> = { ...(o.headers ?? {}) };
  if (o.key) headers.authorization = `Bearer ${o.key}`;
  let body: BodyInit | undefined;
  if (o.json !== undefined) { headers["content-type"] = "application/json"; body = JSON.stringify(o.json); }
  if (o.bytes) { headers["content-type"] = "application/octet-stream"; body = o.bytes as unknown as BodyInit; }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), o.ms ?? CALL_MS);
  try {
    const res = await doFetch(base + path, { method: o.method ?? (body ? "POST" : "GET"), headers, body, signal: ctl.signal, redirect: "error" });
    if (o.raw && res.ok) return { status: res.status, body: null, bytes: new Uint8Array(await res.arrayBuffer()), headers: res.headers };
    const parsed = await res.json().catch(() => ({}));
    return { status: res.status, body: parsed, headers: res.headers };
  } catch (e) {
    return { status: 0, body: { ok: false, error: (e as Error)?.name === "AbortError" ? "The cloud took too long to answer." : "The cloud couldn't be reached." } };
  } finally {
    clearTimeout(timer);
  }
}

function linkKey(link: LinkRow | null): string | null {
  return link?.token_sealed ? openSecret(link.token_sealed) : null;
}

/** The cloud said this computer's key is no longer good (unlinked on the website). */
async function forgetKey(sql: Sql, userId: string, note: string): Promise<void> {
  await sql`
    UPDATE buzzy_sync_link SET token_sealed = NULL, device_id = NULL, last_pull_ok = false, last_pull_note = ${note}, updated_at = now()
    WHERE user_id = ${userId}`;
}

// ── Linking ────────────────────────────────────────────────────────────────

/** This computer's name, as the website lists it ("Sam's MacBook"). */
function computerName(raw?: unknown): string {
  const given = plainLine(raw).slice(0, 80);
  if (given) return given;
  try { return hostname().replace(/\.local$/i, "").slice(0, 80) || "This computer"; } catch { return "This computer"; }
}

export async function startLink(sql: Sql, userId: string, deps: Deps = {}, name?: unknown) {
  if (!isLocalRuntime() && !deps.cloud) return refuse(409, "not_local", "This is the cloud itself: link a computer from the BeeZilla app on it.");
  const base = deps.cloud !== undefined ? deps.cloud : cloudUrl();
  if (!base) return refuse(500, "no_cloud", "This computer doesn't know where BeeZilla's cloud is (BZ_SYNC_CLOUD_URL).");
  const link = await readLink(sql, userId);
  if (linkKey(link)) return refuse(409, "already_linked", `This computer is already linked${link?.cloud_email ? " to " + link.cloud_email : ""}.`);
  // Linking ends with a key kept here: with nothing to lock it with, the cloud is asked for nothing.
  if (!canSeal()) return refuse(409, "no_seal_secret", noSealWords());
  const r = await call(deps, base, "/api/buzzy/sync/device/start", { json: { name: computerName(name) } });
  if (r.status !== 200 || !r.body?.ok) return refuse(r.status || 502, r.body?.code || "cloud_unreachable", r.body?.error || "The cloud couldn't be reached.");
  const { deviceCode, userCode, verifyUrl, expiresIn } = r.body as { deviceCode: string; userCode: string; verifyUrl: string; expiresIn: number };
  await sql`
    INSERT INTO buzzy_sync_link (user_id, cloud_url, pending_code_sealed, pending_user_code, pending_verify_url, pending_expires_at)
    VALUES (${userId}, ${base}, ${sealSecret(deviceCode)}, ${userCode}, ${verifyUrl}, now() + ${Number(expiresIn) || 600}::int * interval '1 second')
    ON CONFLICT (user_id) DO UPDATE SET cloud_url = EXCLUDED.cloud_url, pending_code_sealed = EXCLUDED.pending_code_sealed,
      pending_user_code = EXCLUDED.pending_user_code, pending_verify_url = EXCLUDED.pending_verify_url,
      pending_expires_at = EXCLUDED.pending_expires_at, updated_at = now()`;
  return { ok: true as const, userCode, verifyUrl, expiresIn };
}

/** Did the person say yes on the website? Collects the key once they have. */
export async function checkLink(sql: Sql, userId: string, deps: Deps = {}) {
  const link = await readLink(sql, userId);
  if (linkKey(link)) return { ok: true as const, linked: true, email: link!.cloud_email };
  const deviceCode = link?.pending_code_sealed ? openSecret(link.pending_code_sealed) : null;
  if (!link || !deviceCode) return { ok: true as const, linked: false, waiting: false };
  // The cloud hands the key over once, so it is not asked for until it can be kept.
  if (!canSeal()) return { ok: true as const, linked: false, waiting: false, note: noSealWords() };
  const r = await call(deps, link.cloud_url, "/api/buzzy/sync/device/key", { json: { deviceCode } });
  if (r.status === 428) return { ok: true as const, linked: false, waiting: true };
  if (r.status !== 200 || !r.body?.ok) {
    if (r.status === 0) return { ok: true as const, linked: false, waiting: true, note: r.body?.error };
    await sql`UPDATE buzzy_sync_link SET pending_code_sealed = NULL, pending_user_code = NULL, pending_verify_url = NULL, updated_at = now() WHERE user_id = ${userId}`;
    return { ok: true as const, linked: false, waiting: false, note: r.body?.error || "Linking didn't finish. Try again." };
  }
  const { key, deviceId, email, account } = r.body as { key: string; deviceId: string; email: string | null; account: string };
  // Linked to a different account than before: what this computer knew about the old one's
  // rows means nothing for the new one, so it starts again (nothing here is removed).
  if (link.cloud_account && account && link.cloud_account !== account) {
    await sql`DELETE FROM buzzy_sync_map WHERE user_id = ${userId}`;
    await sql`UPDATE buzzy_sync_link SET cursors = '{}'::jsonb WHERE user_id = ${userId}`;
  }
  await sql`
    UPDATE buzzy_sync_link SET token_sealed = ${sealSecret(key)}, device_id = ${deviceId}, cloud_email = ${email},
      cloud_account = ${account ?? null}, linked_at = now(), pending_code_sealed = NULL, pending_user_code = NULL,
      pending_verify_url = NULL, pending_expires_at = NULL, last_pull_note = '', updated_at = now()
    WHERE user_id = ${userId}`;
  return { ok: true as const, linked: true, email };
}

/** Unlink this computer. Everything on it stays on it; nothing more comes down. */
export async function unlink(sql: Sql, userId: string, deps: Deps = {}) {
  const link = await readLink(sql, userId);
  const key = linkKey(link);
  if (link && key) {
    const r = await call(deps, link.cloud_url, "/api/buzzy/sync/device/unlink", { method: "POST", key, json: {} });
    if (!(r.status >= 200 && r.status < 300 && r.body?.ok === true) && !(r.status === 401 && r.body?.code === "unlinked"))
      return refuse(503, "unlink_failed", "Unlinking is not finished. The cloud could not confirm it. Please try again.");
  } else if (link?.device_id) {
    return refuse(503, "unlink_failed", "Unlinking is not finished. Unlink this computer on the website.");
  }
  await sql`
    UPDATE buzzy_sync_link SET token_sealed = NULL, device_id = NULL, pending_code_sealed = NULL, pending_user_code = NULL,
      pending_verify_url = NULL, last_pull_note = 'Unlinked.', updated_at = now()
    WHERE user_id = ${userId}`;
  return { ok: true as const };
}

// ── Pairing rows across the two sides ──────────────────────────────────────

interface MapRow { kind: string; local_key: string; cloud_key: string; origin: "cloud" | "here"; cloud_stamp: string | null; local_hash: string | null; state: "same" | "both_changed"; cloud_row: unknown; synced_at?: string | Date | null }

async function mapByCloud(sql: Sql, userId: string, kind: string, cloudKey: string): Promise<MapRow | null> {
  const rows = await sql<MapRow>`SELECT * FROM buzzy_sync_map WHERE user_id = ${userId} AND kind = ${kind} AND cloud_key = ${cloudKey} LIMIT 1`;
  return rows[0] ?? null;
}
async function mapByLocal(sql: Sql, userId: string, kind: string, localKey: string): Promise<MapRow | null> {
  const rows = await sql<MapRow>`SELECT * FROM buzzy_sync_map WHERE user_id = ${userId} AND kind = ${kind} AND local_key = ${localKey} LIMIT 1`;
  return rows[0] ?? null;
}
async function saveMap(
  sql: Sql, userId: string, kind: string, localKey: string, cloudKey: string,
  o: {
    origin: "cloud" | "here"; stamp: string | null; hash: string | null; state?: "same" | "both_changed"; cloudRow?: unknown;
    /** When it was last the same as the cloud's (now, unless given): changedQuietly counts from it. */
    syncedAt?: string | null;
  },
): Promise<void> {
  const cloudRow = o.cloudRow === undefined ? null : JSON.stringify(o.cloudRow);
  await sql`
    INSERT INTO buzzy_sync_map (user_id, kind, local_key, cloud_key, origin, cloud_stamp, local_hash, state, cloud_row, synced_at)
    VALUES (${userId}, ${kind}, ${localKey}, ${cloudKey}, ${o.origin}, ${o.stamp}, ${o.hash}, ${o.state ?? "same"}, ${cloudRow}::jsonb,
      COALESCE(${o.syncedAt ?? null}::timestamptz, now()))
    ON CONFLICT (user_id, kind, local_key) DO UPDATE SET cloud_key = EXCLUDED.cloud_key, cloud_stamp = EXCLUDED.cloud_stamp,
      local_hash = EXCLUDED.local_hash, state = EXCLUDED.state, cloud_row = EXCLUDED.cloud_row, synced_at = EXCLUDED.synced_at`;
}
/** The cloud changed something that was changed here too: keep its copy beside this one. */
async function keepCloudCopy(sql: Sql, userId: string, kind: string, localKey: string, cloudKey: string, stamp: string, row: unknown, prior: MapRow | null, hash: string | null) {
  await saveMap(sql, userId, kind, localKey, cloudKey, {
    origin: prior?.origin ?? "cloud", stamp, hash: prior?.local_hash ?? hash, state: "both_changed", cloudRow: row,
  });
}

/** A time as milliseconds (NaN when there is none, so it is never later than anything). */
function msOf(v: unknown): number {
  const iso = isoOf(v);
  return iso ? Date.parse(iso) : NaN;
}
/**
 * Changed here since it was last the same as the cloud's, in columns the row's hash leaves out
 * (the summariser's summary). Both times are this computer's own: a pull writes the cloud's
 * summary time but never the quiet one, so a summary that came down is not taken for one made here.
 */
function changedQuietly(k: SyncKind, row: Row, m: MapRow | null | undefined): boolean {
  if (!k.quietAt || !k.autoAt || !m || m.state !== "same") return false;
  const synced = msOf(m.synced_at);
  return msOf(row[k.quietAt]) > synced && msOf(row[k.autoAt]) > synced;
}
/** The summariser here wrote a later summary than the one coming down (or the cloud has none). */
function summaryNewerHere(k: SyncKind, here: Row, values: Row): boolean {
  if (!k.autoAt) return false;
  const h = msOf(here[k.autoAt]);
  const v = msOf(values[k.autoAt]);
  return !Number.isNaN(h) && (Number.isNaN(v) || h > v);
}
/** The cloud's summariser wrote a later summary than the one here (or there is none here). */
function summaryNewerInCloud(k: SyncKind, here: Row, values: Row): boolean {
  if (!k.autoAt) return false;
  const h = msOf(here[k.autoAt]);
  const v = msOf(values[k.autoAt]);
  return !Number.isNaN(v) && (Number.isNaN(h) || v > h);
}
/**
 * A "last the same" time just before the summary kept here was written (never later than the one
 * the pair had), so changedQuietly still finds it and the next push sends it.
 */
function beforeHere(k: SyncKind, here: Row, m: MapRow): string | null {
  const times = [msOf(m.synced_at)];
  if (k.quietAt) times.push(msOf(here[k.quietAt]) - 1);
  if (k.autoAt) times.push(msOf(here[k.autoAt]) - 1);
  const valid = times.filter((t) => !Number.isNaN(t));
  return valid.length ? new Date(Math.min(...valid)).toISOString() : null;
}
/** Only these columns of a row (updateHere leaves alone what is not there). */
function only(values: Row, cols: readonly string[]): Row {
  const out: Row = {};
  for (const c of cols) if (values[c] !== undefined) out[c] = values[c];
  return out;
}
/** A row without these columns (updateHere leaves them as they are here). */
function without(values: Row, cols: readonly string[]): Row {
  const out: Row = { ...values };
  for (const c of cols) delete out[c];
  return out;
}

// ── Starter agents: the same helpers on both sides, paired, never doubled ──

/** A starter agent as BeeZilla hands it out (agents.ts ensureSeeded), before anyone changed it. */
function starterAsGiven(starter: string): Row | null {
  if (starter === "code-monkey") {
    return { creature: CODE_MONKEY.creature, look: "", name: CODE_MONKEY.name, color: CODE_MONKEY.color, size: CODE_MONKEY.size,
      role: CODE_MONKEY.role, instructions: "", face: "", colony_id: null, domains: CODE_MONKEY.domains };
  }
  if (starter === "bunny") {
    return { creature: "bunny", look: "", name: defaultName("bunny", ""), color: CREATURES.find((c) => c.id === "bunny")?.color ?? "",
      size: "m", role: "", instructions: "", face: "", colony_id: null, domains: [] };
  }
  return null;
}
/** Still exactly as it was given: nobody made it theirs yet. */
export function untouchedStarter(starter: unknown, row: Row): boolean {
  const given = typeof starter === "string" ? starterAsGiven(starter) : null;
  return !!given && rowHash(KIND.agent!, row) === rowHash(KIND.agent!, given);
}
async function starterHere(sql: Sql, userId: string, starter: string): Promise<Row | null> {
  const rows = await sql.query<Row>(`SELECT t.* FROM buzzy_agents t WHERE t.user_id = $1 AND (${STARTER_SQL}) = $2 LIMIT 1`, [userId, starter]);
  return rows[0] ?? null;
}

/** Keys of a kind that differ between the two sides (a paired starter agent), both ways. */
interface Ids { down: Map<string, string>; up: Map<string, string> }
async function pairedIds(sql: Sql, userId: string, kind: string): Promise<Ids> {
  const rows = await sql<{ local_key: string; cloud_key: string }>`
    SELECT local_key, cloud_key FROM buzzy_sync_map WHERE user_id = ${userId} AND kind = ${kind} AND local_key <> cloud_key`;
  const ids: Ids = { down: new Map(), up: new Map() };
  for (const r of rows) {
    const l = keyValues(r.local_key)[0];
    const c = keyValues(r.cloud_key)[0];
    if (l && c) { ids.down.set(c, l); ids.up.set(l, c); }
  }
  return ids;
}

/** Files: the cloud's number → this computer's, for every file in both places. */
async function fileNumbers(sql: Sql, userId: string): Promise<{ down: Map<number, number>; up: Map<number, number> }> {
  const rows = await sql<{ local_key: string; cloud_key: string }>`
    SELECT local_key, cloud_key FROM buzzy_sync_map WHERE user_id = ${userId} AND kind = 'file'`;
  const down = new Map<number, number>();
  const up = new Map<number, number>();
  for (const r of rows) {
    const l = Number(keyValues(r.local_key)[0]);
    const c = Number(keyValues(r.cloud_key)[0]);
    if (l && c) { down.set(c, l); up.set(l, c); }
  }
  return { down, up };
}

// ── Reading and writing a row here ─────────────────────────────────────────

function ownHere(k: SyncKind, param: number): string {
  return k.owned ? `t.user_id = $${param}` : k.owner!.replace("$1", `$${param}`);
}

async function readHere(sql: Sql, userId: string, k: SyncKind, key: (string | null)[]): Promise<Row | null> {
  const where = k.key.map((c, i) => `t.${c}::text = $${i + 1}`).join(" AND ");
  // Not `k.where`: that says what comes down; a row here is here whatever it says.
  const rows = await sql.query<Row>(
    `SELECT t.* FROM ${k.table} t WHERE ${where} AND ${ownHere(k, k.key.length + 1)} LIMIT 1`,
    [...key, userId],
  );
  return rows[0] ?? null;
}

function param(k: SyncKind, col: string, v: unknown, i: number): { sql: string; value: unknown } {
  if (k.json?.includes(col)) return { sql: `$${i}::jsonb`, value: v === undefined ? null : JSON.stringify(jsonOf(v) ?? null) };
  if (k.times?.includes(col)) return { sql: `$${i}::timestamptz`, value: isoOf(v) };
  return { sql: `$${i}`, value: v === undefined ? null : v };
}

/** A new row here, as it came down: the row as written, or null when the key is already taken here. */
async function insertHere(sql: Sql, userId: string, k: SyncKind, key: (string | null)[], values: Row): Promise<Row | null> {
  const cols: string[] = [];
  const marks: string[] = [];
  const params: unknown[] = [];
  const add = (col: string, v: unknown) => {
    const p = param(k, col, v, params.length + 1);
    cols.push(col); marks.push(p.sql); params.push(p.value);
  };
  if (k.owned) add("user_id", userId);
  k.key.forEach((c, i) => add(c, key[i]));
  // A column the cloud did not send (a cloud older than this computer) is left to the table's default.
  for (const c of k.columns) if (values[c] !== undefined && (values[c] !== null || !ALWAYS_SET.has(c))) add(c, values[c]);
  const made = await sql.query<Row>(
    `INSERT INTO ${k.table} AS t (${cols.join(", ")}) VALUES (${marks.join(", ")}) ON CONFLICT (${k.pk.join(", ")}) DO NOTHING RETURNING t.*`,
    params,
  );
  return made[0] ?? null;
}
const ALWAYS_SET = new Set(["created_at", "updated_at", "added_at", "placed_at"]);

/**
 * The cloud's version of a row, over the one here (only ever when it was not changed here).
 * `still`: the row as it was read when that was decided. The write happens only if the row is
 * still exactly that, checked by the same statement, so an edit made here a moment before is
 * never written over (false: it changed; the caller keeps the cloud's copy beside it instead).
 */
async function updateHere(sql: Sql, userId: string, k: SyncKind, key: (string | null)[], values: Row, still?: Row): Promise<Row | null> {
  const sets: string[] = [];
  const params: unknown[] = [];
  for (const c of k.columns) {
    if (values[c] === undefined || k.keepHere?.includes(c)) continue;
    const p = param(k, c, values[c], params.length + 1);
    params.push(p.value);
    sets.push(k.latest?.includes(c) ? `${c} = GREATEST(t.${c}, ${p.sql})` : `${c} = ${p.sql}`);
  }
  if (!sets.length) return readHere(sql, userId, k, key);
  const where = k.key.map((c, i) => `t.${c}::text = $${params.length + i + 1}`).join(" AND ");
  params.push(...key, userId);
  const conds = [where, ownHere(k, params.length)];
  if (still) {
    for (const c of [...(k.edits ?? k.columns), ...(k.laterEdits ?? [])]) {
      // An empty JSON column is SQL NULL, which is not the JSON value null: comparing the two
      // would say the row changed here when it did not.
      if (k.json?.includes(c) && jsonOf(still[c]) === null) conds.push(`(t.${c} IS NULL OR t.${c}::jsonb = 'null'::jsonb)`);
      else if (k.json?.includes(c)) { params.push(JSON.stringify(jsonOf(still[c]))); conds.push(`t.${c}::jsonb IS NOT DISTINCT FROM $${params.length}::jsonb`); }
      else if (k.times?.includes(c)) { params.push(isoOf(still[c])); conds.push(`date_trunc('milliseconds', t.${c}) IS NOT DISTINCT FROM date_trunc('milliseconds', $${params.length}::timestamptz)`); }
      else { params.push(still[c] === undefined ? null : still[c]); conds.push(`t.${c} IS NOT DISTINCT FROM $${params.length}`); }
    }
  }
  // The row as this statement left it: the baseline for "changed here since", taken in the same
  // breath as the write (a re-read could already hold an edit that never reached the cloud).
  const done = await sql.query<Row>(`UPDATE ${k.table} t SET ${sets.join(", ")} WHERE ${conds.join(" AND ")} RETURNING t.*`, params);
  return done[0] ?? null;
}

// ── Coming down ────────────────────────────────────────────────────────────

type Outcome = "added" | "updated" | "same" | "conflict" | "skipped" | "removed_here" | "wait";

interface Round {
  sql: Sql;
  userId: string;
  deps: Deps;
  base: string;
  key: string;
  files: { down: Map<number, number>; up: Map<number, number> };
  /** Agents whose key differs here (paired starters). */
  agents: Ids;
  count: Record<Outcome, number>;
}

const swapDown = (round: Round) => (text: string) => filesComingDown(text, (c) => round.files.down.get(c) ?? null);

/** The row's values as they will be kept here: files renamed to this computer's numbers. */
function valuesHere(round: Round, k: SyncKind, row: Row): Row {
  const out: Row = {};
  const swap = swapDown(round);
  for (const c of k.columns) {
    let v = row[c];
    if (k.json?.includes(c)) v = rewriteFiles(jsonOf(v), swap);
    else if (typeof v === "string") v = swap(v);
    if (k.refs?.[c] === "agent" && typeof v === "string") v = round.agents.down.get(v) ?? v;
    out[c] = v;
  }
  return out;
}

async function applyRow(round: Round, k: SyncKind, row: Row): Promise<Outcome> {
  if (k.kind === "file") return applyFile(round, row);
  if (k.kind === "board") return applyBoard(round, row);
  if (k.kind === "orchestration") return applyOrchestration(round, row);
  if (k.kind === "memory") return applyMemory(round, row);
  if (k.kind === "message") return applyMessage(round, row);
  return applyGeneric(round, k, row);
}

async function conversationHere(round: Round, sessionId: unknown): Promise<boolean> {
  if (typeof sessionId !== "string" || !sessionId) return true;
  const rows = await round.sql`SELECT 1 FROM buzzy_sessions WHERE id = ${sessionId} AND user_id = ${round.userId} LIMIT 1`;
  return rows.length > 0;
}

/**
 * What a row hangs off (its conversation, its document, its file) is not here. Removed here
 * (it came down once): the row is left out on purpose. Not come down yet (it reached the cloud
 * after this round read its kind): the row waits for the next round, never skipped for good.
 */
async function parentMissing(round: Round, kind: string, cloudKey: string): Promise<Outcome> {
  return (await mapByCloud(round.sql, round.userId, kind, cloudKey)) ? "skipped" : "wait";
}

/**
 * Changed on both sides, where at most one side's new name was typed by the person. A name typed
 * on one side beats the summariser's new name on the other, when nothing else differs. Where
 * nobody typed a name (title_custom is false on both), a pin (or another change) on one side and
 * the summariser's new name on the other do not clash; when both summarisers renamed it, the
 * name from the newer summary stays. Null: a real clash (the caller keeps the cloud's copy beside it).
 */
async function mergeAutoNames(sql: Sql, userId: string, k: SyncKind, map: MapRow, cloudKey: string, stamp: string, values: Row, here: Row): Promise<Outcome | null> {
  const at = k.autoAt;
  const auto = k.auto;
  if (!at || !auto || map.state !== "same" || !k.columns.includes("title_custom")) return null;
  const key = keyValues(map.local_key);
  const latest = k.latest ?? [];
  const renamedHere = changedQuietly(k, here, map); // this computer's summariser wrote since they were last the same
  const keepHere = summaryNewerHere(k, here, values);
  const save = (hash: string | null, syncedAt?: string | null) =>
    saveMap(sql, userId, k.kind, map.local_key, cloudKey, { origin: map.origin, stamp, hash, ...(syncedAt !== undefined ? { syncedAt } : {}) });

  // A name typed in the cloud, while the name here came from the summariser (or did not change),
  // and nothing else differs: the typed name comes down. A summary written here after the
  // cloud's stays, and still goes up.
  if (here.title_custom === false && values.title_custom === true && rowHash(k, { ...here, title: values.title }) === rowHash(k, values)) {
    if (!(await updateHere(sql, userId, k, key, keepHere ? without(values, auto) : values, here))) return null;
    await save(rowHash(k, values), keepHere ? beforeHere(k, here, map) : undefined);
    return "updated";
  }
  // A name typed here, while the cloud's summariser renamed it to another name, and nothing else
  // differs: the name typed here stays and still goes up; the cloud's summary comes down unless
  // the one here is newer. (The very name the summariser chose, typed here: sameChangeBothSides.)
  if (here.title_custom === true && values.title_custom === false && here.title !== values.title &&
    rowHash(k, { ...values, title: here.title }) === rowHash(k, here)) {
    if (!(await updateHere(sql, userId, k, key, without(values, ["title", "title_custom", ...(keepHere ? auto : [])]), here))) return null;
    await save(rowHash(k, values), keepHere ? beforeHere(k, here, map) : undefined);
    return "updated";
  }
  if (here.title_custom !== false || values.title_custom !== false) return null;

  // Only the cloud's summariser renamed it (something else changed here, such as a pin): its name
  // and summary come down, and what changed here still waits to go up.
  if (rowHash(k, { ...values, title: here.title }) === map.local_hash && summaryNewerInCloud(k, here, values)) {
    if (!(await updateHere(sql, userId, k, key, only(values, ["title", "title_custom", ...auto, ...latest]), here))) return null;
    await save(rowHash(k, values));
    return "updated";
  }
  // Only this computer's summariser renamed it (the cloud changed something else, such as a pin):
  // that comes down, and the name made here still waits to go up.
  if (rowHash(k, { ...here, title: values.title }) === map.local_hash && renamedHere) {
    if (!(await updateHere(sql, userId, k, key, without(values, ["title", "title_custom", ...(keepHere ? auto : [])]), here))) return null;
    await save(rowHash(k, values), keepHere ? beforeHere(k, here, map) : undefined);
    return "updated";
  }
  // Both summarisers renamed it, and nothing else differs: the name from the newer summary stays.
  if (rowHash(k, { ...values, title: here.title }) === rowHash(k, here) && renamedHere && !Number.isNaN(msOf(values[at]))) {
    if (!keepHere) {
      const after = await updateHere(sql, userId, k, key, values, here);
      if (!after) return null;
      await save(rowHash(k, after));
      return "updated";
    }
    if (!(await updateHere(sql, userId, k, key, without(values, ["title", "title_custom", ...auto]), here))) return null;
    await save(rowHash(k, values), beforeHere(k, here, map));
    return "updated";
  }
  return null;
}

/**
 * Changed on both sides in the same way since they were last the same: the same name typed on
 * both, or the conversation pinned on both a few seconds apart (a pin's time is only when each
 * side pressed it). Nothing clashes: the cloud's copy comes down, its pin time with it, and a
 * summary written here after the cloud's stays and still goes up. Null: they differ in something
 * the person changed (the caller keeps the cloud's copy beside it).
 */
async function sameChangeBothSides(sql: Sql, userId: string, k: SyncKind, map: MapRow, cloudKey: string, stamp: string, values: Row, here: Row): Promise<Outcome | null> {
  if (map.state !== "same") return null;
  const pinTimes = (k.laterEdits ?? []).filter((c) => k.times?.includes(c) && here[c] != null && values[c] != null);
  if (rowHash(k, { ...here, ...only(values, pinTimes) }) !== rowHash(k, values)) return null;
  const keep = summaryNewerHere(k, here, values);
  // The person typed here the very name the cloud's summariser chose: it stays typed here, and
  // the map keeps the hash it had, so it is still "changed here" and the next push takes the
  // typed mark up (then the cloud's summariser leaves the name alone too).
  const typedHere = here.title_custom === true && values.title_custom !== true;
  const down = keep ? without(values, k.auto ?? []) : values;
  const after = await updateHere(sql, userId, k, keyValues(map.local_key), typedHere ? { ...down, title_custom: true } : down, here);
  if (!after) return null;
  await saveMap(sql, userId, k.kind, map.local_key, cloudKey, {
    origin: map.origin, stamp, hash: typedHere ? map.local_hash : rowHash(k, after), ...(keep ? { syncedAt: beforeHere(k, here, map) } : {}),
  });
  return "updated";
}

async function applyGeneric(round: Round, k: SyncKind, row: Row): Promise<Outcome> {
  const { sql, userId } = round;
  const cloudKeyVals = k.key.map((c) => (row[c] === null || row[c] === undefined ? null : String(row[c])));
  const localKeyVals = [...cloudKeyVals];
  for (const c of k.fileKey ?? []) {
    const i = k.key.indexOf(c);
    const local = round.files.down.get(Number(cloudKeyVals[i]));
    if (!local) return "wait"; // its file has not come down yet (the next round brings it)
    localKeyVals[i] = String(local);
  }
  if (k.kind === "chat_picture" && !(await conversationHere(round, row.session_id))) {
    return parentMissing(round, "conversation", keyOf([row.session_id]));
  }
  if (k.kind === "document_version") {
    const doc = await sql`SELECT 1 FROM buzzy_documents WHERE id = ${String(row.doc_id)} AND user_id = ${userId} LIMIT 1`;
    if (!doc.length) return parentMissing(round, "document", keyOf([row.doc_id]));
  }
  const cloudKey = keyOf(cloudKeyVals);
  const localKey = keyOf(localKeyVals);
  const stamp = String(row._stamp);
  const values = valuesHere(round, k, row);
  const map = await mapByCloud(sql, userId, k.kind, cloudKey);
  if (map && map.cloud_stamp === stamp) return "same";
  if (k.kind === "agent" && !map && typeof row._starter === "string") {
    const paired = await pairStarter(round, row._starter, cloudKeyVals[0]!, cloudKey, stamp, values);
    if (paired) return paired;
  }
  const here = await readHere(sql, userId, k, keyValues(map?.local_key ?? localKey));
  if (map) {
    if (!here) { await saveMap(sql, userId, k.kind, map.local_key, cloudKey, { origin: map.origin, stamp, hash: map.local_hash }); return "removed_here"; }
    if (k.appendOnly) { await saveMap(sql, userId, k.kind, map.local_key, cloudKey, { origin: map.origin, stamp, hash: map.local_hash }); return "same"; }
    if (map.state === "both_changed" || rowHash(k, here) !== map.local_hash) {
      // Changed here, while in the cloud only BeeZilla's own columns changed (the summariser):
      // nothing clashes. Those come down, and what the person changed here still waits to go up
      // (the map keeps the hash it had, so it is still "changed here").
      // A summary written here after the cloud's stays here (and still goes up: see beforeHere).
      if (map.state === "same" && k.auto && rowHash(k, values) === map.local_hash) {
        const keep = summaryNewerHere(k, here, values);
        const merged = await updateHere(sql, userId, k, keyValues(map.local_key), only(values, [...(keep ? [] : k.auto), ...(k.latest ?? [])]), here);
        if (merged) {
          await saveMap(sql, userId, k.kind, map.local_key, cloudKey, {
            origin: map.origin, stamp, hash: map.local_hash, ...(keep ? { syncedAt: beforeHere(k, here, map) } : {}),
          });
          return "updated";
        }
      }
      const named = await mergeAutoNames(sql, userId, k, map, cloudKey, stamp, values, here);
      if (named) return named;
      const alike = await sameChangeBothSides(sql, userId, k, map, cloudKey, stamp, values, here);
      if (alike) return alike;
      await keepCloudCopy(sql, userId, k.kind, map.local_key, cloudKey, stamp, values, map, rowHash(k, here));
      return "conflict";
    }
    // Not changed here by the person. A summary written here after the cloud's stays, and goes up.
    const newer = summaryNewerHere(k, here, values);
    const after = await updateHere(sql, userId, k, keyValues(map.local_key), newer ? without(values, k.auto ?? []) : values, here);
    if (!after) {
      // Changed here in the moment between reading it and writing: it stays, the cloud's waits.
      await keepCloudCopy(sql, userId, k.kind, map.local_key, cloudKey, stamp, values, map, map.local_hash);
      return "conflict";
    }
    await saveMap(sql, userId, k.kind, map.local_key, cloudKey, {
      origin: map.origin, stamp, hash: rowHash(k, after), ...(newer ? { syncedAt: beforeHere(k, here, map) } : {}),
    });
    return "updated";
  }
  if (here && k.kind === "brain_place" && here.placed_by === "auto") {
    // Where the person filed it themselves (in the cloud) beats where the tidy put it here.
    const after = await updateHere(sql, userId, k, localKeyVals, values, here);
    if (!after) return "wait";
    await saveMap(sql, userId, k.kind, localKey, cloudKey, { origin: "cloud", stamp, hash: rowHash(k, after) });
    return "updated";
  }
  if (here) {
    // Here already by the same key (a folder of the same name), never paired: the same, or both changed.
    const same = rowHash(k, here) === rowHash(k, values);
    await saveMap(sql, userId, k.kind, localKey, cloudKey, {
      origin: "cloud", stamp, hash: rowHash(k, here), ...(same ? {} : { state: "both_changed" as const, cloudRow: values }),
    });
    return same ? "same" : "conflict";
  }
  // The key is taken. Made here by this person a moment ago: the next round looks again and pairs
  // it. Another person's row on this computer: left out (it is never theirs to write over).
  const made = await insertHere(sql, userId, k, localKeyVals, values);
  if (!made) return (await readHere(sql, userId, k, localKeyVals)) ? "wait" : "skipped";
  await saveMap(sql, userId, k.kind, localKey, cloudKey, { origin: "cloud", stamp, hash: rowHash(k, made) });
  return "added";
}

/**
 * The cloud's Code Monkey (or bunny) meets this computer's: the same helper, given once on each
 * side with its own id. They are paired rather than doubled. Untouched here: the cloud's version
 * is taken. Untouched in the cloud: this computer's stays (and counts as changed here). Changed
 * on both: the person picks, like anything else. Never given here: the cloud's comes down, with
 * the marker that stops this computer giving a second one. Null: not a starter to pair.
 */
async function pairStarter(round: Round, starter: string, cloudId: string, cloudKey: string, stamp: string, values: Row): Promise<Outcome | null> {
  const { sql, userId } = round;
  const k = KIND.agent!;
  const mine = await starterHere(sql, userId, starter);
  if (!mine) {
    // Never given here: the cloud's comes down as itself, and its marker with it, so this
    // computer knows it has its starter and never gives a second one.
    if (starter === "code-monkey") await sql`INSERT INTO buzzy_agent_starters (user_id, starter, agent_id) VALUES (${userId}, 'code-monkey', ${cloudId}) ON CONFLICT DO NOTHING`;
    if (starter === "bunny") await sql`INSERT INTO buzzy_agent_seed (user_id, agent_id) VALUES (${userId}, ${cloudId}) ON CONFLICT DO NOTHING`;
    return null;
  }
  const localId = String(mine.id);
  if (await mapByLocal(sql, userId, "agent", keyOf([localId]))) return null;
  const remember = () => { if (localId !== cloudId) { round.agents.down.set(cloudId, localId); round.agents.up.set(localId, cloudId); } };
  const localKey = keyOf([localId]);
  const mineHash = rowHash(k, mine);
  if (mineHash === rowHash(k, values)) {
    await saveMap(sql, userId, "agent", localKey, cloudKey, { origin: "cloud", stamp, hash: mineHash });
    remember();
    return "same";
  }
  if (untouchedStarter(starter, mine)) {
    const { created_at: _keep, ...rest } = values; // this computer's own seeding time stays
    const after = await updateHere(sql, userId, k, [localId], rest, mine);
    if (!after) return "wait"; // changed this very moment: next round
    await saveMap(sql, userId, "agent", localKey, cloudKey, { origin: "cloud", stamp, hash: rowHash(k, after) });
    remember();
    return "updated";
  }
  if (untouchedStarter(starter, values)) {
    await saveMap(sql, userId, "agent", localKey, cloudKey, { origin: "cloud", stamp, hash: rowHash(k, values) });
    remember();
    return "same";
  }
  await saveMap(sql, userId, "agent", localKey, cloudKey, { origin: "cloud", stamp, hash: rowHash(k, values), state: "both_changed", cloudRow: values });
  remember();
  return "conflict";
}

async function applyMessage(round: Round, row: Row): Promise<Outcome> {
  const { sql, userId } = round;
  const cloudKey = keyOf([row.id]);
  if (await mapByCloud(sql, userId, "message", cloudKey)) return "same";
  // A conversation removed here (or never let in) doesn't get its messages back.
  if (!(await conversationHere(round, row.session_id))) return parentMissing(round, "conversation", keyOf([row.session_id]));
  const content = swapDown(round)(String(row.content ?? ""));
  const made = await sql<{ id: number }>`
    INSERT INTO buzzy_chat_messages (user_id, job_id, session_id, role, content, model, created_at)
    VALUES (${userId}, ${(row.job_id as string) ?? null}, ${(row.session_id as string) ?? null}, ${String(row.role)}, ${content},
            ${(row.model as string) ?? null}, COALESCE(${isoOf(row.created_at)}::timestamptz, now()))
    RETURNING id`;
  await saveMap(sql, userId, "message", keyOf([made[0]!.id]), cloudKey, { origin: "cloud", stamp: String(row._stamp), hash: null });
  return "added";
}

async function applyMemory(round: Round, row: Row): Promise<Outcome> {
  const { sql, userId } = round;
  const k = KIND.memory!;
  const cloudKey = keyOf([row.id]);
  const stamp = String(row._stamp);
  const map = await mapByCloud(sql, userId, "memory", cloudKey);
  if (map && map.cloud_stamp === stamp) return "same";
  const here = map
    ? (await sql<Row>`SELECT * FROM buzzy_user_memory WHERE id = ${Number(keyValues(map.local_key)[0])} AND user_id = ${userId} LIMIT 1`)[0] ?? null
    : (await sql<Row>`SELECT * FROM buzzy_user_memory WHERE user_id = ${userId} AND job_id IS NULL AND key = ${String(row.key)} ORDER BY id DESC LIMIT 1`)[0] ?? null;
  const values = valuesHere(round, k, row);
  if (map) {
    if (!here) { await saveMap(sql, userId, "memory", map.local_key, cloudKey, { origin: map.origin, stamp, hash: map.local_hash }); return "removed_here"; }
    if (map.state === "both_changed" || rowHash(k, here) !== map.local_hash) {
      await keepCloudCopy(sql, userId, "memory", map.local_key, cloudKey, stamp, values, map, rowHash(k, here));
      return "conflict";
    }
    const wrote = await sql<Row>`
      UPDATE buzzy_user_memory SET value = ${String(values.value ?? "")}, updated_at = GREATEST(updated_at, ${isoOf(values.updated_at)}::timestamptz)
      WHERE id = ${Number(here.id)} AND user_id = ${userId} AND value = ${String(here.value ?? "")} RETURNING *`;
    if (!wrote.length) {
      await keepCloudCopy(sql, userId, "memory", map.local_key, cloudKey, stamp, values, map, map.local_hash);
      return "conflict";
    }
    await saveMap(sql, userId, "memory", map.local_key, cloudKey, { origin: map.origin, stamp, hash: rowHash(k, wrote[0]!) });
    return "updated";
  }
  if (here) {
    const same = rowHash(k, here) === rowHash(k, values);
    await saveMap(sql, userId, "memory", keyOf([here.id]), cloudKey, {
      origin: "cloud", stamp, hash: rowHash(k, here), ...(same ? {} : { state: "both_changed" as const, cloudRow: values }),
    });
    return same ? "same" : "conflict";
  }
  const made = await sql<Row>`
    INSERT INTO buzzy_user_memory (user_id, job_id, key, value, created_at, updated_at)
    VALUES (${userId}, NULL, ${String(values.key)}, ${String(values.value ?? "")},
            COALESCE(${isoOf(values.created_at)}::timestamptz, now()), COALESCE(${isoOf(values.updated_at)}::timestamptz, now()))
    RETURNING *`;
  await saveMap(sql, userId, "memory", keyOf([made[0]!.id]), cloudKey, { origin: "cloud", stamp, hash: rowHash(k, made[0]!) });
  return "added";
}

/**
 * Bring one file's bytes down and keep them here (once per account: by their sha256).
 * "gone": the cloud has no such file any more. "retry": try again next round.
 */
async function fetchFile(round: { sql: Sql; userId: string; deps: Deps; base: string; key: string }, cloudId: number, known?: Row): Promise<number | "gone" | "retry"> {
  const r = await call(round.deps, round.base, `/api/buzzy/sync/file/${cloudId}`, { key: round.key, raw: true, ms: FILE_CALL_MS });
  if (r.status === 404) return "gone";
  if (r.status !== 200 || !r.bytes) return "retry";
  const bytes = r.bytes;
  const sum = createHash("sha256").update(bytes).digest("hex");
  const want = String(known?.sha256 ?? r.headers?.get("x-bz-sha256") ?? "");
  if (want && want !== sum) return "retry";
  let name = String(known?.filename ?? "");
  if (!name) { try { name = decodeURIComponent(r.headers?.get("x-bz-filename") ?? ""); } catch { name = ""; } }
  name = name || "file";
  const type = String(known?.content_type ?? r.headers?.get("content-type") ?? "") || null;
  const made = await round.sql<{ id: number }>`
    INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body, job_id, session_id, created_at)
    VALUES (${round.userId}, ${sum}, ${name}, ${String(known?.rel_path ?? name)}, ${type}, ${bytes.byteLength}, ${bytes},
            ${(known?.job_id as string) ?? null}, ${(known?.session_id as string) ?? null},
            COALESCE(${isoOf(known?.created_at)}::timestamptz, now()))
    ON CONFLICT (user_id, sha256) DO NOTHING RETURNING id`;
  const had = made.length ? made : await round.sql<{ id: number }>`SELECT id FROM buzzy_assets WHERE user_id = ${round.userId} AND sha256 = ${sum} LIMIT 1`;
  return had[0] ? Number(had[0].id) : "retry";
}

async function applyFile(round: Round, row: Row): Promise<Outcome> {
  const { sql, userId } = round;
  const cloudId = Number(row.id);
  if (round.files.down.has(cloudId)) return "same";
  const cloudKey = keyOf([cloudId]);
  const had = await sql<{ id: number }>`SELECT id FROM buzzy_assets WHERE user_id = ${userId} AND sha256 = ${String(row.sha256)} LIMIT 1`;
  const added = !had[0];
  const got = had[0] ? Number(had[0].id) : await fetchFile(round, cloudId, row);
  if (got === "gone") return "skipped";
  // The next round tries again; nothing after it in this kind moves on until it is here.
  if (got === "retry") return "wait";
  const localId = got;
  await saveMap(sql, userId, "file", keyOf([localId]), cloudKey, { origin: "cloud", stamp: String(row._stamp), hash: null });
  round.files.down.set(cloudId, localId);
  round.files.up.set(localId, cloudId);
  return added ? "added" : "same";
}

async function applyBoard(round: Round, row: Row): Promise<Outcome> {
  const { sql, userId } = round;
  const sessionId = String(row.session_id ?? "");
  const cloudKey = keyOf([sessionId]);
  const stamp = String(row._stamp);
  const map = await mapByCloud(sql, userId, "board", cloudKey);
  if (map && map.cloud_stamp === stamp) return "same";
  if (sessionId === "talk") return "skipped";
  if (!(await ownsBoard(sql, userId, sessionId))) return parentMissing(round, "conversation", cloudKey);
  const clean = cleanWhiteboard(rewriteFiles(jsonOf(row.state), swapDown(round)));
  if (!clean.ok) return "skipped";
  const here = await getWhiteboard(sql, userId, sessionId);
  const copy = { state: clean.state };
  if (map) {
    if (!here) { await saveMap(sql, userId, "board", map.local_key, cloudKey, { origin: map.origin, stamp, hash: map.local_hash }); return "removed_here"; }
    if (map.state === "both_changed" || boardHash(here.state) !== map.local_hash) {
      await keepCloudCopy(sql, userId, "board", map.local_key, cloudKey, stamp, copy, map, boardHash(here.state));
      return "conflict";
    }
    // An entry of its own in History ("From the cloud"): the board as it was stays to go back to.
    const saved = await saveWhiteboard(sql, userId, sessionId, clean, here.rev, "cloud");
    if (!saved.ok) {
      await keepCloudCopy(sql, userId, "board", map.local_key, cloudKey, stamp, copy, map, boardHash(saved.board.state));
      return "conflict";
    }
    await saveMap(sql, userId, "board", map.local_key, cloudKey, { origin: map.origin, stamp, hash: boardHash(clean.state) });
    return "updated";
  }
  if (here) {
    const same = boardHash(here.state) === boardHash(clean.state);
    await saveMap(sql, userId, "board", cloudKey, cloudKey, {
      origin: "cloud", stamp, hash: boardHash(here.state), ...(same ? {} : { state: "both_changed" as const, cloudRow: copy }),
    });
    return same ? "same" : "conflict";
  }
  const saved = await saveWhiteboard(sql, userId, sessionId, clean, null, "cloud");
  if (!saved.ok) {
    await saveMap(sql, userId, "board", cloudKey, cloudKey, { origin: "cloud", stamp, hash: boardHash(saved.board.state), state: "both_changed", cloudRow: copy });
    return "conflict";
  }
  await saveMap(sql, userId, "board", cloudKey, cloudKey, { origin: "cloud", stamp, hash: boardHash(clean.state) });
  return "added";
}

function specHash(spec: unknown): string {
  return createHash("sha256").update(stableJson(jsonOf(spec))).digest("hex").slice(0, 32);
}

async function applyOrchestration(round: Round, row: Row): Promise<Outcome> {
  const { sql, userId } = round;
  const id = String(row.id ?? "");
  const cloudKey = keyOf([id]);
  const stamp = String(row._stamp);
  const map = await mapByCloud(sql, userId, "orchestration", cloudKey);
  if (map && map.cloud_stamp === stamp) return "same";
  const spec = jsonOf(row.spec) as Record<string, unknown> | null;
  if (!spec || spec.schema !== ORCH_SCHEMA) return "skipped"; // an older kind of graph: not an orchestration
  const owner = (await sql<{ user_id: string; spec: unknown; version: number }>`SELECT user_id, spec, version FROM buzzy_graphs WHERE id = ${id} LIMIT 1`)[0];
  if (owner && owner.user_id !== userId) return "skipped";
  // expectVersion: replace only the version read just now (an edit here a moment before stays).
  const save = async (expectVersion?: number, createOnly = false): Promise<string | "changed" | null> => {
    try {
      const saved = await saveOrchestrationGraph(userId, { ...spec, id }, sql,
        createOnly ? { createOnly: true } : expectVersion === undefined ? undefined : { expectVersion });
      return specHash(saved.spec);
    } catch (e) {
      return (e as { code?: string }).code === "changed" ? "changed" : null;
    }
  };
  if (map) {
    if (!owner) { await saveMap(sql, userId, "orchestration", map.local_key, cloudKey, { origin: map.origin, stamp, hash: map.local_hash }); return "removed_here"; }
    if (map.state === "both_changed" || specHash(owner.spec) !== map.local_hash) {
      await keepCloudCopy(sql, userId, "orchestration", map.local_key, cloudKey, stamp, { spec }, map, specHash(owner.spec));
      return "conflict";
    }
    const hash = await save(Number(owner.version));
    if (hash === "changed") {
      await keepCloudCopy(sql, userId, "orchestration", map.local_key, cloudKey, stamp, { spec }, map, map.local_hash);
      return "conflict";
    }
    if (!hash) return "skipped";
    await saveMap(sql, userId, "orchestration", map.local_key, cloudKey, { origin: map.origin, stamp, hash });
    return "updated";
  }
  if (owner) {
    const same = specHash(owner.spec) === specHash(spec);
    await saveMap(sql, userId, "orchestration", cloudKey, cloudKey, {
      origin: "cloud", stamp, hash: specHash(owner.spec), ...(same ? {} : { state: "both_changed" as const, cloudRow: { spec } }),
    });
    return same ? "same" : "conflict";
  }
  // Not here when read: only made now; one made here meanwhile is looked at again next round.
  const hash = await save(undefined, true);
  if (hash === "changed") return "wait";
  if (!hash) return "skipped";
  await saveMap(sql, userId, "orchestration", cloudKey, cloudKey, { origin: "cloud", stamp, hash });
  return "added";
}

/** Where a kind has got to: (stamp, key); `wk`/`wn` the row it waits on and for how many rounds. */
interface Cursor { s: string; k: string; wk?: string; wn?: number }
const later = (a: Cursor, b: Cursor) => (a.s > b.s || (a.s === b.s && a.k > b.k) ? a : b);

/**
 * One thing at a time per person: a round coming down, a push going up, a pick between two
 * versions. A push that finished while a round was reading would otherwise see its own rows come
 * back before it paired them, and keep them twice.
 */
const locks = new Map<string, Promise<unknown>>();
async function oneAtATime<T>(userId: string, fn: () => Promise<T>): Promise<T> {
  const before = locks.get(userId) ?? Promise.resolve();
  const run = before.catch(() => {}).then(fn);
  const settled = run.catch(() => {});
  locks.set(userId, settled);
  try { return await run; } finally { if (locks.get(userId) === settled) locks.delete(userId); }
}

/**
 * Bring everything new down. One round per person at a time; a round that runs long stops and
 * the next one goes on from where it got to.
 */
export async function pullNow(sql: Sql, userId: string, deps: Deps = {}) {
  return oneAtATime(userId, () => pullRound(sql, userId, deps));
}

async function pullRound(sql: Sql, userId: string, deps: Deps) {
  const link = await readLink(sql, userId);
  const key = linkKey(link);
  if (!link || !key) return refuse(409, "not_linked", NOT_LINKED);
  const cursors = ((jsonOf(link.cursors) ?? {}) as Record<string, Cursor>);
  const round: Round = {
    sql, userId, deps, base: link.cloud_url, key, files: await fileNumbers(sql, userId), agents: await pairedIds(sql, userId, "agent"),
    count: { added: 0, updated: 0, same: 0, conflict: 0, skipped: 0, removed_here: 0, wait: 0 },
  };
  const started = Date.now();
  let note = "";
  let ok = true;
  kinds: for (const k of SYNC_KINDS) {
    const kept: Cursor = cursors[k.kind] ?? { s: "", k: "" };
    // Look a minute back: a row the cloud was still writing when the last round read is seen now.
    let at: Cursor = kept.s ? { s: new Date(Date.parse(kept.s.replace(/(\.\d{3})\d+/, "$1")) - OVERLAP_MS).toISOString(), k: "" } : kept;
    let high: Cursor = { s: kept.s, k: kept.k };
    // The row this kind is waiting on, and how many rounds it has waited (kept with the cursor, so
    // a restart does not reset it).
    let waiting = { k: kept.wk ?? "", n: kept.wn ?? 0 };
    for (;;) {
      const q = `/api/buzzy/sync/pull?kind=${encodeURIComponent(k.kind)}&s=${encodeURIComponent(at.s)}&k=${encodeURIComponent(at.k)}`;
      const r = await call(deps, link.cloud_url, q, { key });
      if (r.status === 401) {
        await forgetKey(sql, userId, "This computer was unlinked on the website. Link it again to bring things down.");
        return refuse(401, "unlinked", "This computer was unlinked on the website.");
      }
      if (r.status !== 200 || !r.body?.ok) { ok = false; note = r.body?.error || "The cloud couldn't be reached."; break kinds; }
      const rows = (r.body.rows ?? []) as Row[];
      let stoppedAt: Cursor | null = null;
      for (const row of rows) {
        const rowKey = String(row._k);
        let got = await applyRow(round, k, row).catch((e) => {
          // A failure is not a reason to leave something out for good: it is tried again.
          console.warn(`[cloud-sync] ${k.kind} could not come down:`, (e as Error)?.message ?? e);
          return "wait" as Outcome;
        });
        if (got === "wait") {
          waiting = { k: rowKey, n: waiting.k === rowKey ? waiting.n + 1 : 1 };
          if (waiting.n < WAIT_ROUNDS) { round.count.wait++; stoppedAt = { s: String(row._stamp), k: rowKey }; break; }
          // Three rounds in a row: left out, and said, so one bad row never holds back what follows.
          note = `A ${k.noun} could not come down after ${WAIT_ROUNDS} tries and was left out.`;
          got = "skipped";
        }
        if (waiting.k === rowKey) waiting = { k: "", n: 0 };
        round.count[got]++;
        high = later({ s: String(row._stamp), k: rowKey }, high);
      }
      // As far as it got: a row that has to wait holds its own kind there (rows that hang off it
      // wait for it by themselves); every other kind goes on.
      cursors[k.kind] = { s: high.s, k: high.k, ...(waiting.k ? { wk: waiting.k, wn: waiting.n } : {}) };
      await sql`UPDATE buzzy_sync_link SET cursors = ${JSON.stringify(cursors)}::jsonb, updated_at = now() WHERE user_id = ${userId}`;
      if (stoppedAt) { note = note || "Some things are still on their way down."; break; }
      if (!r.body.more || !rows.length) break;
      at = r.body.next as Cursor;
      if (Date.now() - started > ROUND_MS) { note = "More is still coming down."; break kinds; }
    }
  }
  const brought = round.count.added + round.count.updated;
  await sql`
    UPDATE buzzy_sync_link SET last_pull_at = now(), last_pull_ok = ${ok}, last_pull_note = ${note},
      brought_down = brought_down + ${brought}, updated_at = now()
    WHERE user_id = ${userId}`;
  return { ok: true as const, ...round.count, note };
}

// ── What is only here ──────────────────────────────────────────────────────

export interface HereUnit {
  kind: PushUnitKind;
  id: string;
  name: string;
  /** made_here: never left this computer. changed_here: in the cloud too, changed here since. */
  state: "made_here" | "changed_here";
  detail: string;
}

const localKeySql = (col: string) => `'["' || ${col}::text || '"]'`;

/** Everything the person could push: what was made here, and what changed here since it came down. */
export async function onlyHere(sql: Sql, userId: string): Promise<HereUnit[]> {
  const out: HereUnit[] = [];
  const maps = await sql<MapRow>`SELECT * FROM buzzy_sync_map WHERE user_id = ${userId}`;
  const mapped = new Map<string, MapRow>(maps.map((m) => [m.kind + " " + m.local_key, m]));
  const mapOf = (kind: string, id: unknown) => mapped.get(kind + " " + keyOf([id]));

  // Conversations with something in them: their messages made here, their board.
  const convs = await sql.query<Row & { fresh: number; cards: number | null }>(
    `SELECT s.*, (SELECT count(*) FROM buzzy_chat_messages m WHERE m.user_id = s.user_id AND m.session_id = s.id
                    AND COALESCE(m.model, '') <> 'cloud-sync'
                    AND NOT EXISTS (SELECT 1 FROM buzzy_sync_map x WHERE x.user_id = s.user_id AND x.kind = 'message' AND x.local_key = ${localKeySql("m.id")})) AS fresh,
            (SELECT w.card_count FROM buzzy_whiteboards w WHERE w.user_id = s.user_id AND w.session_id = s.id) AS cards
     FROM buzzy_sessions s WHERE s.user_id = $1 ORDER BY s.updated_at DESC LIMIT 500`,
    [userId],
  );
  for (const c of convs) {
    const m = mapOf("conversation", c.id);
    const fresh = Number(c.fresh) || 0;
    let boardChanged = false;
    if (c.cards !== null && c.cards !== undefined) {
      const bm = mapOf("board", c.id);
      if (!bm) boardChanged = Number(c.cards) > 0;
      else {
        const b = await getWhiteboard(sql, userId, String(c.id));
        boardChanged = !!b && boardHash(b.state) !== bm.local_hash;
      }
    }
    const rowChanged = !!m && rowHash(KIND.conversation!, c) !== m.local_hash;
    const summaryChanged = !!m && !rowChanged && changedQuietly(KIND.conversation!, c, m);
    if (!m && !fresh && !boardChanged) continue; // an empty conversation: nothing to push
    if (m && !fresh && !boardChanged && !rowChanged && !summaryChanged) continue;
    const bits = [fresh ? `${fresh} message${fresh === 1 ? "" : "s"}` : "", boardChanged ? "its Idea Board" : "", rowChanged ? "its name or pin" : "",
      summaryChanged ? "its summary" : ""].filter(Boolean);
    out.push({
      kind: "conversation", id: String(c.id), name: String(c.title || "Conversation"), state: m ? "changed_here" : "made_here",
      detail: (m ? "Changed here: " : "Made here: ") + (bits.join(", ") || "the conversation"),
    });
  }

  const files = await sql.query<Row>(
    `SELECT a.id, a.filename, a.bytes, a.session_id FROM buzzy_assets a WHERE a.user_id = $1
       AND NOT EXISTS (SELECT 1 FROM buzzy_sync_map x WHERE x.user_id = a.user_id AND x.kind = 'file' AND x.local_key = ${localKeySql("a.id")})
     ORDER BY a.created_at DESC LIMIT 500`,
    [userId],
  );
  for (const f of files) {
    out.push({ kind: "file", id: String(f.id), name: String(f.filename), state: "made_here", detail: `Made here: ${Math.max(1, Math.round(Number(f.bytes) / 1024))} KB` });
  }

  const docs = await sql<Row>`SELECT * FROM buzzy_documents WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT 500`;
  const versions = docs.length
    ? await sql<{ doc_id: string; version: number }>`
        SELECT v.doc_id, v.version FROM buzzy_document_versions v
        WHERE v.doc_id IN (SELECT d.id FROM buzzy_documents d WHERE d.user_id = ${userId})`
    : [];
  for (const d of docs) {
    const m = mapOf("document", d.id);
    const changed = m && rowHash(KIND.document!, d) !== m.local_hash;
    const fresh = versions.filter((v) => v.doc_id === d.id && !mapped.has("document_version " + keyOf([v.doc_id, v.version]))).length;
    if (m && !changed && !fresh) continue;
    out.push({
      kind: "document", id: String(d.id), name: String(d.title || "Document"), state: m ? "changed_here" : "made_here",
      detail: (m ? "Changed here" : "Made here") + (fresh ? `: ${fresh} version${fresh === 1 ? "" : "s"}` : ""),
    });
  }

  const agents = await sql.query<Row>(
    `SELECT t.*, ${STARTER_SQL} AS _starter FROM buzzy_agents t WHERE t.user_id = $1 ORDER BY t.pos ASC, t.created_at ASC LIMIT 500`,
    [userId],
  );
  for (const a of agents) {
    const m = mapOf("agent", a.id);
    if (m && rowHash(KIND.agent!, a) === m.local_hash) continue;
    // Code Monkey and the bunny as BeeZilla gave them are not something the person made.
    if (!m && untouchedStarter(a._starter, a)) continue;
    out.push({ kind: "agent", id: String(a.id), name: String(a.name || "Agent"), state: m ? "changed_here" : "made_here", detail: m ? "Changed here" : "Made here" });
  }

  const graphs = await sql<Row>`SELECT id, title, spec FROM buzzy_graphs WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT 500`;
  for (const g of graphs) {
    const spec = jsonOf(g.spec) as Record<string, unknown> | null;
    if (!spec || spec.schema !== ORCH_SCHEMA) continue;
    const m = mapOf("orchestration", g.id);
    if (m && specHash(g.spec) === m.local_hash) continue;
    out.push({ kind: "orchestration", id: String(g.id), name: String(g.title || "Orchestration"), state: m ? "changed_here" : "made_here", detail: m ? "Changed here" : "Made here" });
  }
  return out;
}

// ── Changed in both places ─────────────────────────────────────────────────

export async function bothChanged(sql: Sql, userId: string) {
  const rows = await sql<MapRow>`SELECT * FROM buzzy_sync_map WHERE user_id = ${userId} AND state = 'both_changed' ORDER BY synced_at DESC LIMIT 200`;
  const out: Array<{ kind: string; key: string; noun: string; name: string }> = [];
  for (const m of rows) {
    const k = KIND[m.kind];
    if (!k) continue;
    let name = "";
    try {
      if (m.kind === "board") name = String((await readHere(sql, userId, KIND.conversation!, keyValues(m.local_key)))?.title ?? "");
      else if (m.kind === "memory") name = String((await sql<Row>`SELECT key FROM buzzy_user_memory WHERE id = ${Number(keyValues(m.local_key)[0])}`)[0]?.key ?? "");
      else {
        const r = await readHere(sql, userId, k, keyValues(m.local_key));
        name = String(r?.title ?? r?.name ?? r?.label ?? r?.path ?? r?.item ?? "");
      }
    } catch { /* a name is a nicety */ }
    out.push({ kind: m.kind, key: m.local_key, noun: k.noun, name: name || k.noun });
  }
  return out;
}

/** The person picks: keep this computer's version, or take the cloud's. */
export async function resolveConflict(sql: Sql, userId: string, kindRaw: unknown, keyRaw: unknown, keep: unknown) {
  return oneAtATime(userId, () => pick(sql, userId, kindRaw, keyRaw, keep));
}

async function pick(sql: Sql, userId: string, kindRaw: unknown, keyRaw: unknown, keep: unknown) {
  const k = KIND[String(kindRaw ?? "")];
  const localKey = String(keyRaw ?? "");
  if (!k) return refuse(400, "unknown_kind", "No such kind of thing.");
  if (keep !== "here" && keep !== "cloud") return refuse(400, "keep_which", "Say which to keep: this computer's or the cloud's.");
  const m = await mapByLocal(sql, userId, k.kind, localKey);
  if (!m || m.state !== "both_changed") return refuse(404, "not_waiting", "Nothing is waiting to be picked there.");
  if (keep === "here") {
    // This computer's stays; it counts as changed here, so it can be pushed when they want.
    await saveMap(sql, userId, k.kind, m.local_key, m.cloud_key, { origin: m.origin, stamp: m.cloud_stamp, hash: m.local_hash });
    return { ok: true as const, kept: "here" };
  }
  const copy = jsonOf(m.cloud_row) as Row;
  const key = keyValues(m.local_key);
  let hash: string | null = null;
  if (k.kind === "board") {
    const clean = cleanWhiteboard((copy as { state?: unknown }).state);
    if (!clean.ok) return refuse(422, "bad_copy", "The cloud's copy can't be used.");
    const here = await getWhiteboard(sql, userId, key[0]!);
    // An entry of its own ("From the cloud"): this computer's board stays in its History.
    const saved = await saveWhiteboard(sql, userId, key[0]!, clean, here ? here.rev : null, "cloud");
    if (!saved.ok) return refuse(409, "busy", "The board changed just now. Try again.");
    hash = boardHash(clean.state);
  } else if (k.kind === "orchestration") {
    try {
      const saved = await saveOrchestrationGraph(userId, { ...((copy as { spec?: object }).spec ?? {}), id: key[0] }, sql);
      hash = specHash(saved.spec);
    } catch {
      return refuse(422, "bad_copy", "The cloud's copy can't be used.");
    }
  } else if (k.kind === "memory") {
    await sql`UPDATE buzzy_user_memory SET value = ${String(copy.value ?? "")}, updated_at = now() WHERE id = ${Number(key[0])} AND user_id = ${userId}`;
    const after = (await sql<Row>`SELECT * FROM buzzy_user_memory WHERE id = ${Number(key[0])}`)[0];
    hash = after ? rowHash(k, after) : null;
  } else {
    const after = await updateHere(sql, userId, k, key, copy);
    hash = after ? rowHash(k, after) : null;
  }
  await saveMap(sql, userId, k.kind, m.local_key, m.cloud_key, { origin: m.origin, stamp: m.cloud_stamp, hash });
  return { ok: true as const, kept: "cloud" };
}

// ── Up, only when the person chose it ──────────────────────────────────────

interface Outgoing {
  kind: string;
  /** Which chosen thing it goes with ("conversation sess_…"). */
  unit?: string;
  local: string;
  key: (string | null)[];
  /** The key is this computer's (never in the cloud yet): its file numbers still need the cloud's. */
  keyHere?: boolean;
  values: Row;
  base: string | null;
  hash: string | null;
  /** Its hash is still the one the cloud has, but a pin or summary changed here since (changedQuietly). */
  quiet?: boolean;
}

async function assetRow(sql: Sql, userId: string, id: number) {
  return (await sql<Row>`SELECT id, sha256, filename, rel_path, content_type, bytes, body, job_id, session_id FROM buzzy_assets WHERE id = ${id} AND user_id = ${userId} LIMIT 1`)[0] ?? null;
}

/** The rows one thing takes with it, in the order the cloud needs them. */
async function rowsOf(sql: Sql, userId: string, unit: { kind: string; id: string }, files: Set<number>, maps: Map<string, MapRow>): Promise<Outgoing[] | null> {
  const out: Outgoing[] = [];
  const mapOf = (kind: string, key: string) => maps.get(kind + " " + key);
  const add = (k: SyncKind, row: Row, hash: string, extra?: { key?: (string | null)[] }) => {
    const local = keyOf(k.key.map((c) => row[c]));
    const m = mapOf(k.kind, local);
    const quiet = !!m && m.local_hash === hash && m.state === "same" && changedQuietly(k, row, m);
    if (m && m.local_hash === hash && m.state === "same" && !quiet) return; // already the same in the cloud
    const values: Row = {};
    for (const c of k.columns) values[c] = k.json?.includes(c) ? jsonOf(row[c]) : row[c];
    // A row naming another by a key that differs in the cloud (a paired starter agent).
    for (const [c, refKind] of Object.entries(k.refs ?? {})) {
      const v = values[c];
      const paired = typeof v === "string" ? mapOf(refKind, keyOf([v])) : undefined;
      if (paired) values[c] = keyValues(paired.cloud_key)[0] ?? v;
    }
    filesNamed(values, files);
    out.push({
      kind: k.kind, local, values, base: m?.cloud_stamp ?? null, hash,
      key: extra?.key ?? (m ? keyValues(m.cloud_key) : k.key.map((c) => (row[c] == null ? null : String(row[c])))),
      keyHere: !m && !extra?.key,
      ...(quiet ? { quiet: true } : {}),
    });
  };

  if (unit.kind === "agent" || unit.kind === "conversation") {
    let agentId = unit.kind === "agent" ? unit.id : null;
    if (unit.kind === "conversation") {
      const s = await readHere(sql, userId, KIND.conversation!, [unit.id]);
      agentId = (s?.agent_id as string) ?? null;
    }
    if (agentId) {
      const a = await readHere(sql, userId, KIND.agent!, [agentId]);
      if (a) {
        if (a.colony_id) {
          const col = await readHere(sql, userId, KIND.colony!, [String(a.colony_id)]);
          if (col) add(KIND.colony!, col, rowHash(KIND.colony!, col));
        }
        // A conversation with one of their agents takes the agent along only when it was never in the cloud.
        if (unit.kind === "agent" || !mapOf("agent", keyOf([agentId]))) add(KIND.agent!, a, rowHash(KIND.agent!, a));
      } else if (unit.kind === "agent") return null;
    }
  }

  if (unit.kind === "conversation") {
    const s = await readHere(sql, userId, KIND.conversation!, [unit.id]);
    if (!s) return null;
    add(KIND.conversation!, s, rowHash(KIND.conversation!, s));
    const kept = await sql<{ id: number }>`SELECT id FROM buzzy_assets WHERE user_id = ${userId} AND session_id = ${unit.id}`;
    for (const f of kept) files.add(Number(f.id));
    const msgs = await sql<Row>`
      SELECT * FROM buzzy_chat_messages m WHERE m.user_id = ${userId} AND m.session_id = ${unit.id}
        AND COALESCE(m.model, '') <> 'cloud-sync'
        AND NOT EXISTS (SELECT 1 FROM buzzy_sync_map x WHERE x.user_id = ${userId} AND x.kind = 'message'
                        AND x.local_key = ('["' || m.id::text || '"]'))
      ORDER BY m.created_at ASC, m.id ASC`;
    // (Talk about pushing — BeeZilla's question and the answer to it, marked 'cloud-sync' — stays
    // here: it is housekeeping, and the question counts exactly the messages that go.)
    for (const m of msgs) {
      const values: Row = { job_id: m.job_id, session_id: m.session_id, role: m.role, content: m.content, model: m.model, created_at: m.created_at };
      filesNamed(values, files);
      out.push({ kind: "message", local: keyOf([m.id]), key: [null], values, base: null, hash: null });
    }
    const board = await getWhiteboard(sql, userId, unit.id);
    if (board) {
      const bm = mapOf("board", keyOf([unit.id]));
      const hash = boardHash(board.state);
      if (!bm || bm.local_hash !== hash || bm.state !== "same") {
        const values: Row = { state: board.state };
        filesNamed(values, files);
        out.push({ kind: "board", local: keyOf([unit.id]), key: [unit.id], values, base: bm?.cloud_stamp ?? null, hash });
      }
    }
    const pics = await sql<Row>`SELECT * FROM buzzy_chat_pictures WHERE user_id = ${userId} AND session_id = ${unit.id}`;
    for (const p of pics) { files.add(Number(p.asset_id)); add(KIND.chat_picture!, p, rowHash(KIND.chat_picture!, p)); }
  }

  if (unit.kind === "file") {
    const id = Number(unit.id);
    if (!(await assetRow(sql, userId, id))) return null;
    files.add(id);
    const words = (await sql<Row>`SELECT * FROM buzzy_asset_tags WHERE asset_id = ${id} AND user_id = ${userId}`)[0];
    if (words) add(KIND.file_words!, words, rowHash(KIND.file_words!, words));
    const look = (await sql<Row>`SELECT * FROM buzzy_picture_looks WHERE asset_id = ${id} AND user_id = ${userId}`)[0];
    if (look) add(KIND.picture_look!, look, rowHash(KIND.picture_look!, look));
  }

  if (unit.kind === "document") {
    const d = await readHere(sql, userId, KIND.document!, [unit.id]);
    if (!d) return null;
    add(KIND.document!, d, rowHash(KIND.document!, d));
    const versions = await sql<Row>`SELECT * FROM buzzy_document_versions WHERE doc_id = ${unit.id} ORDER BY version ASC`;
    for (const v of versions) add(KIND.document_version!, v, rowHash(KIND.document_version!, v));
  }

  if (unit.kind === "orchestration") {
    const g = (await sql<Row>`SELECT * FROM buzzy_graphs WHERE id = ${unit.id} AND user_id = ${userId} LIMIT 1`)[0];
    const spec = jsonOf(g?.spec) as Record<string, unknown> | null;
    if (!g || !spec || spec.schema !== ORCH_SCHEMA) return null;
    const hash = specHash(g.spec);
    const m = mapOf("orchestration", keyOf([unit.id]));
    if (!m || m.local_hash !== hash || m.state !== "same") {
      out.push({ kind: "orchestration", local: keyOf([unit.id]), key: [unit.id], values: { title: g.title, description: g.description, spec }, base: m?.cloud_stamp ?? null, hash });
    }
  }
  return out;
}

export interface PushOutcome {
  ok: true;
  pushed: number;
  files: number;
  refused: Array<{ kind: string; name: string; code: string; error: string }>;
  said: string;
}

/**
 * Push what the person chose to the cloud. THE ONLY WAY anything of theirs leaves this computer
 * for their cloud account, and only with `confirm: true` (the yes to "Push this to the cloud?").
 * Callers: the Push route in cloudSync.nitro.ts and acceptOffer below; nothing else may call it
 * (scripts/test-cloud-sync-guard.mjs).
 */
export async function pushUnits(
  sql: Sql,
  userId: string,
  what: unknown,
  o: { confirm: unknown; force?: unknown },
  deps: Deps = {},
): Promise<PushOutcome | Refusal> {
  if (o.confirm !== true) {
    return refuse(400, "confirm_required", `${PUSH_QUESTION} Nothing goes to the cloud without your yes.`);
  }
  if (await lockdownNow(sql, userId)) return refuse(403, LOCKDOWN_CODE, PUSH_OFF);
  return oneAtATime(userId, () => pushAfterYes(sql, userId, what, o.force === true, deps));
}

/**
 * Exactly what would go: the rows of each chosen thing as they are now (each with what it looked
 * like, its hash), and the files they name. A question in a conversation keeps this, and its Yes
 * sends this and nothing newer.
 */
interface Manifest {
  units: Array<{ kind: string; id: string }>;
  rows: Outgoing[];
  files: FrozenFile[];
  /** When its rows were read. Once they are in the cloud, a summary written here after this still counts as changed here. */
  at?: string | null;
}

const UNIT_KINDS: readonly string[] = ["conversation", "file", "document", "agent", "orchestration"];
function cleanUnits(raw: unknown): Array<{ kind: string; id: string }> {
  return (Array.isArray(raw) ? raw : [])
    .map((u) => ({ kind: String((u as { kind?: unknown })?.kind ?? ""), id: String((u as { id?: unknown })?.id ?? "") }))
    .filter((u) => UNIT_KINDS.includes(u.kind) && /^[A-Za-z0-9_.:-]{1,120}$/.test(u.id))
    .slice(0, 200);
}

async function collect(sql: Sql, userId: string, units: Array<{ kind: string; id: string }>): Promise<Manifest> {
  // Taken before anything is read: a summary written while the rows are read is sent again, never lost.
  const at = isoOf((await sql<Row>`SELECT now() AS at`)[0]?.at);
  const maps = new Map<string, MapRow>((await sql<MapRow>`SELECT * FROM buzzy_sync_map WHERE user_id = ${userId}`).map((m) => [m.kind + " " + m.local_key, m]));
  const { up } = await fileNumbers(sql, userId);
  const rows: Outgoing[] = [];
  const files: FrozenFile[] = [];
  const seen = new Set<number>();
  for (const u of units) {
    const named = new Set<number>();
    const got = await rowsOf(sql, userId, u, named, maps);
    if (got) rows.push(...got.map((r) => ({ ...r, unit: `${u.kind} ${u.id}` })));
    // Each file as it is now: its content (sha256) and what it is called and belongs to. A file
    // changed after this is refused, never sent as it became.
    for (const id of named) {
      if (seen.has(id) || up.has(id)) continue;
      seen.add(id);
      const a = (await sql<Row>`SELECT id, sha256, filename, rel_path, content_type, job_id, session_id FROM buzzy_assets WHERE id = ${id} AND user_id = ${userId} LIMIT 1`)[0];
      if (!a) continue;
      files.push({
        id, unit: `${u.kind} ${u.id}`, sha256: String(a.sha256), filename: String(a.filename), relPath: String(a.rel_path ?? a.filename),
        contentType: (a.content_type as string) ?? null, sessionId: (a.session_id as string) ?? null, jobId: (a.job_id as string) ?? null,
      });
    }
  }
  return { units, rows, files, at };
}

/** A file as the push will send it: its bytes must still hash to `sha256` when they go. */
interface FrozenFile {
  id: number;
  unit: string;
  sha256: string;
  filename: string;
  relPath: string;
  contentType: string | null;
  sessionId: string | null;
  jobId: string | null;
}

/** What one thing in a manifest holds, in the person's words ("2 messages, its Idea Board, 1 file"). */
function describe(m: Manifest, unit: string): string {
  const rows = m.rows.filter((r) => r.unit === unit);
  const msgs = rows.filter((r) => r.kind === "message" && r.values?.model !== "cloud-sync").length;
  const files = m.files.filter((f) => f.unit === unit).length;
  const bits = [
    msgs ? `${msgs} message${msgs === 1 ? "" : "s"}` : "",
    rows.some((r) => r.kind === "board") ? "its Idea Board" : "",
    files ? `${files} file${files === 1 ? "" : "s"}` : "",
    rows.some((r) => r.kind === "document_version") ? "its versions" : "",
  ].filter(Boolean);
  return bits.join(", ");
}

/** Still here, as a row of this kind with this key (a frozen row whose thing was deleted since stays out). */
async function stillHere(sql: Sql, userId: string, r: Outgoing): Promise<boolean> {
  const k = KIND[r.kind];
  if (!k) return false;
  if (r.kind === "message") return (await sql`SELECT 1 FROM buzzy_chat_messages WHERE id = ${Number(keyValues(r.local)[0])} AND user_id = ${userId}`).length > 0;
  if (r.kind === "board") return !!(await getWhiteboard(sql, userId, String(keyValues(r.local)[0])));
  if (r.kind === "orchestration") return (await sql`SELECT 1 FROM buzzy_graphs WHERE id = ${String(keyValues(r.local)[0])} AND user_id = ${userId}`).length > 0;
  return !!(await readHere(sql, userId, k, keyValues(r.local)));
}

/** pushUnits' work, after the yes, with nothing else running for this person. Only pushUnits calls it. */
async function pushAfterYes(sql: Sql, userId: string, what: unknown, force: boolean, deps: Deps): Promise<PushOutcome | Refusal> {
  // Either the things chosen on the Cloud page (as they are now), or the frozen manifest a
  // question in a conversation showed (as they were then).
  const frozen = (what && typeof what === "object" && !Array.isArray(what) ? (what as { manifest?: Manifest }).manifest : undefined) ?? null;
  const units = frozen ? cleanUnits(frozen.units) : cleanUnits(what);
  if (!units.length) return refuse(400, "nothing_chosen", "Choose what to push.");
  const link = await readLink(sql, userId);
  const key = linkKey(link);
  if (!link || !key) return refuse(409, "not_linked", NOT_LINKED);

  const maps = new Map<string, MapRow>((await sql<MapRow>`SELECT * FROM buzzy_sync_map WHERE user_id = ${userId}`).map((m) => [m.kind + " " + m.local_key, m]));
  const manifest = frozen ?? (await collect(sql, userId, units));
  const rows: Outgoing[] = [];
  for (const r of Array.isArray(manifest.rows) ? manifest.rows : []) {
    if (!r || !KIND[r.kind]) continue;
    const m = maps.get(r.kind + " " + r.local);
    if (m && m.state === "same" && m.local_hash && m.local_hash === r.hash && !r.quiet) continue; // already the same in the cloud
    if (frozen && !(await stillHere(sql, userId, r))) continue; // deleted here since the question
    rows.push(r);
  }
  const files: FrozenFile[] = (Array.isArray(manifest.files) ? manifest.files : [])
    .filter((f) => f && Number.isSafeInteger(Number(f.id)) && Number(f.id) > 0 && typeof f.sha256 === "string");
  const names = new Map<string, string>();
  for (const r of rows) {
    const v = r.values;
    names.set(r.kind + " " + r.local, String(v.title ?? v.name ?? v.filename ?? r.kind));
  }

  // Files first: the rows name them by the cloud's numbers.
  const { up } = await fileNumbers(sql, userId);
  const refused: PushOutcome["refused"] = [];
  let sentFiles = 0;
  // Lockdown, here or on the website: why the rest stays. Asked again before every request, so
  // switching it on during a long push stops the push at what already went.
  let locked = "";
  for (const f of files) {
    const id = Number(f.id);
    if (up.has(id)) continue;
    if (await lockdownNow(sql, userId)) { locked = PUSH_OFF; break; }
    const a = await assetRow(sql, userId, id);
    if (!a) continue; // a file named in a message but no longer here
    // The bytes that go are the bytes that were there when it was chosen (their sha256), with the
    // name and place it had then. Changed since: it is not sent.
    const bytes = new Uint8Array(a.body as Uint8Array);
    if (createHash("sha256").update(bytes).digest("hex") !== f.sha256) {
      refused.push({ kind: "file", name: f.filename, code: "changed_here", error: "It changed on this computer after it was chosen; push it again to send it as it is now." });
      continue;
    }
    const r = await call(deps, link.cloud_url, "/api/buzzy/sync/file", {
      method: "PUT", key, bytes, ms: FILE_CALL_MS,
      headers: {
        "x-bz-sha256": f.sha256, "x-bz-filename": encodeURIComponent(f.filename),
        "x-bz-rel-path": encodeURIComponent(f.relPath), "x-bz-content-type": String(f.contentType ?? ""),
        "x-bz-session-id": String(f.sessionId ?? ""), "x-bz-job-id": String(f.jobId ?? ""),
      },
    });
    if (r.status === 401) { await forgetKey(sql, userId, "This computer was unlinked on the website."); return refuse(401, "unlinked", "This computer was unlinked on the website. Link it again first."); }
    if (r.body?.code === LOCKDOWN_CODE) { locked = r.body.error || PUSH_OFF_THERE; break; }
    if (r.status !== 200 || !r.body?.ok) { refused.push({ kind: "file", name: f.filename, code: r.body?.code || "failed", error: r.body?.error || "It couldn't be sent." }); continue; }
    const cloudId = Number(r.body.id);
    up.set(id, cloudId);
    await saveMap(sql, userId, "file", keyOf([id]), keyOf([cloudId]), { origin: "here", stamp: null, hash: null });
    sentFiles++;
  }

  // Then the rows, with every file named by its cloud number. A row that names a file that could
  // not go still goes, with that address pointing at no file (never at another file that has this
  // computer's number in the cloud), and stays "changed here" so the next push sends it again.
  const swapUp = (text: string) => filesGoingUp(text, (l) => up.get(l) ?? null, "/api/buzzy/assets/0");
  const partial = rows.map((r) => [...filesNamed(r.values)].some((id) => !up.has(id)));
  const outgoing = rows.map((r) => {
    let key = r.key;
    const k = KIND[r.kind]!;
    if (k.fileKey && r.keyHere) key = key.map((v, i) => (k.fileKey!.includes(k.key[i]!) ? String(up.get(Number(v)) ?? v) : v));
    return { kind: r.kind, key, local: r.local, values: rewriteFiles(r.values, swapUp) as Row, base: r.base };
  });
  // In batches the cloud takes (a long conversation has thousands of messages), in order, each
  // paired as soon as it lands: a batch that cannot go stops the push, and what went is kept.
  let pushed = 0;
  let stopped = "";
  for (let from = 0; from < outgoing.length && !stopped && !locked; from += PUSH_BATCH) {
    if (await lockdownNow(sql, userId)) { locked = PUSH_OFF; break; }
    const batch = outgoing.slice(from, from + PUSH_BATCH);
    const r = await call(deps, link.cloud_url, "/api/buzzy/sync/push", { key, json: { rows: batch, force }, ms: 120_000 });
    if (r.status === 401) { await forgetKey(sql, userId, "This computer was unlinked on the website."); return refuse(401, "unlinked", "This computer was unlinked on the website. Link it again first."); }
    if (r.body?.code === LOCKDOWN_CODE) { locked = r.body.error || PUSH_OFF_THERE; break; }
    if (r.status !== 200 || !Array.isArray(r.body?.results)) {
      if (!pushed && !sentFiles) return refuse(r.status || 502, r.body?.code || "cloud_unreachable", r.body?.error || "The cloud couldn't be reached. Nothing was pushed.");
      stopped = r.body?.error || "The cloud stopped answering.";
      break;
    }
    const results = r.body.results as Array<{ local: string; ok: boolean; key?: (string | null)[]; stamp?: string; code?: string; error?: string }>;
    for (let j = 0; j < results.length; j++) {
      const i = from + j;
      const res = results[j]!;
      const sent = rows[i]!;
      if (!res.ok) {
        refused.push({ kind: sent.kind, name: names.get(sent.kind + " " + sent.local) ?? sent.kind, code: res.code || "refused", error: res.error || "The cloud said no." });
        continue;
      }
      pushed++;
      const prior = maps.get(sent.kind + " " + sent.local);
      // The same as the cloud's as it was read (manifest.at), not as it is now: a summary written
      // here since then still counts as changed here, and the next push sends it.
      await saveMap(sql, userId, sent.kind, sent.local, keyOf(res.key ?? sent.key), {
        origin: prior?.origin ?? "here", stamp: res.stamp ?? null, hash: partial[i] ? null : sent.hash, syncedAt: isoOf(manifest.at),
      });
    }
  }
  if (stopped) refused.push({ kind: "push", name: "the rest", code: "stopped", error: `${stopped} What did not go is still here; push again to send it` });
  const total = pushed + sentFiles;
  if (locked && !total) return refuse(403, LOCKDOWN_CODE, locked);
  if (locked) refused.push({ kind: "push", name: "the rest", code: LOCKDOWN_CODE, error: PUSH_CUT_SHORT });
  // Say it by name ("My secret novel"), not as a count of rows.
  const named = await unitNames(sql, userId, units);
  const list = named.length > 3 ? `${named.slice(0, 3).join(", ")} and ${named.length - 3} more` : named.join(" and ");
  const said = locked
    ? `Only part of ${list || "what you chose"} went to your BeeZilla account.`
    : total
    ? `Pushed to the cloud: ${list || "what you chose"}. ${named.length > 1 ? "They are" : "It is"} in your BeeZilla account now, as well as on this computer.`
    : refused.length ? "Nothing was pushed." : "That is already the same in the cloud.";
  return {
    ok: true, pushed, files: sentFiles, refused,
    said: said + (refused.length ? ` ${refused.length} could not go: ${refused.slice(0, 3).map((x) => `${x.name} (${x.error})`).join("; ")}.` : ""),
  };
}

/** What the person calls each chosen thing, quoted: its title, file name or agent's name. */
async function unitNames(sql: Sql, userId: string, units: Array<{ kind: string; id: string }>): Promise<string[]> {
  const out: string[] = [];
  for (const u of units.slice(0, 50)) {
    const q =
      u.kind === "conversation" ? sql<{ n: string }>`SELECT title AS n FROM buzzy_sessions WHERE id = ${u.id} AND user_id = ${userId}`
        : u.kind === "file" && /^\d{1,15}$/.test(u.id) ? sql<{ n: string }>`SELECT filename AS n FROM buzzy_assets WHERE id = ${Number(u.id)} AND user_id = ${userId}`
          : u.kind === "document" ? sql<{ n: string }>`SELECT title AS n FROM buzzy_documents WHERE id = ${u.id} AND user_id = ${userId}`
            : u.kind === "agent" ? sql<{ n: string }>`SELECT name AS n FROM buzzy_agents WHERE id = ${u.id} AND user_id = ${userId}`
              : u.kind === "orchestration" ? sql<{ n: string }>`SELECT title AS n FROM buzzy_graphs WHERE id = ${u.id} AND user_id = ${userId}`
                : null;
    const n = q ? (await q)[0]?.n : null;
    if (n) out.push(`“${n}”`);
  }
  return out;
}

// ── Asking in a conversation ───────────────────────────────────────────────

export interface Offer { text: string; options?: Array<{ label: string; send: string; value: `cloud-push:${string}` | "cloud-push-no" }> }

/**
 * The person asked BeeZilla to push something. BeeZilla only asks: what would go, and Yes or
 * Not now. Nothing goes until they press Yes (acceptOffer).
 */
export async function offerPush(sql: Sql, userId: string, o: { sessionId: string | null; everything: boolean }, deps: Deps = {}): Promise<Offer> {
  if (await lockdownNow(sql, userId)) return { text: PUSH_OFF };
  const link = await readLink(sql, userId);
  const key = linkKey(link);
  if (!link || !key) return { text: `${STAYS_HERE} ${NOT_LINKED}` };
  const all = await onlyHere(sql, userId);
  const chosen = o.everything ? all : all.filter((u) => u.kind === "conversation" && u.id === o.sessionId);
  if (!chosen.length) {
    return { text: o.everything || !o.sessionId ? "Everything on this computer is already in the cloud too." : "This conversation is already the same in the cloud: nothing in it is only on this computer." };
  }
  const id = "off_" + randomBytes(12).toString("hex");
  // Exactly what the question shows, frozen now, and the question is written from that same frozen
  // copy: its Yes sends this, never anything written after (or before it was described).
  const frozen = await collect(sql, userId, chosen.map((u) => ({ kind: u.kind, id: u.id })));
  const shown = chosen.filter((u) => frozen.rows.some((r) => r.unit === `${u.kind} ${u.id}`) || frozen.files.some((f) => f.unit === `${u.kind} ${u.id}`));
  if (!shown.length) return { text: "That is already the same in the cloud: nothing in it is only on this computer." };
  const manifest: Manifest = { ...frozen, units: shown.map((u) => ({ kind: u.kind, id: u.id })) };
  const items = { scope: { sessionId: o.sessionId, everything: o.everything }, manifest };
  await sql`DELETE FROM buzzy_sync_offers WHERE user_id = ${userId} AND created_at < now() - interval '1 day'`;
  const listed = shown.slice(0, 6).map((u) => {
    const what = describe(manifest, `${u.kind} ${u.id}`) || (u.state === "made_here" ? "made here" : "changed here");
    return `“${u.name}” (the ${u.kind}: ${what})`;
  }).join("; ");
  const more = shown.length > 6 ? ` and ${shown.length - 6} more` : "";
  const summary = `${listed}${more}`;
  await sql`INSERT INTO buzzy_sync_offers (id, user_id, items, summary) VALUES (${id}, ${userId}, ${JSON.stringify(items)}::jsonb, ${summary})`;
  // In Open, a board in the cloud is shared with everyone signed in: say so before the yes.
  const st = await call(deps, link.cloud_url, "/api/buzzy/sync/device/status", { key, ms: 5000 });
  const open = st.body?.mode === "open" ? " Your account in the cloud is on Open, so a board you push is shared with everyone signed in to BeeZilla." : "";
  return {
    text: `${PUSH_QUESTION} ${summary} would go to your BeeZilla account${link?.cloud_email ? ` (${link.cloud_email})` : ""}. Until you say yes, it stays on this computer only.${open}`,
    options: [
      { label: PUSH_YES, send: PUSH_YES, value: `${PUSH_CHOICE_PREFIX}${id}` as `cloud-push:${string}` },
      { label: PUSH_NO, send: PUSH_NO, value: PUSH_DECLINE },
    ],
  };
}

/**
 * The person pressed Yes under BeeZilla's offer: push exactly what the question showed, once.
 * The question froze it (its manifest); anything written after the question stays here (and is
 * said to stay), so a Yes never sends something the person had not seen.
 */
export async function acceptOffer(sql: Sql, userId: string, offerId: string, deps: Deps = {}): Promise<Offer> {
  const got = await sql<{ items: unknown }>`
    UPDATE buzzy_sync_offers SET used_at = now()
    WHERE id = ${offerId} AND user_id = ${userId} AND used_at IS NULL AND created_at > now() - interval '1 hour'
    RETURNING items`;
  if (!got.length) return { text: "That question has expired, so nothing was pushed. Ask me again if you still want it in the cloud." };
  const offer = (jsonOf(got[0]!.items) ?? {}) as { manifest?: Manifest };
  if (!offer.manifest) return { text: "That question can't be answered any more, so nothing was pushed. Ask me again." };
  const r = await pushUnits(sql, userId, { manifest: offer.manifest }, { confirm: true }, deps);
  if (!r.ok) return { text: r.error };
  // Cut short by Lockdown: that is why the rest is still here, not a change after the question.
  if (r.refused.some((x) => x.code === LOCKDOWN_CODE)) return { text: r.said };
  // Say exactly what stayed (a new name, a message written after the question), not just "something".
  const still = (await onlyHere(sql, userId)).filter((u) => offer.manifest!.units.some((m) => m.kind === u.kind && m.id === u.id));
  const what = still.map((u) => u.detail.replace(/^(Made|Changed) here:?\s*/, "")).filter(Boolean).join("; ");
  return { text: r.said + (still.length ? ` Still only on this computer, because it changed after I asked: ${what || "a change"}. Ask me again to push it too.` : "") };
}

// ── Showing it ─────────────────────────────────────────────────────────────

export async function linkStatus(sql: Sql, userId: string) {
  const link = await readLink(sql, userId);
  const linked = !!linkKey(link);
  const waiting = await onlyHere(sql, userId).catch(() => [] as HereUnit[]);
  const conflicts = await bothChanged(sql, userId).catch(() => []);
  const pending = !linked && link?.pending_user_code && link.pending_expires_at && Date.parse(String(isoOf(link.pending_expires_at))) > Date.now()
    ? { userCode: link.pending_user_code, verifyUrl: link.pending_verify_url, expiresAt: isoOf(link.pending_expires_at) }
    : null;
  return {
    ok: true as const,
    local: true,
    linked,
    email: linked ? link?.cloud_email ?? null : null,
    cloud: link?.cloud_url ?? cloudUrl(),
    linkedAt: linked ? isoOf(link?.linked_at) : null,
    lastPullAt: isoOf(link?.last_pull_at),
    lastPullOk: link?.last_pull_ok ?? null,
    note: link?.last_pull_note ?? "",
    broughtDown: Number(link?.brought_down ?? 0),
    pending,
    onlyHere: waiting,
    bothChanged: conflicts,
    /** In Lockdown: why the page's Push buttons are off. */
    pushOff: (await lockdownNow(sql, userId)) ? PUSH_OFF : null,
    words: { staysHere: STAYS_HERE, comesDown: COMES_DOWN, neverOverwritten: NEVER_OVERWRITTEN, question: PUSH_QUESTION, yes: PUSH_YES, no: PUSH_NO },
  };
}

/** A file named by its cloud number that has not come down yet: bring it now, then show it. */
export async function cloudFileHere(sql: Sql, userId: string, cloudIdRaw: unknown, deps: Deps = {}): Promise<{ ok: true; localId: number } | Refusal> {
  const cloudId = Number(cloudIdRaw);
  if (!Number.isSafeInteger(cloudId) || cloudId <= 0) return refuse(404, "not_found", "No such file.");
  const m = await mapByCloud(sql, userId, "file", keyOf([cloudId]));
  if (m) return { ok: true, localId: Number(keyValues(m.local_key)[0]) };
  const link = await readLink(sql, userId);
  const key = linkKey(link);
  if (!link || !key) return refuse(409, "not_linked", NOT_LINKED);
  const localId = await fetchFile({ sql, userId, deps, base: link.cloud_url, key }, cloudId);
  if (localId === "gone") return refuse(404, "not_found", "That file isn't in your cloud account any more.");
  if (localId === "retry") return refuse(502, "cloud_unreachable", "The cloud can't be reached just now. Try again in a moment.");
  await saveMap(sql, userId, "file", keyOf([localId]), keyOf([cloudId]), { origin: "cloud", stamp: null, hash: null });
  return { ok: true, localId };
}

// ── By itself, about once a minute ─────────────────────────────────────────

let timer: ReturnType<typeof setInterval> | null = null;

/** Start bringing things down in the background (the app only; a no-op on the website). */
export function ensureCloudPuller(): void {
  if (timer || !isLocalRuntime()) return;
  const every = Math.max(15, Number(process.env.BZ_SYNC_EVERY_SECONDS) || 60) * 1000;
  const tick = async () => {
    const sql = await getSql();
    const links = await sql<{ user_id: string; linked: boolean }>`
      SELECT user_id, token_sealed IS NOT NULL AS linked FROM buzzy_sync_link
      WHERE token_sealed IS NOT NULL OR pending_code_sealed IS NOT NULL`;
    for (const l of links) {
      if (l.linked) await pullNow(sql, l.user_id);
      else await checkLink(sql, l.user_id);
    }
  };
  const run = () => void tick().catch((e) => console.warn("[cloud-sync] round failed:", (e as Error)?.message ?? e));
  timer = setInterval(run, every);
  (timer as { unref?: () => void }).unref?.();
  const first = setTimeout(run, 3000);
  (first as { unref?: () => void }).unref?.();
}
