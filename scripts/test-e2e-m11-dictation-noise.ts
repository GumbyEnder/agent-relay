#!/usr/bin/env tsx
/**
 * M-11 (Daily E2E #21141): loud-noise dictation hallucinations.
 *
 * The E2E played a loud noise clip (~0.15 RMS non-speech) through the dictation
 * lane: the transcriber answered with a stock noise-hallucination ("I'm going
 * to be a little bit late." / "I'm going to be a star.") which reached the
 * composer and auto-sent. Expected: the composer stays EMPTY and nothing is
 * sent — while real (even quiet) speech passes unchanged.
 *
 * The gate is a pure function (public/buzzy/dictation-guard.js): a rejection
 * needs BOTH a stock hallucination phrase AND noise-like clip energy. The
 * clip's own frame-RMS stats decide — measured separation (16 kHz, 20 ms
 * frames, synthetic fixtures): white noise crest 1.06 / cv 0.03, pink noise
 * crest 1.64 / cv 0.24 (1 s clip: crest 2.38 — short clips inflate crest, so
 * the flat-envelope vote carries it), modulated noise crest 1.90, vs speech
 * crest 2.14-2.57 / cv 0.63-0.95. Real speech is never flat.
 *
 * Two layers of proof:
 *   1. the pure function directly (phrase x energy matrix);
 *   2. the page's actual dictation lane (talk.html sendForTranscription) in a
 *      vm sandbox with a mocked transcriber and a mocked send spy — the
 *      test-sweep-talk-dictation-drafts pattern.
 *
 * No network, no model, no browser.
 *
 *   npx tsx scripts/test-e2e-m11-dictation-noise.ts
 */
import { readFileSync } from "node:fs";
import vm from "node:vm";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

// ── load the guard module (plain script: the page and this test share one copy)
const guardUrl = new URL("../public/buzzy/dictation-guard.js", import.meta.url);
const guardSrc = (() => {
  try {
    return readFileSync(guardUrl, "utf8");
  } catch {
    return "";
  }
})();
const guard: Record<string, unknown> = {};
if (guardSrc) {
  try {
    vm.createContext(guard);
    vm.runInContext(guardSrc, guard);
  } catch (err) {
    console.log(`FAIL  dictation-guard.js parses  — ${(err as Error).message}`);
    failures++;
  }
}
type ClipStats = { rms: number; peakRms: number; durationMs: number; envelope: { cv: number; p90p10: number } };
const shouldAccept = guard.shouldAcceptDictationTranscript as
  | ((input: { text: string } & ClipStats) => boolean)
  | undefined;
const clipStatsFn = guard.dictationClipStats as ((samples: Float32Array, sampleRate: number) => ClipStats) | undefined;

check("dictation-guard.js exists and exposes shouldAcceptDictationTranscript", typeof shouldAccept === "function", guardSrc ? "module loaded but function missing" : "file not found");
check("dictation-guard.js exposes dictationClipStats", typeof clipStatsFn === "function", "stats helper missing");

/** Every pure check routes through here so a missing module fails loudly, not silently. */
function pureCheck(name: string, fn: () => unknown, detail = "") {
  if (typeof shouldAccept !== "function") {
    check(name, false, "dictation-guard.js missing or incomplete");
    return;
  }
  check(name, fn(), detail);
}

const NOISE: ClipStats = { rms: 0.15, peakRms: 0.16, durationMs: 3000, envelope: { cv: 0.05, p90p10: 1.1 } };
const SPEECH: ClipStats = { rms: 0.07, peakRms: 0.18, durationMs: 2000, envelope: { cv: 0.95, p90p10: 38.5 } };
const SILENCE: ClipStats = { rms: 0.001, peakRms: 0.0012, durationMs: 2000, envelope: { cv: 0.01, p90p10: 1.0 } };
const accept = (text: string, stats: ClipStats) => shouldAccept!({ text, ...stats });

// ── 1. stock noise-hallucinations on noise-like clips are rejected ──────────
pureCheck("stock 'I'm going to be a little bit late.' on flat loud noise is rejected", () => accept("I'm going to be a little bit late.", NOISE) === false);
pureCheck("stock 'I'm going to be a star.' on noise is rejected", () => accept("I'm going to be a star.", NOISE) === false);
pureCheck("lone 'Thank you.' on noise is rejected", () => accept("Thank you.", NOISE) === false);
pureCheck("'Thanks for watching!' on noise is rejected", () => accept("Thanks for watching!", NOISE) === false);
pureCheck("trailing punctuation and surrounding quotes do not dodge the list", () => accept('"Thank you."', NOISE) === false && accept("I\u2019m going to be a little bit late.", NOISE) === false);
pureCheck("stock phrase on digital silence is rejected", () => accept("Thank you.", SILENCE) === false);
pureCheck("stock phrase spoken impossibly fast (8 words in 400 ms) is rejected", () => accept("I'm going to be a little bit late.", { rms: 0.3, peakRms: 0.9, durationMs: 400, envelope: { cv: 0.5, p90p10: 3 } }) === false);

