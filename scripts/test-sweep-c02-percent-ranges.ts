/**
 * C-02 follow-up (buzzygrok #21027 item 4): descriptive and range percentage
 * benchmarks must not survive unsourced, and hedging adverbs must never be
 * stranded before the "a share" replacement.
 *
 * Pure function calls against settleUnsourcedPercentages. Zero model calls,
 * zero network, zero spend. Auto-discovered by scripts/run-sweep-tests.mjs.
 *
 * Run: npx tsx scripts/test-sweep-c02-percent-ranges.ts
 */
import assert from "node:assert/strict";
import { settleUnsourcedPercentages } from "../src/lib/buzzy/replyGuards";

let checks = 0;
function check(cond: unknown, label: string): void {
  assert.ok(cond, label);
  checks += 1;
}

const OWNER =
  "Give me a short checklist for my restaurant, without searching the web. " +
  "My target is to keep food cost below 30%. Offer returning customers 20% off. " +
  "What is a typical prime cost target for restaurants, and what percentage of " +
  "small restaurants close in their first year? Answer in four short bullet points.";

const OPTS = { ownerText: OWNER };

// 1. The four strings buzzygrok #21027 reproduced PASSING UNCHANGED (wrong).
{
  const s1 =
    "A typical prime cost target (the sum of cost of goods sold and labor) for restaurants is generally between 55% and 65% of total sales.";
  const out1 = settleUnsourcedPercentages(s1, OPTS);
  check(!out1.includes("55%") && !out1.includes("65%"), `#21027-1: range endpoints gone (got ${JSON.stringify(out1)})`);
  check(!/between a share and a share/.test(out1) && !/55% and a share/.test(out1), `#21027-1: no half-removed range gibberish (got ${JSON.stringify(out1)})`);
  // #21241 item 3 (round 4): "a substantial share" replaced one unsupported
  // claim with another — the whole descriptive sentence is removed instead,
  // through the same dropSentence pipeline as the single-figure copula read
  // (ef4158fd / #21083 item 6).
  check(out1 === "", `#21027-1 / #21241-3: descriptive range sentence removed whole, no substitution (got ${JSON.stringify(out1)})`);

  const s2 = "Keep prime cost between 55% and 65%.";
  const out2 = settleUnsourcedPercentages(s2, OPTS);
  check(out2 === "Keep prime cost in check.", `#21027-2: prescriptive range rewrites like the threshold path (got ${JSON.stringify(out2)})`);

  const s3 = "A typical prime cost target for restaurants is 60% of total sales.";
  const out3 = settleUnsourcedPercentages(s3, OPTS);
  check(!out3.includes("60%"), `#21027-3: descriptive single-figure benchmark gone (got ${JSON.stringify(out3)})`);
  check(out3 === "", `#21027-3 / #21083-6: unsupported descriptive sentence removed whole (got ${JSON.stringify(out3)})`);

  const s4 =
    "industry data frequently cites that approximately 50% of small restaurants close within their first year of operation.";
  const out4 = settleUnsourcedPercentages(s4, OPTS);
  check(!out4.includes("50%"), `#21027-4: unsourced closure stat gone (got ${JSON.stringify(out4)})`);
  check(!/approximately a share|about a share|roughly a share|around a share|nearly a share/.test(out4), `#21027-4: hedging adverb never stranded before "a share" (got ${JSON.stringify(out4)})`);
  check(out4 === "industry data frequently cites that a share of small restaurants close within their first year of operation.", `#21027-4: exact natural wording (got ${JSON.stringify(out4)})`);
}

