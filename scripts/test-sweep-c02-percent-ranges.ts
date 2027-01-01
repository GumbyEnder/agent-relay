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
  check(out1.includes("a substantial share"), `#21027-1: natural honest wording (got ${JSON.stringify(out1)})`);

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

console.log(`test-sweep-c02-percent-ranges: ${checks} checks passed`);