/**
 * What a person sees of the Hive: what their BeeZilla is after, the talks it has, and a look around.
 *
 * Decided 2026-12-23: people can see what is needed and offered on the Hive and how the talks about it go,
 * and it is always plain to them what their own BeeZilla is doing there.
 *
 * Everything here reads the person's own side (advocate.ts, hiveSide.ts) and, for looking around, goes
 * to the Hive as nobody, with a pass of theirs. The shapes are written down in docs/beezilla/HIVE.md.
 */
import type { Sql } from "@/lib/db";
import { HONEY_OFF, honeyOn, maskNumber, sayOffer, shorten, type Card, type DealView, type HiveInfo, type Message, type TalkSide } from "@/lib/hive/public";
import {
  WAS_FULL, askAboutCard, askForGoal as startGoal, goalsOf, STOPPED_IT, stopGoal, talkById, talksOf, type Goal, type OwnTalk,
} from "./advocate";
import { allowanceFor } from "./advocateShare";
import { waitingAsks, type Ask } from "./approvals";
import { listBoardRecipes, opensAt } from "./boardRecipes";
import { notFound, reply, said, wrongMethod, type PersonRoute, type Reply } from "./door";
import { hiveKeysRoute } from "./hiveAgentKeys";
import { HiveNo, hiveFor, honeyOf, promisedHoney, stockPasses, takePass } from "./hiveSide";

type Off = null | "lockdown" | "not_chosen" | "paused" | "unreachable";

type Opens = Map<string, { label: string; href: string }>;
/** What came of a goal and is still there, to open it from here. */
const got = (g: Goal, talks: OwnTalk[], opens?: Opens): { got?: { label: string; href: string } } => {
  const link = talks.filter((t) => t.goalId === g.id && t.skillId).map((t) => opens?.get(t.skillId!)).find(Boolean);
  return link ? { got: link } : {};
};
const goalView = (g: Goal, talks: OwnTalk[], opens?: Opens) => ({
  id: g.id, side: g.side, kind: g.kind, topic: g.topic, title: g.title, body: g.body, tags: g.tags, why: g.why, fromYou: g.fromYou,
  limits: { honey: honeyOn() ? g.limits.honey : null, free: g.limits.free, swap: g.limits.swap }, state: g.state === "idea" ? "asking" : g.state,
  up: !!g.card, seen: !!g.limits.only, talks: talks.filter((t) => t.goalId === g.id).length, outcome: g.outcome, ask: g.state === "asking" ? g.approvalId : null, createdAt: g.createdAt, updatedAt: g.updatedAt,
  // For a finished piece while nobody can pay: why nothing comes. And for something they offer: how many have it by now.
  giving: g.side === "need" && g.kind === "work" && !honeyOn() ? (g.limits.swaps?.told ? "nothing" as const : g.limits.swaps?.no ? "no" as const : null) : null,
  taken: g.side === "have" ? talks.filter((t) => t.goalId === g.id && t.talk?.deal?.state === "kept" && "goods" in t.talk.deal.offer[t.you]).length : 0,
  ...got(g, talks, opens),
});
const who = (from: Message["from"], you: TalkSide): "you" | "them" | "hive" => (from === "hive" ? "hive" : from === you ? "you" : "them");
/** A line that is only an offer or an answer still says something. */
function sayLine(m: Message, you: TalkSide): string {
  if (m.say) return m.say;
  if (m.kind === "offer") return "Here is an offer.";
  if (m.kind === "accept") return "Agreed.";
  if (m.kind === "decline") return "No, thank you.";
  if (m.kind === "close") return who(m.from, you) === "you" ? "I ended the talk." : "They ended the talk.";
  return "";
}
function talkView(t: OwnTalk, title: string) {
  const last = [...t.messages].reverse().find((m) => m.from !== "hive") ?? t.messages.at(-1);
  return {
    id: t.id, goalId: t.goalId, number: t.number, withNumber: t.withNumber, title, state: t.state, turns: t.messages.filter((m) => m.from !== "hive").length,
    last: last ? { from: who(last.from, t.you), say: sayLine(last, t.you) } : null, outcome: t.outcome, updatedAt: t.updatedAt,
  };
}
/** `proposed`: in a swap whoever proposed it puts theirs in first, and BeeZilla waits for that when it said yes. It pays only once there is something to pay for, too. */
function dealSays(d: DealView, you: TalkSide, proposed: boolean): string {
  const theyFirst = proposed || "honey" in d.offer[you];
  const terms = sayOffer(d.offer, you);
  if (d.opens) return `Agreed. ${terms} Both sides are in. ${d.opens === you ? "BeeZilla looks at theirs, and then it changes hands." : "They look at yours, and then it changes hands."}`;
  if (d.state === "open") return d.waitingFor.includes(you) && !(theyFirst && d.waitingFor.length > 1) ? `Agreed. ${terms} Your side goes in next.` : `Agreed. ${terms} Waiting for the other side.`;
  if (d.state === "ready") return `It changed hands. ${terms} It can be given back for three days.`;
  if (d.state === "kept") return `Done. ${terms}`;
  if (d.state === "returned") return "It was given back.";
  return "It was called off.";
}

