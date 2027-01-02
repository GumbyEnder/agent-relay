/**
 * T-16 — a turn's cost_usd must count every call the turn burned.
 *
 * Covers the six holds from review 15665:
 *  1. the TEXT STREAM requests and parses usage (include_usage + the
 *     choices:[] usage frame) — a streamed typed turn must land priced;
 *  2. a multi-round tool turn sums every round (server pins);
 *  3. the read-aloud's usage rides with the boolean, and the quick paths
 *     write the token/cost columns (server pins);
 *  4. dropped ladder attempts stay SEPARATE {model, usage} entries, each
 *     priced with its own model — never folded into the winner's usage;
 *  5. a call that ran but reported no usage lands as `unreported`, and the
 *     row's cost stays NULL — onUsage firing only on success used to price
 *     the row without the silent call;
 *  6. these checks themselves (the reviewer's ask).
 *
 * The llm.ts checks drive the real module with a stubbed network; the
 * server.ts checks pin the wiring the module tests cannot reach (server.ts
 * needs a database to import).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

process.env.BZ_CHAT_BASE_URL = "http://llm.test/v1";
process.env.BZ_CHAT_KEY = "test-key";
process.env.BZ_CHAT_MODEL = "vendor/empty-model";
process.env.BZ_CHAT_MODELS = JSON.stringify([
  { label: "Empty", model: "vendor/empty-model" },
  { label: "Backup", model: "vendor/backup-model" },
]);

const L = await import("../src/lib/buzzy/llm");

let passed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) throw new assert.AssertionError({ message: "FAIL " + what });
  passed += 1;
  console.log("  ok   " + what);
};
const realFetch = globalThis.fetch;
let lastRequestBody: any = null;
function stub(answer: (model: string, body: any) => any) {
  globalThis.fetch = (async (_url: any, init: any) => {
    const body = JSON.parse(String(init.body));
    lastRequestBody = body;
    const r = answer(body.model, body);
    if (r instanceof Response) return r;
    return new Response(JSON.stringify(r), { status: 200 });
  }) as typeof fetch;
}
const emptyWithUsage = (model: string) => ({
  model,
  choices: [{ message: { content: null, reasoning: null }, finish_reason: "length" }],
  usage: { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 },
});
const answerWithUsage = (model: string) => ({
  model,
  choices: [{ message: { content: "Budget noted." }, finish_reason: "stop" }],
  usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
});
/** SSE response: one data frame per chunk, then [DONE]. */
const sse = (chunks: object[]) => {
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  const bytes = new TextEncoder().encode(body);
  const stream = new ReadableStream({
    start(controller) { controller.enqueue(bytes); controller.close(); },
  });
  return new Response(stream, { status: 200 });
};
const usageFrame = (model: string, usage: object) => ({ model, choices: [], usage });

// ── §4/§1 buffered ladder: dropped attempts stay SEPARATE entries ─────────
{
  stub((model) => (model === "vendor/empty-model" ? emptyWithUsage(model) : answerWithUsage(model)));
  const r = await L.chatCompletionFull([{ role: "user", content: "The budget is 12,000." }]);
  check(r.content === "Budget noted.", "the backup model still answers after two empty tries");
  check(r.usage?.promptTokens === 10, `the winner's usage is its OWN (10), not the ladder sum (got ${r.usage?.promptTokens})`);
  check(r.usageLedger.length === 3, `the two failed attempts are kept as separate entries (got ${r.usageLedger.length})`);
  check(
    r.usageLedger[0]?.model === "vendor/empty-model" && r.usageLedger[0]?.usage.promptTokens === 100 &&
    r.usageLedger[1]?.model === "vendor/empty-model" && r.usageLedger[1]?.usage.promptTokens === 100,
    "each dropped attempt carries the model it actually ran on — never re-priced at the served model",
  );
  check(
    r.usageLedger[2]?.model === "vendor/backup-model" && r.usageLedger[2]?.usage.promptTokens === 10,
    "the answering attempt is the ledger's own last entry",
  );
  check(r.unreportedCalls === 0, "attempts that reported usage do not poison the row");
}
{
  stub((model) => emptyWithUsage(model));
  let err: any = null;
  try { await L.chatCompletionFull([{ role: "user", content: "hi" }]); } catch (e) { err = e; }
  check(err instanceof L.EmptyCompletionError, "every model empty still throws the empty_completion error");
  check(err?.usage?.promptTokens === 100, "and the error carries the usage its attempt burned");
}
{
  // §5 in the ladder: an empty attempt that sent NO usage is `unreported`,
  // never silently dropped — the row prices NULL instead of undercounting.
  stub((model) => (model === "vendor/empty-model"
    ? { model, choices: [{ message: { content: null }, finish_reason: "length" }] }
    : answerWithUsage(model)));
  const r = await L.chatCompletionFull([{ role: "user", content: "hi" }]);
  check(r.usageLedger.length === 1 && r.usageLedger[0]?.usage.promptTokens === 10,
    "an empty attempt with no usage adds no entry (got the winner's own 10)");
  check(r.unreportedCalls === 2, `but it IS counted as unreported (got ${r.unreportedCalls}) — the row prices NULL, never 0`);
}

