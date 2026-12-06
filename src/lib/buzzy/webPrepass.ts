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

/** Did the owner ask, in words, to read a table or an item they already have? */
export function readsOwnFileThisTurn(message: string): boolean {
  const m = String(message || "");
  if (!m.trim()) return false;
  if (ASKS_THE_WEB.test(m)) return false;
  return asksToReadTable(m) || asksToOpenItem(m);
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
