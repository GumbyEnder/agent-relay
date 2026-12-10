// CR-53: a microphone error is shown, and the listen session goes idle.
//
// QA (M-15, M-17, M-18) drove three failures against the live page —
//   M-15  getUserMedia rejects (NotFoundError, no device)
//   M-17  the transcriber cannot be reached
//   M-18  the transcriber answers 400 "too short to hear anything"
// and heard nothing about any of them: paintVoice() painted
// "Listening — speak, then pause." over the note, because it only read
// voice.note when every other state was idle.
//
// This runs the REAL paintVoice() out of public/buzzy/talk.html against a
// minimal DOM, plus the source guards that keep the failure paths on
// listenFailed() instead of drifting back to a swallowed catch.
//
//   usage: node scripts/test-sweep-cr53-voice-status.mjs
import { readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const talk = readFileSync(path.join(root, "public/buzzy/talk.html"), "utf8");

let failed = 0;
let passed = 0;
const check = (name, ok, detail) => {
  if (ok) { passed++; console.log("ok   ", name); }
  else { failed++; console.log("FAIL ", name, detail ? "— " + detail : ""); }
};

// ── 1. Every inline script in the page still parses ───────────────────────
// `vite build` never parses inline <script> blocks, so a syntax error in the
// page's own JavaScript ships silently. This is the check that catches it.
{
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  let m;
  let blocks = 0;
  let bad = 0;
  while ((m = re.exec(talk))) {
    const attrs = m[1] || "";
    if (/\bsrc=/.test(attrs)) continue;
    const type = attrs.match(/type="([^"]+)"/);
    if (type && !/javascript|module/.test(type[1])) continue;
    blocks++;
    try { new Function(m[2]); } catch (e) { bad++; console.log("  block", blocks, "does not parse:", e.message); }
  }
  check(`all ${blocks} inline script blocks parse`, bad === 0, `${bad} failed`);
}

// ── 2. paintVoice() reads the note before the live states ────────────────
const fnSrc = (talk.match(/function paintVoice\(\) \{[\s\S]*?\n {4}\}\n/) || [])[0];
check("paintVoice() is in talk.html", !!fnSrc);

function sandbox() {
  const els = {};
  const el = (id) => ({
    id,
    textContent: "",
    title: "",
    classes: {},
    classList: {},
    setAttribute() {},
    querySelector() { return null; },
  });
  // `this` inside the classList methods is the classList, so the element is
  // reached through the closure instead.
  const make = (id) => {
    const node = el(id);
    const self = node;
    node.classList.toggle = (name, on) => { self.classes[name] = on === undefined ? !self.classes[name] : !!on; };
    node.classList.add = (name) => { self.classes[name] = true; };
    node.classList.remove = (name) => { self.classes[name] = false; };
    return node;
  };
  const document = { title: "", getElementById: (id) => (els[id] ||= make(id)) };
  const window = {};
  const voice = { speaking: false, mic: false, armed: false, sending: false, note: "", paused: false, asr: "sr" };
  const paintVoice = new Function(
    "voice", "window", "document", "avatars", "setAvatarState", "talkWho",
    `${fnSrc}\nreturn paintVoice;`,
  )(voice, window, document, [], () => {}, () => "BeeZilla");
  return {
    els,
    voice,
    call(patch) { Object.assign(voice, patch); paintVoice(); },
  };
}

if (fnSrc) {
  // A note survives the live states: this is M-17 / M-18 (the mic is still up
  // when the transcriber fails) and M-15 (the session re-armed itself).
  const a = sandbox();
  a.call({ speaking: false, mic: true, armed: false, sending: false, note: "Couldn't reach the transcriber — check the connection." });
  check("a note is shown while the mic is up", a.els.voiceStatus.textContent === "Couldn't reach the transcriber — check the connection.", JSON.stringify(a.els.voiceStatus.textContent));
  check("…and the status line is not hidden", !a.els.voiceStatus.classes.hidden, "hidden");

  const b = sandbox();
  b.call({ speaking: false, mic: false, armed: true, sending: false, note: "Couldn't open the microphone (NotFoundError) — tap the mic to try again." });
  check("a note is shown while re-armed", /NotFoundError/.test(b.els.voiceStatus.textContent), JSON.stringify(b.els.voiceStatus.textContent));

  // Speaking still wins: the mic is off while the reply is read out.
  const c = sandbox();
  c.call({ speaking: true, mic: true, armed: false, sending: false, note: "Couldn't reach the transcriber." });
  check("speaking wins over a stale note", /^Speaking/.test(c.els.voiceStatus.textContent), JSON.stringify(c.els.voiceStatus.textContent));

  // No note: the ordinary lines are unchanged.
  const d = sandbox();
  d.call({ speaking: false, mic: true, armed: false, sending: false, note: "" });
  check("listening line is unchanged with no note", d.els.voiceStatus.textContent === "Listening — speak, then pause.", JSON.stringify(d.els.voiceStatus.textContent));

  const e = sandbox();
  e.call({ speaking: false, mic: false, armed: false, sending: false, note: "" });
  check("idle with no note hides the status line", e.els.voiceStatus.textContent === "" && e.els.voiceStatus.classes.hidden === true, JSON.stringify(e.els.voiceStatus.textContent));
}

// ── 3. The failure paths end the session and keep their words ────────────
check("listenFailed() exists", /function listenFailed\(msg\) \{/.test(talk));
check("micErrorText() exists", /function micErrorText\(e\) \{/.test(talk));
check("listenFailed() clears the listen intent", /function listenFailed\(msg\) \{[\s\S]*?saveListenPref\(false\);[\s\S]*?\}/.test(talk));
check("listenFailed() goes idle", /function listenFailed\(msg\) \{[\s\S]*?voice\.mic = false;[\s\S]*?\}/.test(talk));
check("the capture path reports a mic that will not open", /\.catch\(function \(e\) \{ listenFailed\(micErrorText\(e\)\); \}\);/.test(talk));
check("the recorder path reports a mic that will not open", /\.catch\(function \(e\) \{\n {10}listenFailed\(micErrorText\(e\)\);/.test(talk));
check("no empty catch is left on getUserMedia", !/\.catch\(function \(\) \{\}\);\n {4}\}\n\n {4}\/\/ The clip as WAV/.test(talk));
check("a denied permission ends the session", /err === "not-allowed"[\s\S]{0,200}listenFailed\(/.test(talk));
check("audio-capture (no device) ends the session", /err === "audio-capture"[\s\S]{0,300}listenFailed\(/.test(talk));
check("an unreachable transcriber ends the session", /listenFailed\("Couldn't reach the transcriber — check the connection\."\)/.test(talk));
check("a refused clip ends the session", /listenFailed\(\(data && data\.error\) \|\| "Couldn't transcribe that — try again\."\)/.test(talk));
check("hearing words again clears the note", /function bzSpeechHeard\(\) \{[\s\S]{0,160}voice\.note = "";/.test(talk));
check("the page still never uses speechSynthesis", !/speechSynthesis/.test(talk));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