// ── 2. subtitle/credit artifacts are rejected on ANY clip ───────────────────
pureCheck("subtitle credit 'Subtitles by Amara.org' rejected even on speech-like energy", () => accept("Subtitles by Amara.org", SPEECH) === false);
pureCheck("'Please like and subscribe!' rejected even on speech-like energy", () => accept("Please like and subscribe!", SPEECH) === false);
pureCheck("'[music]' rejected", () => accept("[music]", NOISE) === false);

// ── 3. real words are never rejected (conservative by design) ───────────────
pureCheck("real words pass even on a noisy clip", () => accept("The invoice total is $500", NOISE) === true);
pureCheck("a stock sentence embedded in real words passes", () => accept("I'm going to be a little bit late, but I made it on time.", NOISE) === true);
pureCheck("'thank you' inside a real sentence passes on noise", () => accept("thank you for the invoice, K-106 is kept", NOISE) === true);

// ── 4. real quiet speech is protected: the same sentence on speech energy ───
pureCheck("the same stock sentence on speech-like energy is KEPT (quiet speech is never lost)", () => accept("I'm going to be a little bit late.", SPEECH) === true);
pureCheck("'Thank you.' said over real speech is KEPT", () => accept("Thank you.", SPEECH) === true);
pureCheck("quiet speech (crest 2.14, cv 0.63) is not mistaken for noise", () => accept("Thanks for watching!", { rms: 0.011, peakRms: 0.024, durationMs: 2000, envelope: { cv: 0.63, p90p10: 4.9 } }) === true);

// ── 5. empty transcript and unmeasurable clips ──────────────────────────────
pureCheck("empty transcript is not a rejection (nothing to gate)", () => accept("", NOISE) === true);
pureCheck("unmeasurable clip (rms -1): stock sentence is kept, artifact is not", () => accept("I'm going to be a little bit late.", { rms: -1, peakRms: -1, durationMs: 0, envelope: { cv: 0, p90p10: 0 } }) === true && accept("Subtitles by Amara.org", { rms: -1, peakRms: -1, durationMs: 0, envelope: { cv: 0, p90p10: 0 } }) === false);

// ── 6. the stats helper measures what the decision needs ────────────────────
let seed = 123456789;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
function whiteNoise(seconds: number, amp = 0.2): Float32Array {
  const n = Math.round(seconds * 16000);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (rand() * 2 - 1) * amp;
  return out;
}
function speechLike(seconds: number, amp = 0.4): Float32Array {
  const n = Math.round(seconds * 16000);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / 16000;
    const phase = t % 0.25;
    const burst = phase < 0.15 ? Math.sin((Math.PI * phase) / 0.15) : 0;
    out[i] = burst * amp * (0.55 + 0.45 * Math.sin(2 * Math.PI * 180 * t)) * Math.sin(2 * Math.PI * 160 * t) + (rand() * 2 - 1) * 0.008;
  }
  return out;
}
if (typeof clipStatsFn === "function") {
  const noiseStats = clipStatsFn(whiteNoise(2), 16000);
  check(
    "white noise measures flat (crest < 2.0, cv <= 0.3)",
    noiseStats && noiseStats.peakRms / Math.max(noiseStats.rms, 1e-6) < 2.0 && noiseStats.envelope.cv <= 0.3,
    JSON.stringify(noiseStats),
  );
  const speechStats = clipStatsFn(speechLike(2), 16000);
  check(
    "speech-like audio measures with dynamics (crest >= 2.0, cv > 0.3)",
    speechStats && speechStats.peakRms / Math.max(speechStats.rms, 1e-6) >= 2.0 && speechStats.envelope.cv > 0.3,
    JSON.stringify(speechStats),
  );
  const silenceStats = clipStatsFn(new Float32Array(32000), 16000);
  check("silence measures rms 0 without NaN", silenceStats && silenceStats.rms === 0 && Number.isFinite(silenceStats.envelope.cv), JSON.stringify(silenceStats));
  const shortNoise = clipStatsFn(whiteNoise(0.5), 16000);
  check(
    "a short (0.5 s) noise clip is still measured",
    shortNoise && shortNoise.durationMs === 500 && shortNoise.peakRms / Math.max(shortNoise.rms, 1e-6) < 2.0,
    JSON.stringify(shortNoise),
  );
} else {
  check("stats helper checks skipped — dictationClipStats missing", false, "module missing");
}

