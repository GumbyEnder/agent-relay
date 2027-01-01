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
//        - the whole 17-case directory passes too;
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
//   3. the fail-closed rules from buzzygrok's HOLD on #975 (message #20448),
//      each asserted with the exit code it must produce:
//        (1) a missing/malformed/dangling --run file beside a good one → 2;
//        (2) empty evidence — zero cases, or an overall claimed with no
//            cases behind it                                          → 2;
//        (3) an explicit --baseline that is missing/malformed/invalid  → 2
//            (the implied default, which nobody passed, stays optional);
//        (4) a dry-run document passed as --previous or --baseline     → 2;
//        (5) the overall floor and the runner hold on an OLDER run,
//            followed by a newer good run                              → 1.
//
//   node scripts/test-eval-live-dryrun.mjs
// ─────────────────────────────────────────────────────────────────────────────
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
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
check("the whole 17-case directory dry-runs clean", full.code === 0 && fullDoc?.cases?.length === 17, `exit ${full.code}`);
check("17/17 cases pass", (fullDoc?.cases ?? []).length === 17 && (fullDoc?.cases ?? []).every((c) => c.rate === 1));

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
// A VALID explicit baseline: since the HOLD #20448 fixes, an explicit
// --baseline that is missing or malformed refuses the verdict (exit 2), so
// the healthy/regressed controls pass a real one.
const baselineOk = join(TMP, "baseline-ok.json");
writeFileSync(
  baselineOk,
  JSON.stringify({
    recordedAt: "2026-12-25T00-00-00.000Z",
    cases: { "h10-buy-vs-lease": { rate: 1, passes: 5, runs: 5 } },
  }),
);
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

const okVerdict = await run(GATE, ["--run", ".data/eval-dryrun-test/cur-healthy.json", "--baseline", baselineOk]);
const okDoc = parseDoc(okVerdict.stdout);
check("a healthy run document → exit 0", okVerdict.code === 0, `exit ${okVerdict.code}`);
check("the verdict is {ok:true, regressions:[]}", okDoc?.ok === true && Array.isArray(okDoc?.regressions) && okDoc.regressions.length === 0);

const badVerdict = await run(GATE, [
  "--run",
  ".data/eval-dryrun-test/cur-regressed.json",
  "--previous",
  ".data/eval-dryrun-test/prev-healthy.json",
  "--baseline",
  baselineOk,
]);
const badDoc = parseDoc(badVerdict.stdout);
check("a regressed run document → exit 1", badVerdict.code === 1, `exit ${badVerdict.code}`);
check(
  "the regression names the case and the drop",
  (badDoc?.regressions ?? []).some((r) => r.id === "h10-buy-vs-lease" && r.kind === "drop" && r.delta <= -0.6),
  JSON.stringify(badDoc?.regressions),
);
check("ok is false", badDoc?.ok === false);

const dryVerdict = await run(GATE, ["--run", ".data/eval-dryrun-test/cur-dry.json", "--baseline", baselineOk]);
check("a dry-run-only document → exit 2 (unknown is never pass)", dryVerdict.code === 2, `exit ${dryVerdict.code}`);

const emptyVerdict = await run(GATE, ["--history", ".data/eval-dryrun-test/empty-history", "--baseline", baselineOk]);
check("no documents at all → exit 2", emptyVerdict.code === 2, `exit ${emptyVerdict.code}`);

// The gate must also read a real dry-run output and refuse it.
const realDryVerdict = await run(GATE, ["--run", ".data/eval-dryrun-test/nightly.json", "--baseline", baselineOk]);
check("the runner's own dry-run document → exit 2", realDryVerdict.code === 2, `exit ${realDryVerdict.code}`);

// ── 3. the gate's fail-closed rules — buzzygrok's HOLD on #975 (#20448) ─────
// Every case below was a fail-open in the pre-fix gate: the verdict helper
// exited 0, or shrank the evidence, where it must now refuse. Fixtures live
// in os.tmpdir(); each assertion states the exit code it must produce:
//   2 = missing / invalid / empty evidence (cases 1–4)
//   1 = a real regression or threshold hold (case 5)
console.log("eval-gate fail-closed (HOLD #20448)");

const FIX = mkdtempSync(join(tmpdir(), "eval-gate-hold-"));
const gateSync = (args) =>
  spawnSync(process.execPath, [GATE, ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      BZ_EVAL_BASE_URL: "",
      BZ_BASE_URL: "",
      BZ_TEST_EMAIL: "",
      BZ_TEST_PASSWORD: "",
      BZ_EVAL_PASSWORD: "",
      BZ_EVAL_TOKEN: "",
    },
  });
const fix = (name, content) => {
  const p = join(FIX, name);
  writeFileSync(p, typeof content === "string" ? content : JSON.stringify(content, null, 2));
  return p;
};

const healthyDoc = (startedAt) =>
  runDoc(startedAt, [{ id: "h10-buy-vs-lease", rate: 1, passes: 5, runs: 5 }], { runs: 5, passes: 5, rate: 1 });
