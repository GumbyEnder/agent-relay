// Soft-navigation gate (owner report, 19 Nov 2026, "a total disaster on Brave").
// Nothing here is about Brave: the same clicks broke every browser, and a reload
// hid the damage, which is why it looked like the ad blocker.
//   1. Open Sketch, go to Talk, come back to Sketch: Talk's back-to-top button stayed
//      on <body> with its stylesheet switched off, drew as a window-wide black chevron
//      ("half a diamond") and squeezed Sketch's drawing area to 0px.
//   2. Talk -> Sketch -> Talk: the chrome survived the hop but boot() deleted its
//      Feedback panel, so the yellow pill did nothing on any page until a reload.
// usage: node scripts/probe-soft-nav.mjs [origin]      (BZ_PROBE_CDP=<DevTools URL> to reuse a browser)
//   Signed-in pages need a session: set BZ_PROBE_COOKIE to a "name=value" session
//   cookie, or leave it unset against a local server and the probe signs a throwaway
//   account in through the dev magic-link inbox (BZ_MAIL_LOG, default
//   .data/outbound-mail.jsonl in the server's folder).
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";

async function devSignIn() {
  const email = `probe-softnav-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 30; i++) {
    if (existsSync(MAIL_LOG)) {
      for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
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
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const eq = cookie.indexOf("=");
// BZ_PROBE_CDP: drive an already-running Chromium (its DevTools URL) instead of launching one.
const browser = process.env.BZ_PROBE_CDP
  ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP)
  : await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
await context.addCookies([{
  name: cookie.slice(0, eq), value: cookie.slice(eq + 1),
  domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
}]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort()); // a probe is not a visit
const errors = [];
page.on("pageerror", (e) => errors.push(String(e).slice(0, 200)));
// Analytics is installed once per DOCUMENT. The serve-time snippet rides at the end of
// every page, so a soft navigation used to append a SECOND op1.js to a document that had
// already initialised — the second load threw inside op1.js and never drained the queue
// (room 14119a: gear > Planner Open, then gear > Cloud Open). Measured here as: no new
// loader request and exactly one loader tag after the hops.
let analyticsRequests = 0;
page.on("request", (r) => { if (/openpanel\.dev/.test(r.url())) analyticsRequests += 1; });
const analyticsState = () => page.evaluate(() => ({
  tags: document.querySelectorAll('script[src*="openpanel.dev"]').length,
  snippet: [...document.querySelectorAll("script:not([src])")].filter((s) => /typeof window\.op\s*!==\s*['"]function['"]/.test(s.textContent || "")).length,
}));

const hop = async (path) => {
  await page.evaluate((p) => window.BeeZillaShell.go(p), path);
  await page.waitForFunction((p) => window.BeeZillaShell.currentKey === p && !window.BeeZillaShell.busy, path);
  await page.waitForTimeout(800);
};
const feedbackOpens = async () => {
  await page.evaluate(() => document.getElementById("bzFeedback")?.classList.remove("open"));
  await page.locator("#bzChrome button.bz-ask", { hasText: "Feedback" }).click();
  await page.waitForTimeout(300);
  return page.evaluate(() => {
    const p = document.getElementById("bzFeedback");
    const r = p && p.getBoundingClientRect();
    return Boolean(p && p.classList.contains("open") && r.width > 0 && r.height > 0);
  });
};
const sketchState = () => page.evaluate(() => ({
  board: Math.round(document.querySelector("#bzPage #board")?.getBoundingClientRect().height ?? 0),
  // anything of Talk's still drawn outside a page (the stash is display:none)
  talkStrays: [...document.querySelectorAll(".bz-totop, .insp-overlay, .insp-mini, .sh-root")]
    // Talk's own nodes (.bz-talk-own) are styled on every page since Talk became the header.
    .filter((n) => !n.closest("#bzPage, #bzPageCache") && !n.closest(".bz-talk-own")).length,
}));

// A full load of Talk runs nav.js's page wrapper with the drop strip already on <body>.
// The strip is Talk's own and sits above the page: it must stay a child of <body>, not
// be pulled into #bzPage (where a soft navigation stashes it with the page).
await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "load" });
await page.waitForFunction(() => window.BeeZillaShell && document.getElementById("bzChrome"));
await page.waitForFunction(() => document.querySelector(".bz-dropstrip"));
const talkStrip = await page.evaluate(() => {
  const s = document.querySelector(".bz-dropstrip");
  return {
    own: s.classList.contains("bz-talk-own"),
    parent: s.parentElement ? (s.parentElement.id || s.parentElement.tagName) : null,
    inPage: Boolean(s.closest("#bzPage, #bzPageCache")),
  };
});

await page.goto(`${ORIGIN}/buzzy/sketch`, { waitUntil: "load" });
await page.waitForFunction(() => window.BeeZillaShell && document.getElementById("bzChrome"));
const analyticsAtLoad = { requests: analyticsRequests, ...(await analyticsState()) };
await hop("/buzzy/talk");
await hop("/buzzy/sketch");
const sketch = await sketchState();
const fbOnSketch = await feedbackOpens();
await hop("/buzzy/talk");
const fbOnTalk = await feedbackOpens();
await hop("/buzzy/library");
const fbOnLibrary = await feedbackOpens();
const analyticsAfterHops = { requests: analyticsRequests, ...(await analyticsState()) };
const analyticsErrors = errors.filter((e) => /op1\.js|openpanel/i.test(e));

// Lockdown: no page carries the tag, on a full load or after hops, and nothing is asked of its
// host. Only for the throwaway account made above: a real account's mode is not ours to change.
let lockdown = null;
if (!process.env.BZ_PROBE_COOKIE) {
  const saved = await fetch(`${ORIGIN}/api/buzzy/privacy`, {
    method: "PUT", headers: { "content-type": "application/json", origin: ORIGIN, cookie }, body: JSON.stringify({ mode: "lockdown" }),
  });
  if (!saved.ok) throw new Error(`could not switch the probe's account to Lockdown: ${saved.status}`);
  const before = analyticsRequests;
  await page.goto(`${ORIGIN}/buzzy/sketch`, { waitUntil: "load" });
  await page.waitForFunction(() => window.BeeZillaShell && document.getElementById("bzChrome"));
  const atLoad = await analyticsState();
  await hop("/buzzy/talk");
  await hop("/buzzy/library");
  lockdown = { atLoad, afterHops: await analyticsState(), requests: analyticsRequests - before };
}
await context.close();
if (!process.env.BZ_PROBE_CDP) await browser.close();

