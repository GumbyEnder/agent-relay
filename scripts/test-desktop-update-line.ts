/**
 * The Settings → Troubleshooting version line, without Electron.
 *
 * Importing the page's own module (public/buzzy/update-line.js) — not a copy —
 * is the point: the string the desktop app shows and the string asserted here
 * come from one pure function. The updater's state is passed in exactly as
 * `desktop/main.mjs` publishes it over `beezilla:update:status`
 * ({ version, available, error }), so no check and no network happen here.
 *
 *   npx tsx scripts/test-desktop-update-line.ts
 *
 * Slack in Windows 0.3.7 → 0.3.8 cannot be observed from this Linux box; this
 * test proves the mapping from updater state to sentence, not an installation.
 */
import { fileURLToPath } from "node:url";

const moduleHref = new URL("../public/buzzy/update-line.js", import.meta.url).href;
// The page loads it as a classic script, so it publishes itself on globalThis;
// importing it here runs that same assignment and nothing else.
await import(moduleHref);
const loaded = (globalThis as typeof globalThis & {
  BeeZillaUpdateLine: {
    updateLine: (state: { installedVersion: string | null; availableVersion: string | null; error: string | null }) => string;
  };
}).BeeZillaUpdateLine;
const updateLine = loaded.updateLine;

const cases: Array<{ name: string; state: Parameters<typeof updateLine>[0]; want: string }> = [
  {
    name: "available newer",
    state: { installedVersion: "0.3.7", availableVersion: "0.3.8", error: null },
    want: "BeeZilla 0.3.7 - update available: 0.3.8",
  },
  {
    name: "available equal",
    state: { installedVersion: "0.3.7", availableVersion: "0.3.7", error: null },
    want: "BeeZilla 0.3.7 - up to date",
  },
  {
    name: "available older",
    state: { installedVersion: "0.3.7", availableVersion: "0.3.6", error: null },
    want: "BeeZilla 0.3.7 - up to date",
  },
  {
    name: "available null (feed has not answered)",
    state: { installedVersion: "0.3.7", availableVersion: null, error: null },
    want: "BeeZilla 0.3.7 - update check unavailable",
  },
  {
    name: "error set",
    state: { installedVersion: "0.3.7", availableVersion: null, error: "net::ERR_NAME_NOT_RESOLVED" },
    want: "BeeZilla 0.3.7 - update check unavailable",
  },
  {
    name: "error wins over a stale available",
    state: { installedVersion: "0.3.7", availableVersion: "0.3.8", error: "no answer within 25 s" },
    want: "BeeZilla 0.3.7 - update check unavailable",
  },
  {
    name: "no installed version yet",
    state: { installedVersion: null, availableVersion: null, error: null },
    want: "BeeZilla ? - update check unavailable",
  },
  {
    name: "major bump",
    state: { installedVersion: "0.9.9", availableVersion: "1.0.0", error: null },
    want: "BeeZilla 0.9.9 - update available: 1.0.0",
  },
];

let passed = 0;
for (const c of cases) {
  const got = updateLine(c.state);
  if (got !== c.want) {
    console.error(`✗ ${c.name}\n    want: ${c.want}\n    got:  ${got}`);
    process.exit(1);
  }
  passed++;
  console.log(`✓ ${c.name}: ${got}`);
}

// The module must not reach for anything at load time — that is what keeps it
// usable from a plain page and a plain test alike.
const exported = Object.keys(loaded);
if (exported.join(",") !== "updateLine") throw new Error(`unexpected exports: ${exported.join(", ")}`);

console.log(`\n${passed}/${cases.length} update-line cases passed`);
console.log(`module: ${fileURLToPath(moduleHref)}`);
