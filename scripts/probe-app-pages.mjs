// The website's pages inside the BeeZilla app, in a real browser: the pages of this checkout with a
// stand-in for the app's bridge (desktop/preload.cjs) and its answers. No build, account or network.
//   node scripts/probe-app-pages.mjs        SHOTS=<folder> keeps pictures
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";

const { chromium } = createRequire(import.meta.url)("playwright");
const file = (name) => readFileSync(new URL("../public/buzzy/" + name, import.meta.url));
const SHOTS = process.env.SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const origin = "http://127.0.0.1";
const TYPES = { css: "text/css", js: "text/javascript", mjs: "text/javascript", svg: "image/svg+xml", png: "image/png", webp: "image/webp", woff2: "font/woff2" };
// A Sketch board as BeeZilla's app 0.3.7 saved it: no size, pictures without ids, freehand lines called "pen".
const DOT = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const OLD_BOARD = {
  version: 1,
  strokes: [
    { id: "a", tool: "pen", color: "#ff0000", width: 3, points: [{ x: 40, y: 60 }, { x: 200, y: 60 }, { x: 200, y: 160 }] },
    { id: "b", tool: "line", color: "#00ff00", width: 3, x1: 20, y1: 20, x2: 1400, y2: 900 },
    { id: "c", tool: "text", color: "#ffffff", x1: 300, y1: 40, text: "Old note", anchor: null },
  ],
  images: [{ x: 700, y: 500, w: 300, h: 200, url: DOT }, { x: 710, y: 510, w: 300, h: 200, url: DOT }],
};
const CSV = 'Item,Price\n"Bread, rye",4\nJam,=1+1\n';
let failures = 0;
const check = (name, ok, detail = "") => { if (!ok) failures++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : "  (" + (typeof detail === "string" ? detail : JSON.stringify(detail)) + ")"}`); };

/** The page as pages.nitro.ts sends it: nav.js before the last </body>, and in the app no Download. */
function served(name, inApp) {
  let html = file(name.split("?")[0] + ".html").toString("utf8");
  if (!html.includes("/buzzy/nav.js")) { const at = html.lastIndexOf("</body>"); html = html.slice(0, at) + '<script src="/buzzy/nav.js" defer></script>' + html.slice(at); }
  if (!html.includes("/buzzy/nav.css")) { const at = html.lastIndexOf("</head>"); html = html.slice(0, at) + '<link rel="stylesheet" href="/buzzy/nav.css" />' + html.slice(at); }
  return inApp ? html.replace(/[ \t]*<a href="\/buzzy\/download" data-(?:nav|place)="download">[^<]*<\/a>\n?/g, "") : html;
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true, args: ["--no-sandbox"] });
async function open(name, { app = true, email = "owner@beezilla.local", chat = [], refresh = { ok: true }, width = 1280 } = {}) {
  const page = await browser.newPage({ viewport: { width, height: 860 }, reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(12000);
  page.sent = [];
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(String(e?.message || e)));
  if (app) await page.addInitScript((r) => {
    window.appCalls = [];
    const say = (what, data) => async () => { window.appCalls.push(what); return { ok: true, data }; };
    window.beezilla = {
      settings: {}, updates: {},
      account: { refresh: say("refresh", r), signin: say("signin", { ok: false, cancelled: true }), signout: say("signout", { ok: true }) },
      app: { log: async () => ({ ok: true }) },
    };
  }, refresh);
  await page.route("**/*", (route) => {
    const req = route.request();
    if (!req.url().startsWith(origin + "/")) return route.abort();
    const path = req.url().slice(origin.length).split("?")[0];
    const json = (body, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
    if (path === "/api/auth/get-session") return json({ user: { id: "local_owner", name: email.startsWith("owner") ? "Owner" : "Bee", email } });
    if (path === "/api/buzzy/chat" && req.method() === "POST") {
      page.sent.push(JSON.parse(req.postData()));
      return route.fulfill({ contentType: "text/event-stream", body: `event: done\ndata: ${JSON.stringify(chat[Math.min(page.sent.filter((s) => s.message).length, chat.length) - 1])}\n\n` });
    }
    if (path === "/api/buzzy/sessions" && req.method() === "POST") return json({ ok: true, session: { id: "s1", title: "New conversation" }, id: "s1" });
    if (path === "/api/buzzy/assets") return json({ ok: true, files: 2, items: [{ id: 42, filename: "prices.csv", content_type: "text/csv", bytes: CSV.length, created_at: "2026-12-20T10:00:00Z" }, { id: 43, filename: "logo.png", content_type: "image/png", bytes: 9, created_at: "2026-12-19T10:00:00Z" }] });
    if (path === "/api/buzzy/art") return req.method() === "GET" ? json({ ok: true, board: OLD_BOARD, images: [] }) : json({ ok: true, saved: true });
    if (path === "/api/buzzy/assets/42") return route.fulfill({ contentType: "text/csv", body: CSV });
    if (path.startsWith("/api/")) { page.sent.push(req.method() + " " + path); return json({ error: "no backend in this test" }, 404); }
    if (/^\/buzzy\/[a-z-]+$/.test(path)) return route.fulfill({ contentType: "text/html; charset=utf-8", body: served(path.slice(7), app) });
    const m = /^\/buzzy\/([\w./-]+\.(\w+))$/.exec(path);
    if (m && !m[1].includes("..") && TYPES[m[2]]) { try { return route.fulfill({ contentType: TYPES[m[2]], body: file(m[1]) }); } catch { /* not there */ } }
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(`${origin}/buzzy/${name}`, { waitUntil: "load" });
  await page.waitForSelector("#bzGear", { state: "attached" });
  return page;
}
const shot = (page, name) => (SHOTS ? page.screenshot({ path: `${SHOTS}/${name}.png` }) : null);
const links = (page, sel) => page.evaluate((s) => [...document.querySelectorAll(s)].map((a) => a.textContent.trim()), sel);

try {
  // ── Talk in the app, nothing connected ──
  let page = await open("talk", { chat: [{ ok: false, code: "no_ai", error: "No AI is connected yet." }] });
  await page.waitForSelector("#bzPlaces a[data-place]");
  check("no Download in the places row or the menu", !(await links(page, "#bzPlaces a, #bzNav a")).includes("Download"), await links(page, "#bzPlaces a, #bzNav a"));
  await page.click("#accountLink");
  const menu = await links(page, ".bz-account-menu a, .bz-account-menu button");
  check("the menu under your name offers App settings and connecting", menu.some((t) => t.startsWith("App settings")) && menu.includes("Connect your BeeZilla account") && !menu.includes("Log out") && !menu.some((t) => /Team account/.test(t)), menu);
  await shot(page, "app-account-menu");
  await page.click(".bz-account-menu .am-signout");
  check("connecting asks the app, not the website", (await page.evaluate(() => window.appCalls)).includes("signin") && !page.sent.includes("POST /api/auth/sign-out"));
  await page.fill("#chatInput", "hello");
  await page.press("#chatInput", "Enter");
  await page.waitForFunction(() => /No AI is connected/.test(document.getElementById("chatError").textContent));
  check("with no AI, the answer leads to Settings", (await page.getAttribute("#chatError a", "href")) === "/buzzy/settings.html" && (await page.getAttribute("#chatError a", "target")) === "_blank");
  await page.click("#bzGear");
  check("the gear has a place for the app's own Settings", await page.isVisible('#bzSettings [data-bzs="app"] a[href="/buzzy/settings.html"]'));
  await shot(page, "app-gear");
  check("no page errors", !page.errors.length, page.errors);
  await page.close();

  // ── a sign-in that ran out, mid-conversation ──
  page = await open("talk", { email: "bee@example.com", chat: [{ ok: false, code: "managed_expired", error: "Expired." }, { ok: true, reply: "Back again.", sessionId: "s1" }] });
  await page.waitForSelector("#bzPlaces a[data-place]");
  await page.fill("#chatInput", "still there?");
  await page.press("#chatInput", "Enter");
  await page.waitForFunction(() => /Back again\./.test(document.body.textContent));
  const turns = page.sent.filter((s) => typeof s === "object" && s.message);
  check("the sign-in is renewed and the same turn goes once more", turns.length === 2 && turns[0].attemptId === turns[1].attemptId && turns[1].message === "still there?", turns.length);
  check("quietly", JSON.stringify(await page.evaluate(() => window.appCalls)) === '["refresh"]' && !(await page.isVisible("#chatError")));
  await page.click("#accountLink");
  check("a connected account can be logged out", (await links(page, ".bz-account-menu button")).includes("Log out"));
  await page.close();

  // ── the same, but it can't be renewed: once, never round and round ──
  page = await open("talk", { email: "bee@example.com", refresh: { ok: false, unreachable: true }, chat: [{ ok: false, code: "managed_expired", error: "Your sign-in has expired." }] });
  await page.waitForSelector("#bzPlaces a[data-place]");
  await page.fill("#chatInput", "hello?");
  await page.press("#chatInput", "Enter");
  await page.waitForFunction(() => /expired/.test(document.getElementById("chatError").textContent));
  check("not renewed: said once, with the way to Settings", page.sent.filter((s) => typeof s === "object" && s.message).length === 1 && (await page.locator("#chatError a").count()) === 1);
  await page.close();

  // ── the Library: a CSV looked into without another program, opened directly and from Talk ──
  page = await open("library");
  await page.click("button[aria-label='Preview prices.csv']");
  await page.waitForSelector(".csv-dialog td");
  check("a CSV shows as a table, its formulas as plain words", JSON.stringify(await links(page, ".csv-dialog td")) === '["Bread, rye","4","Jam","=1+1"]', await links(page, ".csv-dialog td"));
  await shot(page, "app-library-csv");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".csv-dialog", { state: "detached" });
  check("Esc closes it and the focus goes back", (await page.locator(".csv-dialog").count()) === 0 && (await page.evaluate(() => document.activeElement.getAttribute("aria-label"))) === "Preview prices.csv");
  check("only the CSV has a preview", (await page.locator("#finishedWork button[aria-label^='Preview']").count()) === 1);
  await page.close();
  page = await open("talk");
  await page.evaluate(() => window.BeeZillaShell.go("/buzzy/library"));
  await page.waitForSelector("button[aria-label='Preview prices.csv']");
  check("the same after moving there from Talk", true);
  await page.close();
  page = await open("library", { app: false });
  await page.waitForSelector("#finishedWork .fw-dl");
  check("the website's Library is as it was", (await page.locator("button[aria-label^='Preview']").count()) === 0);
  await page.close();

  // ── a drawing from the app as it was ──
  page = await open("sketch?job=job_1");
  await page.waitForFunction(() => window.__bzSketch && window.__bzSketch.state().boardState === "ready" && window.__bzSketch.state().strokes === 3);
  const old = await page.evaluate(() => {
    const board = window.__bzSketch.board(), canvas = document.getElementById("board"), r = canvas.getBoundingClientRect();
    const { data } = canvas.getContext("2d").getImageData(120, 55, 30, 10); // where the freehand line runs, and nothing else
    let red = 0;
    for (let i = 0; i < data.length; i += 4) if (data[i] > 200 && data[i + 1] < 60 && data[i + 2] < 60) red++;
    return { w: board.w, h: board.h, ids: new Set(board.images.map((i) => i.id)).size, red, shown: r.width > 0 };
  });
  check("its freehand lines are drawn", old.red > 20, old);
  check("its canvas reaches everything on it", old.w >= 1400 && old.h >= 900, old);
  check("its two pictures are two", old.ids === 2, old);
  await shot(page, "app-old-sketch");
  check("no page errors on Sketch", !page.errors.length, page.errors);
  await page.close();

  // ── the website ──
  page = await open("talk", { app: false, email: "bee@example.com", chat: [{ ok: false, code: "managed_expired", error: "x" }] });
  await page.waitForSelector("#bzPlaces a[data-place]");
  check("the website keeps Download", (await links(page, "#bzPlaces a")).includes("Download"));
  await page.click("#bzGear");
  check("the website has no app section", (await page.locator('#bzSettings [data-bzs="app"]').count()) === 0);
  await page.close();
} catch (err) {
  failures++;
  console.error("FAIL  " + (err?.stack || err));
} finally {
  await browser.close();
}
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
