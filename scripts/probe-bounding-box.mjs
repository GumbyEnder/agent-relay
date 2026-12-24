// The bounding box on the real Idea Board, in a real browser (owner, 2026-12-23,
// docs/decisions/the-bounding-box.md): "you start with chat in focus, but you see enough of the
// yellow line to know that you should be going top left to see how it works."
//
// Serves the real Talk page and its scripts from this checkout with a stubbed account (the way
// test-recipes-float-clearance.mjs does), so no build, server or sign-in is needed. At 1440, 1280,
// 390 and 320 wide it opens the board, answers one command, and measures what is on screen.
//
// RED on the board before the bounding box, this probe unchanged:
//   git show a27073a:public/buzzy/whiteboard.js > /tmp/wb-before.js
//   BB_WB=/tmp/wb-before.js node scripts/probe-bounding-box.mjs
// GREEN: node scripts/probe-bounding-box.mjs
//   SHOTS=<folder>   keep a screenshot of the opening view, and of "How it works", at each size
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const file = (name) => readFileSync(new URL("../public/buzzy/" + name, import.meta.url));
const board = process.env.BB_WB ? readFileSync(process.env.BB_WB) : file("whiteboard.js");
const SHOTS = process.env.SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const origin = "http://127.0.0.1";
const TYPES = { css: "text/css", js: "text/javascript", mjs: "text/javascript", svg: "image/svg+xml", png: "image/png", webp: "image/webp", jpg: "image/jpeg", woff2: "font/woff2" };

// nav.js goes before the last </body>, as pages.nitro.ts puts it (talk.html has one in a string too).
const talk = file("talk.html").toString("utf8");
const at = talk.lastIndexOf("</body>");
const servedTalk = talk.slice(0, at) + '<script src="/buzzy/nav.js" defer></script>\n' + talk.slice(at);

let failures = 0;
function check(name, cond, detail) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  (" + (typeof detail === "string" ? detail : JSON.stringify(detail)) + ")"}`);
  if (!cond) failures++;
}

async function open(browser, width, height) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(15000);
  page.bzErrors = [];
  page.on("pageerror", (e) => page.bzErrors.push(String((e && e.message) || e)));
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (!url.startsWith(origin + "/")) return route.abort();
    const path = url.slice(origin.length).split("?")[0];
    if (path === "/api/auth/get-session") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ user: { id: "bb-user", email: "bb@buzzy.test", name: "BB" } }) });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404, contentType: "application/json", body: '{"error":"no backend in this test"}' });
    if (path === "/buzzy/talk") return route.fulfill({ contentType: "text/html; charset=utf-8", body: servedTalk });
    if (path === "/buzzy/whiteboard.js") return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: board });
    const m = /^\/buzzy\/([\w./-]+\.(\w+))$/.exec(path);
    if (m && !m[1].includes("..") && TYPES[m[2]]) {
      try { return route.fulfill({ contentType: TYPES[m[2]], body: file(m[1]) }); } catch { /* not there */ }
    }
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(origin + "/buzzy/talk", { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.bzOpenBoard === "function" && !!window.BeeZillaWhiteboard && !!window.BeeZillaTrace);
  return page;
}

// One command, the way a turn arrives: the person's words, the steps BeeZilla took, its reply.
const command = (page, turn, words, reply) => page.evaluate(([t, q, a]) => {
  const thread = document.getElementById("talkWsThread");
  const say = (cls, text) => { const d = document.createElement("div"); d.className = "bubble" + cls; d.textContent = text; thread.appendChild(d); };
  say(" me", q);
  window.bzOpenBoard(true);
  const ev = (o) => window.__bzTrace(Object.assign({ turn: t, state: "done", at: 0 }, o));
  ev({ id: "s1", kind: "chat", label: "Chat", detail: q });
  ev({ id: "s2", kind: "step", label: "Load memory", detail: "3 things remembered", after: "s1", at: 120, ms: 90 });
  ev({ id: "s3", kind: "step", label: "Look it up on the web", detail: "weather, Regina", after: "s2", at: 260, ms: 800 });
  ev({ id: "s4", kind: "step", label: "Write the reply", after: "s3", at: 1100, ms: 900 });
  ev({ id: "m1", kind: "model", label: "grok-4.7", model: "x-ai/grok-4.7", provider: "OpenRouter", where: "cloud", into: "s4", at: 1110, ms: 850 });
  ev({ id: "s5", kind: "output", label: "Sent to chat", after: "s4", at: 2000 });
  say("", a);
  window.BeeZillaWhiteboard.current().conversation();
}, [turn, words, reply]);

