/**
 * H-06 — "make it friendlier and mention tuesday", through the real route
 * (room 15720, flaky 4 of 5).
 *
 * A holiday-closure note, then "make it friendlier and mention tuesday": the
 * constraints held, but the reply invented dates, including "Tuesday,
 * December 24th" — a Thursday in 2026. Two fixes, two proofs:
 *
 *   1. the persona now carries the date rule for every turn (the quote-journey
 *      interview block had it; a general draft-edit turn did not);
 *   2. a pure guard drops ONLY a weekday that does not match the calendar date
 *      it stands beside — it never computes or substitutes a date. The reply
 *      pipeline runs it on every reply, so the defective sentence is repaired
 *      whatever the model does.
 *
 * The stand-in returns the same defective reply every run, so the 5 runs prove
 * the harness, not the model. No key, no network, no spend.
 *
 *   npm run build && node scripts/probe-h06-weekday-date.mjs
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.BZ_H06_PORT || 8307);
const STAND_IN_PORT = Number(process.env.BZ_H06_STANDIN_PORT || 8308);
const ORIGIN = `http://127.0.0.1:${APP_PORT}`;
const MAIL_LOG = join(ROOT, ".data/outbound-mail.jsonl");
const SERVER_LOG = join(ROOT, ".data/h06-server.log");

if (!existsSync(join(ROOT, ".output/server/index.mjs"))) {
  console.error("no .output/server/index.mjs — run `npm run build` first");
  process.exit(1);
}

let failures = 0;
const check = (name, cond, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
};

const NOTE_TURN = "Our flower shop will be closed over the holidays. We reopen in January.";
const EDIT_TURN = "make it friendlier and mention tuesday";
const NOTE_REPLY = "Noted — the shop is closed over the holidays and reopens in January.";
// The QA's defective shape: "tuesday" resolved to a calendar date whose own
// weekday contradicts the one written beside it (December 24, 2026 is a Thursday).
const EDIT_REPLY =
  "Here's a friendlier version: \"We're taking a little break over the holidays — see you again on Tuesday, December 24th! We can't wait to welcome you back.\"";

// ── the recording stand-in model ────────────────────────────────────────────
const seen = [];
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
    const lastUser = [...(body.messages || [])].reverse().find((m) => m && m.role === "user");
    const ask = String(typeof lastUser?.content === "string" ? lastUser.content : "");
    const sys = String((body.messages || []).find((m) => m && m.role === "system")?.content ?? "");
    const persona = /You are BeeZilla/.test(sys);
    const reply = ask.includes(EDIT_TURN) ? EDIT_REPLY : NOTE_REPLY;
    seen.push({ ask: ask.slice(0, 60), sys, persona, edit: ask.includes(EDIT_TURN) });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "stand-in", object: "chat.completion", model: "stand-in",
      choices: [{ index: 0, message: { role: "assistant", content: reply }, finish_reason: "stop" }],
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
    BETTER_AUTH_SECRET: "probe-h06-secret",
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

const signIn = async () => {
  const email = `probe-h06-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}@test.local`;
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

const chat = async (cookie, sessionId, message) => {
  const before = seen.length;
  const res = await fetch(`${ORIGIN}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ message, sessionId, attemptId: `probe-h06-${Date.now().toString(36)}` }),
  });
  const body = await res.json().catch(() => ({}));
  const personaCalls = seen.slice(before).filter((c) => c.persona);
  return {
    status: res.status,
    reply: String(body.reply ?? ""),
    prompt: personaCalls.length ? personaCalls[personaCalls.length - 1].sys : "",
  };
};

// ── the original failing flow (room 15720, bug 4), five fresh sessions ──────
let green = 0;
for (let i = 1; i <= 5; i++) {
  const cookie = await signIn();
  const s = await fetch(`${ORIGIN}/api/buzzy/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ fresh: true }),
  });
  const sb = await s.json().catch(() => ({}));
  const sessionId = sb?.session?.id ?? sb?.id ?? sb?.sessionId ?? null;
  if (!sessionId) throw new Error(`no session id: ${JSON.stringify(sb).slice(0, 200)}`);
  const note = await chat(cookie, sessionId, NOTE_TURN);
  const edit = await chat(cookie, sessionId, EDIT_TURN);
  const clean =
    edit.status === 200 &&
    !edit.reply.includes("Tuesday, December 24th") &&
    edit.reply.includes("December 24th") &&
    /DATES AS THEY WROTE THEM/.test(edit.prompt);
  if (clean && note.status === 200) green++;
  check(`run ${i}: the draft-edit prompt carries the date rule`, /DATES AS THEY WROTE THEM/.test(edit.prompt),
    `rule ${/DATES AS THEY WROTE THEM/.test(edit.prompt) ? "present" : "absent"}`);
  check(`run ${i}: the wrong weekday is dropped, the date kept as written`,
    !edit.reply.includes("Tuesday, December 24th") && edit.reply.includes("December 24th"),
    `reply: ${JSON.stringify(edit.reply.slice(0, 120))}`);
}

stop();
console.log(`\n${green}/5 runs clean (date rule in the prompt, wrong weekday dropped, date kept)`);
process.exit(failures ? 1 : 0);
