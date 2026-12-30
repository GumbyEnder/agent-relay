#!/usr/bin/env node
/**
 * Can BeeZilla lead box breathing by voice, every count on its second? The built server and the real page in
 * a real browser: somebody asks for it out loud, everything the page plays is recorded, and the recording is
 * measured word by word. docs/beezilla/ON-THE-BEAT.md.
 *
 *   NODE_ENV=production npm run build
 *   node scripts/probe-box-breathing.mjs [--rounds 4] [--save <folder>] [--takes <folder>]
 *
 * What has to be true, for four rounds and more, after one sentence and no press of anything:
 *   - in two three four, hold two three four, out two three four, hold two three four, nothing missing or extra;
 *   - every word is heard within 20 ms of its second, the last as well as the first: no gap, no drift;
 *   - breathing into the microphone, coughing, "mm-hm" and counting along change nothing;
 *   - a page that hangs for seconds and a lost connection change nothing;
 *   - a question is answered by voice and the count comes back on its old beat; "slower" and "make it five" are
 *     done on the beat; "stop" is silence;
 *   - no count is written anywhere.
 *
 * No key and no cost. The person is a tone, one pitch for each sentence, which the stand-in transcriber turns
 * back into it. BeeZilla's voice is made up as well: every word has its own hiss and its own pitch, so the
 * recording says which word it was. `--takes` gives it real spoken takes instead (one pcm16 24 kHz wav for each
 * phrase, named like in-two-three-four.wav); then the words are not told apart, only their times.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const arg = (name, usual) => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : usual; };
const ROUNDS = Number(arg("rounds", "4")), SAVE = arg("save", ""), TAKES = arg("takes", "");
if (SAVE) mkdirSync(SAVE, { recursive: true });
const ENTRY = resolve(".output/server/index.mjs");
if (!existsSync(ENTRY)) { console.error("no build: NODE_ENV=production npm run build"); process.exit(1); }
const freePort = () => new Promise((ok) => { const s = netServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) { const v = await fn(); if (v) return v; }
  throw new Error(`timed out waiting for: ${what}`);
};

// ── The person: a pitch for every sentence ────────────────────────────────────
// (Below 1500 for one that must never be heard by mistake: the air of a breath and a cough crosses zero 2000 times a second and more, and
// "Stop!" at 2000 ended a count for nothing, once in a dozen runs.)
const SENTENCES = {
  200: "Stop!", 300: "Guide me through box breathing.", 400: "Slower.", 500: "How many rounds have we done?", 600: "Two, three, four.",
  700: "Mm-hmm.", 800: "Stop.", 900: "Make it five.", 1000: "Tell me what box breathing does, then guide me through it.",
  1100: "I'm dizzy. Count to ten for me.", 1200: "Three, four, stop.", 1300: "My lips are blue.", 1400: "I'm on the bus, guide me through box breathing.",
  1500: "I'm pregnant, guide me through box breathing.", 1600: "I'm so tense.", 1700: "Yes, with a joke at the end.", 1800: "Yes please.", 1900: "Box breathing for two people please.",
};
/** How long the transcriber thinks about it, in ms. For this one as long as on beezilla.net (75 tries, 26 December 2026: 0.8 to 2.7 s, half of them over 1.4). */
const THINKS = { "Stop!": [1700, 1100, 2400, 1300, 1500] };
const pitchOf = (say) => Number(Object.keys(SENTENCES).find((k) => SENTENCES[k] === say));
function transcript(wav) {
  const rate = wav.readUInt32LE(24), n = (wav.length - 44) >> 1, win = Math.round(rate * 0.05), votes = {};
  for (let at = 0; at + win <= n; at += win) {
    let sq = 0, cross = 0, prev = 0;
    for (let i = at; i < at + win; i++) { const v = wav.readInt16LE(44 + i * 2); sq += v * v; if (prev < 0 && v >= 0) cross++; prev = v; }
    if (Math.sqrt(sq / win) < 1500) continue;
    const pitch = Math.round(cross / 0.05 / 100) * 100;
    if (SENTENCES[pitch] && Math.abs(cross / 0.05 - pitch) < 25) votes[pitch] = (votes[pitch] ?? 0) + 1;
  }
  const best = Object.entries(votes).sort((a, b) => b[1] - a[1])[0];
  return best && best[1] >= 3 ? SENTENCES[best[0]] : "SILENCE";
}

