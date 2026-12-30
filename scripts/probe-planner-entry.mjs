#!/usr/bin/env node
/**
 * probe-planner-entry.mjs: the Planner's way in, and the zone on its clock.
 *
 * QA of d42f05cc (room 14074) found two things this probe exists to keep fixed:
 *
 *   P1  The Planner was orphaned. Its only link lived under "More", and "More"
 *       lives inside #bzNav — which nav.js hides on every page that carries the
 *       website's header (html.bz-has-head #bzNav). So signed in at 1280 and at
 *       390 there was no Planner anywhere: not in the header, the account menu,
 *       the gear, or the row. This probe opens Talk at each width, asserts the
 *       link row really IS hidden (or the check below would be meaningless), and
 *       then finds the Planner in the two places a person actually looks: the
 *       account menu under their name, and the settings gear.
 *
 *   P3  "Next run" was rendered in the DEVICE's zone with no label, so a job
 *       whose clock was 9:00 am in its own zone read "12:00 PM" on a New York
 *       browser. This probe loads the Planner with the browser forced to
 *       America/New_York and a job anchored to Monday 10:00 in Asia/Hong_Kong,
 *       and asserts the row says 10:00 in that job's zone and names it.
 *
 * It needs no server, no account and no database: it serves public/ from this
 * checkout on an ephemeral port, answers the few /api/buzzy calls with stubs,
 * and drives the pages with Playwright. The pass/fail is on what a person sees
 * (rendered, non-empty, inside the viewport), not on the page's source text.
 *
 * env:    ORIGIN       an already-running server to point at instead of the stub
 *                        (for example http://127.0.0.1:8244 after a build)
 *         CDP_URL      DevTools address of a running Chromium (optional)
 *         SHOTS_DIR    where the screenshots go (default: <tmp>/planner-entry-shots)
 *         PLAYWRIGHT_DIR  a folder whose node_modules holds playwright (default: this repo)
 * exit:   0 all checks passed, 1 a check failed, 2 the probe could not run
 */
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");
const SHOTS = process.env.SHOTS_DIR || path.join(os.tmpdir(), "planner-entry-shots");
const TYPES = { ".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml", ".png": "image/png", ".gif": "image/gif", ".webp": "image/webp", ".ico": "image/x-icon", ".json": "application/json", ".woff2": "font/woff2" };

let chromium;
try {
  const req = createRequire(path.join(process.env.PLAYWRIGHT_DIR || ROOT, "noop.js"));
  ({ chromium } = req("playwright"));
} catch (e) {
  console.error("probe-planner-entry: cannot load playwright (" + e.message + "). Run npm ci, or set PLAYWRIGHT_DIR.");
  process.exit(2);
}

