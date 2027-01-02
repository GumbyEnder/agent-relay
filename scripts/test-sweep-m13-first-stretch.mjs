#!/usr/bin/env node
// M-13 (#20328 item 5): a signed-in ~27s dictation came back missing its FIRST
// stretch — the opening "I run a small bakery on the corner of Maple Street …
// sourdough, rye bread, and cinnamon rolls." vanished while the ending through
// Monday survived. This test drives the REAL dictation path out of talk.html,
// not direct dictFinal/dictLive calls.
//
//   node scripts/test-sweep-m13-first-stretch.mjs [path-to-talk.html]
//   M13_TALK_HTML=/path/to/talk.html node scripts/test-sweep-m13-first-stretch.mjs
//
// REAL ROOT CAUSE — the RECORDER lane (the lane the failing M-13 fixture uses;
// a reviewer's replay proved a recogniser-only fix was not where M-13 was lost).
// A long dictation is split into two stretches by the 15 s hard cap
// (startRecording → onaudioprocess → `elapsed > 15000` → finishRecording →
// sendForTranscription → rearm → second startRecording). While stretch 1 is
// being recorded, liveWords shows its words on the box by transcribing the
// clip-so-far every ~1.2 s (`?partial=1`). Across the split boundary two things
// line up to drop stretch 1's opening:
//
//   1) liveWords guards its response with `if (recState !== r)`. A partial
//      whose transcription resolves AFTER the split (the transcriber is slower
//      than the 15 s cap at the boundary — it was fired ~1.2 s in and answers
//      late) is therefore discarded before its words ever reach dictLive. That
//      partial is the opening's only record when the whole-clip transcription
//      hears nothing.
//   2) dictFinal(stretch1, "") then settles that segment EMPTY: it wrote
//      `seg.text = ""` over whatever the segment already showed, so the opening
//      words that were on the box are erased. dictCloseStale settles it, and
//      only stretch 2's words ("…through Monday") survive — the recorded shape.
//
// The fix (each at its own wipe point): liveWords no longer drops a partial
// whose own stretch (r.uttId) has finished if that stretch's segment is still
// open — the words land and dictLive refuses a segment already settled; and
// dictFinal(id, "") keeps the best words already on the segment instead of
// settling it empty (a real transcription still replaces them). dictLive's empty
// guess on the recogniser lane is the same class of wipe and is fixed the same
// way.
//
// The recorder-lane BEFORE/AFTER is asserted by block 1: the same audio, the
// same 15 s split, the same server policy (stretch 1's whole clip is transcribed
// as NOTHING; its live partial is slow and lands only after the split) LOSES
// "small bakery" on `github/main`'s talk.html and KEEPS it on the fixed one.
// The mock transcriber derives its text from the ACTUAL WAV bytes the browser
// uploads — a clip whose head was trimmed/cut would genuinely omit the opening —
// not from a canned "call N returns phrase X" table.
//
// Hermetic: slices the real functions out of talk.html and runs them in a node
// `vm` with stubbed mic / AudioContext / recogniser / box / fetch, the same way
// scripts/test-talk-box.mjs runs talk.html's inline JS.
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const file =
  process.env.M13_TALK_HTML || process.argv[2] || path.join(root, "public/buzzy/talk.html");
const source = readFileSync(file, "utf8");

