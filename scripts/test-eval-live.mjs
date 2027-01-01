#!/usr/bin/env node
/**
 * test-eval-live.mjs — the smoke that keeps scripts/eval-live.mjs honest.
 *
 * WHY THIS EXISTS. The eval runner is a file that spends money against the
 * real model, so it can never run in CI — and a runner wired to nothing is how
 * a whole harness looks finished while it is not. CR-60's brief says the smoke
 * joins the stand-in probes, so this is that stand-in: the built server in this
 * worktree against an in-process model, and the runner itself driven over HTTP
 * exactly as the nightly job drives it.
 *
 * WHAT IT PROVES (and what it does not):
 *   - the runner signs in, opens a session, sends turns and reads the route's
 *     response shape (tools, code, timings) — the plumbing the nightly job uses;
 *   - --case / --times / --json / --out / --check-cases all behave;
 *   - the assertions BITE: two planted cases must FAIL (a reply carrying a
 *     "Source:" line, a turn that calls a tool the case forbids) while the
 *     arithmetic case passes on the same run;
 *   - the gate holds the deploy at 33% overall, and the summary line says so;
 *   - the run JSON lands where it was told and carries no password.
 * It does NOT prove a real-model pass rate, cost or round count — no real model
 * runs here, and the route reports no cost/rounds yet (CR-63).
 *
 *   npm run build && node scripts/test-eval-live.mjs
 */
import { spawn } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { judge } from "./eval-live.mjs";
import { createServer } from "node:http";
import { join } from "node:path";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.BZ_EVAL_SMOKE_PORT || 8391);
const STAND_IN_PORT = Number(process.env.BZ_EVAL_SMOKE_STANDIN_PORT || 8392);
const ORIGIN = `http://127.0.0.1:${APP_PORT}`;
const MAIL_LOG = join(ROOT, ".data/outbound-mail.jsonl");
const SERVER_LOG = join(ROOT, ".data/eval-live-server.log");
const OUT = join(ROOT, ".data/eval-live-smoke-run.json");
const PASSWORD = `smoke-${Math.random().toString(36).slice(2, 12)}`;
const EMAIL = `bz-eval-smoke-${Date.now().toString(36)}@test.local`;

if (!existsSync(join(ROOT, ".output/server/index.mjs"))) {
  console.error("no .output/server/index.mjs — run `npm run build` first");
  process.exit(1);
}

let failures = 0;
let checks = 0;
const check = (name, cond, detail = "") => {
  checks++;
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
};

// ── the stand-in model: three shapes, keyed on the turn's own words ──────────
// arithmetic → a calculate call, then the answer; "search the web" → a
// web_search call the planted case forbids; "planted source" → a reply with a
// citation line the planted case forbids. Everything else is a plain reply.
const seenTurns = [];
const model = createServer((req, res) => {
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "stand-in", object: "model" }] }));
    return;
  }
  if (req.method !== "POST" || !(req.url || "").includes("chat/completions")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
    return;
  }
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let body = {};
    try {
      body = JSON.parse(raw);
    } catch {
      body = {};
    }
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const toolNames = (body.tools || []).map((t) => String(t?.function?.name || ""));
    const lastUser = String([...messages].reverse().find((m) => m?.role === "user")?.content ?? "");
    const toolRounds = messages.filter((m) => m?.role === "tool").length;
    seenTurns.push({ lastUser: lastUser.slice(0, 80), tools: toolNames, toolRounds });

    const out = {
      id: "stand-in",
      object: "chat.completion",
      model: "stand-in",
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    };
    const reply = (content) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ...out,
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
        }),
      );
    };
    const toolCall = (name, args) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          ...out,
          choices: [
            {
              index: 0,
              message: {
                role: "assistant",
                content: "",
                tool_calls: [
                  {
                    id: `call_${name}_${toolRounds}`,
                    type: "function",
                    function: { name, arguments: JSON.stringify(args) },
                  },
                ],
              },
              finish_reason: "tool_calls",
            },
          ],
        }),
      );
    };

    // Route on the person's OWN turn, never on the system prompt: the persona
    // carries "search the web" instructions in most turns, so matching the
    // whole transcript made every case look like a lookup.
    const wantsArithmetic = /568,?406/.test(lastUser);
    const wantsSearch = /search the web/i.test(lastUser);

    if (wantsArithmetic && toolRounds === 0 && toolNames.includes("calculate")) {
      toolCall("calculate", { expression: "568406*2" });
      return;
    }
    if (wantsSearch && toolRounds === 0 && toolNames.includes("web_search")) {
      toolCall("web_search", { query: "venue invoice northfield" });
      return;
    }
    if (/planted source/i.test(lastUser)) {
      reply("Here's the reply.\n\nSource: https://example.test/invoices/2291");
      return;
    }
    if (wantsArithmetic) {
      reply("568,406 times 2 is 1,136,812.");
      return;
    }
    if (wantsSearch) {
      reply("I searched and the invoice page is still up.");
      return;
    }
    reply("Here's the short reply you asked for: thanks, got it.");
  });
});

