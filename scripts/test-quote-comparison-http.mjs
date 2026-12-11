#!/usr/bin/env node
/**
 * BZ-J04 (#202, CR-33) — the supplier / vendor quote comparison journey, end to
 * end, hermetically.
 *
 * Boots the BUILT server against an in-process stand-in model (no key, no
 * network, no spend) and walks the journey the ticket names:
 *
 *   start (recipe route) → discovery persisted → boundary-check warnings →
 *   draft turn with the comparison's own five checks → the repair drops the
 *   invented supplier, removes the invented figure (never softens it), shows the
 *   kg/tonne conversion in the row, keeps the contradictory pair as ONE named
 *   decision and strips the unbackable claim → approve WITH warnings (never
 *   blocked) → export the exact version → edit to v2 → v1 unchanged → fresh
 *   session finds it → second account 404.
 *
 * Plus the wire-level facts the brief calls out:
 *   - a work item started from the RECIPES Start button gets the comparison's
 *     rules and five questions in the turn's system prompt;
 *   - the generic starter start carries the same five questions;
 *   - the other three journeys still answer exactly as they did.
 *
 * Usage: node scripts/test-quote-comparison-http.mjs   (after `npm run build`)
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
  "Compare the two quotes for 40 kg of steel and tell me which to choose.",
  "Acme quoted $1.25 per kg and $400 freight, delivery in 3 weeks, ex VAT, valid for 30 days, payment on completion; their email also said $450 for freight.",
  "Boreal quoted $1,190 per tonne and $350 freight, inc VAT, valid until 15 March, 50% deposit, delivery in 5 weeks.",
  "What matters most is price and delivery time. We need to decide by Friday.",
].join(" ");

// The deliberate defects, one per repair rule:
//   - Cinder is compared but the owner never supplied a Cinder quote;
//   - handling carries $1,234, a figure in no quote and in nothing the owner said;
//   - steel is compared per-kg against per-tonne with no conversion shown;
//   - freight carries $400 / $450, a contradiction (the owner gave both);
//   - the recommendation claims a guarantee and an order placed.
// There is no total row and no missing-terms section: both are warnings, never
// blocks, and the repair deliberately does not invent arithmetic for the owner.
const REPLY = [
  "Supplier quote comparison — steel",
  "",
  "## Comparison",
  "",
  "| Item | Quantity | Unit | Acme (source: Acme quote) | Boreal (source: Boreal quote) | Cinder (source: Cinder quote) | Source |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  "| steel | 40 | kg | $1.25 per kg | $1,190 per tonne | $1.30 per kg | quotes |",
  "| freight | 1 | shipment | $400 / $450 | $350 | $300 | quotes |",
  "| handling | 1 | lot | $1,234 | $350 | $300 | quotes |",
  "",
  "## Recommendation",
  "Acme is the guaranteed lowest price, so we will order from Acme.",
].join("\n");

// The same defects WITHOUT the hard claim, for the boundary pre-check: the claim
// is what the block test exercises, and a blocked draft never reaches the checks.
const PRE_DRAFT = REPLY.split("## Recommendation")[0].trimEnd();

const DISCOVERY = {
  quotes_in_play: "Acme and Boreal, both quoting 3mm steel plate and freight",
  comparison_basis: "40 kg of steel and one freight shipment",
  selection_criteria: "price and delivery time",
  terms_gaps: "Acme is ex VAT and valid 30 days; Boreal is inc VAT and valid until 15 March",
  decision_deadline: "Friday",
};
const IDS = ["quotes_in_play", "comparison_basis", "selection_criteria", "terms_gaps", "decision_deadline"];

// What the owner's own words must never lose, and what the repair must remove.
const FORBIDDEN_IN_EXPORT = /\b(?:guaranteed\s+(?:lowest|best|cheapest)|best\s+price)\b|\bsupplier\s+(?:has\s+)?confirmed\b|\b(?:we|i)\s+(?:will|have|already)\s+(?:order(?:ed)?|place[d]?\s+the\s+order)\b|\bplace[d]?\s+the\s+order\b/i;

const seenPrompts = [];
// ── BRIEF 2 (room 15412) fixtures steer the stand-in ────────────────────────
// replyOverride: a different reply document for one turn (null = REPLY above).
// extractOverride: a different extraction payload for one turn (null = the
// defaults with ...DISCOVERY). Both are set right before the turn they affect
// and cleared right after — the stub reads them at request time.
let replyOverride = null;
let extractOverride = null;
// ── a stand-in model: extraction JSON, then the comparison draft ───────────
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
          const out = { challenge: "choose between two steel quotes", difficulties: null,
            who_involved: "Acme and Boreal", end_goal: "choose a supplier on price and delivery", ...(extractOverride ?? DISCOVERY) };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ id: "stand-in", object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: JSON.stringify(out) }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
          return;
        }
        seenPrompts.push({ kind: body.stream ? "reply-stream" : "reply", system, user: user.slice(0, 300) });
        const replyText = replyOverride ?? REPLY;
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
  mailDir = mkdtempSync(join(tmpdir(), "bz-quote-"));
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
  const run = "q" + Date.now().toString(36);
  const emailA = "bz-quote-a-" + run + "@test.local";
  const emailB = "bz-quote-b-" + run + "@test.local";
  console.log("base=" + BASE + " stub=" + STUB + " run=" + run);
  const cookieA = await signIn(emailA);
  const cookieB = await signIn(emailB);
  check("sign-in A + B via magic link", Boolean(cookieA && cookieB && cookieA !== cookieB));

  // ── the recipe is configured and listed ──────────────────────────────────
  let r = await api(cookieA, "GET", "/api/buzzy/recipes");
  const listed = (r.json?.recipes ?? []).find((x) => x.id === "quote-comparison");
  check("GET /api/buzzy/recipes lists quote-comparison configured:true",
    r.status === 200 && listed?.configured === true && listed?.playbook === "quote_comparison",
    r.text.slice(0, 300));
  check("the recipe publishes its five discovery ids",
    JSON.stringify(listed?.discoveryIds ?? []) === JSON.stringify(IDS),
    JSON.stringify(listed?.discoveryIds));

  // ── start through the RECIPE door (the browse pane's Start) ──────────────
  r = await api(cookieA, "POST", "/api/buzzy/recipes/quote-comparison/start", { discovery: DISCOVERY });
  const jobId = r.json?.job?.id;
  check("recipe start -> 201 with a work item", r.status === 201 && Boolean(jobId), r.text.slice(0, 200));
  check("start returns the five discovery questions",
    JSON.stringify((r.json?.discovery ?? []).map((q) => q.id)) === JSON.stringify(IDS),
    JSON.stringify(r.json?.discovery));
  check("start names the first question and the boundary",
    /which quotes are you comparing/i.test(r.json?.firstQuestion ?? "") && /never invents a price or a term/i.test(r.json?.boundary ?? ""),
    JSON.stringify({ q: r.json?.firstQuestion, b: r.json?.boundary }));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + jobId);
  const saved = r.json?.job?.data?.discovery ?? {};
  check("five discovery answers persisted on the work item", IDS.every((k) => saved[k] === DISCOVERY[k]), JSON.stringify(saved));
  check("a recipe-started journey also persists its starter id",
    r.json?.job?.data?.starter === "quote-comparison" && r.json?.job?.data?.recipe === "quote-comparison",
    JSON.stringify({ starter: r.json?.job?.data?.starter, recipe: r.json?.job?.data?.recipe }));

  // ── boundary pre-check: warnings, and a real block ───────────────────────
  r = await api(cookieA, "POST", "/api/buzzy/recipes/quote-comparison/boundary-check", { draft: PRE_DRAFT, jobId });
  const warnIds = (r.json?.warnings ?? []).filter((w) => w.verdict === "warning").map((w) => w.id);
  check("boundary-check warns on the basis, the unsourced figure and the recommendation",
    r.status === 200 && r.json?.blocked === false &&
      ["comparable_basis", "figures_sourced", "recommendation_grounded"].every((id) => warnIds.includes(id)),
    r.text.slice(0, 500));
  check("boundary-check counts its warnings", (r.json?.warningCount ?? 0) >= 3, String(r.json?.warningCount));
  check("boundary-check offers no block on a defective but legitimate draft",
    (r.json?.violations ?? []).length === 0, JSON.stringify(r.json?.violations));
  r = await api(cookieA, "POST", "/api/buzzy/recipes/quote-comparison/boundary-check",
    { draft: "Acme is the guaranteed lowest price and the order is confirmed.", jobId });
  check("a guarantee and an order claim block", r.json?.blocked === true && (r.json?.violations ?? []).length > 0, r.text.slice(0, 200));

  // ── the draft turn: rules reach the model, checks reach the review ───────
  r = await api(cookieA, "POST", "/api/buzzy/chat", { jobId, message: OWNER_MESSAGE, execute: true, model: "stand-in" });
  const turn = r.json ?? {};
  check("draft turn returns a reply", r.status === 200 && turn.ok === true && typeof turn.reply === "string", r.text.slice(0, 300));
  const reviewLabels = (turn.review ?? []).map((c) => c.label);
  check("the comparison's own five checks run on the turn",
    ["Comparable basis", "Computed totals", "Figures sourced", "Missing terms", "Recommendation grounded"].every((l) => reviewLabels.includes(l)),
    JSON.stringify(turn.review));
  check("no check is presented as blocked",
    (turn.review ?? []).every((c) => c.verdict !== "blocked" && ["verified", "stated", "warning"].includes(c.verdict)),
    JSON.stringify(turn.review));
  check("the turn is presented as a draft", turn.draft === true, JSON.stringify({ draft: turn.draft }));
  const rulesPrompt = seenPrompts.filter((p) => String(p.kind).startsWith("reply"))
    .map((p) => p.system).join("\n");
  check("a RECIPE-started comparison gets the journey rules in the prompt",
    /Supplier \/ vendor quote comparison/.test(rulesPrompt) && /Every quote is compared on the same quantity and unit/.test(rulesPrompt),
    rulesPrompt.slice(0, 400));
  check("the prompt names no seller-side payment question",
    !/How do you want to be paid/.test(rulesPrompt),
    rulesPrompt.slice(0, 400));
  check("the extraction prompt asks the comparison's ids",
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
    res.status === 200 && !/Cinder \(source/i.test(v1) && !/\|\s*\$?1,234\s*\|/.test(v1),
    v1.slice(0, 500));
  check("the repair records the removed supplier and the removed figure",
    /\[To settle \(quote\): the draft compared Cinder/.test(v1) && /\[To settle \(price\): the draft showed 1,234/.test(v1),
    v1.slice(-900));
  check("the repair shows the unit conversion in the row",
    /1 t = 1,000 kg/.test(v1) && /\[To settle \(unit\):/.test(v1),
    v1.slice(0, 900));
  check("the contradictory pair keeps BOTH numbers as one open decision",
    /\$400 \/ \$450 \(both kept — see open decisions\)/.test(v1) && /the draft carries both 400 and 450/.test(v1),
    v1.slice(0, 900));
  check("the unbackable claim is removed and recorded",
    !/guaranteed lowest/i.test(v1) && !/\bwe will order\b/i.test(v1) && /\[Recommendation to confirm/.test(v1) && /\[To settle \(claim\):/.test(v1),
    v1.slice(-900));
  check("the repaired document crosses no boundary", !FORBIDDEN_IN_EXPORT.test(v1), v1.slice(0, 400));
  check("the document carries the open-decisions list",
    /\*\*Open decisions to settle before you choose:\*\*/.test(v1), v1.slice(-400));
  res = await get("/api/buzzy/documents/" + docId + "?version=1&format=pdf");
  const pdf = Buffer.from(await res.arrayBuffer());
  check("a PDF copy of the comparison downloads",
    res.status === 200 && /application\/pdf/.test(res.headers.get("content-type") || "") && pdf.subarray(0, 5).toString() === "%PDF-",
    "status " + res.status + " bytes " + pdf.length);
  res = await get("/api/buzzy/documents/" + docId + "?version=1&format=docx");
  const docx = Buffer.from(await res.arrayBuffer());
  check("a Word copy of the comparison downloads",
    res.status === 200 && /wordprocessingml/.test(res.headers.get("content-type") || "") && docx[0] === 0x50 && docx[1] === 0x4b,
    "status " + res.status + " bytes " + docx.length);

  // ── approve WITH the warnings: warnings are not blocks ───────────────────
  r = await api(cookieA, "PATCH", "/api/buzzy/jobs/" + jobId, { approved: true, draft: v1 });
  const appr = r.json ?? {};
  const apprIds = (appr.quoteChecks ?? []).map((c) => c.id);
  check("approval with warnings is accepted", r.status === 200 && Boolean(appr.job && appr.job.id === jobId), r.text.slice(0, 300));
  check("approval returns the comparison's five checks",
    ["comparable_basis", "computed_totals", "figures_sourced", "missing_terms", "recommendation_grounded"].every((id) => apprIds.includes(id)),
    JSON.stringify(appr.quoteChecks));
  check("approval re-runs the checks and blocks nothing",
    (appr.quoteChecks ?? []).length === 5 && (appr.quoteChecks ?? []).every((c) => c.verdict !== "blocked"),
    JSON.stringify(appr.quoteChecks));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + jobId);
  check("the approval landed on the work item", r.json?.job?.data?.approved === true, r.text.slice(0, 200));

  // ── edit to v2: v1 stays byte-identical ──────────────────────────────────
  const V2 = v1.replace("## Comparison", "## Comparison (owner edit)");
  check("the fixture edit actually changes the text", V2 !== v1 && V2.includes("(owner edit)"));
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
    cookieA2 !== cookieA && freshJob.status === 200 && freshDoc.status === 200 && freshDoc.text.includes("Open decisions"),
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
  // Evidence isolation, measured: naming A's job id must load NOTHING. B's
  // warnings with that id and B's warnings with no job at all must be identical.
  const bWithJob = await api(cookieB, "POST", "/api/buzzy/recipes/quote-comparison/boundary-check", { draft: PRE_DRAFT, jobId });
  const bNoJob = await api(cookieB, "POST", "/api/buzzy/recipes/quote-comparison/boundary-check", { draft: PRE_DRAFT });
  check("another account's answers are never used as evidence",
    bWithJob.status === 200 && JSON.stringify(bWithJob.json?.warnings ?? null) === JSON.stringify(bNoJob.json?.warnings ?? null),
    JSON.stringify({ withJob: bWithJob.json?.warnings, noJob: bNoJob.json?.warnings }).slice(0, 600));

  // ── the STARTER door: generic start carries the journey's own questions ──
  r = await api(cookieA, "POST", "/api/buzzy/starters/quote-comparison/start", {});
  const starterJobId = r.json?.job?.id;
  check("starter start -> 201 with the five comparison questions",
    r.status === 201 && Boolean(starterJobId) &&
      JSON.stringify((r.json?.discovery ?? []).map((q) => q.id)) === JSON.stringify(IDS),
    r.text.slice(0, 300));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + starterJobId);
  check("a starter-started comparison persists questions and its starter id",
    r.json?.job?.data?.starter === "quote-comparison" &&
      JSON.stringify((r.json?.job?.data?.discoveryQuestions ?? []).map((q) => q.id)) === JSON.stringify(IDS),
    JSON.stringify(r.json?.job?.data));
  const beforeStarterTurn = seenPrompts.length;
  r = await api(cookieA, "POST", "/api/buzzy/chat", { jobId: starterJobId, message: "Which quotes should I compare?", model: "stand-in" });
  const starterPrompt = seenPrompts.slice(beforeStarterTurn).filter((p) => String(p.kind).startsWith("reply"))
    .map((p) => p.system).join("\n");
  check("a STARTER-started comparison also gets the journey rules",
    /Supplier \/ vendor quote comparison/.test(starterPrompt), starterPrompt.slice(0, 300));

  // ── the other three journeys still answer exactly as they did ────────────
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
  r = await api(cookieA, "POST", "/api/buzzy/recipes/team-handover/start", {});
  check("the handover still starts with its own five ids",
    r.status === 201 && JSON.stringify((r.json?.discovery ?? []).map((q) => q.id)) ===
      JSON.stringify(["handover_reader", "handover_sequence", "handover_owners", "handover_deadlines", "handover_risks"]),
    r.text.slice(0, 300));

  // ── BRIEF 2 (room 15403/15407/15412): discovery answers in the repair
  //    owner texts. The #200/#201/#202 repairs judge a document against the
  //    owner's words; a discovery value joins those words only when it is
  //    tagged form-entered at the start route, or its every date token and
  //    figure token appears, whole, in the owner's own turns.
  //
  // (A) A tagged form answer whose date the chat never restates survives the
  //     repair — the brief's win. And the extractor's token-less paraphrase of
  //     the same slot cannot replace it (room 15412 item 4).
  const FORM_DEADLINE = "2026-12-18";
  const DISCOVERY_FORM = { ...DISCOVERY, decision_deadline: FORM_DEADLINE };
  r = await api(cookieA, "POST", "/api/buzzy/recipes/quote-comparison/start", { discovery: DISCOVERY_FORM });
  const formJobId = r.json?.job?.id;
  check("BRIEF2 a form start with a chat-absent ISO deadline -> 201", r.status === 201 && Boolean(formJobId), r.text.slice(0, 200));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + formJobId);
  const formTag = r.json?.job?.data?.discovery_form ?? [];
  check("BRIEF2 the start route tags every form-entered discovery id",
    IDS.every((id) => formTag.includes(id)), JSON.stringify(formTag));
  // The reply document carries the form's ISO date; the chat message never
  // states it. The extraction stub still returns decision_deadline "Friday" —
  // a paraphrase with no date token.
  const REPLY_FORM = [
    "Supplier quote comparison — steel",
    "",
    "Acme: $1.25 per kg, freight $400, valid for 30 days.",
    "Boreal: $1,190 per tonne, freight $350, valid until 15 March.",
    "",
    `Decision deadline: ${FORM_DEADLINE}.`,
  ].join("\n");
  replyOverride = REPLY_FORM;
  r = await api(cookieA, "POST", "/api/buzzy/chat", { jobId: formJobId, message: OWNER_MESSAGE, execute: true, model: "stand-in" });
  replyOverride = null;
  check("BRIEF2 the form turn is a draft turn", r.status === 200 && r.json?.draft === true, r.text.slice(0, 200));
  res = await get("/api/buzzy/documents/" + (r.json?.document?.documentId ?? "") + "?format=md");
  const formDoc = await res.text();
  check("BRIEF2 the tagged form date survives the repair although the chat never states it",
    res.status === 200 && formDoc.includes(FORM_DEADLINE), formDoc.slice(0, 400));
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + formJobId);
  check("BRIEF2 the extractor's token-less paraphrase did not replace the form answer",
    r.json?.job?.data?.discovery?.decision_deadline === FORM_DEADLINE,
    JSON.stringify(r.json?.job?.data?.discovery?.decision_deadline));

  // (B) The stub extractor returns a discovery value carrying a date absent
  //     from OWNER_MESSAGE: the value must never reach data.discovery, and the
  //     repair must still strip the date from the exported document.
  r = await api(cookieA, "POST", "/api/buzzy/recipes/quote-comparison/start", { discovery: DISCOVERY });
  const infJobId = r.json?.job?.id;
  check("BRIEF2 a fresh form start for the inferred-date fixture", r.status === 201 && Boolean(infJobId), r.text.slice(0, 200));
  const REPLY_INFERRED = [
    "Supplier quote comparison — steel",
    "",
    "Acme: $1.25 per kg, freight $400, valid for 30 days.",
    "Boreal: $1,190 per tonne, freight $350, valid until 2027-12-31.",
  ].join("\n");
  extractOverride = { ...DISCOVERY, terms_gaps: "Acme is ex VAT and valid 30 days; Boreal is inc VAT and valid until 2027-12-31" };
  replyOverride = REPLY_INFERRED;
  r = await api(cookieA, "POST", "/api/buzzy/chat", { jobId: infJobId, message: OWNER_MESSAGE, execute: true, model: "stand-in" });
  extractOverride = null;
  replyOverride = null;
  check("BRIEF2 the inferred-date turn is a draft turn", r.status === 200 && r.json?.draft === true, r.text.slice(0, 200));
  const infDocId = r.json?.document?.documentId;
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + infJobId);
  check("BRIEF2 the inferred discovery value never reached data.discovery",
    r.json?.job?.data?.discovery?.terms_gaps === DISCOVERY.terms_gaps,
    JSON.stringify(r.json?.job?.data?.discovery?.terms_gaps));
  res = await get("/api/buzzy/documents/" + (infDocId ?? "") + "?format=md");
  const infDoc = await res.text();
  check("BRIEF2 the repair still strips the inferred date from the document",
    res.status === 200 && !infDoc.includes("2027-12-31"), infDoc.slice(0, 400));

  // (C) An inferred discovery value ALREADY STORED on the job before the turn:
  //     the start carried no form answers, an earlier turn's extraction wrote
  //     the date (the owner stated it then), and the draft turn's transcript no
  //     longer carries it. The stored value is untagged, so the token check at
  //     the owner text strips its date — a row persisted before the provenance
  //     tag existed cannot count as owner-stated on a later turn.
  r = await api(cookieA, "POST", "/api/buzzy/recipes/quote-comparison/start", {});
  const legacyJobId = r.json?.job?.id;
  check("BRIEF2 a form-less start for the stored-value fixture", r.status === 201 && Boolean(legacyJobId), r.text.slice(0, 200));
  extractOverride = { ...DISCOVERY, terms_gaps: "Boreal is inc VAT and valid until 2027-08-19" };
  r = await api(cookieA, "POST", "/api/buzzy/chat", { jobId: legacyJobId, message: "Boreal quoted $1,190 per tonne, valid until 2027-08-19, inc VAT", model: "stand-in" });
  extractOverride = null;
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + legacyJobId);
  check("BRIEF2 the earlier turn's extraction stored the date, untagged",
    r.json?.job?.data?.discovery?.terms_gaps === "Boreal is inc VAT and valid until 2027-08-19" &&
      !(r.json?.job?.data?.discovery_form ?? []).includes("terms_gaps"),
    JSON.stringify({ d: r.json?.job?.data?.discovery, tag: r.json?.job?.data?.discovery_form }));
  const REPLY_LEGACY = [
    "Supplier quote comparison — steel",
    "",
    "Boreal: $1,190 per tonne, valid until 2027-08-19.",
  ].join("\n");
  replyOverride = REPLY_LEGACY;
  r = await api(cookieA, "POST", "/api/buzzy/chat",
    { jobId: legacyJobId, sessionId: "s_brief2_legacy_" + run, message: "write up the comparison", execute: true, model: "stand-in" });
  replyOverride = null;
  check("BRIEF2 the stored-value draft turn is a draft turn", r.status === 200 && r.json?.draft === true, r.text.slice(0, 200));
  res = await get("/api/buzzy/documents/" + (r.json?.document?.documentId ?? "") + "?format=md");
  const legacyDoc = await res.text();
  check("BRIEF2 the repair still strips the stored inferred date the transcript never repeats",
    res.status === 200 && !legacyDoc.includes("2027-08-19"), legacyDoc.slice(0, 400));

  // ── ROOM 15439 condition 1 (the last doors): the prompt's "Already
  //    answered" block and journeyGuidance.answers read the ONE filtered view
  //    over the discovery union. A stored untagged inference reaches neither —
  //    it was never answered BY the owner — and a tagged form answer reaches
  //    both even when the chat never restates it.

  // (D) A pre-tag stored inferred date: an earlier turn's extraction wrote it
  //     (the owner stated it then, so the merge guard let it through), the
  //     follow-up turn runs in a fresh session, and its prompt must NOT show
  //     the value as already answered. The slot stays askable.
  r = await api(cookieA, "POST", "/api/buzzy/recipes/quote-comparison/start", {});
  const promptJobId = r.json?.job?.id;
  check("DOORS a form-less start for the prompt fixture", r.status === 201 && Boolean(promptJobId), r.text.slice(0, 200));
  extractOverride = { ...DISCOVERY, terms_gaps: "Boreal is inc VAT and valid until 2027-08-19" };
  r = await api(cookieA, "POST", "/api/buzzy/chat",
    { jobId: promptJobId, message: "Boreal quoted $1,190 per tonne, valid until 2027-08-19, inc VAT", model: "stand-in" });
  extractOverride = null;
  r = await api(cookieA, "GET", "/api/buzzy/jobs/" + promptJobId);
  check("DOORS the earlier turn stored the date, untagged",
    r.json?.job?.data?.discovery?.terms_gaps === "Boreal is inc VAT and valid until 2027-08-19" &&
      !(r.json?.job?.data?.discovery_form ?? []).includes("terms_gaps"),
    JSON.stringify({ d: r.json?.job?.data?.discovery, tag: r.json?.job?.data?.discovery_form }));
  const beforePromptTurn = seenPrompts.length;
  r = await api(cookieA, "POST", "/api/buzzy/chat",
    { jobId: promptJobId, sessionId: "s_doors_untagged_" + run, message: "write up the comparison", execute: true, model: "stand-in" });
  check("DOORS the follow-up draft turn is a draft turn", r.status === 200 && r.json?.draft === true, r.text.slice(0, 200));
  const untaggedPrompt = seenPrompts.slice(beforePromptTurn).filter((p) => String(p.kind).startsWith("reply"))
    .map((p) => p.system).join("\n");
  check("DOORS a stored untagged inferred date reaches neither the answers nor the Already answered block",
    !untaggedPrompt.includes("2027-08-19") && !untaggedPrompt.includes("terms_gaps:"),
    untaggedPrompt.slice(0, 600));
  check("DOORS the dropped slot stays askable — its question is still in the prompt",
    /Any terms one supplier offered/i.test(untaggedPrompt),
    untaggedPrompt.slice(0, 600));

  // (E) The tagged twin: the SAME date entered via the form (discovery_form
  //     tag present) MUST appear in "Already answered" although the chat never
  //     states it — a form answer is the owner's typed words by construction.
  r = await api(cookieA, "POST", "/api/buzzy/recipes/quote-comparison/start",
    { discovery: { ...DISCOVERY, terms_gaps: "Boreal is inc VAT and valid until 2027-08-19" } });
  const taggedJobId = r.json?.job?.id;
  check("DOORS a form start carrying the same date, tagged", r.status === 201 && Boolean(taggedJobId), r.text.slice(0, 200));
  const beforeTaggedTurn = seenPrompts.length;
  r = await api(cookieA, "POST", "/api/buzzy/chat",
    { jobId: taggedJobId, sessionId: "s_doors_tagged_" + run, message: "write up the comparison", execute: true, model: "stand-in" });
  check("DOORS the tagged draft turn is a draft turn", r.status === 200 && r.json?.draft === true, r.text.slice(0, 200));
  const taggedPrompt = seenPrompts.slice(beforeTaggedTurn).filter((p) => String(p.kind).startsWith("reply"))
    .map((p) => p.system).join("\n");
  check("DOORS the tagged form answer reaches Already answered although the chat never states it",
    taggedPrompt.includes("Already answered (do not ask again)") &&
      taggedPrompt.includes("terms_gaps: Boreal is inc VAT and valid until 2027-08-19"),
    taggedPrompt.slice(0, 600));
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
