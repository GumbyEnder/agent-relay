/**
 * CR-65 (#743) — fall back on a timeout or a server error, and stop when the
 * person leaves.
 *
 * What this proves, against a real local stand-in provider (no keys, no network):
 *   - a 503, a per-call timeout and a connection reset each end with a good answer
 *     from the next model on the ladder, 10 runs of 10 (fault injection);
 *   - a 4xx auth refusal still fails fast, with no ladder move;
 *   - after a side-effecting tool has run, a transport failure is NOT retried;
 *   - an abort stops the call at once, sends no further request, and is recorded
 *     as `aborted` in the structured line the turn trace picks up;
 *   - the sentence a person sees never carries the provider's own words.
 *
 *   npx tsx scripts/test-fallback-abort.ts
 */
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";

const ROUTED = "vendor/routed-model";
const BACKUP = "vendor/backup-model";
const GOOD = "good answer";

// ── A stand-in provider that can fail in four ways ───────────────────────────
// Only the routed model misbehaves: that is the shape of a bad provider day, and
// it is what the ladder exists for. Every other model answers.
type Mode = "ok" | "503" | "down503" | "401" | "hang" | "reset" | "midstream";
let mode: Mode = "ok";
type Seen = { model: string; stream: boolean; at: number };
const seen: Seen[] = [];
const since = (n: number) => seen.slice(n);
const NL = String.fromCharCode(10) + String.fromCharCode(10);
/** Lines of a text/event-stream, each one `data: {...}` and a blank line after. */
const sse = (res: http.ServerResponse, frames: unknown[]) => {
  for (const frame of frames) res.write("data: " + JSON.stringify(frame) + NL);
};
function answer(res: http.ServerResponse, model: string, stream: boolean) {
  if (stream) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    sse(res, [
      { model, choices: [{ index: 0, delta: { content: "good " } }] },
      { model, choices: [{ index: 0, delta: { content: "answer" } }] },
      { model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
      { usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 }, choices: [] },
    ]);
    res.end("");
    return;
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ model, choices: [{ index: 0, message: { role: "assistant", content: "good answer" }, finish_reason: "stop" }] }));
}

const server = http.createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let body: any = {};
    try { body = JSON.parse(raw || "{}"); } catch { body = {}; }
    const model = String(body.model || "");
    const stream = body.stream === true;
    seen.push({ model, stream, at: Date.now() });
    if ((mode as Mode) === "down503") {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "upstream unavailable" } }));
      return;
    }
    if (model !== ROUTED) return answer(res, model, stream);
    // The cast defeats control-flow narrowing: `mode` is reassigned by the tests below.
    const failing = mode as Mode;
    if (failing === "503") {
      res.writeHead(503, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "upstream unavailable" } }));
      return;
    }
    if (failing === "401") {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid API key provided." } }));
      return;
    }
    if (failing === "reset") { req.socket.destroy(); return; }
    if (failing === "hang") return;
    if (failing === "midstream") {
      res.writeHead(200, { "content-type": "text/event-stream" });
      sse(res, [{ model, choices: [{ index: 0, delta: { content: "half" } }] }]);
      return;
    }
    answer(res, model, stream);
  });
});

await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as AddressInfo).port;
process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:" + port + "/v1";
process.env.BZ_CHAT_KEY = "deployment-key";
process.env.BZ_CHAT_MODEL = ROUTED;
process.env.BZ_CHAT_MODELS = JSON.stringify([
  { label: "Routed", model: ROUTED },
  { label: "Backup", model: BACKUP },
]);
const L = await import("../src/lib/buzzy/llm");

let pass = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  await fn();
  pass += 1;
  console.log("  ok   " + name);
};
const turn = [{ role: "user", content: "The budget is 12,000." }];
const routedCalls = () => seen.filter((s) => s.model === ROUTED).length;

console.log("A. Fault injection: ten runs of each fault");
/**
 * Ten runs of one fault, each one asking the routed model and expecting the next
 * model's answer. `attemptsOnRouted` is the most tries the routed model ever got.
 */
