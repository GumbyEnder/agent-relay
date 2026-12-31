/**
 * H-44 — expense deduplication by INVOICE IDENTIFIER, only on explicit
 * once-count asks (approved brief #20675, ruling #20680; observed failure
 * #20596 item 1).
 *
 * The owner gave five lines (K-104 printer ink $46.25, K-105 packing tape
 * $18.40, K-106 printer ink $46.25, K-104 printer ink $46.25 exact repeat,
 * K-107 postage $22.10) and asked for the total counting a repeated invoice
 * once. Correct total = $133.00 (K-104 counted once, K-106 KEPT even though
 * it is also printer ink $46.25). The model intermittently answered $86.75,
 * dropping K-106 too while claiming K-104 was counted once.
 *
 * Pinned here:
 *  1. PURE        — the helper: integer-cents parsing/formatting, id
 *                   normalization (case-insensitive key, display casing
 *                   preserved), first-row-wins, conflict detection,
 *                   dropped/kept-equal id lists.
 *  2. CORRECTION  — a wrong $86.75 headline (repeated in a second summary
 *                   sentence) is corrected in place to $133.00 everywhere,
 *                   the wrong derived claim ("dropped K-106") is removed,
 *                   and a brief note names K-104 counted once + K-106 kept.
 *  3. UNTOUCHED   — a correct $133.00 reply, a non-dedupe ask, a links-only
 *                   ask, an ambiguous multi-total reply, and a reply with no
 *                   headline total all ship byte-for-byte unchanged.
 *  4. CONFLICT    — one id with two amounts becomes a clarifying question
 *                   naming the id and both amounts; no total is asserted.
 *  5. E2E         — through chatLoop against the hermetic stand-in gateway:
 *                   the settled reply is what is delivered AND persisted;
 *                   zero extra generations; zero external fetch attempts.
 *  6. WIRING      — source pins: the guard sits before the voice read-aloud
 *                   and every delivery/persistence path, inside an
 *                   artifact-produced skip, and the module is pure (no
 *                   fetch/DB).
 *
 * Everything runs hermetically: a local node:http stand-in gateway on
 * 127.0.0.1 is the only LLM endpoint, globalThis.fetch is stubbed (Brave is
 * answered synthetically; every other external URL is blocked and recorded),
 * dns.lookup is stubbed, and DATABASE_URL is deleted so the turn runs on the
 * in-memory PGlite fallback. No network, no spend, no paid LLM calls.
 *
 * Run: npx tsx scripts/test-sweep-h44-invoice-dedup.ts
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";

// ── hermetic wiring ─────────────────────────────────────────────────────────
const dnsPromises = createRequire(import.meta.url)("node:dns/promises") as { lookup: unknown };
dnsPromises.lookup = async () => [{ address: "104.18.32.47", family: 4 }];
syncBuiltinESMExports();

// The in-memory PGlite fallback, never a real Postgres (src/lib/db.ts reads
// DATABASE_URL at module load — it must be gone before the import below).
delete process.env.DATABASE_URL;
process.env.BZ_BRAVE_KEY = "h44-t…lder";

/** The owner's exact five lines from #20596 item 1, with the once-count ask. */
const MSG = [
  "Here are my expense lines, please count repeated invoices only once and give me the total:",
  "K-104 printer ink $46.25",
  "K-105 packing tape $18.40",
  "K-106 printer ink $46.25",
  "K-104 printer ink $46.25",
  "K-107 postage $22.10",
].join("\n");
/** The model's intermittent wrong answer, repeating $86.75 twice + the wrong
 *  derived claim that the equal-amount distinct invoice K-106 was dropped. */
const WRONG_REPLY =
  "The total is $86.75. I dropped the repeated invoice K-106 since it matched K-104. That comes to $86.75 in total.";
const RIGHT_REPLY = "The total is $133.00 — K-104 is counted once and K-106 is kept.";

const scenario = { main: WRONG_REPLY };
const gw = { main: 0, retry: 0, extract: 0, summarize: 0, stream: 0 };

