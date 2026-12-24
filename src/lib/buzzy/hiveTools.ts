/**
 * The Hive in a conversation: "find a better way to…", "sell my way of…", "what are you waiting for me on?"
 *
 * One tool, use_the_hive, offered on BeeZilla's own written turn when the person's words are about it
 * (theHiveOffer), never otherwise. Telling it to is itself the go-ahead (decided 2026-12-23: no second question
 * about something they just told it to do), so `find` starts at
 * once. "Is there a better way to…?" tells it nothing: it is a question, to answer. When the model takes that to
 * the Hive all the same, the person reads the words first and says yes to them (onlyAsks).
 *
 * A yes or a no is only ever the person's own. `answer` reads it from their message this turn, for the last
 * question BeeZilla put to them (whatTheySaid, whichAsk). All of the message has to be a yes: "ok, I'll
 * think about it" is none, nor is "yes, the free one", and both paid in a test. The model has to have heard one too. What it
 * says they said counts for nothing else. What to stop is read from their words the same way (whatToStop), and nothing new
 * goes up unless their words asked for it (HiveTurn.starts).
 */
import type { Sql } from "@/lib/db";
import { HONEY_OFF, honeyOn, shorten } from "@/lib/hive/public";
import type * as Approvals from "./approvals";
import type { Ask } from "./approvals";
import type * as HivePerson from "./hivePerson";
import type { GotIt, NoteLine, OnNow } from "./hivePerson";
import { privateIn } from "./privacyFirst";
import { untrustedBlock } from "./untrusted";

export const HIVE_TOOL_MAX_PER_TURN = 2;
/** Longer than this can't be read out in a reply: the person reads it on the page, and answers there. */
const SHOWN_IN_TALK = 700;
const PAGE = "Privacy and approvals";

export type HiveDoes = Pick<typeof HivePerson, "askForGoal" | "hiveStatusForTalk" | "goingOnForTalk" | "noteForTalk" | "onNowForTalk" | "stopForTalk"> & Pick<typeof Approvals, "waitingAsks" | "answerAsk">;
/**
 * The things it calls, in one place, so a test can stand in for them. Loaded when used: the registry of
 * tools reads this file at the start, and the advocate behind these reads the registry.
 */
export const hiveDoes: HiveDoes = {
  askForGoal: async (...a) => (await import("./hivePerson")).askForGoal(...a),
  hiveStatusForTalk: async (...a) => (await import("./hivePerson")).hiveStatusForTalk(...a),
  goingOnForTalk: async (...a) => (await import("./hivePerson")).goingOnForTalk(...a),
  noteForTalk: async (...a) => (await import("./hivePerson")).noteForTalk(...a),
  onNowForTalk: async (...a) => (await import("./hivePerson")).onNowForTalk(...a),
  stopForTalk: async (...a) => (await import("./hivePerson")).stopForTalk(...a),
  waitingAsks: async (...a) => (await import("./approvals")).waitingAsks(...a),
  answerAsk: async (...a) => (await import("./approvals")).answerAsk(...a),
};

// ── is it about the Hive? ────────────────────────────────────────────────

