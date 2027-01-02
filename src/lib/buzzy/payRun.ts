// Buzzygrok #21002 item 6(c) — the deterministic core of the draft-only
// pay-run-plan skill: order the owner's bills for a payment run, settle the
// duplicates that are really duplicates, and total the rest in integer cents.
//
// The duplicate rule is the MODIFIED one approved in #21002 item 6(c), verbatim
// in intent: two bills from the same payee for the same amount can be legitimate
// (for example, rent for two months). Only exclude a duplicate automatically
// when the bills also share the same non-empty due date; otherwise flag
// same-payee/same-amount bills as possible duplicates and keep both in the
// total. Same amount for DIFFERENT payees is never a duplicate.
//
// Money is integer cents end to end: amounts are parsed ONLY through
// `parseAmountToCents` from expenseDedup.ts (never floats), zero/negative or
// above-MAX_SAFE_INTEGER values are rejected into `unparsed` (never coerced to
// 0, never wrapped), and the total fails closed — one unparsable line means no
// total at all rather than a misleading partial sum.
//
// The module is pure: no DB, no network, no LLM, no clock reads. It plans a
// run; it never pays one. The recipe boundary (src/lib/buzzy/recipes.ts, id
// "pay-run-plan") and the rule hook (src/lib/recipe-checks/rules.ts,
// PAY_RUN_RULES) enforce that the draft stops at the owner's review.

import { parseAmountToCents } from "./expenseDedup";

// ── inputs ────────────────────────────────────────────────────────────────────

/** One bill line as the owner supplied it. Nothing here is trusted. */
export interface PayRunBill {
  /** Payee as written. Normalised (trim, collapse whitespace, lowercase) into
   *  `payeeKey` for duplicate matching; the display string is kept as given. */
  payee: string;
  /** Due date as an ISO `YYYY-MM-DD` string, or null/empty when the owner gave
   *  none. Anything that is not a real calendar date is treated as MISSING —
   *  dates are never guessed, repaired or reformatted. */
  dueDate: string | null;
  /** The amount exactly as written ("$1,800.00", "12.5", "99999999999999999999").
   *  Parsed only via `parseAmountToCents`; failures land in `unparsed`. */
  amountText: string;
  /** Optional run priority: LOWER number = higher priority (pays first), used
   *  only to break ties between bills with the SAME due date. Non-integer or
   *  non-safe values fall back to 0. */
  priority?: number;
}

// ── outputs ───────────────────────────────────────────────────────────────────

/** A bill whose amount parsed cleanly and is part of the planned run. */
export interface PlannedBill {
  /** Payee exactly as the owner wrote it. */
  payee: string;
  /** Normalised payee key: trimmed, internal whitespace collapsed, lowercased.
   *  Empty when the owner wrote no payee — an empty key is NEVER matched for
   *  duplicates or flags (there is no payee to identify). */
  payeeKey: string;
  /** Validated ISO `YYYY-MM-DD`, or null when missing/malformed. */
  dueDate: string | null;
  /** Positive integer cents, a safe integer. Never a float, never zero,
   *  never negative — those never reach this type (see `unparsed`). */
  amountCents: number;
  /** Normalised priority (default 0). Lower sorts first among equal due dates. */
  priority: number;
  /** Position in the owner's input — the final deterministic tiebreak. */
  index: number;
}

/** A bill line whose amount could not be used. Never dropped silently. */
export interface UnparsedBill {
  index: number;
  payee: string;
  amountText: string;
  reason: "unparseable" | "non-positive" | "unsafe-integer";
}

/** Same payee key + same amount kept together because the due dates differ
 *  (or one/both are missing). Every member stays in `ordered` AND in the
 *  total — the flag asks the owner to look, it never removes money. */
export interface PossibleDuplicateGroup {
  payeeKey: string;
  /** Display payee of the first member, for the owner's eye. */
  payee: string;
  amountCents: number;
  /** All kept members (2+), in run order. */
  bills: PlannedBill[];
}

/** The deterministic result of planning one payment run. */
export interface PayRunResult {
  /** The run: bills with a due date first, ascending ISO date; ties by
   *  priority (lower first); then input order. Missing-due-date bills LAST. */
  ordered: PlannedBill[];
  /** Auto-excluded repeats: same payee key + amount + SAME non-empty due
   *  date, second and later occurrences. Counted ONCE in `totalCents`. */
  duplicates: PlannedBill[];
  /** Same payee key + amount that were NOT auto-excluded (different due dates,
   *  or a missing due date on either side). All members stay in `ordered`. */
  possibleDuplicates: PossibleDuplicateGroup[];
  /** Lines rejected at parse time. When this is non-empty the total fails
   *  closed: `totalCents` and `overBudgetCents` are both null. */
  unparsed: UnparsedBill[];
  /** The `ordered` members with no usable due date, in run order. */
  missingDueDate: PlannedBill[];
  /** Sum of `ordered` in integer cents; null when any line is unparsed. */
  totalCents: number | null;
  /** `max(0, totalCents - budgetCents)`; null when there is no total, no
   *  budget, or the budget is not a non-negative safe integer. */
  overBudgetCents: number | null;
}

// ── normalisation ─────────────────────────────────────────────────────────────

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Payee key for duplicate matching: trim, collapse internal whitespace,
 * lowercase — so "ACME Corp", " acme  corp " and "ACME CORP" are one payee.
 * An empty result means "no payee identified": never matched, never flagged.
 */
