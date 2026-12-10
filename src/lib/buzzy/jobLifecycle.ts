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
 * Reap starts that never got a single turn.
 *
 * Deliberately does NOT touch `updated_at`: the whole point is that these rows
 * are old. Bumping the timestamp would sort them to the top of the Library and
 * hide the only fact they carry.
 *
 * "Never got a turn" is two negative checks, not one: no chat message carrying
 * the job id AND no job event. A job with a message is a real conversation;
 * a job with events (including a delete) is already accounted for.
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
       AND NOT EXISTS (SELECT 1 FROM buzzy_chat_messages m WHERE m.job_id = j.id)
       AND NOT EXISTS (SELECT 1 FROM buzzy_job_events e WHERE e.job_id = j.id)
       AND NOT EXISTS (SELECT 1 FROM buzzy_papers p WHERE p.job_id = j.id)
    RETURNING j.id
  `) as Array<{ id: string }>;
  return rows.length;
}
