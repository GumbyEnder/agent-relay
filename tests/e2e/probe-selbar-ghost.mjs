// probe-selbar-ghost.mjs — reproduce/verify the P1 whiteboard selection-bar ghost click.
//
// Bug (buzzygrok QA, 2026-12-27, fad61af5): on touch, one tap on a card title
// selects it AND the tap's synthesized click fires whichever selection-bar
// button landed under the finger (360: note deleted 2/2, 390: area created,
// 430: "Sell this orchestration" opened).
//
// Mechanism under test: the bar is shown synchronously from the card's
// pointerdown handler, so by the time the browser dispatches the tap's
// `click`, the bar is already under the finger (positionSelbar clamps it into
// the viewport and #903's wrap made it tall enough to cover the tap point).
//
// Usage: node tests/e2e/probe-selbar-ghost.mjs [port]
//   port defaults to 3999 (start with: PORT=3999 node .output/server/index.mjs)
//
// For each width in [1280, 360, 390, 430], twice:
//   1. open the talk board, inject one note card via BeeZillaWhiteboard.addTo
//   2. instrument document with capture-phase pointer/mouse/click listeners
//   3. touchscreen-tap the note title once (real touch events + synthesized click)
//   4. PASS =*** tap's click did NOT land DELIVERED in the selection bar — a swallowed
//      one (defaultPrevented, the #19963 capture-phase guard) is the fix working and is
//      reported as such. Note still selected, note still on the board. FAIL = delivered
//      ghost click, with the bar-vs-tap geometry. A detail-0 touch click (the 390/430
//      live shape, buzzygrok 2026-12-28) counts as a ghost too — pointerType tells it
//      apart from the detail-0 keyboard click that must survive.
//   4b. Synthetic detail-0 touch click on the Sell button (Playwright's tap carries
//      detail >= 1, so the real tap cannot exercise that path): must be swallowed with
//      the sell panel closed and no area created. Then an intentional touch on the Area
//      button (press AFTER the bar is shown): must be delivered — exactly 1 area.
//   5. Keyboard phase (360px): tap the note, focus the Area button, press Enter — a
//      detail-0 activation must survive the guard and create an area.
import { chromium } from "playwright";
import { mkdirSync } from "node:fs";

const PORT = process.argv[2] || "3999";
const BASE = `http://127.0.0.1:${PORT}`;
const WIDTHS = [1280, 360, 390, 430];
const RUNS = 2;
const SHOT_DIR = new URL("../../.ghost-probe-shots/", import.meta.url).pathname;
mkdirSync(SHOT_DIR, { recursive: true });

const INSTRUMENT = `(() => {
  window.__ev = [];
  const label = (e) => {
    const t = e.target && e.target.closest ? e.target : null;
    if (!t) return "?";
    const btn = t.closest(".wb-selbtn");
    if (btn) return "SELBAR:" + (btn.getAttribute("data-act") || btn.textContent.trim().slice(0, 16) || "?");
    if (t.closest(".wb-selbar")) return "SELBAR:bar";
    const card = t.closest(".wb-card");
    if (card) return "CARD:" + (card.className.match(/wb-k-(\\w+)/) || [,"?"])[1];
    return t.tagName + (t.className && typeof t.className === "string" ? "." + t.className.split(" ")[0] : "");
  };
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click"]) {
    document.addEventListener(type, (e) => {
      window.__ev.push({
        t: type, tgt: label(e), x: Math.round(e.clientX || 0), y: Math.round(e.clientY || 0),
        ts: Math.round(performance.now()),
        // clicks carry detail + pointerType + defaultPrevented so a swallowed ghost (the
        // #19963 guard) is distinguishable from a delivered one, and so a detail-0 touch
        // click (the 390/430 live shape, buzzygrok 2026-12-28) is told apart from the
        // detail-0 KEYBOARD click that must never be swallowed (pointerType "")
        ...(type === "click" ? { d: e.detail, pt: e.pointerType || "", p: e.defaultPrevented } : {}),
      });
    }, true);
  }
})()`;

