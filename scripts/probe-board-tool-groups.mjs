// The Idea Board's tools in groups, the area tools and merging pictures, in a real browser,
// signed in, on a production build (owner, 2026-12-05: "when you click on a tool like that, it
// should do similar as Photoshop and give you multiple options of that tool. And one of them
// should be the area select tool … set an area and do something in that area. For example,
// create an image" — and: "They position all 4 images together and they say, okay, I'd like
// you to make that into one bigger image").
//
//   A. the rail: eight group buttons, every one inside the window at 1280×620 (his main zoom),
//      1366×768 and 1920×1080; on a window too short for one column, two columns
//   B. each group's options: the right names, all on screen; a click elsewhere leaves them open;
//      Esc, their X, the group's button again and a choice close them; after an option done at
//      once (Fit everything) the board's letters still work
//   C. a tool's letter takes it up without opening its group's options
//   D. the area tools: a rectangle, an ellipse (Shift makes a circle), a lasso; the area bar,
//      beside a tall area rather than over it; Backspace in an open tool list never removes the
//      selected card; Select the cards inside, counted again when a card moves out; Make a
//      picture here fills the area (the picture maker is stood in for, so nothing is spent);
//      its Make it button on one line
//   E. four pictures pushed together become one picture 3840 pixels across: from the selection
//      bar (which then sits clear of the new picture, once loaded, and of the four), and from
//      the board step the words "make that into one bigger image" turn into (the words
//      themselves: scripts/test-board-voice.ts)
//   F. text and a heading on the board, with no card around them; a new heading starts empty
//      (not "Untitled") and stands on one line, with the selection bar next to it
//   J. the pen: Pen and a click open a drawing, a drag on it draws and the drawing stays put;
//      the drawing strip's chosen tool is solid yellow, and pointing at a tool shows no yellow
//      edge to be cut off; one wheel notch moves the board 60% of the notch, not all of it
//   G. the Browser skill's and the API skill's windows: an X alone, 40px, at the top right (the
//      word "Close" was cut off in its hexagon)
//   H. "Your cards are out of sight. Show them" puts them in the middle of what can be seen; the
//      zoom buttons stay clear of the page's settings gear in the corner
//   I. the notification question waits for the first thing the person does
//
// usage: node scripts/probe-board-tool-groups.mjs [origin]      (SHOTS=<folder> keeps screenshots)
// Signed-in pages need a session: BZ_PROBE_COOKIE="name=value", or leave it unset against a local
// server and the probe signs a throwaway account in through the dev magic-link inbox (BZ_MAIL_LOG,
// default .data/outbound-mail.jsonl in the server's folder).
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