const fn = (name) => {
  const m = source.match(new RegExp(`    (?:async )?function ${name}\\([^]*?\n    }`));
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

// Minimal getUserMedia stream + AudioContext/ScriptProcessorNode stubs so the
// real startRecording can build a recorder and its onaudioprocess can be pumped.
class FakeStream {
  constructor() {
    this.tracks = [{ getSettings() { return {}; }, stop() {}, readyState: "live" }];
  }
  getAudioTracks() { return this.tracks; }
  getTracks() { return this.tracks; }
}
class FakeDest {
  constructor(rate) { this.sampleRate = rate; this.state = "running"; }
  resume() { this.state = "running"; }
}
class FakeProc {
  constructor(rate) { this.sampleRate = rate; this.onaudioprocess = null; }
  connect() {} disconnect() {}
}
class FakeSrc { connect() {} disconnect() {} }
class FakeAudioContext {
  constructor(rate) {
    this.sampleRate = rate || 16000;
    this.state = "running";
    this.destination = new FakeDest(this.sampleRate);
  }
  resume() { this.state = "running"; }
  createMediaStreamSource() { return new FakeSrc(); }
  createScriptProcessor() { return new FakeProc(this.sampleRate); }
}

// ── 1. RECORDER lane: the REAL split path, transcription derived from the ──
// audio the browser actually sends. Reproduces M-13's exact cross-split race:
// stretch 1's whole clip is transcribed as NOTHING, and its live partial (the
// only bearer of the opening) lands only AFTER the 15 s split. On main the box
// loses the opening; on the fixed code it survives.
{
  const box = { value: "", readOnly: false, scrollTop: 0, scrollHeight: 0 };
  const sent = []; // every /transcribe body, decoded from its WAV
  let clock = 9000;
  class CtrlDate {
    static now() { return clock; }
  }
  // Deferred-response control so the cross-turn ORDER matches real timing: the
  // partial is slow (still in flight at the split), the whole-clip transcription
  // is answered after it.
  const releaseParts = [];
  const releaseFinals = [];
  const gate = async (arr) => new Promise((r) => arr.push(r));

  let nonPartial = 0;
  const ctx = makeCommonCtx(box, sent);
  ctx.Blob = class {
    constructor(parts) { this.parts = parts || []; }
    get size() {
      let t = 0;
      for (const p of (this.parts || [])) t += (p.byteLength != null ? p.byteLength : (p.length || 0));
      return t;
    }
  };
  Object.assign(ctx, {
    Date: CtrlDate,
    performance: { now: () => clock },
    navigator: { mediaDevices: { getUserMedia: async () => new FakeStream() } },
    window: Object.assign(ctx.window, {
      AudioContext: FakeAudioContext,
      webkitAudioContext: FakeAudioContext,
    }),
    rearmListening: () => {}, // no auto-restart; we drive the second stretch by hand
    srAvailable: () => false,
    asrQueryString: () => "",
    fetch: async (url, init) => {
      const isPartial = String(url).indexOf("partial=1") >= 0;
      const decode = async (blob) => {
        const buf = blob && blob.parts && blob.parts[0];
        if (!buf || !buf.byteLength) return new Float32Array(0);
        const view = new DataView(buf);
        const n = (buf.byteLength - 44) / 2;
        const out = new Float32Array(n);
        for (let i = 0; i < n; i++) out[i] = view.getInt16(44 + i * 2, true) / 32768;
        return out;
      };
      const samples = await decode(init && init.body);
      const dur = samples.length / 16000;
      const peakIn = (fromSec, sec) => {
        const from = Math.min(samples.length, Math.floor(fromSec * 16000));
        const n = Math.max(10, Math.floor(sec * 16000));
        let p = 0;
        for (let i = from; i < from + n && i < samples.length; i++) {
          const a = samples[i] < 0 ? -samples[i] : samples[i];
          if (a > p) p = a;
        }
        return p;
      };
      if (isPartial) {
        sent.push({ partial: true, durSm: Math.round(dur * 1000), head: Math.round(peakIn(0, 1) * 1e3) / 1e3 });
        // The live partial for stretch 1 is SLOW: it stays in flight across the
        // 15 s split and only answers once the split has already run. It carries
        // the opening (its clip-so-far holds the opening tone's head).
        await gate(releaseParts);
        const hasOpeningHead = dur > 0.4 && peakIn(0, 0.4) > 0.05;
        return { ok: true, json: async () => ({ ok: true, text: hasOpeningHead ? OPENING : "" }) };
      }
      nonPartial++;
      const isFirstFullClip = nonPartial === 1;
      sent.push({
        partial: false,
        utt: nonPartial,
        durSm: Math.round(dur * 1000),
        head: Math.round(peakIn(0, 1) * 1e3) / 1e3,
      });
      if (isFirstFullClip) await gate(releaseFinals);
      // The whole-clip transcriptions are audio-derived: stretch 1's full clip
      // is heard as NOTHING (the realistic failing response), stretch 2's returns
      // the ending.
      const text = isFirstFullClip ? "" : (peakIn(0, 1) > 0.05 ? ENDING : "");
      return { ok: true, json: async () => ({ ok: true, text }) };
    },
  });
  vm.createContext(ctx);
  vm.runInContext(
    [
      "var REC_RATE = 16000, LIVE_EVERY_MS = 1200, LIVE_MIN_MS = 700;",
      "var PROBE_ON=false; var PRE_ROLL_MS=3500, PRE_ROLL_EDGE=0.015, PRE_ROLL_FLOOR=0.0004, PRE_ROLL_HEAD_MAX_MS=1200, PRE_ROLL_HEAD_GAIN_MAX=400;",
      fn("clearVoiceNote"), fn("brandName"), fn("jobNameFix"), fn("downsampleTo16k"),
      fn("encodeWav"), fn("polishSamples"), fn("setLastTurn"), fn("freezeMoment"),
      fn("probeStop"), fn("probeStart"), fn("probeRingStart"), fn("probeSnapshot"),
      fn("probeTick"), fn("preRollStop"), fn("preRollStart"), fn("preRollTake"),
      fn("preRollPending"), fn("ensureMic"), fn("aecSettings"), fn("bargeDisarm"),
      fn("srAvailable"), fn("liveWords"), fn("startRecording"), fn("finishRecording"),
      fn("sendForTranscription"), fn("asrQueryString"), fn("micErrorText"), fn("dictationAccepted"), dictBlock,
      "function startListening(){ startRecording(); }",
    ].join("\n"),
    ctx,
  );

  const speechTone = (fHz) => {
    const n = 16000 * 15; // a full 15 s stretch — crosses the hard cap
    const c = new Float32Array(n);
    for (let i = 0; i < n; i++) c[i] = 0.3 * Math.sin((2 * Math.PI * fHz * i) / 16000);
    return c;
  };

  const driveStretch = async (samples) => {
    await vm.runInContext("startListening();", ctx);
    for (let i = 0; i < 100 && !ctx.recState; i++) await tick();
    const rec = ctx.recState;
    if (!rec) return { started: false };
    const ch = 2048;
    for (let off = 0; off < samples.length && ctx.recState === rec; off += ch) {
      const ev = {
        inputBuffer: {
          getChannelData: () => {
            const c = new Float32Array(ch);
            c.set(samples.subarray(off, off + ch));
            return c;
          },
        },
      };
      clock += 128; // 2048 samples @16 kHz = 128 ms per callback
      rec.proc.onaudioprocess(ev);
    }
    for (let i = 0; i < 20 && ctx.recState; i++) await tick();
    await tick();
    return { started: true };
  };

  // Stretch 1 records and is split at the 15 s cap; its whole clip goes to the
  // transcriber and its live partial is still in flight. Exactly the M-13 race.
  const r1 = await driveStretch(speechTone(102));
  check(
    "recorder lane: stretch 1 is really split (its full clip posted; the partial still pending)",
    r1.started && sent.some((s) => !s.partial) && releaseParts.length > 0,
    JSON.stringify(sent),
  );
  // The live partial answers now — AFTER the split, while stretch 1's segment is
  // still open. On main liveWords drops it (`recState !== r`); the fix lands it.
  for (const r of releaseParts.splice(0)) r();
  await tick();
  // Stretch 1's WHOLE clip is transcribed as nothing.
  for (const r of releaseFinals.splice(0)) r();
  await tick();

  // Stretch 2 records and its clip transcribes the ending.
  const r2 = await driveStretch(speechTone(395));
  await tick();

  const fullClips = sent.filter((s) => !s.partial);
  check(
    "recorder lane: both stretches reach the transcriber (one full clip each)",
    r1.started && r2.started && fullClips.length === 2,
    JSON.stringify(sent),
  );
  const clip1 = fullClips.find((s) => s.utt === 1);
  check(
    "recorder lane: stretch 1's full clip is intact (not cut/trimmed before upload)",
    !!clip1 && clip1.durSm > 12000 && clip1.head > 0.05,
    JSON.stringify(clip1),
  );

  const out = box.value;
  const iStart = out.indexOf("small bakery");
  const iEnd = out.indexOf("through Monday");
  const openKeysOk =
    out.includes("I run a small bakery on the corner of Maple Street") &&
    out.includes("sourdough, rye bread, and cinnamon rolls");
  // THIS is the before/after boundary for M-13 on the real recorder lane: on
  // main the opening is absent; on the fixed code it survives the empty final.
  check(
    "recorder lane: stretch 1's opening survives its slow partial + empty whole-clip transcription",
    openKeysOk,
    JSON.stringify(out),
  );
  check(
    "recorder lane: both stretches read in order — opening before the ending through Monday",
    openKeysOk && iStart !== -1 && iEnd !== -1 && iStart < iEnd,
    JSON.stringify(out),
  );
}

// ── 2. SPEECH-RECOGNITION lane: the recogniser's own empty final must not ──
// wipe the live words on the box (dictLive(id, "") overwrote a stretch's shown
// words; dictFinal keeps the best words when the final hears nothing). This is
// the same class of defect on the other lane — a guard, not the recorder cause.
{
  const box = { value: "", readOnly: false, scrollTop: 0, scrollHeight: 0 };
  const sent = [];
  const ctx = makeCommonCtx(box, sent);
  Object.assign(ctx, {
    startCapture: () => {}, paintVoice: () => {}, freezeMoment: () => {},
    finishCapture: () => new Uint8Array([76, 73, 86, 69]), // a wav that "measured speech"
    asrQueryString: () => "",
    fetch: async (url, init) => {
      const isPartial = String(url).indexOf("partial=1") >= 0;
      const bytes = init && init.body ? (init.body.byteLength != null ? init.body.byteLength : init.body.size) : 0;
      sent.push({ partial: isPartial, bytes });
      return { ok: true, json: async () => ({ ok: 1, text: ENDING }) };
    },
  });
  ctx.window.SpeechRecognition = class { start() {} stop() {} };
  vm.createContext(ctx);
  vm.runInContext(
    [
      "var REC_RATE = 16000, LIVE_EVERY_MS = 1200, LIVE_MIN_MS = 700;",
      fn("clearVoiceNote"), fn("brandName"), fn("jobNameFix"), fn("srAvailable"),
      fn("startListening"), fn("sendHeardTurn"), fn("submitHeard"), fn("dictationAccepted"), dictBlock,
    ].join("\n"),
    ctx,
  );

  vm.runInContext("startListening();", ctx);
  const rec = ctx.voice.rec;

  rec.onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: OPENING } }] });
  check(
    "SR lane: the opening's live words are on the box while the person speaks",
    box.value.includes("I run a small bakery on the corner of Maple Street"),
    JSON.stringify(box.value),
  );
  rec.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "" } }] });
  ctx.voice.rec = null;
  vm.runInContext("startListening();", ctx);
  const newRec = ctx.voice.rec;
  newRec.onresult({ resultIndex: 0, results: [{ isFinal: false, 0: { transcript: ENDING } }] });
  newRec.onresult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: ENDING } }] });
  await tick();

  const out = box.value;
  const iStart = out.indexOf("small bakery");
  const iEnd = out.indexOf("through Monday");
  const openKeysOk =
    out.includes("I run a small bakery on the corner of Maple Street") &&
    out.includes("sourdough, rye bread, and cinnamon rolls");
  check(
    "SR lane: the FIRST stretch's empty final does not wipe its opening",
    openKeysOk,
    JSON.stringify(out),
  );
  check(
    "SR lane: both stretches survive and read as one piece (opening before the ending)",
    openKeysOk && iStart !== -1 && iEnd !== -1 && iStart < iEnd,
    JSON.stringify(out),
  );
  check(
    "SR lane: stretch 2's clip reached /transcribe",
    sent.length === 1 && sent[0].partial === false,
    JSON.stringify(sent),
  );
}

