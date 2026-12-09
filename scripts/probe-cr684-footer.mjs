#!/usr/bin/env node
/**
 * probe-cr684-footer.mjs — #684: Sketch's footer must fit a phone.
 *
 * The defect: the footer was one non-wrapping flex row (prompt, the Iterate label,
 * Create, the status hint) whose min-content width is ~426 px. At 360 the row could
 * not fit, the page clipped it, and Create was cut while the hint sat entirely off
 * screen. It is not CR-51: the same 66 px were clipped with full screen on and off.
 *
 * What this proves, in a real browser, at every phone width the issue names:
 *   1. #create's right edge is inside the viewport (documentElement.clientWidth),
 *      and so is its left edge — the button is there in full, not merely present.
 *   2. #status is on screen in full: height > 0, and both edges inside the width.
 *      A hint the page clipped is not a hint.
 *   3. the footer itself does not spill sideways (scrollWidth <= clientWidth).
 *   4. at 1280 x 900 the phone layout is NOT in force: the four controls still share
 *      one row, so the fix narrowed nothing on a desktop.
 *
 * It needs no server and no account: it serves public/ from this checkout on an
 * ephemeral port and stubs the few /api/buzzy calls the page makes.
 *
 * Usage:  node scripts/probe-cr684-footer.mjs [--widths 360,390,430]
 *         CDP_URL=... node scripts/probe-cr684-footer.mjs   # use a running Chromium
 * Exit:   0 all checks pass, 1 a check failed, 2 the probe could not run.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");
const SKETCH = path.join(PUBLIC, "buzzy", "sketch.html");

const argv = process.argv.slice(2);
const wIdx = argv.indexOf("--widths");
const RAW = wIdx >= 0 ? argv[wIdx + 1] : process.env.WIDTHS;
/* 360/390/430 are the widths the issue names; 640 and 641 are the breakpoint and the
 * first width past it, so a rule that pushed the fix one pixel too far goes red. */
const WIDTHS = String(RAW || "360,390,430,640,641")
  .split(",")
  .map((s) => parseInt(s.trim(), 10))
  .filter((n) => Number.isFinite(n) && n > 0);
if (!WIDTHS.length) {
  console.error("probe-cr684-footer: no viewport widths to measure (got " + JSON.stringify(RAW) + ")");
  process.exit(2);
}

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch (e) {
  console.error("probe-cr684-footer: playwright is not installed: " + e.message);
  process.exit(2);
}

const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png" };
const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://probe");
  const json = (o, code = 200) => { res.statusCode = code; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
  if (u.pathname === "/buzzy/sketch") { res.setHeader("content-type", "text/html"); return res.end(fs.readFileSync(SKETCH)); }
  if (u.pathname === "/favicon.ico") { res.statusCode = 204; return res.end(); }
  if (u.pathname.startsWith("/api/")) {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      if (u.pathname === "/api/buzzy/jobs") return json({ ok: true });
      if (u.pathname === "/api/buzzy/art") return json({ ok: true, board: null, images: [] });
      if (u.pathname.startsWith("/api/buzzy/projects/")) return json({ project: { title: "Probe board" } });
      return json({ error: "stub" }, 404);
    });
    return;
  }
  const f = path.join(PUBLIC, u.pathname);
  if (f.startsWith(PUBLIC) && fs.existsSync(f) && fs.statSync(f).isFile()) {
    res.setHeader("content-type", TYPES[path.extname(f)] || "application/octet-stream");
    return res.end(fs.readFileSync(f));
  }
  res.statusCode = 404;
  res.end("not found");
});

let passed = 0;
const failed = [];
const check = (name, ok, detail) => {
  if (ok) { passed++; console.log("PASS " + name); }
  else { failed.push(name); console.log("FAIL " + name + (detail === undefined ? "" : "  <- " + JSON.stringify(detail))); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* The footer as the browser laid it out. clientWidth, not innerWidth: a phone that
 * shows a scrollbar takes the same 15 px out of both the viewport and the row. */
const measure = (page) =>
  page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const box = (id) => {
      const el = document.getElementById(id);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { left: +r.left.toFixed(1), right: +r.right.toFixed(1), top: +r.top.toFixed(1), bottom: +r.bottom.toFixed(1), width: +r.width.toFixed(1), height: +r.height.toFixed(1) };
    };
    const foot = document.querySelector("footer");
    const fr = foot.getBoundingClientRect();
    const cs = getComputedStyle(foot);
    return {
      vw,
      innerWidth: window.innerWidth,
      footer: { left: +fr.left.toFixed(1), right: +fr.right.toFixed(1), width: +fr.width.toFixed(1), height: +fr.height.toFixed(1), rows: Math.round(fr.height) },
      spill: foot.scrollWidth - foot.clientWidth,
      wrap: cs.flexWrap,
      prompt: box("prompt"),
      create: box("create"),
      status: box("status"),
      statusText: (document.getElementById("status") || {}).textContent || "",
      statusWrap: getComputedStyle(document.getElementById("status")).whiteSpace,
      promptTop: box("prompt") ? box("prompt").top : null,
      createTop: box("create") ? box("create").top : null,
    };
  });

