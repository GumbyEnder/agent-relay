#!/usr/bin/env node
/**
 * CR-47 B1 — the notes on the job reach the model, end to end, hermetically.
 *
 * Live QA (room 13733) found the minutes ignoring the notes the owner pasted:
 * "Build the minutes from these notes." answered "Please provide the notes…".
 * The cause was in the turn, not the prompt wording — chatLoop built its system
 * prompt from the job title and the discovery answers and never read
 * buzzy_papers / buzzy_paper_facts, so the notes the paper panel had saved on
 * the job were invisible to the model.
 *
 * This test boots the BUILT server against an in-process stand-in model and
 * walks the real route:
 *
 *   start (recipe) → paste the notes (POST /api/buzzy/papers) → confirm the
 *   proposed lines → "Build the minutes from these notes." → the stand-in
 *   inspects the system prompt it was actually handed.
 *
 * It asserts the notes text, the confirmed lines and the "do not ask again"
 * rule are in that prompt (B1); that the reply may say "transcript" (B3); that
 * "Put the confirmed actions on the board." opens write_paper_cards and writes
 * a card (B2); and that the command never lands in meeting_actions (B4).
 *
 * Usage: node scripts/test-meeting-notes-http.mjs   (after `npm run build`)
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

const NOTES = [
  "Attendees: Priya, Tomas",
  "We decided to switch the courier to Northline from January",
  "Priya will book the courier by Friday",
  "Tomas will update the delivery sheet by Monday",
  "Someone needs to chase the landlord about parking.",
].join("\n");

// The line only the notes carry (never the chat message), and the confirmed action.
const NOTES_MARK = "switch the courier to Northline from January";
const CONFIRMED_MARK = "Priya will book the courier by Friday";
const COMMAND = "Put the confirmed actions on the board.";
const REPLAY_TEXT = "I read the transcript and built the minutes from it.";

// The minutes the model wrote in room 13815: the decision paraphrases one word
// ("starting" for "from"), one action is ownerless, and the closing sentence is
// prose. On 61fcc43f the guard deleted the decision and the landlord line and
// deleted the closing sentence as an invented action.
const MINUTES_REPLY = [
  "# Meeting Minutes",
  "",
  "## Attendees",
  "- Priya",
  "- Tomas",
  "",
  "## Decisions",
  "- Switch courier to Northline starting January.",
  "",
  "## Actions",
  "- Priya will book the courier by Friday.",
  "- Tomas will update the delivery sheet by Monday.",
  "- Chase the landlord about the parking issue.",
  "",
  "Thanks — please confirm if these lines are accurate before this goes out to everyone on the team.",
].join("\n");
const MINUTES_ASK = "Write the meeting minutes as a document.";
const MINUTES_AGAIN = "Write the minutes again from the same notes.";

// Room 13859 B1a: the model states the gap the notes leave as a placeholder —
// a label at 1280, a subject at 390 — and invents one action outright. The
// guard must keep the two placeholder lines and mark them open, and still drop
// the invented one.
const PLACEHOLDER_MINUTES_REPLY = [
  "# Meeting Minutes: QA ops sync",
  "",
  "## Attendees",
  "- Priya",
  "- Tomas",
  "",
  "## Decisions",
  "- Switch courier to Northline starting January.",
  "",
  "## Actions",
  "- Priya will book the courier by Friday.",
  "- [Unassigned]: Chase the landlord about parking.",
  "- [Name of person] needs to update the delivery sheet by Monday.",
  // room 13985 (390): a slash-joined gap label is one placeholder, with or
  // without a colon — the guard used to read it as a stranger's name, delete
  // the notes' own line and raise a false "the notes do not record this action".
  "- [Name/Role] to update the delivery sheet by Monday",
  "- [Name / Owner]: book the courier by Friday.",
  "- [Unassigned]: Chase the plumber about the boiler.",
].join("\n");

let BASE = "";
let MAIL_LOG = "";
let child = null;
let stub = null;
let mailDir = null;
let serverLog = "";
const seen = [];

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
        const messages = body.messages || [];
        const system = messages.filter((m) => m.role === "system").map((m) => String(m.content || "")).join("\n");
        const user = String([...messages].reverse().find((m) => m.role === "user")?.content || "");
        const toolNames = (body.tools || []).map((t) => t?.function?.name).filter(Boolean);
        const askedCards = /confirmed actions/i.test(user);
        const sawToolResult = messages.some((m) => m.role === "tool");

        // The slot extractor is a separate, non-stream JSON call. Empty object:
        // nothing to extract, nothing to interfere with the turn under test.
        if (/Extract these four facts|Respond with ONLY a JSON object/.test(system)) {
          seen.push({ kind: "extract", tools: toolNames });
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            id: "stand-in", object: "chat.completion",
            choices: [{ index: 0, message: { role: "assistant", content: "{}" }, finish_reason: "stop" }],
            usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
          }));
          return;
        }

        const replyText = /Write the meeting minutes as a document/i.test(user)
          ? MINUTES_REPLY
          : /Write the minutes again/i.test(user)
            ? PLACEHOLDER_MINUTES_REPLY
            : REPLAY_TEXT;
        seen.push({ kind: "reply", system, user: user.slice(0, 160), tools: toolNames, askedCards });

        if (askedCards && toolNames.includes("write_paper_cards") && !sawToolResult) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({
            id: "stand-in", object: "chat.completion",
            choices: [{
              index: 0,
              message: {
                role: "assistant",
                content: null,
                tool_calls: [{ id: "call_cards_1", type: "function", function: { name: "write_paper_cards", arguments: "{}" } }],
              },
              finish_reason: "tool_calls",
            }],
            usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
          }));
          return;
        }

        if (body.stream) {
          const base = { id: "stand-in", model: "stand-in", object: "chat.completion.chunk" };
          const nl = String.fromCharCode(10, 10);
          res.writeHead(200, { "content-type": "text/event-stream" });
          const chunk = { ...base, choices: [{ index: 0, delta: { content: replyText }, finish_reason: null }] };
          res.write("data: " + JSON.stringify(chunk) + nl);
          res.write("data: " + JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }) + nl);
          res.write("data: END" + nl);
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          id: "stand-in", object: "chat.completion",
          choices: [{ index: 0, message: { role: "assistant", content: replyText }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: replyText.length, total_tokens: 20 + replyText.length },
        }));
      });
    });
    srv.listen(port, "127.0.0.1", () => done(srv));
  });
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
  mailDir = mkdtempSync(join(tmpdir(), "bz-meeting-"));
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
      BZ_CHAT_BASE_URL: "http://127.0.0.1:" + stubPort,
      BZ_CHAT_KEY: "stand-in",
      BZ_CHAT_MODEL: "stand-in",
      BZ_EXTRACT_MODEL: "stand-in",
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
  console.error("FAIL  server never became healthy on " + BASE + (tail ? "\n------ server output ------ \n" + tail : ""));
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
  for (let attempt = 0; attempt < 40; attempt++) {
    if (existsSync(MAIL_LOG)) {
      const lines = readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse();
      for (const line of lines) {
        try {
          const mail = JSON.parse(line);
          if (mail.to !== email) continue;
          const url = mail.actionUrl || (mail.html || "").match(/href="([^"]*magic-link\/verify[^"]*)"/)?.[1];
          if (url) return url.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, BASE);
        } catch { /* partial line */ }
      }
    }
    await sleep(500);
  }
  throw new Error("no magic-link mail for " + email);
}

