#!/usr/bin/env node
// M-13 (#20328 item 5): a signed-in ~27s dictation came back missing its FIRST
// stretch — the opening "I run a small bakery on the corner of Maple Street …
// sourdough, rye bread, and cinnamon rolls." vanished while the ending through
// Monday survived. This test drives the REAL dictation path out of talk.html,
// not direct dictFinal/dictLive calls.
//
//   node scripts/test-sweep-m13-first-stretch.mjs [path-to-talk.html]
//
// REAL ROOT CAUSE (proven here by replaying the real recogniser handoff):
// A two-stretch dictation on the SpeechRecognition lane shows the opening as
// LIVE words first (rec.onresult → dictLive). When that stretch's window
// finalises, rec.onresult calls dictLive AGAIN with the final's empty
// transcript — and on main dictLive(id, "") OVERWROTE seg.text with "", which
// threw the opening words that were already on the box right back off it. The
// next window's startListening then settles the first stretch (dictCloseStale)
// empty, so only the second stretch's words ("…through Monday") survived. That
// is the recorded shape. The fix removes both wipe points: dictLive(id, "")
// no longer blanks a stretch that already shows words (M-13), and
// dictFinal(id, "") no longer settles a stretch empty while its words stand.
//
// Earlier drafts of this PR blamed dictFinal/dictLive blanking as seen from
// direct calls. The first-pass fix did not drive the real path, and a reviewer
// (buzzygrok) correctly flagged it: sendForTranscription (the RECORDER lane)
// already does "if (!text && fallback) text = fallback", so live words survive
// there WITHOUT any code change — meaning the recorder lane is not where the
// beginning is lost. Two checks here pin that down with evidence:
//
//   1) RECORDER lane, real finishRecording → sendForTranscription: we record
//      the audio bytes that each stretch actually hands to /transcribe and
//      assert stretch 1's full clip reaches the request (it is NOT dropped at
//      the split), and that the opening survives when that audio transcribes.
//      This shows the recorder lane retains stretch 1 and is NOT the M-13 site.
//
//   2) SPEECH-RECOGNITION lane, real startListening → rec.onresult → real
//      dictLive: the recogniser shows the opening live, then its empty final
//      (rec.onresult calls dictLive(id, "")). This is where the
//      opening is actually lost on main, and the fix keeps it. RED on the
//      pre-fix talk.html, GREEN on the fixed one.
//
// Hermetic: slices the real functions out of talk.html and runs them in a node
// `vm` with stubbed SpeechRecognition / box / fetch, the same way
// scripts/test-talk-box.mjs and scripts/test-talk-opener-first.mjs run
// talk.html's inline JS.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file = process.argv[2] || path.join(root, "public/buzzy/talk.html");
const source = readFileSync(file, "utf8");

const fn = (name) => {
  const m = source.match(new RegExp(`    (?:async )?function ${name}\\([^]*?\\n    }`));
  if (!m) throw new Error(`missing function ${name}() in ${file}`);
  return m[0];
};
const dictBlock = (() => {
  const a = source.indexOf("    var dict = newChatDraft();");
  const b = source.indexOf("    // Is anything said still on its way into the box?");
  if (a < 0 || b < a) throw new Error(`cannot find the dictation box block in ${file}`);
  return source.slice(a, b);
})();

let failed = 0;
let passed = 0;
const check = (name, ok, detail) => {
  if (ok) {
    passed++;
    console.log("ok   " + name);
  } else {
    failed++;
    console.log("FAIL " + name + (detail ? " — " + detail : ""));
  }
};

const OPENING =
  "I run a small bakery on the corner of Maple Street. We open at six in the morning and close at three in the afternoon. Every day we bake sourdough, rye bread, and cinnamon rolls.";
const ENDING = "We close later each day and finish the week's orders, through Monday.";

const tick = () => new Promise((r) => setImmediate(r));

