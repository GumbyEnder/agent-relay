/**
 * Swaps that BeeZilla proposes itself: something the person is good at, for something they need (docs/beezilla/HIVE-CHECKUP.md).
 *
 * Before this BeeZilla could only answer a swap somebody else proposed, and BeeZillas never proposed one, so between two of them
 * there never was one. It does two things now, in Advocate and Open like everything else on the Hive, and never in Lockdown:
 *
 *   1. While it works by itself (a share above 0) and looks for something they need, it asks whether the card may say what they would give for it (`swapRound`).
 *      For a finished piece they asked for it always asks while Honey Drops are off: nobody makes one for nothing, so without it none would ever come.
 *   2. When it finds somebody's need that their method fits, and that card says it would give something they need, it asks whether to
 *      propose exactly that swap (`proposeSwap`). After a yes it writes to them with the offer on the table.
 *
 * Nothing of anybody's moves on this alone. The one who proposes has said yes to these two things and read what would go out; the
 * other side's BeeZilla then asks its own person (askToSwap in advocate.ts); and before anything changes hands both look at what the other
 * put in (stepDeal). Every question goes through approvals.ts, as a `swap`.
 *
 * Whether what they'd give is what the person needs is first a matter of words, with no model (`swapFits`), and `SWAP_ALIKE` is
 * how strict that is. scripts/hive-lab.ts tries other values every day and says when another one would do better; a person decides.
 */
import { honeyOn, other, shorten, type Card, type Offer } from "@/lib/hive/public";
import { FITS, about, everyWord, goalsOf, goodsPart, judge, named, nearNeed, sameNeed, startTalk, takeDownGoal, talksOf, whatFor, wordsPrint, type Goal, type OwnTalk, type Round } from "./advocate";
import { copyOfRecipe, offeredBefore, swapKind, swapWords, wordsOf } from "./advocateGoods";
import { worksByItself } from "./advocateShare";
import { askById, askFirst, standingAnswers } from "./approvals";
import { isFromHive, listBoardRecipes } from "./boardRecipes";
import { openMask } from "./hiveSide";
import { makeGeneral, namesIn, privateInText, safeToSend } from "./privacyFirst";
import { listSkills, removeSkill, skillById, type Skill } from "./skills";

/** Kept with a goal (limits.swaps). A need: the question about it, what is given for it, or that they said no. Something they have: the swaps thought of for it. */
export interface SwapNotes {
  /** The question, and which of theirs it was about. */
  ask?: string; have?: string; with?: string; no?: boolean; /** They were told that they have nothing to give for it. */ told?: boolean; /** Recipes of theirs that can't leave: not looked at again for this. */ tried?: string[];
  offered?: Array<{ card: string; need: string; ask: string; /** Until it is sent or turned down. */ snap?: Card }>;
}
/** How much of the shorter one has to be in the other: of the words that say what a thing is about. */
export const SWAP_ALIKE = 0.2;
/** Swaps remembered for one thing, so that none is proposed twice. */
const REMEMBERS = 40;

type Said = { title: string; tags?: string[] };
/**
 * Is what somebody would give what this need is about? What it IS has to be the same: in English the last word of what is named (“photos”
 * of “clean product photos for a shop”). And enough of the rest. “Product descriptions for a shop” aren't “product photos for a shop”,
 * however much they share.
 */
export function swapFits(gives: string, need: Said, least = SWAP_ALIKE): boolean {
  const same = (x: Set<string>, y: Set<string>) => [...x].filter((w) => y.has(w)).length;
  const what = (s: string) => everyWord(whatFor(s)), last = (w: Set<string>) => [...w].pop() ?? "";
  const [a, b] = [what(gives), what(need.title)];
  if (!b.has(last(a)) && !a.has(last(b))) return false;
  const [x, y] = [about(gives), about(need.title, ...(need.tags ?? []))];
  const small = Math.min(x.size, y.size);
  return small > 0 && same(x, y) / small >= least;
}

const keepNotes = async (r: Round, g: Goal, swaps: SwapNotes): Promise<void> => {
  g.limits = { ...g.limits, swaps };
  await r.sql`UPDATE buzzy_advocate_goals SET limits = jsonb_set(limits, '{swaps}', ${JSON.stringify(swaps)}::jsonb) WHERE id = ${g.id} AND user_id = ${r.userId}`;
};
const setSwap = async (r: Round, g: Goal, words: string | null): Promise<void> => {
  g.limits = { ...g.limits, swap: words };
  await r.sql`UPDATE buzzy_advocate_goals SET limits = jsonb_set(limits, '{swap}', ${JSON.stringify(words)}::jsonb) WHERE id = ${g.id} AND user_id = ${r.userId}`;
};
/** A card says what it says: with other terms it is another card. Not while somebody is in a talk on it. */
async function freshCard(r: Round, g: Goal): Promise<boolean> {
  if (!g.card) return true;
  if ((await talksOf(r.sql, r.userId, true, g.id)).some((t) => t.you === "host")) return false;
  return takeDownGoal(r.sql, r.userId, g, r.hive);
}
const said = (ask: { status: string } | null): boolean => !!ask && (ask.status === "approved" || ask.status === "done");

