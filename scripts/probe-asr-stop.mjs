#!/usr/bin/env node
/**
 * probe-asr-stop.mjs — why a spoken "Stop." over a count sometimes waits for the later transcript (#956 timing).
 *
 * The live chain fires three guesses (twice mid-word, once as the word ends) plus the full ask, and the first
 * answer that is a plain "stop" ends the count (public/buzzy/live-voice.js, guess()/listen(); pinned by
 * scripts/test-live-voice.mjs "…asked about while it is said…"). Every one of those is a call to
 * POST /api/buzzy/transcribe: the guesses are single un-raced calls (partial=1), the ask races two
 * (src/lib/buzzy/asr.ts transcribeFirst). Measured on beezilla.net, 26 December 2026: a single call takes
 * 0.8–2.7 s for a few words, half over 1.4 s (75 tries) — so the stop time is that distribution multiplied
 * by how many calls happen before one returns "stop", and the slow takes are the takes where the early
 * guesses mishear (one QA take heard "Ciao." twice before the ask returned "Stop.").
 *
 * This probe runs the clip-shape matrix against the real endpoint on a signed-in host and reports, per
 * variant: the share heard as "stop", the mishear texts with counts, and the latency distribution. That is
 * what separates the three explanations for the mishears:
 *   A. clip shape — the guess clip carries 500 ms of preRoll (T.preRoll) and the model hears things in it:
 *      "pre500" mishears while "bare" does not → trim or retime the guess clips.
 *   B. intrinsic ambiguity — a clipped single word is a coin flip at any length: "bare" mishears too →
 *      race the guesses (min-of-two per trigger) instead of shaping clips.
 *   C. harness bleed — the QA fake microphone carries the count under the word: "bleed" (given --bleed)
 *      mishears while the clean variants do not → the QA numbers overstate what a real room sees.
 *
 *   BZ_COOKIE='<session cookie>' node scripts/probe-asr-stop.mjs --wav stop.wav \
 *       [--takes 20] [--full-takes 10] [--base https://beezilla.net] [--bleed count.wav] [--out report.json]
 *
 * No credentials live in this file: the cookie comes from the environment (or --cookie), for the host in
 * --base — sign in there and copy the session cookie. The WAV is a real take: the same 16 kHz mono PCM the
 * page records. No key is needed here; the endpoint holds it. Sequential on purpose: parallel calls would
 * queue at the gateway and measure the queue, not the model.
 */
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer as netServer } from "node:net";
import { basename, resolve } from "node:path";

const arg = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : usual; };
const has = (name) => process.argv.includes(`--${name}`);
const WAV = arg("wav", "");
const TAKES = Number(arg("takes", "20"));
const FULL_TAKES = Number(arg("full-takes", "10"));
const BASE = arg("base", "https://beezilla.net").replace(/\/$/, "");
const BLEED = arg("bleed", "");
const COOKIE = arg("cookie", process.env.BZ_COOKIE || "");
const OUT = arg("out", "");

if (!WAV) { console.error("usage: BZ_COOKIE='<session cookie>' node scripts/probe-asr-stop.mjs --wav <stop.wav> [--takes 20] [--full-takes 10] [--base <origin>] [--bleed <count.wav>] [--out <report.json>]"); process.exit(2); }
if (!COOKIE) { console.error(`no session cookie: set BZ_COOKIE (or --cookie) for ${BASE} — sign in at ${BASE}/buzzy/talk and copy the session cookie from the browser.`); process.exit(2); }

// ── The page's own hearing, copied so the probe counts what the page counts ──
// (public/buzzy/live-voice.js: words() and STOP. If either changes there, change it here.)
function words(text) {
  return String(text || "").toLowerCase().replace(/[’]/g, "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").split(/\s+/).filter(Boolean);
}
const STOP = /^(?:(?:ok|okay|alright|no|now|and|please|wait|hey|oh|um|uh|beezilla) )*stop(?: (?:it|now|please|stop|thanks|thank you|beezilla))*$/;
const isStop = (text) => STOP.test(words(text).join(" "));

// ── WAV in, WAV out: 16-bit PCM, any rate, stereo averaged to mono ──────────
function readWav(path) {
  const b = readFileSync(resolve(path));
  assert.ok(b.toString("ascii", 0, 4) === "RIFF" && b.toString("ascii", 8, 12) === "WAVE", `${path}: not a RIFF/WAVE file`);
  let at = 12, fmt = null, data = null;
  while (at + 8 <= b.length) {
    const id = b.toString("ascii", at, at + 4), size = b.readUInt32LE(at + 4), body = at + 8;
    if (id === "fmt ") fmt = { rate: b.readUInt32LE(body + 4), channels: b.readUInt16LE(body + 2), bits: b.readUInt16LE(body + 14) };
    if (id === "data") data = { at: body, size };
    at = body + size + (size & 1);
  }
  assert.ok(fmt && data, `${path}: no fmt/data chunk`);
  assert.equal(fmt.bits, 16, `${path}: ${fmt.bits}-bit PCM — convert to 16-bit first (the page records 16 kHz mono 16-bit)`);
  const n = Math.min(data.size, b.length - data.at) >> 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = b.readInt16LE(data.at + i * fmt.channels * 2) / 32768;
    for (let c = 1; c < fmt.channels; c++) v = (v + b.readInt16LE(data.at + (i * fmt.channels + c) * 2) / 32768) / 2;
    out[i] = v;
  }
  return { samples: out, rate: fmt.rate };
}
function writeWav(samples, rate) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write("WAVE", 8);
  b.write("fmt ", 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write("data", 36); b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return b;
}
const silence = (ms, rate) => new Float32Array(Math.round((ms / 1000) * rate));

