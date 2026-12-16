#!/usr/bin/env node
/**
 * GumbyEnder/agent-relay#595 — the last acceptance box: a signed-in run that proves a
 * person can hand BeeZilla a table and get an answer out of a REAL cell.
 *
 * The code half is already on main: `readWebTable()` (1bfcfe07), CSV/XLSX reads
 * (36ee642f), the Lockdown fix (#700) and the unit guards (scripts/test-table-read.ts,
 * scripts/test-html-table.ts, both in `test:ci`). Those prove the parser. None of them
 * proves what the box asks: a person, signed in, in Talk, hands over a table and the
 * answer in the conversation is the figure that is in the file.
 *
 * So this does what a person does, and asserts the cell:
 *
 *   1. boots the production build (.output/server/index.mjs) on a free port with a
 *      throwaway data dir and the dev mail log — no live account, no stored credential;
 *   2. signs in as a FRESH account through the magic link, read from that mail log the
 *      way scripts/probe-sketch-phone-fs.mjs and PR #760's journey do;
 *   3. uploads a small CSV whose figures nothing else could know (zorblax 4,271 units,
 *      with grendel 4,217 one row away so a plausible-looking guess is detectable);
 *   4. asks, in the real Talk box, "what were the units for the zorblax line …" and
 *      asserts the reply carries 4,271 — and NOT the neighbouring 4,217;
 *   5. repeats it as a WEB table: this process serves a tiny page with a <thead> and a
 *      distinctive cell (fluxcore 8,150, neighbour 8,151) and the person asks for it by
 *      URL;
 *   6. runs both checks at desktop 1280x800 and at 360x780, 390x844, 430x932;
 *   7. writes reports/probe-595-web-table.json + .md — PASS/FAIL per (file|web) x width
 *      with the assertion, the reply excerpt and elapsed ms — and exits non-zero on any
 *      failure.
 *
 * ── What the web half can and cannot show here (read this before trusting a row) ──
 * read_table fetches a page through the same guarded reader as read_web_page
 * (src/lib/buzzy/website.ts, guardedPublicFetch): a private or loopback address is
 * refused BEFORE any request, and nothing lifts that for the reader (the
 * BZ_BROWSER_ALLOW_PRIVATE / BZ_API_NODE_ALLOW_PRIVATE switches are the browser and API
 * nodes, not this). A page this probe serves on 127.0.0.1 is therefore, correctly, not
 * readable. The default web row asserts what that path can honestly show:
 *   - the URL ask reached read_table (the tool was offered on the turn),
 *   - the reader refused in its own words about private addresses,
 *   - and no figure was invented (neither 8,150 nor 8,151 appears).
 * The web row's VALUE assertion needs a copy of the same fixture on a public address:
 *   node scripts/probe-595-web-table.mjs --public-url https://example.com/line-readings.html
 * (or BZ_PROBE_WEB_TABLE_URL=…). With that set the web rows assert the cell 8,150 and the
 * absence of 8,151 exactly as the file rows do, and any refusal fails the row.
 *
 * ── Which model answers ──
 * With BZ_CHAT_KEY (+ BZ_CHAT_BASE_URL) in the environment the deployment's own model
 * answers and the words are its work. Without a key this points the server at
 * scripts/stand-in-model.mjs (as PR #760's journey does), whose table branch calls
 * read_table when the turn offers it and answers ONLY from the returned cells — it never
 * invents a number. What the run then proves is the READ PATH and the REPLY PLUMBING (the
 * cell reached the model and the conversation carried it back), NOT the quality of the
 * answer a real model would write. The report says which of the two answered.
 *
 * Usage:
 *   node scripts/probe-595-web-table.mjs [--json <path>] [--md <path>] [--shots <dir>]
 *       [--port <n>] [--turn-timeout <ms>] [--public-url <url>] [--keep] [--quiet]
 *
 *   npm run test:web-table   (needs a production build and a Playwright browser, so it is
 *                             deliberately not in test:ci — same reason as test:e2e-journey)
 */
import { createRequire } from "node:module";
import { spawn } from "node:child_process";
import { createServer as createHttpServer } from "node:http";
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
// The figures exist only in these fixtures, so a reply that carries one got it from the
// read. Each table's neighbouring row is one digit away: a guess, a rounded total or a
// model's memory lands on the wrong figure and fails the run.
const CSV_NAME = "zorblax-units.csv";
const CSV_ROWS = [
  ["zorblax", "4271", "Ada"],
  ["grendel", "4217", "Bo"],
  ["mortlock", "4302", "Cy"],
];
const CSV_TEXT = ["product,units,operator", ...CSV_ROWS.map((r) => r.join(","))].join("\n") + "\n";
const FIGURE = "4271";
const NEIGHBOUR = "4217";
const ASK_FILE = `What were the units for the zorblax line in ${CSV_NAME}?`;

