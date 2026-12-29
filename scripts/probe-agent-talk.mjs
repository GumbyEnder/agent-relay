// Bots talking to each other, kept in sessions with both faces — in a real browser, signed in,
// against a production build and a stand-in model.
//
// Owner, 2026-11-30: "We are going to destroy the future where the agents can see the chats they
// have with one another in something called hive above the bots -- instead we will keep these in
// sessions -- Make it so that bots can speak with one another, and that when they do, they see each
// other's face. Like not the bots, but you will see in the session. The two faces of a box that
// spoke to each other in session onboard."
//
// Decided 2026-12-23: the Hive window comes back above BeeZilla, and the sessions stay as they are.
//
//   - the Hive waits above BeeZilla: a piece of it always shows, scrolling up shows the rest, both
//     open its window, and it lists every exchange below while the sessions keep theirs
//   - an agent asks BeeZilla (the stand-in model calls ask_bzilla when told "ask BeeZilla …"): while
//     it runs, the conversation shows the two faces and the question; then the exchange sits just
//     before the reply, the asker's face beside the question and BeeZilla's beside her answer; it
//     drags onto the Idea Board, and the board has a card that says who asked whom
//   - the session lists show that conversation with both faces: the agent's panel, BeeZilla's panel
//     (she spoke in it), and the History tab; reopened, the conversation shows the exchange again
//   - BeeZilla asks an agent by name (ask_agent); an agent whose person names another agent asks
//     BeeZilla (or, with AGENT_TALK in agentTalk.ts switched back, that agent directly)
//   - on a phone the exchange fits the screen
//
// usage: BZ_FAKE_LLM=<stand-in model's address> node scripts/probe-agent-talk.mjs [origin]
//   (the server must have been started with BZ_CHAT_BASE_URL pointing at scripts/stand-in-model.mjs
//   and BZ_STARTER_AGENTS=bunny; BZ_PROBE_CDP, BZ_MAIL_LOG, BZ_PROBE_SHOTS as probe-agents.mjs).
//   CI runs it as `npm run test:agent-hive` (the step's old name; `test:agent-talk` is the same).
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
// Who an agent asks about another agent is one switch in the source the server was built from
// (agentTalk.ts AGENT_TALK): this probe checks whichever way it is set.
const setting = readFileSync(new URL("../src/lib/buzzy/agentTalk.ts", import.meta.url), "utf8").match(/onlyThroughBeezilla: (true|false)/);
if (!setting) throw new Error("agentTalk.ts no longer has onlyThroughBeezilla: tell this probe where the switch is");
const THROUGH = setting[1] === "true";

async function devSignIn() {
  const email = `probe-talk-${Date.now().toString(36)}@test.local`;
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
const browser = process.env.BZ_PROBE_CDP
  ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP)
  : await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1366, height: 860 } });
await context.addCookies([{
  name: cookie.slice(0, eq), value: cookie.slice(eq + 1),
  domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
}]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort()); // a probe is not a visit
const problems = [];
page.on("pageerror", (e) => problems.push("pageerror: " + String(e).slice(0, 200)));
page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) problems.push("console: " + m.text().slice(0, 200)); });

