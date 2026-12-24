// The browser's own speech service in Lockdown, in a real browser: on Talk and on the Idea Board it is
// never started while the account is in Lockdown or has not answered yet, it is used as before in
// Advocate, and turning Lockdown on while it listens ends it and goes on with BeeZilla's recorder.
// With an own AI key that can't do voice, Talk, Live and Speak say so instead of opening a microphone.
//
// Serves the real Talk page and its scripts from this checkout with a stubbed account (the way
// probe-bounding-box.mjs does), so no build, server or sign-in is needed. The speech service and the
// microphone are stand-ins that note what is asked of them; nothing is heard and nothing leaves.
//   node scripts/probe-lockdown-pages.mjs
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const file = (name) => readFileSync(new URL("../public/buzzy/" + name, import.meta.url));
const origin = "http://127.0.0.1";
const TYPES = { css: "text/css", js: "text/javascript", mjs: "text/javascript", svg: "image/svg+xml", png: "image/png", webp: "image/webp", jpg: "image/jpeg", woff2: "font/woff2" };
// nav.js goes before the last </body>, as pages.nitro.ts puts it (talk.html has one in a string too).
const talk = file("talk.html").toString("utf8");
const at = talk.lastIndexOf("</body>");
const servedTalk = talk.slice(0, at) + '<script src="/buzzy/nav.js" defer></script>\n' + talk.slice(at);

let failures = 0;
function check(name, cond, detail) {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  (" + (typeof detail === "string" ? detail : JSON.stringify(detail)) + ")"}`);
  if (!cond) failures++;
}

const INIT = () => {
  window.__sr = [];
  window.__mics = 0;
  class Spy {
    constructor() { this.did = []; window.__sr.push(this); }
    start() { this.did.push("start"); }
    stop() { this.did.push("stop"); }
    abort() { this.did.push("abort"); }
  }
  for (const name of ["SpeechRecognition", "webkitSpeechRecognition"]) Object.defineProperty(window, name, { value: Spy, configurable: true, writable: true });
  navigator.mediaDevices.getUserMedia = () => {
    window.__mics++;
    return Promise.resolve(new AudioContext().createMediaStreamDestination().stream);
  };
};

/** `mode`: what the account answers, or null for an account that can't be reached. `noVoice`: its
 *  sentence for an own AI key that can't do voice in Lockdown. */
