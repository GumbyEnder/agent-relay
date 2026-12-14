// node scripts/browser-desktop-recent-company.mjs (Playwright Chromium)
// Real company tabs and Talk's Recent work/search, with deferred synthetic reads.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright";

const read = file => readFileSync(new URL("../public/buzzy/" + file, import.meta.url), "utf8");
const html = read("talk.html");
function part(from, until) {
  const start = html.indexOf(from), end = html.indexOf(until, start);
  assert.ok(start >= 0 && end > start, from);
  return html.slice(start, end);
}
const source = part("    function activeCompanyId()", "    var paperLoad =") +
  part("    var rwShowAll =", "    function ensureChatSession()") +
  part("    function applyChatCompany(co)", "    // Show chat screen on load");
const url = "http://127.0.0.1/buzzy/talk";
const companies = [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }];
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH || undefined });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.route("**/*", route => {
    if (route.request().isNavigationRequest() && route.request().url() === url) {
      return route.fulfill({ contentType:"text/html", body:
        '<div id="companyTabs"></div><h1 id="chatCompanyName"></h1><div id="recentBelow"></div>' });
    }
    errors.push(route.request().url());
    return route.abort();
  });
  const reads = () => page.evaluate(() => window.reads.map(r => r.path));
  const titles = () => page.locator("#recentBelow .rw-title").allTextContents();
  const reply = (index, data) => page.evaluate(([i, body]) => {
    window.reads[i].resolve({ ok:true, status:200, json:async () => body });
    return new Promise(done => setTimeout(done, 0)); // flush both promises and UI callbacks
  }, [index, data]);
  const fail = index => page.evaluate(i => {
    window.reads[i].reject(Error("Synthetic offline read"));
    return new Promise(done => setTimeout(done, 0));
  }, index);
  async function start(ready) {
    await page.goto(url);
    await page.evaluate(() => {
      localStorage.clear();
      window.beezilla = {};
      window.chatState = { boundCompanyId: null };
      window.latestTranscriptRead = null;
      window.openSession = session => { window.lastOpened = session.id; };
      window.resetDraftGate = window.loadCompanyPaper = () => {};
      window.SESSIONS_BASE = "/api/buzzy/sessions";
      window.reads = [];
      window.fetch = (path, options) => {
        if (options.method || options.credentials !== "same-origin") throw Error("Not a local GET");
        return new Promise((resolve, reject) => window.reads.push({ path, resolve, reject }));
      };
    });
    await page.addScriptTag({ content:read("companies.js") });
    if (ready) await reply(0, { companies });
    await page.addScriptTag({ content:source + "\nshowRecentWork();" });
  }
  async function select(name) {
    await page.getByRole("tab", { name }).click();
    assert.equal(await page.locator("#chatCompanyName").textContent(), name);
  }
  async function pair(i, company, label) {
    const suffix = company ? "?companyId=" + company : "";
    assert.deepEqual((await reads()).slice(i, i + 2),
      ["/api/buzzy/jobs" + suffix, "/api/buzzy/sessions" + suffix]);
    await reply(i, { jobs:[{ id:"job_" + label, title:label + " job", companyId:company }] });
    await reply(i + 1, { sessions:[{ id:"s_" + label, title:label + " chat", companyId:company }] });
  }

  await start(true);
  await select("Beta");
  await pair(1, "a", "old Alpha");
  assert.deepEqual(await titles(), [], "late Alpha rows appeared under Beta");
  await pair(3, "b", "Beta");
  assert.deepEqual(await titles(), ["Beta chat", "Beta job"]);
  await select("Alpha");
  assert.deepEqual(await titles(), [], "painted Beta rows must disappear immediately");
  await select("Beta");
  await select("Alpha");
  await pair(9, "a", "current");
  await pair(7, "b", "late Beta");
  await pair(5, "a", "earlier Alpha");
  assert.deepEqual(await titles(), ["current chat", "current job"]);
  console.log("PASS: company clicks clear visible rows and reject late replies, including Alpha → Beta → Alpha.");

  const search = page.getByRole("searchbox");
  await search.fill("review");
  await page.waitForFunction(() => window.reads.length === 12);
  await select("Beta");
  assert.deepEqual((await reads()).slice(11), ["/api/buzzy/search?q=review"]);
  await reply(11, { ok:true, jobs:companies.map(c => ({ id:c.id, title:c.name, companyName:c.name })) });
  assert.deepEqual(await page.locator(".rw-group").allTextContents(), ["Alpha", "Beta"]);
  await search.fill("other");
  await page.waitForFunction(() => window.reads.length === 13);
  await search.press("Escape");
  await pair(13, "b", "returned");
  await reply(12, { ok:true, jobs:[{ id:"late", title:"late search" }] });
  assert.deepEqual(await titles(), ["returned chat", "returned job"]);
  console.log("PASS: search remains account-wide; Escape returns to the current company, even after a late search.");

  await select("Alpha");
  await select("Beta");
  await fail(17);
  await reply(18, { sessions:[{ id:"current", title:"only current", companyId:"b" }] });
  await fail(15);
  await fail(16);
  assert.deepEqual(await titles(), ["only current"]);
  await page.getByRole("button", { name:"only current" }).click();
  assert.equal(await page.evaluate(() => window.lastOpened), "current");
  assert.equal(await page.locator(".rw-rename,.rw-delete").count(), 0);
  console.log("PASS: failed current jobs preserve current chat; late failures never replace it or leave old controls.");

  for (const company of ["b", null]) {
    await start(false);
    assert.deepEqual(await reads(), ["/api/buzzy/companies"], "unscoped read before company selection");
    await page.evaluate(() => localStorage.setItem("bz_active_company", "b"));
    await reply(0, { companies:company ? companies : [] });
    await pair(1, company, "startup");
    assert.deepEqual(await titles(), ["startup chat", "startup job"]);
    assert.equal((await reads()).length, 3);
  }
  assert.deepEqual(errors, []);
  console.log("PASS: startup waits for the saved company; no-company accounts still load. No external requests.");
} finally {
  await browser.close();
}
