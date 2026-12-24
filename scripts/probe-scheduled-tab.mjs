// The Scheduled tab, in a real browser, signed in, on a production build (owner, 2026-12-08:
// "scheduled tasks. Should be one of the things in the Bizilla menu list next to history and
// inspiration … see all of the things that are recurring that happen for the current bot that you
// have selected … switch bots right then and there … from Code Monkey, it's recurring instead of
// from Bizilla").
//
//   - the tab sits next to History; it opens on the bot picked on the left (BeeZilla at first)
//   - a row of bots (with their faces) and All bots switches whose jobs show, right there
//   - a job made for Code Monkey shows under Code Monkey only; a job naming an agent the person
//     does not own is BeeZilla's
//   - picking another bot on the left moves the tab to that bot
//   - Pause and Turn back on work from the tab; on a phone the row still fits the screen
//
// usage: node scripts/probe-scheduled-tab.mjs [origin]
//   BZ_PROBE_CDP=<DevTools address>   drive that browser (the AI screen's windowless one)
//   SHOTS=<folder>                    keep screenshots
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

async function devSignIn() {
  const email = `probe-sched-${Date.now().toString(36)}@test.local`;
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
const shot = async (name) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }).catch(() => {});
};

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const api = (method, path, body) => fetch(`${ORIGIN}${path}`, {
  method, headers: { cookie, "content-type": "application/json", origin: ORIGIN }, body: body ? JSON.stringify(body) : undefined,
}).then((r) => r.json().catch(() => ({})));

// The person's bots, and three jobs: BeeZilla's, Code Monkey's, and one naming an agent that isn't theirs.
const agents = await api("GET", "/api/buzzy/agents");
const list = Array.isArray(agents.agents) ? agents.agents : [];
const monkey = list.find((a) => /monkey/i.test(a.name || "")) || list[0];
check("the person has another bot to schedule for", !!monkey, JSON.stringify(list.map((a) => a.name)));
const made = [
  await api("POST", "/api/buzzy/scheduled", { name: "Monday plan", prompt: "Plan my week from my notes", cadence: "weekly", dayOfWeek: 1, atMinute: 540, timeZone: "America/Chicago" }),
  await api("POST", "/api/buzzy/scheduled", { name: "Nightly code check", prompt: "Run the tests and list what broke", cadence: "daily", atMinute: 1320, timeZone: "America/Chicago", agentId: monkey && monkey.id }),
  await api("POST", "/api/buzzy/scheduled", { name: "Not my agent", prompt: "Say hello", cadence: "monthly", agentId: "ag_someone_else" }),
];
check("three jobs made", made.every((m) => m.ok), JSON.stringify(made));
const rows = (await api("GET", "/api/buzzy/scheduled")).scheduled || [];
const whose = (n) => (rows.find((r) => r.name === n) || {}).agent_id ?? null;
check("Code Monkey's job is Code Monkey's", whose("Nightly code check") === (monkey && monkey.id), JSON.stringify(rows.map((r) => [r.name, r.agent_id])));
check("a job naming someone else's agent is BeeZilla's", whose("Not my agent") === null && whose("Monday plan") === null);

