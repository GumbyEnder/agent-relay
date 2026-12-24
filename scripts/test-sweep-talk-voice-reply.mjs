// Drive Talk's actual send, stream, PCM scheduling and reply rendering. No mic,
// audio device, network, provider or real time. Run: node scripts/test-sweep-talk-voice-reply.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const talk = readFileSync("public/buzzy/talk.html", "utf8");
const notice = "Voice may have missed part of this reply. The full text is on screen.";
const reply = "A full paragraph. ".repeat(60) + "The final sentence.";
const audio = { b64: "AAA=", format: "pcm16" };
const done = { ok: true, reply };
const incomplete = { ...done, voiceIncomplete: true };
function section(a, b) {
  const start = talk.indexOf(a), end = talk.indexOf(b, start);
  assert.ok(start >= 0 && end > start, a);
  return talk.slice(start, end);
}
// A DOM node stub just capable enough for reply-markdown.js: appendChild, a
// textContent that aggregates its children, and the attributes the renderer sets.
// Bug 4 shape A paints the reply body as NODES, so the fake thread hands out
// these as the [data-bz-reply] hosts and the tests assert on their text.
function fakeNode() {
  const node = {
    children: [], _text: "", className: "", href: "",
    appendChild(child) { this.children.push(child); return child; },
    setAttribute(name, val) { this["attr:" + name] = val; },
  };
  Object.defineProperty(node, "textContent", {
    get() { return this._text + this.children.map((ch) => (ch && ch.textContent != null ? ch.textContent : "")).join(""); },
    set(v) { this._text = String(v); this.children = []; },
  });
  return node;
}

async function run(events, spoken = true) {
  let streamSignal, now = 0, requests = 0, starts = 0, fallback = 0, tick = 0;
  const timers = new Map();
  const thread = {
    insertBefore(el) { el.parentNode = this; }, removeChild(el) { el.parentNode = null; },
    _html: "", _hosts: [],
    get innerHTML() { return this._html; },
    // Assigning innerHTML rebuilds the children, so count the reply hosts in the
    // new markup and hand back that many stubs for querySelectorAll to paint into.
    set innerHTML(v) {
      this._html = String(v);
      const count = (this._html.match(/data-bz-reply/g) || []).length;
      this._hosts = Array.from({ length: count }, () => fakeNode());
    },
    querySelectorAll(sel) { return sel === "[data-bz-reply]" ? this._hosts : []; },
  };
  const error = { classList: { add() {}, remove() {} } };
  const els = { chatInput: { value: "Read it", focus() {} }, chatSend: {}, chatMessages: thread,
    chatAnnouncement: {}, chatError: error };
  const voice = { replies: spoken, cutTurn: -1, turnSeq: 0, active: 0, nextTime: 0 };
  const c = vm.createContext({
    voice, chatEpoch: 0, chatState: { sessionId: "s", messages: [] }, bzAgent: null, pendingChoice: null,
    window: {}, document: { getElementById: id => els[id], createElement: () => fakeNode(),
      createTextNode: (t) => { const n = fakeNode(); n._text = String(t); return n; }, querySelector: () => null },
    AbortController, DOMException, ReadableStream, TextDecoder, atob, crypto: { randomUUID: () => "fixture" },
    Date: class extends Date { static now() { return now; } }, performance: { now: () => now },
    setTimeout(fn, ms) { timers.set(++tick, { fn, at: now + ms }); return tick; },
    clearTimeout(id) { timers.delete(id); }, setInterval: () => 1, clearInterval() {},
    CHAT_BASE: "/", getAuthHeaders: () => ({}), bzTakeView() {}, readThisBody: () => null,
    activeCompanyId() {}, selectedModel() {}, setChatMascot() {}, ensureChatSession() {},
    documentLinkChips: s => s, talksHtml() {}, fillTalkFaces() {}, firstImageArtifact() {},
    paintContext() {}, renderSlotChecklist() {}, logVoiceMetrics() {}, paintVoice() {}, settleLiveTalk() {},
    startLevelLoop() {}, setAvatarState() {}, bargeArm() {}, maybeSpeak() { fallback++; },
    ensureAudio: () => ({
      currentTime: 0, createBuffer: () => ({ duration: 1, getChannelData: () => new Float32Array(1) }),
      createBufferSource: () => ({ connect() {}, start() { starts++; } }),
    }),
    async fetch(_, { signal }) {
      requests++;
      streamSignal = signal;
      return { ok: true, headers: { get: () => "text/event-stream" }, body: { getReader: () => ({
        async read() {
          if (!events.length) return { done: true };
          const [at, name, payload, change] = events.shift();
          now = at;
          for (const t of timers.values()) if (t.at <= now) t.fn();
          signal.throwIfAborted();
          change?.(c);
          const frame = name === "ping" ? ": ping" : "event: " + name + "\ndata: " + JSON.stringify(payload);
          return { value: new TextEncoder().encode(frame + "\n\n") };
        },
      }) } };
    },
  });
  vm.runInContext([
    section("    function settleLiveTalk(", "    function activeCompanyId("),
    section("    function b64ToBytes(", "    function startLevelLoop("),
    section("    function playPcm(", "    function finishSpeaking("),
    section("    function longTurnClock(", "    function draftBodyEl("),
    section("    var pendingExecute = false;", "    // ── Plan handed over from Orchestrate"),
  ].join("\n"), c);
  // The real renderer, so the hosts are painted exactly the way production paints them.
  vm.runInContext(readFileSync("public/buzzy/reply-markdown.js", "utf8"), c);
  await c.sendChatMessage();
  assert.equal(requests, 1);
  assert.equal(timers.size, 0, "timer survives stream cleanup");
  c.renderChatMessages(); // another repaint after the SSE reader and status line finish
  return { starts, fallback, aborted: streamSignal.aborted, html: thread.innerHTML,
    // What the reply hosts actually show — the reply text is painted as nodes, so
    // it is no longer part of the innerHTML string it used to live in.
    paintedText: thread._hosts.map((h) => h.textContent).join("\n"),
    announcement: els.chatAnnouncement.textContent, error: error.textContent, messages: c.chatState.messages };
}