// ── what the pages ask for, answered honestly ───────────────────────────────
// The job is anchored to Monday 10:00 in Hong Kong; the next run this store would
// compute for it is 2026-12-28T02:00:00Z (a Monday). Two things depend on it: the
// row's own arithmetic (cadenceWords) and the zone the instant is rendered in.
const JOB = {
  id: "sch_probe0001",
  name: "Monday invoices",
  prompt: "Check the invoices and draft a summary",
  cadence: "weekly",
  day_of_week: 1,
  day_of_month: null,
  at_minute: 600,
  time_zone: "Asia/Hong_Kong",
  next_run_at: "2026-12-28T02:00:00.000Z",
  last_result: null,
  enabled: true,
};
const USER = { id: "usr_probe", name: "QA Person", email: "qa@example.test" };

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://probe");
  const json = (o, code = 200) => { res.statusCode = code; res.setHeader("content-type", "application/json"); res.end(JSON.stringify(o)); };
  if (u.pathname === "/api/auth/get-session") return json({ user: USER, session: { id: "ses_probe" } });
  if (u.pathname === "/api/buzzy/scheduled" && req.method === "GET") return json({ ok: true, scheduled: [JOB] });
  if (u.pathname.startsWith("/api/")) return json({ ok: true });
  // The pages are served by slug, exactly as pages.nitro.ts serves them.
  let rel = u.pathname.replace(/^\/+/, "");
  if (rel === "" || rel === "buzzy" || rel === "buzzy/") rel = "buzzy/talk.html";
  if (!path.extname(rel)) rel += ".html";
  const file = path.join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.statusCode = 404;
    return res.end("not found");
  }
  const type = TYPES[path.extname(file)] || "application/octet-stream";
  let body = fs.readFileSync(file);
  // ── the serve-time seam, mirrored ────────────────────────────────────────
  // pages.nitro.ts puts nav.js and nav.css on EVERY page at request time; the
  // files on disk do not carry them. Without this the probe would test a page no
  // person ever receives (no chrome at all). test-planner.ts asserts the seam
  // still exists in pages.nitro.ts with these exact rules, so this mirror cannot
  // drift silently.
  if (type === "text/html") {
    let html = body.toString("utf8");
    // LAST index, not the first: these pages carry inline templates that contain
    // "</body>" inside a JavaScript string, and injecting there truncates the
    // script (a SyntaxError, and a page with no chrome). pages.nitro.ts does the
    // same — `page.lastIndexOf(...)` — for the same reason.
    if (!html.includes("/buzzy/nav.css")) {
      const at = html.lastIndexOf("</head>");
      if (at > 0) html = html.slice(0, at) + '<link rel="stylesheet" href="/buzzy/nav.css" />' + html.slice(at);
    }
    if (!html.includes("/buzzy/nav.js")) {
      const at = html.lastIndexOf("</body>");
      if (at > 0) html = html.slice(0, at) + '<script src="/buzzy/nav.js" defer></script>' + html.slice(at);
    }
    body = Buffer.from(html, "utf8");
  }
  res.setHeader("content-type", type);
  res.end(body);
});