function handleGateway(req: any, res: any, body: string) {
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        object: "list",
        data: [
          { id: "m-primary", pricing: { prompt: "0.000001", completion: "0.000002" } },
          { id: "m-secondary", pricing: { prompt: "0.000001", completion: "0.000002" } },
        ],
      }),
    );
    return;
  }
  let payload: any = {};
  try { payload = JSON.parse(body); } catch { payload = {}; }
  const model = String(payload?.model ?? "");
  const text = Array.isArray(payload?.messages)
    ? payload.messages.map((m: any) => String(m?.content ?? "")).join("\n")
    : "";
  const send = (content: string, prompt: number, completion: number) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        model,
        choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
        usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion },
      }),
    );
  };
  if (payload?.stream === true) {
    gw.stream += 1;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.write(`data: ${JSON.stringify({ model, choices: [{ delta: { content: "" } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ model, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
    res.end("data: [DONE]\n\n");
    return;
  }
  // Classify by the side-call's own instruction text (the main turn's context
  // never contains these markers).
  if (text.includes("Extract these four facts")) { gw.extract += 1; send('{"challenge":null,"difficulties":null,"who_involved":null,"end_goal":null}', 33, 33); return; }
  if (text.includes("Reply with ONLY a JSON object")) { gw.summarize += 1; send('{"title":"Expenses","summary":"Totalled expense lines.","category":"chat"}', 5, 5); return; }
  if (text.includes("That was a tool artifact, not an answer")) { gw.retry += 1; send(scenario.main, 22, 22); return; }
  gw.main += 1;
  send(scenario.main, 11, 11);
}

const gateway = createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk: string) => { body += chunk; });
  req.on("end", () => handleGateway(req, res, body));
});
await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", () => resolve()));
const gatewayPort = (gateway.address() as { port: number }).port;

// Before the buzzy modules are imported: they read the endpoint at module load.
process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:" + gatewayPort;
process.env.BZ_CHAT_KEY = "***";
process.env.BZ_CHAT_MODEL = "m-primary";
process.env.BZ_CHAT_MODELS = JSON.stringify([
  { label: "Marvin", model: "m-primary" },
  { label: "Other", model: "m-secondary" },
]);

const server = await import("../src/lib/buzzy/server");
const dedup = await import("../src/lib/buzzy/expenseDedup");
const { getSql } = await import("../src/lib/db");
const sql = await getSql();

// The fetch stub goes in AFTER the modules load: website.ts captured the real
// fetch as PLATFORM_FETCH at import. 127.0.0.1 passes through (the stand-in
// gateway); Brave is answered synthetically; ANY other external URL is blocked,
// recorded and failed — the run must end with zero external attempts.
const realFetch = globalThis.fetch.bind(globalThis);
const externalAttempts: string[] = [];
const BRAVE_STANDIN = { web: { results: [] } };
globalThis.fetch = ((input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url)) return realFetch(input, init);
  if (url.startsWith("https://api.search.brave.com/")) {
    return Promise.resolve(
      new Response(JSON.stringify(BRAVE_STANDIN), { status: 200, headers: { "content-type": "application/json" } }),
    );
  }
  externalAttempts.push(url);
  return Promise.reject(new Error(`h44 test blocked an external fetch: ${url}`));
}) as typeof fetch;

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

async function countRows(query: string): Promise<number> {
  const rows = await sql.query<Record<string, any>>(query, []);
  return Number(rows[0]?.n ?? 0);
}

async function turnFor(userId: string, message: string) {
  const before = { ...gw };
  const turn = await server.chatLoop({ userId, jobId: null, sessionId: null, message });
  return { turn: turn as any, extra: gw.retry - before.retry, main: gw.main - before.main };
}

// ── 1. the pure helper ──────────────────────────────────────────────────────
console.log("\npure helper — money in integer cents, never floats");
check(dedup.parseAmountToCents("$46.25") === 4625, '"$46.25" parses to exactly 4625 cents');
check(dedup.parseAmountToCents("$1,234.50") === 123450, '"$1,234.50" parses to 123450 cents');
check(dedup.parseAmountToCents("46.25") === 4625, 'a bare "46.25" parses to 4625 cents');
check(dedup.parseAmountToCents("abc") === null, 'prose "abc" parses to null');
check(dedup.formatCents(13300) === "$133.00", "13300 cents formats as $133.00");
check(dedup.formatCents(4625 + 1840 + 4625 + 2210 - 4625) === "$86.75", "integer-cents arithmetic reproduces the wrong $86.75");
check(Number.isInteger(4625 + 1840 + 4625 + 2210), "the kept-row sum is an integer (no float drift)");
check(4625 + 1840 + 4625 + 2210 === 13300, "the five-line repro sums to exactly 13300 cents = $133.00");

console.log("\npure helper — the five-line repro");
{
  const rows = dedup.parseInvoiceRows(MSG);
  check(rows.length === 5, `all five lines parse (got ${rows.length})`);
  check(rows.map((r) => r.idRaw).join(",") === "K-104,K-105,K-106,K-104,K-107", "ids keep their display casing and order");
  const plan = dedup.planInvoiceDedup(rows);
  check(plan.totalCents === 13300, `the deduped total is 13300 cents (got ${String(plan.totalCents)})`);
  check(plan.droppedIds.join(",") === "K-104", "K-104 is the dropped duplicate");
  check(plan.keptEqualIds.join(",") === "K-106", "K-106 is kept equal-amount distinct id");
  check(plan.conflicts.length === 0, "no conflicts in the repro");
  check(plan.kept.length === 4, "four kept rows (K-104 counted once)");
}

console.log("\npure helper — id normalization, repeats, distinct equal amounts");
{
  const rows = dedup.parseInvoiceRows("K-104 ink pen $12.00\nk-104 ink pen $12.00\nINV-9 tape $3.50");
  const plan = dedup.planInvoiceDedup(rows);
  check(rows[1].idKey === rows[0].idKey && rows[1].idKey === "k-104", "the id key is case-insensitive (k-104 === K-104)");
  check(plan.droppedIds.join(",") === "K-104", "the dropped id keeps the FIRST display casing");
  check(plan.totalCents === 1550, "two case-variants of one id collapse to one row ($12.00 + $3.50)");

  const three = dedup.parseInvoiceRows("K-104 ink $12.00\nK-104 ink $12.00\nK-104 ink $12.00");
  const planThree = dedup.planInvoiceDedup(three);
  check(planThree.kept.length === 1 && planThree.dropped.length === 2, "three rows of the same id collapse to one");
  check(planThree.totalCents === 1200, "three repeats total $12.00, not $36.00");

  const distinct = dedup.parseInvoiceRows("K-104 ink $46.25\nK-106 ink $46.25\nK-108 ink $46.25");
  const planDistinct = dedup.planInvoiceDedup(distinct);
  check(planDistinct.totalCents === 13875, "K-104/K-106/K-108 at $46.25 each all sum ($138.75)");
  check(planDistinct.dropped.length === 0 && planDistinct.keptEqualIds.length === 0, "equal amounts alone never dedupe");
}

console.log("\npure helper — conflict detection");
{
  const rows = dedup.parseInvoiceRows("K-104 ink $46.25\nK-104 ink $48.25\nK-105 tape $18.40\nK-107 postage $22.10");
  const plan = dedup.planInvoiceDedup(rows);
  check(plan.conflicts.length === 1, "one id with two amounts is one conflict");
  check(plan.conflicts[0].idRaw === "K-104", "the conflict names K-104");
  check(plan.conflicts[0].amountsCents.join(",") === "4625,4825", "both amounts are kept in first-appearance order");
  check(plan.totalCents === null, "no total is computed while a conflict stands");
}

console.log("\npure helper — the ask predicate");
check(dedup.asksToCountRepeatedOnce(MSG) === true, "the repro ask counts repeated invoices once");
check(dedup.asksToCountRepeatedOnce("Can you add up these expenses?\nK-104 ink $46.25\nK-105 tape $18.40\nK-106 ink $46.25") === false, "an ordinary add-up ask is NOT a dedupe ask");
check(dedup.asksToCountRepeatedOnce("What is 2 + 2?") === false, "bare numbers and prose are NOT a dedupe ask");
check(dedup.asksOnlyForLinksOrSources("Here are the lines, dedupe them and just give me the links only") === true, "a links-only ask is excluded");
check(dedup.asksOnlyForLinksOrSources(MSG) === false, "the repro ask is NOT links-only");

console.log("\npure helper — reply settling on the exact repro");
{
  const fixed = dedup.settleExpenseDedupReply(WRONG_REPLY, MSG);
  check(!fixed.includes("$86.75"), "no sentence keeps the wrong $86.75 (the second summary sentence too)");
  check(fixed.includes("$133.00"), "the delivered reply states $133.00");
  check(!/dropped[^.]*K-106/i.test(fixed), "the wrong derived claim about K-106 is removed");
  check(/K-104/.test(fixed) && /K-106/.test(fixed), "the note names K-104 counted once and K-106 kept");
  check(dedup.settleExpenseDedupReply(RIGHT_REPLY, MSG) === RIGHT_REPLY, "a correct $133.00 reply passes through unchanged");
  const nonDedupe = "Can you add up these expenses?\nK-104 printer ink $46.25\nK-105 packing tape $18.40\nK-106 printer ink $46.25\nK-104 printer ink $46.25\nK-107 postage $22.10";
  check(dedup.settleExpenseDedupReply(WRONG_REPLY, nonDedupe) === WRONG_REPLY, "a non-dedupe ask keeps the model output even at $86.75");
  const linksOnly = "Here are the lines, dedupe them and just give me the links only\nK-104 printer ink $46.25\nK-105 packing tape $18.40\nK-106 printer ink $46.25";
  check(dedup.settleExpenseDedupReply(WRONG_REPLY, linksOnly) === WRONG_REPLY, "a links-only ask is never rewritten");
  const ambiguous = "The total is $86.75. Actually the grand total is $92.00.";
  check(dedup.settleExpenseDedupReply(ambiguous, MSG) === ambiguous, "two different candidate grand totals → nothing is rewritten");
  const noTotal = "I added your lines up for you.";
  check(dedup.settleExpenseDedupReply(noTotal, MSG) === noTotal, "a reply with no headline total is untouched");
  const perLine = "Here is your list:\nK-104 printer ink $46.25\nK-105 packing tape $18.40\nK-107 postage $22.10\nLet me know if you need the total.";
  check(dedup.settleExpenseDedupReply(perLine, MSG) === perLine, "per-line amounts are never touched");

  const conflictMsg = "Count repeated invoices only once and total them:\nK-104 ink $46.25\nK-104 ink $48.25\nK-105 tape $18.40\nK-107 postage $22.10";
  const conflictSettled = dedup.settleExpenseDedupReply("The total is $140.50.", conflictMsg);
  check(conflictSettled.includes("K-104 shows two amounts ($46.25 and $48.25) — which one is right?"), "the conflict asks which amount is right for K-104");
  check(!conflictSettled.includes("$140.50") && !conflictSettled.includes("$133.00"), "no total is silently asserted while the conflict stands");
}

// ── 1b. Reviewer #20701 item 4 regressions (mocked, pure) ───────────────────
console.log("\npure helper — #20701 item 4: uncomma'd >=$1000, unparsed rows, negation, conflict-eq-row + subtotals");
{
  // (1) $1,000.00 / $1000.00 and a correct uncomma'd reply "The total is $1070.00."
  const mComma = "Count repeated invoices only once and give me the total:\nK-104 rent $20.00\nK-104 rent $20.00\nK-105 food $30.00\nK-106 taxi $20.00\nK-107 rent $1,000.00";
  check(dedup.settleExpenseDedupReply("The total is $1070.00.", mComma) === "The total is $1070.00.", "uncomma'd correct $1070.00 is NOT mangled into $1,070.000.00");
  const mPlain1000 = mComma.replace("$1,000.00", "$1000.00");
  const pPlain = dedup.planInvoiceDedup(dedup.parseInvoiceRows(mPlain1000));
  check(dedup.parseInvoiceRows(mPlain1000).length === 5 && pPlain.totalCents === 107000, "a $1000.00 (uncomma'd) row is NOT dropped and sums with the rest to $1,070.00");
  const fixedWrong = dedup.settleExpenseDedupReply("The total is $870.00.", mPlain1000);
  check(fixedWrong.includes("$1,070.00") && !fixedWrong.includes("$870.00"), `a wrong $870.00 total corrects cleanly to $1,070.00 (got ${JSON.stringify(fixedWrong)})`);

  // (2) Markdown table row parsed; an unreadable row leaves the reply UNCHANGED.
  const mTable = "Count repeated invoices once:\nK-104 rent $20.00\nK-104 rent $20.00\nK-105 food $30.00\n| K-107 | Rent | $50.00 |";
  const pTable = dedup.parseInvoiceRowsChecked(mTable);
  check(pTable.rows.length === 4 && pTable.unparsed.length === 0, "Markdown table row | K-107 | Rent | $50.00 | is parsed, not silently ignored");
  check(dedup.planInvoiceDedup(pTable.rows).totalCents === 10000, "table row's $50.00 joins the deduped sum ($20 + $30 + $50 = $100)");
  const mUnreadable = mTable + "\n| K-108 | Supplies | call for quote |";
  const partialReply = "The total is $70.00.";
  check(dedup.parseInvoiceRowsChecked(mUnreadable).unparsed.length === 1, "an unreadable table row is reported as unparsed");
  check(dedup.settleExpenseDedupReply(partialReply, mUnreadable) === partialReply, "with ANY unreadable invoice row the reply is left byte-for-byte unchanged (no partial-total rewrite)");
  const mBadPlain = "Count repeated invoices once:\nK-104 rent $20.00\nK-104 rent $20.00\nK-105 food $30.00\nK-108 misc unknown";
  check(dedup.settleExpenseDedupReply(partialReply, mBadPlain) === partialReply, "an unreadable plain invoice row also blocks any total rewrite");

  // (3) Negated dedupe requests never trigger dedupe.
  const mNeg = "Do not deduplicate these invoices; count every line.\nK-104 rent $20.00\nK-105 food $30.00\nK-104 rent $20.00";
  check(dedup.asksToCountRepeatedOnce(mNeg) === false, "'Do not deduplicate these invoices; count every line.' does NOT ask for dedupe");
  check(dedup.asksToCountRepeatedOnce("Don't dedup these, count every line:\nK-104 a $1\nK-105 b $2\nK-104 c $1") === false, "\"Don't dedup\" negation respected");
  check(dedup.settleExpenseDedupReply("The total is $70.00.", mNeg) === "The total is $70.00.", "negated-dedupe reply ($20+$30+$20=$70, every line counted) passes through unchanged");

  // (4) Conflict with a reported total equal to one row's amount still asks;
  // and a secondary subtotal is never rewritten as the grand total.
  const mConf = "Count repeated invoices only once:\nK-104 ink $20.00\nK-104 ink $30.00\nK-105 tape $40.00\nK-107 ship $90.00";
  const confOut = dedup.settleExpenseDedupReply("The total is $90.00.", mConf);
  check(confOut.includes("which one is right") && confOut.includes("K-104") && confOut.includes("$20.00") && confOut.includes("$30.00"), "conflict + reported total equal to a row's amount ($90.00) DOES add the clarifying question");
  check(!confOut.includes("The total is $90.00."), "the conflicting $90.00 total claim is not left standing");

  const mSub = "Count repeated invoices only once:\nK-104 ink $20.00\nK-104 ink $20.00\nK-105 tape $30.00\nK-107 ship $1000.00";
  const subReply = "Sub-total is $50.00. The total is $1070.00.";
  const subOut = dedup.settleExpenseDedupReply(subReply, mSub);
  check(subOut.includes("Sub-total is $50.00."), "a secondary subtotal keeps its own figure and is never rewritten as the grand total");
  check(!subOut.includes("$1070.00") && subOut.includes("$1,050.00"), "only the wrong headline total ($1070 -> $1,050) is corrected beside a subtotal");
  check(dedup.settleExpenseDedupReply("Partial total: $50.00.", mSub) === "Partial total: $50.00.", "a reply stating only a subtotal is never rewritten into a grand total");
}

// ── 1c. Reviewer #20726 item 4 regressions (mocked, pure) ───────────────────
console.log("\npure helper — #20726 item 4: dedupe DECLINES (curly apostrophe / without / no need) never dedupe, and line breaks survive a total rewrite");
{
  // The four decline phrasings from review msg 20726 item 4. Same four-line
  // message every time: K-104 $20.00 twice, K-105 $30.00, K-106 $20.00
  // (20+20+30+20 = $90.00 raw; deduped would be $70.00 — never allowed here).
  const mDecline = (first: string) =>
    `${first}\nK-104 rent $20.00\nK-105 food $30.00\nK-104 rent $20.00\nK-106 taxi $20.00`;
  const declines = [
    "Don\u2019t deduplicate these invoices.", // curly apostrophe U+2019 (iPhone default)
    "Without deduplicating, total these invoices.",
    "No need to deduplicate these invoices.",
    "Don't count duplicate invoices only once.",
  ];
  for (const first of declines) {
    const msg = mDecline(first);
    check(dedup.asksToCountRepeatedOnce(msg) === false, `decline "${first.slice(0, 34)}…" does NOT ask for dedupe`);
    check(dedup.settleExpenseDedupReply("The total is $90.00.", msg) === "The total is $90.00.", `decline "${first.slice(0, 34)}…" leaves the $90.00 every-line total byte-for-byte unchanged`);
  }
  // The masking must not leave "only once"/"count"/"deduplicat*" cues behind:
  // a decline plus a positive-looking tail still declines.
  check(dedup.asksToCountRepeatedOnce("Don\u2019t deduplicate these invoices; just count every line.") === false, "curly-apostrophe decline with an every-line tail stays declined");
  check(dedup.asksToCountRepeatedOnce("Please do not count duplicates twice, count each line.") === false, "\"do not count duplicates twice\" is an every-line ask, not a dedupe ask");

  // Review #20749 item 2: four more non-requests (skip / avoid / "Should I…" /
  // "…is not necessary") must NOT return true or rewrite $90.00 -> $70.00.
  // Rows per the review: K-104 $20 twice, K-105 $30, K-106 $20.
  const mReview2 = (first: string) =>
    `${first}\nK-104 rent $20.00\nK-105 food $30.00\nK-104 rent $20.00\nK-106 taxi $20.00`;
  for (const first of [
    "Skip deduplicating these invoices.",
    "Avoid deduplicating these invoices.",
    "Should I deduplicate these invoices?",
    "Deduplicating these invoices is not necessary.",
  ]) {
    const msg = mReview2(first);
    check(dedup.asksToCountRepeatedOnce(msg) === false, `non-request "${first}" -> asksToCountRepeatedOnce=false`);
    check(dedup.settleExpenseDedupReply("The total is $90.00.", msg) === "The total is $90.00.", `non-request "${first}" leaves "The total is $90.00." byte-identical`);
  }
  // Review #20809 item 2: instruction line AFTER the rows (regression at 3f7117bb)
  // and affirmative-only repeated-invoices-only-once branch.
  const ROWS2 = "\nK-104 rent $20.00\nK-105 food $30.00\nK-104 rent $20.00\nK-106 taxi $20.00";
  const rowsFirstMsg = ROWS2.trimStart() + "\nDeduplicate these invoices.";
  check(dedup.asksToCountRepeatedOnce(rowsFirstMsg) === true, "#20809: instruction line AFTER rows is recognised as affirmative dedupe");
  check(dedup.settleExpenseDedupReply("The total is $90.00.", rowsFirstMsg).includes("$70.00"), "#20809: rows-then-Deduplicate corrects $90.00 -> $70.00");

  for (const posOnce of [
    "Count repeated invoices only once.",
    "Can you count duplicate invoices only once?",
  ]) {
    const before = posOnce + ROWS2;
    const after = ROWS2 + "\n" + posOnce;
    check(dedup.asksToCountRepeatedOnce(before) === true, `#20809: once imperative/polite ask before rows ("${posOnce}") is true`);
    check(dedup.settleExpenseDedupReply("The total is $90.00.", before).includes("$70.00"), `#20809: once ask before rows rewrites $90.00 -> $70.00`);
    check(dedup.asksToCountRepeatedOnce(after) === true, `#20809: once ask after rows ("${posOnce}") is true`);
  }
  for (const nonReqOnce of [
    "Is it better to count duplicate invoices only once?",
    "Counting repeated invoices only once is not necessary.",
    "I already counted duplicate invoices only once yesterday. What is the total?",
  ]) {
    const msg = nonReqOnce + ROWS2;
    check(dedup.asksToCountRepeatedOnce(msg) === false, `#20809: once-branch non-request "${nonReqOnce.slice(0, 40)}…" is false`);
    check(dedup.settleExpenseDedupReply("The total is $90.00.", msg) === "The total is $90.00.", `#20809: once-branch non-request leaves $90.00 byte-identical`);
  }

  // Affirmative bare-dedup imperatives still count as dedupe asks.
  for (const pos of [
    "Deduplicate these invoices and give me the total:",
    "Please deduplicate these invoices:",
    "Can you deduplicate these invoices?",
    "  Please deduplicate these invoices and total them",
  ]) {
    check(dedup.asksToCountRepeatedOnce(mReview2(pos)) === true, `affirmative ask "${pos.trim()}" still asks for dedupe`);
  }

  // Review #20786: imperative dedupe/deduplicate at sentence/clause start,
  // including after a total request; gerund/participle prose and "Should I"
  // questions must NOT rewrite. Same K-104 $20 twice / K-105 $30 / K-106 $20 rows.
  for (const first of [
    "Here are my invoices. Deduplicate these invoices.",
    "Could you please deduplicate these invoices.",
    "Please total these invoices and deduplicate them.",
    "Total these invoices; deduplicate them.",
    "Please dedupe these invoices.",
    "Could you please dedupe these invoices.",
  ]) {
    const msg = mReview2(first);
    check(dedup.asksToCountRepeatedOnce(msg) === true, `#20786 affirmative "${first}" asks for dedupe`);
    check(dedup.settleExpenseDedupReply("The total is $90.00.", msg).includes("$70.00"), `#20786 affirmative "${first}" corrects $90.00 -> $70.00`);
  }
  for (const first of [
    "Deduplicating these invoices is unnecessary.",
    "Deduplicating these invoices isn't needed.",
    "Deduplicated invoices are listed below. What is the total?",
    "Should I count duplicate invoices only once?",
  ]) {
    const msg = mReview2(first);
    check(dedup.asksToCountRepeatedOnce(msg) === false, `#20786 non-request "${first}" -> asksToCountRepeatedOnce=false`);
    check(dedup.settleExpenseDedupReply("The total is $90.00.", msg) === "The total is $90.00.", `#20786 non-request "${first}" leaves "The total is $90.00." byte-identical`);
  }

  // Positive dedupe asks still fire (the decline mask must not swallow them).
  const mPos = "Count repeated invoices only once and give me the total:\nK-104 rent $20.00\nK-105 food $30.00\nK-104 rent $20.00\nK-106 taxi $20.00";
  check(dedup.asksToCountRepeatedOnce(mPos) === true, "a positive once-count ask still asks for dedupe");
  check(dedup.settleExpenseDedupReply("The total is $90.00.", mPos).includes("$70.00"), "the positive ask still corrects $90.00 -> $70.00");

  // Line breaks: a wrong headline total is corrected IN PLACE and the reply's
  // original line structure (including the paragraph break) is preserved.
  const mlReply = "Here is the breakdown.\nThe total is $90.00. More detail here.\n\nSecond paragraph stays.";
  const mlOut = dedup.settleExpenseDedupReply(mlReply, mPos);
  check(mlOut.startsWith("Here is the breakdown.\nThe total is $70.00. More detail here.\n\nSecond paragraph stays."), `the corrected figure keeps every original line break (got ${JSON.stringify(mlOut)})`);
  check(!mlOut.includes("$90.00"), "the wrong $90.00 headline is gone from the multi-line reply");
  // The moneyCentsIn fail-safe still works: when the wrong figure survives
  // anywhere (here: inside a protected subtotal sentence the replacer must not
  // touch), the reply is left byte-for-byte untouched rather than shipped
  // half-rewritten and internally inconsistent.
  const failSafe = "Subtotal is $90.00. The total is $90.00.";
  check(dedup.settleExpenseDedupReply(failSafe, mPos) === failSafe, "the moneyCentsIn fail-safe leaves the reply untouched when the wrong figure survives in a protected subtotal");
}