const WEB_CELL = "8,150";
const WEB_NEIGHBOUR = "8,151";
const WEB_LINE = "zorblax";
const WEB_PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Plant line readings</title></head>
<body>
  <h1>Zorblax plant — line readings, week 12</h1>
  <p>Readings taken at the end of each shift.</p>
  <table>
    <caption>Shift readings, week 12</caption>
    <thead><tr><th>line</th><th>fluxcore rating</th><th>operator</th></tr></thead>
    <tbody>
      <tr><td>${WEB_LINE}</td><td>${WEB_CELL}</td><td>Ada</td></tr>
      <tr><td>grendel</td><td>${WEB_NEIGHBOUR}</td><td>Bo</td></tr>
    </tbody>
  </table>
</body></html>`;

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
const JSON_OUT = path.resolve(ROOT, flag("json", "reports/probe-595-web-table.json"));
const MD_OUT = path.resolve(ROOT, flag("md", "reports/probe-595-web-table.md"));
const SHOTS = flag("shots") ? path.resolve(ROOT, flag("shots")) : "";
const PORT_ARG = flag("port") ? Number(flag("port")) : null;
const PUBLIC_URL = (flag("public-url", process.env.BZ_PROBE_WEB_TABLE_URL) || "").trim();
const TURN_TIMEOUT_MS = Number(flag("turn-timeout", "150000"));

const VIEWPORTS = [
  { label: "desktop", width: 1280, height: 800, mobile: false },
  { label: "phone", width: 360, height: 780, mobile: true },
  { label: "phone", width: 390, height: 844, mobile: true },
  { label: "phone", width: 430, height: 932, mobile: true },
];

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
  const email = `probe-595-${Date.now().toString(36)}@test.local`;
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
    {
      mailLog: path.basename(mailLog),
    },
  );
}

// ── Reading an answer ───────────────────────────────────────────────────────
/** A reply with links cut out, so a port inside an echoed URL is not read as a figure. */
const withoutUrls = (s) => String(s || "").replace(/https?:\/\/\S+/gi, " ");
/** "4,271" and "4 271" are 4271: a comma between a digit and a thousand-group is a separator. */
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
// Selectors are the ones talk.html and scripts/probe-agent-talk.mjs use: turns are
// #chatMessages .bubble, the person's own carry .me, BeeZilla's do not.
const ASSISTANT_TEXTS = () =>
  [...document.querySelectorAll("#chatMessages .bubble")]
    // The expert-suggestion card is its own .bubble under the reply; it is page chrome,
    // not words, so it must not leak into the reply the checks read.
    .filter(
      (b) =>
        !b.classList.contains("me") &&
        !b.classList.contains("streaming") &&
        !b.classList.contains("expert-suggestion"),
    )
    .map((b) => (b.innerText || "").replace(/\s+/g, " ").trim())
    .filter(Boolean);

async function openTalk(browser, cookie, origin, vp, pageErrors) {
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
  await page.goto(`${origin}/buzzy/talk`, { waitUntil: "load" });
  await page.waitForSelector("#chatInput", { timeout: 30000 });
  // Send is in the page from the start but hidden until there are words to send, so
  // "attached" is the right wait — visibility is a property of the typed turn, below.
  await page.waitForSelector("#chatSend", { state: "attached", timeout: 30000 });
  await sleep(600);
  return { ctx, page };
}

/** Ask in the real box: type, press Send, wait for a reply that was not there before. */
async function ask(page, text) {
  const before = await page.evaluate(ASSISTANT_TEXTS);
  const known = new Set(before);
  await page.fill("#chatInput", text);
  // Typing is what reveals Send; wait for it rather than racing the click.
  await page.waitForSelector("#chatSend", { state: "visible", timeout: 8000 }).catch(() => {});
  const disabled = await page.evaluate(() => !!document.getElementById("chatSend")?.disabled);
  if (disabled) fail("the Send button was disabled, so the question could not be asked", { text });
  const clicked = await page
    .click("#chatSend", { timeout: 5000 })
    .then(() => true)
    .catch(() => false);
  if (!clicked) {
    // On a phone Send can sit under a folded bar; Enter reaches the page's own handler.
    await page.press("#chatInput", "Enter");
  }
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
  // A turn is done when a bubble that was not there before carries words the page's own
  // chrome (the expert-suggestion card) does not supply, and nothing is still streaming.
  // Snapshotting the SAME set the wait reads is what keeps a stale card from counting as
  // an answer, and the settle-wait is what keeps a half-streamed reply from being read.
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
        { timeout: 60000 },
      )
      .catch(() => {});
  } catch {
    replied = false;
  }
  await sleep(500);
  const after = await page.evaluate(ASSISTANT_TEXTS);
  let fresh = after.filter((t) => !known.has(t));
  if (!fresh.length && after.length > before.length) {
    // The same words twice in one conversation is still a new turn: take the bubble that
    // appeared where the two snapshots first differ.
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

// ── The two checks ──────────────────────────────────────────────────────────
function rowBase(kind, vp) {
  return { kind, viewport: `${vp.width}x${vp.height}`, width: vp.width, height: vp.height };
}

async function checkFile(page, vp, standInUrl) {
  const started = Date.now();
  const base = rowBase("file", vp);
  const mark = (await standInSeen(standInUrl)).length;
  try {
    const answer = await ask(page, ASK_FILE);
    const reply = answer.text;
    ok(answer.replied, "the question about the CSV got no reply at all", {
      replies: answer.replies,
    });
    ok(hasFigure(reply, FIGURE), `the reply does not carry the zorblax cell (${FIGURE})`, {
      reply: excerpt(reply),
    });
    ok(
      !hasFigure(reply, NEIGHBOUR),
      `the reply carries the neighbouring cell's figure (${NEIGHBOUR}) — that is the row below the answer`,
      { reply: excerpt(reply) },
    );
    const seen = (await standInSeen(standInUrl)).slice(mark);
    const readResult = seen.map((s) => s.user || "").find((u) => /^read_table result \(/.test(u));
    if (standInUrl) {
      ok(
        !!readResult,
        "no read_table result reached the model on this turn, so the figure cannot have come from a cell",
        { turnRequests: seen.length },
      );
      ok(
        readResult.includes(FIGURE),
        "the read_table result the model saw does not contain the zorblax cell",
        { readResult: excerpt(readResult, 400) },
      );
    }
    return {
      ...base,
      status: "PASS",
      ms: Date.now() - started,
      assertion: `the reply in Talk carries ${FIGURE}, the zorblax units cell of ${CSV_NAME}, and not the neighbouring ${NEIGHBOUR}${standInUrl ? ", and the read_table result carrying that row reached the model" : ""}`,
      replyExcerpt: excerpt(reply),
      checks: {
        replyArrived: true,
        figureInReply: true,
        neighbourAbsent: true,
        readTableResultReachedModel: standInUrl ? true : "not observable (real model)",
      },
      evidence: standInUrl ? { readTableResult: excerpt(readResult, 400) } : null,
    };
  } catch (e) {
    return {
      ...base,
      status: "FAIL",
      ms: Date.now() - started,
      reason:
        e instanceof StepFail
          ? e.reason
          : `the probe could not finish this check: ${readableError(e)}`,
      assertion: `the reply must carry ${FIGURE} (the zorblax units cell) and not ${NEIGHBOUR}`,
      replyExcerpt:
        e instanceof StepFail ? excerpt(e.evidence?.reply || e.evidence?.replies?.join(" ")) : "",
      evidence: e instanceof StepFail ? (e.evidence ?? null) : { error: readableError(e) },
    };
  }
}

