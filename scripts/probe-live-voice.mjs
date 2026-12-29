#!/usr/bin/env node
/**
 * Both ways to talk to BeeZilla, end to end against the built server: dictation (your words
 * collect in the box, Send sends) and Live voice (the microphone stays open while BeeZilla
 * talks; a pause sends; talk over it any time). docs/beezilla/LIVE-VOICE.md.
 *
 *   NODE_ENV=production npm run build
 *   node scripts/probe-live-voice.mjs [--shots <dir>] [--no-browser] [--need-browser]
 *
 * No key, no microphone, no cost. The person is a tone: each sentence has its own pitch,
 * played into a made-up microphone, and the stand-in transcriber (same request as the real
 * one) turns the pitch back into the sentence. The stand-in voice streams words and sound
 * the way gpt-audio does. So what is proved is the page, the server and the turn-taking;
 * how well a real transcriber hears, and how well a real room's echo is cancelled, is not.
 *
 * The server half runs anywhere. The page half needs Chrome: Playwright's own, or the one
 * at CHROME_BIN or /usr/bin/google-chrome (GitHub's runners have it).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const has = (f) => process.argv.includes(f);
const SHOTS = has("--shots") ? process.argv[process.argv.indexOf("--shots") + 1] : "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const ENTRY = resolve(".output/server/index.mjs");
if (!existsSync(ENTRY)) { console.error("no build: NODE_ENV=production npm run build"); process.exit(1); }
const freePort = () => new Promise((ok) => { const s = netServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => ok(port)); }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(60)) { const v = await fn(); if (v) return v; }
  throw new Error(`timed out waiting for: ${what}`);
};

// ── What a pitch says ─────────────────────────────────────────────────────────
const SENTENCES = {
  300: "Tell me about bees.", 400: "No, tell me about honey instead.", 500: "Mm-hmm.",
  600: "I want a flyer and", 700: "a poster for my bakery.", 800: "Stop.", 900: "What about wasps?",
};
const pitchOf = (say) => Number(Object.keys(SENTENCES).find((k) => SENTENCES[k] === say));
function transcript(wav) {
  const rate = wav.readUInt32LE(24), n = (wav.length - 44) >> 1, win = Math.round(rate * 0.05);
  const heard = [];
  // A busy machine drops a moment of a tone. The same sentence counts again only after 200 ms without it.
  let last = 0, count = 0, saying = 0, away = 0;
  for (let at = 0; at + win <= n; at += win) {
    let sq = 0, cross = 0, prev = 0;
    for (let i = at; i < at + win; i++) { const v = wav.readInt16LE(44 + i * 2); sq += v * v; if (prev < 0 && v >= 0) cross++; prev = v; }
    const pitch = Math.sqrt(sq / win) > 700 ? Math.round(cross / 0.05 / 100) * 100 : 0;
    count = pitch && pitch === last ? count + 1 : 1;
    last = pitch;
    away = pitch === saying ? 0 : away + 1;
    if (away === 4) saying = 0;
    if (pitch && count === 4 && pitch !== saying && SENTENCES[pitch]) { heard.push(SENTENCES[pitch]); saying = pitch; away = 0; }
  }
  return heard.join(" ") || "SILENCE";
}

// ── The stand-in provider ─────────────────────────────────────────────────────
const seen = { asr: [], voice: [], other: 0 };
let voiceIs = "well";   // "gone": no such model; "breaking": drops the line after a few words
const REPLY = "Bees live in colonies of thousands. Each one has a job, from nursing to guarding the door. In summer a worker lives about six weeks, and in that time she makes a twelfth of a teaspoon of honey.";
const WRITTEN = "In writing: bees make honey.";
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
      await sleep(150);
      return json({ choices: [{ message: { content: text } }] });
    }
    if (body.modalities?.includes("audio")) {
      if (voiceIs === "gone") {
        res.writeHead(404, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: `No endpoints found for ${body.model}.`, code: 404 } }));
      }
      const call = { messages: body.messages, chunks: 0, stopped: false };
      seen.voice.push(call);
      res.on("close", () => { if (!res.writableFinished) call.stopped = true; });
      res.writeHead(200, { "content-type": "text/event-stream" });
      const say = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({ choices: [{ delta, finish_reason }] })}\n\n`);
      // A tenth of a second to think, then sound twice as fast as it is spoken.
      await sleep(100);
      for (const word of REPLY.match(/\S+\s*/g)) {
        if (call.stopped) return;
        if (voiceIs === "breaking" && call.chunks === 6) return res.destroy();
        const pcm = Buffer.alloc(24000 * 0.3 * 2);
        for (let i = 0; i < pcm.length / 2; i++) pcm.writeInt16LE(Math.round(6000 * Math.sin(i / 20)), i * 2);
        say({ audio: { transcript: word, data: pcm.toString("base64") } });
        call.chunks++;
        await sleep(150);
      }
      say({}, "stop");
      res.write("data: [DONE]\n\n");
      return res.end();
    }
    seen.other++;
    json({ choices: [{ message: { content: raw.includes("LIVE CONVERSATION") ? WRITTEN : "{}" }, finish_reason: "stop" }] });
  });
});

