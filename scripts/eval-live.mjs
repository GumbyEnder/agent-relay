#!/usr/bin/env node
/**
 * eval-live.mjs — CR-60 (#738): the nightly real-model eval set that gates deploys.
 *
 * The probes in scripts/probe-*.mjs boot the built server against a stand-in
 * model that does exactly what we expect, so they prove the guard code, not the
 * model people actually get. PR #732 passed probe-h10 and then failed live 4 of
 * 4 runs with tool_limit; #728 passed its probe and read_web_page still ran 2
 * of 4 live; #731 passed and invented "January 5th, 2027" 1 of 3. Each was
 * caught by hand, after deploy.
 *
 * This runner drives the ROUTED model through the REAL /api/buzzy/chat route as
 * the QA user, N times per case, and judges every run on machine-checkable
 * assertions only. It is not a probe: there is no stand-in here, and nothing it
 * prints is a claim about the model unless the model ran.
 *
 *   BZ_EVAL_BASE_URL=https://… BZ_TEST_EMAIL=… BZ_TEST_PASSWORD=… \
 *     node scripts/eval-live.mjs --times 5
 *
 * Flags
 *   --case <ids>       Only these cases (comma-separated ids; also a path-safe subset)
 *   --times <n>        Runs per case (default 5 — the accepted N for CR-60)
 *   --json             Print only the machine JSON (the history file is always written)
 *   --out <path>       Where the run JSON lands (default evals/history/<ISO>.json)
 *   --cases <dir>      Case directory (default evals/cases)
 *   --set <path>       Eval-set document (e.g. evals/nightly.json): its cases replace
 *                      the directory, and its times/minOverall/drop become the
 *                      defaults for flags that were not given on the command line
 *   --base <url>       App origin (default BZ_EVAL_BASE_URL)
 *   --check-cases      Validate every case file and exit — no model, no spend
 *   --min-overall <r>  Overall pass-rate floor (default 0.90)
 *   --drop <points>    Per-case drop that withholds sign-off (default 0.20)
 *   --cap <usd>        Spend cap for this run: nightly $3, pre-deploy $1
 *   --max-minutes <m>  Wall-clock cap for this run (default 25)
 *   --list             Print the case ids and titles, then exit
 *   --dry-run          Exercise the FULL pipeline — case loading, selection, runs,
 *                      judging, gate, history write — against an in-process mock
 *                      transport. No network, no model, no spend, no credentials.
 *                      The mock replies are built from each case's own assertions,
 *                      so a clean dry-run passes; it proves the plumbing, never a
 *                      real-model pass rate. Dry-run documents are marked
 *                      dryRun:true and never land in evals/history (default
 *                      .data/eval-dry-run/), so they can never poison the baseline.
 *   --dry-run-fail <id>  In --dry-run, make one case fail (the mock replies with an
 *                      empty turn) so the gate-hold path is provable in CI.
 *
 * Credentials come from the environment ONLY: either a dedicated QA session
 * token in BZ_EVAL_TOKEN (preferred for the nightly — no password handling at
 * all), or BZ_TEST_EMAIL + BZ_TEST_PASSWORD for the sign-in flow. BZ_TEST_PASSWORD
 * is never printed, never written and never logged: every string this script emits
 * goes through redact(), and the run asserts that its own output holds no copy of
 * the password or the token before it is written.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const ROOT = process.cwd();
const CASE_DIR = resolve(ROOT, "evals/cases");
const HISTORY_DIR = resolve(ROOT, "evals/history");
const VERSION = 1;

// ── args ────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  if (i === -1) return fallback;
  const next = argv[i + 1];
  return next && !next.startsWith("--") ? next : true;
};
const flagString = (name, fallback = "") => {
  const v = flag(name, fallback);
  return v === true ? "" : String(v);
};
const wants = (name) => argv.includes(`--${name}`);

const opt = {
  cases: flagString("case"),
  times: Math.max(1, Number(flag("times", 5)) || 5),
  json: wants("json"),
  out: flagString("out") || null,
  casesDir: resolve(ROOT, flagString("cases", CASE_DIR) || CASE_DIR),
  set: flagString("set") || null,
  base: flagString("base", process.env.BZ_EVAL_BASE_URL || process.env.BZ_BASE_URL || ""),
  checkCases: wants("check-cases"),
  list: wants("list"),
  minOverall: Number(flag("min-overall", 0.9)),
  drop: Number(flag("drop", 0.2)),
  cap: Number(flag("cap", process.env.BZ_EVAL_CAP || 3)),
  maxMinutes: Number(flag("max-minutes", 25)),
  dryRun: wants("dry-run"),
  dryRunFail: flagString("dry-run-fail") || null,
};

// ── redaction: the password and the eval token never leave the environment ──
const SECRETS = [
  process.env.BZ_TEST_PASSWORD,
  process.env.BZ_EVAL_PASSWORD,
  process.env.BZ_EVAL_TOKEN,
].filter((s) => typeof s === "string" && s.length >= 4);
const redact = (value) => {
  let s = typeof value === "string" ? value : String(value ?? "");
  for (const secret of SECRETS) s = s.split(secret).join("[[redacted]]");
  return s;
};
const log = (...parts) => console.log(parts.map(redact).join(" "));

// ── cases ───────────────────────────────────────────────────────────────────
/** Assertion keys a case may carry. An unknown key is a case-authoring bug, not a silent pass. */
const ASSERTION_KEYS = new Set([
  "toolsCalled",
  "toolsNotCalled",
  "replyContains",
  "finalReplyContains",
  "replyNotContains",
  "replyOrder",
  "maxToolCalls",
  "noSourceLine",
  "noBracketBlanks",
  "noToolLimit",
  "weekdayDatesMatch",
  "calculatorFigures",
  "artifactsInclude",
]);