async function devSignIn() {
  const email = `probe-tools-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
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

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
}
// A screenshot that cannot be taken (a busy machine) is noted, not a failed check.
const shot = async (name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }).catch((e) => console.log(`(screenshot ${name} not taken: ${String(e.message).split(/\r?\n/)[0]})`));
};

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const eqAt = cookie.indexOf("=");
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1280, height: 620 } });
await context.addCookies([{
  name: cookie.slice(0, eqAt), value: cookie.slice(eqAt + 1),
  domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
}]);
// A stand-in for the browser's notification question, to count when it is asked.
await context.addInitScript(() => {
  window.__notifAsks = 0;
  const N = function () {};
  N.permission = "default";
  N.requestPermission = () => { window.__notifAsks++; return Promise.resolve("denied"); };
  Object.defineProperty(window, "Notification", { value: N, configurable: true, writable: true });
});
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort()); // a probe is not a visit
page.on("pageerror", (e) => { console.log("page error:", String(e).slice(0, 200)); failures++; });

// A second try if the first load stalls (seen once, on a server that had just started).
await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" })
  .catch(() => page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" }));
await page.waitForSelector("#chatInput");
await page.waitForTimeout(1500);
const asksOnLoad = await page.evaluate(() => window.__notifAsks);
// Open the board the way a person does: press into the Talk box.
await page.evaluate(() => document.getElementById("chatInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
await page.waitForFunction(() => window.BeeZillaWhiteboard && window.BeeZillaWhiteboard.current() && document.querySelector(".wb-canvas"));
await page.waitForTimeout(700);
await shot("01-board");

// What part of the board can be seen: the canvas inside the window, right of the rail.
const seen = () => page.evaluate(() => {
  const c = document.querySelector(".wb-canvas").getBoundingClientRect();
  const bar = document.querySelector(".wb-toolbar").getBoundingClientRect();
  const head = document.querySelector(".wb-head");
  const top = Math.max(c.top, 0, head ? head.getBoundingClientRect().bottom : 0);
  return { x1: Math.max(c.left, bar.right + 8), y1: top, x2: Math.min(c.right, innerWidth), y2: Math.min(c.bottom, innerHeight) };
});
// A spot of empty board in sight, with room round it (for putting something down).
const emptySpot = () => page.evaluate(() => {
  const c = document.querySelector(".wb-canvas"), r = c.getBoundingClientRect();
  const bar = document.querySelector(".wb-toolbar").getBoundingClientRect();
  const x1 = Math.max(r.left, bar.right + 30), y1 = Math.max(r.top, 0) + 30, x2 = Math.min(r.right, innerWidth) - 60, y2 = Math.min(r.bottom, innerHeight) - 90;
  const free = (x, y) => {
    const e = document.elementFromPoint(x, y);
    return !!e && c.contains(e) && !e.closest(".wb-card, .wb-selbar, .wb-zoom, .wb-lost, .wb-fly, .wb-areabar, .wb-sketchbar, path, line");
  };
  for (let gy = 0; gy <= 8; gy++) for (let gx = 0; gx <= 12; gx++) {
    const x = x2 - (x2 - x1) * gx / 12, y = y1 + (y2 - y1) * gy / 8;
    if (free(x, y) && free(x + 50, y + 40) && free(x - 50, y - 25) && free(x + 50, y - 25) && free(x - 50, y + 40)) return [Math.round(x), Math.round(y)];
  }
  return null;
});
const flyOpen = () => page.locator(".wb-fly").isVisible();
const offBoardClick = () => page.evaluate(() => {
  for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) document.body.dispatchEvent(new MouseEvent(t, { bubbles: true }));
});
const toolOf = () => page.evaluate(() => {
  const c = document.querySelector(".wb-canvas");
  return c.classList.contains("wb-areatool") ? "area" : c.classList.contains("wb-zoomtool") ? "zoom" : c.classList.contains("wb-hand") ? "hand" : "other";
});
const railLabel = (g) => page.locator(`.wb-tool[data-group="${g}"]`).getAttribute("aria-label");
// Keys go to the board itself (in this probe's own headless browser).
const onBoard = () => page.locator(".wb-canvas");
const resetTool = async () => { await onBoard().press("Escape"); await page.waitForTimeout(120); };

// ── A. the rail ───────────────────────────────────────────────────────────
console.log("\nA. The rail");
const rail = () => page.evaluate(() => [...document.querySelectorAll(".wb-toolbar .wb-tool[data-group]")].map((b) => {
  const r = b.getBoundingClientRect();
  return { g: b.getAttribute("data-group"), key: (b.querySelector(".wb-key") || {}).textContent, popup: b.getAttribute("aria-haspopup"), top: r.top, bottom: r.bottom, left: Math.round(r.left), w: r.width };
}));
let r0 = await rail();
// Chat and writing comes third, on C (owner, 2026-12-07: "just under that as chat … just have it with C").
// Image (I) came last (owner, 2026-12-08: "You need to be able to have an image section"): a tool of
// its own, so pressing it takes it up with no list beside the rail.
check("eight group buttons: Select, Move the board, Chat and writing, Agent, Draw, Video, Attach, Image", r0.map((b) => b.g).join() === "select,hand,chat,agent,draw,video,upload,image", r0.map((b) => b.g).join());
check("their letters are V, H, C, A, D, F, U, I", r0.map((b) => b.key).join() === "V,H,C,A,D,F,U,I", r0.map((b) => b.key).join());
check("each group with more tools says so (a menu); Attach opens its card; Image is a tool", r0.every((b) => b.popup === (b.g === "upload" ? "dialog" : b.g === "image" ? null : "menu")), r0.map((b) => b.popup).join());
for (const [w, h] of [[1280, 620], [1366, 768], [1920, 1080], [1280, 470]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(400);
  const rr = await rail();
  const inside = rr.every((b) => b.top >= 0 && b.bottom <= h + 0.5);
  check(`at ${w}×${h} every tool is inside the window (the last at ${Math.round(rr[rr.length - 1].bottom)} of ${h})`, inside, JSON.stringify(rr.map((b) => [b.g, Math.round(b.top), Math.round(b.bottom)])));
  if (h === 470) check("on a window that short the tools go into two columns", new Set(rr.map((b) => b.left)).size === 2, JSON.stringify(rr.map((b) => b.left)));
  if (w === 1280 && h === 620) await shot("02-rail-1280x620");
}
// Scrolled down the page, the tools stay in sight.
await page.setViewportSize({ width: 1280, height: 620 });
await page.waitForTimeout(300);
await page.evaluate(() => window.scrollBy(0, 200));
await page.waitForTimeout(300);
const rs = await rail();
check("scrolled down the page, the tools are still all in the window", rs.every((b) => b.top >= 0 && b.bottom <= 620.5), JSON.stringify(rs.map((b) => [b.g, Math.round(b.top), Math.round(b.bottom)])));
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(300);

// ── B. each group's options ───────────────────────────────────────────────
console.log("\nB. Each group's options");
const EXPECT = {
  select: ["Select", "Rectangle area", "Ellipse area", "Lasso area"],
  hand: ["Hand", "Zoom", "Fit everything"],
  chat: ["Chat", "Note", "Text", "Heading"],
  agent: ["Core identity", "Who it serves", "Skill", "Browser skill", "API skill", "End result"],
  draw: ["Pen", "Marker", "Eraser", "Line", "Arrow", "Rectangle", "Ellipse", "Words on the drawing"],
  video: ["Make a video", "Animate", "Add a video file"],
};
const NAME = { select: "Select", hand: "Move the board", chat: "Chat and writing", agent: "Agent", draw: "Draw", video: "Video" };
for (const g of Object.keys(EXPECT)) {
  await page.locator(`.wb-tool[data-group="${g}"]`).click();
  await page.waitForTimeout(200);
  const names = await page.locator(".wb-fly-item strong").allInnerTexts();
  const box = await page.locator(".wb-fly").boundingBox();
  const label = await page.locator(".wb-fly").getAttribute("aria-label");
  check(`${NAME[g]} opens its options: ${EXPECT[g].join(", ")}`, (await flyOpen()) && names.join("|") === EXPECT[g].join("|"), names.join("|"));
  check(`  named "${NAME[g]} tools", and all of it on screen`, label === `${NAME[g]} tools` && box && box.y >= 0 && box.y + box.height <= 620.5 && box.x + box.width <= 1280, `${label} ${JSON.stringify(box)}`);
  const allSeen = await page.evaluate(() => {
    const f = document.querySelector(".wb-fly"), r = f.getBoundingClientRect();
    return f.scrollHeight <= f.clientHeight + 1 && [...f.querySelectorAll(".wb-fly-item")].every((i) => {
      const b = i.getBoundingClientRect();
      return b.top >= r.top - 1 && b.bottom <= r.bottom + 1 && b.bottom <= innerHeight;
    });
  });
  check("  every option in sight at 1280×620, none below a scroll", allSeen);
  if (g === "agent") await shot("03-agent-options");
  if (g === "select") {
    await shot("03-select-options");
    await offBoardClick();
    await page.waitForTimeout(150);
    check("  a click elsewhere leaves it open", await flyOpen());
    await page.locator(".wb-fly-item").first().press("Escape");     // where the list put the focus
    await page.waitForTimeout(150);
    check("  Esc closes it", !(await flyOpen()));
  } else if (g === "hand") {
    await page.locator(".wb-fly-x").click();
    await page.waitForTimeout(150);
    const xb = await page.locator(".wb-fly-x").boundingBox().catch(() => null);
    check("  its X closes it", !(await flyOpen()), JSON.stringify(xb));
  } else if (g === "chat") {
    await page.locator(`.wb-tool[data-group="${g}"]`).click();
    await page.waitForTimeout(150);
    check("  pressing the group's button again closes it", !(await flyOpen()));
  } else if (g === "agent") {
    await page.locator('.wb-fly-item[data-tool="skill"]').click();
    await page.waitForTimeout(150);
    check("  choosing Skill closes it and takes up Skill", !(await flyOpen()) && /Skill \(K\)/.test(await railLabel("agent")), await railLabel("agent"));
  } else {
    await page.locator(".wb-fly-item").first().press("Escape");
    await page.waitForTimeout(150);
    check("  Esc closes it", !(await flyOpen()));
  }
  await resetTool();
}
// An option done at once leaves the keys with the board (focus was on the option that closed).
await pick("hand", "fit");
const focusAfterFit = await page.evaluate(() => { const a = document.activeElement; return a ? a.getAttribute("data-group") || a.className : null; });
await page.locator(":focus").press("z");
await page.waitForTimeout(150);
check("after Fit everything from the list, the board's letters still work (Z takes up the zoom tool)", focusAfterFit === "hand" && (await toolOf()) === "zoom", `focus ${focusAfterFit}, tool ${await toolOf()}`);
await resetTool();

// ── C. the letters ────────────────────────────────────────────────────────
console.log("\nC. A tool's letter takes it up");
let s = await seen();
await page.mouse.click(s.x2 - 60, s.y2 - 60);       // the board has the keys (an empty spot: nothing selected)
for (const [key, want, name] of [["m", "area", "M, the rectangle area"], ["o", "area", "O, the ellipse area"], ["l", "area", "L, the lasso"], ["h", "hand", "H, the hand"], ["z", "zoom", "Z, the zoom tool"]]) {
  await onBoard().press(key);
  await page.waitForTimeout(120);
  check(`${name}, without opening the options`, (await toolOf()) === want && !(await flyOpen()), `${await toolOf()} fly=${await flyOpen()}`);
}
await onBoard().press("b");
await page.waitForTimeout(120);
check("B, the browser skill (under Agent), without opening the options", /Browser skill \(B\)/.test(await railLabel("agent")) && !(await flyOpen()), await railLabel("agent"));
await onBoard().press("t");
await page.waitForTimeout(120);
check("T, text (under Chat and writing)", /Text \(T\)/.test(await railLabel("chat")), await railLabel("chat"));
await onBoard().press("f");
await page.waitForTimeout(150);
check("F opens the Video options", (await flyOpen()) && (await page.locator(".wb-fly").getAttribute("aria-label")) === "Video tools");
await resetTool();
await resetTool();

// ── D. the area tools ─────────────────────────────────────────────────────
console.log("\nD. The area tools");
await page.evaluate(() => {
  const b = window.BeeZillaWhiteboard.current();
  b.addCard({ kind: "note", title: "First note", body: "one", user: true });
  b.addCard({ kind: "note", title: "Second note", body: "two", user: true });
});
await page.waitForTimeout(500);
const boxesOf = (sel) => page.evaluate((q) => [...document.querySelectorAll(q)].map((n) => { const r = n.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height, id: n.getAttribute("data-id") }; }), sel);
const notes = (await boxesOf(".wb-card.wb-k-note")).filter((b) => b.w > 0);
const nb = { x1: Math.min(...notes.map((b) => b.x)), y1: Math.min(...notes.map((b) => b.y)), x2: Math.max(...notes.map((b) => b.x + b.w)), y2: Math.max(...notes.map((b) => b.y + b.h)) };
async function drag(from, to, opts = {}) {
  await page.mouse.move(from[0], from[1]);
  if (opts.shift) await page.keyboard.down("Shift");
  await page.mouse.down();
  const steps = opts.steps || 12;
  for (let i = 1; i <= steps; i++) await page.mouse.move(from[0] + (to[0] - from[0]) * i / steps, from[1] + (to[1] - from[1]) * i / steps);
  await page.mouse.up();
  if (opts.shift) await page.keyboard.up("Shift");
  await page.waitForTimeout(250);
}
async function pick(group, toolId) {
  await page.locator(`.wb-tool[data-group="${group}"]`).click();
  await page.waitForTimeout(150);
  await page.locator(`.wb-fly-item[data-tool="${toolId}"]`).click();
  await page.waitForTimeout(150);
}
const noteBox = (t) => page.evaluate((w) => {
  const n = [...document.querySelectorAll(".wb-card.wb-k-note")].find((m) => m.textContent.includes(w));
  if (!n) return null;
  const r = n.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}, t);
// A card selected, then a group's options opened: Backspace there is not "remove the card".
const fn = await noteBox("First note");
await page.mouse.click(fn.x + fn.w / 2, fn.y + 14);
await page.waitForTimeout(150);
const pickedOne = await page.locator(".wb-card.wb-k-note.wb-on").count();
await page.locator('.wb-tool[data-group="select"]').click();
await page.waitForTimeout(150);
await page.locator(".wb-fly-item").first().press("Backspace");
await page.waitForTimeout(200);
check("Backspace in an open tool list leaves the selected card on the board", pickedOne === 1 && (await page.locator(".wb-card.wb-k-note").count()) === 2,
  `selected ${pickedOne}, notes ${await page.locator(".wb-card.wb-k-note").count()}`);
await page.locator(".wb-fly-item").first().press("Escape");
await resetTool();
await pick("select", "marquee");
check("the Rectangle area tool is in hand (a crosshair)", (await toolOf()) === "area");
await drag([nb.x1 - 30, nb.y1 - 30], [nb.x2 + 30, nb.y2 + 30]);
const barNames = () => page.evaluate(() => [...document.querySelectorAll(".wb-areabar .wb-area-act")].filter((b) => !b.hidden).map((b) => b.textContent.trim()));
const names1 = await barNames();
check("a dragged rectangle marks the area and its bar offers what to do there (no merging: no pictures in it)",
  (await page.locator(".wb-areasel").isVisible()) && names1.join("|") === "Make a picture here|Select the 2 cards inside|Draw here|Write here|Make an area", names1.join("|"));
const abox = await page.locator(".wb-areabar").boundingBox();
check("the area bar is on screen", abox && abox.y >= 0 && abox.y + abox.height <= 620.5 && abox.x >= 0 && abox.x + abox.width <= 1280.5, JSON.stringify(abox));
const areaBox = await page.locator(".wb-areasel .wb-areasel-line").boundingBox();
const overArea = abox && areaBox && abox.x < areaBox.x + areaBox.width - 1 && areaBox.x < abox.x + abox.width - 1 && abox.y < areaBox.y + areaBox.height - 1 && areaBox.y < abox.y + abox.height - 1;
const beside = abox && areaBox && (abox.x >= areaBox.x + areaBox.width - 1 || abox.x + abox.width <= areaBox.x + 1);
check("it covers none of the marked area (too tall for above or below it in this window: it goes beside it)", areaBox && !overArea && beside, JSON.stringify({ abox, areaBox }));
const zb = await page.locator(".wb-zoom").boundingBox();
const xb = await page.locator(".wb-areabar-x").boundingBox();
const overZoom = abox && zb && abox.x < zb.x + zb.width && zb.x < abox.x + abox.width && abox.y < zb.y + zb.height && zb.y < abox.y + abox.height;
check("it keeps clear of the zoom buttons, and its X is at its top right", !overZoom && xb && Math.abs(xb.y - abox.y) <= 12 && Math.abs(xb.x + xb.width - (abox.x + abox.width)) <= 12,
  JSON.stringify({ abox, zb, xb }));
await shot("04-rectangle-area");
await offBoardClick();
await page.waitForTimeout(150);
check("a click elsewhere leaves the area marked", await page.locator(".wb-areabar").isVisible());
await page.locator(".wb-areabar .wb-area-act", { hasText: "Select the 2 cards inside" }).click();
await page.waitForTimeout(250);
const onNotes = await page.locator(".wb-card.wb-k-note.wb-on").count();
check("Select the 2 cards inside selects the two notes, and the mark goes", onNotes === 2 && !(await page.locator(".wb-areabar").isVisible()), `selected ${onNotes}`);
await resetTool();
await resetTool();
// A card moved out after the area is marked: what the bar offers is counted again.
await pick("select", "marquee");
await drag([nb.x1 - 30, nb.y1 - 30], [nb.x2 + 30, nb.y2 + 30]);
await pick("select", "select");      // the arrow: the mark stays
const sn = await noteBox("Second note");
await drag([sn.x + sn.w / 2, sn.y + sn.h / 2], [sn.x + sn.w / 2 - 280, sn.y + sn.h / 2], { steps: 12 });
await page.waitForTimeout(600);      // the bar is counted again once the move settles (a quarter second)
const names2 = await barNames();
check("one note moved out of the area: the bar now offers Select the card inside", (await page.locator(".wb-areabar").isVisible()) && names2.includes("Select the card inside"), names2.join("|"));
await resetTool();
await resetTool();

s = await seen();
await pick("select", "ellipse");
const ex = s.x1 + 120, ey = s.y1 + 60;
await drag([ex, ey], [ex + 220, ey + 130], { shift: true });
const sel = await page.evaluate(() => {
  const p = document.querySelector(".wb-areasel .wb-areasel-line");
  const r = p ? p.getBoundingClientRect() : null;
  return r ? { w: r.width, h: r.height } : null;
});
check("the Ellipse area with Shift held is a circle", sel && Math.abs(sel.w - sel.h) <= 3 && sel.w > 60 && (await page.locator(".wb-areabar").isVisible()), JSON.stringify(sel));
await shot("05-circle-area");
await page.locator(".wb-areabar-x").click();
await page.waitForTimeout(150);
check("the area bar's X takes the mark away", !(await page.locator(".wb-areasel").isVisible()) && !(await page.locator(".wb-areabar").isVisible()));
await pick("select", "lasso");
await page.mouse.move(ex, ey);
await page.mouse.down();
for (const [dx, dy] of [[60, -10], [160, 20], [200, 90], [120, 150], [30, 120], [0, 40]]) await page.mouse.move(ex + dx, ey + dy, { steps: 4 });
await page.mouse.up();
await page.waitForTimeout(250);
check("the Lasso marks any shape drawn round", (await page.locator(".wb-areasel").isVisible()) && (await page.locator(".wb-areabar").isVisible()));
await shot("06-lasso-area");
await onBoard().press("Escape");
await page.waitForTimeout(150);
check("Esc takes the mark away", !(await page.locator(".wb-areasel").isVisible()));

// Four test pictures in the account's Library, drawn here (same site, so they can be merged).
const pics = await page.evaluate(async () => {
  const out = [];
  const colours = ["#e8b923", "#2f80ed", "#27ae60", "#eb5757"];
  for (let i = 0; i < 4; i++) {
    const cv = document.createElement("canvas");
    cv.width = 800; cv.height = 600;
    const g = cv.getContext("2d");
    g.fillStyle = colours[i]; g.fillRect(0, 0, 800, 600);
    g.fillStyle = "#111"; g.font = "bold 220px sans-serif"; g.fillText(String(i + 1), 320, 380);
    const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
    const res = await fetch("/api/buzzy/assets", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "image/png", "x-bz-path": `probe-picture-${i + 1}.png` }, body: blob });
    const j = await res.json();
    out.push(j && j.ok ? "/api/buzzy/assets/" + encodeURIComponent(j.id) : null);
  }
  return out;
});
check("four test pictures saved to the Library", pics.every(Boolean), JSON.stringify(pics));

// Make a picture here: the picture maker is stood in for with one of the test pictures.
let artBody = null;
await page.route("**/api/buzzy/art", async (route) => {
  artBody = route.request().postDataJSON();
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ image: { url: pics[0] } }) });
});
s = await seen();
const ax = s.x1 + 40, ay = s.y1 + 30, aw = 320, ah = 160;
await pick("select", "marquee");
await drag([ax, ay], [ax + aw, ay + ah]);
await page.locator(".wb-areabar .wb-area-act", { hasText: "Make a picture here" }).click();
await page.waitForTimeout(150);
check("Make a picture here asks what it should show", await page.locator(".wb-areaask-in").isVisible());
const goLines = await page.evaluate(() => {
  const b = document.querySelector(".wb-areaask .wb-primary"), r = document.createRange();
  if (!b) return { text: null, lines: 0 };
  r.selectNodeContents(b);
  return { text: b.textContent, lines: new Set([...r.getClientRects()].map((q) => Math.round(q.top))).size };
});
check("  its Make it button keeps its words on one line", goLines.lines === 1, JSON.stringify(goLines));
await page.locator(".wb-areaask-in").fill("a sunny beach");
await shot("07-make-a-picture-ask");
await page.locator(".wb-areaask-in").press("Enter");
await page.waitForFunction(() => [...document.querySelectorAll(".wb-card.wb-k-image")].some((n) => n.textContent.includes("a sunny beach") && n.querySelector("img.wb-img") && !n.classList.contains("wb-running")), null, { timeout: 30000 }).catch(() => {});
const made = await page.evaluate(() => {
  const n = [...document.querySelectorAll(".wb-card.wb-k-image")].find((m) => m.textContent.includes("a sunny beach"));
  if (!n) return null;
  const r = n.getBoundingClientRect(), img = n.querySelector("img.wb-img");
  return { x: r.left, y: r.top, w: r.width, src: img ? img.getAttribute("src") : "" };
});
check("BeeZilla was asked for that picture, wide like the area", artBody && /a sunny beach/.test(artBody.prompt) && /wide/.test(artBody.prompt), JSON.stringify(artBody));
check("the picture lands in the area, as wide as the area", made && Math.abs(made.x - ax) <= 8 && Math.abs(made.y - ay) <= 8 && Math.abs(made.w - aw) <= 10 && /\/api\/buzzy\/assets\//.test(made.src),
  JSON.stringify({ made, area: { ax, ay, aw } }));
await shot("08-picture-in-area");
await page.unroute("**/api/buzzy/art");
await resetTool();
await resetTool();

// ── E. merging pictures ──────────────────────────────────────────────────
console.log("\nE. Four pictures into one 4K picture");
// A taller window, so four pictures side by side fit in what can be seen of the board.
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(400);
// A board of their own: the four pictures alone on it, all in view.
await pick("select", "select");      // the arrow (an area tool stays in hand after use)
await page.evaluate(async (urls) => {
  const b = window.BeeZillaWhiteboard.current();
  b.clear();
  // One at a time, each once its picture has loaded, so the next is put clear of it.
  for (let i = 0; i < urls.length; i++) {
    b.addCard({ kind: "image", title: "Probe picture " + (i + 1), url: urls[i], contentType: "image/png" });
    for (let t = 0; t < 40; t++) {
      const n = [...document.querySelectorAll(".wb-card.wb-k-image")].find((m) => m.textContent.includes("Probe picture " + (i + 1)));
      const img = n && n.querySelector("img.wb-img");
      if (img && img.complete && img.naturalWidth) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}, pics);
await page.waitForTimeout(1500);
await page.evaluate(() => window.BeeZillaWhiteboard.current().fit());
await page.waitForTimeout(700);
await onBoard().press("Escape");     // nothing selected
await page.waitForTimeout(150);
const picBox = async (n) => (await page.evaluate((t) => {
  const c = [...document.querySelectorAll(".wb-card.wb-k-image")].find((m) => m.textContent.includes(t));
  if (!c) return null;
  const r = c.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}, "Probe picture " + n));
// The person pushes them together, two by two (each picked up by its picture).
const p1 = await picBox(1);
const spots = { 2: [p1.x + p1.w + 6, p1.y], 3: [p1.x, p1.y + p1.h + 6], 4: [p1.x + p1.w + 6, p1.y + p1.h + 6] };
for (const n of [2, 3, 4]) {
  const b = await picBox(n);
  await drag([b.x + b.w / 2, b.y + b.h * 0.6], [spots[n][0] + b.w / 2, spots[n][1] + b.h * 0.6], { steps: 16 });
  await onBoard().press("Escape");   // so the selection bar of the one just moved is out of the way
  await page.waitForTimeout(120);
}
await shot("09-four-pictures-together");
// A box dragged round them selects the four.
const four = await Promise.all([1, 2, 3, 4].map(picBox));
const fb = { x1: Math.min(...four.map((b) => b.x)), y1: Math.min(...four.map((b) => b.y)), x2: Math.max(...four.map((b) => b.x + b.w)), y2: Math.max(...four.map((b) => b.y + b.h)) };
check("the four pictures sit together, two by two", Math.abs((fb.x2 - fb.x1) - (2 * p1.w + 6)) <= 12 && Math.abs((fb.y2 - fb.y1) - (2 * p1.h + 6)) <= 12, JSON.stringify({ fb, p1 }));
await drag([fb.x1 - 24, fb.y1 - 24], [fb.x2 + 24, fb.y2 + 24]);
check("with the four selected, Merge into one picture is offered", await page.locator(".wb-merge-btn").isVisible(),
  `selected ${await page.locator(".wb-card.wb-on").count()}`);
await page.mouse.move(8, 8);   // the pointer off the bar: its colours as they rest
await page.waitForTimeout(150);
const mergeLook = await page.evaluate(() => {
  const on = document.querySelector(".wb-tool.on");
  if (!on) return { yellow: null };
  const yellow = getComputedStyle(on).backgroundColor;
  const bgs = [...document.querySelectorAll(".wb-selbar .wb-selbtn")].filter((b) => !b.hidden && b.offsetParent).map((b) => ({ t: b.textContent.trim(), bg: getComputedStyle(b).backgroundColor }));
  return { yellow, merge: bgs.find((b) => /^Merge/.test(b.t)), others: bgs.filter((b) => !/^Merge/.test(b.t) && b.bg === yellow).map((b) => b.t) };
});
check("  it is the bar's one yellow button, easy to see", mergeLook.merge && mergeLook.merge.bg === mergeLook.yellow && mergeLook.others.length === 0, JSON.stringify(mergeLook));
const sbox = await page.locator(".wb-selbar").boundingBox();
const onFour = (await Promise.all([1, 2, 3, 4].map(picBox))).some((b) => sbox && b.x < sbox.x + sbox.width && sbox.x < b.x + b.w && b.y < sbox.y + sbox.height && sbox.y < b.y + b.h);
check("  and its bar sits clear of the four pictures (their names can be read)", sbox && !onFour, JSON.stringify({ sbox, four: await Promise.all([1, 2, 3, 4].map(picBox)) }));
await shot("10-merge-offered");
await page.locator(".wb-merge-btn").click();
await page.waitForFunction(() => [...document.querySelectorAll(".wb-card.wb-k-image")].some((n) => n.textContent.includes("Merged picture (4K)") && n.querySelector("img.wb-img")), null, { timeout: 60000 }).catch(() => {});
const merged = await page.evaluate(async () => {
  const n = [...document.querySelectorAll(".wb-card.wb-k-image")].find((m) => m.textContent.includes("Merged picture (4K)"));
  if (!n) return null;
  const src = n.querySelector("img.wb-img").getAttribute("src");
  const img = new Image();
  img.src = src;
  await img.decode();
  return { src, w: img.naturalWidth, h: img.naturalHeight, pictures: document.querySelectorAll(".wb-card.wb-k-image").length };
});
check("the four became one picture 3840 pixels across, laid out two by two", merged && merged.w === 3840 && merged.h > 2400 && merged.h < 3400, JSON.stringify(merged));
check("the pictures it was made from are still on the board", merged && merged.pictures === 4 + 1, JSON.stringify(merged));
// The merged picture comes in selected. Once its picture has loaded (the card grows from just its
// title), the bar over the selection covers neither it nor the four it was made from.
await page.waitForFunction(() => {
  const n = [...document.querySelectorAll(".wb-card.wb-k-image")].find((m) => m.textContent.includes("Merged picture (4K)"));
  const i = n && n.querySelector("img.wb-img");
  return !!i && i.complete && i.naturalHeight > 0;
}, null, { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(300);
const afterMerge = await page.evaluate(() => {
  const n = [...document.querySelectorAll(".wb-card.wb-k-image")].find((m) => m.textContent.includes("Merged picture (4K)"));
  const s = document.querySelector(".wb-selbar");
  if (!n || !s || s.hidden) return { shown: false };
  const b = s.getBoundingClientRect();
  const meets = (a) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const a = n.getBoundingClientRect();
  return { shown: true, selected: n.classList.contains("wb-on"), card: [a.left, a.top, a.right, a.bottom].map(Math.round), bar: [b.left, b.top, b.right, b.bottom].map(Math.round),
    covers: [...document.querySelectorAll(".wb-card.wb-k-image")].filter((m) => meets(m.getBoundingClientRect())).map((m) => m.querySelector(".wb-name")?.textContent) };
});
check("  the merged picture comes in selected, and the bar over it covers neither it nor the four", afterMerge.shown && afterMerge.selected && afterMerge.covers.length === 0, JSON.stringify(afterMerge));
await shot("11-merged");
// "Make that into one bigger image", with nothing selected: the step the words become.
await onBoard().press("Escape");
await page.waitForTimeout(200);
const said = await page.evaluate(() => window.BeeZillaWhiteboard.current().act({ do: "board", value: "merge", say: "Merge the pictures into one" }));
check("the spoken step merges the pictures sitting together (not the merged one)", said && said.ok && /Merged 4 pictures/.test(said.note) && /3840/.test(said.note), JSON.stringify(said));

// ── F. text and a heading ────────────────────────────────────────────────
console.log("\nF. Text and a heading");
await page.setViewportSize({ width: 1280, height: 620 });
await page.waitForTimeout(400);
await page.evaluate(() => window.BeeZillaWhiteboard.current().fit());
await page.waitForTimeout(500);
await pick("chat", "text");
let spot = await emptySpot();
await page.mouse.click(spot[0], spot[1]);
await page.waitForTimeout(250);
await page.locator(".wb-ed-body").fill("Hello board");
await page.locator(".wb-editor .wb-primary").click();
await page.waitForTimeout(250);
const textCard = await page.evaluate(() => {
  const n = [...document.querySelectorAll(".wb-card.wb-words-text")].find((m) => m.textContent.includes("Hello board"));
  return n ? { size: parseFloat(getComputedStyle(n.querySelector(".wb-words-t")).fontSize), bg: getComputedStyle(n).backgroundColor } : null;
});
check("Text puts words on the board with no card around them", textCard && textCard.size >= 18 && /rgba\(0, 0, 0, 0\)|transparent/.test(textCard.bg), JSON.stringify(textCard));
await onBoard().press("Shift+T");
await page.waitForTimeout(120);
spot = await emptySpot();
await page.mouse.click(spot[0], spot[1]);
await page.waitForTimeout(250);
const headStart = await page.locator(".wb-ed-title").inputValue();
check("a new heading starts empty, ready to write (not \"Untitled\")", headStart === "", JSON.stringify(headStart));
await page.locator(".wb-ed-title").fill("Big title");
await page.locator(".wb-editor .wb-primary").click();
await page.waitForTimeout(250);
const headCard = await page.evaluate(() => {
  const n = [...document.querySelectorAll(".wb-card.wb-words-heading")].find((m) => m.textContent.includes("Big title"));
  if (!n) return null;
  const t = n.querySelector(".wb-words-t"), cs = getComputedStyle(t);
  return { size: parseFloat(cs.fontSize), lineH: parseFloat(cs.lineHeight), h: t.offsetHeight, w: t.offsetWidth };
});
check("Heading (Shift+T) puts a big title on the board", headCard && headCard.size >= 32, JSON.stringify(headCard));
check("  and the title stands on one line (it was \"Big / titl / e\")", headCard && headCard.h < headCard.lineH * 1.5, JSON.stringify(headCard));
// The bar for what is selected stays next to it, even on a full board (not nudged far off over
// other cards, where it is unclear what it belongs to).
const barNear = await page.evaluate(() => {
  const s = document.querySelector(".wb-selbar"), on = [...document.querySelectorAll(".wb-card.wb-on")];
  if (!s || s.hidden || !on.length) return { shown: false, on: on.length };
  const b = s.getBoundingClientRect(), rs = on.map((n) => n.getBoundingClientRect());
  const t = Math.min(...rs.map((r) => r.top)), f = Math.max(...rs.map((r) => r.bottom));
  return { shown: true, on: on.length, gap: Math.round(b.top >= f ? b.top - f : t - b.bottom) };
});
check("  the bar for it sits next to it", barNear.shown && barNear.gap >= 0 && barNear.gap <= 80, JSON.stringify(barNear));
await shot("12-text-and-heading");
await resetTool();

// ── J. the pen ───────────────────────────────────────────────────────────
console.log("\nJ. The pen draws; the drawing strip's tools; the wheel");
await pick("draw", "sketch:pen");
spot = await emptySpot();
await page.mouse.click(spot[0], spot[1]);
await page.waitForTimeout(500);
check("Pen, then a click on the board, opens a drawing with its tools", (await page.locator(".wb-card.wb-drawing").count()) === 1 && (await page.locator(".wb-sketchbar").isVisible()));
const cvBox = await page.locator(".wb-card.wb-drawing .wb-sk-canvas").boundingBox();
const cardBefore = await page.locator(".wb-card.wb-drawing").boundingBox();
await drag([cvBox.x + cvBox.width * 0.2, cvBox.y + cvBox.height * 0.3], [cvBox.x + cvBox.width * 0.8, cvBox.y + cvBox.height * 0.7], { steps: 14 });
const inked = await page.evaluate(() => {
  const cv = document.querySelector(".wb-card.wb-drawing .wb-sk-canvas");
  const d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 0 && d[i] < 100 && d[i + 1] < 100 && d[i + 2] < 100) n++;
  return n;
});
const cardAfter = await page.locator(".wb-card.wb-drawing").boundingBox();
check("a drag on it draws a line, and the drawing stays where it is", inked > 100 && cardAfter && Math.abs(cardAfter.x - cardBefore.x) <= 1 && Math.abs(cardAfter.y - cardBefore.y) <= 1,
  JSON.stringify({ inked, cardBefore, cardAfter }));
await page.locator('.wb-sk-tool[data-sk="ellipse"]').click();
// Main buttons are filled flat in the accent since 24 December 2026.
const accent = () => page.evaluate(() => { const i = document.createElement("i"); i.style.color = "var(--bz-accent)"; document.body.appendChild(i); const c = getComputedStyle(i).color; i.remove(); return c; });
const stOf = (q) => page.evaluate((s) => { const b = document.querySelector(s), c = getComputedStyle(b); return { fill: c.backgroundColor, edge: c.borderTopColor, edgeW: c.borderTopWidth, on: b.classList.contains("on") }; }, q);
const noEdge = (x) => /rgba\(0, 0, 0, 0\)|transparent/.test(x.edge) || x.edgeW === "0px";
const filled = await page.evaluate(() => getComputedStyle(document.querySelector(".wb-tool.on")).backgroundColor);
const chosen = await stOf('.wb-sk-tool[data-sk="ellipse"]');
check("the chosen tool (Ellipse) is filled like a main button, with no edge line to be cut off", chosen.on && noEdge(chosen) && chosen.fill === (await accent()) && chosen.fill === filled, JSON.stringify({ chosen, filled }));
// Pointed at, one by one: Talk's page-wide button:hover gave each a thin yellow edge, cut off at
// the hexagon's points.
const edged = [];
for (const t of ["pen", "marker", "eraser", "line", "arrow", "rect", "ellipse", "text"]) {
  await page.locator(`.wb-sk-tool[data-sk="${t}"]`).hover();
  await page.waitForTimeout(120);
  const x = await stOf(`.wb-sk-tool[data-sk="${t}"]`);
  if (!noEdge(x)) edged.push(t + " " + x.edge);
}
check("pointing at each drawing tool (Rectangle, Ellipse, Text…) shows no yellow edge to be cut off", edged.length === 0, edged.join(", "));
await page.locator('.wb-sk-tool[data-sk="text"]').hover();
await shot("16-drawing-strip");
await onBoard().press("Escape");     // the drawing closes, kept
await page.waitForTimeout(200);
// One notch of a mouse wheel over the board (which has the wheel once pressed).
spot = await emptySpot();
await page.mouse.click(spot[0], spot[1]);
await page.waitForTimeout(200);
const boardY = () => page.evaluate(() => { const m = /translate\((-?[\d.]+)px,\s*(-?[\d.]+)px\)/.exec(document.querySelector(".wb-world").style.transform || ""); return m ? Number(m[2]) : null; });
const y0 = await boardY();
await page.mouse.move(spot[0], spot[1]);
await page.mouse.wheel(0, 100);
await page.waitForTimeout(900);
const y1 = await boardY();
check("one wheel notch (100) moves the board about 60, gliding, not the whole 100", y0 !== null && y1 !== null && Math.abs(y0 - y1) >= 45 && Math.abs(y0 - y1) <= 70, `${y0} → ${y1}`);
await resetTool();

// ── G. a node window's exit ──────────────────────────────────────────────
console.log("\nG. A node window's X");
// His words were about the Browser skill's window; the API skill's shares the same head.
for (const [tool, label] of [["browser", "Browser skill"], ["api", "API skill"]]) {
  await pick("agent", tool);
  spot = await emptySpot();
  await page.mouse.click(spot[0], spot[1]);
  await page.waitForTimeout(600);
  const nx = await page.evaluate((k) => {
    const b = document.querySelector(".wb-nwin-" + k + " .wb-nwin-x");
    if (!b) return null;
    const win = b.closest(".wb-nwin"), r = b.getBoundingClientRect(), w = win.getBoundingClientRect();
    // The Browser skill's head holds the job's own name, to edit; the window itself is named.
    const t = win.querySelector(".wb-nwin-title");
    return { w: r.width, h: r.height, text: b.innerText.trim(), label: b.getAttribute("aria-label"), title: t ? t.textContent : win.getAttribute("aria-label"),
      topRight: Math.abs(r.right - w.right) <= 24 && Math.abs(r.top - w.top) <= 24 };
  }, tool);
  check(`the ${label}'s window is called ${label}; its exit is an X alone, 32px, at its top right`,
    nx && nx.w >= 32 && nx.h >= 32 && nx.text === "" && nx.label === "Close " + label && nx.title === label && nx.topRight, JSON.stringify(nx));
  await shot(tool === "browser" ? "13-browser-skill-x" : "13-api-skill-x");
  await page.locator(`.wb-nwin-${tool} .wb-nwin-x`).click();
  await page.waitForTimeout(250);
  check("  the X closes it", !(await page.locator(`.wb-nwin-${tool}`).isVisible()));
  await resetTool();
}

