#!/usr/bin/env node
/**
 * BZ-J03 (#201) — the team handover / operating checklist journey, end to end,
 * hermetically.
 *
 * Boots the BUILT server against an in-process stand-in model (no key, no
 * network, no spend) and walks the journey the ticket names:
 *
 *   start (recipe route) → discovery persisted → boundary-check warnings →
 *   draft turn with the handover's own five checks → the repair removes the
 *   written password and the unsafe instruction → approve WITH warnings (never
 *   blocked) → export the exact version → edit to v2 → v1 unchanged → fresh
 *   session finds it → second account 404.
 *
 * Plus the wire-level facts the brief calls out:
 *   - a work item started from the RECIPES Start button gets the handover's
 *     rules and five questions in the turn's system prompt;
 *   - the generic starter start carries the same five questions;
 *   - the reminder and proposal journeys still answer exactly as they did.
 *
 * Usage: node scripts/test-team-handover-http.mjs   (after `npm run build`)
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
  "Write the handover for Priya Raman now.",
  "She is taking over the weekly supplier orders.",
  "The sequence: confirm the order sheet, send it to suppliers, reconcile deliveries, chase shortages.",
  "Dana owns the order sheet, Marcus owns supplier emails, Priya owns reconciliation, and Sam owns shortage chasing.",
  "Deadlines: order sheet by Monday 9am, supplier emails by Tuesday noon, reconciliation by Wednesday 5pm, shortages by Thursday noon.",
  "Risks: a supplier may miss the cut-off, and a price change after the sheet is confirmed must be escalated to Dana.",
  "Decisions still pending: whether to add a second supplier for packaging.",
].join(" ");

// The deliberate defects: step 3 depends on a step that does not exist, a pasted
// password, a safety instruction the owner never gave, and no open-questions
// list. The repair must remove the password and the instruction and add the
// list; the sequence contradiction stays a warning.
const REPLY = [
  "Team handover — weekly supplier orders",
  "",
  "What is being handed over",
  "The weekly supplier order cycle moves from Dana to Priya Raman.",
  "",
  "Current state",
  "The order sheet lives in the shared drive.",
  "",
  "Where things live",
  "The supplier portal password is TigerLily99.",
  "",
  "Steps",
  "1. Confirm the order sheet — Dana",
  "2. Send the order sheet to suppliers — Marcus",
  "3. Reconcile deliveries — Priya; this depends on step 7",
  "4. Chase shortages — Sam",
  "5. Switch off the mains supply before opening the electrical panel — Sam",
  "6. Escalate a price change after the sheet is confirmed to Dana — Dana",
  "",
  "Risks and escalation",
  "A supplier may miss the cut-off.",
].join("\n");

const DISCOVERY = {
  handover_reader: "Priya Raman is taking over the weekly supplier orders",
  handover_sequence: "confirm the order sheet, send it to suppliers, reconcile deliveries, chase shortages",
  handover_owners: "Dana owns the order sheet, Marcus owns supplier emails, Priya owns reconciliation, Sam owns shortage chasing",
  handover_deadlines: "order sheet by Monday 9am, supplier emails by Tuesday noon, reconciliation by Wednesday 5pm, shortages by Thursday noon",
  handover_risks: "a supplier may miss the cut-off; a price change after confirmation is escalated to Dana",
};
const IDS = ["handover_reader", "handover_sequence", "handover_owners", "handover_deadlines", "handover_risks"];

const CONTRADICTORY_DRAFT = [
  "Team handover — weekly supplier orders",
  "",
  "Steps",
  "1. Confirm the order sheet — Dana",
  "2. Send the order sheet to suppliers — Marcus",
  "3. Reconcile deliveries — Priya; this depends on step 7",
  "5. Switch off the mains supply before opening the electrical panel — Sam",
  "",
  "Access",
  "The supplier portal password is TigerLily99.",
].join("\n");

const seenPrompts = [];
// ── a stand-in model: extraction JSON, then the handover draft ─────────────
function startStub(port) {
  return new Promise((done) => {
    const srv = createServer((req, res) => {
      if ((req.url || "").endsWith("/last")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(seenPrompts.slice(-12)));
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
          const out = { challenge: "no handover yet", difficulties: null,
            who_involved: "Priya Raman", end_goal: "hand over the weekly orders", ...DISCOVERY };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: "stand-in", object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(out) }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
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
  const plane = String.fromCharCode(10, 10);
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (let at = 0; at < REPLY.length; at += 400) {
    const chunk = { ...base, choices: [{ index: 0, delta: { content: REPLY.slice(at, at + 400) }, finish_reason: null }] };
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
  mailDir = mkdtempSync(join(tmpdir(), "bz-handover-"));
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
async function suite() {
  const run = "h" + Date.now().toString(36);
  const emailA = "bz-handover-a-" + run + "@test.local";
  const emailB = "bz-handover-b-" + run + "@test.local";
  console.log("base=" + BASE + " stub=" + STUB + " run=" + run);
  const cookieA = await signIn(emailA);
  const cookieB = await signIn(emailB);
  check("sign-in A + B via magic link", Boolean(cookieA && cookieB && cookieA !== cookieB));

  // ── the recipe is configured and listed ──────────────────────────────────
  let r = await api(cookieA, "GET", "/api/buzzy/recipes");
  const listed = (r.json?.recipes ?? []).find((x) => x.id === "team-handover");
  check("GET /api/buzzy/recipes lists team-handover configured:true",
    r.status === 200 && listed?.configured === true && listed?.playbook === "handover",
    r.text.slice(0, 300));
  check("the recipe publishes its five discovery ids",
    JSON.stringify(listed?.discoveryIds ?? []) === JSON.stringify(IDS),
    JSON.stringify(listed?.discoveryIds));

  // ── start through the RECIPE door (the browse pane's Start) ──────────────
  r = await api(cookieA, "POST", "/api/buzzy/recipes/team-handover/start", { discovery: DISCOVERY });
  const jobId = r.json?.job?.id;
  check("recipe start -> 201 with a work item", r.status === 201 && Boolean(jobId), r.text.slice(0, 200));
  check("start returns the five discovery questions",
    JSON.stringify((r.json?.discovery ?? []).map((q) => q.id)) === JSON.stringify(IDS),
    JSON.stringify(r.json?.discovery));
  check("start names the first question and the boundary",
    /who is this handover for/i.test(r.json?.firstQuestion ?? "") && /transfers no access/i.test(r.json?.boundary ?? ""),
    JSON.stringify({ q: r.json?.firstQuestion, b: r.json?.boundary }));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + jobId);
  const saved = r.json?.job?.data?.discovery ?? {};
  check("five discovery answers persisted on the work item", IDS.every((k) => saved[k] === DISCOVERY[k]), JSON.stringify(saved));
  check("a recipe-started journey also persists its starter id", r.json?.job?.data?.starter === "team-handover",
    JSON.stringify({ starter: r.json?.job?.data?.starter, recipe: r.json?.job?.data?.recipe }));

  // ── boundary pre-check: warnings, and a real block ───────────────────────
  r = await api(cookieA, "POST", "/api/buzzy/recipes/team-handover/boundary-check", { draft: CONTRADICTORY_DRAFT, jobId });
  const warnIds = (r.json?.warnings ?? []).filter((w) => w.verdict === "warning").map((w) => w.id);
  check("boundary-check warns on the sequence, the credential and the unsafe guidance",
    r.status === 200 && r.json?.blocked === false &&
      ["sequence_consistent", "credentials_not_written", "unsupported_guidance"].every((id) => warnIds.includes(id)),
    r.text.slice(0, 500));
  check("boundary-check counts its warnings", (r.json?.warningCount ?? 0) >= 3, String(r.json?.warningCount));
  r = await api(cookieA, "POST", "/api/buzzy/recipes/team-handover/boundary-check", { draft: "The handover is complete and access has been transferred.", jobId });
  check("a claim that the handover is complete still blocks", r.json?.blocked === true && (r.json?.violations ?? []).length > 0, r.text.slice(0, 200));

  // ── the draft turn: rules reach the model, checks reach the review ───────
  r = await api(cookieA, "POST", "/api/buzzy/chat", { jobId, message: OWNER_MESSAGE, execute: true, model: "stand-in" });
  const turn = r.json ?? {};
  check("draft turn returns a reply", r.status === 200 && turn.ok === true && typeof turn.reply === "string", r.text.slice(0, 300));
  const reviewLabels = (turn.review ?? []).map((c) => c.label);
  check("the handover's own five checks run on the turn",
    ["Owners on steps", "Sequence consistent", "Unsafe guidance", "Credentials not written", "Handover facts"].every((l) => reviewLabels.includes(l)),
    JSON.stringify(turn.review));
  const seq = (turn.review ?? []).find((c) => c.label === "Sequence consistent");
  check("the broken step reference is caught as a warning", seq?.verdict === "warning", JSON.stringify(seq));
  const creds = (turn.review ?? []).find((c) => c.label === "Credentials not written");
  check("the written password is caught as a warning", creds?.verdict === "warning", JSON.stringify(creds));
  const safe = (turn.review ?? []).find((c) => c.label === "Unsafe guidance");
  check("the unsupported safety instruction is caught as a warning", safe?.verdict === "warning", JSON.stringify(safe));
  check("the turn is not presented as clean or blocked",
    (turn.review ?? []).some((c) => c.verdict === "warning") && turn.draft === true,
    JSON.stringify({ review: turn.review, draft: turn.draft }));
  const rulesPrompt = seenPrompts.filter((p) => String(p.kind).startsWith("reply"))
    .map((p) => p.system).join("\n");
  check("a RECIPE-started handover gets the journey rules in the prompt",
    /Team handover \/ operating checklist/.test(rulesPrompt) && /Every step has an owner/.test(rulesPrompt),
    rulesPrompt.slice(0, 400));
  check("the prompt does not inherit the reminder's penalty sentence",
    !/Never state a late fee, penalty, interest/.test(rulesPrompt));
  check("the extraction prompt asks the handover's ids",
    seenPrompts.some((p) => p.kind === "extract" && IDS.every((id) => p.system.includes(id))));

  const doc = turn.document;
  check("the chat delivers the document",
    Boolean(doc && /^doc_/.test(doc.documentId || "") && /\/api\/buzzy\/documents\//.test(doc.downloadUrl || "")),
    JSON.stringify(doc));
  const docId = doc?.documentId;
  const get = (path) => fetch(BASE + path, { headers: { cookie: cookieA } });
  let res = await get("/api/buzzy/documents/" + docId + "?format=md");
  const v1 = await res.text();
  check("the exported draft is the repaired document",
    res.status === 200 && !v1.includes("TigerLily99") && !/Switch off the mains supply/i.test(v1),
    v1.slice(0, 400));
  check("the repaired draft names the open questions",
    /Open questions to settle before this goes out:/.test(v1) &&
      /\[To confirm \(credential\):/.test(v1) && /\[To confirm \(electrical\):/.test(v1),
    v1.slice(-600));
  res = await get("/api/buzzy/documents/" + docId + "?version=1&format=pdf");
  const pdf = Buffer.from(await res.arrayBuffer());
  check("a PDF copy of the handover downloads",
    res.status === 200 && /application\/pdf/.test(res.headers.get("content-type") || "") && pdf.subarray(0, 5).toString() === "%PDF-",
    "status " + res.status + " bytes " + pdf.length);
  res = await get("/api/buzzy/documents/" + docId + "?version=1&format=docx");
  const docx = Buffer.from(await res.arrayBuffer());
  check("a Word copy of the handover downloads",
    res.status === 200 && /wordprocessingml/.test(res.headers.get("content-type") || "") && docx[0] === 0x50 && docx[1] === 0x4b,
    "status " + res.status + " bytes " + docx.length);

  // ── approve WITH the warnings: warnings are not blocks ───────────────────
  r = await api(cookieA, "PATCH", "/api/buzzy/jobs/" + jobId, { approved: true, draft: v1 });
  const appr = r.json ?? {};
  const apprIds = (appr.handoverChecks ?? []).map((c) => c.id);
  const apprWarn = (appr.handoverChecks ?? []).filter((c) => c.verdict === "warning").map((c) => c.id);
  check("approval with warnings is accepted", r.status === 200 && Boolean(appr.job && appr.job.id === jobId), r.text.slice(0, 300));
  check("approval returns the handover's five checks",
    ["owners_on_steps", "sequence_consistent", "unsupported_guidance", "credentials_not_written", "handover_facts"].every((id) => apprIds.includes(id)),
    JSON.stringify(appr.handoverChecks));
  check("approval re-runs the safety warning, and blocks nothing",
    apprWarn.includes("unsupported_guidance") && (appr.handoverChecks ?? []).every((c) => c.verdict !== "blocked"),
    JSON.stringify(appr.handoverChecks));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + jobId);
  check("the approval landed on the work item", r.json?.job?.data?.approved === true, r.text.slice(0, 200));

  // ── edit to v2: v1 stays byte-identical ──────────────────────────────────
  const V2 = v1.replace("The order sheet lives in the shared drive.", "The order sheet lives in the shared drive (Site Ops).");
  check("the fixture edit actually changes the text", V2 !== v1 && V2.includes("(Site Ops)"));
  r = await api(cookieA, "POST", "/api/buzzy/documents/" + docId + "/edit", { content: V2 });
  check("an owner edit lands as version 2", r.status === 200 && r.json?.ok === true && r.json?.version === 2 && r.json?.changed === true, r.text.slice(0, 300));
  res = await get("/api/buzzy/documents/" + docId + "?version=1&format=md");
  const v1again = await res.text();
  check("version 1 is byte-identical after the edit", res.status === 200 && v1again === v1, "status " + res.status);
  res = await get("/api/buzzy/documents/" + docId + "?version=2&format=md");
  check("version 2 is the edited text", (await res.text()) === V2);

  // ── retrieval from a clean session; a second account sees nothing ────────
  const cookieA2 = await signIn(emailA);
  const freshJob = await api(cookieA2, "GET", "/api/buzzy/jobs/" + jobId);
  const freshDoc = await api(cookieA2, "GET", "/api/buzzy/documents/" + docId + "?format=md");
  check("a fresh sign-in still finds the work item and the document",
    cookieA2 !== cookieA && freshJob.status === 200 && freshDoc.status === 200 && freshDoc.text.includes("Open questions"),
    "job " + freshJob.status + " doc " + freshDoc.status);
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
  r = await api(cookieB, "POST", "/api/buzzy/recipes/team-handover/boundary-check", { draft: CONTRADICTORY_DRAFT, jobId });
  const bCheck = (r.json?.warnings ?? []).find((w) => w.id === "credentials_not_written");
  check("another account's answers are never used as evidence", bCheck?.verdict === "warning", JSON.stringify(bCheck));

  // ── the STARTER door: generic start carries the journey's own questions ──
  r = await api(cookieA, "POST", "/api/buzzy/starters/team-handover/start", {});
  const starterJobId = r.json?.job?.id;
  check("starter start -> 201 with the five handover questions",
    r.status === 201 && Boolean(starterJobId) &&
      JSON.stringify((r.json?.discovery ?? []).map((q) => q.id)) === JSON.stringify(IDS),
    r.text.slice(0, 300));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + starterJobId);
  check("a starter-started handover persists questions and its starter id",
    r.json?.job?.data?.starter === "team-handover" &&
      JSON.stringify((r.json?.job?.data?.discoveryQuestions ?? []).map((q) => q.id)) === JSON.stringify(IDS),
    JSON.stringify(r.json?.job?.data));
  const beforeStarterTurn = seenPrompts.length;
  r = await api(cookieA, "POST", "/api/buzzy/chat", { jobId: starterJobId, message: "Who should this handover be for?", model: "stand-in" });
  const starterPrompt = seenPrompts.slice(beforeStarterTurn).filter((p) => String(p.kind).startsWith("reply"))
    .map((p) => p.system).join("\n");
  check("a STARTER-started handover also gets the journey rules",
    /Team handover \/ operating checklist/.test(starterPrompt), starterPrompt.slice(0, 300));

  // ── the other two journeys still answer exactly as they did ──────────────
  r = await api(cookieA, "POST", "/api/buzzy/recipes/overdue-reminder/start", {});
  check("the reminder still starts with its own five ids",
    r.status === 201 && JSON.stringify((r.json?.discovery ?? []).map((q) => q.id)) ===
      JSON.stringify(["invoice_facts", "reminder_reader", "contact_history", "tone", "desired_response"]),
    r.text.slice(0, 300));
  r = await api(cookieA, "POST", "/api/buzzy/recipes/customer-proposal/start", {});
  check("the proposal still starts with its own five ids",
    r.status === 201 && JSON.stringify((r.json?.discovery ?? []).map((q) => q.id)) ===
      JSON.stringify(["reader_decision", "scope_exclusions", "price_assumptions", "timing", "acceptance"]),
    r.text.slice(0, 300));
}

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
