/**
 * CR-67 (#745) — the usage ledger, proved end to end.
 *
 * What this pins, in the order the code does it:
 *   1. every model call writes exactly ONE ledger row per provider attempt — buffered,
 *      streamed, a ladder fallback, and a side/extraction call;
 *   2. a failed or aborted call is recorded as error/aborted, with NULL tokens rather
 *      than a zero (unknown is not free);
 *   3. a whole chatLoop turn: the assistant cost row carries the same turn_id the
 *      ledger rows do, and its token totals equal the ledger's sum for that turn;
 *   4. capability uses (bz_usage) appear in the person's history as their own kind;
 *   5. the endpoint answers only the caller's rows, even when asked for someone else's;
 *   6. the CSV export's totals are the on-screen totals;
 *   7. no message text can be stored: not in a column, not in a row;
 *   8. account deletion removes the rows, and the data export includes them;
 *   9. a ledger write that fails never fails a turn (fault injection: the table is
 *      renamed out from under the writer and the reply still arrives).
 *
 * Hermetic: in-memory PGLite (every migration), a local stand-in gateway, no network
 * and no real spend.
 *
 * Run: npx tsx scripts/test-usage-ledger.ts
 */

import assert from "node:assert/strict";
import { createServer } from "node:http";

let passed = 0;
function check(ok: unknown, what: string) {
  assert.ok(ok, "FAIL " + what);
  passed += 1;
  console.log("  ok   " + what);
}

// ── a stand-in gateway: JSON, SSE, an empty completion, a 500 ────────────────
const PRICE_IN = 0.000001;
const PRICE_OUT = 0.000002;
const ANSWER = "Hello there, ready when you are.";

const gatewayHits: string[] = [];

function firstUserText(payload: any): string {
  const msgs = Array.isArray(payload?.messages) ? payload.messages : [];
  return msgs.map((m: any) => String(m?.content ?? "")).join(" ");
}

function sendSse(res: any, model: string) {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  const frame = (o: unknown) => res.write("data: " + JSON.stringify(o) + "\n\n");
  frame({ model, choices: [{ delta: { content: "Hi " } }] });
  frame({ model, choices: [{ delta: {}, finish_reason: "stop" }] });
  frame({ model, choices: [], usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } });
  res.end();
}

function handleGateway(req: any, res: any, body: string) {
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        object: "list",
        data: [
          { id: "m-primary", pricing: { prompt: String(PRICE_IN), completion: String(PRICE_OUT) } },
          { id: "m-secondary", pricing: { prompt: String(PRICE_IN), completion: String(PRICE_OUT) } },
        ],
      }),
    );
    return;
  }
  let payload: any = {};
  try { payload = JSON.parse(body); } catch { payload = {}; }
  const model = String(payload?.model ?? "");
  const text = firstUserText(payload);
  gatewayHits.push(model);
  if (text.includes("FAIL_500")) {
    res.writeHead(500, { "content-type": "text/plain" });
    res.end("upstream exploded");
    return;
  }
  if (payload?.stream === true) { sendSse(res, model); return; }
  if (text.includes("EMPTY_THEN_OK") && model !== "m-secondary") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ model, choices: [], usage: { prompt_tokens: 10, completion_tokens: 0, total_tokens: 10 } }));
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      model,
      choices: [{ message: { role: "assistant", content: ANSWER }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
  );
}

const gateway = createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk: string) => { body += chunk; });
  req.on("end", () => handleGateway(req, res, body));
});
await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", () => resolve()));
const gatewayPort = (gateway.address() as { port: number }).port;

// Before llm.ts is imported: it reads the endpoint at module load.
process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:" + gatewayPort;
process.env.BZ_CHAT_KEY = "stand-in";
process.env.BZ_CHAT_MODEL = "m-primary";
process.env.BZ_CHAT_MODELS = JSON.stringify([
  { label: "Marvin", model: "m-primary" },
  { label: "Other", model: "m-secondary" },
]);

const { recordModelCall, withUsageTurn, currentUsageTurn, myUsageHistory, myUsageCsv } =
  await import("../src/lib/buzzy/usageLedger");
const { recordUsage } = await import("../src/lib/buzzy/entitlements");
const llm = await import("../src/lib/buzzy/llm");
const server = await import("../src/lib/buzzy/server");
const portability = await import("../src/lib/buzzy/portability");
const usageHandler = (await import("../src/lib/buzzy/usage.nitro")).default;
const { getSql } = await import("../src/lib/db");
const { handleAuthRequest } = await import("../src/lib/auth/server");
const { latestDevMailFor } = await import("../src/lib/mailer");
const { H3 } = await import("h3");
const JSZip = (await import("jszip")).default;

