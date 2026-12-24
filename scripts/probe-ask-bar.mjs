#!/usr/bin/env node
/**
 * The question bar and Privacy and approvals in a real browser, at 320, 360, 390, 430 and 1366 wide (issue #874).
 *
 * It needs no account and no database: it serves public/ from this checkout the way pages.nitro.ts does and
 * answers from the made-up server in ask-bar-made-up.mjs. What each press sends is checked without a browser
 * (test-sweep-ask-bar.mjs, test-sweep-privacy-page.mjs); this looks at what a person sees: the page moves down
 * instead of being covered, nothing is cut off or runs off the side, every button can be hit and is 44px or
 * taller, words are 16px or larger, and it all works with the keyboard alone.
 *
 * env:   SHOTS       a folder for screenshots (none are made without it)
 *        CDP_URL     DevTools address of a running Chromium (optional)
 *        CHROME_BIN  another Chromium than Playwright's own (optional)
 *        WIDTHS      other widths than the usual ones, like "390,1280"
 * exit:  0 all checks passed, 1 a check failed, 2 there is no browser to run it with
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { madeUp } from "./ask-bar-made-up.mjs";

const PUBLIC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../public");
const SHOTS = process.env.SHOTS || "";
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp", ".json": "application/json", ".woff2": "font/woff2" };

let made = madeUp();
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://probe");
  const json = (body, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (u.pathname === "/api/auth/get-session") return json({ user: { id: "usr_probe", name: "QA Person", email: "qa@example.test" }, session: { id: "ses_probe" } });
  if (u.pathname === "/api/buzzy/agents") return json({ ok: true, agents: [], colonies: [], layout: [] });
  if (/^\/api\/buzzy\/(approvals|advocate|privacy|hive\/keys)(\/|$)/.test(u.pathname)) {
    let text = "";
    for await (const part of req) text += part;
    const r = made.answer({ method: req.method, path: u.pathname, body: text ? JSON.parse(text) : null });
    return json(r.body, r.status);
  }
  if (u.pathname.startsWith("/api/")) return json({ ok: true });
  let rel = u.pathname.replace(/^\/+/, "");
  if (/^buzzy\/?$/.test(rel) || !rel) rel = "buzzy/talk.html";
  if (!path.extname(rel)) rel += ".html";
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); return res.end("not found"); }
  let body = fs.readFileSync(file);
  if (file.endsWith(".html")) {
    // pages.nitro.ts puts these two on every page as it serves it (the last </body>: pages carry one in a script).
    let html = body.toString("utf8");
    const put = (what, tag, before) => { const at = html.lastIndexOf(before); if (!html.includes(what) && at > 0) html = html.slice(0, at) + tag + html.slice(at); };
    put("/buzzy/nav.css", '<link rel="stylesheet" href="/buzzy/nav.css" />', "</head>");
    put("/buzzy/nav.js", '<script src="/buzzy/nav.js" defer></script>', "</body>");
    body = html;
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream" });
  res.end(body);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

let browser;
try {
  const { chromium } = await import("playwright");
  browser = process.env.CDP_URL ? await chromium.connectOverCDP(process.env.CDP_URL) : await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, headless: true, args: ["--no-sandbox"] });
} catch (e) {
  console.error("probe-ask-bar: no browser to run this with (" + String(e.message).split("\n")[0] + ")");
  server.close();
  process.exit(2);
}
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

let failed = 0;
const check = (what, ok, detail = "") => { if (!ok) failed += 1; console.log(`${ok ? "ok  " : "FAIL"} ${what}${ok || !detail ? "" : "\n     " + JSON.stringify(detail)}`); };

/** What is wrong with how `root` is drawn, in a person's terms. An empty list is what we want. */
const faults = (page, root) => page.evaluate((sel) => {
  const out = [], wide = document.documentElement.clientWidth;
  const top = document.querySelector(sel);
  if (!top) return ["there is no " + sel];
  if (document.documentElement.scrollWidth > wide + 1) out.push("the page scrolls sideways: " + document.documentElement.scrollWidth + " in " + wide);
  const seen = (n) => n.checkVisibility({ visibilityProperty: true }) && n.getBoundingClientRect().width > 0;
  for (const n of top.querySelectorAll("*")) {
    if (!seen(n) || n.closest("svg") || n.closest("select")) continue;
    const r = n.getBoundingClientRect(), says = (n.textContent || n.getAttribute("aria-label") || "").trim().slice(0, 40);
    if (r.left < -1 || r.right > wide + 1) out.push(`runs off the side: <${n.tagName.toLowerCase()}> ${says}`);
    const own = [...n.childNodes].some((c) => c.nodeType === 3 && c.data.trim());
    if (own && parseFloat(getComputedStyle(n).fontSize) < 16) out.push(`smaller than 16px: ${says}`);
    if (!n.matches("button, a.btn, a.bzq-btn, select, input")) continue;
    if (r.height < 43.5) out.push(`only ${Math.round(r.height)}px tall: ${says}`);
    // Words wider than the straight part of the button are cut by its points.
    if (n.scrollWidth > n.clientWidth + 1) out.push(`its words don't fit: ${says}`);
  }
  return [...new Set(out)];
}, root);
/** Can it be pressed where a person would press it: in the middle, with nothing over it? */
const hittable = (page, sel) => page.locator(sel).evaluateAll((all) => all.filter((n) => n.checkVisibility()).map((n) => {
  n.scrollIntoView({ block: "center", behavior: "instant" });
  const r = n.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return at && (at === n || n.contains(at)) ? "" : (n.textContent || n.getAttribute("aria-label")).trim().slice(0, 40) + " is under " + (at ? at.tagName + "." + at.className : "nothing");
}).filter(Boolean));