async function signIn(email) {
  const res = await fetch(BASE + "/api/auth/sign-in/magic-link", {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error("magic-link request failed " + res.status + ": " + (await res.text()).slice(0, 200));
  const url = await readMailUrl(email);
  const v = await fetch(url, { redirect: "manual" });
  const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  if (!cookie.includes("session_token")) throw new Error("no session cookie from verify (" + v.status + ")");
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
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}

async function suite() {
  const run = "m" + Date.now().toString(36);
  const cookie = await signIn("bz-meeting-" + run + "@test.local");
  check("signed in by magic link", Boolean(cookie));

  let r = await api(cookie, "POST", "/api/buzzy/companies", { name: "QA Meeting Co " + run });
  const companyId = r.json?.company?.id;
  check("company created", r.status === 201 && Boolean(companyId), r.text.slice(0, 200));

  r = await api(cookie, "POST", "/api/buzzy/starters/meeting-capture/start", { companyId });
  const jobId = r.json?.job?.id;
  check("meeting-capture work item started", r.status === 201 && Boolean(jobId), r.text.slice(0, 200));

  r = await api(cookie, "POST", "/api/buzzy/papers", {
    companyId, jobId, filename: "", text: NOTES, fileKind: "paste",
  });
  const paper = r.json?.paper;
  check("the notes save as a meeting paper", r.status === 200 && paper?.kind === "meeting", r.text.slice(0, 300));
  const facts = paper?.facts ?? [];
  check(
    "the panel proposes attendees, the decision and the two named actions, and not the ownerless line",
    facts.filter((f) => f.key === "action").length === 2 &&
      !facts.some((f) => f.key === "action" && /landlord/i.test(f.value)),
    JSON.stringify(facts.map((f) => [f.key, f.value])),
  );

  // Confirm every proposed line, exactly as "That's right" does in the panel.
  let confirmedCount = 0;
  for (const f of facts) {
    const one = await api(cookie, "POST", `/api/buzzy/papers/${paper.id}/lines`, { lineId: f.id, action: "confirm" });
    if (one.status === 200 && one.json?.ok !== false) confirmedCount++;
    else console.log("  confirm failed: " + one.status + " " + one.text.slice(0, 160));
  }
  check("every proposed line confirms", confirmedCount === facts.length, confirmedCount + "/" + facts.length);
  r = await api(cookie, "GET", `/api/buzzy/papers?companyId=${companyId}&jobId=${jobId}`);
  const confirmed = (r.json?.paper?.facts ?? []).filter((f) => f.status === "confirmed");
  check("the paper reads back with the confirmed lines", confirmed.length === facts.length, JSON.stringify(confirmed.map((f) => f.key)));

  // ── B1: the turn the QA ran ──────────────────────────────────────────────
  seen.length = 0;
  r = await api(cookie, "POST", "/api/buzzy/chat", {
    jobId, sessionId: "sess_" + run, message: "Build the minutes from these notes.", attemptId: "probe-" + run + "-1",
  });
  check("the minutes turn answers", r.status === 200 && r.json?.ok === true, r.text.slice(0, 300));
  const turns = seen.filter((s) => s.kind === "reply");
  const minutesPrompt = turns.map((t) => t.system).join("\n");
  check("the model was handed a reply prompt", turns.length > 0, JSON.stringify(seen));
  check("the system prompt carries the pasted notes (B1)", minutesPrompt.includes(NOTES_MARK), minutesPrompt.slice(0, 500));
  check("the system prompt carries the confirmed line (B1)", minutesPrompt.includes(CONFIRMED_MARK));
  check("the system prompt fences the notes as data (B1)", /--- BEGIN NOTES ---/.test(minutesPrompt) && /--- END NOTES ---/.test(minutesPrompt));
  check("the system prompt forbids asking for the notes again (B1)", /Do not ask the owner to provide the notes/i.test(minutesPrompt));
  check("the system prompt no longer tells the model the notes may be missing (B1)", !/If the notes or transcript are not on the job yet/.test(minutesPrompt));
  check("the reply may say the word transcript (B3)", /transcript/i.test(String(r.json?.reply ?? "")), String(r.json?.reply ?? ""));
  check("nothing was redacted out of the reply (B3)", !/\[redacted\]/.test(String(r.json?.reply ?? "")));

  // ── B2/B4: put the confirmed actions on the board ───────────────────────
  seen.length = 0;
  r = await api(cookie, "POST", "/api/buzzy/chat", {
    jobId, sessionId: "sess_" + run, message: COMMAND, attemptId: "probe-" + run + "-2",
  });
  check("the cards turn answers", r.status === 200 && r.json?.ok === true, r.text.slice(0, 300));
  const cardTurn = seen.filter((s) => s.kind === "reply").find((s) => /confirmed actions/i.test(s.user));
  check("the turn asked for the cards was seen", Boolean(cardTurn), JSON.stringify(seen.map((s) => s.user)));
  check("write_paper_cards is offered on the QA wording (B2)", Boolean(cardTurn?.tools?.includes("write_paper_cards")), JSON.stringify(cardTurn?.tools));

  r = await api(cookie, "GET", "/api/buzzy/jobs/" + jobId);
  const board = r.json?.job?.data?.board ?? {};
  const waiting = board.Waiting ?? [];
  check("the tap wrote the confirmed actions onto the board (B2)", waiting.length >= 1, JSON.stringify(board));
  check("a card names the confirmed owner (B2)", waiting.some((c) => /Priya/i.test(String(c.title ?? ""))), JSON.stringify(waiting));
  const discovery = r.json?.job?.data?.discovery ?? {};
  check("the command never landed in meeting_actions (B4)", !/confirmed actions on the board/i.test(String(discovery.meeting_actions ?? "")), JSON.stringify(discovery));

  // ── B1 guard: the minutes the model writes are not contradicted (13815) ──
  seen.length = 0;
  r = await api(cookie, "POST", "/api/buzzy/chat", {
    jobId, sessionId: "sess_" + run, message: MINUTES_ASK, attemptId: "probe-" + run + "-3",
  });
  const minutesReply = String(r.json?.reply ?? "");
  check("the document turn answers", r.status === 200 && r.json?.ok === true, r.text.slice(0, 300));
  check("the guard keeps the decision the notes record (B1)", /Switch courier to Northline starting January/.test(minutesReply), minutesReply);
  check(
    "the guard does not contradict the notes it was given (B1)",
    !/\[To confirm \(decision\)/.test(minutesReply) && !/The notes do not record this decision/.test(minutesReply),
    minutesReply,
  );
  check(
    "the owned actions are not marked unassigned (B1)",
    !/Priya will book the courier by Friday — \[Owner to confirm\]/.test(minutesReply) &&
      !/Tomas will update the delivery sheet by Monday — \[Owner to confirm\]/.test(minutesReply),
    minutesReply,
  );
  check(
    "the ownerless landlord line is kept and marked open (B1)",
    /Chase the landlord about the parking issue\. — \[Owner to confirm\]/.test(minutesReply),
    minutesReply,
  );
  check(
    "the minutes' own closing sentence is not deleted as an action (B1)",
    /please confirm if these lines are accurate/i.test(minutesReply) &&
      !/\[To confirm \(action\): the minutes said “Thanks/.test(minutesReply),
    minutesReply,
  );

  // ── B1a (13859): the model's no-owner placeholder is not a name ──────────
  seen.length = 0;
  r = await api(cookie, "POST", "/api/buzzy/chat", {
    jobId, sessionId: "sess_" + run, message: MINUTES_AGAIN, attemptId: "probe-" + run + "-4",
  });
  const placeholderReply = String(r.json?.reply ?? "");
  check("the placeholder minutes turn answers", r.status === 200 && r.json?.ok === true, r.text.slice(0, 300));
  check(
    "the [Unassigned] line is kept and marked open, not called invented (B1a)",
    /^- Chase the landlord about parking\. — \[Owner to confirm\]$/m.test(placeholderReply) &&
      !/the minutes said “[^”]*landlord/i.test(placeholderReply),
    placeholderReply,
  );
  check(
    "the [Unassigned] label does not reach the minutes (B1a)",
    !/^- \[Unassigned\]/m.test(placeholderReply),
    placeholderReply,
  );
  check(
    "the [Name of person] subject line is kept and marked open (B1a)",
    /needs to update the delivery sheet by Monday\. — \[Owner to confirm\]$/m.test(placeholderReply),
    placeholderReply,
  );
  check(
    "an action the notes never state is still removed (B1a control)",
    !/^- (?:\[Unassigned\]: )?Chase the plumber about the boiler\.?/m.test(placeholderReply) &&
      /To confirm \(action\): the minutes said “[^”]*plumber/i.test(placeholderReply),
    placeholderReply,
  );
  // room 13985: the slash-joined label the model wrote at 390 is a placeholder
  // like any other — the line stays, the marker is added, no false question.
  check(
    "a [Name/Role] subject label is kept and marked open (13985)",
    /^- \[Name\/Role\] to update the delivery sheet by Monday — \[Owner to confirm\]$/m.test(placeholderReply),
    placeholderReply,
  );
  check(
    "a [Name / Owner] label with a colon is stripped and marked open (13985)",
    /^- book the courier by Friday\. — \[Owner to confirm\]$/m.test(placeholderReply),
    placeholderReply,
  );
  const actionQuestions = placeholderReply.split("\n").filter((l) => /To confirm \(action\)/.test(l));
  check(
    "a slash gap label raises no false question (13985)",
    actionQuestions.length === 1 && /plumber/i.test(actionQuestions[0]),
    placeholderReply,
  );

  console.log("\n" + passed + " passed, " + failures + " failed");
  if (failures) process.exitCode = 1;
}

try {
  await boot();
  console.log("base=" + BASE);
  await suite();
} catch (err) {
  failures++;
  console.error("FAIL  " + (err instanceof Error ? err.message : err));
  const tail = serverLog.trim().split("\n").slice(-25).join("\n");
  if (tail) console.error("------ server output ------ \n" + tail + "\n---------------------------");
} finally {
  await stop();
}
process.exit(failures ? 1 : 0);
