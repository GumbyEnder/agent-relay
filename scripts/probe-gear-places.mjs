// The settings gear must never land on a Places label (owner QA, 24 Nov 2026:
// "the floating settings gear overlaps the Places labels at the bottom of the row"
// at 360/390/430). That report came back as a standing bug twice after it was
// fixed, so this probe makes the answer a command instead of an opinion.
//
// What holds the line today, and what this asserts:
//   1. `.bz-tabrow{padding-right:50px}` at <=760px reserves the gear's column
//      (44px gear + 16px inset), so no label can reach it sideways.
//   2. At <=640px the head is capped to `100svh - var(--bz-chrome-h) - 84px`
//      with its own inner scroll, so the head's bottom can never reach the
//      gear's band (the last 66px of the viewport).
// A regression in either one shows up here as a rect intersection, a shrunken
// right-edge gap, or a head that reaches into the gear's band.
//   3. The row is one line since 2026-12-23 (docs/decisions/a-down-arrow-for-more.md): what has no
//      room stands under More. So no place may be lost between the two, and in the menu each one
//      has to be pressable too, with the gear nowhere on it.
//
// usage: node scripts/probe-gear-places.mjs [origin]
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
const PAGES = (process.env.BZ_PROBE_PAGES || "talk,sketch,library,capabilities,options,recipes").split(",");
// Real phone sizes, bars shown: 360x640, 390x664, 430x745. 1280 is the desktop guard:
// the row keeps the gear's column free there as well (places.css).
const SIZES = [[360, 640], [390, 664], [430, 745], [1280, 900]];