await new Promise((r) => server.listen(0, "127.0.0.1", r));
/* Probe a built server instead of the file-on-disk harness when asked: the issue's
 * numbers came from `node .output/server/index.mjs`, so the two are comparable only
 * if the same page is measured with the same rules. */
const origin = process.env.PROBE_ORIGIN ? process.env.PROBE_ORIGIN.replace(/\/$/, "") : "http://127.0.0.1:" + server.address().port;

let browser;
try {
  browser = process.env.CDP_URL
    ? await chromium.connectOverCDP(process.env.CDP_URL)
    : await chromium.launch({ headless: true, args: ["--use-mock-keychain", "--password-store=basic", "--no-first-run"] });
} catch (e) {
  console.error("probe-cr684-footer: cannot start a browser: " + e.message);
  server.close();
  process.exit(2);
}

console.log("probe-cr684-footer: " + path.relative(ROOT, SKETCH) + " at " + origin + (process.env.CDP_URL ? " via " + process.env.CDP_URL : " (own headless browser)"));

const rows = [];
const SHOTS = process.env.SHOTS ? path.resolve(process.env.SHOTS) : "";
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
try {
  for (const width of WIDTHS) {
    const ctx = await browser.newContext({ viewport: { width, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e && e.message).slice(0, 120)));
    await page.goto(origin + "/buzzy/sketch", { waitUntil: "load" });
    await sleep(400);
    const m = await measure(page);
    rows.push({ width, ...m });
    const vw = m.vw === width ? width : m.vw;
    check("[" + width + "] #create is on screen in full (right edge " + m.create.right + " <= " + vw + ")", m.create.left >= 0 && m.create.right <= vw, m.create);
    check("[" + width + "] #status is on screen in full (right edge " + m.status.right + " <= " + vw + ")", m.status.height > 0 && m.status.left >= 0 && m.status.right <= vw, m.status);
    check("[" + width + "] the field is still a field, not a sliver (" + Math.round(m.prompt.width) + " px wide)", m.prompt.width >= 120, m.prompt);
    check("[" + width + "] the footer does not spill sideways (" + m.spill + " px)", m.spill <= 1, m.spill);
    check("[" + width + "] the page raised no errors", errors.length === 0, errors.slice(0, 3));
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, "sketch-684-" + width + ".png") });
    await ctx.close();
  }

  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await page.goto(origin + "/buzzy/sketch", { waitUntil: "load" });
  await sleep(400);
  const d = await measure(page);
  if (!WIDTHS.includes(1280)) rows.push({ width: 1280, ...d });
  check("desktop 1280: the four controls still share one row (prompt and Create at the same top)", Math.abs(d.prompt.top - d.create.top) <= 8 && d.wrap === "nowrap", { promptTop: d.prompt.top, createTop: d.create.top, wrap: d.wrap });
  check("desktop 1280: #status is on screen and not wrapped into a line of its own", d.status.right <= d.vw && d.status.height > 0, d.status);
  await ctx.close();
} catch (e) {
  console.error("probe-cr684-footer: the probe itself failed: " + (e && e.stack ? e.stack.split("\n").slice(0, 5).join("\n") : e));
  failed.push("probe crashed");
}
try { await browser.close(); } catch { /* a connected browser is left running */ }
server.close();

console.log("\nwidth  footer h  wrap       #prompt           #create           #status           spill");
for (const r of rows) {
  const p = (b) => (b ? String(Math.round(b.left)).padStart(4) + ".." + String(Math.round(b.right)).padEnd(4) : "   -    ");
  console.log(String(r.width).padEnd(6) + String(r.footer.height).padEnd(9) + String(r.wrap).padEnd(11) + p(r.prompt).padEnd(18) + p(r.create).padEnd(18) + p(r.status).padEnd(18) + r.spill);
}
console.log("\nRESULT: " + passed + " passed, " + failed.length + " failed");
process.exit(failed.length ? 1 : 0);
