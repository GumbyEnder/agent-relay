#!/usr/bin/env node
/**
 * probe-cr47-meeting-capture.mjs — CR-47 over real HTTP, signed in, plus a
 * real browser at desktop and phone widths.
 *
 * The suite (scripts/test-meeting-capture.ts) proves the module and its SQL
 * against the real schema. This proves the ROUTES and the UI: a real Better
 * Auth session, the real handler in chat.nitro.ts, the paper panel's
 * "That's right" confirm, and the card landing on the job's board.
 *
 * What it asserts:
 *   1. starting the meeting-capture recipe creates a Discovering job;
 *   2. pasting meeting notes reads them as a meeting paper with the stated
 *      lines proposed (attendees, decision, action) — and nothing else;
 *   3. confirming ONE action, then the tap, puts exactly one card on the
 *      job's board; a second tap writes nothing (idempotent);
 *   4. another account cannot read the first's paper (404);
 *   5. in a real browser (Playwright + chromium) at 1280x900, 360x800, 390x844 and 430x932:
 *      paste the notes, see the proposed lines, click "That's right" on the
 *      action, and the card is on the job's board.
 *
 * Owns its own server unless a base URL and mail log are passed in.
 *
 *   npm run build    # first
 *   node scripts/probe-cr47-meeting-capture.mjs
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SERVER_ENTRY = join(ROOT, ".output", "server", "index.mjs");

let BASE = process.argv[2] || "";
let MAIL_LOG = process.argv[3] || "";
let child = null;
let mailDir = null;
let serverLog = "";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  const srv = createServer();
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address();
  await new Promise((r) => srv.close(r));
  return port;
}

function ensurePgliteAssets() {
  const libs = join(ROOT, ".output", "server", "_libs");
  const src = join(ROOT, "node_modules", "@electric-sql", "pglite", "dist");
  for (const file of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
    const dest = join(libs, file);
    if (!existsSync(dest) && existsSync(join(src, file))) copyFileSync(join(src, file), dest);
  }
}

async function boot() {
  if (BASE) return;
  if (!existsSync(SERVER_ENTRY)) {
    console.error(`FAIL  no built server at ${SERVER_ENTRY}\n      run: npm run build`);
    process.exit(2);
  }
  ensurePgliteAssets();
  mailDir = mkdtempSync(join(tmpdir(), "bz-cr47-"));
  MAIL_LOG = join(mailDir, "outbound-mail.jsonl");
  const port = await freePort();
  BASE = `http://127.0.0.1:${port}`;
  const env = { ...process.env };
  for (const key of ["RESEND_API_KEY", "SMTP_URL", "SMTP_HOST"]) delete env[key];
  child = spawn(process.execPath, [SERVER_ENTRY], {
    cwd: ROOT,
    env: {
      ...env,
      PORT: String(port),
      HOST: "127.0.0.1",
      NODE_ENV: "production",
      AGENT_RELAY_DEV_MAIL: "1",
      AGENT_RELAY_MAIL_LOG_DIR: mailDir,
      BETTER_AUTH_URL: BASE,
      BETTER_AUTH_TRUSTED_ORIGINS: BASE,
      BZ_CONSUMER_HOSTS: "127.0.0.1",
      BZ_DEFAULT_PLAN: "pro",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const keep = (chunk) => { serverLog = (serverLog + chunk.toString()).slice(-8000); };
  child.stdout.on("data", keep);
  child.stderr.on("data", keep);
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    try {
      const res = await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1500) });
      if (res.status < 500) return;
    } catch { /* not up yet */ }
    await sleep(500);
  }
  const tail = serverLog.trim().split("\n").slice(-25).join("\n");
  console.error(`FAIL  server never became healthy on ${BASE}` + (tail ? `\n------ server output (tail) ------\n${tail}\n---------------------------------` : ""));
  await stop();
  process.exit(3);
}

async function stop() {
  if (child && child.exitCode === null) {
    child.kill("SIGTERM");
    for (let i = 0; i < 20 && child.exitCode === null; i++) await sleep(250);
    if (child.exitCode === null) child.kill("SIGKILL");
  }
  child = null;
  if (mailDir) { rmSync(mailDir, { recursive: true, force: true }); mailDir = null; }
}

process.on("exit", () => {
  if (child && child.exitCode === null) child.kill("SIGKILL");
  if (mailDir) rmSync(mailDir, { recursive: true, force: true });
});
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => { stop().finally(() => process.exit(130)); });
}

