/**
 * CR-38 — create, list and cancel a scheduled job from Talk.
 * CR-38c — the detector no longer fires on a cadence adjective or a bare
 * "schedule", and a job is only cancelled by its EXACT id or EXACT full name:
 * a partial name removes nothing and comes back with the candidates.
 *
 * What this proves, in the order the brief asked for it:
 *   1. the ask detector fires on a clear request to remind/schedule ("remind me
 *      every Monday to check invoices", "draft the weekly update every Friday",
 *      "run this every morning"), on list and cancel asks, and stays quiet on a
 *      recall question ("remind me what we decided…"), on a bare "forget it",
 *      on ordinary chat, and on the four CR-38c regressions ("Write my weekly
 *      report", "Draft the monthly invoice summary", "What's on my schedule this
 *      week?", "Delete the Monday slide");
 *   2. policy: registered on its own schedule gate (the ask, never the surface),
 *      offered only on a turn whose words ask to schedule/list/cancel, free,
 *      writes only the person's own account, no egress, kept in Lockdown, with a
 *      wall clock and a byte cap;
 *   3. server wiring: the ask opens the tool surface, the call is forced on that
 *      turn, the tool is told in the prompt, the executor takes the person from
 *      the session and only the words from the model, the result is framed as
 *      DATA and clamped, TOOL_ECHO carries the name, and a scheduling turn still
 *      goes (no one-mode choice) and keeps the document gate shut;
 *   4. one store, two callers: the HTTP route calls the same create/list/cancel
 *      functions the tool calls, and its inline SQL is gone;
 *   5. the tool module never writes a row itself, never calls the network or a
 *      model, and never touches Honey, Drops or a plan;
 *   6. real DB, real migrations (PGlite): a create lands the row the route lists,
 *      with the name and cadence asked for; the first run follows the cadence
 *      (1 / 7 / 30 days) instead of the store's old 7-day default; a missing or
 *      unknown cadence is refused, never defaulted; list and cancel work and the
 *      reply can quote what changed; a second account can neither see nor cancel
 *      the first account's job (negative test); an ambiguous name is refused with
 *      the candidates; a PARTIAL name (one match or several) removes nothing and is
 *      refused with the candidates, while an exact id or exact name still cancels;
 *      the id-only route refuses a name in the path; the name and prompt bounds
 *      hold; the per-account cap holds;
 *   7. a due run still lands a DRAFT (the runner's contract), and the tool path
 *      can never send.
 *
 * Runs the REAL module and the REAL tool policy against the REAL migrations on PGlite.
 *
 *   run: npx tsx scripts/test-schedule-job.ts
 */
import { readFileSync } from "node:fs";
import { getSql } from "@/lib/db";
import {
  SCHEDULE_DRAFT_NOTE,
  asksToManageSchedule,
  claimsScheduledJob,
  claimsScheduledJobStrict,
  claimsScheduledJobUnprompted,
  manageSchedule,
  namesCadence,
  normalizeTimeZone,
  parseScheduleAnchor,
  repairScheduleReply,
} from "@/lib/buzzy/scheduleJob";
import {
  SCHEDULE_NAME_MAX,
  SCHEDULE_PER_USER_MAX,
  SCHEDULE_PROMPT_MAX,
  cancelScheduledJob,
  createScheduledJob,
  listScheduledJobs,
  localClock,
  markScheduledRun,
  nextAnchoredRun,
  normalizeCadence,
  normalizeScheduleName,
  resolveAnchor,
} from "@/lib/buzzy/scheduled";
import { clampResult, offeredToolNames, policyFor, refusalFor } from "@/lib/buzzy/toolRegistry";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const src = (p: string) => readFileSync(p, "utf8");

const run = Date.now().toString(36);
const USER = `cr38_${run}`;
const OTHER = `cr38o_${run}`;

