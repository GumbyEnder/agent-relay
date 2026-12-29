// node --test scripts/test-desktop-voice-readout.mjs (Node 22.13+)
// Actual local turn, transport, route and Talk routines. No credentials, DB,
// device audio, model, network, tool execution or draft actions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes as strip } from "node:module";
import { runInNewContext } from "node:vm";

const source = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const server = source("src/lib/buzzy/server.ts");
const chat = source("src/lib/buzzy/chat.nitro.ts");
const transport = source("src/lib/buzzy/voice.ts");
const talk = source("public/buzzy/talk.html");
const { readAloud, readoutParts } = await import("data:text/javascript;base64," +
  Buffer.from(strip(source("src/lib/buzzy/voiceReadout.ts"))).toString("base64"));

function between(text, left, right) {
  const start = text.indexOf(left), end = text.indexOf(right, start);
  assert.ok(start >= 0 && end > start, left);
  return text.slice(start, end);
}
const finalRead = between(server, "  // Read only the final answer:", "  return response;");
const imageGuard = between(server, "  if (renderedImage) {\n    response.image", "  if (renderedAudio) {");
const stripSlots = between(server, "function stripSlotMarkers(", "// ── Discovery extraction");
const route = between(chat, "    if (voice) {\n      const encoder", "    // ── Typed lane, streamed");
const long = "The transfer at Amsterdam takes twenty minutes. Do not leave the station. ".repeat(22) +
  "\n\nShould I include the last train to Utrecht?";
const marker = n => Buffer.from([n, 0]).toString("base64"); // test token only

function fixture({ answer = long, draft = false, image, surface = "voice", change = () => ({}) } = {}) {
  const requested = [], metrics = [], text = [], frames = [], order = [], sent = [];
  const controller = new AbortController();
  let pending = false;
  async function complete(messages, opts, sink) {
    assert.equal(pending, false);
    pending = true;
    assert.equal(sink.onText, undefined);
    assert.equal(opts.voice, "test-voice");
    assert.equal(opts.signal.aborted, false);
    const part = messages[1].content, n = requested.push(part);
    sent.push(JSON.stringify(messages));
    await Promise.resolve();
    const { emit = marker(n), fail, ...patch } = change(n, controller);
    if (emit) sink.onAudio(emit, "pcm16");
    pending = false;
    if (fail) throw new Error("synthetic failure");
    return { audioBytes: 2, transcript: part, text: "PRIVATE_FIXTURE:raw", finishReason: "stop", ...patch };
  }
  const run = new Function("readAloud", "voiceCompletion", "req", "surface", "answer", "draft", "renderedImage",
    strip(stripSlots) +
    "return (async()=>{ const voiceAvailable=()=>true, turnStart=Date.now(), artRefusal=null; " +
    "const renderedDocText='PRIVATE_FIXTURE:doc', previousDraft='PRIVATE_FIXTURE:old', slots={id:'PRIVATE_FIXTURE:slot'}; " +
    "const cleanReply = stripSlotMarkers(answer + ' [owner: PRIVATE_FIXTURE]'); " +
    "const response = {ok:true,reply:cleanReply,draft,previousDraft,slots,timings:{},document:{title:renderedDocText}}; " +
    strip(imageGuard + finalRead) + "return response; })()");
  const settle = speech => run(readAloud, complete, { speech, voiceName: "test-voice" }, surface, answer, draft, image);
  const turn = () => settle({
    signal: controller.signal,
    onText(t) { text.push(t); order.push("text"); },
    onAudio(b64) { frames.push(b64); order.push("audio"); },
  });
  const respond = new Function("runTurn", "recordVoiceMetrics",
    "const voice=true, sql=null, userId=1, jobId=2, sessionId=3, mode='chat';" +
    strip("function handle() {" + route + "}") + "\nreturn handle();");
  const response = () => respond(({ speech }) => settle(speech), (_, row) => metrics.push(row));
  return { turn, response, requested, frames, text, order, sent, metrics };
}

test("split at useful boundaries, preserving punctuation, newlines and surrogate pairs", () => {
  for (const line of [long, "a".repeat(279) + "🧡".repeat(420), "你好。".repeat(900), "A.\r\n".repeat(250)]) {
    const parts = [...readoutParts(line)];
    assert.ok(parts.every(p => p.length && p.length <= 280 && p.isWellFormed()));
    assert.equal(parts.join(""), line);
  }
});

