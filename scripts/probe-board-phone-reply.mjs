// The conversation card on a phone board (#618, buzzygrok 2026-12-04). The Idea Board
// is the conversation's home now, so a reply has to land where it can be read: at
// 360/390/430 the 360x480 card sat in board coordinates, right of the viewport and
// half under the tool palette, so reading a reply meant panning sideways. `scrollWidth`
// read 390 all along — the board clips its own overflow — which is why the CR-39 walk
// went green over those shots. This probe measures the card's box against the canvas,
// the palette and the viewport, with a message and a reply put in the thread by hand
// (no model call, no network turn), at each phone width and at 1280x900 and 1280x800.
// 1280x800 is the #623 case: the canvas ends at y=653 and the 480px card used to end at
// 707. The dock checks are #625: the settings gear (nav.js #bzDock) floats over the
// board's bottom-right corner and the card must end above it, not under it.
// usage: node scripts/probe-board-phone-reply.mjs [origin]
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
const SHOTS = process.env.BZ_PROBE_SHOTS || "";

async function devSignIn() {
  const email = `probe-phone-${Date.now().toString(36)}@test.local`;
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
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
await ctx.addCookies([{
  name: cookie.slice(0, eqAt),
  value: cookie.slice(eqAt + 1),
  domain: new URL(ORIGIN).hostname,
  path: "/",
}]);

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
}
const overlap = (a, b) => !!(a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom);
const box = (x) => {
  if (!x) return null;
  const b = x.getBoundingClientRect();
  return {
    left: Math.round(b.left), right: Math.round(b.right),
    top: Math.round(b.top), bottom: Math.round(b.bottom),
    width: Math.round(b.width), height: Math.round(b.height),
  };
};

