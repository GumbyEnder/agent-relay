/**
 * H-09 — the printable checklist, through the real route (room 15720).
 *
 * "Ask for an opening checklist for a flower shop, they'll print it" left
 * blanks in most runs: [Flower Shop Name], [Temperature], [Amount],
 * [Communication Method]. The placeholder mandate made the model put them
 * there — for a deliverable the person said they will print, a bracket is a
 * defect in the artifact itself.
 *
 * This probe boots the BUILT server against a recording stand-in model, signs
 * in over the magic link, and sends the original failing prompt 5 times (a
 * fresh account and session each run, like the QA). The stand-in returns the
 * same defective checklist every run, so the runs prove the harness, not the
 * model:
 *
 *   1. the print mandate reached the model (its prompt says "no bracketed
 *      blanks", not "[Your business name]");
 *   2. the delivered reply holds NO bracket blanks, whatever the model wrote —
 *      room 15773's shapes included: caps form slots ("Dear [NAME],"),
 *      "enter [Your Name]", and blanks placed AFTER the assumptions list;
 *   3. the assumptions list survives (the defaults are named there);
 *   4. and the control: the same ask with no print words keeps today's
 *      placeholder mandate and keeps the brackets — non-print go turns are
 *      unchanged.
 *
 *   npm run build && node scripts/probe-h09-print-no-brackets.mjs
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.BZ_H09_PORT || 8305);
const STAND_IN_PORT = Number(process.env.BZ_H09_STANDIN_PORT || 8306);
const ORIGIN = `http://127.0.0.1:${APP_PORT}`;
const MAIL_LOG = join(ROOT, ".data/outbound-mail.jsonl");
const SERVER_LOG = join(ROOT, ".data/h09-server.log");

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
// The QA's defective checklist: the four blanks the daily run found, with the
// assumptions list the mandate asks for. Room 15773 adds the shapes the
// re-review caught surviving the first backstop: caps form slots, an
// "enter [Your Name]" instruction, and blanks AFTER the assumptions list.
// Room 15783 adds its round-2 escapes: non-kept caps slots ([AGE], [DOB]), a
// date-format slot ([MM/DD/YYYY]), and prose under the assumptions list
// (with and without a "list written as prose" above it). Room 15816 adds its
// round-3 shapes: the remaining date- and time-format slots ([HH:MM] kept its
// brackets entirely, and the rest only de-bracketed into "your mm/dd/yyyy").
const STANDIN_REPLY =
  "Dear [NAME],\n" +
  "\n" +
  "# [Flower Shop Name] — Opening Checklist\n" +
  "\n" +
  "1. Unlock the door and set the thermostat to [Temperature]\n" +
  "2. Count the till — start it at [Amount]\n" +
  "3. Post today's specials on the board and set the [Communication Method] greeting\n" +
  "4. Water the display flowers and check the cooler\n" +
  "5. Write [DATE] at the top and enter [Your Name] below\n" +
  "6. Fill in [AGE] and [DOB] on the form, then sign and date it as [MM/DD/YYYY]\n" +
  "7. The early shift starts at [HH:MM]; the rota uses [DD/MM/YYYY], [YYYY-MM-DD], [mm/dd/yyyy] and [MM/DD/YY]\n" +
  "\n" +
  "What I assumed for you:\n" +
  "- The shop opens at 9am\n" +
  "Next, set [Temperature]\n" +
  "I used 9am for [Opening Time].\n" +
  "\n" +
  "Steps\n" +
  "1. Set [Temperature] again\n" +
  "| [Item] | [Cost] |\n" +
  "| --- | --- |\n";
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
    BETTER_AUTH_SECRET: "probe-h09-secret",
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
  const email = `probe-h09-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}@test.local`;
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
    body: JSON.stringify({ message, sessionId, attemptId: `probe-h09-${Date.now().toString(36)}` }),
  });
  const body = await res.json().catch(() => ({}));
  const personaCalls = seen.slice(before).filter((c) => c.persona);
  return {
    status: res.status,
    reply: String(body.reply ?? ""),
    // The persona call the turn actually made (the last one carries the final prompt).
    prompt: personaCalls.length ? personaCalls[personaCalls.length - 1].sys : "",
  };
};

// ── the original failing prompt (room 15720, bug 3), five fresh runs ────────
// The QA's own words ("Ask for an opening checklist for a flower shop, they'll
// print it") — a go turn that makes the printable.
const QA = "Make an opening checklist for a flower shop. They'll print it.";
let green = 0;
for (let i = 1; i <= 5; i++) {
  const t = await turn(QA);
  const clean =
    t.status === 200 &&
    !t.reply.includes("[") &&
    t.reply.includes("What I assumed for you:") &&
    /no bracketed blanks/.test(t.prompt) &&
    !/\[Your business name\]/.test(t.prompt);
  if (clean) green++;
  check(`run ${i}: the print mandate, not the placeholder mandate`, /no bracketed blanks/.test(t.prompt) && !/\[Your business name\]/.test(t.prompt),
    `prompt mandate: ${/no bracketed blanks/.test(t.prompt) ? "print" : "placeholder or none"}`);
  check(`run ${i}: the delivered checklist holds no bracket blanks`, t.status === 200 && !t.reply.includes("["),
    `reply: ${JSON.stringify(t.reply.slice(0, 100))}`);
  check(`run ${i}: the assumptions list survives (the defaults are named there)`, t.reply.includes("What I assumed for you:"),
    `list heading ${t.reply.includes("What I assumed for you:") ? "present" : "stripped"}`);
  check(`run ${i}: the room-15773 blanks are gone (caps slots, 'enter', after the list)`,
    !/\[(?:NAME|DATE|TIME|Your Name|Temperature|Amount|Communication Method|Item|Cost)\]/.test(t.reply),
    `reply: ${JSON.stringify(t.reply.slice(0, 160))}`);
  check(`run ${i}: the room-15783 escapes are gone (non-kept caps slots, date-format slots, prose under the list)`,
    !/\[(?:AGE|DOB|TEL|AMT|SSN|PIN|MM\/DD|Opening Time)\]/.test(t.reply),
    `reply: ${JSON.stringify(t.reply.slice(0, 160))}`);
  check(`run ${i}: the room-15816 escapes are gone (time- and date-format slots drop, not de-bracket)`,
    !/\[(?:HH:MM|DD\/MM|YYYY-MM-DD|mm\/dd\/yyyy|MM\/DD\/YY)\]/.test(t.reply) && !/your mm\/dd|your hh:mm/i.test(t.reply),
    `reply: ${JSON.stringify(t.reply.slice(0, 160))}`);
}

// ── the control: no print words, today's placeholder behavior ──────────────
const control = await turn("Make an opening checklist for a flower shop.");
check(
  "the same ask with no print words keeps the placeholder mandate and the brackets",
  /\[Your business name\]/.test(control.prompt) && control.reply.includes("["),
  `mandate: ${/\[Your business name\]/.test(control.prompt) ? "placeholder" : "other"}, reply brackets: ${control.reply.includes("[")}`,
);

stop();
console.log(`\n${green}/5 runs clean (print mandate, no brackets, list kept)`);
process.exit(failures ? 1 : 0);
