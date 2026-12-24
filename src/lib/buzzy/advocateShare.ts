/**
 * How much AI use BeeZilla may spend on its own, and the one place it is spent.
 *
 * Decided 2026-12-23 (issue #874): the person chooses which part of their month's AI use BeeZilla may
 * spend for them, from six sizes, and BeeZilla works out what it can use without getting in their way.
 *
 * So:
 *   - 0 until the person chooses. At 0 nothing runs by itself; what they ask for still happens.
 *   - A month's share is a number of small AI calls, worked out from what a month holds for them: their
 *     BeeZilla plan, or the size of the plan they pay for elsewhere, if they said (ownPlan.ts). Never from
 *     how much they use: that made it take most from those who had least left. Every call is counted BEFORE
 *     it is made (one UPDATE that refuses at the limit), so the share is a ceiling, not a report.
 *   - It is spread over the month (three days ahead at most), so the first week can't eat it all. With an AI
 *     plan of their own whose day they typed in, most of it waits for the last third of the month: by then it
 *     shows what is left over. In the last three days whatever is left may be used: it would be
 *     gone anyway once the plan starts over.
 *   - It steps aside: once the person has used most of their day, BeeZilla waits for tomorrow. With an AI
 *     plan of their own it also stays away when they are using about all of it, when the provider said the
 *     limit was reached, and altogether when the plan is a small one, which has nothing to spare.
 *   - Generous gives a quarter of its share to new people (generousPool.ts), of BeeZilla's own AI only. On an
 *     AI key of their own nothing can be passed on, so all of it is theirs.
 *   - The person's own rules about models hold here too: local only, a provider, a monthly budget.
 *   - What they asked for isn't taken from the share. But a talk about it goes on in the background with
 *     somebody they don't know, so that has a limit of its own for a day (A_DAY): however much a
 *     stranger has to say, it can't eat up a person's AI use.
 *
 * advocateThinks() is the only way the advocate reaches a model. scripts/test-sweep-advocate-share.ts.
 */
import type { Sql } from "@/lib/db";
import { honeyOn, shorten } from "@/lib/hive/public";
import { opensAt } from "./boardRecipes";
import { notFound, reply, said, wrongMethod, type PersonRoute } from "./door";
import { GIVES, gaveThisMonth, giveThisMonth, givenFor, poolOn } from "./generousPool";
import { chatCompletionFull, onlyOnKey } from "./llm";
import { selectModel } from "./modelPolicy";
import { readModelPrefs } from "./modelPrefs";
import { readMode } from "./openBoards";
import { PLAN_SIZES, baseOf, isPlanSize, limitedUntil, onOwnPlan, usesAboutAll, type PlanSize } from "./ownPlan";
import { costOf } from "./pricing";
import { computerAi } from "./thisComputer";
import { asOwnTurn, newTurnId } from "./usageLedger";
import { overrideFor } from "./userKeys";
import { firstJson } from "./videoBook";

export const SHARES = [0, 3, 7, 10, 15, 20] as const;
export type Share = (typeof SHARES)[number];

/** The six choices, from none to the most. Said by the settings page and getting started. */
export const CHOICES: ReadonlyArray<{ share: Share; name: string; says: string; warning?: string }> = [
  {
    share: 0, name: "Off", says: "BeeZilla answers what you say in the moment, and does nothing by itself.",
    warning: "At 0 BeeZilla isn't an agent that works for you behind the scenes. That probably makes it no better than any other AI agent out there.",
  },
  { share: 3, name: "Basic", says: "Now and then BeeZilla looks for a better way to do what you do." },
  { share: 7, name: "Significant", says: "BeeZilla looks regularly, in all three areas." },
  { share: 10, name: "Very significant", says: "BeeZilla is after something for you most days." },
  { share: 15, name: "Complex work", says: "For long, complicated work, and for earning as much as you can from what you're good at." },
  { share: 20, name: "Generous", says: "As much for you as at 15, and the other quarter helps new people get started with BeeZilla. Thank you." },
];

/** What matters more to somebody when BeeZilla compares offers (advocate.ts compareOffers). Never asked, only offered. */
export type Cares = "price" | "speed";
export const CARES: ReadonlyArray<{ id: Cares; name: string }> = [{ id: "price", name: "Free or cheap first" }, { id: "speed", name: "Fastest or best first" }];

