// Chat as the default, Miro's defaults and an animation from frames, on the Idea Board, in a real
// browser, signed in, on a production build (owner, 2026-12-07: "rather than skill being the
// default, it should be chat as the default … Rather than starting with N, just have it with C …
// I forgot if it's holding Shift or Alt that's supposed to scroll sideways. Put that in … Whatever
// defaults are missing from products like Miro, bring those in here … it should say before and
// after. So you have 2, and then you can add a step midway through … allow you to also upload one …
// the first one should become the input for the second one").
//
//   A. the rail: Select, Move the board, Chat and writing (C: Chat, Note, Text, Heading), …
//   B. a line out of a picture, let go on empty board: a chat pops out, joined, its box ready; it
//      asks, the answer streams into the card; its conversation is its own (History), not Talk's
//   C. Esc in an empty new chat takes it away; "a step" turns one into a step; C, the same letter
//      again, ⌘/Ctrl-click and a double-click on the dot each make a chat
//   D. Shift + scroll sideways; arrows move the board with nothing selected; right-drag moves it;
//      a card's menu behind its dots, the board's in the zoom bar; copy and paste; Alt/Option + drag; group and ungroup; front and back;
//      Enter edits; Undo and Redo buttons; Shift+2 and Shift+0
//   E. Animate: Before (the selected picture) and After; + adds a step; the pad shows the frame
//      before under the sheet; a drawn frame is made from its drawing and the frame before it (and
//      the first frame); Upload fills a frame; a picture dropped on a frame fills it; Make the
//      animation puts a looping GIF beside the card; everything is still there after a reload
//
// usage: node scripts/probe-board-chat-frames.mjs [origin]
//   BZ_PROBE_CDP=<DevTools address>  drive that browser (the AI screen's windowless one) instead of launching one
//   BZ_STUB_LOG=<file>               the stand-in provider's log: checks what each chat and frame sent
//   SHOTS=<folder>                   keep screenshots
// The server's provider should be a stand-in (BZ_CHAT_BASE_URL at a local stub) so nothing is spent.
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const STUB_LOG = process.env.BZ_STUB_LOG || "";
const SHOTS = process.env.SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

async function devSignIn() {
  const email = `probe-chat-${Date.now().toString(36)}@test.local`;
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
const shot = async (name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }).catch((e) => console.log(`(screenshot ${name} not taken: ${String(e.message).split(/\r?\n/)[0]})`));
};
const stubLines = () => (STUB_LOG && existsSync(STUB_LOG) ? readFileSync(STUB_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const eqAt = cookie.indexOf("=");
const browser = process.env.BZ_PROBE_CDP ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP) : await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 860 } });
await context.addCookies([{
  name: cookie.slice(0, eqAt), value: cookie.slice(eqAt + 1),
  domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
}]);
await context.addInitScript(() => {
  const N = function () {};
  N.permission = "denied";
  N.requestPermission = () => Promise.resolve("denied");
  Object.defineProperty(window, "Notification", { value: N, configurable: true, writable: true });
});
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort());
// BZ_PROBE_FILES=1: the board's script and styles from this checkout, without a rebuild (quick checks).
if (process.env.BZ_PROBE_FILES) {
  for (const f of ["whiteboard.js", "whiteboard.css"]) {
    await page.route(new RegExp(`/buzzy/${f.replace(".", "\\.")}(\\?|$)`), (r) => r.fulfill({ status: 200, contentType: f.endsWith(".js") ? "text/javascript" : "text/css", body: readFileSync(`public/buzzy/${f}`, "utf8") }));
  }
}
const pageErrors = [];
page.on("pageerror", (e) => { pageErrors.push(String(e).slice(0, 300)); });