const fallback = async (fault: Mode, runs = 10) => {
  let good = 0;
  let attempts = 0;
  for (let i = 0; i < runs; i += 1) {
    mode = fault;
    seen.length = 0;
    const r = await L.chatCompletionFull(turn, { timeoutMs: 120 });
    if (r.content === GOOD && r.model === BACKUP) good += 1;
    attempts = Math.max(attempts, routedCalls());
  }
  return { good, attempts };
};
await ok("a 503 gets one retry, then the next model answers (10/10)", async () => {
  const r = await fallback("503");
  assert.equal(r.good, 10, "good answers");
  assert.equal(r.attempts, 2, "one retry on the same model, not three");
});
await ok("a per-call timeout gets one retry, then the next model answers (10/10)", async () => {
  const r = await fallback("hang");
  assert.equal(r.good, 10);
  assert.equal(r.attempts, 2);
});
await ok("a connection reset gets one retry, then the next model answers (10/10)", async () => {
  const r = await fallback("reset");
  assert.equal(r.good, 10);
  assert.equal(r.attempts, 2);
});
console.log("B. The budget, the clock, and the words the person sees");
await ok("the defaults are the ones the card names", () => {
  assert.equal(L.LLM_TIMEOUT_MS, 45_000);
  assert.equal(L.LLM_FIRST_TOKEN_MS, 10_000);
  assert.equal(L.RETRY_MAX_ATTEMPTS, 3);
  assert.equal(L.RETRY_BUDGET_MS, 20_000);
});
await ok("3 attempts or 20 s ends the budget, whichever comes first", () => {
  assert.equal(L.retryBudgetAllows(0, 0), true);
  assert.equal(L.retryBudgetAllows(2, 19_999), true);
  assert.equal(L.retryBudgetAllows(3, 0), false);
  assert.equal(L.retryBudgetAllows(1, 20_000), false);
});
await ok("noteRetry counts an attempt and stops at the third", () => {
  const r = { attempts: 0, firstAt: 0 };
  assert.equal(L.noteRetry(r), true);
  assert.equal(L.noteRetry(r), true);
  assert.equal(L.noteRetry(r), false);
  assert.equal(r.attempts, 3);
  assert.ok(r.firstAt > 0);
});
const RAW = /LLM request failed|upstream unavailable|Invalid API key|ECONNRESET|fetch failed|Bearer|https?:\/\/|\b(?:40[0-9]|429|50[0-9])\b/i;
await ok("every failure sentence says what happened, offers the retry, and carries no provider text", () => {
  const cases = [
    new L.LlmTransportError("timeout", "LLM call timed out after 45s"),
    new L.LlmTransportError("rate_limit", "LLM request failed (429): slow down"),
    new L.LlmTransportError("server", "LLM request failed (503): upstream unavailable"),
    new L.LlmTransportError("network", "fetch failed ECONNRESET"),
    new L.LlmTransportError("server", "LLM request failed (503)", { retrySuppressed: true }),
    new L.TurnAbortedError(),
    new Error("LLM request failed (500): Invalid API key provided."),
  ];
  for (const err of cases) {
    const said = L.personFacingLlmError(err);
    assert.doesNotMatch(said, RAW, said);
    assert.match(said, /try again|trying again|send it again/i, said);
  }
});
console.log("C. What is never retried");
await ok("a 4xx auth refusal fails fast, with no ladder move", async () => {
  mode = "401";
  seen.length = 0;
  let err: any = null;
  try { await L.chatCompletionFull(turn, { timeoutMs: 500 }); } catch (e) { err = e; }
  assert.ok(err, "it threw");
  assert.equal(seen.length, 1, "one request: no retry, no second model");
  assert.equal(L.transportKind(err), null, "a 4xx is not a transport failure");
  assert.match(String(err.message), /LLM request failed \(401\)/);
  assert.equal(
    L.personFacingLlmError(err),
    L.personFacingLlmError(new Error("unrelated")),
    "the person sees a plain sentence, not the provider's words",
  );
});
await ok("after a side effect, a 503 fails at once — and the sentence says why", async () => {
  mode = "503";
  seen.length = 0;
  let err: any = null;
  try { await L.chatCompletionFull(turn, { retry: false }); } catch (e) { err = e; }
  assert.ok(err instanceof L.LlmTransportError, "a transport error");
  assert.equal(err.retrySuppressed, true);
  assert.equal(seen.length, 1, "exactly one request");
  assert.match(L.personFacingLlmError(err), /twice/i);
});
await ok("when every attempt fails, the budget stops at three requests", async () => {
  mode = "down503";
  seen.length = 0;
  let err: any = null;
  try { await L.chatCompletionFull(turn); } catch (e) { err = e; }
  assert.equal(seen.length, 3, "3 attempts, then it stops");
  assert.ok(err instanceof L.LlmTransportError, "a transport error");
  assert.equal(L.transportKind(err), "server");
});
console.log("D. The person leaves");
await ok("an abort mid-call stops at once and sends nothing further", async () => {
  mode = "hang";
  seen.length = 0;
  const ctl = new AbortController();
  const started = Date.now();
  const call = L.chatCompletionFull(turn, { signal: ctl.signal, timeoutMs: 20_000 });
  setTimeout(() => ctl.abort(), 120);
  let err: any = null;
  try { await call; } catch (e) { err = e; }
  const stoppedIn = Date.now() - started;
  assert.ok(err instanceof L.TurnAbortedError, "a TurnAbortedError, not a provider error");
  assert.equal(err.code, "aborted");
  assert.ok(stoppedIn < 2000, "stopped within 2 s (" + stoppedIn + "ms)");
  const atStop = seen.length;
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(seen.length, atStop, "no upstream request after the abort");
  assert.equal(L.isTurnAborted(err), true);
});
await ok("the aborted record is one structured line the turn trace can pick up", () => {
  const prefix = "[buzzy/turn-trace] ";
  const line = L.turnTraceLine("aborted", { phase: "llm" });
  assert.ok(line.startsWith(prefix));
  const body = JSON.parse(line.slice(prefix.length));
  assert.equal(body.event, "aborted");
  assert.equal(body.phase, "llm");
  assert.equal(typeof body.at, "string");
});
await ok("an abort mid-stream stops the read and keeps what was already said", async () => {
  mode = "midstream";
  seen.length = 0;
  const ctl = new AbortController();
  let text = "";
  const call = L.chatCompletionStream(turn, { signal: ctl.signal }, (d) => { text += d; });
  setTimeout(() => ctl.abort(), 120);
  let err: any = null;
  try { await call; } catch (e) { err = e; }
  assert.ok(err instanceof L.TurnAbortedError, "a TurnAbortedError");
  assert.equal(text, "half", "the words already on screen stay, and are not said twice");
  const atStop = seen.length;
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(seen.length, atStop, "no upstream request after the abort");
});
await ok("a stream that never says a word times out, and the next model answers", async () => {
  mode = "hang";
  seen.length = 0;
  let text = "";
  const r = await L.chatCompletionStream(turn, { firstTokenMs: 120 }, (d) => { text += d; });
  assert.equal(r.content, GOOD);
  assert.equal(r.model, BACKUP);
  assert.equal(text, "good answer");
});
await ok("a streamed 503 is retried on the next model, and said once", async () => {
  mode = "503";
  seen.length = 0;
  let text = "";
  const r = await L.chatCompletionStream(turn, undefined, (d) => { text += d; });
  assert.equal(r.content, GOOD);
  assert.equal(text, "good answer", "never said twice");
});
console.log("E. The turn's own wiring");
const loopSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
const routeSrc = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8");
await ok("the loop hands the turn's signal to every model call it makes", () => {
  const carried = (loopSrc.match(/signal, retry: !sideEffectRan \}/g) ?? []).length;
  assert.ok(carried >= 3, "the follow-up, echo and go retries carry it (" + carried + ")");
  assert.ok(loopSrc.includes("toolChoice, maxTokens: turnTools ? 4096 : undefined, signal }"));
  assert.ok(loopSrc.includes("{ model: routedModel, maxTokens: undefined, signal }"));
});
await ok("the loop stops before a tool starts, and stops retrying once a tool acted", () => {
  const guards = (loopSrc.match(/if \(signal\?\.aborted\) throw new TurnAbortedError\(\);/g) ?? []).length;
  assert.ok(guards >= 3, "before the first tool, before each tool, after one runs (" + guards + ")");
  assert.ok(loopSrc.includes('if (run.ok && effects && effects !== "read-only") sideEffectRan = true;'));
});
await ok("an aborted turn is recorded, and returns before the cost row and any card", () => {
  const aborted = loopSrc.indexOf('code: "aborted"');
  assert.ok(aborted > 0, "the turn answers aborted");
  assert.ok(loopSrc.includes('turnTraceLine("aborted"'), "and leaves the record for the trace");
  assert.ok(aborted < loopSrc.indexOf("const pricedEntries"), "no paid turn");
  assert.ok(aborted < loopSrc.indexOf("INSERT INTO buzzy_jobs"), "no board card");
});
await ok("the route builds the request's signal and gives it to the turn", () => {
  assert.ok(routeSrc.includes("const signal = requestSignal(event);"));
  assert.match(routeSrc, /expert,\n\s+\/\/[^\n]*\n\s+signal,\n/);
});

server.close();
console.log("");
console.log("ALL " + pass + " FALLBACK/ABORT CHECKS PASSED");
process.exit(0);
