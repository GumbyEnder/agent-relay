import { numericAmountsIn } from './calc';
import { asksTheLiveWorldThisTurn } from './webPrepass';
import { urlsIn } from './replyGuards';
import { budgetPartialAnswer } from './budget';
import type { ChatTurnMessage } from './llm';

type Tool = { function?: { name?: string } };
/**
 * The message shape the loop sends (llm.ts): a tool turn's transcript holds the
 * assistant message that made calls and one role 'tool' message per result, so a
 * retry appended here must be able to carry that shape, not a bare user message.
 * CR-64 (#742).
 */
type Message = ChatTurnMessage;

/**
 * The tools that reach the live web from a chat turn's tool surface.
 * lookup_market_rate names a market-data provider (a live price is a live
 * figure); fetch_website is superseded and never offered, listed so the set
 * stays complete if it ever returns. search_knowledge and search_inspiration
 * stay: they read BeeZilla's own archives, not the web.
 */
const WEB_TOOLS = new Set(['web_search', 'read_web_page', 'lookup_market_rate', 'fetch_website']);

/**
 * H-10 follow-up (room 16051 §2, ruling 16054 §1): is this comparison
 * SELF-CONTAINED — every leg's figure is already in the person's message, the
 * ask is not about the live world, and no URL is named? On exactly such a turn
 * the web tools are withdrawn (round 1 and the follow-up rounds), because the
 * measured failure (sess_58033d4e) was web_search + read_web_page spending
 * round 1 of 6, the leg arithmetic then serialising, and the turn dying on
 * tool_limit with a calculate call pending. A comparison that asks the live
 * world ("compare BTC now against gold") or names a URL keeps its full
 * surface; every other turn's tool list is untouched.
 */
export function selfContainedComparison(compareLegs: boolean, message: string): boolean {
  if (!compareLegs) return false;
  const m = String(message || '');
  return numericAmountsIn(m) >= 2 && !asksTheLiveWorldThisTurn(m) && urlsIn(m).length === 0;
}

/** Drop the web tools from a turn's tool list (the self-contained comparison). */
export function withdrawWebTools<T extends Tool>(tools: T[]): T[] {
  return tools.filter((tool) => !WEB_TOOLS.has(String(tool.function?.name ?? '')));
}

export function followUpTools<T extends Tool>(
  tools: T[],
  browserTurn: boolean,
  calls: string[],
  keepCalculate = false,
  /** Tools a specific journey still needs after its result (see the CR-46 note below). */
  keepNames: readonly string[] = [],
): T[] {
  const allowed = browserTurn ? 'use_browser' : calls.includes('web_search') ? 'read_web_page' : '';
  // H-10 (room 15720): a comparison ask computes every leg in the same turn —
  // "one call per leg" is the note's instruction, so the calculator stays on
  // the table for the follow-up rounds. Only when the turn asks for it: an
  // ordinary sum is one call and needs no second round.
  //
  // CR-46 (#600): the spreadsheet journey is read → compute → deliver, and only the
  // second step needs no rows of its own. A total is NOT a cell, so the calculator has
  // to survive the round that read the table, and a sheet built from "the same rows"
  // has to be renderable after the rows arrive. With every tool withdrawn after a
  // tool result (the rule above), the correct total could never be computed and
  // dataSheet.ts's own guard then stripped it as unsourced — the journey's answer was
  // unreachable by construction. Exactly one turn is widened: the data-sheet journey's
  // own read_table turn, and only for calculate + render_sheet.
  return tools.filter((tool) => {
    const name = String(tool.function?.name ?? '');
    return (
      name === allowed ||
      (keepCalculate && name === 'calculate') ||
      (name !== '' && keepNames.includes(name))
    );
  });
}

/**
 * CR-46 (#600), review 16728: once a data-sheet turn has read a table, the
 * calculator and the renderer stay on the table for the REST of that turn.
 *
 * Gating on the current round's calls alone withdrew them one round too early.
 * The sequence that broke: round 1 calls read_table (keep on), round 2 calls
 * calculate and returns no tool result (keep off), round 3 wants render_sheet
 * and it is gone — so a sheet built from "the same rows" could never be built
 * at all, and the journey's own answer was unreachable by construction. The
 * flag is per turn, never persisted: an unrelated turn, or the next turn, gets
 * the ordinary narrowing back.
 */
export function keepSheetTools(
  dataSheetJob: boolean,
  alreadyKept: boolean,
  callsThisRound: readonly string[],
): boolean {
  if (!dataSheetJob) return false;
  return alreadyKept || callsThisRound.includes('read_table');
}

export function echoRetryMessages(messages: Message[], echo: string): Message[] {
  return [...messages, { role: 'assistant', content: echo }, {
    role: 'user',
    content: 'That was a tool artifact, not an answer. Reply to the person now, in your own words, using what the tools returned. No tool names, no bare URLs, no JSON.',
  }];
}

/**
 * #851: the corrective note for a reply that promised a file no render tool made.
 *
 * Same shape as echoRetryMessages: the promise is quoted back, and the instruction
 * says what actually happened (no file exists) and the two honest exits (say so
 * plainly, or give the content itself in the reply). The model gets ONE chance to
 * take the promise back before the strip guard (#847) removes it and the fallback
 * line (#851) stands in when that empties the reply. No tools are offered here: a
 * render cannot be run from this position, so the corrected answer is words only.
 */
export function artifactClaimRetryMessages(messages: Message[], claim: string): Message[] {
  return [...messages, { role: 'assistant', content: claim }, {
    role: 'user',
    content: 'That answer promises a file, but no render tool ran this turn — the file does not exist, and no link to it may be shown. Do not claim otherwise. Say plainly that you could not create it, or give the content itself in your reply.',
  }];
}

/**
 * #880: the corrective note for a recall reply that named nothing the search
 * found.
 *
 * Same shape as artifactClaimRetryMessages: the answer is quoted back, the
 * instruction says what actually happened (search_my_work returned these
 * hits) and what the reply owes the person (the title, the kind). The model
 * gets ONE chance to name the hit before the deterministic settle in
 * replyGuards.nameSearchWorkHit puts the top title in the reply itself. No
 * tools are offered: the search result is already in this conversation, and
 * a second search cannot make the reply name anything it will not name.
 */
export function searchWorkNameRetryMessages(
  messages: Message[],
  answer: string,
  hits: ReadonlyArray<{ title: string; type: string }>,
): Message[] {
  const named = hits
    .slice(0, 6)
    .map((h) => `"${h.title}" (${h.type})`)
    .join(", ");
  return [...messages, { role: 'assistant', content: answer }, {
    role: 'user',
    content: `That answer names nothing search_my_work found this turn. The search returned: ${named}. Reply again and name what was found by its title — say which kind it is — the way you would to the person who asked. Answer from the search result already in this conversation; do not call a tool.`,
  }];
}

/**
 * The last-resort sentence for a turn whose tool call never got an answer.
 *
 * CR-66 (#744) replaced the old "tool limit" failure with a budget close-out
 * (budget.ts): the loop asks the model ONCE for a partial answer that names what
 * is missing, and only falls back to this sentence when even that comes back
 * empty. It therefore never mentions a limit, cap or round number — the person
 * reads about the work, not about a mechanism they cannot see.
 */
export function pendingToolError(calls: unknown[], content: string): string | null {
  return calls.length && !content.trim() ? budgetPartialAnswer() : null;
}
