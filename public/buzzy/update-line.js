/**
 * The one sentence Settings → Troubleshooting shows about versions.
 *
 * "Which version am I on, and is there a newer one?" has four honest answers:
 *
 *   BeeZilla 0.3.7 - update available: 0.3.8
 *   BeeZilla 0.3.7 - 0.3.8 ready to install
 *   BeeZilla 0.3.7 - up to date
 *   BeeZilla 0.3.7 - update check unavailable
 *
 * "Unavailable" is not a failure of the app: it is what the line says while the
 * feed has not answered (a fresh launch, a build with updates compiled out, or
 * an error from electron-updater). "Up to date" is what it says once a check
 * HAS answered and nothing newer was found — main.mjs stamps that moment as
 * `checkedAt` alongside `available: null`, so checkedAt (not a missing
 * availableVersion) is what separates the two. The caller decides that — the
 * state comes from `desktop/main.mjs`, which already owns the only updater
 * instance; this file performs no I/O and never asks the network.
 *
 * Loaded by settings.html as a classic script, and imported by
 * scripts/test-desktop-update-line.ts under tsx. The globalThis assignment with
 * no import/export statements is what lets the same file be both.
 */
(function (root) {
  /** [major, minor, patch] from a semver string, or null when it is not one. */
  function core(version) {
    const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? "").trim());
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
  }

  function isNewer(available, installed) {
    const a = core(available);
    const b = core(installed);
    // A feed that answers with something unparseable is still different from
    // us; treating it as newer is the honest read, since we cannot order it.
    if (!a || !b) return String(available) !== String(installed);
    for (let i = 0; i < 3; i++) {
      if (a[i] !== b[i]) return a[i] > b[i];
    }
    // Same core number: a prerelease of our own version is not an update.
    return false;
  }

  /**
   * @param {{installedVersion: string|null, availableVersion: string|null, downloaded: string|null, checkedAt: number|null, error: string|null}} state
   * @returns {string}
   */
  function updateLine(state) {
    const installed = state && state.installedVersion ? String(state.installedVersion) : "?";
    const prefix = `BeeZilla ${installed} - `;
    // A completed download is a local fact — a feed error after it does not
    // uninstall the file, so it outranks the error line (the install button
    // is showing either way).
    if (state && state.downloaded) return `${prefix}${state.downloaded} ready to install`;
    // The feed's error and its silence read identically to a person: no answer.
    if (state && state.error) return `${prefix}update check unavailable`;
    if (state && state.availableVersion) {
      return isNewer(state.availableVersion, installed)
        ? `${prefix}update available: ${state.availableVersion}`
        : `${prefix}up to date`;
    }
    // 16345 (review of #756): main.mjs on update-not-available stamps
    // checkedAt next to available: null — that stamp, not a phantom
    // availableVersion, is what makes "up to date" reachable in the real
    // app. No stamp and no answer yet: the check has not said anything.
    if (state && state.checkedAt) return `${prefix}up to date`;
    return `${prefix}update check unavailable`;
  }

  root.BeeZillaUpdateLine = { updateLine };
})(typeof globalThis !== "undefined" ? globalThis : this);
