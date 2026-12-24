/**
 * Generous (20%): a part of what people may use of BeeZilla's own AI, given to people who are new.
 *
 * Owner, 2026-12-23 (issue #874): "giving back to the community by um, allowing some inference to help new
 * users onboard on BeeZilla… we would call that generous mode." "It just creates this pool of inference that
 * can be used to help people get started with AI."
 *
 * Giving: once a day a quarter of a Generous person's share for that day goes into the pool, and comes off
 * their own day (a line 'given' among their use). Only of their BeeZilla plan, only on the website, and not on
 * a day they need it themselves. Never from an AI key of their own: whether that may be given away at all is
 * open question 2, and AI companies' terms are in the way.
 *
 * Using: the pool pays for what BeeZilla does by itself for a new person, before their own share is touched,
 * and for their questions while getting started when their own day is used up. Nothing runs that they didn't
 * choose: at 0, paused or in Lockdown there is nothing to pay for.
 *
 * Nobody learns who helped whom: the pool is numbers per day (bz_generous_pool), without an account. What each
 * person gave or got is a number in their own rows (buzzy_advocate_use) and goes with them.
 *
 * Against making accounts to get at it: only an account with a confirmed address, on the free plan, without an
 * AI key, for its first 30 days; at most 10 calls a day and 40 in all, which is less than a tenth of what the
 * free plan gives anyway; and a roof for everybody together each day. The pool never pays more than is in it.
 * scripts/test-sweep-generous.ts.
 */
import type { Sql } from "@/lib/db";
import { isLocalRuntime } from "./cloudSync";
import { overrideFor } from "./userKeys";

/** Small AI calls: for one new person in all, and in a day; and how many days somebody is new. */
export const NEW_PERSON = { inAll: 40, aDay: 10, days: 30 } as const;
/** For all new people together, in a day. 0 turns the paying off. */
const forAll = (): number => { const n = Number(process.env.BZ_GENEROUS_A_DAY || 200); return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 200; };
/** What was given and not used in this many days is let go. */
const KEPT_DAYS = 60;
const today = () => new Date().toISOString().slice(0, 10);
/** One at a time: what is in the pool and who had how much is read and changed together. */
const lock = (tx: Sql) => tx`SELECT pg_advisory_xact_lock(hashtext('bz_generous_pool'))`;

async function isNew(sql: Sql, userId: string): Promise<boolean> {
  if (isLocalRuntime()) return false;
  const known = await sql`SELECT 1 FROM "user" WHERE "id" = ${userId} AND "emailVerified" AND "createdAt" > now() - ${NEW_PERSON.days}::int * interval '1 day'
    AND NOT EXISTS (SELECT 1 FROM buzzy_advocate WHERE user_id = ${userId} AND share = 20)`;
  if (!known.length || (await overrideFor(sql, userId))) return false;
  const { getEntitlement } = await import("./entitlements");
  return (await getEntitlement(userId)).plan === "free";
}
/** How many calls there are for this person right now. */
async function roomFor(sql: Sql, userId: string): Promise<number> {
  const p = (await sql<{ left: number; now: number }>`
    SELECT COALESCE(sum(given - used), 0)::int AS left, COALESCE(sum(used) FILTER (WHERE day = ${today()}::date), 0)::int AS now
    FROM bz_generous_pool WHERE day > CURRENT_DATE - ${KEPT_DAYS}::int`)[0];
  const had = await sql<{ month: string; calls: number }>`SELECT month, calls FROM buzzy_advocate_use WHERE user_id = ${userId} AND month IN ('pool', ${"pool:" + today()})`;
  const of = (k: string) => Number(had.find((h) => h.month === k)?.calls ?? 0);
  return Math.max(0, Math.min(Number(p?.left ?? 0), forAll() - Number(p?.now ?? 0), NEW_PERSON.inAll - of("pool"), NEW_PERSON.aDay - of("pool:" + today())));
}

