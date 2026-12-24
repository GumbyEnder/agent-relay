/**
 * How much AI use BeeZilla may spend on its own, and the one place it is spent.
 *
 * Owner, 2026-12-23 (issue #874): "how much should of your monthly inference should BeeZilla spend on
 * uh, advocating on your behalf… we give them choices: 0, 3, 7, 10, 15, as the options, and then 20."
 * And: "We have to analyze all that and figure out what we can use without disturbing their usage."
 *
 * So:
 *   - 0 until the person chooses. At 0 nothing runs by itself; what they ask for still happens.
 *   - A month's share is a number of small AI calls, worked out from what a month holds for them: their
 *     BeeZilla plan, or what they have really been using of their own AI. Every call is counted BEFORE
 *     it is made (one UPDATE that refuses at the limit), so the share is a ceiling, not a report.
 *   - It is spread over the month (three days ahead at most), so the first week can't eat it all. In
 *     the last three days before their AI plan starts over, whatever is left may be used: it would be
 *     gone anyway ("What day their plans expire, so that we can use some of their usage at the end").
 *   - It steps aside: once the person has used most of their day, BeeZilla waits for tomorrow.
 *   - The person's own rules about models hold here too: local only, a provider, a monthly budget.
 *   - What they asked for isn't taken from the share. But a talk about it goes on in the background with
 *     somebody they don't know, so that has a limit of its own for a day (A_DAY): however much a
 *     stranger has to say, it can't eat up a person's AI use.
 *
 * advocateThinks() is the only way the advocate reaches a model. scripts/test-sweep-advocate-share.ts.
 */
import type { Sql } from "@/lib/db";
import { shorten } from "@/lib/hive/public";
import { notFound, reply, said, wrongMethod, type PersonRoute } from "./door";
import { GIVES, gaveThisMonth, giveThisMonth, givenFor, poolOn } from "./generousPool";
import { chatCompletionFull, onlyOnKey } from "./llm";
import { selectModel } from "./modelPolicy";
import { readModelPrefs } from "./modelPrefs";
import { readMode } from "./openBoards";
import { costOf } from "./pricing";
import { asOwnTurn, newTurnId } from "./usageLedger";
import { overrideFor } from "./userKeys";
import { firstJson } from "./videoBook";

export const SHARES = [0, 3, 7, 10, 15, 20] as const;
export type Share = (typeof SHARES)[number];

/** The six choices, in the owner's order and meaning. Said by the settings page and getting started. */
export const CHOICES: ReadonlyArray<{ share: Share; name: string; says: string; warning?: string }> = [
  {
    share: 0, name: "Off", says: "BeeZilla answers what you say in the moment, and does nothing by itself.",
    warning: "At 0 BeeZilla isn't an agent that works for you behind the scenes. That probably makes it no better than any other AI agent out there.",
  },
  { share: 3, name: "Basic", says: "Now and then BeeZilla looks for a better way to do what you do." },
  { share: 7, name: "Significant", says: "BeeZilla looks regularly, in all three areas." },
  { share: 10, name: "Very significant", says: "BeeZilla is after something for you most days." },
  { share: 15, name: "Complex work", says: "For long, complicated work, and for earning as much as you can from what you're good at." },
  { share: 20, name: "Generous", says: "All of that, and a part of it helps new people get started with BeeZilla. Thank you." },
];

/** What it is spent on. The owner's three pillars. */
export const PILLARS = [
  { id: "efficiency", name: "Efficiency", says: "Better results for less: BeeZilla looks for better ways to do what you already do." },
  { id: "security", name: "Security", says: "With your yes, it checks that your set-up is safe and up to date." },
  { id: "opportunity", name: "Opportunity", says: "It finds people who can use what you're good at, for honey or in exchange." },
] as const;

/** However big the plan, BeeZilla never has a use for more than this. */
export const MOST_CALLS = 2000;
/** An own AI nobody has measured yet counts as at least this many calls a month. */
const OWN_FLOOR = 600;
/** The person's own day is theirs: from this part of it on, BeeZilla waits. */
const STEP_ASIDE = 0.7;
const AHEAD_DAYS = 3;
/** Small AI calls in a day for what they asked for and BeeZilla goes on with by itself, and for answering whoever writes to a card of theirs. */
export const A_DAY = { asked: 60, answering: 40 } as const;
const TIMEOUT_MS = Math.max(5_000, Number(process.env.BZ_ADVOCATE_TIMEOUT_MS) || 120_000);

