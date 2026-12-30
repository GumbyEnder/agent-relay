#!/usr/bin/env node
/**
 * BZ-P04 (#210) — the non-technical business journey, as a machine result.
 *
 * The release gate for the business journey has been a human impression ("I tried it,
 * it felt fine"). This drives the same journey a non-technical person does, on the
 * production build, and writes the answer down:
 *
 *   1. boots .output/server/index.mjs on a spare port with a throwaway data dir and
 *      waits for /api/agent/health (the platform healthcheck);
 *   2. signs in as a FRESH account through the magic link, read from the local dev
 *      mail log the same way scripts/probe-agent-talk.mjs and
 *      scripts/probe-sketch-phone-fs.mjs do — no stored credential, no seeded cookie;
 *   3. drives the real Talk page through five steps and asserts each:
 *        (a) the person describes a business goal in their own words
 *        (b) BeeZilla interviews them — the transcript grows by an assistant turn that
 *            asks a question, and keeps asking after the person answers
 *        (c) a draft is produced and shown for approval
 *        (d) the person approves it, and the approval is read back from the API
 *        (e) a concrete output exists with a link or id that resolves
 *   4. writes reports/e2e-business-journey.json and .md: per-step PASS/FAIL, the
 *      assertion that decided it, and elapsed ms;
 *   5. exits non-zero when any step fails.
 *
 * What it does NOT claim: the interview and the document are the model's work. This
 * run points the server at scripts/stand-in-model.mjs when no BZ_CHAT_BASE_URL /
 * BZ_CHAT_KEY is in the environment, so it proves the PRODUCT's plumbing (transcript,
 * interview gate, draft gate, approval record, output link) and NOT the quality of the
 * words. Set BZ_CHAT_BASE_URL + BZ_CHAT_KEY to run it against the real model; the
 * report records which one answered.
 *
 * Usage:
 *   node scripts/e2e-business-journey.mjs [--json <path>] [--md <path>]
 *       [--shots <dir>] [--port <n>] [--keep] [--quiet]
 *
 *   npm run test:e2e-journey     (not in test:ci — see scripts/e2e-business-journey.md
 *                                 notes in the PR: it needs a production build AND a
 *                                 Playwright browser, neither of which CI installs)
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
import { createServer } from "node:net";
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

// ── Arguments ────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const flag = (name, fallback = undefined) => {
  const i = argv.indexOf(`--${name}`);
  if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--")) return argv[i + 1];
  return fallback;
};
const has = (name) => argv.includes(`--${name}`);
const QUIET = has("quiet");
const KEEP = has("keep");
const JSON_OUT = path.resolve(ROOT, flag("json", "reports/e2e-business-journey.json"));
const MD_OUT = path.resolve(ROOT, flag("md", "reports/e2e-business-journey.md"));
const SHOTS = flag("shots") ? path.resolve(ROOT, flag("shots")) : "";
const PORT_ARG = flag("port") ? Number(flag("port")) : null;
const TURN_TIMEOUT_MS = Number(flag("turn-timeout", "120000"));

const log = (...a) => {
  if (!QUIET) console.log(...a);
};

// ── The person and their business ────────────────────────────────────────────
// One goal in a non-technical owner's own words, and answers they would actually
// type. Nothing here is a product phrase: no product vocabulary, no field names.
const GOAL =
  "I need to send a proposal to a client for a garden fence job, and I want it to look professional.";
const ANSWERS = [
  "It's for the Hendersons at 14 Mill Lane. They're deciding between a 12-metre and an 18-metre fence.",
  "It has to be finished in the first week of March 2027. They said the budget is around 2,400 pounds.",
  "Done right means the posts are straight, the panels line up, and the old fence is cleared away.",
  "No gate, and nothing at the front of the house — just the back boundary.",
  "Send it as a document I can email them, with a total they can compare to the other quote.",
  "That's everything I can think of for now — please go ahead.",
];

// ── Steps ────────────────────────────────────────────────────────────────────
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

const steps = [];
async function step(id, name, whatItAsserts, fn) {
  const started = Date.now();
  log(`\n── ${id}: ${name}`);
  try {
    const r = await fn();
    const entry = {
      id,
      name,
      status: "PASS",
      assertion: r.assertion || whatItAsserts,
      ms: Date.now() - started,
      evidence: r.evidence ?? null,
    };
    steps.push(entry);
    log(`   PASS (${entry.ms} ms) — ${entry.assertion}`);
    return r;
  } catch (e) {
    const isAssert = e instanceof StepFail;
    const entry = {
      id,
      name,
      status: "FAIL",
      assertion: whatItAsserts,
      reason: isAssert ? e.reason : `the harness could not finish this step: ${readableError(e)}`,
      ms: Date.now() - started,
      evidence: isAssert ? (e.evidence ?? null) : { error: readableError(e) },
    };
    steps.push(entry);
    log(`   FAIL (${entry.ms} ms) — ${entry.reason}`);
    return null;
  }
}

/** A Playwright timeout is not a reason a person can act on. */
function readableError(e) {
  const msg = String((e && e.message) || e || "unknown error");
  if (/Timeout \d+ms exceeded/.test(msg))
    return "nothing happened in time (the page never reached the next state)";
  return msg.split("\n")[0].slice(0, 300);
}