// ── 2. E2E through chatLoop: the settled reply is delivered AND persisted ───
console.log("\nchatLoop — wrong $86.75 total is corrected end to end");
scenario.main = WRONG_REPLY;
{
  const { turn, extra, main } = await turnFor("u_h44_1", MSG);
  check(turn.ok === true, `the turn answered (code=${String(turn.code ?? "")} err=${String(turn.error ?? "")})`);
  check(String(turn.reply).includes("$133.00"), "the delivered reply states $133.00");
  check(!String(turn.reply).includes("$86.75"), "the delivered reply holds no stale $86.75 anywhere");
  check(!/dropped[^.]*K-106/i.test(String(turn.reply)), "the wrong K-106 claim is gone from the delivered reply");
  check(extra === 0, `no extra generation was spent (got ${extra})`);
  check(main === 1, "one main completion ran");
  check(gw.stream === 0, "nothing streamed (buffered lane only)");
  const assistantRows = await sql.query<Record<string, any>>(
    "SELECT content FROM buzzy_chat_messages WHERE user_id = 'u_h44_1' AND role = 'assistant'",
    [],
  );
  check(assistantRows.length === 1, "exactly one assistant row was persisted");
  const persisted = String(assistantRows[0]?.content ?? "");
  check(persisted.includes("$133.00") && !persisted.includes("$86.75"), "the persisted row is the settled reply, not the model's $86.75");
  check(!/dropped[^.]*K-106/i.test(persisted), "the persisted row holds no wrong derived claim");
}

