#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// test-sweep-eval-gate-boundaries.mjs — Lane 07 (issue #738 CR-60).
//
// Offline boundary tests pinning scripts/eval-gate.mjs: the header contract
// (one JSON {ok, regressions, overall, runs} on stdout) and the fail-closed
// exit-code contract:
//   0 — ok, sign-off holds
//   1 — regression: sign-off WITHHELD (the gate bit)
//   2 — unknown / cannot compute (NEVER 0, never ok:true)
//
// Everything here is a LOCAL spawn of node scripts/eval-gate.mjs against
// synthetic fixtures in a mkdtemp temp dir. No network, no live model runs,
// no credentials, no evals/ writes. Fixtures are removed at the end.
//
// Boundaries pinned (constants read from eval-gate.mjs, never loosened here):
//   --drop default        0.2   — a case fires when base - rate >= drop - 1e-9
//                                (">= threshold", epsilon-safe against float
//                                representation: 0.7 - 0.5 === 0.19999999999999996)
//   --min-overall default 0.9   — the floor fires when rate < minOverall - 1e-9
//                                (strictly BELOW the floor; exactly at the floor
//                                passes — the documented operator is "under")
//   delta rounding        +(rate - base).toFixed(4)
//
//   node scripts/test-sweep-eval-gate-boundaries.mjs
// ─────────────────────────────────────────────────────────────────────────────
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GATE = join(ROOT, "scripts", "eval-gate.mjs");

