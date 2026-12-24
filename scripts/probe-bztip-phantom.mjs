// Probe: what fires #bzTip on a phone-width load with zero interaction?
// QA msg 18811: tip auto-pops over nav on load at 360/390/430. Suspect:
// phantom pointerover (content shifting under a stationary cursor).
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";
import { chromium } from "playwright";

const ROOT = join(process.cwd(), "public");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".woff2": "font/woff2" };
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", "http://x");
    const file = join(ROOT, url.pathname === "/" ? "index.html" : url.pathname);
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream" });
    res.end(body);
  } catch { res.writeHead(404); res.end("nf"); }
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

const PROBE = `
window.__ev = [];
for (const t of ["pointerover","pointermove","pointerdown","pointerenter","mouseover","focusin","touchstart"]) {
  document.addEventListener(t, function (e) {
    window.__ev.push({ t: t, pt: e.pointerType || null, mx: e.movementX, my: e.movementY,
      tgt: (e.target && (e.target.id || e.target.className || e.target.nodeName)) || "?",
      ts: Math.round(performance.now()) });
  }, true);
}
`;

async function run(label, opts) {
  const browser = await chromium.launch({ headless: true });
  const ctx = await browser.newContext(opts);
  const page = await ctx.newPage();
  await page.addInitScript(PROBE);
  await page.goto(base + "/buzzy/video-book.html", { waitUntil: "load" });
  await page.waitForTimeout(2500);
  const state = await page.evaluate(() => {
    const tip = document.querySelector("#bzTip");
    return {
      hidden: tip ? tip.getAttribute("hidden") : "no-tip",
      text: tip ? (tip.textContent || "").slice(0, 40) : "",
      evCount: (window.__ev || []).length,
      ev: (window.__ev || []).slice(0, 25),
      narrow: matchMedia("(max-width: 700px)").matches,
      hover: matchMedia("(hover: hover)").matches,
      hoverFine: matchMedia("(hover: hover) and (pointer: fine)").matches,
      pointerFine: matchMedia("(pointer: fine)").matches,
    };
  });
  console.log("=== " + label + " ===");
  console.log(JSON.stringify(state, null, 1));
  await browser.close();
}

await run("phone-390-plain", { viewport: { width: 390, height: 844 } });
await run("phone-390-mobile", { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
await run("phone-390-mobile-nomobile-flag", { viewport: { width: 390, height: 844 }, hasTouch: true });
await run("desktop-1280", { viewport: { width: 1280, height: 800 } });

server.close();