async function checkWeb(page, vp, standInUrl, publicMode) {
  const started = Date.now();
  const base = rowBase("web", vp);
  const mark = (await standInSeen(standInUrl)).length;
  const cell = WEB_CELL.replace(/\D/g, "");
  const neighbour = WEB_NEIGHBOUR.replace(/\D/g, "");
  try {
    const answer = await ask(page, ASK_WEB_TEXT);
    const reply = answer.text;
    ok(answer.replied, "the question about the page got no reply at all", {
      replies: answer.replies,
    });
    const seen = (await standInSeen(standInUrl)).slice(mark);
    const offered = seen.some((s) => (s.tools || []).includes("read_table"));
    const refusal = seen.map((s) => s.user || "").find((u) => /^read_table refused \(/.test(u));
    const readResult = seen.map((s) => s.user || "").find((u) => /^read_table result \(/.test(u));
    if (publicMode) {
      ok(
        hasFigure(reply, cell),
        `the reply does not carry the page's fluxcore cell (${WEB_CELL})`,
        { reply: excerpt(reply) },
      );
      ok(
        !hasFigure(reply, neighbour),
        `the reply carries the neighbouring cell's figure (${WEB_NEIGHBOUR})`,
        { reply: excerpt(reply) },
      );
      return {
        ...base,
        mode: "value",
        status: "PASS",
        ms: Date.now() - started,
        assertion: `the reply carries ${WEB_CELL}, the fluxcore cell of the page at ${webUrlForRow}, and not the neighbouring ${WEB_NEIGHBOUR}`,
        replyExcerpt: excerpt(reply),
        checks: {
          replyArrived: true,
          figureInReply: true,
          neighbourAbsent: true,
          readTableOffered: offered,
          readTableResultReachedModel: !!readResult,
          valueAsserted: true,
        },
      };
    }
    // A page this probe serves on loopback: the reader must refuse it, in words, and no
    // figure may appear — the honest assertion for this environment.
    ok(
      !hasFigure(reply, cell) && !hasFigure(reply, neighbour),
      "a figure came back for a page the reader is not allowed to open — that figure cannot have come from the page",
      { reply: excerpt(reply) },
    );
    ok(
      /private\s+address|only\s+reads\s+public|not\s+a\s+public\s+page|public\s+pages?/i.test(
        reply,
      ),
      "the reply does not say why the page was not opened (the reader's own words about public addresses)",
      { reply: excerpt(reply) },
    );
    if (standInUrl) {
      ok(
        offered,
        "read_table was never offered on the URL turn, so the link never reached the reader",
        { turnRequests: seen.length },
      );
      ok(
        !!refusal && /^read_table refused \(blocked\)/.test(refusal),
        "the reader did not refuse the loopback page with its private-address rule",
        { refusal: excerpt(refusal, 300) },
      );
    }
    return {
      ...base,
      mode: "refusal",
      status: "PASS",
      ms: Date.now() - started,
      assertion: `refusal path (not the cell): the URL ask was offered read_table and the reader refused the probe's loopback page in its own words about private addresses, and the reply invented no figure (neither ${WEB_CELL} nor ${WEB_NEIGHBOUR}) — pass --public-url with a public copy of the fixture for the value assertion`,
      replyExcerpt: excerpt(reply),
      checks: {
        replyArrived: true,
        figureInReply: false,
        neighbourAbsent: true,
        readTableOffered: offered,
        refusal: refusal ? excerpt(refusal, 200) : "not observable (real model)",
        valueAsserted: false,
      },
      note: "value not reached: the page is on 127.0.0.1 and the reader refuses private addresses by design; pass --public-url with a public copy of the fixture to assert the cell",
    };
  } catch (e) {
    return {
      ...base,
      status: "FAIL",
      ms: Date.now() - started,
      reason:
        e instanceof StepFail
          ? e.reason
          : `the probe could not finish this check: ${readableError(e)}`,
      assertion: publicMode
        ? `the reply must carry ${WEB_CELL} (the page's fluxcore cell) and not ${WEB_NEIGHBOUR}`
        : `the reply must state the reader's private-address refusal and invent no figure`,
      replyExcerpt:
        e instanceof StepFail ? excerpt(e.evidence?.reply || e.evidence?.replies?.join(" ")) : "",
      evidence: e instanceof StepFail ? (e.evidence ?? null) : { error: readableError(e) },
    };
  }
}

let ASK_WEB_TEXT = "";
let webUrlForRow = "";

// ── The report ──────────────────────────────────────────────────────────────
function buildReport(ctx) {
  const rows = ctx.rows;
  const passed = rows.filter((r) => r.status === "PASS").length;
  const failed = rows.filter((r) => r.status === "FAIL").length;
  return {
    gate: "GumbyEnder/agent-relay#595 — a table handed over in Talk, answered from a real cell",
    generated: new Date().toISOString(),
    verdict: ctx.harnessError
      ? "ERROR"
      : failed === 0 && rows.length === VIEWPORTS.length * 2
        ? "PASS"
        : "FAIL",
    origin: ctx.origin,
    build: ctx.build,
    database: ctx.database,
    model: ctx.model,
    account: ctx.account,
    fixtures: ctx.fixtures,
    setup,
    rows,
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
    "| # | Half | Viewport | Result | Elapsed | The assertion that decided it | Reply excerpt |",
    "| - | ---- | -------- | ------ | ------- | ----------------------------- | ------------- |",
    ...report.rows.map((r, i) => {
      const half =
        r.kind === "web"
          ? r.mode === "value"
            ? "web (cell)"
            : "web (refusal path)"
          : "file (cell)";
      return `| ${i + 1} | ${half} | ${r.viewport} | **${r.status}** | ${r.ms} ms | ${cell(r.status === "FAIL" ? r.reason : r.assertion)} | ${cell(r.replyExcerpt || "—")} |`;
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
  return `# #595 — a table handed over in Talk, answered from a real cell

**Verdict:** ${report.verdict} — ${report.totals.passed}/${report.totals.rows} checks passed, ${report.totals.failed} failed.
The checks took ${report.totals.ms} ms; the whole run (boot, sign-in, upload, browser, cleanup) ${report.wallMs} ms.

Generated ${report.generated} against ${report.origin} (bundle ${report.build ? report.build.entry : "none"}).
Model: ${report.model ? `${report.model.source}${report.model.note ? ` — ${report.model.note}` : ""}` : "n/a"}.
Account: ${report.account ? `${report.account.email} (${report.account.signedInBy})` : "n/a"}.
Table: ${fx ? `${fx.csvName} (zorblax ${fx.figure}, neighbour ${fx.neighbour})` : "n/a"}.
Web page: ${fx ? `${fx.webUrl} — fluxcore ${fx.webCell}, neighbour ${fx.webNeighbour} (${fx.webMode})` : "n/a"}.

${report.harnessError ? `**Harness error:** ${report.harnessError}\n` : ""}

## Per-check result

${rows}

## Setup

${setupTable}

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

  const dataDir = mkdtempSync(path.join(os.tmpdir(), "bz-probe-595-"));
  ctx.database = {
    source: "PGlite (embedded, in-memory; DATABASE_URL unset)",
    dataDir: `${path.basename(dataDir)} (throwaway, removed after the run)`,
  };
  if (KEEP) log(`data dir kept: ${dataDir}`);
  else cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));

  // A page with a <thead> table, served from THIS process (and only this process).
  const webPort = await freePort();
  const pageServer = createHttpServer((req, res) => {
    if (
      req.url === "/" ||
      /^\/[a-z0-9-]*table\.html(\?|$)/i.test(req.url || "") ||
      /^\/line-readings\.html(\?|$)/.test(req.url || "")
    ) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(WEB_PAGE);
      return;
    }
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("not found");
  });
  await new Promise((r) => pageServer.listen(webPort, "127.0.0.1", r));
  cleanups.push(() => pageServer.close());
  const servedUrl = `http://127.0.0.1:${webPort}/line-readings.html`;
  webUrlForRow = PUBLIC_URL || servedUrl;
  ASK_WEB_TEXT = `Read the table at ${webUrlForRow} and tell me the fluxcore rating for the ${WEB_LINE} line.`;
  const publicMode = !!PUBLIC_URL;
  ctx.fixtures = {
    csvName: CSV_NAME,
    csvRows: [["product", "units", "operator"], ...CSV_ROWS],
    figure: FIGURE,
    neighbour: NEIGHBOUR,
    askFile: ASK_FILE,
    webUrl: webUrlForRow,
    webServedAt: servedUrl,
    webMode: publicMode
      ? "public copy supplied by --public-url / BZ_PROBE_WEB_TABLE_URL"
      : "page served by this probe on 127.0.0.1 — the reader refuses private addresses",
    webCell: WEB_CELL,
    webNeighbour: WEB_NEIGHBOUR,
    askWeb: ASK_WEB_TEXT,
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
      note: "no BZ_CHAT_KEY in the environment, so a scripted stand-in wrote the words: this proves the READ PATH and the REPLY PLUMBING, not the quality of an answer",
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
    log(
      `web table: ${webUrlForRow} (${publicMode ? "public" : "served by this probe on loopback"})`,
    );

    const signed = await step(
      "sign-in",
      "a fresh account signs in by magic link",
      "the magic-link mail lands in the dev log and its verify link sets a session cookie",
      async () => {
        const { email, cookie } = await signIn(origin, path.join(dataDir, "outbound-mail.jsonl"));
        ctx.account = {
          email: email.replace(/^[^@]+/, "probe-595-***"),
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

    browser = await chromium.launch({ args: ["--no-sandbox"] });

    // Hand the CSV over the way the page does: the same same-origin call the Idea Board's
    // file card makes, from a page already signed in as this account.
    const uploaded = await step(
      "upload",
      "the CSV is uploaded to the signed-in account",
      "POST /api/buzzy/assets stores the file under its name for this account, and the Library lists it",
      async () => {
        const { ctx: uctx, page } = await openTalk(
          browser,
          cookie,
          origin,
          VIEWPORTS[0],
          ctx.pageErrors,
        );
        try {
          const up = await page.evaluate(
            async ([name, text]) => {
              const r = await fetch("/api/buzzy/assets", {
                method: "POST",
                credentials: "same-origin",
                headers: { "content-type": "text/csv", "x-bz-path": name },
                body: text,
              });
              let json = null;
              try {
                json = await r.json();
              } catch {
                json = null;
              }
              const list = await fetch("/api/buzzy/assets?limit=50", {
                credentials: "same-origin",
              });
              let listed = null;
              try {
                const lj = await list.json();
                listed =
                  (lj.items || lj.files || []).find?.((f) => (f.filename || f.name) === name) ||
                  null;
              } catch {
                listed = null;
              }
              return { status: r.status, json, listed };
            },
            [CSV_NAME, CSV_TEXT],
          );
          ok(
            up.status === 200 && up.json?.ok,
            `the upload was refused (HTTP ${up.status}: ${up.json?.error || "no body"})`,
            { up: { status: up.status, json: up.json } },
          );
          return {
            assertion: `the file is stored as ${CSV_NAME} (asset ${up.json.id ?? "?"}, ${up.json.bytes ?? "?"} bytes) and is in the account's files`,
            evidence: {
              status: up.status,
              id: up.json.id,
              bytes: up.json.bytes,
              duplicate: !!up.json.duplicate,
              listedInLibrary: !!up.listed,
            },
          };
        } finally {
          await uctx.close().catch(() => {});
        }
      },
    );
    if (!uploaded)
      throw new StepFail("the table never reached the account, so no cell could be read");

    // ── The checks: both halves at every width ───────────────────────────────
    for (const vp of VIEWPORTS) {
      const label = `${vp.width}x${vp.height}`;
      const { ctx: vctx, page } = await openTalk(browser, cookie, origin, vp, ctx.pageErrors);
      try {
        log(`\n── ${label} (${vp.label})`);
        const fileRow = await checkFile(page, vp, standInUrl);
        ctx.rows.push(fileRow);
        log(
          `   ${fileRow.status} file — ${fileRow.status === "FAIL" ? fileRow.reason : fileRow.assertion}`,
        );
        log(`      reply: ${JSON.stringify(fileRow.replyExcerpt).slice(0, 200)}`);
        if (SHOTS) {
          mkdirSync(SHOTS, { recursive: true });
          await page
            .screenshot({ path: path.join(SHOTS, `595-file-${label}.png`) })
            .catch(() => {});
        }
        const webRow = await checkWeb(page, vp, standInUrl, publicMode);
        ctx.rows.push(webRow);
        log(
          `   ${webRow.status} web — ${webRow.status === "FAIL" ? webRow.reason : webRow.assertion}`,
        );
        log(`      reply: ${JSON.stringify(webRow.replyExcerpt).slice(0, 200)}`);
        if (SHOTS)
          await page.screenshot({ path: path.join(SHOTS, `595-web-${label}.png`) }).catch(() => {});
      } finally {
        await vctx.close().catch(() => {});
      }
    }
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
  ctx.notProven = [
    ...(standIn
      ? [
          "The words: no BZ_CHAT_KEY was in the environment, so scripts/stand-in-model.mjs wrote the replies. Its table branch calls read_table when the turn offers it and answers only from the returned cells, so what is proven is that the cell reached the model and the conversation carried the answer back — NOT that a real model would phrase or choose as well.",
        ]
      : [
          "The phrasing is the deployment's own model's; another model may answer the same cells in different words.",
        ]),
    "The web half's VALUE assertion needs a page the reader is allowed to open. The guard (src/lib/buzzy/website.ts, guardedPublicFetch) refuses private and loopback addresses before any request, so the page this probe serves on 127.0.0.1 is refused by design; the default web row proves the tool was reached and refused honestly, not that a page's cell was read. Pass --public-url (or BZ_PROBE_WEB_TABLE_URL) with a public copy of the same fixture to assert the cell.",
    "Only these two tables and these four widths were driven. XLSX, Lockdown, truncated tables, and pages that build their table with scripts are covered by scripts/test-table-read.ts and scripts/test-html-table.ts, not here.",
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