/** What it is spent on: the three pillars. */
export const PILLARS = [
  { id: "efficiency", name: "Efficiency", says: "Better results for less: BeeZilla looks for better ways to do what you already do." },
  { id: "security", name: "Security", says: "With your yes, it checks that your set-up is safe and up to date." },
  { id: "opportunity", name: "Opportunity", says: "It finds people who can use what you're good at, for honey or in exchange." },
] as const;
/** The fourth one, only for somebody whose share really does this. */
const NEW_PEOPLE = { id: "new_people", name: "New people", says: "A quarter of it helps people who are new here. No names, on either side." } as const;

/** However big the plan, BeeZilla never has a use for more than this. */
export const MOST_CALLS = 2000;
/** The person's own day is theirs: from this part of it on, BeeZilla waits. */
const STEP_ASIDE = 0.7;
const AHEAD_DAYS = 3;
/** Small AI calls in a day for what they asked for and BeeZilla goes on with by itself, and for answering whoever writes to a card of theirs. `pressed`: how often "Look now" looks again. */
export const A_DAY = { asked: 60, answering: 40, pressed: 12 } as const;
const TIMEOUT_MS = Math.max(5_000, Number(process.env.BZ_ADVOCATE_TIMEOUT_MS) || 120_000);

const isShare = (v: unknown): v is Share => (SHARES as readonly number[]).includes(Number(v)) && v !== null && v !== "";
export interface Settings { share: Share; chosen: boolean; paused: boolean; renewsOn: number | null; planSize: PlanSize | null; cares: Cares | null; exists: boolean }
export async function readShare(sql: Sql, userId: string): Promise<Settings> {
  const r = (await sql<{ share: number; chosen_at: unknown; paused: boolean; renews_on: number | null; plan_size: PlanSize | null; cares: Cares | null }>`
    SELECT share, chosen_at, paused, renews_on, plan_size, cares FROM buzzy_advocate WHERE user_id = ${userId} LIMIT 1`)[0];
  return { share: (r?.share ?? 0) as Share, chosen: !!r?.chosen_at, paused: !!r?.paused, renewsOn: r?.renews_on ?? null, planSize: r?.plan_size ?? null, cares: r?.cares ?? null, exists: !!r };
}

// ── what a month holds ───────────────────────────────────────────────────

/** entitlements.ts opens the database when it loads, so it is only loaded when it is used (agentTalk.ts does the same). */
const plans = () => import("./entitlements");

export interface Month { base: number; own: boolean; dayLimit: number; dayUsed: number | null }
export async function monthFor(sql: Sql, userId: string): Promise<Month> {
  const { PLANS, getEntitlement, unitsInWindow } = await plans();
  const own = await onOwnPlan(sql, userId);
  // In the app on a computer, on the BeeZilla account, the plan is only known at the gateway. This counts on the
  // least it can be, the free one, whatever the launcher set for the app itself.
  const plan = ["account", "expired"].includes(computerAi() ?? "") ? PLANS.free : PLANS[(await getEntitlement(userId)).plan];
  const dayUsed = await unitsInWindow(userId, "inference").catch(() => null);
  // With a key of its own there nothing of BeeZilla's plan is used, so its day has no end here.
  const dayLimit = computerAi() === "own" ? Number.MAX_SAFE_INTEGER : plan.inferencePerDay;
  return { base: own ? baseOf((await readShare(sql, userId)).planSize) : plan.inferencePerDay * 30, own, dayLimit, dayUsed };
}

