// The three privacy modes do what their words say (owner, 2026-11-28), in a real browser,
// two real signed-in people, against a built server.
//   1. Hovering each mode shows the owner's sentence; everyone starts on Advocate.
//   2. Choosing Open asks first: "Not now" changes nothing; "Yes, share my boards" shares.
//   3. Advocate (Cat): Inspiration has its three panels (owner, 2026-12-23), and Ann's matching board
//      stands first in "From the greater community", with why.
//   4. Look opens the board read only; a click outside does not close it; Esc does.
//   5. Build on it: a copy in Cat's account; she adds and improves; Send back my changes.
//   6. Ann sees "Changes sent to you", what would change, and Accept adds it to her board.
//   7. Lockdown hides the wall and Ann's boards stop being shared at once.
//   8. A phone (375 px): the confirm panel fits.
// usage: node scripts/probe-open-boards.mjs [origin]   (BZ_MAIL_LOG=<server>/.data/outbound-mail.jsonl,
//        BZ_SHOT=<folder> writes a picture of each state)
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOT = process.env.BZ_SHOT || "";
if (SHOT) mkdirSync(SHOT, { recursive: true });

async function devSignIn(who) {
  const email = `probe-${who}-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, name: who, callbackURL: "/" }),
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

// BZ_CHROME=<path to a Chrome> when Playwright's own browser is not installed.
const browser = await chromium.launch({ args: ["--no-sandbox"], ...(process.env.BZ_CHROME ? { executablePath: process.env.BZ_CHROME } : {}) });
const errors = [];
async function personPage(who, viewport = { width: 1366, height: 900 }) {
  const cookie = await devSignIn(who);
  const eq = cookie.indexOf("=");
  const context = await browser.newContext({ viewport });
  await context.addCookies([{
    name: cookie.slice(0, eq), value: cookie.slice(eq + 1),
    domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: false, sameSite: "Lax",
  }]);
  const page = await context.newPage();
  await page.route(/openpanel\.dev/, (r) => r.abort());
  page.on("pageerror", (e) => errors.push(`${who}: ${String(e).slice(0, 200)}`));
  const api = async (method, p, data) => {
    const res = await context.request.fetch(ORIGIN + p, { method, data, headers: data ? { "content-type": "application/json" } : {} });
    return { status: res.status(), json: await res.json().catch(() => null) };
  };
  return { page, context, api };
}
const checks = {};
const note = (name, ok, detail) => { checks[name] = { ok: !!ok, detail: ok ? undefined : detail }; };
const shot = (page, name) => (SHOT ? page.screenshot({ path: path.join(SHOT, name + ".png") }) : Promise.resolve());
const card = (id, title, body = "", extra = {}) => ({ id, kind: "note", title, body, url: "", x: 0, y: 0, ...extra });
const board = (cards, links = []) => ({ v: 2, cards, links, view: { x: 0, y: 0, z: 1 } });
const WORDS = {
  advocate: "BeeZilla looks for opportunities for collaboration between your account and others, to your benefit.",
  lockdown: "BeeZilla goes the extra mile to protect your data: no web lookups, and no music, picture or 3D makers. The Inspiration wall is hidden, nothing goes to the Hive, and the app sends none of your work up to your cloud account. But your messages still reach the AI provider that answers you, and any voice goes through BeeZilla's speech AI; with your own AI key, yours, or it is off. On the website, your work is already in your cloud account.",
  open: "Your boards and work are shared with everyone, so they can build on your work and send you back positive changes.",
};

async function openTalk(page) {
  await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "load" });
  await page.waitForFunction(() => window.bzPrivacy && document.getElementById("privacyBtn") && window.BeeZillaOpenBoards, null, { timeout: 30000 });
  await page.waitForTimeout(1200);
}
// The mode is chosen in Settings, behind the gear (owner, 2026-12-24).
async function openMode(page) {
  if (!(await page.locator("#bzSettings").isVisible())) await page.locator("#bzGear").click();
  if (await page.locator("#privacyPop.hidden").count()) await page.locator("#bzSettings #privacyBtn").click();
}
async function closeMode(page) {
  if (await page.locator("#privacyClose").isVisible()) await page.locator("#privacyClose").click();
  await page.locator("#bzSettings .bzs-close").click();
}
async function openInspiration(page) {
  await page.evaluate(() => window.scrollTo(0, 0));
  const tab = page.locator('[data-tab="inspiration"]').first();
  await tab.click();
  await page.waitForSelector('[data-panel="community"][aria-busy="false"]', { timeout: 20000 });
  await page.waitForTimeout(1500);
}

// ── Ann shares; Cat stays on Advocate ────────────────────────────────────
const ann = await personPage("Ann");
const cat = await personPage("Cat");

// Ann's board: a bakery launch. Cat's: a cafe with bakery treats and a logo on cups. Each in a
// real conversation (the board in front of a new conversation is emptied by every visit).
async function conversation(p, title) {
  const r = await p.api("POST", "/api/buzzy/sessions", { title });
  const id = (r.json && (r.json.id || (r.json.session && r.json.session.id))) || "";
  if (!id) throw new Error("no conversation: " + JSON.stringify(r));
  return id;
}
const annBoard = await conversation(ann, "Bakery launch plan");
const catBoard = await conversation(cat, "My cafe menu");
// A real picture of Ann's, on her board: the work that Open shares with the board.
// A 320×200 picture: a yellow field with a dark band, so a person can see it on the page.
function makePng(w, h) {
  const zlib = require("node:zlib");
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const rows = [];
  for (let y = 0; y < h; y++) { const row = [0]; for (let x = 0; x < w; x++) { const band = y > h * 0.4 && y < h * 0.6; row.push(band ? 30 : 255, band ? 30 : 193, band ? 30 : 7); } rows.push(Buffer.from(row)); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
const PNG = makePng(320, 200);
const upRes = await ann.context.request.fetch(ORIGIN + "/api/buzzy/assets", { method: "POST", data: PNG, headers: { "content-type": "image/png", "x-bz-path": "bakery-logo.png" } });
const up = await upRes.json().catch(() => ({}));
const picId = up && (up.id || (up.asset && up.asset.id));
note("0: Ann's picture is stored", upRes.status() < 300 && !!picId, up);
const put1 = await ann.api("PUT", `/api/buzzy/whiteboards/${annBoard}`, { state: board([
  card("a1", "Bakery logo", "Warm yellow, a wheat sheaf", { x: 40, y: 40 }),
  card("a2", "Opening day", "Free croissants for the first 50", { x: 360, y: 40 }),
  card("a3", "Bakery price list", "Bread, croissants, cakes", { x: 40, y: 300 }),
  card("a4", "bakery-logo.png", "", { kind: "photo", url: `/api/buzzy/assets/${picId}`, contentType: "image/png", x: 360, y: 300 }),
], [{ id: "l1", from: "a1", to: "a2" }]), baseRev: null });
const put2 = await cat.api("PUT", `/api/buzzy/whiteboards/${catBoard}`, { state: board([
  card("c1", "Cafe menu", "Coffee, bakery treats, a logo on the cups", { x: 40, y: 40 }),
]), baseRev: null });
note("0: both boards saved", put1.status === 200 && put2.status === 200, [put1, put2]);

process.on("uncaughtException", (e) => { report(String(e).slice(0, 600)); });
function report(crash) {
  let failed = 0;
  for (const [name, c] of Object.entries(checks)) {
    console.log(`${c.ok ? "  ok  " : "  FAIL"} ${name}${c.ok ? "" : " — " + (JSON.stringify(c.detail) || "").slice(0, 400)}`);
    if (!c.ok) failed++;
  }
  if (crash) { console.log("  CRASH " + crash); failed++; }
  console.log(`
${Object.keys(checks).length - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

// 1. Tooltips, and Advocate first
await openTalk(ann.page);
const start = await ann.api("GET", "/api/buzzy/privacy");
note("1: everyone starts on Advocate", start.json && start.json.mode === "advocate" && start.json.saved === false, start.json);
await openMode(ann.page);
await ann.page.waitForSelector("#privacyPop:not(.hidden)");
for (const m of ["advocate", "lockdown", "open"]) {
  const label = await ann.page.locator(`.pp-slider [data-mode="${m}"]`).getAttribute("aria-label");
  note(`1: hovering ${m} says the owner's sentence`, label && label.endsWith(WORDS[m]), label);
}
const descStart = await ann.page.locator("#privacyDesc").innerText();
note("1: the line under the slider says Advocate's sentence", descStart.trim() === WORDS.advocate, descStart);
await ann.page.locator('.pp-slider [data-mode="advocate"]').hover();
await ann.page.waitForTimeout(700);
await shot(ann.page, "1-advocate-tooltip");

// 2. Open asks first
await ann.page.locator('.pp-slider [data-mode="open"]').click();
await ann.page.waitForTimeout(400);
const confirmShown = await ann.page.locator("#privacyConfirm").isVisible();
const confirmText = await ann.page.locator("#privacyConfirm").innerText().catch(() => "");
note("2: choosing Open shows the question", confirmShown && /Share your boards with everyone\?/.test(confirmText) && /Yes, share my boards/.test(confirmText), confirmText);
note("2: while it asks, the slider stays on Advocate", (await ann.page.locator('.pp-slider [data-mode="advocate"]').getAttribute("aria-checked")) === "true");
note("2: while it asks, the account is still Advocate", (await ann.api("GET", "/api/buzzy/privacy")).json.mode === "advocate");
await shot(ann.page, "2-open-asks");
await ann.page.locator("#privacyNo").click();
await ann.page.waitForTimeout(300);
note("2: Not now changes nothing", !(await ann.page.locator("#privacyConfirm").isVisible()) && (await ann.api("GET", "/api/buzzy/privacy")).json.mode === "advocate");
const sneaky = await ann.api("PUT", "/api/buzzy/privacy", { mode: "open" });
note("2: the server refuses Open without a yes", sneaky.status === 409 && sneaky.json.code === "confirm_needed", sneaky);
await ann.page.locator('.pp-slider [data-mode="open"]').click();
await ann.page.locator("#privacyYes").click();
await ann.page.waitForFunction(() => window.bzPrivacy() === "open", null, { timeout: 8000 }).catch(() => {});
await ann.page.waitForTimeout(800); // the slider's thumb finishes moving
const afterYes = (await ann.api("GET", "/api/buzzy/privacy")).json;
note("2: Yes shares", afterYes.mode === "open" && afterYes.sharing === true, afterYes);
const descOpen = await ann.page.locator("#privacyDesc").innerText();
note("2: the line under the slider now says Open's sentence", descOpen.trim() === WORDS.open, descOpen);
await shot(ann.page, "2-open-on");
await closeMode(ann.page);

// 3. Cat (Advocate) sees the opportunity and the shared board
await openTalk(cat.page);
await openInspiration(cat.page);
const names = await cat.page.locator(".insp-panel-title").allInnerTexts();
note("3: always the same three panels, in order", names.join(" · ") === "From your team · From your history · From the greater community", names);
const community = cat.page.locator('[data-panel="community"]');
const catWall = await community.innerText();
// It goes by what is on it ("Bakery logo"): what Ann called the conversation ("Bakery launch plan") stays hers.
note("3: Ann's board stands first, and says why it is there", /^\s*Bakery logo[\s\S]*You both work on .*(bakery|logo)/i.test(await community.locator(".insp-card").first().innerText()), await community.locator(".insp-card").first().innerText());
// Owner, 2026-12-23: "I neither joined a team on beezilla, nor did I throw anything to a team, but it
// started to send me stuff from a team, it looks like."
note("3: it says whose they are and that Cat's own stay private",
  /Shared by\s+Ann/.test(catWall) && /People share these with everyone\. Yours stay private\./.test(catWall), catWall.slice(0, 600));
note("3: what she called her conversation is not shown", !/Bakery launch plan/.test(catWall), catWall.slice(0, 600));
const teamWall = await cat.page.locator('[data-panel="team"]').innerText();
note("3: nothing of Ann's is under From your team, which says Cat is in none", !/Ann/.test(teamWall) && /You're not in a company with anyone yet\./.test(teamWall), teamWall.slice(0, 300));
const annCard = cat.page.locator(".insp-card").filter({ hasText: /Shared by\s+Ann/ });
note("3: Ann's board is there once, not in two lists", (await annCard.count()) === 1, await annCard.count());
const cover = await annCard.first().evaluate(async (c) => {
  const img = c.querySelector("img");
  if (!img) return { found: false };
  if (!img.complete) await new Promise((r) => { img.onload = img.onerror = r; setTimeout(r, 4000); });
  const cut = c.closest(".bz-cut-box, .insp-card") || c;
  return { found: true, w: img.naturalWidth, cut: getComputedStyle(cut).clipPath.startsWith("polygon"), rounded: getComputedStyle(cut).borderTopLeftRadius };
}).catch((e) => String(e).slice(0, 200));
note("3: its card shows the picture that is on it, with cut corners", cover.found && cover.w > 0 && cover.cut && cover.rounded === "0px", cover);
await shot(cat.page, "3-advocate-wall");

// 4. Look: read only; outside click does nothing; Esc closes
await annCard.getByRole("button", { name: "Look" }).first().click();
await cat.page.waitForSelector(".obd-dlg", { timeout: 8000 });
await cat.page.waitForFunction(() => { const d = document.querySelector(".obd-dlg"); return d && !/Loading/.test(d.innerText); }, null, { timeout: 10000 }).catch(() => {});
await cat.page.waitForTimeout(500);
const look = await cat.page.locator(".obd-dlg").innerText();
note("4: Look shows Ann's cards, read only", /Bakery logo/.test(look) && /Opening day/.test(look), look.slice(0, 400));
const head = await cat.page.evaluate(() => {
  const d = document.querySelector(".obd-dlg"), r = d.getBoundingClientRect();
  const b = [...d.querySelectorAll("button")].filter((x) => x.offsetWidth);
  const at = (x) => { const q = x.getBoundingClientRect(); return { words: x.textContent.trim() || x.getAttribute("aria-label"), left: Math.round(q.left - r.left), right: Math.round(r.right - q.right), top: Math.round(q.top - r.top) }; };
  return { n: b.length, first: at(b[0]), last: at(b[b.length - 1]) };
});
note("4: Build on it is in the top left corner, the X in the top right, and there is no other button", head.n === 2 && /Build on it/.test(head.first.words) && head.first.left < 40 && head.first.top < 40 && head.last.right < 40 && head.last.top < 40, head);
const shown = await cat.page.evaluate(async () => {
  const img = document.querySelector(".obd-dlg img.obd-media");
  if (!img) return { found: false };
  if (!img.complete) await new Promise((r) => { img.onload = img.onerror = r; setTimeout(r, 4000); });
  return { found: true, w: img.naturalWidth, src: img.getAttribute("src") };
});
note("4: Look shows Ann's picture itself", shown.found && shown.w > 0 && /\/api\/buzzy\/open-boards\/oh_/.test(shown.src), shown);
await shot(cat.page, "4-look");
await cat.page.mouse.click(10, 10);
await cat.page.waitForTimeout(300);
note("4: a click outside does not close it", await cat.page.locator(".obd-dlg").isVisible());
await cat.page.locator(".obd-dlg").first().press("Escape"); // in this test's own hidden browser
await cat.page.waitForTimeout(300);
note("4: Esc closes it",!(await cat.page.locator(".obd-dlg").count()));

// 5. Build on it, change it, send it back
await annCard.getByRole("button", { name: "Build on it" }).first().click();
let builds = null;
for (let i = 0; i < 30; i++) {
  builds = (await cat.api("GET", "/api/buzzy/open-boards/builds")).json;
  if (builds && builds.builds && builds.builds.length) break;
  await cat.page.waitForTimeout(400);
}
const b0 = builds && builds.builds && builds.builds[0];
note("5: Build on it made a copy in Cat's account", !!b0 && /Built on/.test(b0.title), builds);
const copy = b0 ? (await cat.api("GET", `/api/buzzy/whiteboards/${b0.board}`)).json : null;
note("5: the copy holds Ann's cards", copy && copy.board && copy.board.state.cards.length === 4, copy);
const copiedPic = copy && copy.board && copy.board.state.cards.find((c) => c.id === "a4");
const picRes = copiedPic ? await cat.context.request.fetch(ORIGIN + copiedPic.url) : null;
note("5: Ann's picture was copied into Cat's own account", !!copiedPic && /^\/api\/buzzy\/assets\/\d+$/.test(copiedPic.url) && copiedPic.url !== `/api/buzzy/assets/${picId}` && !!picRes && picRes.status() === 200, copiedPic);
if (copy && copy.board) {
  const cards = copy.board.state.cards
    .filter((c) => c.id !== "a2")
    .map((c) => (c.id === "a1" ? { ...c, body: "Warm yellow, a wheat sheaf, round badge for cups" } : c));
  cards.push(card("c-new", "Loyalty card", "Tenth coffee free", { x: 360, y: 300 }));
  const saved = await cat.api("PUT", `/api/buzzy/whiteboards/${b0.board}`, { state: board(cards, copy.board.state.links), baseRev: copy.board.rev });
  note("5: Cat's changes saved to her copy", saved.status === 200, saved);
}
await cat.page.waitForTimeout(1500);
await openTalk(cat.page);
await openInspiration(cat.page);
const builtCard = cat.page.locator('[data-panel="history"] .insp-card').filter({ hasText: "Built on Ann's board" });
note("5: her copy is under From your history, and says whose board it was built on", (await builtCard.count()) === 1, await cat.page.locator('[data-panel="history"]').innerText());
await builtCard.getByRole("button", { name: "Send back" }).first().click();
await cat.page.waitForSelector(".obd-dlg", { timeout: 8000 });
const sendText = await cat.page.locator(".obd-dlg").innerText();
note("5: the send window says only additions and improvements go, and Ann chooses", /Only what you added or improved is sent/.test(sendText) && /Accept or Decline/.test(sendText), sendText);
await cat.page.locator(".obd-dlg textarea").fill("Hope this helps your launch!").catch(() => {});
await shot(cat.page, "5-send");
await cat.page.locator(".obd-dlg").getByRole("button", { name: "Send" }).click();
await cat.page.waitForTimeout(1500);
const sentText = await cat.page.locator(".obd-dlg").innerText().catch(() => "");
note("5: it says what was sent", /Added 1 card \(Loyalty card\)/.test(sentText) && /improved 1 card/.test(sentText), sentText);
await shot(cat.page, "5-sent");
await cat.page.locator(".obd-dlg").first().press("Escape"); // in this test's own hidden browser
await cat.page.waitForTimeout(1200);
note("5: the card then says it waits for an answer", /Waiting for an answer/.test(await builtCard.first().innerText()), await builtCard.first().innerText());

// 6. Ann: changes sent to you → See what changes → Accept
const annBefore = (await ann.api("GET", `/api/buzzy/whiteboards/${annBoard}`)).json.board;
await openTalk(ann.page);
await openInspiration(ann.page);
const annWall = await ann.page.locator(".obd-root").innerText();
note("6: Ann sees Changes sent to you, from Cat", /Changes sent to you/.test(annWall) && /Cat/.test(annWall) && /Loyalty card/.test(annWall), annWall.slice(0, 500));
// Whether yours are shared is the privacy button's job since 2 December (no walls of text).
const annBtn = await ann.page.locator("#privacyBtn").innerText();
note("6: in Open the privacy button says Open, and nothing on the wall says her boards are private", /Open/.test(annBtn) && !/private/i.test(annWall), [annBtn, annWall.slice(0, 800)]);
await shot(ann.page, "6-changes-sent-to-you");
const changesSec = ann.page.locator(".obd-sec").filter({ hasText: "Changes sent to you" });
await changesSec.getByRole("button", { name: "See what changes" }).first().click();
await ann.page.waitForSelector(".obd-dlg", { timeout: 8000 });
await ann.page.waitForFunction(() => { const d = document.querySelector(".obd-dlg"); return d && !/Loading/.test(d.innerText); }, null, { timeout: 10000 }).catch(() => {});
const review = await ann.page.locator(".obd-dlg").innerText();
note("6: See what changes lists the new card and the Before/After", /Loyalty card/.test(review) && /Before/i.test(review) && /After/i.test(review) && /round badge for cups/.test(review), review.slice(0, 600));
note("6: the removal Cat made is not offered", !/Opening day/.test(review), review.slice(0, 600));
await shot(ann.page, "6-review");
await ann.page.locator(".obd-dlg").first().press("Escape"); // in this test's own hidden browser
await ann.page.waitForTimeout(300);
await changesSec.getByRole("button", { name: "Accept" }).first().click();
await ann.page.waitForTimeout(2000);
const annAfter = (await ann.api("GET", `/api/buzzy/whiteboards/${annBoard}`)).json.board;
const titles = annAfter.state.cards.map((c) => c.title);
note("6: Accept added the new card to Ann's board", titles.includes("Loyalty card"), titles);
note("6: Accept kept Ann's card Cat had removed", titles.includes("Opening day"), titles);
note("6: Accept improved the card", annAfter.state.cards.find((c) => c.id === "a1").body.includes("round badge"), annAfter.state.cards);
note("6: Ann's board moved one revision", annAfter.rev === annBefore.rev + 1, [annBefore.rev, annAfter.rev]);
const annWall2 = await ann.page.locator(".obd-root").innerText();
note("6: it says Added to your board", /Added to your board/.test(annWall2), annWall2.slice(0, 300));
await shot(ann.page, "6-accepted");

// 7. Lockdown: the wall is hidden, and Ann's board stops being shared at once
await ann.page.evaluate(() => window.scrollTo(0, 0));
await openMode(ann.page);
await ann.page.locator('.pp-slider [data-mode="lockdown"]').click();
await ann.page.waitForTimeout(800);
const lockMode = (await ann.api("GET", "/api/buzzy/privacy")).json;
note("7: Lockdown needs no question and saves", lockMode.mode === "lockdown" && lockMode.sharing === false, lockMode);
await closeMode(ann.page);
await openInspiration(ann.page).catch(() => {});
const annLock = await ann.page.locator("#bzPane, .bz-pane").first().innerText().catch(() => "");
note("7: the Inspiration wall says it is off in Lockdown", /Inspiration is off in Lockdown/.test(annLock), annLock.slice(0, 300));
const catList = (await cat.api("GET", "/api/buzzy/open-boards")).json;
note("7: Ann's board is no longer shared", catList && Array.isArray(catList.boards) && !catList.boards.some((b) => b.owner === "Ann"), catList);
await shot(ann.page, "7-lockdown");

// 8. A phone: the confirm panel fits at 375 px
const phone = await personPage("Phone", { width: 375, height: 812 });
await openTalk(phone.page);
await openMode(phone.page);
await phone.page.locator('.pp-slider [data-mode="open"]').click();
await phone.page.waitForTimeout(400);
const fit = await phone.page.evaluate(() => {
  const r = document.getElementById("privacyConfirm").getBoundingClientRect();
  const yes = document.getElementById("privacyYes").getBoundingClientRect();
  return { left: r.left, right: r.right, vw: window.innerWidth, yesH: yes.height, scrollW: document.documentElement.scrollWidth };
});
note("8: on a phone the question fits the screen", fit.left >= 0 && fit.right <= fit.vw + 0.5 && fit.yesH >= 44, fit);
await shot(phone.page, "8-phone-confirm");

note("no page errors", errors.length === 0, errors);
await browser.close();
report("");
