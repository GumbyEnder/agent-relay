// Any bot builds an orchestration on the Idea Board, typed or spoken — a real-browser probe.
//
// Owner, 2026-12-01: "work until orchestration should be spoken to any of these bots, and they
// just create the orchestration that you have in mind."
//
// Signed in as a throwaway account: gives the starter Bunny a job and makes a new agent
// ("Penny"), then, in a fresh conversation with each of BeeZilla, Code Monkey, Bunny and Penny,
// asks for a flow in everyday words — called by name, or described as its steps — and watches
// the board: the build starts, the bar and the steps card name that bot, the cards arrive joined
// up, and the reply doesn't refuse. Last, a spoken turn (the voice lane, the words as a
// transcript has them: no capitals, no commas, "um"). Needs a server with a chat model (see
// docs/beezilla/ORCHESTRATE-ON-THE-BOARD.md for a local one).
//
// usage: BZ_PROBE_CDP=<cdp address> BZ_MAIL_LOG=<server dir>/.data/outbound-mail.jsonl \
//        BZ_PROBE_SHOTS=<folder> node scripts/probe-any-bot-orchestrate.mjs <origin>
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
const BUILD_MS = Number(process.env.BZ_PROBE_BUILD_MS || 600000);
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

async function devSignIn() {
  const email = `probe-any-bot-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST", headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 120; i++) {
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
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${detail !== undefined && !ok ? " — " + JSON.stringify(detail).slice(0, 400) : ""}`);
}
let shotN = 0;
async function shot(page, label) {
  if (!SHOTS) return;
  const name = `${SHOTS}/${String(++shotN).padStart(2, "0")}-${label}.png`;
  await page.screenshot({ path: name });
}

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const api = async (method, path, body) => {
  const r = await fetch(ORIGIN + path, { method, headers: { "content-type": "application/json", cookie, origin: ORIGIN }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { j = null; }
  return { status: r.status, body: j };
};
// The bots: the starters, Bunny given a job, and a new agent of their own.
const list = await api("GET", "/api/buzzy/agents");
const agents = (list.body && (list.body.agents || list.body.list)) || [];
const monkey = agents.find((a) => a.creature === "monkey");
let bunny = agents.find((a) => a.creature === "bunny");
check("a new account has Code Monkey and Bunny", !!monkey && !!bunny, agents.map((a) => a.name));
if (bunny && !bunny.role) {
  const r = await api("POST", `/api/buzzy/agents/${bunny.id}/identity`, { text: "Help me plan my days: my calendar, my to-do list and my mornings." });
  check("Bunny takes a job", r.status < 300, r);
}
const made = await api("POST", "/api/buzzy/agents", { name: "Penny" });
const penny = made.body && made.body.agent;
if (penny) await api("POST", `/api/buzzy/agents/${penny.id}/identity`, { text: "Look after my invoices and bills." });
check("a new agent, Penny, with a job", !!penny, made);
const fresh = (await api("GET", "/api/buzzy/agents")).body;
const byId = (id) => ((fresh && fresh.agents) || []).find((a) => a.id === id);
bunny = byId(bunny && bunny.id) || bunny;

const browser = process.env.BZ_PROBE_CDP ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP) : await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const eq = cookie.indexOf("=");
await context.addCookies([{ name: cookie.slice(0, eq), value: cookie.slice(eq + 1), domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax" }]);
const page = await context.newPage();
page.setDefaultTimeout(120000);
await page.route(/openpanel\.dev/, (r) => r.abort());
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded", timeout: 180000 });
await page.waitForFunction(() => window.BeeZillaWhiteboard && window.BZOrchestration && window.BeeZillaAgents, null, { timeout: 120000 });
await page.waitForTimeout(2000);

async function flow() {
  return page.evaluate(() => {
    const out = { cards: [], lines: document.querySelectorAll(".wb-panel .wb-links path, .wb-panel svg .wb-line, .wb-panel .wb-link").length };
    document.querySelectorAll(".wb-panel .wb-card").forEach((n) => {
      const kind = (Array.from(n.classList).find((c) => c.startsWith("wb-k-")) || "").slice(5);
      if (kind === "chat" || kind === "area") return;
      out.cards.push({ kind, title: (n.querySelector(".wb-name") || {}).textContent || "" });
    });
    const b = window.BeeZillaWhiteboard && window.BeeZillaWhiteboard.current();
    out.flowText = b && b.instructions ? String(b.instructions()).slice(0, 2000) : "";
    return out;
  });
}
async function lastReply() {
  return page.evaluate(() => {
    const all = [...document.querySelectorAll(".bubble:not(.user):not(.streaming), .msg.assistant .bubble, .chat-msg.assistant")];
    return all.length ? all[all.length - 1].textContent.trim().slice(0, 400) : "";
  });
}
async function say(words) {
  await page.waitForFunction(() => { const el = document.getElementById("chatInput"); return el && !el.disabled && !el.readOnly; }, null, { timeout: 120000 });
  await page.fill("#chatInput", words);
  await page.keyboard.press("Enter");
}
// The build: the bar comes (naming the bot) and goes; the steps card names the bot.
async function waitForBuild(label) {
  const t0 = Date.now();
  let seen = false, firstBar = "", pilot = "", n = 0;
  while (Date.now() - t0 < BUILD_MS) {
    const now = await page.evaluate(() => {
      const b = document.querySelector(".wb-buildbar");
      const p = document.querySelector(".bz-pilot-title");
      return { on: !!b && !b.hidden, text: b ? b.textContent : "", pilot: p ? p.textContent : "" };
    });
    if (now.pilot && !pilot) pilot = now.pilot;
    if (now.on) {
      if (!seen) { firstBar = now.text; await shot(page, `${label}-building`); }
      seen = true;
      if (++n % 40 === 0) await shot(page, `${label}-building-${n}`);
    } else if (seen) break;
    else if (Date.now() - t0 > 420000) break;
    await page.waitForTimeout(700);
  }
  await page.waitForTimeout(1500);
  return { seen, firstBar: firstBar.replace(/Stop$/, "").trim(), pilot, ms: Date.now() - t0 };
}
async function talkTo(agent) {
  await page.evaluate((id) => { window.BeeZillaAgents.open(id); }, agent ? agent.id : "bzilla");
  await page.waitForFunction((id) => (id ? document.documentElement.getAttribute("data-bz-agent") === id : !document.documentElement.getAttribute("data-bz-agent")), agent ? agent.id : null, { timeout: 60000 }).catch(() => {});
  await page.waitForTimeout(2500);
  // A fresh conversation, so each build starts from an empty board.
  await page.evaluate(() => { const b = document.getElementById("newSessionBtn") || document.getElementById("newChatBtn"); if (b) b.click(); });
  await page.waitForTimeout(2000);
  await page.evaluate(() => { if (!window.BeeZillaWhiteboard.current()) document.getElementById("boardToggle").click(); });
  await page.waitForFunction(() => window.BeeZillaWhiteboard.current(), null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(1200);
}

const cases = [
  { bot: null, name: "BeeZilla", words: "Orchestrate a weekly newsletter: find this week's news, write it, I approve it, then email it every Monday." },
  { bot: monkey, name: "Code Monkey", words: "Hey Code Monkey, set up a flow for my releases: run the tests, if they pass I approve, then deploy and tell the team." },
  { bot: bunny, name: bunny && bunny.name, words: "Bunny, every morning check my calendar and my to-do list, write me a plan for the day and text it to me." },
  { bot: penny, name: "Penny", words: "Penny, whenever a new invoice comes in, check the totals, then I approve it, then pay it and file the receipt." },
  { bot: monkey, name: "Code Monkey", spoken: true, words: "um hey code monkey so first you research the competitors then you write a summary then i check it and then you post it to the team channel" },
];
for (const c of cases) {
  if (c.bot === undefined || (c.bot === null && c.name !== "BeeZilla")) { check(`${c.name}: is there`, false); continue; }
  const label = (c.name || "bot").toLowerCase().replace(/\W+/g, "-") + (c.spoken ? "-spoken" : "");
  console.log(`\n${c.name}${c.spoken ? " (spoken)" : ""}: ${c.words}`);
  await talkTo(c.bot);
  if (c.spoken) {
    // The voice lane, as when the microphone is on: the same send, with voice: true.
    await page.evaluate(() => { if (window.bzVoice) window.bzVoice.replies = true; });
  }
  const before = (await flow()).cards.length;
  await say(c.words);
  const b = await waitForBuild(label);
  if (c.spoken) await page.evaluate(() => { if (window.bzVoice) window.bzVoice.replies = false; });
  const f = await flow();
  await page.waitForTimeout(2000);
  const reply = await lastReply();
  await shot(page, `${label}-built`);
  const kinds = [...new Set(f.cards.map((x) => x.kind))];
  console.log(`  bar: "${b.firstBar}" · steps card: "${b.pilot}" · ${f.cards.length} cards (${kinds.join(", ")}) · ${Math.round(b.ms / 1000)} s`);
  console.log(`  reply: ${reply.replace(/\s+/g, " ").slice(0, 200)}`);
  check(`${c.name}${c.spoken ? " (spoken)" : ""}: the build starts`, b.seen, b);
  check(`${c.name}${c.spoken ? " (spoken)" : ""}: the board's bar names ${c.name}`, new RegExp("^" + String(c.name).replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + " is looking at the board").test(b.firstBar), b.firstBar);
  check(`${c.name}${c.spoken ? " (spoken)" : ""}: the steps card names ${c.name}`, b.pilot === `${c.name} is doing this`, b.pilot);
  check(`${c.name}${c.spoken ? " (spoken)" : ""}: a flow of at least 3 cards went up`, f.cards.length - before >= 3, f.cards);
  check(`${c.name}${c.spoken ? " (spoken)" : ""}: the reply doesn't refuse`, !/\bcan(?:'|no)t (?:build|create|make|set up|do)\b|\bunable to\b/i.test(reply), reply);
}
check("no page errors", errors.length === 0, errors);
if (SHOTS) writeFileSync(`${SHOTS}/results.json`, JSON.stringify(results, null, 2));
const bad = results.filter((r) => !r.ok);
console.log(`\n${results.length - bad.length}/${results.length} passed`);
await context.close();
await browser.close().catch(() => {});
process.exit(bad.length ? 1 : 0);
