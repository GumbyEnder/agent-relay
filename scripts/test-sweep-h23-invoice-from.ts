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
import { applyExtractedDiscoveryValue, withoutRevokedDiscoveryFormTags } from "../src/lib/buzzy/interviewCapture";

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

// ── #20623 item 2: whole sender block, form-only discovery, heading detection ──
console.log("H-23 part 3: sender block under From, evidence limits, heading/number detection");
{
  const RECALLED = "THE NEW US SAFETY STANDARD FOR CEILINGS";
  const OWNER_EVIDENCE = "hey can you send an invoice to Northfield Homes for the ceiling job, $940\nSKYX Platforms Corp.";

  // Exact reported shape: untraceable recalled title on the line UNDER From.
  const UNDER_FROM = [
    "# INVOICE",
    "",
    "**From:** SKYX Platforms Corp.",
    RECALLED,
    "",
    "To: Northfield Homes",
    "Invoice Number: 1042",
    "Date: 2026-12-30",
    "Total: $940.00",
  ].join("\n");
  ok("looksLikeInvoice catches the bold From invoice", looksLikeInvoice(UNDER_FROM));
  const underSettled = settleInvoiceDraft(UNDER_FROM, {
    ownerWords: OWNER_EVIDENCE,
    searchTitles: [RECALLED],
  });
  ok("title under 'From: SKYX Platforms Corp.' no longer passes unchanged",
    underSettled.underSpecified && !!underSettled.ask && !underSettled.text.includes("SAFETY STANDARD"),
    JSON.stringify(underSettled));
  ok("under-From recalled title is reported in searchTitleSenders",
    underSettled.searchTitleSenders.includes(RECALLED));
  ok("the traced company line itself is kept in settled text",
    underSettled.text.includes("**From:** SKYX Platforms Corp."));

  // Legitimate profile address lines under From survive byte-identical.
  const PROFILE_ADDR = ["450 Brazos Street, Suite 210", "Austin, TX 78701"];
  const GOOD_WITH_ADDR = [
    "**From:** SKYX Platforms Corp.",
    ...PROFILE_ADDR,
    "",
    "To: Northfield Homes",
    "Invoice #: 1042",
    "Amount: $940",
  ].join("\n");
  const addrSettled = settleInvoiceDraft(GOOD_WITH_ADDR, {
    ownerWords: `${OWNER_EVIDENCE}\n${PROFILE_ADDR.join("\n")}`, // confirmed profile address facts
    searchTitles: [RECALLED],
  });
  ok("legitimate profile address lines under From are kept and unflagged",
    addrSettled.text === GOOD_WITH_ADDR && !addrSettled.underSpecified && addrSettled.strippedSenders.length === 0,
    JSON.stringify(addrSettled));

  // Label-only From line with traced name/address below it survives.
  const labelOnly = settleInvoiceDraft(
    ["From:", "SKYX Platforms Corp.", ...PROFILE_ADDR, "", "To: Northfield Homes", "Invoice Number: 1042"].join("\n"),
    { ownerWords: `${OWNER_EVIDENCE}\n${PROFILE_ADDR.join("\n")}` },
  );
  ok("label-only 'From:' with traced company + address block survives",
    labelOnly.text.includes("SKYX Platforms Corp.") && !labelOnly.underSpecified);

  // Inferred discovery value (no figures/dates, so discoveryTokensOwned would pass
  // it) must NOT trace as sender evidence when it is not in owner words/form answers.
  const inferredOnlySender = settleInvoiceDraft(
    ["# Invoice", "From: Skyward Inferred Ventures", "To: Northfield Homes", "Invoice #: 1042", "Amount: $940"].join("\n"),
    { ownerWords: "invoice Northfield Homes $940\ninvoice" }, // inferred value deliberately absent
  );
  ok("an untraceable inferred discovery sender is stripped (not trusted)",
    inferredOnlySender.strippedSenders.includes("Skyward Inferred Ventures") && inferredOnlySender.underSpecified);

  // Heading-only and invoice-number-only surfaces WITHOUT a From line are covered.
  const NO_FROM_PLACEHOLDER = [
    "# INVOICE",
    "",
    "To: [Client Name]",
    "Date: 2026-12-30",
    "Amount: $380.00",
  ].join("\n");
  ok("'# INVOICE' with 'To: [Client Name]' and no From line is detected as an invoice",
    looksLikeInvoice(NO_FROM_PLACEHOLDER));
  const noFromSettled = settleInvoiceDraft(NO_FROM_PLACEHOLDER, { ownerWords: "invoice for 380 dollars" });
  ok("...and turns into an ask naming the missing client (placeholder still caught without From)",
    noFromSettled.underSpecified && /client/i.test(noFromSettled.ask ?? ""));

  const INV_NUM_ONLY = ["Invoice Number: 1042", "Bill to: Northfield Homes", "Total: $380"].join("\n");
  ok("invoice-number field without From or heading is detected as an invoice", looksLikeInvoice(INV_NUM_ONLY));
  const invNumSettled = settleInvoiceDraft(INV_NUM_ONLY, { ownerWords: "invoice Northfield Homes $380" });
  ok("complete invoice-number-only invoice with no blanks is not turned into a false ask",
    !invNumSettled.underSpecified, JSON.stringify(invNumSettled));

  // Ordinary letters are NOT changed by the wider invoice detection.
  const PROSE_LETTER = [
    "Dear Sam,",
    "",
    "Thank you for paying invoice 1042. Your invoice number reference was helpful.",
    "Please find the details below.",
    "",
    "Best regards,",
    "Dana",
  ].join("\n");
  ok("ordinary letter mentioning invoice number in prose is NOT an invoice", !looksLikeInvoice(PROSE_LETTER));
  const ORDINARY_FROM_LETTER = ["From: Dana Whitfield", "To: Sam Rivera", "", "Dear Sam,", "Re: invoice 1042 payment", "Best, Dana"].join("\n");
  ok("letter with From + To + invoice reference and no invoice field is NOT an invoice", !looksLikeInvoice(ORDINARY_FROM_LETTER));

  // Server wiring pins: sender evidence never includes discoveryInOwnerText and
  // only includes jobDiscoveryForm-tagged form answers + owner-set profile fields.
  const blockStart = serverText.indexOf('      let profileText = "";\n      try {\n        const profile = await getProfile(sql, userId);');
  const blockEnd = serverText.indexOf("settleInvoiceDraft(invoiceSurface", blockStart);
  const invoiceEvidenceBlock = serverText.slice(blockStart, blockEnd);
  ok("server sender-evidence block located", blockStart >= 0 && blockEnd > blockStart);
  ok("server invoiceOwnerText excludes discoveryInOwnerText and discoveryTokensOwned",
    !invoiceEvidenceBlock.includes("discoveryInOwnerText") && !invoiceEvidenceBlock.includes("discoveryTokensOwned"),
    invoiceEvidenceBlock);
  ok("server invoiceOwnerText admits only jobDiscoveryForm-tagged form answers",
    /invoiceFormAnswers = Object\.entries\(\{ \.\.\.jobDiscovery, \.\.\.discoveryValues \}\)\s*\.filter\(\(\[id\]\) => jobDiscoveryForm\.has\(id\)\)/.test(invoiceEvidenceBlock));
  ok("server profile evidence filtered to owner-set ('you set this') fields",
    /\.filter\(\(f\) => f\.origin === "you set this"\)/.test(invoiceEvidenceBlock));
}

