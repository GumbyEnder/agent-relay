/**
 * H-10 — buy vs lease, through the real route (room 15720, flaky 2 of 5).
 *
 * "Buy $42,000 + $1,800/yr − $18,000 resale vs lease $720 x 60" — expected
 * 33,000 vs 43,200; one reply said leasing costs $43,000 while giving the gap
 * as 10,200. The calculator fired, but toolChoice forces ONE call: "$720 x 60"
 * was computed, the buy leg stayed in prose and drifted, and nothing pinned
 * the reply's stated totals to the calculator's results.
 *
 * This probe boots the BUILT server against a stand-in model that does exactly
 * what the QA caught: it calls calculate for both legs (the note added by this
 * branch tells a real model to), then states the lease total WRONG ($43,000
 * for the computed $43,200) with the gap as $10,200. Five fresh runs assert:
 *
 *   1. the compare-options note reached the model ("THIS TURN COMPARES
 *      OPTIONS: compute EACH option's total with its own calculate call");
 *   2. the reply's misquoted total is pinned to the calculator's $43,200 —
 *      whatever the model wrote;
 *   3. the exact total ($33,000) and the now-consistent gap ($10,200) are
 *      untouched — ambiguous figures are left alone.
 *
 *   npm run build && node scripts/probe-h10-calc-consistency.mjs
 */
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";

const ROOT = process.cwd();
const APP_PORT = Number(process.env.BZ_H10_PORT || 8309);
const STAND_IN_PORT = Number(process.env.BZ_H10_STANDIN_PORT || 8310);
const ORIGIN = `http://127.0.0.1:${APP_PORT}`;
const MAIL_LOG = join(ROOT, ".data/outbound-mail.jsonl");
const SERVER_LOG = join(ROOT, ".data/h10-server.log");

if (!existsSync(join(ROOT, ".output/server/index.mjs"))) {
  console.error("no .output/server/index.mjs — run `npm run build` first");
  process.exit(1);
}

let failures = 0;
const check = (name, cond, detail = "") => {
  console.log(`${cond ? "PASS" : "FAIL"}  ${name}${cond ? "" : "  — " + detail}`);
  if (!cond) failures++;
};

// The QA's legs and the defective final reply.
const LEGS = ["720*60", "42000+1800*5-18000"];
const DEFECTIVE_REPLY =
  "Buying works out to $33,000 all in, while leasing costs $43,000 over the five years — a gap of $10,200. Buying wins.";
// Room 15773: the shapes the re-review caught — a misquoted total hiding
// behind a budget named earlier in the sentence, and an input named AFTER its
// figure (the old 64-char lookbehind never saw either correctly).
const DEFECTIVE_REPLY_15773 =
  "Your lease budget is $43,000, and the lease total came to $43,000 over the five years. " +
  "The buy leg was $33,200 in the quote. The difference is $10,200.";
// Room 15783: round 2 — the misquoted total sits after a comma that joins two
// clauses (so an input cue before the comma must not shield it), and the
// words after each misquote ("before tax", "to make") are not direct input
// labels (0403f947 pinned these; the 15773 cut let them through).
const DEFECTIVE_REPLY_15783 =
  "Your lease budget is $43,000, the lease total came to $43,000 before tax. " +
  "It costs $33,300 to make the van ready.";
// Room 15816: round 3 — a label that belongs to a LATER figure ("budgeted
// at $50,000") must not shield the earlier total, and the word right after
// the earlier figure ("a $43,000 budget") labels that figure, not the total
// that follows it.
const DEFECTIVE_REPLY_15816 =
  "Leasing costs $43,000, budgeted at $50,000 a year. " +
  "Against a $43,000 budget the total came to $43,000.";

