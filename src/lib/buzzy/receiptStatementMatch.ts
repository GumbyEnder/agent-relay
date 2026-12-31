// Receipt ↔ statement reconciliation for the `bookkeeping-prep` recipe
// (approved plan buzzygrok #20919, item 8 of #20926). Pure and deterministic:
// no DB, no network, no LLM, no clock. Money is INTEGER CENTS everywhere —
// parsed with `parseAmountToCents` and formatted with `formatCents` from
// `./expenseDedup`, never floats.
//
// The contract (buzzygrok #20926):
//  - 1:1 matched pairs, and BOTH source references are preserved on every
//    pair and every output item (ref + original label/date).
//  - TWO separate unmatched lists — unmatched receipts and unmatched
//    statement lines — each with its own exact signed cent total. They are
//    never netted into a single guessed "balance".
//  - Duplicates / near-matches are ONLY candidates the owner confirms. When
//    more than one item on either side shares a cent amount, pairing would
//    be a guess: every item in that amount group goes to
//    `duplicateCandidates`, out of the unmatched lists and out of the
//    unmatched totals. Nothing is ever auto-dropped or auto-paired.
//
// Ambiguity rule (deterministic, documented):
//  An exact-amount pair auto-matches ONLY when unambiguous — after grouping
//  by exact integer-cent amount, exactly one unmatched receipt and one
//  unmatched statement line share that amount. Any amount group where both
//  sides are non-empty but not exactly 1×1 (e.g. 2 receipts vs 1 statement,
//  1 receipt vs 2 statements, 2×2) is ambiguous and surfaces in
//  `duplicateCandidates` for owner confirmation via `confirmCandidatePair`.
//  Amount groups present on only one side fall through to the matching
//  unmatched list. There is no fuzzy matching: $19.99 never matches $20.00.
//
// Source refs are UNIQUE per side (#20965 item 7): `ref` must be non-empty
// and unique among the receipts AND unique among the statement lines. Two
// different items may never share one ref — if they did, confirming one of
// them by ref would silently drop the other (the buzzygrok r1 Coffee/Parking
// case). A duplicated ref on either side is a hard rejection: matchReceiptsToStatement
// throws an Error naming every duplicated ref, so NO partial result is ever
// produced. confirmCandidatePair independently refuses ambiguous refs, so even
// a hand-built MatchResult carrying duplicate refs cannot be confirmed.
//
// Amounts must resolve to SAFE INTEGER CENTS: both numeric `amountCents` and
// string `amount` are rejected unless `Number.isSafeInteger(cents)`. Overflow
// strings like "$99999999999999999.99" parse (the shared regex allows
// unbounded digits) but exceed 2^53−1 cents — rejected, never guessed.
//
// Negative amounts (refunds/credits) are handled explicitly: a negative
// cent value is a first-class amount that only ever pairs with an exactly
// equal negative amount — a −$12.50 refund receipt matches a −$12.50
// statement line and NEVER a +$12.50 charge. Totals are signed sums of the
// items in their own list; the three totals (matched / unmatched receipts /
// unmatched statement) stay separate and are never combined.
//
// This module deliberately does NOT use the reply-deduplication settler
// exported from expenseDedup.ts: that helper auto-drops repeated invoice
// lines and rewrites reply totals, which is exactly the silent-dropping
// behaviour the reconciliation contract forbids. A source pin in
// scripts/test-sweep-receipt-statement-match.ts asserts it is never
// referenced here.

import { formatCents, parseAmountToCents } from "./expenseDedup";

/**
 * Parse an amount string to integer cents, handling sign/currency shapes
 * cleanly. `parseAmountToCents` (expenseDedup.ts:73) expects the sign AFTER
 * the currency symbol ("$-12.50"); statement exports commonly write
 * "-$12.50". Normalise the sign position first, then delegate — the parsing
 * itself (comma groups, optional 1–2 decimal digits) stays the shared,
 * already-tested implementation. Returns null when unparseable.
 */
function parseSignedAmount(text: string): number | null {
  const normalised = text.trim().replace(/^-\s*\$\s*/, "$-").replace(/^\$\s*-\s*/, "$-");
  return parseAmountToCents(normalised);
}

/** One side of the reconciliation: a receipt or a statement line. */
export interface MatchItemInput {
  /** Stable source reference (row id, receipt no., line no.). Required. */
  ref: string;
  /** Original label/description, preserved verbatim on every output item. */
  label?: string;
  /** Original date string, preserved verbatim on every output item. */
  date?: string;
  /** Amount in integer cents (negative for refunds/credits). */
  amountCents?: number;
  /**
   * Alternative to `amountCents`: an amount string ("$2,500.49", "-$12.50")
   * parsed with `parseAmountToCents`. Unparseable strings throw — an amount
   * that cannot be read in integer cents is never silently dropped or
   * guessed. `amountCents` wins when both are given.
   */
  amount?: string;
}

/** A normalised item: amount resolved to integer cents, source ref kept. */
export interface MatchedItem {
  ref: string;
  label?: string;
  date?: string;
  amountCents: number;
}