// ── 1. RECORDER lane: real finishRecording → real sendForTranscription ─────
// Every /transcribe request's audio body is recorded (byte count). With NO
// live words and each clip's transcription returning that clip's words, the
// opening of stretch 1 must reach the request and both stretches must join.
{
  const box = { value: "", readOnly: false, scrollTop: 0, scrollHeight: 0 };
  const sent = []; // every non-partial /transcribe body, in order
  const ctx = makeCommonCtx(box, { onTranscribe: (n) => (n === 1 ? OPENING : ENDING) }, sent, () => {});
  Object.assign(ctx, {
    rearmListening: () => {}, srAvailable: () => false, asrQueryString: () => "",
  });
  vm.createContext(ctx);
  vm.runInContext(
    [
      "var REC_RATE = 16000, LIVE_EVERY_MS = 1200, LIVE_MIN_MS = 700;",
      fn("clearVoiceNote"), fn("brandName"), fn("jobNameFix"),
      fn("downsampleTo16k"), fn("encodeWav"), fn("polishSamples"),
      fn("setLastTurn"), fn("freezeMoment"), fn("finishRecording"),
      fn("sendForTranscription"), dictBlock,
    ].join("\n"),
    ctx,
  );

  // Two stretches exactly as startRecording's 15s-max-split commits them: the
  // first recState owns uttId 1 (the opening), the second owns uttId 2 (the
  // ending). finishRecording builds the WAV from the stretch's chunks and calls
  // the REAL sendForTranscription. No live words are shown (partials empty).
  endRecorderStretch(ctx, box, 1, Utf8SpeechSamples());
  await tick(); // stretch 1's transcription lands
  endRecorderStretch(ctx, box, 2, Utf8SpeechSamples());
  await tick();

  const stretch1 = sent.find((s) => s.n === 1);
  const stretch2 = sent.find((s) => s.n === 2);
  const out = box.value;
  check(
    "recorder lane: two audio clips reach /transcribe (one per stretch)",
    sent.length === 2 && stretch1 && stretch2,
    JSON.stringify(sent.map((s) => s.bytes)),
  );
  check(
    "recorder lane: stretch 1's full clip (not truncated/cleared) reaches the request",
    !!stretch1 && stretch1.bytes > 300000,
    "bytes " + (stretch1 && stretch1.bytes),
  );
  check(
    "recorder lane: stretch 1's opening survives with NO live words",
    out.includes("I run a small bakery on the corner of Maple Street") &&
      out.includes("sourdough, rye bread, and cinnamon rolls"),
    JSON.stringify(out),
  );
  check(
    "recorder lane: both stretches read as one piece (opening before ending)",
    out.includes("through Monday") && out.indexOf("small bakery") < out.indexOf("through Monday"),
    JSON.stringify(out),
  );
}

// ── 2. SPEECH-RECOGNITION lane (the path M-13 actually uses) ────────────────
// Real startListening wires a recogniser whose rec.onresult calls the REAL
// dictLive as live words arrive, then the REAL sendHeardTurn once the speech
// window finalises. On the first stretch the recogniser shows the OPENING
// live, then its FINAL carries no words. rec.onresult calls dictLive(id, "")
// with that empty transcript — and on main that is a DELETION: it blanks the
// opening the live lane already put on the box. dictCloseStale (at the next
// window) then settles the first stretch empty, so only the ending survives:
// the recorded "lost the beginning, kept the ending" shape. The fix stops
// dictLive(id,"") and dictFinal(id,"") from erasing words already shown.
{
  const box = { value: "", readOnly: false, scrollTop: 0, scrollHeight: 0 };
  const sent = [];
  const ctx = makeCommonCtx(box, { onTranscribe: () => ENDING }, sent, () => {});
  Object.assign(ctx, {
    startCapture: () => {}, paintVoice: () => {}, freezeMoment: () => {},
    finishCapture: () => new Uint8Array([76, 73, 86, 69]), // a wav that "measured speech"
    asrQueryString: () => "",
  });
  ctx.window.SpeechRecognition = class {
    start() {} stop() {}
  };
  vm.createContext(ctx);
  vm.runInContext(
    [
      "var REC_RATE = 16000, LIVE_EVERY_MS = 1200, LIVE_MIN_MS = 700;",
      fn("clearVoiceNote"), fn("brandName"), fn("jobNameFix"), fn("srAvailable"),
      fn("startListening"), fn("sendHeardTurn"), fn("submitHeard"), dictBlock,
    ].join("\n"),
    ctx,
  );

  // real startListening creates the first recogniser window (uttId 1) and its
  // real rec.onresult / sendHeardTurn callbacks.
  vm.runInContext("startListening();", ctx);
  const rec = ctx.voice.rec;

  // Stretch 1: the recogniser shows the opening as live words (what the user
  // sees while speaking)...
  rec.onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: OPENING } }] });
  check(
    "SR lane: the opening's live words are on the box while the person speaks",
    box.value.includes("I run a small bakery on the corner of Maple Street"),
    JSON.stringify(box.value),
  );
  // ...then its FINAL carries nothing. rec.onresult calls dictLive(id, "") with
  // that empty transcript. On main this empties the opening; it must not.
  rec.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "" } }] });
  // The window ends; the next window takes over (its startListening settles the
  // first stretch via dictCloseStale).
  ctx.voice.rec = null;
  vm.runInContext("startListening();", ctx);
  const newRec = ctx.voice.rec;
  // Stretch 2: the recogniser shows the ending live, finalises normally, and
  // its clip transcribes the ending through Monday.
  newRec.onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: ENDING } }] });
  newRec.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: ENDING } }] });
  await tick(); // stretch 2's sendHeardTurn /transcribe resolves

  const out = box.value;
  check(
    "SR lane: the FIRST stretch's empty final does not wipe its opening",
    out.includes("I run a small bakery on the corner of Maple Street") &&
      out.includes("sourdough, rye bread, and cinnamon rolls"),
    JSON.stringify(out),
  );
  check(
    "SR lane: both stretches survive, opening before the ending through Monday",
    out.includes("through Monday") && out.indexOf("small bakery") < out.indexOf("through Monday"),
    JSON.stringify(out),
  );
  check(
    "SR lane: stretch 2's clip reached /transcribe",
    sent.length === 1 && sent[0].partial === false,
    JSON.stringify(sent),
  );
}