let checks = 0;
let failures = 0;
const check = (name, cond, detail = "") => {
  checks += 1;
  if (cond) console.log(`  ok  ${name}`);
  else {
    failures += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
};

const FIX = mkdtempSync(join(tmpdir(), "eval-gate-boundaries-"));
const EMPTY_HISTORY = join(FIX, "empty-history");
mkdirSync(EMPTY_HISTORY, { recursive: true });

// The gate never fetches, but pin the env anyway: a boundary test that can
// reach for credentials is not an offline test.
const gateEnv = {
  ...process.env,
  BZ_EVAL_BASE_URL: "",
  BZ_BASE_URL: "",
  BZ_TEST_EMAIL: "",
  BZ_TEST_PASSWORD: "",
  BZ_EVAL_PASSWORD: "",
  BZ_EVAL_TOKEN: "",
};
const gate = (args) =>
  spawnSync(process.execPath, [GATE, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: gateEnv,
    timeout: 30_000,
  });
const fix = (name, content) => {
  const p = join(FIX, name);
  writeFileSync(p, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  return p;
};

// Run-document schema — the exact shape scripts/eval-live.mjs writes and
// eval-gate.mjs reads (kind + startedAt + cases[] + overall + gate).
// Cases carry an embedded numeric `baseline` so the drop checks are pinned
// against the fixture, not against whatever evals/baseline.json contains.
const runDoc = (startedAt, cases, overall, extra = {}) =>
  JSON.stringify({
    kind: "bz-eval-run",
    version: 1,
    startedAt,
    finishedAt: startedAt,
    times: 5,
    cases,
    overall,
    gate: { ok: true, holdDeploy: false, reasons: [] },
    summary: "[bz-eval] lane-07 boundary fixture",
    ...extra,
  });
// A clean case: rate 1, overall 1 → nothing can fire.
const cleanCase = (id) => ({ id, rate: 1, passes: 5, runs: 5, baseline: 1 });
const cleanDoc = (startedAt, extra = {}) =>
  runDoc(startedAt, [cleanCase("t07-clean-case")], { runs: 5, passes: 5, rate: 1 }, extra);

try {
  // ── (a) header contract: clean non-dry run → exit 0, ok true ──────────────
  console.log("eval-gate boundaries — header contract");
  const clean = fix("clean.json", cleanDoc("2026-12-30T00-00-00.000Z"));
  const rClean = gate(["--run", clean, "--history", EMPTY_HISTORY]);
  let vClean = null;
  try {
    vClean = JSON.parse(rClean.stdout);
  } catch (e) { void e; }
  check("a clean non-dry run → exit 0", rClean.status === 0, `exit ${rClean.status}: ${rClean.stderr}`);
  check("the verdict is exactly one JSON object", vClean !== null && typeof vClean === "object");
  check(
    "the verdict carries {ok, regressions, overall, runs}",
    !!vClean && "ok" in vClean && "regressions" in vClean && "overall" in vClean && "runs" in vClean,
  );
  check("ok is true", vClean?.ok === true);
  check("regressions is empty", Array.isArray(vClean?.regressions) && vClean.regressions.length === 0);
  check(
    "overall reports the run's headline",
    vClean?.overall?.rate === 1 && vClean?.overall?.runs === 5 && vClean?.overall?.passes === 5,
  );
  check(
    "runs lists the document with dryRun false",
    Array.isArray(vClean?.runs) &&
      vClean.runs.length === 1 &&
      vClean.runs[0].dryRun === false &&
      vClean.runs[0].startedAt === "2026-12-30T00-00-00.000Z",
  );

  // ── (b) drop threshold: below → exit 0, at/above → exit 1 ─────────────────
  // Default --drop is 0.2. A 15-point drop must NOT fire; a 30-point drop
  // must fire with kind "drop" and the rounded delta.
  console.log("eval-gate boundaries — drop threshold (default 0.2)");
  const mildDrop = fix(
    "mild-drop.json",
    runDoc(
      "2026-12-30T00-00-00.000Z",
      [{ id: "t07-mild", rate: 0.85, passes: 17, runs: 20, baseline: 1 }],
      { runs: 20, passes: 17, rate: 0.85 },
    ),
  );
  // --min-overall 0.8 keeps the 0.9 floor out of this drop-only probe.
  const rMild = gate(["--run", mildDrop, "--min-overall", "0.8", "--history", EMPTY_HISTORY]);
  let vMild = null;
  try {
    vMild = JSON.parse(rMild.stdout);
  } catch (e) { void e; }
  check("a 15-point drop (below 0.2) → exit 0", rMild.status === 0, `exit ${rMild.status}`);
  check("no regressions for a sub-threshold drop", vMild?.ok === true && vMild?.regressions?.length === 0);

  const bigDrop = fix(
    "big-drop.json",
    runDoc(
      "2026-12-30T00-00-00.000Z",
      [{ id: "t07-big-drop", rate: 0.7, passes: 14, runs: 20, baseline: 1 }],
      { runs: 20, passes: 14, rate: 0.7 },
    ),
  );
  const rBig = gate(["--run", bigDrop, "--history", EMPTY_HISTORY]);
  let vBig = null;
  try {
    vBig = JSON.parse(rBig.stdout);
  } catch (e) { void e; }
  const bigReg = vBig?.regressions?.find((r) => r.id === "t07-big-drop");
  check("a 30-point drop (above 0.2) → exit 1", rBig.status === 1, `exit ${rBig.status}`);
  check("ok is false", vBig?.ok === false);
  check("the regression kind is \"drop\"", bigReg?.kind === "drop", JSON.stringify(vBig?.regressions));
  check("the regression carries rate and baseline", bigReg?.rate === 0.7 && bigReg?.baseline === 1);
  check("the delta is rate-baseline rounded to 4 places", bigReg?.delta === -0.3, `delta ${bigReg?.delta}`);

  // ── (c) floor boundary: the documented operator is strict "under" ─────────
  // Default --min-overall is 0.9; the gate fires when rate < minOverall - 1e-9,
  // so a run exactly AT the floor passes and one below it holds.
  console.log("eval-gate boundaries — overall floor (default 0.9)");
  const atFloor = fix(
    "at-floor.json",
    runDoc(
      "2026-12-30T00-00-00.000Z",
      [cleanCase("t07-floor")],
      { runs: 10, passes: 9, rate: 0.9 },
    ),
  );
  const rAtFloor = gate(["--run", atFloor, "--history", EMPTY_HISTORY]);
  let vAtFloor = null;
  try {
    vAtFloor = JSON.parse(rAtFloor.stdout);
  } catch (e) { void e; }
  check("overall exactly at the 0.9 floor → exit 0", rAtFloor.status === 0, `exit ${rAtFloor.status}`);
  check("no floor regression at the boundary", vAtFloor?.ok === true);

  const belowFloor = fix(
    "below-floor.json",
    runDoc(
      "2026-12-30T00-00-00.000Z",
      [cleanCase("t07-floor-below")],
      { runs: 100, passes: 89, rate: 0.89 },
    ),
  );
  const rBelow = gate(["--run", belowFloor, "--history", EMPTY_HISTORY]);
  let vBelow = null;
  try {
    vBelow = JSON.parse(rBelow.stdout);
  } catch (e) { void e; }
  const floorReg = vBelow?.regressions?.find((r) => r.kind === "floor");
  check("overall 0.89 (under the 0.9 floor) → exit 1", rBelow.status === 1, `exit ${rBelow.status}`);
  check("the regression kind is \"floor\"", !!floorReg);
  check(
    "the floor regression names the threshold as baseline",
    floorReg?.baseline === 0.9 && floorReg?.delta === -0.01,
    `baseline ${floorReg?.baseline} delta ${floorReg?.delta}`,
  );

  // ── (d) float representation edge: 0.7 - 0.5 must still fire at 0.2 ──────
  // In IEEE-754, 0.7 - 0.5 === 0.19999999999999996 — a hair UNDER the 0.2
  // threshold. The gate's `- 1e-9` epsilon must keep the documented
  // "at or above --drop" boundary firing; a naive >= comparison would
  // fail-open here. Control: 0.7 - 0.501 (a 19.9-point drop) must NOT fire.
  console.log("eval-gate boundaries — float representation (0.7 vs 0.5 at drop 0.2)");
  check("0.7 - 0.5 is not exactly 0.2 in float (precondition)", 0.7 - 0.5 !== 0.2);
  const floatEdge = fix(
    "float-edge.json",
    runDoc(
      "2026-12-30T00-00-00.000Z",
      [{ id: "t07-float-edge", rate: 0.5, passes: 5, runs: 10, baseline: 0.7 }],
      { runs: 10, passes: 5, rate: 0.5 },
    ),
  );
  const rFloat = gate(["--run", floatEdge, "--history", EMPTY_HISTORY]);
  let vFloat = null;
  try {
    vFloat = JSON.parse(rFloat.stdout);
  } catch (e) { void e; }
  const floatReg = vFloat?.regressions?.find((r) => r.id === "t07-float-edge");
  check(
    "a 0.7→0.5 drop (float 0.19999999999999996) still fires at drop 0.2 → exit 1",
    rFloat.status === 1,
    `exit ${rFloat.status}`,
  );
  check("the float-edge regression kind is \"drop\"", floatReg?.kind === "drop");
  check("the float-edge delta rounds to -0.2", floatReg?.delta === -0.2, `delta ${floatReg?.delta}`);

  const floatControl = fix(
    "float-control.json",
    runDoc(
      "2026-12-30T00-00-00.000Z",
      [{ id: "t07-float-control", rate: 0.501, passes: 501, runs: 1000, baseline: 0.7 }],
      { runs: 1000, passes: 501, rate: 0.501 },
    ),
  );
  const rFloatCtl = gate(["--run", floatControl, "--min-overall", "0.5", "--history", EMPTY_HISTORY]);
  let vFloatCtl = null;
  try {
    vFloatCtl = JSON.parse(rFloatCtl.stdout);
  } catch (e) { void e; }
  check(
    "control: a 0.7→0.501 drop (0.199) stays below the threshold → exit 0",
    rFloatCtl.status === 0,
    `exit ${rFloatCtl.status}: ${(vFloatCtl?.regressions ?? []).map((r) => r.id).join(",")}`,
  );

  // ── (e) exit-2 matrix: unknown is never pass ──────────────────────────────
  // Every row must exit 2 and must NEVER exit 0 or print ok:true.
  console.log("eval-gate boundaries — exit-2 fail-closed matrix");
  const neverPass = (name, r) => {
    let v = null;
    try {
      v = JSON.parse(r.stdout);
    } catch (e) { void e; }
    check(`${name} → exit 2`, r.status === 2, `exit ${r.status}: ${r.stderr.trim()}`);
    check(
      `${name} → never ok:true on stdout`,
      !(v && v.ok === true) && !r.stdout.includes('"ok": true'),
      r.stdout.slice(0, 200),
    );
  };

  const noRun = gate(["--history", EMPTY_HISTORY]);
  neverPass("no --run and an empty history", noRun);

  const dryA = fix(
    "dry-a.json",
    runDoc("2026-12-29T00-00-00.000Z", [cleanCase("t07-dry")], { runs: 5, passes: 5, rate: 1 }, {
      dryRun: true,
      origin: "dry-run",
    }),
  );
  const dryB = fix(
    "dry-b.json",
    runDoc("2026-12-28T00-00-00.000Z", [cleanCase("t07-dry")], { runs: 5, passes: 5, rate: 1 }, {
      dryRun: true,
      origin: "dry-run",
    }),
  );
  neverPass("all --run documents are dry-run", gate(["--run", dryA, "--run", dryB, "--history", EMPTY_HISTORY]));

  neverPass("a missing --run file", gate(["--run", join(FIX, "does-not-exist.json"), "--history", EMPTY_HISTORY]));

  const malformed = fix("malformed.json", "{ this is not JSON at all");
  neverPass("a malformed --run file", gate(["--run", malformed, "--history", EMPTY_HISTORY]));

  const emptyObj = fix("empty-object.json", "{}");
  neverPass("an empty JSON object as --run", gate(["--run", emptyObj, "--history", EMPTY_HISTORY]));

  const baselineMissing = join(FIX, "no-such-baseline.json");
  neverPass(
    "an explicit --baseline that does not exist",
    gate(["--run", clean, "--baseline", baselineMissing, "--history", EMPTY_HISTORY]),
  );
  const baselineMalformed = fix("baseline-malformed.json", "{ not json");
  neverPass(
    "an explicit --baseline that is malformed",
    gate(["--run", clean, "--baseline", baselineMalformed, "--history", EMPTY_HISTORY]),
  );
  const baselineDry = fix(
    "baseline-dry.json",
    JSON.stringify({ dryRun: true, recordedAt: "2026-12-25T00:00:00.000Z", cases: { "t07-clean-case": { rate: 1, passes: 5, runs: 5 } } }),
  );
  neverPass(
    "an explicit --baseline that is a dry-run document",
    gate(["--run", clean, "--baseline", baselineDry, "--history", EMPTY_HISTORY]),
  );

  // Control: the same clean run WITH a valid explicit baseline still passes —
  // the exit-2 rows above are about the missing evidence, not the run itself.
  const baselineOk = fix(
    "baseline-ok.json",
    JSON.stringify({ recordedAt: "2026-12-25T00:00:00.000Z", cases: { "t07-clean-case": { rate: 1, passes: 5, runs: 5 } } }),
  );
  const rOkBaseline = gate(["--run", clean, "--baseline", baselineOk, "--history", EMPTY_HISTORY]);
  check("control: a valid explicit --baseline → exit 0", rOkBaseline.status === 0, `exit ${rOkBaseline.status}`);

  // ── (f) canary: a secret in an unprinted input field never leaks ──────────
  // The canary sits in fields the verdict never copies out (case-level notes
  // and cost data, a top-level note, and the baseline's note). It must not
  // appear in stdout or stderr of ANY verdict, pass or fail.
  console.log("eval-gate boundaries — canary secret never printed");
  const CANARY = "SECRETCAN…f3a2";
  const canaryRun = fix(
    "canary-run.json",
    runDoc(
      "2026-12-30T00-00-00.000Z",
      [
        {
          id: "t07-canary",
          rate: 0.6,
          passes: 6,
          runs: 10,
          baseline: 1,
          notes: CANARY,
          costUsd: CANARY,
          failures: [{ run: 1, message: CANARY }],
        },
      ],
      { runs: 10, passes: 6, rate: 0.6 },
      { note: CANARY },
    ),
  );
  const canaryBaseline = fix(
    "canary-baseline.json",
    JSON.stringify({ recordedAt: "2026-12-25T00:00:00.000Z", note: CANARY, cases: { "t07-clean-case": { rate: 1, passes: 5, runs: 5 } } }),
  );
  const rCanary1 = gate(["--run", canaryRun, "--baseline", canaryBaseline, "--history", EMPTY_HISTORY]);
  const rCanary2 = gate(["--run", canaryRun, "--history", EMPTY_HISTORY]);
  const rCanary3 = gate(["--run", join(FIX, "missing.json"), "--baseline", canaryBaseline, "--history", EMPTY_HISTORY]);
  for (const [label, r] of [
    ["a regressed run with a valid baseline", rCanary1],
    ["a regressed run without a baseline", rCanary2],
    ["an exit-2 verdict beside the canary baseline", rCanary3],
  ]) {
    check(`the canary never appears in stdout/stderr — ${label}`, !(r.stdout + r.stderr).includes(CANARY));
  }
} finally {
  rmSync(FIX, { recursive: true, force: true });
}

if (failures) {
  console.error(`\nFAIL — ${failures} of ${checks} checks failed`);
  process.exit(1);
}
console.log(`\nok — ${checks} checks`);