/** A month's share in calls. Generous gives 5 of its 20 points to new people (generousPool.ts). `keeps`: nothing can be passed on (an AI key of their own, or no pool), so all of it stays. */
export function callsFor(share: Share, base: number, keeps = false): number {
  const points = share === 20 && !keeps ? 20 - GIVES : share;
  return Math.min(MOST_CALLS, Math.floor((base * points) / 100));
}
/** The month being counted: from the day their AI plan starts over (or the first) to the day before the next one. */
export function periodOf(at: Date, renewsOn: number | null): { start: string; next: string; gone: number; long: number } {
  const day = (y: number, m: number) => new Date(Date.UTC(y, m, Math.min(renewsOn ?? 1, new Date(Date.UTC(y, m + 1, 0)).getUTCDate())));
  const [y, m] = [at.getUTCFullYear(), at.getUTCMonth()];
  const from = day(y, m).getTime() <= at.getTime() ? day(y, m) : day(y, m - 1);
  const to = day(from.getUTCFullYear(), from.getUTCMonth() + 1);
  const DAY = 86_400_000;
  return { start: from.toISOString().slice(0, 10), next: to.toISOString().slice(0, 10), gone: Math.floor((at.getTime() - from.getTime()) / DAY) + 1, long: Math.round((to.getTime() - from.getTime()) / DAY) };
}
/**
 * How much of the month's share may be used by now: spread out, a few days ahead, and all of it at the end.
 * `waits`: a plan of their own, whose day they typed in. Then a quarter is for the first two thirds of the
 * month and the rest for the last third, when it shows what they leave over.
 */
export function pacedBy(allowed: number, at: Date, renewsOn: number | null, waits = false): number {
  const { gone, long } = periodOf(at, renewsOn);
  if (!waits) return Math.min(allowed, Math.ceil((allowed * (gone + AHEAD_DAYS)) / long));
  const early = (long * 2) / 3;
  const part = gone <= early ? (0.25 * gone) / early : 0.25 + (0.75 * (gone - early)) / (long - AHEAD_DAYS - early);
  return Math.min(allowed, Math.ceil(allowed * part));
}
async function usedIn(sql: Sql, userId: string, start: string): Promise<{ calls: number; tokens: number }> {
  const r = (await sql<{ calls: number; tokens: number }>`SELECT calls, tokens FROM buzzy_advocate_use WHERE user_id = ${userId} AND month = ${start} LIMIT 1`)[0];
  return { calls: Number(r?.calls ?? 0), tokens: Number(r?.tokens ?? 0) };
}

