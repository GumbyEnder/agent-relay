/**
 * T-16 — a turn's cost_usd must count every call the turn burned.
 *
 * Three call paths used to drop usage on the floor (room 15623/15624):
 *  1. a failed "model said nothing" attempt in the buffered ladder parsed its
 *     usage and then threw it away when it moved to the next model;
 *  2. extractDecisions and interviewQuestion go through chatCompletion, which
 *     returns only the text — the side calls were invisible to the row;
 *  3. the assistant INSERT priced only the answering call's usage.
 *
 * These checks drive the real module with a stubbed network.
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
function stub(answer: (model: string, body: any) => any) {
  globalThis.fetch = (async (_url: any, init: any) => {
    const body = JSON.parse(String(init.body));
    const r = answer(body.model, body);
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

// ── the buffered ladder keeps what its failed attempts burned ─────────────
{
  stub((model) => (model === "vendor/empty-model" ? emptyWithUsage(model) : answerWithUsage(model)));
  const r = await L.chatCompletionFull([{ role: "user", content: "The budget is 12,000." }]);
  check(r.content === "Budget noted.", "the backup model still answers after two empty tries");
  check(r.usage?.promptTokens === 210, `the two failed attempts' prompt tokens are summed in (got ${r.usage?.promptTokens})`);
  check(r.usage?.completionTokens === 12, `and their completion tokens too (got ${r.usage?.completionTokens})`);
  check(r.usage?.totalTokens === 222, `total tokens across attempts (got ${r.usage?.totalTokens})`);
}
{
  stub((model) => emptyWithUsage(model));
  let err: any = null;
  try { await L.chatCompletionFull([{ role: "user", content: "hi" }]); } catch (e) { err = e; }
  check(err instanceof L.EmptyCompletionError, "every model empty still throws the empty_completion error");
  check(err?.usage?.promptTokens === 100, "and the error carries the usage its attempt burned (was dropped before T-16)");
}
{
  // A provider that omits usage on the empty attempts must not fabricate any.
  stub((model) => (model === "vendor/empty-model"
    ? { model, choices: [{ message: { content: null }, finish_reason: "length" }] }
    : answerWithUsage(model)));
  const r = await L.chatCompletionFull([{ role: "user", content: "hi" }]);
  check(r.usage?.promptTokens === 10, "an empty attempt with no usage adds nothing (got the winner's own 10)");
}

// ── chatCompletion reports usage to a side caller ─────────────────────────
{
  stub((model) => answerWithUsage(model));
  let seen: any = null;
  const text = await L.chatCompletion(
    [{ role: "user", content: "hi" }],
    { onUsage: (usage, model) => { seen = { usage, model }; } },
  );
  check(text === "Budget noted.", "chatCompletion still returns the text");
  check(seen?.usage?.promptTokens === 10 && seen?.model === "vendor/empty-model",
    "onUsage receives the burned usage and the model that burned it (the interview/extract side calls)");
}
{
  stub((model) => ({ model, choices: [{ message: { content: "No usage." }, finish_reason: "stop" }] }));
  let called = false;
  await L.chatCompletion([{ role: "user", content: "hi" }], { onUsage: () => { called = true; } });
  check(!called, "onUsage is not called when the provider sent no usage — null stays a claim, not a zero");
}

// ── the row prices the turn (source pins on server.ts) ────────────────────
{
  const pin = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check(/const pricedEntries/.test(pin), "the INSERT prices a list of turn entries, not just the reply");
  check(/costOf\(\s*entry\.model,\s*entry\.usage\.promptTokens,\s*entry\.usage\.completionTokens,/.test(pin),
    "each entry is priced with its OWN model and tokens — costOf never sees the usage object");
  check(/reply\.usage\s*\?\s*\[{ model: reply\.model, usage: reply\.usage \}, \.\.\.turnSideUsage\]/.test(pin),
    "the answering call plus the side-call ledger are the priced entries, and a voice row (usage null) prices nothing — capture-first keeps cost NULL");
  check(pin.indexOf("noteSideUsage,") > 0 && pin.indexOf("onUsage: noteSideUsage") > 0,
    "both named side calls (extractDecisions, interviewQuestion) land on the ledger");
  check(/turnPromptTokens/.test(pin) && /turnCompletionTokens/.test(pin),
    "the token columns carry the turn sums");
}

globalThis.fetch = realFetch;
console.log("\nALL " + passed + " T-16 TURN-COST CHECKS PASSED");
