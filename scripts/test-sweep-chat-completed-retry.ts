/** BZ013: returning a completed attempt must never reserve another chat turn. */
import assert from "node:assert/strict";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
process.env.BZ_DEFAULT_PLAN = "free";
process.env.VITE_AUTH_ENABLED = "true";
const providerOrigin = "http://127.0.0.1:48763";
process.env.BZ_CHAT_BASE_URL = `${providerOrigin}/v1`;
process.env.BZ_CHAT_KEY = "local-test";
process.env.BZ_CHAT_MODEL = "stand-in";
process.env.BZ_EXTRACT_MODEL = "stand-in";

// No network, real account, or paid model is needed to complete the first turn.
const realFetch = globalThis.fetch;
let providerCalls = 0;
globalThis.fetch = (async (input, init) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  assert.equal(url.origin, providerOrigin, "only the local stand-in provider is permitted");
  if (url.pathname === "/v1/models") {
    return Response.json({ data: [{ id: "stand-in", context_length: 32000 }] });
  }
  assert.equal(url.pathname, "/v1/chat/completions");
  providerCalls++;
  const body = input instanceof Request ? await input.json() : JSON.parse(String(init?.body));
  const content = "Hello. How can I help?";
  if (body.stream) {
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] })}\n\n`
      + `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } });
  }
  return Response.json({ model: "stand-in", choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
}) as typeof fetch;