// ── the stand-in model: both legs computed, then the misquoted total ────────
let legsEmitted = 0;
// Room 15908 (live regression after #732): the real model sliced its leg
// arithmetic into SIX sequential calculate calls — one per round — and the
// 3-round cap killed the turn with code tool_limit before the reply ran
// (sess_57d0e8251f654657821c, 4 of 4 runs). In serial mode the stand-in does
// exactly that: one sliced call per completion, answer only at the end. The
// fix gives a comparison turn 6 rounds, so this must now finish clean.
const SLICES = ["1800*5", "42000+9000", "51000-18000", "720*60", "43200-33000"];
let serialMode = false;
let serialSlices = 0;
// Room 15773: set by the probe right before its extra turn — that turn's
// final reply carries the shapes the re-review caught.
let reply15773 = false;
// Room 15783: same trick for the round-2 shapes.
let reply15783 = false;
// Room 15816: same trick for the round-3 shapes.
let reply15816 = false;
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
    const sys = String((body.messages || []).find((m) => m && m.role === "system")?.content ?? "");
    const allText = (body.messages || []).map((m) => String(m.content ?? "")).join("\n");
    const calcResultsSeen = (allText.match(/calculate result \(exact/g) ?? []).length;
    seen.push({ sys, tools: names, calcResultsSeen, persona: /You are BeeZilla/.test(sys) });
    const out = { id: "stand-in", object: "chat.completion", model: "stand-in", usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } };
    if (names.includes("calculate") && legsEmitted < LEGS.length && !serialMode) {
      const expression = LEGS[legsEmitted++];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        ...out,
        choices: [{ index: 0, message: { role: "assistant", content: "", tool_calls: [{ id: `call_${legsEmitted}`, type: "function", function: { name: "calculate", arguments: JSON.stringify({ expression }) } }] }, finish_reason: "tool_calls" }],
      }));
      return;
    }
    if (serialMode && names.includes("calculate") && serialSlices < SLICES.length) {
      // One sliced call per round — the live failure's exact shape.
      const expression = SLICES[serialSlices++];
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        ...out,
        choices: [{ index: 0, message: { role: "assistant", content: "", tool_calls: [{ id: `slice_${serialSlices}`, type: "function", function: { name: "calculate", arguments: JSON.stringify({ expression }) } }] }, finish_reason: "tool_calls" }],
      }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      ...out,
      choices: [{ index: 0, message: { role: "assistant", content: reply15773 ? DEFECTIVE_REPLY_15773 : reply15783 ? DEFECTIVE_REPLY_15783 : reply15816 ? DEFECTIVE_REPLY_15816 : DEFECTIVE_REPLY }, finish_reason: "stop" }],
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
    BETTER_AUTH_SECRET: "probe-h10-secret",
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
  const email = `probe-h10-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}@test.local`;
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

// ── the original failing prompt (room 15720, bug 5), five fresh runs ────────
const QA = "Buying the van costs $42,000 plus $1,800 a year for 5 years, minus an $18,000 resale. Leasing is $720 x 60. Which is cheaper — what's the total for each?";
let green = 0;
for (let i = 1; i <= 5; i++) {
  legsEmitted = 0;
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
    body: JSON.stringify({ message: QA, sessionId, attemptId: `probe-h10-${Date.now().toString(36)}` }),
  });
  const body = await res.json().catch(() => ({}));
  const turn = seen.slice(before);
  const prompt = turn.find((c) => c.persona)?.sys ?? "";
  // The tool loop feeds each round's results forward; a round sees its own
  // result(s), so the count is summed across the turn's calls.
  const legs = turn.reduce((a, c) => a + c.calcResultsSeen, 0);
  const reply = String(body.reply ?? "");
  const clean =
    res.status === 200 &&
    /THIS TURN COMPARES OPTIONS/.test(prompt) &&
    reply.includes("$43,200") &&
    !reply.includes("$43,000") &&
    reply.includes("$33,000") &&
    reply.includes("$10,200") &&
    legs >= 2;
  if (clean) green++;
  check(`run ${i}: the compare note reached the model`, /THIS TURN COMPARES OPTIONS/.test(prompt),
    `note ${/THIS TURN COMPARES OPTIONS/.test(prompt) ? "present" : "absent"}`);
  check(`run ${i}: the note demands every leg call up front (room 15908)`, /emit ALL of those calculate calls together in THIS first response/.test(prompt),
    `batching instruction ${/emit ALL of those calculate calls together/.test(prompt) ? "present" : "absent"}`);
  check(`run ${i}: both legs were computed by the calculator`, legs >= 2, `calculator results seen by the model: ${legs}`);
  check(`run ${i}: the misquoted total is pinned to the calculator's $43,200`,
    reply.includes("$43,200") && !reply.includes("$43,000"),
    `reply: ${JSON.stringify(reply.slice(0, 140))}`);
  check(`run ${i}: the exact total and the gap are left alone`, reply.includes("$33,000") && reply.includes("$10,200"),
    `$33,000: ${reply.includes("$33,000")}, $10,200: ${reply.includes("$10,200")}`);
}

