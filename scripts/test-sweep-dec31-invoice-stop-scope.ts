#!/usr/bin/env tsx
/**
 * buzzygrok #20926 item 4 — PR #1003 (7f17f341) held: the new `invoiceStop`
 * ran on EVERY turn and ignored conversation context and existing drafts.
 *
 * Buzzygrok reproduced seven shapes wrongly intercepted by
 * `underSpecifiedInvoiceMissing`. Every one of them must now pass through
 * untouched, while the original H-23 fix behavior stands: a genuinely
 * under-specified NEW invoice ask (no client, no work, no amount) is still
 * intercepted with a specific ask, and facts already given in the
 * conversation (prior turns / the session's active draft) are respected.
 *
 * Pure only — no network, no model calls.
 *
 *   npx tsx scripts/test-sweep-dec31-invoice-stop-scope.ts
 */
import { readFileSync } from "node:fs";
import { underSpecifiedInvoiceMissing, invoiceMissingQuestion } from "../src/lib/buzzy/invoiceGuard";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

// ── The seven reproduced false interceptions: NONE may be intercepted ──────
// #1003 round 4: case 2 ("from the details above") now carries the prior
// details context its wording points at — with an EMPTY prior the same ask
// must ask for the missing facts (see the round-4 section below).
const FALSE_STOPS: Array<[string, string, string?]> = [
  ["1 edit of an existing draft", "Make this invoice shorter"],
  ["2 asks point at details already given", "Create an invoice from the details above", "I did plumbing for Acme Corp and they owe $300."],
  ["3 how-to/explanation question", "Can you explain how to write an invoice in QuickBooks?"],
  ["4 negated + show-only turn", "Don't send the invoice, just show me the totals"],
  ["5 retrieval/query turn", "Make a list of invoices that are overdue"],
  ["6 template request", "Generate an invoice template I can reuse"],
  ["7 client IS named (lowercase), service and amount given", "Write an invoice to acme corp for plumbing: $300"],
];
for (const [label, msg, prior] of FALSE_STOPS) {
  const miss = underSpecifiedInvoiceMissing(msg, prior === undefined ? undefined : { priorText: prior });
  check(`NOT intercepted — ${label}: "${msg}"`, miss.length === 0, JSON.stringify(miss));
}
// Case 7 specifically must not be asked for the client (acme corp IS named).
{
  const miss = underSpecifiedInvoiceMissing("Write an invoice to acme corp for plumbing: $300");
  check("case 7 is never asked 'which client it's for'", !miss.some((x) => /client/i.test(x)), JSON.stringify(miss));
}

// ── Positive controls: the original H-23 interception still fires ───────────
{
  const h23 = "hey can you send an invoice to the client for the job we finished last week";
  const miss = underSpecifiedInvoiceMissing(h23);
  check("H-23 under-specified ask IS still intercepted", miss.length > 0, JSON.stringify(miss));
  check("H-23 missing names client, job and amount",
    miss.some((x) => /client/i.test(x)) && miss.some((x) => /job|work/i.test(x)) && miss.some((x) => /amount|price|total/i.test(x)),
    JSON.stringify(miss));
  const bare = underSpecifiedInvoiceMissing("write an invoice");
  check("bare 'write an invoice' IS still intercepted", bare.length === 3, JSON.stringify(bare));
  const q = invoiceMissingQuestion(miss);
  check("the ask is specific and names the approval boundary",
    /client/i.test(q) && /approv|send/i.test(q) && !q.includes("What problem are you trying to solve?"), q);
  // Partial specification still asks only for what is missing.
  const onlyAmount = underSpecifiedInvoiceMissing("Write an invoice to Acme Corp for the kitchen plumbing repair");
  check("named client + job only asks for the missing amount",
    onlyAmount.length === 1 && /amount/i.test(onlyAmount[0]!), JSON.stringify(onlyAmount));
}

// ── Prior-conversation context is respected (#20926 item 4) ─────────────────
{
  // Follow-up after the facts were given in an earlier turn.
  const prior = "send an invoice to Acme Corp for the roof repair for $940";
  const followUp = underSpecifiedInvoiceMissing("now go ahead and write that invoice", { priorText: prior });
  check("follow-up respects facts from prior turns", followUp.length === 0, JSON.stringify(followUp));

  // The session's active draft already carries client + work + amount.
  const draft = ["# Invoice", "Bill to: Northfield Homes for the gutter cleaning, amount $420"].join("\n");
  const fromDraft = underSpecifiedInvoiceMissing("write the invoice", { priorText: draft });
  check("a new ask respects the active draft's facts", fromDraft.length === 0, JSON.stringify(fromDraft));

  // A placeholder bill-to is NOT a named client — the ask must still fire.
  const placeholderDraft = ["# Invoice", "Bill to: [Client Name]", "Amount: TBD"].join("\n");
  const placeholder = underSpecifiedInvoiceMissing("write the invoice", { priorText: placeholderDraft });
  check("a placeholder draft does not count as prior facts", placeholder.some((x) => /client/i.test(x)), JSON.stringify(placeholder));

  // Without context, an unnamed-client ask is still intercepted.
  const noContext = underSpecifiedInvoiceMissing("now go ahead and write that invoice");
  check("without context the client question still fires", noContext.some((x) => /client/i.test(x)), JSON.stringify(noContext));
}