let failures = 0;
let checks = 0;
function check(name, ok, detail = "") {
  checks++;
  const pass = Boolean(ok);
  if (!pass) failures++;
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${pass ? "" : "  — " + detail}`);
}

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = process.env.ORIGIN || `http://127.0.0.1:${server.address().port}`;
fs.mkdirSync(SHOTS, { recursive: true });

const browser = process.env.CDP_URL
  ? await chromium.connectOverCDP(process.env.CDP_URL)
  : await chromium.launch({ headless: true, args: ["--use-mock-keychain", "--password-store=basic", "--no-first-run"] });

console.log("probe-planner-entry: " + origin + (process.env.CDP_URL ? " via " + process.env.CDP_URL : " (own headless browser)"));
console.log("screenshots: " + SHOTS);

/** Is this element something a person can see and reach right now? */
async function onScreen(locator) {
  await locator.scrollIntoViewIfNeeded().catch(() => {});
  if (!(await locator.count())) return { ok: false, why: "not in the DOM" };
  const el = locator.first();
  if (!(await el.isVisible())) return { ok: false, why: "present but not visible" };
  const box = await el.boundingBox();
  if (!box || box.width < 1 || box.height < 1) return { ok: false, why: "empty box " + JSON.stringify(box) };
  const vp = el.page().viewportSize();
  const inside = box.x >= -1 && box.y >= -1 && box.x + box.width <= vp.width + 1 && box.y + box.height <= vp.height + 1;
  if (!inside) return { ok: false, why: "outside the viewport: " + JSON.stringify(box) + " in " + JSON.stringify(vp) };
  return { ok: true, box };
}

const WIDTHS = [{ width: 1280, height: 900 }, { width: 390, height: 844 }, { width: 430, height: 932 }];
for (const vp of WIDTHS) {
  const tag = `${vp.width}x${vp.height}`;
  const ctx = await browser.newContext({ viewport: vp, timezoneId: "America/New_York", deviceScaleFactor: 1 });
  const page = await ctx.newPage();
  const consoleErrors = [];
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|404/i.test(m.text())) consoleErrors.push(m.text()); });
  const shot = async (name) => page.screenshot({ path: path.join(SHOTS, `${tag}-${name}.png`), fullPage: false });

  // ── Talk: the link row is hidden, so the chrome has to carry the door ────
  await page.goto(origin + "/buzzy/talk", { waitUntil: "load" });
  await page.waitForSelector("#bzChrome", { timeout: 15000 });
  // The signed-in name is painted from a round trip; wait for it so the account
  // menu exists at all (no "Sign in" flash counts as the chrome lying).
  await page.waitForFunction(
    () => { const a = document.getElementById("accountLink"); return a && /QA Person/.test(a.textContent || ""); },
    undefined,
    { timeout: 15000 },
  );
  const hasHead = await page.evaluate(() => document.documentElement.classList.contains("bz-has-head"));
  check(`[${tag}] Talk is a page with the website's header`, hasHead, "html.bz-has-head missing");
  const navHidden = await page.evaluate(() => {
    const nav = document.getElementById("bzNav");
    if (!nav) return "missing";
    const cs = getComputedStyle(nav);
    return cs.display === "none" || nav.getBoundingClientRect().width < 1 ? "hidden" : "visible";
  });
  check(`[${tag}] …and the link row (with its More) is hidden there`, navHidden === "hidden", String(navHidden));

  // The account menu under the name.
  await page.click("#accountLink");
  const inMenu = page.locator("#bzChrome .account-menu a[href=\"/buzzy/planner\"]");
  const menuSeen = await onScreen(inMenu);
  check(`[${tag}] the account menu carries a visible Planner link`, menuSeen.ok, menuSeen.why || "");
  await shot("talk-account-menu");

  // The settings gear, where a thumb reaches on a phone.
  await page.click("#bzGear");
  await page.waitForSelector("#bzSettings:not([hidden])", { timeout: 5000 });
  const inGear = page.locator("#bzSettings a[href=\"/buzzy/planner\"]");
  const gearSeen = await onScreen(inGear);
  check(`[${tag}] the settings gear carries a visible Planner link`, gearSeen.ok, gearSeen.why || "");
  await shot("talk-gear");
  await page.keyboard.press("Escape").catch(() => {});

  // The link must lead to the Planner, and the Planner must be the page it says.
  const href = await page.locator("#bzChrome .account-menu a[href=\"/buzzy/planner\"]").getAttribute("href");
  check(`[${tag}] the entry points at /buzzy/planner`, href === "/buzzy/planner", String(href));
  await page.goto(origin + href, { waitUntil: "load" });
  const title = await page.title();
  check(`[${tag}] the Planner opens as the Planner`, /Planner/.test(title), title);

  // ── P3: the next run is the job's own clock, and it says so ──────────────
  await page.waitForSelector("ul#jobs > li", { timeout: 15000 });
  const rowText = (await page.locator("ul#jobs > li").first().innerText()).replace(/\s+/g, " ");
  // 2026-12-28T02:00Z is Monday 10:00 in Asia/Hong_Kong — and 21:00 (9:00 pm) the
  // evening before in the browser's forced America/New_York.
  check(`[${tag}] the job row renders`, /Monday invoices/.test(rowText), rowText.slice(0, 200));
  check(`[${tag}] the repeat clock is the job's (every Monday at 10:00 am)`, /Every week on Monday at 10:00 am/i.test(rowText), rowText.slice(0, 200));
  check(`[${tag}] "Next run" is 10:00 in the job's zone, not the browser's 9:00 pm`, /10:00\s*AM/i.test(rowText) && !/9:00\s*PM/i.test(rowText), rowText.slice(0, 300));
  const zoneNamed = /(HKT|GMT\+8|Hong_Kong)/i.test(rowText);
  check(`[${tag}] …and the zone is named beside it`, zoneNamed, rowText.slice(0, 300));
  await shot("planner");

  // One row, no horizontal overflow: the Planner must not grow the page sideways.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(`[${tag}] the Planner does not overflow horizontally`, overflow <= 1, "scrollWidth - innerWidth = " + overflow);
  check(`[${tag}] no console errors worth reporting`, consoleErrors.length === 0, consoleErrors.slice(0, 3).join(" | "));

  await ctx.close();
}

await browser.close().catch(() => {});
server.close();
console.log(`\n${failures === 0 ? "PASS" : "FAIL"}  ${checks - failures}/${checks} planner-entry checks`);
process.exit(failures === 0 ? 0 : 1);
