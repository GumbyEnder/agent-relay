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

/**
 * The updater's state transitions, as a pure function over
 * { available, downloaded, downloading, error, checkedAt } — the same shape
 * main.mjs publishes over `beezilla:update:status`.
 *
 * Extracted so the "stale error" bug can never come back: before this, each
 * event listener patched updateState by hand, and `update-not-available`
 * never cleared `error` — one failed check (a DNS blip, the 25 s timeout)
 * ghosted "update check unavailable" over every LATER clean answer, until
 * something happened to fail again. Errors also survived across check
 * attempts, so a manual retry that succeeded still reported the old failure.
 *
 * The rules, in one place:
 *   - starting a check clears the previous error (a new answer is coming);
 *   - a definitive answer (available / not-available / downloaded) clears it;
 *   - only a NEW error sets it.
 *
 * No I/O, no Electron import: like updateGuard above, this ships inside
 * app.asar and the hermetic tests import it directly.
 */
export function applyUpdateEvent(state, event, value) {
  switch (event) {
    case "check-started":
      return { ...state, error: null };
    case "update-available":
      return { ...state, available: value ?? null, error: null };
    case "update-not-available":
      return { ...state, available: null, error: null, checkedAt: value ?? Date.now() };
    case "download-progress":
      return { ...state, downloading: Math.round(value ?? 0) };
    case "update-downloaded":
      return { ...state, downloaded: value ?? null, downloading: null, error: null };
    case "error":
      return { ...state, error: value instanceof Error ? value.message : String(value ?? "unknown update error") };
    default:
      return state;
  }
}
/**
 * What the manual "Check for Updates…" menu must show for THIS attempt.
 * `ok` is checkForUpdatesTracked's boolean for the current check — NOT just
 * updateState.error / updateState.available, because an earlier boot check
 * may have left `available` set (and a failed retry deliberately keeps it).
 * Priority: a failed current check ALWAYS wins over a stale available version.
 */
export function manualCheckOutcome(ok, state) {
  if (!ok || state?.error) return "error";
  if (state?.available) return "available";
  return "up-to-date";
}