// ── #20949 item 5: round-3 reproductions (buzzygrok) ────────────────────────
// Case 1: creation asks that merely mention a due date / late-payment terms
// must NOT be excluded as "retrieval" — they must ask for the missing facts.
{
  const dueFriday = underSpecifiedInvoiceMissing("Create an invoice that is due next Friday");
  check("case 1a 'due next Friday' ask IS intercepted and names the client",
    dueFriday.length > 0 && dueFriday.some((x) => /client/i.test(x)), JSON.stringify(dueFriday));
  const due30 = underSpecifiedInvoiceMissing("Create an invoice for a new client, due in 30 days");
  check("case 1b 'due in 30 days' ask IS intercepted and names the client",
    due30.length > 0 && due30.some((x) => /client/i.test(x)), JSON.stringify(due30));
  const lateTerms = underSpecifiedInvoiceMissing("Write an invoice and include late payment terms");
  check("case 1c 'late payment terms' ask IS intercepted: client + work + amount",
    lateTerms.some((x) => /client/i.test(x)) && lateTerms.some((x) => /job|work/i.test(x)) && lateTerms.some((x) => /amount|price|total/i.test(x)),
    JSON.stringify(lateTerms));
  // Negative controls: actual retrieval turns stay excluded.
  check("case 1 neg: 'Show me the invoices that are unpaid' still NOT intercepted",
    underSpecifiedInvoiceMissing("Show me the invoices that are unpaid").length === 0);
  check("case 1 neg: 'Find my overdue invoices' still NOT intercepted",
    underSpecifiedInvoiceMissing("Find my overdue invoices").length === 0);
}
// Case 2: generic phrases are not named clients.
{
  for (const [label, msg] of [
    ["2a", "I need to write an invoice"],
    ["2b", "Write an invoice to our client"],
    ["2c", "Write an invoice to the client"],
    ["2d", "Write an invoice to my client"],
    ["2e", "Write an invoice to a client"],
  ] as Array<[string, string]>) {
    const miss = underSpecifiedInvoiceMissing(msg);
    check(`case ${label} "${msg}" IS asked which client it's for`,
      miss.some((x) => /client/i.test(x)), JSON.stringify(miss));
  }
  const someone = underSpecifiedInvoiceMissing("Write an invoice to someone for plumbing $300");
  check("case 2f 'to someone' IS asked for the client (work + amount already given)",
    someone.length === 1 && /client/i.test(someone[0]!), JSON.stringify(someone));
  // Negative controls: SPECIFIC names still count (lowercase included).
  check("case 2 neg: 'Write an invoice to northfield homes for the gutter cleaning, $420' is complete",
    underSpecifiedInvoiceMissing("Write an invoice to northfield homes for the gutter cleaning, $420").length === 0);
  check("case 2 neg: 'Write an invoice to Acme Corp for plumbing: $300' never asks the client",
    !underSpecifiedInvoiceMissing("Write an invoice to Acme Corp for plumbing: $300").some((x) => /client/i.test(x)));
}
// Case 3: prior text fills facts ONLY when it is billing context — unrelated
// spending chatter must never become the invoice's work/amount.
{
  const lunchPrior = "I spent $20 for lunch today.";
  const miss = underSpecifiedInvoiceMissing("Create an invoice for the client", { priorText: lunchPrior });
  check("case 3 'for the client' with lunch prior asks client + work + amount",
    miss.some((x) => /client/i.test(x)) && miss.some((x) => /job|work/i.test(x)) && miss.some((x) => /amount|price|total/i.test(x)),
    JSON.stringify(miss));
  check("case 3 the $20 lunch is NOT silently used as the invoice amount",
    miss.some((x) => /amount|price|total/i.test(x)), JSON.stringify(miss));
  // Negative control: billing-relevant prior facts ARE respected.
  const billingPrior = "send an invoice to Acme Corp for the roof repair for $940";
  check("case 3 neg: billing prior still fills client/work/amount",
    underSpecifiedInvoiceMissing("Create an invoice for the client", { priorText: billingPrior }).length === 0);
}
// Case 4: a concrete-artifact reference ("based on the estimate") suppresses
// the questions ONLY when that artifact actually exists in the prior context.
{
  const noPrior = underSpecifiedInvoiceMissing("Create an invoice based on the estimate");
  check("case 4a 'based on the estimate' with EMPTY prior still asks for the facts",
    noPrior.length > 0 && noPrior.some((x) => /client/i.test(x)), JSON.stringify(noPrior));
  const lunchEstimate = underSpecifiedInvoiceMissing("Create an invoice based on the estimate", { priorText: "I spent $20 for lunch today." });
  check("case 4b 'based on the estimate' with NO estimate in prior still asks",
    lunchEstimate.length > 0, JSON.stringify(lunchEstimate));
  const withEstimate = underSpecifiedInvoiceMissing("Create an invoice based on the estimate", { priorText: "the estimate for the roof job is $940 for Acme Corp" });
  check("case 4 neg: 'based on the estimate' WITH the estimate in prior is NOT intercepted",
    withEstimate.length === 0, JSON.stringify(withEstimate));
}

