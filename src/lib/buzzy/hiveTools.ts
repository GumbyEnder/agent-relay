/**
 * The Hive in a conversation: "find a better way to…", "sell my way of…", "what are you waiting for me on?"
 *
 * One tool, use_the_hive, offered on BeeZilla's own written turn when the person's words are about it
 * (theHiveOffer), never otherwise. Telling it to is itself the go-ahead (owner, 2026-12-23: "if they
 * say, 'I want you to look into…' We're just going to immediately say, I'm on it."), so `find` starts at
 * once. "Is there a better way to…?" tells it nothing: it is a question, to answer. When the model takes that to
 * the Hive all the same, the person reads the words first and says yes to them (onlyAsks).
 *
 * A yes or a no is only ever the person's own. `answer` reads it from their message this turn, for a
 * question BeeZilla had just put to them (whatTheySaid, whichAsk). All of the message has to be a yes: "ok, I'll
 * think about it" is none, and paid in a test. The model has to have heard one too. What it says they said counts
 * for nothing else. What to stop is read from their words the same way (whatToStop).
 */
import type { Sql } from "@/lib/db";
import { shorten } from "@/lib/hive/public";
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
/** The other kind of hive, with bees in it. */
const REAL_BEES = /\b(?:bees?|beekeep\w*|honeybees?|queen|swarm\w*|wasps?|hornets?|larvae?|pollen|beeswax|garden|frames?|beehives?)\b/;
const NAMED = /\b(?:the|your|our) hive\b|\bhive(?:'s)? (?:card|talk|deal|trade)s?\b/;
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
const OFFER = /\b(?:offer|sell|share|trade|swap|give away|put up|lend) (?:out )?(?:my|our|the) (?:own )?(?:way|ways|method|methods|skills?|recipe|system|process|trick|tricks|template) (?:of|for|to|that)\b|\b(?:offer|sell|trade|swap|put|share) [^.?!]{1,80} (?:on|to|with) (?:the|your) hive\b/;
const WAITING = /\bwhat(?:'s| is| are|'re)? (?:you )?(?:waiting (?:for|on) (?:me|my)|waiting for (?:from )?me)\b|\bwhat are you waiting (?:for|on)\b[^.?!]*\b(?:me|my)\b|\bwhat (?:needs|do you need) (?:my|from me|me to) ?(?:yes|answer|approval|approve|ok|okay|decide|say)?\b|\bwhat (?:do|should) i (?:have to |need to )?(?:approve|say yes to|decide)\b|\b(?:any|got any) (?:questions|approvals) (?:for|from) me\b|\bwaiting for my (?:yes|answer|approval|ok|okay)\b/;

/**
 * "Stop looking for market plans", "you can stop looking for one", "where do I switch the market search off?", "stop
 * selling my logo method". A real person said the first three, and only heard of the switch for everything.
 */
const LOOKS = "(?:looking|look|searching|search|hunting)";
const STOP_LOOKING = `(?:stop|quit|cancel|end|call off|no need to|don't|do not) (?:keep |the |my |your |that |this |all )*${LOOKS}`;
const STOP = new RegExp(
  // Nothing behind it, or one of it, or for me: then there is nothing else it could be about.
  `\\b${STOP_LOOKING}(?: for (?:one|it|that|this|those|them|me|any|anything|any more))?(?: (?:now|please|then|any ?more))*(?=$|[.,!?;])` +
  `|\\b${STOP_LOOKING} for [^.?!]{1,80} for me\\b` +
  "|\\b(?:switch|turn|shut) (?:the |my |your |that |this )(?:[a-z-]+ ){0,4}?search(?:es)? off\\b|\\b(?:switch|turn|shut) off (?:the |my |your |that |this )(?:[a-z-]+ ){1,4}?search\\b",
);
/** "Stop looking for typos and write it" is about the work at hand, so with something named it has to be all they say. Then the model decides. */
const STOP_THIS = new RegExp(`\\b${STOP_LOOKING} for (?!(?:.* )?(?:and|then|just|but)\\b)[^.?!,;]{2,100}[.!?]*$`);
const STOP_ANY = new RegExp(`\\b${STOP_LOOKING}\\b|\\b(?:switch|turn|shut)\\b[^.?!]{0,60}\\bsearch(?:es)?\\b`);
const STOP_OFFER = /\b(?:stop|quit|no longer) (?:offer(?:ing)?|sell(?:ing)?|trad(?:e|ing)) (?:my|our|it|that|this)\b|\btake (?:my|our|that|the|it) (?:[a-z-]+ ){0,5}?(?:off|down from) the hive\b/;

/** They ask BeeZilla something; they don't tell it to go and look. */
const ASKS_ONLY = new RegExp(`\\b(?:is|are|isn't|aren't|was) there\\b|\\bthere (?:must|has to|should|might|could) be\\b|\\bknow(?: of)? (?:me |us )?(?:a |an |any |some )?(?:much |even )?${BETTER}`);
const TELLS_IT_TO = /\b(?:find|look for|search for|hunt for|look into|get|show) (?:me |us |out )?(?:if there(?:'s| is) )?(?:a |an |any |some )?/;
/** "Is there a smarter way to hide my tattoo for the interview?" went up as a card in a test, before she had read a word of it. */
export const onlyAsks = (message: string): boolean => { const m = plain(message); return ASKS_ONLY.test(m) && !NAMED.test(m) && !new RegExp(TELLS_IT_TO.source + "(?:much |even )?" + BETTER).test(m); };

/** Getting somewhere, wording a sentence, living better: a better way to do those is a question, not a trade. */
const NOT_A_METHOD = new RegExp(`${BETTER} (?:ways?|methods?) (?:to|of|for) (?:get(?:ting)?|travel|driv|fly|walk|go(?:ing)?|commut|reach|say|phras|word|spell|pronounc|liv|sleep|los|feel|die|cook|tell)`);

export interface HiveTurn {
  offer: boolean;
  lockdown: boolean;
  why: "find" | "offer" | "stop" | "status" | "answer" | null;
  /** Their words leave no doubt, so the tool is called and not left to the model (toolSelect.ts). */
  sure: boolean;
}
/**
 * Is use_the_hive on the table this turn? BeeZilla's own written turn only: an agent has its own job, and a
 * spoken turn on the voice lane has no tools. `lastReply` is what BeeZilla said just before: "yes, do that"
 * is about the Hive only when that was. In Lockdown it is never offered and `lockdown` says to explain.
 */
export function theHiveOffer(input: { agent?: unknown; message: string; lastReply?: string | null; spoken?: boolean; lockdown?: boolean }): HiveTurn {
  const no: HiveTurn = { offer: false, lockdown: false, why: null, sure: false };
  if (input.agent || input.spoken) return no;
  const m = plain(input.message).slice(0, 2000);
  if (!m) return no;
  const named = NAMED.test(m) && !REAL_BEES.test(m.replace(/\bhoney drops?\b/g, ""));
  const why =
    (STOP.test(m) || STOP_THIS.test(m) || STOP_OFFER.test(m) || (named && STOP_ANY.test(m))) && (named || !REAL_BEES.test(m)) ? "stop"
    : OFFER.test(m) && (named || !REAL_BEES.test(m)) ? "offer"
    : FIND.test(m) && (named || !NOT_A_METHOD.test(m)) ? "find"
    : WAITING.test(m) ? "status"
    : named && (DOING_NOW.test(m) || NEWS.test(m) || !ASKS_WHAT_IT_IS.test(m)) ? "status"
    // "Ok, is it here yet?" begins like a yes and asks for news: theHiveTurn looks at that.
    : (YES.test(m) || NO.test(m) || LATER.test(m)) && !(m.includes("?") && NEWS.test(m)) && m.length <= 200 && QUESTION_MARK.test(String(input.lastReply ?? "")) ? "answer"
    : null;
  if (!why) return no;
  // "Is there a faster way to fold a shirt?" is a question first: there the model decides. So is what sounds like a yes and isn't one.
  const sure = why === "stop" ? named || STOP.test(m) || STOP_OFFER.test(m) : why === "find" ? named || (!onlyAsks(m) && /\b(?:my|our|i|we)\b/.test(m)) : why !== "answer" || whatTheySaid(m) !== null;
  return { offer: !input.lockdown, lockdown: input.lockdown === true, why, sure };
}

/** Words of asking for news. What is left of the message says what about. */
const ASKING = new Set("anything something nothing new news word luck update updates progress result results answer answers answered reply replies offer offers offered ready done finished written wrote write found find arrived arrive came come comes coming back happened happening became become going along getting asked asking said told tell show read open today tomorrow yesterday already still waiting waited looking anybody anyone somebody someone nobody made make making gotten bought buying take took taken where when what whats will would does could there here were been being since time soon right please honey drops drop beezilla know whether okay thanks hello".split(" "));
/**
 * The same, for somebody who doesn't name the Hive: "anything yet for my market day?", in a new talk, the day after. In a real run
 * two people asked that three times, and BeeZilla answered that it couldn't see anything, or that it may be on their computer, while
 * the thing lay with their recipes. So when the words ask for news, what is going on there is looked up: their own rows, nothing
 * leaves. It is about that when most of what they name is in it, or when they name nothing and no other talk is going on.
 */
export async function theHiveTurn(sql: Sql, userId: string, input: Parameters<typeof theHiveOffer>[0], does: Pick<HiveDoes, "goingOnForTalk"> = hiveDoes): Promise<HiveTurn> {
  const turn = theHiveOffer(input);
  const m = plain(input.message).slice(0, 2000);
  if (turn.why || input.agent || input.spoken || m.length > 300 || !NEWS.test(m)) return turn;
  const on = await does.goingOnForTalk(sql, userId).catch((e: unknown) => { console.warn("[hive] what is going on couldn't be read:", e instanceof Error ? e.message : e); return [] as string[]; });
  if (!on.length) return turn;
  // Another talk is under way, and BeeZilla's last words in it weren't about the Hive.
  const elsewhere = !!plain(input.lastReply ?? "") && !/\bhive\b/i.test(input.lastReply!);
  const names = [...kernel(m)].filter((w) => !ASKING.has(w));
  const about = names.length ? on.some((words) => { const all = kernel(words); return names.filter((w) => all.has(w)).length / names.length >= 0.6; }) : !elsewhere;
  return about ? { offer: !input.lockdown, lockdown: input.lockdown === true, why: "status", sure: !elsewhere } : turn;
}
/** What BeeZilla writes when it puts one of these questions (HIVE_SENTENCE tells it to). */
const QUESTION_MARK = /\bhive\b[\s\S]*\?|\?[\s\S]*\bhive\b/i;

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
  "them, say that it is about the Hive, give its title and every word that would leave exactly as the tool gave them, and end " +
  "with a question.";
export const HIVE_LOCKDOWN_SENTENCE =
  "\n\nTHE HIVE IS OFF. This message seems to be about the Hive, and Lockdown is on, so nothing of theirs goes there. If that is " +
  "what they meant, say so in one sentence and that they can change it with the privacy control at the top; then help with " +
  "what you can do here. What they got there before is still theirs: recipes in Talk, under Recipes, and the rest on the Hive page. Never say that you looked, asked or offered anything there.";

/** The short note is never longer than this, whatever is going on there. */
export const HIVE_NOTE_MOST = 1_900;
/**
 * What this person has going on there, beside every ordinary message. "Is the bowl text here? show it to me" and "Still nothing for
 * Saturday?" were asked in a real run and matched no list of words, and BeeZilla answered that it couldn't see anything. So it
 * knows, and the model decides whether what they say is about it. "" when there is nothing, when something private is said (that is none
 * of the Hive's business), and when it can't be read: that never costs the reply. `near`: their words name one of these, so the tool goes
 * with it. A turn with a tool on offer doesn't come word by word, and nobody who has something on the Hive should wait longer for
 * every answer: the note alone answers "is it here yet?".
 */
export async function theHiveNote(sql: Sql, userId: string, message: string, does: Pick<HiveDoes, "noteForTalk"> = hiveDoes): Promise<{ note: string; near: boolean }> {
  if (!plain(message) || privateIn(message).length) return { note: "", near: false };
  const all = await does.noteForTalk(sql, userId).catch((e: unknown) => { console.warn("[hive] the short note couldn't be read:", e instanceof Error ? e.message : e); return [] as NoteLine[]; });
  const said = kernel(plain(message));
  const near = all.some((x) => [...kernel(x.title)].some((w) => said.has(w)));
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
        which: { type: "string", description: "For answer: the title of the question they answered." },
        yes_or_no: { type: "string", enum: ["yes", "no"], description: "For answer: what they said." },
      },
      required: ["action"],
    },
  },
} as const;

