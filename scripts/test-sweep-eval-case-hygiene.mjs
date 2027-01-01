#!/usr/bin/env node
/**
 * test-sweep-eval-case-hygiene.mjs — OFFLINE case-file hygiene sweep for the CR-60
 * (#738) eval set.
 *
 *   node scripts/test-sweep-eval-case-hygiene.mjs
 *
 * It auto-discovers EVERY evals/cases/*.json (no hardcoded case list), asserts each
 * parses, and validates the case contract that scripts/eval-live.mjs enforces at
 * load time — made slightly stricter here so a bad case is caught offline before it
 * ever costs a paid live run:
 *
 *   - required fields present: id, title, lane, turns, assertions
 *   - id: non-empty, kebab-case, UNIQUE across the set, and equal to the filename
 *     stem (eval-live.mjs rejects an id that does not match its file name, and all
 *     committed cases satisfy id === stem, so the sweep holds that line)
 *   - lane: present and in ALLOWED_LANES (the runner drives text turns only)
 *   - turns: non-empty array of non-empty strings
 *   - assertions: non-empty object (not an array), keys drawn ONLY from
 *     ALLOWED_ASSERTIONS (mirrors eval-live.mjs ASSERTION_KEYS — an unknown key is
 *     a case-authoring bug, not a silent pass), with the loader's value types AND
 *     booleans for the four flag keys (the loader leaves those to the judge's
 *     truthiness; this sweep type-checks them so a stringly-typed flag fails here)
 *   - no secrets: no "sk-" style API key and no "password" literal anywhere in a
 *     case file (eval cases are prompts and assertions, never credentials)
 *
 * This is a pure file sweep: it reads JSON only. It never imports eval-live.mjs
 * (importing that module runs the runner), never touches the network, never spends,
 * and never writes. Green on the whole committed set is the pass condition.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CASE_DIR = join(ROOT, "evals", "cases");

// ── The assertion allow-list ────────────────────────────────────────────────
// Mirrors scripts/eval-live.mjs ASSERTION_KEYS (lines 110-124). An unknown key is
// rejected by the loader at line 221 ("unknown assertion"), so a typo here is a
// case-authoring bug. Value types mirror the loader's own validation and the
// judge's usage; the boolean flags are type-checked here (stricter than the
// loader, which leaves them to the judge's truthiness at the cited judge lines).
const ALLOWED_ASSERTIONS = new Set([
  "toolsCalled", // string[]  — loader 224-238; judge 653-660
  "toolsNotCalled", // string[]  — loader 224-238; judge 661-666
  "replyContains", // string[]  — loader 224-238; judge 673-680
  "finalReplyContains", // string[] — FINAL turn only; loader 224-238; judge 686-693
  "replyNotContains", // string[] — loader 224-238; judge 694-701
  "replyOrder", // string[]  — loader 224-238; judge 717-734
  "maxToolCalls", // int >= 0  — loader 240-245; judge 667-672
  "noSourceLine", // boolean   — judge 702-708
  "noBracketBlanks", // boolean   — judge 709-716
  "noToolLimit", // boolean   — judge 644-652
  "weekdayDatesMatch", // boolean   — judge 735-742
  "calculatorFigures", // {expression:string, style?}[] — loader 247-259; judge 743-760
  "artifactsInclude", // string[]  — loader 224-238; judge 761-768
]);

// Keys that must be arrays of non-empty strings when present (loader 224-238).
const STRING_ARRAY_KEYS = [
  "toolsCalled",
  "toolsNotCalled",
  "replyContains",
  "finalReplyContains",
  "replyNotContains",
  "replyOrder",
  "artifactsInclude",
];

// Keys that must be booleans when present (judge truthiness; sweep is stricter).
const BOOLEAN_KEYS = ["noSourceLine", "noBracketBlanks", "noToolLimit", "weekdayDatesMatch"];

const FIGURE_STYLES = ["usd", "plain", "percent"]; // loader 251

// ── The lane allow-list ─────────────────────────────────────────────────────
// eval-live.mjs drives TEXT turns only: runCase builds the POST /api/buzzy/chat
// body from { message, sessionId, attemptId, pictureIds? } — there is no
// voice/surface flag — so a case can only ever run on the text lane. Every
// committed case carries "text" (the voice-themed v04 case does too: its turn is
// a text ask ABOUT voice notes). A non-text lane here would be a case the runner
// silently mis-drives, so the sweep holds the line.
const ALLOWED_LANES = new Set(["text"]);

// id shape — mirrors eval-live.mjs line 206.
const ID_RE = /^[a-z0-9][a-z0-9-]{1,60}$/;

// Secret scan: eval cases are prompts and assertions, never credentials.
const SECRET_PATTERNS = [
  [/sk-[A-Za-z0-9_-]{6,}/, "sk- style API key"],
  [/password/i, "password literal"],
];

let failures = 0;
const fail = (file, msg) => {
  failures++;
  console.log(`  FAIL ${file}: ${msg}`);
};
const ok = (file, msg) => console.log(`  ok   ${file}: ${msg}`);

function checkCase(file, stem, raw, seenIds) {
  // 1. shape
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    fail(file, "case is not a JSON object");
    return;
  }

  // 2. secrets (scan the parsed structure's string content via the raw text below)
  //    handled by the caller on the raw file text.

  // 3. id
  const id = raw.id;
  if (typeof id !== "string" || !id) {
    fail(file, "id is required and must be a non-empty string");
  } else {
    if (!ID_RE.test(id)) fail(file, `id "${id}" is not kebab-case (^[a-z0-9][a-z0-9-]{1,60}$)`);
    if (id !== stem) fail(file, `id "${id}" does not match file name stem "${stem}"`);
    if (seenIds.has(id)) fail(file, `id "${id}" duplicates ${seenIds.get(id)}`);
    else seenIds.set(id, file);
  }

  // 4. title
  if (typeof raw.title !== "string" || !raw.title.trim()) {
    fail(file, "title is required and must be a non-empty string");
  }

  // 5. lane
  if (raw.lane === undefined) {
    fail(file, "lane is required");
  } else if (!ALLOWED_LANES.has(raw.lane)) {
    fail(file, `lane "${raw.lane}" is not in ALLOWED_LANES (${[...ALLOWED_LANES].join(", ")})`);
  }

  // 6. turns — non-empty array of non-empty strings (loader 209-215)
  const turns = raw.turns;
  if (!Array.isArray(turns) || turns.length === 0) {
    fail(file, "turns must be a non-empty array");
  } else if (turns.some((t) => typeof t !== "string" || !t.trim())) {
    fail(file, "turns must each be a non-empty string");
  }

  // 7. assertions — non-empty object (loader 216-217, 257-258)
  const a = raw.assertions;
  if (!a || typeof a !== "object" || Array.isArray(a)) {
    fail(file, "assertions must be a non-empty object");
    return;
  }
  const keys = Object.keys(a);
  if (keys.length === 0) {
    fail(file, "assertions is empty — a case that checks nothing is not a case");
  }
  for (const k of keys) {
    if (!ALLOWED_ASSERTIONS.has(k)) fail(file, `unknown assertion "${k}" (not in ALLOWED_ASSERTIONS)`);
  }

  // 7a. string-array keys (loader 223-237)
  for (const k of STRING_ARRAY_KEYS) {
    if (a[k] === undefined) continue;
    if (!Array.isArray(a[k]) || a[k].some((v) => typeof v !== "string" || !v)) {
      fail(file, `assertions.${k} must be an array of non-empty strings`);
    }
  }

  // 7b. maxToolCalls — non-negative integer (loader 238-243)
  if (a.maxToolCalls !== undefined && !(Number.isInteger(a.maxToolCalls) && a.maxToolCalls >= 0)) {
    fail(file, "assertions.maxToolCalls must be a non-negative integer");
  }

  // 7c. calculatorFigures — non-empty array of {expression, style?} (loader 244-256)
  if (a.calculatorFigures !== undefined) {
    if (!Array.isArray(a.calculatorFigures) || a.calculatorFigures.length === 0) {
      fail(file, "assertions.calculatorFigures must be a non-empty array");
    } else {
      for (const [i, f] of a.calculatorFigures.entries()) {
        if (typeof f?.expression !== "string" || !f.expression.trim()) {
          fail(file, `calculatorFigures[${i}].expression is required`);
        }
        if (f?.style !== undefined && !FIGURE_STYLES.includes(f.style)) {
          fail(file, `calculatorFigures[${i}].style must be ${FIGURE_STYLES.join(" | ")}`);
        }
      }
    }
  }

  // 7d. boolean flags (judge truthiness; sweep type-checks)
  for (const k of BOOLEAN_KEYS) {
    if (a[k] !== undefined && typeof a[k] !== "boolean") {
      fail(file, `assertions.${k} must be a boolean`);
    }
  }
}

function scanSecrets(file, text) {
  for (const [re, label] of SECRET_PATTERNS) {
    const m = text.match(re);
    if (m) fail(file, `contains a ${label} ("${m[0].slice(0, 24)}…")`);
  }
}

// ── discover + check ────────────────────────────────────────────────────────
let files;
try {
  files = readdirSync(CASE_DIR)
    .filter((f) => f.endsWith(".json"))
    .sort();
} catch (err) {
  console.error(`test-sweep-eval-case-hygiene: cannot read ${CASE_DIR} — ${err.message}`);
  process.exit(1);
}

if (files.length === 0) {
  console.error("test-sweep-eval-case-hygiene: no case files found — refusing to pass on an empty set");
  process.exit(1);
}

console.log(`\ntest-sweep-eval-case-hygiene — ${files.length} case file(s) in evals/cases/\n`);
const seenIds = new Map();
for (const file of files) {
  const stem = file.replace(/\.json$/, "");
  const path = join(CASE_DIR, file);
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (err) {
    fail(file, `cannot read — ${err.message}`);
    continue;
  }
  scanSecrets(file, text);
  let raw;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    fail(file, `not JSON — ${err.message}`);
    continue;
  }
  const before = failures;
  checkCase(file, stem, raw, seenIds);
  if (failures === before) ok(file, "hygiene clean");
}

console.log(
  failures
    ? `\n${failures} failure(s) across ${files.length} case file(s)\n`
    : `\nall ${files.length} case file(s) pass hygiene\n`
);
process.exit(failures ? 1 : 0);