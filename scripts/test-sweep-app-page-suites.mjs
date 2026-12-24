// node scripts/test-sweep-app-page-suites.mjs
// The app's own page tests that need no browser, Electron, database or network, run with the
// others: its Settings window, its Planner, the Library's CSV preview and the View menu.
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const suites = [
  "test-desktop-settings-controls", "test-desktop-settings-focus", "test-desktop-settings-provider-status", "test-desktop-settings-save",
  "test-desktop-update-feedback", "test-desktop-mic-privacy", "test-desktop-library-csv", "test-desktop-plan-dates",
  "test-local-planner", "test-desktop-zoom",
];
let failed = 0;
for (const name of suites) {
  const r = spawnSync(process.execPath, [fileURLToPath(new URL(`./${name}.mjs`, import.meta.url))], { encoding: "utf8", timeout: 60_000 });
  const ok = r.status === 0;
  if (!ok) failed++;
  console.log(`${ok ? "✓" : "✗"} ${name}`);
  if (!ok) console.error((r.stdout + r.stderr).slice(-6000));
}
if (failed) { console.error(`${failed} of ${suites.length} failed`); process.exit(1); }
console.log(`app pages: ${suites.length} suites passed`);
