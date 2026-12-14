// node --test scripts/test-voice-readout.mjs (Node 22.13+). No DB, credentials,
// model, real audio or network. Use the actual settled-response and SSE blocks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes as strip } from "node:module";

const source = (name) => readFileSync(new URL("../src/lib/buzzy/" + name, import.meta.url), "utf8");
const server = source("server.ts");
const chat = source("chat.nitro.ts");
const transport = source("voice.ts");
const { readAloud, readoutParts } = await import("data:text/javascript;base64," +
  Buffer.from(strip(source("voiceReadout.ts"))).toString("base64"));

function between(s, left, right) {
  const from = s.indexOf(left), to = s.indexOf(right, from);
  assert.ok(from >= 0 && to > from, "missing fixture " + left);
  return s.slice(from, to);
}
const main = between(server, "  // ── Same voice, always", "  if (leaksJargon(sanitizedReply))");
const pricing = between(server, "async function priceReadout", "// ── Helper: extract slot");
const stream = between(chat, "    if (voice) {\n      const encoder", "    // ── Typed lane, streamed");
const voiceFn = transport.slice(transport.indexOf("export async function voiceCompletion(")).replace(/^export /, "");
const long = "The transfer at Amsterdam takes twenty minutes. Do not leave the station. ".repeat(22) +
  "\n\nShould I include the last train to Utrecht?";
const usage = { promptTokens: 2, completionTokens: 3, totalTokens: 5 };
const frame = (n) => Buffer.from([n, 0]).toString("base64"); // synthetic two-byte marker, not speech

function fixture(reply = long, change = () => ({})) {
  const requested = [], frames = [], text = [], events = [];
  const abort = new AbortController();
  let pending = false;
  const speech = {
    signal: abort.signal,
    onAudio(b64) { frames.push(b64); events.push("audio"); },
    onText(t) { text.push(t); events.push("text"); },
  };
  async function complete(messages, opts, sink) {
    assert.equal(pending, false, "concurrent provider calls");
    pending = true;
    const part = messages[1].content;
    const n = requested.push(part);
    assert.deepEqual(messages.map(m => m.role), ["system", "assistant", "user"]);
    assert.ok(!JSON.stringify(messages).includes("PRIVATE_FIXTURE"));
    assert.equal(opts.voice, "test-voice");
    assert.equal(opts.signal.aborted, false);
    assert.equal(sink.onText, undefined, "generated transcript must not enter the reply");
    await Promise.resolve();
    const { emit = frame(n), fail = false, ...overrides } = change(n, part, abort);
    if (emit) sink.onAudio(emit, "pcm16");
    pending = false;
    if (fail) throw new Error("synthetic provider error");
    return {
      model: "model-" + n, usage, audioBytes: 2, finishReason: "stop",
      transcript: part, text: "PRIVATE_FIXTURE raw transcript", ...overrides,
    };
  }
  const read = () => readAloud(speech, reply, complete, "test-voice");
  const turn = (deliversThisTurn, spokeThisTurn = false, surface = "voice") =>
    new Function("readAloud", "voiceCompletion", "req", "cleanReply", "deliversThisTurn", "spokeThisTurn", "surface",
      "return (async () => { const voiceAvailable = () => true; const turnMainLedger = []; " +
      "const renderedDocText = 'PRIVATE_FIXTURE:doc', previousDraft = 'PRIVATE_FIXTURE:draft', slots = {id:'PRIVATE_FIXTURE'}; " +
      "let turnUnreportedCalls = 0, voiceIncomplete = false; " + strip(main) +
      "return {voiceIncomplete, turnMainLedger, turnUnreportedCalls, reply: cleanReply}; })()")(
        readAloud, complete, { speech, voiceName: "test-voice" }, reply, deliversThisTurn, spokeThisTurn, surface);
  return { read, turn, requested, frames, text, events, abort, speech, complete };
}

