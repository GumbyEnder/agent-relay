#!/usr/bin/env node
/**
 * Auto-update wiring for the desktop shell, without Electron (issue #289).
 *
 * Two halves:
 *   1. the BEHAVIOUR — `desktop/update-guard.mjs` is the pure decision function
 *      main.mjs consults before it ever touches electron-updater. Packed
 *      installs update; unpackaged dev runs and BZ_RUNTIME=local runs do not,
 *      unless BZ_ENABLE_UPDATES=1 says otherwise; BZ_DISABLE_UPDATES=1 is a
 *      kill switch that wins over everything.
 *   2. the WIRING — source pins on main.mjs, desktop/package.json,
 *      desktop/release.mjs and public/buzzy/settings.html, because a guard that
 *      nothing calls is decoration. Each pin names the defect it prevents.
 *
 *   node scripts/test-desktop-autoupdate-guard.mjs
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { updateGuard } = await import(new URL("../desktop/update-guard.mjs", import.meta.url).href);

let passed = 0;
let failed = 0;
function check(name, cond) {
  if (cond) {
    passed++;
    console.log(`✓ ${name}`);
  } else {
    failed++;
    console.error(`✗ ${name}`);
  }
}

/* ── 1. Behaviour: the guard's decision table ───────────────────────────── */
const env = (o) => ({ ...o });

{
  const g = updateGuard({ isPackaged: true, env: env({}) });
  check("packaged install, no env: updates ON", g.enabled === true && g.reason === null);
}
{
  const g = updateGuard({ isPackaged: false, env: env({}) });
  check("unpackaged dev run: updates OFF", g.enabled === false && /isPackaged/.test(g.reason ?? ""));
}
{
  const g = updateGuard({ isPackaged: true, env: env({ BZ_RUNTIME: "local" }) });
  check("BZ_RUNTIME=local dev run: updates OFF unless flagged", g.enabled === false && /BZ_RUNTIME=local/.test(g.reason ?? ""));
}
{
  const g = updateGuard({ isPackaged: true, env: env({ BZ_RUNTIME: "local", BZ_ENABLE_UPDATES: "1" }) });
  check("BZ_RUNTIME=local + BZ_ENABLE_UPDATES=1: updates ON", g.enabled === true);
}
{
  const g = updateGuard({ isPackaged: true, env: env({ BZ_DISABLE_UPDATES: "1" }) });
  check("BZ_DISABLE_UPDATES=1: updates OFF", g.enabled === false && /BZ_DISABLE_UPDATES/.test(g.reason ?? ""));
}
{
  // The kill switch must win over the enable flag — an air-gapped install that
  // also happens to carry BZ_ENABLE_UPDATES=1 (e.g. copied dev env) stays off.
  const g = updateGuard({
    isPackaged: true,
    env: env({ BZ_DISABLE_UPDATES: "1", BZ_ENABLE_UPDATES: "1", BZ_RUNTIME: "local" }),
  });
  check("BZ_DISABLE_UPDATES=1 wins over BZ_ENABLE_UPDATES=1", g.enabled === false);
}
{
  const g = updateGuard({ isPackaged: false, env: env({ BZ_ENABLE_UPDATES: "1" }) });
  check("unpackaged still OFF even with BZ_ENABLE_UPDATES=1 (nothing installed to update)", g.enabled === false);
}
{
  // A guard that returns undefined.enabled would silently disable updates in
  // production — the shape itself is part of the contract.
  const g = updateGuard({ isPackaged: true, env: env({}) });
  check("guard returns { enabled, reason } shape", typeof g.enabled === "boolean" && (g.reason === null || typeof g.reason === "string"));
}

/* ── 2. Wiring pins ─────────────────────────────────────────────────────── */
const read = (p) => readFileSync(new URL(p, import.meta.url), "utf8");
const mainSrc = read("../desktop/main.mjs");
const pkg = JSON.parse(read("../desktop/package.json"));
const releaseSrc = read("../desktop/release.mjs");
const settingsSrc = read("../public/buzzy/settings.html");

// main.mjs
check("main.mjs imports updateGuard", /import \{[^}]*updateGuard[^}]*\} from "\.\/update-guard\.mjs"/.test(mainSrc));
check("main.mjs consults the guard before installing the updater", /updateGuard\(\{ isPackaged: app\.isPackaged \}\)/.test(mainSrc));
check("main.mjs checks for updates on boot (non-blocking, after the window)", /installUpdater\(\)\.then/.test(mainSrc));
check("main.mjs never auto-downloads (owner decides)", /updater\.autoDownload = false/.test(mainSrc));
check("main.mjs never installs a downloaded update on quit (explicit button only, #785/#840/#962)", /updater\.autoInstallOnAppQuit = false/.test(mainSrc));
check("main.mjs install handler is restart-applied (quitAndInstall)", /quitAndInstall\(false, true\)/.test(mainSrc));
check("main.mjs has a manual 'Check for Updates…' menu entry", /label: "Check for Updates…"/.test(mainSrc));
check("main.mjs manual entry asks before downloading (never a surprise)", /buttons: \["Download", "Later"\]/.test(mainSrc));
check("main.mjs answers update status even when the updater is unavailable", /beezilla:update:status/.test(mainSrc) && /beezilla:update:check/.test(mainSrc));
check("main.mjs feed follows the repo convention (generic provider, overridable)", /setFeedURL\(\{ provider: "generic"/.test(mainSrc) && /BZ_UPDATE_FEED_URL/.test(mainSrc));

// desktop/package.json
check("desktop package.json depends on electron-updater", Boolean(pkg.dependencies?.["electron-updater"]));
check("publish config is the generic provider on the desktop-channel release",
  pkg.build?.publish?.[0]?.provider === "generic" &&
  /releases\/download\/desktop-channel/.test(pkg.build?.publish?.[0]?.url ?? ""));
check("update-guard.mjs ships inside app.asar (build.files)", (pkg.build?.files ?? []).includes("update-guard.mjs"));

// release.mjs — the feed must land with the artifacts, manifest LAST
check("release.mjs refuses to publish without latest.yml", /refusing: \$\{manifest\} does not exist/.test(releaseSrc));
check("release.mjs uploads the manifest to the channel feed", /"release", "upload", CHANNEL_TAG, manifest, "--clobber"/.test(releaseSrc));
check("release.mjs verifies the feed resolves to this version (what an install does)",
  /FEED_URL}/.test(releaseSrc) && /latest\.yml does not announce/.test(releaseSrc));
const manifestIdx = releaseSrc.lastIndexOf('run("gh", ["release", "upload", CHANNEL_TAG, manifest');
const payloadIdx = releaseSrc.lastIndexOf('run("gh", ["release", "upload", CHANNEL_TAG, ...payload');
check("release.mjs uploads the manifest AFTER the installer bytes (feed-order rule)", manifestIdx > payloadIdx && payloadIdx > 0);

// settings.html — the in-app entry point
check("settings.html has a manual check button", /id="update-check"/.test(settingsSrc));
check("settings.html has restart-and-install for a downloaded update", /id="update-install"/.test(settingsSrc));

if (failed) {
  console.error(`\n${failed}/${passed + failed} auto-update checks FAILED`);
  process.exit(1);
}
console.log(`\n${passed}/${passed + failed} auto-update checks passed`);