for (const draft of [false, true]) {
  test((draft ? "draft" : "ordinary") + " answer is shown once then read through its final question", async () => {
    const f = fixture({ draft });
    const r = await f.turn();
    assert.equal(r.voiceIncomplete, undefined);
    assert.equal(r.reply, long);
    assert.equal(r.draft, draft);
    assert.deepEqual(f.text, [long]);
    assert.equal(f.order[0], "text");
    assert.ok(f.requested.length > 3);
    assert.equal(f.requested.join(""), long);
    assert.ok(f.requested.at(-1).endsWith("last train to Utrecht?"));
    assert.deepEqual(f.frames, f.requested.map((_, i) => marker(i + 1)));
    assert.doesNotMatch(f.sent.join(""), /PRIVATE_FIXTURE|Saved it/);
    assert.match(server, /approved: false/);
  });
}

test("read the final media correction, not a superseded denial; no typed audio", async () => {
  const f = fixture({ answer: "I can't draw pictures.", image: { bytes: 2048, url: "PRIVATE_FIXTURE:link" } });
  const r = await f.turn();
  assert.match(r.reply, /picture is attached/);
  assert.equal(f.requested.join(""), r.reply);
  assert.doesNotMatch(f.sent.join(""), /PRIVATE_FIXTURE/);
  assert.ok(server.lastIndexOf("response.reply =") < server.indexOf(finalRead));
  const typed = fixture({ surface: "text" });
  assert.equal((await typed.turn()).reply, long);
  assert.deepEqual(typed.order, []);
  assert.deepEqual(typed.requested, []);
});

test("silence, tiny frames, early finish and failure preserve the reply without replaying the prefix", async () => {
  for (const fault of [{ emit: "", audioBytes: 0 }, { emit: "AA==", audioBytes: 1 },
    { finishReason: "length" }, { finishReason: null }, { audioBytes: 0 }, { fail: true }]) {
    const f = fixture({ change: n => n === 2 ? fault : {} });
    const r = await f.turn();
    assert.equal(r.voiceIncomplete, true);
    assert.equal(r.reply, long);
    assert.deepEqual(f.text, [long]);
    assert.equal(f.requested.length, 2);
    assert.equal(f.frames.filter(x => x === marker(1)).length, 1);
  }
  const shortened = fixture({ change: n => n === 2 ? { transcript: "Only a summary." } : {} });
  assert.equal((await shortened.turn()).voiceIncomplete, true);
  assert.equal(shortened.requested.join(""), long);
});

test("disconnect suppresses later frames, and the paid-call ceiling cannot silently truncate", async () => {
  const f = fixture({ change(n, c) { if (n === 2) c.abort(); return {}; } });
  assert.equal((await f.turn()).voiceIncomplete, undefined);
  assert.equal(f.requested.length, 2);
  assert.deepEqual(f.frames, [marker(1)]);
  const limit = fixture({ answer: "x".repeat(280 * 64 + 1) });
  const r = await limit.turn();
  assert.equal(limit.requested.length, 64);
  assert.equal(r.voiceIncomplete, true);
  assert.equal(r.reply.length, 280 * 64 + 1);
});

test("the local provider parser handles CRLF, split Unicode and an unterminated last finish frame", async () => {
  const phrase = "één 🧡";
  const payload = [
    { delta: { audio: { data: marker(3), transcript: phrase } } },
    { delta: { content: "not the audio transcript" } }, { finish_reason: "stop" },
  ].map(choice => "data: " + JSON.stringify({ choices: [choice] })).join("\r\n\r\n");
  const fakeFetch = async () => new Response(new ReadableStream({ start(controller) {
    for (const byte of new TextEncoder().encode(payload)) controller.enqueue(Uint8Array.of(byte));
    controller.close();
  } }));
  const fn = transport.slice(transport.indexOf("export async function voiceCompletion(")).replace(/^export /, "");
  const complete = new Function("fetch",
    "const BASE_URL='https://example.invalid', API_KEY='fake', VOICE_MODEL='fake', VOICE_FORMAT='pcm16', VOICE_NAME='fake';" +
    strip(fn) + "\nreturn voiceCompletion;")(fakeFetch);
  const frames = [];
  assert.equal(await readAloud({ onAudio: x => frames.push(x) }, phrase, complete), true);
  assert.deepEqual(frames, [marker(3)]);
});

const uiCode = [
  between(talk, "    function streamVoiceTurn(", "    // Typed turns stream"),
  between(talk, "    function stopSpeaking()", "    /**"),
  between(talk, "    async function sendChatMessage()", "    function checkAuthAndEnableInput()"),
].join("\n");