await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" }).catch(() => page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" }));
await page.waitForSelector("#chatInput", { timeout: 30000 });
await page.waitForTimeout(1200);
await page.evaluate(() => document.getElementById("chatInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
await page.waitForFunction(() => window.BeeZillaWhiteboard && window.BeeZillaWhiteboard.current() && document.querySelector(".wb-canvas"));
await page.waitForTimeout(600);
// A conversation first: a board belongs to its conversation (a fresh visit opens a blank board in
// front of a new one), so the reload at the end can open this one again from History.
await page.locator("#chatInput").fill("Hello, BeeZilla");
await page.locator("#chatInput").press("Enter");
await page.waitForFunction(() => typeof window.bzTabSession === "function" && /^sess_/.test(window.bzTabSession() || ""), null, { timeout: 90000 });
await page.waitForTimeout(2500);
const mainSession = await page.evaluate(() => window.bzTabSession());
console.log("      main conversation:", mainSession);
await page.evaluate(() => document.getElementById("chatInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
await page.waitForFunction(() => window.BeeZillaWhiteboard && window.BeeZillaWhiteboard.current() && document.querySelector(".wb-canvas"));
await page.waitForTimeout(800);

const cards = () => page.evaluate(() => [...document.querySelectorAll(".wb-world > .wb-card")].map((n) => ({ id: n.getAttribute("data-id"), cls: n.className })));
const count = async (kindClass) => (await cards()).filter((c) => !kindClass || c.cls.includes(kindClass)).length;
const view = () => page.evaluate(() => {
  const t = getComputedStyle(document.querySelector(".wb-world")).transform;
  const m = /matrix\(([^)]+)\)/.exec(t);
  if (!m) return { x: 0, y: 0, z: 1 };
  const v = m[1].split(",").map(Number);
  return { x: Math.round(v[4]), y: Math.round(v[5]), z: Math.round(v[0] * 100) / 100 };
});
const box = (sel) => page.locator(sel).first().boundingBox();
const emptySpot = (prefer) => page.evaluate((prefer) => {
  const c = document.querySelector(".wb-canvas"), r = c.getBoundingClientRect();
  const bar = document.querySelector(".wb-toolbar").getBoundingClientRect();
  const x1 = Math.max(r.left, bar.right + 30), y1 = Math.max(r.top, 0) + 40, x2 = Math.min(r.right, innerWidth) - 80, y2 = Math.min(r.bottom, innerHeight) - 120;
  const free = (x, y) => {
    const e = document.elementFromPoint(x, y);
    return !!e && c.contains(e) && !e.closest(".wb-card, .wb-selbar, .wb-zoom, .wb-lost, .wb-fly, .wb-areabar, .wb-sketchbar, .wb-menu, path, line");
  };
  const pts = [];
  for (let gy = 0; gy <= 10; gy++) for (let gx = 0; gx <= 14; gx++) pts.push([x1 + (x2 - x1) * gx / 14, y1 + (y2 - y1) * gy / 10]);
  if (prefer) pts.sort((a, b) => Math.hypot(a[0] - prefer[0], a[1] - prefer[1]) - Math.hypot(b[0] - prefer[0], b[1] - prefer[1]));
  for (const [x, y] of pts) if (free(x, y) && free(x + 60, y + 60) && free(x - 40, y - 30) && free(x + 160, y + 120) && free(x + 160, y - 30)) return [Math.round(x), Math.round(y)];
  return null;
}, prefer || null);
const press = async (key) => { await page.locator(".wb-canvas").press(key); await page.waitForTimeout(150); };
const clickEmpty = async () => { const s = await emptySpot(); await page.mouse.click(s[0], s[1]); await page.waitForTimeout(120); };

// A picture of their own on the board: a sunset drawn in the page, into the Library.
async function putPicture(title, colours, at) {
  return page.evaluate(async ({ title, colours, at }) => {
    const cv = document.createElement("canvas");
    cv.width = 480; cv.height = 320;
    const g = cv.getContext("2d");
    const grad = g.createLinearGradient(0, 0, 0, 320);
    grad.addColorStop(0, colours[0]); grad.addColorStop(1, colours[1]);
    g.fillStyle = grad; g.fillRect(0, 0, 480, 320);
    g.fillStyle = colours[2]; g.beginPath(); g.arc(240, 230, 70, 0, Math.PI * 2); g.fill();
    g.fillStyle = "#1d3557"; g.fillRect(0, 250, 480, 70);
    const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
    const r = await fetch("/api/buzzy/assets", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "image/png", "x-bz-path": title.replace(/\W+/g, "-") + ".png" }, body: blob });
    const j = await r.json();
    const board = window.BeeZillaWhiteboard.current();
    const c = board.addCard({ kind: "image", title, url: "/api/buzzy/assets/" + j.id, contentType: "image/png", exact: !!at }, at || undefined);
    return { id: c.id, url: c.url };
  }, { title, colours, at: at || null });
}

// ── A. the rail ──────────────────────────────────────────────────────────────
console.log("\nA. The rail");
const rail = await page.evaluate(() => [...document.querySelectorAll(".wb-toolbar .wb-tool[data-group]")].map((b) => `${b.getAttribute("data-group")}:${(b.querySelector(".wb-key") || {}).textContent}`));
check("Select, Move the board, then Chat and writing on C, then the rest", rail.join(",") === "select:V,hand:H,chat:C,agent:A,draw:D,video:F,upload:U,image:I", rail.join(","));
await page.locator('.wb-tool[data-group="chat"]').click();
await page.waitForTimeout(200);
const chatOpts = await page.locator(".wb-fly-item strong").allInnerTexts();
check("its options: Chat, Note, Text, Heading", chatOpts.join("|") === "Chat|Note|Text|Heading", chatOpts.join("|"));
await shot("01-rail-chat-group");
await page.locator(".wb-fly-x").click();
await press("Escape");

// ── B. a line out of a picture becomes a chat ─────────────────────────────────
console.log("\nB. A chat pops out of a line");
const s0 = await emptySpot();
const pic = await putPicture("Sunset over the bay", ["#ff9a3c", "#ff4e50", "#ffd23f"], null);
await page.waitForTimeout(700);
const picNode = page.locator(`.wb-card[data-id="${pic.id}"]`);
await picNode.hover();
const port = await picNode.locator(".wb-port").boundingBox();
const pb = await picNode.boundingBox();
const before = await count();
let drop = await emptySpot([pb.x + pb.width + 260, pb.y + 60]);
await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2);
await page.mouse.down();
await page.mouse.move(drop[0] - 60, drop[1], { steps: 6 });
await page.mouse.move(drop[0], drop[1], { steps: 4 });
await page.mouse.up();
await page.waitForTimeout(500);
const asks = (await cards()).filter((c) => c.cls.includes("wb-k-ask"));
check("letting go on empty board makes one chat (not a step)", asks.length === 1 && (await count()) === before + 1 && (await count("wb-k-skill")) === 0, JSON.stringify(await cards()));
const askId = asks[0] && asks[0].id;
const ask = page.locator(`.wb-card[data-id="${askId}"]`);
const focusedBox = await page.evaluate(() => document.activeElement && document.activeElement.classList.contains("wb-ask-in"));
check("its question box has the keys at once", focusedBox);
const ph = await ask.locator(".wb-ask-in").getAttribute("placeholder");
check("it says what it is about: “Sunset over the bay”", /Ask about “Sunset over the bay”/.test(ph || "") && /About “Sunset over the bay”/.test(await ask.locator(".wb-ask-about").innerText()), ph);
check("a step or a note is one press away while it is new", (await ask.locator(".wb-ask-turninto").allInnerTexts()).join("|") === "a step|a note");
const joined = await page.evaluate(({ a, b }) => {
  const key = Object.keys(localStorage).find((k) => k.startsWith("bz.board.") && localStorage.getItem(k).includes(a));
  const st = JSON.parse(localStorage.getItem(key));
  return st.links.some((l) => l.from === b && l.to === a);
}, { a: askId, b: pic.id });
check("the chat is joined to the picture with a line", joined);
await shot("02-chat-popped-out");
await page.keyboard.type("What colours are in this picture?");
await page.keyboard.press("Enter");
await page.waitForTimeout(300);
check("asking shows the question and a waiting answer at once", (await ask.locator(".wb-ask-q").count()) === 1 && /Thinking|Stand-in/.test(await ask.locator(".wb-ask-a").first().innerText()));
await page.waitForFunction((id) => {
  const n = document.querySelector(`.wb-card[data-id="${id}"]`);
  return n && !n.classList.contains("wb-s-running") && /\S/.test((n.querySelector(".wb-ask-a") || {}).textContent || "") && !/Thinking/.test(n.querySelector(".wb-ask-a").textContent);
}, askId, { timeout: 120000 }).catch(() => {});
const answer = await ask.locator(".wb-ask-a").first().innerText();
console.log("      answer:", answer.slice(0, 240));
check("the answer lands in the chat card", answer.length > 10 && !/couldn't|Sign in/i.test(answer), answer.slice(0, 200));
if (STUB_LOG) {
  const chats = stubLines().filter((l) => l.kind === "chat");
  check("BeeZilla's answer was written knowing what is joined to the chat (the picture)", chats.some((l) => l.stream && /Sunset over the bay/.test(l.about || "")), JSON.stringify(chats.map((l) => l.about)).slice(0, 300));
  check("…and a model that can see looked at the picture itself", chats.some((l) => l.pics >= 1 && !l.json), JSON.stringify(chats.map((l) => l.pics)));
}
await shot("03-chat-answered");
const sessions = await page.evaluate(async () => (await (await fetch("/api/buzzy/sessions", { credentials: "same-origin" })).json()));
const list = Array.isArray(sessions) ? sessions : sessions.sessions || [];
const chatSession = list.find((s) => /^Chat about “Sunset over the bay”/.test(s.title || ""));
check("the chat is a conversation of its own in History", !!chatSession, JSON.stringify(list.map((s) => s.title)).slice(0, 300));
await page.waitForTimeout(700);
const saved = await page.evaluate((id) => {
  const key = Object.keys(localStorage).find((k) => k.startsWith("bz.board.") && localStorage.getItem(k).includes(id));
  const c = JSON.parse(localStorage.getItem(key)).cards.find((x) => x.id === id);
  return JSON.parse(c.chat || "{}");
}, askId);
check("the card keeps the exchange and its own conversation (never Talk's)", saved.m && saved.m.length === 1 && /^sess_/.test(saved.s || "") && saved.s !== mainSession && (!chatSession || saved.s === chatSession.id), JSON.stringify(saved).slice(0, 300));

// ── C. other ways to a chat, and the way back ─────────────────────────────────
console.log("\nC. Other ways to a chat");
async function dragOut(fromId, to) {
  const n = page.locator(`.wb-card[data-id="${fromId}"]`);
  await n.hover();
  const p = await n.locator(".wb-port").boundingBox();
  await page.mouse.move(p.x + p.width / 2, p.y + p.height / 2);
  await page.mouse.down();
  await page.mouse.move(to[0] - 40, to[1], { steps: 5 });
  await page.mouse.move(to[0], to[1], { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(400);
}
let n0 = await count("wb-k-ask");
await dragOut(pic.id, await emptySpot([pb.x + pb.width + 200, pb.y + 320]));
check("another line out makes another chat", (await count("wb-k-ask")) === n0 + 1);
await page.keyboard.press("Escape");
await page.waitForTimeout(300);
check("Esc in its empty box takes it away again", (await count("wb-k-ask")) === n0);
await dragOut(pic.id, await emptySpot([pb.x + pb.width + 200, pb.y + 320]));
const fresh = (await cards()).filter((c) => c.cls.includes("wb-k-ask")).map((c) => c.id).find((id) => id !== askId);
await page.locator(`.wb-card[data-id="${fresh}"] .wb-ask-turninto`, { hasText: "a step" }).click();
await page.waitForTimeout(300);
check("“a step” turns it into a step, with its editor open", (await page.locator(`.wb-card[data-id="${fresh}"]`).getAttribute("class")).includes("wb-k-skill") && (await page.locator(".wb-editor").count()) === 1);
await page.locator(".wb-editor .wb-ed-head .wb-btn").click();      // Close, empty: the blank step goes
await page.waitForTimeout(300);
check("…and left blank, the step goes again", (await page.locator(`.wb-card[data-id="${fresh}"]`).count()) === 0);
await clickEmpty();
n0 = await count("wb-k-ask");
await press("c");
const s1 = await emptySpot();
await page.mouse.click(s1[0], s1[1]);
await page.waitForTimeout(300);
check("C then a click puts a chat there", (await count("wb-k-ask")) === n0 + 1);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
await clickEmpty();
await press("c");
await press("c");
const toolNow = await page.evaluate(() => document.querySelector(".wb-canvas").classList.contains("wb-placing"));
check("the same letter again puts the tool down", !toolNow);
n0 = await count("wb-k-ask");
const s2 = await emptySpot();
await page.keyboard.down(process.platform === "darwin" ? "Meta" : "Control");
await page.mouse.click(s2[0], s2[1]);
await page.keyboard.up(process.platform === "darwin" ? "Meta" : "Control");
await page.waitForTimeout(300);
check("⌘-click (Ctrl-click) on empty board makes a chat there", (await count("wb-k-ask")) === n0 + 1);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
n0 = await count("wb-k-ask");
await picNode.hover();
const pd = await picNode.locator(".wb-port").boundingBox();
await page.mouse.dblclick(pd.x + pd.width / 2, pd.y + pd.height / 2);
await page.waitForTimeout(400);
check("a double-click on a card's dot makes a chat about it, to its right", (await count("wb-k-ask")) === n0 + 1);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);

// ── D. the defaults ─────────────────────────────────────────────────────────
console.log("\nD. The defaults people bring from Miro");
await clickEmpty();
let v0 = await view();
const sp = await emptySpot();
await page.mouse.move(sp[0], sp[1]);
await page.keyboard.down("Shift");
await page.mouse.wheel(0, 120);
await page.keyboard.up("Shift");
await page.waitForTimeout(600);
let v1 = await view();
check("Shift + scroll moves the board sideways, not up and down", v1.x !== v0.x && v1.y === v0.y, JSON.stringify([v0, v1]));
v0 = await view();
await press("ArrowRight");
v1 = await view();
check("with nothing selected, an arrow key moves the board", v1.x === v0.x - 60, JSON.stringify([v0, v1]));
v0 = await view();
await page.mouse.move(sp[0], sp[1]);
await page.mouse.down({ button: "right" });
await page.mouse.move(sp[0] + 80, sp[1] + 40, { steps: 6 });
await page.mouse.up({ button: "right" });
await page.waitForTimeout(250);
v1 = await view();
check("a right-button drag moves the board, and opens no menu", v1.x === v0.x + 80 && v1.y === v0.y + 40 && !(await page.locator(".wb-menu").isVisible()), JSON.stringify([v0, v1]));
const sm = await emptySpot();
await page.mouse.click(sm[0], sm[1], { button: "right" });
await page.waitForTimeout(250);
check("a right-click opens no menu (owner, 2026-12-25; more in probe-board-right-button.mjs)", !(await page.locator(".wb-menu").isVisible()));
await page.locator(".wb-zmore").click();
await page.waitForTimeout(250);
const emptyMenu = await page.locator(".wb-menu-item > span:first-child").allInnerTexts();
check("the menu says where it is, with an X", (await page.locator(".wb-menu-title").innerText()).toLowerCase() === "the board" && (await page.locator(".wb-menu-x").count()) === 1);
check("the dots in the zoom bar: Paste, Select all, Fit everything", emptyMenu.join("|") === "Paste|Select all|Fit everything", emptyMenu.join("|"));
await shot("04-menu-empty-board");
await page.keyboard.press("Escape");
await page.waitForTimeout(150);
check("Esc closes the menu", !(await page.locator(".wb-menu").isVisible()));
// Everything in view first (the "How it works" box beside the Chat card moves where things land).
await press("Alt+1");
await page.waitForTimeout(500);
const pbx = await picNode.boundingBox();
await page.mouse.move(pbx.x + pbx.width / 2, pbx.y + 10);
await page.waitForTimeout(150);
await picNode.locator(":scope > .wb-cardmenu").click();
await page.waitForTimeout(250);
const cardMenu = await page.locator(".wb-menu-item > span:first-child").allInnerTexts();
check("the dots on a picture: Ask about this, Edit, Animate it, Download, Copy, Cut, Duplicate, front, back, group, Remove",
  ["Ask about this", "Animate it", "Download", "Copy", "Cut", "Duplicate", "Bring to front", "Send to back", "Group in an area", "Remove"].every((x) => cardMenu.includes(x)), cardMenu.join("|"));
await shot("05-menu-card");
const away = await emptySpot();               // found afresh: the menu is open over the board now
await page.mouse.click(away[0], away[1]);     // the house rule: nothing closes on a press outside it
await page.waitForTimeout(200);
check("a press elsewhere leaves it open (only Esc or its X close it)", await page.locator(".wb-menu").isVisible());
await page.locator(".wb-menu-x").click();
await page.waitForTimeout(150);
check("its X closes it", !(await page.locator(".wb-menu").isVisible()));
// Copy and paste.
await picNode.click({ position: { x: 30, y: 12 } });
let pics0 = await count("wb-k-image");
const mod = process.platform === "darwin" ? "Meta" : "Control";
await page.keyboard.press(`${mod}+c`);
await page.waitForTimeout(250);
const sp2 = await emptySpot([pbx.x + 40, pbx.y + pbx.height + 220]);
await page.mouse.move(sp2[0], sp2[1]);
await page.keyboard.press(`${mod}+v`);
await page.waitForTimeout(500);
check("copy and paste: a copy of the picture where the pointer is", (await count("wb-k-image")) === pics0 + 1);
// Undo, then the Undo / Redo buttons.
await page.locator('.wb-zbtn[aria-label^="Undo"]').click();
await page.waitForTimeout(300);
check("the Undo button takes it back", (await count("wb-k-image")) === pics0);
await page.locator('.wb-zbtn[aria-label^="Redo"]').click();
await page.waitForTimeout(300);
check("the Redo button brings it back", (await count("wb-k-image")) === pics0 + 1);
await page.locator('.wb-zbtn[aria-label^="Undo"]').click();
await page.waitForTimeout(300);
// Alt/Option + drag: a copy moves, the picture stays.
pics0 = await count("wb-k-image");
const pbx2 = await picNode.boundingBox();
const to2 = await emptySpot([pbx2.x + pbx2.width + 120, pbx2.y + 300]);
await page.mouse.move(pbx2.x + 40, pbx2.y + 12);
await page.keyboard.down("Alt");
await page.mouse.down();
await page.mouse.move(to2[0], to2[1], { steps: 8 });
await page.mouse.up();
await page.keyboard.up("Alt");
await page.waitForTimeout(300);
const pbx3 = await picNode.boundingBox();
check("Alt/Option + drag moves a copy and leaves the picture where it was", (await count("wb-k-image")) === pics0 + 1 && Math.abs(pbx3.x - pbx2.x) < 2 && Math.abs(pbx3.y - pbx2.y) < 2);
await page.locator('.wb-zbtn[aria-label^="Undo"]').click();
await page.waitForTimeout(300);
// Alt/Option + an arrow: a copy beside it, that way (not where the pointer is; review, 2026-12-07).
await picNode.click({ position: { x: 30, y: 12 } });
const sp3 = await emptySpot();
await page.mouse.move(sp3[0], sp3[1]);         // the pointer elsewhere on the board
pics0 = await count("wb-k-image");
await press("Alt+ArrowRight");
await page.waitForTimeout(400);
const pos = await page.evaluate((id) => {
  const all = [...document.querySelectorAll(".wb-world > .wb-card.wb-k-image")];
  const me = document.querySelector(`.wb-card[data-id="${id}"]`);
  const sel = all.filter((n) => n.classList.contains("wb-on") && n !== me);
  const a = me.getBoundingClientRect(), b = sel[0] ? sel[0].getBoundingClientRect() : null;
  return b ? { dy: Math.round(b.top - a.top), gap: Math.round(b.left - a.right) } : null;
}, pic.id);
check("Alt/Option + → puts a copy right beside it, level with it", (await count("wb-k-image")) === pics0 + 1 && pos && Math.abs(pos.dy) <= 1 && pos.gap > 0 && pos.gap < 120, JSON.stringify(pos));
await page.locator('.wb-zbtn[aria-label^="Undo"]').click();
await page.waitForTimeout(300);
// Group and ungroup.
await picNode.click({ position: { x: 30, y: 12 } });
await page.keyboard.press(`${mod}+g`);
await page.waitForTimeout(300);
check("Ctrl/⌘+G groups the selection in an area", (await count("wb-k-area")) === 1);
await page.keyboard.press(`${mod}+Shift+g`);
await page.waitForTimeout(300);
check("Shift+Ctrl/⌘+G takes the area away, the picture stays", (await count("wb-k-area")) === 0 && (await picNode.count()) === 1);
// Front and back.
await picNode.click({ position: { x: 30, y: 12 } });
await press("[");
const firstCard = await page.evaluate(() => { const c = [...document.querySelectorAll(".wb-world > .wb-card")].filter((n) => !n.classList.contains("wb-k-area")); return c[0] && c[0].getAttribute("data-id"); });
check("[ sends it to the back", firstCard === pic.id, firstCard);
await press("]");
const lastCard = await page.evaluate(() => { const c = [...document.querySelectorAll(".wb-world > .wb-card")]; return c[c.length - 1].getAttribute("data-id"); });
check("] brings it to the front", lastCard === pic.id, lastCard);
// Enter edits; Shift+2 and Shift+0.
await press("Enter");
check("Enter opens the selected card's editor", (await page.locator(".wb-editor").count()) === 1);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
// …and on a card that has the keys itself (reached with Tab, say): both reviewers asked.
await picNode.focus();
await page.keyboard.press("Enter");
await page.waitForTimeout(250);
check("Enter on a card that has the keys opens its editor too", (await page.locator(".wb-editor").count()) === 1);
await page.keyboard.press("Escape");
await page.waitForTimeout(200);
await picNode.click({ position: { x: 30, y: 12 } });
await press("Shift+Digit2");
await page.waitForTimeout(500);
const zs = await view();
await press("Shift+Digit0");
await page.waitForTimeout(500);
const z1 = await view();
check("Shift+2 zooms to the selection and Shift+0 goes back to 100%", zs.z !== 1 && z1.z === 1, JSON.stringify([zs, z1]));
await shot("06-after-defaults");

// ── E. an animation from frames ──────────────────────────────────────────────
console.log("\nE. Animate: before and after");
await press("Shift+Digit1");
await page.waitForTimeout(500);
await picNode.click({ position: { x: 30, y: 12 } });
await page.locator('.wb-tool[data-group="video"]').click();
await page.locator('.wb-fly-item[data-tool="animate"]').click();
await page.waitForTimeout(600);
const frames = page.locator(".wb-card.wb-k-frames").first();
check("Animate with a picture selected: an animation card", (await count("wb-k-frames")) === 1);
const names = await frames.locator(".wb-fr-name").allInnerTexts();
check("it says Before and After, the picture is the Before", names.join("|").toLowerCase() === "before|after" && (await frames.locator(".wb-fr-slot").first().locator("img").getAttribute("src")) === pic.url, names.join("|"));
check("Before is filled, After waits: Draw or Upload", (await frames.locator(".wb-fr-slot").nth(1).locator(".wb-fr-btn").allInnerTexts()).slice(0, 2).join("|") === "Draw|Upload");
check("BeeZilla can still move the picture itself", (await frames.locator(".wb-fr-old").count()) === 1);
await shot("07-animation-card");
await frames.locator(".wb-fr-add").first().click();
await page.waitForTimeout(300);
check("+ adds a step in the middle: Before, Step 1, After", (await frames.locator(".wb-fr-name").allInnerTexts()).join("|").toLowerCase() === "before|step 1|after");
// Draw Step 1 in the pad.
async function drawFrame(i, strokes, startFromBefore) {
  await frames.locator(".wb-fr-slot").nth(i).locator(".wb-fr-btn", { hasText: /^(Draw|Redraw)$/ }).click();
  await page.waitForSelector(".wb-fpad");
  await page.waitForTimeout(500);
  if (startFromBefore) { await page.locator(".wb-fpad .wb-sk-act", { hasText: "Start from the frame before" }).click(); await page.waitForTimeout(400); }
  const st = await box(".wb-fpad-live");
  for (const s of strokes) {
    await page.mouse.move(st.x + st.width * s[0], st.y + st.height * s[1]);
    await page.mouse.down();
    for (let k = 2; k < s.length; k += 2) await page.mouse.move(st.x + st.width * s[k], st.y + st.height * s[k + 1], { steps: 6 });
    await page.mouse.up();
  }
}
await drawFrame(1, [[0.3, 0.7, 0.45, 0.45, 0.6, 0.7], [0.45, 0.45, 0.45, 0.2]], false);
const onion = await page.evaluate(() => { const o = document.querySelector(".wb-fpad-onion"); return o && !o.hidden ? o.getAttribute("src") : ""; });
check("the pad shows the frame before faintly under the sheet", onion === pic.url, onion);
check("…with Start from the frame before, and the drawing tools", (await page.locator(".wb-fpad .wb-sk-act", { hasText: "Start from the frame before" }).count()) === 1 && (await page.locator(".wb-fpad .wb-sk-tool").count()) === 7);
await page.locator(".wb-fpad-words").fill("the sun rises");
await shot("08-pad-onion-skin");
const imgCalls0 = stubLines().filter((l) => l.kind === "image").length;
await page.locator(".wb-fpad-done").click();
await page.waitForFunction(() => !document.querySelector(".wb-fpad"), null, { timeout: 30000 });
await page.waitForFunction(() => {
  const s = document.querySelectorAll(".wb-k-frames .wb-fr-slot")[1];
  return s && !s.classList.contains("wb-fr-working") && s.querySelector("img") && !s.querySelector(".wb-fr-tag");
}, null, { timeout: 120000 }).catch(() => {});
await page.waitForTimeout(700);
const f1 = await page.evaluate(() => JSON.parse(document.querySelector(".wb-k-frames") && (() => {
  const id = document.querySelector(".wb-k-frames").getAttribute("data-id");
  const key = Object.keys(localStorage).find((k) => k.startsWith("bz.board.") && localStorage.getItem(k).includes(id));
  return JSON.parse(localStorage.getItem(key)).cards.find((c) => c.id === id).frames;
})()));
check("the drawn step is made into a finished picture, and its drawing is kept", f1.f[1].d && f1.f[1].u && f1.f[1].s === "made" && f1.f[1].w === "the sun rises", JSON.stringify(f1.f[1]));
if (STUB_LOG) {
  const calls = stubLines().filter((l) => l.kind === "image").slice(imgCalls0);
  check("Step 1 was made from its drawing and the frame before it (2 pictures)", calls.length === 1 && calls[0].refs === 2 && /Image 2 is the frame before it/.test(calls[0].prompt), JSON.stringify(calls).slice(0, 300));
}
// After: start from the frame before, change it.
const imgCalls1 = stubLines().filter((l) => l.kind === "image").length;
await drawFrame(2, [[0.2, 0.3, 0.8, 0.3]], true);
await page.locator(".wb-fpad-done").click();
await page.waitForFunction(() => !document.querySelector(".wb-fpad"), null, { timeout: 30000 });
await page.waitForFunction(() => {
  const s = document.querySelectorAll(".wb-k-frames .wb-fr-slot")[2];
  return s && !s.classList.contains("wb-fr-working") && s.querySelector("img") && !s.querySelector(".wb-fr-tag");
}, null, { timeout: 120000 }).catch(() => {});
if (STUB_LOG) {
  const calls = stubLines().filter((l) => l.kind === "image").slice(imgCalls1);
  check("After was made from its drawing, the frame before (Step 1) and the first frame (3 pictures)", calls.length === 1 && calls[0].refs === 3 && /Image 3 is the first frame/.test(calls[0].prompt), JSON.stringify(calls).slice(0, 300));
}
await shot("09-frames-made");
// Upload into a new step.
await frames.locator(".wb-fr-add").first().click();
await page.waitForTimeout(300);
const pngPath = "/tmp/bz-probe-frame.png";
writeFileSync(pngPath, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVQI12P4z8DwnwEJMDEgARQOACFUA/9wTOtQAAAAAElFTkSuQmCC", "base64"));
const [chooser] = await Promise.all([page.waitForEvent("filechooser"), frames.locator(".wb-fr-slot").nth(1).locator(".wb-fr-btn", { hasText: "Upload" }).click()]);
await chooser.setFiles(pngPath);
await page.waitForFunction(() => { const s = document.querySelectorAll(".wb-k-frames .wb-fr-slot")[1]; return s && s.querySelector("img"); }, null, { timeout: 20000 }).catch(() => {});
check("Upload fills a frame with a picture from the computer", (await frames.locator(".wb-fr-slot").nth(1).locator("img").count()) === 1);
// A picture from the board, dropped on a frame.
await frames.locator(".wb-fr-add").last().click();
await page.waitForTimeout(300);
const other = await putPicture("Night sky", ["#0b1d51", "#1d3557", "#f1faee"], null);
await page.waitForTimeout(600);
await press("Escape");                       // nothing selected: no selection bar over the cards
await press("Shift+Digit1");                 // everything in view
await page.waitForTimeout(800);
const otherNode = page.locator(`.wb-card[data-id="${other.id}"]`);
const ob = await otherNode.boundingBox();
const slotIdx = (await frames.locator(".wb-fr-slot").count()) - 2;
const target = await frames.locator(".wb-fr-slot").nth(slotIdx).locator(".wb-fr-face").boundingBox();
// A point of the picture's own (nothing on top of it there).
const grab = await page.evaluate(({ id, b }) => {
  for (const [fx, fy] of [[0.5, 0.15], [0.3, 0.1], [0.5, 0.6], [0.2, 0.5], [0.8, 0.5]]) {
    const x = b.x + b.width * fx, y = b.y + b.height * fy;
    const e = document.elementFromPoint(x, y);
    if (e && e.closest(".wb-card") && e.closest(".wb-card").getAttribute("data-id") === id && !e.closest(".wb-rm, .wb-port")) return [x, y];
  }
  return null;
}, { id: other.id, b: ob });
check("the picture to drop is in sight", !!grab && !!target, JSON.stringify({ ob, target }));
await page.mouse.move(grab[0], grab[1]);
await page.mouse.down();
await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 12 });
await page.mouse.up();
await page.waitForTimeout(400);
const ob2 = await otherNode.boundingBox();
check("a picture let go on a frame goes into it, and goes back to its place", (await frames.locator(".wb-fr-slot").nth(slotIdx).locator("img").getAttribute("src")) === other.url && Math.abs(ob2.x - ob.x) < 2 && Math.abs(ob2.y - ob.y) < 2);
await shot("10-five-frames");
// Make the animation.
await frames.locator(".wb-fr-go").click();
await page.waitForFunction(() => [...document.querySelectorAll(".wb-world > .wb-card.wb-k-image img")].some((i) => /\/api\/buzzy\/assets\//.test(i.src) && i.closest(".wb-card").querySelector(".wb-name") && /\(GIF\)/.test(i.closest(".wb-card").querySelector(".wb-name").textContent)), null, { timeout: 90000 }).catch(() => {});
const gifUrl = await page.evaluate(() => {
  const n = [...document.querySelectorAll(".wb-world > .wb-card.wb-k-image")].find((c) => /\(GIF\)/.test((c.querySelector(".wb-name") || {}).textContent || ""));
  return n ? n.querySelector("img").getAttribute("src") : "";
});
let gifInfo = null;
if (gifUrl) {
  gifInfo = await page.evaluate(async (u) => {
    const r = await fetch(u, { credentials: "same-origin" });
    const b = new Uint8Array(await r.arrayBuffer());
    let frames = 0;
    for (let i = 0; i + 2 < b.length; i++) if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 0x04) frames++;
    return { type: r.headers.get("content-type"), head: String.fromCharCode(...b.slice(0, 6)), frames, bytes: b.length, w: b[6] | (b[7] << 8), h: b[8] | (b[9] << 8) };
  }, gifUrl);
}
console.log("      GIF:", JSON.stringify(gifInfo));
check("Make the animation puts a looping GIF beside the card", !!gifInfo && gifInfo.head === "GIF89a" && gifInfo.frames >= 10 && Math.max(gifInfo.w, gifInfo.h) === 480, JSON.stringify(gifInfo));
await shot("11-animation-made");
// Keep the GIF with the screenshots (SHOTS), to look at.
async function keepGif(url, name) {
  if (!SHOTS || !url) return;
  const b64 = await page.evaluate(async (u) => {
    const r = await fetch(u, { credentials: "same-origin" });
    const b = new Uint8Array(await r.arrayBuffer());
    let s = "";
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    return btoa(s);
  }, url);
  writeFileSync(`${SHOTS}/${name}`, Buffer.from(b64, "base64"));
}
await keepGif(gifUrl, "animation-frames.gif");

// ── E2. drawn by hand from nothing: a ball, its drawings kept as they are ─────────
console.log("\nE2. A flip book drawn by hand");
await press("Escape");
const framesBefore = await count("wb-k-frames");
await page.locator('.wb-tool[data-group="video"]').click();
await page.locator('.wb-fly-item[data-tool="animate"]').click();
await page.waitForTimeout(700);
check("Animate with nothing selected: a new card with an empty Before and After", (await count("wb-k-frames")) === framesBefore + 1);
const ball = page.locator(".wb-card.wb-k-frames").last();
await ball.locator(".wb-fr-chip", { hasText: "Finished pictures" }).click();
await page.waitForTimeout(250);
check("Finished pictures off: the drawings are the frames", (await ball.locator(".wb-fr-chip", { hasText: "Finished pictures" }).getAttribute("aria-pressed")) === "false");
await ball.locator(".wb-fr-add").first().click();
await page.waitForTimeout(250);
const imgBefore = stubLines().filter((l) => l.kind === "image").length;
// A ball: up on the left, down in the middle, up on the right.
const ballAt = async (i, cx, cy) => {
  await ball.locator(".wb-fr-slot").nth(i).locator(".wb-fr-btn", { hasText: /^(Draw|Redraw)$/ }).click();
  await page.waitForSelector(".wb-fpad");
  await page.waitForTimeout(400);
  await page.locator(".wb-fpad .wb-sk-ink[data-ink=\"#e5484d\"]").click();
  await page.locator(".wb-fpad .wb-sk-size", { hasText: "Thick" }).click();
  const st = await box(".wb-fpad-live");
  const R = 0.08;
  for (let k = 0; k < 4; k++) {               // a filled-looking ball: rings of strokes
    const r = R * (1 - k * 0.22);
    await page.mouse.move(st.x + st.width * (cx + r), st.y + st.height * cy);
    await page.mouse.down();
    for (let a = 1; a <= 24; a++) {
      const t = (a / 24) * Math.PI * 2;
      await page.mouse.move(st.x + st.width * (cx + r * Math.cos(t)), st.y + st.height * (cy + r * Math.sin(t) * (st.width / st.height)));
    }
    await page.mouse.up();
  }
  await page.locator(".wb-fpad .wb-sk-ink[data-ink=\"#111111\"]").click();
  await page.mouse.move(st.x + st.width * 0.05, st.y + st.height * 0.92);
  await page.mouse.down();
  await page.mouse.move(st.x + st.width * 0.95, st.y + st.height * 0.92, { steps: 6 });
  await page.mouse.up();
  await page.locator(".wb-fpad-done").click();
  await page.waitForFunction(() => !document.querySelector(".wb-fpad"), null, { timeout: 30000 });
  await page.waitForTimeout(500);
};
await ballAt(0, 0.2, 0.25);
await ballAt(1, 0.5, 0.78);
await ballAt(2, 0.8, 0.25);
check("drawn frames with Finished pictures off are not sent to the picture maker", stubLines().filter((l) => l.kind === "image").length === imgBefore);
await ball.locator(".wb-fr-go").click();
await page.waitForFunction(() => {
  const cards = [...document.querySelectorAll(".wb-world > .wb-card.wb-k-image")].filter((c) => /\(GIF\)/.test((c.querySelector(".wb-name") || {}).textContent || ""));
  return cards.length >= 2;
}, null, { timeout: 60000 }).catch(() => {});
const ballGif = await page.evaluate(() => {
  const cards = [...document.querySelectorAll(".wb-world > .wb-card.wb-k-image")].filter((c) => /\(GIF\)/.test((c.querySelector(".wb-name") || {}).textContent || ""));
  return cards.length >= 2 ? cards[cards.length - 1].querySelector("img").getAttribute("src") : "";
});
check("the hand-drawn flip book becomes its own GIF", !!ballGif);
await keepGif(ballGif, "animation-ball.gif");
await shot("11b-ball-animation");
// Everything is still there after a reload.
await page.waitForTimeout(1500);       // the board's last save reaches the account
const ids = (await cards()).map((c) => c.id).sort();
const boardKey = await page.evaluate(() => Object.keys(localStorage).find((k) => k.startsWith("bz.board.") && /"kind":"frames"/.test(localStorage.getItem(k))) || "");
console.log("      board:", boardKey);
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForSelector("#chatInput", { timeout: 30000 });
await page.waitForTimeout(1500);
await page.evaluate((id) => window.bzOpenSession({ id }), mainSession);
await page.waitForTimeout(1500);
await page.evaluate(() => { const b = document.getElementById("chatInput"); if (b) b.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })); });
await page.waitForFunction(() => window.BeeZillaWhiteboard && window.BeeZillaWhiteboard.current() && document.querySelector(".wb-canvas .wb-k-frames"), null, { timeout: 30000 }).catch(() => {});
await page.waitForTimeout(1200);
const ids2 = (await cards()).map((c) => c.id).sort();
const keptAnswer = await page.locator(`.wb-card[data-id="${askId}"] .wb-ask-a`).first().innerText().catch(() => "");
check("after a reload: every card, the chat's answer and the animation's frames are still there",
  JSON.stringify(ids) === JSON.stringify(ids2) && keptAnswer === answer && (await page.locator(".wb-k-frames .wb-fr-slot img").count()) >= 4, `${ids.length} vs ${ids2.length}`);
await shot("12-after-reload");
// The account's copy has them, cleaned.
const acct = await page.evaluate(async (key) => {
  const id = key.slice("bz.board.".length);
  const r = await fetch("/api/buzzy/whiteboards/" + encodeURIComponent(id), { credentials: "same-origin" });
  return r.ok ? r.json() : { status: r.status };
}, boardKey);
const acctState = acct && (acct.board || acct.whiteboard || acct);
const acctCards = (acctState && (acctState.state ? acctState.state.cards : acctState.cards)) || [];
check("the account keeps the chat and the animation too", acctCards.some((c) => c.kind === "ask" && /"m":\[\{/.test(c.chat || "")) && acctCards.some((c) => c.kind === "frames" && /"out":"\/api\/buzzy\/assets\/\d+"/.test(c.frames || "")), JSON.stringify(acct).slice(0, 300));

// A phone: the chat and the animation fit.
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(600);
await shot("13-phone");
await page.setViewportSize({ width: 1440, height: 860 });

check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));
console.log(`\n${failures ? failures + " FAILED" : "all passed"}`);
await context.close().catch(() => {});
if (!process.env.BZ_PROBE_CDP) await browser.close().catch(() => {});
process.exit(failures ? 1 : 0);
