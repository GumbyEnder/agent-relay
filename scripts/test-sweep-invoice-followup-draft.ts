#!/usr/bin/env tsx
/**
 * #21048 item 3 (live #1003 invoice follow-up bug) — pinned end to end.
 *
 * The live failure (production /buzzy/talk @390px, after #1003 landed): the
 * owner starts a NEW conversation and sends turn 1 — an under-specified
 * invoice ask. BeeZilla asks for the missing facts (client / job / amount).
 * The owner replies turn 2 with EVERY fact and a delivery prohibition:
 *
 *   turn 1: "hey can you send an invoice to the client for the job we
 *            finished last week"
 *   turn 2: "The client is Acme Corp. I did kitchen plumbing repairs for
 *            them for $1,200. Please write a draft invoice here only; do
 *            not send anything."
 *
 *   ACTUAL: the generic interview opener "What problem are you trying to
 *   solve?" appeared (plus a suggestion / "Just go for it" chooser), instead
 *   of a draft invoice for Acme Corp, kitchen plumbing repairs, $1,200.
 *
 * ROOT CAUSE (two halves):
 *   1. ROUTING — the follow-up answer was read COLD by the ask-or-go ladder.
 *      It sizes as large multi-part work ("several parts", "1 open word") and
 *      the verdict is ask → the one-mode quick path returned the generic
 *      interview opener before any draft could be written. The invoice guard
 *      correctly let turn 2 pass (its negation exclusion fires on "do not
 *      send"), but nothing recognised turn 2 as the ANSWER to the guard's own
 *      missing-facts ask from turn 1.
 *   2. CLIENT NAMING — `namesClientIn` only saw to/for/bill-to phrasings, so
 *      the discovery answer "The client is Acme Corp" (copula / label form)
 *      did not count as naming a client.
 *
 * THE FIX, pinned here end to end:
 *   - `isInvoiceMissingFactsAsk` recognises the guard's own ask in history
 *     (matched on the invariant fragments the ask is built from — one
 *     definition, no sentence hardcoded), and `invoiceFollowUpMissing` reads
 *     the next owner turn as that ask's ANSWER: facts still missing → the same
 *     targeted ask; every fact present → the turn goes and the draft is
 *     written. A turn that is not an answer (predicate returns null) keeps the
 *     ordinary ladder.
 *   - `namesClientIn` now counts the copula / label form ("The client is
 *     Acme Corp", "client: Acme Corp"); a generic word or placeholder still
 *     carries no identity.
 *   - The #20926 stop-scope exclusions are NOT weakened: a how-to, a
 *     show-only / retrieval turn, a template ask, and a negation with no
 *     affirmative clause left all keep the ordinary ladder.
 *
 * Everything runs hermetically: a local node:http stand-in gateway on
 * 127.0.0.1 is the only LLM endpoint, globalThis.fetch is stubbed (Brave is
 * answered synthetically; every other external URL is blocked and recorded),
 * dns.lookup is stubbed, and DATABASE_URL is deleted so the turn runs on the
 * in-memory PGlite fallback. No network, no spend.
 *
 * Run: npx tsx scripts/test-sweep-invoice-followup-draft.ts
 */
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";

// ── hermetic wiring ─────────────────────────────────────────────────────────
const dnsPromises = createRequire(import.meta.url)("node:dns/promises") as { lookup: unknown };
dnsPromises.lookup = async () => [{ address: "104.18.32.47", family: 4 }];
syncBuiltinESMExports();

delete process.env.DATABASE_URL;
process.env.BZ_BRAVE_KEY = "sweep-c…older";

// ── the pure helpers under test ─────────────────────────────────────────────
// The two NEW helpers are imported defensively so the suite still runs (and
// fails cleanly, not crashes) when the fix is stashed for the pre-fix red run.
const ig = await import("../src/lib/buzzy/invoiceGuard");
const underSpecifiedInvoiceMissing = ig.underSpecifiedInvoiceMissing;
const invoiceMissingQuestion = ig.invoiceMissingQuestion;
const isInvoiceMissingFactsAsk = (ig as Record<string, unknown>).isInvoiceMissingFactsAsk as
  | ((s: string) => boolean)
  | undefined;
const invoiceFollowUpMissing = (ig as Record<string, unknown>).invoiceFollowUpMissing as
  | ((s: string, c?: { priorText?: string; priorTurns?: ReadonlyArray<string> }) => string[] | null)
  | undefined;
const isInvoiceCancelOrRefusal = (ig as Record<string, unknown>).isInvoiceCancelOrRefusal as
  | ((s: string) => boolean)
  | undefined;

let failures = 0;
function check(ok: unknown, what: string) {
  try {
    assert.ok(ok, what);
    console.log("  ok   " + what);
  } catch (e: any) {
    failures += 1;
    console.log("  FAIL " + what + " — " + e.message);
  }
}

const TURN1 = "hey can you send an invoice to the client for the job we finished last week";
const TURN2 =
  "The client is Acme Corp. I did kitchen plumbing repairs for them for $1,200. " +
  "Please write a draft invoice here only; do not send anything.";
const TURN2_NO_AMOUNT = "The client is Acme Corp. I did kitchen plumbing repairs for them.";
// A delivery prohibition alongside an affirmative creation clause is an ANSWER,
// not a negated topic change — the prohibition scopes sending, not the writing.
const TURN2_DRAFT_ONLY =
  "Just draft it for Acme Corp — kitchen plumbing, $1,200 — and do not send or email anything.";

// #21228 item 3 (PR #1035 round 2) — the three verbatim follow-up answers from
// the review, each after turn 1: a deposit against a total; a corrected amount;
// a client name longer than three words.
const DEFECT_DEPOSIT =
  "The client is Acme Corp. I did kitchen plumbing repairs for them. They already paid a $200 deposit; the total is $1,200.";
const DEFECT_CORRECTION =
  "The client is Acme Corp. I did kitchen plumbing repairs. It was $1,200, correction, it was $1,500.";
const DEFECT_LONG_CLIENT =
  "The client is Acme Building Supply Company. I did kitchen plumbing repairs for them for $1,200.";

// #21264 item 3 (PR #1035 round 3) — the verbatim reviewer defect strings,
// each after the round-3 prefix: an UNPAID deposit, a REQUESTED deposit, a
// deposit-targeted correction, and the "rather than" comparison.
const R3_PREFIX = "The client is Acme Corp. I did kitchen plumbing repairs for them.";
const DEFECT_UNPAID_DEPOSIT =
  R3_PREFIX + " They haven't paid the $200 deposit; the total is $1,200.";
const DEFECT_INCLUDE_DEPOSIT =
  R3_PREFIX + " Please include a $200 deposit; the total is $1,200.";
const DEFECT_DEPOSIT_CORRECTION =
  R3_PREFIX + " They paid $200 deposit. The total is $1,200. Correction, the deposit was $300.";
const DEFECT_RATHER_THAN =
  R3_PREFIX + " It was $1,500 rather than $1,200.";

// #21289 item 3 (PR #1035 round 4) — the verbatim reviewer defect strings,
// each after the round-4 prefix: FUTURE/UNPAID deposit phrasings that must
// never deduct; a `, not` negated alternate total against a paid deposit; a
// paid deposit stated in a FOLLOWING `;` clause against a `rather than`
// total; and a TOTAL-targeted correction after an already-paid deposit.
const R4_PREFIX = "The client is Acme Corp. I did kitchen plumbing repairs for them. ";
const DEFECT_FUTURE_WILL_PAY = R4_PREFIX + "They will pay a $200 deposit; the total is $1,200.";
const DEFECT_FUTURE_GOING_TO_PAY = R4_PREFIX + "They are going to pay a $200 deposit; the total is $1,200.";
const DEFECT_FUTURE_STILL_NEED = R4_PREFIX + "They still need to pay a $200 deposit; the total is $1,200.";
const DEFECT_NOT_ALTERNATE = R4_PREFIX + "They paid $200 deposit; the total is $1,200, not $1,500.";
const DEFECT_RATHER_THEN_DEPOSIT = R4_PREFIX + "The total is $1,500 rather than $1,200; they paid a $200 deposit.";
const DEFECT_CORRECTION_AFTER_DEPOSIT =
  R4_PREFIX + "They paid $200 deposit; the total is $1,200. Correction, the total is $1,500.";
const DEFECT_UNRESOLVED_TOTALS = R4_PREFIX + "The total is $1,200. The total is $1,500.";

// #21299 item 3 (PR #1035 round 5) — the five verbatim reviewer defect strings
// plus the discount variant: unmodeled CREDIT/DISCOUNT adjustments must yield
// NO deterministic draft (null facts); a PAID-deposit correction targets the
// DEPOSIT and keeps it paid; SEQUENTIAL corrections apply in order; multiple
// PAID deposits sum; and an amount-only correction must NOT convert an UNPAID
// deposit into a paid one.
const DEFECT_CREDIT = R4_PREFIX + "The total is $1,200, not $1,500; please deduct the $300 credit.";
const DEFECT_DISCOUNT = R4_PREFIX + "The total is $1,200, not $1,500; give them a $100 discount.";
const DEFECT_CREDIT_SIMPLE = R4_PREFIX + "The total is $1,200; please deduct a $300 credit.";
const DEFECT_DISCOUNT_SIMPLE = R4_PREFIX + "The total is $1,200; give them a $100 discount.";
const DEFECT_PAID_DEPOSIT_CORRECTION =
  R4_PREFIX + "They paid a $200 deposit; the total is $1,200. Correction, they paid a $300 deposit.";
const DEFECT_SEQUENTIAL_CORRECTIONS =
  R4_PREFIX +
  "They paid a $200 deposit; the total is $1,200. Correction, the deposit was $300. Correction, the total is $1,500.";
const DEFECT_MULTI_DEPOSIT =
  R4_PREFIX + "They paid a $200 deposit and a $100 deposit; the total is $1,500 rather than $1,200.";
const DEFECT_UNPAID_DEPOSIT_AMOUNT_CORRECTION =
  R4_PREFIX + "They haven't paid the $200 deposit; the total is $1,200. Correction, the deposit is $300.";
const DEFECT_STRAY_FEE = R4_PREFIX + "The parts cost $400. Correction, the total is $1,500.";

// #21320 (PR #1035 round 6) — the eight verbatim reviewer defect strings plus
// the mixed-currency / fee / tax / retraction variants. Structural directive:
// a deterministic invoice is limited to RECOGNIZED invoice clauses — one
// currency, clear totals, deposits clearly paid or unpaid for THIS customer.
// Any unrecognized monetary clause (another customer's money, debt/fee/cost,
// a foreign currency) or unaccounted amount yields NO deterministic draft.
const DEFECT_OTHER_CUSTOMER_DEPOSIT =
  R4_PREFIX + "They paid a $200 deposit; the total is $1,200; another customer paid a $300 deposit.";
const DEFECT_REJECTED_DEPOSIT_ALT =
  R4_PREFIX + "The total is $1,200. They paid $200, not $300, as a deposit.";
const DEFECT_EURO_DEPOSIT = R4_PREFIX + "The total is $1,200. They paid a €200 deposit.";
const DEFECT_POUND_TOTAL = R4_PREFIX + "The total is £300, not $1,200.";
const DEFECT_EUR_WORD_DEPOSIT = R4_PREFIX + "The total is $1,200. They paid 200 EUR as a deposit.";
const DEFECT_LABEL_DEPOSIT = R4_PREFIX + "The total is $1,200. Deposit: $200 paid.";
const DEFECT_EQUAL_DEPOSITS =
  R4_PREFIX + "The total is $1,200. They paid a $100 deposit yesterday and another $100 deposit today.";
const DEFECT_RETRACTED_DEPOSIT =
  R4_PREFIX + "The total is $1,200. They paid a $200 deposit. Correction, they did not pay the $200 deposit.";
const DEFECT_RETRACTED_DEPOSIT_NO_AMOUNT =
  R4_PREFIX + "The total is $1,200. They paid a $200 deposit. Correction, they haven't paid the deposit.";
const DEFECT_OWE_MATERIALS =
  R4_PREFIX + "The total is $1,500 rather than $1,200. They also owe $300 for materials.";
const DEFECT_TAKE_OFF = R4_PREFIX + "The total is $1,200 rather than $1,500. Take off $100.";
const DEFECT_DELIVERY_FEE = R4_PREFIX + "The total is $1,200. There is a $50 delivery fee.";
const DEFECT_ADDED_TAX = R4_PREFIX + "The total is $1,200. Add $40 tax.";

// ── 1. PURE — the guard's ask, the follow-up reader, and client naming ──────
console.log("\npure — the missing-facts ask, the follow-up reader, client naming");

check(typeof isInvoiceMissingFactsAsk === "function", "invoiceGuard exports isInvoiceMissingFactsAsk");
check(typeof invoiceFollowUpMissing === "function", "invoiceGuard exports invoiceFollowUpMissing");

if (isInvoiceMissingFactsAsk && invoiceMissingQuestion) {
  const miss1 = underSpecifiedInvoiceMissing(TURN1);
  const ask1 = invoiceMissingQuestion(miss1);
  check(miss1.length === 3, `turn 1 is under-specified on all three facts (got ${JSON.stringify(miss1)})`);
  check(
    miss1.some((x) => /client/i.test(x)) && miss1.some((x) => /job|work/i.test(x)) && miss1.some((x) => /amount|price|total/i.test(x)),
    "turn 1's missing facts name client, job and amount",
  );
  check(isInvoiceMissingFactsAsk(ask1), "isInvoiceMissingFactsAsk recognises the guard's own ask");
  check(!isInvoiceMissingFactsAsk("What problem are you trying to solve?"), "…and rejects the generic opener");
  check(
    !isInvoiceMissingFactsAsk("I can ask a few questions before I start, or just go for it — which do you prefer?"),
    "…and rejects the offer chooser",
  );
  check(!isInvoiceMissingFactsAsk("Sure thing — what's the invoice for?"), "…and rejects ordinary prose");
}

