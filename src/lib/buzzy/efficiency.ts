/**
 * Less wasted AI use, time and money: the first pillar (advocateShare.ts), read from the person's own numbers.
 *
 * Owner, 2026-12-23 (issue #874): "The one pillar is efficiency. How do we help the person be more efficient?" and
 * "that second pillar is about gaining value… the first pillar is reducing expenses." And: "they're good at logos and
 * infographics, but… I keep going back and forth."
 *
 * About once a month, when BeeZilla works by itself, code looks at what the account already holds. No model and no
 * network: nothing leaves, so nobody is asked before it looks. It looks for these, in this order, and says ONE thing:
 *   - a scheduled job whose drafts nobody ever did anything with (each run uses AI): shall I turn it off?
 *   - one kind of work that needs many changes: it becomes a need, and the ordinary question about the Hive;
 *   - the same request again and again, on a rhythm: shall I make it a scheduled job?
 *   - short answers from a dear AI, where the person's own cheaper one answers the same size of thing (own key only);
 *   - the same request again and again without a rhythm: a recipe would hold it.
 *
 * What it says is one sentence with the numbers in it, and only when they really show it (ENOUGH). It never says what
 * would be saved: that isn't in the numbers. What it can't see it says it can't see (nothing records whether a
 * draft was opened). The same thing isn't brought up again within a year.
 *
 * Private things stay out, whole conversations at a time (privacyFirst.ts and privacySort.ts, as for Opportunities):
 * one with something private in it doesn't count at all, nor one that the rules can't place, and what is written down about a suggestion is the kind of
 * work ("infographic") and never words of theirs. Which kind of work something is, skillMatch.ts says. That is English only.
 *
 * Tested by scripts/test-sweep-efficiency.ts.
 */
import type { Sql } from "@/lib/db";
import { HiveNo, shorten, type Topic } from "@/lib/hive/public";
import type { Round } from "./advocate";
import { askFirst, standingAnswers, whenApproved } from "./approvals";
import { workConversations, type Talk } from "./openBoards";
import { PRIVATE_TITLE, makeGeneral, privateIn } from "./privacyFirst";
import { createScheduledJob, setScheduledEnabled } from "./scheduled";
import { askedOf, topicOf, unitsOf } from "./skillMatch";
import { overrideFor } from "./userKeys";

