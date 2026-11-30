#!/usr/bin/env node
// The phone drawer handle vs the page's text: the lane gate.
//
// Residual from the signed-in QA of 1de0364 (FINDINGS-462): on Talk at 360/390/430 a
// sliver of the collapsed Zilla-agents drawer covered the first glyph of a Places label
// or of body copy — "Sketch" read "ketch". Measured before the fix, the same handle
// covered text on Library, Sketch, Studio, Capabilities, Experts, Recipes, Wallet and
// Download too (those pages start text at x=0..20), so this gate sweeps the shared
// pages, not only the one the finding named.
//
// The rule it enforces: no visible text box may intersect the handle's box, at rest and
// at scroll. The handle is the collapsed strip's rail and the page is inset past it
// (agents.css, ≤700px); on desktop the handle does not exist and the 72px strip lane
// must be unchanged.
//
// usage: node scripts/probe-drawer-tab.mjs [origin]
//   ORIGIN defaults to http://127.0.0.1:8183. Needs a built server, because it signs
//   in through the dev mail log (BZ_MAIL_LOG overrides .data/outbound-mail.jsonl).
//   BZ_PROBE_SHOTS=<folder> keeps a screenshot per width.
// exit 0 = clean, 1 = a text/handle intersection or a broken desktop guard, 2 = no run.
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("playwright is not installed in this checkout — run `npm ci` first");
  process.exit(2);
}

const ORIGIN = (process.argv[2] || process.env.ORIGIN || "http://127.0.0.1:8183").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
const PHONES = [
  { w: 360, h: 640 },
  { w: 390, h: 664 },
  { w: 430, h: 932 },
];
const DESKTOP = { w: 1280, h: 800 };
// The pages that carry the shared chrome; Talk is measured on its own at phone heights.
const PAGES = ["library", "sketch", "studio", "capabilities", "memory", "experts", "recipes", "wallet", "download", "orchestrate"];

async function devSignIn(email) {
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status} ${await res.text()}`);
  const log = resolve(MAIL_LOG);
  for (let i = 0; i < 60; i++) {
    if (existsSync(log)) {
      for (const line of readFileSync(log, "utf8").trim().split("\n").reverse()) {
        let mail;
        try { mail = JSON.parse(line); } catch { continue; }
        if (mail.to !== email) continue;
        const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
        const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
        if (cookie) return cookie;
      }
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail for ${email} in ${log}`);
}

// Runs in the page. Every visible text box that intersects the handle's box, plus the
// boxes the verdict is made from, so a reviewer can re-derive it without trusting PASS.
function measure() {
  const tab = document.querySelector("#bzAgentsTab");
  const tr = tab ? tab.getBoundingClientRect() : null;
  const visible = (cs, b) => cs.display !== "none" && cs.visibility !== "hidden" && b.width > 0 && b.height > 0;
  const hits = [];
  const seen = new Set();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let n;
  while ((n = walk.nextNode())) {
    const text = (n.textContent || "").trim();
    if (!text) continue;
    const el = n.parentElement;
    if (!el || seen.has(el)) continue;
    seen.add(el);
    if (tab && tab.contains(el)) continue;
    const cs = getComputedStyle(el);
    const b = el.getBoundingClientRect();
    if (!visible(cs, b) || !tr) continue;
    const ox = Math.min(tr.right, b.right) - Math.max(tr.left, b.left);
    const oy = Math.min(tr.bottom, b.bottom) - Math.max(tr.top, b.top);
    if (ox > 0 && oy > 0) hits.push({ tag: el.tagName.toLowerCase(), id: el.id || "", cls: String(el.className || "").slice(0, 32), text: text.slice(0, 36), left: +b.left.toFixed(1), overlapX: +ox.toFixed(1) });
  }
  const html = getComputedStyle(document.documentElement);
  const places = document.querySelector("#bzPlaces");
  return {
    tab: tr ? { l: +tr.left.toFixed(1), t: +tr.top.toFixed(1), w: +tr.width.toFixed(1), h: +tr.height.toFixed(1), display: getComputedStyle(tab).display } : null,
    hits,
    htmlPaddingLeft: html.paddingLeft,
    placesLines: places ? new Set([...places.querySelectorAll("a")].map((a) => Math.round(a.getBoundingClientRect().top))).size : null,
    clientW: document.documentElement.clientWidth,
    scrollW: document.documentElement.scrollWidth,
    innerW: window.innerWidth,
  };
}

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn(process.env.BZ_PROBE_EMAIL || `drawertab-${Date.now().toString(36)}@test.local`));
const cname = cookie.split("=")[0];
const cval = cookie.slice(cname.length + 1);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", args: ["--no-sandbox"] });
let failures = 0;
const fail = (msg) => { failures += 1; console.error(`  FAIL ${msg}`); };

