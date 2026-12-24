#!/usr/bin/env node
// MK-04 / M-17 / M-18 probe (room 15529 conditions): on the calm Talk page a
// mic failure must paint its error line in red (the one state calm.css
// un-hides), while a running turn's tool progress and the speaking line must
// stay exactly as hidden as they are today and never inherit that red.
//
// Drives the REAL page code end to end against a served build:
//   - a stubbed getUserMedia (blocked → NotAllowedError, working → a live
//     silent/tone stream whose gain the probe controls) taps the real mic
//     button and the real listenFailed/stageNote path;
//   - a canned SSE turn (tool running → tool done → audio → done) exercises
//     the real streamVoiceTurn handler, so the progress and speaking lines
//     are painted by the shipped code, not by the probe;
//   - a 500 /api/buzzy/transcribe exercises the transcriber-failure path.
//
// Usage: node scripts/probe-mic-status.mjs [--root .output/public] [--shots DIR]
// Widths: 1280x900, 360x640, 390x844, 430x745. Exit 1 on any failure.
import { createServer } from "node:http";
import { readFileSync, existsSync, mkdirSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { chromium } from "playwright";
import { asServed } from "./lib/page-head.mjs";

const args = process.argv.slice(2);
const flag = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const ROOT = flag("--root", ".output/public");
const SHOTS = flag("--shots", "");
if (!existsSync(join(ROOT, "buzzy", "talk.html"))) {
  console.error(`FAIL no ${ROOT}/buzzy/talk.html — build first (npm run build)`);
  process.exit(1);
}
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

// 0.5 s of PCM16 24 kHz silence, base64 — one audio frame for the speaking probe.
const SILENCE_B64 = Buffer.alloc(24000).toString("base64");

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript",
  ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2" };
const state = { transcribePosts: 0, chatPosts: 0, unhandled: new Set() };

const server = createServer((req, res) => {
  const url = new URL(req.url, "http://probe.local");
  const send = (code, body, type) => {
    res.writeHead(code, { "Content-Type": type || "application/json", "Cache-Control": "no-store" });
    res.end(body);
  };
  if (req.method === "GET" && url.pathname === "/api/auth/get-session") {
    return send(200, JSON.stringify({ user: { id: "probe", name: "Probe", email: "probe@example.com" } }));
  }
  if (req.method === "POST" && url.pathname === "/api/buzzy/sessions") {
    // ensureChatSession(): a typed turn creates the conversation first; the
    // canned id is all the send path reads.
    req.resume();
    return send(200, JSON.stringify({ session: { id: "probe-session" } }));
  }
  if (req.method === "POST" && url.pathname === "/api/buzzy/transcribe") {
    state.transcribePosts++;
    req.resume();
    return send(500, JSON.stringify({ ok: false, error: "The transcriber is unreachable." }));
  }
  if (req.method === "POST" && url.pathname === "/api/buzzy/chat") {
    state.chatPosts++;
    req.resume();
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" });
    const frame = (ev, obj) => res.write(`event: ${ev}\ndata: ${JSON.stringify(obj)}\n\n`);
    frame("tool", { name: "read_web_page", state: "running" });
    setTimeout(() => frame("tool", { name: "read_web_page", state: "done", ms: 1200 }), 2500);
    setTimeout(() => frame("audio", { b64: SILENCE_B64 }), 2650);
    setTimeout(() => { frame("done", { ok: true, reply: "Here is the reply." }); res.end(); }, 4200);
    return;
  }
  if (req.method === "GET") {
    // /buzzy/talk is the real route shape; the rest serve straight from the build.
    let p = url.pathname === "/buzzy/talk" ? "/buzzy/talk.html" : url.pathname;
    p = normalize(p).replace(/^(\.\.[/\\])+/, "");
    const file = join(ROOT, p);
    if (file.startsWith(ROOT) && existsSync(file)) {
      res.writeHead(200, { "Content-Type": TYPES[extname(file)] || "application/octet-stream" });
      return res.end(extname(file) === ".html" ? asServed(readFileSync(file, "utf8")) : readFileSync(file));
    }
    state.unhandled.add(`${req.method} ${url.pathname}`);
    return send(404, "{}");
  }
  state.unhandled.add(`${req.method} ${url.pathname}`);
  return send(404, "{}");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;
console.log(`probe serving ${ROOT} at ${ORIGIN}`);

// Runs before every page script: voice replies on (so a typed turn takes the
// voice lane where the tool-progress writer lives), no SpeechRecognition (the
// deterministic recorder ASR), and a getUserMedia the probe can flip between
// blocked and a live tone stream whose gain it also controls.
const INIT = `
  try { localStorage.setItem("bz_voice_replies", "1"); } catch (e) {}
  try { localStorage.removeItem("bz_listen_mode"); } catch (e) {}
  delete window.SpeechRecognition; delete window.webkitSpeechRecognition;
  window.__probe = { mode: "blocked", gainValue: 0.3 };
  navigator.mediaDevices.getUserMedia = function () {
    if (window.__probe.mode === "blocked") {
      return Promise.reject(new DOMException("Permission denied", "NotAllowedError"));
    }
    var ac = new AudioContext();
    var dest = ac.createMediaStreamDestination();
    var osc = ac.createOscillator(); osc.frequency.value = 220;
    var g = ac.createGain(); g.gain.value = window.__probe.gainValue;
    osc.connect(g); g.connect(dest); osc.start();
    window.__probe.gain = g;
    return Promise.resolve(dest.stream);
  };
`;

const WIDTHS = [
  { name: "1280", w: 1280, h: 900, mobile: false },
  { name: "360", w: 360, h: 640, mobile: true },
  { name: "390", w: 390, h: 844, mobile: true },
  { name: "430", w: 430, h: 745, mobile: true },
];

const statusOf = (p) => p.evaluate(() => {
  const s = document.getElementById("voiceStatus");
  if (!s) return null;
  const cs = getComputedStyle(s);
  return { text: s.textContent, err: s.classList.contains("bz-err"),
    hidden: s.classList.contains("hidden"), display: cs.display, color: cs.color,
    rect: s.getBoundingClientRect().toJSON() };
});

let failures = 0;
const check = (width, name, ok, detail) => {
  console.log(`${ok ? "ok  " : "FAIL"} [${width}] ${name}${ok ? "" : " — " + detail}`);
  if (!ok) failures++;
};

for (const width of WIDTHS) {
  const browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome",
    args: ["--no-sandbox", "--disable-dev-shm-usage", "--autoplay-policy=no-user-gesture-required"] });
  const ctx = await browser.newContext({ viewport: { width: width.w, height: width.h },
    deviceScaleFactor: width.mobile ? 2 : 1, isMobile: width.mobile, hasTouch: width.mobile });
  await ctx.addInitScript(INIT);
  const page = await ctx.newPage();
  const shot = (name) => SHOTS && page.screenshot({ path: join(SHOTS, `${width.name}-${name}.png`) });
  const W = width.name;

  await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#micBtn");
  await page.waitForFunction(() => {
    const i = document.getElementById("chatInput");
    return i && !i.disabled;
  }, null, { timeout: 15000 });
  await page.waitForTimeout(600);
  await shot("idle");

  // ── P1: a blocked mic paints the error line, in red, on the calm page ──
  const micPre = await (await page.$("#micBtn")).boundingBox();
  await page.click("#micBtn");
  await page.waitForFunction(() =>
    (document.getElementById("voiceStatus") || {}).textContent.includes("Microphone blocked"), null, { timeout: 8000 });
  const err = await statusOf(page);
  await shot("mic-error");
  check(W, "blocked mic: the error line is the mic-blocked note",
    /^Microphone blocked — allow the mic for this site, then tap it again\.$/.test(err.text), JSON.stringify(err));
  check(W, "blocked mic: line carries bz-err", err.err, "no bz-err");
  check(W, "blocked mic: calm.css un-hides it (display block)", err.display === "block", `display=${err.display}`);
  check(W, "blocked mic: it is red", err.color === "rgb(196, 91, 91)", `color=${err.color}`);

  // Layout guards (the accepted test plan): no horizontal scroll, the mic
  // target did not move, the line stays inside the composer column.
  const layout = await page.evaluate(() => {
    const d = document.documentElement;
    const mic = document.getElementById("micBtn").getBoundingClientRect();
    const line = document.getElementById("voiceStatus").getBoundingClientRect();
    return { scrollW: d.scrollWidth, clientW: d.clientWidth, mic: mic.toJSON(), line: line.toJSON() };
  });
  check(W, "no horizontal scroll (scrollWidth == clientWidth)", layout.scrollW <= layout.clientW,
    `${layout.scrollW} vs ${layout.clientW}`);
  check(W, "mic button did not move",
    Math.abs(layout.mic.x - micPre.x) < 0.6 && Math.abs(layout.mic.y - micPre.y) < 0.6
      && Math.abs(layout.mic.width - micPre.width) < 0.6,
    JSON.stringify({ pre: micPre, post: layout.mic }));
  check(W, "mic target still >= 48px", Math.min(layout.mic.width, layout.mic.height) >= 48,
    JSON.stringify(layout.mic));
  check(W, "error line inside the viewport", layout.line.right <= width.w && layout.line.left >= 0,
    JSON.stringify(layout.line));
  const idleHidden = await page.evaluate(() => {
    const h = document.getElementById("bzHead") || document.querySelector("header");
    return h ? h.getBoundingClientRect().toJSON() : null;
  });
  check(W, "head present (chrome not broken by the line)", !!idleHidden, "no header found");

  // ── P4 (condition 1): a turn that runs a tool — progress hidden, never red ──
  await page.fill("#chatInput", "Read the pricing page and summarise it.");
  await page.click("#chatSend");
  await page.waitForFunction(() =>
    (document.getElementById("voiceStatus") || {}).textContent.includes("Working — read web page"), null, { timeout: 8000 });
  const prog = await statusOf(page);
  await shot("tool-progress");
  check(W, "tool progress: the line names the tool",
    prog.text === "Working — read web page…", JSON.stringify(prog));
  check(W, "tool progress: no bz-err (not an error)", !prog.err, "bz-err leaked onto progress");
  check(W, "tool progress: stays hidden as today (calm display none)", prog.display === "none", `display=${prog.display}`);

  // ── P5 (condition 2): the speaking line outranks the note, and never in red ──
  await page.waitForFunction(() =>
    (document.getElementById("voiceStatus") || {}).textContent.indexOf("Speaking — mic off") === 0, null, { timeout: 8000 });
  const spk = await statusOf(page);
  await shot("speaking");
  check(W, "speaking: the speaking line wins over the error note",
    spk.text.indexOf("Speaking — mic off until I finish.") === 0, JSON.stringify(spk));
  check(W, "speaking: no bz-err (the red never rides the speaking line)", !spk.err, "bz-err on speaking");
  check(W, "speaking: hidden under the calm rule", spk.display === "none", `display=${spk.display}`);

  // Turn over: the standing mic failure is still true — the red note returns.
  await page.waitForFunction(() =>
    (document.getElementById("voiceStatus") || {}).textContent.indexOf("Microphone blocked") === 0, null, { timeout: 12000 });
  const back = await statusOf(page);
  check(W, "after the turn: the standing mic failure is red again",
    back.text.indexOf("Microphone blocked") === 0 && back.err && back.display === "block", JSON.stringify(back));

  // ── P2: a working mic, a dead transcriber → its failure line shows too ──
  await page.evaluate(() => { window.__probe.mode = "working"; window.__probe.gainValue = 0.3; });
  await page.click("#micBtn");
  await page.waitForTimeout(1500); // the tone is measured as speech; live partials 500 quietly
  const live = await statusOf(page);
  check(W, "working mic: no stale red while it listens", !live.err && live.display === "none", JSON.stringify(live));
  await page.evaluate(() => { if (window.__probe.gain) window.__probe.gain.gain.value = 0; });
  await page.waitForFunction(() =>
    (document.getElementById("voiceStatus") || {}).textContent.indexOf("The transcriber is unreachable.") === 0, null, { timeout: 15000 });
  const tr = await statusOf(page);
  await shot("transcribe-error");
  check(W, "transcriber 500: the transcriber failure line shows",
    tr.text === "The transcriber is unreachable.", JSON.stringify(tr));
  check(W, "transcriber 500: it is red and un-hidden", tr.err && tr.display === "block", `err=${tr.err} display=${tr.display}`);

  // ── P3: recovery — a retry that opens the mic clears the red for good ──
  await page.evaluate(() => { window.__probe.gainValue = 0; });
  await page.click("#micBtn");
  await page.waitForFunction(() => {
    const s = document.getElementById("voiceStatus");
    return s && s.textContent.indexOf("Listening — speak, then tap Send.") === 0;
  }, null, { timeout: 8000 });
  const rec = await statusOf(page);
  await shot("recovered");
  check(W, "recovery: the listening line is back (no error text)", !rec.err && !rec.hidden, JSON.stringify(rec));
  check(W, "recovery: calm still hides the idle line (display none)", rec.display === "none", `display=${rec.display}`);

  await browser.close();
}

server.close();
console.log(`\ntranscribe POSTs served: ${state.transcribePosts}, chat POSTs served: ${state.chatPosts}`);
if (state.unhandled.size) console.log("unhandled requests (404):", [...state.unhandled].join(", "));
console.log(failures ? `\nPROBE FAIL — ${failures} failing check(s)` : "\nPROBE PASS — all checks green at 1280/360/390/430");
process.exit(failures ? 1 : 0);
