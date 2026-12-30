/**
 * Money tokens by VALUE, not by digit substring (C-04 live-QA follow-up,
 * defect 3, room 16005/16043).
 *
 * The old mentionsInventedAmount reduced a draft's "$80.00" to the digit
 * string "8000" and asked whether the owner's digits ("80") contained it —
 * they cannot, so a draft restating the owner's own $80 as $80.00 read as an
 * invented amount: the banner warned "a dollar amount you didn't mention"
 * while the money check on the SAME banner credited it ("the amount is the
 * one you typed").
 *
 * Both sides parse to the same normalised value money-check.js uses on the
 * client (moneyNumber → a 2-decimal string), so the server's invented-amount
 * warning and the banner's money check give the SAME verdict on every draft:
 * $80 and $80.00 agree, $80 and $800 do not, $1,200.00 matches $1200.
 */

/**
 * money-check.js moneyRe(): a $ amount, or a bare thousands-grouped figure
 * with exactly two decimals. One shape shared by both sides is the whole
 * point — a wider or narrower token here is the disagreement bug again.
 */
const MONEY_RE = /\$\s?\d[\d,]*(?:\.\d{2})?|\b\d{1,3}(?:,\d{3})*\.\d{2}\b|\b\d[\d,]*(?:\.\d{1,2})?\s*(?:dollars?|usd)\b/gi;

/**
 * The normalised money values a text carries — the same values money-check.js
 * returns from moneyTokens(): "80.00" for $80, "1200.00" for $1,200.00.
 * Explicit currency words ("380 dollars", "380 USD") also count, so the server
 * warning agrees with the banner's owner-words check; bare numbers ("invoice
 * 1042", "30 days") carry no currency word and never match.
 */
export function moneyTokenValues(text: string): string[] {
  const tokens = String(text ?? "").match(MONEY_RE) ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const cleaned = token.replace(/\b(?:dollars?|usd)\b/gi, "");
    const n = Number(cleaned.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(n)) continue;
    const value = n.toFixed(2);
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

/**
 * A dollar amount in the extract that the owner did not type is not a fact.
 * Compares parsed values per token, never digit substrings: $80.00 IS $80,
 * $5 inside $15 is not $5, and a figure the owner never named stays invented.
 */
export function mentionsInventedAmount(value: string, source: string): boolean {
  const amounts = moneyTokenValues(value);
  if (!amounts.length) return false;
  const ownerValues = new Set(moneyTokenValues(source));
  return amounts.some((amount) => !ownerValues.has(amount));
}