const sql = await getSql();

async function rowsOf(turnId: string): Promise<Array<Record<string, any>>> {
  return sql.query<Record<string, any>>(
    "SELECT kind, model, status, attempt, call_index, prompt_tokens, completion_tokens, cost_usd, user_id, session_id, job_id" +
      " FROM bz_usage_ledger WHERE turn_id = $1 ORDER BY call_index, attempt",
    [turnId],
  );
}

const near = (a: unknown, b: number) => typeof a === "number" && Math.abs(a - b) < 1e-12;

// ── 1. a buffered call writes exactly one row ───────────────────────────────
console.log("\nbuffered");
const turnBuffered = "turn-buffered";
const buffered = await withUsageTurn(
  { userId: "u_a", turnId: turnBuffered, sessionId: "s_a", jobId: "j_a" },
  () => llm.chatCompletionFull([{ role: "user", content: "say hi" }]),
);
const rBuffered = await rowsOf(turnBuffered);
check(buffered.content === ANSWER, "the call answered");
check(rBuffered.length === 1, "one row for one call (got " + rBuffered.length + ")");
check(rBuffered[0]!.kind === "model_call", "kind is model_call");
check(rBuffered[0]!.status === "ok", "status ok");
check(rBuffered[0]!.attempt === 0 && rBuffered[0]!.call_index === 0, "attempt 0 of call 0");
check(rBuffered[0]!.model === "m-primary", "the model that answered is the model recorded");
check(Number(rBuffered[0]!.prompt_tokens) === 10 && Number(rBuffered[0]!.completion_tokens) === 5, "tokens are the provider's");
check(near(rBuffered[0]!.cost_usd, 10 * PRICE_IN + 5 * PRICE_OUT), "cost is prompt x in + completion x out");
check(rBuffered[0]!.user_id === "u_a", "the row names the person");
check(rBuffered[0]!.session_id === "s_a" && rBuffered[0]!.job_id === "j_a", "session and job travel with it");

// ── 2. a streamed call writes exactly one row, tokens from the usage frame ──
console.log("\nstreamed");
const turnStream = "turn-stream";
let streamedText = "";
const streamed = await withUsageTurn({ userId: "u_a", turnId: turnStream, sessionId: "s_a" }, () =>
  llm.chatCompletionStream([{ role: "user", content: "STREAM_OK please" }], undefined, (d) => { streamedText += d; }),
);
const rStream = await rowsOf(turnStream);
check(streamedText.trim().length > 0, "the words streamed to the person");
check(rStream.length === 1, "one row for one streamed call (got " + rStream.length + ")");
check(rStream[0]!.status === "ok", "status ok");
check(Number(rStream[0]!.prompt_tokens) === 7 && Number(rStream[0]!.completion_tokens) === 3, "tokens came from the last SSE usage frame");
check(near(rStream[0]!.cost_usd, 7 * PRICE_IN + 3 * PRICE_OUT), "the streamed call is priced too");

// ── 3. a side/extraction call is counted, through chatCompletion ────────────
console.log("\nextraction");
const turnSide = "turn-side";
const side = await withUsageTurn({ userId: "u_a", turnId: turnSide, sessionId: "s_a" }, () =>
  llm.chatCompletion([{ role: "user", content: "extract slots" }], { temperature: 0.2, maxTokens: 200 }),
);
const rSide = await rowsOf(turnSide);
check(typeof side === "string" && side.length > 0, "the side call answered text");
check(rSide.length === 1, "a text-only side call still writes one row (got " + rSide.length + ")");
check(Number(rSide[0]!.prompt_tokens) === 10, "with its own tokens");

