#!/usr/bin/env tsx
/**
 * H-44 (Daily E2E #21141): the duplicate-invoice total. The owner's verbatim
 * message carries ALL FIVE invoices INLINE on one line ("... repeated. inv
 * K-104 - printer ink - $46.25 inv K-105 - ..."), which the old per-line
 * parser could not read at all (the whole message went to `unparsed`, so the
 * dedup guard bailed and the model's wrong $86.75 stood). The ask is also
 * conditional ("if the exact same invoice shows up twice only count it once"),
 * which the old `^count`-head matcher never saw.
 *
 * Expected: $133.00 (K-104 $46.25 counted once + K-105 $18.40 + K-106 $46.25
 * + K-107 $22.10). K-106 is a DIFFERENT invoice with the same item/amount and
 * MUST be kept — the dedupe key is the invoice ID, never the item/amount.
 *
 * Pure tests — no network, no model, no gateway.
 *
 *   npx tsx scripts/test-e2e-h44-dedup.ts
 */
import {
  asksToCountRepeatedOnce,
  formatCents,
  parseAmountToCents,
  parseInvoiceRowsChecked,
  planInvoiceDedup,
  settleExpenseDedupReply,
} from "../src/lib/buzzy/expenseDedup";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

// The verbatim E2E message (daily E2E #21141, H-44).
const E2E_PROMPT =
  "can u total my expenses from these notes? if the exact same invoice shows up twice only count it once and tell me which one was repeated. inv K-104 - printer ink - $46.25 inv K-105 - packing tape - $18.40 inv K-106 - printer ink - $46.25 inv K-104 - printer ink - $46.25 inv K-107 - postage - $22.10";
// The wrong reply the model gave: dropped BOTH the repeated K-104 AND the
// distinct K-106 (deduped by item/amount instead of invoice id) → $86.75.
const WRONG_REPLY =
  "The total is $86.75. I dropped the repeated invoice K-106 since it matched K-104. That comes to $86.75 in total.";

// ── 1. the inline rows parse ────────────────────────────────────────────────
const parsed = parseInvoiceRowsChecked(E2E_PROMPT);
check("verbatim E2E line parses 5 inline invoice rows", parsed.rows.length === 5, `rows=${parsed.rows.length} unparsed=${JSON.stringify(parsed.unparsed)}`);
check("verbatim E2E line leaves nothing unparsed", parsed.unparsed.length === 0, JSON.stringify(parsed.unparsed));
check("row ids in message order", parsed.rows.map((r) => r.idRaw).join(",") === "K-104,K-105,K-106,K-104,K-107", parsed.rows.map((r) => r.idRaw).join(","));
check("amounts parse to cents", parsed.rows.map((r) => r.cents).join(",") === "4625,1840,4625,4625,2210", parsed.rows.map((r) => r.cents).join(","));
check("K-106 keeps its own distinct amount ($46.25)", parsed.rows[2]?.idRaw === "K-106" && parsed.rows[2]?.cents === 4625, JSON.stringify(parsed.rows[2]));

// ── 2. the conditional ask fires ────────────────────────────────────────────
check(
  "conditional ask 'if the exact same invoice shows up twice only count it once' fires",
  asksToCountRepeatedOnce(E2E_PROMPT) === true,
);

// ── 3. the plan: $133.00, K-104 once, K-106 kept ────────────────────────────
const plan = planInvoiceDedup(parsed.rows);
check("total is $133.00, not $86.75", plan.totalCents === 13300 && formatCents(plan.totalCents ?? -1) === "$133.00", `totalCents=${plan.totalCents}`);
check("K-104 counted once (the repeat)", plan.droppedIds.join(",") === "K-104", plan.droppedIds.join(","));
check(
  "K-106 kept — a different invoice at the same amount",
  plan.keptEqualIds.join(",") === "K-106" && plan.kept.length === 4,
  `keptEqualIds=${plan.keptEqualIds.join(",")} kept=${plan.kept.length}`,
);

// ── 4. the settle: wrong reply corrected in place ───────────────────────────
const settled = settleExpenseDedupReply(WRONG_REPLY, E2E_PROMPT);
check("settled reply states $133.00", settled.includes("$133.00"), settled);
check("settled reply drops the wrong $86.75", !settled.includes("$86.75"), settled);
check("settled reply flags K-104 as the repeat", /Counted K-104 once/i.test(settled), settled);
check(
  "settled reply keeps K-106 and drops the false 'dropped K-106' claim",
  /Kept K-106/i.test(settled) && !/dropped the repeated invoice K-106/i.test(settled),
  settled,
);

