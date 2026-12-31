// A video on the Idea Board: a video card with a chat joined to it, and a picture joined to it as
// its first frame (owner, 2026-12-08: "when I say make a video, it should make a new card, right?
// And then it should have a separate card with instructions … it should have a chat. The chat should
// have a line be plugged into the video creation. So you can just type in the chat and then it will
// create the video. You can also talk to the chat … put down an image and draw a line, and then boom,
// it can create a video based on that image").
//
// In a real browser, signed in, on a production build whose video maker is the stand-in
// (scripts/standin-clip-provider.mjs) and whose chat model is scripts/stand-in-model.mjs:
//   A. Video → Make a video: a chat joined to a video card, its box ready, "Make video", Speak
//   B. typed words make the video: the maker is asked for exactly that; the card plays it; the
//      chat says it is done
//   C. "make it at night" in the same chat makes it again, changed (what it showed + the change)
//   D. a line from a picture to the video card starts it at once, from that picture
//   E. a video still being made when the page reloads is finished on its card all the same
//   F. "make a video of …" in Talk: the board gets the video card with the words on a chat joined
//      to it (no "Video maker" step card), and it fills in
//   G. a line let go out of a video card makes a chat for that video
//   H. Speak in Brave into the video's chat (its browser speech service is missing)
//   I. the cases the review of #681 found (run before H)
//   J. a Talk reply that arrives while you type in a box on the board leaves your keys there
//
// usage: node scripts/probe-video-on-the-board.mjs <origin>
//   BZ_PROBE_CDP=<DevTools address>  BZ_MAIL_LOG=<server>/.data/outbound-mail.jsonl
//   STANDIN_CLIP_FILE=<the stand-in's video (made here if missing)>  STANDIN_CLIP_LOG=<its request log>
//   BZ_PROBE_SHOTS=<folder for screenshots>
import { createRequire } from "node:module";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
const CLIP_FILE = process.env.STANDIN_CLIP_FILE || "";
const CLIP_LOG = process.env.STANDIN_CLIP_LOG || "";

