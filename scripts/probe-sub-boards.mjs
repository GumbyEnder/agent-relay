// Sub-boards, in a real browser (docs/beezilla/SUB-BOARDS.md). Owner, 2026-12-24: "one board can
// orchestrate to another… when you click on that lesser session, it opens that board… as a
// separate tab… so you can go back a session again."
//   1. "Pass this to its own board: …" → BeeZilla answers at once, a sub-board card goes on the
//      board, the job runs there while the main conversation stays put, and the card says Done.
//   2. Press the card → its board opens as a second tab above Talk to BeeZilla, with what was
//      passed down and the answer. Press the first tab → back, nothing lost.
//   3. "Tell the venue board …" adds to that same sub-board, no second card.
//   4. A selected note, "New board with these" → a sub-board that waits.
//   5. A phone screen: the tabs fit.
// usage: node scripts/probe-sub-boards.mjs <origin>   with a server whose model is
// scripts/stand-in-model.mjs, and BZ_MAIL_LOG pointing at its dev inbox. BZ_SHOTS=<folder> keeps
// screenshots.
import { createRequire } from "node:module";
import { existsSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_SHOTS || "";

async function devSignIn() {
  const email = `probe-sub-${Date.now().toString(36)}@test.local`;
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
const eqAt = cookie.indexOf("=");
const browser = await chromium.launch({ args: ["--no-sandbox", "--mute-audio"], executablePath: process.env.BZ_CHROMIUM || undefined });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
await context.addCookies([{
  name: cookie.slice(0, eqAt), value: cookie.slice(eqAt + 1),
  domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
}]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort()); // a probe is not a visit

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
}
const errors = [];
page.on("pageerror", (e) => { errors.push(e.message); });
// A request the probe itself refuses (openpanel) logs "Failed to load resource"; other failures count.
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource: net::ERR_FAILED/.test(m.text())) errors.push(m.text()); });
page.on("requestfailed", (r) => { const why = r.failure()?.errorText || ""; if (!/openpanel\.dev/.test(r.url()) && !/ERR_ABORTED/.test(why)) errors.push(`${why} ${r.url()}`); });
page.on("response", (r) => { if (r.status() >= 500) errors.push(`${r.status()} ${r.url()}`); });
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

async function say(words) {
  await page.focus("#chatInput");
  await page.keyboard.type(words, { delay: 5 });
  await page.keyboard.press("Enter");
}
const talk = () => page.evaluate(() => [...document.querySelectorAll("#chatMessages .bubble")].map((b) => b.textContent.replace(/\s+/g, " ").trim()));
const tabs = () => page.evaluate(() => {
  const bar = document.getElementById("obTabs");
  if (!bar || bar.classList.contains("hidden")) return [];
  return [...bar.querySelectorAll(".ob-tab")].map((b) => ({ words: b.textContent.trim(), on: b.getAttribute("aria-current") === "page" }));
});
const cards = () => page.evaluate(() => [...document.querySelectorAll(".wb-world > .wb-k-session")].map((n) => ({
  label: n.getAttribute("aria-label"),
  badge: n.querySelector(".wb-badge")?.textContent || "",
  words: n.querySelector(".wb-sub-text")?.textContent || "",
})));
const until = (fn, arg, ms = 45000) => page.waitForFunction(fn, arg, { timeout: ms }).then(() => true).catch(() => false);

await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#chatInput:not([disabled])");

// 1. Pass a job down.
await say("Please pass this to its own board: find three venues for sixty people under 1500 dollars");
check("BeeZilla says it passed it down", await until(() => /passed that down to its own board/i.test(document.getElementById("chatMessages")?.textContent || "")), JSON.stringify(await talk()));
check("a sub-board card is on the board", await until(() => !!document.querySelector(".wb-world > .wb-k-session")));
check("…and its job finishes: the card says Done", await until(() => document.querySelector(".wb-world > .wb-k-session .wb-badge")?.textContent === "Done"), JSON.stringify(await cards()));
check("…with one short line in this conversation", await until(() => /Venue research is done:/.test(document.getElementById("chatMessages")?.textContent || "")), JSON.stringify(await talk()));
check("no tabs while only one board is open", (await tabs()).length === 0, JSON.stringify(await tabs()));
await page.waitForTimeout(800);
await page.evaluate(() => window.BeeZillaWhiteboard.current().fit());
await page.waitForTimeout(600);
await shot("1-main-with-card");

