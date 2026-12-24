#!/usr/bin/env node
// Runs every scripts/test-sweep-*.ts / *.mjs: the regression tests from the 2026-12-01 BeeZilla
// bug sweep. One step at the end of test:ci runs them all, so the sweep's parallel pull requests
// add test files without each editing the long test:ci line (identical edits merge cleanly).
import { readdirSync } from "node:fs";
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));
const files = readdirSync(dir).filter((f) => /^test-sweep-.+\.(ts|mjs)$/.test(f)).sort();
if (!files.length) {
  console.error("FAIL no scripts/test-sweep-* files found");
  process.exit(1);
}
// Some at a time: one after another they took half of the check's hour (three hundred of them, most with a database of their own).
// Each has its own process and says its piece whole. A few measure how long something takes, and beside others that comes out
// longer: so whatever fails is run once more, alone, and that is what counts. SWEEP_AT_ONCE=1 runs them one by one.
const AT_ONCE = Math.max(1, Number(process.env.SWEEP_AT_ONCE) || Math.min(4, availableParallelism() - 1));
const run = (f) => new Promise((done) => {
  const file = join(dir, f), started = Date.now();
  const p = f.endsWith(".ts") ? spawn("npx", ["tsx", file], { env: process.env }) : spawn(process.execPath, [file], { env: process.env });
  const said = [];
  p.stdout.on("data", (d) => said.push(d));
  p.stderr.on("data", (d) => said.push(d));
  const end = (how) => { const s = Math.round((Date.now() - started) / 1000); console.log(`\n▶ ${f}${s >= 20 ? ` (${s} s)` : ""}\n${Buffer.concat(said)}`); done(how === 0 ? null : String(how)); };
  p.on("error", (e) => end(e.message));
  p.on("close", (code, signal) => end(code ?? signal));
});
const waiting = [...files], again = [];
await Promise.all(Array.from({ length: AT_ONCE }, async () => {
  for (let f = waiting.shift(); f; f = waiting.shift()) if (await run(f)) again.push(f);
}));
let failed = 0;
for (const f of AT_ONCE > 1 ? again.sort() : []) {
  console.log(`\n↻ ${f} failed beside others: once more, alone`);
  const how = await run(f);
  if (how) { failed++; console.error(`✗ ${f} (exit ${how})`); }
}
if (AT_ONCE === 1) { failed = again.length; for (const f of again) console.error(`✗ ${f}`); }
console.log(`\nsweep tests: ${files.length - failed}/${files.length} passed`);
process.exit(failed ? 1 : 0);
