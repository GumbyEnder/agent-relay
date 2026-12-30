/**
 * BeeZilla desktop — Electron main process.
 *
 * There is NO second server here. The window is a view over the same local
 * runtime the CLI drives; the shell's only jobs are: start it, point a window at
 * it, put the per-launch token on every request, and shut it down cleanly.
 *
 * Auth is injected at the NETWORK layer (`onBeforeSendHeaders`), not in a
 * preload script. A preload runs in an isolated world with contextIsolation on,
 * so patching `window.fetch` there does not touch the page's fetch — a trap that
 * produces a window where every API call 401s while the preload "looks right".
 */
import { app, BrowserWindow, Menu, session, shell, dialog, safeStorage, ipcMain, systemPreferences } from "electron";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { RuntimeSupervisor } from "./supervisor.mjs";
import { ROOT } from "./paths.mjs";
import { installLogging, logLine, logPaths } from "./logger.mjs";
import { browserSignIn, cloudBaseUrl, connectAccount, DEFAULT_CLOUD_URL } from "./connect.mjs";
import { updateGuard, applyUpdateEvent, manualCheckOutcome } from "./update-guard.mjs";

// FIRST, before anything that can throw. 0.2.0 died at module-link time and left
// no trace anywhere; every launch now writes a session block to
// %APPDATA%\BeeZilla\logs\main.log (BZ_LOG_DIR overrides), tees console output into
// it, and turns an uncaught exception into a readable dialog naming that file.
installLogging({
  version: app.getVersion(),
  facts: { resourcesRoot: ROOT },
  onFatal: (kind, err) => {
    const detail = err instanceof Error ? err.stack || err.message : String(err);
    const { file, dir } = logPaths();
    try {
      dialog.showErrorBox(
        `BeeZilla — ${kind}`,
        `${detail}\n\nLog file:\n${file ?? dir ?? "(logging unavailable)"}\n\n` +
          `Send this file to support; it records what the app was doing.`,
      );
    } finally {
      app.exit(1);
    }
  },
});

const supervisor = new RuntimeSupervisor({
  root: ROOT,
  // Read the current stores on each start, never from a previous engine's mirror.
  runtimeEnv: () => settingsHandlers.runtimeEnv(),
  onLog: (line) => console.log(line),
});

/**
 * The runtime is local: caching its HTML/JS buys nothing and guarantees a stale
 * UI after an app update (Electron's disk cache outlives the process). This was
 * found by a test that kept seeing the previous build's copy while the file on
 * disk was current.
 */
app.commandLine.appendSwitch("disable-http-cache");

// Silence is the worst failure mode in a packaged app. The logger installs the
// process handlers (uncaught exception → dialog naming the log file); here we
// only add the exit breadcrumb, so "it closed itself" is answerable from disk.
process.on("exit", (code) => console.log(`[desktop] exiting code=${code}`));

let mainWindow = null;
let settingsWindow = null;
let runtimeBase = null;

/**
 * Identity for the local runtime.
 *
 * Without this the window shows the synthetic local row — name "Owner",
 * `owner@beezilla.local` — even right after the user signed in with their real
 * account, which reads as "the app doesn't know me". A connected account's
 * name/email is written to `<dataDir>/identity.json` and exported into the
 * runtime's environment before it starts, so the owner row adopts it.
 */
function identityFile() {
  return join(supervisor.dataDir, "identity.json");
}

function applyIdentityToEnv() {
  try {
    if (!existsSync(identityFile())) return;
    const id = JSON.parse(readFileSync(identityFile(), "utf8"));
    if (id?.name) process.env.BZ_LOCAL_OWNER_NAME = String(id.name);
    if (id?.email) process.env.BZ_LOCAL_OWNER_EMAIL = String(id.email);
    console.log(`[desktop] identity: ${id.name || "(no name)"} <${id.email || "(no email)"}>`);
  } catch (err) {
    console.warn("[desktop] could not read identity.json:", err instanceof Error ? err.message : err);
  }
}

function saveIdentity(account) {
  if (!account?.email) return;
  try {
    mkdirSync(supervisor.dataDir, { recursive: true });
    writeFileSync(identityFile(), JSON.stringify({ ...account, savedAt: new Date().toISOString() }, null, 2) + "\n");
    applyIdentityToEnv();
    console.log(`[desktop] identity saved: ${account.name || "(no name)"} <${account.email}>`);
  } catch (err) {
    console.warn("[desktop] could not save identity.json:", err instanceof Error ? err.message : err);
  }
}

/**
 * Settings IPC. `safeStorage` is only usable after `app.whenReady()`, so the
 * handlers are built there — but they are plain functions, so the contract can be
 * tested without a display (see scripts/test-desktop-settings.mjs).
 */
let settingsHandlers = null;

