/**
 * CR-38 — "remind me every Monday to check invoices": a scheduled job from Talk.
 *
 * The store already existed (`scheduled.ts`, `buzzy_scheduled_jobs`, migration
 * 0027) and so did its HTTP routes, but nothing a model could call: a Talk turn
 * asked to set up a reminder either said it could not, or invented one. This
 * module is the tool over that same store — no second scheduler, no new table,
 * no calendar.
 *
 * What the tool may do, and only this:
 *   - `create`: name, prompt, cadence (daily | weekly | monthly — the route's
 *     whitelist, unchanged). The row is written by `createScheduledJob`, which is
 *     also what `POST /api/buzzy/scheduled` calls, so the two cannot drift.
 *   - `list`: the person's own jobs, newest first (the same 50 the route lists),
 *     so "what reminders do I have?" is answered from rows, not memory.
 *   - `cancel`: remove one job named exactly — its id or its full name. A partial
 *     name is refused WITH the candidates and nothing is deleted: a wrong
 *     deletion is not undoable, and "the close one" must resolve to a row the
 *     person actually chose.
 *
 * Rules that make it safe to offer a model:
 *   - every statement is scoped to `user_id = the signed-in person` (the id comes
 *     from the session, never from the model's arguments), so another account's
 *     job can be neither listed nor cancelled; a foreign id is `not_found`, the
 *     same answer as an id that does not exist;
 *   - it cannot send or publish anything, call an outside service, spend the
 *     owner's wallet balance, or touch a plan: this file has no fetch, no
 *     provider import and no money path, and `scripts/test-schedule-job.ts`
 *     checks all three mechanically;
 *   - a run still lands as a DRAFT in the approve queue — that is the existing
 *     runner's contract (`chat.nitro.ts` → `saveScheduledDraft`), unchanged here;
 *   - cadence is never invented: an unrecognised or missing cadence is refused
 *     with the three options, so the model asks the person instead of choosing;
 *   - the detector is tight on purpose (a tool list is what turns streaming off
 *     for the turn — see the SURFACE rule in `server.ts`), and a recall question
 *     ("remind me what we decided…") stays with search_my_work.
 */

import type { Sql } from "@/lib/db";
import {
  cancelScheduledJob,
  createScheduledJob,
  listScheduledJobs,
  type ScheduleCadence,
  type ScheduledJobRow,
} from "./scheduled";

/** What every run is: a draft waiting for approval, never an outbound action. */
export const SCHEDULE_DRAFT_NOTE =
  "Each run produces a draft in the approve queue — nothing is sent, published, posted or charged.";

