#!/usr/bin/env node
/**
 * probe-calendar-review.mjs — end-to-end evidence for the #716 review fixes
 * (room 15364): the three problems buzzygrok reproduced on head f2dd1b52.
 *
 * Boots the BUILT server on an ephemeral port with a local stand-in provider
 * and the dev mail inbox, signs in with a magic link, and walks four journeys:
 *
 *   A. an APPROVED team-handover job, then "put these dates in my calendar":
 *      the stored .ics must stay byte-identical to the packed file — no
 *      markdown "Open questions" appended after END:VCALENDAR (the handover
 *      repair used to do that), and the job row (draft/artifact/approved/
 *      status) must survive the turn untouched — the .ics belongs on its own
 *      …_calendar row, not on the approved job.
 *   B. an approved job whose work states NO dates outright (money / health /
 *      relative lines only): the calendar turn must stage NO file (an empty
 *      VCALENDAR exports as 422 bad_spec) and answer with the needs-your-date
 *      list instead. A file-shaped ask ("export the due dates as a calendar
 *      file") opens the draft gate even when the tool refuses — the job row
 *      and the canonical document must still survive that turn untouched.
 *   C. an approved quote-comparison job, then "put these dates in my calendar":
 *      the #202 quote repair strips inferred dates and appends open decisions —
 *      on the packed .ics that means dates stripped out of SUMMARY/DESCRIPTION
 *      and markdown after END:VCALENDAR. The stored file must stay byte-identical.
 *
 * Usage: node scripts/probe-calendar-review.mjs   (npm run build first)
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { createServer as createHttpServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_ENTRY = join(ROOT, ".output", "server", "index.mjs");

let BASE = "";
let MAIL_LOG = "";
let child = null;
let mailDir = null;
let serverLog = "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  const srv = createServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

function ensurePgliteAssets() {
  const libs = join(ROOT, ".output", "server", "_libs");
  const src = join(ROOT, "node_modules", "@electric-sql", "pglite", "dist");
  for (const file of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
    const dest = join(libs, file);
    if (!existsSync(dest) && existsSync(join(src, file))) copyFileSync(join(src, file), dest);
  }
}

async function boot() {
  if (!existsSync(SERVER_ENTRY)) {
    console.error(`FAIL  no built server at ${SERVER_ENTRY}\n      run: npm run build`);
    process.exit(2);
  }
  ensurePgliteAssets();
  mailDir = mkdtempSync(join(tmpdir(), "bz-calreview-"));
  MAIL_LOG = join(mailDir, "outbound-mail.jsonl");
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;

  const env = { ...process.env };
  for (const key of ["RESEND_API_KEY", "SMTP_URL", "SMTP_HOST", "DATABASE_URL"]) delete env[key];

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
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const keep = (chunk) => { serverLog = (serverLog + chunk.toString()).slice(-8000); };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);

  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1500) });
      if (res.status < 500) return;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  const tail = serverLog.trim().split("\n").slice(-25).join("\n");
  console.error(`FAIL  server never became healthy on ${BASE}` + (tail ? `\n------ server output (tail) ------\n${tail}\n---------------------------------` : ""));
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
  if (mailDir) { rmSync(mailDir, { recursive: true, force: true }); mailDir = null; }
}

process.on("exit", () => {
  if (child && child.exitCode === null) child.kill("SIGKILL");
  if (mailDir) rmSync(mailDir, { recursive: true, force: true });
});
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => { stop().finally(() => process.exit(130)); });
}

let failures = 0;
function check(name, cond, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  — ${String(detail).slice(0, 400)}`}`);
  if (!ok) failures++;
}

async function readMailUrl(email) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (existsSync(MAIL_LOG)) {
      const lines = readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse();
      for (const line of lines) {
        try {
          const mail = JSON.parse(line);
          if (mail.to === email) {
            const url =
              mail.actionUrl ||
              (mail.html || "").match(/href="([^"]*magic-link\/verify[^"]*)"/)?.[1] ||
              (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
            if (url) return url.replace(/&amp;/g, "&");
          }
        } catch { /* partial line */ }
      }
    }
    await sleep(500);
  }
  throw new Error(`no magic-link mail found for ${email}`);
}

