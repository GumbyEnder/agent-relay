// See how it works, on the Idea Board, in a real browser, signed in, on a production build
// (owner, 2026-12-08, docs/decisions/see-how-it-works.md).
//
//   A. a command draws its orchestration live in the small "How it works" box beside the Chat card:
//      Chat first, the real steps, Sent to chat last; a blue striped line flows from the model into
//      the step it answers for (fast while it answers); pointing at it names the model, who served
//      it and where; the box's line to the Chat card says "This is the output"; the card that shows
//      at the start says Chat; the board zooms to 800% so the box can be read
//   B. Image (I): a frame under the pointer, a click lays it down; Upload / Make it from words / Draw it;
//      the Edit button in the picture's top-right corner, lit while the pointer is on the picture;
//      Edit: words, the model, the shape; while it works a line runs round the card; the new picture
//      comes back in the asked shape (the stand-in always sends a square: BeeZilla trims it)
//   C. a card's own colour from its menu (the three dots), kept with the board
//   D. Show in folder: offered only in the BeeZilla app on a computer (BZ_RUNTIME=local), where it
//      writes the thing into the folder and asks the computer to show it (BZ_REVEAL_LOG in tests:
//      no window ever opens); the website never offers it
//
// usage: node scripts/probe-see-how-it-works.mjs [origin]
//   BZ_PROBE_CDP=<DevTools address>   drive that browser (the AI screen's windowless one)
//   BZ_PROBE_STANDIN=<origin>         the stand-in model (scripts/stand-in-model.mjs), for what pictures were asked
//   BZ_PROBE_LOCAL=1                  the server runs as the app on a computer: Show in folder is expected
//   BZ_REVEAL_LOG=<file>              the server's reveal log (with BZ_PROBE_LOCAL)
//   BZ_FILES_DIR=<folder>             the server's BeeZilla folder (with BZ_PROBE_LOCAL)
//   SHOTS=<folder>                    keep screenshots
import { createRequire } from "node:module";
import { existsSync, readFileSync, mkdirSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { PNG } = require("pngjs");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const STANDIN = (process.env.BZ_PROBE_STANDIN || "").replace(/\/+$/, "");
const LOCAL = process.env.BZ_PROBE_LOCAL === "1";
const REVEAL_LOG = process.env.BZ_REVEAL_LOG || "";
const FILES_DIR = process.env.BZ_FILES_DIR || "";
const SHOTS = process.env.SHOTS || "";
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

async function devSignIn() {
  const email = `probe-see-${Date.now().toString(36)}@test.local`;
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
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const cookie = process.env.BZ_PROBE_COOKIE || (await devSignIn());
const eqAt = cookie.indexOf("=");
const browser = process.env.BZ_PROBE_CDP ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP) : await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addCookies([{
  name: cookie.slice(0, eqAt), value: cookie.slice(eqAt + 1),
  domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax",
}]);
await context.addInitScript(() => {
  const N = function () {};
  N.permission = "denied";
  N.requestPermission = () => Promise.resolve("denied");
  Object.defineProperty(window, "Notification", { value: N, configurable: true, writable: true });
});
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort());
// BZ_PROBE_FILES=1: the page's scripts and styles from this checkout, without a rebuild (quick checks).
if (process.env.BZ_PROBE_FILES) {
  for (const f of ["whiteboard.js", "whiteboard.css", "board-trace.js", "board-trace.css", "brain.js", "browse.js", "voice-stage.js"]) {
    await page.route(new RegExp(`/buzzy/${f.replace(".", "\\.")}(\\?|$)`), (r) => r.fulfill({ status: 200, contentType: f.endsWith(".js") ? "text/javascript" : "text/css", body: readFileSync(`public/buzzy/${f}`, "utf8") }));
  }
}
const pageErrors = [];
page.on("pageerror", (e) => { pageErrors.push(String(e).slice(0, 300)); });
const shot = async (name, clip) => {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png`, ...(clip ? { clip } : {}) }).catch((e) => console.log(`(screenshot ${name} not taken: ${String(e.message).split(/\r?\n/)[0]})`));
};
const boxOf = (sel) => page.evaluate((s) => { const n = document.querySelector(s); if (!n) return null; const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; }, sel);

await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" }).catch(() => page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" }));
await page.waitForSelector("#chatInput", { timeout: 30000 });
await page.waitForTimeout(1200);
await page.evaluate(() => document.getElementById("chatInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
await page.waitForFunction(() => window.BeeZillaWhiteboard && window.BeeZillaWhiteboard.current() && document.querySelector(".wb-canvas"));
await page.waitForTimeout(600);

// ── A. A command, and the orchestration behind it ───────────────────────────────
console.log("A. How it works");
await page.locator("#chatInput").fill("What's the weather like?");
const sentAt = Date.now();
await page.locator("#chatInput").press("Enter");
// While it answers: the box is there, a step is running, the model's line is flowing fast.
let sawRunning = false, sawFlowFast = false, boxEarly = 0;
for (let i = 0; i < 120 && !(sawRunning && sawFlowFast); i++) {
  const s = await page.evaluate(() => {
    const box = document.querySelector(".wb-world > .wb-card.wb-k-trace");
    const run = document.querySelector(".wb-k-trace .wb-tr-infg.wb-tr-run .wb-tr-inf");
    return {
      box: !!box,
      running: !!document.querySelector(".wb-k-trace .wb-tr-step.wb-tr-run, .wb-k-trace .wb-tr-infg.wb-tr-run"),
      fast: run ? getComputedStyle(run).animationDuration : "",
    };
  });
  if (s.box && !boxEarly) boxEarly = Date.now() - sentAt;
  if (s.running) sawRunning = true;
  if (s.fast && parseFloat(s.fast) < 1) sawFlowFast = true;
  await wait(120);
}
check("the box appears while the command is still answering", boxEarly > 0, "no .wb-k-trace card");
check("a step shows as running while it runs", sawRunning);
check("the model's line flows fast while it answers", sawFlowFast);
await page.waitForFunction(() => {
  const t = document.querySelector(".wb-k-trace");
  return t && t.querySelector(".wb-tr-out") && !t.querySelector(".wb-tr-step.wb-tr-run");
}, null, { timeout: 90000 }).catch(() => {});
await page.waitForTimeout(800);
const box = await page.evaluate(() => {
  const t = document.querySelector(".wb-world > .wb-card.wb-k-trace");
  if (!t) return null;
  const steps = [...t.querySelectorAll(".wb-tr-step .wb-tr-lbl")].map((x) => x.textContent);
  const pills = [...t.querySelectorAll(".wb-tr-pill-name")].map((x) => x.textContent);
  const inf = t.querySelector(".wb-tr-inf");
  const r = t.getBoundingClientRect();
  return {
    steps, pills,
    infs: t.querySelectorAll(".wb-tr-infg").length,
    flow: inf ? getComputedStyle(inf).animationName : "",
    dash: inf ? getComputedStyle(inf).strokeDasharray : "",
    stroke: inf ? getComputedStyle(inf).stroke : "",
    w: r.width, h: r.height,
    q: (t.querySelector(".wb-tr-q") || {}).textContent || "",
    label: t.getAttribute("aria-label") || "",
    labelPx: (() => { const l = t.querySelector(".wb-tr-lbl"); return l ? l.getBoundingClientRect().height : 0; })(),
  };
});
check("the box shows the command", box && /What's the weather like\?/.test(box.q), JSON.stringify(box && box.q));
check("Chat is the first step and Sent to chat the last", box && box.steps[0] === "Chat" && box.steps[box.steps.length - 1] === "Sent to chat", JSON.stringify(box && box.steps));
check("the real steps in between (chat read, memory, decision, reply written, checked, saved)",
  box && ["Read the chat so far", "Load memory", "Write the reply", "Check the reply", "Save the chat"].every((s) => box.steps.includes(s)) && box.steps.some((s) => /^Decide/.test(s)),
  JSON.stringify(box && box.steps));
check("the model is named along the top", box && box.pills.some((p) => /stand-in/.test(p)), JSON.stringify(box && box.pills));
check("inference is a blue striped line that flows", box && box.infs > 0 && box.flow === "wbTrFlow" && /\d/.test(box.dash) && /rgb\(96, 165, 250\)/.test(box.stroke), JSON.stringify(box && { infs: box.infs, flow: box.flow, dash: box.dash, stroke: box.stroke }));
check("the box is small (you zoom in to read it)", box && box.w <= 260 && box.labelPx < 6, JSON.stringify(box && { w: box.w, h: box.h, labelPx: box.labelPx }));
// Pointing at the model's line names it.
const tipPoint = await page.evaluate(() => {
  const p = document.querySelector(".wb-k-trace .wb-tr-hit");
  if (!p) return null;
  const pt = p.getPointAtLength(p.getTotalLength() * 0.5);
  const m = p.getScreenCTM();
  return { x: pt.x * m.a + pt.y * m.c + m.e, y: pt.x * m.b + pt.y * m.d + m.f };
});
if (tipPoint) {
  await page.mouse.move(tipPoint.x - 3, tipPoint.y - 3);
  await page.mouse.move(tipPoint.x, tipPoint.y);
  await page.waitForTimeout(250);
}
const tip = await page.evaluate(() => { const t = document.querySelector(".wb-trace-tip"); return t && !t.hidden ? t.textContent : ""; });
check("pointing at the line says it is inference, which model, who served it and where", /Inference/.test(tip) && /stand-in/.test(tip) && /on this computer/.test(tip), JSON.stringify(tip));
await shot("A1-box-at-100");
const chatLabel = await page.evaluate(() => (document.querySelector(".wb-k-chat .wb-ckind") || {}).textContent || "");
check("the card that shows at the start says Chat", chatLabel === "Chat", chatLabel);
const lineLabel = await page.evaluate(() => [...document.querySelectorAll(".wb-llabel text")].map((t) => t.textContent));
check("the box's line to the Chat card says This is the output", lineLabel.includes("This is the output"), JSON.stringify(lineLabel));
// Zoom in on the box: the board goes to 800%, and there the words read.
{ const top = await boxOf(".wb-k-trace .wb-tr-top"); if (top) await page.mouse.click(top.x + 30, top.y + top.h / 2); }
const zoomed = await page.evaluate(async () => {
  const b = window.BeeZillaWhiteboard.current();
  const canvas = document.querySelector(".wb-canvas");
  canvas.focus();
  for (let i = 0; i < 14; i++) canvas.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
  await new Promise((r) => setTimeout(r, 400));
  const m = getComputedStyle(document.querySelector(".wb-world")).transform;
  const z = m && m !== "none" ? Number(m.slice(7).split(",")[0]) : 1;
  void b;
  return z;
});
check("the board zooms in to 800%", zoomed > 7.9, String(zoomed));
await page.evaluate(() => {
  // Bring the box into view at that zoom (the board's own "zoom to the selection" does it too).
  const c = document.querySelector(".wb-k-trace");
  const b = window.BeeZillaWhiteboard.current();
  if (b && b.fit) { /* fit would zoom out; place the box at the top-left of the view instead */ }
  const canvas = document.querySelector(".wb-canvas").getBoundingClientRect();
  const r = c.getBoundingClientRect();
  const world = document.querySelector(".wb-world");
  const m = getComputedStyle(world).transform.slice(7, -1).split(",").map(Number);
  world.style.transition = "none";
  world.style.transform = `matrix(${m[0]}, 0, 0, ${m[3]}, ${m[4] - (r.x - canvas.x) + 80}, ${m[5] - (r.y - canvas.y) + 40})`;
});
await page.waitForTimeout(300);
const readPx = await page.evaluate(() => { const l = document.querySelector(".wb-k-trace .wb-tr-det"); return l ? l.getBoundingClientRect().height : 0; });
check("zoomed in, the details read (detail words at least 10px tall)", readPx >= 10, String(readPx));
await shot("A2-box-zoomed");
// Back to a normal view for the rest.
await page.evaluate(() => { const c = document.querySelector(".wb-canvas"); c.focus(); c.dispatchEvent(new KeyboardEvent("keydown", { key: "0", ctrlKey: true, metaKey: true, bubbles: true })); });
await page.keyboard.press(process.platform === "darwin" ? "Meta+0" : "Control+0").catch(() => {});
await page.waitForTimeout(300);
await page.evaluate(() => { const c = document.querySelector(".wb-canvas"); c.focus(); c.dispatchEvent(new KeyboardEvent("keydown", { key: "1", altKey: true, bubbles: true })); });
await page.waitForTimeout(600);

// A chat on the board is a command too: the box shows it, and its line goes to that chat.
{
  await page.evaluate(() => { const c = document.querySelector(".wb-canvas"); c.focus(); c.dispatchEvent(new KeyboardEvent("keydown", { key: "1", altKey: true, bubbles: true })); });
  await page.waitForTimeout(500);
  const cv = await boxOf(".wb-canvas");
  const spot = await page.evaluate((cvr) => {
    const isBoard = (el) => el && !el.closest(".wb-card, .wb-toolbar, .wb-zoom, .wb-selbar, .wb-menu");
    for (let y = cvr.y + 120; y < cvr.y + cvr.h - 160; y += 30) for (let x = cvr.x + 200; x < cvr.x + cvr.w - 260; x += 30) {
      if ([[0, 0], [200, 0], [0, 120], [200, 120]].every(([dx, dy]) => isBoard(document.elementFromPoint(x + dx, y + dy)))) return { x, y };
    }
    return null;
  }, cv);
  if (spot) {
    const asks0 = await page.evaluate(() => document.querySelectorAll(".wb-k-ask").length);
    await page.evaluate(() => { const c = document.querySelector(".wb-canvas"); c.focus(); c.dispatchEvent(new KeyboardEvent("keydown", { key: "c", bubbles: true })); });
    await page.mouse.click(spot.x, spot.y);
    await page.waitForFunction((n) => document.querySelectorAll(".wb-k-ask").length > n, asks0, { timeout: 5000 }).catch(() => {});
    const askId = await page.evaluate(() => { const a = [...document.querySelectorAll(".wb-world > .wb-k-ask")]; return a.length ? a[a.length - 1].getAttribute("data-id") : null; });
    const box2 = page.locator(`.wb-world > .wb-card[data-id="${askId}"] textarea`).first();
    await box2.fill("Which model answered you?");
    await box2.press("Enter");
    await page.waitForFunction(() => /Which model answered you\?/.test((document.querySelector(".wb-k-trace .wb-tr-q") || {}).textContent || ""), null, { timeout: 30000 }).catch(() => {});
    await page.waitForFunction(() => { const t = document.querySelector(".wb-k-trace"); return t && t.querySelector(".wb-tr-out") && !t.querySelector(".wb-tr-step.wb-tr-run"); }, null, { timeout: 60000 }).catch(() => {});
    await page.waitForTimeout(600);
    const side = await page.evaluate((id) => {
      const key = Object.keys(localStorage).find((k) => /^bz\.board\./.test(k) && !/~/.test(k) && (localStorage.getItem(k) || "").includes("howitworks"));
      const st = key ? JSON.parse(localStorage.getItem(key)) : null;
      const lines = st ? st.links.filter((l) => l.from === "howitworks" && l.label === "This is the output").map((l) => l.to) : [];
      return { q: (document.querySelector(".wb-k-trace .wb-tr-q") || {}).textContent || "", lines, count: (document.querySelector(".wb-k-trace .wb-tr-nav span") || {}).textContent || "", id };
    }, askId);
    check("a chat on the board draws its command in the box too", /Which model answered you\?/.test(side.q) && side.count === "2/2", JSON.stringify(side));
    check("and the box's line goes to that chat while its command is shown", side.lines.length === 1 && side.lines[0] === askId, JSON.stringify(side));
    await page.locator(".wb-k-trace .wb-tr-nav button").first().click();
    await page.waitForTimeout(400);
    const back = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((k) => /^bz\.board\./.test(k) && !/~/.test(k) && (localStorage.getItem(k) || "").includes("howitworks"));
      const st = key ? JSON.parse(localStorage.getItem(key)) : null;
      return { q: (document.querySelector(".wb-k-trace .wb-tr-q") || {}).textContent || "", lines: st ? st.links.filter((l) => l.from === "howitworks" && l.label === "This is the output").map((l) => l.to) : [] };
    });
    check("‹ goes back to the first command, and the line back to the Chat card", /What's the weather like\?/.test(back.q) && back.lines.length === 1 && back.lines[0] === "chat", JSON.stringify(back));
    await shot("A3-side-chat");
    await page.keyboard.press("Escape").catch(() => {});
  } else check("found room on the board for a chat", false);
}

// ── B. Pictures ──────────────────────────────────────────────────────────────
console.log("B. Pictures");
const free = async () => page.evaluate(() => {
  // An empty spot of board under the pointer: the canvas itself (or its grid), never a card, the
  // tools, the zoom bar or the selection bar — wherever cards already are.
  const c = document.querySelector(".wb-canvas").getBoundingClientRect();
  const isBoard = (el) => el && (el.classList.contains("wb-canvas") || el.classList.contains("wb-world") || el.closest("svg.wb-links") || el.tagName === "svg") && !el.closest(".wb-card, .wb-toolbar, .wb-zoom, .wb-selbar, .wb-menu");
  for (let y = c.y + 120; y < c.bottom - 120; y += 30) {
    for (let x = c.x + 160; x < c.right - 160; x += 30) {
      const pts = [[0, 0], [-100, -75], [100, -75], [-100, 75], [100, 75]];
      if (pts.every(([dx, dy]) => isBoard(document.elementFromPoint(x + dx, y + dy)))) return { x, y };
    }
  }
  return null;
});
async function layFrame() {
  // Make room first: everything fitted into the view, then zoomed out a step.
  await page.evaluate(() => { const c = document.querySelector(".wb-canvas"); c.focus(); c.dispatchEvent(new KeyboardEvent("keydown", { key: "1", altKey: true, bubbles: true })); });
  await page.waitForTimeout(500);
  await page.evaluate(() => { const c = document.querySelector(".wb-canvas"); c.focus(); c.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); });
  let spot = await free();
  if (!spot) {
    await page.evaluate(() => { const c = document.querySelector(".wb-canvas"); c.focus(); for (let i = 0; i < 3; i++) c.dispatchEvent(new KeyboardEvent("keydown", { key: "-", bubbles: true })); });
    await page.waitForTimeout(500);
    spot = await free();
  }
  if (!spot) return { ghost: null, spot: null, id: null };
  await page.locator('.wb-tool[data-group="image"]').click();
  await page.mouse.move(spot.x - 20, spot.y - 10);
  await page.mouse.move(spot.x, spot.y);
  const ghost = await page.evaluate(() => { const g = document.querySelector(".wb-imgghost"); if (!g || g.hidden) return null; const r = g.getBoundingClientRect(); return { cx: r.x + r.width / 2, cy: r.y + r.height / 2 }; });
  const before = await page.evaluate(() => document.querySelectorAll(".wb-k-image").length);
  await page.mouse.click(spot.x, spot.y);
  await page.waitForFunction((n) => document.querySelectorAll(".wb-k-image").length > n, before, { timeout: 5000 }).catch(() => {});
  const id = await page.evaluate(() => { const all = [...document.querySelectorAll(".wb-world > .wb-k-image")]; return all.length ? all[all.length - 1].getAttribute("data-id") : null; });
  return { ghost, spot, id };
}
const first = await layFrame();
check("with Image up, a frame follows the pointer", first.ghost && Math.abs(first.ghost.cx - first.spot.x) < 3 && Math.abs(first.ghost.cy - first.spot.y) < 3, JSON.stringify(first));
const card = (id) => page.locator(`.wb-world > .wb-card[data-id="${id}"]`);
const choices = first.id ? await card(first.id).locator(".wb-pickpic button").allTextContents() : [];
check("a click lays it down, asking Upload, Make it from words, or Draw it", JSON.stringify(choices) === JSON.stringify(["Upload", "Make it from words", "Draw it"]), JSON.stringify(choices));
await shot("B1-frame");
// Upload a picture into it.
const pngFile = join(process.env.TMPDIR || "/tmp", `probe-pic-${Date.now()}.png`);
{ const p = new PNG({ width: 320, height: 240 }); for (let i = 0; i < p.data.length; i += 4) { p.data[i] = 40; p.data[i + 1] = 120; p.data[i + 2] = 220; p.data[i + 3] = 255; } writeFileSync(pngFile, PNG.sync.write(p)); }
await card(first.id).locator('input[type="file"]').setInputFiles(pngFile);
await page.waitForFunction((id) => { const n = document.querySelector(`.wb-world > .wb-card[data-id="${id}"] img.wb-img`); return n && n.complete && n.naturalWidth > 0; }, first.id, { timeout: 30000 }).catch(() => {});
const upSrc = await card(first.id).locator("img.wb-img").getAttribute("src").catch(() => null);
check("Upload puts the picture in the frame", /^\/api\/buzzy\/assets\/\d+/.test(String(upSrc)), String(upSrc));
// The Edit button: there all the time, lit while the pointer is on the picture.
await page.mouse.move(5, 5);
await page.waitForTimeout(250);
const calm = await card(first.id).locator(".wb-imgedit").evaluate((b) => getComputedStyle(b).backgroundColor).catch(() => "");
const imgBox = await card(first.id).locator(".wb-imgwrap").boundingBox();
await page.mouse.move(imgBox.x + imgBox.width / 2, imgBox.y + imgBox.height / 2);
await page.waitForTimeout(300);
const lit = await card(first.id).locator(".wb-imgedit").evaluate((b) => ({ bg: getComputedStyle(b).backgroundColor, r: b.getBoundingClientRect() })).catch(() => null);
check("the Edit button sits in the picture's top-right corner", lit && lit.r.right <= imgBox.x + imgBox.width && lit.r.right > imgBox.x + imgBox.width - 20 && lit.r.top < imgBox.y + 20, JSON.stringify({ lit, imgBox }));
check("it lights up while the pointer is on the picture", lit && lit.bg !== calm && !/rgba\(10, 12, 16/.test(lit.bg), JSON.stringify({ calm, lit: lit && lit.bg }));
await shot("B2-edit-lit");
await card(first.id).locator(".wb-imgedit").click();
await page.waitForSelector(`.wb-world > .wb-card[data-id="${first.id}"] .wb-picform select`, { timeout: 5000 }).catch(() => {});
await page.waitForTimeout(500);
const form = await page.evaluate((id) => {
  const f = document.querySelector(`.wb-world > .wb-card[data-id="${id}"] .wb-picform`);
  if (!f) return null;
  const sel = f.querySelectorAll("select");
  return {
    words: !!f.querySelector("textarea"),
    models: sel[0] ? [...sel[0].options].map((o) => o.textContent) : [],
    shapes: sel[1] ? [...sel[1].options].map((o) => o.value) : [],
    go: (f.querySelector(".wb-picgo") || {}).textContent,
  };
}, first.id);
check("Edit opens: words, the model, the shape", form && form.words && form.models.length >= 1 && ["keep", "1:1", "16:9", "9:16"].every((s) => form.shapes.includes(s)) && form.go === "Change it", JSON.stringify(form));
check("the models are the ones the server offers", form && form.models.join("|") === "Stand-in picture maker|Stand-in Flux", JSON.stringify(form && form.models));
console.log("      where:", JSON.stringify(await page.evaluate((id) => {
  const r = (q) => { const n = document.querySelector(q); if (!n) return null; const b = n.getBoundingClientRect(); return [Math.round(b.x), Math.round(b.y), Math.round(b.right), Math.round(b.bottom)]; };
  return { card: r(`.wb-world > .wb-card[data-id="${id}"]`), go: r(`.wb-world > .wb-card[data-id="${id}"] .wb-picgo`), zoom: r(".wb-zoom"), canvas: r(".wb-canvas"), served: typeof window.BeeZillaTrace };
}, first.id)));
await shot("B2b-form");
await card(first.id).locator(".wb-picform textarea").fill("make the sky a sunset");
await card(first.id).locator(".wb-picform select").nth(0).selectOption({ label: "Stand-in Flux" });
await card(first.id).locator(".wb-picform select").nth(1).selectOption("16:9");
await card(first.id).locator(".wb-picgo").click();
await page.waitForTimeout(250);
const busy = await page.evaluate((id) => {
  const r = document.querySelector(`.wb-world > .wb-card[data-id="${id}"] .wb-busyline rect:not(.wb-busytrack)`);
  return r ? { anim: getComputedStyle(r).animationName, w: Number(r.getAttribute("width")), stroke: getComputedStyle(r).stroke } : null;
}, first.id);
check("while it works, a line runs round the card", busy && busy.anim === "wbBusyRound" && busy.w > 100, JSON.stringify(busy));
await shot("B3-busy");
await page.waitForFunction((args) => {
  const n = document.querySelector(`.wb-world > .wb-card[data-id="${args.id}"] img.wb-img`);
  return n && n.getAttribute("src") !== args.was && n.complete && n.naturalWidth > 0;
}, { id: first.id, was: upSrc }, { timeout: 60000 }).catch(() => {});
const changed = await page.evaluate((id) => {
  const n = document.querySelector(`.wb-world > .wb-card[data-id="${id}"] img.wb-img`);
  return n ? { src: n.getAttribute("src"), w: n.naturalWidth, h: n.naturalHeight, busy: !!document.querySelector(`.wb-world > .wb-card[data-id="${id}"] .wb-busyline`) } : null;
}, first.id);
check("the changed picture replaces it", changed && changed.src !== upSrc && /^\/api\/buzzy\/assets\//.test(changed.src), JSON.stringify(changed));
check("in the shape asked (16:9; the stand-in sent a square)", changed && Math.abs(changed.w / changed.h - 16 / 9) < 0.03, JSON.stringify(changed));
check("the line stops when it is done", changed && !changed.busy);
if (STANDIN) {
  const asked = await fetch(`${STANDIN}/images`).then((r) => r.json()).catch(() => []);
  const lastAsk = asked[asked.length - 1] || {};
  check("the chosen model, the shape and the picture itself went to the picture maker", lastAsk.model === "stand-in-flux" && lastAsk.aspect === "16:9" && lastAsk.refs === 1, JSON.stringify(lastAsk));
}
await shot("B4-changed");
// Make one from words.
const second = await layFrame();
await card(second.id).locator(".wb-pick-spark").click();
await card(second.id).locator(".wb-picform textarea").fill("a bee in a straw hat, watercolour");
await card(second.id).locator(".wb-picform select").nth(1).selectOption("9:16");
await card(second.id).locator(".wb-picgo").click();
await page.waitForFunction((id) => { const n = document.querySelector(`.wb-world > .wb-card[data-id="${id}"] img.wb-img`); return n && n.complete && n.naturalWidth > 0; }, second.id, { timeout: 60000 }).catch(() => {});
const made = await page.evaluate((id) => { const n = document.querySelector(`.wb-world > .wb-card[data-id="${id}"] img.wb-img`); return n ? { w: n.naturalWidth, h: n.naturalHeight } : null; }, second.id);
check("Make it from words: a picture in the frame, 9:16", made && Math.abs(made.w / made.h - 9 / 16) < 0.03, JSON.stringify(made));
// Draw one.
const third = await layFrame();
await card(third.id).locator(".wb-pick-sketch").click();
await page.waitForSelector(".wb-picpad canvas", { timeout: 5000 }).catch(() => {});
const pad = await boxOf(".wb-picpad canvas");
if (pad) {
  await page.mouse.move(pad.x + pad.w * 0.3, pad.y + pad.h * 0.3);
  await page.mouse.down();
  for (let i = 0; i < 12; i++) await page.mouse.move(pad.x + pad.w * (0.3 + i * 0.03), pad.y + pad.h * (0.3 + (i % 4) * 0.05));
  await page.mouse.up();
}
const sheet = await page.evaluate(() => {
  const cv = document.querySelector(".wb-picpad canvas");
  if (!cv) return null;
  const r = cv.getBoundingClientRect();
  const g = cv.getContext("2d");
  const px = g.getImageData(0, 0, cv.width, cv.height).data;
  let inked = 0;
  for (let i = 0; i < px.length; i += 4 * 97) if (px[i] < 200 || px[i + 1] < 200 || px[i + 2] < 200) inked++;
  return { w: Math.round(r.width), h: Math.round(r.height), inked };
});
check("Draw it opens a sheet big enough to draw on", sheet && sheet.w >= 240 && sheet.h >= 240, JSON.stringify(sheet));
check("what is drawn is on the sheet", sheet && sheet.inked > 0, JSON.stringify(sheet));
await shot("B5-draw-pad");
await page.locator(".wb-picpad .wb-picform textarea").fill("a cosy cabin at night").catch(() => {});
await page.locator(".wb-picpad .wb-picgo").click().catch(() => {});
await page.waitForFunction((id) => { const n = document.querySelector(`.wb-world > .wb-card[data-id="${id}"] img.wb-img`); return n && n.complete && n.naturalWidth > 0; }, third.id, { timeout: 60000 }).catch(() => {});
const drawn = await page.evaluate((id) => !!document.querySelector(`.wb-world > .wb-card[data-id="${id}"] img.wb-img`), third.id);
check("Draw it: the drawing becomes the picture in the frame", drawn && !(await page.evaluate(() => !!document.querySelector(".wb-picpad"))));
if (STANDIN) {
  const asked = await fetch(`${STANDIN}/images`).then((r) => r.json()).catch(() => []);
  const lastAsk = asked[asked.length - 1] || {};
  check("the drawing went with the words", lastAsk.refs === 1 && /cosy cabin/.test(lastAsk.words), JSON.stringify(lastAsk));
}

// ── C. A card's own colour ─────────────────────────────────────────────────────
console.log("C. Card colours");
await page.evaluate(() => { const c = document.querySelector(".wb-canvas"); c.focus(); c.dispatchEvent(new KeyboardEvent("keydown", { key: "1", altKey: true, bubbles: true })); });
await page.waitForTimeout(700);
const picBox = await card(first.id).locator(".wb-imgwrap").boundingBox();
await page.mouse.move(picBox.x + picBox.width / 2, picBox.y + 12);
await card(first.id).locator(":scope > .wb-cardmenu").click();
await page.waitForSelector(".wb-menu:not([hidden]) .wb-menu-colours button", { timeout: 5000 }).catch(() => {});
const menuNow = await page.evaluate(() => [...document.querySelectorAll(".wb-menu:not([hidden]) .wb-menu-item span:first-child")].map((s) => s.textContent));
const swatches = await page.evaluate(() => [...document.querySelectorAll(".wb-menu:not([hidden]) .wb-menu-colours button")].map((b) => b.getAttribute("aria-label")));
check("its menu offers a colour for the card (Default and ten colours)", swatches.length === 11 && swatches.includes("Blue"), JSON.stringify(swatches));
check(LOCAL ? "Show in folder is offered for a picture (the app on a computer)" : "the website never offers Show in folder", LOCAL ? menuNow.includes("Show in folder") : !menuNow.includes("Show in folder"), JSON.stringify(menuNow));
await shot("C1-menu");
await page.locator('.wb-menu:not([hidden]) .wb-menu-colours button[aria-label="Blue"]').click();
await page.waitForTimeout(400);
const tinted = await card(first.id).evaluate((n) => ({ cls: n.className, tint: n.style.getPropertyValue("--wb-tint"), bg: getComputedStyle(n).backgroundColor }));
check("the card takes the colour", /wb-tinted/.test(tinted.cls) && tinted.tint === "#2f80ed", JSON.stringify(tinted));
await page.waitForTimeout(2600);
const savedColour = await page.evaluate(async (id) => {
  const key = Object.keys(localStorage).find((k) => /^bz\.board\.sess_/.test(k));
  const boardId = key ? key.slice("bz.board.".length).split("~")[0] : "";
  const r = await fetch("/api/buzzy/whiteboards/" + encodeURIComponent(boardId), { credentials: "same-origin" });
  const j = await r.json().catch(() => null);
  const cards = (j && (j.board || j.state || j).cards) || (j && j.board && j.board.state && j.board.state.cards) || [];
  const c = cards.find((k) => k.id === id);
  return { boardId, color: c ? c.color : null, trace: !!cards.find((k) => k.kind === "trace" && k.trace) };
}, first.id);
check("the colour is kept with the board in the account", savedColour.color === "#2f80ed", JSON.stringify(savedColour));
check("the How it works box is kept with the board too", savedColour.trace, JSON.stringify(savedColour));
await shot("C2-tinted");

// ── D. Show in folder ─────────────────────────────────────────────────────────
console.log("D. Show in folder");
if (LOCAL) {
  const before = existsSync(REVEAL_LOG) ? readFileSync(REVEAL_LOG, "utf8").trim().split("\n").filter(Boolean).length : 0;
  await page.mouse.move(picBox.x + picBox.width / 2, picBox.y + 12);
  await card(first.id).locator(":scope > .wb-cardmenu").click();
  await page.locator(".wb-menu:not([hidden]) .wb-menu-item", { hasText: "Show in folder" }).click();
  await page.waitForTimeout(1500);
  const lines = existsSync(REVEAL_LOG) ? readFileSync(REVEAL_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const picPath = lines.length > before ? lines[lines.length - 1].path : "";
  check("Show in folder on the picture: its file is written in the folder and shown", picPath.startsWith(FILES_DIR) && /\.png$/.test(picPath) && existsSync(picPath), JSON.stringify(lines.slice(-2)));
  check("the picture's file is under Assets, like the Memory tree", /\/Assets\//.test(picPath), picPath);
  // The Chat card: its whole conversation as a readable file.
  await page.keyboard.press("Escape").catch(() => {});
  await page.evaluate(() => { const c = document.querySelector(".wb-canvas"); c.focus(); c.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })); c.dispatchEvent(new KeyboardEvent("keydown", { key: "1", altKey: true, bubbles: true })); });
  await page.waitForTimeout(700);
  // The Chat card's bar where it can be pressed: the board moved down (arrow keys) until it shows.
  for (let i = 0; i < 12; i++) {
    const b = await boxOf(".wb-k-chat .wb-chat-bar"), cv = await boxOf(".wb-canvas");
    if (b && cv && b.y > cv.y + 12) break;
    await page.evaluate(() => { const c = document.querySelector(".wb-canvas"); c.focus(); c.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true })); });
    await page.waitForTimeout(120);
  }
  const chatTop = await boxOf(".wb-k-chat .wb-chat-bar");
  console.log("      chat bar:", JSON.stringify(chatTop), "under the pointer:", await page.evaluate((p) => { const e = document.elementFromPoint(p.x, p.y); return e ? e.className && String(e.className.baseVal ?? e.className) : null; }, { x: chatTop.x + 40, y: chatTop.y + chatTop.h / 2 }));
  await page.mouse.move(chatTop.x + 40, chatTop.y + chatTop.h / 2);
  await page.locator(".wb-card.wb-k-chat > .wb-cardmenu").click();
  await page.waitForTimeout(300);
  await shot("D1-chat-menu");
  const chatMenu = await page.evaluate(() => [...document.querySelectorAll(".wb-menu:not([hidden]) .wb-menu-item span:first-child")].map((s) => s.textContent));
  check("the Chat card offers Show in folder", chatMenu.includes("Show in folder"), JSON.stringify(chatMenu));
  await page.locator(".wb-menu:not([hidden]) .wb-menu-item", { hasText: "Show in folder" }).click().catch(() => {});
  await page.waitForTimeout(1800);
  const lines2 = existsSync(REVEAL_LOG) ? readFileSync(REVEAL_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const chatPath = lines2.length ? lines2[lines2.length - 1].path : "";
  const chatText = chatPath && existsSync(chatPath) ? readFileSync(chatPath, "utf8") : "";
  check("the chat is a readable file with what was said", /\.md$/.test(chatPath) && /What's the weather like\?/.test(chatText) && /\*\*BeeZilla\*\*/.test(chatText), JSON.stringify({ chatPath, chatText: chatText.slice(0, 200) }));
  // The whole tree follows in the background.
  await page.waitForTimeout(2500);
  const walk = (d) => readdirSync(d).flatMap((f) => { const p = join(d, f); return statSync(p).isDirectory() ? walk(p) : [p]; });
  const all = FILES_DIR && existsSync(FILES_DIR) ? walk(FILES_DIR) : [];
  check("the folder holds the Memory tree: chats, pictures, agent.md", all.some((p) => /\/Assets\//.test(p)) && all.some((p) => /\.md$/.test(p)) && all.some((p) => /agent\.md$/.test(p)), JSON.stringify(all.slice(0, 12)));
  // History and Memory offer it too.
  await page.goto(`${ORIGIN}/buzzy/memory`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector(".bzb", { timeout: 20000 }).catch(() => {});
  await page.waitForTimeout(2500);
  const memBtn = await page.evaluate(() => { const b = [...document.querySelectorAll(".bzb-btn")].find((x) => x.textContent === "Show the BeeZilla folder"); return b ? !b.hidden : false; });
  check("Memory: Show the BeeZilla folder", memBtn);
} else {
  const status = await page.evaluate(() => fetch("/api/buzzy/folder", { credentials: "same-origin" }).then((r) => r.json()));
  check("the website says it has no folder on this computer", status && status.local === false, JSON.stringify(status));
  const refused = await page.evaluate(() => fetch("/api/buzzy/folder", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ thing: "root" }) }).then((r) => r.status));
  check("and refuses to show one", refused === 404, String(refused));
}

check("no page errors", pageErrors.length === 0, JSON.stringify(pageErrors.slice(0, 3)));
console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
await context.close().catch(() => {});
process.exit(failures ? 1 : 0);
