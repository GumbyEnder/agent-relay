/**
 * h01b — a citation-only or empty FINAL reply must never ship.
 *
 * Live QA: after a successful web lookup the model returned only a labeled
 * citation — "Source: https://vibe.us/blog/meeting-action-items-tracker/" — or
 * nothing at all. The TOOL_ECHO/URL_ONLY guard matches a tool artifact and a
 * bare URL but not a labeled citation, and stripUnreadCitations intentionally
 * never empties a reply, so the degenerate text was delivered AND persisted.
 *
 * The fix (replyGuards.ts predicates + two server.ts checkpoints sharing ONE
 * extra-generation budget) is pinned here end to end:
 *
 *  1. PREDICATES   — isCitationOnlyOrEmptyReply / askedOnlyForLinksOrSources /
 *                    hasArtifactThisTurn / degenerateReplyFailureMessage, on
 *                    the exact QA strings and the review's cases.
 *  2. RECOVERED    — a citation-only first answer after a lookup gets exactly
 *                    ONE extra generation; the prose reply ships; the retry's
 *                    spend lands in the turn's ledger and cost row.
 *  3. STILL BAD    — if the retry is citation-only too, the turn fails honestly
 *                    (ok:false, code "empty_reply", empty reply), the budget
 *                    proves it bought only ONE extra generation, and NO
 *                    assistant chat row / job / document holds the body.
 *  4. BUDGET       — never more than one extra generation across all runs.
 *  5. EXCLUDED     — a links-only ask that gets a link-only answer is NOT
 *                    retried and NOT failed.
 *  6. ARTIFACTS    — a turn that produced a document/file artifact is never
 *                    discarded by the guard (pure + wiring).
 *  7. WIRING       — source pins: the backstop sits before the voice read-aloud
 *                    and every delivery/persistence path, before the ticket/
 *                    carry suffix lines; both retries pass the side-effect
 *                    retry flag; the honest-fail wording drops "nothing was
 *                    saved" only when side effects occurred.
 *
 * Everything runs hermetically: a local node:http stand-in gateway on
 * 127.0.0.1 is the only LLM endpoint, globalThis.fetch is stubbed (Brave is
 * answered synthetically; every other external URL is blocked and recorded),
 * dns.lookup is stubbed, and DATABASE_URL is deleted so the turn runs on the
 * in-memory PGlite fallback. No network, no spend.
 *
 * Run: npx tsx scripts/test-sweep-h01b-citation-only.ts
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";

// ── hermetic wiring ─────────────────────────────────────────────────────────
// Same stand-in the other suites use: no test may touch the network. Stubbed
// BEFORE the buzzy modules load so website.ts's dns resolution never leaves.
const dnsPromises = createRequire(import.meta.url)("node:dns/promises") as { lookup: unknown };
dnsPromises.lookup = async () => [{ address: "104.18.32.47", family: 4 }];
syncBuiltinESMExports();

// The in-memory PGlite fallback, never a real Postgres (src/lib/db.ts reads
// DATABASE_URL at module load — it must be gone before the import below).
delete process.env.DATABASE_URL;
// search.ts reads its key at module load; the stand-in key arms the pre-pass
// without spending anything (the fetch stub below answers Brave synthetically).
process.env.BZ_BRAVE_KEY = "h01b-t…lder";

/** The EXACT production string from the QA report (58 chars — the string is
 *  the contract, not the length claim in the ticket). */
const QA_CITATION = "Source: https://vibe.us/blog/meeting-action-items-tracker/";
const PROSE_ANSWER =
  "The guide's key points are: keep one-on-ones short, agree on one action each, and book the follow-up.";
const EXTRACT_JSON = '{"challenge":null,"difficulties":null,"who_involved":null,"end_goal":null}';
const SUMMARY_JSON = '{"title":"Meeting lookup","summary":"Looked up meeting guidance.","category":"chat"}';
const H01B_FAIL_NO_SAVE = "I gathered the sources but couldn't put the answer together. Try again — nothing was saved.";
const H01B_FAIL_SIDE_EFFECTS = "I gathered the sources but couldn't put the answer together. Try again.";

const scenario = { main: QA_CITATION, retry: QA_CITATION };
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
    // Defensive: these turns have no onText and no voice lane, so nothing may
    // stream. A stream request here would mean the lane wiring drifted.
    gw.stream += 1;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    res.write(`data: ${JSON.stringify({ model, choices: [{ delta: { content: "" } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ model, choices: [], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } })}\n\n`);
    res.end("data: [DONE]\n\n");
    return;
  }
  // Classify by the side-call's own instruction text (the main turn's context
  // never contains these markers).
  if (text.includes("Extract these four facts")) { gw.extract += 1; send(EXTRACT_JSON, 33, 33); return; }
  if (text.includes("Reply with ONLY a JSON object")) { gw.summarize += 1; send(SUMMARY_JSON, 5, 5); return; }
  if (text.includes("That was a tool artifact, not an answer")) { gw.retry += 1; send(scenario.retry, 22, 22); return; }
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
const guards = await import("../src/lib/buzzy/replyGuards");
const { getSql } = await import("../src/lib/db");
const sql = await getSql();