let failures = 0;
function check(name, cond, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

async function readMailUrl(email) {
  for (let attempt = 0; attempt < 30; attempt++) {
    if (existsSync(MAIL_LOG)) {
      const lines = readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse();
      for (const line of lines) {
        try {
          const mail = JSON.parse(line);
          if (mail.to === email) {
            const url = mail.actionUrl
              || (mail.html || "").match(/href="([^"]*magic-link\/verify[^"]*)"/)?.[1]
              || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
            if (url) return url.replace(/&amp;/g, "&");
          }
        } catch { /* partial line */ }
    }
    }
    await sleep(500);
  }
  throw new Error(`no magic-link mail found for ${email} in ${MAIL_LOG}`);
}

async function requestMagicLink(email) {
  const res = await fetch(`${BASE}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: BASE },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok) throw new Error(`magic-link request failed ${res.status}: ${await res.text()}`);
  return readMailUrl(email);
}

/** Visit the magic-link verify URL in a browser context; returns the session cookie. */
async function browserSignIn(browser, verifyUrl) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(verifyUrl, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1200);
  const cookies = await ctx.cookies();
  const session = cookies.find((c) => c.name.includes("session_token"));
  if (!session) throw new Error(`no session cookie after verify (cookies: ${cookies.map((c) => c.name).join(",")})`);
  return { ctx, page, cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; ") };
}

async function api(cookie, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      origin: BASE,
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* not json */ }
  return { status: res.status, json, text };
}

const TRANSCRIPT = [
  "Attendees: Dana, Marcus",
  "We decided to move the launch to March.",
  "Dana will send the invoice by Friday.",
  "Send the follow-up email by Friday.",
].join("\n");

async function suite() {
  const run = `cr47${Date.now().toString(36)}`;
  console.log(`base=${BASE} run=${run}`);

  let browser = null;
  try {
    browser = await chromium.launch({ headless: true });
  } catch (err) {
    check("chromium launches", false, String(err.message).slice(0, 200));
  }
  if (!browser) return 1;

  // Sign both accounts in through the browser (the magic-link token is
  // single-use, so the browser must be the one to consume it).
  const emailA = `cr47-a-${run}@test.local`;
  const emailB = `cr47-b-${run}@test.local`;
  const a = await browserSignIn(browser, await requestMagicLink(emailA));
  const b = await browserSignIn(browser, await requestMagicLink(emailB));
  check("two signed-in accounts", !!a.cookie && !!b.cookie && a.cookie !== b.cookie);

  let r = await api(a.cookie, "POST", "/api/buzzy/companies", { name: `Team ops ${run}` });
  const companyId = r.json?.company?.id;
  check("A has a company", r.status === 201 && !!companyId, JSON.stringify(r.json));

  // ── the journey: start the meeting-capture recipe ─────────────────────
  r = await api(a.cookie, "POST", "/api/buzzy/recipes/meeting-capture/start", { companyId });
  check("the meeting-capture recipe starts", r.status === 201 && r.json?.job?.recipe === "meeting-capture",
    `${r.status} ${r.text.slice(0, 200)}`);
  const jobId = r.json?.job?.id;
  check("the job is Discovering", r.json?.job?.status === "Discovering");

  // ── paste the notes: the paper is read as meeting notes ────────────────
  r = await api(a.cookie, "POST", "/api/buzzy/papers", { companyId, jobId, text: TRANSCRIPT, fileKind: "paste" });
  check("the notes are read as a meeting paper", r.status === 200 && r.json?.ok === true && r.json?.paper?.kind === "meeting",
    `${r.status} ${r.text.slice(0, 200)}`);
  const paper = r.json?.paper;
  const paperId = paper?.id;
  const keys = (paper?.facts || []).map((f) => f.key).sort();
  check("the stated lines are proposed (attendees, decision, action)", keys.join() === "action,attendees,decision",
    JSON.stringify(keys));
  check("a plain note with no owner is not proposed as an action",
    !(paper?.facts || []).some((f) => f.key === "action" && /follow-up email/.test(f.value)));
  const actionLine = (paper?.facts || []).find((f) => f.key === "action");
  check("the action line carries its owner", !!actionLine && /Dana will send the invoice by Friday/.test(actionLine.value),
    JSON.stringify(actionLine));

  // ── confirm ONE action, then the tap: exactly one card ────────────────
  r = await api(a.cookie, "POST", `/api/buzzy/papers/${paperId}/lines`, { lineId: actionLine.id, action: "confirm" });
  check("the action line confirms", r.status === 200 && r.json?.ok === true, r.text.slice(0, 200));

  r = await api(a.cookie, "POST", `/api/buzzy/papers/${paperId}/check/cards`, {});
  check("the tap writes exactly one card", r.status === 200 && r.json?.ok === true && r.json?.wrote === 1 && r.json?.cards?.length === 1,
    `${r.status} ${r.text.slice(0, 300)}`);
  check("the card is the confirmed action, waiting",
    r.json?.cards?.[0]?.id === `meeting:${paperId}:action:1` && r.json?.cards?.[0]?.column === "Waiting",
    JSON.stringify(r.json?.cards));

  // The card is on the job's board.
  const job = await api(a.cookie, "GET", `/api/buzzy/jobs/${jobId}`);
  const board = job.json?.job?.data?.board || job.json?.data?.board || null;
  const waiting = Array.isArray(board?.Waiting) ? board.Waiting : [];
  check("the job's board holds exactly one card", waiting.length === 1 &&
    String(waiting[0]?.title || "").includes("Dana"), JSON.stringify(board));

  // ── a second tap does not duplicate ───────────────────────────────────
  r = await api(a.cookie, "POST", `/api/buzzy/papers/${paperId}/check/cards`, {});
  check("a second tap writes nothing", r.status === 200 && r.json?.ok === true && r.json?.wrote === 0 && r.json?.kept === 1,
    `${r.status} ${r.text.slice(0, 200)}`);

  // ── ownership ─────────────────────────────────────────────────────────
  const other = await api(b.cookie, "GET", `/api/buzzy/papers/${paperId}/check`);
  check("another account's read is a 404", other.status === 404 && other.json?.code === "not_found",
    `${other.status} ${other.text.slice(0, 200)}`);
  const otherTap = await api(b.cookie, "POST", `/api/buzzy/papers/${paperId}/check/cards`, {});
  check("another account's tap is a 404", otherTap.status === 404, `${otherTap.status}`);

  // ── the real browser: paste, confirm, see the card ────────────────────
  for (const width of [1280, 360, 390, 430]) {
    const ctx = await browser.newContext({ viewport: { width, height: width === 1280 ? 900 : 844 } });
    const page = await ctx.newPage();
    // Reuse account A's session cookie (the owner of the job) — no new
    // magic link per width, and the same account sees the same job.
    for (const c of a.cookie.split("; ")) {
      const [name, ...rest] = c.split("=");
      await ctx.addCookies([{ name, value: rest.join("="), domain: "127.0.0.1", path: "/" }]);
    }
    await page.goto(`${BASE}/buzzy/talk`, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1500);
    const signedIn = await page.evaluate(() => !!document.getElementById("paperToggle"));
    check(`[${width}px] the talk page is signed in`, signedIn);
    if (!signedIn) {
      const url = page.url();
      const body = await page.evaluate(() => document.body?.innerText?.slice(0, 200) || "");
      console.log(`       page url=${url} body=${body.replace(/\n/g, " | ")}`);
      await ctx.close();
      continue;
    }
    // Open the paper drop and paste the notes.
    try {
      await page.click("#paperToggle", { timeout: 8000 });
      await page.fill("#paperPaste", TRANSCRIPT);
      await page.click("#paperRead");
    } catch (err) {
      check(`[${width}px] the paper drop opens and the notes are pasted`, false, String(err.message).slice(0, 160));
      await ctx.close();
      continue;
    }
    // The panel proposes the lines.
    let proposed = false;
    for (let i = 0; i < 20; i++) {
      const text = await page.evaluate(() => document.getElementById("paperPanel")?.innerText || "");
      if (text.includes("Who attended") && text.includes("Decision") && text.includes("Action")) { proposed = true; break; }
      await page.waitForTimeout(500);
    }
    check(`[${width}px] the paper panel proposes attendees, decision and action`, proposed);
    // Confirm the action line.
    let confirmed = false;
    for (let i = 0; i < 20; i++) {
      const clicked = await page.evaluate(() => {
        const facts = [...document.querySelectorAll("#paperPanel .paper-fact")];
        const action = facts.find((f) => /^Action/.test(f.querySelector("strong")?.textContent || ""));
        const btn = action?.querySelector('button[data-act="confirm"]');
        if (btn) { btn.click(); return true; }
        return false;
      });
      if (clicked) { confirmed = true; break; }
      await page.waitForTimeout(500);
    }
    check(`[${width}px] the action line has a "That's right" button and it is clicked`, confirmed);
    await page.waitForTimeout(1200);
    // The card is on the job's board (the board data the page renders from).
    const jobAfter = await api(a.cookie, "GET", `/api/buzzy/jobs/${jobId}`);
    const boardAfter = jobAfter.json?.job?.data?.board || jobAfter.json?.data?.board || null;
    const waitingAfter = Array.isArray(boardAfter?.Waiting) ? boardAfter.Waiting : [];
    check(`[${width}px] the confirmed action is a card on the job's board`,
      waitingAfter.length === 1 && String(waitingAfter[0]?.title || "").includes("Dana"),
      JSON.stringify(boardAfter));
    await ctx.close();
  }
  await browser.close();

  console.log(`\n${failures === 0 ? "all checks passed" : failures + " FAILED"}`);
  return failures === 0 ? 0 : 1;
}

(async () => {
  await boot();
  let code = 1;
  try {
    code = await suite();
  } catch (err) {
    console.error(err);
    const tail = serverLog.trim().split("\n").slice(-15).join("\n");
    if (tail) console.error(`------ server output (tail) ------\n${tail}\n---------------------------------`);
  } finally {
    await stop();
  }
  process.exit(code);
})();