const goodA = fix("good-a.json", healthyDoc("2026-12-29T00-00-00.000Z"));
const goodB = fix("good-b.json", healthyDoc("2026-12-30T00-00-00.000Z"));
const malformedRun = fix("malformed-run.json", "{ this is not JSON");
const emptyCases = fix("empty-cases.json", runDoc("2026-12-29T00-00-00.000Z", [], null));
const claimedOverall = fix(
  "claimed-overall.json",
  runDoc("2026-12-29T00-00-00.000Z", [], { runs: 5, passes: 5, rate: 1 }),
);
const noCasesKey = fix("no-cases-key.json", {
  kind: "bz-eval-run",
  version: 1,
  startedAt: "2026-12-29T00-00-00.000Z",
});
// A case the repo baseline does not know: the implied-default control below
// must not depend on whatever evals/baseline.json happens to contain.
const notInBaseline = fix(
  "not-in-baseline.json",
  runDoc(
    "2026-12-29T00-00-00.000Z",
    [{ id: "h99-implicit-control", rate: 1, passes: 5, runs: 5 }],
    { runs: 5, passes: 5, rate: 1 },
  ),
);
const dryPrev = fix(
  "dry-previous.json",
  runDoc(
    "2026-12-28T00-00-00.000Z",
    [{ id: "h10-buy-vs-lease", rate: 1, passes: 5, runs: 5 }],
    { runs: 5, passes: 5, rate: 1 },
    { dryRun: true, origin: "dry-run" },
  ),
);
const dryTransport = fix(
  "dry-transport.json",
  runDoc(
    "2026-12-28T00-00-00.000Z",
    [{ id: "h10-buy-vs-lease", rate: 1, passes: 5, runs: 5 }],
    { runs: 5, passes: 5, rate: 1 },
    { transport: "mock" },
  ),
);
const baselineMalformed = fix("baseline-malformed.json", "{ nope");
const baselineBadSchema = fix("baseline-bad-schema.json", { cases: [] });
const oldFloorHold = fix(
  "old-floor-hold.json",
  runDoc(
    "2026-12-27T00-00-00.000Z",
    [{ id: "h99-old-floor", rate: 0.4, passes: 2, runs: 5 }],
    { runs: 5, passes: 2, rate: 0.4 },
    { gate: { ok: false, holdDeploy: true, reasons: ["h99-old-floor fell 60 points (40% vs 100%)"] } },
  ),
);
const oldHoldOnly = fix(
  "old-hold-only.json",
  runDoc(
    "2026-12-27T00-00-00.000Z",
    [{ id: "h10-buy-vs-lease", rate: 1, passes: 5, runs: 5 }],
    { runs: 5, passes: 5, rate: 1 },
    { gate: { ok: false, holdDeploy: true, reasons: ["provider flapped mid-run"] } },
  ),
);

// (1) every --run file must exist and be valid — a missing or malformed file
//     beside a good one exits 2, never gets skipped. Exit code: 2.
const c1a = gateSync(["--run", goodA, "--run", join(FIX, "no-such-run.json"), "--baseline", baselineOk]);
check("HOLD(1) a missing --run file beside a good one → exit 2", c1a.status === 2, `exit ${c1a.status} ${c1a.stderr.trim().slice(0, 120)}`);
const c1b = gateSync(["--run", goodA, "--run", malformedRun, "--baseline", baselineOk]);
check("HOLD(1) a malformed --run file beside a good one → exit 2", c1b.status === 2, `exit ${c1b.status} ${c1b.stderr.trim().slice(0, 120)}`);
const c1c = gateSync(["--run", goodA, "--run"]);
check("HOLD(1) a dangling --run with no file → exit 2", c1c.status === 2, `exit ${c1c.status} ${c1c.stderr.trim().slice(0, 120)}`);
const c1d = gateSync(["--run", goodA, "--run", goodB, "--baseline", baselineOk]);
check("HOLD(1) control: two good --run files → exit 0", c1d.status === 0, `exit ${c1d.status} ${c1d.stderr.trim().slice(0, 120)}`);

// (2) empty evidence — zero cases, or an overall claimed with no cases behind
//     it — refuses the verdict. Exit code: 2.
const c2a = gateSync(["--run", emptyCases, "--baseline", baselineOk]);
check("HOLD(2) cases:[] with no overall → exit 2 (empty evidence)", c2a.status === 2, `exit ${c2a.status} ${c2a.stderr.trim().slice(0, 120)}`);
const c2b = gateSync(["--run", claimedOverall, "--baseline", baselineOk]);
check("HOLD(2) an overall claimed with zero evaluated cases → exit 2", c2b.status === 2, `exit ${c2b.status} ${c2b.stderr.trim().slice(0, 120)}`);
const c2c = gateSync(["--run", noCasesKey, "--baseline", baselineOk]);
check("HOLD(2) a document with no cases array → exit 2", c2c.status === 2, `exit ${c2c.status} ${c2c.stderr.trim().slice(0, 120)}`);
const c2d = gateSync(["--run", goodA, "--run", emptyCases, "--baseline", baselineOk]);
check("HOLD(2) empty evidence beside a good run → exit 2 (never skipped)", c2d.status === 2, `exit ${c2d.status} ${c2d.stderr.trim().slice(0, 120)}`);

