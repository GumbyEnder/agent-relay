/**
 * freshness — the "TODAY IS" grounding block every chat-mode system prompt carries.
 *
 * Extracted from server.ts (Option A, brief #21073 / room #21083 item 4) so the
 * exact prompt text is unit-testable without booting a server. The block still
 * opens with the verbatim "TODAY IS <ISO>." line; a business-day grounding rule
 * follows because a live turn ("A customer approved an order on Wednesday,
 * December 30, 2026 ... closed on weekends and Friday, January 1, 2027. What
 * date will it be ready?") answered Wed Jan 6 by inventing a New Year's Eve
 * closure the owner never stated. The rule forbids invented closures, limits
 * exclusions to weekends plus explicitly-stated closures, and forces
 * enumerate-each-day-with-weekday-and-date before the final date.
 *
 * Pure function: the caller passes the clock, nothing here reads one.
 */

/**
 * Business-day grounding: never invent a closure the owner did not state.
 * Said on every chat turn, alongside TODAY IS.
 */
export const BUSINESS_DAY_GROUNDING_RULE =
  "When counting business or working days, exclude weekends plus ONLY the closures " +
  "the owner explicitly stated — never add an extra closure of your own, never " +
  "assume or add an unstated holiday or closure, " +
  "never invent New Year's Eve (December 31), Christmas Eve, or any other holiday " +
  "closure, and never hedge an invented closure with \"(if applicable)\". If the " +
  "owner explicitly states specific working days that override weekends, respect " +
  "their stated schedule; otherwise exclude weekends plus stated closures only. " +
  "Before giving the final date, enumerate every counted business day in order with " +
  "its weekday and calendar date (day 1 = ..., day 2 = ..., day 3 = ...), and verify " +
  "the final stated date's weekday label matches that calendar date. " +
  "Use that enumeration to verify the answer yourself; when the owner asks for a draft " +
  "or message only, do not include the day-by-day enumeration in the draft — give just " +
  "the draft text and only the resulting date where the draft needs it.";

/** The full freshness block: TODAY IS line, figure-quoting rule, business-day rule. */
export function buildFreshnessBlock(now: Date): string {
  const todayISO = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return (
    `\n\nTODAY IS ${todayISO}. When the request says current, now, today, latest or how much, ` +
    "prefer the most recent source you read and state the date it was published. " +
    "If a page shows an old price or an old deadline, look for a newer official page before stating it — " +
    "a superseded figure is worse than 'I could not confirm'. " +
    // CR-41 follow-up (room 14364, case G): the turn read a page and still answered with a
    // number the page never stated. Reading is not quoting: the figure has to be the one
    // in the body, with the page's own unit and date.
    "When you quote a figure from a page you read, it must be the figure that page states, " +
    "with its currency or unit and the date the page gives it. If the page does not state the " +
    "figure that was asked for, say the page did not show it — never substitute a number from " +
    "memory, from a search snippet, or from a different page. " +
    BUSINESS_DAY_GROUNDING_RULE
  );
}