async function open(browser, width, height, mode, noVoice = null) {
  const page = await browser.newPage({ viewport: { width, height }, reducedMotion: "reduce", serviceWorkers: "block" });
  page.setDefaultTimeout(15000);
  page.bzErrors = [];
  page.on("pageerror", (e) => page.bzErrors.push(String((e && e.message) || e)));
  await page.addInitScript(INIT);
  const json = (route, status, body) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
  await page.route("**/*", (route) => {
    const url = route.request().url();
    if (!url.startsWith(origin + "/")) return route.abort();
    const path = url.slice(origin.length).split("?")[0];
    if (path === "/api/auth/get-session") return json(route, 200, { user: { id: "ld-user", email: "ld@buzzy.test", name: "LD" } });
    if (path === "/api/buzzy/privacy") {
      if (route.request().method() === "PUT") return json(route, 200, { ok: true });
      return mode ? json(route, 200, { ok: true, mode, saved: true, sharing: mode === "open", lockdownVoice: noVoice }) : json(route, 500, { ok: false });
    }
    if (path === "/api/buzzy/transcribe") return json(route, 200, { ok: true, text: "" });
    if (path.startsWith("/api/")) return json(route, 404, { error: "no backend in this test" });
    if (path === "/buzzy/talk") return route.fulfill({ contentType: "text/html; charset=utf-8", body: servedTalk });
    const m = /^\/buzzy\/([\w./-]+\.(\w+))$/.exec(path);
    if (m && !m[1].includes("..") && TYPES[m[2]]) {
      try { return route.fulfill({ contentType: TYPES[m[2]], body: file(m[1]) }); } catch { /* not there */ }
    }
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto(origin + "/buzzy/talk", { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.bzOpenBoard === "function" && !!window.BeeZillaWhiteboard && !!window.BeeZillaVoice && typeof window.bzPrivacySure === "function");
  await (mode ? page.waitForFunction(() => window.bzPrivacySure()) : page.waitForTimeout(400));
  return page;
}
const now = (page) => page.evaluate(() => ({ made: window.__sr.length, did: window.__sr.map((r) => r.did.join(",")), mics: window.__mics, listening: window.BeeZillaVoice.state().mic }));
const press = (page, sel) => page.evaluate((s) => { [...document.querySelectorAll(s)].pop().click(); }, sel);
const wait = (page) => page.waitForTimeout(700);

const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined, args: ["--no-sandbox", "--autoplay-policy=no-user-gesture-required"] });
try {
  for (const [w, h] of [[1440, 900], [390, 844], [320, 640]]) {
    for (const mode of ["lockdown", null]) {
      const on = `[${w}] ${mode ? "Lockdown" : "no answer from the account"}:`;
      const page = await open(browser, w, h, mode);
      await press(page, "#micBtn");
      await wait(page);
      const m = await now(page);
      check(`${on} the mic on Talk never makes the browser's recogniser`, m.made === 0, m);
      check(`${on} it still listens, with the page's own recorder`, m.listening && m.mics >= 1, m);
      check(`${on} no page errors`, page.bzErrors.length === 0, page.bzErrors);
      await page.close();
    }
    const on = `[${w}] Advocate:`;
    const page = await open(browser, w, h, "advocate");
    await press(page, "#micBtn");
    await wait(page);
    const before = await now(page);
    check(`${on} the browser listens, as before`, before.made === 1 && before.did[0] === "start" && before.listening, before);
    await press(page, '#privacyPop [data-mode="lockdown"]');
    await wait(page);
    const after = await now(page);
    check(`${on} turning Lockdown on ends it at once, and no other is made`, after.made === 1 && /^start,abort/.test(after.did[0]), after);
    check(`${on} and the page goes on listening`, after.listening, after);
    check(`${on} no page errors`, page.bzErrors.length === 0, page.bzErrors);
    await page.close();
  }

  // An own AI key that can't do voice: a press says so, and Lockdown chosen meanwhile ends the listening.
  const OFF = "Voice is off here with your own key. Typing works.";
  for (const [w, h] of [[1440, 900], [390, 844], [320, 640]]) {
    for (const button of ["#micBtn", "#liveBtn"]) {
      const page = await open(browser, w, h, "lockdown", OFF);
      await press(page, button);
      await wait(page);
      const m = await now(page);
      check(`[${w}] no voice in Lockdown: ${button} opens no microphone`, m.mics === 0 && m.made === 0 && !m.listening, m);
      const says = await page.evaluate(() => { const n = document.getElementById("voiceStatus"); return n.classList.contains("hidden") ? "" : n.textContent; });
      check(`[${w}] no voice in Lockdown: ${button} says why`, says === OFF, says);
      check(`[${w}] no voice in Lockdown: no page errors`, page.bzErrors.length === 0, page.bzErrors);
      await page.close();
    }
    const page = await open(browser, w, h, "advocate", OFF);
    await press(page, "#micBtn");
    await wait(page);
    const before = await now(page);
    await press(page, '#privacyPop [data-mode="lockdown"]');
    await wait(page);
    const after = await now(page);
    check(`[${w}] no voice in Lockdown: choosing it ends the listening`, before.listening && !after.listening && after.mics === before.mics, [before, after]);
    await page.close();
  }

  // Speak in a chat on the Idea Board.
  for (const [mode, made] of [["lockdown", 0], ["advocate", 1]]) {
    const page = await open(browser, 1440, 900, mode);
    await page.evaluate(() => window.bzOpenBoard(true));
    await wait(page);
    await page.locator('.wb-tool[data-group="video"]').click();
    await wait(page);
    await page.locator('.wb-fly-item[data-tool="makeVideo"]').click();
    await wait(page);
    await press(page, ".wb-world > .wb-card.wb-k-ask .wb-ask-speak");
    await wait(page);
    const m = await now(page);
    check(`[board] ${mode}: Speak ${made ? "uses the browser, as before" : "records, and never makes the browser's recogniser"}`, m.made === made && (made ? m.did[0] === "start" : m.mics >= 1), m);
    if (made) {
      await press(page, '#privacyPop [data-mode="lockdown"]');
      await wait(page);
      const after = await now(page);
      check("[board] turning Lockdown on ends it, and the rest is recorded", after.made === 1 && after.did[0] === "start,abort" && after.mics >= 1, after);
    }
    check(`[board] ${mode}: no page errors`, page.bzErrors.length === 0, page.bzErrors);
    await page.close();
  }
} finally {
  await browser.close();
}
console.log(failures ? `\nlockdown pages probe: ${failures} FAILED` : "\nlockdown pages probe: all passed");
process.exit(failures ? 1 : 0);