// ── #1003 round 4 (buzzygrok #20965 item 4): owe-family billing context +
// conversation references with NO prior must still ask ────────────────────────
{
  const owePrior = "I did plumbing for Acme Corp and they owe $300.";
  // The exact reported regression: BOTH asks must pass through — the prior
  // turn supplies client (Acme Corp), work (plumbing) and amount ($300).
  check("round-4 'Create an invoice' with owe prior is NOT intercepted",
    underSpecifiedInvoiceMissing("Create an invoice", { priorText: owePrior }).length === 0,
    JSON.stringify(underSpecifiedInvoiceMissing("Create an invoice", { priorText: owePrior })));
  check("round-4 'Create an invoice from the details above' with owe prior is NOT intercepted",
    underSpecifiedInvoiceMissing("Create an invoice from the details above", { priorText: owePrior }).length === 0,
    JSON.stringify(underSpecifiedInvoiceMissing("Create an invoice from the details above", { priorText: owePrior })));
  // Present/plural/progressive receivable forms must all count as billing context.
  for (const prior of [
    "I did plumbing for Acme Corp and they owe us $300.",
    "I did plumbing for Acme Corp and he owes me $300.",
    "I did plumbing for Acme Corp and they owed $300.",
    "I did plumbing for Acme Corp and I'm still owing them $300.",
    "The plumbing job for Acme Corp is unpaid, $300.",
    "Balance due on the invoice to Acme Corp for plumbing: $300.",
  ]) {
    const miss = underSpecifiedInvoiceMissing("Create an invoice", { priorText: prior });
    check(`round-4 receivable form passes through: "${prior}"`, miss.length === 0, JSON.stringify(miss));
  }
  // Conversation-level references with NO prior context must ask for the
  // missing facts — the old `!prior.trim()` branch returned [] instead.
  for (const [label, ctx] of [
    ["undefined priorText", undefined],
    ['priorText: ""', { priorText: "" }],
  ] as Array<[string, { priorText?: string } | undefined]>) {
    const miss = underSpecifiedInvoiceMissing("Create an invoice from the details above", ctx);
    check(`round-4 'from the details above' with ${label} asks for the missing facts`,
      miss.length >= 2 && miss.some((x) => /client/i.test(x)) && miss.some((x) => /job|work/i.test(x)) && miss.some((x) => /amount|price|total/i.test(x)),
      JSON.stringify(miss));
  }
  // Other conversation-reference shapes with no prior must ask too.
  for (const msg of [
    "Create an invoice using those details",
    "Write an invoice from above",
  ]) {
    const miss = underSpecifiedInvoiceMissing(msg);
    check(`round-4 conversation reference "${msg}" with no prior asks`, miss.length > 0, JSON.stringify(miss));
  }
  // Negative controls: a conversation reference over NON-billing prior must
  // still ask — unrelated spending chatter never becomes the invoice facts.
  const lunchRef = underSpecifiedInvoiceMissing("Create an invoice from the details above", { priorText: "I spent $20 for lunch today." });
  check("round-4 'from the details above' over lunch prior still asks (amount not taken from $20 lunch)",
    lunchRef.length > 0 && lunchRef.some((x) => /amount|price|total/i.test(x)), JSON.stringify(lunchRef));
  const nonBillingFactPrior = underSpecifiedInvoiceMissing("Create an invoice from the details above", { priorText: "I met Acme Corp at the conference." });
  check("round-4 'from the details above' over non-billing prior still asks",
    nonBillingFactPrior.length > 0, JSON.stringify(nonBillingFactPrior));
  // Billing prior WITHOUT any client/work/amount fact must still ask too —
  // a bare mention of billing words is not substantive detail.
  const bareBilling = underSpecifiedInvoiceMissing("Create an invoice from the details above", { priorText: "the invoice topic came up" });
  check("round-4 conversation reference over fact-less billing prior still asks",
    bareBilling.length > 0, JSON.stringify(bareBilling));
}

// ── Server wiring: the call site passes conversation context ────────────────
{
  const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check("server.ts passes priorText (draft + recent user turns) to the predicate",
    /underSpecifiedInvoiceMissing\(message, \{ priorText: invoicePriorText \}\)/.test(serverSrc) &&
      /const invoicePriorText = \[/.test(serverSrc) &&
      /previousDraft \?\? ""/.test(serverSrc) &&
      /history\.filter\(\(h\) => h\.role === "user"\)/.test(serverSrc));
  check("server.ts still wires invoiceStop before interviewQuestion",
    /const invoiceMissing\s*=/.test(serverSrc) && /invoiceStop/.test(serverSrc));
  check("server.ts early return omits choice buttons on invoiceStop", /doorStop\s*\|\|\s*invoiceStop/.test(serverSrc));
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\n#20926 item 4 invoice-stop scope: all checks passed");