async function devSignIn() {
  const email = `probe-gear-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/buzzy/talk" }),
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
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 390, height: 664 } });
await context.addCookies([{
  name: cookie.slice(0, eq), value: cookie.slice(eq + 1),
  domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true,
  secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
}]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort()); // a probe is not a visit
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 160)));

// Signed-out looks exactly like a pass on this probe: /buzzy/talk redirects to the
// landing page, where the gear is deliberately hidden and there is no places row.
const auth = await page.goto(`${ORIGIN}/buzzy/talk`).then(() => page.evaluate(async () => ({
  path: location.pathname, graphs: (await fetch("/api/buzzy/graphs", { credentials: "same-origin" })).status,
})));
console.log(`session: ${auth.path} /api/buzzy/graphs ${auth.graphs}`);
if (auth.path !== "/buzzy/talk" || auth.graphs !== 200) {
  console.error("FAIL: not signed in — a signed-out run proves nothing about the gear");
  await browser.close();
  process.exit(1);
}

const measure = () => page.evaluate(() => {
  // Keys are spelled out: a label carries its own text under `t`, and a box that
  // also used `t` for "top" silently overwrote it (every label then read "418").
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { left: +r.left.toFixed(1), top: +r.top.toFixed(1), right: +r.right.toFixed(1), bottom: +r.bottom.toFixed(1) };
  };
  const head = document.querySelector("#bzHead");
  const dock = document.querySelector("#bzDock");
  const dockShown = !!dock && !dock.hidden && getComputedStyle(dock).display !== "none" && dock.getBoundingClientRect().width > 0;
  const places = [...document.querySelectorAll("#bzPlaces a")];
  const labels = [...places, ...document.querySelectorAll("#bzPlaces .bz-places-more")]
    .filter((a) => getComputedStyle(a).display !== "none" && a.getBoundingClientRect().width > 0)
    .map((a) => ({ t: a.textContent.trim(), ...box(a) }));
  const d = dockShown ? box(dock) : null;
  const h = head ? box(head) : null;
  const cs = head ? getComputedStyle(head) : null;
  const hits = d ? labels.filter((x) => x.top < d.bottom && x.bottom > d.top && x.left < d.right && x.right > d.left).map((x) => x.t) : [];
  // What is really on top at each label's centre — a rect can be clear while an
  // overlay still swallows the press. `dock` marks the only blocker this probe
  // owns; anything else is the page (or the head's own clipping, which is the
  // documented "one inner scroll away", not a gear overlap).
  const covered = labels.map((x) => {
    const cx = (x.left + x.right) / 2, cy = (x.top + x.bottom) / 2;
    if (cx < 0 || cx > innerWidth || cy < 0 || cy > innerHeight) {
      return { t: x.t, by: "off-screen", dock: false, inHead: !!(h && x.top < h.bottom) };
    }
    const el = document.elementFromPoint(cx, cy);
    const a = el && el.closest && el.closest("#bzPlaces a, #bzPlaces .bz-places-more");
    if (a && a.textContent.trim() === x.t) return null;
    return { t: x.t, by: el ? el.id || el.className || el.tagName : "nothing", dock: !!(el && el.closest && el.closest("#bzDock")), inHead: !!(h && x.top < h.bottom) };
  }).filter(Boolean);
  return {
    vw: innerWidth, vh: innerHeight, dw: document.documentElement.clientWidth,
    n: labels.length, inRow: labels.map((x) => x.t), all: places.map((a) => a.textContent.trim()), dock: d, head: h,
    maxRight: labels.length ? Math.max(...labels.map((x) => x.right)) : null,
    gap: d && labels.length ? +(d.left - Math.max(...labels.map((x) => x.right))).toFixed(1) : null,
    cap: cs ? cs.maxHeight : null, overflowY: cs ? cs.overflowY : null,
    headScroll: head ? { sh: head.scrollHeight, ch: head.clientHeight } : null,
    hits, covered,
  };
});

/** The places under More: opened the way a person does, each brought into view and asked what is on top of it. */
async function underMore() {
  const more = page.locator("#bzPlaces .bz-places-more");
  if (!(await more.isVisible())) return [];
  await more.click();
  await page.waitForSelector(".bz-more-list > *");
  const items = await page.evaluate(() => [...document.querySelectorAll(".bz-more-list > *")].map((x) => {
    x.scrollIntoView({ block: "nearest" });
    const r = x.getBoundingClientRect(), el = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    return { t: x.textContent.trim(), free: !!el && (el === x || x.contains(el)), by: el ? el.id || String(el.className) || el.tagName : "nothing" };
  }));
  await page.keyboard.press("Escape");
  return items;
}

const rows = [];
const failures = [];
for (const [w, h] of SIZES) {
  await page.setViewportSize({ width: w, height: h });
  for (const p of PAGES) {
    await page.goto(`${ORIGIN}/buzzy/${p}`, { waitUntil: "domcontentloaded" });
    // The head grows ~2s after first paint; this invariant must hold at every
    // moment, but collect once the row has stopped moving so the line count is real.
    await page.waitForTimeout(4000);
    const rest = await measure();
    const { head: rh } = rest;
    // The row can also be one inner scroll of the header away; check it there too.
    await page.evaluate(() => { const el = document.querySelector("#bzHead"); if (el) el.scrollTop = el.scrollHeight; });
    await page.waitForTimeout(350);
    const end = await measure();

    const fail = (m) => failures.push(`${w}x${h} ${p}: ${m}`);
    if (rest.dw !== w) fail(`viewport is ${rest.dw}px, not ${w}px`);
    if (!rest.dock) fail("no visible #bzDock (settings gear)");
    if (rest.all.length < 7) fail(`there are ${rest.all.length} places, expected 7 or more`);
    const under = await underMore();
    const lost = rest.all.filter((t) => !rest.inRow.includes(t) && !under.some((u) => u.t === t));
    if (lost.length) fail(`neither in the row nor under More: ${lost.join(", ")}`);
    const buried = under.filter((u) => !u.free).map((u) => `${u.t} (${u.by})`);
    if (buried.length) fail(`can't be pressed under More: ${buried.join(", ")}`);
    if (rest.hits.length) fail(`gear rect overlaps: ${rest.hits.join(", ")}`);
    if (end.hits.length) fail(`gear rect overlaps after inner scroll: ${end.hits.join(", ")}`);
    const dockCovered = rest.covered.filter((c) => c.dock).map((c) => `${c.t} (${c.by})`);
    if (dockCovered.length) fail(`the gear covers a label centre: ${dockCovered.join(", ")}`);
    // At rest the last lines are allowed to sit below the head's own clip (they are
    // one inner scroll away by design). Once the head is scrolled to its end the
    // whole row must be pressable, or the row is not reachable at all.
    const endBlocked = end.covered.filter((c) => c.dock || c.by !== "off-screen").map((c) => `${c.t} (${c.by})`);
    if (endBlocked.length) fail(`label centre still blocked after inner scroll: ${endBlocked.join(", ")}`);
    if (rest.gap !== null && rest.gap < 8) fail(`row right edge only ${rest.gap}px left of the gear`);
    // Only when the phone cap is in force: the head must stop 84px short of the fold,
    // which is 18px above the gear's band (the gear sits 16px in, 44px tall).
    if (w <= 640 && rh && rest.cap !== "none" && rh.bottom > rest.vh - 80) {
      fail(`head bottom ${rh.bottom} reaches the gear band (vh-80 = ${rest.vh - 80})`);
    }
    if (w <= 640 && rh && rest.overflowY !== "auto") fail(`head overflow-y is ${rest.overflowY}, so a tall head has no inner scroll`);
    rows.push({ size: `${w}x${h}`, page: p, labels: rest.n, under: under.length, gap: rest.gap, headBottom: rh ? rh.bottom : null, cap: rest.cap, hits: rest.hits.length, covered: rest.covered.filter((c) => c.dock).length });
    console.log(`${w}x${h} ${p.padEnd(13)} labels ${rest.n} +${under.length} under More  gap ${String(rest.gap).padStart(6)}px  head.bottom ${rh ? rh.bottom : "-"}  cap ${rest.cap}  hits ${rest.hits.length}  covered ${rest.covered.filter((c) => c.dock).length}`);
  }
}
await browser.close();

if (pageErrors.length) {
  console.log(`page errors: ${pageErrors.slice(0, 3).join(" | ")}`);
  failures.push(`${pageErrors.length} page error(s)`);
}
console.log(`\n${rows.length} page/width checks, ${failures.length} failure(s)`);
for (const f of failures) console.log(`FAIL ${f}`);
console.log(failures.length ? "FAIL" : "PASS: the gear never lands on a Places label");
process.exit(failures.length ? 1 : 0);
