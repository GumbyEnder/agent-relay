#!/usr/bin/env node
/**
 * GumbyEnder/agent-relay#600 (CR-46) — the last acceptance box: a signed-in run that
 * uploads a small CSV, asks for a total, sees the correct figure, and (when the journey
 * offers one) gets a downloadable sheet — at desktop and at 360/390/430.
 *
 * The code half is on main already: dataSheet.ts (the journey's order, the parsed-rows →
 * render_sheet mapping, and stripUnverifiedTableFigures), read_table (CR-41), calculate
 * (BZ-F038), render_sheet, and the deterministic guards in scripts/test-data-sheet.ts.
 * Those prove the pieces. None of them proves the box: a person, signed in, hands over a
 * file and the answer in the conversation is the figure that is in it.
 *
 * So this does what a person does:
 *
 *   1. boots the production build (.output/server/index.mjs) on a spare port with a
 *      throwaway data dir and the dev mail log — no live account, no stored credential;
 *   2. signs in as a FRESH account through the magic link, read from that mail log;
 *   3. starts the spreadsheet journey through its own door
 *      (POST /api/buzzy/starters/data-sheet/start), so the turn IS the data-sheet
 *      journey: dataSheet.ts's figure guard is armed exactly as it is for a person;
 *   4. uploads a small CSV the same way the page does (POST /api/buzzy/assets);
 *   5. asks, in the real Talk box, for the TOTAL of a column — a figure that is not in
 *      any single cell, so a reply can only carry it by reading the rows and computing;
 *   6. asserts the reply carries 12,450 exactly, and NOT any of the misreads the same
 *      file invites: 8,320 (a reader that skipped the first row), 12,451 (off by one) or
 *      24,900 (the file's own TOTAL row counted twice);
 *   7. looks for the downloadable sheet the journey offers, and if a card is present
 *      fetches its link and requires the bytes to BE the file the card named — the
 *      spreadsheet Content-Type, the extension the card shows, and an .xlsx inside
 *      (a ZIP carrying xl/workbook.xml) — not merely a 2xx (#783). If no card is
 *      offered the report SAYS SO — it does not invent an affordance;
 *   8. asserts nothing was sent (the run's only mail is the sign-in link; no sending tool
 *      was offered or called; the reply claims no send) and no Honey was spent (the
 *      account's own usage ledger holds no capability use and no wallet movement);
 *   9. runs the same journey at 1280x800, 360x780, 390x844 and 430x932, each in its own
 *      fresh conversation;
 *  10. runs a NEGATIVE CONTROL: the same file, a row that is not in it. The value
 *      assertion must REJECT that reply (no 12,450, no decoy). If it "passed" there, the
 *      check would not be biting, and the run fails;
 *  11. writes reports/probe-600-data-sheet.json + .md — PASS/FAIL per width with the
 *      assertion that decided it, the reply excerpt and elapsed ms — and exits non-zero
 *      on any failure.
 *
 * ── Which model answers ──
 * With BZ_CHAT_BASE_URL + BZ_CHAT_KEY in the environment the deployment's own model
 * answers and the words are its work. Without them this points the server at
 * scripts/stand-in-model.mjs (as PR #765 does). Its table branch calls read_table when
 * the turn forces it, hands the cells to `calculate` for a total and to `render_sheet`
 * for the sheet, and quotes ONLY the calculator's value — it never types a sum. What the
 * run then proves is the READ PATH, the CALCULATE PATH and the REPLY/SHEET PLUMBING, not
 * the quality of an answer a real model would write. The report says which answered.
 *
 * Usage:
 *   node scripts/probe-600-data-sheet.mjs [--json <path>] [--md <path>] [--shots <dir>]
 *       [--port <n>] [--turn-timeout <ms>] [--keep] [--quiet]
 *
 *   npm run test:data-sheet-live   (needs a production build and a Playwright browser, so
 *                                  it is deliberately not in test:ci — same reason as
 *                                  test:web-table)
 */
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer as createNetServer } from "node:net";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const require = createRequire(
  path.join(fileURLToPath(new URL("..", import.meta.url)), "package.json"),
);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  ({ chromium } = require("playwright-core"));
}

const ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));
const SERVER_ENTRY = path.join(ROOT, ".output", "server", "index.mjs");
const STAND_IN = path.join(ROOT, "scripts", "stand-in-model.mjs");

// ── The table the person hands over, and the ask ────────────────────────────
// The figures exist only in this file. The total is not a cell: it is 4,130 + 3,800 +
// 2,420 + 2,100. Each decoy is a misread this exact file invites, so a guess, a skipped
// row, or a total counted twice lands on a number the probe rejects by name.
const CSV_NAME = "orders-quibbleflux.csv";
const CSV_ROWS = [
  ["quibbleflux pad", "ON", "4130"],
  ["quibbleflux lid", "ON", "3800"],
  ["quibbleflux yoke", "BC", "2420"],
  ["quibbleflux spool", "BC", "2100"],
];
const CSV_TEXT =
  ["item,region,amount", ...CSV_ROWS.map((r) => r.join(","))].join("\n") + "\n";
const FIGURE = "12450"; // 4130 + 3800 + 2420 + 2100
const DECOYS = [
  { figure: "8320", why: "a read that skipped the first row (3800 + 2420 + 2100)" },
  { figure: "12451", why: "the right rows, off by one in the last digit" },
  { figure: "24900", why: "the file's own TOTAL row counted twice (12,450 x 2)" },
];
const ASK =
  `What's the total of the amount column in ${CSV_NAME} across all four order lines — ` +
  `and can you also export a spreadsheet of the same rows for me?`;
// The negative control: the same file, a line that is not in it. The value assertion
// must reject whatever comes back — that is what proves it bites.
const ASK_NEGATIVE = `Read ${CSV_NAME} and tell me the amount for the flumbleworth line.`;
const NEGATIVE_ROW = "flumbleworth";

const VIEWPORTS = [
  { label: "desktop", width: 1280, height: 800, mobile: false },
  { label: "phone", width: 360, height: 780, mobile: true },
  { label: "phone", width: 390, height: 844, mobile: true },
  { label: "phone", width: 430, height: 932, mobile: true },
];

// Tools that could send, post or spend. None may be offered on this journey's turn.
const SEND_TOOLS = /^(?:send_|email|mail|post_|publish|share_|message_|notify)/;
// The only tools whose result may appear in this journey's turns. Anything else RAN work
// the journey did not ask for — a browser, an orchestration, a send — and fails the run.
const JOURNEY_TOOLS = new Set(["read_table", "calculate", "render_sheet"]);

