/**
 * Generous (20%): a head start for new people, from those who have some to spare.
 *
 * Owner, 2026-12-23 (issue #874): "20, and that would be, you know, um, giving back to the community by
 * um, allowing some inference to help new users onboard on BeeZilla… it just creates this pool of
 * inference that can be used to help people get started with AI."
 *
 * Who chose Generous puts 5 of their 20 points into a pool once a month: small AI calls of their
 * BeeZilla plan that BeeZilla would have used for them. A person in their first two weeks who has used
 * up their own day can go on from that pool, sixty calls in all, so a first evening with BeeZilla doesn't
 * end at a limit. The pool never lends: with nothing in it, the day's limit is the limit.
 *
 * Only ever BeeZilla's own plan. Use of somebody's own AI key is never passed on: several AI companies
 * don't allow it, and issue #874 says that has to be settled first (open question 2). Someone on their
 * own key keeps all of their 20.
 *
 * The pool keeps totals and nobody's name. What one person gave or took is a number in their own
 * account (buzzy_advocate_use), deleted with it. scripts/test-sweep-generous.ts.
 */
import type { Sql } from "@/lib/db";
import { isLocalRuntime } from "./cloudSync";
import { overrideFor } from "./userKeys";

/** Of the 20 points, how many go to new people. */
export const GIVES = 5;
/** However big the plan, one person gives no more than this a month. */
export const GIVE_MOST = 500;
export const NEW_DAYS = 14;
/** What one new person can have from the pool, in all. */
export const HEAD_START = 60;

const month = () => new Date().toISOString().slice(0, 7);
/** In the app on a computer there is nobody else to give to. */
export const poolOn = (env: Record<string, string | undefined> = process.env): boolean => !isLocalRuntime() && (env.BZ_GENEROUS ?? "").trim().toLowerCase() !== "off";
export const givenFor = (base: number): number => Math.min(GIVE_MOST, Math.floor((base * GIVES) / 100));

/** This month's gift, once a month however often it is asked. Answers what this person has given this month. */
export async function giveThisMonth(sql: Sql, userId: string, base: number): Promise<number> {
  const calls = givenFor(base);
  if (!calls || !poolOn()) return 0;
  await sql`
    WITH mine AS (
      INSERT INTO buzzy_advocate_use (user_id, month, calls) VALUES (${userId}, ${"gave:" + month()}, ${calls})
      ON CONFLICT (user_id, month) DO NOTHING RETURNING calls)
    INSERT INTO bz_generous_pool (month, given) SELECT ${month()}, calls FROM mine
    ON CONFLICT (month) DO UPDATE SET given = bz_generous_pool.given + EXCLUDED.given`;
  return gaveThisMonth(sql, userId);
}
export async function gaveThisMonth(sql: Sql, userId: string): Promise<number> {
  return Number((await sql<{ calls: number }>`SELECT calls FROM buzzy_advocate_use WHERE user_id = ${userId} AND month = ${"gave:" + month()} LIMIT 1`)[0]?.calls ?? 0);
}

/**
 * One call out of the pool for a new person whose own day is used up, as a row on their usage list
 * like any other (entitlements.ts settles it). Null when they aren't new, had their head start, or the
 * pool is empty. An account whose address nobody confirmed gets nothing: they are too easy to make. Neither
 * does somebody with an AI key of their own, because their calls don't run on BeeZilla's AI.
 * All of it or none of it: a call is never taken from the pool and not given.
 */
export async function takeHeadStart(sql: Sql, userId: string, model?: string): Promise<string | null> {
  if (!poolOn() || !sql.transaction) return null;
  const isNew = await sql`SELECT 1 FROM "user" WHERE id = ${userId} AND "emailVerified" AND "createdAt" > now() - ${NEW_DAYS}::int * interval '1 day' LIMIT 1`;
  if (!isNew.length || (await overrideFor(sql, userId))) return null;
  return sql.transaction(async (tx) => {
    const pool = await tx<{ month: string }>`
      UPDATE bz_generous_pool SET used = used + 1 WHERE month = (
        SELECT month FROM bz_generous_pool WHERE used < given ORDER BY month LIMIT 1 FOR UPDATE)
      RETURNING month`;
    if (!pool.length) return null;
    const mine = await tx<{ calls: number }>`
      INSERT INTO buzzy_advocate_use AS u (user_id, month, calls) VALUES (${userId}, 'head-start', 1)
      ON CONFLICT (user_id, month) DO UPDATE SET calls = u.calls + 1 WHERE u.calls < ${HEAD_START} RETURNING calls`;
    if (!mine.length) {
      await tx`UPDATE bz_generous_pool SET used = used - 1 WHERE month = ${pool[0]!.month}`;
      return null;
    }
    const row = await tx<{ id: string }>`
      INSERT INTO bz_usage (user_id, scope, units, ms, status, model) VALUES (${userId}, 'inference', 1, 0, 'ok', ${model ?? null}) RETURNING id::text AS id`;
    return row[0]!.id;
  });
}
