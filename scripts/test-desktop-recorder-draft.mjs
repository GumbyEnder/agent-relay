// node --test scripts/test-desktop-recorder-draft.mjs
// Real recorder, composer and End voice handlers. Synthetic permission promises,
// track lifecycle and ASR results only; no microphone, audio, account or network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
const settle = () => new Promise(resolve => setImmediate(resolve));
function section(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return html.slice(a, b);
}
const code = [
  section("    function paintVoice()", "    function stopSpeaking()"),
  section("    function stageNote(", "    function voiceUnavailable("),
  section("    function startListening()", "    // Average-decimate"),
  section("    function micLog(", "    function toggleVoiceReplies()"),
  section("    function initVoice()", "    // ── Voice latency tracking"),
  section("    async function sendChatMessage()", "    function checkAuthAndEnableInput()"),
  section('    document.getElementById("chatInput").addEventListener(', '    document.getElementById("approveDraft").onclick'),
].join("\n");

function setup(draft = "") {
  const input = new EventTarget();
  Object.assign(input, { value: draft, disabled: false });
  const end = new EventTarget(), status = { classList: { toggle() {} } };
  const tasks = [], opens = [], sent = [], logs = [];
  const voice = { asr: "recorder" }, state = { messages: [], sessionId: "old", boundCompanyId: "a" };
  class AudioContext {
    sampleRate = 10;
    createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
    createScriptProcessor() { return this.createMediaStreamSource(); }
    close() {}
  }
  const timers = new Set();
  let now = 0;
  function tick(ms) {
    now += ms;
    for (const timer of timers) if (timer.at <= now && timers.delete(timer)) timer.fn();
  }
  const ctx = {
    voice, chatState: state, activeCompanyId: () => state.boundCompanyId,
    window: { AudioContext, beezilla: { app: { log: s => logs.push(s) } } },
    document: { getElementById: id => ({ chatInput: input, voiceStageEnd: end, voiceStatus: status })[id] },
    navigator: { mediaDevices: { getUserMedia: () => new Promise(r => opens.push(r)) } },
    performance: { now: () => 1 }, mountAvatars() {}, setAvatarState() {},
    AbortController,
    setTimeout(fn, ms) {
      const id = { fn, at: now + ms };
      timers.add(id);
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    saveListenPref() {}, saveVoicePref() {}, voicePref: () => true, listenPref: () => false,
    stopSpeaking() {}, downsampleTo16k() {}, encodeWav: () => ({}),
    // Stop at the actual send entry, via its local command path. Never call a model.
    localWorkQuery: text => text, localDocumentRequest: () => null,
    renderWorkSearch: text => sent.push(text), rwSearchQuery: "",
    fetch: (url, init) => {
      assert.equal(url, "/api/buzzy/transcribe");
      assert.equal(init.method, "POST");
      return new Promise((resolve, reject) => tasks.push({
        signal: init.signal,
        headers: json => resolve({ json }),
        done: text => resolve({ json: async () => ({ ok: true, text }) }), fail: () => reject(new Error("fixture")),
      }));
    },
  };
  runInNewContext(code, ctx);
  ctx.initVoice();
  ctx.toggleMic();
  async function allow(index = 0) {
    const track = { stopped: 0, stop() { this.stopped++; } };
    opens[index]({ getAudioTracks: () => [track], getTracks: () => [track] });
    await settle();
    return track;
  }
  function finish() {
    // Finish the live recording without acquiring samples or encoding any audio.
    ctx.recState.speechSeen = true;
    ctx.recState.chunks.push(new Float32Array(4));
    ctx.finishRecording();
  }
  return { input, ctx, tick, logs, status, voice, state, tasks, sent, opens, allow, finish,
    end: () => end.dispatchEvent(new Event("click")),
    type(text) { input.value = text; input.dispatchEvent(new Event("input")); },
  };
}

test("speech alone keeps the hands-free behavior; duplicate finishes send once", async () => {
  const f = setup();
  const track = await f.allow();
  f.finish();
  f.ctx.finishRecording();
  assert.equal(track.stopped, 1);
  assert.equal(f.tasks.length, 1);
  f.tasks[0].done("  BeeZilla  ");
  await settle();
  assert.deepEqual(f.sent, ["BeeZilla"]);
  assert.equal(f.voice.mic, true);
});

test("typed words before, during or after capture stay editable and are never auto-sent", async () => {
  for (const when of ["before", "during", "after", "erased"]) {
    const draft = when === "after" ? "Keep my private draft." : "Keep my private draft.\n";
    const f = setup(when === "before" ? draft : "");
    await f.allow();
    if (when === "during") f.type(draft);
    f.finish();
    if (when === "after" || when === "erased") f.type(draft);
    if (when === "erased") f.type("");
    f.tasks[0].done("spoken addition");
    await settle();
    assert.deepEqual(f.sent, [], when);
    const prefix = when === "erased" ? "" : when === "after" ? draft + " " : draft;
    assert.equal(f.input.value, prefix + "spoken addition");
    assert.equal(f.input.disabled, false);
    assert.equal(f.voice.sending, false);
    assert.equal(f.voice.mic, false);
    assert.match(f.status.textContent, /Send/);
    assert.doesNotMatch(f.logs.join(""), /private draft|spoken addition/);
    await f.ctx.sendChatMessage();
    assert.equal(f.sent.length, 1);
  }
});

test("End voice and mic-off prevent a late result from inserting or sending", async () => {
  for (const action of ["end", "toggle"]) {
    const f = setup("leave me");
    await f.allow();
    f.finish();
    if (action === "end") f.end(); else f.ctx.toggleMic();
    assert.equal(f.tasks[0].signal.aborted, true);
    f.tasks[0].done("old result");
    await settle();
    assert.deepEqual(f.sent, []);
    assert.equal(f.input.value, "leave me");
    assert.equal(f.voice.sending, false);
  }
});

test("stale results cannot follow a chat, company or mode switch or a disabled field", async () => {
  for (const change of [f => { f.state.messages = []; }, f => { f.state.sessionId = "new"; },
    f => { f.state.boundCompanyId = "b"; }, f => { f.state.mode = "work"; },
    f => { f.state.jobId = "other"; }, f => { f.input.disabled = true; }, f => { f.state._signedOut = true; }]) {
    const f = setup();
    await f.allow();
    f.finish();
    change(f);
    f.tasks[0].done("old result");
    await settle();
    assert.deepEqual(f.sent, []);
    assert.equal(f.input.value, "");
    assert.equal(f.voice.sending, false);
  }
});

test("switching before capture finishes discards the clip without a request", async () => {
  const f = setup();
  await f.allow();
  f.state.messages = [];
  f.finish();
  assert.equal(f.tasks.length, 0);
});

test("a manual send wins over a pending transcription", async () => {
  const f = setup();
  await f.allow();
  f.finish();
  f.type("send just this");
  await f.ctx.sendChatMessage();
  assert.equal(f.tasks[0].signal.aborted, true);
  f.tasks[0].done("older");
  await settle();
  assert.deepEqual(f.sent, ["send just this"]);
  assert.equal(f.input.value, "");
});

test("old success or failure after a restart cannot displace the new pending turn", async () => {
  for (const stale of ["success", "failure"]) {
    const f = setup();
    await f.allow();
    f.finish();
    f.end();
    f.ctx.toggleMic();
    assert.equal(f.opens.length, 2);
    await f.allow(1);
    f.finish();
    if (stale === "success") f.tasks[0].done("old"); else f.tasks[0].fail();
    await settle();
    assert.equal(f.voice.sending, true);
    assert.equal(f.voice.note, "");
    f.tasks[1].done("new turn");
    await settle();
    assert.deepEqual(f.sent, ["new turn"]);
  }
});

test("re-arming cannot duplicate an open request or revive a cancelled stream", async () => {
  const f = setup();
  f.ctx.startListening();
  assert.equal(f.opens.length, 1);
  f.end();
  f.ctx.toggleMic();
  const stale = await f.allow();
  assert.equal(stale.stopped, 1);
  assert.equal(f.ctx.recState, null);
  const current = await f.allow(1);
  f.end();
  assert.equal(current.stopped, 1);
});

test("a stalled request stops waiting, keeps edits and lets the user send just the draft", async () => {
  const f = setup();
  const track = await f.allow();
  f.finish();
  f.type("typed while waiting");
  assert.equal(track.stopped, 1);
  f.tick(59999);
  assert.match(f.status.textContent, /Transcribing/);
  assert.equal(f.voice.sending, true);
  f.tasks[0].signal.addEventListener("abort", f.tasks[0].fail, { once: true });
  f.tick(1);
  await settle(); // The aborted fetch rejects after the timeout handler.
  assert.equal(f.tasks[0].signal.aborted, true);
  assert.equal(f.voice.sending, false);
  assert.equal(f.voice.mic, false);
  assert.equal(f.voice.recorderTurn, null);
  assert.match(f.status.textContent, /timed out.*mic.*type/);
  f.tick(60000);
  assert.equal(f.opens.length, 1);
  assert.deepEqual(f.sent, []);
  assert.equal(f.input.value, "typed while waiting");
  f.type("edited after timeout");
  await f.ctx.sendChatMessage();
  assert.deepEqual(f.sent, ["edited after timeout"]);
});

test("a stalled response body times out; only the next recording can extend the draft", async () => {
  const f = setup("Keep this");
  await f.allow();
  f.finish();
  let finishBody;
  f.tasks[0].headers(() => new Promise(resolve => { finishBody = resolve; }));
  await settle();
  f.tick(60000);
  assert.equal(f.voice.mic, false);
  f.ctx.toggleMic();
  await f.allow(1);
  f.finish();
  finishBody({ ok: true, text: "stale words" });
  await settle();
  assert.equal(f.voice.sending, true);
  assert.equal(f.input.value, "Keep this");
  f.tasks[1].done("new words");
  await settle();
  f.tick(60000);
  assert.equal(f.tasks[1].signal.aborted, false);
  assert.match(f.status.textContent, /Review/);
  assert.equal(f.input.value, "Keep this new words");
  assert.deepEqual(f.sent, []);
});
