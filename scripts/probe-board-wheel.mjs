// The wheel scrolls the page past the Idea Board until the board is pressed (owner,
// 28 Nov 2026: "when I scroll down, I want to scroll down past the board, not on the
// board, unless I click the board itself").
//   1. A board nobody has pressed: a mouse wheel over the empty board, over a card and
//      over the conversation card scrolls the page down past it; the board stays put
//      and the conversation does not scroll.
//   2. Press the board: the wheel moves the board and the page stays put; over the
//      conversation card it scrolls the conversation.
//   3. Press anywhere off the board: the wheel is the page's again.
//   4. A pinch (Ctrl + wheel) over a board nobody has pressed still zooms the board,
//      never the page.
//   5. Folded and opened again: the board starts without the wheel.
// usage: node scripts/probe-board-wheel.mjs [origin]      (BZ_PROBE_CDP=<DevTools URL> to reuse a browser)
//   Signed-in pages need a session: set BZ_PROBE_COOKIE to a "name=value" session
//   cookie, or leave it unset against a local server and the probe signs a throwaway
//   account in through the dev magic-link inbox (BZ_MAIL_LOG, default
//   .data/outbound-mail.jsonl in the server's folder).
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";

async function devSignIn() {
  const email = `probe-wheel-${Date.now().toString(36)}@test.local`;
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

const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addCookies([{
  name: cookie.slice(0, eqAt), value: cookie.slice(eqAt + 1),
  domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
}]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort()); // a probe is not a visit
page.on("pageerror", (e) => { console.log("page error:", e.message); failures++; });
await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });

