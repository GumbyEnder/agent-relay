// The owner's 2 Dec 2026 list, in a real browser against a built server:
//   - the Talk bar's Attach a paper opens the paper sheet (it is a paper, not a generic
//     file attach: that one stays the board's card); the board's tools show their key INSIDE each hexagon;
//   - Attach a file (U) opens a card at the top of the board beside the tools; More leaves it open;
//     a picture chosen there lands on the board in view, not under another card; Esc closes it;
//   - Memory: no "newest first" list; the order buttons only when things are listed; the picture
//     is filed in brain/assets/pictures; a thing opens in place and keeps the keyboard focus.
//
// usage: node scripts/probe-board-attach.mjs [origin]
//   BZ_PROBE_CDP=<DevTools URL of a windowless Chromium>  BZ_MAIL_LOG=<server cwd>/.data/outbound-mail.jsonl
//   (the server with AGENT_RELAY_DEV_MAIL=1; see docs/beezilla/LOCAL-TESTING.md)
import { createRequire } from "node:module";
import { existsSync, readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
if (!process.env.BZ_PROBE_CDP) throw new Error("Set BZ_PROBE_CDP to a windowless browser's DevTools address");

// A small yellow picture, made here: a valid PNG of 32x24 pixels.
function samplePng() {
  const w = 32, h = 24, raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) raw.set([250, 200, 40], y * (w * 3 + 1) + 1 + x * 3); }
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const v of b) c = crcTable[(c ^ v) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
  const file = join(mkdtempSync(join(tmpdir(), "bz-attach-")), "sample-photo.png");
  writeFileSync(file, png);
  return file;
}
const SAMPLE_PNG = samplePng();
let fails = 0;
const check = (name, ok, detail) => { console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : " " + JSON.stringify(detail)}`); if (!ok) fails++; };
async function devSignIn() {
  const email = `attach-${Date.now().toString(36)}@test.local`;
  await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ email, callbackURL: "/" }) });
  for (let i = 0; i < 60; i++) {
    if (existsSync(MAIL_LOG)) for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
      let mail; try { mail = JSON.parse(line); } catch { continue; }
      if (mail.to !== email) continue;
      const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
      const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
      const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
      if (cookie) return cookie;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("no magic link");
}
const cookie = await devSignIn();
const eq = cookie.indexOf("=");
const browser = await chromium.connectOverCDP(process.env.BZ_PROBE_CDP);
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addCookies([{ name: cookie.slice(0, eq), value: cookie.slice(eq + 1), domain: "127.0.0.1", path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort());
const errors = []; page.on("pageerror", (e) => errors.push(String(e)));
try {
  await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "load" });
  await page.waitForSelector("#chatInput:not([disabled])", { timeout: 60000 });
  const clipCount = await page.locator("#paperToggle").count();
  await page.evaluate(() => document.getElementById("paperToggle").click());
  const clipOpen = await page.evaluate(() => !document.getElementById("paperDrop").classList.contains("hidden"));
  await page.keyboard.press("Escape");
  const clipClosed = await page.evaluate(() => document.getElementById("paperDrop").classList.contains("hidden"));
  check("the Talk bar's Attach a paper exists and opens the paper sheet", clipCount === 1 && clipOpen && clipClosed, { clipCount, clipOpen, clipClosed });
  await page.evaluate(() => document.getElementById("boardToggle").click());
  await page.waitForSelector('.wb-tool[data-tool="upload"]', { timeout: 20000 });
  const keys = await page.evaluate(() => [...document.querySelectorAll(".wb-toolbar .wb-tool")].map((b) => {
    const k = b.querySelector(".wb-key"); if (!k) return null;
    const range = document.createRange(); range.selectNodeContents(k);
    const r = range.getBoundingClientRect(), br = b.getBoundingClientRect();
    // Inside the pointy-top hexagon the button is cut to: at the letter's bottom edge the hexagon is
    // (h - y) / (h / 4) of its full width wide (below 75% of the height), and the letter must fit in it.
    const yb = r.bottom - br.top, h = br.height, w = br.width;
    const half = yb <= 0.75 * h ? w / 2 : (w / 2) * Math.max(0, (h - yb) / (0.25 * h));
    const cx = br.left + w / 2;
    const fits = r.left >= cx - half && r.right <= cx + half && r.top >= br.top && r.bottom <= br.bottom;
    return { k: k.textContent, fits, letter: [Math.round(r.left - br.left), Math.round(r.top - br.top), Math.round(r.width), Math.round(r.height)], half: Math.round(half), visible: getComputedStyle(k).display !== "none" && parseFloat(getComputedStyle(k).opacity) > 0.5 };
  }).filter(Boolean));
  check("every tool's key shows inside its hexagon (the rail is seven group buttons: V H N A D F U)", keys.map((k) => k.k).join("") === "VHNADFU" && keys.every((k) => k.fits && k.visible), keys);
  await page.click('.wb-tool[data-tool="upload"]');
  await page.waitForSelector(".wb-attach:not([hidden])", { timeout: 5000 });
  const card = await page.evaluate(() => { const a = document.querySelector(".wb-attach"), b = document.querySelector(".wb-body").getBoundingClientRect(), r = a.getBoundingClientRect(); return { top: r.top - b.top, left: r.left, text: a.innerText }; });
  check("Attach a file opens a card at the top of the board, beside the tools", card.top < 40 && /Drop a file here, or anywhere on the board/.test(card.text) && /Choose a file/.test(card.text), card);
  await page.click('.wb-tool[data-group="agent"]');
  check("opening the Agent panel leaves the card open", await page.locator(".wb-attach:not([hidden])").count() === 1);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.click('.wb-tool[data-tool="upload"]');
  const input = await page.$(".wb-toolbar input[type=file]");
  await input.setInputFiles(SAMPLE_PNG);
  await page.waitForFunction(() => [...document.querySelectorAll(".wb-card")].some((c) => /sample-photo/.test(c.innerText || "")), null, { timeout: 15000 });
  await page.waitForTimeout(3000);
  const seen = await page.evaluate(() => {
    const c = [...document.querySelectorAll(".wb-card")].find((n) => /sample-photo/.test(n.innerText || ""));
    const canvas = document.querySelector(".wb-canvas") || document.querySelector(".wb-body");
    const r = c.getBoundingClientRect(), v = canvas.getBoundingClientRect();
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + Math.min(20, r.height / 2));
    return { inView: r.left >= v.left && r.right <= v.right && r.top >= v.top && r.bottom <= v.bottom, onTop: !!at && c.contains(at), failed: /didn.t work/i.test(c.innerText || ""), say: document.querySelector(".wb-attach-msg")?.textContent };
  });
  check("a picture chosen on the card lands on the board, in view and not under another card", seen.inView && seen.onTop && !seen.failed, seen);
  await page.keyboard.press("Escape");
  check("Esc closes the card", await page.locator(".wb-attach:not([hidden])").count() === 0);
  await page.goto(`${ORIGIN}/buzzy/memory`, { waitUntil: "load" });
  await page.waitForSelector(".bzb-ex", { timeout: 20000 });
  await page.evaluate(() => document.querySelector('.bzb-ex-name[data-path="knowledge"]')?.click());
  await page.waitForTimeout(1200);
  const mem = await page.evaluate(() => ({ sort: !!document.querySelector(".bzb-sortbar"), things: document.querySelectorAll(".bzb-ex-thing").length, newest: /newest first/i.test(document.querySelector(".bzb-main")?.innerText || "") }));
  check("Memory shows the order buttons only with things listed, and no newest-first list", (mem.things > 0) === mem.sort && !mem.newest, mem);
  await page.evaluate(() => document.querySelector('.bzb-crumbs [data-path="assets"], .bzb-ex-name[data-path="assets"]')?.click());
  await page.goto(`${ORIGIN}/buzzy/memory#brain%2Fassets%2Fpictures`, { waitUntil: "load" });
  await page.waitForSelector(".bzb-ex", { timeout: 20000 });
  await page.waitForTimeout(1500);
  const pic = await page.evaluate(() => ({ addr: document.querySelector(".bzb-addr code")?.textContent, things: [...document.querySelectorAll(".bzb-ex-thing .bzb-ex-label")].map((n) => n.textContent), sort: !!document.querySelector(".bzb-sortbar") }));
  check("the attached picture is filed in brain/assets/pictures, with the order buttons", pic.addr === "brain/assets/pictures" && pic.things.some((t) => /sample-photo/.test(t)) && pic.sort, pic);
  if (pic.things.length) {
    await page.locator(".bzb-ex-thing .bzb-ex-name").first().click();
    await page.waitForTimeout(500);
    const opened = await page.evaluate(() => ({ detail: !!document.querySelector(".bzb-ex-detail .bzb-item"), focus: document.activeElement?.classList.contains("bzb-ex-name") }));
    check("a thing opens in place and keeps the focus", opened.detail && opened.focus, opened);
  }
} catch (e) { check("probe ran", false, e.message); }
check("no page errors", errors.length === 0, errors.slice(0, 3));
await browser.close().catch(() => {});
console.log(fails ? `${fails} failed` : "board-attach: all passed");
process.exit(fails ? 1 : 0);