// ── H. the cards brought back into sight ─────────────────────────────────
console.log("\nH. Show them");
s = await seen();
await onBoard().press("h");
for (let i = 0; i < 4; i++) await drag([s.x1 + 40, (s.y1 + s.y2) / 2], [s.x2 - 20, (s.y1 + s.y2) / 2], { steps: 6 });
await page.waitForSelector(".wb-lost", { state: "visible", timeout: 5000 }).catch(() => {});
check("moved far away, the board offers to show the cards", await page.locator(".wb-lost").isVisible());
await shot("14-lost");
await page.locator(".wb-lost").click();
await page.waitForTimeout(900);
s = await seen();
const all = (await boxesOf(".wb-card")).filter((b) => b.w > 0);
const cb = { x1: Math.min(...all.map((b) => b.x)), y1: Math.min(...all.map((b) => b.y)), x2: Math.max(...all.map((b) => b.x + b.w)), y2: Math.max(...all.map((b) => b.y + b.h)) };
const midOff = { x: Math.abs((cb.x1 + cb.x2) / 2 - (s.x1 + s.x2) / 2), y: Math.abs((cb.y1 + cb.y2) / 2 - (s.y1 + s.y2) / 2) };
check("Show them puts every card in sight, in the middle of what can be seen",
  cb.x1 >= s.x1 - 2 && cb.x2 <= s.x2 + 2 && cb.y1 >= s.y1 - 2 && cb.y2 <= s.y2 + 2 && midOff.x <= (s.x2 - s.x1) * 0.12 && midOff.y <= (s.y2 - s.y1) * 0.12,
  JSON.stringify({ cards: cb, seen: s, midOff }));
