// Bug sweep 2026-12-01: two existing guard tests that test:ci did not run (found by the sweep).
// They run here, through the sweep runner, so this pull request does not edit the test:ci line.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const dir = dirname(fileURLToPath(import.meta.url));
let failed = 0;
for (const t of ["test-money-check.ts", "test-promise-check.ts"]) {
  const r = spawnSync("npx", ["tsx", join(dir, t)], { stdio: "inherit", env: process.env });
  if (r.status !== 0) { failed++; console.error(`✗ ${t}`); }
}
process.exit(failed ? 1 : 0);