if (invoiceFollowUpMissing && isInvoiceCancelOrRefusal) {
  check(
    Array.isArray(invoiceFollowUpMissing(TURN2, { priorText: TURN1 })) &&
      invoiceFollowUpMissing(TURN2, { priorText: TURN1 })!.length === 0,
    `the complete follow-up (client + job + amount + "do not send") has NO missing facts (got ${JSON.stringify(invoiceFollowUpMissing(TURN2, { priorText: TURN1 }))})`,
  );
  check(
    JSON.stringify(invoiceFollowUpMissing(TURN2_NO_AMOUNT, { priorText: TURN1 })) === JSON.stringify(["what amount to charge"]),
    `the amount-less follow-up asks ONLY for the amount (got ${JSON.stringify(invoiceFollowUpMissing(TURN2_NO_AMOUNT, { priorText: TURN1 }))})`,
  );
  check(
    Array.isArray(invoiceFollowUpMissing(TURN2_DRAFT_ONLY, { priorText: TURN1 })) &&
      invoiceFollowUpMissing(TURN2_DRAFT_ONLY, { priorText: TURN1 })!.length === 0,
    "a delivery prohibition alongside an affirmative clause is still the complete answer",
  );
  // Not answers — the ordinary ladder keeps these (#20926 scope preserved).
  check(invoiceFollowUpMissing("Actually, can you write me a poem about the sea?", { priorText: TURN1 }) === null, "a topic change is NOT an answer");
  check(invoiceFollowUpMissing("How do I write an invoice in QuickBooks?", { priorText: TURN1 }) === null, "a how-to is NOT an answer");
  check(invoiceFollowUpMissing("Don't send the invoice, I changed my mind.", { priorText: TURN1 }) === null, "a negation with no affirmative clause left is NOT an answer");
  check(invoiceFollowUpMissing("Don't send the invoice, just show me the totals", { priorText: TURN1 }) === null, "a show-only turn is NOT an answer");
  check(invoiceFollowUpMissing("Make a list of invoices that are overdue", { priorText: TURN1 }) === null, "a retrieval turn is NOT an answer");

  // ── PR #1030 review (buzzygrok): 3-turn fact keeping + cancellations ──────
  // The 3-turn repro: turn 1 asks, turn 2 gives client+work, turn 3 gives the
  // amount. The joined priorText scan sees turn 1's generic pointer ("the job
  // we finished") first and loses the work; the per-turn pass keeps it.
  const TURN3_AMOUNT = "$1,200";
  const prior3Turns = [TURN1, TURN2_NO_AMOUNT];
  const prior3Joined = prior3Turns.join("\n");
  const miss3 = invoiceFollowUpMissing(TURN3_AMOUNT, { priorText: prior3Joined, priorTurns: prior3Turns });
  check(
    Array.isArray(miss3) && miss3.length === 0,
    `the 3rd-turn amount answer keeps client+work from the prior turns ([] expected, got ${JSON.stringify(miss3)})`,
  );
  // The joined priorText is read PER LINE as well (the server joins one user
  // turn per line), so even a joined-only caller keeps the work; the explicit
  // `priorTurns` pass is the belt to that braces.
  check(
    Array.isArray(invoiceFollowUpMissing(TURN3_AMOUNT, { priorText: prior3Joined })) &&
      invoiceFollowUpMissing(TURN3_AMOUNT, { priorText: prior3Joined })!.length === 0,
    `the joined priorText is read per line too — the work survives (got ${JSON.stringify(invoiceFollowUpMissing(TURN3_AMOUNT, { priorText: prior3Joined }))})`,
  );
  // Cancellations and refusals to CREATE the invoice are NOT answers: they
  // keep the ordinary ladder instead of reading as "every fact present".
  for (const cancel of ["Don't write the invoice for Acme Corp.", "Cancel that. The client is Acme Corp."]) {
    check(isInvoiceCancelOrRefusal(cancel), `isInvoiceCancelOrRefusal recognises "${cancel}"`);
    check(
      invoiceFollowUpMissing(cancel, { priorText: prior3Joined, priorTurns: prior3Turns }) === null,
      `"${cancel}" is NOT an answer — the ordinary ladder keeps it`,
    );
  }
  // A delivery prohibition is NOT a cancel/refusal — it scopes sending, not
  // the writing, so the draft-only answers stay answers.
  check(!isInvoiceCancelOrRefusal("Please write a draft invoice here only; do not send anything."), "a do-not-SEND prohibition is NOT a cancel/refusal");
  check(!isInvoiceCancelOrRefusal(TURN2_DRAFT_ONLY), "the draft-only answer is NOT a cancel/refusal");
  check(!isInvoiceCancelOrRefusal(TURN2), "the complete two-turn answer is NOT a cancel/refusal");
  check(
    Array.isArray(invoiceFollowUpMissing(TURN2, { priorText: TURN1, priorTurns: [TURN1] })) &&
      invoiceFollowUpMissing(TURN2, { priorText: TURN1, priorTurns: [TURN1] })!.length === 0,
    "the don't-send-only answer with every fact still has NO missing facts",
  );

  // ── #21164 item 3 (PR #1030 review): refusal-to-create phrasings the
  // verb-adjacent negation missed, and work descriptions that merely CONTAIN
  // a cancellation-looking word ──────────────────────────────────────────────
  const COMPLETE_PRIOR = [
    TURN1,
    "The client is Acme Corp. I did kitchen plumbing repairs for them for $1,200.",
  ];
  for (const refusal of [
    "I don't want you to write an invoice for Acme Corp.",
    "No invoice for Acme Corp, please.",
    "Actually, I no longer need the invoice for Acme Corp.",
  ]) {
    check(isInvoiceCancelOrRefusal(refusal), `isInvoiceCancelOrRefusal recognises the refusal "${refusal}"`);
    check(
      invoiceFollowUpMissing(refusal, { priorText: COMPLETE_PRIOR.join("\n"), priorTurns: COMPLETE_PRIOR }) === null,
      `"${refusal}" leaves the forced path — NOT an answer even with every fact present`,
    );
    check(
      underSpecifiedInvoiceMissing(refusal, { priorText: COMPLETE_PRIOR.join("\n") }).length === 0,
      `"${refusal}" is NOT re-asked for facts it will never supply`,
    );
  }
  // A job described with a cancellation-looking word is WORK CONTENT, not a
  // cancellation — the bare `scrap`/`cancelled` stems are gone.
  check(
    !isInvoiceCancelOrRefusal("The client is Acme Corp. Scrap metal cleanup, $1,200."),
    "a job described as scrap-metal work is NOT a cancellation",
  );
  check(!isInvoiceCancelOrRefusal("cancelled order cleanup, $1,200"), "a past-tense 'cancelled' describing the job is NOT a cancellation");
  const scrapMiss = invoiceFollowUpMissing("The client is Acme Corp. Scrap metal cleanup, $1,200.", {
    priorText: TURN1,
    priorTurns: [TURN1],
  });
  check(
    Array.isArray(scrapMiss) && scrapMiss.length === 0,
    `the complete scrap-metal work description has NO missing facts — it forces the draft ([] expected, got ${JSON.stringify(scrapMiss)})`,
  );
  // Actual cancellation instructions still cancel.
  for (const cancel of [
    "Cancel that.", "Cancel it.", "Cancel the invoice.", "Cancel my invoice request.",
    "Never mind.", "Forget it.", "Scrap the invoice.", "Scrap it.", "Abort.",
  ]) {
    check(isInvoiceCancelOrRefusal(cancel), `isInvoiceCancelOrRefusal still recognises "${cancel}"`);
  }
  // The draft-only answer the reviewer named verbatim keeps working.
  const DONT_SEND_YET = "Do not send the invoice to Acme Corp yet.";
  check(!isInvoiceCancelOrRefusal(DONT_SEND_YET), "a do-not-SEND prohibition is still NOT a cancel/refusal");
  const dontSendYetMiss = invoiceFollowUpMissing(DONT_SEND_YET, {
    priorText: COMPLETE_PRIOR.join("\n"),
    priorTurns: COMPLETE_PRIOR,
  });
  check(
    Array.isArray(dontSendYetMiss) && dontSendYetMiss.length === 0,
    `"${DONT_SEND_YET}" still answers — every fact present, NO missing facts (got ${JSON.stringify(dontSendYetMiss)})`,
  );

  // ── #21180 item 3 (PR #1030 round 2): the exact reviewer failures, pinned ──
  // (A) Cancellations with a politeness/adverb marker before `cancel`, and
  // `cancel` bare on `invoice` with no article — these returned [] on
  // f34c5a57 and wrongly forced the draft; they must leave the forced path.
  for (const cancel of [
    "The client is Acme Corp. Please cancel.",
    "The client is Acme Corp. Actually cancel.",
    "The client is Acme Corp. Cancel invoice.",
    "The client is Acme Corp. Go ahead and cancel.",
  ]) {
    check(isInvoiceCancelOrRefusal(cancel), `isInvoiceCancelOrRefusal recognises "${cancel}"`);
    check(
      invoiceFollowUpMissing(cancel, { priorText: COMPLETE_PRIOR.join("\n"), priorTurns: COMPLETE_PRIOR }) === null,
      `"${cancel}" leaves the forced path — NOT an answer even with every fact present`,
    );
    check(
      underSpecifiedInvoiceMissing(cancel, { priorText: COMPLETE_PRIOR.join("\n") }).length === 0,
      `"${cancel}" is NOT re-asked for facts it will never supply`,
    );
  }
  // (B) Refusals: `don't want` directly before `an invoice` (no creation
  // verb), and curly-apostrophe (U+2019) variants — normalised once at the
  // top of the guard, so both spellings leave the forced path.
  for (const refusal of [
    "I don't want an invoice for Acme Corp.",
    "I don’t want an invoice for Acme Corp.",
    "I don’t want you to write an invoice for Acme Corp.",
    "Don’t write the invoice for Acme Corp.",
    "I don’t need the invoice for Acme Corp.",
  ]) {
    check(isInvoiceCancelOrRefusal(refusal), `isInvoiceCancelOrRefusal recognises the refusal "${refusal}"`);
    check(
      invoiceFollowUpMissing(refusal, { priorText: COMPLETE_PRIOR.join("\n"), priorTurns: COMPLETE_PRIOR }) === null,
      `"${refusal}" leaves the forced path — NOT an answer even with every fact present`,
    );
    check(
      underSpecifiedInvoiceMissing(refusal, { priorText: COMPLETE_PRIOR.join("\n") }).length === 0,
      `"${refusal}" is NOT re-asked for facts it will never supply`,
    );
  }
  // (C) Uncertainty is NOT work: "Not sure" beside the amount names no work,
  // so a cold answer asking only client+amount must re-ask for the work.
  for (const unsure of [
    "The client is Acme Corp. Not sure, $1,200.",
    "The client is Acme Corp. Unsure, $1,200.",
    "The client is Acme Corp. Not certain yet, $1,200.",
    "The client is Acme Corp. Haven't decided, $1,200.",
    "The client is Acme Corp. No idea, $1,200.",
  ]) {
    check(!isInvoiceCancelOrRefusal(unsure), `"${unsure}" is NOT a cancellation/refusal — it is an answer`);
    const unsureMiss = invoiceFollowUpMissing(unsure);
    check(
      Array.isArray(unsureMiss) &&
        unsureMiss.length === 1 &&
        /job|work/i.test(unsureMiss[0]),
      `"${unsure}" asks ONLY for the work — uncertainty names no work (got ${JSON.stringify(unsureMiss)})`,
    );
  }
  // Preserved regressions (#21164 / #21131): the new branches above did NOT
  // re-broaden over work content or delivery prohibitions.
  check(!isInvoiceCancelOrRefusal("Scrap metal cleanup"), "'Scrap metal cleanup' is still NOT a cancellation");
  check(!isInvoiceCancelOrRefusal("cancelled order cleanup"), "'cancelled order cleanup' is still NOT a cancellation");
  check(
    Array.isArray(invoiceFollowUpMissing("The client is Acme Corp. Scrap metal cleanup, $1,200.", {
      priorText: COMPLETE_PRIOR.join("\n"),
      priorTurns: COMPLETE_PRIOR,
    })) &&
      invoiceFollowUpMissing("The client is Acme Corp. Scrap metal cleanup, $1,200.", {
        priorText: COMPLETE_PRIOR.join("\n"),
        priorTurns: COMPLETE_PRIOR,
      })!.length === 0,
    "the scrap-metal work description still has NO missing facts — forces the draft",
  );
  check(
    !/job|work/i.test(
      (invoiceFollowUpMissing("The client is Acme Corp. I did kitchen plumbing repairs for them for $1,200.", {
        priorText: TURN1,
        priorTurns: [TURN1],
      }) ?? []).join(" "),
    ),
    "a real work description ('kitchen plumbing repairs') is NOT caught by the uncertainty gate",
  );
}

// Copula / label client naming through the fresh-ask predicate (#20926 case 2 preserved).
check(
  !underSpecifiedInvoiceMissing("Write an invoice for the job. The client is Acme Corp.").some((x) => /client/i.test(x)),
  "'The client is Acme Corp' names the client (copula form)",
);
check(
  !underSpecifiedInvoiceMissing("Write an invoice. Customer: Northfield Homes. Gutter cleaning, $420.").some((x) => /client/i.test(x)),
  "'Customer: Northfield Homes' names the client (label form)",
);
check(
  underSpecifiedInvoiceMissing("Write an invoice. The client is unhappy about the delay.").some((x) => /client/i.test(x)),
  "'The client is unhappy' (a description, not a name) still asks for the client",
);
// #20926 case 2: generic phrases are still not named clients.
for (const [label, msg] of [
  ["2b", "Write an invoice to our client"],
  ["2c", "Write an invoice to the client"],
  ["2d", "Write an invoice to my client"],
] as Array<[string, string]>) {
  check(underSpecifiedInvoiceMissing(msg).some((x) => /client/i.test(x)), `case ${label} "${msg}" still asks which client it's for`);
}

// ── 2. the mocked server turns ──────────────────────────────────────────────
const { OFFER_TEXT } = await import("../src/lib/buzzy/oneMode");

const scenario = { reply: "" };
const gw = { main: 0, extract: 0, stream: 0 };
const gwRequests: string[] = [];

function handleGateway(req: any, res: any, body: string) {
  gwRequests.push(String(req.url ?? ""));
  if (req.method === "GET" && /\/models$/.test(req.url || "")) {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: [{ id: "m-primary", pricing: { prompt: "0.000001", completion: "0.000002" } }] }));
    return;
  }
  let payload: any = {};
  try { payload = JSON.parse(body); } catch { payload = {}; }
  const model = String(payload?.model ?? "");
  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  const text = messages.map((m: any) => String(m?.content ?? "")).join("\n");
  const send = (content: string) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      model,
      choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    }));
  };
  if (payload?.stream === true) {
    gw.stream += 1;
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    for (let at = 0; at < scenario.reply.length; at += 400) {
      res.write(`data: ${JSON.stringify({ model, choices: [{ delta: { content: scenario.reply.slice(at, at + 400) } }] })}\n\n`);
    }
    res.write(`data: ${JSON.stringify({ model, choices: [{ delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.write("data: [DONE]\n\n");
    res.end();
    return;
  }
  if (text.includes("Extract these four facts")) {
    gw.extract += 1;
    send(JSON.stringify({ challenge: null, difficulties: null, who_involved: null, end_goal: null }));
    return;
  }
  if (text.includes("You prepare one quick question")) {
    send(JSON.stringify({ question: null, suggested: "" }));
    return;
  }
  if (text.includes("Reply with ONLY a JSON object")) {
    send(JSON.stringify({ title: "Invoice", summary: "Invoice follow-up turn.", category: "chat" }));
    return;
  }
  gw.main += 1;
  send(scenario.reply);
}

const gateway = createServer((req, res) => {
  let body = "";
  req.setEncoding("utf8");
  req.on("data", (chunk: string) => { body += chunk; });
  req.on("end", () => handleGateway(req, res, body));
});
await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", () => resolve()));
const gatewayPort = (gateway.address() as { port: number }).port;

process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:" + gatewayPort;
process.env.BZ_CHAT_KEY = "***";
process.env.BZ_CHAT_MODEL = "m-primary";
process.env.BZ_EXTRACT_MODEL = "m-primary";

const server = await import("../src/lib/buzzy/server");

const realFetch = globalThis.fetch.bind(globalThis);
const externalAttempts: string[] = [];
globalThis.fetch = ((input: any, init?: any) => {
  const url = String(input?.url ?? input);
  if (/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/.test(url)) return realFetch(input, init);
  if (url.startsWith("https://api.search.brave.com/")) {
    return Promise.resolve(new Response(JSON.stringify({ web: { results: [] } }), { status: 200, headers: { "content-type": "application/json" } }));
  }
  externalAttempts.push(url);
  return Promise.reject(new Error(`invoice-followup-draft test blocked an external fetch: ${url}`));
}) as typeof fetch;

// The mocked reply model writes the draft invoice from the owner's own facts.
const DRAFT_REPLY =
  "# Invoice\n\n" +
  "Bill to: Acme Corp\n\n" +
  "Kitchen plumbing repairs — the job finished last week.\n\n" +
  "Amount due: $1,200.00\n\n" +
  "Due on receipt. Nothing has been sent; this draft is for your review.";

const GENERIC_OPENER = "What problem are you trying to solve?";

function assertDraft(turn: any, label: string) {
  check(turn.ok === true, `[${label}] the follow-up turn answered (err=${String(turn.error ?? "")})`);
  check(
    !String(turn.reply).includes(GENERIC_OPENER),
    `[${label}] the reply is NOT the generic interview opener (got ${JSON.stringify(turn.reply)})`,
  );
  check(
    turn.reply !== OFFER_TEXT && !String(turn.reply).includes("I can ask a few questions before I start") && !String(turn.reply).includes("which do you prefer"),
    `[${label}] the reply is not the offer chooser (got ${JSON.stringify(turn.reply)})`,
  );
  check(
    !String(turn.reply).startsWith("Before I write the invoice, tell me"),
    `[${label}] the reply is not a missing-facts re-ask — the facts were complete (got ${JSON.stringify(turn.reply)})`,
  );
  check(
    (turn as any).choice === undefined,
    `[${label}] no suggestion-chips / choice-button gate blocks the draft (choice=${JSON.stringify((turn as any).choice ?? null)})`,
  );
  check(String(turn.reply).includes("Acme Corp"), `[${label}] the draft names the client Acme Corp (got ${JSON.stringify(turn.reply)})`);
  check(/kitchen plumbing|plumbing repairs/i.test(String(turn.reply)), `[${label}] the draft names the work (kitchen plumbing repairs)`);
  check(/\$?\s?1,?200(?:\.00)?/.test(String(turn.reply)), `[${label}] the draft names the amount ($1,200 / 1200.00)`);
}

// ── CASE A — the exact two-turn repro ───────────────────────────────────────
console.log("\nCASE A — the exact two-turn repro: ask, then draft");
{
  const userId = "u_invfu_a";
  const sessionId = "sess_invfu_a";
  scenario.reply = DRAFT_REPLY;

  // Turn 1: the under-specified ask stops on the specific missing facts.
  const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
  check(turn1.ok === true, `[A] turn 1 answered (err=${String((turn1 as any).error ?? "")})`);
  check(
    String(turn1.reply).startsWith("Before I write the invoice, tell me"),
    `[A] turn 1 asks the targeted invoice missing-facts question (got ${JSON.stringify(turn1.reply)})`,
  );
  check(
    /client/i.test(String(turn1.reply)) && /job|work/i.test(String(turn1.reply)) && /amount/i.test(String(turn1.reply)),
    `[A] turn 1's ask names client, job and amount (got ${JSON.stringify(turn1.reply)})`,
  );
  check(!String(turn1.reply).includes(GENERIC_OPENER), `[A] turn 1 is not the generic opener`);

  // Turn 2: the answer with every fact — straight to the draft.
  const mainBefore = gw.main;
  const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN2 });
  assertDraft(turn2, "A");
  check(gw.main > mainBefore, `[A] the follow-up reached the reply model — the quick path did NOT short-circuit it (gw.main ${mainBefore} → ${gw.main})`);
}

