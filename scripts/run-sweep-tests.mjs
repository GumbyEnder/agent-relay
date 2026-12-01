#!/usr/bin/env node
// Runs every scripts/test-sweep-*.ts / *.mjs: the regression tests from the 2026-12-01 BeeZilla
// bug sweep. One step at the end of test:ci runs them all, so the sweep's parallel pull requests
// add test files without each editing the long test:ci line (identical edits merge cleanly).
import { readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(dir).filter((f) => /^test-sweep-.+\.(ts|mjs)$/.test(f)).sort();
if (!files.length) {
  console.error("FAIL no scripts/test-sweep-* files found");
  process.exit(1);
}
let failed = 0;
for (const f of files) {
  const file = join(dir, f);
  console.log(`\n▶ ${f}`);
  const r = f.endsWith(".ts")
    ? spawnSync("npx", ["tsx", file], { stdio: "inherit", env: process.env })
    : spawnSync(process.execPath, [file], { stdio: "inherit", env: process.env });
  if (r.status !== 0) {
    failed++;
    console.error(`✗ ${f} (exit ${r.status ?? r.signal})`);
  }
}
console.log(`\nsweep tests: ${files.length - failed}/${files.length} passed`);
process.exit(failed ? 1 : 0);
