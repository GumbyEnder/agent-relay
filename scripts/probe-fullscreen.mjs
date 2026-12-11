#!/usr/bin/env node
/**
 * probe-fullscreen.mjs — CR-51 on a BUILT server: the full-screen toggle on
 * /buzzy/orchestrate and /buzzy/sketch.
 *
 * The unit test (test-fullscreen.mjs) drives the module against a stub DOM. This is
 * the other half — the real pages, the real nav.js chrome, a real browser — because
 * the first attempt at this card had the class on and the chrome still on screen:
 * nav.js rewrites a page's linked stylesheets so they cannot reach #bzHead, and the
 * rule has to live in the sheet nav.js injects instead. Only a browser can prove that.
 *
 * For each page it asserts, with numbers:
 *   - the toggle exists in the page's OWN toolbar and is on screen,
 *   - clicking it puts the class on and #bzChromeHead / #bzHead / #bzDock go to
 *     display:none, while the page's toolbar stays visible,
 *   - #bzPage becomes the window (height within 2px of innerHeight),
 *   - the canvas's backing store follows the new size (Sketch: width == CSS width
 *     * devicePixelRatio) — a class change fires no window resize by itself,
 *   - the choice is in localStorage as bz_fullscreen_<page>,
 *   - a reload restores it as CSS mode (no gesture, so no native request),
 *   - Esc leaves, and the chrome comes back,
 *   - a soft hop to another page drops full screen, and the stored choice survives,
 *   - on phone widths the page keeps its own tools above the canvas and never locks or
 *     pans sideways (the PR #683 hold), and
 *   - entering FROM A SCROLLED POSITION starts the reader at the top of the page — the
 *     signed-in QA of 10 Dec 2026 entered from the editor on a phone and was left under
 *     the sticky toolbar with the palette off screen and the canvas gone.
 *
 * A second context runs with requestFullscreen removed, so the CSS-only path (the
 * one iOS Safari takes) gets Esc exercised for real.
 *
 * Usage: node scripts/probe-fullscreen.mjs [base-url]
 *   base-url defaults to http://127.0.0.1:7471 (a local `node .output/server/index.mjs`).
 *   BZ_PROBE_CDP: reuse a hidden test browser (never close that browser).
 *   BZ_PROBE_COOKIE: local dev-auth cookie; BZ_PROBE_SHOTS: screenshot directory.
 */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BASE = (process.argv[2] || "http://127.0.0.1:7471").replace(/\/$/, "");
const SHOTS = process.env.BZ_PROBE_SHOTS || join(ROOT, ".probe-fullscreen");
mkdirSync(SHOTS, { recursive: true });

let pass = 0;
const fails = [];
function check(name, cond, detail) {
  if (cond) { pass++; console.log("  ok   " + name + (detail ? "  [" + detail + "]" : "")); return; }
  fails.push(name + (detail ? " — " + detail : ""));
  console.log("  FAIL " + name + (detail ? "  [" + detail + "]" : ""));
}

/** Everything the probe needs to know about the page, read in one round trip. */
const READ = () => {
  const disp = (el) => (el ? getComputedStyle(el).display : "absent");
  const box = (el) => (el ? el.getBoundingClientRect() : null);
  const page = document.getElementById("bzPage");
  const btn = document.querySelector("[data-bz-fullscreen-toggle]");
  const board = document.getElementById("board");
  const app = document.getElementById("app");
  return {
    cls: document.documentElement.className,
    fs: document.documentElement.getAttribute("data-bz-fs"),
    header: disp(document.querySelector("header.bz-chrome-head")),
    head: disp(document.getElementById("bzHead")),
    dock: disp(document.getElementById("bzDock")),
    pageH: page ? Math.round(box(page).height) : null,
    pageTop: page ? Math.round(box(page).top) : null,
    appH: app ? Math.round(box(app).height) : null,
    innerH: window.innerHeight,
    native: !!document.fullscreenElement,
    stored: Object.keys(localStorage)
      .filter((k) => k.indexOf("bz_fullscreen_") === 0)
      .map((k) => k + "=" + localStorage.getItem(k)),
    buttons: document.querySelectorAll("[data-bz-fullscreen-toggle]").length,
    btn: btn
      ? {
          text: btn.textContent,
          pressed: btn.getAttribute("aria-pressed"),
          display: disp(btn),
          top: Math.round(box(btn).top),
          h: Math.round(box(btn).height),
        }
      : null,
    board:
      board && board.tagName === "CANVAS"
        ? { cssW: board.clientWidth, cssH: board.clientHeight, w: board.width, h: board.height, dpr: devicePixelRatio }
        : null,
  };
};

