/**
 * The updater's state machine (#969 review fixes), hermetic.
 *
 * What this pins BEHAVIOURALLY — applyUpdateEvent is the single doorway every
 * updater event and every "check now" path goes through:
 *   1. a stale error dies when a new check starts (manual retry reports
 *      THIS attempt, not the one before it);
 *   2. a clean answer (available / not-available / downloaded) kills a stale
 *      error — previously `update-not-available` stamped checkedAt and left
 *      `error` behind, so one failed check ghosted "update check unavailable"
 *      over every later clean answer, forever;
 *   3. only a NEW error sets error, and it keeps the rest of the state.
 *
 * And WIRING — the same failure mode as always: the function can be perfect
 * while main.mjs never calls it. Every updater listener, the boot check, the
 * manual menu entry (failure dialog AND download rejection), and both IPC
 * handlers are pinned against desktop/main.mjs source.
 *
 * Run: node scripts/test-sweep-desktop-update-state.mjs
 */
import { readFileSync } from "node:fs";
// Pure module — safe to import from scripts/ (no I/O, no Electron import).
import { applyUpdateEvent, manualCheckOutcome } from "../desktop/update-guard.mjs";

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
const base = { available: null, downloaded: null, downloading: null, error: null, checkedAt: null };

/* ── 1. applyUpdateEvent behaviour ──────────────────────────────────────── */
{
  const stale = { ...base, error: "net::ERR_NAME_NOT_RESOLVED" };
  check(
    "check-started clears the previous error (manual retry answers for itself)",
    applyUpdateEvent(stale, "check-started").error === null,
  );
  check(
    "check-started keeps a stale `available` until the answer lands",
    applyUpdateEvent({ ...base, available: "0.3.8" }, "check-started").available === "0.3.8",
  );
}
{
  const stale = { ...base, error: "no answer within 25 s" };
  const clean = applyUpdateEvent(stale, "update-not-available", 1797286279000);
  check(
    "update-not-available CLEARS a stale error (the forever-ghost bug)",
    clean.error === null && clean.checkedAt === 1797286279000 && clean.available === null,
  );
}
{
  const clean = applyUpdateEvent({ ...base, error: "old" }, "update-available", "0.3.8");
  check("update-available clears a stale error and records the version", clean.error === null && clean.available === "0.3.8");
}
{
  const clean = applyUpdateEvent({ ...base, error: "old", downloading: 42 }, "update-downloaded", "0.3.8");
  check(
    "update-downloaded clears error and downloading, pins the file on disk",
    clean.error === null && clean.downloading === null && clean.downloaded === "0.3.8",
  );
}
{
  const failedCheck = applyUpdateEvent({ ...base, available: "0.3.8", checkedAt: 1 }, "error", "feed 404");
  check(
    "a NEW error is recorded without wiping the rest of the state",
    failedCheck.error === "feed 404" && failedCheck.available === "0.3.8" && failedCheck.checkedAt === 1,
  );
}
{
  const prog = applyUpdateEvent(base, "download-progress", 41.6);
  check("download-progress rounds the percent", prog.downloading === 42);
}
{
  const err = applyUpdateEvent(base, "error", new Error("boom"));
  check("error accepts an Error instance, stores its message", err.error === "boom");
}
{
  const unknown = applyUpdateEvent({ ...base, error: "x" }, "not-a-real-event", 1);
  check("unknown events are ignored (state untouched)", unknown.error === "x");
}

