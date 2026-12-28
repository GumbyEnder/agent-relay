/**
 * Does this turn need the web pre-pass? (CR-41, second pass — room 13752)
 *
 * The pre-pass exists for two reasons (see server.ts): the spoken lane has no tools,
 * and the text lane will answer a price from memory when it can. Both are real.
 *
 * What it must NOT do is search the web for a question the person's own file answers.
 * Live QA on main 57eddf3c, signed in, both widths:
 *
 *   "What's in qa648-table-1754520000.csv? Read the csv and list every row with its
 *    qty and price."
 *
 * matched PRICE_WORDS on "price" — which here is a column name — so the harness
 * searched the web for a question about the owner's CSV, handed the model a page to
 * cite, and the reply ended "Source: https://www.geeksforgeeks.org/pandas/…". The
 * citation guard could not remove it: the pre-pass block is in its allow-list (a
 * search turn must be able to cite its results), so the link counted as earned.
 * Without the word "price" the same ask cited nothing — the tell that the words, not
 * the work, decided.
 *
 * So the decision is a pure function of the turn, and it is pinned by a test: a turn
 * that asks to read a table or item the person already has is answered from that file,
 * unless the same breath explicitly asks for the live web ("…and look up today's
 * gold price"), which keeps its lookup and its real source.
 */

import { asksToReadTable } from "./tableRead";
import { asksToOpenItem } from "./openItem";
import { forbidsTheWeb, needsWebLookup } from "./voiceTools";
import { asksForComparison, numericAmountsIn } from "./calc";
import { urlsIn } from "./replyGuards";

// forbidsTheWeb lives in voiceTools (this module imports it — the reverse
// would be a cycle) and is re-exported here so every reader of the web
// decision keeps one import site.
export { forbidsTheWeb };

/** A note that was asked to be written from research ("save the current price…"). */
const RESEARCH_WORDS =
  /\b(research|look ?up|find out|check|verify|current|latest|today|right now|how much|price|cost|deadline|hours)\b/i;

/**
 * Wording that asks the live web for something, even in a turn that also reads a file.
 * Deliberately about the ASK, not about nouns: "price" is a column in a CSV and a
 * question about the world, and only verbs tell them apart.
 *
 * Recency words ("current", "latest", "today", "right now") are NOT on this list, and
 * that is the trap this pass exists to close (room 14002): they are column headers and
 * file provenance — "list every row with its current price", "read today's orders.csv",
 * "the latest quote.xlsx" — so treating them as a web ask re-armed the pre-pass on the
 * owner's own file and handed the model a page to cite. A genuine world question does
 * not need them here: it is not a file read, so `needsWebLookup` below still sees
 * "current"/"today" and searches, with its real source.
 */
const ASKS_THE_WEB =
  /\b(?:search|google|look\s*(?:it|that|this)?\s*up|find\s+out|research|browse|online|on\s+the\s+web|internet|website|url|cite|sources?|news|exchange\s+rate|going\s+rate)\b|https?:\/\//i;

/**
 * The other half of that distinction (room 14035, case F): a file read that also asks
 * about the world is still a world question. Dropping the recency words from
 * ASKS_THE_WEB fixed "list every row with its current price" but silenced
 *
 *   "Read my quote.csv and compare it with today's gold price."
 *   "Read my quote.csv and tell me the current gold price."
 *   "Open my portfolio.csv and check each row against the latest price."
 *   "What's in my holdings.xlsx? Update each with the current market price."
 *
 * — each answered a live price from memory, one with no source at all. The recency
 * word alone cannot decide: it is a column in "its current price" and the world in
 * "today's gold price". What it sits next to decides. So a recency word within a few
 * words of something whose value changes is a live-world ask, and so is "the current
 * price" / "the latest price" with no file name after it (a column is "its current
 * price"; the market's is "the latest price").
 */