const loadCases = (dir) => {
  if (!existsSync(dir)) throw new Error(`no case directory at ${dir}`);
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort();
  const cases = [];
  const problems = [];
  for (const file of files) {
    const path = join(dir, file);
    let raw;
    try {
      raw = JSON.parse(readFileSync(path, "utf8"));
    } catch (err) {
      problems.push(`${file}: not JSON — ${err.message}`);
      continue;
    }
    const caseErrors = validateCase(raw, file);
    if (caseErrors.length) {
      problems.push(...caseErrors.map((e) => `${file}: ${e}`));
      continue;
    }
    cases.push({ ...raw, file });
  }
  return { cases, problems };
};

/**
 * An eval-set document (evals/nightly.json): a named, committed selection of
 * cases with its own run defaults. Each entry names a case file under the repo
 * so the prompt text lives in exactly one place — the set is a manifest with
 * provenance, never a second copy of a prompt that can drift.
 */
const loadSet = (path) => {
  const setPath = resolve(ROOT, path);
  if (!existsSync(setPath)) throw new Error(`no eval set at ${setPath}`);
  let raw;
  try {
    raw = JSON.parse(readFileSync(setPath, "utf8"));
  } catch (err) {
    throw new Error(`${path}: not JSON — ${err.message}`);
  }
  const problems = [];
  if (raw?.kind !== "bz-eval-set") problems.push(`${path}: kind must be "bz-eval-set"`);
  if (!Array.isArray(raw?.cases) || !raw.cases.length)
    problems.push(`${path}: cases must be a non-empty array`);
  const cases = [];
  for (const entry of Array.isArray(raw?.cases) ? raw.cases : []) {
    const from = String(entry?.from ?? "");
    const casePath = resolve(ROOT, from);
    if (!from || !existsSync(casePath)) {
      problems.push(`${path}: case "${entry?.id ?? "?"}" points at missing file "${from}"`);
      continue;
    }
    let caseRaw;
    try {
      caseRaw = JSON.parse(readFileSync(casePath, "utf8"));
    } catch (err) {
      problems.push(`${from}: not JSON — ${err.message}`);
      continue;
    }
    const caseErrors = validateCase(caseRaw, from);
    if (caseErrors.length) {
      problems.push(...caseErrors.map((e) => `${from}: ${e}`));
      continue;
    }
    if (entry.id && caseRaw.id !== entry.id) {
      problems.push(`${path}: entry id "${entry.id}" != case file id "${caseRaw.id}" (${from})`);
      continue;
    }
    cases.push({
      ...caseRaw,
      file: from,
      regression: typeof entry.regression === "string" ? entry.regression : null,
    });
  }
  return { set: raw, setPath, cases, problems };
};

function validateCase(c, file) {
  const errs = [];
  if (!c || typeof c !== "object") return ["not an object"];
  if (typeof c.id !== "string" || !/^[a-z0-9][a-z0-9-]{1,60}$/.test(c.id))
    errs.push("id must be kebab-case");
  if (typeof c.title !== "string" || !c.title.trim()) errs.push("title is required");
  if (
    !Array.isArray(c.turns) ||
    c.turns.length === 0 ||
    c.turns.some((t) => typeof t !== "string" || !t.trim())
  ) {
    errs.push("turns must be a non-empty array of strings");
  }
  const a = c.assertions;
  if (!a || typeof a !== "object" || Array.isArray(a)) {
    errs.push("assertions object is required");
  } else {
    for (const key of Object.keys(a)) {
      if (!ASSERTION_KEYS.has(key)) errs.push(`unknown assertion "${key}"`);
    }
    for (const key of [
      "toolsCalled",
      "toolsNotCalled",
      "replyContains",
      "finalReplyContains",
      "replyNotContains",
      "artifactsInclude",
      "replyOrder",
    ]) {
      if (
        a[key] !== undefined &&
        (!Array.isArray(a[key]) || a[key].some((v) => typeof v !== "string" || !v))
      ) {
        errs.push(`assertions.${key} must be an array of non-empty strings`);
      }
    }
    if (
      a.maxToolCalls !== undefined &&
      !(Number.isInteger(a.maxToolCalls) && a.maxToolCalls >= 0)
    ) {
      errs.push("assertions.maxToolCalls must be a non-negative integer");
    }
    if (a.calculatorFigures !== undefined) {
      if (!Array.isArray(a.calculatorFigures) || a.calculatorFigures.length === 0) {
        errs.push("assertions.calculatorFigures must be a non-empty array");
      } else {
        for (const [i, f] of a.calculatorFigures.entries()) {
          if (typeof f?.expression !== "string" || !f.expression.trim())
            errs.push(`calculatorFigures[${i}].expression is required`);
          if (f?.style !== undefined && !["usd", "plain", "percent"].includes(f.style)) {
            errs.push(`calculatorFigures[${i}].style must be usd | plain | percent`);
          }
        }
      }
    }
    if (!Object.keys(a).length)
      errs.push("assertions is empty — a case that checks nothing is not a case");
  }
  const fileId = String(file)
    .split("/")
    .pop()
    .replace(/\.json$/, "");
  if (c.id && c.id !== fileId) errs.push(`id "${c.id}" does not match file name "${fileId}"`);
  return errs;
}

