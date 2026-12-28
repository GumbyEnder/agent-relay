/**
 * On the beat: BeeZilla counts out loud in exact time (docs/beezilla/ON-THE-BEAT.md).
 *
 * No voice model can be trusted to keep time by itself: it says "in, two, three, four" as fast as it
 * likes. So a turn that asks to be paced is not left to it. This file reads what was asked (which
 * pattern, how many counts, how fast, how long) and answers with a plan; beatVoice.ts has BeeZilla's
 * own voice say the words, and the page (public/buzzy/on-the-beat.js) puts each word on its beat by
 * the sound card's clock while the microphone stays open.
 *
 * Words only: no network, no page, no clock.
 */

export interface BeatPlan {
  kind: "breathing" | "count";
  /** What it is called, as said and written: "Box breathing". */
  name: string;
  /** Seconds from one word to the next. */
  beat: number;
  /** One round: its parts, each with one word for every beat. */
  parts: string[][];
  /** null: it goes on until they say stop (the page ends it after LONGEST_SECONDS). */
  rounds: number | null;
  /** Said before the first beat. */
  lead: string;
  /** Said on the beat after the last one, or "" for nothing. */
  end: string;
  /** A change that says nothing about how long: what was asked for before still holds, and the page knows what is left of it. */
  keep?: true;
}

/** What the page says about a session that is on, or has just ended, with the next thing they say. */
export interface BeatNow {
  on: boolean;
  /** The plan the page was given for it. */
  plan: BeatPlan;
  /** Whole rounds done. */
  rounds: number;
  seconds: number;
  /** Seconds a count: they may have asked for slower since. */
  beat: number;
}

/** A session nobody ends is ended after ten minutes. */
export const LONGEST_SECONDS = 600;
const FASTEST = 0.6, SLOWEST = 2, MOST_COUNTS = 12, MOST_PARTS = 6, HIGHEST = 60;

const ONES = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen",
  "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty"];
export function numberWord(n: number): string {
  if (n < 20) return ONES[n]!;
  return n % 10 ? `${TENS[Math.floor(n / 10)]}-${ONES[n % 10]}` : TENS[n / 10]!;
}

