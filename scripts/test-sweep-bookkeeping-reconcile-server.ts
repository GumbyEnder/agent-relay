#!/usr/bin/env tsx
/**
 * #21097 item 3 / brief #21103 option B — the deterministic bookkeeping
 * reconciliation, pinned HERMETICALLY against the real server turn.
 *
 * The live bug (buzzygrok #21097 item 3, live #1012 reconciliation): on
 * /buzzy/talk, asking for the bookkeeping-prep recipe with a December 2026
 * worksheet AUTO-MATCHED R2 to S2 on date+amount while R3 (the same $25.00)
 * was marked missing in bank; the summary showed a combined net difference;
 * several amounts rendered as "$[not in your table]". A second conversation
 * combined receipt R13 (-$6.00) and statement S12 (+$6.00) into one "$12.00
 * difference" row instead of listing them separately as unmatched.
 *
 * Pinned here, through server.chatLoop on the in-memory PGlite fallback:
 *  (a) fresh no-job chat, buzzygrok's verbatim repro 1: exact 1:1 pairs with
 *      both refs (R1↔S1 $42.15, R4↔S3 -$12.50), R2/R3/S2 HELD (R2 never
 *      matched to S2 alone, R3 never marked missing), separate unmatched
 *      lists + exact signed totals, ZERO "[not in your table]", no document,
 *      no jobs row, zero external network, and the reply model NEVER called;
 *  (b) the second repro (semicolon-separated R11-R13 / S11-S13): R13 -$6.00
 *      ONLY under unmatched receipts, S12 +$6.00 ONLY under unmatched
 *      statement lines, NO "$12.00" and no combined difference anywhere;
 *  (c) a malformed/duplicate/missing-ref message asks the owner to correct it
 *      — no worksheet from partial data, model mock NOT used for arithmetic;
 *  (d) the follow-up explicit confirmation ("confirm R2 S2") in the same
 *      conversation: R2↔S2 becomes a confirmed pair, R3 re-resolves into
 *      unmatched receipts, and ONLY the named pair was confirmed;
 *  (e) an ACTIVE bookkeeping-prep job reuses the same deterministic pass;
 *  (f) the figure guard still strips an unrelated invented figure passed
 *      alongside the deterministic calcTexts evidence.
 *
 * Hermetic wiring (the test-sweep-complaint-correction-routing pattern): a
 * local node:http stand-in gateway on 127.0.0.1 is the only LLM endpoint,
 * globalThis.fetch is stubbed (every external URL is blocked and recorded),
 * dns.lookup is stubbed, and DATABASE_URL is deleted so the turn runs on the
 * in-memory PGlite fallback. No network, no spend, no paid model calls.
 *
 * Run: npx tsx scripts/test-sweep-bookkeeping-reconcile-server.ts
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createRequire, syncBuiltinESMExports } from "node:module";

// ── hermetic wiring ─────────────────────────────────────────────────────────
const dnsPromises = createRequire(import.meta.url)("node:dns/promises") as { lookup: unknown };
dnsPromises.lookup = async () => [{ address: "104.18.32.47", family: 4 }];
syncBuiltinESMExports();

delete process.env.DATABASE_URL;
process.env.BZ_BRAVE_KEY = "sweep-c…older";

let failures = 0;
function check(ok: unknown, what: string) {
  try {
    assert.ok(ok, what);
    console.log("  ok   " + what);
  } catch (e: any) {
    failures += 1;
    console.log("  FAIL " + what + " — " + e.message);
  }
}

const { runBookkeepingReconcilePass, bookkeepingFigureEvidence } = await import("../src/lib/buzzy/bookkeepingReconcile");
const { matchReceiptsToStatement, formatMatchTotal } = await import("../src/lib/buzzy/receiptStatementMatch");
const { stripUnverifiedTableFigures, parsePastedTables } = await import("../src/lib/buzzy/dataSheet");

// buzzygrok's verbatim first reproduction (#21097 item 3).
const HELD_CHECK_MARKER = "Held for your confirmation (";
const REPRO1 =
  "use the bookkeeping-prep recipe for a December 2026 draft worksheet, replying in chat without creating files. " +
  "Receipts: R1 Dec 2 Office Depot paper $42.15; R2 Dec 3 client lunch $25.00; R3 Dec 4 parking $25.00; " +
  "R4 Dec 5 hardware refund -$12.50; R5 Dec 6 printer ink $19.99; R6 Dec 7 taxi $31.40. " +
  "Statement: S1 Dec 2 Office Depot $42.15; S2 Dec 4 card payment $25.00; S3 Dec 5 hardware refund -$12.50; " +
  "S4 Dec 6 printer supplies $20.00; S5 Dec 8 bank fee $8.75.";
// The second reproduction: semicolon-separated R11-R13 / S11-S13.
const REPRO2 =
  "Prepare a draft bookkeeping worksheet for December 2026 matching these receipts to this bank statement, " +
  "reply in chat only: R11 Dec 10 stationery $18.40; R12 Dec 11 coffee $4.50; R13 cable Dec 12 -$6.00; " +
  "S11 Dec 10 stationery $18.40; S12 cable Dec 12 $6.00; S13 Dec 13 bank fee $3.25.";

// ── the mocked gateway: it must NEVER be called for arithmetic on these turns ─
const gw = { main: 0, stream: 0, other: 0 };
const scenario = { reply: "MODEL-REPLY-SHOULD-NOT-BE-USED" };
function handleGateway(req: any, res: any, body: string) {
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "m-primary", pricing: { prompt: "0.000001", completion: "0.000002" } }] }));
    return;
  }
  let payload: any = {};
  try { payload = JSON.parse(body); } catch { payload = {}; }
  if (payload?.stream === true) {
    gw.stream += 1;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.write(`data: ${JSON.stringify({ model: "m-primary", choices: [{ delta: { content: scenario.reply } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ model: "m-primary", choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }
  gw.main += 1;
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ model: "m-primary", choices: [{ message: { role: "assistant", content: scenario.reply }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
}
const gateway = createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk: string) => { body += chunk; });
  req.on("end", () => handleGateway(req, res, body));
});
await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", () => resolve()));
const gatewayPort = (gateway.address() as { port: number }).port;

process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:" + gatewayPort;
process.env.BZ_CHAT_KEY = "***";
process.env.BZ_CHAT_MODEL = "m-primary";
process.env.BZ_EXTRACT_MODEL = "m-primary";

const server = await import("../src/lib/buzzy/server");
const { getSql } = await import("../src/lib/db");
const sql = await getSql();

const realFetch = globalThis.fetch.bind(globalThis);
const externalAttempts: string[] = [];
globalThis.fetch = ((input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url)) return realFetch(input, init);
  if (url.startsWith("https://api.search.brave.com/")) {
    return Promise.resolve(new Response(JSON.stringify({ web: { results: [] } }), { status: 200, headers: { "content-type": "application/json" } }));
  }
  externalAttempts.push(url);
  return Promise.reject(new Error(`bookkeeping-reconcile test blocked an external fetch: ${url}`));
}) as typeof fetch;

async function jobsForUser(userId: string): Promise<number> {
  const rows = await sql.query<Record<string, any>>("SELECT count(*)::int AS n FROM buzzy_jobs WHERE user_id = $1", [userId]);
  return Number(rows[0]?.n ?? 0);
}
async function messagesForSession(sessionId: string): Promise<Array<{ role: string; content: string; model: string | null }>> {
  return await sql.query<Record<string, any>>(
    "SELECT role, content, model FROM buzzy_chat_messages WHERE session_id = $1 ORDER BY created_at ASC, id ASC",
    [sessionId],
  ) as any;
}

// ── (a) FRESH NO-JOB CHAT — repro 1, the live bug ────────────────────────────
console.log("\n(a) fresh no-job chat — buzzygrok's verbatim repro 1");
{
  const userId = "u_bkr_a";
  const jobsBefore = await jobsForUser(userId);
  check(jobsBefore === 0, "no jobs row exists for the user before the turn");
  const mainBefore = gw.main;
  const streamBefore = gw.stream;
  const turn = await server.chatLoop({ userId, jobId: null, sessionId: null, message: REPRO1 });
  const reply = String((turn as any).reply ?? "");

  check((turn as any).ok === true, `the turn answered (err=${String((turn as any).error ?? "")})`);
  check(reply.includes("R1 ↔ S1") && reply.includes("$42.15"), "the reply contains the R1 ↔ S1 pair at $42.15 (both refs)");
  check(reply.includes("R4 ↔ S3") && reply.includes("-$12.50"), `the reply contains the R4 ↔ S3 negative refund pair at ${formatMatchTotal(-1250)}`);
  check(!reply.includes("R2 ↔ S2"), "R2 was NOT automatically matched to S2 — the live auto-match bug is gone");
  check(reply.includes("Held for your confirmation (") && reply.includes("$25.00") && reply.includes("R2") && reply.includes("R3") && reply.includes("S2"), "R2/R3/S2 are HELD for owner confirmation at $25.00");
  check(!/- R3 —/.test(reply), "R3 is NOT marked missing/unmatched — it is held");
  check(reply.includes("- R5 — printer ink (Dec 6) — $19.99") && reply.includes("- R6 — taxi (Dec 7) — $31.40"), "R5 $19.99 and R6 $31.40 are under unmatched receipts");
  check(reply.includes("- S4 — printer supplies (Dec 6) — $20.00") && reply.includes("- S5 — bank fee (Dec 8) — $8.75"), "S4 $20.00 and S5 $8.75 are under unmatched statement lines");

  // The exact totals, computed in the test from the matcher itself.
  const receipts = [
    { ref: "R1", amountCents: 4215 }, { ref: "R2", amountCents: 2500 }, { ref: "R3", amountCents: 2500 },
    { ref: "R4", amountCents: -1250 }, { ref: "R5", amountCents: 1999 }, { ref: "R6", amountCents: 3140 },
  ];
  const statements = [
    { ref: "S1", amountCents: 4215 }, { ref: "S2", amountCents: 2500 }, { ref: "S3", amountCents: -1250 },
    { ref: "S4", amountCents: 2000 }, { ref: "S5", amountCents: 875 },
  ];
  const expected = matchReceiptsToStatement(receipts, statements);
  check(expected.matchedTotalCents === 2965 && expected.unmatchedReceiptTotalCents === 5139 && expected.unmatchedStatementTotalCents === 2875, "the test-computed matcher totals are 2965 / 5139 / 2875 cents");
  check(
    reply.includes(`Matched total: ${formatMatchTotal(expected.matchedTotalCents)}`) &&
      reply.includes(`Unmatched receipts total: ${formatMatchTotal(expected.unmatchedReceiptTotalCents)}`) &&
      reply.includes(`Unmatched statement lines total: ${formatMatchTotal(expected.unmatchedStatementTotalCents)}`),
    "the reply's three totals equal matchReceiptsToStatement's output exactly",
  );

  check(!reply.includes("[not in your table]"), "ZERO occurrences of [not in your table] in the reply");
  check(!reply.includes("isn't in the cells of the table"), "zero prose figure-guard placeholders");
  check((turn as any).document === undefined && (turn as any).artifacts === undefined, "no document field and no artifacts on the response");
  check((turn as any).draft === undefined, "no draft/file flag on the response");
  const jobsAfter = await jobsForUser(userId);
  check(jobsAfter === jobsBefore, `NO jobs row created on the fresh no-job arming (${jobsBefore} → ${jobsAfter})`);
  check(gw.main === mainBefore && gw.stream === streamBefore, `the reply model was NEVER called for this turn (gw.main ${mainBefore} → ${gw.main}, gw.stream ${streamBefore} → ${gw.stream})`);
  check(!reply.includes("MODEL-REPLY-SHOULD-NOT-BE-USED"), "the model's text is nowhere in the reply — the deterministic worksheet IS the reply");
  check(reply.includes("no files were created and nothing was sent"), "the reply states chat-only / draft-only");

  // The turn persisted its own two message rows (the conversation continues).
  const sess = String((turn as any).sessionId ?? "");
  check(sess !== "", "the sessionless turn minted and reported a session");
  const msgs = await messagesForSession(sess);
  check(msgs.length === 2 && msgs[0].role === "user" && msgs[1].role === "assistant" && msgs[1].model === "bookkeeping-reconcile", `the turn persisted user+assistant rows with the bookkeeping-reconcile model tag (got ${JSON.stringify(msgs.map((m) => [m.role, m.model]))})`);
  check(externalAttempts.length === 0, `ZERO external (non-127.0.0.1) network attempts (got ${JSON.stringify(externalAttempts)})`);

  // ── (d) FOLLOW-UP EXPLICIT CONFIRMATION, same conversation ─────────────────
  console.log("\n(d) follow-up explicit confirmation in the same conversation");
  const confMainBefore = gw.main;
  const conf = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R2 S2" });
  const confReply = String((conf as any).reply ?? "");
  check((conf as any).ok === true, `the confirmation turn answered (err=${String((conf as any).error ?? "")})`);
  check(confReply.includes("R2 ↔ S2") && confReply.includes("Confirmed by the owner: R2 ↔ S2"), "R2 ↔ S2 became a CONFIRMED pair");
  check(confReply.includes("- R3 — parking (Dec 4) — $25.00"), "R3 re-resolved into unmatched receipts after R2 took S2 (confirmCandidatePair semantics)");
  check(confReply.includes("Matched total: $54.65") && confReply.includes("Unmatched receipts total: $76.39"), "the re-resolved totals are $54.65 matched / $76.39 unmatched receipts");
  check(!confReply.includes(HELD_CHECK_MARKER), "nothing else is held — only the named pair was confirmed");
  check(gw.main === confMainBefore, `the confirmation never triggered a model fallback either (gw.main ${confMainBefore} → ${gw.main})`);
  check(externalAttempts.length === 0, "still zero external network attempts after the confirmation turn");
}

// ── (b) SECOND CONVERSATION — the R13/S12 "$12.00 difference" bug ────────────
console.log("\n(b) second fresh conversation — semicolon-separated R11-R13 / S11-S13");
{
  const userId = "u_bkr_b";
  const turn = await server.chatLoop({ userId, jobId: null, sessionId: null, message: REPRO2 });
  const reply = String((turn as any).reply ?? "");
  check((turn as any).ok === true, `the turn answered (err=${String((turn as any).error ?? "")})`);
  check(reply.includes("R11 ↔ S11") && reply.includes("$18.40"), "the exact signed match R11 ↔ S11 at $18.40 is present with both refs");
  check(reply.includes("- R13 — cable (Dec 12) — -$6.00"), "R13 -$6.00 is listed ONLY under unmatched receipts");
  check(reply.includes("- S12 — cable (Dec 12) — $6.00"), "S12 +$6.00 is listed ONLY under unmatched statement lines");
  check(!reply.includes("$12.00"), "NO $12.00 string anywhere — -6.00 and +6.00 were NEVER combined");
  check(!/net difference|combined/i.test(reply), "no combined net-difference wording");
  check(!reply.includes("[not in your table]"), "zero [not in your table] placeholders");
  check((turn as any).document === undefined && (turn as any).artifacts === undefined, "no file produced");
  check((await jobsForUser(userId)) === 0, "no job created");
  check(externalAttempts.length === 0, "still zero external network attempts");
}

// ── (c) MALFORMED ENTRIES — ask the owner to correct, never partial data ─────
console.log("\n(c) malformed / duplicate / missing-ref entries");
{
  const userId = "u_bkr_c";
  const mainBefore = gw.main;
  const turn = await server.chatLoop({
    userId,
    jobId: null,
    sessionId: null,
    message:
      "Use the bookkeeping-prep recipe for a draft worksheet. Receipts: R1 Dec 2 paper $42.15; " +
      "R2 Dec 3 lunch $25.00; R2 Dec 4 taxi $10.00; R3 Dec 5 ink abc; Dec 6 misc $19.99. " +
      "Statement: S1 Dec 2 paper $42.15; S2 Dec 3 lunch $25.00.",
  });
  const reply = String((turn as any).reply ?? "");
  check((turn as any).ok === true, `the malformed turn answered (err=${String((turn as any).error ?? "")})`);
  check(/correct/i.test(reply), "the reply asks the owner to CORRECT the entries");
  check(reply.includes("R2") && reply.includes("R3"), "the reply names the offending refs (duplicate R2, unreadable R3 amount)");
  check(!reply.includes("Bookkeeping worksheet") && !reply.includes("Matched 1:1"), "NO worksheet was emitted from partial data");
  check(gw.main === mainBefore, `the model mock was NOT used for arithmetic (gw.main ${mainBefore} → ${gw.main})`);
  check((await jobsForUser(userId)) === 0, "no job created on the malformed turn");
  check(externalAttempts.length === 0, "still zero external network attempts");
}

// ── (e) ACTIVE BOOKKEEPING-PREP JOB reuses the same pass ─────────────────────
console.log("\n(e) an active bookkeeping-prep job reuses the same deterministic pass");
{
  const userId = "u_bkr_e";
  const jobId = "job_bkr_e_1";
  // Seeded exactly as POST /api/buzzy/recipes/bookkeeping-prep/start leaves it:
  // the recipe id travels under data.recipe (journeyIdFromData reads it).
  await sql.query(
    `INSERT INTO buzzy_jobs (id, user_id, template, title, status, data, updated_at)
     VALUES ($1, $2, 'invoice', $3, 'Not started', $4::jsonb, now())`,
    [jobId, userId, "December bookkeeping", JSON.stringify({ recipe: "bookkeeping-prep", outcome: "Reconcile December", boundary: "Draft only." })],
  );
  const jobsBefore = await jobsForUser(userId);
  const mainBefore = gw.main;
  const turn = await server.chatLoop({ userId, jobId, sessionId: "sess_bkr_e_1", message: REPRO1 });
  const reply = String((turn as any).reply ?? "");
  check((turn as any).ok === true, `the active-job turn answered (err=${String((turn as any).error ?? "")})`);
  check(reply.includes("R1 ↔ S1") && reply.includes("Held for your confirmation ("), "the active bookkeeping-prep job got the SAME deterministic worksheet");
  check(!reply.includes("R2 ↔ S2"), "the active-job path also holds R2/R3/S2 instead of auto-matching");
  check((await jobsForUser(userId)) === jobsBefore, `no NEW job row created by the turn (${jobsBefore} → ${await jobsForUser(userId)})`);
  check(gw.main === mainBefore, `the active-job deterministic turn never called the reply model (gw.main ${mainBefore} → ${gw.main})`);
  check(externalAttempts.length === 0, "still zero external network attempts");
}

// ── (f) FIGURE GUARD — deterministic evidence in, invented figure out ────────
console.log("\n(f) the figure guard still blocks an invented figure beside the evidence");
{
  const pass = runBookkeepingReconcilePass({ message: REPRO1 });
  const evidenceTexts = pass.evidenceTexts ?? [];
  check(evidenceTexts.length > 0 && evidenceTexts[0] === pass.reply, "the pass hands the server its exact deterministic evidence texts");
  // The same ev construction server.ts uses: the worksheet figures as calcTexts,
  // the owner's message as ownerText, and a pasted pipe table arming the guard
  // (the parser is run-based, so the paste sits behind a blank line).
  const msgWithTable = REPRO1 + "\n\n| item | amount |\n| --- | --- |\n| ink | 19.99 |\n| taxi | 31.40 |";
  const ev = bookkeepingFigureEvidence({ evidenceTexts, message: msgWithTable, historyOwnerTexts: [], inJourney: false });
  check((ev.pastedTables?.length ?? 0) > 0, "the pasted table arms stripUnverifiedTableFigures (review 15463 hold 1)");
  const dirty = (pass.reply ?? "") + "\nThe month's total came to $999.99, a 3 percent margin.";
  const guarded = stripUnverifiedTableFigures(dirty, ev);
  check(guarded.stripped.some((s) => s.includes("999.99")), `the invented $999.99 IS stripped even with the deterministic evidence wired (got ${JSON.stringify(guarded.stripped)})`);
  check(!guarded.text.includes("999.99"), "the invented figure does not survive");
  for (const fig of ["$42.15", "-$12.50", "$29.65", "$51.39", "$28.75"]) {
    check(guarded.text.includes(fig), `the deterministic figure ${fig} survives the armed guard`);
  }
  // And the same wiring through parsePastedTables proves the server-side parse.
  check(parsePastedTables(msgWithTable).length === 1, "the server-side pasted-table parse finds the one pipe table in the same message");
}

// ── (g) REVIEWER DEFECTS (#21164 item 2) — multi-turn through chatLoop ───────
console.log("\n(g) reviewer defects 1-5 — multi-turn through the real server turn");
{
  // Defect 1: a NEGATION or QUESTION after a held worksheet never confirms.
  const userId = "u_bkr_g1";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: REPRO1 });
  const sess1 = String((t1 as any).sessionId ?? "");
  for (const msg of ["Do not match R2 with S2", "Don't confirm R2 S2", "Does R2 match S2?"]) {
    const neg = await server.chatLoop({ userId, jobId: null, sessionId: sess1, message: msg });
    const negReply = String((neg as any).reply ?? "");
    check(!negReply.includes("Confirmed by the owner"), `defect 1: "${msg}" is never answered with "Confirmed by the owner"`);
    check(!negReply.includes("R2 ↔ S2"), `defect 1: "${msg}" never pairs R2 with S2`);
  }
  // (These turns are not confirmations, so they are free to fall through to the
  // ordinary conversational turn — what is pinned is that NOTHING was confirmed.)
  // ... while the explicit affirmative still confirms in the same conversation.
  const aff = await server.chatLoop({ userId, jobId: null, sessionId: sess1, message: "please confirm R2 and S2" });
  check(String((aff as any).reply ?? "").includes("Confirmed by the owner: R2 ↔ S2"), "defect 1: the explicit affirmative \"please confirm R2 and S2\" STILL confirms");
  check(externalAttempts.length === 0, "still zero external network attempts after the defect-1 turns");
}
{
  // Defect 2: confirming a SECOND held group keeps the FIRST confirmation.
  const userId = "u_bkr_g2";
  const TWO_GROUPS =
    "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 paper $25.00; R2 Dec 3 pen $25.00; " +
    "R3 Dec 4 ink $30.00; R4 Dec 5 toner $30.00. Statement: S1 Dec 2 paper $25.00; S2 Dec 4 ink $30.00.";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: TWO_GROUPS });
  const sess = String((t1 as any).sessionId ?? "");
  check(String((t1 as any).reply ?? "").includes(HELD_CHECK_MARKER), "defect 2 fixture: the worksheet holds both groups");
  const c1 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R1 S1" });
  check(String((c1 as any).reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), "defect 2: the first confirmation lands through chatLoop");
  const c2 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R3 S2" });
  const reply = String((c2 as any).reply ?? "");
  check(reply.includes("R1 ↔ S1") && reply.includes("R3 ↔ S2"), `defect 2: BOTH confirmations survive the second confirmation turn (got ${JSON.stringify(reply.slice(0, 120))})`);
  check(!reply.includes(HELD_CHECK_MARKER), "defect 2: nothing is left held after both confirmations");
  check(externalAttempts.length === 0, "still zero external network attempts after the defect-2 turns");
}
{
  // Defect 3: the LATEST corrected entries win — the old R6 error is never repeated.
  const userId = "u_bkr_g3";
  const BROKEN =
    "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 paper $42.15; R2 Dec 3 lunch $25.00; " +
    "R3 Dec 4 parking $25.00; R6 Dec 6 hardware. Statement: S1 Dec 2 paper $42.15; S2 Dec 3 lunch $25.00.";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: BROKEN });
  const sess = String((t1 as any).sessionId ?? "");
  check(/R6/.test(String((t1 as any).reply ?? "")) && /correct/i.test(String((t1 as any).reply ?? "")), "defect 3 fixture: the unreadable R6 amount asks to correct");
  const FIXED = BROKEN.replace("R6 Dec 6 hardware.", "R6 Dec 6 hardware $18.00.");
  const t2 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: FIXED });
  check(String((t2 as any).reply ?? "").includes("Bookkeeping worksheet"), "defect 3: the corrected full resend renders the worksheet");
  const t3 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R2 S2" });
  const reply = String((t3 as any).reply ?? "");
  check(reply.includes("Confirmed by the owner: R2 ↔ S2"), "defect 3: the confirmation after the fix confirms R2 ↔ S2");
  check(!reply.includes("R6 has no readable amount"), `defect 3: the reply NEVER repeats the old R6 amount error (got ${JSON.stringify(reply.slice(0, 160))})`);
  check(externalAttempts.length === 0, "still zero external network attempts after the defect-3 turns");
}
{
  // Defect 4: a one-sided follow-up COMBINES with the earlier entries.
  const userId = "u_bkr_g4";
  const ONLY_RECEIPTS = "use the bookkeeping-prep recipe for a draft worksheet. Receipts: R1 Dec 2 Office Depot paper $42.15; R2 Dec 3 client lunch $25.00";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: ONLY_RECEIPTS });
  const sess = String((t1 as any).sessionId ?? "");
  check(/missing side/i.test(String((t1 as any).reply ?? "")), "defect 4 fixture: receipts-only asks for the statement side");
  const t2 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "Statement: S1 Dec 2 Office Depot $42.15" });
  const reply = String((t2 as any).reply ?? "");
  check(reply.includes("R1 ↔ S1") && reply.includes("$42.15"), `defect 4: the statement follow-up COMBINES with the earlier receipts into a worksheet (got ${JSON.stringify(reply.slice(0, 120))})`);
  check(!/missing side/i.test(reply), "defect 4: the owner is NOT asked to resend both sides");
  check(externalAttempts.length === 0, "still zero external network attempts after the defect-4 turns");
}
{
  // Defect 5: a pipe-table row naming a ref is an entry; a trailing minus is flagged.
  const userId = "u_bkr_g5";
  const PIPE = "use the bookkeeping-prep recipe: R1 Paper $42.15\n| R2 | Lunch | $25.00 |\nStatement: S1 Paper $42.15";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: PIPE });
  const reply = String((t1 as any).reply ?? "");
  check(reply.includes("- R2 — Lunch — $25.00"), `defect 5: the pipe-table row R2 is NOT silently dropped (got ${JSON.stringify(reply.slice(0, 160))})`);
  const t2 = await server.chatLoop({ userId: "u_bkr_g5b", jobId: null, sessionId: null, message: "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 refund $12.50-. Statement: S1 Dec 2 purchase $12.50." });
  const reply2 = String((t2 as any).reply ?? "");
  check(reply2.includes("$12.50-") && !reply2.includes("R1 ↔ S1"), `defect 5: the trailing-minus form is flagged, NEVER matched as positive (got ${JSON.stringify(reply2.slice(0, 160))})`);
  check(externalAttempts.length === 0, "still zero external network attempts after the defect-5 turns");
}

// ── (h) REVIEWER #21194 ITEM 2 — allowlist rejections, multi-worksheet
//        isolation and confirmed-state preservation, through the real turn ───
console.log("\n(h) #21194 item 2 — allowlist confirmations, worksheet isolation, confirmed replay (server)");
{
  // The four rejection strings (curly apostrophes included) are never
  // confirmations, both at the parser and through the real turn.
  const userId = "u_bkr_h1";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: REPRO1 });
  const sess = String((t1 as any).sessionId ?? "");
  check(String((t1 as any).reply ?? "").includes(HELD_CHECK_MARKER), "#21194 fixture: the worksheet holds candidates");
  for (const msg of [
    "R1 and S1 don\u2019t match",
    "I\u2019m not sure whether to match R1 with S1",
    "I refuse to confirm R1 S1",
    "Wait before you confirm R1 S1",
  ]) {
    const r = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: msg });
    const rr = String((r as any).reply ?? "");
    check(!rr.includes("Confirmed by the owner"), `#21194: "${msg}" is never answered with "Confirmed by the owner"`);
    check(!rr.includes("R1 ↔ S1"), `#21194: "${msg}" never pairs R1 with S1`);
  }
  const aff = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R2 S2" });
  check(String((aff as any).reply ?? "").includes("Confirmed by the owner: R2 ↔ S2"), "#21194: the explicit affirmative \"confirm R2 S2\" still confirms");
  check(externalAttempts.length === 0, "still zero external network attempts after the #21194 rejection turns");
}
{
  // Multi-worksheet isolation: a SECOND full worksheet reusing refs R1/R2/S1
  // must not resurrect R9/$900.00 from the first worksheet, and the
  // first worksheet's confirmation must not carry into the second.
  const userId = "u_bkr_h2";
  const WS1 =
    "use the bookkeeping-prep recipe: Receipts: R9 November hotel $900.00; R1 Nov 2 paper $25.00; R2 Nov 3 pen $25.00. " +
    "Statement: S1 Nov 2 paper $25.00.";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: WS1 });
  const sess = String((t1 as any).sessionId ?? "");
  check(String((t1 as any).reply ?? "").includes("$900.00"), "#21194 fixture: worksheet 1 shows R9 $900.00");
  const WS2 =
    "Prepare a draft bookkeeping worksheet for December matching these receipts to the bank statement: " +
    "Receipts: R1 Dec 5 hotel $120.00; R2 Dec 6 hotel $120.00. Statement: S1 Dec 5 hotel $120.00.";
  const t2 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: WS2 });
  const r2 = String((t2 as any).reply ?? "");
  check(r2.includes("Bookkeeping worksheet") && !r2.includes("$900.00") && !r2.includes("R9"), `#21194: worksheet 2 shows ONLY December — R9/$900.00 never returns (got ${JSON.stringify(r2.slice(0, 120))})`);
  const t3 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R1 S1" });
  const r3 = String((t3 as any).reply ?? "");
  check(r3.includes("Confirmed by the owner: R1 ↔ S1"), `#21194: confirm R1 S1 lands within worksheet 2 (got ${JSON.stringify(r3.slice(0, 120))})`);
  check(!r3.includes("$900.00") && !r3.includes("R9"), `#21194: R9/$900.00 from worksheet 1 is ABSENT from the confirmation reply`);
  check(!r3.includes("R2 ↔ S1"), `#21194: worksheet 1's state did not carry into worksheet 2's confirmation`);
  check(externalAttempts.length === 0, "still zero external network attempts after the multi-worksheet turns");
}
{
  // Adding a one-sided entry after confirming a pair keeps the pair confirmed.
  const userId = "u_bkr_h3";
  const W = "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 paper $25.00; R2 Dec 3 pen $25.00. Statement: S1 Dec 2 paper $25.00.";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: W });
  const sess = String((t1 as any).sessionId ?? "");
  check(String((t1 as any).reply ?? "").includes(HELD_CHECK_MARKER), "#21194 fixture: the pair group is held");
  const t2 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R1 S1" });
  check(String((t2 as any).reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), "#21194 fixture: the pair is confirmed");
  const t3 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "Statement: S3 bank fee $8.75" });
  const r3 = String((t3 as any).reply ?? "");
  check(r3.includes("R1 ↔ S1") && r3.includes("Confirmed by the owner: R1 ↔ S1"), `#21194: the confirmed pair STAYS confirmed after adding S3 (got ${JSON.stringify(r3.slice(0, 160))})`);
  check(!r3.includes(HELD_CHECK_MARKER), `#21194: the pair is NOT shown as held again`);
  check(r3.includes("$8.75"), `#21194: S3 $8.75 joins the worksheet`);
  check(externalAttempts.length === 0, "still zero external network attempts after the confirmed-replay turns");
}

// ── (i) REVIEWER #21212 ITEM 2 — a NEW full worksheet never replays the
//        prior worksheet's confirmations; only DIRECT affirmatives confirm,
//        through the real turn + real session history ────────────────────────
console.log("\n(i) #21212 item 2 — new-worksheet boundary, no confirmation replay, direct affirmatives only (server)");
{
  // Defect A — through chatLoop with real session history: the NEW December
  // worksheet holds the reused R1/R2/S1 group for fresh confirmation; the
  // November worksheet's confirmation must NOT be replayed into it, and a
  // confirmation given AFTER the new worksheet still applies on a later
  // one-sided follow-up.
  const userId = "u_bkr_i1";
  const WS_NOV =
    "use the bookkeeping-prep recipe: Receipts: R1 Nov 2 paper $25.00; R2 Nov 3 pen $25.00. " +
    "Statement: S1 Nov 2 paper $25.00.";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: WS_NOV });
  const sess = String((t1 as any).sessionId ?? "");
  check(String((t1 as any).reply ?? "").includes(HELD_CHECK_MARKER), "#21212 fixture: the November worksheet holds the group");
  const c1 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R1 S1" });
  check(String((c1 as any).reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), "#21212 fixture: the November confirmation lands");
  const WS_DEC =
    "Use bookkeeping-prep. Start a new reconciliation for December. " +
    "Receipts: R1 Dec 2 paper $25.00; R2 Dec 3 pen $25.00. Statement: S1 Dec 2 paper $25.00.";
  const t2 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: WS_DEC });
  const r2 = String((t2 as any).reply ?? "");
  check(r2.includes(HELD_CHECK_MARKER), "#21212 defect A: the NEW December worksheet HOLDS the reused group for fresh confirmation");
  check(!r2.includes("Confirmed by the owner"), `#21212 defect A: the November confirmation is NOT replayed into the new full worksheet (got ${JSON.stringify(r2.slice(0, 160))})`);
  const c2 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R1 S1" });
  check(String((c2 as any).reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), "#21212: the confirmation AFTER the new worksheet lands within it");
  const t3 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "Statement: S3 bank fee $8.75" });
  const r3 = String((t3 as any).reply ?? "");
  check(r3.includes("Confirmed by the owner: R1 ↔ S1") && r3.includes("$8.75"), `#21212: the one-sided follow-up on the NEW worksheet keeps the post-boundary confirmation confirmed (got ${JSON.stringify(r3.slice(0, 160))})`);
  check(externalAttempts.length === 0, "still zero external network attempts after the #21212 defect-A turns");
}
{
  // Defect B — conditional/future statements never confirm through the real
  // turn, while the direct present-tense "I confirm" still does.
  const userId = "u_bkr_i2";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: REPRO1 });
  const sess = String((t1 as any).sessionId ?? "");
  for (const msg of ["I would confirm R2 S2", "I'd match R2 with S2", "I will confirm R2 S2", "I could confirm R2 S2"]) {
    const r = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: msg });
    const rr = String((r as any).reply ?? "");
    check(!rr.includes("Confirmed by the owner"), `#21212 defect B: "${msg}" is never answered with "Confirmed by the owner"`);
    check(!rr.includes("R2 ↔ S2"), `#21212 defect B: "${msg}" never pairs R2 with S2`);
  }
  const aff = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "I confirm R2 S2" });
  check(String((aff as any).reply ?? "").includes("Confirmed by the owner: R2 ↔ S2"), `#21212 defect B: the direct present-tense "I confirm R2 S2" STILL confirms`);
  check(externalAttempts.length === 0, "still zero external network attempts after the #21212 defect-B turns");
}

// ── (j) REVIEWER #21228 ITEM 1 — ordinary additions never reset the
//        worksheet through the real turn + real session history ──────────────
console.log("\n(j) #21228 item 1 — additions preserve the worksheet and confirmations (server)");
{
  const userId = "u_bkr_j1";
  const W =
    "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 paper $25.00; R2 Dec 3 pen $25.00. " +
    "Statement: S1 Dec 2 paper $25.00.";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: W });
  const sess = String((t1 as any).sessionId ?? "");
  const c1 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R1 S1" });
  check(String((c1 as any).reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), "#21228 fixture: R1 ↔ S1 is confirmed through chatLoop");
  // (1) "Add another entry to the worksheet." + a one-sided statement
  //     addition in ONE multi-line turn: worksheet and confirmation survive,
  //     and the turn is NOT a boundary for later history.
  const t2 = await server.chatLoop({
    userId,
    jobId: null,
    sessionId: sess,
    message: "Add another entry to the worksheet.\nStatement:\nS3 bank fee $8.75",
  });
  const r2 = String((t2 as any).reply ?? "");
  check(!r2.includes("So far I have no receipts"), `#21228 (1): the addition is NOT answered with "So far I have no receipts..." (got ${JSON.stringify(r2.slice(0, 160))})`);
  check(r2.includes("Confirmed by the owner: R1 ↔ S1") && r2.includes("$8.75"), `#21228 (1): worksheet entries AND the R1 ↔ S1 confirmation are preserved (got ${JSON.stringify(r2.slice(0, 200))})`);
  // The addition turn did not become a boundary: a LATER follow-up still
  // replays the confirmation over the combined worksheet.
  const t3 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "Statement: S4 new matching fee $9.00" });
  const r3 = String((t3 as any).reply ?? "");
  check(r3.includes("Confirmed by the owner: R1 ↔ S1") && r3.includes("$9.00"), `#21228 (1): the addition turn is not a boundary — the later statement addition keeps R1 ↔ S1 confirmed and joins S4 (got ${JSON.stringify(r3.slice(0, 200))})`);
  check(externalAttempts.length === 0, "still zero external network attempts after the #21228 (1) turns");
}
{
  // (2) "I found another one for this reconciliation." is ordinary chat —
  //     never armed, never a boundary; a later statement addition keeps the
  //     confirmation.
  const userId = "u_bkr_j2";
  const W =
    "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 paper $25.00; R2 Dec 3 pen $25.00. " +
    "Statement: S1 Dec 2 paper $25.00.";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: W });
  const sess = String((t1 as any).sessionId ?? "");
  const c1 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R1 S1" });
  check(String((c1 as any).reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), "#21228 fixture: the confirmation lands");
  await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "I found another one for this reconciliation." });
  const t2 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "Statement: S4 new matching fee $9.00" });
  const r2 = String((t2 as any).reply ?? "");
  check(r2.includes("Confirmed by the owner: R1 ↔ S1") && r2.includes("$9.00"), `#21228 (2): the follow-up after "another one for this reconciliation" keeps R1 ↔ S1 confirmed and joins S4 (got ${JSON.stringify(r2.slice(0, 200))})`);
  check(externalAttempts.length === 0, "still zero external network attempts after the #21228 (2) turns");
}
{
  // (3) A plain statement addition whose line contains "new matching" is
  //     entry data, NEVER a new-worksheet ask.
  const userId = "u_bkr_j3";
  const W =
    "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 paper $25.00; R2 Dec 3 pen $25.00. " +
    "Statement: S1 Dec 2 paper $25.00.";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: W });
  const sess = String((t1 as any).sessionId ?? "");
  const c1 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R1 S1" });
  check(String((c1 as any).reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), "#21228 fixture: the confirmation lands");
  const t2 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "Statement:\nS4 new matching fee $9.00" });
  const r2 = String((t2 as any).reply ?? "");
  check(!r2.includes("So far I have no receipts") && r2.includes("Confirmed by the owner: R1 ↔ S1") && r2.includes("$9.00"), `#21228 (3): the plain "new matching fee" addition keeps the worksheet, the confirmation and joins S4 (got ${JSON.stringify(r2.slice(0, 200))})`);
  check(externalAttempts.length === 0, "still zero external network attempts after the #21228 (3) turns");
}
{
  // (4) The EXPLICIT new-reconciliation start IS still a boundary through
  //     the real turn: the prior confirmation is not replayed into it.
  const userId = "u_bkr_j4";
  const W =
    "use the bookkeeping-prep recipe: Receipts: R1 Nov 2 paper $25.00; R2 Nov 3 pen $25.00. " +
    "Statement: S1 Nov 2 paper $25.00.";
  const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: W });
  const sess = String((t1 as any).sessionId ?? "");
  const c1 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R1 S1" });
  check(String((c1 as any).reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), "#21228 fixture: the confirmation lands");
  const t2 = await server.chatLoop({
    userId,
    jobId: null,
    sessionId: sess,
    message:
      "Use bookkeeping-prep. Start a new reconciliation for December. " +
      "Receipts: R1 Dec 2 paper $25.00; R2 Dec 3 pen $25.00. Statement: S1 Dec 2 paper $25.00.",
  });
  const r2 = String((t2 as any).reply ?? "");
  check(r2.includes(HELD_CHECK_MARKER) && !r2.includes("Confirmed by the owner"), `#21228 (4): the explicit "Start a new reconciliation" worksheet IS a boundary — the prior confirmation is not replayed into it (got ${JSON.stringify(r2.slice(0, 160))})`);
  check(externalAttempts.length === 0, "still zero external network attempts after the #21228 (4) turns");
}

// ── (k) REVIEWER #21241 ITEM 1 — a reset instruction sharing a line with
//        entry data STILL resets; a negated reset NEVER does, through the
//        real turn + real session history ────────────────────────────────────
console.log("\n(k) #21241 item 1 — same-line resets reset; negated resets never do (server)");
{
  // BUG A (both strings): "Start a new reconciliation for January." with the
  // entry on the SAME line opens a NEW boundary — December's entries and the
  // R1 ↔ S1 confirmation are gone; the fresh worksheet reports its 1
  // statement line and asks for receipts.
  for (const [userId, msg] of [
    ["u_bkr_k1a", "Start a new reconciliation for January. Statement: S1 bank fee $25.00"],
    ["u_bkr_k1b", "Start a new reconciliation for January. S1 bank fee $25.00"],
  ] as const) {
    const W =
      "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 lunch $25.00; R2 Dec 3 parking $25.00. " +
      "Statement: S1 Dec 4 card $25.00.";
    const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: W });
    const sess = String((t1 as any).sessionId ?? "");
    const c1 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R1 S1" });
    check(String((c1 as any).reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), `#21241 BUG A (${userId}): fixture — R1 ↔ S1 is confirmed through chatLoop`);
    const t2 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: msg });
    const r2 = String((t2 as any).reply ?? "");
    check(!r2.includes("Confirmed by the owner"), `#21241 BUG A (${userId}): December's R1 ↔ S1 confirmation is NOT replayed into the new boundary (got ${JSON.stringify(r2.slice(0, 160))})`);
    check(!r2.includes("parking") && !r2.includes("R2"), `#21241 BUG A (${userId}): December's R2 parking $25.00 is NOT carried forward`);
    check(r2.includes("no receipts") && r2.includes("1 statement line"), `#21241 BUG A (${userId}): the reply reports the FRESH worksheet's statement line and asks for receipts (got ${JSON.stringify(r2.slice(0, 160))})`);
    check(externalAttempts.length === 0, `still zero external network attempts after the #21241 BUG A (${userId}) turns`);
  }
}
{
  // BUG B: the NEGATED reset instruction ("Don't start over" / "Do not start
  // over") never opens a boundary — the worksheet, its entries and the
  // R1 ↔ S1 confirmation survive and S3 bank fee $8.75 is ADDED.
  for (const [userId, first] of [
    ["u_bkr_k2a", "Don't start over, just add this entry."],
    ["u_bkr_k2b", "Do not start over, just add this entry."],
  ] as const) {
    const W =
      "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 lunch $25.00; R2 Dec 3 parking $25.00. " +
      "Statement: S1 Dec 4 card $25.00.";
    const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: W });
    const sess = String((t1 as any).sessionId ?? "");
    const c1 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R1 S1" });
    check(String((c1 as any).reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), `#21241 BUG B (${userId}): fixture — R1 ↔ S1 is confirmed through chatLoop`);
    const t2 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: `${first}\nStatement:\nS3 bank fee $8.75` });
    const r2 = String((t2 as any).reply ?? "");
    check(r2.includes("Confirmed by the owner: R1 ↔ S1"), `#21241 BUG B (${userId}): the December confirmation is preserved — no worksheet reset (got ${JSON.stringify(r2.slice(0, 200))})`);
    check(r2.includes("$8.75") && r2.includes("parking"), `#21241 BUG B (${userId}): S3 bank fee $8.75 is ADDED and December's R2 parking is kept (got ${JSON.stringify(r2.slice(0, 200))})`);
    check(externalAttempts.length === 0, `still zero external network attempts after the #21241 BUG B (${userId}) turns`);
  }
}
{
  // Controls: the SAME instructions WITHOUT the negation ("Start over." /
  // "Start a new reconciliation for January.") STILL open the boundary.
  for (const [userId, msg] of [
    ["u_bkr_k3a", "Start over.\nStatement: S1 bank fee $25.00"],
    ["u_bkr_k3b", "Start a new reconciliation for January.\nStatement: S1 bank fee $25.00"],
  ] as const) {
    const W =
      "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 lunch $25.00; R2 Dec 3 parking $25.00. " +
      "Statement: S1 Dec 4 card $25.00.";
    const t1 = await server.chatLoop({ userId, jobId: null, sessionId: null, message: W });
    const sess = String((t1 as any).sessionId ?? "");
    const c1 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: "confirm R1 S1" });
    check(String((c1 as any).reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), `#21241 control (${userId}): fixture — R1 ↔ S1 is confirmed through chatLoop`);
    const t2 = await server.chatLoop({ userId, jobId: null, sessionId: sess, message: msg });
    const r2 = String((t2 as any).reply ?? "");
    check(!r2.includes("Confirmed by the owner") && !r2.includes("parking") && r2.includes("no receipts") && r2.includes("1 statement line"), `#21241 control (${userId}): the non-negated "${msg.split("\n")[0]}" STILL opens the boundary — December is dropped (got ${JSON.stringify(r2.slice(0, 160))})`);
    check(externalAttempts.length === 0, `still zero external network attempts after the #21241 control (${userId}) turns`);
  }
}

check(externalAttempts.length === 0, `FINAL: zero external (non-127.0.0.1) network attempts across all turns (got ${JSON.stringify(externalAttempts)})`);
gateway.close();
console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);