async function devSignIn() {
  const email = `probe-videoboard-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST", headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 30; i++) {
    if (existsSync(MAIL_LOG)) {
      for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
        let mail; try { mail = JSON.parse(line); } catch { continue; }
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
// The fake media device is what lets step H ("Speak in Brave") record at all in a headless
// browser: without it getUserMedia yields no audio and the probe answers "heardBlob: 0".
const browser = process.env.BZ_PROBE_CDP
  ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP)
  : await chromium.launch({ args: ["--no-sandbox", "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addCookies([{ name: cookie.slice(0, eqAt), value: cookie.slice(eqAt + 1), domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax" }]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort());

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
}
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
// Every video job the page asks about, in order (the board's follower and Talk's own check).
const polled = [];
page.on("request", (r) => { const m = /\/api\/buzzy\/video\/(clip-[A-Za-z0-9._:-]+)/.exec(r.url()); if (m && !polled.includes(m[1])) polled.push(m[1]); });
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/board-${name}.png` }); };
const clipLog = () => (CLIP_LOG && existsSync(CLIP_LOG) ? readFileSync(CLIP_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);
const postsSince = (n) => clipLog().slice(n).filter((r) => r.method === "POST" && r.path === "/api/v1/videos");

async function openBoard() {
  await page.evaluate(() => document.getElementById("chatInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
  await page.waitForFunction(() => window.BeeZillaWhiteboard && window.BeeZillaWhiteboard.current() && document.querySelector(".wb-canvas"), null, { timeout: 30000 });
  await page.waitForTimeout(700);
}
await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#chatInput", { timeout: 30000 });
await page.waitForTimeout(1000);

// The stand-in's "made" video (a squirrel-ish shape running up a tree), recorded in the browser.
if (CLIP_FILE && !existsSync(CLIP_FILE)) {
  const b64 = await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 640; c.height = 360;
    const g = c.getContext("2d");
    const rec = new MediaRecorder(c.captureStream(24), { mimeType: "video/webm" });
    const parts = [];
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const t0 = performance.now();
    let raf = 0;
    const draw = () => {
      const t = (performance.now() - t0) / 3000;
      g.fillStyle = "#7ec8f0"; g.fillRect(0, 0, 640, 360);
      g.fillStyle = "#6b4423"; g.fillRect(290, 20, 60, 300);
      g.fillStyle = "#b5651d"; g.beginPath(); g.ellipse(330, 290 - (t % 1) * 260, 16, 24, 0, 0, Math.PI * 2); g.fill();
      raf = requestAnimationFrame(draw);
    };
    draw();
    rec.start(200);
    await new Promise((r) => setTimeout(r, 3000));
    rec.stop();
    await new Promise((r) => (rec.onstop = r));
    cancelAnimationFrame(raf);
    const buf = new Uint8Array(await new Blob(parts, { type: "video/webm" }).arrayBuffer());
    let s = "";
    for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return btoa(s);
  });
  writeFileSync(CLIP_FILE, Buffer.from(b64, "base64"));
}

await openBoard();
// A conversation first, so the board is this conversation's and a reload can open it again.
await page.locator("#chatInput").fill("Hello, BeeZilla");
await page.locator("#chatInput").press("Enter");
await page.waitForFunction(() => typeof window.bzTabSession === "function" && /^sess_/.test(window.bzTabSession() || ""), null, { timeout: 90000 });
await page.waitForTimeout(2500);
const mainSession = await page.evaluate(() => window.bzTabSession());
await openBoard();

const boardState = () => page.evaluate(() => {
  const b = window.BeeZillaWhiteboard.current();
  const st = b.state ? b.state() : null;
  return st || null;
});
const videoCards = () => page.evaluate(() => [...document.querySelectorAll(".wb-world > .wb-card.wb-k-video")].map((n) => ({
  id: n.getAttribute("data-id"), running: n.classList.contains("wb-s-running"), failed: n.classList.contains("wb-s-failed"),
  src: (n.querySelector("video") || {}).getAttribute ? n.querySelector("video") && n.querySelector("video").getAttribute("src") : null,
  words: (n.querySelector(".wb-vwords") || {}).textContent || "", text: n.textContent.replace(/\s+/g, " ").trim().slice(0, 200),
})));
const askCards = () => page.evaluate(() => [...document.querySelectorAll(".wb-world > .wb-card.wb-k-ask")].map((n) => ({
  id: n.getAttribute("data-id"), video: n.classList.contains("wb-ask-video"),
  q: [...n.querySelectorAll(".wb-ask-q")].map((x) => x.textContent), a: [...n.querySelectorAll(".wb-ask-a")].map((x) => x.textContent),
  placeholder: (n.querySelector(".wb-ask-in") || {}).placeholder || "", go: (n.querySelector(".wb-ask-go") || {}).textContent || "",
  speak: !!n.querySelector(".wb-ask-speak"), about: (n.querySelector(".wb-ask-about") || {}).textContent || "",
})));
async function waitVideoDone(id, ms = 60000) {
  return page.waitForFunction((id) => {
    const n = document.querySelector(`.wb-world > .wb-card[data-id="${id}"]`);
    const v = n && n.querySelector("video.wb-video");
    return !!(n && !n.classList.contains("wb-s-running") && v && /\/api\/buzzy\/assets\/\d+/.test(v.getAttribute("src") || ""));
  }, id, { timeout: ms }).then(() => true).catch(() => false);
}

// ── A. Make a video: a chat joined to a video card ───────────────────────────
const linesBefore = await page.evaluate(() => document.querySelectorAll("path.wb-link").length);
await page.locator('.wb-tool[data-group="video"]').click();
await page.waitForTimeout(300);
await page.locator('.wb-fly-item[data-tool="makeVideo"]').click();
await page.waitForTimeout(800);
let vids = await videoCards();
let asks = await askCards();
check("A. Make a video puts a video card and a chat on the board", vids.length === 1 && asks.length === 1, JSON.stringify({ vids, asks }));
const vid = vids[0] && vids[0].id, chatId = asks[0] && asks[0].id;
const linesAfter = await page.evaluate(() => document.querySelectorAll("path.wb-link").length);
check("A. …joined by a line", linesAfter === linesBefore + 1, `${linesBefore} → ${linesAfter}`);
check("A. the chat is the video's: 'What should the video show?', Make video, Speak", asks[0] && asks[0].video && asks[0].placeholder === "What should the video show?" && /Make video/.test(asks[0].go) && asks[0].speak, JSON.stringify(asks[0]));
check("A. its box has the keys at once", await page.evaluate(() => !!document.activeElement && document.activeElement.classList.contains("wb-ask-in")));
check("A. the video card says where the video will play", /Your video plays here/.test(vids[0] && vids[0].text), JSON.stringify(vids[0]));
await shot("A-make-a-video");

// ── B. Typed words make the video ────────────────────────────────────────────
let before = clipLog().length;
await page.keyboard.type("a squirrel running up a tree");
await page.keyboard.press("Enter");
await page.waitForTimeout(1500);
let posts = postsSince(before);
check("B. the video maker is asked once, for those words", posts.length === 1 && String(posts[0].body.prompt).startsWith("a squirrel running up a tree.") && !posts[0].body.frame_images, JSON.stringify(posts.map((p) => p.body)));
vids = await videoCards();
asks = await askCards();
check("B. the card says it is being made", vids[0] && vids[0].running && /Making the video/.test(vids[0].text), JSON.stringify(vids[0]));
check("B. the chat keeps the words and says it is being made", asks[0] && asks[0].q[0] === "a squirrel running up a tree" && /^Making it/.test(asks[0].a[0] || ""), JSON.stringify(asks[0]));
await shot("B-making");
check("B. the finished video plays on the card", await waitVideoDone(vid), JSON.stringify(await videoCards()));
const plays = await page.evaluate(async (id) => {
  const v = document.querySelector(`.wb-card[data-id="${id}"] video.wb-video`);
  if (!v) return { ok: false };
  v.muted = true;
  try { await v.play(); } catch (e) { return { ok: false, e: String(e) }; }
  await new Promise((r) => setTimeout(r, 1000));
  const out = { ok: !v.paused && v.currentTime > 0.2, w: v.videoWidth };
  v.pause();
  return out;
}, vid);
check("B. …and it really plays", plays.ok && plays.w > 0, JSON.stringify(plays));
asks = await askCards();
check("B. the chat says it is done", /^Done — it's playing in the video card/.test(asks[0].a[0] || ""), JSON.stringify(asks[0]));
vids = await videoCards();
check("B. the card is named after what the video shows", /VIDEO\s*A squirrel running up a tree/i.test(vids[0].text), JSON.stringify(vids[0]));
await shot("B-done");

// ── C. A change in the same chat ─────────────────────────────────────────────
before = clipLog().length;
await page.locator(`.wb-card[data-id="${chatId}"] .wb-ask-in`).fill("make it at night");
await page.locator(`.wb-card[data-id="${chatId}"] .wb-ask-in`).press("Enter");
await page.waitForTimeout(1500);
posts = postsSince(before);
check("C. 'make it at night' makes it again, changed", posts.length === 1 && String(posts[0].body.prompt).startsWith("a squirrel running up a tree. Change: make it at night."), JSON.stringify(posts.map((p) => p.body.prompt)));
check("C. …and it finishes", await waitVideoDone(vid));

// ── D. A line from a picture to the video card: boom ─────────────────────────
const pic = await page.evaluate(async () => {
  const cv = document.createElement("canvas");
  cv.width = 480; cv.height = 320;
  const g = cv.getContext("2d");
  g.fillStyle = "#0b1d3a"; g.fillRect(0, 0, 480, 320);
  g.fillStyle = "#f4f1de"; g.beginPath(); g.arc(240, 120, 60, 0, Math.PI * 2); g.fill();
  g.fillStyle = "#2a9d8f"; g.fillRect(0, 250, 480, 70);
  const blob = await new Promise((r) => cv.toBlob(r, "image/png"));
  const r = await fetch("/api/buzzy/assets", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "image/png", "x-bz-path": "Moon-over-the-hills.png" }, body: blob });
  const j = await r.json();
  const board = window.BeeZillaWhiteboard.current();
  const c = board.addCard({ kind: "image", title: "Moon over the hills", url: "/api/buzzy/assets/" + j.id, contentType: "image/png" });
  return { id: c.id, url: c.url };
});
await page.waitForTimeout(800);
const picNode = page.locator(`.wb-card[data-id="${pic.id}"]`);
// Out of the chat's box, then the whole board in view (Shift+1 on the board itself).
await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
await page.locator(".wb-canvas").focus();
await page.locator(".wb-canvas").press("Shift+Digit1");
await page.waitForTimeout(800);
// A point on a card that is really the card's (not under the header, its dot or its player).
const pointOn = (id) => page.evaluate((id) => {
  const n = document.querySelector(`.wb-world > .wb-card[data-id="${id}"]`);
  if (!n) return null;
  const r = n.getBoundingClientRect();
  for (let fy = 0.15; fy <= 0.95; fy += 0.08) for (let fx = 0.2; fx <= 0.8; fx += 0.1) {
    const x = r.left + r.width * fx, y = r.top + r.height * fy;
    const e = document.elementFromPoint(x, y);
    if (e && e.closest(".wb-card") === n && !e.closest(".wb-port, .wb-rm, video, button, textarea")) return [Math.round(x), Math.round(y)];
  }
  return null;
}, id);
await picNode.hover();
const port = await picNode.locator(".wb-port").boundingBox();
const target = await pointOn(vid);
check("D. the video card is in view to draw the line to", Boolean(target), JSON.stringify(await page.locator(`.wb-card[data-id="${vid}"]`).boundingBox()));
before = clipLog().length;
await page.mouse.move(port.x + port.width / 2, port.y + port.height / 2);
await page.mouse.down();
await page.mouse.move(target[0] - 40, target[1], { steps: 8 });
await page.mouse.move(target[0], target[1], { steps: 4 });
await page.mouse.up();
await page.waitForTimeout(1500);
posts = postsSince(before);
check("D. drawing the line starts a video at once", posts.length === 1, JSON.stringify(posts.map((p) => p.body)));
check("D. …from that picture (its first frame)", posts[0] && posts[0].body.frame_images && posts[0].body.frame_images[0].frame_type === "first_frame" && /^data:image\/png;base64,/.test(posts[0].body.frame_images[0].image_url.url), JSON.stringify(posts[0] && posts[0].body));
check("D. …showing what the card showed (not the change twice)", posts[0] && /^Bring this picture to life: a squirrel running up a tree\. Change: make it at night\. Keep/.test(String(posts[0].body.prompt)), String(posts[0] && posts[0].body.prompt));
await shot("D-picture-line");
check("D. …and it finishes", await waitVideoDone(vid));