// ── boot the built server ───────────────────────────────────────────────────
mkdirSync(join(ROOT, ".data"), { recursive: true });
await new Promise((r) => model.listen(STAND_IN_PORT, "127.0.0.1", r));

writeFileSync(MAIL_LOG, "");
for (const f of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
  const src = join(ROOT, "node_modules/@electric-sql/pglite/dist", f);
  const dest = join(ROOT, ".output/server/_libs", f);
  mkdirSync(join(ROOT, ".output/server/_libs"), { recursive: true });
  if (existsSync(src)) copyFileSync(src, dest);
}

const logFd = openSync(SERVER_LOG, "w");
const server = spawn(process.execPath, [join(ROOT, ".output/server/index.mjs")], {
  cwd: ROOT,
  stdio: ["ignore", logFd, logFd],
  env: {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(APP_PORT),
    AGENT_RELAY_DEV_MAIL: "1",
    BETTER_AUTH_URL: ORIGIN,
    BETTER_AUTH_TRUSTED_ORIGINS: ORIGIN,
    BETTER_AUTH_SECRET: "eval-smoke-secret",
    BZ_CONSUMER_HOSTS: "127.0.0.1",
    BZ_DEFAULT_PLAN: "pro",
    BZ_CHAT_BASE_URL: `http://127.0.0.1:${STAND_IN_PORT}/v1`,
    BZ_CHAT_KEY: "stand-in",
    BZ_CHAT_MODEL: "stand-in",
    BZ_EXTRACT_MODEL: "stand-in",
    BZ_MAIL_LOG: MAIL_LOG,
    DATABASE_URL: "",
  },
});

const stop = () => {
  try {
    server.kill("SIGTERM");
  } catch {
    /* already gone */
  }
  try {
    model.close();
  } catch {
    /* already closed */
  }
};
process.on("exit", stop);

const waitFor = async (url, tries = 90) => {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { redirect: "manual" });
      if (r.status < 500) return true;
    } catch {
      /* not up yet */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
};

if (!(await waitFor(`${ORIGIN}/buzzy/talk`))) {
  console.error("server never became healthy — see " + SERVER_LOG);
  console.error(readFileSync(SERVER_LOG, "utf8").slice(-2000));
  process.exit(1);
}

// ── a QA-shaped account: sign up, confirm the address, then hand the runner
//    only the email and password it is allowed to know ───────────────────────
const api = async (path, opts = {}) => {
  const res = await fetch(ORIGIN + path, {
    ...opts,
    headers: { origin: ORIGIN, ...(opts.headers || {}) },
  });
  const body = await res.json().catch(() => null);
  return { status: res.status, body };
};

const up = await api("/api/auth/sign-up/email", {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ email: EMAIL, password: PASSWORD, name: "Eval Smoke" }),
});
check(
  "a throwaway account signs up (PGlite opened)",
  up.status === 200 || up.status === 201,
  `status ${up.status}`,
);

let verifyUrl = null;
for (let i = 0; i < 30 && !verifyUrl; i++) {
  if (existsSync(MAIL_LOG)) {
    for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
      try {
        const mail = JSON.parse(line);
        if (mail.to === EMAIL && mail.actionUrl) {
          verifyUrl = mail.actionUrl;
          break;
        }
      } catch {
        /* partial line */
      }
    }
  }
  if (!verifyUrl) await new Promise((r) => setTimeout(r, 500));
}
check("the confirmation link reached the dev inbox", !!verifyUrl);
if (verifyUrl) {
  const verify = await fetch(verifyUrl, { redirect: "manual" });
  check(
    "the confirmation link confirms the address",
    verify.status === 200 || verify.status === 302,
    `status ${verify.status}`,
  );
}

