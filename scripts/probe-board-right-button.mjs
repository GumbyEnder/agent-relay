// The right button only moves the Idea Board; what can be done with a card is behind its three dots (owner,
// 25 Dec 2026: "when I let go, it opens a menu … You can't right-click, because you need the right-click to move").
//   1. A right-button drag moves the board from anywhere on it: empty board, a card, the conversation, a box
//      nobody writes in. No menu, no card chosen, no card moved.
//   2. The browser's "a menu, please" (contextmenu) is turned away whenever it comes: with the press (a Mac,
//      Linux), after letting go (Windows), and wherever the pointer is by then.
//   3. A right click that doesn't move does nothing at all. On a Mac, Control + click is the right button.
//   4. A button let go outside the window doesn't leave the board stuck to the pointer.
//   5. Every card has its dots: in its corner at 100 %; at half size on the corner, as big as ever, when it is pointed
//      at; from far off in the bar of the chosen card. They open the menu beside the card, all of it on the screen;
//      Esc and its X close it, a press elsewhere doesn't; it goes with its card when the board moves.
//   6. Shift + F10 and a finger held on a card open the same menu. The board's own is behind the dots in the zoom
//      bar; several chosen cards have one menu, behind the dots in their bar.
//   7. On a phone: tap a card, the dots in its bar are a finger wide.
// usage: node scripts/probe-board-right-button.mjs [origin]      (BZ_PROBE_CDP, BZ_PROBE_COOKIE, BZ_MAIL_LOG as in
//   probe-board-wheel.mjs; SHOTS=<folder> keeps pictures)
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";

async function devSignIn() {
  const email = `probe-right-${Date.now().toString(36)}@test.local`;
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

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const eqAt = cookie.indexOf("=");
const browser = process.env.BZ_PROBE_CDP
  ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP)
  : await chromium.launch({ args: ["--no-sandbox"] });

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
}