// ── E. A reload while a video is being made ──────────────────────────────────
before = clipLog().length;
await page.locator(`.wb-card[data-id="${chatId}"] .wb-ask-in`).fill("now slower");
await page.locator(`.wb-card[data-id="${chatId}"] .wb-ask-in`).press("Enter");
await page.waitForFunction(() => { const n = document.querySelector(".wb-world > .wb-card.wb-k-video"); return n && n.classList.contains("wb-s-running"); }, null, { timeout: 10000 }).catch(() => {});
await page.waitForTimeout(2500);   // the job id is on the card and saved
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForSelector("#chatInput", { timeout: 30000 });
await page.waitForTimeout(1200);
await page.evaluate((id) => window.bzOpenSession && window.bzOpenSession({ id }), mainSession);
await page.waitForTimeout(1500);
await openBoard();
const afterReload = await page.waitForFunction(() => document.querySelector(".wb-world > .wb-card.wb-k-video"), null, { timeout: 20000 }).then(() => true).catch(() => false);
check("E. after a reload the video card is still there", afterReload, JSON.stringify(await videoCards()));
const vid2 = (await videoCards())[0] && (await videoCards())[0].id;
check("E. …and the video it was making lands on it", await waitVideoDone(vid2, 60000), JSON.stringify(await videoCards()));
const afterE = clipLog().slice(before);
check("E. …from one job, not a new one", afterE.filter((r) => r.method === "POST" && r.path === "/api/v1/videos").length === 1, JSON.stringify(afterE.filter((r) => r.method === "POST")));
await shot("E-after-reload");

