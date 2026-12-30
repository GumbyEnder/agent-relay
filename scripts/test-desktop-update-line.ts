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
 * downloaded, and main.mjs stamps checkedAt on its own check result (#20226 —
 * the check-phase events only log).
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
// the check's own up-to-date result: { available: null, checkedAt: Date.now() }
// (#20226 — each check's result owns the state; the events only log)
case2(
  "checked, up to date (main's real up-to-date result state)",
  { installedVersion: "0.3.7", availableVersion: null, downloaded: null, checkedAt: 1797286279000, error: null },
  "BeeZilla 0.3.7 - up to date",
);
// Fresh launch: updateState before any event — nothing checked yet.
case2(
  "fresh launch (nothing answered yet)",
  { installedVersion: "0.3.7", availableVersion: null, downloaded: null, checkedAt: null, error: null },
  "BeeZilla 0.3.7 - update check unavailable",
);
// the check's own available result: { available: <v>, checkedAt, error: null }
// — checkedAt does not change the sentence
case2(
  "update available (main's real available result state)",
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

// ── Issue #289's acceptance scenario, verbatim ─────────────────────────────
// "With 0.2.12 installed and 0.2.13 published, launching the app shows
// '0.2.13 available'". The scenario's exact numbers, so the acceptance line
// itself is machine-checked and not just an analogue at 0.3.7 → 0.3.8.
case2(
  "#289 acceptance: 0.2.12 installed, feed answers 0.2.13 → '0.2.13 available'",
  { installedVersion: "0.2.12", availableVersion: "0.2.13", downloaded: null, checkedAt: null, error: null },
  "BeeZilla 0.2.12 - update available: 0.2.13",
);
// …and after the owner presses Download, the same pair reads as ready.
case2(
  "#289 acceptance: 0.2.13 downloaded → ready to install over 0.2.12",
  { installedVersion: "0.2.12", availableVersion: "0.2.13", downloaded: "0.2.13", checkedAt: null, error: null },
  "BeeZilla 0.2.12 - 0.2.13 ready to install",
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
  "main.mjs stamps checkedAt on its own check result (producer and consumer agree — #20226: the events only log)",
  /available,\s*checkedAt:\s*Date\.now\(\)/.test(mainSource),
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
  "install is a button action: beezilla:update:install is the only quitAndInstall caller and autoInstallOnAppQuit stays false (#785: an ordinary quit never installs; #289 asks for a prompt, not a silent install on quit)",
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
// #289 acceptance: "the log records both versions" — the available and
// downloaded lines each name the new version AND the installed one, so a
// support log alone tells you which pair produced the update.
pin(
  "the update log records both versions: available line names new + installed",
  /\[update\] \$\{info\?\.version\} available \(installed \$\{app\.getVersion\(\)\}\)/.test(mainSource),
);
pin(
  "the update log records both versions: downloaded line names new + installed",
  /\[update\] \$\{info\?\.version\} downloaded \(installed \$\{app\.getVersion\(\)\}\)/.test(mainSource),
);
// #289 acceptance: "installing it relaunches as 0.2.13" — isForceRunAfter
// must be true, or the owner lands back on the old version after restart.
pin(
  "quitAndInstall(false, true): the relaunch lands on the new version (#289 acceptance)",
  /quitAndInstall\(false,\s*true\)/.test(mainSource),
);
const pkg = JSON.parse(readFileSync(new URL("../desktop/package.json", import.meta.url), "utf8"));
// an update never eats the owner's data: NSIS must keep app data on uninstall
// (#289 acceptance: "data and identity intact").
pin(
  "an update never eats the owner's data: deleteAppDataOnUninstall is false (#289: data and identity intact)",
  pkg.build?.nsis?.deleteAppDataOnUninstall === false,
);
const preloadSource = readFileSync(new URL("../desktop/preload.cjs", import.meta.url), "utf8");
pin(
  "preload.cjs bridges updates.{status,check,download,install} to the page",
  /updates:\s*\{[\s\S]*?status[\s\S]*?check[\s\S]*?download[\s\S]*?install[\s\S]*?\}/.test(preloadSource),
);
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

// ── #969's honesty rules, reconciled with #962's state ownership ──────────
// The merged main.mjs keeps #962's model — each check's own result is the sole
// writer of available/checkedAt (pinned above), and the check-phase events only
// log — and layers #969 on top: the pure guard consult, the manual menu that
// says when a check FAILED, and download failures that are reported instead of
// swallowed. Main's older pin for "update-not-available stamps checkedAt in
// main.mjs" no longer describes the structure (the event only logs there; the
// check's own result stamps it), so the producer half is pinned above and the
// guard module's transition is pinned here.
const guardSource = readFileSync(new URL("../desktop/update-guard.mjs", import.meta.url), "utf8");
pin(
  "main.mjs consults the update guard before installing the updater (#969: packaged-only, BZ_DISABLE_UPDATES, BZ_RUNTIME=local off unless BZ_ENABLE_UPDATES=1)",
  /import \{[^}]*updateGuard[^}]*\} from "\.\/update-guard\.mjs"/.test(mainSource) &&
    /updateGuard\(\{ isPackaged: app\.isPackaged \}\)/.test(mainSource),
);
pin(
  "the manual 'Check for Updates…' entry exists and asks before downloading (#289/#969)",
  /label: "Check for Updates…"/.test(mainSource) && /buttons: \["Download", "Later"\]/.test(mainSource),
);
pin(
  "a failed manual check says so even after an earlier check found an update (#969)",
  /message: "Could not check for updates\."/.test(mainSource) && /manualCheckOutcome\(/.test(mainSource),
);
pin(
  "a failed download is reported, never swallowed (#969/#785)",
  /message: "The update download failed\."/.test(mainSource) && /downloadUpdate\(\)\.catch/.test(mainSource),
);
pin(
  "#962's late-event guard survives the merge: the 25 s bound and the late-epoch label are both in main.mjs",
  /no answer within 25 s/.test(mainSource) && /25_000/.test(mainSource) && /updateCheckLateEpoch/.test(mainSource),
);
pin(
  "update-guard.mjs is the pure state machine behind the guard (#969 review): a clean answer clears the stale error and stamps checkedAt",
  /"update-not-available"\s*:\s*return \{ \.\.\.state, available: null, error: null, checkedAt:/.test(guardSource),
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

// ── Behavioural: on Windows the payload root lands in %APPDATA%\BeeZilla ───
// The regex pin above only proves main.mjs uses dirname(dataDir) as the cache
// root. This proves dataDir itself is where #289's scope demands on Windows —
// %APPDATA%\BeeZilla, never the install directory — by exercising the real
// defaultDataDir() with a spoofed platform (os.platform() reads process.platform).
{
  const { win32: win32Path } = await import("node:path");
  const supervisor = await import(new URL("../desktop/supervisor.mjs", import.meta.url).href);
  const platformDesc = Object.getOwnPropertyDescriptor(process, "platform");
  const prevAppData = process.env.APPDATA;
  const prevDataDir = process.env.BZ_DATA_DIR;
  try {
    Object.defineProperty(process, "platform", { value: "win32", configurable: true, writable: true });
    process.env.APPDATA = "C:\\Users\\tester\\AppData\\Roaming";
    delete process.env.BZ_DATA_DIR;
    const dataDir: string = supervisor.defaultDataDir();
    // supervisor.mjs binds node:path's join at module load, so on this Linux
    // runner the win32 path comes back with mixed separators; normalize both.
    const payloadRoot: string = win32Path.dirname(dataDir.replaceAll("/", "\\"));
    const ok =
      payloadRoot.toLowerCase() === "c:\\users\\tester\\appdata\\roaming\\beezilla" &&
      !/program files/i.test(payloadRoot);
    if (!ok) {
      console.error(`✗ win32 payload root is not %APPDATA%\\BeeZilla: dataDir=${dataDir} payloadRoot=${payloadRoot}`);
      failed++;
    } else {
      passed++;
      console.log(`✓ win32 payload root is %APPDATA%\\BeeZilla (dataDir=${dataDir})`);
    }
  } catch (err) {
    console.error(`✗ win32 payload-root behaviour check threw: ${(err as Error)?.message ?? err}`);
    failed++;
  } finally {
    if (platformDesc) Object.defineProperty(process, "platform", platformDesc);
    if (prevAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = prevAppData;
    if (prevDataDir === undefined) delete process.env.BZ_DATA_DIR;
    else process.env.BZ_DATA_DIR = prevDataDir;
  }
}

if (failed) {
  console.error(`\n${failed}/${passed + failed} update-line checks failed`);
  process.exit(1);
}
console.log(`\n${passed}/${passed + failed} update-line checks passed`);
console.log(`module: ${fileURLToPath(moduleHref)}`);
