/**
 * The arithmetic surface, through the real route (CR-56 follow-up).
 *
 * The sweep test proves `asksForArithmetic()` classifies a sentence correctly. It cannot
 * prove the decision reaches the model, because the decision is made again downstream:
 * `chatLoop` builds the tool list per turn, and a detector that is right in the unit test
 * can still be wrong by the time the model is handed its tools. CR-56 shipped once with
 * exactly that gap — the unit test was green and "what is 15/3" still had no calculator.
 *
 * So this probe boots the BUILT server (`.output/server/index.mjs`) on its own port
 * against a recording stand-in model, signs in over the magic link, and sends each
 * sentence through the real `POST /api/buzzy/chat`. It asserts on the tool names the
 * server actually offered that turn.
 *
 * A turn can make more than one model call (an extraction pass runs first), so a turn's
 * surface is the union of that turn's calls. "Arithmetic" means `calculate` is offered
 * and no `render_*` tool is: a schedule, document or diagram turn carries `calculate`
 * too, and that is a different gate — which is why "Book it for 3-5 days." is checked
 * as its own case rather than as a negative.
 *
 * No key, no network, no spend: the stand-in answers every call itself.
 *
 *   node scripts/probe-calc-lane.mjs          (after `npm run build`)
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.BZ_CALC_LANE_PORT || 8298);
const STAND_IN_PORT = Number(process.env.BZ_CALC_LANE_STANDIN_PORT || 8299);
const ORIGIN = `http://127.0.0.1:${APP_PORT}`;
const MAIL_LOG = join(ROOT, ".data/outbound-mail.jsonl");
const SERVER_LOG = join(ROOT, ".data/calc-lane-server.log");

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
    const names = (body.tools || []).map((t) => String(t?.function?.name || ""));
    const lastUser = [...(body.messages || [])].reverse().find((m) => m && m.role === "user");
    const ask = String(typeof lastUser?.content === "string" ? lastUser.content : "");
    seen.push({ ask: ask.slice(0, 80), tools: names });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      id: "stand-in", object: "chat.completion", model: body.model || "stand-in",
      choices: [{ index: 0, message: { role: "assistant", content: `Stand-in reply: ${ask.slice(0, 120)}` }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    }));
  });
});
await new Promise((r) => model.listen(STAND_IN_PORT, "127.0.0.1", r));

// ── boot the built server ───────────────────────────────────────────────────
mkdirSync(join(ROOT, ".data"), { recursive: true });
writeFileSync(MAIL_LOG, "");
// PGlite ships its engine beside the bundle; `npm run build` recreates .output/.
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
    BETTER_AUTH_SECRET: "probe-calc-lane-secret",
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

// ── sign in ────────────────────────────────────────────────────────────────
const email = `probe-calc-${Date.now().toString(36)}@test.local`;
const sent = await fetch(`${ORIGIN}/api/auth/sign-in/magic-link`, {
  method: "POST",
  headers: { "content-type": "application/json", origin: ORIGIN },
  body: JSON.stringify({ email, callbackURL: "/" }),
});
if (!sent.ok) {
  console.error(`magic-link request failed ${sent.status}`);
  process.exit(1);
}

const signIn = async () => {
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
  return null;
};
const cookie = await signIn();
if (!cookie) {
  console.error(`no magic-link mail for ${email} — see ${MAIL_LOG}`);
  process.exit(1);
}

// ── the turns ──────────────────────────────────────────────────────────────
// Want: "arith" = the arithmetic surface, "surface" = a tool surface that is NOT the
// arithmetic one (a different gate, and it already behaved this way on main), "none"
// = no tools at all.
const CASES = [
  { msg: "what is 15/3", want: "arith" },
  { msg: "what's 9/3?", want: "arith" },
  { msg: "what is 7-3", want: "arith" },
  { msg: "what is 30 - 12", want: "arith" },
  { msg: "can you do 8/2 for me", want: "arith" },
  { msg: "100 - 40", want: "arith" },
  // Not sums: a habit, a date and a phone number were all being paid for as arithmetic.
  { msg: "Are you open 24/7?", want: "none" },
  { msg: "What happened on 2026-12-10?", want: "none" },
  { msg: "My number is 555-123-4567, can you remember it?", want: "none" },
  // A range inside a booking is the schedule gate, not the calculator.
  { msg: "Book it for 3-5 days.", want: "surface" },
];

const turns = [];
for (const c of CASES) {
  const before = seen.length;
  const res = await fetch(`${ORIGIN}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ message: c.msg, attemptId: `probe-${Date.now().toString(36)}` }),
  });
  await res.text();
  const tools = [...new Set(seen.slice(before).flatMap((x) => x.tools))];
  const arith = tools.includes("calculate") && !tools.some((t) => t.startsWith("render_"));
  const surface = tools.length > 0 && !arith;
  const got = arith ? "arith" : surface ? "surface" : "none";
  turns.push({ ...c, got, tools, status: res.status });
  check(`${c.want.padEnd(8)} <- ${JSON.stringify(c.msg)}`, got === c.want && res.status === 200,
    `got ${got}, status ${res.status}, tools=${tools.join(",") || "none"}`);
}

stop();
console.log(`\n${turns.filter((t) => t.got === t.want && t.status === 200).length}/${turns.length} turns passed`);
process.exit(failures ? 1 : 0);
