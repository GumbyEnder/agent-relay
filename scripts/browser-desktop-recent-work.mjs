// node scripts/browser-desktop-recent-work.mjs (requires Playwright Chromium)
// Real Talk controls, synthetic jobs, no backend or signed-in profile.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const html = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
function part(from, until) {
  const start = html.indexOf(from), end = html.indexOf(until, start);
  assert.ok(start >= 0 && end > start, from);
  return html.slice(start, end);
}
const source = part("    function esc(s)", "    var paperLoad =") +
  part("    var rwShowAll =", "    function ensureChatSession()");
const style = part("<style>", "</style>");
const url = "http://127.0.0.1/buzzy/talk";
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH || undefined });
try {
  const page = await browser.newPage({ viewport: { width: 420, height: 630 } });
  page.setDefaultTimeout(4000);
  const native = [], errors = [], unexpected = [];
  page.on("pageerror", e => errors.push(e.message));
  page.on("dialog", async d => {
    native.push([d.type(), d.message()]);
    await d.dismiss(); // Never confirm deletion.
  });
  // Fulfill document navigations in-process and forbid all other traffic.
  await page.route("**/*", route => {
    if (route.request().isNavigationRequest() && route.request().url().startsWith(url)) {
      return route.fulfill({ contentType: "text/html", body: style + '</style><div id="recentBelow"></div>' });
    }
    unexpected.push(route.request().url());
    return route.abort();
  });
  async function load() {
    await page.goto(url);
    await page.evaluate(() => {
      window.beezilla = {};
      window.activeCompanyId = () => null;
      window.SESSIONS_BASE = "/api/buzzy/sessions";
      window.openSession = session => { window.opened = session.id; };
      window.writes = [];
      window.fetch = async (path, options) => {
        if (!options.method && path === "/api/buzzy/jobs") {
          return Response.json({ jobs: [{ id: "job_a", title: "First", updatedAt: "2026-01-03" }, { id: "job_b", title: "Second", updatedAt: "2026-01-02" }] });
        }
        if (!options.method && path === window.SESSIONS_BASE) {
          return Response.json({ sessions: [{ id: "s_a", title: "Chat" }] });
        }
        window.writes.push([options.method, path, options.body]);
        return Response.json({}, { status: window.rejectRename ? 409 : 200 });
      };
    });
    await page.addScriptTag({content: source + "\nshowRecentWork();"});
    await page.locator(".rw-rename").last().waitFor();
  }
  const writes = () => page.evaluate(() => window.writes);
  const focused = async el => assert.ok(await el.evaluate(node => node === document.activeElement));
  const rename = page.locator(".rw-rename").last(), del = page.locator(".rw-delete").last();
  const input = page.getByRole("textbox", { name: "Job title" });
  await load();
  await page.getByRole("searchbox").focus();
  for (const cls of ["rw-open","rw-rename","rw-delete","rw-open","rw-rename"]) {
    await page.keyboard.press("Tab");
    assert.equal(await page.evaluate(() => document.activeElement.className), cls);
  }
  await focused(rename);
  await page.keyboard.press("Enter");
  await focused(input);
  assert.equal(await input.inputValue(), "Second");
  await input.fill("Not saved");
  await input.press("Escape");
  await focused(rename);
  await rename.press("Space");
  await page.getByRole("button", {name:"Cancel"}).click();
  await focused(rename);
  for (const key of ["Enter", "Space"]) {
    await del.press(key);
    await focused(del);
    assert.deepEqual(native.shift(), ["confirm", "Delete this job? This can't be undone."]);
    assert.equal(page.url(), url);
  }
  assert.deepEqual(await writes(), []);
  console.log("PASS: Tab order, Rename via Enter/Space, Escape/Cancel and focus, Delete confirmation only.");
  await rename.press("Space");
  await input.fill('  New <name>  ');
  await input.press("Enter");
  await page.getByRole("button", {name:"Rename New <name>"}).waitFor();
  await focused(rename);
  assert.equal(await del.getAttribute("aria-label"), "Delete New <name>");
  assert.equal(await page.locator(".rw-title").nth(1).textContent(), "New <name>");
  assert.deepEqual(await writes(), [["PATCH", "/api/buzzy/jobs/job_b", JSON.stringify({title:"New <name>"})]]);
  await page.evaluate(() => { window.rejectRename = true; });
  await rename.click();
  await input.fill("Rejected");
  await page.getByRole("button", {name:"Save", exact:true}).click();
  await page.waitForFunction(() => window.writes.length === 2);
  await focused(rename);
  assert.deepEqual(native.shift(), ["alert", "Couldn't rename that job. Try again."]);
  assert.equal(await page.locator(".rw-title").nth(1).textContent(), "New <name>");
  assert.equal((await writes()).length, 2);
  assert.equal(page.url(), url);
  console.log("PASS: exact job PATCH, trimmed title and updated labels; rejected rename keeps prior title.");
  await page.locator(".rw-open").last().press("Enter");
  assert.equal(await page.evaluate(() => window.opened), "s_a");
  for (const key of ["Enter","Space","click"]) {
    const open = page.locator(".rw-open").nth(1);
    if (key === "click") await open.click(); else await open.press(key);
    await page.waitForURL(url + ".html?job=job_b");
    if (key !== "click") await load();
  }
  assert.deepEqual({ native, errors, unexpected }, { native:[], errors:[], unexpected:[] });
  console.log("PASS: session opening, Enter/Space/click job opening, no network.");
} finally {
  await browser.close();
}