// ── CASE B — still missing a fact: re-ask, never fabricate ──────────────────
console.log("\nCASE B — the amount-less follow-up re-asks, never invents");
{
  const userId = "u_invfu_b";
  const sessionId = "sess_invfu_b";
  scenario.reply = "THE REPLY MODEL MUST NOT RUN ON AN INCOMPLETE ANSWER";

  const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
  check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[B] turn 1 asks the targeted question (got ${JSON.stringify(turn1.reply)})`);

  const mainBefore = gw.main;
  const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN2_NO_AMOUNT });
  check(turn2.ok === true, `[B] the amount-less follow-up answered (err=${String((turn2 as any).error ?? "")})`);
  check(
    String(turn2.reply).startsWith("Before I write the invoice, tell me") && /amount/i.test(String(turn2.reply)),
    `[B] the reply is the targeted missing-facts ask for the AMOUNT (got ${JSON.stringify(turn2.reply)})`,
  );
  check(
    !/client/i.test(String(turn2.reply)),
    `[B] the reply does NOT re-ask for the client (it was named) (got ${JSON.stringify(turn2.reply)})`,
  );
  check(!String(turn2.reply).includes(GENERIC_OPENER), `[B] the reply is not the generic opener`);
  check(
    !/\$?\s?\d[\d,]*(?:\.\d+)?/.test(String(turn2.reply)),
    `[B] the reply fabricates NO amount (got ${JSON.stringify(turn2.reply)})`,
  );
  check(
    !/# Invoice/i.test(String(turn2.reply)),
    `[B] the reply is not a fabricated complete draft (got ${JSON.stringify(turn2.reply)})`,
  );
  check((turn2 as any).choice === undefined, `[B] no choice-button gate (choice=${JSON.stringify((turn2 as any).choice ?? null)})`);
  check(gw.main === mainBefore, `[B] the incomplete answer stayed on the quick path — no model call (gw.main ${mainBefore} → ${gw.main})`);
}

// ── CASE C — "draft only, do not send": nothing goes outward ────────────────
console.log("\nCASE C — draft-only / do-not-send: nothing sent outward");
{
  const userId = "u_invfu_c";
  const sessionId = "sess_invfu_c";
  scenario.reply = DRAFT_REPLY;
  const extBefore = externalAttempts.length;
  const gwBefore = gwRequests.length;

  const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
  check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[C] turn 1 asks the targeted question`);
  check(/nothing is sent until you approve it/i.test(String(turn1.reply)), `[C] turn 1's ask states the approval boundary (got ${JSON.stringify(turn1.reply)})`);

  const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN2_DRAFT_ONLY });
  assertDraft(turn2, "C");
  check(
    !/\b(?:sent|emailed|wired|remitted|transferred)\b/i.test(String(turn2.reply)) || /nothing has been sent|not.*sent/i.test(String(turn2.reply)),
    `[C] the reply is a draft for review, not a send confirmation (got ${JSON.stringify(turn2.reply)})`,
  );
  check(externalAttempts.length === extBefore, `[C] zero external fetch attempts during the draft-only turn (was ${extBefore}, now ${externalAttempts.length})`);
  // Every gateway request the turn made was an LLM endpoint — no send/mail/wire call.
  const nonLlm = gwRequests.slice(gwBefore).filter((u) => !/\/(models|chat\/completions)(\/|$)/.test(u));
  check(nonLlm.length === 0, `[C] every gateway request was an LLM endpoint — no send/mail/wire call (got ${JSON.stringify(nonLlm)})`);
}

// ── CASE D — the 3-turn repro: client+work in one answer, amount in the next ──
console.log("\nCASE D — the 3-turn case: the amount-only turn keeps the work, drafts it");
{
  const userId = "u_invfu_d";
  const sessionId = "sess_invfu_d";
  scenario.reply = DRAFT_REPLY;

  const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
  check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[D] turn 1 asks the targeted question (got ${JSON.stringify(turn1.reply)})`);

  // Turn 2: client + work, no amount — the guard re-asks for the amount ONLY.
  const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN2_NO_AMOUNT });
  check(
    String(turn2.reply).startsWith("Before I write the invoice, tell me") && /amount/i.test(String(turn2.reply)),
    `[D] turn 2 asks ONLY for the amount (got ${JSON.stringify(turn2.reply)})`,
  );
  check(!/client/i.test(String(turn2.reply)), `[D] turn 2's ask does not re-ask the client (got ${JSON.stringify(turn2.reply)})`);

  // Turn 3: the amount — every fact is now present ACROSS the prior turns, so
  // the draft is written and the work is NOT asked for again.
  const mainBefore = gw.main;
  const turn3 = await server.chatLoop({ userId, jobId: null, sessionId, message: "$1,200" });
  assertDraft(turn3, "D");
  check(
    !/job or work/i.test(String(turn3.reply)),
    `[D] turn 3 does NOT ask which job or work it bills for again (got ${JSON.stringify(turn3.reply)})`,
  );
  check(gw.main > mainBefore, `[D] the completed 3-turn answer reached the reply model (gw.main ${mainBefore} → ${gw.main})`);
}

// ── CASE E — cancellations keep the ordinary path, never force the draft ────
console.log("\nCASE E — cancel / refuse-to-write keeps the ordinary ladder");
{
  for (const [label, cancel] of [
    ["E1", "Don't write the invoice for Acme Corp."],
    ["E2", "Cancel that. The client is Acme Corp."],
    // #21164 item 3: the refusal-to-create phrasings the verb-adjacent
    // negation missed — they must leave the forced path too.
    ["E3", "I don't want you to write an invoice for Acme Corp."],
    ["E4", "No invoice for Acme Corp, please."],
    ["E5", "Actually, I no longer need the invoice for Acme Corp."],
  ] as Array<[string, string]>) {
    const userId = "u_invfu_" + label.toLowerCase();
    const sessionId = "sess_invfu_" + label.toLowerCase();
    scenario.reply = "THE ORDINARY LADDER REPLY — NOT AN INVOICE DRAFT";

    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[${label}] turn 1 asks the targeted question`);

    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: cancel });
    check(
      !String(turn2.reply).startsWith("Before I write the invoice, tell me"),
      `[${label}] the cancellation is NOT met with a missing-facts re-ask (got ${JSON.stringify(turn2.reply)})`,
    );
    check(
      !/# Invoice/i.test(String(turn2.reply)) && !String(turn2.reply).includes("Acme Corp"),
      `[${label}] the cancellation does NOT draft an invoice for Acme Corp (got ${JSON.stringify(turn2.reply)})`,
    );
  }
}

// ── CASE F — #21164 item 3: a work description with cancellation-looking
// words is ordinary work: every fact present → the draft is forced, no re-ask.
console.log("\nCASE F — 'Scrap metal cleanup' work description forces the draft");
{
  const userId = "u_invfu_f";
  const sessionId = "sess_invfu_f";
  const SCRAP_REPLY =
    "# Invoice\n\nBill to: Acme Corp\n\nScrap metal cleanup — the yard job.\n\n" +
    "Amount due: $1,200.00\n\nDue on receipt. Nothing has been sent; this draft is for your review.";
  scenario.reply = SCRAP_REPLY;

  const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
  check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[F] turn 1 asks the targeted question`);

  const mainBefore = gw.main;
  const turn2 = await server.chatLoop({
    userId,
    jobId: null,
    sessionId,
    message: "The client is Acme Corp. Scrap metal cleanup, $1,200.",
  });
  check(turn2.ok === true, `[F] the work-description turn answered (err=${String((turn2 as any).error ?? "")})`);
  check(
    !String(turn2.reply).startsWith("Before I write the invoice, tell me"),
    `[F] the reply is NOT a missing-facts re-ask — every fact was present (got ${JSON.stringify(turn2.reply)})`,
  );
  check(
    !String(turn2.reply).includes(GENERIC_OPENER) && turn2.reply !== OFFER_TEXT && !(turn2 as any).choice,
    `[F] the reply is not the generic opener / offer chooser (got ${JSON.stringify(turn2.reply)})`,
  );
  check(
    String(turn2.reply).includes("Acme Corp") && /scrap metal/i.test(String(turn2.reply)) && /\$?1,?200/.test(String(turn2.reply)),
    `[F] the forced draft names Acme Corp + scrap metal cleanup + $1,200 (got ${JSON.stringify(turn2.reply)})`,
  );
  check(gw.main > mainBefore, `[F] the completed answer reached the reply model — invoice_followup_go forced (gw.main ${mainBefore} → ${gw.main})`);
}

// ── CASE G — #21180 item 3 (round 2): new cancellations/refusals keep the
// ordinary ladder; the uncertainty answer re-asks for the work only.
console.log("\nCASE G — round-2 cancellations/refusals keep the ordinary ladder; uncertainty re-asks");
{
  for (const [label, msg] of [
    ["G1", "The client is Acme Corp. Please cancel."],
    ["G2", "The client is Acme Corp. Actually cancel."],
    ["G3", "The client is Acme Corp. Cancel invoice."],
    ["G4", "I don't want an invoice for Acme Corp."],
    ["G5", "I don’t want you to write an invoice for Acme Corp."],
  ] as Array<[string, string]>) {
    const userId = "u_invfu_" + label.toLowerCase();
    const sessionId = "sess_invfu_" + label.toLowerCase();
    scenario.reply = "THE ORDINARY LADDER REPLY — NOT AN INVOICE DRAFT";

    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[${label}] turn 1 asks the targeted question`);

    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: msg });
    check(
      !String(turn2.reply).startsWith("Before I write the invoice, tell me"),
      `[${label}] the cancellation/refusal is NOT met with a missing-facts re-ask (got ${JSON.stringify(turn2.reply)})`,
    );
    check(
      !/# Invoice/i.test(String(turn2.reply)) && !String(turn2.reply).includes("Acme Corp"),
      `[${label}] the cancellation/refusal does NOT draft an invoice for Acme Corp (got ${JSON.stringify(turn2.reply)})`,
    );
  }
  // The uncertainty answer re-asks for the WORK only — client and amount were
  // supplied, "Not sure" names no work.
  {
    const userId = "u_invfu_g6";
    const sessionId = "sess_invfu_g6";
    scenario.reply = "THE REPLY MODEL MUST NOT RUN ON AN INCOMPLETE ANSWER";

    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[G6] turn 1 asks the targeted question`);

    const mainBefore = gw.main;
    const turn2 = await server.chatLoop({
      userId,
      jobId: null,
      sessionId,
      message: "The client is Acme Corp. Not sure, $1,200.",
    });
    check(turn2.ok === true, `[G6] the uncertainty turn answered (err=${String((turn2 as any).error ?? "")})`);
    check(
      String(turn2.reply).startsWith("Before I write the invoice, tell me") && /job|work/i.test(String(turn2.reply)),
      `[G6] "Not sure" names no work — the reply re-asks for the work (got ${JSON.stringify(turn2.reply)})`,
    );
    check(
      !/client/i.test(String(turn2.reply)),
      `[G6] the re-ask does NOT repeat the client (it was named) (got ${JSON.stringify(turn2.reply)})`,
    );
    check(gw.main === mainBefore, `[G6] the incomplete answer stayed on the quick path — no model call (gw.main ${mainBefore} → ${gw.main})`);
  }
}

// ── 2b. #21212 item 1 (live #1030 follow-up failure): DELIVER, never claim ──
// The reply builder is unit-pinned here, and CASE H drives the server with the
// EXACT live broken-claim reply (no invoice body, ". is ready" fragment,
// unstated SKYX branding and Net 30 terms) and asserts the deterministic
// draft replaces it — with real invoice body lines and nothing sent.
console.log("\n#21212 — the deterministic draft builder and the body check");
{
  const igAny = ig as Record<string, any>;
  const invoiceFollowupFacts = igAny.invoiceFollowupFacts;
  const buildInvoiceFollowupDraft = igAny.buildInvoiceFollowupDraft;
  const invoiceReplyCarriesDraftBody = igAny.invoiceReplyCarriesDraftBody;
  const invoiceFollowupDraftReply = igAny.invoiceFollowupDraftReply;
  check(typeof invoiceFollowupDraftReply === "function" && typeof invoiceReplyCarriesDraftBody === "function", "invoiceGuard exports the follow-up draft builders (#21212)");

  if (invoiceFollowupFacts && buildInvoiceFollowupDraft && invoiceReplyCarriesDraftBody && invoiceFollowupDraftReply) {
    const facts = invoiceFollowupFacts(TURN2, { priorText: TURN1, priorTurns: [TURN1] });
    check(!!facts && facts.client === "Acme Corp", `the facts extractor finds the client from the copula form (got ${JSON.stringify(facts?.client)})`);
    check(!!facts && /kitchen plumbing repairs/i.test(facts.work), `the facts extractor finds the work (got ${JSON.stringify(facts?.work)})`);
    check(!!facts && facts.amount === "$1,200", `the facts extractor keeps the amount exactly as stated (got ${JSON.stringify(facts?.amount)})`);
    // The 3-turn case: the amount-only turn keeps client+work from prior turns.
    const facts3 = invoiceFollowupFacts("$1,200", { priorText: [TURN1, TURN2_NO_AMOUNT].join("\n"), priorTurns: [TURN1, TURN2_NO_AMOUNT] });
    check(!!facts3 && facts3.client === "Acme Corp" && facts3.amount === "$1,200", `the 3-turn facts survive across turns (got ${JSON.stringify(facts3)})`);
    // No fact → no draft: the builder never guesses.
    check(invoiceFollowupFacts("$1,200") === null, "a missing client/work means NO draft — the builder never guesses");

    const draft = buildInvoiceFollowupDraft(facts!);
    check(
      draft.text.includes("Bill to: Acme Corp") &&
        /kitchen plumbing repairs/i.test(draft.text) &&
        draft.text.includes("$1,200"),
      `[unit] the built draft carries the real invoice body (client line + work line + total) (got ${JSON.stringify(draft.text)})`,
    );
    check(!/\. is ready/i.test(draft.text), "[unit] the built draft has NO broken '. is ready' fragment");
    check(!/SKYX/i.test(draft.text), "[unit] the built draft carries NO SKYX branding the owner never stated");
    check(!/Net 30/i.test(draft.text), "[unit] the built draft carries NO Net 30 terms the owner never stated");
    check(/nothing has been sent/i.test(draft.text) && !/\b(?:sent|emailed|wired)\b(?![^.]*not)/i.test(draft.text.replace(/nothing has been sent/gi, "")), "[unit] the built draft is draft-only — nothing sent");
    // The body check: the live broken claim FAILS; a real draft PASSES.
    const LIVE_BROKEN_CLAIM_1 =
      "I have drafted the invoice for your kitchen plumbing repairs for Acme Corp. at the total of $1,200. is ready for your review and approval.";
    const LIVE_BROKEN_CLAIM_2 =
      "I have drafted the invoice for Acme Corp. for the kitchen plumbing repairs in the amount of $1,200. is ready for your review and approval before it is sent. It is branded SKYX Platforms Corp. with Net 30 payment terms.";
    check(!invoiceReplyCarriesDraftBody(LIVE_BROKEN_CLAIM_1, facts!), "the live broken claim carries NO invoice body — the check fails it");
    check(!invoiceReplyCarriesDraftBody(LIVE_BROKEN_CLAIM_2, facts!), "the live SKYX/Net 30 claim carries NO invoice body — the check fails it");
    check(invoiceReplyCarriesDraftBody(draft.text, facts!), "the deterministic draft itself carries the body — the check passes it");
    check(invoiceReplyCarriesDraftBody(DRAFT_REPLY, facts!), "the ordinary model-written draft (Bill-to/work/total lines) passes the body check untouched");
  }
}