/**
 * Goals and talks whose question they have answered, while BeeZilla hasn't gone on with the answer yet. Right after a yes both the page and Talk
 * said that the question was still waiting, because only the next round moves the state on.
 */
async function answeredSince(sql: Sql, userId: string, all: Array<{ id: string; state: string; approvalId: string | null }>): Promise<(x: { id: string }) => "yes" | "no" | null> {
  const asking = all.filter((x) => x.state === "asking" && x.approvalId);
  const rows = asking.length ? await sql<{ id: string; status: string }>`SELECT id, status FROM buzzy_approvals WHERE user_id = ${userId} AND id = ANY(${asking.map((x) => x.approvalId!)}) AND status IN ('approved', 'done', 'declined')` : [];
  const said = new Map(rows.map((r) => [r.id, r.status === "declined" ? "no" as const : "yes" as const]));
  const by = new Map(asking.map((x) => [x.id, said.get(x.approvalId!) ?? null]));
  return (x) => by.get(x.id) ?? null;
}

async function overview(sql: Sql, userId: string): Promise<Reply> {
  const [a, goals, talks, purse, asks] = await Promise.all([allowanceFor(sql, userId), goalsOf(sql, userId), talksOf(sql, userId), honeyOf(sql, userId), waitingAsks(sql, userId)]);
  // "Your BeeZilla isn't on the Hive yet" stood above a finished trade of somebody who had only ever asked for things themselves.
  let off: Off = a.status === "lockdown" ? "lockdown" : a.settings.paused ? "paused" : !a.settings.chosen && !goals.length ? "not_chosen" : null;
  let hive: HiveInfo["counts"] | null = null;
  if (off !== "lockdown") {
    const door = hiveFor(sql, userId);
    try {
      hive = (await door.info()).counts;
      // Now, while they only look at the page, and not when they press something that needs one.
      if (off !== "paused") await stockPasses(sql, userId, door).catch((e) => { if (!(e instanceof HiveNo)) throw e; });
    } catch (e) {
      if (!(e instanceof HiveNo)) throw e;
      off = "unreachable";
    }
  }
  const busy = talks.filter((t) => t.state === "talking" || t.state === "dealt").length;
  const says = off === "lockdown" ? "Lockdown is on, so BeeZilla isn't on the Hive."
    : off === "unreachable" ? "The Hive can't be reached right now. BeeZilla tries again by itself."
    : off === "paused" ? "BeeZilla is paused."
    : asks.length ? (asks.length === 1 ? "BeeZilla has a question for you." : `BeeZilla has ${asks.length} questions for you.`)
    : busy ? `Your BeeZilla is talking to ${busy === 1 ? "one other" : `${busy} others`}.`
    : off === "not_chosen" ? "Choose how much AI use BeeZilla may spend for you, and it starts looking."
    : goals.some((g) => g.state === "on") ? "BeeZilla is looking around for you. Nothing needs you right now."
    : a.status === "resting" ? a.says : "Nothing needs you right now.";
  const totals = await sql<{ earned: number; spent: number }>`
    SELECT COALESCE(sum(earned), 0) AS earned, COALESCE(sum(paid), 0) AS spent FROM buzzy_skills WHERE user_id = ${userId}`;
  const skills = await sql<{ n: number }>`SELECT count(*) AS n FROM buzzy_skills WHERE user_id = ${userId}`;
  const opens: Opens = new Map((await sql<{ id: string; kind: string; fingerprint: string | null }>`SELECT id, kind, fingerprint FROM buzzy_skills WHERE user_id = ${userId} AND source = 'hive'`).map((s) => [s.id, opensAt(userId, s)]));
  const titles = new Map(goals.map((g) => [g.id, g.title]));
  const answered = await answeredSince(sql, userId, [...goals, ...talks]);
  return reply(200, {
    ok: true, on: !off, off, says, hive,
    // Switched off there is no wallet to show there, only what is still on its way home.
    honey: { wallet: honeyOn() ? purse.wallet : null, held: purse.held, promised: await promisedHoney(sql, userId), ...(honeyOn() ? {} : { off: HONEY_OFF }), earned: Number(totals[0]?.earned ?? 0), spent: Number(totals[0]?.spent ?? 0) },
    // An answered one doesn't wait for them any more: after a yes it is going on, after a no it has ended or the talk goes on without it.
    goals: goals.map((g) => { const v = goalView(g, talks, opens), a = answered(g); return a ? { ...v, state: a === "yes" ? "on" as const : "stopped" as const, ask: null, answered: a, ...(a === "no" ? { outcome: "You said no, so nothing goes out for it." } : {}) } : { ...v, answered: a }; }),
    talks: talks.slice(0, 60).map((t) => { const v = talkView(t, titles.get(t.goalId) ?? t.card.title), a = answered(t); return { ...v, ...(a ? { state: "talking" as const } : {}), answered: a }; }), skills: Number(skills[0]?.n ?? 0),
  });
}

