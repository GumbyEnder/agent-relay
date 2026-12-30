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
 *   - `cancel`: remove one job by its exact id or its exact full name. A partial
 *     name removes nothing: it is refused WITH the candidates so the model asks,
 *     because a wrong deletion is not undoable (CR-38c).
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
 *   - the day, the clock time and the zone are read out of the person's own
 *     sentence (`parseScheduleAnchor`), because a model that omits `day`/`time`
 *     must not be able to turn "every Friday at 9am" into "seven days from now".
 *     EVERY weekday they name is kept: "every Monday and Friday at 9am" creates
 *     two weekly rows, one per day, named with its day — the store keeps one
 *     weekday per row, and keeping only the first while saying nothing was the
 *     review's gap (buzzygrok, 2026-12-05). A zone they name ("9am PST") outranks
 *     the browser's, and the reply prints the zone it kept;
 *   - the detector is tight on purpose (a tool list is what turns streaming off
 *     for the turn — see the SURFACE rule in `server.ts`), and a recall question
 *     ("remind me what we decided…") stays with search_my_work.
 */

import type { Sql } from "@/lib/db";
import {
  SCHEDULE_NAME_MAX,
  SCHEDULE_PER_USER_MAX,
  WEEKDAY_LONG,
  WEEKDAY_SHORT,
  cancelScheduledJob,
  createScheduledJob,
  listScheduledJobs,
  localClock,
  normalizeCadence,
  normalizeTimeZone,
  type ScheduleCadence,
  type ScheduledJobRow,
} from "./scheduled";

/**
 * Kept exported from here because that is where callers have always imported it
 * (server.ts, the chat route, the tests). The implementation lives beside the
 * anchor maths that also needs it.
 */
export { normalizeTimeZone };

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
      "Use action `list` for \"what reminders do I have?\". Use action `cancel` with the job's exact id or exact full name as shown by a previous list — never a guessed or partial name. " +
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
        day: {
          type: "string",
          description:
            "For create, only when the person named it: the weekday of a weekly job (\"friday\") or the date of a monthly one (\"3\" or \"3rd\"). Omit when they named no day — do not choose one.",
        },
        time: {
          type: "string",
          description:
            "For create, only when the person named it: the clock time a run should start, in their own zone, 24-hour HH:MM (\"09:00\", \"19:30\"). Omit when they named no time.",
        },
        job: {
          type: "string",
          description:
            "For cancel: the job's exact id (sch_…) or exact full name, copied from a list — never a partial name or a guess. A partial name is refused with the candidates; ask which one, then pass its id.",
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
  },
} as const;

// ── The ask detector ──────────────────────────────────────────────────────

/**
 * A repeating interval in the person's words, stated as a frequency: "every
 * Monday", "each week". Unambiguous — the word itself is the cadence.
 */