function ui(serverResponse, onFrame = () => {}) {
  const nodes = {}, played = [], seen = [], reviews = [], timers = new Map();
  let now = 0, seq = 0, signal, requests = 0;
  function el() {
    return { value: "", textContent: "", classList: { add() {}, remove() {} }, focus() {},
      appendChild() {}, insertBefore(child) { child.parentNode = this; },
      removeChild(child) { seen.push(child.textContent); child.parentNode = null; } };
  }
  const node = id => nodes[id] ??= el();
  const voice = { playbackEpoch: 0, mic: false, replies: true, active: 0 };
  const state = { messages: [], slots: {} };
  const ctx = {
    voice, chatState: state, document: { createElement: el, getElementById: node },
    ReadableStream, TextDecoder, AbortController, DOMException, AbortSignal, avatars: [],
    performance: { now: () => now }, crypto: { randomUUID: () => "offline" },
    setTimeout(fn, delay) { timers.set(++seq, { fn, at: now + delay }); return seq; },
    clearTimeout(id) { timers.delete(id); },
    fetch: async (_, opts) => {
      requests++;
      assert.equal(JSON.parse(opts.body).voice, true);
      signal = opts.signal;
      const incoming = serverResponse().body.getReader();
      return { ok: true, body: { getReader: () => ({ read: async () => {
        const part = await incoming.read();
        if (!part.done) onFrame(ctx, new TextDecoder().decode(part.value));
        if (signal.aborted) throw signal.reason;
        return part;
      } }) } };
    },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...timers]) if (now >= t.at) { timers.delete(id); t.fn(); }
    },
    playPcm(b64) { played.push(b64); return true; },
    getAuthHeaders: () => ({}), CHAT_BASE: "/local-fixture", activeCompanyId: () => "fixture",
    localWorkQuery: () => null, localDocumentRequest: () => null, readThisBody: () => null,
    selectedModel: () => "fixture", ensureChatSession: async () => {}, setChatMascot() {}, paintVoice() {},
    renderChatMessages() {}, renderSlotChecklist() {}, paintContext() {}, logVoiceMetrics() {},
    openDraftReview(value) { reviews.push(value); }, setDraftWarning() {},
    maybeSpeak() { throw new Error("unexpected fallback"); },
  };
  runInNewContext(uiCode, ctx);
  return { ctx, state, node, played, seen, reviews, timers,
    wasAborted: () => signal.aborted, requests: () => requests,
    send() { node("chatInput").value = "Please explain."; return ctx.sendChatMessage(); },
  };
}

test("desktop Send → local SSE → full readable answer, one stream, one copy, over two minutes", async () => {
  const f = fixture({ draft: true });
  const client = ui(f.response, (ctx, frame) => { if (frame.startsWith("event: audio")) ctx.advance(30_000); });
  await client.send();
  assert.equal(client.requests(), 1);
  assert.equal(client.wasAborted(), false);
  assert.equal(client.state.messages.at(-1).content, long);
  assert.deepEqual(client.reviews, [long]);
  assert.deepEqual(client.seen, [long]);
  assert.deepEqual(client.played, f.requested.map((_, i) => marker(i + 1)));
  assert.equal(client.node("voiceReadoutNotice").textContent, "");
  assert.equal(client.timers.size, 0);
  assert.equal(f.metrics[0].spoken, true);
  assert.ok(!JSON.stringify(f.metrics).includes("Utrecht"));
});

test("early and completely silent returns show one accessible notice and keep the text", async () => {
  assert.match(talk, /id="voiceReadoutNotice" role="status" aria-live="polite"/);
  for (const n of [1, 2]) {
    const f = fixture({ change: i => i === n ? { emit: "", audioBytes: 0 } : {} });
    const client = ui(f.response);
    await client.send();
    assert.equal(client.state.messages.at(-1).content, long);
    assert.equal(client.played.length, n - 1);
    assert.match(client.node("voiceReadoutNotice").textContent, /full reply is in the chat/);
    assert.equal(client.node("chatError").textContent, "");
    assert.equal(f.metrics[0].spoken, false);
  }
});

test("End voice cannot restart on a later frame, even with replies enabled", async () => {
  const f = fixture({ change: i => i === 3 ? { finishReason: "length" } : {} });
  let frames = 0;
  const client = ui(f.response, (ctx, part) => {
    if (part.startsWith("event: audio") && ++frames === 2) ctx.stopSpeaking();
  });
  await client.send();
  assert.deepEqual(client.played, [marker(1)]);
  assert.equal(client.node("voiceReadoutNotice").textContent, "");
  assert.equal(client.state.messages.at(-1).content, long);
});