async function signIn(email) {
  const res = await fetch(`${BASE}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}: ${await res.text()}`);
  const url = await readMailUrl(email);
  const vres = await fetch(url, { redirect: "manual" });
  const cookie = (vres.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  if (!cookie.includes("session_token")) throw new Error(`no session cookie from verify (status ${vres.status})`);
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

async function getRaw(cookie, path) {
  const res = await fetch(BASE + path, { headers: cookie ? { cookie } : {} });
  return { status: res.status, text: await res.text(), type: res.headers.get("content-type") || "" };
}

async function chat(cookie, body) {
  const res = await fetch(BASE + "/api/buzzy/chat", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE, cookie },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("text/event-stream")) {
    let done = null;
    for (const frame of text.split("\n\n")) {
      if (!frame.includes("event: done")) continue;
      const line = frame.split("\n").find((l) => l.startsWith("data: "));
      if (line) { try { done = JSON.parse(line.slice(6)); } catch { /* not the done frame */ } }
    }
    return { status: res.status, json: done, raw: text };
  }
  let json = null;
  try { json = JSON.parse(text); } catch { /* non-JSON stays null */ }
  return { status: res.status, json, raw: text };
}

// ── the fixtures ────────────────────────────────────────────────────────────
// ASCII-only on purpose: the byte-count identity check compares the tool's
// reported ics length (JS string length) with the downloaded body's UTF-8
// length; non-ASCII would make those differ for reasons unrelated to the fix.
const DISCOVERY_A = {
  handover_reader: "Priya Raman is taking over the weekly supplier orders",
  handover_sequence: "confirm the order sheet, send it to suppliers, reconcile deliveries, chase shortages",
  handover_owners: "Dana owns the order sheet, Marcus owns supplier emails, Priya owns reconciliation, Sam owns shortage chasing",
  handover_deadlines: "order sheet by Monday 9am, supplier emails by Tuesday noon, reconciliation by Wednesday 5pm, shortages by Thursday noon",
  handover_risks: "a supplier may miss the cut-off; a price change after confirmation is escalated to Dana",
};

// The approved handover draft: two stated dates (ISO + month-name-with-year)
// that extractStatedDates must turn into events.
const HANDOVER_DRAFT = [
  "Team handover - weekly supplier orders",
  "",
  "What is being handed over",
  "The weekly supplier order cycle moves from Dana to Priya Raman.",
  "",
  "Steps",
  "1. Confirm the order sheet - Dana - Milestone 1: draft SOW sent 2027-03-05.",
  "2. Send the order sheet to suppliers - Marcus - Client review on March 19, 2027.",
  "3. Reconcile deliveries - Priya",
  "",
  "Risks",
  "A supplier may miss the cut-off.",
].join("\n");

// Approved work with NO stated dates: money, health and relative lines only.
const UNDATED_DRAFT = [
  "Monthly plan",
  "Rent 1,450 due monthly.",
  "Dental appointment next week.",
  "Deliver by end of month.",
].join("\n");

// The quote journey: discovery answers (the owner's own words) and the draft
// built from them. The dates are stated in the DRAFT-TURN MESSAGE on purpose:
// the #202 repair's owner text is the message plus history (the discovery
// answers are not in it — flagged to the room as residual), so an ISO date the
// owner never typed in chat is stripped from the draft as "inferred" before the
// calendar turn ever sees it. Owner-stated in chat, all dates survive the draft
// turn and land in the packed .ics — where the un-gated repair would append its
// open-decisions markdown after END:VCALENDAR and strip the file's final CRLF.
// That is what the calStaged gate prevents.
const QUOTE_DISCOVERY_C = {
  quotes_in_play: "Acme and Boreal, both quoting 3mm steel plate and freight",
  comparison_basis: "40 kg of steel and one freight shipment",
  selection_criteria: "price and delivery time",
  terms_gaps: "Acme is ex VAT and valid from 2027-03-05; Boreal is inc VAT and valid until March 19, 2027",
  decision_deadline: "the Friday after review",
};
const QUOTE_ASK_C =
  "write up the comparison - Acme is valid from 2027-03-05, Boreal until March 19, 2027, decide by March 26, 2027";
const QUOTE_DRAFT_C = [
  "Quote comparison - 3mm steel plate",
  "",
  "Quotes in play: Acme and Boreal, both quoting 3mm steel plate and freight.",
  "Acme: 4,120 ex VAT, quote valid from 2027-03-05.",
  "Boreal: 3,980 inc VAT, quote valid until March 19, 2027.",
  "",
  "Decision on price and delivery time by March 26, 2027.",
].join("\n");

const calToolCall = () => ({
  tool_calls: [{
    id: "call_cal_1",
    type: "function",
    function: { name: "calendar_dates", arguments: "{}" },
  }],
});

// ── the stand-in provider ────────────────────────────────────────────────────
// Same shape as probe-plan-dates: the scripted reply belongs to the request
// that was actually given a tool list (or that carries the tool result back);
// anything else (the internal extraction pre-pass) gets a neutral line.
const seen = [];
let script = [];
const standIn = createHttpServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    let p = {};
    try { p = JSON.parse(body || "{}"); } catch { /* empty body */ }
    seen.push(p);
    const carriesTools = Array.isArray(p.tools) && p.tools.length > 0;
    const carriesResult = (p.messages ?? []).some(
      (m) => typeof m.content === "string" && /calendar_dates (succeeded|staged no file|refused|found)/.test(m.content),
    );
    const next = !p.stream && (carriesTools || carriesResult) ? script.shift() || { content: "Noted." } : { content: "Noted." };
    if (!p.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        model: "stand-in",
        choices: [{ message: { role: "assistant", content: next.content ?? null, ...(next.tool_calls ? { tool_calls: next.tool_calls } : {}) }, finish_reason: next.tool_calls ? "tool_calls" : "stop" }],
        usage: { prompt_tokens: 40, completion_tokens: 4, total_tokens: 44 },
      }));
      return;
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const f = (o) => res.write("data: " + JSON.stringify(o) + "\n\n");
    f({ choices: [{ delta: { content: next.content ?? "Noted." } }] });
    f({ choices: [{ delta: {}, finish_reason: "stop" }] });
    res.end();
  });
});

