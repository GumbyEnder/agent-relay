/**
 * The auto-update on/off decision, as a pure function.
 *
 * Extracted from `installUpdater()` in main.mjs so the decision is testable
 * without Electron (scripts/test-desktop-autoupdate-updater.mjs imports this
 * module directly — issue #289). Three rules, in order:
 *
 *   1. `BZ_DISABLE_UPDATES=1` is the kill switch: it wins over everything,
 *      including the enable flag below (air-gapped installs stay air-gapped).
 *   2. An unpackaged run (`app.isPackaged === false`, i.e. `electron .` from a
 *      checkout) never checks: there is no installed copy to update, and the
 *      feed would answer "up to date" for a version that exists nowhere.
 *   3. `BZ_RUNTIME=local` marks a dev run over the local runtime. Auto-update
 *      stays OFF for those unless `BZ_ENABLE_UPDATES=1` explicitly turns it on
 *      — a dev tree must never offer to replace itself with a release build
 *      (and vice versa) out from under whoever is running it.
 *
 * No I/O, no Electron import: this file ships inside app.asar (it is listed in
 * build.files) and must load anywhere.
 */
export function updateGuard({ isPackaged, env = process.env } = {}) {
  if (env.BZ_DISABLE_UPDATES === "1") {
    return { enabled: false, reason: "disabled by BZ_DISABLE_UPDATES" };
  }
  if (!isPackaged) {
    return { enabled: false, reason: "app.isPackaged is false (running as a script, not an install)" };
  }
  if (env.BZ_RUNTIME === "local" && env.BZ_ENABLE_UPDATES !== "1") {
    return {
      enabled: false,
      reason: "BZ_RUNTIME=local dev run — auto-update is off (set BZ_ENABLE_UPDATES=1 to check anyway)",
    };
  }
  return { enabled: true, reason: null };
}