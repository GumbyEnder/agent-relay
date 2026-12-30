// Every button on every page is BeeZilla's one button (owner, 23 December 2026: "We've got to have like one way of
// having a button. We have like 19 different types of buttons on the screen. And that one way has got to be the only
// way"). A real browser, no server of BeeZilla's and no sign-in: the pages are read straight from public/, with what
// pages.nitro.ts puts in their <head>, and everything they ask the server for is "not found".
//
// For each button a person can see, on a wide screen, on a phone and on a small phone, it looks at what the browser really drew:
//   - its height is the one height (32px, 44px on a phone) or, for words that need two lines, more,
//   - its shape is the long hexagon, or the small regular one when it has no words,
//   - it is the main button (filled flat, no line) or the lesser one (dark, one even line). A meaning keeps its
//     own colour: throwing something away, and the privacy modes. Only the Talk button has a shine,
//   - it has an icon, and its words fit in it,
//   - in a hexagon without words, what is drawn stands in the middle: each is photographed and measured (owner,
//     24 December 2026: "Really feels like every time we do a code pass on something like this, we should do a
//     visual pass as well. Because this is like a common issue."),
//   - it is all there: nothing around it cuts it off, but for a row you swipe (.bz-swipe, buttons.css).
// What is no button (a menu's words, a row of a list, a colour to pick) is named in buttons.css, "Not buttons"; a
// button that is neither drawn there nor named there fails. A colour to pick is a small regular hexagon, 24px or more. The parts a page keeps hidden until they are needed are
// looked at too, all shown at once.
//   usage: node scripts/probe-one-button.mjs [page,page…]
import { chromium } from "playwright";
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { PNG } from "pngjs";
import { asServed } from "./lib/page-head.mjs";

const pub = path.join(path.resolve(import.meta.dirname, ".."), "public");
const PAGES = (process.argv[2] || "talk,library,memory,experts,recipes,planner,sketch,orchestrate,studio,capabilities,download,wallet,upload,video-book,options,profile,cloud,infographic,graph,project,remember,login,landing").split(",");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".json": "application/json", ".png": "image/png", ".svg": "image/svg+xml", ".woff2": "font/woff2" };

let failed = 0, passed = 0;
const check = (name, ok, detail) => {
  if (ok) passed++;
  else { failed++; console.log("FAIL ", name, detail ? "— " + detail : ""); }
};