// ── 4. a ladder fallback: every attempt is a row, the winner says fallback ──
console.log("\nfallback");
const turnFall = "turn-fallback";
const fallback = await withUsageTurn({ userId: "u_a", turnId: turnFall, sessionId: "s_a" }, () =>
  llm.chatCompletionFull([{ role: "user", content: "EMPTY_THEN_OK tell me" }], { model: "m-primary" }),
);
const rFall = await rowsOf(turnFall);
check(fallback.model === "m-secondary", "the answer came from the second model in the ladder");
check(rFall.length === 3, "three attempts, three rows (got " + rFall.length + ")");
check(rFall.map((r) => r.status).join(",") === "error,error,fallback", "two failed attempts, then the one that answered: " + rFall.map((r) => r.status).join(","));
check(rFall.map((r) => Number(r.attempt)).join(",") === "0,1,2", "attempt numbers are the ladder's order");
check(rFall.every((r) => Number(r.call_index) === 0), "they are all ONE call: the retries are attempts, not extra calls");
check(rFall[2]!.model === "m-secondary" && rFall[0]!.model === "m-primary", "each row names the model that burned it");
// The failed attempts reported usage (an empty completion is not free) and are priced.
check(Number(rFall[0]!.prompt_tokens) === 10 && near(rFall[0]!.cost_usd, 10 * PRICE_IN), "a failed attempt keeps its own tokens and price");

// ── 5. a failed call: status error, NULL tokens, never zero ─────────────────
console.log("\nfailed");
const turnErr = "turn-error";
await withUsageTurn({ userId: "u_a", turnId: turnErr }, async () => {
  try {
    await llm.chatCompletionFull([{ role: "user", content: "FAIL_500 now" }], { model: "m-primary" });
  } catch {
    /* the turn learns the provider failed; the ledger records it */
  }
});
const rErr = await rowsOf(turnErr);
check(rErr.length === 1, "a 500 writes one row (got " + rErr.length + ")");
check(rErr[0]!.status === "error", "status error");
check(rErr[0]!.prompt_tokens === null && rErr[0]!.completion_tokens === null, "unknown tokens are NULL, not 0");
check(rErr[0]!.cost_usd === null, "and an unknown cost is NULL");

// ── 6. an aborted call is recorded as aborted, not as a failure ─────────────
console.log("\naborted");
const realFetch = globalThis.fetch;
globalThis.fetch = ((input: any, init?: any) => {
  const body = typeof init?.body === "string" ? init.body : "";
  if (body.includes("ABORT_ME")) {
    const e = new Error("This operation was aborted");
    e.name = "AbortError";
    return Promise.reject(e);
  }
  return realFetch(input, init);
}) as typeof fetch;
const turnAbort = "turn-abort";
await withUsageTurn({ userId: "u_a", turnId: turnAbort }, async () => {
  try {
    await llm.chatCompletionFull([{ role: "user", content: "ABORT_ME now" }], { model: "m-primary" });
  } catch {
    /* cancelled */
  }
});
globalThis.fetch = realFetch;
const rAbort = await rowsOf(turnAbort);
check(rAbort.length === 1, "an aborted call writes one row");
check(rAbort[0]!.status === "aborted", "status aborted (got " + rAbort[0]!.status + ")");

// ── 7. a whole chatLoop turn: the cost row and the ledger share turn_id ─────
console.log("\nturn cost row");
const SECRET = "ZEBRA-SECRET-TOKEN";
const turn = await server.chatLoop({
  userId: "u_a",
  jobId: null,
  sessionId: null,
  message: SECRET + " please say hello",
});
check(turn.ok === true, "the turn answered: " + String((turn as any).error ?? ""));
const chatRows = await sql.query<Record<string, any>>(
  "SELECT id, turn_id, prompt_tokens, completion_tokens, cost_usd, role FROM buzzy_chat_messages WHERE user_id = 'u_a' AND role = 'assistant'",
  [],
);
check(chatRows.length === 1, "one assistant cost row for the turn");
const turnRow = chatRows[0]!;
check(typeof turnRow.turn_id === "string" && turnRow.turn_id.length > 0, "the cost row carries a turn_id");
const ledgerTurn = await rowsOf(String(turnRow.turn_id));
check(ledgerTurn.length >= 2, "the turn's model calls are in the ledger (got " + ledgerTurn.length + ")");
const summed = ledgerTurn.reduce(
  (n, r) => ({ p: n.p + Number(r.prompt_tokens ?? 0), c: n.c + Number(r.completion_tokens ?? 0) }),
  { p: 0, c: 0 },
);
check(
  Number(turnRow.prompt_tokens) === summed.p && Number(turnRow.completion_tokens) === summed.c,
  "the cost row's tokens are the ledger's sum for the same turn (" + turnRow.prompt_tokens + "/" + summed.p + ")",
);
check(new Set(ledgerTurn.map((r) => Number(r.call_index))).size === ledgerTurn.length, "each call in the turn has its own call_index");

