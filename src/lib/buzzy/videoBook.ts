/**
 * Video books — the pure half: no database, no providers, nothing that waits.
 *
 * Owner, 2026-12-16 (the whole message, word for word: docs/decisions/a-video-book-from-an-idea.md):
 * "Your goal. Is to create a skill or recipe within beezilla, which allows anyone to put in an idea
 * and get out a fully functioning audiobook. Audio, visual, complete."
 *
 * A video book is a narrated video made of pictures that move slowly — one pan or zoom per picture,
 * a new picture every 6 to 8 seconds — with a voice for every character, music shaped to each scene's
 * emotion, and captions. This file holds the parts that must never depend on a model's mood:
 *
 *  - which words ask for one (`videoBookAsk`),
 *  - what each way of making it costs and which one fits the money (`estimateFormats`, `chooseFormat`):
 *    the prices are a table, not a rule, so the day full video is cheap the same code picks it
 *    ("at some point it's going to be viable to do a whole video for cheap"),
 *  - how the spoken beats become shots of 6–8 seconds (`shotsFromBeats`),
 *  - one move per picture and never the same move twice running (`planMoves`; the camera itself is
 *    public/buzzy/videobook-motion.js, shared with the player),
 *  - who speaks with which voice, never two characters on one voice (`castVoices`),
 *  - the money: a starter amount while the person hasn't answered, a hard ceiling after (`budgetView`),
 *  - where everything sits on the Idea Board (`layoutBoard`), and the timeline the player plays
 *    (`buildTimeline`) with its captions (`toVtt`).
 *
 * The durable job that calls the models and makers is videoBookJob.ts; the skill BeeZilla reads while
 * it works is videoBookSkill.ts; the manual is docs/beezilla/VIDEO-BOOK.md.
 */

import { ordersABook, ordersAVideo } from "./videoBookWords";

// ── Words that ask for one ────────────────────────────────────────────────────────────────────

export type BookFormat = "audiobook" | "videobook" | "mixed" | "movie";

export interface BookAsk {
  /** True when the words name the thing ("video book", "audiobook", "the book of Ezekiel as a video"). */
  sure: boolean;
  /** What it is about, in their words (the request with the asking words taken off). */
  topic: string;
  /** The form their words lean to, when they say one. */
  wants: BookFormat | null;
  /** The words name one but may not order it: the model decides, and without its yes nothing is made. */
  unclear?: boolean;
  /** "A video about <subject>": it can be a short clip as well, so the model is asked which (bookOrClip). */
  maybeClip?: boolean;
}

const SURE_WORDS: Array<[RegExp, BookFormat | null]> = [
  [/\bvideo[\s-]?books?\b/i, "videobook"],
  // An audio or radio drama is sound by nature. An "audiobook" is not: the owner means sound and
  // pictures ("a fully functioning audiobook. Audio, visual, complete"), so it is a video book unless
  // they ask for sound only (soundOnlyAsked).
  [/\b(?:audio|radio)\s+(?:drama|play)\b/i, "audiobook"],
  [/\baudio[\s-]?books?\b/i, "videobook"],
  [/\b(?:narrated|illustrated|animated)\s+(?:book|story|stories|history|chapter|bible)\b/i, "videobook"],
  [/\b(?:full|whole|entire|feature)[\s-]+(?:length\s+)?(?:movie|film)\b/i, "movie"],
  [/\b(?:documentary|docu-?series|mini-?series)\b/i, "videobook"],
];

/** "the book of Ezekiel", "Ezekiel chapter 1", "Psalm 23" made into something to watch or hear. */
const NAMED_TEXT = /\b(?:the\s+(?:whole\s+|entire\s+)?book\s+of\s+[A-Z][a-z]+|(?:psalms?|proverbs|genesis|exodus|isaiah|jeremiah|ezekiel|daniel|revelation|john|luke|mark|matthew|acts|romans)\s+(?:chapter\s+)?\d{1,3})\b/i;
const MAKE = /\b(?:make|create|do|produce|build|turn|render|generate|give me|(?:i|we) (?:want|need)|(?:i|we)['’]d like|can you|could you|let['’]?s)\b/i;
const WATCH_OR_HEAR = /\b(?:video|watch|movie|film|audio|listen|narrat\w*|read(?:\s+it)?\s+aloud|voice[sd]?|pictures?|images?)\b/i;
/** "a video on the end of the Roman Republic" — a subject, not a scene to film: maybe a book. */
const VIDEO_ON = /\b(?:a|an|the)\s+(?:long\s+|short\s+|full\s+)?(?:video|film|movie)\s+(?:on|about|covering|explaining|telling)\s+(.{6,})/i;

/** Sound only, in their own words: "audio only", "just the audio", "no pictures" (never "no pictures of …"). */
export function soundOnlyAsked(words: string): boolean {
  const t = String(words ?? "").replace(/\s+/g, " ").replace(/’/g, "'");
  // "audio only" and "radio drama" can also be what the book is ABOUT ("a video book about radio drama").
  const aboutIt = (at: number) => {
    const before = t.slice(0, at);
    return /\b(?:about|on|of|regarding|covering|explaining)\b[^,.;:!?]*$/i.test(before) && !/\b(?:into|as)\s+(?:an?\s+)?(?:[\w-]+\s+){0,2}$/i.test(before);
  };
  const drama = /\b(?:audio|radio)\s+(?:drama|play)s?\b/i.exec(t);
  if (drama && !aboutIt(drama.index)) return true;
  const only = /\b(?:audio|sound)[\s-]*only\b/i.exec(t);
  if (only && !(aboutIt(only.index) && /^[\s-]+(?!(?:please|version|book|audiobook|thanks|for|this|no)\b)[a-z]/i.test(t.slice(only.index + only[0].length)))) return true;
  return /\b(?:only|just)\s+(?:the\s+|an?\s+)?(?:audio|sound)\b(?!\s*(?:and|\+|&|with|plus|book))/i.test(t)
    || /\b(?:no|without)\s+(?:any\s+)?(?:pictures?|images?|visuals?|illustrations?|artwork)\b(?!\s+(?:of|with|that|which|in|on|showing|containing|where)\b)/i.test(t)
    // "stop making pictures", "I don't want pictures": only as the whole request ("don't make the pictures so dark" is not).
    || /\b(?:drop|skip|remove|stop|forget|don'?t (?:need|want|make|do)|do not (?:need|want|make|do))\s+(?:making\s+|doing\s+)?(?:the\s+|any\s+|all the\s+)?(?:pictures?|images?|visuals?|illustrations?)(?=\s*(?:$|[,.;!?]|at all\b|please\b|any ?more\b))/i.test(t)
    || /\b(?:audio|sound)\b[^.!?]{0,40}\b(?:no|without)\s+(?:any\s+)?video\b/i.test(t);
}

/** Does this message ask for a video book (or an audiobook, or a movie) — sure, or maybe? */
export function videoBookAsk(message: string): BookAsk | null {
  const text = String(message ?? "").replace(/\s+/g, " ").trim();
  if (!text || text.length > 4000) return null;
  // A question about them ("how do audiobooks work?", "what is a video book?") is a conversation,
  // not an order — the same rule as the video lane (intent.ts videoAsk). "Can you make…" still asks.
  // It costs money, so the sentence has to ask for one to be made (videoBookWords.ts).
  const named = SURE_WORDS.some(([re]) => re.test(text));
  const order = named ? ordersABook(text) : "yes";
  if (order === "no") return null;
  if (!named && /^\s*(?:how|what|why|where|when|which|who|whose|is|are|was|were|does|did|has|had|(?:do|should)\s+(?:you|i|we|they|it|he|she|there|this|that|these|those))\b/i.test(text)) return null;
  for (const [re, wants] of SURE_WORDS) {
    if (re.test(text)) return { sure: order === "yes", topic: topicOf(text), wants: soundOnlyAsked(text) ? "audiobook" : wants, ...(order === "maybe" ? { unclear: true } : {}) };
  }
  const wish = ordersAVideo(text);
  if (wish === "no") return null;
  const read = wish === "maybe" ? { unclear: true } : {};
  if (NAMED_TEXT.test(text) && MAKE.test(text) && WATCH_OR_HEAR.test(text)) {
    // Sound only when they say so, or when they ask to listen and mention nothing to see.
    const listen = /\b(?:audio|listen)\b/i.test(text) && !/\b(?:video|watch|pictures?|images?|illustrat\w*|visuals?)\b/i.test(text);
    return { sure: wish === "yes", topic: topicOf(text), wants: soundOnlyAsked(text) || listen ? "audiobook" : "videobook", ...read };
  }
  const on = VIDEO_ON.exec(text);
  if (on && MAKE.test(text)) return { sure: false, maybeClip: true, topic: on[1]!.replace(/[.?!]+$/, "").trim(), wants: null, ...read };
  return null;
}

function topicOf(text: string): string {
  return text
    .replace(/^(?:hey|hi|ok(?:ay)?|so|please|beezilla)[,!\s]+/i, "")
    .replace(/\b(?:can|could|would)\s+you\b|\bplease\b|\bi\s+(?:want|need|would\s+like)\b|\bi'd\s+like\b|\b(?:make|create|produce|build|do|generate|give)\s+(?:me\s+)?/gi, "")
    .replace(/\b(?:a|an)\s+(?:full\s+|whole\s+)?(?:video[\s-]?book|audio[\s-]?book|audio\s+drama|documentary|movie|film|video)\s*(?:on|about|of|for)?\s*/i, "")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.:;-]+|[\s?.!]+$/g, "")
    .trim()
    .slice(0, 300);
}

// ── Prices, formats, and which one fits ────────────────────────────────────────────────────────

/**
 * What each piece costs, in dollars. Defaults are December 2026 list prices from the research behind
 * this feature (docs/beezilla/VIDEO-BOOK.md, "Prices"); every one can be changed without a code
 * change, and the format choice follows: when clips get cheap, the movie wins on the same budget.
 */
export interface PriceTable {
  /** One picture (Gemini 3 Pro Image at 2K: about $0.134). */
  picture: number;
  /** One minute of a character's voice. */
  voicePerMinute: number;
  /** One minute of original music. */
  musicPerMinute: number;
  /** One second of real (moving) video, for the movie and mixed formats. */
  clipPerSecond: number;
  /** One web search. */
  search: number;
  /** Planning and writing, per minute of the finished book (the chat model's tokens). */
  planningPerMinute: number;
  /** One look at a picture (where the face is). */
  look: number;
}

const PRICE_DEFAULTS: PriceTable = {
  picture: 0.14,
  voicePerMinute: 0.03,
  musicPerMinute: 0.2,
  clipPerSecond: 0.05,
  search: 0.005,
  planningPerMinute: 0.02,
  look: 0.001,
};

const PRICE_ENV: Record<keyof PriceTable, string> = {
  picture: "BZ_VB_PRICE_PICTURE",
  voicePerMinute: "BZ_VB_PRICE_VOICE_MINUTE",
  musicPerMinute: "BZ_VB_PRICE_MUSIC_MINUTE",
  clipPerSecond: "BZ_VB_PRICE_CLIP_SECOND",
  search: "BZ_VB_PRICE_SEARCH",
  planningPerMinute: "BZ_VB_PRICE_PLANNING_MINUTE",
  look: "BZ_VB_PRICE_LOOK",
};

export function priceTable(env: Record<string, string | undefined> = process.env): PriceTable {
  const out = { ...PRICE_DEFAULTS };
  for (const key of Object.keys(PRICE_ENV) as Array<keyof PriceTable>) {
    const raw = env[PRICE_ENV[key]];
    const n = raw == null || raw.trim() === "" ? NaN : Number(raw);
    if (Number.isFinite(n) && n >= 0 && n < 100) out[key] = n;
  }
  return out;
}

/** About 150 spoken words a minute (audiobook narration runs 150–160). */
export const WORDS_PER_MINUTE = 150;
/** A new picture every 6 to 8 seconds; 7 is the planning figure. */
export const SECONDS_PER_PICTURE = 7;
export const SHOT_MIN_SECONDS = 4.5;
export const SHOT_MAX_SECONDS = 9;
/** One video book is one sitting; a longer work is a series of them (chapters). */
export const MAX_MINUTES = 20;
export const MIN_MINUTES = 1;

export interface FormatEstimate {
  format: BookFormat;
  /** The name a person reads. */
  label: string;
  /** What it is, in one line. */
  what: string;
  dollars: number;
  pictures: number;
  clipSeconds: number;
  minutes: number;
}

/** Clips are made and paid for in whole lengths (4, 6 or 8 seconds): a picture's time on screen takes the longest. */
export const CLIP_SECONDS = 8;

const FORMAT_ORDER: BookFormat[] = ["audiobook", "videobook", "mixed", "movie"];
const FORMAT_LABEL: Record<BookFormat, { label: string; what: string }> = {
  audiobook: { label: "Audiobook", what: "voices and music, no pictures" },
  videobook: { label: "Video book", what: "a picture every 6–8 seconds that slowly pans or zooms, with voices, music and captions" },
  mixed: { label: "Video book with moving moments", what: "the video book, with the biggest moments as real moving video" },
  movie: { label: "Full movie", what: "real moving video for every shot, with voices and music" },
};

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** What each way of making it would cost, for a book this long with this many recurring characters. */
export function estimateFormats(
  spec: { minutes: number; characters?: number; objects?: number; fixedLength?: boolean },
  prices: PriceTable = priceTable(),
): FormatEstimate[] {
  const minutes = spec.fixedLength && Number.isFinite(spec.minutes) && spec.minutes > 0
    ? spec.minutes : clampMinutes(spec.minutes);
  const seconds = minutes * 60;
  const shots = Math.ceil(seconds / SECONDS_PER_PICTURE);
  const sheets = Math.min(14, Math.max(1, Math.round(spec.characters ?? 3)) + Math.max(0, Math.round(spec.objects ?? 1)));
  const sound = minutes * (prices.voicePerMinute + prices.musicPerMinute) + minutes * prices.planningPerMinute;
  const pictures = (n: number) => n * prices.picture + n * prices.look;
  const mixedClipSeconds = Math.round(shots * 0.15) * CLIP_SECONDS;
  const rows: Record<BookFormat, { dollars: number; pictures: number; clipSeconds: number }> = {
    audiobook: { dollars: sound, pictures: 0, clipSeconds: 0 },
    videobook: { dollars: sound + pictures(shots + sheets), pictures: shots + sheets, clipSeconds: 0 },
    mixed: { dollars: sound + pictures(shots + sheets) + mixedClipSeconds * prices.clipPerSecond, pictures: shots + sheets, clipSeconds: mixedClipSeconds },
    // Every shot is still pictured first (the character sheets keep faces the same; the picture is the
    // clip's first frame), then moved.
    movie: { dollars: sound + pictures(shots + sheets) + shots * CLIP_SECONDS * prices.clipPerSecond, pictures: shots + sheets, clipSeconds: shots * CLIP_SECONDS },
  };
  return FORMAT_ORDER.map((format) => ({
    format,
    label: FORMAT_LABEL[format].label,
    what: FORMAT_LABEL[format].what,
    dollars: round2(rows[format].dollars),
    pictures: rows[format].pictures,
    clipSeconds: rows[format].clipSeconds,
    minutes,
  }));
}

/**
 * Which format to make. Their own word wins when the money allows it; otherwise the richest format
 * that fits their budget; with no budget yet, a video book (the best result for the money today,
 * and the owner's choice for the case: "I can create essentially a series of images which pan and
 * zoom on one another with good audio. That would be a reasonable stand-in"). A movie or moving
 * moments are never started on a guess: they need a budget that covers them.
 */
export function chooseFormat(
  estimates: FormatEstimate[],
  budget: number | null,
  wants: BookFormat | null,
  canMove = true,
): BookFormat {
  const fits = (f: BookFormat) => {
    const e = estimates.find((x) => x.format === f);
    return Boolean(e) && budget != null && e!.dollars <= budget;
  };
  const moving = (f: BookFormat) => f === "movie" || f === "mixed";
  if (wants === "audiobook") return "audiobook";
  if (wants && wants !== "videobook" && canMove && fits(wants)) return wants;
  if (budget == null) return "videobook";
  // Never sound only on the money alone: a budget short of the whole video book makes a shorter or
  // partial one with its pictures, not a book with none (owner, 23 Dec 2026: "the problem is there is
  // no video content at all"). Sound only is only ever their own words.
  for (const f of [...FORMAT_ORDER].reverse()) {
    if (f === "audiobook" || (moving(f) && !canMove)) continue;
    if (fits(f)) return f;
  }
  // Nothing fits the whole length: still a video book, made as far as the money goes (fitMinutes
  // shortens it, and the reply says so); never a movie on a guess.
  return "videobook";
}

/** The longest book (in half minutes, at least one minute) whose estimate fits the budget. */
export function fitMinutes(format: BookFormat, budget: number, spec: { minutes: number; characters?: number; objects?: number }, prices: PriceTable = priceTable()): number {
  let m = clampMinutes(spec.minutes);
  while (m > MIN_MINUTES) {
    const e = estimateFormats({ ...spec, minutes: m }, prices).find((x) => x.format === format)!;
    if (e.dollars <= budget) break;
    m = Math.max(MIN_MINUTES, m - 0.5);
  }
  return m;
}

