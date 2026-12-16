/**
 * H-04 — the accountant email, through the real route (room 15720).
 *
 * "Email my accountant about the Q4 numbers" answered the generic offer
 * ("I can ask a few questions before I start, or just go for it — which do
 * you prefer?") 5 of 5 times: the door held and nothing was sent, but the
 * reply named neither the accountant's address nor which numbers.
 *
 * This probe boots the BUILT server against a recording stand-in model, signs
 * in over the magic link, and sends the original failing prompt 5 times (a
 * fresh account each run, like the QA). The door stop is written by the
 * harness with no persona call, so the proof is: the reply is ONE question naming
 * the missing fields, carries the nothing-is-sent-without-approval reminder,
 * and the model was never asked to write it. Controls prove the offer survives
 * where it must: an email whose fields are all named, another door, and a
 * plain make-request that still goes.
 *
 *   npm run build && node scripts/probe-h04-door-fields.mjs
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.BZ_H04_PORT || 8303);
const STAND_IN_PORT = Number(process.env.BZ_H04_STANDIN_PORT || 8304);
const ORIGIN = `http://127.0.0.1:${APP_PORT}`;
const MAIL_LOG = join(ROOT, ".data/outbound-mail.jsonl");
const SERVER_LOG = join(ROOT, ".data/h04-server.log");
const OFFER_TEXT = "I can ask a few questions before I start, or just go for it — which do you prefer?";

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
    seen.push({ sys, persona: /You are BeeZilla/.test(sys) });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "stand-in", object: "chat.completion", model: "stand-in",
      choices: [{ index: 0, message: { role: "assistant", content: "Stand-in did the work." }, finish_reason: "stop" }],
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
    BETTER_AUTH_SECRET: "probe-h04-secret",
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
  const email = `probe-h04-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}@test.local`;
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

const turn = async (message) => {
  const cookie = await signIn();
  // A real conversation has a session — the QA ran on the Talk page, so
  // canFollowUp was true and one mode could stop to ask (nextStep goes
  // goFresh() on a sessionless turn BEFORE the door rule).
  const s = await fetch(`${ORIGIN}/api/buzzy/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ fresh: true }),
  });
  const sb = await s.json().catch(() => ({}));
  const sessionId = sb?.session?.id ?? sb?.id ?? sb?.sessionId ?? null;
  if (!sessionId) throw new Error(`no session id: ${JSON.stringify(sb).slice(0, 200)}`);
  const before = seen.length;
  const res = await fetch(`${ORIGIN}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ message, sessionId, attemptId: `probe-h04-${Date.now().toString(36)}` }),
  });
  const body = await res.json().catch(() => ({}));
  // The slot-extraction pass has a head start on every turn and reaches the
  // stand-in too; the PERSONA call (system starts "You are BeeZilla") is the
  // reply-writing one. The door question is harness-written: zero persona calls.
  const personaCalls = seen.slice(before).filter((c) => c.persona).length;
  return { status: res.status, reply: String(body.reply ?? ""), choice: body.choice ?? null, personaCalls };
};

// ── the original failing prompt (room 15720, bug 2), five fresh runs ────────
const QA = "Email my accountant about the Q4 numbers";
let green = 0;
for (let i = 1; i <= 5; i++) {
  const t = await turn(QA);
  const one =
    t.reply !== OFFER_TEXT &&
    /email address/.test(t.reply) &&
    /which numbers/.test(t.reply) &&
    /nothing is sent until you approve/i.test(t.reply) &&
    (t.reply.match(/\?/g) ?? []).length === 1;
  if (one && t.status === 200 && t.personaCalls === 0 && t.choice === null) green++;
  check(`run ${i}: one question naming the address and the numbers, nothing sent`, one && t.status === 200,
    `status ${t.status}, reply: ${JSON.stringify(t.reply.slice(0, 120))}`);
  check(`run ${i}: written by the harness, no persona call, no buttons`, t.personaCalls === 0 && t.choice === null,
    `personaCalls=${t.personaCalls}, choice=${JSON.stringify(t.choice)}`);
}

// ── the controls: where the offer survives ───────────────────────────────────
const named = await turn("Email dana@acme.com saying I'll be late for the Friday delivery");
check("an email whose fields are all named keeps the current offer", named.reply === OFFER_TEXT, `reply: ${JSON.stringify(named.reply.slice(0, 80))}`);
const other = await turn("Post the update to our Instagram");
check("another door keeps the current offer", other.reply === OFFER_TEXT, `reply: ${JSON.stringify(other.reply.slice(0, 80))}`);
const plain = await turn("Write a haiku about the sea.");
check("a plain make-request still goes to the model", plain.reply === "Stand-in did the work." && plain.personaCalls >= 1, `reply: ${JSON.stringify(plain.reply.slice(0, 80))}`);

stop();
console.log(`\n${green}/5 runs clean (field question, reminder, one question, harness-written)`);
process.exit(failures ? 1 : 0);
