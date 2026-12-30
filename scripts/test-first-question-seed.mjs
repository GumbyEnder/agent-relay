#!/usr/bin/env node
/**
 * test-first-question-seed.mjs — QA bug 3, route-level evidence (brief 17051).
 *
 * The first question a start route shows in its HTTP body must also be the
 * job's first persisted transcript row, or a reload loses it: restoreTranscript()
 * reads GET /api/buzzy/transcript?jobId= and falls through to the generic opener
 * when the transcript is empty. Proved here against the real built server —
 * all three creation doors:
 *
 *   1. POST /api/buzzy/recipes/:id/start   (the browse pane's Start button)
 *   2. POST /api/buzzy/starters/:id/start  (the starter journey)
 *   3. POST /api/buzzy/jobs/:id/repeat     (a fresh run of the same structure)
 *
 * plus the fence brief 17051 asked for: a second account sees none of it
 * (the transcript is user_id + job_id scoped, and the seeded row carries
 * session_id NULL so it stays out of session transcripts).
 *
 * Hermetic on purpose, same harness as test-buzzy-jobs-ownership.mjs: boots
 * the built server on an ephemeral port, dev mail inbox for magic-link
 * sign-in, no keys, no network spend, tears both down on success AND failure.
 * `npm run build` must have run first (or pass [baseUrl] to drive a server
 * you started yourself).
 *
 * Usage: node scripts/test-first-question-seed.mjs [baseUrl] [mailLogPath]
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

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
    if (!existsSync(dest) && existsSync(join(src, file))) {
      copyFileSync(join(src, file), dest);
    }
  }
}

async function boot() {
  if (BASE) return; // external server: caller owns lifecycle
  if (!existsSync(SERVER_ENTRY)) {
    console.error(`FAIL  no built server at ${SERVER_ENTRY}\n      run: npm run build`);
    process.exit(2);
  }
  ensurePgliteAssets();
  mailDir = mkdtempSync(join(tmpdir(), "bz-seed-"));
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
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const keep = (chunk) => {
    serverLog = (serverLog + chunk.toString()).slice(-8000);
  };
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
  console.error(
    `FAIL  server never became healthy on ${BASE}${child.exitCode !== null ? ` (exited ${child.exitCode})` : ""}` +
      `\n      second line of defence: run 'npm run build' and try again` +
      (tail ? `\n------ server output (tail) ------\n${tail}\n---------------------------------` : ""),
  );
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
  if (mailDir) {
    rmSync(mailDir, { recursive: true, force: true });
    mailDir = null;
  }
}

process.on("exit", () => {
  if (child && child.exitCode === null) child.kill("SIGKILL");
  if (mailDir) rmSync(mailDir, { recursive: true, force: true });
});
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.on(sig, () => {
    stop().finally(() => process.exit(130));
  });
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
            const url =
              mail.actionUrl ||
              (mail.html || "").match(/href="([^"]*magic-link\/verify[^"]*)"/)?.[1] ||
              (mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
            if (url) return url.replace(/&amp;/g, "&");
          }
        } catch { /* partial line */ }
      }
    }
    await sleep(500);
  }
  throw new Error(`no magic-link mail found for ${email} in ${MAIL_LOG}`);
}

