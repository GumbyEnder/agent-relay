// A video book, end to end in a real browser, the way a person uses it.
//
// Owner, 2026-12-16 (docs/decisions/a-video-book-from-an-idea.md): "Show the storyboard on the
// actual whiteboard, step by step as you build it. Scene 1, scene 2, scene 3. ... Plug those
// character sheets into the scenes, drawing all the lines exactly as you should, kind of like a
// mind map ... Then begin to do the images. And build the whole thing."
//
// Against a production build with every model stood in (scripts/standin-video-book-provider.mjs):
//   1. Talk: "Make me a video book of Ezekiel's vision by the river" → a reply that offers the budget
//      as buttons and carries a "Watch" link, without stopping to interview;
//   2. the Idea Board: the storyboard arrives by itself while the page is open — the player card, the
//      pillars, the questions, both sheets as pictures, Scene 1 and Scene 2, lines from the sheets to
//      the scenes they are in, scene 1's pictures under it;
//   3. the player card plays (the clock moves) and the page player plays;
//   4. their budget (the "Add" button's API) → the book finishes on its own;
//   5. Save as MP4 in the browser: an MP4 with an H.264 picture and a sound track, as long as the book,
//      that the browser itself can open and play; Save the audiobook: an M4A or WAV.
//
// Run (see docs/beezilla/VIDEO-BOOK.md, "Testing"): a build, the stand-in, the server with
//   BZ_CHAT_BASE_URL=<stand-in>/v1 BZ_CHAT_KEY=standin BZ_MUSIC_VIA_GATEWAY=<stand-in>
//   BZ_DEFAULT_PLAN=pro AGENT_RELAY_DEV_MAIL=1, a windowless browser, then:
//   BZ_PROBE_CDP=<DevTools URL> BZ_MAIL_LOG=<server>/.data/outbound-mail.jsonl \
//   BZ_PROBE_SHOTS=<folder> node scripts/probe-video-book.mjs <origin>
import { createRequire } from "node:module";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MAIL_LOG = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
const KEEP = process.env.BZ_PROBE_KEEP || "";   // a folder to keep the made MP4 and audiobook in
const BOARD_ONLY = process.env.BZ_PROBE_BOARD_ONLY === "1";
const STANDIN = new URL(process.env.BZ_PROBE_STANDIN || "http://127.0.0.1:8250");
if (!["127.0.0.1", "localhost", "[::1]"].includes(STANDIN.hostname)) throw new Error("Use a local video-book stand-in.");
const config = await fetch(new URL("/probe-config", STANDIN)).then((r) => r.ok ? r.json() : null);
if (!config?.videoBookStandin || config.delayMs !== 5000) throw new Error("Start scripts/standin-video-book-provider.mjs --delay 5000, using BZ_PROBE_STANDIN if not on port 8250.");
console.log("Local stand-in delay: 5000 ms per provider response");


async function devSignIn() {
  const email = `probe-videobook-${Date.now().toString(36)}@test.local`;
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

const cookie = await devSignIn();
const eqAt = cookie.indexOf("=");
const browser = process.env.BZ_PROBE_CDP ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP) : await chromium.launch({ args: ["--no-sandbox"] });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
await context.addCookies([{ name: cookie.slice(0, eqAt), value: cookie.slice(eqAt + 1), domain: new URL(ORIGIN).hostname, path: "/", httpOnly: true, secure: ORIGIN.startsWith("https:"), sameSite: "Lax" }]);
const page = await context.newPage();
await page.route(/openpanel\.dev/, (r) => r.abort());