/** Asking for a change to what was just made. */
export const AGAIN = /^(?:again|no\b|not (?:like|that|quite)|change|make it|redo|try again|still|wrong|that'?s not|fix|another|less|more|shorter|longer|bigger|smaller|same)/i;

/** What the numbers have to be before anything is said. */
export const ENOUGH = {
  days: 60,
  /** Drafts of one scheduled job, all of them left as they came. */
  drafts: 4,
  /** Changes asked for on one kind of work, over this many conversations, and this many for each thing asked for. */
  changes: 8, conversations: 3, each: 2,
  /** The same request: on this many different days (daily ones: more), and nearly the same words. */
  repeats: 4, daily: 7, without: 5, alike: 0.6,
  /** Short answers of one AI in 30 days, what they cost together, and how much dearer each is than the other's. */
  short: 20, cents: 100, times: 3,
} as const;
/** The day after a suggestion, and after a look that showed nothing, until the next look. */
const EVERY_DAYS = 30;
const LOOK_AGAIN_DAYS = 7;
const MARK = "efficiency:";

// ── when ─────────────────────────────────────────────────────────────────

/** Kept beside the counts of what was used (buzzy_advocate_use), as "efficiency:<day>:<what was suggested>". One line a look. */
async function looks(sql: Sql, userId: string): Promise<Array<{ day: string; what: string }>> {
  const rows = await sql<{ month: string }>`SELECT month FROM buzzy_advocate_use WHERE user_id = ${userId} AND month LIKE ${MARK + "%"} ORDER BY month DESC`;
  return rows.map((r) => ({ day: r.month.slice(MARK.length, MARK.length + 10), what: r.month.slice(MARK.length + 11) }));
}
const daysAgo = (day: string): number => (Date.now() - Date.parse(day)) / 86_400_000;
async function wroteDown(sql: Sql, userId: string, what: string): Promise<void> {
  const day = (d: Date) => MARK + d.toISOString().slice(0, 10);
  await sql`DELETE FROM buzzy_advocate_use WHERE user_id = ${userId} AND month LIKE ${MARK + "%"} AND (month < ${day(new Date(Date.now() - 365 * 86_400_000))} OR month LIKE ${MARK + "%:"})`;
  await sql`INSERT INTO buzzy_advocate_use (user_id, month) VALUES (${userId}, ${`${day(new Date())}:${what}`}) ON CONFLICT (user_id, month) DO NOTHING`;
}

// ── what the account holds ───────────────────────────────────────────────

interface Request { thing: string; session: string; at: Date; text: string; changes: number }
interface Answer { model: string; cost: number; prompt: number }
interface Work { requests: Request[]; answers: Answer[] }

/** Let whoever else is waiting go first: this reads two months of somebody's messages, between other people's requests. */
const breathe = () => new Promise<void>((r) => { setImmediate(r); });

/** What they asked for and what it cost to answer, in the conversations that are plainly about work. */
async function workOf(sql: Sql, userId: string): Promise<Work> {
  const said = await sql<{ session_id: string; title: string | null; role: string; content: string; created_at: unknown; model: string | null; prompt_tokens: number | null; completion_tokens: number | null; cost_usd: unknown }>`
    SELECT m.session_id, s.title, m.role, CASE WHEN m.role = 'user' THEN left(m.content, 1200) ELSE '' END AS content, m.created_at, m.model, m.prompt_tokens, m.completion_tokens, m.cost_usd
    FROM (SELECT * FROM buzzy_chat_messages WHERE user_id = ${userId} AND role IN ('user', 'assistant') AND session_id IS NOT NULL
      AND created_at > now() - ${ENOUGH.days}::int * interval '1 day' ORDER BY created_at DESC, id DESC LIMIT 4000) m
    JOIN buzzy_sessions s ON s.id = m.session_id AND s.user_id = ${userId}
    ORDER BY m.created_at, m.id`;
  const talks = new Map<string, typeof said>();
  for (const m of said) { const t = talks.get(m.session_id); if (t) t.push(m); else talks.set(m.session_id, [m]); }
  const plain = await workConversations(sql, userId, await sql<Talk>`
    SELECT id, title, summary, job_id, updated_at AS at FROM buzzy_sessions WHERE user_id = ${userId} AND id = ANY(${[...talks.keys()]}::text[])`);
  const work: Work = { requests: [], answers: [] };
  for (const [session, all] of talks) {
    const title = String(all[0]!.title ?? "");
    if (!plain.has(session) || title === PRIVATE_TITLE || privateIn(title).length) continue;
    let clean = true;
    for (const [i, m] of all.entries()) { if (i % 100 === 0) await breathe(); if (privateIn(m.content).length) { clean = false; break; } }
    if (!clean) continue;
    let now: Request | null = null;
    for (const [i, m] of all.entries()) {
      if (i % 100 === 0) await breathe();
      if (m.role === "user") {
        const text = m.content.trim();
        const asked = askedOf(text);
        const thing = asked.work ? asked.asked.find((u) => u.thing && u.s >= 3)?.thing ?? null : null;
        // "Change the logo", right after asking for one, is about that one. "Another logo" is a new one.
        if (now && AGAIN.test(text) && !/^another\b/i.test(text) && (!thing || thing === now.thing)) now.changes += 1;
        else if (thing) work.requests.push(now = { thing, session, at: new Date(String(m.created_at)), text, changes: 0 });
      } else if (m.model && m.cost_usd !== null && m.prompt_tokens !== null && m.completion_tokens !== null && Number(m.completion_tokens) <= 200
        && Date.now() - new Date(String(m.created_at)).getTime() < 30 * 86_400_000) {
        work.answers.push({ model: m.model, cost: Number(m.cost_usd), prompt: Number(m.prompt_tokens) });
      }
    }
  }
  return work;
}

// ── saying it ────────────────────────────────────────────────────────────

const many = (thing: string): string => (thing === "minutes" ? "meeting minutes" : thing === "slides" || thing === "packaging" || thing === "lyrics" ? thing
  : /(?:s|sh|ch|x)$/.test(thing) ? thing + "es" : /[^aeiou]y$/.test(thing) ? thing.slice(0, -1) + "ies" : thing + "s");
const one = (thing: string): string => (thing === "slides" || thing === "packaging" || thing === "lyrics" || thing === "minutes" ? many(thing) : `${/^[aeiou]/.test(thing) ? "an" : "a"} ${thing}`);
const quoted = (s: string, max: number): string => shorten(s, max, false).replace(/["“”]/g, "'");
const times = (n: number): string => (n === 1 ? "once" : n === 2 ? "twice" : `${n} times`);
const day = (d: Date): string => d.toLocaleDateString("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

/** The need the numbers showed, for the advocate to ask about. */
export interface Need { title: string; body: string; tags: string[]; topic: Topic; why: string }
interface Suggestion {
  /** Which one, so that it isn't said twice. The kind of thing, never words of theirs. */
  what: string;
  says: string;
  need?: Need;
  ask?: { title: string; why: string; does: string; data: Record<string, unknown>; yes: string };
}

/** Runs of it that nobody ever changed, accepted or talked about. Nothing says whether a draft was opened, so that isn't claimed. */
async function unusedJobs(sql: Sql, userId: string): Promise<Suggestion[]> {
  const rows = await sql<{ id: string; name: string; prompt: string; n: number; used: number; first: unknown }>`
    SELECT s.id, s.name, s.prompt, count(j.id) AS n, min(j.created_at) AS first,
      count(j.id) FILTER (WHERE j.updated_at > j.created_at + interval '1 minute' OR j.status IS DISTINCT FROM 'Draft ready' OR j.data->>'approved' = 'true'
        OR EXISTS (SELECT 1 FROM buzzy_chat_messages m WHERE m.user_id = ${userId} AND m.job_id = j.id)
        OR EXISTS (SELECT 1 FROM buzzy_documents d WHERE d.user_id = ${userId} AND d.job_id = j.id)) AS used
    FROM buzzy_scheduled_jobs s JOIN buzzy_jobs j ON j.user_id = s.user_id AND j.data->>'source_schedule' = s.id AND j.created_at > now() - interval '90 days'
    WHERE s.user_id = ${userId} AND s.enabled GROUP BY s.id, s.name, s.prompt ORDER BY n DESC`;
  return rows.filter((r) => Number(r.n) >= ENOUGH.drafts && Number(r.used) === 0 && !privateIn(`${r.name}\n${r.prompt}`).length).map((r) => {
    const says = `“${quoted(r.name, 80)}” made ${Number(r.n)} drafts since ${day(new Date(String(r.first)))}, and you haven't changed, accepted or talked about any of them.`;
    return {
      what: "unused:" + r.id, says,
      ask: {
        title: `${says} Shall I turn it off?`, does: "efficiency.off", data: { job: r.id }, yes: "Yes, turn it off",
        why: "Each one uses some of your AI. I can't see whether you read them: if you do, say no and it goes on as it is. You can turn it on again in the Planner.",
      },
    };
  });
}

function manyChanges(work: Work): Suggestion[] {
  const by = new Map<string, Request[]>();
  for (const q of work.requests) by.set(q.thing, [...(by.get(q.thing) ?? []), q]);
  return [...by].map(([thing, all]) => ({ thing, n: all.length, changes: all.reduce((sum, q) => sum + q.changes, 0), talks: new Set(all.map((q) => q.session)).size }))
    .filter((x) => x.changes >= ENOUGH.changes && x.talks >= ENOUGH.conversations && x.changes / x.n >= ENOUGH.each).sort((a, b) => b.changes - a.changes)
    .map(({ thing, n, changes }) => {
      const says = `In the last ${ENOUGH.days} days you asked for ${one(thing)} ${times(n)}, and for changes to ${n === 1 ? "it" : "them"} ${times(changes)}.`;
      return {
        what: "changes:" + thing, says,
        need: {
          title: `A better way to make ${many(thing)}`, body: `A way of making ${many(thing)} that needs fewer rounds of changes before they are right.`, tags: thing.split(" ").slice(0, 3), topic: topicOf(thing),
          why: `${says} Somebody may have a way that gets it right sooner.`,
        },
      };
    });
}

/** The words that carry a request, for telling whether two are the same one. */
const gist = (text: string): Set<string> => new Set(unitsOf(text).filter((u) => u.s >= 1.5).map((u) => u.k));
function same(a: Set<string>, b: Set<string>): boolean {
  const both = [...a].filter((k) => b.has(k)).length;
  return both > 0 && both / Math.max(a.size, b.size) >= ENOUGH.alike;
}
/** Every day, week or month, when nearly all the gaps say so. Null: there is no rhythm in it. */
export function rhythmOf(days: number[]): "daily" | "weekly" | "monthly" | null {
  const gaps = days.slice(1).map((d, i) => d - days[i]!);
  for (const [cadence, from, to] of [["daily", 1, 1], ["weekly", 6, 8], ["monthly", 27, 33]] as const) {
    if (gaps.length && gaps.filter((g) => g >= from && g <= to).length / gaps.length >= 0.75) return cadence;
  }
  return null;
}
/** It is about something they put in with it, and a run on a schedule has nothing put in. */
const WITH_SOMETHING = /\b(?:this|these|that|those|attached|attachment|upload\w*|below|above|here|it)\b/i;
const HOW_OFTEN = { daily: "every day", weekly: "every week", monthly: "every month" } as const;

async function again(sql: Sql, userId: string, work: Work): Promise<{ scheduled: Suggestion[]; recipes: Suggestion[] }> {
  const jobs = await sql<{ name: string; prompt: string }>`SELECT name, prompt FROM buzzy_scheduled_jobs WHERE user_id = ${userId}`;
  const out = { scheduled: [] as Suggestion[], recipes: [] as Suggestion[] };
  const seen = new Set<string>();
  // Each is held against each other one, so its words are taken out of it once: 500 different ones held everybody up for two seconds.
  const words = new Map<Request, Set<string>>();
  for (const [i, q] of work.requests.entries()) { words.set(q, gist(q.text)); if (i % 100 === 0) await breathe(); }
  for (const [i, last] of [...work.requests].reverse().entries()) {
    if (seen.has(last.thing)) continue;
    if (i % 20 === 0) await breathe();
    const alike = work.requests.filter((q) => q.thing === last.thing && same(words.get(last)!, words.get(q)!));
    const days = [...new Set(alike.map((q) => Math.floor(q.at.getTime() / 86_400_000)))].sort((a, b) => a - b);
    if (days.length < ENOUGH.repeats) continue;
    seen.add(last.thing);
    if (jobs.some((j) => unitsOf(`${j.name} ${j.prompt}`).some((u) => u.thing === last.thing))) continue;
    const cadence = rhythmOf(days);
    // Something that stopped is no habit any more.
    const stopped = Date.now() / 86_400_000 - days.at(-1)! > (cadence === "daily" ? 4 : cadence === "weekly" ? 11 : 40);
    const says = `In the last ${ENOUGH.days} days you asked for ${one(last.thing)} on ${days.length} days, in nearly the same words${cadence ? `, about ${HOW_OFTEN[cadence]}` : ""}.`;
    if (cadence && !stopped && !WITH_SOMETHING.test(last.text) && last.text.length <= 600 && (cadence !== "daily" || days.length >= ENOUGH.daily)) {
      out.scheduled.push({
        what: "repeat:" + last.thing, says,
        ask: {
          title: `${says} Shall I do it ${HOW_OFTEN[cadence]} by myself?`, does: "efficiency.schedule", yes: "Yes, set it up",
          data: { name: `${cadence[0]!.toUpperCase()}${cadence.slice(1)} ${last.thing}`, prompt: last.text, cadence },
          why: `This is what I would do ${HOW_OFTEN[cadence]}, in your words: “${quoted(last.text, 600)}”\n\nEach time you get a draft, and nothing is sent. The first one comes in ${cadence === "daily" ? "a day" : cadence === "weekly" ? "a week" : "a month"}. It uses your AI like asking for it does, and you can turn it off in the Planner.`,
        },
      });
    } else if (days.length >= ENOUGH.without && !stopped) {
      out.recipes.push({ what: "repeat:" + last.thing, says: `${says} A recipe can keep the steps, so you don't have to write them again: on the Idea Board, select the cards and press Create recipe.` });
    }
  }
  return out;
}

const cents = (usd: number): string => (usd >= 0.995 ? `$${usd.toFixed(2)}` : `${(usd * 100).toFixed(usd >= 0.0995 ? 0 : 1)} cents`);
/** Only with their own key: then these are their own costs, and which AI answers is their own choice. Only what was measured, on both sides. */
async function dearAi(sql: Sql, userId: string, work: Work): Promise<Suggestion[]> {
  if (!(await overrideFor(sql, userId))) return [];
  const by = new Map<string, Answer[]>();
  for (const a of work.answers) by.set(a.model, [...(by.get(a.model) ?? []), a]);
  const all = [...by].filter(([, a]) => a.length >= ENOUGH.short)
    .map(([model, a]) => ({ model, n: a.length, sum: a.reduce((s, x) => s + x.cost, 0), prompt: a.reduce((s, x) => s + x.prompt, 0) / a.length }))
    .map((x) => ({ ...x, each: x.sum / x.n })).sort((a, b) => b.sum - a.sum);
  const dear = all[0];
  // Answering in a long conversation costs more by itself, so only like is held against like.
  const other = dear && all.filter((x) => x !== dear && x.each > 0 && dear.each >= x.each * ENOUGH.times && x.prompt * 2 >= dear.prompt).sort((a, b) => a.each - b.each)[0];
  if (!dear || !other || dear.sum * 100 < ENOUGH.cents) return [];
  return [{
    what: "model:" + dear.model.slice(0, 80),
    says: `In the last 30 days ${dear.n} short answers from ${quoted(dear.model, 60)} cost about ${cents(dear.each)} each, and ${other.n} from ${quoted(other.model, 60)} about ${cents(other.each)} each. For short questions you could try the second one: Settings, Your AI key.`,
  }];
}

// ── the round ────────────────────────────────────────────────────────────

/**
 * Look, if it is time, and say at most one thing. What needs a yes is asked, and everything said is in what BeeZilla did
 * lately. Answers with the need when it is one: the advocate asks about that in its own way. The round only calls this
 * when BeeZilla works by itself (a share above 0, not paused, no Lockdown).
 */
export async function efficiencyRound(r: Pick<Round, "sql" | "userId" | "who" | "tell">): Promise<Need | null> {
  const { sql, userId } = r;
  const before = await looks(sql, userId);
  if (before.some((l) => daysAgo(l.day) < (l.what ? EVERY_DAYS : LOOK_AGAIN_DAYS))) return null;
  const said = new Set(before.map((l) => l.what));
  const { rules } = await standingAnswers(sql, userId);
  const work = await workOf(sql, userId);
  const { scheduled, recipes } = await again(sql, userId, work);
  const goals = (await sql<{ title: string }>`SELECT title FROM buzzy_advocate_goals WHERE user_id = ${userId} AND side = 'need'`).map((g) => gist(g.title));
  // Something they said never to isn't suggested, and neither is a need that was thought of before.
  const may = (s: Suggestion) => !said.has(s.what) && !(s.ask && rules.set_up === "never")
    && !(s.need && (rules.ask_hive === "never" || goals.some((g) => [...gist(s.need!.title)].some((k) => g.has(k)))));
  const found = [...(await unusedJobs(sql, userId)), ...manyChanges(work), ...scheduled, ...(await dearAi(sql, userId, work)), ...recipes].find(may);
  await wroteDown(sql, userId, found?.what ?? "");
  if (!found) return null;
  await r.tell("efficiency", found.says);
  if (found.ask) {
    const { title, why, does, data, yes } = found.ask;
    await askFirst(sql, userId, { category: "set_up", title, why, does, data, yes, no: "No thanks", dedupe: MARK + found.what });
  }
  return found.need ? { ...found.need, title: makeGeneral(found.need.title, r.who) } : null;
}

/** For the Hive check-up (hiveCheckup.ts): what the numbers show right now. It only looks: nothing is asked, suggested or written down. */
export async function wasteSeen(sql: Sql, userId: string): Promise<{ requests: number; says: string[] }> {
  const work = await workOf(sql, userId);
  const { scheduled, recipes } = await again(sql, userId, work);
  const found = [...(await unusedJobs(sql, userId)), ...manyChanges(work), ...scheduled, ...(await dearAi(sql, userId, work)), ...recipes];
  return { requests: work.requests.length, says: found.map((s) => s.says) };
}

whenApproved("efficiency.off", async (sql, userId, data) => {
  const off = await setScheduledEnabled(sql, userId, data.job, false);
  if (!off.ok) throw new HiveNo(off.code, "That scheduled job isn't there any more, so there was nothing to turn off.", 404);
  return `“${off.job.name}” is off now. You can turn it on again in the Planner.`;
});
whenApproved("efficiency.schedule", async (sql, userId, data) => {
  const made = await createScheduledJob(sql, userId, { name: data.name, prompt: data.prompt, cadence: data.cadence });
  if (!made.ok) throw new HiveNo(made.code, made.error, 409);
  return `It is set up as “${made.job.name}”. You find it in the Planner, where you can turn it off or delete it.`;
});
