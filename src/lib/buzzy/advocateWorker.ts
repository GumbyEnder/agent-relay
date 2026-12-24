/**
 * When BeeZilla works for people by itself.
 *
 * Nothing on the website ran on its own before this (scheduled jobs wait for an outside caller), so the
 * worker starts with the server (advocate.plugin.ts) and wakes once a minute. Several servers share one
 * database, so who works for whom is decided there: a person's row is claimed with a lease, the lease
 * is renewed before every question to a model, and a round whose lease was taken stops. Three people at
 * a time per server, one round each.
 *
 * It costs next to nothing when there is nothing to do: two small queries a minute, and nobody is in the
 * table until they choose a share or ask for something.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";
import { getSql, type Sql } from "@/lib/db";
import { hiveSweep } from "@/lib/hive/public";
import { advocateRound, worthARound } from "./advocate";
import { giveIfGenerous, onWake } from "./advocateShare";
import { hiveAddress } from "./hiveSide";
import { onAComputer } from "./thisComputer";

const env = (k: string) => (process.env[k] ?? "").trim();
const AT_ONCE = 3;
const LEASE_MINUTES = 6;
/** The longest one person's round may take before it is left for the next one. */
const ROUND_MS = 15 * 60_000;

/** Is this server one that works for people? Not the console's, and not one that was told not to. */
export function mayWork(e: Record<string, string | undefined> = process.env): boolean {
  return (e.BZ_ADVOCATE ?? "").trim().toLowerCase() !== "off" && (e.BZ_SURFACE ?? "").trim().toLowerCase() !== "console";
}

/**
 * Lockdown doesn't wait for somebody's turn: whoever chose it and still has something up is due now, before everybody who
 * was due already, and is due again a minute later when the Hive couldn't be reached.
 */
const FIRST = "2000-01-01T00:00:00Z";
export async function lockdownIsDue(sql: Sql): Promise<void> {
  await sql`
    UPDATE buzzy_advocate a SET next_at = ${FIRST}::timestamptz FROM buzzy_privacy_mode m
    WHERE m.user_id = a.user_id AND m.mode = 'lockdown' AND a.next_at > ${FIRST}::timestamptz
      AND (EXISTS (SELECT 1 FROM buzzy_advocate_goals g WHERE g.user_id = a.user_id AND g.mask IS NOT NULL)
        OR EXISTS (SELECT 1 FROM buzzy_advocate_talks t WHERE t.user_id = a.user_id AND t.state IN ('talking', 'asking')))`;
}
/**
 * Claim the people whose turn it is. Paused people too: what is agreed has to be finished, and what they
 * asked for themselves goes on (advocateRound knows the difference). A lease that ran out with its row
 * still on it is a server that stopped half way: that one is due as well, not only tomorrow.
 * Whoever asks for them to be looked at again meanwhile (workNow) is not forgotten: that moves next_at, which is read at the end.
 */
export async function claim(sql: Sql, most: number, lease: string, only: string | null = null): Promise<string[]> {
  if (most < 1) return [];
  const rows = await sql<{ user_id: string }>`
    UPDATE buzzy_advocate SET lease = ${lease}, lease_until = now() + ${LEASE_MINUTES}::int * interval '1 minute', next_at = now() + interval '1 day'
    WHERE user_id IN (
      SELECT user_id FROM buzzy_advocate
      WHERE (next_at <= now() OR lease IS NOT NULL) AND (lease_until IS NULL OR lease_until < now()) AND (${only}::text IS NULL OR user_id = ${only})
      ORDER BY next_at LIMIT ${most} FOR UPDATE SKIP LOCKED)
    RETURNING user_id`;
  return rows.map((r) => r.user_id);
}
export async function stillMine(sql: Sql, userId: string, lease: string): Promise<boolean> {
  return (await sql`
    UPDATE buzzy_advocate SET lease_until = now() + ${LEASE_MINUTES}::int * interval '1 minute' WHERE user_id = ${userId} AND lease = ${lease} RETURNING 1`).length > 0;
}
async function release(sql: Sql, userId: string, lease: string, minutes: number): Promise<void> {
  // Somebody asked for another look while this one ran (next_at is not where the claim put it): then it stays now.
  const most = Number(env("BZ_ADVOCATE_MOST_MINUTES"));
  const wait = Number.isFinite(most) && most > 0 ? Math.min(minutes, most) : minutes;
  await sql`
    UPDATE buzzy_advocate SET lease = NULL, lease_until = NULL,
      next_at = CASE WHEN next_at < now() + interval '23 hours' THEN next_at ELSE now() + ${wait}::float8 * interval '1 minute' END
    WHERE user_id = ${userId} AND lease = ${lease}`;
}

