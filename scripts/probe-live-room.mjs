#!/usr/bin/env node
// Live voice (docs/beezilla/LIVE-VOICE.md) in a real browser with a spoken conversation: the shipped
// Talk page, real Web Audio, and somebody who talks over the reply.
//
//   BZ_CHROMIUM=/path/to/chromium node scripts/probe-live-room.mjs [--echo 0.12] [--shots <folder>]
//
// probe-live-voice.mjs runs the built server with tones for speech. This one is about sound: speech
// (espeak-ng), a room that hums, and the reply leaking back into the microphone (--echo of it, 60 ms
// late) with NO echo cancelling at all, which is harder than a room behind a browser's canceller. At
// 0.3 the leak is as loud as the person. It needs no build, no key and no packages.
// Made up here: the person, the server and the AI. "Transcribing" is matching the clip against the
// person's own recordings, which also measures how much of each sentence arrived. So it does NOT
// prove a real transcriber, the paid voice service or a real room.
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdtempSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const arg = (n, d) => { const i = process.argv.indexOf("--" + n); return i > 0 ? process.argv[i + 1] : d; };
const CHROMIUM = process.env.BZ_CHROMIUM || "chromium";
const ECHO = Number(arg("echo", "0.12"));
const SHOTS = arg("shots", "");
const work = mkdtempSync(path.join(tmpdir(), "live-room-"));
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
let failed = 0;
const check = (name, ok, detail = "") => { if (!ok) failed++; console.log(ok ? "ok   " : "FAIL ", name, detail !== "" ? `(${detail})` : ""); };

// ── Voices ───────────────────────────────────────────────────────────────
function speak(text, voice, rate) {
  const f = path.join(work, "s.wav");
  execFileSync("espeak-ng", ["-v", voice, "-s", "165", "-w", f, text]);
  const b = readFileSync(f), sr = b.readUInt32LE(24), n = Math.floor((b.length - 44) / 2);
  const x = new Float32Array(Math.floor((n / sr) * rate));
  for (let i = 0; i < x.length; i++) {
    const p = (i * sr) / rate, k = Math.floor(p), at = (j) => (j < n ? b.readInt16LE(44 + j * 2) / 32768 : 0);
    x[i] = at(k) * (1 - (p - k)) + at(k + 1) * (p - k);
  }
  let a = 0, z = x.length;
  while (a < z && Math.abs(x[a]) < 0.01) a++;
  while (z > a && Math.abs(x[z - 1]) < 0.01) z--;
  return x.slice(a, z);
}
const LINES = {
  ask: "What should I check before I sign the quote?",
  nod: "Uh huh.",
  cut: "Hold on, that is not what I asked. I meant the plumber.",
  add: "And keep it under two hundred dollars.",
  stop: "Stop.",
};
const person = Object.fromEntries(Object.entries(LINES).map(([k, t]) => [k, speak(t, "en-us+f3", 16000)]));
const REPLIES = [
  "Here are three things to look at. First, check that the price of every part is written down on its own line. " +
    "Second, check the date the work starts and the date it ends. Third, ask who pays when something gets damaged. " +
    "After that, compare it with one other quote, and keep both of them somewhere safe.",
  "Right, the plumber. Ask for the licence number, and ask what the visit costs before any work is done.",
];
// The transcriber: which of the person's sentences is in this clip, and how much of it?
const low = (x, by, from = 0) => { x = x.subarray(from); const o = new Float32Array(Math.floor(x.length / by)); for (let i = 0; i < o.length; i++) { let s = 0; for (let j = 0; j < by; j++) s += x[i * by + j]; o[i] = s / by; } return o; };
const refs = Object.entries(person).map(([k, x]) => [k, low(x, 8)]);
function match(clip) {
  const found = [], scores = (match.scores = {});
  // A short word is mostly hiss, so where the samples fall matters: try the steps in between too.
  const cs = [0, 2, 4, 6].map((from) => low(clip, 8, from));
  for (const [k, r] of refs) {
    if (cs[0].length < r.length * 0.7) continue;   // a sentence can't be in a clip much shorter than itself
    // Slide the middle third to place it, then see how much of the whole is there.
    // (a short word is too short for that: the whole of it).
    const short = r.length < 1500, a = short ? 0 : Math.floor(r.length / 3), m = short ? r : r.subarray(a, a + Math.floor(r.length / 3));
    let rr = 0; for (const v of m) rr += v * v;
    let best = 0, at = 0;
    const c = cs[0];
    for (const c of short ? cs : [cs[0]]) for (let s = 0; s + m.length <= c.length; s++) {
      let d = 0, cc = 1e-9;
      for (let i = 0; i < m.length; i += 2) { d += c[s + i] * m[i]; cc += c[s + i] * c[s + i]; }
      const q = d / Math.sqrt(cc * (rr / 2));
      if (q > best) { best = q; at = s; }
    }
    scores[k] = Math.round(best * 100) / 100;
    // A short sound looks a little like many things, so it has to match better.
    if (best < (short ? 0.5 : 0.4)) continue;
    const from = at - a, head = Math.max(0, -from) / 2, tail = Math.max(0, from + r.length - c.length) / 2;
    found.push({ k, best, headLostMs: Math.round(head), tailLostMs: Math.round(tail) });
  }
  return found.sort((p, q) => q.best - p.best)[0] ?? null;
}

