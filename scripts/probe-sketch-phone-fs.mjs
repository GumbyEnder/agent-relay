// Reproduce (and later verify the fix for) #705: Sketch full screen on phones, where
// the tool rows, sliders, colour swatches and selection bar fill the whole viewport and
// the drawing canvas is not visible on entry (filed from buzzygrok's signed-in QA of
// live c101e74f, room 15176 pt 1 / 15189; evidence sketch-360-enter-from-scrolled.png).
//
// One script: boots the production build on a spare port with the dev inbox on, signs a
// throwaway account in through the magic link, enters Sketch full screen the way a
// person does (the page's own toggle button), measures the geometry at 360x780,
// 390x844 and 430x932 — and takes a 1280x800 desktop control whose numbers must not
// move across the fix. Prints the numbers, screenshots, writes a verdict, stops the
// server by port. Usage: node scripts/probe-sketch-phone-fs.mjs [port]
//
// The verdict fails unless, at every phone width, on entering full screen at the top of
// the page (#705 acceptance criteria 1-2, plus the CR-51 phone holds from
// scripts/probe-fullscreen.mjs section 4 that this change must not break):
//   - the canvas top is on screen and the canvas covers at least half the viewport,
//   - at least half the canvas is inside the first screen without any scrolling,
//   - the tool strip is one row (its buttons stay reachable by swiping along it),
//   - the More toggle is ON SCREEN on entry — inside the viewport and the hit
//     target at its own centre (room 15244: it used to sit at x≈942 of the
//     toolbar's 1040px scroll content, off screen at every phone width),
//   - the page still grows past the screen (body scrolls) and never pans sideways,
//   - the way out of full screen is on screen.
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import process from "node:process";
import path from "node:path";

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require("playwright")); }
catch { ({ chromium } = require("playwright-core")); }

const PORT = Number(process.argv[2] || 3149);
const ORIGIN = `http://127.0.0.1:${PORT}`;
const ROOT = path.resolve(new URL("..", import.meta.url).pathname);
const MAIL_LOG = path.join(ROOT, ".data", "outbound-mail.jsonl");
const SHOTS = path.join(ROOT, ".data");
mkdirSync(SHOTS, { recursive: true });

function log(...a) { console.log(...a); }

async function waitForServer() {
  for (let i = 0; i < 120; i++) {
    try {
      const r = await fetch(`${ORIGIN}/buzzy/landing`, { redirect: "manual" });
      if (r.status < 500) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error("server never answered");
}

async function devSignIn() {
  const email = `probe-sketchfs-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}`);
  for (let i = 0; i < 40; i++) {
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
  throw new Error(`no magic-link mail for ${email}`);
}

/** Everything the verdict needs, in one round trip. Viewport coordinates at scrollY 0. */
const READ = () => {
  const vp = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height), w: Math.round(b.width) };
  };
  const disp = (el) => (el ? getComputedStyle(el).display : "absent");
  const de = document.documentElement;
  const board = document.getElementById("board");
  const toolbar = document.getElementById("toolbar");
  const tools = Array.from(document.querySelectorAll("#toolbar .tool"));
  const visTools = tools.filter((t) => { const b = t.getBoundingClientRect(); return b.width > 0 && b.height > 0; });
  const opts = ["textbar", "polybar", "fillbar"].map((id) => {
    const el = document.getElementById(id);
    return el && el.classList.contains("on") ? { id, ...vp(el) } : null;
  }).filter(Boolean);
  return {
    cls: de.className,
    fs: de.getAttribute("data-bz-fs"),
    innerW: window.innerWidth,
    innerH: window.innerHeight,
    scrollY: Math.round(window.scrollY),
    scrollH: de.scrollHeight,
    scrollW: de.scrollWidth,
    clientW: de.clientWidth,
    bodyOverflow: getComputedStyle(document.body).overflow,
    header: disp(document.querySelector("header.bz-chrome-head")),
    head: disp(document.getElementById("bzHead")),
    dock: disp(document.getElementById("bzDock")),
    chromeHeader: vp(document.querySelector("header.bz-chrome-head")),
    toolbar: toolbar ? { ...vp(toolbar), wrap: getComputedStyle(toolbar).flexWrap, overflowX: getComputedStyle(toolbar).overflowX } : null,
    toolCount: tools.length,
    visibleTools: visTools.length,
    toolRows: toolbar && visTools.length
      ? new Set(visTools.map((t) => Math.round(t.getBoundingClientRect().top / 8))).size
      : 0,
    selbar: vp(document.getElementById("selbar")),
    orderbarOn: !!document.getElementById("orderbar")?.classList.contains("on"),
    optsBars: opts,
    footer: vp(document.querySelector("#bzPage footer, footer")),
    work: vp(document.getElementById("work")),
    stage: vp(document.getElementById("stage")),
    board: board ? { ...vp(board), cssW: board.clientWidth, cssH: board.clientHeight, bw: board.width, bh: board.height, dpr: devicePixelRatio } : null,
    sheetBtn: (() => {
      const b = document.getElementById("toolSheetBtn");
      if (!b) return null;
      const r = b.getBoundingClientRect();
      // #705 follow-up (room 15244): the bug was More sitting at x≈942 of a 1040px
      // scroll content — off screen at every phone width on entry. Geometry AND a
      // hit test: the button must be the element under its own centre point.
      const cx = Math.round(r.left + r.width / 2), cy = Math.round(r.top + r.height / 2);
      const hit = document.elementFromPoint(cx, cy);
      return { ...vp(b), left: Math.round(r.left), right: Math.round(r.right),
               display: disp(b), hit: !!(hit && (hit === b || b.contains(hit))) };
    })(),
    toggle: vp(document.querySelector("[data-bz-fullscreen-toggle]")),
  };
};

