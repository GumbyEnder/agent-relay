// A video you ask for is a video OF the thing, and it plays where you look for it.
// Owner, 2026-12-08: "I said make a video of a squirrel running up a tree, and it just made an
// infographic explaining squirrels running up trees … we don't even have under inspiration a
// way to view videos. We should have that for sure. Should be able to double click or just
// click on play to play a video. You can expand it and play it. We should be able to filter
// for it as well."
//
// On the real Talk page, signed in, against a built server whose real-video maker is the
// stand-in (scripts/standin-clip-provider.mjs, OpenRouter's wire format):
//   1. "make a video of a squirrel running up a tree" starts a REAL video: the video maker is
//      asked for footage of "a squirrel running up a tree", with no text and no voice-over,
//      and the explainer kit is never asked.
//   2. The finished video plays under the reply (and the stored file answers byte ranges).
//   3. Inspiration shows it as a video: a cover, a play button that plays it in the card, a
//      Videos filter, and a double-click that opens it big, playing; Esc closes it.
//   4. "make me an infographic about the water cycle" still goes to the explainer (not a clip).
//   5. "turn this picture into a video" with a picture attached starts from that picture.
// usage: node scripts/probe-real-video.mjs <origin>
//   BZ_PROBE_CDP=<DevTools URL>  BZ_MAIL_LOG=<server>/.data/outbound-mail.jsonl
//   STANDIN_CLIP_FILE=<where the stand-in's video is (made here if missing)>
//   STANDIN_CLIP_LOG=<the stand-in's request log>  BZ_PROBE_SHOTS=<folder for screenshots>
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
  const email = `probe-realvideo-${Date.now().toString(36)}@test.local`;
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
const browser = process.env.BZ_PROBE_CDP ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP) : await chromium.launch({ args: ["--no-sandbox"] });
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
const shot = async (name) => { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };
const clipLog = () => (CLIP_LOG && existsSync(CLIP_LOG) ? readFileSync(CLIP_LOG, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : []);

await page.goto(`${ORIGIN}/buzzy/talk`, { waitUntil: "domcontentloaded" });
await page.waitForSelector("#chatInput");

// The stand-in's "made" video: a squirrel-ish shape running up a tree, recorded in the browser.
if (CLIP_FILE && !existsSync(CLIP_FILE)) {
  const b64 = await page.evaluate(async () => {
    const c = document.createElement("canvas");
    c.width = 640; c.height = 360;
    const g = c.getContext("2d");
    const stream = c.captureStream(24);
    const rec = new MediaRecorder(stream, { mimeType: "video/webm" });
    const parts = [];
    rec.ondataavailable = (e) => { if (e.data.size) parts.push(e.data); };
    const t0 = performance.now();
    let raf = 0;
    const draw = () => {
      const t = (performance.now() - t0) / 3000;
      g.fillStyle = "#7ec8f0"; g.fillRect(0, 0, 640, 360);
      g.fillStyle = "#3f8f3a"; g.fillRect(0, 300, 640, 60);
      g.fillStyle = "#6b4423"; g.fillRect(290, 20, 60, 300);
      g.fillStyle = "#b5651d";
      const y = 290 - (t % 1) * 260;
      g.beginPath(); g.ellipse(330, y, 16, 24, 0, 0, Math.PI * 2); g.fill();
      g.beginPath(); g.ellipse(352, y + 14, 10, 22, 0.6, 0, Math.PI * 2); g.fill();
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
check("0. the stand-in has a video to hand back", !CLIP_FILE || existsSync(CLIP_FILE), CLIP_FILE);

async function send(text) {
  await page.fill("#chatInput", text);
  const before = await page.evaluate(() => document.querySelectorAll(".bubble:not(.me)").length);
  await page.click("#chatSend");
  await page.waitForFunction((n) => {
    const bots = document.querySelectorAll(".bubble:not(.me)");
    return bots.length > n && /\w{3}/.test(bots[bots.length - 1].textContent || "");
  }, before, { timeout: 90000 });
}

// 1. The owner's own sentence.
const logBefore = clipLog().length;
await send("make a video of a squirrel running up a tree");
await page.waitForTimeout(1500);
const posts = clipLog().slice(logBefore).filter((r) => r.method === "POST" && r.path === "/api/v1/videos");
const prompt = String(posts[0]?.body?.prompt || "");
check("1. the real-video maker was asked (once)", posts.length === 1, JSON.stringify(posts));
check("1. …for footage of a squirrel running up a tree", prompt.startsWith("a squirrel running up a tree."), prompt);
check("1. …with no text, captions or voice-over", /No on-screen text, captions, titles, logos or voice-over/.test(prompt), prompt);
check("1. …with the key in a header", posts[0]?.keyed === true, JSON.stringify(posts[0]));
check("1. …and no picture (none was given)", !posts[0]?.body?.frame_images, JSON.stringify(posts[0]?.body));
await shot("1-asked");

// 2. It arrives under the reply and plays.
const src = await page.waitForFunction(() => {
  const v = [...document.querySelectorAll("video.media-video")].pop();
  return v && /\/api\/buzzy\/assets\/\d+/.test(v.getAttribute("src") || "") ? v.getAttribute("src") : null;
}, null, { timeout: 120000 }).then((h) => h.jsonValue()).catch(() => "");
check("2. the finished video is under the reply", Boolean(src), src);
const played = await page.evaluate(async () => {
  const v = [...document.querySelectorAll("video.media-video")].pop();
  if (!v) return { ok: false };
  v.muted = true;
  try { await v.play(); } catch (e) { return { ok: false, err: String(e) }; }
  await new Promise((r) => setTimeout(r, 1200));
  return { ok: !v.paused && v.currentTime > 0.3, t: v.currentTime, w: v.videoWidth, h: v.videoHeight };
});
check("2. it plays (time moves, it has a picture)", played.ok && played.w > 0, JSON.stringify(played));
const ranged = await page.evaluate(async (u) => {
  const r = await fetch(u, { headers: { Range: "bytes=0-1" }, credentials: "same-origin" });
  const b = await r.arrayBuffer();
  return { status: r.status, range: r.headers.get("content-range"), accept: r.headers.get("accept-ranges"), len: b.byteLength };
}, src);
check("2. the stored video answers byte ranges (Safari needs them)", ranged.status === 206 && /^bytes 0-1\/\d+$/.test(ranged.range || "") && ranged.len === 2 && ranged.accept === "bytes", JSON.stringify(ranged));
const reply = await page.evaluate(() => [...document.querySelectorAll(".bubble:not(.me)")].pop()?.textContent || "");
check("2. nothing about an infographic or explainer", !/infographic|explainer|chalkboard/i.test(reply), reply.slice(0, 200));
await shot("2-in-talk");

// 3. Inspiration: a video card that plays, a Videos filter, a double-click that opens it big.
await page.evaluate(() => window.bzBrowseSelect && window.bzBrowseSelect("inspiration"));
await page.waitForSelector(".insp-card--video", { timeout: 20000 }).catch(() => null);
const wall = await page.evaluate(() => ({
  videos: document.querySelectorAll(".insp-card--video").length,
  files: [...document.querySelectorAll(".insp-card--file")].map((c) => c.getAttribute("aria-label")),
  chip: [...document.querySelectorAll(".bz-insp-kinds [data-kind]")].map((b) => b.textContent.trim()),
  play: !!document.querySelector(".insp-card--video .insp-play"),
}));
check("3. Inspiration shows the video as a video (not a file)", wall.videos === 1 && !wall.files.some((f) => /\.(mp4|webm)/i.test(f || "")), JSON.stringify(wall));
check("3. it has a play button", wall.play, JSON.stringify(wall));
check("3. there is a Videos filter", wall.chip.includes("Videos"), JSON.stringify(wall.chip));
const card = page.locator(".insp-card--video").first();
await card.scrollIntoViewIfNeeded();
await card.hover();
await shot("3-inspiration-card");
await card.locator(".insp-play").click();
await page.waitForTimeout(1500);
const inCard = await page.evaluate(() => {
  const c = document.querySelector(".insp-card--video");
  const v = c && c.querySelector("video");
  return { playing: !!c && c.classList.contains("insp-playing"), controls: !!v && !!v.closest(".bz-player")?.querySelector(".bz-player-controls"), t: v ? v.currentTime : 0, paused: v ? v.paused : true };
});
check("3. Play plays it right there, with its controls", inCard.playing && inCard.controls && (inCard.t > 0 || !inCard.paused), JSON.stringify(inCard));
await shot("3-playing-in-card");
await page.evaluate(() => { const v = document.querySelector(".insp-card--video video"); if (v) v.pause(); });
// The Videos filter: only videos are left.
await page.click('.bz-insp-kinds [data-kind="video"]');
await page.waitForTimeout(600);
const filtered = await page.evaluate(() => [...document.querySelectorAll(".insp-card")].map((c) => c.getAttribute("data-kind")));
check("3. the Videos filter leaves only videos", filtered.length >= 1 && filtered.every((k) => k === "video"), JSON.stringify(filtered));
await shot("3-videos-filter");
// A double-click opens it big, playing (the card's cover, not its play button).
const box = await page.locator(".insp-card--video").first().boundingBox();
// Low on the cover, clear of the corner buttons (top) and the length (bottom right).
await page.mouse.dblclick(box.x + 24, box.y + box.height - 24);
await page.waitForSelector(".insp-overlay video.insp-viewer-video", { timeout: 8000 }).catch(() => null);
await page.waitForTimeout(1500);
const big = await page.evaluate(() => {
  const v = document.querySelector(".insp-overlay video.insp-viewer-video");
  return v ? { w: v.getBoundingClientRect().width, t: v.currentTime, paused: v.paused, controls: !!v.closest(".bz-player")?.querySelector(".bz-player-controls") } : null;
});
check("3. double-click opens it big and it plays", Boolean(big && big.w > 400 && big.controls && (big.t > 0 || !big.paused)), JSON.stringify(big));
await shot("3-open-big");
await page.keyboard.press("Escape");
await page.waitForTimeout(400);
check("3. Esc closes it", !(await page.$(".insp-overlay")), "the viewer is still open");
await page.click('.bz-insp-kinds [data-kind="all"]');

// 4. An explainer asked for by name is still the explainer (the kit is off here, so it says so).
const before4 = clipLog().length;
await send("make me an infographic about the water cycle");
await page.waitForTimeout(1500);
check("4. an infographic is NOT sent to the real-video maker", clipLog().slice(before4).filter((r) => r.method === "POST").length === 0, JSON.stringify(clipLog().slice(before4)));

// 5. A picture attached + "turn this picture into a video": that picture is the first frame.
const pic = await page.evaluate(async () => {
  const c = document.createElement("canvas");
  c.width = 320; c.height = 200;
  const g = c.getContext("2d");
  g.fillStyle = "#f4d35e"; g.fillRect(0, 0, 320, 200);
  g.fillStyle = "#0d3b66"; g.beginPath(); g.arc(160, 100, 60, 0, Math.PI * 2); g.fill();
  const blob = await new Promise((r) => c.toBlob(r, "image/png"));
  const r = await fetch("/api/buzzy/assets", {
    method: "POST", body: blob, credentials: "same-origin",
    headers: { "x-bz-path": "moon.png", "content-type": "image/png" },
  });
  return r.json();
});
const picId = Number(pic?.id || pic?.asset?.id || pic?.file?.id || 0);
check("5. a picture to start from is in the Library", picId > 0, JSON.stringify(pic).slice(0, 200));
const before5 = clipLog().length;
const started = await page.evaluate(async (id) => {
  const r = await fetch("/api/buzzy/video", {
    method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "the moon slowly rising", pictureId: id }),
  });
  return { status: r.status, j: await r.json() };
}, picId);
check("5. a video can be started from a picture", started.status === 200 && /^clip-/.test(started.j?.jobId || ""), JSON.stringify(started));
const posted5 = clipLog().slice(before5).find((r) => r.method === "POST");
check("5. …and the picture is its first frame", posted5?.body?.frame_images?.[0]?.frame_type === "first_frame" && /^data:image\/png;base64,/.test(posted5?.body?.frame_images?.[0]?.image_url?.url || ""), JSON.stringify(posted5?.body));
check("5. …with the words as what happens", /^Bring this picture to life: the moon slowly rising\./.test(String(posted5?.body?.prompt || "")), String(posted5?.body?.prompt));
const someoneElses = await page.evaluate(async () => {
  const r = await fetch("/api/buzzy/video", {
    method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: "x", pictureId: 999999 }),
  });
  return r.status;
});
check("5. a picture that isn't theirs can't start one", someoneElses === 400, String(someoneElses));
const poll = await page.evaluate(async (id) => {
  for (let i = 0; i < 6; i++) {
    const r = await fetch("/api/buzzy/video/" + encodeURIComponent(id), { credentials: "same-origin" });
    const j = await r.json();
    if (j.state === "done" || j.state === "failed") return j;
    await new Promise((res) => setTimeout(res, 700));
  }
  return null;
}, started.j?.jobId);
check("5. it finishes and is kept in the Library", poll?.state === "done" && /\/api\/buzzy\/assets\/\d+/.test(poll?.video?.url || ""), JSON.stringify(poll));
const again = await page.evaluate(async (id) => (await fetch("/api/buzzy/video/" + encodeURIComponent(id), { credentials: "same-origin" })).json(), started.j?.jobId);
check("5. asked again later: the same kept file, not a new download", again?.video?.url === poll?.video?.url, JSON.stringify(again));

check("no page errors", errors.length === 0, errors.join(" | "));
console.log(failures ? `\n${failures} check(s) failed` : "\nall real-video checks passed");
await context.close();
process.exit(failures ? 1 : 0);
