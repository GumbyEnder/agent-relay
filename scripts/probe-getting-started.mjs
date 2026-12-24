// Getting started in a real browser (issue #874): the page as a person sees it, on every width, with
// made-up answers from a small server inside this script. It checks what a picture can't prove by itself:
// nothing is cut off or scrolls sideways, every button is 44px or taller, everything to read is 16px or
// more, and the connected arrow buttons really lie in each other. Then the download page's four pages.
//
// usage: node scripts/probe-getting-started.mjs      (SHOTS=<folder> saves a picture of every step;
//        BZ_PROBE_CDP=<DevTools URL> to reuse a browser)
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const root = path.resolve(import.meta.dirname, "..", "public");
const shots = process.env.SHOTS || "";
if (shots) mkdirSync(shots, { recursive: true });
const failures = [];
const check = (name, ok, more = "") => { console.log(`${ok ? "ok   " : "FAIL "}${name}${!ok && more ? " — " + more : ""}`); if (!ok) failures.push(name); };

// ── a made-up account ────────────────────────────────────────────────────
const STEPS = [["welcome", "Welcome"], ["privacy", "Privacy"], ["control", "You decide"], ["ai", "Your AI"], ["mode", "Mode"], ["share", "AI use"], ["hive", "The Hive"]];
const NAMES = { 0: "Off", 3: "Basic", 7: "Significant", 10: "Very significant", 15: "Complex work", 20: "Generous" };
const CHOICES = Object.entries(NAMES).map(([share, name]) => ({
  share: Number(share), name, says: share === "0" ? "BeeZilla answers what you say in the moment, and does nothing by itself." : "For long, complicated work, and for earning as much as you can from what you're good at.",
  ...(share === "20" ? { says: "As much for you as at 15, and the other quarter helps new people get started with BeeZilla. Thank you." } : {}),
  ...(share === "0" ? { warning: "At 0 BeeZilla isn't an agent that works for you behind the scenes. That probably makes it no better than any other AI agent out there." } : {}),
}));
const PILLARS = [["Efficiency", "Better results for less: BeeZilla looks for better ways to do what you already do."], ["Security", "With your yes, it checks that your set-up is safe and up to date."], ["Opportunity", "It finds people who can use what you're good at, for honey or in exchange."]].map(([name, says]) => ({ id: name.toLowerCase(), name, says }));
let me = {};
const fresh = () => { me = { step: "welcome", mode: "advocate", saved: false, share: 0, chosen: false }; };
fresh();
function api(method, p, body) {
  if (p === "/api/buzzy/getting-started") {
    if (body.step) me.step = body.step;
    return { ok: true, step: me.step, done: !!body.done, first: false, here: "website", ai: { ready: true, own: false, ends: null }, honey: body.done ? { given: 100, balance: 100 } : null,
      steps: STEPS.map(([id, name]) => ({ id, name, asks: [{ q: "Do I have to do all of this now?", a: "No. Press “Skip for now” and start talking." }, { q: "Is Lockdown completely private?", a: "Nearly. What you write still goes to the AI company that answers you." }] })) };
  }
  if (p === "/api/buzzy/getting-started/say") return /lockdown/i.test(body.words) ? { ok: true, choice: { do: "mode", pick: "lockdown" }, says: "Lockdown it is.", answer: null } : { ok: true, choice: null, says: "", answer: "Nearly. What you write still goes to the AI company that answers you." };
  if (p === "/api/buzzy/privacy") { if (method === "PUT") { me.mode = body.mode; me.saved = true; } return { ok: true, mode: me.mode, saved: me.saved, openAvailable: true, confirm: "Everyone signed in to BeeZilla will be able to see your boards and the pictures, music and 3D models on them, build on them, and send you changes. Nothing of yours changes unless you accept it. Leave Open any time and sharing stops at once." }; }
  if (p === "/api/buzzy/advocate") { if (method === "PUT") { me.share = body.share; me.chosen = true; } return { ok: true, share: me.share, chosen: me.chosen, choices: CHOICES, pillars: PILLARS }; }
  if (p === "/api/buzzy/ai-key") return { ok: true, key: { saved: false }, providers: [{ id: "openrouter", label: "OpenRouter" }, { id: "openai", label: "OpenAI" }] };
  if (p === "/api/auth/get-session") return { session: { id: "s" }, user: { id: "u", name: "Robin Example", email: "robin@example.com" } };
  if (p === "/api/buzzy/desktop-release") return { ok: true, version: "1.2.3", url: "/file/BeeZilla-Setup.exe", fileName: "BeeZilla-Setup.exe", size: 98765432, fetchedAt: "2026-12-24T00:00:00Z" };
  return null;
}
const TYPES = { ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".webp": "image/webp", ".svg": "image/svg+xml", ".html": "text/html; charset=utf-8" };
const server = createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname;
  if (p.startsWith("/api/")) {
    let text = "";
    for await (const c of req) text += c;
    let body = {};
    try { body = text ? JSON.parse(text) : {}; } catch { /* an upload */ }
    const out = api(req.method, p, body);
    res.writeHead(out ? 200 : 404, { "content-type": "application/json" });
    return res.end(JSON.stringify(out ?? { ok: false, error: "Not found" }));
  }
  if (p.startsWith("/file/")) { res.writeHead(200, { "content-disposition": "attachment", "content-type": "application/octet-stream" }); return res.end("x"); }
  // As pages.nitro.ts serves them: the page's name without .html, with nav.js added.
  let file = path.join(root, path.normalize(p));
  const page = !path.extname(file);
  if (page) file += ".html";
  if (!file.startsWith(root) || !existsSync(file)) { res.writeHead(404); return res.end("no"); }
  let data = readFileSync(file);
  if (page) { const t = data.toString("utf8"); const at = t.lastIndexOf("</body>"); data = t.includes("/buzzy/nav.js") ? t : t.slice(0, at) + '<script src="/buzzy/nav.js" defer></script>' + t.slice(at); }
  res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
  res.end(data);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = process.env.BZ_PROBE_CDP ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP) : await chromium.launch({ args: ["--no-sandbox"] });