const CADENCE_STRONG =
  /\b(?:every|each)\s+(?:day|week|month|morning|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;
/**
 * "daily" / "weekly" / "monthly" used as an ADVERB ("draft the update weekly"),
 * never as an adjective in front of a noun. "Write my weekly report" and "Draft
 * the monthly invoice summary" are documents about a period, not a schedule to
 * keep; the old detector fired on both and forced schedule_job over the
 * document the person actually asked for (CR-38c). A cadence only counts when
 * it closes its clause — end, punctuation, "please", "from now on", or "every".
 */
const CADENCE_ADVERB =
  /\b(?:daily|weekly|monthly)\b(?=\s*(?:[,.!?;:]|$|\bplease\b|\bfrom\s+now\s+on\b|\bgoing\s+forward\b|\bevery\b))/i;
/** "every Monday I write the report" narrates a habit; it does not ask for a job. */
const CADENCE_NARRATION =
  /\b(?:every|each)\s+(?:day|week|month|morning|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+(?:i|we|he|she|they|you)\b/i;
/**
 * …but the same cadence opens a REQUEST when the subject asks rather than
 * narrates: "Every Monday I want you to draft the status update", "Each morning
 * I need a summary of my inbox". The habit rule ate both — the word after "I"
 * is what tells them apart, so `want`/`need` followed by anything but `to`
 * (their own action: "every Monday I need to file the report" is a habit) and
 * "I'd/would like" defeat it (CR-38d). The contraction carries no space after
 * the subject, which is why "Every Monday I'd like you to …" used to fall
 * through to the narration rule (CR-38e).
 */
const CADENCE_HABIT_REQUEST =
  /\b(?:every|each)\s+(?:day|week|month|morning|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\s+(?:i|we)(?:\s+(?:(?:want|need)\s+(?!to\b)|would\s+like\b|would\s+appreciate\b)|['’]d\s+like\b)/i;
/** A verb that puts something on a schedule. */
const CREATE_VERB =
  /\b(?:remind|reminder|schedule|set\s+up|create|add|make|start|draft|write|prepare|produce|put\s+together|send\s+me|give\s+me)\b/i;
/**
 * A first-person ask for a deliverable, with or without a create verb: "I need a
 * summary of my inbox", "I want you to draft the status update". `to` is
 * excluded — "I need to file the report" states the person's own task.
 */
const FIRST_PERSON_ASK = /\b(?:i|we)\s+(?:want|need)\s+(?!to\b)/i;
/**
 * "Send me a weekly summary of invoices", "Give me a daily digest of new
 * tickets": a delivery verb plus a cadence ADJECTIVE is a standing order, not a
 * document about a period — the CADENCE_ADVERB rule alone missed these because
 * "weekly" modifies a noun. The determiner matters: "give me the weekly report"
 * asks for a report that exists, so only "a/an" or no determiner counts (CR-38d).
 */
const DELIVER_ME_CADENCE =
  /\b(?:send|give|shoot|email|mail|forward)\s+me\s+(?:an?\s+)?(?:daily|weekly|monthly)\b/i;
/** "remind me what/when/…" is a recall question, not a new reminder. */
const RECALL_FORM = /\bremind\s+me\s+(?:what|when|where|who|how|why|whether|if)\b/i;
const CANCEL_VERB = /\b(?:cancel|delete|remove|stop|turn\s+off|disable|pause|get\s+rid\s+of)\b/i;
/**
 * The things this tool owns. A bare "schedule" is NOT one of them: "what's on
 * my schedule this week?" is a question about the person's week — opening the
 * scheduled-jobs tool for it answered a calendar question with a job list
 * (CR-38c). Only a named job noun opens the surface.
 */
const JOB_NOUN =
  /\b(?:reminders?|scheduled\s+jobs?|recurring\s+(?:jobs?|tasks?)|repeating\s+(?:jobs?|tasks?))\b/i;
const LIST_FORM = /\b(?:what|which|any|list|show|see|have)\b/i;
/** A reminder that is a document to write, not a schedule to keep. */
const REMINDER_ARTIFACT = /\breminders?\s+(?:letter|email|e-mail|notice|message|note|card|document|draft)\b/i;
/**
 * A named interval standing in for the job itself: "cancel the Monday one",
 * "delete the daily backup job". It must name a job-ish thing — "delete the
 * Monday slide" is a document, and the old detector opened the schedule tool
 * for it and deleted a job instead (CR-38c).
 */
const INTERVAL_JOB =
  /\b(?:daily|weekly|monthly|every\s+(?:day|week|month)|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b[^.!?\n]{0,24}\b(?:one|jobs?|tasks?|reminders?)\b/i;

/**
 * A cadence that OPENS the sentence: "Every Monday at 9am, …".
 */
const LEADING_CADENCE =
  /^(?:every|each)\s+(?:day|week|month|morning|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i;

/**
 * What a narration or a question puts straight after the comma: the subject of
 * somebody else's action, or an auxiliary. An instruction does not start with one.
 */
const CLAUSE_NOT_IMPERATIVE =
  /^(?:please\s+)?(?:i|we|he|she|they|you|it|the|a|an|my|our|his|her|their|this|that|these|those|there|do|does|did|can|could|will|would|should|shall|is|are|was|were|has|have|had|what|when|where|who|why|how|whether|if|people|everyone|someone|nobody)\b/i;

/**
 * "Every Monday at 9am, summarize Friday's sales" — a cadence-led instruction
 * with no create verb in it.
 *
 * This is the #638 QA sentence that produced a FALSE SUCCESS CLAIM: the detector
 * needed a verb from CREATE_VERB, "summarize" is not one, so the turn opened no
 * tool list, `schedule_job` never ran, and the model answered "I have configured
 * a recurring task in your dashboard" with zero rows in the store (#641). A
 * cadence at the head of a sentence is the ask; the comma is what separates it
 * from what should happen.
 *
 * Kept narrow so it does not fire on narration or a question: what follows the
 * comma must not open with a subject or an auxiliary ("Every Monday, I review the
 * numbers", "Every Monday, the report goes out", "Every Monday, do you send it?")
 * and must be more than a one-word label.
 */
export function isCadenceLedInstruction(message: string): boolean {
  return String(message ?? "")
    .split(/(?<=[.!?])\s+|\n+/)
    .some((sentence) => {
      const s = sentence.trim();
      if (!LEADING_CADENCE.test(s)) return false;
      const comma = s.indexOf(",");
      if (comma < 0) return false;
      const clause = s.slice(comma + 1).trim();
      if (!clause || clause.split(/\s+/).length < 2) return false;
      return !CLAUSE_NOT_IMPERATIVE.test(clause);
    });
}

/**
 * Does the message itself name the cadence, so a refusal must not ask for it?
 * Only consulted on a turn the detector already called a schedule ask, so a bare
 * "daily|weekly|monthly" is their own word for the repeat — "send me a daily
 * digest" names it just as plainly as "every day" does.
 */
export function namesCadence(message: string): boolean {
  const m = String(message ?? "");
  return (
    CADENCE_STRONG.test(m) ||
    CADENCE_ADVERB.test(m) ||
    /\b(?:daily|weekly|monthly)\b/i.test(m) ||
    isCadenceLedInstruction(m)
  );
}

/**
 * Does this message ASK BEEZILLA TO SCHEDULE, LIST OR CANCEL something?
 *
 * Narrow on purpose: a non-empty tool list is what turns streaming off for the
 * turn (`server.ts`), so only a message that is really about a scheduled job may
 * open the surface.
 *   - create: "remind me to …", "remind me every Monday …", "set up a weekly …",
 *     "draft the weekly update every Friday", "run this every morning";
 *   - list: "what reminders do I have?", "show me my scheduled jobs";
 *   - cancel: cancel/delete/remove/stop/turn off + a reminder/schedule noun, or
 *     "cancel the Monday one", or "stop reminding me".
 * NOT: "remind me what we decided about the lease" (a recall question — that is
 * search_my_work), "forget it" / "never mind" (no job named), an ordinary
 * statement that happens to contain a weekday, or any of the CR-38c regressions:
 * "Write my weekly report", "Draft the monthly invoice summary", "What's on my
 * schedule this week?", "Delete the Monday slide".
 */
export function asksToManageSchedule(message: string): boolean {
  const m = String(message || "").trim();
  if (!m) return false;
  const interval = CADENCE_STRONG.test(m) || CADENCE_ADVERB.test(m);

  // Cancel and list are read first: "cancel the weekly report" must not be
  // taken for a request to create one.
  if (/\bstop\s+reminding\s+me\b/i.test(m)) return true;
  if (CANCEL_VERB.test(m) && !REMINDER_ARTIFACT.test(m) && (JOB_NOUN.test(m) || INTERVAL_JOB.test(m))) return true;
  if (JOB_NOUN.test(m) && LIST_FORM.test(m) && !interval) return true;

  // Create.
  if (/\bremind\s+me\s+to\b/i.test(m)) return true;
  // "remind me weekly to check the invoices", "remind me every Monday about X":
  // the cadence sits between "remind me" and what it is about.
  if (/\bremind\s+me\s+(?:daily|weekly|monthly|every\s+(?:day|week|month|morning|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b[^.!?\n]{0,24}\b(?:to|about|that)\b/i.test(m)) {
    return true;
  }
  if (/\bremind\s+me\b/i.test(m) && interval && !RECALL_FORM.test(m)) return true;
  if (/\b(?:set\s+up|create|add|make|start|schedule)\b[^.!?\n]{0,40}\b(?:scheduled\s+job|recurring\s+(?:job|task)|repeating\s+(?:job|task))\b/i.test(m)) {
    return true;
  }
  // C-04 (room 15576, door b): a one-off "make/write/draft a payment reminder"
  // with NO cadence anywhere in the message is a document ask, not a schedule
  // create. On main this turn got the repeating guidance, the model called
  // schedule_job, and a REAL weekly recurring job was created off a one-off
  // ask ("Can you make a payment reminder for invoice 1042?" → weekly row). The
  // document verbs + "reminder" with no cadence stand down; a cadence anywhere
  // ("make a reminder every Monday"), a reminder-to-do ("remind me to…"), a
  // "set up a reminder" (a scheduling verb) and the recurring-job nouns keep
  // their schedule doors below.
  if (
    /\b(?:write|draft|compose|prepare|produce|make)\b[^.!?\n]{0,30}\breminders?\b/i.test(m) &&
    !interval &&
    !REMINDER_ARTIFACT.test(m)
  ) {
    return false;
  }
  // "set up a reminder to check invoices" — but NOT "write a reminder letter",
  // which names a document to draft, not a schedule to keep.
  if (/\b(?:set\s+up|create|add|make|start|schedule)\b[^.!?\n]{0,30}\breminders?\b/i.test(m) && !REMINDER_ARTIFACT.test(m)) {
    return true;
  }
  // "schedule a weekly job to …": the noun is what makes it a job, not a meeting.
  if (/\bschedule\b[^.!?\n]{0,30}\b(?:jobs?|tasks?|reminders?)\b/i.test(m)) return true;
  // "draft the weekly update every Friday", "run this every morning": a real
  // frequency AND a verb, with recall and narration excluded — but a cadence
  // whose subject asks ("Every Monday I want you to…", "Each morning I need a…")
  // is not narration, and a first-person ask needs no create verb of its own.
  const narrationOnly = CADENCE_NARRATION.test(m) && !CADENCE_HABIT_REQUEST.test(m);
  if (interval && (CREATE_VERB.test(m) || FIRST_PERSON_ASK.test(m)) && !RECALL_FORM.test(m) && !narrationOnly) return true;
  // "Every Monday at 9am, summarize Friday's sales": a cadence that leads the
  // sentence and is followed by an instruction IS the ask, even with no create
  // verb in it. This sentence used to fall through every rule above, so the turn
  // opened no tool list and the model promised a job with no row behind it (#641).
  if (isCadenceLedInstruction(m)) return true;
  // "Send me a weekly summary of invoices": a delivery verb plus a cadence
  // adjective is a standing order even though the cadence is not an adverb.
  if (DELIVER_ME_CADENCE.test(m)) return true;
  if (/\b(?:run|do|repeat)\s+(?:this|it|that)\b[^.!?\n]{0,40}/i.test(m) && interval) return true;
  return false;
}

// ── The reply guard (CR-38d) ──────────────────────────────────────────────
//
// A scheduled job exists only if `schedule_job` returned a created row. QA of
// #626 found both halves of the opposite:
//   - "Every Monday I want you to draft the status update" never opened the tool
//     (the narration rule ate the ask), yet the reply said "I have scheduled a
//     recurring task … every Monday morning." No row existed.
//   - When a job WAS created ("Remind me every Monday…"), the reply was only the
//     draft trailer: the generic delivery guard read "I've created …" as a false
//     Library claim and stripped the opening sentence.
// So the reply is settled against the store, not the model's prose. A claim with
// no row is removed and replaced with the truth; a row names itself in the reply
// (name, cadence and first run), so "what and when" is always answered.

/** Nouns that make a sentence about a job rather than an ordinary artefact. */
const SCHEDULE_CLAIM = new RegExp(
  [
    // "I have scheduled / created / set up … a recurring job, a reminder, a weekly …"
    // "set" alone is here for the 13321 wording "I have set a recurring task …".
    // "configured" is here because the #638 QA reply said "I have configured a
    // recurring task in your dashboard" with no row in the store (#641): a verb the
    // matcher did not know is a success claim that survives the guard untouched.
    "\\b(?:i|we)(?:'ve|’ve|\\s+have)?\\s+(?:now\\s+)?(?:scheduled|created|added|made|started|configured|set\\s*up|set\\b)[^.!?\\n]{0,100}\\b(?:reminders?|scheduled|recurring|repeating|weekly|daily|monthly|every\\s+(?:day|week|month|morning|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\\b",
    // "Your weekly reminder has been set up", "the Monday job is scheduled"
    // "Your weekly reminder has been set up", "the Monday job is scheduled",
    // "This automation is now active" — the last one is the pre-fix reply measured
    // against main 3d1bb300: its subject was an "automation", so the shape never
    // matched and the sentence survived beside the honest refusal (#641).
    "\\b(?:jobs?|tasks?|reminders?|schedule|automations?)\\b[^.!?\\n]{0,60}\\b(?:is|'s|’s|has\\s+been|was)\\s+(?:now\\s+)?(?:scheduled|configured|set\\s+up|created|added|started|active)\\b",
    // "It is now scheduled", "that has been set up", "it's configured"
    "\\b(?:it|that|this)\\s+(?:is|'s|’s|has\\s+been)\\s+(?:now\\s+)?(?:scheduled|configured|set\\s+up)\\b",
  ].join("|"),
  "i",
);

/** A denial or a failure is already the truth; never rewrite it as one. */
const SCHEDULE_DENIAL =
  /\b(?:can'?t|cannot|couldn'?t|didn'?t|doesn'?t|don'?t|haven'?t|hasn'?t|nothing|never|no\s+(?:job|task|reminder)|not|unable|wasn'?t|isn'?t)\b/i;

/**
 * The words that can only mean a standing job. A bare cadence adjective
 * ("your weekly report", "a daily summary") or the noun "reminder" names an
 * ordinary deliverable, so it is NOT evidence on its own — that reading turned
 * "I've created your weekly report." into "I couldn't schedule that".
 */
const SCHEDULE_JOB_EVIDENCE =
  /\b(?:scheduled|recurring|repeating|every\s+(?:day|week|month|morning|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i;

/**
 * The words that can only name THIS tool's object. A turn that did not ask to
 * schedule is allowed to lose a sentence only when it names one of these: a
 * cadence adjective or "reminder" is ordinary prose too ("recurring revenue",
 * "the scheduled maintenance notice", "the every Monday meeting"), and requiring
 * the noun is the fix for the guard rewriting a normal deliverable (CR-38f).
 */
const SCHEDULE_JOB_NOUN = /\b(?:jobs?|tasks?|reminders?|automations?)\b/i;

/**
 * "scheduled for review" says a document is queued for someone — not that a job
 * now repeats. Excluded from every claim shape, on every turn, because the tell
 * is in the phrase and nowhere else.
 */
const SCHEDULE_QUEUED_ARTIFACT =
  /\b(?:scheduled|set\s+up|queued|pending)\s+for\s+(?:review|approval|publication|release|delivery|editing|signature)\b/i;

/** One sentence that claims a job now exists: claim shape, not queued, not a denial. */
function claimSentence(sentence: string): boolean {
  return SCHEDULE_CLAIM.test(sentence) && !SCHEDULE_QUEUED_ARTIFACT.test(sentence) && !SCHEDULE_DENIAL.test(sentence);
}

/** True when some sentence of the reply says a job now exists. */
export function claimsScheduledJob(text: string): boolean {
  return String(text ?? "")
    .split(/(?<=[.!?])\s+/)
    .some(claimSentence);
}

/**
 * The narrower form used when the person did NOT ask to schedule anything
 * (a normal chat turn). Same claim shape, but it must also carry a word that
 * can only be a job: scheduled / recurring / repeating / "every <unit>".
 */
export function claimsScheduledJobStrict(text: string): boolean {
  return String(text ?? "")
    .split(/(?<=[.!?])\s+/)
    .some((sentence) => claimSentence(sentence) && SCHEDULE_JOB_EVIDENCE.test(sentence));
}

/**
 * The form used on a turn nobody asked to schedule anything on. Same claim
 * shape, but the sentence must also NAME the job (job / task / reminder):
 * "I've added the recurring revenue figures" and "It is now scheduled for
 * review" are a spreadsheet and a queue position, and the guard must leave both
 * alone (CR-38f, QA of f8870b96).
 */
export function claimsScheduledJobUnprompted(text: string): boolean {
  return String(text ?? "")
    .split(/(?<=[.!?])\s+/)
    .some(
      (sentence) =>
        claimSentence(sentence) && SCHEDULE_JOB_NOUN.test(sentence) && SCHEDULE_JOB_EVIDENCE.test(sentence),
    );
}

function scheduleCadenceWords(cadence: string): string {
  return cadence === "daily" ? "every day" : cadence === "monthly" ? "every month" : "every week";
}

/** "09:00" from a minute of the day. */
function clockText(atMinute: number): string {
  const hh = String(Math.floor(atMinute / 60)).padStart(2, "0");
  const mm = String(atMinute % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

/**
 * "first run <date> <time> (<weekday>, <zone>)", dated in the person's calendar.
 * The row is a timestamptz, so a 7am Monday job in HKT is Sunday 23:00 UTC —
 * printing the UTC day named the wrong day (CR-38f). The time is printed too
 * because a job that repeats at 09:00 has to say 09:00: the #631 follow-up found
 * a weekly job that silently ignored "at 9am", and a date alone hid it.
 */
function scheduleFirstRun(nextRunAt: unknown, timeZone?: string | null): string {
  if (!nextRunAt) return "";
  const at = nextRunAt instanceof Date ? nextRunAt : new Date(String(nextRunAt));
  if (Number.isNaN(at.getTime())) return "";
  const p = localClock(at, timeZone);
  const zone = normalizeTimeZone(timeZone);
  const date = `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
  const where = `${WEEKDAY_SHORT[p.dow]}${zone ? ", " + zone : ""}`;
  return `, first run ${date} ${clockText(p.hh * 60 + p.mm)} (${where})`;
}

/**
 * The clock the row repeats on, in words: " on Friday at 09:00 (Asia/Hong_Kong)".
 * A job with no anchor says nothing here and keeps the old cadence wording.
 */
function scheduleAnchorWords(row: ScheduleCreatedJob): string {
  let out = "";
  if (row.cadence === "weekly" && row.dayOfWeek != null && row.dayOfWeek >= 0 && row.dayOfWeek <= 6) {
    out += ` on ${WEEKDAY_LONG[row.dayOfWeek]}`;
  }
  if (row.cadence === "monthly" && row.dayOfMonth != null) out += ` on day ${row.dayOfMonth}`;
  if (row.atMinute != null) {
    out += ` at ${clockText(row.atMinute)}`;
    const zone = normalizeTimeZone(row.timeZone);
    if (zone) out += ` (${zone})`;
  }
  return out;
}

/** One row the tool created this turn. */
export interface ScheduleCreatedJob {
  name: string;
  cadence: string;
  nextRunAt?: unknown;
  /** The wall clock the store kept, when the person named one (#636 follow-up). */
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
  atMinute?: number | null;
  timeZone?: string | null;
}

// ── Sentence handling that survives real prose ────────────────────────────
// Live QA of f8870b96: "I've scheduled your weekly status update for SKYX
// Platforms Corp. every Monday morning. The draft will …" split at "Corp.",
// so only the head of the claim was removed. The tail ("every Monday morning.
// The draft will be ready for your review") survived and still promised the
// job, and the honest line was glued on without a full stop. Split on a
// sentence end that is not a known abbreviation.

/** A token that ends in a period but does not end the sentence. */
const ABBREVIATION_END =
  /(?:\b(?:corp|inc|ltd|llc|co|dr|mr|mrs|ms|prof|sr|jr|st|vs|etc|approx|dept|est|fig|no|vol|a\.m|p\.m|u\.s|e\.g|i\.e))\.$/i;

/** Split into sentences, re-joining any break that fell on an abbreviation. */
function scheduleSentences(text: string): string[] {
  const out: string[] = [];
  for (const chunk of String(text).split(/(?<=[.!?])\s+/)) {
    const prev = out[out.length - 1];
    if (prev && ABBREVIATION_END.test(prev.trim())) out[out.length - 1] = `${prev} ${chunk}`;
    else out.push(chunk);
  }
  return out;
}

/**
 * A sentence that keeps promising the run itself ("The draft will focus on …
 * and will be ready for your review"). On a no-row turn that promise is the
 * same false claim in another shape, so it goes with the claim.
 */
const SCHEDULE_PROMISE =
  /\b(?:drafts?|reports?|summar(?:y|ies)|jobs?|tasks?|reminders?)\b[^.!?\n]*\b(?:will|shall|'ll)\b|\b(?:will|shall)\b[^.!?\n]*\b(?:drafts?|repeat|scheduled?|land|be\s+ready)\b/i;

/**
 * The draft trailer in any wording. Our own line states it once; a second copy
 * from the model ("Each run will produce a draft in your approval queue;
 * nothing is sent.") is noise, so any sentence carrying the same fact is
 * dropped rather than kept beside it.
 *
 * Narrow on purpose: only the CONTRACT wording counts. A general cadence
 * ("every time", "each repetition") is ordinary prose — "I'll ping you every
 * time a contact replies." — and must survive a create turn.
 */
const DRAFT_TRAILER =
  /\b(?:(?:each|every)\s+run\b|nothing\s+is\s+sent|approval\s+queue)\b/i;

// ── The day and time the person actually said (#636 follow-up) ────────────
//
// The model used to be the only source of the schedule: the tool took a cadence
// and nothing else, so "every Friday at 9am" became "weekly, seven days from
// now" and the reply never mentioned Friday. The words are the authority here —
// the server reads the day and the clock straight out of the person's sentence,
// so a model that forgets to pass `day`/`time` cannot silently drop them. The
// tool's own `day`/`time` arguments are only a fallback for a follow-up turn
// ("make it Tuesday instead") whose sentence carries no weekday.

/** Every weekday in the sentence: 0 = Sunday … 6 = Saturday, the store's index. */
const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const DAY_WORD = "(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)";
/**
 * One weekday token, singular or plural, never a possessive: "Friday's sales"
 * is a thing to summarize, not a day to run on. Shared by the phrase list and
 * the no-cadence fallback so both read the same way.
 */
const WEEKDAY_TOKEN = new RegExp(`\\b(${DAY_WORD})(?:s)?\\b(?!['’])`, "gi");

/**
 * The weekday list the person named, in the order they said it (#638 review).
 *
 * The sentence is not all schedule: in "every Monday at 9am, summarize Friday's
 * sales" the Friday is the thing to summarize, and reading every weekday in the
 * message created a second job nobody asked for. So a weekday counts only in one
 * of two shapes — a list right after the cadence ("every Monday and Friday", "on
 * Wednesdays"), or a clause that opens with the day ("Friday at 9am, …"). The
 * list separators are the ones people write: "and", ",", "&", "/" and "+".
 */
function weekdaysInPhrase(phrase: SchedulePhrase, message: string): number[] {
  const found: number[] = [];
  const push = (word: string) => {
    const day = (WEEKDAY_NAMES as readonly string[]).indexOf(word.toLowerCase());
    if (day >= 0 && !found.includes(day)) found.push(day);
  };
  const LIST = new RegExp(
    `\\b(?:every|each|on)\\s+(?:(?:other|first|second|third|fourth|last)\\s+)?(?:the\\s+)?(${DAY_WORD})(?:s)?\\b` +
      `(?:\\s*(?:,|&|\\+|/|and)\\s*(?:${DAY_WORD})(?:s)?\\b)*`,
    "gi",
  );
  for (const hit of phrase.text.matchAll(LIST)) {
    for (const w of hit[0].matchAll(new RegExp(`\\b(${DAY_WORD})(?:s)?\\b`, "gi"))) push(w[1]!);
  }
  if (found.length) return found;
  // "Friday at 9am, do X" / "Mondays 14:30": the clause itself opens with the day.
  const lead = new RegExp(`^\\s*(?:on\\s+)?(${DAY_WORD})(?:s)?\\b`, "i").exec(phrase.text);
  if (lead) {
    push(lead[1]!);
    return found;
  }
  // No cadence word at all: the sentence names no schedule other than its day, so
  // the weekday it mentions is the one they mean ("weekly standup Tuesdays 14:30").
  if (!/\b(?:every|each)\b/i.test(message)) {
    for (const w of phrase.text.matchAll(WEEKDAY_TOKEN)) push(w[1]!);
  }
  return found;
}

/**
 * Where the person's schedule phrase sits in their sentence (#638 review).
 *
 * The phrase starts at the cadence ("every"/"each"), else at the first weekday,
 * else at a cadence adverb, and runs to the end of that clause: a semicolon, a
 * full stop, a newline, or a comma — except a comma that carries on a weekday
 * list ("every Wednesday, Monday and Friday") or introduces the clock
 * ("every Monday, at 9am"). "every Tuesday, prep notes for the 14:30 review"
 * ends at the comma, so that 14:30 stays part of the review.
 */
const WEEKDAY_AFTER_COMMA = new RegExp(`^\\s*(?:and\\s+|&\\s*)?${DAY_WORD}\\b`, "i");
const CLOCK_AFTER_COMMA =
  /^\s*(?:(?:at|by|around|before|from)\s+(?:\d{1,2}|noon|midnight)|\d{1,2}(?::[0-5]\d)?\s*(?:a\.?m\.?|p\.?m\.?))/i;

interface SchedulePhrase {
  start: number;
  end: number;
  text: string;
}

function schedulePhrase(message: string): SchedulePhrase {
  const m = String(message ?? "");
  const openers = [
    /\b(?:every|each)\b/i.exec(m),
    new RegExp(`\\b${DAY_WORD}`, "i").exec(m),
    /\b(?:daily|weekly|monthly|weekdays?)\b/i.exec(m),
  ].filter(Boolean) as RegExpExecArray[];
  if (!openers.length) return { start: 0, end: m.length, text: m };
  const anchor = Math.min(...openers.map((x) => x.index));
  let start = 0;
  for (let i = anchor - 1; i >= 0; i--) {
    if (/[,;.!?\n]/.test(m[i]!)) {
      start = i + 1;
      break;
    }
  }
  let end = m.length;
  for (let i = anchor; i < m.length; i++) {
    const ch = m[i]!;
    if (/[;.!?\n]/.test(ch)) {
      end = i;
      break;
    }
    if (ch === ",") {
      const rest = m.slice(i + 1);
      if (WEEKDAY_AFTER_COMMA.test(rest) || CLOCK_AFTER_COMMA.test(rest)) continue;
      end = i;
      break;
    }
  }
  return { start, end, text: m.slice(start, end) };
}

/**
 * A zone the person named in their own words. An explicit zone is part of what
 * they asked for: "9am PST" from someone in Hong Kong is 09:00 in California,
 * not 09:00 HKT, and the browser's zone must not overrule it.
 *
 * Abbreviations carry their dominant English business meaning (CST = US Central,
 * not China Standard Time; IST = India, not Ireland or Israel). The reply always
 * prints the IANA zone it kept, so a mapping that is not what the person meant is
 * visible in the answer and they can correct it — it is never silently wrong.
 */
const ZONE_BY_ABBREVIATION: Record<string, string> = {
  pst: "America/Los_Angeles",
  pdt: "America/Los_Angeles",
  mst: "America/Denver",
  mdt: "America/Denver",
  cst: "America/Chicago",
  cdt: "America/Chicago",
  est: "America/New_York",
  edt: "America/New_York",
  akst: "America/Anchorage",
  akdt: "America/Anchorage",
  hst: "Pacific/Honolulu",
  gmt: "UTC",
  utc: "UTC",
  bst: "Europe/London",
  cet: "Europe/Paris",
  cest: "Europe/Paris",
  eet: "Europe/Athens",
  eest: "Europe/Athens",
  ist: "Asia/Kolkata",
  hkt: "Asia/Hong_Kong",
  sgt: "Asia/Singapore",
  jst: "Asia/Tokyo",
  kst: "Asia/Seoul",
  gst: "Asia/Dubai",
  aest: "Australia/Sydney",
  aedt: "Australia/Sydney",
  acst: "Australia/Adelaide",
  awst: "Australia/Perth",
  nzst: "Pacific/Auckland",
  nzdt: "Pacific/Auckland",
  sast: "Africa/Johannesburg",
  brt: "America/Sao_Paulo",
};
/**
 * The same zones written out ("9am Pacific time", "9am in Hong Kong"). Only the
 * ones people actually type after a clock time; anything else falls back to the
 * browser's zone, which is the behaviour every other ask already gets.
 */
const ZONE_BY_NAME: Array<[RegExp, string]> = [
  [/\b(?:pacific|west\s+coast)\s+(?:standard\s+|daylight\s+)?time\b/i, "America/Los_Angeles"],
  [/\b(?:eastern|east\s+coast)\s+(?:standard\s+|daylight\s+)?time\b/i, "America/New_York"],
  [/\b(?:central)\s+(?:standard\s+|daylight\s+)?time\b/i, "America/Chicago"],
  [/\b(?:mountain)\s+(?:standard\s+|daylight\s+)?time\b/i, "America/Denver"],
  [/\b(?:uk|london)\s+time\b/i, "Europe/London"],
  [/\b(?:hong\s+kong|hkt)\s+time\b/i, "Asia/Hong_Kong"],
  [/\bsingapore\s+time\b/i, "Asia/Singapore"],
  [/\btokyo\s+time\b/i, "Asia/Tokyo"],
  [/\bsydney\s+time\b/i, "Australia/Sydney"],
];
/** An IANA name typed out in full: "America/New_York", "Asia/Hong_Kong". */
const ZONE_IANA =
  /\b((?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Za-z_]+(?:\/[A-Za-z_]+)?)\b/;

/**
 * Abbreviations that name more than one place. CST is US Central to this parser,
 * but it is China Standard Time to someone in Shanghai, and IST is India,
 * Ireland or Israel. The dominant English business meaning is kept — the reply
 * says in words how the abbreviation was read, so a wrong reading is visible in
 * the answer and can be corrected in one sentence.
 */
const AMBIGUOUS_ZONE_ABBREVIATIONS = new Set(["cst", "ist"]);

const ZONE_ABBREVIATION =
  /\b(PST|PDT|MST|MDT|CST|CDT|EST|EDT|AKST|AKDT|HST|GMT|UTC|BST|CET|CEST|EET|EEST|IST|HKT|SGT|JST|KST|GST|AEST|AEDT|ACST|AWST|NZST|NZDT|SAST|BRT)\b/i;

/** The zone the person named, plus the words they used to name it. */
function parseNamedTimeZoneSource(
  message: string,
): { zone: string; source: string; ambiguous: boolean } | null {
  const m = String(message ?? "");
  const iana = m.match(ZONE_IANA);
  if (iana) {
    const ok = normalizeTimeZone(iana[1]);
    if (ok) return { zone: ok, source: iana[1], ambiguous: false };
  }
  for (const [re, zone] of ZONE_BY_NAME) {
    const hit = re.exec(m);
    if (hit) return { zone, source: hit[0], ambiguous: false };
  }
  const abbr = m.match(ZONE_ABBREVIATION);
  if (!abbr) return null;
  const key = abbr[1].toLowerCase();
  const zone = ZONE_BY_ABBREVIATION[key];
  return zone ? { zone, source: abbr[1].toUpperCase(), ambiguous: AMBIGUOUS_ZONE_ABBREVIATIONS.has(key) } : null;
}

/**
 * The zone the person named, validated, or null when they named none (or named
 * something that is not a zone — an unknown word is not a reason to guess).
 */
export function parseNamedTimeZone(message: string): string | null {
  return parseNamedTimeZoneSource(message)?.zone ?? null;
}

export interface ScheduleAnchorAsk {
  /** The first weekday they named (0 = Sunday … 6 = Saturday). */
  dayOfWeek: number | null;
  /**
   * EVERY weekday they named, in the order they said it: "every Monday and
   * Friday" is [1, 5]. The store keeps one weekday per row, so the tool creates
   * one row per day; dropping all but the first is the gap the #637 review
   * found (buzzygrok, 2026-12-05).
   */
  dayOfWeeks: number[];
  dayOfMonth: number | null;
  atMinute: number | null;
  /** Did they name a weekday or a date? */
  namedDay: boolean;
  /** Did they name a clock time? */
  namedTime: boolean;
  /** The IANA zone they named ("9am PST"), or null when they named none. */
  timeZone: string | null;
  /**
   * How an AMBIGUOUS abbreviation was read, in words, so the reply can say it
   * ("CST" is read as America/Chicago …). Null when the person named no zone,
   * named an unambiguous one, or typed an IANA name.
   */
  timeZoneNote?: string | null;
}

/** "every Friday at 9am" → Friday, 09:00. Empty fields when nothing was named. */
export function parseScheduleAnchor(message: string): ScheduleAnchorAsk {
  const m = String(message ?? "");
  // The schedule phrase, not the whole sentence: "every Monday at 9am, summarize
  // Friday's sales" asks for ONE run, and only the phrase's words make it (#638).
  const phrase = schedulePhrase(m);
  const text = phrase.text;
  const zone = parseNamedTimeZoneSource(m);
  const out: ScheduleAnchorAsk = {
    dayOfWeek: null,
    dayOfWeeks: [],
    dayOfMonth: null,
    atMinute: null,
    namedDay: false,
    namedTime: false,
    timeZone: zone?.zone ?? null,
    timeZoneNote:
      zone && zone.ambiguous
        ? `"${zone.source}" is read as ${zone.zone} — say the zone another way if you meant a different one`
        : null,
  };

  // A weekday: a list after "every"/"each"/"on" ("every Monday and Friday"), or the
  // day that opens the clause. EVERY day of the list is kept: keeping only the
  // first was the #637 review's gap. A weekday anywhere else in the sentence is
  // the thing to work on, not a second run (#638 review).
  const weekdays = weekdaysInPhrase(phrase, m);
  out.dayOfWeeks = weekdays;
  out.dayOfWeek = weekdays.length ? weekdays[0]! : null;
  if (weekdays.length) out.namedDay = true;

  // "on the 3rd", "on 21st" — a monthly date. Deliberately requires "on": a bare
  // "the 3rd" also appears in ordinary prose ("review the 3rd quarter numbers"),
  // and a schedule ask must not turn that into a run on the 3rd of the month.
  const dom = text.match(/\bon\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)\b/i);
  if (dom) {
    const n = Number(dom[1]);
    if (n >= 1 && n <= 31) {
      out.dayOfMonth = n;
      out.namedDay = true;
    }
  }

  // A clock time: "at 9am", "at 09:00", "by 7pm", "around 6" — read from the
  // schedule phrase, so "every Tuesday, prep notes for the 14:30 review" keeps
  // Tuesday at the ask's clock time instead of pinning 14:30 (#638 review).
  const clock = text.match(/\b(?:at|by|around|before|from)\s+(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)?/i);
  if (clock) {
    const minute = clockHourToMinute(Number(clock[1]), clock[2], clock[3], text);
    if (minute != null) {
      out.atMinute = minute;
      out.namedTime = true;
    }
  } else if (/\bnoon\b/i.test(text)) {
    out.atMinute = 12 * 60;
    out.namedTime = true;
  } else if (/\bmidnight\b/i.test(text)) {
    out.atMinute = 0;
    out.namedTime = true;
  } else {
    // "9am" with no "at" in front of it — still a time they named.
    const bare = text.match(/\b(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)\b/i);
    if (bare) {
      const minute = clockHourToMinute(Number(bare[1]), bare[2], bare[3], text);
      if (minute != null) {
        out.atMinute = minute;
        out.namedTime = true;
      }
    } else if (NAMED_CLOCK_CONTEXT.test(text)) {
      // "weekly standup Tuesdays 14:30": a 24-hour clock with no "at". The colon
      // and two-digit minutes are what make it a time rather than a count, and the
      // sentence has to be a scheduling one (it named a day or a cadence) so a
      // stray "3:1" in prose is never read as a clock.
      const colon = text.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
      if (colon) {
        const minute = clockHourToMinute(Number(colon[1]), colon[2], undefined, text);
        if (minute != null) {
          out.atMinute = minute;
          out.namedTime = true;
        }
      }
    }
  }
  return out;
}

/** A sentence that names a day or a cadence — the context a bare "14:30" needs. */
const NAMED_CLOCK_CONTEXT =
  /\b(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday|every\s+day|daily|weekdays?|weekly|monthly)\b/i;

/**
 * An hour, optional minutes and an optional am/pm, as a minute of the day.
 * A bare "at 7 in the evening" is read as 19:00; a bare "at 7" stays 07:00 and
 * the reply prints the clock time, so the person can see what was chosen.
 */
function clockHourToMinute(hour: number, minutes: string | undefined, meridiem: string | undefined, message: string): number | null {
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;
  const mm = minutes == null ? 0 : Number(minutes);
  const mer = String(meridiem ?? "").replace(/\./g, "").toLowerCase();
  let h = hour;
  if (mer === "am") h = hour === 12 ? 0 : hour;
  else if (mer === "pm") h = hour === 12 ? 12 : hour + 12;
  else if (h >= 1 && h <= 11 && /\b(?:in\s+the\s+)?(?:evening|afternoon|night)\b/i.test(message)) h += 12;
  if (h > 23) return null;
  return h * 60 + mm;
}

/** The words the reply uses when a named day or time could not be kept. */
function describeAnchorAsk(ask: ScheduleAnchorAsk): string {
  const bits: string[] = [];
  if (ask.dayOfWeek != null) bits.push(WEEKDAY_LONG[ask.dayOfWeek]);
  else if (ask.dayOfMonth != null) bits.push(`day ${ask.dayOfMonth}`);
  if (ask.atMinute != null) bits.push(clockText(ask.atMinute));
  return bits.length ? bits.join(" at ") : "that day and time";
}

export interface ScheduleTurnOutcome {
  /**
   * The row(s) the tool actually created this turn, or null when it created
   * none. A turn can create more than one (a model that calls the tool twice),
   * and every one of them is named — naming only the last left the first job
   * unmentioned and unverified (CR-38f).
   */
  created?: ScheduleCreatedJob | ScheduleCreatedJob[] | null;
  /**
   * The action the tool completed this turn. A list or cancel reply describes
   * rows that already existed ("your Monday reminder is scheduled weekly"), so
   * its scheduling sentences are not claims about this turn and are left alone.
   */
  action?: "create" | "list" | "cancel" | null;
  /**
   * Did the person's message ask to schedule anything? Only then is the loose
   * claim match trusted for a no-row turn; an ordinary chat turn uses the strict
   * match, so "I've created your weekly report." is not read as a scheduling
   * claim and rewritten as a refusal.
   */
  scheduleJobAsk?: boolean;
  /**
   * Did their own message name a cadence ("every Monday", "weekly", "every Monday
   * at 9am, …")? When it did, the honest no-row line must not ask which cadence
   * they want: that answer was already given, and asking for it again is the
   * "#638 QA: the ask is refused when it should work" third of the bug (#641).
   */
  cadenceNamed?: boolean;
  /**
   * The owner's own IANA timezone (the browser's), so a created row's first run
   * is dated on their calendar rather than the server's UTC one. Validated by
   * `normalizeTimeZone`; absent means UTC.
   */
  timeZone?: string | null;
  /**
   * The day and time the person named, when the turn asked to schedule. Used
   * only to say plainly when one could not be kept (#636 follow-up).
   */
  anchorAsk?: ScheduleAnchorAsk | null;
}

/**
 * Make the reply agree with the store.
 *
 * `created` present: every created row is stated exactly (the model's own
 * sentence may name the wrong cadence, so any scheduling claim is replaced
 * rather than trusted), and the draft contract is kept once.
 * `created` absent: every sentence claiming a job was scheduled is removed; if
 * nothing truthful survives, the reply says plainly that nothing was created.
 * On a turn that never asked to schedule (`scheduleJobAsk` false), only a
 * sentence that NAMES the job — job / task / reminder — counts. A cadence
 * adjective there is ordinary prose ("recurring revenue", "the every Monday
 * meeting") and a queue position is not a job ("scheduled for review"), so the
 * loose match must not touch either.
 * A reply that never claimed anything is returned untouched.
 */
export function repairScheduleReply(reply: string, outcome: ScheduleTurnOutcome = {}): string {
  const text = String(reply ?? "").trim();
  const created = outcome.created
    ? Array.isArray(outcome.created)
      ? outcome.created.filter(Boolean)
      : [outcome.created]
    : [];
  const sentences = text ? scheduleSentences(text) : [];
  if (created.length) {
    const line =
      created
        .map(
          (row) =>
            `Scheduled "${row.name}" — it repeats ${scheduleCadenceWords(row.cadence)}${scheduleAnchorWords(row)}${scheduleFirstRun(row.nextRunAt, row.timeZone ?? outcome.timeZone)}`,
        )
        .join(". ") +
      // An ambiguous abbreviation (CST, IST) is kept at its dominant meaning, so
      // the answer says which zone that was: a wrong reading is visible here and
      // the person corrects it in one sentence (#638 review).
      (outcome.anchorAsk?.timeZoneNote ? `. Time zone: ${outcome.anchorAsk.timeZoneNote}` : "") +
      ". Each run lands as a draft for your review; nothing is sent.";
    // The person named a day or a time and the row did not keep one. Say so
    // plainly rather than let "every week" stand in for "every Friday at 9am":
    // that silence is exactly what the #631 follow-up caught. With the parser in
    // `parseScheduleAnchor` this should not happen; if it ever does, the reply is
    // still honest.
    const ask = outcome.anchorAsk ?? null;
    const missed = ask && (ask.namedDay || ask.namedTime)
      ? created.filter((row) => row.atMinute == null && row.dayOfWeek == null && row.dayOfMonth == null)
      : [];
    const unpinned = missed.length
      ? ` I couldn't pin ${describeAnchorAsk(ask!)} — it repeats from the first run above; say the day and time again and I'll set it exactly.`
      : "";
    const kept = sentences.filter((sentence) => !claimsScheduledJob(sentence) && !DRAFT_TRAILER.test(sentence));
    return [line + unpinned, ...kept].join(" ").replace(/\s+/g, " ").trim();
  }
  if (!claimsScheduledJob(text)) return text;
  // The loose match fires on any cadence adjective ("I've created your weekly
  // report"), so on a turn that did not ask to schedule it is only trusted when
  // the sentence also names the job itself. Otherwise the paraphrase is a normal
  // deliverable, not a false scheduling claim.
  const claims = outcome.scheduleJobAsk ? claimsScheduledJob : claimsScheduledJobUnprompted;
  if (!claims(text)) return text;
  // A list or a cancel speaks about rows that already exist; sentences such as
  // "your Monday reminder is scheduled weekly" are the answer, not a claim that
  // this turn created one.
  if (outcome.action === "list" || outcome.action === "cancel") return text;
  // Drop the claim AND anything that keeps promising the run, or the honest line
  // ends up preceded by "every Monday morning. The draft will be ready …".
  const kept = sentences.filter(
    (sentence) => !claims(sentence) && !SCHEDULE_PROMISE.test(sentence) && !DRAFT_TRAILER.test(sentence),
  );
  const honest =
    "I couldn't schedule that — nothing was created and nothing is repeating. " +
    (outcome.cadenceNamed
      ? // They already said how often. Asking again reads as refusing the ask they
        // just made, which is what #638's QA saw on "Every Monday at 9am, summarize
        // Friday's sales" (#641).
        "Say it once more and I'll set it up."
      : "Tell me the cadence you want (daily, weekly or monthly) and I'll set it up.");
  const tail = kept.join(" ").replace(/\s+/g, " ").trim();
  if (!tail) return honest;
  // Never glue the honest line onto a sentence that lost its full stop.
  return (/[.!?]$/.test(tail) ? `${tail} ` : `${tail}. `) + honest;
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
  day?: unknown;
  time?: unknown;
  job?: unknown;
}

/** What the server knows about the ask that the model never sees. */
export interface ManageScheduleOptions {
  /** The owner's IANA zone (the browser's), for the wall clock they named. */
  timeZone?: string | null;
  /** The day and time read from the person's own sentence — authoritative. */
  anchor?: ScheduleAnchorAsk | null;
  /** The Zilla agent the turn is with: a job it sets up is that agent's (null = BeeZilla). */
  agentId?: string | null;
}

export interface ScheduledJobView {
  id: string;
  name: string;
  cadence: string;
  enabled: boolean;
  nextRunAt: unknown;
  lastResult: string | null;
  dayOfWeek?: number | null;
  dayOfMonth?: number | null;
  atMinute?: number | null;
  timeZone?: string | null;
}

/** One created row, as the tool reports it. */
export interface CreatedJobView {
  id: string;
  name: string;
  cadence: ScheduleCadence;
  nextRunAt: unknown;
  dayOfWeek: number | null;
  dayOfMonth: number | null;
  atMinute: number | null;
  timeZone: string | null;
}

export type ScheduleJobResult =
  | {
      ok: true;
      action: "create";
      job: CreatedJobView;
      /**
       * Present only when one ask created more than one row: "every Monday and
       * Friday" is two weekly jobs, and the reply must name both.
       */
      jobs?: CreatedJobView[];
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
        | "inexact"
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
    // Only a job that named a clock time carries these; omitting the nulls keeps a
    // 50-job list inside the tool's byte cap, which the four extra keys broke when
    // every legacy row spelled out "dayOfWeek": null (test-schedule-job.ts 6j).
    ...(row.day_of_week == null ? {} : { dayOfWeek: Number(row.day_of_week) }),
    ...(row.day_of_month == null ? {} : { dayOfMonth: Number(row.day_of_month) }),
    ...(row.at_minute == null ? {} : { atMinute: Number(row.at_minute) }),
    ...(row.time_zone == null ? {} : { timeZone: String(row.time_zone) }),
  };
}

/** The tool's own `day` argument, when the sentence itself named none. */
function toolDay(raw: unknown): { dayOfWeek: number | null; dayOfMonth: number | null } {
  const t = String(raw ?? "").trim().toLowerCase();
  if (!t) return { dayOfWeek: null, dayOfMonth: null };
  const w = t.match(/^(sun|mon|tue|wed|thu|fri|sat)(?:day)?s?$/);
  if (w) {
    const at = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"].indexOf(w[1]);
    return { dayOfWeek: at >= 0 ? at : null, dayOfMonth: null };
  }
  const d = t.match(/^(\d{1,2})(?:st|nd|rd|th)?$/);
  if (d) {
    const n = Number(d[1]);
    return { dayOfWeek: null, dayOfMonth: n >= 1 && n <= 31 ? n : null };
  }
  return { dayOfWeek: null, dayOfMonth: null };
}

/**
 * One row of a multi-day ask: the person's own label plus the day that row keeps.
 * The suffix is cut first so the day always survives the store's 80-character
 * limit — a suffix lost to truncation would leave two rows with the same name,
 * and an exact-name cancel could then never tell them apart.
 */
function perDayName(raw: unknown, day: number): string {
  const suffix = ` (${WEEKDAY_LONG[day]})`;
  const base = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, SCHEDULE_NAME_MAX - suffix.length);
  return base ? `${base}${suffix}` : "";
}

/** The tool's own `time` argument ("09:00", "9am", "7:30 pm"). */
function toolTime(raw: unknown): number | null {
  const t = String(raw ?? "").trim().toLowerCase();
  if (!t) return null;
  const m = t.match(/^(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)?$/);
  if (!m) return null;
  const hour = Number(m[1]);
  if (!Number.isInteger(hour) || hour > 23) return null;
  const mm = m[2] == null ? 0 : Number(m[2]);
  const mer = String(m[3] ?? "").replace(/\./g, "");
  const h = mer === "am" ? (hour === 12 ? 0 : hour) : mer === "pm" ? (hour === 12 ? 12 : hour + 12) : hour;
  return h > 23 ? null : h * 60 + mm;
}

/**
 * The tool: validate, then run the SAME store functions the HTTP routes use.
 * `userId` comes from the session — the model supplies only words and choices.
 *
 * The day and time the person said are read from their sentence by the caller
 * (`parseScheduleAnchor`) and passed in `opts.anchor`; the model's `day`/`time`
 * arguments only fill a gap. That ordering is deliberate: the words are what the
 * person actually asked for, and a model that omits the arguments must not be
 * able to turn "every Friday at 9am" into "seven days from now".
 */
export async function manageSchedule(
  sql: Sql,
  userId: string,
  input: ScheduleJobInput,
  opts: ManageScheduleOptions = {},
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
      const fromTool = toolDay(input.day);
      // Per field: the person's words win, the tool argument fills a gap. EVERY
      // weekday they named is kept; the model's `day` only supplies one when their
      // sentence named none (a follow-up like "make it Tuesday instead").
      const days = opts.anchor?.dayOfWeeks?.length
        ? opts.anchor.dayOfWeeks
        : fromTool.dayOfWeek != null
          ? [fromTool.dayOfWeek]
          : [];
      const anchorTime = {
        dayOfMonth: opts.anchor?.dayOfMonth ?? fromTool.dayOfMonth,
        atMinute: opts.anchor?.atMinute ?? toolTime(input.time),
        // A zone they named outranks the browser's: "9am PST" from Hong Kong is
        // 09:00 in California, not 09:00 HKT.
        timeZone: opts.anchor?.timeZone ?? opts.timeZone ?? null,
      };
      const cadence = normalizeCadence(input.cadence);
      // A weekday cannot repeat daily: "every Monday and Friday" is weekly, and a
      // model that answers `daily` would drop Friday a second way. Their words win
      // over the model's cadence here as they already do over day and time; a
      // MISSING cadence is still refused by the store, so nothing is invented.
      const effectiveCadence: ScheduleCadence | null =
        cadence === "daily" && days.length ? "weekly" : cadence;
      // The store keeps ONE weekday per row, so "every Monday and Friday" is two
      // weekly rows, each named with the day it keeps. Keeping the first and
      // silently dropping the rest is the gap the #637 review found; a multi-day
      // column would need a migration and a runner change to say the same thing.
      const perDay = effectiveCadence === "weekly" && days.length > 1;
      if (perDay) {
        const counted = (await sql`
          SELECT count(*)::int AS n FROM buzzy_scheduled_jobs WHERE user_id = ${userId}
        `) as Array<{ n: number }>;
        if (Number(counted[0]?.n ?? 0) + days.length > SCHEDULE_PER_USER_MAX) {
          return {
            ok: false,
            code: "limit_reached",
            error: `This account has too many scheduled jobs to add ${days.length} at once (the limit is ${SCHEDULE_PER_USER_MAX}). Cancel one before adding another.`,
          };
        }
      }
      const plans = perDay
        ? days.map((day) => ({ name: perDayName(input.name, day), dayOfWeek: day }))
        : [{ name: input.name, dayOfWeek: days[0] ?? null }];
      const made: CreatedJobView[] = [];
      for (const plan of plans) {
        const created = await createScheduledJob(sql, userId, {
          name: plan.name,
          prompt: input.prompt,
          cadence: effectiveCadence ?? input.cadence,
          anchor: { dayOfWeek: plan.dayOfWeek, ...anchorTime },
          agentId: opts.agentId ?? null,
        });
        if (!created.ok) {
          // Part of a multi-day ask may already exist. Report the rows that do,
          // and say what did not, rather than answer from nothing.
          if (made.length) {
            return {
              ok: true,
              action: "create",
              job: made[0]!,
              jobs: made,
              note: `${SCHEDULE_DRAFT_NOTE} Only ${made.length} of ${plans.length} jobs were created: ${created.error}`,
            };
          }
          return created;
        }
        made.push(created.job);
      }
      return {
        ok: true,
        action: "create",
        job: made[0]!,
        ...(made.length > 1 ? { jobs: made } : {}),
        note: SCHEDULE_DRAFT_NOTE,
      };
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