// ── F. Asked in Talk: the video card, with its words on a chat joined to it ──
const asksBefore = (await askCards()).length;
const vidsBefore = (await videoCards()).length;
before = clipLog().length;
// The pointer rests on the moon picture just before: a plain video request must not start from it
// (DeepSeek's review: a picture the pointer merely touched hijacked the request).
await picNode.hover().catch(() => {});
await page.waitForTimeout(400);
await page.locator("#chatInput").fill("make a video of a fox jumping into the snow");
await page.locator("#chatInput").press("Enter");
await page.waitForFunction((n) => document.querySelectorAll(".wb-world > .wb-card.wb-k-video").length > n, vidsBefore, { timeout: 90000 }).catch(() => {});
await page.waitForTimeout(1500);
const fAsks = await askCards();
const fVids = await videoCards();
const fChat = fAsks.find((a) => a.q[0] === "make a video of a fox jumping into the snow");
check("F. Talk's video is a card on the board", fVids.length === vidsBefore + 1, JSON.stringify(fVids));
check("F. …with its words on a chat joined to it", fAsks.length === asksBefore + 1 && fChat && fChat.video, JSON.stringify(fAsks));
check("F. …and no 'Video maker' step card", await page.evaluate(() => ![...document.querySelectorAll(".wb-world > .wb-card.wb-k-skill")].some((n) => /Video maker/.test(n.textContent))), "a Video maker card is on the board");
const fNew = fVids.find((v) => !vids.some((o) => o.id === v.id) && v.id !== vid2) || fVids[fVids.length - 1];
check("F. …which fills in when it is done", await waitVideoDone(fNew.id, 90000), JSON.stringify(await videoCards()));
check("F. the maker was asked once for it", postsSince(before).length === 1 && String(postsSince(before)[0].body.prompt).startsWith("a fox jumping into the snow."), JSON.stringify(postsSince(before).map((p) => p.body.prompt)));
check("F. …with no picture (the one the pointer rested on is not used)", postsSince(before).length === 1 && !postsSince(before)[0].body.frame_images, JSON.stringify(postsSince(before).map((p) => p.body)));
await page.waitForTimeout(1200);
const fDone = (await askCards()).find((a) => a.q[0] === "make a video of a fox jumping into the snow");
check("F. its chat says it is done", fDone && /^Done/.test(fDone.a[0] || ""), JSON.stringify(fDone));
const fCard = (await videoCards()).find((v) => v.id === fNew.id);
check("F. the finished card is named after what it shows, with no 'making' words left on it", fCard && /A fox jumping into the snow/.test(fCard.text) && !/Making/.test(fCard.text) && !/clip-\d{4}/.test(fCard.text), JSON.stringify(fCard));
await shot("F-from-talk");

// ── G. A line let go out of a video card: a chat for that video ──────────────
const gv = page.locator(`.wb-card[data-id="${fNew.id}"]`);
await gv.hover();
const gp = await gv.locator(".wb-port").boundingBox();
const asksG = (await askCards()).length;
const spot = await page.evaluate(({ x, y }) => {
  for (let dx = 120; dx < 600; dx += 40) for (let dy = -200; dy < 300; dy += 40) {
    const e = document.elementFromPoint(x + dx, y + dy);
    if (e && e.closest(".wb-canvas") && !e.closest(".wb-card, .wb-zoom, .wb-toolbar, .wb-selbar, path")) return [x + dx, y + dy];
  }
  return null;
}, { x: gp.x, y: gp.y });
if (spot) {
  await page.mouse.move(gp.x + gp.width / 2, gp.y + gp.height / 2);
  await page.mouse.down();
  await page.mouse.move(spot[0] - 40, spot[1], { steps: 6 });
  await page.mouse.move(spot[0], spot[1], { steps: 3 });
  await page.mouse.up();
  await page.waitForTimeout(700);
}
const gAsks = await askCards();
const gNew = gAsks.find((a) => !a.q.length);
check("G. a line out of a video card makes a chat for that video", gAsks.length === asksG + 1 && gNew && gNew.video && gNew.placeholder === "What should the video show?", JSON.stringify(gAsks));
await shot("G-line-out");

