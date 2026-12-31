/**
 * What a job's status is allowed to mean.
 *
 * Before this, `status` was creation-time decoration: the start routes wrote
 * 'Discovering' and nothing ever moved it. A person who pressed Start and left
 * before typing left a row that read "Discovering" for ever, so "N jobs stalled
 * in Discovering" was really "N starts that never got a first turn" — 195 of 216
 * in the 30 days to 2026-12-09. The number looked like a broken interview and
 * was actually an abandoned start.
 *
 * The rules, in one place so the start routes, the chat turn and the boot sweep
 * cannot disagree:
 *
 *   created            -> 'Not started'     (nothing has been discovered yet)
 *   first turn w/ id   -> 'In progress'     (only from Not started / Discovering)
 *   no turn after N d  -> 'Abandoned'       (reaped at boot; see retention.mjs)
 *   finished/delivered -> untouched         (never demoted by this module)
 */

import type { Sql } from "@/lib/db";

/** Statuses that mean "a start that has not begun". Only these get promoted. */
const UNSTARTED = ["Not started", "Discovering", "Empty"];

/**
 * The person has spoken in this job: discovery has begun.
 *
 * Scoped to the owner so a guessed id cannot move someone else's row, and
 * restricted to the unstarted statuses so a job that is already 'Draft ready'
 * or 'Deliverable ready' is never demoted by a later turn. Returns true when a
 * row actually changed, which is what the test asserts.
 */
export async function markJobStarted(sql: Sql, jobId: string, userId: string): Promise<boolean> {
  if (!jobId || !userId) return false;
  const rows = (await sql`
    UPDATE buzzy_jobs
       SET status = 'In progress', updated_at = now()
     WHERE id = ${jobId}
       AND user_id = ${userId}
       AND status IN ('Not started', 'Discovering', 'Empty')
    RETURNING id
  `) as Array<{ id: string }>;
  return rows.length > 0;
}

/**
 * The status a reader is allowed to see.
 *
 * 'Discovering' is a legacy value: the old start routes wrote it and nothing
 * moved it. Once the routes stopped writing it, the rows that still carry it
 * are not one thing — a job with a chat message or a job event is a
 * conversation someone actually had (markJobStarted would have promoted it had
 * the row been touched since), and a row with neither is a start that never
 * began. Showing the raw column would put the word "Discovering" on a finished
 * work list; showing "Not started" for the first kind would be a lie.
 *
 * Display only. The column, the sweeper and the schedules keep reading the
 * stored value; this is what the API hands the page.
 *
 * Every query that returns a job status must also return the evidence, by the
 * same two checks the sweeper uses (see reapAbandonedJobs):
 *
 *   (EXISTS (SELECT 1 FROM buzzy_chat_messages m
 *             WHERE m.job_id = buzzy_jobs.id AND m.user_id = buzzy_jobs.user_id
 *             AND m.role = 'user')
 *    OR EXISTS (SELECT 1 FROM buzzy_job_events e WHERE e.job_id = buzzy_jobs.id))
 *
 * The message check carries user_id as well as job_id so it can use
 * idx_buzzy_messages_user_job (user_id, job_id, created_at); job_id alone
 * cannot lead that index.
 */
export function displayJobStatus(status: unknown, hasStarted: boolean): string {
  const s = typeof status === "string" ? status.trim() : "";
  if (s === "Discovering") return hasStarted ? "In progress" : "Not started";
  return s || "Not started";
}

/**
 * Reap starts that never got a single turn.
 *
 * Deliberately does NOT touch `updated_at`: the whole point is that these rows
 * are old. Bumping the timestamp would sort them to the top of the Library and
 * hide the only fact they carry.
 *
 * "Never got a turn" is two negative checks, not one: no USER chat message
 * carrying the job id AND no job event. A job with a user message is a real
 * conversation; a job with events (including a delete) is already accounted
 * for. The message check is role-scoped on purpose: every started job now
 * carries a seeded assistant first question (seedFirstQuestion below), and
 * BeeZilla talking is not a turn — an any-message check would make every
 * started job permanently un-reapable.
 *
 * A third negative check: no filed paper. paper.ts savePaper() creates its own
 * 'Not started' job when a document is dropped with no job and no session, and
 * writes no chat message for it — so a person who files a document and never
 * types a word looked exactly like an abandoned start, and the sweep marked
 * their document Abandoned 14 days later. A job carrying a buzzy_papers row is
 * a filed document, not a start that went nowhere. Keep this in step with
 * sweepAbandonedJobs() in scripts/retention.mjs (test-job-lifecycle.ts asserts
 * the two agree).
 */
export async function reapAbandonedJobs(sql: Sql, days = 14): Promise<number> {
  const age = Math.max(1, Math.trunc(days));
  const rows = (await sql`
    UPDATE buzzy_jobs j
       SET status = 'Abandoned'
     WHERE j.status IN ('Not started', 'Discovering', 'Empty')
       AND j.created_at < now() - (${age} || ' days')::interval
       AND NOT EXISTS (SELECT 1 FROM buzzy_chat_messages m WHERE m.job_id = j.id AND m.role = 'user')
       AND NOT EXISTS (SELECT 1 FROM buzzy_job_events e WHERE e.job_id = j.id)
       AND NOT EXISTS (SELECT 1 FROM buzzy_papers p WHERE p.job_id = j.id)
    RETURNING j.id
  `) as Array<{ id: string }>;
  return rows.length;
}

/**
 * Persist a starter's first question as the job's opening assistant row.
 *
 * QA bug 3: the start and repeat routes return the first question in the HTTP
 * body and the client keeps it in chatState only, so a reload read an empty
 * transcript and the generic opener overwrote the job's actual question. The
 * row is written at creation so the transcript is the source of truth.
 *
 * session_id stays NULL on purpose: the job thread is keyed by job_id (the
 * client detaches the session when a job starts), and a NULL session_id keeps
 * the row out of session transcripts and out of the session last_activity
 * derivation (migrations/0042). Never set session_id here.
 *
 * The row is deliberately assistant-role and does not count as a turn:
 * reapAbandonedJobs and the has_started evidence checks key on role = 'user'
 * (see the comments above). Call sites treat this as best-effort — the job row
 * is the contract; a failed seed degrades to the pre-fix opener behaviour.
 */
export async function seedFirstQuestion(
  sql: Sql,
  args: { userId: string; jobId: string; content: string },
): Promise<boolean> {
  const text = typeof args.content === "string" ? args.content.trim() : "";
  if (!text) return false;
  await sql`
    INSERT INTO buzzy_chat_messages (user_id, job_id, role, content)
    VALUES (${args.userId}, ${args.jobId}, 'assistant', ${text})
  `;
  return true;
}