export const SCHEDULE_JOB_TOOL = {
  type: "function",
  function: {
    name: "schedule_job",
    description:
      "Create, list or cancel one of the person's own scheduled jobs (a reminder or a job that repeats). " +
      "Use action `create` when they ask to be reminded or to have something done on a repeating basis — supply a short `name`, the `prompt` to run each time (their instruction, in their words) and the `cadence` (daily, weekly or monthly). " +
      "Use action `list` for \"what reminders do I have?\". Use action `cancel` with the job's id or name to remove one. " +
      "A scheduled run always produces a DRAFT for approval — never a sent message, email or post — so say that plainly and never claim anything was sent. " +
      "Never invent a cadence: daily, weekly and monthly are the only ones, and if their words do not say which, ask. " +
      "It reaches only this person's rows: another account's job can be neither listed nor cancelled.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["create", "list", "cancel"],
          description: "create a job, list the person's jobs, or cancel one.",
        },
        name: {
          type: "string",
          description:
            "For create: a short label the person will recognise in a list (\"Monday invoices\"). Keep any weekday they named in the name — the schedule itself only stores daily/weekly/monthly.",
        },
        prompt: {
          type: "string",
          description:
            "For create: the instruction to run each time, in the person's own words (\"check the invoices and draft a summary for review\"). Required — do not invent one.",
        },
        cadence: {
          type: "string",
          enum: ["daily", "weekly", "monthly"],
          description:
            "For create: how often. Required. 'every Monday' is weekly; keep 'Monday' in the name. If the person did not say, ask instead of picking one.",
        },
        job: {
          type: "string",
          description: "For cancel: the job's id (sch_…) or the name shown when it was created or listed.",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
} as const;

// ── The ask detector ──────────────────────────────────────────────────────

/** A weekday name, as the person types it. */
const WEEKDAY = "monday|tuesday|wednesday|thursday|friday|saturday|sunday";

/**
 * An explicit REPEAT PHRASE: "every Monday", "each week", "every morning", or
 * daily/weekly/monthly standing as an adverb at the end of a clause ("send it
 * weekly").
 *
 * A cadence ADJECTIVE in front of a document noun is NOT a repeat phrase. "Write
 * my weekly report for the board", "Draft the monthly invoice summary", "Create
 * a weekly meal plan" describe a document, not a job that repeats: the earlier
 * rule (any cadence word + any verb) opened `schedule_job` on them and closed
 * the document gate, so the person got a scheduled job instead of their report.
 * "Monday" as a deadline ("…the weekly status update for Monday standup") is not
 * a cadence either — only "every Monday" / "each Monday" is.
 */
const REPEAT_PHRASE = new RegExp(
  "\\b(?:every|each)\\s+(?:day|week|month|morning|weekday|" +
    WEEKDAY +
    ")\\b|\\b(?:daily|weekly|monthly)\\b(?=\\s*(?:[.!?,;]|$))",
  "i",
);
/** A verb that puts something on a schedule. */
const CREATE_VERB =
  /\b(?:remind|reminder|schedule|set\s+up|create|add|make|start|draft|write|prepare|produce|put\s+together|send\s+me|give\s+me)\b/i;
/** "remind me what/when/…" is a recall question, not a new reminder. */
const RECALL_FORM = /\bremind\s+me\s+(?:what|when|where|who|how|why|whether|if)\b/i;
const CANCEL_VERB = /\b(?:cancel|delete|remove|stop|turn\s+off|disable|pause|get\s+rid\s+of)\b/i;
/** The objects that are actually scheduled jobs — a bare "schedule" is not one. */
const SCHEDULE_NOUN =
  /\b(?:reminders?|scheduled\s+jobs?|recurring\s+jobs?|repeating\s+jobs?|recurring\s+tasks?|repeating\s+tasks?)\b/i;
const LIST_FORM = /\b(?:what|which|any|list|show|see|have)\b/i;
/** A reminder that is a document to write, not a schedule to keep. */
const REMINDER_ARTIFACT = /\breminders?\s+(?:letter|email|e-mail|notice|message|note|card|document|draft)\b/i;
/**
 * A named interval standing in for the job itself — but ONLY with "one":
 * "cancel the Monday one". A bare "the Monday slide" / "the daily standup card"
 * is a board card being removed, not a scheduled job, so an interval alone must
 * never make a delete a job cancel.
 */
const INTERVAL_ONE = new RegExp(
  "\\b(?:daily|weekly|monthly|" + WEEKDAY + ")\\s+one\\b",
  "i",
);
/**
 * "delete the daily backup job": an interval describing a job noun. Still
 * requires the word `job`, so "Remove the daily standup card from the board"
 * stays a board operation.
 */
const CADENCE_JOB = new RegExp(
  "\\b(?:daily|weekly|monthly|" +
    WEEKDAY +
    "|every\\s+(?:day|week|month|morning|weekday|" +
    WEEKDAY +
    "))\\b[^.!?\\n]{0,30}\\bjobs?\\b",
  "i",
);

/**
 * "put the invoices on a weekly schedule": a cadence AND the word schedule, with
 * a verb that puts something there. The bare noun is only refused for LIST asks
 * (a calendar question); here the person is plainly asking for a repeating job.
 */
const ON_SCHEDULE =
  /\b(?:put|add|set|move|change|switch)\b[^.!?\n]{0,40}\b(?:a|an|the|my)?\s*(?:daily|weekly|monthly|recurring)\s+schedule\b/i;

/**
 * Does this message ASK BEEZILLA TO SCHEDULE, LIST OR CANCEL something?
 *
 * Narrow on purpose: a non-empty tool list is what turns streaming off for the
 * turn (`server.ts`), so only a message that is really about a scheduled job may
 * open the surface.
 *   - create: "remind me to …", "remind me every Monday …", "set up a weekly
 *     reminder …", "draft the weekly update every Friday" (an explicit repeat
 *     phrase), "run this every morning";
 *   - list: "what reminders do I have?", "show me my scheduled jobs" — the object
 *     must be reminders or jobs; "what's on my schedule this week?" is a
 *     calendar question and stays a plain chat turn;
 *   - cancel: cancel/delete/remove/stop/turn off + a reminder/job/task noun, or
 *     "cancel the Monday one", or "stop reminding me".
 * NOT: "remind me what we decided about the lease" (a recall question — that is
 * search_my_work), "write my weekly report" / "draft the monthly invoice
 * summary" (a cadence adjective on a document, not a repeat phrase), "remove the
 * daily standup card from the board" (a board operation), "forget it" / "never
 * mind" (no job named), or an ordinary statement that happens to contain a
 * weekday.
 */
export function asksToManageSchedule(message: string): boolean {
  const m = String(message || "").trim();
  if (!m) return false;

  // Cancel and list are read first: "cancel the weekly report" must not be
  // taken for a request to create one.
  if (/\bstop\s+reminding\s+me\b/i.test(m)) return true;
  if (
    CANCEL_VERB.test(m) &&
    !REMINDER_ARTIFACT.test(m) &&
    (SCHEDULE_NOUN.test(m) || CADENCE_JOB.test(m) || INTERVAL_ONE.test(m))
  ) {
    return true;
  }
  if (SCHEDULE_NOUN.test(m) && LIST_FORM.test(m)) return true;

  // Create. "remind me …" is the clearest form there is; the recall question
  // ("remind me what we decided") stays with search_my_work.
  if (/\bremind\s+me\b/i.test(m) && !RECALL_FORM.test(m)) return true;
  if (/\b(?:set\s+up|create|add|make|start)\b[^.!?\n]{0,40}\b(?:scheduled\s+job|recurring\s+(?:job|task)|repeating\s+(?:job|task))\b/i.test(m)) {
    return true;
  }
  // "set up a reminder to check invoices" — but NOT "write a reminder letter",
  // which names a document to draft, not a schedule to keep.
  if (/\b(?:set\s+up|create|add|make|start)\b[^.!?\n]{0,30}\breminders?\b/i.test(m) && !REMINDER_ARTIFACT.test(m)) {
    return true;
  }
  // "draft the weekly update every Friday", "send me the numbers weekly": an
  // explicit REPEAT PHRASE and a verb that could start the job. A bare cadence
  // adjective is not enough — that is how "Write my weekly report" became a job.
  if (REPEAT_PHRASE.test(m) && CREATE_VERB.test(m) && !RECALL_FORM.test(m)) return true;
  // "put the invoices on a weekly schedule" — a cadence and the word schedule.
  if (ON_SCHEDULE.test(m) && !RECALL_FORM.test(m)) return true;
  if (/\b(?:run|do|repeat)\s+(?:this|it|that)\b[^.!?\n]{0,40}/i.test(m) && REPEAT_PHRASE.test(m)) return true;
  return false;
}

// ── The tool entry point ──────────────────────────────────────────────────

export type ScheduleAction = "create" | "list" | "cancel";

function normalizeAction(raw: unknown): ScheduleAction | null {
  const t = String(raw ?? "").trim().toLowerCase();
  if (!t) return null;
  if (/^(create|add|set|set_up|schedule|new)$/.test(t)) return "create";
  if (/^(list|show|show_all|read|what)$/.test(t)) return "list";
  if (/^(cancel|delete|remove|stop|disable|turn_off|off)$/.test(t)) return "cancel";
  return (["create", "list", "cancel"] as string[]).includes(t) ? (t as ScheduleAction) : null;
}

export interface ScheduleJobInput {
  action?: unknown;
  name?: unknown;
  prompt?: unknown;
  cadence?: unknown;
  job?: unknown;
}

export interface ScheduledJobView {
  id: string;
  name: string;
  cadence: string;
  enabled: boolean;
  nextRunAt: unknown;
  lastResult: string | null;
}

export type ScheduleJobResult =
  | {
      ok: true;
      action: "create";
      job: { id: string; name: string; cadence: ScheduleCadence; nextRunAt: unknown };
      note: string;
    }
  | { ok: true; action: "list"; jobs: ScheduledJobView[]; note?: string }
  | { ok: true; action: "cancel"; removed: { id: string; name: string; cadence: string }; remaining: number }
  | {
      ok: false;
      code:
        | "bad_action"
        | "bad_name"
        | "bad_prompt"
        | "bad_cadence"
        | "bad_job"
        | "limit_reached"
        | "not_found"
        | "ambiguous"
        | "read_failed";
      error: string;
      candidates?: string[];
    };

function view(row: ScheduledJobRow): ScheduledJobView {
  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    cadence: String(row.cadence ?? ""),
    enabled: row.enabled !== false,
    nextRunAt: row.next_run_at,
    lastResult: row.last_result ?? null,
  };
}

