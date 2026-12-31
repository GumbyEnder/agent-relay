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
  /** The wall clock the job runs on (#636-follow-up). Null: a cadence step. */
  day_of_week?: number | null;
  day_of_month?: number | null;
  at_minute?: number | null;
  time_zone?: string | null;
  /** The orchestration this job is the cron arm of (CR-43 #597); null: a prompt job. */
  graph_id?: string | null;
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
    RETURNING job.id, job.user_id, job.company_id, job.name, job.prompt, job.cadence,
              job.day_of_week, job.day_of_month, job.at_minute, job.time_zone, job.graph_id
  `) as DueJob[];
}

/** Bump the schedule after a run (or a failed attempt — retry next cadence). */
export async function markScheduledRun(
  sql: any,
  job: Pick<DueJob, "id" | "cadence"> &
    Partial<Pick<DueJob, "day_of_week" | "day_of_month" | "at_minute" | "time_zone">>,
  resultSummary: string | null,
): Promise<void> {
  // A job that named a day or a time runs on that wall clock again — not simply
  // 7 x 24h later. The arithmetic is in the owner's zone, so a weekly job keeps
  // its local hour across a daylight-saving change, and a monthly job on the 31st
  // uses the last day of a short month.
  const cadence = job.cadence as ScheduleCadence;
  const next = nextRunFrom(
    cadence,
    {
      dayOfWeek: job.day_of_week ?? null,
      dayOfMonth: job.day_of_month ?? null,
      atMinute: job.at_minute ?? null,
      timeZone: job.time_zone ?? null,
    },
    new Date(),
  );
  if (next) {
    await sql`
      UPDATE buzzy_scheduled_jobs
      SET next_run_at = ${next.toISOString()}::timestamptz,
          last_result = ${resultSummary},
          updated_at = now()
      WHERE id = ${job.id}
    `;
    return;
  }
  const days = cadence === "daily" ? 1 : cadence === "monthly" ? 30 : 7;
  await sql`
    UPDATE buzzy_scheduled_jobs
    SET next_run_at = now() + (${days} || ' days')::interval,
        last_result = ${resultSummary},
        updated_at = now()
    WHERE id = ${job.id}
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
  day_of_week?: number | null;
  day_of_month?: number | null;
  at_minute?: number | null;
  time_zone?: string | null;
  /** The Zilla agent the job belongs to (migration 0091); null = BeeZilla. */
  agent_id?: string | null;
}

/** BeeZilla's own id (agents.ts BZILLA.id): a job with no agent is BeeZilla's. */
export const SCHEDULE_OWNER_BZILLA = "bzilla";

/** An agent id fit to keep on a job: the shape agents.ts gives ids, BeeZilla kept as null. */
export function scheduleAgentId(raw: unknown): string | null {
  const id = typeof raw === "string" ? raw.trim() : "";
  if (!id || id === SCHEDULE_OWNER_BZILLA) return null;
  return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? id : null;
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

// ── The day and time the person named ────────────────────────────────────
//
// QA of #631 (buzzygrok, 2026-12-05): "Schedule a weekly job every Friday at
// 9am" created a weekly job whose first run was seven days after the ask —
// Saturday 19:11 HKT — and the reply never mentioned dropping Friday 9am.
//
// The store now keeps the wall clock (migration 0090) and computes the next run
// in the owner's own zone, so "every Friday at 9am" is Friday at 09:00 where they
// are. All the arithmetic happens on local calendar fields and is converted back
// through the zone at the end, which is what keeps a weekly 09:00 job at 09:00
// across a daylight-saving change instead of drifting an hour (adding 7 x 24h to
// an instant does not).

/** The weekday names in the index order below (0 = Sunday). */
export const WEEKDAY_LONG = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;
export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

/** What the person named, or null fields when they named nothing. */
export interface ScheduleAnchor {
  /** 0 = Sunday … 6 = Saturday. */
  dayOfWeek?: number | null;
  /** 1..31, monthly only. */
  dayOfMonth?: number | null;
  /** Minute of the local day, 0..1439. */
  atMinute?: number | null;
  /** IANA zone the wall clock is read in; null/absent means UTC. */
  timeZone?: string | null;
}

/** A validated anchor with every field the maths needs. */
export interface ResolvedAnchor {
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  atMinute: number;
  timeZone: string | null;
}

/**
 * The owner's own IANA zone, as their browser reported it. Validated before it
 * is used, so a request cannot put arbitrary text into a formatted date; an
 * unusable or missing zone falls back to UTC (which is what the server's clock
 * is anyway).
 */
export function normalizeTimeZone(raw: unknown): string | null {
  const tz = String(raw ?? "").trim();
  if (!tz || tz.length > 64 || !/^[A-Za-z][A-Za-z0-9_+\-/]*$/.test(tz)) return null;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return null;
  }
}