// 2. The full restaurant prompt reply: owner figures survive, benchmarks go.
{
  const reply = [
    "Here is a short checklist for your restaurant:",
    "",
    "- Keep food cost below 30%.",
    "- Offer returning customers 20% off.",
    "- A typical prime cost target (the sum of cost of goods sold and labor) for restaurants is generally between 55% and 65% of total sales.",
    "- Industry data frequently cites that approximately 50% of small restaurants close within their first year of operation.",
  ].join("\n");
  const out = settleUnsourcedPercentages(reply, OPTS);
  check(out.includes("30%"), `full reply: owner food-cost 30% kept (got ${JSON.stringify(out)})`);
  check(out.includes("20% off"), `full reply: owner 20% off kept (got ${JSON.stringify(out)})`);
  check(!out.includes("55%") && !out.includes("65%"), `full reply: no unsourced range endpoints (got ${JSON.stringify(out)})`);
  check(!out.includes("60%"), `full reply: no unsourced single-figure benchmark (got ${JSON.stringify(out)})`);
  check(!out.includes("50%"), `full reply: no unsourced closure stat (got ${JSON.stringify(out)})`);
  check(!/approximately a share/.test(out), `full reply: no stranded "approximately a share" (got ${JSON.stringify(out)})`);
  check(out.split("\n").length === reply.split("\n").length, "full reply: line count preserved");
  const once = settleUnsourcedPercentages(out, OPTS);
  check(once === out, `full reply: idempotent (got ${JSON.stringify(once)})`);
}

// 3. Range shapes: "N% to M%", prescriptive of-tail, "from" change narration.
{
  const toForm = "Prime cost usually runs 55% to 65% of total sales.";
  const outTo = settleUnsourcedPercentages(toForm, OPTS);
  check(!outTo.includes("55%") && !outTo.includes("65%"), `"N% to M%" range gone (got ${JSON.stringify(outTo)})`);
  check(!/a share and a share|55% and a share/.test(outTo), `"N% to M%": no half-removed fragment (got ${JSON.stringify(outTo)})`);

  const prescriptiveOfTail = "Keep prime cost between 55% and 65% of total sales.";
  const outPoT = settleUnsourcedPercentages(prescriptiveOfTail, OPTS);
  check(outPoT === "Keep prime cost in check.", `prescriptive range consumes the of-tail (got ${JSON.stringify(outPoT)})`);

  const changeNarration = "Your margin rose from 40% to 50% last year.";
  check(settleUnsourcedPercentages(changeNarration, OPTS) === changeNarration, `"from N% to M%" change narration untouched (got ${JSON.stringify(settleUnsourcedPercentages(changeNarration, OPTS))})`);

  for (const input of [toForm, prescriptiveOfTail]) {
    const out = settleUnsourcedPercentages(input, OPTS);
    check(settleUnsourcedPercentages(out, OPTS) === out, `range rewrite idempotent (${JSON.stringify(input)})`);
  }
}

// 4. Copula descriptive benchmarks: unsupported sentence removed whole (#21083 item 6),
// never replaced with "a substantial share" or a stranded hedge.
{
  for (const input of [
    "The data shows closure rates are typically 25% of the market.",
    "Failure rates is not it — but surveys say failures are approximately 30% of the first-year total.",
    "Failures are 3% of the total.",
    "Our defects are 0.5% of shipments.",
  ]) {
    const out = settleUnsourcedPercentages(input, OPTS);
    check(out === "", `copula unsupported sentence removed whole (got ${JSON.stringify(out)})`);
    check(!out.toLowerCase().includes("substantial") && !out.toLowerCase().includes("a share"), "no replacement magnitude claim introduced");
    check(settleUnsourcedPercentages(out, OPTS) === out, `copula removal idempotent (${JSON.stringify(input)})`);
  }
}