const near = (a, b, tol = 3) => Math.abs(a - b) <= tol;

async function measureAt(browser, cookie, width, height, mobile) {
  const ctx = await browser.newContext(mobile
    ? { viewport: { width, height }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
    : { viewport: { width, height } });
  await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: ORIGIN }]);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.route("**openpanel.dev/**", (r) => r.abort());
  await page.goto(`${ORIGIN}/buzzy/sketch`, { waitUntil: "networkidle" });
  await page.waitForSelector("[data-bz-fullscreen-toggle]", { timeout: 20000 });
  await page.waitForSelector("#board", { state: "attached", timeout: 20000 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(400);
  const before = await page.evaluate(READ);
  // Enter full screen the way a person does: the page's own toggle.
  await page.click("[data-bz-fullscreen-toggle]");
  await page.waitForTimeout(900);
  const s = await page.evaluate(READ);
  await page.screenshot({ path: path.join(SHOTS, `sketch-fs-${width}x${height}.png`) });

  // Drawer exercise (only meaningful once #705's compact affordance exists).
  let drawer = null;
  if (s.sheetBtn && s.sheetBtn.display !== "none") {
    await page.click("#toolSheetBtn");
    await page.waitForTimeout(350);
    const open = await page.evaluate(() => {
      const size = document.getElementById("sizeWrap");
      const colors = document.querySelector(".colors");
      const sb = (el) => (el ? (() => { const b = el.getBoundingClientRect(); return { top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height), visible: b.height > 0 && b.bottom > 0 && b.top < window.innerHeight }; })() : null);
      return { size: sb(size), colors: sb(colors), expanded: document.getElementById("toolSheetBtn")?.getAttribute("aria-expanded") };
    });
    await page.screenshot({ path: path.join(SHOTS, `sketch-fs-drawer-${width}.png`) });
    await page.click("#toolSheetBtn");
    await page.waitForTimeout(350);
    const closed = await page.evaluate(() => {
      const size = document.getElementById("sizeWrap");
      if (!size) return null;
      const b = size.getBoundingClientRect();
      return { h: Math.round(b.height), inFlow: b.height > 0 };
    });
    drawer = { open, closedAfter: closed };
  }
  await ctx.close();
  return { before, s, drawer, errors };
}

function verdictFor(width, height, m) {
  const s = m.s;
  const fails = [];
  const board = s.board;
  if (!board) fails.push("no #board measured");
  else {
    const overlap = Math.max(0, Math.min(board.bottom, s.innerH) - Math.max(board.top, 0));
    const fracOfViewport = board.h / s.innerH;
    const fracOnFirstScreen = overlap / board.h;
    if (!(board.top >= -2 && board.top < s.innerH)) fails.push(`canvas top not on the first screen (top=${board.top} innerH=${s.innerH})`);
    if (!(fracOfViewport >= 0.5)) fails.push(`canvas covers ${(fracOfViewport * 100).toFixed(0)}% of the viewport (<50%)`);
    if (!(fracOnFirstScreen >= 0.5)) fails.push(`only ${(fracOnFirstScreen * 100).toFixed(0)}% of the canvas is inside the first screen without scrolling`);
    if (!near(board.bw, Math.round(board.cssW * board.dpr), 3) || !near(board.bh, Math.round(board.cssH * board.dpr), 3)) fails.push("canvas backing store does not follow its box");
  }
  if (s.toolbar && !(s.toolbar.h <= 72 && (s.toolbar.wrap === "nowrap" || s.toolbar.overflowX === "auto" || s.toolbar.overflowX === "scroll"))) {
    fails.push(`tool strip is not one compact row (h=${s.toolbar.h} wrap=${s.toolbar.wrap} overflowX=${s.toolbar.overflowX})`);
  }
  // #705 follow-up (room 15244): the More toggle must be ON SCREEN on entry at
  // every phone width — inside the viewport and the hit target at its own
  // centre. The bug: it sat at x≈942 of the toolbar's 1040px scroll content
  // (inline position:relative !important from shapes.js beat the sticky rule),
  // so nothing hinted size/colour/zoom were behind it.
  const sb = s.sheetBtn;
  if (!sb || sb.display === "none") fails.push("the More toggle is not shown in phone full screen");
  else {
    if (!(sb.left >= -1 && sb.right <= s.innerW + 1)) fails.push(`More toggle is off screen on entry (left=${sb.left} right=${sb.right} innerW=${s.innerW})`);
    if (!(sb.top >= -1 && sb.bottom <= s.innerH + 1)) fails.push(`More toggle is off screen vertically (top=${sb.top} bottom=${sb.bottom} innerH=${s.innerH})`);
    if (!sb.hit) fails.push("More toggle is not the hit target at its own centre on entry");
  }
  if (s.visibleTools !== s.toolCount) fails.push(`only ${s.visibleTools}/${s.toolCount} tool buttons have a box`);
  // CR-51 phone holds (probe-fullscreen.mjs section 4) must survive the fix.
  if (!(s.scrollH > s.innerH)) fails.push(`page no longer grows past the screen (scrollH=${s.scrollH} innerH=${s.innerH})`);
  if (!(s.scrollW <= s.innerW && s.clientW <= s.innerW)) fails.push(`document wider than the viewport (scrollW=${s.scrollW} clientW=${s.clientW} innerW=${s.innerW})`);
  if (s.bodyOverflow === "hidden") fails.push("body overflow:hidden — page locked to one screen");
  if (!(s.toggle && s.toggle.h > 0)) fails.push("the way out of full screen has no box");
  if (m.errors.length) fails.push("page errors: " + m.errors.join(" | "));
  return {
    width, height,
    pass: fails.length === 0,
    fails,
    numbers: {
      innerH: s.innerH, scrollY: s.scrollY, scrollH: s.scrollH,
      headerDisplay: s.header, fs: s.fs,
      toolbar: s.toolbar, toolRows: s.toolRows, visibleTools: `${s.visibleTools}/${s.toolCount}`,
      selbar: s.selbar, footer: s.footer,
      board: board ? { top: board.top, bottom: board.bottom, h: board.h, fracOfViewport: +(board.h / s.innerH).toFixed(2) } : null,
      chromeStackAboveCanvas: board ? board.top : null,
      sheetBtn: s.sheetBtn,
      drawer: m.drawer,
    },
  };
}

