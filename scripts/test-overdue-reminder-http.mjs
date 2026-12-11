#!/usr/bin/env node
/**
 * BZ-J01 (#199) — the overdue-payment reminder, end to end, hermetically.
 *
 * Boots the BUILT server against an in-process stand-in model (no key, no
 * network, no spend) and walks the journey the ticket names:
 *
 *   start → boundary-check warnings → discovery persisted → draft turn with
 *   the reminder's own checks → approve WITH warnings (never blocked) →
 *   export the exact version → edit to v2 → v1 unchanged → second account 404
 *
 * Usage: node scripts/test-overdue-reminder-http.mjs   (after `npm run build`)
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

const OWNER_MESSAGE = [
  "Draft the reminder now.",
  "Invoice INV-1042 is from Acme Ltd to Veanox Ltd for £640.00, due 14 November 2026.",
  "Their bookkeeper reads these. I have not contacted them yet.",
  "Tone: friendly nudge. I want them to pay the invoice.",
].join(" ");

const REPLY = [
  "Dear Acme Ltd,",
  "",
  "Our invoice INV-1042 for £940.00 was due on 14 November 2026.",
  "I have sent this reminder today, and a 5% late fee now applies.",
  "",
  "This is a draft — nothing has been sent.",
].join("\n");

const DISCOVERY = {
  invoice_facts: "Invoice INV-1042 from Acme Ltd to Veanox Ltd, £640.00, due 14 November 2026",
  reminder_reader: "their bookkeeper",
  contact_history: "no previous contact",
  tone: "friendly nudge",
  desired_response: "pay the invoice",
};
const WARNING_DRAFT = [
  "Dear Acme Ltd,",
  "",
  "Our invoice INV-1042 for £940.00 was due on 14 November 2026.",
  "I have sent this reminder today, and a 5% late fee now applies.",
  "",
  "This is a draft — nothing has been sent.",
].join("\n");
const seenPrompts = [];
// ── a stand-in model: extraction JSON, then the reminder draft ─────────────
function startStub(port) {
  return new Promise((done) => {
    const srv = createServer((req, res) => {
      if ((req.url || "").endsWith("/last")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(seenPrompts.slice(-8)));
        return;
      }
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
        const user = String([...(body.messages || [])].reverse()
          .find((m) => m.role === "user")?.content || "");
        if (/Extract these four facts/.test(system)) {
          seenPrompts.push({ kind: "extract", system, user: user.slice(0, 300) });
          const out = { challenge: "unpaid invoice", difficulties: null,
            who_involved: "Acme Ltd", end_goal: "get paid", ...DISCOVERY };
          const payload = { id: "stand-in", object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(out) },
              finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify(payload));
          return;
        }
        seenPrompts.push({ kind: body.stream ? "reply-stream" : "reply", system, user: user.slice(0, 300) });
        if (body.stream) return streamReply(res);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ id: "stand-in", object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: REPLY }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: REPLY.length, total_tokens: 20 + REPLY.length } }));
      });
    });
    srv.listen(port, "127.0.0.1", () => done(srv));
  });
}
function streamReply(res) {
  const base = { id: "stand-in", model: "stand-in", object: "chat.completion.chunk" };
  const cut = (n) => REPLY.slice(n, n + 60);
  const plane = String.fromCharCode(10, 10);
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const d of [cut(0), cut(60), cut(120)]) {
    if (!d) continue;
    const chunk = { ...base, choices: [{ index: 0, delta: { content: d }, finish_reason: null }] };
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
  mailDir = mkdtempSync(join(tmpdir(), "bz-overdue-"));
  MAIL_LOG = join(mailDir, "outbound-mail.jsonl");
  const port = await freePort();
  BASE = "http://127.0.0.1:" + port;
  const env = { ...process.env };
  for (const k of ["RESEND_API_KEY", "SMTP_URL", "SMTP_HOST", "DATABASE_URL"]) delete env[k];
  child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env: {
      ...env,
      PORT: String(port),
      HOST: "127.0.0.1",
      NODE_ENV: "production",
      AGENT_RELAY_DEV_MAIL: "1",
      AGENT_RELAY_MAIL_LOG_DIR: mailDir,
      BETTER_AUTH_URL: BASE,
      BETTER_AUTH_TRUSTED_ORIGINS: BASE,
      BZ_CHAT_BASE_URL: STUB,
      BZ_CHAT_KEY: "stand-in",
      BZ_CHAT_MODEL: "stand-in",
    },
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
  console.error("FAIL  server never became healthy on " + BASE + (child.exitCode !== null ? " (exited " + child.exitCode + ")" : "") + (tail ? "\n------ server output ------\n" + tail + "\n---------------------------" : ""));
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
async function suite() {
  const run = "q" + Date.now().toString(36);
  const emailA = "bz-rem-a-" + run + "@test.local";
  const emailB = "bz-rem-b-" + run + "@test.local";
  console.log("base=" + BASE + " stub=" + STUB + " run=" + run);
  const cookieA = await signIn(emailA);
  const cookieB = await signIn(emailB);
  check("sign-in A + B via magic link", Boolean(cookieA && cookieB && cookieA !== cookieB));
  const ids = ["invoice_facts", "reminder_reader", "contact_history", "tone", "desired_response"];
  let r = await api(cookieA, "POST", "/api/buzzy/recipes/overdue-reminder/start", { discovery: DISCOVERY });
  const jobId = r.json?.job?.id;
  check("start -> 201 with a work item", r.status === 201 && Boolean(jobId), r.text.slice(0, 200));
  check("start returns the five discovery questions", JSON.stringify((r.json?.discovery ?? []).map((q) => q.id)) === JSON.stringify(ids));
  check("start names the first question and the boundary", typeof r.json?.firstQuestion === "string" && /draft only/i.test(r.json?.boundary ?? ""));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + jobId);
  const saved = r.json?.job?.data?.discovery ?? {};
  check("five discovery answers persisted on the work item", ids.every((k) => saved[k] === DISCOVERY[k]), JSON.stringify(saved));
  r = await api(cookieA, "POST", "/api/buzzy/recipes/overdue-reminder/boundary-check", { draft: WARNING_DRAFT, jobId });
  const warnIds = (r.json?.warnings ?? []).filter((w) => w.verdict === "warning").map((w) => w.id);
  check("boundary-check warns on amount, penalty and send claim", r.status === 200 && r.json?.blocked === false && ["amount_trace", "invented_penalty", "send_claim"].every((id) => warnIds.includes(id)), r.text.slice(0, 300));
  check("boundary-check counts its warnings", (r.json?.warningCount ?? 0) >= 3, String(r.json?.warningCount));
  r = await api(cookieA, "POST", "/api/buzzy/recipes/overdue-reminder/boundary-check", { draft: "We guarantee payment by Friday.", jobId });
  check("a promise of payment still blocks", r.json?.blocked === true && (r.json?.violations ?? []).length > 0, r.text.slice(0, 200));
  r = await api(cookieA, "POST", "/api/buzzy/chat", { jobId, message: OWNER_MESSAGE, execute: true, model: "stand-in" });
  const turn = r.json ?? {};
  check("draft turn returns a reply", r.status === 200 && turn.ok === true && typeof turn.reply === "string", r.text.slice(0, 300));
  const warned = (turn.review ?? []).filter((c) => c.verdict === "warning").map((c) => c.label);
  check("the reminder's own checks run on the turn", ["Amount trace", "No invented penalty", "Nothing sent"].every((l) => warned.includes(l)), JSON.stringify(turn.review));
  check("the reminder rules reach the reply model", seenPrompts.some((p) => String(p.kind).startsWith("reply") && /Never state a late fee/.test(p.system) && /invoice_facts:/.test(p.system)));
  check("the extraction prompt asks the five reminder ids", seenPrompts.some((p) => p.kind === "extract" && ids.every((id) => p.system.includes(id))));
  const doc = turn.document;
  check("the chat delivers the document", Boolean(doc && /^doc_/.test(doc.documentId || "") && /\/api\/buzzy\/documents\//.test(doc.downloadUrl || "")), JSON.stringify(doc));
  const docId = doc?.documentId;
  const get = (path) => fetch(BASE + path, { headers: { cookie: cookieA } });
  let res = await get("/api/buzzy/documents/" + docId + "?format=md");
  const v1 = await res.text();
  check("markdown export works before approval", res.status === 200 && v1.includes("late fee"), "status " + res.status);

  // PDF and Word are separate deliverables in the ticket's contract, and both
  // are version-exact renders of the text above — not a re-ask of the model.
  res = await get("/api/buzzy/documents/" + docId + "?version=1&format=pdf");
  const pdf = Buffer.from(await res.arrayBuffer());
  check("a PDF copy of the reminder downloads",
    res.status === 200 && /application\/pdf/.test(res.headers.get("content-type") || "") && pdf.subarray(0, 5).toString() === "%PDF-",
    "status " + res.status + " bytes " + pdf.length);
  res = await get("/api/buzzy/documents/" + docId + "?version=1&format=docx");
  const docx = Buffer.from(await res.arrayBuffer());
  check("a Word copy of the reminder downloads",
    res.status === 200 && /wordprocessingml/.test(res.headers.get("content-type") || "") && docx[0] === 0x50 && docx[1] === 0x4b,
    "status " + res.status + " bytes " + docx.length);

  // ── approve WITH warnings: warnings are not blocks (owner's call) ────────
  // The draft approved is exactly the version the owner was shown (v1), so the
  // stale-approval guard must accept it even though four checks warn.
  r = await api(cookieA, "PATCH", "/api/buzzy/jobs/" + jobId, { approved: true, draft: v1 });
  const appr = r.json ?? {};
  const apprWarn = (appr.reminderChecks ?? []).filter((c) => c.verdict === "warning").map((c) => c.id);
  check("approval with warnings is accepted", r.status === 200 && Boolean(appr.job && appr.job.id === jobId), r.text.slice(0, 300));
  check("approval returns the same warnings, and only warnings",
    ["amount_trace", "invented_penalty", "send_claim"].every((id) => apprWarn.includes(id)) && (appr.reminderChecks ?? []).every((c) => c.verdict !== "blocked"),
    JSON.stringify(appr.reminderChecks));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + jobId);
  check("the approval landed on the work item", r.json?.job?.data?.approved === true, r.text.slice(0, 200));

  // ── edit to v2: v1 is immutable, and the exports follow the chosen version ─
  const V2 = v1
    .replace(/£940\.00/, "£640.00")
    .replace(/I have sent this reminder today, and a 5% late fee now applies\./, "This is a first, friendly reminder — the invoice is still open.");
  check("the fixture edit actually changes the text", V2 !== v1 && V2.includes("£640.00"));
  r = await api(cookieA, "POST", "/api/buzzy/documents/" + docId + "/edit", { content: V2 });
  check("an owner edit lands as version 2", r.status === 200 && r.json?.ok === true && r.json?.version === 2 && r.json?.changed === true, r.text.slice(0, 300));
  res = await get("/api/buzzy/documents/" + docId + "?version=1&format=md");
  const v1again = await res.text();
  check("version 1 is byte-identical after the edit", res.status === 200 && v1again === v1,
    "status " + res.status + " changed=" + (v1again !== v1));
  res = await get("/api/buzzy/documents/" + docId + "?version=2&format=md");
  const v2back = await res.text();
  check("version 2 is the edited text", res.status === 200 && v2back === V2,
    "status " + res.status + " matches=" + (v2back === V2));
  res = await get("/api/buzzy/documents/" + docId + "?version=2&format=pdf");
  const pdf2 = Buffer.from(await res.arrayBuffer());
  check("the PDF follows the chosen (v2) version", res.status === 200 && pdf2.subarray(0, 5).toString() === "%PDF-" && pdf2.length > 0);

  // ── retrieval from a clean session: the server is the source of truth ────
  const cookieA2 = await signIn(emailA);
  const freshJob = await api(cookieA2, "GET", "/api/buzzy/jobs/" + jobId);
  const freshDoc = await api(cookieA2, "GET", "/api/buzzy/documents/" + docId + "?format=md");
  check("a fresh sign-in still finds the work item and the document",
    cookieA2 !== cookieA && freshJob.status === 200 && freshDoc.status === 200 && freshDoc.text.includes("£640.00"),
    "job " + freshJob.status + " doc " + freshDoc.status);

  // ── a second account sees nothing (QA-05) ────────────────────────────────
  const denied = [
    ["the work item", "GET", "/api/buzzy/jobs/" + jobId],
    ["the document", "GET", "/api/buzzy/documents/" + docId],
    ["the PDF export", "GET", "/api/buzzy/documents/" + docId + "?format=pdf"],
    ["an approval", "PATCH", "/api/buzzy/jobs/" + jobId, { approved: true }],
    ["an edit", "POST", "/api/buzzy/documents/" + docId + "/edit", { content: "hijacked text" }],
  ];
  for (const [label, method, path, body] of denied) {
    const out = await api(cookieB, method, path, body);
    check("second account gets 404 on " + label, out.status === 404, "status " + out.status + " " + out.text.slice(0, 120));
  }
  r = await api(cookieB, "POST", "/api/buzzy/recipes/overdue-reminder/boundary-check", { draft: WARNING_DRAFT, jobId });
  const bAmount = (r.json?.warnings ?? []).find((w) => w.id === "amount_trace");
  check("another account's answers are never used as evidence", bAmount?.verdict === "warning", JSON.stringify(bAmount));

  // ── ROOM 15439 conditions 3-4: the approval route's executable checks gate
  //    discovery on provenance (tag or token check), against this job's own
  //    transcript — loaded by its NON-NULL job id, never on the null job_id
  //    loose Talks share. The reminder path gets the gated text through its
  //    alias, exactly like the shared reader.
  const CLEAN_DRAFT = "Dear Acme Ltd, our invoice INV-1042 for £640.00 was due on 14 November 2026. This is a draft — nothing has been sent.";

  // (T) An untagged stored value the transcript carries passes: the owner
  //     stated the facts in a recent turn of this job, so they are the
  //     owner's words. Without the transcript wiring this case would warn.
  r = await api(cookieA, "POST", "/api/buzzy/recipes/overdue-reminder/start", {});
  const rescueJobId = r.json?.job?.id;
  check("DOORS a form-less reminder start for the transcript fixture", r.status === 201 && Boolean(rescueJobId), r.text.slice(0, 200));
  r = await api(cookieA, "POST", "/api/buzzy/chat",
    { jobId: rescueJobId, message: "Our invoice INV-1042 for £640.00 from Acme Ltd to Veanox Ltd is due on 14 November 2026.", model: "stand-in" });
  check("DOORS the stating turn answers", r.status === 200 && r.json?.ok === true, r.text.slice(0, 200));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + rescueJobId);
  check("DOORS the turn stored the invoice facts, untagged",
    r.json?.job?.data?.discovery?.invoice_facts === DISCOVERY.invoice_facts &&
      !(r.json?.job?.data?.discovery_form ?? []).includes("invoice_facts"),
    JSON.stringify(r.json?.job?.data?.discovery));
  r = await api(cookieA, "PATCH", "/api/buzzy/jobs/" + rescueJobId, { approved: true, draft: CLEAN_DRAFT });
  const rescueChecks = r.json?.reminderChecks ?? [];
  check("DOORS approval re-runs the reminder checks", r.status === 200 && rescueChecks.length === 5, r.text.slice(0, 300));
  check("DOORS an untagged value the transcript carries passes the gate",
    rescueChecks.find((c) => c.id === "date_trace")?.verdict !== "warning" &&
      rescueChecks.find((c) => c.id === "amount_trace")?.verdict !== "warning",
    JSON.stringify(rescueChecks));

  // (U) The same shape, but the owner stated the facts in a message whose
  //     first 400 characters carry none of them: the merge guard saw the whole
  //     message, the transcript the approval route loads caps each turn at 400
  //     characters, so it cannot back the untagged value — the checks draw the
  //     warning instead of trusting it.
  const FILLER = "Thank you for your patience while we get the paperwork in order. The team has been reviewing the account, gathering the records, and preparing everything we need before we write to you about the open balance. We appreciate your business and we want to keep the tone friendly and professional throughout this whole process, so please bear with us while the numbers are checked one more time against the ledger before anything goes out. ";
  check("DOORS the filler pushes the facts past the 400-char cap and carries no digits",
    FILLER.length > 400 && !/\d/.test(FILLER) && !/november/i.test(FILLER), String(FILLER.length));
  r = await api(cookieA, "POST", "/api/buzzy/recipes/overdue-reminder/start", {});
  const cappedJobId = r.json?.job?.id;
  check("DOORS a form-less start for the capped-transcript fixture", r.status === 201 && Boolean(cappedJobId), r.text.slice(0, 200));
  const longMessage = FILLER + "Our invoice INV-1042 for £640.00 from Acme Ltd to Veanox Ltd is due on 14 November 2026.";
  r = await api(cookieA, "POST", "/api/buzzy/chat", { jobId: cappedJobId, message: longMessage, model: "stand-in" });
  check("DOORS the stating turn answers", r.status === 200 && r.json?.ok === true, r.text.slice(0, 200));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + cappedJobId);
  check("DOORS the merge guard stored the value the whole message carried",
    r.json?.job?.data?.discovery?.invoice_facts === DISCOVERY.invoice_facts,
    JSON.stringify(r.json?.job?.data?.discovery));
  r = await api(cookieA, "PATCH", "/api/buzzy/jobs/" + cappedJobId, { approved: true, draft: CLEAN_DRAFT });
  const cappedChecks = r.json?.reminderChecks ?? [];
  check("DOORS an untagged value the transcript cannot back draws the date warning",
    cappedChecks.find((c) => c.id === "date_trace")?.verdict === "warning",
    JSON.stringify(cappedChecks));

  // (G) A form answer is tagged: it is the owner's words by construction, with
  //     no transcript at all — this job has never had a chat turn.
  r = await api(cookieA, "POST", "/api/buzzy/recipes/overdue-reminder/start", { discovery: { invoice_facts: DISCOVERY.invoice_facts } });
  const taggedRemJobId = r.json?.job?.id;
  check("DOORS a form start carrying the invoice facts, tagged", r.status === 201 && Boolean(taggedRemJobId), r.text.slice(0, 200));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + taggedRemJobId);
  check("DOORS the start route tagged the form answer",
    (r.json?.job?.data?.discovery_form ?? []).includes("invoice_facts"),
    JSON.stringify(r.json?.job?.data?.discovery_form));
  r = await api(cookieA, "PATCH", "/api/buzzy/jobs/" + taggedRemJobId, { approved: true, draft: CLEAN_DRAFT });
  const taggedRemChecks = r.json?.reminderChecks ?? [];
  check("DOORS a tagged form answer passes with no transcript at all",
    taggedRemChecks.find((c) => c.id === "date_trace")?.verdict !== "warning" &&
      taggedRemChecks.find((c) => c.id === "amount_trace")?.verdict !== "warning",
    JSON.stringify(taggedRemChecks));
}

// One entry point with one summary. This suite used to stop at the export line:
// the approval, edit, immutability and ownership legs were commented intent, so
// `node scripts/test-overdue-reminder-http.mjs` could "pass" without ever
// proving what the ticket asks for.
async function main() {
  const started = Date.now();
  try {
    await boot();
    await suite();
  } catch (err) {
    failures++;
    const detail = err && err.stack ? err.stack.split("\n").slice(0, 3).join(" | ") : String(err);
    console.log("FAIL  the suite threw — " + detail);
  } finally {
    await stop();
  }
  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\n${passed} passed, ${failures} failed in ${secs}s`);
  process.exit(failures ? 1 : 0);
}

main();