// ── Free ports and a server that is definitely up ────────────────────────────
const freePort = () =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Report writers ───────────────────────────────────────────────────────────
function buildReport(ctx) {
  const passed = steps.filter((s) => s.status === "PASS").length;
  const failed = steps.filter((s) => s.status === "FAIL").length;
  const totalMs = steps.reduce((n, s) => n + s.ms, 0);
  return {
    gate: "BZ-P04 (#210) — non-technical business journey",
    generated: new Date().toISOString(),
    verdict: ctx.harnessError ? "ERROR" : failed === 0 && passed === steps.length ? "PASS" : "FAIL",
    build: ctx.build,
    origin: ctx.origin,
    database: ctx.database,
    model: ctx.model,
    account: ctx.account,
    person: { goal: GOAL },
    steps,
    totals: { steps: steps.length, passed, failed, ms: totalMs },
    harnessError: ctx.harnessError || null,
    serverLogTail: ctx.serverLogTail || null,
    pageErrors: ctx.pageErrors || [],
    notProven: [
      "The words: with the stand-in model the interview questions come from the product's own question bank and the draft is the stand-in's echo. This run proves the journey's plumbing, not the draft's quality. Set BZ_CHAT_BASE_URL/BZ_CHAT_KEY to run the same five assertions against the real model.",
      "Independent acceptance: the run is not reviewed by a person who did not build the feature (BZ-P04's independence requirement).",
      "The QA-01…QA-20 scenario suite in #210 is untouched; this file is the five-step journey gate only.",
      "Only one journey (a customer proposal). The other starter journeys were not driven.",
      "Interrupted calls, budget concurrency, cross-account negatives and mobile/keyboard reach were not exercised here.",
    ],
  };
}