const SHOTS = process.env.SHOTS || "";
async function open(options) {
  const context = await browser.newContext(options);
  await context.addCookies([{
    name: cookie.slice(0, eqAt), value: cookie.slice(eqAt + 1),
    domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
  }]);
  const page = await context.newPage();
  await page.route(/openpanel\.dev/, (r) => r.abort()); // a probe is not a visit
  page.on("pageerror", (e) => { console.log("page error:", e.message); failures++; });
  await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#chatInput");
  await page.waitForTimeout(800);
  await page.evaluate(() => document.getElementById("chatInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  await page.waitForFunction(() => window.BeeZillaWhiteboard && window.BeeZillaWhiteboard.current() && document.querySelector(".wb-canvas"));
  await page.waitForTimeout(400);
  await page.evaluate(() => {
    const b = window.BeeZillaWhiteboard.current();
    b.clear();
    b.addGraph({ nodes: [
      { id: "a", kind: "note", title: "Note A", body: "first idea", x: 0, y: 0 },
      { id: "b", kind: "skill", title: "Step B", body: "do the thing", x: 320, y: 0 },
    ], links: [{ from: "a", to: "b" }] });
    b.addCard({ kind: "ask", title: "Chat" });
    b.conversation();
  });
  await page.waitForTimeout(500);
  return page;
}
const page = await open({ viewport: { width: 1440, height: 900 } });
const shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name}.png` }); };
const state = (p = page) => p.evaluate(() => {
  const m = new DOMMatrix(getComputedStyle(document.querySelector(".wb-world")).transform);
  return { x: Math.round(m.e), y: Math.round(m.f), z: Math.round(m.a * 100) / 100, menu: !document.querySelector(".wb-menu").hidden,
    chosen: document.querySelectorAll(".wb-card.wb-on").length, cards: [...document.querySelectorAll(".wb-card")].map((c) => c.style.left + "," + c.style.top).join(" ") };
});
// Every "contextmenu" the browser sends, and whether it was turned away.
await page.evaluate(() => { window.__asked = []; window.addEventListener("contextmenu", (e) => { setTimeout(() => window.__asked.push(e.defaultPrevented), 0); }, true); });
const asked = () => page.evaluate(() => new Promise((r) => setTimeout(() => { const a = window.__asked; window.__asked = []; r(a); }, 60)));
// Windows sends it after the button is up: said here by hand, so it is checked on any computer. True: turned away.
const late = (x, y) => page.evaluate(([x, y]) => !document.elementFromPoint(x, y).dispatchEvent(new PointerEvent("contextmenu", {
  bubbles: true, cancelable: true, composed: true, button: 2, buttons: 0, pointerType: "mouse", clientX: x, clientY: y,
})), [x, y]);
const middle = async (sel) => { const b = await page.locator(sel).first().boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
const free = () => page.evaluate(() => {
  const r = document.querySelector(".wb-canvas").getBoundingClientRect();
  for (let y = r.bottom - 60; y > r.top + 40; y -= 12) for (let x = r.left + 120; x < r.right - 60; x += 16) {
    if ([[0, 0], [40, 24], [-40, -24]].every(([a, b]) => document.elementFromPoint(x + a, y + b)?.classList?.contains("wb-canvas"))) return [x, y];
  }
  return null;
});
async function drag(from, dx, dy) {
  await page.mouse.move(...from);
  await page.mouse.down({ button: "right" });
  await page.mouse.move(from[0] + dx, from[1] + dy, { steps: 4 });
  await page.mouse.up({ button: "right" });
}

console.log("\n1 and 2. Held and dragged");
await page.evaluate(() => [...document.querySelectorAll(".wb-zbtn")].find((b) => /^Fit/.test(b.title)).click());
await page.waitForTimeout(500);
await page.mouse.click(...(await free()));            // nothing chosen (what was just put up is)
check("nothing is chosen to begin with", (await state()).chosen === 0);
const places = [["empty board", await free()], ["a card", await middle(".wb-card.wb-k-note")], ["the conversation", await middle(".wb-chat-body")], ["a box nobody writes in", await middle(".wb-ask-in")]];
for (const [name, from] of places) {
  const a = await state();
  await drag(from, 60, 30);
  const turned = await late(from[0] + 60, from[1] + 30), b = await state(), asks = await asked();
  check(`from ${name}: the board moves with it`, b.x === a.x + 60 && b.y === a.y + 30, JSON.stringify([a, b]));
  check("  no menu, no card chosen, none moved", !b.menu && b.chosen === 0 && b.cards === a.cards, JSON.stringify(b));
  check("  the browser's own menu is turned away, with the press and after it", turned && asks.every(Boolean), JSON.stringify([turned, asks]));
  await drag([from[0] + 60, from[1] + 30], -60, -30);
}
{
  const from = await free(), talk = await middle("#chatInput");
  await page.mouse.move(...from); await page.mouse.down({ button: "right" }); await page.mouse.move(...talk, { steps: 4 }); await page.mouse.up({ button: "right" });
  check("let go over the Talk box: no menu there either", (await late(...talk)) && !(await state()).menu);
  await page.waitForTimeout(1200);
  check("a second later the Talk box has its own menu again (spelling, paste)", !(await late(...talk)));
  await drag(from, 10, 0); await asked();
  await page.mouse.click(...talk); await page.mouse.click(...talk, { button: "right" });
  check("  at once, when it is pressed itself", (await asked()).every((x) => x === false));
  await page.evaluate(() => [...document.querySelectorAll(".wb-zbtn")].find((b) => /^Fit/.test(b.title)).click());
  await page.waitForTimeout(400); await asked();
}

console.log("\n3. Clicked");
for (const [name, at] of [["empty board", await free()], ["a card", await middle(".wb-card.wb-k-note")]]) {
  const a = await state();
  await page.mouse.click(...at, { button: "right" });
  const turned = await late(...at), b = await state();
  check(`a right click on ${name} does nothing`, turned && !b.menu && b.chosen === 0 && b.x === a.x && b.y === a.y, JSON.stringify([a, b]));
}
if (await page.evaluate(() => /Mac/.test(navigator.platform))) {
  const from = await middle(".wb-card.wb-k-note"), a = await state();
  await page.keyboard.down("Control"); await page.mouse.move(...from); await page.mouse.down(); await page.mouse.move(from[0] + 40, from[1] + 20, { steps: 3 }); await page.mouse.up(); await page.keyboard.up("Control");
  const b = await state();
  check("Control + drag on a Mac moves the board like the right button", b.x === a.x + 40 && b.y === a.y + 20 && !b.menu && b.chosen === 0 && b.cards === a.cards, JSON.stringify([a, b]));
}

console.log("\n4. Let go outside the window");
{
  const from = await free();
  await page.mouse.move(...from); await page.mouse.down({ button: "right" }); await page.mouse.move(from[0] + 20, from[1], { steps: 2 });
  await page.evaluate(([x, y]) => document.querySelector(".wb-canvas").dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerId: 1, pointerType: "mouse", buttons: 0, clientX: x, clientY: y })), [from[0] + 20, from[1]]);
  const a = await state();
  await page.mouse.move(from[0] + 90, from[1] + 40, { steps: 2 });
  const b = await state();
  check("the board is not stuck to the pointer", a.x === b.x && a.y === b.y && !(await page.evaluate(() => document.querySelector(".wb-canvas").classList.contains("wb-panning"))), JSON.stringify([a, b]));
  await page.mouse.up({ button: "right" });
}

console.log("\n5. A card's three dots");
await page.waitForTimeout(1100);
check("every card has them, with a name", await page.evaluate(() => [...document.querySelectorAll(".wb-card")].every((c) => { const b = c.querySelector(":scope > .wb-cardmenu"); return b && /^What you can do with /.test(b.getAttribute("aria-label")) && b.getAttribute("aria-haspopup") === "menu"; })));
const menuBox = () => page.locator(".wb-menu").boundingBox();
for (const z of [100, 50]) {
  if (z === 100) await page.locator(".wb-zlabel").click();
  else for (let i = 0; i < 9 && parseInt(await page.locator(".wb-zlabel").innerText()) > z; i++) { await page.locator('.wb-zbtn[aria-label^="Zoom out"]').click(); }
  await page.waitForTimeout(400);
  const card = page.locator(".wb-card.wb-k-note").first(), at = await card.boundingBox(), from = await free(), cv = await page.locator(".wb-canvas").boundingBox();
  if (from) await drag(from, cv.x + 420 - at.x, cv.y + 150 - at.y);
  const c = await card.boundingBox(), dots = card.locator(":scope > .wb-cardmenu");
  await page.mouse.move(cv.x + 90, cv.y + cv.height - 20); await page.waitForTimeout(300);
  const seen = await dots.isVisible();
  check(z === 100 ? "at 100 % they are there without pointing at the card" : `at ${z} % they wait until the card is pointed at`, seen === (z === 100));
  await page.mouse.move(c.x + c.width * 0.3, c.y + Math.min(12, c.height / 2)); await page.waitForTimeout(150);
  const d = await dots.boundingBox();
  check(`  ${Math.round(d.width)} px wide, in the card's top right corner`, d.width >= 24 && d.height >= 24 && Math.abs(d.x + d.width - (c.x + c.width)) < 20 && Math.abs(d.y + d.height - c.y) < 36, JSON.stringify({ c, d }));
  await page.mouse.move(d.x + d.width / 2, d.y + d.height / 2, { steps: 5 }); await page.mouse.down(); await page.mouse.up(); await page.waitForTimeout(200);
  const m = await menuBox();
  check("  they open its menu, all of it on the screen, beside the card", !!m && m.x >= 0 && m.y >= 0 && m.x + m.width <= 1440 && m.y + m.height <= 900 && (m.x >= c.x + c.width || m.x + m.width <= c.x), JSON.stringify({ m, c }));
  if (z === 100) {
    const items = await page.locator(".wb-menu-item > span:first-child").allInnerTexts();
    check("  what can be done with a note, Remove last", ["Ask about this", "Edit", "Copy", "Cut", "Duplicate", "Bring to front", "Send to back", "Group in an area"].every((x) => items.includes(x)) && items.at(-1) === "Remove", items.join("|"));
    await shot(page, "right-button-menu");
    await page.mouse.click(cv.x + 90, cv.y + cv.height - 20); await page.waitForTimeout(150);
    check("  a press elsewhere leaves it open", (await state()).menu);
    await drag(await free(), -50, 20); const moved = await menuBox();
    check("  it goes with its card when the board moves", (await state()).menu && Math.abs(moved.x - m.x + 50) <= 2, JSON.stringify([m, moved]));
    await page.locator(".wb-menu-x").click();
    check("  its X closes it, and the keys are on the dots", !(await state()).menu && (await page.evaluate(() => document.activeElement.classList.contains("wb-cardmenu"))));
  } else {
    await page.keyboard.press("Escape");
    check("  Esc closes it", !(await state()).menu);
  }
  await page.locator(".wb-canvas").press("Escape");
}

