/**
 * Which of a person's skills fit what they just asked for. Words only: no model, no database.
 *
 * A wrong skill in a turn is worse than none: it bends work it knows nothing about. So a skill fits
 * only when all of this holds:
 *
 *   1. The message asks for work: an order ("make…", "can you fix…") or a need ("we need a…"). A
 *      question about the world, a thank you and a story about somebody's day are not work.
 *   2. What is asked for is what the skill makes. "An email to my logo designer" asks for an email.
 *   3. Enough of the skill's own words are in it. The title (what it makes) and `words` (when to use it)
 *      count most, then what it is about, then the shelf it sits on. A word that fits everything
 *      ("quick", "weekly", "page") hardly counts, and a coarse one ("report", "video") is not enough alone.
 *
 * THINGS below is the list of what people ask to be made, each with its other names, so "CV" finds a
 * skill about resumes, and with what it is a kind of, so "an email about the late payment" finds the one
 * about payment reminders. scripts/test-sweep-skills.ts holds all of this to a labelled set of messages.
 *
 * English only. In another language it finds nothing, which is the safe side.
 */
import type { Topic } from "@/lib/hive/public";

// ── what people ask to be made ───────────────────────────────────────────

interface Thing {
  id: string;
  topic: Topic;
  /** Its names, singular, plain words. */
  names: string;
  /** Too coarse to say much by itself: half the world's work is "a document". */
  coarse?: boolean;
  /** What it is a kind of: ids, with a space between them. */
  of?: string;
}
const THINGS: readonly Thing[] = [
  { id: "picture", topic: "pictures", coarse: true, names: "picture, image, photo, photograph, pic, drawing, illustration, artwork, painting" },
  { id: "logo", topic: "pictures", of: "picture", names: "logo, logotype, wordmark, brand mark, emblem, monogram" },
  { id: "infographic", topic: "pictures", of: "picture", names: "infographic, info graphic, infograph" },
  { id: "poster", topic: "pictures", of: "picture", names: "poster" },
  { id: "flyer", topic: "pictures", of: "picture document", names: "flyer, flier, leaflet, handbill, pamphlet, brochure" },
  { id: "banner", topic: "pictures", of: "picture", names: "banner, billboard" },
  { id: "icon", topic: "pictures", of: "picture", names: "icon, favicon, avatar" },
  { id: "chart", topic: "pictures", of: "picture", names: "chart, pie chart, bar chart, histogram" },
  { id: "diagram", topic: "pictures", of: "picture", names: "diagram, flow chart, flowchart, mind map, org chart" },
  { id: "thumbnail", topic: "pictures", of: "picture", names: "thumbnail" },
  { id: "business card", topic: "pictures", of: "picture", names: "business card, visiting card" },
  { id: "greeting card", topic: "writing", of: "picture letter", names: "greeting card, birthday card, thank you card, christmas card, sympathy card" },
  { id: "invitation", topic: "writing", of: "picture letter email", names: "invitation, invite" },
  { id: "menu", topic: "documents", of: "document", names: "menu, wine list" },
  { id: "packaging", topic: "pictures", of: "picture", names: "packaging, product label" },
  { id: "document", topic: "documents", coarse: true, names: "document, doc, pdf, word file" },
  { id: "report", topic: "documents", coarse: true, of: "document", names: "report" },
  { id: "proposal", topic: "business", of: "document", names: "proposal, scope of work, tender" },
  { id: "quote", topic: "business", of: "document", names: "quotation, estimate, price quote" },
  { id: "invoice", topic: "business", of: "document", names: "invoice, receipt" },
  { id: "contract", topic: "documents", of: "document", names: "contract, agreement, lease, nda" },
  { id: "minutes", topic: "documents", of: "document", names: "meeting minutes, meeting note, meeting summary, action item, action list" },
  { id: "checklist", topic: "documents", of: "document", names: "checklist, check list" },
  { id: "policy", topic: "documents", of: "document", names: "policy, handbook" },
  { id: "manual", topic: "documents", of: "document", names: "manual, user guide, instruction manual, how to guide" },
  { id: "slides", topic: "documents", of: "document", names: "slide, slide deck, deck, presentation, powerpoint, pptx, keynote" },
  { id: "resume", topic: "documents", of: "document", names: "resume, cv, curriculum vitae" },
  { id: "cover letter", topic: "writing", of: "letter document", names: "cover letter, application letter" },
  { id: "grant application", topic: "documents", of: "document", names: "grant application, grant proposal, funding application, grant bid, grant" },
  { id: "business plan", topic: "business", of: "document plan", names: "business plan" },
  { id: "pitch", topic: "business", of: "document slides", names: "pitch deck, pitch, elevator pitch" },
  { id: "survey", topic: "documents", of: "document", names: "survey, questionnaire, feedback form" },
  { id: "press release", topic: "writing", of: "document article", names: "press release" },
  { id: "spreadsheet", topic: "spreadsheets", coarse: true, names: "spreadsheet, excel, excel file, excel sheet, xlsx, csv, workbook, google sheet" },
  { id: "budget", topic: "spreadsheets", of: "spreadsheet document plan", names: "budget" },
  { id: "forecast", topic: "spreadsheets", of: "spreadsheet report", names: "forecast, projection" },
  { id: "website", topic: "websites", coarse: true, names: "website, web site, site, webpage, web page, homepage, home page" },
  { id: "landing page", topic: "websites", of: "website", names: "landing page, sales page" },
  { id: "online shop", topic: "websites", of: "website", names: "online shop, online store, web shop" },
  { id: "email", topic: "writing", coarse: true, names: "email, mail, message" },
  { id: "letter", topic: "writing", coarse: true, of: "document", names: "letter" },
  { id: "reminder", topic: "writing", coarse: true, of: "email letter", names: "reminder" },
  { id: "payment reminder", topic: "business", of: "reminder email letter", names: "payment reminder, invoice reminder, late payment, overdue payment, overdue invoice, late invoice, unpaid invoice, past due notice" },
  { id: "newsletter", topic: "writing", of: "email", names: "newsletter, mailing" },
  { id: "article", topic: "writing", coarse: true, names: "article, column" },
  { id: "blog post", topic: "writing", of: "article", names: "blog, blog post, blog article" },
  { id: "essay", topic: "writing", of: "document", names: "essay" },
  { id: "social post", topic: "writing", of: "article", names: "social post, social media post, instagram post, facebook post, linkedin post, tweet, caption" },
  { id: "job ad", topic: "writing", of: "article document", names: "job ad, job advert, job post, job posting, job listing, job description, help wanted ad, vacancy" },
  { id: "product description", topic: "writing", of: "article", names: "product description, product text, product listing" },
  { id: "speech", topic: "writing", names: "speech, toast, eulogy" },
  { id: "story", topic: "writing", coarse: true, names: "story, tale" },
  { id: "poem", topic: "writing", names: "poem, haiku, limerick" },
  { id: "slogan", topic: "writing", names: "slogan, tagline, strapline" },
  { id: "script", topic: "writing", names: "script, screenplay, voiceover" },
  { id: "bio", topic: "writing", names: "bio, biography, about page" },
  { id: "book", topic: "writing", coarse: true, names: "book, novel, ebook, audiobook" },
  { id: "translation", topic: "writing", names: "translation" },
  { id: "song", topic: "music", coarse: true, names: "song, track, tune, music, melody" },
  { id: "lullaby", topic: "music", of: "song", names: "lullaby" },
  { id: "jingle", topic: "music", of: "song", names: "jingle, theme tune" },
  { id: "lyrics", topic: "music", of: "song", names: "lyric" },
  { id: "podcast", topic: "music", names: "podcast" },
  { id: "video", topic: "video", coarse: true, names: "video, clip, film, movie, footage" },
  { id: "short video", topic: "video", of: "video", names: "reel, tiktok, youtube short, tiktok video" },
  { id: "animation", topic: "video", of: "video", names: "animation, gif" },
  { id: "trailer", topic: "video", of: "video", names: "trailer, teaser" },
  { id: "model3d", topic: "3d", coarse: true, names: "3d model, 3d" },
  { id: "mesh", topic: "3d", of: "model3d", names: "mesh, remesh, retopology, polygon, low poly" },
  { id: "plan", topic: "planning", coarse: true, names: "plan" },
  { id: "meal plan", topic: "planning", of: "plan", names: "meal plan, dinner plan, menu plan, meal prep" },
  { id: "schedule", topic: "planning", of: "plan spreadsheet", names: "timetable, rota, roster, shift plan, staff schedule" },
  { id: "itinerary", topic: "planning", of: "plan", names: "itinerary, trip plan, travel plan" },
  { id: "lesson plan", topic: "planning", of: "plan document", names: "lesson plan" },
  { id: "app", topic: "coding", coarse: true, names: "app, software, program" },
  { id: "game", topic: "coding", coarse: true, names: "game" },
  { id: "research", topic: "research", coarse: true, names: "research" },
];
const THING = new Map(THINGS.map((t) => [t.id, t]));
/** A thing and everything it is a kind of. */
const kindsOf = (id: string): string[] => [id, ...(THING.get(id)?.of ?? "").split(" ").filter(Boolean)];
/** The same sort of thing: one is the other, or a kind of it. */
const akin = (a: string, b: string): boolean => a === b || kindsOf(a).includes(b) || kindsOf(b).includes(a);