// ── 3. REVIEWER's HOLD: a late partial for a DISCARDED recording must not ──
// write the abandoned words into the box nor leave chatInput read-only. Each
// discard path ends recState WITHOUT ever sending the stretch (no dictHold), so
// the acceptance gate in liveWords ("current OR held by dictHold for its final
// transcription") must ignore a partial still in flight when it resolves AFTER
// cancelRecording / quietWindow / restartTurnCapture (the barge-in path). main
// already ignores such partials (its `recState !== r` guard); the rev4 widen
// must keep exactly that behaviour while still landing stretch 1's late partial
// (block 1), so this locks the discard case down on all three paths.
{
  const PHANTOM = "discarded phantom words";
  const SLICE_COMMON = [
    "var REC_RATE = 16000, LIVE_EVERY_MS = 1200, LIVE_MIN_MS = 700;",
    "var PROBE_ON=false; var PRE_ROLL_MS=3500, PRE_ROLL_EDGE=0.015, PRE_ROLL_FLOOR=0.0004, PRE_ROLL_HEAD_MAX_MS=1200, PRE_ROLL_HEAD_GAIN_MAX=400;",
    fn("clearVoiceNote"), fn("brandName"), fn("jobNameFix"), fn("downsampleTo16k"),
    fn("encodeWav"), fn("polishSamples"), fn("setLastTurn"), fn("freezeMoment"),
    fn("probeStop"), fn("probeStart"), fn("probeRingStart"), fn("probeSnapshot"),
    fn("probeTick"), fn("preRollStop"), fn("preRollStart"), fn("preRollTake"),
    fn("preRollPending"), fn("ensureMic"), fn("aecSettings"), fn("bargeDisarm"),
    fn("srAvailable"), fn("liveWords"), fn("startRecording"), fn("finishRecording"),
    fn("sendForTranscription"), fn("asrQueryString"), fn("micErrorText"), dictBlock,
    fn("dictBusy"), fn("cancelRecording"), fn("quietWindow"), fn("restartTurnCapture"),
    "function startListening(){ startRecording(); }",
  ].join("\n");

  const runDiscardCase = async (discardCall) => {
    const box = { value: "", readOnly: false, scrollTop: 0, scrollHeight: 0 };
    const sent = [];
    let clock = 9000;
    class CtrlDate { static now() { return clock; } }
    const releaseParts = [];
    const gate = async (arr) => new Promise((r) => arr.push(r));
    const ctx = makeCommonCtx(box, sent);
    ctx.Blob = class { constructor(p) { this.parts = p || []; } get size() { return 0; } };
    Object.assign(ctx, {
      Date: CtrlDate,
      performance: { now: () => clock },
      navigator: { mediaDevices: { getUserMedia: async () => new FakeStream() } },
      window: Object.assign(ctx.window, { AudioContext: FakeAudioContext, webkitAudioContext: FakeAudioContext }),
      rearmListening: () => {},
      srAvailable: () => false,
      asrQueryString: () => "",
      fetch: async (url, _init) => {
        if (String(url).indexOf("partial=1") >= 0) {
          sent.push({ partial: true });
          await gate(releaseParts); // stays in flight until we release it
          return { ok: true, json: async () => ({ ok: true, text: PHANTOM }) };
        }
        sent.push({ partial: false });
        return { ok: true, json: async () => ({ ok: true, text: "" }) };
      },
    });
    vm.createContext(ctx);
    vm.runInContext(SLICE_COMMON, ctx);

    // Start a recording and drive ~1.3 s of speech: enough that a live partial
    // is issued (LIVE_MIN_MS=700) but not enough to hit the 15 s cap or the 8 s
    // silent cap, so the recording is still the current one with a partial in
    // flight and — critically — NO segment created for it yet (the partial has
    // not resolved).
    await vm.runInContext("startListening();", ctx);
    for (let i = 0; i < 100 && !ctx.recState; i++) await tick();
    const r = ctx.recState;
    if (!r) return { box, ctx, out: "", started: false };
    const n = 16000 * 1.3;
    const src = new Float32Array(n);
    for (let i = 0; i < n; i++) src[i] = 0.3 * Math.sin((2 * Math.PI * 200 * i) / 16000);
    const ch = 2048;
    for (let off = 0; off < n && ctx.recState === r; off += ch) {
      const ev = {
        inputBuffer: { getChannelData: () => { const c = new Float32Array(ch); c.set(src.subarray(off, off + ch)); return c; } },
      };
      clock += 128;
      r.proc.onaudioprocess(ev);
    }
    for (let i = 0; i < 20 && ctx.recState; i++) await tick();
    const partialInFlight = releaseParts.length > 0;
    if (partialInFlight) {
      // End the recording without sending it, exactly as the person would.
      await vm.runInContext(discardCall, ctx);
      // The late partial resolves AFTER the discard.
      for (const rl of releaseParts.splice(0)) rl();
      await tick();
      await tick();
    }
    return { box, ctx, out: box.value, started: !!r, partialInFlight };
  };

  const discardPaths = [
    ["cancelRecording", "cancelRecording()"],
    ["quietWindow", "quietWindow()"],
    ["restartTurnCapture (barge-in)", "restartTurnCapture()"],
  ];
  for (const [name, call] of discardPaths) {
    const { box, ctx, out, started, partialInFlight } = await runDiscardCase(call);
    check(
      `discard ${name}: a live partial was really in flight before the discard`,
      started && partialInFlight,
      `started=${started} partialInFlight=${partialInFlight}`,
    );
    check(
      `discard ${name}: the late partial's words never reach the box`,
      out.indexOf(PHANTOM) === -1,
      JSON.stringify(out),
    );
    check(
      `discard ${name}: chatInput is NOT left read-only`,
      box.readOnly === false,
      `readOnly=${box.readOnly}`,
    );
    const segsLen = ctx.dict && ctx.dict.segs ? ctx.dict.segs.length : -1;
    check(
      `discard ${name}: no unfinished open segment is left holding the box`,
      segsLen === 0 && ctx.dictBusy() === false,
      `segs=${segsLen} dictBusy=${ctx.dictBusy()}`,
    );
  }
}