// ── 7. the page's dictation lane: composer stays empty, send spy silent ─────
const talkSource = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
const section = (start: string, end: string) =>
  talkSource.slice(talkSource.indexOf(start), talkSource.indexOf(end, talkSource.indexOf(start)));
const fnSrc = (name: string) => {
  const m = talkSource.match(new RegExp(`    (?:async )?function ${name}\\([^]*?\\n    }`));
  return m ? m[0] : null;
};

function sandbox() {
  const box = { value: "", readOnly: false, focus() {} };
  const empty = { closest() { return null; }, remove() {}, classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } } };
  const nodes: Record<string, typeof box | typeof empty> = { chatInput: box };
  const requests: Array<{ resolve: (v: unknown) => void; reject: (e: unknown) => void }> = [];
  const sends: string[] = [];
  const timers: Array<() => void> = [];
  const c: Record<string, unknown> = vm.createContext({
    console, Promise, Map, Set, AbortSignal,
    chatEpoch: 0, chatState: { sessionId: "s1", jobId: null, messages: [], boundCompanyId: "co" },
    pendingExecute: false, pendingChoice: null,
    voice: { mic: false, sending: false, uttId: 1 }, recState: null, capState: null,
    bzAgent: null, paperLoad: 0,
    document: { getElementById: (id: string) => nodes[id] || empty, querySelector() { return null; } },
    window: {}, localStorage: { removeItem() {}, setItem() {} },
    setTimeout: (f: () => void) => { timers.push(f); }, clearInterval() {},
    bzFreezeView() {}, paintVoice() {}, rearmListening() {}, quietWindow() {},
    dropCapture() {}, stopSpeaking() {}, resetContextMeter() {}, renderPaper() {},
    bzJobUrl() {}, resetDraftGate() {}, setChatMascot() {}, renderChatMessages() {},
    updateChrome() {}, renderSlotChecklist() {}, setBackVisible() {},
    welcomeMessage: () => "Hello", brandName: (s: string) => s, jobNameFix: (s: string) => s, asrQueryString: () => "",
    listenFailed: (s: string) => { (c.voice as { note?: string }).note = s; },
    sendChatMessage: () => { sends.push(box.value); box.value = ""; },
    performance, activeCompanyId: () => "co", syncAgentFor() {}, closeSessionsDrawer() {},
    showChatScreen() {}, loadCompanyPaper() {}, sessionsError: (s: string) => { throw Error(s); },
    fetch: () => new Promise((resolve, reject) => requests.push({ resolve, reject })),
  });
  // The guard is a plain script on the page — the sandbox gets the same copy.
  if (guardSrc) vm.runInContext(guardSrc, c);
  vm.runInContext(section("    var dict =", "    function toggleMic()"), c);
  vm.runInContext(section("    let openSeq = 0;", "    function renameSession("), c);
  for (const name of ["clearVoiceNote", "advanceChatEpoch", "newChatNow", "sendForTranscription", "applyChatCompany", "dictationAccepted"]) {
    const src = fnSrc(name);
    if (src) vm.runInContext(src, c);
  }
  const answer = async (text: string) => {
    const queued = requests.shift();
    queued?.resolve({ ok: true, json: async () => ({ ok: true, text }) });
    for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
  };
  return { c: c as never as Record<string, any>, box, requests, sends, timers, answer };
}

type Lane = ReturnType<typeof sandbox>;

async function transcriptionLane(stats: ClipStats | null, serverText: string, pendingSend: boolean): Promise<Lane> {
  const h = sandbox();
  if (stats) h.c.lastClipStats = stats;
  h.c.sendForTranscription({}, 1, "");
  if (pendingSend) h.c.sendFromBox();
  await h.answer(serverText);
  return h;
}

