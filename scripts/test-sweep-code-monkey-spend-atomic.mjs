/** BZ017: a delivery cannot change spend between its snapshot and a paid release.
 * Real PGlite storage with a controlled cross-server delivery interleaving. PGlite
 * has one connection, so this does not claim to exercise Postgres lock contention.
 */
import assert from "node:assert/strict";
import { createJiti } from "jiti";

delete process.env.DATABASE_URL;
delete process.env.BZ_CODE_PROVIDER;
delete process.env.BZ_CODE_REVIEW_PROVIDER;
process.env.BZ_CODE_HARNESS = "claude_code";
process.env.BZ_CODE_REVIEW_HARNESS = "codex";
const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() + "/src" } });
const { durableBoard: board, ensureBoardReady } = await jiti.import("../src/lib/board-store.server.ts");
const { getSql } = await jiti.import("../src/lib/db.ts");
const { startCodeProject, advanceCodeProject, ownerActs } = await jiti.import("../src/lib/buzzy/codeMonkey.server.ts");
await ensureBoardReady();
const sql = await getSql();
const user = "spend-atomic-owner";

async function preparedProject() {
  const made = await startCodeProject(sql, user, {
    words: "Do not publish until I approve. Build my reading notes page. Budget $30.",
    card: {
      making: "a reading notes page", why: "I can find my notes again", forWhom: "me",
      outcome: "I find notes by typing a word", stakes: "play",
      doneWhen: ["Typing a word shows only matching notes"],
    },
    slices: [
      { key: "s1", title: "Publish the notes page", shows: "open the prepared page", doneWhen: ["The page opens"] },
      { key: "s2", title: "Search my notes", shows: "type a word", doneWhen: ["Typing a word shows matching notes"] },
    ],
  });
  assert.ok(made.ok, JSON.stringify(made));
  const readLink = async () => (await sql`SELECT data FROM buzzy_jobs WHERE id = ${made.jobId}`)[0].data.codeMonkey;
  const link = await readLink();
  const [one, two] = link.slices;
  for (const s of [one, two]) {
    assert.ok((await board.claim(s.missionId, link.agentName)).ok);
    assert.ok((await board.deliver(s.missionId, link.agentName, `Built ${s.key}`, ["https://example.test/proof"], { estimatedUsd: 0.01 })).ok);
  }
  await advanceCodeProject(sql, user, made.jobId);
  const reviewing = await readLink();
  const reviewer = reviewing.slices[0].reviewMissionId;
  assert.ok((await board.claim(reviewer, link.reviewerName)).ok);
  assert.ok((await board.deliver(reviewer, link.reviewerName, "VERDICT PASS", [], { estimatedUsd: 0.01 })).ok);
  await advanceCodeProject(sql, user, made.jobId);
  // A second builder attempt and its existing review can each deliver while the
  // owner approves s1. Keep that attempt running until the injected delivery.
  assert.ok((await board.moveMission(two.missionId, "ready", "test", "system")).ok);
  assert.ok((await board.claim(two.missionId, link.agentName)).ok);
  const current = await readLink();
  const lateReview = current.slices[1].reviewMissionId;
  assert.ok((await board.claim(lateReview, link.reviewerName)).ok);
  return { jobId: made.jobId, link: current, readLink, one, two, lateReview };
}

/**
 * Force a delivery at the spending snapshot boundary. Without a mission lock it
 * lands just AFTER the last read returns its old row. With a lock it lands just
 * BEFORE lock acquisition, and the following reads must see the committed cost.
 * This bypasses the process-local board queue, as another server's write would.
 */