// ── I. What DeepSeek's review found (each now holds) ─────────────────────────
// I1. A late "done" from Talk's own check for the FIRST take, arriving BEFORE the new
// take's POST has returned (so the card has no new job id yet), never lands on the card.
const foxChatId = (await askCards()).find((a) => a.q[0] === "make a video of a fox jumping into the snow").id;
const jobA = polled.find((j) => j) && polled[polled.length - 1];
before = clipLog().length;
let heldPosts = 0;
await page.route("**/api/buzzy/video", async (route) => {
  if (route.request().method() !== "POST") return route.continue();
  heldPosts += 1;
  await new Promise((r) => setTimeout(r, 2500));   // keep the new job id out of the card
  return route.continue();
});
await page.locator(`.wb-card[data-id="${foxChatId}"] .wb-ask-in`).fill("make it at night");
await page.locator(`.wb-card[data-id="${foxChatId}"] .wb-ask-in`).press("Enter");
await page.waitForFunction((id) => { const n = document.querySelector(`.wb-world > .wb-card[data-id="${id}"]`); return n && n.classList.contains("wb-s-running"); }, fNew.id, { timeout: 10000 }).catch(() => {});
// The card is running with no job id: a late done for the previous take is not its to settle.
await page.evaluate(({ jobA }) => window.BeeZillaWhiteboard.current().flow({ kind: "output", id: "out:video:" + jobA, title: "clip-old.mp4", state: "done", url: "/api/buzzy/assets/999999", contentType: "video/mp4", detail: "" }), { jobA });
await page.waitForTimeout(400);
const i1 = (await videoCards()).find((v) => v.id === fNew.id);
const i1chat = (await askCards()).find((a) => a.id === foxChatId);
check("I1. a late 'done' that arrives before the new job id leaves the new take running", Boolean(jobA) && heldPosts === 1 && i1 && i1.running && !/999999/.test(String(i1.src || "")) && /^Making it/.test(i1chat.a[i1chat.a.length - 1] || ""), JSON.stringify({ jobA, heldPosts, i1, a: i1chat && i1chat.a }));
await page.unroute("**/api/buzzy/video");
check("I1. …and the new take still finishes", await waitVideoDone(fNew.id, 60000));
const i1done = (await videoCards()).find((v) => v.id === fNew.id);
check("I1. …and plays its own take, never the late one", i1done && !/999999/.test(String(i1done.src || "")), JSON.stringify(i1done));
const i1after = (await askCards()).find((a) => a.id === foxChatId);
check("I1. …each exchange says its own take is done", i1after.a.length === 2 && i1after.a.every((x) => /^Done/.test(x)), JSON.stringify(i1after.a));

// I1b. The same race, deterministically: a card that already holds a job, "Make it again" with
// the new POST held (so the card has no new job id), and the old take's done fired in that window.
const i1bId = await page.evaluate(() => window.BeeZillaWhiteboard.current().addCard({
  kind: "video", title: "A heron", body: "a heron standing in a pond", maker: true, exact: true,
  flow: "out:video:clip-standin_hold", taskId: "clip-standin_hold", url: "/api/buzzy/assets/1", contentType: "video/mp4",
}).id);
await page.waitForTimeout(600);
let heldB = 0;
await page.route("**/api/buzzy/video", async (route) => {
  if (route.request().method() !== "POST") return route.continue();
  heldB += 1;
  await new Promise((r) => setTimeout(r, 2500));
  return route.continue();
});
await page.locator(`.wb-card[data-id="${i1bId}"] .wb-vgo`).click();
await page.waitForTimeout(400);
await page.evaluate(() => window.BeeZillaWhiteboard.current().flow({ kind: "output", id: "out:video:clip-standin_hold", title: "clip-old.mp4", state: "done", url: "/api/buzzy/assets/999999", contentType: "video/mp4", detail: "" }));
await page.waitForTimeout(300);
const i1b = await page.evaluate((id) => {
  const n = document.querySelector(`.wb-card[data-id="${id}"]`);
  const v = n && n.querySelector("video.wb-video");
  return { running: !!n && n.classList.contains("wb-s-running"), src: v ? v.getAttribute("src") : null };
}, i1bId);
check("I1b. a late 'done' cannot land on a start with no new job id", heldB === 1 && i1b.running && !/999999/.test(String(i1b.src || "")), JSON.stringify({ heldB, i1b }));
await page.unroute("**/api/buzzy/video");

// I1c. The same hold, but after a start that FAILED and a Try again: the retry used to take its
// empty taskId as "the take before", wiping the stored earlier id, so the earlier take's late
// "done" landed on the retry while that retry's own POST was still out (review, #681).
const i1cId = await page.evaluate(() => window.BeeZillaWhiteboard.current().addCard({
  kind: "video", title: "A heron", body: "a heron standing in a pond", maker: true, exact: true,
  flow: "out:video:clip-standin_done", taskId: "clip-standin_done", url: "/api/buzzy/assets/1", contentType: "video/mp4",
}).id);
await page.waitForTimeout(600);
await page.route("**/api/buzzy/video", (route) => route.request().method() === "POST"
  ? route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ ok: false, error: "The video maker answered 500.", code: "provider_error" }) })
  : route.continue());
await page.locator(`.wb-card[data-id="${i1cId}"] .wb-vgo`).click();
await page.waitForTimeout(1200);
const i1cFail = await page.evaluate((id) => {
  const n = document.querySelector(`.wb-card[data-id="${id}"]`);
  return n ? { failed: n.classList.contains("wb-s-failed"), go: (n.querySelector(".wb-vgo") || {}).textContent || "", before: (n.querySelector(".wb-vbefore") || {}).textContent || "" } : null;
}, i1cId);
check("I1c. Make it again with the POST refused fails, shows the take before, and offers Try again", i1cFail && i1cFail.failed && i1cFail.before === "The take before" && /Try again/.test(i1cFail.go), JSON.stringify(i1cFail));
await page.unroute("**/api/buzzy/video");
let heldC = 0;
await page.route("**/api/buzzy/video", async (route) => {
  if (route.request().method() !== "POST") return route.continue();
  heldC += 1;
  await new Promise((r) => setTimeout(r, 2500));   // the retry's job id is still out
  return route.continue();
});
await page.locator(`.wb-card[data-id="${i1cId}"] .wb-vgo`).click();
await page.waitForTimeout(400);
await page.evaluate(() => window.BeeZillaWhiteboard.current().flow({ kind: "output", id: "out:video:clip-standin_done", title: "clip-old.mp4", state: "done", url: "/api/buzzy/assets/999999", contentType: "video/mp4", detail: "" }));
await page.waitForTimeout(400);
const i1c = await page.evaluate((id) => {
  const n = document.querySelector(`.wb-card[data-id="${id}"]`);
  const v = n && n.querySelector("video.wb-video");
  return { running: !!n && n.classList.contains("wb-s-running"), failed: !!n && n.classList.contains("wb-s-failed"), src: v ? v.getAttribute("src") : null };
}, i1cId);
check("I1c. the earlier take's done cannot land on the retry after a failed start", heldC === 1 && i1c.running && !i1c.failed && !/999999/.test(String(i1c.src || "")), JSON.stringify({ heldC, i1c }));
await page.unroute("**/api/buzzy/video");
check("I1c. …and the retry still finishes on its own take", await waitVideoDone(i1cId, 60000) && !/999999/.test(String(((await videoCards()).find((v) => v.id === i1cId) || {}).src || "")), JSON.stringify((await videoCards()).find((v) => v.id === i1cId)));

