// node scripts/test-desktop-sketch-tool-state.mjs
// Open Sketch with the same shell and toolbar as the desktop app, using an empty fixture job.
// Chromium never leaves the intercepted loopback origin. No audio, model or account access.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const read = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const origin = "http://127.0.0.1";
const nav = read("src/lib/buzzy/pages.nitro.ts").match(/const NAV_ROW = \[([\s\S]+?)\]\.join/);
const links = [...nav[1].matchAll(/'(<a [^']+<\/a>)'/g)].map(m => m[1]);
assert.ok(links.length && links.some(l => l.includes('data-nav="sketch"')));
const body = read("public/buzzy/sketch.html")
  .replace(/(<nav id="bzNav"[^>]*>)[\s\S]*?(<\/nav>)/, "$1" + links.join("\n      ") + "$2");
const tail = body.lastIndexOf("</body>");
const html = body.slice(0, tail) + '<script src="/buzzy/nav.js" defer></script>' + body.slice(tail);
assert.ok(html.includes('/buzzy/nav.css'));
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
      badRequests.push([u.origin, path, req.method()]);
      return route.abort();
    }
    if (path === "/buzzy/sketch") return route.fulfill({ contentType: "text/html", body: html });
    if (path === "/buzzy/talk") return route.fulfill({ contentType: "text/html", body: read("public/buzzy/talk.html") });
    if (path === "/api/buzzy/projects/fixture") return route.fulfill({ json: { project: { title: "Fixture board" } } });
    if (path === "/api/buzzy/art") return route.fulfill({ json: { board: { strokes: [], images: [] }, images: [] } });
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
  const names = ["Select", "Brush", "Line", "Arrow", "Box", "Note"];
  const tools = page.locator(".bz-toolbar [data-tool]");
  const problems = [];
  // Resize the existing board. Reloading a board would trigger its pagehide autosave.
  await page.goto(origin + "/buzzy/sketch?job=fixture");
  await page.getByText("Fixture board", { exact: true }).waitFor();
  for (const [width, height] of [[1200, 840], [960, 640]]) {
    await page.setViewportSize({ width, height });
    assert.deepEqual(await tools.allTextContents(), names);
    async function verify(index, event) {
      const selected = names[index];
      const active = tools.nth(index);
      const pressed = await page.getByRole("button", { pressed: true }).allTextContents();
      const current = await active.ariaSnapshot();
      console.log("Selected", width, event, selected, "Accessible", current, JSON.stringify(pressed));
      assert.deepEqual(await page.locator("[data-tool].on").allTextContents(), [selected]);
      const inactive = await tools.evaluateAll(buttons => buttons.filter(b => b.getAttribute("aria-pressed") === "false").length);
      if (inactive !== 5 || !current.includes("[pressed]") || !pressed.includes(selected)) problems.push([width, event, selected]);
      if (event !== "initial") assert.ok(await active.evaluate(el => document.activeElement === el));
    }
    await verify(0, "initial");
    await tools.first().focus();
    for (let index = 1; index < names.length; index++) {
      await page.keyboard.press("Tab");
      const key = index % 2 ? "Enter" : "Space";
      await page.keyboard.press(key);
      await verify(index, key);
    }
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Enter");
    await verify(4, "Shift+Tab Enter");
    await page.keyboard.press("Space");
    await verify(4, "Space again");
    await tools.first().click();
    await verify(0, "click");
    assert.equal(await page.locator("#savedFlag").textContent(), "");
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(badRequests, []);
  assert.deepEqual(problems, [], "Missing state for the selected tool");
} finally {
  await browser.close();
}
