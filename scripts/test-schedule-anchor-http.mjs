#!/usr/bin/env node
/**
 * #636 follow-up — "every Friday at 9am" is Friday at 09:00, end to end, hermetically.
 *
 * Boots the BUILT server against an in-process stand-in model (no key, no network,
 * no spend) and walks the exact ticket:
 *
 *   "Schedule a weekly job every Friday at 9am called Friday invoices"
 *
 * The stand-in deliberately calls `schedule_job` with a cadence and NOTHING ELSE —
 * no `day`, no `time` — because that is what the live model did on 2026-12-05. The
 * fix is that the server reads the day and the clock from the person's own sentence,
 * so the row still lands on Friday 09:00 in their zone; and the reply is settled
 * against that row, so it cannot say "weekly" and leave Friday 9am out.
 *
 * It also proves the reply guard: the stand-in's prose claims the schedule in its
 * own (wrong-ish) words, and what the person sees is the store's truth.
 *
 * Usage: node scripts/test-schedule-anchor-http.mjs   (after `npm run build`)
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

const ASK = "Schedule a weekly job every Friday at 9am called Friday invoices";
const ZONE = "Asia/Hong_Kong";
/** What the model said in its final turn — a claim the guard must not trust. */
const MODEL_REPLY = "I have scheduled a weekly job for the invoices. It repeats every week.";
const TOOL_ARGS = {
  action: "create",
  name: "Friday invoices",
  prompt: "Check the invoices and draft a summary for review",
  cadence: "weekly",
};
/**
 * The asks this file drives and the name the stand-in model gives each. The model
 * passes only name/prompt/cadence — no day, no time, no zone — because the fix is
 * that the server reads those from the person's own sentence.
 */
const SCENARIOS = [
  // #641: the same sentence with "Call the job …" — the ask that was refused with
  // "Tell me the cadence" while the cadence was already in the sentence. It also
  // matches the pattern below, so it must come first (find() takes the first hit).
  { match: /call the job QA638 sales/i, name: "QA638 Sales" },
  // #641: the verb-less QA sentence, matched before the #638 one below (both
  // contain "summarize Friday's sales"; only this one carries the comma).
  { match: /every monday at 9am, summarize/i, name: "QA641 Sales" },
  { match: /monday and friday/i, name: "Weekday invoices" },
  { match: /tuesday 14:30/i, name: "Tuesday standup" },
  // #638 review: the instruction names a second weekday; it must not become a run.
  { match: /summarize friday/i, name: "Sales summary" },
];

let BASE = "";
let STUB = "";
let child = null;
let stub = null;
let mailDir = null;
let serverLog = "";
const seen = [];
let failures = 0;
let passed = 0;

function check(name, cond, detail = "") {
  if (cond) {
    passed++;
    console.log("PASS  " + name);
    return;
  }
  failures++;
  console.log("FAIL  " + name + (detail ? "  — " + detail : ""));
}