// 4b. Surrounding sentences and owner figures survive byte-for-byte and read cleanly.
{
  const surrounding =
    "Here is your summary. Failures are 3% of the total. Your food cost stays below 30% and you offer 20% off. Next steps follow.";
  const settled = settleUnsourcedPercentages(surrounding, OPTS);
  check(
    settled === "Here is your summary. Your food cost stays below 30% and you offer 20% off. Next steps follow.",
    `middle sentence removed, surrounding text exact and readable (got ${JSON.stringify(settled)})`,
  );
  check(settleUnsourcedPercentages(settled, OPTS) === settled, "surrounding-text removal idempotent");

  const bulletBlock = [
    "Checklist:",
    "- Keep food cost below 30%.",
    "- A typical prime cost target for restaurants is 60% of total sales.",
    "- Offer returning customers 20% off.",
  ].join("\n");
  const bOut = settleUnsourcedPercentages(bulletBlock, OPTS);
  check(
    bOut === "Checklist:\n- Keep food cost below 30%.\n\n- Offer returning customers 20% off.",
    `bulleted list removes unsupported bullet cleanly, owner figures verbatim (got ${JSON.stringify(bOut)})`,
  );

  const firstDropped = settleUnsourcedPercentages("A typical margin is 40% of revenue. Start by checking receipts.", OPTS);
  check(firstDropped === "Start by checking receipts.", `leading sentence dropped without leading space (got ${JSON.stringify(firstDropped)})`);
  const lastDropped = settleUnsourcedPercentages("Start by checking receipts. A typical margin is 40% of revenue.", OPTS);
  check(lastDropped === "Start by checking receipts.", `trailing sentence dropped without trailing space (got ${JSON.stringify(lastDropped)})`);
}

// 5. Grounding: owner, evidence and calculated figures survive the new shapes.
{
  const ownerFigure = "Keep prime cost between 55% and 65%.";
  const ownerGrounded = settleUnsourcedPercentages(ownerFigure, {
    ownerText: "My rule is to keep prime cost between 55% and 65%.",
  });
  check(ownerGrounded === ownerFigure, `owner-stated range preserved (got ${JSON.stringify(ownerGrounded)})`);

  const evidenceFigure = "A typical prime cost target for restaurants is 60% of total sales.";
  const evidenceGrounded = settleUnsourcedPercentages(evidenceFigure, {
    evidenceText: "Trade guide: a typical prime cost target for restaurants is 60% of total sales.",
  });
  check(evidenceGrounded === evidenceFigure, `evidence-stated benchmark preserved (got ${JSON.stringify(evidenceGrounded)})`);

  const calcGrounded = settleUnsourcedPercentages("A typical prime cost target for restaurants is 60% of total sales.", {
    ownerText: "compute my ratio",
    calcTexts: ["60000 / 100000 = 60%"],
  });
  check(calcGrounded === evidenceFigure, `calc-stated benchmark preserved (got ${JSON.stringify(calcGrounded)})`);

  // Unrelated evidence figure must NOT legitimize the benchmark (subject scope).
  const unrelated = settleUnsourcedPercentages(evidenceFigure, {
    evidenceText: "Industry report: 60% of small bakeries close within five years.",
  });
  check(!unrelated.includes("60%"), `unrelated evidence 60% does not ground the prime-cost benchmark (got ${JSON.stringify(unrelated)})`);
}

// 6. Offer/discount contexts stay byte-identical through the new passes.
{
  for (const plain of [
    "Offer a discount of no more than 20%.",
    "The discount is 20% of the price.",
    "Customers spend less than 20% of their budget on coffee.",
    "Your margin rose from $40 to $50.",
  ]) {
    check(settleUnsourcedPercentages(plain, { ownerText: "promo details" }) === plain, `offer/non-target unchanged: ${plain}`);
  }
}

// 7. Pure function: repeated calls never mutate, and the input string is intact.
{
  const input =
    "A typical prime cost target for restaurants is 60% of total sales, and typically between 55% and 65% of peers, while approximately 50% of small restaurants close in year one.";
  const snapshot = input;
  const out = settleUnsourcedPercentages(input, OPTS);
  check(input === snapshot, "input string never mutated");
  check(!out.includes("60%") && !out.includes("55%") && !out.includes("65%") && !out.includes("50%"), `all benchmark figures gone in one pass (got ${JSON.stringify(out)})`);
  check(!/(?:approximately|about|roughly|around|nearly|almost|typically|generally|usually|commonly|often|normally) a share/.test(out), `no stranded hedge in combined sentence (got ${JSON.stringify(out)})`);
  check(settleUnsourcedPercentages(out, OPTS) === out, "combined sentence idempotent");
}

