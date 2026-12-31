// node scripts/test-recipes-float-clearance.mjs
// Bug 6 (buzzygrok's scope 17452, repro 17431, 2026-12-18): the fixed bottom-right floats —
// the settings gear (#bzDock/#bzGear, 44x44, z:45) and the back-to-top button (.bz-totop,
// 3.3rem round, z:40) — cover the recipes shelf, and the gear sits above the cards so it
// takes the tap, not just the pixels (17452a: "the fix has to leave the covered card area
// clickable, not just visible"). The agreed fix: reserve bottom space on the results grid /
// shelf lists so the END of the list can always scroll clear of BOTH floats, at 360x800,
// 390x844 and 430x932. The floats stay where they are; mid-scroll a card still passes
// under them transiently (accepted sticky behaviour, 17431 item 5) — what must never
// happen is the list end being STUCK under a float where the user works it.
//
// Two surfaces, both real pages served from this repo with the APIs stubbed:
//   1. Talk's browse pane, Recipes tab (browse.js renders the ready-made list from
//      /api/buzzy/recipes; nav.js is injected at serve time exactly like pages.nitro.ts
//      does, so the gear exists; browse.js creates .bz-totop and turns it .on past
//      scrollY 600). The page is scrolled to its maximum — the position a user tapping
//      the last recipe produces. RED on main: the visually last row's rect intersects
//      both floats and elementFromPoint over the overlap returns the gear/totop, so the
//      row's covered part cannot be tapped (measured on main: (320,748) -> BUTTON#bzGear,
//      (320,683) -> BUTTON.bz-totop over the last row at 360). GREEN after the fix: the
//      reservation adds the scroll range that lets the list end rise above both floats.
//      NOTE: at 360 the Talk page stacks a ~515px sticky header (#bzHead: composer +
//      search + places) above the pane, so at max scroll the last row also sits behind
//      that header — that is the #707-family chrome problem (17431 item 4), NOT this
//      bug's scope. What this test pins is the float contract: the floats must not be
//      what covers the list end.
//   2. The standalone /buzzy/recipes shelf (#shelf). Its footer already clears the gear
//      by luck (measured 173-193px on live); the reservation makes that structural.
//      RED on main: #shelf has no bottom reservation at all.
//
// RED before the fix (main 135454b5's browse.css + recipes.html, this test unchanged):
//   git show 135454b5:public/buzzy/browse.css  > /tmp/browse-main.css
//   git show 135454b5:public/buzzy/recipes.html > /tmp/recipes-main.html
//   BUG6_CSS=/tmp/browse-main.css BUG6_PAGE=/tmp/recipes-main.html node scripts/test-recipes-float-clearance.mjs
// GREEN after the fix:
//   node scripts/test-recipes-float-clearance.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const source = (name) => readFileSync(new URL("../public/buzzy/" + name, import.meta.url), "utf8");
// The files under test: the working tree, or the BUG6_* overrides to prove RED on an old build.
const css = process.env.BUG6_CSS ? readFileSync(process.env.BUG6_CSS, "utf8") : source("browse.css");
const shelfPage = process.env.BUG6_PAGE ? readFileSync(process.env.BUG6_PAGE, "utf8") : source("recipes.html");
const talkHtml = source("talk.html");
const navJs = source("nav.js");

// The reservation the fix pins: the taller float (totop) reaches 130.8px up from the
// viewport bottom on desktop (78 + 52.8), 124.8px on phones; 148px reserves that plus
// ~17px of breathing room. Anything below 140px means the reservation is gone or shrunk.
const RESERVED_FLOOR = 140;

const origin = "http://127.0.0.1";

// The pages.nitro.ts serve-time chrome: nav.js pasted before </body> so the gear (#bzDock)
// exists on the Talk page exactly like it does in production. LAST </body> — talk.html has
// one inside a JS string literal (the Word export template at ~7404) that must not be touched;
// pages.nitro.ts:313 documents the same trap.
const _b = talkHtml.lastIndexOf("</body>");
const servedTalk = talkHtml.slice(0, _b) + '<script src="/buzzy/nav.js" defer></script>\n' + talkHtml.slice(_b);