test("a session switch cannot put an old answer, voice or status in the new chat", async () => {
  const f = fixture();
  const client = ui(f.response, (ctx, part) => {
    if (part.startsWith("event: text")) ctx.chatState.messages = [];
  });
  await client.send();
  assert.equal(client.state.messages.length, 0);
  assert.deepEqual(client.played, []);
  assert.deepEqual(client.seen, []);
  assert.equal(client.node("voiceReadoutNotice").textContent, "");
});

test("a silent stream times out, clears its timer and never retries the task", async () => {
  const f = fixture();
  const client = ui(f.response, ctx => ctx.advance(120001));
  await client.send();
  assert.equal(client.wasAborted(), true);
  assert.equal(client.requests(), 1);
  assert.equal(client.timers.size, 0);
  assert.match(client.node("chatError").textContent, /took too long/);
});

// Exercise the actual answer branch, not just the final reader. A stale draft
// in a chat used to select direct audio (a single capped answer); it must not
// grant the text model a render tool. All I/O below is in-memory.
const llm = source("src/lib/buzzy/llm.ts");
const loopCode = strip([
  source("src/lib/buzzy/intent.ts"),
  source("src/lib/buzzy/sanitizer.ts"),
  between(llm, "export async function chatCompletionStream(", "async function postCompletionFull("),
  transport.slice(transport.indexOf("export async function voiceCompletion(")),
  server.slice(server.indexOf("const PERSONA = ")),
].join("\n")).replace(/^export /gm, "");

function desktopTurn({ body = long + " [owner: PRIVATE_FIXTURE]", finish = "stop", refuse = false,
  prior = true, failPart = 0 } = {}) {
  const calls = [], writes = [], buffered = [], reads = [], metrics = [];
  const sql = async (strings, ...values) => {
    const query = strings.join("?");
    if (query.includes("AS draft") && prior) return [{ draft: "PRIVATE_FIXTURE:old" }];
    if (query.includes("INSERT INTO buzzy_chat_messages")) writes.push(values[3]);
    return [];
  };
  // Fake both wire shapes, including a direct-audio provider that hits its
  // cap without finishing the transcript. Never send a request off this VM.
  async function fetch(_, options) {
    const request = JSON.parse(options.body);
    calls.push(request);
    const n = reads.length + 1;
    let delta = { content: body }, reason = finish;
    if (request.audio) {
      const direct = request.max_tokens === 400;
      const phrase = direct ? "The transfer at Amsterdam" : request.messages[1].content;
      reads.push(phrase);
      delta = { audio: { data: marker(n), transcript: phrase } };
      reason = direct || n === failPart ? "length" : "stop";
    }
    return new Response([{ delta }, { finish_reason: reason }].map(choice =>
      "data: " + JSON.stringify({ choices: [choice] }) + "\n\n").join(""));
  }
  const c = {
    fetch, TextDecoder, process: { env: {} }, setTimeout() {}, readAloud, voiceAvailable: () => true,
    BASE_URL: "https://example.invalid", API_KEY: "fake", VOICE_MODEL: "reader", VOICE_FORMAT: "pcm16", VOICE_NAME: "fixture",
    getSql: async () => sql, DbMemory: class { async get_facts() { return []; } },
    ensurePeer: async () => {}, honchoAvailable: () => false, contextWindowFor: () => 8000, CONTEXT_COMPACT_AT: 0.7,
    compactHistory: messages => ({ messages }), estimateTokens: () => 0, contextState: () => ({}),
    SLOT_IDS: [], STATEMENT_IDS: [], REQUIRED_SLOTS: ["missing"], DEEPENING_IDS: [],
    BUZZY_QUESTIONS: [], BUZZY_STATEMENTS: [], TYPE_DRAFT_HINTS: {}, EXPERT_SUGGESTIONS: {},
    classifyJobType: () => "general", shouldPlanFirst: () => false, playbookGuidance: () => "",
    buildVoiceWebContext: async () => ({ calls: [] }), needsWebLookup: () => false, musicConfigured: () => false,
    chatCompletion: async () => "{}", // separate slot extractor
    readModelPrefs: async () => ({}), selectModel: () => ({ model: "selected", refused: refuse, reason: "fixture" }),
    offeredTools: () => [{ name: "render_document" }],
    chatCompletionFull: async (_, opts) => {
      buffered.push(opts);
      return { content: "Here is the draft.", toolCalls: [], model: "selected", finishReason: "stop" };
    },
    buildJobEstimate: async () => ({}), reviewDraft: () => [], playbookChecks: () => [], materializeDraft: async () => null,
  };
  runInNewContext(loopCode, c);
  const run = opts => c.chatLoop({ userId: "owner", jobId: "job", message: "Please explain.", surface: "voice", ...opts });
  const respond = new Function("runTurn", "recordVoiceMetrics",
    "const voice=true, sql=null, userId=1, jobId=2, sessionId=3, mode='chat';" +
    strip("function handle() {" + route + "}") + "\nreturn handle();");
  const response = () => respond(run, (_, row) => metrics.push(row));
  return { calls, reads, writes, buffered, metrics, response, run };
}

