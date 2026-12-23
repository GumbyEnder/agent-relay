// node scripts/test-desktop-planner-delete-labels.mjs
// Open Planner with synthetic rows. Only inspect and cancel: never confirm a deletion.
// Chromium never leaves the intercepted loopback origin. No audio, model or account access.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const read = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");
const origin = "http://127.0.0.1";
const nav = read("src/lib/buzzy/pages.nitro.ts").match(/const NAV_ROW = \[([\s\S]+?)\]\.join/);
const links = [...nav[1].matchAll(/'(<a [^']+<\/a>)'/g)].map(m => m[1]);
assert.ok(links.length && links.some(l => l.includes('data-nav="planner"')));
const body = read("public/buzzy/planner.html")
  .replace(/(<nav id="bzNav"[^>]*>)[\s\S]*?(<\/nav>)/, "$1" + links.join("\n      ") + "$2");
const tail = body.lastIndexOf("</body>");
const html = body.slice(0, tail) + '<script src="/buzzy/nav.js" defer></script>' + body.slice(tail);
assert.ok(html.includes('/buzzy/nav.css'));
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true });
const failures = [], badRequests = [];
const scheduled = ["Weekly notes", "Totals", "Weekly notes"].map((name, i) => ({
  name, id: "sch_fixture_" + i, prompt: "Private fixture " + i, cadence: "weekly", enabled: true,
}));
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
    if (path === "/buzzy/planner") return route.fulfill({ contentType: "text/html", body: html });
    if (path === "/buzzy/talk") return route.fulfill({ contentType: "text/html", body: read("public/buzzy/talk.html") });
    if (path === "/api/buzzy/scheduled") return route.fulfill({ json: { ok: true, scheduled } });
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
  const failuresToLabel = [];
  for (const [width, height] of [[1200, 840], [960, 640]]) {
    await page.setViewportSize({ width, height });
    await page.goto(origin + "/buzzy/planner");
    const actions = page.locator("#jobs button.danger");
    await actions.first().waitFor();
    assert.equal(await actions.count(), 3);
    for (const [index, cancel] of ["Escape", "Enter", "Space"].entries()) {
      const action = actions.nth(index);
      const name = scheduled[index].name;
      const suffix = index === 1 ? "" : " (job " + (index + 1) + " of 3)";
      const expectedAction = "Delete " + name + suffix;
      const expectedDialog = "Delete “" + name + "”" + suffix + "?";
      // Use native keyboard activation and the accessible names exposed by Chromium.
      await action.focus();
      const label = await action.ariaSnapshot();
      await press(index === 1 ? "Space" : "Enter");
      const dialog = page.getByRole("dialog");
      await dialog.waitFor();
      assert.equal(await page.evaluate(() => document.activeElement.id), "askNo");
      const title = await page.locator("#askTitle").textContent();
      console.log("Delete labels", width, index + 1, JSON.stringify({ label, title }));
      if (await page.getByRole("dialog", { name: expectedDialog, exact: true }).count() !== 1 ||
          title !== expectedDialog || !label.includes(expectedAction)) failuresToLabel.push([width, index + 1]);
      assert.doesNotMatch(label + await dialog.ariaSnapshot(), /Private fixture|sch_fixture/);
      // Enter and Space act on the initially focused Keep it, never the destructive button.
      await press(cancel);
      await dialog.waitFor({ state: "hidden" });
      assert.ok(await action.evaluate(el => document.activeElement === el), "Cancel returns to the same job");
      assert.equal(await actions.count(), 3);
    }
  }
  assert.deepEqual(failures, []);
  assert.deepEqual(badRequests, []);
  assert.deepEqual(failuresToLabel, [], "Duplicate job buttons and confirmation titles must identify the chosen row");
} finally {
  await browser.close();
}
