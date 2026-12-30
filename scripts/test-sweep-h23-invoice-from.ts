#!/usr/bin/env tsx
import { readFileSync } from "node:fs";
/**
 * H-23 — an under-specified invoice must never print placeholders, and its
 * From/sender line may only carry the owner's own words or confirmed
 * profile facts — never a title `search_my_work` recalled.
 *
 * The live failure this pins: "write an invoice" asked without job/client
 * specifics produced a deliverable whose From line read
 * "THE NEW US SAFETY STANDARD FOR CEILINGS" (a document title the search
 * had recalled this turn) and whose fields were [Client Name] /
 * [Your Company] / TBD.
 *
 * Part 1 shows the PRE-FIX gap deterministically: none of the existing
 * guards catch that shape — `withoutPlaceholderExamples` only trims an
 * "e.g." clause inside brackets, `stripBracketBlanks` only runs on a
 * printable turn, and `replyNamesSearchWorkHit` only checks that a recall
 * reply NAMES a hit (it never forbids a hit from becoming a sender).
 * Part 2 shows the new invoiceGuard closes both halves: the recalled title
 * is stripped from the From line, the placeholder invoice is turned into an
 * ask for the missing facts, an owner-stated sender survives untouched, and
 * non-invoice surfaces (a letter opening "From: Dana") are not touched.
 */
import { withoutPlaceholderExamples } from "../src/lib/buzzy/placeholderText";
import { stripBracketBlanks } from "../src/lib/buzzy/replyGuards";
import { replyNamesSearchWorkHit } from "../src/lib/buzzy/replyGuards";
import { looksLikeInvoice, settleInvoiceDraft } from "../src/lib/buzzy/invoiceGuard";

let failed = 0;
function ok(name: string, cond: boolean, detail?: string) {
  if (cond) console.log("PASS  " + name);
  else { failed++; console.error("FAIL  " + name + (detail ? ` — ${detail}` : "")); }
}

// ── The exact failing shape from the H-23 report ─────────────────────────
const BAD_INVOICE = [
  "# Invoice",
  "",
  "From: THE NEW US SAFETY STANDARD FOR CEILINGS",
  "Bill to: [Client Name]",
  "Date: [Date]",
  "Amount: TBD",
  "",
  "Your Company: [Your Company]",
].join("\n");

const OWNER_WORDS = "write an invoice please"; // under-specified: no job, no client, no sender
const SEARCH_TITLES = ["THE NEW US SAFETY STANDARD FOR CEILINGS", "Old fence quote"];

console.log("H-23 part 1: the pre-fix guards let the failing shape through");
{
  // withoutPlaceholderExamples only removes an "e.g." clause INSIDE brackets.
  ok("withoutPlaceholderExamples leaves the placeholder invoice untouched",
    withoutPlaceholderExamples(BAD_INVOICE) === BAD_INVOICE);
  // stripBracketBlanks (H-09) only runs on a PRINTABLE turn, it only handles
  // bracket blanks — "TBD" is not a bracket blank, so even there the shape
  // half-survives, and it never turns the invoice into an ask.
  const printable = stripBracketBlanks(BAD_INVOICE);
  ok("stripBracketBlanks leaves TBD behind and never asks (printable-only, blanks-only)",
    printable.includes("TBD") && !printable.includes("[Client Name]"));
  // The #880 guard checks a recall reply NAMES a hit — it happily accepts a
  // hit title anywhere in the reply, including the From line.
  ok("replyNamesSearchWorkHit accepts the recalled title as a sender (no provenance rule)",
    replyNamesSearchWorkHit(BAD_INVOICE, SEARCH_TITLES.map((title) => ({ title, type: "document" }))));
}

