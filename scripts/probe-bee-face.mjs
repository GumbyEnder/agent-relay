// BeeZilla's one face and the settings panel's spacing, in a real browser (owner, 2026-12-02:
// "Your AI key touches log out"; "the Beezilla logo on the top left and the Beezilla … on the right
// of it, those should be the same, and both should be animated properly"). The guard without a
// browser is scripts/test-bee-face.mjs.
//
// Checks, signed in: the strip's BeeZilla is the top-left face (not the old still picture); a mood
// (a held "done" face) shows on both, and both go back to idle; with another agent chosen the
// strip's BeeZilla rests (idle) and follows again when BeeZilla is chosen; the gear panel keeps
// Your AI key one line tall and apart from Log out, on a desktop and a phone; the phone's tab is
// BeeZilla's face; Memory's "Works here" BeeZilla (when shown) is the same face; with less motion
// both faces are stills; no page errors.
//
// usage: BZ_PROBE_CDP=<DevTools address> [BZ_MAIL_LOG=<server folder>/.data/outbound-mail.jsonl]
//        [BZ_PROBE_OUT=<folder for screenshots>] node scripts/probe-bee-face.mjs <origin>
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const OUT = process.env.BZ_PROBE_OUT || "";
const TAG = process.env.TAG || "bee-face";
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const results = [];
const check = (name, ok, detail) => { results.push({ name, ok: !!ok, detail }); console.log((ok ? "PASS " : "FAIL ") + name + (detail ? "  — " + detail : "")); };
async function devSignIn() {
  const email = `look-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ email, callbackURL: "/buzzy/talk" }) });
  if (!res.ok) throw new Error(`magic-link ${res.status}`);
  for (let i = 0; i < 60; i++) {
    if (existsSync(MAIL_LOG)) for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
      let m; try { m = JSON.parse(line); } catch { continue; }
      if (m.to !== email) continue;
      const link = m.actionUrl || (m.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
      if (!link) continue;
      const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
      const c = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
      if (c) return c;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("no mail");
}
const cookie = await devSignIn();
const eq = cookie.indexOf("=");
const b = await chromium.connectOverCDP(process.env.BZ_PROBE_CDP || process.env.CDP, { timeout: 180000 });
const shot = (p, name, opts = {}) => (OUT ? p.screenshot({ path: `${OUT}/${TAG}-${name}.png`, ...opts }) : null);
async function ctxAt(w, h, extra = {}) {
  const ctx = await b.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2, ...extra });
  await ctx.addCookies([{ name: cookie.slice(0, eq), value: cookie.slice(eq + 1), domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);
  await ctx.route(/openpanel\.dev/, (r) => r.abort());
  return ctx;
}
const faces = (p) => p.evaluate(() => {
  const top = document.querySelector(".bz-brand img.bz-face");
  const rail = document.querySelector('#bzAgents .bzag-item[data-agent="bzilla"] img');
  const tab = document.querySelector("#bzAgentsTab img");
  const r = (n) => n && n.getBoundingClientRect();
  return {
    top: top && top.getAttribute("data-bz-face"), rail: rail && rail.getAttribute("data-bz-face"), tab: tab && tab.getAttribute("data-bz-face"),
    railSrc: rail && rail.currentSrc, railBox: rail && [Math.round(r(rail).width), Math.round(r(rail).height)],
    agent: document.documentElement.getAttribute("data-bz-agent"),
  };
});
const errs = [];
try {
  // ── desktop: the two faces, the gear panel ──
  const ctx = await ctxAt(1440, 900);
  const p = await ctx.newPage();
  p.setDefaultTimeout(90000);
  p.on("pageerror", (e) => errs.push(String(e).slice(0, 200)));
  await p.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await p.waitForSelector('#bzAgents .bzag-item[data-agent="bzilla"] img', { timeout: 90000 });
  await p.waitForTimeout(4000);
  let f = await faces(p);
  check("rail BeeZilla is the animated top-left face", f.rail && f.rail === f.top && /\/brand\/zilla-icon\/idle\.gif$/.test(f.rail), JSON.stringify(f));
  check("rail BeeZilla no longer the old still picture", f.railSrc && !/zillas\/bee\.webp/.test(f.railSrc), f.railSrc);
  await shot(p, "talk-1440");
  await shot(p, "topleft-1440", { clip: { x: 0, y: 0, width: 560, height: 170 } });
  // moods: a held face (talk.html's setChatMascot path) shows on both
  await p.evaluate(() => window.bzFace && window.bzFace("13-idea"));
  await p.waitForTimeout(400);
  f = await faces(p);
  check("a mood shows on both faces", /done\.gif$/.test(f.top || "") && f.rail === f.top, JSON.stringify(f));
  await shot(p, "topleft-done-1440", { clip: { x: 0, y: 0, width: 560, height: 170 } });
  await p.waitForTimeout(2800);
  f = await faces(p);
  check("back to idle on both", /idle\.gif$/.test(f.top || "") && f.rail === f.top, JSON.stringify(f));
  // talking to Code Monkey: the top left is Code Monkey's, BeeZilla in the strip rests
  const cm = await p.$('#bzAgents .bzag-item:not([data-agent="bzilla"])');
  if (cm) {
    await cm.click();
    await p.waitForTimeout(2500);
    await p.evaluate(() => window.bzFace && window.bzFace("13-idea"));
    await p.waitForTimeout(400);
    f = await faces(p);
    check("another agent: BeeZilla in the strip rests (idle)", f.agent && /idle\.gif$/.test(f.rail || ""), JSON.stringify(f));
    await shot(p, "topleft-other-1440", { clip: { x: 0, y: 0, width: 560, height: 170 } });
    const bz = await p.$('#bzAgents .bzag-item[data-agent="bzilla"]');
    await bz.click();
    await p.waitForTimeout(2500);
    f = await faces(p);
    check("back to BeeZilla: the strip face follows the top-left one again", !f.agent && f.rail === f.top, JSON.stringify(f));
    // close any panel the clicks opened
    await p.keyboard.press("Escape");
    await p.waitForTimeout(500);
  } else check("found another agent in the strip", false, "no Code Monkey row");
  // gear panel
  await p.click("#bzGear");
  await p.waitForTimeout(2500);
  const box = await p.evaluate(() => { const r = document.getElementById("bzSettings").getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
  const g = await p.evaluate(() => {
    const q = (s) => document.querySelector(s);
    const out = q('#bzSettings [data-bzs="signout"]').getBoundingClientRect();
    const key = q('#bzSettings [data-bzs="aikey"]').getBoundingClientRect();
    return { gap: Math.round(key.top - out.bottom), keyH: Math.round(key.height), outH: Math.round(out.height) };
  });
  check("Your AI key sits apart from Log out", g.gap >= 8, JSON.stringify(g));
  check("Your AI key is one line (as tall as Log out)", g.keyH === g.outH, JSON.stringify(g));
  await shot(p, "gear-1440", { clip: { x: Math.max(0, box.x - 10), y: Math.max(0, box.y - 10), width: Math.min(1440 - Math.max(0, box.x - 10), box.w + 20), height: Math.min(900 - Math.max(0, box.y - 10), box.h + 80) } });
  await p.click("#bzSettings .bzs-close");
  // Memory: "Works here" (if this account has a folder with workers)
  await p.goto(`${ORIGIN}/buzzy/memory`, { waitUntil: "domcontentloaded" });
  await p.waitForTimeout(6000);
  const worker = await p.evaluate(() => { const i = document.querySelector('.bzb-worker[data-agent="bzilla"] img'); return i ? { face: i.getAttribute("data-bz-face"), src: i.currentSrc } : null; });
  check("Memory 'Works here' BeeZilla is the same face (when shown)", worker === null || /zilla-icon\/(idle|[a-z]+)\.gif$/.test(worker.face || ""), JSON.stringify(worker));
  if (worker) await shot(p, "memory-1440");
  await ctx.close();
  // ── phone: the tab and the gear panel ──
  const pctx = await ctxAt(390, 844, { isMobile: true, hasTouch: true });
  const pp = await pctx.newPage();
  pp.setDefaultTimeout(90000);
  pp.on("pageerror", (e) => errs.push("phone: " + String(e).slice(0, 200)));
  await pp.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await pp.waitForSelector("#bzAgentsTab img", { timeout: 90000 });
  await pp.waitForTimeout(4000);
  f = await faces(pp);
  check("phone tab shows BeeZilla's face", /zilla-icon\/idle\.gif$/.test(f.tab || ""), JSON.stringify(f));
  await shot(pp, "phone-390");
  await pp.click("#bzGear");
  await pp.waitForTimeout(2500);
  const g2 = await pp.evaluate(() => {
    const out = document.querySelector('#bzSettings [data-bzs="signout"]').getBoundingClientRect();
    const key = document.querySelector('#bzSettings [data-bzs="aikey"]').getBoundingClientRect();
    return { gap: Math.round(key.top - out.bottom), keyH: Math.round(key.height), outH: Math.round(out.height) };
  });
  check("phone: Your AI key apart from Log out, one line", g2.gap >= 8 && g2.keyH === g2.outH, JSON.stringify(g2));
  await shot(pp, "gear-390");
  await pctx.close();
  // ── less motion: both faces still ──
  const rctx = await ctxAt(1280, 800, { reducedMotion: "reduce" });
  const rp = await rctx.newPage();
  rp.setDefaultTimeout(90000);
  await rp.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded", timeout: 120000 });
  await rp.waitForSelector('#bzAgents .bzag-item[data-agent="bzilla"] img', { timeout: 90000 });
  await rp.waitForTimeout(5000);
  const still = await rp.evaluate(() => [document.querySelector(".bz-brand img.bz-face"), document.querySelector('#bzAgents .bzag-item[data-agent="bzilla"] img')].map((i) => i && i.getAttribute("src").slice(0, 22)));
  check("less motion: both faces are stills", still.every((s) => s && s.startsWith("data:image/png")), JSON.stringify(still));
  await rctx.close();
} catch (e) { check("run finished", false, String(e && e.message || e).slice(0, 300)); }
check("no page errors", errs.length === 0, JSON.stringify(errs));
console.log(JSON.stringify({ passed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length }));
process.exit(results.some((r) => !r.ok) ? 1 : 0);