// The fetch stub goes in AFTER the modules load: website.ts captured the real
// fetch as PLATFORM_FETCH at import, so the stub keeps the check-then-stub path
// every guard test relies on. 127.0.0.1 passes through (the stand-in gateway);
// Brave is answered synthetically; ANY other external URL is blocked, recorded
// and failed — the run must end with zero external attempts.
const realFetch = globalThis.fetch.bind(globalThis);
const externalAttempts: string[] = [];
const BRAVE_STANDIN = {
  web: {
    results: [
      {
        title: "Meeting Action Items Tracker — Vibe",
        url: "https://vibe.us/blog/meeting-action-items-tracker/",
        description: "A practical guide to running shorter one-on-one meetings with clear action items and a booked follow-up.",
      },
      {
        title: "How to run better one-on-ones",
        url: "https://example.org/better-one-on-ones/",
        description: "Keep the meeting short, agree on one action each, and book the follow-up before you close.",
      },
    ],
  },
};
globalThis.fetch = ((input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url)) return realFetch(input, init);
  if (url.startsWith("https://api.search.brave.com/")) {
    return Promise.resolve(
      new Response(JSON.stringify(BRAVE_STANDIN), { status: 200, headers: { "content-type": "application/json" } }),
    );
  }
  externalAttempts.push(url);
  return Promise.reject(new Error(`h01b test blocked an external fetch: ${url}`));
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

// ── 1. the predicates, on the exact QA strings and the review's cases ───────
console.log("\nisCitationOnlyOrEmptyReply — degenerate shapes");
check(guards.isCitationOnlyOrEmptyReply(""), "empty string is degenerate");
check(guards.isCitationOnlyOrEmptyReply("   \n\t "), "whitespace-only is degenerate");
check(guards.isCitationOnlyOrEmptyReply(QA_CITATION), `the exact QA reply is degenerate ("${QA_CITATION}", ${QA_CITATION.length} chars)`);
check(guards.isCitationOnlyOrEmptyReply("https://vibe.us/blog/meeting-action-items-tracker/"), "a bare URL is degenerate");
check(guards.isCitationOnlyOrEmptyReply("[Meeting action items](https://vibe.us/blog/meeting-action-items-tracker/)"), "a markdown-link-only reply is degenerate");
check(guards.isCitationOnlyOrEmptyReply("Sources:\n- https://a.com\n- https://b.com"), "a bulleted source list is degenerate");
check(guards.isCitationOnlyOrEmptyReply("**Source:** https://vibe.us/x"), "a bolded label is degenerate");
check(guards.isCitationOnlyOrEmptyReply("Link: https://example.org/a"), "a Link: label is degenerate");
check(guards.isCitationOnlyOrEmptyReply("https://a.com and https://b.com"), "URLs joined by 'and' are degenerate");
check(guards.isCitationOnlyOrEmptyReply("Sources:\n1. https://a.com\n2. https://b.com"), "a numbered source list is degenerate");

console.log("\nisCitationOnlyOrEmptyReply — real answers stay");
check(
  guards.isCitationOnlyOrEmptyReply("The key points are: review the budget, confirm the vendor, and book the follow-up.\n\nSource: https://vibe.us/blog/meeting-action-items-tracker/") === false,
  "normal prose with a citation footer is NOT degenerate",
);
check(
  guards.isCitationOnlyOrEmptyReply("- Review the budget sheet\n- Confirm the vendor contract\n\nSources: https://a.com") === false,
  "a bulleted substantive answer is NOT degenerate",
);
check(guards.isCitationOnlyOrEmptyReply("Sure! https://a.com") === false, "a short prose answer with a URL is NOT degenerate");
check(guards.isCitationOnlyOrEmptyReply("I couldn't read that page.") === false, "prose with no URL is NOT this degeneration");
check(guards.isCitationOnlyOrEmptyReply("Source:") === false, "a label with no URL is NOT this degeneration");
check(guards.isCitationOnlyOrEmptyReply("Check [this guide](https://a.com) for the numbers.") === false, "a markdown link inside prose is NOT degenerate");

console.log("\naskedOnlyForLinksOrSources — the review's cases");
check(guards.askedOnlyForLinksOrSources("Just give me the link") === true, "'Just give me the link' is a links-only ask");
check(guards.askedOnlyForLinksOrSources("Only send the URL") === true, "'Only send the URL' is a links-only ask");
check(guards.askedOnlyForLinksOrSources("List your sources") === true, "'List your sources' is a links-only ask");
check(guards.askedOnlyForLinksOrSources("Just the sources, no summary") === true, "'Just the sources, no summary' is a links-only ask");
check(guards.askedOnlyForLinksOrSources("What are the meeting action items? Give me the link too") === false, "a substance ask plus 'the link too' is NOT links-only");
check(guards.askedOnlyForLinksOrSources("Summarize the sources") === false, "'Summarize the sources' is NOT links-only");
check(guards.askedOnlyForLinksOrSources("Look up the latest guidance on better meetings and tell me the key points.") === false, "a research ask with no link noun is NOT links-only");
check(guards.askedOnlyForLinksOrSources("") === false, "an empty message is NOT links-only");

