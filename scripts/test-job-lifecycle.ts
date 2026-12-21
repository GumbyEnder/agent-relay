/**
 * A job's status has to mean something.
 *
 * Proved here, against a real PGlite database:
 *
 *   1. the first turn promotes an unstarted job to 'In progress';
 *   2. a finished job is never demoted by a later turn;
 *   3. another owner's job cannot be moved by a guessed id;
 *   4. a start with no turn is 'Abandoned' after the age, and only then;
 *   5. a job with a USER message or an event is never reaped, however old;
 *   6. the reap does not touch `updated_at` (these rows are old, and bumping the
 *      timestamp would sort them to the top of the Library);
 *   7. the boot sweep in scripts/retention.mjs and the app's reap agree;
 *   8. a job carrying a filed paper is never reaped by either sweep — a document
 *      dropped with no job and no turn is a filed document, not an abandoned start.
 *   9. a legacy 'Discovering' row is labelled from its own evidence on the way
 *      out ('In progress' with a turn, 'Not started' without), never printed raw.
 *  10. the seeded first question (QA bug 3) comes back as the first transcript
 *      row on reload, and does not shield an abandoned start — the reap and the
 *      has_started evidence key on role = 'user'; BeeZilla talking is not a turn.
 *
 *   npx tsx scripts/test-job-lifecycle.ts
 */
import { PGlite } from "@electric-sql/pglite";
import { displayJobStatus, markJobStarted, reapAbandonedJobs, seedFirstQuestion } from "../src/lib/buzzy/jobLifecycle";
import { sweepAbandonedJobs } from "./retention.mjs";
import type { Sql } from "../src/lib/db";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

