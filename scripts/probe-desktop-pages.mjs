// The pages that say something else inside the app on a computer (docs/beezilla/DESKTOP-APP.md), in a
// real browser: which of two modes this is, why Open isn't here, connecting an AI in the app's own
// Settings window, and the Hive before this computer is linked. The real pages and the real words, from this
// checkout, with a stubbed account and a stand-in for the app's bridge: no build, server or sign-in. How Electron opens the second window is test-desktop-firstrun.mjs.
//
//   node scripts/probe-desktop-pages.mjs        CHROME_BIN=<a browser> SHOTS=<folder> (keeps pictures)
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const ts = require("typescript");

// The real sentences. appMode.ts also asks the database things; only its words are used here.
const load = async (name) => {
  const source = readFileSync(new URL("../src/lib/buzzy/" + name, import.meta.url), "utf8");
  const plain = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  return import("data:text/javascript;base64," + Buffer.from(plain.replace(/^import .*$/gm, "")).toString("base64"));
};
const app = await load("appMode.ts");
const WHERE = { here: "app", says: app.APP_MODE_IS_ITS_OWN, link: { label: app.CHANGE_THE_WEBSITES, url: "https://beezilla.example/buzzy/privacy#mode" } };
const OPEN_SAYS = /OPEN_NOT_HERE = `([^`]+)`/.exec(readFileSync(new URL("../src/lib/buzzy/openBoards.ts", import.meta.url), "utf8"))[1].replace(/\$\{\w+\}/, "beezilla.example");

const file = (name) => readFileSync(new URL("../public/buzzy/" + name, import.meta.url));
const SHOTS = process.env.SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const origin = "http://127.0.0.1";
const TYPES = { css: "text/css", js: "text/javascript", mjs: "text/javascript", svg: "image/svg+xml", png: "image/png", webp: "image/webp", jpg: "image/jpeg", gif: "image/gif", woff2: "font/woff2" };
const served = (name) => {
  const html = file(name + ".html").toString("utf8"), at = html.lastIndexOf("</body>");
  return html.slice(0, at) + '<script src="/buzzy/nav.js" defer></script>\n' + html.slice(at);
};

let failures = 0;
function check(name, cond, detail) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  (" + (typeof detail === "string" ? detail : JSON.stringify(detail)) + ")"}`);
  if (!cond) failures++;
}

