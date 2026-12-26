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
    onRail: tab ? [...tab.querySelectorAll("img, .bz-co-mark")].map((el) => { const b = el.getBoundingClientRect(); return { what: el.tagName === "IMG" ? "face" : "company", l: +b.left.toFixed(1), r: +b.right.toFixed(1), w: +b.width.toFixed(1), h: +b.height.toFixed(1) }; }) : [],
    railWidth: parseFloat(html.getPropertyValue("--bz-phone-rail")) || 0,
    hits,
    htmlPaddingLeft: html.paddingLeft,
    placesLines: places ? new Set([...places.querySelectorAll("a, button")].filter((a) => a.getClientRects().length).map((a) => Math.round(a.getBoundingClientRect().top))).size : null,
    clientW: document.documentElement.clientWidth,
    scrollW: document.documentElement.scrollWidth,
    innerW: window.innerWidth,
  };
}

// Runs in the page, after measure(): the boxes that are position:fixed, so the page's
// padding-left does not move them. A minimised feedback pill is anchored in viewport
// coordinates and used to start at x=8..16 — under the rail (so did the old Hive window). This returns its box and the rail's right edge, so the caller can assert
// the one rule that matters: nothing fixed begins left of the lane.
function fixedBoxes() {
  const rail = document.querySelector("#bzAgentsTab");
  const rr = rail ? rail.getBoundingClientRect() : null;
  const box = (sel) => {
    const el = document.querySelector(sel);
    if (!el) return null;
    const cs = getComputedStyle(el);
    const b = el.getBoundingClientRect();
    if (cs.display === "none" || cs.visibility === "hidden" || b.width === 0 || b.height === 0) return null;
    return { l: +b.left.toFixed(1), r: +b.right.toFixed(1), t: +b.top.toFixed(1), b: +b.bottom.toFixed(1), w: +b.width.toFixed(1) };
  };
  return {
    rail: rr && rr.width > 0 ? { l: +rr.left.toFixed(1), r: +rr.right.toFixed(1) } : null,
    lane: parseFloat(getComputedStyle(document.documentElement).paddingLeft) || 0,
    feedback: box("#bzFeedback"),
    feedbackFolded: !!document.querySelector("#bzFeedback.min"),
    innerW: window.innerWidth,
    scrollW: document.documentElement.scrollWidth,
  };
}

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn(process.env.BZ_PROBE_EMAIL || `drawertab-${Date.now().toString(36)}@test.local`));
const cname = cookie.split("=")[0];
const cval = cookie.slice(cname.length + 1);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

