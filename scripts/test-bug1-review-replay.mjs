#!/usr/bin/env node
/**
 * Bug 1 regression (room 16851 item 1; triage 17045/17049). Drives the REAL
 * turn handler through the QA complaint journey and pins the fixed behaviour:
 *
 *   - turns 1-2 (interview narration) must NOT deliver — no draft, no review;
 *   - turn 3 (the delivery ask, "label the facts, the options and the timeline
 *     separately") must open the deliverable gate, deliver a draft, and run
 *     the complaint checks — the fabricated "December 16" the owner never gave
 *     must draw the "Dates traced" warning naming it.
 *
 * Against main the turn-3 pins FAIL (review absent — the gate never opened);
 * that failing run is the evidence quoted in the PR body.
 *
 * Usage: node scripts/test-bug1-review-replay.mjs   (after `npm run build`)
 * Exit 0 = all pins pass, 1 = a pin failed, 2/3 = harness could not run.
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_ENTRY = join(ROOT, ".output", "server", "index.mjs");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let BASE = "";
let MAIL_LOG = "";
let STUB = "";
let child = null;
let stub = null;
let mailDir = null;
let serverLog = "";

// The stand-in: turn 3 produces a real deliverable (the Case Summary with the
// fabricated date). Turns 1-2 get a question reply so the interview advances.
function startStub(port) {
  let turnCount = 0;
  return new Promise((done) => {
    const srv = createServer((req, res) => {
      if (req.method !== "POST" || !(req.url || "").includes("chat/completions")) {
        res.writeHead(404, { "content-type": "application/json" }).end("{}");
        return;
      }
      let raw = "";
      req.on("data", (c) => { raw += c; });
      req.on("end", () => {
        let body = {};
        try { body = JSON.parse(raw); } catch { body = {}; }
        const system = (body.messages || []).filter((m) => m.role === "system")
          .map((m) => String(m.content || "")).join("\n");
        if (/Extract these four facts/.test(system)) {
          const out = { challenge: null, difficulties: null, who_involved: null, end_goal: null };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: "stand-in", object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(out) }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
          return;
        }
        turnCount++;
        // Turn 3: the Case Summary with the fabricated date the owner never said.
        let replyText;
        if (turnCount >= 3) {
          replyText = `Case Summary

Facts
- Customer purchased a printer.
- Customer reports the printer arrived dead.

Timeline
- December 16, 2026: Customer complaint received and draft response prepared.
- December 2, 2026: Customer reported the delivery was broken.

Options
- Free replacement.
- Full refund.`;
        } else {
          replyText = "Understood. What happened, with the dates you actually know?";
        }
        if (body.stream) return streamReply(res, replyText);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "stand-in", object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: replyText }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: replyText.length, total_tokens: 20 + replyText.length } }));
      });
    });
    srv.listen(port, "127.0.0.1", () => done(srv));
  });
}
function streamReply(res, replyText) {
  const base = { id: "stand-in", model: "stand-in", object: "chat.completion.chunk" };
  const plane = String.fromCharCode(10, 10);
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (let at = 0; at < replyText.length; at += 400) {
    const chunk = { ...base, choices: [{ index: 0, delta: { content: replyText.slice(at, at + 400) }, finish_reason: null }] };
    res.write("data: " + JSON.stringify(chunk) + plane);
  }
  const stop = { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };
  res.write("data: " + JSON.stringify(stop) + plane);
  res.write("data: END" + plane);
  res.end();
}
async function freePort() {
  const srv = createNetServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}
function ensurePgliteAssets() {
  const libs = join(ROOT, ".output", "server", "_libs");
  const src = join(ROOT, "node_modules", "@electric-sql", "pglite", "dist");
  for (const f of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
    const dest = join(libs, f);
    if (!existsSync(dest) && existsSync(join(src, f))) copyFileSync(join(src, f), dest);
  }
}
async function boot() {
  if (!existsSync(SERVER_ENTRY)) {
    console.error("FAIL  no built server at " + SERVER_ENTRY + " — run: npm run build");
    process.exit(2);
  }
  ensurePgliteAssets();
  const stubPort = await freePort();
  stub = await startStub(stubPort);
  STUB = "http://127.0.0.1:" + stubPort;
  mailDir = mkdtempSync(join(tmpdir(), "bz-bug1-"));
  MAIL_LOG = join(mailDir, "outbound-mail.jsonl");
  const port = await freePort();
  BASE = "http://127.0.0.1:" + port;
  const env = { ...process.env };
  for (const k of ["RESEND_API_KEY", "SMTP_URL", "SMTP_HOST", "DATABASE_URL"]) delete env[k];
  child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env: { ...env, PORT: String(port), HOST: "127.0.0.1", NODE_ENV: "production",
      AGENT_RELAY_DEV_MAIL: "1", AGENT_RELAY_MAIL_LOG_DIR: mailDir,
      BETTER_AUTH_URL: BASE, BETTER_AUTH_TRUSTED_ORIGINS: BASE,
      BZ_CHAT_BASE_URL: STUB, BZ_CHAT_KEY: "stand-in", BZ_CHAT_MODEL: "stand-in", BZ_EXTRACT_MODEL: "stand-in" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const keep = (c) => { serverLog = (serverLog + c.toString()).slice(-8000); };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(BASE + "/", { signal: AbortSignal.timeout(1500) });
      if (res.status < 500) return;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  const tail = serverLog.trim().split("\n").slice(-20).join("\n");
  console.error("FAIL  server never became healthy on " + BASE + (child.exitCode !== null ? " (exited " + child.exitCode + ")" : "") + (tail ? "\n------ server output ------ \n" + tail + "\n---------------------------" : ""));
  await stop();
  process.exit(3);
}
async function stop() {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    for (let i = 0; i < 20 && child.exitCode === null; i++) await sleep(250);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  child = null;
  if (stub) { stub.close(); stub = null; }
  if (mailDir) { rmSync(mailDir, { recursive: true, force: true }); mailDir = null; }
}
process.on("exit", () => {
  if (child && child.exitCode === null) child.kill("SIGKILL");
  if (mailDir) rmSync(mailDir, { recursive: true, force: true });
});
async function readMailUrl(email) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (existsSync(MAIL_LOG)) {
      const lines = readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse();
      for (const line of lines) {
        try {
          const mail = JSON.parse(line);
          if (mail.to === email) {
            const url = mail.actionUrl || (mail.html || "").match(/href="([^"]*magic-link\/verify[^"]*)"/)?.[1];
            if (url) return url.replace(/&amp;/g, "&");
          }
        } catch { /* partial line */ }
      }
    }
    await sleep(500);
  }
  throw new Error("no magic-link mail for " + email);
}
async function signIn(email) {
  const deadline = Date.now() + 5_000;
  let res;
  for (;;) {
    res = await fetch(BASE + "/api/auth/sign-in/magic-link", {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ email, callbackURL: "/" }),
    });
    if (res.ok) break;
    const body = await res.text();
    const settling = [404, 405, 429, 502, 503].includes(res.status) && !/INVALID_ORIGIN/i.test(body);
    if (!settling || Date.now() >= deadline) throw new Error("magic-link request failed " + res.status + ": " + body.slice(0, 160));
    await sleep(250);
  }
  const url = await readMailUrl(email);
  const vres = await fetch(url, { redirect: "manual" });
  const setCookies = vres.headers.getSetCookie?.() ?? [];
  const cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
  if (!cookie.includes("session_token")) throw new Error("no session cookie from verify (" + vres.status + ")");
  return cookie;
}
async function api(cookie, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", origin: BASE, ...(cookie ? { cookie } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* binary/empty body */ }
  return { status: res.status, json, text };
}
async function startJourney(cookie) {
  const r = await api(cookie, "POST", "/api/buzzy/recipes/complaint-resolution/start", {});
  const jobId = r.json?.job?.id;
  if (r.status !== 201 || !jobId) throw new Error("complaint start failed " + r.status + ": " + r.text.slice(0, 200));
  return jobId;
}
async function say(cookie, jobId, message) {
  const r = await api(cookie, "POST", "/api/buzzy/chat", { jobId, message, model: "stand-in" });
  return r;
}