const plain = (s: string): string => String(s ?? "").toLowerCase().replace(/[’‘`´]/g, "'").replace(/\s+/g, " ").trim();
/** Each sentence by itself: "Is there a faster way? Look on the Hive." asks and then tells. */
const sentences = (m: string): string[] => m.split(/(?<=[.?!;])\s+/);
/** The other kind of hive, with bees in it. */
const REAL_BEES = /\b(?:bees?|beekeep\w*|honeybees?|queen|swarm\w*|wasps?|hornets?|larvae?|pollen|beeswax|garden|frames?|beehives?)\b/;
const NAMED = /\b(?:the|your|our) hive\b|\bhive(?:'s)? (?:card|talk|deal|trade)s?\b/;
const isNamed = (m: string): boolean => NAMED.test(m) && !REAL_BEES.test(m.replace(/\bhoney drops?\b/g, ""));
/** "What is the Hive?" is answered from what BeeZilla knows (self-knowledge), not by going there. */
const ASKS_WHAT_IT_IS = /^(?:(?:hey|hi|so|and|ok|okay|beezilla)[ ,]+)*(?:what(?:'s| is| are|'re)|who(?:'s| is)|how (?:does|do|safe|much|many)|why|is|are|does|can (?:other|any)|tell me about|explain)\b/;
const DOING_NOW = /\b(?:what (?:are|'re|have) you (?:been )?(?:doing|up to|working on|looking for|found|find|done|got|offering|selling)|how(?:'s| is) it going|anything new|any (?:news|luck|offers|questions)|did (?:you|anyone|anybody|someone))\b/;
/** "Is it here yet?" By itself this says nothing about the Hive: theHiveTurn looks at what is going on there. */
const NEWS = new RegExp(
  "\\b(?:anything|something|nothing)\\b[^.?!]{0,60}\\b(?:yet|new|now|so far|already|back)\\b|\\b(?:any|some) (?:news|word|luck|updates?|progress|results?|answers?|repl(?:y|ies)|offers?)\\b" +
  "|\\b(?:is|are|has|have|did) (?:my|the|our|that|it|this|they|those)\\b[^.?!]{0,100}\\b(?:ready|done|finished|written|made|found|arrived?|come|came|back|(?:here|there|in|up|on) (?:yet|now|already))\\b" +
  "|\\b(?:is|are|did) (?:my|the|our|that|it|this)\\b[^.?!]{0,100}\\bhere[ .?!]*$" +
  "|\\bwhat(?:'s| is| has| did)? ?(?:came|come|became|become|happened|happen|happening)\\b[^.?!]{0,12}\\b(?:of|with|to|about)\\b|\\bwhere(?:'s| is| are) (?:my|the|our|that)\\b" +
  "|\\bhow(?:'s| is| are| far)\\b[^.?!]{0,60}\\b(?:going|coming|getting on|are you)\\b" +
  "|\\b(?:did|has|have) (?:you|anyone|anybody|someone|somebody|nobody)\\b[^.?!]{0,80}\\b(?:find|found|get|got|gotten|write|written|wrote|make|made|answer(?:ed)?|reply|replied|take|taken|offer(?:ed)?|have|yet)\\b" +
  "|\\b(?:still|are you) (?:looking|searching|waiting)\\b",
);
const BETTER = "(?:better|faster|quicker|easier|smarter|cheaper|simpler|nicer|less painful)";
const FIND = new RegExp(
  `\\b(?:find|look for|search for|hunt for|look into|get|show|see if there(?:'s| is)|is there|are there|isn't there|there (?:must|has to|should) be|know(?: of)?) (?:me |us |out )?(?:if there(?:'s| is) )?(?:a |an |any |some )?(?:much |even )?${BETTER} (?:ways?|methods?) (?:to|of|for)\\b` +
  "|\\b(?:find|look for|search for|get) (?:me |us )?(?:a |an |some )?(?:good |better |great |new )?(?:skills?|methods?) (?:for|to|that)\\b",
);
/** Theirs, by their own words: "can you share the recipe for pancakes?" asks BeeZilla for one. */
const OFFER = /\b(?:offer|sell|share|trade|swap|give away|put up|lend) (?:out )?(?:my|our) (?:own )?(?:way|ways|method|methods|skills?|recipe|system|process|trick|tricks|template) (?:of|for|to|that)\b|\b(?:offer|sell|trade|swap|put|share) [^.?!]{1,80} (?:on|to|with) (?:the|your) hive\b/;
/** "Share my recipe for soup with Anna" isn't about strangers, so for these words the model decides. */
const OFFERS_IT = /\b(?:offer|sell|trade|swap)\b/;
const WAITING = /\bwhat(?:'s| is| are|'re)? (?:you )?(?:waiting (?:for|on) (?:me|my)|waiting for (?:from )?me)\b|\bwhat are you waiting (?:for|on)\b[^.?!]*\b(?:me|my)\b|\bwhat (?:needs|do you need) (?:my|from me|me to) ?(?:yes|answer|approval|approve|ok|okay|decide|say)?\b|\bwhat (?:do|should) i (?:have to |need to )?(?:approve|say yes to|decide)(?= (?:for you|today|now|on the hive)\b|[ .?!]*$)|\b(?:any|got any) (?:questions|approvals) (?:for|from) me\b|\bwaiting for my (?:yes|answer|approval|ok|okay)\b/;
/** Said not to: "I don't want you to find a better way to do my invoices". */
const NOT_THAT = /\b(?:don't|do not|didn't|did not|can't|cannot|couldn't|won't|never|no need to|not|without) (?:\w+ ){0,4}?(?:find|look|search|hunt|get|show|offer|sell|trade|share|swap|put)(?:ting|ing)?\b|\b(?:stop|quit) (?:trying to )?(?:find|look|search|hunt)(?:ing)?\b/;
/** "Why don't you find me a better way" is an order all the same. */
const polite = (m: string): string => m.replace(/\bwhy (?:don't|do not) (?:you|we)\b/g, "please");

/**
 * "Stop looking for market plans", "you can stop looking for one", "where do I switch the market search off?", "stop
 * selling my logo method". A real person said the first three, and only heard of the switch for everything.
 */
const LOOKS = "(?:looking|look|searching|search|hunting)";
const STOP_LOOKING = `(?:stop|quit|cancel|end|call off|no need to|(?:don't|do not)(?: (?:have|need) to)?) (?:keep |the |my |your |that |this |all )*${LOOKS}`;
const STOP = new RegExp(
  // Nothing behind it, or one of it, or for me: then there is nothing else it could be about.
  `\\b${STOP_LOOKING}(?: for (?:one|it|that|this|those|them|me|any|anything|any more))?(?: (?:now|please|then|any ?more))*(?=$|[.,!?;])` +
  `|\\b${STOP_LOOKING} for [^.?!]{1,80} for me\\b` +
  "|\\b(?:switch|turn|shut) (?:the |my |your |that |this )(?:[a-z-]+ ){0,4}?search(?:es)? off\\b|\\b(?:switch|turn|shut) off (?:the |my |your |that |this )(?:[a-z-]+ ){1,4}?search\\b" +
  "|\\b(?:stop|quit|cancel|end|call off) (?:the |my |your |that |this )(?:[a-z-]+ ){0,4}?search(?:es)?\\b",
);
/** "Stop looking for typos and write it" is about the work at hand, so with something named it has to be all they say. Then the model decides. */
const STOP_THIS = new RegExp(`\\b${STOP_LOOKING} for (?!(?:.* )?(?:and|then|just|but)\\b)[^.?!,;]{2,100}[.!?]*$`);
const STOP_ANY = new RegExp(`\\b${STOP_LOOKING}\\b|\\b(?:switch|turn|shut)\\b[^.?!]{0,60}\\bsearch(?:es)?\\b`);
const STOP_OFFER = /\b(?:stop|quit|no longer|don't|do not) (?:offer(?:ing)?|sell(?:ing)?|trad(?:e|ing)) (?:my|our|it|that|this)\b/;
/** What is up there comes down, whichever of the two it is. */
const TAKE_DOWN = /\b(?:take|remove|delete|withdraw|pull|get) (?:my|our|that|the|it)\b[^.?!]{0,60}\b(?:off|down from|from) the hive\b/;
/** "Stop." and nothing else. What it means is what BeeZilla spoke of a moment before. */
const STOP_IT = /^(?:(?:ok|okay|please|just|no|oh|beezilla|hey|you can|can you|could you|i said|now|enough|that's enough|never mind|forget it)[ ,.!]+)*(?:(?:stop|cancel|quit)(?: (?:it|that|this|that one|this one))?|(?:drop|end|forget) (?:it|that|this)|call (?:it|that) off)(?: (?:now|please|then|for now|any ?more))*(?=$|\s*[.,!;])/;
const STOPPING = "(?:stop|quit|cancel|end|switch|turn|shut|remove|withdraw)(?:ped|ping|ing|ed)?\\b";
/** Not today, or only under a condition: "stop it tomorrow". "Stop looking for a plan for tomorrow" says which one. */
const NOT_NOW = "(?:if (?!possible|you (?:can|don't))|(?<!\\bfor )(?:tomorrow|later|tonight|next (?:week|month)|not (?:yet|now|today)))\\b";
/** The same words, asking, telling or saying not to: "don't stop looking…", "have you stopped looking…?" In a test they ended the search. */
const NO_STOP = new RegExp(`\\b(?:don't|do not|never|didn't|did not|won't|wouldn't|shouldn't|no need to|not|without) (?:\\w+ ){0,3}?${STOPPING}|\\b(?:why|when|how come|what if|what happens (?:if|when))(?: \\w+){0,3}? ${STOPPING}|\\b(?:did|have|are) you (?:\\w+ ){0,3}?${STOPPING}|\\b(?:is|was|has) (?:it|the|my|that)\\b[^.?!]{0,80}\\b(?:stopped|cancel{1,2}ed|ended)\\b|\\bwho (?:\\w+ )?${STOPPING}|\\bif (?:you|i|we|it) (?:\\w+ )?${STOPPING}|\\bwould it\\b[^.?!]{0,40}\\b${STOPPING}|(?<!\\bi )\\b(?:said|says|told (?:me|you|us)|asked (?:me|you|us))(?: to)? ${STOPPING}|\\b${STOPPING}[^.?!]*\\b${NOT_NOW}|\\b(?:should|shall) (?:i|we) (?:\\w+ )?${STOPPING}`);
/** `loosely`: "stop looking at me" too. That is enough only when the Hive is named, or a model called for it. */
const saysStop = (m: string, loosely: boolean): boolean => !NO_STOP.test(m) && [STOP, STOP_THIS, STOP_OFFER, TAKE_DOWN, STOP_IT, ...(loosely ? [STOP_ANY] : [])].some((r) => r.test(m));

const ASKING_FIRST = "^(?:(?:hey|hi|so|and|ok|okay|but|beezilla)[ ,]+)*";
/** They ask BeeZilla something; they don't tell it to go and look. */
const ASKS_ONLY = new RegExp(
  `\\b(?:is|are|isn't|aren't|was) there\\b|\\bthere (?:must|has to|should|might|could) be\\b|(?<!\\b(?:see|check|look|out) )\\bif there(?:'s| is| are)\\b|\\bknow(?: of)? (?:me |us )?(?:a |an |any |some )?(?:much |even )?${BETTER}` +
  `|\\bshow (?:me |us )|${ASKING_FIRST}(?:how|where|when|why|who|what|which|do|does|did|have|has)\\b` +
  // "Will I ever find…?", "Is it hard to find…?", "My boss told me to find…": nobody told BeeZilla to go.
  `|${ASKING_FIRST}(?:is|are|am|was|will|would|could|can|should|shall|might)\\b(?! (?:you|someone|somebody|anyone|anybody|beezilla|the hive)\\b)|\\b(?:wants|told (?:me|us)|asked (?:me|us)|asks (?:me|us)|expects (?:me|us)|tried|trying|managed) to (?:find|look|search|get)\\b`,
);
const TELLS_IT_TO = "\\b(?:find|look for|search for|hunt for|look into|get) (?:me |us |out )?(?:if there(?:'s| is) )?(?:a |an |any |some )?(?:much |even )?" + BETTER +
  "|\\b(?:look|ask|search|check|go|try)\\b[^.?!]{0,60}\\b(?:the|your|our) hive\\b";
const TELLS = new RegExp(TELLS_IT_TO);
/** "Is there a smarter way to hide my tattoo for the interview?" went up as a card in a test, before she had read a word of it. */
export const onlyAsks = (message: string): boolean => {
  const all = sentences(polite(plain(message)));
  return all.some((s) => ASKS_ONLY.test(s)) && !all.some((s) => !ASKS_ONLY.test(s) && TELLS.test(s));
};

/** Getting somewhere, wording a sentence, living better: a better way to do those is a question, not a trade. */
const NOT_A_METHOD = new RegExp(`${BETTER} (?:ways?|methods?) (?:to|of|for) (?:get(?:ting)?|travel|driv|fly|walk|go(?:ing)?|commut|reach|say|phras|word|spell|pronounc|liv|sleep|los|feel|die|cook|tell)`);

/** What only their own rows say: the questions that wait for them, what is looked for and offered now, and the words of all that is going on or came lately. */
export interface There { asks: readonly Ask[]; on: readonly OnNow[]; going: readonly string[] }
export interface HiveTurn {
  offer: boolean;
  lockdown: boolean;
  why: "find" | "offer" | "stop" | "status" | "answer" | null;
  /** Their words leave no doubt, so the tool is called and not left to the model (toolSelect.ts). */
  sure: boolean;
  /** Their words ask for something new there. Otherwise a model that starts a search or an offer is told no (doTheHive). */
  starts: boolean;
}
type HiveInput = { agent?: unknown; message: string; lastReply?: string | null; spoken?: boolean; lockdown?: boolean };
/**
 * Is use_the_hive on the table this turn? BeeZilla's own written turn only: an agent has its own job, and a
 * spoken turn on the voice lane has no tools. Words alone are enough when they name the Hive, tell BeeZilla to find a better
 * way or offer what is theirs. For everything else something of theirs has to be there (`there`): "ok, tomorrow" is an answer only when
 * BeeZilla just asked them something of the Hive's, and "how do I turn off the safe search?" stops nothing for somebody who has no search
 * on. Both happened in a test. In Lockdown it is never offered and `lockdown` says to explain.
 */
export function theHiveOffer(input: HiveInput, there: There = { asks: [], on: [], going: [] }): HiveTurn {
  const no: HiveTurn = { offer: false, lockdown: false, why: null, sure: false, starts: false };
  const m = input.agent || input.spoken ? "" : polite(plain(input.message).slice(0, 2000));
  if (!m) return no;
  const last = String(input.lastReply ?? "");
  const is = (why: HiveTurn["why"], sure: boolean, starts = false): HiveTurn => ({ offer: !input.lockdown, lockdown: input.lockdown === true, why, sure, starts });
  const named = isNamed(m), nobodysBees = named || !REAL_BEES.test(m);
  // First, because "yes, offer it on the Hive" is an answer.
  const answer = answers(m, last, there.asks);
  if (answer) return is("answer", answer === "clear");
  const stop = stops(m, named, last, there.on, there.asks.some((a) => holds(last, a.title)));
  if (stop) return is("stop", stop === "sure");
  const says = (r: RegExp): string | undefined => sentences(m).find((s) => r.test(s) && !NOT_THAT.test(s));
  const offer = nobodysBees ? says(OFFER) : undefined;
  if (offer) return is("offer", named || OFFERS_IT.test(offer), true);
  const find = says(FIND);
  // "Is there a faster way to fold a shirt?" is a question first: there the model decides. "Did you find one yet?" asks for news.
  if (find && !/\b(?:did|have|has) (?:you|anyone|anybody|someone|somebody)\b/.test(find) && (named || !NOT_A_METHOD.test(m))) return is("find", named || (!onlyAsks(m) && /\b(?:my|our|i|we)\b/.test(m)), true);
  if (WAITING.test(m) && (named || there.asks.length || there.going.length)) return is("status", named || there.asks.length > 0);
  if (named && (DOING_NOW.test(m) || NEWS.test(m) || NO_STOP.test(m) || !ASKS_WHAT_IT_IS.test(m))) return is("status", true, !DOING_NOW.test(m) && !NEWS.test(m) && !NO_STOP.test(m) && !WAITING.test(m) && !NOT_THAT.test(m));
  // "Anything yet for my market day?", in a new talk, the day after.
  if (there.going.length && asksForNews(m)) {
    // Another talk is under way, and BeeZilla's last words in it weren't about the Hive.
    const elsewhere = !!plain(last) && !/\bhive\b/i.test(last);
    const names = [...kernel(m)].filter((w) => !ASKING.has(w));
    if (names.length ? there.going.some((words) => { const all = kernel(words); return names.filter((w) => all.has(w)).length / names.length >= 0.6; }) : !elsewhere) return is("status", !elsewhere);
  }
  return no;
}
const asksForNews = (m: string): boolean => m.length <= 300 && NEWS.test(m);

/**
 * Does it stop something there? Said about the Hive, always. Else it has to name something that is on, or name nothing while the Hive is what
 * BeeZilla just spoke of: "Stop." right after "I'm still looking on the Hive for…" is about that, and in the middle of a letter it isn't.
 */
function stops(m: string, named: boolean, last: string, on: readonly OnNow[], asked: boolean): "sure" | "maybe" | null {
  if (!saysStop(m, named) || (!named && REAL_BEES.test(m))) return null;
  if (named) return "sure";
  if (!on.length) return null;
  // Right after a question, "cancel that" may as well be the no to it: then the model decides which of the two.
  if (asked && STOP_IT.test(m) && !STOP.test(m)) return "maybe";
  const what = stopsWhat(m);
  if (what.size) return on.some((g) => [...kernel(g.title)].some((w) => what.has(w))) ? "sure" : null;
  const said = plain(last);
  if (/\bhive\b/.test(said) || on.some((g) => holds(last, g.title))) return "sure";
  return STOP_IT.test(m) && !STOP.test(m) ? null : said ? "maybe" : "sure";
}
/** What a stop names, in their own words: "stop the logo search", "take my shop texts off the Hive", "stop looking for market plans". */
function stopsWhat(m: string): Set<string> {
  const said: string[] = [];
  for (const r of [
    /\b(?:looking|look|searching|search|hunting|hunt|offering|offer|selling|sell|trading)\b(?: for)?([^.?!,;]*)/g,
    /\b(?:stop|quit|cancel|end|call off|switch|turn|shut|take|remove|delete|withdraw|pull)\b((?: [a-z0-9'-]+){0,8}?) (?:search(?:es)?|off|down|from the hive|cards?|offers?)\b/g,
    /\b(?:switch|turn|shut) off((?: [a-z0-9'-]+){0,6}?) search(?:es)?\b/g,
  ]) for (const x of m.matchAll(r)) said.push(x[1]!);
  return kernel(said.join(" "));
}

/** Words of asking for news. What is left of the message says what about. */
const ASKING = new Set("anything something nothing new news word luck update updates progress result results answer answers answered reply replies offer offers offered ready done finished written write wrote find found arrived arrive came come comes coming back happened happening became become going along getting asked asking said told tell show read open today tomorrow yesterday already still waiting waited looking anybody anyone somebody someone nobody made make making gotten bought buying take took taken where when what whats will would does could there here were been being since time soon right please honey drops drop beezilla know whether okay thanks hello".split(" "));
/**
 * The same, with what their own rows say looked up when the words could hang on it, and only then: nothing leaves. In a real run two people
 * asked three times for something that lay with their recipes, without naming the Hive, and BeeZilla answered that it couldn't see anything.
 */
export async function theHiveTurn(sql: Sql, userId: string, input: HiveInput, does: Pick<HiveDoes, "goingOnForTalk" | "waitingAsks" | "onNowForTalk"> = hiveDoes): Promise<HiveTurn> {
  if (input.agent || input.spoken) return theHiveOffer(input);
  const m = polite(plain(input.message).slice(0, 2000)), last = String(input.lastReply ?? "");
  const read = async <T>(what: string, get: Promise<T[]>): Promise<T[]> => get.catch((e: unknown) => { console.warn(`[hive] ${what} couldn't be read:`, e instanceof Error ? e.message : e); return []; });
  const waiting = WAITING.test(m);
  const asks = (m.length <= 200 && last.includes("?") && (soundsLikeAnAnswer(m) || STOP_IT.test(m))) || waiting ? await read("what waits for them", does.waitingAsks(sql, userId)) : [];
  const on = saysStop(m, true) ? await read("what is on", does.onNowForTalk(sql, userId)) : [];
  const turn = theHiveOffer(input, { asks, on, going: [] });
  if (turn.why || !(waiting || asksForNews(m))) return turn;
  return theHiveOffer(input, { asks, on, going: await read("what is going on", does.goingOnForTalk(sql, userId)) });
}

export const HIVE_SENTENCE =
  "\n\nTHE HIVE. The Hive is where BeeZilla meets other people's BeeZillas, without saying who anyone is, and trades ways " +
  "of doing things. This message may be about it. Use use_the_hive: action find with `what` (they want a better way to do " +
  "something of theirs: start at once, don't ask first), offer with `what` (something they are good at), status (what you " +
  "look for and offer there, what came of it ('is it here yet?'), and what waits for their answer), stop with `what` (they want you to stop looking for or offering " +
  "one thing; it is only that one, the rest goes on), or answer with `which` and `yes_or_no` (they just said yes or no to a " +
  "question you put to them). When they only ask whether there is a better way, answer that yourself; the Hive is for when they " +
  "tell you to look, or when your own answer isn't enough. If it turns out not to be about their work or the Hive, don't call it and just answer. " +
  "`what` is in general words: no names, no addresses, nothing private. Say in one or two plain sentences what the tool says " +
  "happened, never more: nothing was found, agreed, bought or sold unless it says so. When you put a waiting question to " +
  "them, say that it is about the Hive, give its title and every word that would leave exactly as the tool gave them, end " +
  "with that question, and ask nothing else in the same reply. If you speak of its risk, say what could go wrong, in the tool's words, and not only a number.";
export const HIVE_LOCKDOWN_SENTENCE =
  "\n\nTHE HIVE IS OFF. This message seems to be about the Hive, and Lockdown is on, so nothing of theirs goes there. If that is " +
  "what they meant, say so in one sentence and that they can change it with the privacy control at the top; then help with " +
  "what you can do here. What they got there before is still theirs: recipes in Talk, under Recipes, and the rest on the Hive page. Never say that you looked, asked or offered anything there.";

/** The short note is never longer than this, whatever is going on there. */
export const HIVE_NOTE_MOST = 1_900;
/** Words that stand in the name of anything. "What can I make with eggs and rice?" isn't about "How to make a weekly plan". */
const EVERYDAY = new Set((
  "make makes making write writes writing read reads reading weekly daily monthly yearly people person really follow follows clear clearly easy easily quick quickly fast faster better best good great " +
  "nice simple simply short shorter long longer small large little whole full ready finished complete plain honest right left start step steps line lines page pages list lists work works working text texts word words " +
  "idea ideas help helps keep keeps take takes give gives turn turns show shows tell tells think thinks know knows mean means explain sentence sentences question questions answer answers like love wants needs using used uses without " +
  "within under over into onto each every some many much most other others another first last next minutes minute hours hour days week weeks month months year years today tomorrow morning evening night home house place part parts time times less " +
  "own real same only ones both between before after during while something anything everything nothing somebody someone anybody").split(" "));
/** What somebody says of a thing that is on its way, that came, or that they don't want any more. Without one of these their words are about the work at hand. */
const OF_IT = /\b(?:here|yet|there|still|com(?:e|es|ing)|came|arrived?|ready|done|finish(?:ed)?|found|find|wait(?:s|ing)?|questions?|offer(?:s|ed)?|hive|honey|trades?|deal|swap|price|costs?|sold|sell|bought|buy|paid|pay|need (?:it|that|one|any)|any ?more|no longer|(?:have|got|has) (?:one|it|that|mine)|myself|forget|cancel|drop|leave|never mind|enough|stop|where|open)\b/;
/**
 * What this person has going on there, beside every ordinary message. "Is the bowl text here? show it to me" and "Still nothing for
 * Saturday?" were asked in a real run and matched no list of words, and BeeZilla answered that it couldn't see anything. So it
 * knows, and the model decides whether what they say is about it. "" when there is nothing, when something private is said (that is none
 * of the Hive's business), and when it can't be read: that never costs the reply. `near`: their words name one of these and ask about it or
 * let go of it, or BeeZilla put a question of these to them just now: then the tool goes with it. A turn with a tool on offer doesn't come
 * word by word, and nobody who has something on the Hive should wait longer for every answer: the note alone answers "is it here yet?".
 */
export async function theHiveNote(sql: Sql, userId: string, message: string, does: Pick<HiveDoes, "noteForTalk"> = hiveDoes, lastReply = ""): Promise<{ note: string; near: boolean }> {
  const m = plain(message);
  if (!m || privateIn(message).length) return { note: "", near: false };
  const all = await does.noteForTalk(sql, userId).catch((e: unknown) => { console.warn("[hive] the short note couldn't be read:", e instanceof Error ? e.message : e); return [] as NoteLine[]; });
  const said = kernel(m);
  const near = all.some((x) => (!!x.asks && holds(lastReply, x.asks)) || (OF_IT.test(m) && [...kernel(x.title)].some((w) => said.has(w) && !EVERYDAY.has(w))));
  for (let n = all.length; n > 0; n -= 1) {
    const some = all.slice(0, n), links = some.flatMap((x, i) => (x.link ? [`${i + 1}: [${x.link.label}](${x.link.href})`] : []));
    const note = "\n\nTHEIR HIVE, in short. The Hive is where BeeZilla trades with other people's BeeZillas, without saying who anyone is. This is what is " +
      "going on there for this person. Only bring it up if what they say is about it. If it isn't, answer as if this note weren't here, and " +
      "don't mention the Hive, not even at the end.\n" +
      untrustedBlock("agent_reply", some.map((x, i) => `${i + 1}. “${named(x.title).slice(0, 100)}”: ${x.now}.`).join("\n"), { label: "what is going on on the Hive" }) +
      (links.length ? `\nThese are here, in their account and not on some computer. They open at:\n${links.join("\n")}\nWhen they ask for one, say that it is here and put its link on a line of its own, copied exactly.` : "") +
      (near ? "\nTo stop one of these, to put a waiting question to them or to pass on their answer, call use_the_hive (stop, status, answer). Say only what stands here or what the tool says."
        : "\nSay only what stands here. You can't change anything there in this answer: if they want one of these stopped or answered, ask which one, by its name. The Hive page does it too.");
    if (note.length <= HIVE_NOTE_MOST) return { note, near };
  }
  return { note: "", near: false };
}

export const USE_THE_HIVE_TOOL = {
  type: "function",
  function: {
    name: "use_the_hive",
    description:
      "The Hive, where BeeZilla trades ways of doing things with other people's BeeZillas. find: look for a better way to do something the person does. " +
      "offer: put up something they are good at. stop: stop looking for or offering one thing. status: what is going on there, whether something has come yet, and which questions wait for the person. " +
      "answer: pass on the yes or no the person just gave to one of those questions.",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["find", "offer", "stop", "status", "answer"] },
        what: { type: "string", description: "For find and offer: what it is about, in general words, without names or anything private. For stop: which one, as they call it." },
        piece: { type: "boolean", description: "For find: true only when they want one finished piece made for them (a text, a table, a simple drawing) instead of a way to do it." },
        in_return: { type: "string", description: "For offer: what they want back for it, only if they said so, in general words." },
        which: { type: "string", description: "For answer: the title of the question they answered." },
        yes_or_no: { type: "string", enum: ["yes", "no"], description: "For answer: what they said." },
      },
      required: ["action"],
    },
  },
} as const;

// ── what the person said ─────────────────────────────────────────────────

const bare = (s: string): string => plain(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const holds = (text: string, words: string): boolean => !!bare(words) && ` ${bare(text)} `.includes(` ${bare(words)} `);
const wordsIn = (s: string): Set<string> => new Set(bare(s).split(" ").filter((w) => w.length > 3));

const START = "(?:(?:oh|um+|uh+|well|hmm+|ok|okay|alright|right|so|beezilla|hey)[ ,.!]+)*";
const YES = new RegExp(`^${START}(?:yes|yeah|yep|yup|sure|ok|okay|absolutely|definitely|of course|please do|go ahead|go for it|do it|do that|approve(?:d| it| that| this)?|i approve|sounds good|that's fine|fine|fine by me|i agree|agreed|say yes|let's do it)(?=$|[ ,.!:;-])`);
/** A no to this question: "no", "please don't", "I don't want it", "don't buy it". "Don't make slides" and "No picture, a 3D model" are about other work. */
const DO_IT = "(?:do|get|buy|take|offer|sell|swap|trade|pay|send|put|share|accept|spend)";
const NO = new RegExp(`^${START}(?:no thanks|no thank you|no way|no need(?: for (?:it|that|this))?|no(?:,? no)*|nope|nah|not interested|not really|not (?:this|that)(?: one| time)?|(?:please )?(?:don't|do not|never)(?: ${DO_IT}(?: (?:it|that|this|them|that one|this one))?)?|decline(?:d| it| that)?|reject(?: it| that)?|refuse|say no|i'd rather not|rather not|i don't (?:want|need|like)(?: (?:it|that|this|them|one|any|that one|this one|to ${DO_IT}\\b[^,.!?;:]{0,40}|to))?|skip (?:it|that|this)(?: one)?|(?:leave|forget|drop) (?:it|that|this)|(?:i'll )?pass(?: on (?:it|that|this))?|better not|not worth it|(?:absolutely|definitely|certainly|of course|surely) not)` +
  "(?=$|[,.!:;)]|\\s*[–—-]\\s|\\s+(?:please|thanks|thank you|beezilla|for me|at all|sorry|today|really|it's|that's|i|too)\\b)");
/** And behind it something else for BeeZilla to do: then the message is about that. */
const AN_ORDER = /^(?:(?:but|and|just|please|instead|rather|then|so|can you|could you|will you|would you|you can|let's|i want|i need|i'd like|we need) )*(?:make|draw|write|create|show|tell|give|send|find|look|search|get|use|try|change|add|put|plan|help|explain|translate|summari[sz]e|fix|check|read|open|start|design|build|edit|list|compare|calculate|remind|call|book|schedule|turn|convert|prepare|finish|continue|do|sing|record|animate|print|rewrite|save)\b|\binstead\b/;
/** Begins like a no and is none: "No-brainer!", "No rush, get it when you can", "Don't see why not". Each sent a seller away for good in a test. */
const NOT_A_NO = new RegExp(`^${START}(?:no(?: |-)(?:rush|hurry|objections?|brainer|biggie|issues?|harm|reason not|matter|clue|problem|worries|idea|need to ask|doubt)|don't (?:see why not|wait|hesitate|forget|let|miss|lose|worry|know|mind|care|you)|never (?:mind|tried|better)|i don't want to (?:wait|miss|lose|decide)|no,? (?:no,? )?(?:go ahead|do it|get it|take it))\\b|^(?:\\S+ )*(?:no (?:problem|worries|idea|doubt)|never mind)\\b`);
/** A no with its reason behind it: "No thanks, I'll ask my sister to take them." */
const PLAIN_NO = new RegExp(`^${START}(?:no thanks|no thank you|nope|nah|no)(?=$|[ ,.!:;])`);
/** Right behind that no, these say when instead: "no, not now", "no, let me think about it". */
const NO_BUT_LATER = /^[ ,.!-]*(?:(?:but|well|maybe|perhaps|just|please|sorry)[ ,]+)*(?:not (?:now|yet|today|right now|at the moment|this week)|later|tomorrow|tonight|another time|some other time|next (?:time|week|month)|in a (?:bit|while|minute|moment)|ask me|remind me|give me (?:a|some)|let me|(?:i'll|i will|i need to|i have to|i want to|i've got to) (?:think|sleep on|consider)|[^.?!]* first\b)/;
/** Neither: they want to come back to it. */
const LATER = /\b(?:later|tomorrow|tonight|another time|some other time|next (?:time|week|month)|not (?:now|yet|today|right now|at the moment)|in a (?:bit|while|minute|moment)|(?:i'll|i will|let me|need to|have to|want to|got to|gotta) (?:think|sleep on|ask|see|check|consider|talk (?:to|with))|think (?:about|it over)|sleep on it|remind me|give me (?:a|some) (?:minute|moment|time|day)|i'm not sure|not sure yet)\b/;
export const wantsToWait = (message: string): boolean => LATER.test(plain(message));
/** Their whole message says so, and nothing else: in "Draw a poster for the sale tomorrow" the day is the poster's. */
const WAITS = new RegExp(
  "^(?:(?:maybe|perhaps|probably|but|and|just|please|sorry|actually|i think|ask me|ask|remind me|tell me|let's|do|we|we can|we'll|i'll|i will|can we|can this|can that|can it|can you|could we|could you|will|do|decide|answer|look|wait|have to|need to|must|it|this|that|about it|about that|again|until|till|at it) )*" +
  "(?:later|tomorrow|tonight|another time|some other time|next (?:time|week|month)|in a (?:bit|while|minute|moment)|not (?:now|yet|today|right now|at the moment|this week)|(?:i'm )?not sure(?: yet)?|sleep on it|give me (?:a|some) (?:minute|moment|time|day)|remind me)" +
  "(?: (?:please|again|maybe|then|about it|about that|about this|on it|on that|at it|morning|afternoon|evening|first|yet|today|ok|okay|tomorrow|later|tonight))*$" +
  "|^(?:but |and |sorry |well |maybe )*(?:i'll|i will|let me|i|we|we'll|i'd|i'm going to)(?: (?:have to|need to|want to|should|would|like to|rather|just|first|got to|gotta|must|really))* (?:think|sleep|ask|check|consider|talk|decide|see(?= if| what| when|$)|look at it|wait)\\b[^.?!,;]{0,40}$",
);
const LITTLE = /^(?:yes|yeah|yep|no|nope|ok|okay|alright|fine|sure|thanks|thank you|please|sorry|hmm+|um+|oh|well|great|good|beezilla|hey|right|so|then)(?: (?:yes|yeah|ok|okay|fine|sure|thanks|thank you|please|sorry|then|beezilla))*$/;
const REASON = /^(?:i'm|i am|i have|i've|it's|it is|we're|we are|because|since|my|there's|too)\b/;
export function onlyWaits(message: string): boolean {
  const parts = plain(message).split(/[.,!?;:]+|\s[–-]\s/).map((p) => p.trim()).filter(Boolean);
  const waits = parts.filter((p) => WAITS.test(p.replace(new RegExp(`^${START}`), "")));
  return waits.length > 0 && parts.every((p) => waits.includes(p) || LITTLE.test(p) || REASON.test(p));
}

const THAT_ONE = "(?:that one|this one|it|that|this|them)";
/** A yes by itself. */
const A_YES = new RegExp(`^(?:yes|yeah|yep|yup|sure(?: thing)?|absolutely|definitely|of course|please do|go ahead|go for it|do ${THAT_ONE}|(?:get|take|buy|offer|sell|swap|make|send)(?: me| us)? ${THAT_ONE}|put it up|i approve|approved?(?: ${THAT_ONE})?|sounds (?:good|great|perfect)|go on then|that works|works for me|by all means|i agree|agreed|say yes|let's (?:do|get|take|buy) ${THAT_ONE}|i'll (?:take|have|buy) ${THAT_ONE}|let's go|you (?:can|may)|i want (?:it|that)|i'd (?:like|love) (?:it|that)|i would like (?:it|that))(?![\\p{L}\\p{N}'])`, "u");
/** What may stand beside one without making it something else: a thank you, a little word. */
const BESIDE = /^(?:ok|okay|alright|oh|um+|uh+|well|hmm+|so|beezilla|hey|please|pls|thanks(?: a lot| so much)?|thank you(?: (?:so|very) much)?|for me|for us|then|now|why not|i do(?=\s*(?:$|[,.!;]))|very good|that's (?:fine|ok|okay|good|great)(?: by me| with me)?|it's (?:fine|ok|okay)|fine(?: by me| with me)?|great|perfect)(?![\p{L}\p{N}'])/u;
/** "The invoices one" says which they mean, when those are words of the question. "The free one" and "the other one" are other ones. */
const THE_ONE = /^(?:to )?(?:the|that|this) ([^,.!?;:]{1,40}?) one(?![\p{L}\p{N}'])/u;
/** Said alone, these are a yes to a question. "Ok thanks" may just as well be a goodbye, and "that's okay" a no thank you. */
const JUST_THAT = /^(?:ok|okay|alright|that's fine|fine(?: by me| with me)?|great|perfect)(?:[ ,.!]+(?:then|please|beezilla))*[ .!]*$/;
/** Money, a share or less of it: “yes, for $40” and “yes, -10” are about something else than 40 Honey Drops. */
const MONEY = /[$€£¥%]|(?<![\p{L}\p{N}])[-−]\d/u;
/** The price, said back: "yes, for 40 is fine". "40 photos" is none. */
const PRICE = /^(?:(?:for|pay) )?(?:the )?(\d[\d,.]*\d|\d)(?: honey drops?| drops?)?(?: is (?:fine|ok|okay|good|alright))?(?![\p{L}\p{N}']|\s+(?!(?:please|pls|thanks|thank|then|for|now|ok|okay|on|honey|it's|that's|go|sure|yes|great|perfect|fine)\b)[\p{L}])/u;
/**
 * Words that change what is agreed, or say nothing about which one. A stranger can put any word in the name of what they sell: "Yes, for 5
 * Honey Drops" paid 40 for “Product photos in 5 steps”, and "I want it for free" paid 40 for “Stress-free product photos”.
 */
const CHANGES_IT = new Set((
  "not no never none nothing nobody neither nor cannot without except unless if only just but though although however too so very much many more most less least few fewer half double twice once " +
  "one two three four five six seven eight nine ten eleven twelve twenty thirty forty fifty hundred free cheap cheaper cheapest expensive costly price prices priced cost costs pay paid paying money honey drop drops " +
  "other others another different instead rather else better best worse first second third last next before after later soon tomorrow today until till when while then again still already yet wait stop cancel hold back leave keep " +
  "may might maybe perhaps could would should must why how what which who where whether is are was were be been do does did can will say tell ask show see read check think know bad wrong all both every any some with").split(" "));

/**
 * A clear yes or no, from the person's own words. A yes has to be one from the first word to the last: one word that
 * is neither part of it nor a name for this one (a word of its title), and it is null, like anything with a doubt or a question
 * in it, or with a number that isn't the price.
 */
export function whatTheySaid(message: string, title = "", honey?: number): "yes" | "no" | null {
  // "Yes, why not?" asks nothing.
  const m = plain(message).replace(/^((?:yes|yeah|yep|sure|ok|okay)\b[^?]{0,20}) why not\?[ .!]*$/, "$1");
  if (/^(?:(?:👍|👌|✅)(?:\p{Emoji_Modifier}|\uFE0F|\s)*)+$/u.test(m)) return "yes";
  if (/^(?:(?:👎|❌)(?:\p{Emoji_Modifier}|\uFE0F|\s)*)+$/u.test(m)) return "no";
  if (!m || m.length > 200 || m.includes("?") || MONEY.test(m) || NOT_A_NO.test(m)) return null;
  const no = PLAIN_NO.exec(m);
  if (LATER.test(m) && (!no || NO_BUT_LATER.test(m.slice(no[0].length)))) return null;
  const said = NO.exec(m);
  // "No, I want it for free" and "not unless it's cheaper" are the beginning of a talk about it.
  if (said) return /\byes\b|\b(?:unless|if)\b|\b(?:i want|i'd like|i'd take|i'll take|give me) (?:it|that|one|them)\b/.test(m) || m.slice(said[0].length).split(/[,.!:;)]+|\s[–—-]\s/).some((part) => AN_ORDER.test(part.trim())) ? null : "no";
  if (JUST_THAT.test(m)) return "yes";
  const known = new Set([...bare(title).split(" ").filter((w) => !/\p{N}/u.test(w) && !CHANGES_IT.has(w)), "the", "my", "your", "a", "for", "on", "hive", "to", "of"]);
  if (honey === 0) for (const w of ["free", "nothing"]) known.add(w);
  const which = (s: string): string | undefined => { const o = THE_ONE.exec(s); return o && bare(o[1]!).split(" ").every((w) => known.has(w)) ? o[0] : undefined; };
  let rest = m, yes = false;
  for (;;) {
    rest = rest.replace(/^[^\p{L}\p{N}]+/u, "");
    if (!rest) return yes ? "yes" : null;
    const go = A_YES.exec(rest)?.[0];
    const price = yes ? PRICE.exec(rest) : null;
    if (price && Number(price[1]!.replace(/[,.](?=\d{3}(?!\d))/g, "")) !== honey) return null;
    // After the yes, words of the question's own title: "yes, offer my newsletter recipe".
    const word = yes ? /^[\p{L}\p{N}']+/u.exec(rest)?.[0] : undefined;
    const part = go ?? price?.[0] ?? BESIDE.exec(rest)?.[0] ?? which(rest) ?? (word && known.has(bare(word)) ? word : undefined);
    if (!part) return null;
    if (go) yes = true;
    rest = rest.slice(part.length);
  }
}
/** "Yes, sell it" to a question about buying is about something else, and so is "yes, buy it" to one about offering. */
const OTHER_WAY: Partial<Record<Ask["category"], RegExp>> = { spend_honey: /\b(?:sell|offer|swap|make|send)\b/, take_free: /\b(?:sell|offer|swap|make|send)\b/, offer: /\b(?:buy|get|take|swap|make)\b/, swap: /\b(?:buy|sell)\b/ };
/** The same, to this very question: at its price, and "for free" only when it is. */
const saidTo = (ask: Ask, message: string): "yes" | "no" | null => {
  const said = whatTheySaid(message, ask.title, ask.category === "take_free" ? 0 : ask.honey || undefined);
  return said === "yes" && OTHER_WAY[ask.category]?.test(` ${bare(message)} `.replace(` ${bare(ask.title)} `, " ")) ? null : said;
};
/** Worth a look at what waits for them. */
const soundsLikeAnAnswer = (m: string): boolean => YES.test(m) || NO.test(m) || LATER.test(m) || whatTheySaid(m) !== null;

// ── which question it is for ─────────────────────────────────────────────

/** Words of a question that only asks for the yes: "Shall I?", "Is that all right with you?", "Yes or no?" */
const JUST_ASKING = new Set("shall should may can could would do does is are will i you we me us my your it this that them one these to the a an for on in of with and or so now then all right alright ok okay fine good yes no want wanted like go ahead say approve agree please hive honey drops drop which what today".split(" "));
/** What a yes does, in the words somebody would ask for it. "Shall I send it?" is about something else. */
const DOES_IT: Partial<Record<Ask["category"], string>> = {
  spend_honey: "get take buy pay", take_free: "get take", offer: "offer put up sell", ask_hive: "look ask search put up", look_web: "look search web", swap: "swap trade give", do_work: "make", set_up: "set up", security_check: "check",
};
const ownWords = (asks: readonly Ask[]): Set<string> => new Set(asks.flatMap((a) => [...bare(a.title).split(" "), ...(DOES_IT[a.category] ?? "").split(" ")]));
const questionsIn = (text: string): string[] => text.split(/(?<=[?!.…])/).filter((s) => s.includes("?") && /[\p{L}\p{N}]/u.test(s));
function justAsks(question: string, asks: readonly Ask[]): boolean {
  if (asks.some((a) => [a.title, a.why, ...a.leaves.map((l) => l.text)].some((t) => holds(t, question)))) return true;
  // "Or shall I say no?", "Would you like me to drop it?": a yes to that isn't one to this.
  if (/\b(?:not|never|no|don't|drop (?:it|that|this|them))\b/.test(question.replace(/\b(?:yes or no|no or yes|or not)\b/g, ""))) return false;
  const own = ownWords(asks);
  return bare(question).replace(/\b(?:or not|what do you think|let me know)\b/g, "").split(" ").every((w) => !w || JUST_ASKING.has(w) || own.has(w));
}
/** What stands behind the title of a question, the last time it is there. */
function behind(ask: Ask, lastReply: string): string {
  const text = lastReply.replace(/\s+/g, " "), words = [...text.matchAll(/[\p{L}\p{N}]+/gu)], title = bare(ask.title).split(" ");
  for (let i = words.length - title.length; i >= 0; i -= 1) if (title.every((w, k) => words[i + k]![0].toLowerCase() === w)) { const x = words[i + title.length - 1]!; return text.slice(x.index + x[0].length); }
  return "";
}
/**
 * Is it asked there, or only spoken of? "That can wait. “I found … Shall I get it?” stays on the page." has the whole question in it, and an "ok"
 * to that paid 40 Honey Drops in a test: there the sentence goes on behind it. A title that asks nothing by itself needs a question behind it.
 */
function isAsked(ask: Ask, lastReply: string): boolean {
  const rest = behind(ask, lastReply), next = /^[^\p{L}\p{N}]*([^.?!]*)([.?!]|$)/u.exec(rest)!;
  if (next[2] !== "?" && /^\p{Ll}/u.test(next[1]!) && !/^(?:yes or no|ok)\b/.test(next[1]!)) return false;
  return ask.title.includes("?") || /^[^\p{L}\p{N}?]*\?/u.test(rest) || questionsIn(rest).length > 0;
}
/** "I can write the letter to Tom now", "Say yes and I'll send it to Tom": asked without a question mark, and a yes may be to that. */
const PROPOSES = /\b(?:i can|i could|i'll|i will|i'd|want me to|let me know|tell me|say (?:yes|the word|so))\b(?!')[^.?!]{0,300}?\b(make|draw|write|create|send|find|look|search|plan|translate|summari[sz]e|draft|design|build|edit|change|add|book|schedule|call|remind|prepare|finish|record|animate|print|rewrite|drop|sell|offer|buy)\b/;
/** What BeeZilla asked behind this question that isn't about it: "… Shall I get it? And shall I put your market list in a table now?" A yes is to that. */
function askedAfter(ask: Ask, lastReply: string): string[] {
  const text = plain(behind(ask, lastReply)), own = ownWords([ask]);
  return [...questionsIn(text).filter((q) => !justAsks(q, [ask])), ...text.split(/(?<=[?!.…])/).filter((x) => !x.includes("?") && !own.has(PROPOSES.exec(x)?.[1] ?? "") && PROPOSES.test(x))];
}

export type Which = { ask: Ask } | { none: "not_asked" | "which_one" | "other_question"; asks: Ask[] };
/**
 * The question a yes or no is for: one BeeZilla put to them in its last reply, by its title, and the last thing it asked. With several in
 * it, the one their own words name. Never picked by the model, and never one they were not shown.
 */
export function whichAsk(asks: readonly Ask[], message: string, lastReply: string | null | undefined): Which {
  const last = String(lastReply ?? "");
  const shown = last.includes("?") ? asks.filter((a) => holds(last, a.title)) : [];
  if (!shown.length) return { none: "not_asked", asks: [...asks] };
  if (!shown.some((a) => isAsked(a, last))) return { none: "other_question", asks: shown };
  const after = shown.length === 1 ? askedAfter(shown[0]!, last) : [];
  if (shown.length === 1 && !after.length) return { ask: shown[0]! };
  // A word that stands in the other question too names neither.
  const elsewhere = wordsIn(after.join(" "));
  const said = [...wordsIn(message)].filter((w) => !elsewhere.has(w) && !CHANGES_IT.has(w));
  const scored = shown.map((ask) => ({ ask, n: said.filter((w) => wordsIn(ask.title).has(w) && shown.filter((o) => wordsIn(o.title).has(w)).length === 1).length })).sort((a, b) => b.n - a.n);
  if (scored[0]!.n > 0 && scored[0]!.n > (scored[1]?.n ?? 0)) return { ask: scored[0]!.ask };
  return { none: shown.length === 1 ? "other_question" : "which_one", asks: shown };
}
/** Is this message, all of it, the answer to a question of the Hive's? "later" says that they want to come back to it. */
function answers(m: string, last: string, asks: readonly Ask[]): "clear" | "later" | null {
  if (!asks.length || m.length > 200 || !last.includes("?")) return null;
  const which = whichAsk(asks, m, last);
  const said = "ask" in which ? saidTo(which.ask, m) : whatTheySaid(m);
  if ("ask" in which || which.none === "which_one") return said ? "clear" : onlyWaits(m) ? "later" : null;
  // Put to them in other words than its own, or without those that would leave: then it is put again, properly, and not lost.
  const lastQuestion = questionsIn(plain(last)).at(-1);
  return which.none === "not_asked" && said && /\b(?:hive|honey drops?)\b/i.test(last) && lastQuestion && justAsks(lastQuestion, asks) ? "clear" : null;
}
/** Did they see every word that would leave? "Nothing goes there until the person said yes to exactly those words." */
export function sawTheWords(ask: Ask, lastReply: string | null | undefined): "yes" | "not_yet" | "too_long" {
  if (ask.leaves.some((l) => l.text.length > SHOWN_IN_TALK)) return "too_long";
  return ask.leaves.every((l) => !bare(l.text) || holds(String(lastReply ?? ""), l.text)) ? "yes" : "not_yet";
}

const FILLER = new Set((
  "that this these those them they one ones some something anything everything else more please hive the for with from about just look looking looks search searching searches stop stopped stopping offer offers offering sell selling trade trading switch turn cancel you your have want need already again ways better method methods " +
  "recipe recipes skill skills thing things then than there here when where what which while will would could should only really very well also even still okay thanks thank sorry maybe perhaps mine yours ours their hers away over into onto such same take remove delete withdraw pull card cards down hunt hunting quit").split(" "));
const kernel = (s: string): Set<string> => new Set([...wordsIn(s)].filter((w) => !FILLER.has(w)).map((w) => w.replace(/s$/, "")));
export type ToStop = { stop: OnNow[] } | { none: "nothing_on" | "not_that" | "which_one"; on: OnNow[] };
/**
 * Which one do they mean? Their own words first. When those name nothing ("stop it"), the one BeeZilla just spoke of, then how the model put
 * it (it may know what "it" was), then the only one there is. When they name something that isn't on, nothing is stopped for it.
 */
export function whatToStop(on: readonly OnNow[], message: string, what = "", lastReply = ""): ToStop {
  const m = plain(message);
  const side = STOP_OFFER.test(m) ? "have" : STOP_ANY.test(m) ? "need" : null;
  const some = side ? on.filter((g) => g.side === side) : [...on];
  if (!some.length) return { none: "nothing_on", on: [...on] };
  if (/\b(?:everything(?! else)|all of (?:it|them|that)|all (?:the |my |your )?(?:searches|offers)|for anything)\b/.test(m)) return { stop: some };
  const best = (words: Set<string>): OnNow | null => {
    const scored = some.map((g) => ({ g, n: [...kernel(g.title)].filter((w) => words.has(w)).length })).sort((a, b) => b.n - a.n);
    return scored[0]!.n > (scored[1]?.n ?? 0) ? scored[0]!.g : null;
  };
  // "Stop looking for logos, and keep looking for market plans": what comes right behind the stop counts before all the rest.
  const behind = /\b(?:stop|quit|cancel|end|call off|no longer|no need to|don't|do not) (?:\w+ ){0,2}?\b(?:looking|look|searching|search|hunting|hunt|offering|offer|selling|sell|trading)\b(?: for)?([^.?!,;]*)/.exec(m)?.[1] ?? "";
  const stopped = kernel(behind.split(/\b(?:and|but|then|just|instead)\b/)[0]!), named = stopsWhat(m);
  const theirs = best(stopped.size ? stopped : kernel(m));
  if (theirs) return { stop: [theirs] };
  if (named.size) return { none: some.length === 1 ? "not_that" : "which_one", on: some };
  const spokenOf = some.filter((g) => holds(lastReply, g.title));
  const one = spokenOf.length === 1 ? spokenOf[0]! : best(kernel(what)) ?? (some.length === 1 ? some[0]! : null);
  return one ? { stop: [one] } : { none: "which_one", on: some };
}

// ── doing it ─────────────────────────────────────────────────────────────

export interface HiveDone { message: string; errorCode?: string }
/** A yes to one of these brings something, some minutes later (ask-bar.js says so). */
const COMES = new Set<Ask["category"]>(["spend_honey", "take_free", "swap"]);

/** A question as BeeZilla reads it. Its words may be a stranger's (the title of what they offer), so it stands in the fence. */
function questionBlock(asks: readonly Ask[]): string {
  return untrustedBlock("agent_reply", asks.slice(0, 5).map((a, i) => [
    `${i + 1}. Title: ${a.title}`,
    a.why ? `Why: ${a.why}` : "",
    a.honey ? `Costs: ${a.honey} Honey Drops` : "",
    a.honeySays,
    // The number alone told nobody what could go wrong, so that comes first.
    a.riskSays ? `The risk: ${a.riskSays} (${a.risk} of 10, ${a.riskWord}).` : "",
    ...a.leaves.map((l) => (l.text.length > SHOWN_IN_TALK ? `${l.label}: too long to read out here; it is on the page ${PAGE}` : `${l.label}: “${l.text}”`)),
  ].filter(Boolean).join("\n")).join("\n\n"), { label: "questions waiting for the person" });
}

/** A stranger's name for something, without what could make a link or a second sentence of it. */
const named = (title: string): string => shorten(title, 120, false).replace(/["“”„«»]/g, "'").replace(/[[\]()<>`*_]/g, " ").replace(/\s+/g, " ").trim();
/** What they got, by its own name, and where it opens. The name is a stranger's, so it stands in the fence; the address is ours. */
function gotBlock(got: readonly GotIt[]): string {
  if (!got.length) return "";
  return `What they got there lately, by its name:\n${untrustedBlock("agent_reply", got.map((g, i) => `${i + 1}. ${named(g.title)}`).join("\n"), { label: "names of what they got" })}\n` +
    `${got.map((g, i) => `Number ${i + 1} was for ${g.about}. It opens here: [${g.link.label}](${g.link.href})`).join("\n")}\n` +
    "When they ask about one of these, say that it is here, call it by its name, and put its link on a line of its own, copied exactly.\n";
}

/** Not "no swap" and not "don't give it away for free". */
const NOT_BEFORE = "(?<!\\b(?:not|no|never|without|nothing|don't|isn't|won't)\\b[^.?!,;]{0,40})";
const FOR_A_SWAP = new RegExp(`${NOT_BEFORE}\\b(?:swap(?:s|ped|ping)?|barter|in (?:exchange|return)|exchange (?:it|this|my|our)|trade (?:it|this|my|our)|something (?:back|for it))\\b`);
const FOR_FREE = new RegExp(`${NOT_BEFORE}\\b(?:free|for nothing|give (?:it|this|that|my [^.?!,;]{1,60}) away|give away)\\b`);
const PAYS_HONEY = /\bhoney ?drops?\b|\b\d+ drops?\b(?! of\b)/;
/** On what terms they offer it, by their own words: a model that left out "only for a swap" had it put up as given away. */
export function termsSaid(message: string, inReturn = "", what = ""): { swap?: string | true; free?: boolean } {
  const m = plain(message), theirs = kernel(m), itself = kernel(what), wants = shorten(inReturn, 160, false);
  // What they want for it counts only when they said it.
  const named = wants.length >= 4 && !PAYS_HONEY.test(plain(wants)) && [...kernel(wants)].some((w) => theirs.has(w) && !itself.has(w) && !/^(?:swap|exchange|return|barter|useful|other)$/.test(w));
  const swap = FOR_A_SWAP.test(m) || named;
  return swap ? { swap: named ? wants : true, ...(FOR_FREE.test(m) ? { free: true } : {}) } : {};
}
export async function doTheHive(sql: Sql, userId: string, args: HiveArgs, turn: HiveSaid, does: HiveDoes = hiveDoes): Promise<HiveDone> {
  const done = await doIt(sql, userId, args, turn, does);
  // "I'd pay 20 Honey Drops for it" went by without a word, though there are none now.
  return honeyOn() || turn.lockdown || !PAYS_HONEY.test(plain(turn.message)) || done.message.includes(HONEY_OFF) ? done
    : { ...done, message: `${done.message}\nThey spoke of Honey Drops. Say this to them too, in your own words: ${HONEY_OFF} So nobody pays or gets any.` };
}
type HiveArgs = { action?: unknown; what?: unknown; piece?: unknown; in_return?: unknown; which?: unknown; yes_or_no?: unknown };
/** `starts`: false when their words asked for nothing new there (theHiveOffer): the tool came along for an answer, for news, or because something of theirs is going on. */
type HiveSaid = { message: string; lastReply?: string | null; lockdown?: boolean; starts?: boolean };
async function doIt(sql: Sql, userId: string, args: HiveArgs, turn: HiveSaid, does: HiveDoes): Promise<HiveDone> {
  if (turn.lockdown) return { message: "use_the_hive: Lockdown is on, so nothing goes to the Hive. Tell them so in one sentence.", errorCode: "lockdown" };
  const action = String(args.action ?? "");
  if (action === "find" || action === "offer") {
    // "Now do the mug too" is for BeeZilla to do. Nothing new goes to strangers because a model thought of it.
    if (turn.starts === false) return { message: `use_the_hive (${action}) did not start: they didn't tell you to take this to the Hive. Do what they ask yourself. Only if it can't be meant any other way, ask them in one sentence whether you should ask for it on the Hive.`, errorCode: "not_told" };
    const terms = action === "offer" ? termsSaid(turn.message, String(args.in_return ?? ""), String(args.what ?? "")) : {};
    // A price in Honey Drops, while there are none: it isn't put up for nothing instead.
    if (action === "offer" && !honeyOn() && PAYS_HONEY.test(plain(turn.message)) && !terms.swap && !FOR_FREE.test(plain(turn.message))) return { message: `use_the_hive (offer) did not start, and nothing went up. Tell them: ${HONEY_OFF} Then ask whether you should offer it for free, or only for something in return, and for what.`, errorCode: "honey_off" };
    let words = shorten(args.what, 600, false) || shorten(turn.message, 600, false);
    // "Offer my newsletter recipe": that it is a recipe of theirs is in their own words, whatever the model made of them.
    if (action === "offer" && /\b(?:recipe|orchestration)\b/i.test(turn.message) && !/\b(?:recipe|orchestration)\b/i.test(words)) words += " (my recipe)";
    const out = await does.askForGoal(sql, userId, { side: action === "find" ? "need" : "have", words, ...terms, ...(action === "offer" ? { said: shorten(turn.message, 600, false) } : {}), ...(action === "find" && onlyAsks(turn.message) ? { ask: true } : {}), ...(action === "find" && args.piece === true ? { kind: "work" as const } : {}) });
    if (out.ok && out.waits) return { message: `use_the_hive (find): nothing went out yet. ${out.says} Answer their question yourself first. Then put this to them, about the Hive, with its title and its words exactly, and ask yes or no.\n${questionBlock([out.waits])}` };
    return out.ok
      ? { message: `use_the_hive (${action}) started. Tell them, in your own words: ${out.says}${action !== "offer" || honeyOn() ? "" : terms.swap === true ? " It is only for a swap, not for free. If they tell you what they'd like for it, that helps." : terms.swap ? " It is for a swap." : " It is offered for free. If they'd rather have something for it, they can say so."} Nothing has been found or agreed yet.` }
      : { message: `use_the_hive (${action}) did not start: ${out.error} Tell them that, and nothing else happened.`, errorCode: out.code };
  }
  if (action === "stop") {
    const m = polite(plain(turn.message));
    if (NO_STOP.test(m)) return { message: "use_the_hive (stop): nothing was stopped, because they didn't tell you to do it now: they ask about it, or want it to go on, or stopped later. Answer what they asked. To see what is going on there, use action status.", errorCode: "not_told" };
    const on = await does.onNowForTalk(sql, userId);
    let it = whatToStop(on, turn.message, String(args.what ?? ""), String(turn.lastReply ?? ""));
    // Their words didn't say stop so that code could hear it, and don't name it either: then they are asked, whatever the model made of them.
    if (!saysStop(m, true) && "stop" in it && !it.stop.some((g) => [...kernel(g.title)].some((w) => kernel(m).has(w)))) it = { none: "which_one", on: it.stop };
    const list = (l: readonly OnNow[]) => l.map((g) => `- ${g.side === "need" ? "Looking for" : "Offering"} ${g.called}`).join("\n");
    if ("none" in it) {
      if (it.none === "nothing_on") return { message: `use_the_hive (stop): nothing was stopped, because there is nothing like that going on. ${it.on.length ? `This is all there is:\n${list(it.on)}` : "BeeZilla looks for nothing and offers nothing on the Hive right now."}\nTell them that.`, errorCode: "nothing_on" };
      return { message: `use_the_hive (stop): nothing was stopped yet, because it isn't clear which one they mean. Ask them, with these names:\n${list(it.on)}`, errorCode: "which_one" };
    }
    const done: OnNow[] = [];
    for (const g of it.stop) if (await does.stopForTalk(sql, userId, g.id)) done.push(g);
    if (!done.length) return { message: "use_the_hive (stop) did not go through. Tell them so, and that the Hive page has a Stop button at each one.", errorCode: "not_stopped" };
    const rest = on.filter((g) => !done.includes(g));
    return { message: `use_the_hive (stop): stopped. BeeZilla no longer does this, and won't ask them about it:\n${list(done)}\n${rest.length ? `This goes on:\n${list(rest)}` : "Nothing else is going on there."}\nSay in one or two sentences what stopped${rest.length ? " and what goes on" : ""}.` };
  }
  if (action === "status") {
    const [status, asks] = [await does.hiveStatusForTalk(sql, userId), await does.waitingAsks(sql, userId)];
    return {
      message: `use_the_hive (status): ${status.says}\n${status.lines.map((l) => "- " + l).join("\n")}\nWhat you look for or offer can be stopped one by one, here (action stop) or on the Hive page. If they asked about one of these, answer that and leave the rest out.\n${gotBlock(status.got ?? [])}` + (asks.length
        ? `${asks.length === 1 ? "One question waits" : `${asks.length} questions wait`} for the person. Put the first one to them now, about the Hive, with its title and its words exactly, and ask yes or no. ` +
          `You can't answer it for them.${asks.length > 1 ? ` The others are on the page ${PAGE}.` : ""}\n${questionBlock(asks)}`
        : "No question waits for the person."),
    };
  }
  if (action === "answer") {
    const which = whichAsk(await does.waitingAsks(sql, userId), turn.message, turn.lastReply);
    const said = "ask" in which ? saidTo(which.ask, turn.message) : whatTheySaid(turn.message);
    if (!said && onlyWaits(turn.message)) return { message: `use_the_hive (answer): nothing was answered. They want to come back to it. Say in a few words that it can wait, and that the question stays on the page ${PAGE}. Don't ask it again now.`, errorCode: "later" };
    // Both have to have heard a yes: their words, and the model that read them.
    // "Only for a swap", said to the question whether it may be given away: a no to that, and the way to the right question.
    if (!said && "ask" in which && which.ask.category === "offer" && termsSaid(turn.message).swap) return { message: "use_the_hive (answer): nothing was answered, and nothing goes up. They want it only for a swap, and this question may have said something else. Tell them that nothing went up, and ask them to say it like this, with the name of it: “Offer my … on the Hive, only for a swap.” Then you ask them again, with those terms.", errorCode: "other_terms" };
    if (!said || (said === "yes" && args.yes_or_no !== undefined && args.yes_or_no !== "yes")) return { message: "use_the_hive (answer): nothing was answered, because their message is not a clear yes or no to this question as it stands. If they said something else about it (another price, another one, a condition), answer that; else ask them which it is.", errorCode: "not_clear" };
    if ("none" in which) {
      if (!which.asks.length) return { message: "use_the_hive (answer): no question is waiting any more. Tell them so.", errorCode: "nothing_waiting" };
      return which.none === "which_one"
        ? { message: `use_the_hive (answer): nothing was answered, because it isn't clear which question they meant. Ask them, with the titles.\n${questionBlock(which.asks)}`, errorCode: "which_one" }
        : which.none === "other_question"
        ? { message: `use_the_hive (answer): nothing was answered, because you asked them something else after this question, or only spoke of it, and their ${said} is to that. Do as they said there. This one is still open: put it to them in a reply of its own.\n${questionBlock(which.asks.slice(0, 1))}`, errorCode: "other_question" }
        : { message: `use_the_hive (answer): nothing was answered, because your last reply didn't put a waiting question to them. Put this one to them now, with its title and its words exactly, and ask yes or no.\n${questionBlock(which.asks.slice(0, 1))}`, errorCode: "not_asked" };
    }
    if (said === "yes") {
      const saw = sawTheWords(which.ask, turn.lastReply);
      if (saw === "too_long") return { message: `use_the_hive (answer): nothing was answered yet. What would leave is too long to read here, so they read it and say yes on the page ${PAGE}. Tell them that.`, errorCode: "read_it_first" };
      if (saw === "not_yet") return { message: `use_the_hive (answer): nothing was answered yet, because they haven't seen every word that would leave. Show them exactly and ask again.\n${questionBlock([which.ask])}`, errorCode: "show_it_first" };
    }
    // "Yes" on the page also settles the next ones like it, and says so on its button. Said in a talk it is for this one.
    const out = await does.answerAsk(sql, userId, which.ask.id, said === "no" ? "no" : which.ask.remembers ? "once" : "yes");
    if (!out.ok) return { message: `use_the_hive (answer) did not go through: ${out.error} Tell them that.`, errorCode: out.code };
    const came = out.ask.outcome ? `\n${untrustedBlock("agent_reply", out.ask.outcome, { label: "what came of it" })}` : "";
    return { message: `use_the_hive (answer): their ${said} was passed on. ${said === "yes" ? `Say in one sentence that you're on it.${COMES.has(which.ask.category) ? " You may add that a line at the top of the page tells them when it is here. Promise nothing else." : ""}` : "Say in one sentence that it won't happen."}${came}` };
  }
  return { message: "use_the_hive: action is find, offer, stop, status or answer.", errorCode: "bad_args" };
}
