/**
 * Buzzy scheduled jobs (plan doc 23, component #5).
 *
 * A scheduled run is a chatLoop invocation whose output ALWAYS lands as a
 * draft in the approve queue — never a sent thing. The harness works while
 * the owner doesn't; the owner still decides everything.
 */

export interface DueJob {
  id: string;
  user_id: string;
  company_id: string | null;
  name: string;
  prompt: string;
  cadence: string;
}

/** Jobs due to run now. */
export async function dueScheduledJobs(sql: any, limit = 5): Promise<DueJob[]> {
  return (await sql`
    UPDATE buzzy_scheduled_jobs AS job
    SET next_run_at = now() + interval '30 minutes', updated_at = now()
    WHERE job.id IN (
      SELECT id FROM buzzy_scheduled_jobs
      WHERE enabled = true AND next_run_at <= now()
      ORDER BY next_run_at ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING job.id, job.user_id, job.company_id, job.name, job.prompt, job.cadence
  `) as DueJob[];
}

/** Bump the schedule after a run (or a failed attempt — retry next cadence). */
export async function markScheduledRun(sql: any, id: string, resultSummary: string | null, cadence: string): Promise<void> {
  const days = cadence === "daily" ? 1 : cadence === "monthly" ? 30 : 7;
  await sql`
    UPDATE buzzy_scheduled_jobs
    SET next_run_at = now() + (${days} || ' days')::interval,
        last_result = ${resultSummary},
        updated_at = now()
    WHERE id = ${id}
  `;
}

// ── Create / list / cancel (CR-38) ──────────────────────────────────────
//
// These three live here, not in the HTTP route, because there are now TWO
// callers: `POST/GET/DELETE /api/buzzy/scheduled` and the model-callable
// `schedule_job` tool (scheduleJob.ts). One store, one set of bounds — the
// tool cannot drift from what the route would accept, and a job created from
// Talk is the same row the route lists.

/** Longest name we keep; the route has always cut at 80. */
export const SCHEDULE_NAME_MAX = 80;
/** Longest instruction we keep; the route has always cut at 2000. */
export const SCHEDULE_PROMPT_MAX = 2000;
/** One person's jobs, newest first — the same 50 the route lists. */
export const SCHEDULE_LIST_MAX = 50;
/** A runaway turn cannot fill the table: one turn may call the tool 3 times. */
export const SCHEDULE_PER_USER_MAX = 50;
/** The only cadences the store understands (the route's whitelist, unchanged). */
export const SCHEDULE_CADENCES = ["daily", "weekly", "monthly"] as const;
export type ScheduleCadence = (typeof SCHEDULE_CADENCES)[number];

export interface ScheduledJobRow {
  id: string;
  name: string;
  prompt: string;
  cadence: string;
  next_run_at: unknown;
  last_result: string | null;
  enabled: boolean;
}

/** The person's own words for a cadence, or null when we cannot tell — never a default. */
export function normalizeCadence(raw: unknown): ScheduleCadence | null {
  const t = String(raw ?? "").trim().toLowerCase();
  if (!t) return null;
  if (/^(daily|every day|each day|every morning|every weekday|day)$/.test(t)) return "daily";
  if (
    /^(weekly|every week|each week|week)$/.test(t) ||
    /^every (monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/.test(t)
  ) {
    return "weekly";
  }
  if (/^(monthly|every month|each month|month|every 4 weeks)$/.test(t)) return "monthly";
  return (SCHEDULE_CADENCES as readonly string[]).includes(t) ? (t as ScheduleCadence) : null;
}

/** Plain one-line name: whitespace collapsed, cut at the store's limit. */
export function normalizeScheduleName(raw: unknown): string {
  return String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, SCHEDULE_NAME_MAX);
}

export function normalizeSchedulePrompt(raw: unknown): string {
  return String(raw ?? "").trim().slice(0, SCHEDULE_PROMPT_MAX);
}

/** First run: one cadence step out, so a daily job is not silently weekly. */
function firstRunDays(cadence: ScheduleCadence): number {
  return cadence === "daily" ? 1 : cadence === "monthly" ? 30 : 7;
}

