#!/usr/bin/env node
/**
 * scripts/test-sweep-qa210-harness-honesty.mjs
 *
 * Offline unit tests for tests/acceptance/qa-harness.mjs (issue #210 BZ-P04).
 * Zero network. Must complete in well under 5 seconds.
 *
 * Asserts the honesty gate: a partial automated check set that is all-green
 * without human/authenticated evidence can NEVER grade PASS; failed checks
 * never grade PASS; the report builder emits QA-01..QA-20 uniquely in
 * canonical order with self-consistent summary counts; every SKIP carries a
 * non-empty human-evidence spec; and importing the harness module performs
 * NO filesystem writes (qa-report.json is only ever written on direct CLI run).
 *
 * Run: node scripts/test-sweep-qa210-harness-honesty.mjs
 * Exit: 0 pass, 1 fail.
 */

import { readdirSync, statSync, existsSync } from "node:fs";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "..");
const ACCEPTANCE_DIR = join(REPO_ROOT, "tests", "acceptance");
const HARNESS_PATH = join(ACCEPTANCE_DIR, "qa-harness.mjs");
const QA_REPORT_PATH = join(ACCEPTANCE_DIR, "qa-report.json");

let failures = 0;
function check(name, cond, detail = "") {
  if (cond) {
    console.log(`  ok  ${name}`);
  } else {
    failures++;
    console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

/* ------------------------------------------------------------------ */
/* 1. Snapshot tests/acceptance/ before import; import must not write   */
/* ------------------------------------------------------------------ */

function snapshotDir(dir) {
  const snap = new Map();
  if (!existsSync(dir)) return snap;
  for (const entry of readdirSync(dir)) {
    const st = statSync(join(dir, entry));
    snap.set(entry, { size: st.size, mtimeMs: st.mtimeMs, mtime: st.mtime.toISOString() });
  }
  return snap;
}

const before = snapshotDir(ACCEPTANCE_DIR);

const harnessUrl = new URL(`./tests/acceptance/qa-harness.mjs`, `file://${REPO_ROOT}/`);
const harness = await import(harnessUrl.href);

const after = snapshotDir(ACCEPTANCE_DIR);

check("export surface present (SCENARIOS, computeScenario, buildReport)",
  typeof harness.SCENARIOS === "object" && Array.isArray(harness.SCENARIOS) &&
    typeof harness.computeScenario === "function" && typeof harness.buildReport === "function");

{
  const beforeKeys = [...before.keys()].sort();
  const afterKeys = [...after.keys()].sort();
  check("import creates/removes NO files in tests/acceptance/",
    JSON.stringify(beforeKeys) === JSON.stringify(afterKeys),
    `before=${JSON.stringify(beforeKeys)} after=${JSON.stringify(afterKeys)}`);

  const modified = [];
  for (const [k, v] of after) {
    const b = before.get(k);
    if (!b || b.mtimeMs !== v.mtimeMs || b.size !== v.size) modified.push(k);
  }
  check("import modifies NO existing files (mtimes/sizes unchanged)",
    modified.length === 0, `modified=${JSON.stringify(modified)}`);

  const reportBefore = before.has("qa-report.json");
  const reportAfter = after.has("qa-report.json");
  check("qa-report.json not created/modified by import",
    reportBefore === reportAfter &&
      (!reportBefore || before.get("qa-report.json").mtimeMs === after.get("qa-report.json").mtimeMs));
}

const { SCENARIOS, computeScenario, buildReport } = harness;

/* ------------------------------------------------------------------ */
/* 2. Synthetic check-result helpers                                    */
/* ------------------------------------------------------------------ */

const passCheck = (id, scenarios) => ({
  id, scenarios, desc: `synthetic pass for ${id}`, status: "pass", detail: "ok", timestamp: "2026-01-01T00:00:00.000Z",
});
const failCheck = (id, scenarios) => ({
  id, scenarios, desc: `synthetic fail for ${id}`, status: "fail", detail: "boom", timestamp: "2026-01-01T00:00:00.000Z",
});

/* ------------------------------------------------------------------ */
/* (a) partial scenario: all automated checks green, no human evidence  */
/*     -> still SKIP, never PASS                                        */
/* ------------------------------------------------------------------ */

console.log("(a) all-green partial/manual checks never promote to PASS");
for (const scenario of SCENARIOS.filter((s) => s.automation !== "auto")) {
  // Feed the scenario synthetic checks it is registered under, all passing.
  const results = [
    passCheck(`${scenario.id}-a`, [scenario.id]),
    passCheck(`${scenario.id}-b`, [scenario.id]),
  ];
  const verdict = computeScenario(scenario, results);
  check(`${scenario.id} (${scenario.automation}) all-green -> SKIP`, verdict.status === "SKIP",
    `got ${verdict.status}: ${verdict.evidenceSummary}`);
}
// Also: an "auto"-class scenario with zero checks grades SKIP (harness bug guard),
// and a synthetic auto scenario DOES pass — confirming the class distinction is
// the ONLY path to PASS and none of the 20 real scenarios take it.
{
  const fakeAuto = { id: "QA-99", automation: "auto", title: "t", humanEvidence: "he" };
  const v = computeScenario(fakeAuto, [passCheck("x", ["QA-99"])]);
  check("auto-class scenario with green checks -> PASS (the only PASS path)", v.status === "PASS");
  const v0 = computeScenario(fakeAuto, []);
  check("auto-class scenario with zero checks -> SKIP (harness bug guard)", v0.status === "SKIP");
  check("no shipped scenario is automation:auto", SCENARIOS.every((s) => s.automation !== "auto"));
}

/* ------------------------------------------------------------------ */
/* (b) failed check never grades PASS                                   */
/* ------------------------------------------------------------------ */

console.log("(b) failed checks never grade PASS");
for (const scenario of SCENARIOS) {
  const mixed = [passCheck(`${scenario.id}-a`, [scenario.id]), failCheck(`${scenario.id}-b`, [scenario.id])];
  const v = computeScenario(scenario, mixed);
  check(`${scenario.id} with a failing check -> not PASS`, v.status !== "PASS",
    `${v.status}: ${v.evidenceSummary}`);
  const allFail = [failCheck(`${scenario.id}-a`, [scenario.id])];
  const v2 = computeScenario(scenario, allFail);
  check(`${scenario.id} with all checks failing -> FAIL`, v2.status === "FAIL");
}

/* ------------------------------------------------------------------ */
/* (c) report builder: 20 unique canonical ids, consistent summary      */
/* ------------------------------------------------------------------ */

console.log("(c) buildReport structure and counts");
{
  // Zero human-evidence attestations: no checks at all run (worst case for PASS).
  const { report, exitCode } = buildReport([], { generatedAt: "2026-01-01T00:00:00.000Z" });
  const ids = report.scenarios.map((s) => s.id);
  const canonical = Array.from({ length: 20 }, (_, i) => `QA-${String(i + 1).padStart(2, "0")}`);
  check("20 scenario ids", ids.length === 20, `got ${ids.length}`);
  check("ids unique", new Set(ids).size === 20);
  check("ids in canonical QA-01..QA-20 order", JSON.stringify(ids) === JSON.stringify(canonical),
    JSON.stringify(ids));
  const { pass, fail, skip, total } = report.summary;
  check("summary.total === 20", total === 20);
  check("pass+fail+skip === total", pass + fail + skip === total,
    `${pass}+${fail}+${skip} != ${total}`);
  const byStatus = (st) => report.scenarios.filter((s) => s.status === st).length;
  check("summary counts match per-status counts",
    pass === byStatus("PASS") && fail === byStatus("FAIL") && skip === byStatus("SKIP"));
  check("pass count is 0 with zero human-evidence attestations", pass === 0, `pass=${pass}`);
  check("skip count is 20 with zero checks", skip === 20);
  check("exitCode 0 when no FAIL", exitCode === 0 && report.summary.exitCode === 0);
  check("generatedAt honored", report.generatedAt === "2026-01-01T00:00:00.000Z");

  // Even with every possible check passing, still no PASS without a human-evidence
  // attestation: buildReport grades purely from check results + automation class.
  const allGreen = SCENARIOS.flatMap((s) => [passCheck(`${s.id}-a`, [s.id]), passCheck(`${s.id}-b`, [s.id])]);
  const g = buildReport(allGreen, { generatedAt: "2026-01-01T00:00:00.000Z" });
  check("all-green checks still yield 0 PASS / 20 SKIP",
    g.report.summary.pass === 0 && g.report.summary.skip === 20,
    JSON.stringify(g.report.summary));
  // Failing checks -> FAIL exit code.
  const withFail = [failCheck("broken", ["QA-05"])];
  const f = buildReport(withFail, { generatedAt: "2026-01-01T00:00:00.000Z" });
  check("failing check -> exitCode 1", f.exitCode === 1 && f.report.summary.exitCode === 1);
}

/* ------------------------------------------------------------------ */
/* (d) every SKIP entry carries a non-empty human-evidence spec         */
/* ------------------------------------------------------------------ */

console.log("(d) SKIP entries carry human-evidence specs");
{
  const { report } = buildReport([], { generatedAt: "2026-01-01T00:00:00.000Z" });
  for (const s of report.scenarios.filter((x) => x.status === "SKIP")) {
    check(`${s.id} SKIP has non-empty humanEvidence spec`,
      typeof s.humanEvidence === "string" && s.humanEvidence.trim().length > 0,
      `humanEvidence=${JSON.stringify(s.humanEvidence)}`);
    const deferred = s.evidence.find((e) => typeof e === "string" && e.startsWith("DEFERRED — human evidence required:"));
    check(`${s.id} SKIP evidence includes DEFERRED human-evidence line`, !!deferred);
  }
  // And for every scenario in the registry (not just SKIP-graded ones), the
  // spec exists so a future grading change cannot silently lose it.
  for (const s of SCENARIOS) {
    check(`${s.id} registry humanEvidence non-empty`,
      typeof s.humanEvidence === "string" && s.humanEvidence.trim().length > 0);
  }
}

/* ------------------------------------------------------------------ */

console.log("");
if (failures) {
  console.error(`qa210 harness honesty: ${failures} FAILURE(S)`);
  process.exit(1);
}
console.log("qa210 harness honesty: all checks passed");
process.exit(0);