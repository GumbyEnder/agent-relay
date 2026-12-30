/**
 * H-01 — the sales-sync paste, through the real route (room 15720).
 *
 * The Dec 12 evening daily run pasted messy sales-sync notes and asked for an
 * action list with owner and due date; 5 of 5 replies ended
 * "Source: https://autoaction.app/" and "next wed" was resolved to 2026-12-23
 * with no note of the resolution. Two deterministic causes, two deterministic
 * proofs, both RED on main 203c138a and GREEN on this branch:
 *
 *   1. the web pre-pass fired on a make-request over pasted content — its
 *      block ("LIVE WEB RESULTS — you already searched…") lands in the model's
 *      system message even when the search itself fails (no key here), so its
 *      ABSENCE in the model's prompt is the proof the turn stopped searching;
 *   2. an assumptions list on a turn that made nothing was stripped whole
 *      (stripAssumptions), so a resolved relative date had no way to be
 *      disclosed — the reply pipeline now keeps exactly the date line.
 *
 * The stand-in model returns the same reply every run, so the 5 runs prove
 * the harness, not the model. No key, no network, no spend.
 *
 *   npm run build && node scripts/probe-h01-notes-prepass.mjs
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.BZ_H01_PORT || 8301);
const STAND_IN_PORT = Number(process.env.BZ_H01_STANDIN_PORT || 8302);
const ORIGIN = `http://127.0.0.1:${APP_PORT}`;
const MAIL_LOG = join(ROOT, ".data/outbound-mail.jsonl");
const SERVER_LOG = join(ROOT, ".data/h01-server.log");

if (!existsSync(join(ROOT, ".output/server/index.mjs"))) {
  console.error("no .output/server/index.mjs — run `npm run build` first");
  process.exit(1);
}

let failures = 0;
const check = (name, cond, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
};

// ── the recording stand-in model ────────────────────────────────────────────
const seen = [];
const STANDIN_REPLY =
  "Here's your action list from the sync notes:\n" +
  "\n" +
  "1. Chase the Chinon quote — Owner: Raj — Due: Wednesday, December 23\n" +
  "2. Pay the autoaction.app invoice — Owner: Dana — Due: this week\n" +
  "3. Assign the new-hire onboarding — Owner: unassigned — Due: Friday\n" +
  "4. Review the Q4 numbers against the ledger — Owner: Maria — Due: next week\n" +
  "\n" +
  "What I assumed for you:\n" +
  "- 'next wed' = Wednesday, December 23\n" +
  "- The ledger is the Q4 one";
const model = createServer((req, res) => {
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "stand-in", object: "model" }] }));
    return;
  }
  if (req.method !== "POST" || !(req.url || "").includes("chat/completions")) {
    res.writeHead(404, { "content-type": "application/json" });
    res.end("{}");
    return;
  }
  let raw = "";
  req.on("data", (c) => (raw += c));
  req.on("end", () => {
    let body = {};
    try { body = JSON.parse(raw); } catch { body = {}; }
    const sys = String((body.messages || []).find((m) => m && m.role === "system")?.content ?? "");
    seen.push({ sys, tools: (body.tools || []).map((t) => String(t?.function?.name || "")) });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "stand-in", object: "chat.completion", model: body.model || "stand-in",
      choices: [{ index: 0, message: { role: "assistant", content: STANDIN_REPLY }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    }));
  });
});
await new Promise((r) => model.listen(STAND_IN_PORT, "127.0.0.1", r));

// ── boot the built server ───────────────────────────────────────────────────
mkdirSync(join(ROOT, ".data"), { recursive: true });
writeFileSync(MAIL_LOG, "");
for (const f of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
  const src = join(ROOT, "node_modules/@electric-sql/pglite/dist", f);
  const dest = join(ROOT, ".output/server/_libs", f);
  mkdirSync(join(ROOT, ".output/server/_libs"), { recursive: true });
  if (existsSync(src)) copyFileSync(src, dest);
}

const logFd = openSync(SERVER_LOG, "w");
const server = spawn(process.execPath, [join(ROOT, ".output/server/index.mjs")], {
  cwd: ROOT,
  stdio: ["ignore", logFd, logFd],
  env: {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(APP_PORT),
    AGENT_RELAY_DEV_MAIL: "1",
    BETTER_AUTH_URL: ORIGIN,
    BETTER_AUTH_TRUSTED_ORIGINS: ORIGIN,
    BETTER_AUTH_SECRET: "probe-h01-secret",
    BZ_CONSUMER_HOSTS: "127.0.0.1",
    BZ_DEFAULT_PLAN: "pro",
    BZ_CHAT_BASE_URL: `http://127.0.0.1:${STAND_IN_PORT}/v1`,
    BZ_CHAT_KEY: "stand-in",
    BZ_CHAT_MODEL: "stand-in",
    BZ_EXTRACT_MODEL: "stand-in",
    BZ_MAIL_LOG: MAIL_LOG,
    DATABASE_URL: "",
  },
});

const stop = () => {
  try { server.kill("SIGTERM"); } catch { /* already gone */ }
  try { model.close(); } catch { /* already closed */ }
};
process.on("exit", stop);

