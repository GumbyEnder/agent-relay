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
check(
  (body.match(/touchSession\(sql, turnSessionId, userId\)/g) || []).length === 3,
  "all three touchSession sites bind the local",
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
check(
  (body.match(/sessionId: mintedSessionId \?\? undefined/g) || []).length === 7,
  "all 7 early returns after the mint carry the sessionId",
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

console.log(`\n${failed === 0 ? "ALL " + passed + " SESSIONLESS-TURN CHECKS PASSED" : failed + " CHECK(S) FAILED"}`);
if (failed > 0) process.exit(1);
