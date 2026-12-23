// node scripts/test-desktop-composer-layout.mjs
// Desktop Talk, with local assets and synthetic read-only API responses.
// Chromium never leaves the intercepted loopback origin. No audio, model or account access.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const read = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const origin = "http://127.0.0.1";
const nav = read("src/lib/buzzy/pages.nitro.ts").match(/const NAV_ROW = \[([\s\S]+?)\]\.join/);
const links = [...nav[1].matchAll(/'(<a [^']+<\/a>)'/g)].map(m => m[1]);
assert.ok(links.length && links.some(l => l.includes('data-nav="talk"')));
const body = read("public/buzzy/talk.html")
  .replace(/(<nav id="bzNav"[^>]*>)[\s\S]*?(<\/nav>)/, "$1" + links.join("\n      ") + "$2");
const tail = body.lastIndexOf("</body>");
const html = body.slice(0, tail) + '<script src="/buzzy/nav.js" defer></script>' + body.slice(tail);
assert.ok(html.includes('/buzzy/nav.css'));

// Check pixels, not just computed style: a clipped or covered ring should fail.
// Decode the transient viewport image in memory, without saving or uploading it.
async function focusContrast(page) {
  const image = await page.screenshot({ animations: "disabled", scale: "css" });
  return page.evaluate(async data => {
    const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const luminance = (x, y) => {
      const rgb = ctx.getImageData(Math.floor(x), Math.floor(y), 1, 1).data.slice(0, 3);
      const [r, g, b] = Array.from(rgb, n => {
        const v = n / 255;
        return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
      });
      return .2126 * r + .7152 * g + .0722 * b;
    };
    const box = document.getElementById("chatInput").getBoundingClientRect();
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    // The 3px ring starts 2px from the field. Sample it and the clear gap
    // alongside it at the centre of each edge.
    const sides = [[box.left,y,-1,0],[box.right,y,1,0],[x,box.top,0,-1],[x,box.bottom,0,1]];
    return sides.map(([x,y,dx,dy]) => {
      const gap = luminance(x + dx, y + dy);
      const line = luminance(x + 3.5 * dx, y + 3.5 * dy);
      return +((Math.max(gap, line) + .05) / (Math.min(gap, line) + .05)).toFixed(2);
    });
  }, image.toString("base64"));
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true });
const failures = [], badRequests = [];
try {
  const page = await browser.newPage({
    reducedMotion: "reduce", serviceWorkers: "block", viewport: { width: 1200, height: 840 }
  });
  page.setDefaultTimeout(4000);
  page.on("pageerror", e => { failures.push(e.message); console.error("Page error", e.message); });
  await page.addInitScript(() => {
    window.beezilla = Object.freeze({});
    Object.defineProperty(navigator, "mediaDevices", { value: undefined });
    Object.defineProperty(window, "Notification", { value: { permission: "denied" } });
  });
  await page.route("**/*", route => {
    const req = route.request(), u = new URL(req.url()), path = u.pathname;
    if (u.origin !== origin || req.method() !== "GET") {
      badRequests.push([u.origin, req.method()]);
      return route.abort();
    }
    if (path === "/buzzy/talk") return route.fulfill({ contentType: "text/html", body: html });
    if (/^\/buzzy\/[\w-]+\.(css|js)$/.test(path)) return route.fulfill({
      contentType: path.endsWith(".js") ? "application/javascript" : "text/css", body: read("public" + path),
    });
    if (/^\/buzzy\/brand\/[\w-]+\.png$/.test(path)) return route.fulfill({
      contentType: "image/png", body: readFileSync(new URL("../public" + path, import.meta.url))
    });
    if (path === "/api/auth/get-session")
      return route.fulfill({ json: { user: { id: "fixture", name: "Owner" } } });
    if (path.startsWith("/api/")) return route.fulfill({
      json: { ok: true, companies: [], jobs: [], sessions: [], documents: [], items: [] }
    });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(origin + "/buzzy/talk");
  const box = page.locator("#chatInput");
  await page.locator("#bzChrome").waitFor();
  await page.locator("#companyTabs .bz-co-bar").waitFor({ state: "attached" });
  await page.waitForFunction(() => !document.getElementById("chatInput").disabled);
  assert.deepEqual(failures, []);
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
  for (const [width, height] of [[1200, 840], [960, 640], [1440, 900], [944, 580], [640, 427], [480, 320]]) {
    // First two are the default and minimum in desktop/main.mjs. The last
    // two are additional, zoom-equivalent CSS viewports (not native sizes).
    await page.setViewportSize({ width, height });
    for (const voice of [false, true]) {
      const toggle = page.locator("#voiceToggle");
      if ((await toggle.getAttribute("aria-pressed")) !== String(voice)) await toggle.click();
      assert.equal(await page.locator("#voiceStage").isVisible(), voice);
      await page.locator('#modeTabs [data-mode="work"]').click();
      await page.locator('#modeTabs [data-mode="chat"]').click();
      await page.locator('#modeTabs [data-mode="work"]').focus();
      await page.keyboard.press("Tab");
      assert.equal(await page.evaluate(() => document.activeElement.id), "chatInput");
      await page.keyboard.type("A message");
      await page.keyboard.press("Shift+Enter");
      await page.keyboard.type("More");
      assert.equal(await box.inputValue(), "A message\nMore");
      await settle();
      const contrast = await focusContrast(page);
      const metrics = await page.evaluate(() => {
        const el = s => document.querySelector(s), rect = s => el(s).getBoundingClientRect();
        const card = rect("#composerCard"), input = rect("#chatInput"), row = rect(".chat-input-row");
        const buttons = ["#micBtn", "#chatSend", "#paperToggle", "#makeMusic", "#make3d"];
        const blocked = buttons.filter(s => {
          const b = rect(s);
          return b.x < card.x || b.right > card.right || !b.width || !b.height ||
            (Math.min(b.right, input.right) > Math.max(input.x, b.x) && Math.min(b.bottom, input.bottom) > Math.max(input.y, b.y));
        });
        const css = getComputedStyle(el("#chatInput"));
        return {
          input: Math.round(input.width), row: Math.round(row.width), blocked,
          horizontal: document.documentElement.scrollWidth - innerWidth,
          above: ["#voiceToggle", "#newSessionBtn", "#sessionsToggle"].every(s => rect(s).bottom <= input.top),
          below: buttons.slice(2).every(s => rect(s).top >= input.bottom),
          outline: css.outlineStyle, thickness: parseFloat(css.outlineWidth),
          focusVis: el("#chatInput").matches(":focus-visible"), focused: document.activeElement === el("#chatInput"),
          hit: document.elementFromPoint(input.left + input.width / 2, input.top + input.height / 2) === el("#chatInput"),
        };
      });
      console.log("Measured", width, height, voice ? "voice" : "text", JSON.stringify({ ...metrics, contrast }));
      assert.ok(metrics.focused && metrics.focusVis && metrics.hit);
      assert.ok(metrics.outline === "solid" && metrics.thickness >= 2);
      assert.ok(contrast.every(ratio => ratio >= 3), "visible focus contrast on each edge");
      assert.ok(metrics.above && metrics.below && !metrics.blocked.length && !metrics.horizontal);
      assert.ok(metrics.input >= metrics.row * .6, "typing space preserved");
      for (const id of ["micBtn", "chatSend", "paperToggle", "makeMusic", "make3d"]) {
        await page.keyboard.press("Tab");
        assert.equal(await page.evaluate(() => document.activeElement.id), id);
      }
      assert.equal(await box.evaluate(el => getComputedStyle(el).outlineStyle), "none");
      await page.keyboard.press("Shift+Tab");
      assert.equal(await page.evaluate(() => document.activeElement.id), "makeMusic");
      const paper = page.locator("#paperToggle");
      await paper.click();
      assert.ok(await page.locator("#paperDrop").isVisible());
      await page.keyboard.press("Enter");
      assert.ok(await page.locator("#paperDrop").isHidden());
      assert.equal(await box.inputValue(), "A message\nMore");
      await box.fill("");
      await page.locator("#chatSend").click();
      await box.focus();
      await page.keyboard.press("Enter");
      assert.equal(await box.inputValue(), "");
    }
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(badRequests, []);
} finally {
  await browser.close();
}