const isShare = (v: unknown): v is Share => (SHARES as readonly number[]).includes(Number(v)) && v !== null && v !== "";
export interface Settings { share: Share; chosen: boolean; paused: boolean; renewsOn: number | null; exists: boolean }
export async function readShare(sql: Sql, userId: string): Promise<Settings> {
  const r = (await sql<{ share: number; chosen_at: unknown; paused: boolean; renews_on: number | null }>`
    SELECT share, chosen_at, paused, renews_on FROM buzzy_advocate WHERE user_id = ${userId} LIMIT 1`)[0];
  return { share: (r?.share ?? 0) as Share, chosen: !!r?.chosen_at, paused: !!r?.paused, renewsOn: r?.renews_on ?? null, exists: !!r };
}

// ── what a month holds ───────────────────────────────────────────────────

/** entitlements.ts opens the database when it loads, so it is only loaded when it is used (agentTalk.ts does the same). */
const plans = () => import("./entitlements");

export interface Month { base: number; own: boolean; dayLimit: number; dayUsed: number | null }
export async function monthFor(sql: Sql, userId: string): Promise<Month> {
  const { PLANS, getEntitlement, unitsInWindow } = await plans();
  const own = !!(await overrideFor(sql, userId));
  const plan = PLANS[(await getEntitlement(userId)).plan];
  const dayUsed = await unitsInWindow(userId, "inference").catch(() => null);
  if (!own) return { base: plan.inferencePerDay * 30, own, dayLimit: plan.inferencePerDay, dayUsed };
  const used = await sql<{ n: number }>`
    SELECT count(*) AS n FROM bz_usage
    WHERE user_id = ${userId} AND scope = 'inference' AND status = 'ok' AND code IS DISTINCT FROM 'advocate' AND created_at > now() - interval '30 days'`;
  return { base: Math.max(OWN_FLOOR, Number(used[0]?.n ?? 0)), own, dayLimit: plan.inferencePerDay, dayUsed };
}

/** A month's share in calls. Generous gives 5 of its 20 points to new people (generousPool.ts); on an own key nothing can be passed on, so all of it stays. */
export function callsFor(share: Share, base: number, own = false): number {
  const points = share === 20 && !own ? 20 - GIVES : share;
  return Math.min(MOST_CALLS, Math.floor((base * points) / 100));
}
/** The month being counted: from the day their AI plan starts over (or the first) to the day before the next one. */
export function periodOf(at: Date, renewsOn: number | null): { start: string; gone: number; long: number } {
  const day = (y: number, m: number) => new Date(Date.UTC(y, m, Math.min(renewsOn ?? 1, new Date(Date.UTC(y, m + 1, 0)).getUTCDate())));
  const [y, m] = [at.getUTCFullYear(), at.getUTCMonth()];
  const from = day(y, m).getTime() <= at.getTime() ? day(y, m) : day(y, m - 1);
  const to = day(from.getUTCFullYear(), from.getUTCMonth() + 1);
  const DAY = 86_400_000;
  return { start: from.toISOString().slice(0, 10), gone: Math.floor((at.getTime() - from.getTime()) / DAY) + 1, long: Math.round((to.getTime() - from.getTime()) / DAY) };
}
/** How much of the month's share may be used by now: spread out, a few days ahead, and all of it at the end. */
export function pacedBy(allowed: number, at: Date, renewsOn: number | null): number {
  const { gone, long } = periodOf(at, renewsOn);
  return Math.min(allowed, Math.ceil((allowed * (gone + AHEAD_DAYS)) / long));
}
async function usedIn(sql: Sql, userId: string, start: string): Promise<{ calls: number; tokens: number }> {
  const r = (await sql<{ calls: number; tokens: number }>`SELECT calls, tokens FROM buzzy_advocate_use WHERE user_id = ${userId} AND month = ${start} LIMIT 1`)[0];
  return { calls: Number(r?.calls ?? 0), tokens: Number(r?.tokens ?? 0) };
}