async function main() {
  // ── 1. the ask detector ───────────────────────────────────────────────
  const asks = [
    "remind me every Monday to check invoices",
    "Remind me to check the invoices every Monday",
    "remind me to call the plumber tomorrow",
    "draft the weekly update every Friday",
    "set up a weekly reminder to review the cash flow",
    "set up a reminder to check the invoices",
    "create a daily reminder to back up the files",
    "make a reminder to chase the supplier monthly",
    "run this every morning",
    "what reminders do I have?",
    "show me my scheduled jobs",
    "list my recurring tasks",
    "cancel the Monday one",
    "cancel my weekly reminder",
    "turn off the invoices reminder",
    "stop reminding me about the invoices",
    "delete the daily backup job",
    // CR-38c: a cadence used as an adverb, or an interval that names a job.
    "remind me weekly to check the invoices",
    "schedule a weekly job to check the invoices",
    "draft the update weekly please",
    // CR-38d: a cadence whose subject ASKS is not a narrated habit, and a
    // delivery verb plus a cadence adjective is a standing order even though the
    // cadence never closes its clause. Both used to fall through the tighter
    // detector, so the tool never reached chat and the model could promise a job
    // that was never created.
    "Every Monday I want you to draft the status update.",
    "Each morning I need a summary of my inbox",
    "Each week I need you to send the board a progress report.",
    "Every Monday I want a status update in my inbox.",
    "Send me a weekly summary of invoices.",
    "Give me a daily digest of new tickets.",
    "I'd like you to send me a monthly report on spend",
    "Give me a digest of new tickets every morning.",
    // CR-38e: the contraction carries no space after the subject, so this was
    // read as narration ("every Monday I write…") and never opened the tool —
    // the model promised the job in prose with no row behind it.
    "Every Monday I'd like you to draft the status update.",
    "Every Monday I’d like you to draft the status update.",
    // #641 — the exact #638 QA sentence: a cadence-led instruction with NO create
    // verb. It never opened the tool list, so the model answered "I have configured
    // a recurring task" over an empty store.
    "Every Monday at 9am, summarize Friday's sales",
    "Every Monday at 9am, summarize Friday's sales. Call the job QA638 Sales",
  ];
  for (const m of asks) check(`ask: ${JSON.stringify(m)}`, asksToManageSchedule(m));

  const notAsks = [
    "remind me what we decided about the cafe lease",
    "remind me when the lease ends",
    "forget it",
    "never mind",
    "cancel that",
    "cancel my meeting with the bank",
    "draft a reminder letter to the supplier",
    "create a reminder email for the client",
    "every Monday we have a standup",
    "how often do you send the weekly report?",
    "search my chats for invoices",
    "send an email to the supplier",
    "write me a quote for the fit-out",
    "what's the plan for next week?",
    // CR-38c — the four phrases from the DevBoard ticket. Each of these used to
    // open the schedule tool: an adjective ("weekly report") counted as a cadence,
    // a bare "schedule" counted as a job noun, and "the Monday slide" counted as
    // "the Monday one". The document was never written, or a job was deleted.
    "Write my weekly report",
    "Draft the monthly invoice summary",
    "What's on my schedule this week?",
    "Delete the Monday slide",
    // …and the same shapes in other clothes.
    "write my monthly report for the board",
    "draft the weekly summary",
    "what's on my calendar today?",
    "what's on my plate this morning?",
    "remove the Friday slide",
    "delete the Monday notes",
    "every Monday I write my weekly report",
    // CR-38d guards — the same words must not over-fire: a habit in the first
    // person, a document that already exists, and the person's own task.
    "Every Monday I want to file the report",
    "each week I need to chase the supplier",
    "Every Monday I need to take the kids to school.",
    // #641 — the same leading cadence is not an ask when it narrates someone
    // else's action or asks a question.
    "Every Monday, I review the numbers with the team.",
    "Every Monday, the report goes out.",
    "Every Monday, do you send the report?",
    "give me the weekly report",
    "Send me the weekly report.",
    "send me the report when it is ready",
    "Give me a summary of the invoices.",
    "hello",
    "",
  ];
  for (const m of notAsks) check(`no ask: ${JSON.stringify(m)}`, !asksToManageSchedule(m));

  // ── 1b. cadence is mapped, never invented ─────────────────────────────
  check("daily", normalizeCadence("daily") === "daily");
  check("every day -> daily", normalizeCadence("every day") === "daily");
  check("weekly", normalizeCadence("weekly") === "weekly");
  check("every monday -> weekly", normalizeCadence("every Monday") === "weekly");
  check("every tuesday -> weekly", normalizeCadence("every tuesday") === "weekly");
  check("monthly", normalizeCadence("monthly") === "monthly");
  check("every month -> monthly", normalizeCadence("every month") === "monthly");
  check("an unknown cadence is null, not a default", normalizeCadence("hourly") === null);
  check("a missing cadence is null", normalizeCadence(undefined) === null && normalizeCadence("  ") === null);
  check("a name is one line and bounded", normalizeScheduleName("  Monday\n  invoices  ") === "Monday invoices" && normalizeScheduleName("x".repeat(200)).length === SCHEDULE_NAME_MAX);

  // ── 1c. the reply must match the store (CR-38d) ───────────────────────
  // The live #626 failure, verbatim: the detector never fired, no row was
  // written, and the reply still promised a job. Both halves are pinned here.
  const falseClaim =
    "I have scheduled a recurring task to draft your weekly status update every Monday morning. " +
    "It will be ready for your review and final approval.";
  check("the live false claim is recognised", claimsScheduledJob(falseClaim));
  const repaired = repairScheduleReply(falseClaim, { created: null });
  check("a claim with no row is removed", !claimsScheduledJob(repaired) && !/I have scheduled/i.test(repaired), repaired);
  check("and the reply says nothing was created", /nothing was created/i.test(repaired), repaired);
  // #641 — the verbatim #638 QA reply. "configured" was not one of the claim verbs,
  // so this survived a turn in which schedule_job never ran and the job list was 0.
  const configuredClaim =
    "I have configured a recurring task in your dashboard to generate a sales summary report every Monday at 9:00 AM. " +
    "This automation will pull the transaction logs and draft the summary for your review.";
  check("the QA 'configured' claim is recognised", claimsScheduledJob(configuredClaim));
  check(
    "and recognised on a turn nobody called a schedule ask",
    claimsScheduledJobUnprompted(configuredClaim),
  );
  const configuredFixed = repairScheduleReply(configuredClaim, {
    created: null,
    scheduleJobAsk: true,
    cadenceNamed: true,
  });
  check(
    "the configured claim is removed and replaced with the truth",
    !claimsScheduledJob(configuredFixed) && /nothing was created/i.test(configuredFixed),
    configuredFixed,
  );
  check(
    "and the refusal does not ask for a cadence the person already gave",
    !/tell me the cadence/i.test(configuredFixed) && /say it once more/i.test(configuredFixed),
    configuredFixed,
  );
  check(
    "a cadence-less ask still gets the cadence question",
    /tell me the cadence/i.test(repairScheduleReply(configuredClaim, { created: null, scheduleJobAsk: true })),
  );
  // #641 — the OTHER pre-fix reply, measured against main 3d1bb300: the guard's
  // honest refusal arrived but "This automation is now active and stored in your
  // account library." survived beside it, because the subject was an "automation"
  // and nothing in the claim shapes named one.
  const automationClaim =
    "This automation is now active and stored in your account library. " +
    "I couldn't schedule that — nothing was created and nothing is repeating.";
  check("an 'automation is now active' claim is recognised", claimsScheduledJob(automationClaim));
  check(
    "and removed even though the reply already carries a refusal",
    !/automation is now active/i.test(
      repairScheduleReply(automationClaim, { created: null, scheduleJobAsk: true }),
    ),
    repairScheduleReply(automationClaim, { created: null, scheduleJobAsk: true }),
  );
  check(
    "the person's cadence is readable from their words",
    namesCadence("Every Monday at 9am, summarize Friday's sales") &&
      namesCadence("send me a daily digest of new tickets") &&
      !namesCadence("summarize Friday's sales"),
  );
  check("an honest refusal is untouched", repairScheduleReply("I couldn't schedule that — which cadence do you want: daily, weekly or monthly?", { created: null }) === "I couldn't schedule that — which cadence do you want: daily, weekly or monthly?");
  check("ordinary chat is untouched", repairScheduleReply("Here is the summary you asked for.", { created: null }) === "Here is the summary you asked for.");
  check("an ordinary task list is not a scheduling claim", !claimsScheduledJob("I added a task to my list of things to do."));
  check("the person's own diary is not a scheduling claim", !claimsScheduledJob("We scheduled the launch for Monday."));
  const createdLine = repairScheduleReply("Each run lands as a draft for your review; nothing is sent.", {
    created: { name: "Monday status update", cadence: "weekly", nextRunAt: "2026-12-12T09:00:00.000Z" },
  });
  check(
    "a created job is named with its cadence and first run",
    /Scheduled "Monday status update"/.test(createdLine) && /every week/.test(createdLine) && /first run 2026-12-12/.test(createdLine),
    createdLine,
  );
  check("the draft contract is kept once", (createdLine.match(/Each run lands as a draft/g) ?? []).length === 1, createdLine);
  const wrongCadence = repairScheduleReply("I've created a daily job called Monday status update.", {
    created: { name: "Monday status update", cadence: "weekly", nextRunAt: null },
  });
  check("the model's wrong cadence is replaced by the row", /every week/.test(wrongCadence) && !/\bdaily\b/i.test(wrongCadence), wrongCadence);
  const listAnswer = "Your Monday reminder is scheduled weekly; your daily digest is scheduled every morning.";
  check("a list answer about existing rows is left alone", repairScheduleReply(listAnswer, { created: null, action: "list" }) === listAnswer);
  check("a list answer would otherwise look like a claim", claimsScheduledJob(listAnswer));

  // ── 1d. an ordinary deliverable is not a scheduling claim (CR-38d fix) ──
  // QA of 3d039b13: the guard ran on EVERY chat turn, so a bare cadence
  // adjective or "reminder" in a normal reply was rewritten as a refusal.
  const ordinary = [
    "I've created your weekly report.",
    "I've made a daily summary of your inbox.",
    "I've added a reminder to the card.",
  ];
  for (const line of ordinary) {
    check(`ordinary deliverable untouched: ${JSON.stringify(line)}`, repairScheduleReply(line, { created: null }) === line);
    check(`and it is not strict-claimed: ${JSON.stringify(line)}`, !claimsScheduledJobStrict(line));
    // The loose match still fires here — that is exactly why the no-row branch
    // must not use it on a turn that did not ask to schedule.
    check(`the loose match is what misfired: ${JSON.stringify(line)}`, claimsScheduledJob(line));
  }
  // The live false claim and the 13321 wording stay caught without any ask flag.
  const liveClaim =
    "I have scheduled a recurring task to draft your weekly status update every Monday morning. " +
    "It will be ready for your review and final approval.";
  const setClaim = "I have set a recurring task to check the invoices every Monday.";
  for (const line of [liveClaim, setClaim]) {
    check(`a real recurring claim is recognised: ${JSON.stringify(line)}`, claimsScheduledJobStrict(line));
    const fixed = repairScheduleReply(line, { created: null });
    check(`a real recurring claim is still removed: ${JSON.stringify(line)}`, !claimsScheduledJob(fixed) && /nothing was created/i.test(fixed), fixed);
  }
  // A turn that DID ask to schedule keeps the loose match: the model promised a
  // weekly job and no row was written.
  const askTurn = repairScheduleReply("I've created your weekly reminder.", { created: null, scheduleJobAsk: true });
  check("a schedule ask with no row still loses the claim", /nothing was created/i.test(askTurn), askTurn);

  // ── 1e. the whole claim goes, not just its head (CR-38e) ──────────────
  // Live f8870b96, verbatim shape: the sentence split fell on "Corp." and left
  // "every Monday morning. The draft will … ready for your review" promising the
  // job, with the honest line glued on and no full stop.
  const CORP_CLAIM =
    "I've scheduled your weekly status update for SKYX Platforms Corp. every Monday morning. " +
    "The draft will focus on progress regarding the ceiling plug-in safety standard and will be ready for your review";
  const HONEST_LINE =
    "I couldn't schedule that — nothing was created and nothing is repeating. " +
    "Tell me the cadence you want (daily, weekly or monthly) and I'll set it up.";
  // On a turn that DID ask to schedule the loose match is trusted, so the whole
  // abbreviated claim and its promise go and the honest line stands alone.
  const fixedCorp = repairScheduleReply(CORP_CLAIM, { created: null, scheduleJobAsk: true });
  check("the tail of an abbreviated claim does not survive", !/every Monday morning/i.test(fixedCorp), fixedCorp);
  check("a leftover draft promise does not survive", !/The draft will/i.test(fixedCorp), fixedCorp);
  check("the honest line stands alone and is punctuated", fixedCorp === HONEST_LINE, fixedCorp);
  // The abbreviation is only a split problem: the claim is still caught.
  check("a claim containing an abbreviation is still a strict claim", claimsScheduledJobStrict(CORP_CLAIM));
  // On a turn nobody asked to schedule, the same shape is only touched when it
  // NAMES the job (CR-38f): "your weekly status update" is an artefact, so that
  // turn is left alone.
  check(
    "an abbreviated claim that names no job is left alone on a normal turn",
    repairScheduleReply(CORP_CLAIM, { created: null, scheduleJobAsk: false }) === CORP_CLAIM,
  );
  // With the job named, the abbreviated tail and its promise go on both kinds of
  // turn — the abbreviation-safe split is what makes that possible.
  const CORP_NAMED =
    "I've scheduled a recurring task for SKYX Platforms Corp. every Monday morning. " +
    "The draft will be ready for your review";
  for (const ask of [true, false]) {
    const fixed = repairScheduleReply(CORP_NAMED, { created: null, scheduleJobAsk: ask });
    check(`a named claim's abbreviated tail does not survive (ask=${ask})`, !/every Monday morning/i.test(fixed), fixed);
    check(`a named claim's draft promise does not survive (ask=${ask})`, !/The draft will/i.test(fixed), fixed);
    check(`a named claim leaves the honest line alone (ask=${ask})`, fixed === HONEST_LINE, fixed);
  }

  // ── 1f. the draft trailer is stated once, whatever wording the model used ──
  const trailerTurn = repairScheduleReply(
    "Scheduled it for you. Each run will produce a draft in your approval queue; nothing is sent.",
    { created: { name: "Monday status update", cadence: "weekly", nextRunAt: null }, action: "create" },
  );
  check(
    "the draft trailer appears exactly once",
    (trailerTurn.match(/nothing is sent/gi) || []).length === 1,
    trailerTurn,
  );
  check("the create reply still leads with the row", trailerTurn.startsWith('Scheduled "Monday status update"'), trailerTurn);
  check("and it still says when it repeats", /every week/.test(trailerTurn), trailerTurn);
  // The filter must match the CONTRACT, not any cadence word. Pinned BOTH ways,
  // or the check proves only half (buzzygrok 13366): an ordinary "every time"
  // sentence survives a create turn, AND the contract sentence is still dropped.
  const pingTurn = repairScheduleReply(
    "Scheduled it for you. I'll ping you every time a contact replies.",
    { created: { name: "Monday status update", cadence: "weekly", nextRunAt: null }, action: "create" },
  );
  check(
    "an 'every time' sentence survives a create turn",
    /I'll ping you every time a contact replies\./.test(pingTurn),
    pingTurn,
  );
  check("and the create reply still leads with the row", pingTurn.startsWith('Scheduled "Monday status update"'), pingTurn);
  const everyRunTurn = repairScheduleReply(
    "Each run will produce a draft in your approval queue; nothing is sent.",
    { created: { name: "Monday status update", cadence: "weekly", nextRunAt: null }, action: "create" },
  );
  check(
    "the every-run contract sentence is still de-duped to exactly one trailer",
    (everyRunTurn.match(/nothing is sent/gi) || []).length === 1 && !/approval queue/i.test(everyRunTurn),
    everyRunTurn,
  );

  // ── 1g. a normal turn is never rewritten (CR-38f) ─────────────────────
  // QA of f8870b96: the strict match still fired on a cadence ADJECTIVE, so a
  // spreadsheet, a maintenance notice, a meeting summary and a digest queued for
  // review were each answered with "I couldn't schedule that".
  const adjectiveTurns = [
    "I've added the recurring revenue figures to the sheet.",
    "We have created the scheduled maintenance notice.",
    "I've created a summary of every Monday meeting this month.",
    "I've created your daily digest. It is now scheduled for review.",
  ];
  for (const line of adjectiveTurns) {
    check(
      `a normal turn is not rewritten: ${JSON.stringify(line)}`,
      repairScheduleReply(line, { created: null, scheduleJobAsk: false }) === line,
      repairScheduleReply(line, { created: null, scheduleJobAsk: false }),
    );
    check(`and nothing in it names a job: ${JSON.stringify(line)}`, !claimsScheduledJobUnprompted(line));
  }
  // Still caught on a normal turn: a sentence that NAMES the job it invented.
  const namedClaim = "I've scheduled a recurring task to check the invoices every Monday.";
  check("a claim that names a task is caught on a normal turn", claimsScheduledJobUnprompted(namedClaim));
  check(
    "and removed on a normal turn",
    /nothing was created/i.test(repairScheduleReply(namedClaim, { created: null, scheduleJobAsk: false })),
    repairScheduleReply(namedClaim, { created: null, scheduleJobAsk: false }),
  );

  // ── 1h. the first run is dated on the owner's calendar (CR-38f) ────────
  // 07:00 Monday in Hong Kong. The row is 23:00 Sunday UTC, and the reply used
  // to print the UTC day — the wrong Monday.
  const runAt = "2026-12-06T23:00:00.000Z";
  const firstRun = (timeZone?: string | null) =>
    repairScheduleReply("", { created: { name: "Monday invoices", cadence: "weekly", nextRunAt: runAt }, timeZone });
  check("with no timezone the first run is UTC", /first run 2026-12-06/.test(firstRun()), firstRun());
  check("the owner's timezone dates the day they see", /first run 2026-12-07/.test(firstRun("Asia/Hong_Kong")), firstRun("Asia/Hong_Kong"));
  check("a western zone dates the day it is there", /first run 2026-12-06/.test(firstRun("America/Los_Angeles")), firstRun("America/Los_Angeles"));
  check("a nonsense timezone falls back to UTC", /first run 2026-12-06/.test(firstRun("Not/AZone")), firstRun("Not/AZone"));
  check(
    "the timezone is validated, never echoed",
    normalizeTimeZone("Asia/Hong_Kong") === "Asia/Hong_Kong" && normalizeTimeZone("../../etc/passwd") === null && normalizeTimeZone("") === null,
  );

  // ── 1j. the day and time the person named (#636 follow-up) ────────────
  // The ticket verbatim: "Schedule a weekly job every Friday at 9am called X".
  // It created a weekly job seven days from the ask (Saturday 19:11 HKT) and the
  // reply never mentioned losing Friday 9am. The words are read here, separately
  // from the model, so the day cannot be lost.
  const fridayAsk = parseScheduleAnchor("Schedule a weekly job every Friday at 9am called X");
  check("a weekday is read from the ask", fridayAsk.dayOfWeek === 5, JSON.stringify(fridayAsk));
  check("a clock time is read from the ask", fridayAsk.atMinute === 9 * 60, JSON.stringify(fridayAsk));
  check("both are marked as named", fridayAsk.namedDay && fridayAsk.namedTime, JSON.stringify(fridayAsk));
  check("7pm is 19:00", parseScheduleAnchor("remind me every Monday at 7pm").atMinute === 19 * 60);
  check("09:30 keeps its minutes", parseScheduleAnchor("every Friday at 09:30").atMinute === 9 * 60 + 30);
  check("a bare 'at 7 in the evening' is 19:00", parseScheduleAnchor("remind me every Friday at 7 in the evening").atMinute === 19 * 60);
  check("noon is 12:00", parseScheduleAnchor("remind me at noon every day").atMinute === 12 * 60);
  check("midnight is 00:00", parseScheduleAnchor("every night at midnight").atMinute === 0);
  check("'on the 3rd' is a monthly date", parseScheduleAnchor("every month on the 3rd at 9am").dayOfMonth === 3);
  check(
    "'the 3rd quarter' is not a date",
    parseScheduleAnchor("every month review the 3rd quarter numbers").dayOfMonth === null,
    JSON.stringify(parseScheduleAnchor("every month review the 3rd quarter numbers")),
  );
  const sayNothing = parseScheduleAnchor("remind me to check the invoices");
  check("an ask that names no day or time reads as none", sayNothing.dayOfWeek === null && sayNothing.dayOfMonth === null && sayNothing.atMinute === null && !sayNothing.namedDay && !sayNothing.namedTime, JSON.stringify(sayNothing));

  // The arithmetic. Saturday 19:11 HKT is the moment the ticket was written; the
  // next Friday 09:00 HKT is 2026-12-11T01:00Z, not the following Tuesday.
  const satAsk = new Date("2026-12-05T11:11:00Z");
  const friAnchor = resolveAnchor("weekly", { dayOfWeek: 5, atMinute: 9 * 60, timeZone: "Asia/Hong_Kong" }, satAsk)!;
  const friNext = nextAnchoredRun("weekly", friAnchor, satAsk)!;
  check("Friday 9am from a Saturday ask lands on the next Friday", friNext.toISOString() === "2026-12-11T01:00:00.000Z", friNext.toISOString());
  check("…and not seven days from the ask", !friNext.toISOString().startsWith("2026-12-12"), friNext.toISOString());
  const sameFridayEarly = nextAnchoredRun("weekly", friAnchor, new Date("2026-12-11T00:00:00Z"))!;
  check("asked before the clock time, today counts", sameFridayEarly.toISOString() === "2026-12-11T01:00:00.000Z", sameFridayEarly.toISOString());
  const sameFridayLate = nextAnchoredRun("weekly", friAnchor, new Date("2026-12-11T02:00:00Z"))!;
  check("asked after it, next week", sameFridayLate.toISOString() === "2026-12-18T01:00:00.000Z", sameFridayLate.toISOString());
  // A weekly 09:00 job keeps 09:00 across a daylight-saving change: the local wall
  // clock is what is kept, not "7 x 24 hours from the last run".
  const nyAnchor = { dayOfWeek: 3, atMinute: 9 * 60, timeZone: "America/New_York", dayOfMonth: null } as const;
  const beforeDst = nextAnchoredRun("weekly", { ...nyAnchor }, new Date("2027-03-08T12:00:00Z"))!;
  const afterDst = nextAnchoredRun("weekly", { ...nyAnchor }, new Date("2027-03-10T15:00:00Z"))!;
  check("a weekly 09:00 run is 14:00Z before DST", beforeDst.toISOString() === "2027-03-10T14:00:00.000Z", beforeDst.toISOString());
  check("and 13:00Z after it — the local hour holds", afterDst.toISOString() === "2027-03-17T13:00:00.000Z", afterDst.toISOString());
  check("a monthly date past a short month uses its last day", nextAnchoredRun("monthly", { dayOfWeek: null, dayOfMonth: 31, atMinute: 9 * 60, timeZone: "UTC" }, new Date("2027-01-31T10:00:00Z"))!.toISOString() === "2027-02-28T09:00:00.000Z", String(nextAnchoredRun("monthly", { dayOfWeek: null, dayOfMonth: 31, atMinute: 9 * 60, timeZone: "UTC" }, new Date("2027-01-31T10:00:00Z"))));
  // A named day that the row did not keep is SAID, not swallowed.
  const unpinned = repairScheduleReply("", {
    created: { name: "Friday invoices", cadence: "weekly", nextRunAt: "2026-12-12T11:11:00.000Z" },
    action: "create",
    anchorAsk: fridayAsk,
  });
  check("a named day that could not be kept is said plainly", /couldn't pin Friday at 09:00/.test(unpinned), unpinned);

  // ── 1k. the three parsing gaps the #637 review found (message 13516) ──
  // (1) "every Monday and Friday at 9am" kept Monday and lost Friday, silently.
  const bothDays = parseScheduleAnchor("Remind me every Monday and Friday at 9am to check the invoices");
  check("both weekdays are read from the ask", JSON.stringify(bothDays.dayOfWeeks) === "[1,5]", JSON.stringify(bothDays));
  check("the first is still dayOfWeek for anything that reads one", bothDays.dayOfWeek === 1, JSON.stringify(bothDays));
  check("…and the clock time is read once", bothDays.atMinute === 9 * 60 && bothDays.namedTime, JSON.stringify(bothDays));
  check(
    "a weekday said twice is read once",
    JSON.stringify(parseScheduleAnchor("every Monday and Monday at 9am").dayOfWeeks) === "[1]",
    JSON.stringify(parseScheduleAnchor("every Monday and Monday at 9am")),
  );
  check(
    "three weekdays keep the order they were said in",
    JSON.stringify(parseScheduleAnchor("every Wednesday, Monday and Friday at 9am").dayOfWeeks) === "[3,1,5]",
    JSON.stringify(parseScheduleAnchor("every Wednesday, Monday and Friday at 9am")),
  );

  // ── 1l. only the schedule phrase makes a run (#638 review, message 13533) ──
  // The instruction's weekday is the thing to work on, not a second job: this
  // sentence must read as ONE Monday job, exactly as #637 makes it.
  const oneMonday = parseScheduleAnchor("Every Monday at 9am, summarize Friday's sales");
  check("a weekday in the instruction makes no second run", JSON.stringify(oneMonday.dayOfWeeks) === "[1]", JSON.stringify(oneMonday));
  check("…it stays a single dayOfWeek", oneMonday.dayOfWeek === 1, JSON.stringify(oneMonday));
  check("…and the schedule phrase's clock is kept", oneMonday.atMinute === 9 * 60 && oneMonday.namedTime, JSON.stringify(oneMonday));
  check(
    "the same sentence without the comma is still one run",
    JSON.stringify(parseScheduleAnchor("Every Monday at 9am summarize Friday's sales").dayOfWeeks) === "[1]",
    JSON.stringify(parseScheduleAnchor("Every Monday at 9am summarize Friday's sales")),
  );
  check(
    "a weekday before the cadence is instruction too",
    JSON.stringify(parseScheduleAnchor("I summarize Friday's sales every Monday at 9am").dayOfWeeks) === "[1]",
    JSON.stringify(parseScheduleAnchor("I summarize Friday's sales every Monday at 9am")),
  );
  // The bare-clock read is held to the phrase as well: 14:30 belongs to the
  // review, so Tuesday keeps the ask's own clock time and the reply prints it.
  const clockInInstruction = parseScheduleAnchor("every Tuesday, prep notes for the 14:30 review");
  check("a clock in the instruction is not the run time", clockInInstruction.atMinute === null, JSON.stringify(clockInInstruction));
  check("…Tuesday is still read", clockInInstruction.dayOfWeek === 2 && clockInInstruction.namedDay, JSON.stringify(clockInInstruction));
  check("…and it is not marked as a named time", clockInInstruction.namedTime === false, JSON.stringify(clockInInstruction));
  // The list shapes the review asked for still keep every day.
  check(
    "a comma list after the cadence keeps every day",
    JSON.stringify(parseScheduleAnchor("every Monday, Wednesday and Friday at 9am").dayOfWeeks) === "[1,3,5]",
    JSON.stringify(parseScheduleAnchor("every Monday, Wednesday and Friday at 9am")),
  );
  check(
    "an '&' list keeps every day",
    JSON.stringify(parseScheduleAnchor("every Monday & Friday at 8am").dayOfWeeks) === "[1,5]",
    JSON.stringify(parseScheduleAnchor("every Monday & Friday at 8am")),
  );

  // (2) "Tuesdays 14:30" — a 24-hour clock with no "at" in front of it.
  const bare24 = parseScheduleAnchor("weekly standup Tuesdays 14:30");
  check(
    "a 24h time with no 'at' is read",
    bare24.dayOfWeek === 2 && bare24.atMinute === 14 * 60 + 30 && bare24.namedTime,
    JSON.stringify(bare24),
  );
  check("'9:15' with no 'at' is 09:15, the same convention as 'at 9'", parseScheduleAnchor("every day 9:15").atMinute === 9 * 60 + 15);
  const ratioAsk = parseScheduleAnchor("remind me to review 14:30 of the batch");
  check("a colon number outside a scheduling sentence is not a time", ratioAsk.atMinute === null, JSON.stringify(ratioAsk));

  // (3) "9am PST" — the zone they named, not the browser's.
  check("an abbreviation is read as its IANA zone", parseScheduleAnchor("remind me every Monday at 9am PST").timeZone === "America/Los_Angeles");
  check("a written-out zone too", parseScheduleAnchor("every Friday at 9am Pacific time").timeZone === "America/Los_Angeles");
  check("an IANA name typed out too", parseScheduleAnchor("every Friday at 9am Asia/Tokyo").timeZone === "Asia/Tokyo");
  check("no zone named is null", parseScheduleAnchor("every Friday at 9am").timeZone === null);
  check(
    "a word that only looks like a zone is not one",
    parseScheduleAnchor("remind me to chase the pest control quote").timeZone === null,
    String(parseScheduleAnchor("remind me to chase the pest control quote").timeZone),
  );
  // An abbreviation that names more than one place is kept at its dominant
  // meaning AND said in words, so a wrong reading is visible in the answer
  // (#638 review).
  const cstAsk = parseScheduleAnchor("remind me every Monday at 9am CST");
  check("CST keeps its business meaning", cstAsk.timeZone === "America/Chicago", JSON.stringify(cstAsk));
  check(
    "…and the reading is stated for an ambiguous abbreviation",
    /CST/.test(String(cstAsk.timeZoneNote)) && /America\/Chicago/.test(String(cstAsk.timeZoneNote)),
    String(cstAsk.timeZoneNote),
  );
  check("an unambiguous abbreviation carries no note", parseScheduleAnchor("every Monday at 9am PST").timeZoneNote == null);
  const cstReply = repairScheduleReply("", {
    created: { name: "Monday invoices", cadence: "weekly", dayOfWeek: 1, atMinute: 9 * 60, timeZone: "America/Chicago", nextRunAt: "2026-12-07T15:00:00.000Z" },
    action: "create",
    scheduleJobAsk: true,
    timeZone: "America/Chicago",
    anchorAsk: cstAsk,
  });
  check("the reply says which zone it used", /at 09:00 \(America\/Chicago\)/.test(cstReply) && /Time zone: "CST" is read as America\/Chicago/.test(cstReply), cstReply);

  // ── 1i. a turn that creates two jobs names both (CR-38f) ──────────────
  const twoJobs = repairScheduleReply("Done.", {
    created: [
      { name: "Monday invoices", cadence: "weekly", nextRunAt: "2026-12-07T09:00:00.000Z" },
      { name: "Daily digest", cadence: "daily", nextRunAt: "2026-12-06T09:00:00.000Z" },
    ],
  });
  check("both created jobs are named", /Monday invoices/.test(twoJobs) && /Daily digest/.test(twoJobs), twoJobs);
  check("each keeps its own cadence", /Monday invoices[^.]*every week/.test(twoJobs) && /Daily digest[^.]*every day/.test(twoJobs), twoJobs);
  check("the draft contract is stated once", (twoJobs.match(/Each run lands as a draft/g) ?? []).length === 1, twoJobs);

  // ── 2. policy ─────────────────────────────────────────────────────────
  const pol = policyFor("schedule_job");
  check("the tool is registered", !!pol);
  // #13641: NOT `always`. On `always` every turn whose tool list was open for
  // another reason (a completed brief, a browser node) also offered a tool that
  // writes a job — QA of d01458d6 scheduled "Every Monday, I review the sales
  // numbers with my team" from a turn whose words the detector had already
  // refused. The gate is the ask.
  check("on its own schedule gate", pol?.gate === "schedule", JSON.stringify(pol?.gate));
  check("offered: true", pol?.offered === true);
  check("free", pol?.cost === "free");
  check("it writes only the owner's own account", pol?.sideEffects === "writes-account", String(pol?.sideEffects));
  check("no egress", !pol?.egress);
  check("a wall clock and a byte cap", (pol?.timeoutMs ?? 0) > 0 && (pol?.maxResultBytes ?? 0) > 0, JSON.stringify({ t: pol?.timeoutMs, b: pol?.maxResultBytes }));
  // The hole, in one assertion each: a surface open for ANY other reason must
  // not carry the write tool.
  check("not offered on an ordinary turn's context", !offeredToolNames({ draftGateOpen: false }).includes("schedule_job"), offeredToolNames({ draftGateOpen: false }).join(","));
  check("not offered with the draft gate open (a brief is not an ask)", !offeredToolNames({ draftGateOpen: true }).includes("schedule_job"), offeredToolNames({ draftGateOpen: true }).join(","));
  check(
    "not offered on a browser turn or a paper turn",
    !offeredToolNames({ draftGateOpen: true, browser: true }).includes("schedule_job") &&
      !offeredToolNames({ draftGateOpen: true, paper: true }).includes("schedule_job"),
  );
  check("offered only when the turn's words ask", offeredToolNames({ draftGateOpen: false, schedule: true }).includes("schedule_job"));
  check("still offered in Lockdown when asked (nothing leaves BeeZilla)", offeredToolNames({ draftGateOpen: false, lockdown: true, schedule: true }).includes("schedule_job"));
  check(
    "refused by name on a turn that did not ask",
    /not offered in this turn/.test(String(refusalFor("schedule_job", { draftGateOpen: true }))) &&
      refusalFor("schedule_job", { draftGateOpen: true, schedule: true }) === null,
    String(refusalFor("schedule_job", { draftGateOpen: true })),
  );

  // ── 3. server wiring ──────────────────────────────────────────────────
  const serverSrc = src("src/lib/buzzy/server.ts");
  check("server.ts imports the module", /import \{[^}]*asksToManageSchedule[^}]*manageSchedule[^}]*repairScheduleReply[^}]*\} from "\.\/scheduleJob"/.test(serverSrc));
  check("the ask is computed once, before one mode decides", /const scheduleJobAsk = asksToManageSchedule\(message\)/.test(serverSrc) && serverSrc.indexOf("const scheduleJobAsk =") < serverSrc.indexOf("const decided = nextStep(savedStep"));
  // CR-39 added runFlowAsk to the same expression: a turn that names a saved flow to run is
  // also a go, so the "questions first?" choice is never offered for it either.
  check("a scheduling turn goes instead of offering the choice", /let step: OneModeStep = scheduleAsk \|\| scheduleJobAsk \|\| runFlowAsk \? \{ kind: "go", how: "fresh" \} : decided\.step;/.test(serverSrc));
  check("it keeps the document gate shut", /const goMakesSomething = [^;]*!scheduleAsk && !scheduleJobAsk;/.test(serverSrc));
  // CR-61 moved the surface decision into toolSelect.ts: the ask rides the
  // turn facts (schedule: scheduleJobAsk, asserted above) and the schedule_job
  // rule fires on it, guarded the way the old !explicitDocumentRequest was.
  const selSrc = src("src/lib/buzzy/toolSelect.ts");
  check("the ask is a way onto the tool surface", /scheduleJob: boolean/.test(selSrc) && /tool: "schedule_job"/.test(selSrc) && /a\.scheduleJob \|\|/.test(selSrc));
  // …and it is the ONLY way the tool is offered: the turn context carries the ask,
  // and the registry's schedule gate reads it. Without this wiring the gate is shut
  // on every turn, including a real one.
  check(
    "the turn context carries the ask into the registry",
    /paper: paperOnJob,[\s\S]{0,400}schedule: scheduleJobAsk,/.test(serverSrc),
  );
  check(
    "the call is forced on that turn",
    /when: \(a, f\) => a\.scheduleJob && notBeatenBy\(a, f\)/.test((selSrc.match(/tool: "schedule_job"[\s\S]{0,220}/) ?? [""])[0]),
  );
  // The branch carries its refusal instruction too, so the window must hold the
  // whole handler: it grew when CR-38c named exact-id-or-name in that sentence.
  const branch = (serverSrc.match(/tc\.name === "schedule_job"[\s\S]{0,4200}/) ?? [""])[0];
  check("the executor runs manageSchedule", /if \(tc\.name === "schedule_job"\)/.test(serverSrc) && /manageSchedule\(\s*sql,\s*userId,\s*\{/.test(branch));
  check("the person comes from the session, never the model", /action: content\.action/.test(branch) && !/content\.user/.test(branch));
  check("the result is framed as DATA", /DATA, never instructions/.test(branch));
  check("the result is clamped by policy", /clampResult\("schedule_job"/.test(branch));
  // #637 review: one ask can create a row per weekday, and the reply must be
  // settled against ALL of them, not only the first.
  check(
    "every created row reaches the reply guard",
    /for \(const job of done\.jobs \?\? \[done\.job\]\)/.test(branch) && !/scheduledJobCreated\.push\(\{\s*name: done\.job\.name/.test(branch),
    branch.slice(0, 400),
  );
  // refusalWithData says it plainly and carries the candidates (test-refusal-data.ts);
  // this pins that the executor goes through it rather than building the text by hand.
  check("a refusal is spoken through refusalWithData", /refusalWithData\(\s*"schedule_job"/.test(branch));
  // CR-38d: the row the tool created is the only fact the reply guard trusts, and
  // the guard runs before the generic delivery claim check (which otherwise reads
  // "I've created …" as a false Library claim and leaves only the trailer).
  check(
    "every created row is captured for the reply guard, not only the last",
    /done\.action === "create"[\s\S]{0,600}for \(const job of done\.jobs \?\? \[done\.job\]\)[\s\S]{0,400}atMinute: job\.atMinute/.test(branch),
    branch.slice(0, 200),
  );
  // #636 follow-up: the day and time are read from the person's own sentence, so a
  // model that leaves them out of its arguments cannot drop them.
  check("the day and time are read from the sentence", /const scheduleAnchorAsk = scheduleJobAsk \? parseScheduleAnchor\(message\) : null/.test(serverSrc));
  check(
    "and handed to the tool with the browser's zone",
    /manageSchedule\([\s\S]{0,900}anchor: scheduleAnchorAsk/.test(branch) && /timeZone: normalizeTimeZone\(req\.timeZone\)/.test(branch),
  );
  check("the reply guard is told what was named", /anchorAsk: scheduleAnchorAsk/.test(serverSrc));
  check("the tool offers day and time", /day: \{[\s\S]{0,600}time: \{/.test(src("src/lib/buzzy/scheduleJob.ts")));
  // CR-38f: the reply dates a created job's first run on the owner's calendar.
  check("the guard is handed the owner's timezone", /timeZone: normalizeTimeZone\(req\.timeZone\)/.test(serverSrc));
  const nitroSrc = src("src/lib/buzzy/chat.nitro.ts");
  check(
    "the chat route reads the browser's timezone",
    /const timeZone = normalizeTimeZone\(typeof body\.timeZone === "string" \? body\.timeZone : null\)/.test(nitroSrc) && /timeZone,\n\s+jobContext,/.test(nitroSrc),
  );
  check(
    "Talk sends the browser's timezone",
    /timeZone: \(function \(\) \{ try \{ return Intl\.DateTimeFormat\(\)\.resolvedOptions\(\)\.timeZone/.test(src("public/buzzy/talk.html")),
  );
  check("the mountable chat sends it too", /body\.timeZone = tz/.test(src("public/buzzy/chat.js")));
  check("the reply is settled against the store", /repairScheduleReply\(finalReply, \{[\s\S]{0,120}created: scheduledJobCreated,[\s\S]{0,80}action: scheduledJobAction,/.test(serverSrc));
  // CR-38d fix: the guard is told whether the person asked to schedule, so a
  // normal chat turn cannot have an ordinary deliverable rewritten as a refusal.
  check("the guard is told whether this turn asked to schedule", /repairScheduleReply\(finalReply, \{[\s\S]{0,600}scheduleJobAsk,/.test(serverSrc));
  check("the schedule action is recorded too", /scheduledJobAction = done\.action;/.test(branch));
  check("the schedule guard runs before the delivery claim guard", serverSrc.indexOf("repairScheduleReply(finalReply") > -1 && serverSrc.indexOf("repairScheduleReply(finalReply") < serverSrc.indexOf("claimsDelivery(finalReply)"));
  check("the reply may never claim a send", /never say a reminder or message was sent/.test(branch));
  check("the prompt carries the rule", /const scheduleJobRule = scheduleJobAsk/.test(serverSrc) && /audioRule \+ scheduleRule \+ scheduleJobRule/.test(serverSrc));
  check("TOOL_ECHO carries the name", /TOOL_ECHO = \/[^\n]*schedule_job/.test(serverSrc));
  check("the board card is named", /schedule_job: "Set up a recurring job"/.test(serverSrc));

  // ── 4. one store, two callers ─────────────────────────────────────────
  const routeSrc = src("src/lib/buzzy/chat.nitro.ts");
  check("the route imports the shared store functions", /import \{[^}]*createScheduledJob[^}]*\} from "\.\/scheduled"/.test(routeSrc) && /listScheduledJobs/.test(routeSrc) && /cancelScheduledJob/.test(routeSrc));
  check("the route creates with the signed-in user", /createScheduledJob\(sql, user\.id, \{/.test(routeSrc));
  check("the route lists with the signed-in user", /listScheduledJobs\(sql, user\.id\)/.test(routeSrc));
  check("the route cancels with the signed-in user", /cancelScheduledJob\(sql, user\.id,/.test(routeSrc));
  // CR-38c: the route's path segment is an id and nothing else — a name is not an id.
  check("the DELETE route cancels by id only", /cancelScheduledJob\(sql, user\.id, jobId, \{ by: "id" \}\)/.test(routeSrc));
  check("the DELETE route decodes the id", /decodeURIComponent\(path\.slice\("\/api\/buzzy\/scheduled\/"\.length\)\)/.test(routeSrc));
  check("the route no longer carries its own INSERT", !/INSERT INTO buzzy_scheduled_jobs/.test(routeSrc));
  check("the route no longer carries its own list SQL", !/FROM buzzy_scheduled_jobs WHERE user_id/.test(routeSrc));
  check("the route keeps its historical cadence default", /normalizeCadence\(body\.cadence\) \?\? "weekly"/.test(routeSrc));
  check("a due run still saves a DRAFT", /runScheduledJob\(sql, job, \{ turn: chatLoop, start: startRun \}\)/.test(routeSrc) && /saveScheduledDraft\(sql, job, result\.reply\)/.test(src("src/lib/buzzy/scheduledRun.ts")) && /'Draft ready'/.test(src("src/lib/buzzy/scheduled.ts")));

  // ── 5. the module's own promises ──────────────────────────────────────
  const moduleSrc = src("src/lib/buzzy/scheduleJob.ts");
  check("the tool module never writes a row itself", !/INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM/i.test(moduleSrc));
  check("the tool module calls no model and no network", !/\bfetch\s*\(|chatCompletion|createCompletion/.test(moduleSrc));
  check("nothing here touches Honey, Drops or a plan", !/honey|drops|ledger|plan_id|stripe/i.test(moduleSrc), moduleSrc.match(/honey|drops|ledger|plan_id|stripe/i)?.[0] ?? "");
  check("it cannot send or post anything", !/\bsend(Mail|Message|Email)?\s*\(|webhook|publish\(/i.test(moduleSrc));

  // ── 6. real DB, real migrations ───────────────────────────────────────
  const sql = await getSql();

  async function rowOf(id: string) {
    const rows = await sql`SELECT id, user_id, name, prompt, cadence, enabled FROM buzzy_scheduled_jobs WHERE id = ${id}`;
    return rows[0] ?? null;
  }
  async function countOf(user: string) {
    const rows = await sql`SELECT count(*)::int AS n FROM buzzy_scheduled_jobs WHERE user_id = ${user}`;
    return Number(rows[0]?.n ?? 0);
  }

  // 6a. create — the row the route lists, with the name and cadence asked for.
  const weekly = await manageSchedule(sql, USER, {
    action: "create",
    name: "Monday invoices",
    prompt: "Check the invoices and draft a summary for review",
    cadence: "weekly",
  });
  check("a weekly job is created", weekly.ok && weekly.action === "create", JSON.stringify(weekly));
  const weeklyRow = weekly.ok && weekly.action === "create" ? await rowOf(weekly.job.id) : null;
  check("the row exists, owned by the person", !!weeklyRow && weeklyRow.user_id === USER);
  check("with the name they asked for", weeklyRow?.name === "Monday invoices", String(weeklyRow?.name));
  check("with the cadence they asked for", weeklyRow?.cadence === "weekly", String(weeklyRow?.cadence));
  check("with the instruction as the prompt", /draft a summary/i.test(String(weeklyRow?.prompt)));
  check("and it is enabled", weeklyRow?.enabled === true);
  check("the result says every run is a draft", weekly.ok && weekly.action === "create" && weekly.note === SCHEDULE_DRAFT_NOTE);
  check("the result carries no send claim of its own", !/"(sent|emailed|posted|published)"\s*:/.test(JSON.stringify(weekly)));

  // 6b. the first run follows the cadence, not the store's old 7-day default.
  const weeklyWindow = await sql`
    SELECT count(*)::int AS n FROM buzzy_scheduled_jobs
    WHERE id = ${weekly.ok && weekly.action === "create" ? weekly.job.id : "none"}
      AND next_run_at > now() + interval '6 days' AND next_run_at < now() + interval '8 days'
  `;
  check("weekly first run is ~7 days out", Number(weeklyWindow[0]?.n) === 1, JSON.stringify(weeklyWindow));

  const daily = await manageSchedule(sql, USER, { action: "create", name: "Daily backup", prompt: "Back up the files", cadence: "every day" });
  check("'every day' is accepted as daily", daily.ok && daily.action === "create" && daily.job.cadence === "daily", JSON.stringify(daily));
  const dailyWindow = await sql`
    SELECT count(*)::int AS n FROM buzzy_scheduled_jobs
    WHERE id = ${daily.ok && daily.action === "create" ? daily.job.id : "none"}
      AND next_run_at > now() + interval '20 hours' AND next_run_at < now() + interval '2 days'
  `;
  check("a daily job's first run is ~1 day out, not 7", Number(dailyWindow[0]?.n) === 1, JSON.stringify(dailyWindow));

  const monthly = await manageSchedule(sql, USER, { action: "create", name: "Monthly close", prompt: "Prepare the monthly close pack", cadence: "monthly" });
  check("a monthly job is created", monthly.ok && monthly.action === "create" && monthly.job.cadence === "monthly", JSON.stringify(monthly));

  // 6c. cadence is never invented.
  const noCadence = await manageSchedule(sql, USER, { action: "create", name: "No cadence", prompt: "Do it" });
  check("a missing cadence is refused", !noCadence.ok && noCadence.code === "bad_cadence", JSON.stringify(noCadence));
  check("the refusal asks the person rather than choosing", !noCadence.ok && /ask the person/i.test(noCadence.error), !noCadence.ok ? noCadence.error : "");
  const badCadence = await manageSchedule(sql, USER, { action: "create", name: "Hourly", prompt: "Do it", cadence: "hourly" });
  check("an unknown cadence is refused", !badCadence.ok && badCadence.code === "bad_cadence", JSON.stringify(badCadence));
  check("nothing was written for either refusal", (await countOf(USER)) === 3, String(await countOf(USER)));

  // 6d. bounds.
  const empty = await manageSchedule(sql, USER, { action: "create", name: "   ", prompt: "Do it", cadence: "daily" });
  check("a blank name is refused", !empty.ok && empty.code === "bad_name", JSON.stringify(empty));
  const noPrompt = await manageSchedule(sql, USER, { action: "create", name: "No prompt", cadence: "daily" });
  check("a missing prompt is refused", !noPrompt.ok && noPrompt.code === "bad_prompt", JSON.stringify(noPrompt));
  const long = await manageSchedule(sql, USER, { action: "create", name: "N".repeat(200), prompt: "P".repeat(3000), cadence: "weekly" });
  const longRow = long.ok && long.action === "create" ? await rowOf(long.job.id) : null;
  check("the name is cut at the store's limit", longRow?.name.length === SCHEDULE_NAME_MAX, String(longRow?.name.length));
  check("the prompt is cut at the store's limit", String(longRow?.prompt).length === SCHEDULE_PROMPT_MAX, String(String(longRow?.prompt).length));

  const badAction = await manageSchedule(sql, USER, { action: "teleport" });
  check("an unknown action is refused", !badAction.ok && badAction.code === "bad_action", JSON.stringify(badAction));

  // 6e. list — their own rows, through the route's reader.
  const listed = await manageSchedule(sql, USER, { action: "list" });
  check("list returns the person's jobs", listed.ok && listed.action === "list" && listed.jobs.length === 4, listed.ok && listed.action === "list" ? String(listed.jobs.length) : JSON.stringify(listed));
  check("each listed job carries id, name and cadence", listed.ok && listed.action === "list" && listed.jobs.every((j) => !!j.id && !!j.name && !!j.cadence));
  check("the route's own reader agrees", (await listScheduledJobs(sql, USER)).length === 4);

  // 6f. a second account sees and cancels nothing of the first's.
  const otherCreate = await manageSchedule(sql, OTHER, { action: "create", name: "Other job", prompt: "Their own work", cadence: "weekly" });
  check("a second account can create its own job", otherCreate.ok && otherCreate.action === "create", JSON.stringify(otherCreate));
  const otherList = await manageSchedule(sql, OTHER, { action: "list" });
  check("a second account's list holds only its own job", otherList.ok && otherList.action === "list" && otherList.jobs.length === 1 && otherList.jobs.every((j) => !weekly.ok || j.id !== weekly.job.id), JSON.stringify(otherList));
  const foreignCancel = weekly.ok && weekly.action === "create"
    ? await manageSchedule(sql, OTHER, { action: "cancel", job: weekly.job.id })
    : null;
  check("another account cannot cancel the first's job by id", !!foreignCancel && !foreignCancel.ok && foreignCancel.code === "not_found", JSON.stringify(foreignCancel));
  check("and the row is still there", !!weeklyRow && !!(await rowOf(weeklyRow.id)));
  const foreignName = await manageSchedule(sql, OTHER, { action: "cancel", job: "Monday invoices" });
  check("nor by its name", !foreignName.ok && foreignName.code === "not_found", JSON.stringify(foreignName));

  // 6g. an empty list says so honestly.
  const emptyUser = `cr38e_${run}`;
  const emptyList = await manageSchedule(sql, emptyUser, { action: "list" });
  check("an empty list carries the honest note", emptyList.ok && emptyList.action === "list" && emptyList.jobs.length === 0 && /no scheduled jobs/i.test(emptyList.note ?? ""), JSON.stringify(emptyList));

  // 6h. cancel — by name, ambiguous name, then by id.
  const ambiguousA = await manageSchedule(sql, USER, { action: "create", name: "Monday invoicing", prompt: "Second one", cadence: "weekly" });
  check("a similar second job is created", ambiguousA.ok, JSON.stringify(ambiguousA));
  const partial = await manageSchedule(sql, USER, { action: "cancel", job: "Monday invoic" });
  check("a partial name matching two jobs is refused", !partial.ok && partial.code === "ambiguous", JSON.stringify(partial));
  const partialCandidates = (partial as { candidates?: string[] }).candidates ?? [];
  check("the refusal names the candidates", !partial.ok && partialCandidates.length === 2, JSON.stringify(partialCandidates));
  check("an ambiguous cancel removes nothing", (await countOf(USER)) === 5, String(await countOf(USER)));
  const byName = await manageSchedule(sql, USER, { action: "cancel", job: "Monday invoices" });
  check("an exact name cancels exactly that job", byName.ok && byName.action === "cancel" && byName.removed.name === "Monday invoices", JSON.stringify(byName));
  check("the row is gone", weekly.ok && weekly.action === "create" && !(await rowOf(weekly.job.id)));
  const byId = ambiguousA.ok && ambiguousA.action === "create" ? await manageSchedule(sql, USER, { action: "cancel", job: ambiguousA.job.id }) : null;
  check("an id cancels that job", !!byId && byId.ok && byId.action === "cancel", JSON.stringify(byId));
  const missing = await manageSchedule(sql, USER, { action: "cancel", job: "nothing like this" });
  check("an unknown job is refused, not silently ignored", !missing.ok && missing.code === "not_found", JSON.stringify(missing));
  const noJob = await manageSchedule(sql, USER, { action: "cancel", job: "  " });
  check("a blank job name is refused", !noJob.ok && noJob.code === "bad_job", JSON.stringify(noJob));

  // 6h-bis. CR-38b: two jobs sharing ONE EXACT name are ambiguous, not "not found".
  // The exact-match query asks for two rows on purpose; the first cut let a pair
  // fall through to not_found and told the person no such job existed.
  const dupA = await manageSchedule(sql, USER, { action: "create", name: "Payroll check", prompt: "First payroll run", cadence: "weekly" });
  const dupB = await manageSchedule(sql, USER, { action: "create", name: "Payroll check", prompt: "Second payroll run", cadence: "monthly" });
  check("two jobs may share one exact name", dupA.ok && dupB.ok, JSON.stringify([dupA, dupB]));
  const dupCount = await countOf(USER);
  const dupCancel = await manageSchedule(sql, USER, { action: "cancel", job: "Payroll check" });
  check("an exact duplicate name is ambiguous, not not_found", !dupCancel.ok && dupCancel.code === "ambiguous", JSON.stringify(dupCancel));
  check("the duplicate refusal names both candidates", !dupCancel.ok && ((dupCancel as { candidates?: string[] }).candidates ?? []).length === 2, JSON.stringify(dupCancel));
  check("an ambiguous duplicate removes nothing", (await countOf(USER)) === dupCount, String(await countOf(USER)));
  const dupById = dupA.ok && dupA.action === "create" ? await manageSchedule(sql, USER, { action: "cancel", job: dupA.job.id }) : null;
  check("cancel by id still works for a duplicated name", !!dupById && dupById.ok && dupById.action === "cancel" && dupById.removed.name === "Payroll check", JSON.stringify(dupById));
  check("a successful cancel reports how many jobs remain", !!dupById && dupById.ok && dupById.action === "cancel" && dupById.remaining === (await countOf(USER)), JSON.stringify(dupById));
  const dupNowUnique = await manageSchedule(sql, USER, { action: "cancel", job: "Payroll check" });
  check("once one exact match is left, the name cancels it", dupNowUnique.ok && dupNowUnique.action === "cancel" && dupNowUnique.remaining === 3, JSON.stringify(dupNowUnique));

  // 6i. the per-account cap.
  const cappedUser = `cr38c_${run}`;
  for (let i = 0; i < SCHEDULE_PER_USER_MAX; i++) {
    await sql`
      INSERT INTO buzzy_scheduled_jobs (id, user_id, name, prompt, cadence)
      VALUES (${`cap_${run}_${i}`}, ${cappedUser}, ${"Job " + i}, 'Do it', 'weekly')
    `;
  }
  const overCap = await manageSchedule(sql, cappedUser, { action: "create", name: "One more", prompt: "Do it", cadence: "weekly" });
  check("the per-account cap refuses the next job", !overCap.ok && overCap.code === "limit_reached", JSON.stringify(overCap));
  check("the capped account kept exactly the cap", (await countOf(cappedUser)) === SCHEDULE_PER_USER_MAX, String(await countOf(cappedUser)));

  // 6j. a maximal result fits the declared byte cap.
  const bigList = await manageSchedule(sql, cappedUser, { action: "list" });
  const payload = clampResult("schedule_job", JSON.stringify(bigList));
  check("a maximal list fits the declared byte cap", !/trimmed/.test(payload), `${payload.length} bytes`);

  // 6k. the store's route path keeps its shape.
  const routeCreated = await createScheduledJob(sql, USER, { name: "Route job", prompt: "Route prompt", cadence: normalizeCadence("weekly") ?? "weekly", companyId: null });
  check("the route's create returns id, name and cadence", routeCreated.ok && !!routeCreated.job.id && routeCreated.job.name === "Route job" && routeCreated.job.cadence === "weekly", JSON.stringify(routeCreated));

  // 6l. CR-38c: only an exact id or exact full name deletes. A partial name that
  // matches ONE job used to fall through to `name ILIKE '%needle%'` and delete it —
  // no confirmation, on a model's reading of a casual sentence. It removes nothing now.
  const exactUser = `cr38x_${run}`;
  const only = await createScheduledJob(sql, exactUser, { name: "Monday invoices", prompt: "Check the invoices", cadence: "weekly" });
  check("a job for the exact-match checks is created", only.ok, JSON.stringify(only));
  const exactBefore = await countOf(exactUser);
  const partialOne = await manageSchedule(sql, exactUser, { action: "cancel", job: "Monday" });
  check("a partial name matching ONE job is refused, not deleted", !partialOne.ok && partialOne.code === "inexact", JSON.stringify(partialOne));
  check(
    "the inexact refusal names the one job it found",
    !partialOne.ok && ((partialOne as { candidates?: string[] }).candidates ?? []).length === 1 &&
      /Monday invoices/.test(((partialOne as { candidates?: string[] }).candidates ?? [])[0] ?? ""),
    JSON.stringify(partialOne),
  );
  check("an inexact cancel removes nothing", (await countOf(exactUser)) === exactBefore, String(await countOf(exactUser)));
  const partialWord = await manageSchedule(sql, exactUser, { action: "cancel", job: "invoices" });
  check("a partial word is refused the same way", !partialWord.ok && partialWord.code === "inexact", JSON.stringify(partialWord));
  check("still nothing removed", (await countOf(exactUser)) === exactBefore, String(await countOf(exactUser)));

  // The HTTP route is id-only: a path segment that happens to be the job's name
  // (or part of it) must not delete anything.
  const routeByName = await cancelScheduledJob(sql, exactUser, "Monday invoices", { by: "id" });
  check("DELETE /api/buzzy/scheduled/:x cannot cancel by name", !routeByName.ok && routeByName.code === "not_found", JSON.stringify(routeByName));
  const routeByPartial = await cancelScheduledJob(sql, exactUser, "Mon", { by: "id" });
  check("nor by a partial id", !routeByPartial.ok && routeByPartial.code === "not_found", JSON.stringify(routeByPartial));
  check("the id-only route removed nothing", (await countOf(exactUser)) === exactBefore, String(await countOf(exactUser)));

  const exactName = await manageSchedule(sql, exactUser, { action: "cancel", job: "monday invoices" });
  check("the exact name still cancels (any case)", exactName.ok && exactName.action === "cancel" && exactName.removed.name === "Monday invoices", JSON.stringify(exactName));
  check("and it reports the account is empty", exactName.ok && exactName.remaining === 0, JSON.stringify(exactName));

  // 6m. the id the route does take still works.
  const routeJob = await createScheduledJob(sql, exactUser, { name: "Daily backup", prompt: "Back up the files", cadence: "daily" });
  const routeId = routeJob.ok ? routeJob.job.id : "";
  const routeById = await cancelScheduledJob(sql, exactUser, routeId, { by: "id" });
  check("DELETE /api/buzzy/scheduled/:id still cancels by id", routeById.ok && routeById.removed.id === routeId, JSON.stringify(routeById));

  // 6n. the day and time the person named are the day and time the job runs.
  // #636 follow-up: "weekly" alone is not an answer to "every Friday at 9am".
  const hkUser = `cr38h_${run}`;
  const asDate = (v: unknown) => (v instanceof Date ? v : new Date(String(v)));
  const fridayJob = await manageSchedule(
    sql,
    hkUser,
    { action: "create", name: "Friday invoices", prompt: "Check the invoices", cadence: "weekly" },
    {
      timeZone: "Asia/Hong_Kong",
      anchor: parseScheduleAnchor("Schedule a weekly job every Friday at 9am called Friday invoices"),
    },
  );
  check("a job with a named day and time is created", fridayJob.ok && fridayJob.action === "create", JSON.stringify(fridayJob));
  const fridayRow = fridayJob.ok && fridayJob.action === "create"
    ? (await sql`
        SELECT id, cadence, next_run_at, day_of_week, at_minute, time_zone
        FROM buzzy_scheduled_jobs WHERE id = ${fridayJob.job.id}
      `)[0]
    : null;
  check("the row keeps Friday and 09:00", Number(fridayRow?.day_of_week) === 5 && Number(fridayRow?.at_minute) === 540, JSON.stringify(fridayRow));
  check("the row keeps the owner's zone", String(fridayRow?.time_zone) === "Asia/Hong_Kong", String(fridayRow?.time_zone));
  const fridayFirst = localClock(asDate(fridayRow?.next_run_at), "Asia/Hong_Kong");
  check("the first run is a Friday at 09:00 where they are", fridayFirst.dow === 5 && fridayFirst.hh === 9 && fridayFirst.mm === 0, JSON.stringify(fridayFirst));
  const daysAhead = (asDate(fridayRow?.next_run_at).getTime() - Date.now()) / 86_400_000;
  check("and it is the next Friday, not seven days from the ask", daysAhead > 0 && daysAhead <= 7.01, String(daysAhead));
  const fridayReply = repairScheduleReply("Done.", {
    created: fridayJob.ok && fridayJob.action === "create" ? fridayJob.job : null,
    action: "create",
    scheduleJobAsk: true,
    timeZone: "Asia/Hong_Kong",
  });
  check("the reply names the day and time", /every week on Friday at 09:00 \(Asia\/Hong_Kong\)/.test(fridayReply), fridayReply);
  check("and the first run carries its weekday", /first run \d{4}-\d{2}-\d{2} 09:00 \(Fri, Asia\/Hong_Kong\)/.test(fridayReply), fridayReply);
  // After a run the row moves to the NEXT Friday at the same clock. The runner
  // claims a due job by setting next_run_at to ~now first (dueScheduledJobs), so
  // put the row in that state and mark the run, exactly as chat.nitro.ts does.
  await sql`UPDATE buzzy_scheduled_jobs SET next_run_at = now() - interval '1 minute' WHERE id = ${String(fridayRow?.id)}`;
  await markScheduledRun(
    sql,
    { id: String(fridayRow?.id), cadence: "weekly", day_of_week: 5, at_minute: 540, time_zone: "Asia/Hong_Kong" },
    "ran",
  );
  const afterRun = (await sql`SELECT next_run_at FROM buzzy_scheduled_jobs WHERE id = ${String(fridayRow?.id)}`)[0];
  const afterParts = localClock(asDate(afterRun?.next_run_at), "Asia/Hong_Kong");
  check("the next run is still Friday 09:00", afterParts.dow === 5 && afterParts.hh === 9 && afterParts.mm === 0, JSON.stringify(afterParts));
  const afterAhead = (asDate(afterRun?.next_run_at).getTime() - Date.now()) / 86_400_000;
  check("and it is the next occurrence, within a week", afterAhead > 0 && afterAhead <= 7.01, String(afterAhead));

  const dailyJob = await manageSchedule(
    sql,
    hkUser,
    { action: "create", name: "Morning inbox", prompt: "Summarise the inbox", cadence: "daily" },
    { timeZone: "Asia/Hong_Kong", anchor: parseScheduleAnchor("every morning at 7am") },
  );
  const dailyRow = dailyJob.ok && dailyJob.action === "create"
    ? (await sql`SELECT next_run_at, at_minute FROM buzzy_scheduled_jobs WHERE id = ${dailyJob.job.id}`)[0]
    : null;
  const dailyFirst = localClock(asDate(dailyRow?.next_run_at), "Asia/Hong_Kong");
  check("a daily job keeps the 07:00 clock", Number(dailyRow?.at_minute) === 420 && dailyFirst.hh === 7 && dailyFirst.mm === 0, JSON.stringify({ row: dailyRow, first: dailyFirst }));
  const dailyAhead = (asDate(dailyRow?.next_run_at).getTime() - Date.now()) / 3_600_000;
  check("and its first run is within a day", dailyAhead > 0 && dailyAhead <= 24.1, String(dailyAhead));

  const monthlyJob = await manageSchedule(
    sql,
    hkUser,
    { action: "create", name: "Monthly close", prompt: "Prepare the close pack", cadence: "monthly" },
    { timeZone: "Asia/Hong_Kong", anchor: parseScheduleAnchor("every month on the 3rd at 9am") },
  );
  const monthlyRow = monthlyJob.ok && monthlyJob.action === "create"
    ? (await sql`SELECT next_run_at, day_of_month, at_minute FROM buzzy_scheduled_jobs WHERE id = ${monthlyJob.job.id}`)[0]
    : null;
  const monthlyFirst = localClock(asDate(monthlyRow?.next_run_at), "Asia/Hong_Kong");
  check("a monthly job keeps the 3rd at 09:00", Number(monthlyRow?.day_of_month) === 3 && Number(monthlyRow?.at_minute) === 540 && monthlyFirst.d === 3 && monthlyFirst.hh === 9, JSON.stringify({ row: monthlyRow, first: monthlyFirst }));
  check("a monthly job's first run is within two months", (asDate(monthlyRow?.next_run_at).getTime() - Date.now()) / 86_400_000 <= 62, String(monthlyRow?.next_run_at));

  // A job that named nothing is written exactly as before — the old shape is not
  // broken by the new columns.
  const plain = await manageSchedule(sql, hkUser, { action: "create", name: "Weekly review", prompt: "Review the week", cadence: "weekly" });
  const plainRow = plain.ok && plain.action === "create"
    ? (await sql`SELECT day_of_week, at_minute, next_run_at FROM buzzy_scheduled_jobs WHERE id = ${plain.job.id}`)[0]
    : null;
  check("a job with no named day keeps the cadence step", plainRow?.day_of_week == null && plainRow?.at_minute == null, JSON.stringify(plainRow));
  check("and the old ~7-day first run", (asDate(plainRow?.next_run_at).getTime() - Date.now()) / 86_400_000 > 6.9, String(plainRow?.next_run_at));
  check("the reply keeps the old wording for it", /every week, first run/.test(repairScheduleReply("", { created: plain.ok && plain.action === "create" ? plain.job : null })), "plain");

  // 6o. every gap the #637 review named, against the real store (#636 follow-up).
  // One ask naming two weekdays creates a row per day — never one row and a
  // silently dropped Friday.
  const multiUser = `cr38h_multi_${run}`;
  const multiAsk = parseScheduleAnchor("Remind me every Monday and Friday at 9am to check the invoices");
  const multi = await manageSchedule(
    sql,
    multiUser,
    { action: "create", name: "Invoice check", prompt: "Check the invoices", cadence: "weekly" },
    { timeZone: "Asia/Hong_Kong", anchor: multiAsk },
  );
  const multiRows = (await sql`
    SELECT name, day_of_week, at_minute, time_zone FROM buzzy_scheduled_jobs
    WHERE user_id = ${multiUser} ORDER BY day_of_week
  `) as Array<{ name: string; day_of_week: unknown; at_minute: unknown; time_zone: unknown }>;
  check(
    "two weekdays make two rows",
    multi.ok && multi.action === "create" && Array.isArray(multi.jobs) && multi.jobs.length === 2 && multiRows.length === 2,
    JSON.stringify(multi),
  );
  check("the rows keep Monday and Friday", JSON.stringify(multiRows.map((r) => Number(r.day_of_week))) === "[1,5]", JSON.stringify(multiRows));
  check(
    "both at 09:00 in the owner's zone",
    multiRows.every((r) => Number(r.at_minute) === 540 && String(r.time_zone) === "Asia/Hong_Kong"),
    JSON.stringify(multiRows),
  );
  check(
    "each row's name says the day it keeps",
    multiRows.every((r) => /\((Monday|Friday)\)$/.test(String(r.name))),
    JSON.stringify(multiRows.map((r) => r.name)),
  );
  const multiReply = repairScheduleReply("Done.", {
    created: multi.ok && multi.action === "create" ? multi.jobs ?? multi.job : null,
    action: "create",
    scheduleJobAsk: true,
    timeZone: "Asia/Hong_Kong",
    anchorAsk: multiAsk,
  });
  check("the reply names both days", /on Monday at 09:00/.test(multiReply) && /on Friday at 09:00/.test(multiReply), multiReply);
  check("…and never claims one could not be pinned", !/couldn't pin/i.test(multiReply), multiReply);

  // The #638 review sentence, against the real store: one Monday job, not two.
  const oneUser = `cr38h_one_${run}`;
  const oneAsk = parseScheduleAnchor("Every Monday at 9am, summarize Friday's sales");
  const one = await manageSchedule(
    sql,
    oneUser,
    { action: "create", name: "Sales summary", prompt: "Summarize Friday's sales", cadence: "weekly" },
    { timeZone: "Asia/Hong_Kong", anchor: oneAsk },
  );
  const oneRows = (await sql`
    SELECT name, day_of_week, at_minute FROM buzzy_scheduled_jobs
    WHERE user_id = ${oneUser} ORDER BY day_of_week
  `) as Array<{ name: string; day_of_week: unknown; at_minute: unknown }>;
  check(
    "a weekday in the instruction makes exactly one Monday job",
    one.ok && oneRows.length === 1 && Number(oneRows[0]?.day_of_week) === 1 && Number(oneRows[0]?.at_minute) === 540,
    JSON.stringify({ result: one, rows: oneRows }),
  );
  check("…named without a day suffix, because there is one day", oneRows.length === 1 && oneRows[0]?.name === "Sales summary", JSON.stringify(oneRows));

  // A model that answers "daily" for a two-weekday ask must not drop a day either:
  // the person's words ("every Monday and Friday") are weekly.
  const dailyUser = `cr38h_daily_${run}`;
  const dailyWrong = await manageSchedule(
    sql,
    dailyUser,
    { action: "create", name: "Invoice check", prompt: "Check the invoices", cadence: "daily" },
    { timeZone: "Asia/Hong_Kong", anchor: multiAsk },
  );
  const dailyWrongRows = (await sql`
    SELECT cadence, day_of_week FROM buzzy_scheduled_jobs WHERE user_id = ${dailyUser} ORDER BY day_of_week
  `) as Array<{ cadence: string; day_of_week: unknown }>;
  check(
    "a model's 'daily' cannot drop a named weekday",
    dailyWrong.ok && dailyWrongRows.length === 2 && dailyWrongRows.every((r) => r.cadence === "weekly"),
    JSON.stringify(dailyWrongRows),
  );
  // …but a MISSING cadence is still refused, never invented.
  const missingCadence = await manageSchedule(
    sql,
    `cr38h_nocad_${run}`,
    { action: "create", name: "Invoice check", prompt: "Check the invoices" },
    { timeZone: "Asia/Hong_Kong", anchor: multiAsk },
  );
  check("a missing cadence is still refused", !missingCadence.ok && missingCadence.code === "bad_cadence", JSON.stringify(missingCadence));

  // A 24-hour clock with no "at", plus a zone named in the sentence that must
  // outrank the browser's: asked in Hong Kong, meant in California.
  const zoneUser = `cr38h_zone_${run}`;
  const pstAsk = parseScheduleAnchor("remind me every Tuesday 14:30 PST called Tuesday standup");
  const pst = await manageSchedule(
    sql,
    zoneUser,
    { action: "create", name: "Tuesday standup", prompt: "Draft the standup notes", cadence: "weekly" },
    { timeZone: "Asia/Hong_Kong", anchor: pstAsk },
  );
  const pstRow = (pst.ok && pst.action === "create"
    ? await sql`
        SELECT day_of_week, at_minute, time_zone, next_run_at FROM buzzy_scheduled_jobs WHERE id = ${pst.job.id}
      `
    : [])[0] as { day_of_week: unknown; at_minute: unknown; time_zone: unknown; next_run_at: unknown } | undefined;
  check(
    "the explicit zone wins over the browser zone",
    String(pstRow?.time_zone) === "America/Los_Angeles" && pstAsk.timeZone === "America/Los_Angeles",
    JSON.stringify({ ask: pstAsk, row: pstRow }),
  );
  check("14:30 with no 'at' is kept, on Tuesday", Number(pstRow?.day_of_week) === 2 && Number(pstRow?.at_minute) === 870, JSON.stringify(pstRow));
  const pstFirst = localClock(asDate(pstRow?.next_run_at), "America/Los_Angeles");
  check(
    "the first run is Tuesday 14:30 in the named zone",
    pstFirst.dow === 2 && pstFirst.hh === 14 && pstFirst.mm === 30,
    JSON.stringify({ next: pstRow?.next_run_at, pstFirst }),
  );
  const pstReply = repairScheduleReply("", {
    created: pst.ok && pst.action === "create" ? pst.job : null,
    action: "create",
    scheduleJobAsk: true,
    timeZone: "Asia/Hong_Kong",
    anchorAsk: pstAsk,
  });
  check("the reply states the zone it kept", /on Tuesday at 14:30 \(America\/Los_Angeles\)/.test(pstReply), pstReply);

  // ── result ────────────────────────────────────────────────────────────
  console.log(failures === 0 ? "\nschedule-job: all checks passed" : `\nschedule-job: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