export type Standing = "working" | "resting" | "off" | "paused" | "lockdown";
export interface Allowance { status: Standing; says: string; settings: Settings; month: Month; allowed: number; used: number; left: number }
const dayName = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" });
/** May BeeZilla work by itself for this person now, and if not, why not, in a sentence. */
export async function allowanceFor(sql: Sql, userId: string, at = new Date()): Promise<Allowance> {
  const settings = await readShare(sql, userId);
  const month = await monthFor(sql, userId);
  const allowed = callsFor(settings.share, month.base, month.own || !poolOn());
  const period = periodOf(at, settings.renewsOn);
  const used = (await usedIn(sql, userId, period.start)).calls;
  const left = Math.max(0, pacedBy(allowed, at, settings.renewsOn, month.own && settings.renewsOn !== null) - used);
  const is = (status: Standing, says: string): Allowance => ({ status, says, settings, month, allowed, used, left });
  if ((await readMode(sql, userId)).mode === "lockdown") return is("lockdown", "Lockdown is on, so BeeZilla does nothing outside this account.");
  if (!settings.share) return is("off", settings.chosen ? "You chose 0, so BeeZilla only does what you ask, when you ask." : "BeeZilla does nothing by itself until you choose how much AI use it may spend.");
  if (settings.paused) return is("paused", "Paused. BeeZilla does nothing by itself until you start it again.");
  const silent = nobodyAnswers();
  if (silent) return is("resting", silent);
  if (tooSmall(settings, month.own)) return is("resting", "Your AI plan is a small one, so BeeZilla leaves all of it to you and does nothing by itself. What you ask for, it still does.");
  if (month.dayUsed === null) return is("resting", "BeeZilla can't read how much AI use is left today, so it waits.");
  if (month.own) {
    const limit = await atTheirLimit(sql, userId, settings, at);
    if (limit) return is("resting", limit);
    if (await usesAboutAll(sql, userId, settings.planSize, period, at)) {
      return is("resting", settings.planSize ? "You are using about all of your AI plan, so BeeZilla leaves it to you."
        : "You use your AI a lot this month, so BeeZilla leaves it to you. If your plan holds more than this, say on Privacy and approvals about how much you pay for it.");
    }
  }
  if (month.dayUsed >= month.dayLimit * STEP_ASIDE) return is("resting", "You are using most of your AI today, so BeeZilla stays out of the way until there is room.");
  if (used >= allowed) return is("resting", "BeeZilla has used its share for this month. It goes on next month.");
  if (!left) return is("resting", "BeeZilla has used what it planned for now. It goes on in a while.");
  return is("working", "BeeZilla is working for you.");
}
/** In the app on a computer: is there an AI to think with right now? Why not, in a sentence, or null. Asked before a call is counted. */
function nobodyAnswers(): string | null {
  const ai = computerAi();
  if (ai === "expired") return "The connection to your BeeZilla account ran out on this computer. It comes back when you write to BeeZilla.";
  return ai === "none" ? "No AI is connected on this computer yet, so BeeZilla can't work for you. Connect your BeeZilla account or a key of your own in Settings." : null;
}
/** A plan of up to $20 a month has nothing to spare: BeeZilla does nothing by itself there. */
const tooSmall = (s: Settings, own: boolean): boolean => own && s.planSize === "small";
/** Their provider said the limit was reached: until when BeeZilla waits, in a sentence. Null when it didn't. */
async function atTheirLimit(sql: Sql, userId: string, s: Settings, at = new Date()): Promise<string | null> {
  const l = await limitedUntil(sql, userId, at, (from) => (s.renewsOn === null ? null : new Date(periodOf(from, s.renewsOn).next + "T00:00:00Z")));
  if (!l) return null;
  return l.whole ? `Your AI provider said that your plan is used up, so BeeZilla waits until it starts over on ${dayName(l.until)}.`
    : "Your AI provider said that a limit was reached, so BeeZilla stays away from it for a day.";
}
/** Does BeeZilla work by itself for this person at all? What it put up of its own idea stays up only then. */
export async function worksByItself(sql: Sql, userId: string): Promise<boolean> {
  const s = await readShare(sql, userId);
  return s.share > 0 && !s.paused && !(s.planSize === "small" && (await onOwnPlan(sql, userId)));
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

/** Count something BeeZilla does by itself that isn't a thought but costs something too (a web search). False: there is no room for it now. */
export async function countOne(sql: Sql, userId: string): Promise<boolean> {
  const a = await allowanceFor(sql, userId);
  return a.status === "working" && takeOne(sql, userId, periodOf(new Date(), a.settings.renewsOn).start, a.used + a.left);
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

  const silent = own ? null : nobodyAnswers();
  if (silent) return { ok: false, code: "model_failed", says: silent };
  const messages = [{ role: "system" as const, content: q.system }, { role: "user" as const, content: q.user }];
  const period = periodOf(new Date(), (await readShare(sql, userId)).renewsOn).start;
  for (let tries = 0; tries < 2; tries += 1) {
    if (q.answering && !(await oneMoreToday(sql, userId, "answering"))) return { ok: false, code: "answered_enough", says: "BeeZilla has answered enough on the Hive for today. It goes on tomorrow." };
    if (q.asked && q.byItself) {
      const { own: theirs, dayUsed, dayLimit } = await monthFor(sql, userId);
      const limit = theirs ? await atTheirLimit(sql, userId, await readShare(sql, userId)) : null;
      if (limit) return { ok: false, code: "no_share_left", says: limit };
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
export async function lately(sql: Sql, userId: string, most = 20): Promise<Array<{ at: string; what: string; says: string; link?: { label: string; href: string } }>> {
  // Something they got is still there, or it isn't: only then can it be opened.
  const rows = await sql<{ at: unknown; what: string; says: string; skill: string | null; kind: string; fingerprint: string | null }>`
    SELECT l.at, l.what, l.says, s.id AS skill, s.kind, s.fingerprint FROM buzzy_advocate_log l
    LEFT JOIN buzzy_advocate_talks t ON l.what = 'got' AND t.user_id = l.user_id AND t.id = l.talk_id
    LEFT JOIN buzzy_skills s ON s.user_id = l.user_id AND s.id = t.skill_id
    WHERE l.user_id = ${userId} ORDER BY l.id DESC LIMIT ${most}`;
  return rows.map((r) => ({
    at: new Date(String(r.at)).toISOString(), what: r.what, says: r.says, ...(r.skill ? { link: opensAt(userId, { id: r.skill, kind: r.kind, fingerprint: r.fingerprint }) } : {}),
  }));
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
  const { own } = a.month;
  // On their own AI, or with the pool switched off, nothing is passed on.
  const keeps = own || !poolOn();
  const gave = a.settings.share === 20 ? await gaveThisMonth(sql, userId) : 0;
  return {
    ok: true,
    share: a.settings.share, chosen: a.settings.chosen, paused: a.settings.paused, renewsOn: a.settings.renewsOn,
    own, planSize: a.settings.planSize, sizes: PLAN_SIZES.map(({ id, name }) => ({ id, name })), cares: a.settings.cares, caresAbout: CARES,
    choices: CHOICES.map((c) => ({
      ...c, calls: callsFor(c.share, a.month.base, keeps),
      ...(c.share === 20 ? { says: generousSays(own), gives: keeps ? 0 : givenFor(a.month.base) } : {}),
    })),
    pillars: [
      ...PILLARS.map((p) => (p.id === "opportunity" && !honeyOn() ? { ...p, says: "It finds people who can use what you're good at, for free or in exchange." } : p)),
      ...(a.settings.share === 20 && !keeps ? [NEW_PEOPLE] : []),
    ],
    use: {
      calls: a.used, allowed: a.allowed, left: Math.max(0, a.allowed - a.used), gave,
      says: !a.allowed ? "" : (a.used ? `${about(a.used)} of ${about(a.allowed)} small AI calls used this month.` : `Up to ${about(a.allowed)} small AI calls a month.`)
        + (gave ? ` ${gave} more are put aside for new people.` : ""),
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
  if (has("planSize") && body.planSize !== null && !isPlanSize(body.planSize)) return said(400, "bad_size", `planSize is one of ${PLAN_SIZES.map((p) => p.id).join(", ")}, or null.`);
  if (has("cares") && body.cares !== null && !CARES.some((c) => c.id === body.cares)) return said(400, "bad_cares", "cares is price, speed or null.");
  if (!["share", "paused", "renewsOn", "planSize", "cares"].some(has)) return said(400, "nothing_to_change", "Send share, paused, renewsOn, planSize or cares.");
  await sql`INSERT INTO buzzy_advocate (user_id) VALUES (${userId}) ON CONFLICT (user_id) DO NOTHING`;
  if (has("share")) await sql`UPDATE buzzy_advocate SET share = ${Number(body.share)}, chosen_at = now(), paused = false, next_at = now(), updated_at = now() WHERE user_id = ${userId}`;
  if (has("paused")) await sql`UPDATE buzzy_advocate SET paused = ${body.paused === true}, next_at = now(), updated_at = now() WHERE user_id = ${userId}`;
  if (has("renewsOn")) await sql`UPDATE buzzy_advocate SET renews_on = ${day === null ? null : Number(day)}, updated_at = now() WHERE user_id = ${userId}`;
  if (has("planSize")) await sql`UPDATE buzzy_advocate SET plan_size = ${body.planSize as string | null}, next_at = now(), updated_at = now() WHERE user_id = ${userId}`;
  if (has("cares")) await sql`UPDATE buzzy_advocate SET cares = ${body.cares as string | null}, updated_at = now() WHERE user_id = ${userId}`;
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
    // Their press means now, not when the hours between two looks are over. A few times a day, and what was looked at a moment ago stays.
    let says = "BeeZilla has looked often enough for today. It goes on by itself.";
    if (await oneMoreToday(sql, userId, "pressed")) {
      const again = await sql`UPDATE buzzy_advocate_goals SET looked_at = NULL WHERE user_id = ${userId} AND state = 'on' AND looked_at < now() - interval '10 minutes' RETURNING 1`;
      const justNow = await sql`SELECT 1 FROM buzzy_advocate_goals WHERE user_id = ${userId} AND state = 'on' AND looked_at IS NOT NULL LIMIT 1`;
      says = !again.length && justNow.length ? "BeeZilla looked around only a few minutes ago. Press again in ten minutes if you like." : "BeeZilla is having a look.";
      await sql`UPDATE buzzy_advocate SET thought_on = NULL WHERE user_id = ${userId}`;
    }
    await workNow(sql, userId);
    return reply(200, { ok: true, says });
  }
  return notFound();
};