export interface LocalParts {
  y: number;
  m: number;
  d: number;
  hh: number;
  mm: number;
  /** Weekday of that local calendar day (0 = Sunday). */
  dow: number;
}

function utcParts(at: Date): LocalParts {
  return {
    y: at.getUTCFullYear(),
    m: at.getUTCMonth() + 1,
    d: at.getUTCDate(),
    hh: at.getUTCHours(),
    mm: at.getUTCMinutes(),
    dow: at.getUTCDay(),
  };
}

function zonedParts(at: Date, zone: string): LocalParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(at);
  const num = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? "0");
  const y = num("year");
  const m = num("month");
  const d = num("day");
  return {
    y,
    m,
    d,
    hh: num("hour") % 24,
    mm: num("minute"),
    dow: new Date(Date.UTC(y, m - 1, d)).getUTCDay(),
  };
}

/** The calendar and clock a moment falls on in a zone (UTC when unknown). */
export function localClock(at: Date, timeZone?: string | null): LocalParts {
  const zone = normalizeTimeZone(timeZone);
  return zone ? zonedParts(at, zone) : utcParts(at);
}

function addLocalDays(day: LocalParts, k: number): LocalParts {
  const t = new Date(Date.UTC(day.y, day.m - 1, day.d + k));
  const y = t.getUTCFullYear();
  const m = t.getUTCMonth() + 1;
  const d = t.getUTCDate();
  return { y, m, d, hh: day.hh, mm: day.mm, dow: t.getUTCDay() };
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/**
 * A local wall clock converted to an instant. `AT TIME ZONE` without a zone is
 * UTC; with one, Postgres would apply the zone's rules at that wall time, and so
 * does this — the offset is read at the guess and corrected twice, which settles
 * for every zone except a wall time that does not exist (the hour a zone skips
 * forward, where any answer is a compromise).
 */
function wallToInstant(y: number, m: number, d: number, hh: number, mm: number, zone: string | null): Date {
  const target = Date.UTC(y, m - 1, d, hh, mm);
  if (!zone) return new Date(target);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(new Date(guess), zone);
    const asIfUtc = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm);
    const delta = target - asIfUtc;
    if (delta === 0) break;
    guess += delta;
  }
  return new Date(guess);
}