async function openPage(w, h, path) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2 });
  await ctx.addCookies([{ name: cname, value: cval, domain: new URL(ORIGIN).hostname, path: "/" }]);
  const page = await ctx.newPage();
  await page.route("**/fonts.(googleapis|gstatic).com/**", (r) => r.abort());
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded", timeout: 25000 });
  await page.waitForSelector("#bzHead", { timeout: 20000 }).catch(() => {});
  // The head grows ~47px after first paint (buzzy-ops mobile-probe): measure it settled.
  await page.waitForTimeout(3500);
  await page.evaluate(() => { document.documentElement.style.scrollBehavior = "auto"; });
  return { ctx, page };
}

try {
  for (const vp of PHONES) {
    const { ctx, page } = await openPage(vp.w, vp.h, "/buzzy/talk");
    const rest = await page.evaluate(measure);
    const net = rest.clientW === rest.innerW && rest.scrollW === rest.innerW;
    console.log(`${vp.w}x${vp.h} talk  handle ${rest.tab.l},${rest.tab.t} ${rest.tab.w}x${rest.tab.h} · html padding-left ${rest.htmlPaddingLeft} · places ${rest.placesLines} lines · ${rest.clientW}/${rest.scrollW}/${rest.innerW}`);
    if (!net) fail(`${vp.w}x${vp.h} talk: page is not the viewport width`);
    if (rest.hits.length) fail(`${vp.w}x${vp.h} talk at rest: ${rest.hits.map((h) => `"${h.text}" left=${h.left} overlap=${h.overlapX}`).join(", ")}`);
    else console.log(`  ok   0 text boxes under the handle at rest`);
    // The handle is fixed over long content: three scroll positions, same rule.
    for (const y of [320, 900, 1800]) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      await page.waitForTimeout(250);
      const sc = await page.evaluate(measure);
      const at = await page.evaluate(() => Math.round(window.scrollY));
      if (sc.hits.length) fail(`${vp.w}x${vp.h} talk at scrollY ${at}: ${sc.hits.map((h) => `"${h.text}" left=${h.left}`).join(", ")}`);
    }
    console.log(`  ok   0 text boxes under the handle at 3 scroll positions`);
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/talk${vp.w}.png` });
    await ctx.close();
  }

  // The same handle sits on every shared page; the finding named Talk, the bug did not.
  for (const w of [360, 390, 430]) {
    for (const p of PAGES) {
      const { ctx, page } = await openPage(w, 800, `/buzzy/${p}`);
      const r = await page.evaluate(measure);
      if (r.htmlPaddingLeft !== "40px") fail(`${w} ${p}: html padding-left ${r.htmlPaddingLeft}, want 40px (the lane)`);
      if (r.clientW !== r.innerW || r.scrollW !== r.innerW) fail(`${w} ${p}: page ${r.clientW}/${r.scrollW} != viewport ${r.innerW}`);
      if (r.hits.length) fail(`${w} ${p}: ${r.hits.map((h) => `"${h.text}" left=${h.left} overlap=${h.overlapX}`).join(", ")}`);
      await ctx.close();
    }
    console.log(`${w} ${PAGES.length} shared pages: lane 40px, zero text under the handle`);
  }

  // Desktop: the handle does not exist and the 72px strip lane is untouched.
  const { ctx, page } = await openPage(DESKTOP.w, DESKTOP.h, "/buzzy/talk");
  const d = await page.evaluate(measure);
  console.log(`1280x800 talk  handle ${d.tab ? `${d.tab.display} ${d.tab.w}x${d.tab.h}` : "absent"} · html padding-left ${d.htmlPaddingLeft} · ${d.clientW}/${d.scrollW}/${d.innerW}`);
  if (d.tab && d.tab.display !== "none") fail(`1280: the phone handle is visible (${d.tab.display})`);
  if (d.htmlPaddingLeft !== "72px") fail(`1280: html padding-left ${d.htmlPaddingLeft}, want 72px (the strip)`);
  if (d.hits.length) fail(`1280: ${d.hits.length} text boxes under a handle that should not exist`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/talk1280.png` });
  await ctx.close();
} catch (err) {
  console.error(err);
  await browser.close();
  process.exit(2);
}
await browser.close();
console.log(failures === 0 ? "\nPASS — the drawer handle covers no text at any width; desktop untouched" : `\nFAIL — ${failures} check(s)`);
process.exit(failures === 0 ? 0 : 1);