// ── §1 the text stream requests and parses usage ───────────────────────────
{
  stub((model) => (model === "vendor/empty-model"
    ? sse([
        { model, choices: [{ delta: { content: "Hi" }, finish_reason: null }] },
        usageFrame(model, { prompt_tokens: 30, completion_tokens: 7, total_tokens: 37 }),
      ])
    : answerWithUsage(model)));
  const seen: string[] = [];
  const r = await L.chatCompletionStream([{ role: "user", content: "hi" }], undefined, (d) => seen.push(d));
  check(lastRequestBody?.stream_options?.include_usage === true,
    "the streamed request carries stream_options.include_usage — without it the gateway sends no usage frame at all");
  check(r.content === "Hi" && seen.join("") === "Hi", "the stream still delivers its text");
  check(r.usage?.promptTokens === 30 && r.usage?.completionTokens === 7 && r.usage?.totalTokens === 37,
    `the usage frame (choices:[] + top-level usage) is parsed (got ${JSON.stringify(r.usage)})`);
  check(r.usageLedger.length === 1 && r.usageLedger[0]?.model === "vendor/empty-model" && r.usageLedger[0]?.usage.promptTokens === 30,
    "the streamed call lands on its ledger with its own model");
  check(r.unreportedCalls === 0, "a streamed turn that reported usage is fully priced");
}
{
  // §5 on the stream: a clean stream with NO usage frame stays null and is
  // counted unreported — the row keeps cost NULL, never 0-from-missing.
  stub((model) => sse([{ model, choices: [{ delta: { content: "No usage." }, finish_reason: "stop" }] }]));
  const r = await L.chatCompletionStream([{ role: "user", content: "hi" }], undefined, () => {});
  check(r.usage === null && r.usageLedger.length === 0, "a stream that never sent a usage frame reports nothing");
  check(r.unreportedCalls === 1, "and counts as an unreported call — unknown is not zero");
}
{
  // A usage object that says zero tokens is a real zero and flows through.
  stub((model) => sse([
    { model, choices: [{ delta: { content: "Free." }, finish_reason: "stop" }] },
    usageFrame(model, { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }),
  ]));
  const r = await L.chatCompletionStream([{ role: "user", content: "hi" }], undefined, () => {});
  check(r.usage?.totalTokens === 0 && r.usageLedger.length === 1 && r.unreportedCalls === 0,
    "an all-zero usage object is a real zero, not a missing one");
}
{
  // §1's ladder: an empty stream that DID report usage, retried on the next
  // model — the failed attempt's entry rides in front with its own model.
  stub((model) => (model === "vendor/empty-model"
    ? sse([
        { model, choices: [{ delta: { content: "" }, finish_reason: "stop" }] },
        usageFrame(model, { prompt_tokens: 100, completion_tokens: 5, total_tokens: 105 }),
      ])
    : sse([
        { model, choices: [{ delta: { content: "Budget noted." }, finish_reason: "stop" }] },
        usageFrame(model, { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }),
      ])));
  const r = await L.chatCompletionStream([{ role: "user", content: "hi" }], undefined, () => {});
  check(r.content === "Budget noted.", "the stream ladder retries an empty stream on the next model");
  check(
    r.usageLedger.length === 2 &&
    r.usageLedger[0]?.model === "vendor/empty-model" && r.usageLedger[0]?.usage.promptTokens === 100 &&
    r.usageLedger[1]?.model === "vendor/backup-model" && r.usageLedger[1]?.usage.promptTokens === 10,
    `the dropped stream attempt keeps its OWN model and tokens in the ledger (got ${JSON.stringify(r.usageLedger)})`,
  );
  check(r.usage?.promptTokens === 10, "the answering attempt's usage is the one the caller sees on .usage");
}

// ── §5 onLedger: side calls that ran but reported nothing ───────────────────
{
  stub((model) => answerWithUsage(model));
  let ledger: any = null;
  const text = await L.chatCompletion([{ role: "user", content: "hi" }], { onLedger: (l) => { ledger = l; } });
  check(text === "Budget noted.", "chatCompletion still returns the text");
  check(ledger?.entries?.length === 1 && ledger.entries[0]?.usage?.promptTokens === 10 && ledger.unreported === 0,
    "onLedger fires on success with the call's full ledger");
}
{
  stub((model) => ({ model, choices: [{ message: { content: "No usage." }, finish_reason: "stop" }] }));
  let ledger: any = null;
  await L.chatCompletion([{ role: "user", content: "hi" }], { onLedger: (l) => { ledger = l; } });
  check(ledger?.entries?.length === 0 && ledger?.unreported === 1,
    "a side call that completed WITHOUT usage reports unreported=1 — the row prices NULL instead of skipping it");
}
{
  stub((model) => emptyWithUsage(model));
  let ledger: any = null;
  let err: any = null;
  try {
    await L.chatCompletion([{ role: "user", content: "hi" }], { onLedger: (l) => { ledger = l; } });
  } catch (e) { err = e; }
  check(err instanceof L.EmptyCompletionError, "every model empty still throws");
  check(ledger?.entries?.length === 4 && ledger?.unreported === 0,
    "onLedger fires even when the call gives up — the burned attempts were spent (a rejected race used to lose them)");
}
{
  stub((model) => answerWithUsage(model));
  let seen: any = null;
  await L.chatCompletion([{ role: "user", content: "hi" }], { onUsage: (usage, model) => { seen = { usage, model }; } });
  check(seen?.usage?.promptTokens === 10 && seen?.model === "vendor/empty-model",
    "onUsage still receives the burned usage and the model that burned it");
}
{
  stub((model) => ({ model, choices: [{ message: { content: "No usage." }, finish_reason: "stop" }] }));
  let called = false;
  await L.chatCompletion([{ role: "user", content: "hi" }], { onUsage: () => { called = true; } });
  check(!called, "onUsage is not called when the provider sent no usage — null stays a claim, not a zero");
}