// ── 2c. #21228 item 3 (PR #1035 round 2): the fact extractor must RESOLVE the
// amount the owner settled on — a deposit is never the amount due, a corrected
// figure supersedes the superseded one, and an unresolved pile of amounts means
// NO draft at all — and must capture the client name IN FULL.
console.log("\n#21228 item 3 — resolved amounts, deposit balance, full client names");
{
  const igAny2 = ig as Record<string, any>;
  const invoiceFollowupFacts = igAny2.invoiceFollowupFacts;
  const buildInvoiceFollowupDraft = igAny2.buildInvoiceFollowupDraft;
  const invoiceReplyCarriesDraftBody = igAny2.invoiceReplyCarriesDraftBody;
  const invoiceFollowupDraftReply = igAny2.invoiceFollowupDraftReply;

  // The gate: all three verbatim review answers pass the follow-up gate…
  if (invoiceFollowUpMissing) {
    for (const [label, msg] of [
      ["deposit", DEFECT_DEPOSIT],
      ["correction", DEFECT_CORRECTION],
      ["long client", DEFECT_LONG_CLIENT],
    ] as Array<[string, string]>) {
      const miss = invoiceFollowUpMissing(msg, { priorText: TURN1, priorTurns: [TURN1] });
      check(Array.isArray(miss) && miss.length === 0, `[unit #21228] the ${label} answer passes the follow-up gate (got ${JSON.stringify(miss)})`);
    }
  }

  if (invoiceFollowupFacts && buildInvoiceFollowupDraft && invoiceReplyCarriesDraftBody && invoiceFollowupDraftReply) {
    // Deposit against a total: the amount due is the BALANCE, never the deposit.
    const depositFacts = invoiceFollowupFacts(DEFECT_DEPOSIT, { priorText: TURN1, priorTurns: [TURN1] });
    check(!!depositFacts && depositFacts.client === "Acme Corp", `[unit #21228] the deposit answer finds the client (got ${JSON.stringify(depositFacts?.client ?? null)})`);
    check(!!depositFacts && /kitchen plumbing repairs/i.test(String(depositFacts?.work ?? "")), `[unit #21228] the deposit answer finds the work (got ${JSON.stringify(depositFacts?.work ?? null)})`);
    check(!!depositFacts && depositFacts.amount === "$1,000.00", `[unit #21228] the deposit answer resolves the BALANCE due ($1,000.00) — never the $200 deposit (got ${JSON.stringify(depositFacts?.amount ?? null)})`);
    check(
      !!depositFacts && JSON.stringify(depositFacts.deposit ?? null) === JSON.stringify({ total: "$1,200.00", paid: "$200.00", balance: "$1,000.00" }),
      `[unit #21228] the deposit facts carry the owner's own breakdown (got ${JSON.stringify(depositFacts?.deposit ?? null)})`,
    );
    const depositDraft = buildInvoiceFollowupDraft(depositFacts!);
    check(
      depositDraft.text.includes("Total: $1,200.00") && depositDraft.text.includes("Deposit paid: $200.00") && depositDraft.text.includes("Amount due: $1,000.00"),
      `[unit #21228] the deposit draft prints total + deposit paid + balance due (got ${JSON.stringify(depositDraft.text)})`,
    );
    check(!/Amount due:\s*\$200\b/.test(depositDraft.text), '[unit #21228] the deposit draft NEVER says "Amount due: $200"');
    check(!/\. is ready/i.test(depositDraft.text) && !/SKYX/i.test(depositDraft.text) && !/Net 30/i.test(depositDraft.text), "[unit #21228] the deposit draft has no '. is ready' fragment, no SKYX, no Net 30");

    // Corrected amount: the corrected figure supersedes; no trailing comma.
    const correctionFacts = invoiceFollowupFacts(DEFECT_CORRECTION, { priorText: TURN1, priorTurns: [TURN1] });
    check(!!correctionFacts && correctionFacts.amount === "$1,500", `[unit #21228] the correction supersedes — the settled amount is $1,500, not the superseded $1,200 (got ${JSON.stringify(correctionFacts?.amount ?? null)})`);
    check(
      !!correctionFacts && !correctionFacts.amount.endsWith(",") && !correctionFacts.amount.includes("$1,200"),
      `[unit #21228] the settled amount carries NO trailing comma and NO superseded figure (got ${JSON.stringify(correctionFacts?.amount ?? null)})`,
    );
    const correctionDraft = buildInvoiceFollowupDraft(correctionFacts!);
    check(
      correctionDraft.text.includes("Amount due: $1,500") && !correctionDraft.text.includes("$1,200"),
      `[unit #21228] the corrected draft carries $1,500 and never the superseded $1,200 (got ${JSON.stringify(correctionDraft.text)})`,
    );

    // Long client name: captured IN FULL, billed IN FULL.
    const longClientFacts = invoiceFollowupFacts(DEFECT_LONG_CLIENT, { priorText: TURN1, priorTurns: [TURN1] });
    check(!!longClientFacts && longClientFacts.client === "Acme Building Supply Company", `[unit #21228] the client name is captured in full — "Acme Building Supply Company", never truncated (got ${JSON.stringify(longClientFacts?.client ?? null)})`);
    const longClientDraft = buildInvoiceFollowupDraft(longClientFacts!);
    check(longClientDraft.text.includes("Bill to: Acme Building Supply Company"), `[unit #21228] the draft bills the FULL client name (got ${JSON.stringify(longClientDraft.text)})`);
    check(longClientDraft.text.includes("Amount due: $1,200"), "[unit #21228] the long-client draft carries the stated $1,200");

    // Unresolved multiple amounts: NO facts — the builder never guesses.
    const AMBIGUOUS = "The client is Acme Corp. I did kitchen plumbing repairs. It's $300 or maybe $400, not sure.";
    const ambiguous = invoiceFollowupFacts(AMBIGUOUS, { priorText: TURN1, priorTurns: [TURN1] });
    check(ambiguous === null, `[unit #21228] unresolved multiple amounts resolve to NO facts — the builder never guesses (got ${JSON.stringify(ambiguous)})`);
    check(invoiceFollowupDraftReply(AMBIGUOUS, { priorText: TURN1, priorTurns: [TURN1] }) === null, "[unit #21228] …and therefore NO draft reply is built for an ambiguous amount");

    // The overwrite guard at unit level: a model invoice carrying the CORRECT
    // resolved amount passes the body check (kept); a wrong-amount one fails.
    const correctCorrectionInvoice = "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nTotal: $1,500.00\n\nDue on receipt.";
    check(invoiceReplyCarriesDraftBody(correctCorrectionInvoice, correctionFacts!), "[unit #21228] a correct $1,500 model invoice CARRIES the body against the resolved facts — it must not be overwritten");
    const staleCorrectionInvoice = "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nTotal: $1,200.00\n\nDue on receipt.";
    check(!invoiceReplyCarriesDraftBody(staleCorrectionInvoice, correctionFacts!), "[unit #21228] a stale $1,200 invoice does NOT carry the resolved $1,500 body");
    const correctDepositInvoice = "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nTotal: $1,200.00\n\nDeposit paid: $200.00\n\nAmount due: $1,000.00\n\nDue on receipt.";
    check(invoiceReplyCarriesDraftBody(correctDepositInvoice, depositFacts!), "[unit #21228] a correct deposit-breakdown invoice CARRIES the body — it must not be overwritten");
    const wrongDepositInvoice = "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nAmount due: $200.00\n\nDue on receipt.";
    check(!invoiceReplyCarriesDraftBody(wrongDepositInvoice, depositFacts!), "[unit #21228] an invoice billing the DEPOSIT ($200) does NOT carry the resolved balance body");
  }
}

// ── 2d. #21264 item 3 (PR #1035 round 3): the four verbatim reviewer defect
// strings — an UNPAID deposit and a REQUESTED deposit must never be deducted
// (the FULL total stays due), a deposit-targeted correction resolves against
// the total, and "A rather than B" settles on A. Plus preservation of the
// correct model invoices on the newly resolved amounts.
console.log("\n#21264 item 3 — unpaid/requested deposits, deposit corrections, 'rather than'");
{
  const igAny3 = ig as Record<string, any>;
  const invoiceFollowupFacts = igAny3.invoiceFollowupFacts;
  const buildInvoiceFollowupDraft = igAny3.buildInvoiceFollowupDraft;
  const invoiceReplyCarriesDraftBody = igAny3.invoiceReplyCarriesDraftBody;

  // The gate: all four verbatim defect strings pass the follow-up gate…
  if (invoiceFollowUpMissing) {
    for (const [label, msg] of [
      ["unpaid deposit", DEFECT_UNPAID_DEPOSIT],
      ["requested deposit", DEFECT_INCLUDE_DEPOSIT],
      ["deposit correction", DEFECT_DEPOSIT_CORRECTION],
      ["rather than", DEFECT_RATHER_THAN],
    ] as Array<[string, string]>) {
      const miss = invoiceFollowUpMissing(msg, { priorText: TURN1, priorTurns: [TURN1] });
      check(Array.isArray(miss) && miss.length === 0, `[unit #21264] the ${label} answer passes the follow-up gate (got ${JSON.stringify(miss)})`);
    }
  }

  if (invoiceFollowupFacts && buildInvoiceFollowupDraft && invoiceReplyCarriesDraftBody) {
    const r3ctx = { priorText: TURN1, priorTurns: [TURN1] };

    // Case 1 — UNPAID deposit: the full $1,200 is due; never "Deposit paid:
    // $200.00", never a $1,000 balance.
    const unpaid = invoiceFollowupFacts(DEFECT_UNPAID_DEPOSIT, r3ctx);
    check(!!unpaid && unpaid.amount === "$1,200", `[unit #21264] an UNPAID deposit is NOT deducted — the full $1,200 is due (got ${JSON.stringify(unpaid?.amount ?? null)})`);
    check(!!unpaid && unpaid.deposit === undefined, `[unit #21264] an UNPAID deposit carries NO deposit breakdown (got ${JSON.stringify(unpaid?.deposit ?? null)})`);
    const unpaidDraft = buildInvoiceFollowupDraft(unpaid!);
    check(
      unpaidDraft.text.includes("Amount due: $1,200") && !/Deposit paid/i.test(unpaidDraft.text) && !unpaidDraft.text.includes("$1,000"),
      `[unit #21264] the unpaid-deposit draft bills $1,200 with no "Deposit paid" line and no $1,000 (got ${JSON.stringify(unpaidDraft.text)})`,
    );

    // Case 1b — REQUESTED deposit ("Please include a $200 deposit"): to be
    // included on the invoice terms, NOT already paid; the $1,200 total is
    // never reduced to $1,000.
    const incl = invoiceFollowupFacts(DEFECT_INCLUDE_DEPOSIT, r3ctx);
    check(!!incl && incl.amount === "$1,200", `[unit #21264] a REQUESTED deposit is NOT deducted — the full $1,200 stands (got ${JSON.stringify(incl?.amount ?? null)})`);
    check(!!incl && incl.deposit === undefined, `[unit #21264] a REQUESTED deposit carries NO deposit breakdown (got ${JSON.stringify(incl?.deposit ?? null)})`);
    const inclDraft = buildInvoiceFollowupDraft(incl!);
    check(
      inclDraft.text.includes("Amount due: $1,200") && !/Deposit paid/i.test(inclDraft.text) && !inclDraft.text.includes("$1,000"),
      `[unit #21264] the requested-deposit draft bills $1,200 with no "Deposit paid" line and no $1,000 (got ${JSON.stringify(inclDraft.text)})`,
    );

    // Case 2 — deposit-targeted correction: "Correction, the deposit was
    // $300" resolves paid=$300 against total $1,200 -> balance $900.00,
    // never $300 as the amount due and never the stale $200/$1,000 pair.
    const depCorr = invoiceFollowupFacts(DEFECT_DEPOSIT_CORRECTION, r3ctx);
    check(!!depCorr && depCorr.amount === "$900.00", `[unit #21264] the deposit correction resolves the balance $900.00 — never $300 (got ${JSON.stringify(depCorr?.amount ?? null)})`);
    check(
      !!depCorr && JSON.stringify(depCorr.deposit ?? null) === JSON.stringify({ total: "$1,200.00", paid: "$300.00", balance: "$900.00" }),
      `[unit #21264] the deposit correction carries the resolved breakdown paid=$300/total=$1,200/balance=$900 (got ${JSON.stringify(depCorr?.deposit ?? null)})`,
    );
    const depCorrDraft = buildInvoiceFollowupDraft(depCorr!);
    check(
      depCorrDraft.text.includes("Total: $1,200.00") && depCorrDraft.text.includes("Deposit paid: $300.00") && depCorrDraft.text.includes("Amount due: $900.00"),
      `[unit #21264] the deposit-correction draft prints total + corrected deposit + $900 balance (got ${JSON.stringify(depCorrDraft.text)})`,
    );
    check(!/Amount due:\s*\$300\b/.test(depCorrDraft.text) && !depCorrDraft.text.includes("$1,000"), "[unit #21264] the deposit-correction draft never says 'Amount due: $300' nor leaves the stale $1,000 balance");

    // Case 3 — "It was $1,500 rather than $1,200": A (before "rather than")
    // is the settled figure; the old $1,200 after the cue never wins.
    const rather = invoiceFollowupFacts(DEFECT_RATHER_THAN, r3ctx);
    check(!!rather && rather.amount === "$1,500", `[unit #21264] "rather than" settles on the figure BEFORE the cue — $1,500 (got ${JSON.stringify(rather?.amount ?? null)})`);
    const ratherDraft = buildInvoiceFollowupDraft(rather!);
    check(
      ratherDraft.text.includes("Amount due: $1,500") && !ratherDraft.text.includes("$1,200"),
      `[unit #21264] the "rather than" draft carries $1,500 and never the superseded $1,200 (got ${JSON.stringify(ratherDraft.text)})`,
    );

    // Preservation: the CORRECT model invoices on the new resolved amounts
    // carry the body (kept, never overwritten); stale/wrong ones do not.
    const correctDepCorrInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nTotal: $1,200.00\n\nDeposit paid: $300.00\n\nAmount due: $900.00\n\nDue on receipt.";
    check(invoiceReplyCarriesDraftBody(correctDepCorrInvoice, depCorr!), "[unit #21264] a correct $300-deposit/$900-balance model invoice CARRIES the body — it must not be overwritten");
    const staleDepCorrInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nAmount due: $300.00\n\nDue on receipt.";
    check(!invoiceReplyCarriesDraftBody(staleDepCorrInvoice, depCorr!), "[unit #21264] an invoice billing the corrected DEPOSIT ($300) does NOT carry the resolved body");
    const correctRatherInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nAmount due: $1,500.00\n\nDue on receipt.";
    check(invoiceReplyCarriesDraftBody(correctRatherInvoice, rather!), "[unit #21264] a correct $1,500 model invoice CARRIES the body against the 'rather than' facts");
    const staleRatherInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nAmount due: $1,200.00\n\nDue on receipt.";
    check(!invoiceReplyCarriesDraftBody(staleRatherInvoice, rather!), "[unit #21264] a stale $1,200 invoice does NOT carry the resolved $1,500 body");
    const brokenClaimAgainstDepCorr =
      "I have drafted the invoice for Acme Corp. for the kitchen plumbing repairs in the amount of $1,200. is ready for your review and approval.";
    check(!invoiceReplyCarriesDraftBody(brokenClaimAgainstDepCorr, depCorr!), "[unit #21264] a claim-only reply against the deposit-correction facts carries NO body");
  }
}