test("a long active read ends once, with its entire reply", async () => {
  const r = await run([[110000, "audio", audio], [210000, "audio", audio], [310000, "done", done]]);
  assert.equal(r.error, undefined);
  assert.equal(r.starts, 2);
  assert.equal(r.announcement, reply);
  assert.ok(r.paintedText.includes(reply) && !r.html.includes(notice));
});

for (const partial of [false, true]) test("incomplete read, audio started: " + partial, async () => {
  const r = await run([...(partial ? [[10, "audio", audio]] : []), [20, "done", incomplete]]);
  assert.equal(r.messages.at(-1).content, reply);
  assert.equal(r.announcement, notice + "\n" + reply);
  assert.equal(r.html.split(notice).length - 1, 1);
  assert.ok(r.paintedText.includes(reply));
  assert.equal(r.starts, Number(partial));
  assert.equal(r.fallback, 0);
});

test("initial, ordinary text, audio silence and 15-minute ceilings", async () => {
  const late = [120001, "done", done];
  for (const spoken of [true, false]) assert.match((await run([[110000, "ping"], late], spoken)).error, /too long/);
  const invalid = ["", "AA==", "AAAA", "?!"].map(b64 => [110000, "audio", { ...audio, b64 }]);
  invalid.push([115000, "audio", { ...audio, format: "opus" }]);
  const r = await run([[10000, "audio", audio], ...invalid, [118000, "ping"],
    [119000, "flow", { id: "browser:test" }], [130001, "done", done]]);
  assert.equal(r.starts, 1);
  assert.match(r.error, /too long/);
  const active = Array.from({ length: 8 }, (_, i) => [100000 * (i + 1), "audio", audio]);
  assert.match((await run([...active, [900001, "done", done]])).error, /too long/);
  assert.equal((await run([[90000, "flow", { id: "browser:test" }], [220000, "done", done]])).announcement, reply);
  assert.equal((await run([[20, "done", done], [30, "audio", audio]])).starts, 0);
});

test("cuts, obsolete turns and other sessions do not play or warn", async () => {
  for (const change of [c => c.voice.cutTurn = 1, c => c.voice.turnSeq++, c => c.chatEpoch++]) {
    const r = await run([[10, "audio", audio, change], [20, "done", incomplete]]);
    assert.equal(r.starts, 0);
    assert.ok(!r.html.includes(notice) && !r.announcement.includes(notice));
    assert.equal(r.fallback, 0);
    assert.equal((await run([[110000, "audio", audio, change], [120001, "done", done]])).aborted, true);
  }
});