// browse.js's Recipes tab: STARTABLE ids render Start rows, the rest render link rows
// (capped at 12). The three real complaint titles from 17452 keep the stub honest.
const PANE_RECIPES = [
  { id: "overdue-reminder", name: "Polite overdue-payment reminder", outcome: "Chase a late invoice without burning the relationship." },
  { id: "customer-proposal", name: "Customer proposal / scope of work", outcome: "A scope the customer can actually say yes to." },
  { id: "meeting-capture", name: "Weekly operations / meeting action pack", outcome: "Notes in, actions out, owners named." },
  ...Array.from({ length: 9 }, (_, i) => ({ id: "filler-" + i, name: "Shelf filler " + (i + 1), outcome: "Filler row so the list has a real end to scroll to." })),
];
// The standalone shelf's API shape (title/description/hash/...), 13 entries like live.
const SHELF_RECIPES = Array.from({ length: 13 }, (_, i) => ({
  hash: String(i).padStart(64, "0"), id: "shelf-" + i, version: "1.0.0",
  title: "Shelf recipe " + (i + 1), description: "A recipe with enough description to give the card real height on the shelf.",
  author: { id: "author-1", name: "QA Author" },
  created_at: "2026-10-01T00:00:00.000Z", updated_at: "2026-10-01T00:00:00.000Z", published_at: "2026-10-02T00:00:00.000Z",
  price_honey_drops: 0, is_free: true, rating: { average: null, count: 0 },
  capability: { inputs: [], outputs: ["document"], tools: [], forbidden_tools: [] },
}));

const STUBS = {
  "/api/auth/get-session": { user: { id: "qa-stub-user", email: "qa@buzzy.test", name: "QA Stub" } },
  "/api/buzzy/recipes": { recipes: PANE_RECIPES },
  "/api/buzzy/board-recipes": { recipes: [] },
  "/api/recipes": { recipes: SHELF_RECIPES },
  "/api/wallet/owned": { hashes: [] },
};

const inter = (a, b) => ({
  x: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)),
  y: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y)),
});
const area = (i) => Math.round(i.x * i.y);

const WIDTHS = [[360, 800], [390, 844], [430, 932]];

async function newPage(browser, w, h) {
  const page = await browser.newPage({ viewport: { width: w, height: h }, reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(8000);
  const pageErrors = [];
  page.on("pageerror", (e) => pageErrors.push(String((e && e.message) || e)));
  await page.route("**/*", (route) => {
    const url = route.request().url();
    const path = url.slice(origin.length).split("?")[0];
    if (STUBS[path]) return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(STUBS[path]) });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404, contentType: "application/json", body: '{"error":"no backend in this test"}' });
    if (path === "/buzzy/talk") return route.fulfill({ contentType: "text/html; charset=utf-8", body: servedTalk });
    if (path === "/buzzy/recipes") return route.fulfill({ contentType: "text/html; charset=utf-8", body: shelfPage });
    if (path === "/buzzy/browse.css") return route.fulfill({ contentType: "text/css", body: css });
    if (path === "/buzzy/nav.js") return route.fulfill({ contentType: "text/javascript", body: navJs });
    if (/^\/buzzy\/[\w-]+\.(css|js)$/.test(path)) {
      try {
        return route.fulfill({ contentType: path.endsWith(".css") ? "text/css" : "text/javascript", body: source(path.slice("/buzzy/".length)) });
      } catch {
        return route.fulfill({ status: 404, contentType: path.endsWith(".css") ? "text/css" : "text/javascript", body: "" });
      }
    }
    return route.abort(); // fonts, CDN, anything else: hermetic test, no off-origin requests
  });
  return { page, pageErrors };
}