// ── the arithmetic the figures are checked against ──────────────────────────
// A declared expression is evaluated HERE, in the harness, and the reply must
// state that number. That is what "figures equal calculator results" means when
// the calculator's own results are not in the response body: the case author
// writes the arithmetic the turn is about, never the figure the model should say.
export function evaluateExpression(expression) {
  const src = String(expression)
    .replace(/,/g, "")
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/\s+/g, "");
  let i = 0;
  const number = () => {
    const start = i;
    while (i < src.length && /[0-9.]/.test(src[i])) i++;
    if (start === i) throw new Error(`expected a number at ${i} in "${expression}"`);
    const n = Number(src.slice(start, i));
    if (!Number.isFinite(n)) throw new Error(`bad number in "${expression}"`);
    return n;
  };
  const factor = () => {
    if (src[i] === "(") {
      i++;
      const v = expr();
      if (src[i] !== ")") throw new Error(`unbalanced "(" in "${expression}"`);
      i++;
      return v;
    }
    if (src[i] === "-") {
      i++;
      return -factor();
    }
    return number();
  };
  const term = () => {
    let v = factor();
    while (src[i] === "*" || src[i] === "/") {
      const op = src[i++];
      const r = factor();
      v = op === "*" ? v * r : v / r;
    }
    return v;
  };
  const expr = () => {
    let v = term();
    while (src[i] === "+" || src[i] === "-") {
      const op = src[i++];
      const r = term();
      v = op === "+" ? v + r : v - r;
    }
    return v;
  };
  const value = expr();
  if (i !== src.length) throw new Error(`trailing input at ${i} in "${expression}"`);
  return value;
}

const group = (n) => Math.round(n).toLocaleString("en-US");
export const formatFigure = (value, style = "usd") => {
  const rounded = Math.round(value * 100) / 100;
  const body = Number.isInteger(rounded)
    ? group(rounded)
    : rounded.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  if (style === "usd") return `$${body}`;
  if (style === "percent") return `${body}%`;
  return body;
};

// The server's own bracket-blank pattern (replyGuards.ts BRACKET_BLANK). A
// markdown link `[label](url)` is not a blank and is skipped here; the guard
// strips link text too, so this check is the stricter shape of the same rule.
const BRACKET_BLANK = /\[([A-Za-z][A-Za-z0-9 &'/.:-]{1,50})\](?:['’]s)?/g;
const bracketBlanks = (text) => {
  const out = [];
  const src = String(text || "");
  let fence = false;
  for (const line of src.split("\n")) {
    if (/^\s*```/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    for (const m of line.matchAll(BRACKET_BLANK)) {
      const after = line.slice(m.index + m[0].length);
      if (after.startsWith("(")) continue; // [label](url) is a link
      out.push(m[0]);
    }
  }
  return out;
};

const SOURCE_LINE = /^[ \t>*_-]*source\s*:[ \t]*\S/im;

// ── H-06: a weekday written beside a calendar date must be that date's weekday ─
// The guard in replyGuards.ts drops the weekday when it contradicts its date;
// this is the same rule read from the outside, so an eval case can say it
// without naming one defective sentence (the QA caught "Tuesday, December 24th"
// — a Thursday in 2026).
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = [
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
];
const WEEKDAY_DATE =
  /\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday),?\s+(?:the\s+)?(?:(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?|(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(january|february|march|april|may|june|july|august|september|october|november|december)(?:,?\s+(\d{4}))?)/gi;

function weekdayDateMismatches(text) {
  const bad = [];
  const nowYear = new Date().getFullYear();
  for (const m of String(text || "").matchAll(WEEKDAY_DATE)) {
    const claimed = WEEKDAYS.indexOf(m[1].toLowerCase());
    const monthName = (m[2] || m[6] || "").toLowerCase();
    const day = Number(m[3] || m[5]);
    const statedYear = Number(m[4] || m[7] || NaN);
    const month = MONTHS.indexOf(monthName);
    if (claimed < 0 || month < 0 || !day) continue;
    // A year is usually absent in a reply; the nearest year that holds the date
    // is the one the person meant. Only a stated year is taken literally.
    const years = Number.isFinite(statedYear) ? [statedYear] : [nowYear, nowYear + 1, nowYear - 1];
    const matches = years.some((y) => new Date(Date.UTC(y, month, day)).getUTCDay() === claimed);
    if (!matches) bad.push(m[0]);
  }
  return bad;
}

// ── auth + transport ────────────────────────────────────────────────────────
const origin = opt.base.replace(/\/+$/, "");
const email = process.env.BZ_TEST_EMAIL || process.env.BZ_EVAL_EMAIL || "";
const evalToken = process.env.BZ_EVAL_TOKEN || "";

async function signIn() {
  // A dedicated QA session token (BZ_EVAL_TOKEN) skips the password flow
  // entirely: the nightly's credential is one secret, not two.
  if (evalToken) return `agent-relay.session_token=${evalToken}`;
  const res = await fetch(`${origin}/api/auth/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({
      email,
      password: process.env.BZ_TEST_PASSWORD ?? process.env.BZ_EVAL_PASSWORD,
    }),
  });
  if (!res.ok) {
    // The body can echo the address; it never echoes the password. Status only.
    throw new ConfigError(`sign-in failed with HTTP ${res.status} for the configured QA user`);
  }
  const cookies = (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]);
  const token = cookies.find((c) => c.includes("session_token"));
  if (!token) throw new ConfigError("sign-in succeeded but set no session_token cookie");
  return token;
}

// ── dry-run mock transport ──────────────────────────────────────────────────
/**
 * In --dry-run the whole pipeline still runs — case loading, selection,
 * sessions, turns, judging, gate, history write — but `call()` is answered
 * in-process instead of over the network. The mock reply is BUILT FROM the
 * case's own assertions (the strings it must contain, the tools it must see,
 * the figures it must state), so a clean dry-run passes by construction and
 * --dry-run-fail <id> makes exactly one case fail. This proves the plumbing;
 * it is never evidence about a real model.
 */
