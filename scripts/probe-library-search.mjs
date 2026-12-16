#!/usr/bin/env node
/**
 * probe-library-search.mjs — L-03 Library search, in a real browser, signed in,
 * against the built server in this worktree. Conditions from buzzygrok 15541:
 *   1. matching is case-insensitive and trimmed
 *   2. a no-match query shows a "nothing matches" line, never "Nothing finished yet"
 *   3. the typed query and the caret survive the async load and re-renders
 *   5. at 360/390/430 (and 1280) the input is visible and usable, no
 *      horizontal scroll, not under the settings gear (#bzDock), Clear and
 *      the input are keyboard reachable, the input has a label
 * Condition 4 (?job= deep link) is pinned by scripts/test-library-search.mjs
 * (the focus/sort/scroll path is untouched); no server document can be
 * seeded without a chat lane, so it is not re-proven here.
 *
 * Usage: node scripts/probe-library-search.mjs [origin]
 */
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:18973").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";

let failed = 0;
function ok(name, cond, detail) {
  if (cond) console.log("PASS  " + name);
  else { failed++; console.log("FAIL  " + name + (detail ? " — " + detail : "")); }
}

async function api(p, opts = {}) {
  const res = await fetch(ORIGIN + p, { ...opts, headers: { origin: ORIGIN, ...(opts.headers || {}) } });
  const body = await res.json().catch(() => null);
  return { status: res.status, body, cookie: (res.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ") };
}

const run = `l03${Date.now().toString(36)}`;
const email = `bz-l03-${run}@test.local`;
// Sign up → verify (dev inbox) → sign in; one session cookie reused by every viewport.
const up = await api("/api/auth/sign-up/email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "probe-l03-pass", name: "L03 Probe" }) });
ok("sign-up works (PGlite opened)", up.status === 200 || up.status === 201, `status ${up.status}`);
let verifyUrl = null;
for (let i = 0; i < 30 && !verifyUrl; i++) {
  if (existsSync(MAIL_LOG)) {
    for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
      try {
        const mail = JSON.parse(line);
        if (mail.to === email) { verifyUrl = mail.actionUrl; break; }
      } catch { /* partial line */ }
    }
  }
  if (!verifyUrl) await new Promise((r) => setTimeout(r, 500));
}
ok("verification mail arrived in the dev inbox", !!verifyUrl);
const verify = await fetch(verifyUrl, { redirect: "manual" });
ok("verify link confirms the address", verify.status === 302 || verify.status === 200, `status ${verify.status}`);
const signin = await api("/api/auth/sign-in/email", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "probe-l03-pass" }) });
ok("sign-in works", signin.status === 200 && signin.cookie.includes("session_token"), `status ${signin.status}`);
const cookie = signin.cookie;

// Seed finished work: three bakery-named files, one invoice, one plain.
const PNG = Buffer.from(
  "89504e470d0a1a0a0000000d4948445200000001000000010806000000" +
  "1f15c4890000000d49444154789c6360f8cfc0f00f0004010100" +
  "5a4d2e2b0000000049454e44ae426082", "hex");
const seedFiles = [
  { name: `bakery-menu-${run}.png`, type: "image/png", bytes: PNG },
  { name: `bakery-song-${run}.mp3`, type: "audio/mpeg", bytes: Buffer.from(`ID3 bakery ${run}`) },
  { name: `bakery-plan-${run}.txt`, type: "text/plain", bytes: Buffer.from(`bakery plan ${run}`) },
  { name: `invoice-1042-${run}.txt`, type: "text/plain", bytes: Buffer.from(`invoice ${run}`) },
  { name: `zebra-note-${run}.txt`, type: "text/plain", bytes: Buffer.from(`zebra ${run}`) },
];
for (const f of seedFiles) {
  const res = await fetch(ORIGIN + "/api/buzzy/assets", {
    method: "POST",
    headers: { "content-type": f.type, "x-bz-path": f.name, origin: ORIGIN, cookie },
    body: f.bytes,
  });
  ok(`seed ${f.name}`, res.ok, `status ${res.status}`);
  await new Promise((r) => setTimeout(r, 1050)); // distinct created_at
}
const TOTAL = seedFiles.length;

const browser = await chromium.launch({ args: ["--no-sandbox"] });