function renderMarkdown(report) {
  const cell = (s) =>
    String(s ?? "")
      .replace(/\|/g, "\\|")
      .replace(/\n/g, " ");
  const table = [
    "| # | Step | Result | Elapsed | The assertion that decided it |",
    "| - | ---- | ------ | ------- | ----------------------------- |",
    ...report.steps.map(
      (s, i) =>
        `| ${i + 1} | ${cell(s.name)} | **${s.status}** | ${s.ms} ms | ${cell(s.status === "FAIL" ? s.reason : s.assertion)} |`,
    ),
  ].join("\n");

  const details = report.steps
    .map((s, i) => {
      const evidence = s.evidence
        ? "```json\n" + JSON.stringify(s.evidence, null, 2).slice(0, 4000) + "\n```"
        : "_no evidence recorded_";
      return `### ${i + 1}. ${s.name} — ${s.status} (${s.ms} ms)\n\n**Asserts:** ${s.assertion}\n\n${s.status === "FAIL" ? `**Why it failed:** ${s.reason}\n\n` : ""}${evidence}`;
    })
    .join("\n\n");

  return `# Non-technical business journey — machine result

**Verdict:** ${report.verdict} — ${report.totals.passed}/${report.totals.steps} steps passed, ${report.totals.failed} failed.
Steps took ${report.totals.ms} ms; the whole run (boot, sign-in, browser, cleanup) took ${report.wallMs} ms.

Generated ${report.generated} against ${report.origin} (server bundle ${report.build ? report.build.entry : "none"}).
Model: ${report.model ? `${report.model.source}${report.model.note ? ` — ${report.model.note}` : ""}` : "n/a"}.
Database: ${report.database ? `${report.database.source}; data ${report.database.dataDir}` : "n/a"}.
${report.harnessError ? `\n**Harness error:** ${report.harnessError}\n` : ""}

## Per-step result

${table}

## Detail

${details}

## What this run does not prove

${report.notProven.map((n) => `- ${n}`).join("\n")}

${report.pageErrors && report.pageErrors.length ? `## Page errors seen during the run (not gating)\n\n${report.pageErrors.map((e) => `- ${cell(e)}`).join("\n")}\n` : ""}
${report.serverLogTail ? `## Server log tail\n\n\`\`\`\n${report.serverLogTail}\n\`\`\`\n` : ""}`;
}

// ── The browser-side readers ─────────────────────────────────────────────────
// Everything the assertions need, read from the page in one round trip. Selectors are
// the ones scripts/probe-agent-talk.mjs and talk.html use: #chatMessages .bubble, a
// person's own turn carries .me, BeeZilla's does not.
const READ_TALK = () => {
  // The transcript renders newest-first (each turn is prepended), so this reverses it
  // into the order a person read it: oldest first, last element = the newest turn.
  const bubbles = [...document.querySelectorAll("#chatMessages .bubble")]
    .filter((b) => !b.classList.contains("streaming"))
    .map((b) => ({
      mine: b.classList.contains("me"),
      text: (b.innerText || "").replace(/\s+/g, " ").trim(),
    }))
    .reverse();
  const banner = document.getElementById("draftBanner");
  const body = document.getElementById("draftBody");
  return {
    url: location.href,
    bubbles,
    choices: [...document.querySelectorAll("#chatMessages [data-choice], [data-choice]")].map(
      (b) => ({
        choice: b.getAttribute("data-choice"),
        text: (b.innerText || "").trim().slice(0, 60),
      }),
    ),
    sendDisabled: !!document.getElementById("chatSend")?.disabled,
    thinking: !!document.getElementById("thinkingIndicator"),
    jobId: new URLSearchParams(location.search).get("job"),
    draft: banner
      ? {
          open: !banner.classList.contains("hidden"),
          text: (body?.value || "").slice(0, 4000),
          meta: document.getElementById("draftMeta")?.textContent || "",
          approveDisabled: !!document.getElementById("approveDraft")?.disabled,
          note: document.getElementById("draftSendNote")?.textContent || "",
        }
      : null,
    boardCards: [...document.querySelectorAll(".wb-card")].map((c) => ({
      name: (c.querySelector(".wb-name")?.textContent || "").trim(),
      body: (c.querySelector(".wb-body-text")?.textContent || "").trim().slice(0, 160),
    })),
  };
};

const asksQuestion = (text) => /\?/.test(text) && text.length > 12;

async function readTalk(page) {
  return page.evaluate(READ_TALK);
}

/** Wait until BeeZilla's turn has landed and the box is ready again. */
async function waitForTurn(page, before, why) {
  try {
    await page.waitForFunction(
      (n) => {
        const assistant = [...document.querySelectorAll("#chatMessages .bubble")].filter(
          (b) => !b.classList.contains("me") && !b.classList.contains("streaming"),
        ).length;
        return assistant > n && !document.getElementById("chatSend")?.disabled;
      },
      before,
      { timeout: TURN_TIMEOUT_MS },
    );
  } catch {
    const state = await readTalk(page).catch(() => null);
    fail(`${why} — no reply from BeeZilla within ${Math.round(TURN_TIMEOUT_MS / 1000)}s`, {
      transcriptTail: state ? state.bubbles.slice(-4) : null,
      thinking: state ? state.thinking : null,
    });
  }
  await page
    .waitForFunction(() => !document.getElementById("thinkingIndicator"), null, { timeout: 20000 })
    .catch(() => {});
  await sleep(600);
}

async function send(page, text) {
  const before = (await readTalk(page)).bubbles.filter((b) => !b.mine).length;
  await page.fill("#chatInput", text);
  const disabled = await page.evaluate(() => !!document.getElementById("chatSend")?.disabled);
  if (disabled)
    fail("the Send button was disabled, so the person's message could not be sent", { text });
  await page.click("#chatSend");
  // The page opens/continues a conversation before it paints the turn, so the
  // person's own words land a beat after Send — wait for them instead of racing.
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
  const mine = (await readTalk(page)).bubbles.filter((b) => b.mine).map((b) => b.text);
  ok(painted, "the message the person typed never appeared in the transcript", {
    typed: text.slice(0, 120),
    mine: mine.slice(-3),
  });
  await waitForTurn(page, before, "the message was sent but nothing came back");
  return readTalk(page);
}

// ── Boot ─────────────────────────────────────────────────────────────────────
async function bootServer(origin, dataDir) {
  const env = {
    ...process.env,
    PORT: String(new URL(origin).port),
    NITRO_PORT: String(new URL(origin).port),
    HOST: "127.0.0.1",
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_TRUSTED_ORIGINS: origin,
    BZ_CONSUMER_HOSTS: "127.0.0.1",
    BZ_DEFAULT_PLAN: "pro",
    AGENT_RELAY_DEV_MAIL: "1",
    AGENT_RELAY_MAIL_LOG_DIR: dataDir,
    NODE_ENV: "production",
  };
  // A throwaway account and a throwaway database: DATABASE_URL unset means the
  // embedded PGlite, which db.ts keeps in memory per process — every boot starts from
  // an empty schema, and the only thing on disk is this run's dev mail.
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
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (server.state.exited) {
      fail(`the server exited before it answered (code ${server.state.exited.code})`, {
        serverLogTail: tail(server.state.log),
      });
    }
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
  fail("the built server never answered /api/agent/health within 90s", {
    serverLogTail: tail(server.state.log),
  });
}

const tail = (s, n = 20) =>
  String(s || "")
    .split("\n")
    .filter(Boolean)
    .slice(-n)
    .join("\n");

/**
 * A report is evidence that gets committed, so it must not carry a live credential.
 * The dev mail log writes the magic-link URL with its single-use token to stdout, and
 * the account's address is in the same lines.
 */
// Terminal colour codes from the server's own output would land in a committed report.
// eslint-disable-next-line no-control-regex -- the escape IS the thing being stripped
const ANSI = new RegExp("\u001b\\[[0-9;]*[A-Za-z]", "g");
const redact = (s) =>
  String(s || "")
    .replace(ANSI, "")
    .replace(/token=[A-Za-z0-9_-]+/g, "token=***")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, "***@test.local");

// ── Sign in the way the existing probes do: a fresh account, a magic link ────
async function signIn(origin, mailLog) {
  const email = `e2e-journey-${Date.now().toString(36)}@test.local`;
  const res = await fetch(`${origin}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  if (!res.ok)
    fail(`sign-in could not start: the magic-link request answered ${res.status}`, {
      status: res.status,
    });
  for (let i = 0; i < 60; i++) {
    if (existsSync(mailLog)) {
      const lines = readFileSync(mailLog, "utf8").trim().split("\n").reverse();
      for (const line of lines) {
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
    await sleep(500);
  }
  fail(
    "the magic-link mail never arrived in the local dev mail log, so a fresh account could not sign in",
    {
      mailLog: path.basename(mailLog),
      email: email.replace(/^[^@]+/, "e2e-journey-***"),
    },
  );
}

// How many of the person's answers have been sent, so the interview and the draft
// steps cannot send the same answer twice (or skip one) when a step is retried.
let answersSent = 0;
async function answerAsPerson(page) {
  if (answersSent >= ANSWERS.length)
    fail("the person ran out of answers and BeeZilla still had not finished", { answersSent });
  const text = ANSWERS[answersSent];
  answersSent += 1;
  return send(page, text);
}

// ── Main ─────────────────────────────────────────────────────────────────────
async function main() {
  const started = Date.now();
  const ctx = {
    build: null,
    origin: null,
    database: null,
    model: null,
    account: null,
    pageErrors: [],
    serverLogTail: null,
  };
  const cleanups = [];
  let browser = null;

  if (!existsSync(SERVER_ENTRY)) {
    ctx.harnessError =
      "no production build: .output/server/index.mjs is missing — run `NODE_ENV=production npm run build` first";
    return finish(ctx, started);
  }
  ctx.build = {
    entry: path.relative(ROOT, SERVER_ENTRY),
    builtAt: statSync(SERVER_ENTRY).mtime.toISOString(),
  };

  const dataDir = mkdtempSync(path.join(os.tmpdir(), "bz-e2e-journey-"));
  ctx.database = {
    source: "PGlite (embedded, in-memory; DATABASE_URL unset)",
    dataDir: `${path.basename(dataDir)} (throwaway, removed after the run)`,
  };
  if (KEEP) log(`data dir kept: ${dataDir}`);

  // A chat model the server can reach. The environment's own when it has one; the
  // repo's stand-in otherwise, so the journey still runs end to end with no key.
  let modelProc = null;
  const envHasModel = !!(process.env.BZ_CHAT_BASE_URL && process.env.BZ_CHAT_KEY);
  if (envHasModel) {
    ctx.model = {
      source: "environment",
      baseUrl: process.env.BZ_CHAT_BASE_URL,
      model: process.env.BZ_CHAT_MODEL || "(provider default)",
      note: "the deployment's own model answered; the words are its work",
    };
  } else if (existsSync(STAND_IN)) {
    const mport = await freePort();
    modelProc = spawn("node", [STAND_IN, "--port", String(mport), "--delay", "200"], {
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
    process.env.BZ_CHAT_BASE_URL = `http://127.0.0.1:${mport}/v1`;
    process.env.BZ_CHAT_KEY = "stand-in";
    process.env.BZ_CHAT_MODEL = "stand-in";
    process.env.BZ_EXTRACT_MODEL = "stand-in";
    await sleep(500);
    ctx.model = {
      source: "scripts/stand-in-model.mjs",
      baseUrl: process.env.BZ_CHAT_BASE_URL,
      model: "stand-in",
      note: "no BZ_CHAT_KEY in the environment, so a scripted stand-in answered: the journey's plumbing is under test, not the words",
    };
  } else {
    ctx.model = { source: "none", note: "no model configured and no scripts/stand-in-model.mjs" };
  }

  const port = PORT_ARG || (await freePort());
  const origin = `http://127.0.0.1:${port}`;
  ctx.origin = origin;

  const server = await bootServer(origin, dataDir);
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
    ctx.serverLogTail = redact(tail(server.state.log));
  });

  try {
    const health = await waitForHealth(origin, server);
    log(`server up on ${origin} (health ${health.status})`);
    const { email, cookie } = await signIn(origin, path.join(dataDir, "outbound-mail.jsonl"));
    ctx.account = {
      email: email.replace(/^[^@]+/, "e2e-journey-***"),
      signedInBy: "magic link, dev mail log",
    };
    log(`signed in as a fresh account (${email.replace(/^[^@]+/, "***")})`);

    browser = await chromium.launch({ args: ["--no-sandbox"] });
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    await context.addCookies([
      { name: cookie.split("=")[0], value: cookie.slice(cookie.indexOf("=") + 1), url: origin },
    ]);
    const page = await context.newPage();
    // A gate run is not a visit.
    await page.route("**openpanel.dev/**", (r) => r.abort());
    page.on("pageerror", (e) => ctx.pageErrors.push("pageerror: " + String(e).slice(0, 200)));
    page.on("console", (m) => {
      if (m.type() === "error" && !/Failed to load resource/.test(m.text()))
        ctx.pageErrors.push("console: " + m.text().slice(0, 200));
    });
    const shot = async (name) => {
      if (!SHOTS) return;
      mkdirSync(SHOTS, { recursive: true });
      await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }).catch(() => {});
    };

    // ── (a) the person describes a business goal in their own words ──────────
    const first = await step(
      "a-goal-in-their-own-words",
      "The person describes the business goal in their own words in Talk",
      "a fresh account opens Talk, types the goal, and the transcript carries their words with a reply to them",
      async () => {
        const res = await page
          .goto(`${origin}/buzzy/talk`, { waitUntil: "load" })
          .catch(() => null);
        const loaded = !!res;
        await page.waitForSelector("#chatInput", { timeout: 30000 }).catch(() => {
          fail(
            `the Talk page never showed its message box${loaded ? ` (page answered ${res.status()})` : " (the page did not load)"}`,
            { url: page.url() },
          );
        });
        await page.waitForTimeout(800);
        const state = await send(page, GOAL);
        const mine = state.bubbles.filter((b) => b.mine);
        const assistant = state.bubbles.filter((b) => !b.mine);
        ok(
          mine.some((b) => b.text.includes("garden fence job")),
          "the goal the person typed is not in the transcript",
          { typed: GOAL, transcript: state.bubbles.slice(0, 4) },
        );
        ok(
          assistant.length >= 1 && assistant[assistant.length - 1].text.length > 10,
          "the person's goal got no reply at all",
          { transcript: state.bubbles },
        );
        await shot("1-goal");
        return {
          assertion: "their goal is in the transcript and BeeZilla replied to it",
          evidence: {
            url: state.url,
            typed: GOAL,
            reply: assistant[assistant.length - 1].text.slice(0, 300),
            turns: state.bubbles.length,
          },
        };
      },
    );

    // ── (b) BeeZilla interviews them ────────────────────────────────────────
    await step(
      "b-interview-question",
      "BeeZilla interviews the person",
      "the transcript grows by an assistant turn that asks a question, and a second one after the person answers",
      async () => {
        ok(!!first, "the journey could not start: the person's goal never reached the transcript");
        let state = await readTalk(page);
        const questions = [];
        const assistantAsking = () =>
          state.bubbles.filter((b) => !b.mine && asksQuestion(b.text)).map((b) => b.text);

        // The page offers the interview as a control under the reply ("Ask me a few
        // questions"). Pressing it is what a person does; the next turn must be a
        // question. When the reply already asked one and no control is offered, that
        // question is the interview's opening.
        const askControl = state.choices.find((c) => c.choice === "ask");
        if (askControl) {
          await page.locator("[data-choice='ask']").first().click();
          await waitForTurn(
            page,
            state.bubbles.filter((b) => !b.mine).length,
            "the person asked to be interviewed",
          );
          state = await readTalk(page);
        }
        const beforeAnswer = assistantAsking();
        ok(
          beforeAnswer.length >= 1,
          "BeeZilla did not ask the person a single question, so there was no interview",
          { transcript: state.bubbles.slice(-4), choices: state.choices },
        );
        questions.push(beforeAnswer[beforeAnswer.length - 1]);

        // Answer the question in their own words: the interview must continue.
        const reply = await answerAsPerson(page);
        const afterAnswer = reply.bubbles
          .filter((b) => !b.mine && asksQuestion(b.text))
          .map((b) => b.text);
        ok(
          afterAnswer.length > beforeAnswer.length,
          "BeeZilla answered once but did not ask a follow-up question after the person answered",
          { answer: ANSWERS[answersSent - 1], transcriptTail: reply.bubbles.slice(-3) },
        );
        const followUp = afterAnswer[afterAnswer.length - 1];
        ok(
          followUp !== questions[0],
          "the interview did not move on: BeeZilla asked the same question again after the person answered it",
          { asked: questions[0], askedAgain: followUp },
        );
        questions.push(followUp);
        await shot("2-interview");
        return {
          assertion: "the transcript grew by an assistant turn that asks a question, twice",
          evidence: {
            questions: questions.map((q) => q.slice(0, 220)),
            answer: ANSWERS[answersSent - 1],
          },
        };
      },
    );

    // ── (c) a draft is produced and shown for approval ──────────────────────
    const draftStep = await step(
      "c-draft-for-approval",
      "A draft is produced and shown for approval",
      "a draft panel appears with text in it, marked not approved, with an enabled Approve control",
      async () => {
        let state = await readTalk(page);
        let given = answersSent;
        while (!(state.draft && state.draft.open) && answersSent < ANSWERS.length) {
          state = await answerAsPerson(page);
          given = answersSent;
        }
        ok(
          !!(state.draft && state.draft.open),
          `no draft was shown after ${given} answers — the person was never asked to approve anything`,
          {
            answersGiven: given,
            transcriptTail: state.bubbles.slice(-4).map((b) => b.text.slice(0, 220)),
          },
        );
        ok(state.draft.text.trim().length >= 40, "the draft panel opened empty", {
          draft: state.draft.text.slice(0, 200),
        });
        ok(
          /not approved/i.test(state.draft.meta),
          "the draft was not presented as something awaiting approval",
          {
            meta: state.draft.meta,
          },
        );
        ok(
          !state.draft.approveDisabled,
          "the Approve control was disabled, so the person could not approve the draft",
          {
            note: state.draft.note,
          },
        );
        await shot("3-draft");
        return {
          assertion: "a draft appears, not yet approved, with Approve available",
          evidence: {
            answersGiven: given,
            jobId: state.jobId,
            meta: state.draft.meta,
            draftChars: state.draft.text.length,
            draftExcerpt: state.draft.text.slice(0, 400),
            leadInNote: state.draft.note || null,
          },
        };
      },
    );

    // ── (d) the person approves it ─────────────────────────────────────────
    const jobId = draftStep ? (await readTalk(page)).jobId : null;
    await step(
      "d-approved",
      "The person approves the draft",
      "Approve moves the item to approved on the page AND the API reads back approved:true",
      async () => {
        ok(!!draftStep, "there was no draft to approve");
        ok(
          !!jobId,
          "the draft is not attached to a work item (no job id in the page's address), so an approval could not be recorded anywhere",
          { url: page.url() },
        );
        await page.click("#approveDraft");
        const approvedOnPage = await page
          .waitForFunction(
            () =>
              /approved/i.test(document.getElementById("draftMeta")?.textContent || "") &&
              !/not approved/i.test(document.getElementById("draftMeta")?.textContent || ""),
            null,
            { timeout: 30000 },
          )
          .then(() => true)
          .catch(() => false);
        ok(approvedOnPage, "the page never confirmed the approval after Approve was pressed", {
          meta: await page.evaluate(
            () => document.getElementById("draftMeta")?.textContent || null,
          ),
          note: await page.evaluate(
            () => document.getElementById("draftSendNote")?.textContent || null,
          ),
        });
        const read = await page.evaluate(async (id) => {
          const r = await fetch(`/api/buzzy/jobs/${encodeURIComponent(id)}`, {
            credentials: "same-origin",
          });
          return { status: r.status, json: await r.json().catch(() => null) };
        }, jobId);
        const job = read.json && read.json.job;
        ok(!!job, "the work item could not be read back after approval", {
          apiStatus: read.status,
        });
        ok(
          job.data && job.data.approved === true,
          `the API still reports the work as unapproved after Approve (data.approved=${JSON.stringify(job.data && job.data.approved)})`,
          { status: job.status, data: { approved: job.data && job.data.approved } },
        );
        await shot("4-approved");
        return {
          assertion: "Approve is recorded: page says approved, API says approved:true",
          evidence: {
            jobId,
            pageMeta: await page.evaluate(
              () => document.getElementById("draftMeta")?.textContent || null,
            ),
            apiStatus: read.status,
            jobStatus: job.status,
            approved: true,
          },
        };
      },
    );

    // ── (e) a concrete output with a working link or id ────────────────────
    await step(
      "e-output-with-link",
      "A concrete output appears with a link or id that resolves",
      "the approved work has an id, its own address answers 200, and the person can find it again in the Library",
      async () => {
        ok(!!jobId, "no work item id exists, so there is no concrete output to point at");
        const read = await page.evaluate(async (id) => {
          const r = await fetch(`/api/buzzy/jobs/${encodeURIComponent(id)}`, {
            credentials: "same-origin",
          });
          return { status: r.status, json: await r.json().catch(() => null) };
        }, jobId);
        const job = read.json && read.json.job;
        ok(!!job, "the work item id does not resolve on its own API", {
          jobId,
          apiStatus: read.status,
        });

        // The address a person can paste: Talk opens that conversation.
        const link = `${origin}/buzzy/talk?job=${encodeURIComponent(jobId)}`;
        const pageRes = await fetch(link, { headers: { cookie } });
        ok(
          pageRes.status === 200,
          `the link to the finished work answered ${pageRes.status} instead of 200`,
          { link },
        );

        // What the Idea Board shows for this conversation, before leaving it.
        const board = (await readTalk(page)).boardCards.map((c) => c.name).filter(Boolean);

        // And it is findable later: the Library's finished-work list, plus the
        // documents API behind it (a document carries the job it came from).
        const docsRead = await page.evaluate(async () => {
          const r = await fetch("/api/buzzy/documents", { credentials: "same-origin" });
          return { status: r.status, json: await r.json().catch(() => null) };
        });
        const docs = ((docsRead.json && docsRead.json.documents) || []).filter(
          (d) => d && String(d.job_id) === jobId,
        );
        await page.goto(`${origin}/buzzy/library`, { waitUntil: "load" });
        const listed = await page
          .waitForFunction(() => document.querySelectorAll(".fw-card").length > 0, null, {
            timeout: 25000,
          })
          .then(() => true)
          .catch(() => false);
        const cards = await page.evaluate(() =>
          [...document.querySelectorAll(".fw-card")].slice(0, 8).map((c) => ({
            title: (c.querySelector(".fw-title")?.textContent || "").trim(),
            sub: (c.querySelector(".fw-sub")?.textContent || "").trim(),
            controls: [...c.querySelectorAll("button, a")]
              .map((b) => (b.textContent || "").trim())
              .filter(Boolean),
          })),
        );
        const artifacts = (
          job.data && Array.isArray(job.data.artifacts) ? job.data.artifacts : []
        ).map((a) => ({ kind: a.kind, name: a.name, url: a.url }));
        const execution = job.data && job.data.execution ? job.data.execution : null;
        await shot("5-library");
        ok(
          listed || board.length > 0 || docs.length > 0 || artifacts.length > 0,
          "the approved work is not listed anywhere the person can reach it (no Library card, no board card, no document)",
          { jobId, libraryCards: cards.length, board, documents: docs.length, artifacts },
        );
        return {
          assertion:
            "the approved work has an id, its link answers 200, and the person can find it again",
          evidence: {
            jobId,
            link,
            linkStatus: pageRes.status,
            jobStatus: job.status,
            title: job.title,
            execution,
            libraryCards: cards,
            documents: docs.map((d) => ({
              id: d.id,
              title: d.title,
              status: d.status,
              job_id: d.job_id,
            })),
            boardCards: board.slice(0, 6),
            artifacts: artifacts.slice(0, 6),
          },
        };
      },
    );
  } catch (e) {
    if (e instanceof StepFail) {
      // A failure outside a step (boot, sign-in): still a machine result, not a crash.
      steps.push({
        id: "setup",
        name: "Sign in and start the journey",
        status: "FAIL",
        assertion: "the server boots, a fresh account signs in, and Talk opens",
        reason: e.reason,
        ms: 0,
        evidence: e.evidence ?? null,
      });
    } else {
      ctx.harnessError = readableError(e);
    }
  } finally {
    if (browser) await browser.close().catch(() => {});
    for (const c of cleanups.reverse()) await Promise.resolve(c()).catch(() => {});
    if (!KEEP) rmSync(dataDir, { recursive: true, force: true });
  }
  return finish(ctx, started);
}

function finish(ctx, started) {
  const report = buildReport(ctx);
  report.wallMs = Date.now() - started;
  for (const [file, text] of [
    [JSON_OUT, JSON.stringify(report, null, 2) + "\n"],
    [MD_OUT, renderMarkdown(report)],
  ]) {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, text);
  }
  const table = report.steps
    .map((s, i) => `  ${i + 1}. ${s.status.padEnd(4)} ${s.name} (${s.ms} ms)`)
    .join("\n");
  console.log(
    `\n${report.verdict}: ${report.totals.passed}/${report.totals.steps} steps passed in ${report.wallMs} ms`,
  );
  if (table) console.log(table);
  const where = (f) => (path.relative(ROOT, f).startsWith("..") ? f : path.relative(ROOT, f));
  console.log(`report: ${where(JSON_OUT)} + ${where(MD_OUT)}`);
  if (ctx.harnessError) console.log(`harness error: ${ctx.harnessError}`);
  const failed = report.steps.filter((s) => s.status === "FAIL");
  if (failed.length) console.log(failed.map((s) => `  - ${s.id}: ${s.reason}`).join("\n"));
  process.exitCode = ctx.harnessError ? 2 : failed.length ? 1 : 0;
  return process.exitCode;
}

await main();