const result = {
  origin: ORIGIN, talkStrip, sketch,
  feedback: { sketch: fbOnSketch, talk: fbOnTalk, library: fbOnLibrary },
  analytics: { atLoad: analyticsAtLoad, afterHops: analyticsAfterHops, errors: analyticsErrors, lockdown },
  pageErrors: errors,
};
console.log(JSON.stringify(result, null, 2));
const analyticsOnce = analyticsAfterHops.requests === analyticsAtLoad.requests &&
  analyticsAfterHops.tags === 1 && analyticsAfterHops.tags === analyticsAtLoad.tags &&
  analyticsErrors.length === 0;
const lockdownClean = !lockdown || (lockdown.requests === 0 &&
  [lockdown.atLoad, lockdown.afterHops].every((s) => s.tags === 0 && s.snippet === 0));
const pass = talkStrip.own && talkStrip.parent === "BODY" && !talkStrip.inPage &&
  sketch.board >= 200 && sketch.talkStrays === 0 && fbOnSketch && fbOnTalk && fbOnLibrary &&
  analyticsOnce && lockdownClean;
if (!analyticsOnce) console.log("FAIL: analytics ran again on a soft nav", JSON.stringify(result.analytics));
if (!lockdownClean) console.log("FAIL: a page in Lockdown carries the outside page-view tag", JSON.stringify(lockdown));
console.log("VERDICT:", pass ? "PASS" : "FAIL");
process.exit(pass ? 0 : 1);