/** Something of theirs that could be given for a need. `skill:` before the id: one that isn't on the Hive. */
interface Give { id: string; title: string; skill: Skill }
const OWN = "skill:";
/** May the name of this skill stand on a card, just as it is, and may what is in it be handed over? */
const mayGive = (r: Round, s: Skill): boolean =>
  s.source === "yours" && s.kind === "skill" && makeGeneral(s.title, r.who) === s.title && !namesIn(s.title).length && !privateInText(s.title).length && safeToSend(s.title, r.who).ok && safeToSend(wordsOf(s), r.who).ok;
const onOffer = (h: Goal): boolean => h.side === "have" && h.kind !== "work" && !!h.skillId;
/** Is it still theirs to give, under this name? */
async function stillGiven(r: Round, id: string, title: string | null): Promise<Give | null> {
  const own = id.startsWith(OWN), h = own ? null : (await goalsOf(r.sql, r.userId, ["on"])).find((x) => x.id === id && onOffer(x));
  const s = own || h ? await skillById(r.sql, r.userId, own ? id.slice(OWN.length) : h!.skillId!) : null;
  if (!s || (own && !(s.kind === "recipe" ? s.source === "yours" && safeToSend(wordsOf(s), r.who).ok : mayGive(r, s)))) return null;
  const called = swapWords(s.kind, h ? h.title : s.title);
  return title === null || called === title ? { id, title: called, skill: s } : null;
}
/** What the card of this need says they'd give, as it is kept with them. */
export const givenFor = async (r: Round, g: Goal): Promise<Skill | null> => (g.limits.swaps?.with ? (await stillGiven(r, g.limits.swaps.with, g.limits.swap))?.skill ?? null : null);
/** What to ask about: what they offer on the Hive already. For a finished piece also a way of working of theirs that isn't there, the one they use most first, and then a copy of a recipe of theirs. */
async function toGive(r: Round, g: Goal): Promise<Give | "later" | null> {
  const have = (await goalsOf(r.sql, r.userId, ["on"])).find((h) => onOffer(h) && !nearNeed(h, g));
  const offered = have ? await stillGiven(r, have.id, null) : null;
  if (offered) return offered;
  if (g.kind !== "work") return null;
  // What they were asked to offer and didn't, isn't suggested another way: not the general text BeeZilla wrote for that, either.
  const asked = new Set((await goalsOf(r.sql, r.userId)).filter((h) => onOffer(h) && h.state !== "on").map((h) => h.skillId));
  for (const s of (await listSkills(r.sql, r.userId)).filter((x) => x.source === "yours" && x.kind === "skill" && !asked.has(x.id)).sort((a, b) => b.used - a.used).slice(0, 5)) {
    const whole = await skillById(r.sql, r.userId, s.id);
    if (whole && mayGive(r, whole) && !nearNeed({ title: whole.title, tags: [], topic: whole.topic }, g)) return { id: OWN + whole.id, title: whole.title, skill: whole };
  }
  const before = await offeredBefore(r.sql, r.userId), tried = g.limits.swaps?.tried ?? [];
  for (const b of (await listBoardRecipes(r.sql, r.userId)).filter((x) => !isFromHive(x.id) && !before.has(x.id) && !tried.includes(x.id)).slice(0, 3)) {
    const copy = await copyOfRecipe(r, b, { asked: g.fromYou, look: true });
    // No AI to look it over for private things just now: that says nothing about the recipe.
    if ("later" in copy && copy.later) return "later";
    if ("skill" in copy) return { id: OWN + copy.skill.id, title: swapWords("recipe", copy.skill.title), skill: copy.skill };
    await keepNotes(r, g, { ...g.limits.swaps, tried: [...(g.limits.swaps?.tried ?? []), b.id].slice(-REMEMBERS) });
  }
  return null;
}