// ── drive the runner the way the nightly job does ───────────────────────────
// The stand-in model listens IN THIS PROCESS, so the runner must run
// asynchronously: spawnSync would block the event loop and the route's model
// call would fail with ECONNREFUSED (learned the slow way).
const runRunner = (args) =>
  new Promise((resolveRun) => {
    const child = spawn(process.execPath, [join(ROOT, "scripts/eval-live.mjs"), ...args], {
      cwd: ROOT,
      env: {
        ...process.env,
        BZ_EVAL_BASE_URL: ORIGIN,
        BZ_TEST_EMAIL: EMAIL,
        BZ_TEST_PASSWORD: PASSWORD,
      },
    });
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("close", (status) => resolveRun({ status, stdout: out, stderr: err }));
  });

if (existsSync(OUT)) rmSync(OUT);

const SMOKE_CASES = "scripts/fixtures/eval-live/cases";
const full = await runRunner([
  "--cases",
  SMOKE_CASES,
  "--times",
  "2",
  "--json",
  "--out",
  ".data/eval-live-smoke-run.json",
]);
let doc = null;
try {
  doc = JSON.parse(full.stdout);
} catch {
  /* reported below with the raw output */
}
check("the runner printed machine JSON on --json", !!doc, `stdout: ${full.stdout.slice(0, 300)}`);
check(
  "the runner exits 2 when the gate holds the deploy",
  full.status === 2,
  `exit ${full.status}`,
);
check(
  "the smoke run's stdout carries no password",
  !full.stdout.includes(PASSWORD) && !full.stderr.includes(PASSWORD),
);

if (doc) {
  check("every selected case ran twice", doc.overall.runs === 6, `runs ${doc.overall.runs}`);
  check(
    "overall rate is 33% of 6 runs",
    Math.round(doc.overall.rate * 100) === 33,
    `${doc.overall.passes}/${doc.overall.runs}`,
  );

  const byId = Object.fromEntries(doc.cases.map((c) => [c.id, c]));
  const arith = byId["smoke-arithmetic"];
  const content = byId["smoke-planted-content"];
  const web = byId["smoke-planted-web"];

  check(
    "the arithmetic case passes 2/2",
    arith?.passes === 2 && arith?.runs === 2,
    JSON.stringify(arith?.failures ?? arith),
  );
  check(
    "the calculator really ran for it",
    arith?.toolCounts?.calculate === 2,
    JSON.stringify(arith?.toolCounts ?? {}),
  );
  check(
    "the planted-content case fails 0/2",
    content?.passes === 0 && content?.runs === 2,
    JSON.stringify(content),
  );
  check(
    "…and the failures name both planted assertions",
    ["replyContains:refund", "replyNotContains:thanks"].every((a) =>
      (content?.failures ?? []).some((f) => f.assertion === a),
    ),
    JSON.stringify((content?.failures ?? []).map((f) => f.assertion)),
  );
  check(
    "the planted web-tool case fails 0/2",
    web?.passes === 0 && web?.runs === 2,
    JSON.stringify(web),
  );
  check(
    "…and the failure names the forbidden tool",
    (web?.failures ?? []).some((f) => f.assertion === "toolsNotCalled:web_search"),
    JSON.stringify(web?.failures ?? []),
  );
  check("the gate holds the deploy", doc.gate.holdDeploy === true && doc.gate.ok === false);
  check(
    "…because the overall rate is under the floor",
    (doc.gate.reasons ?? []).some((r) => /under the 90% floor/.test(r)),
    JSON.stringify(doc.gate.reasons ?? []),
  );
  check(
    "the Agent Bus line says hold deploy",
    typeof doc.summary === "string" &&
      doc.summary.startsWith("[bz-eval]") &&
      doc.summary.includes("hold deploy"),
    doc.summary,
  );
  check(
    "the run says which metrics the route does not report",
    Array.isArray(doc.metricsUnavailable) && doc.metricsUnavailable.length >= 1,
    JSON.stringify(doc.metricsUnavailable),
  );
  check(
    "tool counts and latency are recorded per case",
    typeof arith?.latencyMs?.median === "number" && arith.latencyMs.median >= 0,
  );
}

check("the run JSON landed at --out", existsSync(OUT));
if (existsSync(OUT)) {
  const written = readFileSync(OUT, "utf8");
  check("the written run carries no password", !written.includes(PASSWORD));
  check("the written run is the one that was printed", !doc || written.includes(doc.startedAt));
}

