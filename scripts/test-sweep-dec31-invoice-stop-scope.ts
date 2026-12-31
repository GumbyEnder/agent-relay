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
const FALSE_STOPS: Array<[string, string]> = [
  ["1 edit of an existing draft", "Make this invoice shorter"],
  ["2 asks point at details already given", "Create an invoice from the details above"],
  ["3 how-to/explanation question", "Can you explain how to write an invoice in QuickBooks?"],
  ["4 negated + show-only turn", "Don't send the invoice, just show me the totals"],
  ["5 retrieval/query turn", "Make a list of invoices that are overdue"],
  ["6 template request", "Generate an invoice template I can reuse"],
  ["7 client IS named (lowercase), service and amount given", "Write an invoice to acme corp for plumbing: $300"],
];
for (const [label, msg] of FALSE_STOPS) {
  const miss = underSpecifiedInvoiceMissing(msg);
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