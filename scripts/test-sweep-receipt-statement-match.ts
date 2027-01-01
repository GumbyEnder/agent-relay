/**
 * #20919 item 8 (approved via buzzygrok #20926) — receipt↔statement
 * reconciliation contract for the `bookkeeping-prep` recipe, pinned hermetically:
 * mocked fixtures only, no network, no DB, no LLM, no bookkeeper connection.
 *
 * Pinned here:
 *  1. MONEY REUSE      — parseAmountToCents/formatCents are the exact helpers
 *                        imported from ./expenseDedup (source pin), and the
 *                        matcher round-trips "$2,500.49" / "-$12.50" / "$0.01"
 *                        through integer cents without float drift.
 *  2. 1:1 PAIRS        — unambiguous exact-cent amounts pair 1:1 and EVERY
 *                        output item carries both source refs (id + label + date).
 *  3. TWO UNMATCHED    — unmatched receipts and unmatched statement lines are
 *                        separate lists with separate exact signed cent totals;
 *                        they are never netted into one guessed total.
 *  4. DUPLICATES       — two $25.00 receipts vs one $25.00 statement line:
 *                        surfaced ONLY as a duplicate candidate. Nothing is
 *                        dropped, nothing is auto-paired, and candidate items
 *                        are excluded from the unmatched totals (they are
 *                        neither matched nor unmatched until confirmed).
 *  5. PRECISION        — $19.99 never fuzzy-matches $20.00; $0.01 and
 *                        $2,500.49 reconcile exactly.
 *  6. NEGATIVES        — a −$12.50 refund pairs only with an exactly equal
 *                        −$12.50 statement line, never with +$12.50.
 *  7. CONFIRMATION     — confirmCandidatePair moves ONE owner-confirmed pair
 *                        out of a candidate group, re-resolves the rest, and
 *                        refuses refs that are not inside the candidate.
 *  7b. UNIQUE REFS      — duplicated refs on one side (the buzzygrok #20965
 *                        r1 Coffee/Parking case) are rejected upfront and
 *                        ambiguous confirmation refs are refused, so no item
 *                        can ever be silently dropped; amounts must resolve to
 *                        SAFE INTEGER cents (string and numeric paths).
 *  8. RECIPE CONTRACT  — bookkeeping-prep keeps playbook "invoice" and its
 *                        existing tools, its outputContract gained the four
 *                        reconciliation items (old items kept), its
 *                        domainChecks gained the integer-cent 1:1 / separate
 *                        unmatched lists / owner-confirmed duplicates /
 *                        explicit-negative rules alongside the original
 *                        C10–C12 checks, and its boundary says draft worksheet
 *                        only with nothing sent automatically.
 *  9. SOURCE PINS      — receiptStatementMatch.ts imports parseAmountToCents
 *                        and formatCents from ./expenseDedup and NEVER
 *                        references settleExpenseDedupReply (which auto-drops
 *                        repeated lines and rewrites reply totals — exactly
 *                        what this contract forbids). It also never touches
 *                        the network/DB.
 *
 * WHY NO NEW WASM RULE: scripts/test-recipe-checks.ts pins every recipe to
 * exactly 4 rules (3 domain + 1 boundary) and ALL_RULES.length === 32, and the
 * rule codes C01–C24/C30–C37 are a signed-manifest numbering contract. Adding
 * a 5th bookkeeping rule would break that sealed numbering and its tests, so
 * the reconciliation contract lives in the recipe's outputContract/domainChecks
 * (shipped to the job at start) plus these pure unit tests instead.
 *
 * Run: npx tsx scripts/test-sweep-receipt-statement-match.ts
 * (auto-discovered by scripts/run-sweep-tests.mjs inside `npm run test:ci`)
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

import {
  confirmCandidatePair,
  formatMatchTotal,
  matchReceiptsToStatement,
  type MatchResult,
} from "../src/lib/buzzy/receiptStatementMatch";
import { formatCents, parseAmountToCents } from "../src/lib/buzzy/expenseDedup";
import { RECIPES } from "../src/lib/buzzy/recipes";

let failed = 0;
let passed = 0;
const check = (name: string, fn: () => void) => {
  try {
    fn();
    passed++;
    console.log("ok   ", name);
  } catch (e) {
    failed++;
    console.log("FAIL ", name, "—", e instanceof Error ? e.message : String(e));
  }
};

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MODULE_SRC = readFileSync(join(ROOT, "src/lib/buzzy/receiptStatementMatch.ts"), "utf8");

// ── 1. money reuse: the same helpers, integer cents, no float drift ────────
check("parseAmountToCents/formatCents reuse: $2,500.49 / -$12.50 / $0.01 round-trip exactly", () => {
  assert.equal(parseAmountToCents("$2,500.49"), 250049);
  // The shared helper takes the sign after the currency symbol…
  assert.equal(parseAmountToCents("$-12.50"), -1250);
  // …and the matcher normalises statement-style "-$12.50" onto it (pinned below).
  assert.equal(parseAmountToCents("-$12.50"), null);
  assert.equal(parseAmountToCents("$0.01"), 1);
  assert.equal(formatCents(250049), "$2,500.49");
  assert.equal(formatCents(-1250), "-$12.50");
  assert.equal(formatMatchTotal(250049 - 1250 + 1), "$2,488.00");
  const neg = matchReceiptsToStatement([{ ref: "R1", amount: "-$12.50" }], [{ ref: "S1", amount: "$-12.50" }]);
  assert.equal(neg.pairs.length, 1);
  assert.equal(neg.pairs[0].amountCents, -1250);
});

check("matcher accepts amount strings and resolves them to integer cents", () => {
  const r = matchReceiptsToStatement(
    [{ ref: "R1", amount: "$2,500.49" }],
    [{ ref: "S1", amount: "2500.49" }],
  );
  assert.equal(r.pairs.length, 1);
  assert.equal(r.pairs[0].amountCents, 250049);
  assert.equal(r.matchedTotalCents, 250049);
});

check("matcher rejects unparseable / missing amounts instead of guessing", () => {
  assert.throws(() => matchReceiptsToStatement([{ ref: "R1", amount: "about twenty bucks" }], []), /not parseable/);
  assert.throws(() => matchReceiptsToStatement([{ ref: "R1" } as never], []), /neither amountCents nor/);
  assert.throws(() => matchReceiptsToStatement([{ ref: "", amountCents: 100 }], []), /missing a source ref/);
  assert.throws(() => matchReceiptsToStatement([{ ref: "R1", amountCents: 10.5 } as never], []), /integer/);
});

// ── 2. unambiguous 1:1 pairs with BOTH source refs preserved ────────────────
const RECEIPTS = [
  { ref: "R-101", label: "Office Supplies Co", date: "2026-11-03", amount: "$84.20" },
  { ref: "R-102", label: "City Parking", date: "2026-11-05", amount: "$12.00" },
  { ref: "R-103", label: "CloudHost Ltd", date: "2026-11-07", amount: "$2,500.49" },
];
const STATEMENT = [
  { ref: "ST-9001", label: "OFFICE SUPPLIES CO", date: "2026-11-04", amount: "$84.20" },
  { ref: "ST-9002", label: "CLOUDHOST LTD", date: "2026-11-08", amount: "$2,500.49" },
  { ref: "ST-9003", label: "UNKNOWN CHARGE", date: "2026-11-09", amount: "$7.77" },
];

check("unambiguous exact-cent amounts pair 1:1 with both source refs on every item", () => {
  const r = matchReceiptsToStatement(RECEIPTS, STATEMENT);
  assert.equal(r.pairs.length, 2);
  const pair = r.pairs.find((p) => p.receipt.ref === "R-101");
  assert.ok(pair);
  assert.equal(pair.statement.ref, "ST-9001");
  assert.equal(pair.amountCents, 8420);
  assert.equal(pair.receipt.label, "Office Supplies Co");
  assert.equal(pair.receipt.date, "2026-11-03");
  assert.equal(pair.statement.label, "OFFICE SUPPLIES CO");
  assert.equal(pair.statement.date, "2026-11-04");
  const big = r.pairs.find((p) => p.receipt.ref === "R-103");
  assert.ok(big);
  assert.equal(big.statement.ref, "ST-9002");
  assert.equal(big.amountCents, 250049);
});

// ── 3. two separate unmatched lists with exact signed cent totals ───────────
check("unmatched receipts and statement lines stay separate with exact cent totals", () => {
  const r = matchReceiptsToStatement(RECEIPTS, STATEMENT);
  // R-102 $12.00 has no statement line; ST-9003 $7.77 has no receipt.
  assert.deepEqual(r.unmatchedReceipts.map((x) => x.ref), ["R-102"]);
  assert.deepEqual(r.unmatchedStatementLines.map((x) => x.ref), ["ST-9003"]);
  assert.equal(r.unmatchedReceipts[0].label, "City Parking");
  assert.equal(r.unmatchedStatementLines[0].date, "2026-11-09");
  assert.equal(r.unmatchedReceiptTotalCents, 1200);
  assert.equal(r.unmatchedStatementTotalCents, 777);
  // NEVER netted: the two totals stay distinct figures, and the matcher
  // exposes no combined balance anywhere in the result shape (key pin below).
  assert.equal(r.unmatchedReceiptTotalCents + r.unmatchedStatementTotalCents, 1977,
    "the two totals sum arithmetically but are never exposed as one netted figure");
  assert.equal(r.matchedTotalCents, 8420 + 250049);
  assert.equal(Object.keys(r).sort().join(","), [
    "duplicateCandidates", "matchedTotalCents", "pairs",
    "unmatchedReceiptTotalCents", "unmatchedReceipts",
    "unmatchedStatementTotalCents", "unmatchedStatementLines",
  ].sort().join(","));
});

// ── 4. duplicate $25.00 pairs: candidates ONLY ──────────────────────────────
check("two $25.00 receipts vs one $25.00 line surface as ONE candidate, nothing dropped or paired", () => {
  const receipts = [
    { ref: "R-201", label: "Team lunch", date: "2026-11-10", amount: "$25.00" },
    { ref: "R-202", label: "Team lunch", date: "2026-11-17", amount: "$25.00" },
    { ref: "R-203", label: "Postage", date: "2026-11-11", amount: "$6.40" },
  ];
  const statement = [
    { ref: "ST-9100", label: "TEAM LUNCH", date: "2026-11-10", amount: "$25.00" },
  ];
  const r = matchReceiptsToStatement(receipts, statement);
  assert.equal(r.pairs.length, 0, "an ambiguous group is never auto-paired");
  assert.equal(r.duplicateCandidates.length, 1);
  const c = r.duplicateCandidates[0];
  assert.equal(c.amountCents, 2500);
  assert.equal(c.reason, "ambiguous-exact-amount");
  assert.deepEqual(c.receipts.map((x) => x.ref), ["R-201", "R-202"], "both receipts kept as candidates");
  assert.deepEqual(c.statementLines.map((x) => x.ref), ["ST-9100"]);
  // Nothing dropped: R-203 is genuinely unmatched; the candidate items are
  // NEITHER matched NOR unmatched, so they stay out of the unmatched totals.
  assert.deepEqual(r.unmatchedReceipts.map((x) => x.ref), ["R-203"]);
  assert.equal(r.unmatchedReceiptTotalCents, 640);
  assert.deepEqual(r.unmatchedStatementLines, []);
  assert.equal(r.unmatchedStatementTotalCents, 0);
  // Every candidate item still carries its full source ref.
  assert.equal(c.receipts[1].label, "Team lunch");
  assert.equal(c.receipts[1].date, "2026-11-17");
  assert.equal(c.statementLines[0].label, "TEAM LUNCH");
});

check("2×2 same-amount groups are ambiguous too (1 receipt vs 2 lines, and 2 vs 2)", () => {
  const r1 = matchReceiptsToStatement(
    [{ ref: "R-1", amountCents: 5000 }],
    [{ ref: "S-1", amountCents: 5000 }, { ref: "S-2", amountCents: 5000 }],
  );
  assert.equal(r1.pairs.length, 0);
  assert.equal(r1.duplicateCandidates.length, 1);
  assert.equal(r1.duplicateCandidates[0].statementLines.length, 2);

  const r2 = matchReceiptsToStatement(
    [{ ref: "R-1", amountCents: -5000 }, { ref: "R-2", amountCents: -5000 }],
    [{ ref: "S-1", amountCents: -5000 }, { ref: "S-2", amountCents: -5000 }],
  );
  assert.equal(r2.pairs.length, 0);
  assert.equal(r2.duplicateCandidates.length, 1);
  assert.equal(r2.duplicateCandidates[0].amountCents, -5000);
});

// ── 5. multi-cent precision: no fuzzy matching, ever ────────────────────────
check("$19.99 never matches $20.00 — both stay in their own unmatched lists", () => {
  const r = matchReceiptsToStatement(
    [{ ref: "R-301", label: "Subscription", amount: "$19.99" }],
    [{ ref: "ST-9200", label: "Subscription", amount: "$20.00" }],
  );
  assert.equal(r.pairs.length, 0);
  assert.equal(r.duplicateCandidates.length, 0);
  assert.deepEqual(r.unmatchedReceipts.map((x) => x.ref), ["R-301"]);
  assert.deepEqual(r.unmatchedStatementLines.map((x) => x.ref), ["ST-9200"]);
  assert.equal(r.unmatchedReceiptTotalCents, 1999);
  assert.equal(r.unmatchedStatementTotalCents, 2000);
});

check("$0.01 and $2,500.49 reconcile at cent precision", () => {
  const r = matchReceiptsToStatement(
    [
      { ref: "R-401", amount: "$0.01" },
      { ref: "R-402", amount: "$2,500.49" },
    ],
    [
      { ref: "ST-9300", amount: "$0.01" },
      { ref: "ST-9301", amount: "$2,500.49" },
    ],
  );
  assert.equal(r.pairs.length, 2);
  assert.equal(r.matchedTotalCents, 1 + 250049);
  assert.equal(formatMatchTotal(r.matchedTotalCents), "$2,500.50");
});

// ── 6. negative / refund lines handled explicitly ───────────────────────────
check("a −$12.50 refund pairs only with −$12.50, never with +$12.50", () => {
  const r = matchReceiptsToStatement(
    [{ ref: "R-501", label: "Refund", amount: "-$12.50" }],
    [
      { ref: "ST-9400", label: "Charge", amount: "$12.50" },
      { ref: "ST-9401", label: "Refund credit", amount: "-$12.50" },
    ],
  );
  assert.equal(r.pairs.length, 1);
  assert.equal(r.pairs[0].receipt.ref, "R-501");
  assert.equal(r.pairs[0].statement.ref, "ST-9401");
  assert.equal(r.pairs[0].amountCents, -1250);
  assert.equal(r.matchedTotalCents, -1250);
  assert.deepEqual(r.unmatchedStatementLines.map((x) => x.ref), ["ST-9400"]);
  assert.equal(r.unmatchedStatementTotalCents, 1250);
});

// ── 7. owner-confirmation flow for a candidate pair ─────────────────────────
check("confirmCandidatePair records ONE confirmed pair and re-resolves the rest", () => {
  const receipts = [
    { ref: "R-201", label: "Team lunch", date: "2026-11-10", amountCents: 2500 },
    { ref: "R-202", label: "Team lunch", date: "2026-11-17", amountCents: 2500 },
    { ref: "R-203", label: "Postage", amountCents: 640 },
  ];
  const statement = [
    { ref: "ST-9100", label: "TEAM LUNCH", amountCents: 2500 },
    { ref: "ST-9101", label: "TEAM LUNCH", amountCents: 2500 },
  ];
  let r: MatchResult = matchReceiptsToStatement(receipts, statement);
  assert.equal(r.pairs.length, 0);
  assert.equal(r.duplicateCandidates.length, 1);

  // Owner confirms R-201 (2026-11-10) ↔ ST-9100 — the dates/labels match.
  r = confirmCandidatePair(r, 0, "R-201", "ST-9100");
  assert.equal(r.pairs.length, 2,
    "the confirmed pair, plus the remainder (R-202 ↔ ST-9101) which shrank to a unique 1×1 and re-resolved");
  assert.equal(r.pairs[0].receipt.ref, "R-201");
  assert.equal(r.pairs[0].statement.ref, "ST-9100");
  assert.equal(r.pairs[0].amountCents, 2500);
  assert.equal(r.pairs[1].receipt.ref, "R-202");
  assert.equal(r.pairs[1].statement.ref, "ST-9101");
  // Nothing was guessed before confirmation: the fresh result still holds the group.
  assert.equal(r.duplicateCandidates.length, 0);
  assert.deepEqual(r.unmatchedReceipts.map((x) => x.ref), ["R-203"]);
  assert.equal(r.unmatchedReceiptTotalCents, 640);
  assert.equal(r.matchedTotalCents, 5000);

  // The input result was NOT mutated (pure function).
  const fresh = matchReceiptsToStatement(receipts, statement);
  assert.equal(fresh.pairs.length, 0);
  assert.equal(fresh.duplicateCandidates.length, 1);
});

check("confirmCandidatePair refuses refs that are not inside the candidate", () => {
  const r = matchReceiptsToStatement(
    [{ ref: "R-1", amountCents: 2500 }, { ref: "R-2", amountCents: 2500 }],
    [{ ref: "ST-1", amountCents: 2500 }],
  );
  assert.throws(() => confirmCandidatePair(r, 0, "R-NOPE", "ST-1"), /not both inside candidate/);
  assert.throws(() => confirmCandidatePair(r, 9, "R-1", "ST-1"), /no duplicate candidate/);
});

// ── 7b. duplicate refs and unsafe-integer amounts: hard rejection (#20965 item 7) ──
check("duplicate receipt refs are rejected upfront with the refs named — no partial result, no silent drop", () => {
  // The exact buzzygrok #20965 case: two $10 receipts BOTH carrying ref "r1"
  // (Coffee and Parking) against two $10 statement lines. Under the old
  // behaviour, confirming r1/s1 dropped the Parking receipt from every list
  // and total. Now the match refuses before any pairing can happen.
  const receipts = [
    { ref: "r1", label: "Coffee", amountCents: 1000 },
    { ref: "r1", label: "Parking", amountCents: 1000 },
  ];
  const statement = [
    { ref: "s1", label: "COFFEE SHOP", amountCents: 1000 },
    { ref: "s2", label: "CITY PARKING", amountCents: 1000 },
  ];
  let threw: Error | null = null;
  try {
    matchReceiptsToStatement(receipts, statement);
  } catch (e) {
    threw = e as Error;
  }
  assert.ok(threw instanceof Error, "duplicate refs must throw, never return a partial result");
  const msg = (threw as Error).message;
  assert.match(msg, /duplicate source ref/);
  assert.match(msg, /"r1"/, "the error names the duplicated ref");
  assert.match(msg, /receipts side/, "the error names the side");
  // No candidate/pair/unmatched list can exist to lose data from — the throw
  // IS the contract: every input item is either reconciled or rejected loudly.
});

check("duplicate statement-side refs are rejected too, and unique refs preserve every item", () => {
  assert.throws(
    () => matchReceiptsToStatement(
      [{ ref: "R1", amountCents: 1000 }, { ref: "R2", amountCents: 1000 }],
      [{ ref: "s1", amountCents: 1000 }, { ref: "s1", amountCents: 1000 }],
    ),
    /duplicate source ref.*statement lines.*"s1"/s,
  );
  // With unique refs the same 2-vs-2 group is preserved exactly: all 4 items
  // surface in ONE candidate, nothing dropped, totals untouched.
  const r = matchReceiptsToStatement(
    [{ ref: "R1", label: "Coffee", amountCents: 1000 }, { ref: "R2", label: "Parking", amountCents: 1000 }],
    [{ ref: "s1", label: "COFFEE SHOP", amountCents: 1000 }, { ref: "s2", label: "CITY PARKING", amountCents: 1000 }],
  );
  assert.equal(r.pairs.length, 0);
  assert.equal(r.duplicateCandidates.length, 1);
  assert.deepEqual(r.duplicateCandidates[0].receipts.map((x) => x.ref), ["R1", "R2"]);
  assert.deepEqual(r.duplicateCandidates[0].statementLines.map((x) => x.ref), ["s1", "s2"]);
  assert.deepEqual(r.unmatchedReceipts, []);
  assert.deepEqual(r.unmatchedStatementLines, []);
});

check("empty/blank refs can never alias items — each is rejected as missing", () => {
  assert.throws(() => matchReceiptsToStatement([{ ref: "", amountCents: 100 }], []), /missing a source ref/);
  assert.throws(() => matchReceiptsToStatement([{ ref: "   ", amountCents: 100 }], []), /missing a source ref/);
  assert.throws(() => matchReceiptsToStatement([], [{ ref: "", amountCents: 100 }]), /missing a source ref/);
});

check("confirmCandidatePair refuses ambiguous duplicate refs — confirming r1/s1 cannot drop Coffee or Parking", () => {
  // Defence in depth: even a hand-built MatchResult carrying duplicate refs
  // inside a candidate cannot be confirmed by the ambiguous ref.
  const crafted: MatchResult = {
    pairs: [],
    unmatchedReceipts: [],
    unmatchedStatementLines: [],
    duplicateCandidates: [{
      amountCents: 1000,
      reason: "ambiguous-exact-amount",
      receipts: [
        { ref: "r1", label: "Coffee", amountCents: 1000 },
        { ref: "r1", label: "Parking", amountCents: 1000 },
      ],
      statementLines: [
        { ref: "s1", amountCents: 1000 },
        { ref: "s2", amountCents: 1000 },
      ],
    }],
    matchedTotalCents: 0,
    unmatchedReceiptTotalCents: 0,
    unmatchedStatementTotalCents: 0,
  };
  assert.throws(() => confirmCandidatePair(crafted, 0, "r1", "s1"), /"r1" are not unique inside candidate/s);
  // And on a legitimately produced result, confirmation preserves every item.
  let r = matchReceiptsToStatement(
    [{ ref: "R1", label: "Coffee", amountCents: 1000 }, { ref: "R2", label: "Parking", amountCents: 1000 }],
    [{ ref: "s1", amountCents: 1000 }, { ref: "s2", amountCents: 1000 }],
  );
  r = confirmCandidatePair(r, 0, "R1", "s1");
  assert.equal(r.pairs.length, 2, "confirmed pair plus the unlocked R2↔s2 — all 4 items accounted for");
  assert.equal(r.matchedTotalCents, 2000);
  assert.deepEqual(r.unmatchedReceipts, []);
  assert.deepEqual(r.unmatchedStatementLines, []);
  assert.deepEqual(r.duplicateCandidates, []);
});

check("unsafe-integer amount strings and non-safe-integer amountCents are rejected", () => {
  // parseAmountToCents parses unbounded digit runs, so an overflowing string
  // yields a non-safe-integer float — the matcher must refuse it, like it
  // already refuses non-integer numeric amountCents.
  const huge = "$99999999999999999.99";
  const parsed = parseAmountToCents(huge);
  assert.notEqual(parsed, null, "precondition: the shared parser accepts the digits");
  assert.equal(Number.isSafeInteger(parsed as number), false, "precondition: …but the cents are not safe");
  assert.throws(
    () => matchReceiptsToStatement([{ ref: "R1", amount: huge }], []),
    /does not resolve to a safe integer number of cents/,
  );
  assert.throws(
    () => matchReceiptsToStatement([], [{ ref: "S1", amount: huge }]),
    /does not resolve to a safe integer number of cents/,
  );
  // Sub-cent precision never parses at all (shared regex allows ≤2 decimals).
  assert.equal(parseAmountToCents("$10.005"), null);
  assert.throws(
    () => matchReceiptsToStatement([{ ref: "R1", amount: "$10.005" }], []),
    /not parseable/,
  );
  // Numeric path: past 2^53−1 and fractional cents are both refused.
  assert.throws(
    () => matchReceiptsToStatement([{ ref: "R1", amountCents: Number.MAX_SAFE_INTEGER + 2 }], []),
    /safe integer number of cents/,
  );
  assert.throws(
    () => matchReceiptsToStatement([{ ref: "R1", amountCents: 10.5 }], []),
    /safe integer number of cents/,
  );
  // Non-finite values cannot sneak through either.
  assert.throws(() => matchReceiptsToStatement([{ ref: "R1", amountCents: NaN }], []), /safe integer number of cents/);
  assert.throws(() => matchReceiptsToStatement([{ ref: "R1", amountCents: Infinity }], []), /safe integer number of cents/);
});

// ── 8. recipe contract assertions ───────────────────────────────────────────
check("bookkeeping-prep keeps playbook/tools and gains the reconciliation contract", () => {
  const rec = RECIPES.find((x) => x.id === "bookkeeping-prep");
  assert.ok(rec, "recipe present");
  assert.equal(rec.playbook, "invoice", "playbook stays invoice");
  assert.deepEqual(rec.tools, ["calculator", "render_sheet"], "existing tools unchanged");

  for (const kept of ["categorised worksheet", "reconciliation line", "missing-items checklist", "open questions"]) {
    assert.ok(rec.outputContract.includes(kept), `outputContract keeps "${kept}"`);
  }
  const contract = rec.outputContract.join("\n");
  assert.match(contract, /1:1 receipt↔statement matched pairs/);
  assert.match(contract, /BOTH source refs/);
  assert.match(contract, /unmatched receipts list/);
  assert.match(contract, /unmatched statement lines list/);
  assert.match(contract, /duplicate\/near-match candidates surfaced for owner confirmation/);
  assert.match(contract, /never auto-paired and never auto-dropped/);

  const checks = rec.domainChecks.join("\n");
  // Existing C10–C12-aligned checks kept, first three entries unchanged.
  assert.deepEqual(rec.domainChecks.slice(0, 3), [
    "totals computed and reconciled to the supplied source",
    "uncategorised items counted, not guessed",
    "no tax treatment asserted",
  ]);
  assert.match(checks, /exact integer cents/);
  assert.match(checks, /\$19\.99 never matches \$20\.00/);
  assert.match(checks, /two separate lists with separate exact cent totals/);
  assert.match(checks, /owner confirms one by one/);
  assert.match(checks, /negative amount pairs only with an exactly equal negative amount/);

  assert.match(rec.checklist.success, /exact integer cents/);
  assert.match(rec.checklist.success, /1:1 with both source refs/);
  assert.match(rec.boundary, /Draft worksheet only/);
  assert.match(rec.boundary, /nothing is sent to a bookkeeper or anyone else automatically/);
  // Boundary regex unchanged — the tax-claim fence is untouched.
  assert.equal(rec.forbiddenClaims.length, 1);
  assert.ok(rec.forbiddenClaims[0].test("These expenses are tax deductible"));
});

// ── 9. source pins ──────────────────────────────────────────────────────────
check("SOURCE PIN: receiptStatementMatch.ts never references settleExpenseDedupReply", () => {
  assert.equal(MODULE_SRC.includes("settleExpenseDedupReply"), false,
    "the auto-dropping reply settler must never be referenced from the matcher");
});

check("SOURCE PIN: the matcher imports the money helpers from ./expenseDedup only", () => {
  assert.match(MODULE_SRC, /import \{ formatCents, parseAmountToCents \} from "\.\/expenseDedup";/);
});

check("SOURCE PIN: the matcher is pure — no fetch, DB, network, or mail imports", () => {
  const imports = [...MODULE_SRC.matchAll(/from "([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(imports, ["./expenseDedup"], "the ONLY import is ./expenseDedup");
  for (const forbidden of ["fetch(", "net.connect", "Database", "prisma", "BZ_MAIL", "nodemailer", "process.env"]) {
    assert.equal(MODULE_SRC.includes(forbidden), false, `module must not contain ${forbidden}`);
  }
});

check("determinism: identical inputs produce deep-equal results, twice", () => {
  const a = matchReceiptsToStatement(RECEIPTS, STATEMENT);
  const b = matchReceiptsToStatement(RECEIPTS, STATEMENT);
  assert.deepEqual(a, b);
});

console.log(`\nreceipt-statement match: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);