/** They said no: the copy of a recipe that was only made for this question goes again. The recipe itself stays as it is. */
async function dropCopy(r: Round, id: string | undefined): Promise<void> {
  const s = id?.startsWith(OWN) ? await skillById(r.sql, r.userId, id.slice(OWN.length)) : null;
  if (s?.kind === "recipe" && s.source === "yours" && !(await goalsOf(r.sql, r.userId)).some((x) => x.skillId === s.id)) await removeSkill(r.sql, r.userId, s.id);
}

/** One of the things that are on, in a round. For a need: may its card say what they'd give? For something they have: what became of the swaps thought of for it. */
export async function swapRound(r: Round, g: Goal): Promise<void> {
  if (r.over || g.limits.only || (g.kind !== "skill" && !(g.kind === "work" && g.side === "need"))) return;
  if (g.side === "have") return heardAboutSwaps(r, g);
  const notes = g.limits.swaps ?? {};
  if (notes.with) {
    // They don't offer it any more: then the card stops saying so.
    if (!(await stillGiven(r, notes.with, g.limits.swap)) && (await freshCard(r, g))) { await setSwap(r, g, null); await keepNotes(r, g, {}); }
    return;
  }
  if (notes.no || g.limits.swap || g.limits.onlyFree) return;
  if (notes.ask) {
    const ask = await askById(r.sql, r.userId, notes.ask);
    if (ask?.status === "waiting") return;
    if (!said(ask)) { await dropCopy(r, notes.have); return keepNotes(r, g, { no: true }); }
    const have = notes.have ? await stillGiven(r, notes.have, null) : null;
    if (!have) return keepNotes(r, g, {});
    if (!(await freshCard(r, g))) return;
    await setSwap(r, g, have.title);
    return keepNotes(r, g, { with: have.id });
  }
  // A finished piece they asked for themselves, and no Honey Drops to pay with: then this question is part of getting it.
  const onlySwap = g.kind === "work" && g.fromYou && !honeyOn();
  // What they asked for goes on at 0 too, but this would be an idea of BeeZilla's own.
  if (!onlySwap && !(await worksByItself(r.sql, r.userId))) return;
  // One such question at a time, and not one after the other.
  const lately = await r.sql`SELECT 1 FROM buzzy_approvals WHERE user_id = ${r.userId} AND does = 'advocate.go' AND data->>'swapFor' IS NOT NULL
    AND (status = 'waiting' OR (decided_by = 'you' AND created_at > now() - interval '1 day')) LIMIT 1`;
  if ((lately.length && !onlySwap) || (await standingAnswers(r.sql, r.userId)).rules.swap === "never") return;
  const have = await toGive(r, g);
  if (have === "later") return;
  if (!have) {
    if (!onlySwap || notes.told || (await goalsOf(r.sql, r.userId, ["asking"])).some((h) => h.side === "have")) return;
    await keepNotes(r, g, { ...g.limits.swaps, told: true });
    return r.tell("nothing_to_give", `Hardly anybody on the Hive makes a finished piece for nothing, and I have nothing of yours to give for “${named(g.title)}”. Tell me something you're good at, or make a recipe on your Idea Board, and I ask for a swap.`, { goal: g.id });
  }
  const own = have.id.startsWith(OWN), recipe = have.skill.kind === "recipe";
  const asked = await askFirst(r.sql, r.userId, {
    category: "swap", title: `I'm looking for “${named(g.title)}”. May I say that you'd give your “${named(have.title)}” for it?`,
    why: [
      g.kind === "work" && !honeyOn() ? "Hardly anybody makes a finished piece for nothing, so without this it probably won't come." : "",
      "Then others can offer you a swap, and nobody pays. I ask you again before anything is swapped.",
      own ? `It isn't on the Hive now, and this puts only its name there. ${recipe ? "I made a copy of your recipe without anything about you in it. " : ""}Before anybody gets it you read every word.` : "It also tells strangers that this wish and that offer come from the same person. They still don't learn who you are.",
    ].filter(Boolean).join("\n\n"),
    leaves: [{ label: "What the card would say you'd give", text: have.title }, ...(own && recipe ? [{ label: "What someone would get, after another yes from you", text: wordsOf(have.skill) }] : [])], does: "advocate.go", data: { goal: g.id, swapFor: have.id },
    dedupe: "swap-for:" + g.id, yes: "Yes, say so", no: "No thanks",
  });
  if (asked.state === "refused") { await dropCopy(r, have.id); return keepNotes(r, g, { no: true }); }
  await keepNotes(r, g, { ask: asked.id, have: have.id });
  if (asked.state === "approved") await swapRound(r, g);
}

/**
 * Somebody needs what the person offers, and their card says what they'd give for it. When that is something the person needs, the
 * person is asked whether to propose the swap. True when it was: then nothing else is offered on that card meanwhile.
 */
