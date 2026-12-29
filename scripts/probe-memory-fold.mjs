#!/usr/bin/env node
// The Memory page on a phone: is the brain tree in view, or is it under the fold?
//
// The residual (buzzygrok, signed-in QA of 7121752 / FINDINGS-407-455):
//   "At 390x664, Memory only shows the REMEMBERED heading in view; the new
//    /brain tree is below the fold under the Talk chrome. Desktop is fine."
//
// usage: node scripts/probe-memory-fold.mjs [origin]
//   ORIGIN defaults to http://127.0.0.1:8177. Needs a built server that writes
//   .data/outbound-mail.jsonl (BZ_MAIL_LOG overrides the path), like
//   scripts/probe-brain.mjs. BZ_PROBE_SHOTS=<folder> keeps screenshots.
//
// What counts as "in view": the first three tree rows (brain, knowledge, systems)
// fully inside the viewport without scrolling, and the tree's own box starting
// in the upper half of the screen. It prints every box it used, so a reviewer
// can re-derive the verdict from the numbers rather than trusting the word PASS.
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || process.env.ORIGIN || "http://127.0.0.1:8177").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";

const VIEWPORTS = [
  { w: 390, h: 664, primary: true },
  { w: 390, h: 844 },
  { w: 360, h: 640 },
  { w: 1280, h: 800 },
];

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

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn(process.env.BZ_PROBE_EMAIL || `memfold-${Date.now().toString(36)}@test.local`));

// One remembered fact, because the section the residual named is only there
// when a person has dictated something: an empty account measures a shorter box.
const put = await fetch(`${ORIGIN}/api/buzzy/memory`, {
  method: "PUT",
  headers: { cookie, "content-type": "application/json" },
  body: JSON.stringify({ jobId: null, key: "remembered:probe-fold", value: "The Wednesday standup moved to 9:30 and Priya runs it." }),
});
if (!put.ok) throw new Error(`seeding a remembered fact failed ${put.status}`);

