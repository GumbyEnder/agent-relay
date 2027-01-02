/**
 * BZ-F022-23 / issue #165 — behavioural tests for `ensureExecutionBoard`.
 *
 * Card #159 shipped the module but no script asserted what Approve actually
 * creates. Proved here, against the REAL migrations booted on offline PGlite
 * (no DATABASE_URL, no network, no model runs):
 *
 *   (a) an approved job with a durable approval audit creates the execution
 *       board (ar_projects), the bound worker agent (ar_agents +
 *       ar_board_agents) and the first ticket (ar_missions), and persists the
 *       linkage on buzzy_jobs.data.execution;
 *   (b) a repeated call is idempotent — the same linkage comes back and no
 *       second board, agent, membership or ticket row exists;
 *   (c) a job without the durable approval audit (not approved, or approved
 *       but no accepted document version) is refused with `approval_required`
 *       and creates no artifacts; a job the caller does not own reads as
 *       `no_document`;
 *   (d) a cross-account identifier cannot attach to another account's job or
 *       board: the other account's job is invisible (user-scoped), its board
 *       is untouched, and the second account's own approval cuts its own board.
 *
 * Run: `npx tsx scripts/test-sweep-bz-exec-board-approve.ts`
 * (auto-discovered by scripts/run-sweep-tests.mjs).
 */
import assert from "node:assert/strict";
import { boardOps, ensureBoardReady } from "../src/lib/board-server";
import { dbSource, getSql, type Sql } from "../src/lib/db";
import { documentIdForJob } from "../src/lib/buzzy/documents";
import { ensureExecutionBoard } from "../src/lib/buzzy/execution";

