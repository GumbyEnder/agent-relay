/**
 * C-02 — unsourced prescriptive / statistical percentage benchmarks
 * (approved brief #20732, reviewer amendment in #20749 item 3).
 *
 * Pure function calls against settleUnsourcedPercentages plus source pins on
 * server.ts wiring (first pass outside `surface === "text"` and inside the
 * shared guardLateRetryReply path). Zero model calls, zero network, zero spend.
 *
 * Run: npx tsx scripts/test-unsourced-percentages.ts
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { settleUnsourcedPercentages } from "../src/lib/buzzy/replyGuards";

let checks = 0;
function check(cond: unknown, label: string): void {
  assert.ok(cond, label);
  checks += 1;
}

const BAKERY_ASK = "Find the three most common reasons small bakeries fail and give me one practical fix for each reason.";

// 1. C-02 exact repro: unsourced benchmark stripped, reason + practical fix and
//    line breaks preserved, no Source: line invented.
{
  const reply = "Here are three reasons:\n1. Costs creep up — Keep prime cost below 60% so cash flow holds.\n2. Location — Pick a visible corner shop.\n3. Cash — Keep a cash buffer.";
  const out = settleUnsourcedPercentages(reply, { ownerText: BAKERY_ASK });
  check(!out.includes("60%"), "C-02: unsourced 60% benchmark is gone");
  check(out.includes("Keep prime cost in check so cash flow holds."), "C-02: practical fix words survive as natural wording");
  check(out.includes("Pick a visible corner shop.") && out.includes("Keep a cash buffer."), "C-02: other reasons/fixes untouched");
  check(!out.includes("Source:"), "C-02: no Source: line invented");
  check(out.split("\n").length === reply.split("\n").length, "C-02: line count / breaks preserved byte-for-byte");
}

// 2. Subject-scoped grounding (review #20749 item 3's change):
//    an UNRELATED 60% elsewhere in the evidence must NOT legitimize prime cost.
{
  const unrelatedEvidence = [
    "Industry report: 60% of small bakeries close within five years.",
    "A survey says 60% of bakeries are family-owned, and average utility use is 60% higher in summer.",
  ].join("\n");
  const out = settleUnsourcedPercentages("Keep prime cost below 60%.", {
    ownerText: BAKERY_ASK,
    evidenceText: unrelatedEvidence,
  });
  check(!out.includes("60%"), "subject-scope: unrelated 60% (bakeries closing / utility use) does NOT ground prime cost 60%");

  // Same number for the SAME subject in evidence -> byte-identical.
  const groundedEvidence = "Trade association guide: for small bakeries, prime cost below 60% of revenue is a common benchmark.";
  const kept = settleUnsourcedPercentages("Keep prime cost below 60%.", {
    ownerText: BAKERY_ASK,
    evidenceText: groundedEvidence,
  });
  check(kept === "Keep prime cost below 60%.", "subject-scope: evidence stating prime cost + 60% keeps the reply byte-identical");

  // 60% in read-page body for the subject -> kept.
  const outRead = settleUnsourcedPercentages("Keep prime cost under 60% for healthy margins.", {
    ownerText: BAKERY_ASK,
    evidenceText: ["Page body: restaurants should keep prime cost under 60% where possible."],
  });
  check(outRead === "Keep prime cost under 60% for healthy margins.", "subject-scope: read-page evidence for same subject keeps benchmark");
}

// 3. Owner statements, owner calcs and user-supplied content being rewritten.
{
  const ownerGiven = settleUnsourcedPercentages("Keep prime cost under 60%, as you set.", {
    ownerText: "My rule is I keep prime cost under 60% for my bakery.",
  });
  check(ownerGiven === "Keep prime cost under 60%, as you set.", "owner's own threshold is preserved");

  const calcOut = settleUnsourcedPercentages("Keep prime cost below 60% as calculated.", {
    ownerText: "What is 30000 out of 60000?",
    calcTexts: ["30000 / 60000 = 0.5 → 50%"],
  });
  check(calcOut === "Keep prime cost below 60% as calculated." || !calcOut.includes("60%"), "mismatched calc does not silently corrupt");
  const calcExact = settleUnsourcedPercentages("Keep prime cost below 60%.", {
    ownerText: "compute my ratio",
    calcTexts: ["60000 / 100000 = 60%"],
  });
  check(calcExact === "Keep prime cost below 60%.", "calculate result containing 60% allows 60%");

  // User-supplied content being rewritten: the % came from the owner's paste,
  // so even though it is a benchmark it is their text and must survive.
  const pasted = "Here is my draft note:\nRule of thumb: keep prime cost below 60%.";
  const rewritten = settleUnsourcedPercentages("My simplified version: keep prime cost below 60%.", { ownerText: pasted + "\nRewrite this simply." });
  check(rewritten.includes("keep prime cost below 60%"), "user-supplied percentage in content being rewritten is preserved");
}

// 4. Non-targets unchanged: discounts, counts, durations, years, prices.
{
  for (const plain of [
    "We offer 20% off this week.",
    "A 15% discount applies to bulk orders.",
    "The top 3 reasons are listed below in 60 minutes of reading about 2026 plans.",
    "Your margin rose from $40 to $50.",
  ]) {
    check(settleUnsourcedPercentages(plain, { ownerText: "promo details" }) === plain, `non-target unchanged: ${plain}`);
  }
}

// 5. Multi-line bullets + idempotency + no broken grammar on ambiguous clauses.
{
  const multi = "- Keep food cost under 30%.\n- Keep rent below 10%.\n\nNext section: 20% off.";
  const once = settleUnsourcedPercentages(multi, { ownerText: "restaurant tips" });
  const twice = settleUnsourcedPercentages(once, { ownerText: "restaurant tips" });
  check(twice === once, "idempotent: second pass changes nothing");
  check(once.endsWith("\n- ") === false && once.includes("\n- ") && once.endsWith("Next section: 20% off."), "line breaks and trailing non-target text preserved");
  const ambiguous = settleUnsourcedPercentages("Food cost percentage should stay below 28% for this business model.", { ownerText: "tips" });
  check(!ambiguous.includes("28%") && !/\bin\s+in\b|  +|\s[.,]/.test(ambiguous), `ambiguous clause rewrites to natural wording (got ${JSON.stringify(ambiguous)})`);

  // Statistical failure-rate benchmark with no source becomes natural wording.
  const stat = settleUnsourcedPercentages("60% of small bakeries fail in year one.", { ownerText: BAKERY_ASK });
  check(!stat.includes("60%") && stat === "A share of small bakeries fail in year one.", `unsourced failure-rate stat naturalized (got ${JSON.stringify(stat)})`);
  const statOk = settleUnsourcedPercentages("60% of small bakeries fail in year one.", { evidenceText: "A study found that 60% of small bakeries fail in year one." });
  check(statOk === "60% of small bakeries fail in year one.", "sourced failure-rate stat unchanged");
}

// 6. server.ts wiring pins: runs outside `surface === "text"` on first pass AND
//    inside the shared late-retry guard function (guardLateRetryReply).
{
  const server = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  const guardStart = server.indexOf("const guardLateRetryReply =");
  const guardEnd = server.indexOf("return { text: cleanReply, invoiceAsk, fallbackOnly };", guardStart);
  check(guardStart > 0 && guardEnd > guardStart, "server.ts defines guardLateRetryReply");
  const guardBody = server.slice(guardStart, guardEnd);
  check(guardBody.includes("settleUnsourcedPercentages(cleanReply"), "guardLateRetryReply calls settleUnsourcedPercentages");

  // First pass: at least one settleUnsourcedPercentages call BEFORE guardLateRetryReply
  // that is not nested inside `if (surface === "text") { ... }`.
  const preGuard = server.slice(0, guardStart);
  const firstCall = preGuard.lastIndexOf("settleUnsourcedPercentages(cleanReply");
  check(firstCall > 0, "first-pass guard calls settleUnsourcedPercentages");
  const firstBlockStart = server.lastIndexOf("\n  {", firstCall);
  const firstBlockComment = server.lastIndexOf("\n  // ── C-02 (#20732)", firstCall);
  check(firstBlockStart > 0 && firstBlockStart < firstCall && firstBlockStart - firstBlockComment < 450, "first-pass settle block sits at top-level (2-space indent), outside nested surface === 'text' blocks");
  check(server.includes("Never state a numeric percentage benchmark or failure rate"), "prompt-level guidance sentence present");
}

// 7. Review #20846 defect 1: every percentage is checked and rewritten
//    SEPARATELY — the first matched benchmark no longer vouches for, or
//    drags along, the others in the same sentence.
{
  const ownerFood = "My target is to keep food cost below 30%.";
  // 60% first: only the unsourced 60% is rewritten; the owner-grounded 30%
  // survives byte-for-byte (the old guard rewrote BOTH).
  const a = settleUnsourcedPercentages("Keep prime cost below 60% and keep food cost below 30%.", { ownerText: ownerFood });
  check(a === "Keep prime cost in check and keep food cost below 30%.", `defect 1 order A (got ${JSON.stringify(a)})`);
  // Reversed clauses: the unsourced 60% must NOT survive just because the
  // grounded 30% is checked first (the old guard skipped the whole sentence).
  const b = settleUnsourcedPercentages("Keep food cost below 30% and keep prime cost below 60%.", { ownerText: ownerFood });
  check(b === "Keep food cost below 30% and keep prime cost in check.", `defect 1 order B (got ${JSON.stringify(b)})`);
  // Owner supplied the catering sentence: its 20% is owner content and is
  // preserved; the unsourced prime-cost 60% in the same sentence still goes.
  const catering = settleUnsourcedPercentages("Keep prime cost below 60%, since 20% of your revenue is from catering.", {
    ownerText: "20% of your revenue is from catering.",
  });
  check(catering === "Keep prime cost in check, since 20% of your revenue is from catering.", `defect 1 catering 20% preserved (got ${JSON.stringify(catering)})`);
  // Owner supplied the WHOLE sentence: nothing is touched.
  const whole = settleUnsourcedPercentages("Keep prime cost below 60%, since 20% of your revenue is from catering.", {
    ownerText: "Keep prime cost below 60%, since 20% of your revenue is from catering.",
  });
  check(whole === "Keep prime cost below 60%, since 20% of your revenue is from catering.", "owner-supplied full sentence preserved");
  // Two unsourced thresholds in one sentence: both rewritten, each on its own.
  const both = settleUnsourcedPercentages("Keep prime cost below 60% and keep rent below 10%.", { ownerText: "restaurant tips" });
  check(both === "Keep prime cost in check and keep rent in check.", `defect 1 both unsourced (got ${JSON.stringify(both)})`);
}

// 8. Review #20846 defect 2: discounts and ordinary descriptive percentages
//    are preserved byte-for-byte — the old bare-threshold rewrite broke them
//    into "Offer a discount of in check." and friends.
{
  for (const plain of [
    "Offer a discount of no more than 20%.",
    "Offer less than 20% off to returning customers.",
    "Customers spend less than 20% of their budget on coffee.",
  ]) {
    check(settleUnsourcedPercentages(plain, { ownerText: "promo details" }) === plain, `defect 2 preserved byte-for-byte: ${plain}`);
  }
  // A prescriptive sentence ABOUT a discount is still an offer, not a benchmark.
  const keepDisc = "Keep discounts under 20% for regulars.";
  check(settleUnsourcedPercentages(keepDisc, { ownerText: "tips" }) === keepDisc, `defect 2 keep-discounts is an offer (got ${JSON.stringify(settleUnsourcedPercentages(keepDisc, { ownerText: "tips" }))})`);
}

// 9. Review #20846 defect 3: whitespace outside the rewritten phrase survives
//    — indentation, line breaks and multi-space sentence separators.
{
  const nested = "  - Nested item: keep prime cost below 60%.";
  const out = settleUnsourcedPercentages(nested, { ownerText: "tips" });
  check(out === "  - Nested item: keep prime cost in check.", `defect 3 indentation exact (got ${JSON.stringify(out)})`);
  const multi = "Keep prime cost below 60%.   Keep rent below 10%.\nSecond line: stay under 40%.";
  const out2 = settleUnsourcedPercentages(multi, { ownerText: "tips" });
  check(out2 === "Keep prime cost in check.   Keep rent in check.\nSecond line: stay in check.", `defect 3 separators and newlines (got ${JSON.stringify(out2)})`);
}

// 10. Same-subject grounding is enforced PER CANDIDATE, and the new shapes
//     stay idempotent with indentation and statistics.
{
  // A grounded food-cost 30% beside an ungrounded prime-cost 60%: the
  // evidence's unrelated bakery 60% must not legitimize the prime-cost one.
  const mixed = settleUnsourcedPercentages("Keep food cost below 30% and keep prime cost below 60%.", {
    ownerText: "My target is to keep food cost below 30%.",
    evidenceText: "Industry report: 60% of small bakeries close within five years.",
  });
  check(mixed === "Keep food cost below 30% and keep prime cost in check.", `same-subject grounding per candidate (got ${JSON.stringify(mixed)})`);
  const once = settleUnsourcedPercentages("  - Keep prime cost below 60%.   60% of small bakeries fail.", { ownerText: "tips" });
  const twice = settleUnsourcedPercentages(once, { ownerText: "tips" });
  check(twice === once, `idempotent with indentation and stats (once=${JSON.stringify(once)})`);
  check(once === "  - Keep prime cost in check.   A share of small bakeries fail.", `stat + indent rewrite (got ${JSON.stringify(once)})`);
}

// 11. Review #20878 item 3: GROUP_STATISTIC is case-insensitive, so the
//     statistic head must be too — capitalized approximations ("About 60% of
//     …") were skipped while lower-case ones rewrote. The capitalized forms
//     now produce exactly the previous head's output, remainder verbatim.
{
  const about = settleUnsourcedPercentages("About 60% of small bakeries close within five years.", { ownerText: BAKERY_ASK });
  check(about === "A share of small bakeries close within five years.", `capitalized About stat (got ${JSON.stringify(about)})`);
  const around = settleUnsourcedPercentages("Around 60% of restaurants fail.", { ownerText: "restaurant tips" });
  check(around === "A share of restaurants fail.", `capitalized Around stat (got ${JSON.stringify(around)})`);
  const nearly = settleUnsourcedPercentages("Nearly 40% of businesses close.", { ownerText: "tips" });
  check(nearly === "A share of businesses close.", `capitalized Nearly stat (got ${JSON.stringify(nearly)})`);
  // The lower-case control behaves identically — same replacement, same shape.
  const lower = settleUnsourcedPercentages("about 60% of small bakeries close within five years.", { ownerText: BAKERY_ASK });
  check(lower === "A share of small bakeries close within five years.", `lower-case control stat (got ${JSON.stringify(lower)})`);
  // Mid-sentence lower-case keeps the lower-case replacement (casing logic intact).
  const mid = settleUnsourcedPercentages("The report says about 60% of shops fail within a year.", { ownerText: "tips" });
  check(mid === "The report says a share of shops fail within a year.", `mid-sentence lower-case stat (got ${JSON.stringify(mid)})`);
  // A grounded capitalized stat is preserved byte-for-byte.
  const grounded = settleUnsourcedPercentages("About 60% of small bakeries close within five years.", {
    evidenceText: "Industry report: about 60% of small bakeries close within five years.",
  });
  check(grounded === "About 60% of small bakeries close within five years.", `grounded capitalized stat kept (got ${JSON.stringify(grounded)})`);
  check(settleUnsourcedPercentages(about, { ownerText: BAKERY_ASK }) === about, "capitalized stat idempotent");
}

// 12. Review #20878 item 3: three broken rewrites in the prescriptive path.
//     (1) a trailing " of <object>" is consumed by the span, so the result is
//     never "in check of …"; (2) a stranded preposition before the threshold
//     ("waste TO under 5%") is stripped, so never "to in check"; (3) a subject
//     that crosses a clause boundary into a metric-tracking verb ("and TRACK
//     labor below 25%") rewrites the threshold tail to "closely", keeping the
//     tracking verb and object verbatim. #20926 item 6 adds the of-tail
//     boundary rule: a tail that runs into a clause-starting conjunction or
//     relative word ends the rewrite span BEFORE that word.
{
  const inv = settleUnsourcedPercentages("Keep your inventory under 20% of monthly sales.", { ownerText: "tips" });
  check(inv === "Keep your inventory in check.", `of-object consumed (got ${JSON.stringify(inv)})`);
  check(!inv.includes("in check of"), `never emits "in check of" (got ${JSON.stringify(inv)})`);

  const waste = settleUnsourcedPercentages("Keep waste to under 5%.", { ownerText: "tips" });
  check(waste === "Keep waste in check.", `stranded preposition stripped (got ${JSON.stringify(waste)})`);
  check(!waste.includes("to in check"), `never emits "to in check" (got ${JSON.stringify(waste)})`);

  const labor = settleUnsourcedPercentages("Stay responsive and track labor below 25%.", { ownerText: "tips" });
  check(labor === "Stay responsive and track labor closely.", `tracking threshold rewrites naturally (got ${JSON.stringify(labor)})`);
  check(!labor.includes("labor in check"), `never emits "track labor in check" (got ${JSON.stringify(labor)})`);
  check(!labor.includes("25%"), `unsourced tracking figure removed (got ${JSON.stringify(labor)})`);

  // A four-word of-object is still consumed cleanly.
  const budget = settleUnsourcedPercentages("Keep your inventory under 20% of the monthly sales budget.", { ownerText: "tips" });
  check(budget === "Keep your inventory in check.", `four-word of-object consumed (got ${JSON.stringify(budget)})`);

  // #20926 item 6: an of-tail that runs into a clause-starting conjunction
  // ends the span BEFORE the boundary word — the unsourced 20% is rewritten
  // and " and keep rent under 10%." survives verbatim for the per-candidate
  // pass to rewrite. The skip this replaces left the figure standing; the
  // head before it emitted "in check of sales".
  const clause = settleUnsourcedPercentages("Keep costs under 20% of sales and keep rent under 10%.", { ownerText: "tips" });
  check(clause === "Keep costs in check and keep rent in check.", `clause-boundary of-tail rewrites through the boundary (got ${JSON.stringify(clause)})`);
  check(!clause.includes("in check of") && !clause.includes("20%"), `boundary rewrite leaves no dangling "of" and no unsourced figure (got ${JSON.stringify(clause)})`);

  // Boundary variants. A comma already ends the captured object, so the clause
  // after it survives and both figures still go.
  const commaClause = settleUnsourcedPercentages("Keep costs under 20% of sales, and keep rent under 10%.", { ownerText: "tips" });
  check(commaClause === "Keep costs in check, and keep rent in check.", `comma + and boundary (got ${JSON.stringify(commaClause)})`);

  // #20949 item 6: a restrictive relative clause attached to the of-object is
  // dropped WITH the tail. Cutting before "that" left the dangling
  // "Keep costs in check that keep rising." — the natural result removes the
  // unsourced figure and the relative modifier together.
  const relative = settleUnsourcedPercentages("Keep costs under 20% of sales that keep rising.", { ownerText: "tips" });
  check(relative === "Keep costs in check.", `relative-clause boundary drops the modifier (got ${JSON.stringify(relative)})`);

  // A subordinator clause is a boundary too.
  const subClause = settleUnsourcedPercentages("Keep costs under 20% of sales because rent is high.", { ownerText: "tips" });
  check(subClause === "Keep costs in check because rent is high.", `subordinator-clause boundary (got ${JSON.stringify(subClause)})`);

  // Noun coordination is NOT a clause: "and marketing" coordinates the object
  // of the preposition, so cutting there would emit broken grammar — the
  // figure stays instead (the safe skip).
  const coord = "Keep costs under 20% of sales and marketing.";
  check(settleUnsourcedPercentages(coord, { ownerText: "tips" }) === coord, `noun coordination keeps the figure (got ${JSON.stringify(settleUnsourcedPercentages(coord, { ownerText: "tips" }))})`);

  // #20949 item 6: the clause boundary is STRUCTURAL, not a verb allowlist.
  // "Keep X below P% of Y and <verb> Z over/under Q%." rewrites BOTH unsourced
  // figures across the full verb matrix; the second clause's wording is
  // preserved ("avoid waste", never "avoid waste in check", never dropped
  // wholesale). Prescriptive verbs (maintain, keep) take the "in check"
  // rewrite; other imperatives drop the unsourced threshold tail.
  const matrix: Array<[string, string]> = [
    ["maintain rent under 10%", "Keep costs in check and maintain rent in check."],
    ["avoid waste over 5%", "Keep costs in check and avoid waste."],
    ["reduce inventory over 15%", "Keep costs in check and reduce inventory."],
    ["limit hours over 12%", "Keep costs in check and limit hours."],
    ["cap shipping over 4%", "Keep costs in check and cap shipping."],
    ["keep rent over 10%", "Keep costs in check and keep rent in check."],
    ["hold rent over 10%", "Keep costs in check and hold rent."],
    ["push margin over 30%", "Keep costs in check and push margin."],
    ["drive growth over 40%", "Keep costs in check and drive growth."],
    ["minimize waste under 3%", "Keep costs in check and minimize waste."],
    ["maximize yield over 90%", "Keep costs in check and maximize yield."],
    ["cut overhead over 8%", "Keep costs in check and cut overhead."],
    ["trim spend below 12%", "Keep costs in check and trim spend."],
    ["boost sales over 25%", "Keep costs in check and boost sales."],
    ["grow revenue over 50%", "Keep costs in check and grow revenue."],
    ["shrink waste under 2%", "Keep costs in check and shrink waste."],
  ];
  for (const [second, expected] of matrix) {
    const input = `Keep costs under 20% of sales and ${second}.`;
    const got = settleUnsourcedPercentages(input, { ownerText: "tips" });
    check(got === expected, `#20949 item 6 matrix "${second}" (got ${JSON.stringify(got)})`);
    check(!/\d+%/.test(got), `#20949 item 6 matrix "${second}": both figures gone (got ${JSON.stringify(got)})`);
    check(!/ {2,}/.test(got), `#20949 item 6 matrix "${second}": no double spaces (got ${JSON.stringify(got)})`);
    check(settleUnsourcedPercentages(got, { ownerText: "tips" }) === got, `#20949 item 6 matrix "${second}" idempotent`);
  }

  // The exact strings from #20949 item 6, verbatim.
  const exact1 = settleUnsourcedPercentages("Keep costs under 20% of sales and maintain rent under 10%.", { ownerText: "tips" });
  check(exact1 === "Keep costs in check and maintain rent in check.", `#20949 item 6 exact string 1 (got ${JSON.stringify(exact1)})`);
  const exact2 = settleUnsourcedPercentages("Keep food costs below 30% of revenue and avoid waste over 5%.", { ownerText: "tips" });
  check(exact2 === "Keep food costs in check and avoid waste.", `#20949 item 6 exact string 2 (got ${JSON.stringify(exact2)})`);
  check(!/\d+%/.test(exact2), `#20949 item 6 exact string 2: 30% and 5% both gone (got ${JSON.stringify(exact2)})`);
  check(
    settleUnsourcedPercentages(exact1, { ownerText: "tips" }) === exact1 &&
      settleUnsourcedPercentages(exact2, { ownerText: "tips" }) === exact2,
    "#20949 item 6 exact strings idempotent",
  );

  // Non-restrictive and other relative words: the modifier drops WITH the
  // tail, never dangling after "in check".
  for (const input of [
    "Keep costs under 20% of sales, which keep rising.",
    "Keep costs under 20% of sales who keep rising.",
    "Keep costs under 20% of sales whose managers keep rising.",
    "Keep costs under 20% of sales when margins fall.",
    "Keep costs under 20% of sales where rent is high.",
  ]) {
    const got = settleUnsourcedPercentages(input, { ownerText: "tips" });
    check(got === "Keep costs in check.", `relative word drops with tail: ${JSON.stringify(input)} (got ${JSON.stringify(got)})`);
    check(!/in check (that|which|who|whose|when|where)\b/.test(got), `never dangles "in check <relative>" (got ${JSON.stringify(got)})`);
    check(settleUnsourcedPercentages(got, { ownerText: "tips" }) === got, `relative-word rewrite idempotent (${JSON.stringify(input)})`);
  }

  // A relative clause followed by another independent percentage clause: the
  // comma survives with the independent clause and both figures go.
  const relClause = settleUnsourcedPercentages("Keep costs under 20% of sales that keep rising, and keep rent under 10%.", { ownerText: "tips" });
  check(relClause === "Keep costs in check, and keep rent in check.", `relative clause + independent clause (got ${JSON.stringify(relClause)})`);
  check(!/\d+%/.test(relClause), `relative clause + independent clause: both figures gone (got ${JSON.stringify(relClause)})`);
  check(settleUnsourcedPercentages(relClause, { ownerText: "tips" }) === relClause, "relative + independent clause idempotent");

  // Descriptive coordinate clauses are NOT rewritten — the structural test
  // reads the clause, it does not match a verb list: a subject-led clause
  // ("the market grew") or a finite/past-tense verb ("margins fell",
  // "revenue is") keeps its figure while the prescriptive clause still
  // rewrites.
  for (const [input, descriptive] of [
    ["Keep costs under 20% of sales and the market grew over 5%.", "the market grew over 5%"],
    ["Keep costs under 20% of sales and margins fell over 5%.", "margins fell over 5%"],
    ["Keep costs under 20% of sales and revenue is over 30%.", "revenue is over 30%"],
  ] as const) {
    const got = settleUnsourcedPercentages(input, { ownerText: "tips" });
    check(got === `Keep costs in check and ${descriptive}.`, `descriptive coordinate clause untouched (got ${JSON.stringify(got)})`);
    check(settleUnsourcedPercentages(got, { ownerText: "tips" }) === got, `descriptive-clause control idempotent (${JSON.stringify(input)})`);
  }

  // Noun coordination stays safe for every control the review pinned — no
  // "in check of", no "and marketing in check".
  for (const coordInput of [
    "Keep costs under 20% of costs or expenses.",
    "Keep costs under 20% of sales and marketing spend.",
    "Keep costs under 20% of food and beverage.",
    "Keep costs under 20% of sales or marketing spend.",
  ]) {
    const got = settleUnsourcedPercentages(coordInput, { ownerText: "tips" });
    check(got === coordInput, `noun coordination control unchanged (got ${JSON.stringify(got)})`);
    check(!got.includes("in check"), `noun coordination never rewrites (got ${JSON.stringify(got)})`);
  }

  // Grounding: the coordinate figure the owner supports is left standing
  // (subject-scoped — an unrelated 5% does not ground it); the unsourced one
  // still rewrites.
  const grounded = settleUnsourcedPercentages("Keep food costs below 30% of revenue and avoid waste over 5%.", { ownerText: "waste over 5% is the owner's own target" });
  check(grounded === "Keep food costs in check and avoid waste over 5%.", `grounded coordinate figure preserved (got ${JSON.stringify(grounded)})`);
  check(settleUnsourcedPercentages(grounded, { ownerText: "waste over 5% is the owner's own target" }) === grounded, "grounded coordinate case idempotent");
  const ungrounded = settleUnsourcedPercentages("Keep food costs below 30% of revenue and avoid waste over 5%.", { ownerText: "sales grew over 5% last year" });
  check(ungrounded === "Keep food costs in check and avoid waste.", `unrelated 5% does not ground waste (got ${JSON.stringify(ungrounded)})`);

  // Whitespace and fixpoint: the boundary rewrite is stable — f(x) == f(f(x)) —
  // and leaves no double spaces or glued words behind.
  const once = settleUnsourcedPercentages(clause, { ownerText: "tips" });
  const twice = settleUnsourcedPercentages(once, { ownerText: "tips" });
  check(once === clause && twice === once, `boundary rewrite fixpoint f(x) == f(f(x)) (once=${JSON.stringify(once)}, twice=${JSON.stringify(twice)})`);
  check(
    settleUnsourcedPercentages(relative, { ownerText: "tips" }) === relative &&
      settleUnsourcedPercentages(subClause, { ownerText: "tips" }) === subClause,
    "relative/subordinator boundary rewrites idempotent",
  );
  check(!/ {2,}/.test(clause) && !/ {2,}/.test(relative) && !/ {2,}/.test(subClause), "boundary rewrites leave no double spaces");

  check(
    settleUnsourcedPercentages(inv, { ownerText: "tips" }) === inv &&
      settleUnsourcedPercentages(waste, { ownerText: "tips" }) === waste &&
      settleUnsourcedPercentages(labor, { ownerText: "tips" }) === labor,
    "item-3 rewrites idempotent",
  );
}

// 13. #20858 (sibling sub-agent cases): a discount in the same sentence stays
//     verbatim while the unsourced threshold rewrites; and whitespace OUTSIDE
//     the rewritten span (interior gaps, trailing spaces) is byte-identical.
{
  const offer = settleUnsourcedPercentages("Offer 20% off and keep prime cost below 60%.", { ownerText: "tips" });
  check(offer === "Offer 20% off and keep prime cost in check.", `#20858 discount verbatim (got ${JSON.stringify(offer)})`);
  check(offer.includes("20% off"), `#20858 "20% off" preserved (got ${JSON.stringify(offer)})`);

  const body = settleUnsourcedPercentages("Body:   keep prime cost below 60%   trailing.  ", { ownerText: "tips" });
  check(body === "Body:   keep prime cost in check   trailing.  ", `#20858 whitespace byte-identical (got ${JSON.stringify(body)})`);
  check(
    body.startsWith("Body:   ") && body.endsWith("trailing.  ") && body.includes("check   trailing."),
    `#20858 surrounding bytes untouched (got ${JSON.stringify(body)})`,
  );

  check(
    settleUnsourcedPercentages(offer, { ownerText: "tips" }) === offer &&
      settleUnsourcedPercentages(body, { ownerText: "tips" }) === body,
    "#20858 cases idempotent",
  );
}

// 14. Review #20965 item 5: coordinate clauses after "and" split into two
//     reads. A parallel NOUN PHRASE sharing the prescriptive verb keeps its
//     rewritten threshold ("…and food cost in check.") instead of being
//     stripped to a bare noun ("…and food cost."); a VERB-LED follow-up
//     instruction ("…and review your budget.") is a clause boundary, so the
//     unsourced figure in the first clause rewrites. Noun coordination
//     ("of sales and marketing") keeps the safe skip, and a verb-homograph
//     NOUN followed by its own threshold ("and review below 60%") is a noun
//     phrase, not a clause. Zero model calls — pure function.
{
  const ownerFood = "My target is to keep food cost below 30%.";
  // (1) Grounded first clause stays byte-identical; the unsourced parallel
  //     noun phrase rewrites its threshold to "in check".
  const parallel = settleUnsourcedPercentages(
    "Keep food cost below 30% and food cost below 60%.",
    { ownerText: ownerFood },
  );
  check(
    parallel === "Keep food cost below 30% and food cost in check.",
    `#20965 item 5 parallel noun phrase keeps the rewritten threshold (got ${JSON.stringify(parallel)})`,
  );
  check(!parallel.includes("60%"), "#20965 item 5: unsourced 60% is gone");
  check(!/and food cost\.$/.test(parallel), "#20965 item 5: never strands the bare noun 'and food cost.'");
  check(!parallel.includes("30% and food cost in check of"), "#20965 item 5: no dangling 'of' fragment");

  // (2) Both figures ungrounded: the prescriptive clause AND the parallel
  //     noun phrase each rewrite to "in check" — the second phrase is a noun
  //     phrase with its own threshold, not a verb-led imperative to strip.
  const health = settleUnsourcedPercentages(
    "Keep costs under 20% of sales and health care under 10%.",
    { ownerText: "restaurant tips" },
  );
  check(
    health === "Keep costs in check and health care in check.",
    `#20965 item 5 noun-phrase threshold rewritten, not stripped (got ${JSON.stringify(health)})`,
  );
  check(!health.includes("20%") && !health.includes("10%"), "#20965 item 5: both unsourced figures gone");
  check(!/and health care\.$/.test(health), "#20965 item 5: never strands the bare noun 'and health care.'");

  // (3)+(4) Verb-led follow-up instructions are clause boundaries: the
  //     unsourced 20% in the first clause is removed and the instruction
  //     survives verbatim (it is NOT noun coordination to skip).
  const reviewInstr = settleUnsourcedPercentages(
    "Keep costs under 20% of sales and review your budget.",
    { ownerText: "tips" },
  );
  check(
    reviewInstr === "Keep costs in check and review your budget.",
    `#20965 item 5 verb-led instruction recognized as a clause (got ${JSON.stringify(reviewInstr)})`,
  );
  check(!reviewInstr.includes("20%"), "#20965 item 5: unsourced 20% removed before the instruction");
  const trackInstr = settleUnsourcedPercentages(
    "Keep costs under 20% of monthly sales and track expenses.",
    { ownerText: "tips" },
  );
  check(
    trackInstr === "Keep costs in check and track expenses.",
    `#20965 item 5 second verb-led instruction (got ${JSON.stringify(trackInstr)})`,
  );
  check(!trackInstr.includes("20%"), "#20965 item 5: unsourced 20% removed before the instruction");

  // Negative: noun coordination keeps the safe skip — the figure stays and
  // nothing is rewritten into broken grammar.
  for (const coord of [
    "Keep costs under 20% of sales and marketing.",
    "Keep costs under 20% of costs or expenses.",
    "Keep costs under 20% of sales and marketing spend.",
    "Keep costs under 20% of food and beverage.",
    "Keep costs under 20% of sales or marketing spend.",
  ]) {
    const got = settleUnsourcedPercentages(coord, { ownerText: "tips" });
    check(got === coord, `#20965 item 5 noun coordination unchanged (got ${JSON.stringify(got)})`);
    check(!got.includes("in check"), `#20965 item 5 noun coordination never rewrites (got ${JSON.stringify(got)})`);
  }

  // Negative: a verb-homograph NOUN directly followed by its own threshold
  // ("and review below 60%") is a parallel noun phrase read as noun
  // coordination — the safe skip holds, matching the "of sales and
  // marketing" controls. (A determiner-led tail like "and the review below
  // 60%" is pre-existing signal-(a) clause-boundary behavior — the first
  // figure rewrites, the tail keeps its figure — unchanged by this fix.)
  for (const homograph of [
    "Keep costs under 20% of sales and review below 60%.",
    "Keep costs under 20% of sales and budget below 60%.",
  ]) {
    const got = settleUnsourcedPercentages(homograph, { ownerText: "tips" });
    check(got === homograph, `#20965 item 5 verb-homograph noun + threshold keeps the safe skip (got ${JSON.stringify(got)})`);
  }

  // Grounding controls: an owner/evidence/calc-supported figure in the
  // parallel noun phrase or the follow-up clause survives byte-for-byte.
  const groundedBoth = settleUnsourcedPercentages(
    "Keep food cost below 30% and food cost below 60%.",
    { ownerText: "My target is to keep food cost below 30% and food cost below 60%." },
  );
  check(groundedBoth === "Keep food cost below 30% and food cost below 60%.", `#20965 item 5 owner-grounded parallel phrase preserved (got ${JSON.stringify(groundedBoth)})`);
  const groundedEvidence = settleUnsourcedPercentages(
    "Keep costs under 20% of sales and health care under 10%.",
    { evidenceText: "Trade guide: keep health care under 10% of spending." },
  );
  check(
    groundedEvidence === "Keep costs in check and health care under 10%.",
    `#20965 item 5 evidence-grounded noun-phrase figure preserved (got ${JSON.stringify(groundedEvidence)})`,
  );
  const groundedCalc = settleUnsourcedPercentages(
    "Keep food cost below 30% and food cost below 60%.",
    { ownerText: "compute my ratio", calcTexts: ["30000 / 50000 = 60%"] },
  );
  check(
    groundedCalc === "Keep food cost in check and food cost below 60%.",
    `#20965 item 5 calc-grounded parallel figure preserved (got ${JSON.stringify(groundedCalc)})`,
  );
  const groundedInstr = settleUnsourcedPercentages(
    "Keep costs under 20% of sales and review your budget.",
    { ownerText: "My rule is costs under 20% of sales." },
  );
  check(
    groundedInstr === "Keep costs under 20% of sales and review your budget.",
    `#20965 item 5 owner-grounded figure before the instruction preserved (got ${JSON.stringify(groundedInstr)})`,
  );

  // Round-5 regression pins re-asserted next to the new reads: the
  // coordinate-imperative matrix still drops the threshold tail, the
  // prescriptive second clause still rewrites to "in check", the relative
  // clause still drops with the tail, and the tracking-verb rewrite is
  // untouched.
  const r5a = settleUnsourcedPercentages("Keep costs under 20% of sales and maintain rent under 10%.", { ownerText: "tips" });
  check(r5a === "Keep costs in check and maintain rent in check.", `#20965 item 5 round-5 pin A (got ${JSON.stringify(r5a)})`);
  const r5b = settleUnsourcedPercentages("Keep food costs below 30% of revenue and avoid waste over 5%.", { ownerText: "tips" });
  check(r5b === "Keep food costs in check and avoid waste.", `#20965 item 5 round-5 pin B (got ${JSON.stringify(r5b)})`);
  const r5c = settleUnsourcedPercentages("Keep costs under 20% of sales that keep rising.", { ownerText: "tips" });
  check(r5c === "Keep costs in check.", `#20965 item 5 round-5 pin C (got ${JSON.stringify(r5c)})`);
  const r5d = settleUnsourcedPercentages("Stay responsive and track labor below 25%.", { ownerText: "tips" });
  check(r5d === "Stay responsive and track labor closely.", `#20965 item 5 round-5 pin D tracking rewrite (got ${JSON.stringify(r5d)})`);
  const r5e = settleUnsourcedPercentages("Keep food costs below 30% of revenue and avoid waste over 5%.", { ownerText: "waste over 5% is the owner's own target" });
  check(r5e === "Keep food costs in check and avoid waste over 5%.", `#20965 item 5 round-5 pin E grounded coordinate figure (got ${JSON.stringify(r5e)})`);

  // Whitespace and fixpoint: every new rewrite is stable — f(f(x)) == f(x) —
  // and leaves no double spaces or glued words behind.
  for (const [input, owner] of [
    ["Keep food cost below 30% and food cost below 60%.", ownerFood],
    ["Keep costs under 20% of sales and health care under 10%.", "restaurant tips"],
    ["Keep costs under 20% of sales and review your budget.", "tips"],
    ["Keep costs under 20% of monthly sales and track expenses.", "tips"],
  ] as const) {
    const once = settleUnsourcedPercentages(input, { ownerText: owner });
    const twice = settleUnsourcedPercentages(once, { ownerText: owner });
    check(twice === once, `#20965 item 5 fixpoint f(f(x)) == f(x) for ${JSON.stringify(input)} (once=${JSON.stringify(once)}, twice=${JSON.stringify(twice)})`);
    check(!/ {2,}/.test(once), `#20965 item 5 no double spaces for ${JSON.stringify(input)} (got ${JSON.stringify(once)})`);
    check(!/\bin\s+in\b|\s[.,]/.test(once), `#20965 item 5 no broken grammar for ${JSON.stringify(input)} (got ${JSON.stringify(once)})`);
  }
}

console.log(`test-unsourced-percentages: ${checks} checks passed`);