let failures = 0;
function check(name, cond, detail = "") {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + String(detail).slice(0, 500)}`);
  if (!cond) failures++;
}
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
const shot = async (p, name) => { if (SHOTS) await p.screenshot({ path: `${SHOTS}/${name}.png` }); };
const api = (p, path, method = "GET", body) => p.evaluate(async ([path, method, body]) => {
  const r = await fetch(path, { method, credentials: "same-origin", headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, json: await r.json().catch(() => null) };
}, [path, method, body]);

try {
  // ── 1. Talk ───────────────────────────────────────────────────────────────────────────────
  await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
  await page.waitForSelector("#chatInput");
  // Reproduce the original failure: it was open before Send, not remounted afterwards.
  if ((await page.getAttribute("#boardToggle", "aria-pressed")) !== "true") await page.click("#chatInput");
  await page.waitForSelector(".wb-canvas");
  const initialUrl = page.url();
  await page.fill("#chatInput", "Make me a video book of Ezekiel's vision by the river");
  const before = await page.evaluate(() => document.querySelectorAll(".bubble:not(.me)").length);
  await page.click("#chatSend");
  await page.waitForFunction((n) => {
    const bots = document.querySelectorAll(".bubble:not(.me)");
    return bots.length > n && /\w{3}/.test(bots[bots.length - 1].textContent || "");
  }, before, { timeout: 120000 });
  await page.locator(".bz-videobook a[href*='video-book?id=']").last().waitFor({ timeout: 120000 });
  const reply = await page.evaluate(() => {
    const bots = document.querySelectorAll(".bubble:not(.me)");
    const last = bots[bots.length - 1];
    // The book's card sits under the reply (beside its bubble, not inside it): the newest one.
    const all = document.querySelectorAll(".bz-videobook a[href*='video-book?id=']");
    const watch = all[all.length - 1];
    const buttons = [...document.querySelectorAll(".bz-choice button")].map((b) => b.textContent.trim());
    return { text: last.textContent || "", watch: watch ? watch.getAttribute("href") : "", buttons };
  });
  const bookId = (/id=(vb_[A-Za-z0-9]+)/.exec(reply.watch) || [])[1] || "";
  check("1. the reply carries a Watch link to the new video book", Boolean(bookId), JSON.stringify(reply));
  check("1. …and offers the budget as amounts to tap (it didn't stop to interview first)", reply.buttons.length >= 2 && reply.buttons.every((b) => /^\$\d/.test(b)), JSON.stringify(reply.buttons));
  await shot(page, "1-talk-reply");

  // ── 2. The Idea Board fills by itself ─────────────────────────────────────────────────────
  if (!bookId) throw new Error("No book id to watch");
  const p = "vb" + bookId.replace(/[^A-Za-z0-9]/g, "").slice(-8);
  const want = [`${p}-play`, `${p}-pillars`, `${p}-scene-1`];
  const boardRow = await api(page, `/api/buzzy/video-books/${bookId}`);
  const sessionId = boardRow.json?.book?.sessionId;
  if (!sessionId) throw new Error("New book has no session id");
  const serverPath = `/api/buzzy/whiteboards/${sessionId}`;
  const domPlan = () => page.evaluate((ids) => ids.every((id) => document.querySelector(`.wb-card[data-id="${id}"]`)), want);
  const domPictures = () => page.evaluate((prefix) => [...document.querySelectorAll(`.wb-card[data-id^="${prefix}-shot-"] img`)].some((img) => img.complete && img.naturalWidth > 0), p);
  const planInView = () => page.evaluate((ids) => ids.every((id) => {
    const r = document.querySelector(`.wb-card[data-id="${id}"]`)?.getBoundingClientRect();
    return r && r.width > 0 && r.height > 0 && r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
  }), want);
  const stamp = () => new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date()).toLowerCase().replace(/ ([ap])m$/, " $1.m.");
  let framedAt = null;
  let serverPlanAt = null, serverPictureAt = null, domPlanAt = null, domPictureAt = null, saved = null;
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline) {
    saved = await api(page, serverPath);
    const ids = (saved?.json?.board?.state?.cards || []).map((c) => c.id);
    const now = Date.now();
    if (!serverPlanAt && want.every((id) => ids.includes(id))) serverPlanAt = now;
    if (!serverPictureAt && ids.some((id) => id.startsWith(p + "-shot-"))) serverPictureAt = now;
    if (!domPlanAt && await domPlan()) domPlanAt = Date.now();
    if (!domPictureAt && await domPictures()) domPictureAt = Date.now();
    if (!framedAt && domPlanAt && await planInView()) {
      framedAt = stamp();
      await shot(page, "2-idea-board-storyboard");
    }
    if (serverPlanAt && domPlanAt && serverPictureAt && domPictureAt) break;
    if (serverPlanAt && !domPlanAt && now - serverPlanAt > 10000) break;
    if (serverPictureAt && !domPictureAt && now - serverPictureAt > 10000) break;
    await page.waitForTimeout(350);
  }
  const planLag = serverPlanAt && domPlanAt ? Math.max(0, domPlanAt - serverPlanAt) : null;
  const pictureLag = serverPictureAt && domPictureAt ? Math.max(0, domPictureAt - serverPictureAt) : null;
  check(`2. player card, pillars and Scene 1 reached the already-open board within 10 s (lag ${planLag} ms)`, planLag != null && planLag <= 10000, { serverPlanAt, domPlanAt });
  check(`2. scene pictures arrived later, without reload (lag ${pictureLag} ms)`, pictureLag != null && pictureLag <= 10000 && domPictureAt > domPlanAt && (await page.getAttribute("#boardToggle", "aria-pressed")) === "true" && page.url() === initialUrl, { serverPictureAt, domPictureAt });
  if (!domPlanAt) throw new Error("The open board never rendered its server-side storyboard");
  const links = (saved?.json?.board?.state?.links || []).map((l) => `${l.from}>${l.to}`);
  check("2. lines run from each sheet to the scenes it is in", links.includes(`${p}-cast-ezekiel>${p}-scene-1`) && links.includes(`${p}-cast-the-wheels>${p}-scene-2`), JSON.stringify(links));
  const cardsOnPage = await page.evaluate(() => [...document.querySelectorAll(".wb-card")].map((n) => (n.getAttribute("aria-label") || "")).filter(Boolean));
  check("2. the board shows the player card, the sheets and the scenes", cardsOnPage.some((l) => /^Video book:/.test(l)) && cardsOnPage.some((l) => /Character sheet · Ezekiel/.test(l)) && cardsOnPage.some((l) => /Scene 1 · /.test(l)), JSON.stringify(cardsOnPage.slice(0, 30)));
  // Don't fit/pan for the app: the new book should have framed itself on arrival.
  check("2. first storyboard was framed without a manual fit", framedAt != null);
  if (framedAt) console.log("Storyboard screenshot time: " + framedAt);
  if (domPictureAt) {
    console.log("Scene picture update screenshot time: " + stamp());
    await shot(page, "2b-idea-board-scene-pictures");
  }
  if (!BOARD_ONLY) {

  // ── 3. The player card plays ──────────────────────────────────────────────────────────────
  // Wait for the first scene (the book holds there for their budget), then press Play.
  for (let i = 0; i < 90; i++) {
    const b = (await api(page, `/api/buzzy/video-books/${bookId}`)).json?.book;
    if (b && b.scenesDone >= 1) break;
    await page.waitForTimeout(1000);
  }
  await page.waitForTimeout(4500);   // the card takes in the first scene on its next look
  const cardPlay = page.locator(".wb-k-videobook .bz-videobook button", { hasText: "Play" }).first();
  if (await cardPlay.count()) {
    const drift = await page.evaluate(async () => {
      const b = [...document.querySelectorAll(".wb-k-videobook .bz-videobook button")].find((x) => x.textContent === "Play");
      const rects = [];
      for (let i = 0; i < 12; i++) { const r = b.getBoundingClientRect(); rects.push([Math.round(r.x), Math.round(r.y), Math.round(r.width)]); await new Promise((res) => requestAnimationFrame(res)); }
      return { rects, connected: b.isConnected, card: (b.closest(".wb-card") || {}).className };
    });
    const moved = new Set(drift.rects.map((r) => r.join(","))).size > 1;
    check("3. the Play button holds still on the board (a person can press it)", !moved, JSON.stringify(drift));
    await cardPlay.click({ timeout: 15000, force: moved });
    await page.waitForTimeout(3500);
    const clock = await page.evaluate(() => (document.querySelector(".wb-k-videobook .bz-videobook span") || {}).textContent || "");
    check("3. the board's player card plays (its clock moved)", /^0:0[1-9]|^0:[1-9]/.test(clock), clock);
    await shot(page, "3-player-card-playing");
  } else check("3. the board's player card has a Play button", false, "no Play button");

  // ── 4. Their budget → the book finishes ───────────────────────────────────────────────────
  const added = await api(page, `/api/buzzy/video-books/${bookId}`, "POST", { action: "add", dollars: 10 });
  check("4. 'Add $10' raises the budget (their choice) and the book goes on", added.status === 200 && added.json?.book?.ceiling >= 10, JSON.stringify(added.json));
  let summary = null;
  for (let i = 0; i < 120; i++) {
    summary = (await api(page, `/api/buzzy/video-books/${bookId}`)).json?.book;
    if (summary && (summary.status === "done" || summary.status === "failed")) break;
    await page.waitForTimeout(1000);
  }
  check(`4. the whole book was made (${summary?.status}, ${summary?.scenesDone}/${summary?.scenes} scenes, spent $${summary?.spent})`, summary?.status === "done" && summary?.scenesDone === summary?.scenes, JSON.stringify(summary));

  // ── 5. The page: play, save as MP4, save the audiobook ────────────────────────────────────
  const vp = await context.newPage();
  await vp.route(/openpanel\.dev/, (r) => r.abort());
  vp.on("pageerror", (e) => errors.push("video-book page: " + e.message));
  await vp.goto(`${ORIGIN}/buzzy/video-book?id=${bookId}`, { waitUntil: "domcontentloaded" });
  await vp.waitForSelector("#player canvas", { timeout: 30000 });
  await vp.waitForTimeout(1500);
  const title = await vp.textContent("#title");
  check("5. the page names the book", /Vision by the River/.test(title || ""), title);
  await vp.locator("#player button", { hasText: "Play" }).first().click();
  await vp.waitForTimeout(3000);
  const pageClock = await vp.evaluate(() => [...document.querySelectorAll("#player span")].map((s) => s.textContent).join(" "));
  check("5. the page's player plays", /0:0[1-9]|0:[1-9]\d/.test(pageClock), pageClock);
  await shot(vp, "5-video-book-page");
  await vp.locator("#player button", { hasText: "Pause" }).first().click().catch(() => {});

  const made = await vp.evaluate(async () => {
    // The sound is mixed in pieces; 10-second pieces here prove the joins (a real export uses a minute).
    window.BZ_VB_MIX_SECONDS = 10;
    const t = await window.BeeZillaVideoBook.load(new URLSearchParams(location.search).get("id") ? "/api/buzzy/video-books/" + new URLSearchParams(location.search).get("id") + "/timeline" : "");
    const started = performance.now();
    const r = await window.BeeZillaVideoBook.exportMp4(t, {});
    const ms = performance.now() - started;
    const buf = new Uint8Array(await r.blob.arrayBuffer());
    const text = new TextDecoder("latin1").decode(buf);
    // The browser itself opens and plays it back.
    const url = URL.createObjectURL(r.blob);
    const v = document.createElement("video");
    v.muted = true; v.src = url;
    await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error("the browser can't open the MP4")); setTimeout(() => rej(new Error("timeout opening the MP4")), 15000); });
    let b64 = "";
    for (let i = 0; i < buf.length; i += 0x8000) b64 += String.fromCharCode.apply(null, buf.subarray(i, i + 0x8000));
    return {
      bytes: buf.length, ms: Math.round(ms), width: r.width, height: r.height, codec: r.codec, audioCodec: r.audioCodec,
      ftyp: text.slice(4, 8), avc1: text.includes("avc1"), sound: text.includes("mp4a") || text.includes("Opus"),
      duration: v.duration, videoWidth: v.videoWidth, videoHeight: v.videoHeight, bookSeconds: t.duration, b64: btoa(b64),
    };
  });
  check(`5. Save as MP4: an MP4 (${(made.bytes / 1024).toFixed(0)} KB in ${(made.ms / 1000).toFixed(1)} s, ${made.width}×${made.height}, ${made.codec}, sound ${made.audioCodec})`, made.ftyp === "ftyp" && made.avc1 && made.sound && made.width === 1920 && made.height === 1080, JSON.stringify({ ...made, b64: undefined }));
  check(`5. …the browser opens it, 1920×1080, as long as the book (${made.duration?.toFixed?.(1)} s of ${made.bookSeconds} s)`, made.videoWidth === 1920 && made.videoHeight === 1080 && Math.abs(made.duration - made.bookSeconds) < 1, JSON.stringify({ duration: made.duration, book: made.bookSeconds, w: made.videoWidth }));
  if (KEEP) writeFileSync(`${KEEP}/video-book-probe.mp4`, Buffer.from(made.b64, "base64"));
  const audio = await vp.evaluate(async () => {
    window.BZ_VB_MIX_SECONDS = 10;
    const t = await window.BeeZillaVideoBook.load("/api/buzzy/video-books/" + new URLSearchParams(location.search).get("id") + "/timeline");
    const r = await window.BeeZillaVideoBook.exportAudio(t, {});
    const ctx = new AudioContext();
    const decoded = await ctx.decodeAudioData(await r.blob.arrayBuffer());
    return { type: r.type, name: r.name, bytes: r.blob.size, seconds: decoded.duration, book: t.duration };
  });
  check(`5. Save the audiobook: ${audio.name} (${audio.type}, ${(audio.bytes / 1024).toFixed(0)} KB, ${audio.seconds?.toFixed?.(1)} s of ${audio.book} s, mixed in 10-second pieces)`, /audio\/(mp4|wav)/.test(audio.type) && audio.bytes > 10000 && /\.(m4a|wav)$/.test(audio.name) && Math.abs(audio.seconds - audio.book) < 0.5, JSON.stringify(audio));
  const vtt = await vp.evaluate(async () => (await fetch(document.getElementById("saveVtt").href, { credentials: "same-origin" })).text());
  check("5. Save captions: WebVTT", vtt.startsWith("WEBVTT") && /-->/.test(vtt), vtt.slice(0, 80));
  await shot(vp, "5b-video-book-page-saved");
  }
} catch (e) {
  check("the probe ran to the end", false, e && e.stack ? e.stack : String(e));
}
check("no script errors on the pages", errors.length === 0, errors.join(" | "));
console.log(failures ? `\n${failures} failed` : "\nall video-book browser checks passed");
await context.close().catch(() => {});
process.exit(failures ? 1 : 0);
