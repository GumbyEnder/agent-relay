#!/usr/bin/env node
/**
 * test-cr-status-746.mjs — umbrella audit probe for #746 (CR-60..CR-67 harness hardening plan).
 *
 * For every CLOSED child (CR-61..CR-67, issues #739..#745) this probe asserts, honestly:
 *
 *   1. the closing commit named in the issue's closure evidence is a real commit and an
 *      ancestor of the current HEAD (i.e. it actually landed on main);
 *   2. every file that closing commit touched (minus package.json, which every lane edits)
 *      still exists in the repo tree today;
 *   3. at least one commit in the local git history references the child issue number
 *      (cross-check via `git log --grep`, so the mapping cannot silently rot);
 *   4. the verification suites the closure comments name are present on disk AND wired
 *      into the `test:ci` chain in package.json (read-only parse — this probe never edits
 *      package.json).
 *
 * CR-60 (#738) is OPEN; its nightly-runner lane (bz/738-cr60-nightly) LANDED via PR #975
 * and nightly arming is PARKED pending the owner spend decision. It is reported
 * informationally only, never asserted as closed.
 *
 * Exit 0 = every closed CR's claimed artifacts found. Exit 1 = any missing (printed).
 *
 * Wiring note: this probe IS wired into `test:ci` (appended by the 2026-12-31 status PR;
 * the package.json-owning lane landed via PR #975). See docs/CR60-67-STATUS.md,
 * "test:ci wiring". CI uses `fetch-depth: 0` so git-history checks always run there;
 * only a LOCAL shallow checkout skips them with a loud message — see SHALLOW below.
 *
 * Usage: node scripts/test-cr-status-746.mjs
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
let failures = 0;

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}
function gitOk(args) {
  try {
    git(args);
    return true;
  } catch {
    return false;
  }
}

// The git-history assertions below (closing-commit ancestry, per-commit file
// lists, `git log --grep`) require full history. CI checks out with `fetch-depth: 0`
// (buzzygrok #20809: CI must verify closure evidence, never skip it). If CI is ever
// run on a shallow checkout anyway, FAIL loudly instead of skipping. Only a LOCAL
// shallow checkout reports history checks as SKIPPED — loudly, never silently —
// while every disk-existence and `test:ci`-wiring check still runs at full strength.
const SHALLOW = (() => {
  try {
    return git(["rev-parse", "--is-shallow-repository"]).trim() === "true";
  } catch {
    return false;
  }
})();
const IN_CI = process.env.CI === "true" || process.env.GITHUB_ACTIONS === "true";
if (SHALLOW && IN_CI) {
  console.error("PROBE FAIL — CI checkout is shallow (git rev-parse --is-shallow-repository=true).");
  console.error("Closure git-history checks (ancestry, per-commit files, git log --grep) cannot be skipped in CI.");
  console.error("Use actions/checkout with `fetch-depth: 0` in the job running this probe.");
  process.exit(1);
}
let historySkipped = 0;
let grepSkipped = 0;

// Closing commits as named in each issue's GitHub closure evidence
// (comments on #739..#745, pulled 2026-12-29 via `gh issue view <n> --json comments`).
const CRS = [
  {
    cr: "CR-61", issue: 739, state: "CLOSED",
    closing: ["1b72ca93"],            // PR #772 — one tool-selection step, no web tools on pasted material
    followUps: ["c84bbcff"],          // PR #798 — paste-turn judge fixes
    ciWired: ["scripts/test-tool-select.ts", "scripts/probe-cr61b-paste.ts", "scripts/test-tool-schemas.ts", "scripts/test-tool-registry.ts"],
    keyArtifacts: ["src/lib/buzzy/toolSelect.ts", "src/lib/buzzy/webPrepass.ts"],
  },
  {
    cr: "CR-62", issue: 740, state: "CLOSED",
    closing: ["1ce6f0f8", "0833cd1b", "fa1d2cd2", "c2641b13", "d3f0e0cb"], // PRs #773, #864, #865, #870, #889 (slices 1-4)
    followUps: ["9d19a372"],          // PR #842 — verdict in turn trace
    ciWired: ["scripts/test-verify-reply.ts", "scripts/test-verify-reply-replay.ts"],
    keyArtifacts: ["src/lib/buzzy/verifyReply.ts"],
  },
  {
    cr: "CR-63", issue: 741, state: "CLOSED",
    closing: ["b4fc2c64"],            // PR #769 — one trace record per turn + admin logs API
    followUps: ["8e07acd1"],          // PR #808 — AC5 clause A daily summary
    ciWired: ["scripts/test-turn-trace.ts", "scripts/test-turn-summary.ts"],
    keyArtifacts: ["src/lib/buzzy/turnTrace.ts", "migrations/0094_buzzy_turns.sql", "docs/trace.md"],
  },
  {
    cr: "CR-64", issue: 742, state: "CLOSED",
    closing: ["c25911ad"],            // PR #771 — tool results as tool messages, fencing, scrubbing
    followUps: ["34b2a31e"],          // PR #952 — CR-64-aware stand-ins
    ciWired: ["scripts/test-untrusted.ts"],
    keyArtifacts: ["src/lib/buzzy/untrusted.ts"],
  },
  {
    cr: "CR-65", issue: 743, state: "CLOSED",
    closing: ["14f94c18"],            // PR #774 — fallback on timeouts/5xx, abort on leave
    followUps: [],
    ciWired: ["scripts/test-fallback-abort.ts"],
    keyArtifacts: ["src/lib/buzzy/browserRun.ts"],
  },
  {
    cr: "CR-66", issue: 744, state: "CLOSED",
    closing: ["d2545ad5"],            // PR #776 — arg schemas, parallel calls, time/cost budget
    followUps: [],
    ciWired: ["scripts/test-tool-schemas.ts", "scripts/test-tool-registry.ts"],
    keyArtifacts: ["src/lib/buzzy/toolSchemas.ts", "src/lib/buzzy/budget.ts", "src/lib/buzzy/toolLoop.ts"],
  },
  {
    cr: "CR-67", issue: 745, state: "CLOSED",
    closing: ["eb6b2c25"],            // PR #775 — per-user usage ledger
    followUps: [],
    ciWired: ["scripts/test-usage-ledger.ts"],
    keyArtifacts: ["src/lib/buzzy/usageLedger.ts", "src/lib/buzzy/usage.nitro.ts", "migrations/0095_bz_usage_ledger.sql"],
  },
];

// CR-60 — OPEN, informational only. The nightly-runner lane (bz/738-cr60-nightly)
// LANDED via PR #975 (9e81117c); nightly arming itself is PARKED pending the owner
// spend decision. Machinery on main today:
const CR60_ON_MAIN = [
  "scripts/eval-live.mjs", "scripts/eval-nightly.mjs", "scripts/test-eval-live.mjs",
  "scripts/test-eval-nightly.mjs", "evals/baseline.json", "docs/evals.md",
  // PR #975 artifacts (dry-run/--set, standalone gate, nightly set, dry-run test):
  "scripts/eval-gate.mjs", "scripts/test-eval-live-dryrun.mjs",
  "evals/nightly.json", "docs/EVAL_NIGHTLY.md",
];

const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const ciChain = pkg.scripts?.["test:ci"] ?? "";

const rows = [];

// CR-60 informational row
{
  const present = CR60_ON_MAIN.filter((f) => existsSync(join(ROOT, f)));
  const cases = existsSync(join(ROOT, "evals/cases"))
    ? readdirSync(join(ROOT, "evals/cases")).filter((f) => f.endsWith(".json")).length : 0;
  rows.push({
    cr: "CR-60", issue: 738, state: "OPEN",
    detail: `informational (nightly lane landed via PR #975; arming PARKED — NOT asserted here)`,
    artifacts: `${present.length}/${CR60_ON_MAIN.length} machinery files on main`,
    cases: `${cases} eval cases`,
    status: present.length === CR60_ON_MAIN.length ? "INFO-OK" : "INFO-MISSING",
  });
  if (present.length !== CR60_ON_MAIN.length) {
    const miss = CR60_ON_MAIN.filter((f) => !existsSync(join(ROOT, f)));
    console.error(`CR-60: expected machinery files missing on main: ${miss.join(", ")}`);
    failures++;
  }
}

for (const { cr, issue, closing, followUps, ciWired, keyArtifacts } of CRS) {
  const problems = [];
  let commitFilesTotal = 0;
  let commitFilesMissing = [];
  let ancestorCount = 0;

  const allShas = [...closing, ...followUps];
  if (SHALLOW) {
    // Shallow checkout: the closing commits are not in the local object store, so
    // ancestry / per-commit file enumeration / git-grep cannot run. Counted and
    // reported as SKIPPED below — never silently passed.
    historySkipped += allShas.length;
  } else {
    for (const sha of allShas) {
      if (!gitOk(["cat-file", "-e", `${sha}^{commit}`])) {
        problems.push(`commit ${sha} not found in local history`);
        continue;
      }
      if (gitOk(["merge-base", "--is-ancestor", sha, "HEAD"])) ancestorCount++;
      else problems.push(`commit ${sha} is NOT an ancestor of HEAD (did not land on main?)`);

      const out = git(["show", "--name-only", "--pretty=format:", "-z", sha]);
      const files = out.split("\0").map((s) => s.trim()).filter(Boolean).filter((f) => f !== "package.json");
      commitFilesTotal += files.length;
      for (const f of files) {
        if (!existsSync(join(ROOT, f))) commitFilesMissing.push(`${sha}:${f}`);
      }
    }
  }

  // cross-check: git history references the issue number
  let grepHits = 0;
  if (SHALLOW) {
    grepSkipped += 1;
  } else {
    const grepOut = git(["log", "--all", "--oneline", `--grep=#${issue}`]).trim();
    grepHits = grepOut ? grepOut.split("\n").length : 0;
    if (grepHits === 0) problems.push(`no commit in git history references #${issue}`);
  }

  // key artifacts from the closure comments
  const keyMissing = keyArtifacts.filter((f) => !existsSync(join(ROOT, f)));
  for (const f of keyMissing) problems.push(`key artifact missing on main: ${f}`);

  // CI wiring
  const ciMissing = ciWired.filter((t) => !ciChain.includes(t));
  const diskMissing = ciWired.filter((t) => !existsSync(join(ROOT, t)));
  for (const t of ciMissing) problems.push(`verification suite not wired into test:ci: ${t}`);
  for (const t of diskMissing) problems.push(`verification suite file missing on disk: ${t}`);

  if (commitFilesMissing.length) {
    problems.push(`closing-commit files missing today: ${commitFilesMissing.join(", ")}`);
  }

  const status = problems.length ? "FAIL" : "OK";
  if (problems.length) failures++;
  rows.push({
    cr, issue, state: "CLOSED",
    detail: SHALLOW
      ? `closing ${closing.join("+")}${followUps.length ? ` +fu ${followUps.join("+")}` : ""} · git-history checks SKIPPED (shallow checkout)`
      : `closing ${closing.join("+")}${followUps.length ? ` +fu ${followUps.join("+")}` : ""} · ancestors ${ancestorCount}/${allShas.length} · git-grep #${issue}: ${grepHits} commits`,
    artifacts: SHALLOW
      ? `closing-commit files not enumerable (shallow) · key ${keyArtifacts.length - keyMissing.length}/${keyArtifacts.length} · ci ${ciWired.length - ciMissing.length}/${ciWired.length}`
      : `closing-commit files ${commitFilesTotal - commitFilesMissing.length}/${commitFilesTotal} present · key ${keyArtifacts.length - keyMissing.length}/${keyArtifacts.length} · ci ${ciWired.length - ciMissing.length}/${ciWired.length}`,
    cases: "",
    status,
    problems,
  });
}

// ---- report ----
console.log("#746 CR-60..CR-67 status probe — artifacts claimed by closure evidence vs repo on disk");
console.log("=".repeat(110));
const hdr = ["CR", "issue", "state", "status", "closing evidence", "artifact counts"];
console.log(hdr.map((h, i) => h.padEnd([7, 7, 8, 12, 60, 60][i])).join(""));
console.log("-".repeat(110));
for (const r of rows) {
  console.log([r.cr, `#${r.issue}`, r.state, r.status, r.detail, r.artifacts]
    .map((s, i) => String(s).padEnd([7, 7, 8, 12, 60, 60][i])).join(""));
}
console.log("-".repeat(110));
for (const r of rows) {
  if (r.problems?.length) {
    console.log(`FINDING ${r.cr} (#${r.issue}):`);
    for (const p of r.problems) console.log(`  - ${p}`);
  }
}
const closedRows = rows.filter((r) => r.state === "CLOSED");
const okRows = closedRows.filter((r) => r.status === "OK");
console.log("");
if (SHALLOW) {
  console.log(`NOTE: shallow checkout detected — ${historySkipped} closing/follow-up commits and ${grepSkipped}` +
    ` git-grep cross-checks SKIPPED (not in the local object store). Disk-existence and test:ci-wiring` +
    ` checks ran at full strength.`);
  console.log(`RESULT: ${okRows.length}/${closedRows.length} closed CRs verified on the shallow checkout` +
    ` (CR-60/#738 OPEN, informational only).`);
} else {
  console.log(`RESULT: ${okRows.length}/${closedRows.length} closed CRs fully verified on main` +
    ` (CR-60/#738 OPEN, informational only).`);
}
if (failures) {
  console.log(`PROBE FAIL — ${failures} row(s) with missing artifacts or wiring. See FINDING lines above.`);
  process.exit(1);
}
console.log(SHALLOW
  ? "PROBE PASS — every closed CR's key artifacts and test:ci wiring are present on this checkout (git-history checks skipped: shallow)."
  : "PROBE PASS — every closed CR's closing-commit files, key artifacts and test:ci wiring are present.");
process.exit(0);
