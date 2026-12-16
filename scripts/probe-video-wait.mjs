// The wait for a video, as a person sees it (owner, 2026-12-07: "I don't want to wait around
// 12 minutes without knowing what's going on"). On the real Talk page, signed in, with the
// board open (the conversation sits beside it, where plain detail lines are hover-only):
//   - a card under the reply says what the video maker reports: waiting for a free spot,
//     rendering now, second try; the time so far against its estimate, counting every second;
//     when the video maker last answered; a striped bar once past the estimate;
//   - a hiccup reaching the video maker is said and retried, never taken as the end;
//   - the finished video replaces the card; BeeZilla really asked the kit (create, polls, files);
//   - the card and other progress lines are visible beside the board, detail lines stay quiet.
//
// Needs scripts/standin-video-kit.mjs running and the server started against it (see there).
// usage: node scripts/probe-video-wait.mjs <origin>
//   BZ_PROBE_CDP=<DevTools URL of a Chromium>; BZ_MAIL_LOG=<server>/.data/outbound-mail.jsonl;
//   BZ_PROBE_STANDIN_LOG=<dir>/standins.jsonl; BZ_PROBE_SHOTS=<dir for screenshots> (optional).
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const STAND_LOG = process.env.BZ_PROBE_STANDIN_LOG || ".data/standins/standins.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
const stand = () => (existsSync(STAND_LOG) ? readFileSync(STAND_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
let failures = 0;
function check(name, cond, detail) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond || detail === undefined ? "" : "  — " + JSON.stringify(detail)}`);
  if (!cond) failures++;
}

async function devSignIn() {
  const email = `probe-video-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ email, callbackURL: "/" }) });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 40; i++) {
    if (existsSync(MAIL_LOG)) {
      for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
        let mail; try { mail = JSON.parse(line); } catch { continue; }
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
  throw new Error(`no magic-link mail for ${email}`);
}

const cookie = await devSignIn();
const eq = cookie.indexOf("=");
const browser = process.env.BZ_PROBE_CDP ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP) : await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addCookies([{ name: cookie.slice(0, eq), value: cookie.slice(eq + 1), domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort());
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#chatInput", { timeout: 30000 });
// Starting to talk opens the board; the conversation moves beside it.
await page.evaluate(() => document.getElementById("chatInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
await page.waitForTimeout(1500);

await page.fill("#chatInput", "make a narrated explainer video about honey bees");
await page.focus("#chatInput");
await page.keyboard.press("Enter");
const t0 = Date.now();
// One mode may offer its quick choice first; "Just go for it" starts the work.
const first = await page.waitForSelector(".bz-job, .bz-choice", { timeout: 90000 }).catch(() => null);
if (first && (await first.evaluate((n) => n.classList.contains("bz-choice")))) {
  const go = await page.$('.bz-choice button[data-choice="go"]');
  if (go) await go.click();
  await page.waitForSelector(".bz-job", { timeout: 90000 }).catch(() => null);
}
check("a video card appears under the reply", !!(await page.$(".bz-job")));

const seen = [];
const taken = new Set();
const snap = async (name) => {
  if (!SHOTS || taken.has(name)) return;
  taken.add(name);
  const el = await page.$(".bz-job");
  if (el) await el.screenshot({ path: `${SHOTS}/video-${name}.png` });
};
let done = false;
for (let i = 0; i < 80 && !done; i++) {
  const st = await page.evaluate(() => {
    const j = document.querySelector(".bz-job");
    if (!j) return { gone: true, video: !!document.querySelector(".media-card video, .bubble video") };
    return {
      what: (j.querySelector(".bz-job-what") || j).textContent,
      sub: (j.querySelector(".bz-job-sub") || {}).textContent || "",
      cls: j.className,
      opacity: getComputedStyle(j).opacity,
      beside: !!j.closest(".wb-side-slot"),
    };
  });
  st.t = Math.round((Date.now() - t0) / 1000);
  seen.push(st);
  if (st.gone) { done = st.video; if (done) break; }
  else {
    if (/free spot/.test(st.what)) await snap("1-queued");
    if (/rendering now/.test(st.what)) await snap("2-running");
    if (/didn.t answer/.test(st.sub)) await snap("3-hiccup");
    if (/second try/.test(st.what)) await snap("4-second-try");
    if (/\bover\b/.test(st.cls)) await snap("5-over");
  }
  await page.waitForTimeout(2000);
}
const live = seen.filter((s) => !s.gone);
const clocks = new Set(live.map((s) => (s.sub.match(/(\d+:\d\d) so far/) || [])[1]).filter(Boolean));
check("queued reads 'waiting for a free spot'", live.some((s) => /waiting for a free spot/.test(s.what)));
check("running reads 'rendering now'", live.some((s) => /rendering now/.test(s.what)));
check("the clock counts up", clocks.size > 5, [...clocks].slice(0, 6));
check("it shows the video maker's own estimate", live.length > 0 && live.every((s) => /estimate 1.min/.test(s.sub)));
check("it shows when the video maker last answered", live.some((s) => /video maker answered \d+.s ago/.test(s.sub)));
check("a hiccup is said and retried, not the end", live.some((s) => /didn.t answer . trying again/.test(s.sub)) && live.some((s) => /second try/.test(s.what)));
check("a second attempt reads 'second try'", live.some((s) => /second try/.test(s.what)));
check("past the estimate the bar is striped", live.some((s) => /\bover\b/.test(s.cls)));
check("the card is visible beside the board, not hover-only", live.length > 0 && live.every((s) => s.opacity === "1") && live.some((s) => s.beside), live.slice(0, 2));
check("the finished video replaces the card", done, seen.slice(-2));
const kit = stand().filter((x) => x.svc === "kit");
check("BeeZilla asked the video maker: create, polls, files", kit.some((x) => x.op === "create") && kit.filter((x) => x.op === "status").length >= 5 && kit.some((x) => x.op === "file"));
const opacities = await page.evaluate(() => {
  const side = document.querySelector(".wb-side-slot");
  if (!side) return "no side slot";
  const probe = (cls) => { const d = document.createElement("div"); d.className = cls; d.textContent = "x"; side.appendChild(d); const o = getComputedStyle(d).opacity; d.remove(); return o; };
  return probe("bz-what bz-live") + "/" + probe("bz-what");
});
check("progress lines show beside the board; detail lines stay hover-only", opacities === "1/0", opacities);
check("no page errors", errors.length === 0, errors.slice(0, 3));
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
