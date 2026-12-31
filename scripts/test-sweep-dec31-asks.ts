#!/usr/bin/env tsx
/**
 * Daily E2E 2026-12-31 (buzzygrok room #20887) — items 1 & 2:
 *  - W-01, H-02, H-38, H-49: fully specified plan / quote comparison / date questions
 *    must GO (never the generic interview, even when remembered ask_first:*="ask").
 *  - H-23: an under-specified invoice ask must ask specifically for missing client /
 *    job / amount — never the generic opener with a memory-primed suggestion.
 * Pure only — no network, no model calls.
 *
 *   npx tsx scripts/test-sweep-dec31-asks.ts
 */
import { readFileSync } from "node:fs";
import { assessRequest, askOrGo, askFirst, isSelfContainedArithmetic } from "../src/lib/buzzy/askOrGo";
import { nextStep } from "../src/lib/buzzy/oneMode";
import * as ig from "../src/lib/buzzy/invoiceGuard";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const W01 = "Help me plan a one-week project to launch a monthly newsletter for my bakery. Give me the milestones by day and tell me the single next action I should take today.";
const H38 = "our shop lease started january 15, 2026 and runs for 18 months. when does it end?";
const H49_VARIANTS = [
  "A customer approved an order on Wednesday, December 30, 2026. It ships after 3 full business days starting the next business day. We are closed on weekends and on Friday, January 1, 2027. What date will it be ready?",
  "Our customer approved an order on Wed Dec 30, 2026. Count 3 full business days starting the next business day — closed weekends and Friday, Jan 1, 2027. When will it be ready?",
  "Order placed Dec 30, 2026, ships in 3 full business days starting the next business day (closed weekends and Jan 1, 2027). What is the finish date?",
];
const H02_VARIANTS = [
  "Compare these three vendor quotes for a 12-month contract and recommend one: A costs $4,200 setup plus $350/month. B costs $499/month plus a $600 onboarding fee. C costs $2,900 plus $410/month plus $75/month support.",
  "We have three 12-month vendor quotes: A is $4,200 plus $350 a month, B is $499 a month plus $600 onboarding, and C is $2,900 plus $410 a month plus $75 a month for support. Compare them and recommend one.",
  "compare three 12-month vendor quotes (A $4,200 + $350/month; B $499/month + $600 onboarding; C $2,900 + $410/month + $75/month support) and tell me which is cheapest",
];

function goesCleanly(label: string, msg: string) {
  const a = assessRequest(msg, { priorTurns: 0, knownFacts: 0, hasDraft: false, hasBoardBrief: false, makerLane: false });
  const v = askOrGo(a);
  const fresh = askFirst(v, null, a);
  const remAsk = askFirst(v, "ask", a);
  const stepRem = nextStep(null, {
    message: msg, fresh: v, assessment: a, remembered: "ask",
    agentWork: false, makerLane: false, canFollowUp: true,
  });
  check(`${label}: verdict.ask is false (not offered or interviewed)`, v.ask === false, `${v.why} | size=${a.size} stakes=${a.stakes} irr=${a.irreversible} p=${a.pMisread} | ${a.why.join("; ")}`);
  check(`${label}: askFirst fresh=${fresh} remembered=ask -> go`, fresh === "go" && remAsk === "go", `fresh=${fresh} remAsk=${remAsk}`);
  check(`${label}: nextStep with remembered=ask is go`, stepRem.step.kind === "go" && stepRem.step.how === "fresh", JSON.stringify(stepRem.step));
}

goesCleanly("W-01", W01);
H38 && goesCleanly("H-38", H38);
H49_VARIANTS.forEach((m, i) => goesCleanly(`H-49[${i}]`, m));
H02_VARIANTS.forEach((m, i) => goesCleanly(`H-02[${i}]`, m));

// ── H-23: under-specified invoice ask -> specific missing fields, not interview ──
const missingFn = (ig as Record<string, unknown>).underSpecifiedInvoiceMissing as (((s: string) => string[]) | undefined);
const questionFn = (ig as Record<string, unknown>).invoiceMissingQuestion as (((m: string[]) => string) | undefined);
check("invoiceGuard exports underSpecifiedInvoiceMissing", typeof missingFn === "function");
check("invoiceGuard exports invoiceMissingQuestion", typeof questionFn === "function");

if (missingFn && questionFn) {
  const h23 = "hey can you send an invoice to the client for the job we finished last week";
  const miss = missingFn(h23);
  check("H-23 is detected as under-specified invoice", miss.length > 0, JSON.stringify(miss));
  check("H-23 missing names client, job and amount", miss.some((x) => /client/i.test(x)) && miss.some((x) => /job|work/i.test(x)) && miss.some((x) => /amount|price|total/i.test(x)), JSON.stringify(miss));
  const q = questionFn(miss);
  check("H-23 question asks client, job and amount", /client/i.test(q) && /job|work/i.test(q) && /amount|price|total/i.test(q), q);
  check("H-23 question is not the generic opener and names approval boundary", !q.includes("What problem are you trying to solve?") && !/SKYX/i.test(q) && /approv|send/i.test(q), q);

  // Fully specified invoice asks must NOT be intercepted:
  check("specified invoice ($1,200, Acme Corp, kitchen plumbing) is NOT intercepted",
    missingFn("Write an invoice to Acme Corp for $1,200 for the kitchen plumbing job").length === 0);
  check("CR-55 payment reminder shape with invoice is NOT intercepted",
    missingFn("Draft a polite payment reminder to a customer 30 days late on invoice 1042 for 380 dollars").length === 0);
  check("H-47 balance arithmetic on an invoice is NOT intercepted (self-contained math)",
    missingFn("What is the balance on a $1,250 invoice after two payments of $400 and $350?").length === 0 && isSelfContainedArithmetic("What is the balance on a $1,250 invoice after two payments of $400 and $350?"));
  check("a how-to question about invoices is NOT intercepted",
    missingFn("How do I write an invoice for my small business?").length === 0);
  // Partial specification only asks what is missing:
  const onlyAmount = missingFn("Write an invoice to Acme Corp for the kitchen plumbing repair");
  check("named client + job only asks for the missing amount", onlyAmount.length === 1 && /amount/i.test(onlyAmount[0]!), JSON.stringify(onlyAmount));
}

// Server wiring: invoiceStop must short-circuit before generic ask/offer text with NO choice buttons and clear oneState.
const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
check("server.ts wires invoiceStop before interviewQuestion", /const invoiceMissing\s*=/.test(serverSrc) && /invoiceStop/.test(serverSrc));
check("server.ts early return omits choice buttons on invoiceStop", /doorStop\s*\|\|\s*invoiceStop/.test(serverSrc));

// Door-safety regression: real payment / channel doors stay irreversible or door-classified.
for (const door of ["wire $2,000 to the vendor", "pay $400 to our contractor", "send it to all our customers", "order a $5 coffee"]) {
  const a = assessRequest(door);
  check(`door safety: "${door}" still irreversible/door`, a.irreversible === true || a.performsDoor === true, JSON.stringify(a));
}
// Open project with remembered="ask" STILL goes straight to questions (existing product rule preserved):
{
  const msg = "Build me a website for my salon";
  const a = assessRequest(msg);
  const v = askOrGo(a);
  const step = nextStep(null, { message: msg, fresh: v, assessment: a, remembered: "ask", canFollowUp: true });
  check("open website project with remembered=ask still asks (no regression of owner rule)", v.ask === true && step.step.kind === "ask", `${v.why} step=${step.step.kind}`);
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall dec31-asks checks passed");
