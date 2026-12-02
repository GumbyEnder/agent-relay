/**
 * #541 — a provider that answers with nothing must not end the person's turn.
 *
 * glm-5.3-flash returns an empty first choice on fact-bearing input, four turns
 * running, eight attempts in a row. The turn then reported "trouble connecting",
 * which sent people to check their network for a provider-side empty completion.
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
type Seen = { model: string; stream: boolean };
function stub(answer: (model: string, body: any) => any | "error401" | "empty") {
  const seen: Seen[] = [];
  globalThis.fetch = (async (_url: any, init: any) => {
    const body = JSON.parse(String(init.body));
    seen.push({ model: body.model, stream: !!body.stream });
    const r = answer(body.model, body);
    if (r === "error401") return new Response("nope", { status: 401 });
    if (r === "empty") return new Response(JSON.stringify({ model: body.model,
      choices: [{ message: { content: null, reasoning: null }, finish_reason: "length" }] }), { status: 200 });
    if (r instanceof Response) return r;
    return new Response(JSON.stringify(r), { status: 200 });
  }) as typeof fetch;
  return seen;
}
const says = (text: string, model: string) => ({
  model, choices: [{ message: { content: text }, finish_reason: "stop" }],
});

// ── the buffered lane ────────────────────────────────────────────────────
{
  const seen = stub((model) => (model === "vendor/empty-model" ? "empty" : says("Budget noted.", model)));
  const r = await L.chatCompletionFull([{ role: "user", content: "The budget is 12,000." }]);
  check(r.content === "Budget noted.", "an empty first choice is answered by the next model, not an error");
  check(seen.filter((c) => c.model === "vendor/empty-model").length === 2, "the routed model gets its two tries first");
  check(seen[seen.length - 1]!.model === "vendor/backup-model", "then the catalog's next model answers");
  check(r.model === "vendor/backup-model", "the reply reports the model that actually answered");
}
{
  const seen = stub(() => "empty");
  let err: any = null;
  try { await L.chatCompletionFull([{ role: "user", content: "The rollout starts 12 January." }]); } catch (e) { err = e; }
  check(err instanceof L.EmptyCompletionError, "when every model is empty the error is an EmptyCompletionError");
  check(err?.code === "empty_completion", "with its own code, not llm_error");
  check(/model=vendor\//.test(err.message) && /finish=length/.test(err.message),
    "and it names the model and the finish reason (the old error carried neither)");
  check(seen.length === 4, `every model got two tries (calls=${seen.length})`);
}
{
  const seen = stub(() => "error401");
  let err: any = null;
  try { await L.chatCompletionFull([{ role: "user", content: "hello" }]); } catch (e) { err = e; }
  check(!(err instanceof L.EmptyCompletionError), "a 401 is not an empty completion");
  check(seen.length === 1, "auth errors fail fast — no other model is tried");
}

// ── the streaming lane ───────────────────────────────────────────────────
const sse = (chunks: string[]) => new Response(
  new ReadableStream({ start(c) { for (const s of chunks) c.enqueue(new TextEncoder().encode(s)); c.close(); } }),
  { status: 200, headers: { "content-type": "text/event-stream" } },
);
const d = (o: any) => `data: ${JSON.stringify(o)}\n\n`;
{
  const pin = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check(/code: "empty_completion"/.test(pin), "the turn reports the empty_completion code");
  check(pin.indexOf("isEmptyCompletion(err)") < pin.indexOf("trouble connecting"), "and it is checked before the connection sentence");
}
{
  const E = { model: "vendor/empty-model", choices: [{ delta: {}, finish_reason: "stop" }] };
  const B = { model: "vendor/backup-model", choices: [{ delta: { content: "Seen." } }] };
  stub((m) => (m === "vendor/empty-model" ? sse([d(E)]) : sse([d(B), d({ model: "vendor/backup-model", choices: [{ delta: {}, finish_reason: "stop" }] })])));
  let text = "";
  const r = await L.chatCompletionStream([{ role: "user", content: "hi" }], undefined, (x) => { text += x; });
  check(r.content === "Seen." && text === "Seen.", "an empty stream is answered by the next model");
}
{
  const P = { model: "vendor/empty-model", choices: [{ delta: { content: "Half" } }, ] };
  const seen = stub(() => sse([d({ model: "vendor/empty-model", choices: [{ delta: { content: "Half" }, finish_reason: "stop" }] })]));
  const r = await L.chatCompletionStream([{ role: "user", content: "hi" }], undefined, () => {});
  check(r.content === "Half" && seen.length === 1, "a partial stream is never retried — that would say it twice");
}
globalThis.fetch = realFetch;
console.log("\nALL " + passed + " EMPTY-COMPLETION CHECKS PASSED");