// ── 2e. #21289 item 3 (PR #1035 round 4): deduct ONLY already-PAID deposits
// (future "will pay" / "going to pay" / "still need to pay" never deduct),
// fix the `, not $1,500` negated alternate total against a paid deposit,
// find the paid deposit across `;` clauses after a `rather than` total, and
// make corrections TARGET-AWARE (a total-targeted correction keeps the
// already-paid deposit deducting). Unresolved combinations return null.
console.log("\n#21289 item 3 — paid-only deposits, cross-clause deposits, target-aware corrections");
{
  const igAny4 = ig as Record<string, any>;
  const invoiceFollowupFacts = igAny4.invoiceFollowupFacts;
  const buildInvoiceFollowupDraft = igAny4.buildInvoiceFollowupDraft;
  const invoiceReplyCarriesDraftBody = igAny4.invoiceReplyCarriesDraftBody;
  const invoiceFollowupDraftReply = igAny4.invoiceFollowupDraftReply;

  // The gate: every round-4 reviewer string still passes the follow-up gate.
  if (invoiceFollowUpMissing) {
    for (const [label, msg] of [
      ["will pay", DEFECT_FUTURE_WILL_PAY],
      ["going to pay", DEFECT_FUTURE_GOING_TO_PAY],
      ["still need to pay", DEFECT_FUTURE_STILL_NEED],
      [", not alternate", DEFECT_NOT_ALTERNATE],
      ["rather than + deposit", DEFECT_RATHER_THEN_DEPOSIT],
      ["correction after deposit", DEFECT_CORRECTION_AFTER_DEPOSIT],
    ] as Array<[string, string]>) {
      const miss = invoiceFollowUpMissing(msg, { priorText: TURN1, priorTurns: [TURN1] });
      check(Array.isArray(miss) && miss.length === 0, `[unit #21289] the ${label} answer passes the follow-up gate (got ${JSON.stringify(miss)})`);
    }
  }

  if (invoiceFollowupFacts && buildInvoiceFollowupDraft && invoiceReplyCarriesDraftBody && invoiceFollowupDraftReply) {
    const r4ctx = { priorText: TURN1, priorTurns: [TURN1] };

    // Cases 1a/1b/1c — FUTURE deposits: the full $1,200 is due, NO
    // "Deposit paid:" line, and never a $1,000 balance.
    for (const [label, msg] of [
      ["will pay", DEFECT_FUTURE_WILL_PAY],
      ["going to pay", DEFECT_FUTURE_GOING_TO_PAY],
      ["still need to pay", DEFECT_FUTURE_STILL_NEED],
    ] as Array<[string, string]>) {
      const f = invoiceFollowupFacts(msg, r4ctx);
      check(!!f && f.amount === "$1,200", `[unit #21289] a ${label} deposit is NOT deducted — the full $1,200 is due (got ${JSON.stringify(f?.amount ?? null)})`);
      check(!!f && f.deposit === undefined, `[unit #21289] a ${label} deposit carries NO deposit breakdown (got ${JSON.stringify(f?.deposit ?? null)})`);
      const d = buildInvoiceFollowupDraft(f!);
      check(
        d.text.includes("Amount due: $1,200") && !/Deposit paid/i.test(d.text) && !d.text.includes("$1,000"),
        `[unit #21289] the ${label}-deposit draft bills $1,200 with no "Deposit paid" line and no $1,000 (got ${JSON.stringify(d.text)})`,
      );
    }
    // The prior unpaid/requested strings stay green through the same rule.
    for (const [label, msg] of [
      ["haven't paid", DEFECT_UNPAID_DEPOSIT],
      ["please include", DEFECT_INCLUDE_DEPOSIT],
    ] as Array<[string, string]>) {
      const f = invoiceFollowupFacts(msg, r4ctx);
      check(!!f && f.amount === "$1,200" && f.deposit === undefined, `[unit #21289] the prior ${label} deposit string still bills the full $1,200 (got ${JSON.stringify(f?.amount ?? null)})`);
    }

    // Case 2 — `, not $1,500` rejects $1,500; stated total $1,200 against a
    // PAID $200 deposit -> balance $1,000.00, never "Amount due: $200".
    const notAlt = invoiceFollowupFacts(DEFECT_NOT_ALTERNATE, r4ctx);
    check(!!notAlt && notAlt.amount === "$1,000.00", `[unit #21289] the ", not $1,500" case resolves the balance $1,000.00 (got ${JSON.stringify(notAlt?.amount ?? null)})`);
    check(
      !!notAlt && JSON.stringify(notAlt.deposit ?? null) === JSON.stringify({ total: "$1,200.00", paid: "$200.00", balance: "$1,000.00" }),
      `[unit #21289] the ", not" case carries the paid-deposit breakdown total=$1,200/paid=$200/balance=$1,000 (got ${JSON.stringify(notAlt?.deposit ?? null)})`,
    );
    const notAltDraft = buildInvoiceFollowupDraft(notAlt!);
    check(
      notAltDraft.text.includes("Total: $1,200.00") && notAltDraft.text.includes("Deposit paid: $200.00") && notAltDraft.text.includes("Amount due: $1,000.00"),
      `[unit #21289] the ", not" draft prints total + deposit paid + $1,000 balance (got ${JSON.stringify(notAltDraft.text)})`,
    );
    check(!/Amount due:\s*\$200\b/.test(notAltDraft.text), "[unit #21289] the ', not' draft NEVER says \"Amount due: $200\"");

    // Case 3 — `rather than` total with the PAID deposit in a FOLLOWING
    // `;` clause: total $1,500 (figure before the cue), deposit $200 paid,
    // balance $1,300.00 — the deposit is never ignored for sitting in
    // another clause.
    const rthen = invoiceFollowupFacts(DEFECT_RATHER_THEN_DEPOSIT, r4ctx);
    check(!!rthen && rthen.amount === "$1,300.00", `[unit #21289] the cross-clause paid deposit deducts — balance $1,300.00 (got ${JSON.stringify(rthen?.amount ?? null)})`);
    check(
      !!rthen && JSON.stringify(rthen.deposit ?? null) === JSON.stringify({ total: "$1,500.00", paid: "$200.00", balance: "$1,300.00" }),
      `[unit #21289] the cross-clause facts carry total=$1,500/paid=$200/balance=$1,300 (got ${JSON.stringify(rthen?.deposit ?? null)})`,
    );
    const rthenDraft = buildInvoiceFollowupDraft(rthen!);
    check(
      rthenDraft.text.includes("Total: $1,500.00") && rthenDraft.text.includes("Deposit paid: $200.00") && rthenDraft.text.includes("Amount due: $1,300.00"),
      `[unit #21289] the cross-clause draft prints total $1,500 + deposit $200 + $1,300 balance (got ${JSON.stringify(rthenDraft.text)})`,
    );
    check(!rthenDraft.text.includes("$1,200"), "[unit #21289] the rejected $1,200 appears NOWHERE in the cross-clause draft");

    // Case 4 — TOTAL-targeted correction after an already-paid deposit:
    // "Correction, the total is $1,500" corrects the TOTAL; the paid $200
    // deposit still deducts -> balance $1,300.00.
    const corrTot = invoiceFollowupFacts(DEFECT_CORRECTION_AFTER_DEPOSIT, r4ctx);
    check(!!corrTot && corrTot.amount === "$1,300.00", `[unit #21289] the total-targeted correction keeps the paid deposit deducting — balance $1,300.00 (got ${JSON.stringify(corrTot?.amount ?? null)})`);
    check(
      !!corrTot && JSON.stringify(corrTot.deposit ?? null) === JSON.stringify({ total: "$1,500.00", paid: "$200.00", balance: "$1,300.00" }),
      `[unit #21289] the total-targeted correction carries total=$1,500/paid=$200/balance=$1,300 (got ${JSON.stringify(corrTot?.deposit ?? null)})`,
    );
    const corrTotDraft = buildInvoiceFollowupDraft(corrTot!);
    check(
      corrTotDraft.text.includes("Total: $1,500.00") && corrTotDraft.text.includes("Deposit paid: $200.00") && corrTotDraft.text.includes("Amount due: $1,300.00"),
      `[unit #21289] the total-targeted correction draft prints the corrected total + paid deposit + $1,300 balance (got ${JSON.stringify(corrTotDraft.text)})`,
    );

    // Contrast (must stay green): a DEPOSIT-targeted correction still gives
    // $900 — the corrected $300 replaces the paid deposit, total stays $1,200.
    const depCorr4 = invoiceFollowupFacts(DEFECT_DEPOSIT_CORRECTION, r4ctx);
    check(!!depCorr4 && depCorr4.amount === "$900.00", `[unit #21289] the deposit-targeted correction contrast still gives $900.00 (got ${JSON.stringify(depCorr4?.amount ?? null)})`);
    // Contrast: a bare "it was" correction targets the total.
    const bareCorr = invoiceFollowupFacts(DEFECT_CORRECTION, r4ctx);
    check(!!bareCorr && bareCorr.amount === "$1,500", `[unit #21289] the bare "it was" correction still targets the total — $1,500 (got ${JSON.stringify(bareCorr?.amount ?? null)})`);

    // Unresolved combination: two unqualified contradictory stated totals
    // with no correction/comparison cue -> null facts, NO draft.
    const unresolved = invoiceFollowupFacts(DEFECT_UNRESOLVED_TOTALS, r4ctx);
    check(unresolved === null, `[unit #21289] two unqualified contradictory totals resolve to NO facts — the builder never guesses (got ${JSON.stringify(unresolved)})`);
    check(invoiceFollowupDraftReply(DEFECT_UNRESOLVED_TOTALS, r4ctx) === null, "[unit #21289] …and therefore NO draft reply is built for the unresolved combination");

    // Preservation: the CORRECT model invoices on the round-4 resolved
    // amounts carry the body (kept, never overwritten); stale/wrong ones do not.
    const correctCrossClauseInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nTotal: $1,500.00\n\nDeposit paid: $200.00\n\nAmount due: $1,300.00\n\nDue on receipt.";
    check(invoiceReplyCarriesDraftBody(correctCrossClauseInvoice, rthen!), "[unit #21289] a correct $1,300-balance cross-clause model invoice CARRIES the body — it must not be overwritten");
    const correctCorrTotInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nTotal: $1,500.00\n\nDeposit paid: $200.00\n\nAmount due: $1,300.00\n\nDue on receipt.";
    check(invoiceReplyCarriesDraftBody(correctCorrTotInvoice, corrTot!), "[unit #21289] a correct $1,500/$200/$1,300 model invoice CARRIES the body against the total-targeted correction — it must not be overwritten");
    const wrongNotAltInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nAmount due: $200.00\n\nDue on receipt.";
    check(!invoiceReplyCarriesDraftBody(wrongNotAltInvoice, notAlt!), "[unit #21289] an invoice billing the DEPOSIT ($200) does NOT carry the resolved `, not` body");
    const staleFutureInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nAmount due: $1,000.00\n\nDue on receipt.";
    check(!invoiceReplyCarriesDraftBody(staleFutureInvoice, invoiceFollowupFacts(DEFECT_FUTURE_WILL_PAY, r4ctx)!), "[unit #21289] a $1,000-balance invoice does NOT carry the body against a future-deposit (full $1,200 due) fact set");
  }
}

// ── 2f. #21299 item 3 (PR #1035 round 5): sequential target-aware deposit
// corrections, summed PAID deposits, unmodeled credit/discount rejection, and
// the "every stated amount accounted for" guard. An amount-only correction
// never converts an UNPAID deposit to paid; a PAID-deposit correction targets
// the DEPOSIT; corrections apply IN ORDER; multiple paid deposits sum.
console.log("\n#21299 item 3 — sequential corrections, summed deposits, unmodeled credits");
{
  const igAny5 = ig as Record<string, any>;
  const invoiceFollowupFacts = igAny5.invoiceFollowupFacts;
  const buildInvoiceFollowupDraft = igAny5.buildInvoiceFollowupDraft;
  const invoiceReplyCarriesDraftBody = igAny5.invoiceReplyCarriesDraftBody;
  const invoiceFollowupDraftReply = igAny5.invoiceFollowupDraftReply;

  // The gate: every round-5 reviewer string still passes the follow-up gate.
  if (invoiceFollowUpMissing) {
    for (const [label, msg] of [
      ["credit", DEFECT_CREDIT],
      ["discount", DEFECT_DISCOUNT],
      ["paid-deposit correction", DEFECT_PAID_DEPOSIT_CORRECTION],
      ["sequential corrections", DEFECT_SEQUENTIAL_CORRECTIONS],
      ["multi deposit", DEFECT_MULTI_DEPOSIT],
      ["unpaid->amount correction", DEFECT_UNPAID_DEPOSIT_AMOUNT_CORRECTION],
    ] as Array<[string, string]>) {
      const miss = invoiceFollowUpMissing(msg, { priorText: TURN1, priorTurns: [TURN1] });
      check(Array.isArray(miss) && miss.length === 0, `[unit #21299] the ${label} answer passes the follow-up gate (got ${JSON.stringify(miss)})`);
    }
  }

  if (invoiceFollowupFacts && buildInvoiceFollowupDraft && invoiceReplyCarriesDraftBody && invoiceFollowupDraftReply) {
    const r5ctx = { priorText: TURN1, priorTurns: [TURN1] };

    // Case 1 — UNMODELED credit/discount adjustments: the builder does not
    // model them, so NO deterministic draft may be built (the round-4 head
    // wrongly forced "Amount due: $1,200" over the ignored $300 credit).
    for (const [label, msg] of [
      ["credit", DEFECT_CREDIT],
      ["discount", DEFECT_DISCOUNT],
      ["credit (simple)", DEFECT_CREDIT_SIMPLE],
      ["discount (simple)", DEFECT_DISCOUNT_SIMPLE],
    ] as Array<[string, string]>) {
      const f = invoiceFollowupFacts(msg, r5ctx);
      check(f === null, `[unit #21299] the ${label} adjustment yields NO facts — the builder never guesses (got ${JSON.stringify(f)})`);
      check(invoiceFollowupDraftReply(msg, r5ctx) === null, `[unit #21299] the ${label} adjustment yields NO draft reply (got ${JSON.stringify(invoiceFollowupDraftReply(msg, r5ctx))})`);
    }

    // Case 2 — a correction that explicitly states a PAID deposit targets the
    // DEPOSIT: total stays $1,200, corrected deposit $300 paid -> $900 due.
    const paidCorr = invoiceFollowupFacts(DEFECT_PAID_DEPOSIT_CORRECTION, r5ctx);
    check(!!paidCorr && paidCorr.amount === "$900.00", `[unit #21299] the paid-deposit correction resolves the balance $900.00 — the corrected deposit is NOT the total (got ${JSON.stringify(paidCorr?.amount ?? null)})`);
    check(
      !!paidCorr && JSON.stringify(paidCorr.deposit ?? null) === JSON.stringify({ total: "$1,200.00", paid: "$300.00", balance: "$900.00" }),
      `[unit #21299] the paid-deposit correction carries total=$1,200/paid=$300/balance=$900 (got ${JSON.stringify(paidCorr?.deposit ?? null)})`,
    );
    const paidCorrDraft = buildInvoiceFollowupDraft(paidCorr!);
    check(
      paidCorrDraft.text.includes("Total: $1,200.00") && paidCorrDraft.text.includes("Deposit paid: $300.00") && paidCorrDraft.text.includes("Amount due: $900.00"),
      `[unit #21299] the paid-deposit correction draft prints total $1,200 + deposit paid $300 + $900 balance (got ${JSON.stringify(paidCorrDraft.text)})`,
    );

    // Case 3 — SEQUENTIAL corrections applied IN ORDER: deposit -> $300 then
    // total -> $1,500; both corrections land (1500 - 300 = 1200 due).
    const seq = invoiceFollowupFacts(DEFECT_SEQUENTIAL_CORRECTIONS, r5ctx);
    check(!!seq && seq.amount === "$1,200.00", `[unit #21299] the sequential corrections resolve the balance $1,200.00 — neither correction is dropped (got ${JSON.stringify(seq?.amount ?? null)})`);
    check(
      !!seq && JSON.stringify(seq.deposit ?? null) === JSON.stringify({ total: "$1,500.00", paid: "$300.00", balance: "$1,200.00" }),
      `[unit #21299] the sequential corrections carry total=$1,500/paid=$300/balance=$1,200 (got ${JSON.stringify(seq?.deposit ?? null)})`,
    );
    const seqDraft = buildInvoiceFollowupDraft(seq!);
    check(
      seqDraft.text.includes("Total: $1,500.00") && seqDraft.text.includes("Deposit paid: $300.00") && seqDraft.text.includes("Amount due: $1,200.00"),
      `[unit #21299] the sequential-corrections draft prints $1,500/$300/$1,200 (got ${JSON.stringify(seqDraft.text)})`,
    );

    // Case 4 — MULTIPLE PAID deposits SUM: $200 + $100 = $300 paid against
    // the settled $1,500 total -> $1,200 due; the second deposit is never
    // ignored.
    const multi = invoiceFollowupFacts(DEFECT_MULTI_DEPOSIT, r5ctx);
    check(!!multi && multi.amount === "$1,200.00", `[unit #21299] the multiple paid deposits sum — balance $1,200.00 (got ${JSON.stringify(multi?.amount ?? null)})`);
    check(
      !!multi && JSON.stringify(multi.deposit ?? null) === JSON.stringify({ total: "$1,500.00", paid: "$300.00", balance: "$1,200.00" }),
      `[unit #21299] the multiple-deposit facts carry total=$1,500/paid=$300/balance=$1,200 (got ${JSON.stringify(multi?.deposit ?? null)})`,
    );
    const multiDraft = buildInvoiceFollowupDraft(multi!);
    check(
      multiDraft.text.includes("Total: $1,500.00") && multiDraft.text.includes("Deposit paid: $300.00") && multiDraft.text.includes("Amount due: $1,200.00"),
      `[unit #21299] the multiple-deposit draft prints $1,500/$300/$1,200 (got ${JSON.stringify(multiDraft.text)})`,
    );

    // Case 5 — an amount-only correction must NOT convert an UNPAID deposit
    // to paid: "haven't paid the $200 deposit" + "Correction, the deposit is
    // $300" -> the FULL $1,200 is due with NO "Deposit paid:" line.
    const unpaidCorr = invoiceFollowupFacts(DEFECT_UNPAID_DEPOSIT_AMOUNT_CORRECTION, r5ctx);
    check(!!unpaidCorr && unpaidCorr.amount === "$1,200", `[unit #21299] the unpaid deposit is NOT converted to paid — the full $1,200 is due (got ${JSON.stringify(unpaidCorr?.amount ?? null)})`);
    check(!!unpaidCorr && unpaidCorr.deposit === undefined, `[unit #21299] the unpaid-deposit correction carries NO deposit breakdown (got ${JSON.stringify(unpaidCorr?.deposit ?? null)})`);
    const unpaidCorrDraft = buildInvoiceFollowupDraft(unpaidCorr!);
    check(
      unpaidCorrDraft.text.includes("Amount due: $1,200") && !/Deposit paid/i.test(unpaidCorrDraft.text),
      `[unit #21299] the unpaid-deposit correction draft bills $1,200 with no "Deposit paid" line (got ${JSON.stringify(unpaidCorrDraft.text)})`,
    );

    // Accounting guard: a stray stated figure that is neither a total, a
    // rejected alternate, a deposit amount, nor a corrected-old amount ->
    // NO deterministic draft rather than silently dropping it.
    const stray = invoiceFollowupFacts(DEFECT_STRAY_FEE, r5ctx);
    check(stray === null, `[unit #21299] the stray unexplained figure yields NO facts — never silently dropped (got ${JSON.stringify(stray)})`);

    // Contrast (must stay green): the prior paid-deposit-correction pin still
    // gives $900 — original paid=true, amount-only correction inherits it.
    const priorPin = invoiceFollowupFacts(DEFECT_DEPOSIT_CORRECTION, r5ctx);
    check(!!priorPin && priorPin.amount === "$900.00", `[unit #21299] the prior $900 deposit-correction pin is unchanged (got ${JSON.stringify(priorPin?.amount ?? null)})`);

    // Preservation: CORRECT model invoices on the round-5 amounts carry the
    // body (kept, never overwritten); a wrong one does not.
    const correctPaidCorrInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nTotal: $1,200.00\n\nDeposit paid: $300.00\n\nAmount due: $900.00\n\nDue on receipt.";
    check(invoiceReplyCarriesDraftBody(correctPaidCorrInvoice, paidCorr!), "[unit #21299] a correct $1,200/$300/$900 model invoice CARRIES the body — it must not be overwritten");
    const correctSeqInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nTotal: $1,500.00\n\nDeposit paid: $300.00\n\nAmount due: $1,200.00\n\nDue on receipt.";
    check(invoiceReplyCarriesDraftBody(correctSeqInvoice, seq!), "[unit #21299] a correct $1,500/$300/$1,200 model invoice CARRIES the body against the sequential corrections — it must not be overwritten");
    check(invoiceReplyCarriesDraftBody(correctSeqInvoice, multi!), "[unit #21299] the same correct model invoice CARRIES the body against the summed-deposit facts");
    // NOTE: `carries()` has a PRE-EXISTING (#21228) normalized-substring
    // quirk — "$300.00" normalizes to "30000", a substring of "$1,300.00"
    // ("130000") — so a full breakdown invoice showing the wrong $1,300 due
    // can still match the total+paid pair branch. That preservation semantics
    // predates round 5 and is NOT changed here (407 pins stay green); the
    // negative case below therefore bills the WRONG balance only, which no
    // branch can carry.
    const wrongMultiInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nAmount due: $1,300.00\n\nDue on receipt.";
    check(!invoiceReplyCarriesDraftBody(wrongMultiInvoice, multi!), "[unit #21299] an invoice billing the ignored-second-deposit balance ($1,300 due) does NOT carry the summed-deposit body");
    // For the credit/discount null cases there are NO facts, so the server
    // can never overwrite a correct model invoice that deducted the credit —
    // the deterministic builder simply stands down (asserted end-to-end in
    // CASE L below).
  }
}

