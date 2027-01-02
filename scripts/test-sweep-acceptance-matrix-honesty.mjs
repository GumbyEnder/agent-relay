// Honesty gate for docs/acceptance/BZ-P04-MATRIX.md (#165, #210).
//
// The matrix is generated evidence, never hand-typed prose. This test proves
// three things about the committed file, offline (no network, no gh, no
// server):
//   1. the generator exits 0 and its counts are internally consistent
//      (data rows == summary total, PASS + PARTIAL + UNPROVEN == total);
//   2. no PASS row is a fabricated one: a PASS row may not carry the
//      "_no asserting test_" placeholder, and every test path it cites must
//      exist on disk in this checkout;
//   3. regenerating with the same pinned --base reproduces the committed
//      matrix byte-for-byte, and the pinned base is a real ancestor of HEAD.
//
// A fabricated PASS is a fireable offence (#210): this test fails loudly if
// the doc ever claims a test that does not exist.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const GENERATOR = join(ROOT, "scripts", "acceptance-matrix.mjs");
const COMMITTED = join(ROOT, "docs", "acceptance", "BZ-P04-MATRIX.md");
// The base commit the committed matrix header must name (pinned by #165).
const BASE = "846bd3136b2e617d109bf43911b6ded19940c245";

const tmp = mkdtempSync(join(tmpdir(), "bz-p04-honesty-"));
try {
  const outPath = join(tmp, "BZ-P04-MATRIX.regenerated.md");

  // 1. the generator runs offline and exits 0.
  const run = spawnSync(process.execPath, [GENERATOR, "--out", outPath, "--base", BASE], {
    cwd: ROOT, encoding: "utf8", timeout: 120_000,
  });
  assert.equal(run.status, 0, `generator exited ${run.status}\nstdout:\n${run.stdout}\nstderr:\n${run.stderr}`);
  assert.ok(existsSync(outPath), "generator wrote its --out file");

  const regenerated = readFileSync(outPath, "utf8");
  const committed = readFileSync(COMMITTED, "utf8");

  // 2. counts are internally consistent in BOTH files.
  for (const [label, doc] of [["regenerated", regenerated], ["committed", committed]]) {
    const counts = doc.match(/\| total criteria \| PASS \| PARTIAL \| UNPROVEN \|\n\|---\|---\|---\|---\|\n\| (\d+) \| (\d+) \| (\d+) \| (\d+) \|/);
    assert.ok(counts, `${label}: counts table not found`);
    const [total, pass, partial, unproven] = counts.slice(1).map(Number);
    const dataRows = doc.split("\n").filter((l) => /^\| \[\d+\]\(https:\/\/github\.com\/GumbyEnder\/agent-relay\/issues\/\d+\) \|/.test(l));
    assert.equal(dataRows.length, total, `${label}: ${dataRows.length} data rows but summary total is ${total}`);
    assert.equal(pass + partial + unproven, total, `${label}: PASS+PARTIAL+UNPROVEN (${pass}+${partial}+${unproven}) != total ${total}`);
    assert.equal(total, 50, `${label}: expected the 50 criteria of #165`);
  }

  // 3. no fabricated PASS rows in the committed matrix.
  const rows = committed.split("\n").filter((l) => /^\| \[\d+\]\(https:\/\/github\.com\/GumbyEnder\/agent-relay\/issues\/\d+\) \|/.test(l));
  const passRows = rows.filter((l) => l.includes("| **PASS** |"));
  assert.ok(passRows.length > 0, "committed matrix has no PASS rows at all — suspicious");
  for (const row of passRows) {
    const issue = row.match(/\| \[(\d+)\]/)[1];
    assert.ok(!row.includes("_no asserting test_"), `PASS row #${issue} carries the _no asserting test_ placeholder — fabricated PASS`);
    const cited = [...row.matchAll(/`(scripts\/[^`:]+):\d+`/g)].map((m) => m[1]);
    assert.ok(cited.length > 0, `PASS row #${issue} cites no test file at all — fabricated PASS`);
    for (const file of cited) {
      assert.ok(existsSync(join(ROOT, file)), `PASS row #${issue} cites ${file}, which does not exist on disk — fabricated PASS`);
    }
  }

  // 4. regeneration with the pinned base reproduces the committed matrix.
  assert.equal(regenerated, committed,
    "regenerated matrix differs from the committed one — regenerate docs/acceptance/BZ-P04-MATRIX.md with the same --base");

  // 5. the pinned base is a real ancestor of HEAD (the header names a commit
  //    that exists in this repository's history, not a stray branch tip).
  const anc = spawnSync("git", ["merge-base", "--is-ancestor", BASE, "HEAD"], { cwd: ROOT, encoding: "utf8" });
  assert.equal(anc.status, 0, `pinned base ${BASE} is not an ancestor of HEAD`);
  assert.ok(committed.includes(BASE), "committed matrix header does not name the pinned base");

  console.log(`PASS BZ-P04 matrix honesty: ${passRows.length} PASS rows all cite real tests; counts ${rows.length}=total; regeneration with --base ${BASE.slice(0, 8)} is byte-identical; base is an ancestor of HEAD`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}