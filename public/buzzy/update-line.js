/**
 * The one sentence Settings → Troubleshooting shows about versions.
 *
 * "Which version am I on, and is there a newer one?" has three honest answers:
 *
 *   BeeZilla 0.3.7 - update available: 0.3.8
 *   BeeZilla 0.3.7 - update check unavailable
 *   BeeZilla 0.3.7 - up to date
 *
 * "Unavailable" is not a failure of the app: it is what the line says while the
 * feed has not answered (a fresh launch, a build with updates compiled out, or
 * an error from electron-updater). The caller decides that — the state comes
 * from `desktop/main.mjs`, which already owns the only updater instance; this
 * file performs no I/O and never asks the network.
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
   * @param {{installedVersion: string|null, availableVersion: string|null, error: string|null}} state
   * @returns {string}
   */
  function updateLine(state) {
    const installed = state && state.installedVersion ? String(state.installedVersion) : "?";
    const prefix = `BeeZilla ${installed} - `;
    // The feed's error and its silence read identically to a person: no answer.
    if (state && state.error) return `${prefix}update check unavailable`;
    if (!state || !state.availableVersion) return `${prefix}update check unavailable`;
    return isNewer(state.availableVersion, installed)
      ? `${prefix}update available: ${state.availableVersion}`
      : `${prefix}up to date`;
  }

  root.BeeZillaUpdateLine = { updateLine };
})(typeof globalThis !== "undefined" ? globalThis : this);