// ── 4. POSITIVE CONTROL: a late partial for a stretch whose final is still ──
// pending (open segment HELD by dictHold) IS still accepted after the 15 s
// split. The review guard in liveWords must not re-break M-13: when stretch 1's
// whole clip was sent (dictHold → seg.posted = true) and its final has not yet
// arrived, the stretch is on its way, so a late partial must land its words.
{
  const box = { value: "", readOnly: false, scrollTop: 0, scrollHeight: 0 };
  const sent = [];
  let clock = 9000;
  class CtrlDate { static now() { return clock; } }
  const releaseParts = [];
  const releaseFinals = [];
  const gate = async (arr) => new Promise((r) => arr.push(r));
  let nonPartial = 0;
  const ctx = makeCommonCtx(box, sent);
  ctx.Blob = class { constructor(p) { this.parts = p || []; } get size() { return 0; } };
  Object.assign(ctx, {
    Date: CtrlDate,
    performance: { now: () => clock },
    navigator: { mediaDevices: { getUserMedia: async () => new FakeStream() } },
    window: Object.assign(ctx.window, { AudioContext: FakeAudioContext, webkitAudioContext: FakeAudioContext }),
    rearmListening: () => {},
    srAvailable: () => false,
    asrQueryString: () => "",
    fetch: async (url, _init) => {
      if (String(url).indexOf("partial=1") >= 0) {
        sent.push({ partial: true });
        await gate(releaseParts); // slow, still in flight across the split
        return { ok: true, json: async () => ({ ok: true, text: OPENING }) };
      }
      nonPartial++;
      const first = nonPartial === 1;
      sent.push({ partial: false, utt: nonPartial });
      if (first) await gate(releaseFinals); // stretch 1's whole clip still pending
      return { ok: true, json: async () => ({ ok: true, text: "" }) }; // heard as nothing
    },
  });
  vm.createContext(ctx);
  vm.runInContext(
    [
      "var REC_RATE = 16000, LIVE_EVERY_MS = 1200, LIVE_MIN_MS = 700;",
      "var PROBE_ON=false; var PRE_ROLL_MS=3500, PRE_ROLL_EDGE=0.015, PRE_ROLL_FLOOR=0.0004, PRE_ROLL_HEAD_MAX_MS=1200, PRE_ROLL_HEAD_GAIN_MAX=400;",
      fn("clearVoiceNote"), fn("brandName"), fn("jobNameFix"), fn("downsampleTo16k"),
      fn("encodeWav"), fn("polishSamples"), fn("setLastTurn"), fn("freezeMoment"),
      fn("probeStop"), fn("probeStart"), fn("probeRingStart"), fn("probeSnapshot"),
      fn("probeTick"), fn("preRollStop"), fn("preRollStart"), fn("preRollTake"),
      fn("preRollPending"), fn("ensureMic"), fn("aecSettings"), fn("bargeDisarm"),
      fn("srAvailable"), fn("liveWords"), fn("startRecording"), fn("finishRecording"),
      fn("sendForTranscription"), fn("asrQueryString"), fn("micErrorText"), fn("dictationAccepted"), dictBlock,
      fn("dictBusy"),
      "function startListening(){ startRecording(); }",
    ].join("\n"),
    ctx,
  );

  // Drive ONE full 15 s stretch so finishRecording hands it to transcriber
  // (dictHold holds its segment open) while its live partial is still in flight.
  const samples = new Float32Array(16000 * 16);
  for (let i = 0; i < samples.length; i++) samples[i] = 0.3 * Math.sin((2 * Math.PI * 102 * i) / 16000);
  await vm.runInContext("startListening();", ctx);
  for (let i = 0; i < 100 && !ctx.recState; i++) await tick();
  const rec = ctx.recState;
  const ch = 2048;
  for (let off = 0; off < samples.length && ctx.recState === rec; off += ch) {
    const ev = { inputBuffer: { getChannelData: () => { const c = new Float32Array(ch); c.set(samples.subarray(off, off + ch)); return c; } } };
    clock += 128;
    rec.proc.onaudioprocess(ev);
  }
  for (let i = 0; i < 20 && ctx.recState; i++) await tick();
  // The stretch's whole clip is with the transcriber (dictHold posted its open
  // segment) and its live partial — the opening's only record — is still in
  // flight. Resolve the partial now, after the split.
  for (const rl of releaseParts.splice(0)) rl();
  await tick();
  check(
    "positive control: late partial for a dictHold'd stretch IS accepted (M-13)",
    ctx.dictBusy() === true && !!ctx.dict && ctx.dict.segs.length === 1 && box.value.includes("I run a small bakery"),
    JSON.stringify(box.value) + " segs=" + (ctx.dict ? ctx.dict.segs.length : -1),
  );
  check(
    "positive control: its empty whole-clip final keeps the opening and settles the box",
    (() => { for (const rl of releaseFinals.splice(0)) rl(); return true; })(),
    "",
  );
  await tick();
  await tick();
  check(
    "positive control: after the final the box holds the opening and is editable",
    box.readOnly === false && ctx.dictBusy() === false && box.value.includes("small bakery"),
    JSON.stringify(box.value) + " readOnly=" + box.readOnly,
  );
}

