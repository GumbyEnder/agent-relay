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
import { needsWebLookup } from "./voiceTools";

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
const WORLD_NOUN =
  "(?:gold|silver|copper|oil|bitcoin|btc|ethereum|crypto(?:currency)?|stocks?|stock\\s+market|markets?|spot\\s+price|spot|index|indices|exchange\\s+rate|fx\\s+rate|interest\\s+rate|mortgage\\s+rate|inflation|consumer\\s+price\\s+index|cpi|gdp|unemployment|weather|temperature|forecast|news)";
const RECENCY_WORD =
  "(?:current|currently|now|today'?s?|tonight|latest|live|right\\s+now|this\\s+(?:morning|afternoon|evening|week|month))";
/** Up to four words between them: "today's gold price", "the current market price". */
const RECENT_WORLD_NOUN = new RegExp(
  `\\b${RECENCY_WORD}\\b(?:\\s+[\\w'’&$%.,/-]+){0,4}\\s+${WORLD_NOUN}\\b|\\b${WORLD_NOUN}\\b(?:\\s+[\\w'’&$%.,/-]+){0,4}\\s+${RECENCY_WORD}\\b`,
  "i",
);
/** A file's own name is never a world noun: "stocks.csv" is not the stock market. */
const FILE_NAME = /\b[A-Za-z0-9_.&%-]+\.(?:csv|xlsx?|tsv|txt|pdf|docx?|pptx?)\b/gi;
/** The market's number, not a column: "against the latest price". */
const THE_RECENT_PRICE = /\bthe\s+(?:current|latest|today'?s?|live)\s+price\b/i;
/** …unless it is the file's own name: "What's in the latest price list.csv?" */
const THE_RECENT_PRICE_IS_A_FILE =
  /\bthe\s+(?:current|latest|today'?s?|live)\s+price\s+(?:[A-Za-z0-9_.&%-]+\s+){0,3}[A-Za-z0-9_.&%-]+\.(?:csv|xlsx?|tsv|txt|pdf)\b/i;

/** Did the turn ask about something in the world whose value changes, right now? */
export function asksTheLiveWorldThisTurn(message: string): boolean {
  const m = String(message || "");
  if (!m.trim()) return false;
  // Judge the words, not the file names: a file called stocks.csv asks nothing of the market.
  if (RECENT_WORLD_NOUN.test(m.replace(FILE_NAME, " "))) return true;
  return THE_RECENT_PRICE.test(m) && !THE_RECENT_PRICE_IS_A_FILE.test(m);
}

/** Did the owner ask, in words, to read a table or an item they already have? */
export function readsOwnFileThisTurn(message: string): boolean {
  const m = String(message || "");
  if (!m.trim()) return false;
  if (ASKS_THE_WEB.test(m)) return false;
  if (!(asksToReadTable(m) || asksToOpenItem(m))) return false;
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

export function needsWebPrepass(opts: WebPrepassInput): boolean {
  if (opts.lockdown || opts.orchestrating) return false;
  // The spoken lane has no tools: the pre-pass is its only way to look anything up,
  // and a spoken turn never appends a Source line (server.ts gates that on text).
  if (opts.surface === "voice") return true;
  if (opts.surface !== "text") return false;
  // The file answers this turn: nothing was opened but the person's own table or item.
  if (readsOwnFileThisTurn(opts.message)) return false;
  return (
    needsWebLookup(opts.message, opts.earlierAsks ?? []) ||
    (opts.wantsLibraryFile && RESEARCH_WORDS.test(opts.message))
  );
}