// ── words ────────────────────────────────────────────────────────────────

const list = (s: string): string[] => s.split(/\s+/).filter(Boolean);
/** Words that say nothing about the work. */
const STOP = new Set(list(`
  a an the and or but if then else so as at by for from in into of off on onto out over to up down with without within about above
  below between after before during until while because since than that this these those there here it its he him his she her hers
  they them their theirs we us our ours you your yours i me my mine myself yourself itself who whom whose which what when where why
  how all any both each few more most other others another some such no nor not only own same too very can could will would shall
  should may might must do does did done is are was were be been being am have has had having let lets please thanks thank ok okay
  hey hi hello yes yeah just also really actually maybe perhaps again still already now soon ever never always often sometimes
  today tomorrow yesterday tonight like want wants wanted need needs needed help helps get gets got give gives gave go goes went
  come comes came know think see look looks say says said tell told ask asked use used using put take takes took try trying something
  anything everything nothing someone anyone everyone somebody everybody thing things stuff lot lots bit kind sort way ways one ones
  beezilla buzzy bee zilla etc re ve ll s t d m doing thats whats im ive id dont cant wont via per
  make makes made making create creates created creating produce produces produced producing generate generated generating build builds
  built building write writes written wrote writing draft drafts drafting drafted compose composed composing prepare prepares preparing
  prepared design designs designing designed draw draws drawing drew start starts starting started finish finishing finished
  find finds finding found turn turns turning turned put putting set setting`));
