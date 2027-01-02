/**
 * The sessionless turn (rooms 15602 / 15617 / 15623).
 *
 * A chat turn posted with neither sessionId nor jobId used to fall into the
 * job-scoped history branch, and a null job_id is shared by every loose Talk in
 * the account: the last 40 messages of ALL of them came back as this turn's
 * history, so a sessionless turn answered with pieces of another conversation
 * (observed live — AG-04 recall answered with the Iceland research mid-flight
 * in the same account). The fix, accepted in room 15623: the turn itself mints
 * a fresh session before memory and history run, and reports it on the response.
 *
 * This pins the accepted conditions:
 *   1. mintChatSession makes the same fresh INSERT as POST /api/buzzy/sessions
 *      (same table, same column list, default title, no job/company/agent) and
 *      never goes through that route, whose 12-hour resume rule would hand the
 *      turn a recent thread instead of a new one;
 *   2. the mint runs BEFORE DbMemory and the history query, and only when BOTH
 *      ids are absent;
 *   3. the turn reads the minted id from a local (sessionId is a const
 *      destructure), so memory, history, the message rows and touchSession all
 *      bind to the session the turn actually runs in;
 *   4. every chatLoop return after the mint carries the sessionId, so the
 *      caller can continue the thread — and a turn that arrived with its own
 *      session or job reports nothing (byte-identical responses).
 *
 *   npx tsx scripts/test-sessionless-turn.ts
 */
import { readFileSync } from "node:fs";

let passed = 0;
let failed = 0;
const check = (ok: boolean, what: string, detail = "") => {
  if (ok) {
    passed += 1;
    console.log(`  ok   ${what}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${what}${detail ? ` — ${detail}` : ""}`);
  }
};

// ── 1. the mint itself, against a capture stand-in for Sql ──────────────────
const calls: Array<{ text: string; params: unknown[] }> = [];
const captureSql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
  calls.push({ text: strings.join("?"), params: values });
  return Promise.resolve([{}]);
}) as unknown as import("../src/lib/db").Sql;
(captureSql as unknown as { query: unknown }).query = async () => [];

const S = await import("../src/lib/buzzy/server");
const minted = await S.mintChatSession(captureSql, "user_test");
check(/^sess_[0-9a-f]{20}$/.test(minted), "the minted id is sess_ + 20 hex", minted);
check(calls.length === 1, "the mint makes exactly one INSERT", String(calls.length));
const insert = calls[0]!;
check(
  /INSERT INTO buzzy_sessions \(id, user_id, job_id, title, company_id, agent_id\)/.test(insert.text),
  "the INSERT targets buzzy_sessions with the POST handler's column list",
  insert.text,
);
check(
  insert.text.includes("VALUES (?, ?, null, 'New session', null, null)"),
  "the INSERT is the FRESH one: default title, no job, no company, no agent",
  insert.text,
);
check(
  JSON.stringify(insert.params) === JSON.stringify([minted, "user_test"]),
  "the INSERT binds the minted id and the owner",
  JSON.stringify(insert.params),
);
const second = await S.mintChatSession(captureSql, "user_test");
check(second !== minted, "two mints never share an id", `${minted} vs ${second}`);

// ── 2. source pins on server.ts (chatLoop wiring) ──────────────────────────
const src = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
const chatLoopAt = src.indexOf("export async function chatLoop");
check(chatLoopAt > 0, "chatLoop is in server.ts");
const body = src.slice(chatLoopAt);