function registerSettingsIpc() {
  // Imported here, not at the top: settings.mjs loads the runtime's credential
  // libraries, so a broken install must fail inside this try/catch (logged, and
  // shown as a sentence) rather than at module-link time before logging exists.
  return import("./settings.mjs").then(({ createSettingsHandlers }) => {
    const handlers = createSettingsHandlers({
      dataDir: () => supervisor.dataDir,
      supervisor,
      cipher: {
        encrypt: (s) => safeStorage.encryptString(s),
        decrypt: (b) => safeStorage.decryptString(Buffer.from(b)),
      },
      beforeRestart: applyIdentityToEnv,
    });

    const wrap = (fn) => async (_event, payload) => {
      try {
        return { ok: true, data: await fn(payload) };
      } catch (err) {
        // The page shows this text, so it must be a sentence a user can act on.
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    };

    ipcMain.handle("beezilla:settings:get", wrap(() => handlers.status()));
    ipcMain.handle("beezilla:settings:saveInference", wrap((cfg) => handlers.saveInference(cfg)));
    ipcMain.handle("beezilla:settings:saveSearch", wrap((cfg) => handlers.saveSearch(cfg)));
    ipcMain.handle("beezilla:settings:saveMusic", wrap((cfg) => handlers.saveMusic(cfg)));
    ipcMain.handle("beezilla:settings:clear", wrap((kind) => handlers.clear(kind)));
    ipcMain.handle("beezilla:app:version", wrap(() => ({ version: app.getVersion(), update: updateState })));

    // Updates. Status is always answerable (even when the updater is unavailable,
    // so the UI can say "updates are off on this build" instead of showing nothing).
    ipcMain.handle("beezilla:update:status", wrap(() => ({ version: app.getVersion(), ...updateState })));
    ipcMain.handle("beezilla:update:check", wrap(async () => {
      await checkForUpdatesTracked(updaterRef);
      return { version: app.getVersion(), ...updateState };
    }));
    ipcMain.handle("beezilla:update:download", wrap(async () => {
      if (!updaterRef) return { ok: false, error: "updates are not available on this build" };
      try {
        await updaterRef.downloadUpdate();
      } catch (err) {
        // The owner pressed a button; an unreported rejection here reads as
        // "clicked, nothing happened" forever (#969). The download-phase error
        // listener normally clears the stuck percentage (#785).
        const msg = err?.message ?? String(err);
        updateState = { ...applyUpdateEvent(updateState, "error", msg), downloading: null };
        logLine(`[update] download failed: ${msg}`);
        return { ok: false, error: msg, version: app.getVersion(), ...updateState };
      }
      return { version: app.getVersion(), ...updateState };
    }));
    ipcMain.handle("beezilla:update:install", wrap(async () => {
      if (!updaterRef || !updateState.downloaded) return { ok: false, error: "No downloaded update is ready to install." };
      // Never restart mid-conversation without being asked: this handler only runs
      // when the owner presses the button.
      setImmediate(() => updaterRef.quitAndInstall(false, true));
      return { ok: true };
    }));
    // "Connect BeeZilla account" from the Settings screen: same flow as the menu item.
    ipcMain.handle("beezilla:settings:connect", wrap(() => refreshManagedAccount({ interactive: true })));
    // The chat page's own recovery path: a turn came back `managed_expired`, so the
    // page asks the shell to mint. Silent while the cloud session is alive; when it
    // is not, `needsSignIn` tells the page to open the sign-in window instead.
    ipcMain.handle("beezilla:account:refresh", wrap(() => refreshManagedAccount({ interactive: false })));
    ipcMain.handle("beezilla:account:signin", wrap(() => refreshManagedAccount({ interactive: true })));
    ipcMain.handle("beezilla:account:signout", wrap(() => signOutManagedAccount()));
    // Diagnostics from the UI: one click to the folder that holds main.log.
    ipcMain.handle("beezilla:app:openLogs", wrap(async () => {
      const { dir } = logPaths();
      if (dir) await shell.openPath(dir);
      return { dir, file: logPaths().file };
    }));
    ipcMain.handle("beezilla:app:logPath", wrap(async () => logPaths()));
    // The page knows things the shell cannot see: which device it got, what the
    // recorder produced, what the transcriber answered. Those lines belong in
    // main.log next to the launch breadcrumbs, not only in a DevTools console the
    // user will never open.
    ipcMain.handle("beezilla:app:log", wrap(async (message) => {
      const text = String(message ?? "").slice(0, 600);
      logLine("log", [`[ui] ${text}`]);
      return { logged: true };
    }));

    return handlers;
  });
}

// One install, one runtime: a second launch must focus the existing window, not
// open a second server against the same PGLite data directory.
// Update state lives at module scope: the IPC handlers, the tray/settings page and
// the updater's own event listeners all read it. It was missing at first, so every
// touch threw ReferenceError inside a promise — silently, because nothing logged.
let updateState = { available: null, downloaded: null, downloading: null, error: null, checkedAt: null };
let updaterRef = null;
let updateCheckPromise = null;

/**
 * #969's manual-check contract on top of #962's doorway: the boolean `ok`
 * manualCheckOutcome() needs for THIS attempt. Clears the previous attempt's
 * error FIRST (a manual retry reports this attempt, not the one before it),
 * delegates to the epoch-guarded checkDesktopUpdates() — whose own result
 * stays the sole writer of available/checkedAt — and reports whether that
 * check failed. It lives outside the region test-desktop-update-feedback.mjs
 * slices and sandboxes, because applyUpdateEvent is a module import and that
 * sandbox injects only installUpdater/logLine/timers/app.
 */
async function checkForUpdatesTracked(updater) {
  updateState = applyUpdateEvent(updateState, "check-started");
  if (updater && !updaterRef) updaterRef = updater;
  await checkDesktopUpdates();
  return !updateState.error;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}

function installMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "BeeZilla",
        submenu: [
          {
            label: "Settings…",
            accelerator: "CmdOrCtrl+,",
            click: () => void openSettings(),
          },
          {
            label: "Connect BeeZilla account…",
            // On by default: a normal install must be able to connect. Only an explicit
            // BZ_CONNECT_DISABLED=1 turns it off (air-gapped or white-label builds).
            enabled: process.env.BZ_CONNECT_DISABLED !== "1",
            click: () => void refreshManagedAccount({ interactive: true }),
          },
          {
            label: "Check for Updates…",
            // Manual entry to the same flow the boot check runs (issue #289):
            // check, and when an update is available ask before downloading —
            // never a surprise restart. Unpackaged/dev runs answer honestly
            // ("Updates are not available on this build") rather than pretending.
            click: async () => {
              if (!updaterRef) updaterRef = await installUpdater();
              if (!updaterRef) {
                void dialog.showMessageBox(mainWindow ?? undefined, {
                  type: "info",
                  title: "BeeZilla updates",
                  message: "Updates are not available on this build.",
                  detail: "Auto-update runs only in an installed copy (and never with BZ_DISABLE_UPDATES=1 or an un-flagged BZ_RUNTIME=local dev run). See the log for the reason.",
                });
                return;
              }
              // #969's contract on #962's doorway: checkForUpdatesTracked()
              // clears the previous error, runs the epoch-guarded check, and
              // returns whether THIS attempt failed — a failed manual check
              // says so even when an earlier check had found an update.
              const checkOk = await checkForUpdatesTracked(updaterRef);
              const outcome = manualCheckOutcome(checkOk, updateState);
              if (outcome === "available") {
                void dialog
                  .showMessageBox(mainWindow ?? undefined, {
                    type: "question",
                    title: "BeeZilla update",
                    message: `BeeZilla ${updateState.available} is available (you have ${app.getVersion()}).`,
                    detail: "Download it now? The update applies when you restart — nothing installs or restarts on its own.",
                    buttons: ["Download", "Later"],
                    defaultId: 0,
                    cancelId: 1,
                  })
                  .then(({ response }) => {
                    if (response !== 0) return;
                    // downloadUpdate() rejects on feed/pipe failures — an
                    // ignored rejection here was the classic "clicked Download,
                    // nothing happened, forever" report (#969). A dead download
                    // still clears the stuck percentage (#785).
                    updaterRef?.downloadUpdate().catch((err) => {
                      const msg = err?.message ?? String(err);
                      updateState = { ...applyUpdateEvent(updateState, "error", msg), downloading: null };
                      logLine(`[update] download failed: ${msg}`);
                      void dialog.showMessageBox(mainWindow ?? undefined, {
                        type: "warning",
                        title: "BeeZilla update",
                        message: "The update download failed.",
                        detail: `${msg}\nNothing was installed or changed. The log has the details — retry from this menu once the cause is fixed.`,
                      });
                    });
                  });
              } else if (outcome === "error") {
                // A manual check that FAILED always says so, even if an earlier
                // check had found an update.
                void dialog.showMessageBox(mainWindow ?? undefined, {
                  type: "warning",
                  title: "BeeZilla updates",
                  message: "Could not check for updates.",
                  detail: `${updateState.error ?? "The update check failed."}\nThe log has the details.`,
                });
              } else {
                void dialog.showMessageBox(mainWindow ?? undefined, {
                  type: "info",
                  title: "BeeZilla updates",
                  message: `BeeZilla ${app.getVersion()} is up to date.`,
                });
              }
            },
          },
          { type: "separator" },
          {
            label: "Open Logs Folder",
            click: () => {
              const { dir, file } = logPaths();
              console.log(`[desktop] opening logs folder ${dir}`);
              if (dir) void shell.openPath(dir);
              else dialog.showErrorBox("BeeZilla", `Logging is unavailable.\n${file ?? ""}`);
            },
          },
          { role: "reload" },
          { role: "toggleDevTools" },
          { type: "separator" },
          { role: "quit" },
        ],
      },
      { label: "Edit", submenu: [{ role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
      { label: "View", submenu: [{ role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }] },
    ]),
  );
}