// 8. #21241 item 3 (round 4): the four reviewer inputs, byte-exact.
// Descriptive ranges are removed whole (ef4158fd pipeline) — never rewritten
// into "a substantial share", never stranding "is generally" / "is".
{
  for (const input of [
    "Failures are generally between 2% and 3% of the total.",
    "Prime cost is generally between 55% and 65% of total sales.",
    "Prime cost is between 55% and 65% of total sales.",
  ]) {
    const out = settleUnsourcedPercentages(input, OPTS);
    check(out === "", `#21241-3: descriptive range removed whole, no stranded words (got ${JSON.stringify(out)})`);
    check(!out.toLowerCase().includes("substantial"), `#21241-3: no substitution claim introduced (got ${JSON.stringify(out)})`);
    check(settleUnsourcedPercentages(out, OPTS) === out, `#21241-3: removal idempotent (${JSON.stringify(input)})`);
  }

  // Multi-sentence reply: the middle sentence goes, separators stay clean.
  const multi =
    "Here is your summary. Failures are generally between 2% and 3% of the total. Next steps follow.";
  const mOut = settleUnsourcedPercentages(multi, OPTS);
  check(
    mOut === "Here is your summary. Next steps follow.",
    `#21241-3: mid-reply descriptive range removed cleanly (got ${JSON.stringify(mOut)})`,
  );

  // A reply that is ONLY the unsourced claim yields "" — no invented claim.
  check(settleUnsourcedPercentages("Failures are generally between 2% and 3% of the total.", OPTS) === "", "#21241-3: lone-claim reply empties, never substitutes");

  // Prescriptive ranges: natural rewrite; the preceding preposition ("at",
  // "around", "to") is consumed — NEVER "at/around/to/in/between in check".
  const p1 = "Keep food cost at 28% to 35% of sales, and record every receipt.";
  const p1Out = settleUnsourcedPercentages(p1, OPTS);
  check(p1Out === "Keep food cost in check, and record every receipt.", `#21241-3: prescriptive "at" range rewrites naturally (got ${JSON.stringify(p1Out)})`);
  const p2Out = settleUnsourcedPercentages("Keep food cost around 28% to 35% of sales.", OPTS);
  check(p2Out === "Keep food cost in check.", `#21241-3: prescriptive "around" range rewrites naturally (got ${JSON.stringify(p2Out)})`);
  const p3Out = settleUnsourcedPercentages("Keep waste to 5% to 8% of sales.", OPTS);
  check(p3Out === "Keep waste in check.", `#21241-3: prescriptive "to" range rewrites naturally (got ${JSON.stringify(p3Out)})`);
  for (const out of [p1Out, p2Out, p3Out]) {
    check(!/at in check|around in check|to in check|in in check|between in check/.test(out), `#21241-3: no stranded preposition before "in check" (got ${JSON.stringify(out)})`);
  }

  // Prescriptive classification is LOCAL to the range's own clause: an earlier
  // "keep" governing a different subject must not make "failures are ..."
  // prescriptive. The unsupported clause goes, the advice stays.
  for (const input of [
    "Keep receipts and track costs, while failures are 2% to 3%.",
    "Keep receipts and track costs, while failures are between 2% and 3%.",
  ]) {
    const out = settleUnsourcedPercentages(input, OPTS);
    check(out === "Keep receipts and track costs.", `#21241-3: clause-local read keeps advice, drops unsupported clause (got ${JSON.stringify(out)})`);
    check(!out.includes("in check") && !out.includes("failures are"), `#21241-3: never "failures are in check", no dangling joiner (got ${JSON.stringify(out)})`);
    check(settleUnsourcedPercentages(out, OPTS) === out, `#21241-3: clause removal idempotent (${JSON.stringify(input)})`);
  }

  // Grounded counterparts: the owner message explicitly supplies the range.
  const g1 = "Prime cost is generally between 55% and 65% of total sales.";
  check(
    settleUnsourcedPercentages(g1, { ownerText: "Prime cost is generally between 55% and 65% of total sales." }) === g1,
    "#21241-3: owner-stated descriptive range preserved",
  );
  const g2 = "Keep receipts, while failures are 2% to 3%.";
  check(
    settleUnsourcedPercentages(g2, { ownerText: "Keep receipts, while failures are 2% to 3%." }) === g2,
    "#21241-3: owner-stated range clause preserved",
  );

  // "from N% to M%" change narration stays untouched (existing convention).
  const fromForm = "Prime cost ranges from 55% to 65% of total sales.";
  check(settleUnsourcedPercentages(fromForm, OPTS) === fromForm, `#21241-3: "from" change narration untouched (got ${JSON.stringify(settleUnsourcedPercentages(fromForm, OPTS))})`);
}