const near = (a, b, tol = 2) => Math.abs(a - b) <= tol;

async function settle(page, ms = 350) {
  await page.waitForTimeout(ms);
}

const browser = process.env.BZ_PROBE_CDP
  ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP)
  : await chromium.launch({ headless: true, args: ["--mute-audio"] });
const contexts = new Set();
async function context(options) {
  const ctx = await browser.newContext(options);
  contexts.add(ctx);
  // Silent verification even when the shared browser's launch flags are unavailable.
  await ctx.addInitScript(() => {
    Object.defineProperty(HTMLMediaElement.prototype, "play", { value: function () { this.muted = true; return Promise.resolve(); } });
    for (const key of ["AudioContext", "webkitAudioContext"]) {
      Object.defineProperty(window, key, { value: function () { throw Error("Audio disabled for silent probe"); } });
    }
    if (window.speechSynthesis) Object.defineProperty(window.speechSynthesis, "speak", { value: function () {} });
  });
  await ctx.route("**/*", (route) => {
    const request = route.request();
    return request.url().startsWith(BASE + "/") && request.resourceType() !== "media" ? route.continue() : route.abort();
  });
  const silent = await ctx.newPage();
  await silent.goto("about:blank");
  if (!await silent.evaluate(() => HTMLMediaElement.prototype.play.toString().includes("this.muted = true") && AudioContext.toString().includes("Audio disabled"))) {
    throw Error("Silent playback controls not active");
  }
  await silent.close();
  if (process.env.BZ_PROBE_COOKIE) {
    const at = process.env.BZ_PROBE_COOKIE.indexOf("=");
    await ctx.addCookies([{ name: process.env.BZ_PROBE_COOKIE.slice(0, at), value: process.env.BZ_PROBE_COOKIE.slice(at + 1), url: BASE }]);
  }
  return ctx;
}

function canvasMajority(tag, board, height) {
  const visible = board ? Math.max(0, Math.min(height, board.bottom) - Math.max(0, board.top)) : 0;
  check(tag + ": the canvas occupies most of the viewport without scrolling", visible > height / 2,
    "visible=" + visible + " viewport=" + height + " board=" + JSON.stringify(board));
}

