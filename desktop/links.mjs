/**
 * Where a link pressed in one of the app's windows opens.
 *
 *   "settings"  the app's Settings window (its page is public/buzzy/settings.html)
 *   "app"       a window of the app: BeeZilla's own pages and files. A browser can't show these:
 *               it hasn't got the launch token every request needs, so it would answer 401.
 *   "browser"   the person's own browser, for everything on the web
 *   "nowhere"   anything else: a page must not start programs or open files on the computer
 */
export function whereLinkOpens(url, runtimeBase) {
  let to;
  try {
    to = new URL(url);
  } catch {
    return "nowhere";
  }
  const own = Boolean(runtimeBase) && (to.origin === new URL(runtimeBase).origin);
  if (own) return to.pathname === "/buzzy/settings.html" ? "settings" : "app";
  return to.protocol === "https:" || to.protocol === "http:" || to.protocol === "mailto:" ? "browser" : "nowhere";
}