/**
 * The tool: validate, then run the SAME store functions the HTTP routes use.
 * `userId` comes from the session — the model supplies only words and choices.
 */
export async function manageSchedule(
  sql: Sql,
  userId: string,
  input: ScheduleJobInput,
): Promise<ScheduleJobResult> {
  const action = normalizeAction(input.action);
  if (!action) {
    return {
      ok: false,
      code: "bad_action",
      error: "action must be create, list or cancel.",
    };
  }

  try {
    if (action === "create") {
      const created = await createScheduledJob(sql, userId, {
        name: input.name,
        prompt: input.prompt,
        cadence: input.cadence,
      });
      if (!created.ok) return created;
      return { ok: true, action: "create", job: created.job, note: SCHEDULE_DRAFT_NOTE };
    }

    if (action === "list") {
      const rows = await listScheduledJobs(sql, userId);
      return {
        ok: true,
        action: "list",
        jobs: rows.map(view),
        ...(rows.length ? {} : { note: "This account has no scheduled jobs yet." }),
      };
    }

    const cancelled = await cancelScheduledJob(sql, userId, input.job);
    return cancelled.ok
      ? { ok: true, action: "cancel", removed: cancelled.removed, remaining: cancelled.remaining }
      : cancelled;
  } catch (err) {
    return {
      ok: false,
      code: "read_failed",
      error: `The scheduled jobs could not be read or written just now (${String((err as Error)?.message ?? err).slice(0, 120)}). Say that plainly.`,
    };
  }
}