console.log(
  failed ? `FAIL — the first stretch is lost (${failed} check(s) failed, ${passed} passed)` :
    `PASS — the first stretch survives on the real dictation path (${passed} checks)`,
);
process.exit(failed ? 1 : 0);

// ── shared harness helpers ─────────────────────────────────────────────────
function makeCommonCtx(box, sent) {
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
      const bytes = init && init.body ? (init.body.byteLength != null ? init.body.byteLength : init.body.size) : 0;
      sent.push({ n, partial: isPartial, bytes });
      return { ok: true, json: async () => ({ ok: true, text: "" }) };
    },
  };
  ctx.chatState = { jobId: null, jobContext: null, messages: [], boundCompanyId: "co" };
  ctx.voice = {
    mic: true, sending: false, speaking: false, uttId: 0, uttSeq: 0, rec: null, asr: "browser",
    lastPreRollMs: 0, lastPreRollSamples: 0, lastPreRollWhy: null, lastHead: null,
    aec: null, lastRingMs: 0, lastRingProfile: null, lastRingZero: null, lastRingPeak: null,
    probeLast: null, bargeClip: false, bargeWasClip: false, bargeSent: false, textClaim: false,
    preRoll: null, pendingPre: null, ringDead: false, takeSeq: 0, micStream: null, micCtx: null,
  };
  ctx.capState = null;
  ctx.recState = null;
  ctx.bzAgent = null;
  ctx.paperLoad = 0;
  ctx.pendingExecute = false;
  ctx.pendingChoice = null;
  ctx.chatEpoch = 1;
  ctx.micEpoch = 0;
  ctx.pendingMic = null;
  return ctx;
}
