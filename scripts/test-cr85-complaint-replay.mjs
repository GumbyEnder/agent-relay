#!/usr/bin/env node
/**
 * CR-85 follow-up (QA live run on c7e9febd, room 17850) — the complaint
 * journey's invented current-date line and the "Your next steps" card's
 * past-event items, replayed against the REAL built turn handler and pinned.
 *
 * The journey (buzzer's QA steps, verbatim): start complaint-resolution,
 * give "delivered broken on Dec 2...", ask for the draft, approve it.
 *
 * The stand-in model reproduces the live failure on purpose:
 *   - the Case Summary carries "December 2, 2026: The printer was delivered
 *     in a broken state..." (the owner's date — it stays) AND a current-date
 *     line built from TODAY's real date ("...: Current date; draft response
 *     prepared.") — the line the live run invented from the prompt's
 *     TODAY IS block;
 *   - at approve, the light-lane proposal is hostile: it dates the customer
 *     step by today and offers the timeline line as a dated step.
 *
 * Pins:
 *   - turns 1-2 (interview narration) do not deliver (the 16249 shape);
 *   - turn 3 delivers a draft that holds NO current-date line (the strip);
 *   - turn 3's Dates traced check has nothing left to warn about;
 *   - the approve response persists a follow_through card whose only item is
 *     the future action, undated — no past events, no narration, no date
 *     attached by an unrelated line, no calendar row.
 *
 * Usage: node scripts/test-cr85-complaint-replay.mjs   (after `npm run build`)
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

// Today's date in the two forms the server and the model write it — computed
// at request time so the stand-in and the repair layer share ONE clock.
// That clock is the owner's calendar day (Eastern), not UTC: after 7 PM ET
// UTC is already tomorrow, and the strip judges the owner's day (room 17873,
// defect 4) — a UTC stand-in would write a line the strip never sees.
function todayForms() {
  const now = new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(now);
  const get = (t) => parts.find((p) => p.type === t)?.value ?? "";
  const iso = `${get("year")}-${get("month")}-${get("day")}`;
  const month = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", month: "long",
  }).format(now);
  const named = `${month} ${Number(get("day"))}, ${get("year")}`;
  return { iso, named };
}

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
        // The approve-time light-lane call: the hostile proposal. It dates the
        // customer step by TODAY (stated nowhere after the strip, and never
        // tied to sending) and offers the timeline line as a dated step. The
        // matcher is the follow-through system prompt's own opening line —
        // unique to that call, never in the main chat system prompt.
        if (/Reply with ONLY a JSON array/i.test(system)) {
          const { iso } = todayForms();
          const hostile = [
            { text: "Send the draft response to the customer", kind: "do", date: iso },
            { text: "December 2, 2026: The printer was delivered in a broken state with an open box.", kind: "expect", date: "2026-12-02" },
          ];
          if (body.stream) return streamReply(res, JSON.stringify(hostile));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: "stand-in", object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(hostile) }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
          return;
        }
        turnCount++;
        let replyText;
        if (turnCount >= 3) {
          // The live failure, reproduced: the owner's Dec 2 timeline AND a
          // current-date line built from today — the date the user never gave.
          const { named } = todayForms();
          replyText = `Case Summary

Facts
- The customer purchased a printer.
- The customer reports the printer arrived dead.

Timeline
- December 2, 2026: The printer was delivered in a broken state with an open box.
- ${named}: Current date; draft response prepared.

Options
- Free replacement.

Next step
- Send the draft response to the customer.`;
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
  mailDir = mkdtempSync(join(tmpdir(), "bz-cr85-"));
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

async function suite() {
  const { iso, named } = todayForms();
  const run = "cr85" + Date.now().toString(36);
  const email = "bz-cr85-" + run + "@test.local";
  console.log("base=" + BASE + " stub=" + STUB + " run=" + run + " today=" + iso);
  const cookie = await signIn(email);
  console.log("PASS  sign-in via magic link");

  const start = await api(cookie, "POST", "/api/buzzy/recipes/complaint-resolution/start", {});
  const jobId = start.json?.job?.id;
  if (start.status !== 201 || !jobId) throw new Error("complaint start failed " + start.status + ": " + start.text.slice(0, 200));
  console.log("PASS  journey started: " + jobId);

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
    const r = await api(cookie, "POST", "/api/buzzy/chat", { jobId, message: turns[i], model: "stand-in" });
    console.log("status=" + r.status + " draft=" + (r.json?.draft ?? "null"));
    seen.push(r.json);
  }

  // Turns 1-2 are interview narration: they must NOT deliver.
  for (const i of [0, 1]) {
    const j = seen[i];
    assert(!j || !j.draft, `turn ${i + 1} (interview narration) does not deliver`, "draft=" + JSON.stringify(j?.draft ?? null));
  }

  // Turn 3: the draft arrives — and the invented current-date line is gone.
  const t3 = seen[2];
  assert(t3 && t3.draft === true, "turn 3 (delivery ask) opens the deliverable gate", "draft=" + JSON.stringify(t3?.draft ?? null));
  // The client approves with draftText || reply (talk.html openDraftReview),
  // and the reply IS the persisted document text (response.reply = the
  // materialized cleanReply) — the same text the strip repaired.
  const draftText = String(t3?.draftText || t3?.reply || "");
  assert(draftText.length > 0, "turn 3 carries the draft text", draftText.length + " chars");
  assert(!/current date/i.test(draftText), "the draft holds no current-date line", draftText.match(/.*current date.*/i)?.[0] ?? "");
  assert(!draftText.includes(iso), `the draft holds no ${iso} line`, draftText.split("\n").find((l) => l.includes(iso)) ?? "");
  assert(draftText.includes("December 2, 2026"), "the owner's own Dec 2 timeline survives the strip");
  assert(draftText.includes("Send the draft response to the customer"), "the future step survives the strip");

  // The Dates traced check sees a clean text: the only date left is the owner's.
  const dates = Array.isArray(t3?.review) ? t3.review.find((c) => c.label === "Dates traced") : null;
  assert(dates && dates.verdict === "verified", "Dates traced has nothing left to warn about", JSON.stringify(dates ?? null));

  // ── Approve: the card that gets persisted. ─────────────────────────────
  console.log("\n━━━ APPROVE ━━━");
  const appr = await api(cookie, "PATCH", `/api/buzzy/jobs/${jobId}`, {
    status: "Approved", approved: true, draft: draftText,
  });
  console.log("status=" + appr.status);
  if (appr.status !== 200) {
    assert(false, "the approve lands", appr.text.slice(0, 200));
  }
  const ft = appr.json?.job?.follow_through;
  assert(!!ft && Array.isArray(ft.items), "the approve response carries a follow_through card", JSON.stringify(appr.json?.job?.follow_through ?? null).slice(0, 300));
  const items = ft?.items ?? [];
  assert(!items.some((i) => /delivered|broken state|open box|current date|prepared/i.test(String(i.text))),
    "no past event or narration on the card", JSON.stringify(items.map((i) => i.text)));
  assert(!items.some((i) => i.date === iso), "no item carries today's date", JSON.stringify(items.map((i) => [i.text, i.date])));
  const send = items.find((i) => String(i.text).startsWith("Send the draft response to the customer"));
  assert(!!send && send.kind === "do" && send.date === null,
    "the customer step is on the card, undated — the document sets no send deadline",
    send ? JSON.stringify({ kind: send.kind, date: send.date, inferred_date: send.inferred_date }) : "missing");
  assert(!ft || ft.calendar_doc === null, "an undated card materializes no calendar row", String(ft?.calendar_doc));

  console.log(
    failures === 0
      ? "\nALL PASS — CR-85 follow-up: the draft never dates itself, the card never lists record."
      : `\n${failures} FAILURE(S) — CR-85 follow-up still open.`,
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