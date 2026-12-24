/**
 * Getting started, step by step (issue #874; the page is public/buzzy/getting-started.html).
 *
 * Decided 2026-12-23: a road of steps, with arrows at the top. The buttons are there to press, and BeeZilla
 * can talk each choice over with the person, for instance how much privacy matters to them.
 *
 * What is here:
 *   - the steps, how far a person got (so it goes on there on another computer), and who is taken there
 *     by itself: nobody, unless this copy of BeeZilla sets BZ_SETUP_FIRST_VISIT=1. Then someone new, once,
 *     and never someone who already uses BeeZilla;
 *   - choiceIn(): what a person's own words choose. Clear words only ("put me on lockdown", "ten
 *     percent"), read by code and not by a model, and all it can answer is a button that is on the page:
 *     the page then presses that button. Open still asks its question there, whoever says it;
 *   - the ready answers of each step. Each names the code that makes it true, and
 *     scripts/test-sweep-getting-started.ts fails when that code is gone. They need no AI, so the page
 *     has something to say on a computer where none is connected yet;
 *   - startNote(): what BeeZilla is told when somebody asks something else on that page.
 *
 *   GET  /api/buzzy/getting-started        { step, done, first, steps: [{ id, name, asks: [{ q, a }] }], here, ai }
 *   PUT  /api/buzzy/getting-started        { step } or { done: true } → the same, and what finishing gave (honey)
 *   POST /api/buzzy/getting-started/say    { step, words } → { choice, says, answer, asks }
 *   POST /api/buzzy/getting-started/read   { step, words } → that same answer out loud, for somebody who spoke (gettingStarted.nitro.ts)
 */
import type { Sql } from "@/lib/db";
import { HONEY_OFF, firstHoney, honeyOn } from "@/lib/hive/public";
import { SHARES, type Share } from "./advocateShare";
import { appAi, type AppAi } from "./appMode";
import { isLocalRuntime } from "./cloudSync";
import { notFound, reply, said, wrongMethod, type PersonRoute } from "./door";
import { CATALOG_IS_LOCAL } from "./llm";
import { readMode, type PrivacyMode } from "./openBoards";
import { relevantAnswers } from "./self-knowledge";
import { keySummary } from "./userKeys";

export const STEPS = [
  { id: "welcome", name: "Welcome" },
  { id: "privacy", name: "Privacy" },
  { id: "control", name: "You decide" },
  { id: "ai", name: "Your AI" },
  { id: "mode", name: "Mode" },
  { id: "share", name: "AI use" },
  { id: "hive", name: "The Hive" },
] as const;
export type StepId = (typeof STEPS)[number]["id"];
const LAST: StepId = "hive";
export const stepOf = (v: unknown): StepId | null => STEPS.find((s) => s.id === v)?.id ?? null;

export type Here = "website" | "computer";
const hereNow = (env: Record<string, string | undefined> = process.env): Here => (isLocalRuntime(env) ? "computer" : "website");

// ── the ready answers ────────────────────────────────────────────────────

export interface Ready {
  q: string;
  a: string;
  /** Only true on one of the two. */
  here?: Here;
  /** The code that makes it true: a file and words in it (as in self-knowledge/answers.json). */
  sources: Array<{ file: string; symbol: string }>;
}

