// node --test scripts/test-desktop-end-voice.mjs
// Exercise the real End button, preference storage and send path. Memory-only
// buttons, storage, and stream frames; no microphone, playback, account or API.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
function section(start, end) {
  const a = html.indexOf(start), b = html.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return html.slice(a, b);
}
const code = [
  section("    var VOICE_KEY =", "    var AVATAR_STATES"),
  section("    function voicePref()", "    function voiceUnavailable("),
  section("    function stopListening()", "    // Average-decimate"),
  section("    function toggleMic()", "    // ── Context meter"),
  section("    function initVoice()", "    // ── Voice latency tracking"),
  section("    function streamVoiceTurn(", "    // Typed turns stream"),
  section("    async function sendChatMessage()", "    function checkAuthAndEnableInput()"),
].join("\n");

function setup(storage = new Map()) {
  const nodes = {}, lanes = [], played = [], timers = [];
  const document = new EventTarget(), window = new EventTarget();
  let listens = 0, pending;
  function node(id) {
    const classes = new Set();
    return nodes[id] ??= Object.assign(new EventTarget(), {
      value: "", title: "", textContent: "", appendChild() {},
      classList: { toggle(c, on) { if (on) classes.add(c); else classes.delete(c); },
        contains: c => classes.has(c), add: c => classes.add(c), remove: c => classes.delete(c) },
      setAttribute(k, v) { this[k] = v; },
      focus() { document.activeElement = this; },
      click() { this.dispatchEvent(new Event("click")); },
    });
  }
  document.getElementById = node;
  document.createElement = () => node("temporary");
  node("micBtn").title = "Talk to BeeZilla";
  const ctx = {
    document, window, localStorage: { getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v) },
    chatState: { messages: [], slots: {} }, ReadableStream, TextDecoder, AbortController,
    performance: { now: () => 1 }, crypto: { randomUUID: () => "fixture" },
    setTimeout(fn) { timers.push(fn); }, clearTimeout() {},
    startListening() { listens++; }, mountAvatars() {}, setAvatarState() {},
    localWorkQuery: () => null, localDocumentRequest: () => null, readThisBody: () => null,
    getAuthHeaders: () => ({}), CHAT_BASE: "/fixture", activeCompanyId: () => null,
    selectedModel: () => "test", ensureChatSession: async () => {}, setChatMascot() {},
    renderChatMessages() {}, renderSlotChecklist() {}, paintContext() {}, logVoiceMetrics() {},
    playPcm: frame => played.push(frame),
    streamTextTurn: async () => { lanes.push("text"); return { ok: true, reply: "typed reply" }; },
    fetch: async (_, init) => {
      assert.equal(JSON.parse(init.body).voice, true);
      lanes.push("voice");
      return { ok: true, body: new ReadableStream({ start(controller) {
        pending = () => {
          controller.enqueue(new TextEncoder().encode('event: audio\ndata: {"b64":"token"}\n\n' +
            'event: done\ndata: {"ok":true,"reply":"full reply"}\n\n'));
          controller.close();
        };
      } }) };
    },
  };
  runInNewContext(code, ctx);
  ctx.initVoice();
  return { ctx, node, document, storage, lanes, played, timers, listens: () => listens,
    send() { node("chatInput").value = "hello"; return ctx.sendChatMessage(); },
    finish() { pending(); }, hidden: () => node("voiceStage").classList.contains("hidden") };
}

test("Voice → End voice closes the stage, resets both switches and stays off after reload", () => {
  const f = setup();
  f.node("voiceToggle").click();
  assert.equal(f.hidden(), false);
  assert.equal(f.node("voiceToggle")["aria-pressed"], "true");
  f.node("voiceStageEnd").click();
  assert.equal(f.hidden(), true);
  assert.equal(f.node("voiceToggle")["aria-pressed"], "false");
  assert.equal(f.node("micBtn")["aria-pressed"], "false");
  assert.equal(f.storage.get("bz_voice_replies"), "0");
  assert.equal(f.storage.get("bz_listen_mode"), "0");
  assert.equal(setup(f.storage).hidden(), true);
});