async function suite() {
  const run = "bug1" + Date.now().toString(36);
  const email = "bz-bug1-" + run + "@test.local";
  console.log("base=" + BASE + " stub=" + STUB + " run=" + run);
  const cookie = await signIn(email);
  console.log("PASS  sign-in via magic link");

  const jobId = await startJourney(cookie);
  console.log("PASS  journey started: " + jobId);

  // The QA turns (room 16851 bug 1):
  // T1: "The customer wrote on Dec 2 that the printer we sold them arrived dead..."
  // T2: "It was delivered broken on Dec 2, the box was open and nobody has replied since."
  // T3: "Please label the facts, the options and the timeline separately."
  const turns = [
    "The customer wrote on Dec 2 that the printer we sold them arrived dead, and nobody from your team has replied. I'm willing to offer a replacement.",
    "It was delivered broken on Dec 2, the box was open and nobody has replied since.",
    "Please label the facts, the options and the timeline separately.",
  ];

  let failures = 0;
  const assert = (ok, what, extra) => {
    console.log((ok ? "PASS  " : "FAIL  ") + what + (extra ? "  — " + extra : ""));
    if (!ok) failures += 1;
  };

  const seen = [];
  for (let i = 0; i < turns.length; i++) {
    console.log(`\n━━━ TURN ${i + 1} ━━━`);
    const r = await say(cookie, jobId, turns[i]);
    console.log("status=" + r.status);
    if (r.json) {
      console.log("ok=" + r.json.ok);
      console.log("draft=" + (r.json.draft ? "true" : "false"));
      console.log("draftText=" + (r.json.draftText ? r.json.draftText.length + " chars" : "null"));
      console.log("warning=" + (r.json.warning ?? "null"));
      console.log("review=" + JSON.stringify(r.json.review ?? null, null, 2));
      console.log("oneMode=" + JSON.stringify(r.json.oneMode ?? null));
      if (r.json.reply) console.log("reply=" + r.json.reply.slice(0, 120) + (r.json.reply.length > 120 ? "…" : ""));
    } else {
      console.log("text=" + r.text.slice(0, 200));
    }
    seen.push(r.json);
  }

  // ── The regression pins (QA bug 1, room 16851 item 1) ──────────────────
  // T1/T2 are interview narration: they must NOT deliver (arming them would
  // reopen the 16249 shape — a question answered with a Library draft).
  for (const i of [0, 1]) {
    const j = seen[i];
    assert(!j || !j.draft, `turn ${i + 1} (interview narration) does not deliver`, "draft=" + JSON.stringify(j?.draft ?? null));
    assert(!j || !Array.isArray(j.review) || j.review.length === 0, `turn ${i + 1} carries no review`, JSON.stringify(j?.review ?? null));
  }
  // T3 is the delivery ask: the gate must open, the deliverable must be a
  // draft, and the complaint checks must run — the fabricated "December 16"
  // the owner never gave must draw the dates_sourced warning.
  const t3 = seen[2];
  assert(t3 && t3.draft === true, "turn 3 (delivery ask) opens the deliverable gate", "draft=" + JSON.stringify(t3?.draft ?? null));
  const dates = Array.isArray(t3?.review) ? t3.review.find((c) => c.label === "Dates traced") : null;
  assert(dates && dates.verdict === "warning", "turn 3 review warns on the unsourced date", JSON.stringify(dates ?? null));
  assert(/december 16/i.test((dates && dates.detail) || ""), "…and names the date it caught", (dates && dates.detail) || "");

  console.log(
    failures === 0
      ? "\nALL PASS — bug 1 fixed: the delivery turn reviews, the interview turns do not."
      : `\n${failures} FAILURE(S) — bug 1 still open.`,
  );
  if (failures > 0) {
    await stop();
    process.exit(1);
  }
}

try {
  await boot();
  await suite();
  await stop();
  process.exit(0);
} catch (err) {
  console.error("FAIL  " + (err && err.stack ? err.stack : err));
  await stop();
  process.exit(1);
}