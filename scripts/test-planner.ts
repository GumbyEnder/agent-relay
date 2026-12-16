/**
 * CR-48 slice 1 — the Planner: see and control scheduled jobs.
 *
 * One view over the store CR-38 already writes (`buzzy_scheduled_jobs`), not a
 * second scheduler. What this proves:
 *   1. the page is wired in all three places — `PAGES`, the `NAV_ROW` in
 *      pages.nitro.ts, and `LINKS` in public/buzzy/nav.js — and has a file;
 *   2. its inline <script> parses (`vite build` does not parse inline blocks);
 *   3. the list the page reads has the shape the brief asks for: name, cadence,
 *      next run, last result, enabled (real PGlite, every migration);
 *   4. turning a job off persists across a re-read, and back on again;
 *   5. delete removes only the job asked for;
 *   6. a second account sees none of the first's jobs and cannot turn one off
 *      or delete it by id (refused, nothing changed);
 *   7. the route and the page call the same store functions, with the signed-in
 *      person — no second path to the table.
 *
 * Run: npx tsx scripts/test-planner.ts
 */
import { readFileSync, existsSync } from "node:fs";
import { getSql } from "@/lib/db";
import {
  cancelScheduledJob,
  createScheduledJob,
  listScheduledJobs,
  localClock,
  setScheduledEnabled,
} from "@/lib/buzzy/scheduled";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}
const src = (p: string) => readFileSync(p, "utf8");

/** Every inline <script> body on a page (no src attribute). */
function inlineScripts(html: string): string[] {
  const out: string[] = [];
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) if (m[1].trim()) out.push(m[1]);
  return out;
}

