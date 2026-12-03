/**
 * A bracketed placeholder names the missing fact — never an example of it.
 *
 * QA of #566 on the #199 customer-proposal journey (buzzygrok, 2026-12-02) found
 * the payment schedule rendered as a bracket naming the field plus an "e.g."
 * pair of percentages. The percentages were an illustration, not a fact, but
 * inside the brackets they read to the client as agreed terms — exactly the
 * invention the starter rules exist to prevent. The prompt now forbids an
 * example inside a placeholder (`starterRulesBlock` in starters.ts); this is
 * the deterministic half, so a model that adds one anyway cannot put it in
 * front of a client.
 *
 * Only an "e.g. / for example / for instance / such as" clause INSIDE square
 * brackets is removed. Ordinary prose ("a deposit, e.g. half up front") and
 * text without brackets are returned unchanged — the writer's own words are
 * not rewritten.
 */
const EXAMPLE_IN_BRACKETS =
  /\[([^[\]\n]{1,200}?)\s*[,;(—–:]\s*(?:e\.g\.|eg\.|for example|for instance|such as)\s*,?\s*([^[\]\n]{1,200}?)\]/gi;

export function withoutPlaceholderExamples(text: string): string {
  if (!text || text.indexOf("[") === -1) return text;
  return text.replace(EXAMPLE_IN_BRACKETS, (_m, name: string) => `[${name.trim()}]`);
}