export type Standing = "working" | "resting" | "off" | "paused" | "lockdown";
export interface Allowance { status: Standing; says: string; settings: Settings; month: Month; allowed: number; used: number; left: number }
/** May BeeZilla work by itself for this person now, and if not, why not, in a sentence. */
export async function allowanceFor(sql: Sql, userId: string, at = new Date()): Promise<Allowance> {
  const settings = await readShare(sql, userId);
  const month = await monthFor(sql, userId);
  const allowed = callsFor(settings.share, month.base, month.own);
  const used = (await usedIn(sql, userId, periodOf(at, settings.renewsOn).start)).calls;
  const left = Math.max(0, pacedBy(allowed, at, settings.renewsOn) - used);
  const is = (status: Standing, says: string): Allowance => ({ status, says, settings, month, allowed, used, left });
  if ((await readMode(sql, userId)).mode === "lockdown") return is("lockdown", "Lockdown is on, so BeeZilla does nothing outside this account.");
  if (!settings.share) return is("off", settings.chosen ? "You chose 0, so BeeZilla only does what you ask, when you ask." : "BeeZilla does nothing by itself until you choose how much AI use it may spend.");
  if (settings.paused) return is("paused", "Paused. BeeZilla does nothing by itself until you start it again.");
  if (month.dayUsed === null) return is("resting", "BeeZilla can't read how much AI use is left today, so it waits.");
  if (month.dayUsed >= month.dayLimit * STEP_ASIDE) return is("resting", "You are using most of your AI today, so BeeZilla stays out of the way until there is room.");
  if (used >= allowed) return is("resting", "BeeZilla has used its share for this month. It goes on next month.");
  if (!left) return is("resting", "BeeZilla has used what it planned for today. It goes on tomorrow.");
  return is("working", "BeeZilla is working for you.");
}

// ── thinking: the one way to a model ─────────────────────────────────────

/** Count one call, if the share still has room. The row's lock makes the limit hold for two workers at once. */
async function takeOne(sql: Sql, userId: string, period: string, limit: number): Promise<boolean> {
  if (limit < 1) return false;
  const rows = await sql<{ calls: number }>`
    INSERT INTO buzzy_advocate_use AS u (user_id, month, calls) VALUES (${userId}, ${period}, 1)
    ON CONFLICT (user_id, month) DO UPDATE SET calls = u.calls + 1 WHERE u.calls < ${limit}
    RETURNING calls`;
  return rows.length > 0;
}

export type Thought = { ok: true; json: Record<string, unknown>; text: string } | { ok: false; code: string; says: string };
/** One more call of this day's `what`. False when the day has had its number of them. */
async function oneMoreToday(sql: Sql, userId: string, what: keyof typeof A_DAY): Promise<boolean> {
  const day = `${what}:${new Date().toISOString().slice(0, 10)}`;
  await sql`DELETE FROM buzzy_advocate_use WHERE user_id = ${userId} AND month LIKE ${what + ":%"} AND month < ${day}`;
  return takeOne(sql, userId, day, A_DAY[what]);
}

/**
 * One thought: a question to the model the person's settings allow, answered in JSON. Counted against
 * the share unless they asked for this themselves (`asked`): then it is their own use, like a turn.
 * `byItself`: it is about something they asked for, but they aren't there now. `answering`: a stranger
 * wrote first. Both have a limit for the day, and wait when the person needs their AI themselves.
 * An answer that is not JSON is asked for once more; after that it is a failure, said plainly. `plain`
 * is for the few that are a piece of writing: any words will do.
 */
export async function advocateThinks(
  sql: Sql, userId: string,
  q: { system: string; user: string; maxTokens?: number; temperature?: number; asked?: boolean; plain?: boolean; byItself?: boolean; answering?: boolean },
): Promise<Thought> {
  const own = await overrideFor(sql, userId);
  const prefs = await readModelPrefs(sql, userId);
  const picked = selectModel({
    jobType: "advocate", phase: "discovery", preference: prefs.preference, provider: prefs.provider, localOnly: prefs.localOnly,
    budgetCapCents: prefs.budgetCapCents, spentCents: prefs.spentCents,
  });
  if (picked.refused) return { ok: false, code: picked.refusedReason ?? "model_refused", says: "Your AI settings don't allow a model for this: " + picked.reason };

  const messages = [{ role: "system" as const, content: q.system }, { role: "user" as const, content: q.user }];
  const period = periodOf(new Date(), (await readShare(sql, userId)).renewsOn).start;
  for (let tries = 0; tries < 2; tries += 1) {
    if (q.answering && !(await oneMoreToday(sql, userId, "answering"))) return { ok: false, code: "answered_enough", says: "BeeZilla has answered enough on the Hive for today. It goes on tomorrow." };
    if (q.asked && q.byItself) {
      const { dayUsed, dayLimit } = await monthFor(sql, userId);
      if (dayUsed === null || dayUsed >= dayLimit * STEP_ASIDE) return { ok: false, code: "no_share_left", says: "You are using most of your AI today, so BeeZilla stays out of the way until there is room." };
      if (!q.answering && !(await oneMoreToday(sql, userId, "asked"))) return { ok: false, code: "no_share_left", says: "BeeZilla has done enough thinking about this for today. It goes on tomorrow." };
    }
    if (!q.asked) {
      const a = await allowanceFor(sql, userId);
      if (a.status !== "working" || !(await takeOne(sql, userId, period, a.used + a.left))) return { ok: false, code: "no_share_left", says: a.says };
    }
    const done = await oneCall(sql, userId, period, own, picked.model || undefined, messages, q.maxTokens ?? 700, q.temperature ?? 0.3);
    if (!done.ok) return done;
    if (q.plain && done.text.trim()) return { ok: true, json: {}, text: done.text.trim() };
    const json = firstJson(done.text);
    if (json) return { ok: true, json, text: done.text };
    messages.push({ role: "assistant" as never, content: done.text.slice(0, 2000) }, { role: "user", content: "Answer again with only the JSON object, nothing before or after it." });
  }
  return { ok: false, code: "unreadable", says: "The AI's answer couldn't be read." };
}