try {

/* ── 1. the pages, in a browser that can go native ─────────────────────────── */
for (const name of ["sketch", "orchestrate"]) {
  const ctx = await context({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  console.log("\n" + name + " — " + BASE + "/buzzy/" + name);

  await page.goto(BASE + "/buzzy/" + name, { waitUntil: "networkidle" });
  await page.waitForSelector("[data-bz-fullscreen-toggle]", { timeout: 10000 });
  await settle(page);

  const s0 = await page.evaluate(READ);
  check(name + ": exactly one toggle button", s0.buttons === 1, "count=" + s0.buttons);
  check(name + ": it is in the page's own toolbar and on screen", s0.btn && s0.btn.display !== "none" && s0.btn.h > 0, JSON.stringify(s0.btn));
  check(name + ": starts with the chrome on screen", s0.header !== "none" && s0.head !== "none", "header=" + s0.header + " head=" + s0.head);
  check(name + ": starts outside full screen", s0.cls.indexOf("bz-focus") < 0, "class=" + s0.cls);

  await page.click("[data-bz-fullscreen-toggle]");
  await settle(page, 500);
  const s1 = await page.evaluate(READ);
  await page.screenshot({ path: join(SHOTS, name + "-full.png") });
  check(name + ": ENTER class is on", s1.cls.indexOf("bz-focus") >= 0, "class=" + s1.cls);
  check(name + ": ENTER the site header is gone", s1.header === "none", "display=" + s1.header);
  check(name + ": ENTER Talk's website header is gone", s1.head === "none", "display=" + s1.head);
  check(name + ": ENTER the settings gear is gone", s1.dock === "none", "display=" + s1.dock);
  check(name + ": ENTER the page is the window", near(s1.pageH, s1.innerH), "pageH=" + s1.pageH + " innerH=" + s1.innerH);
  check(name + ": ENTER the page starts at the top", near(s1.pageTop, 0), "top=" + s1.pageTop);
  check(name + ": ENTER the page's own toggle is still reachable", s1.btn && s1.btn.display !== "none" && s1.btn.h > 0, JSON.stringify(s1.btn));
  check(name + ": ENTER the button offers the way out", s1.btn && s1.btn.text === "Exit full screen" && s1.btn.pressed === "true", JSON.stringify(s1.btn));
  check(name + ": ENTER the choice is stored", s1.stored.indexOf("bz_fullscreen_" + name + "=1") >= 0, JSON.stringify(s1.stored));
  check(name + ": ENTER state is truthful", s1.fs === (s1.native ? "api" : "css"), "data-bz-fs=" + s1.fs + " native=" + s1.native);
  if (name === "orchestrate") {
    check(name + ": ENTER the editor fills the window", near(s1.appH, s1.innerH), "appH=" + s1.appH + " innerH=" + s1.innerH);
  }
  if (s0.board) {
    check(
      name + ": ENTER the canvas backing store follows the new size",
      s1.board && near(s1.board.w, Math.round(s1.board.cssW * s1.board.dpr), 3) && near(s1.board.h, Math.round(s1.board.cssH * s1.board.dpr), 3),
      JSON.stringify(s1.board)
    );
  }

  // Esc, both halves — headless Chromium swallows a real Esc press while it is in
  // native full screen (there is no browser UI to take it), so the probe drives the
  // two paths a person has instead: the keydown the page can see, and the browser
  // leaving by itself (exactly what Esc does when the browser takes the key).
  await page.evaluate(() => document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
  await settle(page, 400);
  const s2 = await page.evaluate(READ);
  check(name + ": ESC (page sees it) leaves", s2.cls.indexOf("bz-focus") < 0 && s2.native === false, "class=" + s2.cls + " native=" + s2.native);
  check(name + ": ESC (page sees it) brings the chrome back", s2.header !== "none" && s2.head !== "none", "header=" + s2.header + " head=" + s2.head);
  check(name + ": ESC (page sees it) clears the stored choice", s2.stored.length === 0, JSON.stringify(s2.stored));
  check(name + ": ESC no page errors", errors.length === 0, errors.join(" | "));

  // The browser's own way out: fullscreenchange with no element must take the class
  // with it, or the chrome would stay hidden with no way back.
  await page.click("[data-bz-fullscreen-toggle]");
  await settle(page, 400);
  const b1 = await page.evaluate(READ);
  check(name + ": re-entered for the browser-exit test", b1.cls.indexOf("bz-focus") >= 0, "class=" + b1.cls);
  await page.evaluate(() => (document.fullscreenElement ? document.exitFullscreen().catch(() => {}) : null));
  await settle(page, 500);
  const b2 = await page.evaluate(READ);
  check(name + ": BROWSER-EXIT (Esc in native) takes the class with it", b2.cls.indexOf("bz-focus") < 0, "class=" + b2.cls + " native=" + b2.native);
  check(name + ": BROWSER-EXIT brings the chrome back", b2.header !== "none" && b2.head !== "none", "header=" + b2.header + " head=" + b2.head);
  check(name + ": BROWSER-EXIT clears the stored choice", b2.stored.length === 0, JSON.stringify(b2.stored));

  // Remembered across a reload (CSS mode only — the API needs a gesture).
  await page.click("[data-bz-fullscreen-toggle]");
  await settle(page, 400);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForSelector("[data-bz-fullscreen-toggle]", { timeout: 10000 });
  await settle(page, 400);
  const s3 = await page.evaluate(READ);
  check(name + ": RELOAD restores full screen", s3.cls.indexOf("bz-focus") >= 0, "class=" + s3.cls);
  check(name + ": RELOAD restores it as CSS mode, not a fake native one", s3.fs === "css", "data-bz-fs=" + s3.fs);
  check(name + ": RELOAD keeps the chrome hidden", s3.header === "none" && s3.head === "none", "header=" + s3.header + " head=" + s3.head);
  check(name + ": RELOAD the page is the window", near(s3.pageH, s3.innerH), "pageH=" + s3.pageH + " innerH=" + s3.innerH);
  await page.screenshot({ path: join(SHOTS, name + "-restored.png") });
  await page.click("[data-bz-fullscreen-toggle]");
  await settle(page, 300);
  const s4 = await page.evaluate(READ);
  check(name + ": the button leaves again", s4.cls.indexOf("bz-focus") < 0 && s4.stored.length === 0, "class=" + s4.cls);
  await ctx.close();
}

/* ── 2. CSS-only full screen (requestFullscreen unavailable) ──────────────── */
{
  const ctx = await context({ viewport: { width: 1280, height: 800 } });
  await ctx.addInitScript(() => {
    try {
      delete Element.prototype.requestFullscreen;
      delete Element.prototype.webkitRequestFullscreen;
      delete Document.prototype.exitFullscreen;
      delete Document.prototype.webkitExitFullscreen;
    } catch (e) { /* nothing to do */ }
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  console.log("\ncss-only (no Fullscreen API) — /buzzy/orchestrate");
  await page.goto(BASE + "/buzzy/orchestrate", { waitUntil: "networkidle" });
  await page.waitForSelector("[data-bz-fullscreen-toggle]", { timeout: 10000 });
  await settle(page);
  await page.click("[data-bz-fullscreen-toggle]");
  await settle(page, 400);
  const c1 = await page.evaluate(READ);
  check("no API: the class still carries full screen", c1.cls.indexOf("bz-focus") >= 0, "class=" + c1.cls);
  check("no API: the chrome is still hidden", c1.header === "none" && c1.head === "none", "header=" + c1.header + " head=" + c1.head);
  check("no API: the page is the window", near(c1.pageH, c1.innerH), "pageH=" + c1.pageH + " innerH=" + c1.innerH);
  check("no API: state says css", c1.fs === "css", "data-bz-fs=" + c1.fs);
  await page.keyboard.press("Escape");
  await settle(page, 300);
  const c2 = await page.evaluate(READ);
  check("no API: Esc leaves", c2.cls.indexOf("bz-focus") < 0 && c2.header !== "none", "class=" + c2.cls + " header=" + c2.header);
  check("no API: no page errors", errors.length === 0, errors.join(" | "));
  await ctx.close();
}

/* ── 3. a soft hop must not carry full screen onto another page ───────────── */
{
  const ctx = await context({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  console.log("\nsoft hop — sketch → talk → sketch");
  await page.goto(BASE + "/buzzy/sketch", { waitUntil: "networkidle" });
  await page.waitForSelector("[data-bz-fullscreen-toggle]", { timeout: 10000 });
  await settle(page);
  await page.click("[data-bz-fullscreen-toggle]");
  await settle(page, 400);
  const h1 = await page.evaluate(READ);
  check("hop: sketch is in full screen", h1.cls.indexOf("bz-focus") >= 0, "class=" + h1.cls);

  await page.evaluate(() => window.BeeZillaShell.go("/buzzy/talk"));
  await page.waitForFunction(() => /\/buzzy\/talk$/.test(location.pathname), { timeout: 15000 }).catch(() => {});
  await settle(page, 900);
  const h2 = await page.evaluate(READ);
  check("hop: Talk does not inherit full screen", h2.cls.indexOf("bz-focus") < 0, "class=" + h2.cls + " url=" + page.url());
  check("hop: Talk shows its chrome", h2.header !== "none", "header=" + h2.header);

  await page.evaluate(() => window.BeeZillaShell.go("/buzzy/sketch"));
  await page.waitForFunction(() => /\/buzzy\/sketch$/.test(location.pathname), { timeout: 15000 }).catch(() => {});
  await settle(page, 900);
  const h3 = await page.evaluate(READ);
  check("hop: back on Sketch, its own remembered choice comes back", h3.cls.indexOf("bz-focus") >= 0, "class=" + h3.cls);
  check("hop: still one button, not a second one", h3.buttons === 1, "buttons=" + h3.buttons);
  await ctx.close();
}

/* ── 4. phone widths: full screen must not clip the page's own tools ──────── */
/**
 * A phone stacks the page's own tools above the canvas, so the page is meant to be
 * taller than the screen and the document is the scroller. Full screen may hide the
 * SITE chrome; it may not lock the page to one screen. Before the fix the lock did
 * exactly that: Orchestrate's palette was crushed to 38–52px (one middle card, the
 * first nodes above it), and Sketch's canvas sat at y≈713 with Create at y≈1153 —
 * 350px below an 800px viewport with nothing able to scroll (buzzygrok, PR #683 hold).
 */
const PHONE_READ = () => {
  const view = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right), w: Math.round(b.width), h: Math.round(b.height) };
  };
  const doc = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { top: Math.round(b.top + window.scrollY), bottom: Math.round(b.bottom + window.scrollY), h: Math.round(b.height) };
  };
  const disp = (el) => (el ? getComputedStyle(el).display : "absent");
  const page = document.getElementById("bzPage");
  const pal = document.getElementById("palette");
  const cards = Array.from(document.querySelectorAll(".pal-item"));
  const board = document.getElementById("board");
  const toggle = document.querySelector("[data-bz-fullscreen-toggle]");
  return {
    cls: document.documentElement.className,
    fs: document.documentElement.getAttribute("data-bz-fs"),
    header: disp(document.querySelector("header.bz-chrome-head")),
    head: disp(document.getElementById("bzHead")),
    dock: disp(document.getElementById("bzDock")),
    bodyOverflow: getComputedStyle(document.body).overflow,
    bodyHeight: getComputedStyle(document.body).height,
    pageHeight: page ? getComputedStyle(page).height : null,
    innerH: window.innerHeight,
    scrollH: document.documentElement.scrollHeight,
    scrollW: document.documentElement.scrollWidth,
    clientW: document.documentElement.clientWidth,
    scrollY: Math.round(window.scrollY),
    page: doc(page),
    palette: pal
      ? { ...doc(pal), display: getComputedStyle(pal).display, clientW: pal.clientWidth, scrollW: pal.scrollWidth }
      : null,
    cards: cards.length
      ? {
          n: cards.length,
          rowSpread:
            Math.max(...cards.map((c) => Math.round(c.getBoundingClientRect().top))) -
            Math.min(...cards.map((c) => Math.round(c.getBoundingClientRect().top))),
          first: doc(cards[0]),
          last: doc(cards[cards.length - 1]),
          firstView: view(cards[0]),
        }
      : null,
    canvasWrap: doc(document.getElementById("canvasWrap")),
    board:
      board && board.tagName === "CANVAS"
        ? { ...view(board), cssW: board.clientWidth, cssH: board.clientHeight, w: board.width, h: board.height, dpr: devicePixelRatio }
        : null,
    work: doc(document.getElementById("work")),
    toggle: toggle ? { ...doc(toggle), view: view(toggle) } : null,
  };
};

/** Scroll an element into view like a thumb would, then report where it landed. */
async function reveal(page, selector) {
  return await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    el.scrollIntoView({ block: "center", inline: "nearest" });
    const b = el.getBoundingClientRect();
    return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height), onScreen: b.bottom > 0 && b.top < window.innerHeight };
  }, selector);
}

