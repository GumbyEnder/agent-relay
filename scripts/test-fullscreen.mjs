#!/usr/bin/env node
/**
 * test-fullscreen.mjs — CR-51: the full-screen toggle on the workspace pages.
 *
 * Two halves:
 *
 *  1. LOGIC. public/buzzy/fullscreen.js is run for real (node:vm) against a stub DOM
 *     that is only as big as the module actually uses: <html> with a classList and a
 *     data attribute, a toggle button, localStorage, window/document listeners, and a
 *     requestFullscreen that can accept or refuse like a real browser. So the module's
 *     own code is what proves toggle, exit and persistence — not a copy of it.
 *
 *     Covered: enter/exit by button, entering bringing the page to its top (a phone
 *     that enters from mid-page used to stay there under the sticky bar), Esc leaving
 *     CSS-only full screen, the browser's own exit (Esc in native full screen) taking
 *     the class with it, the choice remembered and restored before the first paint, a
 *     soft hop to a page without the toggle dropping the class while keeping the stored
 *     choice, and a resize being dispatched so the canvases re-measure (a class change
 *     fires no window resize by itself).
 *
 *  2. WIRING (deliberately brittle source witness, like test-sketch-load-gate). The
 *     pages must carry the marker, the head script and the button, and the marker must
 *     be the page's own name — that name is the localStorage key. If someone adds a
 *     third workspace page and forgets one of the three, this goes red.
 *
 *  The mutant to run against it: delete the `exit()` inside the fullscreenchange
 *  handler — NATIVE-EXIT goes red. Delete the early `readPref` block — RESTORE goes red.
 *
 * Usage: node scripts/test-fullscreen.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MODULE = readFileSync(join(ROOT, "public", "buzzy", "fullscreen.js"), "utf8");
const PAGES = {
  orchestrate: readFileSync(join(ROOT, "public", "buzzy", "orchestrate.html"), "utf8"),
  sketch: readFileSync(join(ROOT, "public", "buzzy", "sketch.html"), "utf8"),
};
const NAV_JS = readFileSync(join(ROOT, "public", "buzzy", "nav.js"), "utf8");
const NAV_CSS = readFileSync(join(ROOT, "public", "buzzy", "nav.css"), "utf8");

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log("  ok   " + name); return; }
  fails.push(name + (detail ? " — " + detail : ""));
  console.log("  FAIL " + name + (detail ? " — " + detail : ""));
}

/* ── a stub DOM: only what fullscreen.js touches ─────────────────────────── */
function env(opts = {}) {
  const classes = new Set();
  const store = new Map(Object.entries(opts.stored || {}));
  const docListeners = {};
  const winListeners = {};
  const dispatched = [];
  const calls = [];
  const doc = {
    readyState: opts.readyState || "complete",
    fullscreenElement: null,
    listeners(type) { return docListeners[type] || []; },
    addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    fire(type, ev) { (docListeners[type] || []).forEach((fn) => fn(ev || {})); },
  };
  const button = {
    attrs: {
      "data-bz-fullscreen-toggle": "",
      "data-label-enter": "Full screen",
      "data-label-exit": "Exit full screen",
      "aria-pressed": "false",
    },
    textContent: "Full screen",
    title: "",
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; },
    closest(sel) { return sel === "[data-bz-fullscreen-toggle]" ? this : null; },
  };
  const root = {
    attrs: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle(c, on) { const want = on === undefined ? !classes.has(c) : !!on; if (want) classes.add(c); else classes.delete(c); },
    },
    getAttribute: (n) => (n === "data-bz-fullscreen" ? opts.marked ?? null : n in root.attrs ? root.attrs[n] : null),
    setAttribute(n, v) { root.attrs[n] = String(v); },
    style: { setProperty() {} },
    requestFullscreen() {
      calls.push("requestFullscreen");
      if (opts.refuseNative) return Promise.reject(new Error("denied"));
      doc.fullscreenElement = root;
      return Promise.resolve();
    },
  };
  doc.documentElement = root;
  doc.getElementById = (id) => (id === "bzPage" ? { querySelector: () => (opts.buttonOnPage === false ? null : opts.hasButton === false ? null : button) } : null);
  doc.querySelector = (sel) => (sel === "[data-bz-fullscreen-toggle]" && opts.hasButton !== false ? button : null);
  doc.exitFullscreen = () => {
    calls.push("exitFullscreen");
    doc.fullscreenElement = null;
    Promise.resolve().then(() => doc.fire("fullscreenchange"));
    return Promise.resolve();
  };

  const scrolls = [];
  const win = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => void store.set(k, String(v)),
      removeItem: (k) => void store.delete(k),
    },
    addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
    fire(type, ev) { (winListeners[type] || []).forEach((fn) => fn(ev || {})); },
    dispatchEvent(ev) { dispatched.push(ev && ev.type); return true; },
    requestAnimationFrame() { return 0; },
    scrollTo(x, y) { scrolls.push([x, y]); },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
  };
  const sandbox = {
    window: win,
    document: doc,
    location: { pathname: opts.path || "/buzzy/sketch" },
    Event: class { constructor(type) { this.type = type; } },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    console,
  };
  sandbox.window.location = sandbox.location;
  vm.createContext(sandbox);
  vm.runInContext(MODULE, sandbox);
  return { sandbox, win, doc, root, button, classes, store, dispatched, calls, scrolls, api: win.BeeZillaFullscreen };
}