function withRacingDelivery(lateId, usd) {
  let delivered = false;
  let lockedIds = [];
  let inTransaction = false;
  const wrapped = (...args) => sql(...args);
  wrapped.query = (...args) => sql.query(...args);
  wrapped.transaction = (fn) => sql.transaction(async (tx) => {
    inTransaction = true;
    const deliver = async () => {
      assert.ok(inTransaction);
      delivered = true;
      await tx`UPDATE ar_missions SET column_id = 'review', delivery = 'Concurrent delivery',
        usage = ${JSON.stringify({ estimatedUsd: usd })}::jsonb WHERE id = ${lateId}`;
    };
    const query = async (text, params = []) => {
      const locksMissions = /FROM\s+ar_missions\b/i.test(text) && /FOR\s+UPDATE/i.test(text);
      if (locksMissions && !delivered) await deliver();
      const rows = await tx.query(text, params);
      if (locksMissions) lockedIds = rows.map((r) => r.id).sort();
      if (!delivered && /SELECT\s+\*\s+FROM\s+ar_missions\s+WHERE\s+id\s*=/i.test(text) && params[0] === lateId) {
        await deliver();
      }
      return rows;
    };
    const scoped = (strings, ...values) => {
      let text = strings[0];
      for (let i = 0; i < values.length; i++) text += `$${i + 1}${strings[i + 1]}`;
      return query(text, values);
    };
    scoped.query = query;
    try {
      return await fn(scoped);
    } finally {
      inTransaction = false;
    }
  });
  return { sql: wrapped, delivered: () => delivered, lockedIds: () => lockedIds };
}

for (const source of ["builder", "reviewer"]) {
  for (const kind of ["looks-right", "not-yet"]) {
    const p = await preparedProject();
    const lateId = source === "builder" ? p.two.missionId : p.lateReview;
    const race = withRacingDelivery(lateId, 30);
    const result = await ownerActs(race.sql, user, p.jobId, { kind, sliceKey: "s1", text: "Make the heading bigger" });
    assert.ok(race.delivered(), "the competing delivery landed");
    assert.deepEqual(result, { ok: false, error: "budget_used_up" }, `${source} delivery must prevent ${kind} from starting paid work`);
    assert.equal((await board.getMission(p.one.missionId)).column, "review");
    assert.equal((await p.readLink()).slices[0].goAhead, undefined);
    const expectedLocks = p.link.slices.flatMap((s) => [s.missionId, s.reviewMissionId]).filter(Boolean).sort();
    assert.deepEqual(race.lockedIds(), expectedLocks, "all builder and reviewer rows share the action transaction");
    await advanceCodeProject(sql, user, p.jobId);
    assert.equal((await p.readLink()).spend.usedCents, 3003, "the competing cost is counted exactly once");
    await advanceCodeProject(sql, user, p.jobId);
    assert.equal((await p.readLink()).spend.usedCents, 3003);
    console.log(`PASS ${kind} waits for a concurrent ${source} delivery at the ceiling`);
  }
}

const ticking = await preparedProject();
ticking.link.source.words = "Publish the notes page. Budget $30.";
await sql`UPDATE buzzy_jobs SET data = jsonb_set(data, '{codeMonkey}', ${JSON.stringify(ticking.link)}::jsonb)
  WHERE id = ${ticking.jobId}`;
const tickRace = withRacingDelivery(ticking.lateReview, 29);
const held = await advanceCodeProject(tickRace.sql, user, ticking.jobId);
assert.ok(tickRace.delivered());
assert.equal(held.budget.verdict, "ask");
assert.equal(held.heldForBudget, true);
assert.equal((await board.getMission(ticking.one.missionId)).column, "review");
assert.equal((await board.getMission(ticking.two.missionId)).column, "running");
console.log("PASS ticks also hold new work when a concurrent reviewer delivery enters the near-limit band");

const free = await preparedProject();
await sql`UPDATE ar_missions SET column_id = 'review', delivery = 'Expensive completed work',
  usage = '{"estimatedUsd":30}'::jsonb WHERE id = ${free.two.missionId}`;
await advanceCodeProject(sql, user, free.jobId);
assert.deepEqual(await ownerActs(sql, user, free.jobId, { kind: "looks-right", sliceKey: "s2" }), { ok: true });
assert.equal((await board.getMission(free.two.missionId)).column, "done");
console.log("PASS accepting finished two-way work remains free at the ceiling");
await assert.rejects(board.lockMissions([free.one.missionId]), /require a board transaction/);
console.log("PASS mission locks cannot silently run outside a transaction");
console.log("BZ017: all checks passed");
process.exit(0);