for (const name of ["orchestrate", "sketch"]) {
  for (const width of [360, 390, 430]) {
    const ctx = await context({ viewport: { width, height: 800 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    // Exercise the phone's CSS-only path too (iOS has no requestFullscreen).
    await ctx.addInitScript(() => { delete Element.prototype.requestFullscreen; delete Element.prototype.webkitRequestFullscreen; });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const tag = name + "@" + width + " full screen";
    console.log("\n" + name + " " + width + "x800 — full screen on a phone");

    await page.goto(BASE + "/buzzy/" + name, { waitUntil: "networkidle" });
    await page.waitForSelector("[data-bz-fullscreen-toggle]", { timeout: 10000 });
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page, 200);
    await page.click("[data-bz-fullscreen-toggle]");
    await settle(page, 600);
    const s = await page.evaluate(PHONE_READ);

    check(tag + ": the class is on and the site chrome is hidden", s.cls.indexOf("bz-focus") >= 0 && s.header === "none" && s.head === "none", "class=" + s.cls + " header=" + s.header + " head=" + s.head);
    check(tag + ": the page is not locked to one screen (body can scroll)", s.bodyOverflow !== "hidden", "body overflow=" + s.bodyOverflow + " height=" + s.bodyHeight);
    check(tag + ": the page grows past the phone screen instead of clipping", s.scrollH > s.innerH && s.pageHeight !== s.innerH + "px", "scrollH=" + s.scrollH + " pageH=" + s.pageHeight + " innerH=" + s.innerH);
    const scrolled = await page.evaluate(() => { window.scrollTo(0, document.documentElement.scrollHeight); return Math.round(window.scrollY); });
    await settle(page, 200);
    check(tag + ": the document really scrolls", scrolled > 0, "scrollY=" + scrolled);
    await page.evaluate(() => window.scrollTo(0, 0));
    await settle(page, 200);
    // …and it must not scroll SIDEWAYS. A page whose own bar is wider than the phone
    // (Sketch's Create bar reaches x=426 on a 360px screen) used to hand that extra
    // width to the document, so one swipe panned the whole page (scrollX 66 at 360,
    // 36 at 390). The horizontal axis is clipped in focus mode, the vertical is not.
    const sideways = await page.evaluate(() => {
      window.scrollTo(500, 0);
      const x = Math.round(window.scrollX);
      window.scrollTo(0, 0);
      return { x, scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth, innerW: window.innerWidth };
    });
    check(tag + ": the document is exactly as wide as the viewport", sideways.scrollW <= sideways.innerW && sideways.clientW <= sideways.innerW, "scrollW=" + sideways.scrollW + " clientW=" + sideways.clientW + " innerW=" + sideways.innerW);
    check(tag + ": the page cannot be panned sideways", sideways.x === 0, "scrollX after scrollTo(500,0)=" + sideways.x);

    if (name === "orchestrate") {
      check(tag + ": the palette is a usable strip, not a crushed column", s.palette && s.palette.h >= 40 && s.palette.h <= 120 && s.palette.display === "flex", JSON.stringify(s.palette));
      check(tag + ": the node cards sit on ONE row", s.cards && s.cards.n >= 10 && s.cards.rowSpread <= 2, s.cards ? "n=" + s.cards.n + " rowSpread=" + s.cards.rowSpread + "px" : "no cards");
      check(tag + ": the strip scrolls sideways to every node", s.palette && s.palette.scrollW > s.palette.clientW, s.palette ? "scrollW=" + s.palette.scrollW + " clientW=" + s.palette.clientW : "no palette");
      const firstCard = await page.evaluate(() => {
        const pal = document.getElementById("palette");
        const card = document.querySelector(".pal-item");
        pal.scrollLeft = 0;
        const a = card.getBoundingClientRect();
        const p = pal.getBoundingClientRect();
        return { cardLeft: Math.round(a.left), palLeft: Math.round(p.left), cardH: Math.round(a.height), onRow: a.bottom > p.top && a.top < p.bottom };
      });
      check(tag + ": the FIRST node is on the strip, not scrolled above it", firstCard.cardLeft >= firstCard.palLeft - 1 && firstCard.onRow && firstCard.cardH >= 40, JSON.stringify(firstCard));
      const pal = await reveal(page, "#palette");
      check(tag + ": the palette strip can be scrolled back into view", pal && pal.onScreen && pal.h >= 40, JSON.stringify(pal));
      const canvas = await reveal(page, "#canvasWrap");
      check(tag + ": the canvas is reachable and keeps its floor", canvas && canvas.onScreen && canvas.h >= 240, JSON.stringify(canvas));
      const insp = await reveal(page, "#inspector");
      check(tag + ": the inspector is reachable", insp && insp.onScreen && insp.h >= 40, JSON.stringify(insp));
    } else {
      canvasMajority(tag, s.board, s.innerH);
      await page.screenshot({ path: join(SHOTS, "canvas-entry-" + width + ".png") });
      check(tag + ": More is visible and hittable on entry", await page.locator("#toolSheetBtn").evaluate((el) => {
        const r = el.getBoundingClientRect();
        return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth &&
          document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("button") === el;
      }));
      const tools = page.locator("#toolbar [data-tool]");
      check(tag + ": all tools remain reachable in the compact strip", await tools.count() === 22 && await page.evaluate(() => {
        const bar = document.getElementById("toolbar");
        const tools = Array.from(bar.querySelectorAll("[data-tool]"));
        return getComputedStyle(bar).flexWrap === "nowrap" && tools.every((tool) => {
          tool.scrollIntoView({ block: "nearest", inline: "center" });
          const r = tool.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest("[data-tool]") === tool;
        });
      }));
      await page.click("#toolSheetBtn");
      const openBoard = await page.evaluate(PHONE_READ);
      check(tag + ": options open without moving the canvas", near(openBoard.board.top, s.board.top) && near(openBoard.board.h, s.board.h));
      check(tag + ": the options toggle reports open", await page.locator("#toolSheetBtn").getAttribute("aria-expanded") === "true");
      for (const id of ["size", "tol", "colorP", "palette", "opMode", "canvasBtn"]) {
        await page.locator("#" + id).scrollIntoViewIfNeeded();
        check(tag + ": options reach " + id, await page.locator("#" + id).isVisible() && await page.locator("#" + id).evaluate((el) => {
          const r = el.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth;
        }));
      }
      await page.locator("#size").fill("12");
      check(tag + ": the size slider still works", await page.locator("#sizeVal").textContent() === "12");
      await page.screenshot({ path: join(SHOTS, "options-open-" + width + ".png") });
      await page.click("#toolSheetBtn");
      check(tag + ": the options close explicitly", await page.locator("#toolSheetBtn").getAttribute("aria-expanded") === "false" && !(await page.locator("#toolSheet").isVisible()));
      await page.locator('[data-tool="pencil"]').click();
      const beforeStroke = await page.evaluate(() => window.__bzSketch.board().strokes.length);
      const drawing = await page.locator("#board").boundingBox();
      await page.mouse.move(drawing.x + 40, drawing.y + 40);
      await page.mouse.down();
      await page.mouse.move(drawing.x + 120, drawing.y + 90, { steps: 8 });
      await page.mouse.up();
      check(tag + ": the visible canvas accepts a drawing", await page.evaluate((before) => window.__bzSketch.board().strokes.length === before + 1, beforeStroke));
      await page.click("#toolSheetBtn");
      await page.mouse.click(drawing.x + 30, drawing.y + 20);
      check(tag + ": an outside press keeps options open", await page.locator("#toolSheetBtn").getAttribute("aria-expanded") === "true");
      await page.keyboard.press("Escape");
      check(tag + ": Esc closes options before leaving full screen", await page.locator("#toolSheetBtn").getAttribute("aria-expanded") === "false" && await page.evaluate(() => document.documentElement.classList.contains("bz-focus")));
      await page.reload({ waitUntil: "networkidle" });
      await settle(page);
      const restored = await page.evaluate(PHONE_READ);
      canvasMajority(tag + " restored", restored.board, restored.innerH);
      check(tag + ": reload restores CSS full screen with options closed", restored.fs === "css" && await page.locator("#toolSheetBtn").getAttribute("aria-expanded") === "false");
      const board = await reveal(page, "#board");
      check(tag + ": the drawing canvas is reachable", board && board.onScreen && board.h >= 200, JSON.stringify(board));
      const create = await reveal(page, "#create");
      check(tag + ": the Create bar is reachable", create && create.onScreen && create.h >= 20, JSON.stringify(create));
      const b = await page.evaluate(() => { const c = document.getElementById("board"); return { w: c.width, h: c.height, cssW: c.clientWidth, cssH: c.clientHeight, dpr: devicePixelRatio }; });
      check(tag + ": the canvas backing store still follows its box", near(b.w, Math.round(b.cssW * b.dpr), 3) && near(b.h, Math.round(b.cssH * b.dpr), 3), JSON.stringify(b));
    }

    const back = await reveal(page, "[data-bz-fullscreen-toggle]");
    check(tag + ": the way out is still on screen", back && back.onScreen && back.h > 0, JSON.stringify(back));
    await page.screenshot({ path: join(SHOTS, "phone-" + name + "-" + width + ".png") });
    check(tag + ": no page errors", errors.length === 0, errors.join(" | "));
    await ctx.close();
  }
}

/* ── 5. entering from a scrolled position — the phone QA of 10 Dec 2026 ─────── */
/**
 * Signed-in QA (buzzygrok, 10 Dec 2026) entered full screen FROM THE EDITOR on a phone:
 * scroll down to the editor, tap Full screen. The page kept its scroll — Orchestrate's
 * sticky toolbar (296px tall at 360 wide) pinned over the node palette, the palette top
 * sat at y -38 above the viewport, and at 360 the canvas was gone with only the Mermaid
 * output on screen. Desktop passed because there the body is locked to the window; a
 * phone stacks the page taller than the screen and the document scrolls, so the position
 * carried over. Every section above enters from scrollY 0 — which is how this reached
 * live QA. These are the QA's steps: load at the phone width (360x780 as reported),
 * scroll to the editor, press the toggle, measure. Full screen must start the reader at
 * the top of the page, where the page's own tools and canvas are.
 */
const ENTRY_READ = () => {
  const vp = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height) };
  };
  const disp = (el) => (el ? getComputedStyle(el).display : "absent");
  return {
    cls: document.documentElement.className,
    header: disp(document.querySelector("header.bz-chrome-head")),
    head: disp(document.getElementById("bzHead")),
    scrollY: Math.round(window.scrollY),
    innerH: window.innerHeight,
    bar: vp(document.querySelector(".orch-bar")),
    palette: vp(document.getElementById("palette")),
    canvasWrap: vp(document.getElementById("canvasWrap")),
    board: vp(document.getElementById("board")),
    outputPane: vp(document.getElementById("outputPane")),
  };
};

