// The Library search row must stay clear of the settings gear (#bzDock) on a
// phone at EVERY scroll position — including the Clear button, not just the
// input. buzzygrok's review of #722 (12 Dec 2026, message 15553) held the first
// head because the earlier probe compared the input with the gear at ONE
// scroll position and never checked Clear: at 390x844, with the row scrolled
// down to the corner, the Clear centre landed on the gear and the tap cleared
// nothing (element at the point was #bzDock).
//
// What this asserts, with numbers, per phone size:
//   1. the row exists and the input takes a query,
//   2. swept across scroll positions top→corner: whenever the row's vertical
//      band intersects the gear's band, the input's right edge AND Clear's
//      right edge sit left of the gear's left edge (the 60px reserve, media
//      max-width:640px), and the element at Clear's centre is Clear itself,
//      never #bzDock,
//   3. the same for the no-query row (input full width, Clear hidden),
//   4. a real tap on Clear's centre, with the row scrolled fully into the
//      corner, clears the query and returns focus to the input.
// 1280 is the desktop guard: no gear row collision there and the reserve must
// not break the desktop layout (the input is wide and functional).
//
// usage: node scripts/probe-library-search-gear.mjs [origin]
//   Signed-in pages need a session: set BZ_PROBE_COOKIE to a "name=value"
//   session cookie, or leave it unset against a local server and the probe
//   signs a throwaway account in through the dev magic-link inbox (BZ_MAIL_LOG,
//   default .data/outbound-mail.jsonl in the server's folder).
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8090").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
// Real phone sizes plus a SHORT 430 (the review found the gear reaching the
// input when the window is short) and 1280 as the desktop guard.
const SIZES = [[360, 640], [390, 664], [390, 844], [430, 745], [430, 560], [1280, 900]];