test("sentence, paragraph and unbroken Unicode boundaries are bounded and lossless", () => {
  for (const answer of [long, "x".repeat(279) + "🧡".repeat(451), "你好。".repeat(1000),
    "start" + " ".repeat(1200) + "end", "A.\r\n".repeat(141)]) {
    const parts = [...readoutParts(answer)];
    assert.equal(parts.join(""), answer);
    assert.ok(parts.every(p => p.length > 0 && p.length <= 280 && p.isWellFormed()));
  }
});

for (const deliverable of [false, true]) {
  test((deliverable ? "approval" : "ordinary") + " answer is shown once before audio and read through its last question", async () => {
    const f = fixture();
    const result = await f.turn(deliverable);
    assert.equal(result.reply, long);
    assert.equal(result.voiceIncomplete, false);
    assert.deepEqual(f.text, [long]);
    assert.equal(f.events[0], "text");
    assert.ok(f.requested.length > 3);
    assert.equal(f.requested.join(""), long);
    assert.ok(f.requested.at(-1).endsWith("last train to Utrecht?"));
    assert.deepEqual(f.frames, f.requested.map((_, i) => frame(i + 1)));
    assert.deepEqual(result.turnMainLedger, f.requested.map((_, i) => ({ model: "model-" + (i + 1), usage })));
    assert.equal(result.turnUnreportedCalls, 0);
  });
}