/** What is wrong with what is on screen, in words. Empty when nothing is. */
const faults = (page, box) => page.evaluate((sel) => {
  const out = [], root = document.querySelector(sel), wide = document.documentElement.clientWidth;
  const shown = (n) => n.getClientRects().length && getComputedStyle(n).visibility !== "hidden";
  if (document.documentElement.scrollWidth > wide + 1) out.push(`the page scrolls sideways (${document.documentElement.scrollWidth} on ${wide})`);
  for (const n of root.querySelectorAll("*")) {
    if (!shown(n) || n.closest("svg")) continue;
    const r = n.getBoundingClientRect(), what = `${n.tagName.toLowerCase()}.${n.className} “${(n.textContent || "").trim().slice(0, 30)}”`;
    if (r.left < -1 || r.right > wide + 1) out.push(`${what} is cut off (${Math.round(r.left)} to ${Math.round(r.right)})`);
    if (/^(BUTTON|A|INPUT|SELECT)$/.test(n.tagName) && !n.closest(".gs-field") && r.height < 43.5) out.push(`${what} is ${Math.round(r.height)}px tall`);
    const own = [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim());
    if (own && parseFloat(getComputedStyle(n).fontSize) < 16) out.push(`${what} is ${getComputedStyle(n).fontSize}`);
    if (own && n.tagName === "BUTTON" && n.scrollWidth > n.clientWidth + 1) out.push(`${what} doesn't fit its button`);
  }
  // Connected parts: the same row lies in each other, by the depth of the point less the gap between.
  for (const row of root.querySelectorAll(".bz-chain")) {
    const cs = getComputedStyle(row), tip = parseFloat(cs.getPropertyValue("--bz-chain-tip")), gap = parseFloat(cs.getPropertyValue("--bz-chain-gap"));
    const parts = [...row.children].map((n) => ({ n, r: n.getBoundingClientRect() }));
    // The last corner is the middle of the left side: at the edge it points outward, further in it is an indent.
    const outward = (n) => /,\s*0(px|%)? 50%\)$/.test(getComputedStyle(n).clipPath), upright = parts.length > 1 && getComputedStyle(row).flexDirection === "column";
    if (!outward(row.firstElementChild)) out.push(`${row.className}: the row doesn't start with a point outward`);
    if (Math.abs(parts[0].r.left - row.getBoundingClientRect().left) > 1) out.push(`${row.className}: the row's point isn't at its edge`);
    parts.forEach((p, i) => {
      if (!i) return;
      if (outward(p.n) !== upright) out.push(`${row.className}: part ${i + 1} ${upright ? "stands alone and has an indent" : "has no indent"}`);
      if (upright && Math.abs(p.r.left - parts[0].r.left) > 1) out.push(`${row.className}: part ${i + 1} is out of line`);
      const was = parts[i - 1].r;
      if (Math.abs(was.top - p.r.top) < 2 && Math.abs(was.right - p.r.left - (tip - gap)) > 1.5) out.push(`${row.className}: parts ${i} and ${i + 1} overlap by ${Math.round(was.right - p.r.left)}, not ${tip - gap}`);
    });
  }
  return out;
}, box);
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, name + ".png"), fullPage: true }); };