{
  for (let i = 0; i < 9; i++) await page.locator('.wb-zbtn[aria-label^="Zoom out"]').click();
  await page.waitForTimeout(400);
  const card = page.locator(".wb-card.wb-k-ask").first(), c = await card.boundingBox();
  await page.mouse.click(c.x + c.width / 2, c.y + 3); await page.waitForTimeout(250);
  await page.locator(".wb-selmore").click(); await page.waitForTimeout(150);
  const m = await menuBox();
  check("from far off (20 %) the chosen card's menu is in its bar, for a chat card too", !!m && m.y >= 0 && m.y + m.height <= 900 && (await page.locator(".wb-menu-title").innerText()).toLowerCase() === "chat", JSON.stringify(m));
  await page.keyboard.press("Escape"); await page.locator(".wb-canvas").press("Escape");
}

{
  await page.locator(".wb-zlabel").click(); await page.waitForTimeout(300);
  const note = page.locator(".wb-card.wb-k-note").first(), step = page.locator(".wb-card.wb-k-skill").first();
  const show = async (c) => { const b = await c.boundingBox(), cv = await page.locator(".wb-canvas").boundingBox(), f = await free(); await drag(f, cv.x + 420 - b.x, cv.y + 150 - b.y); await page.waitForTimeout(100); };
  const reopen = async () => { await page.locator(".wb-canvas").press("Escape"); await note.locator(":scope > .wb-cardmenu").click(); await page.waitForTimeout(150); };
  await show(note);
  await reopen();
  await page.locator("#chatInput").click(); await page.keyboard.type("ab"); await page.keyboard.press("ArrowLeft"); await page.keyboard.press("Home"); await page.keyboard.press("ArrowDown");
  check("with the menu open, a box someone writes in keeps its keys", (await state()).menu && (await page.evaluate(() => document.activeElement.id)) === "chatInput");
  await page.keyboard.press("Escape"); await page.locator("#chatInput").fill("");
  await reopen();
  const spot = await step.evaluate((n) => {        // of the other card, where the menu doesn't lie over it
    const r = n.getBoundingClientRect();
    for (let x = r.right - 8; x > r.left; x -= 6) for (let y = r.bottom - 18; y > r.top + 36; y -= 6) { const e = document.elementFromPoint(x, y); if (e && n.contains(e) && !e.closest("button, .wb-handle")) return [x, y]; }
    return null;
  });
  await page.mouse.click(...spot); await page.waitForTimeout(150);
  check("another card can be pressed with the menu open", (await state()).menu && (await step.evaluate((n) => n.classList.contains("wb-on"))));
  await page.locator(".wb-menu-item", { hasText: "Remove" }).click(); await page.waitForTimeout(200);
  check("  and Remove takes the card whose menu it is", (await note.count()) === 0 && (await step.count()) === 1);
  await page.locator('.wb-zbtn[aria-label^="Undo"]').click(); await page.waitForTimeout(300);
  await reopen();
  await page.locator('.wb-zbtn[aria-label^="Redo"]').click(); await page.waitForTimeout(300);
  check("undo and redo close it: the board is drawn anew", !(await state()).menu);
  await page.locator('.wb-zbtn[aria-label^="Undo"]').click(); await page.waitForTimeout(300);
}