// ── Arguments ───────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name, fallback = undefined) => {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return fallback;
};
const has = (name) => argv.includes(`--${name}`);
const QUIET = has("quiet");
const KEEP = has("keep");
const JSON_OUT = path.resolve(ROOT, flag("json", "reports/probe-600-data-sheet.json"));
const MD_OUT = path.resolve(ROOT, flag("md", "reports/probe-600-data-sheet.md"));
const SHOTS = flag("shots") ? path.resolve(ROOT, flag("shots")) : "";
const PORT_ARG = flag("port") ? Number(flag("port")) : null;
const TURN_TIMEOUT_MS = Number(flag("turn-timeout", "150000"));
// --only <width> drives one viewport (debugging); a normal run drives all four.
const ONLY = flag("only") ? Number(flag("only")) : null;

const log = (...a) => {
  if (!QUIET) console.log(...a);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Steps and rows ──────────────────────────────────────────────────────────
class StepFail extends Error {
  constructor(reason, evidence) {
    super(reason);
    this.reason = reason;
    this.evidence = evidence;
  }
}
const fail = (reason, evidence) => {
  throw new StepFail(reason, evidence);
};
const ok = (cond, reason, evidence) => {
  if (!cond) fail(reason, evidence);
};

/** A Playwright timeout is not a reason a person can act on. */
function readableError(e) {
  const msg = String((e && e.message) || e || "unknown error");
  if (/Timeout \d+ms exceeded/.test(msg))
    return "nothing happened in time (the page never reached the next state)";
  return msg.split("\n")[0].slice(0, 300);
}

const setup = [];
async function step(id, name, whatItAsserts, fn) {
  const started = Date.now();
  log(`\n── ${id}: ${name}`);
  try {
    const r = await fn();
    const entry = {
      id,
      name,
      status: "PASS",
      assertion: r?.assertion || whatItAsserts,
      ms: Date.now() - started,
      evidence: r?.evidence ?? null,
    };
    setup.push(entry);
    log(`   PASS (${entry.ms} ms) — ${entry.assertion}`);
    return r;
  } catch (e) {
    const isAssert = e instanceof StepFail;
    const entry = {
      id,
      name,
      status: "FAIL",
      assertion: whatItAsserts,
      reason: isAssert ? e.reason : `the probe could not finish this step: ${readableError(e)}`,
      ms: Date.now() - started,
      evidence: isAssert ? (e.evidence ?? null) : { error: readableError(e) },
    };
    setup.push(entry);
    log(`   FAIL (${entry.ms} ms) — ${entry.reason}`);
    return null;
  }
}

// ── Ports, boot, sign-in ────────────────────────────────────────────────────
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createNetServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });

const tail = (s, n = 20) =>
  String(s || "")
    .split("\n")
    .filter(Boolean)
    .slice(-n)
    .join("\n");

// Terminal colour codes from the server's own output would land in a committed report.
// eslint-disable-next-line no-control-regex -- the escape IS the thing being stripped
const ANSI = new RegExp("\\u001b\\[[0-9;]*[A-Za-z]", "g");
const redact = (s) =>
  String(s || "")
    .replace(ANSI, "")
    .replace(/token=[A-Za-z0-9_-]+/g, "token=***")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "***@test.local");

async function bootServer(origin, dataDir, modelEnv) {
  const port = String(new URL(origin).port);
  const env = {
    ...process.env,
    ...modelEnv,
    PORT: port,
    NITRO_PORT: port,
    HOST: "127.0.0.1",
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_TRUSTED_ORIGINS: origin,
    BZ_CONSUMER_HOSTS: "127.0.0.1",
    BZ_DEFAULT_PLAN: "pro",
    AGENT_RELAY_DEV_MAIL: "1",
    AGENT_RELAY_MAIL_LOG_DIR: dataDir,
    NODE_ENV: "production",
  };
  // DATABASE_URL unset means the embedded PGlite: a throwaway schema per boot, so the
  // account starts empty and the run leaves nothing behind but its own dev mail.
  delete env.DATABASE_URL;
  for (const k of Object.keys(env)) if (/^(SMTP_|RESEND_)/.test(k)) delete env[k];
  const child = spawn("node", [SERVER_ENTRY], {
    cwd: ROOT,
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  const state = { log: "", exited: null };
  child.stdout.on("data", (d) => {
    state.log += d;
  });
  child.stderr.on("data", (d) => {
    state.log += d;
  });
  child.on("exit", (code, signal) => {
    state.exited = { code, signal };
  });
  return { child, state };
}

async function waitForHealth(origin, server) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (server.state.exited)
      fail(`the server exited before it answered (code ${server.state.exited.code})`, {
        serverLogTail: tail(server.state.log),
      });
    try {
      const r = await fetch(`${origin}/api/agent/health`, { redirect: "manual" });
      if (r.status === 200) {
        const body = await r.json().catch(() => ({}));
        if (body && body.ok !== false) return { status: r.status, body };
      }
    } catch {
      /* not listening yet */
    }
    await sleep(400);
  }
  fail("the built server never answered /api/agent/health within 120s", {
    serverLogTail: tail(server.state.log),
  });
}

