#!/usr/bin/env tsx
/**
 * #20926 (buzzygrok room, item 1) — the live complaint correction bug, pinned.
 *
 * The live failure (deployed d7909f34, signed-in Talk): the owner starts a
 * complaint with four form answers (complaint_text, parties, policy_authority,
 * desired_outcome — each tagged `discovery_form`), answers the one empty slot
 * ("The blender arrived with a cracked jug."), then — in the SAME conversation,
 * no page reload — sends the correction "Actually, our policy authority is
 * full refund up to $200."
 *
 *   ACTUAL: the reply was the generic pre-interview chooser — "I can ask a few
 *   questions before I start, or just go for it — which do you prefer?" — with
 *   its two buttons, and (without a reload) policy_authority STAYED the old
 *   form value. With a reload the value happened to land.
 *
 * ROOT CAUSE (both halves):
 *   1. REPLY ROUTING — the ask-or-go ladder read the correction cold:
 *      "refund" tripped the critical tier, "policy" a medium object, so the
 *      verdict was ask → offer, and the one-mode quick path (server.ts)
 *      returned OFFER_TEXT before the complaint's own continuation — interview
 *      block, gated extractor merge, settleComplaintReply — ever ran. The
 *      correction was never routed inside the active complaint journey.
 *   2. THE SAVE MISS — on that quick path the only writer was the deferred
 *      fire-and-forget extractor merge; whether the corrected value landed
 *      depended on the model's response to the already-captured guard with a
 *      transcript that differs between reload (empty session history) and
 *      no-reload (the answer turn in it). The #1001 correction gate
 *      (complaintExtractMayOverwrite) was never reached through the journey's
 *      own awaited path.
 *
 * THE FIX, pinned here end to end:
 *   - A field correction aimed at ONE known complaint slot is detected with
 *     #1001's own targeting (complaintCorrectionTarget — correction opener +
 *     unique slot signal; no sentence is hardcoded) and forced through the
 *     go-fresh step, so the complaint continuation runs: the reply model
 *     confirms the correction or continues the interview, and the extractor
 *     merge is the awaited one behind the #1001 gate.
 *   - The targeted slot leaves the extractor's "already captured" guard for
 *     that turn, so the model is not told to return null for the value being
 *     corrected; every other slot stays guarded.
 *   - A NON-correction turn still gets the ladder's chooser — the fix is
 *     scoped to corrections (control turn below).
 *
 * The 3-turn sequence runs in BOTH session modes — no-reload (the same
 * sessionId across turns, the live failure) and reload (a fresh sessionId for
 * the correction turn) — and the pure slot-capture pins below show the save
 * decision is a function of (message, slot, form tag) alone: no session or
 * history input exists, so the reload state cannot change it.
 *
 * Everything runs hermetically: a local node:http stand-in gateway on
 * 127.0.0.1 is the only LLM endpoint, globalThis.fetch is stubbed (Brave is
 * answered synthetically; every other external URL is blocked and recorded),
 * dns.lookup is stubbed, and DATABASE_URL is deleted so the turn runs on the
 * in-memory PGlite fallback. No network, no spend.
 *
 * Run: npx tsx scripts/test-sweep-complaint-correction-routing.ts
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

// ── the pure helpers under test (no server needed) ──────────────────────────
const {
  COMPLAINT_DISCOVERY,
  COMPLAINT_INTERVIEW_COMPLETE_LINE,
  complaintCorrectionTarget,
  complaintExtractMayOverwrite,
} = await import("../src/lib/buzzy/complaintResolution");
const { CORRECTION_OPENER_RE, isNonAnswer } = await import("../src/lib/buzzy/interviewCapture");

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

const IDS = COMPLAINT_DISCOVERY.map((q) => q.id);
const FORM_ANSWERS: Record<string, string> = {
  complaint_text: "My blender arrived broken.",
  parties: "Jordan Test",
  policy_authority: "We can offer a replacement blender for a defective item.",
  desired_outcome: "Keep the customer",
};
const CORRECTION = "Actually, our policy authority is full refund up to $200.";
const NEW_AUTHORITY = "Full refund up to $200";
const ANSWER_TURN = "The blender arrived with a cracked jug.";
// The control: the SAME ladder-tripping words WITHOUT the correction shape —
// "refund" (critical) + "policy" (medium object) still stop a non-correction
// turn for the chooser. The fix must not disable the ladder.
const CONTROL = "Our policy authority is full refund up to $200.";

// ── 1. PURE — the reload/no-reload contract lives here ──────────────────────
// The save decision for a correction is a pure function of
// (message, slotId, formTagged). Neither helper takes a session, a history or
// a job row, so the reload state CANNOT change what a correction targets or
// which slots it may overwrite — the no-reload failure was never a data race
// in the slot logic; it was the turn being routed away from it.
console.log("\npure slot-capture logic — the reload state cannot reach the save decision");
check(
  complaintCorrectionTarget.length === 1 && complaintExtractMayOverwrite.length === 1,
  "targeting and the overwrite gate each take ONLY the message/slot inputs — no session or history parameter exists",
);
check(
  complaintCorrectionTarget(CORRECTION) === "policy_authority",
  `『${CORRECTION.slice(0, 34)}…』 targets policy_authority`,
);
check(
  complaintCorrectionTarget(CORRECTION) === complaintCorrectionTarget(CORRECTION.trim()),
  "the same correction computes the same target on every call — prior turns cannot shift it",
);
check(
  IDS.every((slotId) =>
    complaintExtractMayOverwrite({ slotId, message: CORRECTION, formTagged: true }) === (slotId === "policy_authority"),
  ),
  "ONE correction unlocks ONLY its targeted field — the other four form answers stay protected in any session state",
);
check(
  isNonAnswer(CORRECTION),
  "the correction is a NON-answer — deterministic verbatim capture never stores it into a slot, reload or no reload",
);
check(
  complaintCorrectionTarget(CONTROL) === null && !CORRECTION_OPENER_RE.test(CONTROL),
  `the control 『${CONTROL.slice(0, 30)}…』 is NOT a correction — targeting returns null (the ladder keeps it)`,
);

// ── 2. the mocked server turns ──────────────────────────────────────────────
const { OFFER_TEXT } = await import("../src/lib/buzzy/oneMode");

const scenario = {
  extract: {} as Record<string, unknown>,
  reply: "",
};
const gw = { main: 0, extract: 0, stream: 0 };
let lastExtractSystem = "";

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
    gw.stream += 1;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    for (let at = 0; at < scenario.reply.length; at += 400) {
      res.write(`data: ${JSON.stringify({ model, choices: [{ delta: { content: scenario.reply.slice(at, at + 400) } }] })}\n\n`);
    }
    res.write(`data: ${JSON.stringify({ model, choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }
  if (text.includes("Extract these four facts")) {
    gw.extract += 1;
    lastExtractSystem = text;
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
  gw.main += 1;
  send(scenario.reply);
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
  return Promise.reject(new Error(`complaint-correction-routing test blocked an external fetch: ${url}`));
}) as typeof fetch;

async function seedJob(userId: string, jobId: string, discovery: Record<string, string>, formTags: string[]) {
  await sql.query(
    `INSERT INTO buzzy_jobs (id, user_id, template, title, status, data, updated_at)
     VALUES ($1, $2, 'letter', $3, 'Not started', $4::jsonb, now())`,
    [jobId, userId, "Blender complaint", JSON.stringify({
      starter: "complaint-resolution",
      outcome: "Resolve the complaint",
      boundary: "Draft only.",
      discoveryQuestions: COMPLAINT_DISCOVERY.map((q) => ({ ...q })),
      discovery,
      discovery_form: formTags,
    })],
  );
}
async function jobData(userId: string, jobId: string): Promise<Record<string, any>> {
  const rows = await sql.query<Record<string, any>>("SELECT data FROM buzzy_jobs WHERE id = $1 AND user_id = $2", [jobId, userId]);
  const data = rows[0]?.data;
  return typeof data === "string" ? JSON.parse(data) : (data ?? {});
}

// ── 3. THE 3-TURN SEQUENCE, in both session modes ───────────────────────────
// Turn 0 is the form start: the job row the start route writes (four answers +
// their `discovery_form` tags) is seeded exactly as POST
// /api/buzzy/starters/complaint-resolution/start leaves it. Turn A answers the
// one empty slot (#1001's QA turn). Turn B is the correction — the live bug.
async function runThreeTurns(mode: "same" | "reload") {
  const label = mode === "same" ? "NO-RELOAD (same session across turns)" : "RELOAD (fresh session for the correction turn)";
  console.log(`\nthe 3-turn sequence — ${label}`);
  const userId = `u_ccr_${mode}`;
  const jobId = `job_ccr_${mode}_1`;
  await seedJob(userId, jobId, FORM_ANSWERS, Object.keys(FORM_ANSWERS));
  const sessA = `sess_ccr_${mode}_a`;

  // ── turn A: the answer for the ONE empty slot (#1001's QA turn) ──────────
  // The misbehaving extractor tries to hijack complaint_text in the same turn;
  // the reply mock is the live re-ask, so the settle must fall back to the
  // interview-complete line.
  scenario.extract = { complaint_text: "HIJACKED complaint text", what_happened: ANSWER_TURN };
  scenario.reply = "What did the customer actually say or write — their words, not your summary?";
  const turnA = await server.chatLoop({ userId, jobId, sessionId: sessA, message: ANSWER_TURN });
  check(turnA.ok === true, `[${mode}] turn A answered (err=${String((turnA as any).error ?? "")})`);
  let data = await jobData(userId, jobId);
  check(
    (data.discovery ?? {}).what_happened === ANSWER_TURN,
    `[${mode}] turn A fills what_happened (got ${JSON.stringify((data.discovery ?? {}).what_happened)})`,
  );
  check(
    (data.discovery ?? {}).complaint_text === FORM_ANSWERS.complaint_text,
    `[${mode}] turn A does NOT move complaint_text (got ${JSON.stringify((data.discovery ?? {}).complaint_text)})`,
  );
  check(
    String(turnA.reply).includes(COMPLAINT_INTERVIEW_COMPLETE_LINE),
    `[${mode}] turn A ends on the interview-complete line, never a discovery re-ask (got ${JSON.stringify(turnA.reply)})`,
  );

  // ── turn B: THE CORRECTION — the live bug ─────────────────────────────────
  // No-reload: the same sessionId the client already holds. Reload: the page
  // was reloaded, so the client mints a NEW session — the correction arrives
  // with empty session history, exactly the live difference.
  const sessB = mode === "same" ? sessA : `sess_ccr_${mode}_b`;
  scenario.extract = { policy_authority: NEW_AUTHORITY, complaint_text: "HIJACKED complaint text" };
  scenario.reply = "Got it — your policy authority is now a full refund up to $200.";
  const mainBefore = gw.main;
  const turnB = await server.chatLoop({ userId, jobId, sessionId: sessB, message: CORRECTION });

  check(turnB.ok === true, `[${mode}] the correction turn answered (err=${String((turnB as any).error ?? "")})`);
  data = await jobData(userId, jobId);
  const discovery = data.discovery ?? {};

  // (1) the targeted slot becomes the new authority
  check(
    discovery.policy_authority === NEW_AUTHORITY,
    `(1) policy_authority IS the correction — ${JSON.stringify(discovery.policy_authority)}`,
  );
  // (2) the reply is NEVER the generic pre-interview chooser, and carries no buttons
  check(
    turnB.reply !== OFFER_TEXT,
    `(2) the reply is not OFFER_TEXT (got ${JSON.stringify(turnB.reply)})`,
  );
  check(
    !String(turnB.reply).includes("I can ask a few questions before I start"),
    `(2) the reply never contains the chooser question (got ${JSON.stringify(turnB.reply)})`,
  );
  check(
    !String(turnB.reply).includes("which do you prefer"),
    `(2) the reply never contains the chooser's tail (got ${JSON.stringify(turnB.reply)})`,
  );
  check(
    (turnB as any).choice === undefined,
    `(2) no chooser buttons ride along (choice=${JSON.stringify((turnB as any).choice ?? null)})`,
  );
  check(
    gw.main === mainBefore + 1,
    `(2) the correction turn reached the reply model — the quick path did NOT short-circuit it (gw.main ${mainBefore} → ${gw.main})`,
  );
  // (3) everything else is preserved
  check(
    discovery.complaint_text === FORM_ANSWERS.complaint_text && discovery.parties === FORM_ANSWERS.parties && discovery.desired_outcome === FORM_ANSWERS.desired_outcome,
    `(3) complaint_text, parties and desired_outcome are PRESERVED (got ${JSON.stringify({ c: discovery.complaint_text, p: discovery.parties, d: discovery.desired_outcome })})`,
  );
  check(
    discovery.what_happened === ANSWER_TURN,
    `(3) what_happened from turn A is PRESERVED (got ${JSON.stringify(discovery.what_happened)})`,
  );
  const tags: string[] = data.discovery_form ?? [];
  check(
    tags.includes("complaint_text") && tags.includes("parties") && tags.includes("desired_outcome"),
    `(3) the untouched slots KEEP their form tags (got ${JSON.stringify(tags)})`,
  );
  check(!tags.includes("policy_authority"), "(3) the replaced slot's form tag is revoked (#20641 semantics)");
  // the correction value passed the owner-words gate, not the guard's blessing
  check(
    !lastExtractSystem.includes(FORM_ANSWERS.policy_authority),
    "(3) the extractor's already-captured guard no longer lists the slot being corrected — the model is not told to return null for it",
  );
  check(
    lastExtractSystem.includes(FORM_ANSWERS.complaint_text),
    "(3) every OTHER captured slot stays guarded in the extractor prompt",
  );
  // (4) the reply is the journey's own: no discovery re-ask of any closed slot
  check(
    !String(turnB.reply).includes("What did the customer actually say or write"),
    `(4) the correction turn does not re-ask a closed slot (got ${JSON.stringify(turnB.reply)})`,
  );
}

await runThreeTurns("same");
await runThreeTurns("reload");

// ── 4. CONTROL — the ladder still owns NON-correction turns ─────────────────
// The same words that tripped the ladder, minus the correction shape: the
// chooser is still the answer. The fix is scoped to corrections, not a
// complaint-wide "never offer" rule.
console.log("\ncontrol — a NON-correction turn still gets the ladder's chooser");
{
  const userId = "u_ccr_control";
  const jobId = "job_ccr_control_1";
  await seedJob(userId, jobId, { ...FORM_ANSWERS, what_happened: ANSWER_TURN }, IDS);
  scenario.extract = {};
  scenario.reply = "THE REPLY MODEL MUST NOT RUN ON THIS TURN";
  const mainBefore = gw.main;
  const turn = await server.chatLoop({ userId, jobId, sessionId: null, message: CONTROL });
  check(turn.ok === true, `the control turn answered (err=${String((turn as any).error ?? "")})`);
  check(
    turn.reply === OFFER_TEXT,
    `the control reply IS the chooser — the ladder is intact for non-corrections (got ${JSON.stringify(turn.reply)})`,
  );
  check(
    (turn as any).choice?.kind === "offer",
    `the control carries the offer buttons (choice=${JSON.stringify((turn as any).choice?.kind ?? null)})`,
  );
  check(
    gw.main === mainBefore,
    `the control turn did NOT reach the reply model — it stayed on the quick path (gw.main ${mainBefore} → ${gw.main})`,
  );
  const data = await jobData(userId, jobId);
  check(
    (data.discovery ?? {}).policy_authority === FORM_ANSWERS.policy_authority,
    "and the control turn changed nothing",
  );
}

// ── 5. source pins — the new wiring, complaint-scoped ───────────────────────
console.log("\nsource pins — the correction routing is complaint-scoped");
{
  const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check(
    /let complaintCorrectionSlot: string \| null = null;\s*\n\s*if \(complaintJob && journeyDiscovery\.length\) \{\s*\n\s*const target = complaintCorrectionTarget\(message\);/.test(serverSrc),
    "the correction target is computed once per turn, gated on the complaint journey and its discovery slots",
  );
  check(
    serverSrc.includes("if (target && journeyDiscovery.some((q) => q.id === target)) complaintCorrectionSlot = target;"),
    "…and only when the slot is one of THIS job's known complaint slots",
  );
  check(
    serverSrc.includes('if (complaintCorrectionSlot) [step, oneState] = [{ kind: "go", how: "fresh" }, null];'),
    "a complaint correction forces the go-fresh step — the ladder's chooser can no longer short-circuit the turn",
  );
  check(
    serverSrc.includes("let carry = decided.carry === true && !complaintCorrectionSlot;"),
    "a correction turn never carries a waiting one-mode question under the reply",
  );
  check(
    serverSrc.includes("if (complaintCorrectionSlot) delete extractExisting[complaintCorrectionSlot];"),
    "the targeted slot leaves the extractor's already-captured guard for that turn — the others stay guarded",
  );
  check(
    serverSrc.includes('const goMakesSomething = !complaintCorrectionSlot && step.kind === "go" && assessment.size !== "small" && !orchestrating && !browserGo && !scheduleAsk && !scheduleJobAsk;') && !serverSrc.includes("assessment.size = \"small\""),
    "a correction turn does not open the generic document gate (the journey's own deliverable door stays the only way)",
  );
  check(
    serverSrc.includes('complaintCorrectionTarget } from "./complaintResolution"'),
    "the targeting helper is imported from the complaint module — one definition, shared with #1001's merge gate",
  );
  check(
    !serverSrc.includes(CORRECTION) && !serverSrc.includes(NEW_AUTHORITY),
    "no test sentence is hardcoded in the server — detection is the shared targeting helper",
  );
}

// ── the run never touched the network ───────────────────────────────────────
check(externalAttempts.length === 0, `zero external fetch attempts (got ${externalAttempts.length}: ${externalAttempts.slice(0, 3).join(", ")})`);
// 2 modes × 2 model-backed turns (A and B) + 1 control extract-only turn.
check(
  gw.main === 4 && gw.extract === 5,
  `every mocked turn ran the extract side and every continuation turn ran the reply side (${gw.main} replies, ${gw.extract} extracts)`,
);

gateway.close();
console.log(failures ? `\n${failures} failure(s)` : "\nall complaint-correction-routing checks passed");
process.exit(failures ? 1 : 0);