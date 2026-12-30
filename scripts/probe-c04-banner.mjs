// C-04 (room 15576): the chat-born payment reminder must open the draft
// banner with a working Approve, on the phone sizes and the desktop size.
//
// The repro on main: the model volunteered the whole reminder in prose, the
// banner never opened (no draft in the payload), and on the banner-open path
// the money check BLOCKED approval — "This draft names $80.00, and nobody
// supplied that number" — although the owner typed $80 in their own message.
//
// What this asserts, per size (360, 390, 430, 1280):
//   1. the owner's turn is typed into the REAL Talk page (so the transcript
//      holds the owner's own words), and the chat API is answered with the
//      repro-shaped response a go turn now returns: draft:true, the prose
//      reminder, a jobId, review rows — no paper, no confirmed brief;
//   2. #draftBanner is visible and not hidden;
//   3. the money check renders and the amount reads as the one the owner
//      typed — NOT "nobody supplied that number";
//   4. #approveDraft is ENABLED (the money check does not block), and the
//      draft body carries the reminder text.
// On main's build the same probe FAILS at step 3/4 on every size: the owner's
// $80 is not in the supplied set, so Approve stays disabled.
//
// usage: node scripts/probe-c04-banner.mjs [origin]
//   Signed-in pages need a session: set BZ_PROBE_COOKIE to a "name=value"
//   session cookie, or leave it unset against a local server and the probe
//   signs a throwaway account in through the dev magic-link inbox (BZ_MAIL_LOG,
//   default .data/outbound-mail.jsonl in the server's folder).
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:18974").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SIZES = [[360, 640], [390, 844], [430, 745], [1280, 900]];

const OWNER_TURN =
  "I need to send a payment reminder to Acme about invoice 1042 — it's $80 and it was due last Friday. Can you help me with it?";
const PROSE_DRAFT =
  "Subject: Friendly reminder — Invoice 1042 was due last Friday.\nThe outstanding balance is $80.00. Please arrange payment at your convenience.";

async function devSignIn() {
  const email = `probe-c04-${Date.now().toString(36)}@test.local`;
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
const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
await context.addCookies([{
  name: cookie.slice(0, eq), value: cookie.slice(eq + 1),
  domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true,
  secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
}]);

let failures = 0;
const fail = (m) => { failures++; console.log(`FAIL  ${m}`); };
const pass = (m) => console.log(`PASS  ${m}`);

for (const [w, h] of SIZES) {
  const label = `${w}x${h}`;
  const page = await context.newPage();
  await page.setViewportSize({ width: w, height: h });
  await page.route(/openpanel\.dev/, (r) => r.abort());
  // The turn the go step now answers: draft:true, the prose reminder, a job.
  await page.route(/\/api\/buzzy\/chat(\b|\?)/, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        ok: true,
        reply: PROSE_DRAFT,
        draft: true,
        done: true,
        jobId: "job_probe_c04_banner",
        oneMode: { step: "go", why: "probe" },
        timings: { totalMs: 10, model: "probe", surface: "text", lane: "text" },
      }),
    });
  });

  await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "networkidle" });
  const box = page.locator("#chatInput");
  const typed = await box.count();
  if (!typed) { fail(`${label}: no input to type into`); await page.close(); continue; }
  // Type the owner's own words for real, so the transcript carries them.
  await box.fill(OWNER_TURN);
  await box.press("Enter");
  await page.waitForTimeout(1500);

  const state = await page.evaluate(() => {
    const banner = document.getElementById("draftBanner");
    const approve = document.getElementById("approveDraft");
    const body = document.getElementById("draftBody");
    const list = document.getElementById("moneyCheck");
    return {
      bannerVisible: !!banner && !banner.classList.contains("hidden"),
      approveExists: !!approve,
      approveDisabled: approve ? approve.disabled : null,
      bodyText: body ? body.value : "",
      moneyRows: list ? list.innerText.replace(/\s+/g, " ").trim() : "",
    };
  });

  const bannerOk = state.bannerVisible;
  const moneyOk = /one you typed/i.test(state.moneyRows) && !/nobody supplied/i.test(state.moneyRows);
  const approveOk = state.approveExists && state.approveDisabled === false;
  const draftOk = state.bodyText.includes("$80.00") && /invoice 1042/i.test(state.bodyText);

  if (bannerOk) pass(`${label}: #draftBanner opens on the chat-born reminder`);
  else fail(`${label}: #draftBanner did not open`);
  if (moneyOk) pass(`${label}: the money check credits the owner's $80`);
  else fail(`${label}: money check says: ${state.moneyRows.slice(0, 140) || "(no rows)"}`);
  if (approveOk) pass(`${label}: Approve is enabled`);
  else fail(`${label}: Approve disabled=${state.approveDisabled}`);
  if (draftOk) pass(`${label}: the draft body holds the reminder`);
  else fail(`${label}: draft body: ${state.bodyText.slice(0, 80)}`);
  await page.close();
}

await browser.close();
console.log(failures === 0 ? "\nc04-banner: all checks passed" : `\nc04-banner: ${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