async function oneTalk(sql: Sql, userId: string, id: string): Promise<Reply> {
  const t = await talkById(sql, userId, id);
  if (!t) return notFound();
  const { mask: _mask, goods: _goods, ...card } = t.card;
  return reply(200, {
    ok: true,
    talk: {
      ...talkView(t, t.card.title), card,
      messages: t.messages.map((m) => ({ seq: m.seq, from: who(m.from, t.you), kind: m.kind, say: sayLine(m, t.you), ...(m.offer ? { offer: sayOffer(m.offer, t.you) } : {}) })),
      deal: t.talk?.deal ? { state: t.talk.deal.state, says: dealSays(t.talk.deal, t.you, "goods" in t.talk.deal.offer.host && "goods" in t.talk.deal.offer.caller && [...t.messages].reverse().find((m) => m.kind === "accept")?.from === t.you) } : null,
    },
  });
}

/**
 * Looking around as nobody. One visit is used for half an hour, so paging through costs one pass, not
 * twenty. The cards it showed are remembered with it: asking the Hive for one of them again on the same
 * visit, and then writing to it, would tell the Hive that all the talks begun that way are one person's.
 */
const visits = new Map<string, { visit: string; until: number; seen: Map<string, Card> }>();
async function lookingAround(sql: Sql, userId: string, look: (visit: string) => Promise<{ cards: Card[]; more: boolean }>): Promise<{ cards: Card[]; more: boolean }> {
  const hive = hiveFor(sql, userId);
  const had = visits.get(userId);
  if (had && had.until > Date.now()) {
    try { return remember(had, await look(had.visit)); } catch (e) { if (!(e instanceof HiveNo) || e.code !== "no_visit") throw e; }
  }
  const now = { visit: await hive.visit(await takePass(sql, userId, hive, true)), until: Date.now() + 25 * 60_000, seen: had?.seen ?? new Map<string, Card>() };
  // What a visit showed is of no use once it is over, and a few hundred cards a person add up.
  for (const [who, v] of visits) if (v.until < Date.now() || visits.size > 500) visits.delete(who); else break;
  visits.delete(userId);
  visits.set(userId, now);
  return remember(now, await look(now.visit));
}
function remember<T extends { cards: Card[] }>(v: { seen: Map<string, Card> }, out: T): T {
  if (v.seen.size > 500) v.seen.clear();
  for (const c of out.cards) v.seen.set(c.id, c);
  return out;
}
/** The card they want to ask about: as it was shown to them, else looked up on a visit of its own. */
async function cardFor(sql: Sql, userId: string, id: string): Promise<Card> {
  const seen = visits.get(userId)?.seen.get(id);
  if (seen) return seen;
  const hive = hiveFor(sql, userId);
  return hive.card(id, { visit: await hive.visit(await takePass(sql, userId, hive, true)) });
}
const cardView = ({ mask, goods: _goods, ...c }: Card) => ({ ...c, by: "BeeZilla " + maskNumber(mask) });

async function around(sql: Sql, userId: string, query: URLSearchParams): Promise<Reply> {
  if ((await allowanceFor(sql, userId)).status === "lockdown") return said(403, "lockdown", "Lockdown is on, so BeeZilla isn't on the Hive.");
  const out = await lookingAround(sql, userId, (v) => hiveFor(sql, userId).cards(v, {
    side: query.get("side") ?? undefined, topic: query.get("topic") ?? undefined, q: (query.get("q") ?? "").slice(0, 200) || undefined, page: Number(query.get("page")) || undefined,
  }));
  const own = new Set((await goalsOf(sql, userId)).map((g) => g.card).filter(Boolean));
  return reply(200, { ok: true, cards: out.cards.map((c) => ({ ...cardView(c), yours: own.has(c.id) })), more: out.more });
}