// ── 2g. #21320 (PR #1035 round 6): the clause-level allowlist — a
// deterministic invoice is limited to RECOGNIZED invoice clauses: one
// currency, clear totals, deposits clearly paid or unpaid for THIS customer.
// Another customer's deposit, a rejected deposit alternate summed as paid, a
// mixed currency, an amount-only label deposit, equal-amount deposits, a
// deposit retraction, and post-comparison debt/fee/deduction clauses all
// resolve correctly or return NO deterministic draft.
console.log("\n#21320 — clause allowlist: another customer, rejected alternates, currency, retraction");
{
  const igAny6 = ig as Record<string, any>;
  const invoiceFollowupFacts = igAny6.invoiceFollowupFacts;
  const buildInvoiceFollowupDraft = igAny6.buildInvoiceFollowupDraft;
  const invoiceReplyCarriesDraftBody = igAny6.invoiceReplyCarriesDraftBody;
  const invoiceFollowupDraftReply = igAny6.invoiceFollowupDraftReply;

  // The gate: every round-6 reviewer string still passes the follow-up gate.
  if (invoiceFollowUpMissing) {
    for (const [label, msg] of [
      ["another customer", DEFECT_OTHER_CUSTOMER_DEPOSIT],
      ["rejected deposit alt", DEFECT_REJECTED_DEPOSIT_ALT],
      ["euro deposit", DEFECT_EURO_DEPOSIT],
      ["pound total", DEFECT_POUND_TOTAL],
      ["EUR-word deposit", DEFECT_EUR_WORD_DEPOSIT],
      ["label deposit", DEFECT_LABEL_DEPOSIT],
      ["equal deposits", DEFECT_EQUAL_DEPOSITS],
      ["retracted deposit", DEFECT_RETRACTED_DEPOSIT],
      ["retraction w/o amount", DEFECT_RETRACTED_DEPOSIT_NO_AMOUNT],
      ["owe materials", DEFECT_OWE_MATERIALS],
      ["take off", DEFECT_TAKE_OFF],
      ["delivery fee", DEFECT_DELIVERY_FEE],
      ["added tax", DEFECT_ADDED_TAX],
    ] as Array<[string, string]>) {
      const miss = invoiceFollowUpMissing(msg, { priorText: TURN1, priorTurns: [TURN1] });
      check(Array.isArray(miss) && miss.length === 0, `[unit #21320] the ${label} answer passes the follow-up gate (got ${JSON.stringify(miss)})`);
    }
  }

  if (invoiceFollowupFacts && buildInvoiceFollowupDraft && invoiceReplyCarriesDraftBody && invoiceFollowupDraftReply) {
    const r6ctx = { priorText: TURN1, priorTurns: [TURN1] };

    // Case 1 — ANOTHER CUSTOMER's deposit is not this invoice's money and is
    // an unaccounted monetary clause → NO deterministic draft (never sum
    // another customer's $300 into a $500 "deposit paid").
    for (const [label, msg] of [
      ["another customer", DEFECT_OTHER_CUSTOMER_DEPOSIT],
    ] as Array<[string, string]>) {
      const f = invoiceFollowupFacts(msg, r6ctx);
      check(f === null, `[unit #21320] the ${label} deposit clause yields NO facts — never guess (got ${JSON.stringify(f)})`);
      check(invoiceFollowupDraftReply(msg, r6ctx) === null, `[unit #21320] the ${label} deposit clause yields NO draft reply`);
    }

    // Case 2 — the rejected alternate after `, not` in a DEPOSIT clause is
    // never a payment: count ONLY the affirmed $200 → $1,200/$200/$1,000.
    const rejAlt = invoiceFollowupFacts(DEFECT_REJECTED_DEPOSIT_ALT, r6ctx);
    check(!!rejAlt && rejAlt.amount === "$1,000.00", `[unit #21320] the rejected $300 deposit alternate is NOT summed — balance $1,000.00 (got ${JSON.stringify(rejAlt?.amount ?? null)})`);
    check(
      !!rejAlt && JSON.stringify(rejAlt.deposit ?? null) === JSON.stringify({ total: "$1,200.00", paid: "$200.00", balance: "$1,000.00" }),
      `[unit #21320] the rejected-alternate facts carry total=$1,200/paid=$200/balance=$1,000 (got ${JSON.stringify(rejAlt?.deposit ?? null)})`,
    );
    const rejAltDraft = buildInvoiceFollowupDraft(rejAlt!);
    check(
      rejAltDraft.text.includes("Total: $1,200.00") && rejAltDraft.text.includes("Deposit paid: $200.00") && rejAltDraft.text.includes("Amount due: $1,000.00"),
      `[unit #21320] the rejected-alternate draft prints $1,200/$200/$1,000 (got ${JSON.stringify(rejAltDraft.text)})`,
    );
    check(!rejAltDraft.text.includes("$500") && !rejAltDraft.text.includes("$700"), "[unit #21320] the summed $500/$700 misread appears NOWHERE");

    // Case 3 — MIXED CURRENCIES never produce a deterministic invoice:
    // €200 deposit, £300 total, "200 EUR" — all NO facts.
    for (const [label, msg] of [
      ["€200 deposit", DEFECT_EURO_DEPOSIT],
      ["£300 total", DEFECT_POUND_TOTAL],
      ["200 EUR deposit", DEFECT_EUR_WORD_DEPOSIT],
    ] as Array<[string, string]>) {
      const f = invoiceFollowupFacts(msg, r6ctx);
      check(f === null, `[unit #21320] the mixed-currency ${label} clause yields NO facts — the builder never bills a wrong currency (got ${JSON.stringify(f)})`);
      check(invoiceFollowupDraftReply(msg, r6ctx) === null, `[unit #21320] the mixed-currency ${label} clause yields NO draft reply`);
    }

    // Case 4 — the LABEL-form paid deposit "Deposit: $200 paid." IS recognized
    // as paid → $1,200/$200/$1,000 (reviewer: "$1,000 is due").
    const labelDep = invoiceFollowupFacts(DEFECT_LABEL_DEPOSIT, r6ctx);
    check(!!labelDep && labelDep.amount === "$1,000.00", `[unit #21320] the label-form "Deposit: $200 paid." deducts — balance $1,000.00 (got ${JSON.stringify(labelDep?.amount ?? null)})`);
    check(
      !!labelDep && JSON.stringify(labelDep.deposit ?? null) === JSON.stringify({ total: "$1,200.00", paid: "$200.00", balance: "$1,000.00" }),
      `[unit #21320] the label-deposit facts carry total=$1,200/paid=$200/balance=$1,000 (got ${JSON.stringify(labelDep?.deposit ?? null)})`,
    );
    const labelDepDraft = buildInvoiceFollowupDraft(labelDep!);
    check(
      labelDepDraft.text.includes("Total: $1,200.00") && labelDepDraft.text.includes("Deposit paid: $200.00") && labelDepDraft.text.includes("Amount due: $1,000.00"),
      `[unit #21320] the label-deposit draft prints $1,200/$200/$1,000 (got ${JSON.stringify(labelDepDraft.text)})`,
    );

    // Case 5 — two EQUAL-amount paid deposits are two PAYMENT EVENTS and SUM:
    // $100 yesterday + $100 today = $200 paid → $1,200/$200/$1,000.
    const eqDep = invoiceFollowupFacts(DEFECT_EQUAL_DEPOSITS, r6ctx);
    check(!!eqDep && eqDep.amount === "$1,000.00", `[unit #21320] the two equal $100 deposits SUM to $200 — balance $1,000.00 (got ${JSON.stringify(eqDep?.amount ?? null)})`);
    check(
      !!eqDep && JSON.stringify(eqDep.deposit ?? null) === JSON.stringify({ total: "$1,200.00", paid: "$200.00", balance: "$1,000.00" }),
      `[unit #21320] the equal-deposit facts carry total=$1,200/paid=$200/balance=$1,000 (got ${JSON.stringify(eqDep?.deposit ?? null)})`,
    );
    const eqDepDraft = buildInvoiceFollowupDraft(eqDep!);
    check(
      eqDepDraft.text.includes("Total: $1,200.00") && eqDepDraft.text.includes("Deposit paid: $200.00") && eqDepDraft.text.includes("Amount due: $1,000.00"),
      `[unit #21320] the equal-deposit draft prints $1,200/$200/$1,000 — never $1,100 (got ${JSON.stringify(eqDepDraft.text)})`,
    );
    check(!eqDepDraft.text.includes("$1,100"), "[unit #21320] the dropped-second-deposit $1,100 balance appears NOWHERE");

    // Case 6 — a deposit RETRACTION ("Correction, they did not pay the $200
    // deposit") clears the paid flag: the FULL $1,200 is due, no deposit line.
    for (const [label, msg] of [
      ["retraction with amount", DEFECT_RETRACTED_DEPOSIT],
      ["retraction without amount", DEFECT_RETRACTED_DEPOSIT_NO_AMOUNT],
    ] as Array<[string, string]>) {
      const f = invoiceFollowupFacts(msg, r6ctx);
      check(!!f && f.amount === "$1,200", `[unit #21320] the ${label} retracts the deposit — the full $1,200 is due (got ${JSON.stringify(f?.amount ?? null)})`);
      check(!!f && f.deposit === undefined, `[unit #21320] the ${label} retraction carries NO deposit breakdown (got ${JSON.stringify(f?.deposit ?? null)})`);
      const d = f ? buildInvoiceFollowupDraft(f) : null;
      check(
        !!d && d.text.includes("Amount due: $1,200") && !/Deposit paid/i.test(d.text) && !d.text.includes("$1,000"),
        `[unit #21320] the ${label} retraction draft bills $1,200 with no deposit line (got ${JSON.stringify(d?.text ?? null)})`,
      );
    }

    // Case 7/8 + fee/tax variants — post-comparison DEBT/FEE/DEDUCTION clauses
    // ("They also owe $300 for materials", "Take off $100", "$50 delivery fee",
    // "Add $40 tax") are unrecognized monetary clauses → NO deterministic draft.
    for (const [label, msg] of [
      ["owe materials", DEFECT_OWE_MATERIALS],
      ["take off", DEFECT_TAKE_OFF],
      ["delivery fee", DEFECT_DELIVERY_FEE],
      ["added tax", DEFECT_ADDED_TAX],
    ] as Array<[string, string]>) {
      const f = invoiceFollowupFacts(msg, r6ctx);
      check(f === null, `[unit #21320] the ${label} clause yields NO facts — never silently drop a stated amount (got ${JSON.stringify(f)})`);
      check(invoiceFollowupDraftReply(msg, r6ctx) === null, `[unit #21320] the ${label} clause yields NO draft reply`);
    }

    // Preservation: a CORRECT model invoice on the resolved amounts CARRIES the
    // body (kept, never overwritten); a wrong one does not.
    const correctLabelDepInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nTotal: $1,200.00\n\nDeposit paid: $200.00\n\nAmount due: $1,000.00\n\nDue on receipt.";
    check(invoiceReplyCarriesDraftBody(correctLabelDepInvoice, labelDep!), "[unit #21320] a correct $1,200/$200/$1,000 model invoice CARRIES the body against the label-deposit facts — it must not be overwritten");
    check(invoiceReplyCarriesDraftBody(correctLabelDepInvoice, eqDep!), "[unit #21320] the same correct model invoice CARRIES the body against the summed equal-deposit facts");
    const wrongEqDepInvoice =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs\n\nAmount due: $1,100.00\n\nDue on receipt.";
    check(!invoiceReplyCarriesDraftBody(wrongEqDepInvoice, eqDep!), "[unit #21320] an invoice that dropped the second $100 deposit ($1,100 due) does NOT carry the summed-deposit body");
    // For the null cases there are NO facts, so the server can never overwrite
    // a correct model invoice (asserted end-to-end in CASE M below).
  }
}