const { getSql, getPglite } = await import("../src/lib/db");
try {
  const chat = (await import("../src/lib/buzzy/chat.nitro")).default;
  const { unitsInWindow, PLANS } = await import("../src/lib/buzzy/entitlements");
  const sql = await getSql();
  const userId = "bz013-user";
  const token = "bz013-local-session";
  const sessionId = "bz013-conversation";
  const attemptId = "bz013-completed";
  for (const id of [userId, "bz013-other"]) {
    await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
      VALUES (${id}, 'BZ013 test', ${`${id}@example.test`}, true, now(), now())`;
    await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
      VALUES (${`${id}-auth`}, ${id === userId ? token : "bz013-other-session"}, ${id}, now() + interval '1 day', now(), now())`;
  }
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${sessionId}, ${userId}, 'Retry test')`;
  const app = new H3().all("/**", chat);
  const call = async (body: Record<string, unknown>, auth = token) => {
    const response = await app.fetch(new Request("http://127.0.0.1:48764/api/buzzy/chat", {
      method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${auth}` },
      body: JSON.stringify({ message: "Hello", ...body }),
    }));
    return { status: response.status, body: await response.json() };
  };
  const initial = await call({ sessionId, attemptId });
  assert.equal(initial.status, 200);
  assert.equal(initial.body.ok, true, JSON.stringify(initial.body));
  assert.ok(initial.body.reply);
  assert.ok(providerCalls > 0, "the initial attempt actually ran the model");
  assert.equal(await unitsInWindow(userId, "inference"), 1);
  const callsAfterCompletion = providerCalls;

  // Cover both streaming request shapes too: completed attempts use the existing
  // JSON reconciliation response, regardless of how the original reply was lost.
  for (const flags of [{}, { stream: true }, { voice: true }]) {
    const retried = await call({ sessionId, attemptId, ...flags });
    assert.equal(retried.status, 200);
    assert.equal(retried.body.reconciled, true);
    assert.equal(retried.body.reply, initial.body.reply);
    const used = await unitsInWindow(userId, "inference");
    console.log(JSON.stringify({ case: "completed retry", flags, used, providerCalls }));
    assert.equal(used, 1, "returning a stored reply must not consume chat allowance again");
  }
  assert.equal(providerCalls, callsAfterCompletion, "reconciliation makes no model calls");

  await sql`INSERT INTO bz_usage (user_id, scope, units, status)
    VALUES (${userId}, 'inference', ${PLANS.free.inferencePerDay - 1}, 'ok')`;
  const fullLedger = await sql`SELECT * FROM bz_usage WHERE user_id = ${userId} ORDER BY id`;
  const retriedAtLimit = await Promise.all(Array.from({ length: 8 }, () => call({ sessionId, attemptId })));
  assert.ok(retriedAtLimit.every((r) => r.status === 200 && r.body.reconciled === true && r.body.reply === initial.body.reply));
  assert.deepEqual(await sql`SELECT * FROM bz_usage WHERE user_id = ${userId} ORDER BY id`, fullLedger,
    "even concurrent completed retries leave the entire usage ledger unchanged");
  assert.equal(providerCalls, callsAfterCompletion);
  assert.equal((await sql`SELECT id FROM buzzy_chat_messages WHERE user_id = ${userId} AND role = 'assistant'`).length, 1);
  console.log("PASS completed retries at the daily limit return the stored reply without charges or duplicate messages");

  // Loose Talk and job conversations use the same completed-attempt contract.
  // Reconciliation still restores the current brief and filters unrelated memory.
  const { STATEMENT_IDS } = await import("../src/lib/buzzy/questions");
  for (const jobId of [null, "bz013-job"]) {
    if (jobId) {
      await sql`INSERT INTO buzzy_jobs (id, user_id, status) VALUES (${jobId}, ${userId}, 'Active')`;
    }
    await sql`INSERT INTO buzzy_chat_messages (user_id, job_id, role, content, attempt_id)
      VALUES (${userId}, ${jobId}, 'assistant', 'Already completed.', ${attemptId})`;
    await sql`INSERT INTO buzzy_user_memory (user_id, job_id, key, value) VALUES
      (${userId}, ${jobId}, ${STATEMENT_IDS[0]}, 'Current brief'),
      (${userId}, ${jobId}, 'unrelated-memory', 'Do not return this')`;
    const replayed = await call({ jobId, attemptId });
    assert.equal(replayed.status, 200);
    assert.equal(replayed.body.reconciled, true);
    assert.equal(replayed.body.reply, 'Already completed.');
    assert.deepEqual(replayed.body.slots, { [STATEMENT_IDS[0]]: 'Current brief' });
  }
  for (const status of ["Paused", "Cancelled"]) {
    await sql`UPDATE buzzy_jobs SET status = ${status} WHERE id = 'bz013-job'`;
    const stopped = await call({ jobId: "bz013-job", attemptId });
    assert.equal(stopped.status, 409);
    assert.equal(stopped.body.code, status === "Paused" ? "job_paused" : "job_cancelled");
  }
  await sql`INSERT INTO buzzy_jobs (id, user_id, status) VALUES ('bz013-foreign-job', 'bz013-other', 'Active')`;
  assert.equal((await call({ jobId: "bz013-foreign-job", attemptId })).status, 404);
  assert.deepEqual(await sql`SELECT * FROM bz_usage WHERE user_id = ${userId} ORDER BY id`, fullLedger);
  console.log("PASS loose/job replays restore the brief while cancelled, paused, and foreign job guards still apply");

  // A matching id in a different scope must still go through quota enforcement.
  for (const scope of [
    { sessionId, attemptId: "bz013-new-attempt" },
    { sessionId },
    { sessionId: "bz013-other-conversation", attemptId },
    { sessionId, jobId: "bz013-new-job", attemptId },
  ]) {
    const refused = await call(scope);
    assert.equal(refused.status, 429, JSON.stringify(refused));
    assert.equal(refused.body.code, "quota_exhausted");
  }
  await sql`INSERT INTO bz_usage (user_id, scope, units, status) VALUES ('bz013-other', 'inference', ${PLANS.free.inferencePerDay}, 'ok')`;
  const foreign = await call({ sessionId, attemptId }, "bz013-other-session");
  assert.equal(foreign.status, 429);
  assert.equal(foreign.body.code, "quota_exhausted");
  assert.equal((await call({ sessionId, attemptId }, "invalid-session")).status, 401);
  assert.equal(providerCalls, callsAfterCompletion);
  console.log("PASS new attempts, legacy sends, other conversations/jobs/accounts, and unauthenticated sends cannot bypass quota or auth");
} finally {
  await (await getPglite()).close();
  globalThis.fetch = realFetch;
}
