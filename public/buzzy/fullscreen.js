/* BeeZilla — full screen for the workspace pages (CR-51).
 *
 * Shane, 7 Dec 2026: "I like the interface but I want a full-screen option that
 * hides the surrounding menus." So a canvas page (Orchestrate, Sketch) carries one
 * button in its OWN toolbar — `<button data-bz-fullscreen-toggle>` — and this file
 * makes it work:
 *
 *   - the button toggles the browser Fullscreen API when it is there, and always
 *     toggles `html.bz-focus`, which hides the site chrome (the chrome header,
 *     Talk's #bzHead, the settings gear, the agents strip, the back-to-top button,
 *     the drop strip and a footer that is not a toolbar — the rules are in the
 *     chrome sheet nav.js injects, because a page's linked stylesheet is rewritten
 *     to keep out of #bzHead and the rule would never match). The CSS class is what
 *     actually makes the canvas fill the window, so a browser that refuses
 *     requestFullscreen (iOS Safari on an iPhone, a permission policy) still gets
 *     full screen — it just keeps the browser's own bars.
 *   - Esc leaves. In native full screen the BROWSER eats Esc and fires
 *     fullscreenchange; in CSS-only mode nothing would, so a capture-phase
 *     keydown listener exits there and stops, so Esc does one obvious thing
 *     while the chrome is gone (the page's own Esc — Sketch finishes a polygon
 *     with it — is unreachable until you leave full screen).
 *   - the choice is remembered per page: localStorage `bz_fullscreen_<page>`.
 *     Coming back to the page restores it, per the owner's "remember the choice
 *     per page". A remembered choice can only come back as the CSS focus mode:
 *     every browser refuses requestFullscreen without a user gesture, so the
 *     button is what asks the browser for the real thing.
 *
 * The button and the page's own toolbar stay reachable: they are page content
 * (#bzPage), not chrome, and this file hides nothing inside the page.
 *
 * Loaded two ways on purpose:
 *   - synchronously in the <head> of a canvas page, so a remembered choice is
 *     on <html> before the first paint and the chrome never flashes in;
 *   - from nav.js (loadFullscreen) for a document that arrived on another page
 *     and soft-hopped here afterwards, where a fetched page's <head> script
 *     never runs. The guard below keeps one copy.
 *
 * Lifecycle: a soft hop replaces #bzPage and fires `bz:page`; sync() then reads
 * the page that is actually showing — a page without the toggle button has no
 * full screen, so the class goes. The stored choice is untouched, which is what
 * "remember it per page" means.
 */