async function runOnce(browser, width, run) {
  const ctx = await browser.newContext({
    hasTouch: true,
    viewport: { width, height: 800 },
    deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));

  // The talk page gates signed-out visitors client-side via /api/auth/get-session
  // (common.js). Stub a session so the whiteboard renders; the bug is pure client JS.
  await ctx.route("**/api/auth/get-session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ user: { id: "probe-user", email: "shane@veanox.com", name: "Shane" } }),
    }),
  );

  // NOTE: seeding localStorage before load does NOT work — whiteboard.js reset("talk")
  // runs on every visit and empties the local store (the old init-script seed was wiped
  // before the board mounted, so the note never rendered and the probe timed out).
  // The board's own GET /api/buzzy/whiteboards/talk is never stubbed, so the server
  // answers 401 (no cookie) and pull() keeps the local state — injecting after mount
  // via the public addTo() lands on the live board with no account round-trip.

  // Load once.
  await page.goto(`${BASE}/buzzy/talk`, { waitUntil: "networkidle" });
  // The Idea Board mounts only when opened; #boardToggle is inside the hidden
  // parking dock, so use the page's own opener (voice-stage.js).
  await page.evaluate(() => { if (window.bzOpenBoard) window.bzOpenBoard(false); });
  await page.waitForSelector("#obBoard .wb-panel", { timeout: 15000 });
  // Place the card through the public API once the engine is live (mount is synchronous,
  // so eng.live exists the instant bzOpenBoard returns). The fit below puts it in sight.
  await page.evaluate(() => {
    window.BeeZillaWhiteboard.addTo("talk", [{
      kind: "note",
      title: "Ghost probe note",
      body: "",
      url: "",
      contentType: "",
    }]);
  });
  await page.waitForSelector(".wb-card.wb-k-note", { timeout: 15000 });
  // Place the card where it can actually be tapped. addTo drops it at viewCentre, which
  // on a phone lands right of the room; the board then shows the "out of sight" badge
  // over it, and a tap at the title hits THAT instead of the card (the probe measured
  // exactly this at 360px before the fit). fit() is the board's own "put it in sight"
  // move, the same one the person gets from the fit button.
  await page.evaluate(() => { const b = window.BeeZillaWhiteboard.current(); if (b && b.fit) b.fit(); });
  await page.waitForTimeout(800); // the fit glides for 420ms

  const note = page.locator(".wb-card.wb-k-note").first();
  const title = note.locator(".wb-name").first();
  await title.waitFor({ timeout: 10000 });
  const box = await title.boundingBox();
  if (!box) throw new Error(`note title has no box at width ${width}`);
  const tap = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) };

  await page.evaluate(INSTRUMENT);
  await page.screenshot({ path: `${SHOT_DIR}${width}-run${run}-before.png` });

  // One tap on the title — real touch, exactly the QA repro.
  await page.touchscreen.tap(tap.x, tap.y);
  await page.waitForTimeout(400);

  const after = await page.evaluate(() => {
    const bar = document.querySelector(".wb-selbar");
    const barRect = bar && !bar.hidden ? bar.getBoundingClientRect().toJSON() : null;
    return {
      ev: window.__ev || [],
      barVisible: !!(bar && !bar.hidden && getComputedStyle(bar).display !== "none"),
      barRect,
      noteCount: document.querySelectorAll(".wb-card.wb-k-note").length,
      areaCount: document.querySelectorAll(".wb-card.wb-k-area").length,
      selected: !!document.querySelector(".wb-card.wb-on"),
      selectedIsNote: !!document.querySelector(".wb-card.wb-k-note.wb-on"),
      bodySnippet: document.body.innerText.slice(0, 0), // keep payload small
    };
  });
  await page.screenshot({ path: `${SHOT_DIR}${width}-run${run}-after.png` });

  // The 390/430 live failure shape (buzzygrok 2026-12-28): the tap's click can arrive
  // pointerType "touch", firesTouchEvents true, detail 0. Playwright's synthesized tap
  // carries detail >= 1, so the real tap above cannot exercise that path — synthesize
  // the exact event shape against the Sell button. The guard must swallow it in the
  // capture phase (defaultPrevented) WITHOUT pressing Sell: panel stays closed, no area.
  const synth = await page.evaluate(() => {
    const bar = document.querySelector(".wb-selbar");
    const sell = bar && bar.querySelector(".wb-selsell-btn");
    const out = { sellPresent: !!sell, touchSwallowed: null, sellOpen: null, areasAfter: null };
    if (!bar || bar.hidden || !sell) return out;
    const ev = new PointerEvent("click", { bubbles: true, cancelable: true, pointerType: "touch", detail: 0 });
    sell.dispatchEvent(ev);
    out.touchSwallowed = ev.defaultPrevented;
    const panel = document.querySelector(".wb-sellpanel");
    out.sellOpen = !!(panel && !panel.hidden);
    out.areasAfter = document.querySelectorAll(".wb-card.wb-k-area").length;
    return out;
  });

  // An intentional touch on a bar button must survive the guard: that press begins AFTER
  // the bar is shown (ghostPressAt >= selbarShownAt), so the click is delivered and the
  // area appears. (Keyboard activation — detail 0, empty pointerType — is keyboardCheck
  // below, which must keep passing.)
  let areaTouch = { skipped: true, areas: null };
  const areaBtn = page.locator(".wb-selbar .wb-area-btn").first();
  if (await areaBtn.count()) {
    const abox = await areaBtn.boundingBox();
    if (abox) {
      await page.touchscreen.tap(Math.round(abox.x + abox.width / 2), Math.round(abox.y + abox.height / 2));
      await page.waitForTimeout(600);
      areaTouch = await page.evaluate(() => ({
        skipped: false,
        areas: document.querySelectorAll(".wb-card.wb-k-area").length,
      }));
    }
  }

  // The ghost: the tap's own click landing DELIVERED in the selection bar (a real
  // mouse/touch click — detail >= 1, or detail 0 with pointerType "touch" — not
  // preventDefault'ed). A swallowed one is the #19963 capture-phase guard working.
  // The detail-0 KEYBOARD click (pointerType "") is never a ghost and never swallowed.
  const pointerDown = after.ev.find((e) => e.t === "pointerdown");
  const inBarClick = (e) =>
    e.t === "click" && e.tgt.startsWith("SELBAR") && (e.d > 0 || e.pt === "touch") &&
    pointerDown && e.ts - pointerDown.ts < 1500;
  const ghostClick = after.ev.find((e) => inBarClick(e) && !e.p) || null;
  const swallowedClick = after.ev.find((e) => inBarClick(e) && e.p) || null;
  const tappedNote = pointerDown && pointerDown.tgt.startsWith("CARD:note");

  const result = {
    width, run, tap,
    tappedNote,
    barVisible: after.barVisible,
    barRect: after.barRect,
    noteCountAfter: after.noteCount,
    areaCountAfter: after.areaCount,
    noteSelected: after.selectedIsNote,
    ghost: ghostClick,
    swallowed: swallowedClick,
    synth,
    areaTouch,
    events: after.ev,
    pageErrors: errors,
    pass: !ghostClick && after.selectedIsNote && after.noteCount === 1 && errors.length === 0 &&
      synth.touchSwallowed === true && synth.sellOpen === false && synth.areasAfter === 0 &&
      (areaTouch.skipped || areaTouch.areas === 1),
  };
  await ctx.close();
  return result;
}