// ── 8. a capability use (bz_usage) is joined in as its own kind ─────────────
console.log("\ncapability use");
await sql.query(
  "INSERT INTO bz_usage (user_id, scope, units, ms, status, code, model) VALUES ($1, $2, $3, $4, $5, $6, $7)",
  ["u_a", "music", 3, 1200, "ok", null, "eleven-v3"],
);
const historyA = await myUsageHistory(sql, "u_a");
const cap = historyA.entries.filter((e) => e.kind === "capability_use");
check(cap.length === 1, "the capability use is in the history");
check(cap[0]!.scope === "music" && cap[0]!.units === 3, "with its scope and units");
check(cap[0]!.prompt_tokens === null || cap[0]!.prompt_tokens === undefined, "a capability use has no tokens to claim");
check(historyA.totals.capability_uses === 1, "counted separately in the totals");
check(historyA.totals.model_calls >= 5, "the model calls are counted too (" + historyA.totals.model_calls + ")");

// 8b. QA bug G (room 17139): bz_usage carries the price the meter counted (0099),
// and the capability half of the union reads it instead of hard-coding NULL.
await recordUsage({ userId: "u_a", scope: "videobook", units: 0, ms: 0, status: "ok", code: "voice", costUsd: 0.015 });
await recordUsage({ userId: "u_a", scope: "videobook", units: 0, ms: 0, status: "failed", code: "music", costUsd: 0 });
await recordUsage({ userId: "u_a", scope: "inference", units: 1, ms: 0, status: "ok" });
const historyB = await myUsageHistory(sql, "u_a");
const capB = historyB.entries.filter((e) => e.kind === "capability_use");
check(capB.length === 4, "the priced and unpriced uses are all in the history");
const pricedB = capB.filter((e) => e.scope === "videobook" && e.cost_usd !== null);
check(pricedB.length === 2, "the video-book pieces show what they cost");
check(pricedB.some((e) => Math.abs((e.cost_usd ?? -1) - 0.015) < 1e-12 && e.units === 0), "…a priced piece carries its cost and stays units 0");
check(pricedB.some((e) => e.cost_usd === 0 && e.status === "error"), "…a failed attempt is a row at 0, visible and never free");
const unpricedB = capB.find((e) => e.scope === "inference" && e.units === 1 && e.status === "ok");
check(unpricedB?.cost_usd === null, "a use written without a price reads NULL — unknown, never assumed free");
check(historyB.totals.cost_usd !== null && historyA.totals.cost_usd !== null &&
  Math.abs((historyB.totals.cost_usd - historyA.totals.cost_usd) - 0.015) < 1e-9,
  "the day totals moved by exactly the one priced row");
let negativeRefused = false;
try {
  await sql.query("INSERT INTO bz_usage (user_id, scope, units, ms, status, cost_usd) VALUES ($1, $2, $3, $4, $5, $6)", ["u_a", "videobook", 0, 0, "ok", -1]);
} catch { negativeRefused = true; }
check(negativeRefused, "a negative price is refused by the column's CHECK");

// ── 9. the endpoint: the caller's own rows, and nobody else's ───────────────
console.log("\n/api/buzzy/usage");
const ORIGIN = "http://127.0.0.1:8090";
async function signIn(prefix: string): Promise<{ cookie: string; userId: string }> {
  const email = prefix + "-" + Date.now() + "-" + Math.random().toString(16).slice(2, 8) + "@example.com";
  const sent = await handleAuthRequest(
    new Request(ORIGIN + "/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, accept: "application/json" },
      body: JSON.stringify({ email, callbackURL: "/buzzy/talk" }),
    }),
  );
  assert.ok(sent.ok, "magic link send: " + sent.status);
  const link = latestDevMailFor(email)?.actionUrl;
  assert.ok(link, "magic link captured");
  const verified = await handleAuthRequest(new Request(link!, { headers: { accept: "text/html" } }));
  const cookie = verified.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => /session_token=./.test(c) || /session_data=./.test(c))
    .join("; ");
  assert.ok(/session_token=/.test(cookie), "the link signs in (" + verified.status + ")");
  const session = await handleAuthRequest(
    new Request(ORIGIN + "/api/auth/get-session", { headers: { cookie, accept: "application/json" } }),
  );
  const userId = (await session.json())?.user?.id;
  assert.ok(userId, "the session names the account");
  return { cookie, userId: String(userId) };
}
const app = new H3();
app.all("/**", usageHandler);
async function callUsage(path: string, cookie?: string) {
  const headers: Record<string, string> = { host: "127.0.0.1:8090", origin: ORIGIN };
  if (cookie) headers.cookie = cookie;
  const res = await app.fetch(new Request(ORIGIN + path, { headers }));
  const text = await res.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch { json = null; }
  return { status: res.status, text, json, type: res.headers.get("content-type") ?? "" };
}