// Open a place the way a person does: in the row of places, or under More when the row has no room for it on a phone
// (docs/decisions/a-down-arrow-for-more.md; places.js marks the row once it is measured).
async function openPlace(page, tab, name) {
  await page.waitForSelector(`[data-tab="${tab}"]`, { state: "attached" });
  await page.waitForFunction((t) => document.querySelector(`[data-tab="${t}"]`)?.offsetParent || document.querySelector(".bz-places-more")?.offsetParent, tab, { timeout: 8000 });
  if (await page.isVisible(`[data-tab="${tab}"]`)) return page.click(`[data-tab="${tab}"]`);
  await page.click(".bz-places-more");
  await page.click(`.bz-more-list > *:text-is("${name}")`);
}

async function runPane(browser, w, h) {
  const label = w + "x" + h + " talk pane";
  const { page, pageErrors } = await newPage(browser, w, h);
  await page.goto(origin + "/buzzy/talk", { waitUntil: "domcontentloaded" });
  await openPlace(page, "recipes", "Recipes");
  await page.waitForSelector(".ob-ready .ob-item", { timeout: 8000 });
  const gear = await page.$("#bzGear");
  assert.ok(gear, label + ": nav.js must inject the settings gear (#bzGear) — harness geometry is wrong without it");
  await page.waitForTimeout(300);

  // Scroll to the page maximum: the end of the list, where the user works the last card.
  const scrollY = await page.evaluate(() => {
    window.scrollTo(0, document.documentElement.scrollHeight - window.innerHeight);
    return Math.round(window.scrollY);
  });
  await page.waitForTimeout(400); // totop transition (.on past scrollY 600) + settle
  assert.ok(scrollY > 600, label + ": max scroll must pass the totop threshold, got " + scrollY);
  const totop = await page.$(".bz-totop.on");
  assert.ok(totop, label + ": back-to-top must be present and .on at max scroll — the float under test");

  const m = await page.evaluate(() => {
    const rows = [...document.querySelectorAll(".ob-ready .ob-item")];
    // The VISUALLY last row: the list is reordered by CSS (Start rows render last), so
    // DOM order is not visual order — take the row whose bottom is lowest.
    const last = rows.reduce((a, b) => (b.getBoundingClientRect().bottom > a.getBoundingClientRect().bottom ? b : a));
    const lr = last.getBoundingClientRect();
    const g = document.getElementById("bzGear").getBoundingClientRect();
    const t = document.querySelector(".bz-totop").getBoundingClientRect();
    const rect = (r) => ({ x: r.x, y: r.y, w: r.width, h: r.height });
    // Where do row and floats overlap, and what actually takes the tap there?
    const ox = Math.max(0, Math.min(lr.right, t.right) - Math.max(lr.left, t.left));
    const oy = Math.max(0, Math.min(lr.bottom, t.bottom) - Math.max(lr.top, t.top));
    const gx = Math.max(0, Math.min(lr.right, g.right) - Math.max(lr.left, g.left));
    const gy = Math.max(0, Math.min(lr.bottom, g.bottom) - Math.max(lr.top, g.top));
    const pt = (ox && oy) ? { x: Math.max(lr.left, t.left) + ox / 2, y: Math.max(lr.top, t.top) + oy / 2 }
      : (gx && gy) ? { x: Math.max(lr.left, g.left) + gx / 2, y: Math.max(lr.top, g.top) + gy / 2 } : null;
    const hit = pt ? document.elementFromPoint(pt.x, pt.y) : null;
    const describe = (el) => el ? el.tagName + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className ? "." + el.className.split(" ")[0] : "") : "null";
    return {
      rows: rows.length, scrollY: Math.round(window.scrollY),
      lastRow: { ...rect(lr), txt: last.textContent.trim().slice(0, 30) },
      gear: rect(g), totop: rect(t),
      totopOverlap: Math.round(ox * oy), gearOverlap: Math.round(gx * gy),
      tapPoint: pt ? { x: Math.round(pt.x), y: Math.round(pt.y) } : null,
      tapHit: describe(hit),
      tapHitIsFloat: hit ? !!(hit.closest && hit.closest("#bzDock, .bz-totop")) : false,
      pad: parseFloat(getComputedStyle(document.querySelector(".ob-ready")).paddingBottom) || 0,
    };
  });

  assert.equal(m.rows, 12, label + ": the stub list must render 12 ready-made rows (3 startable + 9 links), got " + m.rows);
  // THE contract: at max scroll the list end intersects neither float.
  assert.ok(m.gearOverlap === 0,
    label + ": the last row (" + m.lastRow.txt + ", bottom " + Math.round(m.lastRow.y + m.lastRow.h) + ") overlaps the gear by " + m.gearOverlap + "px² at max scroll " + m.scrollY + " — the float sits on the card the user is working");
  assert.ok(m.totopOverlap === 0,
    label + ": the last row overlaps back-to-top by " + m.totopOverlap + "px² at max scroll " + m.scrollY);
  // THE functional half (17452a): where they overlapped, the float took the tap.
  if (m.tapPoint) {
    assert.ok(!m.tapHitIsFloat,
      label + ": tapping the row/float overlap at " + JSON.stringify(m.tapPoint) + " lands on " + m.tapHit + " — the float intercepts the tap, the card never gets it");
  }
  // THE mechanism: the reservation that makes the clearance reachable.
  assert.ok(m.pad >= RESERVED_FLOOR, label + ": .ob-ready must reserve ≥" + RESERVED_FLOOR + "px below the last row so the list end can scroll clear of the floats, got " + m.pad + "px");
  await page.close();
  return { pageErrors: pageErrors.length, m };
}