(function () {
  "use strict";
  if (window.BeeZillaFullscreen) return;

  var PREFIX = "bz_fullscreen_";
  var CLASS = "bz-focus";
  var root = document.documentElement;

  /** The page this document is showing: "sketch", "orchestrate", … */
  function pageName() {
    // The shell's key, not location: Music studio rewrites its own address, and a
    // soft hop can leave the address a beat behind the page on screen.
    var shell = window.BeeZillaShell;
    var key = (shell && shell.currentKey) || location.pathname || "";
    key = String(key).replace(/[?#].*$/, "").replace(/\.html$/, "").replace(/\/+$/, "");
    var m = /\/buzzy\/([A-Za-z0-9_-]+)$/.exec(key);
    if (m) return m[1].toLowerCase();
    // A hard load of /buzzy itself (a redirect) has no name of its own.
    return String(root.getAttribute("data-bz-fullscreen") || "").toLowerCase();
  }

  function readPref(name) {
    try { return window.localStorage.getItem(PREFIX + name) === "1"; } catch (e) { return false; }
  }
  function writePref(name, on) {
    try {
      if (on) window.localStorage.setItem(PREFIX + name, "1");
      else window.localStorage.removeItem(PREFIX + name);
    } catch (e) { /* private mode: the choice just does not outlive the tab */ }
  }

  function isOn() { return root.classList.contains(CLASS); }

  /** The page's own toggle, from the page that is showing (not a cached one). */
  function toggleButton() {
    var page = document.getElementById("bzPage");
    var btn = page ? page.querySelector("[data-bz-fullscreen-toggle]") : null;
    return btn || document.querySelector("[data-bz-fullscreen-toggle]");
  }

  function nativeOn() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  }

  function requestNative() {
    if (nativeOn()) { paintButton(); return; }
    var fn = root.requestFullscreen || root.webkitRequestFullscreen;
    if (!fn) return;
    try {
      var p = fn.call(root);
      // A refused request is an answer, not a failure: the class is already on, and the
      // repaint says "css" instead of pretending. The promise is where the browser's
      // answer lands, so repaint from it either way.
      if (p && typeof p.then === "function") p.then(paintButton, paintButton);
      else paintButton();
    } catch (e) { /* nothing to do */ }
  }

  function leaveNative() {
    if (!nativeOn()) return;
    var fn = document.exitFullscreen || document.webkitExitFullscreen;
    if (!fn) return;
    try {
      var p = fn.call(document);
      if (p && p.catch) p.catch(function () {});
    } catch (e) { /* nothing to do */ }
  }

  /** Re-lay the page out. A CSS class change is not a window resize, and the canvases
   *  size their backing store from a measurement taken on `resize` — without this the
   *  board would stretch (and its ink drift from the pointer) until the window moved.
   *  Twice: once now, once after the class has been laid out. */
  function relayout() {
    var fire = function () {
      try { window.dispatchEvent(new Event("resize")); } catch (e) { /* old browsers */ }
    };
    fire();
    if (typeof window.requestAnimationFrame === "function") window.requestAnimationFrame(fire);
  }

  function paintButton() {
    var btn = toggleButton();
    // A truthful state for a probe and a screenshot: "api" means the browser really
    // went full screen, "css" means the class is carrying it alone. Never a silent lie.
    if (root.setAttribute) root.setAttribute("data-bz-fs", isOn() ? (nativeOn() ? "api" : "css") : "off");
    if (!btn) return;
    var on = isOn();
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.textContent = on
      ? btn.getAttribute("data-label-exit") || "Exit full screen"
      : btn.getAttribute("data-label-enter") || "Full screen";
    btn.title = on
      ? "Leave full screen (Esc)"
      : "Full screen — hides the nav, the site header and the footer. Esc or this button comes back.";
  }

  function notify() {
    try {
      window.dispatchEvent(new CustomEvent("bz:fullscreen", { detail: { on: isOn(), page: pageName() } }));
    } catch (e) { /* old browsers */ }
  }

  /** Bring the workspace to the top of the screen as full screen engages.
   *
   *  A phone STACKS the page's own tools above the canvas (Orchestrate's toolbar and
   *  palette strip, Sketch's tool rows), so the page is taller than the screen by design
   *  and the document is the only scroller — full screen hides the SITE chrome but does
   *  not lock the page (nav.js keeps it that way). Entering from mid-page left the reader
   *  there: Orchestrate's sticky toolbar pinned to the top of the window and covered the
   *  node palette, and at 360 the canvas scrolled out of sight entirely with only the
   *  Mermaid output on screen (signed-in QA, 10 Dec 2026, 360/390/430 — palette top at
   *  y -38, the 296px bar over the canvas). Full screen means the page IS the screen, so
   *  it starts at the page's top, where the person's own tools and canvas are.
   *
   *  On desktop focus mode locks the body to the window and the document does not scroll,
   *  so this is a no-op there; the pages' own landing loops (orchestrate's openOnEditor)
   *  abort on the pointerdown of the very tap that enters, so nothing fights this. */
  function bringWorkspaceToTop() {
    try { window.scrollTo(0, 0); } catch (e) { /* old browsers */ }
  }

  function enter() {
    var name = pageName();
    if (!name) return;
    root.classList.add(CLASS);
    writePref(name, true);
    paintButton();
    requestNative();
    relayout();
    bringWorkspaceToTop();
    notify();
  }

  function exit() {
    var name = pageName();
    root.classList.remove(CLASS);
    if (name) writePref(name, false);
    paintButton();
    leaveNative();
    relayout();
    notify();
  }

  function toggle() {
    if (isOn()) exit();
    else enter();
  }

  /** Reconcile the class with the page that is showing now. */
  function sync() {
    var name = pageName();
    var btn = toggleButton();
    if (!name || !btn) {
      if (isOn()) { root.classList.remove(CLASS); leaveNative(); relayout(); }
      return;
    }
    var want = readPref(name);
    if (want === isOn()) { paintButton(); return; }
    if (want) root.classList.add(CLASS);
    else { root.classList.remove(CLASS); leaveNative(); }
    paintButton();
    relayout();
    notify();
  }

  // ── before the first paint (hard load) ────────────────────────────────────
  // Only a page that DECLARES itself a workspace restores anything, so a page that
  // happens to inherit the class from a soft hop cannot hide chrome it never hid.
  if (root.getAttribute("data-bz-fullscreen")) {
    var early = pageName();
    if (early && readPref(early)) root.classList.add(CLASS);
  }

  // ── the wire ──────────────────────────────────────────────────────────────
  // Capture phase and on the document: the button is replaced by every soft hop, and
  // one listener that survives the swap beats re-binding per page.
  document.addEventListener(
    "click",
    function (e) {
      var t = e.target;
      var btn = t && t.closest ? t.closest("[data-bz-fullscreen-toggle]") : null;
      if (!btn) return;
      // A <button> has no default action; a link-shaped toggle must not navigate.
      if (e.preventDefault) e.preventDefault();
      toggle();
    },
    true
  );

  document.addEventListener(
    "keydown",
    function (e) {
      if (e.key !== "Escape" && e.key !== "Esc") return;
      if (!isOn()) return;
      // Esc leaves in BOTH modes. With the API the browser usually takes Esc itself and
      // the page never sees it (fullscreenchange then arrives with the element gone) —
      // but not every build delivers it that way: headless Chrome, Electron and some
      // embedded webviews hand the key to the page while fullscreenElement is still set.
      // There the old "the browser owns this" early return made Esc do nothing at all.
      // exit() is idempotent, so the path where both fire costs nothing.
      exit();
      // One Esc, one meaning while the chrome is gone — and the page's own Esc (Sketch
      // finishes a polygon with it) cannot fire underneath us and do a second thing.
      if (e.preventDefault) e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
    },
    true
  );

  // Left full screen some other way (the browser's own Esc, a phone gesture, another
  // script calling exitFullscreen): the class has to follow, or the chrome would stay
  // hidden with no way back.
  function onFullscreenChange() {
    // The browser's answer landed: repaint "api"/"css"/"off" before deciding anything.
    paintButton();
    if (nativeOn()) return;
    if (!isOn()) return;
    exit();
  }
  document.addEventListener("fullscreenchange", onFullscreenChange);
  document.addEventListener("webkitfullscreenchange", onFullscreenChange);

  // Soft hops: the shell fires bz:page once the new page is in the document.
  window.addEventListener("bz:page", sync);

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", sync);
  else sync();

  window.BeeZillaFullscreen = {
    on: isOn,
    page: pageName,
    enter: enter,
    exit: exit,
    toggle: toggle,
    sync: sync,
  };
})();
