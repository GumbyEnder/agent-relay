// node scripts/test-desktop-settings-visibility.mjs
// Standalone Settings, as opened by settingsWindowFor(). Local HTML only,
// no credentials, accounts, real device access, saves, installs or network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const html = readFileSync(new URL("../public/buzzy/settings.html", import.meta.url), "utf8");
const updateLineJs = readFileSync(new URL("../public/buzzy/update-line.js", import.meta.url), "utf8");
// The route settingsWindowFor() actually opens — the harness serves the local
// files at it, so the page sees the same paths the packaged app does.
const url = "http://127.0.0.1/buzzy/settings";
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true });

// Measure painted pixels to include parent opacity. Keep the image in memory.
async function contrast(page, selector, ring = false) {
  const item = page.locator(selector);
  await item.evaluate(el => el.scrollIntoView({ block: "center" }));
  const image = await page.screenshot({ scale: "css", animations: "disabled" });
  return item.evaluate(async (el, { bytes, ring }) => {
    const png = Uint8Array.from(atob(bytes), c => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([png], { type: "image/png" }));
    const ctx = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d", { willReadFrequently: true });
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const x = Math.round(rect.left + rect.width / 2);
    const y = Math.floor(rect.top - parseFloat(style.outlineOffset) - parseFloat(style.outlineWidth) / 2);
    const rgb = ring ? ctx.getImageData(x, y, 1, 1).data :
      ctx.getImageData(Math.ceil(rect.left), Math.ceil(rect.top), Math.floor(rect.width), Math.floor(rect.height)).data;
    const linear = n => (n /= 255) <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4;
    let darkest = 1;
    for (let i = 0; i < rgb.length; i += 4) {
      const lum = .2126 * linear(rgb[i]) + .7152 * linear(rgb[i + 1]) + .0722 * linear(rgb[i + 2]);
      darkest = Math.min(darkest, lum);
    }
    // Both controls and the explanation sit on the white section background.
    return +(1.05 / (darkest + .05)).toFixed(2);
  }, { bytes: image.toString("base64"), ring });
}

const problems = [], errors = [];
try {
  const page = await browser.newPage({ reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(4000);
  page.on("pageerror", e => errors.push(e.message));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "mediaDevices", { value: undefined });
    Object.defineProperty(navigator, "permissions", { value: undefined });
    window.beezilla = {
      settings: { get: async () => ({ ok: true, data: {} }) },
      app: { logs: async () => ({ ok: true, data: { file: "C:\\Users\\Owner\\AppData\\Roaming\\BeeZilla\\logs\\main.log" } }) },
      updates: { status: async () => ({ ok: true, data: {} }) },
    };
  });
  await page.route("**/*", route => {
    const req = route.request();
    if (req.url() === url && req.isNavigationRequest() && req.method() === "GET")
      return route.fulfill({ contentType: "text/html; charset=utf-8", body: html });
    // The page's one local asset: the update line module settings.html loads
    // before its inline script. Served from the repo, never from the network.
    if (req.url() === "http://127.0.0.1/buzzy/update-line.js" && req.method() === "GET")
      return route.fulfill({ contentType: "text/javascript; charset=utf-8", body: updateLineJs });
    errors.push("unexpected request: " + req.method() + " " + req.url());
    return route.abort();
  });
  const tab = async (selector, key = "Tab") => {
    await page.keyboard.press(key);
    assert.ok(await page.locator(selector).evaluate(el => el === document.activeElement && el.matches(":focus-visible")), selector);
  };
  // Window default and minimum width, then equivalent CSS widths at 200% zoom.
  for (const [width, height] of [[760,820], [560,820], [380,410], [280,410]]) {
    await page.setViewportSize({ width, height });
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("logs-path").textContent.startsWith("Log:"));
    assert.deepEqual(errors, []);
    const explanation = await contrast(page, "#byok-locked-note");
    const overflow = await page.evaluate(() => [...document.querySelectorAll("main p, main .row, main input")]
      .filter(el => el.offsetWidth && el.scrollWidth > el.clientWidth + 1).map(el => el.id || el.className));
    assert.ok(await page.locator("#key").isDisabled());
    // contrast() above had to scrollIntoView the note, and that scroll moved
    // the browser's sequential-focus navigation start point to it — without a
    // fresh navigation the first Tab below would skip the provider radios and
    // land mid-section. Reloading restores the start point to the top of the
    // document so the tab walk proves the real keyboard order from a clean state.
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("logs-path").textContent.startsWith("Log:"));
    await tab("#provider-beezilla");
    await tab("#connect-account");
    await tab("#search-key");
    const search = await contrast(page, "#search-key", true);
    await tab("#music-key");
    const music = await contrast(page, "#music-key", true);
    await tab("#mic-device");
    await tab("#music-key", "Shift+Tab");
    await tab("#search-key", "Shift+Tab");
    await tab("#connect-account", "Shift+Tab");
    await tab("#provider-beezilla", "Shift+Tab");
    await tab("#provider-byok", "ArrowDown");
    assert.ok(await page.locator("#byok-locked-note").isHidden());
    await tab("#key");
    const own = await contrast(page, "#key", true);
    await tab("#model");
    await tab("summary");
    await page.keyboard.press("Enter");
    await tab("#baseUrl");
    const advanced = await contrast(page, "#baseUrl", true);
    await tab("#save-inference");
    await tab("#search-key");
    console.log("Visibility", width, JSON.stringify({ explanation, search, music, own, advanced, overflow }));
    if (explanation < 4.5) problems.push("dim instructions at " + width);
    if (Math.min(search, music, own, advanced) < 3) problems.push("dim field focus at " + width);
    if (overflow.length) problems.push("overflow at " + width + ": " + overflow.join(", "));
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(problems, []);
} finally {
  await browser.close();
}