// ── The server, and someone signed in ─────────────────────────────────────────
const [PORT, MODEL] = [await freePort(), await freePort()];
const ORIGIN = `http://127.0.0.1:${PORT}`;
const scratch = mkdtempSync(join(tmpdir(), "bz-live-"));
await new Promise((ok) => provider.listen(MODEL, "127.0.0.1", ok));
let serverLog = "";
const app = spawn(process.execPath, [ENTRY], {
  stdio: ["ignore", "pipe", "pipe"],   // from the repo: pages are read out of public/buzzy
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
  const email = `live-${Date.now().toString(36)}@test.local`;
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
  const api = (path, body, extra = {}) => fetch(ORIGIN + path, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN, cookie, ...extra }, body: Buffer.isBuffer(body) ? body : JSON.stringify(body) });

  // ── The server's half ───────────────────────────────────────────────────────
  const wav = (say, ms = 900) => {
    const n = 16 * ms, b = Buffer.alloc(44 + n * 2);
    b.write("RIFF", 0); b.writeUInt32LE(36 + n * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
    b.writeUInt32LE(16000, 24); b.writeUInt32LE(32000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * pitchOf(say) * i) / 16000)), 44 + i * 2);
    return b;
  };
  const heardIt = await (await api("/api/buzzy/transcribe", wav("Tell me about bees."), { "content-type": "audio/wav" })).json();
  assert.equal(heardIt.text, "Tell me about bees.", JSON.stringify(heardIt));
  ok("the transcriber both modes use answers with the words");

  const session = (await (await api("/api/buzzy/sessions", {})).json()).session?.id;
  assert.ok(session, "a conversation");
  /** One spoken turn; `hushAfter` talks over it once that many pieces of sound have come. */
  const turn = async (message, extra = {}, hushAfter = 0) => {
    const attemptId = `att_${Math.random().toString(36).slice(2)}`;
    const res = await api("/api/buzzy/chat", { message, sessionId: session, attemptId, voice: true, ...extra });
    let buf = "", audio = 0, done = null, hushed = 0;
    for await (const part of res.body.pipeThrough(new TextDecoderStream())) {
      buf += part;
      for (let i; (i = buf.indexOf("\n\n")) >= 0; buf = buf.slice(i + 2)) {
        const ev = /^event: (\w+)/.exec(buf), data = /\ndata: (.*)/.exec(buf.slice(0, i));
        if (ev?.[1] === "audio") audio++;
        if (ev?.[1] === "done") done = { ...JSON.parse(data[1]), afterMs: hushed && Date.now() - hushed };
        if (hushAfter && audio === hushAfter && !hushed) {
          hushed = Date.now();
          const h = await (await api("/api/buzzy/chat/hush", { attemptId })).json();
          assert.equal(h.stopped, true);
        }
      }
    }
    return { audio, done, call: seen.voice.at(-1) };
  };

  const whole = await turn("Tell me about bees.");
  assert.equal(whole.done.ok, true); assert.ok(!whole.done.cut); assert.ok(whole.audio > 20);
  assert.ok(!JSON.stringify(whole.call.messages).includes("LIVE CONVERSATION"), "a dictated turn is asked as before");
  ok(`a dictated turn is spoken in full (${whole.audio} pieces of sound)`);

  const cut = await turn("Tell me about bees again.", { live: {} }, 6);
  assert.equal(cut.done.cut, true, JSON.stringify(cut.done));
  assert.ok(cut.done.reply.startsWith("Bees live in") && cut.done.reply.endsWith("…") && cut.done.reply.length < REPLY.length / 2, cut.done.reply);
  await until("the provider's stream to be dropped", () => cut.call.stopped, 3000);
  assert.ok(cut.done.afterMs < 1500, `${cut.done.afterMs} ms`);
  assert.match(cut.call.messages.at(-1).content, /LIVE CONVERSATION/);
  ok(`a Live turn talked over stops in ${cut.done.afterMs} ms, at the provider too, and keeps what was said: "${cut.done.reply}"`);

  const next = await turn("No, tell me about honey instead.", { live: { heard: "Bees live in colonies" } });
  const sent = JSON.stringify(next.call.messages);
  assert.ok(sent.includes('were: \\"Bees live in colonies\\"'), "it is told where it was cut off");
  assert.ok(next.call.messages.some((m) => m.role === "assistant" && m.content === cut.done.reply), "the conversation holds the part it said");
  ok("the next turn knows what was said and what was heard");
  assert.equal((await fetch(`${ORIGIN}/api/buzzy/chat/hush`, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json" }, body: "{}" })).status, 401);
  assert.equal((await (await api("/api/buzzy/chat/hush", { attemptId: "someone-elses" })).json()).stopped, false);
  ok("only the person whose turn it is can stop it");

  // ── The page's half ─────────────────────────────────────────────────────────
  if (!has("--no-browser")) {
    const { chromium } = await import("playwright");
    const chrome = [process.env.CHROME_BIN, chromium.executablePath(), "/usr/bin/google-chrome"].find((p) => p && existsSync(p));
    if (!chrome) {
      if (has("--need-browser") || process.env.GITHUB_ACTIONS) throw new Error("no Chrome here: the page half cannot run");
      console.log("SKIP the page half: no Chrome on this machine");
    } else {
      browser = await chromium.launch({ executablePath: chrome, headless: true, args: ["--autoplay-policy=no-user-gesture-required", "--no-sandbox"] });
      await page(chrome, cookie);
    }
  }
  console.log(`${checks} checks passed`);
} catch (err) {
  failed = true;
  console.error("FAIL", err);
  console.error(serverLog.slice(-3000));
} finally {
  await browser?.close().catch(() => {});
  app.kill();
  provider.closeAllConnections?.();
  provider.close();
  rmSync(scratch, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);

async function page(_chrome, cookie) {
  const open = async (width, height, script = "") => {
    const ctx = await browser.newContext({ viewport: { width, height }, serviceWorkers: "block" });
    const [name, ...value] = cookie.split("=");
    await ctx.addCookies([{ name, value: value.join("="), url: ORIGIN }]);
    const p = await ctx.newPage();
    p.errors = [];
    p.on("pageerror", (e) => p.errors.push(e.message));
    await p.route((u) => u.origin !== ORIGIN, (r) => r.abort());
    p.script = script + `
      // The microphone is a tone generator; window.__say plays a sentence into it.
      const real = window.AudioContext; let mic = null;
      delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
      navigator.mediaDevices.getUserMedia = async () => {
        const ctx = new real(); await ctx.resume();
        const out = ctx.createMediaStreamDestination(), osc = ctx.createOscillator(), gain = ctx.createGain();
        gain.gain.value = 0; osc.connect(gain).connect(out); osc.start();
        mic = { ctx, osc, gain }; window.__mic = out.stream; window.__tone = ctx; return out.stream;
      };
      window.__say = (list) => { let t = mic.ctx.currentTime + 0.02; for (const [pitch, ms, gap] of list) {
        mic.osc.frequency.setValueAtTime(pitch, t); mic.gain.gain.setValueAtTime(0.25, t); mic.gain.gain.setValueAtTime(0, t + ms / 1000); t += (ms + (gap || 0)) / 1000; } };
    `;
    await p.addInitScript(p.script);
    await p.goto(`${ORIGIN}/buzzy/talk`);
    await p.waitForFunction(() => window.BeeZillaVoice && !document.getElementById("chatInput").disabled, null, { timeout: 20000 });
    return p;
  };
  const say = (p, ...list) => p.evaluate((l) => window.__say(l), list.map(([text, ms = 900, gap = 0]) => [pitchOf(text), ms, gap]));
  const live = (p) => p.evaluate(() => window.BeeZillaVoice.live());
  const mine = (p) => p.locator("#chatMessages .bubble.me").allInnerTexts();
  const shot = (p, name) => (SHOTS ? p.screenshot({ path: join(SHOTS, `${name}.png`) }) : null);

  // Dictation: the first press listens, the words land in the box, and only Send sends.
  let p = await open(1280, 900);
  let before = seen.voice.length;
  await p.click("#micBtn");
  await p.waitForFunction(() => !!window.__mic);
  await sleep(500);
  await say(p, ["Tell me about bees."]);
  await p.waitForFunction(() => document.getElementById("chatInput").value.trim() === "Tell me about bees.", null, { timeout: 10000 });
  await sleep(2500);
  assert.equal(seen.voice.length, before, "nothing is sent by a pause");
  await shot(p, "dictation-1280");
  await p.click("#chatSend");
  await until("the dictated turn", () => seen.voice.length === before + 1);
  await p.waitForFunction(() => window.BeeZillaVoice.state().speaking, null, { timeout: 8000 });
  ok("page: dictation fills the box, waits for Send, and the answer is read aloud");
  await p.click("#micBtn");
  await p.context().close();

  for (const [label, script] of [["worklet", ""], ["older script node", "delete window.AudioContext.prototype.audioWorklet; Object.defineProperty(AudioContext.prototype, 'audioWorklet', { value: undefined });"]]) {
    p = await open(1280, 900, script);
    before = seen.voice.length;
    await p.fill("#chatInput", "a note I was typing");
    await p.click("#liveBtn");
    await until("Live to start", () => live(p));
    await sleep(500);
    // A pause inside the sentence, then the end of it: one message.
    await say(p, ["I want a flyer and", 800, 900], ["a poster for my bakery.", 900]);
    await until("the turn", async () => (await mine(p)).length === 1);
    assert.deepEqual(await mine(p), ["I want a flyer and a poster for my bakery."]);
    assert.equal(await p.inputValue("#chatInput"), "a note I was typing", "what was being typed is untouched");
    await until("the voice", async () => (await live(p)).playing);
    if (!script) await shot(p, "live-speaking-1280");
    assert.match(await p.title(), /Listening/, "the tab says the microphone is on");
    // Mm-hm: it goes on talking.
    await sleep(1500);
    const calls = seen.voice.length;
    await say(p, ["Mm-hmm.", 600]);
    await until("the mm-hm to be heard", () => seen.asr.at(-1) === "Mm-hmm.");
    await sleep(600);
    let s = await live(p);
    assert.ok(s.playing && !s.held && !s.ducked, JSON.stringify(s));
    assert.equal(seen.voice.length, calls);
    // Now really over it.
    await say(p, ["No, tell me about honey instead.", 1000]);
    await until("it to give way", async () => { const v = await live(p); return v.held || !v.playing; }, 3000);
    await until("the next turn", () => seen.voice.length === calls + 1);
    const msgs = seen.voice.at(-1).messages;
    assert.match(msgs.at(-1).content, /last words of it they heard were: "Bees live/, msgs.at(-1).content);
    assert.equal((await mine(p)).length, 2);
    await until("the new answer", async () => (await live(p)).playing);
    // Stop: silence, and no turn.
    await sleep(1300);
    await say(p, ["Stop.", 500]);
    await until("silence", async () => { const v = await live(p); return !v.playing && !v.busy && !v.hearing; }, 6000);
    await sleep(800);
    assert.equal(seen.voice.length, calls + 1);
    // Mute, then End: the microphone is really let go.
    await p.click("#micBtn");
    assert.equal((await live(p)).muted, true);
    assert.equal(await p.evaluate(() => window.__mic.getTracks()[0].enabled), false);
    await p.click("#micBtn");
    assert.equal(await p.evaluate(() => window.__mic.getTracks()[0].enabled), true);
    await p.click("#liveBtn");
    assert.equal(await live(p), null);
    assert.equal(await p.evaluate(() => window.__mic.getTracks()[0].readyState), "ended");
    assert.equal(await p.getAttribute("#liveBtn", "aria-pressed"), "false");
    assert.deepEqual(p.errors, []);
    ok(`page: Live, start to end (${label}): one message across a pause, mm-hm ignored, talked over, stopped, muted, ended`);
    await p.context().close();
  }

  await trouble({ open, say, live, mine });

  // A blocked microphone says so, and nothing is left on.
  p = await open(390, 844);
  await p.evaluate(() => { navigator.mediaDevices.getUserMedia = async () => { throw new DOMException("no", "NotAllowedError"); }; });
  await p.click("#liveBtn");
  await p.waitForFunction(() => /Microphone blocked/.test(document.getElementById("voiceStatus").textContent));
  assert.equal(await live(p), null);
  ok("page: a blocked microphone is said, not hidden");
  await p.context().close();

  // Small screens: the button is there, big enough, on screen, and nothing spills sideways.
  for (const [w, h] of [[1280, 900], [390, 844], [320, 640]]) {
    p = await open(w, h);
    const look = async (when) => {
      const m = await p.evaluate(() => {
        const r = document.getElementById("liveBtn").getBoundingClientRect();
        const box = document.getElementById("chatInput").getBoundingClientRect();
        return { left: r.left, right: r.right, w: r.width, h: r.height, page: document.documentElement.scrollWidth, view: innerWidth, box: box.width };
      });
      assert.ok(m.left >= 0 && m.right <= m.view + 0.5, `${w} ${when}: ${JSON.stringify(m)}`);
      assert.ok(m.w >= 24 && m.h >= 24, `${w} ${when}: ${JSON.stringify(m)}`);
      assert.ok(m.page <= m.view + 1, `${w} ${when}: the page is ${m.page} wide`);
      return m;
    };
    const rest = await look("at rest");
    await shot(p, `live-rest-${w}`);
    await p.click("#liveBtn");
    await until("Live", () => live(p));
    await sleep(700);
    const on = await look("live");
    // The signs in the Mute button stand inside its shape: at its middle a hexagon is 87 % as wide as its box.
    const signs = await p.evaluate(() => {
      const b = document.getElementById("micBtn"), r = b.getBoundingClientRect(), phone = innerWidth <= 640;
      const seen = [...b.querySelectorAll(".tb-pause, .tb-level")].map((n) => n.getBoundingClientRect()).filter((n) => n.width);
      const room = phone ? r.width * 0.067 : 0;
      return { n: seen.length, ok: seen.every((n) => n.left >= r.left + room - 0.5 && n.right <= r.right - room + 0.5), b: [r.left, r.right], seen: seen.map((n) => [n.left, n.right]) };
    });
    assert.ok(signs.n === 2 && signs.ok, `${w} live: the signs in the Mute button run past its edge: ${JSON.stringify(signs)}`);
    await shot(p, `live-on-${w}`);
    // The board scrolls, and the Talk bar with it: an open microphone still shows, with a way to end it.
    await p.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await until(`${w}: a sign of the open microphone after scrolling`, () => p.evaluate(() => ["micBtn", "bzMicStop"].some((id) => {
      const r = document.getElementById(id)?.getBoundingClientRect(); return !!r && r.width > 0 && r.bottom > 70 && r.top < innerHeight; })), 4000);
    await shot(p, `live-scrolled-${w}`);
    await p.evaluate(() => window.scrollTo(0, 0));
    // Keyboard: Enter on the same button ends it.
    await p.focus("#liveBtn");
    await p.keyboard.press("Enter");
    assert.equal(await live(p), null);
    ok(`page: ${w} px, button ${Math.round(rest.w)}x${Math.round(rest.h)}, box ${Math.round(rest.box)} px at rest and ${Math.round(on.box)} live`);
    await p.context().close();
  }
}

/** What goes wrong in a real conversation: each is said, and leaves nothing on or half on. */
async function trouble({ open, say, live, mine }) {
  // The page's own sound contexts, so a phone's lock can be played out: it stops them, and hides the page.
  const watched = `window.__ctxs = []; { const Real = window.AudioContext;
    window.AudioContext = class extends Real { constructor(...a) { super(...a); window.__ctxs.push(this); }
      resume() { return document.hidden ? new Promise(() => {}) : super.resume(); } }; }
    window.__screen = async (on) => { Object.defineProperty(document, "hidden", { configurable: true, get: () => !on });
      if (!on) { window.__locked = window.__ctxs.filter((c) => c.state === "running"); await Promise.all(window.__locked.map((c) => c.suspend())); }
      else window.__tone.resume();   // the person's voice is not the phone's
      document.dispatchEvent(new Event("visibilitychange")); };`;
  const start = async (script = "") => {
    const p = await open(390, 844, watched + script);
    await p.click("#liveBtn");
    await until("Live to start", () => live(p));
    await sleep(400);
    return p;
  };
  const note = (p) => p.evaluate(() => document.getElementById("voiceStatus").textContent);
  const speaking = (p) => until("the voice", async () => (await live(p))?.playing);
  const micOff = async (p) => assert.equal(await p.evaluate(() => window.__mic.getTracks()[0].readyState), "ended", "the microphone is let go");

  // Over its first word; then muted the moment the sentence is out; then the microphone is pulled.
  let p = await start();
  await say(p, ["Tell me about bees."]);
  await speaking(p);
  let calls = seen.voice.length;
  await say(p, ["What about wasps?", 1000]);
  await until("the next turn", () => seen.voice.length === calls + 1);
  assert.equal(seen.voice[calls - 1].stopped, true, "the first answer is stopped at the provider");
  assert.deepEqual(await mine(p), ["What about wasps?", "Tell me about bees."], "newest first");
  ok("page: talked over at the first word, it gives way");
  await speaking(p);
  await sleep(1200);
  await say(p, ["Tell me about bees.", 900]);
  await sleep(950);
  calls = seen.voice.length;
  await p.click("#micBtn");
  await until("the muted sentence", () => seen.voice.length === calls + 1, 5000);
  assert.equal((await live(p)).muted, true);
  await p.click("#micBtn");
  ok("page: muted right after a sentence, the sentence still goes");
  await speaking(p);
  await p.evaluate(() => window.__mic.getTracks()[0].dispatchEvent(new Event("ended")));
  assert.equal(await live(p), null);
  assert.match(await note(p), /microphone stopped/i);
  await until("the voice to stop", async () => !(await p.evaluate(() => window.BeeZillaVoice.state().speaking)), 3000);
  await until("the provider to be told", () => seen.voice.at(-1).stopped, 5000);
  await micOff(p);
  ok("page: the microphone pulled out while it speaks: Live ends, says why, and the voice stops");
  assert.deepEqual(p.errors, []);
  await p.context().close();

  // The connection goes in the middle of a sentence, and comes back.
  p = await start();
  await p.context().setOffline(true);
  await say(p, ["Tell me about bees."]);
  await until("it to say so", async () => /didn't catch that/i.test(await note(p)));
  assert.ok(await live(p), "one lost sentence does not end it");
  await p.context().setOffline(false);
  await sleep(300);
  await say(p, ["What about wasps?"]);
  await speaking(p);
  assert.deepEqual(await mine(p), ["What about wasps?"]);
  ok("page: the connection lost in the middle of a sentence is said, and the next sentence goes");

  // Lockdown chosen elsewhere while it speaks, and it leaves no voice (privacy.js says so with this event).
  await p.evaluate(() => { window.bzVoiceOff = () => "No voice in Lockdown."; window.dispatchEvent(new CustomEvent("bz:voice-off")); });
  assert.equal(await live(p), null);
  assert.equal(await note(p), "No voice in Lockdown.");
  await until("the provider to be told", () => seen.voice.at(-1).stopped, 5000);
  await micOff(p);
  ok("page: Lockdown that leaves no voice, switched on while it speaks: it stops there and then");
  await p.context().close();

  // A phone locked while it speaks: the sound and the microphone stop with it, and both come back.
  p = await start();
  await say(p, ["Tell me about bees."]);
  await speaking(p);
  await sleep(600);
  await p.evaluate(() => window.__screen(false));
  await sleep(1500);
  const at = await p.evaluate(() => window.__locked.map((c) => c.state));
  assert.ok(at.length >= 3 && at.every((s) => s === "suspended"), String(at));
  await p.evaluate(() => window.__screen(true));
  await until("the sound and the microphone to be back", () => p.evaluate(() => window.__locked.every((c) => c.state === "running")));   // its answer runs to the end meanwhile
  calls = seen.voice.length;
  await sleep(300);
  await say(p, ["What about wasps?", 1000]);
  await until("it to hear", () => seen.voice.length === calls + 1);
  ok("page: a phone locked and unlocked while it speaks: it goes on, and it hears");
  // Locked, and the phone does not give the microphone back: never on and deaf.
  await p.evaluate(() => window.__screen(false));
  await p.evaluate(() => { for (const c of window.__ctxs) c.resume = () => new Promise(() => {}); });
  await p.evaluate(() => window.__screen(true));
  await until("Live to end", async () => (await live(p)) === null, 14000);
  assert.match(await note(p), /microphone stopped/i);
  await micOff(p);
  ok("page: a microphone that doesn't come back after that: Live ends and says so");
  assert.deepEqual(p.errors, []);

  // Two tabs: only the last one that was asked to listen does.
  await p.click("#liveBtn");
  await until("Live again", () => live(p));
  const ctx = p.context(), first = p;
  p = await ctx.newPage();
  p.errors = [];
  p.on("pageerror", (e) => p.errors.push(e.message));
  await first.context().route((u) => u.origin !== ORIGIN, (r) => r.abort());
  await p.addInitScript(first.script);
  await p.goto(`${ORIGIN}/buzzy/talk`);
  await p.waitForFunction(() => window.BeeZillaVoice && !document.getElementById("chatInput").disabled, null, { timeout: 20000 });
  await p.click("#liveBtn");
  await until("Live in the second tab", () => live(p));
  await until("the first tab to stop", async () => (await live(first)) === null, 3000);
  assert.match(await note(first), /another tab/);
  await micOff(first);
  await first.click("#micBtn");   // dictation reads its answers aloud, so it counts as well
  await until("the second tab to stop", async () => (await live(p)) === null, 3000);
  assert.equal(await first.evaluate(() => window.BeeZillaVoice.state().mic), true);
  await first.click("#micBtn");
  ok("page: two tabs never listen at once");

  // To another page of BeeZilla and back, then away for good in the middle of an answer.
  await p.click("#liveBtn");
  await until("Live once more", () => live(p));
  await say(p, ["Tell me about bees."]);
  await speaking(p);
  await p.evaluate(() => document.querySelector('a[href^="/buzzy/library"]').click());
  await p.waitForURL(/library/);
  await sleep(500);
  const elsewhere = await p.evaluate(() => (window.BeeZillaVoice ? window.BeeZillaVoice.state() : null));
  assert.ok(elsewhere && elsewhere.mic, `the conversation goes on: ${JSON.stringify(elsewhere && { mic: elsewhere.mic, live: elsewhere.live })}`);
  assert.match(await p.title(), /Listening/, "and the tab says the microphone is on");
  calls = seen.voice.length;
  await sleep(1000);
  await say(p, ["What about wasps?", 1000]);
  await until("the next turn from there", () => seen.voice.length === calls + 1);
  await sleep(500);
  await p.goto(`${ORIGIN}/buzzy/landing`);
  await until("the provider to be told", () => seen.voice.at(-1).stopped, 5000);
  ok("page: another page of BeeZilla keeps Live on, and says so; leaving altogether stops the answer");
  assert.deepEqual(p.errors, []);
  await ctx.close();

  // The voice breaks off, and the voice is gone: the answer is on screen and Live goes on.
  // Last, because the server then leaves that voice alone for ten minutes (voiceModel.ts).
  p = await start();
  voiceIs = "breaking";
  await say(p, ["Tell me about bees."]);
  const theirs = () => p.locator("#chatMessages").innerText();
  await until("the written answer", async () => (await theirs()).includes(WRITTEN));
  assert.match(await theirs(), /Voice may have missed part/);
  voiceIs = "gone";
  await until("it to be free", async () => { const v = await live(p); return v && !v.busy && !v.playing; });
  await say(p, ["What about wasps?"]);
  await until("the second written answer", async () => (await theirs()).split(WRITTEN).length === 3);
  await until("the reason", async () => /can't speak right now/.test(await note(p)));
  assert.ok(await live(p), "it still hears");
  ok("page: a voice that breaks off or is gone: the answer is on screen, with why, and Live goes on");
  assert.deepEqual(p.errors, []);
  await p.context().close();
}