export const hivePersonRoute: PersonRoute = async (sql, userId, method, rest, body, query) => {
  const parts = rest.split("/").filter(Boolean);
  try {
    if (!parts.length) {
      if (method !== "GET") return wrongMethod("GET");
      // What came is on that page, so the bar at the top needn't say it any more. Only what had come before it was put together: the rest isn't on it.
      const last = Number((await sql<{ id: number }>`SELECT COALESCE(max(id), 0) AS id FROM buzzy_advocate_log WHERE user_id = ${userId}`)[0]!.id);
      const page = await overview(sql, userId);
      await toldUpTo(sql, userId, last);
      return page;
    }
    if (parts[0] === "around" && parts.length === 1) return method === "GET" ? await around(sql, userId, query) : wrongMethod("GET");
    if (parts[0] === "talks" && parts.length === 2) return method === "GET" ? await oneTalk(sql, userId, parts[1]!) : wrongMethod("GET");
    if (parts[0] === "goals" && parts.length === 1) {
      if (method !== "POST") return wrongMethod("POST");
      if (body.side !== "need" && body.side !== "have") return said(400, "bad_side", "side is need or have.");
      const out = await startGoal(sql, userId, {
        side: body.side, words: String(body.words ?? ""), honey: body.honey === undefined || body.honey === null || body.honey === "" ? null : Number(body.honey),
        free: body.free === true, swap: typeof body.swap === "string" ? body.swap : null,
        kind: body.kind === "work" || body.kind === "recipe" ? body.kind : undefined, recipe: typeof body.recipe === "string" ? body.recipe : null,
      });
      return out.ok ? reply(201, { ok: true, goal: goalView(out.goal, []), ask: out.ask, says: out.says }) : said(409, out.code, out.error);
    }
    if (parts[0] === "goals" && parts.length === 3 && parts[2] === "stop") {
      if (method !== "POST") return wrongMethod("POST");
      const g = await stopGoal(sql, userId, parts[1]!);
      return g ? reply(200, { ok: true, goal: goalView(g, await talksOf(sql, userId)) }) : notFound();
    }
    if (parts[0] === "cards" && parts.length === 3 && parts[2] === "ask") {
      if (method !== "POST") return wrongMethod("POST");
      const card = await cardFor(sql, userId, parts[1]!);
      const out = await askAboutCard(sql, userId, card, typeof body.words === "string" ? body.words : "");
      return out.ok ? reply(201, { ok: true, goal: goalView(out.goal, await talksOf(sql, userId)), says: out.says }) : said(409, out.code, out.error);
    }
    // Keys for the person's other agents (hiveAgentKeys.ts), so that the person's Hive has one address.
    if (parts[0] === "keys") return await hiveKeysRoute(sql, userId, method, parts.slice(1).join("/"), body, query);
  } catch (e) {
    if (e instanceof HiveNo) return said(e.code === "no_card" ? 404 : e.code === "lockdown" ? 403 : e.status === 429 ? 429 : 502, e.code, e.message);
    throw e;
  }
  return notFound();
};

// ── for BeeZilla in a conversation (hiveTools.ts) ────────────────────────

/** `ask`: they only asked a question, so they read the words before any of it goes out. `waits`: that question to them. */
export async function askForGoal(sql: Sql, userId: string, q: { side: "need" | "have"; words: string; kind?: "work"; ask?: boolean; swap?: string | true; free?: boolean; said?: string }): Promise<{ ok: true; says: string; waits?: Ask } | { ok: false; code: string; error: string }> {
  const out = await startGoal(sql, userId, q);
  if (!out.ok) return out;
  const waits = q.side === "need" && out.ask ? (await waitingAsks(sql, userId)).find((a) => a.id === out.ask) : undefined;
  return { ok: true, says: out.says, ...(waits ? { waits } : {}) };
}
/** Something they got there: its name is a stranger's, `about` is what they were looking for, and `link` is where it opens. */
export interface GotIt { title: string; about: string; link: { label: string; href: string } }
/** This long something that came, or that ended, is still news. */
const NEWS_DAYS = 14;
const isNews = (when: string): boolean => Date.now() - new Date(when).getTime() < NEWS_DAYS * 86_400_000;
/**
 * How the last trades ended, each in plain sentences. The log says it with the other side's title in it, or with why a
 * model liked it; here only the person's own words are used, so what they got is named by what they were looking for.
 * Its own name goes beside it (`got`), for behind the fence.
 */
