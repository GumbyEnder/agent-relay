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
const MONEY_RE = /\$\s?\d[\d,]*(?:\.\d{2})?|\b\d{1,3}(?:,\d{3})*\.\d{2}\b/g;

/**
 * The normalised money values a text carries — the same values money-check.js
 * returns from moneyTokens(): "80.00" for $80, "1200.00" for $1,200.00.
 * Values, never digit strings: a "$5" inside "$15" is its own token (5.00),
 * which is exactly why it must not match.
 */
export function moneyTokenValues(text: string): string[] {
  const tokens = String(text ?? "").match(MONEY_RE) ?? [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const n = Number(String(token).replace(/[$,\s]/g, ""));
    if (!Number.isFinite(n)) continue;
    const value = n.toFixed(2);
    if (seen.has(value)) continue;
    seen.add(value);
    out.push(value);
  }
  return out;
}

// ── grounded rounding of derived money figures (H-02, buzzygrok #20328 item 5) ──
//
// A comparison may legitimately state a number it computed from the owner's own
// figures, rounded to a familiar band: the exact savings are $1,812 against A
// and $2,132 against C, and the reply says "you save ~$1,800 vs A, ~$2,100 vs
// C". Neither 1812 nor 2132 is a token in the owner's message (they are
// differences, not echoed figures), so the exact guard called even the derived
// figure invented — and a rounded restatement of it too.
//
// This accepts ONLY two things at once:
//   * a money figure the reply wrote as explicitly approximate (a "~", or
//     about/around/roughly/approx(imately)/nearly/almost/close to/just
//     under/just over/or so/± beside it), AND
//   * that is a STANDARD rounding of an exact value that is either one of the
//     owner's own amounts or simple arithmetic over them (a pairwise
//     difference, a pairwise sum, or the total of the owner's figures).
// The rounding step is one of the familiar money bands scaled to the value's
// magnitude, and it is an exact "round to the nearest step" — never a blanket
// percentage fudge that would excuse a real hallucination. An amount that is
// NOT marked approximate, or that rounds to no owner/derived value, still flags
// exactly as before: inventing "$1,500" from nowhere stays an invented amount.
//
// The same rule lives in public/buzzy/money-check.js (the page's money check),
// so the banner warning and the approval money check keep giving the same
// verdict on every draft — the invariant this module exists to hold.

/** The familiar money-rounding bands, scaled to the exact value's magnitude. */
const ROUND_BANDS: Array<{ max: number; steps: number[] }> = [
  { max: 500, steps: [10, 25, 50] },
  { max: 5_000, steps: [10, 25, 50, 100, 500] },
  { max: 25_000, steps: [100, 250, 500, 1_000, 5_000] },
  { max: 100_000, steps: [500, 1_000, 2_500, 5_000, 10_000] },
  { max: 500_000, steps: [1_000, 2_500, 5_000, 10_000, 25_000, 50_000] },
  { max: Infinity, steps: [5_000, 10_000, 25_000, 50_000, 100_000, 250_000] },
];

function moneyRoundedNumbers(text: string): number[] {
  const tokens = String(text ?? "").match(MONEY_RE) ?? [];
  const out: number[] = [];
  const seen = new Set<number>();
  for (const token of tokens) {
    const n = Number(token.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(n)) continue;
    const cents = Math.round(n * 100) / 100;
    if (seen.has(cents)) continue;
    seen.add(cents);
    out.push(cents);
  }
  return out;
}

/**
 * The exact values the reply is allowed to *derive* from the owner's own
 * figures: each source amount, every pairwise difference and sum, and the
 * total. Deliberately NOT products — a money×money product is not a natural
 * savings/total and including it would ground arbitrary large figures; the
 * unit-price×quantity derivations a comparison table makes are the quote
 * comparison journey's own arithmetic (quoteComparison.ts), out of scope here.
 * Bounded to the first handful of source amounts, like quoteComparison does.
 */
const DERIVED_SLICE = 40;

export function moneyDerivedValues(source: string): Set<number> {
  const vals = moneyRoundedNumbers(source).slice(0, DERIVED_SLICE);
  const set = new Set<number>(vals);
  if (vals.length >= 2) {
    for (let i = 0; i < vals.length; i++) {
      for (let j = i + 1; j < vals.length; j++) {
        const a = vals[i]!;
        const b = vals[j]!;
        set.add(Math.abs(a - b));
        set.add(a + b);
      }
    }
    set.add(vals.reduce((a, b) => a + b, 0));
  }
  return set;
}

/** Is `candidate` the exact value `exact` rounded to one of its magnitude's bands? */
export function isStandardMoneyRounding(candidate: number, exact: number): boolean {
  if (candidate === exact) return true;
  if (!Number.isFinite(candidate) || !Number.isFinite(exact) || candidate <= 0 || exact <= 0) return false;
  const v = Math.abs(exact);
  const band = ROUND_BANDS.find((b) => v < b.max)!;
  for (const s of band.steps) {
    if (Math.round(exact / s) * s === candidate) return true;
  }
  return false;
}

const APPROX_BEFORE =
  /(?:~|about|around|roughly|approx(?:\.|imately)?|approximately|nearly|almost|circa|close\s+to|just\s+under|just\s+over|a\s+bit\s+under|a\s+bit\s+over|just\s+about|on\s+the\s+order\s+of|some)\s*$/i;
const APPROX_AFTER = /^\s*,?\s*(?:or\s+so\b|give\s+or\s+take(?:\s+a\s+few|\s+\d+)?\b|±|\+[-\/]?)/i;

function moneyFiguresApproximate(text: string): Array<{ value: number; approximate: boolean }> {
  const out: Array<{ value: number; approximate: boolean }> = [];
  const seen = new Set<string>();
  for (const m of String(text ?? "").matchAll(MONEY_RE)) {
    const token = m[0];
    const n = Number(token.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(n)) continue;
    const before = text.slice(0, m.index);
    const after = text.slice(m.index + token.length);
    const approximate = APPROX_BEFORE.test(before) || APPROX_AFTER.test(after);
    const key = `${n}|${approximate}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ value: Math.round(n * 100) / 100, approximate });
  }
  return out;
}

/**
 * A dollar amount in the extract that the owner did not type is not a fact.
 * Compares parsed values per token, never digit substrings: $80.00 IS $80,
 * $5 inside $15 is not $5, and a figure the owner never named stays invented.
 *
 * The only relaxation is the grounded rounding above: an explicitly-approximate
 * figure that is a standard rounding of an owner amount or of arithmetic over
 * the owner's amounts is a derived figure, not an invention.
 */
export function mentionsInventedAmount(value: string, source: string): boolean {
  const figures = moneyFiguresApproximate(value);
  if (!figures.length) return false;
  const ownerValues = new Set<number>(moneyRoundedNumbers(source));
  const ownerDerived = moneyDerivedValues(source);
  for (const f of figures) {
    if (ownerValues.has(f.value)) continue;
    if (f.approximate && roundsToGroundedValue(f.value, ownerValues, ownerDerived)) continue;
    return true;
  }
  return false;
}

function roundsToGroundedValue(candidate: number, ownerValues: Set<number>, ownerDerived: Set<number>): boolean {
  for (const v of ownerValues) if (isStandardMoneyRounding(candidate, v)) return true;
  for (const v of ownerDerived) if (isStandardMoneyRounding(candidate, v)) return true;
  return false;
}
