// Sketch must keep a drawable canvas on short or zoomed desktop windows wider
// than 640px; phones belong to CR-15/#427. At 853x400 the board was 43px high
// and the sticky header covered it, so a drag changed 0 pixels.
// usage: node scripts/probe-sketch-short.mjs [origin]
// BZ_PROBE_CDP reuses a browser; BZ_PROBE_COOKIE supplies a session cookie.
// Otherwise sign in through the dev inbox at BZ_MAIL_LOG (default .data/outbound-mail.jsonl).
// BZ_SHOTS sets a screenshot directory; BZ_LABEL sets the filename prefix.
// BZ_BASELINE_HTML removes the fix; BZ_BASELINE_NAV supplies main's nav file.
// Use these baseline hooks to replay main's files and see FAIL.
import { createRequire } from "node:module";
import { readFileSync, existsSync, mkdirSync } from "node:fs";

const { chromium } = createRequire(import.meta.url)("playwright");
const origin = (process.argv[2] || "http://127.0.0.1:8097").replace(/\/$/, "");

async function signIn() {
  const email = `sketch-probe-${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`;
  const response = await fetch(`${origin}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!response.ok) throw Error(`sign in ${response.status}`);
  for (let i = 0; i < 40; i++) {
    const path = process.env.BZ_MAIL_LOG || ".data/outbound-mail.jsonl";
    if (existsSync(path)) {
      for (const line of readFileSync(path, "utf8").trim().split("\n").reverse()) {
        let mail;
        try { mail = JSON.parse(line); } catch { continue; }
        if (mail.to !== email) continue;
        const link = mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const verification = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, origin), { redirect: "manual" });
        const cookie = (verification.headers.getSetCookie?.() || []).map((item) => item.split(";")[0]).find((item) => item.includes("session_token"));
        if (cookie) return cookie;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw Error("no dev inbox cookie");
}

const cookie = process.env.BZ_PROBE_COOKIE || await signIn();
const browser = process.env.BZ_PROBE_CDP
  ? await chromium.connectOverCDP(process.env.BZ_PROBE_CDP)
  : await chromium.launch({ headless: true });
const context = await browser.newContext();
await context.addInitScript(() => {
  HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
});
await context.route(/openpanel\.dev/, (route) => route.abort());
if (process.env.BZ_BASELINE_HTML) {
  await context.route(/\/buzzy\/sketch(?:\?.*)?$/, async (route) => {
    const response = await route.fetch();
    const body = (await response.text()).replace("  @media (min-width:641px) and (max-height:700px) { #work { min-height:300px; } }\n", "");
    await route.fulfill({ response, body });
  });
}
const eq = cookie.indexOf("=");
await context.addCookies([{ name: cookie.slice(0, eq), value: cookie.slice(eq + 1), domain: new URL(origin).hostname, path: "/" }]);
if (process.env.BZ_BASELINE_NAV) {
  await context.route(/\/buzzy\/nav\.js(?:\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: "application/javascript",
    body: readFileSync(process.env.BZ_BASELINE_NAV, "utf8"),
  }));
}
const page = await context.newPage();
const sizes = [[1366, 625], [1280, 590], [1024, 480], [911, 425], [853, 400], [1440, 900], [1280, 800]];
const results = [];
let pass = true;

async function ready() {
  await page.waitForFunction(() => window.BeeZillaShell && !window.BeeZillaShell.busy && document.querySelector("#bzPage #board"));
  await page.waitForTimeout(500);
}

async function hop(path) {
  await page.evaluate((target) => window.BeeZillaShell.go(target), path);
  await page.waitForFunction((target) => window.BeeZillaShell.currentKey.split("?")[0] === target && !window.BeeZillaShell.busy, path);
  await page.waitForTimeout(300);
}

async function measure(width, height, mode) {
  await page.setViewportSize({ width, height });
  await page.goto(origin + "/buzzy/" + (mode === "hard" ? "sketch" : "talk"));
  await page.waitForFunction(() => window.BeeZillaShell && !window.BeeZillaShell.busy);
  if (mode === "soft") await hop("/buzzy/sketch");
  await ready();
  const initial = await page.evaluate(() => {
    const box = (selector) => {
      const rect = document.querySelector(selector).getBoundingClientRect();
      return { top: rect.top, height: rect.height };
    };
    return { work: box("#work"), board: box("#board") };
  });
  await page.keyboard.press("p");
  await page.locator("#board").scrollIntoViewIfNeeded();
  await page.evaluate(() => {
    const rect = document.querySelector("#board").getBoundingClientRect();
    const chrome = document.querySelector("header.bz-chrome-head")?.getBoundingClientRect();
    if (rect.height <= innerHeight - (chrome?.height || 0)) window.scrollBy(0, rect.top - (chrome?.bottom || 0));
  });
  await page.waitForTimeout(300);
  if (process.env.BZ_SHOTS && [853, 1280].includes(width) && (height === 400 || height === 800) && mode === "hard") {
    mkdirSync(process.env.BZ_SHOTS, { recursive: true });
    await page.screenshot({ path: `${process.env.BZ_SHOTS}/${process.env.BZ_LABEL || "after"}-${width}x${height}.png` });
  }
  const visible = await page.evaluate(() => {
    const rect = document.querySelector("#board").getBoundingClientRect();
    const chrome = document.querySelector("header.bz-chrome-head")?.getBoundingClientRect();
    return { top: rect.top, bottom: rect.bottom, scrollY, full: rect.top >= (chrome?.bottom || 0) - 1 && rect.bottom <= innerHeight };
  });
  let changed = 0;
  const rect = await page.locator("#board").boundingBox();
  if (rect && rect.height > 4) {
    await page.evaluate(() => {
      const canvas = document.querySelector("#board");
      window.__probePixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
    });
    const x = Math.min(width - 80, Math.max(80, rect.x + rect.width / 2));
    const y = Math.max(3, Math.min(height - 10, rect.y + rect.height / 2));
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + 30, y + Math.min(10, height - y - 2), { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(400);
    changed = await page.evaluate(() => {
      const canvas = document.querySelector("#board");
      const after = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
      const before = window.__probePixels;
      let count = 0;
      for (let i = 0; i < after.length; i += 4) {
        if (after[i] !== before[i] || after[i + 1] !== before[i + 1] || after[i + 2] !== before[i + 2] || after[i + 3] !== before[i + 3]) count++;
      }
      return count;
    });
  }
  const row = { size: `${width}x${height}`, mode, ...initial, visible, changed };
  results.push(row);
  console.log(JSON.stringify(row));
  if (initial.board.height < 300 || !visible.full || !changed) pass = false;
}

async function historyState() {
  return page.evaluate(() => ({
    url: location.pathname,
    talk: !!document.querySelector("#chatInput") && document.querySelector("#chatInput").getBoundingClientRect().height > 0,
    board: document.querySelector("#bzPage #board")?.getBoundingClientRect().height || 0,
    toolbar: !!document.querySelector("#bzPage #toolbar"),
  }));
}

async function waitForHistory(target) {
  await page.waitForFunction((name) => location.pathname === "/buzzy/" + name && window.BeeZillaShell.currentKey.split("?")[0] === "/buzzy/" + name && !window.BeeZillaShell.busy, target);
  await page.waitForTimeout(300);
}

try {
  for (const [width, height] of sizes) {
    for (const mode of ["hard", "soft"]) await measure(width, height, mode);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  const history = [];
  for (const first of ["talk", "sketch"]) {
    const second = first === "talk" ? "sketch" : "talk";
    await page.goto(`${origin}/buzzy/${first}`);
    await page.waitForFunction(() => window.BeeZillaShell && !window.BeeZillaShell.busy);
    await hop("/buzzy/" + second);
    await page.goBack();
    await waitForHistory(first);
    const back = await historyState();
    await page.goForward();
    await waitForHistory(second);
    const forward = await historyState();
    history.push({ first, back, forward });
    if (first === "talk" ? !(back.talk && !back.toolbar && forward.board > 0) : !(back.board > 0 && forward.talk && !forward.toolbar)) pass = false;
  }
  await page.goto(origin + "/buzzy/sketch");
  await ready();
  await page.keyboard.press("p");
  const rect = await page.locator("#board").boundingBox();
  await page.mouse.move(rect.x + 100, rect.y + 50);
  await page.mouse.down();
  await page.mouse.move(rect.x + 150, rect.y + 60, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => new URL(location.href).searchParams.has("job"), null, { timeout: 15000 });
  const job = new URL(page.url()).searchParams.get("job");
  await page.waitForTimeout(2500);
  const strokeCount = await page.evaluate(() => window.__bzSketch.state().strokes);
  await hop("/buzzy/talk");
  await page.goBack();
  await page.waitForFunction((id) => new URL(location.href).searchParams.get("job") === id && !!document.querySelector("#bzPage #board") && !window.BeeZillaShell.busy, job);
  const jobBack = {
    jobMatches: new URL(page.url()).searchParams.get("job") === job,
    board: await page.locator("#bzPage #board").count(),
    strokesBefore: strokeCount,
    strokesAfter: await page.evaluate(() => window.__bzSketch.state().strokes),
  };
  if (!jobBack.strokesBefore || jobBack.strokesAfter !== jobBack.strokesBefore) pass = false;
  console.log(JSON.stringify({ results, history, jobBack }, null, 2));
} catch (error) {
  pass = false;
  console.error(error.stack);
} finally {
  await context.close();
  if (!process.env.BZ_PROBE_CDP) await browser.close();
}
console.log("VERDICT:", pass ? "PASS" : "FAIL");
process.exit(pass ? 0 : 1);