let failures = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL  ${name}  — ${e instanceof Error ? e.message : String(e)}`);
  }
}

async function main() {
  // Offline guarantee: this test must never touch a live database.
  if (process.env.DATABASE_URL && process.env.DATABASE_URL.trim()) {
    throw new Error("DATABASE_URL is set — refusing to run against a live database");
  }
  assert.equal(dbSource, "pglite", "the suite runs on the embedded PGlite backend");

  // Real migrations from migrations/ are applied by getSql() on first use.
  await ensureBoardReady();
  const sql = (await getSql()) as Sql;

  const q = async <T>(text: string, params: unknown[] = []) =>
    (await sql.query<T>(text, params)) as T[];

  /** Seed one job plus (optionally) its accepted document audit trail. */
  async function seedJob(opts: {
    id: string;
    userId: string;
    title: string;
    approved?: boolean;
    acceptVersion?: number | null;
    content?: string;
  }) {
    const data = opts.approved ? { approved: true } : {};
    await q(
      `INSERT INTO buzzy_jobs (id, user_id, title, status, data)
       VALUES ($1, $2, $3, 'Draft ready', $4::jsonb)`,
      [opts.id, opts.userId, opts.title, JSON.stringify(data)],
    );
    if (opts.acceptVersion != null) {
      const docId = documentIdForJob(opts.id);
      await q(
        `INSERT INTO buzzy_documents
           (id, user_id, job_id, title, status, current_version, accepted_version)
         VALUES ($1, $2, $3, $4, 'accepted', $5, $5)`,
        [docId, opts.userId, opts.id, opts.title, opts.acceptVersion],
      );
      if (opts.acceptVersion > 1) {
        await q(
          `INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES ($1, 1, 'an earlier draft')`,
          [docId],
        );
      }
      await q(
        `INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES ($1, $2, $3)`,
        [docId, opts.acceptVersion, opts.content ?? "the approved text"],
      );
    }
  }

  const jobData = async (jobId: string) =>
    (await q<{ data: Record<string, unknown> }>(`SELECT data FROM buzzy_jobs WHERE id = $1`, [jobId]))[0]?.data ?? {};
  const projectsNamed = async (name: string) =>
    q<{ id: string }>(`SELECT id FROM ar_projects WHERE name = $1`, [name]);
  const missionsFor = async (projectId: string) =>
    q<{ id: string; title: string; source: string | null; external_id: string | null }>(
      `SELECT id, title, source, external_id FROM ar_missions WHERE project_id = $1`,
      [projectId],
    );

  // ── (a) Approve creates board + agent + first ticket ──────────────────
  const ALICE = `user_alice_${Date.now()}`;
  const BOB = `user_bob_${Date.now()}`;
  const JOB_A = "job_alice_1";
  await seedJob({ id: JOB_A, userId: ALICE, title: "Night shift handover", approved: true, acceptVersion: 2, content: "Handover text, exact version." });

  const first = await ensureExecutionBoard(sql, ALICE, JOB_A);
  check("an approved job with an accepted document is executed", () => {
    assert.equal(first.ok, true);
    assert.equal(first.ok && first.created, true);
  });

  const exec = first.ok ? first.execution : null;
  check("the execution link carries project, agent, mission and version", () => {
    assert.ok(exec, "no execution link returned");
    assert.match(exec!.projectId, /^board_/);
    assert.match(exec!.agentName, /^bz-job-[a-z0-9]+$/);
    assert.ok(exec!.missionId, "missionId is empty");
    assert.equal(exec!.acceptedVersion, 2);
  });

  const projectRow = (await q<Record<string, unknown>>(
    `SELECT id, name, slug, owner_user_id FROM ar_projects WHERE id = $1`,
    [exec?.projectId ?? ""],
  ))[0];
  check("the board is owned by the approving account", () => {
    assert.ok(projectRow, "board row missing");
    assert.equal(projectRow.owner_user_id, ALICE);
    assert.equal(projectRow.name, "BZ job: Night shift handover");
  });

  const agentRows = await q<Record<string, unknown>>(
    `SELECT id, name, harness, role, skills FROM ar_agents WHERE name = $1`,
    [exec?.agentName ?? ""],
  );
  check("the worker agent exists with the contract's harness/role/skills", () => {
    assert.equal(agentRows.length, 1, `expected one agent, got ${agentRows.length}`);
    assert.equal(agentRows[0].harness, "hermes");
    assert.equal(agentRows[0].role, "worker");
    const skills = agentRows[0].skills;
    assert.deepEqual(
      Array.isArray(skills) ? skills : JSON.parse(String(skills ?? "[]")),
      ["buzzy-job"],
    );
  });

  const memberships = await q<{ n: string }>(
    `SELECT count(*)::text AS n FROM ar_board_agents
      WHERE project_id = $1 AND agent_id = $2`,
    [exec?.projectId ?? "", agentRows[0]?.id ?? ""],
  );
  check("the agent is bound to the board", () => {
    assert.equal(memberships[0].n, "1");
  });

  const missionRows = await missionsFor(exec?.projectId ?? "");
  check("the first ticket sits on the new board", () => {
    assert.equal(missionRows.length, 1, `expected one mission, got ${missionRows.length}`);
    assert.equal(missionRows[0].id, exec?.missionId);
    assert.equal(missionRows[0].title, "Deliver approved work: Night shift handover");
    assert.equal(missionRows[0].source, "github");
    assert.ok(missionRows[0].external_id, "mission has no external identity");
  });

  const storedData = await jobData(JOB_A);
  check("the linkage is persisted on the job row", () => {
    const stored = storedData.execution as { projectId: string; missionId: string; acceptedVersion: number } | undefined;
    assert.ok(stored, "buzzy_jobs.data.execution was not written");
    assert.equal(stored.projectId, exec?.projectId);
    assert.equal(stored.missionId, exec?.missionId);
    assert.equal(stored.acceptedVersion, 2);
  });

  // ── (b) a repeated approval is idempotent ──────────────────────────────
  const second = await ensureExecutionBoard(sql, ALICE, JOB_A);
  check("a repeated call returns the existing linkage, uncreated", () => {
    assert.equal(second.ok, true);
    assert.equal(second.ok && second.created, false);
    assert.equal(second.ok && second.execution.projectId, exec?.projectId);
    assert.equal(second.ok && second.execution.missionId, exec?.missionId);
  });
  const counts = {
    projects: (await projectsNamed(`BZ job: Night shift handover`)).length,
    agents: (await q<{ n: string }>(`SELECT count(*)::text AS n FROM ar_agents WHERE name = $1`, [exec?.agentName ?? ""]))[0].n,
    missions: (await missionsFor(exec?.projectId ?? "")).length,
    memberships: (await q<{ n: string }>(`SELECT count(*)::text AS n FROM ar_board_agents WHERE project_id = $1`, [exec?.projectId ?? ""]))[0].n,
  };
  check("a repeated call duplicates nothing", () => {
    assert.equal(counts.projects, 1, `boards: ${counts.projects}`);
    assert.equal(counts.agents, "1", `agents: ${counts.agents}`);
    assert.equal(counts.missions, 1, `missions: ${counts.missions}`);
    assert.equal(counts.memberships, "1", `memberships: ${counts.memberships}`);
  });

  // ── (c) no durable approval audit → refusal, no artifacts ──────────────
  const JOB_UNAPPROVED = "job_alice_2";
  await seedJob({ id: JOB_UNAPPROVED, userId: ALICE, title: "Unapproved draft", approved: false, acceptVersion: 1 });
  const refusedUnapproved = await ensureExecutionBoard(sql, ALICE, JOB_UNAPPROVED);
  check("a job that is not approved is refused", () => {
    assert.deepEqual(refusedUnapproved, { ok: false, code: "approval_required" });
  });

  const JOB_NO_DOC = "job_alice_3";
  await seedJob({ id: JOB_NO_DOC, userId: ALICE, title: "Approved but never accepted", approved: true });
  const refusedNoDoc = await ensureExecutionBoard(sql, ALICE, JOB_NO_DOC);
  check("an approved job with no accepted document version is refused", () => {
    assert.deepEqual(refusedNoDoc, { ok: false, code: "approval_required" });
  });

  const refusedMissing = await ensureExecutionBoard(sql, ALICE, "job_does_not_exist");
  check("an unknown job reads as no_document", () => {
    assert.deepEqual(refusedMissing, { ok: false, code: "no_document" });
  });

  const strayBoards = await projectsNamed(`BZ job: Unapproved draft`);
  const strayBoards2 = await projectsNamed(`BZ job: Approved but never accepted`);
  const unapprovedData = await jobData(JOB_UNAPPROVED);
  const noDocData = await jobData(JOB_NO_DOC);
  check("a refused job creates no board, agent or ticket", () => {
    assert.equal(strayBoards.length, 0);
    assert.equal(strayBoards2.length, 0);
    assert.equal(unapprovedData.execution, undefined);
    assert.equal(noDocData.execution, undefined);
  });

  // ── (d) cross-account identifiers attach to nothing ────────────────────
  const byStranger = await ensureExecutionBoard(sql, BOB, JOB_A);
  check("another account cannot reach a job by guessing its id", () => {
    assert.deepEqual(byStranger, { ok: false, code: "no_document" });
  });

  const aliceBoardAfter = (await q<Record<string, unknown>>(
    `SELECT owner_user_id FROM ar_projects WHERE id = $1`,
    [exec?.projectId ?? ""],
  ))[0];
  const aliceMissionsAfter = await missionsFor(exec?.projectId ?? "");
  check("the stranger's refused call leaves the victim board untouched", () => {
    assert.equal(aliceBoardAfter.owner_user_id, ALICE);
    assert.equal(aliceMissionsAfter.length, 1);
  });

  const JOB_BOB = "job_bob_own";
  await seedJob({ id: JOB_BOB, userId: BOB, title: "Bob's own job", approved: true, acceptVersion: 1, content: "Bob approved this." });
  const bobsBoard = await ensureExecutionBoard(sql, BOB, JOB_BOB);
  check("the second account's own approval cuts its own board", () => {
    assert.equal(bobsBoard.ok, true);
    assert.equal(bobsBoard.ok && bobsBoard.created, true);
    assert.notEqual(bobsBoard.ok && bobsBoard.execution.projectId, exec?.projectId);
  });
  const bobProject = (await q<Record<string, unknown>>(
    `SELECT owner_user_id FROM ar_projects WHERE id = $1`,
    [bobsBoard.ok ? bobsBoard.execution.projectId : ""],
  ))[0];
  check("Bob's board is owned by Bob, not borrowed from Alice", () => {
    assert.equal(bobProject.owner_user_id, BOB);
  });

  // boardOps round-trip: the persisted linkage still resolves.
  const resolved = await boardOps.getProject(exec?.projectId ?? "");
  check("the persisted project id resolves through the board facade", () => {
    assert.ok(resolved);
    assert.equal(resolved.id, exec?.projectId);
  });

  console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`);
  if (failures > 0) process.exit(1);
}

main().catch((e) => {
  console.error("ERR", e);
  process.exit(1);
});