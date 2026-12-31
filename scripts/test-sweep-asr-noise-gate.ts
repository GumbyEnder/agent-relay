#!/usr/bin/env tsx
/**
 * Pure/mocked tests for stationary-noise local silence gate in asr.ts (Daily E2E #20887 item 6).
 * No network: globalThis.fetch is stubbed before importing asr.ts.
 *
 *   npx tsx scripts/test-sweep-asr-noise-gate.ts
 */
export {};
process.env.BZ_CHAT_KEY = "synthetic";
process.env.BZ_CHAT_BASE_URL = "https://fixture.invalid";

let fetchCalls = 0;
let mockReply = "I'm going to be a little bit late.";
(globalThis as { fetch: unknown }).fetch = (async () => {
  fetchCalls++;
  return Response.json({ choices: [{ message: { content: mockReply } }] });
}) as typeof fetch;

function makeWavPcm16(samples: Float32Array, sampleRate = 16000): Uint8Array {
  const n = samples.length;
  const buf = new ArrayBuffer(44 + n * 2);
  const dv = new DataView(buf);
  const putStr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
  putStr(0, "RIFF"); dv.setUint32(4, 36 + n * 2, true); putStr(8, "WAVE");
  putStr(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
  putStr(36, "data"); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]!));
    dv.setInt16(44 + i * 2, Math.round(s * 32767), true);
  }
  return new Uint8Array(buf);
}
/** Stereo interleaved PCM16 WAV: channels[0] is the left channel, channels[1] the right. */
function makeStereoWavPcm16(channels: [Float32Array, Float32Array], sampleRate = 16000): Uint8Array {
  const [l, r] = channels;
  const n = l.length;
  const buf = new ArrayBuffer(44 + n * 4);
  const dv = new DataView(buf);
  const putStr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) dv.setUint8(off + i, s.charCodeAt(i)); };
  putStr(0, "RIFF"); dv.setUint32(4, 36 + n * 4, true); putStr(8, "WAVE");
  putStr(12, "fmt "); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 2, true);
  dv.setUint32(24, sampleRate, true); dv.setUint32(28, sampleRate * 4, true); dv.setUint16(32, 4, true); dv.setUint16(34, 16, true);
  putStr(36, "data"); dv.setUint32(40, n * 4, true);
  for (let i = 0; i < n; i++) {
    dv.setInt16(44 + i * 4, Math.round(Math.max(-1, Math.min(1, l[i]!)) * 32767), true);
    dv.setInt16(44 + i * 4 + 2, Math.round(Math.max(-1, Math.min(1, r[i]!)) * 32767), true);
  }
  return new Uint8Array(buf);
}

// Deterministic PRNG so tests never flake:
let seed = 123456789;
function rand(): number {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
}
function pinkSamples(seconds: number, amp = 0.25): Float32Array {
  const n = Math.round(seconds * 16000);
  const out = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < n; i++) {
    const w = rand() * 2 - 1;
    b0 = 0.99765 * b0 + w * 0.099046;
    b1 = 0.963 * b1 + w * 0.2965164;
    b2 = 0.57 * b2 + w * 1.0526913;
    out[i] = (b0 + b1 + b2 + w * 0.1848) * amp;
  }
  return out;
}
function whiteSamples(seconds: number, amp = 0.2): Float32Array {
  const n = Math.round(seconds * 16000);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = (rand() * 2 - 1) * amp;
  return out;
}
function toneSamples(seconds: number, hz = 1000, amp = 0.3): Float32Array {
  const n = Math.round(seconds * 16000);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = amp * Math.sin(2 * Math.PI * hz * i / 16000);
  return out;
}
function dcSamples(seconds: number, amp = 0.2): Float32Array {
  return new Float32Array(Math.round(seconds * 16000)).fill(amp);
}
function silenceSamples(seconds: number): Float32Array {
  return new Float32Array(Math.round(seconds * 16000));
}
function speechLikeSamples(seconds: number, amp = 0.4): Float32Array {
  const n = Math.round(seconds * 16000);
  const out = new Float32Array(n);
  // ~4 syllabic bursts/sec with low-level background gaps — speech's envelope modulation.
  for (let i = 0; i < n; i++) {
    const t = i / 16000;
    const phase = t % 0.25;
    const burst = phase < 0.15 ? Math.sin(Math.PI * phase / 0.15) : 0;
    out[i] = burst * amp * (0.55 + 0.45 * Math.sin(2 * Math.PI * 180 * t)) * Math.sin(2 * Math.PI * 160 * t)
      + (rand() * 2 - 1) * 0.008;
  }
  return out;
}

const asr = await import("../src/lib/buzzy/asr");
const ns = asr as unknown as Record<string, unknown>;
const isNoise = ns.isStationaryNoiseWav as undefined | ((u: Uint8Array) => boolean);

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

