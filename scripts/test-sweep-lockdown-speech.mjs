// node scripts/test-sweep-lockdown-speech.mjs
// The browser's own speech service sends sound to the browser's maker, so it is off in Lockdown and
// until the account has said it is not in Lockdown. The real page code, cut out of the pages and run
// with stand-ins; scripts/probe-lockdown-pages.mjs does it in a real browser.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createContext, runInContext } from "node:vm";

const read = (name) => readFileSync(new URL("../public/buzzy/" + name, import.meta.url), "utf8");
const talk = read("talk.html"), board = read("whiteboard.js"), privacy = read("privacy.js");
const cut = (src, start, end) => {
  const a = src.indexOf(start), b = src.indexOf(end, a);
  assert.ok(a >= 0 && b > a, start);
  return src.slice(a, b);
};
const tick = async (n = 12) => { for (let i = 0; i < n; i++) await Promise.resolve(); };

/** A window with the page's event bus and a recogniser that only notes what was done to it. */
function fakeWindow() {
  const heard = {}, made = [];
  const w = {
    SpeechRecognition: class { constructor() { this.did = []; made.push(this); } start() { this.did.push("start"); } stop() { this.did.push("stop"); } abort() { this.did.push("abort"); } },
    addEventListener: (type, fn) => { (heard[type] ||= []).push(fn); },
    dispatchEvent: (e) => { for (const fn of heard[e.type] || []) fn(e); return true; },
  };
  return { w, made, mode(mode, sure = true) { w.bzPrivacy = () => mode; w.bzPrivacySure = () => sure; w.dispatchEvent({ type: "bz:privacy" }); } };
}

// ── privacy.js: when the mode is the account's, and not this browser's memory ──────────────────
function startPrivacy({ answers, local = null }) {
  const store = local ? { "bz.privacy": local } : {};
  const el = () => new Proxy({ classList: { add() {}, remove() {}, toggle() {}, contains: () => true }, querySelectorAll: () => [], querySelector: () => null,
    setAttribute() {}, getAttribute: () => null, addEventListener() {}, focus() {} }, { set: () => true });
  const timers = [], events = [], asked = [];
  const window = { addEventListener() {}, dispatchEvent: (e) => events.push(e.detail.mode) };
  const ctx = createContext({
    window, console, CustomEvent: class { constructor(type, o) { this.type = type; this.detail = o.detail; } },
    document: { getElementById: (id) => (id === "privacyBtn" || id === "privacyPop" ? el() : null), addEventListener() {} },
    localStorage: { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; } },
    setTimeout: (fn) => { timers.push(fn); },
    fetch: async (_url, init) => {
      asked.push(init.method || "GET");
      const a = answers.shift();
      if (!a) throw new Error("offline");
      return { ok: a.status === 200, status: a.status, json: async () => a.body };
    },
  });
  runInContext(privacy, ctx);
  return { window, events, asked, later: async () => { const due = timers.splice(0); for (const fn of due) fn(); await tick(); }, waiting: () => timers.length };
}
const says = (mode, saved = true) => ({ status: 200, body: { ok: true, mode, saved } });

test("the account's answer makes the mode sure; before it, it is not", async () => {
  for (const mode of ["advocate", "lockdown", "open"]) {
    const p = startPrivacy({ answers: [mode === "open" ? { status: 200, body: { ok: true, mode, saved: true, sharing: true } } : says(mode)] });
    assert.equal(p.window.bzPrivacySure(), false);
    await tick();
    assert.deepEqual([p.window.bzPrivacySure(), p.window.bzPrivacy()], [true, mode]);
  }
});

test("signed out there is no account to be in Lockdown", async () => {
  const p = startPrivacy({ answers: [{ status: 401, body: {} }] });
  await tick();
  assert.deepEqual([p.window.bzPrivacySure(), p.window.bzPrivacy()], [true, "advocate"]);
});

test("a first ask that failed is asked again, and a late answer only ever adds Lockdown", async () => {
  const p = startPrivacy({ answers: [null, { status: 500, body: {} }, says("lockdown")], local: "advocate" });
  await tick();
  assert.equal(p.window.bzPrivacySure(), false);
  await p.later();
  assert.equal(p.window.bzPrivacySure(), false);
  await p.later();
  assert.deepEqual([p.window.bzPrivacySure(), p.window.bzPrivacy(), p.waiting()], [true, "lockdown", 0]);
  const q = startPrivacy({ answers: [null, says("advocate")], local: "lockdown" });
  await tick(); await q.later();
  assert.equal(q.window.bzPrivacy(), "lockdown", "what they chose here stays");
  const never = startPrivacy({ answers: [] });
  await tick();
  for (let i = 0; i < 9; i++) await never.later();
  assert.deepEqual([never.window.bzPrivacySure(), never.asked.length], [false, 6], "it gives up, and stays unsure");
});

