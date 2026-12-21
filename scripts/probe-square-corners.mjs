// Probe: nothing in BeeZilla has rounded corners, and the search boxes are the buttons' hexagon.
// Owner, 2026-12-16: "I need you to make it so that the search box is the same shape as one of those
// buttons with the square edges. Make sure nothing has rounded edges in the whole UI from end to end."
//
// Visits every /buzzy page signed in (and the sign-in pages signed out) at a desktop and a phone width,
// and fails on any visible element or ::before/::after whose computed corner radius is not 0, on a
// search box without the hexagon clip, or on a search box whose outline does not follow the clip.
// Also checks that a focused search box shows its 2px accent outline and drops it when focus leaves
// through its own buttons.
//
//   BZ_PROBE_CDP=<DevTools address of a windowless browser> \
//   BZ_MAIL_LOG=<server folder>/.data/outbound-mail.jsonl \
//   node scripts/probe-square-corners.mjs http://127.0.0.1:<port>
//
// BZ_PROBE_SHOTS=<folder> also saves a screenshot of each page.
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
if (!process.env.BZ_PROBE_CDP) throw new Error("Set BZ_PROBE_CDP to a browser's DevTools address");

async function devSignIn() {
  const email = `probe-square-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 40; i++) {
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

const SIGNED_IN = ["talk", "library", "memory", "experts", "recipes", "planner", "sketch", "orchestrate", "studio", "capabilities",
  "download", "wallet", "upload", "options", "profile", "remember", "infographic", "project", "cloud", "device", "testers", "settings.html"];
const SIGNED_OUT = ["landing", "login", "join", "shared"];
const SEARCH = ".bz-search, #fwSearchInput, #aoQ, #rwSearch";
// The search boxes each page must show (the header search is on every signed-in page but the desktop
// Settings window), so a page that failed to load or lost its search cannot pass by having none.
const MUST_SEARCH = { library: ["#fwSearchInput"], options: ["#aoQ"] };

let fails = 0;
function check(label, ok, details) {
  console.log(`${ok ? "PASS" : "FAIL"} ${label}${details === undefined ? "" : " " + JSON.stringify(details)}`);
  if (!ok) fails++;
}

async function inspect(page) {
  return page.evaluate((SEARCH) => {
    const radii = (s) => [s.borderTopLeftRadius, s.borderTopRightRadius, s.borderBottomRightRadius, s.borderBottomLeftRadius];
    const rounded = (s) => radii(s).some((v) => v.split(" ").some((p) => parseFloat(p) > 0));
    const shown = (el) => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden"; };
    const label = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "");
    const round = [];
    for (const el of document.querySelectorAll("body, body *")) {
      if (!shown(el)) continue;
      if (rounded(getComputedStyle(el))) round.push(label(el));
      for (const pseudo of ["::before", "::after"]) {
        const p = getComputedStyle(el, pseudo);
        if (p.content !== "none" && p.content !== "normal" && rounded(p)) round.push(label(el) + pseudo);
      }
    }
    const searches = [...document.querySelectorAll(SEARCH)].filter(shown).map((el) => {
      const s = getComputedStyle(el);
      return { el: label(el), id: el.id, cls: typeof el.className === "string" ? el.className : "", hexagon: /^polygon\(/.test(s.clipPath) && /100% 50%/.test(s.clipPath), outlined: /^url\("data:image\/svg\+xml/.test(s.backgroundImage) };
    });
    const natives = [...document.querySelectorAll('input[type="checkbox"], input[type="radio"]')].filter(shown)
      .filter((el) => getComputedStyle(el).appearance !== "none").map(label);
    return { round, searches, natives, path: location.pathname };
  }, SEARCH);
}

async function visit(context, names, tag) {
  const page = await context.newPage();
  await page.route(/openpanel\.dev/, (r) => r.abort());
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e).slice(0, 160)));
  const width = page.viewportSize().width;
  for (const name of names) {
    errors.length = 0;
    const res = await page.goto(`${ORIGIN}/buzzy/${name}`, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(900);
    const d = await inspect(page);
    const where = `${tag} ${name} @${width} (${d.path})`;
    check(`${where}: the page itself loaded`, !!res && res.ok() && d.path === `/buzzy/${name}`, { status: res && res.status(), path: d.path });
    const want = tag === "in" && name !== "settings.html" ? [".bz-search", ...(MUST_SEARCH[name] || [])] : [];
    const missing = want.filter((sel) => !d.searches.some((s) => (sel[0] === "#" ? "#" + s.id === sel : s.cls.split(/\s+/).includes(sel.slice(1)))));
    check(`${where}: its search boxes are there`, missing.length === 0, missing);
    check(`${where}: no rounded corners`, d.round.length === 0, d.round.slice(0, 8));
    check(`${where}: every search box is a hexagon with a whole outline`, d.searches.every((s) => s.hexagon && s.outlined), d.searches.filter((s) => !(s.hexagon && s.outlined)));
    check(`${where}: tick boxes and choice dots are drawn square/hexagonal, not by the browser`, d.natives.length === 0, d.natives);
    check(`${where}: no script errors`, errors.length === 0, errors);
    if (SHOTS) await page.screenshot({ path: join(SHOTS, `${tag}-${name.replace(/\W+/g, "-")}-${width}.png`) });
  }
  return page;
}

const cookie = await devSignIn();
const eq = cookie.indexOf("=");
const browser = await chromium.connectOverCDP(process.env.BZ_PROBE_CDP);
for (const [w, h] of [[1440, 900], [390, 844]]) {
  const signedIn = await browser.newContext({ viewport: { width: w, height: h } });
  await signedIn.addCookies([{ name: cookie.slice(0, eq), value: cookie.slice(eq + 1), domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax" }]);
  const page = await visit(signedIn, SIGNED_IN, "in");
  if (w === 1440) {
    // Focus: the header search box shows a 2px accent outline, and loses it when focus leaves it
    // through its own QR code and Copy page link buttons.
    await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    await page.waitForTimeout(900);
    const stroke = () => page.evaluate(() => {
      const bg = decodeURIComponent(getComputedStyle(document.querySelector(".bz-search")).backgroundImage);
      return { color: (bg.match(/stroke="([^"]+)"/) || [])[1], width: Number((bg.match(/stroke-width="([\d.]+)"/) || [])[1]) };
    });
    const idle = await stroke();
    await page.locator("#bzSearch").focus();
    await page.waitForTimeout(300);
    const focused = await stroke();
    const accent = await page.evaluate(() => getComputedStyle(document.querySelector(".bz-search")).borderTopColor);
    check("a focused search box has a 2px outline in the accent colour", focused.width === 4 && focused.color === accent, { idle, focused, accent });
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press("Tab");
      if (!(await page.evaluate(() => !!document.activeElement.closest(".bz-search")))) break;
    }
    await page.waitForTimeout(300);
    check("…and drops it once focus has left the box through its buttons", JSON.stringify(await stroke()) === JSON.stringify(idle), { idle, after: await stroke() });
    // History's work search appears only once there is work, so build it the way talk.html does.
    await page.evaluate(() => {
      const host = document.createElement("div");
      host.id = "probeRwHost";
      host.style.cssText = "position:fixed;left:40px;top:300px;width:320px;z-index:99999;background:#141414;padding:16px";
      host.innerHTML = '<div class="rw-search"><input id="rwSearch" type="search" placeholder="Search all work across your companies…"></div>';
      document.body.appendChild(host);
    });
    await page.waitForTimeout(400);
    const rw = await page.evaluate(() => { const s = getComputedStyle(document.querySelector("#probeRwHost #rwSearch")); return { clip: s.clipPath.slice(0, 40), outlined: /^url\("data:image\/svg\+xml/.test(s.backgroundImage), radius: s.borderTopLeftRadius }; });
    check("a work search box added later is a hexagon with a whole outline", /100% 50%/.test(await page.evaluate(() => getComputedStyle(document.querySelector("#probeRwHost #rwSearch")).clipPath)) && rw.outlined && rw.radius === "0px", rw);
  }
  await signedIn.close();
  const signedOut = await browser.newContext({ viewport: { width: w, height: h } });
  await (await visit(signedOut, SIGNED_OUT, "out")).close();
  await signedOut.close();
}
await browser.close().catch(() => {});
console.log(fails ? `\n${fails} check(s) failed` : "\nsquare corners: every check passed");
process.exit(fails ? 1 : 0);
