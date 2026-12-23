// node scripts/test-desktop-graph-link-escape.mjs
// Open the desktop workflow editor and native revision dialog with a synthetic local draft.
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
const body = read("public/buzzy/graph.html")
  .replace(/(<nav id="bzNav"[^>]*>)[\s\S]*?(<\/nav>)/, "$1" + links.join("\n      ") + "$2");
const tail = body.lastIndexOf("</body>");
const html = body.slice(0, tail) + '<script src="/buzzy/nav.js" defer></script>' + body.slice(tail);
assert.ok(html.includes('/buzzy/nav.css'));
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true });
const failures = [], badRequests = [];
const graph = {
  id: "fixture", title: "Sample draft", version: 2, edges: [],
  nodes: [
    { key: "n1", title: "Prepare", kind: "agent", config: {}, x: 30, y: 30 },
    { key: "n2", title: "Review", kind: "gate", config: { approval: true }, x: 230, y: 30 },
  ],
};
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
    if (path === "/buzzy/graph") return route.fulfill({ contentType: "text/html", body: html });
    if (path === "/buzzy/talk") return route.fulfill({ contentType: "text/html", body: read("public/buzzy/talk.html") });
    if (path === "/api/buzzy/graphs") return route.fulfill({ json: { ok: true, graphs: [{ ...graph, nodes: 2 }] } });
    if (path === "/api/buzzy/graphs/fixture") return route.fulfill({ json: { ok: true, graph } });
    if (path === "/api/buzzy/graphs/fixture/revisions")
      return route.fulfill({ json: { ok: true, revisions: [{ revision: 1 }] } });
    if (path === "/api/buzzy/graphs/fixture/revisions/1")
      return route.fulfill({ json: { ok: true, revision: 1, spec: { ...graph, title: "Earlier draft" } } });
    if (path.startsWith("/api/buzzy/graphs/") || path.startsWith("/api/buzzy/frontier")) {
      badRequests.push(path);
      return route.abort();
    }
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
  const press = key => page.keyboard.press(key);
  const active = () => page.evaluate(() => document.activeElement.id);
  const link = page.locator("#linkBtn"), history = page.locator(".history-trigger");
  const failuresToCancel = [];
  for (const [width, height] of [[1200, 840], [960, 640]]) {
    await page.setViewportSize({ width, height });
    await page.goto(origin + "/buzzy/graph");
    await page.locator(".gl").focus();
    await press("Enter");
    await page.locator('[data-key="n2"]').waitFor();
    await link.focus();
    await press("Enter");
    await press("Tab");
    await press("Space");
    assert.match(await page.locator("#linkHint").textContent(), /From Prepare/);
    // Escape inside the native history dialog belongs to that dialog alone.
    await history.focus();
    await press("Enter");
    await page.locator("#historySelect").waitFor();
    assert.equal(await active(), "historyClose");
    await press("Tab");
    await press("ArrowDown");
    await page.locator("#historyPreview").waitFor();
    assert.match(await page.locator("#historyPreview").textContent(), /Earlier draft/);
    await press("Escape");
    await page.locator("#workflowHistory").waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.activeElement.classList.contains("history-trigger"));
    assert.equal(await link.getAttribute("aria-pressed"), "true");
    assert.equal(await page.locator("#title").inputValue(), "Sample draft");

    await page.locator('[data-key="n2"]').focus();
    await press("Tab");
    assert.equal(await active(), "f-title");
    await page.locator("#f-title").fill("Draft edit");
    // An input method cancelling a composition is not a Link command.
    await page.locator("#f-title").dispatchEvent("keydown", { key: "Escape", isComposing: true, bubbles: true });
    assert.equal(await link.getAttribute("aria-pressed"), "true");
    await page.locator("#f-title").evaluate(field => {
      const handled = new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true });
      handled.preventDefault();
      field.dispatchEvent(handled);
    });
    assert.equal(await link.getAttribute("aria-pressed"), "true");
    await press("Escape");
    const pressed = await link.getAttribute("aria-pressed"), focus = await active();
    const notice = await page.locator("#status").textContent();
    await page.locator('[data-key="n2"]').focus();
    await press("Enter");
    const edges = await page.locator("#edges line").count();
    const target = await active();
    console.log("Inspector Escape", width, JSON.stringify({ pressed, focus, notice, edges, target }));
    assert.equal(await page.locator('[data-key="n1"] .t').textContent(), "Draft edit");
    // An idle editor keeps focus when there is no connection to cancel.
    await press("Escape");
    assert.equal(await active(), target);
    if (pressed !== "false" || focus !== "linkBtn" || !/cancelled/i.test(notice) || edges !== 0 || target !== "f-title")
      failuresToCancel.push(width);
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(badRequests, []);
  assert.deepEqual(failuresToCancel, [], "Inspector Escape must prevent unintended links");
} finally {
  await browser.close();
}
