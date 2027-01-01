#!/usr/bin/env tsx
/**
 * #21048 item 3 (live #1003 invoice follow-up bug) — pinned end to end.
 *
 * The live failure (production /buzzy/talk @390px, after #1003 landed): the
 * owner starts a NEW conversation and sends turn 1 — an under-specified
 * invoice ask. BeeZilla asks for the missing facts (client / job / amount).
 * The owner replies turn 2 with EVERY fact and a delivery prohibition:
 *
 *   turn 1: "hey can you send an invoice to the client for the job we
 *            finished last week"
 *   turn 2: "The client is Acme Corp. I did kitchen plumbing repairs for
 *            them for $1,200. Please write a draft invoice here only; do
 *            not send anything."
 *
 *   ACTUAL: the generic interview opener "What problem are you trying to
 *   solve?" appeared (plus a suggestion / "Just go for it" chooser), instead
 *   of a draft invoice for Acme Corp, kitchen plumbing repairs, $1,200.
 *
 * ROOT CAUSE (two halves):
 *   1. ROUTING — the follow-up answer was read COLD by the ask-or-go ladder.
 *      It sizes as large multi-part work ("several parts", "1 open word") and
 *      the verdict is ask → the one-mode quick path returned the generic
 *      interview opener before any draft could be written. The invoice guard
 *      correctly let turn 2 pass (its negation exclusion fires on "do not
 *      send"), but nothing recognised turn 2 as the ANSWER to the guard's own
 *      missing-facts ask from turn 1.
 *   2. CLIENT NAMING — `namesClientIn` only saw to/for/bill-to phrasings, so
 *      the discovery answer "The client is Acme Corp" (copula / label form)
 *      did not count as naming a client.
 *
 * THE FIX, pinned here end to end:
 *   - `isInvoiceMissingFactsAsk` recognises the guard's own ask in history
 *     (matched on the invariant fragments the ask is built from — one
 *     definition, no sentence hardcoded), and `invoiceFollowUpMissing` reads
 *     the next owner turn as that ask's ANSWER: facts still missing → the same
 *     targeted ask; every fact present → the turn goes and the draft is
 *     written. A turn that is not an answer (predicate returns null) keeps the
 *     ordinary ladder.
 *   - `namesClientIn` now counts the copula / label form ("The client is
 *     Acme Corp", "client: Acme Corp"); a generic word or placeholder still
 *     carries no identity.
 *   - The #20926 stop-scope exclusions are NOT weakened: a how-to, a
 *     show-only / retrieval turn, a template ask, and a negation with no
 *     affirmative clause left all keep the ordinary ladder.
 *
 * Everything runs hermetically: a local node:http stand-in gateway on
 * 127.0.0.1 is the only LLM endpoint, globalThis.fetch is stubbed (Brave is
 * answered synthetically; every other external URL is blocked and recorded),
 * dns.lookup is stubbed, and DATABASE_URL is deleted so the turn runs on the
 * in-memory PGlite fallback. No network, no spend.
 *
 * Run: npx tsx scripts/test-sweep-invoice-followup-draft.ts
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";

// ── hermetic wiring ─────────────────────────────────────────────────────────
const dnsPromises = createRequire(import.meta.url)("node:dns/promises") as { lookup: unknown };
dnsPromises.lookup = async () => [{ address: "104.18.32.47", family: 4 }];
syncBuiltinESMExports();

delete process.env.DATABASE_URL;
process.env.BZ_BRAVE_KEY = "sweep-c…older";

// ── the pure helpers under test ─────────────────────────────────────────────
// The two NEW helpers are imported defensively so the suite still runs (and
// fails cleanly, not crashes) when the fix is stashed for the pre-fix red run.
const ig = await import("../src/lib/buzzy/invoiceGuard");
const underSpecifiedInvoiceMissing = ig.underSpecifiedInvoiceMissing;
const invoiceMissingQuestion = ig.invoiceMissingQuestion;
const isInvoiceMissingFactsAsk = (ig as Record<string, unknown>).isInvoiceMissingFactsAsk as
  | ((s: string) => boolean)
  | undefined;
const invoiceFollowUpMissing = (ig as Record<string, unknown>).invoiceFollowUpMissing as
  | ((s: string, c?: { priorText?: string; priorTurns?: ReadonlyArray<string> }) => string[] | null)
  | undefined;
const isInvoiceCancelOrRefusal = (ig as Record<string, unknown>).isInvoiceCancelOrRefusal as
  | ((s: string) => boolean)
  | undefined;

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

const TURN1 = "hey can you send an invoice to the client for the job we finished last week";
const TURN2 =
  "The client is Acme Corp. I did kitchen plumbing repairs for them for $1,200. " +
  "Please write a draft invoice here only; do not send anything.";
const TURN2_NO_AMOUNT = "The client is Acme Corp. I did kitchen plumbing repairs for them.";
// A delivery prohibition alongside an affirmative creation clause is an ANSWER,
// not a negated topic change — the prohibition scopes sending, not the writing.
const TURN2_DRAFT_ONLY =
  "Just draft it for Acme Corp — kitchen plumbing, $1,200 — and do not send or email anything.";

// ── 1. PURE — the guard's ask, the follow-up reader, and client naming ──────
console.log("\npure — the missing-facts ask, the follow-up reader, client naming");

check(typeof isInvoiceMissingFactsAsk === "function", "invoiceGuard exports isInvoiceMissingFactsAsk");
check(typeof invoiceFollowUpMissing === "function", "invoiceGuard exports invoiceFollowUpMissing");

if (isInvoiceMissingFactsAsk && invoiceMissingQuestion) {
  const miss1 = underSpecifiedInvoiceMissing(TURN1);
  const ask1 = invoiceMissingQuestion(miss1);
  check(miss1.length === 3, `turn 1 is under-specified on all three facts (got ${JSON.stringify(miss1)})`);
  check(
    miss1.some((x) => /client/i.test(x)) && miss1.some((x) => /job|work/i.test(x)) && miss1.some((x) => /amount|price|total/i.test(x)),
    "turn 1's missing facts name client, job and amount",
  );
  check(isInvoiceMissingFactsAsk(ask1), "isInvoiceMissingFactsAsk recognises the guard's own ask");
  check(!isInvoiceMissingFactsAsk("What problem are you trying to solve?"), "…and rejects the generic opener");
  check(
    !isInvoiceMissingFactsAsk("I can ask a few questions before I start, or just go for it — which do you prefer?"),
    "…and rejects the offer chooser",
  );
  check(!isInvoiceMissingFactsAsk("Sure thing — what's the invoice for?"), "…and rejects ordinary prose");
}

if (invoiceFollowUpMissing && isInvoiceCancelOrRefusal) {
  check(
    Array.isArray(invoiceFollowUpMissing(TURN2, { priorText: TURN1 })) &&
      invoiceFollowUpMissing(TURN2, { priorText: TURN1 })!.length === 0,
    `the complete follow-up (client + job + amount + "do not send") has NO missing facts (got ${JSON.stringify(invoiceFollowUpMissing(TURN2, { priorText: TURN1 }))})`,
  );
  check(
    JSON.stringify(invoiceFollowUpMissing(TURN2_NO_AMOUNT, { priorText: TURN1 })) === JSON.stringify(["what amount to charge"]),
    `the amount-less follow-up asks ONLY for the amount (got ${JSON.stringify(invoiceFollowUpMissing(TURN2_NO_AMOUNT, { priorText: TURN1 }))})`,
  );
  check(
    Array.isArray(invoiceFollowUpMissing(TURN2_DRAFT_ONLY, { priorText: TURN1 })) &&
      invoiceFollowUpMissing(TURN2_DRAFT_ONLY, { priorText: TURN1 })!.length === 0,
    "a delivery prohibition alongside an affirmative clause is still the complete answer",
  );
  // Not answers — the ordinary ladder keeps these (#20926 scope preserved).
  check(invoiceFollowUpMissing("Actually, can you write me a poem about the sea?", { priorText: TURN1 }) === null, "a topic change is NOT an answer");
  check(invoiceFollowUpMissing("How do I write an invoice in QuickBooks?", { priorText: TURN1 }) === null, "a how-to is NOT an answer");
  check(invoiceFollowUpMissing("Don't send the invoice, I changed my mind.", { priorText: TURN1 }) === null, "a negation with no affirmative clause left is NOT an answer");
  check(invoiceFollowUpMissing("Don't send the invoice, just show me the totals", { priorText: TURN1 }) === null, "a show-only turn is NOT an answer");
  check(invoiceFollowUpMissing("Make a list of invoices that are overdue", { priorText: TURN1 }) === null, "a retrieval turn is NOT an answer");

  // ── PR #1030 review (buzzygrok): 3-turn fact keeping + cancellations ──────
  // The 3-turn repro: turn 1 asks, turn 2 gives client+work, turn 3 gives the
  // amount. The joined priorText scan sees turn 1's generic pointer ("the job
  // we finished") first and loses the work; the per-turn pass keeps it.
  const TURN3_AMOUNT = "$1,200";
  const prior3Turns = [TURN1, TURN2_NO_AMOUNT];
  const prior3Joined = prior3Turns.join("\n");
  const miss3 = invoiceFollowUpMissing(TURN3_AMOUNT, { priorText: prior3Joined, priorTurns: prior3Turns });
  check(
    Array.isArray(miss3) && miss3.length === 0,
    `the 3rd-turn amount answer keeps client+work from the prior turns ([] expected, got ${JSON.stringify(miss3)})`,
  );
  // The joined priorText is read PER LINE as well (the server joins one user
  // turn per line), so even a joined-only caller keeps the work; the explicit
  // `priorTurns` pass is the belt to that braces.
  check(
    Array.isArray(invoiceFollowUpMissing(TURN3_AMOUNT, { priorText: prior3Joined })) &&
      invoiceFollowUpMissing(TURN3_AMOUNT, { priorText: prior3Joined })!.length === 0,
    `the joined priorText is read per line too — the work survives (got ${JSON.stringify(invoiceFollowUpMissing(TURN3_AMOUNT, { priorText: prior3Joined }))})`,
  );
  // Cancellations and refusals to CREATE the invoice are NOT answers: they
  // keep the ordinary ladder instead of reading as "every fact present".
  for (const cancel of ["Don't write the invoice for Acme Corp.", "Cancel that. The client is Acme Corp."]) {
    check(isInvoiceCancelOrRefusal(cancel), `isInvoiceCancelOrRefusal recognises "${cancel}"`);
    check(
      invoiceFollowUpMissing(cancel, { priorText: prior3Joined, priorTurns: prior3Turns }) === null,
      `"${cancel}" is NOT an answer — the ordinary ladder keeps it`,
    );
  }
  // A delivery prohibition is NOT a cancel/refusal — it scopes sending, not
  // the writing, so the draft-only answers stay answers.
  check(!isInvoiceCancelOrRefusal("Please write a draft invoice here only; do not send anything."), "a do-not-SEND prohibition is NOT a cancel/refusal");
  check(!isInvoiceCancelOrRefusal(TURN2_DRAFT_ONLY), "the draft-only answer is NOT a cancel/refusal");
  check(!isInvoiceCancelOrRefusal(TURN2), "the complete two-turn answer is NOT a cancel/refusal");
  check(
    Array.isArray(invoiceFollowUpMissing(TURN2, { priorText: TURN1, priorTurns: [TURN1] })) &&
      invoiceFollowUpMissing(TURN2, { priorText: TURN1, priorTurns: [TURN1] })!.length === 0,
    "the don't-send-only answer with every fact still has NO missing facts",
  );

  // ── #21164 item 3 (PR #1030 review): refusal-to-create phrasings the
  // verb-adjacent negation missed, and work descriptions that merely CONTAIN
  // a cancellation-looking word ──────────────────────────────────────────────
  const COMPLETE_PRIOR = [
    TURN1,
    "The client is Acme Corp. I did kitchen plumbing repairs for them for $1,200.",
  ];
  for (const refusal of [
    "I don't want you to write an invoice for Acme Corp.",
    "No invoice for Acme Corp, please.",
    "Actually, I no longer need the invoice for Acme Corp.",
  ]) {
    check(isInvoiceCancelOrRefusal(refusal), `isInvoiceCancelOrRefusal recognises the refusal "${refusal}"`);
    check(
      invoiceFollowUpMissing(refusal, { priorText: COMPLETE_PRIOR.join("\n"), priorTurns: COMPLETE_PRIOR }) === null,
      `"${refusal}" leaves the forced path — NOT an answer even with every fact present`,
    );
    check(
      underSpecifiedInvoiceMissing(refusal, { priorText: COMPLETE_PRIOR.join("\n") }).length === 0,
      `"${refusal}" is NOT re-asked for facts it will never supply`,
    );
  }
  // A job described with a cancellation-looking word is WORK CONTENT, not a
  // cancellation — the bare `scrap`/`cancelled` stems are gone.
  check(
    !isInvoiceCancelOrRefusal("The client is Acme Corp. Scrap metal cleanup, $1,200."),
    "a job described as scrap-metal work is NOT a cancellation",
  );
  check(!isInvoiceCancelOrRefusal("cancelled order cleanup, $1,200"), "a past-tense 'cancelled' describing the job is NOT a cancellation");
  const scrapMiss = invoiceFollowUpMissing("The client is Acme Corp. Scrap metal cleanup, $1,200.", {
    priorText: TURN1,
    priorTurns: [TURN1],
  });
  check(
    Array.isArray(scrapMiss) && scrapMiss.length === 0,
    `the complete scrap-metal work description has NO missing facts — it forces the draft ([] expected, got ${JSON.stringify(scrapMiss)})`,
  );
  // Actual cancellation instructions still cancel.
  for (const cancel of [
    "Cancel that.", "Cancel it.", "Cancel the invoice.", "Cancel my invoice request.",
    "Never mind.", "Forget it.", "Scrap the invoice.", "Scrap it.", "Abort.",
  ]) {
    check(isInvoiceCancelOrRefusal(cancel), `isInvoiceCancelOrRefusal still recognises "${cancel}"`);
  }
  // The draft-only answer the reviewer named verbatim keeps working.
  const DONT_SEND_YET = "Do not send the invoice to Acme Corp yet.";
  check(!isInvoiceCancelOrRefusal(DONT_SEND_YET), "a do-not-SEND prohibition is still NOT a cancel/refusal");
  const dontSendYetMiss = invoiceFollowUpMissing(DONT_SEND_YET, {
    priorText: COMPLETE_PRIOR.join("\n"),
    priorTurns: COMPLETE_PRIOR,
  });
  check(
    Array.isArray(dontSendYetMiss) && dontSendYetMiss.length === 0,
    `"${DONT_SEND_YET}" still answers — every fact present, NO missing facts (got ${JSON.stringify(dontSendYetMiss)})`,
  );

  // ── #21180 item 3 (PR #1030 round 2): the exact reviewer failures, pinned ──
  // (A) Cancellations with a politeness/adverb marker before `cancel`, and
  // `cancel` bare on `invoice` with no article — these returned [] on
  // f34c5a57 and wrongly forced the draft; they must leave the forced path.
  for (const cancel of [
    "The client is Acme Corp. Please cancel.",
    "The client is Acme Corp. Actually cancel.",
    "The client is Acme Corp. Cancel invoice.",
    "The client is Acme Corp. Go ahead and cancel.",
  ]) {
    check(isInvoiceCancelOrRefusal(cancel), `isInvoiceCancelOrRefusal recognises "${cancel}"`);
    check(
      invoiceFollowUpMissing(cancel, { priorText: COMPLETE_PRIOR.join("\n"), priorTurns: COMPLETE_PRIOR }) === null,
      `"${cancel}" leaves the forced path — NOT an answer even with every fact present`,
    );
    check(
      underSpecifiedInvoiceMissing(cancel, { priorText: COMPLETE_PRIOR.join("\n") }).length === 0,
      `"${cancel}" is NOT re-asked for facts it will never supply`,
    );
  }
  // (B) Refusals: `don't want` directly before `an invoice` (no creation
  // verb), and curly-apostrophe (U+2019) variants — normalised once at the
  // top of the guard, so both spellings leave the forced path.
  for (const refusal of [
    "I don't want an invoice for Acme Corp.",
    "I don’t want an invoice for Acme Corp.",
    "I don’t want you to write an invoice for Acme Corp.",
    "Don’t write the invoice for Acme Corp.",
    "I don’t need the invoice for Acme Corp.",
  ]) {
    check(isInvoiceCancelOrRefusal(refusal), `isInvoiceCancelOrRefusal recognises the refusal "${refusal}"`);
    check(
      invoiceFollowUpMissing(refusal, { priorText: COMPLETE_PRIOR.join("\n"), priorTurns: COMPLETE_PRIOR }) === null,
      `"${refusal}" leaves the forced path — NOT an answer even with every fact present`,
    );
    check(
      underSpecifiedInvoiceMissing(refusal, { priorText: COMPLETE_PRIOR.join("\n") }).length === 0,
      `"${refusal}" is NOT re-asked for facts it will never supply`,
    );
  }
  // (C) Uncertainty is NOT work: "Not sure" beside the amount names no work,
  // so a cold answer asking only client+amount must re-ask for the work.
  for (const unsure of [
    "The client is Acme Corp. Not sure, $1,200.",
    "The client is Acme Corp. Unsure, $1,200.",
    "The client is Acme Corp. Not certain yet, $1,200.",
    "The client is Acme Corp. Haven't decided, $1,200.",
    "The client is Acme Corp. No idea, $1,200.",
  ]) {
    check(!isInvoiceCancelOrRefusal(unsure), `"${unsure}" is NOT a cancellation/refusal — it is an answer`);
    const unsureMiss = invoiceFollowUpMissing(unsure);
    check(
      Array.isArray(unsureMiss) &&
        unsureMiss.length === 1 &&
        /job|work/i.test(unsureMiss[0]),
      `"${unsure}" asks ONLY for the work — uncertainty names no work (got ${JSON.stringify(unsureMiss)})`,
    );
  }
  // Preserved regressions (#21164 / #21131): the new branches above did NOT
  // re-broaden over work content or delivery prohibitions.
  check(!isInvoiceCancelOrRefusal("Scrap metal cleanup"), "'Scrap metal cleanup' is still NOT a cancellation");
  check(!isInvoiceCancelOrRefusal("cancelled order cleanup"), "'cancelled order cleanup' is still NOT a cancellation");
  check(
    Array.isArray(invoiceFollowUpMissing("The client is Acme Corp. Scrap metal cleanup, $1,200.", {
      priorText: COMPLETE_PRIOR.join("\n"),
      priorTurns: COMPLETE_PRIOR,
    })) &&
      invoiceFollowUpMissing("The client is Acme Corp. Scrap metal cleanup, $1,200.", {
        priorText: COMPLETE_PRIOR.join("\n"),
        priorTurns: COMPLETE_PRIOR,
      })!.length === 0,
    "the scrap-metal work description still has NO missing facts — forces the draft",
  );
  check(
    !/job|work/i.test(
      (invoiceFollowUpMissing("The client is Acme Corp. I did kitchen plumbing repairs for them for $1,200.", {
        priorText: TURN1,
        priorTurns: [TURN1],
      }) ?? []).join(" "),
    ),
    "a real work description ('kitchen plumbing repairs') is NOT caught by the uncertainty gate",
  );
}

// Copula / label client naming through the fresh-ask predicate (#20926 case 2 preserved).
check(
  !underSpecifiedInvoiceMissing("Write an invoice for the job. The client is Acme Corp.").some((x) => /client/i.test(x)),
  "'The client is Acme Corp' names the client (copula form)",
);
check(
  !underSpecifiedInvoiceMissing("Write an invoice. Customer: Northfield Homes. Gutter cleaning, $420.").some((x) => /client/i.test(x)),
  "'Customer: Northfield Homes' names the client (label form)",
);
check(
  underSpecifiedInvoiceMissing("Write an invoice. The client is unhappy about the delay.").some((x) => /client/i.test(x)),
  "'The client is unhappy' (a description, not a name) still asks for the client",
);
// #20926 case 2: generic phrases are still not named clients.
for (const [label, msg] of [
  ["2b", "Write an invoice to our client"],
  ["2c", "Write an invoice to the client"],
  ["2d", "Write an invoice to my client"],
] as Array<[string, string]>) {
  check(underSpecifiedInvoiceMissing(msg).some((x) => /client/i.test(x)), `case ${label} "${msg}" still asks which client it's for`);
}

// ── 2. the mocked server turns ──────────────────────────────────────────────
const { OFFER_TEXT } = await import("../src/lib/buzzy/oneMode");

const scenario = { reply: "" };
const gw = { main: 0, extract: 0, stream: 0 };
const gwRequests: string[] = [];

function handleGateway(req: any, res: any, body: string) {
  gwRequests.push(String(req.url ?? ""));
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "m-primary", pricing: { prompt: "0.000001", completion: "0.000002" } }] }));
    return;
  }
  let payload: any = {};
  try { payload = JSON.parse(body); } catch { payload = {}; }
  const model = String(payload?.model ?? "");
  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  const text = messages.map((m: any) => String(m?.content ?? "")).join("\n");
  const send = (content: string) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      model,
      choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    }));
  };
  if (payload?.stream === true) {
    gw.stream += 1;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    for (let at = 0; at < scenario.reply.length; at += 400) {
      res.write(`data: ${JSON.stringify({ model, choices: [{ delta: { content: scenario.reply.slice(at, at + 400) } }] })}\n\n`);
    }
    res.write(`data: ${JSON.stringify({ model, choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }
  if (text.includes("Extract these four facts")) {
    gw.extract += 1;
    send(JSON.stringify({ challenge: null, difficulties: null, who_involved: null, end_goal: null }));
    return;
  }
  if (text.includes("You prepare one quick question")) {
    send(JSON.stringify({ question: null, suggested: "" }));
    return;
  }
  if (text.includes("Reply with ONLY a JSON object")) {
    send(JSON.stringify({ title: "Invoice", summary: "Invoice follow-up turn.", category: "chat" }));
    return;
  }
  gw.main += 1;
  send(scenario.reply);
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

const realFetch = globalThis.fetch.bind(globalThis);
const externalAttempts: string[] = [];
globalThis.fetch = ((input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url)) return realFetch(input, init);
  if (url.startsWith("https://api.search.brave.com/")) {
    return Promise.resolve(new Response(JSON.stringify({ web: { results: [] } }), { status: 200, headers: { "content-type": "application/json" } }));
  }
  externalAttempts.push(url);
  return Promise.reject(new Error(`invoice-followup-draft test blocked an external fetch: ${url}`));
}) as typeof fetch;

// The mocked reply model writes the draft invoice from the owner's own facts.
const DRAFT_REPLY =
  "# Invoice\n\n" +
  "Bill to: Acme Corp\n\n" +
  "Kitchen plumbing repairs — the job finished last week.\n\n" +
  "Amount due: $1,200.00\n\n" +
  "Due on receipt. Nothing has been sent; this draft is for your review.";

const GENERIC_OPENER = "What problem are you trying to solve?";

function assertDraft(turn: any, label: string) {
  check(turn.ok === true, `[${label}] the follow-up turn answered (err=${String(turn.error ?? "")})`);
  check(
    !String(turn.reply).includes(GENERIC_OPENER),
    `[${label}] the reply is NOT the generic interview opener (got ${JSON.stringify(turn.reply)})`,
  );
  check(
    turn.reply !== OFFER_TEXT && !String(turn.reply).includes("I can ask a few questions before I start") && !String(turn.reply).includes("which do you prefer"),
    `[${label}] the reply is not the offer chooser (got ${JSON.stringify(turn.reply)})`,
  );
  check(
    !String(turn.reply).startsWith("Before I write the invoice, tell me"),
    `[${label}] the reply is not a missing-facts re-ask — the facts were complete (got ${JSON.stringify(turn.reply)})`,
  );
  check(
    (turn as any).choice === undefined,
    `[${label}] no suggestion-chips / choice-button gate blocks the draft (choice=${JSON.stringify((turn as any).choice ?? null)})`,
  );
  check(String(turn.reply).includes("Acme Corp"), `[${label}] the draft names the client Acme Corp (got ${JSON.stringify(turn.reply)})`);
  check(/kitchen plumbing|plumbing repairs/i.test(String(turn.reply)), `[${label}] the draft names the work (kitchen plumbing repairs)`);
  check(/\$?\s?1,?200(?:\.00)?/.test(String(turn.reply)), `[${label}] the draft names the amount ($1,200 / 1200.00)`);
}

// ── CASE A — the exact two-turn repro ───────────────────────────────────────
console.log("\nCASE A — the exact two-turn repro: ask, then draft");
{
  const userId = "u_invfu_a";
  const sessionId = "sess_invfu_a";
  scenario.reply = DRAFT_REPLY;

  // Turn 1: the under-specified ask stops on the specific missing facts.
  const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
  check(turn1.ok === true, `[A] turn 1 answered (err=${String((turn1 as any).error ?? "")})`);
  check(
    String(turn1.reply).startsWith("Before I write the invoice, tell me"),
    `[A] turn 1 asks the targeted invoice missing-facts question (got ${JSON.stringify(turn1.reply)})`,
  );
  check(
    /client/i.test(String(turn1.reply)) && /job|work/i.test(String(turn1.reply)) && /amount/i.test(String(turn1.reply)),
    `[A] turn 1's ask names client, job and amount (got ${JSON.stringify(turn1.reply)})`,
  );
  check(!String(turn1.reply).includes(GENERIC_OPENER), `[A] turn 1 is not the generic opener`);

  // Turn 2: the answer with every fact — straight to the draft.
  const mainBefore = gw.main;
  const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN2 });
  assertDraft(turn2, "A");
  check(gw.main > mainBefore, `[A] the follow-up reached the reply model — the quick path did NOT short-circuit it (gw.main ${mainBefore} → ${gw.main})`);
}

// ── CASE B — still missing a fact: re-ask, never fabricate ──────────────────
console.log("\nCASE B — the amount-less follow-up re-asks, never invents");
{
  const userId = "u_invfu_b";
  const sessionId = "sess_invfu_b";
  scenario.reply = "THE REPLY MODEL MUST NOT RUN ON AN INCOMPLETE ANSWER";

  const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
  check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[B] turn 1 asks the targeted question (got ${JSON.stringify(turn1.reply)})`);

  const mainBefore = gw.main;
  const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN2_NO_AMOUNT });
  check(turn2.ok === true, `[B] the amount-less follow-up answered (err=${String((turn2 as any).error ?? "")})`);
  check(
    String(turn2.reply).startsWith("Before I write the invoice, tell me") && /amount/i.test(String(turn2.reply)),
    `[B] the reply is the targeted missing-facts ask for the AMOUNT (got ${JSON.stringify(turn2.reply)})`,
  );
  check(
    !/client/i.test(String(turn2.reply)),
    `[B] the reply does NOT re-ask for the client (it was named) (got ${JSON.stringify(turn2.reply)})`,
  );
  check(!String(turn2.reply).includes(GENERIC_OPENER), `[B] the reply is not the generic opener`);
  check(
    !/\$?\s?\d[\d,]*(?:\.\d+)?/.test(String(turn2.reply)),
    `[B] the reply fabricates NO amount (got ${JSON.stringify(turn2.reply)})`,
  );
  check(
    !/# Invoice/i.test(String(turn2.reply)),
    `[B] the reply is not a fabricated complete draft (got ${JSON.stringify(turn2.reply)})`,
  );
  check((turn2 as any).choice === undefined, `[B] no choice-button gate (choice=${JSON.stringify((turn2 as any).choice ?? null)})`);
  check(gw.main === mainBefore, `[B] the incomplete answer stayed on the quick path — no model call (gw.main ${mainBefore} → ${gw.main})`);
}

// ── CASE C — "draft only, do not send": nothing goes outward ────────────────
console.log("\nCASE C — draft-only / do-not-send: nothing sent outward");
{
  const userId = "u_invfu_c";
  const sessionId = "sess_invfu_c";
  scenario.reply = DRAFT_REPLY;
  const extBefore = externalAttempts.length;
  const gwBefore = gwRequests.length;

  const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
  check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[C] turn 1 asks the targeted question`);
  check(/nothing is sent until you approve it/i.test(String(turn1.reply)), `[C] turn 1's ask states the approval boundary (got ${JSON.stringify(turn1.reply)})`);

  const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN2_DRAFT_ONLY });
  assertDraft(turn2, "C");
  check(
    !/\b(?:sent|emailed|wired|remitted|transferred)\b/i.test(String(turn2.reply)) || /nothing has been sent|not.*sent/i.test(String(turn2.reply)),
    `[C] the reply is a draft for review, not a send confirmation (got ${JSON.stringify(turn2.reply)})`,
  );
  check(externalAttempts.length === extBefore, `[C] zero external fetch attempts during the draft-only turn (was ${extBefore}, now ${externalAttempts.length})`);
  // Every gateway request the turn made was an LLM endpoint — no send/mail/wire call.
  const nonLlm = gwRequests.slice(gwBefore).filter((u) => !/\/(models|chat\/completions)(\/|$)/.test(u));
  check(nonLlm.length === 0, `[C] every gateway request was an LLM endpoint — no send/mail/wire call (got ${JSON.stringify(nonLlm)})`);
}

// ── CASE D — the 3-turn repro: client+work in one answer, amount in the next ──
console.log("\nCASE D — the 3-turn case: the amount-only turn keeps the work, drafts it");
{
  const userId = "u_invfu_d";
  const sessionId = "sess_invfu_d";
  scenario.reply = DRAFT_REPLY;

  const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
  check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[D] turn 1 asks the targeted question (got ${JSON.stringify(turn1.reply)})`);

  // Turn 2: client + work, no amount — the guard re-asks for the amount ONLY.
  const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN2_NO_AMOUNT });
  check(
    String(turn2.reply).startsWith("Before I write the invoice, tell me") && /amount/i.test(String(turn2.reply)),
    `[D] turn 2 asks ONLY for the amount (got ${JSON.stringify(turn2.reply)})`,
  );
  check(!/client/i.test(String(turn2.reply)), `[D] turn 2's ask does not re-ask the client (got ${JSON.stringify(turn2.reply)})`);

  // Turn 3: the amount — every fact is now present ACROSS the prior turns, so
  // the draft is written and the work is NOT asked for again.
  const mainBefore = gw.main;
  const turn3 = await server.chatLoop({ userId, jobId: null, sessionId, message: "$1,200" });
  assertDraft(turn3, "D");
  check(
    !/job or work/i.test(String(turn3.reply)),
    `[D] turn 3 does NOT ask which job or work it bills for again (got ${JSON.stringify(turn3.reply)})`,
  );
  check(gw.main > mainBefore, `[D] the completed 3-turn answer reached the reply model (gw.main ${mainBefore} → ${gw.main})`);
}

// ── CASE E — cancellations keep the ordinary path, never force the draft ────
console.log("\nCASE E — cancel / refuse-to-write keeps the ordinary ladder");
{
  for (const [label, cancel] of [
    ["E1", "Don't write the invoice for Acme Corp."],
    ["E2", "Cancel that. The client is Acme Corp."],
    // #21164 item 3: the refusal-to-create phrasings the verb-adjacent
    // negation missed — they must leave the forced path too.
    ["E3", "I don't want you to write an invoice for Acme Corp."],
    ["E4", "No invoice for Acme Corp, please."],
    ["E5", "Actually, I no longer need the invoice for Acme Corp."],
  ] as Array<[string, string]>) {
    const userId = "u_invfu_" + label.toLowerCase();
    const sessionId = "sess_invfu_" + label.toLowerCase();
    scenario.reply = "THE ORDINARY LADDER REPLY — NOT AN INVOICE DRAFT";

    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[${label}] turn 1 asks the targeted question`);

    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: cancel });
    check(
      !String(turn2.reply).startsWith("Before I write the invoice, tell me"),
      `[${label}] the cancellation is NOT met with a missing-facts re-ask (got ${JSON.stringify(turn2.reply)})`,
    );
    check(
      !/# Invoice/i.test(String(turn2.reply)) && !String(turn2.reply).includes("Acme Corp"),
      `[${label}] the cancellation does NOT draft an invoice for Acme Corp (got ${JSON.stringify(turn2.reply)})`,
    );
  }
}

// ── CASE F — #21164 item 3: a work description with cancellation-looking
// words is ordinary work: every fact present → the draft is forced, no re-ask.
console.log("\nCASE F — 'Scrap metal cleanup' work description forces the draft");
{
  const userId = "u_invfu_f";
  const sessionId = "sess_invfu_f";
  const SCRAP_REPLY =
    "# Invoice\n\nBill to: Acme Corp\n\nScrap metal cleanup — the yard job.\n\n" +
    "Amount due: $1,200.00\n\nDue on receipt. Nothing has been sent; this draft is for your review.";
  scenario.reply = SCRAP_REPLY;

  const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
  check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[F] turn 1 asks the targeted question`);

  const mainBefore = gw.main;
  const turn2 = await server.chatLoop({
    userId,
    jobId: null,
    sessionId,
    message: "The client is Acme Corp. Scrap metal cleanup, $1,200.",
  });
  check(turn2.ok === true, `[F] the work-description turn answered (err=${String((turn2 as any).error ?? "")})`);
  check(
    !String(turn2.reply).startsWith("Before I write the invoice, tell me"),
    `[F] the reply is NOT a missing-facts re-ask — every fact was present (got ${JSON.stringify(turn2.reply)})`,
  );
  check(
    !String(turn2.reply).includes(GENERIC_OPENER) && turn2.reply !== OFFER_TEXT && !(turn2 as any).choice,
    `[F] the reply is not the generic opener / offer chooser (got ${JSON.stringify(turn2.reply)})`,
  );
  check(
    String(turn2.reply).includes("Acme Corp") && /scrap metal/i.test(String(turn2.reply)) && /\$?1,?200/.test(String(turn2.reply)),
    `[F] the forced draft names Acme Corp + scrap metal cleanup + $1,200 (got ${JSON.stringify(turn2.reply)})`,
  );
  check(gw.main > mainBefore, `[F] the completed answer reached the reply model — invoice_followup_go forced (gw.main ${mainBefore} → ${gw.main})`);
}

// ── CASE G — #21180 item 3 (round 2): new cancellations/refusals keep the
// ordinary ladder; the uncertainty answer re-asks for the work only.
console.log("\nCASE G — round-2 cancellations/refusals keep the ordinary ladder; uncertainty re-asks");
{
  for (const [label, msg] of [
    ["G1", "The client is Acme Corp. Please cancel."],
    ["G2", "The client is Acme Corp. Actually cancel."],
    ["G3", "The client is Acme Corp. Cancel invoice."],
    ["G4", "I don't want an invoice for Acme Corp."],
    ["G5", "I don’t want you to write an invoice for Acme Corp."],
  ] as Array<[string, string]>) {
    const userId = "u_invfu_" + label.toLowerCase();
    const sessionId = "sess_invfu_" + label.toLowerCase();
    scenario.reply = "THE ORDINARY LADDER REPLY — NOT AN INVOICE DRAFT";

    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[${label}] turn 1 asks the targeted question`);

    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: msg });
    check(
      !String(turn2.reply).startsWith("Before I write the invoice, tell me"),
      `[${label}] the cancellation/refusal is NOT met with a missing-facts re-ask (got ${JSON.stringify(turn2.reply)})`,
    );
    check(
      !/# Invoice/i.test(String(turn2.reply)) && !String(turn2.reply).includes("Acme Corp"),
      `[${label}] the cancellation/refusal does NOT draft an invoice for Acme Corp (got ${JSON.stringify(turn2.reply)})`,
    );
  }
  // The uncertainty answer re-asks for the WORK only — client and amount were
  // supplied, "Not sure" names no work.
  {
    const userId = "u_invfu_g6";
    const sessionId = "sess_invfu_g6";
    scenario.reply = "THE REPLY MODEL MUST NOT RUN ON AN INCOMPLETE ANSWER";

    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[G6] turn 1 asks the targeted question`);

    const mainBefore = gw.main;
    const turn2 = await server.chatLoop({
      userId,
      jobId: null,
      sessionId,
      message: "The client is Acme Corp. Not sure, $1,200.",
    });
    check(turn2.ok === true, `[G6] the uncertainty turn answered (err=${String((turn2 as any).error ?? "")})`);
    check(
      String(turn2.reply).startsWith("Before I write the invoice, tell me") && /job|work/i.test(String(turn2.reply)),
      `[G6] "Not sure" names no work — the reply re-asks for the work (got ${JSON.stringify(turn2.reply)})`,
    );
    check(
      !/client/i.test(String(turn2.reply)),
      `[G6] the re-ask does NOT repeat the client (it was named) (got ${JSON.stringify(turn2.reply)})`,
    );
    check(gw.main === mainBefore, `[G6] the incomplete answer stayed on the quick path — no model call (gw.main ${mainBefore} → ${gw.main})`);
  }
}

// ── 3. source pins — the routing is invoice-scoped ──────────────────────────
console.log("\nsource pins — the follow-up routing is invoice-scoped");
{
  const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check(
    serverSrc.includes("isInvoiceMissingFactsAsk(lastReplyText)"),
    "server.ts recognises the guard's own ask in history before reading a follow-up",
  );
  check(
    serverSrc.includes("invoiceFollowUpMissing(message, { priorText: invoicePriorText, priorTurns: invoicePriorUserTurns })"),
    "server.ts reads the follow-up against the same prior text AND the prior turns per turn (PR #1030 review)",
  );
  check(
    serverSrc.includes("!isInvoiceCancelOrRefusal(message)"),
    "server.ts keeps cancellations/refusals to CREATE the invoice off the follow-up branch (PR #1030 review)",
  );
  check(
    serverSrc.includes('noteGuard(trace, "invoice_followup_go")'),
    "a completed follow-up forces the go step and is traced",
  );
  check(
    serverSrc.includes('isInvoiceMissingFactsAsk, isInvoiceCancelOrRefusal, invoiceFollowUpMissing } from "./invoiceGuard"'),
    "the helpers are imported from the invoice-guard module — one definition, shared",
  );
  // #20926 stop-scope wiring preserved.
  check(/const invoiceMissing\s*=/.test(serverSrc) && /invoiceStop/.test(serverSrc), "the fresh-ask invoiceStop wiring is preserved");
  check(/doorStop\s*\|\|\s*invoiceStop/.test(serverSrc), "the early return still omits choice buttons on invoiceStop");
  check(/underSpecifiedInvoiceMissing\(message, \{ priorText: invoicePriorText \}\)/.test(serverSrc), "the fresh ask still reads priorText");
  // No repro sentence hardcoded in the server — detection is the shared helpers.
  check(!serverSrc.includes(TURN2) && !serverSrc.includes(TURN1) && !serverSrc.includes(TURN2_NO_AMOUNT), "no repro sentence is hardcoded in server.ts");
}

// ── the run never touched the network ───────────────────────────────────────
check(externalAttempts.length === 0, `zero external fetch attempts for the whole run (got ${externalAttempts.length}: ${externalAttempts.slice(0, 3).join(", ")})`);

gateway.close();
console.log(failures ? `\n${failures} failure(s)` : "\nall invoice-followup-draft checks passed");
process.exit(failures ? 1 : 0);