test("ordinary Send: one selected answer, no tools, the last question in chat and audio", async () => {
  for (const prior of [true, false]) {
    const f = desktopTurn({ prior });
    const client = ui(f.response);
    await client.send();
    assert.equal(client.requests(), 1);
    assert.equal(client.node("chatError").textContent, "");
    assert.equal(client.state.messages.at(-1).content, long);
    assert.deepEqual(client.seen, [long]);
    assert.deepEqual(f.writes, ["Please explain.", long]);
    assert.equal(f.calls[0].model, "selected");
    assert.ok(!f.calls[0].audio && !f.calls[0].tools && !f.calls[0].tool_choice);
    assert.equal(f.buffered.length, 0);
    assert.equal(f.calls.length, f.reads.length + 1);
    assert.equal(f.reads.join(""), long);
    assert.match(f.reads.at(-1), /last train to Utrecht\?$/);
    assert.doesNotMatch(JSON.stringify(f.calls.slice(1)), /PRIVATE_FIXTURE|Please explain/);
    assert.deepEqual(client.played, f.reads.map((_, i) => marker(i + 1)));
    assert.equal(client.node("voiceReadoutNotice").textContent, "");
    assert.equal(f.metrics[0].spoken, true);
  }
});

test("no second answer, tool or partial read on an incomplete text response", async () => {
  for (const patch of [{ finish: "length" }, { finish: null }, { finish: "tool_calls" },
    { body: "" }, { body: "[owner: hidden]" }, { body: "render_document: fake" }]) {
    const f = desktopTurn(patch);
    const r = await f.run({ speech: { onAudio: () => assert.fail("unexpected audio") } });
    assert.equal(r.code, "incomplete_reply");
    assert.equal(f.calls.length, 1);
    assert.equal(f.buffered.length, 0);
    assert.deepEqual(f.writes, ["Please explain."]);
    assert.deepEqual(f.reads, []);
  }
});

test("a failed read keeps the final answer and announces the gap without replay", async () => {
  const f = desktopTurn({ failPart: 2 });
  const client = ui(f.response);
  await client.send();
  assert.equal(client.requests(), 1);
  assert.equal(client.state.messages.at(-1).content, long);
  assert.deepEqual(f.writes, ["Please explain.", long]);
  assert.deepEqual(client.played, [marker(1), marker(2)]);
  assert.match(client.node("voiceReadoutNotice").textContent, /full reply is in the chat/);
  assert.equal(f.metrics[0].spoken, false);
});

test("model refusals, ordinary typed turns and existing action gates stay separate", async () => {
  const denied = desktopTurn({ refuse: true });
  assert.equal((await denied.run({ speech: {} })).ok, false);
  assert.equal(denied.calls.length, 0);
  const typed = desktopTurn({ prior: false, body: "Typed." });
  const text = [];
  assert.equal((await typed.run({ surface: "text", onText: s => text.push(s) })).reply, "Typed.");
  assert.deepEqual(text, ["Typed."]);
  assert.deepEqual(typed.reads, []);
  for (const opts of [{ mode: "work" }, { message: "Make the Word document." }]) {
    const f = desktopTurn();
    const result = await f.run({ ...opts, speech: { onAudio() {} } });
    assert.equal(result.ok, true);
    assert.equal(f.buffered.length, 1);
    assert.equal(f.buffered[0].tools[0].name, "render_document");
    assert.equal(f.reads.join(""), result.reply);
  }
});

test("ending playback suppresses later audio but leaves this turn's written reply intact", async () => {
  const f = desktopTurn();
  let n = 0;
  const client = ui(f.response, (ctx, frame) => {
    if (frame.startsWith("event: audio") && ++n === 2) ctx.stopSpeaking();
  });
  await client.send();
  assert.equal(client.requests(), 1);
  assert.deepEqual(client.played, [marker(1)]);
  assert.equal(client.node("voiceReadoutNotice").textContent, "");
  assert.equal(client.state.messages.at(-1).content, long);
  assert.deepEqual(f.writes, ["Please explain.", long]);
});