// 9. #21264 item 4 (round 5): clause-local removal is ONLY safe when the
// removed descriptive clause runs cleanly to a sentence boundary. Trailing
// text inside the clause ("of transactions and can hide fraud", "each month")
// must never survive and reattach to the main clause — the WHOLE sentence
// goes instead.
{
  const r1 = "Save every receipt, because failures are 2% to 3% of transactions and can hide fraud.";
  const o1 = settleUnsourcedPercentages(r1, OPTS);
  check(o1 !== "Save every receipt and can hide fraud.", `#21264-4: trailing fragment never reattached (got ${JSON.stringify(o1)})`);
  check(o1 === "", `#21264-4: leftover clause text drops the whole sentence (got ${JSON.stringify(o1)})`);
  check(settleUnsourcedPercentages(o1, OPTS) === o1, "#21264-4: whole-sentence drop idempotent");

  const r2 = "Keep receipts and track costs, while failures are 2% to 3% each month.";
  const o2 = settleUnsourcedPercentages(r2, OPTS);
  check(o2 !== "Keep receipts and track costs each month.", `#21264-4: trailing adverbial never reattached (got ${JSON.stringify(o2)})`);
  check(o2 === "", `#21264-4: mid-clause leftover drops the whole sentence (got ${JSON.stringify(o2)})`);
  check(settleUnsourcedPercentages(o2, OPTS) === o2, "#21264-4: whole-sentence drop idempotent");

  // Positive control: the removed clause ends right at the sentence period,
  // so clause-local removal stays safe and the advice survives.
  const o3 = settleUnsourcedPercentages("Keep receipts and track costs, while failures are 2% to 3%.", OPTS);
  check(o3 === "Keep receipts and track costs.", `#21264-4: clean clause boundary keeps the advice (got ${JSON.stringify(o3)})`);

  // Multi-sentence neighbor survival: only the offending sentence is dropped.
  const o4 = settleUnsourcedPercentages("Keep food cost in check. Failures are generally between 2% and 3%.", OPTS);
  check(o4 === "Keep food cost in check.", `#21264-4: clean sentence survives, offender dropped (got ${JSON.stringify(o4)})`);
}

// 10. #21289 item 1 (round 6): the clause-local boundary must anchor to the
// TRUE end of the sentence — only whitespace, optional final punctuation and
// optional closing quotes may remain after the removal span. Two reviewer
// strings leave real words behind the span ("…of U.S." split from "transactions
// and can hide fraud.", and "3%… and can hide fraud."), so the WHOLE sentence
// — including its split-off lowercase tail piece — must go.
{
  const u1 =
    "Keep receipts and track costs, while failures are 2% to 3% of U.S. transactions and can hide fraud.";
  const o1 = settleUnsourcedPercentages(u1, OPTS);
  check(o1 === "", `#21289-1: abbreviation-period tail drops the whole sentence (got ${JSON.stringify(o1)})`);
  check(!o1.includes("S. transactions"), `#21289-1: no "S. transactions" fragment survives (got ${JSON.stringify(o1)})`);
  check(!o1.includes("Keep receipts and track costs.S."), `#21289-1: no "costs.S." reattachment (got ${JSON.stringify(o1)})`);

  const u2 = "Keep receipts, while failures are 2% to 3%... and can hide fraud.";
  const o2 = settleUnsourcedPercentages(u2, OPTS);
  check(o2 === "", `#21289-1: ellipsis tail drops the whole sentence (got ${JSON.stringify(o2)})`);
  check(o2 !== "Keep receipts... and can hide fraud.", `#21289-1: no ellipsis reattachment (got ${JSON.stringify(o2)})`);

  // Positive boundary control: the removed clause ends right at the sentence
  // period, so clause-local removal stays and the advice survives.
  const p1 = settleUnsourcedPercentages("Keep receipts and track costs, while failures are 2% to 3%.", OPTS);
  check(p1 === "Keep receipts and track costs.", `#21289-1: clean sentence-end boundary stays clause-local (got ${JSON.stringify(p1)})`);

  // Multi-sentence neighbor survival for BOTH bad strings.
  for (const bad of [u1, u2]) {
    const pre = settleUnsourcedPercentages(`Save every receipt. ${bad}`, OPTS);
    check(pre === "Save every receipt.", `#21289-1: leading neighbor survives (got ${JSON.stringify(pre)})`);
    const post = settleUnsourcedPercentages(`${bad} Keep a log of mileage.`, OPTS);
    check(post === "Keep a log of mileage.", `#21289-1: trailing neighbor survives (got ${JSON.stringify(post)})`);
    const both = settleUnsourcedPercentages(`Save every receipt. ${bad} Keep a log of mileage.`, OPTS);
    check(both === "Save every receipt. Keep a log of mileage.", `#21289-1: both neighbors survive (got ${JSON.stringify(both)})`);
    check(
      !both.includes("S. transactions") && !both.includes("... and can hide fraud"),
      `#21289-1: no dropped-sentence fragments in neighbor output (got ${JSON.stringify(both)})`,
    );
  }
}

