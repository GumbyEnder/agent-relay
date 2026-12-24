/** BZ018: ticks, review missions and owner top-ups commit together (real PGlite). */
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
const user = "poll-atomic-owner";
let failures = 0;
function check(label, actual, expected) {
  try {
    assert.deepEqual(actual, expected);
    console.log(`PASS ${label}`);
  } catch (error) {
    failures++;
    console.error(`FAIL ${label}: ${error.message}`);
  }
}

async function deliveredProject() {
  const made = await startCodeProject(sql, user, {
    words: "Build a reading notes page for me. Budget $20.",
    card: {
      making: "a reading notes page", why: "I can find my notes again", forWhom: "me",
      outcome: "I find notes by typing a word", stakes: "play",
      doneWhen: ["Typing a word shows only matching notes"],
    },
    slices: [{ key: "s1", title: "Search my notes", shows: "type a word", doneWhen: ["Typing a word shows matching notes"] }],
  });
  assert.ok(made.ok, JSON.stringify(made));
  const link = (await sql`SELECT data FROM buzzy_jobs WHERE id = ${made.jobId}`)[0].data.codeMonkey;
  assert.ok((await board.claim(link.slices[0].missionId, link.agentName)).ok);
  assert.ok((await board.deliver(link.slices[0].missionId, link.agentName, "Built the search", ["https://example.test/proof"], { estimatedUsd: 0.25 })).ok);
  return {
    jobId: made.jobId,
    link: async () => (await sql`SELECT data FROM buzzy_jobs WHERE id = ${made.jobId}`)[0].data.codeMonkey,
    reviews: async () => (await board.snapshot(link.projectId)).missions.filter((m) => m.tags.includes("review")),
  };
}

console.log("overlapping ticks and owner top-ups:");
const race = await deliveredProject();
await Promise.all([
  ...Array.from({ length: 4 }, () => advanceCodeProject(sql, user, race.jobId)),
  ownerActs(sql, user, race.jobId, { kind: "add-budget", dollars: 3 }),
  ownerActs(sql, user, race.jobId, { kind: "add-budget", dollars: 7 }),
]);
const racedLink = await race.link();
const racedReviews = await race.reviews();
check("four overlapping ticks create exactly one review", racedReviews.length, 1);
check("the saved link references the only paid review", racedReviews.map((r) => r.id), [racedLink.slices[0].reviewMissionId]);
check("both overlapping budget increases survive", racedLink.budget.cents, 3000);
check("both top-ups remain in the audit trail", racedLink.budget.added?.map((a) => a.cents).sort((a, b) => a - b), [300, 700]);
check("the builder's delivery is counted once", racedLink.spend.usedCents, 25);
await advanceCodeProject(sql, user, race.jobId);
check("retrying the tick creates no additional review", (await race.reviews()).length, 1);
check("a stranger cannot tick the project", await advanceCodeProject(sql, "stranger", race.jobId), null);
check("a stranger cannot increase its budget", await ownerActs(sql, "stranger", race.jobId, { kind: "add-budget", dollars: 5 }), { ok: false, error: "not_found" });

console.log("failure after writing a review mission, before saving the link:");
const crash = await deliveredProject();
const before = await crash.link();
const createMission = board.createMission;
board.createMission = async (...args) => {
  const made = await createMission(...args);
  assert.ok(made.ok);
  throw new Error("injected failure after review insert");
};
try {
  await assert.rejects(advanceCodeProject(sql, user, crash.jobId), /injected failure/);
} finally {
  board.createMission = createMission;
}
check("failed tick leaves no orphan paid review", (await crash.reviews()).length, 0);
check("failed tick leaves the saved link and spend unchanged", await crash.link(), before);
await advanceCodeProject(sql, user, crash.jobId);
const recovered = await crash.link();
check("retry after failure creates one linked review", (await crash.reviews()).map((r) => r.id), [recovered.slices[0].reviewMissionId]);
check("retry counts delivery once", recovered.spend.usedCents, 25);

console.log("database refuses the final project save after the board writes succeed:");
const refused = await deliveredProject();
await sql`UPDATE buzzy_jobs SET data = data || '{"bz018RejectSavedReview":true}'::jsonb WHERE id = ${refused.jobId}`;
const refusedBefore = await refused.link();
const boardBefore = await board.snapshot(refusedBefore.projectId);
const historyBefore = await sql`SELECT * FROM ar_mission_history WHERE project_id = ${refusedBefore.projectId} ORDER BY id`;
await sql`
  ALTER TABLE buzzy_jobs ADD CONSTRAINT bz018_reject_saved_review CHECK (
    NOT (data ? 'bz018RejectSavedReview') OR
    NOT ((data #> '{codeMonkey,slices,0}') ? 'reviewMissionId')
  )
`;
try {
  await assert.rejects(advanceCodeProject(sql, user, refused.jobId), /bz018_reject_saved_review/);
} finally {
  await sql`ALTER TABLE buzzy_jobs DROP CONSTRAINT bz018_reject_saved_review`;
}
check("SQL failure rolls back the review and board events", await board.snapshot(refusedBefore.projectId), boardBefore);
check("SQL failure rolls back review history", await sql`SELECT * FROM ar_mission_history WHERE project_id = ${refusedBefore.projectId} ORDER BY id`, historyBefore);
check("SQL failure preserves the project budget and spend", await refused.link(), refusedBefore);
await advanceCodeProject(sql, user, refused.jobId);
check("retry after a SQL failure creates exactly one review", (await refused.reviews()).length, 1);
console.log(`BZ018: ${failures ? `${failures} failed` : "all checks passed"}`);
process.exit(failures ? 1 : 0);
