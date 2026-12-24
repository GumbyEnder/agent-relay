/**
 * What a person's own AI plan can spare, for advocateShare.ts.
 *
 * Owner, 2026-12-23 (issue #874): "they use often 100% of it with what they do. We kind of want to just
 * avoid doing any of this background stuff… They're going to run out earlier." "If they have $20 of
 * inference per month, then we're probably going to do nothing. It's not worth it." "Do they have anything
 * left at the end of the month?… if they have nothing left, then what can you do? You don't want to spend anything."
 *
 * With a key of their own nobody tells BeeZilla what the plan holds. So it goes by three things:
 *   - about how much they pay for it, if they said (never required). BeeZilla counts on the least of each step;
 *   - how fast they are using it: what they used since it started over, and what is still to come at the pace
 *     of the last 30 days. When that is about all of it, BeeZilla stays away;
 *   - what their provider said: once it answered "limit reached" (llm.ts), BeeZilla stays away until the plan
 *     starts over, or for a day when that isn't known or it was only a limit for the moment.
 * How much they used never makes the share bigger. scripts/test-sweep-advocate-share.ts.
 */
import type { Sql } from "@/lib/db";
import { computerAi } from "./thisComputer";
import { overrideFor } from "./userKeys";

export type PlanSize = "small" | "medium" | "large" | "huge";
/** `dollars`: the least that step can be. `calls`: about what that buys in a month of ordinary use, on the careful side. */
export const PLAN_SIZES: ReadonlyArray<{ id: PlanSize; name: string; dollars: number; calls: number }> = [
  { id: "small", name: "Up to $20", dollars: 0, calls: 0 },
  { id: "medium", name: "$20 to $100", dollars: 20, calls: 1000 },
  { id: "large", name: "$100 to $300", dollars: 100, calls: 4000 },
  { id: "huge", name: "More than $300", dollars: 300, calls: 12_000 },
];
/** They didn't say: the share is taken from a small month, and a busy one counts as a full one. */
const NOT_SAID = { base: 600, full: 1000 };
/** From this part of the plan on, it counts as about all of it. */
const ABOUT_ALL = 0.85;

export const isPlanSize = (v: unknown): v is PlanSize => PLAN_SIZES.some((s) => s.id === v);
export const baseOf = (size: PlanSize | null): number => (size ? PLAN_SIZES.find((s) => s.id === size)!.calls : NOT_SAID.base);

/** Does this person pay for their AI themselves: a key saved in their account, or in the app on their computer its own key? */
export const onOwnPlan = async (sql: Sql, userId: string): Promise<boolean> => computerAi() === "own" || !!(await overrideFor(sql, userId));

const DAY = 86_400_000;
/** What they will have used when the plan starts over, if they go on as in the last 30 days. */
const byTheEnd = (since: number, last30: number, days: number, toCome: number) => since + (last30 / Math.min(30, Math.max(7, days))) * toCome;

/** Are they on their way to using about all of it? `start`, `gone` and `long` are periodOf()'s. */
export async function usesAboutAll(sql: Sql, userId: string, size: PlanSize | null, period: { start: string; gone: number; long: number }, at: Date): Promise<boolean> {
  const [now, toCome] = [at.toISOString(), Math.max(0, period.long - period.gone)];
  const daysOf = (first: unknown) => (first ? (at.getTime() - new Date(String(first)).getTime()) / DAY : 0);
  const plan = PLAN_SIZES.find((s) => s.id === size);
  if (plan) {
    // In money, when nearly every call has a price: calls are not all as big as each other.
    const m = (await sql<{ since: number; last30: number; n: number; priced: number; first: unknown }>`
      SELECT COALESCE(sum(cost_usd) FILTER (WHERE occurred_at >= ${period.start}::date), 0)::float8 AS since,
        COALESCE(sum(cost_usd) FILTER (WHERE occurred_at > ${now}::timestamptz - interval '30 days'), 0)::float8 AS last30,
        count(*)::int AS n, count(cost_usd)::int AS priced, min(occurred_at) AS first
      FROM bz_usage_ledger WHERE user_id = ${userId} AND status IN ('ok', 'fallback') AND occurred_at <= ${now}::timestamptz AND occurred_at > ${now}::timestamptz - interval '32 days'`)[0];
    if (m && Number(m.n) >= 20 && Number(m.priced) >= Number(m.n) * 0.9) return byTheEnd(Number(m.since), Number(m.last30), daysOf(m.first), toCome) >= plan.dollars * ABOUT_ALL;
  }
  // What BeeZilla itself did isn't the person's own use.
  const c = (await sql<{ since: number; last30: number; first: unknown }>`
    SELECT count(*) FILTER (WHERE created_at >= ${period.start}::date)::int AS since,
      count(*) FILTER (WHERE created_at > ${now}::timestamptz - interval '30 days')::int AS last30, min(created_at) AS first
    FROM bz_usage WHERE user_id = ${userId} AND scope = 'inference' AND status = 'ok' AND code IS DISTINCT FROM 'advocate'
      AND created_at <= ${now}::timestamptz AND created_at > ${now}::timestamptz - interval '32 days'`)[0];
  return byTheEnd(Number(c?.since ?? 0), Number(c?.last30 ?? 0), daysOf(c?.first), toCome) >= (plan?.calls ?? NOT_SAID.full) * ABOUT_ALL;
}

/**
 * Until when BeeZilla stays away because their provider said the limit was reached. Null: it didn't, or that
 * is over, or they saved another key since. `startsOver`: when the plan that was full then starts again, if known.
 */
export async function limitedUntil(sql: Sql, userId: string, at: Date, startsOver: (from: Date) => Date | null): Promise<{ until: Date; whole: boolean } | null> {
  const r = (await sql<{ limited_at: unknown; limited_whole: boolean }>`
    SELECT a.limited_at, a.limited_whole FROM buzzy_advocate a WHERE a.user_id = ${userId} AND a.limited_at IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM buzzy_user_ai_keys k WHERE k.user_id = a.user_id AND k.updated_at > a.limited_at) LIMIT 1`)[0];
  if (!r) return null;
  const from = new Date(String(r.limited_at));
  const whole = r.limited_whole ? startsOver(from) : null;
  const until = whole ?? new Date(from.getTime() + DAY);
  return at < until ? { until, whole: !!whole } : null;
}
