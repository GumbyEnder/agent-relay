// The Feedback panel in a real browser (2026-12-07 fixes):
//   - no empty picture row (a broken-image icon beside Remove) before a picture is attached;
//     an attached picture shows drawn, Remove takes it away;
//   - Speak: a level bar moves while it listens, it stops by itself when you do, the words land
//     in the box, the microphone goes off afterwards;
//   - Send, then Send another: the second report carries its own words and not the old picture;
//   - closing with X while listening turns the microphone off and sends nothing; closing it
//     while the browser is still asking for the microphone, then reopening, starts nothing;
//   - a transcriber that never answers frees Speak again after 30 s with a plain sentence;
//   - silent mode: a microphone that delivers nothing is called out, and the silent clip is
//     never sent (the speech model invents a sentence for one).
// The transcriber and Send are answered inside the page (nothing reaches the server's
// /api/buzzy/feedback*), so it is safe against any origin, the live site included.
//
// usage: node scripts/probe-feedback-panel.mjs <origin> [speech|silent]
//   BZ_PROBE_CDP=<DevTools URL> of a Chromium started with a fake microphone that plays a WAV:
//     --use-fake-ui-for-media-stream --use-fake-device-for-media-stream
//     --use-file-for-fake-audio-capture=<speech, then a few seconds of quiet | pure silence>.wav
//     --disable-features=AudioServiceSandbox   (macOS: without it the file is never read and the
//                                               fake microphone delivers pure silence)
//   BZ_PROBE_SHOTS=<dir for screenshots> (optional)
import { createRequire } from "node:module";
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const ORIGIN = (process.argv[2] || "http://127.0.0.1:8080").replace(/\/+$/, "");
const MODE = process.argv[3] || "speech";
const SHOTS = process.env.BZ_PROBE_SHOTS || "";
let failures = 0;
function check(name, cond, detail) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond || detail === undefined ? "" : "  — " + JSON.stringify(detail)}`);
  if (!cond) failures++;
}
// A 320x200 PNG to attach.
function png(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const rows = Buffer.concat(Array.from({ length: h }, () => Buffer.concat([Buffer.from([0]), Buffer.alloc(w * 3, 0xc8)])));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
const picture = join(mkdtempSync(join(tmpdir(), "bz-fb-")), "screenshot.png");
writeFileSync(picture, png(320, 200));

const browser = process.env.BZ_PROBE_CDP ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP) : await chromium.launch({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"] });
const context = browser.contexts()[0] || (await browser.newContext());
await context.grantPermissions(["microphone"], { origin: ORIGIN }).catch(() => {});
const page = await context.newPage();
await page.setViewportSize({ width: 1280, height: 900 });
// Every microphone stream the page opens, so the probe can see whether it was turned off.
// __askMs holds the answer back, like a permission prompt the person has not answered yet.
await page.addInitScript(() => {
  window.__streams = [];
  window.__askMs = 0;
  const md = navigator.mediaDevices;
  const orig = md.getUserMedia.bind(md);
  md.getUserMedia = (c) => new Promise((r) => setTimeout(r, window.__askMs)).then(() => orig(c)).then((s) => { window.__streams.push(s); return s; });
});
await page.route(/openpanel\.dev/, (r) => r.abort());
let asr = 0;
let hang = false;
const sent = [];
await page.route(/\/api\/buzzy\/feedback\/transcribe/, async (r) => {
  asr++;
  if (hang) return; // never answered
  const wav = r.request().postDataBuffer();
  await new Promise((x) => setTimeout(x, 300));
  r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, text: "PROBE WORDS " + asr, rate: wav ? wav.readUInt32LE(24) : 0 }) });
});
await page.route(/\/api\/buzzy\/feedback$/, async (r) => {
  if (r.request().method() !== "POST") return r.continue();
  sent.push(JSON.parse(r.request().postData() || "{}"));
  r.fulfill({ status: 201, contentType: "application/json", body: JSON.stringify({ ok: true, ref: "BZ-FB-PROBE" + sent.length }) });
});
const errors = [];
page.on("pageerror", (e) => errors.push(e.message));
await page.goto(ORIGIN + "/buzzy/login", { waitUntil: "domcontentloaded" });
await page.locator("button.bz-ask", { hasText: "Feedback" }).first().click();
await page.waitForSelector("#bzFeedback.open #bzFbText");
const row = () => page.evaluate(() => {
  const r = document.querySelector("#bzFbShotRow"), img = document.querySelector("#bzFbShotImg");
  return { shown: !!(r.offsetWidth || r.offsetHeight), src: !!img.getAttribute("src"), drawn: img.naturalWidth };
});
const hint = () => page.$eval("#bzFbHint", (n) => n.textContent);
const liveMics = () => page.evaluate(() => window.__streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === "live").length);
const shot = async (name) => { if (SHOTS) await page.locator("#bzFeedback").screenshot({ path: `${SHOTS}/feedback-${name}.png` }); };

if (MODE === "silent") {
  await page.click("#bzFbMic");
  await page.waitForFunction(() => /can.t hear you yet/.test(document.querySelector("#bzFbHint").textContent), null, { timeout: 9000 }).catch(() => {});
  check("a silent microphone is called out while it listens", /can.t hear you yet/.test(await hint()), await hint());
  await shot("silent");
  await page.click("#bzFbMic");
  await page.waitForTimeout(500);
  check("the silent clip is never sent", asr === 0, asr);
  check("it says it heard nothing", /couldn.t hear anything/.test(await hint()), await hint());
  check("the microphone is off afterwards", (await liveMics()) === 0);
} else {
  let r = await row();
  check("no picture row before a picture is attached", !r.shown, r);
  await shot("open");
  await page.setInputFiles("#bzFbShot", picture);
  await page.waitForFunction(() => !document.querySelector("#bzFbShotRow").hidden, null, { timeout: 5000 }).catch(() => {});
  r = await row();
  check("the attached picture shows, drawn", r.shown && r.drawn === 320, r);
  await shot("attached");
  await page.click("#bzFbShotDrop");
  r = await row();
  check("Remove hides the row and drops the picture", !r.shown && !r.src, r);
  await page.setInputFiles("#bzFbShot", picture);
  await page.waitForFunction(() => !document.querySelector("#bzFbShotRow").hidden, null, { timeout: 5000 }).catch(() => {});

  // Speak, and never press Stop.
  const t0 = Date.now();
  await page.click("#bzFbMic");
  let level = 0, listened = false;
  for (let i = 0; i < 160; i++) {
    const st = await page.evaluate(() => ({ w: parseFloat(document.querySelector("#bzFbLevel i").style.width) || 0, on: document.querySelector("#bzFbMic").getAttribute("aria-pressed") === "true" }));
    level = Math.max(level, st.w);
    if (st.on) listened = true;
    if (i === 20) await shot("listening");
    if (listened && !st.on) break;
    await page.waitForTimeout(100);
  }
  check("the level bar moves while it listens", level > 20, level);
  check("it stops by itself once the voice ends", listened && Date.now() - t0 < 15000, Date.now() - t0);
  await page.waitForFunction(() => /Got it/.test(document.querySelector("#bzFbHint").textContent), null, { timeout: 8000 }).catch(() => {});
  check("the words land in the box", (await page.$eval("#bzFbText", (n) => n.value)) === "PROBE WORDS 1");
  check("the microphone is off afterwards", (await liveMics()) === 0);
  await shot("spoken");

  await page.click("#bzFbSend");
  await page.waitForSelector("#bzFbAgain", { timeout: 5000 });
  check("the report carries its words and the picture", sent[0]?.body === "PROBE WORDS 1" && /^data:image\/png/.test(sent[0]?.screenshot || ""));
  await page.click("#bzFbAgain");
  check("Send another starts with no picture row", !(await row()).shown);
  await page.click("#bzFbMic");
  await page.waitForFunction(() => /Got it/.test(document.querySelector("#bzFbHint").textContent), null, { timeout: 20000 }).catch(() => {});
  check("after Send another, Speak fills the new box", (await page.$eval("#bzFbText", (n) => n.value)) === "PROBE WORDS 2");
  await page.click("#bzFbSend");
  await page.waitForSelector("#bzFbAgain", { timeout: 5000 }).catch(() => {});
  check("the second report sends its own words, without the old picture", sent[1]?.body === "PROBE WORDS 2" && !sent[1]?.screenshot, sent[1] && { body: sent[1].body, picture: !!sent[1].screenshot });

  await page.click("#bzFbAgain");
  await page.click("#bzFbMic");
  await page.waitForFunction(() => document.querySelector("#bzFbMic").getAttribute("aria-pressed") === "true", null, { timeout: 5000 }).catch(() => {});
  await page.waitForTimeout(800);
  const before = asr;
  await page.click("#bzFeedback .bz-panel-close:not(.bz-panel-min)");
  await page.waitForTimeout(1500);
  check("closing with X turns the microphone off", (await liveMics()) === 0);
  check("closing with X sends nothing", asr === before, { before, after: asr });

  // Closed while the browser is still asking, then reopened: the late answer starts nothing.
  await page.locator("button.bz-ask", { hasText: "Feedback" }).first().click();
  await page.evaluate(() => { window.__askMs = 2500; });
  await page.click("#bzFbMic");
  await page.waitForTimeout(300);
  await page.click("#bzFeedback .bz-panel-close:not(.bz-panel-min)");
  await page.locator("button.bz-ask", { hasText: "Feedback" }).first().click();
  await page.waitForTimeout(3500);
  const late = await page.evaluate(() => ({ pressed: document.querySelector("#bzFbMic").getAttribute("aria-pressed"), disabled: document.querySelector("#bzFbMic").disabled, hint: document.querySelector("#bzFbHint").textContent }));
  check("a microphone granted after the panel was closed never starts", (await liveMics()) === 0 && late.pressed === "false" && !late.disabled, { ...late, live: await liveMics() });
  await page.evaluate(() => { window.__askMs = 0; });

  // A transcriber that never answers: Speak comes back with a plain sentence, not a stuck box.
  hang = true;
  await page.click("#bzFbMic");
  await page.waitForFunction(() => /took too long/.test(document.querySelector("#bzFbHint").textContent), null, { timeout: 45000 }).catch(() => {});
  const stuck = await page.evaluate(() => ({ hint: document.querySelector("#bzFbHint").textContent, disabled: document.querySelector("#bzFbMic").disabled }));
  check("a transcriber that never answers frees Speak again", /took too long/.test(stuck.hint) && !stuck.disabled, stuck);
  hang = false;
}
check("no page errors", errors.length === 0, errors.slice(0, 3));
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