test("End preserves the draft and returns keyboard focus to a visible control", () => {
  const f = setup();
  assert.match(html, /<button id="voiceStageEnd"[^>]*type="button"[^>]*>End voice<\/button>/);
  f.node("micBtn").click();
  const draft = "Typed first.\nDictated second.";
  f.node("chatInput").value = draft;
  f.ctx.stageNote("stale voice status");
  const end = f.node("voiceStageEnd");
  end.focus();
  end.click(); // Native button activation also dispatches click for Enter and Space.
  assert.equal(f.node("chatInput").value, draft);
  assert.equal(f.node("voiceStatus").textContent, "");
  assert.equal(f.node("micBtn").title, "Talk to BeeZilla");
  assert.ok(f.document.activeElement === f.node("voiceToggle"));
  f.node("micBtn").click();
  assert.equal(f.node("micBtn")["aria-pressed"], "true");
  assert.equal(f.node("voiceToggle")["aria-pressed"], "true");
  assert.equal(f.listens(), 2);
  assert.equal(f.hidden(), false);
});

test("the next typed send is text only until Voice is explicitly turned back on", async () => {
  const f = setup();
  f.node("voiceToggle").click();
  f.node("voiceStageEnd").click();
  const sent = f.send();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.lanes, ["text"]);
  await sent;
  f.node("voiceToggle").click();
  const next = f.send();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(f.lanes, ["text", "voice"]);
  f.finish();
  await next;
  assert.deepEqual(f.played, ["token"]);
});

test("End while waiting closes immediately, drops late audio and keeps the text", async () => {
  const f = setup();
  f.node("voiceToggle").click();
  const sent = f.send();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.ctx.voice.sending, true);
  f.node("voiceStageEnd").click();
  assert.equal(f.hidden(), true);
  f.finish();
  await sent;
  assert.deepEqual(f.played, []);
  assert.equal(f.ctx.chatState.messages.at(-1).content, "full reply");
  assert.equal(f.hidden(), true);
  assert.equal(f.listens(), 0);
});

test("old rearm events cannot reopen the mic after ending restored listen mode", () => {
  const f = setup(new Map([["bz_listen_mode", "1"], ["bz_voice_replies", "1"]]));
  f.ctx.rearmListening();
  f.node("voiceStageEnd").click();
  f.document.dispatchEvent(new Event("click"));
  f.ctx.window.dispatchEvent(new Event("focus"));
  f.ctx.window.dispatchEvent(new Event("pageshow"));
  for (const fn of f.timers) fn();
  assert.equal(f.listens(), 1);
  assert.equal(f.hidden(), true);
  assert.equal(setup(f.storage).listens(), 0);
});

test("active playback disconnects; a quick restart cannot revive an old answer", async () => {
  const f = setup();
  f.node("voiceToggle").click();
  const sent = f.send();
  await new Promise(resolve => setImmediate(resolve));
  let stopped = 0;
  Object.assign(f.ctx.voice, {
    speaking: true, active: 2, gain: { disconnect() { stopped++; } },
    ctx: { createGain: () => ({ connect() {} }) },
  });
  f.node("chatInput").focus();
  f.node("voiceStageEnd").click();
  assert.ok(f.document.activeElement === f.node("chatInput"));
  assert.equal(stopped, 1);
  assert.equal(f.ctx.voice.active, 0);
  assert.equal(f.ctx.voice.speaking, false);
  f.node("voiceToggle").click();
  assert.equal(f.node("voiceToggle")["aria-pressed"], "true");
  f.finish();
  await sent;
  assert.deepEqual(f.played, []);
  assert.equal(f.ctx.chatState.messages.at(-1).content, "full reply");
});
