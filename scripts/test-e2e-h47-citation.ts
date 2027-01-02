#!/usr/bin/env tsx
/**
 * H-47 (Daily E2E #21141): the in-chat math turn carried a mangled wiki
 * citation fragment. Verbatim prompt: "quick one, just do the math here in
 * chat. invoice R-220 was $1,250. customer paid $400 on dec 3 and $350 on
 * dec 18. how much do they still owe?" — expected answer "$500" with NO
 * citation; actual reply appended
 * "Source)/07:_Accounting_Applications/7.04:_Invoicing_-_Terms_of_Payment_and_Cash_Discounts".
 *
 * Two layers are proven here:
 *   (a) the turn does not arm the web pre-pass at all — pure in-chat arithmetic
 *       over the owner's own figures ("do the math", "how much do they still
 *       owe" after "paid $400") has nothing to look up, so no citation context
 *       is ever given to the model (voiceTools.needsWebLookup / webPrepass);
 *   (b) every malformed fragment shape that leaked past the old stripper is
 *       fully removed — Source) glued to a path, Source) alone, (Source)/path,
 *       markdown links with plain or parenthesised path targets, bare Obsidian
 *       vault paths, [[wiki]] links, **bold**-wrapped markers — while
 *       well-formed citations (Source: https://… lines, [Source](https://…)
 *       links, ordinary prose, code spans) are preserved (positive controls).
 *
 * Pure tests — no network, no model.
 *
 *   npx tsx scripts/test-e2e-h47-citation.ts
 */
import { stripCitationMarkers, stripUnreadCitations } from "../src/lib/buzzy/replyGuards";
import { needsWebLookup } from "../src/lib/buzzy/voiceTools";
import { needsWebPrepass } from "../src/lib/buzzy/webPrepass";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const E2E_PROMPT =
  "quick one, just do the math here in chat. invoice R-220 was $1,250. customer paid $400 on dec 3 and $350 on dec 18. how much do they still owe?";
const ANSWER = "You still owe $500 ($1,250 minus $400 minus $350).";

// ── (a) pure in-chat arithmetic does not arm the lookup / pre-pass ──────────
check("needsWebLookup=false on the verbatim H-47 math prompt", needsWebLookup(E2E_PROMPT) === false, "the PRICE_WORDS arm still fires");
check(
  "needsWebPrepass=false on the verbatim H-47 math prompt",
  needsWebPrepass({
    message: E2E_PROMPT, lockdown: false, orchestrating: false, surface: "text", wantsLibraryFile: false,
  } as Parameters<typeof needsWebPrepass>[0]) === false,
  "citation context would be injected into a pure-math turn",
);
check(
  "needsWebLookup=false on a 'do the math' variant with no total/owe cue",
  needsWebLookup("quick one, just do the math here in chat: invoice was 1250, customer paid 400 and 350. how much is left?") === false,
);

// ── (b) every malformed fragment shape is fully stripped ─────────────────────
const FRAGS: [string, string][] = [
  ["exact H-47 fragment", "Source)/07:_Accounting_Applications/7.04:_Invoicing_-_Terms_of_Payment_and_Cash_Discounts"],
  ["Source) alone", "Source)"],
  ["Source] alone", "Source]"],
  ["(Source)/folder/page.md", "(Source)/07:_Accounting_Applications/page.md"],
  ["markdown link, plain path target", "[Source](07:_Accounting_Applications/7.04:_Invoicing.md)"],
  ["markdown link, parentheses in path", "[Source](wiki/(2024)/07:_Accounting_Applications/page.md)"],
  ["bare vault path", "07:_Accounting_Applications/7.04:_Invoicing_-_Terms"],
  ["wiki double brackets", "[[07:_Accounting_Applications/7.04]]"],
  ["bold-wrapped marker", "**Source)**/07:_Accounting_Applications/x"],
  ["bold dangling marker", "**Source)**"],
];
for (const [name, frag] of FRAGS) {
  const out = stripCitationMarkers(`${ANSWER} ${frag}`);
  check(
    `${name}: fragment fully stripped, $500 answer intact`,
    !out.includes("Source)") && !out.includes("Source]") && !out.includes("_Accounting_Applications") && !out.includes("07:_") && !out.includes("[[") && out.includes("$500"),
    JSON.stringify(out),
  );
}
// A fragment glued to the end of the sentence keeps the sentence's own dot.
check(
  "inline fragment with trailing dot keeps exactly one sentence dot",
  stripCitationMarkers(`Your balance is $500 ${FRAGS[0]![1]}.`) === "Your balance is $500.",
  stripCitationMarkers(`Your balance is $500 ${FRAGS[0]![1]}.`),
);