async function runShelf(browser, w, h) {
  const label = w + "x" + h + " shelf";
  const { page, pageErrors } = await newPage(browser, w, h);
  await page.goto(origin + "/buzzy/recipes", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#shelf .card", { timeout: 8000 });
  const m = await page.evaluate(() => {
    const el = document.getElementById("shelf");
    return { pad: parseFloat(getComputedStyle(el).paddingBottom) || 0, cards: document.querySelectorAll("#shelf .card").length };
  });
  assert.equal(m.cards, 13, label + ": the stub shelf must render 13 cards, got " + m.cards);
  assert.ok(m.pad >= RESERVED_FLOOR, label + ": #shelf must reserve ≥" + RESERVED_FLOOR + "px below the grid so the end of the list is structurally clear of the floats, got " + m.pad + "px");
  await page.close();
  return { pageErrors: pageErrors.length, m };
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true });
try {
  const failed = [];
  for (const [w, h] of WIDTHS) {
    for (const [name, fn] of [["pane", runPane], ["shelf", runShelf]]) {
      const label = w + "x" + h + " " + name;
      try {
        const { pageErrors, m } = await fn(browser, w, h);
        if (pageErrors) console.log("note - " + label + ": " + pageErrors + " page error(s) from stubbed-backend degradation (not asserted)");
        if (name === "pane") {
          console.log("ok - " + label + ": last row (" + m.lastRow.txt + ") clear of gear+totop at max scroll " + m.scrollY + ", reservation " + m.pad + "px");
        } else {
          console.log("ok - " + label + ": reservation " + m.pad + "px, " + m.cards + " cards");
        }
      } catch (e) {
        failed.push(label);
        console.error("FAIL - " + label + "\n  " + String((e && e.message) || e).split("\n").slice(0, 3).join("\n  "));
      }
    }
  }
  const against = process.env.BUG6_CSS ? " (against " + process.env.BUG6_CSS + (process.env.BUG6_PAGE ? " + " + process.env.BUG6_PAGE : "") + ")" : "";
  if (failed.length) {
    console.error("recipes float clearance: " + failed.length + " of " + WIDTHS.length * 2 + " checks FAIL (" + failed.join(", ") + ")" + against);
    process.exitCode = 1;
  } else {
    console.log("recipes float clearance: " + WIDTHS.length * 2 + " checks pass" + against);
  }
} finally {
  await browser.close();
}