// ── server.ts wiring (source pins — server.ts needs a DB to import) ────────
{
  const pin = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  const count = (re: RegExp) => (pin.match(re) ?? []).length;

  check(/const pricedEntries: CallUsage\[\] = \[\.\.\.turnMainLedger, \.\.\.turnSideLedger\];/.test(pin),
    "the row prices the TURN's ledgers (answering lane + side calls), not just the reply's own usage");
  check(/costOf\(\s*entry\.model,\s*entry\.usage\.promptTokens,\s*entry\.usage\.completionTokens,/.test(pin),
    "each entry is priced with its OWN model and tokens — costOf never sees the usage object");
  check(/turnUnreportedCalls === 0 && pricedEntries\.length > 0/.test(pin),
    "§5's NULL rule: any call that ran and reported nothing keeps cost_usd NULL (never 0)");
  // 7 noteMainCall(reply) (lane branches, follow-up round, tool-echo retry,
  // h01b early prose retry, #851 artifact-claim retry, go retry, #880 search-work
  // naming re-ask) + noteMainCall(closing) (final tool round) + the h01b late
  // backstop's noteMainCall(regenerated). Counting all three forms keeps a
  // future retry on a differently named binding from slipping past the pin.
  const noted = count(/\bnoteMainCall\([a-zA-Z]+\);/g);
  check(noted === 9 && count(/noteMainCall\(reply\);/g) === 7 && count(/noteMainCall\(regenerated\);/g) === 1,
    `§2 multi-round summation: every main-path round lands on the ledger — after the lane branches, the follow-up round, the tool-echo retry, the h01b early prose retry, the #851 artifact-claim retry, the go retry, the #880 search-work naming re-ask, the final closing round and the h01b late backstop regeneration (found ${noted})`);
  check(count(/onLedger: noteSideLedger/g) === 1 && count(/\bnoteSideLedger,\n/g) === 1,
    "both named side calls (extractDecisions, interviewQuestion) land on the ledger");
  check(/unreportedCalls: 1,/.test(pin),
    "the voice lane counts as an unreported call — capture-first keeps a voice row NULL by the rule, not by accident");
  check(count(/turnUnreportedCalls \+= 1;/g) >= 1 && /turnUnreportedCalls \+= read\.unreportedCalls;/.test(pin),
    "a rejected request and every silent read-aloud request are counted unreported");
  check(/turnMainLedger\.push\(\.\.\.read\.usageLedger\);/.test(pin),
    "§3: every reported read-aloud chunk carries its own usage and model onto the main ledger");
  // Quick paths: cloud-sync, one-mode pass-down and the deterministic
  // bookkeeping-reconcile pass (#21097 item 3) — all three make no reply-model
  // call, so each prices its own read-aloud via priceReadout(read).
  check(count(/await priceReadout\(read\)/g) === 3 && /if \(read\.unreportedCalls \|\| !read\.usageLedger\.length\) return null;/.test(pin),
    "all three quick paths price all read-aloud chunks, or stay NULL if any failed to report usage");
  // CR-67 (#745) adds turn_id to the MAIN row's column list so ledger rows
  // join; the three quick paths keep the bare list (so 4 full INSERTs incl. the main row).
  const quickInserts = count(/prompt_tokens, completion_tokens, total_tokens, latency_ms, model, cost_usd, attempt_id(, turn_id)?\)/g);
  check(quickInserts === 4,
    `§3: the cloud-sync, one-mode and bookkeeping-reconcile quick paths write the token/cost columns too (found ${quickInserts} full INSERTs incl. the main row)`);
  check(/const read = surface === "voice" && !!req\.speech && voiceAvailable\(\) \? await readAloud/.test(pin),
    "the quick paths take their usage from the read-aloud — their only LLM call");
  check(/turnPromptTokens = sumReported/.test(pin) && /turnCompletionTokens = sumReported/.test(pin),
    "the token columns carry the sums of the usages that reported");
}

globalThis.fetch = realFetch;
console.log("\nALL " + passed + " T-16 TURN-COST CHECKS PASSED");