// ── #20641: extractor replaces a form-tagged value — tag (live + persisted) drops ──
console.log("H-23 part 4: form tag does not follow an extractor replacement");
{
  const FORM_COMPANY = "SKYX Platforms Corp.";
  const EXTRACTED_TITLE = "THE NEW US SAFETY STANDARD FOR CEILINGS";
  const OWNER_MESSAGE = "hey can you send an invoice to Northfield Homes for the job we finished last week";
  // Both pre-existing merge guards pass vacuously on EXTRACTED_TITLE: no date or
  // figure tokens to own, and the stored value has no date/figure tokens to drop.
  const dateOrFigure = /\d|jan(?:uary)?|monday/i;
  ok("precondition: token-overlap merge guards would pass this replacement",
    !dateOrFigure.test(EXTRACTED_TITLE) && !dateOrFigure.test(FORM_COMPANY));

  const discoveryValues: Record<string, string> = { parties: FORM_COMPANY };
  const jobDiscoveryForm = new Set<string>(["parties"]);
  let persistedKeys = new Set<string>(["parties"]);
  const revoked = new Set<string>();

  applyExtractedDiscoveryValue({
    slotId: "parties",
    value: EXTRACTED_TITLE,
    discoveryValues,
    formTags: jobDiscoveryForm,
    revokedFormTags: revoked,
  });
  ok("extractor replaced the value AND cleared the live form tag",
    discoveryValues.parties === EXTRACTED_TITLE && !jobDiscoveryForm.has("parties"));

  // Same invoiceFormAnswers filter server.ts uses for sender evidence.
  const invoiceFormAnswers = () =>
    Object.entries(discoveryValues).filter(([id]) => jobDiscoveryForm.has(id)).map(([, v]) => v);
  ok("invoiceFormAnswers is now EMPTY after the extractor replacement",
    invoiceFormAnswers().length === 0, JSON.stringify(invoiceFormAnswers()));

  const INV = [
    "# INVOICE",
    "**From:** SKYX Platforms Corp.",
    EXTRACTED_TITLE,
    "To: Northfield Homes",
    "Invoice Number: 1042",
    "Total: $940",
  ].join("\n");
  const settledAfterMerge = settleInvoiceDraft(INV, {
    ownerWords: [OWNER_MESSAGE, ...invoiceFormAnswers()].join("\n"),
    searchTitles: [EXTRACTED_TITLE],
  });
  ok("replaced value no longer launders the recalled title under From (turns into ask, title removed)",
    settledAfterMerge.underSpecified && !settledAfterMerge.text.includes("SAFETY STANDARD"));

  // Persisted tag: simulate persistJourneyData writing pruned discovery_form, then reload on a later turn.
  const keptPersisted = withoutRevokedDiscoveryFormTags(persistedKeys, revoked);
  persistedKeys = new Set(keptPersisted);
  const reloadedFormTag = new Set<string>(keptPersisted);
  ok("persisted data.discovery_form pruned the replaced slot (and reload never re-tags it)",
    keptPersisted.length === 0 && !reloadedFormTag.has("parties"));
  const reloadedDiscoveryValues: Record<string, string> = { parties: EXTRACTED_TITLE };
  const reloadedFormAnswers = Object.entries(reloadedDiscoveryValues).filter(([id]) => reloadedFormTag.has(id)).map(([, v]) => v);
  ok("later-turn invoiceFormAnswers after reload still excludes the model-written value",
    reloadedFormAnswers.length === 0);

  // Untouched slots keep their persisted form tags; same-turn capture tags are never persisted via this path.
  const mixedKept = withoutRevokedDiscoveryFormTags(["parties", "end_goal"], new Set(["parties"]));
  ok("unrelated form-tagged slots keep their tag when pruned", mixedKept.length === 1 && mixedKept[0] === "end_goal");

  // Source pins on server.ts merge + persist wiring.
  const mergeStart = serverText.indexOf("const mergeExtracted = async (");
  const mergeEnd = serverText.indexOf("if (surface !== \"voice\")", mergeStart);
  const mergeBody = serverText.slice(mergeStart, mergeEnd);
  ok("mergeExtracted assigns discovery values only through applyExtractedDiscoveryValue",
    mergeBody.includes("applyExtractedDiscoveryValue({") && !mergeBody.includes("discoveryValues[slotId] = val"), mergeBody.slice(0, 400));
  const persistStart = serverText.indexOf("const persistJourneyData = async () => {");
  const persistEnd = serverText.indexOf("const preTurnDiscovery", persistStart);
  const persistBody = serverText.slice(persistStart, persistEnd);
  ok("persistJourneyData prunes persisted discovery_form without persisting live jobDiscoveryForm set",
    persistBody.includes("withoutRevokedDiscoveryFormTags(persistedDiscoveryFormKeys, jobDiscoveryFormRevoked)") &&
      !persistBody.includes("discovery_form: [...jobDiscoveryForm]"));

  // #20680 follow-up: persistJourneyData must commit discovery values and the
  // pruned discovery_form tag set in ONE UPDATE, never two separate UPDATEs.
  ok("persistJourneyData issues exactly one UPDATE buzzy_jobs",
    (persistBody.match(/UPDATE buzzy_jobs/g) || []).length === 1,
    String((persistBody.match(/UPDATE buzzy_jobs/g) || []).length));
  await (async () => {
    const runPersist = (initialData: Record<string, unknown>, failSql: boolean) => {
      const queries: string[] = [];
      const params: unknown[][] = [];
      const fakeSql = (_strings: TemplateStringsArray, ...vals: unknown[]) => {
        queries.push(_strings.join("?"));
        params.push(vals);
        if (failSql) return Promise.reject(new Error("simulated single-statement failure"));
        // Simulate Postgres shallow `||` merge of the JSON patch argument.
        const patchIdx = vals.findIndex((v) => typeof v === "string" && v.includes('"discovery"'));
        const patch = JSON.parse(String(vals[patchIdx]));
        Object.assign(initialData, patch);
        return Promise.resolve([]);
      };
      const revoked = new Set(["parties"]);
      const persistedKeysLive = new Set(["parties", "end_goal"]);
      const persistFnBody = persistBody.slice(0, persistBody.indexOf("\n  };\n") + 6);
      const fn = new Function(
        "sql", "journeyDiscovery", "discoveryValues", "slotValues", "jobDiscoverySkipped",
        "STATEMENT_IDS", "jobId", "userId", "jobDiscoveryFormRevoked", "persistedDiscoveryFormKeys",
        "withoutRevokedDiscoveryFormTags", "console",
        `${persistFnBody.replace(/: (?:Record<string, [a-z]+>|string\[\])/g, "")} return persistJourneyData;`,
      ) as (...a: unknown[]) => () => Promise<void>;
      const persist = fn(
        fakeSql, [{ id: "parties" }], { parties: EXTRACTED_TITLE }, {}, new Set(), [],
        "job-1", "user-1", revoked, persistedKeysLive,
        withoutRevokedDiscoveryFormTags, { warn: () => {} },
      );
      return persist().then(() => ({ queries, params, initialData, revoked, persistedKeysLive }));
    };
    await runPersist({ discovery_form: ["parties", "end_goal"] }, false).then((r) => {
      ok("single UPDATE applies discovery + pruned discovery_form together and clears in-memory revoked state",
        r.queries.length === 1 && r.queries[0].includes("UPDATE buzzy_jobs") &&
          (r.initialData.discovery_form as string[]).join(",") === "end_goal" &&
          (r.initialData.discovery as Record<string, string>).parties === EXTRACTED_TITLE &&
          r.revoked.size === 0 && r.persistedKeysLive.size === 1 && r.persistedKeysLive.has("end_goal"),
        JSON.stringify({ n: r.queries.length, data: r.initialData }));
    });
    await runPersist({ discovery_form: ["parties"] }, true).then((r) => {
      ok("when the single UPDATE fails, persisted data and in-memory tag state stay untouched",
        r.queries.length === 1 && r.initialData.discovery === undefined &&
          (r.initialData.discovery_form as string[]).join(",") === "parties" &&
          r.revoked.has("parties") && r.persistedKeysLive.has("parties"));
    });
  })();
}

if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exit(1);
}
console.log("\nH-23 invoice-from-provenance guard: all checks passed");