/** A confirmed 1:1 pair. Both source refs travel with it. */
export interface MatchedPair {
  receipt: MatchedItem;
  statement: MatchedItem;
  /** The shared exact amount, in integer cents (signed). */
  amountCents: number;
}

/**
 * An amount group too ambiguous to pair automatically. Everything the owner
 * needs to decide is here: the shared amount and BOTH sides' full items.
 * Candidate items are excluded from the unmatched lists and totals on
 * purpose — they are neither matched nor unmatched until confirmed.
 */
export interface DuplicateCandidate {
  amountCents: number;
  reason: "ambiguous-exact-amount";
  receipts: MatchedItem[];
  statementLines: MatchedItem[];
}

export interface MatchResult {
  /** Unambiguous 1:1 pairs, in receipt input order. */
  pairs: MatchedPair[];
  /** Receipts whose exact amount appears on no statement line. */
  unmatchedReceipts: MatchedItem[];
  /** Statement lines whose exact amount appears on no receipt. */
  unmatchedStatementLines: MatchedItem[];
  /** Ambiguous amount groups awaiting owner confirmation. Never dropped. */
  duplicateCandidates: DuplicateCandidate[];
  /** Signed sum of the paired amounts (each pair counted once). */
  matchedTotalCents: number;
  /** Signed sum of `unmatchedReceipts` only — never netted against statements. */
  unmatchedReceiptTotalCents: number;
  /** Signed sum of `unmatchedStatementLines` only — never netted against receipts. */
  unmatchedStatementTotalCents: number;
}

function normalise(item: MatchItemInput, side: "receipt" | "statement line"): MatchedItem {
  if (typeof item.ref !== "string" || item.ref.trim() === "") {
    throw new Error(`receipt-statement match: ${side} is missing a source ref`);
  }
  let cents: number;
  if (item.amountCents !== undefined) {
    if (!Number.isSafeInteger(item.amountCents)) {
      throw new Error(`receipt-statement match: ${side} ${item.ref} amountCents must be a safe integer number of cents (got ${item.amountCents})`);
    }
    cents = item.amountCents;
  } else if (typeof item.amount === "string") {
    const parsed = parseSignedAmount(item.amount);
    if (parsed === null) {
      throw new Error(`receipt-statement match: ${side} ${item.ref} amount "${item.amount}" is not parseable to integer cents`);
    }
    if (!Number.isSafeInteger(parsed)) {
      throw new Error(`receipt-statement match: ${side} ${item.ref} amount "${item.amount}" does not resolve to a safe integer number of cents (got ${parsed})`);
    }
    cents = parsed;
  } else {
    throw new Error(`receipt-statement match: ${side} ${item.ref} has neither amountCents nor a parsable amount string`);
  }
  const out: MatchedItem = { ref: item.ref, amountCents: cents };
  if (item.label !== undefined) out.label = item.label;
  if (item.date !== undefined) out.date = item.date;
  return out;
}

function sumCents(items: MatchedItem[]): number {
  let total = 0;
  for (const it of items) total += it.amountCents;
  return total;
}

/**
 * Group both sides by exact cent amount and split into: unique 1×1 pairs
 * (auto-matched), ambiguous groups (candidates), and one-sided amounts
 * (unmatched lists + exact signed totals). Deterministic: outputs follow
 * input order; the same inputs always produce a deep-equal result.
 */
function resolve(receipts: MatchedItem[], statements: MatchedItem[]): Omit<MatchResult, "pairs"> & { pairs: MatchedPair[] } {
  const groupR = new Map<number, MatchedItem[]>();
  const groupS = new Map<number, MatchedItem[]>();
  for (const r of receipts) {
    const g = groupR.get(r.amountCents);
    if (g) g.push(r); else groupR.set(r.amountCents, [r]);
  }
  for (const s of statements) {
    const g = groupS.get(s.amountCents);
    if (g) g.push(s); else groupS.set(s.amountCents, [s]);
  }

  const pairs: MatchedPair[] = [];
  const candidates: DuplicateCandidate[] = [];
  const pairedAmounts = new Set<number>();
  const candidateAmounts = new Set<number>();

  // Amounts in first-appearance order across receipts, then statement-only amounts.
  const amounts: number[] = [...groupR.keys()];
  for (const a of groupS.keys()) if (!groupR.has(a)) amounts.push(a);

  for (const amount of amounts) {
    const rs = groupR.get(amount) ?? [];
    const ss = groupS.get(amount) ?? [];
    if (rs.length === 1 && ss.length === 1) {
      // Unambiguous: exactly one receipt and one statement line share this exact amount.
      pairs.push({ receipt: rs[0], statement: ss[0], amountCents: amount });
      pairedAmounts.add(amount);
    } else if (rs.length > 0 && ss.length > 0) {
      // Ambiguous: pairing would be a guess — candidates for the owner only.
      candidates.push({
        amountCents: amount,
        reason: "ambiguous-exact-amount",
        receipts: [...rs],
        statementLines: [...ss],
      });
      candidateAmounts.add(amount);
    }
  }

  const unmatchedReceipts = receipts.filter((r) => !pairedAmounts.has(r.amountCents) && !candidateAmounts.has(r.amountCents));
  const unmatchedStatementLines = statements.filter((s) => !pairedAmounts.has(s.amountCents) && !candidateAmounts.has(s.amountCents));

  return {
    pairs,
    unmatchedReceipts,
    unmatchedStatementLines,
    duplicateCandidates: candidates,
    matchedTotalCents: sumCents(pairs.map((p) => p.receipt)),
    unmatchedReceiptTotalCents: sumCents(unmatchedReceipts),
    unmatchedStatementTotalCents: sumCents(unmatchedStatementLines),
  };
}