/** `who.app`: inside the app's window. Without it, the website. `who.linked`: it has a computer linked. */
async function open(browser, address, width, height, who) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(15000);
  page.bzErrors = [];
  page.bzOutside = [];
  page.on("pageerror", (e) => page.bzErrors.push(String((e && e.message) || e)));
  if (who.app) await page.addInitScript(() => {
    const say = (data) => Promise.resolve({ ok: true, data });
    window.beezilla = { app: { openSettings: () => { window.bzOpened = (window.bzOpened || 0) + 1; return say({ ok: true }); }, version: () => say({ version: "0" }) }, settings: { get: () => say({}) }, account: {}, updates: {} };
  });
  const where = who.app ? { where: WHERE } : who.linked ? { where: { here: "website", says: app.WEBSITE_MODE_IS_ITS_OWN } } : {};
  const off = who.app ? { openAvailable: false, openSays: OPEN_SAYS } : { openAvailable: true };
  await page.route("**/*", (route) => {
    const req = route.request(), url = req.url();
    if (!url.startsWith(origin + "/")) { if (/^https?:/.test(url)) page.bzOutside.push(url); return route.abort(); }
    const path = url.slice(origin.length).split(/[?#]/)[0];
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/get-session") return json({ user: { id: "u", email: "u@buzzy.test", name: "U" } });
    if (path === "/api/buzzy/privacy") return json({ ok: true, owner: "u", mode: "advocate", saved: true, sharing: false, words: app.APP_MODE_WORDS, ...off, ...where });
    if (path === "/api/buzzy/getting-started") {
      const steps = [["welcome", "Welcome"], ["privacy", "Privacy"], ["control", "You decide"], ["ai", "Your AI"], ["mode", "Mode"], ["share", "AI use"], ["hive", "The Hive"]].map(([id, name]) => ({ id, name, asks: [] }));
      return json({ ok: true, step: who.step || "welcome", done: false, first: true, steps, here: who.app ? "computer" : "website", honeyOn: false, ai: { ready: !who.app || (who.ai || "none") !== "none", own: false, ends: null, ...(who.app ? { app: who.ai || "none" } : {}) } });
    }
    if (path === "/api/buzzy/advocate") return json({ ok: true, share: 0, chosen: false, paused: false, choices: [], pillars: [], lately: [], says: "", use: {} });
    if (path === "/api/buzzy/approvals") return json({ ok: true, waiting: [], done: [], rules: [], upTo: 0, honeyOff: "", scale: { says: "", words: [] } });
    if (path === "/api/buzzy/hive") return json({ ok: true, on: false, off: "not_linked", says: "Link this computer to your BeeZilla account first.", hive: null, honey: { wallet: null, held: 0, promised: 0, off: "", earned: 0, spent: 0 }, goals: [], talks: [], skills: 0 });
    if (path === "/api/buzzy/ai-key") return json({ ok: true, key: { saved: false }, providers: [{ id: "openrouter", label: "OpenRouter" }] });
    if (path === "/api/buzzy/sync/status") {
      const mode = where.where ? { mode: { name: "Advocate", says: where.where.says, ...(where.where.link ? { link: where.where.link } : {}) } } : {};
      return json(who.app
        ? { ok: true, local: true, linked: true, email: "u@buzzy.test", onlyHere: [], bothChanged: [], words: { staysHere: "Stays here.", comesDown: "Comes down." }, ...mode }
        : { ok: true, local: false, words: { cloud: "Comes down." }, devices: who.linked ? [{ id: "d", name: "Laptop" }] : [], ...mode });
    }
    if (path === "/api/buzzy/entitlement" && who.app) return json({ ok: true, local: true, says: app.APP_PLAN_SAYS });
    if (path.startsWith("/api/")) return json({ error: "no backend in this test" }, 404);
    const p = /^\/buzzy\/([a-z-]+)$/.exec(path);
    if (p) { try { return route.fulfill({ contentType: "text/html; charset=utf-8", body: served(p[1]) }); } catch { return route.fulfill({ status: 404, body: "" }); } }
    const m = /^\/buzzy\/([\w./-]+\.(\w+))$/.exec(path);
    if (m && !m[1].includes("..") && TYPES[m[2]]) { try { return route.fulfill({ contentType: TYPES[m[2]], body: file(m[1]) }); } catch { /* not there */ } }
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(origin + address, { waitUntil: "load" });
  return page;
}
const seen = (page, sel) => page.locator(sel).evaluate((n) => {
  n.scrollIntoView({ block: "center" });
  const r = n.getBoundingClientRect();
  return { text: n.textContent.replace(/\s+/g, " ").trim(), inside: r.width > 0 && r.left >= 0 && r.right <= innerWidth + 1, h: Math.round(r.height), pan: document.documentElement.scrollWidth - innerWidth };
});

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, args: ["--no-sandbox"] });
try {
  for (const [w, h] of [[1280, 860], [960, 640], [390, 844]]) {
    const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${w}.png` }); };
    const who = { app: true, ai: "none" };
    who.step = "ai";
    let page = await open(browser, "/buzzy/getting-started", w, h, who);
    await page.waitForSelector("#gsAppAi");
    check(`[${w}] the AI step asks for no key here and says nothing is connected`, (await page.locator("form.gs-key").count()) === 0 && /Nothing is connected yet/.test((await seen(page, "#gsAppAi")).text));
    const b = await seen(page, ".gs-picks .gs-pick");
    check(`[${w}] …with a button in reach that opens the app's Settings`, b.inside && b.h >= 44 && b.pan <= 0 && /Open the app’s Settings/.test(b.text), b);
    await shot(page, "start-ai");
    await page.click(".gs-picks .gs-pick");
    check(`[${w}] …once`, (await page.evaluate(() => window.bzOpened)) === 1);
    who.ai = "beezilla";
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.waitForFunction(() => /Connected/.test(document.getElementById("gsAppAi").textContent));
    check(`[${w}] …and coming back shows what is connected`, /your BeeZilla account/.test((await seen(page, "#gsAppAi")).text));
    await page.click(".gs-foot .gs-go");
    await page.waitForSelector(".gs-where");
    let line = await seen(page, ".gs-where");
    check(`[${w}] the mode step says it is this app's mode, with a way to the website's, and why Open isn't here`, line.text.startsWith(WHERE.says + " " + WHERE.link.label) && line.text.endsWith(OPEN_SAYS) && line.inside && line.pan <= 0, line);
    check(`[${w}] …and offers the two that work here`, (await page.locator(".gs-modes button").count()) === 2);
    await shot(page, "start-mode");
    check(`[${w}] no page error, and nothing asked of another website`, page.bzErrors.length === 0 && page.bzOutside.length === 0, [page.bzErrors, page.bzOutside]);
    await page.close();

    page = await open(browser, "/buzzy/privacy", w, h, who);
    await page.waitForSelector("#paWhere:not([hidden])");
    line = await seen(page, "#paWhere");
    check(`[${w}] Privacy and approvals says which mode it is, with a way to the website's`, line.text === WHERE.says + " " + WHERE.link.label && line.inside && line.pan <= 0, line);
    check(`[${w}] …Open is off, with the reason`, (await page.getAttribute('#paModes [data-mode="open"]', "aria-disabled")) === "true" && (await seen(page, "#paOpenTip")).text === OPEN_SAYS);
    check(`[${w}] …and what Advocate means in the app`, (await seen(page, '[data-says="advocate"]')).text === app.APP_MODE_WORDS.advocate);
    await shot(page, "privacy");
    await page.close();

    page = await open(browser, "/buzzy/hive", w, h, who);
    await page.waitForFunction(() => /Link this computer/.test(document.body.innerText));
    const link = await seen(page, 'a.btn[href="/buzzy/cloud"]');
    check(`[${w}] the Hive says to link this computer first, with the way there`, link.inside && link.h >= 44 && link.pan <= 0, link);
    await shot(page, "hive");
    await page.close();

    page = await open(browser, "/buzzy/cloud", w, h, who);
    await page.waitForSelector("#modeCard:not(.hidden)");
    const card = await seen(page, "#modeCard");
    check(`[${w}] the Cloud page names this app's mode and links to the website's`, /Advocate in this app/.test(card.text) && card.text.includes(WHERE.says) && card.inside && card.pan <= 0 && (await page.getAttribute("#modeThere", "href")) === WHERE.link.url, card);
    await shot(page, "cloud");
    await page.close();
  }

  // The website: without a linked computer nothing about another mode; with one, that the app has its own.
  let page = await open(browser, "/buzzy/cloud", 1280, 860, {});
  await page.waitForSelector("#cloud:not(.hidden)");
  check("[website] no computer linked: no word of a second mode on the Cloud page", !(await page.locator("#modeCard").isVisible()));
  await page.close();
  page = await open(browser, "/buzzy/privacy", 1280, 860, {});
  await page.waitForFunction(() => document.querySelector('[data-says="advocate"]').textContent);
  check("[website] …nor on Privacy and approvals", !(await page.locator("#paWhere").isVisible()));
  await page.close();
  page = await open(browser, "/buzzy/cloud", 1280, 860, { linked: true });
  await page.waitForSelector("#modeCard:not(.hidden)");
  check("[website] a computer linked: it says the app keeps its own", (await seen(page, "#modeCard")).text.includes(app.WEBSITE_MODE_IS_ITS_OWN));
  await page.close();
} catch (e) {
  check("the probe ran to its end", false, String((e && e.stack) || e));
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