/**
 * Settings window — a second window over the SAME runtime, not a second server.
 * It shares the default session, so the auth header injected for `base` already
 * applies and the page can reach the preload bridge.
 */
function settingsWindowFor(url) {
  settingsWindow = new BrowserWindow({
    width: 760,
    height: 820,
    minWidth: 560,
    title: "BeeZilla — Settings",
    parent: mainWindow ?? undefined,
    modal: false,
    show: true,
    backgroundColor: "#f7f8fa",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: join(dirname(fileURLToPath(import.meta.url)), "preload.cjs"),
    },
  });
  settingsWindow.on("closed", () => {
    settingsWindow = null;
  });
  settingsWindow.webContents.on("console-message", (_e, _l, message) =>
    console.log(`[settings] ${message}`),
  );
  void settingsWindow.loadURL(url);
  console.log(`[desktop] settings window opened ${url}`);
  return settingsWindow;
}

/**
 * Mint a managed credential into the store.
 *
 * `interactive` is the difference between a person connecting and the app keeping
 * itself alive: a visible window waits for a sign-in, a hidden one attempts exactly
 * one mint with the cloud session Electron already holds and gives up immediately.
 * Either way the token is minted inside our own page, so the session cookie never
 * enters this process.
 */
let accountBusy = null;

const browserSession = browserSignIn();

function signedInViaBrowser() {
  try { return JSON.parse(readFileSync(identityFile(), "utf8")).signIn === "browser"; }
  catch { return false; }
}

async function connectInBrowser() {
  let notice;
  return browserSession.connect({
    version: app.getVersion(),
    show: async code => {
      notice = new BrowserWindow({
        width: 480, height: 500, title: "Connect BeeZilla", autoHideMenuBar: true,
        webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
      });
      // This local window only displays the validated public comparison code.
      const html = `<!doctype html><html lang="en"><meta charset="utf-8">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
        <title>Connect BeeZilla</title><body style="background:#151515;color:white;font:20px/1.4 system-ui;padding:14px">
        <h1 style="font-size:26px">Check your browser</h1>
        <p>Choose “Email me a sign-in link”. Open the email, then check that BeeZilla desktop shows this code:</p>
        <p style="font-size:32px;margin:0;color:#ffdb64"><strong>${code}</strong></p>
        <p>Approve only if the codes match. Leave this window open, or close it to cancel.</p><p>The browser connection lasts until you quit BeeZilla or sign out.</p></body></html>`;
      await notice.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html));
    },
    open: url => shell.openExternal(url),
    isOpen: () => Boolean(notice && !notice.isDestroyed()),
    close: () => { if (notice && !notice.isDestroyed()) notice.destroy(); },
  });
}

