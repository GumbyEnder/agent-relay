/**
 * #221 — a key cannot write without a ceiling.
 *
 * The review that filed this measured the platform with no limiter anywhere:
 * zero rate-limit, zero 429, zero Retry-After, one shared board snapshot, and a
 * 204 MB snapshot produced by a runaway client. "Any registered agent can post
 * unlimited missions/heartbeats/events."
 *
 * This drives the real handler with a real key, against in-memory PGlite:
 *
 *   · writes past the per-key day cap are refused with 429 + Retry-After, and
 *     the code says which allowance ran out (key vs deployment);
 *   · a refused caller can still read — the cap is on ingest, not on polling;
 *   · the global per-minute ceiling refuses independently of any one key;
 *   · a browser session (no key) is not charged;
 *   · GET /api/agent/me tells the caller what its key has spent, from the same
 *     counters the gate charges;
 *   · the count lives in the database (a refused request is still counted), so
 *     two instances share one ceiling and a deploy does not reset it.
 *
 * Run: `npx tsx scripts/test-ingest-quota.ts` (wired into `test:ci`).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handleAgentApiRequest } from "../src/lib/agent-api.server";
import { getSql } from "../src/lib/db";
import { chargeRequest, dayKey, minuteKey, quotaConfigFromEnv, readQuota } from "../src/lib/ingestQuota.server";

let passed = 0;
function check(ok: boolean, what: string) {
  if (!ok) throw new assert.AssertionError({ message: "FAIL " + what });
  passed += 1;
  console.log("  ok   " + what);
}

const GLOBAL_KEY = "k_test_quota_global";
process.env.AGENT_RELAY_API_KEY = GLOBAL_KEY;
process.env.AGENT_INGEST_PER_KEY_DAY = "2";
process.env.AGENT_REQUESTS_PER_MIN = "500";

const ORIGIN = "http://127.0.0.1:8090";
async function call(path: string, init: { method?: string; key?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = { host: "127.0.0.1:8090" };
  if (init.key) headers.authorization = `Bearer ${init.key}`;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  const res = await handleAgentApiRequest(
    new Request(ORIGIN + path, {
      method: init.method ?? "GET",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    }),
  );
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch { /* not every answer is JSON */ }
  return { status: res.status, json, headers: res.headers };
}

// ── the config reads the environment, and refuses to be talked into nonsense ──
check(quotaConfigFromEnv().perKeyDay === 2, "AGENT_INGEST_PER_KEY_DAY is read");
check(quotaConfigFromEnv().globalPerMin === 500, "AGENT_REQUESTS_PER_MIN is read");
process.env.AGENT_INGEST_PER_KEY_DAY = "lots";
check(quotaConfigFromEnv().perKeyDay === 500, "a non-numeric cap falls back to the default, not to zero");
process.env.AGENT_INGEST_PER_KEY_DAY = "2";

/**
 * The windows end with the clock's minute, and midnight is the end of one. What counts inside a window waits for the next one when
 * this one is nearly over: on CI a run went from 09:59:59.9 to 10:00:00.0, and the ceiling had started again from nothing.
 */
const roomInTheMinute = async (seconds: number) => {
  const left = 60 - new Date().getUTCSeconds();
  if (left <= seconds) await new Promise((r) => setTimeout(r, left * 1000 + 50));
};
const sql = await getSql();
await roomInTheMinute(10);
const now = new Date();
check(/^\d{4}-\d{2}-\d{2}$/.test(dayKey(now)), "the per-key window is a UTC day");
check(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(minuteKey(now)), "the global window is a UTC minute");

// ── a write past the key's allowance is a 429 a client can act on ───────────
const missionBody = { title: "quota probe", objective: "count writes", project: "proj_default" };
const first = await call("/api/agent/missions", { method: "POST", key: GLOBAL_KEY, body: missionBody });
const second = await call("/api/agent/missions", { method: "POST", key: GLOBAL_KEY, body: missionBody });
check(first.status !== 429, `write 1 of 2 is allowed (got ${first.status})`);
check(second.status !== 429, `write 2 of 2 is allowed (got ${second.status})`);

const third = await call("/api/agent/missions", { method: "POST", key: GLOBAL_KEY, body: missionBody });
check(third.status === 429, `write 3 of 2 is refused with 429 (got ${third.status})`);
check(third.json?.code === "quota_exceeded", "the refusal is coded quota_exceeded");
check(third.json?.scope === "key", "and it names the key's allowance, not the deployment's");
check(Number(third.json?.limit) === 2 && Number(third.json?.used) === 3, "the refusal reports limit and used");
const retry = Number(third.headers.get("retry-after"));
check(Number.isFinite(retry) && retry > 0 && retry <= 86400, `Retry-After is a positive second count (${retry})`);
check(third.headers.get("x-ratelimit-remaining") === "0", "x-ratelimit-remaining says zero");
check(/resume at/i.test(third.json?.error ?? ""), "the message tells a person when writes resume");

// ── reads still work: the cap is on ingest, not on polling ──────────────────
const readAfterCap = await call("/api/agent/missions", { key: GLOBAL_KEY });
check(readAfterCap.status !== 429, `a read is still served after the write cap (got ${readAfterCap.status})`);