for (const width of process.env.WIDTHS ? process.env.WIDTHS.split(",").map(Number) : [320, 360, 390, 430, 1366]) {
  const height = width < 640 ? 844 : 900;
  const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const shot = async (name, fullPage = false) => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${width}-${name}.png`), fullPage }); };
  const fresh = async (options, to) => {
    made = madeUp(options);
    await page.goto(origin + "/buzzy/nav.css");   // any address of this origin will do to reach its storage
    await page.evaluate(() => localStorage.removeItem("bz.asks"));
    await page.goto(origin + to, { waitUntil: "load" });
    await page.waitForSelector("#bzHead", { timeout: 20_000 });
  };
  const tag = `${width}: `;

  // ── no question: no bar, no space ──
  await fresh({ asks: 0 }, "/buzzy/planner");
  await page.waitForTimeout(800);
  const quiet = await page.evaluate(() => document.querySelector(".bz-brandrow").getBoundingClientRect().top);
  check(tag + "no question takes no space", (await page.locator("#bzAskBar:visible").count()) === 0);

  // ── a question that needs a look ──
  await fresh({ asks: 2 }, "/buzzy/planner");
  await page.waitForSelector("#bzAskBar.on", { timeout: 20_000 });
  await page.waitForTimeout(500);
  await shot("bar");
  const moved = await page.evaluate(() => ({
    bar: (({ top, width, height }) => ({ top, width, height }))(document.querySelector("#bzAskBar").getBoundingClientRect()),
    header: document.querySelector("header.bz-chrome-head").getBoundingClientRect().width, brand: document.querySelector(".bz-brandrow").getBoundingClientRect().top,
  }));
  check(tag + "the bar is at the very top, as wide as the header", Math.abs(moved.bar.top) < 2 && moved.bar.width >= moved.header - 1, moved);
  check(tag + "and the page moved down under it", moved.brand >= quiet + moved.bar.height - 14, { quiet, ...moved });
  check(tag + "the bar is drawn whole", !(await faults(page, "#bzAskBar")).length, await faults(page, "#bzAskBar"));
  check(tag + "every button in it can be pressed", !(await hittable(page, "#bzAskBar button")).length, await hittable(page, "#bzAskBar button"));
  await page.locator("#bzAskBar .yes").click();
  await page.waitForSelector("#bzAskBar.open");
  await page.waitForTimeout(400);
  await shot("bar-open");
  check(tag + "unfolded, it is drawn whole", !(await faults(page, "#bzAskBar")).length, await faults(page, "#bzAskBar"));
  check(tag + "how far Always yes goes stands before its button", await page.evaluate(() => {
    const says = [...document.querySelectorAll("#bzAskBar .bzq-also")].find((n) => /up to 100 Honey Drops in 30 days/.test(n.textContent)), b = [...document.querySelectorAll("#bzAskBar button")].find((n) => /^Always yes/.test(n.textContent));
    return !!says && says.checkVisibility() && says.getBoundingClientRect().bottom <= b.getBoundingClientRect().top + 1;
  }));
  check(tag + "unfolded, every answer can be pressed", !(await hittable(page, "#bzAskBar :is(button, a)")).length, await hittable(page, "#bzAskBar :is(button, a)"));

  if (width < 640) check(tag + "and the gear lies on none of it", !(await page.locator("#bzGear").isVisible()));

  // ── put off with the keyboard: into BeeZilla's face, and back ──
  await page.keyboard.press("Escape");
  await page.waitForTimeout(700);
  await shot("dot");
  check(tag + "Esc puts it into BeeZilla: the dot says 2", (await page.locator("#bzAskBar:visible").count()) === 0 &&
    (await page.evaluate(() => getComputedStyle(document.querySelector(".bz-brandrow .bz-brand"), "::before").content)) === '"2"');
  await page.locator("a[data-bz-home]").focus();
  await page.keyboard.press("Enter");
  await page.waitForSelector("#bzAskBar.open");
  check(tag + "pressing the face shows it again, where you are", page.url().endsWith("/buzzy/planner"), page.url());
  await page.waitForTimeout(400);
  for (let i = 0; i < 4 && !(await page.evaluate(() => document.activeElement?.classList.contains("no"))); i += 1) await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => /BeeZilla won't/.test(document.querySelector("#bzAskBar")?.textContent || ""), null, { timeout: 5_000 }).catch(() => {});
  check(tag + "answered with the keyboard alone", made.state.done[0]?.status === "declined", made.state.done);
  await shot("bar-after");

  // ── Talk about it ──
  await fresh({ asks: 1 }, "/buzzy/planner");
  await page.waitForSelector("#bzAskBar.on", { timeout: 20_000 });
  await page.locator("#bzAskBar .yes").click();
  await page.getByText("Talk about it").click();
  await page.waitForFunction(() => /You'd like to talk about this question/.test(document.querySelector("#chatMessages")?.textContent || ""), null, { timeout: 15_000 }).catch(() => {});
  await page.waitForTimeout(600);
  await shot("talk-about-it");
  check(tag + "Talk opens with the question on screen", await page.evaluate(() => {
    const box = document.querySelector("#chatMessages");
    return !!box && box.checkVisibility() && /invoice template/.test(box.textContent) && /About your question/.test(document.querySelector("#chatInput").value);
  }));

  // ── Privacy and approvals ──
  await fresh({ asks: 2, calls: 12, lately: 8, checked: true }, "/buzzy/privacy");
  await page.waitForSelector("#paRules > li:nth-child(9)", { timeout: 20_000 });
  await page.waitForSelector("#paAsks .bzq-card");
  await page.locator("#paSafe button").click();   // what is fine unfolds, so that it is looked at too
  await page.waitForTimeout(600);
  await shot("page", true);
  for (const part of ["mode", "share", "asks", "rules", "safety", "did", "agents"]) {
    check(tag + `#${part} is drawn whole`, !(await faults(page, "#" + part)).length, await faults(page, "#" + part));
    check(tag + `#${part}: everything can be pressed`, !(await hittable(page, `#${part} :is(button, a, select, input)`)).length, await hittable(page, `#${part} :is(button, a, select, input)`));
  }
  // ── how far a standing yes goes, with the keyboard alone ──
  const pay = page.locator("#paRules > li", { hasText: "Pay Honey Drops" });
  check(tag + "on Ask me there is no box, only what Always yes would mean", !(await pay.locator(".pa-most").isVisible()) && /at most 100 Honey Drops in 30 days/.test(await pay.textContent()));
  await pay.locator('[data-rule="ask"]').focus();
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Enter");
  await pay.locator(".pa-most input").waitFor({ state: "visible" });
  for (let i = 0; i < 4 && !(await page.evaluate(() => document.activeElement?.closest(".pa-most"))); i += 1) await page.keyboard.press(await page.evaluate(() => {
    const box = [...document.querySelectorAll("#paRules .pa-most input")].find((n) => n.checkVisibility());
    return box.compareDocumentPosition(document.activeElement) & Node.DOCUMENT_POSITION_FOLLOWING ? "Shift+Tab" : "Tab";
  }));
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("60");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);
  check(tag + "Always yes shows the box, and a number typed there is saved", made.state.rules.spend_honey === "auto" && made.state.most.spend_honey === 60 && /Saved/.test(await pay.locator(".pa-note").textContent()), [made.state.rules, made.state.most]);
  await page.locator("#paUpTo").focus();
  await page.keyboard.press("End");
  await page.waitForTimeout(400);
  await pay.scrollIntoViewIfNeeded();
  await shot("page-most");
  check(tag + "all three boxes are drawn whole and can be pressed", (await page.locator("#paRules .pa-most:visible").count()) === 3 && !(await faults(page, "#rules")).length && !(await hittable(page, "#rules :is(button, input)")).length, [await faults(page, "#rules"), await hittable(page, "#rules :is(button, input)")]);
  await pay.locator(".pa-most input").fill("9999");
  await page.keyboard.press("Tab");
  check(tag + "one that can't be says what can", /from 1 to 500/.test(await pay.locator(".pa-note").textContent()) && !(await faults(page, "#rules")).length);

  check(tag + "the three modes are one row, Advocate in the middle", await page.evaluate(() => {
    const [a, b, c] = [...document.querySelectorAll("#paModes > button")].map((n) => n.getBoundingClientRect());
    return Math.abs(a.top - b.top) < 2 && Math.abs(b.top - c.top) < 2 && a.right <= b.left + 20 && b.right <= c.left + 20 && a.left < b.left && b.left < c.left;
  }));
  check(tag + "the six shares are one row", await page.evaluate(() => new Set([...document.querySelectorAll("#paShares > button")].map((n) => Math.round(n.getBoundingClientRect().top))).size === 1));
  // Generous, on BeeZilla's own AI: the fourth thing it is for.
  await page.locator('#paShares [data-share="20"]').click();
  await page.waitForSelector("#paPillars > div:nth-child(4)");
  await shot("page-generous");
  check(tag + "Generous is drawn whole, with who it helps", !(await faults(page, "#share")).length && (await page.locator("#paPillars > div").count()) === 4, await faults(page, "#share"));
  await page.locator('#paShares [data-share="0"]').click();
  await page.locator('#paModes [data-mode="open"]').click();
  await page.waitForTimeout(400);
  await shot("page-asks-open");
  check(tag + "0 shows its warning, Open its question", (await page.locator("#paWarn").isVisible()) && (await page.locator("#paOpenAsk").isVisible()));
  check(tag + "the question before Open is drawn whole", !(await faults(page, "#paOpenAsk")).length, await faults(page, "#paOpenAsk"));
  await page.locator("#mode h2").click();
  check(tag + "a press beside the question leaves it open", await page.locator("#paOpenAsk").isVisible());
  await page.keyboard.press("Escape");
  check(tag + "Esc closes it, and nothing was shared", !(await page.locator("#paOpenAsk").isVisible()) && made.state.mode === "advocate");
  // With an AI key of their own there is one more thing to say, or not.
  await fresh({ own: true, share: 10 }, "/buzzy/privacy");
  await page.waitForSelector("#paSizeRow:visible");
  await page.locator("#paSize").selectOption("small");
  await page.waitForTimeout(400);
  await shot("page-own-plan");
  check(tag + "the three things they may say about their AI are drawn whole", !(await faults(page, "#share")).length && !(await hittable(page, "#share select")).length, await faults(page, "#share"));
  check(tag + "a small plan is left alone, and it says so", (await page.locator("#paShareSays").textContent()).includes("leaves all of it to you"));
  await page.locator("#paName").fill("Claude Code on my laptop");
  await page.locator("#paMakeBtn").click();
  await page.waitForSelector("#paNew:visible");
  await page.waitForTimeout(300);
  await page.locator("#paKeys .pa-most input").fill("20");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(300);
  await shot("page-key");
  check(tag + "a key's own most can be set", made.state.keys[0].most === 20 && (await page.locator("#paKeys .pa-note").textContent()) === "Saved" && !(await hittable(page, "#paKeys :is(button, input)")).length, made.state.keys);
  check(tag + "a new key is drawn whole", !(await faults(page, "#agents")).length, await faults(page, "#agents"));

  // ── while Honey Drops are switched off ──
  await fresh({ honey: false }, "/buzzy/privacy");
  await page.waitForSelector("#paRules > li:nth-child(8)");
  await page.waitForTimeout(400);
  await page.locator("#paHoneySays").scrollIntoViewIfNeeded();
  await shot("page-honey-off");
  check(tag + "switched off: one plain sentence, and no line for paying", /switched off/.test(await page.locator("#paHoneySays").textContent()) && (await page.locator("#paRules > li").count()) === 8 && !(await faults(page, "#rules")).length);
  await fresh({}, "/buzzy/privacy");
  await page.waitForSelector("#paRules > li:nth-child(9)");

  // ── an address with a #part, and the row in the gear ──
  await page.goto("about:blank");
  await page.goto(origin + "/buzzy/privacy#rules", { waitUntil: "load" });
  await page.waitForSelector("#paRules > li:nth-child(9)");
  await page.waitForTimeout(1_500);
  const where = await page.evaluate(() => { const r = document.querySelector("#paRulesH").getBoundingClientRect(); return { top: r.top, under: document.querySelector("header.bz-chrome-head").getBoundingClientRect().bottom }; });
  check(tag + "#rules goes to that part, clear of the header", where.top >= where.under - 1 && where.top < height * 0.6, where);
  if (width < 640) check(tag + "on a phone the gear is in the top line, over none of the page", await page.evaluate(() => {
    const g = document.querySelector("#bzGear").getBoundingClientRect(), h = document.querySelector("header.bz-chrome-head").getBoundingClientRect(), f = [...document.querySelectorAll("header.bz-chrome-head :is(a, button)")].map((n) => n.getBoundingClientRect());
    return g.top >= 0 && g.bottom <= h.bottom + 1 && !f.some((r) => r.width && r.left < g.right - 1 && r.right > g.left + 1 && r.top < g.bottom - 1 && r.bottom > g.top + 1);
  }));
  await page.locator("#bzGear").click();
  const row = page.locator('#bzSettings a[href="/buzzy/privacy"]');
  await row.scrollIntoViewIfNeeded();
  await shot("gear");
  check(tag + "the gear has a row for it", await row.isVisible());

  check(tag + "no script stopped with an error", !errors.length, errors);
  await context.close();
}
await browser.close();
server.close();
console.log(failed ? `\n${failed} failed` : "\nall ok");
process.exit(failed ? 1 : 0);