console.log(
  failed ? `FAIL — the first stretch is lost (${failed} check(s) failed, ${passed} passed)` :
    `PASS — the first stretch survives on the real dictation path (${passed} checks)`,
);
process.exit(failed ? 1 : 0);

// ── shared harness helpers ─────────────────────────────────────────────────
function makeCommonCtx(box, { onTranscribe }, sent, liveTranscribe) {
  let seq = 0;
  const ctx = {
    console, Promise, Map, Set, ArrayBuffer, DataView, Blob, Float32Array, Uint8Array,
    setImmediate, Date, Math, JSON, Object, String, Number, RegExp, Error,
    document: { getElementById: (id) => (id === "chatInput" ? box : null) },
    window: { BeeZillaWhiteboard: null, BeeZillaAgents: null, scrollTo() {}, dispatchEvent() {} },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    location: { search: "" },
    navigator: { mediaDevices: {} },
    AbortSignal: { timeout: () => undefined },
    performance: { now: () => Date.now() },
    bzFreezeView() {}, paintVoice() {}, clearVoiceNote() {}, stageNote() {}, saveListenPref() {},
    saveVoicePref() {}, stopSpeaking() {}, releaseMic() {}, stopListening() {},
    setAvatarState() {}, dropCapture() {}, bzSpeechHeard() {}, listenFailed() {},
    bzJobUrl() {}, closeSessionsDrawer() {}, showChatScreen() {}, renderPaper() {},
    activeCompanyId: () => null, sendNow() {}, advanceChatEpoch() {}, notifyChatDrafts() {},
    setTimeout: (f) => f(), clearTimeout() {},
    fetch: async (url, init) => {
      const isPartial = String(url).indexOf("partial=1") >= 0;
      const n = ++seq;
      const bytes = init && init.body
        ? (init.body.byteLength != null ? init.body.byteLength : init.body.size)
        : 0;
      sent.push({ n, partial: isPartial, bytes });
      const text = isPartial
        ? String(liveTranscribe(n))
        : String(onTranscribe(n));
      return { ok: true, json: async () => ({ ok: true, text }) };
    },
  };
  ctx.chatState = { jobId: null, jobContext: null, messages: [], boundCompanyId: "co" };
  ctx.voice = {
    mic: true, sending: false, speaking: false, uttId: 0, uttSeq: 0, rec: null, asr: "browser",
    lastPreRollMs: 0, lastPreRollSamples: 0, lastPreRollWhy: null, lastHead: null,
    aec: null, lastRingMs: 0, lastRingProfile: null, lastRingZero: null, lastRingPeak: null,
    probeLast: null, bargeClip: false, bargeWasClip: false, bargeSent: false, textClaim: false,
  };
  ctx.capState = null;
  ctx.recState = null;
  ctx.bzAgent = null;
  ctx.paperLoad = 0;
  ctx.pendingExecute = false;
  ctx.pendingChoice = null;
  return ctx;
}

// A stretch of "speech": ~11s of mid-level tone starting nonzero so polishSamples
// keeps it (SHRT speech that survives the leading-silence trim).
function Utf8SpeechSamples() {
  const n = 16000 * 11;
  const c = new Float32Array(n);
  for (let i = 0; i < n; i++) c[i] = 0.3 * Math.sin((i / 800) * Math.PI) * (0.5 + 0.5 * Math.sin(i / 4000));
  return c;
}

// Commit one recorder-lane stretch through the REAL finishRecording(), exactly
// as startRecording's 15s split does: the current recState (which owns uttId)
// whose chunks hold this stretch's audio becomes the clip passed to
// sendForTranscription.
function endRecorderStretch(ctx, box, uttId, samples) {
  ctx.voice.uttId = uttId;
  ctx.voice.uttSeq = Math.max(ctx.voice.uttSeq || 0, uttId);
  ctx.recState = { uttId, rate: 16000, speechSeen: true, quietSince: 0, chunks: [samples] };
  vm.runInContext(`dictOwners.set(${uttId}, dict); finishRecording();`, ctx);
  void box;
}