let fails = 0;
const check = (name, cond, detail) => {
  if (!cond) fails++;
  console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : "  " + JSON.stringify(detail).slice(0, 300)}`);
};
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const api = (method, path, body) => page.evaluate(async ([m, p, b]) => {
  const r = await fetch(p, { method: m, credentials: "same-origin", headers: { "content-type": "application/json" }, body: b === undefined ? undefined : JSON.stringify(b) });
  let json = null;
  try { json = await r.json(); } catch { json = null; }
  return { status: r.status, json };
}, [method, path, body]);
const send = async (text) => {
  await page.fill("#chatInput", text);
  await page.click("#chatSend");
};
// Replies only: the answer inside a bots' exchange says "Fake model reply" too, and comes first.
const replies = () => [...document.querySelectorAll("#chatMessages .bubble:not(.me):not(.streaming)")].filter((b) => /Fake model reply/.test(b.innerText)).length;
const replyCount = () => page.evaluate(replies);
const waitForReply = async (before) => {
  await page.waitForFunction(`(${replies.toString()})() > ${before}`, null, { timeout: 30000 });
  await page.waitForTimeout(500);
};
const talkAs = async (id) => {
  await page.click(`#bzAgents .bzag-item[data-agent="${id}"]`);
  if (id === "bzilla") await page.waitForFunction(() => !document.documentElement.getAttribute("data-bz-agent"), null, { timeout: 8000 });
  else await page.waitForFunction((x) => document.documentElement.getAttribute("data-bz-agent") === x, id, { timeout: 8000 }).catch(() => {});
  await page.waitForTimeout(700);
};
// The newest exchange in the conversation: who is in each row (face pictures), and what it says.
const newestTalk = () => page.evaluate(() => {
  const c = document.getElementById("chatMessages");
  const card = c && c.querySelector(".bz-talk:not(.is-asking)");
  if (!card) return null;
  const rows = [...card.querySelectorAll(".bz-talk-row")].map((r) => ({
    faces: r.querySelectorAll(".bz-faces .bzag-av").length,
    // BeeZilla's face is the top-left one standing still (agents.js beeStill, PR #569), a drawn
    // frame with no file name of its own: it is known by its mark.
    pics: [...r.querySelectorAll(".bz-faces img")].map((i) => (i.hasAttribute("data-bz-bee-still") || i.hasAttribute("data-bz-bee-face") ? "bzilla" : (i.getAttribute("src") || "").replace(/^.*\/zillas\//, ""))),
    ring: !!r.querySelector(".bz-faces .bzag-ring"),
    text: r.innerText.replace(/\s+/g, " ").trim(),
  }));
  // Document order of the conversation's pieces (newest turn first): the person's message, then
  // the exchange, then the reply.
  const kids = [...c.querySelectorAll(".bubble, .bz-talk")];
  const at = (n) => (n ? kids.indexOf(n) : -1);
  const reply = kids.find((n) => n.classList.contains("bubble") && !n.classList.contains("me") && /Fake model reply/.test(n.innerText));
  const mine = kids.find((n) => n.classList.contains("bubble") && n.classList.contains("me"));
  let dragCard = null;
  try { dragCard = JSON.parse(card.getAttribute("data-bz-card") || "null"); } catch { dragCard = null; }
  return { rows, order: [at(mine), at(card), at(reply)], live: !!c.querySelector(".bz-talk-live"), draggable: card.getAttribute("draggable") === "true", dragCard };
});

await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "load" });
await page.evaluate(() => { localStorage.removeItem("bz.agents.open"); });
await page.reload({ waitUntil: "load" });
await page.waitForSelector("#bzAgents .bzag-item");
await page.waitForTimeout(600);

// ── The Hive waits above BeeZilla ─────────────────────────────────────────────
// Decided 2026-12-23 (docs/decisions/the-hive-window-is-back.md): scrolling up shows it, and a
// small piece of it always shows, to press.
const hiveNow = () => page.evaluate(() => {
  const box = (n) => { if (!n) return null; const r = n.getBoundingClientRect(); return { l: Math.round(r.left), t: Math.round(r.top), r: Math.round(r.right), b: Math.round(r.bottom) }; };
  const sc = document.getElementById("bzagScroll"), peek = document.querySelector("#bzAgents .bzag-peek"), win = document.getElementById("bzHive");
  const p = peek && !peek.hidden ? box(peek) : null;
  const over = p ? document.elementFromPoint((p.l + p.r) / 2, (p.t + p.b) / 2) : null;
  return {
    order: [...document.querySelectorAll("#bzAgents .bzag-item")].slice(0, 2).map((n) => n.getAttribute("data-hive") ? "hive" : n.getAttribute("data-agent")),
    top: Math.round(sc.scrollTop), strip: box(sc), row: box(document.querySelector("#bzAgents .bzag-hive")), bee: box(document.querySelector('#bzAgents .bzag-item[data-agent="bzilla"]')),
    peek: p, pressable: !!(over && peek.contains(over)), logo: !!(peek && peek.querySelector("svg path")),
    win: box(win), lines: win ? [...win.querySelectorAll(".bzh-line")].map((n) => n.textContent) : [], faces: win ? win.querySelectorAll(".bzh-head .bz-faces .bzag-av").length : 0,
    empty: win ? (win.querySelector(".bzh-empty").hidden ? "" : win.querySelector(".bzh-empty").textContent) : "",
    focus: document.activeElement ? document.activeElement.id || document.activeElement.className : "", vw: innerWidth, vh: innerHeight, sideways: document.documentElement.scrollWidth > innerWidth,
    talkFaces: typeof (window.BeeZillaAgents || {}).fillFaces,
  };
});
let h = await hiveNow();
check("the Hive is the first row, above BeeZilla, and starts out of sight with BeeZilla whole under its piece",
  h.order.join() === "hive,bzilla" && h.top > 6 && h.row.t < h.strip.t && h.row.b <= h.bee.t + 1 && h.bee.t >= h.peek?.b - 1, h);
check("a small piece of the Hive shows at the top of the strip, with its logo, and can be pressed", !!h.peek && h.peek.b - h.peek.t >= 24 && h.pressable && h.logo, h);
check("the strip lends Talk its faces (BeeZillaAgents.fillFaces)", h.talkFaces === "function", h.talkFaces);
await shot("hive-1-piece");
await page.mouse.move(36, 300);
await page.mouse.wheel(0, -400);
await page.waitForFunction(() => document.getElementById("bzagScroll").scrollTop < 1, null, { timeout: 4000 }).catch(() => {});
await page.waitForTimeout(200);
h = await hiveNow();
check("scrolling up shows the Hive above BeeZilla, and the piece gives way to it", h.top === 0 && !h.peek && h.row.t >= h.strip.t && h.row.b <= h.bee.t + 1, h);
await shot("hive-2-scrolled-up");
await page.click("#bzAgents .bzag-hive");
await page.waitForFunction(() => /Nothing here yet/.test(document.querySelector("#bzHive .bzh-empty")?.textContent || ""), null, { timeout: 8000 }).catch(() => {});
h = await hiveNow();
check("pressing the Hive opens its window beside the strip; with nothing asked yet it says so", !!h.win && h.win.l >= h.strip.r - 1 && /Nothing here yet/.test(h.empty) && h.focus === "bzHive", h);
await page.keyboard.press("Escape");
h = await hiveNow();
check("Esc closes it and the keyboard is back on the Hive's row", !h.win && /bzag-hive/.test(h.focus), h);
await page.mouse.move(36, 300);
await page.mouse.wheel(0, 400);
await page.waitForFunction(() => { const p = document.querySelector("#bzAgents .bzag-peek"); return p && !p.hidden; }, null, { timeout: 4000 }).catch(() => {});
await page.click("#bzAgents .bzag-peek");
await page.mouse.click(700, 60);
await page.waitForTimeout(200);
check("the piece opens the same window, and a press outside does not close it", !!(await hiveNow()).win);
await page.click('#bzAgents .bzag-item[data-agent="bzilla"]');
await page.waitForSelector("#bzAgentPanel:not([hidden])");
check("BeeZilla's panel takes the Hive's place", !(await hiveNow()).win);
await page.evaluate(() => window.BeeZillaAgents.closePanel());
const hiveRoute = await api("POST", "/api/buzzy/agents/talk", { kind: "ask", body: "x" });
check("nothing can be written to the Hive from a page", hiveRoute.status >= 400, { status: hiveRoute.status });

// ── Two agents with a job ─────────────────────────────────────────────────────
const bunny = (await api("GET", "/api/buzzy/agents")).json.agents[0];
await api("POST", `/api/buzzy/agents/${bunny.id}/identity`, { text: "You're in charge of my calendars" });
const made = await api("POST", "/api/buzzy/agents", {});
const other = made.json && made.json.agent;
check("a second agent can be added", !!(other && other.id), made);
await api("POST", `/api/buzzy/agents/${other.id}/identity`, { text: "You're in charge of my receipts" });
await page.evaluate(() => window.BeeZillaAgents.refresh());
await page.waitForTimeout(600);
const bunnyName = (await api("GET", "/api/buzzy/agents")).json.agents.find((a) => a.id === bunny.id).name;
const otherName = (await api("GET", "/api/buzzy/agents")).json.agents.find((a) => a.id === other.id).name;

// Watch for the live card: the two faces show while the other bot is still thinking.
await page.evaluate(() => {
  window.__talkSeen = { asking: false, faces: 0 };
  new MutationObserver(() => {
    const live = document.querySelector("#chatMessages .bz-talk-live .bz-talk.is-asking");
    if (live) {
      window.__talkSeen.asking = true;
      window.__talkSeen.faces = Math.max(window.__talkSeen.faces, live.querySelectorAll(".bz-faces .bzag-av").length);
    }
  }).observe(document.body, { subtree: true, childList: true });
});

// ── An agent asks BeeZilla ────────────────────────────────────────────────────
await talkAs(bunny.id);
let n = await replyCount();
await send("Please ask BeeZilla which day this week is free");
await waitForReply(n);
const live = await page.evaluate(() => window.__talkSeen);
check("while BeeZilla thinks, the conversation already shows both faces and the question", live.asking && live.faces === 2, live);
let t = await newestTalk();
check("the exchange is in the conversation: the agent's face with its question, BeeZilla's face with her answer",
  !!t && t.rows.length === 2 && t.rows[0].faces === 1 && t.rows[1].faces === 1 &&
  t.rows[0].pics.some((p) => /^bunny/.test(p)) && t.rows[1].pics.some((p) => p === "bzilla") &&
  new RegExp(`${bunnyName} asked BeeZilla`).test(t.rows[0].text) && /which day this week is free/i.test(t.rows[0].text) &&
  /BeeZilla answered/.test(t.rows[1].text) && /Fake model reply/.test(t.rows[1].text), t);
check("it sits between the person's message and the reply it was asked for (and the live card is gone)", !!t && t.order[0] >= 0 && t.order[0] < t.order[1] && t.order[1] < t.order[2] && !t.live, t && { order: t.order, live: t.live });
check("it drags onto the Idea Board as a note that says who asked whom", !!t && t.draggable && t.dragCard && t.dragCard.kind === "note" && t.dragCard.title === `${bunnyName} asked BeeZilla`, t && t.dragCard);
const board = await page.evaluate(() => [...document.querySelectorAll(".wb-card")].map((x) => ({ name: x.querySelector(".wb-name")?.textContent || "", body: x.querySelector(".wb-body-text")?.textContent || "" })));
const boardCard = board.find((x) => new RegExp(`${bunnyName} asked 🐝 BeeZilla`).test(x.name));
check("the conversation's Idea Board has a card that says who asked whom, with their faces, the question and the answer",
  !!boardCard && /which day this week is free/.test(boardCard.body) && /BeeZilla: Fake model reply/.test(boardCard.body) && !board.some((x) => /^Ask (BeeZilla|an agent)$/.test(x.name)), board);
await shot("talk-1-agent-asked-beezilla");
const sessionId = await page.evaluate(() => localStorage.getItem("bz_session_id"));

// ── The session lists show both faces ─────────────────────────────────────────
// The agent's panel was open during the turn: it lists the conversation now, without reopening.
await page.waitForFunction((sid) => document.querySelector(`#bzAgentPanel .bzap-chat.bzap-talked[data-session="${sid}"]`), sessionId, { timeout: 10000 }).catch(() => {});
check("the open panel lists the conversation as soon as the bots have talked", await page.evaluate((sid) => !!document.querySelector(`#bzAgentPanel .bzap-chat.bzap-talked[data-session="${sid}"]`), sessionId));
const panelRow = async (agentId) => {
  await page.evaluate((id) => window.BeeZillaAgents.panel(id), agentId);
  await page.waitForFunction((sid) => document.querySelector(`#bzAgentPanel .bzap-chat[data-session="${sid}"]`), sessionId, { timeout: 10000 }).catch(() => {});
  return page.evaluate((sid) => {
    const row = document.querySelector(`#bzAgentPanel .bzap-chat[data-session="${sid}"]`);
    if (!row) return null;
    return {
      talked: row.classList.contains("bzap-talked"),
      faces: row.querySelectorAll(".bz-faces .bzag-av").length,
      pics: [...row.querySelectorAll(".bz-faces img")].map((i) => (i.hasAttribute("data-bz-bee-still") || i.hasAttribute("data-bz-bee-face") ? "bzilla" : (i.getAttribute("src") || "").replace(/^.*\/zillas\//, ""))),
      label: row.querySelector(".bz-faces")?.getAttribute("aria-label") || "",
    };
  }, sessionId);
};
let row = await panelRow(bunny.id);
check("the agent's panel lists the session with both faces, its own first", !!row && row.talked && row.faces === 2 && /^bunny/.test(row.pics[0] || "") && row.pics.some((p) => p === "bzilla"), row);
await shot("talk-2-agent-panel");
row = await panelRow("bzilla");
check("BeeZilla's panel lists it too, because she spoke in it", !!row && row.talked && row.faces === 2 && new RegExp(`${bunnyName} and BeeZilla`).test(row.label), row);
await shot("talk-3-beezilla-panel");
await page.evaluate(() => window.BeeZillaAgents.closePanel());

const listed = await api("GET", "/api/buzzy/sessions");
const mineListed = listed.json.sessions.find((s) => s.id === sessionId);
check("the sessions list names who spoke in it, the conversation's own bot first", !!mineListed && JSON.stringify((mineListed.faces || []).map((f) => f.id)) === JSON.stringify([bunny.id, "bzilla"]), mineListed && mineListed.faces);

// History (the Talk page's History tab): the same faces.
await page.evaluate(() => window.bzBrowseSelect && window.bzBrowseSelect("history"));
await page.waitForFunction(() => document.querySelector(".ob-item-title .bz-faces"), null, { timeout: 10000 }).catch(() => {});
const hist = await page.evaluate(() => [...document.querySelectorAll(".ob-item-title")].filter((x) => x.querySelector(".bz-faces")).map((x) => x.querySelectorAll(".bz-faces .bzag-av").length));
check("the History tab shows the two faces on that conversation", hist.length >= 1 && hist[0] === 2, hist);

// Talk's sessions drawer: the same faces on that conversation's card.
await page.evaluate(() => document.getElementById("sessionsToggle")?.click());
await page.waitForFunction(() => document.querySelector("#sessionsList .session-card .bz-faces"), null, { timeout: 10000 }).catch(() => {});
const drawer = await page.evaluate(() => [...document.querySelectorAll("#sessionsList .session-card")].filter((c) => c.querySelector(".bz-faces")).map((c) => c.querySelectorAll(".bz-faces .bzag-av").length));
check("Talk's sessions drawer shows the two faces on that conversation", drawer.length >= 1 && drawer[0] === 2, drawer);
await shot("talk-3b-sessions-drawer");
await page.keyboard.press("Escape");
await page.evaluate(() => document.getElementById("sessionsClose")?.click());

// Reopened, the conversation shows the exchange again.
await page.reload({ waitUntil: "load" });
await page.waitForSelector("#bzAgents .bzag-item");
await page.waitForFunction(() => typeof window.bzOpenSession === "function", null, { timeout: 10000 });
await page.evaluate((sid) => window.bzOpenSession({ id: sid }), sessionId);
await page.waitForFunction(() => document.querySelector("#chatMessages .bz-talk .bz-faces"), null, { timeout: 10000 }).catch(() => {});
t = await newestTalk();
check("reopened from History, the conversation shows the exchange again with both faces", !!t && t.rows.length === 2 && t.rows[0].faces === 1 && t.rows[1].faces === 1 && t.order[1] < t.order[2], t);

// ── BeeZilla asks an agent ────────────────────────────────────────────────────
await talkAs("bzilla");
n = await replyCount();
await send(`Please ask ${bunnyName} what is on its list today`);
await waitForReply(n);
t = await newestTalk();
check("BeeZilla asking an agent by name shows her face with the question and the agent's with its answer",
  !!t && t.rows[0].pics.some((p) => p === "bzilla") && t.rows[1].pics.some((p) => /^bunny/.test(p)) &&
  new RegExp(`BeeZilla asked ${bunnyName}`).test(t.rows[0].text) && new RegExp(`${bunnyName} answered`).test(t.rows[1].text), t);
await shot("talk-4-beezilla-asked-agent");

// ── One agent and another ─────────────────────────────────────────────────────
await talkAs(bunny.id);
n = await replyCount();
await send(`Please ask ${otherName} what receipts are missing`);
await waitForReply(n);
t = await newestTalk();
if (THROUGH) check("an agent asked about another agent asks BeeZilla, never that agent itself",
  !!t && t.rows[0].pics.some((p) => /^bunny/.test(p)) && t.rows[1].pics.some((p) => p === "bzilla") &&
  new RegExp(`${bunnyName} asked BeeZilla`).test(t.rows[0].text) && t.rows[0].text.includes(otherName) && /BeeZilla answered/.test(t.rows[1].text), t);
else check("one agent asks another directly: both agents' faces, no BeeZilla in between",
  !!t && t.rows[0].pics.some((p) => /^bunny/.test(p)) && t.rows[1].ring && !t.rows[1].pics.some((p) => p === "bzilla") &&
  new RegExp(`${bunnyName} asked ${otherName}`).test(t.rows[0].text) && new RegExp(`${otherName} answered`).test(t.rows[1].text), t);
await shot("talk-5-agent-asked-agent");

// ── All of it is in the Hive too ──────────────────────────────────────────────
await page.click("#bzAgents .bzag-peek");
await page.waitForFunction(() => document.querySelectorAll("#bzHive .bzh-msg").length >= 6, null, { timeout: 8000 }).catch(() => {});
h = await hiveNow();
check("the Hive lists who asked whom from every conversation, newest at the bottom, each line with a face",
  h.lines.length === 6 && h.faces === 6 && h.lines[0] === `${bunnyName} asked BeeZilla` && h.lines[2] === `BeeZilla asked ${bunnyName}` && h.lines[5] === `${THROUGH ? "BeeZilla" : otherName} answered ${bunnyName}`, h);
await shot("hive-3-open");
// Lockdown: nothing goes to the Hive, and the open window says so in one line. Then it is as it was.
await api("PUT", "/api/buzzy/privacy", { mode: "lockdown" });
await page.waitForFunction(() => /Lockdown is on/.test(document.querySelector("#bzHive .bzh-empty")?.textContent || ""), null, { timeout: 12000 }).catch(() => {});
h = await hiveNow();
const trade = () => page.evaluate(() => { const a = document.querySelector("#bzHive .bzh-trade"); return { shown: !!a.getClientRects().length, href: a.getAttribute("href"), says: a.textContent }; });
check("in Lockdown the Hive says that Lockdown is on, and shows nothing else", h.empty === "Lockdown is on, so nothing goes to the Hive." && h.lines.length === 0 && !(await trade()).shown, h);
await shot("hive-3b-lockdown");
await api("PUT", "/api/buzzy/privacy", { mode: "advocate" });
await page.waitForFunction(() => document.querySelectorAll("#bzHive .bzh-msg").length >= 6, null, { timeout: 12000 }).catch(() => {});
check("out of Lockdown the Hive is as it was", (await hiveNow()).lines.length === 6);
{ const t = await trade(); check("the window leads to the page where other people's BeeZillas are", t.shown && t.href === "/buzzy/hive" && /^Trade with other people’s BeeZillas/.test(t.says), t); }
await page.click("#bzHive .bzh-x");
h = await hiveNow();
check("its X closes it and the keyboard is back on the piece", !h.win && /bzag-peek/.test(h.focus), h);

// ── On a phone ────────────────────────────────────────────────────────────────
// Loaded at phone size, the conversation open and the panel closed: the exchange fits inside the
// conversation (the conversation itself is a card on the Idea Board, which pans).
const lastSession = await page.evaluate(() => localStorage.getItem("bz_session_id"));
await page.setViewportSize({ width: 390, height: 844 });
await page.reload({ waitUntil: "load" });
await page.waitForFunction(() => typeof window.bzOpenSession === "function", null, { timeout: 10000 });
await page.evaluate((sid) => { window.BeeZillaAgents.closePanel(); window.bzOpenSession({ id: sid }); }, lastSession);
await page.waitForFunction(() => document.querySelector("#chatMessages .bz-talk .bz-faces"), null, { timeout: 10000 }).catch(() => {});
await page.waitForTimeout(500);
const fit = await page.evaluate(() => {
  const c = document.getElementById("chatMessages");
  const card = c && c.querySelector(".bz-talk");
  if (!card) return null;
  const r = card.getBoundingClientRect(), box = c.getBoundingClientRect();
  return { card: [Math.round(r.left), Math.round(r.right)], box: [Math.round(box.left), Math.round(box.right)], inner: c.scrollWidth <= c.clientWidth + 1, pageScroll: document.documentElement.scrollWidth <= innerWidth, faces: card.querySelectorAll(".bz-faces .bzag-av").length };
});
check("on a phone the exchange fits its conversation, faces and all, and the page does not scroll sideways",
  !!fit && fit.card[0] >= fit.box[0] - 1 && fit.card[1] <= fit.box[1] + 1 && fit.inner && fit.pageScroll && fit.faces === 2, fit);
await page.evaluate(() => document.querySelector("#chatMessages .bz-talk")?.scrollIntoView({ block: "center" }));
await shot("talk-6-phone");

for (const [w, tall] of [[390, 844], [320, 640]]) {
  await page.setViewportSize({ width: w, height: tall });
  await page.reload({ waitUntil: "load" });
  await page.waitForSelector("#bzAgents .bzag-hive", { state: "attached" });
  await page.waitForTimeout(500);
  await page.click("#bzAgentsTab");
  await page.waitForTimeout(400);
  h = await hiveNow();
  const x = await page.evaluate(() => { const n = document.querySelector("#bzAgents .bzag-close"), r = n.getBoundingClientRect(); return n.contains(document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2)); });
  check(`at ${w} the drawer shows the piece, a thumb tall, and the drawer's X still works`, !!h.peek && h.pressable && h.peek.b - h.peek.t >= 44 && x && h.bee.t >= h.peek.b - 1, h);
  await shot(`hive-4-drawer-${w}`);
  await page.click("#bzAgents .bzag-close");
  check(`at ${w} the drawer's X closes it`, await page.evaluate(() => !document.documentElement.classList.contains("bz-agents-drawer")));
  await page.waitForTimeout(300);
  await page.click("#bzAgentsTab");
  await page.waitForTimeout(400);
  await page.click("#bzAgents .bzag-peek");
  await page.waitForFunction(() => document.querySelectorAll("#bzHive .bzh-msg").length >= 6, null, { timeout: 8000 }).catch(() => {});
  h = await hiveNow();
  const wide = await page.evaluate(() => { const f = document.querySelector("#bzHive .bzh-feed"); return f.scrollWidth > f.clientWidth + 1; });
  check(`at ${w} the Hive fills the phone and nothing in it runs off the side`, !!h.win && h.win.l === 0 && h.win.r === w && h.win.b === tall && h.lines.length === 6 && !wide && !h.sideways, { ...h, wide });
  await shot(`hive-5-phone-${w}`);
  await page.click("#bzHive .bzh-x");
  h = await hiveNow();
  check(`at ${w} its X closes it, back to the tab that opens the drawer`, !h.win && h.focus === "bzAgentsTab", h.focus);
}

check("no page errors", problems.length === 0, problems.slice(0, 3));
console.log(fails ? `${fails} FAILED` : "ALL PASSED");
await context.close();
process.exit(fails ? 1 : 0);
