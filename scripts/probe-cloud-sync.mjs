// This computer and the cloud (src/lib/buzzy/cloudSync*.ts, owner 2026-11-30), in a real browser
// against two built servers: one is the cloud (the website), one is the BeeZilla app on a computer
// (BZ_RUNTIME=local, BZ_DATA_DIR=<an empty folder>, BZ_SYNC_CLOUD_URL=<the cloud>). The person signed in on both.
//   1. The app's Cloud page says the rule; the computer isn't linked; Link this computer shows a code.
//   2. On the website, the code link asks "Link this computer?"; Yes links it.
//   3. A conversation, its message, an Idea Board with two boxes (one a picture) made on the
//      website come down to the app; the picture box opens the app's own copy of the file.
//   4. A conversation made in the app stays in the app: listed under Only on this computer.
//   5. Push to the cloud asks first; Esc answers Not now and nothing goes; Yes pushes it.
//   6. In Talk, "push this conversation to the cloud" gets BeeZilla's question with Yes / Not now;
//      nothing goes until Yes is pressed; then it is in the cloud.
//   7. A rename on the website comes down; BeeZilla's prompt says where things live on both sides.
//   8. Unlink on the website: the app says so and keeps everything.
// usage: node scripts/probe-cloud-sync.mjs <cloud origin> <app origin>
//   BZ_MAIL_LOG=<server folder>/.data/outbound-mail.jsonl  BZ_SHOT=<folder>  BZ_CDP=<DevTools address>
//   BZ_PROMPT_LOG=<the stand-in model's request log, to check what the agents were told>
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const CLOUD = (process.argv[2] || "http://127.0.0.1:3291").replace(/\/+$/, "");
const APP = (process.argv[3] || "http://127.0.0.1:3292").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOT = process.env.BZ_SHOT || "";
if (SHOT) mkdirSync(SHOT, { recursive: true });