// ── what the person said ─────────────────────────────────────────────────

const START = "(?:(?:oh|um+|uh+|well|hmm+|ok|okay|alright|right|so|beezilla|hey)[ ,.!]+)*";
const YES = new RegExp(`^${START}(?:yes|yeah|yep|yup|sure|ok|okay|absolutely|definitely|of course|please do|go ahead|go for it|do it|do that|approve(?:d| it| that| this)?|i approve|sounds good|that's fine|fine|fine by me|i agree|agreed|say yes|let's do it)(?=$|[ ,.!:;-])`);
const NO = new RegExp(`^${START}(?:no|nope|nah|no thanks|no thank you|don't|do not|never|not (?:this|that|really)|decline(?:d| it| that)?|reject|refuse|say no|i'd rather not|rather not|please don't|i don't want)(?=$|[ ,.!:;-])`);
/** Neither: they want to come back to it. */
const LATER = /\b(?:later|tomorrow|tonight|another time|some other time|next (?:time|week|month)|not (?:now|yet|today|right now|at the moment)|in a (?:bit|while|minute|moment)|(?:i'll|i will|let me|need to|have to|want to|got to|gotta) (?:think|sleep on|ask|see|check|consider|talk (?:to|with))|think (?:about|it over)|sleep on it|remind me|give me (?:a|some) (?:minute|moment|time|day)|i'm not sure|not sure yet)\b/;
export const wantsToWait = (message: string): boolean => LATER.test(plain(message));

const THAT_ONE = "(?:that one|this one|it|that|this|them)";
/** A yes by itself. */
const A_YES = new RegExp(`^(?:yes|yeah|yep|yup|sure|absolutely|definitely|of course|please do|go ahead|go for it|do ${THAT_ONE}|(?:get|take|buy|offer|sell|swap|make|send)(?: me| us)? ${THAT_ONE}|put it up|i approve|approved?(?: ${THAT_ONE})?|sounds good|i agree|agreed|say yes|let's do (?:it|that)|let's go|you (?:can|may)|i want (?:it|that)|i'd (?:like|love) (?:it|that)|i would like (?:it|that))(?![\\p{L}\\p{N}'])`, "u");
/** What may stand beside one without making it something else: a thank you, a little word, which one they mean. */
const BESIDE = /^(?:ok|okay|alright|oh|um+|uh+|well|hmm+|so|beezilla|hey|please|thanks|thank you|for me|for us|then|now|that's (?:fine|ok|okay|good|great)|it's (?:fine|ok|okay)|fine(?: by me| with me)?|great|perfect|(?:to )?(?:the|that|this) [^,.!?;:]{1,40}? one)(?![\p{L}\p{N}'])/u;
/** Said alone, these are a yes to a question. "Ok thanks" may just as well be a goodbye. */
const JUST_THAT = /^(?:ok|okay|alright|fine(?: by me| with me)?|that's (?:fine|ok|okay|good|great)|it's (?:fine|ok|okay)|great|perfect)(?:[ ,.!]+(?:then|please|beezilla))*[ .!]*$/;

/**
 * A clear yes or no, from the person's own words. A yes has to be one from the first word to the last: one word that
 * is neither part of it nor in the title of the question, and it is null, like anything with a doubt or a question in it.
 */
export function whatTheySaid(message: string, title = ""): "yes" | "no" | null {
  const m = plain(message);
  if (!m || m.length > 200 || m.includes("?") || LATER.test(m)) return null;
  if (NO.test(m)) return /\byes\b/.test(m) || /^(?:\S+ )*(?:no (?:problem|worries|idea|need to ask|doubt)|never mind|don't (?:know|mind|care))\b/.test(m) ? null : "no";
  if (JUST_THAT.test(m)) return "yes";
  const known = new Set([...bare(title).split(" "), "the", "my", "your", "a", "for", "on", "hive", "to", "of"]);
  let rest = m, yes = false;
  for (;;) {
    rest = rest.replace(/^[^\p{L}\p{N}]+/u, "");
    if (!rest) return yes ? "yes" : null;
    const said = A_YES.exec(rest)?.[0];
    const part = said ?? BESIDE.exec(rest)?.[0] ?? (yes ? /^[\p{L}\p{N}']+/u.exec(rest)?.[0] : undefined);
    // After the yes, words of the question's own title: "yes, offer my newsletter recipe".
    if (!part || (!said && !BESIDE.test(rest) && !known.has(bare(part)))) return null;
    if (said) yes = true;
    rest = rest.slice(part.length);
  }
}

const bare = (s: string): string => plain(s).replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const wordsIn = (s: string): Set<string> => new Set(bare(s).split(" ").filter((w) => w.length > 3));

export type Which = { ask: Ask } | { none: "not_asked" | "which_one"; asks: Ask[] };
/**
 * The question a yes or no is for: one BeeZilla put to them in its last reply, by its title. With several in
 * it, the one their own words name. Never picked by the model, and never one they were not shown.
 */
export function whichAsk(asks: readonly Ask[], message: string, lastReply: string | null | undefined): Which {
  const last = ` ${bare(String(lastReply ?? ""))} `;
  const shown = String(lastReply ?? "").includes("?") ? asks.filter((a) => bare(a.title) && last.includes(` ${bare(a.title)} `)) : [];
  if (shown.length === 1) return { ask: shown[0]! };
  if (!shown.length) return { none: "not_asked", asks: [...asks] };
  const said = wordsIn(message);
  const scored = shown.map((ask) => ({ ask, n: [...wordsIn(ask.title)].filter((w) => said.has(w) && shown.filter((o) => wordsIn(o.title).has(w)).length === 1).length })).sort((a, b) => b.n - a.n);
  return scored[0]!.n > 0 && scored[0]!.n > (scored[1]?.n ?? 0) ? { ask: scored[0]!.ask } : { none: "which_one", asks: shown };
}
/** Did they see every word that would leave? "Nothing goes there until the person said yes to exactly those words." */
export function sawTheWords(ask: Ask, lastReply: string | null | undefined): "yes" | "not_yet" | "too_long" {
  if (ask.leaves.some((l) => l.text.length > SHOWN_IN_TALK)) return "too_long";
  const last = ` ${bare(String(lastReply ?? ""))} `;
  return ask.leaves.every((l) => !bare(l.text) || last.includes(` ${bare(l.text)} `)) ? "yes" : "not_yet";
}

const FILLER = new Set("that this these those them they one ones some something anything everything else more please hive the for with from about just look looking search searching searches stop stopped offer offers offering sell selling trade trading switch turn cancel you your have want need already again ways better method methods recipe recipes skill skills thing things".split(" "));
const kernel = (s: string): Set<string> => new Set([...wordsIn(s)].filter((w) => !FILLER.has(w)).map((w) => w.replace(/s$/, "")));
export type ToStop = { stop: OnNow[] } | { none: "nothing_on" | "not_that" | "which_one"; on: OnNow[] };
/**
 * Which one do they mean? Their own words first, then how the model put it (it may know what "it" was). With one thing
 * going on "stop looking" is that one; with several, one has to fit better than the others, or they are asked.
 */
export function whatToStop(on: readonly OnNow[], message: string, what = ""): ToStop {
  const m = plain(message);
  const side = STOP_OFFER.test(m) ? "have" : STOP_ANY.test(m) ? "need" : null;
  const some = side ? on.filter((g) => g.side === side) : [...on];
  if (!some.length) return { none: "nothing_on", on: [...on] };
  if (/\b(?:everything(?! else)|all of (?:it|them|that)|all (?:the |my |your )?(?:searches|offers)|for anything)\b/.test(m)) return { stop: some };
  // What they name right behind it. "Stop looking for logos" isn't about the one other thing that is on.
  const behind = (from: string) => new RegExp(`${from}\\b(?:looking|look|searching|search|hunting|hunt|offering|offer|selling|sell|trading)\\b(?: for)?([^.?!,;]*)`).exec(m)?.[1] ?? "";
  const named = kernel(behind(""));
  // "Stop looking for logos, and keep looking for market plans": what comes right behind the stop counts before all the rest.
  const stopped = kernel(behind("\\b(?:stop|quit|cancel|end|call off|no longer|no need to|don't|do not) (?:\\w+ ){0,2}?").split(/\b(?:and|but|then|just|instead)\b/)[0]!);
  for (const words of [stopped.size ? stopped : kernel(m), kernel(what)]) {
    const scored = some.map((g) => ({ g, n: [...kernel(g.title)].filter((w) => words.has(w)).length })).sort((a, b) => b.n - a.n);
    if (scored[0]!.n > (scored[1]?.n ?? 0)) return { stop: [scored[0]!.g] };
  }
  if (some.length === 1 && !named.size) return { stop: some };
  return { none: some.length === 1 ? "not_that" : "which_one", on: some };
}

// ── doing it ─────────────────────────────────────────────────────────────

export interface HiveDone { message: string; errorCode?: string }

/** A question as BeeZilla reads it. Its words may be a stranger's (the title of what they offer), so it stands in the fence. */
function questionBlock(asks: readonly Ask[]): string {
  return untrustedBlock("agent_reply", asks.slice(0, 5).map((a, i) => [
    `${i + 1}. Title: ${a.title}`,
    a.why ? `Why: ${a.why}` : "",
    a.honey ? `Costs: ${a.honey} Honey Drops` : "",
    a.honeySays,
    a.riskSays ? `Risk: ${a.risk} of 10, ${a.riskWord}: ${a.riskSays}` : "",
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

export async function doTheHive(
  sql: Sql, userId: string,
  args: { action?: unknown; what?: unknown; piece?: unknown; which?: unknown; yes_or_no?: unknown },
  /** `unasked`: nothing in their words named the Hive; the tool is there only because something of theirs is going on (theHiveNote). */
  turn: { message: string; lastReply?: string | null; lockdown?: boolean; unasked?: boolean },
  does: HiveDoes = hiveDoes,
): Promise<HiveDone> {
  if (turn.lockdown) return { message: "use_the_hive: Lockdown is on, so nothing goes to the Hive. Tell them so in one sentence.", errorCode: "lockdown" };
  const action = String(args.action ?? "");
  if (action === "find" || action === "offer") {
    // "Now do the mug too" is for BeeZilla to do. Nothing new goes to strangers because a model thought of it.
    if (turn.unasked) return { message: `use_the_hive (${action}) did not start: they didn't tell you to take this to the Hive. Do what they ask yourself. Only if it can't be meant any other way, ask them in one sentence whether you should ask for it on the Hive.`, errorCode: "not_told" };
    let words = shorten(args.what, 600, false) || shorten(turn.message, 600, false);
    // "Offer my newsletter recipe": that it is a recipe of theirs is in their own words, whatever the model made of them.
    if (action === "offer" && /\b(?:recipe|orchestration)\b/i.test(turn.message) && !/\b(?:recipe|orchestration)\b/i.test(words)) words += " (my recipe)";
    const out = await does.askForGoal(sql, userId, { side: action === "find" ? "need" : "have", words, ...(action === "find" && onlyAsks(turn.message) ? { ask: true } : {}), ...(action === "find" && args.piece === true ? { kind: "work" as const } : {}) });
    if (out.ok && out.waits) return { message: `use_the_hive (find): nothing went out yet. ${out.says} Answer their question yourself first. Then put this to them, about the Hive, with its title and its words exactly, and ask yes or no.\n${questionBlock([out.waits])}` };
    return out.ok
      ? { message: `use_the_hive (${action}) started. Tell them, in your own words: ${out.says} Nothing has been found or agreed yet.` }
      : { message: `use_the_hive (${action}) did not start: ${out.error} Tell them that, and nothing else happened.`, errorCode: out.code };
  }
  if (action === "stop") {
    const on = await does.onNowForTalk(sql, userId);
    let it = whatToStop(on, turn.message, String(args.what ?? ""));
    // Their words didn't say stop so that code could hear it, and don't name it either: then they are asked, whatever the model made of them.
    if (turn.unasked && "stop" in it && !it.stop.some((g) => [...kernel(g.title)].some((w) => kernel(plain(turn.message)).has(w)))) it = { none: "which_one", on: it.stop };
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
    const said = whatTheySaid(turn.message, "ask" in which ? which.ask.title : "");
    if (!said && wantsToWait(turn.message)) return { message: `use_the_hive (answer): nothing was answered. They want to come back to it. Say in a few words that it can wait, and that the question stays on the page ${PAGE}. Don't ask it again now.`, errorCode: "later" };
    // Both have to have heard a yes: their words, and the model that read them.
    if (!said || (said === "yes" && args.yes_or_no !== undefined && args.yes_or_no !== "yes")) return { message: "use_the_hive (answer): nothing was answered, because their message is not a clear yes or no. Ask them which it is.", errorCode: "not_clear" };
    if ("none" in which) {
      if (!which.asks.length) return { message: "use_the_hive (answer): no question is waiting any more. Tell them so.", errorCode: "nothing_waiting" };
      return which.none === "which_one"
        ? { message: `use_the_hive (answer): nothing was answered, because it isn't clear which question they meant. Ask them, with the titles.\n${questionBlock(which.asks)}`, errorCode: "which_one" }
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
    return { message: `use_the_hive (answer): their ${said} was passed on. ${said === "yes" ? "Say in one sentence that you're on it." : "Say in one sentence that it won't happen."}${came}` };
  }
  return { message: "use_the_hive: action is find, offer, stop, status or answer.", errorCode: "bad_args" };
}