async function mintManagedCredential({ interactive }) {
  // Email links open in the system browser. Only a signed-in person there
  // can approve the code displayed on this computer. The existing embedded
  // password path and explicitly configured development hosts stay separate.
  if (cloudBaseUrl() === DEFAULT_CLOUD_URL && !process.env.BZ_CONNECT_TEST) {
    if (!interactive) {
      if (browserSession.active || signedInViaBrowser()) return browserSession.refresh();
    } else {
      const { response } = await dialog.showMessageBox({
        title: "Connect BeeZilla", message: "How would you like to sign in?",
        detail: "Use an email link in your browser or enter your password in the app. If you use a link, you may need to reconnect after quitting BeeZilla.",
        buttons: ["Email link in browser", "Use password", "Cancel"], defaultId: 0, cancelId: 2,
      });
      if (response === 0) return connectInBrowser();
      if (response !== 1) return { ok: false, cancelled: true, error: "Sign-in cancelled." };
    }
  }
  const win = new BrowserWindow({
    width: 520,
    height: 760,
    show: interactive,
    title: "Connect BeeZilla",
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.setMenuBarVisibility(false);

  // A hidden window still needs a load to finish before executeJavaScript runs; the
  // outcome is the same either way, so the flow does not branch on visibility.
  const result = await connectAccount({
    // undefined lets connectAccount resolve the baked default; an env value overrides.
    baseUrl: process.env.BZ_CLOUD_URL || undefined,
    open: (url) => win.loadURL(url),
    evaluate: (script) => win.webContents.executeJavaScript(script, true),
    isOpen: () => !win.isDestroyed(),
    close: () => {
      if (!win.isDestroyed()) win.destroy();
    },
    // Silent: one attempt, no polling — the caller decided the user is not watching.
    signInDeadlineMs: interactive ? Number(process.env.BZ_CONNECT_DEADLINE_MS ?? 180_000) : 0,
    pollMs: interactive ? 2_000 : 0,
  });
  if (result.ok && browserSession.active) await browserSession.disconnect();
  return result;
}

/**
 * Re-mint the managed token and put it in the runtime's environment.
 *
 * Why this exists: managed tokens are 15 minutes by design (see
 * `src/lib/buzzy/inferenceToken.ts`), and the runtime reads `BZ_CHAT_KEY` once at
 * spawn. Before this, the ONLY mint was a manual Connect, so 15 minutes after
 * connecting the app answered every turn with "your sign-in has expired" and the
 * only way back was to find Settings again. Now the app mints for itself: silently
 * while the cloud session is alive (launch and on demand), and with the sign-in
 * window when it is not. One restart carries the new token into the runtime.
 */
async function refreshManagedAccount({ interactive = false } = {}) {
  if (accountBusy) return { ok: false, busy: true, needsSignIn: false, error: "a sign-in is already open" };
  let release;
  accountBusy = new Promise((r) => (release = r));
  try {
    const outcome = await mintManagedCredential({ interactive });

    if (outcome.cancelled) return { ok: false, cancelled: true, error: outcome.error };
    if (!outcome.ok) {
      console.warn(
        `[desktop] ${interactive ? "connect" : "refresh"}: ${outcome.error}${outcome.needsSignIn ? " (needs sign-in)" : ""}`,
      );
      if (interactive && !process.env.BZ_CONNECT_TEST && mainWindow && !mainWindow.isDestroyed()) {
        void dialog.showMessageBox(mainWindow, {
          type: "info",
          title: "BeeZilla inference",
          message: outcome.unreachable
            ? "BeeZilla is not reachable."
            : outcome.needsSignIn
              ? "Sign-in did not complete."
              : "Could not connect.",
          detail: `${outcome.error}\n\nYou can still use your own key: BeeZilla → Settings.`,
        });
      }
      return {
        ok: false,
        needsSignIn: Boolean(outcome.needsSignIn),
        unreachable: Boolean(outcome.unreachable),
        error: outcome.error,
      };
    }

    // Who signed in — saved before the credential so the restart that follows picks
    // the name up in the same pass.
    if (outcome.account) saveIdentity(browserSession.active ? { ...outcome.account, signIn: "browser" } : outcome.account);

    const saved = await settingsHandlers.saveInference({
      provider: "beezilla",
      key: outcome.token,
      baseUrl: outcome.baseUrl,
      model: outcome.model,
      expiresAt: outcome.expiresAt,
    });
    logLine(
      `[desktop] ${interactive ? "connect" : "refresh"}: BeeZilla inference minted (expires ${outcome.expiresAt ?? "unknown"})`,
    );

    // Search is a second capability and is allowed to be missing: a 503 must never
    // undo a working inference credential.
    // Each successful store attempts its own restart. Only the last attempt
    // tells Settings whether BeeZilla is ready, even if the first one failed.
    let runtime = saved;
    let searchSaved = null;
    if (outcome.search?.ok) {
      try {
        const res = await settingsHandlers.saveManagedSearch({
          token: outcome.search.token,
          gateway: outcome.search.endpoint,
          expiresAt: outcome.search.expiresAt,
        });
        runtime = res;
        searchSaved = res.saved;
        logLine(`[desktop] ${interactive ? "connect" : "refresh"}: BeeZilla search minted (expires ${outcome.search.expiresAt ?? "unknown"})`);
      } catch (err) {
        console.warn(`[desktop] connect: search token not stored — ${err instanceof Error ? err.message : err}`);
      }
    } else if (outcome.search?.notDeployed) {
      logLine("[desktop] connect: BeeZilla search is not enabled on this deployment — BYOK search only");
    } else if (outcome.search?.error) {
      console.warn(`[desktop] connect: search token unavailable — ${outcome.search.error}`);
    }

    const state = runtime.started ? "started" : runtime.restarted ? "restarted" : "not ready";
    logLine(`[desktop] ${interactive ? "connect" : "refresh"}: runtime ${state}`);
    return {
      ok: true,
      expiresAt: outcome.expiresAt ?? null,
      restarted: runtime.restarted ?? false,
      started: runtime.started ?? false,
      savedTo: saved.saved?.key,
      searchSaved,
      // Kept in the shape the connect E2E test parses: a connect that silently
      // drops the search half must look different from one that never asked.
      search: {
        ok: outcome.search?.ok === true,
        notDeployed: outcome.search?.notDeployed === true,
        error: outcome.search?.error ?? null,
      },
      account: outcome.account ?? null,
    };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    console.warn(`[desktop] refresh failed: ${error}`);
    return { ok: false, needsSignIn: false, error };
  } finally {
    release();
    accountBusy = null;
  }
}

/**
 * Log out of the BeeZilla account on this machine.
 *
 * The page's "Log out" used to POST `/api/auth/sign-out` to the LOCAL runtime, which
 * has no better-auth session to end — it answered nothing, the page reloaded, and
 * the account chip came straight back. The credential a desktop install actually
 * holds is the managed token pair, so that is what logging out removes, along with
 * the adopted name/email. The app stays usable: nothing configured, BYOK available.
 */
async function signOutManagedAccount() {
  const disconnected = await browserSession.disconnect();
  if (!disconnected) console.warn("[desktop] Offline: revoke BeeZilla desktop on the connected devices page.");
  const identityDeleted = (() => {
    try {
      rmSync(identityFile(), { force: true });
      delete process.env.BZ_LOCAL_OWNER_NAME;
      delete process.env.BZ_LOCAL_OWNER_EMAIL;
      return true;
    } catch (err) {
      console.warn("[desktop] could not remove identity.json:", err instanceof Error ? err.message : err);
      return false;
    }
  })();
  const res = await settingsHandlers.signOut();
  logLine(`[desktop] sign out: managed credential cleared (identity ${identityDeleted ? "removed" : "kept"}), runtime restarted=${res.restarted}`);
  return { ok: true, cleared: res.cleared, identityDeleted, restarted: res.restarted ?? false, status: res.status ?? null };
}


async function openSettings() {
  if (settingsWindow) {
    settingsWindow.focus();
    return;
  }
  // If the runtime is not up yet (first launch), bring it up rather than showing
  // an error page: the user asked to configure the thing that starts it.
  if (!runtimeBase) {
    const rt = await supervisor.start();
    const base = `http://${rt.host}:${rt.port}`;
    runtimeBase = base;
    session.defaultSession.webRequest.onBeforeSendHeaders({ urls: [`${base}/*`] }, (details, callback) => {
      details.requestHeaders["Authorization"] = `Bearer ${supervisor.token}`;
      callback({ requestHeaders: details.requestHeaders });
    });
  }
  // Clean route: settings is in PAGES, so the seam serves it (chrome-less via
  // STANDALONE), and the move script keeps the .html alias out of the static
  // dir. The .html alias would 301 here anyway; going straight to the clean
  // route skips the hop (CR-8 / stamp step 4).
  settingsWindowFor(`${runtimeBase}/buzzy/settings`);
}

/**
 * Wait (bounded) for a window's current navigation to finish, and report where
 * it ended up. Used after `loadURL` rejects with ERR_ABORTED: the abort means a
 * NEWER navigation took over, and the only useful question left is whether that
 * one rendered a document. Bounded because a page that never finishes loading
 * must not hold the launch open any longer than the load itself already could.
 */
function waitForSettledDocument(win, timeoutMs) {
  if (!win || win.isDestroyed()) return Promise.resolve({ ok: false, url: "" });
  const contents = win.webContents;
  if (!contents.isLoading()) return Promise.resolve({ ok: true, url: contents.getURL() });
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (ok) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      contents.removeListener("did-finish-load", onLoad);
      contents.removeListener("did-fail-load", onFail);
      resolve({ ok, url: contents.getURL() });
    };
    const onLoad = () => finish(true);
    const onFail = () => finish(false);
    timer = setTimeout(() => finish(false), timeoutMs);
    contents.once("did-finish-load", onLoad);
    contents.once("did-fail-load", onFail);
  });
}