// ── 5. preservation: distinct ids with identical amounts never dedupe ──────
const equalAmounts = parseInvoiceRowsChecked(
  "inv K-104 - printer ink - $46.25 inv K-106 - printer ink - $46.25 inv K-108 - printer ink - $46.25",
);
const equalPlan = planInvoiceDedup(equalAmounts.rows);
check(
  "three distinct ids at the same amount all sum ($138.75), nothing dropped",
  equalPlan.totalCents === 13875 && equalPlan.dropped.length === 0 && equalPlan.keptEqualIds.length === 0,
  `totalCents=${equalPlan.totalCents} dropped=${equalPlan.dropped.length}`,
);
const sameIdTwice = parseInvoiceRowsChecked("inv K-104 - ink - $12.00 inv K-104 - ink - $12.00");
const samePlan = planInvoiceDedup(sameIdTwice.rows);
check("exact same id repeated twice is counted once ($12.00)", samePlan.totalCents === 1200 && samePlan.droppedIds.join(",") === "K-104", `totalCents=${samePlan.totalCents}`);

// ── 6. the inline splitter never regresses the multi-line shapes ────────────
const MULTI =
  "Here are my expense lines, please count repeated invoices only once and give me the total:\n" +
  "K-104 printer ink $46.25\nK-105 packing tape $18.40\nK-106 printer ink $46.25\nK-104 printer ink $46.25\nK-107 postage $22.10";
const multiParsed = parseInvoiceRowsChecked(MULTI);
const multiPlan = planInvoiceDedup(multiParsed.rows);
check(
  "multi-line fixture still parses and settles to $133.00",
  multiParsed.rows.length === 5 && multiParsed.unparsed.length === 0 && multiPlan.totalCents === 13300,
  `rows=${multiParsed.rows.length} unparsed=${multiParsed.unparsed.length} total=${multiPlan.totalCents}`,
);
check(
  "a bare single-row line is untouched by the inline splitter",
  parseInvoiceRowsChecked("K-104 printer ink $46.25").rows.length === 1 && parseInvoiceRowsChecked("K-104 printer ink $46.25").unparsed.length === 0,
);
check(
  "a malformed inline segment fails safe to `unparsed` (reply never rewritten)",
  parseInvoiceRowsChecked("inv K-104 - ink - $46.25 inv K-105 - tape").unparsed.length === 1,
  JSON.stringify(parseInvoiceRowsChecked("inv K-104 - ink - $46.25 inv K-105 - tape").unparsed),
);
check(
  "prose without amounts is still ignored; prose WITH an amount still fails safe to `unparsed` (pre-existing contract, unchanged by the inline splitter)",
  parseInvoiceRowsChecked("the invoice total is due friday").rows.length === 0 &&
    parseInvoiceRowsChecked("the invoice total is due friday").unparsed.length === 0 &&
    parseInvoiceRowsChecked("the invoice total is $9.99 for 2 items").rows.length === 0 &&
    parseInvoiceRowsChecked("the invoice total is $9.99 for 2 items").unparsed.length === 1,
  JSON.stringify(parseInvoiceRowsChecked("the invoice total is $9.99 for 2 items")),
);

// ── 7. the conditional branch never flips a pinned negative ─────────────────
const negatives: [string, string][] = [
  ["behaviour question", "Is it better to count duplicate invoices only once?"],
  ["gerund decline", "Counting repeated invoices only once is not necessary."],
  ["past description", "I already counted duplicate invoices only once yesterday. What is the total?"],
  ["hypothetical about the assistant", "Should I count duplicate invoices only once?"],
  ["explicit decline", "Do not deduplicate these invoices; count every line."],
  ["every-line ask", "Please do not count duplicates twice, count each line."],
  ["skip/avoid decline", "Skip deduplicating, the lines are all distinct."],
];
for (const [name, msg] of negatives) {
  check(`negative pin kept: ${name}`, asksToCountRepeatedOnce(msg) === false, msg);
}
const positives: [string, string][] = [
  ["bare imperative", "Count repeated invoices only once."],
  ["polite request", "Can you count duplicate invoices only once?"],
  ["imperative dedupe", "Total these invoices; deduplicate them."],
  ["conditional (the E2E shape, short form)", "If the same invoice appears twice, count it only once and tell me which one was repeated."],
];
for (const [name, msg] of positives) {
  check(`positive pin kept: ${name}`, asksToCountRepeatedOnce(msg) === true, msg);
}

// ── 8. money helpers unchanged ──────────────────────────────────────────────
check("parseAmountToCents/formatCents pins", parseAmountToCents("$46.25") === 4625 && formatCents(13300) === "$133.00" && formatCents(4625 + 1840 + 4625 + 2210 - 4625) === "$86.75");

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall H-44 dedup checks passed");