async function oneCall(
  sql: Sql, userId: string, period: string, own: Awaited<ReturnType<typeof overrideFor>>, model: string | undefined,
  messages: Parameters<typeof chatCompletionFull>[0], maxTokens: number, temperature: number,
): Promise<{ ok: true; text: string } | { ok: false; code: string; says: string }> {
  const { recordUsage, reserveInference } = await plans();
  const slot = await reserveInference({ userId, model: own ? undefined : model });
  if (!slot.ok) return { ok: false, code: slot.code ?? "quota_exhausted", says: "There is no AI use left on your plan right now." };
  try {
    const done = await onlyOnKey(own, () => asOwnTurn({ userId, turnId: newTurnId() }, () =>
      chatCompletionFull(messages, { model, maxTokens, temperature, timeoutMs: TIMEOUT_MS })));
    const costUsd = await costOf(done.model, done.usage?.promptTokens, done.usage?.completionTokens).catch(() => null);
    await recordUsage({ userId, scope: "inference", units: 1, ms: done.latencyMs, status: "ok", code: "advocate", model: done.model, usage: done.usage, costUsd, reservationId: slot.reservationId });
    await sql`
      INSERT INTO buzzy_advocate_use AS u (user_id, month, calls, tokens, cost_usd) VALUES (${userId}, ${period}, 0, ${done.usage?.totalTokens ?? 0}, ${costUsd})
      ON CONFLICT (user_id, month) DO UPDATE SET tokens = u.tokens + EXCLUDED.tokens, cost_usd = COALESCE(u.cost_usd, 0) + COALESCE(EXCLUDED.cost_usd, 0)`;
    return { ok: true, text: done.content };
  } catch (e) {
    await recordUsage({ userId, scope: "inference", units: 0, ms: 0, status: "failed", code: "advocate", model, reservationId: slot.reservationId });
    console.warn("[advocate] a thought failed:", e instanceof Error ? e.message : e);
    return { ok: false, code: "model_failed", says: "The AI didn't answer. BeeZilla tries again later." };
  }
}

// ── what it did, in sentences ────────────────────────────────────────────

/** Write down one thing BeeZilla did, in a sentence for the person. Only the newest 500 are kept. */
export async function tellWhat(sql: Sql, userId: string, what: string, says: string, at: { goal?: string | null; talk?: string | null } = {}): Promise<void> {
  await sql`INSERT INTO buzzy_advocate_log (user_id, what, says, goal_id, talk_id) VALUES (${userId}, ${what}, ${shorten(says, 500)}, ${at.goal ?? null}, ${at.talk ?? null})`;
  await sql`
    DELETE FROM buzzy_advocate_log WHERE user_id = ${userId}
      AND id < (SELECT min(id) FROM (SELECT id FROM buzzy_advocate_log WHERE user_id = ${userId} ORDER BY id DESC LIMIT 500) newest)`;
}
export async function lately(sql: Sql, userId: string, most = 20): Promise<Array<{ at: string; what: string; says: string }>> {
  const rows = await sql<{ at: unknown; what: string; says: string }>`
    SELECT at, what, says FROM buzzy_advocate_log WHERE user_id = ${userId} ORDER BY id DESC LIMIT ${most}`;
  return rows.map((r) => ({ at: new Date(String(r.at)).toISOString(), what: r.what, says: r.says }));
}

// ── the settings ─────────────────────────────────────────────────────────