// I2. "At night, a fox crosses the road" is a new scene, not a change to the last one.
before = clipLog().length;
await page.locator(`.wb-card[data-id="${chatId}"] .wb-ask-in`).fill("At night, a fox crosses the road");
await page.locator(`.wb-card[data-id="${chatId}"] .wb-ask-in`).press("Enter");
await page.waitForTimeout(1500);
// (This card has the moon picture joined since D, so its prompt starts from the picture.)
check("I2. a sentence that opens with a time is a new scene", postsSince(before).length === 1 && /: At night, a fox crosses the road\./.test(String(postsSince(before)[0].body.prompt)) && !/Change:/.test(String(postsSince(before)[0].body.prompt)), JSON.stringify(postsSince(before).map((p) => p.body.prompt)));
await waitVideoDone(vid2 || vid, 60000);

// I3. A take that fails shows the take before, labelled as such, and Try again.
await page.route("**/api/buzzy/video", (route) => route.request().method() === "POST"
  ? route.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ ok: false, error: "The video maker answered 500.", code: "provider_error" }) })
  : route.continue());
const i3id = vid2 || vid;                      // the squirrel's video card, and its chat
const i3chat = { id: chatId };
await page.locator(`.wb-card[data-id="${i3chat.id}"] .wb-ask-in`).fill("make it slower");
await page.locator(`.wb-card[data-id="${i3chat.id}"] .wb-ask-in`).press("Enter");
await page.waitForTimeout(1200);
const i3 = await page.evaluate((id) => { const n = document.querySelector(`.wb-world > .wb-card[data-id="${id}"]`); return n ? { failed: n.classList.contains("wb-s-failed"), before: (n.querySelector(".wb-vbefore") || {}).textContent || "", err: (n.querySelector(".wb-err") || {}).textContent || "", go: (n.querySelector(".wb-vgo") || {}).textContent || "" } : null; }, i3id);
check("I3. a failed take says why, shows the take before as that, and offers Try again", i3 && i3.failed && i3.before === "The take before" && /answered 500/.test(i3.err) && /Try again/.test(i3.go), JSON.stringify(i3));
await page.unroute("**/api/buzzy/video");