console.log("\nchatLoop — a correct $133.00 answer passes through");
scenario.main = RIGHT_REPLY;
{
  const { turn, extra } = await turnFor("u_h44_2", MSG);
  check(turn.ok === true, "the turn answered");
  check(String(turn.reply).includes("$133.00"), "the reply still states $133.00");
  check(!String(turn.reply).includes("$86.75"), "no wrong total was introduced");
  check(extra === 0, `no extra generation was spent (got ${extra})`);
  const persisted = await countRows("SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE user_id = 'u_h44_2' AND role = 'assistant' AND content LIKE '%133.00%'");
  check(persisted === 1, "the correct answer was persisted as-is");
}

console.log("\nchatLoop — a non-dedupe ask is untouched even at $86.75");
scenario.main = WRONG_REPLY;
{
  const nonDedupeMsg = "Can you add up these expenses?\nK-104 printer ink $46.25\nK-105 packing tape $18.40\nK-106 printer ink $46.25\nK-104 printer ink $46.25\nK-107 postage $22.10";
  const { turn, extra } = await turnFor("u_h44_3", nonDedupeMsg);
  check(String(turn.reply).includes("$86.75"), "the ordinary add-up answer ships exactly as the model gave it");
  check(!String(turn.reply).includes("Counted K-104 once"), "no dedupe note was added to a non-dedupe ask");
  check(extra === 0, `no extra generation was spent (got ${extra})`);
}