for (const name of ["orchestrate", "sketch"]) {
  for (const width of [360, 390, 430]) {
    const ctx = await context({ viewport: { width, height: 780 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const tag = name + "@" + width + " enter-from-editor";
    console.log("\n" + name + " " + width + "x780 — full screen entered from the editor (phone QA)");

    await page.goto(BASE + "/buzzy/" + name, { waitUntil: "networkidle" });
    await page.waitForSelector("[data-bz-fullscreen-toggle]", { timeout: 10000 });
    // Orchestrate's own landing loop re-pins the page to the toolbar for 2.5s after
    // load and fights a programmatic scroll; a person's thumb ends it on the first
    // touch, so end it here the same way before moving the page.
    await page.evaluate(() => window.dispatchEvent(new Event("touchstart", { bubbles: true })));
    await settle(page, 200);
    // The QA's scroll: down to the editor, away from the top. Orchestrate's editor is
    // the output pane under the canvas; Sketch's lower half is the Create bar's row.
    const landed = await reveal(page, name === "orchestrate" ? "#outputPane" : "#create");
    await settle(page, 300);
    const pre = await page.evaluate(ENTRY_READ);
    check(tag + ": the page really is scrolled when full screen is pressed", pre.scrollY > 0 && !!landed && landed.onScreen, "scrollY=" + pre.scrollY + " landed=" + JSON.stringify(landed));

    await page.click("[data-bz-fullscreen-toggle]");
    await settle(page, 600);
    const s = await page.evaluate(ENTRY_READ);
    await page.screenshot({ path: join(SHOTS, "enter-from-editor-" + name + "-" + width + ".png") });

    check(tag + ": ENTER class is on and the site chrome is hidden", s.cls.indexOf("bz-focus") >= 0 && s.header === "none" && s.head === "none", "class=" + s.cls + " header=" + s.header + " head=" + s.head);
    check(tag + ": ENTER the page starts at its top, not where the reader was", s.scrollY === 0, "scrollY=" + s.scrollY + " (was " + pre.scrollY + ")");
    if (name === "orchestrate") {
      check(tag + ": ENTER the node palette is on screen, not above it", s.palette && s.palette.top >= -1 && s.palette.bottom > 0, JSON.stringify(s.palette));
      check(tag + ": ENTER the sticky toolbar does not cover the palette", s.bar && s.palette && s.bar.bottom <= s.palette.top + 2, "bar=" + JSON.stringify(s.bar) + " palette=" + JSON.stringify(s.palette));
      check(tag + ": ENTER the canvas is on screen, not gone", s.canvasWrap && s.canvasWrap.top < s.innerH && s.canvasWrap.bottom > 0, JSON.stringify(s.canvasWrap) + " innerH=" + s.innerH);
      check(tag + ": ENTER the output pane stays below, reachable by scrolling", s.outputPane && s.outputPane.top >= 0, JSON.stringify(s.outputPane));
    } else {
      canvasMajority(tag, s.board, s.innerH);
    }
    check(tag + ": no page errors", errors.length === 0, errors.join(" | "));
    await ctx.close();
  }
}

} finally {
  if (browser.isConnected()) for (const ctx of contexts) await ctx.close();
  if (!process.env.BZ_PROBE_CDP) await browser.close();
}
console.log("\n" + (fails.length ? fails.length + " FAILED" : pass + " passed") + "  (screenshots in " + SHOTS + ")");
if (fails.length) {
  fails.forEach((f) => console.log("  - " + f));
  process.exit(1);
}
process.exit(0);
