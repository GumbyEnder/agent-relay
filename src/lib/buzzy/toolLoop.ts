/**
 * CR-66 (#744) — one round of the tool loop, as a unit.
 *
 * Extracted from server.ts after the review of #776: the loop used to drop the
 * results of the batches that already ran when the budget stopped it BETWEEN
 * batches. The `break` skipped the round's bookkeeping (`carried`,
 * `lastFollowUpMessages`), so the close-out asked the model to answer "using
 * ONLY what the tool results above already say" without the results that
 * "above" was supposed to hold — and a tool that had already saved something
 * was invisible to the closing answer too. Keeping the bookkeeping inside the
 * round makes that drop structurally impossible: the caller gets the round's
 * follow-up messages whether every batch ran or the budget stopped it midway.
 *
 * Pure orchestration: the caller supplies the model's reply and the call
 * runner; this module decides batching, budget stops and what the close-out
 * must be able to read. Tested by scripts/test-tool-schemas.ts §6.
 */
import { TOOL_BUDGET, budgetCloseOutNote, budgetStopFor, estimatedCallCents, type BudgetStop, type TurnBudget } from "./budget";
import { policyFor, runToolCallBatch, toolCallBatches } from "./toolRegistry";

export interface RoundCounters {
  /** Estimated spend of the turn's tool calls so far, in cents. */
  toolCents: number;
  /** Calls that have started (whether they succeeded). */
  callsRun: number;
  /** Calls that ran inside a shared batch rather than alone. */
  callsInParallel: number;
}

/** What one round leaves behind for the next one and for the close-out. */
export interface RoundOutcome extends RoundCounters {
  /**
   * The round's follow-up prompt: the turn's history, the assistant message
   * that made the calls, and the result of every call that ran — in the
   * model's own call order. The close-out is built from this even when the
   * budget stopped the round mid-way, so results that already ran are never
   * lost (#776 review).
   */
  followUpMessages: Array<{ role: string; content: string }>;
  /** Why the round stopped early — null when every batch ran. */
  stopped: BudgetStop;
}

/**
 * Run one round's tool calls in batches, stopping on the budget between them
 * without losing the batches that already ran. The counters come in and go
 * back out so the caller owns the turn's running totals.
 */
export async function runToolRound<T extends { name: string }>(opts: {
  /** The turn's opening prompt — `carried` is appended after it. */
  messages: Array<{ role: string; content: string }>;
  /** What earlier rounds already added to the conversation. */
  carried: Array<{ role: string; content: string }>;
  /** The assistant reply that made the calls; its text precedes the results. */
  reply: { content: string; toolCalls: T[] };
  budget: TurnBudget;
  /** Which round this is (0-based), for the budget's round ceiling. */
  iteration: number;
  /** One call's result messages; the round appends them in call order. */
  runToolCall: (call: T, index: number, iteration: number) => Promise<Array<{ role: string; content: string }>>;
} & RoundCounters): Promise<RoundOutcome> {
  const followUpMessages: Array<{ role: string; content: string }> = [...opts.messages, ...opts.carried];
  followUpMessages.push({ role: "assistant", content: opts.reply.content || "" });
  const calls = opts.reply.toolCalls;
  // CR-66: independent calls from one assistant message run together (TOOL_BUDGET
  // .maxConcurrentCalls at a time); a call with side effects, or one whose order
  // matters, keeps a batch of its own. Results are appended in the model's own
  // call order, so the follow-up prompt never depends on who finished first.
  const batches = toolCallBatches(calls.map((c) => c.name), TOOL_BUDGET.maxConcurrentCalls);
  let stopped: BudgetStop = null;
  let { toolCents, callsRun, callsInParallel } = opts;
  for (const batch of batches) {
    // Checked between batches as well as between rounds: a slow batch must stop
    // the loop, not queue the rest of the round behind it. The batches that
    // already ran have their results in followUpMessages, and the round returns
    // those messages even when it stops here — that is the whole point of the
    // #776 review fix; the close-out must be able to answer from them.
    stopped = budgetStopFor(opts.budget, Date.now(), opts.iteration, toolCents);
    if (stopped) break;
    toolCents += batch.reduce((cents, i) => cents + estimatedCallCents(policyFor(calls[i]!.name)?.cost), 0);
    callsRun += batch.length;
    if (batch.length > 1) callsInParallel += batch.length;
    const done = await runToolCallBatch(batch, (i) => opts.runToolCall(calls[i]!, i, opts.iteration));
    for (const r of done) followUpMessages.push(...r.value);
  }
  return { followUpMessages, stopped, toolCents, callsRun, callsInParallel };
}

/**
 * The one tool-less completion that closes a budget-stopped turn, built from
 * the round's own follow-up messages so the results that already ran sit in
 * front of the model when it is asked to answer from them.
 */
export function closeOutMessages(followUpMessages: Array<{ role: string; content: string }>, stop: BudgetStop): Array<{ role: string; content: string }> {
  return [...followUpMessages, { role: "user", content: budgetCloseOutNote(stop) }];
}