function assertUniqueRefs(items: MatchedItem[], side: "receipts" | "statement lines"): void {
  const seen = new Set<string>();
  const dupes = new Set<string>();
  for (const it of items) {
    if (seen.has(it.ref)) dupes.add(it.ref);
    else seen.add(it.ref);
  }
  if (dupes.size > 0) {
    const list = [...dupes].map((r) => JSON.stringify(r)).join(", ");
    throw new Error(
      `receipt-statement match: duplicate source ref(s) on the ${side} side (${list}) — every item needs a unique non-empty ref; refusing to reconcile so no item can be silently dropped`,
    );
  }
}

/**
 * Reconcile receipts against statement lines 1:1 in exact integer cents.
 * See the module header for the ambiguity rule. Throws on items without a
 * source ref, on duplicated refs on the same side, or with an amount that
 * cannot be read as a safe integer number of cents — fail loudly rather than
 * silently drop or guess.
 */
export function matchReceiptsToStatement(
  receipts: MatchItemInput[],
  statementLines: MatchItemInput[],
): MatchResult {
  const rs = receipts.map((r) => normalise(r, "receipt"));
  const ss = statementLines.map((s) => normalise(s, "statement line"));
  assertUniqueRefs(rs, "receipts");
  assertUniqueRefs(ss, "statement lines");
  return resolve(rs, ss);
}

/** Format any cent total from a MatchResult as "$1,234.56" (reuse, never floats). */
export function formatMatchTotal(cents: number): string {
  return formatCents(cents);
}

/**
 * Owner confirmation of ONE candidate pair. The owner names the candidate
 * and both source refs; this removes that pair from the candidate group,
 * records it as a confirmed pair, and re-resolves the remaining items — so
 * confirming a pair can unlock a previously ambiguous group that shrinks to
 * a unique 1×1 amount. Other candidates stay candidates. Deterministic and
 * pure: returns a NEW MatchResult, never mutates the input.
 *
 * Throws when the index/ref do not name an item inside that candidate, or
 * when a ref names MORE THAN ONE item inside it (ambiguous/duplicate ref) —
 * an unconfirmed guess is never accepted, and confirming a duplicated ref can
 * never silently drop the item it aliased (#20965 item 7).
 */
export function confirmCandidatePair(
  result: MatchResult,
  candidateIndex: number,
  receiptRef: string,
  statementRef: string,
): MatchResult {
  const candidate = result.duplicateCandidates[candidateIndex];
  if (!candidate) {
    throw new Error(`confirmCandidatePair: no duplicate candidate at index ${candidateIndex}`);
  }
  const receiptMatches = candidate.receipts.filter((r) => r.ref === receiptRef);
  const statementMatches = candidate.statementLines.filter((s) => s.ref === statementRef);
  const ambiguous = [
    ...(receiptMatches.length > 1 ? [JSON.stringify(receiptRef)] : []),
    ...(statementMatches.length > 1 ? [JSON.stringify(statementRef)] : []),
  ];
  if (ambiguous.length > 0) {
    throw new Error(
      `confirmCandidatePair: ref(s) ${ambiguous.join(", ")} are not unique inside candidate ${candidateIndex} (amount ${formatCents(candidate.amountCents)}) — ambiguous refs are refused so confirming can never silently drop an item`,
    );
  }
  const receipt = receiptMatches[0];
  const statement = statementMatches[0];
  if (!receipt || !statement) {
    throw new Error(
      `confirmCandidatePair: refs ${receiptRef}/${statementRef} are not both inside candidate ${candidateIndex} (amount ${formatCents(candidate.amountCents)})`,
    );
  }

  const remainingReceipts: MatchedItem[] = [
    ...result.unmatchedReceipts,
    ...result.duplicateCandidates.flatMap((c) => c.receipts.filter((r) => r.ref !== receiptRef || c !== candidate)),
  ];
  const remainingStatements: MatchedItem[] = [
    ...result.unmatchedStatementLines,
    ...result.duplicateCandidates.flatMap((c) => c.statementLines.filter((s) => s.ref !== statementRef || c !== candidate)),
  ];

  const resolved = resolve(remainingReceipts, remainingStatements);
  const confirmedPair = { receipt, statement, amountCents: candidate.amountCents };
  const pairs = [...result.pairs, confirmedPair, ...resolved.pairs];
  return {
    ...resolved,
    // Previously confirmed pairs first, then this confirmation, then any
    // pairs the re-resolution unlocked (a group that shrank to a unique 1×1).
    pairs,
    matchedTotalCents: sumCents(pairs.map((p) => p.receipt)),
  };
}