const mintAt = body.indexOf("mintedSessionId = await mintChatSession(sql, userId);");
const memoryAt = body.indexOf("new DbMemory(sql, userId, jobId || turnSessionId)");
const historyAt = body.indexOf("const rows = turnSessionId");
check(
  mintAt > -1 && memoryAt > -1 && historyAt > -1 && mintAt < memoryAt && memoryAt < historyAt,
  "the mint runs before DbMemory and the history query",
  `mint=${mintAt} memory=${memoryAt} history=${historyAt}`,
);
check(
  /if \(!sessionId && !jobId\) \{/.test(body),
  "the mint fires only when BOTH ids are absent",
);
check(
  body.includes("const turnSessionId = sessionId ?? mintedSessionId;"),
  "the minted id travels in a local (sessionId is a const destructure)",
);
check(
  body.includes("WHERE user_id = ${userId} AND session_id = ${turnSessionId}"),
  "the session branch of the history query reads the local",
);
check(
  (src.match(/\$\{sessionId\}/g) || []).length === 0,
  "no SQL anywhere in server.ts still binds the raw destructured sessionId",
);
// Five: the "which picture?" answer for a 3D model returns early too (BZ044), and so does a count out loud (onBeat.ts).
// A job passed down to its own board (passDown.ts) answers here and returns too.
// Seven: the deterministic bookkeeping-reconcile quick path (#21097 item 3) also touches turnSessionId.
check(
  (body.match(/touchSession\(sql, turnSessionId, userId\)/g) || []).length === 7,
  "all seven touchSession sites bind the local",
);
check(
  body.includes("maybeSummarizeSession(sql, turnSessionId, userId)"),
  "the summariser binds the local",
);
check(
  body.includes("(${userId}, ${jobId}, ${turnSessionId}, 'assistant',"),
  "the assistant row binds the local",
);
check(
  body.includes("(${userId}, ${jobId}, ${turnSessionId}, 'user', ${message})"),
  "the user row binds the local",
);

// ── 3. sessionId on every return after the mint ────────────────────────────
// CR-65 (#743) added three early returns after the mint on the same turn — the
// aborted turn, a transport failure that outlived the retry budget, and a 4xx the
// provider refused. All three are the turn that minted, so all three must carry the
// id and do; nothing in the merged loop drops one. The count is 10 because the turn
// grew three honest exits, not because the pin was loosened. BZ044 adds one more
// honest exit, the "which picture?" answer for a 3D model: 11. Live voice makes it 12: a
// reply the person talked over ends the turn there, and carries the id too. A count out loud (onBeat.ts)
// is answered without an AI, or stopped before it begins: 14. Passing a job down to its own
// board (passDown.ts) is one more: 15. The provider spend-limit exit from abbe090a keeps the
// person's typed text and carries the id too: 16. The h01b citation-only
// backstop adds the 17th honest exit: a turn that gathered sources but could
// only return a citation fails here, and the minted id rides along.
// The deterministic bookkeeping-reconcile pass (#21097 item 3) is the 18th:
// it answers without the model and still carries the minted session id.
check(
  (body.match(/sessionId: mintedSessionId \?\? undefined/g) || []).length === 18,
  "all 18 early returns after the mint carry the sessionId",
  String((body.match(/sessionId: mintedSessionId \?\? undefined/g) || []).length),
);
check(
  body.includes("if (mintedSessionId) response.sessionId = mintedSessionId;"),
  "the final response reports the session it minted",
);
check(
  !src.includes('"/api/buzzy/sessions"') && !src.includes("'/api/buzzy/sessions'"),
  "server.ts never calls POST /api/buzzy/sessions (the 12-hour resume trap)",
);
check(
  src.includes("sessionId?: string;") && src.includes("export async function mintChatSession"),
  "ChatResponse carries the optional sessionId and the helper is exported",
);

// ── 4. the fresh INSERT is byte-for-byte the POST handler's ─────────────────
const nitro = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8");
const postColumns = nitro.match(/INSERT INTO buzzy_sessions \(([^)]+)\)/);
check(
  !!postColumns && src.includes(`INSERT INTO buzzy_sessions (${postColumns[1]})`),
  "the mint's column list matches POST /api/buzzy/sessions exactly",
  postColumns?.[1] ?? "no INSERT found in chat.nitro.ts",
);
check(
  nitro.includes('body.fresh !== true'),
  "the POST handler's 12-hour resume rule is untouched (still opt-out only)",
);

// ── 5. the mint scopes data, not decisions (room 15704) ────────────────────
// The held head fed the minted id into one-mode's conversationKey, so a
// sessionless build request (the CI probe #452, a scheduled run) grew a thread
// to answer in and stopped at "ask a few questions, or just go?" instead of
// doing the work. canFollowUp and the one-mode conversation state must stay
// exactly as they were for a turn that arrived with neither id.
check(
  body.includes("const conversationKey = jobId || sessionId;"),
  "one-mode keys on the id the turn ARRIVED with — never the mint",
);
check(
  (body.match(/canFollowUp: Boolean\(conversationKey\)/g) || []).length === 2,
  "both one-mode canFollowUp sites read the arrived key",
  String((body.match(/canFollowUp: Boolean\(conversationKey\)/g) || []).length),
);
const { assessRequest, askOrGo } = await import("../src/lib/buzzy/askOrGo");
const { nextStep } = await import("../src/lib/buzzy/oneMode");
// The probe's own build request, scored the way chatLoop scores it.
const build = "Write a launch plan for my bakery's website";
const buildAssessment = assessRequest(build, {
  priorTurns: 0, knownFacts: 0, hasDraft: false, hasBoardBrief: false, makerLane: false,
});
const buildVerdict = askOrGo(buildAssessment);
const sessionless = nextStep(null, {
  message: build, fresh: buildVerdict, assessment: buildAssessment, canFollowUp: false,
});
check(
  sessionless.step.kind === "go" && sessionless.state === null,
  "a sessionless build request goes straight to the work (canFollowUp false)",
  JSON.stringify(sessionless.step),
);
const threaded = nextStep(null, {
  message: build, fresh: buildVerdict, assessment: buildAssessment, canFollowUp: true,
});
check(
  threaded.step.kind === "offer",
  "the same request with a thread to answer in still offers — the mint changed, the policy did not",
  JSON.stringify(threaded.step),
);
// A scheduled run is a sessionless build request too: GET /api/buzzy/scheduled/run
// must mint (no cross-talk into loose Talk history) and go straight to its
// draft, so the route keeps passing neither id and inherits exactly the path
// checked above.
const scheduledAt = nitro.indexOf('"/api/buzzy/scheduled/run"');
const scheduledBlock = nitro.slice(scheduledAt, scheduledAt + 2500);
check(
  scheduledAt > -1 && scheduledBlock.includes("jobId: null") && scheduledBlock.includes("sessionId: null"),
  "the scheduled run still calls chatLoop with neither id — it mints and runs straight to the draft",
);

console.log(`\n${failed === 0 ? "ALL " + passed + " SESSIONLESS-TURN CHECKS PASSED" : failed + " CHECK(S) FAILED"}`);
if (failed > 0) process.exit(1);