// I4. A start that never got its job (the page went away mid-start) says so, and Try again works.
let hang = null;
await page.route("**/api/buzzy/video", (route) => {
  if (route.request().method() !== "POST") return route.continue();
  hang = route;   // never answered
});
await page.locator(`.wb-card[data-id="${i3chat.id}"] .wb-ask-in`).fill("a heron standing in a pond");
await page.locator(`.wb-card[data-id="${i3chat.id}"] .wb-ask-in`).press("Enter");
await page.waitForTimeout(2500);   // running, and saved that way
await page.unroute("**/api/buzzy/video");
await page.reload({ waitUntil: "domcontentloaded" });
await page.waitForSelector("#chatInput", { timeout: 30000 });
await page.waitForTimeout(1200);
await page.evaluate((id) => window.bzOpenSession && window.bzOpenSession({ id }), mainSession);
await page.waitForTimeout(1500);
await openBoard();
await page.waitForTimeout(800);
// The reload put the view back at the saved pan, which can leave a card's own button under the
// panel's head bar — Playwright cannot click through that. Fit the whole board first, as step D
// does, so the card being clicked is really in view.
await page.locator(".wb-canvas").focus();
await page.locator(".wb-canvas").press("Shift+Digit1");
await page.waitForTimeout(600);
const i4 = await page.evaluate((id) => { const n = document.querySelector(`.wb-world > .wb-card[data-id="${id}"]`); return n ? { failed: n.classList.contains("wb-s-failed"), running: n.classList.contains("wb-s-running"), err: (n.querySelector(".wb-err") || {}).textContent || "", go: (n.querySelector(".wb-vgo") || {}).textContent || "" } : null; }, i3id);
check("I4. a start cut off by a reload is not stuck: it says so and offers Try again", i4 && i4.failed && !i4.running && /didn't finish starting|Couldn't reach BeeZilla/.test(i4.err) && /Try again/.test(i4.go), JSON.stringify(i4));
before = clipLog().length;
await page.locator(`.wb-card[data-id="${i3id}"] .wb-vgo`).click();
await page.waitForTimeout(1500);
check("I4. …and Try again makes it", postsSince(before).length === 1 && /: a heron standing in a pond\./.test(String(postsSince(before)[0].body.prompt)), JSON.stringify(postsSince(before).map((p) => p.body.prompt)));
check("I4. …and it finishes", await waitVideoDone(i3id, 60000));
// A card saved while starting, whose page went away before its job came back (no answer at all):
// opened again, it is not left "making" for ever.
const stuck = await page.evaluate(() => window.BeeZillaWhiteboard.current().addCard({ kind: "video", title: "A stuck start", maker: true, state: "running", body: "a stuck start" }).id);
await page.waitForTimeout(800);
const i4c = await page.evaluate((id) => { const n = document.querySelector(`.wb-world > .wb-card[data-id="${id}"]`); return n ? { failed: n.classList.contains("wb-s-failed"), err: (n.querySelector(".wb-err") || {}).textContent || "", go: (n.querySelector(".wb-vgo") || {}).textContent || "" } : null; }, stuck);
check("I4. a card left 'starting' with no job says it didn't finish starting, with Try again", i4c && i4c.failed && /didn't finish starting/.test(i4c.err) && /Try again/.test(i4c.go), JSON.stringify(i4c));
void hang;

// I5. A chat joined to an uploaded video file asks about it; it never makes a video.
const upload = await page.evaluate(async (src) => {
  const b = await fetch(String(src).split("#")[0], { credentials: "same-origin" }).then((r) => r.blob());
  const r = await fetch("/api/buzzy/assets", { method: "POST", credentials: "same-origin", headers: { "Content-Type": "video/webm", "x-bz-path": "my-holiday.webm" }, body: new Blob([await b.arrayBuffer(), new Uint8Array([1])], { type: "video/webm" }) });
  const j = await r.json();
  const c = window.BeeZillaWhiteboard.current().addCard({ kind: "video", title: "my-holiday.webm", url: "/api/buzzy/assets/" + j.id, contentType: "video/webm" });
  return { id: c.id };
}, (await videoCards()).find((v) => v.src).src);
await page.waitForTimeout(600);
const up = page.locator(`.wb-card[data-id="${upload.id}"]`);
// Fit the whole board (Shift+1), then hover the card: its port dot is the 4 px target a person's
// pointer aims at. If a neighbour's resize grip or a panel is over that dot, nudge the board until
// the dot really is the topmost pixel there.
await page.locator(".wb-canvas").focus();
await page.locator(".wb-canvas").press("Shift+Digit1").catch(() => {});
await page.waitForTimeout(600);
const dotUnder = (b) => page.evaluate(({ x, y }) => {
  const e = document.elementFromPoint(x, y);
  return e ? (e.closest && e.closest(".wb-port") ? "wb-port" : String(e.className || e.id || e.tagName)) : null;
}, { x: b.x + b.width / 2, y: b.y + b.height / 2 });
let upPort = null, upPortUnder = null;
for (let i = 0; i < 10; i++) {
  await up.hover({ timeout: 2500 }).catch(() => {});
  upPort = await up.locator(".wb-port").boundingBox();
  if (!upPort) break;
  upPortUnder = await dotUnder(upPort);
  if (upPortUnder === "wb-port") break;
  await page.mouse.move(700, 760);              // open canvas
  await page.mouse.wheel(60, -60);              // pan the board left and down
  await page.waitForTimeout(350);
}
const upSpot = await page.evaluate(({ x, y }) => {
  for (let dx = 120; dx < 600; dx += 40) for (let dy = -200; dy < 300; dy += 40) {
    const e = document.elementFromPoint(x + dx, y + dy);
    if (e && e.closest(".wb-canvas") && !e.closest(".wb-card, .wb-zoom, .wb-toolbar, .wb-selbar, path")) return [x + dx, y + dy];
  }
  return null;
}, { x: upPort.x, y: upPort.y });
const asksI5 = (await askCards()).map((a) => a.id);
const under = (x, y) => page.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); return e ? (e.className || e.id || e.tagName) + "" : null; }, { x, y });
const underPort = await under(upPort.x + upPort.width / 2, upPort.y + upPort.height / 2);
const underSpot = await under(upSpot[0], upSpot[1]);
await page.mouse.move(upPort.x + upPort.width / 2, upPort.y + upPort.height / 2);
await page.mouse.down();
await page.mouse.move(upSpot[0] - 40, upSpot[1], { steps: 6 });
await page.mouse.move(upSpot[0], upSpot[1], { steps: 3 });
await page.mouse.up();
await page.waitForTimeout(700);
const i5 = (await askCards()).find((a) => !asksI5.includes(a.id));
check("I5. a chat out of an uploaded video asks about it (not a video maker)", i5 && !i5.video && /Ask/.test(i5.go) && /my-holiday/.test(i5.placeholder), JSON.stringify({ i5, upPort, upPortUnder, upSpot, underPort, underSpot, asks: (await askCards()).length, links: await page.evaluate(() => document.querySelectorAll("path.wb-link").length) }));
const upFace = await page.evaluate((id) => { const n = document.querySelector(`.wb-world > .wb-card[data-id="${id}"]`); return n ? { go: !!n.querySelector(".wb-vgo"), screen: !!n.querySelector(".wb-vscreen"), video: !!n.querySelector("video") } : null; }, upload.id);
check("I5. …and the uploaded video looks as it always did (no Make video)", upFace && upFace.video && !upFace.go && !upFace.screen, JSON.stringify(upFace));
await shot("I-review-cases");

