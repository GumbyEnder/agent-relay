// probe-board-resize-360.mjs — the 360-after-resize overflow guard.
//
// Defect (signed-in QA, BuzzyGrok 2026-12-16): open Talk at 1280, a reply draws the
// conversation card, then resize the viewport to 360 — the board stays at its old zoom
// and the card runs past the right edge (card left 148 right 506 at 360). A page first
// loaded at 360 always fit. Cause: onRoom() (the ResizeObserver + window-resize handler)
// repositions the rail/fly/gear/selbar/strip but never re-clamped the conversation card,
// so the card kept the width chatRoom() gave it at 1280. Fix: onRoom() now re-runs
// keepChatInView(chatCard), which re-clamps to the new room and steps the card back
// inside — moving the card, never the board.
//
// This probe reproduces the page's own path: it signs in, mounts the board, draws the
// card with BeeZillaWhiteboard.current().conversation() (the call voice-stage syncs on
// every reply), resizes 1280 -> 360, and measures the card's right edge.
//
// usage: BZ_PROBE_FILES=1 node scripts/probe-board-resize-360.mjs [origin]
//   BZ_PROBE_FILES=1 serves whiteboard.js/css from this checkout (no rebuild needed).
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8197").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";

async function devSignIn() {
  const email = `probe-360-${Date.now().toString(36)}@test.local`;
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

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
}

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const eqAt = cookie.indexOf("=");
const browser = await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
await context.addCookies([{
  name: cookie.slice(0, eqAt), value: cookie.slice(eqAt + 1),
  domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true,
  secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
}]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort());
if (process.env.BZ_PROBE_FILES) {
  for (const f of ["whiteboard.js", "whiteboard.css"]) {
    await page.route(new RegExp(`/buzzy/${f.replace(".", "\\.")}(\\?|$)`), (r) =>
      r.fulfill({ status: 200, contentType: f.endsWith(".js") ? "text/javascript" : "text/css", body: readFileSync(`public/buzzy/${f}`, "utf8") }));
  }
}
const pageErrors = [];
page.on("pageerror", (e) => pageErrors.push(String(e).slice(0, 200)));

await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#chatInput", { timeout: 30000 });
await page.waitForTimeout(1000);
// The board mounts on first chat interaction (the harness's path too).
await page.evaluate(() => document.getElementById("chatInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
await page.waitForFunction(() => window.BeeZillaWhiteboard && window.BeeZillaWhiteboard.current() && document.querySelector(".wb-canvas"), null, { timeout: 20000 });
await page.waitForTimeout(600);

// Draw the conversation card the way a reply does, then let it clamp at 1280.
await page.evaluate(() => window.BeeZillaWhiteboard.current().conversation());
await page.waitForTimeout(800);

const measure = () => page.evaluate(() => {
  const n = document.querySelector(".wb-k-chat");
  if (!n) return null;
  const r = n.getBoundingClientRect();
  return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width), vw: window.innerWidth };
});

const at1280 = await measure();
console.log("card @1280:", JSON.stringify(at1280));
if (!at1280) { console.log("FAIL  no conversation card at 1280 — conversation() did not draw one"); await browser.close(); process.exit(1); }

// Resize to phone width. The page's own onRoom (ResizeObserver + window resize) fires.
await page.setViewportSize({ width: 360, height: 844 });
await page.waitForTimeout(800);

const at360 = await measure();
console.log("card @360 :", JSON.stringify(at360));

check("conversation card still present after resize", !!at360, "no .wb-k-chat at 360");
if (at360) {
  check("card re-clamped inside the 360 viewport after resize", at360.right <= 362,
    `right=${at360.right} runs past 360 (width=${at360.width}, left=${at360.left}) — the pre-fix overflow`);
}
check("no page errors", pageErrors.length === 0, pageErrors.join(" | "));

await browser.close();
console.log(failures ? `\n${failures} FAILURE(S)` : "\nALL PASS");
process.exit(failures ? 1 : 0);