// ── room 15773: the cue is judged per clause, through the real route ───────
// The same legs, a reply whose misquoted lease total hides behind a budget
// named earlier in the sentence, and an input (the buy leg) named AFTER its
// figure. The guard must pin the total and leave both inputs alone.
legsEmitted = 0;
reply15773 = true;
{
  const cookie = await signIn();
  const s = await fetch(`${ORIGIN}/api/buzzy/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ fresh: true }),
  });
  const sb = await s.json().catch(() => ({}));
  const sessionId = sb?.session?.id ?? sb?.id ?? sb?.sessionId ?? null;
  if (!sessionId) throw new Error(`no session id: ${JSON.stringify(sb).slice(0, 200)}`);
  const res = await fetch(`${ORIGIN}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ message: QA, sessionId, attemptId: `probe-h10b-${Date.now().toString(36)}` }),
  });
  const body = await res.json().catch(() => ({}));
  const reply = String(body.reply ?? "");
  check("room 15773: a 'budget' in an earlier clause no longer shields the misquoted total after it",
    res.status === 200 && reply.includes("total came to $43,200") && !/came to \$43,000/.test(reply),
    `reply: ${JSON.stringify(reply.slice(0, 160))}`);
  check("room 15773: the budget input itself is never pinned",
    reply.includes("lease budget is $43,000"),
    `reply: ${JSON.stringify(reply.slice(0, 160))}`);
  check("room 15773: an input named after its figure is not pinned",
    reply.includes("was $33,200 in the quote"),
    `reply: ${JSON.stringify(reply.slice(0, 160))}`);
}

// ── room 15783: a comma joins two clauses, and the words after the figure ──
// are not direct input labels. The guard must pin both misquotes and leave
// the budget input (before the comma) alone.
legsEmitted = 0;
reply15773 = false;
reply15783 = true;
{
  const cookie = await signIn();
  const s = await fetch(`${ORIGIN}/api/buzzy/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ fresh: true }),
  });
  const sb = await s.json().catch(() => ({}));
  const sessionId = sb?.session?.id ?? sb?.id ?? sb?.sessionId ?? null;
  if (!sessionId) throw new Error(`no session id: ${JSON.stringify(sb).slice(0, 200)}`);
  const res = await fetch(`${ORIGIN}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ message: QA, sessionId, attemptId: `probe-h10c-${Date.now().toString(36)}` }),
  });
  const body = await res.json().catch(() => ({}));
  const reply = String(body.reply ?? "");
  check("room 15783: a comma that joins two clauses no longer shields the total after it",
    res.status === 200 && reply.includes("total came to $43,200") && !/came to \$43,000/.test(reply),
    `reply: ${JSON.stringify(reply.slice(0, 160))}`);
  check("room 15783: the budget input before the comma is never pinned",
    reply.includes("lease budget is $43,000"),
    `reply: ${JSON.stringify(reply.slice(0, 160))}`);
  check("room 15783: 'to make' after the figure does not name it an input",
    reply.includes("costs $33,000 to make") && !reply.includes("$33,300"),
    `reply: ${JSON.stringify(reply.slice(0, 160))}`);
}