{
  // The exact #969 review reproduction: boot check found 0.3.8, then the manual
  // retry fails. State still carries available="0.3.8"; the menu must show the
  // failure, never offer the stale version.
  const bootFound = applyUpdateEvent(base, "update-available", "0.3.8");
  const afterRetry = applyUpdateEvent(applyUpdateEvent(bootFound, "check-started"), "error", "feed 404");
  check("boot found an update, failed manual check: state still holds available (the trap setup)",
    afterRetry.available === "0.3.8" && afterRetry.error === "feed 404");
  check("manualCheckOutcome picks FAILURE over a stale available version when this check failed",
    manualCheckOutcome(false, afterRetry) === "error");
  check("manualCheckOutcome also picks failure when error is set on an ok-flagged result",
    manualCheckOutcome(true, afterRetry) === "error");
  check("manualCheckOutcome offers available when THIS check succeeded and found one",
    manualCheckOutcome(true, bootFound) === "available");
  check("manualCheckOutcome says up-to-date on a clean no-update answer",
    manualCheckOutcome(true, applyUpdateEvent(bootFound, "update-not-available", 123)) === "up-to-date");
}

/* ── 2. Wiring pins — main.mjs must actually USE the machine ────────────── */
const mainSrc = readFileSync(new URL("../desktop/main.mjs", import.meta.url), "utf8");
check("main.mjs imports applyUpdateEvent", /applyUpdateEvent/.test(mainSrc) && /from "\.\/update-guard\.mjs"/.test(mainSrc));
// #962/#20226 epoch model (merged with #969): check-phase listeners log only and
// runDesktopUpdateCheck's own epoch-guarded result is the sole writer of
// available/checkedAt; download listeners own downloading/downloaded state.
const evSlice = mainSrc.slice(mainSrc.indexOf("function installUpdateEvents(updater)"));
check(
  "all five updater listeners are wired in installUpdateEvents",
  evSlice.includes('updater.on("update-available"') &&
    evSlice.includes('updater.on("update-not-available"') &&
    evSlice.includes('updater.on("download-progress"') &&
    evSlice.includes('updater.on("update-downloaded"') &&
    evSlice.includes('updater.on("error"'),
);
check(
  "superseded checks never overwrite newer state (epoch guard on success AND failure)",
  (mainSrc.match(/if \(epoch !== updateCheckEpoch\) return;/g) ?? []).length >= 2 &&
    mainSrc.indexOf("if (epoch !== updateCheckEpoch) return;") < mainSrc.indexOf("updateState = { ...updateState, available, checkedAt:"),
);
check(
  "a failed check clears stale available and marks error state (never leaves stale update offered)",
  /updateState = \{ \.\.\.updateState, available: null, checkedAt: null, error: "Could not check for updates\. Try again\." \}/.test(mainSrc),
);
check(
  "manual menu entry answers a FAILED check with a dialog (was: silent)",
  /message: "Could not check for updates\."/.test(mainSrc),
);
check(
  "manual menu branches on manualCheckOutcome(checkOk, updateState) BEFORE updateState.available",
  /const checkOk = await checkForUpdatesTracked\(updaterRef\);[\s\S]{0,500}?const outcome = manualCheckOutcome\(checkOk, updateState\);[\s\S]{0,200}?if \(outcome === "available"\)[\s\S]{0,2000}?else if \(outcome === "error"\)/.test(mainSrc),
);
check(
  "manual menu download path catches downloadUpdate rejection and says so",
  /downloadUpdate\(\)\.catch/.test(mainSrc) && /message: "The update download failed\."/.test(mainSrc),
);
check(
  "IPC check handler goes through the tracked doorway",
  /beezilla:update:check[\s\S]{0,200}?checkForUpdatesTracked/.test(mainSrc),
);
check(
  "IPC download handler returns the failure instead of rejecting",
  /beezilla:update:download[\s\S]{0,700}?ok: false, error: msg/.test(mainSrc),
);
check(
  "checkForUpdatesTracked clears old error BEFORE the check runs",
  /async function checkForUpdatesTracked\(updater\) \{\s*updateState = applyUpdateEvent\(updateState, "check-started"\);/.test(mainSrc),
);

if (failed) {
  console.error(`\n${failed}/${passed + failed} update-state checks FAILED`);
  process.exit(1);
}
console.log(`\n${passed}/${passed + failed} update-state checks passed`);