export const READY: Record<StepId, Ready[]> = {
  welcome: [
    {
      q: "What does it do in the background?",
      a: "Nothing, until you choose how much AI use it may spend. Then it looks for better ways to do what you do, and for people who can use what you're good at. It asks you before anything leaves, unless you told it that it may.",
      sources: [
        { file: "src/lib/buzzy/advocateShare.ts", symbol: "0 until the person chooses. At 0 nothing runs by itself" },
        { file: "src/lib/buzzy/approvals.ts", symbol: "export async function askFirst(" },
      ],
    },
    {
      q: "Do I have to do all of this now?",
      a: "No. Press “Skip for now” and start talking. You find this again in the settings, behind the gear, and it goes on where you stopped.",
      sources: [
        { file: "public/buzzy/getting-started.js", symbol: "Skip for now" },
        { file: "public/buzzy/nav.js", symbol: "/buzzy/getting-started" },
      ],
    },
  ],
  privacy: [
    {
      q: "What does it keep about me?",
      a: "Your conversations and what you make, in your account, so you can go back to them. What it remembers about your work is on the Memory page, and you can make it forget any of it.",
      sources: [
        { file: "src/lib/buzzy/server.ts", symbol: "INSERT INTO buzzy_chat_messages" },
        { file: "public/buzzy/brain.js", symbol: "Forget" },
      ],
    },
    {
      q: "What if I want help with my health?",
      a: "Just ask, and it gets to work on that. Privacy decides what BeeZilla does by itself, not what you may ask for.",
      sources: [{ file: "docs/beezilla/HIVE.md", symbol: "Privacy only decides what BeeZilla does *on" }],
    },
  ],
  control: [
    {
      q: "Does it ever act without asking me?",
      a: "What you ask for, it just does. When it thinks of something by itself, it asks first before anything leaves your account. For each kind of thing you can say: ask me, always yes, or never.",
      sources: [
        { file: "src/lib/buzzy/approvals.ts", symbol: "export async function askFirst(" },
        { file: "src/lib/buzzy/approvals.ts", symbol: "\"ask\" | \"auto\" | \"never\"" },
      ],
    },
    {
      q: "Is there anything it won't do?",
      a: "That is up to the AI that answers you. It has rules of its own, for example about harming somebody. They come from the company that made it, not from us, and we can't promise what it will refuse.",
      sources: [{ file: "docs/beezilla/HIVE.md", symbol: "What gets refused is up to the AI that answers" }],
    },
  ],
  ai: [
    {
      q: "Do I need my own AI?",
      a: "No. BeeZilla's own AI already answers you here.",
      here: "website",
      sources: [{ file: "public/buzzy/voice-stage.js", symbol: "Not set: BeeZilla's own AI answers you." }],
    },
    {
      q: "Do I need my own AI?",
      a: "On this computer, yes: a key of your own, or your BeeZilla account, connected in this app's menu. Until then BeeZilla can't answer you in its own words. The buttons on this page work without it.",
      here: "computer",
      sources: [{ file: "public/buzzy/download.html", symbol: "Connect BeeZilla account…" }],
    },
    {
      q: "How do I get a key?",
      a: "Make an account with a company like OpenRouter or OpenAI. On their site, look for “API keys”, make a new key and copy it. Then choose “My own AI account” here and paste it. That company charges you for what you use.",
      sources: [
        { file: "src/lib/buzzy/userKeys.ts", symbol: "label: \"OpenRouter\"" },
        { file: "public/buzzy/getting-started.js", symbol: "My own AI account" },
      ],
    },
    {
      q: "Who can read what I write?",
      a: "The AI company that answers you gets what you write; that is how it can answer. With a key of your own, that is the company you picked. The key itself is locked away and never shown again.",
      sources: [{ file: "src/lib/buzzy/userKeys.ts", symbol: "sealed with AES-256-GCM" }],
    },
  ],
  mode: [
    {
      q: "What's the difference?",
      a: "In Lockdown nothing of yours is shared and nothing is looked up. In Advocate your work stays yours, and BeeZilla looks for ways to help you, asking first. In Open your boards are shared with everyone on BeeZilla.",
      sources: [
        { file: "src/lib/buzzy/openBoards.ts", symbol: "export const MODE_WORDS" },
        { file: "docs/beezilla/HIVE.md", symbol: "Nothing goes there until the person said yes" },
      ],
    },
    {
      q: "Is Lockdown completely private?",
      a: "Not completely. What you write still goes to the AI company that answers you, and what you say out loud to an AI that writes it down. On the website, your work is still kept in your BeeZilla account. There are no web look-ups, no picture, music or 3D makers, and nothing goes to the Hive.",
      sources: [
        { file: "src/lib/buzzy/openBoards.ts", symbol: "But your messages still reach the AI provider that answers you" },
        { file: "src/lib/buzzy/openBoards.ts", symbol: "On the website, your work is already in your cloud account." },
        { file: "src/lib/buzzy/voiceAccount.ts", symbol: "export async function voiceInLockdown(" },
        { file: "src/lib/buzzy/advocateShare.ts", symbol: "Lockdown is on, so BeeZilla does nothing outside this account." },
      ],
    },
    {
      q: "Can I change it later?",
      a: "Yes, any time: press the privacy button in the Talk bar, or the settings gear and then Privacy and approvals. If you leave Open, the sharing stops at once.",
      sources: [
        { file: "public/buzzy/talk.html", symbol: "id=\"privacyBtn\"" },
        { file: "src/lib/buzzy/openBoards.ts", symbol: "Leave Open any time and sharing stops at once." },
      ],
    },
  ],
  share: [
    {
      q: "What does it read?",
      a: "Above 0, it reads what you asked for in your recent conversations and what kinds of things you made, with the AI that answers you. It leaves out what looks private, but it can miss some. At 0 and in Lockdown it reads none of it by itself.",
      sources: [
        { file: "src/lib/buzzy/advocate.ts", symbol: "export async function workOf(" },
        { file: "src/lib/buzzy/advocateShare.ts", symbol: "At 0 nothing runs by itself" },
        { file: "src/lib/buzzy/advocateShare.ts", symbol: "Lockdown is on, so BeeZilla does nothing outside this account." },
      ],
    },
    {
      q: "Could it use up my AI?",
      a: "No. What you choose is a ceiling: every call is counted before it is made. When you use most of your AI yourself, BeeZilla waits. Is your own AI plan a small one? Say so on Privacy and approvals, and BeeZilla leaves it alone.",
      sources: [
        { file: "src/lib/buzzy/advocateShare.ts", symbol: "the share is a ceiling, not a report" },
        { file: "src/lib/buzzy/advocateShare.ts", symbol: "It steps aside" },
        { file: "src/lib/buzzy/advocateShare.ts", symbol: "Your AI plan is a small one, so BeeZilla leaves all of it to you" },
        { file: "public/buzzy/privacy.html", symbol: "For my own AI I pay a month, about" },
      ],
    },
    {
      q: "What does Generous do?",
      a: "At 20, BeeZilla works for you as much as at 15. The other quarter is put aside for people in their first two weeks here, so they can go on when their own day is used up. Nobody learns who gave or who got it. That is only with BeeZilla's own AI: with a key of your own, all of it stays with you.",
      here: "website",
      sources: [
        { file: "src/lib/buzzy/advocateShare.ts", symbol: "export async function giveIfGenerous" },
        { file: "src/lib/buzzy/generousPool.ts", symbol: "export async function takeHeadStart" },
      ],
    },
    {
      q: "What if I choose 0?",
      a: "Then BeeZilla only answers you in the moment. It does nothing for you between conversations, and looks for nothing by itself. You can choose another number any time: the settings gear, then Privacy and approvals.",
      sources: [{ file: "src/lib/buzzy/advocateShare.ts", symbol: "You chose 0, so BeeZilla only does what you ask, when you ask." }],
    },
  ],
  hive: [
    {
      q: "Will people know it's me?",
      a: "No name and no account goes along. Your BeeZilla has a new number every time, so nobody there can follow you by it.",
      sources: [
        { file: "src/lib/hive/mask.ts", symbol: "export function newMask" },
        { file: "docs/beezilla/HIVE.md", symbol: "Every card and every talk has its own fresh key pair" },
      ],
    },
    {
      q: "What are Honey Drops?",
      a: "What BeeZillas pay each other with. Yours can pay for something that helps you, and earns them when somebody takes something of yours. They aren't real money.",
      sources: [
        { file: "src/lib/hive/counter.ts", symbol: "The first Honey Drops" },
        { file: "public/buzzy/wallet.html", symbol: "This is play money for now" },
      ],
    },
    {
      q: "What leaves my account?",
      a: "Only what you asked for or said yes to. When BeeZilla thinks of something by itself, it shows you the exact words first.",
      sources: [{ file: "src/lib/buzzy/approvals.ts", symbol: "Every word that would leave, exactly." }],
    },
  ],
};
/** In place of what Honey Drops are for there, while they are switched off. */
const ABOUT_HONEY = "What are Honey Drops?";
export const HONEY_IS_OFF: Ready = {
  q: ABOUT_HONEY,
  a: `BeeZilla's own credits, not real money. ${HONEY_OFF}`,
  sources: [{ file: "src/lib/hive/honeySwitch.ts", symbol: "Honey Drops are switched off on the Hive for now. Everything there is free or a swap." }],
};
const readyFor = (step: StepId, here: Here): Ready[] =>
  READY[step].filter((r) => !r.here || r.here === here).map((r) => (r.q === ABOUT_HONEY && !honeyOn() ? HONEY_IS_OFF : r));