async function lastTrades(sql: Sql, userId: string, called: (goal: string | null) => string): Promise<{ lines: string[]; got: GotIt[] }> {
  const all = await sql<{ id: number; at: unknown; what: string; says: string; goal_id: string | null; talk_id: string | null }>`
    SELECT id, at, what, says, goal_id, talk_id FROM buzzy_advocate_log
    WHERE user_id = ${userId} AND what IN ('got', 'not_kept', 'called_off', 'earned', 'gave', 'given_back') ORDER BY id DESC LIMIT 60`;
  // A good week of selling must not push out the one thing they are waiting for.
  const sold = (x: { what: string }) => ["earned", "gave", "given_back"].includes(x.what);
  // A round that was cut off may have written a line twice: one trade is told once.
  const fresh = all.filter((x, i) => (i === 0 || isNews(new Date(String(x.at)).toISOString())) && (!x.talk_id || all.findIndex((y) => y.talk_id === x.talk_id) === i));
  const some = [...fresh.filter((x) => !sold(x)).slice(0, 3), ...fresh.filter(sold).slice(0, 1)].sort((a, b) => Number(b.id) - Number(a.id));
  const lines: string[] = [], got: GotIt[] = [];
  for (const [i, x] of some.entries()) {
    const when = i ? "Before that: " : "The last trade: ";
    // These three name only what the person offers themselves.
    if (sold(x)) { lines.push(when + x.says); continue; }
    const t = x.talk_id ? await talkById(sql, userId, x.talk_id) : null;
    const deal = t?.talk?.deal;
    const gave = t && deal ? deal.offer[t.you] : null;
    const paid = gave && "honey" in gave ? gave.honey : 0;
    const about = called(x.goal_id);
    if (x.what === "called_off") { lines.push(`${when}the one about ${about} was called off. Nothing was paid or handed over.`); continue; }
    if (x.what === "not_kept") { lines.push(`${when}about ${about}. What came in wasn't right, so I didn't keep it.${deal?.state === "returned" ? ` It went back, and you get your ${paid} Honey Drops back.` : ""}`); continue; }
    const [s] = t?.skillId ? await sql<{ id: string; title: string; kind: string; fingerprint: string | null }>`SELECT id, title, kind, fingerprint FROM buzzy_skills WHERE id = ${t.skillId} AND user_id = ${userId}` : [];
    const link = s ? opensAt(userId, s) : null;
    const there = !!link && (s!.kind !== "recipe" || (await listBoardRecipes(sql, userId)).some((b) => link.href.endsWith("=" + b.id)));
    if (there) got.push({ title: s!.title, about, link: link! });
    lines.push(`${when}it's here. You got something for ${about}${paid ? `, for ${paid} Honey Drops` : gave && "nothing" in gave ? ", for free" : ", in a swap"}. ${!there ? "You have deleted it since."
      : s!.kind === "work" ? "It is one finished piece." : s!.kind === "recipe" ? "It is a recipe. You find it in Talk, under Recipes, and nothing happens with it until you open it." : "It is a set of steps for me: the next time you ask for something like that, I do it that way."}`);
  }
  return { lines, got };
}
/**
 * What came of something they wanted, since they last looked: one line for the bar at the top of every page (ask-bar.js), once. `good`: it is theirs
 * now. That nothing came of it is only said about a yes they gave themselves, while they still wait for it. Several at once are one line, and what
 * they stopped, what is on the Hive page already and what is older than three days are no news.
 */