export function clampMinutes(m: unknown): number {
  const n = Number(m);
  if (!Number.isFinite(n) || n <= 0) return 6;
  return Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, Math.round(n * 2) / 2));
}

// ── The money ─────────────────────────────────────────────────────────────────────────────────

/**
 * What BeeZilla may spend before the person has said a budget: enough for the character sheets and
 * the first scene, so there is something real to look at ("Once the pillars are laid, you're to do
 * the first deliverables, creating the actual first few seconds, seeing if you can get feedback, but
 * then just continuing anyway"), and never more. The budget decision (docs/decisions/
 * budget-before-going.md) still holds for everything after: only the person's own amount lets the
 * rest be made, and it is a hard ceiling.
 */
export function starterBudget(env: Record<string, string | undefined> = process.env): number {
  // 0, the default since 26 December 2026: the price comes first and nothing is made before the person picks
  // (owner: "it's got to be properly priced before it's committed to ... so they get the this costs $2 or we
  // can do it with full video for $7"). A deployment can still set an amount to start on.
  const raw = env.BZ_VB_STARTER_BUDGET;
  const n = raw == null || raw.trim() === "" ? NaN : Number(raw);
  return Number.isFinite(n) && n >= 0 && n <= 50 ? n : 0;
}

/** A way to make this book, and what it costs at most. */
export interface BookOffer { format: BookFormat; dollars: number }
/** The ways put to the person, and what they were priced from (a new length prices them again). */
export interface OpenOffer { ways: BookOffer[]; characters: number; objects: number; fixedLength: boolean; canMove: boolean }

/** The price a person is told: the estimate with room for a picture that has to be made again. It is the ceiling, never passed. */
export function quotedPrice(estimate: number): number {
  const n = Math.max(0.5, estimate * 1.2), step = n < 20 ? 0.5 : n < 100 ? 1 : 5;
  return round2(Math.ceil(n / step - 1e-9) * step);
}

/** The ways to make it, the one to go with first: with pictures, as a full video, sound only. */
export function bookOffers(estimates: FormatEstimate[], opts: { pictures: boolean; canMove: boolean; wants: BookFormat | null }): BookOffer[] {
  const way = (format: BookFormat): BookOffer => ({ format, dollars: quotedPrice(estimates.find((e) => e.format === format)!.dollars) });
  if (!opts.pictures || opts.wants === "audiobook") return [way("audiobook")];
  const ways = [way("videobook"), ...(opts.canMove ? [way("movie")] : []), way("audiobook")];
  return opts.wants === "movie" && opts.canMove ? [ways[1]!, ways[0]!, ways[2]!] : ways;
}

export const OFFER_WORDS: Record<BookFormat, { button: string; says: string; as: string }> = {
  videobook: { button: "With pictures", says: "With pictures, the camera going in and out of the faces", as: "with pictures" },
  movie: { button: "Full video", says: "As a full video, where the people really move", as: "as a full video" },
  mixed: { button: "Pictures and some video", says: "With pictures, and the biggest moments as real video", as: "with pictures and some video" },
  audiobook: { button: "Sound only", says: "Sound only, no pictures", as: "as sound only" },
};