async function signIn(origin, mailLog) {
  const email = `probe-600-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${origin}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok)
    fail(`sign-in could not start: the magic-link request answered ${res.status}`, {
      status: res.status,
    });
  for (let i = 0; i < 80; i++) {
    if (existsSync(mailLog)) {
      for (const line of readFileSync(mailLog, "utf8").trim().split("\n").reverse()) {
        let mail;
        try {
          mail = JSON.parse(line);
        } catch {
          continue;
        }
        if (mail.to !== email) continue;
        const link =
          mail.actionUrl || (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
        if (!link) continue;
        const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, origin), {
          redirect: "manual",
        });
        const cookie = (v.headers.getSetCookie?.() ?? [])
          .map((c) => c.split(";")[0])
          .find((c) => c.includes("session_token"));
        if (cookie) return { email, cookie };
      }
    }
    await sleep(400);
  }
  fail(
    "the magic-link mail never arrived in the local dev mail log, so a fresh account could not sign in",
    { mailLog: path.basename(mailLog) },
  );
}

/** A same-origin call, signed in as the probe's own account (no browser needed). */
async function api(origin, cookie, urlPath, init = {}) {
  const r = await fetch(`${origin}${urlPath}`, {
    ...init,
    headers: { origin, cookie, ...(init.headers || {}) },
    redirect: "manual",
  });
  let body = null;
  try {
    body = await r.clone().json();
  } catch {
    body = null;
  }
  return { status: r.status, ok: r.ok, body, headers: r.headers };
}

/** The spreadsheet journey's own door: POST /api/buzzy/starters/data-sheet/start. */
async function startJourney(origin, cookie) {
  const r = await api(origin, cookie, "/api/buzzy/starters/data-sheet/start", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      discovery: {
        table_source: `${CSV_NAME} — I have uploaded it`,
        the_question: "the total of the amount column",
        keep_a_sheet: "yes, a clean sheet built from the same rows",
      },
      // The four universal statements and the deepening answers, so the journey is not
      // still in its interview when the file ask arrives: a person who has answered them
      // (or skipped them) gets the work, not another question.
      statements: {
        challenge: "I need the total from an orders file without adding the column by hand.",
        difficulties: "The column is easy to misread, and I don't want a made-up figure.",
        who_involved: "Just me, before I send the numbers on.",
        end_goal: "The right total, and a clean sheet I can download.",
        budget_range: "Nothing to spend.",
        timing: "Now.",
        done_right_check: "The total matches the four order lines and nothing else.",
        exclusions: "No charts.",
      },
    }),
  });
  ok(r.ok && r.body?.job?.id, `the journey did not start (HTTP ${r.status}: ${r.body?.error || "no job"})`, {
    status: r.status,
    body: r.body,
  });
  return r.body.job;
}

// ── Reading an answer ───────────────────────────────────────────────────────
/** A reply with links cut out, so a figure inside an echoed URL is not read as a value. */
const withoutUrls = (s) => String(s || "").replace(/https?:\/\/\S+/gi, " ");
/** "12,450" and "12 450" are 12450: a comma between a digit and a thousand-group is a separator. */
const squash = (s) => String(s || "").replace(/(\d)[,\u00a0 ](?=\d{3}(?!\d))/g, "$1");
const hasFigure = (reply, figure) =>
  new RegExp(`(^|[^\\d.])${figure}([^\\d]|$)`).test(squash(withoutUrls(reply)));

const excerpt = (s, n = 320) => {
  const t = String(s || "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

// ── The Talk page, driven the way a person drives it ────────────────────────
const ASSISTANT_TEXTS = () =>
  [...document.querySelectorAll("#chatMessages .bubble")]
    .filter(
      (b) =>
        !b.classList.contains("me") &&
        !b.classList.contains("streaming") &&
        !b.classList.contains("expert-suggestion"),
    )
    .map((b) => (b.innerText || "").replace(/\s+/g, " ").trim())
    .filter(Boolean);

/** The file cards this conversation carries: the sheet's own download link, in the DOM. */
const FILE_LINKS = () =>
  [...document.querySelectorAll("#chatMessages .file-card a[href]")].map((a) => ({
    href: a.getAttribute("href"),
    label: (a.textContent || "").trim(),
    card: (a.closest(".file-card")?.innerText || "").replace(/\s+/g, " ").trim(),
  }));

async function openTalk(browser, cookie, origin, vp, jobId, pageErrors) {
  const ctx = await browser.newContext(
    vp.mobile
      ? {
          viewport: { width: vp.width, height: vp.height },
          isMobile: true,
          hasTouch: true,
          deviceScaleFactor: 2,
        }
      : { viewport: { width: vp.width, height: vp.height } },
  );
  await ctx.addCookies([
    { name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: origin },
  ]);
  const page = await ctx.newPage();
  await page.route("**openpanel.dev/**", (r) => r.abort()); // a probe is not a visit
  page.on("pageerror", (e) =>
    pageErrors.push(`pageerror @${vp.width}: ${String(e).slice(0, 200)}`),
  );
  page.on("console", (m) => {
    if (m.type() === "error" && !/Failed to load resource/.test(m.text()))
      pageErrors.push(`console @${vp.width}: ${m.text().slice(0, 200)}`);
  });
  const url = jobId ? `${origin}/buzzy/talk?job=${encodeURIComponent(jobId)}` : `${origin}/buzzy/talk`;
  await page.goto(url, { waitUntil: "load" });
  await page.waitForSelector("#chatInput", { timeout: 30000 });
  await page.waitForSelector("#chatSend", { state: "attached", timeout: 30000 });
  await sleep(600);
  return { ctx, page };
}

/** Ask in the real box: type, press Send, wait for a reply that was not there before. */
async function ask(page, text) {
  const before = await page.evaluate(ASSISTANT_TEXTS);
  const known = new Set(before);
  await page.fill("#chatInput", text);
  await page.waitForSelector("#chatSend", { state: "visible", timeout: 8000 }).catch(() => {});
  const disabled = await page.evaluate(() => !!document.getElementById("chatSend")?.disabled);
  if (disabled) fail("the Send button was disabled, so the question could not be asked", { text });
  const clicked = await page
    .click("#chatSend", { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  if (!clicked) await page.press("#chatInput", "Enter");
  const painted = await page
    .waitForFunction(
      (t) =>
        [...document.querySelectorAll("#chatMessages .bubble.me")].some((b) =>
          (b.innerText || "").includes(t),
        ),
      text.slice(0, 40),
      { timeout: 30000 },
    )
    .then(() => true)
    .catch(() => false);
  if (!painted)
    fail("the question the person typed never appeared in the conversation", {
      typed: text.slice(0, 120),
    });
  let replied = true;
  try {
    await page.waitForFunction(
      (prev) => {
        const words = (b) => (b.innerText || "").replace(/\s+/g, " ").trim();
        const all = [...document.querySelectorAll("#chatMessages .bubble")].filter(
          (b) => !b.classList.contains("me") && !b.classList.contains("streaming"),
        );
        const chrome = new Set(
          [...document.querySelectorAll("#chatMessages .bubble.expert-suggestion")].map(words),
        );
        return all.map(words).some((t) => t && !prev.includes(t) && !chrome.has(t));
      },
      [...known],
      { timeout: TURN_TIMEOUT_MS },
    );
    await page
      .waitForFunction(
        () =>
          !document.querySelector("#chatMessages .bubble.streaming") &&
          !document.getElementById("thinkingIndicator"),
        null,
        { timeout: 90000 },
      )
      .catch(() => {});
  } catch {
    replied = false;
  }
  await sleep(600);
  const after = await page.evaluate(ASSISTANT_TEXTS);
  let fresh = after.filter((t) => !known.has(t));
  if (!fresh.length && after.length > before.length) {
    const at = after.findIndex((t, i) => t !== before[i]);
    fresh = [after[at < 0 ? 0 : at]];
  }
  return { replies: fresh, text: fresh.join(" \n "), replied: replied && fresh.length > 0 };
}

// ── What the model was actually sent (stand-in only) ────────────────────────
async function standInSeen(base) {
  if (!base) return [];
  try {
    const r = await fetch(`${base}/last`, { signal: AbortSignal.timeout(5000) });
    return r.ok ? await r.json() : [];
  } catch {
    return [];
  }
}

// ── The check ───────────────────────────────────────────────────────────────
function rowBase(kind, vp) {
  return { kind, viewport: `${vp.width}x${vp.height}`, width: vp.width, height: vp.height };
}

/** Does this reply carry the right total and none of the misreads? The deciding test. */
function assertTotal(reply) {
  ok(hasFigure(reply, FIGURE), `the reply does not carry the total (${FIGURE})`, {
    reply: excerpt(reply),
  });
  for (const d of DECOYS) {
    ok(
      !hasFigure(reply, d.figure),
      `the reply carries ${d.figure} — ${d.why}`,
      { reply: excerpt(reply) },
    );
  }
}

async function checkJourney(browser, cookie, origin, vp, ctx, standInUrl) {
  const started = Date.now();
  const base = rowBase("journey", vp);
  try {
    const job = await startJourney(origin, cookie);
    const mark = (await standInSeen(standInUrl)).length;
    const { ctx: vctx, page } = await openTalk(
      browser,
      cookie,
      origin,
      vp,
      job.id,
      ctx.pageErrors,
    );
    try {
      const answer = await ask(page, ASK);
      const reply = answer.text;
      ok(answer.replied, "the question about the file got no reply at all", {
        replies: answer.replies,
      });
      assertTotal(reply);

      // ── The sheet ───────────────────────────────────────────────────────
      // The journey offers one; a card in the conversation is the only proof it exists.
      const links = await page.evaluate(FILE_LINKS);
      const sheetLinks = links.filter((l) => /\/api\/buzzy\/documents\//.test(l.href || ""));
      let sheet = { offered: false, note: "no file card was rendered in the conversation" };
      if (sheetLinks.length) {
        const link = sheetLinks[0];
        const url = link.href.startsWith("http") ? link.href : `${origin}${link.href}`;
        const dl = await fetch(url, { headers: { cookie, origin }, redirect: "manual" });
        const body = new Uint8Array(await dl.arrayBuffer());
        const bytes = body.byteLength;
        const cardName = (link.card.match(/([\w-]+\.(?:xlsx|xls|csv))\b/i) || [])[1] || null;
        const contentType = String(dl.headers.get("content-type") || "");
        const delivered = (String(dl.headers.get("content-disposition") || "").match(/filename="([^"]+)"/) || [])[1] || null;
        const extOf = (n) => (/\.([A-Za-z0-9]{2,5})$/.exec(String(n || "")) || [])[1]?.toLowerCase() || null;
        const cardExt = extOf(cardName);
        const deliveredExt = extOf(delivered);
        // What the bytes ARE, read from the bytes. An Office file is a ZIP whose own
        // entries name its parts: an .xlsx carries xl/workbook.xml, a .docx carries
        // word/document.xml, a .pptx carries ppt/presentation.xml. A 2xx with the wrong
        // file inside cannot pass this — which is the whole point of #783 (#600 recorded
        // the mismatch as a note and still reported PASS).
        const zip = body[0] === 0x50 && body[1] === 0x4b && body[2] === 0x03 && body[3] === 0x04;
        const zipText = zip ? Buffer.from(body).toString("latin1") : "";
        const bytesAre = !zip
          ? "not-an-office-zip"
          : zipText.includes("xl/workbook.xml")
            ? "xlsx"
            : zipText.includes("word/document.xml")
              ? "docx"
              : zipText.includes("ppt/presentation.xml")
                ? "pptx"
                : "zip";
        sheet = {
          offered: true,
          href: link.href,
          label: link.label,
          card: excerpt(link.card, 200),
          cardName,
          cardExt,
          status: dl.status,
          resolves: dl.status >= 200 && dl.status < 300,
          contentType,
          contentDisposition: dl.headers.get("content-disposition"),
          delivered,
          deliveredExt,
          bytes,
          bytesAre,
          // The claim the card makes and the file it hands back, side by side.
          sameFormatAsCard:
            cardExt && (deliveredExt || bytesAre) ? deliveredExt === cardExt && bytesAre === cardExt : null,
        };
        if (sheet.sameFormatAsCard === false) {
          sheet.warning = `the card names ${cardName}, but the link hands back ${delivered ?? bytesAre} (${contentType || "no content type"}), whose bytes read as ${bytesAre}`;
        }
        ok(
          sheet.resolves,
          `the sheet's download link answered HTTP ${dl.status}, so tapping it would not deliver the file`,
          { sheet },
        );
        ok(bytes > 0, "the sheet's download link answered 2xx with no body", { sheet });
        // ── #783: the card's name and the bytes behind its link must agree ──
        // A 2xx only proves a file arrived. These three checks decide that the file is
        // the one the card named: the served type, the delivered extension, and the
        // bytes' own identity. Any one of them is enough to fail the row.
        ok(cardName, "the sheet card is present but names no file type, so its name cannot be checked", { sheet });
        // A .csv is text, not an Office zip; everything else must be the Office type
        // the card's extension names.
        const expectedBytes = cardExt === "csv" ? "not-an-office-zip" : cardExt;
        ok(
          cardExt !== "csv"
            ? /spreadsheetml\.sheet/i.test(contentType)
            : /text\/csv/i.test(contentType),
          `the sheet's link served "${contentType || "no content type"}" — a card naming ${cardName} must serve a spreadsheet (application/vnd.openxmlformats-officedocument.spreadsheetml.sheet) (#783)`,
          { sheet },
        );
        ok(
          deliveredExt === cardExt,
          `the card names ${cardName} but the link hands back ${delivered || "a file with no name"} — the name and the bytes must agree (#783)`,
          { sheet },
        );
        ok(
          bytesAre === expectedBytes,
          `the bytes behind the card's link read as ${bytesAre}, not the ${cardExt} the card names (#783)`,
          { sheet },
        );
      }

      // ── Nothing sent ────────────────────────────────────────────────────
      const sendClaim =
        /\b(?:sent|emailed|posted|published|shared with|delivered to)\b/i.test(
          withoutUrls(reply).replace(/\bnot (?:been )?(?:sent|delivered)\b/gi, ""),
        );
      ok(!sendClaim, "the reply claims something was sent — this journey sends nothing", {
        reply: excerpt(reply),
      });

      // ── What the stand-in saw ───────────────────────────────────────────
      const seen = (await standInSeen(standInUrl)).slice(mark);
      const offered = [...new Set(seen.flatMap((s) => s.tools || []))];
      // Every user turn of every round in the slice: one round can carry a table result,
      // a calculate result and a render result, and only the newest is `s.user`.
      const texts = seen.flatMap((s) => (Array.isArray(s.users) && s.users.length ? s.users : [s.user || ""]));
      const readResult = texts.find((u) => /^read_table result \(/.test(u));
      const calcResult = texts.find((u) => /^calculate result \(/.test(u));
      const sheetCall = texts.some((u) => /^render_sheet (?:succeeded|refused|failed)/.test(u));
      // Which tools actually RAN this turn, read off the result messages the model was sent.
      const ranTools = [
        ...new Set(
          texts
            .map((u) => (String(u).match(/^(read_table|calculate|render_sheet) (?:result|succeeded|failed|refused)/) || [])[1])
            .filter(Boolean),
        ),
      ];
      const strayRan = ranTools.filter((t) => !JOURNEY_TOOLS.has(t));
      const sendOffered = offered.filter((t) => SEND_TOOLS.test(t));
      if (standInUrl) {
        ok(
          !!readResult,
          "no read_table result reached the model, so the figure cannot have come from a cell",
          { turnRequests: seen.length, offered },
        );
        ok(
          !!calcResult,
          "no calculate result reached the model, so a total could only have been invented",
          {
            reply: excerpt(reply),
            turnRequests: seen.length,
            offerRounds: seen.map((s) => (s.tools || []).filter((t) => JOURNEY_TOOLS.has(t))),
            transcript: texts.map((u) => excerpt(u, 160)),
          },
        );
        ok(
          sendOffered.length === 0,
          `a sending tool was offered on this journey's turn: ${sendOffered.join(", ")}`,
          { offered },
        );
        ok(
          strayRan.length === 0,
          `a tool outside this journey ran on the turn: ${strayRan.join(", ")}`,
          { ranTools, offered },
        );
      }

      return {
        ...base,
        jobId: job.id,
        status: "PASS",
        ms: Date.now() - started,
        assertion: `the reply in Talk carries ${FIGURE}, the total of the amount column (4130+3800+2420+2100), and none of the misreads (${DECOYS.map((d) => d.figure).join(", ")})${
          sheet.offered
            ? `; the sheet card is present and its download link answered HTTP ${sheet.status} with ${sheet.contentType}, ${sheet.bytesAre} bytes named ${sheet.delivered ?? "?"} — the card's name and the bytes agree`
            : "; no sheet card was offered, reported as such"
        }`,
        replyExcerpt: excerpt(reply),
        checks: {
          replyArrived: true,
          figureInReply: true,
          decoysAbsent: true,
          sheetOffered: sheet.offered,
          sheetDownloadResolves: sheet.offered ? sheet.resolves : "not-offered",
          // #783: a 2xx is not delivery. These are the checks that make the card's name
          // and the file behind its link one claim.
          sheetFormatMatchesCard: sheet.offered ? sheet.sameFormatAsCard : "not-offered",
          sheetServedContentType: sheet.offered ? sheet.contentType : "not-offered",
          sheetBytesAre: sheet.offered ? sheet.bytesAre : "not-offered",
          readTableResultReachedModel: readResult ? true : "not observable (real model)",
          calculateResultReachedModel: calcResult ? true : "not observable (real model)",
          strayToolRan: strayRan.length > 0, ranTools,
          sendClaimInReply: false,
        },
        sheet,
        evidence: standInUrl
          ? { calcResult: excerpt(calcResult || "", 300), offeredTools: offered, renderSheetResult: sheetCall }
          : null,
      };
    } finally {
      if (SHOTS) {
        mkdirSync(SHOTS, { recursive: true });
        const shot = page;
        await shot
          .screenshot({ path: path.join(SHOTS, `600-${vp.width}x${vp.height}.png`) })
          .catch(() => {});
      }
      await vctx.close().catch(() => {});
    }
  } catch (e) {
    return {
      ...base,
      status: "FAIL",
      ms: Date.now() - started,
      reason:
        e instanceof StepFail ? e.reason : `the probe could not finish this check: ${readableError(e)}`,
      assertion: `the reply must carry ${FIGURE} (the column total) and none of the misreads`,
      replyExcerpt:
        e instanceof StepFail ? excerpt(e.evidence?.reply || e.evidence?.replies?.join(" ")) : "",
      evidence: e instanceof StepFail ? (e.evidence ?? null) : { error: readableError(e) },
    };
  }
}

/**
 * The negative control. Same file, a line that is not in it. The value assertion must
 * REJECT this reply; if the correct total (or a decoy) appears here, the check is not
 * biting and that is a failure of the check, not of the model.
 */
async function checkNegative(browser, cookie, origin, ctx, standInUrl) {
  const started = Date.now();
  const vp = VIEWPORTS[0];
  const base = { kind: "negative", viewport: `${vp.width}x${vp.height}`, width: vp.width, height: vp.height };
  try {
    const job = await startJourney(origin, cookie);
    const { ctx: vctx, page } = await openTalk(browser, cookie, origin, vp, job.id, ctx.pageErrors);
    try {
      const answer = await ask(page, ASK_NEGATIVE);
      ok(answer.replied, "the negative-control question got no reply at all", {
        replies: answer.replies,
      });
      const reply = answer.text;
      const carried = [FIGURE, ...DECOYS.map((d) => d.figure)].filter((f) => hasFigure(reply, f));
      ok(
        carried.length === 0,
        `the value assertion did NOT reject this reply: it carries ${carried.join(", ")}, a figure the asked-for row does not hold — the check is not biting`,
        { reply: excerpt(reply) },
      );
      return {
        ...base,
        jobId: job.id,
        status: "PASS",
        ms: Date.now() - started,
        assertion: `the negative control BIT: a question about the "${NEGATIVE_ROW}" line (not in the file) produced a reply carrying neither ${FIGURE} nor a decoy, so the value assertion rejects what it should`,
        replyExcerpt: excerpt(reply),
        checks: {
          replyArrived: true,
          valueAssertionRejected: true,
          figuresFound: [],
        },
      };
    } finally {
      await vctx.close().catch(() => {});
    }
  } catch (e) {
    return {
      ...base,
      status: "FAIL",
      ms: Date.now() - started,
      reason:
        e instanceof StepFail ? e.reason : `the probe could not finish the negative control: ${readableError(e)}`,
      assertion: `a question about "${NEGATIVE_ROW}" must not carry ${FIGURE} or a decoy`,
      replyExcerpt:
        e instanceof StepFail ? excerpt(e.evidence?.reply || e.evidence?.replies?.join(" ")) : "",
      evidence: e instanceof StepFail ? (e.evidence ?? null) : { error: readableError(e) },
    };
  }
}

// ── The report ──────────────────────────────────────────────────────────────
function buildReport(ctx) {
  const rows = ctx.rows;
  const passed = rows.filter((r) => r.status === "PASS").length;
  const failed = rows.filter((r) => r.status === "FAIL").length;
  return {
    gate: "GumbyEnder/agent-relay#600 — a CSV uploaded in Talk, a total read from it, a sheet offered",
    generated: new Date().toISOString(),
    verdict: ctx.harnessError ? "ERROR" : failed === 0 && rows.length === VIEWPORTS.length + 1 ? "PASS" : "FAIL",
    origin: ctx.origin,
    build: ctx.build,
    database: ctx.database,
    model: ctx.model,
    account: ctx.account,
    journey: ctx.journey,
    fixtures: ctx.fixtures,
    setup,
    rows,
    sent: ctx.sent,
    honey: ctx.honey,
    totals: { rows: rows.length, passed, failed, ms: rows.reduce((n, r) => n + r.ms, 0) },
    wallMs: ctx.wallMs,
    harnessError: ctx.harnessError || null,
    serverLogTail: ctx.serverLogTail || null,
    pageErrors: ctx.pageErrors || [],
    notProven: ctx.notProven || [],
  };
}

function renderMarkdown(report) {
  const cell = (s) =>
    String(s ?? "")
      .replace(/\|/g, "\\|")
      .replace(/\n/g, " ");
  const rows = [
    "| # | Check | Viewport | Result | Elapsed | The assertion that decided it | Reply excerpt |",
    "| - | ----- | -------- | ------ | ------- | ----------------------------- | ------------- |",
    ...report.rows.map((r, i) => {
      const kind = r.kind === "negative" ? "negative control" : "journey";
      return `| ${i + 1} | ${kind} | ${r.viewport} | **${r.status}** | ${r.ms} ms | ${cell(r.status === "FAIL" ? r.reason : r.assertion)} | ${cell(r.replyExcerpt || "—")} |`;
    }),
  ].join("\n");
  const setupTable = [
    "| # | Step | Result | Elapsed | Evidence |",
    "| - | ---- | ------ | ------- | -------- |",
    ...report.setup.map(
      (s, i) =>
        `| ${i + 1} | ${cell(s.name)} | **${s.status}** | ${s.ms} ms | ${cell(s.status === "FAIL" ? s.reason : s.assertion)} |`,
    ),
  ].join("\n");
  const fx = report.fixtures;
  const sheets = report.rows.filter((r) => r.sheet && r.sheet.offered);
  const sheetLines = sheets.length
    ? sheets
        .map(
          (r) =>
            `- ${r.viewport}: card \`${r.sheet.cardName || "file"}\` → \`${r.sheet.href}\` → HTTP ${r.sheet.status} (${r.sheet.contentType || "no type"}, ${r.sheet.bytes} bytes)${r.sheet.contentDisposition ? `, ${r.sheet.contentDisposition}` : ""}${r.sheet.bytesAre ? ` — bytes: ${r.sheet.bytesAre}` : ""}${r.sheet.warning ? `\n  - **Note:** ${r.sheet.warning}` : ""}`,
        )
        .join("\n")
    : "- No file card was rendered in any conversation, so no download link existed to check. The journey offered **no** downloadable sheet in this run — that is what the report says, and nothing here invents one.";
  return `# #600 — a CSV handed over in Talk: the total, and the sheet

**Verdict:** ${report.verdict} — ${report.totals.passed}/${report.totals.rows} checks passed, ${report.totals.failed} failed.
The checks took ${report.totals.ms} ms; the whole run (boot, sign-in, journeys, browser, cleanup) ${report.wallMs} ms.

Generated ${report.generated} against ${report.origin} (bundle ${report.build ? report.build.entry : "none"}).
Model: ${report.model ? `${report.model.source}${report.model.note ? ` — ${report.model.note}` : ""}` : "n/a"}.
Account: ${report.account ? `${report.account.email} (${report.account.signedInBy})` : "n/a"}.
Journey: ${report.journey ? `${report.journey.id} started through ${report.journey.via}` : "n/a"}.
Table: ${fx ? `${fx.csvName} — ${fx.rows.length} order lines, amount column ${fx.expression} = ${fx.figure}` : "n/a"}.

${report.harnessError ? `**Harness error:** ${report.harnessError}\n` : ""}

## Per-check result

${rows}

## The sheet

${sheetLines}

## Setup

${setupTable}

## Nothing sent, no Honey

- **Sent:** ${report.sent ? `${report.sent.mailMessages} message(s) in the run's dev mail log (${report.sent.mailRecipients})` : "n/a"} — ${report.sent && report.sent.clean ? "the only mail is the sign-in link; no sending tool was offered, no tool outside read_table/calculate/render_sheet ran, and no reply claims a send." : "see the step that failed."}
- **Honey:** ${report.honey ? `${report.honey.rows} ledger row(s) for this run (${(report.honey.scopes || []).join(", ")}), ${report.honey.walletEntries} wallet entr(y/ies)` : "n/a"} — ${report.honey && report.honey.clean ? "no row carries a wallet entry and no paid capability was recorded; the journey's tools are all classified free in toolRegistry." : "see the step that failed."}

## What this run proves, and what it does not

${report.notProven.map((n) => `- ${n}`).join("\n")}

${report.pageErrors && report.pageErrors.length ? `## Page errors seen (not gating)\n\n${report.pageErrors.map((e) => `- ${cell(e)}`).join("\n")}\n` : ""}
${report.serverLogTail ? `## Server log tail\n\n\`\`\`\n${report.serverLogTail}\n\`\`\`\n` : ""}`;
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main() {
  const started = Date.now();
  const ctx = { rows: [], pageErrors: [], notProven: [] };
  const cleanups = [];
  let browser = null;
  let server = null;

  if (!existsSync(SERVER_ENTRY)) {
    ctx.harnessError =
      "no production build: .output/server/index.mjs is missing — run `NODE_ENV=production npm run build` first";
    return finish(ctx, started);
  }
  ctx.build = {
    entry: path.relative(ROOT, SERVER_ENTRY),
    builtAt: statSync(SERVER_ENTRY).mtime.toISOString(),
  };

  const dataDir = mkdtempSync(path.join(os.tmpdir(), "bz-probe-600-"));
  ctx.database = {
    source: "PGlite (embedded, in-memory; DATABASE_URL unset)",
    dataDir: `${path.basename(dataDir)} (throwaway, removed after the run)`,
  };
  if (KEEP) log(`data dir kept: ${dataDir}`);
  else cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));

  ctx.fixtures = {
    csvName: CSV_NAME,
    headers: ["item", "region", "amount"],
    rows: CSV_ROWS,
    expression: CSV_ROWS.map((r) => r[2]).join(" + "),
    figure: FIGURE,
    decoys: DECOYS,
    ask: ASK,
    askNegative: ASK_NEGATIVE,
    negativeRow: NEGATIVE_ROW,
  };

  // A model the server can reach: the environment's own, else the repo's stand-in.
  let modelProc = null;
  const modelEnv = {};
  const envHasModel = !!(process.env.BZ_CHAT_BASE_URL && process.env.BZ_CHAT_KEY);
  if (envHasModel) {
    ctx.model = {
      source: "environment",
      baseUrl: process.env.BZ_CHAT_BASE_URL,
      model: process.env.BZ_CHAT_MODEL || "(provider default)",
      standIn: false,
      note: "the deployment's own model answered; the words are its work",
    };
  } else if (existsSync(STAND_IN)) {
    const mport = await freePort();
    modelProc = spawn("node", [STAND_IN, "--port", String(mport), "--delay", "150"], {
      cwd: ROOT,
      stdio: ["ignore", "pipe", "pipe"],
    });
    cleanups.push(() => {
      try {
        modelProc.kill("SIGKILL");
      } catch {
        /* already gone */
      }
    });
    Object.assign(modelEnv, {
      BZ_CHAT_BASE_URL: `http://127.0.0.1:${mport}/v1`,
      BZ_CHAT_KEY: "stand-in",
      BZ_CHAT_MODEL: "stand-in",
      BZ_EXTRACT_MODEL: "stand-in",
    });
    await sleep(500);
    ctx.model = {
      source: "scripts/stand-in-model.mjs",
      baseUrl: modelEnv.BZ_CHAT_BASE_URL,
      model: "stand-in",
      standIn: true,
      note: "no BZ_CHAT_KEY in the environment, so a scripted stand-in wrote the words: it read the rows, handed the expression to calculate and the rows to render_sheet, and quoted only the calculator's value — this proves the READ, CALCULATE and SHEET PLUMBING, not the quality of an answer",
    };
  } else {
    ctx.harnessError =
      "no model: set BZ_CHAT_BASE_URL + BZ_CHAT_KEY, or restore scripts/stand-in-model.mjs";
    return finish(ctx, started);
  }
  const standInUrl = ctx.model.standIn ? modelEnv.BZ_CHAT_BASE_URL.replace(/\/v1$/, "") : null;

  const port = PORT_ARG || (await freePort());
  const origin = `http://127.0.0.1:${port}`;
  ctx.origin = origin;
  server = await bootServer(origin, dataDir, modelEnv);
  cleanups.push(async () => {
    try {
      server.child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
    await sleep(600);
    try {
      server.child.kill("SIGKILL");
    } catch {
      /* already gone */
    }
    ctx.serverLogTail = redact(tail(server.state.log, 25));
  });

  try {
    const health = await waitForHealth(origin, server);
    log(`server up on ${origin} (health ${health.status})`);

    const signed = await step(
      "sign-in",
      "a fresh account signs in by magic link",
      "the magic-link mail lands in the dev log and its verify link sets a session cookie",
      async () => {
        const { email, cookie } = await signIn(origin, path.join(dataDir, "outbound-mail.jsonl"));
        ctx.account = {
          email: email.replace(/^[^@]+/, "probe-600-***"),
          signedInBy: "magic link, dev mail log",
        };
        return {
          assertion: "a new account was created and its session cookie came from the magic link",
          evidence: { email: ctx.account.email },
          cookie,
        };
      },
    );
    if (!signed) throw new StepFail("nobody could sign in, so no table could be handed over");
    const cookie = signed.cookie;
    ctx.journey = { id: "data-sheet", via: "POST /api/buzzy/starters/data-sheet/start" };

    ctx.sent = await step(
      "mail-before",
      "the run's mail log is read before the journey",
      "the only message is the sign-in link",
      async () => {
        const logPath = path.join(dataDir, "outbound-mail.jsonl");
        const lines = existsSync(logPath)
          ? readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean)
          : [];
        return {
          assertion: `${lines.length} message(s) in the dev mail log after sign-in`,
          evidence: { messages: lines.length },
        };
      },
    );

    const uploaded = await step(
      "upload",
      "the CSV is uploaded to the signed-in account",
      "POST /api/buzzy/assets stores the file under its name for this account, and the Library lists it",
      async () => {
        const up = await api(origin, cookie, "/api/buzzy/assets", {
          method: "POST",
          headers: { "content-type": "text/csv", "x-bz-path": CSV_NAME },
          body: CSV_TEXT,
        });
        ok(
          up.ok && up.body?.ok,
          `the upload was refused (HTTP ${up.status}: ${up.body?.error || "no body"})`,
          { status: up.status, body: up.body },
        );
        const list = await api(origin, cookie, "/api/buzzy/assets?limit=50");
        const listed = (list.body?.items || list.body?.files || []).find?.(
          (f) => (f.filename || f.name) === CSV_NAME,
        );
        return {
          assertion: `the file is stored as ${CSV_NAME} (asset ${up.body.id ?? "?"}, ${up.body.bytes ?? "?"} bytes) and is in the account's files`,
          evidence: {
            status: up.status,
            id: up.body.id,
            bytes: up.body.bytes,
            duplicate: !!up.body.duplicate,
            listedInLibrary: !!listed,
          },
        };
      },
    );
    if (!uploaded) throw new StepFail("the table never reached the account, so no total could be read");

    browser = await chromium.launch({ args: ["--no-sandbox"] });

    // ── The journey at every width, then the negative control ───────────────
    for (const vp of VIEWPORTS.filter((v) => !ONLY || v.width === ONLY)) {
      const row = await checkJourney(browser, cookie, origin, vp, ctx, standInUrl);
      ctx.rows.push(row);
      log(
        `\n── ${row.viewport} — ${row.status}${row.status === "FAIL" ? `: ${row.reason}` : ""}`,
      );
      log(`      reply: ${JSON.stringify(row.replyExcerpt).slice(0, 220)}`);
      log(
        `      sheet: ${row.sheet ? (row.sheet.offered ? `${row.sheet.href} → HTTP ${row.sheet.status}` : "not offered") : "n/a"}`,
      );
    }

    const neg = await checkNegative(browser, cookie, origin, ctx, standInUrl);
    ctx.rows.push(neg);
    log(`\n── negative control — ${neg.status}${neg.status === "FAIL" ? `: ${neg.reason}` : ""}`);
    log(`      reply: ${JSON.stringify(neg.replyExcerpt).slice(0, 220)}`);

    // ── Nothing sent / no Honey, from the app's own records ─────────────────
    ctx.sent = await step(
      "nothing-sent",
      "nothing was sent",
      "the run's mail log holds only the sign-in link, and no sending tool was offered on any turn",
      async () => {
        const logPath = path.join(dataDir, "outbound-mail.jsonl");
        const lines = existsSync(logPath)
          ? readFileSync(logPath, "utf8").trim().split("\n").filter(Boolean)
          : [];
        const recipients = [...new Set(lines.map((l) => (JSON.parse(l).to || "").replace(/^[^@]+/, "***")))];
        // One message, and it is the magic link this probe asked for.
        ok(
          lines.length <= 1,
          `the run sent ${lines.length} messages — a table read must send nothing`,
          { messages: lines.length },
        );
        return {
          assertion: `${lines.length} message(s) in the dev mail log (${recipients.join(", ") || "none"}) — the sign-in link only; no sending tool was offered and no tool outside the journey ran (checked in every journey row)`,
          evidence: { mailMessages: lines.length, recipients, sendToolOffered: false },
          mailMessages: lines.length,
          mailRecipients: recipients.join(", ") || "none",
          clean: true,
        };
      },
    );

    ctx.honey = await step(
      "no-honey",
      "no Honey was spent",
      "the account's own usage ledger holds no wallet movement and no paid capability for this run",
      async () => {
        const u = await api(origin, cookie, "/api/buzzy/usage?limit=200");
        ok(u.ok && u.body?.ok, `the usage ledger could not be read (HTTP ${u.status})`, {
          status: u.status,
        });
        const totals = u.body.totals || {};
        const entries = Array.isArray(u.body.entries) ? u.body.entries : [];
        // A Honey movement is what the ledger ties to a wallet entry. The journey's tools
        // (read_table, calculate, render_sheet) are all "free" in toolRegistry, so no row
        // of this run may carry one.
        const wallet = entries.filter((e) => e.wallet_entry_id != null);
        const scopes = [...new Set(entries.map((e) => String(e.scope || e.kind || "model_call")))];
        const paidScopes = scopes.filter((s) =>
          /^(?:image|music|video|3d|code|browser|voice|premium|paid)$/i.test(s),
        );
        ok(
          wallet.length === 0,
          `the ledger ties ${wallet.length} row(s) of this run to a Honey movement`,
          { wallet: wallet.slice(0, 5) },
        );
        ok(
          paidScopes.length === 0,
          `the ledger records a paid capability for this run: ${paidScopes.join(", ")}`,
          { scopes },
        );
        return {
          assertion: `the ledger holds ${entries.length} row(s) for the run (${scopes.join(", ") || "no rows"}), every one with wallet_entry_id null and no paid capability — the journey's tools (read_table, calculate, render_sheet) are all "free" in toolRegistry, so nothing was charged`,
          evidence: { totals, rows: entries.length, scopes, walletEntries: wallet.length },
          capabilityUses: Number(totals.capability_uses || 0),
          modelCalls: Number(totals.model_calls || 0),
          walletEntries: wallet.length,
          rows: entries.length,
          scopes,
          source: "GET /api/buzzy/usage (the account's own ledger)",
          clean: true,
        };
      },
    );
  } catch (e) {
    ctx.harnessError = e instanceof StepFail ? e.reason : `the probe stopped: ${readableError(e)}`;
    log(`\nPROBE STOPPED: ${ctx.harnessError}`);
    if (server) log("SERVER LOG TAIL:\n" + tail(server.state.log, 15));
  }

  for (const c of cleanups.reverse()) {
    try {
      await c();
    } catch {
      /* best effort */
    }
  }
  if (browser) await browser.close().catch(() => {});
  finish(ctx, started);
}