const NOISE_SENTENCE = "I'm going to be a little bit late.";
{
  // Noise + a pending auto-send: the hallucination must be neither shown nor sent.
  const h = await transcriptionLane(NOISE, NOISE_SENTENCE, true);
  check("loud-noise hallucination never reaches the composer", h.box.value === "", JSON.stringify(h.box.value));
  check("loud-noise hallucination is never auto-sent (send spy silent)", h.sends.length === 0, JSON.stringify(h.sends));
}
{
  // Noise, no pending send: the hallucination must not even reach the box.
  const h = await transcriptionLane(NOISE, NOISE_SENTENCE, false);
  check("loud-noise hallucination stays out of the composer even with no pending send", h.box.value === "", JSON.stringify(h.box.value));
}
{
  const h = await transcriptionLane(SPEECH, "The invoice total is $500", false);
  check("real dictated words still reach the composer", h.box.value === "The invoice total is $500", JSON.stringify(h.box.value));
  h.c.sendFromBox();
  check("real dictated words still send when the person sends", h.sends.length === 1 && h.sends[0] === "The invoice total is $500", JSON.stringify(h.sends));
}
{
  const h = await transcriptionLane(SPEECH, NOISE_SENTENCE, false);
  check("the same sentence over real speech is kept in the box (quiet speech survives the lane)", h.box.value === NOISE_SENTENCE, JSON.stringify(h.box.value));
}
{
  // No clip measured (the recogniser's words alone): the fallback must survive —
  // the gate fails open when there is no energy to check against.
  const h = sandbox();
  h.c.sendForTranscription({}, 1, "live guess");
  await h.answer("");
  check("with no clip measured the live fallback is still kept (fail open)", h.box.value === "live guess", JSON.stringify(h.box.value));
}

// ── 8. the server mirror (asr.ts) rejects the same hallucinations ────────────
// The page gate is the primary fix; the server applies the same rule so every
// client is covered. Mocked gateway: the "model" answers with the stock
// sentence, as it does on the E2E's noise clip.
{
  process.env.BZ_CHAT_KEY = "synthetic";
  process.env.BZ_CHAT_BASE_URL = "https://fixture.invalid";
  let modelCalls = 0;
  let mockReply = NOISE_SENTENCE;
  (globalThis as { fetch: unknown }).fetch = (async () => {
    modelCalls++;
    return Response.json({ choices: [{ message: { content: mockReply } }] });
  }) as unknown as typeof fetch;
  const asr = await import("../src/lib/buzzy/asr");

  function makeWav(samples: Float32Array, sampleRate = 16000): Uint8Array {
    const n = samples.length;
    const buf = new ArrayBuffer(44 + n * 2);
    const dv = new DataView(buf);
    const putStr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
    putStr(0, "RIFF"); dv.setUint32(4, 36 + n * 2, true); putStr(8, "WAVE");
    putStr(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
    dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
    putStr(36, "data"); dv.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) dv.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i]!)) * 32767), true);
    return new Uint8Array(buf);
  }
  let pseed = 987654321;
  const prand = () => { pseed = (pseed * 1664525 + 1013904223) >>> 0; return pseed / 4294967296; };
  function pinkNoise(seconds: number, amp = 0.25): Float32Array {
    const n = Math.round(seconds * 16000);
    const out = new Float32Array(n);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < n; i++) {
      const w = prand() * 2 - 1;
      b0 = 0.99765 * b0 + w * 0.099046;
      b1 = 0.963 * b1 + w * 0.2965164;
      b2 = 0.57 * b2 + w * 1.0526913;
      out[i] = (b0 + b1 + b2 + w * 0.1848) * amp;
    }
    return out;
  }

  // A 1.0 s pink-noise clip: under the stationary gate's 1.5 s floor, so it
  // reaches the model — whose crest (2.38) would dodge a crest-only check, but
  // whose flat envelope (cv 0.26, p90/p10 1.63) does not.
  const shortNoiseWav = makeWav(pinkNoise(1.0));
  modelCalls = 0;
  const rejected = await asr.transcribeAudio(shortNoiseWav, "wav", []);
  check(
    "server: stock hallucination on a short (1 s) noise clip that slips past the 1.5 s gate is rejected",
    rejected.text === "" && modelCalls === 1,
    `text=${JSON.stringify(rejected.text)} modelCalls=${modelCalls}`,
  );

  const speechWav = makeWav(speechLike(2.0));
  mockReply = "The invoice total is $500";
  const realWords = await asr.transcribeAudio(speechWav, "wav", []);
  check("server: real words on speech-like audio are kept", realWords.text === "The invoice total is $500", JSON.stringify(realWords.text));

  mockReply = NOISE_SENTENCE;
  const spokenSentence = await asr.transcribeAudio(speechWav, "wav", []);
  check("server: the same stock sentence on speech-like audio is kept (quiet speech survives)", spokenSentence.text === NOISE_SENTENCE, JSON.stringify(spokenSentence.text));

  const stats = asr.wavClipStats(shortNoiseWav);
  check(
    "server: wavClipStats measures the 1 s noise clip (no 1.5 s floor)",
    stats !== null && stats.durationMs === 1000 && stats.envelope.cv <= 0.3,
    JSON.stringify(stats),
  );
  check("server: wavClipStats returns null for non-audio bytes", asr.wavClipStats(new Uint8Array([1, 2, 3, 4])) === null);
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall M-11 dictation-noise checks passed");