const WORLD_NOUN_CORE =
  "(?:gold|silver|copper|oil|bitcoin|btc|ethereum|crypto(?:currency)?|stocks?|stock\\s+market|markets?|spot\\s+price|spot|index|indices|s&p(?:\\s*500)?|nasdaq|dow(?:\\s+jones)?|ftse(?:\\s*100)?|nikkei(?:\\s*225)?|russell\\s*2000|vix|exchange\\s+rate|fx\\s+rate|interest\\s+rate|mortgage\\s+rate|inflation|consumer\\s+price\\s+index|cpi|gdp|unemployment|weather|temperature|forecast|news)";
/**
 * Sixth pass (room 14141 §b): a world noun followed by a structural word is a column,
 * a card or a board in the person's own work, not the world.
 *
 *   "Today I moved 3.5 points of effort into the index card column."
 *   "Your markets section has 1,200 entries today."
 *
 * The first armed the live-world test through "index", the second through "markets";
 * both are board talk and both forced a needless lookup. A market index is the S&P,
 * the Nasdaq, "the index is up" — never an index CARD.
 */
const STRUCTURAL_AFTER =
  "(?!\\s+(?:card|cards|deck|decks|column|columns|panel|panels|tab|tabs|entry|entries|value|values|section|sections|page|pages|field|fields|table|tables|file|files|row|rows|record|records|item|items|count|counts|total|totals|level|levels|name|names|list|lists|board|boards|report|reports|folder|folders))";
const WORLD_NOUN = `${WORLD_NOUN_CORE}${STRUCTURAL_AFTER}`;
const RECENCY_WORD =
  "(?:current|currently|now|today'?s?|tonight|latest|live|right\\s+now|this\\s+(?:morning|afternoon|evening|week|month))";
/** Up to four words between them: "today's gold price", "the current market price". */
const RECENT_WORLD_NOUN = new RegExp(
  `\\b${RECENCY_WORD}\\b(?:\\s+[\\w'’&$%.,/-]+){0,4}\\s+${WORLD_NOUN}\\b|\\b${WORLD_NOUN}\\b(?:\\s+[\\w'’&$%.,/-]+){0,4}\\s+${RECENCY_WORD}\\b`,
  "i",
);
/** A file's own name is never a world noun: "stocks.csv" is not the stock market. */
const FILE_NAME = /\b[A-Za-z0-9_.&%-]+\.(?:csv|xlsx?|tsv|txt|pdf|docx?|pptx?)\b/gi;
/** The same file-name test without the /g flag: `.test` on a global regex moves its cursor. */
const HAS_FILE_NAME = new RegExp(FILE_NAME.source, "i");

/**
 * Fifth pass (room 14060, devboardsgrok's 14051): the world-noun list was still
 * matching COLUMN HEADERS in a question about the owner's own file.
 *
 *   "inventory.csv … its current stock level"        ("stock")
 *   "sensors.csv … each room's current temperature"  ("temperature")
 *   "report.pdf … the latest index value it lists"   ("index")
 *   "notes.txt and now summarize the news section"   ("news")
 *   "budget.xlsx? Show the current price for each line"  ("the current price")
 *
 * In a turn that names a file (or asks to read a table/item), a world noun that
 * follows a possessive ("its", "each room's") or is followed by a structural word
 * ("level", "value", "section") is a column, and a "current price … for each line"
 * is one per row. Both are read out of the file; neither is the market. The file
 * context is required: "what's the current temperature" with no file is still the
 * world, and "the news section" of a website is still news.
 */