// "drawing" is also a picture and "writing" a subject: as the only word of a title they still count (unitsOf keeps things first).
/** Words that fit everything: they add a little, and never decide. */
const WEAK = new Set(list(`
  quick quicker quickly fast faster easy easier easily simple simpler clean cleaner clear clearer good better best great nice perfect
  professional modern new newer old short shorter long longer small smaller big bigger large little whole full half single double
  extra weekly daily monthly yearly annual quarterly week day month year quarter hour minute second time step method process system
  template example sample version style format idea task job work project business company client customer team people person family
  page piece part list sheet text word sentence line number figure name three two four five six seven eight nine ten first next last
  final friendly polite warm fun funny cute cool beautiful lovely pretty bold strong free cheap important urgent real right direction
  result use everyday regular usual latest current different various own small-scale tip trick guide smart proper ready high low
  january february march april may june july august september october november december monday tuesday wednesday thursday friday saturday sunday
  spring summer autumn winter christmas easter`));
/** Doing words that say little by themselves ("fix", "improve"), and ones that name the work ("translate", "chase"). */
const PLAIN_VERBS = list(`fix repair improve change update refresh check review edit clean tidy polish adjust rework revise finish sort handle redo remake
  shorten expand finalise finalize combine merge split cut trim add insert`);
const TELLING_VERBS = list(`chase translate summarise summarize proofread animate negotiate remind transcribe caption subtitle narrate dub retouch crop resize
  compress optimise optimize remesh price estimate calculate forecast analyse analyze audit compare research interview hire pitch teach train cook bake sew knit
  photograph film record mix code debug refactor migrate deploy test pack advertise promote launch rank grade measure organise organize invoice budget
  schedule rig illustrate outline brainstorm rename label tag plan`);

/** Every everyday form of a verb: fix/fixes/fixed/fixing, price/pricing, trim/trimming. */
function formsOf(v: string): string[] {
  const out = [v, v + "s", v + "es", v + "ed", v + "ing"];
  if (v.endsWith("e")) out.push(v + "d", v.slice(0, -1) + "ing");
  if (/[^aeiou]y$/.test(v)) out.push(v.slice(0, -1) + "ies", v.slice(0, -1) + "ied");
  if (/^[^aeiou]*[aeiou][bdfgklmnprtv]$/.test(v)) out.push(v + v.slice(-1) + "ing", v + v.slice(-1) + "ed");
  return out;
}
/** Different words for one thing people say. The first of each line stands for the rest; `s` as in Unit. */
const SAME = new Map<string, { k: string; s: number }>();
for (const [s, line] of [
  [2, "reply answer answers answering answered respond responds responding response responses reply replies replying replied"],
  [2, "angry upset furious unhappy"],
  [2, "complaint complaints complain complains complaining"],
  [2, "speed slow slower slowly loading load loads speeding"],
  [0.5, "speed fast faster fastest quick quicker quickly"],
  [2, "messy mess chaos chaotic"],
  [2, "bookkeeping bookkeeper accounts accounting ledger"],
  [2, "trip trips travel vacation getaway"],
  [0.5, "clean cleans cleaned cleaning tidy tidies tidied tidying"],
] as const) {
  const [k, ...others] = line.split(" ");
  for (const w of [k!, ...others]) if (!SAME.has(w)) SAME.set(w, { k: k!, s });
}
const VERB = new Map<string, { base: string; telling: boolean }>();
for (const [verbs, telling] of [[PLAIN_VERBS, false], [TELLING_VERBS, true]] as const) {
  for (const v of verbs) for (const f of formsOf(v)) if (!VERB.has(f)) VERB.set(f, { base: v.replace(/ise$/, "ize").replace(/yse$/, "yze"), telling });
}