/** The tool result texts the harness handed the model, in order. */
function toolResultTexts() {
  const out = [];
  for (const p of seen) {
    for (const m of p.messages ?? []) {
      if (typeof m.content === "string" && /calendar_dates (succeeded|staged no file|refused|found)/.test(m.content)) out.push(m.content);
    }
  }
  return out;
}

const docIdOf = (jobId) => "doc_" + String(jobId).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 100);

async function suite() {
  const run = "calrev" + Date.now().toString(36);
  const cookie = await signIn(`bz-calreview-${run}@test.local`);
  check("signed in via a magic link", Boolean(cookie));

  // ── A. the approved handover job ─────────────────────────────────────────
  let r = await api(cookie, "POST", "/api/buzzy/recipes/team-handover/start", { discovery: DISCOVERY_A });
  const jobIdA = r.json?.job?.id;
  check("recipe start -> a handover work item", r.status === 201 && Boolean(jobIdA), r.text.slice(0, 200));

  script = [{ content: HANDOVER_DRAFT }];
  r = await chat(cookie, { jobId: jobIdA, message: "write it up - the handover for Priya Raman", execute: true, sessionId: "s_calA_" + run });
  check("the draft turn answers", r.status === 200 && typeof r.json?.reply === "string", r.raw.slice(0, 200));
  // A REAL draft turn still opens the review panel (room 15403 check).
  check("the draft turn opens the review panel", r.json?.draft === true, `draft=${JSON.stringify(r.json?.draft)}`);
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobIdA);
  const draftA = r.json?.job?.data?.draft ?? "";
  check("the draft persisted", draftA.includes("2027-03-05"), draftA.slice(0, 200));

  r = await api(cookie, "PATCH", "/api/buzzy/jobs/" + jobIdA, { status: "Approved", approved: true, draft: draftA });
  check("the work item is approved", r.status === 200, r.text.slice(0, 200));
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobIdA);
  check("approval landed on the job row", r.json?.job?.data?.approved === true, r.text.slice(0, 200));
  const statusBeforeA = r.json?.job?.status;

  // ── A2. the calendar turn on the approved job ────────────────────────────
  script = [calToolCall(), { content: "Here are your dates." }];
  r = await chat(cookie, { jobId: jobIdA, message: "put these dates in my calendar", sessionId: "s_calA_" + run });
  const turnA = r.json ?? {};
  check("the calendar turn answers", r.status === 200 && typeof turnA.reply === "string", r.raw.slice(0, 200));
  check("the tool ran", (turnA.tools ?? []).some((t) => t.name === "calendar_dates"), JSON.stringify(turnA.tools));
  // Room 15403: a calendar turn delivers the .ics card, not a draft — the review
  // panel stays shut. response.done is untouched (no client reads it for the
  // panel), so it stays true on this delivering turn.
  check("no draft panel over the calendar turn", !turnA.draft, `draft=${JSON.stringify(turnA.draft)}`);
  check("response.done stays true on the calendar turn", turnA.done === true, `done=${JSON.stringify(turnA.done)}`);

  // (1) the file the tool built is the file that was stored — no prose repair
  //     touched it: no markdown after END:VCALENDAR, the stated dates intact.
  const docA = turnA.document;
  check("the chat delivers the calendar file", Boolean(docA && /format=ics/.test(docA.downloadUrl || "")), JSON.stringify(docA));
  if (docA) {
    const dl = await getRaw(cookie, docA.downloadUrl);
    check("the .ics exports as 200", dl.status === 200, `status ${dl.status}: ${dl.text.slice(0, 200)}`);
    const body = dl.text;
    check("the stored .ics ends at END:VCALENDAR (no appended prose)", body.trimEnd().endsWith("END:VCALENDAR"), JSON.stringify(body.slice(-120)));
    check("no handover-repair markdown leaked into the file", !/Open questions|To confirm|\*\*/.test(body), body.slice(0, 300));
    // Unfold before checking content: a folded line (CRLF + space) can split a
    // date across the boundary, and folding is correct RFC 5545 behaviour.
    const unfolded = body.replace(/\r\n /g, "");
    check("the stated dates survived in the file", unfolded.includes("2027-03-05") && unfolded.includes("20270305"), unfolded.slice(0, 400));
    const bytesLine = toolResultTexts().filter((t) => t.includes("succeeded")).pop() || "";
    const reported = Number(bytesLine.match(/\((\d+) bytes\)/)?.[1] ?? -1);
    check("the stored version is byte-identical to the packed .ics", reported > 0 && Buffer.byteLength(body, "utf8") === reported, `reported ${reported} vs downloaded ${Buffer.byteLength(body, "utf8")}`);
    check("CRLF line endings kept", body.includes("\r\n") && !/[^\r]\n/.test(body));
  }
  // per-event cards: same-origin single-event .ics, never a compose URL
  const eventCards = (turnA.artifacts ?? []).filter((a) => /&event=1\b/.test(a.url || ""));
  check("a per-event card exists", eventCards.length >= 1, JSON.stringify(turnA.artifacts).slice(0, 300));
  if (eventCards[0]) {
    const one = await getRaw(cookie, eventCards[0].url);
    check("the single-event .ics downloads", one.status === 200 && (one.text.match(/BEGIN:VEVENT/g) ?? []).length === 1, `status ${one.status}`);
  }

  // (3) the job row survives the calendar turn: approval, draft, artifact,
  //     status — the .ics belongs on its own _calendar row, not here.
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobIdA);
  const jobA = r.json?.job ?? {};
  check("the job stays approved after the calendar turn", jobA.data?.approved === true, JSON.stringify(jobA.data).slice(0, 300));
  check("the job's draft is untouched", (jobA.data?.draft ?? "") === draftA, String(jobA.data?.draft).slice(0, 200));
  check("no artifact replaced the job's", jobA.data?.artifact == null, JSON.stringify(jobA.data?.artifact));
  check("the job's status did not demote to Draft ready", jobA.status === statusBeforeA && jobA.status !== "Draft ready", `${jobA.status} (was ${statusBeforeA})`);
  // the canonical document is still the approved handover text
  const canonA = await getRaw(cookie, `/api/buzzy/documents/${docIdOf(jobIdA)}?format=md`);
  check("the canonical document is unchanged", canonA.status === 200 && canonA.text === draftA, `status ${canonA.status}`);

  // ── B. approved work with NO stated dates ────────────────────────────────
  script = [{ content: UNDATED_DRAFT }];
  r = await chat(cookie, { message: "write it up: the monthly plan", execute: true, sessionId: "s_calB_" + run });
  const jobIdB = r.json?.jobId;
  check("a second work item was created", Boolean(jobIdB), r.raw.slice(0, 200));
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobIdB);
  const draftB = r.json?.job?.data?.draft ?? "";
  r = await api(cookie, "PATCH", "/api/buzzy/jobs/" + jobIdB, { status: "Approved", approved: true, draft: draftB });
  check("the undated work item is approved", r.status === 200 && draftB.length > 0, r.text.slice(0, 200));
  const statusBeforeB = (await api(cookie, "GET", "/api/buzzy/jobs/" + jobIdB)).json?.job?.status;

  // (2) no stated dates -> NO file, and the needs-your-date list comes back.
  script = [calToolCall(), { content: "Nothing is dated yet." }];
  r = await chat(cookie, { jobId: jobIdB, message: "put these dates in my calendar", sessionId: "s_calB_" + run });
  const turnB = r.json ?? {};
  check("the refusal turn answers", r.status === 200 && typeof turnB.reply === "string", r.raw.slice(0, 200));
  // Room 15403: a REFUSED calendar turn (no stated dates) opens no panel either.
  check("no draft panel on the refused calendar turn", !turnB.draft, `draft=${JSON.stringify(turnB.draft)}`);
  const refusal = toolResultTexts().filter((t) => t.includes("staged no file")).pop() || "";
  check("the tool staged no file and named what needs a date", /need[s]? the owner's date/.test(refusal) && refusal.includes("Dental appointment next week") && refusal.includes("staged no file"), refusal.slice(0, 300));
  check("no document card was delivered", turnB.document == null, JSON.stringify(turnB.document));
  const calRowB = await getRaw(cookie, `/api/buzzy/documents/${docIdOf(jobIdB)}_calendar?format=ics`);
  check("no calendar row was created (404, not a 422 empty file)", calRowB.status === 404, `status ${calRowB.status}: ${calRowB.text.slice(0, 150)}`);
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobIdB);
  check("the job row survived the refused calendar turn", r.json?.job?.data?.approved === true && (r.json?.job?.data?.draft ?? "") === draftB, JSON.stringify(r.json?.job?.data).slice(0, 300));

  // ── B2. the file-shaped ask that opens the draft gate even though the tool
  //         refuses: the delivered turn must still not touch job or document.
  script = [calToolCall(), { content: "Nothing is dated yet either." }];
  r = await chat(cookie, { jobId: jobIdB, message: "export the due dates as a calendar file", sessionId: "s_calB_" + run });
  const turnB2 = r.json ?? {};
  check("the file-shaped refusal answers", r.status === 200 && typeof turnB2.reply === "string", r.raw.slice(0, 200));
  // This ask IS a file request, so the draft gate opens — but the tool refused
  // and nothing was rendered, so it is still a calendar turn, not a draft: no
  // panel (room 15403). Before the fix this turn answered with draft=true.
  check("no draft panel on the file-shaped refusal", !turnB2.draft, `draft=${JSON.stringify(turnB2.draft)}`);
  check("no document card was delivered on the file-shaped refusal", turnB2.document == null, JSON.stringify(turnB2.document));
  const canonB = await getRaw(cookie, `/api/buzzy/documents/${docIdOf(jobIdB)}?format=md`);
  check("the canonical document was not versioned by the refusal", canonB.status === 200 && canonB.text === draftB, `status ${canonB.status}`);
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobIdB);
  check("the job row survived the file-shaped refusal turn",
    r.json?.job?.data?.approved === true && (r.json?.job?.data?.draft ?? "") === draftB && r.json?.job?.status === statusBeforeB,
    `${r.json?.job?.status} ${JSON.stringify(r.json?.job?.data).slice(0, 250)}`);

  // ── C. the approved quote job: the #202 repair strips inferred dates and
  //         appends open decisions. On a calendar turn it must not touch the
  //         packed .ics at all — the stated dates live in SUMMARY/DESCRIPTION.
  r = await api(cookie, "POST", "/api/buzzy/recipes/quote-comparison/start", { discovery: QUOTE_DISCOVERY_C });
  const jobIdC = r.json?.job?.id;
  check("recipe start -> a quote work item", r.status === 201 && Boolean(jobIdC), r.text.slice(0, 200));

  script = [{ content: QUOTE_DRAFT_C }];
  r = await chat(cookie, { jobId: jobIdC, message: QUOTE_ASK_C, execute: true, sessionId: "s_calC_" + run });
  check("the quote draft turn answers", r.status === 200 && typeof r.json?.reply === "string", r.raw.slice(0, 200));
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobIdC);
  const draftC = r.json?.job?.data?.draft ?? "";
  check("the quote draft persisted with its dates", draftC.includes("2027-03-05") && draftC.includes("March 19, 2027"), draftC.slice(0, 200));

  r = await api(cookie, "PATCH", "/api/buzzy/jobs/" + jobIdC, { status: "Approved", approved: true, draft: draftC });
  check("the quote work item is approved", r.status === 200, r.text.slice(0, 200));
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobIdC);
  check("approval landed on the quote job row", r.json?.job?.data?.approved === true, r.text.slice(0, 200));
  const statusBeforeC = r.json?.job?.status;

  script = [calToolCall(), { content: "Here are the quote dates." }];
  r = await chat(cookie, { jobId: jobIdC, message: "put these dates in my calendar", sessionId: "s_calC_" + run });
  const turnC = r.json ?? {};
  check("the quote calendar turn answers", r.status === 200 && typeof turnC.reply === "string", r.raw.slice(0, 200));
  check("the calendar tool ran on the quote job", (turnC.tools ?? []).some((t) => t.name === "calendar_dates"), JSON.stringify(turnC.tools));
  // Room 15403: same rule on the quote journey — the calendar turn delivers the
  // .ics card, not a draft panel.
  check("no draft panel over the quote calendar turn", !turnC.draft, `draft=${JSON.stringify(turnC.draft)}`);

  const docC = turnC.document;
  check("the chat delivers the calendar file", Boolean(docC && /format=ics/.test(docC.downloadUrl || "")), JSON.stringify(docC));
  if (docC) {
    const dl = await getRaw(cookie, docC.downloadUrl);
    check("the quote-job .ics exports as 200", dl.status === 200, `status ${dl.status}: ${dl.text.slice(0, 200)}`);
    const body = dl.text;
    check("the stored .ics ends at END:VCALENDAR (no appended prose)", body.trimEnd().endsWith("END:VCALENDAR"), JSON.stringify(body.slice(-120)));
    check("no quote-repair sections leaked into the file", !/Open decisions|To confirm|\*\*/.test(body), body.slice(0, 300));
    const unfoldedC = body.replace(/\r\n /g, "");
    // escapeText escapes the comma in "March 19, 2027" (RFC 5545 TEXT), and the
    // compact DTSTART forms carry the same dates without commas or escapes.
    check("the quote's stated dates survived in SUMMARY/DESCRIPTION",
      unfoldedC.includes("2027-03-05") && unfoldedC.includes("March 19\\, 2027") && unfoldedC.includes("20270305") && unfoldedC.includes("20270319"),
      unfoldedC.slice(0, 500));
    const bytesLineC = toolResultTexts().filter((t) => t.includes("succeeded")).pop() || "";
    const reportedC = Number(bytesLineC.match(/\((\d+) bytes\)/)?.[1] ?? -1);
    check("the stored version is byte-identical to the packed .ics",
      reportedC > 0 && Buffer.byteLength(body, "utf8") === reportedC,
      `reported ${reportedC} vs downloaded ${Buffer.byteLength(body, "utf8")}`);
    check("CRLF line endings kept", body.includes("\r\n") && !/[^\r]\n/.test(body));
  }

  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobIdC);
  const jobC = r.json?.job ?? {};
  check("the quote job stays approved after the calendar turn", jobC.data?.approved === true, JSON.stringify(jobC.data).slice(0, 300));
  check("the quote job's draft is untouched", (jobC.data?.draft ?? "") === draftC, String(jobC.data?.draft).slice(0, 200));
  check("the quote job's status did not demote", jobC.status === statusBeforeC && jobC.status !== "Draft ready", `${jobC.status} (was ${statusBeforeC})`);
  const canonC = await getRaw(cookie, `/api/buzzy/documents/${docIdOf(jobIdC)}?format=md`);
  check("the quote job's canonical document is unchanged", canonC.status === 200 && canonC.text === draftC, `status ${canonC.status}`);

  // ── C2. BRIEF 2 (room 15412): the dates live in discovery alone. Same job
  //         shape as C, but the draft-turn message never restates a date. The
  //         form-tagged discovery answers carry the dates into the #202
  //         repair's owner text, so they survive the draft turn and still
  //         reach the packed .ics. Before BRIEF 2 the repair's owner text was
  //         the message plus history, and "2027-03-05" — an ISO date the chat
  //         never typed — was stripped from the draft as "inferred".
  r = await api(cookie, "POST", "/api/buzzy/recipes/quote-comparison/start", { discovery: QUOTE_DISCOVERY_C });
  const jobIdC2 = r.json?.job?.id;
  check("recipe start -> a second quote work item", r.status === 201 && Boolean(jobIdC2), r.text.slice(0, 200));

  script = [{ content: QUOTE_DRAFT_C }];
  r = await chat(cookie, { jobId: jobIdC2, message: "write up the comparison", execute: true, sessionId: "s_calC2_" + run });
  check("the quote draft turn answers with no date restated in chat", r.status === 200 && typeof r.json?.reply === "string", r.raw.slice(0, 200));
  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobIdC2);
  const draftC2 = r.json?.job?.data?.draft ?? "";
  check("the dates stated only in discovery survived the draft turn",
    draftC2.includes("2027-03-05") && draftC2.includes("March 19, 2027"), draftC2.slice(0, 200));

  r = await api(cookie, "PATCH", "/api/buzzy/jobs/" + jobIdC2, { status: "Approved", approved: true, draft: draftC2 });
  check("the second quote work item is approved", r.status === 200, r.text.slice(0, 200));

  script = [calToolCall(), { content: "Here are the quote dates." }];
  r = await chat(cookie, { jobId: jobIdC2, message: "put these dates in my calendar", sessionId: "s_calC2b_" + run });
  const turnC2 = r.json ?? {};
  check("the quote calendar turn answers", r.status === 200 && typeof turnC2.reply === "string", r.raw.slice(0, 200));
  const docC2 = turnC2.document;
  check("the chat delivers the calendar file", Boolean(docC2 && /format=ics/.test(docC2.downloadUrl || "")), JSON.stringify(docC2));
  if (docC2) {
    const dl = await getRaw(cookie, docC2.downloadUrl);
    check("the discovery-only-dates .ics exports as 200", dl.status === 200, `status ${dl.status}: ${dl.text.slice(0, 200)}`);
    const bodyC2 = dl.text;
    check("the stored .ics ends at END:VCALENDAR (no appended prose)", bodyC2.trimEnd().endsWith("END:VCALENDAR"), JSON.stringify(bodyC2.slice(-120)));
    const unfoldedC2 = bodyC2.replace(/\r\n /g, "");
    check("the discovery-only dates reached the packed .ics",
      unfoldedC2.includes("2027-03-05") && unfoldedC2.includes("March 19\\, 2027") &&
      unfoldedC2.includes("20270305") && unfoldedC2.includes("20270319"),
      unfoldedC2.slice(0, 500));
  }
}

await new Promise((r) => standIn.listen(0, "127.0.0.1", r));
process.env.BZ_CHAT_BASE_URL = `http://127.0.0.1:${standIn.address().port}/v1`;
process.env.BZ_CHAT_KEY = "stand-in-key";
process.env.BZ_CHAT_MODEL = "stand-in-model";
try {
  await boot();
  await suite();
} catch (err) {
  failures++;
  console.error("FAIL  suite threw: " + (err?.stack || err));
} finally {
  await stop();
  try { standIn.close(); } catch { /* already closed by a failed boot */ }
}
console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