// Keyboard activation must survive the guard: tap the note (bar appears, its ghost click
// gets swallowed), then focus the Area button and press Enter — detail-0 clicks are never
// swallowed, so the area must appear.
async function keyboardCheck(browser) {
  const ctx = await browser.newContext({ hasTouch: true, viewport: { width: 360, height: 800 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  await ctx.route("**/api/auth/get-session", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ user: { id: "probe-user", email: "shane@veanox.com", name: "Shane" } }),
    }),
  );
  await page.goto(`${BASE}/buzzy/talk`, { waitUntil: "networkidle" });
  await page.evaluate(() => { if (window.bzOpenBoard) window.bzOpenBoard(false); });
  await page.waitForSelector("#obBoard .wb-panel", { timeout: 15000 });
  await page.evaluate(() => {
    window.BeeZillaWhiteboard.addTo("talk", [{ kind: "note", title: "Ghost probe note", body: "", url: "", contentType: "" }]);
  });
  await page.waitForSelector(".wb-card.wb-k-note", { timeout: 15000 });
  await page.evaluate(() => { const b = window.BeeZillaWhiteboard.current(); if (b && b.fit) b.fit(); });
  await page.waitForTimeout(800);
  const title = page.locator(".wb-card.wb-k-note .wb-name").first();
  await title.waitFor({ timeout: 10000 });
  const box = await title.boundingBox();
  if (!box) throw new Error("note title has no box at 360px");
  await page.touchscreen.tap(Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2));
  await page.waitForTimeout(400);
  const focused = await page.evaluate(() => {
    const b = document.querySelector(".wb-area-btn");
    if (!b || b.hidden) return "area btn missing/hidden";
    b.focus();
    return document.activeElement === b ? "focused" : "focus failed";
  });
  await page.keyboard.press("Enter");
  await page.waitForTimeout(600);
  const out = await page.evaluate(() => ({
    areas: document.querySelectorAll(".wb-card.wb-k-area").length,
  }));
  await ctx.close();
  return { focused, areas: out.areas, errors, pass: focused === "focused" && out.areas === 1 && errors.length === 0 };
}