async function main() {
  const env = {
    ...process.env,
    PORT: String(PORT), NITRO_PORT: String(PORT), HOST: "127.0.0.1",
    BETTER_AUTH_TRUSTED_ORIGINS: ORIGIN,
    BETTER_AUTH_URL: ORIGIN,
    BZ_CONSUMER_HOSTS: "127.0.0.1",
    BZ_DEFAULT_PLAN: "pro",
    AGENT_RELAY_DEV_MAIL: "1",
    AGENT_RELAY_MAIL_LOG_DIR: path.join(ROOT, ".data"),
    NODE_ENV: "production",
  };
  for (const k of Object.keys(env)) if (/^(SMTP_|RESEND_)/.test(k)) delete env[k];
  const server = spawn("node", [".output/server/index.mjs"], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let serverLog = "";
  server.stdout.on("data", (d) => { serverLog += d; });
  server.stderr.on("data", (d) => { serverLog += d; });
  const stop = async () => {
    try { server.kill("SIGTERM"); } catch { /* already gone */ }
    await new Promise((r) => setTimeout(r, 800));
    try { server.kill("SIGKILL"); } catch { /* already gone */ }
  };
  let browser;
  const out = { generated: new Date().toISOString(), origin: ORIGIN, phones: [], desktop: null };
  try {
    await waitForServer();
    const cookie = await devSignIn();
    log("signed in:", cookie.slice(0, 24) + "...");
    browser = await chromium.launch({ args: ["--no-sandbox"] });

    for (const [w, h] of [[360, 780], [390, 844], [430, 932]]) {
      const m = await measureAt(browser, cookie, w, h, true);
      const v = verdictFor(w, h, m);
      out.phones.push(v);
      log(`\n=== ${w}x${h} full screen on entry ===`);
      log(JSON.stringify(v.numbers, null, 1));
      log(v.pass ? "VERDICT: PASS" : "VERDICT: FAIL — " + v.fails.join("; "));
    }

    // Desktop control: the numbers here must not move across the fix (AC 3).
    const dm = await measureAt(browser, cookie, 1280, 800, false);
    out.desktop = { toolbar: dm.s.toolbar, board: dm.s.board ? { top: dm.s.board.top, h: dm.s.board.h } : null, footer: dm.s.footer, selbar: dm.s.selbar, sheetBtn: dm.s.sheetBtn, toolRows: dm.s.toolRows };
    log("\n=== 1280x800 desktop control ===");
    log(JSON.stringify(out.desktop, null, 1));

    writeFileSync(path.join(SHOTS, "sketch-phone-fs-verdict.json"), JSON.stringify(out, null, 2));
    const failed = out.phones.filter((p) => !p.pass);
    process.exitCode = failed.length ? 1 : 0;
    log(`\nSUMMARY: ${out.phones.length - failed.length}/${out.phones.length} phone widths pass` + (failed.length ? " — FAIL" : ""));
  } catch (e) {
    log("PROBE ERROR:", e.message);
    log("SERVER LOG TAIL:", serverLog.split("\n").slice(-15).join("\n"));
    process.exitCode = 2;
  } finally {
    if (browser) await browser.close().catch(() => {});
    await stop();
    process.exit(process.exitCode || 0);
  }
}

main();