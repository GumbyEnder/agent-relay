/** BZ015: cancelling a turn closes its provider request, without retries or a saved reply.
 * Hermetic: only a local HTTP provider, with no real credentials or paid calls.
 * Picked up by run-sweep-tests.mjs in test:ci.
 */
import assert from "node:assert/strict";
import http from "node:http";
import { setTimeout as delay } from "node:timers/promises";

async function main() {
  let started: () => void = () => {};
  let disconnected: () => void = () => {};
  let calls = 0;
  const provider = http.createServer(async (req, res) => {
    let raw = "";
    for await (const part of req) raw += part;
    const body = JSON.parse(raw);
    calls++;
    res.on("close", () => { if (!res.writableEnded) disconnected(); });
    started();
    if (body.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n');
      await delay(300);
      if (!res.destroyed) res.end('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
    } else {
      await delay(300);
      if (!res.destroyed) res.end(JSON.stringify({ choices: [{ message: { content: "finished" }, finish_reason: "stop" }] }));
    }
  });
  const port = 40000 + Math.floor(Math.random() * 20000);
  await new Promise<void>((resolve, reject) => { provider.once("error", reject); provider.listen(port, "127.0.0.1", resolve); });
  process.env.BZ_CHAT_BASE_URL = `http://127.0.0.1:${port}/v1`;
  process.env.BZ_CHAT_KEY = "local-test";
  process.env.BZ_CHAT_MODEL = "stand-in";
  const { chatCompletion, chatCompletionFull, chatCompletionStream, withLlmOverride, isTurnAborted } = await import("../src/lib/buzzy/llm");
  // A cancelled call rejects with TurnAbortedError (llm.ts) or the signal's own AbortError.
  const cancelledTurn = (err: unknown) => { assert.ok(isTurnAborted(err), `not a cancellation: ${err}`); return true; };
  const { withTurnSignal } = await import("../src/lib/buzzy/turnCancellation");
  const { voiceCompletion } = await import("../src/lib/buzzy/voice");
  const messages = [{ role: "user", content: "hi" }];
  try {
    for (const stream of [false, true]) {
      const controller = new AbortController();
      const received = new Promise<void>((resolve) => { started = resolve; });
      const closed = new Promise<void>((resolve) => { disconnected = resolve; });
      const count = calls;
      // signal is intentionally passed on both lanes (the buffered lane originally ignored it).
      const opts = { signal: controller.signal };
      const result = stream
        ? chatCompletionStream(messages, opts, () => {})
        : chatCompletionFull(messages, opts);
      const rejected = assert.rejects(result, cancelledTurn);
      await received;
      controller.abort();
      await rejected;
      await Promise.race([closed, delay(1500).then(() => { throw new Error("provider connection stayed open"); })]);
      assert.equal(calls, count + 1, "a cancelled request must not be retried");
      console.log(`ok: ${stream ? "streaming" : "buffered"} cancellation closes the provider connection`);
    }

    for (const voice of [false, true]) {
      const controller = new AbortController();
      const closed = new Promise<void>((resolve) => { disconnected = resolve; });
      let deltas = 0;
      const onText = () => { deltas++; controller.abort(); };
      const result = withTurnSignal(controller.signal, () => voice
        ? voiceCompletion(messages, {}, { onText })
        : chatCompletionStream(messages, {}, onText));
      await assert.rejects(result, cancelledTurn);
      await Promise.race([closed, delay(1500).then(() => { throw new Error("partial stream stayed open"); })]);
      assert.equal(deltas, 1);
      console.log(`ok: mid-reply ${voice ? "voice" : "text"} disconnect closes the provider and rejects the partial answer`);
    }

    // Live voice: talking over a reply ends it quietly with what was said; the same reply is
    // still cancelled when the request itself went, even though both signals fire then.
    for (const left of [false, true]) {
      const turn = new AbortController(), over = new AbortController();
      const closed = new Promise<void>((resolve) => { disconnected = resolve; });
      const onText = () => { over.abort(); if (left) turn.abort(); };
      const result = voiceCompletion(messages, { signal: turn.signal }, { signal: over.signal, keepPartial: true, onText });
      if (left) await assert.rejects(result, cancelledTurn);
      else assert.equal((await result).text, "partial");
      await Promise.race([closed, delay(1500).then(() => { throw new Error("talked-over stream stayed open"); })]);
      console.log(`ok: a Live reply ${left ? "whose request was dropped is cancelled" : "talked over keeps what was said, and closes the provider"}`);
    }
    {
      const over = new AbortController();
      over.abort();
      const count = calls;
      const quiet = await voiceCompletion(messages, {}, { signal: over.signal, keepPartial: true });
      assert.equal(quiet.text, "");
      assert.equal(calls, count, "talked over before it began: nothing is asked");
      console.log("ok: a Live reply talked over before its first word is an empty one, not a failure");
    }

    const aborted = new AbortController();
    aborted.abort();
    const count = calls;
    await assert.rejects(chatCompletionFull(messages, { signal: aborted.signal }), cancelledTurn);
    await assert.rejects(chatCompletionStream(messages, { signal: aborted.signal }, () => {}), cancelledTurn);
    await assert.rejects(voiceCompletion(messages, { signal: aborted.signal }), cancelledTurn);
    assert.equal(calls, count, "pre-cancelled calls never contact the provider");
    console.log("ok: a pre-cancelled turn starts no provider request");

    const controller = new AbortController();
    const received = new Promise<void>((resolve) => { started = resolve; });
    const cancelled = withTurnSignal(controller.signal, () => withLlmOverride({
      baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "own-local-key", model: "own-model",
    }, () => chatCompletion(messages)));
    const rejected = assert.rejects(cancelled, cancelledTurn);
    await received;
    const unaffected = chatCompletion(messages);
    controller.abort();
    await rejected;
    assert.equal(await unaffected, "finished");
    console.log("ok: nested calls with a person's own key inherit cancellation; concurrent turns stay independent");

    const originalFetch = globalThis.fetch;
    try {
      for (const refusal of [false, true]) {
        const stop = new AbortController();
        let attempts = 0;
        globalThis.fetch = (async () => {
          attempts++;
          stop.abort();
          return new Response(refusal ? "System message must be at the beginning." : JSON.stringify({ choices: [{ message: { content: "" } }] }), { status: refusal ? 400 : 200 });
        }) as typeof fetch;
        await assert.rejects(chatCompletionFull([
          ...messages, { role: "system", content: "late note" },
        ], { signal: stop.signal }), cancelledTurn);
        assert.equal(attempts, 1, "cancellation must not advance a retry or compatibility fallback");
      }
      console.log("ok: cancellation prevents empty-answer retries and late-system resends");

      let cancelledBody = false;
      const body = new ReadableStream<Uint8Array>({
        start(c) { c.enqueue(new TextEncoder().encode('data: {"error":"provider failed"}\n\n')); },
        cancel() { cancelledBody = true; },
      });
      globalThis.fetch = (async () => new Response(body)) as typeof fetch;
      await assert.rejects(chatCompletionStream(messages, {}, () => {}), /provider error/);
      assert.equal(cancelledBody, true);
      assert.equal(body.locked, false);
      console.log("ok: an interrupted reader cancels and releases its upstream body");
    } finally { globalThis.fetch = originalFetch; }
  } finally {
    provider.closeAllConnections();
    await new Promise<void>((resolve) => provider.close(() => resolve()));
  }
}
main().catch((err) => { console.error(err); process.exitCode = 1; });