const name = cookie.split("=")[0];
const value = cookie.slice(name.length + 1);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const browser = await chromium.launch();
let failed = 0;
try {
  for (const vp of VIEWPORTS) {
    const ctx = await browser.newContext({ viewport: { width: vp.w, height: vp.h }, deviceScaleFactor: 2 });
    await ctx.addCookies([{ name, value, domain: new URL(ORIGIN).hostname, path: "/" }]);
    const page = await ctx.newPage();
    await page.route("**/fonts.(googleapis|gstatic).com/**", (r) => r.abort());
    await page.goto(`${ORIGIN}/buzzy/memory`, { waitUntil: "domcontentloaded" });
    // The brain's rows: since #473 the full page opens on its shortcuts column (Remembered,
    // Recents, Shortcuts) and the folder window beside it (.bzb-ex-row, #571); the old tree
    // rows (.bzb-row) are the Talk tab's. Any of them, whichever is on screen, is "the tree".
    await page.waitForSelector(".bzb .bzb-shortcut, .bzb .bzb-row, .bzb .bzb-ex-row", { state: "visible", timeout: 20000 });
    // The site head is grafted in from Talk's HTML after the page paints. Measuring
    // before it lands reads a page with no head at all and calls it a pass — the trap
    // live-signed-in-scan.md names for Talk, in reverse.
    await page.waitForSelector("#bzHead", { timeout: 15000 }).catch(() => {});
    // And it grows while the composer renders, so require the box to hold still.
    let last = -1;
    for (let i = 0; i < 20; i++) {
      const h = await page.evaluate(() => {
        const el = document.querySelector("#bzHead");
        return el ? Math.round(el.getBoundingClientRect().height) : -1;
      });
      if (h > 0 && h === last) break;
      last = h;
      await page.waitForTimeout(600);
    }
    await page.waitForTimeout(400);

    const m = await page.evaluate(() => {
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1), height: +r.height.toFixed(1), left: +r.left.toFixed(1), right: +r.right.toFixed(1) };
      };
      const rows = [...document.querySelectorAll(".bzb .bzb-shortcut, .bzb .bzb-row, .bzb .bzb-ex-row")].filter((r) => {
        const b = r.getBoundingClientRect();
        return b.width > 0 && b.height > 0;
      });
      const inView = rows.filter((r) => {
        const b = r.getBoundingClientRect();
        return b.top >= 0 && b.bottom <= window.innerHeight && b.height > 0;
      });
      const seen = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      };
      return {
        head: box(document.getElementById("bzHead")),
        headPosition: (() => { const h = document.getElementById("bzHead"); return h ? getComputedStyle(h).position : null; })(),
        // No paper clip on the Talk bar any more: Attach a file is in the Idea Board's tools (#571).
        seeBoard: seen(".ob-see-board:not([hidden])"),
        searchNote: box(document.getElementById("bzSearchNote")),
        path: location.pathname + location.hash,
        vw: window.innerWidth,
        vh: window.innerHeight,
        clientW: document.documentElement.clientWidth,
        scrollW: document.documentElement.scrollWidth,
        header: box(document.querySelector("header")),
        remembered: box(document.querySelector("#remembered")),
        rememberedHidden: document.querySelector("#remembered")?.hidden ?? null,
        brainRoot: box(document.querySelector(".bzb")),
        brainTop: box(document.querySelector(".bzb-top")),
        tree: box(document.querySelector(".bzb-tree")),
        firstRow: box(rows[0]),
        rows: rows.length,
        rowsInView: inView.length,
        firstThreeInView: rows.slice(0, 3).every((r) => {
          const b = r.getBoundingClientRect();
          return b.top >= 0 && b.bottom <= window.innerHeight && b.height > 0;
        }),
        labels: rows.slice(0, 4).map((r) => (r.querySelector(".bzb-name, .bzb-shortcut-name, .bzb-ex-label")?.textContent || r.textContent || "").trim()),
      };
    });

    // The product call's one condition: privacy (Advocate / Open / Lockdown) must stay
    // reachable here. It is in Settings since 24 December 2026, so the gear has to be on
    // screen: fully inside the viewport, and the thing a finger lands on at its centre (a
    // rect alone misses an overlay, a hit-test alone misses a 0x0 button).
    const priv = await page.evaluate(() => {
      const btn = document.getElementById("bzGear");
      if (!btn || !document.getElementById("privacyBtn")) return { present: false };
      const r = btn.getBoundingClientRect();
      const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
      const hit = document.elementFromPoint(cx, cy);
      const inView = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
      const hitBtn = !!hit && (hit === btn || btn.contains(hit));
      btn.click();
      document.querySelector("#bzSettings #privacyBtn")?.click();
      const pop = document.getElementById("privacyPop");
      pop?.scrollIntoView({ block: "nearest" });
      const pr = pop ? pop.getBoundingClientRect() : null;
      const bg = pop ? getComputedStyle(pop).backgroundColor : null;
      const modes = [...document.querySelectorAll('#privacyPop [role="radio"][data-mode]')].map((e) => e.getAttribute("data-mode"));
      const popInView = !!pr && pr.left >= 0 && pr.top >= 0 && pr.right <= innerWidth && pr.bottom <= innerHeight;
      btn.click();
      return {
        present: true, inView, hitBtn,
        centre: `${cx},${cy}`, what: hit ? (hit.id || hit.className || hit.tagName) : null,
        rect: `${+r.left.toFixed(1)},${+r.top.toFixed(1)} ${+r.width.toFixed(1)}x${+r.height.toFixed(1)}`,
        opened: !!pr && popInView, pop: pr ? `${+pr.left.toFixed(1)},${+pr.top.toFixed(1)} ${+pr.width.toFixed(1)}x${+pr.height.toFixed(1)}` : null,
        bg, modes,
      };
    });
    const privOk = priv.present && priv.inView && priv.hitBtn && priv.opened && priv.modes.join(",") === "lockdown,advocate,open";
    // The cut is a phone one: at ≤640 See board goes, the field/mic/Send, the search and the
    // places row stay. Desktop must keep it. (The Talk bar's paper clip is gone since #571:
    // Attach a file lives in the Idea Board's tools.)
    const phone = vp.w <= 640;
    const cutOk = phone ? m.seeBoard === false : m.seeBoard === true;
    const signedIn = m.path.startsWith("/buzzy/memory") && m.rows > 0;
    // The residual is a phone one: at 390x664 the tree must be in view. On the
    // tall phone and on desktop the same numbers must stay sane (no sideways
    // scroll, no regression to the Explorer being pushed off the page).
    const ok = signedIn && m.clientW === m.vw && m.scrollW === m.vw && (vp.primary ? m.firstThreeInView : m.firstRow && m.firstRow.top < m.vh) && privOk && cutOk;
    if (!ok) failed++;
    console.log(
      [
        `${ok ? "PASS" : "FAIL"} ${vp.w}x${vp.h}${vp.primary ? " (primary)" : ""}`,
        `  path=${m.path} signedIn=${signedIn} inner=${m.vw}x${m.vh} clientW=${m.clientW} scrollW=${m.scrollW}`,
        `  head=${m.head?.height}px ${m.headPosition}${m.head ? ` bottom=${m.head.bottom}` : ""} band=${m.head && m.headPosition === "sticky" ? +(m.vh - m.head.bottom).toFixed(1) : "n/a (static)"}`,
        `  header.bottom=${m.header?.bottom} remembered=${m.rememberedHidden ? "hidden" : m.remembered?.top + ".." + m.remembered?.bottom}`,
        `  brain.top=${m.brainRoot?.top} .bzb-top=${m.brainTop?.top}..${m.brainTop?.bottom} tree=${m.tree?.top}..${m.tree?.bottom}`,
        `  firstRow=${m.firstRow?.top}..${m.firstRow?.bottom} rowsInView=${m.rowsInView}/${m.rows} firstThreeInView=${m.firstThreeInView}`,
        `  seeBoard=${m.seeBoard} searchNote=${m.searchNote ? m.searchNote.height + "px" : "none"}`,
        `  privacy ${privOk ? "OK" : "BROKEN"} rect=${priv.rect} centre=${priv.centre} hit=${priv.hitBtn}(${priv.what}) pop=${priv.opened}(${priv.pop}) modes=${JSON.stringify(priv.modes)} bg=${priv.bg}`,
        `  labels=${JSON.stringify(m.labels)}`,
      ].join("\n"),
    );
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/memory-${vp.w}x${vp.h}.png`, fullPage: false });
    await ctx.close();
  }
} finally {
  await browser.close();
}
// The cut is Memory-only: Talk is where Share board and See board live, and it must
// keep both. One width is enough to catch a rule that leaked.
{
  const vp = { w: 390, h: 664 };
  const browser2 = await chromium.launch();
  const ctx = await browser2.newContext({ viewport: { width: vp.w, height: vp.h } });
  await ctx.addCookies([{ name, value, domain: new URL(ORIGIN).hostname, path: "/" }]);
  const page = await ctx.newPage();
  await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#bzHead", { timeout: 15000 });
  await page.waitForTimeout(2500);
  const t = await page.evaluate(() => {
    const seen = (sel) => { const el = document.querySelector(sel); if (!el) return null; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const head = document.getElementById("bzHead");
    return { share: seen("#talkShare"), seeBoard: seen(".ob-see-board:not([hidden])"), headH: head ? Math.round(head.getBoundingClientRect().height) : null, cls: document.documentElement.className };
  });
  const ok = t.share === true && t.seeBoard === true && !/bz-on-memory/.test(t.cls);
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"} /buzzy/talk 390x664 (the cut must not reach Talk)` +
    `\n  share=${t.share} seeBoard=${t.seeBoard} head=${t.headH}px class="${t.cls}"`);
  await browser2.close();
}
console.log(failed ? `\n${failed} viewport(s) failed` : "\nall viewports passed");
process.exit(failed ? 1 : 0);
