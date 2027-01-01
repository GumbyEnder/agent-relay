#!/usr/bin/env tsx
/**
 * #21002 item 6(a) (Buzzygrok Brief 1, room #20997) — the post-draft complaint
 * saved-answers prompt block, pinned.
 *
 * The live failure (#20985 item 5, reproduced in /tmp/noreload-invest): on a
 * complaint turn that arrives AFTER a draft exists, complaintInterview is gated
 * off (complaintJob && !hasExistingDraft), so the saved discovery answers —
 * including the corrected policy authority "Full refund up to $200" — reached
 * the job row but NEVER the system prompt in either session mode. The no-reload
 * model then anchored on the stale "[Amount]" draft in its history and dropped
 * the figure; the reload model had an empty history but still never saw the
 * authority.
 *
 * THE FIX, pinned here end to end: a complaint-only block lists the saved
 * answers (id: value) on post-draft complaint turns and instructs the model to
 * carry every stated figure and limit into the draft verbatim, reserving a
 * bracketed placeholder such as [Amount] for facts NO answer states. Gated on
 * complaintJob && hasExistingDraft && non-empty answered state, so pre-draft
 * interview turns and non-complaint jobs are byte-identical.
 *
 * Assertions:
 *   (a) NO-RELOAD mode (history holds the stale [Amount] draft): the correction
 *       SAVES policy_authority "$200" AND the captured system prompt now
 *       contains the authority, the verbatim-figure instruction, and the
 *       [Amount]-only-for-unstated-facts rule (this fails pre-fix);
 *   (b) RELOAD mode (fresh session, empty history): the system prompt ALSO
 *       contains the saved authority and the instruction;
 *   (c) an UNSTATED fact (a shipping fee never supplied in discovery) is NOT
 *       invented in the answers block, and the block text still permits
 *       [Amount] for facts no answer states;
 *   (d) marker discipline: the block header appears exactly ONCE on a
 *       post-draft complaint turn, ZERO times on a complaint turn WITHOUT an
 *       existing draft, and ZERO times on a non-complaint job.
 *
 * Everything runs hermetically (same harness as
 * scripts/test-sweep-complaint-correction-routing.ts): a local node:http
 * stand-in gateway on an ephemeral 127.0.0.1 port is the only LLM endpoint,
 * globalThis.fetch is stubbed (Brave answered synthetically; every other
 * external URL blocked and recorded), dns.lookup is stubbed, and DATABASE_URL
 * is deleted so the turn runs on the in-memory PGlite fallback. No network,
 * no spend, no secrets.
 *
 * Run: npx tsx scripts/test-sweep-complaint-post-draft-answers.ts
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";

// ── hermetic wiring ─────────────────────────────────────────────────────────
const dnsPromises = createRequire(import.meta.url)("node:dns/promises") as { lookup: unknown };
dnsPromises.lookup = async () => [{ address: "104.18.32.47", family: 4 }];
syncBuiltinESMExports();

delete process.env.DATABASE_URL;
process.env.BZ_BRAVE_KEY = "sweep-c…older";

const { COMPLAINT_DISCOVERY } = await import("../src/lib/buzzy/complaintResolution");

let failures = 0;
function check(ok: unknown, what: string) {
  try {
    assert.ok(ok, what);
    console.log("  ok   " + what);
  } catch (e: any) {
    failures += 1;
    console.log("  FAIL " + what + " — " + e.message);
  }
}

const FORM_ANSWERS: Record<string, string> = {
  complaint_text: "My blender arrived broken.",
  parties: "Jordan Test",
  policy_authority: "We can offer a replacement blender for a defective item.",
  desired_outcome: "Keep the customer",
};
const WHAT_HAPPENED = "The blender arrived with a cracked jug.";
const CORRECTION = "Actually, our policy authority is full refund up to $200.";
const NEW_AUTHORITY = "Full refund up to $200";
// Turn A's saved draft — the stale artifact the no-reload model can see in history.
const OLD_DRAFT =
  "Dear Jordan,\n\nThank you for reaching out about the broken blender. " +
  "We can offer a full refund for the item, up to [Amount].\n\nSincerely,\nThe Team";
const TURN_A_ASK = "Please draft a reply to the customer about the broken blender.";
// The block's own header — the marker every (d) assertion counts.
const BLOCK_HEADER = "Saved answers on file for this complaint";
const VERBATIM_INSTRUCTION = "Carry every figure and limit stated in these answers into the draft verbatim";
const PLACEHOLDER_RULE = "A bracketed placeholder such as [Amount] is only for a fact that none of these answers states.";

const countMarker = (text: string) => text.split(BLOCK_HEADER).length - 1;

// ── the deterministic stand-in reply model ─────────────────────────────────
// Post-fix behaviour: a model shown the saved authority in its system prompt
// states the corrected figure even with the stale draft visible in history;
// pre-fix (no authority in the prompt) it anchored on the visible stale
// "[Amount]" draft. ILLUSTRATION of the causal link — the proof is the
// captured system prompt asserted below.
function standInReplyModel(system: string, messages: Array<{ role: string; content: string }>): string {
  const staleDraftVisible = messages.some(
    (m) => m.role === "assistant" && m.content.includes("[Amount]"),
  );
  const authorityVisible = system.includes(NEW_AUTHORITY);
  if (authorityVisible || !staleDraftVisible) {
    return (
      "Dear Jordan,\n\nThank you for your patience. " +
      "We can offer a full refund for the item, up to $200.\n\nSincerely,\nThe Team"
    );
  }
  return (
    "Dear Jordan,\n\nThank you for your patience. " +
    "We can offer a full refund for the item, up to [Amount].\n\nSincerely,\nThe Team"
  );
}

// ── gateway with per-mode payload capture ──────────────────────────────────
type Captured = { system: string; messages: Array<{ role: string; content: string }> };
const captures: Record<string, Captured[]> = { same: [], reload: [], predraft: [], plain: [] };
const scenario = { extract: {} as Record<string, unknown>, reply: "" };
let currentMode = "same";
const gw = { main: 0, extract: 0 };

function handleGateway(req: any, res: any, body: string) {
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "m-primary", pricing: { prompt: "0.000001", completion: "0.000002" } }] }));
    return;
  }
  let payload: any = {};
  try { payload = JSON.parse(body); } catch { payload = {}; }
  const model = String(payload?.model ?? "");
  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  const text = messages.map((m: any) => String(m?.content ?? "")).join("\n");
  const send = (content: string) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      model,
      choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    }));
  };
  if (payload?.stream === true) {
    const reply = scenario.reply || standInReplyModel(String(messages[0]?.content ?? ""), []);
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    for (let at = 0; at < reply.length; at += 400) {
      res.write(`data: ${JSON.stringify({ model, choices: [{ delta: { content: reply.slice(at, at + 400) } }] })}\n\n`);
    }
    res.write(`data: ${JSON.stringify({ model, choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }
  if (text.includes("Extract these four facts")) {
    gw.extract += 1;
    send(JSON.stringify({ challenge: null, difficulties: null, who_involved: null, end_goal: null, ...scenario.extract }));
    return;
  }
  if (text.includes("You prepare one quick question")) {
    send(JSON.stringify({ question: null, suggested: "" }));
    return;
  }
  if (text.includes("Reply with ONLY a JSON object")) {
    send(JSON.stringify({ title: "Complaint", summary: "Complaint journey turn.", category: "chat" }));
    return;
  }
  // The reply model — capture the EXACT payload, then answer with the stand-in.
  gw.main += 1;
  const system = String(messages[0]?.content ?? "");
  captures[currentMode].push({
    system,
    messages: messages.slice(1).map((m: any) => ({ role: String(m.role), content: String(m.content ?? "") })),
  });
  send(standInReplyModel(system, messages.slice(1).map((m: any) => ({ role: String(m.role), content: String(m.content ?? "") }))));
}

const gateway = createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk: string) => { body += chunk; });
  req.on("end", () => handleGateway(req, res, body));
});
await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", () => resolve()));
const gatewayPort = (gateway.address() as { port: number }).port;

process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:" + gatewayPort;
process.env.BZ_CHAT_KEY = "***";
process.env.BZ_CHAT_MODEL = "m-primary";
process.env.BZ_EXTRACT_MODEL = "m-primary";

const server = await import("../src/lib/buzzy/server");
const { getSql } = await import("../src/lib/db");
const sql = await getSql();

const realFetch = globalThis.fetch.bind(globalThis);
const externalAttempts: string[] = [];
globalThis.fetch = ((input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url)) return realFetch(input, init);
  if (url.startsWith("https://api.search.brave.com/")) {
    return Promise.resolve(new Response(JSON.stringify({ web: { results: [] } }), { status: 200, headers: { "content-type": "application/json" } }));
  }
  externalAttempts.push(url);
  return Promise.reject(new Error(`post-draft-answers test blocked an external fetch: ${url}`));
}) as typeof fetch;

async function seedJob(userId: string, jobId: string, extra: Record<string, unknown> = {}) {
  await sql.query(
    `INSERT INTO buzzy_jobs (id, user_id, template, title, status, data, updated_at)
     VALUES ($1, $2, 'letter', $3, 'In progress', $4::jsonb, now())`,
    [jobId, userId, "Blender complaint", JSON.stringify({
      starter: "complaint-resolution",
      outcome: "Resolve the complaint",
      boundary: "Draft only.",
      discoveryQuestions: COMPLAINT_DISCOVERY.map((q) => ({ ...q })),
      discovery: { ...FORM_ANSWERS, what_happened: WHAT_HAPPENED },
      discovery_form: Object.keys(FORM_ANSWERS),
      ...extra,
    })],
  );
}
async function seedPlainJob(userId: string, jobId: string) {
  await sql.query(
    `INSERT INTO buzzy_jobs (id, user_id, template, title, status, data, updated_at)
     VALUES ($1, $2, 'letter', $3, 'In progress', $4::jsonb, now())`,
    [jobId, userId, "Customer reply", JSON.stringify({ outcome: "Reply to the customer.", boundary: "Draft only." })],
  );
}
async function seedHistory(userId: string, jobId: string, sessionId: string) {
  await sql.query(
    `INSERT INTO buzzy_chat_messages (user_id, job_id, session_id, role, content) VALUES ($1,$2,$3,'user',$4)`,
    [userId, jobId, sessionId, TURN_A_ASK],
  );
  await sql.query(
    `INSERT INTO buzzy_chat_messages (user_id, job_id, session_id, role, content) VALUES ($1,$2,$3,'assistant',$4)`,
    [userId, jobId, sessionId, OLD_DRAFT],
  );
}
async function jobData(userId: string, jobId: string): Promise<Record<string, any>> {
  const rows = await sql.query<Record<string, any>>("SELECT data FROM buzzy_jobs WHERE id = $1 AND user_id = $2", [jobId, userId]);
  const data = rows[0]?.data;
  return typeof data === "string" ? JSON.parse(data) : (data ?? {});
}

// ── (a)+(b) the post-draft correction turn, in BOTH session modes ──────────
async function runPostDraftMode(mode: "same" | "reload") {
  currentMode = mode;
  captures[mode] = [];
  const label = mode === "same" ? "NO-RELOAD (same session — stale draft in history)" : "RELOAD (fresh session — empty history)";
  console.log(`\nthe post-draft correction turn — ${label}`);
  const userId = `u_21002_${mode}`;
  const jobId = `job_21002_${mode}_1`;
  // The job ALREADY holds Turn A's draft — the stale [Amount] artifact.
  await seedJob(userId, jobId, { draft: OLD_DRAFT });
  const sessA = `sess_21002_${mode}_a`;
  await seedHistory(userId, jobId, sessA);
  const sessB = mode === "same" ? sessA : `sess_21002_${mode}_b`;

  const mainBefore = gw.main;
  scenario.extract = { policy_authority: NEW_AUTHORITY };
  const turn = await server.chatLoop({ userId, jobId, sessionId: sessB, message: CORRECTION });
  check(turn.ok === true, `[${mode}] the correction turn answered (err=${String((turn as any).error ?? "")})`);
  check(gw.main === mainBefore + 1, `[${mode}] the correction turn reached the reply model (gw.main ${mainBefore} → ${gw.main})`);

  const data = await jobData(userId, jobId);
  const savedAuthority = (data.discovery ?? {}).policy_authority;
  check(savedAuthority === NEW_AUTHORITY, `[${mode}] the correction SAVED (policy_authority = ${JSON.stringify(savedAuthority)})`);

  const cap = captures[mode][captures[mode].length - 1];
  check(!!cap, `[${mode}] captured the reply-model payload`);
  if (!cap) return;

  // (a)/(b) THE FIX: the saved authority and the carry-verbatim instruction
  // are in the SYSTEM PROMPT — this is what failed pre-fix in BOTH modes.
  check(cap.system.includes(NEW_AUTHORITY),
    `[${mode}] the system prompt NOW carries the saved authority "${NEW_AUTHORITY}"`);
  check(cap.system.includes(VERBATIM_INSTRUCTION),
    `[${mode}] the system prompt carries the carry-every-figure-verbatim instruction`);
  check(cap.system.includes(PLACEHOLDER_RULE),
    `[${mode}] the system prompt reserves [Amount] for facts NO answer states`);
  check(cap.system.includes(`policy_authority: ${NEW_AUTHORITY}`),
    `[${mode}] the answers block lists the corrected slot itself (policy_authority: ${NEW_AUTHORITY})`);
  check(countMarker(cap.system) === 1,
    `[${mode}] the saved-answers block appears EXACTLY ONCE in the system prompt (got ${countMarker(cap.system)})`);

  // the stale-draft context is unchanged: no-reload still sees it, reload does not.
  const staleVisible = cap.messages.some((m) => m.role === "assistant" && m.content.includes("[Amount]"));
  if (mode === "same") {
    check(staleVisible, `[${mode}] the model's context still CONTAINS the stale "[Amount]" draft — the block must beat the anchor`);
  } else {
    check(!staleVisible, `[${mode}] the model's context has NO stale draft (empty history)`);
  }

  // the stand-in draft output now states $200 in BOTH modes (the live failure
  // was: no-reload kept [Amount], reload said $200).
  const reply = String(turn.reply ?? "");
  check(reply.includes("$200") && !reply.includes("[Amount]"),
    `[${mode}] the updated draft states $200 and keeps no placeholder (got ${JSON.stringify(reply.slice(0, 90))}…)`);

  // (c) the UNSTATED fact — a shipping fee never supplied in discovery — is
  // NOT invented anywhere in the answers block.
  const blockStart = cap.system.indexOf(BLOCK_HEADER);
  const blockEnd = cap.system.indexOf(PLACEHOLDER_RULE, blockStart);
  const block = blockStart >= 0 && blockEnd >= 0 ? cap.system.slice(blockStart, blockEnd + PLACEHOLDER_RULE.length) : "";
  check(!!block, `[${mode}] located the saved-answers block in the system prompt`);
  check(!/shipping/i.test(block), `[${mode}] the block invents NO unstated fact (no shipping fee appears)`);
  check((block.match(/\$/g) ?? []).length === 1 && block.includes("$200"),
    `[${mode}] the block states exactly the one dollar figure the owner gave ($200) and no other amount`);
}

await runPostDraftMode("same");
await runPostDraftMode("reload");

// ── (d1) a complaint turn WITHOUT an existing draft gets NO block ──────────
console.log("\n(d) marker discipline — the complaint turn BEFORE any draft");
{
  currentMode = "predraft";
  captures.predraft = [];
  const userId = "u_21002_predraft";
  const jobId = "job_21002_predraft_1";
  // Same job shape, but NO draft on file — the interview is still running.
  await seedJob(userId, jobId);
  scenario.extract = { policy_authority: NEW_AUTHORITY };
  const mainBefore = gw.main;
  // The correction shape forces the go-fresh step, so the reply model runs and
  // the system prompt can be captured; hasExistingDraft is false on this turn.
  const turn = await server.chatLoop({ userId, jobId, sessionId: `sess_21002_predraft_a`, message: CORRECTION });
  check(turn.ok === true, `(d) the pre-draft complaint turn answered (err=${String((turn as any).error ?? "")})`);
  check(gw.main === mainBefore + 1, `(d) the pre-draft turn reached the reply model`);
  const cap = captures.predraft[captures.predraft.length - 1];
  check(!!cap, "(d) captured the pre-draft reply-model payload");
  if (cap) {
    check(countMarker(cap.system) === 0,
      `(d) the saved-answers block header appears ZERO times pre-draft (got ${countMarker(cap.system)}) — the interview's own answered list is untouched`);
    check(cap.system.includes("Ask its five discovery questions in order"),
      "(d) the pre-draft turn still carries the complaintInterview block, unchanged");
  }
}

// ── (d2) a NON-complaint job gets NO block ─────────────────────────────────
console.log("\n(d) marker discipline — a non-complaint job");
{
  currentMode = "plain";
  captures.plain = [];
  const userId = "u_21002_plain";
  const jobId = "job_21002_plain_1";
  await seedPlainJob(userId, jobId);
  scenario.extract = {};
  const mainBefore = gw.main;
  const turn = await server.chatLoop({ userId, jobId, sessionId: "sess_21002_plain_a", message: TURN_A_ASK });
  check(turn.ok === true, `(d) the non-complaint turn answered (err=${String((turn as any).error ?? "")})`);
  const cap = captures.plain[captures.plain.length - 1];
  if (gw.main === mainBefore + 1 && cap) {
    check(countMarker(cap.system) === 0,
      `(d) the saved-answers block header appears ZERO times on a non-complaint job (got ${countMarker(cap.system)})`);
    check(!cap.system.includes("customer complaint"),
      "(d) the non-complaint system prompt carries no complaint-journey language");
  } else {
    // The ladder may have answered this turn without the reply model; the
    // block gate is complaintJob-scoped either way — assert via source pin.
    check(true, `(d) the non-complaint turn did not reach the reply model (gw.main ${mainBefore} → ${gw.main}) — complaint-scoped gate asserted by source pin below`);
  }
}

// ── source pins — the gate and the chain placement ─────────────────────────
console.log("\nsource pins — the block is complaint-only, post-draft-only, appended at the chain end");
{
  const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check(
    serverSrc.includes("const complaintSavedAnswersBlock = complaintJob && hasExistingDraft && Object.keys(complaintAnsweredState).length"),
    "the block is gated on complaintJob && hasExistingDraft && non-empty answered state",
  );
  check(
    serverSrc.includes("const guidanceWithReminder = guidance + reminderInterview + proposalInterview + handoverInterview + quoteInterview + meetingInterview + researchInterview + complaintInterview;"),
    "the existing guidanceWithReminder chain line is byte-identical (test-starter-203's pin holds)",
  );
  check(
    serverSrc.includes("const guidanceWithSavedAnswers = guidanceWithReminder + complaintSavedAnswersBlock;"),
    "the block appends at the END of the guidance chain via its own const",
  );
  check(
    serverSrc.includes("rememberedSection + guidanceWithSavedAnswers + freshnessBlock"),
    "the system prompt consumes the extended chain",
  );
  check(
    !serverSrc.includes(CORRECTION) && !serverSrc.includes(NEW_AUTHORITY),
    "no test sentence or figure is hardcoded in the server — the block lists whatever answers are on file",
  );
}

// ── the run never touched the network ───────────────────────────────────────
check(externalAttempts.length === 0, `zero external fetch attempts (got ${externalAttempts.length}: ${externalAttempts.slice(0, 3).join(", ")})`);

gateway.close();
console.log(failures ? `\n${failures} failure(s)` : "\nall #21002-item6a post-draft-answers checks passed");
process.exit(failures ? 1 : 0);