const browser = await chromium.launch();
const results = [];
let allPass = true;
for (const width of WIDTHS) {
  for (let run = 1; run <= RUNS; run++) {
    const r = await runOnce(browser, width, run);
    results.push(r);
    if (!r.pass) allPass = false;
    console.log(
      `[${width}px run${run}] tappedNote=${r.tappedNote} barVisible=${r.barVisible} ` +
      `selected=${r.noteSelected} notes=${r.noteCountAfter} areas=${r.areaCountAfter} ` +
      `ghost=${r.ghost ? r.ghost.tgt + " @" + r.ghost.x + "," + r.ghost.y : "none"} ` +
      `swallowed=${r.swallowed ? r.swallowed.tgt : "none"} ` +
      `synthDetail0=${r.synth.touchSwallowed === true ? "swallowed" : (r.synth.touchSwallowed === false ? "DELIVERED" : "n/a")}` +
      ` areaTouch=${r.areaTouch.skipped ? "skip" : r.areaTouch.areas + " area(s)"} ` +
      `errors=${r.pageErrors.length} => ${r.pass ? "PASS" : "FAIL"}`
    );
    if (!r.pass) {
      console.log("  events:", JSON.stringify(r.events));
      if (r.barRect) console.log("  barRect:", JSON.stringify(r.barRect), "tap:", JSON.stringify(r.tap));
    }
  }
}
const kb = await keyboardCheck(browser);
console.log(
  `[keyboard 360px] focus=${kb.focused} areasAfterEnter=${kb.areas} ` +
  `errors=${kb.errors.length} => ${kb.pass ? "PASS" : "FAIL"}`
);
if (!kb.pass) {
  allPass = false;
  console.log("  keyboard errors:", JSON.stringify(kb.errors));
}
await browser.close();

console.log(allPass ? "\nALL PASS" : "\nFAILURES PRESENT");
process.exit(allPass ? 0 : 1);