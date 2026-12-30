/**
 * CR-43 (#597) — the cron arm of a saved orchestration.
 *
 * Slice 1 of #597: when a saved orchestration has a trigger of kind "schedule", the
 * schedule it names is armed on the INTERNAL scheduler — the same store, the same
 * bounds and the same server-anchored cadence maths the schedule_job tool already
 * uses (migration 0090: day_of_week / day_of_month / at_minute / time_zone). When the
 * job comes due the cron runner starts the graph through startRun, so the run stops at
 * every approval gate exactly like the Run button does. Nothing new goes out: no
 * webhook listener, no outbound door, no draft, no charge.
 *
 * Webhook and event triggers stay PARKED — the validator accepts them, this module
 * simply never arms them.
 *
 * The arm is RE-DERIVED on every save: the old rows for that graph are removed first,
 * then one job per named weekday / date / time is placed. A schedule the anchor cannot
 * place does NOT block the save — the reason comes back so the caller can say so.
 */
import type { Sql } from "@/lib/db";
import type { OrchSpec } from "./orchestration";
import { parseScheduleAnchor } from "./scheduleJob";
import {
  createScheduledJob,
  markScheduledRun,
  normalizeScheduleName,
  type DueJob,
  type ScheduleAnchor,
  type ScheduleCadence,
} from "./scheduled";

export interface OrchScheduleArm {
  /** How many schedule jobs were placed for this graph. */
  armed: number;
  /** Why an arm was NOT placed (an unplaceable phrase, or a refusal from the store). */
  reason?: string;
}

/** The schedule phrases this spec's triggers carry, in node order. */
export function scheduleTriggers(spec: OrchSpec): string[] {
  const out: string[] = [];
  for (const n of spec.nodes ?? []) {
    if (n.type !== "trigger") continue;
    const cfg = (n.config ?? {}) as Record<string, unknown>;
    const trig = cfg.trigger;
    if (!trig || typeof trig !== "object") continue;
    const t = trig as Record<string, unknown>;
    if (t.kind !== "schedule") continue;
    const s = t.schedule;
    if (typeof s === "string" && s.trim()) out.push(s.trim());
  }
  return out;
}

export interface OrchArmPlan {
  cadence: ScheduleCadence;
  anchor: ScheduleAnchor;
}

/**
 * The plans a schedule phrase places: one weekly arm per named weekday ("every Monday
 * and Friday" is two rows — the #637 gap: the ask layer returns every weekday named,
 * the store keeps one per row), else one monthly arm for a named date, else one daily
 * arm for a named time. Null when the phrase names nothing the anchor can hold — that
 * schedule is NOT armed, and the reason comes back instead.
 *
 * Reuses parseScheduleAnchor (#637/#638) verbatim: a raw cron expression like
 * "0 9 * * 1" names no day or time here, so it is correctly refused rather than
 * mis-armed. No cron-expression parser exists in this repo and none is invented.
 */
export function orchSchedulePlans(text: string): OrchArmPlan[] | null {
  const ask = parseScheduleAnchor(text);
  const atMinute = ask.atMinute ?? null;
  const timeZone = ask.timeZone ?? null;
  const days = (ask.dayOfWeeks ?? []).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
  if (days.length) {
    return days.map((dayOfWeek) => ({ cadence: "weekly", anchor: { dayOfWeek, atMinute, timeZone } }));
  }
  const dayOfMonth = ask.dayOfMonth ?? null;
  if (dayOfMonth != null && dayOfMonth >= 1 && dayOfMonth <= 31) {
    return [{ cadence: "monthly", anchor: { dayOfMonth, atMinute, timeZone } }];
  }
  if (atMinute != null) {
    return [{ cadence: "daily", anchor: { atMinute, timeZone } }];
  }
  return null;
}

/**
 * Re-derive the cron arm for one saved graph, INSIDE the save's transaction: the arm
 * belongs to the graph's CURRENT triggers, so the old rows go first and a flow that
 * loses its schedule trigger loses its arm. Uses the store's own createScheduledJob —
 * the same name/prompt bounds, the same per-user cap, the same anchor arithmetic.
 *
 * `sql` must be the save's transaction client so the arm and the version bump commit
 * together. Failures to place an arm are reported, never thrown: a flow whose schedule
 * cannot be placed still saves.
 */
export async function syncOrchestratedArm(
  sql: Sql,
  userId: string,
  graphId: string,
  spec: OrchSpec,
): Promise<OrchScheduleArm> {
  await sql`DELETE FROM buzzy_scheduled_jobs WHERE graph_id = ${graphId}`;
  const triggers = scheduleTriggers(spec);
  if (!triggers.length) return { armed: 0 };
  const name = normalizeScheduleName(spec.name) || `orchestration ${graphId}`;
  const prompt =
    `Run the orchestration "${name}" from its start. It stops at every approval gate; ` +
    `nothing is sent, posted or spent without an approval.`;
  let armed = 0;
  let reason: string | undefined;
  for (const text of triggers) {
    const plans = orchSchedulePlans(text);
    if (!plans) {
      reason = `the schedule "${text}" does not name a day or time the anchor can hold`;
      continue;
    }
    for (const plan of plans) {
      const res = await createScheduledJob(sql, userId, {
        name,
        prompt,
        cadence: plan.cadence,
        anchor: plan.anchor,
        graphId,
      });
      if (!res.ok) {
        reason = res.error;
        continue;
      }
      armed += 1;
    }
  }
  return { armed, reason };
}

/**
 * Fire a graph-armed job that came due: start the flow through the SAME startRun the
 * Run button uses (runner.ts), so the run stops at every approval gate, then record the
 * outcome on the job row exactly like a prompt job's draft.
 *
 * The starter is injected rather than imported: graphs.ts arms this module and
 * runner.ts loads graphs, so a static import here would close a
 * graphs -> orchSchedule -> runner -> graphs cycle. The caller (the cron route in
 * chat.nitro.ts) already imports startRun and passes it in.
 *
 * Nothing is resumed and nothing goes out on its own: this function never resumes
 * anything. Returns the run id and the status the runner settled on (typically
 * "awaiting_approval" when the flow has a gate).
 */
export async function fireOrchestratedJob(
  sql: Sql,
  job: DueJob,
  start: (userId: string, graphId: string) => Promise<{ runId: string; status: string }>,
): Promise<{ runId: string; status:string }> {
  const graphId = job.graph_id;
  if (!graphId) throw new Error("fireOrchestratedJob called for a job with no graph arm");
  const run = await start(job.user_id, graphId);
  await markScheduledRun(sql, job, `orchestration run started: ${run.runId} (${run.status})`);
  return { runId: run.runId, status: run.status };
}