// ── The clip shapes the live chain actually sends ────────────────────────────
const word = readWav(WAV);
const bleed = BLEED ? readWav(BLEED) : null;
assert.ok(!bleed || bleed.rate === word.rate, `--bleed must share the sample rate (${word.rate})`);
const variants = [
  { name: "bare", note: "the word alone — a perfectly trimmed clip", samples: word.samples },
  { name: "pre500", note: "500 ms of air then the word — the guess-clip shape (T.preRoll)", samples: [...silence(500, word.rate), ...word.samples] },
  { name: "pre500tail300", note: "500 ms of air, the word, 300 ms of tail — the ask-clip shape (T.ask)", samples: [...silence(500, word.rate), ...word.samples, ...silence(300, word.rate)] },
];
if (bleed) {
  // Hypothesis C: the count under the word, as a fake microphone without echo cancellation would carry it.
  const pad = Math.max(0, word.samples.length - bleed.samples.length);
  const bed = new Float32Array(pad + bleed.samples.length);
  for (let i = 0; i < bleed.samples.length; i++) bed[pad + i] += bleed.samples[i] * 0.5;
  variants.push({ name: "bleed", note: "500 ms of the count bed, then the word — harness bleed", samples: [...bed, ...word.samples] });
}

// ── One call, measured both ways: the wall clock and the server's own ms ─────
async function once(samples, partial) {
  const t0 = performance.now();
  const res = await fetch(`${BASE}/api/buzzy/transcribe${partial ? "?partial=1" : ""}`, {
    method: "POST",
    headers: { "content-type": "audio/wav", cookie: COOKIE },
    body: writeWav(samples, word.rate),
  });
  const wall = Math.round(performance.now() - t0);
  let body = null;
  try { body = await res.json(); } catch { /* not JSON: reported below */ }
  if (res.status === 401) { console.error(`401 signed_out from ${BASE}: the cookie is for another host or has expired — sign in at ${BASE}/buzzy/talk and copy the session cookie for this host.`); process.exit(3); }
  return { wall, status: res.status, text: body?.text ?? "", serverMs: body?.ms ?? null, error: body?.error ?? (body ? null : `HTTP ${res.status}`) };
}

const pct = (xs, p) => { const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]; };
const report = [];
console.log(`${BASE} — ${basename(resolve(WAV))} at ${word.rate} Hz, ${Math.round(word.samples.length / word.rate * 1000)} ms of word`);
for (const v of variants) {
  for (const [route, partial, n] of [["guess (partial=1, single)", true, TAKES], ["ask (full, raced pair)", false, FULL_TAKES]]) {
    const rows = [];
    for (let i = 0; i < n; i++) {
      const r = await once(v.samples, partial);
      rows.push({ take: i + 1, ...r, stop: isStop(r.text) });
      process.stdout.write(`  ${v.name}/${route} take ${i + 1}/${n}: ${r.stop ? "STOP" : JSON.stringify(r.text)} ${r.serverMs ?? "?"}ms (wall ${r.wall}ms)\n`);
    }
    const ms = rows.map((r) => r.serverMs).filter((x) => x !== null);
    const walls = rows.map((r) => r.wall);
    const stops = rows.filter((r) => r.stop).length;
    const mishears = {};
    for (const r of rows) if (!r.stop && r.text) mishears[r.text] = (mishears[r.text] ?? 0) + 1;
    const top = Object.entries(mishears).sort((a, b) => b[1] - a[1]).slice(0, 5);
    const entry = {
      variant: v.name, note: v.note, route, n: rows.length,
      stopShare: `${stops}/${rows.length}`,
      errors: rows.filter((r) => r.error).length,
      mishears: top,
      serverMs: ms.length ? { min: Math.min(...ms), p50: pct(ms, 50), p90: pct(ms, 90), max: Math.max(...ms) } : null,
      wallMs: { min: Math.min(...walls), p50: pct(walls, 50), p90: pct(walls, 90), max: Math.max(...walls) },
      rows,
    };
    report.push(entry);
    console.log(`  → ${v.name}/${route}: stop ${entry.stopShare}, server ms ${entry.serverMs ? `${entry.serverMs.min}–${entry.serverMs.max} (p50 ${entry.serverMs.p50}, p90 ${entry.serverMs.p90})` : "n/a"}, top mishears ${top.map(([t, c]) => `${JSON.stringify(t)}×${c}`).join(", ") || "none"}`);
  }
}

console.log("\nHow to read it:");
console.log("  A (clip shape):   pre500 mishears while bare does not → trim or retime the guess clips.");
console.log("  B (ambiguity):    bare mishears too → race the guesses (min-of-two per trigger), not clip shaping.");
console.log("  C (harness bleed): bleed mishears while the clean variants do not → the QA fake mic overstates the real room.");
console.log("  Latency: compare serverMs p50/p90 against the 0.8–2.7 s single-call distribution (asr.ts, 26 Dec).");

const outPath = resolve(OUT || `asr-stop-${new Date().toISOString().slice(0, 10)}.json`);
writeFileSync(outPath, JSON.stringify({ base: BASE, wav: resolve(WAV), bleed: BLEED ? resolve(BLEED) : null, rate: word.rate, wordMs: Math.round(word.samples.length / word.rate * 1000), report }, null, 2));
console.log(`\nraw results: ${outPath}`);