// ── CASE H — #21212 item 1: the live broken-claim reply is REPLACED by the
// deterministic draft; the owner gets the invoice body, nothing sent, no
// SKYX / Net 30 / ". is ready" fragments.
console.log("\nCASE H — the live broken claim is replaced by the delivered draft");
{
  const userId = "u_invfu_h";
  const sessionId = "sess_invfu_h";
  // The EXACT live failures (buzzygrok #21212 item 1 on 752091b0): a claim
  // with no invoice body, a broken ". is ready" sentence, and unstated
  // SKYX branding + Net 30 terms.
  scenario.reply =
    "I have drafted the invoice for Acme Corp. for the kitchen plumbing repairs in the amount of $1,200. " +
    "is ready for your review and approval before it is sent. It is branded SKYX Platforms Corp. with Net 30 payment terms.";
  const extBefore = externalAttempts.length;
  const gwBefore = gwRequests.length;

  const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
  check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), `[H] turn 1 asks the targeted question`);

  const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN2 });
  check(turn2.ok === true, `[H] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
  const reply = String(turn2.reply);
  check(reply.includes("Acme Corp"), `[H] the reply names the client Acme Corp (got ${JSON.stringify(reply)})`);
  check(/kitchen plumbing repairs/i.test(reply), `[H] the reply names the work (kitchen plumbing repairs)`);
  check(/\$1,?200/.test(reply), `[H] the reply names the amount $1,200`);
  // ≥2 distinct invoice-content lines/elements: a labelled Bill-to line AND a
  // total/amount line — real body lines, not a one-line claim.
  const contentLines = reply.split("\n").map((l) => l.trim()).filter(Boolean);
  const billTo = contentLines.filter((l) => /^bill to:/i.test(l.replace(/^\**/, "")));
  const totalLine = contentLines.filter((l) => /amount due|total/i.test(l));
  check(billTo.length >= 1 && billTo[0].includes("Acme Corp"), `[H] the reply has a labelled Bill-to line (got ${JSON.stringify(billTo)})`);
  check(totalLine.length >= 1 && totalLine.some((l) => /\$1,?200/.test(l)), `[H] the reply has a total/amount line carrying $1,200 (got ${JSON.stringify(totalLine)})`);
  check(contentLines.length >= 3, `[H] the reply is a structured invoice block, not a one-line claim (${contentLines.length} lines)`);
  check(!/\. is ready/i.test(reply), `[H] the reply has NO broken '. is ready' fragment (got ${JSON.stringify(reply)})`);
  check(!/SKYX/i.test(reply), `[H] the reply carries NO SKYX branding the owner never stated (got ${JSON.stringify(reply)})`);
  check(!/Net 30/i.test(reply), `[H] the reply carries NO Net 30 terms the owner never stated (got ${JSON.stringify(reply)})`);
  check(!/I have drafted the invoice/i.test(reply), `[H] the claim-only sentence is gone — the draft IS the reply (got ${JSON.stringify(reply)})`);
  check(/nothing has been sent/i.test(reply), `[H] the reply states the draft-only boundary (got ${JSON.stringify(reply)})`);
  check((turn2 as any).choice === undefined, `[H] no suggestion-chips / choice-button gate (choice=${JSON.stringify((turn2 as any).choice ?? null)})`);
  check(externalAttempts.length === extBefore, `[H] zero external fetch attempts during the draft turn (was ${extBefore}, now ${externalAttempts.length})`);
  const nonLlm = gwRequests.slice(gwBefore).filter((u) => !/(\/(models|chat\/completions))(\/|$)/.test(u));
  check(nonLlm.length === 0, `[H] every gateway request was an LLM endpoint — nothing sent outward (got ${JSON.stringify(nonLlm)})`);
}

// ── CASE I — #21228 item 3 (PR #1035 round 2): the three verbatim review
// answers, each driven twice: (a) a broken claim-only model reply must be
// replaced by the deterministic draft carrying the RESOLVED facts (full client
// name, settled amount — never the deposit, never the superseded figure, never
// "$1,200,"); (b) a correct model-written invoice must be KEPT — never
// overwritten by a stale or wrong-amount draft.
console.log("\nCASE I — #21228 item 3: resolved facts delivered, correct invoices kept");
{
  // (a1) the deposit answer + a broken claim → the draft shows total/deposit/balance.
  {
    const userId = "u_invfu_i1";
    const sessionId = "sess_invfu_i1";
    scenario.reply =
      "I have drafted the invoice for Acme Corp. for the kitchen plumbing repairs in the amount of $200. " +
      "is ready for your review and approval.";
    const extBefore = externalAttempts.length;
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[I-a1] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_DEPOSIT });
    check(turn2.ok === true, `[I-a1] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[I-a1] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(reply.includes("Bill to: Acme Corp"), `[I-a1] the draft bills Acme Corp (got ${JSON.stringify(reply)})`);
    check(/kitchen plumbing repairs/i.test(reply), "[I-a1] the draft names the work (kitchen plumbing repairs)");
    check(
      reply.includes("Total: $1,200.00") && reply.includes("Deposit paid: $200.00") && reply.includes("Amount due: $1,000.00"),
      `[I-a1] the draft shows the resolved deposit breakdown — total $1,200.00, deposit $200.00, balance $1,000.00 (got ${JSON.stringify(reply)})`,
    );
    check(!/Amount due:\s*\$200\b/.test(reply), `[I-a1] the delivered reply NEVER says "Amount due: $200" (got ${JSON.stringify(reply)})`);
    check(!/\. is ready/i.test(reply) && !/I have drafted the invoice/i.test(reply), `[I-a1] the broken claim fragment is gone (got ${JSON.stringify(reply)})`);
    check(/nothing has been sent/i.test(reply), "[I-a1] the draft-only boundary stands");
    check(externalAttempts.length === extBefore, "[I-a1] zero external fetch attempts during the draft turn");
  }
  // (a2) the correction answer + a broken claim → the draft carries $1,500, never $1,200.
  {
    const userId = "u_invfu_i2";
    const sessionId = "sess_invfu_i2";
    scenario.reply =
      "I have drafted the invoice for Acme Corp. for the kitchen plumbing repairs in the amount of $1,200. " +
      "is ready for your review and approval.";
    const extBefore = externalAttempts.length;
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[I-a2] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_CORRECTION });
    check(turn2.ok === true, `[I-a2] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[I-a2] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(reply.includes("Amount due: $1,500"), `[I-a2] the delivered draft carries the CORRECTED amount $1,500 (got ${JSON.stringify(reply)})`);
    check(!reply.includes("$1,200"), `[I-a2] the superseded $1,200 appears NOWHERE in the delivered reply (got ${JSON.stringify(reply)})`);
    check(!/\. is ready/i.test(reply) && !/I have drafted the invoice/i.test(reply), `[I-a2] the broken claim fragment is gone (got ${JSON.stringify(reply)})`);
    check(/nothing has been sent/i.test(reply), "[I-a2] the draft-only boundary stands");
    check(externalAttempts.length === extBefore, "[I-a2] zero external fetch attempts during the draft turn");
  }
  // (a3) the long-client answer + a broken claim → the draft bills the FULL client name.
  {
    const userId = "u_invfu_i3";
    const sessionId = "sess_invfu_i3";
    scenario.reply =
      "I have drafted the invoice for Acme Building Supply. at the total of $1,200. " +
      "is ready for your review and approval.";
    const extBefore = externalAttempts.length;
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[I-a3] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_LONG_CLIENT });
    check(turn2.ok === true, `[I-a3] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[I-a3] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(reply.includes("Bill to: Acme Building Supply Company"), `[I-a3] the draft bills the FULL client name (got ${JSON.stringify(reply)})`);
    check(/kitchen plumbing repairs/i.test(reply), "[I-a3] the draft names the work (kitchen plumbing repairs)");
    check(/\$1,?200/.test(reply), "[I-a3] the draft carries the stated $1,200");
    check(!/\. is ready/i.test(reply) && !/I have drafted the invoice/i.test(reply), `[I-a3] the broken claim fragment is gone (got ${JSON.stringify(reply)})`);
    check(externalAttempts.length === extBefore, "[I-a3] zero external fetch attempts during the draft turn");
  }
  // (b1) the deposit answer + a CORRECT model invoice → KEPT, not overwritten.
  {
    const userId = "u_invfu_i4";
    const sessionId = "sess_invfu_i4";
    scenario.reply =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs — the job finished last week.\n\n" +
      "Total: $1,200.00\n\nDeposit paid: $200.00\n\nAmount due: $1,000.00\n\n" +
      "Due on receipt. Nothing has been sent; this draft is for your review.";
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[I-b1] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_DEPOSIT });
    check(turn2.ok === true, `[I-b1] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[I-b1] the correct model invoice is KEPT — no deterministic overwrite (got ${JSON.stringify(reply)})`);
    check(reply.includes("Due on receipt"), "[I-b1] the model's own invoice survived");
    check(reply.includes("Total: $1,200.00") && reply.includes("Deposit paid: $200.00") && reply.includes("Amount due: $1,000.00"), `[I-b1] the kept invoice shows the full deposit breakdown (got ${JSON.stringify(reply)})`);
    check(!/Amount due:\s*\$200\b/.test(reply), `[I-b1] the kept invoice NEVER says "Amount due: $200" (got ${JSON.stringify(reply)})`);
  }
  // (b2) the correction answer + a CORRECT model invoice for $1,500 → KEPT.
  {
    const userId = "u_invfu_i5";
    const sessionId = "sess_invfu_i5";
    scenario.reply =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs — the job finished last week.\n\n" +
      "Total: $1,500.00\n\nDue on receipt. Nothing has been sent; this draft is for your review.";
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[I-b2] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_CORRECTION });
    check(turn2.ok === true, `[I-b2] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[I-b2] the correct $1,500 model invoice is KEPT — the stale-$1,200 overwrite is gone (got ${JSON.stringify(reply)})`);
    check(reply.includes("Due on receipt"), "[I-b2] the model's own invoice survived");
    check(/1,500/.test(reply), `[I-b2] the delivered reply shows the corrected $1,500 (got ${JSON.stringify(reply)})`);
    check(!reply.includes("$1,200"), `[I-b2] the superseded $1,200 appears NOWHERE (got ${JSON.stringify(reply)})`);
  }
  // (b3) the long-client answer + a CORRECT model invoice → KEPT with the full name.
  {
    const userId = "u_invfu_i6";
    const sessionId = "sess_invfu_i6";
    scenario.reply =
      "# Invoice\n\nBill to: Acme Building Supply Company\n\nKitchen plumbing repairs — the job finished last week.\n\n" +
      "Amount due: $1,200.00\n\nDue on receipt. Nothing has been sent; this draft is for your review.";
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[I-b3] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_LONG_CLIENT });
    check(turn2.ok === true, `[I-b3] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[I-b3] the correct model invoice is KEPT (got ${JSON.stringify(reply)})`);
    check(reply.includes("Bill to: Acme Building Supply Company"), `[I-b3] the kept invoice carries the FULL client name (got ${JSON.stringify(reply)})`);
    check(reply.includes("Due on receipt"), "[I-b3] the model's own invoice survived");
  }
}

// ── CASE J — #21264 item 3 (PR #1035 round 3): mocked chatLoop regressions —
// (a) an UNPAID deposit + a broken claim → the delivered draft bills the full
// $1,200 with no "Deposit paid" line; (b) the deposit-targeted correction + a
// broken claim → the draft shows total $1,200 / deposit paid $300 / due $900;
// (c) the "rather than" answer + a broken claim → the draft carries $1,500;
// (d) the deposit correction + a CORRECT model invoice ($900 due) → KEPT.
console.log("\nCASE J — #21264 item 3: round-3 defect strings through chatLoop");
{
  // (a) the unpaid-deposit answer + a broken claim → full $1,200, no deposit paid.
  {
    const userId = "u_invfu_j1";
    const sessionId = "sess_invfu_j1";
    scenario.reply =
      "I have drafted the invoice for Acme Corp. for the kitchen plumbing repairs in the amount of $1,000. " +
      "is ready for your review and approval.";
    const extBefore = externalAttempts.length;
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[J-a] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_UNPAID_DEPOSIT });
    check(turn2.ok === true, `[J-a] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[J-a] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(reply.includes("Amount due: $1,200"), `[J-a] the UNPAID deposit is NOT deducted — the draft bills the full $1,200 (got ${JSON.stringify(reply)})`);
    check(!/Deposit paid/i.test(reply), `[J-a] the delivered reply NEVER prints "Deposit paid" for an unpaid deposit (got ${JSON.stringify(reply)})`);
    check(!reply.includes("$1,000"), `[J-a] the delivered reply never shows the wrong $1,000 balance (got ${JSON.stringify(reply)})`);
    check(externalAttempts.length === extBefore, "[J-a] zero external fetch attempts during the draft turn");
  }
  // (b) the deposit-targeted correction + a broken claim → $300 paid / $900 due.
  {
    const userId = "u_invfu_j2";
    const sessionId = "sess_invfu_j2";
    scenario.reply =
      "I have drafted the invoice for Acme Corp. for the kitchen plumbing repairs in the amount of $300. " +
      "is ready for your review and approval.";
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[J-b] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_DEPOSIT_CORRECTION });
    check(turn2.ok === true, `[J-b] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[J-b] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(
      reply.includes("Total: $1,200.00") && reply.includes("Deposit paid: $300.00") && reply.includes("Amount due: $900.00"),
      `[J-b] the correction targets the DEPOSIT — total $1,200 / deposit paid $300 / due $900 (got ${JSON.stringify(reply)})`,
    );
    check(!/Amount due:\s*\$300\b/.test(reply), `[J-b] the delivered reply NEVER says "Amount due: $300" (got ${JSON.stringify(reply)})`);
    check(!reply.includes("$1,000"), `[J-b] the stale $200-deposit/$1,000-balance pair is gone (got ${JSON.stringify(reply)})`);
  }
  // (c) the "rather than" answer + a broken claim → $1,500, never $1,200.
  {
    const userId = "u_invfu_j3";
    const sessionId = "sess_invfu_j3";
    scenario.reply =
      "I have drafted the invoice for Acme Corp. for the kitchen plumbing repairs in the amount of $1,200. " +
      "is ready for your review and approval.";
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[J-c] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_RATHER_THAN });
    check(turn2.ok === true, `[J-c] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[J-c] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(reply.includes("Amount due: $1,500"), `[J-c] "rather than" settles on $1,500 — the delivered draft carries it (got ${JSON.stringify(reply)})`);
    check(!reply.includes("$1,200"), `[J-c] the superseded $1,200 appears NOWHERE in the delivered reply (got ${JSON.stringify(reply)})`);
  }
  // (d) the deposit correction + a CORRECT model invoice ($900 due) → KEPT.
  {
    const userId = "u_invfu_j4";
    const sessionId = "sess_invfu_j4";
    scenario.reply =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs — the job finished last week.\n\n" +
      "Total: $1,200.00\n\nDeposit paid: $300.00\n\nAmount due: $900.00\n\n" +
      "Due on receipt. Nothing has been sent; this draft is for your review.";
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[J-d] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_DEPOSIT_CORRECTION });
    check(turn2.ok === true, `[J-d] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[J-d] the correct model invoice is KEPT — no deterministic overwrite (got ${JSON.stringify(reply)})`);
    check(reply.includes("Due on receipt"), "[J-d] the model's own invoice survived");
    check(reply.includes("Deposit paid: $300.00") && reply.includes("Amount due: $900.00"), `[J-d] the kept invoice shows the corrected deposit breakdown (got ${JSON.stringify(reply)})`);
  }
}

// ── CASE K — #21289 item 3 (PR #1035 round 4): mocked chatLoop regressions —
// (a) the three FUTURE-deposit variants + a broken claim → the draft bills the
// full $1,200 with no "Deposit paid" line; (b) the `, not` alternate total +
// a broken claim → total $1,200 / deposit paid $200 / due $1,000; (c) the
// cross-clause `rather than` + paid deposit → $1,300 balance; (d) the
// total-targeted correction after a paid deposit → $1,300 balance; (e) a
// CORRECT model invoice on the round-4 amounts is KEPT; (f) an UNRESOLVED
// combination gets no guessed deterministic draft and the valid model draft
// is left intact.
console.log("\nCASE K — #21289 item 3: round-4 defect strings through chatLoop");
{
  const BROKEN_CLAIM = (amount: string) =>
    "I have drafted the invoice for Acme Corp. for the kitchen plumbing repairs in the amount of " +
    amount + ". is ready for your review and approval.";

  // (a1) "They will pay a $200 deposit" + a broken claim → full $1,200, no deposit paid.
  {
    const userId = "u_invfu_k1";
    const sessionId = "sess_invfu_k1";
    scenario.reply = BROKEN_CLAIM("$1,000");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[K-a1] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_FUTURE_WILL_PAY });
    check(turn2.ok === true, `[K-a1] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[K-a1] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(reply.includes("Amount due: $1,200"), `[K-a1] the FUTURE "will pay" deposit is NOT deducted — the draft bills the full $1,200 (got ${JSON.stringify(reply)})`);
    check(!/Deposit paid/i.test(reply), `[K-a1] the delivered reply NEVER prints "Deposit paid" for a future deposit (got ${JSON.stringify(reply)})`);
    check(!reply.includes("$1,000"), `[K-a1] the delivered reply never shows the wrong $1,000 balance (got ${JSON.stringify(reply)})`);
  }
  // (a2) "They are going to pay a $200 deposit" → same.
  {
    const userId = "u_invfu_k2";
    const sessionId = "sess_invfu_k2";
    scenario.reply = BROKEN_CLAIM("$1,000");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[K-a2] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_FUTURE_GOING_TO_PAY });
    const reply = String(turn2.reply);
    check(reply.includes("Amount due: $1,200") && !/Deposit paid/i.test(reply) && !reply.includes("$1,000"), `[K-a2] "going to pay" is NOT deducted — full $1,200, no deposit line (got ${JSON.stringify(reply)})`);
  }
  // (a3) "They still need to pay a $200 deposit" → same.
  {
    const userId = "u_invfu_k3";
    const sessionId = "sess_invfu_k3";
    scenario.reply = BROKEN_CLAIM("$1,000");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[K-a3] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_FUTURE_STILL_NEED });
    const reply = String(turn2.reply);
    check(reply.includes("Amount due: $1,200") && !/Deposit paid/i.test(reply) && !reply.includes("$1,000"), `[K-a3] "still need to pay" is NOT deducted — full $1,200, no deposit line (got ${JSON.stringify(reply)})`);
  }
  // (b) the `, not $1,500` alternate total + a broken claim → $1,200/$200/$1,000.
  {
    const userId = "u_invfu_k4";
    const sessionId = "sess_invfu_k4";
    scenario.reply = BROKEN_CLAIM("$200");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[K-b] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_NOT_ALTERNATE });
    check(turn2.ok === true, `[K-b] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[K-b] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(
      reply.includes("Total: $1,200.00") && reply.includes("Deposit paid: $200.00") && reply.includes("Amount due: $1,000.00"),
      `[K-b] the rejected $1,500 is out; total $1,200.00 / deposit paid $200.00 / due $1,000.00 (got ${JSON.stringify(reply)})`,
    );
    check(!/Amount due:\s*\$200\b/.test(reply), `[K-b] the delivered reply NEVER says "Amount due: $200" (got ${JSON.stringify(reply)})`);
    check(!reply.includes("$1,500"), `[K-b] the rejected $1,500 appears NOWHERE in the delivered reply (got ${JSON.stringify(reply)})`);
  }
  // (c) the cross-clause `rather than` total + paid deposit → $1,300 balance.
  {
    const userId = "u_invfu_k5";
    const sessionId = "sess_invfu_k5";
    scenario.reply = BROKEN_CLAIM("$1,500");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[K-c] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_RATHER_THEN_DEPOSIT });
    check(turn2.ok === true, `[K-c] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[K-c] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(
      reply.includes("Total: $1,500.00") && reply.includes("Deposit paid: $200.00") && reply.includes("Amount due: $1,300.00"),
      `[K-c] the paid deposit in the FOLLOWING clause deducts — $1,500/$200/$1,300 (got ${JSON.stringify(reply)})`,
    );
    check(!reply.includes("$1,200"), `[K-c] the rejected $1,200 appears NOWHERE in the delivered reply (got ${JSON.stringify(reply)})`);
  }
  // (d) the total-targeted correction after a paid deposit → $1,300 balance.
  {
    const userId = "u_invfu_k6";
    const sessionId = "sess_invfu_k6";
    scenario.reply = BROKEN_CLAIM("$1,500");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[K-d] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_CORRECTION_AFTER_DEPOSIT });
    check(turn2.ok === true, `[K-d] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[K-d] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(
      reply.includes("Total: $1,500.00") && reply.includes("Deposit paid: $200.00") && reply.includes("Amount due: $1,300.00"),
      `[K-d] the correction targets the TOTAL; the paid deposit still deducts — $1,500/$200/$1,300 (got ${JSON.stringify(reply)})`,
    );
    check(!reply.includes("$1,200"), `[K-d] the superseded $1,200 appears NOWHERE in the delivered reply (got ${JSON.stringify(reply)})`);
  }
  // (e) the cross-clause answer + a CORRECT model invoice ($1,300 due) → KEPT.
  {
    const userId = "u_invfu_k7";
    const sessionId = "sess_invfu_k7";
    scenario.reply =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs — the job finished last week.\n\n" +
      "Total: $1,500.00\n\nDeposit paid: $200.00\n\nAmount due: $1,300.00\n\n" +
      "Due on receipt. Nothing has been sent; this draft is for your review.";
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[K-e] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_RATHER_THEN_DEPOSIT });
    check(turn2.ok === true, `[K-e] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[K-e] the correct model invoice is KEPT — no deterministic overwrite (got ${JSON.stringify(reply)})`);
    check(reply.includes("Due on receipt"), "[K-e] the model's own invoice survived");
    check(reply.includes("Deposit paid: $200.00") && reply.includes("Amount due: $1,300.00"), `[K-e] the kept invoice shows the resolved cross-clause breakdown (got ${JSON.stringify(reply)})`);
  }
  // (f) the UNRESOLVED combination: no guessed deterministic draft, and a
  // valid model draft is left intact.
  {
    const userId = "u_invfu_k8";
    const sessionId = "sess_invfu_k8";
    scenario.reply =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs — the job finished last week.\n\n" +
      "Amount due: $1,200.00\n\nDue on receipt. Nothing has been sent; this draft is for your review.";
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[K-f] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_UNRESOLVED_TOTALS });
    check(turn2.ok === true, `[K-f] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[K-f] the unresolved combination gets NO guessed deterministic draft (got ${JSON.stringify(reply)})`);
    check(reply.includes("Due on receipt") && reply.includes("Acme Corp"), `[K-f] the valid model draft is left intact (got ${JSON.stringify(reply)})`);
  }
}

// ── CASE L — #21299 item 3 (PR #1035 round 5): mocked chatLoop regressions —
// (a) the unmodeled CREDIT case → NO deterministic overwrite; the model's
// correct invoice that deducted the $300 credit is kept untouched; (b) the
// unmodeled DISCOUNT variant → same stand-down; (c) the paid-deposit
// correction → $1,200/$300/$900 draft; (d) the sequential corrections →
// $1,500/$300/$1,200 draft; (e) the summed deposits → $1,500/$300/$1,200
// draft; (f) the unpaid-deposit amount correction → full $1,200, no deposit
// line; (g) a CORRECT model invoice on the round-5 amounts is KEPT.
console.log("\nCASE L — #21299 item 3: round-5 defect strings through chatLoop");
{
  const BROKEN_CLAIM_L = (amount: string) =>
    "I have drafted the invoice for Acme Corp. for the kitchen plumbing repairs in the amount of " +
    amount + ". is ready for your review and approval.";

  // (a) the unmodeled credit + a BROKEN claim → the deterministic builder
  // stands down (facts === null): the broken claim is NOT replaced by a
  // guessed "$1,200" invoice that silently drops the $300 credit.
  {
    const userId = "u_invfu_l1";
    const sessionId = "sess_invfu_l1";
    scenario.reply = BROKEN_CLAIM_L("$1,200");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[L-a] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_CREDIT });
    check(turn2.ok === true, `[L-a] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[L-a] the unmodeled credit gets NO deterministic overwrite — the builder never guesses (got ${JSON.stringify(reply)})`);
    check(!reply.includes("Amount due: $1,200"), `[L-a] the round-4 regression "Amount due: $1,200" over the ignored $300 credit is GONE (got ${JSON.stringify(reply)})`);
  }
  // (a2) the unmodeled credit + a CORRECT model invoice that deducted the
  // $300 credit ($1,200 total, $900 due) → kept, never overwritten.
  {
    const userId = "u_invfu_l2";
    const sessionId = "sess_invfu_l2";
    scenario.reply =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs — the job finished last week.\n\n" +
      "Total: $1,200.00\n\nCredit applied: $300.00\n\nAmount due: $900.00\n\n" +
      "Due on receipt. Nothing has been sent; this draft is for your review.";
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[L-a2] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_CREDIT });
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[L-a2] the correct model invoice that deducted the credit is KEPT — no deterministic overwrite (got ${JSON.stringify(reply)})`);
    check(reply.includes("Credit applied: $300.00") && reply.includes("Amount due: $900.00"), `[L-a2] the kept invoice shows the credit deducted to $900 (got ${JSON.stringify(reply)})`);
  }
  // (b) the unmodeled discount variant → same stand-down.
  {
    const userId = "u_invfu_l3";
    const sessionId = "sess_invfu_l3";
    scenario.reply = BROKEN_CLAIM_L("$1,200");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[L-b] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_DISCOUNT });
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**") && !reply.includes("Amount due: $1,200"), `[L-b] the unmodeled discount gets NO deterministic overwrite (got ${JSON.stringify(reply)})`);
  }
  // (c) the paid-deposit correction → total $1,200 / deposit paid $300 / $900 due.
  {
    const userId = "u_invfu_l4";
    const sessionId = "sess_invfu_l4";
    scenario.reply = BROKEN_CLAIM_L("$100");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[L-c] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_PAID_DEPOSIT_CORRECTION });
    check(turn2.ok === true, `[L-c] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[L-c] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(
      reply.includes("Total: $1,200.00") && reply.includes("Deposit paid: $300.00") && reply.includes("Amount due: $900.00"),
      `[L-c] the corrected PAID deposit targets the DEPOSIT — $1,200/$300/$900 (got ${JSON.stringify(reply)})`,
    );
    check(!reply.includes("$100"), `[L-c] the r4 misread "$300 total, $200 paid, $100 due" appears NOWHERE (got ${JSON.stringify(reply)})`);
  }
  // (d) the sequential corrections → $1,500/$300/$1,200.
  {
    const userId = "u_invfu_l5";
    const sessionId = "sess_invfu_l5";
    scenario.reply = BROKEN_CLAIM_L("$1,300");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[L-d] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_SEQUENTIAL_CORRECTIONS });
    check(turn2.ok === true, `[L-d] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[L-d] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(
      reply.includes("Total: $1,500.00") && reply.includes("Deposit paid: $300.00") && reply.includes("Amount due: $1,200.00"),
      `[L-d] BOTH corrections land in order — $1,500/$300/$1,200 (got ${JSON.stringify(reply)})`,
    );
    check(!reply.includes("$1,300"), `[L-d] the r4 dropped-correction "$1,300 due" appears NOWHERE (got ${JSON.stringify(reply)})`);
  }
  // (e) the summed deposits → $1,500/$300/$1,200.
  {
    const userId = "u_invfu_l6";
    const sessionId = "sess_invfu_l6";
    scenario.reply = BROKEN_CLAIM_L("$1,300");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[L-e] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_MULTI_DEPOSIT });
    check(turn2.ok === true, `[L-e] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[L-e] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(
      reply.includes("Total: $1,500.00") && reply.includes("Deposit paid: $300.00") && reply.includes("Amount due: $1,200.00"),
      `[L-e] the two paid deposits SUM to $300 — $1,500/$300/$1,200 (got ${JSON.stringify(reply)})`,
    );
    check(!/Deposit paid:\s*\$200\.00/.test(reply), `[L-e] the ignored-second-deposit "$200 paid" appears NOWHERE (got ${JSON.stringify(reply)})`);
  }
  // (f) the unpaid-deposit amount correction → full $1,200, no deposit line.
  {
    const userId = "u_invfu_l7";
    const sessionId = "sess_invfu_l7";
    scenario.reply = BROKEN_CLAIM_L("$900");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[L-f] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_UNPAID_DEPOSIT_AMOUNT_CORRECTION });
    check(turn2.ok === true, `[L-f] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[L-f] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(reply.includes("Amount due: $1,200") && !/Deposit paid/i.test(reply) && !reply.includes("$900"), `[L-f] the UNPAID deposit is not converted to paid — full $1,200, no deposit line (got ${JSON.stringify(reply)})`);
  }
  // (g) the sequential-corrections answer + a CORRECT model invoice → KEPT.
  {
    const userId = "u_invfu_l8";
    const sessionId = "sess_invfu_l8";
    scenario.reply =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs — the job finished last week.\n\n" +
      "Total: $1,500.00\n\nDeposit paid: $300.00\n\nAmount due: $1,200.00\n\n" +
      "Due on receipt. Nothing has been sent; this draft is for your review.";
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[L-g] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_SEQUENTIAL_CORRECTIONS });
    check(turn2.ok === true, `[L-g] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[L-g] the correct model invoice is KEPT — no deterministic overwrite (got ${JSON.stringify(reply)})`);
    check(reply.includes("Deposit paid: $300.00") && reply.includes("Amount due: $1,200.00"), `[L-g] the kept invoice shows the sequential-correction breakdown (got ${JSON.stringify(reply)})`);
  }
}