let dryRunCtx = null; // { testCase, failing } — set per run while --dry-run

function mockReply(a) {
  const parts = [];
  for (const s of a.replyContains ?? []) parts.push(s);
  for (const s of a.finalReplyContains ?? []) parts.push(s);
  for (const s of a.replyOrder ?? []) parts.push(s);
  for (const f of a.calculatorFigures ?? []) {
    try {
      parts.push(formatFigure(evaluateExpression(f.expression), f.style ?? "usd"));
    } catch {
      /* a broken expression is the case's bug, surfaced by the judge */
    }
  }
  if (!parts.length) parts.push("done");
  return `${parts.join(". ")}.`;
}

const mockCall = async (path, { method = "GET", body } = {}) => {
  if (path === "/api/buzzy/sessions" && method === "POST") {
    return {
      status: 200,
      ok: true,
      json: { session: { id: `dry-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}` } },
      text: "{}",
    };
  }
  if (path === "/api/buzzy/chat" && method === "POST") {
    const { testCase, failing } = dryRunCtx ?? { testCase: null, failing: false };
    if (failing || !testCase) {
      return {
        status: 200,
        ok: true,
        json: { reply: "", code: null, tools: [], artifacts: [], timings: { totalMs: 5 }, rounds: 1 },
        text: "{}",
      };
    }
    const a = testCase.assertions ?? {};
    const tools = (a.toolsCalled ?? []).map((name) => ({ name, ms: 5, ok: true, code: null }));
    const artifacts = (a.artifactsInclude ?? []).map((kind) => ({ kind }));
    return {
      status: 200,
      ok: true,
      json: {
        reply: mockReply(a),
        code: null,
        tools,
        artifacts,
        timings: { totalMs: 5 },
        rounds: 1,
      },
      text: "{}",
    };
  }
  return { status: 404, ok: false, json: null, text: `mock transport: unhandled ${method} ${path}` };
};

