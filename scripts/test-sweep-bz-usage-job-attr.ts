/**
 * BZ-F025 / issue #165 (card #160 PARTIAL, lane 04) — per-job usage attribution.
 *
 * What this pins, against the REAL migrations on in-memory PGlite:
 *   1. a turn that carries a jobId writes it on EVERY ledger row it makes (including
 *      a multi-attempt ladder call), and myUsageHistory / the CSV export read that
 *      exact job_id back;
 *   2. a turn with no jobId writes NULL — unknown stays unknown, never invented;
 *      the documented nesting rule (a nested turn keeps the OUTER turn) is pinned
 *      too, so an inner jobId is never stamped onto the outer turn's rows;
 *   3. two jobs' rows stay separable: per-job counts, token and cost sums computed
 *      from the rows are exact, and no job's rows borrow another's turns;
 *   4. NULL-job rows never inherit a job: SQL `job_id = 'x'` and the entry filter
 *      both exclude them, and a capability use (bz_usage — which has NO job column
 *      at all, 0051) reads back job_id NULL honestly instead of borrowing one;
 *   5. NULL cost_usd is never reported as a proven $0: unreported and unpriced
 *      calls read back null, an all-unknown window totals null (not 0), the day
 *      bucket counts them as unpriced_rows, and the CSV prints an empty cell.
 *
 * Hermetic: in-memory PGlite (every migration applied), a 127.0.0.1 stand-in price
 * gateway, no external network, no real spend. Read-side only: this sweep writes
 * usage-ledger rows through the normal writer and never touches charges, Honey
 * Drops, plans, quotas, reservations or billing amounts.
 *
 * Run: npx tsx scripts/test-sweep-bz-usage-job-attr.ts
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";

let passed = 0;
function check(ok: unknown, what: string) {
  assert.ok(ok, "FAIL " + what);
  passed += 1;
  console.log("  ok   " + what);
}

// ── a local stand-in price gateway (127.0.0.1 only — no external network) ────
const PRICE_IN = 0.000001;
const PRICE_OUT = 0.000002;
const gateway = createServer((req, res) => {
  if (/\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        object: "list",
        data: [{ id: "m-priced", pricing: { prompt: String(PRICE_IN), completion: String(PRICE_OUT) } }],
      }),
    );
    return;
  }
  res.writeHead(404, { "content-type": "text/plain" });
  res.end("not found");
});
await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", () => resolve()));
const gatewayPort = (gateway.address() as { port: number }).port;

// Before the modules load: pricing.ts reads its base url at import, and @/lib/db
// picks its backend (pglite without DATABASE_URL) at import too.
process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:" + gatewayPort;
delete process.env.DATABASE_URL;

const { recordModelCall, withUsageTurn, currentUsageTurn, myUsageHistory, usageCsv } =
  await import("../src/lib/buzzy/usageLedger");
const { getSql } = await import("../src/lib/db");

const sql = await getSql();

const near = (a: unknown, b: number) => typeof a === "number" && Math.abs(a - b) < 1e-12;

/** One logical call inside a turn. `jobId` omitted → the turn carries no job. */
async function burn(opts: {
  userId: string;
  turnId: string;
  jobId?: string | null;
  model?: string;
  prompt?: number;
  completion?: number;
  unreported?: number;
}): Promise<void> {
  const turn: { userId: string; turnId: string; jobId?: string | null } = {
    userId: opts.userId,
    turnId: opts.turnId,
  };
  if (opts.jobId !== undefined) turn.jobId = opts.jobId;
  const model = opts.model ?? "m-priced";
  const entries =
    opts.prompt === undefined
      ? []
      : [{ model, usage: { promptTokens: opts.prompt, completionTokens: opts.completion ?? 0, totalTokens: opts.prompt + (opts.completion ?? 0) } }];
  await withUsageTurn(turn, () =>
    recordModelCall({
      ledger: { entries, unreported: opts.unreported ?? 0 },
      model,
      status: "ok",
    }),
  );
}

async function rawRows(turnIds: string[]): Promise<Array<Record<string, any>>> {
  const placeholders = turnIds.map((_, i) => `$${i + 1}`).join(", ");
  return sql.query<Record<string, any>>(
    "SELECT turn_id, job_id, model, prompt_tokens, completion_tokens, cost_usd, status, kind" +
      ` FROM bz_usage_ledger WHERE turn_id IN (${placeholders}) ORDER BY id`,
    turnIds,
  );
}