const ESPref = (name) => "bz_fullscreen_" + name;

console.log("full screen logic — public/buzzy/fullscreen.js");

// ── 1. the button enters and exits ────────────────────────────────────────
{
  const e = env({ path: "/buzzy/sketch", marked: "sketch" });
  check("exposes window.BeeZillaFullscreen", e.api && typeof e.api.toggle === "function");
  check("starts outside full screen", e.classes.has("bz-focus") === false);

  e.doc.fire("click", { target: e.button, preventDefault() {} });
  await Promise.resolve();
  check("ENTER: the class goes on", e.classes.has("bz-focus"));
  check("ENTER: native full screen was asked for", e.calls.includes("requestFullscreen"));
  check("ENTER: the choice is stored per page", e.store.get(ESPref("sketch")) === "1", "store=" + e.store.get(ESPref("sketch")));
  check("ENTER: the button says how to leave", e.button.textContent === "Exit full screen", e.button.textContent);
  check("ENTER: aria-pressed is true", e.button.getAttribute("aria-pressed") === "true");
  check("ENTER: <html> says which mode is carrying it", e.root.getAttribute("data-bz-fs") === "api", e.root.getAttribute("data-bz-fs"));
  check("ENTER: a resize is dispatched so the canvas re-measures", e.dispatched.filter((t) => t === "resize").length >= 1, String(e.dispatched));
  // A phone stacks the page's tools above the canvas and the document is the only
  // scroller, so entering from mid-page used to leave the reader under the sticky bar
  // with the palette off screen (signed-in QA, 10 Dec 2026). Full screen starts at the
  // page's top; on desktop the body is locked and the document does not scroll, so the
  // same call is a no-op there.
  check("ENTER: the page is brought to its top (a phone starts on the workspace)", e.scrolls.some((s) => s[0] === 0 && s[1] === 0), JSON.stringify(e.scrolls));
  check("ENTER: bz:fullscreen is announced", e.dispatched.includes("bz:fullscreen"));

  e.doc.fire("click", { target: e.button, preventDefault() {} });
  check("EXIT: the class comes off", e.classes.has("bz-focus") === false);
  check("EXIT: the stored choice is gone", e.store.has(ESPref("sketch")) === false);
  check("EXIT: the button reads Full screen again", e.button.textContent === "Full screen", e.button.textContent);
  check("EXIT: the browser is asked to leave too", e.calls.includes("exitFullscreen"), String(e.calls));
}

// ── 2. Esc leaves CSS-only full screen ────────────────────────────────────
{
  const e = env({ path: "/buzzy/orchestrate", marked: "orchestrate", refuseNative: true });
  e.api.enter();
  check("a refused requestFullscreen still fills the window (class on)", e.classes.has("bz-focus"));
  check("a refused requestFullscreen says so honestly (data-bz-fs=css)", e.root.getAttribute("data-bz-fs") === "css", e.root.getAttribute("data-bz-fs"));
  check("no native element was entered", e.doc.fullscreenElement === null);
  let stopped = false;
  e.doc.fire("keydown", { key: "Escape", preventDefault() {}, stopPropagation() { stopped = true; } });
  check("ESC: leaves", e.classes.has("bz-focus") === false);
  check("ESC: consumed, so the page's own Esc cannot fire underneath", stopped);
  check("ESC: the choice is cleared", e.store.has(ESPref("orchestrate")) === false);
}

