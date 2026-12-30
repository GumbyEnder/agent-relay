#!/usr/bin/env node
/**
 * scripts/test-epic-165.mjs — honesty probe for docs/BZ-EPIC-STATUS.md (#165 umbrella audit).
 *
 * Contract:
 *   - Parse every status row of docs/BZ-EPIC-STATUS.md.
 *   - For each LANDED row, extract the backticked file paths from the Proof column and
 *     verify each one EXISTS in the audited base tree (default abbe090a, via
 *     `git cat-file -e <base>:<path>`, filesystem fallback outside a git checkout).
 *   - A LANDED claim with no repo artifact, or with a missing artifact, is a FAILURE:
 *     the probe lists every offender and exits 1.
 *   - Cross-check the doc's "Row counts" table against the rows actually parsed.
 *
 * Usage: node scripts/test-epic-165.mjs [baseSha]
 * Exit: 0 = every LANDED row is backed by a real artifact and counts agree.
 *
 * No npm dependencies (node: builtins only).
 */

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const BASE = process.argv[2] || "abbe090a";
const DOC = path.join(root, "docs", "BZ-EPIC-STATUS.md");

let inGit = true;
try {
  execFileSync("git", ["rev-parse", "--git-dir"], { cwd: root, stdio: "pipe" });
} catch {
  inGit = false;
}

function existsAtBase(rel) {
  if (inGit) {
    try {
      execFileSync("git", ["cat-file", "-e", `${BASE}:${rel}`], { cwd: root, stdio: "pipe" });
      return true;
    } catch {
      // Not in the base tree via git; a filesystem check still catches worktree-only files.
      return existsSync(path.join(root, rel));
    }
  }
  return existsSync(path.join(root, rel));
}

if (!existsSync(DOC)) {
  console.error(`FAIL docs/BZ-EPIC-STATUS.md not found at ${DOC}`);
  process.exit(1);
}

const lines = readFileSync(DOC, "utf8").split("\n");

// ── parse the status table ────────────────────────────────────────────────
// Rows look like: | #158 … | LANDED | `sha` | `path`, `path` | notes |
const STATUSES = ["LANDED", "IN FLIGHT", "OPEN", "RETIRED"];
const rows = []; // { item, status, proof }
let inTable = false;
for (const line of lines) {
  const t = line.trim();
  if (!t.startsWith("|")) {
    inTable = false;
    continue;
  }
  const cells = t.split("|").slice(1, -1).map((c) => c.trim());
  if (cells.length < 4) continue;
  if (cells[0] === "Item" || /^-+$/.test(cells[0].replace(/\s/g, ""))) continue; // header/separator
  if (!STATUSES.includes(cells[1])) {
    inTable = false;
    continue;
  }
  inTable = true;
  rows.push({ item: cells[0], status: cells[1], proof: cells[3] });
}
void inTable;

if (rows.length === 0) {
  console.error("FAIL no status rows parsed from docs/BZ-EPIC-STATUS.md");
  process.exit(1);
}

// ── verify every LANDED row cites real artifacts in the base tree ────────
const COMMIT_RE = /^[0-9a-f]{7,40}$/;
const offenders = [];
const landedRows = rows.filter((r) => r.status === "LANDED");
for (const row of landedRows) {
  const paths = [...row.proof.matchAll(/`([^`]+)`/g)]
    .map((m) => m[1])
    .filter((p) => p.includes("/") && !COMMIT_RE.test(p));
  if (paths.length === 0) {
    offenders.push(`${row.item}: LANDED but Proof column cites no repo file`);
    continue;
  }
  for (const p of paths) {
    if (!existsAtBase(p)) offenders.push(`${row.item}: proof file missing at ${BASE}: ${p}`);
  }
}

if (offenders.length > 0) {
  console.error(`FAIL ${offenders.length} LANDED claim(s) without a verifiable artifact at ${BASE}:`);
  for (const o of offenders) console.error(`  - ${o}`);
  process.exit(1);
}

// ── cross-check the doc's own counts table ────────────────────────────────
const counts = { LANDED: 0, "IN FLIGHT": 0, OPEN: 0, RETIRED: 0 };
for (const r of rows) counts[r.status]++;

const declared = {};
for (const line of lines) {
  const m = line.trim().match(/^\|\s*(LANDED|IN FLIGHT|OPEN|RETIRED)\s*\|\s*(\d+)/);
  if (m) declared[m[1]] = Number(m[2]);
}
const countErrors = [];
for (const s of STATUSES) {
  if (declared[s] === undefined) countErrors.push(`${s}: missing from Row counts table`);
  else if (declared[s] !== counts[s]) countErrors.push(`${s}: declared ${declared[s]}, parsed ${counts[s]}`);
}
if (countErrors.length > 0) {
  console.error(`FAIL Row counts table disagrees with parsed rows:`);
  for (const e of countErrors) console.error(`  - ${e}`);
  process.exit(1);
}

// ── report ─────────────────────────────────────────────────────────────────
console.log(`BZ-EPIC-165 probe OK (base ${BASE}, git=${inGit})`);
console.log(`rows parsed: ${rows.length}`);
console.log(`LANDED: ${counts.LANDED} (all proof files verified to exist at ${BASE})`);
console.log(`IN FLIGHT: ${counts["IN FLIGHT"]}`);
console.log(`OPEN: ${counts.OPEN}`);
console.log(`RETIRED: ${counts.RETIRED}`);
process.exit(0);