const browser = process.env.BZ_PROBE_CDP ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP) : await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const eqAt = cookie.indexOf("=");
await context.addCookies([{ name: cookie.slice(0, eqAt), value: cookie.slice(eqAt + 1), domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax" }]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort());
// BZ_PROBE_FILES=1: the page's scripts and styles from this checkout, without a rebuild (quick checks).
if (process.env.BZ_PROBE_FILES) {
  for (const f of ["browse.js", "browse.css", "agents.js"]) {
    await page.route(new RegExp(`/buzzy/${f.replace(".", "\\.")}(\\?|$)`), (r) => r.fulfill({ status: 200, contentType: f.endsWith(".js") ? "text/javascript" : "text/css", body: readFileSync(`public/buzzy/${f}`, "utf8") }));
  }
}
const pageErrors = [];
page.on("pageerror", (e) => { pageErrors.push(String(e).slice(0, 300)); });
await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#chatInput", { timeout: 30000 });
await page.waitForTimeout(1500);

const tabs = await page.evaluate(() => [...document.querySelectorAll("#bzTabs [data-tab]")].map((b) => b.getAttribute("data-tab")));
check("Scheduled sits next to History in the row", tabs.indexOf("scheduled") === tabs.indexOf("history") + 1, JSON.stringify(tabs));
await page.locator('#bzTabs [data-tab="scheduled"]').click();
await page.waitForSelector(".bz-sched-bot", { timeout: 15000 }).catch(() => {});
await page.waitForTimeout(500);
const state = () => page.evaluate(() => ({
  bots: [...document.querySelectorAll(".bz-sched-bot")].map((b) => ({ id: b.getAttribute("data-bot"), name: (b.getAttribute("aria-label") || "").split(":")[0], on: b.getAttribute("aria-checked") === "true", n: b.querySelector(".bz-sched-count")?.textContent, face: !!b.querySelector("img, [data-bz-faces], .bzag-faces, svg") })),
  titles: [...document.querySelectorAll(".bz-sched-list .ob-item-title")].map((t) => t.textContent),
  empty: document.querySelector(".bz-sched-list .ob-empty")?.textContent || "",
}));
let s = await state();
check("the bots row: BeeZilla, the person's bots, and All bots", s.bots[0]?.id === "bzilla" && s.bots.some((b) => b.id === (monkey && monkey.id)) && s.bots[s.bots.length - 1]?.id === "all", JSON.stringify(s.bots));
check("each bot shows its face", s.bots.filter((b) => b.id !== "all").every((b) => b.face), JSON.stringify(s.bots));
check("it opens on BeeZilla (the bot picked on the left)", s.bots.find((b) => b.on)?.id === "bzilla", JSON.stringify(s.bots));
check("BeeZilla's repeating jobs, and nobody else's", s.titles.includes("Monday plan") && s.titles.includes("Not my agent") && !s.titles.includes("Nightly code check"), JSON.stringify(s.titles));
const sub = await page.evaluate(() => [...document.querySelectorAll(".bz-sched-list .ob-item")].find((i) => /Monday plan/.test(i.textContent))?.querySelector(".ob-item-sub")?.textContent || "");
check("when it repeats and when it runs next, in plain words", /Every week on Monday at 9:00 am/.test(sub) && /next /.test(sub), sub);
await shot("01-scheduled-beezilla");

await page.locator(`.bz-sched-bot[data-bot="${monkey.id}"]`).click();
await page.waitForTimeout(300);
s = await state();
check("switching to Code Monkey right there shows its job", s.bots.find((b) => b.on)?.id === monkey.id && s.titles.join("|") === "Nightly code check", JSON.stringify(s));
await shot("02-scheduled-code-monkey");
await page.locator('.bz-sched-bot[data-bot="all"]').click();
await page.waitForTimeout(300);
s = await state();
check("All bots shows every job", s.titles.length === 3, JSON.stringify(s.titles));
// A bot with nothing: says so in one line.
const other = list.find((a) => a.id !== monkey.id);
if (other) {
  await page.locator(`.bz-sched-bot[data-bot="${other.id}"]`).click();
  await page.waitForTimeout(300);
  s = await state();
  check("a bot with nothing repeating says so", s.titles.length === 0 && new RegExp(`Nothing repeats for ${other.name} yet`).test(s.empty), JSON.stringify(s));
}

// The bot picked on the left: the tab follows it.
await page.locator('.bz-sched-bot[data-bot="bzilla"]').click();
await page.waitForTimeout(200);
await page.evaluate((id) => window.BeeZillaAgents.open(id), monkey.id);
await page.waitForTimeout(1500);
const back = await page.evaluate(() => (document.querySelector("#bzTabs [data-tab].on") || {}).getAttribute?.("data-tab"));
if (back !== "scheduled") await page.locator('#bzTabs [data-tab="scheduled"]').click().catch(() => {});
await page.waitForTimeout(800);
s = await state();
check("picking Code Monkey on the left moves the tab to Code Monkey", s.bots.find((b) => b.on)?.id === monkey.id && s.titles.join("|") === "Nightly code check", JSON.stringify(s));

// Pause, then turn it back on, from the tab.
await page.locator(".bz-sched-list [data-toggle]").first().click();
await page.waitForTimeout(800);
let row = await page.evaluate(() => { const i = document.querySelector(".bz-sched-list .ob-item"); return i ? { sub: i.querySelector(".ob-item-sub").textContent, btn: i.querySelector("[data-toggle]").textContent } : null; });
check("Pause pauses it", row && /Paused/.test(row.sub) && row.btn === "Turn back on", JSON.stringify(row));
const stored = ((await api("GET", "/api/buzzy/scheduled")).scheduled || []).find((r) => r.name === "Nightly code check");
check("…and the account has it paused", stored && stored.enabled === false, JSON.stringify(stored));
await page.locator(".bz-sched-list [data-toggle]").first().click();
await page.waitForTimeout(800);
row = await page.evaluate(() => { const i = document.querySelector(".bz-sched-list .ob-item"); return i ? { sub: i.querySelector(".ob-item-sub").textContent, btn: i.querySelector("[data-toggle]").textContent } : null; });
check("Turn back on turns it back on, with its next run", row && /next /.test(row.sub) && row.btn === "Pause", JSON.stringify(row));
const facesAfter = await page.evaluate(() => [...document.querySelectorAll(".bz-sched-bot")].filter((b) => b.getAttribute("data-bot") !== "all").every((b) => !!b.querySelector("img, [data-bz-faces], .bzag-faces, svg")));
check("the bots keep their faces after a pause", facesAfter);
await shot("03-after-pause");

// A phone: the row still fits, nothing scrolls sideways (the bot's panel put away first: on a
// phone it is a full-screen sheet).
await page.evaluate(() => { if (window.BeeZillaAgents && window.BeeZillaAgents.closePanel) window.BeeZillaAgents.closePanel(); });
await page.setViewportSize({ width: 390, height: 844 });
await page.waitForTimeout(800);
await page.evaluate(() => { const t = document.querySelector('#bzTabs [data-tab="scheduled"]'); if (t) t.scrollIntoView({ block: "center" }); });
await page.waitForTimeout(300);
const phone = await page.evaluate(() => {
  // It is open here, so it is always named in the row: as a tab, or on More when it lives there (2026-12-23).
  const tab = document.querySelector('#bzTabs [data-tab="scheduled"]');
  const t = tab && tab.hidden ? document.querySelector(".bz-places-more.on") : tab;
  const r = t && /Scheduled/.test(t.textContent) ? t.getBoundingClientRect() : null;
  return { tab: r ? { x: Math.round(r.x), right: Math.round(r.right), w: Math.round(r.width) } : null, sideways: document.scrollingElement.scrollWidth - innerWidth };
});
check("on a 390px phone the tab is on screen and nothing scrolls sideways", phone.tab && phone.tab.x >= 0 && phone.tab.right <= 390 && phone.sideways <= 1, JSON.stringify(phone));
// The places are one line on a phone too; the rest is under More (decided 2026-12-23).
const lines = await page.evaluate(() => {
  const items = () => [...document.querySelectorAll("#bzPlaces .bz-tabs > *, #bzPlaces .bz-places > *")].filter((n) => n.offsetParent);
  // Centres, not tops: More is a button beside the tabs.
  return new Set(items().map((n) => { const r = n.getBoundingClientRect(); return Math.round((r.top + r.bottom) / 2 / 8); })).size;
});
console.log("      phone rows of places:", JSON.stringify(lines));
check("on a phone the places take one line", lines === 1, String(lines));
await shot("04-phone");

// A bot that is removed: its jobs still run, so they show under BeeZilla, never under no one.
if (other) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await api("POST", "/api/buzzy/scheduled", { name: "Bunny tidy", prompt: "Tidy the board", cadence: "weekly", agentId: other.id });
  const gone = await api("DELETE", `/api/buzzy/agents/${encodeURIComponent(other.id)}`);
  await page.evaluate(() => { if (window.BeeZillaAgents && window.BeeZillaAgents.refresh) window.BeeZillaAgents.refresh(); });
  await page.waitForTimeout(1200);
  await page.evaluate(() => window.bzBrowseSelect && window.bzBrowseSelect("scheduled"));
  await page.waitForTimeout(800);
  await page.locator('.bz-sched-bot[data-bot="bzilla"]').click().catch(() => {});
  await page.waitForTimeout(400);
  s = await state();
  check("a removed bot's job shows under BeeZilla", gone.ok !== false && s.titles.includes("Bunny tidy") && !s.bots.some((b) => b.id === other.id), JSON.stringify({ gone, s }));
}

check("no page errors", pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 3)));
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
await context.close().catch(() => {});
process.exit(failures ? 1 : 0);