console.log("\nchatLoop — a conflicting id becomes a clarifying question");
scenario.main = "The total is $140.50.";
{
  const conflictMsg = "Count repeated invoices only once and total them:\nK-104 ink $46.25\nK-104 ink $48.25\nK-105 tape $18.40\nK-107 postage $22.10";
  const { turn, extra } = await turnFor("u_h44_4", conflictMsg);
  check(String(turn.reply).includes("which one is right"), "the delivered reply asks which amount is right");
  check(String(turn.reply).includes("K-104") && String(turn.reply).includes("$46.25") && String(turn.reply).includes("$48.25"), "the question names K-104 and both amounts");
  check(!String(turn.reply).includes("$140.50"), "the conflicting computed total was not delivered");
  check(extra === 0, `no extra generation was spent (got ${extra})`);
  const persisted = await countRows("SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE user_id = 'u_h44_4' AND role = 'assistant' AND content LIKE '%which one is right%'");
  check(persisted === 1, "the clarifying question is what got persisted");
}

// ── 2b. E2E mocked chatLoop for the #20701 item 4 cases ──────────────────────
console.log("chatLoop — negated dedupe ask, uncomma'd $1000 rows and unparsed rows end to end");
const mNegE2E = "Do not deduplicate these invoices; count every line.\nK-104 rent $20.00\nK-105 food $30.00\nK-104 rent $20.00";
scenario.main = "The total is $70.00.";
{
  const { turn, extra } = await turnFor("u_h44_5_neg", mNegE2E);
  check(turn.ok === true && String(turn.reply).includes("$70.00") && !String(turn.reply).includes("Counted"), "E2E negated dedupe: $70.00 every-line total ships with no dedupe note", );
  check(extra === 0, "E2E negated dedupe: zero extra generations");
}
const m1000E2E = "Count repeated invoices only once and give me the total:\nK-104 rent $20.00\nK-104 rent $20.00\nK-105 food $30.00\nK-106 taxi $20.00\nK-107 rent $1000.00";
scenario.main = "The total is $1070.00.";
{
  const { turn, extra } = await turnFor("u_h44_6_1000", m1000E2E);
  check(turn.ok === true && turn.reply === "The total is $1070.00.", `E2E uncomma'd $1000 row + $1070.00 reply ships byte-for-byte (got ${JSON.stringify(turn.reply)})`);
  check(extra === 0, "E2E uncomma'd $1000: zero extra generations");
}
scenario.main = "The total is $70.00.";
{
  const mUnparsedE2E = mNegE2E.replace("Do not deduplicate these invoices; count every line.", "Count repeated invoices only once:") + "\n| K-108 | Misc | call me |";
  const { turn } = await turnFor("u_h44_7_unparsed", mUnparsedE2E);
  check(turn.ok === true && turn.reply === "The total is $70.00.", "E2E unreadable row: model reply left unchanged rather than rewritten to a partial sum");
}