// ── 3. the browser's own Esc in native full screen ────────────────────────
{
  const e = env({ path: "/buzzy/sketch", marked: "sketch" });
  e.api.enter();
  check("native full screen is entered", e.doc.fullscreenElement === e.root);
  check("class is on", e.classes.has("bz-focus"));
  // The browser leaves full screen on its own; no keydown ever reaches the page.
  e.doc.fullscreenElement = null;
  e.doc.fire("fullscreenchange");
  check("NATIVE-EXIT: the class follows the browser out", e.classes.has("bz-focus") === false);
  check("NATIVE-EXIT: the choice is cleared", e.store.has(ESPref("sketch")) === false);
  // A page that is not in full screen must not be disturbed by the event.
  const calm = env({ path: "/buzzy/sketch", marked: "sketch" });
  calm.doc.fire("fullscreenchange");
  check("NATIVE-EXIT: a spare fullscreenchange does nothing when off", calm.classes.has("bz-focus") === false);
}

// ── 4. remembered before the first paint ─────────────────────────────────
{
  const e = env({ path: "/buzzy/orchestrate", marked: "orchestrate", stored: { [ESPref("orchestrate")]: "1" }, readyState: "loading" });
  check("RESTORE: the class is on before DOMContentLoaded (no chrome flash)", e.classes.has("bz-focus"));
  check("RESTORE: native full screen is not attempted without a gesture", e.calls.length === 0, String(e.calls));
  // The label can only be painted once the page's own toolbar exists.
  e.doc.fire("DOMContentLoaded");
  check("RESTORE: the button then offers the way out", e.button.textContent === "Exit full screen", e.button.textContent);

  const unmarked = env({ path: "/buzzy/talk", stored: { [ESPref("talk")]: "1" }, readyState: "loading" });
  check("RESTORE: a page that is not a workspace restores nothing", unmarked.classes.has("bz-focus") === false);

  const otherPage = env({ path: "/buzzy/sketch", marked: "sketch", stored: { [ESPref("orchestrate")]: "1" }, readyState: "loading" });
  check("RESTORE: another page's choice does not leak in", otherPage.classes.has("bz-focus") === false);
}

// ── 5. a soft hop to another page ────────────────────────────────────────
{
  const e = env({ path: "/buzzy/sketch", marked: "sketch" });
  e.api.enter();
  // The shell swaps #bzPage and fires bz:page; the new page has no toggle button.
  e.sandbox.location.pathname = "/buzzy/talk";
  e.button.closest = () => null;
  e.doc.getElementById = () => null;
  e.doc.querySelector = () => null;
  e.win.fire("bz:page");
  check("HOP: leaving the workspace drops full screen", e.classes.has("bz-focus") === false);
  check("HOP: the sketch choice is still remembered", e.store.get(ESPref("sketch")) === "1", "store=" + e.store.get(ESPref("sketch")));
  // Coming back restores it (the pref is what "remember per page" means).
  e.sandbox.location.pathname = "/buzzy/sketch";
  e.button.closest = function (sel) { return sel === "[data-bz-fullscreen-toggle]" ? this : null; };
  e.doc.getElementById = () => ({ querySelector: () => e.button });
  e.doc.querySelector = () => e.button;
  e.win.fire("bz:page");
  check("HOP: returning to the workspace brings full screen back", e.classes.has("bz-focus"));
}