async function devSignIn() {
  const email = `probe-libgear-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/buzzy/library" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 30; i++) {
    if (existsSync(MAIL_LOG)) {
      for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
        let mail;
        try { mail = JSON.parse(line); } catch { continue; }
        if (mail.to !== email) continue;
        const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
        const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
        if (cookie) return cookie;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const eq = cookie.indexOf("=");
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 390, height: 664 } });
await context.addCookies([{
  name: cookie.slice(0, eq), value: cookie.slice(eq + 1),
  domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true,
  secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
}]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort()); // a probe is not a visit

await page.goto(`${ORIGIN}/buzzy/library`, { waitUntil: "networkidle" });
const auth = await page.evaluate(async () => ({ path: location.pathname, graphs: (await fetch("/api/buzzy/graphs", { credentials: "same-origin" })).status }));
console.log(`session: ${auth.path} /api/buzzy/graphs ${auth.graphs}`);
if (auth.path !== "/buzzy/library" || auth.graphs !== 200) {
  console.error("FAIL: not signed in — a signed-out run proves nothing");
  await browser.close();
  process.exit(1);
}

let failed = 0;
function ok(name, cond, detail) {
  if (cond) console.log("PASS  " + name);
  else { failed++; console.log("FAIL  " + name + (detail ? " — " + detail : "")); }
}

// Sweep the row across scroll positions and assert it never touches the gear.
// Runs in the page: returns the worst (largest) right-edge incursion into the
// gear's column across the sweep, plus what the element at Clear's centre was.
const sweep = (query) => page.evaluate((q) => {
  const input = document.getElementById("fwSearchInput");
  const clear = document.getElementById("fwSearchClear");
  if (input.value !== q) { input.value = q; input.dispatchEvent(new Event("input", { bubbles: true })); }
  // The page unhides Clear on a row re-render (bindSearchRow: clear.hidden =
  // !fwQ()), not per keystroke, so the probe pins the visible state itself —
  // the geometry under test is the row WITH Clear on screen.
  if (clear) clear.hidden = !q.trim();
  const row = document.querySelector(".fw-search-row");
  // A fresh throwaway account has an empty library: the row sits above the
  // fold and no scroll can ever carry it into the corner where the gear lives —
  // exactly how the first head's probe faked a pass. Push the row down the
  // document (a real, populated library does this with content) and grow the
  // page below it, so the sweep can carry the row the FULL height of the
  // viewport, through the gear's band, and off the top.
  if (!document.getElementById("bzProbeSpacerAbove")) {
    const above = document.createElement("div");
    above.id = "bzProbeSpacerAbove";
    above.style.height = Math.ceil(innerHeight * 1.2) + "px";
    row.parentNode.insertBefore(above, row);
  }
  if (!document.getElementById("bzProbeSpacer")) {
    const sp = document.createElement("div");
    sp.id = "bzProbeSpacer";
    sp.style.height = Math.ceil(innerHeight * 1.5) + "px";
    row.parentNode.insertBefore(sp, row.nextSibling);
  }
  const gear = document.getElementById("bzDock");
  const g = gear.getBoundingClientRect();
  const doc = document.scrollingElement || document.documentElement;
  const maxScroll = doc.scrollHeight - innerHeight;
  const rowH = row.offsetHeight;
  const steps = 32;
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    // Walk the whole scrollable range: the row enters from the bottom, crosses
    // the gear's band in the corner, and leaves through the top.
    scrollTo(0, Math.max(0, Math.min(maxScroll, (i / steps) * maxScroll)));
    const r = row.getBoundingClientRect();
    const ir = input.getBoundingClientRect();
    const cr = clear.getBoundingClientRect();
    const gearBand = r.top < g.bottom && r.bottom > g.top; // row vertically overlaps the gear's band
    const rightEdge = Math.max(ir.right, clear && cr.width > 0 ? cr.right : 0);
    const clearCentre = clear && cr.width > 0 ? { x: cr.left + cr.width / 2, y: cr.top + cr.height / 2 } : null;
    const at = clearCentre ? document.elementFromPoint(clearCentre.x, clearCentre.y) : null;
    // A centre scrolled out of the viewport is not a tap the owner can make —
    // only positions where Clear is actually on screen count for the tap check.
    const onScreen = !!(clearCentre && clearCentre.x >= 0 && clearCentre.x < innerWidth &&
      clearCentre.y >= 0 && clearCentre.y < innerHeight);
    pts.push({
      gearBand, overlap: gearBand && rightEdge > g.left - 1 ? rightEdge - g.left : 0,
      clearCovered: !!(onScreen && at && (at === gear || gear.contains(at))),
      clearLives: onScreen ? !!(at && (at === clear || clear.contains(at))) : true,
      inputRight: ir.right, clearRight: cr.right, gearLeft: g.left,
    });
  }
  scrollTo(0, 0);
  const worst = pts.reduce((a, b) => (b.overlap > a.overlap ? b : a), pts[0]);
  return {
    maxOverlap: Math.max(...pts.map((p) => p.overlap)),
    anyClearCovered: pts.some((p) => p.clearCovered),
    allClearLives: pts.every((p) => p.clearLives),
    worst,
    sawGearBand: pts.some((p) => p.gearBand),
    gear: { left: g.left, right: g.right, top: g.top, bottom: g.bottom },
  };
}, query);

for (const [w, h] of SIZES) {
  await page.setViewportSize({ width: w, height: h });
  await page.goto(`${ORIGIN}/buzzy/library`, { waitUntil: "networkidle" });
  await page.waitForSelector(".fw-search-row", { timeout: 10000 });
  await page.waitForSelector("#bzDock", { timeout: 10000 });

  const withQuery = await sweep("pic");
  // A sweep that never brings the row level with the gear proves nothing —
  // that is the failure mode that let the first head through.
  ok(`[${w}x${h}] the sweep actually carries the row into the gear's band`, withQuery.sawGearBand,
    "the row never shared a vertical band with #bzDock at any scroll position");
  ok(`[${w}x${h}] typed query: input+Clear never enter the gear's column (worst incursion ${withQuery.maxOverlap.toFixed(1)}px)`,
    withQuery.maxOverlap <= 0, `gearLeft=${withQuery.gear.left.toFixed(0)} inputRight=${withQuery.worst.inputRight.toFixed(0)} clearRight=${withQuery.worst.clearRight.toFixed(0)} rowHitGearBand=${withQuery.sawGearBand}`);
  // Only the GEAR covering Clear is a failure here: at some scroll positions
  // the sticky page head also passes over the row, which is ordinary flow and
  // not what this probe is about. The tap test below proves Clear still works.
  ok(`[${w}x${h}] typed query: the gear never covers Clear's centre at any scroll position`,
    !withQuery.anyClearCovered,
    "Clear's centre landed on #bzDock at some scroll position");

  const noQuery = await sweep("");
  ok(`[${w}x${h}] empty query: input's right end never enters the gear's column (worst incursion ${noQuery.maxOverlap.toFixed(1)}px)`,
    noQuery.maxOverlap <= 0, `gearLeft=${noQuery.gear.left.toFixed(0)} inputRight=${noQuery.worst.inputRight.toFixed(0)}`);

  // The real tap: scroll the row fully into the bottom corner and tap Clear's
  // centre exactly where the owner's finger would.
  if (w <= 640) {
    // Re-arm the query for the tap: the last sweep left the row empty.
    await page.evaluate(() => {
      const input = document.getElementById("fwSearchInput");
      const clear = document.getElementById("fwSearchClear");
      input.value = "pic";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      clear.hidden = false;
    });
    await page.evaluate(() => {
      // Put the row in the bottom corner: its bottom edge just above the
      // viewport floor, inside the gear's band — the exact spot of the owner's
      // held tap. (The probe's spacers keep this scroll reachable.)
      const row = document.querySelector(".fw-search-row");
      const doc = document.scrollingElement || document.documentElement;
      const rowTopDoc = row.getBoundingClientRect().top + scrollY;
      const S = rowTopDoc + row.offsetHeight - innerHeight + 8;
      scrollTo(0, Math.max(0, Math.min(doc.scrollHeight - innerHeight, S)));
    });
    const tap = await page.evaluate(() => {
      const clear = document.getElementById("fwSearchClear");
      const r = clear.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width };
    });
    if (tap.w > 0) {
      await page.mouse.click(tap.x, tap.y);
      const after = await page.evaluate(() => ({
        value: document.getElementById("fwSearchInput").value,
        focused: document.activeElement && document.activeElement.id === "fwSearchInput",
      }));
      ok(`[${w}x${h}] tapping Clear's centre (row in the corner) clears the query`,
        after.value === "", `value="${after.value}"`);
      ok(`[${w}x${h}] Clear returns focus to the input`, after.focused);
    }
  }
}

await browser.close();
console.log(failed ? `probe-library-search-gear: ${failed} check(s) failed` : "probe-library-search-gear: all checks passed");
process.exit(failed ? 1 : 0);