export async function proposeSwap(r: Round, g: Goal, card: Card): Promise<boolean> {
  const gives = card.terms.swap;
  if (g.side !== "have" || g.kind !== "skill" || card.side !== "need" || card.kind !== "skill" || !gives) return false;
  const notes = g.limits.swaps ?? {}, before = notes.offered ?? [];
  const known = before.find((o) => o.card === card.id);
  if (known) return !!known.snap;
  if (before.some((o) => o.snap)) return false;
  const skill = g.skillId ? await skillById(r.sql, r.userId, g.skillId) : null;
  if (!skill || !safeToSend(wordsOf(skill), r.who).ok) return false;
  const needs = (await goalsOf(r.sql, r.userId, ["on"])).filter((n) => n.side === "need" && n.kind === "skill" && !n.limits.only && swapFits(gives, n) && !nearNeed(n, g));
  for (const need of needs) {
    if ((await talksOf(r.sql, r.userId, true, need.id)).some((t) => t.state === "asking" || t.state === "dealt")) continue;
    // The words fit. Whether the thing does, a model says, like of any other card for that need.
    const [p] = await judge(r, need, [{ ...card, side: "have", title: shorten(gives, 100, false), body: `Somebody would give this in a swap: ${gives}`, tags: [] }]);
    if (!p || p.fit < FITS || !(await r.goesOn(g))) continue;
    const asked = await askFirst(r.sql, r.userId, {
      category: "swap", title: `Shall I propose a swap: your “${named(g.title)}” for someone's “${named(gives)}”?`,
      why: `Somebody on the Hive is looking for: “${named(card.title)}”. For it they'd give: “${named(gives)}”. You're looking for: “${named(need.title)}”.\n\nIf they say yes too, each side gets a look at the other's first. Then both get it at the same moment, and nobody pays.`,
      leaves: [{ label: "What they would get", text: wordsOf(skill) }], does: "advocate.go", data: { goal: g.id, card: card.id, need: need.id },
      dedupe: `swap:${g.id}:${card.id}`, yes: "Yes, propose it", no: "No thanks",
    });
    if (asked.state === "refused") return false;
    await keepNotes(r, g, { ...notes, offered: [...before, { card: card.id, need: need.id, ask: asked.id, snap: card }].slice(-REMEMBERS) });
    if (asked.state === "approved") await heardAboutSwaps(r, g);
    return true;
  }
  return false;
}

async function heardAboutSwaps(r: Round, g: Goal): Promise<void> {
  const notes = g.limits.swaps ?? {}, o = notes.offered?.find((x) => x.snap);
  if (!o) return;
  const ask = await askById(r.sql, r.userId, o.ask);
  if (ask?.status === "waiting") return;
  const done = () => keepNotes(r, g, { ...notes, offered: notes.offered!.map((x) => (x === o ? { card: x.card, need: x.need, ask: x.ask } : x)) });
  const skill = g.skillId ? await skillById(r.sql, r.userId, g.skillId) : null;
  // The very words they said yes to, or none. And only while they still need it: meanwhile it may have come from somebody else.
  const needed = (await goalsOf(r.sql, r.userId, ["on"])).some((n) => n.id === o.need);
  if (!said(ask) || !skill || !needed || wordsPrint(skill) !== g.limits.print) return done();
  if (r.noPasses || !(await r.pace.room("talk", { asked: true }))) return;
  const card = o.snap!;
  const offer: Offer = { host: goodsPart(swapKind(card.terms.swap!), card.terms.swap!, ""), caller: goodsPart(skill.kind, g.title, skill.about) };
  // Written down as sent before it is: a swap is never proposed twice, and one that got lost is found again like every talk (findTalk).
  await done();
  const t = await startTalk(r, g, card, "What you need is what my person has, and what you'd give is what they need. Shall we swap?", offer);
  if (!t) return;
  await r.sql`UPDATE buzzy_advocate_talks SET gives = ${`${skill.id}:${wordsPrint(skill)}`} WHERE id = ${t.id} AND user_id = ${r.userId}`;
  await r.tell("proposed", `Proposed a swap: your “${named(g.title)}” for “${named(card.terms.swap!)}”.`, { goal: g.id, talk: t.id });
}

/** What somebody said about a swap counts for the same one so many days; and so many hours a BeeZilla waits for the other side to say yes to its own proposal of it. */
const SAID_DAYS = 2, THEIR_YES_HOURS = 3;
/**
 * What the person said lately when BeeZilla asked whether to propose this very swap. New cards show for everybody at the same midnight, so two BeeZillas find each other the same
 * morning and each proposes it, asks about it at the other one's card and is asked at its own: up to four talks about one swap, each in the words of another card.
 * One answer is enough for all of them. `skillId`: what they'd give. `gets`: what the other side calls what they'd get.
 */
