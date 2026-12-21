// node scripts/test-board-card-stacking.mjs
// Bug 5 (buzzygrok's brief 17453, 2026-12-18): a card added to the board must never land on
// top of another card. addCard asked freeSpot for a spot with no size, so the incoming card
// was measured as 200x130 while a memory card with words on it renders ~260px tall; the
// downward-only scan then either stopped at a spot the real card overlaps or — after 80
// blocked steps — returned the spot it started from, on top of everything.
//
// These cases mount the real board (BeeZillaWhiteboard.mount) on a stripped page and reach
// it through BeeZillaWhiteboard.current(), the way every harness does, then add cards the
// way the product does. Geometry is seeded through the board's own localStorage document so
// the scan starts from a known place, and the view is pinned (viewSet) so mount's fit()
// cannot pan underneath the geometry. Card rects are read from the DOM — the same numbers
// freeSpotMeasured reads.
//
// RED before the fix (whiteboard.js from 135454b5, this test unchanged):
//   git show 135454b5:public/buzzy/whiteboard.js > /tmp/wb-main-red.js
//   BUG5_WB=/tmp/wb-main-red.js node scripts/test-board-card-stacking.mjs
// GREEN after the fix:
//   node scripts/test-board-card-stacking.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const source = (name) => readFileSync(new URL("../public/buzzy/" + name, import.meta.url), "utf8");
// The file under test: the working tree, or BUG5_WB to prove RED against an old build.
const wb = process.env.BUG5_WB ? readFileSync(process.env.BUG5_WB, "utf8") : source("whiteboard.js");
// Same stylesheets talk.html loads, so card geometry is the geometry users get.
const sheets = [...source("talk.html").matchAll(/<link rel="stylesheet" href="\/buzzy\/([\w-]+\.css)"/g)].map((m) => m[1]);

const origin = "http://127.0.0.1";
const PAGE = `<!doctype html><html><head><meta charset="utf-8"><title>bug5 stacking</title>
<style>/* the production sizing: .ob-board is a fixed-height flex box and .wb-panel fills it
   (oneboard.css), so the canvas has a real height and viewCentre is the real viewCentre */
#host>.wb-panel{flex:1 1 auto;min-height:0;display:flex;flex-direction:column}</style>
</head>
<body style="margin:0"><div id="host" style="position:fixed;inset:0;display:flex"></div></body></html>`;

// addCard slices titles to 140 chars and the body clamps at 7.5em of text — together they
// render a memory card ~260px tall, which is the whole point: taller than the 130px the
// old placement assumed.
const TITLE = "a memory worth keeping on the board ".repeat(5).slice(0, 140);
const BODY = "the quick brown fox jumps over the lazy dog while the board keeps score. ".repeat(20).slice(0, 1200);
const tall = (id, x, y) => ({ id, kind: "memory", title: TITLE, body: BODY, x, y });

const overlap = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

const CASES = [
  {
    name: "a tall card lands below the card it was placed over (1280)",
    w: 1280, h: 800, board: "bug5-c1",
    seed: (V) => [tall("seed-under", V.x, V.y + 180)],
    add: [{ kind: "memory", title: TITLE, body: BODY }],
    check: ({ before, fresh }) => {
      const under = before.find((r) => r.id === "seed-under");
      assert.ok(under.h > 130, "the seeded card must render taller than the 130px estimate, got " + under.h);
      assert.ok(fresh.h > 185, "the new card must render taller than the gap it would cover, got " + fresh.h);
      assert.ok(fresh.y >= under.y + under.h,
        "the new card must end up below the card it was placed over: new y " + fresh.y + ", that card's bottom " + (under.y + under.h));
    },
  },
  {
    name: "scan exhausted: the card goes below everything, not on top (1280)",
    w: 1280, h: 800, board: "bug5-c2",
    // A column of tall cards every 300px blocks the whole 80-step downward scan (2240px),
    // and walls of small cards block the sideways scans left and right, so the only honest
    // answer left is below everything.
    seed: (V) => {
      const cards = [];
      for (let i = 0; i < 12; i++) cards.push(tall("stack-" + i, V.x, V.y + 300 * i));
      for (let j = 0; j < 12; j++) {
        cards.push({ id: "wall-r" + j, kind: "note", title: "wall right " + j, x: V.x + 120 + 180 * j, y: V.y - 60 });
        cards.push({ id: "wall-l" + j, kind: "note", title: "wall left " + j, x: V.x - 120 - 180 * (j + 1), y: V.y - 60 });
      }
      return cards;
    },
    add: [{ kind: "memory", title: TITLE, body: BODY }],
    check: ({ V, before, fresh }) => {
      const low = Math.max(...before.map((r) => r.y + r.h));
      assert.ok(fresh.h > 130, "sanity: the new card renders " + fresh.h + "px tall");
      assert.ok(fresh.y >= low + 30, "the card must sit below everything: new y " + fresh.y + ", lowest bottom " + low);
      assert.ok(fresh.y > V.y + 2240,
        "the downward scan (80 x 28px) must have run out before this: new y " + fresh.y + ", scan floor " + (V.y + 2240));
    },
  },
  {
    name: "a tall card lands below the card it was placed over (390 wide)",
    w: 390, h: 844, board: "bug5-c3",
    seed: (V) => [tall("seed-under", V.x, V.y + 180)],
    add: [{ kind: "memory", title: TITLE, body: BODY }],
    check: ({ before, fresh }) => {
      const under = before.find((r) => r.id === "seed-under");
      assert.ok(under.h > 130, "the seeded card must render taller than the 130px estimate, got " + under.h);
      assert.ok(fresh.h > 185, "the new card must render taller than the gap it would cover, got " + fresh.h);
      assert.ok(fresh.y >= under.y + under.h,
        "the new card must end up below the card it was placed over: new y " + fresh.y + ", that card's bottom " + (under.y + under.h));
    },
  },
  {
    name: "a plain stack still walks straight down (unchanged behaviour)",
    w: 1280, h: 800, board: "bug5-c4",
    seed: () => [],
    add: [
      { kind: "note", title: "first note", body: "one" },
      { kind: "note", title: "second note", body: "two" },
    ],
    check: ({ madeList, all, fresh }) => {
      const a = all.find((r) => r.id === madeList[0].id);
      assert.ok(a, "the first card must be on the board");
      assert.ok(fresh.y > a.y, "the second card must go below the first: " + fresh.y + " vs " + a.y);
      assert.equal(fresh.x, a.x, "the second card must stay in the same column, not slide sideways");
      assert.ok(fresh.y <= a.y + a.h + 700, "the second card must stay near the first, got y " + fresh.y + " against " + (a.y + a.h));
    },
  },
];