// ── CASE M — #21320 (PR #1035 round 6): mocked chatLoop regressions — the
// clause-level allowlist. (a) another customer's deposit → NO deterministic
// overwrite; (b) the rejected deposit alternate → $1,200/$200/$1,000;
// (c) mixed currency → stand-down; (d) the label-form paid deposit →
// $1,200/$200/$1,000; (e) equal-amount deposits SUM → $1,200/$200/$1,000;
// (f) the deposit retraction → full $1,200, no deposit line; (g) the
// owe-materials / take-off clauses → stand-down; (h) a CORRECT model invoice
// on the resolved amounts is KEPT.
console.log("\nCASE M — #21320: round-6 defect strings through chatLoop");
{
  const BROKEN_CLAIM_M = (amount: string) =>
    "I have drafted the invoice for Acme Corp. for the kitchen plumbing repairs in the amount of " +
    amount + ". is ready for your review and approval.";

  // (a) another customer's deposit + a broken claim → the builder stands down.
  {
    const userId = "u_invfu_m1";
    const sessionId = "sess_invfu_m1";
    scenario.reply = BROKEN_CLAIM_M("$700");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[M-a] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_OTHER_CUSTOMER_DEPOSIT });
    check(turn2.ok === true, `[M-a] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[M-a] another customer's deposit gets NO deterministic overwrite — the ordinary model reply stands (got ${JSON.stringify(reply)})`);
    check(!reply.includes("$500"), `[M-a] the summed another-customer "$500 deposit paid" misread appears NOWHERE (got ${JSON.stringify(reply)})`);
  }
  // (b) the rejected deposit alternate + a broken claim → $1,200/$200/$1,000.
  {
    const userId = "u_invfu_m2";
    const sessionId = "sess_invfu_m2";
    scenario.reply = BROKEN_CLAIM_M("$700");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[M-b] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_REJECTED_DEPOSIT_ALT });
    check(turn2.ok === true, `[M-b] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[M-b] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(
      reply.includes("Total: $1,200.00") && reply.includes("Deposit paid: $200.00") && reply.includes("Amount due: $1,000.00"),
      `[M-b] the rejected $300 alternate is NOT summed — $1,200/$200/$1,000 (got ${JSON.stringify(reply)})`,
    );
    check(!reply.includes("$500") && !reply.includes("$700"), `[M-b] the summed $500/$700 misread appears NOWHERE (got ${JSON.stringify(reply)})`);
  }
  // (c) mixed currency (€200 deposit) + a broken claim → stand-down.
  {
    const userId = "u_invfu_m3";
    const sessionId = "sess_invfu_m3";
    scenario.reply = BROKEN_CLAIM_M("$1,200");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[M-c] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_EURO_DEPOSIT });
    check(turn2.ok === true, `[M-c] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[M-c] the mixed-currency turn gets NO deterministic invoice — no $0.00 deposit line (got ${JSON.stringify(reply)})`);
    check(!/Deposit paid:\s*\$0\.00/.test(reply), `[M-c] the "$0.00 deposit paid" misread appears NOWHERE (got ${JSON.stringify(reply)})`);
  }
  // (d) the label-form paid deposit + a broken claim → $1,200/$200/$1,000.
  {
    const userId = "u_invfu_m4";
    const sessionId = "sess_invfu_m4";
    scenario.reply = BROKEN_CLAIM_M("$1,200");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[M-d] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_LABEL_DEPOSIT });
    check(turn2.ok === true, `[M-d] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[M-d] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(
      reply.includes("Total: $1,200.00") && reply.includes("Deposit paid: $200.00") && reply.includes("Amount due: $1,000.00"),
      `[M-d] the label-form "Deposit: $200 paid." deducts — $1,200/$200/$1,000 (got ${JSON.stringify(reply)})`,
    );
  }
  // (e) equal-amount deposits SUM + a broken claim → $1,200/$200/$1,000.
  {
    const userId = "u_invfu_m5";
    const sessionId = "sess_invfu_m5";
    scenario.reply = BROKEN_CLAIM_M("$1,100");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[M-e] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_EQUAL_DEPOSITS });
    check(turn2.ok === true, `[M-e] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[M-e] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(
      reply.includes("Total: $1,200.00") && reply.includes("Deposit paid: $200.00") && reply.includes("Amount due: $1,000.00"),
      `[M-e] the two equal $100 deposits SUM to $200 — $1,200/$200/$1,000 (got ${JSON.stringify(reply)})`,
    );
    check(!reply.includes("$1,100"), `[M-e] the dropped-second-deposit $1,100 balance appears NOWHERE (got ${JSON.stringify(reply)})`);
  }
  // (f) the deposit retraction + a broken claim → full $1,200, no deposit line.
  {
    const userId = "u_invfu_m6";
    const sessionId = "sess_invfu_m6";
    scenario.reply = BROKEN_CLAIM_M("$1,000");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[M-f] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_RETRACTED_DEPOSIT });
    check(turn2.ok === true, `[M-f] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(reply.includes("**Draft invoice**"), `[M-f] the broken claim was replaced by the deterministic draft (got ${JSON.stringify(reply)})`);
    check(
      reply.includes("Amount due: $1,200") && !/Deposit paid/i.test(reply) && !reply.includes("$1,000"),
      `[M-f] the retracted deposit is NOT deducted — full $1,200, no deposit line (got ${JSON.stringify(reply)})`,
    );
  }
  // (g) the owe-materials / take-off clauses + a broken claim → stand-down.
  {
    const userId = "u_invfu_m7";
    const sessionId = "sess_invfu_m7";
    scenario.reply = BROKEN_CLAIM_M("$1,500");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[M-g1] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_OWE_MATERIALS });
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[M-g1] the owe-materials clause gets NO deterministic draft — the $300 is never dropped (got ${JSON.stringify(reply)})`);
  }
  {
    const userId = "u_invfu_m8";
    const sessionId = "sess_invfu_m8";
    scenario.reply = BROKEN_CLAIM_M("$1,200");
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[M-g2] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_TAKE_OFF });
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[M-g2] the "Take off $100" clause gets NO deterministic draft — the deduction is never dropped (got ${JSON.stringify(reply)})`);
  }
  // (h) the label-deposit answer + a CORRECT model invoice → KEPT.
  {
    const userId = "u_invfu_m9";
    const sessionId = "sess_invfu_m9";
    scenario.reply =
      "# Invoice\n\nBill to: Acme Corp\n\nKitchen plumbing repairs — the job finished last week.\n\n" +
      "Total: $1,200.00\n\nDeposit paid: $200.00\n\nAmount due: $1,000.00\n\n" +
      "Due on receipt. Nothing has been sent; this draft is for your review.";
    const turn1 = await server.chatLoop({ userId, jobId: null, sessionId, message: TURN1 });
    check(String(turn1.reply).startsWith("Before I write the invoice, tell me"), "[M-h] turn 1 asks the targeted question");
    const turn2 = await server.chatLoop({ userId, jobId: null, sessionId, message: DEFECT_LABEL_DEPOSIT });
    check(turn2.ok === true, `[M-h] the follow-up turn answered (err=${String((turn2 as any).error ?? "")})`);
    const reply = String(turn2.reply);
    check(!reply.includes("**Draft invoice**"), `[M-h] the correct model invoice is KEPT — no deterministic overwrite (got ${JSON.stringify(reply)})`);
    check(reply.includes("Deposit paid: $200.00") && reply.includes("Amount due: $1,000.00"), `[M-h] the kept invoice shows the label-deposit breakdown (got ${JSON.stringify(reply)})`);
  }
}

// ── 3. source pins — the routing is invoice-scoped ──────────────────────────
console.log("\nsource pins — the follow-up routing is invoice-scoped");
{
  const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check(
    serverSrc.includes("isInvoiceMissingFactsAsk(lastReplyText)"),
    "server.ts recognises the guard's own ask in history before reading a follow-up",
  );
  check(
    serverSrc.includes("invoiceFollowUpMissing(message, { priorText: invoicePriorText, priorTurns: invoicePriorUserTurns })"),
    "server.ts reads the follow-up against the same prior text AND the prior turns per turn (PR #1030 review)",
  );
  check(
    serverSrc.includes("!isInvoiceCancelOrRefusal(message)"),
    "server.ts keeps cancellations/refusals to CREATE the invoice off the follow-up branch (PR #1030 review)",
  );
  check(
    serverSrc.includes('noteGuard(trace, "invoice_followup_go")'),
    "a completed follow-up forces the go step and is traced",
  );
  check(
    serverSrc.includes('invoiceFollowupDraftReply, invoiceReplyCarriesDraftBody, type InvoiceFollowupDraft } from "./invoiceGuard"'),
    "the follow-up draft builders are imported from the invoice-guard module — one definition, shared (#21212)",
  );
  // #20926 stop-scope wiring preserved.
  check(/const invoiceMissing\s*=/.test(serverSrc) && /invoiceStop/.test(serverSrc), "the fresh-ask invoiceStop wiring is preserved");
  check(/doorStop\s*\|\|\s*invoiceStop/.test(serverSrc), "the early return still omits choice buttons on invoiceStop");
  check(/underSpecifiedInvoiceMissing\(message, \{ priorText: invoicePriorText \}\)/.test(serverSrc), "the fresh ask still reads priorText");
  // No repro sentence hardcoded in the server — detection is the shared helpers.
  check(!serverSrc.includes(TURN2) && !serverSrc.includes(TURN1) && !serverSrc.includes(TURN2_NO_AMOUNT), "no repro sentence is hardcoded in server.ts");
  check(
    !serverSrc.includes(DEFECT_DEPOSIT) && !serverSrc.includes(DEFECT_CORRECTION) && !serverSrc.includes(DEFECT_LONG_CLIENT),
    "no #21228 repro sentence is hardcoded in server.ts",
  );
}

// ── the run never touched the network ───────────────────────────────────────
check(externalAttempts.length === 0, `zero external fetch attempts for the whole run (got ${externalAttempts.length}: ${externalAttempts.slice(0, 3).join(", ")})`);

gateway.close();
console.log(failures ? `\n${failures} failure(s)` : "\nall invoice-followup-draft checks passed");
process.exit(failures ? 1 : 0);