async function createWindow() {
  console.log("[desktop] createWindow: starting runtime");
  const rt = await supervisor.start();
  console.log(`[desktop] runtime ready on ${rt.host}:${rt.port}`);
  // One check per launch, after the window is usable, never blocking start-up.
  // installUpdater() runs first so the guard decision (and its reason) reaches
  // the log at boot; checkDesktopUpdates() then owns the epoch-guarded check —
  // and still answers "Updates are unavailable in this build." when the guard
  // refused, so the status IPC is never silent (#289).
  setTimeout(() => {
    void installUpdater().then((updater) => {
      if (updater) updaterRef = updater;
      void checkDesktopUpdates();
    });
  }, 4000);
  const base = `http://${rt.host}:${rt.port}`;
  runtimeBase = base;

  // Every request to the local runtime carries the per-launch token. Loopback
  // alone is not auth (any local process can reach the port), so without this
  // the whole app would 401 — by design.
  const ses = session.defaultSession;
  ses.webRequest.onBeforeSendHeaders({ urls: [`${base}/*`] }, (details, callback) => {
    details.requestHeaders["Authorization"] = `Bearer ${supervisor.token}`;
    callback({ requestHeaders: details.requestHeaders });
  });

  mainWindow = new BrowserWindow({
    width: 1200,
    height: 840,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: "#ffffff",
    title: "BeeZilla",
    show: Boolean(process.env.BZ_SMOKE),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: true,
      // .cjs: a sandboxed renderer cannot load an ESM preload, and it fails
      // silently — window.beezilla just does not exist.
      preload: join(dirname(fileURLToPath(import.meta.url)), "preload.cjs"),
    },
  });

  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  // Links open in the user's real browser — a desktop app that traps the web in
  // an unstyled frame is worse than no window.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.webContents.on("did-fail-load", (_e, code, desc, url) =>
    console.log(`[desktop] load failed ${code} ${desc} ${url}`),
  );
  mainWindow.webContents.on("console-message", (_e, _level, message) => {
    console.log(`[renderer] ${message}`);
    // Probe mode ends the moment the renderer reports — no fixed timeout to wait out.
    if (process.env.BZ_SETTINGS_TEST && message.startsWith("SETTINGS_RESULT:")) {
      setTimeout(() => app.quit(), 250);
    }
  });

  // Test hook: load a probe page instead of the product UI, so the privileged
