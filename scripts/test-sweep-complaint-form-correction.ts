#!/usr/bin/env tsx
/**
 * #20753 — the complaint journey keeps its saved form answers, and never
 * re-asks a discovery question whose slot is already closed.
 *
 * The live QA failure: a complaint started through
 * POST /api/buzzy/starters/complaint-resolution/start with four form answers
 * (complaint_text, parties, policy_authority, desired_outcome — each tagged
 * `discovery_form`), then the owner opened the talk and sent the answer for
 * the ONE empty slot: "The blender arrived with a cracked jug."
 *
 *   - the model extractor returned that sentence as `complaint_text` and the
 *     saved form answer was overwritten (and its form tag revoked);
 *   - the reply re-asked "What did the customer actually say or write — their
 *     words, not your summary?" even though complaint_text was on file.
 *
 * The fix, pinned here end to end and unit:
 *
 *   1. TARGETING   — complaintCorrectionTarget maps an owner correction
 *      ("Actually, …") to the ONE COMPLAINT_DISCOVERY field it names, and
 *      complaintExtractMayOverwrite is the mergeExtracted backstop: a
 *      `jobDiscoveryForm`-tagged slot may be replaced ONLY by a correction
 *      aimed at THAT slot. A correction never unlocks every saved answer.
 *   2. ORIGINAL QA TURN — "The blender arrived with a cracked jug." is NOT a
 *      correction: complaint_text stays "My blender arrived broken." with its
 *      `discovery_form` tag intact, what_happened gets filled, and the reply
 *      asks NO discovery question (all five slots are now answered) — it is
 *      the interview-complete line, never "What did the customer actually
 *      say or write".
 *   3. SINGLE-FIELD CORRECTION — "Actually, our policy authority is full
 *      refund up to $200." replaces ONLY policy_authority; complaint_text and
 *      its tag survive even though the extractor tried to hijack them.
 *   4. OTHER JOURNEYS UNCHANGED — a research-brief job's form-tagged slot is
 *      still replaced by the extractor on a non-correction turn (#20641
 *      semantics intact; the new guard is complaint-scoped), the research
 *      opener wiring and interviewPending's other journeys are source-pinned,
 *      and the complaint discovery prompts are byte-identical.
 *
 * Everything runs hermetically: a local node:http stand-in gateway on
 * 127.0.0.1 is the only LLM endpoint, globalThis.fetch is stubbed (Brave is
 * answered synthetically; every other external URL is blocked and recorded),
 * dns.lookup is stubbed, and DATABASE_URL is deleted so the turn runs on the
 * in-memory PGlite fallback. No network, no spend.
 *
 * Run: npx tsx scripts/test-sweep-complaint-form-correction.ts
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
process.env.BZ_BRAVE_KEY = "sweep-c…lder";

// ── the pure helpers under test (no server needed) ──────────────────────────
const {
  COMPLAINT_DISCOVERY,
  COMPLAINT_INTERVIEW_COMPLETE_LINE,
  complaintCorrectionTarget,
  complaintExtractMayOverwrite,
  stripAnsweredComplaintDiscoveryQuestions,
} = await import("../src/lib/buzzy/complaintResolution");
const { CORRECTION_OPENER_RE, isNonAnswer, pickAskedDiscoveryId } = await import("../src/lib/buzzy/interviewCapture");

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

// ── 1. targeting: a correction names ONE field, or none ─────────────────────
console.log("\ncomplaintCorrectionTarget — the field a correction aims at");
check(
  complaintCorrectionTarget("Actually, the customer wrote that the blender jug was cracked on arrival") === "complaint_text",
  "『the customer wrote …』 targets complaint_text (the named field beats the subject-matter words)",
);
check(
  complaintCorrectionTarget("Actually, the complaint text should say the jug arrived cracked") === "complaint_text",
  "『the complaint text should say …』 targets complaint_text",
);
check(
  complaintCorrectionTarget("Actually, our policy authority is full refund up to $200") === "policy_authority",
  "『our policy authority is …』 targets policy_authority",
);
check(
  complaintCorrectionTarget("Actually, the refund rules changed to a full refund") === "policy_authority",
  "『the refund rules changed』 targets policy_authority",
);
check(
  complaintCorrectionTarget("Actually, I want to keep the customer no matter what") === "desired_outcome",
  "『I want to keep the customer』 targets desired_outcome",
);
check(
  complaintCorrectionTarget("Actually, the supplier called last week about it") === "parties",
  "『the supplier called』 targets parties (unique subject-matter hit)",
);
check(
  complaintCorrectionTarget("Actually, what happened is the box arrived open on Dec 2") === "what_happened",
  "『what happened is …』 targets what_happened",
);
check(
  complaintCorrectionTarget("Actually, the customer wrote and the policy authority are both wrong") === null,
  "two fields named at once is AMBIGUOUS → null (nothing unlocked)",
);
check(
  complaintCorrectionTarget("Actually, it was Tuesday not Wednesday") === null,
  "a correction that names no field → null (every saved answer stays protected)",
);
check(
  complaintCorrectionTarget("The blender arrived with a cracked jug.") === null,
  "the ORIGINAL QA answer turn is NOT a correction → null (complaint_text stays protected)",
);
check(
  complaintCorrectionTarget("") === null && complaintCorrectionTarget("   ") === null,
  "empty messages never target a slot",
);
check(
  CORRECTION_OPENER_RE.test("Actually, …") && isNonAnswer("Actually, our policy authority is full refund up to $200"),
  "the targeting gate and isNonAnswer share ONE correction shape (CORRECTION_OPENER_RE)",
);

console.log("\ncomplaintExtractMayOverwrite — the mergeExtracted backstop rule");
check(
  complaintExtractMayOverwrite({ slotId: "complaint_text", message: "The blender arrived with a cracked jug.", formTagged: true }) === false,
  "a form-tagged slot is NOT overwritten by a plain answer turn",
);
check(
  complaintExtractMayOverwrite({ slotId: "policy_authority", message: "Actually, our policy authority is full refund up to $200", formTagged: true }) === true,
  "a form-tagged slot IS overwritten when the correction aims at THAT slot",
);
check(
  complaintExtractMayOverwrite({ slotId: "complaint_text", message: "Actually, our policy authority is full refund up to $200", formTagged: true }) === false,
  "a correction aimed at policy_authority does NOT unlock complaint_text",
);
check(
  complaintExtractMayOverwrite({ slotId: "what_happened", message: "The blender arrived with a cracked jug.", formTagged: false }) === true,
  "an untagged (empty) slot fills as before — the guard never blocks first fills",
);
check(
  ["complaint_text", "parties", "policy_authority", "desired_outcome"].every(
    (slotId) =>
      complaintExtractMayOverwrite({ slotId, message: "Actually, our policy authority is full refund up to $200", formTagged: true }) ===
      (slotId === "policy_authority"),
  ),
  "ONE correction unlocks ONLY its targeted field — the other three stay protected",
);

console.log("\nstripAnsweredComplaintDiscoveryQuestions — re-asks of closed slots go");
{
  const QA_QUESTION = "Understood. What did the customer actually say or write — their words, not your summary?";
  const stripped = stripAnsweredComplaintDiscoveryQuestions(QA_QUESTION, COMPLAINT_DISCOVERY, { complaint_text: "x" });
  check(stripped.stripped.length === 1 && stripped.text === "Understood.", "a verbatim re-ask of an answered slot is stripped");
  const open = stripAnsweredComplaintDiscoveryQuestions("What happened, with the dates you actually know?", COMPLAINT_DISCOVERY, { complaint_text: "x" });
  check(open.stripped.length === 0 && open.text === "What happened, with the dates you actually know?", "a question about a STILL-OPEN slot is kept");
  const skipped = stripAnsweredComplaintDiscoveryQuestions("Who is involved — the customer, and anyone on your side who already replied?", COMPLAINT_DISCOVERY, { complaint_text: "x" }, new Set(["parties"]));
  check(skipped.stripped.length === 1, "a re-ask of a SKIPPED slot is stripped too");
  const reworded = stripAnsweredComplaintDiscoveryQuestions("So what did the customer actually say or write?", COMPLAINT_DISCOVERY, { complaint_text: "x" });
  check(reworded.stripped.length === 1, "a lightly reworded re-ask in question shape is stripped");
  const proseText = "You wrote that the blender arrived broken — noted.";
  const prose = stripAnsweredComplaintDiscoveryQuestions(proseText, COMPLAINT_DISCOVERY, { complaint_text: "x" });
  check(prose.stripped.length === 0 && prose.text === proseText, "prose that merely references a saved answer is never stripped");
  const none = stripAnsweredComplaintDiscoveryQuestions(QA_QUESTION, COMPLAINT_DISCOVERY, {});
  check(none.stripped.length === 0, "with nothing answered, nothing is stripped");
}

// ── 2/3. the mocked server turns ────────────────────────────────────────────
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
  return Promise.reject(new Error(`complaint-form-correction test blocked an external fetch: ${url}`));
}) as typeof fetch;

async function seedJob(userId: string, jobId: string, journey: string, discovery: Record<string, string>, formTags: string[]) {
  await sql.query(
    `INSERT INTO buzzy_jobs (id, user_id, template, title, status, data, updated_at)
     VALUES ($1, $2, 'letter', $3, 'Not started', $4::jsonb, now())`,
    [jobId, userId, "Blender complaint", JSON.stringify({
      starter: journey,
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

// ── 2. THE ORIGINAL QA TURN ─────────────────────────────────────────────────
console.log("\nthe original QA turn — the answer for the ONE empty slot");
{
  const userId = "u_ccf_qa";
  const jobId = "job_ccf_qa_1";
  await seedJob(userId, jobId, "complaint-resolution", FORM_ANSWERS, Object.keys(FORM_ANSWERS));
  // The misbehaving extractor, reproduced: it returns the owner's sentence as
  // complaint_text (the saved form answer) AND as what_happened.
  scenario.extract = {
    complaint_text: "The blender arrived with a cracked jug.",
    what_happened: "The blender arrived with a cracked jug.",
  };
  // The live re-ask, reproduced verbatim — and the WHOLE reply, so the strip
  // must fall back to the interview-complete line rather than ship a question.
  scenario.reply = "What did the customer actually say or write — their words, not your summary?";
  const turn = await server.chatLoop({ userId, jobId, sessionId: null, message: "The blender arrived with a cracked jug." });
  check(turn.ok === true, `the turn answered (code=${String((turn as any).code ?? "")} err=${String((turn as any).error ?? "")})`);
  const data = await jobData(userId, jobId);
  const discovery = data.discovery ?? {};
  check(
    discovery.complaint_text === "My blender arrived broken.",
    `the saved complaint_text SURVIVES the extractor attempt (got ${JSON.stringify(discovery.complaint_text)})`,
  );
  check(
    (data.discovery_form ?? []).includes("complaint_text"),
    `the complaint_text discovery_form tag SURVIVES (got ${JSON.stringify(data.discovery_form)})`,
  );
  check(
    discovery.what_happened === "The blender arrived with a cracked jug.",
    `what_happened (the empty slot) IS filled (got ${JSON.stringify(discovery.what_happened)})`,
  );
  check(
    IDS.every((id) => typeof discovery[id] === "string" && discovery[id].trim()),
    "all five discovery slots are now answered",
  );
  check(
    !String(turn.reply).includes("What did the customer actually say or write"),
    `the reply does NOT re-ask the answered question (got ${JSON.stringify(turn.reply)})`,
  );
  check(
    String(turn.reply).includes(COMPLAINT_INTERVIEW_COMPLETE_LINE),
    `with every slot answered the reply carries the interview-complete line (got ${JSON.stringify(turn.reply)})`,
  );
  check(
    lastExtractSystem.includes("My blender arrived broken."),
    "the extractor's prompt now SEES the saved complaint_text as already captured",
  );
}

// ── 3. a correction aimed at ONE field ──────────────────────────────────────
console.log("\na correction aimed at one field — only that field moves");
{
  const userId = "u_ccf_fix";
  const jobId = "job_ccf_fix_1";
  await seedJob(userId, jobId, "complaint-resolution", { ...FORM_ANSWERS, what_happened: "The blender arrived with a cracked jug." }, IDS);
  // The extractor tries to hijack complaint_text in the SAME turn; the
  // correction only names policy_authority.
  scenario.extract = {
    policy_authority: "Full refund up to $200",
    complaint_text: "HIJACKED complaint text",
  };
  scenario.reply = "Got it — your policy authority is now a full refund up to $200.";
  const turn = await server.chatLoop({ userId, jobId, sessionId: null, message: "Actually, our policy authority is full refund up to $200." });
  check(turn.ok === true, `the correction turn answered (err=${String((turn as any).error ?? "")})`);
  const data = await jobData(userId, jobId);
  const discovery = data.discovery ?? {};
  check(
    discovery.policy_authority === "Full refund up to $200",
    `the TARGETED slot is replaced by the correction (got ${JSON.stringify(discovery.policy_authority)})`,
  );
  check(
    discovery.complaint_text === "My blender arrived broken.",
    `complaint_text is UNTOUCHED by the other-field correction (got ${JSON.stringify(discovery.complaint_text)})`,
  );
  const tags = data.discovery_form ?? [];
  check(!tags.includes("policy_authority"), "the replaced slot's form tag is revoked (#20641 semantics)");
  check(
    tags.includes("complaint_text") && tags.includes("parties") && tags.includes("desired_outcome"),
    `the untouched slots KEEP their form tags (got ${JSON.stringify(tags)})`,
  );
  check(
    discovery.parties === "Jordan Test" && discovery.desired_outcome === "Keep the customer",
    "the other saved answers are unchanged",
  );
  check(
    !String(turn.reply).includes("What did the customer actually say or write"),
    `the turn's reply is not a discovery re-ask (got ${JSON.stringify(turn.reply)})`,
  );
}

// ── 4. other journeys remain unchanged ──────────────────────────────────────
console.log("\na research job — non-complaint form-tag semantics are UNCHANGED");
{
  const userId = "u_ccf_res";
  const jobId = "job_ccf_res_1";
  await sql.query(
    `INSERT INTO buzzy_jobs (id, user_id, template, title, status, data, updated_at)
     VALUES ($1, $2, 'research', 'Research brief', 'Not started', $3::jsonb, now())`,
    [jobId, userId, JSON.stringify({
      starter: "research-brief",
      outcome: "A research brief",
      discovery_form: ["topic", "audience", "depth", "form"],
      discovery: { topic: "OLD TOPIC", audience: "the team", depth: "one screen", form: "a document" },
    })],
  );
  scenario.extract = { topic: "NEW TOPIC" };
  scenario.reply = "Noted — the topic is updated.";
  const turn = await server.chatLoop({ userId, jobId, sessionId: null, message: "It's about ceiling fixtures." });
  check(turn.ok === true, `the research turn answered (err=${String((turn as any).error ?? "")})`);
  const data = await jobData(userId, jobId);
  check(
    (data.discovery ?? {}).topic === "NEW TOPIC",
    `a NON-complaint form-tagged slot is still replaced by the extractor (#20641 unchanged; got ${JSON.stringify((data.discovery ?? {}).topic)})`,
  );
  check(
    !(data.discovery_form ?? []).includes("topic"),
    "…and its tag is still revoked on replacement (unchanged)",
  );
}

console.log("\nsource pins — the wiring and the untouched journeys");
{
  const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check(
    /\(reminderJob \|\| proposalJob \|\| handoverJob \|\| quoteJob \|\| researchJob \|\| complaintJob\) &&\s*\n\s*!hasExistingDraft &&\s*\n\s*goHow === "fresh"/.test(serverSrc),
    "interviewPending now includes complaintJob (the fresh-go note no longer contradicts the complaint interview)",
  );
  check(!serverSrc.includes("deliberately omits complaintJob"), "the stale『deliberately omits complaintJob』comment is gone");
  check(
    /const extractExisting = complaintJob && journeyDiscovery\.length\s*\n?\s*\? \{ \.\.\.slotValues, \.\.\.preTurnDiscovery \}\s*\n?\s*: slotValues;/.test(serverSrc),
    "the extractor's `existing` gains the discovery answers ONLY on a complaint turn",
  );
  check(
    /extractDecisions\(\s*\n\s*message,\s*\n\s*resolvedModel,\s*\n\s*extractExisting,/.test(serverSrc),
    "extractDecisions is called with the complaint-aware existing",
  );
  check(
    /!\s*complaintJob \|\|\s*\n?\s*complaintExtractMayOverwrite\(\{\s*\n?\s*slotId,\s*\n?\s*message,\s*\n?\s*formTagged: jobDiscoveryForm\.has\(slotId\),/.test(serverSrc),
    "mergeExtracted's backstop is gated on complaintJob — non-complaint merge semantics are byte-identical",
  );
  check(
    (serverSrc.match(/cleanReply = settleComplaintReply\(cleanReply\);/g) ?? []).length === 2,
    "the complaint reply settle runs on BOTH the initial reply and the late-retry guard pass",
  );
  check(
    serverSrc.includes("const researchOpenerAsk = interviewPending && researchJob;"),
    "the research opener gate is unchanged",
  );
  check(/\.filter\(\(q\) => !\(q\.id in jobDiscovery\)\)\s*\n?\s*\.slice\(0, 2\)/.test(serverSrc), "researchOpenerLine still names two research questions (unchanged)");
  check(
    /const complaintNextQuestionId = complaintJob && journeyDiscovery\.length\s*\n?\s*\?\s*pickAskedDiscoveryId\(journeyDiscovery, complaintAnsweredState, jobDiscoverySkipped\)/.test(serverSrc),
    "the complaint next-question line uses pickAskedDiscoveryId (first unanswered slot only, skips consumed)",
  );
  check(
    serverSrc.includes("ask NO discovery question at all this turn") && serverSrc.includes("COMPLAINT_INTERVIEW_COMPLETE_LINE"),
    "with every slot closed the prompt says ask NOTHING and the reply falls back to the imported complete line",
  );
  check(
    /const journeyInterviewOn =\s*\n\s*\(reminderJob \|\| proposalJob \|\| handoverJob \|\| quoteJob \|\| researchJob \|\| complaintJob\) &&/.test(serverSrc),
    "journeyInterviewOn (deterministic capture) is unchanged",
  );
  check(
    COMPLAINT_DISCOVERY.map((q) => q.prompt).join(" | ") ===
      "What did the customer actually say or write — their words, not your summary | What happened, with the dates you actually know | Who is involved — the customer, and anyone on your side who already replied | What your policy or refund authority actually allows you to offer | What you want out of this: keep the customer, close it cleanly, or both",
    "the five complaint discovery prompts are byte-identical to main",
  );
  check(
    pickAskedDiscoveryId(COMPLAINT_DISCOVERY, FORM_ANSWERS, new Set()) === "what_happened" &&
    pickAskedDiscoveryId(COMPLAINT_DISCOVERY, { ...FORM_ANSWERS, what_happened: "x" }, new Set()) === null,
    "pickAskedDiscoveryId names the first unanswered slot and null when all are answered",
  );
}

// ── the run never touched the network ───────────────────────────────────────
check(externalAttempts.length === 0, `zero external fetch attempts (got ${externalAttempts.length}: ${externalAttempts.slice(0, 3).join(", ")})`);
// The QA + research turns each ran the extract and the reply side; the
// correction turn may end on one mode's deterministic ask-offer (no reply
// model call), so the reply count is a floor, not an exact number.
check(gw.main >= 2 && gw.extract >= 3, `every mocked turn ran the extract side, and the model-backed turns ran the reply side (${gw.main} replies, ${gw.extract} extracts)`);

gateway.close();
console.log(failures ? `\n${failures} failure(s)` : "\nall complaint-form-correction checks passed");
process.exit(failures ? 1 : 0);