const ODD_PLURALS = new Map(Object.entries({
  people: "person", children: "child", kids: "child", kid: "child", men: "man", women: "woman", feet: "foot", mice: "mouse", movies: "movie", cookies: "cookie", brownies: "brownie",
  leaves: "leaf", lives: "life", shoes: "shoe", pies: "pie", ties: "tie", analyses: "analysis", indices: "index", indexes: "index", matrices: "matrix",
  photos: "photo", menus: "menu", videos: "video", logos: "logo", memos: "memo", studios: "studio", colours: "color", colour: "color", centre: "center",
}));
/** "invoices" and "invoice", "stories" and "story", "boxes" and "box" are one word. "business" stays as it is. */
export function singular(w: string): string {
  const odd = ODD_PLURALS.get(w);
  if (odd) return odd;
  if (w.length > 4 && w.endsWith("ies")) return w.slice(0, -3) + "y";
  if (/(?:ss|us|is)$/.test(w) || w.length < 4) return w;
  if (/(?:ches|shes|xes|zes|sses|toes)$/.test(w)) return w.slice(0, -2);
  return w.endsWith("s") ? w.slice(0, -1) : w;
}
/** One plain line: small letters, straight apostrophes, no accents, "e-mail" as people mean it. */
const plain = (s: string): string =>
  s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[’‘`´]/g, "'").replace(/[“”]/g, '"')
    .replace(/\be-mail/g, "email").replace(/\b3-?\s?d\b/g, "3d").replace(/\bto-do\b/g, "todo");

/** A word or a thing found in a text. `s`: how much it says (3 a thing, 2 a word, 1.5 a coarse thing, 0.5 one that fits everything). */
interface Unit { k: string; s: number; thing?: string; at: number }

const NAMES = new Map<string, string>();
let LONGEST = 1;
for (const t of THINGS) {
  for (const n of t.names.split(",")) {
    const words = n.trim().split(" ").map(singular);
    LONGEST = Math.max(LONGEST, words.length);
    NAMES.set(words.join(" "), t.id);
  }
}
const COUNTED = /^(?:\d+|a|few|couple|some|several|many|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|forty|fifty|sixty|ninety|last|next|spare)$/;

/** The words of a text that say what it is about, the longest name first ("landing page" before "page"). */
export function unitsOf(text: string): Unit[] {
  const raw = plain(text).replace(/'s\b/g, "").split(/[^a-z0-9]+/).filter(Boolean);
  const words = raw.map(singular);
  const out: Unit[] = [];
  for (let i = 0; i < words.length; i += 1) {
    let took = 0;
    for (let n = Math.min(LONGEST, words.length - i); n > 0; n -= 1) {
      const id = NAMES.get(words.slice(i, i + n).join(" "));
      if (id) { out.push({ k: id, s: THING.get(id)!.coarse ? 1.5 : 3, thing: id, at: i }); took = n; break; }
    }
    if (took) { i += took - 1; continue; }
    // "The minutes" of a meeting are a thing; "ten minutes" are not.
    if (raw[i] === "minutes" && i > 0 && !COUNTED.test(raw[i - 1]!)) { out.push({ k: "minutes", s: 3, thing: "minutes", at: i }); continue; }
    const w = words[i]!;
    const same = SAME.get(raw[i]!);
    if (same) { out.push({ ...same, at: i }); continue; }
    const verb = VERB.get(raw[i]!) ?? VERB.get(w);
    if (verb && !WEAK.has(raw[i]!)) { out.push({ k: verb.base, s: verb.telling ? 2 : 0.5, at: i }); continue; }
    if (STOP.has(raw[i]!) || STOP.has(w) || w.length < 2 || /^\d+$/.test(w)) continue;
    out.push({ k: w, s: WEAK.has(w) || WEAK.has(raw[i]!) ? 0.5 : 2, at: i });
  }
  return out;
}
const strong = (u: Unit): boolean => u.s >= 1.5;

/** The shelf a text belongs on, from the first thing it names. "other" when it names none. */
export function topicOf(text: string): Topic {
  const units = unitsOf(text).filter((u) => u.thing);
  const first = units.find((u) => !THING.get(u.thing!)!.coarse) ?? units[0];
  return first ? THING.get(first.thing!)!.topic : "other";
}

// ── what a message asks for ──────────────────────────────────────────────

export interface Asked {
  /** It asks for work at all. */
  work: boolean;
  /** What is asked for: "a logo and a flyer". */
  asked: Unit[];
  /** The rest of it: who it is for, what it is made from. */
  around: Unit[];
  /** It names nothing itself: "make it shorter", "can you fix it?" */
  vague: boolean;
  /** What is to be done with a thing that is there already: "translate" in "translate this invoice". */
  doing?: string[];
  /** The doing words themselves: "do", "write". */
  how?: string[];
}

const MAKING = "word|phrase|make|remake|create|recreate|design|redesign|draw|sketch|paint|illustrate|write|rewrite|draft|compose|build|rebuild|prepare|produce|generate|develop|craft|record|film|shoot|animate|put together|come up with|whip up|set up|lay out|write up|work on|do|plan|outline|assemble|compile|start|finish|try|print";
const WORKING = `${[...PLAIN_VERBS, ...TELLING_VERBS].filter((v) => v !== "add" && v !== "insert" && v !== "remind").join("|")}|clean up|tidy up|speed up|reply to|respond to|answer|follow up on|continue|convert|transform|summarise|summarize|apply for|take care of|sort out|figure out|work out|help with|email|text|message|invite|nudge|warn|notify|get going on`;
/** Doing something with a thing that is there already. Only "a new one" makes it work ("send a reminder", not "send the logo"). */
const HANDLING = "send|share|post|publish|show me|show us|show|give me|give us|give|get me|get us|bring me";
const VERBS = new RegExp(`(^|[\\s,;:(-])(${[MAKING, WORKING, HANDLING].join("|").split("|").sort((a, b) => b.length - a.length).join("|")}|get|turn|change|put|add|insert)(?=\\s|$)`, "g");
const HANDLES = new RegExp(`^(?:${HANDLING})$`);

const OPENING = /^(?:(?:hey|hi|hello|ok|okay|so|now|right|alright|well|yes|yeah|sure|also|and|then|next|again|please|today|tonight|this time|first|finally|one more thing|another thing|btw|by the way|quick one|(?:great|perfect|cool|nice|awesome|thanks|thank you|lovely|good)(?=\s*[,.!:;-]))\b[\s,.!:;-]*|(?:beezilla|bee zilla|buzzy)\b[\s,.!:;-]*)+/;
const MY_TURN = "(?:please |just |also |now |then |quickly |kindly |maybe |perhaps |possibly |really |still |urgently |first )*";
/** What may stand before a doing word for it to be an order: nothing, "can you", "I need to", "let's", "how do I"… */
const MAY_ORDER = new RegExp(
  `(?:^|(?:can|could|would|will) you ${MY_TURN}(?:help (?:me|us) (?:to )?)?|(?:i|we)(?:'ve| have|'d)? (?:need|want|got|have|has|must|should|ought|plan|am going|are going)(?: you| us| me)? ${MY_TURN}(?:to )?${MY_TURN}|` +
  `(?:i|we) (?:gotta|wanna) |(?:i|we)(?:'d| would) (?:really |also )?(?:like|love)(?: you)? to |(?:i'm|i am|we're|we are) (?:trying|supposed|about|going|hoping|meant) to |` +
  `(?:let's|lets|let us|please|go ahead and|time to|help me|help us|help me to|help us to|want you to|need you to|asked me to|told me to|have to|has to|you should|you could|you can) ${MY_TURN}|` +
  `how (?:do|can|should|would|could|might) (?:i|we|you) (?:best )?|(?:what's|what is|whats) (?:the|a) (?:best|good|right|proper|polite|nice|quickest|fastest|easiest) way to |(?:tell|show|teach) (?:me|us) how to )$`,
);
const NOT_AN_ORDER = /(?:\b(?:don't|dont|do not|never|not|without|instead of|rather than|no need to|used to|stop|didn't|doesn't|won't|can't|cannot|couldn't|if you|when you|if i|when i)\s+(?:\w+\s+){0,2})$/;
/** A sentence that only asks to be told something. ("How do I make…" and "what's the best way to…" are caught as orders first.) */
const A_QUESTION = /^(?:what|what's|whats|why|who|who's|whose|when|where|which|is|isn't|are|aren't|was|were|does|doesn't|do|don't|did|didn't|should|has|have|had|am|how)\b/;
const NOT_WORK_AFTER = /^(?:sure|sense|do\b|up\b|out\b|friends|love|money|time|way|progress|me (?:laugh|smile|happy|sad|cry|think)|you\b|i\b|we\b|they\b|he\b|she\b|not\b|a (?:note|difference|decision|mistake|call|wish|deal|living|reservation|booking)\b)/;
/** "Make it to the party" is no work; "make it shorter" and "fix it" are. */
const MAKE_IT = /^it\b(?!\s+(?:\w+er\b|more|less|real|look|sound|load|work|run|fit|into))/;
/** A line that starts with one of these moves, opens or looks at something. It doesn't ask for it to be made. */
const ONLY_MOVES = /^(?:(?:can|could|would|will|may|did|do|does)\b|(?:send|open|delete|remove|share|show|give|get|find|save|download|print|close|move|email|text|message|mail|read|look|call|copy|attach|upload|forward|remind|book|play|stop|cancel|watch|keep|leave|pay|buy|order|sign|approve|undo|hide|ignore|forget|bring|pass|hand|post|publish|set|see|use|thanks|thank|sorry|congrats|about|for|with|after|before|don't|dont|never|no|not)\b)/;
/** Where what is asked for ends and what it is for, from or about begins. */
const EDGE = /\s(?:for|from|with|about|to|on|onto|in|at|by|that|which|who|so|because|using|via|into|like|as|before|after|when|while|until|if|but|where|whose|without|against|between|during|per|based|out of|showing|explaining|announcing|saying|asking)\s|[,;:(]|\s-\s/;
const CONTAINERS = /^(?:(?:a|an|the|some|another|this|that|my|our|new|quick|short|first|\w+)\s+){0,3}(?:set|series|couple|bunch|pack|batch|pair|lot|kind|type|piece|draft|copy|version|round|week|month|page|selection|collection|list|few|number)s?\s+of\s+/;
const IS_NEW = /^(?:(?:me|us|him|her|them|everyone|[a-z]+)\s+)?(?:a|an|another|some|one|\d+|two|three|four|five|six|seven|eight|nine|ten|twelve|twenty|a few|a couple of|weekly|new)\b/;
const POINTS_BACK = /^(?:it|this|that|these|those|them|one|this one|that one|the same|something|anything|everything|again)\b(?!\s+(?:into|to)\b)/;
/** A finite verb makes a line a statement, not a bare "logo for a bakery, please". */
const SAYS_SOMETHING = /\b(?:is|are|was|were|be|been|am|has|had|have|does|did|do|look|looks|looked|went|goes|came|got|love|loves|loved|like|likes|liked|hate|hates|think|thinks|thought|feel|feels|felt|say|says|said|told|show|shows|showed|works|worked|seem|seems|cost|costs|sells|sold|earns|mean|means|matters|arrived|broke|fell|won|lost|happened|made|wrote|sent|paid|need|want|know)\b|'(?:s|re|m|ve|ll)\b/;
const A_NEED = /(?:^|[\s,;])(?:(?:i|we)(?:'re| are|'m| am)? (?:\w+ly |just |still |also )*(?:need|want|require|could use|would like|looking for|after)|(?:i|we)'d (?:like|love)|(?:can|could|may) (?:i|we) (?:get|have)|need|want|looking for|how about|what about|time for|stuck (?:on|with)|struggling with|(?:i'm|i am|we're|we are) working on|having trouble with|help (?:me |us )?with|need (?:some )?help with|need (?:some )?help on)\s+(?!to\b|you\b|a break|a rest|a holiday|a coffee|a drink|a nap|a moment|help (?:with|on|to)\b|it\b|that\b)/g;

/** The part of a sentence that names what is asked for, starting right after the doing word. */
function objectOf(rest: string, verb: string): { asked: string; around: string } {
  let t = rest.trim().replace(/^(?:me|us|him|her|them|my team|everyone)\s+(?=\S)/, "");
  // "Turn this into a poster", "put my logo on the flyer": the work is what comes after.
  if (/^(?:turn|convert|transform|change)$/.test(verb) || /^(?:this|that|it|these|them|my|the)\b[^,;]*\s(?:into|in to)\s/.test(t)) {
    const into = t.match(/^(.*?)\s(?:into|in to|to)\s+(.+)$/);
    if (into) { const o = objectOf(into[2]!, "make"); return { asked: o.asked, around: into[1] + " " + o.around }; }
  }
  if (/^(?:put|add|insert)$/.test(verb)) {
    const onto = t.match(/^(.*?)\s(?:on|onto|to|in|into)\s+(.+)$/);
    if (!onto) return { asked: "", around: t };
    const o = objectOf(onto[2]!, "make");
    return { asked: o.asked, around: onto[1] + " " + o.around };
  }
  // "An infographic out of these numbers" · "a set of icons" is about icons.
  const held = t.match(CONTAINERS);
  const lead = held ? held[0] : "";
  t = t.slice(lead.length);
  const m = (" " + t).match(EDGE);
  const cut = m ? Math.max(0, m.index! - 1) : t.length;
  let asked = t.slice(0, m && m.index === 0 ? 0 : cut + (m && /^\s/.test(m[0]) ? 0 : 1));
  // "…a logo and send it to me": the second doing word starts something else.
  const second = asked.match(new RegExp(`\\s(?:and|then|and then|&)\\s+(?=(?:${MAKING}|${WORKING}|${HANDLING}|turn|change|put|add|save|open|print|tell|let)\\b)`));
  if (second) asked = asked.slice(0, second.index);
  return { asked: lead + asked, around: t.slice(asked.length) };
}

/** Read a message once: does it ask for work, for what, and what is around it. */
export function askedOf(message: string): Asked {
  // Of something long, the start and the end: people put what they want before or after what they paste.
  const all = String(message ?? "");
  const text = plain(all.length > 2400 ? all.slice(0, 1600) + "\n" + all.slice(-800) : all).replace(/[ \t]+/g, " ").replace(/\b(can|could|would|will) u\b/g, "$1 you").replace(/\bpl[sz]\b/g, "please");
  const asked: string[] = [];
  const around: string[] = [];
  const doing: string[] = [];
  const how: string[] = [];
  let work = false;
  let vague = false;
  // "Do the plates and mugs go in the dishwasher?" tells nobody to do anything, so it is no order for what a method was got for.
  let asks = false;
  const take = (rest: string, verb: string): void => {
    work = true;
    if (!asks) how.push(verb);
    const o = objectOf(rest, verb);
    if (POINTS_BACK.test(o.asked.trim()) || !unitsOf(o.asked).some(strong)) vague = true;
    asked.push(o.asked);
    around.push(o.around, verb);
    const does = VERB.get(verb);
    if (does?.telling && !/^(?:plan|illustrate|outline|film|record|animate)$/.test(verb) && /^(?:the|this|that|these|those|my|our|his|her|their)\b/.test(o.asked.trim())) doing.push(unitsOf(verb)[0]?.k ?? does.base);
  };
  for (const whole of text.split(/(?<=[.!?])\s+|\n+/)) {
    const s = whole.trim().replace(OPENING, "");
    if (!s) continue;
    asks = /^do\b/.test(s) && s.endsWith("?");
    let found = false;
    for (const m of s.matchAll(VERBS)) {
      const at = m.index! + m[1]!.length;
      const before = s.slice(0, at);
      const verb = m[2]!;
      const rest = s.slice(at + verb.length).trim();
      if (!rest && !found) continue;
      const joined = found && /(?:\b(?:and|then|and then|also|or)|[,;&])\s*$/.test(before);
      const clause = before.replace(/^.*[,;:]\s*(?:and |so |but |then )?/, "");
      if (!(joined || MAY_ORDER.test(before) || MAY_ORDER.test(clause)) || NOT_AN_ORDER.test(before)) continue;
      if (NOT_WORK_AFTER.test(rest) || (/^(?:make|do|try|start)$/.test(verb) && MAKE_IT.test(rest))) continue;
      // "Get the newsletter done": the work is the newsletter.
      const done = /^get$/.test(verb) ? rest.match(/^(.+?)\s+(?:done|ready|finished|sorted|out the door)\b/) : null;
      if (done && unitsOf(done[1]!).some((u) => u.thing)) { take(done[1]!, "make"); found = true; }
      if (verb === "get") continue;
      if (HANDLES.test(verb) && !(IS_NEW.test(rest.replace(/^(?:me|us)\s+/, "")) && unitsOf(rest).some((u) => u.thing))) continue;
      if (/^(?:email|text|message)$/.test(verb)) {
        // "Email Tom that…" asks for an email, whatever it says.
        if (!/\b(?:a|an|about|to say|that)\b/.test(rest)) continue;
        take(`an email to ${rest}`, "write");
        found = true;
        continue;
      }
      if (!found) around.push(before);
      take(rest, verb);
      found = true;
    }
    if (found) continue;
    if (!A_QUESTION.test(s) || /^(?:what about|how about)\b/.test(s)) {
      for (const m of s.matchAll(A_NEED)) {
        const rest = s.slice(m.index! + m[0].length);
        if (NOT_AN_ORDER.test(s.slice(0, m.index!) + " ") || !unitsOf(rest).some(strong)) continue;
        take(rest, "make");
        found = true;
        break;
      }
    }
    if (found || A_QUESTION.test(s) || /!\s*$/.test(s)) { if (!found) around.push(s); continue; }
    // A bare "Logo for a bakery", "weekly sales report please": the thing itself is the order.
    const bare = s.replace(/[.]+$/, "").replace(/[\s,]*(?:please|thanks|thank you|now|asap|today)+$/, "");
    const units = unitsOf(bare);
    const polite = /\bplease\b/.test(s);
    if (bare.split(" ").length <= 12 && !SAYS_SOMETHING.test(bare) && !ONLY_MOVES.test(bare) && (polite || !/^(?:the|my|our|your|his|her|their|this|that|nice|great|good|lovely|cool|love|awesome|beautiful|what)\b/.test(bare)) && units.some((u) => u.thing && u.at < 6)) {
      take(bare, "make");
    } else around.push(s);
  }
  return { work, asked: asked.flatMap(unitsOf), around: around.flatMap(unitsOf), vague, doing, how };
}

/** Does it ask for something to be made or done? */
export const asksForWork = (message: string): boolean => askedOf(message).work;

// ── does this skill fit ──────────────────────────────────────────────────

/** What of a skill says when to use it. */
export interface Described {
  title: string; about: string; words: string; topic: string;
  /** What they were looking for when they got it on the Hive, in the words of that search: its title and tags, and then the rest of it. */
  gotFor?: { title: string; body: string } | null;
}

const LEAD_IN = /^(?:(?:how (?:to|i|we)|(?:a|an|the|my|our)|(?:better|faster|quick|quicker|easy|easier|simple|good|clean|smart|proven|repeatable|reliable)|(?:way|method|trick|guide|recipe|system|steps?|process|approach|checklist|template|routine)s?(?: (?:to|for|of))?)\s+)+/;
interface Read { head: Unit[]; tail: Unit[]; words: Unit[]; about: Unit[]; topic: string; makes: string[] }
/** The title up to "for", "from", "with"… is what the skill makes; the rest of it is detail. */
function readSkill(s: Described): Read {
  const title = plain(s.title);
  const t = title.replace(LEAD_IN, "") || title;
  const held = t.match(CONTAINERS);
  const from = held ? held[0].length : 0;
  const m = (" " + t.slice(from)).match(EDGE);
  const cut = m && m.index! > 0 ? from + m.index! - 1 : t.length;
  let head = unitsOf(t.slice(0, cut));
  let tail = unitsOf(t.slice(cut));
  // Nothing in the first half says anything ("My Monday thing, for…"): the whole title is what it says.
  if (!head.some(strong)) { head = [...head, ...tail]; tail = []; }
  // A stranger's title may name nothing that is on the list ("Short, honest shop texts"). What it was got for often does.
  const things = (units: Unit[]) => units.filter((u) => u.thing).map((u) => u.thing!);
  const named = things(head);
  return { head, tail, words: unitsOf(s.words), about: unitsOf(s.about), topic: s.topic, makes: named.length || !s.gotFor ? named : things(unitsOf(s.gotFor.title)) };
}

/** At least this much in common, and see `anchored`. One thing asked for by name is 3. */
const ENOUGH = 3;

/** How well a skill fits what is asked: 0 for not at all. */
export function fitOf(ask: Asked, skill: Described): { score: number; hits: Set<string> } {
  const none = { score: 0, hits: new Set<string>() };
  if (!ask.work) return none;
  const s = readSkill(skill);
  const makes = s.makes;
  // What they want made. When they point back ("can you fix it?") it is whatever the message is about.
  const named = ask.asked.filter((u) => u.thing).map((u) => u.thing!);
  const wants = named.length ? named : ask.vague ? ask.around.filter((u) => u.thing).map((u) => u.thing!) : [];
  if (wants.length && makes.length && !wants.some((w) => makes.some((m) => akin(w, m)))) return none;

  // "Translate this invoice" is a translator's work, not a job for a skill that makes invoices.
  if (ask.doing?.length) {
    const knows = new Set([...s.head, ...s.tail, ...s.words, ...s.about].map((u) => u.k));
    if (!ask.doing.some((k) => knows.has(k))) return none;
  }

  // "Birthday invitation" and a skill for wedding invitations: the same thing, of another sort.
  const sortOf = (units: Unit[]) => units.filter((u) => !u.thing && u.s >= 2).map((u) => u.k);
  if (named.length && makes.length && !ask.around.some((u) => sortOf(s.head).includes(u.k))) {
    const theirs = sortOf(ask.asked);
    const its = sortOf(s.head);
    const all = new Set([...s.head, ...s.tail, ...s.words, ...s.about].map((u) => u.k));
    if (theirs.length && its.length && !theirs.some((k) => all.has(k)) && !its.some((k) => theirs.includes(k))) return none;
  }

  // Each word they said, once, with how close it stands to what is asked for.
  const said = new Map<string, { s: number; near: number }>();
  const say = (k: string, strength: number, near: number) => {
    const had = said.get(k);
    if (!had || had.s * had.near < strength * near) said.set(k, { s: strength, near });
  };
  const open = !named.length;
  for (const u of ask.asked) {
    say(u.k, u.s, 1);
    if (u.thing) for (const k of kindsOf(u.thing).slice(1)) say(k, 0.75, 1);
  }
  for (const u of ask.around) {
    // "An email about the overdue invoice": a payment reminder is a kind of email, so it is what's asked.
    const isIt = u.thing && named.some((n) => n !== u.thing && kindsOf(u.thing!).includes(n));
    say(u.k, u.s, open || isIt ? 1 : 0.6);
  }

  const hits = new Set<string>();
  const counted = (units: Unit[], weight: number): { sum: number; strong: Set<string> } => {
    let sum = 0;
    const found = new Set<string>();
    for (const u of units) {
      const m = said.get(u.k);
      if (!m || hits.has(u.k)) continue;
      hits.add(u.k);
      // Another thing than the one it makes says less about it ("chart" among an infographic skill's words).
      const strength = u.thing && makes.length && !makes.some((x) => akin(x, u.thing!)) ? Math.min(1.5, m.s) : Math.min(m.s, Math.max(u.s, 0.75));
      sum += strength * m.near * weight;
      if (m.s >= 1.5) found.add(u.k);
    }
    return { sum, strong: found };
  };
  // `words` first: they say when to use it, so they count in full. Then the title, held to all of it: a skill
  // for wedding invitations is not one for every invitation.
  const words = counted(s.words, 1);
  const must = [...new Set(s.head.filter(strong).map((u) => u.k))];
  const covered = must.length ? must.filter((k) => said.has(k)).length / must.length : 0;
  const headUnits = s.head.filter((u) => !hits.has(u.k));
  const head = counted(headUnits, 0.5 + covered / 2);
  const inHead = must.filter((k) => hits.has(k));
  const tail = counted(s.tail, 0.6);
  const about = counted(s.about, 0.6);
  let score = words.sum + head.sum + tail.sum + about.sum;
  // All of what it says it is for, asked for in so many words ("Bookkeeping": "do my bookkeeping").
  if (must.length === 1 && inHead.length && ask.asked.some((u) => u.k === must[0])) score += 1;
  if (wants.some((w) => THING.get(w)?.topic === s.topic) || (!wants.length && s.topic === "planning" && ask.around.some((u) => u.k === "plan"))) score += 0.5;

  const strongHits = new Set([...words.strong, ...head.strong, ...tail.strong, ...about.strong]);
  // Something has to hold it: the title's own subject, or several telling words together.
  // Or the very thing they ask for, named among the words that say when to use it.
  const listed = s.words.some((u) => u.thing && !THING.get(u.thing)!.coarse && (named.includes(u.thing) || (!named.length && ask.around.some((a) => a.thing === u.thing))));
  const anchored = inHead.length > 0 || (listed && !(named.length && makes.length && !named.some((n) => makes.includes(n)) && strongHits.size < 2)) || strongHits.size >= (makes.length ? 3 : 2);
  if (score >= ENOUGH && anchored) return { score, hits: strongHits };
  return forWhatItWasGot(ask, skill) ?? none;
}

/** Orders that make or write something, or only say "do": "fix the mug" and "photograph the mug" are other work. */
const MAKES_WORDS = /^(?:do|write|rewrite|draft|make|finish|prepare|create|start|try|add)$/;
/**
 * "Now do the mug for the shop too", from somebody who got a way of writing shop texts because they looked for "descriptions for
 * handmade plates, bowls, mugs and vases". Nothing in its title says mug, and in a real run it stayed out of the very text it was
 * bought for. So when they ask for one of the things their own search named, by name, and at least one more of its words stands beside
 * it, it fits. As strict as the rest: only an order that makes something, and never when they name another kind of thing to be made.
 */
function forWhatItWasGot(ask: Asked, skill: Described): { score: number; hits: Set<string> } | null {
  if (!skill.gotFor || !ask.how?.some((v) => MAKES_WORDS.test(v))) return null;
  if ([...ask.asked, ...ask.around].some((u) => u.thing && !unitsOf(skill.gotFor!.title).some((g) => g.thing && akin(g.thing, u.thing!)))) return null;
  const units = unitsOf(`${skill.gotFor.title}\n${skill.gotFor.body}\n${skill.words}`);
  const its = new Set(units.filter((u) => u.s >= 2).map((u) => u.k));
  const strongIn = (units: Unit[]) => new Set(units.filter((u) => u.s >= 2 && its.has(u.k)).map((u) => u.k));
  const asked = strongIn(ask.asked), all = new Set([...asked, ...strongIn(ask.around)]);
  // "The text for the vase in my shop": what is asked for is only called what the search called it, and the thing stands behind it.
  const called = ask.asked.length > 0 && ask.asked.every((u) => units.some((x) => x.k === u.k));
  return (asked.size || called) && all.size >= 2 ? { score: ENOUGH + (all.size - 2) * 0.5, hits: all } : null;
}

/**
 * The skills that fit, best first. A second one only when it is for something the first is not ("a logo
 * and a job ad"): two methods for the same thing pull in two directions.
 */
export function fitting<T extends Described>(message: string, skills: readonly T[], most = 2): T[] {
  const ask = askedOf(message);
  if (!ask.work) return [];
  const all = skills.map((skill, i) => ({ skill, i, ...fitOf(ask, skill) })).filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i);
  const out: typeof all = [];
  for (const x of all) {
    if (out.length >= most) break;
    if (out.length && (x.score < out[0]!.score * 0.6 || ![...x.hits].some((h) => !out.some((o) => o.hits.has(h))))) continue;
    out.push(x);
  }
  return out.map((x) => x.skill);
}

/** Said between two requests without being one: "thanks!", "ok nice". */
const SMALL = /^(?:(?:ok|okay|thanks|thank you|thx|great|perfect|nice|cool|lovely|awesome|good|yes|yeah|yep|love it|like it|that's|it's|very|much|so|looks|looking|better|now|wow|ha|haha|:\)|👍)[\s,.!]*)+$/i;

/** The answer to "I can ask a few questions, or just go for it?" (oneMode.ts): it names nothing, and starts the work asked for before it. */
const GO = /^(?:(?:ok|okay|yes|yeah|sure|please|no|nah)[\s,.!]+)*(?:just\s+)?(?:go(?:\s+for\s+it|\s+ahead)?|do\s+it|start)(?:\s+(?:now|please))?[\s.!]*$/i;

/**
 * The words a skill is chosen by. "Make it shorter" names nothing: it belongs to the request it changes, so
 * that request is read with it, and so it is with "Just go for it". Only an unbroken line of such changes reaches back; anything else in
 * between means they moved on.
 */
export function inContext(message: string, earlier: readonly string[]): string {
  if (!GO.test(message)) {
    const now = askedOf(message);
    if (!now.work || !now.vague || now.asked.some((u) => u.thing) || message.length > 400) return message;
  }
  for (let i = earlier.length - 1; i >= 0 && i >= earlier.length - 6; i -= 1) {
    const said = String(earlier[i] ?? "").trim();
    if (!said || SMALL.test(said) || GO.test(said)) continue;
    const then = askedOf(said);
    if (!then.work) return message;
    if (!then.vague || then.asked.some((u) => u.thing)) return said + "\n" + message;
  }
  return message;
}