const server = http.createServer((req, res) => {
  const p = path.normalize(path.join(pub, decodeURIComponent(new URL(req.url, "http://x").pathname)));
  fs.readFile(p.startsWith(pub) ? p : "", (err, buf) => {
    if (err) { res.writeHead(404, { "content-type": "application/json" }); return res.end('{"ok":false,"error":"Not found"}'); }
    res.writeHead(200, { "content-type": TYPES[path.extname(p)] || "application/octet-stream" });
    res.end(p.endsWith(".html") ? asServed(buf.toString("utf8")) : buf);
  });
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/buzzy/`;

function looks(listed) {
  const seen = (el) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && el.checkVisibility({ opacityProperty: true, visibilityProperty: true }); };
  const tip = (el) => getComputedStyle(el).getPropertyValue("--btn-fill").trim();   // only buttons.css gives this
  // How much of it is lost at the side of the box it is in, and which box that is. Only .bz-swipe is there to be swiped.
  const cut = (el, r) => {
    for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) {
      const c = getComputedStyle(a), q = a.getBoundingClientRect(), clips = c.overflowX !== "visible";
      if (a.classList.contains("bz-swipe") && c.overflowX === "auto") return "";
      const over = Math.round(Math.max(r.right - (clips ? q.left + a.clientLeft + a.clientWidth : q.right), q.left - r.left));
      if (q.width > 40 && over > 1 && (clips || /fixed|absolute/.test(c.position) || parseFloat(c.borderRightWidth) > 0)) return `${over}px outside ${a.id || a.className || a.localName}`;
      if (clips) return "";
    }
    return "";
  };
  const out = [], odd = [];
  for (const el of document.querySelectorAll('button, [role="button"], input[type="submit"], input[type="button"], a')) {
    if (!seen(el) || el.closest('[aria-hidden="true"]')) continue;
    const s = getComputedStyle(el), r = el.getBoundingClientRect(), line = getComputedStyle(el, "::after"), mark = getComputedStyle(el, "::before");
    const name = (el.innerText || el.getAttribute("aria-label") || el.title || el.id || el.className).trim().replace(/\s+/g, " ").slice(0, 40);
    if (el.hasAttribute("data-seen")) continue;
    el.setAttribute("data-seen", "");
    el.setAttribute("data-mid", String((window.__mid = (window.__mid || 0) + 1)));
    if (!tip(el)) { if (el.localName === "button" && !el.matches(listed)) odd.push(`${name} (${el.className || el.id})`); continue; }
    const words = document.createRange(); words.selectNodeContents(el);
    const w = words.getBoundingClientRect();
    out.push({
      mid: el.getAttribute("data-mid"), name, open: el.getAttribute("aria-expanded") === "true", only: el.hasAttribute("data-bz-only"), height: r.height, width: r.width, lines: Math.round(w.height / (parseFloat(s.fontSize) * 1.2)) || 0,
      // Filled flat in the colour of its meaning is the main one; dark with a line is the lesser one.
      size: s.fontSize, weight: s.fontWeight, ink: s.color, shine: s.backgroundImage !== "none" ? s.backgroundImage.slice(0, 60) : "",
      fill: line.backgroundColor === "rgba(0, 0, 0, 0)" || s.getPropertyValue("--btn-edge").trim() === "transparent" ? "main" : s.backgroundColor, edge: line.backgroundColor,
      shape: (s.clipPath.match(/,/g) || []).length === 5 ? (/^polygon\(50% 0/.test(s.clipPath) ? "small" : "long") : s.clipPath.slice(0, 30),
      icon: el.getAttribute("data-bz-ico") || "", drawn: el.getAttribute("data-bz-ico") === "own" || (mark.maskImage || "none") !== "none",
      spill: el.scrollWidth - el.clientWidth, cut: cut(el, r), high: Math.max(...[getComputedStyle(document.documentElement).getPropertyValue("--btn-h")].map((v) => parseFloat(v) * parseFloat(getComputedStyle(document.documentElement).fontSize))),
    });
  }
  const pots = [...document.querySelectorAll(".wb-sk-ink, .wb-menu-colours button, #palette button, .bzag-sw")].filter(seen).map((el) => {
    const r = el.getBoundingClientRect(), hexagon = /^polygon\(50% 0/.test(getComputedStyle(el).clipPath);
    // Chosen, it has a white line and a dark one inside it: white alone doesn't show on white.
    const chosen = !el.matches('.on, .wb-on, [aria-pressed="true"]') || (getComputedStyle(el, "::after").backgroundColor === "rgb(255, 255, 255)" && getComputedStyle(el, "::before").backgroundColor === "rgb(18, 18, 18)");
    return { name: el.getAttribute("aria-label") || el.title || el.className, bad: [hexagon ? "" : "not a hexagon", chosen ? "" : "you can't see that it is chosen", r.width < 24 || Math.abs(r.width - r.height) > 1 ? `${r.width}×${r.height}px` : "", cut(el, r)].filter(Boolean).join(", ") };
  });
  return { out, odd, pots, wide: document.documentElement.scrollWidth - innerWidth };
}

// Where the middle of what is drawn in a small hexagon lies, seen from the hexagon's own middle, in pixels. Null
// when something lies over it (a window opened over the page), so there is nothing to see.
async function middleOf(page, mid) {
  const at = page.locator(`[data-mid="${mid}"]`);
  let shot;
  try {
    await at.scrollIntoViewIfNeeded({ timeout: 1000 });
    const clear = await at.evaluate((el) => { const r = el.getBoundingClientRect(); return [[0.5, 0.5], [0.5, 0.15], [0.5, 0.85], [0.15, 0.5], [0.85, 0.5]].every(([x, y]) => { const top = document.elementFromPoint(r.left + r.width * x, r.top + r.height * y); return !!top && el.contains(top); }); });
    if (!clear) return null;
    shot = await at.screenshot({ timeout: 2000, animations: "disabled" });
  } catch { return null; }
  const { width: w, height: h, data } = PNG.sync.read(shot);
  const px = (x, y) => data.subarray((y * w + x) * 4, (y * w + x) * 4 + 3);
  const fill = px(Math.round(w / 2), Math.round(h * 0.14)), reach = Math.min(w, h) / 2 * 0.66;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2) > reach) continue;   // the hexagon's own line is further out
    const c = px(x, y);
    if (Math.abs(c[0] - fill[0]) + Math.abs(c[1] - fill[1]) + Math.abs(c[2] - fill[2]) <= 90) continue;
    x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  return x1 < 0 ? null : { x: ((x0 + x1 + 1) / 2 - w / 2) / 2, y: ((y0 + y1 + 1) / 2 - h / 2) / 2 };
}

const listed = /\):not\(:where\(([\s\S]*?)\)\) \{/.exec(fs.readFileSync(path.join(pub, "buzzy/buttons.css"), "utf8"))[1].replace(/\/\*[\s\S]*?\*\//g, "").trim();
const browser = await chromium.launch();
const styles = new Map();
let colours = 0, middles = 0;
async function visit(size, viewport, name) {
  const page = await browser.newPage({ viewport, reducedMotion: "reduce", deviceScaleFactor: 2 });   // half pixels are told apart
  try {
    await page.goto(`${base}${name}.html`, { waitUntil: "domcontentloaded", timeout: 90000 });
    await page.waitForFunction(() => window.BeeZillaButtons && document.querySelector("[data-bz-ico]"), null, { timeout: 60000 });
    await page.waitForTimeout(500);
    for (const part of ["", ", shown"]) {
      if (part) {
        await page.evaluate(() => {
          document.querySelectorAll("[hidden]").forEach((e) => { e.hidden = false; });
          document.querySelectorAll(".hidden").forEach((e) => e.classList.remove("hidden"));
          document.querySelectorAll("dialog:not([open]), details:not([open])").forEach((e) => e.setAttribute("open", ""));
        });
        await page.waitForTimeout(300);
      }
      const { out, odd, pots, wide } = await page.evaluate(looks, listed);
      if (!part) check(`${name} on ${size}: has buttons`, out.length > 0);
      if (!part) check(`${name} on ${size}: the page is no wider than the screen`, wide <= 1, `${wide}px wider`);
      for (const c of pots) { colours++; check(`${name} on ${size}${part}: "${c.name}" is a hexagon to pick a colour with`, !c.bad, c.bad); }
      for (const b of odd) check(`${name} on ${size}: "${b}" is the one button, or named under "Not buttons"`, false);
      for (const b of out) {
        const at = `${name} on ${size}${part}: "${b.name}"`;
        const own = /^(settings|back to top)/i.test(b.name) || b.only;
        check(`${at} has the one height`, Math.abs(b.height - b.high) <= 1 || (own && Math.abs(b.height - 44) <= 1) || (b.lines > 1 && b.height > b.high) || b.only, `${b.height}px, not ${b.high}px`);
        check(`${at} has the one shape`, b.shape === (b.only ? "small" : "long"), b.shape);
        if (b.only) check(`${at} is a regular hexagon, not squeezed`, Math.abs(b.width - b.height) <= 1, `${b.width}×${b.height}px`);
        // 2px either way: a play triangle is set a touch to the right on purpose, so that it looks centred.
        if (b.only) {
          const off = await middleOf(page, b.mid);
          if (off) { middles++; check(`${at}: what is drawn in it stands in its middle`, Math.abs(off.x) <= 2 && Math.abs(off.y) <= 2, `${off.x}px across, ${off.y}px down`); }
        }
        check(`${at} has the one weight of letters`, b.only || b.weight === "700", b.weight);
        check(`${at} is flat: only the Talk button has a shine`, !b.shine, b.shine);
        check(`${at} has an icon`, b.icon !== "" && b.drawn, b.icon || "none");
        check(`${at}: its words fit`, b.spill <= 1, `${b.spill}px too wide`);
        check(`${at} is all there`, !b.cut, b.cut);
        if (b.open && b.fill !== "main") continue;   // lit up, as under the pointer, while what it opens is open
        const look = b.fill === "main" ? "main" : `lesser ${b.fill}`;
        styles.set(look, (styles.get(look) || 0) + 1);
      }
    }
  } catch (e) { check(`${name} on ${size} opens`, false, String(e).slice(0, 160)); }
  await page.close();
}
const jobs = PAGES.flatMap((name) => [["a wide screen", { width: 1280, height: 860 }, name], ["a phone", { width: 390, height: 844 }, name], ["a small phone", { width: 320, height: 640 }, name]]);
await Promise.all([0, 1, 2].map(async () => { for (let j; (j = jobs.shift());) await visit(...j); }));
await browser.close();
server.close();
if (PAGES.includes("sketch")) check("there were colours to pick", colours > 60, String(colours));
if (PAGES.includes("talk")) check("there were hexagons to look into", middles > 20, String(middles));
const fills = [...styles.keys()].filter((k) => k !== "main");
check("a button is filled flat as the main one or with the one dark, nothing else", fills.length === 1, [...styles].map((x) => x.join(" × ")).join(", "));
console.log(failed ? `\n${failed} of ${failed + passed} checks failed` : `\none button on ${PAGES.length} pages, wide, phone and small phone: ${passed} checks passed (${[...styles].map((x) => x.join(": ")).join(", ")})`);
process.exit(failed ? 1 : 0);
