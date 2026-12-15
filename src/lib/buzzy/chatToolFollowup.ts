import { numericAmountsIn } from './calc';
import { asksTheLiveWorldThisTurn } from './webPrepass';
import { urlsIn } from './replyGuards';
import { budgetPartialAnswer } from './budget';

type Tool = { function?: { name?: string } };
type Message = { role: string; content: string };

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

export function followUpTools<T extends Tool>(tools: T[], browserTurn: boolean, calls: string[], keepCalculate = false): T[] {
  const allowed = browserTurn ? 'use_browser' : calls.includes('web_search') ? 'read_web_page' : '';
  // H-10 (room 15720): a comparison ask computes every leg in the same turn —
  // "one call per leg" is the note's instruction, so the calculator stays on
  // the table for the follow-up rounds. Only when the turn asks for it: an
  // ordinary sum is one call and needs no second round.
  return tools.filter((tool) => tool.function?.name === allowed || (keepCalculate && tool.function?.name === 'calculate'));
}

export function echoRetryMessages(messages: Message[], echo: string): Message[] {
  return [...messages, { role: 'assistant', content: echo }, {
    role: 'user',
    content: 'That was a tool artifact, not an answer. Reply to the person now, in your own words, using what the tools returned. No tool names, no bare URLs, no JSON.',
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
