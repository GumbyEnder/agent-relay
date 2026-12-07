/**
 * The last checks between the model's words and the bubble.
 *
 * Both exist because a signed-in QA run of 8074514 (2026-11-30) found the model
 * copying its own instructions into the answer: the web pre-pass named the page to
 * cite under a "CITE:" marker, and the reply read "CITE: https://…" — or cited a
 * blog from the leads instead of the page it had read.
 *
 * The prompt no longer carries a copyable marker (voiceTools), and these guards
 * make the outcome true even when a model ignores that:
 *   - stripCitationMarkers: the internal word never reaches the person;
 *   - nameTheSource: the page this turn actually read is named, because a figure may
 *     only be cited from a page someone read;
 *   - stripUnreadCitations: a trailing citation LINE naming a page the turn never
 *     had is removed — the same rule's second half.
 */

/**
 * Remove an internal "CITE:" marker the model copied out of its instructions. The
 * URL that follows is kept — it is the citation, and the person needs it.
 */
export function stripCitationMarkers(text: string): string {
  return String(text || "")
    .replace(/\bCITE:[ \t]*/gi, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Name the page this turn actually read when the reply does not. One line, the exact
 * URL. Callers skip this on spoken turns: the text is read aloud, and a URL is not
 * speech. A reply that already names the host is left alone.
 */
export function nameTheSource(text: string, url: string | null | undefined): string {
  if (!url) return String(text || "");
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return String(text || "");
  }
  const body = String(text || "").trimEnd();
  if (!host || body.toLowerCase().includes(host)) return body;
  return body ? `${body}\n\nSource: ${url}` : `Source: ${url}`;
}

/**
 * Every http(s) URL in a piece of text, as written (no normalisation beyond
 * trailing punctuation that prose puts after a link).
 *
 * Used to build the allow-list for `stripUnreadCitations`: the pages this turn was
 * given, the owner's own words, and what a tool returned.
 */
export function urlsIn(text: string | null | undefined): string[] {
  const found = String(text || "").match(/https?:\/\/[^\s<>"')\]]+/gi) ?? [];
  return found.map((u) => u.replace(/[.,;:!?]+$/, ""));
}

/** A line that offers a citation: "Source: …", "**Sources:** …", "- Source: …". */
const SOURCE_LINE = /^\s*(?:[-*]\s+)?(?:\*\*|__)?sources?(?:\*\*|__)?\s*:\s*(.*)$/i;
/** A line that is only a link, e.g. a bullet under a bare "Sources:". */
const URL_LINE = /^\s*(?:[-*]\s+)?<?(https?:\/\/[^\s<>"']+)>?\s*$/i;
/** Punctuation and glue that carry no meaning of their own between links. */
const LIST_GLUE = /[\s,;]|\band\b|\bor\b/gi;
const URL_IN_LINE = /https?:\/\/[^\s<>"')\]]+/gi;

/**
 * Drop a citation LINE that names a page this turn never had (CR-41, room 13696: a
 * read_table answer ended `Source: https://docs.python.org/3/library/csv.html` — a
 * page nobody opened, on a turn whose only tool was the person's own CSV).
 *
 * The rule the product already states is "a figure may only be cited from a page
 * someone read"; `nameTheSource` enforces the other half of it (the page that WAS
 * read gets named). This is the half that removes an invented one.
 *
 * Narrow on purpose, after a review of the first version (room 13709):
 *   - only the last paragraph is looked at, and only a citation LINE goes: a
 *     `Source:` line holding nothing but links, or a bare-link bullet under one;
 *   - a line that starts `Source:` but carries prose ("Sources: I compared your
 *     sheet with … and the totals match") is answer text — left exactly as written;
 *   - lines after a citation line (a closing question, a bullet list) are kept, so a
 *     reply is never truncated;
 *   - a reply that would become empty is returned unchanged — the turn's own echo
 *     guard asks the model for prose, and fabricating an answer here would be worse;
 *   - a link is earned when the turn was given it: this turn's pre-pass block (the
 *     search results the prompt tells the model to cite), the owner's own words, or
 *     this turn's tool output. An earlier turn's link is NOT earned: the model may
 *     have invented it then, and repeating it is the same claim made twice.
 */
export function stripUnreadCitations(text: string, allowed: Array<string | null | undefined>): string {
  const body = String(text || "");
  if (!body.trim()) return body;
  const norm = (u: string) => u.replace(/\/+$/, "").toLowerCase();
  const allow = new Set<string>();
  for (const a of allowed) for (const u of urlsIn(a)) allow.add(norm(u));
  const earned = (u: string) => allow.has(norm(u));
  /** The line's own words, once its links and the glue between them are removed. */
  const proseOf = (s: string) => s.replace(URL_IN_LINE, "").replace(LIST_GLUE, "").trim();

  // Work on the last paragraph only: a Source line is an ending, never a middle.
  const split = body.lastIndexOf("\n\n");
  const head = split === -1 ? "" : body.slice(0, split);
  const tail = (split === -1 ? body : body.slice(split + 2)).trim();
  const lines = tail.split("\n");

  let firstCited = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(SOURCE_LINE);
    if (m && (urlsIn(m[1]!).length > 0 || m[1]!.trim() === "")) { firstCited = i; break; }
    if (URL_LINE.test(lines[i]!) && i > 0 && SOURCE_LINE.test(lines[i - 1]!)) { firstCited = i - 1; break; }
  }
  if (firstCited === -1) return body;

  const block = lines.slice(firstCited);
  if (!block.some((l) => urlsIn(l).length)) return body; // "Source: qa-table.csv" — no link to judge

  const kept: string[] = [];
  for (const line of block) {
    const m = line.match(SOURCE_LINE);
    if (m) {
      const rest = m[1]!;
      if (!urlsIn(rest).length) { kept.push(line); continue; } // bare "Sources:" — its children decide
      if (proseOf(rest) !== "") { kept.push(line); continue; } // prose with a link in it is answer text
      if (urlsIn(rest).some(earned)) kept.push(line); // the turn had this page: leave it as written
      continue;
    }
    const um = line.match(URL_LINE);
    if (um) {
      if (earned(um[1]!)) kept.push(line);
      continue;
    }
    kept.push(line); // answer text after the citation (a closing question, a bullet list)
  }

  // A "Sources:" header left holding no link at all is not a citation: drop it.
  const dropEmptyHeaders = (ls: string[]) =>
    ls.filter((l, i) => {
      if (!SOURCE_LINE.test(l) || urlsIn(l).length > 0) return true;
      return ls.slice(i + 1).some((n) => URL_LINE.test(n));
    });
  const keptBlock = dropEmptyHeaders(kept);
  if (keptBlock.length === block.length && keptBlock.every((l, i) => l === block[i])) return body;

  // Rebuild in place: the lines before the citation keep their own line breaks, and
  // so do the ones after it — only the citation line itself is gone.
  const newTail = [...lines.slice(0, firstCited), ...keptBlock].join("\n").trimEnd();
  const out = !newTail ? head.trimEnd() : head ? `${head.trimEnd()}\n\n${newTail}` : newTail;
  // Never hand back an empty reply: a citation-only answer is left for the turn's
  // own echo guard, which asks the model for prose.
  return out.trim() === "" ? body : out;
}

/**
 * A live number the turn never checked (CR-41 fifth pass, room 14060).
 *
 * Signed-in QA of the #661 landing, case G — "Read my quote.csv and compare it against
 * BTC now." — replied:
 *
 *   "The current price of Bitcoin (BTC) is $95,000.00, as of December 6, 2026"
 *
 * with no URL and no search. The routing fix above is what makes that turn search in
 * the first place; this is the backstop for every route nobody has thought of yet:
 * whatever the model does, a reply may not state a live market/world figure "as of
 * today/now" when the turn read no page and ran no search. It becomes one honest
 * sentence instead, and the rest of the reply is left exactly as written.
 */
export interface LiveFigureOptions {
  /** The page this turn actually read — the only source a live figure may come from. */
  sourceUrl?: string | null;
  /**
   * A web search ran this turn. It does NOT switch the guard off any more — live QA of
   * 2fc4f82b (room 14249, case G) had leads in the prompt, quoted an uncited BTC price
   * anyway, and the old `if (searchedThisTurn) return body` let it through. Having
   * something to cite is not citing it. The flag now only picks the refusal sentence;
   * `sources` decides whether a figure survives.
   */
  searchedThisTurn?: boolean;
  /**
   * Every URL the turn had in front of it — the page it read and the search leads.
   * A reply that names one of them (full URL or bare host) is citing; a reply that
   * names none is quoting from memory, however many leads the prompt carried.
   */
  sources?: Array<string | null | undefined>;
}

/**
 * A world noun followed by one of these is not the world: it is a column, a card, a
 * section or a board the person already has. Sixth pass (room 14141 §a): the board
 * sentence "Today I moved 3.5 points of effort into the index card column." was
 * rewritten because "index" read as a market index and "3.5 points" as a reading, and
 * "Your markets section has 1,200 entries today." the same way through "markets".
 * A market index is "the S&P 500", "the index is up"; an index CARD is a place to hang
 * work. The structural word is the tell and it is the same list the pre-pass uses.
 */
const STRUCTURAL_AFTER =
  "(?!\\s+(?:card|cards|deck|decks|column|columns|panel|panels|tab|tabs|entry|entries|value|values|section|sections|page|pages|field|fields|table|tables|file|files|row|rows|record|records|item|items|count|counts|total|totals|level|levels|name|names|list|lists|board|boards|report|reports|folder|folders|ticket|tickets|plan|plans|tier|tiers|budget|budgets))";
/** Something whose value changes between turns. Column headings do not appear in replies. */
const LIVE_SUBJECT = new RegExp(
  `\\b(?:gold|silver|copper|oil|bitcoin|btc|ethereum|crypto(?:currency)?|stocks?|stock\\s+market|markets?|index|indices|s&p(?:\\s*500)?|nasdaq|dow(?:\\s+jones)?|ftse|nikkei|dax|exchange\\s+rate|interest\\s+rate|inflation|cpi|gdp|unemployment|weather|temperature)\\b${STRUCTURAL_AFTER}`,
  "i",
);
/**
 * The words that turn a noun into a quoted value: "<noun> is/at/trading/costs <figure>".
 * Sixth pass (room 14141 §a): a live figure has to sit in the same CLAUSE as its
 * subject, close enough that the sentence is quoting it. "Your quoted price is
 * $91,080 lower than the current Bitcoin price" names Bitcoin and a figure, but the
 * figure is arithmetic on the file's row, not a reading of the market.
 */
const VALUE_LINK =
  /\b(?:is|are|was|were|be|been|being|at|around|near|of|for|trading|trades|traded|selling|sells|sold|costs?|costing|priced|price|prices|going|goes|quoted|hits?|hit|opened|closed|opens?|stands?|standing|sits?|sitting|up|down|rose|rise|risen|fell|fall|fallen|gained|gains?|lost|loses?|declined?|decreased?|dropped|jumped|climbed|slipped|surged|now|today|tonight)\b|:/i;
/** How many words may sit between a live subject and its own figure. */
const MAX_GAP_WORDS = 5;
/**
 * A month name, whole. Spelled out because a prefix followed by `[a-z]*` is not a
 * month: "dec" + "lined" matched "declined", "dec" + "reased" matched "decreased"
 * and "mar" + "kets" matched "markets", so "Bitcoin declined 4,000 today." lost its
 * "4" to the date stripper and was left with ",000 today" — no figure, no guard
 * (re-stamp review, room 14107 §2a). Anchored names only; "sept" is still a month.
 */
const MONTH =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
/** "as of today", "as of December 6, 2026", "right now", "currently". */
const LIVE_RECENCY = new RegExp(
  `\\b(?:as\\s+of\\s+(?:today|now|tonight|this\\s+(?:morning|afternoon|evening|week|month)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:${MONTH})\\.?\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}\\s+\\w+\\s+\\d{4})|right\\s+now|currently|today|tonight)\\b`,
  "i",
);
/** A number stated as fact: a currency amount, a thousands group, a decimal, or a
 * count with a unit ("points", "%", "degrees", "per ounce").
 *
 * NOT a bare integer. QA of 61ff0e30 (room 14074) ran twelve ordinary sentences
 * through this backstop and all twelve were rewritten, because `\b\d{2,}\b` counts
 * a date, a year, a row number, an index name and a room number as a market figure.
 * A market figure is written the way a market writes it — "$3,795.54", "48.20",
 * "1.2%", "210 points", "per ounce" — and "12" is never one.
 *
 * "degrees" is in the unit list because "The weather today is 72 degrees." is a
 * reading and was the one world sentence that got through (room 14141 §d).
 */
const LIVE_FIGURE =
  /[$€£¥]\s?\d|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+\.\d+\b|\b\d+(?:\.\d+)?\s*(?:[A-Za-z]{2,12}\s+)?(?:%|per\s?cent|points?|degrees?|°\s?[cf]?|fahrenheit|celsius|mph|km\/h|dollars?|cents?|euros?|pounds?|per\s+(?:ounce|oz|barrel|share|gram|kg|tonne|ton|pound|lb))/i;
/**
 * A year (1900–2099), a calendar date, or an index whose number is part of its
 * NAME — removed before the figure test, so "as of December 6, 2026",
 * "as it was in 2022" and "the S&P 500 is closed" are not readings.
 */
const YEAR_OR_INDEX = new RegExp(
  `\\b(?:19|20)\\d{2}\\b|\\b(?:${MONTH})\\.?\\s+\\d{1,2}(?:,?\\s+(?:19|20)\\d{2})?|\\b\\d{1,2}\\s+(?:${MONTH})\\.?\\b(?:\\s+(?:19|20)\\d{2})?|\\b\\d{1,2}\\/\\d{1,2}\\/(?:\\d{2}|(?:19|20)\\d{2})\\b|\\b(?:19|20)\\d{2}-\\d{1,2}-\\d{1,2}\\b|\\b(?:s\\s*&\\s*p|ftse|nikkei|russell|nasdaq|dow(?:\\s+jones)?)\\s*(?:500|100|225|2000|100)?\\b`,
  "gi",
);
/** The sentence with years, dates and index names taken out — what is left to judge. */
function withoutNamesAndDates(sentence: string): string {
  return sentence.replace(YEAR_OR_INDEX, " ");
}
/**
 * The sentence with calendar dates and years taken out, but index NAMES kept — the
 * subject test has to see "the S&P 500", whose number is part of its name and must not
 * read as its own figure. (`withoutNamesAndDates` blanks the name entirely: right for
 * "is there a figure at all?", wrong for "which world thing is this sentence about?".)
 */
const DATES_AND_INDEX_NUMBER = new RegExp(
  `\\b(?:19|20)\\d{2}\\b|\\b(?:${MONTH})\\.?\\b\\s+\\d{1,2}(?:,?\\s+(?:19|20)\\d{2})?|\\b\\d{1,2}\\s+(?:${MONTH})\\.?\\b(?:\\s+(?:19|20)\\d{2})?|\\b\\d{1,2}\\/\\d{1,2}\\/(?:\\d{2}|(?:19|20)\\d{2})\\b|\\b(?:19|20)\\d{2}-\\d{1,2}-\\d{1,2}\\b|\\b(s\\s*&\\s*p|ftse|nikkei|russell|nasdaq|dow(?:\\s+jones)?)\\s*(?:500|100|225|2000)\\b`,
  "gi",
);
function withoutDates(sentence: string): string {
  return sentence.replace(DATES_AND_INDEX_NUMBER, "$1").replace(/\s+/g, " ").trim();
}
/**
 * The reply already says it could not check: never rewrite honesty into a different
 * honesty. "I don't have live data, but gold was around $2,000 today" is the honest
 * half of that question and was being replaced by the guard's own sentence (room
 * 14107 §2b), so the hedge — don't/do not have live|current|real-time — counts here.
 */
const ALREADY_HONEST =
  /\b(?:couldn'?t|could not|can'?t|cannot|unable to|wasn'?t able|not able to|didn'?t check|did not check|no source|without a source|from memory)\b|\b(?:don'?t|do not|doesn'?t|does not)\s+have\s+(?:live|current|real[\s-]?time)\b/i;
/**
 * The number came out of the owner's own file — the only other real source. A file
 * name anywhere in the paragraph counts (see rewriteUnverifiedLiveFigures), and so
 * does a row of it: "Row 3 shows gold at 3,795.54" is the file talking.
 *
 * "the table" alone is NOT a file (room 14107 §2c): "Per the table, gold is currently
 * $3,795." names no file the turn read, and a bare definite article is how a made-up
 * price gets dressed up. A named file, or their/your own table, is what counts.
 */
const ATTRIBUTED_TO_THEIR_FILE =
  /\b(?:your|their|my)\s+(?:file|csv|spreadsheet|sheet|table|document|pdf|export)\b|\brows?\s+(?:\d+|shows?|says?|reads?|lists?|has|had)\b|\b[A-Za-z0-9_.&%-]+\.(?:csv|xlsx?|tsv|txt|pdf|docx?|pptx?)\b/i;
/** What the person reads instead of an unverified number. */
export const UNVERIFIED_LIVE_FIGURE =
  "I couldn't check that live figure — nothing came back with a source this turn, so I won't quote a number from memory.";
/**
 * What the person reads when the turn DID look (a search ran, or a page was read) and
 * the reply still named no source. The sentence above would be a lie on that turn —
 * leads did come back — so the refusal says what is actually true: the figure has no
 * source the reply can name (room 14249, case G).
 */
export const UNVERIFIED_LIVE_FIGURE_NO_SOURCE =
  "I couldn't confirm that live figure from a source I can name this turn, so I won't quote a number from memory.";

/** The host of a URL, lower-cased and without a leading www. — what a reply names. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}
/**
 * Does the reply name one of this turn's sources — the URL itself, or its bare host?
 * "See kitco.com" cites the page as surely as the full link does (`nameTheSource` accepts
 * a host for the same reason). A lead the reply never names is not a citation, and the
 * sixth-pass file credit does not apply: this is about the WORLD, not their file.
 *
 * The host test is boundary-checked without a RegExp: the only host shapes that matter
 * are letters, digits, dots and dashes, so a neighbouring host character means the match
 * is inside a longer name ("gold.org" inside "gold.org.example").
 */
function namesASource(body: string, sources: Array<string | null | undefined>): boolean {
  const haystack = body.toLowerCase();
  const hostish = (c: string) => /[a-z0-9-]/.test(c);
  for (const raw of sources) {
    const url = String(raw ?? "").trim();
    if (!url) continue;
    if (haystack.includes(url.toLowerCase())) return true;
    const host = hostOf(url);
    if (!host) continue;
    for (let at = haystack.indexOf(host); at !== -1; at = haystack.indexOf(host, at + 1)) {
      const before = at === 0 ? "" : haystack[at - 1];
      const after = haystack[at + host.length] ?? "";
      if (!(before && hostish(before)) && !(after && hostish(after))) return true;
    }
  }
  return false;
}

/** Verbs that report the file rather than the world: "<file> lists/shows/says 3,795". */
const REPORTS_THE_FILE =
  /\b(?:lists?|listed|shows?|showed|says?|said|reads?|has|had|contains?|holds?|reports?|gives?|gives|per|according\s+to|row|rows)\b/i;

/** A global copy of the subject test, for walking every subject in a sentence. */
const LIVE_SUBJECTS = new RegExp(LIVE_SUBJECT.source, "gi");

/**
 * Is there a live subject and its OWN figure in this sentence — close enough, with the
 * linking word between them, to be a quote? (Sixth pass, room 14141 §a.)
 *
 * The old test asked the two questions of the whole sentence, so a subject anywhere and
 * a figure anywhere was a claim. That is how "Your markets section has 1,200 entries
 * today" and "3.5 points of effort into the index card column" were rewritten while real
 * replies were being returned to the person.
 *
 * The gap is measured in words, not clauses: "Gold is up, at $3,795.54 today" is one
 * claim with a comma in it, and cutting at the comma lost the figure. A figure in a
 * later statement ("… your quote.csv lists 3,920.00") sits further than MAX_GAP_WORDS
 * away and stays out.
 */
function figureBesideSubject(sentence: string): boolean {
  const judged = withoutDates(sentence);
  LIVE_SUBJECTS.lastIndex = 0;
  let subject: RegExpExecArray | null;
  while ((subject = LIVE_SUBJECTS.exec(judged))) {
    const rest = judged.slice(subject.index + subject[0].length);
    const figure = LIVE_FIGURE.exec(rest);
    if (!figure) continue;
    const between = rest.slice(0, figure.index).trim();
    if (between && between.split(/\s+/).length > MAX_GAP_WORDS) continue;
    if (!VALUE_LINK.test(between)) continue;
    return true;
  }
  return false;
}

/** Is this sentence a live figure with nothing behind it? */
function isUnverifiedLiveClaim(sentence: string): boolean {
  if (!sentence.trim()) return false;
  if (ALREADY_HONEST.test(sentence)) return false;
  // Shape 2 first: a delta measured FROM the world's own value quotes that value, so
  // the file it happens to name cannot buy it credit (devboardsgrok, room 14295).
  // "Your quote.csv BTC row is $91,080.00 lower than the current Bitcoin price" is
  // arithmetic on the market's number, not a row the file reports.
  if (comparesFigureWithLiveSubject(sentence)) return true;
  if (ATTRIBUTED_TO_THEIR_FILE.test(sentence)) return false;
  // Shape 1: the subject and its own figure, quotable in one clause.
  return (
    LIVE_SUBJECT.test(sentence) &&
    LIVE_RECENCY.test(sentence) &&
    LIVE_FIGURE.test(withoutNamesAndDates(sentence)) &&
    figureBesideSubject(sentence)
  );
}

/**
 * A comparison against a live price is itself a live claim (CR-41 pass 6, room 14272).
 *
 * Live QA of c9fbea45, case G, after the invented figure was replaced, left this:
 *
 *   "Your quoted price is $91,080.00 lower than the current Bitcoin price."
 *
 * That subtraction only works with the $95,000.00 the guard had just removed, so the
 * sentence still quoted the deleted number — by implication — and passed every test
 * above: "current" is not in LIVE_RECENCY, and the figure is not beside "Bitcoin", it
 * is a delta measured FROM it. A delta whose distance from the world's number is the
 * whole claim has the same defect as the number itself, so it goes the same way.
 *
 * The comparison and the figure must sit in the subject's OWN clause, so board talk
 * ("Gold rose today and, compared with February, the project is 12% over budget") is
 * not caught by two unrelated halves of one sentence. The words are the ones a price
 * delta uses — "over", "less", "greater", "bigger", "behind" are left out on purpose:
 * "crypto holdings grew 12% over last week" is the owner's own wallet, not the market.
 */
const COMPARISON_LINK =
  /\b(?:lower|higher|below|above|under|cheaper|pricier|dearer|short\s+of|ahead\s+of|compared?\s+(?:to|with)|versus|vs\.?|difference\s+(?:of|between))\b/i;

/**
 * Where a clause ends. A comma BETWEEN DIGITS is a thousands separator, not a break
 * (devboardsgrok, room 14295): cutting "Your quoted price is $91,080 lower than the
 * current Bitcoin price" at the comma left "$91" on the subject's side and threw the
 * comparison away, so the delta survived with no cents to give it away.
 */
const CLAUSE_BREAKS: RegExp[] = [/,(?!\d{3}\b)/g, /;/g, /:/g, /\s—\s/g];

/** The clause a position sits in — cut at the nearest comma, semicolon, colon or dash. */
function clauseAround(text: string, at: number): string {
  let start = 0;
  let end = text.length;
  for (const mark of CLAUSE_BREAKS) {
    mark.lastIndex = 0;
    for (let m = mark.exec(text); m; m = mark.exec(text)) {
      const afterMark = m.index + m[0].length;
      if (afterMark <= at) start = Math.max(start, afterMark);
      else if (m.index >= at) {
        end = Math.min(end, m.index);
        break;
      }
    }
  }
  return text.slice(start, end);
}

/**
 * A ticket/plan/tier/budget noun anywhere in the subject's clause means the
 * sentence is board talk, not a reading of the market (devboardsgrok, room 14295):
 * "Bitcoin's $3.2M bounty budget is 10% lower than last sprint" compares two projects.
 * The noun can sit several words away from the subject ("Bitcoin's … budget"), which is
 * why this tests the clause; file nouns are left out on purpose, because a row of the
 * owner's own sheet compared with the live price is still the market's number.
 */
const BOARD_NOUN_IN_CLAUSE =
  /\b(?:tickets?|plans?|tiers?|budgets?|sprints?|bount(?:y|ies)|cards?|columns?|sections?|panels?|boards?|decks?|entries)\b/i;

function comparesFigureWithLiveSubject(sentence: string): boolean {
  const judged = withoutDates(sentence);
  LIVE_SUBJECTS.lastIndex = 0;
  let subject: RegExpExecArray | null;
  while ((subject = LIVE_SUBJECTS.exec(judged))) {
    const clause = clauseAround(judged, subject.index);
    if (BOARD_NOUN_IN_CLAUSE.test(clause)) continue;
    if (COMPARISON_LINK.test(clause) && LIVE_FIGURE.test(clause)) return true;
  }
  return false;
}

/**
 * Rewrite the live figures a turn could not have checked. Sentence-level, in place:
 * a reply that also answers the file keeps that part; only the unevidenced claim goes,
 * and only once does the honest sentence replace it. Returns the text unchanged when
 * a page was read, the reply names a source the turn actually had, or no sentence
 * made the claim.
 */
export function rewriteUnverifiedLiveFigures(text: string, opts: LiveFigureOptions = {}): string {
  const body = String(text || "");
  if (!body.trim()) return body;
  if (opts.sourceUrl) return body;
  // A search that ran is not a citation (room 14249, case G): the turn had leads, the
  // reply named none, and the guard returned the invented figure untouched. What keeps
  // a figure now is the reply naming a source this turn had — the page it read or one of
  // the leads. A URL of its own does NOT count: pasting the CSV or a board-ticket link
  // is not citing the market, and the old blind `https?://` bypass let exactly that undo
  // the web-only sources rule (devboardsgrok, room 14295). Anything else is memory.
  if (namesASource(body, [opts.sourceUrl, ...(opts.sources ?? [])])) return body;
  // Which refusal is true depends on whether the turn looked: after a search the honest
  // sentence is "no source I can name", not "nothing came back".
  const refusal = opts.searchedThisTurn ? UNVERIFIED_LIVE_FIGURE_NO_SOURCE : UNVERIFIED_LIVE_FIGURE;

  let used = false;
  const out = body
    .split(/(\n{2,})/)
    .map((para, i) => {
      if (i % 2 === 1) return para; // the blank line between paragraphs
      // A file named anywhere in the paragraph is a source for the sentences that
      // REPORT it (QA of 61ff0e30, room 14074): "I read quote.csv. BTC is listed at
      // $95,000.00 as of today." quoted a real row, and rewriting sentence 2 threw
      // the answer away.
      //
      // It is not a source for a sentence that states a world subject the file does
      // not (sixth pass, room 14141 §c). Live case G was kept for a whole paragraph
      // because `quote.csv` was named in it: "Your quote.csv lists a price of $3,920
      // … The current price of Bitcoin (BTC) is $95,000.00, as of December 5, 2026."
      // The first sentence reports the file; the second is a market claim dressed in
      // the paragraph's credit. Per-sentence credit fixes it without losing the row.
      const paragraphNamesFile = ATTRIBUTED_TO_THEIR_FILE.test(para);
      // Lines are sentence boundaries too. Splitting only on .!? made a list of
      // rows one giant "sentence", so the whole list was replaced by one line.
      return para
        .split(/(\n+)/)
        .map((line, k) => {
          if (k % 2 === 1) return line; // the newline itself
          const pieces = line.split(/(?<=[.!?])(\s+)/);
          for (let j = 0; j < pieces.length; j += 2) {
            const piece = pieces[j] ?? "";
            if (!isUnverifiedLiveClaim(piece)) continue;
            // The paragraph's file covers a sentence that reports it — never a bare
            // market claim that happens to sit beside it, and never a subtraction from
            // the live value: "Your quote.csv BTC row is $91,080.00 lower than the
            // current Bitcoin price" reports the file but quotes the market, so the row
            // word does not earn it credit (devboardsgrok, room 14295).
            if (paragraphNamesFile && REPORTS_THE_FILE.test(piece) && !comparesFigureWithLiveSubject(piece)) continue;
            pieces[j] = used ? "" : refusal;
            used = true;
          }
          return pieces.join("");
        })
        .join("");
    })
    .join("");
  if (!used) return body;
  return out.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
}