// ── Talk ──────────────────────────────────────────────────────────────────────────────────────
function startTalk() {
  const fake = fakeWindow(), did = [];
  const ctx = createContext({
    window: fake.w, chatState: {}, voice: { mic: true, asr: "sr" }, recState: null, capState: null,
    document: { getElementById: () => null }, performance: { now: () => 5 },
    startRecording: () => did.push("record"), dictFinishWindow: () => { did.push("keep the words"); ctx.voice.rec = null; },
    dictOwners: new Map(), dict: {}, dictCloseStale() {}, startCapture() {}, dropCapture() {}, paintVoice() {}, releaseMic() {},
  });
  runInContext(cut(talk, "    function brandName(t)", "    // ── Recorder fallback") +
    cut(talk, "    function srBuiltIn()", "    function rearmListening()"), ctx);
  return { ...fake, did, voice: ctx.voice, listen: () => runInContext("startListening()", ctx) };
}

test("Talk: the browser's recogniser is never made in Lockdown or before the account answered", () => {
  for (const [mode, sure] of [["lockdown", true], ["lockdown", false], ["advocate", false], ["open", false]]) {
    const t = startTalk();
    t.mode(mode, sure);
    t.listen();
    assert.deepEqual([t.made.length, t.did], [0, ["record"]], `${mode}, ${sure ? "sure" : "not sure"}`);
  }
  const bare = startTalk(); // privacy.js did not load at all
  bare.listen();
  assert.deepEqual([bare.made.length, bare.did], [0, ["record"]]);
});

test("Talk: in Advocate and Open the browser listens as before, and turning Lockdown on ends it", () => {
  for (const mode of ["advocate", "open"]) {
    const t = startTalk();
    t.mode(mode);
    t.listen();
    assert.deepEqual([t.made.length, t.made[0].did, t.did], [1, ["start"], []]);
    t.mode(mode === "open" ? "advocate" : "open");
    assert.deepEqual([t.made[0].did, t.did], [["start"], []], "any other change leaves it listening");
    t.mode("lockdown");
    assert.deepEqual([t.made[0].did, t.did], [["start", "abort"], ["keep the words", "record"]]);
    assert.equal(t.made.length, 1);
  }
});

test("Talk: what the browser can do is remembered without asking about the mode", () => {
  assert.match(cut(talk, "    function initVoice()", "voice.replies = voicePref();"), /voice\.asr = srBuiltIn\(\) \? "sr" : "recorder";/);
});

// ── The board ─────────────────────────────────────────────────────────────────────────────────
function startBoard() {
  const fake = fakeWindow();
  const recorders = [];
  class MediaRecorder { constructor() { this.state = "inactive"; recorders.push(this); } start() { this.state = "recording"; } stop() { this.state = "inactive"; } }
  fake.w.MediaRecorder = MediaRecorder;
  const field = { value: "Typed.", isConnected: true, placeholder: "", getAttribute: () => null, dispatchEvent() {}, focus() {} };
  const btn = { classList: { add() {}, remove() {} }, lastChild: {} };
  const ctx = createContext({
    window: fake.w, MediaRecorder, Event: class {}, document: { querySelector: () => null }, say() {},
    navigator: { language: "en", mediaDevices: { getUserMedia: async () => ({ getTracks: () => [] }) } }, field, btn,
  });
  runInContext(cut(board, "    var dictation = null;\n", "    // ── BeeZilla works the board for you"), ctx);
  return { ...fake, field, recorders, press: () => runInContext("dictateInto(field, btn)", ctx) };
}

test("the board: Speak records in Lockdown and before the account answered, and uses the browser otherwise", async () => {
  for (const [mode, sure, browser] of [["lockdown", true, 0], ["advocate", false, 0], ["advocate", true, 1], ["open", true, 1]]) {
    const b = startBoard();
    b.mode(mode, sure);
    b.press();
    await tick();
    assert.deepEqual([b.made.length, b.recorders.length], [browser, 1 - browser], `${mode}, ${sure ? "sure" : "not sure"}`);
  }
});

test("the board: Lockdown while speaking keeps the words so far and records the rest", async () => {
  const b = startBoard();
  b.mode("advocate");
  b.press();
  b.made[0].onresult({ results: [{ 0: { transcript: "the words so far" } }] });
  assert.equal(b.field.value, "Typed. the words so far");
  b.mode("open");
  assert.deepEqual(b.made[0].did, ["start"]);
  b.mode("lockdown");
  await tick();
  assert.deepEqual([b.made.length, b.made[0].did, b.recorders.length], [1, ["start", "abort"], 1]);
  assert.equal(b.field.value, "Typed. the words so far");
});