/** The server is going down: a round ends before its next step, and is due again at once, for whoever is up then. */
let ending = false;
/** One person's round, from claim to release. */
export async function workFor(sql: Sql, userId: string, lease: string): Promise<string[]> {
  const until = Date.now() + ROUND_MS;
  let minutes = 60;
  let did: string[] = [];
  try {
    // A new month, a new gift (Generous): the round is where the first of the month is noticed.
    // It never keeps the round from its work.
    await giveIfGenerous(sql, userId).catch((e) => console.warn("[advocate] giving failed:", e instanceof Error ? e.message : e));
    if (!(await worthARound(sql, userId))) { minutes = 12 * 60; return did; }
    const out = await advocateRound(sql, userId, { still: async () => !ending && Date.now() < until && (await stillMine(sql, userId, lease)) });
    minutes = ending ? 0 : out.nextMinutes;
    did = out.did;
    if (did.length) console.log(`[advocate] a round: ${did.length} thing${did.length === 1 ? "" : "s"} done`);
  } catch (e) {
    console.warn("[advocate] a round failed:", e instanceof Error ? e.message : e);
  } finally {
    await release(sql, userId, lease, minutes).catch(() => {});
  }
  return did;
}

/**
 * Everything here runs in the context this module was loaded in, which is nobody's turn. A round woken
 * by a person's request must not inherit that request: not their key, not their usage row, not the
 * signal that their page was closed.
 */
const outsideAnyTurn = AsyncLocalStorage.snapshot();

/**
 * The app on a computer is started and stopped all day, and again each time its BeeZilla account gets a new
 * pass, which lasts 15 minutes. Whoever was only due hours later would never get a turn, so starting counts
 * as one. One process works on that database, so a lease that is still on it is from before.
 */
let looked = false;
export async function dueAtStart(sql: Sql): Promise<void> {
  await sql`UPDATE buzzy_advocate SET lease = NULL, lease_until = NULL, next_at = LEAST(next_at, now())`;
}

let busy = 0;
let sweptAt = 0;
export async function workOnce(only: string | null = null): Promise<number> { return (await oneTurn(only, true)).length; }
/**
 * What a minute is for: everybody whose turn it is, three at a time. (Three a minute was all it did once: with a few hundred
 * people everybody waited for hours, and so did somebody's Lockdown.) Nobody has two turns in one minute.
 */
export async function workMinute(): Promise<number> {
  const seen = new Set<string>();
  for (let first = true; ; first = false) {
    const people = await oneTurn(null, first);
    if (!people.some((p) => !seen.has(p))) return seen.size;
    for (const p of people) seen.add(p);
  }
}
async function oneTurn(only: string | null, first: boolean): Promise<string[]> {
  if (ending) return [];
  const sql = await getSql();
  if (!hiveAddress() && Date.now() - sweptAt > 10 * 60_000) {
    sweptAt = Date.now();
    await hiveSweep(sql).catch((e) => console.warn("[advocate] the Hive's sweep failed:", e instanceof Error ? e.message : e));
  }
  if (!looked && onAComputer()) await dueAtStart(sql);
  looked = true;
  if (!only && first) await lockdownIsDue(sql);
  const lease = randomBytes(9).toString("base64url");
  const people = await claim(sql, AT_ONCE - busy, lease, only);
  busy += people.length;
  await Promise.all(people.map((p) => workFor(sql, p, lease).finally(() => { busy -= 1; })));
  return people;
}

let timer: ReturnType<typeof setInterval> | null = null;
/** Start working, once per process. */
export function startAdvocate(): void {
  if (timer || !mayWork()) return;
  ending = false;
  const every = Math.max(1, Number(env("BZ_ADVOCATE_EVERY_SECONDS")) || 60) * 1000;
  const run = (only: string | null = null) => outsideAnyTurn(() => { void (only ? workOnce(only) : workMinute()).catch((e) => console.warn("[advocate] could not work:", e instanceof Error ? e.message : e)); });
  timer = setInterval(() => run(), every);
  timer.unref?.();
  // Someone just said yes, or asked for something: don't make them wait for the next minute.
  onWake((userId) => { setTimeout(() => run(userId), 50).unref?.(); });
}
export function stopAdvocate(): void { ending = true; if (timer) clearInterval(timer); timer = null; onWake(() => {}); }