for (const [width, height] of [[360, 844], [390, 844], [430, 844], [1280, 900], [1280, 800]]) {
  const page = await ctx.newPage();
  await page.setViewportSize({ width, height });
  await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.bzOpenBoard === "function" && !!window.BeeZillaWhiteboard, null, { timeout: 15000 });
  // The page's own open, with the thread: the same one the Idea Board button performs.
  await page.evaluate(() => window.bzOpenBoard(true));
  await page.waitForSelector("#obBoard .wb-k-chat", { state: "visible", timeout: 15000 });
  await page.waitForFunction(() => !!document.getElementById("talkWsThread"));
  // A message and a reply, put in by hand — the reply is what voice-stage syncs on.
  const mounted = await page.evaluate(() => {
    const thread = document.getElementById("talkWsThread");
    const say = (cls, text) => {
      const d = document.createElement("div");
      d.className = "bubble" + (cls ? " " + cls : "");
      d.textContent = text;
      thread.appendChild(d);
      return d;
    };
    say("me", "What should I pick up next?");
    say("", "This reply has to be readable on this phone without panning the board.");
    const board = window.BeeZillaWhiteboard.current();
    if (!board) return "the board is not open";
    return board.conversation();
  });
  check(`[${width}] the conversation card is up`, mounted === true, String(mounted));
  await page.waitForTimeout(120);

  const m = await page.evaluate(() => {
    const canvas = document.querySelector("#obBoard .wb-canvas") || document.querySelector(".wb-canvas");
    const thread = document.getElementById("talkWsThread");
    const card = thread.closest(".wb-card") || thread;
    const tools = (canvas.parentElement || canvas).querySelector(".wb-toolbar");
    const b = (x) => {
      if (!x) return null;
      const r = x.getBoundingClientRect();
      return {
        left: Math.round(r.left), right: Math.round(r.right),
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        width: Math.round(r.width), height: Math.round(r.height),
      };
    };
    const bubbles = [...thread.querySelectorAll(".bubble")];
    const dock = document.getElementById("bzDock");
    const gear = document.getElementById("bzGear");
    return {
      canvas: b(canvas), card: b(card), tools: b(tools),
      dock: b(dock), gear: b(gear),
      last: b(bubbles[bubbles.length - 1]),
      vw: innerWidth, vh: innerHeight,
    };
  });

  const { canvas, card, tools, dock, gear, last, vw, vh } = m;
  console.log(`      [${width}x${height}] canvas ${JSON.stringify(canvas)} card ${JSON.stringify(card)} palette ${JSON.stringify(tools)} dock ${JSON.stringify(dock)}`);
  check(`[${width}x${height}] the card is no wider than the canvas`, card.width <= canvas.width + 1, `${card.width} > ${canvas.width}`);
  check(`[${width}x${height}] the card is inside the canvas (left/right)`, card.left >= canvas.left - 1 && card.right <= canvas.right + 1,
    `card ${card.left}..${card.right} vs canvas ${canvas.left}..${canvas.right}`);
  check(`[${width}x${height}] the card is inside the canvas (top/bottom)`, card.top >= canvas.top - 1 && card.bottom <= canvas.bottom + 1,
    `card ${card.top}..${card.bottom} vs canvas ${canvas.top}..${canvas.bottom}`);
  check(`[${width}x${height}] the card is clear of the tool palette`, !!tools && !overlap(card, tools),
    `card ${JSON.stringify(card)} palette ${JSON.stringify(tools)}`);
  // #625: nav.js puts the settings dock (gear + live-mic pill) at the document root, fixed
  // in the bottom-right corner, over the board's own canvas. The card must end above it,
  // not under it — this is the check the signed-in #619 QA found by eye.
  check(`[${width}x${height}] the card is clear of the settings dock`, !dock || !overlap(card, dock),
    `card ${JSON.stringify(card)} dock ${JSON.stringify(dock)}`);
  check(`[${width}x${height}] the settings gear is clear of the card`, !gear || !overlap(card, gear),
    `card ${JSON.stringify(card)} gear ${JSON.stringify(gear)}`);
  check(`[${width}x${height}] the reply itself is inside the viewport`, last.left >= -1 && last.right <= vw + 1,
    `bubble ${last.left}..${last.right} vs 0..${vw}`);
  check(`[${width}x${height}] the card is on screen top to bottom`, card.top >= -1 && card.bottom <= vh + 1,
    `card ${card.top}..${card.bottom} vs 0..${vh}`);
  // The card fits the visible room at every size now, not only on a phone: at 1280x800 the
  // canvas ends at y=653 and the 480px card ended at 707 (#623).
  check(`[${width}x${height}] the card fits the visible canvas height`, card.bottom <= canvas.bottom + 1, `${card.bottom} > ${canvas.bottom}`);
  if (width === 1280 && height === 900) {
    // 480, or the canvas less its 8px margins: with the Talk box open on two lines the room is 477 (#873).
    const full = Math.min(480, canvas.height - 16);
    check("[1280x900] desktop keeps the full-size card", card.width === 360 && Math.abs(card.height - full) <= 1, `${card.width}x${card.height}, room for ${full}`);
  }
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/board-phone-reply-${width}x${height}.png` });

  // #632-a (buzzygrok, signed-in QA of b4850cb6): with the desk gate gone, a card panned
  // out of sight came back to the room's left padding — under the vertical tool rail when
  // it was lost to the left — or under the zoom bar when it was lost to the right, and the
  // "out of sight" pill stayed up after it was back.
  // Both directions are the same defect, so both are measured. A reply is reproduced the
  // way voice-stage makes one: the transcript gains a bubble and the page's own
  // conversation() runs, which is the call sync() makes on every transcript change.
  if (width === 1280) {
    for (const dir of [-1, 1]) {
      const at = await page.evaluate(() => {
        const c = document.querySelector("#obBoard .wb-canvas") || document.querySelector(".wb-canvas");
        const r = c.getBoundingClientRect();
        return { x: Math.round(r.left + r.width * 0.5), y: Math.round(r.top + r.height * 0.4) };
      });
      await page.mouse.move(at.x, at.y);
      await page.mouse.down({ button: "middle" });
      for (let i = 1; i <= 12; i++) await page.mouse.move(at.x + Math.round((dir * 1600 * i) / 12), at.y + Math.round((120 * i) / 12));
      await page.mouse.up({ button: "middle" });
      await page.waitForTimeout(2000);   // past the 1.5s "their fingers, their view" guard
      const away = await page.evaluate(() => {
        const thread = document.getElementById("talkWsThread");
        const card = (thread.closest(".wb-card") || thread).getBoundingClientRect();
        const pill = document.querySelector(".wb-lost");
        return { card: { left: Math.round(card.left), right: Math.round(card.right) }, vw: innerWidth, pill: !!pill && !pill.hidden };
      });
      check(`[${width}x${height} lost ${dir < 0 ? "left" : "right"}] the pan actually lost the card`,
        away.card.right < 0 || away.card.left > away.vw, `card ${JSON.stringify(away.card)} vs 0..${away.vw}`);
      check(`[${width}x${height} lost ${dir < 0 ? "left" : "right"}] the out-of-sight pill is up while the card is lost`,
        away.pill, "pill hidden");
      await page.evaluate(() => {
        const thread = document.getElementById("talkWsThread");
        const d = document.createElement("div");
        d.className = "bubble";
        d.textContent = "A reply landed while the board was panned away from the card.";
        thread.appendChild(d);
        const b = window.BeeZillaWhiteboard.current();
        if (b && b.conversation) b.conversation();   // what voice-stage's sync() does
      });
      await page.waitForTimeout(500);
      const back = await page.evaluate(() => {
        const canvas = document.querySelector("#obBoard .wb-canvas") || document.querySelector(".wb-canvas");
        const thread = document.getElementById("talkWsThread");
        const cardEl = thread.closest(".wb-card") || thread;
        const tools = (canvas.parentElement || canvas).querySelector(".wb-toolbar");
        const zoom = document.querySelector(".wb-zoom");
        const pill = document.querySelector(".wb-lost");
        const b = (x) => {
          if (!x) return null;
          const r = x.getBoundingClientRect();
          return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) };
        };
        return { card: b(cardEl), tools: b(tools), zoom: b(zoom), pill: pill ? !pill.hidden : false, vw: innerWidth, vh: innerHeight };
      });
      const ov = (a, b) => !!(a && b && a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom);
      const tag = `[${width}x${height} lost ${dir < 0 ? "left" : "right"}]`;
      check(`${tag} after a reply the card is clear of the rail`, !ov(back.card, back.tools),
        `card ${JSON.stringify(back.card)} rail ${JSON.stringify(back.tools)}`);
      check(`${tag} after a reply the card is clear of the zoom bar`, !ov(back.card, back.zoom),
        `card ${JSON.stringify(back.card)} zoom ${JSON.stringify(back.zoom)}`);
      check(`${tag} after a reply the card is back on screen`,
        back.card.left >= -1 && back.card.right <= back.vw + 1 && back.card.top >= -1 && back.card.bottom <= back.vh + 1,
        `card ${JSON.stringify(back.card)} vs ${back.vw}x${back.vh}`);
      check(`${tag} the out-of-sight pill clears once the card is back`, !back.pill, "pill still up");
      if (SHOTS) await page.screenshot({ path: `${SHOTS}/board-632a-${width}x${height}-${dir < 0 ? "left" : "right"}.png` });
    }
  }

  await page.close();
}

await ctx.close();
await browser.close();
console.log(failures ? `FAIL — ${failures} check(s)` : "PASS — the conversation card lands where it can be read");
process.exit(failures ? 1 : 0);