console.log("\nhasArtifactThisTurn / degenerateReplyFailureMessage");
check(guards.hasArtifactThisTurn({}) === false, "no flags → no artifact");
check(guards.hasArtifactThisTurn({ renderedDocument: { id: "j1" } }) === true, "a rendered document is an artifact");
check(guards.hasArtifactThisTurn({ renderedInfographic: { id: "j2" } }) === true, "a rendered infographic is an artifact");
check(guards.hasArtifactThisTurn({ renderedAudio: { url: "/a.mp3" } }) === true, "rendered audio is an artifact");
check(guards.hasArtifactThisTurn({ renderedImage: { url: "/i.png" } }) === true, "a rendered image is an artifact");
check(guards.hasArtifactThisTurn({ renderedDocText: "# Plan\n..." }) === true, "rendered document text is an artifact");
check(guards.hasArtifactThisTurn({ renderedDocText: "   " }) === false, "blank document text is not an artifact");
check(guards.hasArtifactThisTurn({ renderedSheetTotal: "$2,500.49" }) === true, "a sheet total is an artifact");
check(guards.hasArtifactThisTurn({ videoJob: { id: "v1" } }) === true, "a started video is an artifact");
check(guards.hasArtifactThisTurn({ bookResult: { ok: true } }) === true, "a book result is an artifact");
check(guards.hasArtifactThisTurn({ animationRun: { made: [] } }) === true, "an animation run is an artifact");
check(guards.degenerateReplyFailureMessage(false) === H01B_FAIL_NO_SAVE, "no side effects → the line says nothing was saved");
check(guards.degenerateReplyFailureMessage(true) === H01B_FAIL_SIDE_EFFECTS, "side effects → the 'nothing was saved' clause is dropped");
check(guards.degenerateReplyFailureMessage(true).includes("nothing was saved") === false, "the side-effect line never claims an empty database");