const COMMON = new Set(("a an and are as at be by can could do does for from get has have how i if in into is it its me my of on or so that the " +
  "their there these they this to too up what when where which who why will with would you your beezilla about any not no don").split(" "));
const wordsOf = (t: string) => new Set(plain(t).replace(/[^a-z0-9 ]+/g, " ").split(" ").filter((w) => w.length > 1 && !COMMON.has(w)).map((w) => w.replace(/(?:ing|ed|s)$/, "")));
/** The ready answer to a question asked in other words, when it is plainly the same question. */
export function readyAnswer(step: StepId, words: string, here: Here = "website"): Ready | null {
  const asked = wordsOf(words);
  if (!asked.size) return null;
  let best: { r: Ready; score: number } | null = null;
  for (const r of readyFor(step, here)) {
    const q = wordsOf(r.q);
    const hit = [...asked].filter((w) => q.has(w)).length;
    const score = hit / Math.max(1, Math.min(asked.size, q.size));
    if (hit && score >= 0.6 && (!best || score > best.score)) best = { r, score };
  }
  return best?.r ?? null;
}

// ── what a person's own words choose ─────────────────────────────────────

export type Choice =
  | { do: "mode"; pick: PrivacyMode }
  | { do: "share"; pick: Share }
  | { do: "ai"; pick: "own" | "beezilla" }
  | { do: "go"; pick: "next" | "back" | "skip" | "leave"; /** "okay" and not "next": on a step with a choice still open, that is no choice. */ soft?: true };