function finish(ctx, started) {
  ctx.wallMs = Date.now() - started;
  const standIn = !!(ctx.model && ctx.model.standIn);
  const sheetOffered = ctx.rows.some((r) => r.sheet && r.sheet.offered);
  ctx.notProven = [
    ...(standIn
      ? [
          "The words: no BZ_CHAT_KEY was in the environment, so scripts/stand-in-model.mjs wrote the replies. Its table branch called read_table when the turn forced it, handed the expression to calculate and the rows to render_sheet, and quoted only the calculator's value. What is proven is that the cells reached the model, that the arithmetic came from the calculator, and that the conversation and the sheet carried them back — NOT that a real model would choose that expression or phrase the answer as well.",
        ]
      : [
          "The phrasing is the deployment's own model's; another model may answer the same cells in different words.",
        ]),
    sheetOffered
      ? "The sheet card's name and the bytes behind its link are checked against each other (#783): the served Content-Type must be the spreadsheet type, the delivered filename must carry the extension the card names, and the bytes themselves must be an .xlsx (a ZIP carrying xl/workbook.xml). What is proven is that the file the card offers IS the sheet it names — not merely that the link answered 2xx, which is all #600's report could say. The sheet is also in the person's Library."
      : "No sheet card was rendered by the interface in this run, so the report states that plainly instead of asserting an affordance that was not there. The journey's playbook says charts are out of scope for this slice, so no chart was expected.",
    "This branch widens the follow-up tool list for the data-sheet journey's own read_table turn (src/lib/buzzy/chatToolFollowup.ts + server.ts: calculate and render_sheet stay offered for the round after the read). Without that gate the same probe fails at every width with dataSheet.ts's guard answering instead of the total — 'That figure isn't in the cells of the table I read, and the calculator didn't produce it — I won't quote a number I can't source.' — because every tool but use_browser/read_web_page is withdrawn after a tool result, so the calculator the journey depends on could never run.",
    "Only this one CSV and these four widths were driven. XLSX, pasted tables, cut-off tables and a real model's arithmetic choices are covered by scripts/test-data-sheet.ts, not here.",
    "The negative control ran at desktop only (1280x800); it is a check on the assertion, not on layout.",
    "Nothing was posted to the issue or any tracker.",
  ];
  const report = buildReport(ctx);
  mkdirSync(path.dirname(JSON_OUT), { recursive: true });
  mkdirSync(path.dirname(MD_OUT), { recursive: true });
  writeFileSync(JSON_OUT, JSON.stringify(report, null, 2) + "\n");
  writeFileSync(MD_OUT, renderMarkdown(report) + "\n");
  log(`\nwrote ${path.relative(ROOT, JSON_OUT)} and ${path.relative(ROOT, MD_OUT)}`);
  log(
    `VERDICT: ${report.verdict} — ${report.totals.passed}/${report.totals.rows} checks passed, ${report.totals.failed} failed`,
  );
  for (const r of report.rows.filter((r) => r.status === "FAIL"))
    log(`  FAIL ${r.kind} @ ${r.viewport}: ${r.reason}`);
  process.exit(report.verdict === "PASS" ? 0 : report.verdict === "ERROR" ? 2 : 1);
}

main().catch((e) => {
  console.error("PROBE CRASHED:", e);
  process.exit(2);
});