await shot("15-shown");
// The board's foot near the window's (as here, at 1280×620): the page's gear is in that corner.
const gearClear = await page.evaluate(() => {
  const g = document.getElementById("bzGear"), z = document.querySelector(".wb-zoom");
  if (!g || !z) return { missing: !g ? "gear" : "zoom" };
  const meets = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  const a = g.getBoundingClientRect(), b = z.getBoundingClientRect();
  // Where the zoom bar would be without stepping aside, to show the two really would meet here.
  const was = z.style.marginRight;
  z.style.marginRight = "";
  const before = meets(a, z.getBoundingClientRect());
  z.style.marginRight = was;
  return { shown: a.width > 0 && a.height > 0, before, meet: meets(a, b), gear: [Math.round(a.left), Math.round(a.top), Math.round(a.right), Math.round(a.bottom)], zoom: [Math.round(b.left), Math.round(b.top), Math.round(b.right), Math.round(b.bottom)] };
});
check("the zoom buttons step clear of the page's settings gear (they would meet in this corner)", gearClear.shown && gearClear.before && gearClear.meet === false, JSON.stringify(gearClear));
await resetTool();

// ── I. the notification question ─────────────────────────────────────────
console.log("\nI. The notification question");
check("nothing is asked when the page opens", asksOnLoad === 0, `asked ${asksOnLoad}`);
await page.evaluate(() => document.getElementById("micBtn").click());
await page.waitForTimeout(400);
const asksAfter = await page.evaluate(() => window.__notifAsks);
check("it is asked once the person does something (the microphone)", asksAfter === 1, `asked ${asksAfter}`);

await browser.close();
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);