async function openBoard() {
  // Open the board the way a person does: press into the Talk box.
  await page.waitForSelector("#chatInput");
  await page.evaluate(() => document.getElementById("chatInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  await page.waitForFunction(() => window.BeeZillaWhiteboard && window.BeeZillaWhiteboard.current() && document.querySelector(".wb-canvas"));
  await page.waitForTimeout(400);
}
await openBoard();
await page.evaluate(() => window.BeeZillaWhiteboard.current().addGraph({ nodes: [
  { id: "a", kind: "note", title: "Note A", body: "first idea", x: 0, y: 0 },
  { id: "b", kind: "skill", title: "Step B", body: "do the thing", x: 320, y: 0 },
], links: [{ from: "a", to: "b" }] }));
await page.waitForTimeout(600);

// The conversation as a card on the board, long enough to scroll on its own.
await page.evaluate(() => window.BeeZillaWhiteboard.current().conversation());
await page.waitForTimeout(400);
await page.evaluate(() => window.BeeZillaWhiteboard.current().conversation());
await page.waitForTimeout(300);
const hasChat = await page.evaluate(() => {
  const box = document.getElementById("chatMessages");
  if (!box || !document.querySelector(".wb-chat-body")) return false;
  for (let i = 0; i < 60; i++) {
    const p = document.createElement("div");
    p.className = "probe-filler";
    p.textContent = `Line ${i + 1} of a long conversation with BeeZilla.`;
    p.style.padding = "6px 0";
    box.appendChild(p);
  }
  return true;
});

// The page under the board must be long enough to scroll for this to mean anything.
const room = await page.evaluate(() => {
  const s = document.scrollingElement;
  const natural = s.scrollHeight - s.clientHeight;
  if (natural < 1500) {
    const pad = document.createElement("div");
    pad.id = "probeTail";
    pad.style.height = "2000px";
    document.body.appendChild(pad);
  }
  return natural;
});
console.log(`note  the page under the open board scrolls ${room}px on its own${room < 1500 ? " (lengthened for the probe)" : ""}`);

const look = () => page.evaluate(() => {
  const panel = document.querySelector(".wb-panel");
  let sc = null;
  for (let p = panel.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const oy = getComputedStyle(p).overflowY;
    if ((oy === "auto" || oy === "scroll") && p.scrollHeight > p.clientHeight) { sc = p; break; }
  }
  sc = sc || document.scrollingElement;
  const chat = [...document.querySelectorAll(".wb-chat-body *")].find((n) => {
    const s = getComputedStyle(n);
    return (s.overflowY === "auto" || s.overflowY === "scroll") && n.scrollHeight > n.clientHeight;
  });
  return {
    pageTop: Math.round(sc.scrollTop),
    board: document.querySelector(".wb-world").style.transform,
    chatTop: chat ? Math.round(chat.scrollTop) : null,
    held: panel.classList.contains("wb-wheel"),
    zoom: visualViewport.scale,
  };
});
const toTop = () => page.evaluate(() => { document.scrollingElement.scrollTop = 0; let p = document.querySelector(".wb-panel").parentElement; while (p) { if (p.scrollTop) p.scrollTop = 0; p = p.parentElement; } });
const spot = (sel, fx = 0.5, fy = 0.5) => page.evaluate(([s, x, y]) => {
  const n = document.querySelector(s);
  if (!n) return null;
  const r = n.getBoundingClientRect();
  return [Math.round(r.left + r.width * x), Math.round(r.top + r.height * y)];
}, [sel, fx, fy]);
async function wheelAt(xy, dy) {
  await page.mouse.move(xy[0], xy[1]);
  await page.mouse.wheel(0, dy);
  await page.waitForTimeout(450);
}
// The empty board: its lower right, away from the cards, the conversation and the zoom buttons.
const emptyBoard = () => spot(".wb-canvas", 0.35, 0.8);

// 1. Nobody has pressed the board.
{
  await toTop();
  const b0 = await look();
  check("the board starts without the wheel", !b0.held);
  await wheelAt(await emptyBoard(), 300);
  const b1 = await look();
  check("wheel over the empty board: the page scrolls down past it", b1.pageTop > b0.pageTop + 100, `${b0.pageTop} → ${b1.pageTop}`);
  check("wheel over the empty board: the board stays put", b1.board === b0.board, `${b0.board} → ${b1.board}`);

  await toTop();
  const c0 = await look();
  await wheelAt(await spot('.wb-world > .wb-card[aria-label="Note: Note A"]'), 300);
  const c1 = await look();
  check("wheel over a card: the page scrolls down past it", c1.pageTop > c0.pageTop + 100, `${c0.pageTop} → ${c1.pageTop}`);
  check("wheel over a card: the board stays put", c1.board === c0.board);

  if (hasChat && c0.chatTop !== null) {
    await toTop();
    const d0 = await look();
    await wheelAt(await spot(".wb-chat-body", 0.5, 0.5), 300);
    const d1 = await look();
    check("wheel over the conversation card: the page scrolls down past it", d1.pageTop > d0.pageTop + 100, `${d0.pageTop} → ${d1.pageTop}`);
    check("wheel over the conversation card: the conversation does not scroll", d1.chatTop === d0.chatTop, `${d0.chatTop} → ${d1.chatTop}`);
  } else {
    console.log("note  no conversation card with its own scroll on this board; that part was not checked");
  }
}

// 2. Press the board.
{
  await toTop();
  const at = await emptyBoard();
  await page.mouse.click(at[0], at[1]);
  await page.waitForTimeout(200);
  const e0 = await look();
  check("pressing the board gives it the wheel", e0.held);
  await wheelAt(at, 300);
  const e1 = await look();
  check("pressed: the wheel moves the board", e1.board !== e0.board, `${e0.board} → ${e1.board}`);
  check("pressed: the page stays put", e1.pageTop === e0.pageTop, `${e0.pageTop} → ${e1.pageTop}`);
  if (hasChat && e0.chatTop !== null) {
    const f0 = await look();
    await wheelAt(await spot(".wb-chat-body", 0.5, 0.5), -300);
    await wheelAt(await spot(".wb-chat-body", 0.5, 0.5), 200);
    const f1 = await look();
    check("pressed: over the conversation card the conversation scrolls", f1.chatTop !== f0.chatTop, `${f0.chatTop} → ${f1.chatTop}`);
    check("pressed: over the conversation card the page stays put", f1.pageTop === f0.pageTop, `${f0.pageTop} → ${f1.pageTop}`);
  }
}

// 3. Press anywhere off the board.
{
  const off = await page.evaluate(() => {
    const r = document.querySelector(".wb-panel").getBoundingClientRect();
    // Just under the board, or beside it.
    const y = Math.min(innerHeight - 5, r.bottom + 20);
    return y > r.bottom ? [Math.round(r.left + 40), Math.round(y)] : [Math.max(2, Math.round(r.left - 4)), Math.round(r.top + 40)];
  });
  await page.mouse.click(off[0], off[1]);
  await page.waitForTimeout(200);
  const g0 = await look();
  check("pressing off the board gives the wheel back to the page", !g0.held);
  await toTop();
  const g1 = await look();
  await wheelAt(await emptyBoard(), 300);
  const g2 = await look();
  check("after that, wheel over the board scrolls the page again", g2.pageTop > g1.pageTop + 100, `${g1.pageTop} → ${g2.pageTop}`);
  check("after that, the board stays put", g2.board === g1.board);
}

// 4. A pinch over a board nobody has pressed.
{
  await toTop();
  const h0 = await look();
  const at = await emptyBoard();
  await page.mouse.move(at[0], at[1]);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await page.waitForTimeout(400);
  const h1 = await look();
  check("a pinch (Ctrl + wheel) on a board nobody pressed zooms the board", h1.board !== h0.board, `${h0.board} → ${h1.board}`);
  check("a pinch never zooms or scrolls the page", h1.zoom === 1 && h1.pageTop === h0.pageTop, `zoom ${h1.zoom}, ${h0.pageTop} → ${h1.pageTop}`);
}

// 5. Fold away and open again.
{
  const at = await emptyBoard();
  await page.mouse.click(at[0], at[1]);
  await page.click(".wb-fold");
  await page.waitForTimeout(400);
  await openBoard();
  const i0 = await look();
  check("folded and opened again, the board starts without the wheel", !i0.held);
}

await context.close();
if (!process.env.BZ_PROBE_CDP) await browser.close();
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