// bridge can be exercised in a real sandboxed renderer.
  const probe = process.env.BZ_SETTINGS_TEST;
  // The connect probe drives its own window; it must not be mistaken for the
  // settings probe (which loads test-settings.html and waits for a result line).
  const quiet = Boolean(probe || process.env.BZ_CONNECT_TEST);
  // BZ_PROBE_URL lets a test load a real product page (e.g. the settings screen)
  // and drive it, instead of a synthetic probe document.
  const probePath = process.env.BZ_PROBE_PATH;
  const target =
    process.env.BZ_PROBE_URL ||
    (probePath ? `${base}${probePath}` : null) ||
    (probe ? `file://${join(dirname(fileURLToPath(import.meta.url)), "test-settings.html")}` : `${base}/buzzy/talk`);
  // `loadURL` REJECTS with ERR_ABORTED (-3) whenever the page navigates itself
  // before the load we asked for finishes. Talk does exactly that: its account
  // gate sends a visitor whose session did not resolve to /buzzy/landing from an
  // inline script, so the first navigation is superseded a few hundred ms in.
  // That is a start on a different URL, not a failed install — 0.3.6 let the
  // rejection reach the catch-all below and put a blocking "BeeZilla could not
  // start" dialog in front of every launch (room 14529). Only a real failure may
  // become that dialog; a superseded navigation is reported and waited out.
  let loadAborted = null;
  const loaded = await Promise.race([
    mainWindow
      .loadURL(target)
      .then(() => true)
      .catch((err) => {
        const text = String(err?.message ?? err);
        if (err?.code === "ERR_ABORTED" || /ERR_ABORTED|\(-3\)/.test(text)) {
          loadAborted = text;
          return false;
        }
        throw err;
      }),
    new Promise((r) => setTimeout(() => r(false), 30_000)),
  ]);
  console.log(`[desktop] loadURL ${loaded ? "resolved" : loadAborted ? "superseded" : "TIMED OUT"} ${target}`);
  if (loadAborted) {
    // The superseding navigation is still in flight, so the window has no usable
    // answer yet. Say where it actually ended up: a log that reads "superseded"
    // and nothing else cannot be told apart from a window parked on a blank page.
    const settled = await waitForSettledDocument(mainWindow, 10_000);
    console.log(
      `[desktop] the page navigated itself away from ${target} (${loadAborted}) — window now at ${
        settled.url || "(no document)"
      }${settled.ok ? "" : " (did not finish loading)"}`,
    );
  }

  // Headless smoke hook: render, capture what the user would see, exit. Lets CI
  // prove the window actually paints instead of only proving the process boots.
  // Capture AFTER loadURL resolves — registering a `did-finish-load` listener
  // here would never fire, because the event has already been emitted by then.
  if (process.env.BZ_CONNECT_TEST) {
    // Drive the real flow (window -> mint inside the page -> credential store) and
    // report it in one parseable line for scripts/test-desktop-connect.mjs.
    const outcome = await refreshManagedAccount({ interactive: true });
    console.log(
      `CONNECT_RESULT:${JSON.stringify({
        ok: outcome.ok,
        error: outcome.error ?? null,
        needsSignIn: outcome.needsSignIn ?? false,
        // The search half is reported too: a connect that silently drops it looks
        // identical to one that never asked.
        search: outcome.search
          ? { ok: outcome.search.ok === true, notDeployed: outcome.search.notDeployed === true, error: outcome.search.error ?? null }
          : null,
      })}`,
    );
    setTimeout(() => app.quit(), 500);
    return;
  }

  if (probe && process.env.BZ_SETTINGS_DRIVE) {
    // Drive the real settings form: pick "my own key", paste, save, read the
    // result out of the DOM. A UI that renders but cannot save is not a feature.
    const driver = `(async () => {
      const out = {};
      out.hasBridge = Boolean(window.beezilla && window.beezilla.settings);
      out.formPresent = Boolean(document.getElementById("save-inference") && document.getElementById("provider-byok"));
      out.buttonsEnabled = !document.getElementById("save-inference").disabled;
      const radio = document.getElementById("provider-byok");
      if (radio) { radio.checked = true; radio.dispatchEvent(new Event("change", { bubbles: true })); }
      out.byokFieldsShown = !document.getElementById("byok-fields").hidden;
      // The unconfigured copy must match the radio just picked: "nothing to
      // configure" beside "answers will refuse" reads like a broken app.
      out.emptyNote = document.getElementById("inference-current").textContent.trim();
      out.clearDisabledWhenEmpty = document.getElementById("clear-inference").disabled;
      document.getElementById("key").value = "sk-drive-probe-1234567890";
      document.getElementById("save-inference").click();
      await new Promise((resolve) => {
        const started = Date.now();
        const tick = setInterval(() => {
          const text = document.getElementById("inference-status").textContent || "";
          if (/Saved|Could not|required|error/i.test(text) || Date.now() - started > 40000) { clearInterval(tick); resolve(); }
        }, 250);
      });
      out.statusText = document.getElementById("inference-status").textContent;
      out.currentText = document.getElementById("inference-current").textContent.trim();
      return JSON.stringify(out);
    })()`;
    const result = await mainWindow.webContents.executeJavaScript(driver).catch((err) => JSON.stringify({ ok: false, error: String(err) }));
    console.log(`SETTINGS_DRIVE_RESULT:${result}`);
    app.quit();
    return;
  }

  if (probe) {
    // Safety net only: the renderer normally quits the app as soon as it reports.
    setTimeout(() => {
      console.log("[desktop] probe timed out — no SETTINGS_RESULT");
      app.quit();
    }, 40_000);
    return;
  }

  // First run with nothing configured: chat can only refuse, so open the thing
  // that makes it usable instead of handing a new user a dead window.
  const inference = settingsHandlers.status().inference;
  if (!quiet && (!inference || (inference.provider === "beezilla" && inference.expired))) {
    console.log("[desktop] onboarding: no inference configured — opening Settings");
    void openSettings();
  }
  if (!quiet && process.env.BZ_FIRSTRUN_TEST) {
    // Bounded test launch: a configured install has nothing to prove and no other
    // reason to exit, so without this the suite waits out its own timeout.
    setTimeout(() => app.quit(), 4000);
    return;
  }

  if (process.env.BZ_SMOKE) {
    await new Promise((r) => setTimeout(r, Number(process.env.BZ_SMOKE_DELAY_MS ?? 2500)));
    // A capture that never resolves would hang CI forever; race it.
    // Capture what the user actually sees: on a first run that is the Settings
    // window, not the chat window behind it.
    const shotWindow = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().at(-1) ?? mainWindow;
    const image = await Promise.race([
      shotWindow.webContents.capturePage(),
      new Promise((r) => setTimeout(() => r(null), 15_000)),
    ]);
    const { writeFileSync } = await import("node:fs");
    if (image) {
      writeFileSync(process.env.BZ_SMOKE_OUT || "beezilla-smoke.png", image.toPNG());
      console.log("[smoke] captured window");
    } else {
      console.log("[smoke] capture timed out — window did not paint");
    }
    app.quit();
  }
}

/**
 * Media permission, decided here instead of by a default.
 *
 * "It didn't hear me" has one silent cause above all others: getUserMedia rejects
 * and nothing records why. Electron answers permission requests from a handler or
 * from a default that has moved between versions; either way the renderer only
 * sees a rejected promise. Decide explicitly, log the decision with the requesting
 * origin, and the log then answers the question before the user has to describe it.
 */
function installMediaPermissions() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback) => {
    const allowed = permission === "media" || permission === "audioCapture";
    logLine("log", [`[perm] request ${permission} ← ${wc?.getURL?.() ?? "?"} → ${allowed ? "allow" : "deny"}`]);
    callback(allowed);
  });
  // Chromium also asks about the DEVICE, not just the permission. Without this a
  // page may be allowed "media" and still be handed nothing.
  ses.setDevicePermissionHandler((details) => {
    const ok = details?.deviceType === "audioinput" || details?.deviceType === "audiooutput";
    logLine("log", [`[perm] device ${details?.deviceType ?? "?"} ${details?.origin ?? ""} → ${ok ? "allow" : "deny"}`]);
    return ok;
  });
  // Windows/macOS can refuse microphone access to the executable itself, and that
  // refusal shows up as a live stream delivering silence — no error anywhere.
  setTimeout(() => {
    try {
      const status = systemPreferences.getMediaAccessStatus?.("microphone");
      logLine("log", [`[perm] OS microphone access=${status ?? "unknown"}`]);
    } catch (err) {
      logLine("log", [`[perm] OS microphone access query failed: ${err?.message ?? err}`]);
    }
  }, 1500);

  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    const allowed = permission === "media" || permission === "audioCapture";
    logLine("log", [
      `[perm] check ${permission}${details?.mediaType ? `(${details.mediaType})` : ""} ← ${requestingOrigin} → ${allowed ? "allow" : "deny"}`,
    ]);
    return allowed;
  });
}

/**
 * Updates.
 *
 * Twelve releases shipped before this existed, and every one of them reached an
 * installed copy only because someone downloaded an installer by hand. The app
 * can be days behind the server it talks to and the owner has no way to know.
 *
 * Deliberately not silent: check on launch, download nothing until the owner says
 * so, and never install on ordinary quit. The configured feed serves the desktop channel.
 */