async function runCase(browser, def) {
  const page = await browser.newPage({ viewport: { width: def.w, height: def.h }, reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(4000);
  const errors = [];
  const external = [];
  page.on("pageerror", (e) => errors.push(String((e && e.message) || e)));
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (url.startsWith(origin + "/api/")) return route.fulfill({ status: 404, contentType: "application/json", body: '{"error":"no backend in this test"}' });
    if (url === origin + "/test") return route.fulfill({ contentType: "text/html; charset=utf-8", body: PAGE });
    external.push(url);
    return route.abort();
  });
  await page.goto(origin + "/test");
  for (const name of sheets) await page.addStyleTag({ content: source(name) });
  await page.addScriptTag({ content: wb });

  // Where does a fresh board ask for its first card? Probe it, then throw the probe away.
  const V = await page.evaluate(() => {
    const host = document.getElementById("host");
    const P = window.BeeZillaWhiteboard.mount(host, { boardId: "bug5-probe" });
    const p = window.BeeZillaWhiteboard.current().addCard({ kind: "note", title: "probe" });
    const v = { x: p.x, y: p.y };
    P.destroy();
    return v;
  });

  const seed = def.seed ? def.seed(V) : [];
  await page.evaluate(([key, doc]) => localStorage.setItem("bz.board." + key, JSON.stringify(doc)),
    [def.board, { v: 2, cards: seed, links: [], view: { x: 0, y: 0, z: 1 }, viewSet: true, sync: { rev: null, dirty: false, base: null } }]);

  const mounted = await page.evaluate((key) => {
    const host = document.getElementById("host");
    const T = window.BeeZillaWhiteboard.mount(host, { boardId: key });
    return { viaCurrent: window.BeeZillaWhiteboard.current() === T, count: T.count() };
  }, def.board);
  assert.ok(mounted.viaCurrent, def.name + ": the board must be reachable through BeeZillaWhiteboard.current()");
  assert.equal(mounted.count, seed.length, def.name + ": the seeded document must mount");

  // Let mount's own frame callbacks (the fit check, the stray sweep) run before adding.
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

  const before = await page.evaluate(() => [...document.querySelectorAll("#host .wb-card")].map((el) => ({
    id: el.getAttribute("data-id"), x: parseFloat(el.style.left), y: parseFloat(el.style.top), w: el.offsetWidth, h: el.offsetHeight,
  })));

  const made = await page.evaluate((cards) => {
    const T = window.BeeZillaWhiteboard.current();
    const madeList = cards.map((c) => T.addCard(c));
    const all = [...T.root.querySelectorAll(".wb-card")].map((el) => ({
      id: el.getAttribute("data-id"), x: parseFloat(el.style.left), y: parseFloat(el.style.top), w: el.offsetWidth, h: el.offsetHeight,
    }));
    return { madeList, all, count: T.count() };
  }, def.add);

  const last = made.madeList[made.madeList.length - 1];
  const fresh = made.all.find((r) => r.id === last.id);
  assert.ok(fresh, def.name + ": the new card must be on the board");
  assert.equal(made.count, seed.length + def.add.length, def.name + ": every card added must be on the board");

  const hits = made.all.filter((r) => r.id !== fresh.id && overlap(r, fresh));
  assert.equal(hits.length, 0, def.name + ": the new card overlaps " + JSON.stringify(hits) + " (new card at " + JSON.stringify(fresh) + ")");

  if (def.check) def.check({ V, before, fresh, made, madeList: made.madeList, all: made.all });
  assert.deepEqual(errors, [], def.name + ": no page errors");
  assert.deepEqual(external, [], def.name + ": no off-origin requests");
  await page.close();
  console.log("ok - " + def.name);
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true });
try {
  const failed = [];
  for (const def of CASES) {
    try { await runCase(browser, def); }
    catch (e) { failed.push(def.name); console.error("FAIL - " + def.name + "\n  " + String((e && e.message) || e).split("\n")[0]); }
  }
  if (failed.length) {
    console.error("board card stacking: " + failed.length + " of " + CASES.length + " cases FAIL" + (process.env.BUG5_WB ? " (against " + process.env.BUG5_WB + ")" : ""));
    process.exitCode = 1;
  } else {
    console.log("board card stacking: " + CASES.length + " cases pass" + (process.env.BUG5_WB ? " (against " + process.env.BUG5_WB + ")" : ""));
  }
} finally {
  await browser.close();
}