// ── H. Speak into the chat, in Brave (its speech service is missing: BeeZilla writes it out) ──
const brave = await context.newPage();
await brave.route(/openpanel\.dev/, (r) => r.abort());
await brave.addInitScript(() => {
  Object.defineProperty(navigator, "brave", { value: { isBrave: () => Promise.resolve(true) } });
  // Every microphone stream the page gets, so the probe can see that each one is stopped; and a
  // slow "allow the microphone?" when asked to be (window.__slowMic), like a person deciding.
  window.__streams = [];
  const md = navigator.mediaDevices;
  const orig = md.getUserMedia.bind(md);
  md.getUserMedia = (c) => new Promise((res, rej) => setTimeout(() => orig(c).then((s) => { window.__streams.push(s); res(s); }, rej), window.__slowMic ? 1500 : 0));
});
let heardBlob = 0;
await brave.route("**/api/buzzy/transcribe", async (route) => {
  heardBlob = (route.request().postDataBuffer() || Buffer.alloc(0)).byteLength;
  await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, text: "a hummingbird drinking from a flower" }) });
});
brave.on("pageerror", (e) => errors.push("brave: " + e.message));
await brave.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
await brave.waitForSelector("#chatInput", { timeout: 30000 });
await brave.waitForTimeout(1000);
await brave.evaluate(() => document.getElementById("chatInput").dispatchEvent(new PointerEvent("pointerdown", { bubbles: true })));
await brave.waitForFunction(() => window.BeeZillaWhiteboard && window.BeeZillaWhiteboard.current() && document.querySelector(".wb-canvas"), null, { timeout: 30000 });
await brave.waitForTimeout(700);
await brave.locator('.wb-tool[data-group="video"]').click();
await brave.waitForTimeout(300);
await brave.locator('.wb-fly-item[data-tool="makeVideo"]').click();
await brave.waitForTimeout(800);
const bChat = brave.locator(".wb-world > .wb-card.wb-k-ask.wb-ask-video").last();
await bChat.locator(".wb-ask-speak").click();
await brave.waitForTimeout(1800);
const listening = await bChat.locator(".wb-ask-speak").innerText();
await bChat.locator(".wb-ask-speak").click();       // Stop
await brave.waitForFunction(() => {
  const b = [...document.querySelectorAll(".wb-world > .wb-card.wb-k-ask.wb-ask-video .wb-ask-in")].pop();
  return b && /hummingbird/.test(b.value);
}, null, { timeout: 15000 }).catch(() => {});
const spoken = await bChat.locator(".wb-ask-in").inputValue();
check("H. Speak in Brave records (no dead browser speech service)", /Stop/.test(listening) && heardBlob > 1000, JSON.stringify({ listening, heardBlob }));
check("H. …and what was said lands in the video's chat box", spoken === "a hummingbird drinking from a flower", spoken);
before = clipLog().length;
await bChat.locator(".wb-ask-go").click();
await brave.waitForTimeout(1500);
check("H. …and Make video makes it from those words", postsSince(before).length === 1 && String(postsSince(before)[0].body.prompt).startsWith("a hummingbird drinking from a flower."), JSON.stringify(postsSince(before).map((p) => p.body.prompt)));
const liveMics = () => brave.evaluate(() => window.__streams.reduce((n, s) => n + s.getTracks().filter((t) => t.readyState === "live").length, 0));
check("H. no microphone is left on after Stop", (await liveMics()) === 0, String(await liveMics()));
// Stop pressed while the microphone is still being asked for: nothing records, nothing is left on.
await brave.evaluate(() => { window.__slowMic = true; });
const streamsBefore = await brave.evaluate(() => window.__streams.length);
await bChat.locator(".wb-ask-speak").click();
await brave.waitForTimeout(300);
await bChat.locator(".wb-ask-speak").click();       // Stop, before the microphone is allowed
await brave.waitForTimeout(2200);
const slow = await brave.evaluate((n) => ({ got: window.__streams.length - n, live: window.__streams.slice(n).reduce((k, s) => k + s.getTracks().filter((t) => t.readyState === "live").length, 0) }), streamsBefore);
const slowBtn = await bChat.locator(".wb-ask-speak").innerText();
check("H. Stop while the microphone is being asked for: one request, ended, nothing left on", slow.got <= 1 && slow.live === 0 && /Speak/.test(slowBtn), JSON.stringify({ slow, slowBtn }));
// A listening chat taken away: its microphone stops with it.
await brave.evaluate(() => { window.__slowMic = false; });
await bChat.locator(".wb-ask-speak").click();
await brave.waitForTimeout(1200);
const listeningNow = await liveMics();
await bChat.locator(".wb-rm").click();
await brave.waitForTimeout(800);
check("H. taking a listening chat away stops its microphone", listeningNow >= 1 && (await liveMics()) === 0, JSON.stringify({ listeningNow, after: await liveMics() }));
await brave.close();

// ── J. A reply that arrives while you type in a box on the board leaves your keys there ──
await page.locator("#chatInput").fill("Thank you");
await page.locator("#chatInput").press("Enter");
await page.waitForFunction(() => document.getElementById("chatInput").disabled, null, { timeout: 10000 });
const jBox = page.locator(".wb-world > .wb-card.wb-k-ask.wb-ask-video .wb-ask-in").first();
await jBox.focus();
await page.waitForFunction(() => !document.getElementById("chatInput").disabled, null, { timeout: 90000 });
await page.waitForTimeout(300);
await page.keyboard.type("still typing here");
const jTyped = await jBox.inputValue();
const jTalk = await page.locator("#chatInput").inputValue();
check("J. a Talk reply that lands while you type in a video's box leaves your keys there", jTyped.includes("still typing here") && jTalk === "", JSON.stringify({ box: jTyped, talk: jTalk }));

check("no page errors", errors.length === 0, errors.join(" | "));
console.log(failures ? `\n${failures} check(s) failed` : "\nall video-on-the-board checks passed");
await context.close();
process.exit(failures ? 1 : 0);