const anon = await callUsage("/api/buzzy/usage");
check(anon.status === 401 && anon.json?.code === "signed_out", "signed out → 401 signed_out");

const record = (userId: string, turnId: string, prompt: number, completion: number) =>
  withUsageTurn({ userId, turnId }, () =>
    recordModelCall({
      ledger: {
        entries: [{ model: "m-primary", usage: { promptTokens: prompt, completionTokens: completion, totalTokens: prompt + completion } }],
        unreported: 0,
      },
      model: "m-primary",
      status: "ok",
    }),
  );

const A = await signIn("usage-a");
const B = await signIn("usage-b");
await record(A.userId, "api-turn-a", 100, 40);
await record(B.userId, "api-turn-b", 900, 100);

const mine = await callUsage("/api/buzzy/usage", A.cookie);
check(mine.status === 200 && mine.json?.ok === true, "GET /api/buzzy/usage → 200 ok");
check(mine.json.entries.length === 1 && mine.json.entries[0].turn_id === "api-turn-a", "only the caller's rows come back");
check(mine.json.totals.prompt_tokens === 100 && mine.json.totals.completion_tokens === 40, "the totals are the caller's");
check(mine.json.days.length === 1 && mine.json.days[0].model_calls === 1, "one day bucket, one call");
check(mine.json.limit === 200, "no query at all serves the 200-row default page, not one row (got " + mine.json.limit + ")");
check(!mine.text.includes("api-turn-b"), "the other account's turn is nowhere in the answer");
check(typeof mine.json.export === "string" && mine.json.export.startsWith("/api/buzzy/usage/export.csv"), "the answer names its own export");

const spoofed = await callUsage("/api/buzzy/usage?userId=" + encodeURIComponent(B.userId), A.cookie);
check(
  spoofed.json?.entries?.length === 1 && spoofed.json.entries[0].turn_id === "api-turn-a",
  "?userId=someone-else changes nothing: the session is the only identity",
);
check(spoofed.json?.limit === 200, "?userId only (no limit) still serves the 200-row default page (got " + spoofed.json?.limit + ")");
const offsetOnly = await callUsage("/api/buzzy/usage?offset=0", A.cookie);
check(offsetOnly.json?.limit === 200, "?offset=0 without limit serves the 200-row default page (got " + offsetOnly.json?.limit + ")");
const explicitLimit = await callUsage("/api/buzzy/usage?limit=5", A.cookie);
check(explicitLimit.json?.limit === 5, "?limit=5 still asks for 5 (got " + explicitLimit.json?.limit + ")");
const garbageLimit = await callUsage("/api/buzzy/usage?limit=abc", A.cookie);
check(garbageLimit.json?.limit === 200, "?limit=abc falls back to the default page (got " + garbageLimit.json?.limit + ")");
const theirs = await callUsage("/api/buzzy/usage", B.cookie);
check(theirs.json?.totals?.prompt_tokens === 900, "the other account sees its own spend and only that");

const csv = await callUsage("/api/buzzy/usage/export.csv", A.cookie);
check(/text\/csv/.test(csv.type), "the export is served as text/csv (got " + csv.type + ")");
const csvLines = csv.text.trim().split("\n");
check(csvLines[0] === "# BeeZilla usage export", "the CSV says what it is");
check(csvLines.includes("# Model calls,1"), "the CSV's call count is the screen's");
check(csvLines.includes("# Prompt tokens,100"), "the CSV's token total is the screen's");
const costLine = csvLines.find((l) => l.startsWith("# Estimated cost USD,")) ?? "";
const costValue = Number(costLine.split(",")[1]);
check(Math.abs(costValue - 0.00018) < 1e-12, "the CSV's cost total is the screen's (" + costLine + ")");
const headerAt = csvLines.findIndex((l) => l.startsWith("occurred_at,"));
check(headerAt > 0, "the CSV has a header row");
const dataLines = csvLines.slice(headerAt + 1).filter(Boolean);
check(dataLines.length === 1, "one CSV line per row on screen (got " + dataLines.length + ")");
check(dataLines[0]!.includes("api-turn-a") && !csv.text.includes("api-turn-b"), "the export cannot carry another account's row");