console.log("\n6. Keys, a held finger, the board's own");
await page.locator(".wb-zlabel").click(); await page.waitForTimeout(300);
await page.locator(".wb-card.wb-k-note").first().focus();
await page.keyboard.press("Shift+F10"); await page.waitForTimeout(150);
check("Shift + F10 opens the chosen card's menu, on its first line", (await state()).menu && (await page.locator(".wb-menu-title").innerText()).toLowerCase() === "note" && (await page.evaluate(() => document.activeElement.classList.contains("wb-menu-item"))));
await page.keyboard.press("ArrowDown"); await page.keyboard.press("Escape");
check("Esc closes it", !(await state()).menu);
await page.waitForTimeout(1100);
const finger = await page.evaluate(() => { const c = document.querySelector(".wb-card.wb-k-note"); return !c.dispatchEvent(new PointerEvent("contextmenu", { bubbles: true, cancelable: true, button: 0, pointerType: "touch" })); });
check("a finger held on a card opens its menu", finger && (await state()).menu);
await page.keyboard.press("Escape");
await page.locator(".wb-zmore").click(); await page.waitForTimeout(150);
const own = await page.locator(".wb-menu-item > span:first-child").allInnerTexts();
check("the dots in the zoom bar: Paste, Select all, Fit everything", own.join("|").startsWith("Paste|Select all|Fit everything"), own.join("|"));
await page.locator(".wb-menu-item", { hasText: "Select all" }).click();
{ const s = await state(); check("Select all chooses every card", s.chosen === s.cards.split(" ").length, JSON.stringify(s)); }
await page.locator(".wb-selmore").click(); await page.waitForTimeout(150);
{
  const m = await menuBox(), title = (await page.locator(".wb-menu-title").innerText()).toLowerCase();
  check("with several chosen the dots in their bar open one menu for all", /^\d+ cards$/.test(title) && m.y >= 0 && m.y + m.height <= 900, JSON.stringify({ title, m }));
  await page.locator(".wb-selmore").click();
  check("  and close it again", !(await state()).menu);
}

