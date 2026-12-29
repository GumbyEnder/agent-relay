#!/usr/bin/env node
// ─────────────────────────────────────────────────────────────────────────────
// test-eval-live-dryrun.mjs — the CI probe for the CR-60 dry-run pipeline (#738).
//
// LABELLED STAND-IN per the issue's rules: this never spends money, never
// touches the network and never proves anything about a real model. It proves
// the two halves of the nightly harness work end to end for free:
//
//   1. scripts/eval-live.mjs --dry-run drives the FULL pipeline — set loading,
//      selection, sessions, turns, judging, gate, history write, summary —
//      against the in-process mock transport:
//        - the nightly set (evals/nightly.json) passes 100% by construction;
//        - the whole 13-case directory passes too;
//        - --dry-run-fail <id> makes exactly that case fail and the gate HOLD
//          the deploy (exit 2) with the case named in the reasons;
//        - the run document is marked dryRun:true and lands OUTSIDE
//          evals/history, so a mock run can never poison the baseline;
//        - no credentials and no --base are needed (and none are used).
//   2. scripts/eval-gate.mjs issues the deploy verdict from run documents:
//        - a canned healthy pair        → {ok:true}  + exit 0;
//        - a canned regressed pair      → exit 1 with the regressed case
//                                         named in regressions[];
//        - a dry-run-only document      → exit 2 (unknown is never pass);
//        - no documents at all          → exit 2.
//
//   node scripts/test-eval-live-dryrun.mjs
// ─────────────────────────────────────────────────────────────────────────────
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const RUNNER = join(ROOT, "scripts", "eval-live.mjs");
const GATE = join(ROOT, "scripts", "eval-gate.mjs");
const TMP = join(ROOT, ".data", "eval-dryrun-test");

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

rmSync(TMP, { recursive: true, force: true });
mkdirSync(TMP, { recursive: true });

const run = (script, args, env = {}) =>
  new Promise((res) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd: ROOT,
      // Strip every eval credential so the dry-run provably needs none.
      env: {
        ...process.env,
        BZ_EVAL_BASE_URL: "",
        BZ_BASE_URL: "",
        BZ_TEST_EMAIL: "",
        BZ_TEST_PASSWORD: "",
        BZ_EVAL_PASSWORD: "",
        BZ_EVAL_TOKEN: "",
        ...env,
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("close", (code) => res({ code, stdout, stderr }));
  });

const parseDoc = (stdout) => {
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    return JSON.parse(stdout.slice(start, end + 1));
  } catch {
    return null;
  }
};

// ── 1. the runner's dry-run ─────────────────────────────────────────────────
console.log("eval-live --dry-run");

const nightly = await run(RUNNER, [
  "--dry-run",
  "--set",
  "evals/nightly.json",
  "--times",
  "2",
  "--json",
  "--out",
  ".data/eval-dryrun-test/nightly.json",
]);
const nightDoc = parseDoc(nightly.stdout);
check("the nightly set dry-run exits 0 (gate ok)", nightly.code === 0, `exit ${nightly.code}: ${nightly.stderr.slice(0, 200)}`);
check("the run document parsed", !!nightDoc);
check("the document is marked dryRun", nightDoc?.dryRun === true);
check(
  "all 3 nightly regression cases ran",
  nightDoc?.cases?.length === 3 &&
    ["h10-buy-vs-lease", "live-pasted-notes-no-web", "h06-weekday-date"].every((id) =>
      nightDoc.cases.some((c) => c.id === id),
    ),
  JSON.stringify(nightDoc?.cases?.map((c) => c.id)),
);
check(
  "every case passed 2/2 (the mock satisfies the assertions by construction)",
  (nightDoc?.cases ?? []).every((c) => c.rate === 1 && c.passes === c.runs && c.runs === 2),
);
check("overall is 100%", nightDoc?.overall?.rate === 1);
check("the gate holds nothing", nightDoc?.gate?.ok === true && nightDoc?.gate?.holdDeploy === false);
check("the summary says DRY-RUN", typeof nightDoc?.summary === "string" && nightDoc.summary.includes("DRY-RUN"), nightDoc?.summary);
check(
  "the run document landed at --out, not in evals/history",
  existsSync(join(TMP, "nightly.json")) &&
    !existsSync(join(ROOT, "evals", "history", "nightly.json")),
);
check("no password or token appears anywhere in the output", !/BZ_TEST_PASSWORD|BZ_EVAL_TOKEN=/.test(nightly.stdout + nightly.stderr));

const full = await run(RUNNER, [
  "--dry-run",
  "--times",
  "1",
  "--json",
  "--out",
  ".data/eval-dryrun-test/full.json",
]);
const fullDoc = parseDoc(full.stdout);
check("the whole 13-case directory dry-runs clean", full.code === 0 && fullDoc?.cases?.length === 13, `exit ${full.code}`);
check("13/13 cases pass", (fullDoc?.cases ?? []).every((c) => c.rate === 1));