// 2. Open it as a tab, and go back.
const mainTalk = await talk();
await page.locator(".wb-world > .wb-k-session .wb-name").first().click();
check("pressing the card opens its board as a tab", await until(() => document.querySelectorAll("#obTabs:not(.hidden) .ob-tab").length === 2));
check("…the new tab is the one you are on", await until(() => document.querySelector('#obTabs .ob-tab[aria-current="page"]')?.textContent.includes("Venue research")), JSON.stringify(await tabs()));
check("…with what was passed down and the answer in its conversation", await until(() => /From the main board/.test(document.getElementById("chatMessages")?.textContent || "") && /Stand-in reply/.test(document.getElementById("chatMessages")?.textContent || "")), JSON.stringify(await talk()));
check("…and a way back on its board", await until(() => !!document.querySelector(".wb-world > .wb-k-session.wb-from")), JSON.stringify(await cards()));
await page.waitForTimeout(1200);
await page.evaluate(() => window.BeeZillaWhiteboard.current()?.fit());
await page.waitForTimeout(600);
await shot("2-sub-board-tab");
await page.locator("#obTabs .ob-tab").first().click();
check("the first tab goes back to the main board", await until(() => !!document.querySelector(".wb-world > .wb-k-session:not(.wb-from)") && /passed that down/.test(document.getElementById("chatMessages")?.textContent || "")), JSON.stringify(await talk()));
check("…with its conversation as it was", (await talk()).filter((t) => /passed that down/.test(t)).length === 1, JSON.stringify({ before: mainTalk, after: await talk() }));
await page.locator(".wb-world > .wb-k-session .wb-sub-open").first().click();
check("its Open button does the same", await until(() => document.querySelector('#obTabs .ob-tab[aria-current="page"]')?.textContent.includes("Venue research")), JSON.stringify(await tabs()));
await page.locator(".wb-world > .wb-k-session.wb-from .wb-sub-open").first().click();
check("Back on the sub-board returns too", await until(() => document.querySelector('#obTabs .ob-tab[aria-current="page"]')?.textContent.includes("Main board")), JSON.stringify(await tabs()));
// Its conversation is on screen (not just the tab lit) before typing into it.
await until(() => { const t = document.getElementById("chatMessages")?.textContent || ""; return /passed that down/.test(t) && !/From the main board/.test(t); });

// 3. Add to the same sub-board by name.
await page.waitForSelector("#chatInput:not([disabled])");
await say("Tell the venue board we only have five hundred dollars");
check("naming the sub-board adds to it", await until(() => /passed that to “Venue research”/i.test(document.getElementById("chatMessages")?.textContent || "")), JSON.stringify(await talk()));
await until(() => document.querySelector(".wb-world > .wb-k-session .wb-badge")?.textContent === "Done");
check("…without a second card", (await cards()).length === 1, JSON.stringify(await cards()));

// 4. Selected cards go down to a new sub-board that waits.
await page.evaluate(() => window.BeeZillaWhiteboard.current().addCard({ kind: "note", title: "Guest list", body: "Sixty people, four vegetarians.", user: true }));
await page.waitForTimeout(500);
await page.locator('.wb-world > .wb-card[aria-label="Note: Guest list"] .wb-name').click();
check("a selected card offers New board with these", await until(() => { const b = document.querySelector(".wb-sub-btn"); return !!b && !b.hidden && b.getBoundingClientRect().width > 0; }, null, 8000));
await page.locator(".wb-sub-btn").click();
check("…which makes a sub-board that waits", await until(() => [...document.querySelectorAll(".wb-world > .wb-k-session .wb-badge")].some((b) => b.textContent === "Waiting")), JSON.stringify(await cards()));
await page.evaluate(() => { window.scrollTo(0, 0); window.BeeZillaWhiteboard.current().fit(); });
await page.waitForTimeout(700);
await page.locator('.wb-world > .wb-k-session[aria-label^="Sub-board Guest list"] .wb-sub-open').click();
check("…and holds the card passed down", await until(() => !!document.querySelector('.wb-world > .wb-card[aria-label="Note: Guest list"]') && !!document.querySelector(".wb-world > .wb-k-session.wb-from")), JSON.stringify(await cards()));
check("three tabs, the newest in front", (await tabs()).length === 3 && (await tabs())[2].on, JSON.stringify(await tabs()));
await page.waitForTimeout(1800);
await shot("3-three-tabs");

// 5. A phone: the tabs fit across.
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(900);
const wide = await page.evaluate(() => ({ page: document.documentElement.scrollWidth, window: window.innerWidth, bar: document.getElementById("obTabs")?.getBoundingClientRect().right }));
check("on a phone the tabs stay on the screen", wide.page <= wide.window + 1 && wide.bar <= wide.window + 1, JSON.stringify(wide));
check("…in one line", await page.evaluate(() => document.getElementById("obTabs").getBoundingClientRect().height < 60), "the tab row is taller than one button");
check("…with the tab you are on in sight", await page.evaluate(() => { const bar = document.getElementById("obTabs").getBoundingClientRect(); const on = document.querySelector("#obTabs .ob-tab.primary").getBoundingClientRect(); return on.left >= bar.left - 1 && on.left < bar.right - 40; }), "the lit tab is off to the side");
await shot("4-phone");
await page.locator("#obTabs .ob-tab-x").last().click();
check("a tab's X closes it and goes to the first", await until(() => document.querySelectorAll("#obTabs:not(.hidden) .ob-tab").length === 2 && document.querySelector('#obTabs .ob-tab[aria-current="page"]')?.textContent.includes("Main board")), JSON.stringify(await tabs()));

check("no page errors", errors.length === 0, errors.slice(0, 5).join(" | "));
await browser.close();
console.log(failures ? `${failures} check(s) failed` : "all checks passed");
process.exit(failures ? 1 : 0);
