#!/usr/bin/env tsx
/**
 * H-47 follow-up (Daily E2E 2026-12-31, buzzygrok #20887 item 5):
 * pure balance answer "$500" was right, but carried a broken unrequested citation
 * fragment: "Source)/07:_Accounting_Applications/7.04:_Invoicing_-_Terms_of_Payment_and_Cash_Discounts".
 * Pure tests — no network, no model.
 *
 *   npx tsx scripts/test-sweep-h47-citation-fragment.ts
 */
import { stripCitationMarkers, stripUnreadCitations } from "../src/lib/buzzy/replyGuards";
import { needsWebPrepass } from "../src/lib/buzzy/webPrepass";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const FRAG = "Source)/07:_Accounting_Applications/7.04:_Invoicing_-_Terms_of_Payment_and_Cash_Discounts";

const appended = `The balance on the invoice is $500 ($1,250 minus $400 minus $350).\n\n${FRAG}`;
const afterAppend = stripCitationMarkers(appended);
check("exact H-47 fragment after $500 paragraph removed", !afterAppend.includes("Source)") && !afterAppend.includes("_Accounting_Applications"), afterAppend);
check("balance answer text survives intact", afterAppend.includes("$500") && afterAppend.startsWith("The balance"), afterAppend);

const inline = `Your balance is $500 ${FRAG}.`;
const afterInline = stripCitationMarkers(inline);
check("inline fragment with preceding space removed cleanly", !afterInline.includes("Source)") && afterInline.includes("Your balance is $500."), JSON.stringify(afterInline));

check("standalone fragment line removed", stripCitationMarkers(`${FRAG}\n\nYour balance is $500.`).trim() === "Your balance is $500.", stripCitationMarkers(`${FRAG}\n\nYour balance is $500.`));
check("parenthesised variant (Source)/… removed", !stripCitationMarkers(`Balance is $500 (${FRAG}`).includes("07:_Accounting"), stripCitationMarkers(`Balance is $500 (${FRAG}`));
check("bracket variant [Source]/… removed", !stripCitationMarkers(`Balance is $500 [${FRAG}`).includes("07:_Accounting"), stripCitationMarkers(`Balance is $500 [${FRAG}`));

// Must NOT touch ordinary prose or code:
const prose = "The source of the $500 figure is your invoice and the two payments, not a web page.";
check("ordinary word 'source' prose untouched", stripCitationMarkers(prose) === prose);
const codeFence = "```\n" + FRAG + "\n```";
check("code block content untouched", stripCitationMarkers(codeFence).includes(FRAG), stripCitationMarkers(codeFence));
const inlineCode = `Use this label \`${FRAG}\` verbatim.`;
check("inline code span untouched", stripCitationMarkers(inlineCode).includes(FRAG), stripCitationMarkers(inlineCode));

// Earned real Source: URL line behaviour is unchanged (still judged by stripUnreadCitations):
const realUrl = "https://example.com/terms";
const cited = `Your balance is $500.\n\nSource: ${realUrl}`;
check("earned Source: URL survives stripCitationMarkers + stripUnreadCitations", stripUnreadCitations(stripCitationMarkers(cited), [realUrl]).includes(realUrl));
check("unearned Source: URL still dropped on a no-web turn by stripUnreadCitations", !stripUnreadCitations(stripCitationMarkers(cited), []).includes("example.com"));

// H-47 does not trigger the research pre-pass on its own: no web lookup needed for a self-contained sum.
check("H-47 balance ask has web pre-pass OFF (needsWebPrepass=false)", needsWebPrepass({
  message: "What is the balance on a $1,250 invoice after two payments of $400 and $350?",
  lockdown: false, orchestrating: false, surface: "text", wantsLibraryFile: false,
} as Parameters<typeof needsWebPrepass>[0]) === false);

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall H-47 citation-fragment checks passed");