// --case filters to one case; --times 1 runs it once.
const single = await runRunner([
  "--cases",
  SMOKE_CASES,
  "--case",
  "smoke-arithmetic",
  "--times",
  "1",
  "--json",
  "--out",
  ".data/eval-live-smoke-single.json",
]);
let singleDoc = null;
try {
  singleDoc = JSON.parse(single.stdout);
} catch {
  /* reported below */
}
check(
  "--case --times select exactly one case and one run",
  !!singleDoc &&
    singleDoc.cases.length === 1 &&
    singleDoc.cases[0].id === "smoke-arithmetic" &&
    singleDoc.overall.runs === 1,
  `cases ${singleDoc?.cases?.length}, runs ${singleDoc?.overall?.runs}`,
);
check(
  "a single passing case signs off (exit 0)",
  single.status === 0 && singleDoc?.gate?.ok === true,
  `exit ${single.status}`,
);

// --check-cases validates the 17 seed cases without a model or a login.
const checked = await new Promise((resolveRun) => {
  const child = spawn(process.execPath, [join(ROOT, "scripts/eval-live.mjs"), "--check-cases"], {
    cwd: ROOT,
    env: { ...process.env, BZ_EVAL_BASE_URL: ORIGIN },
  });
  let out = "";
  let err = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (err += c));
  child.on("close", (status) => resolveRun({ status, stdout: out, stderr: err }));
});
check(
  "--check-cases accepts the seed set",
  checked.status === 0 && /ok — 17 case files are valid/.test(checked.stdout),
  checked.stdout.trim() || checked.stderr.slice(0, 200),
);

// A case with an assertion nobody implements must be rejected, not silently
// passed — that is how a case set rots into decoration.
const badDir = join(ROOT, ".data/eval-live-bad-cases");
mkdirSync(badDir, { recursive: true });
writeFileSync(
  join(badDir, "bad-case.json"),
  JSON.stringify({
    id: "bad-case",
    title: "unknown assertion",
    turns: ["hi"],
    assertions: { looksRight: true },
  }),
);
const bad = await new Promise((resolveRun) => {
  const child = spawn(
    process.execPath,
    [join(ROOT, "scripts/eval-live.mjs"), "--cases", ".data/eval-live-bad-cases", "--check-cases"],
    {
      cwd: ROOT,
    },
  );
  let out = "";
  let err = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (err += c));
  child.on("close", (status) => resolveRun({ status, stdout: out, stderr: err }));
});
check(
  "a case with an unknown assertion is refused",
  bad.status === 1 && /unknown assertion/.test(bad.stderr),
  `exit ${bad.status}: ${bad.stderr.slice(0, 160)}`,
);

// finalReplyContains — the FINAL-turn-only pin — must validate like the other
// string-array keys: accepted as an array of non-empty strings, refused as
// anything else. Proved offline through --check-cases (no model, no login).
const checkCasesDir = async (dir) => {
  const child = spawn(
    process.execPath,
    [join(ROOT, "scripts/eval-live.mjs"), "--cases", dir, "--check-cases"],
    { cwd: ROOT },
  );
  let out = "";
  let err = "";
  child.stdout.on("data", (c) => (out += c));
  child.stderr.on("data", (c) => (err += c));
  return new Promise((resolveRun) =>
    child.on("close", (status) => resolveRun({ status, stdout: out, stderr: err })),
  );
};
const goodFinalDir = join(ROOT, ".data/eval-live-final-good");
mkdirSync(goodFinalDir, { recursive: true });
writeFileSync(
  join(goodFinalDir, "final-good.json"),
  JSON.stringify({
    id: "final-good",
    title: "valid finalReplyContains",
    turns: ["hi"],
    assertions: { finalReplyContains: ["200"] },
  }),
);
const goodFinal = await checkCasesDir(".data/eval-live-final-good");
check(
  "validateCase accepts finalReplyContains as an array of non-empty strings",
  goodFinal.status === 0 && /ok — 1 case files are valid/.test(goodFinal.stdout),
  `exit ${goodFinal.status}: ${(goodFinal.stdout || goodFinal.stderr).slice(0, 160)}`,
);
for (const [dirName, assertions, label] of [
  [".data/eval-live-final-bad-string", { finalReplyContains: "200" }, "a bare string"],
  [".data/eval-live-final-bad-empty", { finalReplyContains: [""] }, "an empty-string entry"],
]) {
  const dir = join(ROOT, dirName);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "bad-final.json"),
    JSON.stringify({ id: "bad-final", title: label, turns: ["hi"], assertions }),
  );
  const res = await checkCasesDir(dirName);
  check(
    `validateCase refuses finalReplyContains with ${label}`,
    res.status === 1 && /must be an array of non-empty strings/.test(res.stderr),
    `exit ${res.status}: ${res.stderr.slice(0, 160)}`,
  );
}