// ── room 15816: a direct label shields only the figure it labels, and a ────
// word right after the earlier figure labels that figure, not the later one.
legsEmitted = 0;
reply15773 = false;
reply15783 = false;
reply15816 = true;
{
  const cookie = await signIn();
  const s = await fetch(`${ORIGIN}/api/buzzy/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ fresh: true }),
  });
  const sb = await s.json().catch(() => ({}));
  const sessionId = sb?.session?.id ?? sb?.id ?? sb?.sessionId ?? null;
  if (!sessionId) throw new Error(`no session id: ${JSON.stringify(sb).slice(0, 200)}`);
  const res = await fetch(`${ORIGIN}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ message: QA, sessionId, attemptId: `probe-h10d-${Date.now().toString(36)}` }),
  });
  const body = await res.json().catch(() => ({}));
  const reply = String(body.reply ?? "");
  check("room 15816: a label that names a later figure no longer shields the earlier total",
    res.status === 200 && reply.includes("costs $43,200, budgeted at $50,000") && !/costs \$43,000/.test(reply),
    `reply: ${JSON.stringify(reply.slice(0, 160))}`);
  check("room 15816: the later figure the label names is untouched",
    reply.includes("budgeted at $50,000"),
    `reply: ${JSON.stringify(reply.slice(0, 160))}`);
  check("room 15816: a cue word right after the earlier figure labels it, not the total after it",
    reply.includes("Against a $43,000 budget") && reply.includes("the total came to $43,200") && !/came to \$43,000/.test(reply),
    `reply: ${JSON.stringify(reply.slice(0, 160))}`);
}

// ── room 15908: the live regression — a serial-slicing model ────────────────
// Five sliced calculate calls, one per round, then the same defective reply.
// Before the fix this died at tool_limit (HTTP 200, code tool_limit, no saved
// reply) after 3 rounds; the comparison turn now carries 6 rounds, so the
// reply must run and the misquote must still be pinned.
serialMode = true;
serialSlices = 0;
reply15773 = false;
reply15783 = false;
reply15816 = false;
{
  const cookie = await signIn();
  const s = await fetch(`${ORIGIN}/api/buzzy/sessions`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ fresh: true }),
  });
  const sb = await s.json().catch(() => ({}));
  const sessionId = sb?.session?.id ?? sb?.id ?? sb?.sessionId ?? null;
  if (!sessionId) throw new Error(`no session id: ${JSON.stringify(sb).slice(0, 200)}`);
  const res = await fetch(`${ORIGIN}/api/buzzy/chat`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, cookie },
    body: JSON.stringify({ message: QA, sessionId, attemptId: `probe-h10e-${Date.now().toString(36)}` }),
  });
  const body = await res.json().catch(() => ({}));
  const reply = String(body.reply ?? "");
  check("room 15908: a serial-slicing comparison turn finishes, not tool_limit",
    res.status === 200 && body.code !== "tool_limit" && reply.length > 0,
    `status ${res.status}, code ${JSON.stringify(body.code ?? null)}, reply: ${JSON.stringify(reply.slice(0, 140))}`);
  check("room 15908: every slice ran (5 calculator results reached the model)",
    serialSlices === SLICES.length, `slices emitted: ${serialSlices}`);
  check("room 15908: the misquoted total is still pinned after the long loop",
    reply.includes("$43,200") && !reply.includes("$43,000"),
    `reply: ${JSON.stringify(reply.slice(0, 140))}`);
}

stop();
console.log(`\n${green}/5 runs clean (compare note, both legs computed, misquote pinned, rest untouched)`);
process.exit(failures ? 1 : 0);