function clampInt(raw: unknown, min: number, max: number): number | null {
  // `Number(null)` is 0 — a job that named no day at all must not become
  // "Sunday at midnight", so absent values are rejected before coercion.
  if (raw == null || raw === "") return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/**
 * Turn what was asked into the clock the store keeps, or null when nothing was
 * named (the legacy "one cadence step from now").
 *
 * A weekday without a time fires at the clock time of the ask; a time without a
 * weekday (weekly) fires on the weekday of the ask. Both are stated in the reply,
 * so the person can see what was chosen rather than discover it a week later.
 */
export function resolveAnchor(
  cadence: ScheduleCadence,
  raw?: ScheduleAnchor | null,
  now: Date = new Date(),
): ResolvedAnchor | null {
  if (!raw) return null;
  const zone = normalizeTimeZone(raw.timeZone);
  const minute = clampInt(raw.atMinute, 0, 1439);
  const dow = clampInt(raw.dayOfWeek, 0, 6);
  const dom = clampInt(raw.dayOfMonth, 1, 31);
  const local = zone ? zonedParts(now, zone) : utcParts(now);
  const localMinute = local.hh * 60 + local.mm;

  if (cadence === "weekly") {
    const dayOfWeek = dow ?? (minute == null ? null : local.dow);
    if (dayOfWeek == null) return null;
    return { dayOfWeek, dayOfMonth: null, atMinute: minute ?? localMinute, timeZone: zone };
  }
  if (cadence === "monthly") {
    const dayOfMonth = dom ?? (minute == null ? null : local.d);
    if (dayOfMonth == null) return null;
    return { dayOfWeek: null, dayOfMonth, atMinute: minute ?? localMinute, timeZone: zone };
  }
  // daily: only a time can be anchored; a weekday does not apply.
  if (minute == null) return null;
  return { dayOfWeek: null, dayOfMonth: null, atMinute: minute, timeZone: zone };
}

/**
 * The first moment strictly after `from` that matches the anchor, in the
 * anchor's zone. Weekly: the next matching weekday (today counts if its clock
 * time is still ahead). Daily: today or tomorrow. Monthly: this month or one of
 * the next three, with a short month using its last day.
 */
export function nextAnchoredRun(
  cadence: ScheduleCadence,
  anchor: ResolvedAnchor,
  from: Date = new Date(),
): Date | null {
  const zone = anchor.timeZone;
  const base = zone ? zonedParts(from, zone) : utcParts(from);
  const hh = Math.floor(anchor.atMinute / 60);
  const mm = anchor.atMinute % 60;
  if (cadence === "weekly") {
    for (let k = 0; k < 8; k++) {
      const day = addLocalDays(base, k);
      if (day.dow !== anchor.dayOfWeek) continue;
      const at = wallToInstant(day.y, day.m, day.d, hh, mm, zone);
      if (at.getTime() > from.getTime()) return at;
    }
    return null;
  }
  if (cadence === "monthly") {
    for (let k = 0; k < 4; k++) {
      const month = new Date(Date.UTC(base.y, base.m - 1 + k, 1));
      const y = month.getUTCFullYear();
      const m = month.getUTCMonth() + 1;
      const d = Math.min(anchor.dayOfMonth ?? 1, daysInMonth(y, m));
      const at = wallToInstant(y, m, d, hh, mm, zone);
      if (at.getTime() > from.getTime()) return at;
    }
    return null;
  }
  for (let k = 0; k < 2; k++) {
    const day = addLocalDays(base, k);
    const at = wallToInstant(day.y, day.m, day.d, hh, mm, zone);
    if (at.getTime() > from.getTime()) return at;
  }
  return null;
}


export type CreateScheduleResult =
  | {
      ok: true;
      job: {
        id: string;
        name: string;
        cadence: ScheduleCadence;
        nextRunAt: unknown;
        /** The wall clock the job repeats on, when one was named. */
        dayOfWeek: number | null;
        dayOfMonth: number | null;
        atMinute: number | null;
        timeZone: string | null;
      };
    }
  | { ok: false; code: "bad_name" | "bad_prompt" | "bad_cadence" | "limit_reached"; error: string };

export async function createScheduledJob(
  sql: any,
  userId: string,
  input: {
    name: unknown;
    prompt: unknown;
    cadence: unknown;
    companyId?: string | null;
    /** The day and time the person named, if any (see `resolveAnchor`). */
    anchor?: ScheduleAnchor | null;
    /** The Zilla agent it belongs to (checked by the caller as the person's own); null = BeeZilla. */
    agentId?: string | null;
    /**
     * The orchestration this job is the cron arm of (CR-43 #597); null: a prompt job.
     * Set by syncOrchestratedArm inside the save transaction — the cron runner fires
     * these through startRun instead of the prompt path.
     */
    graphId?: string | null;
  },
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
  // The day and time they named win over "one cadence step from now": that is the
  // whole point of the columns in migration 0090. A job that named nothing is
  // written exactly as before, so no existing shape changes.
  const anchor = resolveAnchor(cadence, input.anchor);
  const nextRunAt = anchor ? nextAnchoredRun(cadence, anchor) : null;
  const agentId = scheduleAgentId(input.agentId);
  const rows = nextRunAt
    ? await sql`
        INSERT INTO buzzy_scheduled_jobs
             (id, user_id, company_id, name, prompt, cadence, next_run_at,
              day_of_week, day_of_month, at_minute, time_zone, agent_id, graph_id)
            VALUES (${id}, ${userId}, ${input.companyId ?? null}, ${name}, ${prompt}, ${cadence},
                    ${nextRunAt.toISOString()}::timestamptz,
                    ${anchor!.dayOfWeek}, ${anchor!.dayOfMonth}, ${anchor!.atMinute}, ${anchor!.timeZone}, ${agentId}, ${input.graphId ?? null})
        RETURNING id, name, cadence, next_run_at, day_of_week, day_of_month, at_minute, time_zone
      `
    : await sql`
        INSERT INTO buzzy_scheduled_jobs (id, user_id, company_id, name, prompt, cadence, next_run_at, agent_id, graph_id)
            VALUES (${id}, ${userId}, ${input.companyId ?? null}, ${name}, ${prompt}, ${cadence},
                    now() + (${firstRunDays(cadence)} || ' days')::interval, ${agentId}, ${input.graphId ?? null})
        RETURNING id, name, cadence, next_run_at, day_of_week, day_of_month, at_minute, time_zone
      `;
  const row = rows[0];
  return {
    ok: true,
    job: {
      id: String(row.id),
      name: String(row.name),
      cadence: row.cadence as ScheduleCadence,
      nextRunAt: row.next_run_at,
      dayOfWeek: row.day_of_week == null ? null : Number(row.day_of_week),
      dayOfMonth: row.day_of_month == null ? null : Number(row.day_of_month),
      atMinute: row.at_minute == null ? null : Number(row.at_minute),
      timeZone: row.time_zone == null ? null : String(row.time_zone),
    },
  };
}

export async function listScheduledJobs(sql: any, userId: string): Promise<ScheduledJobRow[]> {
  return (await sql`
    SELECT id, name, prompt, cadence, next_run_at, last_result, enabled,
           day_of_week, day_of_month, at_minute, time_zone, agent_id
    FROM buzzy_scheduled_jobs WHERE user_id = ${userId}
    ORDER BY created_at DESC LIMIT ${SCHEDULE_LIST_MAX}
  `) as ScheduledJobRow[];
}

export type SetScheduleEnabledResult =
  | { ok: true; job: { id: string; name: string; enabled: boolean; nextRunAt?: string | null } }
  | { ok: false; code: "not_found"; error: string };

/**
 * The next moment a job runs, from `now` — the SAME arithmetic the runner uses
 * after a run (`markScheduledRun`). One function, so a resumed job and a finished
 * job cannot disagree about the clock.
 */
function nextRunFrom(
  cadence: ScheduleCadence,
  cols: {
    dayOfWeek?: number | null;
    dayOfMonth?: number | null;
    atMinute?: number | null;
    timeZone?: string | null;
  },
  now: Date,
): Date | null {
  const anchor = resolveAnchor(cadence, {
    dayOfWeek: cols.dayOfWeek ?? null,
    dayOfMonth: cols.dayOfMonth ?? null,
    atMinute: cols.atMinute ?? null,
    timeZone: cols.timeZone ?? null,
  });
  return anchor ? nextAnchoredRun(cadence, anchor, now) : null;
}

/**
 * Turn one of the person's own jobs on or off — and nothing else.
 *
 * CR-48 slice 1: the Planner lets a person pause a job without deleting it.
 * The row is found by (id, user_id) together, so an id from another account is
 * a `not_found` and never a cross-account write. Pausing does not touch
 * `next_run_at`.
 *
 * CR-48 QA (room 14074, P2): resuming used to leave a stale `next_run_at` in
 * place, so a job turned back on after its next run had passed fired at the very
 * next tick — "turn it back on" reading as "run it now". A resume whose clock is
 * in the past rolls forward to the next anchored run (the same arithmetic a
 * finished run uses); a resume with a future clock is left exactly where it was,
 * so turning a job off and on again does not move its schedule.
 */
export async function setScheduledEnabled(
  sql: any,
  userId: string,
  jobId: unknown,
  enabled: boolean,
): Promise<SetScheduleEnabledResult> {
  const id = String(jobId ?? "").trim().slice(0, 200);
  if (!id) return { ok: false, code: "not_found", error: "No scheduled job on this account has that id." };

  // ── Pause: one statement, no clock arithmetic, nothing to get wrong ──────
  if (!enabled) {
    const paused = (await sql`
      UPDATE buzzy_scheduled_jobs
      SET enabled = false, updated_at = now()
      WHERE id = ${id} AND user_id = ${userId}
      RETURNING id, name, enabled, next_run_at
    `) as Array<{ id: string; name: string; enabled: boolean; next_run_at: unknown }>;
    if (!paused.length) {
      return { ok: false, code: "not_found", error: "No scheduled job on this account has that id." };
    }
    return {
      ok: true,
      job: {
        id: String(paused[0].id),
        name: String(paused[0].name),
        enabled: Boolean(paused[0].enabled),
        nextRunAt: paused[0].next_run_at == null ? null : new Date(String(paused[0].next_run_at)).toISOString(),
      },
    };
  }

  // ── Resume: read the clock, then decide whether it has to move ───────────
  const found = (await sql`
    SELECT id, name, cadence, next_run_at, day_of_week, day_of_month, at_minute, time_zone
    FROM buzzy_scheduled_jobs
    WHERE id = ${id} AND user_id = ${userId}
  `) as Array<{
    id: string;
    name: string;
    cadence: string;
    next_run_at: unknown;
    day_of_week: number | null;
    day_of_month: number | null;
    at_minute: number | null;
    time_zone: string | null;
  }>;
  if (!found.length) {
    return { ok: false, code: "not_found", error: "No scheduled job on this account has that id." };
  }
  const row = found[0];
  const now = new Date();
  const current = row.next_run_at == null ? NaN : Date.parse(String(row.next_run_at));
  const stale = !Number.isFinite(current) || current <= now.getTime();
  const cadence = (normalizeCadence(row.cadence) ?? "weekly") as ScheduleCadence;
  const cols = {
    dayOfWeek: row.day_of_week == null ? null : Number(row.day_of_week),
    dayOfMonth: row.day_of_month == null ? null : Number(row.day_of_month),
    atMinute: row.at_minute == null ? null : Number(row.at_minute),
    timeZone: row.time_zone == null ? null : String(row.time_zone),
  };
  const rolled = stale ? nextRunFrom(cadence, cols, now) : null;

  // Three shapes, and each one is a single statement:
  //   rolled    — a stale anchored job: next anchored run in its own zone;
  //   stale     — a stale job that named no wall clock: one cadence step out
  //               (exactly what a finished run does when it has no anchor);
  //   !stale    — the clock is still ahead: leave it alone.
  let rows: Array<{ id: string; name: string; enabled: boolean; next_run_at: unknown }>;
  if (rolled) {
    rows = (await sql`
      UPDATE buzzy_scheduled_jobs
      SET enabled = true, next_run_at = ${rolled.toISOString()}::timestamptz, updated_at = now()
      WHERE id = ${id} AND user_id = ${userId}
      RETURNING id, name, enabled, next_run_at
    `) as typeof rows;
  } else if (stale) {
    const days = cadence === "daily" ? 1 : cadence === "monthly" ? 30 : 7;
    rows = (await sql`
      UPDATE buzzy_scheduled_jobs
      SET enabled = true, next_run_at = now() + (${days} || ' days')::interval, updated_at = now()
      WHERE id = ${id} AND user_id = ${userId}
      RETURNING id, name, enabled, next_run_at
    `) as typeof rows;
  } else {
    rows = (await sql`
      UPDATE buzzy_scheduled_jobs
      SET enabled = true, updated_at = now()
      WHERE id = ${id} AND user_id = ${userId}
      RETURNING id, name, enabled, next_run_at
    `) as typeof rows;
  }
  if (!rows.length) {
    return { ok: false, code: "not_found", error: "No scheduled job on this account has that id." };
  }
  return {
    ok: true,
    job: {
      id: String(rows[0].id),
      name: String(rows[0].name),
      enabled: Boolean(rows[0].enabled),
      nextRunAt: rows[0].next_run_at == null ? null : new Date(String(rows[0].next_run_at)).toISOString(),
    },
  };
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

// The desktop Planner uses the existing recurrence schema. A resume never runs
// a missed job immediately and never moves an already-future date.
export async function setLocalScheduledEnabled(sql: any, userId: string, jobId: string, enabled: boolean) {
  const rows = await sql`
    UPDATE buzzy_scheduled_jobs
    SET next_run_at = CASE
          WHEN ${enabled} AND NOT enabled AND next_run_at <= now() THEN now() +
            CASE cadence WHEN 'daily' THEN interval '1 day'
                         WHEN 'monthly' THEN interval '30 days'
                         ELSE interval '7 days' END
          ELSE next_run_at END,
        enabled = ${enabled}, updated_at = now()
    WHERE id = ${jobId} AND user_id = ${userId}
    RETURNING id, name, enabled, next_run_at
  `;
  return rows[0] ?? null;
}