/** Can the pool pay a call for this person now, and how many more? 0 for anybody who isn't new. */
export async function poolHas(sql: Sql, userId: string): Promise<number> {
  const room = await roomFor(sql, userId);
  return room && (await isNew(sql, userId)) ? room : 0;
}
/** Pay one call for a new person, before it is made. False: the pool can't, and nothing was changed. */
export async function poolPays(sql: Sql, userId: string): Promise<boolean> {
  if (!(await poolHas(sql, userId))) return false;
  return sql.transaction!(async (tx) => {
    await lock(tx);
    if ((await roomFor(tx, userId)) < 1) return false;
    await tx`DELETE FROM buzzy_advocate_use WHERE user_id = ${userId} AND month LIKE 'pool:%' AND month < ${"pool:" + today()}`;
    const had = await tx<{ calls: number }>`
      INSERT INTO buzzy_advocate_use AS u (user_id, month, calls) VALUES (${userId}, 'pool', 1), (${userId}, ${"pool:" + today()}, 1)
      ON CONFLICT (user_id, month) DO UPDATE SET calls = u.calls + 1 RETURNING calls, month`;
    const first = had.some((h) => (h as { month?: string }).month === "pool" && Number(h.calls) === 1) ? 1 : 0;
    await tx`INSERT INTO bz_generous_pool AS p (day, used, helped) VALUES (${today()}::date, 1, ${first}) ON CONFLICT (day) DO UPDATE SET used = p.used + 1, helped = p.helped + ${first}`;
    return true;
  });
}
/** The call wasn't answered: it goes back into the pool, and somebody who got nothing else wasn't helped. */
export async function poolTakesBack(sql: Sql, userId: string): Promise<void> {
  await sql.transaction!(async (tx) => {
    await lock(tx);
    const left = await tx<{ month: string; calls: number }>`UPDATE buzzy_advocate_use SET calls = calls - 1 WHERE user_id = ${userId} AND month IN ('pool', ${"pool:" + today()}) AND calls > 0 RETURNING month, calls`;
    const all = left.find((l) => l.month === "pool");
    if (!all) return;
    const none = Number(all.calls) === 0 ? 1 : 0;
    await tx`UPDATE bz_generous_pool SET used = GREATEST(0, used - 1), helped = GREATEST(0, helped - ${none}) WHERE day = ${today()}::date`;
  });
}

/** Put a day's part of somebody's share into the pool, once a day. It comes off their own day too. True when it was given now. */
export async function give(sql: Sql, userId: string, calls: number): Promise<boolean> {
  if (calls < 1 || isLocalRuntime()) return false;
  return sql.transaction!(async (tx) => {
    await lock(tx);
    const key = "given:" + today();
    if (!(await tx`INSERT INTO buzzy_advocate_use (user_id, month, calls) VALUES (${userId}, ${key}, ${calls}) ON CONFLICT DO NOTHING RETURNING 1`).length) return false;
    await tx`DELETE FROM buzzy_advocate_use WHERE user_id = ${userId} AND month LIKE 'given:%' AND month < ${"given:" + new Date(Date.now() - KEPT_DAYS * 86_400_000).toISOString().slice(0, 10)}`;
    await tx`INSERT INTO bz_usage (user_id, scope, units, ms, status, code, cost_usd) VALUES (${userId}, 'inference', ${calls}, 0, 'ok', 'given', 0)`;
    await tx`INSERT INTO bz_generous_pool AS p (day, given) VALUES (${today()}::date, ${calls}) ON CONFLICT (day) DO UPDATE SET given = p.given + ${calls}`;
    return true;
  });
}

/** What a giver reads about it: what they gave this month, and what all gifts together did. Only what was counted. `goesOn`: not paused, not in Lockdown. */
export async function whatItDid(sql: Sql, userId: string, goesOn: boolean): Promise<{ given: number; helped: number; says: string }> {
  const month = today().slice(0, 7);
  const given = Number((await sql<{ n: number }>`SELECT COALESCE(sum(calls), 0)::int AS n FROM buzzy_advocate_use WHERE user_id = ${userId} AND month LIKE ${`given:${month}-%`}`)[0]?.n ?? 0);
  const all = (await sql<{ helped: number; used: number }>`SELECT COALESCE(sum(helped), 0)::int AS helped, COALESCE(sum(used), 0)::int AS used FROM bz_generous_pool WHERE day >= ${month + "-01"}::date`)[0];
  const helped = Number(all?.helped ?? 0);
  if (!given) return { given, helped, says: "You gave nothing yet this month. " + (goesOn ? "A part goes to new people once a day, unless you need that day yourself." : "Nothing goes to new people while BeeZilla stands still.") };
  return {
    given, helped,
    says: `This month you gave ${given} small AI call${given === 1 ? "" : "s"} to new people. ` +
      (helped ? `All gifts together helped ${helped} new ${helped === 1 ? "person" : "people"} get started.` : Number(all?.used ?? 0) ? "They are being used." : "Nobody has needed them yet."),
  };
}