async function installUpdater() {
  // Every exit from here says why. Silent returns are how the updater would ship
  // broken for a third time — an early `return null` with no line is indistinguishable
  // from "no updates available" in the log, which is exactly what nobody can debug.
  // The decision itself is a pure function (update-guard.mjs) so the rules —
  // packaged-only, BZ_DISABLE_UPDATES kill switch, BZ_RUNTIME=local off unless
  // BZ_ENABLE_UPDATES=1 — are tested without Electron (issue #289).
  const guard = updateGuard({ isPackaged: app.isPackaged });
  if (!guard.enabled) {
    logLine(`[update] skipped: ${guard.reason}`);
    return null;
  }
  logLine(
    `[update] check requested (installed ${app.getVersion()}, feed=${
      process.env.BZ_UPDATE_FEED_URL || "app-update.yml"
    })`,
  );
  let updater;
  try {
    // A dynamic import inside an asar can hang rather than throw on a hostile
    // platform; without a bound that hang is indistinguishable from success.
    const loaded = await Promise.race([
      import("electron-updater"),
      new Promise((_, reject) => setTimeout(() => reject(new Error("import timed out after 20 s")), 20_000)),
    ]);
    // electron-updater is CommonJS; a dynamic import wraps it, and whether the
    // named export is hoisted depends on the interop. Take it from wherever it is
    // rather than assuming — `undefined.autoUpdater` was the second silent death.
    updater = loaded?.autoUpdater ?? loaded?.default?.autoUpdater ?? loaded?.default ?? null;
    if (!updater) {
      logLine(`[update] electron-updater loaded without an autoUpdater (keys: ${Object.keys(loaded ?? {}).join(",")})`);
      return null;
    }
    logLine("[update] electron-updater loaded");
  } catch (err) {
    logLine(`[update] electron-updater unavailable: ${err?.message ?? err}`);
    return null;
  }
  updater.logger = {
    info: (m) => logLine(`[update] ${m}`),
    warn: (m) => logLine(`[update] warn: ${m}`),
    error: (m) => logLine(`[update] error: ${m}`),
    debug: () => {},
  };
  updater.autoDownload = false;
  // #785 (2e7eddfe): an ordinary quit never installs. The Settings line says
  // "Downloaded. It installs when you press the button." and #289 asks for a
  // prompt before install — autoInstallOnAppQuit=true would make the quit
  // path the installer. The button (beezilla:update:install →
  // quitAndInstall) is the only install path; the #289 pin in
  // scripts/test-desktop-update-line.ts requires false here.
  updater.autoInstallOnAppQuit = false;
  // Issue #289: the payload belongs under %APPDATA%\BeeZilla (the app's data
  // root), never in the install dir. electron-updater has no public knob for
  // the cache root — it joins <baseCachePath>/<updaterCacheDirName ||
  // app.name>, and baseCachePath is %LOCALAPPDATA% on Windows — so the
  // adapter's getter is shadowed on the instance. The download helper is
  // created lazily on the first download and reads it then; this runs before
  // any check can answer.
  try {
    if (updater.app) {
      const payloadRoot = dirname(supervisor.dataDir); // %APPDATA%\BeeZilla on Windows
      Object.defineProperty(updater.app, "baseCachePath", {
        configurable: true,
        get: () => payloadRoot,
      });
      logLine(`[update] payload cache: ${payloadRoot} (never the install dir)`);
    }
  } catch (err) {
    logLine(`[update] payload cache redirect failed (${err?.message ?? err}) — electron-updater default applies`);
  }
  // BZ-D1: the GitHub provider resolved the release through `releases/latest`,
  // which is the newest NON-prerelease in this repo — the web release v0.3.0 —
  // so it asked for releases/download/v0.3.0/latest.yml and 404'd, forever.
  // `allowPrerelease` cannot fix that either: with a channel set it requires the
  // tag to parse as semver, and `desktop-v0.3.3` does not.
  // So the feed is a generic provider on a fixed URL: the `desktop-channel`
  // GitHub release, whose latest.yml is replaced on every publish
  // (desktop/package.json build.publish, desktop/release.mjs). No tag lookup,
  // no prerelease logic, nothing to regress when a web release appears.
  const feedOverride = process.env.BZ_UPDATE_FEED_URL || null;
  if (feedOverride) {
    updater.setFeedURL({ provider: "generic", url: feedOverride, channel: "latest" });
    logLine(`[update] feed overridden by BZ_UPDATE_FEED_URL → ${feedOverride}`);
  }
  // Prerelease channel option (issue #289): off by default — the fixed
  // desktop-channel feed's latest.yml decides what ships. BZ_UPDATE_PRERELEASE=1
  // opts the updater into prerelease resolution (honoured by the GitHub
  // provider; the generic feed ignores it, so today's feed is unaffected).
  updater.allowPrerelease = process.env.BZ_UPDATE_PRERELEASE === "1";
  logLine(
    `[update] prerelease channel: ${updater.allowPrerelease ? "on (BZ_UPDATE_PRERELEASE=1)" : "off — the feed decides"}`,
  );
  try {
    const feedFile = join(process.resourcesPath ?? "", "app-update.yml");
    logLine(
      `[update] feed config: ${
        existsSync(feedFile) ? readFileSync(feedFile, "utf8").replace(/\s+/g, " ").trim() : "MISSING app-update.yml"
      }`,
    );
  } catch (err) {
    logLine(`[update] feed config unreadable: ${err?.message ?? err}`);
  }
  // #20226: the event handlers live in installUpdateEvents() below, installed
  // once here when the updater is created. The check-phase events only log —
  // each check's own result in runDesktopUpdateCheck() is the sole writer of
  // available/checkedAt — while the download events keep #785/#840's handling.
  installUpdateEvents(updater);

  return updater;
}

function checkDesktopUpdates() {
  if (updateCheckPromise) return updateCheckPromise;
  // A new check supersedes the previous one: the late-event window (#785)
  // closes, and the epoch marks the answer that belongs to THIS check.
  updateCheckEpoch += 1;
  updateCheckLateEpoch = 0;
  updateState = { ...updateState, available: null, checkedAt: null, checking: true, error: null };
  updateCheckPromise = runDesktopUpdateCheck().finally(() => {
    updateState = { ...updateState, checking: false };
    updateCheckPromise = null;
  });
  return updateCheckPromise;
}

// The epoch guard behind #785's late-event protection. Declared between the
// functions on purpose: scripts/test-desktop-update-feedback.mjs slices the
// source from "function checkDesktopUpdates()" to app.whenReady() and runs it
// against a fake updater, so the check and its event handling both live
// inside that slice. installUpdater() sits earlier in the file (it owns the
// updater config) but delegates the events to installUpdateEvents(), which
// reads these same module-level bindings.
let updateCheckEpoch = 0;
let updateCheckLateEpoch = 0;

