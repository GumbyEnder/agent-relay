#!/usr/bin/env node
/**
 * Review 17095 (items 1-3) — the complaint-resolution journey captures the
 * owner's real answers, ignores the non-answers, and advances past a skip,
 * hermetically through the REAL turn handler.
 *
 * The unit test (test-interview-capture.ts) pins isNonAnswer and
 * captureInterviewAnswer in isolation. This harness proves the same three
 * rules on the SERVER PATH — the actual /api/buzzy/chat turn, the actual
 * capture wiring in server.ts, the actual persisted job row — which is what
 * 17095 item 4 asked for:
 *
 *   item 1: real answers ("I want to keep the customer", "Who did it was the
 *           plumber", "No, the roof leaked as well", …) are stored verbatim in
 *           the slot the interview asked — the guard used to reject them.
 *   item 2: question-backs without a "?", corrections and off-topic small talk
 *           ("Which one", "Huh", "Sorry, I meant …", "hello there") store
 *           nothing — the guard used to miss them.
 *   item 3: an explicit skip CONSUMES the slot it was given, so the next
 *           turn's answer lands in the NEXT slot — the repro stored the parties
 *           answer in the skipped what_happened.
 *
 * The stand-in model returns null extraction, so the DETERMINISTIC CAPTURE is
 * the only path that can fill a slot — exactly the QA bug-2 shape. No key, no
 * network, no spend. "Produce a clean sheet" is deliberately absent: the
 * pre-existing isCommandAnswer gate (CR-47 B4) treats a command-verb start as a
 * command turn before capture runs; the unit test pins it at isNonAnswer level.
 *
 * Usage: node scripts/test-complaint-capture-http.mjs   (after `npm run build`)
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

const IDS = ["complaint_text", "what_happened", "parties", "policy_authority", "desired_outcome"];
// The stand-in asks; the assertions that bite are on the PERSISTED job row, not
// on the reply. A null extraction means capture is the only filler.
const QUESTION_REPLY = "Understood. What happened, with the dates you actually know?";

let BASE = "";
let MAIL_LOG = "";
let STUB = "";
let child = null;
let stub = null;
let mailDir = null;
let serverLog = "";

function startStub(port) {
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
          // Null extraction: the deterministic capture is the only filler.
          const out = { challenge: null, difficulties: null, who_involved: null, end_goal: null };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: "stand-in", object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(out) }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
          return;
        }
        const replyText = QUESTION_REPLY;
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
  mailDir = mkdtempSync(join(tmpdir(), "bz-ccap-"));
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
let failures = 0;
let passed = 0;
function check(name, cond, detail = "") {
  if (cond) { passed++; console.log("PASS  " + name); return; }
  failures++;
  console.log("FAIL  " + name + (detail ? "  — " + detail : ""));
}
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
async function jobData(cookie, jobId) {
  const r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobId);
  return (r.json?.job ?? {}).data ?? {};
}
async function say(cookie, jobId, message) {
  const r = await api(cookie, "POST", "/api/buzzy/chat", { jobId, message, model: "stand-in" });
  return r;
}

async function suite() {
  const run = "cc" + Date.now().toString(36);
  const email = "bz-ccap-" + run + "@test.local";
  console.log("base=" + BASE + " stub=" + STUB + " run=" + run);
  const cookie = await signIn(email);
  check("sign-in via magic link", Boolean(cookie));

  // ── item 1: real answers are stored verbatim in the asked slot ───────────
  // One answer per turn; the null stand-in extraction means the deterministic
  // capture is the only filler. Each string is one 17095 item-1 "real answer".
  {
    const jobId = await startJourney(cookie);
    const answers = [
      ["complaint_text", "The customer wrote that the roof leaked on 3 November and the hallway ceiling came down."],
      ["what_happened", "No, the roof leaked as well"],
      ["parties", "Who did it was the plumber"],
      ["policy_authority", "I need a refund and an apology"],
      ["desired_outcome", "I want to keep the customer"],
    ];
    for (const [, message] of answers) {
      const r = await say(cookie, jobId, message);
      check(`item 1: the answer turn gets a reply (${message.slice(0, 24)}…)`, r.status === 200 && r.json?.ok === true, r.text.slice(0, 160));
    }
    const data = await jobData(cookie, jobId);
    const discovery = data.discovery ?? {};
    for (const [id, expected] of answers) {
      check(`item 1: ${id} holds the owner's words verbatim`, discovery[id] === expected, JSON.stringify(discovery[id]));
    }
    check("item 1: no slot was skipped", (data.discovery_skipped ?? []).length === 0, JSON.stringify(data.discovery_skipped));
  }

  // ── item 2: question-backs, corrections and small talk store nothing ─────
  {
    const jobId = await startJourney(cookie);
    const nonAnswers = [
      "Which one",
      "Huh",
      "I don't understand",
      "Sorry, I meant the tenant only",
      "hello there",
      "What do you mean by what happened?",
      // 17102 item 2 (regression at 1be49be7): the narrowed request guard let
      // each of these through — on the review build it was STORED in the next
      // empty slot (complaint_text, what_happened, parties, policy_authority,
      // desired_outcome). None may be stored.
      "what does that mean",
      "Who is involved",
      "What happened",
      "Come again",
      "Sorry what",
      // 17120 smaller list: still stored at c82c168b. The anchored legs catch
      // them; the six real answers from 17120 are pinned at unit level
      // (test-interview-capture.ts section 21) so nothing here may eat them.
      "sorry",
      "pardon",
      "Who all is involved",
      "what's going on",
      "which one is it",
      "please repeat",
    ];
    for (const message of nonAnswers) {
      await say(cookie, jobId, message);
    }
    const data = await jobData(cookie, jobId);
    const discovery = data.discovery ?? {};
    const stored = IDS.filter((id) => typeof discovery[id] === "string" && discovery[id].trim());
    check("item 2: none of the non-answers was stored", stored.length === 0, JSON.stringify(discovery));
    check("item 2: no slot was skipped by a non-answer", (data.discovery_skipped ?? []).length === 0, JSON.stringify(data.discovery_skipped));
  }

  // ── item 3: a skip consumes the slot; the next answer lands in the next ──
  // The 17095 repro: "skip" on what_happened, then the parties answer used to
  // be stored in what_happened. It must land in parties, and what_happened must
  // stay empty and be recorded as skipped.
  {
    const jobId = await startJourney(cookie);
    await say(cookie, jobId, "The customer says the ceiling came down without warning.");
    await say(cookie, jobId, "skip");
    const afterSkip = await jobData(cookie, jobId);
    check("item 3: the skipped slot is recorded, not filled", (afterSkip.discovery_skipped ?? []).includes("what_happened"), JSON.stringify(afterSkip.discovery_skipped));
    check("item 3: the skipped slot holds no value", !(afterSkip.discovery ?? {}).what_happened, JSON.stringify(afterSkip.discovery));
    await say(cookie, jobId, "The tenant and our building manager.");
    const data = await jobData(cookie, jobId);
    const discovery = data.discovery ?? {};
    check("item 3: the next answer lands in parties", discovery.parties === "The tenant and our building manager.", JSON.stringify(discovery.parties));
    check("item 3: the skipped what_happened stays empty", !discovery.what_happened, JSON.stringify(discovery.what_happened));
    check("item 3: what_happened is still recorded as skipped", (data.discovery_skipped ?? []).includes("what_happened"), JSON.stringify(data.discovery_skipped));
  }

  // ── the journey opener still stores nothing (#764 guard, server path) ────
  {
    const jobId = await startJourney(cookie);
    await say(cookie, jobId, "Hi, I'd like a complaint reply please.");
    const data = await jobData(cookie, jobId);
    const discovery = data.discovery ?? {};
    const stored = IDS.filter((id) => typeof discovery[id] === "string" && discovery[id].trim());
    check("opener: the greeting request persisted no discovery answer", stored.length === 0, JSON.stringify(discovery));
  }
}

try {
  await boot();
  await suite();
  await stop();
  console.log(failures === 0 ? "ok — " + passed + " checks" : failures + " FAILED (" + passed + " passed)");
  process.exit(failures === 0 ? 0 : 1);
} catch (err) {
  console.error("FAIL  " + (err && err.stack ? err.stack : err));
  await stop();
  process.exit(1);
}