/** Parse the CSV the screen exports: header index → column → data rows. */
function csvColumns(csv: string): { cols: string[]; data: string[][] } {
  const lines = csv.trim().split("\n");
  const headerAt = lines.findIndex((l) => l.startsWith("occurred_at,"));
  assert.ok(headerAt > 0, "the CSV has a header row");
  const cols = lines[headerAt]!.split(",");
  const data = lines.slice(headerAt + 1).filter(Boolean).map((l) => l.split(","));
  return { cols, data };
}

// ── 1. a jobId the caller supplies is written on every row and read back exact ──
console.log("\njob attribution: written and read back");
const U = "sweep-job-u";
// Two calls of ONE turn share the turn store, so each gets its own call_index
// (the (turn_id, call_index, attempt) key is what makes a resent call idempotent).
await withUsageTurn({ userId: U, turnId: "tA-1", jobId: "job-A" }, async () => {
  await recordModelCall({
    ledger: { entries: [{ model: "m-priced", usage: { promptTokens: 10, completionTokens: 5 } }], unreported: 0 },
    model: "m-priced",
    status: "ok",
  });
  await recordModelCall({
    ledger: { entries: [{ model: "m-priced", usage: { promptTokens: 20, completionTokens: 10 } }], unreported: 0 },
    model: "m-priced",
    status: "ok",
  });
});
// a ladder: three attempts of one call — every attempt row carries the job
await withUsageTurn({ userId: U, turnId: "tA-2", jobId: "job-A" }, () =>
  recordModelCall({
    ledger: {
      entries: [
        { model: "m-priced", usage: { promptTokens: 3, completionTokens: 1 } },
        { model: "m-priced", usage: { promptTokens: 4, completionTokens: 2 } },
        { model: "m-priced", usage: { promptTokens: 5, completionTokens: 3 } },
      ],
      unreported: 0,
    },
    model: "m-priced",
    status: "ok",
  }),
);
let seenJob: string | null | undefined;
await burn({ userId: U, turnId: "tA-seen", jobId: "job-A", prompt: 1, completion: 1 });
await withUsageTurn({ userId: U, turnId: "tA-seen2", jobId: "job-A" }, async () => {
  seenJob = currentUsageTurn()?.jobId ?? null;
});

const rA = await rawRows(["tA-1", "tA-2", "tA-seen", "tA-seen2"]);
check(rA.length === 6, "six ledger rows for the job-A turns (got " + rA.length + ")");
check(rA.every((r) => r.job_id === "job-A"), "every row — including all three ladder attempts — carries job_id 'job-A'");
check(rA.every((r) => r.kind === "model_call"), "they are all model_call rows");
check(seenJob === "job-A", "currentUsageTurn() inside the turn reports the jobId");

const histA = await myUsageHistory(sql, U);
const turnsOf = (job: string | null) =>
  histA.entries.filter((e) => e.kind === "model_call" && e.job_id === job).map((e) => e.turn_id);
check(
  histA.entries.filter((e) => e.kind === "model_call").length === 6 &&
    histA.entries.filter((e) => e.kind === "model_call").every((e) => e.job_id === "job-A"),
  "myUsageHistory reads all six rows back with the exact job_id",
);
check(
  new Set(turnsOf("job-A")).size === 3 && turnsOf("job-A").every((t) => t !== null && t.startsWith("tA-")),
  "the entries name exactly the job-A turns",
);

const csvA = usageCsv(histA);
const { cols: colsA, data: dataA } = csvColumns(csvA);
const jobColA = colsA.indexOf("job_id");
check(jobColA >= 0 && dataA.length === 6 && dataA.every((c) => c[jobColA] === "job-A"), "the CSV export's job_id column says 'job-A' on every row");

// ── 2. no jobId → NULL; unknown stays unknown ───────────────────────────────
console.log("\njob attribution: omitted stays NULL");
await burn({ userId: U, turnId: "tN-1" }); // jobId not given at all
await burn({ userId: U, turnId: "tN-2", jobId: null }); // explicitly null
await burn({ userId: U, turnId: "tN-3", jobId: undefined }); // explicitly undefined
const rN = await rawRows(["tN-1", "tN-2", "tN-3"]);
check(rN.length === 3 && rN.every((r) => r.job_id === null), "three rows written without a job: every job_id is NULL in the table");

