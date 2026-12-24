// Privacy notes, in a real browser, signed in, on a production build (owner, 2026-12-23, issue #874:
// "Just like on the board, we have that how it works on the left side. We would have a red line that
// goes to, here's a warning… It's just a passive background notification").
//
//   A. a Google key is saved in the real key window: the result says so, and under it, in calm words,
//      what we believe Google does with what is sent and how to make it private. Nothing is blocked
//   B. the board: nothing before the first conversation; after it a small card to the LEFT of the Chat
//      card with a red line to it, covering nothing, readable (16px) and pressable (44px)
//   C. it is not a card of the board: not saved, not selected, nothing starts under it; it follows the
//      Chat card, steps aside for a card, and stays in sight with Fit everything
//   D. Got it: gone, line and all, and still gone after a reload
//   E. Lockdown says where it stops, at once and without a reload, and Advocate takes it away again
//   F. two notes at most, one under the other
//   G. a phone (390, 360, 430): one line at the top of the Chat card, which opens
//   H. it asks after a reply and when something changed, never on a clock
//
// It boots the build itself, with an account of its own that is gone afterwards. No network: "Google" is
// scripts/stand-in-model.mjs, answering at Google's address inside that one server.
//
// usage: NODE_ENV=production npm run build && node scripts/probe-privacy-notes.mjs
//   SHOTS=<folder>       keep screenshots
//   BZ_PROBE_CDP=<addr>  drive that browser instead of starting one
//   BZ_PROBE_FILES=1     the page's scripts and styles from this checkout, without a rebuild
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SHOTS = process.env.SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });
const TMP = mkdtempSync(join(tmpdir(), "bz-privacy-notes-"));
const GOOGLE = "https://generativelanguage.googleapis.com/v1beta/openai";

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : "  — " + detail}`);
  if (!ok) failures += 1;
};
const freePort = () => new Promise((r) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const until = async (what, fn, ms = 30_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("waited too long for " + what);
    await new Promise((r) => setTimeout(r, 120));
  }
};

// ── the server, and "Google" ─────────────────────────────────────────────
const children = [];
const [modelPort, port] = [await freePort(), await freePort()];
const ORIGIN = `http://127.0.0.1:${port}`;
const standIn = join(TMP, "google.mjs");
writeFileSync(standIn, `
const real = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  return url.startsWith(${JSON.stringify(GOOGLE)}) ? real("http://127.0.0.1:${modelPort}/v1" + url.slice(${GOOGLE.length}), init) : real(input, init);
};
`);
const start = (args, env) => {
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env } });
  child.out = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", (d) => { child.out += d; });
  children.push(child);
  return child;
};
let browser = null;
const finish = async (code) => {
  await browser?.close().catch(() => {});
  for (const c of children) c.kill("SIGKILL");
  rmSync(TMP, { recursive: true, force: true });
  process.exit(code);
};
process.on("unhandledRejection", (e) => { console.log("FAIL  the check itself stopped: " + (e?.stack || e)); void finish(1); });

if (!existsSync(join(ROOT, ".output/server/index.mjs"))) { console.error("no .output/server/index.mjs: run `npm run build` first"); await finish(1); }
// PGlite's engine is not in the bundle, and a build makes .output new: without it the first question to the database fails.
mkdirSync(join(ROOT, ".output/server/_libs"), { recursive: true });
for (const f of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
  const src = join(ROOT, "node_modules/@electric-sql/pglite/dist", f);
  if (existsSync(src)) copyFileSync(src, join(ROOT, ".output/server/_libs", f));
}
start(["scripts/stand-in-model.mjs", "--port", String(modelPort), "--delay", "150"], {});
const app = start([".output/server/index.mjs"], {
  NODE_ENV: "production", PORT: String(port), NITRO_PORT: String(port), HOST: "127.0.0.1",
  BETTER_AUTH_URL: ORIGIN, BETTER_AUTH_TRUSTED_ORIGINS: ORIGIN, BETTER_AUTH_SECRET: "probe-privacy-notes-secret-of-32-chars-and-more",
  BZ_CONSUMER_HOSTS: "127.0.0.1", BZ_CONSUMER_ORIGIN: ORIGIN, BZ_DEFAULT_PLAN: "pro",
  AGENT_RELAY_DEV_MAIL: "1", AGENT_RELAY_MAIL_LOG_DIR: TMP,
  BZ_CHAT_BASE_URL: `http://127.0.0.1:${modelPort}/v1`, BZ_CHAT_KEY: "stand-in", BZ_CHAT_MODEL: "stand-in", BZ_EXTRACT_MODEL: "stand-in",
  // The key's address is not looked up: this check has no network.
  BZ_ALLOW_LOCAL_AI_KEY_URL: "1", NODE_OPTIONS: "--import=" + pathToFileURL(standIn).href,
});
await until("the server", async () => {
  if (app.exitCode !== null) throw new Error("the server stopped: " + app.out.slice(-1500));
  return (await fetch(ORIGIN + "/api/agent/health").catch(() => null))?.ok;
}, 60_000);