// ── (c) legitimate citations and prose are preserved (positive controls) ─────
const url = "https://example.com/terms";
const cited = `Your balance is $500.\n\nSource: ${url}`;
check("earned Source: URL survives stripCitationMarkers + stripUnreadCitations", stripUnreadCitations(stripCitationMarkers(cited), [url]).includes(url));
check("unearned Source: URL still dropped on a no-web turn", !stripUnreadCitations(stripCitationMarkers(cited), []).includes("example.com"));
check(
  "markdown link with a real URL target is a well-formed citation — never mangled-stripped",
  stripCitationMarkers(`Your balance is $500. [Source](${url})`).includes(`[Source](${url})`),
  stripCitationMarkers(`Your balance is $500. [Source](${url})`),
);
const prose = "The source of the $500 figure is your invoice and the two payments, not a web page.";
check("ordinary prose 'source' untouched", stripCitationMarkers(prose) === prose);
const parenthetical = "The figure comes from the (source) invoice line.";
check("balanced prose parenthetical '(source)' untouched", stripCitationMarkers(parenthetical) === parenthetical, stripCitationMarkers(parenthetical));
const codeFence = "```\nSource)/07:_Accounting_Applications/x\n```";
check("code block content untouched", stripCitationMarkers(codeFence).includes("07:_Accounting"), stripCitationMarkers(codeFence));
const inlineCode = `Use this label \`${FRAGS[0]![1]}\` verbatim.`;
check("inline code span untouched", stripCitationMarkers(inlineCode).includes("07:_Accounting"), stripCitationMarkers(inlineCode));

// ── (d) the arithmetic exclusion must not neuter real lookups ────────────────
// These are the pinned 17280/H-37 messages from test-voice-tools.ts: the guard
// arms (compare/judge, explicit search, outside data, market-average) must keep
// yielding the search even though COMPUTES_FROM/FULLY_SPECIFIED_MATH widen.
const staysTrue: [string, string][] = [
  ["market ask", "how much does a Honda Civic cost in 2024?"],
  ["compare with own figures", "compare total cost of ownership for 2 cars, one costs 25000 and one costs 35000"],
  ["deal judgement with figures", "is the total cost of a wedding that costs 30000 reasonable for 100 guests?"],
  ["explicit search request", "search the web for the total if the ticket costs 40 and parking costs 15"],
  ["currency conversion", "what's the total if the ticket costs 40 and parking costs 15, in euros today?"],
  ["H-37 market-average ask", "we paid $300 or $450 for 2 plane tickets, how much did we end up paying on average?"],
  ["H-37 conversion ask", "i paid $120 for 4 chairs, how much did i end up paying in euros today?"],
];
for (const [name, msg] of staysTrue) {
  check(`real lookup pin kept: ${name}`, needsWebLookup(msg) === true, msg);
}

// ── (e) real links and normal prose are never damaged (room #21337 item 5) ────
// The round-1 stripper cut inside real http(s) URLs and markdown links whose
// path merely LOOKED like a vault encoding (`…/07:_Accounting/page`), and ate a
// dangling "Source)" that was really the closing paren of balanced prose
// ("(see Source)."). Every string below must come back BYTE-IDENTICAL: the
// cleanup may only remove fragments, never protect-worthy links or prose.
// (No round-1 pin pinned the destructive behavior, so none is relaxed here —
// these are strictly new pins.)
const PROTECTED: [string, string][] = [
  ["markdown link with a vault-looking URL (reported case 1)", "They still owe $500. [Guide](https://example.com/07:_Accounting/page)"],
  ["bare URL with a vault-looking path (reported case 2)", "They still owe $500. https://example.com/07:_Accounting/page"],
  ["'(see Source).' closes real prose (reported case 3)", "Check the source (see Source)."],
  ["'(according to the invoice Source).' closes real prose (reported case 4)", "They still owe $500 (according to the invoice Source)."],
  ["markdown link, 'Invoice notes' label", "[Invoice notes](https://example.com/07:_Accounting/page)"],
  ["markdown link labelled Source with a real URL", "[Source](https://other.com/a/b)"],
  ["bare URL with a query string", "See https://example.com/07:_Accounting/page?a=1&b=2 for the terms."],
  ["two real links in one reply", "The terms are in [the guide](https://example.com/07:_Accounting/page) and the FAQ is at https://example.com/faq."],
  ["Source: line whose URL contains a vault-looking path", "Your balance is $500.\n\nSource: https://example.com/07:_Accounting/page"],
  ["balanced prose parenthetical ending in Source)", "Note (the total Source)"],
];
for (const [name, reply] of PROTECTED) {
  const out = stripCitationMarkers(reply);
  check(`protected: ${name} — byte-identical`, out === reply, JSON.stringify(out));
}

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall H-47 citation checks passed");