// (3) an EXPLICIT --baseline must exist and be a valid, non-dry-run baseline
//     document; only the implied default (which nobody passed) stays optional.
//     Exit code: 2.
const c3a = gateSync(["--run", goodA, "--baseline", join(FIX, "no-such-baseline.json")]);
check("HOLD(3) an explicit --baseline that does not exist → exit 2", c3a.status === 2, `exit ${c3a.status} ${c3a.stderr.trim().slice(0, 120)}`);
const c3b = gateSync(["--run", goodA, "--baseline", baselineMalformed]);
check("HOLD(3) an explicit --baseline that is malformed → exit 2", c3b.status === 2, `exit ${c3b.status} ${c3b.stderr.trim().slice(0, 120)}`);
const c3c = gateSync(["--run", goodA, "--baseline", baselineBadSchema]);
check("HOLD(3) an explicit --baseline with invalid schema → exit 2", c3c.status === 2, `exit ${c3c.status} ${c3c.stderr.trim().slice(0, 120)}`);
const c3d = gateSync(["--run", goodA, "--baseline", goodA]);
check("HOLD(3) a run document passed as --baseline → exit 2", c3d.status === 2, `exit ${c3d.status} ${c3d.stderr.trim().slice(0, 120)}`);
const c3e = gateSync(["--run", goodA, "--baseline", baselineOk]);
check("HOLD(3) control: a valid explicit --baseline → exit 0", c3e.status === 0, `exit ${c3e.status} ${c3e.stderr.trim().slice(0, 120)}`);
const c3f = gateSync(["--run", notInBaseline]);
check("HOLD(3) control: no --baseline flag — the implied default stays optional → exit 0", c3f.status === 0, `exit ${c3f.status} ${c3f.stderr.trim().slice(0, 120)}`);

// (4) a dry-run document is a mock, not evidence — as --previous OR
//     --baseline it refuses the verdict. Exit code: 2.
const c4a = gateSync(["--run", goodA, "--previous", dryPrev, "--baseline", baselineOk]);
check("HOLD(4) a dry-run document as --previous → exit 2", c4a.status === 2, `exit ${c4a.status} ${c4a.stderr.trim().slice(0, 120)}`);
const c4b = gateSync(["--run", goodA, "--previous", dryTransport, "--baseline", baselineOk]);
check("HOLD(4) a transport:'mock' stand-in as --previous → exit 2", c4b.status === 2, `exit ${c4b.status} ${c4b.stderr.trim().slice(0, 120)}`);
const c4c = gateSync(["--run", goodA, "--baseline", dryPrev]);
check("HOLD(4) a dry-run document as --baseline → exit 2", c4c.status === 2, `exit ${c4c.status} ${c4c.stderr.trim().slice(0, 120)}`);
const c4d = gateSync(["--run", goodA, "--previous", healthyPrev, "--baseline", baselineOk]);
check("HOLD(4) control: a real --previous document → exit 0", c4d.status === 0, `exit ${c4d.status} ${c4d.stderr.trim().slice(0, 120)}`);

// (5) the overall floor and the runner hold apply to EVERY evaluated run, not
//     just the newest — an older bad run beside a newer good one still fails
//     the gate. Exit code: 1 (a real threshold hold, not invalid evidence).
const c5a = gateSync(["--run", oldFloorHold, "--run", goodB, "--baseline", baselineOk]);
check("HOLD(5) an older run below the floor with a runner hold, then a good run → exit 1", c5a.status === 1, `exit ${c5a.status} ${c5a.stderr.trim().slice(0, 120)}`);
const c5aDoc = parseDoc(c5a.stdout);
check(
  "HOLD(5) the floor regression names the OLDER run",
  (c5aDoc?.regressions ?? []).some((r) => r.kind === "floor" && r.detail.includes("old-floor-hold")),
  JSON.stringify(c5aDoc?.regressions ?? []),
);
const c5b = gateSync(["--run", oldHoldOnly, "--run", goodB, "--baseline", baselineOk]);
check("HOLD(5) an older run with an active runner hold, then a good run → exit 1", c5b.status === 1, `exit ${c5b.status} ${c5b.stderr.trim().slice(0, 120)}`);
const c5bDoc = parseDoc(c5b.stdout);
check(
  "HOLD(5) the older run's hold reasons are carried through",
  (c5bDoc?.regressions ?? []).some((r) => r.id === "__runner__" && String(r.detail).includes("provider flapped")),
  JSON.stringify(c5bDoc?.regressions ?? []),
);
const c5c = gateSync(["--run", goodA, "--run", goodB, "--baseline", baselineOk]);
check("HOLD(5) control: two healthy runs → exit 0", c5c.status === 0, `exit ${c5c.status} ${c5c.stderr.trim().slice(0, 120)}`);

rmSync(FIX, { recursive: true, force: true });

console.log(failures ? `\n${failures} of ${checks} checks failed` : `\nok — ${checks} checks`);
process.exit(failures ? 1 : 0);