const COLUMN_NOUN = "(?:level|levels|column|columns|section|sections|value|values|count|counts|qty|quantity|field|fields|header|headers|category|categories|status|figure|figures)";
/** "stock level", "index value", "news section" — the noun names a column, not the world. */
// Built on the CORE noun list, not the structural-filtered one: its whole job is to
// recognise "news section", "index value", "stock level" so they can be taken OUT of
// the words the world/ask-the-web tests judge. The filter above already stops them
// reading as the world; this stops them reading as "news" or "the index" either.
const WORLD_NOUN_THEN_COLUMN = new RegExp(`\\b${WORLD_NOUN_CORE}\\b\\s+${COLUMN_NOUN}\\b`, "gi");
/** "its current stock", "each room's current temperature" — a cell, not the market. */
const WORLD_NOUN_WITH_COLUMN_CUE = new RegExp(
  `(?:\\b(?:its|their)\\b|\\b(?:each|every|per)\\s+[\\w'’-]+'?s?\\b)(?:\\s+${RECENCY_WORD})?\\s+${WORLD_NOUN}\\b`,
  "gi",
);
/** "the current price for each line": one figure per row of their file, not a live one. */
const THE_RECENT_PRICE_IS_A_COLUMN =
  /\bthe\s+(?:current|latest|today'?s?|live)\s+price\s+(?:for|of|on|per)\s+(?:each|every|all|the)\s+(?:line|lines|row|rows|item|items|entry|entries|record|records)\b/i;
/**
 * A figure being quoted FROM the world needs no recency word: "what gold is
 * trading at" (devboardsgrok's 14051) asks the live market as plainly as "today's
 * gold price" does. The verb is the tell, and the noun has to be a world noun.
 *
 * Sixth pass (room 14141 §b, frodo's 14153 measurement): `going` is not the market's
 * verb. "how is the market going for our launch" and "how is the market going at
 * launch" are pep talk about a launch, and both forced a lookup. A real ask that uses
 * "going" still searches through the world noun + recency pair ("how is bitcoin going
 * today"), so deleting the verb costs no recall.
 */
const TRADING_AT =
  /\b(?:trading|trades|traded|selling|sells|sold|quoted|priced)\s+(?:at|for|around|near)\b|\bwhat(?:'s| is)?\s+\w+\s+worth\b/i;
/** The noun list on its own, for "is this sentence about the world at all?". */
const WORLD_NOUN_ONLY = new RegExp(`\\b${WORLD_NOUN}\\b`, "i");
/** Verbs that say "read what I already have" when the turn names the file. */
const READS_A_NAMED_FILE =
  /\b(?:read|open|show|list|summari[sz]e|tell me|give me|what does|what'?s in|whats in|go through|walk me through|explain)\b/i;

/** The market's number, not a column: "against the latest price". */
const THE_RECENT_PRICE = /\bthe\s+(?:current|latest|today'?s?|live)\s+price\b/i;
/** …unless it is the file's own name: "What's in the latest price list.csv?" */
const THE_RECENT_PRICE_IS_A_FILE =
  /\bthe\s+(?:current|latest|today'?s?|live)\s+price\s+(?:[A-Za-z0-9_.&%-]+\s+){0,3}[A-Za-z0-9_.&%-]+\.(?:csv|xlsx?|tsv|txt|pdf)\b/i;

/**
 * The turn's words with file names — and, in a turn that names a file or asks to read
 * a table/item, its column headers — removed. One form of the turn, so the world test
 * and the "did they ask the web" test judge the same words.
 */
function judgedText(m: string): string {
  let judged = m.replace(FILE_NAME, " ");
  if (HAS_FILE_NAME.test(m) || asksToReadTable(m) || asksToOpenItem(m)) {
    judged = judged.replace(WORLD_NOUN_THEN_COLUMN, " ").replace(WORLD_NOUN_WITH_COLUMN_CUE, " ");
  }
  return judged;
}

/** Did the turn ask about something in the world whose value changes, right now? */
export function asksTheLiveWorldThisTurn(message: string): boolean {
  const m = String(message || "");
  if (!m.trim()) return false;
  // Judge the words, not the file names: a file called stocks.csv asks nothing of the
  // market, and in a question about a file they already have a world noun beside a
  // possessive or a structural word is a column header (fifth pass, room 14060).
  const judged = judgedText(m);
  if (RECENT_WORLD_NOUN.test(judged)) return true;
  // "what gold is trading at" — a live number without a recency word.
  if (TRADING_AT.test(judged) && WORLD_NOUN_ONLY.test(judged)) return true;
  return (
    THE_RECENT_PRICE.test(judged) &&
    // Both exceptions read the words as typed: the file's own name is only visible
    // before FILE_NAME is blanked ("the latest price list.csv").
    !THE_RECENT_PRICE_IS_A_FILE.test(m) &&
    !THE_RECENT_PRICE_IS_A_COLUMN.test(m)
  );
}

/**
 * CR-61 (#739): did this turn ask the live web, in words?
 *
 * One read, used twice — by `needsWebPrepass` below, and by the hard rule in
 * toolSelect.ts ("material in hand and no web ask => no web tools"). It is the
 * three shapes a person actually uses, and no more: a URL, a web verb
 * ("look up", "search", "browse", "find out"), or a question about something
 * whose value changes ("today's gold price", "the latest price"). The column
 * and file-name exceptions belong to `asksTheLiveWorldThisTurn`, which knows
 * "its current price" in their own spreadsheet is a header, not the market.
 */
export function asksForTheWeb(message: string): boolean {
  const m = String(message || "");
  if (!m.trim()) return false;
  // The negated phrasing of the ask: "do not browse the web" contains every
  // trigger word above while asking for the opposite. An explicit prohibition
  // is not a web ask — the tools do not stay for it, the pre-pass does not
  // fire for it, and no Source line is earned from it (room #19085).
  if (forbidsTheWeb(m)) return false;
  if (ASKS_THE_WEB.test(judgedText(m))) return true;
  return asksTheLiveWorldThisTurn(m);
}

/** Did the owner ask, in words, to read a table or an item they already have? */
export function readsOwnFileThisTurn(message: string): boolean {
  const m = String(message || "");
  if (!m.trim()) return false;
  // "summarize the news section" of their own notes is not "search the news": the
  // ask-the-web test reads the same column-stripped words as the world test, or
  // "news" alone would answer "yes, browse" for a heading in their file.
  if (ASKS_THE_WEB.test(judgedText(m))) return false;
  // A named file counts as theirs when the turn also says what to do with it.
  // Fifth pass (room 14060, devboardsgrok's 14051): "What does report.pdf say? Show me
  // the latest index value it lists" and "Read notes.txt and now summarize the news
  // section" name the file and read it, but neither says "read the table" or "open
  // the item" in the shapes tableRead/openItem look for — so the file guard missed
  // them and `needsWebLookup` searched the web on "latest index value" and "news".
  // "Compare" is deliberately NOT a read verb: "compare report.pdf with the S&P 500"
  // is a file read plus a world question, and the world half must keep its lookup.
  const namedFileRead = HAS_FILE_NAME.test(m) && READS_A_NAMED_FILE.test(m);
  if (!(namedFileRead || asksToReadTable(m) || asksToOpenItem(m))) return false;
  // A file read that also asks the world for a number is not answered by the file.
  return !asksTheLiveWorldThisTurn(m);
}

export interface WebPrepassInput {
  surface: "text" | "voice";
  lockdown: boolean;
  orchestrating: boolean;
  message: string;
  /** Their last two turns: "no, I mean the cheapest one" is looked up with its question. */
  earlierAsks?: string[];
  /** The turn asks for a file to be made or saved. */
  wantsLibraryFile: boolean;
}

/**
 * H-01 (room 15720, the Dec 12 evening run): a make-request over pasted
 * content. Sales-sync notes were pasted and the ask was "make an action list
 * with owner and due date"; the pre-pass judged the whole blob, a link inside
 * the notes flipped it, and 5 of 5 replies ended "Source:
 * https://autoaction.app/" — a page nobody needed — with a resolved "next
 * wed" the reply never disclosed.
 *
 * On such a turn the ASK is the request and the pasted lines are material, so
 * the lookup tests judge the ask, not the blob. A real lookup ask keeps its
 * pre-pass, because the ask itself is what gets judged: "look up today's gold
 * price and make me a note of it" still searches, and a link the person wants
 * read still opens (the ask carries the link).
 *
 * Returns the ask when the message is notes-shaped AND carries a short
 * make-request paragraph; null otherwise, and the caller falls through to
 * today's tests unchanged.
 */
/** Lines a paste is written with: bullets, numbered items, headings, brackets. */
const NOTE_LINE = /^\s*(?:[-*•–—]|\d+[.)]\s|#{1,4}\s|\[[^\]]+\])/;
/** "Raj: chase the Chinon quote" — a labelled line, the shape of sync notes. */
const LABELLED_LINE = /^[A-Za-z][A-Za-z0-9 &'/.-]{0,40}:\s+\S/;
/**
 * #907 (CR-60, h18-supplier-email-source + live-bogus-source-line): the header
 * of a pasted email — "From: dana@northfield.co", "Subject: Invoice 4471".
 * A header line is the cue an email carries instead of three note lines, so it
 * arms the paste gate at ANY length: an email plus a one-line ask is four
 * lines, and the invoice email's two header lines never reached the old
 * three-cue bar. Without this the ask judged the whole blob, the link inside
 * the email flipped the web, and the turn read the customer's own invoice page
 * and printed a Source: line nobody asked for.
 */
const EMAIL_HEADER_LINE = /^[ \t]*(?:from|subject|sent|date|sender|reply-to)\s*:\s+\S/i;
/**
 * Defect 3 (room 16905): the paste does not need a blank line before the
 * question. Notes then "What did we decide?" on the next line is ONE paragraph
 * to a blank-line split, so the ask was read as material and the URL inside the
 * notes still went to the web. The person's own ask is recognisable on its own:
 * a question mark, or an imperative/wh- opener. A note's own prose ("Grace will
 * circulate the revised copy by Wednesday.") is neither, so it stays material.
 */
const ASK_SHAPED_LINE =
  /(?:\?\s*$)|^(?:please|can you|could you|would you|will you|tell me|give me|show me|read|open|summari[sz]e|make|write|draft|create|build|prepare|produce|organi[sz]e|put together|turn|convert|edit|rewrite|list|check|look|find|what|how|when|where|who|why|which|is|are|do|does|did|should)\b/i;

/**
 * Defect 1 (room 16905): an ask that POINTS BACK at the pasted link. "Can you
 * read this link and tell me what it says?" and "Read the link." carry no URL of
 * their own — the URL is in the notes above — so the URL test and the web-verb
 * test both missed them, and a paste turn was barred from the web it was asking
 * for. The shapes are exact and local: a demonstrative or possessive before
 * link/url/website, "the link above", or a read verb on the link. "page" alone is
 * NOT here on purpose: "update the landing page copy" is about the material.
 */
const PASTED_LINK_ASK =
  /\b(?:(?:this|that|the|these|those|your|my)\s+(?:link|links|url|urls|web\s?site|web\s?page)\b|(?:link|url)\s+(?:above|below|you\s+sent|i\s+(?:pasted|sent|shared)))\b|\b(?:read|open|visit|check|fetch|look\s+at|browse|summari[sz]e|say)\s+(?:the\s+|this\s+|that\s+|my\s+|your\s+)?(?:link|url|web\s?site|web\s?page)\b/i;

/** Does the ask point back at a link that is already in hand? */
export function asksForThePastedLink(ask: string): boolean {
  const a = String(ask || "");
  return a.trim() !== "" && PASTED_LINK_ASK.test(a);
}

/** A paragraph that asks for something to be made of the material. */
const PASTE_ASK =
  /\b(?:make|write|draft|create|build|prepare|produce|summari[sz]e|organi[sz]e|put together|turn|convert|edit|rewrite|checklist|to-?do list|action list|task list)\b/i;

/**
 * CR-61 Bug B (room 16871, QA on 1b72ca93): the paste is detected on its own
 * shape, never on the trailing ask. Detection used to require a make verb in a
 * short paragraph, so "What did we decide?" over pasted notes never armed it —
 * the URL inside the notes was read from the web and cited — and "draft" in
 * "the Q4 report draft" counted as that make verb, which broke detection even
 * for "Summarize". Returns the message's paragraphs when it is notes-shaped,
 * null otherwise. The make-verb read stays in `askOverPastedContent`, which
 * now scans only the paragraphs OUTSIDE the paste.
 */
function pasteParagraphsIfNotesShaped(message: string): string[] | null {
  const m = String(message || "").trim();
  if (!m) return null;
  const lines = m.split("\n");
  // #907: an email is a paste at any length — "From:/Subject:" is the cue it
  // carries instead of three note lines, and an email plus a one-line ask is
  // four lines (live-bogus-source-line). The email's own header lines arm the
  // gate; the note-shape bars below only apply when there is no email header.
  const emailCued = lines.some((l) => EMAIL_HEADER_LINE.test(l));
  if (!emailCued && lines.length < 5) return null;
  const cued = lines.filter((l) => NOTE_LINE.test(l) || LABELLED_LINE.test(l)).length;
  // A messy paste is not always bulleted: a long many-line message counts too,
  // as long as some line carries a paste cue.
  if (!emailCued && cued < 3 && !(lines.length >= 8 && cued >= 1)) return null;
  const paragraphs = m.split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  // Defect 3 (room 16905): the ask does not need a blank line before it. Peel
  // the person's own trailing ask lines off the material first, so a paste that
  // ends "…\nWhat did we decide?" is material + ask, not one blob.
  splitTrailingAsk(paragraphs);
  if (paragraphs.length < 2) return null;
  return paragraphs;
}

/**
 * Defect 3 (room 16905): notes and the question on the very next line are ONE
 * paragraph to a blank-line split, so the question was read as material and the
 * paste never armed. A trailing run of ask-shaped lines that are not note lines
 * is the person's own words: peel it into its own paragraph, leaving at least
 * one line of material behind. At most three lines are peeled, and a note's own
 * prose ("Grace will circulate the revised copy by Wednesday.") is neither a
 * question nor an imperative, so it stays where it is.
 */
function splitTrailingAsk(paragraphs: string[]): void {
  const idx = paragraphs.length - 1;
  if (idx < 0) return;
  const last = paragraphs[idx];
  if (!isPasteParagraph(last)) return;
  // #907: an email is material whole. Its body lines end in questions aimed at
  // the email's RECIPIENT ("can you confirm you got it?"), which the peel below
  // would read as the person's ask and lift OUT of the material — putting the
  // email's own link back into the judged words (D1b's shape, and the live
  // bogus-Source-line regression). The person's words on an email turn are a
  // paragraph of their own — a leading request or a trailing question after a
  // blank line — never a line peeled off the email itself.
  if (last.split("\n").some((l) => EMAIL_HEADER_LINE.test(l))) return;
  const lines = last.split("\n");
  let start = lines.length;
  while (start > 1 && lines.length - start < 3) {
    const line = lines[start - 1].trim();
    if (!line) break;
    if (NOTE_LINE.test(line) || LABELLED_LINE.test(line)) break;
    if (!ASK_SHAPED_LINE.test(line)) break;
    start--;
  }
  if (start <= 0 || start >= lines.length) return;
  const material = lines.slice(0, start).join("\n").trim();
  const ask = lines.slice(start).join("\n").trim();
  if (!material || !ask || isPasteParagraph(ask)) return;
  paragraphs.splice(idx, 1, material, ask);
}

/**
 * Inside a turn already judged as a paste, ANY cue line (bullet, number,
 * heading, label) marks the paragraph as material — a messy paste is not
 * always bulleted, and H-01's regression pins exactly that. A long blob is
 * material whatever it looks like. What survives is short prose: the person's
 * own words around the paste (the make-ask, a "What did we decide?", an
 * "Also, check online whether…"), which is what a web ask is judged on.
 */
function isPasteParagraph(p: string): boolean {
  const lines = p.split("\n").map((l) => l.trim()).filter(Boolean);
  const cued = lines.filter((l) => NOTE_LINE.test(l) || LABELLED_LINE.test(l) || EMAIL_HEADER_LINE.test(l)).length;
  return cued >= 1 || p.replace(/\s+/g, " ").length > 400;
}

/**
 * #907: is this paragraph the person talking? A question mark at the end, or
 * an ask opener ("what do i owe…", "turn this into…") — the shape a trailing
 * question over a pasted email has. Used only inside an email-shaped turn to
 * find where the email block ends: the body's own prose is not ask-shaped, and
 * the person's words around the email are.
 */
function isAskShapedParagraph(p: string): boolean {
  return ASK_SHAPED_LINE.test(p);
}

/**
 * #907: the person's own paragraphs — what every web judgment reads. On a
 * notes paste that is the prose outside the note-shaped blocks; on an
 * EMAIL-shaped turn it is the prose outside the email block, and the email
 * block is the run from its first header line through the body that follows
 * it (the h18 invoice email: header paragraph, then "Hi, invoice 4471 … the
 * line items are at https://…" — prose with no cue line, which the old
 * isPasteParagraph read as the person's own words, so the customer's own
 * invoice link went to read_web_page). The block stops at the first ask-shaped
 * paragraph: the person's question AFTER the email is their words, the email's
 * own questions inside it are material.
 */
function ownParagraphs(paragraphs: string[]): string[] {
  if (paragraphs.some((p) => EMAIL_HEADER_LINE.test(p))) {
    const first = paragraphs.findIndex((p) => EMAIL_HEADER_LINE.test(p));
    let end = first;
    while (end + 1 < paragraphs.length && !isAskShapedParagraph(paragraphs[end + 1])) end++;
    const block = new Set(paragraphs.slice(first, end + 1));
    return paragraphs.filter((p) => !block.has(p) && !isPasteParagraph(p));
  }
  return paragraphs.filter((p) => !isPasteParagraph(p));
}

export function askOverPastedContent(message: string): string | null {
  const m = String(message || "").trim();
  if (!m) return null;
  const paragraphs = pasteParagraphsIfNotesShaped(m);
  if (!paragraphs) return null;
  // The ask is read ONLY outside the paste (Bug B, room 16871): a make verb
  // inside the material ("the Q4 report draft") never marks its own paragraph
  // as the ask, and a link inside the material never reads as a web ask.
  // #907: on an email-shaped turn the body after the header block is the
  // email's material, not the person's words (ownParagraphs).
  const own = ownParagraphs(paragraphs);
  const asking = own.filter((p) => p.length <= 400 && PASTE_ASK.test(p));
  if (asking.length) {
    // The ask must be a minority of the words: a request with a bullet or two
    // inside it is a make-request turn the existing tests already handle.
    const askText = asking.join("\n");
    if (askText.replace(/\s+/g, " ").length >= m.replace(/\s+/g, " ").length * 0.6) return null;
    return askText;
  }
  // No make verb at all: the paste still arms (the material is in hand
  // whatever the ask is), and the person's own prose — the trailing question —
  // is the ask that every judgment reads.
  return own.join("\n");
}

/**
 * The person's own words on a paste turn, for judging a web ask (#772 fix,
 * room 16613; Bug B, room 16871): every paragraph OUTSIDE the paste — the
 * make-ask when there is one, and any other prose ("What did we decide?",
 * an "Also, check online whether…"). The pasted block is the note-shaped
 * majority (bullets, numbers, headings, labelled lines) plus long blobs;
 * H-01's lesson stands: a link or a price word inside the paste never arms
 * the web. Returns null when the message is not a paste turn, so the caller
 * reads the whole message as before.
 */
export function personWordsOutsidePaste(message: string): string | null {
  const m = String(message || "").trim();
  if (!m) return null;
  const pasteAsk = askOverPastedContent(m);
  if (pasteAsk == null) return null;
  const own = ownParagraphs(pasteParagraphsIfNotesShaped(m) ?? []);
  const askLines = new Set(pasteAsk.split("\n"));
  const extra = own.filter((p) => !askLines.has(p));
  const judged = [pasteAsk, ...extra].join("\n").trim();
  // Defect 4 (room 16905): a paste with NO question has no person words outside
  // it. Returning "" made `handsToAgents(personWordsOutsidePaste(m) ?? m)` judge
  // an empty string, so a pasted list that used to count as agent work stopped
  // doing so; null sends both callers back to the whole message, as before.
  return judged === "" ? null : judged;
}

export function needsWebPrepass(opts: WebPrepassInput): boolean {
  if (opts.lockdown || opts.orchestrating) return false;
  // The spoken lane has no tools: the pre-pass is its only way to look anything up,
  // and a spoken turn never appends a Source line (server.ts gates that on text).
  if (opts.surface === "voice") return true;
  if (opts.surface !== "text") return false;
  // The negated-web guard: an explicit no-web instruction — in the person's own
  // words OR inside the pasted material ("do not browse the web") — keeps the
  // research pre-pass off for this turn. Reading a ban off the paste is the safe
  // direction: it can only withdraw the web, never arm it. H-01's lesson stands
  // for the other direction — the paste is never read as an ASK.
  if (forbidsTheWeb(opts.message)) return false;
  // The file answers this turn: nothing was opened but the person's own table or item.
  if (readsOwnFileThisTurn(opts.message)) return false;
  // H-01 (room 15720): a make-request over pasted content is judged on its ask.
  // The notes are material to organise; a link, a name or a price word inside
  // them is not a question about the world. #772 (room 16613): the judged text
  // is every paragraph OUTSIDE the paste, not only the make-verb ones — the
  // eval h01b's "Also, check online whether…" keeps its pre-pass this way.
  const pasteJudged = personWordsOutsidePaste(opts.message);
  if (pasteJudged != null) {
    // Defect 1 (room 16905): "read this link" / "the link above" points back at
    // the URL in the notes without repeating it. That is a web ask — the paste
    // turn keeps its pre-pass.
    if (asksForThePastedLink(pasteJudged)) return true;
    if (asksTheLiveWorldThisTurn(pasteJudged)) return true;
    return needsWebLookup(pasteJudged, opts.earlierAsks ?? []);
  }
  // A world ask is a lookup on its own, whatever `needsWebLookup` thinks of the
  // wording. Fifth pass (room 14060): "Read my quote.csv and compare it against BTC
  // now" read as a file turn to `readsOwnFileThisTurn` (no) and as nothing at all to
  // `needsWebLookup` — "BTC" is a name, but "compare" is not a question shape and
  // "now" alone is not a search intent, so the turn searched nothing and the reply
  // quoted a BTC price from memory. `asksTheLiveWorldThisTurn` already knows the
  // turn is about a changing number; it should not need the other gate to agree.
  if (asksTheLiveWorldThisTurn(opts.message)) return true;
  // #921 (H-02): a quote comparison whose every figure is already in the message
  // asks nothing of the live world. The tool loop already withdraws the web tools
  // on exactly these turns (server.ts: compareLegs + selfContainedComparison,
  // H-10); the pre-pass has to agree, or it spends web_search + read_web_page
  // before the loop ever starts. A live-world ask has already returned true
  // above, so this is the loop's ruling made one gate earlier.
  if (
    asksForComparison(opts.message) &&
    numericAmountsIn(opts.message) >= 2 &&
    urlsIn(opts.message).length === 0
  ) {
    return false;
  }
  return (
    needsWebLookup(opts.message, opts.earlierAsks ?? []) ||
    (opts.wantsLibraryFile && RESEARCH_WORDS.test(opts.message))
  );
}