check("exports isStationaryNoiseWav", typeof isNoise === "function");

const pinkWav = makeWavPcm16(pinkSamples(2));
const whiteWav = makeWavPcm16(whiteSamples(2));
const toneWav = makeWavPcm16(toneSamples(2));
const speechWav = makeWavPcm16(speechLikeSamples(2, 0.4));
const quietSpeechWav = makeWavPcm16(speechLikeSamples(2, 0.05));

if (isNoise) {
  check("pure pink noise classified stationary noise", isNoise(pinkWav) === true);
  check("pure white noise classified stationary noise", isNoise(whiteWav) === true);
  check("pure 1kHz tone classified stationary noise", isNoise(toneWav) === true);
  check("speech-like bursts NOT classified stationary noise", isNoise(speechWav) === false);
  check("quiet speech-like bursts NOT classified stationary noise", isNoise(quietSpeechWav) === false);
  check("all-zero 44-byte test buffer NOT classified stationary noise", isNoise(new Uint8Array(44 + 16000 * 2)) === false);

  // ── #20926 item 7: the gate ate real speech. These pin the three guards. ──
  // The CI voice probe's clip, byte for byte its shape: one steady sentence as a
  // 300 Hz tone, 0.9 s. Short AND in the voiced band — it must reach the model.
  check("probe-style 300 Hz 0.9 s clip NOT gated", isNoise(makeWavPcm16(toneSamples(0.9, 300, 8000 / 32768))) === false);
  // A sustained vowel over the length floor: flat envelope, but 200 Hz is a human
  // F0, not a noise bed. Loudness flatness alone must not condemn it.
  check("sustained 200 Hz 3 s (voiced band) NOT gated", isNoise(makeWavPcm16(toneSamples(3, 200))) === false);
  check("sustained 120 Hz 2 s (male F0) NOT gated", isNoise(makeWavPcm16(toneSamples(2, 120))) === false);
  // What #1006 targeted stays gated: hum with zero spectral modulation.
  check("DC hum 2 s gated", isNoise(makeWavPcm16(dcSamples(2))) === true);
  check("50 Hz mains hum 2 s gated", isNoise(makeWavPcm16(toneSamples(2, 50))) === true);
  check("60 Hz mains hum 2 s gated", isNoise(makeWavPcm16(toneSamples(2, 60))) === true);
  // Stereo: energy in channel 1 only. The old gate read channel 0 alone.
  check("stereo: voice in channel 1 only NOT gated", isNoise(makeStereoWavPcm16([silenceSamples(2), toneSamples(2, 200)])) === false);
  check("stereo: 1 kHz tone in channel 1 only gated", isNoise(makeStereoWavPcm16([silenceSamples(2), toneSamples(2, 1000)])) === true);
  check("stereo: DC hum ch0 + voice ch1 NOT gated", isNoise(makeStereoWavPcm16([dcSamples(2), toneSamples(2, 150)])) === false);
  // Under the 1.5 s floor a short steady clip is never gated, whatever its content.
  check("0.5 s steady 1 kHz tone NOT gated (under floor)", isNoise(makeWavPcm16(toneSamples(0.5, 1000))) === false);
}

fetchCalls = 0;
mockReply = "I'm going to be a little bit late.";
const pinkRes = await asr.transcribeAudio(pinkWav, "wav", []);
check("transcribeAudio on pure pink noise returns SILENCE '' with ZERO model calls", pinkRes.text === "" && fetchCalls === 0, `text=${JSON.stringify(pinkRes.text)} fetchCalls=${fetchCalls}`);

fetchCalls = 0;
const whiteRes = await asr.transcribeAudio(whiteWav, "wav", []);
check("transcribeAudio on pure white noise returns '' with ZERO model calls", whiteRes.text === "" && fetchCalls === 0, `fetchCalls=${fetchCalls}`);

fetchCalls = 0;
const toneRes = await asr.transcribeAudio(toneWav, "wav", []);
check("transcribeAudio on pure tone returns '' with ZERO model calls", toneRes.text === "" && fetchCalls === 0, `fetchCalls=${fetchCalls}`);

fetchCalls = 0;
mockReply = "What is the capital of France?";
const speechRes = await asr.transcribeAudio(speechWav, "wav", []);
check("transcribeAudio on speech-like audio still calls model and keeps words", speechRes.text === "What is the capital of France?" && fetchCalls === 1, `fetchCalls=${fetchCalls}`);

fetchCalls = 0;
mockReply = "should not be heard";
const firstRes = await asr.transcribeFirst(pinkWav, "wav", []);
check("transcribeFirst short stationary-noise clip also skips model race and returns ''", firstRes.text === "" && fetchCalls === 0, `fetchCalls=${fetchCalls}`);

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall ASR noise-gate checks passed");