async function signedPage(width, height) {
  const ctx = await browser.newContext({ viewport: { width, height } });
  const [name, value] = cookie.split("=");
  await ctx.addCookies([{ name, value: value.split(";")[0], domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax" }]);
  const page = await ctx.newPage();
  return { ctx, page };
}

const cardCount = (page) => page.locator("#finishedWork .fw-card").count();

for (const [w, h] of [[360, 640], [390, 844], [430, 932], [1280, 800]]) {
  console.log(`\n── viewport ${w}x${h} ──`);
  const { ctx, page } = await signedPage(w, h);

  // Condition 3, hardest leg first: type WHILE the list is still loading, on
  // ONE page load — no reload afterwards, or the page state is reset by the
  // probe itself.
  await page.goto(ORIGIN + "/buzzy/library", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#fwSearchInput", { timeout: 15000 });
  await page.click("#fwSearchInput");
  await page.keyboard.type("bak", { delay: 15 });
  // The count line only renders after the async load lands with a query active.
  await page.waitForSelector(".fw-count", { timeout: 15000 });
  const typing = await page.evaluate(() => ({
    value: document.getElementById("fwSearchInput").value,
    focused: document.activeElement === document.getElementById("fwSearchInput"),
    caret: document.getElementById("fwSearchInput").selectionStart,
  }));
  ok("typed text + focus + caret survive the async load (condition 3)",
    typing.value === "bak" && typing.focused && typing.caret === 3, JSON.stringify(typing));
  const liveCount = await page.locator(".fw-count").textContent();
  ok(`the live count line reads "3 of ${TOTAL} matches" while typing`,
    new RegExp(`3 of ${TOTAL} matches`).test(liveCount), `got "${liveCount}"`);
  ok("the grid narrowed under the mid-load query", (await cardCount(page)) === 3, `got ${await cardCount(page)}`);

  // Condition 1: case-insensitive and trimmed.
  await page.fill("#fwSearchInput", "  BAKERY  ");
  await page.waitForTimeout(200);
  const countLine = await page.locator(".fw-count").textContent().catch(() => "");
  ok(`"  BAKERY  " narrows to 3 of ${TOTAL} with a count line (condition 1)`,
    new RegExp(`3 of ${TOTAL} matches`).test(countLine) && (await cardCount(page)) === 3,
    `count line "${countLine}", cards ${await cardCount(page)}`);

  // Condition 2: a missing query is its own line.
  await page.fill("#fwSearchInput", "zzzqq");
  await page.waitForTimeout(200);
  const missText = await page.locator("#finishedWork").textContent();
  ok("a missing query shows \"nothing matches\", not \"Nothing finished yet\" (condition 2)",
    /Nothing matches/.test(missText) && !/Nothing finished yet/.test(missText), missText.slice(0, 90));

  // Esc clears; the Clear button is keyboard reachable.
  await page.click("#fwSearchInput");
  await page.keyboard.press("Escape");
  for (let i = 0; i < 40 && (await cardCount(page)) !== TOTAL; i++) await page.waitForTimeout(250);
  const valAfterEsc = await page.inputValue("#fwSearchInput");
  ok("Escape resets the query and the grid", valAfterEsc === "" && (await cardCount(page)) === TOTAL,
    `val "${valAfterEsc}" cards ${await cardCount(page)}`);

  // Condition 5 layout, measured while a query is live so the Clear button
  // is actually on screen.
  await page.fill("#fwSearchInput", "zebra");
  await page.waitForTimeout(200);
  const layout = await page.evaluate(() => {
    const el = document.getElementById("fwSearchInput");
    const r = el.getBoundingClientRect();
    const dock = document.getElementById("bzDock");
    const gr = dock ? dock.getBoundingClientRect() : null;
    const clear = document.getElementById("fwSearchClear");
    return {
      rect: { x: r.x, y: r.y, w: r.width, h: r.height },
      vw: window.innerWidth,
      scrollW: document.documentElement.scrollWidth,
      gearOverlap: gr ? !((r.x + r.width < gr.x) || (gr.x + gr.width < r.x) || (r.y + r.height < gr.y) || (gr.y + gr.height < r.y)) : null,
      label: !!document.querySelector("label[for='fwSearchInput']"),
      clearVisible: clear && clear.tagName === "BUTTON" && !!clear.offsetParent,
    };
  });
  ok("the input is visible and usable at " + w,
    layout.rect.w > 100 && layout.rect.h > 20 && layout.rect.y >= 0 && layout.rect.x >= 0, JSON.stringify(layout.rect));
  ok("no horizontal scroll at " + w, layout.scrollW <= layout.vw, `scrollWidth ${layout.scrollW} vs ${layout.vw}`);
  ok("the input is not under the settings dock at " + w, layout.gearOverlap === false, JSON.stringify(layout.gearOverlap));
  ok("the input has a real label at " + w, layout.label);
  ok("the Clear button is a real visible button at " + w, layout.clearVisible);
  await page.focus("#fwSearchClear");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(200);
  const valAfterClear = await page.inputValue("#fwSearchInput");
  ok("the Clear button is keyboard-usable and resets (condition 5)",
    valAfterClear === "", `val "${valAfterClear}"`);

  await ctx.close();
}

await browser.close();
console.log(failed ? `probe-library-search: ${failed} check(s) failed` : "probe-library-search: all checks passed");
process.exit(failed ? 1 : 0);