// ── /me shows the caller its own counters ───────────────────────────────────
const me = await call("/api/agent/me", { key: GLOBAL_KEY });
check(me.status === 200 && me.json?.ok === true, "GET /me answers");
check(me.json?.quota?.perKey, "and carries the per-key allowance");
check(me.json.quota.perKey.limit === 2, "with the configured limit");
check(me.json.quota.perKey.used >= 3, `and what has been spent so far (${me.json.quota.perKey.used})`);
check(me.json.quota.global && me.json.quota.global.limit === 500, "plus the deployment-wide window");

// ── the count is in the database, not in this process ──────────────────────
const rows = (await sql`
  select count from ar_rate_buckets where bucket = ${`key:global:${dayKey(now)}`} limit 1
`) as Array<{ count: number | string | bigint }>;
const stored = Number(rows[0]?.count ?? 0);
check(stored === 3, `the refused request is counted too (stored ${stored}): a hammering client stays refused`);

// A fresh process would read the same row — prove it by reading through the
// same function the gate uses, not through the route.
const straight = await readQuota(sql, "global", now);
check(straight.perKey?.used === stored, "readQuota sees the same count the gate wrote");

// ── the global ceiling refuses without blaming any one key ────────────────
// This test has already spent part of the current minute, so the cap is set one
// above where the window actually is — a fresh-window assumption would fail at
// 12:00 and pass at 11:59, which is how a flaky suite is born.
process.env.AGENT_REQUESTS_PER_MIN = "0"; // 0 disables the deployment ceiling
const disabled = await chargeRequest(sql, { keyId: "other_key", write: true, now });
check(disabled.ok === true, "a global cap of 0 disables the deployment ceiling");

await roomInTheMinute(5);
const spentThisMinute = (await readQuota(sql, "global", new Date())).global.used;
process.env.AGENT_REQUESTS_PER_MIN = String(spentThisMinute + 1);

const g1 = await call("/api/agent/missions", { key: GLOBAL_KEY, method: "GET" });
check(g1.status !== 429, `the request that fills the window passes (${spentThisMinute + 1}/${spentThisMinute + 1})`);
const g2 = await call("/api/agent/missions", { key: GLOBAL_KEY, method: "GET" });
check(g2.status === 429, "the next is refused by the deployment ceiling");
check(g2.json?.scope === "global", "and the scope says deployment, not key");
check(Number(g2.json?.limit) === spentThisMinute + 1, "with the deployment limit reported");
process.env.AGENT_REQUESTS_PER_MIN = "500";

// ── a browser session is not charged ──────────────────────────────────────
const browserRes = await handleAgentApiRequest(
  new Request(ORIGIN + "/api/agent/me", {
    headers: { host: "127.0.0.1:8090", origin: ORIGIN, referer: ORIGIN + "/board" },
  }),
);
check(browserRes.status !== 429, "a same-origin browser call is never quota-refused");
const browserQuota = (await browserRes.clone().json()) as any;
check(browserQuota?.quota?.perKey === null, "and /me reports no per-key allowance for it");

// ── the window rolls: tomorrow is a new bucket ────────────────────────────
const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
const nextDay = await chargeRequest(sql, { keyId: "global", write: true, now: tomorrow, config: { perKeyDay: 2, globalPerMin: 500 } });
check(nextDay.ok === true, "the same key is allowed again the next UTC day");
const rowsAfter = (await sql`
  select count from ar_rate_buckets where bucket = ${`key:global:${dayKey(tomorrow)}`} limit 1
`) as Array<{ count: number | string | bigint }>;
check(Number(rowsAfter[0]?.count ?? 0) === 1, "in its own bucket — yesterday's row is untouched");
const yesterday = (await sql`
  select count from ar_rate_buckets where bucket = ${`key:global:${dayKey(now)}`} limit 1
`) as Array<{ count: number | string | bigint }>;
check(Number(yesterday[0]?.count ?? 0) === 3, "and yesterday's count still reads 3");

// ── the wiring is in the handler, not only in this test ───────────────────
const source = readFileSync(new URL("../src/lib/agent-api.server.ts", import.meta.url), "utf8");
check(/const verdict = await chargeRequest\(await getSql\(\), \{/.test(source), "handleAgentApiRequest charges before routing");
check(/if \(!verdict\.ok\) \{\n\s+return quotaResponse\(verdict, corsHeaders\(req\.headers\.get\("origin"\)\)\);/.test(source), "and answers a refusal with quotaResponse + CORS");
check(/write: req\.method !== "GET" && req\.method !== "HEAD"/.test(source), "only non-read methods charge the per-key counter");
const migration = readFileSync(new URL("../migrations/0088_agent_rate_buckets.sql", import.meta.url), "utf8");
check(/CREATE TABLE IF NOT EXISTS ar_rate_buckets/.test(migration), "0088 creates the bucket table");
check(!/user_id|email|ip_|token/i.test(migration.replace(/--.*$/gm, "")), "the table records a count, never who asked");

console.log(`\nALL ${passed} QUOTA CHECKS PASSED`);