export function normalisePayeeKey(payee: string): string {
  return String(payee ?? "").trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Due-date validation: the string must already BE `YYYY-MM-DD` (zero-padded,
 * so lexicographic order is chronological order) and must be a real calendar
 * date — checked by a UTC round-trip, never by guessing or repair. Anything
 * else ("2026-1-5", "13/45/2026", "2026-02-30", "") is null → the bill is
 * treated as having a MISSING due date and sorts last.
 */
export function normaliseDueDate(dueDate: string | null | undefined): string | null {
  const s = String(dueDate ?? "").trim();
  if (!ISO_DATE.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s) return null;
  return s;
}

// ── the planner ───────────────────────────────────────────────────────────────

/**
 * Plan one payment run. Pure and offline: integer cents only, fail-closed
 * totals, and the #21002 item 6(c) duplicate rule — auto-exclusion ONLY on
 * identical payee key + amount + non-empty due date; everything else with the
 * same payee and amount is flagged as a possible duplicate and kept.
 */
export function planPayRun(bills: PayRunBill[], budgetCents: number | null): PayRunResult {
  const ordered: PlannedBill[] = [];
  const duplicates: PlannedBill[] = [];
  const unparsed: UnparsedBill[] = [];

  const lines = Array.isArray(bills) ? bills : [];
  lines.forEach((bill, index) => {
    const payee = String(bill?.payee ?? "");
    const amountText = String(bill?.amountText ?? "");
    const cents = parseAmountToCents(amountText);
    if (cents === null) {
      unparsed.push({ index, payee, amountText, reason: "unparseable" });
      return;
    }
    if (cents <= 0) {
      // Zero and negative amounts are rejected, never coerced into the total.
      unparsed.push({ index, payee, amountText, reason: "non-positive" });
      return;
    }
    if (!Number.isSafeInteger(cents)) {
      // Above MAX_SAFE_INTEGER cents: rejected, never wrapped or rounded.
      unparsed.push({ index, payee, amountText, reason: "unsafe-integer" });
      return;
    }
    const priority =
      typeof bill.priority === "number" && Number.isSafeInteger(bill.priority) ? bill.priority : 0;
    ordered.push({
      payee,
      payeeKey: normalisePayeeKey(payee),
      dueDate: normaliseDueDate(bill.dueDate),
      amountCents: cents,
      priority,
      index,
    });
  });

  // Duplicate rule (#21002 item 6(c), modified): a repeat is excluded
  // automatically ONLY when payee key, amount AND a non-empty due date all
  // match. Second and later occurrences go to `duplicates` (counted once in
  // the total). A missing due date on either side means NO auto-exclusion.
  const seen = new Set<string>();
  const kept: PlannedBill[] = [];
  for (const bill of ordered) {
    if (bill.payeeKey && bill.dueDate) {
      const key = `${bill.payeeKey}\u0000${bill.amountCents}\u0000${bill.dueDate}`;
      if (seen.has(key)) {
        duplicates.push(bill);
        continue;
      }
      seen.add(key);
    }
    kept.push(bill);
  }

  // Ordering: due-dated bills first, ascending by ISO date (valid because
  // normaliseDueDate guarantees zero-padded YYYY-MM-DD); ties broken by
  // priority — LOWER number = higher priority, pays first; then by input
  // order. Missing due dates sort LAST, deterministically among themselves.
  kept.sort((a, b) => {
    if (a.dueDate && b.dueDate) {
      if (a.dueDate !== b.dueDate) return a.dueDate < b.dueDate ? -1 : 1;
    } else if (a.dueDate || b.dueDate) {
      return a.dueDate ? -1 : 1;
    }
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.index - b.index;
  });

  // Possible duplicates: groups of 2+ KEPT bills sharing payee key + amount.
  // After auto-exclusion no group can hold two bills with the same non-empty
  // due date, so every group here is a "look at this" flag — different due
  // dates (Jan rent vs Feb rent) or missing due dates — and ALL members stay
  // in the run and in the total. Built from the sorted run so `bills` is in
  // run order; empty payee keys are never flagged (no payee to identify).
  const groups = new Map<string, PlannedBill[]>();
  for (const bill of kept) {
    if (!bill.payeeKey) continue;
    const key = `${bill.payeeKey}\u0000${bill.amountCents}`;
    const group = groups.get(key);
    if (group) group.push(bill);
    else groups.set(key, [bill]);
  }
  const possibleDuplicates: PossibleDuplicateGroup[] = [];
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    possibleDuplicates.push({
      payeeKey: group[0].payeeKey,
      payee: group[0].payee,
      amountCents: group[0].amountCents,
      bills: group,
    });
  }

  const missingDueDate = kept.filter((bill) => !bill.dueDate);

  // Fail-closed total: one unparsable line means NO total — never a partial
  // sum over only the lines that happened to parse.
  const totalCents =
    unparsed.length > 0 ? null : kept.reduce((sum, bill) => sum + bill.amountCents, 0);

  // Over-budget: null without a total, without a budget, or with a budget
  // that is not a non-negative safe integer (fail closed, never guess).
  let overBudgetCents: number | null = null;
  if (
    totalCents !== null &&
    budgetCents !== null &&
    Number.isSafeInteger(budgetCents) &&
    budgetCents >= 0
  ) {
    overBudgetCents = Math.max(0, totalCents - budgetCents);
  }

  return { ordered: kept, duplicates, possibleDuplicates, unparsed, missingDueDate, totalCents, overBudgetCents };
}