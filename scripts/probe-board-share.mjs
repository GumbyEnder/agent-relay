#!/usr/bin/env node
/**
 * The board's Share button, the people in a company, and the row of places with its More, in a real browser.
 *
 * A board can be shared by itself, from the board: by QR code or link, with one of the person's companies, or with
 * everyone, in Advocate as well as in Open (2026-12-23 and 25). And the row of places ends in a menu for what doesn't fit.
 *
 * It serves public/ from this checkout on a port of its own and answers the few APIs with made-up
 * data: no account, no database, no network. The server's own rules are in
 * scripts/test-sweep-board-sharing.ts and scripts/test-sweep-company-people.ts.
 *
 * env:   SHOTS            a folder for the screenshots (none are saved without it)
 *        PLAYWRIGHT_DIR   a folder whose node_modules holds playwright (default: this repo)
 * exit:  0 all checks passed, 1 a check failed, 2 it could not run
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon", ".json": "application/json", ".woff2": "font/woff2" };
let chromium;
try {
  ({ chromium } = createRequire(path.join(process.env.PLAYWRIGHT_DIR || ROOT, "noop.js"))("playwright"));
} catch (e) {
  console.error("probe-board-share: cannot load playwright (" + e.message + ").");
  process.exit(2);
}

// ── made-up answers ──
const way = (says, ask) => ({ on: false, since: "", can: true, says, ask });
let sharing;
const LINK = "/buzzy/join?company=ci_" + "a".repeat(40);
let inBread;
const fresh = () => ({
  ok: true, board: "talk", mode: "advocate", cards: 6, team: 0,
  world: way("Everyone signed in to BeeZilla can look at it and build on a copy.", "Everyone signed in to BeeZilla will see this board: 6 cards and 2 files (pictures, music, videos, 3D models), and what you add later. They can build on a copy. Your name is not shown. Your conversation stays private."),
  business: { ...way("", ""), can: false },
  link: way("Anyone with the link can read a copy of this board and its conversation.", ""),
  companies: [
    { ...way("The people in it can look at it and build on a copy.", "The people in Harbour Bread (4 people now, and anyone you add later) will see this board: 6 cards, and what you add later. They see it is yours. Your conversation stays private."), id: "co_bread000", name: "Harbour Bread", people: 4, waiting: 0 },
    { ...way("Nobody is in it yet. Add the people first.", ""), can: false, id: "co_choir000", name: "Church choir", people: 0, waiting: 0 },
  ],
});
const puts = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://probe");
  const json = (o, code = 200) => { res.statusCode = code; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
  if (u.pathname === "/api/auth/get-session") return json({ user: { id: "usr_probe", name: "QA Person", email: "qa@example.test" }, session: { id: "ses_probe" } });
  if (u.pathname === "/api/buzzy/privacy") return json({ ok: true, mode: "advocate", saved: true, openAvailable: true });
  if (u.pathname.startsWith("/api/buzzy/board-sharing/")) {
    if (req.method === "GET") return json(sharing);
    let text = "";
    req.on("data", (c) => { text += c; });
    req.on("end", () => {
      const b = JSON.parse(text || "{}");
      puts.push(b);
      for (const w of ["world", "business"]) if (b[w] !== undefined) sharing[w] = { ...sharing[w], on: b[w], since: b[w] ? "2026-12-23T12:00:00Z" : "" };
      if (b.company) sharing.companies = sharing.companies.map((c) => (c.id === b.company ? { ...c, on: b.on, since: b.on ? "2026-12-25T12:00:00Z" : "" } : c));
      json(sharing);
    });
    return undefined;
  }
  if (u.pathname === "/api/buzzy/companies") return json({ companies: sharing.companies.map((c) => ({ id: c.id, name: c.name, lines: [] })) });
  if (u.pathname === "/api/buzzy/company-people") return json({ ok: true, companies: [] });
  const one = /^\/api\/buzzy\/company-people\/(co_[a-z0-9]+)(\/cp_[a-f0-9]+)?$/.exec(u.pathname);
  if (one) {
    if (req.method === "DELETE") { inBread = inBread.filter((p) => "/" + p.id !== one[2]); return json({ ok: true }); }
    if (req.method === "GET") return json({ ok: true, company: { id: one[1], name: "" }, people: one[1] === "co_bread000" ? inBread : [], boards: [] });
    let text = "";
    req.on("data", (c) => { text += c; });
    req.on("end", () => {
      const person = { id: "cp_00000000000000ff", email: JSON.parse(text).email, name: "", joined: false, since: "2026-12-25T12:00:00Z", link: LINK };
      inBread.push(person);
      json({ ok: true, person, days: 7 }, 201);
    });
    return undefined;
  }
  if (u.pathname.startsWith("/api/buzzy/page-shares/preview")) return json({ ok: true, canShare: true, includes: [{ key: "board", label: "Your Idea Board", detail: "6 cards" }], notIncluded: ["your account details"], active: null });
  if (u.pathname.startsWith("/api/")) return json({ ok: true });
  let rel = u.pathname.replace(/^\/+/, "") || "buzzy/talk";
  if (!path.extname(rel)) rel += ".html";
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.statusCode = 404; return res.end("not found"); }
  const type = TYPES[path.extname(file)] || "application/octet-stream";
  let body = fs.readFileSync(file);
  if (type === "text/html") {
    // What pages.nitro.ts adds to every page: the shared script and its styles, before the LAST closing tag.
    let html = body.toString("utf8");
    const add = (tag, what) => { const at = html.lastIndexOf(tag); if (at > 0) html = html.slice(0, at) + what + html.slice(at); };
    if (!html.includes("/buzzy/nav.css")) add("</head>", '<link rel="stylesheet" href="/buzzy/nav.css" />');
    if (!html.includes("/buzzy/nav.js")) add("</body>", '<script src="/buzzy/nav.js" defer></script>');
    body = Buffer.from(html);
  }
  res.setHeader("content-type", type);
  return res.end(body);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

let failed = 0;
const check = (name, ok, more = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !more ? "" : " — " + (typeof more === "string" ? more : JSON.stringify(more))}`);
};
if (process.env.SHOTS) fs.mkdirSync(process.env.SHOTS, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, args: ["--no-sandbox"] });

for (const [width, height] of [[360, 780], [390, 844], [430, 932], [1024, 768], [1366, 900]]) {
  sharing = fresh();
  inBread = [{ id: "cp_0000000000000001", email: "ben@harbourbread.example", name: "Ben Baker", joined: true, since: "2026-12-20T12:00:00Z", link: "" }];
  puts.length = 0;
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**/*", (r) => (new URL(r.request().url()).origin === origin ? r.continue() : r.abort()));
  const shot = (name) => (process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, `${width}-${name}.png`) }) : null);
  const say = (t) => `[${width}] ${t}`;
  const sideways = () => page.evaluate(() => document.scrollingElement.scrollWidth - innerWidth);
  try {
    await page.goto(origin + "/buzzy/talk", { waitUntil: "load" });
    await page.waitForSelector("#bzPlaces[data-fit]");
    await page.waitForTimeout(700);

    // ── the row ──
    const row = () => page.evaluate(() => {
      const box = document.getElementById("bzPlaces").getBoundingClientRect();
      const pad = parseFloat(getComputedStyle(document.getElementById("bzPlaces")).paddingRight) || 0;
      const seen = [...document.querySelectorAll("#bzTabs > *, #bzPlaces .bz-places > *")].filter((n) => n.getClientRects().length)
        .map((n) => { const r = n.getBoundingClientRect(); return { t: n.textContent.trim(), l: r.left, r: r.right, mid: (r.top + r.bottom) / 2, h: r.height, size: parseFloat(getComputedStyle(n).fontSize) }; });
      return { seen, right: box.right - pad, more: document.querySelector(".bz-places-more").textContent.trim() };
    });
    let r = await row();
    const mids = r.seen.map((s) => s.mid);
    check(say("the places are one line"), Math.max(...mids) - Math.min(...mids) < 6, r.seen);
    check(say("nothing past the edge, nothing over its neighbour"), r.seen.every((s, i) => s.r <= r.right + 1 && (!i || s.l >= r.seen[i - 1].r - 1)), r);
    check(say("Inspiration first, then what fits, then Hive and More"), r.seen[0].t === "Inspiration" && r.seen.slice(-2).map((s) => s.t).join() === "Hive,More", r.seen.map((s) => s.t));
    check(say("words 16px or more"), r.seen.every((s) => s.size >= 16), r.seen);
    if (width < 700) check(say("44px for a finger"), r.seen.every((s) => s.h >= 43.5), r.seen);
    await page.locator("#bzPlaces").scrollIntoViewIfNeeded();
    await shot("row");

    await page.locator(".bz-places-more").click();
    const menu = page.locator(".bz-more-menu-own");
    await menu.waitFor();
    await page.waitForTimeout(150);
    const m = await menu.evaluate((n) => {
      const b = n.getBoundingClientRect();
      const items = [...n.querySelectorAll(".bz-more-list > *")];
      return { l: b.left, t: b.top, r: b.right, b: b.bottom, items: items.map((i) => i.textContent), tall: items.every((i) => i.getBoundingClientRect().height >= 44), left: new Set(items.map((i) => Math.round(i.getBoundingClientRect().left))).size,
        square: items.every((i) => getComputedStyle(i).clipPath === "none"), top: n.contains(document.elementFromPoint(b.left + 30, b.top + 70)) };
    });
    check(say("More is on the screen, on top"), m.l >= 0 && m.t >= 0 && m.r <= width && m.b <= height && m.top, m);
    check(say("a plain list, 44px a row"), m.items.includes("Sketch") && m.items.includes("Publish") && m.tall && m.square && m.left === 1, m);
    await shot("more");
    // On the page itself, not on whatever happens to be at some point of it (the agents' strip, a card).
    await page.evaluate(() => { for (const t of ["pointerdown", "mousedown", "pointerup", "mouseup", "click"]) document.body.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true })); });
    check(say("a press beside it leaves it open"), await menu.isVisible());
    await page.keyboard.press("Escape");
    check(say("Esc closes it"), (await menu.count()) === 0);

    // ── the board ──
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.locator(".ob-see-board").click();
    const share = page.locator("#obBoard .wb-share");
    await share.waitFor();
    await page.waitForTimeout(400);
    check(say("the privacy mode is not on the board"), !(await page.locator("#privacyBtn").isVisible()));
    const top = await page.evaluate(() => {
      const head = document.querySelector("#obBoard .wb-head").getBoundingClientRect();
      const all = ["#paperToggle", ".wb-share", ".wb-new", ".wb-sell-btn", ".wb-fold"].map((s) => { const e = document.querySelector("#obBoard " + s); const b = e.getBoundingClientRect(); return { s, l: b.left, r: b.right, t: b.top, b: b.bottom, spill: e.scrollWidth - e.clientWidth }; });
      const over = all.some((a, i) => all.slice(i + 1).some((b) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > 1 && Math.min(a.b, b.b) - Math.max(a.t, b.t) > 1));
      return { all, over, inside: all.every((a) => a.l >= head.left - 1 && a.r <= head.right + 1) };
    });
    check(say("the board's buttons stand apart, inside its top"), !top.over && top.inside, top);
    await shot("board");

    await share.click();
    const box = page.locator(".bsh-box");
    await page.locator(".bsh-way").first().waitFor();
    const win = await box.evaluate((n) => {
      const b = n.getBoundingClientRect();
      const parts = [...n.querySelectorAll("p, h2, h3, button, a")];
      return { l: b.left, r: b.right, spill: n.scrollWidth - n.clientWidth, small: parts.filter((p) => parseFloat(getComputedStyle(p).fontSize) < 16 && !p.matches("[data-bz-only]") /* a drawn sign: no letters to read */).map((p) => p.textContent), low: [...n.querySelectorAll("button")].filter((x) => x.getBoundingClientRect().height < 43.5).length, ways: [...n.querySelectorAll(".bsh-name")].map((h) => h.textContent) };
    });
    check(say("the QR code first, then each company by its name, then the world"), win.ways.join() === "By QR code or link,With Harbour Bread,With Church choir,With the world", win);
    check(say("the window fits, words 16px, buttons 44px"), win.l >= 0 && win.r <= width && win.spill <= 1 && !win.small.length && !win.low, win);
    await shot("share");
    await page.locator('[data-way="world"] .bsh-btn').click();
    check(say("it asks, and nothing was sent"), /Everyone signed in to BeeZilla will see this board/.test(await box.innerText()) && puts.length === 0);
    await shot("share-ask");
    await page.keyboard.press("Escape");
    check(say("Esc is Not now"), (await box.isVisible()) && /Off/.test(await page.locator('[data-way="world"]').innerText()) && puts.length === 0);
    const bread = '[data-way="company:co_bread000"]';
    await page.locator(bread + " .bsh-btn").click();
    await page.locator(".bsh-go", { hasText: "Yes, share it" }).click();
    await page.locator(bread + ".is-on").waitFor();
    check(say("yes shares it with that company, and it says since when and with how many"), /On since .*4 people/.test(await page.locator(bread).innerText()) && JSON.stringify(puts) === '[{"company":"co_bread000","on":true,"confirm":true}]', puts);
    await shot("shared");
    await page.mouse.click(3, height - 3);
    check(say("a press outside leaves it open"), await box.isVisible());
    await page.locator('[data-way="link"] .bsh-btn').click();
    await page.locator(".pshare-box").waitFor();
    check(say("QR code opens the window that was already there"), (await box.count()) === 0);
    await page.keyboard.press("Escape");

    // ── who is in a company ──
    await share.click();
    await page.locator('[data-way="company:co_choir000"] .bsh-btn', { hasText: "Add people" }).click();
    const co = page.locator("#bzCoWindow");
    await co.getByText("People in Church choir").waitFor();
    await co.getByText("Nobody is in it yet").waitFor();
    check(say("nobody in it yet: Share leads to adding them"), (await box.count()) === 0 && /Nobody is in it yet/.test(await co.innerText()), await co.innerText());
    check(say("looking who is in another company doesn't switch the one you work for"), (await page.evaluate(() => window.BZCompanies.activeId())) === "co_bread000" && (await co.locator(".bz-co-tab.is-on").innerText()).trim() === "Church choir");
    await co.locator(".bz-co-tab", { hasText: "Harbour Bread" }).click();
    await co.getByText("Ben Baker").waitFor();
    await co.locator('input[name="email"]').fill("new@harbourbread.example");
    await co.locator(".bz-co-person-form button").click();
    await co.locator(".bz-co-invite").waitFor();
    check(say("adding someone gives a link to hand them, and says no email went out"), (await co.locator(".bz-co-linkrow input").inputValue()) === origin + LINK && /BeeZilla sent no email/.test(await co.innerText()), await co.innerText());
    const seen = await co.evaluate((n) => {
      const b = n.getBoundingClientRect(), all = [...n.querySelectorAll(".bz-co-people button, .bz-co-people input")].map((x) => x.getBoundingClientRect());
      const pair = [".bz-co-person-form input", ".bz-co-person-form button"].map((q) => n.querySelector(q).getBoundingClientRect());
      return { l: b.left, r: b.right, t: b.top, b: b.bottom, spill: n.querySelector(".bz-co-win-body").scrollWidth - n.querySelector(".bz-co-win-body").clientWidth,
        out: all.filter((x) => x.left < b.left || x.right > b.right).length, level: pair[0].bottom <= pair[1].top || Math.abs(pair[0].height - pair[1].height) < 2,
        small: [...n.querySelectorAll(".bz-co-people p, .bz-co-people b, .bz-co-people label, .bz-co-who span")].filter((x) => parseFloat(getComputedStyle(x).fontSize) < 16).length, cut: getComputedStyle(n).clipPath.startsWith("polygon") };
    });
    check(say("the company window fits, its words are 16px, and its corners are cut"), seen.l >= 0 && seen.t >= 0 && seen.r <= width && seen.b <= height && seen.spill <= 1 && !seen.out && seen.level && !seen.small && seen.cut, seen);
    await shot("people");
    const rows = co.locator(".bz-co-persons li");
    await rows.filter({ hasText: "Ben Baker" }).getByRole("button", { name: "Remove" }).click();
    check(say("removing somebody asks first"), /They stop seeing what you share with Harbour Bread/.test(await co.innerText()) && inBread.length === 2, inBread);
    await co.getByRole("button", { name: "Yes, remove" }).click();
    await page.waitForFunction(() => !/Ben Baker/.test(document.getElementById("bzCoWindow").innerText));
    check(say("then they are out"), inBread.length === 1 && (await rows.count()) === 1, inBread);
    await page.mouse.click(width - 3, 3);
    check(say("a press outside leaves the company window open"), await co.isVisible());
    await page.evaluate(() => window.BZCompanies.openPeople(null, "co_elsewhere"));
    await co.getByText("That company isn't on your account any more.").waitFor();
    check(say("a company it doesn't know never opens another one in its place"), (await co.locator(".bz-co-people").count()) === 0, await co.innerText());
    await page.keyboard.press("Escape");
    check(say("Esc closes the company window"), !(await co.isVisible()));

    // ── folded: Share board is where the mode was; the mode is in Settings (24 December 2026) ──
    await page.locator(".wb-fold").click();
    check(say("folded, Share board is on the Talk bar and the mode is not"), (await page.locator("#talkShare").isVisible()) && !(await page.locator("#privacyBtn").isVisible()));
    await page.locator("#bzGear").click();
    await page.locator("#bzSettings #privacyBtn").click();
    check(say("in Settings, the mode's switch stands with one way to Privacy and approvals"), (await page.locator("#privacyPop").isVisible()) && (await page.locator('#bzSettings a[href="/buzzy/privacy"]').count()) === 1);
    await shot("mode");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    // ── a page that lives under More: named in the row, on that page too ──
    await page.goto(origin + "/buzzy/capabilities", { waitUntil: "load" });
    await page.waitForSelector("#bzPlaces[data-fit]");
    await page.waitForFunction(() => document.querySelector(".bz-places-more.on"));
    r = await row();
    check(say("on What BeeZilla can do, More says so and is lit"), r.more === "What BeeZilla can do" && r.seen.every((s) => s.r <= r.right + 1), r);
    await shot("on-a-page-under-more");
    // The mode's switch wears its own colours there too: that page doesn't load Talk's style sheets.
    await page.locator("#bzGear").click();
    await page.locator("#bzSettings #privacyBtn").click();
    const tones = await page.evaluate(() => ["lockdown", "advocate", "open"].map((m) => getComputedStyle(document.querySelector(`#bzSettings .pp-slider button[data-mode="${m}"]`)).getPropertyValue("--btn-tone").trim().toUpperCase()));
    check(say("in Settings the three modes keep their colours on every page"), tones.join() === "#FF8A80,#FFC107,#5FD38D", tones);
    await shot("mode-on-another-page");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    check(say("no sideways scroll"), (await sideways()) <= 1, await sideways());
    check(say("no errors on the page"), !errors.length, errors);
  } catch (e) {
    check(say("the walk went to its end"), false, String(e).slice(0, 300));
    await shot("stopped");
  }
  await page.close();
}
await browser.close();
server.close();
console.log(failed ? `\n${failed} failed` : "\nAll good");
process.exit(failed ? 1 : 0);