export type CreateScheduleResult =
  | { ok: true; job: { id: string; name: string; cadence: ScheduleCadence; nextRunAt: unknown } }
  | { ok: false; code: "bad_name" | "bad_prompt" | "bad_cadence" | "limit_reached"; error: string };

export async function createScheduledJob(
  sql: any,
  userId: string,
  input: { name: unknown; prompt: unknown; cadence: unknown; companyId?: string | null },
): Promise<CreateScheduleResult> {
  const name = normalizeScheduleName(input.name);
  const prompt = normalizeSchedulePrompt(input.prompt);
  if (!name) return { ok: false, code: "bad_name", error: "A scheduled job needs a short name." };
  if (!prompt) return { ok: false, code: "bad_prompt", error: "A scheduled job needs an instruction to run." };
  const cadence = normalizeCadence(input.cadence);
  if (!cadence) {
    return {
      ok: false,
      code: "bad_cadence",
      error: "cadence must be daily, weekly or monthly — ask the person which one; do not choose for them.",
    };
  }
  const count = await sql`
    SELECT count(*)::int AS n FROM buzzy_scheduled_jobs WHERE user_id = ${userId}
  `;
  if (Number(count[0]?.n ?? 0) >= SCHEDULE_PER_USER_MAX) {
    return {
      ok: false,
      code: "limit_reached",
      error: `This account already has ${SCHEDULE_PER_USER_MAX} scheduled jobs. Cancel one before adding another.`,
    };
  }
  const id = "sch_" + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  const days = firstRunDays(cadence);
  const rows = await sql`
    INSERT INTO buzzy_scheduled_jobs (id, user_id, company_id, name, prompt, cadence, next_run_at)
    VALUES (${id}, ${userId}, ${input.companyId ?? null}, ${name}, ${prompt}, ${cadence},
            now() + (${days} || ' days')::interval)
    RETURNING id, name, cadence, next_run_at
  `;
  const row = rows[0];
  return {
    ok: true,
    job: { id: String(row.id), name: String(row.name), cadence: row.cadence as ScheduleCadence, nextRunAt: row.next_run_at },
  };
}

export async function listScheduledJobs(sql: any, userId: string): Promise<ScheduledJobRow[]> {
  return (await sql`
    SELECT id, name, prompt, cadence, next_run_at, last_result, enabled
    FROM buzzy_scheduled_jobs WHERE user_id = ${userId}
    ORDER BY created_at DESC LIMIT ${SCHEDULE_LIST_MAX}
  `) as ScheduledJobRow[];
}

export type CancelScheduleResult =
  | { ok: true; removed: { id: string; name: string; cadence: string }; remaining: number }
  | {
      ok: false;
      code: "bad_job" | "not_found" | "ambiguous" | "inexact";
      error: string;
      candidates?: string[];
    };

/**
 * Remove one of the person's own jobs — by its EXACT id or its EXACT full name,
 * and by nothing else.
 *
 * CR-38c (DevBoard msn_op48n6ynhopv): this used to fall back to `name ILIKE
 * '%needle%'` and delete the single match, so "delete the Monday slide" or any
 * half-remembered name removed a real job with no confirmation. A deletion is
 * not undoable and it is triggered by a language model reading the person's
 * casual words, so a partial name now removes NOTHING:
 *   - one partial match  -> `inexact`, with that job as a candidate to confirm;
 *   - several            -> `ambiguous`, with all of them;
 *   - no match at all    -> `not_found`.
 * Only an exact id or an exact (case-insensitive) name deletes, and two rows
 * sharing that exact name are `ambiguous` too (CR-38b) — an exact duplicate is
 * the most ambiguous match there is.
 *
 * `by: "id"` narrows it further for the HTTP route: `DELETE
 * /api/buzzy/scheduled/:id` takes an id and nothing else, so a path segment
 * that happens to look like a name can never remove a row.
 *
 * The result also carries `remaining`, because a caller that only receives
 * `removed` has nothing to count from and will tell the person "no jobs left"
 * while others sit in the table (seen in the production CR-38 proof).
 */