const checks = {};
const note = (name, ok, detail) => { checks[name] = { ok: !!ok, detail: ok ? undefined : detail }; console.log(`${ok ? "  ok  " : "  FAIL"} ${name}${ok ? "" : " — " + JSON.stringify(detail).slice(0, 400)}`); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function devSignIn(origin, who) {
  const email = `probe-${who}-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${origin}/api/auth/sign-in/magic-link`, {
    method: "POST", headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, name: who, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status} on ${origin}`);
  for (let i = 0; i < 40; i++) {
    if (existsSync(MAIL_LOG)) {
      for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
        let mail;
        try { mail = JSON.parse(line); } catch { continue; }
        if (mail.to !== email) continue;
        const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, origin), { redirect: "manual" });
        const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
        if (cookie) return { cookie, email };
      }
    }
    await wait(500);
  }
  throw new Error(`no magic-link mail for ${email} in ${MAIL_LOG}`);
}

const browser = process.env.BZ_CDP ? await chromium.connectOverCDP(process.env.BZ_CDP) : await chromium.launch({ args: ["--no-sandbox"] });
const errors = [];
async function person(origin, who) {
  const { cookie, email } = await devSignIn(origin, who);
  const eq = cookie.indexOf("=");
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await context.addCookies([{ name: cookie.slice(0, eq), value: cookie.slice(eq + 1), domain: new URL(origin).hostname, path: "/", httpOnly: true, secure: false, sameSite: "Lax" }]);
  const page = await context.newPage();
  await page.route(/openpanel\.dev/, (r) => r.abort());
  page.on("pageerror", (e) => errors.push(`${who}: ${String(e).slice(0, 200)}`));
  const api = async (method, p, data, headers) => {
    const res = await context.request.fetch(origin + p, { method, data, headers: headers ?? (data ? { "content-type": "application/json" } : {}) });
    return { status: res.status(), json: await res.json().catch(() => null), headers: res.headers() };
  };
  return { page, context, api, email, origin };
}
const shot = (page, name) => (SHOT ? page.screenshot({ path: path.join(SHOT, name + ".png"), fullPage: false }) : Promise.resolve());
const card = (id, title, extra = {}) => ({ id, kind: "note", title, body: "", url: "", x: 40, y: 40, ...extra });
function png(w, h) {
  const zlib = require("node:zlib");
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = table[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = [];
  for (let y = 0; y < h; y++) { const row = [0]; for (let x = 0; x < w; x++) row.push(40, 140 + (y % 60), 220); rows.push(Buffer.from(row)); }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}
const sessionsOf = async (p) => ((await p.api("GET", "/api/buzzy/sessions")).json?.sessions ?? []);
const titled = async (p, title) => (await sessionsOf(p)).find((s) => s.title === title);

try {
  console.log(`\nThe cloud: ${CLOUD} · the app on a computer: ${APP}\n`);
  const web = await person(CLOUD, "sam");
  const app = await person(APP, "sam-at-home");

  // ── The website: a conversation, a message, an Idea Board with a picture box ──
  const made = await web.api("POST", "/api/buzzy/sessions", { title: "Holiday plan", fresh: true });
  const webSid = made.json?.session?.id;
  note("0: a conversation made on the website", made.status < 300 && webSid, made);
  const said = await web.api("POST", "/api/buzzy/chat", { sessionId: webSid, message: "Plan a beach week in Spain" });
  note("0: BeeZilla answered on the website", said.status === 200 && said.json?.reply, said);
  const up = await web.api("POST", "/api/buzzy/assets", png(240, 160), { "content-type": "image/png", "x-bz-path": "beach.png" });
  const picId = up.json?.id ?? up.json?.asset?.id;
  note("0: a picture stored on the website", up.status < 300 && picId, up);
  const put = await web.api("PUT", `/api/buzzy/whiteboards/${webSid}`, {
    state: { v: 2, cards: [card("b1", "Flights"), card("b2", "beach.png", { kind: "photo", url: `/api/buzzy/assets/${picId}`, contentType: "image/png", x: 360 })], links: [{ id: "l1", from: "b1", to: "b2" }], view: { x: 0, y: 0, z: 1 } },
    baseRev: null,
  });
  note("0: an Idea Board with two boxes saved on the website", put.status === 200, put);

  // ── 1. The app's Cloud page, not linked yet ──
  await app.page.goto(`${APP}/buzzy/cloud`, { waitUntil: "load" });
  await app.page.waitForSelector("#linkStart:visible", { timeout: 20000 });
  const rule = await app.page.locator("#rule").innerText();
  note("1: the app's Cloud page says what stays here and what comes down",
    /stays on this computer/.test(rule) && /only when you choose Push to the cloud/.test(rule) && /comes down to this computer by itself/.test(rule), rule);
  await shot(app.page, "1-app-not-linked");
  await app.page.click("#linkStart");
  await app.page.waitForSelector("#pending:visible", { timeout: 20000 });
  const code = (await app.page.locator("#code").innerText()).trim();
  const verify = await app.page.locator("#verify").getAttribute("href");
  note("1: Link this computer shows a code and the website's link", /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) && verify?.startsWith(`${CLOUD}/buzzy/cloud?code=`), { code, verify });
  await shot(app.page, "2-app-code");

  // ── 2. The website asks, and the person says yes ──
  await web.page.goto(verify, { waitUntil: "load" });
  await web.page.waitForSelector("#ask:not(.hidden)", { timeout: 20000 });
  const q = await web.page.locator("#askText").innerText();
  note("2: the website asks before linking, and says what that means", /Everything in your account will come down to it/.test(q), q);
  await shot(web.page, "3-website-asks");
  await web.page.mouse.click(10, 10); // a click beside the question changes nothing
  note("2: a click beside the question does not close it", await web.page.locator("#ask:not(.hidden)").count() === 1, "closed");
  await web.page.click("#askYes");
  await web.page.waitForFunction(() => /Linked\./.test(document.getElementById("codeNote")?.textContent || ""), null, { timeout: 15000 });
  // The computer collects its key within seconds (it asks every 5 s); the website's list follows.
  await web.page.waitForSelector("#devList li", { timeout: 40000 });
  await shot(web.page, "4-website-linked");

  // ── 3. Everything comes down ──
  await app.page.waitForSelector("#linked:not(.hidden)", { timeout: 30000 });
  await app.page.click("#pullNow");
  await app.page.waitForFunction(() => /came down/.test(document.getElementById("linkNote")?.textContent || ""), null, { timeout: 60000 });
  await app.page.reload({ waitUntil: "load" });
  await app.page.waitForSelector("#linked:not(.hidden)", { timeout: 20000 });
  const who = await app.page.locator("#who").innerText();
  note("3: the app says which account it is linked to", who.includes(web.email), who);
  await shot(app.page, "5-app-linked");
  const down = await titled(app, "Holiday plan");
  note("3: the website's conversation is in the app", !!down, await sessionsOf(app));
  const tr = await app.api("GET", `/api/buzzy/transcript?sessionId=${down?.id}`);
  note("3: with its messages", (tr.json?.messages ?? []).some((m) => /beach week/.test(m.content)), tr.json);
  const b = await app.api("GET", `/api/buzzy/whiteboards/${down?.id}`);
  const cards = b.json?.board?.state?.cards ?? [];
  note("3: and its Idea Board, both boxes and the line", cards.map((c) => c.title).join(",") === "Flights,beach.png" && (b.json?.board?.state?.links ?? []).length === 1, b.json);
  const pic = cards.find((c) => c.id === "b2")?.url ?? "";
  const picRes = pic ? await app.context.request.fetch(APP + pic) : null;
  note("3: the picture box opens the app's own copy of the file", !!picRes && picRes.status() === 200 && /image\/png/.test(picRes.headers()["content-type"] || ""), { pic, status: picRes?.status() });

  // ── 4. Made in the app: stays in the app ──
  const mine = await app.api("POST", "/api/buzzy/sessions", { title: "My secret novel", fresh: true });
  const mineSid = mine.json?.session?.id;
  const told = await app.api("POST", "/api/buzzy/chat", { sessionId: mineSid, message: "Chapter one: the storm" });
  note("4: a conversation made in the app", mineSid && told.status === 200, told);
  await app.page.click("#pullNow");
  await wait(2500);
  note("4: bringing things down sends nothing up", !(await titled(web, "My secret novel")), await sessionsOf(web));
  await app.page.reload({ waitUntil: "load" });
  await app.page.waitForSelector("#hereList li", { timeout: 20000 });
  const row = app.page.locator("#hereList li", { hasText: "My secret novel" });
  note("4: the Cloud page lists it under Only on this computer", await row.count() === 1, await app.page.locator("#hereList").innerText());
  await shot(app.page, "6-app-only-here");

  // ── 5. Push to the cloud asks first ──
  await row.locator("button", { hasText: "Push to the cloud" }).click();
  await app.page.waitForSelector("#ask:not(.hidden)", { timeout: 10000 });
  const askText = await app.page.locator("#ask .ask").innerText();
  note("5: the question names what would go and that it stays here until yes", /Push this to the cloud\?/.test(askText) && /My secret novel/.test(askText) && /stays on this computer only/.test(askText), askText);
  await shot(app.page, "7-app-push-question");
  await app.page.keyboard.press("Escape");
  await wait(1500);
  note("5: Esc answers Not now, and nothing goes", await app.page.locator("#ask.hidden").count() === 1 && !(await titled(web, "My secret novel")), "pushed or still open");
  await row.locator("button", { hasText: "Push to the cloud" }).click();
  await app.page.waitForSelector("#ask:not(.hidden)", { timeout: 10000 });
  await app.page.click("#askYes");
  await app.page.waitForFunction(() => /Pushed to the cloud/.test(document.getElementById("pushNote")?.textContent || ""), null, { timeout: 30000 });
  await shot(app.page, "8-app-pushed");
  const upThere = await titled(web, "My secret novel");
  const upMsgs = upThere ? (await web.api("GET", `/api/buzzy/transcript?sessionId=${upThere.id}`)).json?.messages ?? [] : [];
  note("5: Yes pushed it: the conversation and its messages are in the cloud", !!upThere && upMsgs.some((m) => /the storm/.test(m.content)), { upThere, upMsgs });

  // ── 6. Asking BeeZilla in Talk ──
  const party = await app.api("POST", "/api/buzzy/sessions", { title: "Birthday party", fresh: true });
  const partySid = party.json?.session?.id;
  await app.api("POST", "/api/buzzy/chat", { sessionId: partySid, message: "Ideas for a garden party" });
  const offer = await app.api("POST", "/api/buzzy/chat", { sessionId: partySid, message: "push this conversation to the cloud" });
  const yes = offer.json?.choice?.options?.find((o) => String(o.value).startsWith("cloud-push:"));
  note("6: asked to push, BeeZilla asks first, with Yes and Not now", /^Push this to the cloud\?/.test(offer.json?.reply || "") && !!yes && offer.json.choice.options.length === 2, offer.json);
  note("6: nothing goes on the words alone", !(await titled(web, "Birthday party")), "pushed without a yes");
  const typed = await app.api("POST", "/api/buzzy/chat", { sessionId: partySid, message: "Yes, push it to the cloud" });
  note("6: typing yes asks again instead of pushing", !!typed.json?.choice && !(await titled(web, "Birthday party")), typed.json);
  const pressed = await app.api("POST", "/api/buzzy/chat", { sessionId: partySid, message: "Yes, push it to the cloud", choice: yes?.value });
  note("6: the press of Yes pushes it", /^Pushed to the cloud/.test(pressed.json?.reply || "") && !!(await titled(web, "Birthday party")), pressed.json);
  const again = await app.api("POST", "/api/buzzy/chat", { sessionId: partySid, message: "Yes, push it to the cloud", choice: yes?.value });
  note("6: the same Yes works once", /expired/.test(again.json?.reply || ""), again.json);

  // The same, by hand on the Talk page: type, see the question, press Yes.
  try {
    await app.page.goto(`${APP}/buzzy/talk`, { waitUntil: "load" });
    await app.page.waitForSelector("#chatInput", { timeout: 30000 });
    await app.page.fill("#chatInput", "Plan a picnic menu");
    await app.page.keyboard.press("Enter");
    await app.page.waitForFunction(() => /Stand-in reply/.test(document.body.innerText), null, { timeout: 40000 });
    await app.page.fill("#chatInput", "please push this conversation to the cloud");
    await app.page.keyboard.press("Enter");
    await app.page.waitForSelector(".bz-choice button", { timeout: 40000 });
    await shot(app.page, "9-talk-question");
    const buttons = await app.page.locator(".bz-choice button").allInnerTexts();
    note("6: on the Talk page, the question shows Yes and Not now", buttons.join("|") === "Yes, push it to the cloud|Not now", buttons);
    await app.page.locator(".bz-choice button", { hasText: "Yes, push it to the cloud" }).click();
    await app.page.waitForFunction(() => /Pushed to the cloud/.test(document.body.innerText), null, { timeout: 40000 });
    await shot(app.page, "10-talk-pushed");
    const sessions = await sessionsOf(web);
    note("6: pressed on the Talk page, the picnic conversation is in the cloud", sessions.some((s) => /picnic/i.test(String(s.title)) || /picnic/i.test(String(s.summary || ""))) || (await Promise.all(sessions.map(async (s) => (await web.api("GET", `/api/buzzy/transcript?sessionId=${s.id}`)).json?.messages ?? []))).flat().some((m) => /picnic menu/.test(m.content)), sessions.map((s) => s.title));
  } catch (e) {
    note("6: the Talk page round trip", false, String(e).slice(0, 300));
  }

  // ── 7. A change on the website comes down; the agents know where things live ──
  await web.api("PATCH", `/api/buzzy/sessions/${webSid}`, { title: "Holiday plan (Spain)" });
  await app.page.goto(`${APP}/buzzy/cloud`, { waitUntil: "load" });
  await app.page.waitForSelector("#pullNow:visible", { timeout: 20000 });
  await app.page.click("#pullNow");
  await app.page.waitForFunction(() => /came down/.test(document.getElementById("linkNote")?.textContent || ""), null, { timeout: 60000 });
  note("7: a rename on the website comes down", !!(await titled(app, "Holiday plan (Spain)")), await sessionsOf(app));
  if (process.env.BZ_PROMPT_LOG && existsSync(process.env.BZ_PROMPT_LOG)) {
    const prompts = readFileSync(process.env.BZ_PROMPT_LOG, "utf8").trim().split("\n").map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    const appTurn = prompts.find((p) => /Chapter one: the storm/.test(p.user) && /WHERE THINGS LIVE/.test(p.system));
    const webTurn = prompts.find((p) => /beach week/.test(p.user) && /WHERE THINGS LIVE/.test(p.system));
    note("7: in the app, BeeZilla is told what stays on this computer", !!appTurn && /stays on this computer only/.test(appTurn.system) && /never push anything without their yes/.test(appTurn.system), appTurn?.system?.slice(0, 300));
    note("7: on the website, BeeZilla is told the account comes down to linked computers", !!webTurn && /this is the BeeZilla website \(the cloud\)/.test(webTurn.system) && /comes down by itself/.test(webTurn.system), webTurn?.system?.slice(0, 300));
  }

  // ── 8. Unlink on the website ──
  await web.page.goto(`${CLOUD}/buzzy/cloud`, { waitUntil: "load" });
  await web.page.waitForSelector("#devList li button", { timeout: 20000 });
  await web.page.locator("#devList li button", { hasText: "Unlink" }).first().click();
  await web.page.waitForSelector("#ask:not(.hidden)", { timeout: 10000 });
  await web.page.click("#askYes");
  await web.page.waitForSelector("#devEmpty:not(.hidden)", { timeout: 15000 });
  await app.page.click("#pullNow");
  await wait(3000);
  await app.page.reload({ waitUntil: "load" });
  await app.page.waitForSelector("#notLinked:not(.hidden)", { timeout: 20000 });
  const appNote = await app.page.locator("#linkNote").innerText();
  note("8: unlinked on the website, the app says so", /unlinked on the website/.test(appNote), appNote);
  note("8: and keeps what came down", !!(await titled(app, "Holiday plan (Spain)")), "gone");
  await shot(app.page, "11-app-unlinked");
} catch (e) {
  note("the probe ran to the end", false, String(e?.stack || e).slice(0, 600));
}

note("no page errors", errors.length === 0, errors);
const failed = Object.entries(checks).filter(([, c]) => !c.ok);
console.log(`\nprobe-cloud-sync: ${Object.keys(checks).length - failed.length} passed, ${failed.length} failed`);
await browser.close().catch(() => {});
process.exit(failed.length ? 1 : 0);