async function freePort() {
  const srv = createNetServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

function startStub(port) {
  return new Promise((done) => {
    const srv = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        let body = {};
        try {
          body = JSON.parse(raw || "{}");
        } catch {
          /* not JSON */
        }
        const messages = Array.isArray(body.messages) ? body.messages : [];
        // The user turn may arrive as a string or as content parts; stringify so a
        // scenario match does not depend on which shape this route sends.
        const userTexts = messages.filter((m) => m.role === "user").map((m) => JSON.stringify(m.content ?? ""));
        // This conversation is one session, so the request carries its history. The
        // turn being answered is the LAST user message that is neither the digest of
        // the conversation so far nor the tool result handed back to the model.
        const firstUser =
          userTexts.filter((t) => !/Conversation so far|schedule_job result/.test(t)).pop() ??
          userTexts[0] ??
          "";
        const args = { ...TOOL_ARGS, name: SCENARIOS.find((s) => s.match.test(firstUser))?.name ?? TOOL_ARGS.name };
        const toolName = (body.tools ?? [])
          .map((t) => t?.function?.name)
          .filter(Boolean);
        const toolResult = messages.some((m) => m.role === "tool");
        seen.push({
          url: req.url,
          stream: Boolean(body.stream),
          tools: toolName,
          toolResult,
          firstUser: firstUser.slice(0, 200),
        });
        res.writeHead(200, { "content-type": "application/json" });
        // 1) The scheduling turn: answer with the tool call, and NOTHING about the
        //    day or time — precisely the live failure.
        if (!toolResult && toolName.includes("schedule_job")) {
          res.end(
            JSON.stringify({
              id: "stand-in",
              object: "chat.completion",
              choices: [
                {
                  index: 0,
                  message: {
                    role: "assistant",
                    content: "",
                    tool_calls: [
                      {
                        id: "call_sched_1",
                        type: "function",
                        function: { name: "schedule_job", arguments: JSON.stringify(args) },
                      },
                    ],
                  },
                  finish_reason: "tool_calls",
                },
              ],
              usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
            }),
          );
          return;
        }
        // 2) Everything else (the follow-up after the tool result, and any pre-pass)
        //    is plain prose.
        res.end(
          JSON.stringify({
            id: "stand-in",
            object: "chat.completion",
            choices: [
              { index: 0, message: { role: "assistant", content: MODEL_REPLY }, finish_reason: "stop" },
            ],
            usage: { prompt_tokens: 10, completion_tokens: MODEL_REPLY.length, total_tokens: 20 + MODEL_REPLY.length },
          }),
        );
      });
    });
    srv.listen(port, "127.0.0.1", () => done(srv));
  });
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
  mailDir = mkdtempSync(join(tmpdir(), "bz-sched-anchor-"));
  const port = await freePort();
  BASE = "http://127.0.0.1:" + port;
  const env = { ...process.env, AGENT_RELAY_DEV_MAIL: "1", AGENT_RELAY_MAIL_LOG_DIR: mailDir };
  for (const k of ["RESEND_API_KEY", "SMTP_URL", "SMTP_HOST", "DATABASE_URL", "BZ_SCHEDULER_SECRET"]) delete env[k];
  child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env: {
      ...env,
      PORT: String(port),
      HOST: "127.0.0.1",
      NODE_ENV: "production",
      BETTER_AUTH_URL: BASE,
      BETTER_AUTH_TRUSTED_ORIGINS: BASE,
      BZ_CHAT_BASE_URL: STUB,
      BZ_CHAT_KEY: "stand-in",
      BZ_CHAT_MODEL: "stand-in",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const keep = (c) => {
    serverLog = (serverLog + c.toString()).slice(-8000);
  };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(BASE + "/", { signal: AbortSignal.timeout(1500) });
      if (res.status < 500) return;
    } catch {
      /* not up yet */
    }
    await sleep(500);
  }
  const tail = serverLog.trim().split("\n").slice(-25).join("\n");
  console.error("FAIL  server never became healthy on " + BASE + (tail ? "\n" + tail : ""));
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
  if (stub) {
    stub.close();
    stub = null;
  }
  if (mailDir) {
    rmSync(mailDir, { recursive: true, force: true });
    mailDir = null;
  }
}

process.on("exit", () => {
  if (child && child.exitCode === null) child.kill("SIGKILL");
  if (mailDir) rmSync(mailDir, { recursive: true, force: true });
});