await page.locator(".wb-canvas").press("Escape"); await page.locator(".wb-zmore").click(); await page.waitForTimeout(100);
const left = await page.evaluate(() => {
  window.BeeZillaWhiteboard.current().destroy();
  return document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
});
check("the board folded away with its menu open leaves nothing behind", left && !(await page.locator(".wb-menu").count()));

console.log("\n7. A phone");
const phone = await open({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
{
  await phone.waitForTimeout(600);
  const card = phone.locator(".wb-card:not(.wb-k-chat)").first();
  await phone.evaluate(() => [...document.querySelectorAll(".wb-zbtn")].find((b) => /^Fit/.test(b.title)).click()); await phone.waitForTimeout(500);
  await phone.locator(".wb-canvas").press("Escape"); await phone.waitForTimeout(200);
  const c = await card.boundingBox();
  await phone.touchscreen.tap(c.x + Math.min(12, c.width / 3), c.y + Math.min(8, c.height / 3)); await phone.waitForTimeout(500);
  const dots = phone.locator(".wb-selmore"), d = await dots.boundingBox();
  check("a tapped card has its dots in its bar, a finger wide", !!d && d.width >= 43.5 && d.height >= 43.5 && d.x >= 0 && d.x + d.width <= 390, JSON.stringify({ c, d }));
  const under = await phone.evaluate(([x, y]) => { const e = document.elementFromPoint(x, y); return e ? String(e.className.baseVal ?? e.className) : ""; }, [d.x + d.width / 2, d.y + d.height / 2]);
  await shot(phone, "right-button-phone-card");
  await phone.touchscreen.tap(d.x + d.width / 2, d.y + d.height / 2); await phone.waitForTimeout(400);
  const m = await phone.locator(".wb-menu").boundingBox();
  check("they open its menu, all of it on the screen", !!m && m.x >= 0 && m.x + m.width <= 390 && m.y >= 0 && m.y + m.height <= 844, JSON.stringify({ m, under }));
  await shot(phone, "right-button-phone");
}

console.log(failures ? `\n${failures} failed` : "\nAll good");
await browser.close();
process.exit(failures ? 1 : 0);