// ── 3. source pins: the wiring the suite depends on ─────────────────────────
console.log("\nsource pins in server.ts");
const serverSource = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
const settleAt = serverSource.indexOf("settleExpenseDedupReply(cleanReply, message)");
check(settleAt > 0, "the H-44 settle call is present in server.ts");
check(serverSource.includes('import { settleExpenseDedupReply } from "./expenseDedup";'), "the module is imported");
check(serverSource.includes('noteGuardIfChanged(trace, "expense_dedup_by_invoice"'), "the guard is traced under expense_dedup_by_invoice");
check(
  settleAt > 0 && settleAt < serverSource.indexOf("req.speech.onText?.(cleanReply)"),
  "the guard runs BEFORE the voice onText path",
);
check(
  settleAt > 0 && settleAt < serverSource.indexOf("await readAloud(req.speech, cleanReply"),
  "the guard runs BEFORE readAloud",
);
check(
  settleAt > 0 && settleAt < serverSource.indexOf("'assistant', ${cleanReply}"),
  "the guard runs BEFORE the chat-message persistence",
);
check(
  settleAt > 0 && settleAt < serverSource.indexOf("reply: cleanReply"),
  "the guard runs BEFORE the response reply is assembled",
);
check(
  settleAt > 0 && settleAt < serverSource.indexOf("INSERT INTO buzzy_jobs"),
  "the guard runs BEFORE any job save",
);
{
  const blockAt = serverSource.lastIndexOf("{", settleAt);
  const block = serverSource.slice(Math.max(0, settleAt - 700), settleAt + 200);
  check(
    /artifactProduced/.test(block) && /if \(!artifactProduced\)/.test(block),
    "the settle call sits inside an artifact-produced skip (document/artifact bodies are never rewritten)",
  );
  check(/renderedDocument/.test(block) && /renderedDocText/.test(block), "the artifact skip consults the rendered-document flags");
  check(blockAt < settleAt, "the guard block has a local scope");
}