async function readMailUrl(email) {
  const log = join(mailDir, "outbound-mail.jsonl");
  for (let attempt = 0; attempt < 40; attempt++) {
    if (existsSync(log)) {
      const lines = readFileSync(log, "utf8").trim().split("\n").reverse();
      for (const line of lines) {
        try {
          const mail = JSON.parse(line);
          if (mail.to === email) {
            const url = mail.actionUrl || (mail.html || "").match(/href="([^"]*magic-link\/verify[^"]*)"/)?.[1];
            if (url) return url.replace(/&amp;/g, "&");
          }
        } catch {
          /* partial line */
        }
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
  if (!res.ok) throw new Error("magic-link request failed " + res.status + ": " + (await res.text()).slice(0, 160));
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
  try {
    json = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  return { status: res.status, json, text };
}

/** The zone's clock for an instant, without trusting the server's locale. */
function partsIn(value, zone) {
  const at = value instanceof Date ? value : new Date(String(value));
  const p = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const num = (t) => Number(p.find((x) => x.type === t)?.value ?? "0");
  const y = num("year");
  const m = num("month");
  const d = num("day");
  return { y, m, d, hh: num("hour") % 24, mm: num("minute"), dow: new Date(Date.UTC(y, m - 1, d)).getUTCDay() };
}

async function suite() {
  const run = "s" + Date.now().toString(36);
  const cookie = await signIn("bz-sched-" + run + "@test.local");
  check("signed in through the real magic-link flow", Boolean(cookie));

  const chat = await api(cookie, "POST", "/api/buzzy/chat", {
    message: ASK,
    execute: true,
    timeZone: ZONE,
  });
  check("the scheduling turn answered", chat.status === 200 && Boolean(chat.json), chat.status + " " + chat.text.slice(0, 200));

  const sawScheduleTool = seen.some((s) => s.tools.includes("schedule_job"));
  check("the model was given the schedule_job tool on that turn", sawScheduleTool, JSON.stringify(seen.map((s) => s.tools)));
  check(
    "the turn carried on after the tool call",
    seen.length >= 2,
    JSON.stringify(seen.map((s) => ({ tools: s.tools, toolResult: s.toolResult }))),
  );

  const reply = String(chat.json?.reply ?? chat.json?.text ?? "");
  check(
    "the reply states the day and time the person asked for",
    /every week on Friday at 09:00 \(Asia\/Hong_Kong\)/.test(reply),
    reply.slice(0, 300),
  );
  check(
    "the reply states a first run on a Friday at 09:00",
    /first run \d{4}-\d{2}-\d{2} 09:00 \(Fri, Asia\/Hong_Kong\)/.test(reply),
    reply.slice(0, 300),
  );
  check(
    "the model's own claim sentence is replaced by the store's line",
    !/I have scheduled a weekly job/.test(reply),
    reply.slice(0, 300),
  );
  check("nothing claims a send", !/\b(was|has been) sent\b/i.test(reply), reply.slice(0, 200));

  const list = await api(cookie, "GET", "/api/buzzy/scheduled");
  const rows = Array.isArray(list.json?.scheduled) ? list.json.scheduled : [];
  check("the route lists exactly one job", rows.length === 1, JSON.stringify(rows).slice(0, 300));
  const row = rows[0] ?? {};
  check("the row is weekly", row.cadence === "weekly", String(row.cadence));
  check("the row keeps Friday and 09:00", Number(row.day_of_week) === 5 && Number(row.at_minute) === 540, JSON.stringify(row));
  check("the row keeps the owner's zone", String(row.time_zone) === ZONE, String(row.time_zone));
  const first = partsIn(row.next_run_at, ZONE);
  check(
    "the next run is a Friday at 09:00 where they are",
    first.dow === 5 && first.hh === 9 && first.mm === 0,
    JSON.stringify({ next_run_at: row.next_run_at, first }),
  );
  const daysAhead = (new Date(String(row.next_run_at)).getTime() - Date.now()) / 86_400_000;
  check("and it is the next Friday, not seven days from the ask", daysAhead > 0 && daysAhead <= 7.01, String(daysAhead));

  // ── the three parsing gaps from the #637 review (message 13516) ────────
  // (1) two weekdays in one ask: both kept, both said.
  const multiChat = await api(cookie, "POST", "/api/buzzy/chat", {
    message: "Remind me every Monday and Friday at 9am called Weekday invoices to check the invoices",
    execute: true,
    timeZone: ZONE,
  });
  const multiReply = String(multiChat.json?.reply ?? multiChat.json?.text ?? "");
  check("the two-day ask answered", multiChat.status === 200 && Boolean(multiChat.json), multiChat.status + " " + multiChat.text.slice(0, 200));
  check(
    "the reply names both days, not only the first",
    /on Monday at 09:00/.test(multiReply) && /on Friday at 09:00/.test(multiReply),
    multiReply.slice(0, 500),
  );
  console.log("REPLY  two-day ask -> " + multiReply.replace(/\s+/g, " ").slice(0, 300));
  const afterMulti = await api(cookie, "GET", "/api/buzzy/scheduled");
  const multiRows = (Array.isArray(afterMulti.json?.scheduled) ? afterMulti.json.scheduled : []).filter((r) =>
    /\((Monday|Friday)\)$/.test(String(r.name)),
  );
  check("one row per named weekday", multiRows.length === 2, JSON.stringify(multiRows).slice(0, 400));
  check(
    "the rows are Monday and Friday at 09:00 in the owner's zone",
    JSON.stringify(multiRows.map((r) => Number(r.day_of_week)).sort()) === "[1,5]" &&
      multiRows.every((r) => Number(r.at_minute) === 540 && String(r.time_zone) === ZONE),
    JSON.stringify(multiRows).slice(0, 400),
  );

  // (2) a 24-hour clock with no "at", and (3) a zone named in the sentence that
  // outranks the browser's: asked from Hong Kong, meant in California.
  const tzChat = await api(cookie, "POST", "/api/buzzy/chat", {
    message: "Remind me every Tuesday 14:30 PST called Tuesday standup to draft the notes",
    execute: true,
    timeZone: ZONE,
  });
  const tzReply = String(tzChat.json?.reply ?? tzChat.json?.text ?? "");
  check("the zone-and-clock ask answered", tzChat.status === 200 && Boolean(tzChat.json), tzChat.status + " " + tzChat.text.slice(0, 200));
  check(
    "the reply states 14:30 on Tuesday in the zone they named",
    /on Tuesday at 14:30 \(America\/Los_Angeles\)/.test(tzReply),
    tzReply.slice(0, 500),
  );
  console.log("REPLY  zone ask -> " + tzReply.replace(/\s+/g, " ").slice(0, 300));
  const afterTz = await api(cookie, "GET", "/api/buzzy/scheduled");
  const tzRow = (Array.isArray(afterTz.json?.scheduled) ? afterTz.json.scheduled : []).find(
    (r) => String(r.time_zone) === "America/Los_Angeles",
  );
  check(
    "the row keeps the zone they named, not the browser's",
    Number(tzRow?.day_of_week) === 2 && Number(tzRow?.at_minute) === 870 && String(tzRow?.time_zone) === "America/Los_Angeles",
    JSON.stringify(tzRow),
  );
  const tzFirst = tzRow?.next_run_at
    ? partsIn(tzRow.next_run_at, "America/Los_Angeles")
    : { dow: null, hh: null, mm: null };
  check(
    "its first run is Tuesday 14:30 there",
    tzFirst.dow === 2 && tzFirst.hh === 14 && tzFirst.mm === 30,
    JSON.stringify({ next_run_at: tzRow?.next_run_at, tzFirst }),
  );

  // ── the #638 review (message 13533): a weekday in the instruction is not a run ──
  const oneChat = await api(cookie, "POST", "/api/buzzy/chat", {
    message: "Schedule a weekly job every Monday at 9am called Sales summary to summarize Friday's sales",
    execute: true,
    timeZone: ZONE,
  });
  const oneReply = String(oneChat.json?.reply ?? oneChat.json?.text ?? "");
  check("the one-Monday ask answered", oneChat.status === 200 && Boolean(oneChat.json), oneChat.status + " " + oneChat.text.slice(0, 200));
  check(
    "the reply names Monday once and never Friday",
    /on Monday at 09:00/.test(oneReply) && !/on Friday/.test(oneReply),
    oneReply.slice(0, 500),
  );
  console.log("REPLY  one-Monday ask -> " + oneReply.replace(/\s+/g, " ").slice(0, 300));
  const afterOne = await api(cookie, "GET", "/api/buzzy/scheduled");
  const oneRows = (Array.isArray(afterOne.json?.scheduled) ? afterOne.json.scheduled : []).filter((r) =>
    /^Sales summary/.test(String(r.name)),
  );
  check("exactly one job was created", oneRows.length === 1, JSON.stringify(oneRows).slice(0, 400));
  check(
    "it is Monday at 09:00 in the owner's zone",
    Number(oneRows[0]?.day_of_week) === 1 && Number(oneRows[0]?.at_minute) === 540 && String(oneRows[0]?.time_zone) === ZONE,
    JSON.stringify(oneRows).slice(0, 400),
  );

  // ── the #638 QA failure (message 13565): a cadence-led sentence with NO verb ──
  // The signed-in walk typed exactly this and got tools=null, 0 rows, and "I have
  // configured a recurring task in your dashboard". It must open schedule_job and
  // land one Monday row, never a Friday run.
  const seenBeforeQa = seen.length;
  const qaChat = await api(cookie, "POST", "/api/buzzy/chat", {
    message: "Every Monday at 9am, summarize Friday's sales",
    execute: true,
    timeZone: ZONE,
  });
  const qaReply = String(qaChat.json?.reply ?? qaChat.json?.text ?? "");
  check("the verb-less cadence ask answered", qaChat.status === 200 && Boolean(qaChat.json), qaChat.status + " " + qaChat.text.slice(0, 200));
  check(
    "the model was given schedule_job on a verb-less cadence ask",
    seen.slice(seenBeforeQa).some((s) => s.tools.includes("schedule_job")),
    JSON.stringify(seen.slice(seenBeforeQa).map((s) => s.tools)),
  );
  check(
    "the reply names Monday at 09:00 and never Friday",
    /on Monday at 09:00/.test(qaReply) && !/on Friday/.test(qaReply),
    qaReply.slice(0, 500),
  );
  check("nothing claims a schedule it did not create", !/I have configured a recurring task/i.test(qaReply), qaReply.slice(0, 500));
  console.log("REPLY  verb-less cadence ask -> " + qaReply.replace(/\s+/g, " ").slice(0, 300));
  const afterQa = await api(cookie, "GET", "/api/buzzy/scheduled");
  const qaRows = (Array.isArray(afterQa.json?.scheduled) ? afterQa.json.scheduled : []).filter((r) =>
    /^QA641 Sales/.test(String(r.name)),
  );
  check("exactly one job was created for the verb-less ask", qaRows.length === 1, JSON.stringify(qaRows).slice(0, 400));
  check(
    "it is Monday at 09:00 in the owner's zone",
    Number(qaRows[0]?.day_of_week) === 1 && Number(qaRows[0]?.at_minute) === 540 && String(qaRows[0]?.time_zone) === ZONE,
    JSON.stringify(qaRows).slice(0, 400),
  );

  // ── the same sentence with the name in it: the ask that was REFUSED ──────────
  // QA 13565, second half: this one came back "I couldn't schedule that … Tell me
  // the cadence" while the cadence was in the sentence. It must create the job.
  const seenBeforeNamed = seen.length;
  const namedChat = await api(cookie, "POST", "/api/buzzy/chat", {
    message: "Every Monday at 9am, summarize Friday's sales. Call the job QA638 Sales",
    execute: true,
    timeZone: ZONE,
  });
  const namedReply = String(namedChat.json?.reply ?? namedChat.json?.text ?? "");
  check("the named verb-less ask answered", namedChat.status === 200 && Boolean(namedChat.json), namedChat.status + " " + namedChat.text.slice(0, 200));
  check(
    "the model was given schedule_job on it too",
    seen.slice(seenBeforeNamed).some((s) => s.tools.includes("schedule_job")),
    JSON.stringify(seen.slice(seenBeforeNamed).map((s) => s.tools)),
  );
  check(
    "the reply does not ask for a cadence it was given",
    !/tell me the cadence/i.test(namedReply),
    namedReply.slice(0, 500),
  );
  check("the reply names Monday at 09:00", /on Monday at 09:00/.test(namedReply), namedReply.slice(0, 500));
  const afterNamed = await api(cookie, "GET", "/api/buzzy/scheduled");
  const namedRows = (Array.isArray(afterNamed.json?.scheduled) ? afterNamed.json.scheduled : []).filter((r) =>
    /^QA638 Sales/.test(String(r.name)),
  );
  check("the named job was created once", namedRows.length === 1, JSON.stringify(namedRows).slice(0, 400));
  check(
    "as a Monday 09:00 job in the owner's zone",
    Number(namedRows[0]?.day_of_week) === 1 && Number(namedRows[0]?.at_minute) === 540 && String(namedRows[0]?.time_zone) === ZONE,
    JSON.stringify(namedRows).slice(0, 400),
  );
}

await boot();
try {
  await suite();
} finally {
  await stop();
}
console.log(failures === 0 ? `\nschedule-anchor-http: ${passed} passed` : `\nschedule-anchor-http: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