// 11. #21313 item 1 (round 7): sentence boundaries must be resolved across the
// SPLITTER PIECES. The raw piece splitter cuts at EVERY ". " — including
// abbreviation periods ("Acme Inc.", "U.S.") and ellipses ("2% to 3%...") — so
// one logical sentence landed in several pieces: a clause-local removal left
// its tail behind ("Keep receipts. sales.") and a dropped sentence orphaned
// capitalized ("Bank transactions…") or digit ("3-month transactions…")
// continuations the old lowercase-only DANGLING_START sweep could never catch.
// Abbreviation/ellipsis boundaries must MERGE into one logical sentence before
// range removal, so lowercase, uppercase and digit continuations are handled
// uniformly and no partial sentence is ever emitted — while independent
// following sentences and the clean-ending positive control stay intact.
// ABBREVIATION SPELLINGS MUST BEHAVE IDENTICALLY TO THEIR NON-ABBREVIATION
// ANALOGS (the #21313 invariant), pinned below per reviewer string.
{
  // --- The three exact reviewer strings (#21313 item 1) ---
  const r1 = "Keep receipts, while failures are 2% to 3% of Acme Inc. sales.";
  const o1 = settleUnsourcedPercentages(r1, OPTS);
  check(o1 === "Keep receipts.", `#21313-1: Inc. tail joins the clause-local rewrite (got ${JSON.stringify(o1)})`);
  check(!/sales\./.test(o1), `#21313-1: no orphaned "sales." fragment (got ${JSON.stringify(o1)})`);
  const n1a = settleUnsourcedPercentages(`Save every receipt. ${r1}`, OPTS);
  check(n1a === "Save every receipt. Keep receipts.", `#21313-1: leading neighbor survives the Inc. case (got ${JSON.stringify(n1a)})`);
  const n1b = settleUnsourcedPercentages(`${r1} Keep good records.`, OPTS);
  check(n1b === "Keep receipts. Keep good records.", `#21313-1: trailing independent sentence survives the Inc. case (got ${JSON.stringify(n1b)})`);
  const n1c = settleUnsourcedPercentages(`Save every receipt. ${r1} Keep good records.`, OPTS);
  check(n1c === "Save every receipt. Keep receipts. Keep good records.", `#21313-1: both neighbors survive the Inc. case (got ${JSON.stringify(n1c)})`);

  // Invariant: the abbreviation spelling behaves IDENTICALLY to its
  // non-abbreviation analog (brief #21313 item 1, case 1).
  const e1 = "Keep receipts, while failures are 2% to 3% of Acme sales.";
  check(o1 === settleUnsourcedPercentages(e1, OPTS), `#21313-1: Inc. spelling identical to non-abbreviation analog (got ${JSON.stringify(o1)})`);

  const r2 = "Keep receipts, while failures are 2% to 3% of U.S. Bank transactions and can hide fraud.";
  const o2 = settleUnsourcedPercentages(r2, OPTS);
  check(o2 === "", `#21313-1: U.S. + capitalized continuation drops the whole sentence (got ${JSON.stringify(o2)})`);
  check(!o2.includes("Bank transactions"), `#21313-1: no "Bank transactions" fragment (got ${JSON.stringify(o2)})`);
  const n2a = settleUnsourcedPercentages(`Save every receipt. ${r2}`, OPTS);
  check(n2a === "Save every receipt.", `#21313-1: leading neighbor survives the U.S. case (got ${JSON.stringify(n2a)})`);
  const n2b = settleUnsourcedPercentages(`${r2} Keep a log of mileage.`, OPTS);
  check(n2b === "Keep a log of mileage.", `#21313-1: trailing neighbor survives the U.S. case (got ${JSON.stringify(n2b)})`);
  const n2c = settleUnsourcedPercentages(`Save every receipt. ${r2} Keep a log of mileage.`, OPTS);
  check(n2c === "Save every receipt. Keep a log of mileage.", `#21313-1: both neighbors survive the U.S. case (got ${JSON.stringify(n2c)})`);

  const e2 = "Keep receipts, while failures are 2% to 3% of US Bank transactions and can hide fraud.";
  check(o2 === settleUnsourcedPercentages(e2, OPTS), `#21313-1: U.S. spelling identical to non-abbreviation analog (got ${JSON.stringify(o2)})`);

  const r3 = "Keep receipts, while failures are 2% to 3% of U.S. 3-month transactions. Keep good records.";
  const o3 = settleUnsourcedPercentages(r3, OPTS);
  check(o3 === "Keep receipts. Keep good records.", `#21313-1: digit continuation joins the clause-local rewrite (got ${JSON.stringify(o3)})`);
  check(o3.includes("Keep good records."), `#21313-1: independent following sentence intact (got ${JSON.stringify(o3)})`);
  check(!o3.includes("3-month transactions."), `#21313-1: no "3-month transactions." fragment (got ${JSON.stringify(o3)})`);
  const n3a = settleUnsourcedPercentages(`Save every receipt. ${r3}`, OPTS);
  check(n3a === "Save every receipt. Keep receipts. Keep good records.", `#21313-1: leading neighbor survives the 3-month case (got ${JSON.stringify(n3a)})`);
  const n3b = settleUnsourcedPercentages(`${r3} Keep track of receipts.`, OPTS);
  check(n3b === "Keep receipts. Keep good records. Keep track of receipts.", `#21313-1: trailing independent sentence survives the 3-month case (got ${JSON.stringify(n3b)})`);

  const e3 = "Keep receipts, while failures are 2% to 3% of US 3-month transactions. Keep good records.";
  check(o3 === settleUnsourcedPercentages(e3, OPTS), `#21313-1: U.S. 3-month spelling identical to non-abbreviation analog (got ${JSON.stringify(o3)})`);

  // --- Extra abbreviation variants: the merge must not be Inc./U.S.-specific ---
  const ltd = settleUnsourcedPercentages("Keep receipts, while failures are 2% to 3% of Acme Ltd. sales.", OPTS);
  check(ltd === "Keep receipts.", `#21313-1: Ltd. tail joins the clause-local rewrite (got ${JSON.stringify(ltd)})`);
  const corp = settleUnsourcedPercentages("Keep receipts, while failures are 2% to 3% of Acme Corp. sales.", OPTS);
  check(corp === "Keep receipts.", `#21313-1: Corp. tail joins the clause-local rewrite (got ${JSON.stringify(corp)})`);
  const usa = settleUnsourcedPercentages("Keep receipts, while failures are 2% to 3% of U.S.A. transactions and can hide fraud.", OPTS);
  check(usa === "", `#21313-1: multi-dot U.S.A. drops the whole sentence (got ${JSON.stringify(usa)})`);
  const ukCap = settleUnsourcedPercentages("Keep receipts, while failures are 2% to 3% of U.K. Bank charges and can hide fraud.", OPTS);
  check(ukCap === "", `#21313-1: U.K. + capitalized continuation drops the whole sentence (got ${JSON.stringify(ukCap)})`);
  const ukLow = settleUnsourcedPercentages("Keep receipts, while failures are 2% to 3% of U.S. bank charges and can hide fraud.", OPTS);
  check(ukLow === "", `#21313-1: U.S. + lowercase continuation drops the whole sentence (got ${JSON.stringify(ukLow)})`);
  const egAb = settleUnsourcedPercentages("Keep receipts, while failures are 2% to 3% of e.g. wholesale prices.", OPTS);
  check(egAb === "Keep receipts.", `#21313-1: e.g. tail joins the clause-local rewrite (got ${JSON.stringify(egAb)})`);
  const jInit = settleUnsourcedPercentages("Keep receipts, while failures are 2% to 3% of J. Adams wholesale prices.", OPTS);
  check(jInit === "Keep receipts.", `#21313-1: single capital initial joins the clause-local rewrite (got ${JSON.stringify(jInit)})`);
  const digitAb = settleUnsourcedPercentages("Keep receipts, while failures are 2% to 3% of Acme Inc. 12-month sales review.", OPTS);
  check(digitAb === "Keep receipts.", `#21313-1: digit continuation after Inc. joins the clause-local rewrite (got ${JSON.stringify(digitAb)})`);

  // --- Ellipsis continuations join regardless of capitalization/digits ---
  const ellCap = settleUnsourcedPercentages("Keep receipts, while failures are 2% to 3%... And can hide fraud.", OPTS);
  check(ellCap === "", `#21313-1: ellipsis + capitalized continuation drops the whole sentence (got ${JSON.stringify(ellCap)})`);
  const ellDig = settleUnsourcedPercentages("Keep receipts, while failures are 2% to 3%... 3-month data follows.", OPTS);
  check(ellDig === "", `#21313-1: ellipsis + digit continuation drops the whole sentence (got ${JSON.stringify(ellDig)})`);
  const ellInd = settleUnsourcedPercentages("Keep receipts, while failures are 2% to 3%... and can hide fraud. Keep track of receipts.", OPTS);
  check(ellInd === "Keep track of receipts.", `#21313-1: ellipsis drop keeps the independent following sentence (got ${JSON.stringify(ellInd)})`);
  const indep = settleUnsourcedPercentages("Keep receipts, while failures are 2% to 3% of Acme Inc. sales. Keep track of receipts.", OPTS);
  check(indep === "Keep receipts. Keep track of receipts.", `#21313-1: independent following sentence after the Inc. rewrite (got ${JSON.stringify(indep)})`);

  // --- Positive control + non-range abbreviation preservation controls ---
  const p1 = settleUnsourcedPercentages("Keep receipts and track costs, while failures are 2% to 3%.", OPTS);
  check(p1 === "Keep receipts and track costs.", `#21313-1: clean-ending positive control stays clause-local (got ${JSON.stringify(p1)})`);
  const c1 = "Save every receipt in the U.S. Keep good records.";
  check(settleUnsourcedPercentages(c1, OPTS) === c1, `#21313-1: non-range abbreviation sentence untouched (got ${JSON.stringify(settleUnsourcedPercentages(c1, OPTS))})`);
  const c2 = "Save every receipt in the U.K. and e.g. track costs.";
  check(settleUnsourcedPercentages(c2, OPTS) === c2, `#21313-1: non-range e.g. sentence untouched (got ${JSON.stringify(settleUnsourcedPercentages(c2, OPTS))})`);
  // Abbreviation + GROUNDED prescriptive range: the owner text carries
  // "food cost below 30%", so the line must stay byte-identical.
  const c3 = "Keep food cost below 30% in the U.S. and record receipts.";
  check(settleUnsourcedPercentages(c3, OPTS) === c3, `#21313-1: grounded range + abbreviation untouched (got ${JSON.stringify(settleUnsourcedPercentages(c3, OPTS))})`);
}

console.log(`test-sweep-c02-percent-ranges: ${checks} checks passed`);