for (const [w, h] of [[320, 640], [360, 780], [390, 844], [430, 932], [1100, 800], [1280, 800], [1366, 900]]) {
  fresh();
  const context = await browser.newContext({ viewport: { width: w, height: h }, reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(origin + "/buzzy/getting-started");
  const look = async (name) => { await page.waitForTimeout(350); const bad = [...await faults(page, "#bzStart"), ...await page.evaluate(() => [...document.querySelectorAll(".gs-steps > button")].filter((b) => b.getBoundingClientRect().width < 35.5).map((b) => `step ${b.title} is ${Math.round(b.getBoundingClientRect().width)}px wide`))]; check(`${w}: ${name}`, !bad.length, bad.slice(0, 6).join("; ")); await shot(page, `${w}-${name}`); };
  await page.waitForSelector(".gs-steps button");
  // nav.js brings shapes.css; the arrows are only arrows once it is there.
  await page.waitForFunction(() => getComputedStyle(document.querySelector(".gs-steps")).display === "flex" && getComputedStyle(document.querySelector(".gs-steps > :last-child")).clipPath !== "none");
  check(`${w}: the rest of the site waits`, await page.evaluate(() => ["#bzHead", "#bzGear", "#bzAgents"].every((s) => { const n = document.querySelector(s); return !n || !n.getClientRects().length; })));
  const next = () => page.click("#bzStart .gs-step > .gs-foot .gs-go");
  await look("1-welcome"); await next();
  await look("2-privacy"); await next();
  await look("3-you-decide"); await next();
  await look("4-your-ai");
  await page.click("text=My own AI account"); await page.waitForSelector(".gs-key select");
  await look("4b-own-key"); await page.click(".gs-key .gs-side"); await next();
  await look("5-mode");
  check(`${w}: the big button says that one has to be picked`, (await page.innerText("#bzStart .gs-step > .gs-foot .gs-go")) === "Pick one");
  await next();
  await look("5a-mode-first");
  check(`${w}: and going on without one stays, with the reminder in sight`, await page.evaluate(() => { const r = document.querySelector(".gs-bad")?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom < innerHeight; }));
  if (w > 760) check(`${w}: no mode's name reaches into the point beside it`, await page.evaluate(() => [...document.querySelectorAll(".gs-modes > button")].every((b) => { const r = document.createRange(); r.selectNodeContents(b.querySelector("b")); return r.getBoundingClientRect().right <= b.getBoundingClientRect().right - 26; })));
  check(`${w}: the steps are one row`, await page.evaluate(() => new Set([...document.querySelectorAll(".gs-steps > *")].map((n) => Math.round(n.getBoundingClientRect().top))).size === 1));
  await page.click('.gs-modes [data-mode="open"]');
  await look("5b-open-asks");
  check(`${w}: Open changed nothing yet`, me.saved === false);
  await page.keyboard.press("Escape");
  await page.fill(".gs-field input", "put me on lockdown"); await page.press(".gs-field input", "Enter");
  await page.waitForSelector('.gs-modes [data-mode="lockdown"][aria-pressed="true"]');
  await look("5c-lockdown-said");
  check(`${w}: the tick doesn't lie on the mode's name`, await page.evaluate(() => { const b = document.querySelector('.gs-modes [aria-pressed="true"]'), r = document.createRange(); r.selectNodeContents(b.querySelector("b")); const n = r.getBoundingClientRect(), t = b.querySelector(".gs-tick").getBoundingClientRect(); return t.left >= n.right || t.bottom <= n.top || t.top >= n.bottom; }));
  await page.focus('.gs-modes [data-mode="advocate"]'); await page.keyboard.press("Enter");
  await next();
  await look("6-ai-use");
  await page.click('.gs-shares button:has-text("0%") >> nth=0');
  await look("6b-ai-use-0"); await next();
  await look("7-the-hive"); await next();
  await page.waitForSelector("a.gs-go");
  await look("8-done");
  check(`${w}: the end leads to Talk`, (await page.getAttribute("a.gs-go", "href")) === "/buzzy/talk");
  check(`${w}: no errors on the page`, !errors.length, errors.join("; "));

  await page.goto(origin + "/buzzy/download");
  await page.waitForSelector("#dl[data-starts-download]");
  check(`${w}: download: the pages wait for a press`, !(await page.isVisible("#meanwhile")));
  await Promise.all([page.waitForEvent("download"), page.click("#dl")]);
  for (const name of ["d1", "d2", "d3", "d4"]) {
    await page.waitForTimeout(350);
    const bad = await faults(page, "#meanwhile");
    check(`${w}: download: ${name}`, !bad.length, bad.slice(0, 6).join("; "));
    await shot(page, `${w}-download-${name}`);
    await page.click("#philosophy .gs-go");
  }
  check(`${w}: download: Done closes them`, !(await page.isVisible("#meanwhile")));
  await context.close();
}

await browser.close();
server.close();
console.log(failures.length ? `\n${failures.length} failed` : "\nall passed");
process.exit(failures.length ? 1 : 0);
