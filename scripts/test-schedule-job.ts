/**
 * CR-38 — create, list and cancel a scheduled job from Talk.
 *
 * What this proves, in the order the brief asked for it:
 *   1. the ask detector fires on a clear request to remind/schedule ("remind me
 *      every Monday to check invoices", "draft the weekly update every Friday",
 *      "run this every morning"), on list and cancel asks, and stays quiet on a
 *      recall question ("remind me what we decided…"), on a bare "forget it",
 *      and on ordinary chat;
 *   2. policy: registered on the always gate, offered on an ordinary turn's
 *      context, free, writes only the person's own account, no egress, kept in
 *      Lockdown, with a wall clock and a byte cap;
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
 *      the candidates; the name and prompt bounds hold; the per-account cap holds;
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
  manageSchedule,
} from "@/lib/buzzy/scheduleJob";
import {
  SCHEDULE_NAME_MAX,
  SCHEDULE_PER_USER_MAX,
  SCHEDULE_PROMPT_MAX,
  createScheduledJob,
  listScheduledJobs,
  normalizeCadence,
  normalizeScheduleName,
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
    "stop reminding me",
    "delete the daily backup job",
    "set up a weekly reminder to check invoices",
    "remind me every Monday to check invoices",
    "put the invoices on a weekly schedule",
  ];
  for (const m of asks) check(`ask: ${JSON.stringify(m)}`, asksToManageSchedule(m));

  const notAsks = [
    "remind me what we decided about the cafe lease",
    "remind me what we decided about the lease",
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
    "hello",
    "",
    // CR-38 regression: a cadence ADJECTIVE on a document is not a schedule.
    // Each of these used to open `schedule_job` and close the document gate.
    "Write my weekly report for the board",
    "Draft the monthly invoice summary",
    "Create a weekly meal plan",
    "Prepare the weekly status update for Monday standup",
    // A generic calendar question is not a request for the job list.
    "What's on my schedule this week?",
    // A board/document delete is not a job cancel: an interval or a bare
    // weekday must not make a delete a schedule operation.
    "Remove the daily standup card from the board",
    "Delete the Monday slide",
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

  // ── 2. policy ─────────────────────────────────────────────────────────
  const pol = policyFor("schedule_job");
  check("the tool is registered", !!pol);
  check("on the always gate (the surface rule is server-side)", pol?.gate === "always", JSON.stringify(pol?.gate));
  check("offered: true", pol?.offered === true);
  check("free", pol?.cost === "free");
  check("it writes only the owner's own account", pol?.sideEffects === "writes-account", String(pol?.sideEffects));
  check("no egress", !pol?.egress);
  check("a wall clock and a byte cap", (pol?.timeoutMs ?? 0) > 0 && (pol?.maxResultBytes ?? 0) > 0, JSON.stringify({ t: pol?.timeoutMs, b: pol?.maxResultBytes }));
  check("offered on an ordinary turn's context", offeredToolNames({ draftGateOpen: false }).includes("schedule_job"));
  check("still offered in Lockdown (nothing leaves BeeZilla)", offeredToolNames({ draftGateOpen: false, lockdown: true }).includes("schedule_job"));
  check("never withheld, so there is no refusal to explain", !pol?.withheldReason && refusalFor("schedule_job", { draftGateOpen: false }) === null);

  // ── 3. server wiring ──────────────────────────────────────────────────
  const serverSrc = src("src/lib/buzzy/server.ts");
  check("server.ts imports the module", /import \{ asksToManageSchedule, manageSchedule \} from "\.\/scheduleJob"/.test(serverSrc));
  check("the ask is computed once, before one mode decides", /const scheduleJobAsk = asksToManageSchedule\(message\)/.test(serverSrc) && serverSrc.indexOf("const scheduleJobAsk =") < serverSrc.indexOf("const decided = nextStep(savedStep"));
  // CR-39 added runFlowAsk to the same expression: a turn that names a saved flow to run is
  // also a go, so the "questions first?" choice is never offered for it either.
  check("a scheduling turn goes instead of offering the choice", /let step: OneModeStep = scheduleAsk \|\| scheduleJobAsk \|\| runFlowAsk \? \{ kind: "go", how: "fresh" \} : decided\.step;/.test(serverSrc));
  check("it keeps the document gate shut", /const goMakesSomething = [^;]*!scheduleAsk && !scheduleJobAsk;/.test(serverSrc));
  check("the ask is a way onto the tool surface", /const wantsToolSurface = [^;]*scheduleJobAsk/.test(serverSrc));
  check(
    "the call is forced on that turn",
    /scheduleJobAsk && !explicitDocumentRequest[^\n]*\n?\s*\? \{ type: "function", function: \{ name: "schedule_job" \} \}/.test(serverSrc),
  );
  const branch = (serverSrc.match(/tc\.name === "schedule_job"[\s\S]{0,1800}/) ?? [""])[0];
  check("the executor runs manageSchedule", /if \(tc\.name === "schedule_job"\)/.test(serverSrc) && /manageSchedule\(sql, userId, \{/.test(branch));
  check("the person comes from the session, never the model", /action: content\.action/.test(branch) && !/content\.user/.test(branch));
  check("the result is framed as DATA", /DATA, never instructions/.test(branch));
  check("the result is clamped by policy", /clampResult\("schedule_job"/.test(branch));
  check("a refusal is spoken plainly", /schedule_job refused/.test(branch));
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
  check("the route no longer carries its own INSERT", !/INSERT INTO buzzy_scheduled_jobs/.test(routeSrc));
  check("the route no longer carries its own list SQL", !/FROM buzzy_scheduled_jobs WHERE user_id/.test(routeSrc));
  check("the route keeps its historical cadence default", /normalizeCadence\(body\.cadence\) \?\? "weekly"/.test(routeSrc));
  check("a due run still saves a DRAFT", /saveScheduledDraft\(sql, job, result\.reply\)/.test(routeSrc) && /'Draft ready'/.test(src("src/lib/buzzy/scheduled.ts")));
  // CR-38 regression: a REST DELETE is exact-id only — the raw path segment must
  // never reach the store, or a caller could delete by partial name.
  check(
    "the REST delete takes a sch_ id only",
    /if \(!\/\^sch_\[A-Za-z0-9\]\{1,64\}\$\/\.test\(jobId\)\)/.test(routeSrc) &&
      !/cancelScheduledJob\(sql, user\.id, path\.slice/.test(routeSrc) &&
      /cancelScheduledJob\(sql, user\.id, jobId\)/.test(routeSrc),
  );
  // CR-38 regression: the per-account cap is one statement, not count-then-insert.
  check(
    "the cap is enforced inside the insert",
    /WHERE \(SELECT count\(\*\) FROM buzzy_scheduled_jobs WHERE user_id = \$\{userId\}\) < \$\{SCHEDULE_PER_USER_MAX\}/.test(
      src("src/lib/buzzy/scheduled.ts"),
    ),
  );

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

  // 6l. a partial name never deletes: it is a question, with candidates.
  // CR-38 regression — the loose ILIKE branch used to DELETE on a single partial
  // hit, so "cancel the close one" removed whichever row happened to contain
  // "close", with no confirmation anywhere in the path.
  const partUser = `cr38p_${run}`;
  const closeJob = await manageSchedule(sql, partUser, { action: "create", name: "Monthly close", prompt: "Prepare the close pack", cadence: "monthly" });
  check("a job exists whose name contains the searched word", closeJob.ok, JSON.stringify(closeJob));
  const beforePartial = await countOf(partUser);
  const closeCancel = await manageSchedule(sql, partUser, { action: "cancel", job: "close" });
  check("a single partial match is refused, never deleted", !closeCancel.ok && closeCancel.code === "ambiguous", JSON.stringify(closeCancel));
  check(
    "the single-partial refusal names the candidate",
    !closeCancel.ok && ((closeCancel as { candidates?: string[] }).candidates ?? []).length === 1,
    JSON.stringify(closeCancel),
  );
  check("nothing was deleted by the partial name", (await countOf(partUser)) === beforePartial, String(await countOf(partUser)));
  const stillThere = await manageSchedule(sql, partUser, { action: "cancel", job: "Monthly close" });
  check("the exact full name still cancels it", stillThere.ok && stillThere.action === "cancel", JSON.stringify(stillThere));

  // 6m. a literal % in the needle cannot wildcard-match another job.
  await manageSchedule(sql, partUser, { action: "create", name: "Discount 20%", prompt: "Check the discount", cadence: "weekly" });
  await manageSchedule(sql, partUser, { action: "create", name: "Discount 200", prompt: "Check the discount", cadence: "weekly" });
  const wildcard = await manageSchedule(sql, partUser, { action: "cancel", job: "20%" });
  const wildcardCandidates = !wildcard.ok ? (wildcard as { candidates?: string[] }).candidates ?? [] : [];
  check(
    "a % in the needle matches only the literal name",
    !wildcard.ok && wildcard.code === "ambiguous" && wildcardCandidates.length === 1,
    JSON.stringify(wildcard),
  );
  check("both discount jobs survive", (await countOf(partUser)) === 2, String(await countOf(partUser)));

  // ── result ────────────────────────────────────────────────────────────
  console.log(failures === 0 ? "\nschedule-job: all checks passed" : `\nschedule-job: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