// The documented nesting rule: a nested turn keeps the OUTER turn, so an inner
// jobId is never invented onto the outer turn's rows.
let nestedSeen: string | null | undefined;
await withUsageTurn({ userId: U, turnId: "tOuter", jobId: null }, async () => {
  nestedSeen = currentUsageTurn()?.jobId ?? null;
  await withUsageTurn({ userId: U, turnId: "tInner", jobId: "job-INNER" }, () =>
    recordModelCall({
      ledger: { entries: [{ model: "m-priced", usage: { promptTokens: 1, completionTokens: 1 } }], unreported: 0 },
      model: "m-priced",
      status: "ok",
    }),
  );
});
const rNested = await rawRows(["tOuter", "tInner"]);
check(
  rNested.length === 1 && rNested[0]!.turn_id === "tOuter" && rNested[0]!.job_id === null,
  "the nested call is written under the OUTER turn with the outer (null) job — the inner jobId is not stamped on",
);
check(nestedSeen === null, "currentUsageTurn() inside the nested turn still reports the outer turn's job (null)");

const histN = await myUsageHistory(sql, U);
const nEntries = histN.entries.filter((e) => typeof e.turn_id === "string" && e.turn_id.startsWith("tN-"));
check(nEntries.length === 3 && nEntries.every((e) => e.job_id === null), "the history reads the job-less rows back as job_id null");

// ── 3. two jobs stay exact and unmixed ──────────────────────────────────────
console.log("\njob attribution: two jobs unmixed");
await burn({ userId: U, turnId: "tA-3", jobId: "job-A", prompt: 100, completion: 50 });
await burn({ userId: U, turnId: "tB-1", jobId: "job-B", prompt: 7, completion: 3 });
await burn({ userId: U, turnId: "tB-2", jobId: "job-B", prompt: 8, completion: 2 });

const grouped = await sql.query<Record<string, any>>(
  "SELECT job_id, count(*)::int AS n," +
    " coalesce(sum(prompt_tokens), 0)::bigint AS pt, coalesce(sum(completion_tokens), 0)::bigint AS ct," +
    " sum(cost_usd)::float8 AS cost" +
    " FROM bz_usage_ledger WHERE user_id = $1 GROUP BY job_id ORDER BY job_id NULLS FIRST",
  [U],
);
const gA = grouped.find((g) => g.job_id === "job-A");
const gB = grouped.find((g) => g.job_id === "job-B");
const gNull = grouped.find((g) => g.job_id === null);
// job-A: tA-1 (10/5, 20/10) + tA-2 (3/1, 4/2, 5/3) + tA-seen (1/1) + tA-3 (100/50)
check(gA && Number(gA.n) === 7 && Number(gA.pt) === 143 && Number(gA.ct) === 72, "SQL GROUP BY job_id: job-A has 7 rows, 143 prompt + 72 completion tokens");
check(gA && near(Number(gA.cost), 143 * PRICE_IN + 72 * PRICE_OUT), "…and its cost is exactly the sum of its priced rows");
// job-B: tB-1 (7/3) + tB-2 (8/2)
check(gB && Number(gB.n) === 2 && Number(gB.pt) === 15 && Number(gB.ct) === 5, "SQL GROUP BY job_id: job-B has 2 rows, 15 prompt + 5 completion tokens");
check(gB && near(Number(gB.cost), 15 * PRICE_IN + 5 * PRICE_OUT), "…and its cost is exact, with no row from job-A in the sum");
check(gNull && Number(gNull.n) === 4, "the four unknown-job rows form their own NULL bucket (tN-1..3 + the nested outer row)");

const hist = await myUsageHistory(sql, U);
const modelEntries = hist.entries.filter((e) => e.kind === "model_call");
const sumEntries = (job: string | null) => {
  const es = modelEntries.filter((e) => e.job_id === job);
  return {
    n: es.length,
    pt: es.reduce((s, e) => s + (e.prompt_tokens ?? 0), 0),
    ct: es.reduce((s, e) => s + (e.completion_tokens ?? 0), 0),
    cost: es.every((e) => e.cost_usd === null) ? null : es.reduce((s, e) => s + (e.cost_usd ?? 0), 0),
    turns: new Set(es.map((e) => e.turn_id)),
  };
};
const eA = sumEntries("job-A");
const eB = sumEntries("job-B");
check(eA.n === 7 && eA.pt === 143 && eA.ct === 72 && near(eA.cost ?? NaN, 143 * PRICE_IN + 72 * PRICE_OUT), "the entries grouped by job_id give job-A's exact tokens and cost");
check(eB.n === 2 && eB.pt === 15 && eB.ct === 5 && near(eB.cost ?? NaN, 15 * PRICE_IN + 5 * PRICE_OUT), "…and job-B's — the two groups agree with the SQL GROUP BY");
check(
  [...eA.turns].every((t) => typeof t === "string" && t.startsWith("tA-")) &&
    [...eB.turns].every((t) => typeof t === "string" && t.startsWith("tB-")),
  "no job's rows borrow another job's turns",
);