async function main() {
  // ── 1. all three nav pieces, and the file behind them ─────────────────
  const pagesSrc = src("src/lib/buzzy/pages.nitro.ts");
  const navSrc = src("public/buzzy/nav.js");
  const plannerPath = "public/buzzy/planner.html";
  check("the page file exists", existsSync(plannerPath));
  const plannerHtml = src(plannerPath);
  check("PAGES serves /buzzy/planner", /const PAGES = new Set\(\[[^\]]*"planner"/.test(pagesSrc));
  check("NAV_ROW carries the Planner anchor", /data-nav="planner"/.test(pagesSrc) && /href="\/buzzy\/planner"/.test(pagesSrc));
  check("nav.js LINKS carries the Planner", /\{ id: "planner", href: "\/buzzy\/planner", label: "Planner"[^}]*\}/.test(navSrc));
  check("the page knows which place it is", /data-bz-active="planner"/.test(plannerHtml));
  // The Planner is an extra place, so it lives under "More": it must NOT spend a line
  // of Talk's phone chrome. Seven anchors is what that row holds — an eighth wrapped
  // to another line at 390 (measured, room 14002) — so the row is `places: true` and
  // the Planner is `more: true` only.
  check("nav.js puts the Planner under More", /\{ id: "planner"[^}]*\bmore: true\b/.test(navSrc));
  check("the Planner does not spend a line of Talk's places row", !/\bplaces: true\b/.test(/\{ id: "planner"[^}]*\}/.exec(navSrc)?.[0] ?? ""));
  check("Talk's places row does not carry the Planner", !/data-place="planner"/.test(src("public/buzzy/talk.html")));
  check("Talk's nav row still carries the Planner", /data-nav="planner"/.test(src("public/buzzy/talk.html")));
  // …and because "More" lives in that row, the Planner needs a door in the chrome
  // that is VISIBLE. QA of d42f05cc (room 14074, P1): signed in at 1280 and 390 there
  // was no Planner link anywhere — the row (and its More) is hidden on every page with
  // the website's header, so the only ways in were a typed URL or a Talk reply.
  // `\n {4}\}` — four spaces written as a quantifier: eslint's no-regex-spaces blocks
  // literal runs of two or more spaces in a pattern, and this one cost a CI run.
  const accountMenu = /function fillMenu\(m\)[\s\S]*?\n {4}\}/.exec(navSrc)?.[0] ?? "";
  check(
    "the account menu (the header's own menu) carries the Planner",
    /className = "am-link"/.test(accountMenu) && /href = "\/buzzy\/planner"/.test(accountMenu),
    accountMenu.slice(-300),
  );
  const settingsPanel = /panel\.innerHTML = \[[\s\S]*?\.join\(""\);/.exec(navSrc)?.[0] ?? "";
  check(
    "the settings gear carries the Planner",
    /data-bzs="planner"/.test(settingsPanel) && /href="\/buzzy\/planner"/.test(settingsPanel),
  );
  // …and only to someone who has jobs. QA of 8a81b5ec (room 14107 §1 nit a) saw the
  // gear offer "Planner — Open" signed out while account, plan, cloud and honey were
  // hidden by the same function; the Planner section was the one it missed.
  check(
    "the gear's Planner section is hidden when signed out",
    /function showSignedIn\(on\)\s*\{[\s\S]*?sec\("planner"\)\.hidden = !on;[\s\S]*?\n {4}\}/.test(navSrc),
  );
  // A resumed job runs at its own next scheduled time; "next check" promised a poll
  // that no longer exists (room 14107 §1 nit b).
  check(
    "the resume toast says the scheduled time, not 'next check'",
    !/next check/.test(plannerHtml) && /next scheduled time/.test(plannerHtml),
  );
  // A source check is what let this ship in the first place. The rendered proof lives
  // in scripts/probe-planner-entry.mjs (talk + planner at 1280 and 390, signed-in
  // chrome stubbed); this only proves the probe exists and CI runs it.
  check("the rendered-visibility probe exists", existsSync("scripts/probe-planner-entry.mjs"));
  check(
    "CI runs the rendered-visibility probe",
    /probe-planner-entry\.mjs/.test(src(".github/workflows/ci.yml")),
  );

  // ── 2. inline scripts parse (`vite build` does not check them) ─────────
  let parsed = 0;
  try {
    for (const code of inlineScripts(plannerHtml)) {
      new Function(code);
      parsed++;
    }
  } catch (e) {
    check("the Planner's inline script parses", false, (e as Error).message);
  }
  check("the Planner has at least one inline script and it parses", parsed > 0, String(parsed));
  let talkParsed = 0;
  try {
    for (const code of inlineScripts(src("public/buzzy/talk.html"))) {
      new Function(code);
      talkParsed++;
    }
    check("every Talk inline script still parses", talkParsed > 0, String(talkParsed));
  } catch (e) {
    check("every Talk inline script still parses", false, (e as Error).message);
  }

  // ── 2b. the next run is stated in the job's own zone (P3, room 14074) ────
  // Rendered, not read: the page's own function runs here with a real instant and a
  // real zone. QA of d42f05cc saw "12:00 PM" beside "at 9:00 am" on a New York browser
  // for a job whose clock was Hong Kong's — a device-zone render with no label.
  const whenSrc = (() => {
    const html = plannerHtml;
    const at = html.indexOf("function whenWords(");
    const end = html.indexOf("// The store keeps a short machine note", at);
    return at > 0 && end > at ? html.slice(at, end).trim().replace(/,$/, "") : "";
  })();
  type WhenFn = (v: unknown, z?: string | null) => string;
  let whenWords = null as WhenFn | null;
  try {
    whenWords = whenSrc ? (new Function("return (" + whenSrc + ")")() as WhenFn) : null;
  } catch (e) {
    check("the page's next-run formatter can be read out of the page", false, (e as Error).message);
  }
  check("the page's next-run formatter runs", typeof whenWords === "function");
  if (typeof whenWords === "function") {
    // 2026-12-28T17:00Z is 09:00 in Los Angeles and 01:00 the next day in Hong Kong.
    const instant = "2026-12-28T17:00:00Z";
    const la = whenWords(instant, "America/Los_Angeles");
    const hk = whenWords(instant, "Asia/Hong_Kong");
    check("a Los Angeles job's next run reads 9:00 in its own zone", /9:00\s*AM/i.test(la), la);
    check("…and names the zone it is in", /(GMT[+-]\d|UTC|PST|PDT|HKT)/i.test(la), la);
    check("a Hong Kong job's next run is not the device's clock time", /1:00\s*AM/i.test(hk), hk);
    check("…and names its zone too", /(GMT[+-]\d|HKT)/i.test(hk), hk);
    check("two zones give two different strings for one instant", la !== hk, la + " / " + hk);
    check("a job with no zone is stated in UTC", /5:00\s*PM/i.test(whenWords(instant, null)) && /UTC/i.test(whenWords(instant, null)), whenWords(instant, null));
    check("a bad instant is blank, not 'Invalid Date'", whenWords("not a date", "UTC") === "", whenWords("not a date", "UTC"));
  }
  check(
    "every next-run line passes the job's own zone",
    (plannerHtml.match(/whenWords\(j\.next_run_at, j\.time_zone\)/g) ?? []).length >= 2,
    String((plannerHtml.match(/whenWords\(j\.next_run_at, j\.time_zone\)/g) ?? []).length),
  );

  // ── 3. one store, two callers ──────────────────────────────────────────
  const chatSrc = src("src/lib/buzzy/chat.nitro.ts");
  check(
    "the pause/resume route calls the shared store function with the signed-in person",
    /method === "PATCH" && path\.startsWith\("\/api\/buzzy\/scheduled\/"\)/.test(chatSrc) &&
      /setScheduledEnabled\(sql, user\.id, jobId, body\.enabled\)/.test(chatSrc),
  );
  check(
    "the Planner reads and writes only the existing routes",
    /fetch\(API \+ path/.test(plannerHtml) &&
      /"PATCH"/.test(plannerHtml) && /"DELETE"/.test(plannerHtml) && /"GET"/.test(plannerHtml),
  );
  check(
    "a list turn hands Talk the way into the Planner",
    /scheduledJobAction === "list"\) response\.openPlanner = true/.test(src("src/lib/buzzy/server.ts")) &&
      /href="\/buzzy\/planner"/.test(src("public/buzzy/talk.html")),
  );
  // No model ids or raw internals in the page's words.
  check("the Planner shows no model names or jargon", !/\b(gpt|claude|sonnet|opus|haiku|llm|cron)\b/i.test(plannerHtml));

  // ── 4. real DB, every migration ────────────────────────────────────────
  const run = Date.now().toString(36);
  const A = `cr48_${run}`;
  const B = `cr48b_${run}`;
  const sql = await getSql();

  const friday = await createScheduledJob(sql, A, {
    name: "Monday invoices",
    prompt: "Check the invoices and draft a summary for review",
    cadence: "weekly",
    anchor: { dayOfWeek: 5, atMinute: 9 * 60, timeZone: "Asia/Hong_Kong" },
  });
  check("a job for the first account is created", friday.ok, JSON.stringify(friday));
  const daily = await createScheduledJob(sql, A, {
    name: "Daily backup",
    prompt: "Back up the files",
    cadence: "daily",
  });
  check("and a second one", daily.ok, JSON.stringify(daily));
  const aJobs = await listScheduledJobs(sql, A);
  check("the Planner's reader lists both", aJobs.length === 2, String(aJobs.length));

  const first = aJobs[0];
  for (const key of ["name", "cadence", "next_run_at", "last_result", "enabled"]) {
    check(`the list row carries ${key}`, Object.prototype.hasOwnProperty.call(first, key));
  }
  check("the row names the job", typeof first.name === "string" && first.name.length > 0);
  check("the row keeps the cadence", first.cadence === "daily" || first.cadence === "weekly", String(first.cadence));
  check("the row has a next run", first.next_run_at != null && !Number.isNaN(Date.parse(String(first.next_run_at))));
  check("a job that has not run says so with null", first.last_result === null, String(first.last_result));
  check("the row is enabled when created", first.enabled === true);
  const weeklyRow = aJobs.find((j) => j.name === "Monday invoices");
  check("a weekly job keeps the day and clock it was given", weeklyRow?.day_of_week === 5 && weeklyRow?.at_minute === 540,
    JSON.stringify({ day: weeklyRow?.day_of_week, minute: weeklyRow?.at_minute }));

  // ── 5. turning a job off persists across a re-read ─────────────────────
  const off = await setScheduledEnabled(sql, A, String(first.id), false);
  check("the job can be turned off", off.ok && off.job.enabled === false, JSON.stringify(off));
  const afterOff = (await listScheduledJobs(sql, A)).find((j) => String(j.id) === String(first.id));
  check("the off switch persists when the list is read again", afterOff?.enabled === false, JSON.stringify(afterOff));
  const reread = await sql`SELECT enabled FROM buzzy_scheduled_jobs WHERE id = ${String(first.id)}`;
  check("the store itself says off", reread[0]?.enabled === false, JSON.stringify(reread[0]));
  const on = await setScheduledEnabled(sql, A, String(first.id), true);
  check("and back on again", on.ok && on.job.enabled === true, JSON.stringify(on));

  // ── 5b. resuming a job whose clock has passed does not run it at once ────
  // QA of d42f05cc (room 14074, P2): next_run_at stayed 2026-12-28T17:00Z through
  // pause/resume, so a job resumed after that moment fired at the very next tick.
  // A resume rolls a stale clock forward to the next anchored run; a resume with a
  // clock still ahead leaves it exactly where it was.
  const C = `cr48c_${run}`;
  const weeklyStale = await createScheduledJob(sql, C, {
    name: "Monday standup",
    prompt: "Draft the standup agenda",
    cadence: "weekly",
    anchor: { dayOfWeek: 1, atMinute: 10 * 60, timeZone: "Asia/Hong_Kong" },
  });
  check("a clocked weekly job is created for the resume test", weeklyStale.ok, JSON.stringify(weeklyStale));
  const staleId = weeklyStale.ok ? String(weeklyStale.job.id) : "";
  await sql`UPDATE buzzy_scheduled_jobs SET next_run_at = now() - interval '3 days' WHERE id = ${staleId}`;
  const pausedStale = await setScheduledEnabled(sql, C, staleId, false);
  check("a job whose next run has passed can be paused", pausedStale.ok && pausedStale.job.enabled === false, JSON.stringify(pausedStale));
  const resumedStale = await setScheduledEnabled(sql, C, staleId, true);
  check("…and resumed", resumedStale.ok && resumedStale.job.enabled === true, JSON.stringify(resumedStale));
  const resumedAt = resumedStale.ok ? new Date(String(resumedStale.job.nextRunAt ?? "")) : new Date(0);
  check("the resume moved the clock into the future", resumedAt.getTime() > Date.now(), String(resumedAt));
  const hkParts = localClock(resumedAt, "Asia/Hong_Kong");
  check(
    "…to the job's own wall clock (Monday 10:00 in its zone)",
    hkParts.dow === 1 && hkParts.hh === 10 && hkParts.mm === 0,
    JSON.stringify(hkParts),
  );
  const storedStale = await sql`SELECT next_run_at FROM buzzy_scheduled_jobs WHERE id = ${staleId}`;
  check(
    "…and the store says the same thing",
    Date.parse(String(storedStale[0]?.next_run_at)) === resumedAt.getTime(),
    String(storedStale[0]?.next_run_at),
  );

  const futureDaily = await createScheduledJob(sql, C, {
    name: "Daily standup",
    prompt: "Draft the daily note",
    cadence: "daily",
    anchor: { atMinute: 8 * 60, timeZone: "America/New_York" },
  });
  check("a clocked daily job is created", futureDaily.ok, JSON.stringify(futureDaily));
  const futureId = futureDaily.ok ? String(futureDaily.job.id) : "";
  const beforeFuture = await sql`SELECT next_run_at FROM buzzy_scheduled_jobs WHERE id = ${futureId}`;
  await setScheduledEnabled(sql, C, futureId, false);
  const resumedFuture = await setScheduledEnabled(sql, C, futureId, true);
  const afterFuture = await sql`SELECT next_run_at FROM buzzy_scheduled_jobs WHERE id = ${futureId}`;
  check(
    "a resume with the clock still ahead does not move it",
    Date.parse(String(beforeFuture[0]?.next_run_at)) === Date.parse(String(afterFuture[0]?.next_run_at)),
    String(beforeFuture[0]?.next_run_at) + " -> " + String(afterFuture[0]?.next_run_at),
  );
  check(
    "…and the resume reports that same clock",
    resumedFuture.ok && Date.parse(String(resumedFuture.job.nextRunAt)) === Date.parse(String(afterFuture[0]?.next_run_at)),
    JSON.stringify(resumedFuture),
  );

  // A job that named no wall clock has no anchor to roll to: it takes one cadence
  // step from the resume, exactly as a finished run without an anchor does.
  const legacy = await createScheduledJob(sql, C, { name: "Loose job", prompt: "Do the loose thing", cadence: "daily" });
  const legacyId = legacy.ok ? String(legacy.job.id) : "";
  await sql`UPDATE buzzy_scheduled_jobs SET next_run_at = now() - interval '4 days' WHERE id = ${legacyId}`;
  await setScheduledEnabled(sql, C, legacyId, false);
  const resumedLegacy = await setScheduledEnabled(sql, C, legacyId, true);
  const legacyAt = resumedLegacy.ok ? Date.parse(String(resumedLegacy.job.nextRunAt)) : 0;
  check(
    "a stale job with no wall clock is one cadence step out, not due now",
    legacyAt > Date.now() + 20 * 60 * 60 * 1000 && legacyAt < Date.now() + 26 * 60 * 60 * 1000,
    String(new Date(legacyAt)),
  );

  const crossResume = await setScheduledEnabled(sql, B, staleId, true);
  check("a cross-account id cannot be resumed", !crossResume.ok && crossResume.code === "not_found", JSON.stringify(crossResume));

  // ── 6. a second account sees none of the first's jobs ──────────────────
  check("a second account's list is empty", (await listScheduledJobs(sql, B)).length === 0);

  const crossOff = await setScheduledEnabled(sql, B, String(first.id), false);
  check("a cross-account id cannot be turned off", !crossOff.ok && crossOff.code === "not_found", JSON.stringify(crossOff));
  const untouched = await sql`SELECT enabled, user_id FROM buzzy_scheduled_jobs WHERE id = ${String(first.id)}`;
  check("…and the first account's row is unchanged", untouched[0]?.enabled === true && untouched[0]?.user_id === A);

  const crossDelete = await cancelScheduledJob(sql, B, String(first.id), { by: "id" });
  check("a cross-account id cannot be deleted", !crossDelete.ok && crossDelete.code === "not_found", JSON.stringify(crossDelete));
  check("…and it still exists for its owner", (await listScheduledJobs(sql, A)).length === 2);

  // ── 7. delete removes only the job asked for ───────────────────────────
  const bJob = await createScheduledJob(sql, B, { name: "Their own job", prompt: "Their own work", cadence: "weekly" });
  check("the second account can create its own job", bJob.ok, JSON.stringify(bJob));
  const removed = await cancelScheduledJob(sql, A, String(first.id), { by: "id" });
  check("delete removes the job asked for", removed.ok && removed.ok && removed.remaining === 1, JSON.stringify(removed));
  const left = await listScheduledJobs(sql, A);
  check("the first account's other job stays", left.length === 1 && String(left[0].id) !== String(first.id));
  check("the second account's job is untouched", (await listScheduledJobs(sql, B)).length === 1);

  console.log(`\n${failures === 0 ? "PASS" : "FAIL"}  ${failures === 0 ? "all planner checks" : failures + " failed"}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("test-planner crashed:", e);
  process.exit(1);
});