console.log("H-23 part 2: invoiceGuard closes both halves");
{
  ok("the failing shape is detected as an invoice", looksLikeInvoice(BAD_INVOICE));

  const settled = settleInvoiceDraft(BAD_INVOICE, { ownerWords: OWNER_WORDS, searchTitles: SEARCH_TITLES });

  // (a) sender provenance: the recalled document title is never sender
  // evidence — the From line is stripped and reported as a recalled title.
  ok("the recalled search title is stripped from the From line",
    settled.strippedSenders.length === 1 && settled.strippedSenders[0] === "THE NEW US SAFETY STANDARD FOR CEILINGS",
    JSON.stringify(settled.strippedSenders));
  ok("the stripped sender is reported as a recalled search title",
    settled.searchTitleSenders[0] === "THE NEW US SAFETY STANDARD FOR CEILINGS");
  ok("no recalled title survives in the settled text", !settled.text.includes("SAFETY STANDARD"));

  // (b) placeholders: the invoice is under-specified, so it becomes an ask
  // for the missing job/client facts instead of printing blanks.
  ok("the invoice is flagged under-specified", settled.underSpecified);
  ok("the ask names the missing facts (sender, client, date, company, TBD)",
    !!settled.ask &&
      /who the invoice is from/i.test(settled.ask) &&
      /client/i.test(settled.ask) &&
      /date/i.test(settled.ask) &&
      /company/i.test(settled.ask) &&
      /TBD/i.test(settled.ask),
    settled.ask ?? "no ask");
  ok("placeholder-only lines do not survive in the settled text",
    !/\[Client Name\]|\[Your Company\]|\[Date\]|TBD/.test(settled.text), settled.text);
  ok("the company placeholder line is removed too", !settled.text.includes("Your Company:"));

  // A sender the owner DID state survives, and a fully specified invoice is
  // left byte-identical — the guard never fires on good work.
  const GOOD_INVOICE = [
    "# Invoice",
    "",
    "From: Acme Roofing",
    "Bill to: Northfield Homes",
    "Date: 2026-12-30",
    "Amount: $940",
  ].join("\n");
  const good = settleInvoiceDraft(GOOD_INVOICE, {
    ownerWords: "invoice Acme Roofing to Northfield Homes, 30 December, $940, ceiling repair",
    searchTitles: SEARCH_TITLES,
  });
  ok("an owner-stated sender survives and the invoice is not flagged",
    good.text === GOOD_INVOICE && !good.underSpecified && good.strippedSenders.length === 0,
    JSON.stringify({ text: good.text, underSpecified: good.underSpecified }));

  // Confirmed profile/company facts count as sender evidence even when the
  // owner's message alone does not carry the name.
  const profiled = settleInvoiceDraft(GOOD_INVOICE, {
    ownerWords: "invoice Northfield Homes, 30 December, $940",
    searchTitles: [],
  });
  // "Acme Roofing" is not in the owner's words here — it must be stripped
  // unless the confirmed profile carries it; simulate the profile path by
  // putting the business name in the evidence the server assembles.
  ok("a sender absent from owner words AND profile is stripped",
    profiled.strippedSenders.length === 1 && profiled.strippedSenders[0] === "Acme Roofing");
  const profiledOk = settleInvoiceDraft(GOOD_INVOICE, {
    ownerWords: "invoice Northfield Homes, 30 December, $940\nAcme Roofing", // confirmed profile fact
    searchTitles: [],
  });
  ok("a sender carried by the confirmed profile survives",
    profiledOk.text === GOOD_INVOICE && !profiledOk.underSpecified);

  // Non-invoice surfaces are untouched: a letter opening "From: Dana" with
  // no invoice mark is not caught by this guard.
  const LETTER = "From: Dana Whitfield\n\nDear Sir,\n\nI write about the fence.\n";
  ok("a letter with a From line but no invoice mark is not an invoice", !looksLikeInvoice(LETTER));
  ok("settleInvoiceDraft on a non-invoice letter is a no-op when not invoked",
    !looksLikeInvoice(LETTER)); // server.ts only calls settle inside looksLikeInvoice

  // An invoice whose sender IS owner-stated but which still carries a
  // placeholder field is still an ask — placeholders never ship.
  const mixed = settleInvoiceDraft(
    ["From: Acme Roofing", "Bill to: [Client Name]", "Amount: $940"].join("\n"),
    { ownerWords: "Acme Roofing invoice $940", searchTitles: [] },
  );
  ok("an owner-stated sender survives while the placeholder field still triggers the ask",
    mixed.strippedSenders.length === 0 && mixed.underSpecified && /client/i.test(mixed.ask ?? ""));

  // Bold-markdown sender shapes are caught too ("**From:** Title").
  const bold = settleInvoiceDraft(
    ["**Invoice**", "", "**From:** THE NEW US SAFETY STANDARD FOR CEILINGS", "Bill to: [Client Name]"].join("\n"),
    { ownerWords: "write an invoice", searchTitles: SEARCH_TITLES },
  );
  ok("a bold From line with a recalled title is stripped",
    bold.strippedSenders[0] === "THE NEW US SAFETY STANDARD FOR CEILINGS" && bold.underSpecified,
    JSON.stringify(bold.strippedSenders));
}

// Source-level: under-specified invoice asks are routed into refusedSaveTurn via
// refusedSaveRequest (with renderedDocText/renderedDocument cleared), leaving
// saveTurnNoDelivery's pinned definition and all its gates intact.
const serverText = readFileSync("src/lib/buzzy/server.ts", "utf8");
ok("server.ts keeps saveTurnNoDelivery definition byte-pinned",
  /const saveTurnNoDelivery = refusedSaveTurn \|\| memorySaveTurn;/.test(serverText));
ok("invoiceUnderSpecifiedAsk flags refusedSaveRequest + clears rendered artifacts before refusedSaveTurn",
  /if \(invoiceUnderSpecifiedAsk\) \{\s*refusedSaveRequest = true;\s*renderedDocText = null;\s*renderedDocument = null;\s*\}[\s\S]{0,80}const refusedSaveTurn =/.test(serverText));
ok("under-specified branch sets invoiceUnderSpecifiedAsk and cleanReply = settled.ask",
  /invoiceUnderSpecifiedAsk = true;\s*cleanReply = settled\.ask;/.test(serverText));

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nH-23 invoice-from-provenance guard: all checks passed");