check(
  "the stand-in model saw the eval turns (the runner really drove the route)",
  seenTurns.some((t) => /568,?406/.test(t.lastUser)),
);

// ── the assertions that the route's own guards keep out of reach ────────────
// The reply pipeline strips a "Source:" line and bracket blanks before the
// runner ever sees them (which is why those checks must still exist: on a
// regression they are the ones that fire). Their bite is proved directly on
// judge(), with the exact turn shape the runner hands it.
const turn = (reply, extra = {}) => ({
  reply,
  code: null,
  status: 200,
  tools: [],
  artifacts: [],
  timings: null,
  ...extra,
});
const bites = (assertions, turns, name) =>
  judge(assertions, turns).some((f) => f.assertion === name);
const verdict = (assertions, turns) => judge(assertions, turns);

check(
  "noSourceLine bites on a reply that carries a citation line",
  bites(
    { noSourceLine: true },
    [turn("Here you go.\n\nSource: https://example.test/a")],
    "noSourceLine",
  ),
);
check(
  "noBracketBlanks bites on a printed-deliverable blank",
  bites(
    { noBracketBlanks: true },
    [turn("Dear [Client name], your total is due.")],
    "noBracketBlanks",
  ),
);
check(
  "…and a markdown link is not a blank",
  verdict({ noBracketBlanks: true }, [
    turn("See the [invoice](https://example.test/a) for detail."),
  ]).length === 0,
);
check(
  "replyOrder bites when the two names come back reversed",
  bites(
    { replyOrder: ["Madrid", "Berlin"] },
    [turn("Berlin first, then Madrid.")],
    "replyOrder:Berlin",
  ),
);
check(
  "…and passes when the reply names them in the asserted order",
  verdict({ replyOrder: ["Madrid", "Berlin"] }, [
    turn("Madrid first, then Berlin."),
  ]).length === 0,
);
check(
  "noToolLimit bites on a turn that died on the tool cap",
  bites({ noToolLimit: true }, [turn("", { code: "tool_limit" })], "noToolLimit"),
);
check(
  "calculatorFigures bites when the reply states a figure the arithmetic does not give",
  bites(
    { calculatorFigures: [{ expression: "720*60", style: "usd" }] },
    [turn("Leasing is $43,000 over five years.")],
    "calculatorFigures:720*60",
  ),
);
check(
  "…and passes when it states exactly the computed figure",
  verdict({ calculatorFigures: [{ expression: "720*60", style: "usd" }] }, [
    turn("Leasing is $43,200 over five years."),
  ]).length === 0,
);
check(
  "weekdayDatesMatch bites on a weekday that contradicts its date (Dec 24 2026 is a Thursday)",
  bites(
    { weekdayDatesMatch: true },
    [turn("See you Tuesday, December 24, 2026.")],
    "weekdayDatesMatch",
  ),
);
check(
  "…and passes on a weekday that matches",
  verdict({ weekdayDatesMatch: true }, [turn("See you Thursday, December 24, 2026.")]).length === 0,
);
check(
  "finalReplyContains passes when the FINAL reply carries the string",
  verdict({ finalReplyContains: ["200"] }, [
    turn("Our policy authority is a full refund up to $200."),
    turn("The corrected position: full refund up to $200, addressed to Jordan Wells."),
  ]).length === 0,
);
check(
  "finalReplyContains bites when only an EARLIER turn carried the string",
  bites(
    { finalReplyContains: ["200"] },
    [
      turn("Our policy authority is a full refund up to $200."),
      turn("Updated — the position now names Jordan Wells."),
    ],
    "finalReplyContains:200",
  ),
);
check(
  "…the same turns still satisfy replyContains (the two keys are distinct)",
  verdict({ replyContains: ["200"] }, [
    turn("Our policy authority is a full refund up to $200."),
    turn("Updated — the position now names Jordan Wells."),
  ]).length === 0,
);
check(
  "…and the failure names the string and quotes the final reply",
  (() => {
    const f = verdict({ finalReplyContains: ["200"] }, [
      turn("Our policy authority is a full refund up to $200."),
      turn("Updated — the position now names Jordan Wells."),
    ])[0];
    return (
      f?.assertion === "finalReplyContains:200" &&
      /final reply/i.test(f?.detail ?? "") &&
      (f?.detail ?? "").includes("Jordan Wells")
    );
  })(),
);

console.log(failures ? `\n${failures} of ${checks} checks failed` : `\nok — ${checks} checks`);
process.exit(failures ? 1 : 0);