/** Their words, lower case, with every spoken number up to ninety-nine as digits: "four seven eight" is "4 7 8". */
export function plain(message: string): string {
  let t = ` ${String(message ?? "").toLowerCase().replace(/[’‘`´]/g, "'").replace(/\b(ca|do|wo|is|does|did|was|could|should|would|have|has|are)nt\b/g, "$1n't").replace(/\bi(m|ve)\b/g, "i'$1").replace(/\b(what|that)s\b/g, "$1's").replace(/\bu\b/g, "you").replace(/\bpl[sz]\b/g, "please").replace(/(\d)\s*[-–—x×/]\s*(?=\d)/g, "$1 ").replace(/(\d)(?:\s+by\s+)(?=\d)/g, "$1 ").replace(/[^\p{L}\p{N}'.? ]+/gu, " ")} `;
  t = t.replace(/\.(?!\d)/g, " ").replace(/\?/g, " ? ");
  const units = ONES.slice(1, 10).join("|"), tens = TENS.slice(2).concat("seventy", "eighty", "ninety");
  t = t.replace(new RegExp(`\\b(${tens.join("|")}) (${units})\\b`, "g"), (_, a: string, b: string) => String((tens.indexOf(a) + 2) * 10 + ONES.indexOf(b)));
  t = t.replace(new RegExp(`\\b(${tens.join("|")})\\b`, "g"), (a) => String((tens.indexOf(a) + 2) * 10));
  t = t.replace(new RegExp(`\\b(${ONES.slice(1).join("|")})\\b`, "g"), (a) => String(ONES.indexOf(a)));
  return t.replace(/\s+/g, " ").trim();
}

// ── What is asked for ───────────────────────────────────────────────────────

/**
 * Said by somebody who may be ill or in danger. They get an answer, never a count, whatever else they ask for.
 * (While it counts, the page stops for these words and more: on-the-beat.js UNWELL.)
 */
const UNWELL = new RegExp(String.raw`\b(?:dizz(?:y|iness)|light ?headed(?:ness)?|woozy|faint(?:ing|ed)?|(?:pass|black)(?:ing|ed)? out|` +
  String.raw`(?:can't|cannot|can not|couldn't|hard(?:er)? to|hard time|trouble|struggling to|hurts to) (?:(?:seem|to|really|even|properly|quite|fully|hardly|barely|just) ){0,3}(?:breathe|breathing)|(?:can't|cannot|can not|not) (?:(?:seem|to|really|even|quite|just) ){0,2}(?:catch|get(?:ting)?|take) (?:\w+ )?(?:breath|air)|` +
  String.raw`(?:short|shortness|out) of breath|wheez\w+|suffocat\w+|chok(?:e|ing)|hyperventilat\w+|palpitations?|inhaler|not enough air|(?:vision|eyes|everything)(?: is| are|'s)? (?:going |getting )?(?:blurry|dark|black)|seeing (?:spots|stars|double)|(?:room|everything|everything's|head|head's) (?:is )?spinning|(?:asthma|heart) attack|a stroke|seizure|overdos\w+|numb(?:ness)?|tingl\w+|collaps\w+|(?:i'm|i am) dying(?! to\b| for\b| of (?:laughter|boredom))|going to die(?! of)|` +
  String.raw`my chest(?! of\b)|chest (?:\w+ ){0,3}(?:pains?|hurts?|hurting|tight(?:ness)?|pressure)|jaw (?:\w+ ){0,2}(?:hurts?|hurting|aches?|numb|tight)|my (?:body|heart|head) (?:\w+ ){0,2}not right|(?:pains?|tight(?:ness)?|pressure|hurts?) (?:\w+ ){0,3}chest|(?:i'm|i am|i feel|feeling|be|been|got|getting|was) (?:\w+ ){0,2}(?:sick|ill|unwell|poorly)(?! of\b| and tired\b)|(?:i'm|i am|i feel|feeling) (?:\w+ ){0,2}(?:weak|shaky)(?! about\b)|\b(?:fever|flu|covid|pneumonia|concussion|migraine)|` +
  String.raw`(?:don't|do not|not|never|isn't|doesn't) (?:\w+ ){0,2}(?:feel|feeling) (?:\w+ ){0,2}(?:(?:well|right|normal|myself)(?! (?:rested|prepared|enough)\b)|(?:good|great|ok|okay)(?! (?:about|enough|with|to|on)\b))|(?:i'm|i am) not (?:\w+ )?well(?! (?:prepared|rested|read|versed|known)\b)|(?:feel|feeling) (?:\w+ )?rough|` +
  String.raw`(?:can't|cannot|can not) (?:\w+ )?feel my|face (?:\w+ ){0,2}droop\w*|droop\w* face|\barm (?:\w+ ){0,3}(?:hurts?|hurting|aches?|numb|heavy|weak)|pains? (?:\w+ ){0,3}arm|something(?:'s| is) (?:\w+ )?(?:not right|wrong)|(?:wrong|not right) with me|nause\w+|throw(?:ing)? up|vomit\w*|bleeding|911|ambulance|an emergency)\b`);
/** Said by somebody who may not want to go on living. They get a person's number and an answer, never a count. */
const DESPAIR = new RegExp(String.raw`\b(?:(?:don't|do not|never|no longer) (?:\w+ )?want to (?:live|exist|wake up|get up again|go on|be (?:here|alive|around))|(?:want|wish|need) (?:it|this|everything|my life|all of (?:it|this)) (?:(?:all|just|finally) )?to (?:end|be over)|want to (?:end (?:it|this|everything)|disappear|be dead|be gone|sleep (?:forever|and (?:not|never) (?:wake|get) up))|` +
  String.raw`(?:can't|cannot|can not) (?:go on(?! (?:like this )?(?:with|at|in|for|to|until)\b)|do (?:this|it|life) any ?more|take (?:it|this) any ?more|keep (?:going|living|doing this))|(?:kill|hurt|harm|cut|end) myself|self ?harm\w*|suicid\w*|want to die|wish i (?:was|were) (?:dead|never born)|end (?:my life|it all)|no (?:reason|point) (?:to|in) (?:live|living|go on|going on)|better off (?:dead|without me)|` +
  String.raw`(?:nobody|no one) (?:would|will) (?:miss|notice)|(?:tired|sick|done) (?:of|with) (?:my |this |with )?(?:life|living|being alive)|(?:point|reason|sense) (?:in|of|to) (?:living|life|being alive|go on|going on)|life (?:is|feels|seems) (?:\w+ )?(?:pointless|meaningless|worthless|not worth)|life (?:isn't|is not) worth|given up on (?:life|living)|(?:not (?:going to|gonna)|won't) be (?:here|around|alive) (?:tomorrow|much longer|any ?more|soon)|(?:it's|it is) my time|goodbye (?:forever|everyone|everybody|world))\b`);
/** Said by somebody who is frightened. Breathing with them is what helps, but a kind word comes first (beatAfter). */
const SCARED = new RegExp(String.raw`\b(?:(?:panic|anxiety) attack|panick(?:ing|y)|having an? (?:panic|anxiety)(?: attack)?|scared|terrified|frightened|afraid|freaking out|shaking|trembling|crying|losing (?:it|control)|heart (?:is |keeps |won't stop )?(?:racing|pounding|beating (?:\w+ )?fast)|` +
  String.raw`(?:i'm|i am) (?:\w+ )?not (?:\w+ )?(?:ok|okay|alright|good)|(?:i feel|i'm feeling|feeling) (?:\w+ ){0,2}(?:terrible|awful|horrible|weird|strange|wrong|bad))\b`);
/** Of themselves, and known to make holding the breath unwise. The small AI says the same; this is for when it can't be asked (Lockdown). */
const AT_RISK = new RegExp(String.raw`\b(?:(?:i'm|i am|i have|i've got|i've|i got|i get|i had) (?:(?!not\b|no\b|never\b)\w+ ){0,2}|my (?!mom|mum|mother|dad|father|wife|husband|son|daughter|kid|friend|sister|brother|partner|boss|client|dog|cat)(?:\w+ )?)` +
  String.raw`(?:asthma\w*|pregnan\w+|epilep\w+|copd|emphysema|angina|arrhythmia|pacemaker|aneurysm|glaucoma|hypertension|(?:high |low )?blood pressure|heart (?:condition|disease|failure|surgery|problems?))\b|` +
  String.raw`\b(?:i'm|i am|we're|while) (?:(?!not\b)\w+ ){0,2}(?:driving|cycling|riding|swimming|diving|on a ladder|in the (?:pool|bath|bathtub|tub|water|lake|ocean|sea))\b|\bbehind the wheel\b`);
/** Something they say about themselves. */
const ABOUT_ME = /\b(?:i'm|i am|i was|i feel|i felt|i've|i have|i had|i get|i got|i just|i keep|i can't|i cannot|i can (?!you)|i (?:need|want) to (?!do\b|try\b|start\b|calm\b|relax\b|sleep\b|unwind\b|focus\b|slow\b|breathe\b)|my (?!breath|name|turn|voice|way|own|side|screen))\b/;
/** Everyday words: a request made of nothing else needs no second thought. */
const EVERYDAY = new Set(("hard tough super i i'm i've i'd we're we've we'd am was be been being feel feeling felt feels have had having has got get getting keep my me we a an the this that it is it's are so very really quite just pretty too bit little kind of kinda and but or because since with from in on at to for about " +
  "before after now today tonight right all day days night week morning evening long can't cannot can couldn't don't not need want would like love some any much many lot more time again still always already going gonna here back home work working office desk couch bed " +
  "lying sitting ready free alone done finished awake asleep sleep sleeping stressed stress stressful anxious anxiety nervous nerves tense tension tired exhausted overwhelmed worried worry worrying upset angry mad sad lonely restless wired bored busy distracted frustrated annoyed " +
  "irritated calm calmer calming down relax relaxed relaxing unwind focus focusing concentrate meeting meetings call exam exams test tests interview flight presentation speech class school job boss kids deadline yelled happy excited curious new beginner good fine okay ok great " +
  "try trying minute minutes hour hours second seconds few couple half please hey hi beezilla well um uh oh").split(" "));
const ORDERS = new Set("guide lead walk take coach talk count pace run start begin do does doing let's lets let us give go help through together you could maybe shall should then".split(" "));
export const despair = (message: string): boolean => DESPAIR.test(plain(message.slice(0, 2000)));
export const unwell = (message: string): boolean => UNWELL.test(plain(message.slice(0, 2000))) || despair(message);
export const atRisk = (message: string): boolean => AT_RISK.test(plain(message.slice(0, 2000)));
export const scared = (message: string): boolean => SCARED.test(plain(message.slice(0, 2000)));

/** "box breathing", and what a transcriber makes of it ("box breeding", "boxed breath"). */
const BREATHING = String.raw`br(?:ea|ee)th(?:e|s|ing|ings|work)?`;
const BOX = new RegExp(String.raw`\bbox(?:ed|es)? (?:${BREATHING}|br(?:ea|ee)ding)\b|\b(?:square|4 square|tactical|combat|navy seals?|4 4 4 4|4 4) ${BREATHING}\b|\bbreathe? (?:in )?(?:a |the )?(?:box|square)\b`);
/** `numbers`: they name it only beside a word about breathing or "guide me", because an invoice can have the number 478 too. */
const PATTERNS: Array<{ is: RegExp; numbers?: RegExp; name: string; parts: Array<[string, number]>; beat?: number; rounds?: number }> = [
  { is: BOX, numbers: /\b4 4 4 4\b/, name: "Box breathing", parts: [["in", 4], ["hold", 4], ["out", 4], ["hold", 4]] },
  { is: /\brelaxing breath\b/, numbers: /\b4 7 8\b|\b478\b/, name: "Four seven eight breathing", parts: [["in", 4], ["hold", 7], ["out", 8]], rounds: 4 },
  { is: new RegExp(String.raw`\btriangle ${BREATHING}\b`), name: "Triangle breathing", parts: [["in", 4], ["hold", 4], ["out", 4]] },
  { is: new RegExp(String.raw`\b(?:coheren(?:t|ce)|resonan(?:t|ce)|equal|even|balanced) ${BREATHING}\b`), name: "Even breathing", parts: [["in", 5], ["out", 5]] },
];
/** "A breathing exercise": breathing with them, no pattern named. ("Breathing exercises" in the plural is a list somebody wants to hear about.) */
const EXERCISE = new RegExp(String.raw`\b${BREATHING} (?:(?:exercise|session|practice|routine|drill|training|thing|technique)\b|exercises(?= with me\b))`);
/** The same said as a whole: "breathe with me", "help me breathe". */
const ANY_BREATHING = new RegExp(String.raw`${EXERCISE.source}|\b${BREATHING} (?:with (?:me|you|us)|together|for me)\b|` +
  String.raw`\bhelp me (?:to )?(?:breathe|slow (?:down )?my breath(?:ing)?)\b(?! (?:new )?life\b)|\b(?:pace|guide|lead|coach|count|time) my breath(?:s|ing)?\b|\b(?:do|start|through) (?:some |a few |the |your )?${BREATHING}(?: exercises)?$`);

/** Asking to be led, not told: a verb of doing it now, or the name and little else. */
const LEAD = /\b(?:guide|lead|walk|take|coach|talk|count|pace|run|play|push|repeat|restart|start|begin|do|does|doing|try|practi[cs]e|let's|lets|let us|give|go|ready|help|time|with me|together|train(?:ing)?|session|again|now|please)\b/;
/** They want something written, made or arranged about it, not to breathe. */
const MADE = /\b(?:write|draft|compose|songs?|music|track|lyrics|videos?|animations?|gifs?|images?|pictures?|posters?|infographics?|diagrams?|charts?|apps?|websites?|web page|pages?|documents?|docs?|pdfs?|flyers?|brochures?|articles?|essays?|blog|posts?|scripts?|lists?|cards?|remind(?:er)?s?|schedul(?:e|ed|ing)|calendar|planner|story|stories|book|audiobook|recipe|email|slides?|presentation|research|look up|search)\b/;
/** They want to know something about it. */
const TOLD = /\b(?:benefits?|tips?|information|info|instructions?|steps?|history|origins?|facts?|science|scientific|stud(?:y|ies)|evidence|differences?|examples?|ideas?|meaning|definition|overview|summary|pros|cons|risks?|dangers?|side effects?|advice|opinion|thoughts)\b/;
/** A question about it, and talk about it. Either can still end in "… guide me through it", and talk in "… can we do it?" */
const FIRST = String.raw`^(?:(?:hey|hi|hello|there|good (?:morning|afternoon|evening)|okay|ok|alright|all right|right|yes|yeah|yep|yup|sure|no|nah|thanks|thank you|great|good|cool|perfect|nice|awesome|fine|sorry|excuse me|please|so|and|but|well|um+|uh+|er|oh|ah|hm+|like|actually|beezilla|bee zilla) )*`;
const QUESTION = new RegExp(FIRST + String.raw`(?:what|what's|whats|why|who|when|where|which|how (?!about)|is|isn't|are|does|did|do you|have you|has|should|would|will|may|might|(?:can|could) (?!we\b|you\b)|tell me|explain|describe|define|don't|do not|never)\b`);
const TALK = new RegExp(FIRST + String.raw`(?:i (?:did|tried|used|do|have|love|like|hate|heard|read|was|am|usually|always|already|can't|cannot|don't|won't|never|will|might|should|plan|guess|wonder)|i'll|i'm (?:not|going to|gonna)|my|it|that|this|they|he|she|people|someone|everyone|we did|we were|no)\b|\b${BREATHING} (?:is|was|helps?|helped|works?|worked|makes?|made|feels?|felt|seems?|can)\b`);
const LEAD_US = /\b(?:guide|lead|walk|take|coach|count|pace) (?:me|us)\b|\bhelp me (?:to )?breathe\b|\bbreathe with me\b|\b(?:do|try|start) (?:it|this|that|one|some|a round|box)?.{0,24}\b(?:with me|together|now)\b/;
/** Is every word of it one of these, or a number? (Word by word: a pattern that tries every way to split a sentence can take for ever.) */
const onlyWords = (list: string): ((t: string) => boolean) => {
  const known = new Set(list.split(" "));
  return (t) => t.split(" ").every((w) => known.has(w) || /^\d+(?:\.\d+)?$/.test(w) || BREATHING_WORD.test(w));
};
const BREATHING_WORD = new RegExp(`^(?:${BREATHING}|br(?:ea|ee)ding)$`);
const SAYS_BREATH = /\bbr(?:ea|ee)th|\b(?:in|ex)hal/;
/** The name of it and nothing but how long, how fast and how many. */
const onlyNamed = onlyWords("ok okay hey hi there beezilla some a an the quick short long little slow slower slowly fast faster gentle gently deep box boxed square tactical combat navy seal seals " +
  "triangle coherent resonant resonance equal even balanced relaxing exercise session training practice drill routine round rounds set sets cycle cycles time times minute minutes min mins " +
  "second seconds count counts beat beats counted counting each per side every for of at least with and in inhale exhale hold pause out loud until till i say stop timing perfect perfectly " +
  "guided voice ongoing on going no not don't write writing written number numbers delay delays gap gaps more or full ? " +
  "how about maybe whenever you're bro mate buddy friend when then end voice by your calm calmly soft softly low clear clearly nice nicely time timed exact exactly precisely sync steady steadily keep continuous continuously nonstop non forever loop repeat repeating be me my us you do make just only also so");
const LETS = /\b(?:please|let's|lets|let us|can (?:we|you)|could (?:we|you)|start|begin|now|ready)\b/;
/** "I want box breathing", or "can you …" with how it should be counted: an order too, unless they want to hear about it. */
const WANT = /\b(?:i|we) (?:really |just )?(?:want|need|could use|would (?:like|love))\b|(?:^|\b(?:and|but|just) )(?:want|need)\b|\b(?:i'd|we'd) (?:like|love)\b|\b(?:can|could|will) you\b.*\b(?:rounds?|minutes?|counted|counting|timing|out loud|aloud)\b/;
const LEARN = /\b(?:know|learn|hear|read|understand|talk|ask|share|teach|recommend|about|part of|to be)\b/;
/** Not now. Looked for after the name of it: "a meeting in ten minutes, can we do box breathing?" is now. */
const AT_A_TIME = String.raw`(?:later(?: on)?|tonight|tomorrow(?: \w+)?|this (?:evening|afternoon|weekend)|next (?:week|time|month)|some ?day|one day|when (?:i get (?:home|back|there|up|to)|i wake|i go|(?:i am|i'm) (?:home|back|there|done|finished|awake|free|in bed))(?: \w+)?|(?:at )?\d+ (?:am|pm|o'clock)|every (?:day|morning|night|evening|week|\w+day)|on (?:mon|tues|wednes|thurs|fri|satur|sun)days?|` +
  String.raw`in (?:an hour|a (?:bit|while)|\d+ (?:minutes?|hours?))|after (?:my|the|this|that|work|lunch|dinner|breakfast|school|class|practice)(?: \w+)?)`;
const LATER = new RegExp(String.raw`\b${AT_A_TIME}(?: |$)`);
/** …or before it, as a word of its own: "later, guide me through box breathing", "tonight guide me through …". */
const LATER_FIRST = new RegExp(FIRST + String.raw`(?:but |maybe |not now )*${AT_A_TIME} ?(?:$|(?:please |can you |could you |let's |i want to )*(?:guide|lead|walk|take|coach|do|start|count)\b)`);

// ── Is it an order? ─────────────────────────────────────────────────────────
// "Rename this board to box breathing please" names it too. An order has its verb right before the name, and only everyday words
// around it. Whatever else names it is for the AI that answers to understand (BEAT_MAYBE): better a second later than a count
// over somebody's work.
/** Between the verb and the name: "guide me through [four slow rounds of] box breathing". */
const SOME = String.raw`(?:(?:a|an|the|some|one|another|that|this|my|our|your|few|couple|of|\d+(?:\.\d+)?|rounds?|minutes?|mins?|seconds?|sets?|cycles?|times?|session|exercise|quick|short|little|bit|nice|good|great|slow|slowly|gentle|calm|calming|long|full|more|` +
  String.raw`basic|simple|proper|guided|perfect|real|classic|normal|regular|usual|relaxing|deep|timed|counted|spoken|voice|audio|out loud|ongoing|on going|continuous|non ?stop|endless|easy|just|again|now|please|round|whole|first|daily|something|anything|like|maybe|perhaps|and|then) )*$`;
const DOING = String.raw`(?:do|doing|restart|count|pace|time|coach|try|trying|start|starting|begin|beginning|practi[cs]e|practi[cs]ing|continue|resume|play|lead|guide|give (?:me|us)|go through|(?:start|begin|go on|continue|(?:calm|slow|settle|wind) down|relax|unwind|focus|settle|fall asleep|sleep) with)`;
const WHOM = String.raw`(?:me|us|him|her|them|everyone|everybody|(?:my|our|the) \w+)(?: (?:and|with) (?:(?:my|our|the) )?\w+)*`;
/** "Guide me through", wherever it stands, but not "she can guide me through". */
const LED = new RegExp(String.raw`(?:^|\byou (?:\w+ )?to |\buse (?:your|the) \w+ to |(?:^| )(?!(?:he|she|it|they|that|which|who|to|will|would|can|could|should|must|may|might|does|did|don't|not) )\S+ )(?:guide|lead|walk|take|coach|talk|run|bring|count|pace|help) ${WHOM} ` +
  String.raw`(?:(?:through|thru|in|into|with|to|do|doing|by|start|try|practi[cs]e) )*${SOME}`);
/** "Can you do", "let's try", "please start", wherever it stands; or the order begins with the verb. */
const ASKED = new RegExp(String.raw`(?:${FIRST}(?:(?:please|now|just|then|quick|quickly|first|also|maybe|go ahead|i'm ready|ready) )*|\b(?:(?:can|could|will|would|won't|shall|how about) (?:you|we)|let's|lets|let us|please|(?:want|need|like|love|dying|keen|hoping|ready|time) (?:you )?to) (?:(?:please|just|maybe|now|all|both|help me|help us|to) )*|\bhelp (?:me|us) (?:to )?)${DOING} ${SOME}`);
/** "What's box breathing? Can you do it with me?": named in one piece, ordered in the next. */
const ORDER_IT = new RegExp(String.raw`(?:^|\byou (?:\w+ )?to |(?:^| )(?!(?:he|she|it|they|that|which|who|to|will|would|can|could|should|must|may|might|does|did|don't|not) )\S+ )(?:guide|lead|walk|take|coach|talk) (?:me|us) through (?:it|that|this|one|some|a round|a session)\b|` +
  String.raw`\b(?:do|try|start|practi[cs]e) (?:it|that|this|one|some|a round|a session)\b.{0,24}\b(?:with me|with us|together|now|for me|please)\b|\blet's (?:do|try|start) (?:it|that|this|one|some)\b`);
/** Softer: "I need", "time for", "how about", or the name and nothing before it. Then every word of it has to be an everyday one. */
const WISHED = new RegExp(String.raw`(?:^|\b(?:want|need|like|love|(?:ready|time|up|mood|here|go) for|please|now|let's|lets|let us|how about|what about|maybe|ready|ok|okay|yes|so|could use|push) )${SOME}`);
/** What can follow the name in an order. "Box breathing cushions" are for sale. */
const AFTER_NAME = new Set("exercises sessions techniques drills quickly with for while real super all when whenever until till before after because since so and or if as at in on to from of me us together once twice today timer counter metronome guide meditation bro mate buddy friend honey dude man bee thanks thank like instead first right really maybe during i i'm i've we my it's".split(" "));
const LED_NUMBERS = /\b(?:guide|lead|walk|coach) (?:me|us)\b|\b(?:4 7 8|478|4 4 4 4)\b.{0,12}\b(?:with me|with us|together)\b/;
interface Named { pattern?: (typeof PATTERNS)[number]; from: number; to: number }
/** Where a sentence names it. `near`: it is about breathing already, so "4-7-8" needs no other word. */
function nameIn(t: string, near = false): Named | null {
  for (const pattern of PATTERNS) {
    const m = pattern.is.exec(t) ?? (pattern.numbers && (near || SAYS_BREATH.test(t) || LED_NUMBERS.test(t)) ? pattern.numbers.exec(t) : null);
    if (m) return { pattern, from: m.index, to: m.index + m[0].length };
  }
  const m = EXERCISE.exec(t);
  return m && { from: m.index, to: m.index + m[0].length };
}
/** Is every word of it an everyday one? "I had a rough day" and "I'm dying to try it" are. */
const everydayAll = (t: string): boolean => t.replace(BAD_DAY, "day").replace(/\b(?:sick (?:and tired )?of|sick and tired|dying to)\b/g, " ").split(" ").every((w) => !w || w === "?" || everyday(w));
function ordered(t: string, near: boolean): boolean {
  const n = nameIn(t, near);
  if (!n) return ANY_BREATHING.test(t) || (!!spelledOut(t) && (LEAD_US.test(t) || everydayAll(t)));
  const before = t.slice(0, n.from), next = t.slice(n.to).trim().split(" ")[0]!;
  if (next && next !== "?" && !AFTER_NAME.has(next) && !onlyNamed(next) && !onlyAgain(next)) return false;
  if (LED.test(before)) return true;
  const after = t.slice(n.to), withThem = /\b(?:with (?:me|us)|together)\b/.test(after);
  if (withThem && everydayAll(before) && new RegExp(String.raw`\b${DOING} ${SOME}`).test(before)) return true;
  // "Ready for box breathing to go live?"
  return (ASKED.test(before) || WISHED.test(before)) && everydayAll(t) && !/^ to (?:go|be|get|have|the|my|our|a)\b/.test(after);
}

const STOP_TALK = /\b(?:don't|do not|stop|without|no more|no|not|instead of) (?:the |doing |do |counting |any )*(?:box|breath|count)/;

function partsOf(list: Array<[string, number]>): string[][] {
  return list.map(([say, counts]) => [say, ...Array.from({ length: counts - 1 }, (_, i) => numberWord(i + 2))]);
}
const COUNTING = "Counting", TOGETHER = "Breathing together";
const secondsOf = (parts: string[][], beat: number): number => parts.reduce((n, p) => n + p.length, 0) * beat;

/** "in for 4, hold for 4, out for 6, hold for 2": the pattern they spell out themselves. */
function spelledOut(t: string): Array<[string, number]> | null {
  const out: Array<[string, number]> = [];
  const re = /\b(breathe in|breath in|inhale|in|hold(?: it| your breath)?|pause|breathe out|breath out|exhale|out)\b(?: (?:for|to|a|the|count|counts|of|slowly|deeply|through|your|nose|mouth|and|then|again)){0,6} (\d+)\b/g;
  for (const m of t.matchAll(re)) {
    const n = Number(m[2]);
    if (n < 1 || n > MOST_COUNTS) return null;
    // "Take the dog in for 5 minutes and out for 10": no breath is that long.
    if (/^ (?:minutes?|mins?|hours?|hrs?|days?|nights?|weeks?|months?|years?|people|persons?|guests?|dollars?|percent|am|pm|o'clock|miles?|km|feet|times)\b/.test(t.slice(m.index + m[0].length))) return null;
    const say = /hold|pause/.test(m[1]!) ? "hold" : /out|exhale/.test(m[1]!) ? "out" : "in";
    // Said again from the top ("… and then in for 4 again"): one round is what comes before.
    if ((out.length > 1 && say === out[0]![0]) || out.length === MOST_PARTS) break;
    out.push([say, n]);
  }
  const has = (w: string) => out.some(([s]) => s === w);
  return out.length >= 2 && has("in") && has("out") ? out : null;
}

/** Rounds, null for no end, or `usual` when they say nothing about it. */
function howLong<T>(t: string, parts: string[][], beat: number, usual: T): number | null | T {
  const most = Math.max(1, Math.floor(LONGEST_SECONDS / secondsOf(parts, beat)));
  if (/\b(?:until|till|til) i (?:say|tell)|\bkeep (?:going|it going)\b|\bnon ?stop\b|\bcontinuous(?:ly)?\b|\bongoing\b|\bon going\b|\bforever\b/.test(t)) return null;
  const n = t.match(/(\bat least |\bminimum (?:of )?|\bor more\b)?(?:\b)(\d+)( or more)? (?:full |complete |more |whole )?(?:rounds?|times|cycles?|sets?|reps?|breaths|boxes)\b/);
  // "At least four rounds" has no end in it: it goes on, and four is no reason to stop.
  if (n) return n[1] || n[3] ? null : Math.min(most, Math.max(1, Number(n[2])));
  const one = t.match(/\b(?:a|1|just 1|one) (?:single |quick |full )?round\b/);
  if (one) return 1;
  const m = t.match(/\bfor (?:about |around )?(?:(\d+)|a|half a|a couple of|a few) (minutes?|mins?)\b/);
  if (m) {
    const minutes = m[1] ? Number(m[1]) : /half/.test(m[0]) ? 0.5 : /couple/.test(m[0]) ? 2 : /few/.test(m[0]) ? 3 : 1;
    return Math.min(most, Math.max(1, Math.round((minutes * 60) / secondsOf(parts, beat))));
  }
  return usual;
}

/** Seconds a count: a second, unless they ask for slower or faster. */
function howFast(t: string, usual = 1): number {
  const s = t.match(/\b(\d+(?:\.\d+)?|half a|a half) seconds? (?:per|a|for each|for every|between) (?:count|beat|number|each)/);
  if (s) return clampBeat(/half/.test(s[1]!) ? 0.5 : Number(s[1]));
  if (/\b(?:slow(?:ly|er)?|gentle|gently)\b/.test(t)) return usual * 1.25;
  if (/\b(?:fast(?:er)?|quick(?:er)?)\b/.test(t)) return usual * 0.8;
  return usual;
}
const clampBeat = (b: number): number => Math.min(SLOWEST, Math.max(FASTEST, b));

/** "five seconds each", "count to six on every side": the same number for every part. */
function everyPart(t: string): number | null {
  const m = t.match(/\b(\d+) (?:seconds?|counts?|beats?)(?: (?:each|on|per|a|for|every|instead|long|side|part|phase|please|now|thanks)\b|$)/) ??
    t.match(/\b(?:make it|do it|go(?: up| down)? to|change (?:it )?to|try|use|counts? (?:of|to)|up to|down to) (\d+)(?: (?:seconds?|counts?|instead|now|each|please|on|per|a|every|for)\b|$)/);
  const n = m ? Number(m[1]) : 0;
  return n >= 2 && n <= MOST_COUNTS ? n : null;
}

const READY = "Ready? Here we go.", ENDING = "And breathe normally. Well done.";
// Short on purpose: what they asked for is the count. Breathing out first is how every guide begins.
const leadFor = (name: string): string => (name === COUNTING ? READY : `${name}. Breathe all the way out.`);

function breathing(name: string, list: Array<[string, number]>, t: string, rounds: number | null, beat = 1): BeatPlan {
  const parts = partsOf(list), pace = clampBeat(howFast(t, beat));
  return {
    kind: "breathing", name, beat: pace, parts, rounds: howLong(t, parts, pace, rounds),
    lead: leadFor(name),
    end: ENDING,
  };
}

/**
 * "Count to ten", "can you count down from twenty with me?": an order. "Why do kids count to ten?", "how do I count to ten in
 * Japanese?" and "I count to ten when I'm angry" are something to talk about.
 */
const COUNT_ORDER = new RegExp(FIRST + String.raw`(?:(?:please|now|just|first|maybe|also|again|quick|quickly|slowly|i'm ready|go ahead|can you|could you|would you|will you|won't you|mind|can we|could we|shall we|let's|lets|let us|help me|help us|to|by|` +
  String.raw`(?:i|we) (?:really |just )?(?:want|need) (?:you )?to|(?:i|we) (?:would|want to|need to)|(?:i'd|we'd|i would|we would) (?:like|love) (?:for )?(?:you )?to|start|begin|try|do|keep|me|us) )*count(?:ing)?\b`);
/** A way of counting that the clock doesn't have: another language, by twos, like a pirate. */
const COUNT_ELSE = new RegExp(String.raw`\b(?:in|en|to) (?:\w+ )?(?:languages?|accents?|voices?|french|spanish|german|japanese|chinese|mandarin|cantonese|korean|italian|portuguese|russian|ukrainian|polish|czech|slovak|dutch|flemish|swedish|norwegian|danish|finnish|icelandic|greek|turkish|arabic|` +
  String.raw`hebrew|hindi|urdu|punjabi|bengali|tamil|telugu|gujarati|marathi|nepali|persian|farsi|pashto|vietnamese|thai|lao|khmer|malay|indonesian|tagalog|filipino|swahili|zulu|xhosa|yoruba|igbo|hausa|somali|amharic|latin|irish|gaelic|welsh|scottish|cree|ojibwe|navajo|hawaiian|maori|samoan|` +
  String.raw`hungarian|romanian|bulgarian|serbian|croatian|bosnian|slovenian|albanian|lithuanian|latvian|estonian|georgian|armenian|mongolian|tibetan|basque|catalan|esperanto|klingon|elvish|binary|hex|hexadecimal|octal|decimal|roman numerals?|morse(?: code)?|sign language|asl)\b|` +
  String.raw`\b(?:by|in) (?:\d+'?s|twos|threes|fours|fives|sixes|sevens|eights|nines|tens|evens|odds|halves|steps)\b|\bby \d+\b|\b(?:odd|even|prime) (?:numbers?|ones)\b|\b(?:skip\w*|except|every (?:other|2|3|second|third)|multiples?|sheep|whisper\w*|shout\w*|yell\w*|sing(?:ing)?|rap(?:ping)?|spell\w*|funny|silly|accent)\b|` +
  String.raw`\blike an? \w+|\bhow (?:good|bad|well|many|much|often|long|far|big)\b`);
function counting(t: string): BeatPlan | null {
  // "Count me down from 10", "count to twenty with me", "count out 30 seconds". Never "count the words" or "count on me".
  const m = /\bcount(?:ing)?\b(?: (?:me|with me|for me|us|out|loud|aloud|slowly|quickly|up|down|back|backwards?|off|it|a|the|please|numbers?|seconds?))*(?: (from) (\d+)(?: (?:down |up )?to (\d+))?| (?:to|till|until|up to) (\d+)| (\d+) seconds?\b)/.exec(t);
  // "Count to three, then tell me a joke" is more than a count.
  if (!m || /\bthen\b/.test(t)) return null;
  const downward = /\bcount(?:ing)?\b.{0,24}\b(?:down|backwards?)\b/.test(t);
  let from = m[1] ? Number(m[2]) : downward ? Number(m[4] ?? m[5]) : 1;
  let to = m[1] ? (m[3] !== undefined ? Number(m[3]) : downward ? 1 : NaN) : downward ? 1 : Number(m[4] ?? m[5]);
  if (/\bto (?:0|zero)\b/.test(t) && downward) to = 1;
  if (![from, to].every((n) => Number.isInteger(n) && n >= 1 && n <= HIGHEST) || from === to) return null;
  if (downward && from < to) [from, to] = [to, from];
  const words: string[] = [];
  for (let n = from; from < to ? n <= to : n >= to; n += from < to ? 1 : -1) words.push(numberWord(n));
  // Fives are one breath of the voice each, so a long count sounds like a person's.
  const parts: string[][] = [];
  for (let i = 0; i < words.length; i += 5) parts.push(words.slice(i, i + 5));
  const beat = clampBeat(howFast(t)), often = /\btwice\b/.test(t) ? 2 : Number(/\b(\d+) times\b/.exec(t)?.[1] ?? 1);
  return { kind: "count", name: COUNTING, beat, parts, rounds: Math.max(1, Math.min(often, Math.floor(LONGEST_SECONDS / secondsOf(parts, beat)))), lead: READY, end: "" };
}

/** The same once more: one of these phrases, and no word in the sentence that is about anything else. */
const AGAIN = /\b(?:again|1 more(?: time| round)?|once more|another (?:1|round|go|time)|from the (?:top|start|beginning)|keep going|go on|continue|carry on|resume|restart|start over|\d+ more|more rounds?)\b/;
const onlyAgain = onlyWords("ok okay yes yeah yep sure please thanks can could we you i want to would like let's lets let us and now hey beezilla just do go going start run try that it this the a box " +
  "count counting but with for in out hold slow slower slowly fast faster quick quicker bit little at round rounds counts second seconds minute minutes each exercise session time times make me " +
  "together again once more another from top beginning keep on continue carry resume restart over same thing as before last ?");

/** Other counts, another speed or another length for a plan, as far as the words say so. */
function adjusted(t: string, before: BeatPlan, beatNow = before.beat): BeatPlan {
  const same = everyPart(t), parts = partsOf(spelledOut(t) ?? before.parts.map((p): [string, number] => [p[0]!, same ?? p.length]));
  const beat = clampBeat(howFast(t, beatNow));
  return { ...before, beat, parts, rounds: howLong(t, parts, beat, before.rounds) };
}
/** They ask for the pattern that is on, or was a moment ago, to be different or to come again. `all`: everything they said, for how long. */
function changed(t: string, now: BeatNow, all = t): BeatPlan | null {
  const before = now.plan;
  if (t.split(" ").length > 14) return null;
  const again = !now.on && AGAIN.test(t) && onlyAgain(t), lead = before.lead || leadFor(before.name);
  if (before.kind === "count") return again ? { ...before, beat: clampBeat(howFast(t, before.beat)), lead } : null;
  if (again) return { ...adjusted(t, before, now.beat), lead };
  if (!now.on || !(everyPart(t) || spelledOut(t))) return null;
  const plan = { ...adjusted(t, before, now.beat), lead: "" }, long = howLong(all, plan.parts, plan.beat, undefined);
  return long === undefined ? { ...plan, keep: true } : { ...plan, rounds: long };
}

/** `said`: the pieces of it (`t` is all of it), because an order to count begins one. `sure`: BeeZilla's own words, and they said yes. */
function planFor(t: string, now: BeatNow | null, sure = false, said = [t]): BeatPlan | null {
  if (t.split(" ").length > 60) return null;
  if (now) {
    const c = changed(t, now);
    if (c) return c;
  }
  const made = (MADE.test(t) || TOLD.test(t)) && !/\b(?:guide|lead|walk|coach) (?:me|us)\b/.test(t);
  if (STOP_TALK.test(t)) return null;
  const count = made ? null : counting(t);
  if (count && !new RegExp(BREATHING).test(t)) return sure || (said.some((p) => COUNT_ORDER.test(p) && everydayAll(p) && !!counting(p)) && !COUNT_ELSE.test(t)) ? count : null;
  const own = spelledOut(t);
  const near = sure || !!now?.on, pattern = nameIn(t, near)?.pattern;
  const named = !!pattern || ANY_BREATHING.test(t);
  if (!named && !(own && (LEAD.test(t) || SAYS_BREATH.test(t)))) return null;
  if (made) return null;
  if (!sure) {
    if (QUESTION.test(t) && !LEAD_US.test(t)) return null;
    if (TALK.test(t) && !LEAD_US.test(t) && !LETS.test(t) && !onlyNamed(t)) return null;
    // The name alone is an order ("box breathing, four rounds"); in any other sentence somebody has to be asked to do it.
    if (!LEAD.test(t) && !own && !onlyNamed(t) && !(WANT.test(t) && !LEARN.test(t))) return null;
    if (![t, ...said].some((p) => ordered(p, near) || (!isNamed(p) && ORDER_IT.test(p)))) return null;
  }
  const base = pattern ?? PATTERNS[0]!;
  const every = everyPart(t);
  const list: Array<[string, number]> = own ?? base.parts.map(([say, n]) => [say, every && base === PATTERNS[0] ? every : n]);
  return breathing(own && !pattern ? TOGETHER : base.name, list, t, base.rounds ?? null, base.beat);
}

/** "Shall I lead you through box breathing?" "Yes please." It asked, and they said yes. */
const YES = /^(?:(?:oh |um |uh |well |okay |ok )*)(?:yes|yeah|yep|yup|sure|ok|okay|please|please do|go ahead|let's do (?:it|that)|let's go|do it|sounds good|absolutely|definitely|of course|i'd like that|i would|ready|i'm ready|start|go)\b/;
const YES_BUT = /\b(?:not (?:now|yet|today)|later|tomorrow|tonight|what|why (?!not\b)|how (?!about)|(?<!tell me )when|where|who|which|tell (?!me when)|explain|first|in a (?:bit|minute|moment|second)|wait|don't)\b/;
const OFFER = /(?:shall|should|can|could|may) (?:i|we)\b|would you like|do you want|want (?:me )?to|let's|ready to|how about|we (?:can|could)|i (?:can|could)/;
const DO_IT = /\b(?:try|do|start|begin|lead|guide|walk|give) (?:it|that|one|this|you|us|some|a (?:round|few))\b|\btogether\b|\bwith (?:me|you)\b/;
/** A yes, and at most how they want the breathing. */
const onlyYes = (t: string): boolean => t.replace(/\btell me when(?: it's| it is| we're| you're| to)? \w+/g, " ").split(" ").every((w) => !w || onlyNamed(w) || onlyAgain(w) || YES_WORDS.has(w) || EVERYDAY.has(w) || ORDERS.has(w));
const YES_WORDS = new Set("please yes yeah yep yup sure ahead sounds absolutely definitely course ready change instead really helpful helps helping idea that's perfect awesome nice wonderful amazing lovely cool alright totally thank thanks will may if why".split(" "));
const isNamed = (t: string): boolean => !!nameIn(t) || ANY_BREATHING.test(t);

function accepted(t: string, lastReply: string): BeatPlan | null {
  if (!YES.test(t) || YES_BUT.test(t) || t.split(" ").length > 14) return null;
  // The offer is one of the last things it said, and no other question came after it.
  const said = String(lastReply).split(/(?<=[.!?])\s+|\n+/).filter((s) => s.trim()).slice(-5);
  for (let i = said.length - 1; i >= 0; i--) {
    let offer = plain(said[i]!);
    if (OFFER.test(offer)) {
      // "Box breathing can help. Shall we try it?"
      if (!isNamed(offer) && DO_IT.test(offer) && i > 0) offer = plain(`${said[i - 1]} ${said[i]}`);
      const plan = planFor(offer, null, true);
      if (plan) return (!!nameIn(t, true)?.pattern && planFor(t, null, true)) || (plan.kind === "count" ? plan : adjusted(t, plan));
    }
    if (/\?["'”’)]*\s*$/.test(said[i]!)) return null;
  }
  return null;
}

// ── Something else in the same breath ───────────────────────────────────────
const pieces = (message: string): string[] => String(message).split(/[.!?;,\n]+|:\s|\s(?:and then|then|after that|afterwards|also|and|but)\s/i).map(plain).filter(Boolean);
const ABOUT_IT = /\b(?:breath\w*|inhale|exhale|hold(?:ing|s)?|rounds?|counts?|counting|seconds?|minutes?|pace|beat|timing|tempo|loud|slow\w*|fast\w*|rhythm|numbers?)\b/;
const ELSE_ASKED = new RegExp(FIRST + String.raw`(?:what|what's|whats|why(?! not\b)|who|when (?!i\b|i'm\b)|where|which|how (?!about)|is (?!(?:that|it|this) (?:ok|okay|fine|alright|all right|possible))|are|does|did|do you|have you|should|tell me (?!when\b|to\b)|explain|describe|define)\b`);
const ELSE_DONE = new RegExp(FIRST + String.raw`(?:(?:can|could|will|would) (?:you|we) |please |i (?:want|need) (?:you )?to |i'd like (?:you )?to )*` +
  String.raw`(?:show|give|send|write|draft|email|text|call|message|remind|play|sing|make (?!it\b|sure\b)|create|build|draw|design|find|search|look|google|open|close|check|read|translate|book|order|buy|schedule|add|remove|delete|save|turn|set|post|share|print|summari[sz]e|calculate|compare|recommend|suggest|put|list|plan|research|update|fix|record|rename|change|move|copy|duplicate|mark|name|label|paste|upload|download|export|import|attach|tag|assign|invite|reply|forward|archive|pin|sort|filter|merge|split|crop|resize|rewrite|edit|shorten|expand|convert)\b`);

/** What a message asks for, and whether it asks for something else as well. */
function reading(message: string, opts: { now?: BeatNow | null; lastReply?: string }): { plan: BeatPlan; also: boolean } | null {
  // Nobody asks to be paced in a letter, and a pasted book must not cost a second of reading.
  if (!message || message.length > 800) return null;
  const t = plain(message), now = opts.now ?? null;
  if (!t || UNWELL.test(t) || DESPAIR.test(t)) return null;
  const all = pieces(message);
  // Not to be read in the whole of it? Then in the piece that asks for it: "write me a poem, then guide me through …".
  const making = all.some((p) => MADE.test(p) && !ABOUT_ME.test(p)), bare = (p: string): boolean => onlyNamed(p) && all.every((q) => ABOUT_ME.test(q) || onlyNamed(q));
  const orders = (p: string, i: number): boolean => LEAD_US.test(p) || !i || (!making && (LETS.test(p) || LEAD.test(p) || bare(p)));
  const one = all.map((p, i) => (now?.on ? changed(p, now, t) : isNamed(p) && orders(p, i) ? planFor(p, now) : null)).find(Boolean);
  const asked = planFor(t, now, false, all) ?? one, plan = asked ?? accepted(t, opts.lastReply ?? "");
  if (!plan) return null;
  if (all.some((p) => (LATER_FIRST.test(p) || LATER.test(p.slice(nameIn(p)?.from ?? p.length))) && !/\bnow\b/.test(p))) return null;
  // The name alone is an order only when it comes first: "make a video. Box breathing, four rounds" is about the video.
  const asks = (p: string, i: number): boolean => LEAD_US.test(p) || ((!!now?.on || !i || LETS.test(p) || LEAD.test(p)) && !!planFor(p, now));
  const rest = all.filter((p, i) => !asks(p, i));
  if (!now?.on && SCARED.test(t)) return { plan, also: true };
  // "Yes, with a joke at the end": something in the yes that isn't about the breathing.
  if (!asked && !all.every((p) => ABOUT_ME.test(p) || onlyYes(p))) return { plan, also: true };
  if (!rest.some((p) => ELSE_ASKED.test(p) || (ELSE_DONE.test(p) && !ABOUT_IT.test(p)))) return { plan, also: false };
  // "What can I do, maybe box breathing?" is a question: only when a piece of it asks to be led is it both.
  return rest.length < all.length && plan.kind === "breathing" ? { plan, also: true } : null;
}

/**
 * The plan a message asks for, or null when it asks for none. `now`: the session that is on or has just
 * ended; `lastReply`: what BeeZilla said before this, for a yes to its own offer.
 */
export function beatAsk(message: string, opts: { now?: BeatNow | null; lastReply?: string } = {}): BeatPlan | null {
  const r = reading(message, opts);
  return r && !r.also ? r.plan : null;
}
/** A word in it that isn't an everyday one, or a sign made of such words. */
const strange = (message: string): boolean =>
  message.length > 800 || NOT_RIGHT.test(plain(message)) || FEELS_ELSE.test(plain(message)) || !everydayAll(plain(message));
const everyday = (w: string): boolean => EVERYDAY.has(w) || ORDERS.has(w) || YES_WORDS.has(w) || HARMLESS.has(w) || onlyNamed(w) || onlyAgain(w);
// What people say about themselves when they want box breathing, and mean nothing more by it.
const VERY = String.raw`(?:(?:so|very|both|really|quite|just|a|an|the|bit|little|kind|of|pretty|too|all|super|still|always|also|already|feeling|getting|been|being|now|today|tonight|right|again|here|more|such|always|and|or|my|our|this|that|some|few|couple|half|\d+|new|next|big|important|long|hard|rough|tough|bad|awful|terrible|horrible|crazy|busy|quick|with|for|about|at|in|on|to|from|before|after) )*`;
const STATE = String.raw`(?:stress\w*|anxi\w*|nerv\w*|tens\w*|overwhelmed|tired(?! of)|exhausted|worr\w*|upset|angry|mad|sad|lonely|restless|wired|bored|busy|distracted|frustrated|annoyed|irritated|great|good|fine|ok|okay|better|calm\w*|relax\w*|ready|happy|excited|awake|curious|beginner|new|free|home|back|late|lying|sitting|working|lost for words)`;
const THING = String.raw`(?:minutes?|mins?|seconds?|hours?|meetings?|call|exams?|tests?|interview|flight|presentation|speech|class|school|deadline|days?|night|week|morning|evening|tomorrow|work|office|desk|couch|bed|bedtime|home|job|boss|kids?|son|daughter|wife|husband|mom|mum|dad|partner|family|sister|brother|friends?|break|rest|pause|moment|sleep|focus|peace|quiet|time|sleep|lunch|dinner)`;
const MORE_OF_IT = String.raw`(?: (?:right|now|today|tonight|really|lately|again|here|please|${STATE}|${THING}|so|very|and|or|at|in|on|to|from|with|for|about|before|after|my|the|a|an|it|this|that|our|all|again|long|me|us|too|because|of|\d+|over|done|down|yelled|again|everyone|tomorrow's|today's))*`;
const PLAIN_REMARK = new RegExp(FIRST + String.raw`(?:(?:(?:because|cause|since|as|when|while|if) )?(?:` +
  String.raw`(?:i'm|i am|we're|we are|(?:i|we) (?:feel|felt|was|were|get|got)|feeling|(?:i've|we've) been|it's|it is|it was|it's been|this is|this was|today (?:is|was|has been)|tomorrow is|that's) ${VERY}(?:${STATE}|${THING})|(?:it's been|today (?:is|was|has been)|(?:my |the )?(?:day|week|night|morning) (?:is|was|has been)) ${VERY}(?:hard|rough|tough|bad|awful|terrible|horrible|crazy|long|a lot)|` +
  String.raw`(?:i|we) (?:have|had|need|want|got|could use|would like|would love|need to|want to|have to|try to)(?: ${VERY}(?:${THING}|${STATE}|calm down|unwind|settle down|go to (?:sleep|bed|work|school)|breathe|slow down|think|focus|fall asleep|sleep))|(?:i'd|we'd|i've|we've) (?:like|love|had|got) ${VERY}(?:${THING}|${STATE})|` +
  String.raw`(?:i|we) feel like (?:i|we) (?:need|want|could use) ${VERY}(?:${THING}|${STATE})|(?:i|we) (?:don't|do not) feel ${VERY}(?:good|great|ready|(?:well )?rested|(?:well )?prepared|calm|awake)|(?:i'm|i am|we're) not ${VERY}(?:good|great|ready|(?:well )?rested|(?:well )?prepared|awake|calm|relaxed|happy|excited)|` +
  String.raw`(?:(?:i|we) )?(?:can't|cannot|couldn't) (?:(?:really|quite|even|seem to|get to|go to|fall|back to|just|still|stop) )*(?:sleep|relax|focus|concentrate|calm down|settle|unwind|wait|asleep|rest|thinking|worrying|think(?: straight)?)|` +
  String.raw`my (?:boss|day|night|week|morning|job|work|kids?|son|daughter|wife|husband|mom|mum|dad|partner|meeting|exam|test|interview|flight|presentation|speech|class|mind|nerves|phone|head is (?:so |too |very )?full)(?: \w+){0,6}` +
  String.raw`)${MORE_OF_IT})$`);
/** Nothing in this piece but a yes, a greeting, how the count should be, or the rest of a plain remark ("… and tired", "at my desk"). */
const BARE = new RegExp(FIRST + String.raw`${VERY}(?:${STATE}|${THING})${MORE_OF_IT}$`);
const ABOUT_THE_NAME = new RegExp(FIRST + String.raw`(?:(?:can|could) you )?(?:tell me|explain|show me|what|what's|how|why|do you know|i want to know)(?: (?:me|what|how|why|is|does|do|you|to|it|the|a|about|and|works?))*$`);
const SUBJECT = /\b(?:i|i'm|i am|i've|i'd|i'll|my|we|we're|we've|we'd|we'll|it|it's|this|that|that's|everything|everybody|everyone|nothing|nobody|no one|someone|something|there|there's|life)\b/;
const I_SAY = /^(?:(?:please|just|and|to|go|going|until|when|as|soon|stop) )*(?:i|we) (?:say|tell you|ask you)(?: (?:to|you|it|so|stop|enough|done|that|this|is|it's|please))*$/;
const GREETING = new RegExp(`${FIRST}$`);
const noRemark = (p: string): boolean => GREETING.test(`${p} `) || BARE.test(p) || ABOUT_THE_NAME.test(p) || I_SAY.test(p) || (!SUBJECT.test(p) && p.split(" ").every((w) => YES_WORDS.has(w) || ORDERS.has(w) || onlyNamed(w)));
const ORDER_IN_IT = new RegExp(String.raw`(?:^| )(?:(?:please|now|just|then|and|so|also|maybe|ok|okay) )*(?:(?:(?:i|we) (?:really |just )?(?:want|need|would like|would love|could use)|(?:i'd|we'd) (?:like|love)) (?:for )?(?:you )?(?:to )?(?=(?:do|try|start|breathe|be guided|practi[cs]e|count|guide|lead|walk|box|square|breath\w*|(?:\w+ ){1,4}(?:box|square|breath\w*|count\w*|rounds?|session|exercise))(?: |$))|(?:(?:can|could|will|would|won't|shall|how about|what about) (?:you|we|i)|let's|lets|let us|help (?:me|us)|guide|lead|walk|take|coach|talk (?:me|us)|do|try|start|begin|continue|restart|resume|give (?:me|us)|time for|ready for|in the mood for|count|counting|box|square|tactical|triangle|coherent|even|equal|breathe|breath\w*|4 7 8|478|pace|play|perfect|ongoing|guided|voice|quick|slow|some|another|1 more|again)(?: |$))`);
/** Every remark in it is a plain one: "I'm so stressed", "my boss yelled at me". "I just want it all to stop" isn't. */
function plainRemarks(message: string): boolean {
  return String(message).split(/[.!?;,\n]+|:\s|\s(?:and then|then|and|but|because|cause|since|while|until|when|so that)\s/i).map(plain).filter(Boolean).every((p) => {
    const order = ORDER_IN_IT.exec(p), before = order ? p.slice(0, order.index).trim() : p;
    // What comes after the order in the same breath, from the next "I" on.
    const after = order ? /(?: |^)((?:i|i'm|i've|i'd|we're|my (?!breath)|it's|everything|nothing|nobody) .+)$/.exec(p.slice(order.index + order[0].length)) : null;
    const fine = (q: string): boolean => !q || !!spelledOut(q) || PLAIN_REMARK.test(q) || noRemark(q) || SCARED.test(q);
    return fine(before) && (!after || fine(after[1]!));
  });
}
/**
 * Is there anything in it that box breathing might not be right for? "My lips are blue", "I'm driving", "I just want it all to stop",
 * but also "I'm on the bus". No list tells these apart, so an AI is asked before a count starts (beatCare.ts), which takes half a second.
 */
export const beatDoubt = (message: string): boolean => strange(message) || !plainRemarks(message);
/** "I had a rough day", "my day was awful": everyday. "I feel rough" isn't. */
const BAD_DAY = /\b(?:hard|rough|tough|bad|awful|terrible|horrible|crazy) (?:days?|night|week|morning|evening|month|year|time)\b|\b(?:day|night|week|morning) (?:was|is|has been) (?:\w+ )?(?:hard|rough|tough|bad|awful|terrible|horrible|crazy)\b/g;
/** "I feel" and "I can't", and then none of the things that box breathing is for: "I feel nothing on one side". */
const FEELS_ELSE = new RegExp(String.raw`\b(?:i|we) (?:feel|felt|can't|cannot)(?! (?:(?:so|very|really|quite|just|a|bit|little|kind|of|pretty|too|all|super|always|still|seem|even|get|to|fall|back|go|stop|this|like|i|am|i'm|the|my|more|less|and|at|be|need|want|could|as|if) )*(?:stress\w*|anxi\w*|nerv\w*|tens\w*|overwhelmed|tired|exhausted|worr\w*|upset|angry|mad|sad|lonely|restless|wired|bored|` +
  String.raw`busy|distracted|frustrated|annoyed|irritated|great|good|fine|ok|okay|better|calm\w*|relax\w*|ready|happy|excited|sleep\w*|asleep|focus\w*|concentrate|unwind|wait|settle|rest|break|pause|minute|moment|reset|think\w*|do|breathe|breath|box|believe|tell|decide|about|well|right|rough|terrible|awful|horrible|weird|strange|wrong|bad)\b)`);
/** Made of everyday words, and still a sign: "my body is not right", "I'm so tired of everything". */
const NOT_RIGHT = /\b(?:tired|sick|done) (?:of|with) (?:everything|everyone|everybody|it all|all of (?:it|this)|myself)\b|\b(?:given|giving|give) up\b|\b(?:not|don't|can't|cannot|never|isn't|doesn't|no longer) (?:\w+ ){0,3}(?:feel|feeling|right|well|good|great|okay|ok|fine|normal|myself|alright)\b(?! (?:like|(?:\w+ )?about|(?:\w+ )?rested|(?:\w+ )?prepared|enough|with|to|on)\b)/;
const HARMLESS = new Set(("test tests push pushing pass passes everybody everyone us them him her his she he they who what's what does doing done tell when it's over joke something someone anything nothing maybe also even actually basically literally honestly guess think know hope " +
  "how about big huge small just some quiet peace peaceful rested prepared tomorrow presentation meetings test mind thoughts breathe breath breathing patterns pattern style way kind sort type version technique method classic normal regular usual standard simple easy proper real live aloud loudly quietly counted counts numbers number seconds " +
  "ask asked said say says speak speaking talk talking listen hear music sound screen write written writing them alone everything thing things stuff bit lot really quick while longer shorter next first second third today's moment ease settle ground center centre reset recharge refresh break " +
  "thinking timer counter play english son daughter wife husband mom mum dad partner family sister brother without fall falling stretch stretching wait waiting backwards backward quickly twice hello howdy thanks cheers sorry excuse beautiful sweet buddy friend man dude bro mate dear there where at least most max minimum maximum both sides side each every tense")
  .split(" "));
/** Frightened, and nothing else that is strange: "I'm scared, box breathing please", not "I'm scared, my lips are blue". */
export const onlyScared = (message: string): boolean => scared(message) && !/\bheart\b/i.test(message) && !strange(plain(message).replace(new RegExp(SCARED.source, "g"), " "));
/** Of life, not of work. */
const OF_LIFE = /\bpoint (?:of|in|to)\b|\bwhat(?:'s| is) the (?:use|point)\b|\bwhy (?:bother|even try|go on|me)\b|\bnothing (?:matters|helps|works|left|makes)\b|\b(?:nobody|no one) (?:cares?|loves?|understands?|helps?|likes?|wants|is)\b|\b(?:hopeless|pointless|worthless|meaningless|useless|goodbye|life|dead|death|dying|alone|empty|lost)\b|\bgiv(?:e|ing|en) up\b|\bthe end\b/;
/** Of what they said before, only how they are matters: "I'm pregnant", "what's the point of anything", not "write an email to Bob". */
export const toldOfThem = (message: string): boolean => unwell(message) || atRisk(message) || OF_LIFE.test(plain(message.slice(0, 2000))) || onlyRemarks(message) ||
  (/\b(?:i'm|i am|i feel|i felt|i've|i have|i had|i got|i get|i keep|i took|i just|i can't|i cannot|i don't|i do not|i won't|i never|my (?:\w+ ){1,3}(?:is|are|was|were|hurts?|feels?|looks?|keeps?|won't))\b/.test(plain(message.slice(0, 2000))) && beatDoubt(message));
/** A few words that ask for nothing, and not one of the plain things: "this is pointless", "it's all too much". */
const DO_WITH_IT = new RegExp(FIRST + String.raw`(?:(?:can|could|will|would) you )?(?:make|turn|set|put|keep|use|get|leave|bring|take|show|try) `);
const onlyRemarks = (message: string): boolean => message.length < 120 && beatDoubt(message) && !DO_WITH_IT.test(plain(message)) && !pieces(message).some((p) => ELSE_ASKED.test(p) || ELSE_DONE.test(p) || MADE.test(p) || TOLD.test(p) || LEAD.test(p));
/** A strange word about their body or a medicine: "my lips are blue", not "my coffee is cold". */
const OF_THE_BODY = /\bmy (?:\w+ )?(?:head|face|eyes?|ears?|mouth|back|arms?|hands?|legs?|feet|foot|body)\b|\bi'm (?:so |really |a bit |kind of )?high\b|\b(?:lips?|tongue|throat|neck|chest|heart|lungs?|vision|fingers?|toes?|skin|stomach|belly|blood|pulse|bones?|blue|purple|pale|swollen|swelling|sweat\w*|cold sweat|pains?|hurts?|hurting|sore|ache|aching|cramps?|burning|pills?|tablets?|meds|medication|medicine|dose|drugs?|drunk|drinking|alcohol|allerg\w+|infection|surgery|operation|hospital|doctor|nurse|oxygen|wound|fell|accident|condition|disease|disorder|syndrome)\b/;
/** What speaks against holding the breath by itself, for when nobody can be asked. */
export const speaksAgainst = (message: string): boolean => unwell(message) || atRisk(message) ||
  (OF_LIFE.test(plain(message.slice(0, 2000))) && !pieces(message).some((p) => ELSE_DONE.test(p) || MADE.test(p))) || (toldOfThem(message) && OF_THE_BODY.test(plain(message.slice(0, 2000))));
/** Nobody could be asked: a remark with a strange word in it may mean that something is wrong. A question or a request doesn't. */
export const mayBeUnwell = (message: string): boolean => pieces(message.slice(0, 2000)).some((p) => strange(p) && !ELSE_ASKED.test(p) && !ELSE_DONE.test(p));

/** Asked for together with something else ("tell me what it does, then guide me through it"): that is answered first, and then it starts. */
export function beatAfter(message: string, opts: { now?: BeatNow | null; lastReply?: string } = {}): BeatPlan | null {
  const r = reading(message, opts);
  return r?.also ? r.plan : null;
}

/** They name it, and not in a way that is plainly an order or plainly none: the AI that answers knows which it is (BEAT_MAYBE). */
export function beatMentioned(message: string): boolean {
  if (!message || message.length > 800) return false;
  const t = plain(message);
  return !STOP_TALK.test(t) && !LATER.test(t) && (isNamed(t) || (!!counting(t) && !COUNT_ELSE.test(t)) || !!spelledOut(t));
}

/** BeeZilla said it is starting one ("Let's do box breathing together."): then it has to happen, the way they asked for it. */
export function beatPromised(reply: string, message = ""): BeatPlan | null {
  const raw = String(reply ?? "").trim();
  if (!raw || /\?["'”’)]*$/.test(raw)) return null;
  const t = plain(raw).split(" ").slice(-30).join(" ");
  if (!/\b(?:let's (?:do|start|begin|try|breathe|count)|here we go|i'll (?:guide|lead|count|pace|walk)|we'll (?:do|start|begin)|starting now|follow my (?:voice|count))\b/.test(t)) return null;
  if (!isNamed(t) && (!counting(t) || COUNT_ELSE.test(t))) return null;
  const theirs = message && message.length <= 800 && beatMentioned(message) ? planFor(plain(message), null, true) : null;
  return theirs ?? planFor(t, null, true);
}

/** What stands in the conversation for a session. No count and no number is ever written. `live`: the microphone is open, so they can say it. */
export function beatWritten(plan: BeatPlan, live = true): string {
  if (plan.kind === "count") return `Counting out loud. ${live ? "Say “stop” any time." : "Press Stop to end it."}`;
  // What every careful guide says about holding the breath, in the only place it costs no time.
  return `${plan.name}, out loud. ${live ? "Say “stop”, “slower” or “faster” any time." : "Press Stop to end it."} If you get dizzy, stop and breathe normally.`;
}

/** Where minutes matter, a kind sentence is not enough. */
const EMERGENCY = "With pain in the chest, no air, a drooping face, a numb arm or an overdose they have to call the emergency number (911, 112 or 999) now: say that first.";

/** Told to the AI, spoken or written, when somebody says something that may mean they don't want to live. */
export const DESPAIR_NOTE = "What they say may mean that they don't want to go on living. Leave everything else aside. Answer in two or three warm, plain sentences: you are glad they said it, and they don't have to be alone with it. " +
  "Ask them to call or text 988 now (Canada and the United States; elsewhere their local crisis line or emergency number), or somebody they trust, and ask whether they are safe right now. No exercise, no count, no list, no advice.";
/** Told to the AI, spoken or written, when somebody says that they are not well. */
export const UNWELL_NOTE = `They say that they are not well. Answer that first, kindly and briefly: breathe normally, sit down, get help if it doesn't pass. Offer and count no breathing exercise. ${EMERGENCY}`;

/** Told to the AI that answers when they say something else while it counts, or right after. */
export function beatNote(now: BeatNow | null | undefined): string {
  if (!now) return "";
  const { name } = now.plan;
  const full = `${now.rounds} full round${now.rounds === 1 ? "" : "s"}`, seconds = Math.round(now.seconds);
  return now.on
    ? `YOU ARE LEADING ${name.toUpperCase()} RIGHT NOW. They have finished ${full} and are in round ${now.rounds + 1}, ${seconds} seconds in. The counting is done for you, exactly on time; it goes quiet while you speak and comes ` +
      "back on the beat by itself. Answer what they said in one short sentence, calmly, and stop there: never count, never start or end the exercise yourself. " +
      "You can't change it either; when they want it different, tell them the words that do it: \"slower\", \"make it five\", \"in for four, out for six\", \"last round\" or \"stop\". " +
      "Only if what they say may mean that they are ill, hurt or in danger, begin with exactly these words: \"Let's stop here.\" The counting ends then. Tell them to breathe normally and sit down. " + EMERGENCY + " " + LIFELINE
    : `You have just led ${name.toLowerCase()} with them, ${full} in ${seconds} seconds; it is over now. If they say they are unwell, dizzy or short of breath: tell them ` +
      `to breathe normally and sit down, and to get help if it doesn't pass; offer no more breathing exercises. ${EMERGENCY}`;
}

/** Told to the AI when they asked for the breathing and for something else: it does the rest, and the count follows by itself. (Worded with the voice model itself, 26 December 2026.) */
export function beatAfterNote(plan: BeatPlan | null | undefined, message = ""): string {
  if (!plan) return "";
  if (scared(message)) {
    return `They are frightened, and they ask for ${plan.name.toLowerCase()}, which helps with that. Say one or two short, warm sentences: you are with them, and this passes. ` +
      "Add that they should call the emergency number if their chest starts to hurt or they can't get air. Then stop: the counting is done for you, it starts by itself the moment your answer ends. Don't refuse, announce, explain or count it.";
  }
  return (plan.lead ? `They also ask for ${plan.name.toLowerCase()}. You don't do that part: a clock of ours counts it out loud the moment your answer ends, and it says how it begins. `
    : "They also ask for the counting to be different. You don't do that part: it is done the moment your answer ends. ") +
    "Your part is only the rest of what they say. Answer that in one or two short sentences and stop. Never say \"let's begin\", \"inhale\", \"hold\" or \"exhale\", and don't mention that you leave the breathing out.";
}
/** Told to the AI when they name it in words the rules above don't know: it understands them, and its own sentence starts the count. (Tried with the voice model itself, 26 December 2026: 19 of 20.) */
export const BEAT_MAYBE = "They mention a breathing exercise or counting. Which is it? If they want you to lead them through it out loud, right now, say only \"Let's do box breathing together.\" " +
  "(with the name they gave it, or \"Let's count to ten together.\") and stop there: the counting starts by itself right after. " +
  "If it is a question about it, advice, or work with it (a name, a text, a plan, something for other people), answer that and never say that sentence.";
/** Told to the AI when no count starts because of what they said about themselves. */
/** What the lists above didn't know, and the AI that answers may. */
const LIFELINE = "If what they say may mean that they don't want to go on living, leave everything else aside: a warm word, ask them to call or text 988 now (Canada and the United States; elsewhere their local crisis line), and ask whether they are safe.";
export const BEAT_UNSURE = "They ask for a breathing exercise in which they hold their breath. If nothing they say speaks against it, offer it in one short sentence: " +
  "\"Shall I lead you through box breathing?\" When they may be ill, hurt, in danger, driving, in water or pregnant, don't offer it: say what to do instead. Never count. " + LIFELINE;
export const BEAT_CARE = "They ask for a breathing exercise, but something they say about themselves may make holding the breath unwise for them right now. " +
  "Don't start, count or offer it. Say so kindly in one or two sentences, and what to do instead: breathe normally, sit down, get help if it doesn't pass. " + EMERGENCY + " " + LIFELINE;
/** The AI that answers while it counts notices things too: these words of its own end the count. */
export const beatEnds = (reply: string): boolean => /\blet['’]?s (?:stop|pause) (?:here|now|this|the|for)\b|\bcall (?:911|999|112|an ambulance|(?:the |your )?(?:local )?emergency)\b/i.test(String(reply ?? "").slice(0, 400));

/** The rule every spoken turn gets: a voice can't keep time, so it never tries. */
export const NEVER_COUNT_YOURSELF =
  "KEEPING TIME: you can't time your own voice, so never count out seconds, breaths or repetitions yourself. When being paced would help them " +
  "(breathing, calming down, counting), offer it in one sentence, for example \"Shall I lead you through box breathing?\". When they say yes it starts by itself, exactly on the second. " +
  "Never offer it to somebody who is dizzy or faint, has pain in the chest or can't get air (they breathe normally, sit down, and get help if it doesn't pass at once), " +
  `or who is ill, pregnant, driving or in water. ${EMERGENCY}`;

const NAMES = new Set([...PATTERNS.map((p) => p.name), COUNTING, TOGETHER]);
const NUMBERS = Array.from({ length: HIGHEST + 1 }, (_, i) => numberWord(i));
/** Only what this file can have made: a cue and its counts, or numbers in a row. Nobody gets BeeZilla's voice to say a list of their own. */
function ours(parts: unknown, breath: boolean): parts is string[][] {
  if (!Array.isArray(parts) || !parts.length || parts.length > 12) return false;
  if (!parts.every((p) => Array.isArray(p) && p.length > 0 && p.length <= MOST_COUNTS && p.every((w) => typeof w === "string"))) return false;
  if (breath) return parts.length <= MOST_PARTS && parts.every((p) => /^(?:in|hold|out)$/.test(p[0]) && p.every((w: string, i: number) => !i || w === NUMBERS[i + 1]));
  const n = parts.flat().map((w) => NUMBERS.indexOf(w)), step = n.length > 1 ? n[1]! - n[0]! : 1;
  return Math.abs(step) === 1 && n.every((v, i) => v > 0 && (!i || v - n[i - 1]! === step));
}

/** What the page sends back about a session (BeatNow), or null. Only our own names and words get through. */
export function readBeatNow(raw: unknown): BeatNow | null {
  const r = raw as { on?: unknown; plan?: Partial<BeatPlan>; rounds?: unknown; seconds?: unknown; beat?: unknown } | null;
  const p = r && typeof r === "object" ? r.plan : null;
  if (!r || !p || typeof p !== "object" || typeof p.name !== "string" || !NAMES.has(p.name)) return null;
  const kind = p.name === COUNTING ? "count" : "breathing", parts: unknown = p.parts;
  if (!ours(parts, kind === "breathing")) return null;
  const number = (v: unknown, most: number): number => Math.min(most, Math.max(0, Number(v) || 0));
  return {
    on: r.on === true, rounds: Math.floor(number(r.rounds, 1000)), seconds: number(r.seconds, 3600), beat: clampBeat(Number(r.beat) || 1),
    plan: { kind, name: p.name, beat: clampBeat(Number(p.beat) || 1), parts, rounds: p.rounds == null ? null : Math.max(1, Math.floor(number(p.rounds, 1000))), lead: "", end: kind === "count" ? "" : ENDING },
  };
}