async function signIn(name) {
  const email = `${name}-${Date.now().toString(36)}@test.local`;
  const r = await fetch(ORIGIN + "/api/auth/sign-in/magic-link", { method: "POST", headers: { "content-type": "application/json", origin: ORIGIN }, body: JSON.stringify({ email, callbackURL: "/" }) });
  if (!r.ok) throw new Error("magic link: " + r.status);
  const log = join(TMP, "outbound-mail.jsonl");
  const link = await until("the sign-in mail", () => existsSync(log) && readFileSync(log, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.to === email)
    .map((m) => m.actionUrl || (m.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0]).find(Boolean));
  const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
  const cookie = v.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
  const api = async (method, path, body) => {
    const res = await fetch(ORIGIN + path, { method, headers: { cookie, origin: ORIGIN, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return res.json().catch(() => null);
  };
  return { cookie, api };
}

browser = process.env.BZ_PROBE_CDP ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP) : await chromium.launch({ executablePath: process.env.BZ_PROBE_CHROME || undefined, args: ["--no-sandbox"] });
async function open(person, width, height) {
  const phone = width < 600;
  const context = await browser.newContext({ viewport: { width, height }, isMobile: phone, hasTouch: phone });
  const at = person.cookie.indexOf("=");
  await context.addCookies([{ name: person.cookie.slice(0, at), value: person.cookie.slice(at + 1), url: ORIGIN, httpOnly: true, sameSite: "Lax" }]);
  await context.route(/openpanel\.dev/, (r) => r.abort());
  if (process.env.BZ_PROBE_FILES) {
    for (const f of ["privacy-notes.js", "privacy-notes.css", "whiteboard.js", "voice-stage.js"]) {
      await context.route(new RegExp(`/buzzy/${f.replace(".", "\\.")}(\\?|$)`), (r) => r.fulfill({ status: 200, contentType: f.endsWith(".js") ? "text/javascript" : "text/css", body: readFileSync(join(ROOT, "public/buzzy", f), "utf8") }));
    }
  }
  const page = await context.newPage();
  page.errors = [];
  page.asked = [];
  page.on("pageerror", (e) => page.errors.push(String(e).slice(0, 300)));
  page.on("request", (r) => { if (/\/api\/buzzy\/privacy-notes/.test(r.url())) page.asked.push(r.method() + " " + decodeURIComponent(new URL(r.url()).pathname)); });
  await page.goto(ORIGIN + "/buzzy/talk", { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#chatInput");
  await page.waitForTimeout(900);
  return page;
}
const shot = async (page, name) => { if (SHOTS) await page.screenshot({ path: join(SHOTS, name + ".png") }); };
const replies = (page) => page.evaluate(() => document.querySelectorAll("#chatMessages .bubble").length);
async function say(page, words) {
  const before = await replies(page);
  await page.locator("#chatInput").fill(words);
  await page.locator("#chatSend").click();
  await until("the reply to “" + words + "”", async () => (await replies(page)) >= before + 2 && page.evaluate(() => !document.getElementById("thinkingIndicator")));
}
// Everything that matters about where things are, in the window's own pixels.
const look = (page) => page.evaluate(() => {
  const box = (n) => { if (!n || !n.getClientRects().length) return null; const r = n.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };
  const words = (n) => (n ? n.innerText.replace(/\s+/g, " ").trim() : "");
  const line = document.querySelector(".bz-pn-line");
  const all = [...document.querySelectorAll(".wb-world > .wb-card")];
  const px = (n) => parseFloat(getComputedStyle(n).fontSize);
  return {
    notes: [...document.querySelectorAll(".bz-pn-stack > .bz-pn")].map((n) => ({ ...box(n), words: words(n), title: words(n.querySelector(".bz-pn-title")) })),
    line: line ? { ...box(line), stroke: getComputedStyle(line).stroke } : null,
    lines: document.querySelectorAll(".bz-pn-line").length,
    chat: box(document.querySelector(".wb-card.wb-k-chat")),
    trace: box(document.querySelector(".wb-card.wb-k-trace")),
    cards: all.map((n) => ({ ...box(n), id: n.dataset.id })),
    rail: box(document.querySelector(".wb-toolbar")),
    canvas: box(document.querySelector(".wb-canvas")),
    strip: box(document.querySelector(".wb-k-chat .bz-pn-strip")),
    bar: box(document.querySelector(".bz-pn-bar")), barWords: words(document.querySelector(".bz-pn-bar")),
    panel: box(document.querySelector(".bz-pn-panel")), panelWords: words(document.querySelector(".bz-pn-panel")),
    smallest: Math.min(...[...document.querySelectorAll(".bz-pn p, .bz-pn a, .bz-pn button, .bz-pn-bar")].filter((n) => n.getClientRects().length).map(px)),
    lowest: Math.min(...[...document.querySelectorAll(".bz-pn button, .bz-pn-bar")].map((n) => box(n)).filter(Boolean).map((b) => b.h)),
    cut: [...document.querySelectorAll(".bz-pn button span, .bz-pn-bar span, .bz-pn p")].filter((n) => n.getClientRects().length && n.scrollWidth > n.clientWidth + 1 && getComputedStyle(n).display !== "inline").length,
    sideways: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  };
});
const over = (a, b) => !!a && !!b && a.l < b.r - 1 && b.l < a.r - 1 && a.t < b.b - 1 && b.t < a.b - 1;
const noteThere = (page, title) => until(`the note “${title}”`, async () => (await look(page)).notes.some((n) => n.title === title), 12_000).then(() => page.waitForTimeout(550));

// ── A. right after connecting an AI ──────────────────────────────────────
console.log("A. The key window");
const ana = await signIn("ana");
const page = await open(ana, 1366, 900);
await page.evaluate(() => window.bzOpenKeyDialog());
await page.waitForFunction(() => document.querySelectorAll(".ob-dialog [name=provider] option").length > 1);
await page.selectOption(".ob-dialog [name=provider]", "custom");
await page.fill(".ob-dialog [name=baseUrl]", GOOGLE);
await page.fill(".ob-dialog [name=apiKey]", "stand-in-google-key-0001");
await page.click(".ob-dialog button[type=submit]");
await page.waitForSelector(".ob-key-note .bz-pn");
await page.waitForTimeout(300);
const key = await page.evaluate(() => {
  const r = (n) => n.getBoundingClientRect();
  const note = document.querySelector(".ob-key-note .bz-pn"), result = document.querySelector(".ob-key-msg");
  return { result: result.textContent, words: note.innerText.replace(/\s+/g, " "), under: r(note).top >= r(result).bottom, go: document.querySelector(".ob-dialog button[type=submit]").disabled, buttons: note.querySelectorAll("button").length };
});
await shot(page, "1-key-window-1366");
check("the key works, and the result says so first", /Saved and working/.test(key.result) && key.under, JSON.stringify(key));
check("the note says how we read its terms, and which ones", /You plugged in Google/.test(key.words) && /As we read its terms, Google uses/.test(key.words) && /March 23, 2026/.test(key.words), key.words);
check("nothing is blocked", key.go === false);
await page.click(".ob-key-note .bz-pn-how");
check("how to make it private opens in place", /Turn on billing/.test(await page.innerText(".ob-key-note .bz-pn-fix")) && (await page.getAttribute(".ob-key-note .bz-pn-more", "href")) === "https://ai.google.dev/gemini-api/terms");
await shot(page, "2-key-window-opened-1366");
await page.keyboard.press("Escape");
check("Esc closes the window as always", (await page.locator(".ob-dialog").count()) === 0);

// ── B. the board ─────────────────────────────────────────────────────────
console.log("B. The board");
await page.locator("#chatInput").click();
await page.waitForSelector(".wb-canvas");
await page.waitForTimeout(700);
check("nothing on the board before the first conversation", (await look(page)).notes.length === 0);
await say(page, "Make a plan for selling my logos");
await noteThere(page, "You plugged in Google");
let v = await look(page);
await shot(page, "3-board-1366");
const [note] = v.notes;
check("after the first conversation the note is there, once", v.notes.length === 1 && /As we read its terms, Google uses/.test(note.words), JSON.stringify(v.notes));
check("it sits to the left of the Chat card", note.r < v.chat.l && note.t < v.chat.b && note.b > v.chat.t, JSON.stringify({ note, chat: v.chat }));
check("a red line joins the two", v.lines === 1 && v.line.stroke === "rgb(224, 122, 122)" && Math.abs(v.line.r - v.chat.l) < 3 && Math.abs(v.line.l - note.r) < 12, JSON.stringify(v.line));
check("it is wholly in sight, clear of the tools", note.l >= v.rail.r && note.t >= v.canvas.t && note.b <= v.canvas.b, JSON.stringify({ note, rail: v.rail, canvas: v.canvas }));
check("the Chat card and How it works are still in sight, and nothing is covered", !!v.trace && v.trace.r <= v.canvas.r && v.chat.r <= v.canvas.r && !v.cards.some((c) => over(c, note)), JSON.stringify({ trace: v.trace, cards: v.cards }));
check("its words are 16px or more and its buttons 44px or more, nothing cut off", v.smallest >= 16 && v.lowest >= 44 && v.cut === 0, JSON.stringify({ smallest: v.smallest, lowest: v.lowest, cut: v.cut }));

// ── C. not a card of the board ───────────────────────────────────────────
console.log("C. Beside the board's cards, never one of them");
await page.click(".bz-pn-how");
await page.waitForTimeout(250);
v = await look(page);
await shot(page, "4-board-opened-1366");
check("how to make it private opens in place, over nothing", /Turn on billing/.test(v.notes[0].words) && !v.cards.some((c) => over(c, v.notes[0])), JSON.stringify(v.notes[0]));
await page.click(".bz-pn-how");
await page.waitForTimeout(150);
v = await look(page);
await page.mouse.move(v.notes[0].l + 60, v.notes[0].t + 60);
await page.mouse.down();
await page.mouse.move(v.chat.r + 40, v.chat.t + 80, { steps: 6 });
const boxing = await page.evaluate(() => { const m = document.querySelector(".wb-marquee"); return !!m && !m.hidden; });
await page.mouse.up();
v = await look(page);
check("dragging it moves and selects nothing", !boxing && Math.abs(v.notes[0].l - note.l) < 2 && (await page.locator(".wb-card.wb-on").count()) === 0);
await page.evaluate(() => document.querySelector(".wb-canvas").focus());
await page.keyboard.press("Control+a");
const all = await page.evaluate(() => ({ on: document.querySelectorAll(".wb-card.wb-on").length, cards: document.querySelectorAll(".wb-world > .wb-card").length, note: !!document.querySelector(".bz-pn.wb-on, .bz-pn .wb-handle") }));
check("Select all takes the board's cards and not the note", all.on === all.cards && !all.note, JSON.stringify(all));
await page.keyboard.press("Escape");
const session = await page.evaluate(() => window.bzTabSession());
await page.waitForTimeout(1900);   // the board is saved to the account a moment after a change
const kept = JSON.stringify(await ana.api("GET", "/api/buzzy/whiteboards/" + session));
const here = await page.evaluate((id) => localStorage.getItem("bz.board." + id) || "", session);
check("it is not in the board that is saved, here or in the account", kept.length > 200 && !/plugged in|privacy note|bz-pn/i.test(kept) && here.length > 200 && !/plugged in|privacy note/i.test(here));
check("BeeZilla is not told about it as part of the board", !/plugged in Google/i.test(await page.evaluate(() => { const b = window.BeeZillaWhiteboard.current(); return b.instructions() + JSON.stringify(b.seeing()); })));
// The Chat card moves: the note goes along.
const grip = await page.evaluate(() => { const r = document.querySelector(".wb-chat-bar").getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; });
await page.mouse.move(grip.x, grip.y);
await page.mouse.down();
await page.mouse.move(grip.x + 60, grip.y + 50, { steps: 5 });
await page.mouse.up();
const moved = await look(page);
check("it goes where the Chat card goes, line and all", Math.abs(moved.notes[0].l - v.notes[0].l - 60) < 3 && Math.abs(moved.line.r - moved.chat.l) < 3, JSON.stringify({ was: v.notes[0].l, now: moved.notes[0].l }));
// A card is put where the note is: the note steps aside.
await page.evaluate(() => window.BeeZillaWhiteboard.current().addCard({ kind: "note", title: "Logo prices", body: "From 200" }));
await page.waitForTimeout(500);
const mine = (await look(page)).cards.find((c) => !["chat", "howitworks"].includes(c.id) && !moved.cards.some((m) => m.id === c.id));
await page.mouse.move(mine.l + 40, mine.b - 12);
const held = await page.evaluate(([x, y]) => { const n = document.elementFromPoint(x, y); return n && n.tagName + "." + n.className; }, [mine.l + 40, mine.b - 12]);
await page.mouse.down();
await page.mouse.move(moved.notes[0].l + 60, moved.notes[0].t + 30, { steps: 10 });
await page.mouse.up();
await page.waitForTimeout(200);
v = await look(page);
await shot(page, "5-steps-aside-1366");
check("a card put where the note is: the note steps aside", v.cards.find((c) => c.id === mine.id).l < moved.notes[0].r && !v.cards.some((c) => over(c, v.notes[0])), JSON.stringify({ was: mine, held, card: v.cards.find((c) => c.id === mine.id), note: v.notes[0] }));
await page.evaluate(() => window.BeeZillaWhiteboard.current().fit());
await page.waitForTimeout(500);
v = await look(page);
check("Fit everything keeps it in sight", v.notes[0].l >= v.rail.r - 1 && v.notes[0].b <= v.canvas.b && v.notes[0].t >= v.canvas.t, JSON.stringify({ note: v.notes[0], canvas: v.canvas }));

// ── D. Got it ────────────────────────────────────────────────────────────
console.log("D. Got it");
const quiet = page.asked.length;
await page.waitForTimeout(3000);
check("it does not ask on a clock", page.asked.length === quiet, JSON.stringify(page.asked.slice(quiet)));
await Promise.all([page.waitForResponse((r) => /\/gone$/.test(r.url()) && r.status() === 200), page.click(".bz-pn-ok")]);
v = await look(page);
check("the note goes, and its line with it", v.notes.length === 0 && v.lines === 0);
check("and it stays gone for the account", (await ana.api("GET", "/api/buzzy/privacy-notes?session=" + session)).notes.length === 0);
await say(page, "And one for my flyers");
await page.waitForTimeout(1100);
check("another reply does not bring it back", (await look(page)).notes.length === 0 && page.asked.filter((a) => a.startsWith("GET")).length > 1);

// ── E. Lockdown ──────────────────────────────────────────────────────────
console.log("E. The mode");
// The mode is one main setting and not on the board, so its button is out of sight while the board is open. It is
// pressed there all the same when somebody says "put me on lockdown" (pilot.js), and here it is pressed that way.
const mode = (m) => page.evaluate((to) => {
  document.querySelector("#privacyBtn").click();
  document.querySelector(`#privacyPop [data-mode="${to}"]`).click();
  document.querySelector("#privacyClose").click();
}, m);
await mode("lockdown");
await noteThere(page, "Your AI is outside Lockdown");
v = await look(page);
await shot(page, "6-lockdown-1366");
check("Lockdown says where it stops, and names the company", /What you write to your AI still goes to Google\./.test(v.notes[0].words), v.notes[0].words);
check("on the website it does not promise to keep things out of the cloud", !/cloud/i.test(v.notes[0].words), v.notes[0].words);
await mode("advocate");
check("back in Advocate it is gone at once", (await look(page)).notes.length === 0);

// ── F. two at once ───────────────────────────────────────────────────────
console.log("F. Two at once");
const two = [
  { id: "private:" + session, title: "This looks private", body: "It goes to Google to be answered. It stays out of what BeeZilla keeps and does on its own.", fix: "Use the BeeZilla app on your computer, with an AI that runs there, such as Ollama. Then what you write is answered on your own computer.", more: { label: "Get the BeeZilla app", href: "/buzzy/download" }, at: "2026-12-24T00:00:00.000Z" },
  { id: "link", title: "Shared by link", body: "Anyone with the link can read this board and this conversation, as they were when you shared them.", fix: "Press Share on the board. Under By link, press See the link, then Stop sharing. The link stops working and the copy is deleted.", at: "2026-12-24T00:00:00.000Z" },
];
const pretend = (p) => p.route(/\/api\/buzzy\/privacy-notes\?/, (r) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, notes: two }) }));
await pretend(page);
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForSelector("#chatInput");
await page.waitForTimeout(900);
await say(page, "Write a friendly note to a customer");
await noteThere(page, "Shared by link");
v = await look(page);
await shot(page, "7-two-notes-1366");
check("two notes, one under the other, each with its own line", v.notes.length === 2 && v.lines === 2 && v.notes[1].t >= v.notes[0].b && !v.cards.some((c) => v.notes.some((n) => over(c, n))), JSON.stringify(v.notes));
check("no errors on the page", page.errors.length === 0, page.errors.join(" | "));
await page.context().close();