// System Chrome if there is one (local runs), otherwise Playwright's own browser (CI runs
// `playwright install chromium` and has no /usr/bin/google-chrome). Pinning the system path
// unconditionally made this probe exit 2 on a runner, so the gate could never be wired.
const chromePath = process.env.CHROME_PATH || (existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : "");
const browser = await chromium.launch({
  headless: true,
  args: ["--no-sandbox"],
  ...(chromePath ? { executablePath: chromePath } : {}),
});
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
    // The face and the company both have to show, inside the rail: a second child once switched on the
    // buttons' label padding, which squeezed the face to nothing and widened the rail (2026-12-23).
    const face = rest.onRail.find((x) => x.what === "face");
    if (rest.tab.w !== rest.railWidth) fail(`${vp.w}x${vp.h} talk: the rail is ${rest.tab.w}px wide, not ${rest.railWidth}`);
    if (!face || face.w < 20 || rest.onRail.some((x) => x.w < 20 || x.h < 20 || x.l < -1 || x.r > rest.tab.w + 1)) fail(`${vp.w}x${vp.h} talk: something on the rail is squeezed or cut: ${JSON.stringify(rest.onRail)}`);
    else console.log(`  ok   on the rail: ${rest.onRail.map((x) => `${x.what} ${x.w}x${x.h}`).join(", ")}`);
    if (rest.hits.length) fail(`${vp.w}x${vp.h} talk at rest: ${rest.hits.map((h) => `"${h.text}" left=${h.left} overlap=${h.overlapX}`).join(", ")}`);
    else console.log(`  ok   0 text boxes under the handle at rest`);
    // It is the only way to the agents on a phone: BeeZilla's face shows at its top, and it can be pressed
    // there and all the way down (icon buttons are cut to hexagons, this one isn't).
    const pressed = await page.evaluate(() => {
      const tab = document.getElementById("bzAgentsTab"), i = tab.querySelector("img").getBoundingClientRect(), r = tab.getBoundingClientRect();
      const hit = (y) => tab.contains(document.elementFromPoint(r.left + r.width / 2, y));
      return { face: hit(i.top + i.height / 2), middle: hit(r.top + r.height / 2), low: hit(r.bottom - r.height / 5) };
    });
    if (!pressed.face || !pressed.middle || !pressed.low) fail(`${vp.w}x${vp.h} talk: the handle is cut off: ${JSON.stringify(pressed)}`);
    else console.log("  ok   the handle shows BeeZilla's face and can be pressed there and all the way down");
    // The handle is fixed over long content: three scroll positions, same rule.
    for (const y of [320, 900, 1800]) {
      await page.evaluate((top) => window.scrollTo(0, top), y);
      await page.waitForTimeout(250);
      const sc = await page.evaluate(measure);
      const at = await page.evaluate(() => Math.round(window.scrollY));
      if (sc.hits.length) fail(`${vp.w}x${vp.h} talk at scrollY ${at}: ${sc.hits.map((h) => `"${h.text}" left=${h.left}`).join(", ")}`);
    }
    console.log(`  ok   0 text boxes under the handle at 3 scroll positions`);
    // Fixed boxes are not moved by the page's lane, so each has to carry it itself.
    // Feedback is closed on a fresh sign-in, which is why the first gate never saw the
    // folded pill painting over the bottom of the rail: open it, fold it, measure it.
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.evaluate(() => document.querySelector("#bzChrome button.bz-ask")?.click());
    await page.waitForSelector("#bzFeedback.open", { timeout: 5000 });
    await page.evaluate(() => document.querySelector("#bzFeedback .bz-panel-min")?.click());
    await page.waitForTimeout(200);
    const fb = await page.evaluate(fixedBoxes);
    if (!fb.feedback || !fb.feedbackFolded) fail(`${vp.w}x${vp.h} talk: the feedback panel did not open folded (open=${!!fb.feedback} min=${fb.feedbackFolded})`);
    else if (fb.feedback.l < fb.rail.r) fail(`${vp.w}x${vp.h} talk: the folded feedback pill starts at ${fb.feedback.l}, under the rail (right edge ${fb.rail.r})`);
    else console.log(`  ok   folded feedback pill starts at ${fb.feedback.l}, clear of the rail (${fb.rail.r})`);
    if (fb.scrollW !== fb.innerW) fail(`${vp.w}x${vp.h} talk: the feedback pill widens the page (${fb.scrollW} > ${fb.innerW})`);
    await page.evaluate(() => document.querySelector("#bzFeedback .bz-panel-tools button:last-child")?.click());
    await page.waitForTimeout(150);

    // The agent panel is a phone-only overlay over the page. The folded feedback pill is a
    // fixed box in the bottom corner; with the panel open it either stacks on the panel or,
    // measured on 1de0364, sits at left 388 on a 360 viewport — off-screen, so unreachable
    // and useless. Product call (11204): hide the pill while the panel is open, do not stack
    // it on the full-width panel. Assert the pill is not rendered in that state.
    await page.evaluate(() => document.querySelector("#bzChrome button.bz-ask")?.click());
    await page.waitForSelector("#bzFeedback.open", { timeout: 5000 });
    await page.evaluate(() => document.querySelector("#bzFeedback .bz-panel-min")?.click());
    await page.waitForTimeout(200);
    await page.evaluate(() => document.querySelector("#bzAgentsTab")?.click());
    await page.waitForTimeout(300);
    const drawer = await page.evaluate(() => {
      const el = document.querySelector("#bzFeedback.min");
      const b = el ? el.getBoundingClientRect() : null;
      const cs = el ? getComputedStyle(el) : null;
      return {
        open: document.documentElement.classList.contains("bz-agents-drawer"),
        present: !!el,
        display: cs ? cs.display : null,
        w: b ? +b.width.toFixed(1) : 0,
        l: b ? +b.left.toFixed(1) : null,
        r: b ? +b.right.toFixed(1) : null,
        innerW: window.innerWidth,
        scrollW: document.documentElement.scrollWidth,
      };
    });
    if (!drawer.open) fail(`${vp.w}x${vp.h} talk: the agent panel did not open`);
    else if (!drawer.present) fail(`${vp.w}x${vp.h} talk: the folded feedback pill is absent before the panel opens — cannot prove it hides`);
    else if (drawer.display !== "none" && drawer.w > 0) {
      fail(`${vp.w}x${vp.h} talk: the folded feedback pill is still rendered under the open agent panel (display ${drawer.display}, box ${drawer.l}..${drawer.r} of ${drawer.innerW})`);
    } else console.log(`  ok   folded feedback pill hidden while the agent panel is open (display ${drawer.display})`);
    if (drawer.scrollW !== drawer.innerW) fail(`${vp.w}x${vp.h} talk: the open agent panel widens the page (${drawer.scrollW} > ${drawer.innerW})`);
    await page.evaluate(() => document.querySelector("#bzAgents .bzag-close")?.click());
    await page.waitForTimeout(250);
    const back = await page.evaluate(() => {
      const el = document.querySelector("#bzFeedback.min");
      const b = el ? el.getBoundingClientRect() : null;
      return { present: !!el, display: el ? getComputedStyle(el).display : null, l: b ? +b.left.toFixed(1) : null };
    });
    if (!back.present || back.display === "none") fail(`${vp.w}x${vp.h} talk: the folded pill did not come back when the panel closed (present=${back.present} display=${back.display})`);
    else console.log(`  ok   folded pill comes back at left ${back.l} when the panel closes`);
    await page.evaluate(() => document.querySelector("#bzFeedback .bz-panel-tools button:last-child")?.click());
    await page.waitForTimeout(150);

    if (SHOTS) await page.screenshot({ path: `${SHOTS}/talk${vp.w}.png` });

    // A window that opens from the page's bar reaches to the left edge of a phone, so it lies over the
    // rail. As a solid strip above the bar the rail hid the left of the Privacy window (2026-12-23). Share
    // board is that window now: the privacy button moved into the gear (24 December 2026).
    await page.evaluate(() => document.querySelector("#talkShare")?.click());
    await page.waitForSelector(".bsh-box", { timeout: 5000 });
    await page.waitForTimeout(300);
    // On the smallest phone the window is taller than the screen and its backdrop scrolls, so each height is
    // looked at where it can be seen: the top and the middle first, then the end.
    const pop = await page.evaluate(() => {
      const p = document.querySelector(".bsh-box"), back = p.closest(".bsh-back");
      const on = (x, y) => { const e = document.elementFromPoint(x, y); return !!e && p.contains(e); };
      const edges = (yOf) => { const b = p.getBoundingClientRect(), y = yOf(b); return on(b.left + 8, y) && on(b.right - 8, y); };   // 8px in: two corners are cut by 14
      back.scrollTop = 0;
      const upper = edges((b) => b.top + 8) && edges((b) => (b.top + b.bottom) / 2);
      back.scrollTop = back.scrollHeight;
      const b = p.getBoundingClientRect();
      return { l: +b.left.toFixed(1), r: +b.right.toFixed(1), whole: upper && edges((e) => e.bottom - 8) };
    });
    if (!pop.whole) fail(`${vp.w}x${vp.h} talk: something covers an edge of the open Share window (${pop.l}..${pop.r})`);
    else console.log(`  ok   the Share window (${pop.l}..${pop.r}) lies over the rail, whole`);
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