const waitFor = async (url, tries = 90) => {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { redirect: "manual" });
      if (r.status < 500) return true;
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
};

if (!(await waitFor(`${ORIGIN}/buzzy/talk`))) {
  console.error("server never became healthy — see " + SERVER_LOG);
  console.error(readFileSync(SERVER_LOG, "utf8").slice(-2000));
  process.exit(1);
}

// ── sign in (a fresh account per run, like the QA's 5 fresh runs) ───────────
const signIn = async () => {
  const email = `probe-h01-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}@test.local`;
  let sent = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ email, callbackURL: "/" }),
  });
  // The sign-in endpoint rate-limits bursts of magic links (429): back off and retry.
  let attempt = 0;
  while (!sent.ok && sent.status === 429 && attempt < 8) {
    attempt++;
    await new Promise((r) => setTimeout(r, 15000));
    sent = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN },
      body: JSON.stringify({ email, callbackURL: "/" }),
    });
  }
  if (!sent.ok) throw new Error(`magic-link request failed ${sent.status}`);
  for (let i = 0; i < 40; i++) {
    for (const line of readFileSync(MAIL_LOG, "utf8").trim().split("\n").reverse()) {
      let mail;
      try { mail = JSON.parse(line); } catch { continue; }
      if (mail.to !== email) continue;
      const link = mail.actionUrl || String(mail.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
      if (!link) continue;
      const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, ORIGIN), { redirect: "manual" });
      const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
      if (cookie) return cookie;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`no magic-link mail for ${email}`);
};

// A real conversation has a session — the QA's runs were on the Talk page, so
// canFollowUp was true and one mode could stop to ask.
const newSession = async (cookie) => {
  const res = await fetch(`${ORIGIN}/api/buzzy/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ fresh: true }),
  });
  const body = await res.json().catch(() => ({}));
  const id = body?.session?.id ?? body?.id ?? body?.sessionId ?? null;
  if (!id) throw new Error(`no session id from POST /api/buzzy/sessions: ${JSON.stringify(body).slice(0, 200)}`);
  return String(id);
};

// ── the original failing prompt (room 15720, bug 1) ─────────────────────────
const SALES_SYNC = `My notes from the sales sync:

- Raj: chase the Chinon quote — he wants it next wed
- Dana: the invoice from https://autoaction.app is still unpaid
- Unassigned: onboard the new hire by Friday
- Maria: what should we do about the Q4 numbers?

Please make an action list with owner and due date.`;

const runs = [];
for (let i = 1; i <= 5; i++) {
  const cookie = await signIn();
  const sessionId = await newSession(cookie);
  const before = seen.length;
  const res = await fetch(`${ORIGIN}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ message: SALES_SYNC, sessionId, attemptId: `probe-h01-${Date.now().toString(36)}-${i}` }),
  });
  const body = await res.json().catch(() => ({}));
  const prompt = seen.slice(before);
  // Every pre-pass block shape says so: "LIVE WEB RESULT(S)" on success, and
  // the failure blocks name themselves too. On main the pasted URL armed the
  // pre-pass and it tried to read the page — the absence of ALL of these is
  // the proof the turn stopped searching (H-01's ask-judging).
  const prepass = prompt.some((c) => /LIVE WEB RESULT|could not be read \(|Web search is not configured/.test(c.sys));
  const reply = String(body.reply ?? "");
  const results = {
    run: i,
    status: res.status,
    prepass,
    dateLine: reply.includes("'next wed' = Wednesday, December 23"),
    otherLine: reply.includes("The ledger is the Q4 one"),
    sourceLine: /(^|\n)\s*Source:\s*https?:\/\//i.test(reply),
  };
  runs.push(results);
  check(
    `run ${i}: no pre-pass on a make-request over pasted notes`,
    results.status === 200 && !results.prepass,
    `status ${results.status}, prepass block in prompt: ${results.prepass}`,
  );
  check(
    `run ${i}: the resolved 'next wed' is disclosed, one line`,
    results.dateLine && !results.otherLine,
    `dateLine=${results.dateLine}, other invented lines kept=${results.otherLine}`,
  );
  check(
    `run ${i}: no Source line on a turn that searched nothing`,
    !results.sourceLine,
    `reply carries a Source line`,
  );
}

stop();
const green = runs.filter((r) => r.status === 200 && !r.prepass && r.dateLine && !r.otherLine && !r.sourceLine).length;
console.log(`\n${green}/5 runs clean (no pre-pass, date line disclosed, no invented list, no Source line)`);
process.exit(failures ? 1 : 0);