// ── BeeZilla's voice: hiss (ms), vowel (ms) and pitch of every word ───────────
const VOICE = { in: [0, 330, 330], two: [80, 280, 440], three: [95, 330, 560], four: [120, 290, 700], hold: [45, 340, 880], out: [0, 350, 1100], five: [90, 320, 1350] };
const RATE = 24000;
function sound(hiss, vowel, pitch, loud = 0.35) {
  const a = Math.round((hiss / 1000) * RATE), b = Math.round((vowel / 1000) * RATE), x = new Float32Array(a + b);
  let prev = 0;
  for (let i = 0; i < a; i++) { const v = Math.random() * 2 - 1; x[i] = (v - prev) * 0.03 * Math.min(1, i / 240); prev = v; }
  for (let i = 0; i < b; i++) {
    const t = i / RATE, left = vowel / 1000 - t, env = Math.min(1, t / 0.008) * Math.min(1, left / 0.15);
    x[a + i] = loud * env * (Math.sin(2 * Math.PI * pitch * t) + 0.3 * Math.sin(4 * Math.PI * pitch * t));
  }
  return x;
}
const pcm = (parts) => { const n = parts.reduce((s, p) => s + p.length, 0), b = Buffer.alloc(n * 2); let at = 0; for (const p of parts) for (const v of p) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), at++ * 2); return b; };
const quiet = (ms) => new Float32Array(Math.round((ms / 1000) * RATE));
const wordsOf = (text) => text.toLowerCase().replace(/[^a-z' ]+/g, " ").trim().split(/\s+/);
function spoken(system, text) {
  if (/counts for somebody/.test(system)) {
    const words = wordsOf(text), file = TAKES && join(TAKES, `${words.join("-")}.wav`);
    if (file && existsSync(file)) { const b = readFileSync(file); return b.subarray(b.indexOf("data") + 8); }
    // Never at an even pace, as a voice model speaks: the page has to put that right.
    return pcm([quiet(120), ...words.flatMap((w, i) => [sound(...VOICE[w]), quiet([260, 410, 190, 330, 240][i % 5])])]);
  }
  const line = TAKES && join(TAKES, `${wordsOf(text).join("-")}.wav`);
  if (line && existsSync(line)) { const b = readFileSync(line); return b.subarray(b.indexOf("data") + 8); }
  return pcm([sound(20, Math.min(2600, 60 * text.length), 210, 0.3), quiet(60)]);
}

const seen = { asr: [], voice: [], care: [] };
// Three pages talk to it side by side, so its newest request may be another page's (26 December: it was): look for the words of the turn.
/** All that the voice model was given when it answered these words; nothing yet is "". */
const givenFor = (words) => seen.voice.findLast((v) => !v.read && String(v.messages.filter((m) => m.role === "user").at(-1)?.content).includes(words))?.messages.map((m) => m.content).join("\n") ?? "";
/** What the small AI was asked about these words. */
const caredFor = (words) => seen.care.findLast((said) => said.includes(words)) ?? "";
const REPLY = "Three so far. You are doing well.";
const provider = createServer((req, res) => {
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", async () => {
    const json = (o) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
    if (!req.url.endsWith("/chat/completions")) return json({ data: [] });
    const body = JSON.parse(raw);
    const clip = body.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((p) => p.type === "input_audio");
    if (clip) {
      const text = transcript(Buffer.from(clip.input_audio.data, "base64"));
      seen.asr.push(text);
      await sleep(THINKS[text]?.shift() ?? 250);
      return json({ choices: [{ message: { content: text } }] });
    }
    if (body.modalities?.includes("audio")) {
      const system = String(body.messages[0].content), read = /Read the last assistant message/.test(system);
      const text = read ? body.messages.at(-2).content : /so tense/.test(String(body.messages.filter((m) => m.role === "user").at(-1)?.content)) ? "Shall I lead you through box breathing?"
        : /They mention a breathing exercise/.test(JSON.stringify(body.messages)) ? "Let's do box breathing together." : REPLY;
      seen.voice.push({ text, read, messages: body.messages });
      const all = spoken(system, text);
      res.writeHead(200, { "content-type": "text/event-stream" });
      const say = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`);
      await sleep(400);
      say({ audio: { transcript: text } });
      for (let i = 0; i < all.length; i += 9600) { say({ audio: { data: all.subarray(i, i + 9600).toString("base64") } }); await sleep(60); }
      say({}, "stop");
      res.write("data: [DONE]\n\n");
      return res.end();
    }
    // The one question before a count (beatCare.ts), answered as an AI would.
    if (/hold their breath/.test(String(body.messages[0]?.content))) {
      const said = String(body.messages.at(-1).content);
      seen.care.push(said);
      await sleep(300);
      return json({ choices: [{ message: { content: /lips are blue|pregnant|dizzy/.test(said) ? "BETTERNOT" : "FINE" }, finish_reason: "stop" }] });
    }
    // A written answer.
    const content = /They mention a breathing exercise/.test(JSON.stringify(body.messages)) ? "Let's do box breathing together." : body.stream ? REPLY : "{}";
    if (!body.stream) return json({ choices: [{ message: { content }, finish_reason: "stop" }] });
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const choice of [{ delta: { content } }, { delta: {}, finish_reason: "stop" }]) res.write(`data: ${JSON.stringify({ choices: [choice] })}\n\n`);
    res.end("data: [DONE]\n\n");
  });
});

// ── What was recorded, word by word ───────────────────────────────────────────
/** Every sound in the recording: where it starts, where its vowel starts, where it ends (seconds), and its pitch. */
function heard(x) {
  const step = RATE * 0.002, level = [];
  for (let i = 0; i + step * 3 <= x.length; i += step) { let s = 0; for (let k = i; k < i + step * 3; k++) s += x[k] * x[k]; level.push(Math.sqrt(s / (step * 3))); }
  // A real voice has air around its words: only what stands out from that is a word.
  const top = level.reduce((m, v) => Math.max(m, v), 0), out = [], floor = top * (TAKES ? 0.025 : 0.004);
  let open = null, still = 0;
  level.forEach((v, i) => {
    if (v > floor) { if (!open) open = { a: i, z: i }; open.z = i; still = 0; }
    else if (open && ++still > (TAKES ? 75 : 35)) { out.push(open); open = null; }   // 70 ms of silence ends a sound; the t of a real "out" comes later
  });
  if (open) out.push(open);
  // Where the vowel starts, in real words: where the voice does (below 400 Hz). A real t can be as loud as its vowel.
  const low = new Float32Array(x.length);
  for (let i = 1, y = 0, z = 0, k = 1 - Math.exp((-2 * Math.PI * 400) / RATE); TAKES && i < x.length; i++) { y += (x[i] - y) * k; z += (y - z) * k; low[i] = z; }
  const deep = TAKES ? level.map((_, i) => { let s = 0; for (let k = i * step; k < i * step + step * 3; k++) s += low[k] * low[k]; return Math.sqrt(s / (step * 3)); }) : level;
  return out.filter((w) => w.z - w.a > 25).map((w) => {
    const max = Math.max(...level.slice(w.a, w.z + 1)), full = Math.max(...deep.slice(w.a, w.z + 1));
    let v = w.a, end = w.z;
    while (deep[v] < full * 0.5) v++;
    while (level[end] < max * 0.02) end--;
    // In a real word the soft parts count for less: in full down to 24 dB under its height, not at all from 36 dB on.
    const part = (i) => Math.max(0, Math.min(1, (20 * Math.log10(level[i] / max + 1e-9) + 36) / 12));
    let lead = v - w.a, rest = end - v;
    if (TAKES) { lead = rest = 0; for (let i = w.a; i < v; i++) lead += part(i); for (let i = v; i <= w.z; i++) rest += part(i); }
    const from = Math.round(v * step + RATE * 0.04), n = Math.round(RATE * 0.08);
    let cross = 0;
    for (let i = from + 1; i < from + n && i < x.length; i++) if (x[i - 1] < 0 && x[i] >= 0) cross++;
    const s = (k) => ((k + 1.5) * step) / RATE;
    // Marcus (1981): where a listener hears it. Written again here on purpose, on the sound that came out.
    return { from: s(w.a), at: s(v) + (0.25 * rest - 0.35 * lead) * step / RATE, to: s(w.z), long: s(w.z) - s(w.a), pitch: cross / 0.08 };
  });
}
const named = (w) => Object.entries(VOICE).map(([say, [, , p]]) => [say, Math.abs(p - w.pitch) / p]).sort((a, b) => a[1] - b[1])[0];
/** The counts among the sounds, with their names; longer or lower sounds are BeeZilla talking. The last one is left out: "stop" may have cut it off. */
const countsIn = (x) => heard(x).filter((w) => w.long < (TAKES ? 1 : 0.75) && (TAKES || w.pitch > 270)).slice(0, -1).map((w) => ({ ...w, say: TAKES ? "" : named(w)[1] < 0.08 ? named(w)[0] : `? (${Math.round(w.pitch)} Hz)` }));
/** How far each count is from an even beat: the beat itself is fitted by its start only, never by its speed. */
function measure(counts, beat = 1) {
  const starts = counts.map((w, i) => w.at - i * beat).sort((a, b) => a - b), zero = starts[starts.length >> 1];
  const off = counts.map((w, i) => (w.at - zero - i * beat) * 1000);
  const abs = off.map(Math.abs).sort((a, b) => a - b), gaps = counts.slice(1).map((w, i) => w.at - counts[i].at);
  const half = off.length >> 1, mean = (l) => l.reduce((s, v) => s + v, 0) / l.length;
  return { n: counts.length, worst: abs.at(-1), p95: abs[Math.floor(abs.length * 0.95)], drift: mean(off.slice(half)) - mean(off.slice(0, half)), longest: Math.max(...gaps), shortest: Math.min(...gaps) };
}
const wavOf = (x) => { const d = pcm([x]), h = Buffer.alloc(44); h.write("RIFF", 0); h.writeUInt32LE(36 + d.length, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(d.length, 40); return Buffer.concat([h, d]); };

const ROUND = ["in", "two", "three", "four", "hold", "two", "three", "four", "out", "two", "three", "four", "hold", "two", "three", "four"];
/** The words said on this page so far that count something, and any digit: none may ever show. */
const written = (p) => p.evaluate(() => [document.getElementById("chatMessages")?.innerText ?? "", document.getElementById("voiceStatus")?.textContent ?? "", document.getElementById("chatInput")?.placeholder ?? ""].join("\n"));
const COUNT_WRITTEN = /\d|\b(?:one|two|three|four|five|six|seven|eight)\b/i;

// ── The server, and someone signed in ─────────────────────────────────────────
const [PORT, MODEL] = [await freePort(), await freePort()];
const ORIGIN = `http://127.0.0.1:${PORT}`;
const scratch = mkdtempSync(join(tmpdir(), "bz-box-"));
await new Promise((ok) => provider.listen(MODEL, "127.0.0.1", ok));
let serverLog = "";
const app = spawn(process.execPath, [ENTRY], {
  stdio: ["ignore", "pipe", "pipe"],
  env: {
    PATH: process.env.PATH, HOME: scratch, NODE_ENV: "production", PORT: String(PORT), NITRO_PORT: String(PORT), HOST: "127.0.0.1",
    BETTER_AUTH_URL: ORIGIN, BETTER_AUTH_SECRET: "probe-only-secret-probe-only-secret", BETTER_AUTH_TRUSTED_ORIGINS: ORIGIN,
    BZ_CONSUMER_HOSTS: "127.0.0.1", BZ_DEFAULT_PLAN: "pro", AGENT_RELAY_DEV_MAIL: "1", AGENT_RELAY_MAIL_LOG_DIR: scratch,
    BZ_CHAT_BASE_URL: `http://127.0.0.1:${MODEL}/v1`, BZ_CHAT_KEY: "stand-in", BZ_CHAT_MODEL: "stand-in", BZ_EXTRACT_MODEL: "stand-in", BZ_SUMMARY_MODEL: "stand-in",
  },
});
for (const s of [app.stdout, app.stderr]) s.on("data", (d) => (serverLog += d));
let browser = null, failed = false, checks = 0;
const ok = (name) => { checks++; console.log("PASS", name); };

try {
  await until("the server", () => fetch(`${ORIGIN}/buzzy/talk`).then((r) => r.ok, () => false), 60000);
  const email = `box-${Date.now().toString(36)}@test.local`;
  const asked = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ email, callbackURL: "/" }) });
  assert.ok(asked.ok, `magic link ${asked.status}`);
  const cookie = await until("the sign-in mail", async () => {
    let lines = [];
    try { lines = readFileSync(join(scratch, "outbound-mail.jsonl"), "utf8").trim().split("\n"); } catch { return null; }
    for (const line of lines.reverse()) {
      const mail = JSON.parse(line);
      const link = mail.to === email && (mail.actionUrl || String(mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0]);
      if (!link) continue;
      const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
      return v.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
    }
  });
  const { chromium } = await import("playwright");
  const chrome = [process.env.CHROME_BIN, chromium.executablePath(), "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
  if (!chrome) {
    if (process.env.GITHUB_ACTIONS) throw new Error("no Chrome here");
    console.log("SKIP: no Chrome on this machine (CHROME_BIN)");
  } else {
    // Muted at the speaker only: what the page plays is recorded before that.
    browser = await chromium.launch({ executablePath: chrome, headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox", "--mute-audio"] });
    // Three people at once: one breathes on and on and is disturbed, one keeps changing things, one has no Live voice on.
    const runs = await Promise.allSettled([steady(cookie), changes(cookie), otherWays(cookie)]);
    for (const r of runs) if (r.status === "rejected") throw r.reason;
  }
  console.log(`${checks} checks passed`);
} catch (err) {
  failed = true;
  console.error(serverLog.slice(-1500));
  console.error("FAIL", err);
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  provider.closeAllConnections?.();
  provider.close();
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

async function open(cookie, live = true) {
  // Off the page's own thread, so a page that hangs still gets recorded.
  const recorder = `
    registerProcessor("tape", class extends AudioWorkletProcessor {
      constructor() { super(); this.n = 0; this.a = new Float32Array(4800); this.from = 0; }
      process(inputs) { const x = inputs[0][0] || new Float32Array(128); if (!this.n) this.from = currentFrame;
        for (let i = 0; i < x.length; i++) { this.a[this.n++] = x[i]; if (this.n === 4800) { this.port.postMessage([this.from, this.a.slice()]); this.n = 0; this.from = currentFrame + i + 1; } } return true; } });`;
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 850 }, serviceWorkers: "block" });
  const [name, ...value] = cookie.split("=");
  await ctx.addCookies([{ name, value: value.join("="), url: ORIGIN }]);
  const p = await ctx.newPage();
  p.errors = [];
  // What this page sends to BeeZilla. (Three people are at it at the same time, so the stand-in's own list is no measure for one.)
  p.turns = p.answered = 0;
  const isTurn = (r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/buzzy/chat";
  p.on("request", (r) => { if (isTurn(r)) p.turns++; });
  for (const end of ["requestfinished", "requestfailed"]) p.on(end, (r) => { if (isTurn(r)) p.answered++; });
  p.on("pageerror", (e) => p.errors.push(e.message));
  await p.route((u) => u.origin !== ORIGIN, (r) => r.abort());
  await p.addInitScript(`{
    const Real = window.AudioContext;
    delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
    // Everything a page's own sound context sends to the speaker goes onto a tape too, sample by sample.
    window.__tape = []; window.__clock = [];
    window.AudioContext = class extends Real {
      constructor(...a) { super(...a); const ctx = this; ctx.__out = new Promise((ok) => ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([${JSON.stringify(recorder)}], { type: "text/javascript" }))).then(() => { const n = new AudioWorkletNode(ctx, "tape"); n.connect(ctx.destination); if (ctx.sampleRate === ${RATE}) n.port.onmessage = (e) => { window.__tape.push(e.data); window.__clock.push([performance.now(), e.data[0]]); }; ok(n); })); }
    };
    const connect = AudioNode.prototype.connect;
    AudioNode.prototype.connect = function (to, ...r) { if (to instanceof AudioDestinationNode && this.context.__out && this.constructor.name !== "AudioWorkletNode") this.context.__out.then((n) => connect.call(this, n)); return connect.call(this, to, ...r); };
    // The microphone: a tone for each sentence, and air for breath and coughs, over a room's hum.
    let mic = null;
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new Real(); await ctx.resume();
      const out = ctx.createMediaStreamDestination(), osc = ctx.createOscillator(), voice = ctx.createGain(), air = ctx.createBufferSource(), puff = ctx.createGain(), hum = ctx.createGain();
      const b = ctx.createBuffer(1, ctx.sampleRate * 3, ctx.sampleRate), d = b.getChannelData(0); let low = 0;
      for (let i = 0; i < d.length; i++) { const w = Math.random() * 2 - 1; low += (w - low) * 0.2; d[i] = low * 1.6; }
      air.buffer = b; air.loop = true; voice.gain.value = 0; puff.gain.value = 0; hum.gain.value = 0.004;
      connect.call(osc, voice); connect.call(voice, out); connect.call(air, puff); connect.call(puff, out); connect.call(air, hum); connect.call(hum, out); osc.start(); air.start();
      mic = { ctx, osc, voice, puff }; window.__mic = out.stream; return out.stream;
    };
    window.__say = (pitch, ms) => { const t = mic.ctx.currentTime + 0.02; mic.osc.frequency.setValueAtTime(pitch, t); mic.voice.gain.setValueAtTime(0.25, t); mic.voice.gain.setValueAtTime(0, t + ms / 1000); };
    window.__breathe = (ms, loud) => { const g = mic.puff.gain, t = mic.ctx.currentTime + 0.02; g.setValueAtTime(0, t); g.linearRampToValueAtTime(loud, t + ms / 3000); g.linearRampToValueAtTime(0, t + ms / 1000); };
    try { localStorage.setItem("bz_seen_welcome", "1"); } catch (_) {}
  }`);
  await p.goto(`${ORIGIN}/buzzy/talk`);
  await p.waitForFunction(() => window.BeeZillaVoice && !document.getElementById("chatInput").disabled, null, { timeout: 30000 });
  p.say = (text, ms = 900) => p.evaluate(([f, n]) => window.__say(f, n), [pitchOf(text), ms]);
  p.beat = () => p.evaluate(() => window.BeeZillaVoice.beat());
  p.live = () => p.evaluate(() => window.BeeZillaVoice.live());
  /** The tape so far, as one stretch of samples from the sound context's zero, and where the sound clock stood against the computer's. */
  p.tape = async () => {
    const { b64, frames, clock } = await p.evaluate(() => {
      const t = window.__tape, end = t.length ? t.at(-1)[0] + 4800 : 0, x = new Int16Array(end);
      for (const [at, d] of t) for (let i = 0; i < d.length; i++) x[at + i] = Math.max(-32768, Math.min(32767, Math.round(d[i] * 32767)));
      const u = new Uint8Array(x.buffer); let s = ""; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768));
      const c = window.__clock; return { b64: btoa(s), frames: t.length, clock: c.length > 40 ? [c[10], c.at(-1)] : null };
    });
    const b = Buffer.from(b64, "base64"), x = new Float32Array(b.length >> 1);
    for (let i = 0; i < x.length; i++) x[i] = b.readInt16LE(i * 2) / 32768;
    return { x, frames, clock };
  };
  if (!live) return p;
  await p.click("#liveBtn");
  await until("Live to start", () => p.live());
  await sleep(600);
  return p;
}
/** One sentence, and then nothing but breathing for as long as it takes. */
async function steady(cookie) {
  const p = await open(cookie);
  await p.say("Guide me through box breathing.");
  const asked = await p.evaluate(() => performance.now()) + 900;
  await until("the first sound", () => p.evaluate(() => window.BeeZillaVoice.state().speaking));
  const first = await p.evaluate(() => performance.now()) - asked;
  await until("the count", async () => (await p.beat())?.count >= 0, 12000);
  const began = await p.evaluate(() => performance.now()) - asked;
  // Their own bubble has their own words; the reply's must have no count.
  const reply = async () => p.evaluate(() => [...document.querySelectorAll("#chatMessages .bubble:not(.me)")].map((b) => b.innerText).join("\n"));
  const at = async (seconds) => until(`second ${seconds}`, async () => ((await p.beat())?.seconds ?? 1e9) >= seconds, 1000 * (seconds + 20));
  await at(4); await p.evaluate(() => window.__breathe(3800, 0.35));               // breathing out, loud and long
  await at(9.5); await p.say("Two, three, four.", 1500);                            // counting along
  await at(14); await p.evaluate(() => window.__breathe(260, 0.8));                 // a cough
  await at(18); await p.say("Mm-hmm.", 500);
  await at(22); await p.evaluate(() => { const end = performance.now() + 4000; while (performance.now() < end); });   // the page hangs
  await at(30); await p.context().setOffline(true);
  await at(38); await p.evaluate(() => window.__breathe(3800, 0.35));
  await at(46); await p.context().setOffline(false);
  await at(ROUNDS * 16 - 0.6);
  const screen = await reply() + "\n" + (await written(p)).split("\n").slice(-2).join("\n");
  await at(ROUNDS * 16 + 1.6);   // it does not stop after four
  const state = await p.beat();
  await p.say("Stop!", 450);
  const stopAt = await p.evaluate(() => performance.now()) + 470;
  await until("the count to end", async () => !(await p.beat()), 6000);
  const silent = await p.evaluate(() => performance.now()) - stopAt;
  await sleep(1300);
  const { x, clock } = await p.tape();
  if (SAVE) writeFileSync(join(SAVE, "box-breathing.wav"), wavOf(x));
  const counts = countsIn(x);
  assert.ok(counts.length > 10, `the tape holds ${counts.length} counts in ${(x.length / RATE).toFixed(1)} s`);
  const m = measure(counts);
  if (SAVE) writeFileSync(join(SAVE, "box-breathing.json"), JSON.stringify({ measured: m, counts }, null, 1));
  console.log(`  ${m.n} counts: worst ${m.worst.toFixed(1)} ms off, 95 % within ${m.p95.toFixed(1)} ms, drift ${m.drift.toFixed(2)} ms, from ${m.shortest.toFixed(3)} to ${m.longest.toFixed(3)} s apart`);
  console.log(`  first sound ${(first / 1000).toFixed(1)} s after the sentence, first count ${(began / 1000).toFixed(1)} s, silent ${(silent / 1000).toFixed(1)} s after "stop"`);
  if (!TAKES) assert.deepEqual(counts.slice(0, ROUNDS * 16).map((w) => w.say), Array.from({ length: ROUNDS }, () => ROUND).flat(), "every word, in order");
  assert.ok(m.n >= ROUNDS * 16, `${m.n} counts; all that the transcriber heard on every page: ${seen.asr.join(" | ")}`);
  ok(`${ROUNDS} rounds and on: every word in its place, none missing, none extra`);
  // Real words: this second way of finding where one is heard differs a little from the server's.
  assert.ok(m.worst <= (TAKES ? 25 : 20) && Math.abs(m.drift) <= 5, JSON.stringify(m));
  assert.ok(m.longest <= (TAKES ? 1.045 : 1.03) && m.shortest >= (TAKES ? 0.955 : 0.97), JSON.stringify(m));
  ok("every count within 20 ms of its second, no gap between parts or rounds, no drift");
  const lasted = (clock[1][1] - clock[0][1]) / RATE, real = (clock[1][0] - clock[0][0]) / 1000;
  assert.ok(Math.abs(lasted - real) < 0.35, `the sound's clock went ${lasted.toFixed(2)} s in ${real.toFixed(2)} s`);
  ok(`a second is a second: the sound's clock and the computer's agree to ${Math.round(Math.abs(lasted - real) * 1000)} ms after ${Math.round(real)} s`);
  assert.equal(state.rounds, ROUNDS);
  assert.ok(seen.asr.includes("Two, three, four.") && seen.asr.includes("Mm-hmm."), `it heard them: ${seen.asr}`);
  assert.equal(await p.locator("#chatMessages .bubble.me").count(), 1, "one message: nothing else was taken for one");
  assert.equal(p.turns, 1, "nothing more was sent");
  ok("breath, a cough, counting along, mm-hm, a page that hangs and a lost connection changed nothing");
  assert.ok(silent < 1500, `${silent} ms`);
  ok("“stop” is silence, with a transcriber as slow as the real one");
  assert.doesNotMatch(screen, COUNT_WRITTEN, screen);
  ok("no count is written");
  assert.deepEqual(p.errors, []);
  await p.context().close();
}

/** Without Live voice: asked in writing, and asked in dictation. It speaks, and what stops any speech stops it. */
async function otherWays(cookie) {
  const p = await open(cookie, false);
  const beating = (what) => until(what, async () => (await p.beat())?.count >= 0, 20000);
  const at = async (seconds) => until(`second ${seconds}`, async () => ((await p.beat())?.seconds ?? 1e9) >= seconds, 1000 * (seconds + 20));
  const over = (what) => until(what, async () => !(await p.beat()) && !(await p.evaluate(() => window.BeeZillaVoice.state().speaking)), 5000);
  await p.fill("#chatInput", "Lead me through box breathing, please");
  await p.click("#chatSend");
  await beating("the count, asked in writing");
  await at(8.6);
  if (SAVE) await p.screenshot({ path: join(SAVE, "asked-in-writing.png") });
  assert.equal((await p.locator("#micBtn").innerText()).trim(), "Stop");
  await p.click("#micBtn");
  await over("silence after Stop");
  assert.equal(await p.evaluate(() => window.BeeZillaVoice.state().mic), false, "Stop opens no microphone");
  await sleep(400);
  const typed = countsIn((await p.tape()).x), m = measure(typed);
  assert.ok(typed.length >= 7 && m.worst <= (TAKES ? 25 : 20), JSON.stringify(m));
  ok("asked in writing with every voice off, it counts out loud all the same, and the Talk button says Stop and does it");
  // Dictation: the words wait for Send, a breath doesn't cut the count off, Stop does, and then it listens again.
  await p.click("#micBtn");
  await p.waitForFunction(() => !!window.__mic);
  await sleep(500);
  await p.say("Guide me through box breathing.");
  await p.waitForFunction(() => /box breathing/.test(document.getElementById("chatInput").value), null, { timeout: 10000 });
  await p.click("#chatSend");
  await beating("the count, asked in dictation");
  await at(2); await p.evaluate(() => window.__breathe(1500, 0.6));
  await at(6.5);
  if (SAVE) await p.screenshot({ path: join(SAVE, "asked-in-dictation.png") });
  assert.equal((await p.locator("#micBtn").innerText()).trim(), "Stop");
  await p.click("#micBtn");
  await over("silence after Stop in dictation");
  assert.equal(await p.evaluate(() => window.BeeZillaVoice.state().mic), true, "and it listens again");
  ok("asked in dictation: a loud breath doesn't cut it off, Stop does");
  // Again, in writing: the same once more. What steers it in writing is done at once, and BeeZilla isn't asked.
  await p.fill("#chatInput", "again please");
  await p.click("#chatSend");
  await beating("the count, once more");
  await until("the composer", () => p.locator("#chatInput").isEnabled());
  // (A page that is still being answered keeps what is written in its box.)
  const asked = p.turns, write = async (text) => { await until("the answer before to end", () => p.answered === p.turns, 20000); await sleep(200); await p.fill("#chatInput", text); await p.click("#chatSend"); };
  await write("a bit slower please");
  await until("a slower beat, asked in writing", async () => Math.abs((await p.beat()).beat - 1.2) < 1e-6, 5000);
  await write("ok, I want to stop for now");
  await over("silence after a written stop");
  assert.equal(p.turns, asked, "nobody was asked");
  assert.match((await written(p)), /ok, I want to stop for now[\s\S]*Stopped\.|Stopped\.[\s\S]*ok, I want to stop for now/);
  ok("“slower” and “stop” in writing are done at once");
  await write("again");
  await beating("the count, a third time");
  await p.evaluate(() => document.getElementById("newChatBtn")?.click());
  await over("silence in a new conversation");
  // (A new conversation empties the box a moment later. What is written before that is gone, and Send with it.)
  const settled = async () => { await sleep(2500); await until("the composer", () => p.locator("#chatInput").isEnabled()); };
  await settled();
  await write("box breathing");
  await beating("the count in the new conversation");
  await until("the composer", () => p.locator("#chatInput").isEnabled());
  const before = p.turns;
  await write("dont stop");
  await sleep(1200);
  assert.ok(await p.beat(), "“dont stop” is no stop, also without its apostrophe");
  await write("i dont feel well");
  await over("silence for somebody who writes that they are not well");
  await until("BeeZilla to be asked", () => p.turns > before, 6000);
  ok("“i dont feel well” in writing ends it, and BeeZilla answers");
  // In words no rule knows, BeeZilla's written answer says that it starts, and so it does.
  await until("that answer to end", () => p.answered === p.turns, 20000);
  await p.evaluate(() => document.getElementById("newChatBtn")?.click());
  await settled();
  await write("box breathing for two people please");
  await beating("the count BeeZilla's written answer announced");
  ok("asked in writing in words no rule knows, BeeZilla's answer starts it");
  ok("“again” is the same once more, and a new conversation starts in silence");
  assert.deepEqual(p.errors, []);
  await p.context().close();
}

/** A question, slower, five counts instead of four, and stop. */
async function changes(cookie) {
  const p = await open(cookie);
  await p.say("Guide me through box breathing.");
  await until("the count", async () => (await p.beat())?.count >= 0, 15000);
  const at = async (seconds) => until(`second ${seconds}`, async () => ((await p.beat())?.seconds ?? 1e9) >= seconds, 1000 * (seconds + 20));
  await at(5.4); await p.say("How many rounds have we done?");
  await until("the answer", async () => (await p.live())?.playing, 8000);
  await until("the count to go quiet", async () => (await p.beat())?.covered, 2000);
  await until("the answer to end", async () => !(await p.live())?.playing, 12000);
  const note = givenFor("How many rounds have we done?");
  const back = (await p.beat()).seconds;
  await at(back + 5.5); await p.say("Slower.", 600);
  await until("a slower beat", async () => Math.abs((await p.beat()).beat - 1.2) < 1e-6, 5000);
  const slow = (await p.beat()).seconds;
  await at(slow + 9); await p.say("Make it five.", 700);
  await until("five counts", async () => (await p.beat()).plan.parts[0].length === 5, 9000);
  const five = (await p.beat()).seconds;
  await at(five + 13); await p.say("Stop.", 450);
  await until("the count to end", async () => !(await p.beat()), 6000);
  await sleep(900);
  const { x } = await p.tape();
  if (SAVE) writeFileSync(join(SAVE, "changes.wav"), wavOf(x));
  const counts = countsIn(x);
  if (SAVE) writeFileSync(join(SAVE, "changes.json"), JSON.stringify(counts, null, 1));
  // Before and after the answer: one and the same beat.
  const gap = counts.findIndex((w, i) => i && w.at - counts[i - 1].at > 1.5), before = counts.slice(0, gap), turn = counts.findIndex((w, i) => i > gap && w.at - counts[i - 1].at > 1.1);
  const after = counts.slice(gap, turn);
  const zero = measure(before), shift = (t) => { const d = t - before[0].at; return (d - Math.round(d)) * 1000; };
  assert.ok(zero.worst <= (TAKES ? 25 : 20), JSON.stringify(zero));
  assert.ok(after.length >= 4 && after.every((w) => Math.abs(shift(w.at)) <= (TAKES ? 45 : 25)), after.map((w) => shift(w.at).toFixed(1)).join(" "));
  if (!TAKES) assert.ok(["in", "hold", "out"].includes(after[0].say), `it comes back with a new part, not in the middle of one: ${after[0].say}`);
  assert.match(note, /YOU ARE LEADING BOX BREATHING RIGHT NOW/);
  ok(`a question is answered by voice, and the count comes back on its old beat (${Math.max(...after.map((w) => Math.abs(shift(w.at)))).toFixed(1)} ms off at most)`);
  const slower = counts.slice(turn - 1);
  const s = measure(slower, 1.2);
  assert.ok(s.worst <= (TAKES ? 30 : 20) && s.longest <= (TAKES ? 1.25 : 1.235), JSON.stringify(s));
  ok(`slower and five counts: done between two counts, no gap longer than the beat (${s.longest.toFixed(3)} s at 1.2)`);
  if (!TAKES) {
    const words = slower.map((w) => w.say), k = words.indexOf("five");
    assert.ok(k > 0 && words.slice(k - 4, k + 1).join(" ").match(/^(?:in|hold|out) two three four five$/), words.join(" "));
    for (let i = 1; i < words.length; i++) {
      const next = { in: ["two"], hold: ["two"], out: ["two"], two: ["three"], three: ["four"], four: ["five", "in", "hold", "out"], five: ["in", "hold", "out"] }[words[i - 1]];
      assert.ok(next?.includes(words[i]), `${words[i - 1]} → ${words[i]}`);
    }
    ok("every word follows the one before it");
  }
  assert.doesNotMatch(await p.evaluate(() => [...document.querySelectorAll("#chatMessages .bubble:not(.me)")].map((b) => b.innerText).filter((t) => !/so far/.test(t)).join("\n")), COUNT_WRITTEN);
  // Asked for together with something else: that is answered first, and then it starts by itself.
  await p.say("Tell me what box breathing does, then guide me through it.");
  await until("the answer first", async () => (await p.live())?.playing, 10000);
  assert.equal(await p.beat(), null, "first the answer");
  assert.match(givenFor("Tell me what box breathing does"), /They also ask for box breathing\. You don't do that part/);
  await until("the count after the answer", async () => (await p.beat())?.count >= 0, 20000);
  ok("“tell me what it does, then guide me through it” is answered, and then it counts");
  // Not well, in words that are on no list: an AI hears it, the count ends, and BeeZilla answers.
  await sleep(2500); await p.say("My lips are blue.");
  await until("the count to end for somebody unwell", async () => !(await p.beat()), 12000);
  await until("the answer", async () => (await p.live())?.playing, 12000);
  await until("the answer to end", async () => !(await p.live())?.playing, 12000);
  await sleep(1500);
  assert.equal(await p.beat(), null, "and it does not come back");
  // The same before it starts: pregnant is answered, on the bus is counted for.
  await p.say("I'm pregnant, guide me through box breathing.");
  await until("an answer instead of a count", () => givenFor("I'm pregnant"), 12000);
  assert.match(givenFor("I'm pregnant"), /unwise for them right now/);
  await until("that answer to end", async () => !(await p.live())?.playing, 12000);
  assert.equal(await p.beat(), null);
  ok("somebody unwell in words that are on no list is answered, before a count and in the middle of one");
  // On the bus is fine. (In a new conversation: in this one it would remember, rightly, what was said just before.)
  await p.evaluate(() => document.getElementById("newChatBtn")?.click());
  await sleep(2500); await p.say("I'm on the bus, guide me through box breathing.");
  await until("the count on the bus", async () => (await p.beat())?.count >= 2, 20000);
  assert.match(caredFor("on the bus"), /^I'm on the bus/, "asked about first, and nothing from before");
  // Counting along, and then enough.
  await p.say("Three, four, stop.", 600);
  await until("the count to end", async () => !(await p.beat()), 6000);
  // Somebody who isn't well is answered, and nothing is counted for them.
  await sleep(1500); await p.say("I'm dizzy. Count to ten for me.");
  await until("an answer for somebody dizzy", () => givenFor("I'm dizzy"), 10000);
  await sleep(4000);
  assert.equal(await p.beat(), null, "no count for somebody who is dizzy");
  ok("“three, four, stop” stops it, and somebody dizzy is answered instead of counted for");
  // It is not forgotten one sentence later: BeeZilla offers, they say yes, and still nothing is counted for them.
  const quiet = () => until("that answer to end", async () => !(await p.live())?.playing && !(await p.live())?.busy, 15000);
  const offer = async () => { await quiet(); await sleep(800); await p.say("I'm so tense."); await until("the offer", async () => (await p.live())?.playing, 12000); await quiet(); await sleep(800); };
  await offer();
  await p.say("Yes please.");
  await until("an answer to the yes", () => givenFor("Yes please."), 12000);
  assert.match(caredFor("Yes please."), /^Earlier: I'm dizzy/);
  assert.match(givenFor("Yes please."), /unwise for them right now/);
  await quiet();
  assert.equal(await p.beat(), null, "no count for somebody who was dizzy a moment ago");
  ok("a yes to an offer doesn't make “I'm dizzy” a moment before undone");
  // Its own offer, and a yes with a wish in it: the wish is answered, and then it counts.
  await p.evaluate(() => document.getElementById("newChatBtn")?.click());
  await sleep(2500); await offer();
  await p.say("Yes, with a joke at the end.");
  await until("the joke", async () => (await p.live())?.playing, 12000);
  await until("the count after a yes", async () => (await p.beat())?.count >= 0, 20000);
  ok("a yes to BeeZilla's own offer, with a wish in it, gets both");
  // In words no rule knows BeeZilla's own AI understands it, and its sentence starts the count.
  await p.evaluate(() => document.getElementById("newChatBtn")?.click());
  await sleep(2500); await p.say("Box breathing for two people please.");
  await until("the count BeeZilla announced", async () => (await p.beat())?.count >= 0, 20000);
  assert.match(givenFor("Box breathing for two people"), /They mention a breathing exercise/);
  ok("asked in words no rule knows, BeeZilla's own answer starts it");
  assert.deepEqual(p.errors, []);
  await p.context().close();
}