// ── A stand-in BeeZilla ──────────────────────────────────────────────────
const sends = [], clips = [], hushes = [];
let current = null;
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };
const body = (req) => new Promise((ok) => { const a = []; req.on("data", (d) => a.push(d)); req.on("end", () => ok(Buffer.concat(a))); });
const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://x"), p = url.pathname;
  const json = (o, s = 200) => { res.writeHead(s, { "content-type": "application/json" }); res.end(JSON.stringify(o)); };
  if (p === "/api/auth/get-session") return json({ user: { id: "u1", name: "Ann", email: "ann@example.com" }, session: { id: "s" } });
  if (p === "/api/buzzy/sessions" && req.method === "POST") { await body(req); return json({ ok: true, session: { id: "sess_1" } }); }
  if (p === "/api/buzzy/transcribe") {
    const b = await body(req), x = new Float32Array((b.length - 44) / 2);
    for (let i = 0; i < x.length; i++) x[i] = b.readInt16LE(44 + i * 2) / 32768;
    const m = match(x);
    clips.push({ ms: Math.round(x.length / 16), ...(m ?? { k: null }), scores: match.scores });
    await sleep(350);
    return json({ ok: true, text: m ? LINES[m.k] : "" });
  }
  if (p === "/api/buzzy/chat/hush") {
    const j = JSON.parse(await body(req));
    const stopped = !!current && current.id === j.attemptId;
    if (stopped) current.stop = true;
    hushes.push({ ...j, stopped });
    return json({ ok: true, stopped });
  }
  if (p === "/api/buzzy/chat" && req.method === "POST") {
    const j = JSON.parse(await body(req));
    const reply = REPLIES[Math.min(sends.length, REPLIES.length - 1)];
    sends.push({ message: j.message, live: j.live, privacy: j.privacy, at: Date.now() });
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (e, d) => res.write(`event: ${e}\ndata: ${JSON.stringify(d)}\n\n`);
    const me = (current = { id: j.attemptId, stop: false });
    await sleep(server.think ?? 300);
    send("text", { t: reply });
    for (const part of reply.match(/[^.]+\.\s*/g)) {
      if (me.stop) break;
      const pcm = speak(part, "en-gb+m7", 24000);
      const b = Buffer.alloc(pcm.length * 2);
      pcm.forEach((v, i) => b.writeInt16LE(Math.max(-1, Math.min(1, v * 0.8)) * 32767, i * 2));
      for (let i = 0; i < b.length && !me.stop; i += 19200) { send("audio", { b64: b.subarray(i, i + 19200).toString("base64"), format: "pcm16" }); await sleep(server.pace ?? 330); }
    }
    me.sentAll = !me.stop;
    send("done", { ok: true, reply, sessionId: "sess_1", timings: {} });
    if (current === me) current = null;
    return res.end();
  }
  if (p === "/api/buzzy/privacy") {
    if (req.method === "PUT") server.mode = JSON.parse(await body(req)).mode ?? server.mode;
    return json({ ok: true, owner: "u1", mode: server.mode ?? "advocate", lockdownVoice: server.noVoice ?? "" });
  }
  if (p.startsWith("/api/")) { await body(req); return json({ ok: true }); }
  const f = path.join(root, "public", p === "/buzzy/talk" ? "/buzzy/talk.html" : p);
  if (!f.startsWith(path.join(root, "public")) || !existsSync(f)) { res.writeHead(404); return res.end(); }
  res.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" });
  if (path.extname(f) !== ".html") return res.end(readFileSync(f));
  // The chrome (the pill, the gear) joins every page as it is served (pages.nitro.ts): the last </body>.
  const h = readFileSync(f, "utf8"), at = h.lastIndexOf("</body>");
  res.end((h.slice(0, at) + '<script src="/buzzy/nav.js" defer></script>' + h.slice(at)).replace("</head>", '<link rel="stylesheet" href="/buzzy/nav.css" /></head>'));
});
await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
const origin = `http://127.0.0.1:${server.address().port}`;