const look = (page) => page.evaluate(() => {
  const box = (sel) => {
    const n = typeof sel === "string" ? document.querySelector(sel) : sel;
    if (!n || n.hidden) return null;
    const r = n.getBoundingClientRect();
    return { l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom) };
  };
  const canvas = box(".wb-canvas");
  const bar = box(".wb-toolbar");
  const rail = bar && bar.r - bar.l < bar.b - bar.t;
  const chatEl = document.querySelector(".wb-world > .wb-k-chat"), howEl = document.querySelector(".wb-world > .wb-k-trace");
  const chat = box(chatEl), how = box(howEl);
  // The part of the yellow line that can be seen: right of the tools, inside the board and the window.
  const line = [...document.querySelectorAll(".wb-link")].find((p) => {
    const e = p.getPointAtLength(p.getTotalLength()), m = p.getScreenCTM();
    return chat && Math.abs(e.x * m.a + m.e - chat.l) < 30;
  });
  const edge = rail ? bar.r : canvas.l;
  const seen = [];
  if (line) {
    const m = line.getScreenCTM(), len = line.getTotalLength();
    for (let i = 0; i <= 400; i++) {
      const p = line.getPointAtLength(len * i / 400), x = p.x * m.a + m.e, y = p.y * m.d + m.f;
      if (x >= edge && x <= Math.min(canvas.r, innerWidth) && y >= Math.max(canvas.t, bar && !rail ? bar.b : 0) && y <= Math.min(canvas.b, innerHeight)) seen.push([x, y]);
    }
  }
  const tag = document.querySelector(".wb-how-tag");
  const spot = (n) => n && { x: parseFloat(n.style.left), y: parseFloat(n.style.top) };
  return {
    vw: innerWidth, vh: innerHeight, canvas, edge, chat, how, plug: box(".wb-plug"),
    line: seen.length ? { from: seen[0].map(Math.round), to: seen[seen.length - 1].map(Math.round), wide: Math.round(seen[seen.length - 1][0] - seen[0][0]), colour: getComputedStyle(line).stroke } : null,
    accent: (() => { const d = document.createElement("i"); d.style.color = "var(--ob-yellow)"; document.querySelector(".wb-canvas").appendChild(d); const c = getComputedStyle(d).color; d.remove(); return c; })(),
    tag: tag && !tag.hidden ? { ...box(tag), says: tag.textContent, label: tag.getAttribute("aria-label"), radius: getComputedStyle(tag).borderTopLeftRadius } : null,
    chatAt: spot(chatEl), howAt: spot(howEl),
    pan: document.documentElement.scrollWidth - innerWidth,
  };
});
const off = (b, m) => !b || b.r <= m.canvas.l || b.l >= m.canvas.r || b.b <= m.canvas.t || b.t >= m.canvas.b;
const meets = (a, b) => !!(a && b && a.l < b.r && b.l < a.r && a.t < b.b && b.t < a.b);
const settle = (page) => page.waitForTimeout(700);
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, args: ["--no-sandbox"] });
try {
  // 320x628: a little lower than the smallest phone, as 320x640 is with a wider font.
  for (const [w, h] of [[1440, 900], [1280, 800], [390, 844], [320, 640], [320, 628]]) {
    const page = await open(browser, w, h);
    await command(page, "t1", "What's the weather like?", "Sunny in Regina, 4°C this afternoon. A light jacket is enough.");
    await settle(page);
    await shot(page, `${w}-opening`);
    const m = await look(page);
    console.log(`      [${w}x${h}] ${JSON.stringify(m)}`);
    const on = `[${w}]`;
    check(`${on} the Chat card is in focus: wholly on screen beside the tools`, m.chat && m.chat.l >= m.edge && m.chat.r <= m.vw && m.chat.t >= m.canvas.t && m.chat.b <= Math.min(m.canvas.b, m.vh) + 1, m.chat);
    check(`${on} "How it works" is there and outside the bounding box, to the left`, !!m.how && off(m.how, m) && m.how.r <= m.canvas.l, m.how);
    check(`${on} its top is above the bounding box's top: go top left`, !!m.how && m.how.t < m.canvas.t, m.how);
    check(`${on} the yellow line comes in from the left and is seen up to the chat`, m.line && m.line.wide >= 12 && m.chat && m.line.to[0] <= m.chat.l && m.line.to[0] >= m.chat.l - 16, m.line);
    check(`${on} the line is the board's yellow`, m.line && m.line.colour === m.accent, m.line);
    check(`${on} it plugs into the chat's left side`, m.plug && m.chat && Math.abs(m.plug.r - m.chat.l) <= 2 && m.plug.t > m.chat.t && m.plug.b < m.chat.b, m.plug);
    check(`${on} a button on the line says How it works, clear of the chat and the plug`, m.tag && m.tag.says === "How it works" && m.tag.l >= m.canvas.l && m.tag.r <= m.vw && !meets(m.tag, m.chat) && !meets(m.tag, m.plug), m.tag);
    check(`${on} the button is square-edged and at least 24px each way`, m.tag && m.tag.radius === "0px" && m.tag.r - m.tag.l >= 24 && m.tag.b - m.tag.t >= 24, m.tag);
    check(`${on} the page itself does not scroll sideways`, m.pan <= 0, m.pan);
    if (!m.tag) { await page.close(); continue; }

    // There, by keyboard. What happens meanwhile leaves the reader alone.
    await page.focus(".wb-how-tag");
    await page.keyboard.press("Enter");
    await settle(page);
    await shot(page, `${w}-how-it-works`);
    const there = await look(page);
    check(`${on} Enter on it goes to How it works`, !off(there.how, there) && there.how.l >= there.canvas.l && there.how.r <= there.canvas.r + 1, there.how);
    check(`${on} the same button now says Back to chat`, there.tag && there.tag.says === "Back to chat" && there.tag.r <= there.vw && there.tag.l >= there.canvas.l, there.tag);
    await command(page, "t2", "And tomorrow?", "Cloudy, 1°C.");
    await settle(page);
    const later = await look(page);
    check(`${on} a reply while reading it moves neither the view nor the Chat card`, JSON.stringify([later.how.l, later.how.t, later.chatAt]) === JSON.stringify([there.how.l, there.how.t, there.chatAt]), { there, later });

    // And back.
    await page.click(".wb-how-tag");
    await settle(page);
    const back = await look(page);
    check(`${on} Back to chat returns to the bounding box`, back.chat && Math.abs(back.chat.l - m.chat.l) <= 1 && Math.abs(back.chat.t - m.chat.t) <= 1 && off(back.how, back), back.chat);

    // Folded away while reading "How it works": the board opens on the bounding box again.
    await page.click(".wb-how-tag");
    await settle(page);
    await page.evaluate(() => { window.bzFoldBoard(); });
    await page.waitForTimeout(400);
    await page.evaluate(() => { window.bzOpenBoard(true); });
    await settle(page);
    const again = await look(page);
    check(`${on} opened again, it starts with the chat in focus`, again.chat && again.chat.l >= again.edge && again.chat.r <= again.vw && off(again.how, again), again);

    if (w === 1440) {
      const reopen = async (change) => {
        await page.evaluate(() => window.bzFoldBoard());
        await page.waitForTimeout(400);
        await page.evaluate((c) => {
          const key = Object.keys(localStorage).find((k) => /^bz\.board\./.test(k) && !/~/.test(k) && (localStorage.getItem(k) || "").includes("howitworks"));
          const s = JSON.parse(localStorage.getItem(key));
          const how = s.cards.find((x) => x.id === "howitworks"), chat = s.cards.find((x) => x.id === "chat");
          how.x = chat.x + c.dx; how.y = chat.y + c.dy;
          if (c.old) { delete how.autoX; delete how.autoY; }
          localStorage.setItem(key, JSON.stringify(s));
        }, change);
        await page.evaluate(() => window.bzOpenBoard(true));
        await settle(page);
        return look(page);
      };
      const moved = await reopen({ dx: 500, dy: 40 });
      check("a box the person moved stays where they put it", moved.howAt.x === moved.chatAt.x + 500 && moved.howAt.y === moved.chatAt.y + 40, moved);
      const old = await reopen({ dx: 530, dy: 0, old: true });
      check("a box from before, right of the chat, goes outside the bounding box", off(old.how, old) && old.how.r <= old.canvas.l, old.how);
    }
    check(`${on} no page errors`, page.bzErrors.length === 0, page.bzErrors);
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(failures ? `\nbounding box probe: ${failures} FAILED` : "\nbounding box probe: all passed");
process.exit(failures ? 1 : 0);