// ── 10. redaction: numbers only, by shape ───────────────────────────────────
console.log("\nno words stored");
const cols = await sql.query<Record<string, any>>(
  "SELECT column_name FROM information_schema.columns WHERE table_name = 'bz_usage_ledger'",
  [],
);
const wordish = cols.filter((c) => /message|content|text|body|file|password|secret|title/i.test(String(c.column_name)));
check(wordish.length === 0, "no column can hold words: " + (wordish.map((c) => c.column_name).join(",") || "none"));
const allRows = await sql.query<Record<string, any>>("SELECT * FROM bz_usage_ledger", []);
const blob = JSON.stringify(allRows.map((r) => Object.values(r)));
check(!blob.includes(SECRET), "the turn's message text never reached the ledger");
check(!blob.includes("please say hello"), "nor any part of what the person typed");

// ── 11. idempotency: a resent call cannot count twice ───────────────────────
console.log("\nidempotent");
const before = await sql.query<Record<string, any>>("SELECT count(*)::int AS n FROM bz_usage_ledger", []);
await sql.query(
  "INSERT INTO bz_usage_ledger (user_id, turn_id, call_index, attempt, kind, status)" +
    " VALUES ($1, $2, $3, $4, 'model_call', 'ok') ON CONFLICT (turn_id, call_index, attempt) DO NOTHING",
  ["u_a", turnBuffered, 0, 0],
);
const after = await sql.query<Record<string, any>>("SELECT count(*)::int AS n FROM bz_usage_ledger", []);
check(Number(after[0]!.n) === Number(before[0]!.n), "the same (turn, call, attempt) inserts nothing the second time");

// ── 12. account deletion removes the rows, and the export carries them ─────
console.log("\ndeletion and export");
const doomed = "u_doomed";
await record(doomed, "turn-doomed-1", 50, 10);
await record(doomed, "turn-doomed-2", 60, 20);
const receipt = await portability.deleteAccountData(sql, doomed);
check(receipt.bz_usage_ledger === 2, "the deletion receipt counts the ledger rows it removed (got " + receipt.bz_usage_ledger + ")");
const left = await sql.query<Record<string, any>>("SELECT count(*)::int AS n FROM bz_usage_ledger WHERE user_id = $1", [doomed]);
check(Number(left[0]!.n) === 0, "the account's rows are gone");
const stillA = await sql.query<Record<string, any>>("SELECT count(*)::int AS n FROM bz_usage_ledger WHERE user_id = $1", [A.userId]);
check(Number(stillA[0]!.n) === 1, "another account's rows are untouched");

const bundle = await portability.buildExportBundle(sql, A.userId);
const zip = await JSZip.loadAsync(await new Response(bundle.stream).arrayBuffer());
const usageFile = zip.file("usage.csv");
check(Boolean(usageFile), "the one-click data export includes usage.csv");
const usageText = usageFile ? await usageFile.async("string") : "";
check(usageText.includes("api-turn-a"), "…with the account's own rows in it");
check(!usageText.includes("api-turn-b"), "…and nobody else's");
// The export streams in pages: rows written in the same instant must each leave once.
await sql.query(`INSERT INTO bz_usage_ledger (user_id, turn_id, status, call_index, occurred_at)
  SELECT 'u_many', 'turn-many', 'ok', n, '2026-01-01T00:00:00Z'::timestamptz FROM generate_series(1, 250) n`, []);
const many = await JSZip.loadAsync(await new Response((await portability.buildExportBundle(sql, "u_many")).stream).arrayBuffer());
const manyLines = (await many.file("usage.csv")!.async("string")).trim().split("\n");
check(manyLines.length === 251, "every row of one instant is exported once (got " + (manyLines.length - 1) + " of 250)");

// ── 13. fault injection: a failed write never fails a turn ─────────────────
console.log("\nfault injection");
await sql.query("ALTER TABLE bz_usage_ledger RENAME TO bz_usage_ledger_offline", []);
const turnFault = "turn-fault";
let faultReply: any = null;
try {
  faultReply = await withUsageTurn({ userId: "u_a", turnId: turnFault }, () =>
    llm.chatCompletionFull([{ role: "user", content: "answer even with no ledger" }]),
  );
} catch {
  faultReply = null;
}
await sql.query("ALTER TABLE bz_usage_ledger_offline RENAME TO bz_usage_ledger", []);
check(faultReply?.content === ANSWER, "an un-writable ledger does not fail the turn");
check((await rowsOf(turnFault)).length === 0, "and nothing is written while it is gone");

console.log("\n" + passed + " checks passed");
gateway.close();
process.exit(0);