/** "go ahead", "yes, make it": said to a price it means the first way. A bare "yes" or "ok" only when there is one way to choose. */
const GO_FIRST = /\b(?:go ahead|go for it|do it|make it|start(?: it)?|keep going|let['’]?s (?:do it|go))\b/i;
const YES = /\b(?:yes|yeah|yep|yup|ok(?:ay)?|sure|please do|sounds good)\b/i;
const ONLY_YES = /^(?:(?:yes|yeah|yep|yup|ok(?:ay)?|sure|please(?: do)?|go ahead|go for it|do it|make it|start(?: it)?|keep going|let['’]?s (?:do it|go)|sounds good|no problem|perfect|great|good|nice|now|then|thanks|thank you)(?:[\s,.!]+|$))+$/i;
const THE_VIDEO = /\b(?:full|real|moving|whole)[\s-]+(?:length\s+)?(?:video|movie|film)\b|\b(?:movie|videos?|film)\b/i;
const NO_PICTURES = /\b(?:no|without)\s+(?:any\s+)?pictures?\b/gi;   // a name for sound only
const NTH = /\b(first|1st|second|2nd|third|3rd|last)\b/i;
/** A refusal, or a second thought, anywhere in it. */
const REFUSES = /\b(?:no|nope|not|never|none|neither|nor|without|instead|rather|but|except|skip|forget|cancel|stop|dont|wont|cant|didnt)\b|\b\w+n['’]t\b/i;
/** What a pick is made of: a way, an amount, and little words. Anything more ("the pictures should be dark") is a wish. */
const OF_A_PICK = new RegExp([
  THE_VIDEO.source, NTH.source, REFUSES.source, String.raw`\b(?:pictures?|sound|audio)\b`, String.raw`\$\s*\d[\d,.]*|\b[\w-]+\s+(?:dollars?|bucks)\b`,
  String.raw`\b(?:please|yes|yeah|ok(?:ay)?|sure|the|an?|any|ones?|way|option|version|make|do|it|this|that|as|with|for|in|at|go|ahead|i|we|want|need|like|take|choose|pick|let['’]?s|us|me|can|could|you|would|will|be|and|or|then|now|thanks|thank|great|good|perfect|just|only|to|of|have|prefer|than|spend|up|most|max|problem|is|fine|d|ll|am|m|won|don)\b`,
].join("|"), "gi");

/** An answer to the prices that starts nothing: too little for the way they named, a way that isn't there, or not clear which. */
export interface NoPick { less?: BookFormat; absent?: BookFormat; dollars: number }

/**
 * What did they answer to the prices? Only a plain pick starts anything: ONE way, by its name, its price or its
 * place, or an amount, or a go-ahead (the first way), and no refusal anywhere in it. "Full video? No thanks" or
 * "sound only and pictures" is asked again: that costs nothing. A NoPick starts nothing, and they are told why.
 * "no": they don't want it. null: they said something else.
 * `said` is any amount they named: it counts only in words that are nothing but a pick, never one from their story.
 */
export function pickOffer(words: string, ways: BookOffer[], said: number | null): BookOffer | NoPick | "no" | null {
  const t = String(words ?? "").replace(/\s+/g, " ").trim(), find = (f: BookFormat) => ways.find((w) => w.format === f) ?? null;
  if (!t || t.length > 200) return null;
  const digits = [...t.matchAll(/\$\s*(\d[\d,]*(?:\.\d+)?|\.\d+)/g)].at(-1)?.[1];   // "$0.50" too: it is their limit
  const amount = digits ? Number(digits.replace(/,/g, "")) : said;
  if (ONLY_YES.test(t)) return GO_FIRST.test(t) || ways.length === 1 && YES.test(t) ? ways[0]! : null;
  const rest = t.replace(NO_PICTURES, " sound "), names = /\b(?:pictures?|videos?|movie|film|sound|audio)\b/i;
  if (/^(?:please )?(?:no|nope|not now|never ?mind|forget it|cancel|stop|neither|none)\b/i.test(t) && !names.test(t) && amount == null) return "no";
  if (/\?\s*$/.test(t) && !/^(?:can|could|would|will) you\b/i.test(t)) return null;
  if (/[\p{L}\d]/u.test(rest.replace(OF_A_PICK, " "))) return null;
  const nth = NTH.exec(rest)?.[1]?.toLowerCase();
  const named: BookFormat[] = [...(/\b(?:sound|audio)\b/i.test(rest) ? ["audiobook" as const] : []), ...(THE_VIDEO.test(rest) ? ["movie" as const] : []), ...(/\bpictures?\b/i.test(rest) ? ["videobook" as const] : [])];
  if (REFUSES.test(rest) || named.length + (nth ? 1 : 0) > 1) return amount != null && !named.length && !nth ? { less: ways[0]!.format, dollars: amount } : { dollars: 0 };
  if (named.length && !find(named[0]!)) return { absent: named[0], dollars: amount ?? 0 };
  const way = named.length ? find(named[0]!) : !nth ? null
    : (/^(?:first|1st)$/.test(nth) ? ways[0] : /^(?:second|2nd)$/.test(nth) ? ways[1] : /^(?:third|3rd)$/.test(nth) ? ways[2] : ways.at(-1)) ?? null;
  if (way) return amount == null ? way : amount < way.dollars - 0.005 ? { less: way.format, dollars: amount } : { ...way, dollars: amount };
  if (amount == null) return null;
  const priced = ways.find((w) => Math.abs(w.dollars - amount) < 0.005);
  if (priced) return priced;
  const fits = ways.filter((w) => (w.format !== "audiobook" || ways.length === 1) && w.dollars <= amount).sort((x, y) => y.dollars - x.dollars)[0];
  return fits ? { ...fits, dollars: amount } : { less: ways[0]!.format, dollars: amount };
}

export interface SpendLine { pictures: number; looks: number; voiceSeconds: number; musicSeconds: number; clipSeconds: number; searches: number; planningCalls: number }

export function emptySpend(): SpendLine {
  return { pictures: 0, looks: 0, voiceSeconds: 0, musicSeconds: 0, clipSeconds: 0, searches: 0, planningCalls: 0 };
}

/** Dollars spent so far, from what was made (each piece counted once, at the table's price). */
export function spentDollars(s: SpendLine, prices: PriceTable = priceTable()): number {
  return round2(committedDollars(s, prices));
}

/** A planning call is priced as half a minute in every quote and spend check. */
export function planningCallCost(prices: PriceTable): number {
  return prices.planningPerMinute / 2;
}

function committedDollars(s: SpendLine, prices: PriceTable): number {
  return s.pictures * prices.picture +
      s.looks * prices.look +
      (s.voiceSeconds / 60) * prices.voicePerMinute +
      (s.musicSeconds / 60) * prices.musicPerMinute +
      s.clipSeconds * prices.clipPerSecond +
      s.searches * prices.search +
      s.planningCalls * planningCallCost(prices);
}

export interface BudgetView {
  /** The ceiling now: theirs, or the starter amount while they haven't said one. */
  ceiling: number;
  theirs: boolean;
  spent: number;
  left: number;
  /** Nothing new that costs money starts. */
  held: boolean;
}

/** "with pictures $2.50, as a full video $6.50 or as sound only $0.50" */
export function offerLine(ways: BookOffer[]): string {
  const each = ways.map((w) => `${OFFER_WORDS[w.format].as} ${dollars(w.dollars)}`);
  return each.length < 2 ? each.join("") : `${each.slice(0, -1).join(", ")} or ${each.at(-1)}`;
}

export function budgetView(budget: number | null, spend: SpendLine, prices: PriceTable = priceTable(), env = process.env, starter = starterBudget(env)): BudgetView {
  const ceiling = budget != null && budget > 0 ? budget : starter;
  const charged = committedDollars(spend, prices);
  const spent = round2(charged);
  const left = Math.max(0, ceiling - charged);
  return { ceiling, theirs: budget != null && budget > 0, spent, left, held: left <= 0 };
}

/** May the next piece (costing `cost`) start? Never past the ceiling. */
export function canSpend(view: BudgetView, cost: number): boolean {
  return cost <= view.left + 1e-9;
}

/**
 * A budget the person would likely pick, from their own earlier answers — never shown to a model,
 * never shared, kept in their own account (owner: "trying to understand where the person that they're
 * serving is at financially ... We definitely don't want to do that in an invasive way ... Even if it's
 * on the cloud, ... that shouldn't be shared anywhere"). Only amounts they chose themselves count.
 */
export function suggestedBudget(earlier: number[], estimate: number): number {
  const theirs = earlier.filter((n) => Number.isFinite(n) && n > 0).slice(-5).sort((a, b) => a - b);
  if (!theirs.length) return niceAmount(Math.max(5, estimate));
  const median = theirs[Math.floor(theirs.length / 2)]!;
  return niceAmount(median);
}

/** $2, $5, $10, $20, $50, $100, $200, $500, $1,000 — the amounts a person picks. */
export function niceAmount(n: number): number {
  const steps = [2, 5, 10, 20, 50, 100, 200, 500, 1000];
  for (const s of steps) if (n <= s) return s;
  return 1000;
}

/** Three budget answers to tap, around what this book would cost, the likely one in the middle. */
export function budgetChoices(estimate: number, likely: number): number[] {
  const mid = niceAmount(Math.max(likely, 2));
  const low = niceAmount(Math.max(2, mid / 3));
  const high = niceAmount(Math.max(mid * 2.5, estimate * 1.2));
  return [...new Set([low < mid ? low : Math.max(2, Math.floor(mid / 2)), mid, high > mid ? high : mid * 2])].sort((a, b) => a - b);
}

/** A length as a person says it: "50 seconds", "1 minute 20 seconds", "6 minutes". */
export function lengthWords(minutes: number): string {
  const total = Math.max(1, Math.round((Number(minutes) || 0) * 60));
  if (total >= 600) return `${Math.round(total / 60)} minutes`;
  const m = Math.floor(total / 60), sec = total % 60;
  return [m ? `${m} minute${m === 1 ? "" : "s"}` : "", sec ? `${sec} second${sec === 1 ? "" : "s"}` : ""].filter(Boolean).join(" ");
}

export function dollars(n: number): string {
  if (!Number.isFinite(n)) return "$0";
  return n >= 100 ? `$${Math.round(n).toLocaleString("en-US")}` : `$${n.toFixed(2).replace(/\.00$/, "")}`;
}

// ── The book's own record ─────────────────────────────────────────────────────────────────────

export interface Focus { x: number; y: number; w: number; h: number }
export interface MovePlan {
  type: "push" | "pull" | "pan"; dir?: "left" | "right"; focus?: Focus | null;
  /** The focus is a face that was found in the picture: the camera goes all the way to it (or starts on it). */
  face?: boolean;
  /** How long the picture is on screen: it sets how far the camera may travel without rushing. */
  seconds?: number;
}
/**
 * How close a picture is taken. Owner, 2026-12-25: "The key feature is that the audiobook has a video
 * that pans in and out of people's faces." A camera can only go into a face that is there, so most
 * pictures are of faces: `face` one person, head and shoulders; `medium` two or three from the waist
 * up; `wide` the place, or everybody; `detail` a hand, a tear, a thing the words name.
 */
export type ShotSize = "face" | "medium" | "wide" | "detail";
export const SHOT_SIZES: readonly ShotSize[] = ["face", "medium", "wide", "detail"];
/** Someone of the scene who can be pictured (never a thing, a place or the divine voice). */
export interface ShotPerson { id: string; name: string }
export interface MadeFile { assetId: number; url: string }

export interface CastMember {
  /** Stable across scenes and chapters: "ezekiel", "the-wheels". */
  id: string;
  name: string;
  kind: "person" | "creature" | "object" | "place";
  /** Everything that must stay the same: age, build, skin, hair, clothing colours, the one detail. */
  look: string;
  /** For a person or creature: the face and head in detail (the sheet's enlarged head section). */
  head: string;
  speaks: boolean;
  gender: "male" | "female" | "any";
  age: string;
  /** The sheet couldn't be made; scenes describe them in words instead. */
  sheetFailed?: boolean;
  /** Why the sheet could not be made, for the page to show. */
  sheetError?: string;
  /** Their voice: one of the voice list, never shared with anyone else in the book. */
  voice?: string;
  group?: boolean;
  /** Additional exclusive voices for a speaking group; the first is still voice. */
  groupVoices?: string[];
  /** How they speak, pasted into every line they say: "slow, weighty, warm authority". */
  direction?: string;
  sheet?: MadeFile & { w?: number; h?: number; prompt?: string; version: number };
  /** The person changed it on the board: their picture or words win. */
  edited?: boolean;
}

export interface Beat {
  id: string;
  /** The words spoken, exactly as they will be said. */
  say: string;
  /** Who says them: "narrator" or a cast id. */
  who: string;
  /** Model-only cast hints, one for each new double quote in this beat. */
  quoteSpeakers?: string[];
  /** Model-only list of all actors for each new quotation. */
  quoteMembers?: string[][];
  /** Individuals speaking one line together, when no cast ensemble owns it. */
  speakers?: string[];
  /** All speech fragments of one visual beat keep the same shot. */
  visualBeat?: string;
  /** What the picture for these words shows (the subject first, an action from the words). */
  picture: string;
  /** Cast ids in the picture. */
  cast: string[];
  /** Where the camera should look: "Ezekiel's face", "the wheel's rim". */
  focus: string;
  /** How close the picture is taken. */
  size?: ShotSize;
  move?: MovePlan["type"];
  voice?: MadeFile & { seconds: number; transcript?: string; incomplete?: boolean; spokenBy?: string[] };
  /** Existing recording explicitly queued for rerecord; clear only when a new asset has been kept. */
  rerecordVoice?: true;
}

export interface Shot {
  id: string;
  beats: string[];
  prompt: string;
  cast: string[];
  focusWords: string;
  /** How close the picture is taken; absent on older books. */
  size?: ShotSize;
  move: MovePlan;
  /** A second picture of one long beat: the same moment, closer. */
  closer?: boolean;
  start?: number;
  end?: number;
  picture?: MadeFile & { w?: number; h?: number };
  failed?: string;
  /** The picture as a short piece of real video (a full video): asked for (`job`), made (`url`) or not (`failed`). */
  clip?: { of: number; seconds: number; /** Sent, no answer yet: it may have been paid for, so it is never sent again. */ asked?: boolean; job?: string; assetId?: number; url?: string; failed?: string };
}

/** The clip of the picture that is there now: a picture made again needs a clip of its own. */
export function clipOf(s: Shot): NonNullable<Shot["clip"]> | null {
  return s.clip && s.picture && s.clip.of === s.picture.assetId ? s.clip : null;
}

/** The shortest length the video maker makes that covers a picture's time on screen; the longest when none does. */
export function clipLength(onScreen: number, lengths = [4, 6, 8]): number {
  return [...lengths].sort((a, b) => a - b).find((n) => n >= onScreen - 0.05) ?? Math.max(...lengths);
}

/** What the video maker is asked for: the picture comes alive, the camera makes its one move, nobody mouths words. */
export function clipWords(shot: Shot, move: "push" | "pull"): string {
  const onto = shot.focusWords ? ` ${move === "push" ? "toward" : "from"} ${shot.focusWords}` : "";
  return `${shot.prompt.replace(/[.\s]+$/, "")}. Small, natural movements: people breathe, blink and shift, cloth and hair stir in the air. ` +
    `The camera ${move === "push" ? "moves slowly closer" : "moves slowly back"}${onto}, one smooth movement at one pace that never stops. One continuous shot, no cut. ` +
    "Nobody speaks, mouths stay closed. Faces, clothes and the place stay exactly as they are in the picture";
}

export type SceneState = "planned" | "written" | "voiced" | "pictured" | "done";

export interface Scene {
  n: number;
  id: string;
  title: string;
  /** What happens, in a sentence or two (the board card shows it; the person may change it). */
  summary: string;
  /** The two or three feelings this scene carries; the music is shaped to them. */
  emotion: string;
  cast: string[];
  /** For a book read word for word: the exact passage this scene covers. */
  passage?: string;
  beats: Beat[];
  shots: Shot[];
  music?: MadeFile & { seconds: number; prompt: string };
  state: SceneState;
  /** Return here after replacing speech; keep this scene's existing pictures and music. */
  afterVoiceEdit?: "voiced" | "pictured" | "done";
  /** Estimate assigned to a merged scene before its lines are written. */
  plannedSeconds?: number;
  /** Where everybody stands, kept for the whole scene so the camera never crosses to their other side (`sceneSides`). */
  sides?: Sides;
  /** When it starts in the finished book (seconds), once its voices are made. */
  start?: number;
  seconds?: number;
}

export interface Pillars {
  /** Brand: colours and feel taken from their brand kit, a site they named, or the subject. */
  brand: string;
  palette: string[];
  /** The look of every picture: "realistic cinematic photographs, natural light". */
  look: string;
  /** The feel: "reverent, awe-struck, never frightening". */
  feel: string;
  /** The emotions the book moves through. */
  emotion: string;
  /** How the narration is written: "spoken to one person, plain words, short sentences". */
  writing: string;
  /** The music's world: "ancient Near Eastern: lyre, harp, frame drum, low strings". */
  music: string;
  /** Time and place, for clothes, buildings and objects. */
  era: string;
  /** Rules this book keeps (a domain's or the person's), each one line. */
  rules: string[];
}

export interface Question { id: string; ask: string; why: string; options: string[]; answer?: string }

export interface BookBrief {
  /** The person's own words that started it, unchanged. */
  idea: string;
  title: string;
  subtitle: string;
  audience: string;
  purpose: string;
  minutes: number;
  format: BookFormat;
  language: string;
  /** An existing text read word for word (a public-domain book, their own document), or an original script. */
  source: { kind: "original" | "text"; name: string; url?: string; edition?: string };
}

export interface BookData {
  v: 1;
  brief: BookBrief;
  pillars: Pillars;
  cast: CastMember[];
  scenes: Scene[];
  questions: Question[];
  /** Explicit choice by the person; absent on older books means music by default. */
  musicOff?: boolean;
  research: { notes: string[]; sources: string[]; searches: number };
  spend: SpendLine;
  /** The ways it was offered and their prices: nothing is made until the person picks one. Gone once they did. */
  offer?: OpenOffer;
  /** The finished film (or sound file) in the person's Library, and the version of the book it shows. */
  film?: { assetId: number; url: string; version: string };
  /** The files of its films before it was changed: the Library shows one card for a book. */
  oldFilms?: number[];
  /** What this book may spend while no budget is said. Books from before 26 December 2026 don't say: $3. */
  starter?: number;
  /** What BeeZilla last wrote on each of its board cards, so an edit by the person is noticed. */
  written: Record<string, string>;
  log: Array<{ at: string; text: string }>;
  /** A note from the person (an answer, a change) not yet folded in. */
  inbox: Array<{ at: string; words: string }>;
  /** Inbox notes already folded in (their times), so a note is never applied twice. */
  handled?: string[];
  /** The person's changes folded in so far (their words), for the writer of later scenes. */
  inboxApplied?: string[];
  /** Board cards the person removed: never drawn again. */
  removed?: string[];
  /** The narrator's voice (never anyone else's). */
  narratorVoice?: string;
  /** Searches the plan asked for, run in the research step. */
  queries?: string[];
  researched?: boolean;
  /** The deeper research once the person's own budget is there (sized by it, up to a thousand searches). */
  deepResearched?: boolean;
  /** A public-domain passage already fetched before the first quote. */
  sourceText?: string;
  /** Persisted across worker retries/restarts; absent on older rows. */
  /** Consecutive unsuccessful image attempts; only a good picture or explicit resume clears them. */
  pictureFailures?: number;
  /** Rounds in which the picture maker turned the orders away; those cost nothing. */
  picturesRefused?: number;
  /** Pictures made a second time because the first had a clear mistake (at most a quarter of them). */
  remade?: number;
  /** New books stop after PREVIEW_SCENES scenes until the person has seen some and says go on
   * (owner, 23 Dec 2026: "we should limit it to 3 scenes, so this is not an expensive iteration").
   * Absent on older books, and removed once they say so or the book is finished. */
  previewFirst?: boolean;
  /** Set while the book is waiting after its preview scenes. */
  previewHeld?: boolean;
  /** A quote still open at the end of the last written scene, and who was speaking it: the next
   * scene's quote walk starts from it, so a quote that crosses a scene boundary keeps its voice.
   * Null when the last scene ended closed; absent on older rows. */
  quoteCarry?: QuoteCarry | null;
  providerFailure?: { stage: string; maker: "writing" | "pictures" | "voice" | "music" | "video"; count: number;
    /** How many of those tries were paid for and gave nothing. */
    charged?: number };
  /** Pieces of real video that were sent and never came back: they may have been paid for. */
  clipsLost?: number;
}

export const NARRATOR = "narrator";
/** How many scenes a new book makes before showing them and waiting for "keep going". */
export const PREVIEW_SCENES = 3;
export const NEUTRAL_CROWD = "neutral-crowd";
export const SOURCE_DIVINE_SPEAKER = "the-lord";
export function isDivineSpeaker(role: {id:string;name?:string}): boolean {
  return [role.id, role.name ?? ""].some(v => /^(?:the )?(?:lord(?: god(?: almighty)?)?|yahweh|jehovah|god(?: almighty)?|almighty|divine(?: voice)?)$/i.test(v.replace(/[-_]+/g," ").trim()));
}

export function slug(s: string, max = 24): string {
  const t = String(s ?? "").toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").replace(/[\s_]+/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "");
  return (t || "x").slice(0, max);
}

/** Reserved narration role, including aliases emitted by older model prompts. */
export function isNarratorAlias(value: unknown): boolean {
  const id = slug(String(value ?? ""), 60).replace(/^(?:the-)/, "").replace(/-\d+$/, "");
  return /^(?:narrators?(?:-voice|-role)?|voice-of-(?:the-)?narrator)$/.test(id);
}

// ── Beats become shots ────────────────────────────────────────────────────────────────────────

/** The quiet between two lines, and the longer one between scenes. */
export const LINE_GAP = 0.18;
export const SCENE_GAP = 0.8;
export const LEAD_IN = 0.4;

/**
 * Shots from a scene's spoken beats: one picture for each beat, so the picture always shows what
 * the words say at that moment. A beat shorter than 4.5 seconds shares a neighbour's picture (the one
 * before when the two fit in 18 seconds, else the one after), so no picture flashes by; a picture
 * that would stay up longer than 9 seconds gets a second, closer picture of the same moment.
 */
/** Two beats may share a picture up to this long: past 9 seconds the closer second picture splits it. */
export const MERGE_MAX_SECONDS = 2 * SHOT_MAX_SECONDS;
function shotSubject(shot: Shot): string {
  return (shot.focusWords || shot.prompt).toLowerCase().normalize("NFKD").replace(/['’]s\b/g, "")
    .replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim();
}

function distinctShot(shot: Shot, previous?: Shot): Shot {
  if (!previous) return shot;
  const a = shotSubject(shot), b = shotSubject(previous);
  const repeatedCast = shot.cast.length === 1 && previous.cast.length === 1 && shot.cast[0] === previous.cast[0];
  const plannedFocus = shot.focusWords || "the main subject";
  const repeats = a === b || (a.length >= 4 && b.length >= 4 && (a.includes(b) || b.includes(a))) || repeatedCast;
  if (!repeats) return shot;
  const focusWords = b.includes("setting and atmosphere") ? "an incidental background detail" : "the setting and atmosphere";
  return { ...shot, focusWords, cast: [], prompt: "A cutaway to " + focusWords + " from this same moment. Keep the setting and action faithful to the narration. Do not center the prior subject (" + (previous.focusWords || plannedFocus) + ") or repeat its portrait." };
}

const nameIn = (words: string, name: string): boolean => {
  const plain = (t: string) => ` ${t.toLowerCase().normalize("NFKD").replace(/['’]s\b/g, "").replace(/[^\p{L}\p{N} ]/gu, " ").replace(/\s+/g, " ").trim()} `;
  const n = plain(name).trim();
  return n.length > 1 && plain(words).includes(` ${n} `);
};

/** The people a picture is about: the ones its focus names, else the ones in it. */
export function shotPeople(shot: Pick<Shot, "focusWords" | "cast">, people: ShotPerson[]): ShotPerson[] {
  const named = people.filter((p) => nameIn(shot.focusWords, p.name));
  return named.length ? named : people.filter((p) => shot.cast.includes(p.id));
}

/** Which side of the picture somebody is on. They look the other way: left looks right, right looks left. */
export type Sides = Record<string, "left" | "right">;
const across = (side: "left" | "right"): "left" | "right" => (side === "left" ? "right" : "left");

/**
 * The camera stays on one side of the people who talk. Owner, 2026-12-29: "if you're on the left side of
 * them, you always film both of them from the left side ... if you film person A from the left and person B
 * from the right, it leads to mental confusion that they are the same people." So two people who face each
 * other keep opposite places, and look opposite ways, in every picture of the scene. Places already given
 * in this scene (`kept`) never change; those seen together or one after the other most often are put across from
 * each other first, where the scene `earlier` had them when that still puts them across. Somebody alone in a scene needs no side.
 */
export function sceneSides(shots: Array<Pick<Shot, "cast" | "focusWords">>, people: ShotPerson[], kept: Sides = {}, earlier: Sides = {}): Sides {
  if (people.length < 2) return {};
  const sides: Sides = {};
  for (const p of people) if (kept[p.id]) sides[p.id] = kept[p.id]!;
  const pairs = new Map<string, { a: string; b: string; n: number }>();
  const together = (a: string, b: string) => {
    if (a === b) return;
    const key = [a, b].sort().join("|"), pair = pairs.get(key) ?? { a, b, n: 0 };
    pair.n++;
    pairs.set(key, pair);
  };
  let before: ShotPerson[] = [];
  for (const shot of shots) {
    const inIt = people.filter((p) => shot.cast.includes(p.id));
    inIt.forEach((p, i) => inIt.slice(i + 1).forEach((q) => together(p.id, q.id)));
    const about = shotPeople(shot, people);
    if (about.length === 1 && before.length === 1) together(before[0]!.id, about[0]!.id);
    if (about.length) before = about;
  }
  for (const { a, b } of [...pairs.values()].sort((x, y) => y.n - x.n)) {
    if (!sides[a] && !sides[b]) sides[a] = earlier[a] ?? (earlier[b] ? across(earlier[b]!) : "left");
    if (!sides[a]) sides[a] = across(sides[b]!);
    if (!sides[b]) sides[b] = across(sides[a]!);
  }
  for (const p of people) {
    if (!sides[p.id]) sides[p.id] = earlier[p.id] ?? (Object.values(sides).filter((s) => s === "left").length <= Object.values(sides).filter((s) => s === "right").length ? "left" : "right");
  }
  return sides;
}

/** Where the people of this picture are and which way they look, said to the picture maker. */
function sidesLine(shot: Shot, scene: Scene, people: ShotPerson[]): string {
  if (shot.size === "detail") return "";
  const shown = people.filter((p) => scene.sides?.[p.id] && (shot.cast.includes(p.id) || nameIn(shot.focusWords, p.name)));
  if (!shown.length) return "";
  const where = shown.map((p) => `${p.name} is on the ${scene.sides![p.id]} of the picture, turned toward the ${across(scene.sides![p.id]!)} and looking ${across(scene.sides![p.id]!)}`).join("; ");
  return `Camera side: every picture of this scene is taken from the same side of the people. ${where}. Never swapped, never mirrored.`;
}

const FACE_WORDS = /\b(?:faces?|eyes?|gaze|expression|profile|tears?|smile|portrait)\b/i;

/**
 * A run of pictures that stays on people. When the words go on about the same person, the next
 * picture shows the face of the one who hears them (never an empty landscape); alone, it steps back
 * or comes close, so no two pictures look alike. And two pictures in a row never go by without a
 * face large enough for the camera to go into.
 */
function peopleShot(shot: Shot, earlier: Shot[], people: ShotPerson[], speaker: string): Shot {
  const previous = earlier.at(-1);
  const about = shotPeople(shot, people);
  // Who a close picture is of: the one person it is about, or of several the one who speaks.
  let single = about.length === 1 ? about[0] : undefined;
  let size: ShotSize = shot.size ?? (single ? "face" : about.length ? "medium" : shot.cast.length ? "detail" : "wide");
  if (size === "face" && !single) {
    single = about.find((p) => p.id === speaker);
    size = single ? "face" : about.length ? "medium" : "wide";
  }
  if (size === "medium" && !about.length) size = "wide";   // nobody named is nobody to go to
  const faceOf = (p: ShotPerson, prompt: string): Shot => ({ ...shot, size: "face", focusWords: `${p.name}'s face`, cast: [p.id], prompt });
  const before = previous ? shotPeople(previous, people) : [];
  const again = single && before.length === 1 && before[0]!.id === single.id && (previous!.size ?? "face") === "face";
  if (single && again && size === "face") {
    // Who hears them: the one speaking, someone in this picture, else whoever was seen last (somebody who
    // left the scene earlier is the last to be asked back).
    const others = people.filter((p) => p.id !== single.id);
    const seen = [...earlier].reverse().flatMap((s) => [...s.cast.map((id) => others.find((p) => p.id === id)), ...shotPeople(s, others)]).find(Boolean);
    const other = others.find((p) => p.id === speaker) ?? others.find((p) => shot.cast.includes(p.id)) ?? seen ?? others[0];
    // The picture still shows what the words say: the same moment, seen on the face of the one who hears it.
    if (other) return { ...faceOf(other, `${other.name} hears these words, and what they mean to ${other.name} shows in the face and the eyes. The moment: ${shot.prompt} This picture is of ${other.name}; ${single.name} is at most seen from behind, at the edge.`), cast: [other.id, single.id] };
    return { ...shot, size: "medium", focusWords: single.name, cast: [single.id], prompt: `${shot.prompt} Seen from the side and from further back than the picture before.` };
  }
  const faceless = (x: Shot, who: ShotPerson[]) => x.size === "wide" || x.size === "detail" || (x.size == null && !who.length);
  if (previous && faceless(previous, before) && (size === "wide" || size === "detail")) {
    // A face again: the one speaking, else whoever the picture is about, else someone in the scene.
    const who = people.find((p) => p.id === speaker) ?? about[0] ?? people[0]!;
    return faceOf(who, `${who.name}'s face in this moment, with the place behind: ${shot.prompt}`);
  }
  // "Ruth" alone is not a place to look: a close picture looks at the face.
  const focusWords = size === "face" && single && !(nameIn(shot.focusWords, single.name) && FACE_WORDS.test(shot.focusWords)) ? `${single.name}'s face` : shot.focusWords;
  return { ...shot, size, focusWords };
}

export function shotsFromBeats(scene: Pick<Scene, "id" | "beats">, keep: Shot[] = [], previousSceneShot?: Shot, people: ShotPerson[] = []): Shot[] {
  const inOrder = (shot: Shot, earlier: Shot[], speaker: string): Shot => people.length
    ? peopleShot(shot, previousSceneShot ? [previousSceneShot, ...earlier] : earlier, people, speaker)
    : distinctShot(shot, earlier.at(-1) ?? previousSceneShot);
  const kept = new Map(keep.map((s) => [s.id, s]));
  const drafts: Beat[][] = [];
  for (const b of scene.beats) {
    const prior = drafts.at(-1);
    if (b.visualBeat && prior?.[0]?.visualBeat === b.visualBeat) prior.push(b);
    else drafts.push([b]);
  }
  const secsOf = (d: Beat[]) => d.reduce((t, b) => t + beatSeconds(b), 0) + LINE_GAP * Math.max(0, d.length - 1);
  for (let i = 0; i < drafts.length && drafts.length > 1; i++) {
    const d = drafts[i]!;
    if (secsOf(d) >= SHOT_MIN_SECONDS || d[0]?.visualBeat) continue;
    const prev = drafts[i - 1];
    const next = drafts[i + 1];
    if (prev && !prev[0]?.visualBeat && secsOf(prev) + LINE_GAP + secsOf(d) <= MERGE_MAX_SECONDS) {
      prev.push(...d);
      drafts.splice(i, 1);
      i--;
    } else if (next && !next[0]?.visualBeat && secsOf(next) + LINE_GAP + secsOf(d) <= MERGE_MAX_SECONDS) {
      next.unshift(...d);
      drafts.splice(i, 1);
      i--;
    }
  }
  const out: Shot[] = [];
  for (const d of drafts) {
    // The picture is the one planned for the beat that is on screen longest.
    const main = d.reduce((a, b) => (beatSeconds(b) > beatSeconds(a) ? b : a), d[0]!);
    const id = `${scene.id}-${main.visualBeat ?? main.id}`;
    const speaker = d.find((b) => b.who !== NARRATOR)?.who ?? "";
    out.push(withKept(kept.get(id), inOrder({
      id,
      beats: d.map((b) => b.id),
      prompt: main.picture,
      cast: main.cast,
      focusWords: main.focus,
      ...(main.size ? { size: main.size } : {}),
      move: { type: main.move ?? "push" },
    }, out, speaker)));
    if (secsOf(d) > SHOT_MAX_SECONDS) {
      const cid = `${id}-c`;
      out.push(withKept(kept.get(cid), inOrder({
        id: cid,
        beats: [],
        prompt: main.picture,
        cast: main.cast,
        focusWords: main.focus,
        move: { type: "push" },
        closer: true,
      }, out, speaker)));
    }
  }
  return out;
}

function withKept(old: Shot | undefined, fresh: Shot): Shot {
  if (!old) return fresh;
  // A picture already made for the same words is kept (never paid for twice).
  return old.prompt === fresh.prompt ? { ...fresh, picture: old.picture, move: { ...fresh.move, focus: old.move.focus ?? null, ...(old.move.face != null ? { face: old.move.face } : {}) } } : fresh;
}

export function beatSeconds(b: Beat | undefined): number {
  if (!b) return 0;
  if (b.voice && b.voice.seconds > 0) return b.voice.seconds;
  const words = String(b.say ?? "").trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1.2, (words / WORDS_PER_MINUTE) * 60);
}

/**
 * When every beat and shot plays, from the start of the book: a short lead-in, the quiet between lines,
 * a longer one between scenes. A closer picture takes the second half of its beat.
 */
export function timeScenes(scenes: Scene[]): void {
  let t = LEAD_IN;
  for (const sc of scenes) {
    sc.start = t;
    const beatStart = new Map<string, number>();
    for (const b of sc.beats) {
      beatStart.set(b.id, t);
      t += beatSeconds(b) + LINE_GAP;
    }
    const end = t - LINE_GAP;
    sc.seconds = Math.max(0, end - sc.start);
    const spokenFor = (s: Shot) => s.beats.reduce((n, id) => n + beatSeconds(sc.beats.find((x) => x.id === id)), 0) + LINE_GAP * Math.max(0, s.beats.length - 1);
    for (let i = 0; i < sc.shots.length; i++) {
      const s = sc.shots[i]!;
      if (s.closer) {
        // The second half of the picture before it: the same moment, closer.
        const prev = sc.shots[i - 1];
        s.start = prev ? (prev.start ?? sc.start) + spokenFor(prev) / 2 : sc.start;
      } else {
        s.start = beatStart.get(s.beats[0]!) ?? sc.start;
      }
      if (i === 0) s.start = sc.start;
    }
    for (let i = 0; i < sc.shots.length; i++) {
      const s = sc.shots[i]!;
      const next = sc.shots[i + 1];
      s.end = next ? next.start! : end + SCENE_GAP;
    }
    t = end + SCENE_GAP;
  }
}

// ── One move per picture ──────────────────────────────────────────────────────────────────────

/**
 * The moves for a scene's shots: a scene opens on its subject and pulls back to reveal; after that
 * the planned move is kept unless it repeats the one before, which then turns the other way. The
 * same rule as BeeZillaMotion.planMoves in the browser (scripts/test-video-book.ts checks they agree).
 */
export function planMoves(shots: Array<{ scene?: number | string; move?: MovePlan | null }>): MovePlan[] {
  const out: MovePlan[] = [];
  let prev: MovePlan | null = null;
  shots.forEach((s, i) => {
    const want = s.move?.type;
    const firstOfScene = i === 0 || shots[i - 1]!.scene !== s.scene;
    let type: MovePlan["type"];
    if (firstOfScene && !want) type = "pull";
    else if (want === "push" || want === "pull" || want === "pan") type = want;
    else type = prev?.type === "push" ? "pull" : "push";
    let dir: "left" | "right" = s.move?.dir === "left" ? "left" : "right";
    if (prev && type === prev.type) {
      if (type === "pan") dir = prev.dir === "left" ? "right" : "left";
      else type = type === "push" ? "pull" : "push";
    }
    const m: MovePlan = { type, focus: s.move?.focus ?? null };
    if (type === "pan") m.dir = dir;
    out.push(m);
    prev = m;
  });
  return out;
}

// ── Voices ────────────────────────────────────────────────────────────────────────────────────

export interface VoiceOption { name: string; gender: "male" | "female" | "any"; tone: string }

/**
 * The voices the speech model offers. The default list is OpenAI's gpt-audio voices (BeeZilla's
 * voice lane, voice.ts); a deployment on another speech model sets BZ_VB_VOICES to its own list
 * (JSON: [{ "name": "Orus", "gender": "male", "tone": "firm, warm narrator" }, …]).
 * The tone words come from the providers' own descriptions and reviews — BeeZilla can't hear them,
 * so it casts from what listeners report and records why (owner: "you can't hear the voices
 * yourself ... look at different reviews for different voices online").
 */
export const DEFAULT_VOICES: VoiceOption[] = [
  { name: "cedar", gender: "male", tone: "natural, deep and warm; steady narrator" },
  { name: "marin", gender: "female", tone: "natural, clear and warm; steady narrator" },
  { name: "ash", gender: "male", tone: "clear, firm, confident" },
  { name: "ballad", gender: "male", tone: "warm, expressive, gentle" },
  { name: "echo", gender: "male", tone: "smooth, calm, measured" },
  { name: "verse", gender: "male", tone: "expressive, dynamic, dramatic" },
  { name: "coral", gender: "female", tone: "warm, friendly, bright" },
  { name: "sage", gender: "female", tone: "calm, wise, soft" },
  { name: "shimmer", gender: "female", tone: "light, bright, young" },
  { name: "alloy", gender: "any", tone: "neutral, even, balanced" },
];

export function voiceList(env: Record<string, string | undefined> = process.env): VoiceOption[] {
  const raw = env.BZ_VB_VOICES;
  if (raw && raw.trim()) {
    try {
      const list = JSON.parse(raw) as unknown;
      if (Array.isArray(list)) {
        const clean = list
          .map((v) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {}))
          .filter((v) => typeof v.name === "string" && /^[\w.-]{1,40}$/.test(String(v.name)))
          .map((v) => ({
            name: String(v.name),
            gender: v.gender === "male" || v.gender === "female" ? (v.gender as "male" | "female") : ("any" as const),
            tone: String(v.tone ?? "").slice(0, 120),
          }));
        if (clean.length >= 2) return clean;
      }
    } catch {
      /* fall through to the default list */
    }
  }
  return DEFAULT_VOICES;
}

/** Unique provider voices available to characters after the actual narrator is reserved. */
export function bookVoiceCapacity(voices: VoiceOption[], preferred: Record<string, string> = {}) {
  const narrator = castVoices([], { gender: "male" }, voices, preferred).narrator;
  const available = [...new Map(voices.filter((v) => v.name !== narrator).map((v) => [v.name, v])).values()];
  return {
    narrator,
    total: available.length,
    male: available.filter((v) => v.gender === "male").length,
    female: available.filter((v) => v.gender === "female").length,
    any: available.filter((v) => v.gender === "any").length,
  };
}

/** Preserve visual cast and quoted text. Only characters with a distinct voice speak as themselves. */
export function enforceBookVoiceCapacity(
  cast: CastMember[],
  scenes: Array<Pick<Scene, "cast">>,
  voices: VoiceOption[],
  preferred: Record<string, string> = {},
): { narrator: string; demoted: string[]; shortGroups: string[] } {
  const score = (id: string) => scenes.filter((s) => s.cast.includes(id)).length;
  const importantFirst = [...cast].sort((a, b) => score(b.id) - score(a.id));
  const assigned = castVoices(importantFirst, { gender: "male" }, voices, preferred);
  // Groups use the same inventory; keep primary casts before optional extra voices.
  const groups = assigned.groupById;
  const demoted: string[] = [];
  for (const c of cast) {
    if (assigned.byId[c.id]) {
      c.voice = assigned.byId[c.id];
      if (groups?.[c.id]) c.groupVoices = groups[c.id];
      else delete c.groupVoices;
    } else {
      if (c.speaks) demoted.push(c.id);
      c.speaks = false;
      delete c.voice;
      delete c.groupVoices;
    }
  }
  return { narrator: assigned.narrator, demoted, shortGroups: assigned.short.filter((id) => !demoted.includes(id)) };
}

/**
 * A voice for the narrator and for every character who speaks: the same voice everywhere, never one
 * voice for two characters, a woman never voiced by a man's voice nor a man by a woman's, and the
 * narrator only ever the narrator. A voice the person (or an earlier book) already gave a character
 * is kept. When there are more speakers than voices, the ones left are cast but flagged, never
 * silently doubled.
 */
const TONE_FAMILIES = [
  ["deep", "resonant", "majestic", "weighty", "authoritative", "authority", "firm", "confident"],
  ["gentle", "soft", "tender", "warm", "comforting"],
  ["calm", "smooth", "measured", "steady", "deliberate"],
  ["dramatic", "dynamic", "expressive", "urgent", "forceful", "energetic"],
  ["light", "bright", "friendly", "young", "cheerful"],
  ["clear", "plain", "neutral", "balanced", "even"],
];
function toneFit(direction: string, tone: string): number {
  const wanted = new Set(direction.toLowerCase().match(/[a-z]+/g) ?? []);
  const offers = new Set(tone.toLowerCase().match(/[a-z]+/g) ?? []);
  let score = [...wanted].filter((w) => offers.has(w)).length * 4;
  for (const family of TONE_FAMILIES) {
    if (family.some((w) => wanted.has(w)) && family.some((w) => offers.has(w))) score += 2;
  }
  return score;
}
type VoiceGender = CastMember["gender"];
export interface VoiceEdit { voice?: unknown; gender?: unknown; direction?: unknown }

/** Resolve provider IDs or ordinary casting directions; descriptors never become stored IDs. */
export function resolveRoleVoice(edit: VoiceEdit, voices: VoiceOption[], unavailable: Set<string>, role: "narrator" | "character", fallbackGender: VoiceGender = "any"): string | undefined {
  const request = String(edit.voice ?? "").trim();
  const direction = [edit.direction, request].filter(Boolean).join(" ");
  const described = direction.toLowerCase();
  const gender = edit.gender === "female" || edit.gender === "male" || edit.gender === "any" ? edit.gender
    : /\b(?:female|woman|women|feminine)\b/.test(described) ? "female"
    : /\b(?:male|man|men|masculine)\b/.test(described) ? "male" : fallbackGender;
  const named = voices.find((v) => v.name.toLowerCase() === request.toLowerCase() && !unavailable.has(v.name));
  // A real voice name is an explicit choice; a gender descriptor instead requires a matching voice.
  if (named && (edit.gender !== "female" && edit.gender !== "male" || named.gender === edit.gender)) return named.name;
  return voices.filter((v) => !unavailable.has(v.name) && (gender === "any" || v.gender === gender))
    .sort((a, b) =>
      (role === "character" ? Number(/steady narrator/i.test(a.tone)) - Number(/steady narrator/i.test(b.tone)) : 0) ||
      toneFit(direction, b.tone) - toneFit(direction, a.tone) ||
      (role === "narrator" ? Number(/steady narrator/i.test(b.tone)) - Number(/steady narrator/i.test(a.tone)) : 0))[0]?.name;
}

export function castVoices(
  cast: Array<Pick<CastMember, "id" | "speaks" | "gender" | "voice" | "direction" | "group" | "groupVoices">>,
  narrator: { voice?: string; gender?: "male" | "female" | "any" },
  voices: VoiceOption[] = voiceList(),
  preferred: Record<string, string> = {},
): { narrator: string; byId: Record<string, string>; groupById: Record<string, string[]>; short: string[] } {
  const taken = new Set<string>();
  const byId: Record<string, string> = {};
  const groupById: Record<string, string[]> = {};
  const short: string[] = [];
  const known = new Set(voices.map((v) => v.name));
  const matches = (name: string, gender: "male" | "female" | "any") => voices.some((v) =>
    v.name === name && (gender === "any" || v.gender === gender || v.gender === "any"));
  const free = (name: string | undefined): name is string => !!name && known.has(name) && !taken.has(name);
  const pick = (gender: CastMember["gender"], direction?: string, character = false): string | null => {
    const fits = voices.filter((v) => free(v.name) && (gender === "any" || v.gender === gender || v.gender === "any"));
    const ranked = fits.sort((a, b) =>
      (character ? Number(/steady narrator/i.test(a.tone)) - Number(/steady narrator/i.test(b.tone)) : 0) ||
      toneFit(direction ?? "", b.tone) - toneFit(direction ?? "", a.tone) ||
      Number(b.gender === gender) - Number(a.gender === gender));
    return ranked[0]?.name ?? null;
  };
  const wanted = narrator.voice ?? preferred[NARRATOR];
  const nv = free(wanted) ? wanted : pick(narrator.gender ?? "male") ?? pick("any") ?? voices[0]!.name;
  taken.add(nv);
  const speakers = cast.filter((c) => c.speaks && !isNarratorAlias(c.id));
  // Reserve explicit voices before automatic casting. Never let a group displace a soloist.
  for (const c of speakers) {
    const want = c.voice ?? preferred[c.id];
    if (free(want) && matches(want, c.gender)) { byId[c.id] = want; taken.add(want); }
  }
  for (const c of speakers) {
    if (!byId[c.id]) {
      const v = c.voice && !known.has(c.voice)
        ? resolveRoleVoice({ voice: c.voice, direction: c.direction }, voices, taken, "character", c.gender)
        : pick(c.gender, c.direction, true);
      if (v) { byId[c.id] = v; taken.add(v); }
      else short.push(c.id);
    }
  }
  for (const c of speakers) {
    if (!c.group || !byId[c.id]) continue;
    const group = [byId[c.id]!];
    for (const want of c.groupVoices ?? []) {
      if (group.length === 3) break;
      if (free(want)) { group.push(want); taken.add(want); }
    }
    groupById[c.id] = group;
  }
  // Each group gets a second distinct voice before any group takes a third.
  for (const count of [2, 3]) for (const c of speakers) {
    const group = groupById[c.id];
    if (!group || group.length >= count) continue;
    const v = pick(c.gender, c.direction, true);
    if (v) { group.push(v); taken.add(v); }
  }
  for (const [id, group] of Object.entries(groupById)) if (group.length < 2) short.push(id);
  return { narrator: nv, byId, groupById, short };
}

/** Two speakers on one voice is a mistake the book must not ship with. */
export function voiceCollisions(byId: Record<string, string>, narrator: string): string[] {
  const seen = new Map<string, string>([[narrator, NARRATOR]]);
  const out: string[] = [];
  for (const [id, v] of Object.entries(byId)) {
    if (seen.has(v)) out.push(`${id} and ${seen.get(v)} share the voice ${v}`);
    else seen.set(v, id);
  }
  return out;
}

// ── Pictures: the words sent to the picture maker ───────────────────────────────────────────

/**
 * A character sheet. Owner: "All character sheets should show the body only and have a separate
 * section for the head enlarged. So you get lots of detail in the head, and it doesn't try to take
 * that detail from the different bodies." The views and the plain background follow what worked in
 * the Bible productions (four views and a head close-up, critiqued until right) and the December 2026
 * practice (one hero, the same single character in every panel, locked colours, nothing in the hands).
 */
const PAINTED = /\b(?:paint\w*|oils?[- ]on[- ]\w+|in oils?\b(?![- ]?lamp)|(?:classical|renaissance|baroque|dutch|old[- ]masters?|rich|dark) oils?\b(?![- ]?lamp)|oil (?:portrait|panel|sketch|stud)\w*|frescoe?s?|murals?|tempera|gouache|etchings?|in (?:pastels|charcoal|ink)|(?:pastel|charcoal|ink|pencil|crayon) (?:wash|drawing|sketch|portrait|illustration|style|art)\w*|manga|illustrat\w*|cartoon\w*|anime|animated|animation|drawn|drawings?|sketch\w*|watercolou?rs?|comics?|storybook|tapestry|stained[- ]glass|mosaic|3-?d|cgi|clay\w*|pixel\w*|engraving\w*|woodcut\w*|puppets?|lego)\b/i;
/** What a look asks for, with what it rules out taken away ("like a real film, not oil paintings"). */
const wantedLook = (look: string) => String(look ?? "").replace(/\b(?:not|never|no|without|isn['’]t|instead of|rather than)\b[^.,;]*/gi, " ");
/** Does this look (or do these words) ask for something painted, drawn or modelled? */
export function paintedLook(words: string): boolean { return PAINTED.test(wantedLook(words)); }
/** The look of every picture when nobody asked for another: the owner's rule for these productions. */
export const PHOTO_LOOK = "realistic cinematic photographs, like stills from a real film, natural light";
/** Are this book's pictures photographs? */
export function photoLook(look: string): boolean {
  return !paintedLook(look) && /\b(?:photo\w*|realis\w*|cinematic|film|movie|live[- ]action|true to life)\b/i.test(wantedLook(look));
}
/** Said to the picture maker outright: "realistic" alone came back as a drawing for one sheet in three (25 Dec 2026). */
function photoLine(p: Pillars): string {
  return photoLook(p.look) ? "This is a real photograph, taken with a film camera: true skin, hair, cloth and light. Not a painting, not a drawing, not an illustration, not a 3D render." : "";
}

export function sheetPrompt(c: CastMember, p: Pillars): string {
  const style = [`${p.look}. ${p.era ? `Time and place: ${p.era}.` : ""}`.trim(), photoLine(p)].filter(Boolean).join("\n");
  if (c.kind === "object" || c.kind === "place") {
    return [
      `Reference sheet for ${c.name}, to keep it exactly the same in every later picture.`,
      `Wide landscape image, 16:9, plain light-grey background, even soft light.`,
      `Left two-thirds: ${c.name} shown whole from four angles (front, three-quarter, side, from above), at the same scale, nothing cut off at the edges.`,
      `Right third: one large close-up of its most distinctive detail, showing every material and marking clearly.`,
      `What it is: ${c.look}.`,
      style,
      rulesLine(p),
      `No words, letters, numbers or labels anywhere in the image.`,
    ].filter(Boolean).join("\n");
  }
  return [
    `Character sheet for ${c.name}, to keep this exact ${c.kind === "creature" ? "creature" : "person"} the same in every later picture.`,
    `Wide landscape image, 16:9, plain light-grey background, even soft studio light.`,
    `Left two-thirds — THE BODY: the same single ${c.kind === "creature" ? "creature" : "person"} full length in four views side by side (front, three-quarter, side, back), at the same scale, standing relaxed, feet visible, hands empty and relaxed, nothing cut off at the edges. Same clothes and colours in every view.`,
    `Right third — THE HEAD, ENLARGED: a large head-and-shoulders close-up from the front, and a smaller three-quarter head view, showing every detail of the face, eyes, ${c.kind === "creature" ? "features" : "hair and beard"} sharply${c.kind === "person" ? ", wearing the same head covering as the bodies when they wear one" : ""}. All the face detail lives here, so the small bodies need none of it.`,
    `Who: ${c.look}.`,
    c.head ? `Face and head: ${c.head}.` : "",
    c.age ? `Age: ${c.age}.` : "",
    style,
    `Correct anatomy: ${c.kind === "creature" ? "exactly the limbs, wings and faces described, counted twice" : "two arms, two hands, five fingers on each hand, joints bending the right way"}.`,
    rulesLine(p),
    `No words, letters, numbers or labels anywhere in the image.`,
  ].filter(Boolean).join("\n");
}

/**
 * One scene picture. Each attached picture is named for what it gives (December 2026 practice:
 * "Image 1 supplies the face, hair and clothing…"), the subject comes first with an action from the
 * words, and there is room around the subject because the camera will move.
 */
export function shotPrompt(
  shot: Shot,
  scene: Scene,
  p: Pillars,
  refs: Array<{ role: "sheet" | "previous"; name?: string }>,
  people: ShotPerson[] = [],
): string {
  const lines: string[] = [];
  refs.forEach((r, i) => {
    if (r.role === "sheet") lines.push(`Image ${i + 1} is the reference sheet for ${r.name}: use ${r.name} exactly as on it — same face, ${/object|place/.test(r.name ?? "") ? "" : "hair, "}clothes and colours.`);
    else lines.push(`Image ${i + 1} is the previous picture in this scene: keep the place, the light and the props continuous, but change how close the camera is and the action. The camera stays on the same side of the people.`);
  });
  if (shot.closer && !shot.size) lines.push(`A detail from this same moment; focus on ${shot.focusWords || "a different subject"}, not the previous picture's subject.`);
  lines.push(
    `One wide cinematic picture, landscape 16:9. ${shot.prompt}`,
    sidesLine(shot, scene, people),
    framingLine(shot),
    `Scene: ${scene.title}. Feeling: ${scene.emotion}.`,
    `${p.look}. ${p.era ? `Time and place: ${p.era}.` : ""}`.trim(),
    photoLine(p),
    p.palette.length ? `Colour feel: ${p.palette.join(", ")}.` : "",
    `Keep the main subject (${shot.focusWords || "the subject"}) fully in frame with space around it — the camera will slowly zoom or pan. At most two main subjects.`,
    rulesLine(p),
    `No words, letters, numbers, captions or watermarks in the image.`,
  );
  return lines.filter(Boolean).join("\n").slice(0, 3900);
}

/** How close the picture is taken, in words the picture maker keeps to (absent on older books). */
function framingLine(shot: Shot): string {
  const what = shot.focusWords || "the main subject";
  switch (shot.size) {
    case "face": return `Framing: a close shot, as in a film. ${what[0]!.toUpperCase()}${what.slice(1)} fills about a third of the picture's height from hair to chin: head and shoulders only, the whole head well inside the picture, the eyes on someone or something in the scene and never on the camera, the place soft behind. Nobody is shown full length.`;
    case "medium": return "Framing: a medium shot from the waist up. Every face is turned so that it can be seen, each about a quarter of the picture's height, all heads well inside the picture.";
    case "wide": return "Framing: a wide shot of the place, with whoever is in it large enough to know and well inside the edges.";
    case "detail": return `Framing: a close detail of ${what}, large, in the middle of the picture.`;
    default: return "";
  }
}

function rulesLine(p: Pillars): string {
  return p.rules.length ? `Rules: ${p.rules.slice(0, 8).join(" ")}` : "";
}

// ── Music ─────────────────────────────────────────────────────────────────────────────────────

/**
 * Words for one scene's music: original, instrumental, the scene's own feelings, the book's musical
 * world (the instruments of the time and place when nothing else is known), and never the same
 * piece twice (the earlier scenes' cues are named so this one differs).
 */
export function musicPrompt(scene: Scene, p: Pillars, seconds: number, earlier: string[]): string {
  return [
    `Original instrumental underscore for a narrated scene, about ${Math.round(seconds)} seconds. No vocals, no singing, no lyrics.`,
    `Feeling: ${scene.emotion}. ${p.feel ? `The whole book feels ${p.feel}.` : ""}`,
    `Musical world: ${p.music}.`,
    `It sits under a voice: sparse, warm, restrained, leaving space for the words; no sudden hits, no creepy sounds, no static.`,
    `Change with the feeling: darker, slower and lower where the words are hard; lighter where they lift.`,
    earlier.length ? `Different from the earlier scenes' music (${earlier.slice(-3).join("; ")}): another lead instrument or tempo.` : "",
    `A gentle start and a real ending or fade.`,
  ].filter(Boolean).join(" ").slice(0, 1900);
}

// ── The timeline the player plays ───────────────────────────────────────────────────────────

export interface Timeline {
  v: 1;
  id: string;
  title: string;
  subtitle: string;
  width: number;
  height: number;
  fps: number;
  duration: number;
  madeUntil: number;
  complete: boolean;
  palette: { bg: string; text: string; accent: string };
  font: string;
  shots: Array<{ id: string; scene: number; start: number; end: number; fade: number; url: string; w: number; h: number; move: MovePlan; title: string; clip?: { url: string; seconds: number } }>;
  voice: Array<{ id: string; start: number; dur: number; url: string; speaker: string; text: string }>;
  music: Array<{ id: string; start: number; end: number; url: string; gain: number; fadeIn: number; fadeOut: number }>;
  captions: Array<{ start: number; end: number; text: string }>;
  chapters: Array<{ start: number; title: string }>;
}

export const CROSSFADE = 0.6;
/** Music about 20 dB under the voice (the owner's "about 20 LU under the voice"). */
export const MUSIC_GAIN = 0.1;

/**
 * The timeline: every made scene in order, up to the first scene not yet finished. The player plays
 * what's made while the rest is still being made.
 */
export function buildTimeline(id: string, data: BookData, colours: { bg?: string; text?: string; accent?: string } = {}, font = "Inter"): Timeline {
  timeScenes(data.scenes);
  const names = new Map<string, string>([[NARRATOR, "Narrator"], ...data.cast.map((c) => [c.id, c.name] as [string, string])]);
  const shots: Timeline["shots"] = [];
  const voice: Timeline["voice"] = [];
  const music: Timeline["music"] = [];
  const captions: Timeline["captions"] = [];
  const chapters: Timeline["chapters"] = [];
  let madeUntil = 0;
  let ended = false;
  for (const sc of data.scenes) {
    if (sc.state !== "done" || ended) { ended = true; continue; }
    const scStart = sc.start ?? 0;
    const scEnd = scStart + (sc.seconds ?? 0);
    chapters.push({ start: round2(scStart), title: `Scene ${sc.n} · ${sc.title}` });
    let t = scStart;
    for (const b of sc.beats) {
      const secs = beatSeconds(b);
      if (b.voice) {
        voice.push({ id: b.id, start: round2(t), dur: round2(secs), url: b.voice.url, speaker: b.voice.spokenBy?.map(id => names.get(id) ?? id).join(" and ") || (b.who === NEUTRAL_CROWD ? "Crowd" : names.get(b.who) ?? b.who), text: b.say });
        for (const cue of captionCues(b.say, t, secs)) captions.push(cue);
      }
      t += secs + LINE_GAP;
    }
    // The camera only goes in or out, never sideways (owner, 2026-12-26: "It should always be a one direction pan out").
    const moves = planMoves(sc.shots.map((s) => ({ scene: sc.n, move: s.move.type === "pan" ? null : s.move })));
    sc.shots.forEach((s, i) => {
      if (!s.picture) return;
      // The very first picture is up from the first frame (the voice starts a moment later), so a
      // paused player shows it, never a black screen.
      const first = shots.length === 0;
      shots.push({
        id: s.id,
        scene: sc.n,
        start: first && sc.n === 1 && i === 0 ? 0 : round2(s.start ?? scStart),
        end: round2(s.end ?? scEnd),
        fade: CROSSFADE,
        url: s.picture.url,
        w: s.picture.w ?? 1920,
        h: s.picture.h ?? 1080,
        move: { ...moves[i]!, focus: s.move.focus ?? null, face: onAFace(s.move) },
        title: s.focusWords || sc.title,
        ...(clipOf(s)?.url ? { clip: { url: clipOf(s)!.url!, seconds: clipOf(s)!.seconds } } : {}),
      });
    });
    if (sc.music && !data.musicOff) {
      music.push({ id: `m-${sc.id}`, start: round2(Math.max(0, scStart - 0.4)), end: round2(scEnd + SCENE_GAP), url: sc.music.url, gain: MUSIC_GAIN, fadeIn: 2, fadeOut: 3 });
    }
    madeUntil = scEnd + SCENE_GAP;
  }
  // A missing first picture never leaves a black screen: the first one that was made is up from the start.
  if (shots.length) shots[0]!.start = 0;
  // Keep a good frame through missing shots or scenes. The camera is told how long the picture is really up,
  // the fade into the next one included: its move lasts exactly that long.
  for (let i = 0; i < shots.length; i++) {
    const shot = shots[i]!, last = i === shots.length - 1;
    shot.end = Math.max(shot.end, shots[i + 1]?.start ?? round2(madeUntil));
    shot.move.seconds = round2(shot.end - shot.start + (last ? 0 : shot.fade));
  }
  const complete = data.scenes.length > 0 && data.scenes.every((s) => s.state === "done");
  return {
    v: 1,
    id,
    title: data.brief.title,
    subtitle: data.brief.subtitle,
    width: 1920,
    height: 1080,
    fps: 30,
    duration: round2(madeUntil),
    madeUntil: round2(madeUntil),
    complete,
    palette: { bg: colours.bg || "#0A0A0A", text: colours.text || "#FFFFFF", accent: colours.accent || "#FFC107" },
    font,
    shots,
    voice,
    music,
    captions,
    chapters,
  };
}

/**
 * Is the focus a face? Books made before 25 December 2026 don't say; their focus was asked for as "the
 * box around their face and head", so a box of a face's size is one.
 */
export function onAFace(move: MovePlan): boolean {
  const f = move.focus;
  return Boolean(f) && (move.face ?? (f!.h >= 0.04 && f!.h <= 0.5 && f!.w <= 0.5));
}

/** Caption cues for one spoken beat: short pieces of about 12 words, timed by their share of the words. */
export function captionCues(text: string, start: number, seconds: number): Array<{ start: number; end: number; text: string }> {
  const words = String(text ?? "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (!words.length || seconds <= 0) return [];
  const pieces: string[][] = [];
  let cur: string[] = [];
  for (const w of words) {
    cur.push(w);
    const len = cur.join(" ").length;
    if (len >= 70 || (len >= 38 && /[.,;:!?]$/.test(w))) { pieces.push(cur); cur = []; }
  }
  if (cur.length) pieces.push(cur);
  const total = words.length;
  let at = start;
  return pieces.map((p) => {
    const d = (p.length / total) * seconds;
    const cue = { start: round2(at), end: round2(at + d), text: p.join(" ") };
    at += d;
    return cue;
  });
}

export function toVtt(captions: Timeline["captions"]): string {
  const stamp = (s: number) => {
    const ms = Math.max(0, Math.round(s * 1000));
    const h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000), sec = Math.floor((ms % 60000) / 1000), r = ms % 1000;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(sec).padStart(2, "0")}.${String(r).padStart(3, "0")}`;
  };
  const body = captions.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text.replace(/-->/g, "→")}`).join("\n\n");
  return `WEBVTT\n\n${body}${body ? "\n" : ""}`;
}

// ── The Idea Board ───────────────────────────────────────────────────────────────────────────

export interface BoardCard { id: string; kind: string; title: string; body?: string; url?: string; contentType?: string; x: number; y: number; w?: number; h?: number; state?: string; book?: string; style?: string }
export interface BoardLink { id: string; from: string; to: string; label?: string }

/** A short, stable prefix for this book's cards (board card ids are at most 40 characters). */
export function cardPrefix(bookId: string): string {
  return `vb${bookId.replace(/[^A-Za-z0-9]/g, "").slice(-8)}`;
}

const COL = 300;          // a scene column
const SHEET_W = 300;
const SHOT_W = 240;

/**
 * What an unstarted sheet card says when the book is not running (QA bug E). The book will not
 * make this sheet at a budget hold, a quota or provider hold, a stop, a failure or once it is done —
 * so the card waits, honestly, instead of spinning. `heldFor` shapes the hold wording.
 */
function sheetWaitLine(bookState: string | undefined, heldFor: string | null | undefined): string {
  const s = bookState ?? "running";
  if (s === "held") {
    if (heldFor === "quota") return "Waiting for today's picture or music limit — made next when it resets";
    if (heldFor === "provider") return "Waiting for the picture maker — made next when it answers";
    if (heldFor === "budget") return "Waiting for the budget — made next when the book goes again";
    return "Waiting for your answer — made next when the book goes again";
  }
  if (s === "stopped") return "Waiting — the book is stopped; made if it goes again";
  if (s === "failed") return "Waiting — the book stopped by a problem; made if it goes again";
  if (s === "done") return "The book is finished — this sheet was not made";
  return "Waiting — made next when the book goes again";
}

/**
 * Where the storyboard sits: a heading and the player on top, then the pillars and questions, the
 * character and object sheets in a row, the scenes left to right under them (Scene 1, Scene 2, …),
 * and each scene's pictures under its card. A line runs from every sheet to every scene the
 * character is in, like a mind map, so the person sees what feeds what and can change it. Placed
 * from `origin` (to the right of anything already on the board); ids are stable, so drawing it again
 * moves nothing the person moved and never duplicates a card.
 */
export function layoutBoard(
  bookId: string,
  data: BookData,
  origin: { x: number; y: number },
  opts: { playerState?: string; status?: string; bookState?: string; heldFor?: string | null } = {},
): { cards: BoardCard[]; links: BoardLink[]; area: string } {
  const p = cardPrefix(bookId);
  const cards: BoardCard[] = [];
  const links: BoardLink[] = [];
  const x0 = origin.x, y0 = origin.y;
  const sceneCount = Math.max(1, data.scenes.length);
  const width = Math.max(1100, 60 + sceneCount * COL + 40);
  // The player card is about 470 px tall (its picture is 16:9 at 520 wide, plus its controls): the
  // sheets start below it so nothing covers its Play button.
  const sheetsY = y0 + 640;
  const scenesY = sheetsY + 330;
  const audioOnly = data.brief.format === "audiobook";
  const bookTitle = data.brief.title || (audioOnly ? "Audiobook" : "Video book");
  cards.push({ id: `${p}-title`, kind: "note", style: "heading", title: bookTitle, x: x0 + 30, y: y0 + 24 });
  // The player is never marked "running": a running card is drawn dimmed and pulsing, and the first
  // scene must be watchable (and its Play button still) while the rest is made.
  cards.push({
    id: `${p}-play`, kind: "videobook", book: bookId, title: `${bookTitle} — ${audioOnly ? "listen" : "watch"}`,
    body: opts.status ?? "", x: x0 + 30, y: y0 + 90, w: 520,
  });
  cards.push({ id: `${p}-pillars`, kind: "note", title: "Pillars: look, feel, voice", body: pillarsText(data), x: x0 + 590, y: y0 + 90 });
  cards.push({ id: `${p}-questions`, kind: "note", title: "Questions while I work", body: questionsText(data), x: x0 + 830, y: y0 + 90 });
  // A sheet not started is only "working" while the book is actually running. At a budget hold,
  // stopped, failed or done it never starts — showing WORKING there is a lie (QA bug E, room 17135:
  // two sheet cards spun for 25 min at the hold). The caller passes the raw row.status here; opts.status
  // is the player card's display text, not the book status.
  const bookRunning = (opts.bookState ?? "running") === "running";
  data.cast.forEach((c, i) => {
    const id = `${p}-cast-${slug(c.id, 16)}`;
    // Audiobooks cast voices and do not make picture sheets. Keep these cards plain even while
    // running or held, and if this cast was reused from a visual book.
    if (audioOnly) {
      cards.push({
        id, kind: "note",
        title: `${c.speaks ? "Voice" : c.kind === "object" ? "Object" : c.kind === "place" ? "Place" : "Character"} · ${c.name}`,
        body: c.speaks ? [c.look, `Voice: ${c.voice || "Not chosen yet"}${c.direction ? ` — ${c.direction}` : ""}`].filter(Boolean).join("\n") : c.look,
        x: x0 + 30 + i * (SHEET_W + 20), y: sheetsY,
      });
      return;
    }
    const noPicture = !c.sheet && c.sheetFailed;
    cards.push({
      id,
      kind: c.sheet ? "image" : "note",
      title: `${c.kind === "object" || c.kind === "place" ? "Object sheet" : noPicture && c.speaks ? "Voice" : "Character sheet"} · ${c.name}`,
      body: c.sheet ? undefined : noPicture ? `${c.look}${c.voice ? `\nVoice: ${c.voice}${c.direction ? ` — ${c.direction}` : ""}` : ""}` : bookRunning ? `Making the sheet…\n${c.look}` : `${sheetWaitLine(opts.bookState, opts.heldFor)}\n${c.look}`,
      url: c.sheet?.url,
      contentType: c.sheet ? "image/jpeg" : undefined,
      state: c.sheet || noPicture ? undefined : bookRunning ? "running" : "waiting",
      x: x0 + 30 + i * (SHEET_W + 20),
      y: sheetsY,
      w: c.sheet ? SHEET_W : undefined,
    });
  });
  data.scenes.forEach((sc, i) => {
    const sid = `${p}-scene-${sc.n}`;
    const sx = x0 + 30 + i * COL;
    // Only the scene being made now shows as working; planned and made ones stay plain.
    const making = sc.state === "written" || sc.state === "voiced" || sc.state === "pictured";
    cards.push({ id: sid, kind: "note", title: `Scene ${sc.n} · ${sc.title}`, body: sceneText(sc, data), x: sx, y: scenesY, state: making ? "running" : undefined });
    for (const castId of sc.cast) {
      const cid = `${p}-cast-${slug(castId, 16)}`;
      if (data.cast.some((c) => c.id === castId)) links.push({ id: `${p}-l-${slug(castId, 12)}-${sc.n}`, from: cid, to: sid });
    }
    let y = scenesY + 260;
    sc.shots.forEach((s, j) => {
      if (!s.picture && !s.failed) return;
      const id = `${p}-shot-${sc.n}-${j}`;
      cards.push({
        id,
        kind: s.picture ? "image" : "note",
        title: s.focusWords ? `${sc.n}.${j + 1} · ${s.focusWords}`.slice(0, 120) : `Shot ${sc.n}.${j + 1}`,
        url: s.picture?.url,
        contentType: s.picture ? "image/jpeg" : undefined,
        body: s.picture ? undefined : `This picture didn't work: ${s.failed}`,
        state: s.picture ? undefined : "failed",
        x: sx,
        y,
        w: s.picture ? SHOT_W : undefined,
      });
      y += 190;
    });
  });
  const lowest = Math.max(scenesY + 300, ...cards.map((c) => c.y + (c.kind === "image" ? 220 : 160)));
  const area = `${p}-area`;
  const areaTitle = audioOnly
    ? (data.brief.title ? `Audiobook · ${data.brief.title}` : "Audiobook")
    : `Video book · ${data.brief.title || ""}`;
  cards.unshift({ id: area, kind: "area", title: areaTitle.slice(0, 200), x: x0, y: y0, w: width, h: lowest - y0 + 60 });
  return { cards, links, area };
}

export function pillarsText(d: BookData): string {
  const p = d.pillars;
  return [
    `For: ${d.brief.audience}`,
    `Look: ${p.look}`,
    p.era ? `Time and place: ${p.era}` : "",
    `Feel: ${p.feel}`,
    `Emotion: ${p.emotion}`,
    `Writing: ${p.writing}`,
    `Music: ${d.musicOff ? "No music" : p.music}`,
    p.palette.length ? `Colours: ${p.palette.join(", ")}` : "",
    p.brand ? `Brand: ${p.brand}` : "",
    p.rules.length ? `Rules: ${p.rules.join(" · ")}` : "",
    "",
    "Change anything here and I'll follow it from the next picture on.",
  ].filter((l) => l !== "").join("\n").slice(0, 3900);
}

export const DEFAULT_BOOK_MUSIC = "warm acoustic instruments that suit the time and place";

/** Do not interpret the words of a quoted script as the person's music instruction. */
export function explicitBookMusic(words: string, answer = false): boolean | undefined {
  const text = String(words ?? "").replace(/“[^”]*”|"[^"]*"|‘[^’]*’/g, " ").replace(/(^|[\s([:])'[^'\n]*'(?=$|[\s).,!?;:])/g, "$1 ").replace(/’/g, "'").trim();
  const music = "(?:(?:background|instrumental|original)\\s+)?(?:music|soundtrack|score)";
  const start = "(?:^|[.!?;,\\n—]\\s*)(?:(?:actually|but|and|now|oh|wait)[,\\s]+)*(?:please\\s+)?";
  // What may follow the instruction and still leave it one: a reason, "or sound effects", which book.
  const tail = "(?:\\s+(?:at all|whatsoever|of any kind|either|please|in it|in (?:the|this|my) (?:audio ?book|video ?book|book|video|recording)|(?:or|and|nor)\\s+(?:any\\s+)?(?:sound effects?|effects|sfx)|(?:to\\s+(?:save|keep|leave|spend)|so\\s+(?:that|i|we|it|the)|because)\\b[^.!?;,\\n]*))*(?=$|[.!?;,\\n—])";
  const off = `${start}(?:no\\s+${music}|(?:remove|omit|skip)\\s+(?:the\\s+)?${music}|(?:i\\s+)?(?:do not|don't|dont)\\s+(?:want|add|use|include|play)\\s+(?:any\\s+|the\\s+)?${music}|keep\\s+(?:the\\s+)?${music}\\s+off|(?:turn|switch)\\s+(?:the\\s+)?${music}\\s+off|${music}\\s+off|(?:just|only)\\s+(?:the\\s+)?(?:voices?|narration)|(?:voices?|narration)\\s+only)${tail}`;
  // "without music" is an instruction after the book, the reading or a comma, not inside a story ("a village without music").
  const modifier = `(?:^|[.!?;,\\n]|\\b(?:it|this|one|read(?:ing)?|voices?|narrator|narration|audio ?book|video ?book|book|video)\\b|\\d)\\s*(?:(?:but|just|and)\\s+)?(?:with no|without)\\s+(?:any\\s+)?${music}${tail}`;
  const on = `${start}(?:add|include|restore|bring back|use)\\s+(?:the\\s+|some\\s+)?${music}(?:\\s+again)?(?:\\s+please)?(?=$|[.!?;,\\n—])|\\b(?:turn|switch)\\s+(?:the\\s+)?${music}\\s+on\\b`;
  // The person's last word on it wins ("No music. Actually, add music.").
  const last = (source: string) => [...text.matchAll(new RegExp(source, "gi"))].at(-1)?.index ?? -1;
  const bare = answer && /^(?:no|none|silent|no music|no background music|no,? just voices|voices only|narration only)[.!]?$/i.test(text);
  const offAt = Math.max(last(off), last(modifier), bare ? 0 : -1), onAt = last(on);
  if (offAt >= 0 && offAt >= onAt) return false;
  return onAt >= 0 || answer && !!text ? true : undefined;
}

/** A model's default can choose instruments, never turn music off for the person. */
export function bookMusicWorld(value: string): string {
  const text = String(value ?? "").trim();
  return !text || explicitBookMusic(text) !== undefined || /^(?:no (?:background |instrumental )?(?:music|soundtrack|score)|without (?:background )?music|none|silent|silence|off|yes)(?:\b|$)/i.test(text) ? DEFAULT_BOOK_MUSIC : text;
}

export function questionsText(d: BookData): string {
  const open = d.questions.filter((q) => !q.answer);
  if (!open.length) return "All answered — thank you. Tell me anytime if you want something different.";
  return [
    "I'm going ahead with my best guess for each; answer any in Talk and I'll follow it.",
    "",
    ...open.slice(0, 6).map((q, i) => {
      const guess = q.why.replace(/^I'm going with:\s*/i, "").trim() || q.options[0] || "Not decided yet";
      return `${i + 1}. ${q.ask}${q.options.length ? ` (${q.options.join(" / ")})` : ""}\nI'm going with: ${guess}`;
    }),
  ].join("\n").slice(0, 3900);
}

export function sceneText(sc: Scene, d: BookData): string {
  const who = sc.cast.map((id) => d.cast.find((c) => c.id === id)?.name ?? id).join(", ");
  const head = [sc.summary, sc.emotion ? `Feeling: ${sc.emotion}` : "", who ? `With: ${who}` : ""].filter(Boolean).join("\n");
  const beats = sc.beats.slice(0, 14).map((b, i) => `${i + 1}. ${b.who === NARRATOR ? "" : `${d.cast.find((c) => c.id === b.who)?.name ?? b.who}: `}${b.say}`);
  const state = sc.state === "done" ? "Made." : sc.state === "planned" ? "Planned — I'll write it soon." : "Making it now…";
  return [head, "", ...beats, beats.length < sc.beats.length ? `… and ${sc.beats.length - beats.length} more lines` : "", "", state].filter((l, i, a) => !(l === "" && a[i - 1] === "")).join("\n").slice(0, 3900);
}

// ── A website's colours ───────────────────────────────────────────────────────────────────────

/** A website or domain named in their words ("for greenacres.org", "https://shop.example.com"), never an email. */
export function domainIn(words: string): string | null {
  const t = String(words ?? "").replace(/\S+@\S+/g, " ");
  const m = /\b((?:https?:\/\/)?(?:[a-z0-9-]+\.)+(?:com|org|net|io|co|ai|app|dev|edu|gov|church|shop|store|us|uk|ca|au|de|fr|nl|info|biz|me|tv)(?:\/[^\s)]*)?)/i.exec(t);
  return m ? m[1]!.replace(/[.,;:!?)]+$/, "") : null;
}

/**
 * The colours a page is dressed in: its declared theme colour first, then the hex colours its own styles
 * use most, leaving out near-white, near-black and greys (unless the page is nothing but those).
 * Owner: "let's say it's a green and white domain. Everything should absorb that feel."
 */
export function coloursFromHtml(html: string, max = 4): string[] {
  const h = String(html ?? "").slice(0, 600_000);
  const out: string[] = [];
  const theme = /<meta[^>]+name=["']theme-color["'][^>]*content=["'](#[0-9a-f]{3,8})["']/i.exec(h) || /<meta[^>]+content=["'](#[0-9a-f]{3,8})["'][^>]*name=["']theme-color["']/i.exec(h);
  const norm = (c: string) => {
    let x = c.toLowerCase().replace(/^#/, "");
    if (x.length === 3 || x.length === 4) x = x.slice(0, 3).split("").map((d) => d + d).join("");
    return x.length >= 6 ? `#${x.slice(0, 6)}` : "";
  };
  if (theme) { const t = norm(theme[1]!); if (t) out.push(t); }
  const styles = [...h.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join("\n") + "\n" + [...h.matchAll(/style=["']([^"']+)["']/gi)].map((m) => m[1]).join("\n");
  const count = new Map<string, number>();
  for (const m of styles.matchAll(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi)) { const c = norm(m[0]); if (c) count.set(c, (count.get(c) ?? 0) + 1); }
  const grey = (c: string) => {
    const r = parseInt(c.slice(1, 3), 16), g = parseInt(c.slice(3, 5), 16), b = parseInt(c.slice(5, 7), 16);
    return Math.max(r, g, b) - Math.min(r, g, b) < 18;
  };
  const ranked = [...count.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c);
  for (const c of ranked) { if (!grey(c) && !out.includes(c)) out.push(c); if (out.length >= max) break; }
  if (!out.length) for (const c of ranked.slice(0, 2)) out.push(c);
  return out.slice(0, max);
}

// ── Cleaning what a model wrote ───────────────────────────────────────────────────────────────

/** The first JSON object in a model's answer, or null. */
export function firstJson(text: string): Record<string, unknown> | null {
  const s = String(text ?? "");
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  const body = fenced ? fenced[1]! : s;
  const start = body.indexOf("{");
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < body.length; i++) {
    const ch = body[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        try {
          const v = JSON.parse(body.slice(start, i + 1)) as unknown;
          return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

const str = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** The plan a model wrote (brief, pillars, cast, scenes, questions), kept to what the book can use. */
export function cleanPlan(raw: Record<string, unknown> | null, idea: string, fallbackTitle: string): Omit<BookData, "research" | "spend" | "written" | "log" | "inbox"> {
  const r = raw ?? {};
  const b = (r.brief && typeof r.brief === "object" ? r.brief : r) as Record<string, unknown>;
  const pr = (r.pillars && typeof r.pillars === "object" ? r.pillars : {}) as Record<string, unknown>;
  const format = (["audiobook", "videobook", "mixed", "movie"] as const).find((f) => f === b.format) ?? "videobook";
  const sourceRaw = (b.source && typeof b.source === "object" ? b.source : {}) as Record<string, unknown>;
  const brief: BookBrief = {
    idea: idea.slice(0, 4000),
    title: str(b.title, 120) || fallbackTitle.slice(0, 120) || "Video book",
    subtitle: str(b.subtitle, 160),
    audience: str(b.audience, 160) || "everyone",
    purpose: str(b.purpose, 300),
    minutes: clampMinutes(b.minutes),
    format,
    language: str(b.language, 40) || "English",
    source: {
      kind: sourceRaw.kind === "text" ? "text" : "original",
      name: str(sourceRaw.name, 200),
      url: /^https:\/\/[^\s]+$/i.test(String(sourceRaw.url ?? "")) ? String(sourceRaw.url).slice(0, 500) : undefined,
      edition: str(sourceRaw.edition, 120) || undefined,
    },
  };
  const pillars: Pillars = {
    brand: str(pr.brand, 300),
    palette: arr(pr.palette).map((c) => str(c, 40)).filter(Boolean).slice(0, 6),
    look: str(pr.look, 300) || "cinematic, high-resolution pictures with natural light",
    feel: str(pr.feel, 200),
    emotion: str(pr.emotion, 200),
    writing: str(pr.writing, 300) || "spoken to one person, plain words, short sentences",
    music: bookMusicWorld(str(pr.music, 300)),
    era: str(pr.era, 200),
    rules: arr(pr.rules).map((x) => str(x, 200)).filter(Boolean).slice(0, 10),
  };
  const ids = new Set<string>();
  const voices = voiceList();
  const rawCast = arr(r.cast).map((x) => (x && typeof x === "object" ? x : {}) as Record<string, unknown>);
  const narratorEntry = rawCast.find((x) => isNarratorAlias(x.id) || isNarratorAlias(x.name));
  const cast: CastMember[] = rawCast.filter((x) => !isNarratorAlias(x.id) && !isNarratorAlias(x.name)).slice(0, 14).map((c) => {
    let id = slug(str(c.id, 40) || str(c.name, 40), 24);
    while (ids.has(id) || id === NARRATOR) id = `${id}-2`;
    ids.add(id);
    const kind = (["person", "creature", "object", "place"] as const).find((k) => k === c.kind) ?? "person";
    const gender = c.gender === "female" ? "female" : c.gender === "male" ? "male" : "any";
    const request = str(c.voice, 40);
    const voice = voices.find((v) => v.name.toLowerCase() === request.toLowerCase())?.name;
    return {
      id,
      name: str(c.name, 80) || id,
      kind,
      look: str(c.look, 700),
      head: str(c.head, 400),
      speaks: c.speaks === true && (kind === "person" || kind === "creature"),
      group: c.group === true && c.speaks === true && (kind === "person" || kind === "creature") || undefined,
      gender,
      age: str(c.age, 60),
      voice,
      direction: str(c.direction, 300) || (!voice ? request || undefined : undefined),
    } as CastMember;
  });
  const castIds = new Set(cast.map((c) => c.id));
  const scenes: Scene[] = arr(r.scenes).slice(0, 24).map((x, i) => {
    const s = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    return {
      n: i + 1,
      id: `s${i + 1}`,
      title: str(s.title, 120) || `Scene ${i + 1}`,
      summary: str(s.summary, 600),
      emotion: str(s.emotion, 160),
      cast: arr(s.cast).filter((c) => !isNarratorAlias(c)).map((c) => slug(str(c, 40), 24)).filter((c) => castIds.has(c)),
      passage: str(s.passage, 4000) || undefined,
      beats: [],
      shots: [],
      state: "planned" as SceneState,
    };
  });
  const questions: Question[] = arr(r.questions).slice(0, 6).map((x, i) => {
    const q = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    return { id: `q${i + 1}`, ask: str(q.ask, 200), why: str(q.why, 200), options: arr(q.options).map((o) => str(o, 60)).filter(Boolean).slice(0, 4) };
  }).filter((q) => q.ask);
  const narrator = r.narrator && typeof r.narrator === "object" ? r.narrator as Record<string, unknown> : narratorEntry;
  const narratorVoice = narrator && (narrator.voice || narrator.gender === "male" || narrator.gender === "female")
    ? resolveRoleVoice(narrator, voices, new Set(cast.flatMap((c) => c.voice ? [c.voice] : [])), "narrator") : undefined;
  return { v: 1, brief, pillars, cast, scenes, questions, narratorVoice };
}

/** A scene's beats as a model wrote them, kept to the cast and the limits. */
export function cleanBeats(raw: Record<string, unknown> | null, castIds: Set<string>, max = 40): Beat[] {
  const r = raw ?? {};
  const list = arr(r.beats).slice(0, max);
  return list.map((x, i) => {
    const b = (x && typeof x === "object" ? x : {}) as Record<string, unknown>;
    const who = slug(str(b.who, 40), 24);
    const move = b.move === "pull" || b.move === "pan" || b.move === "push" ? (b.move as MovePlan["type"]) : undefined;
    return {
      id: `b${i + 1}`,
      say: String(b.say ?? "").replace(/\s+/g, " ").trim().slice(0, 600),
      who: !isNarratorAlias(b.who) && castIds.has(who) ? who : NARRATOR,
      quoteSpeakers: Array.isArray(b.quoteSpeakers) ? b.quoteSpeakers.slice(0, 20).map((id) => {
        const clean = slug(str(id, 40), 24);
        return !isNarratorAlias(id) && castIds.has(clean) ? clean : NARRATOR;
      }) : undefined,
      quoteMembers: Array.isArray(b.quoteMembers) ? b.quoteMembers.slice(0, 20).map(ids =>
        Array.isArray(ids) ? [...new Set(ids.slice(0, 12).map(id => slug(str(id, 40), 24)).filter(id => castIds.has(id) && !isNarratorAlias(id)))] : []) : undefined,
      picture: str(b.picture, 900),
      cast: arr(b.cast).filter((c) => !isNarratorAlias(c)).map((c) => slug(str(c, 40), 24)).filter((c) => castIds.has(c)).slice(0, 3),
      focus: str(b.focus, 120),
      ...(SHOT_SIZES.includes(b.shot as ShotSize) ? { size: b.shot as ShotSize } : {}),
      move,
    };
  }).filter((b) => b.say && b.picture);
}

/** A quote still open at the end of a scene, and who was speaking it. The next scene's quote
 * walk starts from it, so a quote that crosses a scene boundary keeps its voice (QA of #810,
 * the Ruth 1 run: 4 of 46 lines read in the wrong voice — the continuation went to the
 * narrator, and the closing mark then opened a phantom quote that shifted the scene's
 * quoteSpeakers hints). */
export interface QuoteCarry {
  speaker: string;
}

/** Walk only double quotation marks. Across beat boundaries the quote and its opener stay open.
 * `carry` seeds the walk with the state the previous scene ended in; `end`, when given, receives
 * the state this walk ends in, so the job can hand it to the next scene. */
function quotedParts(beats: Beat[], plainNarration: boolean, carry?: QuoteCarry | null, end?: { open: boolean; speaker: string }) {
  const usesQuotes = beats.some((b) => /["“”]/.test(b.say)) || Boolean(carry);
  const parts: Array<{ beat: Beat; say: string; quote: number; who: string }> = [];
  let quote = carry ? 0 : -1, count = carry ? 1 : 0, speaker = carry?.speaker ?? NARRATOR;
  for (const beat of beats) {
    let start = 0, hint = 0;
    const emit = (end2: number) => {
      const say = beat.say.slice(start, end2).trim();
      if (say) parts.push({ beat, say, quote, who: usesQuotes ? (quote >= 0 ? speaker : NARRATOR) : plainNarration ? NARRATOR : beat.who });
    };
    for (const mark of beat.say.matchAll(/["“”]/g)) {
      const index = mark.index!;
      emit(index);
      if (mark[0] === "”" || (mark[0] === '"' && quote >= 0)) {
        quote = -1;
      } else if (quote < 0) {
        quote = count++;
        speaker = beat.quoteSpeakers?.[hint++] ?? beat.who;
      }
      start = index + 1;
    }
    emit(beat.say.length);
  }
  if (end) { end.open = quote >= 0; end.speaker = speaker; }
  return parts;
}

type SpeechRole = Pick<CastMember, "id" | "name" | "group" | "speaks"> & Partial<Pick<CastMember, "gender" | "kind">>;

export interface SourceSpeechContext {
  prefix?: string;
  previousWho?: string;
  continuation?: { tag: string; who?: string; speakers?: string[] };
}

type ExactQuotePart = { beat: Beat; say: string; quote: number; who: string; tag?: string; before?: string };

/** This scanner only reads the source. Keep its punctuation, including double quote marks. */
function sourceQuotedParts(beats: Beat[], context: SourceSpeechContext): ExactQuotePart[] {
  const out: ExactQuotePart[] = [];
  let quote = context.continuation ? 0 : -1, count = context.continuation ? 1 : 0;
  let narrative = "", before = (context.prefix ?? "").slice(-520);
  let tag = context.continuation?.tag ?? "";
  for (const beat of beats) {
    let start = 0;
    const emit = (end: number) => {
      const say = beat.say.slice(start, end).trim();
      if (!say) return;
      out.push({ beat, say, quote, who: NARRATOR, tag, before });
      if (quote < 0) { narrative = (narrative + " " + say).slice(-260); before = (before + " " + say).slice(-520); }
    };
    for (const mark of beat.say.matchAll(/["“”]/g)) {
      const i = mark.index!;
      if (i < start) continue;
      const closes = quote >= 0 && mark[0] !== "“";
      const opens = quote < 0 && mark[0] !== "”" && !(mark[0] === '"' && /\d/.test(beat.say[i - 1] ?? ""));
      if (opens) {
        emit(i);
        quote = count++;
        tag = narrative.trim();
        start = i;
      } else if (closes) {
        let end = i + 1;
        while (/^[,.;:!?]$/.test(beat.say[end] ?? "")) end++;
        emit(end);
        quote = -1;
        narrative = tag = "";
        start = end;
      }
    }
    emit(beat.say.length);
  }
  return out;
}


/** A speech tag is a small clause, not a bag of words. Match the complete subject first;
 * don't let a name in a listener, modifier, or earlier clause become the speaker. */
const REPORT_VERBS = /\b(?:said|says|spoke|declared|commanded|proclaimed|responded|warned|called|cried|asked|answered|replied|told|prayed|shouted|sang|added|whispered|exclaimed|saying)\b/gi;
const DIVINE_TITLE = /^(?:the )?(?:lord(?: god(?: almighty)?)?|yahweh|jehovah|god(?: almighty)?|almighty)$/i;
const cleanSubject = (text: string) => text.trim()
  .replace(/^(?:(?:and|but|for|so|then|now|yet|therefore|nevertheless|moreover|afterwards|again)\s+)+/i, "")
  .replace(/(?:\s+(?:then|now|again|also|finally|quietly|loudly|softly|solemnly|and))+$/i, "").trim();

/** Ignore articles; a possessive identifying a person is equivalent to its "of" form.
 * The whole title remains intact, so neither form can be mistaken for the possessor. */
function subjectKeys(text: string): string[] {
  const key = speechWords(text).join(" ").replace(/^the /, "").replace(/ of the /g, " of ");
  const poss = /^(.+)'s (.+)$/.exec(key);
  return poss ? [key, poss[2] + " of " + poss[1]] : [key];
}

type ReportingSubject = { subject: string; listener: string };

const reportListener = (s: string) => /^\s*to\s+([^.,;:!?]+?)(?=\s+\b(?:out of|from|with|in|at|on)\b|[.,;:!?]|$)/i.exec(s)?.[1] ?? "";

function reportingSubject(text: string, after: boolean, roles: readonly SpeechRole[]): ReportingSubject | undefined {
  const sentence = after
    ? text.trim().split(/(?<=[.!?;])\s+/, 1)[0] ?? ""
    : text.trim().split(/[.!?;]\s+/).at(-1) ?? "";
  const words = [...sentence.matchAll(REPORT_VERBS)];
  // The initial report in a postposed tag belongs to the preceding quote. If it
  // ends in a comma/colon introducing the next quotation, don't attach it twice.
  if (after && !/[.!?;]$/.test(sentence)) return undefined;
  if (after) words.reverse();
  for (const mark of [...words].reverse()) {
    const i = mark.index!;
    const before = sentence.slice(0, i);
    const tail = sentence.slice(i + mark[0].length).trim();
    // "the book which Moses spoke about" is not the main reporting clause.
    if (/\b(?:who|whom|whose|which|that)\b[^,;]*$/i.test(before)) continue;
    let listener = reportListener(tail);
    if (!i && after) {
      const subject = cleanSubject(tail.split(/[.,;:!?]|\s+to\s+/i, 1)[0] ?? "");
      if (subject) return { subject, listener };
    }
    if (!i) continue;
    const segments = before.split(",");
    const last = segments.at(-1)!.trim();
    let subject = cleanSubject(last.replace(/^(?:(?:and|but|then|so)\b\s*)+$/i, ""));
    // "They cried to X, and said": the non-finite or coordinated tail
    // has no subject of its own. Recover it from the earlier clause.
    const inherited = !subject || /\band\s*$/i.test(last);
    if (!subject) subject = cleanSubject(segments.slice(0, -1).reverse().find(s => s.trim()) ?? "");
    if (!subject || /^(?:when|while|if|as|because|although|since|after|before|when at last)\b/i.test(subject)) continue;
    // A later sentence that merely mentions speaking is not a trailing tag.
    if (after && /\b(?:when|while|because|although|since|after|before)\b/i.test(subject)) continue;
    // "the speaker lifted ... and said" / "Naomi saw Ruth and said":
    // only the subject at the start of the clause can carry into the next verb.
    if (inherited || /\band\s*$/i.test(before)) {
      const pronoun = /^(he|she|they|we|i|you)\b/i.exec(subject)?.[1];
      const named = roles
        .flatMap(v => [v.name, v.id.replace(/-/g, " ")])
        .sort((a, b) => speechWords(b).length - speechWords(a).length)
        .find(name => subjectKeys(subject).some(key => subjectKeys(name).some(n => n && (key === n || key.startsWith(n + " ")))));
      const earlierReport = [...subject.matchAll(REPORT_VERBS)][0];
      if (!listener && earlierReport) listener = reportListener(subject.slice(earlierReport.index! + earlierReport[0].length));
      const predicate = /\s+(?:was|were|is|are|had|have|has|went|came|took|saw|heard|looked|sent|lifted|turned|rose|stood|came|did)\b/i.exec(subject);
      if (pronoun) subject = pronoun;
      else if (earlierReport && (!predicate || earlierReport.index! < predicate.index!)) subject = subject.slice(0, earlierReport.index!).trim();
      else if (predicate) subject = subject.slice(0, predicate.index).trim();
      else if (named) subject = named;
    }
    const topical = /^(?:the|this|that)\s+[\p{L} -]+?\s+(he|she)$/iu.exec(subject);
    if (topical && /^called$/i.test(mark[0])) subject = topical[1]!;
    if (subject) return { subject, listener };
  }
  return undefined;
}

// A quotation introduced as someone’s word belongs to the quoted sender, not
// its recipient. Match the whole reporting clause, never an angel/man/Son title.
const DIVINE_MESSAGE_TITLE = String.raw`(?:the\s+)?(?:lord(?:\s+god(?:\s+almighty)?)?|yahweh|jehovah|god(?:\s+almighty)?|almighty)`;
const DIVINE_WORD = String.raw`(?:(?:the\s+)?(?:word|message)\s+of\s+${DIVINE_MESSAGE_TITLE}|${DIVINE_MESSAGE_TITLE}['’]s\s+(?:word|message))`;
const DIVINE_WORD_SUBJECT = new RegExp("^" + DIVINE_WORD + "$", "iu");
const DIVINE_MESSAGE = new RegExp(
  String.raw`^${DIVINE_WORD}\s+(?:came|went)\s+(?:to|unto)\s+[^.!?;]+?\s+saying[,:]?$`,
  "iu",
);
function sourceQuoteRoles(parts: ExactQuotePart[], aligned: Map<number, string>, hints: Map<number, string[]>, cast: SpeechRole[], source: SourceSpeechContext, sceneCast?: ReadonlySet<string>) {
  const roles = cast.filter(v => !isNarratorAlias(v.id) && (!v.kind || v.kind === "person" || v.kind === "creature"));
  const choices = new Map<number, { who: string; speakers?: string[] }>();
  const byId = (id: string | undefined) => roles.find(v => v.id === id);
  const isDivine = (id: string | undefined) => Boolean(id && isDivineSpeaker(byId(id) ?? { id }));
  const divineRole = roles.find(v => v.speaks && isDivineSpeaker(v));
  const role = (text: string) => {
    if (DIVINE_TITLE.test(speechWords(text).join(" "))) return divineRole;
    const keys = subjectKeys(text);
    return roles.find(v => subjectKeys(v.name).concat(subjectKeys(v.id.replace(/-/g, " "))).some(key => key && keys.includes(key)));
  };
  const groupChoice = (members: SpeechRole[]) => {
    const distinct = [...new Map(members.filter(v => !isDivineSpeaker(v)).map(v => [v.id, v])).values()];
    const people = distinct.filter(v => !v.group);
    if (people.length >= 2) return { who: NARRATOR, speakers: people.map(v => v.id) };
    if (distinct.length === 1 && distinct[0]!.group) return { who: distinct[0]!.id };
    return { who: NEUTRAL_CROWD };
  };
  const allowedHint = (id: string) => {
    const found = byId(id);
    return found && (!sceneCast || sceneCast.has(id)) && !isDivine(id) ? [found] : [];
  };
  const trailing = new Map<number, string>();
  const bridges = new Map<number, { next: number; tag: ReportingSubject }>();
  let prior = -1, lastQuoted = "";
  for (const part of parts) {
    if (part.quote >= 0) {
      if (prior >= 0 && part.quote !== prior && /(?:,["”]|["”],)$/.test(lastQuoted)) {
        const middle = (trailing.get(prior) ?? "").trim();
        // A comma on both sides joins speech across its reporting tag.
        // A full stop instead leaves the next quotation independent.
        if (/^[^.!?;:,]+,$/.test(middle) && [...middle.matchAll(REPORT_VERBS)].length === 1) {
          const tag = reportingSubject(middle.slice(0, -1) + ".", true, roles);
          if (tag) bridges.set(prior, { next: part.quote, tag });
        }
      }
      prior = part.quote;
      lastQuoted = part.say;
    } else if (prior >= 0) {
      trailing.set(prior, ((trailing.get(prior) ?? "") + " " + part.say).slice(0, 240));
    }
  }
  // Without an earlier speaker, a singular pronoun may use the model’s hint.
  // Once any speaker has been established, do not introduce a divine voice by guesswork.
  // The listener is useful for a true call and response ("X spoke to him ... He replied").
  let previousWho = source.previousWho;
  let hadSpeaker = Boolean(previousWho && previousWho !== NARRATOR);
  let previousFromSource = Boolean(source.previousWho);
  let listener: string | undefined;
  let exchange: { first: string; second: string } | undefined;
  for (const part of parts) {
    if (part.quote < 0 || choices.has(part.quote)) continue;
    const continuation = part.quote === 0 ? source.continuation : undefined;
    const tag = part.tag ?? "";
    const after = reportingSubject(trailing.get(part.quote) ?? "", true, roles);
    const lead = reportingSubject(tag, false, roles);
    const prev = previousWho;
    const bridge = bridges.get(part.quote);
    const pred = bridge?.tag ?? after ?? lead;
    const subject = pred?.subject ?? "";
    const pronoun = /^(he|she)$/i.exec(subject)?.[1]?.toLowerCase();
    const model = aligned.get(part.quote);
    const ids = hints.get(part.quote) ?? (model ? [model] : []);
    const proposed = ids.flatMap(allowedHint);
    const named = role(subject);
    const names = subject.split(/\s+(?:and|&)\s+/i).map(role);
    const coordinated = names.length > 1 && names.every((r): r is SpeechRole => Boolean(r));
    const directDivine = DIVINE_TITLE.test(speechWords(subject).join(" "));
    // A possessive message-introduction explicitly attributes its quoted words
    // to the sender. This is distinct from a character whose title merely ends in "of God".
    const message = DIVINE_WORD_SUBJECT.test(subject) || DIVINE_MESSAGE.test(cleanSubject(tag.split(/[.!?;]\s+/).at(-1) ?? ""));
    const plural = /^(?:they|we|both|all)(?:\b|$)/i.test(subject) || names.length > 1 ||
      /^(?:the|these|those|some|many|several|all)\s+(?:[\p{L}-]+\s+)*(?:[\p{L}-]+s|people|men|women|children|folk)$/iu.test(subject);
    let choice: { who: string; speakers?: string[] };
    let fromSource = false;
    const genderFits = (id: string | undefined, pronoun: string) => {
      if (!id || id === NARRATOR || id === NEUTRAL_CROWD || byId(id)?.group) return false;
      if (isDivine(id)) return true;
      const gender = byId(id)?.gender;
      return gender === (pronoun === "she" ? "female" : "male");
    };
    if (continuation?.speakers?.length) {
      choice = groupChoice(continuation.speakers.flatMap(id => byId(id) ?? []));
      fromSource = true;
    } else if (continuation?.who && continuation.who !== NARRATOR) {
      choice = { who: continuation.who };
      fromSource = previousFromSource;
    } else if (directDivine || message) {
      choice = { who: divineRole?.id ?? (message ? SOURCE_DIVINE_SPEAKER : ids.find(isDivine) ?? NARRATOR) };
      fromSource = choice.who !== NARRATOR;
    } else if (named && !isDivineSpeaker(named)) {
      choice = { who: named.id };
      fromSource = true;
    } else if (coordinated) {
      const ids = names.filter((v): v is SpeechRole => Boolean(v));
      choice = groupChoice(ids);
      fromSource = true;
    } else if (pronoun) {
      // Explicit addressees can answer an initial call. Inside that already
      // anchored exchange a proposal may disambiguate the two known voices.
      const hint = ids.find(v => genderFits(v, pronoun) && (v === exchange?.first || v === exchange?.second));
      const known = genderFits(listener, pronoun) ? listener
        : hint && exchange && (prev === exchange.first || prev === exchange.second) ? hint
          : genderFits(prev, pronoun) ? prev : undefined;
      // Keep the model’s order, but relax divine eligibility solely for an
      // unanchored singular pronoun. Named and plural subjects never use this.
      const fallback = ids.find(id => {
        const candidate = byId(id);
        if (isNarratorAlias(id) || (hadSpeaker && isDivine(id))) return false;
        if (!cast.length) return true;
        return !!candidate && candidate.speaks && !candidate.group &&
          (!sceneCast || sceneCast.has(id)) &&
          (!candidate.gender || candidate.gender === "any" || genderFits(id, pronoun));
      });
      choice = { who: known ?? fallback ?? NARRATOR };
      fromSource = Boolean(known && (!isDivine(known) || previousFromSource || exchange && [exchange.first, exchange.second].includes(known)));
    } else if (plural || proposed.length > 1 || proposed.some(v => v.group)) {
      choice = groupChoice(proposed);
    } else {
      choice = { who: proposed.find(v => v.speaks)?.id ??
        (!cast.length ? ids.find(id => !isDivine(id) && !isNarratorAlias(id)) : undefined) ?? NARRATOR };
    }
    choices.set(part.quote, choice);
    for (let join = bridge; join; join = bridges.get(join.next)) choices.set(join.next, choice);
    if (choice.who !== NARRATOR || choice.speakers?.length) hadSpeaker = true;
    if (choice.speakers || choice.who === NEUTRAL_CROWD || byId(choice.who)?.group) {
      previousWho = listener = undefined;
      previousFromSource = false;
      exchange = undefined;
    } else if (choice.who !== NARRATOR) {
      previousWho = choice.who;
      previousFromSource = fromSource;
      const to = pred?.listener.trim() ?? "";
      listener = role(to)?.id;
      if (!listener && fromSource && prev && prev !== choice.who && /^(him|her)$/i.test(to) &&
        genderFits(prev, to.toLowerCase() === "her" ? "she" : "he")) listener = prev;
      if (listener && listener !== choice.who && fromSource) exchange = { first: choice.who, second: listener };
    } else {
      previousWho = listener = undefined;
      previousFromSource = false;
      exchange = undefined;
    }
  }
  return choices;
}

function speechWords(text: string): string[] {
  return text.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) ?? [];
}

/** Fallback quotes borrow their cue by word position, not from a dictionary of common words.
 * Maximum scene/model size is bounded before this alignment (600 chars x 40 model beats). */
function alignedQuoteSpeakers(
  parts: Array<{ say: string; quote: number }>, model: Beat[], continuing = false, groups = new Map<number,string[]>(),
): Map<number, string> {
  const exact = parts.flatMap((part) => speechWords(part.say).map((word) => ({ word, quote: part.quote })));
  // Model text is useful for alignment and candidate voices only. Only source words can open a quote.
  const cues = model.flatMap(beat => speechWords(beat.say).map(word => ({ word, beat })));
  const modelHints = new Map<Beat, Map<number, string>>();
  const modelOpeners = new Map<Beat, number>();
  const seenSourceQuotes = new Set<number>();
  const votes = new Map<number, Map<string, number>>();
  const n = exact.length, m = cues.length;
  if (!n || !m) return new Map();
  const width = m + 1;
  const lcs = new Uint16Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    const k = i * width + j;
    lcs[k] = exact[i]!.word === cues[j]!.word ? 1 + lcs[k + width + 1]! : Math.max(lcs[k + 1]!, lcs[k + width]!);
  }
  for (let i = 0, j = 0; i < n && j < m;) {
    const a = exact[i]!, b = cues[j]!, k = i * width + j;
    if (a.word === b.word) {
      if (a.quote >= 0) {
        const hints = modelHints.get(b.beat) ?? new Map<number, string>();
        if (!hints.has(a.quote)) {
          const opens = !(continuing && a.quote === 0) && !seenSourceQuotes.has(a.quote);
          const opener = modelOpeners.get(b.beat) ?? 0;
          const members = opens ? b.beat.quoteMembers?.[opener] : undefined;
          if (members !== undefined) groups.set(a.quote, members);
          hints.set(a.quote, (opens ? b.beat.quoteSpeakers?.[opener] : undefined) ?? b.beat.who);
          if (opens) modelOpeners.set(b.beat, opener + 1);
        }
        seenSourceQuotes.add(a.quote);
        modelHints.set(b.beat, hints);
        const who = hints.get(a.quote) ?? NARRATOR;
        if (who !== NARRATOR) {
          const tally = votes.get(a.quote) ?? new Map<string, number>();
          tally.set(who, (tally.get(who) ?? 0) + 1);
          votes.set(a.quote, tally);
        }
      }
      i++; j++;
    } else if (lcs[k + 1]! > lcs[k + width]!) j++;
    else i++;
  }
  return new Map([...votes].map(([i, count]) => [i, [...count].sort((a, b) => b[1] - a[1])[0]![0]]));
}

/** Separate narration and speech once, after visual beats are chosen. Original-script speakers
 * from older plans without any quote markup still retain their explicitly assigned lines. */
export function splitSpeechBeats(beats: Beat[], options: { exact?: boolean; model?: Beat[]; source?: SourceSpeechContext; cast?: SpeechRole[]; sceneCast?: ReadonlySet<string>; carry?: QuoteCarry | null; carryOut?: { open: boolean; speaker: string } } = {}): Beat[] {
  const source = options.source ?? {};
  // A text read word for word takes its quote state from the source passage itself; a written
  // script threads a quote that crosses a scene boundary from the scene before (carry).
  const parts = options.exact ? sourceQuotedParts(beats, source) : quotedParts(beats, false, options.carry, options.carryOut);
  const cues = options.model ?? (options.exact ? beats : []);
  const groups = new Map<number, string[]>();
  const aligned = cues.length ? alignedQuoteSpeakers(parts, cues, !!(options.exact && source.continuation), groups) : new Map<number, string>();
  const attributed = options.exact ? sourceQuoteRoles(parts, aligned, groups, options.cast ?? [], source, options.sceneCast) : new Map();
  const ids = new Map<string, number>();
  for (const part of parts) ids.set(part.beat.id, (ids.get(part.beat.id) ?? 0) + 1);
  const sequence = new Map<string, number>();
  return parts.map(({ beat, say, who, quote }) => {
    const { quoteSpeakers: _hints, quoteMembers: _members, ...clean } = beat;
    const role = attributed.get(quote) ?? { who: aligned.get(quote) ?? who };
    if ((ids.get(beat.id) ?? 0) <= 1) return { ...clean, say, ...role };
    const i = (sequence.get(beat.id) ?? 0) + 1;
    sequence.set(beat.id, i);
    return { ...clean, id: `${beat.id}-line${i}`, visualBeat: beat.id, say, ...role };
  });
}

/** The face box a picture-looker reported, if it is a sensible box. */
export function cleanFocus(raw: Record<string, unknown> | null): Focus | null {
  if (!raw) return null;
  let f = (raw.focus && typeof raw.focus === "object" ? raw.focus : raw) as Record<string, unknown>;
  const n = (v: unknown) => Number(v);
  // Gemini's own way of giving a box, whatever it was asked for: [top, left, bottom, right] out of 1000.
  if (Array.isArray(f.box_2d) && f.box_2d.length === 4) {
    const [top, left, bottom, right] = f.box_2d.map(n) as [number, number, number, number];
    const by = Math.max(top, left, bottom, right) > 1.5 ? 1000 : 1;
    f = { x: (left + right) / 2 / by, y: (top + bottom) / 2 / by, w: (right - left) / by, h: (bottom - top) / by };
  }
  let w = n(f.w ?? f.width), h = n(f.h ?? f.height);
  // A top-left box instead of a centre: the looker is asked for the centre, but accept either.
  const corner = f.left !== undefined || f.top !== undefined;
  let x = corner ? n(f.left) + w / 2 : n(f.x);
  let y = corner ? n(f.top) + h / 2 : n(f.y);
  if (![x, y, w, h].every(Number.isFinite)) return null;
  // Percent, or parts of a thousand, instead of fractions: bring it back to 0..1.
  const most = Math.max(x, y, w, h);
  if (most > 1.5) { const by = most > 100 ? 1000 : 100; x /= by; y /= by; w /= by; h /= by; }
  if (w <= 0 || h <= 0 || w > 1 || h > 1 || x < 0 || x > 1 || y < 0 || y > 1) return null;
  return { x: round3(x), y: round3(y), w: round3(w), h: round3(h) };
}

/** What BeeZilla's eyes say about a picture it just made. */
export interface PictureCheck {
  /** `looks`: which edge of the picture the face is turned to, when it is clearly turned. */
  faces: Array<Focus & { who: string; looks?: "left" | "right" }>;
  /** The main subject, for a picture without a face. */
  main: Focus | null;
  /** "photo", "painting", "drawing" or "3d". */
  kind: string;
  /** Clear mistakes only, a few words each. */
  faults: string[];
  /** For a character sheet: is there a separate, enlarged head? */
  head?: boolean;
}

/** Mistakes worth paying for the picture again. Anything else the looker mentions is taste. */
const REAL_FAULT = /\b(?:extra|third|fourth|three|four|six|seven|missing|fused|merged|detached|backwards?)\b[^.]{0,30}\b(?:arms?|hands?|fingers?|legs?|foot|feet|heads?|eyes?|limbs?|faces?|thumbs?)\b|\b(?:arms?|hands?|fingers?|legs?|heads?|limbs?)\b[^.]{0,20}\b(?:missing|extra|fused|merged|detached|backwards?|too many)\b|\b(?:same|identical) (?:person|woman|man|character|girl|boy|figure)\b[^.]{0,30}\btwice\b|\b(?:duplicate|duplicated|two copies|twice)\b|\bhead\b[^.]{0,25}\b(?:cut|cropped)\b|\b(?:cut|cropped)[- ]off\b[^.]{0,20}\b(?:head|face)\b|\b(?:words?|letters?|text|writing|captions?|watermark|numbers?|labels?|logo)\b|\bmodern\b|\bsplit[- ]screen\b|\bcollage\b/i;

export function cleanCheck(raw: Record<string, unknown> | null): PictureCheck {
  const r = raw ?? {};
  const box = (v: unknown) => cleanFocus(v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  const faces = arr(r.faces).slice(0, 8).flatMap((x) => {
    const f = box(x);
    const said = (x as Record<string, unknown> | null)?.looks;
    const looks: "left" | "right" | null = said === "left" || said === "right" ? said : null;
    return f && f.h >= 0.03 ? [{ ...f, who: str((x as Record<string, unknown>).who, 80), ...(looks ? { looks } : {}) }] : [];
  });
  const main = box(r.main) ?? (faces.length ? null : cleanFocus(raw));
  const kind = /paint/i.test(String(r.kind)) ? "painting" : /draw|illustrat|cartoon|sketch/i.test(String(r.kind)) ? "drawing" : /3-?d|render|cgi/i.test(String(r.kind)) ? "3d" : /photo/i.test(String(r.kind)) ? "photo" : "";
  const faults = arr(r.faults).map((x) => str(x, 120)).filter((x) => REAL_FAULT.test(x) && !/^(?:no|none)\b/i.test(x)).slice(0, 4);
  return { faces, main, kind, faults, ...(typeof r.head === "boolean" ? { head: r.head } : {}) };
}

/** Where the camera looks in this picture: the face (or the faces together) it is about, else its main subject. */
export function aimAt(check: PictureCheck, shot: Pick<Shot, "focusWords" | "cast" | "size">, people: ShotPerson[]): { focus: Focus | null; face: boolean } {
  const faces = check.faces.filter((f) => f.h <= 0.95);
  if (!faces.length || shot.size === "detail") return { focus: check.main, face: false };
  const about = shotPeople(shot, people);
  const theirs = about.map((p) => faces.find((f) => nameIn(f.who, p.name))).filter((f): f is Focus & { who: string } => Boolean(f));
  const biggest = [...faces].sort((a, b) => b.w * b.h - a.w * a.h)[0]!;
  const bare = (f: Focus): Focus => ({ x: f.x, y: f.y, w: f.w, h: f.h });
  if (theirs.length > 1) {
    const x1 = Math.min(...theirs.map((f) => f.x - f.w / 2)), x2 = Math.max(...theirs.map((f) => f.x + f.w / 2));
    const y1 = Math.min(...theirs.map((f) => f.y - f.h / 2)), y2 = Math.max(...theirs.map((f) => f.y + f.h / 2));
    const both = { x: round3((x1 + x2) / 2), y: round3((y1 + y2) / 2), w: round3(x2 - x1), h: round3(y2 - y1) };
    if (both.w <= 0.5 && both.h <= 0.5) return { focus: both, face: true };
  }
  return { focus: bare(theirs.sort((a, b) => b.h - a.h)[0] ?? biggest), face: true };
}

/** Why a picture has to be made again, in words the picture maker is told; "" when it is fine. */
export function pictureFault(check: PictureCheck, look: string, sheet = false, placed: { sides?: Sides; people: ShotPerson[] } = { people: [] }): string {
  const why: string[] = [];
  if (photoLook(look) && (check.kind === "painting" || check.kind === "drawing" || check.kind === "3d")) {
    why.push(`it looks like ${check.kind === "3d" ? "a 3D render" : `a ${check.kind}`} and must be a real photograph`);
  }
  if (sheet && check.head === false) why.push("the separate, enlarged head is missing");
  for (const p of placed.people) {
    const side = placed.sides?.[p.id], face = check.faces.find((f) => nameIn(f.who, p.name));
    if (side && face?.looks === side) why.push(`${p.name} looks ${side} and must be on the ${side}, looking ${across(side)}`);
  }
  why.push(...check.faults);
  return why.join("; ").slice(0, 300);
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

/** Spoken words vs what was meant: the share of the meant words the speech left out. */
export function missingShare(meant: string, said: string): number {
  const norm = (s: string) => String(s ?? "").toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, " ").split(/\s+/).filter(Boolean);
  const a = norm(meant);
  if (!a.length) return 0;
  const b = new Map<string, number>();
  for (const w of norm(said)) b.set(w, (b.get(w) ?? 0) + 1);
  let missing = 0;
  for (const w of a) {
    const k = b.get(w) ?? 0;
    if (k > 0) b.set(w, k - 1);
    else missing++;
  }
  return missing / a.length;
}