const failed = await run(RUNNER, [
  "--dry-run",
  "--set",
  "evals/nightly.json",
  "--times",
  "2",
  "--dry-run-fail",
  "h10-buy-vs-lease",
  "--json",
  "--out",
  ".data/eval-dryrun-test/failed.json",
]);
const failDoc = parseDoc(failed.stdout);
check("--dry-run-fail exits 2 (hold deploy)", failed.code === 2, `exit ${failed.code}`);
check(
  "the held case is exactly the one named",
  (failDoc?.cases ?? []).filter((c) => c.rate < 1).map((c) => c.id).join() === "h10-buy-vs-lease",
  JSON.stringify(failDoc?.cases?.map((c) => [c.id, c.rate])),
);
check(
  "the gate reasons name the failing case",
  (failDoc?.gate?.reasons ?? []).some((r) => r.includes("h10-buy-vs-lease")),
  JSON.stringify(failDoc?.gate?.reasons),
);
check("the summary says hold deploy", failDoc?.summary?.includes("hold deploy"));

// A dry-run document must never be picked up as "the previous run".
const afterFail = await run(RUNNER, [
  "--dry-run",
  "--set",
  "evals/nightly.json",
  "--times",
  "1",
  "--json",
  "--out",
  ".data/eval-dryrun-test/after.json",
]);
const afterDoc = parseDoc(afterFail.stdout);
check("a dry-run never counts as the previous run", afterDoc?.previousRun === null);

// ── 2. the gate verdict helper ──────────────────────────────────────────────
console.log("eval-gate");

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
    summary: "[bz-eval] stand-in",
    ...extra,
  });

const healthyPrev = join(TMP, "prev-healthy.json");
const healthyCur = join(TMP, "cur-healthy.json");
const regressedCur = join(TMP, "cur-regressed.json");
const dryOnly = join(TMP, "cur-dry.json");
writeFileSync(
  healthyPrev,
  runDoc("2026-12-28T00-00-00.000Z", [{ id: "h10-buy-vs-lease", rate: 1, passes: 5, runs: 5 }], { runs: 5, passes: 5, rate: 1 }),
);
writeFileSync(
  healthyCur,
  runDoc("2026-12-29T00-00-00.000Z", [{ id: "h10-buy-vs-lease", rate: 1, passes: 5, runs: 5 }], { runs: 5, passes: 5, rate: 1 }),
);
writeFileSync(
  regressedCur,
  runDoc(
    "2026-12-29T00-00-00.000Z",
    [{ id: "h10-buy-vs-lease", rate: 0.4, passes: 2, runs: 5, baseline: 1 }],
    { runs: 5, passes: 2, rate: 0.4 },
    { gate: { ok: false, holdDeploy: true, reasons: ["h10-buy-vs-lease fell 60 points (40% vs 100%)"] } },
  ),
);
writeFileSync(
  dryOnly,
  runDoc("2026-12-29T00-00-00.000Z", [{ id: "h10-buy-vs-lease", rate: 1, passes: 5, runs: 5 }], { runs: 5, passes: 5, rate: 1 }, { dryRun: true }),
);

const okVerdict = await run(GATE, ["--run", ".data/eval-dryrun-test/cur-healthy.json", "--baseline", ".data/eval-dryrun-test/none.json"]);
const okDoc = parseDoc(okVerdict.stdout);
check("a healthy run document → exit 0", okVerdict.code === 0, `exit ${okVerdict.code}`);
check("the verdict is {ok:true, regressions:[]}", okDoc?.ok === true && Array.isArray(okDoc?.regressions) && okDoc.regressions.length === 0);

const badVerdict = await run(GATE, [
  "--run",
  ".data/eval-dryrun-test/cur-regressed.json",
  "--previous",
  ".data/eval-dryrun-test/prev-healthy.json",
  "--baseline",
  ".data/eval-dryrun-test/none.json",
]);
const badDoc = parseDoc(badVerdict.stdout);
check("a regressed run document → exit 1", badVerdict.code === 1, `exit ${badVerdict.code}`);
check(
  "the regression names the case and the drop",
  (badDoc?.regressions ?? []).some((r) => r.id === "h10-buy-vs-lease" && r.kind === "drop" && r.delta <= -0.6),
  JSON.stringify(badDoc?.regressions),
);
check("ok is false", badDoc?.ok === false);

const dryVerdict = await run(GATE, ["--run", ".data/eval-dryrun-test/cur-dry.json", "--baseline", ".data/eval-dryrun-test/none.json"]);
check("a dry-run-only document → exit 2 (unknown is never pass)", dryVerdict.code === 2, `exit ${dryVerdict.code}`);

const emptyVerdict = await run(GATE, ["--history", ".data/eval-dryrun-test/empty-history", "--baseline", ".data/eval-dryrun-test/none.json"]);
check("no documents at all → exit 2", emptyVerdict.code === 2, `exit ${emptyVerdict.code}`);

// The gate must also read a real dry-run output and refuse it.
const realDryVerdict = await run(GATE, ["--run", ".data/eval-dryrun-test/nightly.json", "--baseline", ".data/eval-dryrun-test/none.json"]);
check("the runner's own dry-run document → exit 2", realDryVerdict.code === 2, `exit ${realDryVerdict.code}`);

console.log(failures ? `\n${failures} of ${checks} checks failed` : `\nok — ${checks} checks`);
process.exit(failures ? 1 : 0);