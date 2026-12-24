/**
 * The person's scheduled jobs, in the app on a computer (BZ_RUNTIME=local).
 *
 * The website has a clock that asks /api/buzzy/scheduled/run every few minutes. The app has none,
 * so a job made in Talk there was listed in the Planner and never ran. While the app is open it now
 * looks for itself, one job at a time, through the same code the website runs: the result is a
 * draft that waits for approval, and in Lockdown the job runs as a Lockdown turn.
 *
 * Quiet when it has nothing to say: with no AI connected no job is touched. A job whose time
 * passed while the app was closed runs once if that was within a day; older than that, it is
 * marked as missed and waits for its next time, so opening the app after a holiday, or updating
 * from an app that never ran them, does not set off everything at once.
 */
import { getSql, type Sql } from "@/lib/db";
import { isLocalRuntime } from "./cloudSync";
import { noLocalAi } from "./localAi";
import { dueScheduledJobs, markScheduledRun, type DueJob } from "./scheduled";
import { runScheduledJob } from "./scheduledRun";

type How = Parameters<typeof runScheduledJob>[2];
/** A job that is a saved flow's schedule starts that flow, as on the website. */
const startFlow: How["start"] = async (userId, graphId) => (await import("./runner")).startRun(userId, graphId);

export async function localScheduleRound(sql: Sql, turn: How["turn"], start = startFlow): Promise<{ ran: number; missed: number }> {
  if (noLocalAi()) return { ran: 0, missed: 0 };
  const old = await sql<DueJob>`
    SELECT id, user_id, company_id, name, prompt, cadence, day_of_week, day_of_month, at_minute, time_zone
    FROM buzzy_scheduled_jobs WHERE enabled AND next_run_at < now() - interval '1 day'`;
  for (const job of old) await markScheduledRun(sql, job, "run failed: BeeZilla was not open at the time");
  let ran = 0;
  for (; ran < 20; ran++) {
    const [job] = await dueScheduledJobs(sql, 1);
    if (!job) break;
    await runScheduledJob(sql, job, { turn, start });
  }
  return { ran, missed: old.length };
}

let timer: ReturnType<typeof setInterval> | null = null;
let busy = false;

/** Start looking (the app only; a no-op on the website). Never keeps the app from closing. */
export function ensureLocalSchedule(): void {
  if (timer || !isLocalRuntime()) return;
  const look = () => {
    if (busy) return;
    busy = true;
    void (async () => localScheduleRound(await getSql(), (await import("./server")).chatLoop))()
      .catch((e) => console.warn("[schedule] round failed:", e instanceof Error ? e.message : e))
      .finally(() => { busy = false; });
  };
  timer = setInterval(look, 60_000);
  timer.unref?.();
}
