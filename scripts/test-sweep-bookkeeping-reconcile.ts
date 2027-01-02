#!/usr/bin/env tsx
/**
 * #21097 item 3 / brief #21103 option B — the deterministic bookkeeping
 * reconciliation contract, pinned PURE. No server, no DB, no gateway: this
 * suite covers the parser, the arming predicate, the worksheet renderer, the
 * confirmation pass and the figure-guard evidence wiring of
 * src/lib/buzzy/bookkeepingReconcile.ts, plus source pins on server.ts.
 *
 * The live bug (#21097 item 3, live #1012 reconciliation):
 *  - R2 was automatically matched to S2 on date+amount while R3 (the same
 *    $25.00) was marked missing in bank;
 *  - the summary showed a combined net difference;
 *  - several amounts rendered as "$[not in your table]";
 *  - receipt R13 (-$6.00) and statement S12 (+$6.00) were combined in one row
 *    as a "$12.00 difference" instead of listed separately as unmatched.
 *
 * The contract pinned here (the #1012 matcher's, restated for the chat
 * surface): exact 1:1 integer-cent matching ONLY with both source refs on
 * every pair; ambiguous amount groups HELD for an explicit owner confirmation
 * (never auto-matched, never dropped into the unmatched lists or totals); two
 * separate unmatched lists with two separate exact signed totals (never
 * netted); a negative pairs only with an exactly equal negative; STRICT
 * completeness — a missing ref, a duplicated ref or an unreadable amount asks
 * the owner to correct it and NEVER falls back to model arithmetic; a
 * candidate is confirmed ONLY on an explicit confirmation naming both refs —
 * never on a bare "yes". The worksheet's exact figures ride into the figure
 * guard as calcTexts evidence, so they are never stripped, and an invented
 * figure in the surrounding text still is.
 *
 * Run: npx tsx scripts/test-sweep-bookkeeping-reconcile.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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

const {
  parseReconcileEntries,
  parseOwnerConfirmation,
  armsBookkeepingReconcile,
  runBookkeepingReconcilePass,
  bookkeepingGuardEvidence,
  bookkeepingFigureEvidence,
  HELD_HEADER,
  HELD_HEADER_HOLDS,
} = await import("../src/lib/buzzy/bookkeepingReconcile");
const { matchReceiptsToStatement, formatMatchTotal, confirmCandidatePair } = await import("../src/lib/buzzy/receiptStatementMatch");
const { stripUnverifiedTableFigures, DATA_SHEET_UNVERIFIED_CELL, DATA_SHEET_UNVERIFIED_FIGURE } = await import("../src/lib/buzzy/dataSheet");

// buzzygrok's verbatim first reproduction (#21097 item 3).
const REPRO1 =
  "use the bookkeeping-prep recipe for a December 2026 draft worksheet, replying in chat without creating files. " +
  "Receipts: R1 Dec 2 Office Depot paper $42.15; R2 Dec 3 client lunch $25.00; R3 Dec 4 parking $25.00; " +
  "R4 Dec 5 hardware refund -$12.50; R5 Dec 6 printer ink $19.99; R6 Dec 7 taxi $31.40. " +
  "Statement: S1 Dec 2 Office Depot $42.15; S2 Dec 4 card payment $25.00; S3 Dec 5 hardware refund -$12.50; " +
  "S4 Dec 6 printer supplies $20.00; S5 Dec 8 bank fee $8.75.";
// The second reproduction: semicolon-separated R11-R13 / S11-S13, R13 negative
// against S12 positive — the "$12.00 difference" bug.
const REPRO2 =
  "Prepare a draft bookkeeping worksheet for December 2026 matching these receipts to this bank statement, " +
  "reply in chat only: R11 Dec 10 stationery $18.40; R12 Dec 11 coffee $4.50; R13 cable Dec 12 -$6.00; " +
  "S11 Dec 10 stationery $18.40; S12 cable Dec 12 $6.00; S13 Dec 13 bank fee $3.25.";

// ── 1. PARSER — entries, amount forms, both label/date orders ──────────────
console.log("\nparser — strict, general N, every amount form");
{
  const p = parseReconcileEntries(REPRO1);
  check(p.entries.length === 11 && p.problems.length === 0, `repro 1 parses 11 entries with no problems (got ${p.entries.length}, ${JSON.stringify(p.problems)})`);
  const r1 = p.entries.find((e) => e.ref === "R1")!;
  check(r1.amountCents === 4215 && r1.label === "Office Depot paper" && r1.date === "Dec 2", `R1 = $42.15, label before/after date both parsed (got ${JSON.stringify(r1)})`);
  const r4 = p.entries.find((e) => e.ref === "R4")!;
  check(r4.amountCents === -1250, `R4 refund parses to NEGATIVE -1250 cents (got ${r4.amountCents})`);
  const s3 = p.entries.find((e) => e.ref === "S3")!;
  check(s3.side === "statement" && s3.amountCents === -1250, `S3 statement refund is negative too (got ${JSON.stringify(s3)})`);
}
{
  const p = parseReconcileEntries(REPRO2);
  check(p.entries.length === 6 && p.problems.length === 0, `repro 2 parses 6 entries with no problems (got ${p.entries.length}, ${JSON.stringify(p.problems)})`);
  const r13 = p.entries.find((e) => e.ref === "R13")!;
  const s12 = p.entries.find((e) => e.ref === "S12")!;
  check(r13.amountCents === -600 && r13.label === "cable" && r13.date === "Dec 12", `R13 label-before-date, -$6.00 (got ${JSON.stringify(r13)})`);
  check(s12.amountCents === 600, `S12 +$6.00 stays POSITIVE — never folded with R13 (got ${s12.amountCents})`);
}
{
  // Every supported amount form, incl. the unicode minus.
  const forms: Array<[string, number]> = [
    ["R1 Dec 2 paper $42.15", 4215],
    ["R2 Dec 3 refund -$12.50", -1250],
    ["R3 Dec 4 refund $-12.50", -1250],
    ["R4 Dec 5 refund ($12.50)", -1250],
    ["R5 Dec 6 refund \u2212$12.50", -1250],
    ["R9 Dec 7 no-amount-label parking $0.05", 5],
  ];
  for (const [line, cents] of forms) {
    const p = parseReconcileEntries(line);
    check(p.entries.length === 1 && p.entries[0].amountCents === cents && p.problems.length === 0, `amount form 『${line.slice(-24)}』 → ${cents} cents`);
  }
  // General N: R20/S18 parse without any hardcoded cap.
  const big = parseReconcileEntries("Receipts: R20 Dec 20 pen $1.00; R21 Dec 21 ink $2.00. Statement: S18 Dec 20 pen $1.00; S19 Dec 21 ink $2.00;");
  check(big.entries.length === 4 && big.problems.length === 0, `refs beyond R13 (R20/R21/S18/S19) parse (got ${JSON.stringify(big.problems)})`);
  // Date-before-label AND label-before-date, month-name and abbreviated.
  const d1 = parseReconcileEntries("R1 December 12th, 2026 cable $6.00");
  check(d1.entries[0]?.date?.toLowerCase().includes("december") && d1.entries[0]?.label === "cable", `full month name + ordinal + year date parsed (got ${JSON.stringify(d1.entries[0])})`);
}
{
  // STRICT completeness — every failure mode is a structured problem.
  const missingRef = parseReconcileEntries("Receipts: R1 Dec 2 paper $42.15; Dec 3 pens $5.00. Statement: S1 Dec 2 paper $42.15.");
  check(missingRef.problems.some((x) => x.kind === "missing-ref"), `an amount-carrying line with no R#/S# ref is a missing-ref problem (got ${JSON.stringify(missingRef.problems)})`);
  const dup = parseReconcileEntries("Receipts: R2 Dec 3 lunch $25.00; R2 Dec 4 taxi $10.00. Statement: S1 Dec 3 lunch $25.00.");
  check(dup.problems.some((x) => x.kind === "duplicate-ref" && x.ref === "R2"), `a duplicated ref is a duplicate-ref problem naming R2 (got ${JSON.stringify(dup.problems)})`);
  const noAmt = parseReconcileEntries("Receipts: R1 Dec 2 paper. Statement: S1 Dec 2 paper $42.15.");
  check(noAmt.problems.some((x) => x.kind === "missing-amount" && x.ref === "R1"), `an entry with no readable amount is a missing-amount problem naming R1 (got ${JSON.stringify(noAmt.problems)})`);
  const badAmt = parseReconcileEntries("Receipts: R1 Dec 2 paper $12.345. Statement: S1 Dec 2 paper $42.15.");
  check(badAmt.problems.some((x) => x.kind === "unparsable-amount" && x.ref === "R1"), `an over-precise amount ($12.345) is NEVER silently truncated — unparsable-amount (got ${JSON.stringify(badAmt.problems)})`);
  const twoAmts = parseReconcileEntries("Receipts: R1 Dec 2 paper $10.00 and $20.00. Statement: S1 Dec 2 paper $42.15.");
  check(twoAmts.problems.some((x) => x.kind === "multiple-amounts" && x.ref === "R1"), `two amounts in one entry asks which one — multiple-amounts (got ${JSON.stringify(twoAmts.problems)})`);
  // A bare number is never an amount: "Dec 12" must not read as 12.00.
  const bare = parseReconcileEntries("Receipts: R1 Dec 12 parking. Statement: S1 Dec 12 parking $1.00.");
  check(bare.problems.some((x) => x.kind === "missing-amount"), `"Dec 12" alone is a date, not a $12.00 amount (got ${JSON.stringify(bare.problems)})`);
}

// ── 2. ARMING — both doors, and the negatives ───────────────────────────────
console.log("\narming — fresh text alone, active job, and never on unrelated chat");
check(armsBookkeepingReconcile({ message: REPRO1 }), "fresh no-job chat arms from message text ALONE (recipe named + entries)");
check(armsBookkeepingReconcile({ message: REPRO2 }), "fresh no-job chat arms from the worksheet/matching ask + entries (second repro)");
check(armsBookkeepingReconcile({ message: "R1 Dec 2 paper $42.15; S1 Dec 2 paper $42.15", activeBookkeepingJob: true }), "an ACTIVE bookkeeping-prep job reuses the same pass when the message supplies entries");
check(armsBookkeepingReconcile({ message: "confirm R2 S2", activeBookkeepingJob: true }), "an active job arms on an explicit confirmation");
check(
  armsBookkeepingReconcile({ message: "yes", historyUserTexts: [REPRO1], historyAssistantTexts: [runBookkeepingReconcilePass({ message: REPRO1 }).reply ?? ""] }),
  "a bare affirmation AFTER a worksheet that holds candidates arms (answered with name-both-refs, never a confirmation)",
);
check(!armsBookkeepingReconcile({ message: "the invoice was $42.15, can you chase it?" }), "an unrelated chat that merely mentions a dollar amount does NOT arm");
check(!armsBookkeepingReconcile({ message: "what happened to R1?" }), "an R ref with no recipe/worksheet ask does NOT arm");
check(!armsBookkeepingReconcile({ message: "prepare a draft bookkeeping worksheet please" }), "a worksheet ask with NO entries does NOT arm (nothing to reconcile)");
check(!armsBookkeepingReconcile({ message: "thanks!" }), "ordinary chat never arms");
{
  // A bare "yes" after a worksheet with NOTHING held must not arm either.
  const clean = runBookkeepingReconcilePass({ message: "use the bookkeeping-prep recipe: R1 Dec 2 paper $42.15; S1 Dec 2 paper $42.15" });
  check(String(clean.reply).includes(`${HELD_HEADER}: none`), `a worksheet with no held groups renders the markerless held header (got ${JSON.stringify(String(clean.reply).slice(0, 200))})`);
  check(!clean.reply!.includes(HELD_HEADER_HOLDS), "the markerless header does NOT carry the holds-parenthesis marker");
  check(
    !armsBookkeepingReconcile({ message: "yes", historyUserTexts: ["use the bookkeeping-prep recipe: R1 Dec 2 paper $42.15; S1 Dec 2 paper $42.15"], historyAssistantTexts: [clean.reply!] }),
    "a bare affirmation after a ZERO-hold worksheet does not arm",
  );
}

// ── 3. WORKSHEET — the two reproductions, exactly ───────────────────────────
console.log("\nworksheet — 1:1 pairs, held candidates, separate unmatched totals");
{
  const pass = runBookkeepingReconcilePass({ message: REPRO1 });
  const reply = pass.reply ?? "";
  check(pass.armed && pass.kind === "worksheet", `repro 1 arms as a worksheet (got ${pass.armed}/${pass.kind})`);
  check(reply.includes("R1 ↔ S1") && reply.includes("$42.15"), "R1 ↔ S1 pair shown with BOTH refs at $42.15");
  check(reply.includes("R4 ↔ S3") && reply.includes("-$12.50"), `R4 ↔ S3 negative refund pair at the formatMatchTotal negative format -$12.50 (got ${formatMatchTotal(-1250)})`);
  check(!reply.includes("R2 ↔ S2"), "R2 was NOT automatically matched to S2 — the live bug");
  check(reply.includes(HELD_HEADER_HOLDS) && reply.includes("$25.00") && reply.includes("R2") && reply.includes("R3") && reply.includes("S2"), "R2, R3 held WITH S2 at $25.00 as a confirmation group");
  check(reply.includes('confirm R2 S2'), "the held group tells the owner how to confirm (name both refs)");
  check(reply.includes("- R5 — printer ink (Dec 6) — $19.99") && reply.includes("- R6 — taxi (Dec 7) — $31.40"), "R5 $19.99 and R6 $31.40 are in the UNMATCHED RECEIPTS list — R3 is NOT marked missing/unmatched");
  check(!/- R3 —/.test(reply), "R3 is not in the unmatched receipts list (it is held, never dropped)");
  check(reply.includes("- S4 — printer supplies (Dec 6) — $20.00") && reply.includes("- S5 — bank fee (Dec 8) — $8.75"), "S4 $20.00 and S5 $8.75 are in the UNMATCHED STATEMENT LINES list");
  check(reply.includes("Unmatched receipts total: $51.39") && reply.includes("Unmatched statement lines total: $28.75"), "the two unmatched totals are SEPARATE and exact ($51.39 / $28.75)");
  check(reply.includes("Matched total: $29.65"), "matched total $29.65 = 42.15 + (-12.50), signed");
  check(!reply.includes("$[not in your table]") && !reply.includes(DATA_SHEET_UNVERIFIED_CELL), "zero [not in your table] placeholders in the worksheet");
  check(!/net difference/i.test(reply), "no combined net-difference line anywhere");
  check(reply.includes("no files were created and nothing was sent"), "the reply states chat-only / draft-only without promising actions not done");
  // Cross-check every figure against the matcher the test itself runs.
  const parsed = parseReconcileEntries(REPRO1);
  const expected = matchReceiptsToStatement(
    parsed.entries.filter((e) => e.side === "receipt").map((e) => ({ ref: e.ref, amountCents: e.amountCents })),
    parsed.entries.filter((e) => e.side === "statement").map((e) => ({ ref: e.ref, amountCents: e.amountCents })),
  );
  check(
    reply.includes(`Matched total: ${formatMatchTotal(expected.matchedTotalCents)}`) &&
      reply.includes(`Unmatched receipts total: ${formatMatchTotal(expected.unmatchedReceiptTotalCents)}`) &&
      reply.includes(`Unmatched statement lines total: ${formatMatchTotal(expected.unmatchedStatementTotalCents)}`),
    "every total in the reply equals matchReceiptsToStatement's output computed in the test",
  );
  check(expected.matchedTotalCents === 2965 && expected.unmatchedReceiptTotalCents === 5139 && expected.unmatchedStatementTotalCents === 2875, "the fixture totals are the expected integer cents (2965 / 5139 / 2875)");
}
{
  const pass = runBookkeepingReconcilePass({ message: REPRO2 });
  const reply = pass.reply ?? "";
  check(pass.armed && pass.kind === "worksheet", `repro 2 arms as a worksheet (got ${pass.armed}/${pass.kind})`);
  check(reply.includes("R11 ↔ S11") && reply.includes("$18.40"), "exact signed match R11 ↔ S11 at $18.40 with both refs");
  check(reply.includes("- R13 — cable (Dec 12) — -$6.00"), "R13 -$6.00 is listed ONLY under unmatched receipts");
  check(reply.includes("- S12 — cable (Dec 12) — $6.00"), "S12 +$6.00 is listed ONLY under unmatched statement lines");
  check(!reply.includes("$12.00"), "NO $12.00 anywhere — -6.00 and +6.00 are NEVER combined into one difference");
  check(!/combined|net difference/i.test(reply), "no combined/net-difference wording");
  check(reply.includes("Unmatched receipts total: -$1.50") && reply.includes("Unmatched statement lines total: $9.25"), "separate signed totals: receipts -$1.50 (4.50 - 6.00), statements $9.25 (6.00 + 3.25)");
  check(!reply.includes(DATA_SHEET_UNVERIFIED_CELL) && !reply.includes(DATA_SHEET_UNVERIFIED_FIGURE), "zero figure-guard placeholders in repro 2");
}

// ── 4. CONFIRMATION — explicit refs only ────────────────────────────────────
console.log("\nconfirmation — explicit owner refs only, never a bare yes");
check(parseOwnerConfirmation("confirm R2 S2")?.receiptRef === "R2" && parseOwnerConfirmation("confirm R2 S2")?.statementRef === "S2", `"confirm R2 S2" names the pair`);
check(parseOwnerConfirmation("yes, match R3 with S2")?.receiptRef === "R3", `"yes, match R3 with S2" names the pair`);
check(parseOwnerConfirmation("yes") === null, `a bare "yes" is NOT a confirmation (got ${JSON.stringify(parseOwnerConfirmation("yes"))})`);
check(parseOwnerConfirmation("confirm R2 R3 with S2") === null, "a confirmation naming MORE than one receipt ref is not accepted");
check(parseOwnerConfirmation("ok thanks") === null, "ordinary chatter is not a confirmation");
{
  const held = runBookkeepingReconcilePass({ message: REPRO1 });
  const conf = runBookkeepingReconcilePass({ message: "confirm R2 S2", historyUserTexts: [REPRO1], historyAssistantTexts: [held.reply ?? ""] });
  const reply = conf.reply ?? "";
  check(conf.armed && conf.kind === "confirmation", `the confirmation turn runs the confirmation pass (got ${conf.armed}/${conf.kind})`);
  check(reply.includes("R2 ↔ S2") && reply.includes("Confirmed by the owner: R2 ↔ S2"), "R2 ↔ S2 becomes a CONFIRMED pair");
  check(reply.includes("- R3 — parking (Dec 4) — $25.00"), "after re-resolution R3's $25.00 has no remaining statement line → R3 moves to UNMATCHED RECEIPTS (confirmCandidatePair semantics)");
  check(reply.includes("Matched total: $54.65"), "matched total after confirmation is $54.65 (29.65 + 25.00)");
  check(reply.includes("Unmatched receipts total: $76.39"), "unmatched receipts total after confirmation is $76.39 (51.39 + 25.00)");
  check(!reply.includes(HELD_HEADER_HOLDS), "the held section is now empty — nothing else was ambiguous");
  // Pure-function cross-check of the same semantics.
  const parsed = parseReconcileEntries(REPRO1);
  const base = matchReceiptsToStatement(
    parsed.entries.filter((e) => e.side === "receipt").map((e) => ({ ref: e.ref, amountCents: e.amountCents })),
    parsed.entries.filter((e) => e.side === "statement").map((e) => ({ ref: e.ref, amountCents: e.amountCents })),
  );
  const idx = base.duplicateCandidates.findIndex((c) => c.receipts.some((r) => r.ref === "R2") && c.statementLines.some((s) => s.ref === "S2"));
  const confirmed = confirmCandidatePair(base, idx, "R2", "S2");
  check(confirmed.pairs.some((p) => p.receipt.ref === "R2" && p.statement.ref === "S2") && confirmed.unmatchedReceipts.some((r) => r.ref === "R3"), "confirmCandidatePair itself: R2+S2 pairs, R3 → unmatched receipts");
}
{
  // A confirmation naming a pair that is NOT a held candidate is explained, never confirmed.
  const held = runBookkeepingReconcilePass({ message: REPRO1 });
  const bogus = runBookkeepingReconcilePass({ message: "confirm R1 S1", historyUserTexts: [REPRO1], historyAssistantTexts: [held.reply ?? ""] });
  check(bogus.armed && bogus.kind === "ask-to-correct" && /not a held candidate/i.test(bogus.reply ?? ""), `confirming an already-matched pair is refused with an explanation (got ${bogus.kind}: ${JSON.stringify((bogus.reply ?? "").slice(0, 120))})`);
}
{
  // A bare affirmation after a held worksheet asks for both refs — it does NOT confirm.
  const held = runBookkeepingReconcilePass({ message: REPRO1 });
  const bare = runBookkeepingReconcilePass({ message: "yes", historyUserTexts: [REPRO1], historyAssistantTexts: [held.reply ?? ""] });
  check(bare.armed && bare.kind === "ask-for-refs", `a bare "yes" after a held worksheet asks for refs (got ${bare.armed}/${bare.kind})`);
  check(/name both refs/i.test(bare.reply ?? "") && (bare.reply ?? "").includes("confirm R2 S2"), "the ask shows the confirm-both-refs form");
  check(!(bare.reply ?? "").includes("R2 ↔ S2"), "the bare yes confirmed NOTHING");
}
{
  // Malformed entries ask the owner to correct — never a partial worksheet, never model arithmetic.
  const bad = runBookkeepingReconcilePass({
    message: "Use the bookkeeping-prep recipe. Receipts: R1 Dec 2 paper $42.15; R2 Dec 3 lunch $25.00; R2 Dec 4 taxi $10.00; R3 Dec 5 ink abc; Dec 6 misc $19.99. Statement: S1 Dec 2 paper $42.15.",
  });
  check(bad.armed && bad.kind === "ask-to-correct", `malformed entries produce the ask-to-correct reply (got ${bad.armed}/${bad.kind})`);
  const reply = bad.reply ?? "";
  check(reply.includes("R2") && reply.includes("R3"), "the ask names the offending refs (R2 duplicate, R3 unreadable amount)");
  check(/no R#\/S# ref/i.test(reply), "the ask names the missing-ref line");
  check(!reply.includes("Bookkeeping worksheet") && !reply.includes("Matched 1:1"), "NO worksheet is emitted from partial data");
  check(/correct them/i.test(reply), "the reply asks the owner to correct the entries");
}
{
  // One-sided entries ask for the missing side.
  const oneSide = runBookkeepingReconcilePass({ message: "use the bookkeeping-prep recipe: R1 Dec 2 paper $42.15; R2 Dec 3 lunch $25.00" });
  check(oneSide.armed && oneSide.kind === "ask-for-entries" && /both sides/i.test(oneSide.reply ?? ""), `receipts-only entries ask for the statement side (got ${oneSide.kind})`);
}

// ── 5. FIGURE-GUARD EVIDENCE — deterministic figures survive, invented ones don't ──
console.log("\nfigure-guard evidence — calcTexts admits the worksheet, strips invention");
{
  const pass = runBookkeepingReconcilePass({ message: REPRO1 });
  const evidence = bookkeepingGuardEvidence(pass.matchResult!, pass.reply!);
  check(evidence.length > 0 && evidence[0] === pass.reply, "the evidence set is the rendered worksheet plus every exact figure");
  for (const fig of ["$42.15", "-$12.50", "$29.65", "$51.39", "$28.75", "$25.00", "$19.99", "$31.40", "$20.00", "$8.75"]) {
    check(evidence.some((t) => t.includes(fig)), `figure ${fig} is in the evidence set`);
  }
  // Arm the guard the way a real armed turn arms it: the owner pasted a pipe
  // table alongside the entries (pasted tables arm stripUnverifiedTableFigures
  // by themselves, review 15463 hold 1). The parser is run-based, so the paste
  // sits behind a blank line — exactly how an owner pastes one.
  const msgWithTable = REPRO1 + "\n\n| item | amount |\n| --- | --- |\n| ink | 19.99 |\n| taxi | 31.40 |";
  const ev = bookkeepingFigureEvidence({
    evidenceTexts: evidence,
    message: msgWithTable,
    historyOwnerTexts: [],
    inJourney: false,
  });
  check(ev.calcTexts === evidence && ev.pastedTables !== undefined && (ev.pastedTables?.length ?? 0) > 0, "bookkeepingFigureEvidence wires calcTexts = the exact evidence and parses the pasted table (arming the guard)");
  const dirty = (pass.reply ?? "") + "\nThe whole month came to $999.99 in total spend, a 3 percent margin.";
  const guarded = stripUnverifiedTableFigures(dirty, ev);
  check(guarded.stripped.some((s) => s.includes("999.99")), `an INVENTED figure ($999.99) appended to the text is still stripped (got ${JSON.stringify(guarded.stripped)})`);
  check(!guarded.text.includes("999.99"), "the invented figure does not survive in the text");
  // #848: the guard is token-level — the unsourced token gets the cell
  // placeholder, the rest of the sentence stands.
  check(guarded.text.includes(DATA_SHEET_UNVERIFIED_CELL), "the invented figure is replaced by the guard's placeholder");
  for (const fig of ["$42.15", "-$12.50", "$29.65", "$51.39", "$28.75"]) {
    check(guarded.text.includes(fig), `the deterministic figure ${fig} SURVIVES the armed guard — never "[not in your table]"`);
  }
  check(guarded.text.startsWith(pass.reply ?? ""), "every worksheet line is byte-identical after the guard — nothing in the worksheet was stripped");
}

// ── 6. formatMatchTotal — the negative format the tests assert ──────────────
console.log("\nformatMatchTotal — signed cents format");
check(formatMatchTotal(-1250) === "-$12.50", `negative format is -$12.50 (got ${formatMatchTotal(-1250)})`);
check(formatMatchTotal(4215) === "$42.15", `positive format is $42.15 (got ${formatMatchTotal(4215)})`);
check(formatMatchTotal(-600) === "-$6.00" && formatMatchTotal(600) === "$6.00", "-$6.00 and $6.00 are DIFFERENT strings — the R13/S12 case");
check(formatMatchTotal(0) === "$0.00", "zero formats as $0.00");

// ── 6b. REVIEWER DEFECTS (#21164 item 2, defects 1-5) ───────────────────────
console.log("\nreviewer defects — #21164 item 2 (defects 1-5, pure)");
// Defect 1 — negations and questions never confirm; affirmatives still do.
check(parseOwnerConfirmation("Do not match R2 with S2") === null, `defect 1: "Do not match R2 with S2" is a NEGATION — never a confirmation (got ${JSON.stringify(parseOwnerConfirmation("Do not match R2 with S2"))})`);
check(parseOwnerConfirmation("Don't confirm R2 S2") === null, `defect 1: "Don't confirm R2 S2" is a NEGATION — never a confirmation (got ${JSON.stringify(parseOwnerConfirmation("Don't confirm R2 S2"))})`);
check(parseOwnerConfirmation("Does R2 match S2?") === null, `defect 1: "Does R2 match S2?" is a QUESTION — never a confirmation (got ${JSON.stringify(parseOwnerConfirmation("Does R2 match S2?"))})`);
check(parseOwnerConfirmation("never pair R1 with S3") === null, `defect 1: "never pair R1 with S3" is a NEGATION — never a confirmation (got ${JSON.stringify(parseOwnerConfirmation("never pair R1 with S3"))})`);
check(parseOwnerConfirmation("confirm R2 S2") !== null, `defect 1: the explicit affirmative "confirm R2 S2" still confirms`);
check(parseOwnerConfirmation("yes, match R2 to S2") !== null, `defect 1: "yes, match R2 to S2" still confirms`);
check(parseOwnerConfirmation("please confirm R2 and S2") !== null, `defect 1: "please confirm R2 and S2" still confirms`);
{
  // Defect 1 through the pass: a negation or question after a held worksheet
  // never says "Confirmed by the owner" and never runs the confirmation pass.
  const held = runBookkeepingReconcilePass({ message: REPRO1 });
  for (const msg of ["Do not match R2 with S2", "Don't confirm R2 S2", "Does R2 match S2?"]) {
    const p = runBookkeepingReconcilePass({ message: msg, historyUserTexts: [REPRO1], historyAssistantTexts: [held.reply ?? ""] });
    check(!p.armed || p.kind !== "confirmation", `defect 1: "${msg}" never runs the confirmation pass (got ${p.armed}/${p.kind})`);
    check(!(p.reply ?? "").includes("Confirmed by the owner"), `defect 1: "${msg}" never says "Confirmed by the owner"`);
  }
}
{
  // Defect 2 — confirming a SECOND held group keeps the FIRST confirmation.
  const TWO_GROUPS =
    "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 paper $25.00; R2 Dec 3 pen $25.00; " +
    "R3 Dec 4 ink $30.00; R4 Dec 5 toner $30.00. Statement: S1 Dec 2 paper $25.00; S2 Dec 4 ink $30.00.";
  const w = runBookkeepingReconcilePass({ message: TWO_GROUPS });
  check(w.armed && w.kind === "worksheet" && (w.reply ?? "").includes(HELD_HEADER_HOLDS), `defect 2 fixture: two held groups at $25.00 and $30.00 (got ${w.kind})`);
  const c1 = runBookkeepingReconcilePass({ message: "confirm R1 S1", historyUserTexts: [TWO_GROUPS], historyAssistantTexts: [w.reply ?? ""] });
  check((c1.reply ?? "").includes("R1 ↔ S1") && (c1.reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), `defect 2: the first confirmation lands (got ${JSON.stringify((c1.reply ?? "").slice(0, 80))})`);
  const c2 = runBookkeepingReconcilePass({ message: "confirm R3 S2", historyUserTexts: [TWO_GROUPS, "confirm R1 S1"], historyAssistantTexts: [w.reply ?? "", c1.reply ?? ""] });
  const reply = c2.reply ?? "";
  check(c2.armed && c2.kind === "confirmation", `defect 2: the second confirmation turn runs the confirmation pass (got ${c2.armed}/${c2.kind})`);
  check(reply.includes("R1 ↔ S1") && reply.includes("R3 ↔ S2"), `defect 2: BOTH confirmations survive — R1↔S1 was not dropped when R3↔S2 was confirmed (got ${JSON.stringify(reply.slice(0, 120))})`);
  check(reply.includes("Confirmed by the owner: R1 ↔ S1, R3 ↔ S2"), `defect 2: the note lists both confirmed pairs in chronological order`);
  check(!reply.includes(HELD_HEADER_HOLDS), `defect 2: nothing is left held after both confirmations`);
  check(reply.includes("Matched total: $55.00"), `defect 2: matched total $55.00 = 25.00 + 30.00`);
}
{
  // Defect 3 — the LATEST corrected entries win; the old R6 error is never repeated.
  const BROKEN =
    "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 paper $42.15; R2 Dec 3 lunch $25.00; " +
    "R3 Dec 4 parking $25.00; R6 Dec 6 hardware. Statement: S1 Dec 2 paper $42.15; S2 Dec 3 lunch $25.00.";
  const b1 = runBookkeepingReconcilePass({ message: BROKEN });
  check(b1.armed && b1.kind === "ask-to-correct" && (b1.reply ?? "").includes("R6"), `defect 3 fixture: the unreadable R6 amount asks to correct (got ${b1.kind})`);
  const FIXED = BROKEN.replace("R6 Dec 6 hardware.", "R6 Dec 6 hardware $18.00.");
  const b2 = runBookkeepingReconcilePass({ message: FIXED, historyUserTexts: [BROKEN], historyAssistantTexts: [b1.reply ?? ""] });
  check(b2.armed && b2.kind === "worksheet" && !(b2.reply ?? "").includes("R6 has no readable amount"), `defect 3: the corrected full resend renders the worksheet — the old R6 error is gone (got ${b2.kind})`);
  const b3 = runBookkeepingReconcilePass({ message: "confirm R2 S2", historyUserTexts: [BROKEN, FIXED], historyAssistantTexts: [b1.reply ?? "", b2.reply ?? ""] });
  const reply = b3.reply ?? "";
  check(b3.armed && b3.kind === "confirmation", `defect 3: the confirmation after the fix runs the confirmation pass (got ${b3.armed}/${b3.kind})`);
  check(reply.includes("R2 ↔ S2") && reply.includes("Confirmed by the owner: R2 ↔ S2"), `defect 3: R2 ↔ S2 is confirmed from the corrected entries`);
  check(!reply.includes("R6 has no readable amount") && !reply.includes("please correct them"), `defect 3: the reply NEVER repeats the old R6 amount error (got ${JSON.stringify(reply.slice(0, 120))})`);
}
{
  // Defect 4 — a one-sided follow-up COMBINES with the earlier entries.
  const ONLY_RECEIPTS = "use the bookkeeping-prep recipe for a draft worksheet. Receipts: R1 Dec 2 Office Depot paper $42.15; R2 Dec 3 client lunch $25.00";
  const f1 = runBookkeepingReconcilePass({ message: ONLY_RECEIPTS });
  check(f1.armed && f1.kind === "ask-for-entries" && /missing side/i.test(f1.reply ?? ""), `defect 4 fixture: receipts-only asks for the statement side (got ${f1.kind})`);
  const f2 = runBookkeepingReconcilePass({ message: "Statement: S1 Dec 2 Office Depot $42.15", historyUserTexts: [ONLY_RECEIPTS], historyAssistantTexts: [f1.reply ?? ""] });
  const reply = f2.reply ?? "";
  check(f2.armed && f2.kind === "worksheet", `defect 4: the statement follow-up ARMS and COMBINES into a worksheet (got ${f2.armed}/${f2.kind})`);
  check(reply.includes("R1 ↔ S1") && reply.includes("$42.15"), `defect 4: the combined worksheet matches R1 ↔ S1 at $42.15`);
  check(reply.includes("- R2 — client lunch (Dec 3) — $25.00"), `defect 4: R2 from the earlier turn is carried into the worksheet`);
  check(!/missing side/i.test(reply), `defect 4: the owner is NOT asked to resend both sides`);
  // ... and the mirror direction: statements first, receipts after.
  const STMT_FIRST = "use the bookkeeping-prep recipe for a draft worksheet. Statement: S1 Dec 2 Office Depot $42.15";
  const g1 = runBookkeepingReconcilePass({ message: STMT_FIRST });
  check(g1.armed && g1.kind === "ask-for-entries", `defect 4 fixture: statements-only asks for the receipt side (got ${g1.kind})`);
  const g2 = runBookkeepingReconcilePass({ message: "Receipts: R1 Dec 2 Office Depot paper $42.15", historyUserTexts: [STMT_FIRST], historyAssistantTexts: [g1.reply ?? ""] });
  check(g2.armed && g2.kind === "worksheet" && (g2.reply ?? "").includes("R1 ↔ S1"), `defect 4: the receipt follow-up combines the other way too (got ${g2.armed}/${g2.kind})`);
}
{
  // Defect 5 — a pipe-table row that names a ref is an ENTRY row, never dropped.
  const PIPE = "use the bookkeeping-prep recipe: R1 Paper $42.15\n| R2 | Lunch | $25.00 |\nStatement: S1 Paper $42.15";
  const p = parseReconcileEntries(PIPE);
  const r2 = p.entries.find((e) => e.ref === "R2");
  check(!!r2 && r2.amountCents === 2500 && r2.label === "Lunch" && p.problems.length === 0, `defect 5: the pipe row "| R2 | Lunch | $25.00 |" parses as entry R2 at $25.00 (got ${JSON.stringify(p)})`);
  const w = runBookkeepingReconcilePass({ message: PIPE });
  check(w.armed && w.kind === "worksheet" && (w.reply ?? "").includes("- R2 — Lunch — $25.00"), `defect 5: R2 shows in the worksheet instead of being silently dropped (got ${w.kind})`);
}
{
  // Defect 5 — a trailing-minus amount is flagged, never matched as positive.
  const t = parseReconcileEntries("Receipts: R1 Dec 2 refund $12.50-. Statement: S1 Dec 2 purchase $12.50.");
  check(t.entries.every((e) => e.ref !== "R1") && t.problems.some((x) => x.kind === "unparsable-amount" && x.ref === "R1" && /\$12\.50-/.test(x.detail)), `defect 5: "$12.50-" is flagged as an unsupported trailing-minus form and never parsed (got ${JSON.stringify(t)})`);
  const w = runBookkeepingReconcilePass({ message: "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 refund $12.50-. Statement: S1 Dec 2 purchase $12.50." });
  check(w.armed && w.kind === "ask-to-correct" && (w.reply ?? "").includes("$12.50-") && !(w.reply ?? "").includes("R1 ↔ S1"), `defect 5: the trailing-minus entry asks to correct — it is NEVER matched as positive (got ${w.kind})`);
}

// ── 6c. REVIEWER #21194 ITEM 2 — allowlist confirmations, worksheet scoping,
//        confirmed-state preservation across one-sided additions ─────────────
console.log("\nreviewer #21194 item 2 — allowlist forms, worksheet scoping, confirmed replay (pure)");
// Defect 1 — the four rejection strings (curly apostrophes normalize to `'`
// at entry) are NOT confirmations; the allowlist of affirmative forms is.
for (const msg of [
  "R1 and S1 don\u2019t match",
  "I\u2019m not sure whether to match R1 with S1",
  "I refuse to confirm R1 S1",
  "Wait before you confirm R1 S1",
]) {
  check(parseOwnerConfirmation(msg) === null, `#21194: "${msg}" is NOT a confirmation (allowlist, got ${JSON.stringify(parseOwnerConfirmation(msg))})`);
}
check(parseOwnerConfirmation("R1 and S1 don't match") === null, `#21194: the straight-apostrophe twin is rejected too`);
for (const msg of ["confirm R1 S1", "confirm R1 with S1", "confirmed R1 S1", "yes, confirm R1 S1", "I confirm R1 S1", "match R1 with S1"]) {
  const c = parseOwnerConfirmation(msg);
  check(c?.receiptRef === "R1" && c?.statementRef === "S1", `#21194: the affirmative form "${msg}" still names R1 ↔ S1 (got ${JSON.stringify(c)})`);
}
{
  // Defect 2 — multi-worksheet isolation: a SECOND full worksheet reusing
  // refs R1/R2/S1 must not resurrect R9/$900.00 from the first worksheet, and
  // a confirmation given under the first worksheet must not carry into the
  // second one.
  const WS1 =
    "use the bookkeeping-prep recipe: Receipts: R9 November hotel $900.00; R1 Nov 2 paper $25.00; R2 Nov 3 pen $25.00. " +
    "Statement: S1 Nov 2 paper $25.00.";
  const w1 = runBookkeepingReconcilePass({ message: WS1 });
  check(w1.armed && w1.kind === "worksheet" && (w1.reply ?? "").includes("$900.00"), `#21194 fixture: worksheet 1 shows R9 $900.00 (got ${w1.kind})`);
  const c1 = runBookkeepingReconcilePass({ message: "confirm R2 S1", historyUserTexts: [WS1], historyAssistantTexts: [w1.reply ?? ""] });
  check((c1.reply ?? "").includes("Confirmed by the owner: R2 ↔ S1"), `#21194 fixture: worksheet 1's own confirmation lands`);
  const WS2 =
    "Prepare a draft bookkeeping worksheet for December matching these receipts to the bank statement: " +
    "Receipts: R1 Dec 5 hotel $120.00; R2 Dec 6 hotel $120.00. Statement: S1 Dec 5 hotel $120.00.";
  const w2 = runBookkeepingReconcilePass({ message: WS2, historyUserTexts: [WS1, "confirm R2 S1"], historyAssistantTexts: [w1.reply ?? "", c1.reply ?? ""] });
  check(w2.armed && w2.kind === "worksheet" && !(w2.reply ?? "").includes("$900.00") && !(w2.reply ?? "").includes("R9"), `#21194 defect 2: worksheet 2 shows ONLY December — R9/$900.00 never returns (got ${JSON.stringify((w2.reply ?? "").slice(0, 120))})`);
  // #21212 item 2 boundary case: worksheet 2 is a NEW full worksheet — it
  // holds its group FRESH; worksheet 1's confirmation must NOT be replayed
  // into it ("Confirmed by the owner" must not appear on the new worksheet).
  check((w2.reply ?? "").includes(HELD_HEADER_HOLDS) && !(w2.reply ?? "").includes("Confirmed by the owner"), `#21194 defect 2 (#21212 boundary): worksheet 2 holds the reused group fresh — worksheet 1's confirmation is not replayed into it (got ${JSON.stringify((w2.reply ?? "").slice(0, 160))})`);
  const c2 = runBookkeepingReconcilePass({ message: "confirm R1 S1", historyUserTexts: [WS1, "confirm R2 S1", WS2], historyAssistantTexts: [w1.reply ?? "", c1.reply ?? "", w2.reply ?? ""] });
  const reply = c2.reply ?? "";
  check(c2.armed && c2.kind === "confirmation", `#21194 defect 2: the confirmation after worksheet 2 runs the confirmation pass (got ${c2.armed}/${c2.kind})`);
  check(reply.includes("R1 ↔ S1") && reply.includes("Confirmed by the owner: R1 ↔ S1"), `#21194 defect 2: confirm R1 S1 lands within worksheet 2 (got ${JSON.stringify(reply.slice(0, 120))})`);
  check(!reply.includes("$900.00") && !reply.includes("R9"), `#21194 defect 2: R9/$900.00 from worksheet 1 is ABSENT from the confirmation reply`);
  check(!reply.includes("R2 ↔ S1"), `#21194 defect 2: worksheet 1's confirmation did NOT carry into worksheet 2`);
}
{
  // Defect 3 — adding a one-sided entry after confirming a pair keeps that
  // pair confirmed instead of re-holding it.
  const W = "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 paper $25.00; R2 Dec 3 pen $25.00. Statement: S1 Dec 2 paper $25.00.";
  const w = runBookkeepingReconcilePass({ message: W });
  const c1 = runBookkeepingReconcilePass({ message: "confirm R1 S1", historyUserTexts: [W], historyAssistantTexts: [w.reply ?? ""] });
  check((c1.reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), `#21194 defect 3 fixture: the pair is confirmed`);
  const w2 = runBookkeepingReconcilePass({ message: "Statement: S3 bank fee $8.75", historyUserTexts: [W, "confirm R1 S1"], historyAssistantTexts: [w.reply ?? "", c1.reply ?? ""] });
  const reply = w2.reply ?? "";
  check(w2.armed && w2.kind === "worksheet", `#21194 defect 3: the one-sided addition still arms as a worksheet (got ${w2.armed}/${w2.kind})`);
  check(reply.includes("R1 ↔ S1") && reply.includes("Confirmed by the owner: R1 ↔ S1"), `#21194 defect 3: the confirmed pair STAYS confirmed after adding S3 (got ${JSON.stringify(reply.slice(0, 160))})`);
  check(!reply.includes(HELD_HEADER_HOLDS), `#21194 defect 3: the pair is NOT shown as held again`);
  check(reply.includes("$8.75"), `#21194 defect 3: S3 $8.75 joins the worksheet`);
}

// ── 6d. REVIEWER #21212 ITEM 2 — a NEW full worksheet never replays the
//        prior worksheet's confirmations; only DIRECT affirmative forms
//        confirm (pure) ──────────────────────────────────────────────────────
console.log("\nreviewer #21212 item 2 — new-worksheet boundary, no confirmation replay, direct affirmatives only (pure)");
{
  // Defect A — the entry pass must NOT replay a PRIOR worksheet's
  // confirmation into a NEW full worksheet. The new worksheet holds the
  // reused R1/R2/S1 group for fresh confirmation; a confirmation given
  // AFTER the new worksheet still applies on later one-sided follow-ups.
  const WS_NOV =
    "use the bookkeeping-prep recipe: Receipts: R1 Nov 2 paper $25.00; R2 Nov 3 pen $25.00. " +
    "Statement: S1 Nov 2 paper $25.00.";
  const w1 = runBookkeepingReconcilePass({ message: WS_NOV });
  check(w1.armed && w1.kind === "worksheet" && (w1.reply ?? "").includes(HELD_HEADER_HOLDS), `#21212 fixture: the November worksheet holds the R1/R2 vs S1 group`);
  const c1 = runBookkeepingReconcilePass({ message: "confirm R1 S1", historyUserTexts: [WS_NOV], historyAssistantTexts: [w1.reply ?? ""] });
  check((c1.reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), `#21212 fixture: the November confirmation lands`);
  const WS_DEC =
    "Use bookkeeping-prep. Start a new reconciliation for December. " +
    "Receipts: R1 Dec 2 paper $25.00; R2 Dec 3 pen $25.00. Statement: S1 Dec 2 paper $25.00.";
  const w2 = runBookkeepingReconcilePass({ message: WS_DEC, historyUserTexts: [WS_NOV, "confirm R1 S1"], historyAssistantTexts: [w1.reply ?? "", c1.reply ?? ""] });
  const reply2 = w2.reply ?? "";
  check(w2.armed && w2.kind === "worksheet", `#21212 defect A: the new December worksheet arms as a worksheet (got ${w2.armed}/${w2.kind})`);
  check(reply2.includes(HELD_HEADER_HOLDS), `#21212 defect A: the NEW worksheet HOLDS the reused group for fresh confirmation`);
  check(!reply2.includes("Confirmed by the owner"), `#21212 defect A: the prior worksheet's confirmation is NOT replayed into the new full worksheet (got ${JSON.stringify(reply2.slice(0, 160))})`);
  const c2 = runBookkeepingReconcilePass({ message: "confirm R1 S1", historyUserTexts: [WS_NOV, "confirm R1 S1", WS_DEC], historyAssistantTexts: [w1.reply ?? "", c1.reply ?? "", w2.reply ?? ""] });
  check((c2.reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), `#21212: the confirmation AFTER the new worksheet lands within it`);
  const w3 = runBookkeepingReconcilePass({ message: "Statement: S3 bank fee $8.75", historyUserTexts: [WS_NOV, "confirm R1 S1", WS_DEC, "confirm R1 S1"], historyAssistantTexts: [w1.reply ?? "", c1.reply ?? "", w2.reply ?? "", c2.reply ?? ""] });
  const reply3 = w3.reply ?? "";
  check(w3.armed && w3.kind === "worksheet" && reply3.includes("Confirmed by the owner: R1 ↔ S1") && reply3.includes("$8.75"), `#21212: the one-sided follow-up on the NEW worksheet keeps the post-boundary confirmation confirmed (got ${JSON.stringify(reply3.slice(0, 160))})`);
}
{
  // Defect B — conditional/future statements are NOT affirmations; they fail
  // closed, while every direct affirmative form still confirms.
  for (const msg of [
    "I would confirm R1 S1",
    "I'd match R1 S1",
    "I'll confirm R1 S1",
    "I will confirm R1 S1",
    "I would match R1 with S1",
    "I could confirm R1 S1",
  ]) {
    check(parseOwnerConfirmation(msg) === null, `#21212 defect B: "${msg}" is conditional/future — NOT a confirmation (got ${JSON.stringify(parseOwnerConfirmation(msg))})`);
  }
  for (const msg of ["confirm R1 S1", "match R1 with S1", "yes, match R2 with S2", "please confirm R1 S1", "I confirm R1 S1"]) {
    const c = parseOwnerConfirmation(msg);
    check(c !== null, `#21212 defect B: the direct affirmative "${msg}" still confirms`);
  }
  // And through the pass: a conditional statement after a held worksheet
  // never runs the confirmation pass and never says "Confirmed by the owner".
  const held = runBookkeepingReconcilePass({ message: REPRO1 });
  for (const msg of ["I would confirm R2 S2", "I'll match R2 with S2"]) {
    const p = runBookkeepingReconcilePass({ message: msg, historyUserTexts: [REPRO1], historyAssistantTexts: [held.reply ?? ""] });
    check(!p.armed || p.kind !== "confirmation", `#21212 defect B: "${msg}" never runs the confirmation pass (got ${p.armed}/${p.kind})`);
    check(!(p.reply ?? "").includes("Confirmed by the owner"), `#21212 defect B: "${msg}" never says "Confirmed by the owner"`);
  }
}

// ── 6f. REVIEWER #21228 ITEM 1 — ordinary worksheet additions and words
//        inside entry lines are NEVER a new-worksheet boundary ───────────────
console.log("\nreviewer #21228 item 1 — additions preserve the worksheet and its confirmations (pure)");
{
  const W =
    "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 paper $25.00; R2 Dec 3 pen $25.00. " +
    "Statement: S1 Dec 2 paper $25.00.";
  const w1 = runBookkeepingReconcilePass({ message: W });
  const c1 = runBookkeepingReconcilePass({ message: "confirm R1 S1", historyUserTexts: [W], historyAssistantTexts: [w1.reply ?? ""] });
  check((c1.reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), "#21228 fixture: R1 ↔ S1 is confirmed on the full worksheet");

  // (1) "Add another entry to the worksheet." + a one-sided statement
  //     addition, as ONE multi-line turn AND as a turn sequence: the
  //     worksheet and the R1 ↔ S1 confirmation must SURVIVE, and the
  //     addition turn must NOT become a boundary for later history.
  const ADD_MULTILINE = "Add another entry to the worksheet.\nStatement:\nS3 bank fee $8.75";
  const wAdd = runBookkeepingReconcilePass({ message: ADD_MULTILINE, historyUserTexts: [W, "confirm R1 S1"], historyAssistantTexts: [w1.reply ?? "", c1.reply ?? ""] });
  const addReply = wAdd.reply ?? "";
  check(wAdd.armed && wAdd.kind === "worksheet", `#21228 (1): the multi-line addition still arms as a worksheet (got ${wAdd.armed}/${wAdd.kind})`);
  check(!addReply.includes("So far I have no receipts"), `#21228 (1): the addition is NOT answered with "So far I have no receipts..." (got ${JSON.stringify(addReply.slice(0, 160))})`);
  check(addReply.includes("Confirmed by the owner: R1 ↔ S1") && addReply.includes("$8.75"), `#21228 (1): worksheet entries AND the R1 ↔ S1 confirmation are preserved (got ${JSON.stringify(addReply.slice(0, 200))})`);
  // The addition turn did NOT become a boundary: a LATER follow-up still
  // replays the confirmation over the combined worksheet.
  const wLater = runBookkeepingReconcilePass({ message: "Statement: S4 new matching fee $9.00", historyUserTexts: [W, "confirm R1 S1", ADD_MULTILINE], historyAssistantTexts: [w1.reply ?? "", c1.reply ?? "", addReply] });
  const laterReply = wLater.reply ?? "";
  check(wLater.armed && laterReply.includes("Confirmed by the owner: R1 ↔ S1") && laterReply.includes("$9.00"), `#21228 (1): the addition turn is not a boundary — the later statement addition keeps R1 ↔ S1 confirmed and joins S4 (got ${JSON.stringify(laterReply.slice(0, 200))})`);

  // Turn-sequence form: the ask alone, then the one-sided addition.
  const wSeq = runBookkeepingReconcilePass({ message: "Statement:\nS3 bank fee $8.75", historyUserTexts: [W, "confirm R1 S1", "Add another entry to the worksheet."], historyAssistantTexts: [w1.reply ?? "", c1.reply ?? "", ""] });
  const seqReply = wSeq.reply ?? "";
  check(wSeq.armed && seqReply.includes("Confirmed by the owner: R1 ↔ S1") && seqReply.includes("$8.75"), `#21228 (1 seq): "Add another entry to the worksheet." followed by the statement addition preserves the worksheet and the confirmation (got ${JSON.stringify(seqReply.slice(0, 200))})`);

  // (2) "I found another one for this reconciliation." is ordinary chat: it
  //     is never armed as a worksheet, never a boundary, and a later
  //     statement addition still keeps the confirmation.
  const found = runBookkeepingReconcilePass({ message: "I found another one for this reconciliation.", historyUserTexts: [W, "confirm R1 S1"], historyAssistantTexts: [w1.reply ?? "", c1.reply ?? ""] });
  check(!found.armed, `#21228 (2): "I found another one for this reconciliation." is NOT armed as a worksheet (got ${found.armed}/${found.kind})`);
  const wFound = runBookkeepingReconcilePass({ message: "Statement: S4 new matching fee $9.00", historyUserTexts: [W, "confirm R1 S1", "I found another one for this reconciliation."], historyAssistantTexts: [w1.reply ?? "", c1.reply ?? "", ""] });
  const foundReply = wFound.reply ?? "";
  check(wFound.armed && foundReply.includes("Confirmed by the owner: R1 ↔ S1") && foundReply.includes("$9.00"), `#21228 (2): the follow-up after "another one for this reconciliation" keeps R1 ↔ S1 confirmed and joins S4 (got ${JSON.stringify(foundReply.slice(0, 200))})`);

  // (3) A plain statement addition whose line contains "new matching" is
  //     entry data, NEVER a new-worksheet ask.
  for (const msg of ["Statement:\nS4 new matching fee $9.00", "Statement: S4 new matching fee $9.00"]) {
    const wNew = runBookkeepingReconcilePass({ message: msg, historyUserTexts: [W, "confirm R1 S1"], historyAssistantTexts: [w1.reply ?? "", c1.reply ?? ""] });
    const newReply = wNew.reply ?? "";
    check(wNew.armed && wNew.kind === "worksheet" && !newReply.includes("So far I have no receipts") && newReply.includes("Confirmed by the owner: R1 ↔ S1") && newReply.includes("$9.00"), `#21228 (3): ${JSON.stringify(msg)} is a plain addition — worksheet preserved, R1 ↔ S1 stays confirmed, S4 joins (got ${JSON.stringify(newReply.slice(0, 200))})`);
  }

  // (4) The explicit new-reconciliation start IS still a boundary: the
  //     "Use bookkeeping-prep. Start a new reconciliation for December."
  //     worksheet clears the prior confirmations (#21212 preserved).
  const WS_DEC = "Use bookkeeping-prep. Start a new reconciliation for December. Receipts: R1 Dec 2 paper $25.00; R2 Dec 3 pen $25.00. Statement: S1 Dec 2 paper $25.00.";
  const wDec = runBookkeepingReconcilePass({ message: WS_DEC, historyUserTexts: [W, "confirm R1 S1"], historyAssistantTexts: [w1.reply ?? "", c1.reply ?? ""] });
  const decReply = wDec.reply ?? "";
  check(wDec.armed && wDec.kind === "worksheet" && decReply.includes(HELD_HEADER_HOLDS) && !decReply.includes("Confirmed by the owner"), `#21228 (4): the explicit "Start a new reconciliation" worksheet IS a boundary — the prior confirmation is not replayed into it (got ${JSON.stringify(decReply.slice(0, 160))})`);
}

// ── 6g. REVIEWER #21241 ITEM 1 — an explicit reset instruction that SHARES
//        its line with entry data STILL opens the new-worksheet boundary; a
//        NEGATED reset instruction NEVER does ────────────────────────────────
console.log("\nreviewer #21241 item 1 — same-line resets reset, negated resets never do (pure)");
{
  // Fixture: the full December worksheet — R1 lunch $25.00, R2 parking
  // $25.00, S1 card $25.00 — with R1 ↔ S1 confirmed.
  const W_DEC =
    "use the bookkeeping-prep recipe: Receipts: R1 Dec 2 lunch $25.00; R2 Dec 3 parking $25.00. " +
    "Statement: S1 Dec 4 card $25.00.";
  const w0 = runBookkeepingReconcilePass({ message: W_DEC });
  const c0 = runBookkeepingReconcilePass({
    message: "confirm R1 S1",
    historyUserTexts: [W_DEC],
    historyAssistantTexts: [w0.reply ?? ""],
  });
  check((c0.reply ?? "").includes("Confirmed by the owner: R1 ↔ S1"), "#21241 fixture: R1 ↔ S1 is confirmed on the December worksheet");
  const hist = { historyUserTexts: [W_DEC, "confirm R1 S1"], historyAssistantTexts: [w0.reply ?? "", c0.reply ?? ""] };

  // BUG A (both strings): the reset instruction and the entry share ONE line.
  // The instruction is an explicit reset in the PROSE portion of the line, so
  // a NEW boundary opens: December's entries and the R1 ↔ S1 confirmation are
  // NOT kept, and only the fresh worksheet's own statement line is recognised.
  for (const msg of [
    "Start a new reconciliation for January. Statement: S1 bank fee $25.00",
    "Start a new reconciliation for January. S1 bank fee $25.00",
  ]) {
    const p = runBookkeepingReconcilePass({ message: msg, ...hist });
    const reply = p.reply ?? "";
    check(p.armed, `#21241 BUG A: ${JSON.stringify(msg)} still arms`);
    check(p.kind === "ask-for-entries", `#21241 BUG A: ${JSON.stringify(msg)} opens a NEW boundary — the fresh worksheet holds only its 1 statement line and asks for receipts (got ${p.kind})`);
    check(reply.includes("no receipts") && reply.includes("1 statement line"), `#21241 BUG A: the reply reports the FRESH worksheet's statement line (got ${JSON.stringify(reply.slice(0, 140))})`);
    check(!reply.includes("Confirmed by the owner"), `#21241 BUG A: December's R1 ↔ S1 confirmation is NOT replayed into the new boundary (got ${JSON.stringify(reply.slice(0, 140))})`);
    check(!reply.includes("parking") && !reply.includes("R2"), `#21241 BUG A: December's R2 parking $25.00 is NOT carried forward`);
  }

  // BUG B: a NEGATED reset instruction ("Don't start over" / "Do not start
  // over") must NOT open a boundary — the worksheet, its entries and the
  // R1 ↔ S1 confirmation survive and the new entry is ADDED.
  for (const first of ["Don't start over, just add this entry.", "Do not start over, just add this entry."]) {
    const p = runBookkeepingReconcilePass({ message: `${first}\nStatement:\nS3 bank fee $8.75`, ...hist });
    const reply = p.reply ?? "";
    check(p.armed && p.kind === "worksheet", `#21241 BUG B: "${first}" is NOT a boundary — the December worksheet is kept (got ${p.armed}/${p.kind})`);
    check(reply.includes("Confirmed by the owner: R1 ↔ S1"), `#21241 BUG B: the December R1 ↔ S1 confirmation is preserved (got ${JSON.stringify(reply.slice(0, 160))})`);
    check(reply.includes("$8.75") && reply.includes("parking"), `#21241 BUG B: S3 bank fee $8.75 is ADDED and December's R2 parking is kept (got ${JSON.stringify(reply.slice(0, 200))})`);
  }

  // Controls: the SAME instructions WITHOUT the negation still open the
  // boundary, and a negated reset never blocks a LATER non-negated reset in
  // the same message.
  for (const msg of [
    "Start over.\nStatement: S1 bank fee $25.00",
    "Start a new reconciliation for January.\nStatement: S1 bank fee $25.00",
  ]) {
    const p = runBookkeepingReconcilePass({ message: msg, ...hist });
    const reply = p.reply ?? "";
    check(p.armed && p.kind === "ask-for-entries" && !reply.includes("Confirmed by the owner") && !reply.includes("parking"), `#21241 control: the non-negated "${msg.split("\n")[0]}" STILL opens the boundary — December is dropped (got ${p.kind})`);
  }
  const negThenReal = runBookkeepingReconcilePass({
    message: "Don't start over. Actually, start a new reconciliation for January.\nStatement: S1 bank fee $25.00",
    ...hist,
  });
  check(negThenReal.armed && negThenReal.kind === "ask-for-entries" && !(negThenReal.reply ?? "").includes("Confirmed by the owner"), `#21241: a negated reset does NOT block a LATER non-negated reset in the same message (got ${negThenReal.kind})`);
}

// ── 7. SOURCE PINS — server.ts wiring + module purity ───────────────────────
console.log("\nsource pins — server.ts wires the pass, both guard sites, module purity");
{
  const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check(serverSrc.includes('import { bookkeepingFigureEvidence, runBookkeepingReconcilePass } from "./bookkeepingReconcile";'), "server.ts imports the deterministic pass");
  check(serverSrc.includes("runBookkeepingReconcilePass({"), "server.ts calls the pass inside chatLoopTurn");
  check(serverSrc.includes("activeBookkeepingJob: bookkeepingJob,"), "the pass receives the active-job flag (fresh text arming AND active bookkeeping-prep job)");
  check(serverSrc.includes('bookkeepingJob = journey === "bookkeeping-prep";'), "bookkeepingJob is derived from the job's journey id");
  check(serverSrc.includes("stripUnverifiedTableFigures(bookkeepingPass.reply, bookkeepingFigureEvidence({"), "the figure guard runs on the deterministic reply with the calcTexts evidence");
  const calcTextsWiring = serverSrc.match(/calcTexts: \[\.\.\.calcResultTexts, \.\.\.bookkeepingEvidenceTexts\]/g) ?? [];
  check(calcTextsWiring.length === 2, `BOTH stripUnverifiedTableFigures settle sites pass the deterministic text via calcTexts (found ${calcTextsWiring.length})`);
  const blockStart = serverSrc.indexOf("runBookkeepingReconcilePass({");
  const blockEnd = serverSrc.indexOf("// Hydrate the project", blockStart);
  const block = serverSrc.slice(blockStart, blockEnd > blockStart ? blockEnd : blockStart + 6000);
  check(block.includes("return {"), "the armed turn RETURNS early — before any model call, tool execution or document export");
  check(!/create_document|send_email|sendEmail|render_sheet|schedule_job|book_job/.test(block), "the armed quick path never calls create_document / sends mail / renders / schedules");
  check(!/document:|artifacts:/.test(block), "the armed response sets no document and no artifacts");
  check(block.includes("req.onText?.(replyText)"), "the deterministic text reaches the streaming lane via req.onText");
  // #21164 item 2 defect 6: the try wraps ONLY the pure pass computation — the
  // DB writes, streaming, read-aloud and usage ledger all run AFTER it, so a
  // throw after side effects began can never fall through to the ordinary turn.
  const tryStart = serverSrc.indexOf("try {", serverSrc.indexOf("let bookkeepingPass:"));
  const tryEnd = serverSrc.indexOf("} catch (err) {", tryStart);
  const tryBody = serverSrc.slice(tryStart, tryEnd);
  check(tryStart > 0 && tryEnd > tryStart && tryBody.includes("runBookkeepingReconcilePass({"), "defect 6: the try wraps the pure runBookkeepingReconcilePass computation");
  check(!/INSERT INTO|touchSession|req\.onText|readAloud|priceReadout/.test(tryBody), `defect 6: the try body holds NO side effects — no DB writes, streaming, read-aloud or ledger inside it (got ${JSON.stringify(tryBody.slice(0, 160))})`);
  const afterCatch = serverSrc.slice(tryEnd, blockEnd > tryEnd ? blockEnd : tryEnd + 6000);
  check(afterCatch.includes("INSERT INTO buzzy_chat_messages") && afterCatch.includes("touchSession(sql, turnSessionId, userId)") && afterCatch.includes("req.onText?.(replyText)") && afterCatch.includes("priceReadout(read)"), "defect 6: the message rows, session touch, streaming and usage ledger all run OUTSIDE the try — a throw there surfaces from the turn and never re-runs the ordinary path");
  const modSrc = readFileSync(new URL("../src/lib/buzzy/bookkeepingReconcile.ts", import.meta.url), "utf8");
  check(!modSrc.includes("settleExpenseDedupReply"), "the module NEVER imports expenseDedup's reply-dedup settler");
  check(!/\bfetch\s*\(/.test(modSrc) && !modSrc.includes("Date.now") && !modSrc.includes("new Date(") && !modSrc.includes("getSql") && !modSrc.includes("Math.random"), "the module is pure — no network, no clock, no DB, no randomness");
  check(modSrc.includes('from "./expenseDedup"') && modSrc.includes('from "./receiptStatementMatch"') && modSrc.includes('from "./dataSheet"'), "money parsing/formatting and the guard evidence reuse the existing pure helpers");
  check(modSrc.includes("matchReceiptsToStatement") && modSrc.includes("confirmCandidatePair"), "the pass reuses the #1012 matcher instead of reimplementing it");
}

console.log(failures === 0 ? "\nALL CHECKS PASSED" : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);