export async function cancelScheduledJob(
  sql: any,
  userId: string,
  job: unknown,
  opts: { by?: "id" | "id-or-name" } = {},
): Promise<CancelScheduleResult> {
  const by = opts.by ?? "id-or-name";
  const needle = String(job ?? "").trim().slice(0, 200);
  if (!needle) return { ok: false, code: "bad_job", error: "Name the job to cancel: its id or its exact name." };

  // Exact id, and (unless the caller is the id-only route) an exact name.
  const exact = (by === "id"
    ? await sql`
        SELECT id, name, cadence FROM buzzy_scheduled_jobs
        WHERE user_id = ${userId} AND id = ${needle}
        LIMIT 2
      `
    : await sql`
        SELECT id, name, cadence FROM buzzy_scheduled_jobs
        WHERE user_id = ${userId} AND (id = ${needle} OR lower(name) = lower(${needle}))
        LIMIT 2
      `) as Array<{ id: string; name: string; cadence: string }>;

  if (exact.length > 1) {
    return {
      ok: false,
      code: "ambiguous",
      error:
        "Two scheduled jobs on this account share that name, so neither was removed. Ask which one they mean, and pass its id — or its full name after renaming one.",
      candidates: exact.map((r) => `${r.name} (${r.id})`),
    };
  }
  const row = exact.length === 1 ? exact[0] : null;

  // The id-only route never looks past an exact id, and never matches a name.
  if (!row && by === "id") {
    return { ok: false, code: "not_found", error: "No scheduled job on this account has that id." };
  }

  if (!row) {
    // A near miss is a question, not a deletion. The row that contains those
    // words is offered back so the model can confirm it with the person.
    const looseRows = await sql`
      SELECT id, name, cadence FROM buzzy_scheduled_jobs
      WHERE user_id = ${userId} AND name ILIKE ${"%" + needle + "%"}
      LIMIT 6
    `;
    const loose = looseRows as Array<{ id: string; name: string; cadence: string }>;
    if (loose.length > 1) {
      return {
        ok: false,
        code: "ambiguous",
        error: "More than one scheduled job matches those words, so nothing was removed. Ask which one, and pass its exact id.",
        candidates: loose.map((r) => `${r.name} (${r.id})`),
      };
    }
    if (loose.length === 1) {
      return {
        ok: false,
        code: "inexact",
        error:
          `Nothing was removed: "${needle}" is not the exact name of a scheduled job. One job contains those words — read it back and ask, then cancel by its id or its exact full name.`,
        candidates: loose.map((r) => `${r.name} (${r.id})`),
      };
    }
    return { ok: false, code: "not_found", error: "No scheduled job on this account has that id or name." };
  }
  const removed = await sql`
    DELETE FROM buzzy_scheduled_jobs WHERE id = ${row.id} AND user_id = ${userId}
    RETURNING id, name, cadence
  `;
  if (!removed.length) {
    return { ok: false, code: "not_found", error: "No scheduled job on this account has that id or name." };
  }
  const left = (await sql`
    SELECT count(*)::int AS n FROM buzzy_scheduled_jobs WHERE user_id = ${userId}
  `) as Array<{ n: number }>;
  return {
    ok: true,
    removed: { id: String(removed[0].id), name: String(removed[0].name), cadence: String(removed[0].cadence) },
    remaining: Number(left[0]?.n ?? 0),
  };
}

/** Persist the run's output as a DRAFT job (approval-gated like any draft). */
export async function saveScheduledDraft(
  sql: any,
  job: DueJob,
  draftText: string,
): Promise<string> {
  const draftId = `sched_${job.id.slice(-8)}_${Date.now().toString(36)}`;
  const saved = await sql`
    INSERT INTO buzzy_jobs (id, user_id, template, title, status, company_id, data, updated_at)
    VALUES (
      ${draftId}, ${job.user_id}, null,
      ${("Scheduled: " + job.name).slice(0, 80)},
      'Draft ready',
      ${job.company_id},
      ${JSON.stringify({
        draft: draftText,
        slots: {},
        approved: false,
        scheduled: true,
        source_schedule: job.id,
      })}::jsonb,
      now()
    )
    ON CONFLICT (id) DO UPDATE SET
      data = EXCLUDED.data, updated_at = now()
    WHERE buzzy_jobs.user_id = EXCLUDED.user_id RETURNING id
  `;
  if (!saved.length) throw new Error("Job not saved");
  return draftId;
}