export interface Came { id: number; says: string; good: boolean; link: { label: string; href: string } | null }
export async function cameSince(sql: Sql, userId: string): Promise<Came | null> {
  const rows = await sql<{ id: number; what: string; says: string; goal: string; sid: string | null; title: string; kind: string; print: string | null }>`
    SELECT l.id, l.what, l.says, g.title AS goal, s.id AS sid, s.title, s.kind, s.fingerprint AS print FROM buzzy_advocate_log l
      JOIN buzzy_advocate_goals g ON g.user_id = l.user_id AND g.id = l.goal_id LEFT JOIN buzzy_advocate_talks t ON t.user_id = l.user_id AND t.id = l.talk_id
      LEFT JOIN buzzy_skills s ON s.user_id = l.user_id AND s.id = t.skill_id
      LEFT JOIN buzzy_approvals a ON a.user_id = l.user_id AND a.id = CASE WHEN l.talk_id IS NULL THEN g.limits->'web'->>'ask' ELSE t.approval_id END
    WHERE l.user_id = ${userId} AND l.at > now() - interval '3 days' AND l.id > COALESCE((SELECT told FROM buzzy_advocate WHERE user_id = ${userId}), 0)
      AND ((l.what = 'got' AND s.id IS NOT NULL)
        OR (l.what IN ('not_kept', 'called_off', 'too_late', 'searched_web') AND a.decided_by = 'you' AND (g.side = 'need' OR a.category = 'swap') AND g.state <> 'done' AND g.outcome <> ${STOPPED_IT}))
    ORDER BY l.id DESC LIMIT 20`;
  if (!rows.length) return null;
  // The same thing can have come twice: it is one thing.
  const id = Number(rows[0]!.id), got = rows.filter((x, i) => x.what === "got" && rows.findIndex((y) => y.what === "got" && y.sid === x.sid) === i), one = got[0];
  // "It wasn't what was promised…" says what was wrong and not with what: that stands before it.
  if (!one) return { id, says: (rows[0]!.what === "not_kept" ? `About “${rows[0]!.goal}”: ` : "") + rows[0]!.says, good: false, link: null };
  const title = shorten(one.title, 120, false);
  if (got.length > 1) return { id, says: `${got.length} things you wanted are here. The newest: “${title}”.`, good: true, link: { label: "See them", href: "/buzzy/hive" } };
  const link = opensAt(userId, { id: one.sid!, kind: one.kind, fingerprint: one.print });
  const there = one.kind !== "recipe" || (await listBoardRecipes(sql, userId)).some((b) => link.href.endsWith("=" + b.id));
  return { id, says: `It's here: “${title}”.`, good: true, link: there ? link : null };
}
/** They have seen it. Never further than there is something to see, so that nothing that comes later is taken for seen. */
export async function toldUpTo(sql: Sql, userId: string, id: number): Promise<void> {
  await sql`
    UPDATE buzzy_advocate a SET told = LEAST(${id}::bigint, l.last) FROM (SELECT COALESCE(max(id), 0) AS last FROM buzzy_advocate_log WHERE user_id = ${userId}) l
    WHERE a.user_id = ${userId} AND a.told < LEAST(${id}::bigint, l.last)`;
}
/** One thing BeeZilla looks for or offers now, for a conversation. `title` is only for finding the one they mean: it can be a stranger's. */
export interface OnNow { id: string; side: "need" | "have"; title: string; called: string }
export async function onNowForTalk(sql: Sql, userId: string): Promise<OnNow[]> {
  return (await goalsOf(sql, userId, ["asking", "on"])).map((g) => ({ id: g.id, side: g.side, title: g.title, called: g.side === "have" && g.kind === "work" ? "to make a piece of work somebody there asks for" : g.limits.only ? "something you saw on the Hive" : `“${g.title}”` }));
}
/** The words of everything that is on there, or that came or ended lately: is that what "anything yet for my market day?" is about? Reads their own rows, and nothing leaves. */
export async function goingOnForTalk(sql: Sql, userId: string): Promise<string[]> {
  const goals = (await goalsOf(sql, userId)).filter((g) => g.state === "asking" || g.state === "on" || isNews(g.updatedAt));
  if (!goals.length) return [];
  const got = await sql<{ goal_id: string; title: string; about: string }>`
    SELECT t.goal_id, s.title, s.about FROM buzzy_advocate_talks t JOIN buzzy_skills s ON s.id = t.skill_id AND s.user_id = t.user_id WHERE t.user_id = ${userId}`;
  return goals.map((g) => [g.title, g.body, ...g.tags, ...got.filter((x) => x.goal_id === g.id).flatMap((x) => [x.title, x.about])].join(" "));
}
/**
 * One line for the short note BeeZilla has beside every ordinary message (hiveTools.ts, theHiveNote). `title` can be a stranger's, so it
 * goes behind the fence; `now` and `link` are ours.
 */