// ── 2. a citation-only first answer is recovered with exactly ONE retry ─────
console.log("\nchatLoop — citation-only answer after a lookup recovers to prose");
scenario.main = QA_CITATION;
scenario.retry = PROSE_ANSWER;
{
  const { turn, extra, main } = await turnFor(
    "u_h01b_2",
    "Look up the latest guidance on running better one-on-one meetings and tell me the key points.",
  );
  check(turn.ok === true, `the turn answered (code=${String(turn.code ?? "")} err=${String(turn.error ?? "")})`);
  check(turn.reply === PROSE_ANSWER, `the delivered reply is the regenerated prose (got ${JSON.stringify(turn.reply)})`);
  check(turn.code === undefined, "no empty_reply code on a recovered turn");
  check(extra === 1, `exactly ONE extra generation was spent (got ${extra})`);
  check(main === 1, "one main completion ran");
  check(gw.stream === 0, "nothing streamed (buffered lane only)");
  // The lookup really ran: the pre-pass recorded its web_search call.
  const searched = await countRows("SELECT count(*)::int AS n FROM buzzy_tool_calls WHERE user_id = 'u_h01b_2' AND tool = 'web_search' AND ok = true");
  check(searched >= 1, "the turn's web lookup really ran (buzzy_tool_calls has the web_search row)");
  // The retry's spend is counted: the turn's ledger holds the retry's call
  // (completion_tokens 22) and the assistant cost row sums the ledger.
  const retryRows = await sql.query<Record<string, any>>(
    "SELECT completion_tokens FROM bz_usage_ledger WHERE user_id = 'u_h01b_2' AND kind = 'model_call'",
    [],
  );
  check(retryRows.some((r) => Number(r.completion_tokens) === 22), "the retry's completion tokens (22) are in the turn's usage ledger");
  const chatRows = await sql.query<Record<string, any>>(
    "SELECT turn_id, prompt_tokens, completion_tokens FROM buzzy_chat_messages WHERE user_id = 'u_h01b_2' AND role = 'assistant'",
    [],
  );
  check(chatRows.length === 1, "exactly one assistant row was persisted");
  check(Number(chatRows[0]?.completion_tokens) >= 33, `the cost row includes the retry's spend (>= 11 main + 22 retry; got ${String(chatRows[0]?.completion_tokens)})`);
  const ledgerTurn = await sql.query<Record<string, any>>(
    "SELECT completion_tokens FROM bz_usage_ledger WHERE user_id = 'u_h01b_2' AND turn_id = '" + String(chatRows[0]?.turn_id ?? "").replace(/'/g, "") + "'",
    [],
  );
  const summed = ledgerTurn.reduce((n, r) => n + Number(r.completion_tokens ?? 0), 0);
  check(Number(chatRows[0]?.completion_tokens) === summed, `the cost row's tokens are the ledger's sum for the same turn (${String(chatRows[0]?.completion_tokens)} vs ${summed})`);
}

// ── 3. a retry that is ALSO citation-only fails honestly, once ──────────────
console.log("\nchatLoop — a still-degenerate answer fails the turn honestly");
scenario.main = QA_CITATION;
scenario.retry = QA_CITATION;
{
  const { turn, extra } = await turnFor(
    "u_h01b_3",
    "Look up the latest guidance on running better one-on-one meetings and tell me the key points.",
  );
  check(turn.ok === false, "the turn failed");
  check(turn.code === "empty_reply", `the failure code is empty_reply (got ${String(turn.code)})`);
  check(turn.reply === "", "the failed turn returns an empty reply");
  check(turn.error === H01B_FAIL_NO_SAVE, `the honest error says nothing was saved (got ${JSON.stringify(turn.error)})`);
  check(extra === 1, `the shared budget bought exactly ONE extra generation, not two (got ${extra})`);
  const assistantRows = await countRows("SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE user_id = 'u_h01b_3' AND role = 'assistant'");
  check(assistantRows === 0, "no assistant chat row was persisted");
  const bodyRows = await countRows("SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE user_id = 'u_h01b_3' AND content LIKE '%meeting-action-items-tracker%'");
  check(bodyRows === 0, "no chat row holds the citation-only body");
  const jobRows = await countRows("SELECT count(*)::int AS n FROM buzzy_jobs WHERE user_id = 'u_h01b_3'");
  check(jobRows === 0, "no job row (draft/document/banner) was persisted");
  const searched = await countRows("SELECT count(*)::int AS n FROM buzzy_tool_calls WHERE user_id = 'u_h01b_3' AND tool = 'web_search' AND ok = true");
  check(searched >= 1, "the failed turn had still really searched (the lookup ran before the model answered)");
}

// ── 5. a links-only ask is excluded: no retry, no honest failure ────────────
console.log("\nchatLoop — a links-only ask keeps its link-only answer");
scenario.main = QA_CITATION;
scenario.retry = PROSE_ANSWER;
{
  const { turn, extra } = await turnFor(
    "u_h01b_5",
    "Look up the latest guidance on better meetings and just give me the link.",
  );
  check(turn.ok === true, `the turn was not failed (code=${String(turn.code ?? "")} err=${String(turn.error ?? "")})`);
  check(String(turn.reply).includes("vibe.us"), "the link-only answer ships as asked");
  check(extra === 0, `no extra generation was spent (got ${extra})`);
  const assistantRows = await countRows("SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE user_id = 'u_h01b_5' AND role = 'assistant'");
  check(assistantRows === 1, "the asked-for answer was persisted");
}

// ── 4. the budget ceiling, across every run above ───────────────────────────
console.log("\nbudget ceiling");
check(gw.retry <= 3, `total extra generations across all turns is bounded by the per-turn budget (got ${gw.retry} over 3 lookup turns)`);

// ── 9. #20786 item 2: a links-only ask that gets a BARE URL ships the URL ───
// Live bug: on "Reply with just the link … and nothing else", the first reply
// was the bare URL itself (23 chars, https://www.python.org/) — the URL_ONLY
// half of the tool-echo guard treated the requested deliverable as a tool
// artifact and ran a second generation that delivered unsolicited prose. The
// fix exempts URL_ONLY (not TOOL_ECHO) when askedOnlyForLinksOrSources is true.
const EXACT_LIVE_PROMPT =
  "Search the web for the Python programming language official website. Reply with just the link to the official website and nothing else. Don't create or save anything.";
const BARE_URL = "https://www.python.org/";
const SUBSTANCE_ASK =
  "Look up the latest guidance on running better one-on-one meetings and tell me the key points.";
console.log("\n#20786 — the exact live prompt is a links-only ask");
check(
  guards.askedOnlyForLinksOrSources(EXACT_LIVE_PROMPT) === true,
  "askedOnlyForLinksOrSources(EXACT_LIVE_PROMPT) === true (link noun, 'just', no substance word)",
);

// 9a. Requested bare link: the URL ships untouched, with ZERO extra generations.
console.log("\nchatLoop — #20786: a requested bare link ships without another generation");
scenario.main = BARE_URL;
scenario.retry = PROSE_ANSWER; // any accidental retry would show up here
{
  const { turn, extra, main } = await turnFor("u_h01b_9a", EXACT_LIVE_PROMPT);
  check(turn.ok === true, `9a: the turn answered (code=${String(turn.code ?? "")} err=${String(turn.error ?? "")})`);
  check(String(turn.reply).trim() === BARE_URL, `9a: the delivered reply is the bare URL itself (got ${JSON.stringify(turn.reply)})`);
  check(!String(turn.reply).includes("official website of"), "9a: the regenerated prose never appeared");
  check(extra === 0, `9a: ZERO retry generations were spent (got ${extra})`);
  check(main === 1, `9a: exactly ONE main generation ran (got ${main})`);
  const rows = await sql.query<Record<string, any>>(
    "SELECT content FROM buzzy_chat_messages WHERE user_id = 'u_h01b_9a' AND role = 'assistant'",
    [],
  );
  check(rows.length === 1, "9a: exactly one assistant row was persisted");
  check(String(rows[0]?.content ?? "").trim() === BARE_URL, `9a: the persisted assistant row is the bare URL (got ${JSON.stringify(rows[0]?.content)})`);
}

// 9b. Unrequested bare link on a substance ask: the URL_ONLY retry STILL fires.
console.log("\nchatLoop — #20786: an unrequested bare link is still retried into prose");
scenario.main = BARE_URL;
scenario.retry = PROSE_ANSWER;
{
  const { turn, extra, main } = await turnFor("u_h01b_9b", SUBSTANCE_ASK);
  check(turn.ok === true, `9b: the turn answered after the retry (err=${String(turn.error ?? "")})`);
  check(String(turn.reply) === PROSE_ANSWER, `9b: the retry's prose ships (got ${JSON.stringify(turn.reply)})`);
  check(extra === 1, `9b: the URL_ONLY retry still fired exactly once (got ${extra})`);
  check(main === 1, `9b: one main generation ran (got ${main})`);
}

// 9c. …and if the retry is a bare URL again, the turn still fails honestly.
scenario.main = BARE_URL;
scenario.retry = BARE_URL;
{
  const { turn, extra } = await turnFor("u_h01b_9c", SUBSTANCE_ASK);
  check(turn.ok === false, "9c: the turn failed");
  check(turn.code === "empty_reply", `9c: the failure code is empty_reply (got ${String(turn.code)})`);
  check(turn.reply === "", "9c: the failed turn returns an empty reply");
  check(extra === 1, `9c: the retry ran once and the failure is honest (got ${extra})`);
  const assistantRows = await countRows("SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE user_id = 'u_h01b_9c' AND role = 'assistant'");
  check(assistantRows === 0, "9c: no assistant chat row was persisted");
}

// 9d. TOOL_ECHO is NOT exempted by a links-only ask: a tool-name echo still retries.
console.log("\nchatLoop — #20786: TOOL_ECHO still retries on a links-only ask");
scenario.main = "web_search: python official website"; // TOOL_ECHO match, not URL_ONLY
scenario.retry = PROSE_ANSWER;
{
  const { turn, extra, main } = await turnFor("u_h01b_9d", EXACT_LIVE_PROMPT);
  check(turn.ok === true, `9d: the turn answered after the retry (err=${String(turn.error ?? "")})`);
  check(String(turn.reply) === PROSE_ANSWER, `9d: the regenerated prose ships (got ${JSON.stringify(turn.reply)})`);
  check(extra === 1, `9d: TOOL_ECHO retried despite the links-only ask (got ${extra})`);
  check(main === 1, `9d: one main generation ran (got ${main})`);
}

// 9e. source pin: the URL_ONLY exemption is wired through the shared predicate
// at BOTH the initial trigger and the post-retry failure condition.
{
  const serverSrc9 = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check(
    serverSrc9.includes("const linksOnlyAsk = askedOnlyForLinksOrSources(message);"),
    "9e: linksOnlyAsk is computed once from the user message",
  );
  check(
    (serverSrc9.match(/replyIsDegenerate\(reply\.content\)/g) ?? []).length === 2,
    "9e: both the trigger and the post-retry failure use the shared replyIsDegenerate predicate",
  );
  check(
    /TOOL_ECHO\.test\(content\) \|\| \(URL_ONLY\.test\(content\) && !linksOnlyAsk\)/.test(serverSrc9),
    "9e: only URL_ONLY is exempted — TOOL_ECHO is untouched",
  );
}

// ── 8. #20701 item 3: a late backstop retry passes the SAME final-reply guards ──
// The backstop assigns regenerated.content AFTER the normal guard chain ran on
// the first answer. A fabricated file/image-save claim, unverified figure or
// CITE: marker inside that retry must still be stripped by those guards before
// delivery and persistence — with NO second retry — and when nothing real
// survives those guards the turn must fail honestly instead of saving them.
console.log("\nchatLoop — late backstop retry runs through the final-reply guards (mocked)");

// 8a. Real prose + a false artifact claim + an internal CITE: marker: the guards
// strip the lie and the marker and deliver only the clean prose, once.
const CLEAN_PROSE =
  "The guide's key points are: keep one-on-ones short, agree on one action each, and book the follow-up.";
const RETRY_WITH_CLAIM_AND_CITE =
  CLEAN_PROSE +
  " I have created your spreadsheet — [Download report.docx](sandbox:/mnt/data/report.docx). CITE: https://vibe.us/blog/meeting-action-items-tracker/";
// Bypass early checkpoint (a) and #851: raw CITE: is not isCitationOnlyOrEmptyReply,
// but stripCitationMarkers reduces it to a bare URL for the LATE backstop.
scenario.main = "CITE: https://vibe.us/blog/meeting-action-items-tracker/";
scenario.retry = RETRY_WITH_CLAIM_AND_CITE;
{
  const { turn, extra, main } = await turnFor(
    "u_h01b_8a",
    "Look up the latest guidance on running better one-on-one meetings and tell me the key points.",
  );
  check(turn.ok === true, `8a: the cleaned retry still ships as an answer (err=${String(turn.error ?? "")})`);
  check(String(turn.reply).includes(CLEAN_PROSE), `8a: the real prose of the retry survives (got ${JSON.stringify(turn.reply)})`);
  check(!String(turn.reply).includes("report.docx") && !String(turn.reply).includes("sandbox:"), "8a: the fabricated file claim / sandbox link is GONE");
  check(!String(turn.reply).toLowerCase().includes("i have created your spreadsheet"), "8a: the false creation claim is GONE");
  check(!/CITE:/i.test(String(turn.reply)), "8a: the internal CITE: marker is GONE");
  check(extra === 1 && main === 1, `8a: exactly ONE extra generation ran — no second retry (extra=${extra}, main=${main})`);
  const rows = await sql.query<Record<string, any>>(
    "SELECT content FROM buzzy_chat_messages WHERE user_id = 'u_h01b_8a' AND role = 'assistant'",
    [],
  );
  check(rows.length === 1, "8a: exactly one assistant chat row was persisted");
  const saved = String(rows[0]?.content ?? "");
  check(!saved.includes("report.docx") && !/CITE:/i.test(saved), "8a: the persisted assistant row holds neither the fabricated claim nor CITE:");
  const ledgerRows = await sql.query<Record<string, any>>(
    "SELECT completion_tokens FROM bz_usage_ledger WHERE user_id = 'u_h01b_8a' AND kind = 'model_call'",
    [],
  );
  check(ledgerRows.some((r) => Number(r.completion_tokens) === 22), "8a: the guarded retry's spend (22 completion tokens) is on the turn ledger");
}

// 8b. False artifact claim + CITE: marker with NO real answer inside: after the
// guards strip both, nothing real remains — fail honestly (empty_reply) and store
// nothing, spending the one retry budget exactly once.
const RETRY_PURE_LIE_AND_CITE =
  "I have created your spreadsheet — [Download fake-report.docx](sandbox:/mnt/data/fake-report.docx). CITE: https://unread-page.example/no-body";
// Bypass early checkpoint (a) and #851: raw CITE: is not isCitationOnlyOrEmptyReply,
// but stripCitationMarkers reduces it to a bare URL for the LATE backstop.
scenario.main = "CITE: https://vibe.us/blog/meeting-action-items-tracker/";
scenario.retry = RETRY_PURE_LIE_AND_CITE;
{
  const { turn, extra } = await turnFor(
    "u_h01b_8b",
    "Look up the latest guidance on running better one-on-one meetings and tell me the key points.",
  );
  check(turn.ok === false, `8b: the pure-fabrication retry is refused, not shipped (got ok=${turn.ok}, reply=${JSON.stringify(turn.reply)})`);
  check(turn.code === "empty_reply", `8b: the honest failure code is empty_reply (got ${String(turn.code)})`);
  check(turn.reply === "", "8b: the failed turn returns an empty reply");
  check(extra === 1, `8b: the one-retry budget held — no second regeneration (extra=${extra})`);
  const assistantRows = await countRows("SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE user_id = 'u_h01b_8b' AND role = 'assistant'");
  check(assistantRows === 0, "8b: NO assistant chat row persisted the fabricated claim or its fallback");
  const fakeRows = await countRows("SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE user_id = 'u_h01b_8b' AND content LIKE '%fake-report.docx%'");
  check(fakeRows === 0, "8b: zero rows anywhere hold the fabricated filename");
  const jobRows = await countRows("SELECT count(*)::int AS n FROM buzzy_jobs WHERE user_id = 'u_h01b_8b'");
  check(jobRows === 0, "8b: zero job/document rows were persisted from the bad retry");
}

// 8c. False image-save claim on a turn that rendered no image: guardImageDelivery
// runs on the regenerated body (never shipped) and a pure image lie fails honestly.
const RETRY_PURE_IMAGE_LIE =
  "Your image is ready and saved in your Library — I generated the picture for you. CITE: https://unread-page.example/pic";
// Bypass early checkpoint (a) and #851: raw CITE: is not isCitationOnlyOrEmptyReply,
// but stripCitationMarkers reduces it to a bare URL for the LATE backstop.
scenario.main = "CITE: https://vibe.us/blog/meeting-action-items-tracker/";
scenario.retry = RETRY_PURE_IMAGE_LIE;
{
  const { turn, extra } = await turnFor(
    "u_h01b_8c",
    "Look up the latest guidance on running better one-on-one meetings and tell me the key points.",
  );
  check(turn.ok === false && turn.code === "empty_reply" && turn.reply === "", `8c: a retry that is only an image-save lie fails honestly (got ok=${turn.ok}, code=${String(turn.code)}, reply=${JSON.stringify(turn.reply)})`);
  check(extra === 1, `8c: one retry budget respected (extra=${extra})`);
  const saved = await countRows("SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE user_id = 'u_h01b_8c' AND role = 'assistant'");
  check(saved === 0, "8c: no assistant chat row persisted the image-save lie");
}

// 8d. #20726 item 3: a late-retry INVOICE passes the #990/H-23 invoice guard —
// an under-specified invoice becomes the honest ask (settled.ask), never an
// invoice with placeholders/untraced From lines, and invoiceUnderSpecifiedAsk
// blocks draft/job/document persistence (no second retry).
const { settleInvoiceDraft: settleInvForExpect } = await import("../src/lib/buzzy/invoiceGuard");
const UNDER_SPECIFIED_INVOICE_RETRY = [
  "# INVOICE",
  "",
  "From: THE NEW US SAFETY STANDARD FOR CEILINGS",
  "Bill to: [Client Name]",
  "Amount: $940.00",
].join("\n");
const expectedInvoiceSettled = settleInvForExpect(UNDER_SPECIFIED_INVOICE_RETRY, {
  ownerWords: "write an invoice",
  searchTitles: ["THE NEW US SAFETY STANDARD FOR CEILINGS"],
});
scenario.main = "CITE: https://vibe.us/blog/meeting-action-items-tracker/";
scenario.retry = UNDER_SPECIFIED_INVOICE_RETRY;
{
  const { turn, extra } = await turnFor(
    "u_h01b_8d",
    "Look up the latest guidance on running better one-on-one meetings and tell me the key points.",
  );
  check(expectedInvoiceSettled.underSpecified && !!expectedInvoiceSettled.ask, "8d precondition: the retry body IS an under-specified invoice");
  check(turn.ok === true, `8d: the honest invoice question ships as an answer (code=${String(turn.code ?? "")}, err=${String(turn.error ?? "")})`);
  check(String(turn.reply).includes(expectedInvoiceSettled.ask!), `8d: the reply is the #990 invoice ask (got ${JSON.stringify(turn.reply)})`);
  check(!String(turn.reply).includes("# INVOICE") && !String(turn.reply).includes("[Client Name]") && !String(turn.reply).includes("$940.00"), "8d: no invoice body, placeholder client or draft amount shipped");
  check(!String(turn.reply).includes("THE NEW US SAFETY STANDARD FOR CEILINGS"), "8d: the untraced sender name never shipped");
  check(extra === 1, `8d: one retry budget respected — no second regeneration (extra=${extra})`);
  const jobRows8d = await countRows("SELECT count(*)::int AS n FROM buzzy_jobs WHERE user_id = 'u_h01b_8d'");
  check(jobRows8d === 0, `8d: invoiceUnderSpecifiedAsk -> refusedSaveTurn -> ZERO job rows saved (got ${jobRows8d})`);
  check((turn as any).draft !== true && !(turn as any).document, "8d: no draft banner or document card offered on the refused invoice");
  const saved8d = await sql.query<Record<string, any>>(
    "SELECT content FROM buzzy_chat_messages WHERE user_id = 'u_h01b_8d' AND role = 'assistant'",
    [],
  );
  check(saved8d.length === 1 && String(saved8d[0]?.content ?? "").includes(expectedInvoiceSettled.ask!) && !String(saved8d[0]?.content ?? "").includes("# INVOICE"), "8d: the persisted assistant row holds the question, not the invoice");
}

// 8e. #20726 item 3: a late retry starts from the shared scrub pass
// (scrubInternalIds + stripEmbedTags + sanitizeReplyText + stripSlotMarkers),
// so internal ids, raw embed tags, model_id lines and slot markers never reach
// the bubble or the stored row.
const RETRY_WITH_INTERNAL_IDS_AND_EMBED =
  CLEAN_PROSE +
  " Reference notes mention job_z9y8x7w6 with sess_ab12cd34 and doc_qwerty12.\n" +
  '<audio src="https://vibe.us/private-clip.mp3" controls></audio>\n' +
  "[decision: internal-option]\n" +
  "model_id: secret-internal-model-77";
scenario.main = "CITE: https://vibe.us/blog/meeting-action-items-tracker/";
scenario.retry = RETRY_WITH_INTERNAL_IDS_AND_EMBED;
{
  const { turn, extra } = await turnFor(
    "u_h01b_8e",
    "Look up the latest guidance on running better one-on-one meetings and tell me the key points.",
  );
  check(turn.ok === true, `8e: cleaned retry ships (err=${String(turn.error ?? "")})`);
  const rep8e = String(turn.reply);
  check(rep8e.includes(CLEAN_PROSE), "8e: the real prose survives the scrub pass");
  for (const bad of ["job_z9y8x7w6", "sess_ab12cd34", "doc_qwerty12", "<audio", "private-clip.mp3", "decision: internal-option", "secret-internal-model-77"]) {
    check(!rep8e.includes(bad), `8e: delivered reply carries NO ${JSON.stringify(bad)} (got ${JSON.stringify(rep8e)})`);
  }
  check(rep8e.includes("that document") || rep8e.includes("work item") || rep8e.includes("this chat"), "8e: internal ids became human words, not blank holes");
  check(extra === 1, `8e: one retry budget respected (extra=${extra})`);
  const rows8e = await sql.query<Record<string, any>>(
    "SELECT content FROM buzzy_chat_messages WHERE user_id = 'u_h01b_8e' AND role = 'assistant'",
    [],
  );
  const saved8e = String(rows8e[0]?.content ?? "");
  check(rows8e.length === 1 && !/job_z9y8x7w6|sess_ab12cd34|doc_qwerty12|<audio|secret-internal-model-77/.test(saved8e), "8e: the persisted assistant row is scrubbed too");
}

// 8f. source pins for the #20726 item 3 shared-guard wiring: raw regenerated
// text never lands on cleanReply, and generation try/catch is separate from guard try/catch.
{
  const serverSource994 = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  const lateRetryStart = serverSource994.indexOf('noteGuard(trace, "citation_only_backstop_retry")');
  const lateRetryEnd = serverSource994.indexOf('noteGuard(trace, "citation_only_honest_fail")', lateRetryStart);
  const lateRetrySrc = serverSource994.slice(lateRetryStart, lateRetryEnd);
  check(!lateRetrySrc.includes("cleanReply = regenerated.content"), "8f: raw regenerated.content is NEVER assigned to cleanReply");
  check(lateRetrySrc.includes("regeneratedText = regenerated.content;"), "8f: regenerated text stays in a local variable");
  check(/const guarded = await guardLateRetryReply\(regeneratedText\);\s*cleanReply = guarded\.text;/.test(lateRetrySrc), "8f: cleanReply is committed ONLY after guardLateRetryReply returns");
  check(serverSource994.includes("function cleanModelReplySurface(") && serverSource994.includes("async function settleInvoiceForSurface("), "8f: shared scrub and shared invoice-settle functions exist");
}

// 8g. #20749 item 2: an ACTUAL late retry whose regenerated body states the
// wrong expense total ($90.00 counting K-104 twice) is settled by the H-44
// expense-dedupe hook inside guardLateRetryReply before delivery and storage,
// spending the shared retry budget exactly once and never running a second
// regeneration. Rows: K-104 $20.00 twice, K-105 $30.00, K-106 $20.00
// (every line = $90.00; K-104 counted once = $70.00).
scenario.main = "CITE: https://vibe.us/blog/meeting-action-items-tracker/";
scenario.retry = "The total is $90.00.";
{
  const msg = [
    "Look up guidance on expense deduplication and count repeated invoices only once, give me the total:",
    "K-104 rent $20.00",
    "K-105 food $30.00",
    "K-104 rent $20.00",
    "K-106 taxi $20.00",
  ].join("\n");
  const { turn, extra } = await turnFor("u_h01b_8g", msg);
  check(turn.ok === true, `8g: the settled late-retry total ships (code=${String(turn.code ?? "")}, err=${String(turn.error ?? "")})`);
  check(extra === 1, `8g: a REAL late retry ran (extra=${extra}, must be exactly 1)`);
  check(String(turn.reply).includes("$70.00") && !String(turn.reply).includes("$90.00"), `8g: regenerated wrong $90.00 was corrected to $70.00 on the late-retry path (got ${JSON.stringify(turn.reply)})`);
  const saved8g = await sql.query<Record<string, any>>(
    "SELECT content FROM buzzy_chat_messages WHERE user_id = 'u_h01b_8g' AND role = 'assistant'",
    [],
  );
  check(saved8g.length === 1 && String(saved8g[0]?.content ?? "").includes("$70.00") && !String(saved8g[0]?.content ?? "").includes("$90.00"), "8g: the persisted assistant row holds the deduped $70.00, not the retry's $90.00");
}
scenario.retry = PROSE_ANSWER;

// ── 7. source pins: the wiring the suite depends on ─────────────────────────
console.log("\nsource pins in server.ts");
const serverSource = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
const earlyAt = serverSource.indexOf('noteGuard(trace, "citation_only_retry")');
const backstopAt = serverSource.indexOf('noteGuard(trace, "citation_only_backstop_retry")');
const failAt = serverSource.indexOf('noteGuard(trace, "citation_only_honest_fail")');
check(earlyAt > 0, "checkpoint (a) is present in server.ts");
check(backstopAt > 0, "checkpoint (b) (the backstop) is present in server.ts");
check(failAt > 0, "the honest-fail path is present in server.ts");
check(earlyAt < backstopAt, "the early checkpoint runs before the backstop");
check(
  backstopAt < serverSource.indexOf("req.speech.onText?.(cleanReply)"),
  "the backstop runs BEFORE the voice read-aloud speaks",
);
check(
  backstopAt < serverSource.indexOf("await readAloud(req.speech, cleanReply"),
  "the backstop runs BEFORE readAloud",
);
check(
  backstopAt < serverSource.indexOf("reply: cleanReply"),
  "the backstop runs BEFORE the response reply is assembled",
);
check(
  backstopAt < serverSource.indexOf("'assistant', ${cleanReply}"),
  "the backstop runs BEFORE the chat-message persistence",
);
check(
  backstopAt < serverSource.indexOf("INSERT INTO buzzy_jobs"),
  "the backstop runs BEFORE any job save",
);
check(
  backstopAt < serverSource.indexOf("await materializeDraft("),
  "the backstop runs BEFORE materializeDraft",
);
check(
  backstopAt < serverSource.indexOf("response.draft = true"),
  "the backstop runs BEFORE the draft banner",
);
check(
  backstopAt < serverSource.indexOf("withTheirWords(cleanReply, theirRequest)"),
  "the backstop runs BEFORE the ticket/carry suffix lines (a degenerate body cannot ride in behind a suffix)",
);
check(
  earlyAt > serverSource.indexOf("Guard: a tool name is not an answer") &&
    earlyAt < serverSource.indexOf("Guard: #851"),
  "checkpoint (a) sits inside the tool-echo guard block, before the #851 guard",
);
const earlyBlock = serverSource.slice(earlyAt, earlyAt + 600);
const backstopBlock = serverSource.slice(backstopAt, backstopAt + 900);
check(/retry: !sideEffectRan/.test(earlyBlock), "checkpoint (a)'s retry passes retry: !sideEffectRan");
check(/retry: !turnSideEffectRan/.test(backstopBlock), "checkpoint (b)'s retry passes the mirrored side-effect flag");
check(/maxTokens: 1200/.test(earlyBlock) && /maxTokens: 1200/.test(backstopBlock), "both retries are bounded to 1200 tokens");
check(
  serverSource.split("\n").filter((l) => l.includes("degenerateExtraGenerationUsed") && !l.trim().startsWith("//")).length === 5,
  "ONE budget variable: declared once, read and written at each of the two checkpoints (5 code lines)",
);
check(
  serverSource.includes("turnSideEffectRan || Boolean(rememberedThisTurn) || scheduledJobCreated.length > 0"),
  "the honest-fail wording drops 'nothing was saved' when side effects occurred",
);
check(
  (serverSource.match(/code: "empty_reply"/g) ?? []).length === 2,
  "the empty_reply code is used by exactly the tool-echo guard and the h01b backstop",
);
check(serverSource.includes("hasArtifactThisTurn({"), "both checkpoints consult the artifact helper");
check(
  (serverSource.match(/hasArtifactThisTurn\(\{/g) ?? []).length === 2,
  "the artifact helper is consulted at exactly the two checkpoints",
);

// ── the run never touched the network ───────────────────────────────────────
check(externalAttempts.length === 0, `zero external fetch attempts (got ${externalAttempts.length}: ${externalAttempts.slice(0, 3).join(", ")})`);

gateway.close();
console.log(failures ? `\n${failures} failure(s)` : "\nall h01b citation-only checks passed");
process.exit(failures ? 1 : 0);