{
  // Late-retry path (#20749 item 2): settleExpenseDedupReply must also run
  // inside guardLateRetryReply before it returns.
  const guardStart = serverSource.indexOf("const guardLateRetryReply =");
  const guardEnd = serverSource.indexOf("return { text: cleanReply, invoiceAsk, fallbackOnly };", guardStart);
  const guardBody = guardStart >= 0 && guardEnd > guardStart ? serverSource.slice(guardStart, guardEnd) : "";
  check(guardBody.includes("settleExpenseDedupReply(cleanReply, message)"), "guardLateRetryReply also settles expense-dedup replies");
  check(guardBody.includes('noteGuardIfChanged(trace, "expense_dedup_by_invoice"'), "the late-retry dedupe pass is traced under expense_dedup_by_invoice");
}

console.log("\npurity pins in expenseDedup.ts");
const dedupSource = readFileSync(new URL("../src/lib/buzzy/expenseDedup.ts", import.meta.url), "utf8");
check(!/\bfetch\s*\(/.test(dedupSource), "the module never fetches");
check(!/DATABASE_URL|getSql|buzzy_chat_messages/.test(dedupSource), "the module never touches the database");
check(!/from "\.\.\/|require\(/.test(dedupSource.replace(/from "\.\/[^"]*"/g, "")), "the module imports nothing outside its own directory");

// ── the run never touched the network ───────────────────────────────────────
check(externalAttempts.length === 0, `zero external fetch attempts (got ${externalAttempts.length}: ${externalAttempts.slice(0, 3).join(", ")})`);

gateway.close();
console.log(failures ? `\n${failures} failure(s)` : "\nall h44 invoice-dedup checks passed");
process.exit(failures ? 1 : 0);