const about = (n: number) => (n >= 1000 ? `about ${(Math.round(n / 100) * 100).toLocaleString("en-US")}` : n >= 100 ? `about ${Math.round(n / 10) * 10}` : `${n}`);
/** Put this month's gift in the pool for new people, for someone who is on Generous and has something that may be passed on. */
export async function giveIfGenerous(sql: Sql, userId: string): Promise<void> {
  const a = await allowanceFor(sql, userId);
  if (a.settings.share !== 20 || a.month.own || a.status === "paused" || a.status === "lockdown") return;
  if (await gaveThisMonth(sql, userId)) return;
  const gave = await giveThisMonth(sql, userId, a.month.base);
  if (gave) await tellWhat(sql, userId, "gave_away", `Put ${gave} small AI calls aside for people who are new to BeeZilla. Thank you.`);
}
/** What Generous means for this person: on their own AI, or with the pool switched off, nothing is passed on, and it says so. */
function generousSays(own: boolean): string {
  if (own) return "For as much as BeeZilla can do for you. What you use of your own AI can't be passed on, so all of it is for you.";
  return poolOn() ? CHOICES.at(-1)!.says : "For as much as BeeZilla can do for you.";
}
export async function shareView(sql: Sql, userId: string): Promise<Record<string, unknown>> {
  const a = await allowanceFor(sql, userId);
  const gave = a.settings.share === 20 ? await gaveThisMonth(sql, userId) : 0;
  return {
    ok: true,
    share: a.settings.share, chosen: a.settings.chosen, paused: a.settings.paused, renewsOn: a.settings.renewsOn,
    choices: CHOICES.map((c) => ({
      ...c, calls: callsFor(c.share, a.month.base, a.month.own),
      ...(c.share === 20 ? { says: generousSays(a.month.own), gives: a.month.own || !poolOn() ? 0 : givenFor(a.month.base) } : {}),
    })), pillars: PILLARS,
    use: {
      calls: a.used, allowed: a.allowed, left: Math.max(0, a.allowed - a.used), gave,
      says: !a.settings.share ? "" : (a.used ? `${about(a.used)} of ${about(a.allowed)} small AI calls used this month.` : `Up to ${about(a.allowed)} small AI calls a month.`)
        + (gave ? ` ${gave} more went to new people.` : ""),
    },
    status: a.status, says: a.says, lately: await lately(sql, userId),
  };
}

/** Told when the person changes something, so the worker need not wait for its next round (advocateWorker.ts sets it). */
let wakeUp: (userId: string) => void = () => {};
export const onWake = (fn: (userId: string) => void): void => { wakeUp = fn; };
/** Work for this person now rather than later. */
export async function workNow(sql: Sql, userId: string): Promise<void> {
  await sql`
    INSERT INTO buzzy_advocate (user_id, next_at) VALUES (${userId}, now())
    ON CONFLICT (user_id) DO UPDATE SET next_at = now()`;
  wakeUp(userId);
}

export async function setShare(sql: Sql, userId: string, body: Record<string, unknown>) {
  const has = (k: string) => Object.hasOwn(body, k);
  if (has("share") && !isShare(body.share)) return said(400, "bad_share", `Choose one of ${SHARES.join(", ")}.`);
  if (has("paused") && typeof body.paused !== "boolean") return said(400, "bad_paused", "paused is true or false.");
  const day = body.renewsOn;
  if (has("renewsOn") && day !== null && !(Number.isInteger(day) && Number(day) >= 1 && Number(day) <= 31)) return said(400, "bad_day", "The day is a number from 1 to 31.");
  if (!has("share") && !has("paused") && !has("renewsOn")) return said(400, "nothing_to_change", "Send share, paused or renewsOn.");
  await sql`INSERT INTO buzzy_advocate (user_id) VALUES (${userId}) ON CONFLICT (user_id) DO NOTHING`;
  if (has("share")) await sql`UPDATE buzzy_advocate SET share = ${Number(body.share)}, chosen_at = now(), paused = false, next_at = now(), updated_at = now() WHERE user_id = ${userId}`;
  if (has("paused")) await sql`UPDATE buzzy_advocate SET paused = ${body.paused === true}, next_at = now(), updated_at = now() WHERE user_id = ${userId}`;
  if (has("renewsOn")) await sql`UPDATE buzzy_advocate SET renews_on = ${day === null ? null : Number(day)}, updated_at = now() WHERE user_id = ${userId}`;
  await giveIfGenerous(sql, userId);
  wakeUp(userId);
  return reply(200, await shareView(sql, userId));
}

export const advocateRoute: PersonRoute = async (sql, userId, method, rest, body) => {
  if (rest === "") {
    if (method === "GET") return reply(200, await shareView(sql, userId));
    if (method === "PUT") return setShare(sql, userId, body);
    return wrongMethod("GET or PUT");
  }
  if (rest === "now") {
    if (method !== "POST") return wrongMethod("POST");
    const a = await allowanceFor(sql, userId);
    if (a.status !== "working") return said(409, a.status, a.says);
    await workNow(sql, userId);
    return reply(200, { ok: true, says: "BeeZilla is having a look." });
  }
  return notFound();
};