async function runDesktopUpdateCheck() {
  let timer;
  const epoch = updateCheckEpoch;
  try {
    updaterRef ??= await installUpdater();
    if (!updaterRef) {
      updateState = { ...updateState, error: "Updates are unavailable in this build." };
      return;
    }
    // Bound the wait and use THIS check's answer (#785). The updater events
    // only log (#20226): this check's own result is the ONLY writer of
    // available/checkedAt, so a check that never answers is not resurrected
    // by a late event, and a superseded check's events cannot touch state at
    // all — the failure stands until a NEW check answers. The write below is
    // this check's authoritative state.
    const result = await Promise.race([
      updaterRef.checkForUpdates(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("no answer within 25 s")), 25_000);
      }),
    ]);
    if (epoch !== updateCheckEpoch) return; // superseded mid-flight; the newer check owns the state
    const available = result?.isUpdateAvailable === true ? result?.updateInfo?.version : null;
    if (result?.isUpdateAvailable !== false && !available) throw new Error("no usable update result");
    // Authoritative state for THIS check. No log line here on purpose: the
    // version-pair success lines belong to the events in installUpdateEvents()
    // (pinned by #289's acceptance test), and a second line would double-log.
    updateState = { ...updateState, available, checkedAt: Date.now(), error: null };
  } catch (err) {
    if (epoch !== updateCheckEpoch) return; // a newer check owns the state now
    // A timed-out check's late events are logged as late from here on (#785);
    // a failed check keeps its failure until the owner checks again.
    if (err?.message === "no answer within 25 s") updateCheckLateEpoch = epoch;
    updateState = { ...updateState, available: null, checkedAt: null, error: "Could not check for updates. Try again." };
    logLine(`[update] check failed: ${err?.message ?? err}`);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// #840/#289's event handling, split by who owns what (#20226). The
// check-phase events (update-available / update-not-available / check-phase
// errors) only LOG: each check's own result in runDesktopUpdateCheck() is the
// sole writer of available/checkedAt, so a timed-out or superseded check's
// events cannot resurrect the update or paint a newer result as failed. The
// download events keep #785/#840's handling verbatim: a dead download must
// still clear the stuck percentage.
//
// Residual, accepted: electron-updater gives its events no check identity, so
// while a NEWER check is pending, a superseded check's event still logs under
// the new check's name. That log line is best-effort; the state is not, by
// construction. updateCheckLateEpoch labels a dead check's events as late
// while no newer check has started.
function installUpdateEvents(updater) {
  updater.on("update-available", (info) => {
    if (updateCheckLateEpoch !== 0) {
      logLine(`[update] late ${info?.version} available — the check already timed out; the failure stands`);
      return;
    }
    logLine(`[update] ${info?.version} available (installed ${app.getVersion()})`);
  });
  updater.on("update-not-available", () => {
    if (updateCheckLateEpoch !== 0) {
      logLine("[update] late up-to-date answer — the check already timed out; the failure stands");
      return;
    }
    logLine(`[update] up to date (${app.getVersion()})`);
  });
  updater.on("download-progress", (p) => {
    updateState = { ...updateState, downloading: Math.round(p?.percent ?? 0) };
  });
  updater.on("update-downloaded", (info) => {
    updateState = { ...updateState, downloaded: info?.version ?? null, downloading: null, error: null };
    logLine(`[update] ${info?.version} downloaded (installed ${app.getVersion()}) — waiting for the owner`);
  });
  updater.on("error", (err, message) => {
    // electron-updater emits "error" twice per failed check: once here with
    // the "Cannot check for updates: …" message (AppUpdater.js checkForUpdates
    // catch), then the rejection the race in runDesktopUpdateCheck() already
    // owns. A stale check's failure must not paint a newer result as
    // unavailable, so check-phase errors only log. Download-phase errors keep
    // landing: a dead download must not leave the percentage stuck (#785),
    // and the error itself lands in state so Settings can say so (#840/#289).
    if (typeof message === "string" && message.startsWith("Cannot check for updates")) {
      logLine(`[update] error: ${err?.message ?? err}`);
      return;
    }
    updateState = { ...updateState, downloading: null, error: String(err?.message ?? err) };
    logLine(`[update] error: ${err?.message ?? err}`);
  });
}

app.whenReady().then(async () => {
  installMenu();
  installMediaPermissions();

  try {
    applyIdentityToEnv();
    settingsHandlers = await registerSettingsIpc();
    // A stored managed token lapses 15 minutes after it was minted, so a launch the
    // next morning always starts expired. Try to mint a fresh one with the cloud
    // session Electron still holds BEFORE the window opens: the ordinary case then
    // never shows the owner an expiry at all. A silent attempt (hidden window, one
    // try, no polling) — if the session is gone, the page offers sign-in instead.
    const initial = settingsHandlers.status().inference;
    if (initial?.provider === "beezilla" && initial.expired) {
      logLine("[desktop] managed token expired — attempting a silent re-mint before the window opens");
      const refreshed = await refreshManagedAccount({ interactive: false });
      if (refreshed.ok) logLine(`[desktop] silent re-mint ok (expires ${refreshed.expiresAt ?? "unknown"})`);
      else logLine(`[desktop] silent re-mint unavailable: ${refreshed.error}${refreshed.needsSignIn ? " (sign-in needed)" : ""}`);
      if (process.env.BZ_REFRESH_TEST) {
        // Headless probe: the launch path above IS the behaviour under test, so the
        // result is reported from here rather than by re-running it.
        console.log(`REFRESH_RESULT:${JSON.stringify({ ok: refreshed.ok, needsSignIn: refreshed.needsSignIn ?? false, expiresAt: refreshed.expiresAt ?? null, error: refreshed.error ?? null })}`);
        setTimeout(() => app.quit(), 500);
        return;
      }
    }
    await createWindow();
  } catch (err) {
    const detail = err instanceof Error ? err.stack || err.message : String(err);
    console.error("[desktop] failed to start:", detail);
    const { file } = logPaths();
    dialog.showErrorBox(
      "BeeZilla could not start",
      `${err instanceof Error ? err.message : String(err)}\n\nLog file:\n${file ?? "(logging unavailable)"}\n\n` +
        `Run \`beezilla doctor\` from a terminal for details.`,
    );
    app.quit();
    return;
  }

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) void createWindow();
  });
});

// The runtime holds an embedded Postgres. Killing it abruptly loses the WAL
// flush, so quitting waits for a graceful stop.
let quitting = false;
app.on("before-quit", async (event) => {
  if (quitting) return;
  quitting = true;
  event.preventDefault();
  try {
    await Promise.all([supervisor.stop(), browserSession.disconnect()]);
  } finally {
    app.exit(0);
  }
});

app.on("window-all-closed", () => {
  // A hidden mint window is the only window during a launch-time refresh, and
  // destroying it (which the sign-in flow always does) must not be read as "the
  // user closed the app": that quits the process mid-mint and skips the store
  // write. Observed as a half-refreshed launch that exited 0 with no token.
  if (accountBusy) return;
  if (process.platform !== "darwin") app.quit();
});