export interface NoteLine { title: string; now: string; link?: { label: string; href: string }; /** The question about it that waits, by its title. */ asks?: string }
/** This long after something came, BeeZilla still has it in mind by itself. Asked in so many words it knows for longer (NEWS_DAYS). */
const NOTE_DAYS = 7;
const NOTE_LINES = 6;
/** Why a finished piece doesn't come, and what would help. */
const NOTHING_TO_GIVE = "Hardly anybody there makes a finished piece for nothing, and I have nothing of yours to give for it. Tell me something you're good at, or make a recipe on your Idea Board, and I ask for a swap.";
const takenBy = (n: number): string => (n === 1 ? "Someone there took it" : `${n} there took it`);
/** What they look for and offer, what waits for them and what came lately: one query on their own rows, and none of them for somebody who does nothing there. */
export async function noteForTalk(sql: Sql, userId: string): Promise<NoteLine[]> {
  const rows = await sql<{ side: string; kind: string; title: string; state: string; seen: boolean; asks: string | null; dealt: boolean; paused: boolean; told: boolean; yes: boolean; no: boolean; taken: number; sid: string | null; stitle: string; skind: string; print: string | null }>`
    SELECT g.side, g.kind, g.title, g.state, g.limits->>'only' IS NOT NULL AS seen, g.limits->'swaps'->>'told' IS NOT NULL AS told,
      EXISTS (SELECT 1 FROM buzzy_approvals a WHERE a.user_id = g.user_id AND a.status IN ('approved', 'done') AND ((g.state = 'asking' AND a.id = g.approval_id)
        OR a.id IN (SELECT t.approval_id FROM buzzy_advocate_talks t WHERE t.user_id = g.user_id AND t.goal_id = g.id AND t.state = 'asking'))) AS yes,
      EXISTS (SELECT 1 FROM buzzy_approvals a WHERE a.user_id = g.user_id AND a.status = 'declined' AND g.state = 'asking' AND a.id = g.approval_id) AS no,
      (SELECT count(*) FROM buzzy_advocate_talks t WHERE t.user_id = g.user_id AND t.goal_id = g.id AND g.side = 'have' AND t.talk->'deal'->>'state' = 'kept' AND t.updated_at > now() - make_interval(days => ${NOTE_DAYS})) AS taken, s.id AS sid, s.title AS stitle, s.kind AS skind, s.fingerprint AS print,
      (SELECT a.title FROM buzzy_approvals a WHERE a.user_id = g.user_id AND a.status = 'waiting' AND a.data->>'goal' = g.id ORDER BY a.created_at LIMIT 1) AS asks,
      EXISTS (SELECT 1 FROM buzzy_advocate p WHERE p.user_id = g.user_id AND p.paused) AS paused,
      EXISTS (SELECT 1 FROM buzzy_advocate_talks t WHERE t.user_id = g.user_id AND t.goal_id = g.id AND t.state = 'dealt') AS dealt
    FROM buzzy_advocate_goals g LEFT JOIN LATERAL (
      SELECT k.id, k.title, k.kind, k.fingerprint FROM buzzy_advocate_talks t JOIN buzzy_skills k ON k.id = t.skill_id AND k.user_id = t.user_id
      WHERE t.user_id = g.user_id AND t.goal_id = g.id AND k.created_at > now() - make_interval(days => ${NOTE_DAYS}) ORDER BY k.created_at DESC LIMIT 1) s ON true
    WHERE g.user_id = ${userId} AND (g.state IN ('asking', 'on') OR (g.updated_at > now() - make_interval(days => ${NOTE_DAYS}) AND s.id IS NOT NULL))
    ORDER BY (s.id IS NOT NULL) DESC, g.from_you DESC, g.updated_at DESC LIMIT ${NOTE_LINES}`;
  const own = rows.some((x) => x.skind === "recipe") ? new Set((await listBoardRecipes(sql, userId)).map((b) => b.id)) : null;
  return rows.flatMap((x): NoteLine[] => {
    const lines: NoteLine[] = [];
    const link = x.sid ? opensAt(userId, { id: x.sid, kind: x.skind, fingerprint: x.print }) : null;
    // A recipe they have deleted since opens nowhere.
    if (link && (x.skind !== "recipe" || own!.has(link.href.split("=")[1]!))) lines.push({ title: x.stitle, now: `came from the Hive and is theirs now${x.skind === "work" ? ", one finished piece" : ""}`, link });
    if (x.state !== "asking" && x.state !== "on") return lines;
    // An idea nobody has answered isn't being offered, and paused means that nothing is looked for. Both were said in a test.
    const may = x.side === "need" ? "look for this" : x.kind === "work" ? "make this for somebody there" : "offer this";
    if (x.state === "asking" && x.no) return lines;
    if (x.state === "asking" && !x.yes) return [...lines, { title: x.title, now: `nothing has gone out for this: BeeZilla would like to ${may}, and waits for their yes or no`, ...(x.asks ? { asks: x.asks } : {}) }];
    if (x.paused && !x.dealt && !x.asks) return [...lines, { title: x.title, now: `BeeZilla would ${may} for them, but it is paused, so nothing happens with it now` }];
    const what = x.side === "need" ? (x.seen ? "BeeZilla asks about this card for them" : x.kind === "work" ? "BeeZilla looks for somebody who makes this for them" : "BeeZilla looks for this for them")
      : x.kind === "work" ? "somebody on the Hive asks for this piece, and their BeeZilla would make it" : "BeeZilla offers this for them";
    lines.push({ title: x.title, ...(x.asks ? { asks: x.asks } : {}), now: what + (x.asks ? "; a question about it waits for their yes or no" : x.dealt ? "; agreed, and being handed over now" : x.yes ? "; they said yes just now, and it is being passed on" : x.told && x.kind === "work" && !honeyOn() ? "; nothing has come yet, because hardly anybody makes a finished piece for nothing and BeeZilla has nothing of theirs to give for it: something they're good at, or a recipe on their Idea Board, would do"
      : x.side === "need" ? "; nothing has come yet" : "") + (Number(x.taken) ? `; ${takenBy(Number(x.taken)).toLowerCase()} in the last days` : "") });
    return lines;
  }).slice(0, NOTE_LINES);
}
export async function stopForTalk(sql: Sql, userId: string, id: string): Promise<boolean> {
  return (await stopGoal(sql, userId, id))?.state === "stopped";
}
type Answered = { answered: "yes" | "no" | null };
/** What it is doing on the Hive, in sentences BeeZilla can say. Words of strangers are only in `got`: a card the person asked about is only named as that. */
export async function hiveStatusForTalk(sql: Sql, userId: string): Promise<{ says: string; lines: string[]; got: GotIt[] }> {
  const o = (await overview(sql, userId)).body as { says: string; off: Off; goals: Array<ReturnType<typeof goalView> & Answered>; talks: Array<ReturnType<typeof talkView> & Answered>; honey: { wallet: number | null; earned: number } };
  const called = (g: ReturnType<typeof goalView>) => (g.side === "have" && g.kind === "work" ? "a piece of work for someone on the Hive" : g.seen ? "something you saw on the Hive" : `“${g.title}”`);
  // The card is a stranger's here, and the person never saw it "on the Hive": they were asked if they want to make a piece for it.
  const piece = (g: ReturnType<typeof goalView>, talks: Array<{ state: string }>): string => (g.state === "asking" ? "Someone on the Hive asks for a piece of work you're good at. I make it once you say yes."
    : talks.some((t) => t.state === "dealt") ? "Making a piece of work for someone on the Hive. They agreed, and it is being made and handed over now."
    : talks.some((t) => t.state === "talking") ? "I offered someone on the Hive to make a piece of work for them, and I'm waiting for their answer."
    : talks.length ? "I offered someone on the Hive to make a piece of work for them, but so many are writing to them that nobody has read it yet. I try again in some hours." : "You said yes to making a piece of work for someone on the Hive. I'm writing to them now.");
  const lines = o.goals.filter((g) => g.state === "on" || g.state === "asking").slice(0, 6).map((g) => {
    const talks = o.talks.filter((t) => t.goalId === g.id);
    if (g.side === "have" && g.kind === "work") return piece(g, talks);
    const n = talks.filter((t) => t.state === "talking").length;
    const now = g.state === "asking" ? " I start once you say yes."
      : talks.some((t) => t.state === "dealt") ? (g.side === "need" ? " You said yes to one, and it is being handed over now. That can take a few minutes." : " Someone is taking it right now.")
      : g.answered === "yes" ? " You said yes, and I'm starting on it now."
      : talks.some((t) => t.answered === "yes") ? " You said yes to one, and I'm passing that on now."
      : talks.some((t) => t.state === "asking") ? (g.side === "need" ? " I found something, and my question about it waits for you." : " Someone offers a swap, and my question about it waits for you.")
      : o.off === "paused" ? " I'm paused, so nothing happens with it now."
      : n ? ` I'm talking about it with ${n === 1 ? "one other BeeZilla" : `${n} other BeeZillas`}.`
      : g.giving === "nothing" ? ` ${NOTHING_TO_GIVE}`
      : g.giving === "no" ? " Hardly anybody there makes a finished piece for nothing, and you said no to giving something of yours for it, so it may not come."
      : g.seen && talks.length && talks.every((t) => t.outcome === WAS_FULL) ? " So many are writing to them that nobody has read mine yet. I try again in some hours."
      : g.side === "need" ? " Nobody has offered the right thing yet." : g.taken ? " Nobody else is asking about it right now." : " Nobody is asking about it right now.";
    return `${g.side === "need" ? (g.kind === "work" ? "Looking for someone to make" : "Looking for") : "Offering"} ${called(g)}.${g.taken ? ` ${takenBy(g.taken)}.` : ""}${now}`;
  });
  const ended = await lastTrades(sql, userId, (id) => { const g = o.goals.find((x) => x.id === id); return g ? called(g) : "something"; });
  lines.push(...ended.lines);
  // "Is there anything yet?" about something that was stopped has an answer too.
  for (const g of o.goals.filter((x) => x.state === "stopped" && x.fromYou && !x.seen && x.outcome && isNews(x.updatedAt)).slice(0, 2)) lines.push(`Not going on any more: ${called(g)}. ${g.outcome}`);
  if (o.honey.earned) lines.push(`Earned so far: ${o.honey.earned} Honey Drops.`);
  return { says: o.says, lines, got: ended.got };
}