// ── 4. unknown-job rows never inherit ───────────────────────────────────────
console.log("\njob attribution: NULL never inherits");
const byJobA = await sql.query<Record<string, any>>(
  "SELECT turn_id FROM bz_usage_ledger WHERE user_id = $1 AND job_id = 'job-A'",
  [U],
);
check(byJobA.length === 7 && byJobA.every((r) => String(r.turn_id).startsWith("tA-")), "SQL job_id = 'job-A' returns exactly job-A's seven rows");
const nullJobRows = await sql.query<Record<string, any>>(
  "SELECT turn_id FROM bz_usage_ledger WHERE user_id = $1 AND job_id IS NULL",
  [U],
);
check(nullJobRows.length === 4, "job_id IS NULL returns exactly the four unknown-job rows");
check(
  modelEntries.filter((e) => e.job_id === null).length === 4 &&
    modelEntries.filter((e) => e.job_id === "job-A").every((e) => e.job_id === "job-A"),
  "the entry-level filter keeps the same separation: unknown rows are their own bucket",
);
// A capability use: bz_usage (0051) has NO job column, so its history rows must
// read job_id NULL honestly — never borrowing the account's model-call jobs.
await sql.query("INSERT INTO bz_usage (user_id, scope, units, ms, status) VALUES ($1, 'music', 2, 900, 'ok')", [U]);
const histCap = await myUsageHistory(sql, U);
const cap = histCap.entries.filter((e) => e.kind === "capability_use");
check(cap.length === 1 && cap[0]!.job_id === null, "the capability use reads back job_id NULL — bz_usage has no job column and nothing invents one");

// ── 5. NULL cost_usd is never a proven $0 ───────────────────────────────────
console.log("\ncost: unknown is NULL, never 0");
const U2 = "sweep-cost-u";
// unreported: the provider ran the call and sent no usage frame
await burn({ userId: U2, turnId: "tU-1", jobId: "job-C", unreported: 1 });
// a model the price gateway does not list: tokens real, price unknown
await burn({ userId: U2, turnId: "tU-2", jobId: "job-C", model: "m-unlisted", prompt: 10, completion: 5 });
const rU = await rawRows(["tU-1", "tU-2"]);
check(rU.length === 2 && rU.every((r) => r.cost_usd === null), "both unknown-cost rows carry cost_usd NULL in the table");
check(rU.find((r) => r.turn_id === "tU-1")?.prompt_tokens === null, "the unreported call has NULL tokens too — silence is not zero");
check(Number(rU.find((r) => r.turn_id === "tU-2")?.prompt_tokens) === 10, "the unlisted model keeps its real tokens");

const histU = await myUsageHistory(sql, U2);
check(histU.entries.length === 2 && histU.entries.every((e) => e.cost_usd === null), "the history reads every cost back null — never 0");
check(histU.totals.cost_usd === null, "an all-unknown window totals NULL, not $0");
check(histU.totals.unpriced_rows === 2, "both rows are counted as unpriced");
check(histU.days.length === 1 && histU.days[0]!.cost_usd === null && histU.days[0]!.unpriced_rows === 2, "the day bucket says the same");

// one priced row joins: the total is that row's cost — the unknown rows add
// nothing to it, and nothing is zeroed out.
await burn({ userId: U2, turnId: "tU-3", jobId: null, prompt: 10, completion: 5 });
const histM = await myUsageHistory(sql, U2);
check(near(histM.totals.cost_usd ?? NaN, 10 * PRICE_IN + 5 * PRICE_OUT), "with one priced row the total is exactly that row's cost");
check(histM.totals.unpriced_rows === 2, "the two unknown rows are still counted as unpriced beside it");
const { cols: colsM, data: dataM } = csvColumns(usageCsv(histM));
const costCol = colsM.indexOf("cost_usd");
check(dataM.length === 3, "the CSV carries all three rows");
check(dataM.filter((c) => c[costCol] === "").length === 2, "the CSV prints an EMPTY cell for the unknown costs, never 0");
check(dataM.some((c) => near(Number(c[costCol]), 10 * PRICE_IN + 5 * PRICE_OUT)), "…and the real cost prints as its number");

gateway.close();
console.log("\n" + passed + " checks passed");
process.exit(0);