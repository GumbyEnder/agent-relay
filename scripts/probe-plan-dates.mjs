#!/usr/bin/env node
/**
 * probe-plan-dates.mjs — end-to-end evidence for CR-24 ("BeeZilla works out when").
 *
 * Boots the BUILT server on an ephemeral port with a local stand-in provider and
 * the dev mail inbox, signs in with a magic link, and drives the real chat route.
 * The stand-in is what plays the model, so this proves the HARNESS — routing,
 * the tool surface, the registry, the executor, the tool result the model is
 * handed — without spending a provider call and without letting a model's prose
 * stand in for the contract.
 *
 * What it proves:
 *   1. a message that ASKS for the dates gets a tool surface, and plan_dates is on it;
 *   2. the model's tool call runs, and the result it is handed carries the dates the
 *      shaper computed (checked against the probe's OWN calendar arithmetic, not the
 *      shaper's);
 *   3. a money step comes back undated — the tool result says NEEDS YOUR DATE and
 *      carries no date for that step — and the step after it is undated too;
 *   4. a plain question and a question about a PAST date get no tool list at all
 *      (the streaming path every other chat turn keeps).
 *
 * Usage: node scripts/probe-plan-dates.mjs   (npm run build first)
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
  mailDir = mkdtempSync(join(tmpdir(), "bz-plandates-"));
  MAIL_LOG = join(mailDir, "outbound-mail.jsonl");
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;

  const env = { ...process.env };
  for (const key of ["RESEND_API_KEY", "SMTP_URL", "SMTP_HOST"]) delete env[key];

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
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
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

// ── the probe's own calendar arithmetic, written independently of the shaper ──
const DAY = 86_400_000;
const isoOf = (t) => new Date(t).toISOString().slice(0, 10);
const isWorkday = (t) => { const d = new Date(t).getUTCDay(); return d !== 0 && d !== 6; };
const nextWorkday = (t) => { let x = t; while (!isWorkday(x)) x += DAY; return x; };
const finishAfter = (t, n) => { let x = t; let left = n; for (;;) { if (isWorkday(x)) { left -= 1; if (left <= 0) return x; } x += DAY; } };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** The same label the tool prints: "Mon 30 Nov 2026". */
const labelOf = (t) => { const d = new Date(t); return `${WEEKDAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
function todayUtc() {
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

// ── the stand-in provider ────────────────────────────────────────────────────
const seen = [];
let script = [];
const standIn = createHttpServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    let p = {};
    try { p = JSON.parse(body || "{}"); } catch { /* empty body is a valid frame */ }
    seen.push(p);
    // The harness makes an internal pre-pass call with NO tools before the tool
    // turn. A scripted reply belongs to the request that was actually given a tool
    // list; anything else gets a neutral line, or the script would be spent on the
    // wrong call and the tool would never run.
    const carriesTools = Array.isArray(p.tools) && p.tools.length > 0;
    // The tool result comes back to the model as a USER message (server.ts:2782),
    // so that is what marks the follow-up request, not a tool list.
    const carriesResult = (p.messages ?? []).some(
      (m) => typeof m.content === "string" && /plan_dates (result|refused)/.test(m.content),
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

const toolCall = (args) => ({
  tool_calls: [{
    id: "call_plan_1",
    type: "function",
    function: { name: "plan_dates", arguments: JSON.stringify(args) },
  }],
});

/**
 * The tool result the harness handed the model. It travels as a USER message
 * (server.ts: `followUpMessages.push({ role: "user", content: out.message })`),
 * not as an OpenAI `role: "tool"` frame — so match on the text, not the role.
 */
function toolResultTexts() {
  const out = [];
  for (const p of seen) {
    for (const m of p.messages ?? []) {
      if (typeof m.content === "string" && /plan_dates (result|refused)/.test(m.content)) out.push(m.content);
    }
  }
  return out;
}

async function suite() {
  const run = "cr24" + Date.now().toString(36);
  const email = `bz-cr24-${run}@test.local`;
  const cookie = await signIn(email);
  check("signed in via a magic link", Boolean(cookie));

  const start = nextWorkday(todayUtc());
  const f1 = finishAfter(start, 2);
  const s2 = nextWorkday(f1 + DAY);
  const f2 = finishAfter(s2, 1);
  const s3 = nextWorkday(f2 + DAY);
  const f3 = finishAfter(s3, 3);

  // ── 1. the schedule ask opens a surface, and plan_dates is on it ──────────
  const markA = seen.length;
  script = [
    toolCall({
      steps: [
        { id: "s1", title: "Measure the yard", days: 2 },
        { id: "s2", title: "Set the posts", days: 1, dependsOn: ["s1"] },
        { id: "s3", title: "Fit the panels", days: 3, dependsOn: ["s2"] },
      ],
    }),
    { content: "Here is when each step lands." },
  ];
  let r = await chat(cookie, { message: "work out when the fence will be finished: measure 2 days, then set the posts 1 day, then fit the panels 3 days", sessionId: "s_" + run + "_a" });
  const askReqs = seen.slice(markA);
  if (process.env.DEBUG_TRACE) {
    console.log("TRACE schedule turn:", JSON.stringify(askReqs.map((p) => ({ stream: Boolean(p.stream), tools: (p.tools ?? []).length, toolChoice: p.tool_choice, msgs: (p.messages ?? []).length }))));
    console.log("TRACE reply:", JSON.stringify(r.json?.reply ?? r.raw).slice(0, 300));
  }
  const offered = askReqs.find((p) => Array.isArray(p.tools) && p.tools.length);
  const names = (offered?.tools ?? []).map((t) => t?.function?.name);
  check("the schedule ask was sent a tool list", Boolean(offered), JSON.stringify(askReqs.map((p) => Array.isArray(p.tools))));
  check("plan_dates is on that list", names.includes("plan_dates"), names.join(","));
  check("the turn ran plan_dates", (r.json?.tools ?? []).some((t) => t.name === "plan_dates" && t.ok !== false), JSON.stringify(r.json?.tools));
  check("the turn answered (200)", r.status === 200, String(r.status) + " " + String(r.raw).slice(0, 200));
  check("the answer is the model's line AFTER the dates came back", r.json?.reply === "Here is when each step lands.", JSON.stringify(r.json?.reply));

  // ── 2. the dates the model was handed are the probe's own numbers ────────
  const textA = toolResultTexts().find((t) => t.includes("plan_dates result")) || "";
  check("the model was handed a plan_dates result", Boolean(textA), textA.slice(0, 200));
  check("it states the basis, not a bare number", /basis: counted from (today|the start date you gave)/.test(textA), textA.slice(0, 300));
  for (const [label, value] of [["s1 start", start], ["s1 finish", f1], ["s2 start", s2], ["s2 finish", f2], ["s3 start", s3], ["s3 finish", f3]]) {
    check(`the tool result carries the computed ${label} (${labelOf(value)})`, textA.includes(labelOf(value)), textA.slice(0, 500));
  }
  check("every printed date carries its year", (textA.match(/\b\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\b(?! \d{4})/g) ?? []).length === 0, textA.slice(0, 400));
  check("the result forbids the model from inventing dates", /never propose one/.test(textA), textA.slice(-200));
  check("no weekend date is printed", !/\b(Sat|Sun) \d/.test(textA), textA.slice(0, 400));

  // ── 3. money is never dated by guess, and neither is what follows it ──────
  const markB = seen.length;
  script = [
    toolCall({
      steps: [
        { id: "s1", title: "Agree the scope", days: 1 },
        { id: "s2", title: "Pay the deposit", days: 1, dependsOn: ["s1"], kind: "money" },
        { id: "s3", title: "Fit the panels", days: 2, dependsOn: ["s2"] },
      ],
    }),
    { content: "Two of those steps need a date from you." },
  ];
  r = await chat(cookie, { message: "what's the timeline? agree the scope 1 day, pay the deposit 1 day, then fit the panels 2 days", sessionId: "s_" + run + "_b" });
  const textB = toolResultTexts().filter((t) => t.includes("plan_dates result")).pop() || "";
  check("the money plan ran through plan_dates", (r.json?.tools ?? []).some((t) => t.name === "plan_dates"), JSON.stringify(r.json?.tools));
  const depositLine = textB.split("\n").find((l) => l.includes("Pay the deposit")) || "";
  const fitLine = textB.split("\n").find((l) => l.includes("Fit the panels")) || "";
  check("the payment step is refused a date", /NEEDS YOUR DATE/.test(depositLine) && /money/.test(depositLine), depositLine);
  check("no date appears on the payment line", !/\d{4}-\d{2}-\d{2}/.test(depositLine), depositLine);
  check("the step after it is undated too", /NEEDS YOUR DATE/.test(fitLine) && /waits on s2/.test(fitLine), fitLine);
  const datedSteps = (textB.match(/\d{4}-\d{2}-\d{2}/g) ?? []).length;
  check("only the first step carries a date", datedSteps <= 2, String(datedSteps) + " · " + textB.slice(0, 300));

  // ── 4. the ordinary chat turn keeps its streaming path ───────────────────
  const markC = seen.length;
  script = [{ content: "About fifteen years, with care." }];
  r = await chat(cookie, { message: "how long does a cedar fence last?", sessionId: "s_" + run + "_c" });
  const plainReqs = seen.slice(markC);
  check("a plain question is sent no tool list", plainReqs.every((p) => !Array.isArray(p.tools) || p.tools.length === 0), JSON.stringify(plainReqs.map((p) => (p.tools ?? []).length)));
  check("a plain question still answers", r.status === 200 && typeof r.json?.reply === "string", JSON.stringify(r.json).slice(0, 200));

  const markD = seen.length;
  script = [{ content: "You paid it on the 3rd." }];
  r = await chat(cookie, { message: "when did I pay the deposit?", sessionId: "s_" + run + "_d" });
  const pastReqs = seen.slice(markD);
  check("a question about a past date is sent no tool list", pastReqs.every((p) => !Array.isArray(p.tools) || p.tools.length === 0), JSON.stringify(pastReqs.map((p) => (p.tools ?? []).length)));
  check("the past-date question still answers", r.status === 200, String(r.status));

  // ── 5. the signed-in QA sentence: a "work out when" that mentions money ──────
  // Reproduced by buzzygrok on #475 (message 11365): this sentence is larger and mentions a
  // deposit, so one mode offered "ask a few questions / just go" and the turn returned ~900
  // lines before plan_dates was ever on the table. A clear request for the dates must run the
  // shaper on its FIRST turn, whatever the stakes.
  const markE = seen.length;
  script = [
    toolCall({
      steps: [
        { id: "s1", title: "Measure the yard", days: 2 },
        { id: "s2", title: "Pay the deposit", days: 1, dependsOn: ["s1"], kind: "money" },
        { id: "s3", title: "Fit the panels", days: 2, dependsOn: ["s2"] },
      ],
    }),
    { content: "The yard is dated; the deposit needs your date." },
  ];
  r = await chat(cookie, {
    message: "Work out when I can do this: measure the yard takes 2 working days, then pay the deposit, then fit the panels takes 2 working days.",
    sessionId: "s_" + run + "_e",
  });
  const qaReqs = seen.slice(markE);
  check("the money-shaped schedule ask is not answered with the one-mode choice", !r.json?.choice, JSON.stringify(r.json?.choice ?? null) + " " + String(r.raw).slice(0, 160));
  check("the money-shaped schedule ask is sent a tool list", qaReqs.some((p) => Array.isArray(p.tools) && p.tools.length > 0), JSON.stringify(qaReqs.map((p) => (p.tools ?? []).length)));
  const qaOffered = qaReqs.find((p) => Array.isArray(p.tools) && p.tools.length);
  check("plan_dates is on that list", (qaOffered?.tools ?? []).some((t) => t?.function?.name === "plan_dates"), JSON.stringify((qaOffered?.tools ?? []).map((t) => t?.function?.name)));
  check("it forces plan_dates on the first completion", qaOffered?.tool_choice?.function?.name === "plan_dates", JSON.stringify(qaOffered?.tool_choice ?? null));
  check("the money-shaped schedule ask ran plan_dates", (r.json?.tools ?? []).some((t) => t.name === "plan_dates" && t.ok !== false), JSON.stringify(r.json?.tools));
  check("the money-shaped schedule ask answered after the dates came back", r.json?.reply === "The yard is dated; the deposit needs your date.", JSON.stringify(r.json?.reply));
}

await new Promise((r) => standIn.listen(0, "127.0.0.1", r));
process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:" + standIn.address().port + "/v1";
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
console.log(failures === 0 ? "ALL CHECKS PASSED" : failures + " CHECK(S) FAILED");
process.exit(failures === 0 ? 0 : 1);