// Desktop-line additions (kept from feat/local-runtime): Electron can send Esc
// while the browser still reports a full-screen element, and the shell's loader
// re-evaluates fullscreen.js after a direct page load. Both behaviors are tested
// here against the shared module; the page-HTML wiring checks below stay on
// main's pages (the merged sketch.html/nav.js are main's).
// Electron can send Esc while the browser still reports a full-screen element.
{
  const e = env({ path: "/buzzy/sketch?job=local", marked: "sketch" });
  e.doc.fire("click", { target: e.button, preventDefault() {} });
  e.doc.fire("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
  await Promise.resolve();
  check("desktop Esc: leaves native mode and removes the class", !e.doc.fullscreenElement && !e.api.on());
  check("desktop Esc: restores the button label and state", e.button.textContent === "Full screen" && e.button.getAttribute("aria-pressed") === "false");
}

// A direct load followed by the shell loader cannot double-register the click.
{
  const e = env({ path: "/buzzy/sketch", marked: "sketch" });
  vm.runInContext(MODULE, e.sandbox);
  check("one listener after a second load", e.doc.listeners("click").length === 1);
  e.doc.fire("click", { target: e.button, preventDefault() {} });
  check("one click still enters", e.api.on() && e.calls.filter((x) => x === "requestFullscreen").length === 1);
}

console.log("\nwiring — the pages, the stylesheet and the loader");

// ── 6. the pages ─────────────────────────────────────────────────────────
for (const [name, html] of Object.entries(PAGES)) {
  const marker = new RegExp('<html[^>]*\\sdata-bz-fullscreen="([a-z0-9-]+)"').exec(html);
  check(name + ": <html> declares the page name", !!marker, marker ? marker[1] : "no data-bz-fullscreen");
  check(name + ": the marker is the page's own name (it is the storage key)", marker && marker[1] === name, marker ? marker[1] : "-");
  check(name + ": loads fullscreen.js in <head>", /<head>[\s\S]*<script src="\/buzzy\/fullscreen\.js"><\/script>/.test(html));
  check(name + ": ships one toggle button", (html.match(/data-bz-fullscreen-toggle/g) || []).length === 1);
  check(name + ": the button is a button, not a link", /<button[^>]*data-bz-fullscreen-toggle/.test(html));
}

// ── 7. the shared chrome ─────────────────────────────────────────────────
// The rules MUST live in the sheet nav.js injects: a page's linked stylesheet is
// rewritten so it cannot reach #bzHead, which turns `html.bz-focus #bzHead` into a
// selector that never matches (screenshot-proved on the first attempt at this card).
for (const sel of ["#bzChromeHead", "#bzHead", "#bzDock", "#bzFeedback", ".bz-totop", "#bzAgents", "#bzPage > footer"]) {
  check("nav.js hides " + sel + " in focus mode", NAV_JS.includes("html.bz-focus " + sel));
}
check("nav.css does not carry a copy (it would be rewritten into a dead selector)", NAV_CSS.includes("bz-focus") === false);
check("nav.js gives the page the whole window", NAV_JS.includes("html.bz-focus body > #bzPage"));
// A phone STACKS the page's own tools above the canvas (Orchestrate's palette strip,
// inspector and problems; Sketch's tool rows, canvas and Create bar), so the page is
// taller than the screen by design. Locking it to 100vh there crushed the palette to
// 38–52px and put Sketch's canvas and Create bar past the fold with nothing able to
// scroll (PR #683 hold, 9 Dec 2026). The lock is desktop-only; a phone page grows and
// the document scrolls, exactly as it does outside full screen.
//
// It must not grow SIDEWAYS either. Sketch's Create bar is wider than a 360px phone,
// and `overflow:visible` turned that extra width into document width, so a swipe panned
// the whole page (scrollX 66 at 360, 36 at 390). `clip` — not `hidden` — is what keeps
// the vertical overflow visible while clipping the horizontal one: CSS coerces the
// other axis of a visible/hidden pair to `auto`, which would make the page or body a
// scroller again — the trap this rule exists to avoid.
check("nav.js locks the page to the window at desktop widths only", NAV_JS.includes("@media (min-width:901px){html.bz-focus body{height:100vh"));
check("nav.js lets a phone page grow and scroll in focus mode", NAV_JS.includes("{html.bz-focus{overflow-x:hidden;overflow-x:clip}") && NAV_JS.includes("html.bz-focus body{height:auto;min-height:100svh;overflow:visible;overflow-x:hidden;overflow-x:clip}"));
check("nav.js does not cap the phone page's height", NAV_JS.includes("html.bz-focus body > #bzPage{height:auto;min-height:100svh;max-height:none;overflow:visible;overflow-x:clip}"));
check("nav.js clips a phone page sideways without making it a scroller", !/bz-focus body > #bzPage\{[^}]*overflow-x:hidden/.test(NAV_JS));
// The strip is only a strip if the LIST is the row: #palette was already a flex row,
// but its cards live in #palList, which stayed a block and stacked them vertically.
check("orchestrate's phone palette list is a row, not a stack", PAGES.orchestrate.includes("#palList { display: flex"));
check("nav.js keeps a footer that is a toolbar", NAV_JS.includes("footer:not(:has(button,input,select,textarea))"));
check("nav.js loads fullscreen.js for a soft hop", /loadFullscreen\(\);\s*\n\s*companyControl/.test(NAV_JS));

console.log("\n" + (fails.length ? fails.length + " FAILED" : pass + " passed"));
if (fails.length) {
  fails.forEach((f) => console.log("  - " + f));
  process.exit(1);
}