test("already-streamed audio and typed turns never enter the reader; quick paths share it", async () => {
  const f = fixture();
  await f.turn(false, true);
  await f.turn(false, false, "text");
  assert.deepEqual(f.events, []);
  assert.deepEqual(f.requested, []);
  assert.equal((server.match(/await readAloud\(req\.speech, replyText, voiceCompletion, req\.voiceName\)/g) || []).length, 2);
  assert.equal((server.match(/reply: replyText,\s+\.\.\.\(read && !read\.spoken/g) || []).length, 2);
  assert.match(server, /reply: cleanReply,\s+\.\.\.\(voiceIncomplete/);
});

test("cloud sync and one-mode quick replies read their own text before the row is priced", async () => {
  const blocks = [...server.matchAll(/    req\.onText\?\.\(replyText\);[\s\S]*?const spoke = read\?\.spoken \?\? false;/g)];
  assert.equal(blocks.length, 2);
  for (const [block] of blocks) {
    const f = fixture();
    const run = new Function("readAloud", "voiceCompletion", "req", "replyText",
      "const voiceAvailable=()=>true, surface='voice', costOf=async () => 1;" +
      strip(pricing) + "return (async()=>{" + strip(block) + "return {readUsage, readCost, spoke}; })()");
    const r = await run(readAloud, f.complete, { speech: f.speech, voiceName: "test-voice" }, long);
    assert.equal(r.spoke, true);
    assert.equal(f.requested.join(""), long);
    assert.deepEqual(f.text, [long]);
    assert.equal(f.events[0], "text");
    assert.equal(r.readCost, f.requested.length);
    assert.equal(r.readUsage.totalTokens, 5 * f.requested.length);
  }
});

test("null and mixed usage are not free; quick paths price each actual model", async () => {
  const priced = [];
  const cost = new Function("costOf", strip(pricing) + "\nreturn priceReadout;")(
    async (model, p, c) => { priced.push(model); return p + c; });
  const f = fixture();
  const reported = await f.read();
  assert.equal(await cost(reported), 5 * f.requested.length);
  assert.deepEqual(priced, f.requested.map((_, i) => "model-" + (i + 1)));
  assert.equal(reported.usage.totalTokens, 5 * f.requested.length);
  const mixed = fixture(long, n => n % 2 ? { usage: null } : {});
  const r = await mixed.read();
  assert.equal(r.unreportedCalls, Math.ceil(mixed.requested.length / 2));
  assert.equal(r.usage.totalTokens, 5 * Math.floor(mixed.requested.length / 2));
  assert.equal(await cost(r), null);
  const allSilent = await fixture(long, () => ({ usage: null })).read();
  assert.equal(allSilent.usage, null);
  assert.equal(await cost(allSilent), null);
});

test("a partial or empty return never claims success, discards text or retries audio", async () => {
  for (const fault of [
    { finishReason: "length" }, { finishReason: null }, { emit: "", audioBytes: 0 },
    { emit: "AA==", audioBytes: 1 }, { emit: "" }, { audioBytes: 0 }, { fail: true },
  ]) {
    const f = fixture(long, n => n === 2 ? fault : {});
    const r = await f.turn(true);
    assert.equal(r.voiceIncomplete, true);
    assert.equal(r.reply, long);
    assert.deepEqual(f.text, [long]);
    assert.equal(f.requested.length, 2);
    assert.equal(f.frames.filter(x => x === frame(1)).length, 1);
    assert.equal(r.turnUnreportedCalls, fault.fail ? 1 : 0);
    assert.equal(r.turnMainLedger.length + r.turnUnreportedCalls, 2);
  }
});

test("a mismatched audio transcript is flagged, never substituted for the rest", async () => {
  const absent = await fixture("Explain the exception.", () => ({ transcript: "", text: "" })).read();
  assert.equal(absent.spoken, false);
  const f = fixture(long, n => n === 2 ? { transcript: "Short summary." } : {});
  const r = await f.turn(false);
  assert.equal(r.voiceIncomplete, true);
  assert.equal(f.requested.join(""), long);
  assert.deepEqual(f.text, [long]);
});

test("cancellation stops further chunks, and the paid-call guard reports incompleteness", async () => {
  const f = fixture(long, (n, _, controller) => { if (n === 2) controller.abort(); return {}; });
  const canceled = await f.turn(false);
  assert.equal(canceled.voiceIncomplete, false);
  assert.equal(f.requested.length, 2);
  assert.deepEqual(f.frames, [frame(1)]);
  assert.equal(canceled.reply, long);
  const bounded = fixture("x".repeat(280 * 64 + 1));
  const r = await bounded.turn(false);
  assert.equal(bounded.requested.length, 64);
  assert.equal(r.voiceIncomplete, true);
  assert.equal(r.reply.length, 280 * 64 + 1);
  assert.equal((await fixture(" \n ").read()).spoken, false);
});

test("real provider parser handles CRLF, split Unicode and an unterminated last finish frame", async () => {
  const phrase = "één 🧡";
  const payload = [
    { delta: { audio: { data: frame(7), transcript: phrase } } },
    { delta: { content: "not the audio transcript" } },
    { finish_reason: "stop" },
  ].map(choice => "data: " + JSON.stringify({ choices: [choice] })).join("\r\n\r\n");
  const fakeFetch = async () => new Response(new ReadableStream({ start(controller) {
    for (const byte of new TextEncoder().encode(payload)) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } }));
  const complete = new Function("fetch", "sendLateSystemSafely",
    "const BASE_URL='https://example.invalid', API_KEY='fake', VOICE_MODEL='fake', VOICE_FORMAT='pcm16', VOICE_NAME='fake';" +
    strip(voiceFn) + "\nreturn voiceCompletion;")(fakeFetch, (_, messages, send) => send(messages));
  const frames = [];
  const r = await readAloud({ onAudio: x => frames.push(x), onText: () => assert.fail("duplicate text") }, phrase, complete);
  assert.equal(r.spoken, true);
  assert.equal(r.unreportedCalls, 1);
  assert.deepEqual(frames, [frame(7)]);
});

test("SSE metrics distinguish full, missing and partial audio without logging text", async () => {
  for (const [audio, incomplete, expected] of [[true, false, true], [false, false, false], [true, true, false]]) {
    const metrics = [];
    const run = new Function("runTurn", "recordVoiceMetrics",
      "const voice=true, sql=null, userId=1, jobId=2, sessionId=3;" +
      strip("function voiceRoute() {" + stream + "}") + "\nreturn voiceRoute();");
    const response = run(async ({ speech }) => {
      if (audio) speech.onAudio(frame(1), "pcm16");
      return { reply: long, timings: {}, voiceIncomplete: incomplete };
    }, (_, m) => { metrics.push(m); });
    const body = await response.text();
    assert.ok(body.includes("event: done"));
    assert.equal(metrics[0].spoken, expected);
    assert.equal(metrics[0].replyChars, long.length);
    assert.ok(!JSON.stringify(metrics).includes("Utrecht"));
  }
});
