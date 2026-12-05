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
    "\\b(?:i|we)(?:'ve|’ve|\\s+have)?\\s+(?:now\\s+)?(?:scheduled|created|added|made|started|set\\b)[^.!?\\n]{0,100}\\b(?:reminders?|scheduled|recurring|repeating|weekly|daily|monthly|every\\s+(?:day|week|month|morning|weekday|monday|tuesday|wednesday|thursday|friday|saturday|sunday))\\b",
    // "Your weekly reminder has been set up", "the Monday job is scheduled"
    "\\b(?:jobs?|tasks?|reminders?|schedule)\\b[^.!?\\n]{0,60}\\b(?:is|'s|’s|has\\s+been|was)\\s+(?:now\\s+)?(?:scheduled|set\\s+up|created|added|started|active)\\b",
    // "It is now scheduled", "that has been set up"
    "\\b(?:it|that|this)\\s+(?:is|'s|’s|has\\s+been)\\s+(?:now\\s+)?(?:scheduled|set\\s+up)\\b",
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
const SCHEDULE_JOB_NOUN = /\b(?:jobs?|tasks?|reminders?)\b/i;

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

/** The calendar day a first run falls on, in the owner's zone. */
function scheduleFirstRunDay(at: Date, timeZone?: string | null): string {
  const zone = normalizeTimeZone(timeZone);
  if (!zone) return at.toISOString().slice(0, 10);
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(at);
    const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")}`;
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/**
 * "first run <day>", dated in the person's calendar. The row is a timestamptz,
 * so a 7am Monday job in HKT is Sunday 23:00 UTC — printing the UTC day named
 * the wrong day (CR-38f).
 */
function scheduleFirstRun(nextRunAt: unknown, timeZone?: string | null): string {
  if (!nextRunAt) return "";
  const at = nextRunAt instanceof Date ? nextRunAt : new Date(String(nextRunAt));
  if (Number.isNaN(at.getTime())) return "";
  return `, first run ${scheduleFirstRunDay(at, timeZone)}`;
}

/** One row the tool created this turn. */
export interface ScheduleCreatedJob {
  name: string;
  cadence: string;
  nextRunAt?: unknown;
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
   * The owner's own IANA timezone (the browser's), so a created row's first run
   * is dated on their calendar rather than the server's UTC one. Validated by
   * `normalizeTimeZone`; absent means UTC.
   */
  timeZone?: string | null;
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
            `Scheduled "${row.name}" — it repeats ${scheduleCadenceWords(row.cadence)}${scheduleFirstRun(row.nextRunAt, outcome.timeZone)}`,
        )
        .join(". ") + ". Each run lands as a draft for your review; nothing is sent.";
    const kept = sentences.filter((sentence) => !claimsScheduledJob(sentence) && !DRAFT_TRAILER.test(sentence));
    return [line, ...kept].join(" ").replace(/\s+/g, " ").trim();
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
    "Tell me the cadence you want (daily, weekly or monthly) and I'll set it up.";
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