// ── G. a phone ───────────────────────────────────────────────────────────
console.log("G. A phone");
for (const [width, height] of [[390, 844], [360, 780], [430, 932]]) {
  const who = await signIn("phone" + width);
  await who.api("PUT", "/api/buzzy/ai-key", { provider: "custom", baseUrl: GOOGLE, apiKey: "stand-in-google-key-0002", model: "", test: false });
  const p = await open(who, width, height);
  await say(p, "Make a plan for selling my logos");
  await until("the line", async () => (await look(p)).bar, 12_000);
  await p.waitForTimeout(400);
  let w = await look(p);
  await shot(p, `8-phone-${width}`);
  check(`${width}: one line at the top of the Chat card`, w.notes.length === 0 && /^Privacy note: You plugged in Google$/.test(w.barWords) && !w.panel && w.bar.h >= 44 && w.bar.h <= 60 && w.bar.l >= w.chat.l && w.bar.r <= w.chat.r + 1 && w.bar.t - w.chat.t < 60, JSON.stringify({ bar: w.bar, chat: w.chat, words: w.barWords }));
  await p.locator(".bz-pn-bar").tap();
  await p.waitForTimeout(250);
  w = await look(p);
  await shot(p, `9-phone-opened-${width}`);
  check(`${width}: it opens: the sentence and both buttons, readable`, /As we read its terms, Google uses/.test(w.panelWords) && w.smallest >= 16 && w.lowest >= 44 && w.cut === 0 && w.panel.b <= w.chat.b + 1, JSON.stringify({ panel: w.panel, chat: w.chat, smallest: w.smallest, lowest: w.lowest, cut: w.cut }));
  check(`${width}: nothing runs off the side`, w.sideways <= 0 && w.strip.l >= 0 && w.strip.r <= width, JSON.stringify({ sideways: w.sideways, strip: w.strip }));
  await p.locator(".bz-pn-how").tap();
  await p.waitForTimeout(200);
  const reach = await p.evaluate(() => { const s = document.querySelector(".bz-pn-panel"); s.scrollTop = s.scrollHeight; const b = document.querySelector(".bz-pn-ok").getBoundingClientRect(), r = s.getBoundingClientRect(); return b.bottom <= r.bottom + 1 && b.top >= r.top; });
  check(`${width}: opened all the way, Got it can still be reached`, reach);
  await shot(p, `10-phone-how-${width}`);
  await p.locator(".bz-pn-ok").tap();
  await p.waitForTimeout(300);
  w = await look(p);
  check(`${width}: Got it takes the line away`, !w.strip && !w.bar);
  check(`${width}: no errors on the page`, p.errors.length === 0, p.errors.join(" | "));
  await p.context().close();
}

console.log(failures ? `\n${failures} failed` : "\nprivacy notes: all of it holds");
await finish(failures ? 1 : 0);
