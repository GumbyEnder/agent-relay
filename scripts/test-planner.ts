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