async function main() {
  // ── 9. the label a legacy row is allowed to carry ─────────────────────
  check("legacy 'Discovering' with a turn reads as 'In progress'", displayJobStatus("Discovering", true) === "In progress");
  check("legacy 'Discovering' with nothing reads as 'Not started'", displayJobStatus("Discovering", false) === "Not started");
  check("a real status passes through untouched", displayJobStatus("Draft ready", false) === "Draft ready");
  check("no stored status reads as 'Not started'", displayJobStatus(null, false) === "Not started");

  const db = new PGlite();
  const run = async (parts: TemplateStringsArray, ...values: unknown[]) => {
    let text = parts[0] ?? "";
    for (let i = 0; i < values.length; i++) text += `$${i + 1}${parts[i + 1] ?? ""}`;
    return (await db.query(text, values as never[])).rows as never[];
  };
  const sql = run as unknown as Sql;

  try {
    await db.exec(`
      CREATE TABLE buzzy_jobs (
        id text PRIMARY KEY,
        user_id text NOT NULL,
        status text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      -- Shape of migrations/0016 + 0017, only the columns these checks touch.
      -- id defaults so seedFirstQuestion (which lets the store assign the
      -- primary key) runs against it verbatim.
      CREATE TABLE buzzy_chat_messages (
        id text PRIMARY KEY DEFAULT gen_random_uuid()::text,
        user_id text,
        job_id text,
        role text,
        content text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE buzzy_job_events (id text PRIMARY KEY, job_id text, action text);
      -- Shape of migrations/0022_buzzy_papers.sql, only the columns this test reads.
      CREATE TABLE buzzy_papers (
        id text PRIMARY KEY,
        user_id text NOT NULL,
        company_id text NOT NULL,
        job_id text,
        session_id text,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    // Seeds -----------------------------------------------------------------
    await db.query(
      `INSERT INTO buzzy_jobs (id, user_id, status) VALUES
         ('fresh',    'alice', 'Not started'),
         ('stale',    'alice', 'Discovering'),
         ('done',     'alice', 'Draft ready'),
         ('foreign',  'bob',   'Not started'),
         ('old-empty','alice', 'Not started'),
         ('old-msg',  'alice', 'Discovering'),
         ('old-event','alice', 'Discovering'),
         ('old-paper','alice', 'Not started'),
         ('young',    'alice', 'Not started')`,
    );
    // Age the rows that should be reaped, and the ones that must survive on merit.
    await db.query(`UPDATE buzzy_jobs SET created_at = now() - interval '15 days' WHERE id IN ('old-empty','old-msg','old-event','old-paper')`);
    await db.query(`UPDATE buzzy_jobs SET created_at = now() - interval '2 days' WHERE id = 'young'`);
    // Freeze updated_at so "the reap did not bump it" is a real assertion.
    await db.query(`UPDATE buzzy_jobs SET updated_at = timestamp '2020-01-01 00:00:00Z' WHERE id = 'old-empty'`);
    await db.query(`INSERT INTO buzzy_chat_messages (id, job_id, role) VALUES ('m1','old-msg','user')`);
    await db.query(`INSERT INTO buzzy_job_events (id, job_id, action) VALUES ('e1','old-event','delete')`);
    // A document filed on its own: paper.ts savePaper() creates this job and writes
    // no chat message, which is exactly what the sweep used to mistake for a start.
    await db.query(
      `INSERT INTO buzzy_papers (id, user_id, company_id, job_id, session_id)
       VALUES ('pp_test_paper_job', 'alice', 'co_test0001abcd', 'old-paper', NULL)`,
    );

    // 1 — first turn promotes ----------------------------------------------
    check("a 'Not started' job moves to 'In progress' on its first turn", (await markJobStarted(sql, "fresh", "alice")) === true);
    const fresh = (await db.query(`SELECT status FROM buzzy_jobs WHERE id = 'fresh'`)).rows[0] as { status: string };
    check("…and the stored status is 'In progress'", fresh.status === "In progress", fresh.status);

    // An older row still says 'Discovering' — the same promotion must work.
    check("a legacy 'Discovering' job moves to 'In progress' too", (await markJobStarted(sql, "stale", "alice")) === true);

    // 2 — finished rows are never demoted -----------------------------------
    check("a 'Draft ready' job is not demoted by a later turn", (await markJobStarted(sql, "done", "alice")) === false);
    const done = (await db.query(`SELECT status FROM buzzy_jobs WHERE id = 'done'`)).rows[0] as { status: string };
    check("…and keeps its status", done.status === "Draft ready", done.status);

    // 3 — owner scope --------------------------------------------------------
    check("another owner's job cannot be moved by id", (await markJobStarted(sql, "foreign", "alice")) === false);
    const foreign = (await db.query(`SELECT status FROM buzzy_jobs WHERE id = 'foreign'`)).rows[0] as { status: string };
    check("…and the stranger's status is untouched", foreign.status === "Not started", foreign.status);

    // 4/5/6 — the reap -------------------------------------------------------
    const reaped = await reapAbandonedJobs(sql, 14);
    check("the reap marks exactly the one abandoned start", reaped === 1, String(reaped));
    const statuses = Object.fromEntries(
      ((await db.query(`SELECT id, status FROM buzzy_jobs`)).rows as Array<{ id: string; status: string }>).map((r) => [r.id, r.status]),
    );
    check("an old start with no turn is 'Abandoned'", statuses["old-empty"] === "Abandoned", statuses["old-empty"]);
    check("an old job with a message is left alone", statuses["old-msg"] === "Discovering", statuses["old-msg"]);
    check("an old job with an event is left alone", statuses["old-event"] === "Discovering", statuses["old-event"]);
    check("an old job with a filed paper is left alone (a filed document is not an abandoned start)", statuses["old-paper"] === "Not started", statuses["old-paper"]);
    check("a young empty start is left alone", statuses["young"] === "Not started", statuses["young"]);
    check("a job that has started is never reaped", statuses["fresh"] === "In progress", statuses["fresh"]);

    const stamp = (await db.query(`SELECT updated_at FROM buzzy_jobs WHERE id = 'old-empty'`)).rows[0] as { updated_at: Date };
    check(
      "the reap does not bump updated_at",
      new Date(stamp.updated_at).toISOString().startsWith("2020-01-01"),
      String(stamp.updated_at),
    );

    // 7 — the boot sweep agrees with the app's reap ---------------------------
    await db.query(`INSERT INTO buzzy_jobs (id, user_id, status, created_at) VALUES ('boot-empty','alice','Not started', now() - interval '30 days')`);
    const byBoot = await sweepAbandonedJobs({ query: async (text: string, params: unknown[]) => (await db.query(text, params as never[])).rows }, 14);
    check("the retention sweep reaps the same class of row", byBoot === 1, String(byBoot));
    const boot = (await db.query(`SELECT status FROM buzzy_jobs WHERE id = 'boot-empty'`)).rows[0] as { status: string };
    check("…setting it to 'Abandoned'", boot.status === "Abandoned", boot.status);
    const bootPaper = (await db.query(`SELECT status FROM buzzy_jobs WHERE id = 'old-paper'`)).rows[0] as { status: string };
    check("…and the boot sweep also leaves a filed paper alone", bootPaper.status === "Not started", bootPaper.status);

    const second = await reapAbandonedJobs(sql, 14);
    check("reaping twice changes nothing more (idempotent)", second === 0, String(second));

    // 8 — the paper row is what saved it, not the status it happens to carry ---
    await db.query(`DELETE FROM buzzy_papers WHERE job_id = 'old-paper'`);
    const withoutPaper = await reapAbandonedJobs(sql, 14);
    check("with the paper row gone the same job is reaped (the paper row is the only guard)", withoutPaper === 1, String(withoutPaper));
    const paperGone = (await db.query(`SELECT status FROM buzzy_jobs WHERE id = 'old-paper'`)).rows[0] as { status: string };
    check("…and it then reads 'Abandoned'", paperGone.status === "Abandoned", paperGone.status);

    // 10 — QA bug 3: the seeded first question survives a reload, and does
    // not shield an abandoned start (the reap keys on role = 'user') --------
    await db.query(`INSERT INTO buzzy_jobs (id, user_id, status, created_at) VALUES ('old-seeded','alice','Not started', now() - interval '15 days')`);
    const question = "Who is this handover for, and what are they taking over?";
    check("the seed helper writes the opening assistant row", (await seedFirstQuestion(sql, { userId: "alice", jobId: "old-seeded", content: question })) === true);
    // (a) the reload fix: the jobId branch of GET /api/buzzy/transcript, run
    // verbatim, returns the first question as the first row.
    const transcript = ((await db.query(
      `SELECT job_id, role, content, created_at FROM buzzy_chat_messages
        WHERE user_id = 'alice' AND job_id = 'old-seeded'
        ORDER BY created_at ASC LIMIT 50`,
    )).rows) as Array<{ job_id: string; role: string; content: string }>;
    check(
      "a reload sees the first question as the first transcript row",
      transcript.length === 1 && transcript[0].role === "assistant" && transcript[0].content === question,
      JSON.stringify(transcript),
    );
    // (b) a seeded job WITH a user turn is never reaped…
    await db.query(`INSERT INTO buzzy_chat_messages (user_id, job_id, role, content) VALUES ('alice','old-seeded','user','The handover is for the night shift.')`);
    // …while a seeded job with no turn still is, however old.
    await db.query(`INSERT INTO buzzy_jobs (id, user_id, status, created_at) VALUES ('young-seeded','alice','Not started', now() - interval '15 days')`);
    await seedFirstQuestion(sql, { userId: "alice", jobId: "young-seeded", content: "What's the invoice — who's it from and to, the amount, and when was it due?" });
    const reapedSeeded = await reapAbandonedJobs(sql, 14);
    check("the reap still takes a seeded start that never got a turn", reapedSeeded === 1, String(reapedSeeded));
    const seeded = Object.fromEntries(
      ((await db.query(`SELECT id, status FROM buzzy_jobs WHERE id IN ('old-seeded','young-seeded')`)).rows as Array<{ id: string; status: string }>).map((r) => [r.id, r.status]),
    );
    check("…a seeded job WITH a user message is left alone", seeded["old-seeded"] === "Not started", seeded["old-seeded"]);
    check("…and a seeded job without one is 'Abandoned'", seeded["young-seeded"] === "Abandoned", seeded["young-seeded"]);
    // The seed guard from brief 17051: only non-empty strings seed. An empty or
    // whitespace-only first question writes no row and reports false.
    check("an empty first question is not seeded", (await seedFirstQuestion(sql, { userId: "alice", jobId: "young-seeded", content: "   " })) === false);
    const seedRows = ((await db.query(`SELECT count(*)::int AS n FROM buzzy_chat_messages WHERE job_id = 'young-seeded' AND role = 'assistant'`)).rows) as Array<{ n: number }>;
    check("…and writes no assistant row", seedRows[0].n === 1, String(seedRows[0].n));
  } finally {
    await db.close();
  }

  console.log(`\n${failures === 0 ? "all checks passed" : `${failures} check(s) failed`}`);
  if (failures > 0) process.exit(1);
}

main().catch((e) => {
  console.error("ERR", e);
  process.exit(1);
});