// ── The browser ──────────────────────────────────────────────────────────
const chrome = spawn(CHROMIUM, ["--headless", "--no-sandbox", "--disable-gpu", "--remote-debugging-port=0", "--autoplay-policy=no-user-gesture-required",
  `--user-data-dir=${path.join(work, "profile")}`, "--window-size=1280,900", "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
const wsUrl = await new Promise((ok, no) => {
  let s = "";
  chrome.stderr.on("data", (d) => { s += d; const m = s.match(/ws:\/\/\S+/); if (m) ok(m[0]); });
  chrome.on("exit", () => no(new Error("the browser did not start: " + s.slice(-400))));
  setTimeout(() => no(new Error("the browser did not answer")), 20000);
});
const targets = await (await fetch(wsUrl.replace(/^ws(:\/\/[^/]+).*/, "http$1/json"))).json();
const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
await new Promise((ok) => (ws.onopen = ok));
let id = 0;
const waits = new Map(), errors = [];
ws.onmessage = (m) => {
  const d = JSON.parse(m.data);
  if (d.id) { const w = waits.get(d.id); waits.delete(d.id); if (d.error) w.no(new Error(d.error.message)); else w.ok(d.result); }
  else if (d.method === "Runtime.exceptionThrown") errors.push(d.params.exceptionDetails.exception?.description?.slice(0, 300) ?? d.params.exceptionDetails.text);
};
const cdp = (method, params = {}) => new Promise((ok, no) => { waits.set(++id, { ok, no }); ws.send(JSON.stringify({ id, method, params })); });
const js = async (code) => {
  const r = await cdp("Runtime.evaluate", { expression: code, awaitPromise: true, returnByValue: true, userGesture: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? "page error");
  return r.result.value;
};
const shot = async (name) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(path.join(SHOTS, name + ".png"), Buffer.from((await cdp("Page.captureScreenshot")).data, "base64"));
};
const until = async (what, code, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(40)) if (await js(code)) return true;
  console.log("      waited in vain for:", what, JSON.stringify(await js("window.BeeZillaVoice.live()")));
  return false;
};

await cdp("Runtime.enable");
await cdp("Page.enable");
// The microphone: a stream this script plays the person into, plus the reply leaking back. Everything
// that leaves the page is measured on the way out, so "it went quiet" is a number and not a flag.
await cdp("Page.addScriptToEvaluateOnNewDocument", { source: `(() => {
  const ctx = new AudioContext(), mic = ctx.createMediaStreamDestination();
  const hum = ctx.createBufferSource(), hb = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate), hd = hb.getChannelData(0);
  for (let i = 0; i < hd.length; i++) hd[i] = (Math.random() * 2 - 1) * 0.003;
  hum.buffer = hb; hum.loop = true; hum.connect(mic); hum.start();
  const lines = {};
  const rig = window.__rig = { out: [], levels: [], mics: 0, sr: 0,
    load(k, b64) { const s = atob(b64), v = new DataView(new ArrayBuffer(s.length)); for (let i = 0; i < s.length; i++) v.setUint8(i, s.charCodeAt(i));
      const b = ctx.createBuffer(1, s.length / 2, 16000), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = v.getInt16(i * 2, true) / 32768; lines[k] = b; },
    say(k) { ctx.resume(); const s = ctx.createBufferSource(); s.buffer = lines[k]; s.connect(mic); s.start(); rig.saidAt = performance.now(); return lines[k].duration * 1000; } };
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...r) {
    if (to instanceof AudioDestinationNode && this instanceof AnalyserNode) {
      const tap = this.context.createMediaStreamDestination(); connect.call(this, tap);
      const back = ctx.createMediaStreamSource(tap.stream), late = ctx.createDelay(1), g = ctx.createGain(); late.delayTime.value = 0.06; g.gain.value = ${ECHO};
      back.connect(late); late.connect(g); g.connect(mic);
      const an = this, w = new Float32Array(an.fftSize);
      setInterval(() => { an.getFloatTimeDomainData(w); let q = 0; for (const v of w) q += v * v; rig.levels.push([performance.now(), an.context.state === "running" ? Math.sqrt(q / w.length) : 0]); }, 20);
    }
    return connect.call(this, to, ...r);
  };
  navigator.mediaDevices.getUserMedia = async () => { rig.mics++; ctx.resume(); return mic.stream.clone(); };
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR) { const start = SR.prototype.start; SR.prototype.start = function () { rig.sr++; return start.call(this); }; }
  try { localStorage.setItem("bz_seen_welcome", "1"); } catch (_) {}
})()` });
await cdp("Page.navigate", { url: origin + "/buzzy/talk.html" });
await sleep(2500);
const load = async () => { for (const [k, x] of Object.entries(person)) {
  const b = Buffer.alloc(x.length * 2);
  x.forEach((v, i) => b.writeInt16LE(Math.max(-1, Math.min(1, v * 0.6)) * 32767, i * 2));
  await js(`__rig.load(${JSON.stringify(k)}, ${JSON.stringify(b.toString("base64"))})`);
} };
await load();
const live = () => js("window.BeeZillaVoice.live()");
/** Average level leaving the page over the last `ms`. */
const level = (ms) => js(`(() => { const n = performance.now(), a = __rig.levels.filter(x => x[0] > n - ${ms}); return a.reduce((s, x) => s + x[1], 0) / Math.max(1, a.length); })()`);

const PHASE = `BeeZillaVoice.state().live`;
try {
  // ── Off until pressed ──
  check("the button is there and Live voice is off", (await js(`!!document.getElementById("liveBtn")`)) && (await live()) === null);
  check("no microphone is open yet", (await js("__rig.mics")) === 0);
  await js(`document.getElementById("liveBtn").click()`);
  check("one press and it is listening", await until("listening", `${PHASE} === "listening"`, 4000));
  await sleep(900);
  await shot("1-listening");

  // ── A sentence goes by itself ──
  await js(`document.getElementById("chatInput").value = "half typed"`);
  await sleep(await js(`__rig.say("ask")`));
  const askEnd = Date.now();
  check("BeeZilla answers without Send", await until("speaking", `${PHASE} === "speaking"`));
  check("it was sent once, as it was said", sends.length === 1 && sends[0].message === LINES.ask, sends[0]?.message);
  check("sent within two seconds of the last word", sends[0]?.at - askEnd < 2000, `${sends[0]?.at - askEnd} ms`);
  check("what was typed in the box is still there", (await js(`document.getElementById("chatInput").value`)) === "half typed");
  check("nothing of the sentence was lost", clips[0]?.k === "ask" && clips[0].headLostMs < 30 && clips[0].tailLostMs < 30, JSON.stringify(clips[0]));

  // ── It hears itself and carries on ──
  await sleep(2500);
  check(`its own voice coming back at ${ECHO} does not stop it`, (await js(PHASE)) === "speaking" && sends.length === 1 && !hushes.length, `${clips.length} clips`);
  await sleep(1200);
  const full = await level(1000);

  // ── "Uh-huh" ──
  const nodAt = await js("performance.now()");
  await js(`__rig.say("nod")`);
  await sleep(450);
  await shot("2-both-at-once");
  await sleep(2400);
  const l = await live();
  check('"uh-huh" and it is still speaking', l.playing && !l.ducked && !l.held && !hushes.length, JSON.stringify(l));
  check("nothing was sent for it", sends.length === 1);
  check("it turned itself down for the moment", await js(`__rig.levels.some(x => x[0] > ${nodAt} && x[0] < ${nodAt} + 1200 && x[1] > 0 && x[1] < ${full} * 0.4)`));
  const back = await level(1200);   // long enough to hold more than a gap between two sentences
  check("and came back to full", back > full * 0.4, `${back.toFixed(3)} of ${full.toFixed(3)}`);

  // ── A real interruption ──
  const cutLen = await js(`__rig.say("cut")`), cutAt = await js("__rig.saidAt");
  await until("two seconds", `performance.now() > ${cutAt} + 2000`, 4000);
  const silentAt = await js(`(__rig.levels.find((x, i, a) => x[0] > ${cutAt} && a.slice(i, i + 8).every(y => y[1] < ${full} * 0.05)) || [0])[0] - ${cutAt}`);
  check("silent well before the person has finished the sentence", silentAt > 0 && silentAt < 1500, `${Math.round(silentAt)} ms after it began; it is ${Math.round(cutLen)} ms long`);
  for (let i = 0; i < 140 && sends.length < 2; i++) await sleep(50);
  check("the interruption is answered", sends[1]?.message === LINES.cut, sends[1]?.message);
  const c = clips.findLast((x) => x.k === "cut");
  check("every word of it was kept, the first included", !!c && c.headLostMs < 30 && c.tailLostMs < 30, JSON.stringify(c));
  check("the server was told to stop reading, and did", hushes.length > 0 && hushes[0].stopped && hushes.every((x) => x.attemptId === hushes[0].attemptId), JSON.stringify(hushes));
  const hushed = hushes.length, h = sends[1]?.live?.heard;
  check("it knows where they stopped listening", !!h && REPLIES[0].startsWith(h) && h.length < REPLIES[0].length - 60, h);
  check("the new answer is spoken", (await until("speaking", `${PHASE} === "speaking"`)) && (await sleep(700), await level(500)) > full * 0.3);
  check("it plays to its end and listens again", await until("listening", `${PHASE} === "listening"`, 20000));
  check("the new answer was not cut", hushes.length === hushed);

  // ── Something added while it thinks ──
  server.think = 3500;
  await js(`__rig.say("ask")`);
  await until("thinking", `${PHASE} === "thinking"`);
  await js(`__rig.say("add")`);
  for (let i = 0; i < 160 && sends.length < 4; i++) await sleep(50);
  check("something added while it thinks is answered next", sends[3]?.message === LINES.add, sends[3]?.message);
  check("nothing of the overtaken answer counts as heard", !sends[3]?.live?.heard, sends[3]?.live?.heard);
  server.think = 300;
  await until("speaking", `${PHASE} === "speaking"`);

  // ── One short "stop", five times: stopping is what it is for, and it is not a message ──
  let stopped = 0;
  const STOPS = 5;
  for (let n = 0; n < STOPS; n++) {
    await until("speaking", `${PHASE} === "speaking"`);
    await sleep(700 + n * 250);
    const was = sends.length;
    await js(`__rig.say("stop")`);
    await sleep(2200);
    if ((await js(PHASE)) === "listening" && (await level(300)) < 0.001 && sends.length === was) stopped++;
    else console.log("      a stop that missed:", JSON.stringify(await live()), JSON.stringify(clips.at(-1)));
    if (n === STOPS - 1) break;
    if ((await js(PHASE)) !== "listening") { await js("BeeZillaVoice.interrupt()"); await sleep(400); }
    await sleep(await js(`__rig.say("ask")`));
  }
  check(`one short "stop" stops it, every time`, stopped === STOPS, `${stopped} of ${STOPS}`);

  // ── Mute: what is said then goes nowhere ──
  await js(`document.getElementById("micBtn").click()`);
  let n = sends.length;
  await js(`__rig.say("ask")`);
  await sleep(4000);
  check("muted: nothing is sent, and it says so", sends.length === n && (await js(PHASE)) === "muted");
  await js(`document.getElementById("micBtn").click()`);

  await cdp("Emulation.setDeviceMetricsOverride", { width: 360, height: 740, deviceScaleFactor: 2, mobile: true });
  await sleep(400);
  await shot("3-phone");
  const b = await js(`(() => { const r = document.getElementById("liveBtn").getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { l: r.left, r: innerWidth - r.right, h: r.height, hit: !!hit && !!hit.closest("#liveBtn") }; })()`);
  check("on a phone the button is whole on the screen", b.l >= 0 && b.r >= 0 && b.h >= 32 && b.hit, JSON.stringify(b));

  // ── Off, in the middle of a reply ──
  await sleep(await js(`__rig.say("ask")`));
  await until("speaking", `${PHASE} === "speaking"`);
  await js(`document.getElementById("liveBtn").click()`);
  await sleep(700);
  check("hanging up mid-reply stops the reading as well", hushes.at(-1)?.stopped === true, JSON.stringify(hushes.at(-1)));
  check("switched off: silent", (await live()) === null && (await level(200)) < 0.001);
  n = sends.length;
  await js(`__rig.say("ask")`);
  await sleep(4000);
  check("and nothing said now is sent", sends.length === n);

  // ── Talk to BeeZilla is as it was ──
  await js(`delete window.SpeechRecognition; delete window.webkitSpeechRecognition; document.getElementById("chatInput").value = ""; document.getElementById("micBtn").click()`);
  await sleep(500);
  await sleep(await js(`__rig.say("ask")`));
  await sleep(2500);
  check("Talk to BeeZilla still waits for Send", sends.length === n && (await js(`document.getElementById("chatInput").value`)).includes("sign the quote"), await js(`document.getElementById("chatInput").value`));

  // ── Lockdown ──
  const NO_VOICE = "Voice is off in Lockdown: your own AI key can't do voice.";
  await cdp("Emulation.clearDeviceMetricsOverride");
  const open = async () => { await cdp("Page.navigate", { url: origin + "/buzzy/talk.html" }); await sleep(2500); await load(); };
  const status = () => js(`document.getElementById("voiceStatus").textContent`);
  // BeeZilla's own voice may be used: the conversation goes on, and each turn says it is in Lockdown.
  server.mode = "lockdown";
  await open();
  await js(`document.getElementById("liveBtn").click()`);
  await until("listening", `${PHASE} === "listening"`, 4000);
  await sleep(600);
  n = sends.length;
  await sleep(await js(`__rig.say("ask")`));
  await until("speaking", `${PHASE} === "speaking"`);
  check("Lockdown: a conversation works, and the turn says it is in Lockdown", sends.length === n + 1 && sends[n].privacy === "lockdown", JSON.stringify(sends[n]));
  check("…and never the browser maker's own listening", (await js("__rig.sr")) === 0);
  await js(`document.getElementById("liveBtn").click()`);
  // An own key that can't do voice: the microphone never opens, and the page says why.
  server.noVoice = NO_VOICE;
  await open();
  await js(`document.getElementById("liveBtn").click()`);
  await sleep(700);
  check("Lockdown with no voice of their own: no microphone, and it says why", (await js("__rig.mics")) === 0 && (await live()) === null && (await status()).includes("Lockdown"), await status());
  // …and Lockdown chosen in the middle of a conversation closes it at once.
  server.mode = "advocate";
  await open();
  await js(`document.getElementById("liveBtn").click()`);
  await until("listening", `${PHASE} === "listening"`, 4000);
  await sleep(600);
  await sleep(await js(`__rig.say("ask")`));
  await until("speaking", `${PHASE} === "speaking"`);
  await js(`BeeZillaMode.pick("lockdown")`);
  await sleep(700);
  n = sends.length;
  const heardBefore = clips.length;
  check("Lockdown chosen mid-reply: silent, and the microphone is closed", (await live()) === null && (await level(200)) < 0.001 && (await status()).includes("Lockdown"), await status());
  await js(`__rig.say("ask")`);
  await sleep(4000);
  check("and nothing said after that leaves the page", sends.length === n && clips.length === heardBefore);
  check("no page errors", errors.length === 0, errors.join(" | "));
} catch (e) {
  failed++;
  console.log("FAIL  the run stopped:", e.message);
} finally {
  chrome.kill();
  server.close();
  await sleep(500);   // the browser still writes as it goes
  try { rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* a temp folder */ }
}
if (failed) console.log("clips heard:", clips.map((c) => JSON.stringify(c)).join("\n  "));
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