export async function saidToSame(r: Round, t: OwnTalk, skillId: string, gets: string): Promise<{ yes: string } | "no" | "waits" | null> {
  const talks = await talksOf(r.sql, r.userId);
  for (const g of (await goalsOf(r.sql, r.userId)).filter((x) => x.side === "have" && x.skillId === skillId)) {
    for (const o of [...(g.limits.swaps?.offered ?? [])].reverse()) {
      if (o.need !== t.goalId && g.id !== t.goalId) continue;
      const mine = talks.find((x) => x.goalId === g.id && x.you === "caller" && x.card.id === o.card), theirs = o.snap?.terms.swap ?? mine?.card.terms.swap;
      if (!theirs || (theirs !== gets && !swapFits(theirs, { title: gets }))) continue;
      const ask = await askById(r.sql, r.userId, o.ask);
      if (!ask || Date.now() - new Date(ask.createdAt).getTime() > SAID_DAYS * 86_400_000) continue;
      if (ask.status === "waiting") return "waits";
      if (ask.status === "declined") return "no";
      if (!said(ask)) continue;
      // Not sent yet, or on its way under another number: both sides see both talks, so the numbers of these say which one goes on. The smaller one.
      const open = !!mine && ["talking", "asking", "dealt"].includes(mine.state);
      if (open && (mine.state === "dealt" || (mine.id < t.id && Date.now() - new Date(mine.createdAt).getTime() < THEIR_YES_HOURS * 3_600_000))) return "waits";
      if (open) {
        // Without a word, and what was offered in it goes along: it can't be taken as well.
        r.heard(mine, await r.hive.leave(openMask(mine.mask)!, mine.id));
        mine.state = "closed"; mine.outcome = "They had proposed the same swap, so BeeZilla goes on with theirs.";
        await r.keepTalk(mine);
      }
      return { yes: o.ask };
    }
  }
  return null;
}

/** What the swap in this talk comes to for the person, as far as it got. Null when it isn't one. */
function swapIn(t: OwnTalk): { gives: string; gets: string } | null {
  const o = t.talk?.deal?.offer ?? t.talk?.offer?.offer, gives = o?.[t.you], gets = o?.[other(t.you)];
  // Two finished pieces are two, however alike their names are: an agenda for a garden club's evening and one for a first aid evening.
  return gives && gets && "goods" in gives && "goods" in gets && gets.goods.kind !== "work" ? { gives: gives.goods.title, gets: gets.goods.title } : null;
}
/** This many days after a swap the same one isn't done again. */
const NOT_AGAIN_DAYS = 7;
/**
 * The same swap, agreed already in another talk. Two BeeZillas with a card for what they need and one for what they have can meet in four
 * talks at once, each in its own words, and both can say yes in a different one. So nobody says yes to a second one, and when two were
 * agreed at the same moment one is called off before anything changes hands (stepDeal): the one with the later id, which both sides see alike.
 */
export async function sameAgreed(r: Round, t: OwnTalk): Promise<OwnTalk | null> {
  const it = swapIn(t);
  if (!it) return null;
  return (await talksOf(r.sql, r.userId)).find((x) => {
    const deal = x.talk?.deal, as = x.id !== t.id && deal && ["open", "ready", "kept"].includes(deal.state) ? swapIn(x) : null;
    return !!as && Date.now() - new Date(x.updatedAt).getTime() < NOT_AGAIN_DAYS * 86_400_000 && swapFits(as.gives, { title: it.gives }) && swapFits(as.gets, { title: it.gets });
  }) ?? null;
}

/** What came in a swap that began at something they offer also meets the need it was for: the one BeeZilla thought of it for, or the one they named themselves. */
export async function swapMet(r: Round, t: OwnTalk, g: Goal): Promise<void> {
  const id = g.limits.swaps?.offered?.find((o) => o.card === t.card.id)?.need;
  const wish = g.limits.swap;
  const need = (await goalsOf(r.sql, r.userId, ["on"])).find((n) => (id ? n.id === id : !!wish && n.side === "need" && n.kind === "skill" && !n.limits.only && (n.title === wish || sameNeed(n, { title: wish, tags: [] }))));
  if (!need) return;
  await r.setGoal(need.id, { state: "done", outcome: t.outcome });
  need.state = "done";
  await takeDownGoal(r.sql, r.userId, need, r.hive);
}
