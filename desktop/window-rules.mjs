/**
 * What the main window may do by itself, as plain functions: no Electron here, so
 * scripts/test-sweep-desktop-window.mjs can hold them to it without a display.
 */
import { whereLinkOpens } from "./links.mjs";

/** Getting started: where the server sends someone new (src/lib/buzzy/gettingStarted.ts). */
export const FIRST_STEPS = "/buzzy/getting-started";

const pathOf = (url) => {
  try { return new URL(url).pathname.replace(/\.html$/, "").replace(/\/+$/, ""); } catch { return ""; }
};

/**
 * May the spelling checker be on? Chromium fetches its dictionary from Google once, so it is off in
 * Lockdown, and off while someone new is still in getting started and has chosen no mode. A mode that can't
 * be read counts as Lockdown. What the start of the app does with it: main.mjs, spellingNote.
 */
export function spellingAllowed({ url, privacy }) {
  if (!privacy?.mode || privacy.mode === "lockdown") return false;
  return Boolean(privacy.saved) || pathOf(url) !== FIRST_STEPS;
}

/**
 * Should the Settings window open by itself now?
 *
 * Without an AI the app can only refuse, so a start with none opens Settings, once. Someone new
 * is in getting started first (the server sends their first visit there), and its AI step opens
 * Settings itself: two windows would ask for the same thing at once. So it waits until they have
 * left those steps, and opens then only if there is still nothing to answer with.
 */
export function offersSettings({ url, inference, offered }) {
  if (offered || pathOf(url) === FIRST_STEPS) return false;
  return !inference || (inference.provider === "beezilla" && Boolean(inference.expired));
}

/**
 * May this page use the bridge (preload.cjs) to the account, the keys and the updates? Only
 * BeeZilla's own pages, and the test page beside this file when the app was started to run it.
 */
export function mayUseBridge({ url, base, probe = false }) {
  if (["app", "settings"].includes(whereLinkOpens(url, base))) return true;
  return probe && String(url).startsWith("file:");
}

/**
 * The headers of a request to the local runtime, with this launch's token. The sign-in window shows
 * the website in the same session: what a page there asks of this computer goes without it.
 */
export function withLaunchToken({ headers, from, base, token }) {
  if (token && whereLinkOpens(from, base) !== "browser") headers.Authorization = `Bearer ${token}`;
  return headers;
}
