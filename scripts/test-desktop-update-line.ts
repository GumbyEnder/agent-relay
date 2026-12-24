/**
 * The Settings → Troubleshooting version line, without Electron.
 *
 * Importing the page's own module (public/buzzy/update-line.js) — not a copy —
 * is the point: the string the desktop app shows and the string asserted here
 * come from one pure function. The updater's state is passed in exactly as
 * `desktop/main.mjs` publishes it over `beezilla:update:status`
 * ({ version, available, downloaded, downloading, error, checkedAt }), so no
 * check and no network happen here.
 *
 *   npx tsx scripts/test-desktop-update-line.ts
 *
 * The 16345 review of #756 proved the defect was the WIRING, not the function:
 * main.mjs answers a finished check with { available: null, checkedAt } and
 * the page never passed checkedAt, so "up to date" was unreachable in the real
 * app and every current install (0.3.7 is newest) read "update check
 * unavailable". The real-state cases below are pinned first, and the last
 * three checks pin the wiring itself: settings.html passes checkedAt and
 * downloaded, and main.mjs stamps checkedAt when a check finishes.
 *
 * Slack in Windows 0.3.7 → 0.3.8 cannot be observed from this Linux box; this
 * test proves the mapping from updater state to sentence, not an installation.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const moduleHref = new URL("../public/buzzy/update-line.js", import.meta.url).href;
// The page loads it as a classic script, so it publishes itself on globalThis;
// importing it here runs that same assignment and nothing else.
await import(moduleHref);
const loaded = (globalThis as typeof globalThis & {
  BeeZillaUpdateLine: {
    updateLine: (state: {
      installedVersion: string | null;
      availableVersion: string | null;
      downloaded: string | null;
      checkedAt: number | null;
      error: string | null;
    }) => string;
  };
}).BeeZillaUpdateLine;
const updateLine = loaded.updateLine;

let passed = 0;
let failed = 0;
function case2(name: string, state: Parameters<typeof updateLine>[0], want: string) {
  const got = updateLine(state);
  if (got !== want) {
    console.error(`✗ ${name}\n    want: ${want}\n    got:  ${got}`);
    failed++;
    return;
  }
  passed++;
  console.log(`✓ ${name}: ${got}`);
}

// ── The states main.mjs actually emits (desktop/main.mjs, pinned) ─────────
// a finished check with nothing newer: { available: null, checkedAt: Date.now() }
case2(
  "checked, up to date (main's real state after a check)",
  { installedVersion: "0.3.7", availableVersion: null, downloaded: null, checkedAt: 1797286279000, error: null },
  "BeeZilla 0.3.7 - up to date",
);
// Fresh launch: updateState before any event — nothing checked yet.
case2(
  "fresh launch (nothing answered yet)",
  { installedVersion: "0.3.7", availableVersion: null, downloaded: null, checkedAt: null, error: null },
  "BeeZilla 0.3.7 - update check unavailable",
);
// a finished check with something newer: { available: <v>, checkedAt, error: null }
case2(
  "update available (main's real update-available state)",
  { installedVersion: "0.3.7", availableVersion: "0.3.8", downloaded: null, checkedAt: null, error: null },
  "BeeZilla 0.3.7 - update available: 0.3.8",
);
// update-downloaded: { downloaded: <v> } — a local fact that outranks the feed.
case2(
  "downloaded, waiting for the owner to press install",
  { installedVersion: "0.3.7", availableVersion: "0.3.8", downloaded: "0.3.8", checkedAt: 1797286279000, error: null },
  "BeeZilla 0.3.7 - 0.3.8 ready to install",
);
case2(
  "downloaded wins over a later feed error (the file is on disk)",
  { installedVersion: "0.3.7", availableVersion: null, downloaded: "0.3.8", checkedAt: 1797286279000, error: "net::ERR_NAME_NOT_RESOLVED" },
  "BeeZilla 0.3.7 - 0.3.8 ready to install",
);
// error: { error: <message> }
case2(
  "error set",
  { installedVersion: "0.3.7", availableVersion: null, downloaded: null, checkedAt: null, error: "net::ERR_NAME_NOT_RESOLVED" },
  "BeeZilla 0.3.7 - update check unavailable",
);
case2(
  "error wins over a stale available",
  { installedVersion: "0.3.7", availableVersion: "0.3.8", downloaded: null, checkedAt: null, error: "no answer within 25 s" },
  "BeeZilla 0.3.7 - update check unavailable",
);

// ── Function coverage: states main never emits today, so no install can ───
// regress silently if the updater's emission shape ever changes.
case2(
  "available equal (feed answers our own version)",
  { installedVersion: "0.3.7", availableVersion: "0.3.7", downloaded: null, checkedAt: null, error: null },
  "BeeZilla 0.3.7 - up to date",
);
case2(
  "available older (feed answers an older version)",
  { installedVersion: "0.3.7", availableVersion: "0.3.6", downloaded: null, checkedAt: null, error: null },
  "BeeZilla 0.3.7 - up to date",
);
case2(
  "major bump",
  { installedVersion: "0.9.9", availableVersion: "1.0.0", downloaded: null, checkedAt: null, error: null },
  "BeeZilla 0.9.9 - update available: 1.0.0",
);
case2(
  "no installed version yet",
  { installedVersion: null, availableVersion: null, downloaded: null, checkedAt: null, error: null },
  "BeeZilla ? - update check unavailable",
);

// ── The wiring pins (16345: the defect was here, not in the function) ──────
const settingsSource = readFileSync(new URL("../public/buzzy/settings.html", import.meta.url), "utf8");
function pin(name: string, cond: unknown) {
  if (!cond) {
    console.error(`✗ ${name}`);
    failed++;
    return;
  }
  passed++;
  console.log(`✓ ${name}`);
}
pin(
  "settings.html passes checkedAt to updateLine (the 16345 defect was exactly this)",
  /checkedAt:\s*state\.checkedAt\s*\?\?\s*null/.test(settingsSource),
);
pin(
  "settings.html passes downloaded to updateLine (ready-to-install is on the line again)",
  /downloaded:\s*state\.downloaded\s*\?\?\s*null/.test(settingsSource),
);
const mainSource = readFileSync(new URL("../desktop/main.mjs", import.meta.url), "utf8");
pin(
  "main.mjs stamps checkedAt on every finished check, a newer version or not (producer and consumer agree)",
  /updateState, available, checkedAt:\s*Date\.now\(\), error: null/.test(mainSource),
);

// ── The legs of #289 that ship beside the sentence (pinned, not re-proven) ──
pin(
  "settings.html loads update-line.js before its inline script (the module must exist at paint time)",
  /<script src="\/buzzy\/update-line\.js"><\/script>\s*<script>/.test(settingsSource),
);
pin(
  "main.mjs never auto-downloads (autoDownload = false — the owner presses Download)",
  /updater\.autoDownload\s*=\s*false/.test(mainSource),
);
pin(
  "install is a button action: beezilla:update:install is the only quitAndInstall caller (autoInstallOnAppQuit=false: closing the app installs nothing)",
  /beezilla:update:install[\s\S]{0,400}quitAndInstall/.test(mainSource) && /updater\.autoInstallOnAppQuit\s*=\s*false/.test(mainSource),
);
pin(
  "main.mjs gates the prerelease channel on BZ_UPDATE_PRERELEASE, off by default (issue #289)",
  /updater\.allowPrerelease\s*=\s*process\.env\.BZ_UPDATE_PRERELEASE\s*===\s*"1"/.test(mainSource),
);
pin(
  "main.mjs keeps the update payload under the app data root, never the install dir (#289)",
  /Object\.defineProperty\(updater\.app,\s*"baseCachePath"/.test(mainSource) &&
    /const payloadRoot = dirname\(supervisor\.dataDir\)/.test(mainSource),
);
const preloadSource = readFileSync(new URL("../desktop/preload.cjs", import.meta.url), "utf8");
pin(
  "preload.cjs bridges updates.{status,check,download,install} to the page",
  /updates:\s*\{[\s\S]*?status[\s\S]*?check[\s\S]*?download[\s\S]*?install[\s\S]*?\}/.test(preloadSource),
);
const pkg = JSON.parse(readFileSync(new URL("../desktop/package.json", import.meta.url), "utf8"));
pin(
  "desktop/package.json depends on electron-updater and publishes a generic feed",
  Boolean(pkg.dependencies?.["electron-updater"]) &&
    Array.isArray(pkg.build?.publish) &&
    pkg.build.publish.some((p: { provider?: string; url?: string }) => p.provider === "generic" && /releases\/download\/desktop-channel/.test(p.url ?? "")),
);
const releaseSource = readFileSync(new URL("../desktop/release.mjs", import.meta.url), "utf8");
pin(
  "release.mjs publishes latest.yml to the desktop-channel feed, manifest last",
  /CHANNEL_TAG\s*=\s*"desktop-channel"/.test(releaseSource) &&
    /upload[\s\S]*CHANNEL_TAG,\s*manifest,\s*"--clobber"/.test(releaseSource),
);

// The module must not reach for anything at load time — that is what keeps it
// usable from a plain page and a plain test alike.
const exported = Object.keys(loaded);
if (exported.join(",") !== "updateLine") {
  console.error(`✗ unexpected exports: ${exported.join(", ")}`);
  failed++;
} else {
  passed++;
  console.log("✓ module exports exactly updateLine");
}

if (failed) {
  console.error(`\n${failed}/${passed + failed} update-line checks failed`);
  process.exit(1);
}
console.log(`\n${passed}/${passed + failed} update-line checks passed`);
console.log(`module: ${fileURLToPath(moduleHref)}`);