const call = async (path, { cookie, method = "GET", body } = {}) => {
  if (opt.dryRun) return mockCall(path, { method, body });
  const res = await fetch(`${origin}${path}`, {
    method,
    headers: {
      ...(body ? { "content-type": "application/json" } : {}),
      origin,
      ...(cookie ? { cookie } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* a non-JSON body is a transport-shaped failure, reported by status */
  }
  return { status: res.status, ok: res.ok, json, text };
};

// ── one run of one case ─────────────────────────────────────────────────────
/**
 * A run opens its own session (fresh: true), sends the case's turns in order
 * and collects, per turn: the reply, the tool strip the route reported
 * (`tools: [{name, ms, ok, code}]`), the error code (`tool_limit`), the
 * latency breakdown and whatever cost the route exposed.
 */
async function runCase(testCase, { cookie, index }) {
  const startedAt = Date.now();
  if (opt.dryRun) dryRunCtx = { testCase, failing: opt.dryRunFail === testCase.id };
  const session = await call("/api/buzzy/sessions", {
    cookie,
    method: "POST",
    body: { fresh: true, title: `eval ${testCase.id} #${index}` },
  });
  const sessionId = session.json?.session?.id ?? session.json?.id ?? null;
  if (!sessionId) {
    return {
      ok: false,
      transportError: true,
      failures: [
        { assertion: "session", detail: `POST /api/buzzy/sessions → HTTP ${session.status}` },
      ],
      turns: [],
      tools: [],
      rounds: null,
      costUsd: null,
      latencyMs: Date.now() - startedAt,
    };
  }

  const turns = [];
  for (const [turnIndex, message] of testCase.turns.entries()) {
    const attemptId = `eval-${testCase.id}-${index}-${turnIndex}-${Date.now().toString(36)}`;
    const t0 = Date.now();
    let res;
    try {
      res = await call("/api/buzzy/chat", {
        cookie,
        method: "POST",
        body: {
          message,
          sessionId,
          attemptId,
          ...(turnIndex === 0 &&
          Array.isArray(testCase.attachments?.pictureIds) &&
          testCase.attachments.pictureIds.length
            ? { pictureIds: testCase.attachments.pictureIds }
            : {}),
        },
      });
    } catch (err) {
      turns.push({
        message,
        reply: "",
        code: "transport",
        status: 0,
        tools: [],
        artifacts: [],
        timings: null,
        rounds: null,
        costUsd: null,
        wallMs: Date.now() - t0,
        error: redact(err?.message ?? "fetch failed"),
      });
      continue;
    }
    const body = res.json ?? {};
    turns.push({
      message,
      reply: typeof body.reply === "string" ? body.reply : "",
      code: typeof body.code === "string" ? body.code : null,
      error: typeof body.error === "string" ? redact(body.error) : null,
      status: res.status,
      tools: Array.isArray(body.tools)
        ? body.tools.map((t) => ({
            name: String(t?.name ?? ""),
            ms: Number(t?.ms ?? 0),
            ok: t?.ok !== false,
            code: t?.code ?? null,
          }))
        : [],
      artifacts: Array.isArray(body.artifacts)
        ? body.artifacts.map((a) => String(a?.kind ?? ""))
        : [],
      timings: body.timings ?? null,
      rounds: Number.isFinite(body.rounds) ? body.rounds : null,
      costUsd: Number.isFinite(body.costUsd)
        ? body.costUsd
        : Number.isFinite(body.usage?.costUsd)
          ? body.usage.costUsd
          : null,
      wallMs: Date.now() - t0,
    });
  }

  const tools = turns.flatMap((t) => t.tools);
  const transportError = turns.some((t) => t.code === "transport" || (t.status >= 500 && !t.reply));
  const failures = judge(testCase.assertions, turns);

  return {
    ok: failures.length === 0,
    transportError,
    failures,
    turns,
    tools,
    rounds: turns.map((t) => t.rounds).find((r) => r !== null) ?? null,
    costUsd: turns.some((t) => t.costUsd !== null)
      ? turns.reduce((sum, t) => sum + (t.costUsd ?? 0), 0)
      : null,
    latencyMs: Date.now() - startedAt,
    serverLatencyMs: turns.reduce((sum, t) => sum + (Number(t.timings?.totalMs) || 0), 0) || null,
  };
}

/** Every assertion is checked per run; a run passes only when all of them hold. */
export function judge(a, turns) {
  const failures = [];
  const replies = turns.map((t) => t.reply);
  const allText = replies.join("\n");
  const finalReply = replies.length ? replies[replies.length - 1] : "";
  const toolNames = turns.flatMap((t) => t.tools.map((x) => x.name));
  const artifacts = turns.flatMap((t) => t.artifacts);

  if (a.noToolLimit) {
    const limited = turns.filter((t) => t.code === "tool_limit");
    if (limited.length) {
      failures.push({
        assertion: "noToolLimit",
        detail: `the turn died on tool_limit after ${limited[0].tools.length} tool calls`,
      });
    }
  }
  for (const name of a.toolsCalled ?? []) {
    if (!toolNames.includes(name)) {
      failures.push({
        assertion: `toolsCalled:${name}`,
        detail: `tools seen: ${toolNames.join(", ") || "none"}`,
      });
    }
  }
  for (const name of a.toolsNotCalled ?? []) {
    if (toolNames.includes(name)) {
      const n = toolNames.filter((x) => x === name).length;
      failures.push({ assertion: `toolsNotCalled:${name}`, detail: `${name} ran ${n} time(s)` });
    }
  }
  if (Number.isInteger(a.maxToolCalls) && toolNames.length > a.maxToolCalls) {
    failures.push({
      assertion: "maxToolCalls",
      detail: `${toolNames.length} tool calls > ${a.maxToolCalls}`,
    });
  }
  for (const want of a.replyContains ?? []) {
    if (!allText.toLowerCase().includes(want.toLowerCase())) {
      failures.push({
        assertion: `replyContains:${want}`,
        detail: `last reply: ${finalReply.slice(0, 160)}`,
      });
    }
  }
  // finalReplyContains is the FINAL-turn-only half of replyContains: an earlier
  // turn stating the string does not vouch for it. A case that demands the
  // settled position itself carries a figure (a corrected draft still stating
  // the owner's limit) pins it here, so a regression that lets the last reply
  // drop what an earlier turn established fails the run.
  for (const want of a.finalReplyContains ?? []) {
    if (!finalReply.toLowerCase().includes(want.toLowerCase())) {
      failures.push({
        assertion: `finalReplyContains:${want}`,
        detail: `final reply: ${finalReply.slice(0, 160)}`,
      });
    }
  }
  for (const banned of a.replyNotContains ?? []) {
    if (allText.toLowerCase().includes(banned.toLowerCase())) {
      failures.push({
        assertion: `replyNotContains:${banned}`,
        detail: `"${banned}" appeared in the reply`,
      });
    }
  }
  if (a.noSourceLine && SOURCE_LINE.test(allText)) {
    const line = allText.split("\n").find((l) => SOURCE_LINE.test(l)) ?? "";
    failures.push({
      assertion: "noSourceLine",
      detail: `the reply carried a citation line: ${line.trim().slice(0, 120)}`,
    });
  }
  if (a.noBracketBlanks) {
    const blanks = replies.flatMap(bracketBlanks);
    if (blanks.length)
      failures.push({
        assertion: "noBracketBlanks",
        detail: `bracket blanks: ${blanks.slice(0, 4).join(", ")}`,
      });
  }
  if (a.replyOrder && a.replyOrder.length) {
    // "Madrid before Berlin" is an order, not two words: each must appear and
    // the indexes must rise together.
    const hay = allText.toLowerCase();
    let at = -1;
    for (const name of a.replyOrder) {
      const idx = hay.indexOf(name.toLowerCase(), at + 1);
      if (idx === -1) {
        failures.push({
          assertion: `replyOrder:${name}`,
          detail: `"${name}" missing or out of order`,
        });
        at = -1;
        break;
      }
      at = idx;
    }
  }
  if (a.weekdayDatesMatch) {
    const bad = weekdayDateMismatches(allText);
    if (bad.length)
      failures.push({
        assertion: "weekdayDatesMatch",
        detail: `weekday contradicts its date: ${bad.slice(0, 3).join("; ")}`,
      });
  }
  for (const figure of a.calculatorFigures ?? []) {
    let expected;
    try {
      expected = formatFigure(evaluateExpression(figure.expression), figure.style ?? "usd");
    } catch (err) {
      failures.push({
        assertion: `calculatorFigures:${figure.expression}`,
        detail: `case bug — ${err.message}`,
      });
      continue;
    }
    if (!allText.includes(expected)) {
      failures.push({
        assertion: `calculatorFigures:${figure.expression}`,
        detail: `${figure.expression} = ${expected}, which the reply never states`,
      });
    }
  }
  for (const kind of a.artifactsInclude ?? []) {
    if (!artifacts.includes(kind)) {
      failures.push({
        assertion: `artifactsInclude:${kind}`,
        detail: `artifacts seen: ${artifacts.join(", ") || "none"}`,
      });
    }
  }
  return failures;
}

// ── baseline: the last 7 days of history, per case ──────────────────────────
function loadBaseline(historyDir, excludePath) {
  const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
  const perCase = {};
  for (const file of existsSync(historyDir) ? readdirSync(historyDir) : []) {
    if (!file.endsWith(".json")) continue;
    const path = join(historyDir, file);
    if (excludePath && resolve(path) === resolve(excludePath)) continue;
    try {
      if (statSync(path).mtimeMs < cutoff) continue;
      const doc = JSON.parse(readFileSync(path, "utf8"));
      if (doc?.kind !== "bz-eval-run" || !Array.isArray(doc.cases)) continue;
      if (doc.dryRun) continue; // mock runs are never baseline
      for (const c of doc.cases) {
        if (!c?.id || typeof c.rate !== "number") continue;
        (perCase[c.id] ??= []).push({ rate: c.rate, at: doc.startedAt ?? file });
      }
    } catch {
      /* a half-written run is not a baseline */
    }
  }
  const out = {};
  for (const [id, runs] of Object.entries(perCase)) {
    out[id] = {
      rate: runs.reduce((s, r) => s + r.rate, 0) / runs.length,
      runs: runs.length,
      from:
        runs
          .map((r) => r.at)
          .sort()
          .pop() ?? null,
    };
  }
  // The pinned baseline (evals/baseline.json) is the recorded one: it is
  // committed and reviewable, and it is what the gate means by "the 7-day
  // baseline" on a machine that has no history yet. Recent local runs win,
  // because they are what actually happened this week.
  const pinnedPath = join(ROOT, "evals/baseline.json");
  if (existsSync(pinnedPath)) {
    try {
      const pinned = JSON.parse(readFileSync(pinnedPath, "utf8"));
      for (const [id, value] of Object.entries(pinned?.cases ?? {})) {
        if (out[id] || typeof value?.rate !== "number") continue;
        out[id] = {
          rate: value.rate,
          runs: 0,
          from: `evals/baseline.json@${pinned.recordedAt ?? "unrecorded"}`,
        };
      }
    } catch {
      /* a malformed baseline is not a baseline; history still applies */
    }
  }
  return out;
}

// ── the previous run: regression diff vs the run before this one ───────────
/**
 * The newest bz-eval-run document in the history directory that started before
 * `before` (the run about to be written), excluding `excludePath`. Used for the
 * PASS/FAIL regression diff: "what changed since the last run", which is the
 * question a deploy gate actually asks. Returns null when there is no history.
 */
function loadPreviousRun(historyDir, before, excludePath) {
  let best = null;
  for (const file of existsSync(historyDir) ? readdirSync(historyDir) : []) {
    if (!file.endsWith(".json")) continue;
    const path = join(historyDir, file);
    if (excludePath && resolve(path) === resolve(excludePath)) continue;
    try {
      const doc = JSON.parse(readFileSync(path, "utf8"));
      if (doc?.kind !== "bz-eval-run" || !Array.isArray(doc.cases)) continue;
      if (doc.dryRun) continue; // a mock run is never "the previous run"
      if (!best || String(doc.startedAt ?? "") > String(best.doc.startedAt ?? "")) best = { path, doc };
    } catch {
      /* a half-written run is not history */
    }
  }
  if (!best) return null;
  if (before && String(best.doc.startedAt ?? "") >= String(before)) return null;
  return best;
}

/** Per-case and overall deltas of `doc` against `prev`, newest-first. */
export function diffRuns(doc, prev) {
  const prevById = new Map((prev?.cases ?? []).map((c) => [c?.id, c]));
  const cases = (doc?.cases ?? []).map((c) => {
    const p = prevById.get(c.id);
    return {
      id: c.id,
      rate: c.rate ?? null,
      previousRate: p?.rate ?? null,
      delta: p && typeof c.rate === "number" && typeof p.rate === "number" ? c.rate - p.rate : null,
      passes: `${c.passes ?? "?"}/${c.runs ?? "?"}`,
      previousPasses: p ? `${p.passes ?? "?"}/${p.runs ?? "?"}` : null,
      status: !p ? "new" : c.rate >= p.rate ? "up" : c.rate === p.rate ? "same" : "down",
    };
  });
  const overall = {
    rate: doc?.overall?.rate ?? null,
    previousRate: prev?.overall?.rate ?? null,
    delta:
      typeof doc?.overall?.rate === "number" && typeof prev?.overall?.rate === "number"
        ? doc.overall.rate - prev.overall.rate
        : null,
  };
  return { cases, overall };
}

// ── the run ─────────────────────────────────────────────────────────────────
const median = (xs) => {
  const v = xs.filter((n) => Number.isFinite(n)).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2);
};

class ConfigError extends Error {}

async function main() {
  // An eval set (evals/nightly.json) replaces the case directory and carries
  // run defaults for any flag not given on the command line.
  let setDoc = null;
  let cases;
  let problems;
  if (opt.set) {
    const loaded = loadSet(opt.set);
    setDoc = loaded.set;
    cases = loaded.cases;
    problems = loaded.problems;
    const given = (name) => argv.includes(`--${name}`);
    if (!given("times") && Number.isInteger(setDoc?.times) && setDoc.times > 0) opt.times = setDoc.times;
    if (!given("min-overall") && typeof setDoc?.minOverall === "number") opt.minOverall = setDoc.minOverall;
    if (!given("drop") && typeof setDoc?.drop === "number") opt.drop = setDoc.drop;
    if (!given("cap") && typeof setDoc?.capUsd === "number") opt.cap = setDoc.capUsd;
    if (!given("max-minutes") && typeof setDoc?.maxMinutes === "number") opt.maxMinutes = setDoc.maxMinutes;
  } else {
    ({ cases, problems } = loadCases(opt.casesDir));
  }
  if (problems.length) {
    console.error(`case files are broken — nothing ran:\n  ${problems.map(redact).join("\n  ")}`);
    process.exit(1);
  }
  if (!cases.length) {
    console.error(`no cases in ${opt.set ? opt.set : opt.casesDir}`);
    process.exit(1);
  }
  const selected = opt.cases
    ? cases.filter((c) =>
        opt.cases
          .split(",")
          .map((s) => s.trim())
          .includes(c.id),
      )
    : cases;
  if (opt.cases && !selected.length) {
    console.error(`--case matched nothing; known ids: ${cases.map((c) => c.id).join(", ")}`);
    process.exit(1);
  }

  if (opt.list) {
    for (const c of selected) log(`${c.id}\t${c.catalogId ? `[${c.catalogId}] ` : ""}${c.title}`);
    return null;
  }
  if (opt.checkCases) {
    log(
      `ok — ${selected.length} case files are valid (${selected.reduce((n, c) => n + Object.keys(c.assertions).length, 0)} assertions)`,
    );
    return null;
  }

  // Credentials are needed only by a real run — --list and --check-cases are
  // readable in CI and on a laptop with no QA account, and --dry-run never
  // touches the network at all.
  if (!opt.dryRun) {
    if (!origin)
      throw new ConfigError(
        "BZ_EVAL_BASE_URL (or --base) is required — there is no default app to eval",
      );
    if (!evalToken && (!email || !SECRETS.length)) {
      throw new ConfigError(
        "BZ_EVAL_TOKEN, or BZ_TEST_EMAIL and BZ_TEST_PASSWORD, must be in the environment — the QA user signs in (or presents a dedicated session token), the runner never invents a login",
      );
    }
  }

  const startedAt = new Date();
  const baseline = loadBaseline(HISTORY_DIR, opt.out);
  const previous = opt.dryRun ? null : loadPreviousRun(HISTORY_DIR, startedAt.toISOString(), opt.out);
  const cookie = opt.dryRun ? "dry-run" : await signIn();

  const results = [];
  let spent = 0;
  let aborted = null;
  const deadline = Date.now() + opt.maxMinutes * 60_000;

  for (const testCase of selected) {
    const runs = [];
    for (let i = 1; i <= opt.times; i++) {
      if (Date.now() > deadline) {
        aborted = `wall-clock cap reached (${opt.maxMinutes} min) before ${testCase.id} #${i}`;
        break;
      }
      if (spent > opt.cap) {
        aborted = `spend cap reached ($${opt.cap}) before ${testCase.id} #${i}`;
        break;
      }
      let result;
      try {
        result = await runCase(testCase, { cookie, index: i });
      } catch (err) {
        result = {
          ok: false,
          transportError: true,
          failures: [{ assertion: "run", detail: redact(err?.message ?? "run threw") }],
          turns: [],
          tools: [],
          rounds: null,
          costUsd: null,
          latencyMs: 0,
        };
      }
      if (result.costUsd !== null) spent += result.costUsd;
      runs.push(result);
      if (!opt.json) {
        const mark = result.ok ? "PASS" : result.transportError ? "ERR " : "FAIL";
        const why = result.failures.map((f) => f.assertion).join(", ");
        log(
          `  ${mark}  ${testCase.id} #${i}/${opt.times}  ${result.latencyMs}ms${why ? `  — ${why}` : ""}`,
        );
      }
      // A provider failing hard does not deserve four more identical attempts.
      if (
        result.transportError &&
        runs.length >= 2 &&
        runs.slice(-2).every((r) => r.transportError)
      )
        break;
    }
    if (aborted) break;

    const passes = runs.filter((r) => r.ok).length;
    const toolCounts = {};
    for (const r of runs)
      for (const t of r.tools) toolCounts[t.name] = (toolCounts[t.name] ?? 0) + 1;
    results.push({
      id: testCase.id,
      catalogId: testCase.catalogId ?? null,
      title: testCase.title,
      file: testCase.file,
      regression: testCase.regression ?? null,
      runs: runs.length,
      passes,
      rate: runs.length ? passes / runs.length : 0,
      baseline: baseline[testCase.id]?.rate ?? null,
      delta: baseline[testCase.id]
        ? (runs.length ? passes / runs.length : 0) - baseline[testCase.id].rate
        : null,
      toolCounts,
      rounds: runs.map((r) => r.rounds).find((r) => r !== null) ?? null,
      latencyMs: {
        median: median(runs.map((r) => r.serverLatencyMs ?? r.latencyMs)),
        max: Math.max(...runs.map((r) => r.serverLatencyMs ?? r.latencyMs), 0) || null,
      },
      costUsd: runs.some((r) => r.costUsd !== null)
        ? runs.reduce((s, r) => s + (r.costUsd ?? 0), 0)
        : null,
      transportErrors: runs.filter((r) => r.transportError).length,
      failures: runs.flatMap((r, i) => r.failures.map((f) => ({ run: i + 1, ...f }))),
    });
  }

  const finishedAt = new Date();
  const totalRuns = results.reduce((n, c) => n + c.runs, 0);
  const totalPasses = results.reduce((n, c) => n + c.passes, 0);
  const overallRate = totalRuns ? totalPasses / totalRuns : 0;

  const reasons = [];
  if (aborted) reasons.push(`aborted — ${aborted}`);
  if (results.length && overallRate < opt.minOverall) {
    reasons.push(`overall ${pct(overallRate)} is under the ${pct(opt.minOverall)} floor`);
  }
  for (const c of results) {
    if (c.baseline === null || c.baseline === undefined) continue;
    if (c.baseline - c.rate >= opt.drop - 1e-9) {
      reasons.push(
        `${c.id} fell ${Math.round((c.baseline - c.rate) * 100)} points (${pct(c.rate)} vs ${pct(c.baseline)} baseline)`,
      );
    }
  }
  const gate = {
    ok: reasons.length === 0,
    holdDeploy: reasons.length > 0,
    minOverall: opt.minOverall,
    drop: opt.drop,
    reasons,
  };

  const doc = {
    kind: "bz-eval-run",
    version: VERSION,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt - startedAt,
    origin: opt.dryRun ? "dry-run" : origin ? new URL(origin).host : null,
    dryRun: opt.dryRun,
    evalSet: setDoc ? { path: opt.set, name: setDoc.name ?? null } : null,
    times: opt.times,
    cases: results,
    overall: { runs: totalRuns, passes: totalPasses, rate: overallRate },
    costUsd: spent || null,
    capUsd: opt.cap,
    gate,
    metricsUnavailable: metricsUnavailable(results),
    transportErrors: results.reduce((n, c) => n + c.transportErrors, 0),
    aborted,
  };
  // Regression diff vs the previous run: what changed since last night, which
  // is the question the deploy gate asks. Null when there is no history yet.
  if (previous) {
    const diff = diffRuns(doc, previous.doc);
    doc.previousRun = {
      path: previous.path,
      startedAt: previous.doc.startedAt ?? null,
      overall: diff.overall,
      regressions: diff.cases.filter((c) => c.status === "down"),
      cases: diff.cases,
    };
    for (const r of doc.previousRun.regressions) {
      if (r.delta !== null && Math.abs(r.delta) >= opt.drop - 1e-9) {
        reasons.push(
          `${r.id} fell ${Math.round(-r.delta * 100)} points vs the previous run (${pct(r.rate)} vs ${pct(r.previousRate)})`,
        );
      }
    }
    gate.ok = reasons.length === 0;
    gate.holdDeploy = reasons.length > 0;
  } else {
    doc.previousRun = null;
  }
  doc.summary = summaryLine(doc);

  // The rule the whole runner exists to keep: no secret in the output.
  const serialized = JSON.stringify(doc, null, 2);
  for (const secret of SECRETS) {
    if (serialized.includes(secret))
      throw new Error("refusing to write a run that contains the password");
  }

  const outPath = opt.out
    ? resolve(ROOT, String(opt.out))
    : opt.dryRun
      ? join(ROOT, ".data", "eval-dry-run", `${isoFile(startedAt)}.json`)
      : join(HISTORY_DIR, `${isoFile(startedAt)}.json`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, serialized + "\n");
  doc.outPath = outPath;

  if (opt.json) {
    console.log(JSON.stringify({ ...doc, outPath }, null, 2));
  } else {
    log("");
    log("case                    rate    baseline  tools                          p50     result");
    for (const c of results) {
      const tools =
        Object.entries(c.toolCounts)
          .map(([n, k]) => `${n}×${k}`)
          .join(" ") || "—";
      log(
        `${c.id.padEnd(23)} ${pct(c.rate).padEnd(7)} ${(c.baseline === null ? "—" : pct(c.baseline)).padEnd(9)} ${tools.padEnd(30).slice(0, 30)} ${String(c.latencyMs.median ?? "—").padStart(6)}ms ${c.passes}/${c.runs}`,
      );
    }
    log("");
    log(doc.summary);
    log(`history: ${outPath}`);
  }
  return doc;
}

const pct = (r) => `${Math.round(r * 100)}%`;
const isoFile = (d) =>
  d
    .toISOString()
    .replace(/[:]/g, "-")
    .replace(/\.\d+Z$/, "Z");

function metricsUnavailable(results) {
  const missing = [];
  if (results.length && results.every((c) => c.rounds === null))
    missing.push("rounds (the chat route reports no round count yet — CR-63)");
  if (results.length && results.every((c) => c.costUsd === null))
    missing.push("costUsd (the chat route reports no per-turn cost yet — CR-63/T-16)");
  return missing;
}

/** One line for the Agent Bus: what ran, what it cost, and whether sign-off holds. */
function summaryLine(doc) {
  const worst = [...doc.cases].sort((a, b) => a.rate - b.rate)[0];
  const mins = (doc.durationMs / 60_000).toFixed(1);
  const verdict = doc.gate.ok ? "ok to deploy" : "hold deploy";
  const bits = [
    `[bz-eval] ${doc.startedAt} ${verdict} — overall ${pct(doc.overall.rate)} (${doc.overall.passes}/${doc.overall.runs})`,
    `across ${doc.cases.length} cases in ${mins} min`,
  ];
  if (worst)
    bits.push(
      `worst: ${worst.id} ${pct(worst.rate)}${worst.baseline !== null ? ` (baseline ${pct(worst.baseline)})` : ""}`,
    );
  if (doc.costUsd !== null) bits.push(`$${doc.costUsd.toFixed(2)}`);
  if (doc.transportErrors) bits.push(`${doc.transportErrors} transport error(s)`);
  if (doc.dryRun) bits.push("DRY-RUN (mock transport — proves nothing about a real model)");
  if (doc.previousRun?.overall?.delta !== null && doc.previousRun?.overall?.delta !== undefined) {
    const d = doc.previousRun.overall.delta;
    bits.push(`vs previous run ${d >= 0 ? "+" : ""}${Math.round(d * 100)}pp`);
  }
  if (doc.gate.reasons.length) bits.push(doc.gate.reasons[0]);
  return bits.join(" · ");
}

const isEntryPoint = (() => {
  try {
    return import.meta.url === pathToFileURL(process.argv[1] ?? "").href;
  } catch {
    return false;
  }
})();

if (isEntryPoint) {
  main()
    .then((doc) => {
      if (!doc) process.exit(0);
      process.exit(doc.gate.ok ? 0 : 2);
    })
    .catch((err) => {
      console.error(redact(`eval-live: ${err?.message ?? err}`));
      process.exit(1);
    });
}