export interface Heard { choice: Choice | null; /** What BeeZilla says once the button is pressed, or instead of pressing one. */ says: string; /** They said to go on too. */ then?: "next" }

function plain(words: unknown): string {
  return String(words ?? "").toLowerCase().replace(/[’‘`]/g, "'").replace(/[“”"()]/g, " ").replace(/\bper ?cents?\b/g, "%").replace(/\s*%/g, "%").replace(/\s+/g, " ").trim();
}
const LEAD = /^(?:(?:hey|hi|hello|ok|okay|yeah|yes|yep|um+|uh+|erm|so|well|alright|all right|right|now|please|and|oh|hmm+|sure|actually|just|then|i think|i guess|i'd say|bee ?zilla)[,.!:]*\s+)+/;
const POLITE = /^(?:(?:can|could|would|will) you (?:please |just )?|(?:i want|i'd like|i would like|i need) you to |please )/;
const TAIL = /(?:[,.!\s]+(?:please|thanks|thank you|for now|then|i guess|i think|i suppose|now|yes|yeah))*[.!\s]*$/;
const GO_ON = /[,.\s]*(?:\b(?:and then|and|then)\s+)?\b(?:next(?: step| one| page)?|go on|move on|continue|keep going|carry on|let's go on|go to the next(?: step| one| page)?)$/;
const QUESTION = /^(?:what|what's|whats|why|how|which|who|whose|when|where|is|are|am|was|does|did|should|would|could|can|may|might|must|tell me|explain|describe|remind me|if|do (?:i|you|we|they|it|people)|suppose|imagine)\b/;
const UNSURE = /\b(?:maybe|perhaps|might|not sure|unsure|don't know|do not know|no idea|wonder|wondering|thinking (?:about|of)|considering|either|or|versus|vs|compared?|difference|between|if|too (?:much|little|high|low|strict|open)|more than|less than|over|under)\b/;
const NOT = /\b(?:not|no|never|don't|dont|do not|doesn't|won't|wouldn't|can't|cannot|isn't|hate|avoid|without|except)\b/;

/** The ways people say "this one": "put me on …", "I'll take …", "let's go with …", "… is fine". */
const VERB = "(?:(?:put|set|switch|change|turn|move|get|make|keep|leave|have|start)(?: (?:me|it|that|this|us|mine|my account|my mode|the mode|everything|things))?(?: (?:on|to|in|into|onto|at|with|over to|be))?" +
  "|(?:choose|pick|select|take|use|enable|activate|try|do|give me|go|go with|go for|go to|switch on|turn on|stay(?: on| in| with)?)" +
  "|i(?:'ll| will|'d| would|'m| am)?(?: (?:to )?(?:like|love|want|choose|pick|take|prefer|have|be|go|use|select|do|try|start|stay|going|chose|chosen|picked))+(?: (?:to|with|for|in|on))?" +
  "|let(?:'s|s| us)(?: (?:go|do|use|try|take|pick|choose|have|start|say|make it))?(?: (?:with|for|on))?" +
  "|we(?:'ll| will)(?: (?:go|take|use|do|pick|choose))?(?: (?:with|for))?" +
  "|my (?:choice|answer|pick) is|it's|it is|that's|make it|with)";
const FINE = "(?:,? (?:is|looks|sounds|seems|should be|would be|will be) (?:fine|good|great|perfect|best|right|ok|okay|it|enough)(?: for me| to me| with me)?|,? it is|,? for me|,? works(?: for me)?)*";
/** The whole sentence is somebody choosing `what`; `bare`: naming it alone is enough. */
const chooses = (what: string, bare: boolean) => new RegExp(`^(?:${VERB} )${bare ? "*" : "+"}(?:the |a |an )?(?:${what})${FINE}$`);

const MODE_NAMES: Record<PrivacyMode, string> = { lockdown: "lock-?\\s?down|locked down", advocate: "advocates?|advocacy|advocating", open: "open" };
const MODE_PLACES: Record<PrivacyMode, string> = {
  lockdown: "(?:first|left|red|safest|strictest|most private)(?: one| option| button| mode)?|(?:number|option) (?:one|1)",
  advocate: "(?:middle|second|center|centre|recommended|suggested|yellow)(?: one| option| button| mode)?|(?:one|what|whatever|whichever)(?: one)? you(?:'d)? recommend(?:ed)?|your recommendation|(?:number|option) (?:two|2)",
  open: "(?:last|third|green)(?: one| option| button| mode)?|(?:number|option) (?:three|3)",
};
const MODES: PrivacyMode[] = ["lockdown", "advocate", "open"];
const MODE_SAYS: Record<PrivacyMode, string> = {
  lockdown: "Lockdown it is.", advocate: "Advocate it is.",
  open: "Open asks you something first. Read it, and press Yes if you want it.",
};

function modeIn(m: string, onStep: boolean): PrivacyMode | null {
  if (/^(?:please )?lock (?:it|me|us|everything|this|that|my account|things)(?: all)? down$/.test(m)) return "lockdown";
  // "advocate, not open", "advocate instead of lockdown": what they turn down is not what they choose.
  const all = MODES.map((k) => MODE_NAMES[k]).join("|");
  const kept = m.replace(new RegExp(`,? ?\\b(?:and not|but not|not|instead of|rather than|over)(?: the| in| on)? (?:${all})(?: mode)?\\b,?`, "g"), " ").replace(/\s+/g, " ").trim();
  if (UNSURE.test(kept) || NOT.test(kept)) return null;
  const hits = MODES.filter((k) => {
    // Off its own step the word "open" is a verb like any other: only "open mode" is the mode there.
    const name = `(?:${MODE_NAMES[k]})${k === "open" && !onStep ? " mode" : "(?: mode| one| option)?"}`;
    return chooses(name, onStep).test(kept) || (onStep && chooses(MODE_PLACES[k], true).test(kept));
  });
  return hits.length === 1 ? hits[0]! : null;
}

const NUMBERS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15,
  twenty: 20, "twenty five": 25, "twenty-five": 25, thirty: 30, forty: 40, fifty: 50, hundred: 100, "a hundred": 100,
};
const NUMBER = `(\\d{1,3}|${Object.keys(NUMBERS).sort((a, b) => b.length - a.length).join("|")})`;
const SPEND = "(?:spend|use|take|have|allow|give (?:it|you|bee ?zilla)|let (?:it|you|bee ?zilla) (?:use|spend|have|take)|(?:it|you|bee ?zilla) (?:can|may) (?:use|have|spend|take))";
const OF_WHAT = "(?: of (?:it|that|this|my (?:monthly |month's )?(?:ai|use|usage|plan|ai use|ai usage|inference|subscription)|the month))?";
const SHARE_NAMES: Array<[string, Share]> = [
  ["very significant", 10], ["significant", 7], ["basic", 3], ["complex(?: work)?", 15], ["generous|generosity", 20],
  ["(?:most|highest|maximum|max|top|last)(?: one| option| number)?", 20],
];

function shareIn(m: string, onStep: boolean): Share | { near: number } | null {
  if (onStep) {
    if (/^(?:please )?(?:don't|dont|do not|never) (?:spend|use|touch|take)(?: (?:any|anything|any of it|my)(?: .*)?)?$/.test(m)) return 0;
    if (/^(?:turn|keep|leave|switch|put) (?:it|that|this) off$/.test(m) || chooses(`(?:${SPEND} )*(?:nothing|none|nil|off)(?: at all| of it| by itself)?`, true).test(m)) return 0;
  }
  const cut = m.replace(/\b(?:no more than|not more than|at most|up to|a maximum of|maximum of|only|just|about|around|roughly|exactly)\s+/g, "")
    .replace(new RegExp(`,? ?\\b(?:and not|but not|not|instead of|rather than) ${NUMBER}%?,?`, "g"), " ").replace(/\s+/g, " ").trim();
  if (UNSURE.test(cut) || NOT.test(cut)) return null;
  if (onStep) for (const [name, share] of SHARE_NAMES) if (chooses(`(?:${name})(?: mode| one| option)?`, true).test(cut)) return share;
  // Off its own step a number needs both: an order ("use …") and the word percent.
  const hit = new RegExp(`^(?:(?:${VERB}|${SPEND}) )${onStep ? "*" : "+"}(?:the |a )?${NUMBER}%${onStep ? "?" : ""}${OF_WHAT}${FINE}$`).exec(cut);
  if (!hit) return null;
  const n = /^\d/.test(hit[1]!) ? Number(hit[1]) : NUMBERS[hit[1]!]!;
  return (SHARES as readonly number[]).includes(n) ? (n as Share) : { near: n };
}
const nearest = (n: number): string => {
  const below = SHARES.filter((s) => s < n).pop(), above = SHARES.find((s) => s > n);
  return above === undefined ? "The highest is 20." : `Nearest to ${n} are ${below} and ${above}.`;
};

const AI_WORDS = /\b(?:ai|key|keys|account|open ?ai|open ?router|groq|together|claude|anthropic|google|gemini|chat ?gpt|subscription)\b/;
function aiIn(m: string): "own" | "beezilla" | null {
  if (/^i (?:don't|dont|do not) have (?:one|any|a key|an account|an ai|my own(?: .*)?)$/.test(m)) return "beezilla";
  if (UNSURE.test(m) || NOT.test(m)) return null;
  if (chooses("yours|your (?:own )?(?:ai|one)|bee ?zilla'?s(?: own)?(?: ai| one)?|(?:built[- ]in|default|included|first)(?: ai| one)?", true).test(m)) return "beezilla";
  if (chooses("my own|mine|(?:second|last) one", true).test(m)) return "own";
  if (/\b(?:my own|(?:i have|i've got|i got) (?:a|an|my)|(?:use|with|connect|plug in|add|put in|paste|enter|set up) (?:my|a|an|the))\b/.test(m) && AI_WORDS.test(m)) return "own";
  return null;
}

const NEXT = /^(?:next(?: step| one| page)?|go on|go|go ahead|move on|carry on|keep going|continue|proceed|(?:let's |lets )(?:go|start|begin|continue|move on|get started)|start|begin|get started|(?:i'm |i am |we're )?ready)$/;
const OKAY = /^(?:ok|okay|yes|yep|yeah|yup|sure|got it|understood|i understand|i see|makes sense|that makes sense|sounds good|good|great|cool|perfect|alright|all right|fine|nice|clear|agreed|(?:that's|that is) (?:good|great|fine|clear|nice))(?:,? (?:got it|great|good|cool|thanks|then))?$/;
const BACK = /^(?:(?:go|take me|move|one|one step|one page) )?back(?: (?:one|a step|one step|a page))?$|^previous(?: step| one| page)?$/;
const SKIP = /^(?:skip|pass|not now|(?:maybe )?later|ask me later|(?:i'll|i will) (?:do|decide|choose)(?: (?:it|that|this))? later|decide later|skip (?:it|this|that|this (?:one|step|page|part)))$/;
/** What skipping a choice comes to: nobody has it chosen for them without a word. The mode can't be skipped. */
const SKIPPED: Partial<Record<StepId, string>> = {
  share: "It stays at 0 for now. You can choose a number any time.",
};
/** "Next" with a choice still open: which one? */
const ASKS: Partial<Record<StepId, string>> = {
  mode: "Which one: Lockdown, Advocate or Open? Advocate is the one we recommend. Pick one to go on, or press “Skip for now” to do this later.",
  share: "How much: 0, 3, 7, 10, 15 or 20 percent? Say “skip” to leave it at 0 for now.",
};
const LEAVE = /^(?:skip (?:all|everything|all of (?:it|this)|the rest|the whole thing|setup|set up|for now)|(?:take|bring) me to talk|go to talk|leave|exit|quit|close(?: this)?|get me out(?: of here)?|let me (?:out|in))$/;
const DONE = /^(?:(?:i'm |i am |we're |all )?(?:done|finished)|finish|that's (?:it|all)|complete)$/;

/**
 * The button these words name, or none. `step` is where the person is: a bare "ten" or "the middle one"
 * means something only on its own step, "put me on lockdown" anywhere.
 */
export function choiceIn(step: StepId, words: unknown): Heard {
  const none: Heard = { choice: null, says: "" };
  const whole = plain(words).replace(/[.!\s]+$/, "");
  if (!whole || whole.length > 160) return none;
  const go = (pick: "next" | "back" | "skip" | "leave", soft?: true): Heard => ({ choice: { do: "go", pick, ...(soft ? { soft } : {}) }, says: "" });
  const asks = POLITE.test(whole.replace(LEAD, ""));
  // Said as an order or not, a question mark after anything but "can you…" is a question.
  // "No, advocate" puts something right; "no lockdown" turns it down.
  const m = whole.replace(/^no, (?!thank)/, "").replace(LEAD, "").replace(POLITE, "").replace(/\?+$/, "").replace(TAIL, "").trim();
  const bare = whole.replace(TAIL, "");
  for (const w of [whole, bare, m]) {
    if (NEXT.test(w)) return go("next");
    if (OKAY.test(w)) return go("next", true);
    if (BACK.test(w)) return go("back");
    if (SKIP.test(w)) return { ...go("skip"), says: SKIPPED[step] ?? "" };
    if (LEAVE.test(w)) return go("leave");
    if (DONE.test(w)) return go(step === LAST ? "next" : "leave");
  }
  if (!m || (!asks && (/\?$/.test(whole) || QUESTION.test(m)))) return none;
  const on = m.replace(GO_ON, "").replace(TAIL, "").trim();
  const then = on && on !== m ? { then: "next" as const } : {};
  const what = on || m;
  const mode = modeIn(what, step === "mode");
  if (mode) return { choice: { do: "mode", pick: mode }, says: MODE_SAYS[mode], ...then };
  const share = shareIn(what, step === "share");
  if (share !== null) {
    if (typeof share === "object") return { choice: null, says: `You can choose 0, 3, 7, 10, 15 or 20. ${nearest(share.near)}` };
    return { choice: { do: "share", pick: share }, says: share ? `${share}% it is.` : "0 it is. BeeZilla does what you ask, when you ask.", ...then };
  }
  if (step === "ai") {
    const ai = aiIn(what);
    if (ai) return { choice: { do: "ai", pick: ai }, says: ai === "own" ? "Put your key in the box that just opened." : "BeeZilla's own AI it is.", ...then };
  }
  return none;
}

/** Answers of this page read out loud to one person in a day (each is a sentence or two). */
export const READ_A_DAY = 80;
/**
 * What the page just showed as BeeZilla's answer to these words, to be read out. Worked out again from the
 * words, so the page can't have anything else read. "" when the page said nothing of ours: BeeZilla's own
 * answers come with their sound (chat.nitro.ts), and going on needs no words.
 */
export function aloud(step: unknown, words: unknown): string {
  const id = stepOf(step);
  if (!id) return "";
  const heard = choiceIn(id, words);
  if (heard.says) return heard.says;
  if (heard.choice) return (heard.choice.do === "go" && (heard.choice.pick === "next" || (id === "mode" && heard.choice.pick === "skip")) && ASKS[id]) || "";
  return readyAnswer(id, String(words ?? ""), hereNow())?.a ?? "";
}

// ── what BeeZilla is told when they ask something else ───────────────────

/** What the page says at each step, for the model that answers about it. */
const ON_THE_PAGE: Record<StepId, string> = {
  welcome: "BeeZilla is an agent that works for them. In the background it does nothing until they choose how much.",
  privacy: "BeeZilla is built as if someone wanted to harm them. It is meant to stay out of their health, religion, family, politics and home unless they bring them up, and can miss some.",
  control: "They decide everything. BeeZilla doesn't stop them, because the choice is always theirs. Privacy notes wait at the side of the Idea Board and don't interrupt. What they want is meant to come before what BeeZilla's company wants: an aim, not a guarantee.",
  ai: "Which AI answers them: BeeZilla's own, or their own AI account with a key.",
  mode: "Three buttons: Lockdown, Advocate (in the middle, the recommended one) and Open. Nothing is ticked, and they have to pick one before the next step; the big button says “Pick one”. “Skip for now” leaves the whole page for later.",
  share: "How much of their monthly AI use BeeZilla may spend on working for them in the background: 0, 3, 7, 10, 15 or 20 percent. No number is recommended. Above 0 it reads their recent work with the AI that answers them. The big button says “Leave it at 0” until they choose.",
  hive: "The Hive is where their BeeZilla meets other people's BeeZillas and swaps ways of doing things, for free, for something in return or for Honey Drops, without names.",
};

/**
 * What the chat is told about a question asked on this page: where the person is, and the facts it may
 * answer from. The page sends the step's id and nothing else; every word here is ours. Null when it isn't
 * a step (any other conversation).
 */
export function startNote(step: unknown, message: string, here: Here = hereNow()): string | null {
  const id = stepOf(step);
  if (!id) return null;
  const at = STEPS.findIndex((s) => s.id === id);
  const facts = [...readyFor(id, here), ...relevantAnswers(message, 3)].map((f) => `Q: ${f.q}\nA: ${f.a}`);
  return [
    `GETTING STARTED. This person is new. They are on the page that sets BeeZilla up, at step ${at + 1} of ${STEPS.length} (“${STEPS[at]!.name}”), and talk to you from there.`,
    `What that step says: ${id === "hive" && !honeyOn() ? `${ON_THE_PAGE.hive.replace(", for something in return or for Honey Drops", " or for something in return")} ${HONEY_OFF}` : ON_THE_PAGE[id]}`,
    "VERIFIED FACTS. Answer from these. If they don't cover it, say you are not sure; never guess about BeeZilla, and never promise.",
    ...facts,
    "HOW TO ANSWER: one to three short, plain sentences about what they asked, then stop. No lists, no headings: it may be read out loud. " +
      "You can't press their buttons and you have changed nothing: the page does that when they say it plainly (“put me on Lockdown”, “ten percent”) or press it. " +
      (id === "share" ? "Don't recommend a number, even when they ask: say what the numbers mean and that it is their choice. " : "") +
      "Don't start any work, don't ask them questions about a project, and don't offer to.",
  ].join("\n");
}

// ── how far they got ─────────────────────────────────────────────────────

/** Off unless this copy of BeeZilla sets BZ_SETUP_FIRST_VISIT=1. Everybody finds the page behind the gear. */
export const firstVisitOn = (env: Record<string, string | undefined> = process.env): boolean => (env.BZ_SETUP_FIRST_VISIT ?? "").trim() === "1";

/**
 * Is this someone to take through getting started, once? Nobody while that is switched off. Someone who has not seen it, and either has made
 * nothing yet, or has an account that is newer than getting started itself and less than a week old (they
 * came in through an invitation, say, and went straight to that). Everyone else finds it in the settings.
 */
export async function isNewHere(sql: Sql, userId: string): Promise<boolean> {
  if (!firstVisitOn()) return false;
  const rows = await sql<{ fresh: boolean | null }>`
    SELECT NOT EXISTS (SELECT 1 FROM buzzy_getting_started WHERE user_id = ${userId})
      AND (
        NOT (EXISTS (SELECT 1 FROM buzzy_chat_messages WHERE user_id = ${userId})
          OR EXISTS (SELECT 1 FROM buzzy_jobs WHERE user_id = ${userId})
          OR EXISTS (SELECT 1 FROM buzzy_assets WHERE user_id = ${userId})
          OR EXISTS (SELECT 1 FROM buzzy_graphs WHERE user_id = ${userId}))
        OR EXISTS (
          SELECT 1 FROM "user" u WHERE u."id" = ${userId} AND u."createdAt" > now() - interval '7 days'
            AND u."createdAt" > (SELECT applied_at FROM _migrations WHERE name = '0111_buzzy_advocate.sql'))
      ) AS fresh`;
  return rows[0]?.fresh === true;
}

/** Can BeeZilla answer in its own words here: an AI of the deployment's, or a key of the person's. */
async function aiHere(sql: Sql, userId: string): Promise<{ ready: boolean; own: boolean; ends: string | null; app?: AppAi }> {
  const own = await keySummary(sql, userId);
  // In the app: what its Settings window holds. A sign-in that ran out is renewed when they write something.
  const app = appAi();
  const ready = own.saved || (app ? app !== "none" : CATALOG_IS_LOCAL || !!(process.env.BZ_CHAT_KEY ?? "").trim());
  return { ready, own: own.saved, ends: own.hint ?? null, ...(app ? { app } : {}) };
}

async function view(sql: Sql, userId: string): Promise<Record<string, unknown>> {
  const row = (await sql<{ step: string; done_at: unknown }>`SELECT step, done_at FROM buzzy_getting_started WHERE user_id = ${userId} LIMIT 1`)[0];
  const here = hereNow();
  return {
    ok: true,
    // Done once, it opens at the start again: they came back to look at it.
    step: row && !row.done_at ? (stepOf(row.step) ?? "welcome") : "welcome",
    done: !!row?.done_at,
    first: !row && (await isNewHere(sql, userId)),
    steps: STEPS.map((s) => ({ ...s, asks: readyFor(s.id, here).map(({ q, a }) => ({ q, a })) })),
    here,
    honeyOn: honeyOn(),
    ai: await aiHere(sql, userId),
  };
}

/** The end. Outside Lockdown, on the website, joining the Hive comes with the first Honey Drops, once ever. */
async function finish(sql: Sql, userId: string): Promise<{ given: number; balance: number } | null> {
  await sql`
    INSERT INTO buzzy_getting_started (user_id, step, done_at) VALUES (${userId}, ${LAST}, now())
    ON CONFLICT (user_id) DO UPDATE SET step = ${LAST}, done_at = COALESCE(buzzy_getting_started.done_at, now()), updated_at = now()`;
  if (hereNow() !== "website" || (await readMode(sql, userId)).mode === "lockdown") return null;
  try {
    return await firstHoney(sql, userId);
  } catch (e) {
    // They are done either way; the page only says what was really given.
    console.warn("[getting-started] the first Honey Drops were not given:", e instanceof Error ? e.message : e);
    return null;
  }
}

export const gettingStartedRoute: PersonRoute = async (sql, userId, method, rest, body) => {
  if (rest === "say") {
    if (method !== "POST") return wrongMethod("POST");
    const step = stepOf(body.step);
    if (!step) return said(400, "bad_step", "That step doesn't exist.");
    const heard = choiceIn(step, body.words);
    // Their question in other words: answered from the ready answers when it is plainly one of them.
    const known = heard.choice || heard.says ? null : readyAnswer(step, String(body.words ?? ""), hereNow());
    return reply(200, { ok: true, ...heard, answer: known?.a ?? null, asks: ASKS[step] ?? "" });
  }
  if (rest) return notFound();
  if (method === "GET") return reply(200, await view(sql, userId));
  if (method !== "PUT") return wrongMethod("GET or PUT");
  if (body.done === true) {
    const honey = await finish(sql, userId);
    return reply(200, { ...(await view(sql, userId)), honey });
  }
  const step = stepOf(body.step);
  if (!step) return said(400, "bad_step", "Send a step that exists, or done.");
  await sql`
    INSERT INTO buzzy_getting_started (user_id, step) VALUES (${userId}, ${step})
    ON CONFLICT (user_id) DO UPDATE SET step = EXCLUDED.step, updated_at = now()`;
  return reply(200, await view(sql, userId));
};