async function signIn(email) {
  const deadline = Date.now() + 5_000;
  let res;
  let body = "";
  for (;;) {
    res = await fetch(`${BASE}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ email, callbackURL: "/" }),
    });
    if (res.ok) break;
    body = await res.text();
    const settling = [404, 405, 429, 502, 503].includes(res.status) && !/INVALID_ORIGIN/i.test(body);
    if (!settling || Date.now() >= deadline) break;
    await sleep(250);
  }
  if (!res.ok) throw new Error(`magic-link request failed ${res.status} after the retry window: ${body}`);
  const url = await readMailUrl(email);
  const vres = await fetch(url, { redirect: "manual" });
  const setCookies = vres.headers.getSetCookie?.() ?? [];
  const cookie = setCookies.map((c) => c.split(";")[0]).join("; ");
  if (!cookie.includes("session_token")) {
    throw new Error(`no session cookie from verify (status ${vres.status})`);
  }
  return cookie;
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
  let json = null;
  const text = await res.text();
  try { json = JSON.parse(text); } catch { /* binary/empty */ }
  return { status: res.status, json };
}

// The one assertion that matters, spelled out: the job's first transcript row
// is the assistant carrying exactly the first question the start route returned.
async function checkSeeded(cookie, who, startRes, expectedQuestion) {
  const jobId = startRes.json?.job?.id;
  check(`${who}: start returns a job id`, typeof jobId === "string" && jobId.length > 0, JSON.stringify(startRes.json?.job));
  const t = await api(cookie, "GET", `/api/buzzy/transcript?jobId=${encodeURIComponent(jobId || "")}`);
  const msgs = t.json?.messages ?? [];
  check(
    `${who}: the first transcript row IS the first question (survives a reload)`,
    msgs.length === 1 && msgs[0].role === "assistant" && msgs[0].content === expectedQuestion,
    `transcript=${JSON.stringify(msgs)} firstQuestion=${JSON.stringify(expectedQuestion)}`,
  );
  return jobId;
}

async function suite() {
  const run = `seed${Date.now().toString(36)}`;
  const emailA = `bz-seed-${run}@test.local`;
  const emailB = `bz-other-${run}@test.local`;
  console.log(`base=${BASE} run=${run}`);

  const cookieA = await signIn(emailA);
  const cookieB = await signIn(emailB);
  check("sign-in A + B via magic link", cookieA && cookieB && cookieA !== cookieB);

  // ── Door 1: recipe start — the browse pane's Start button (HOLD item 1) ──
  const recipes = await api(cookieA, "GET", "/api/buzzy/recipes");
  const recipe = (recipes.json?.recipes ?? []).find(
    (r) => r.configured && typeof r.firstQuestion === "string" && r.firstQuestion.trim(),
  );
  check("a configured recipe with a first question exists to test", Boolean(recipe), JSON.stringify(recipes.json?.recipes?.map((r) => r.id)));
  if (recipe) {
    const r = await api(cookieA, "POST", `/api/buzzy/recipes/${recipe.id}/start`, {});
    check("recipe start returns 201", r.status === 201, `got ${r.status}: ${JSON.stringify(r.json)}`);
    const jobId = await checkSeeded(cookieA, "recipe start", r, recipe.firstQuestion);
    // The fence from brief 17051: the seeded row belongs to A alone.
    const tb = await api(cookieB, "GET", `/api/buzzy/transcript?jobId=${encodeURIComponent(jobId || "")}`);
    check("a second account sees none of the seeded question", (tb.json?.messages ?? []).length === 0, JSON.stringify(tb.json));
  }

  // ── Door 2: starter start — regression guard on the already-fixed route ──
  const starters = await api(cookieA, "GET", "/api/buzzy/starters");
  const starter = (starters.json?.starters ?? []).find(
    (s) => typeof s.firstQuestion === "string" && s.firstQuestion.trim(),
  );
  let starterJobId = null;
  check("a starter with a first question exists to test", Boolean(starter), JSON.stringify(starters.json?.starters?.map((s) => s.id)));
  if (starter) {
    const r = await api(cookieA, "POST", `/api/buzzy/starters/${starter.id}/start`, {});
    check("starter start returns 201", r.status === 201, `got ${r.status}: ${JSON.stringify(r.json)}`);
    starterJobId = await checkSeeded(cookieA, "starter start", r, starter.firstQuestion);
  }

  // ── Door 3: repeat — regression guard on the already-fixed route ────────
  if (starterJobId) {
    const r = await api(cookieA, "POST", `/api/buzzy/jobs/${starterJobId}/repeat`, {});
    check("repeat returns ok", r.json?.ok === true && (r.status === 200 || r.status === 201), `got ${r.status}: ${JSON.stringify(r.json)}`);
    await checkSeeded(cookieA, "repeat", r, r.json?.firstQuestion);
  }

  console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`);
  if (failures > 0) process.exit(1);
}

await boot();
try {
  await suite();
} finally {
  await stop();
}