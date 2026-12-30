// H-45: two conflicting counts of the same thing are a question, not a choice.
//
// Live signed-in QA (buzzygrok #20328 item 5): the person needs to reach 100
// mugs, "Lena counted 72 and Omar 64 and neither count is checked." BeeZilla
// answered the two conditional outcomes (28 or 36 more) and treated the two
// conflicting counts as interchangeable branches — it never resolved, or even
// flagged, that the input itself was unresolved.
//
// The fix has two halves (AGENTS.md: "enforced by code, never only described to
// a model"; buzzygrok: behavioral tests, no paid model):
//   1. the persona states the rule (oneMode.ts CONFLICTING NUMBERS), and
//   2. flagUnresolvedCounts in replyGuards.ts is the deterministic backstop —
//      input -> output on a string, so this suite exercises it directly.
//
// These tests are BEHAVIORAL: real asks and replies in, the surfaced reply (or
// the decision to leave the reply alone) out. They do not call a model, and
// they must not false-positive on normal arithmetic or two genuinely different
// quantities.
//
//   usage: npx tsx scripts/test-sweep-h45-unresolved-counts.ts
import {
  unresolvedCountConflict,
  flagUnresolvedCounts,
  countConflictQuestion,
  countConflictSurfaced,
} from "../src/lib/buzzy/replyGuards";
import { ONE_PERSONA } from "../src/lib/buzzy/oneMode";

let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail?: string) => {
  if (ok) { passed++; console.log("ok   ", name); }
  else { failed++; console.log("FAIL ", name, detail ? "— " + detail : ""); }
};

// ── The H-45 repro shape is flagged ───────────────────────────────────────
{
  const ask =
    "I need to reach 100 mugs, but Lena counted 72 and Omar 64 and neither count is checked.";
  const c = unresolvedCountConflict(ask);
  check(
    "the H-45 mugs ask is an unresolved conflict",
    !!c && c.figures.includes(72) && c.figures.includes(64),
    JSON.stringify(c),
  );
  check("both named sources are read", !!c && c.sources.join(" ") === "Lena Omar", JSON.stringify(c));

  // The failure reply gave both branches and never surfaced the conflict.
  const failureReply = "You need to make 28 or 36 more mugs to reach 100.";
  check("the interchangeable reply has not surfaced the conflict", !countConflictSurfaced(failureReply));
  const surfaced = flagUnresolvedCounts(failureReply, ask);
  check(
    "the backstop asks which count is right",
    /which (?:one )?count is right/.test(surfaced) && /Lena counted 72/.test(surfaced) && /Omar counted 64/.test(surfaced),
    surfaced,
  );
  check("the reply's own answer is kept", surfaced.startsWith(failureReply), surfaced);
}

// ── The live failing prompt (buzzygrok hold): lower-case names, verb "wrote" ──
{
  const ask =
    "how many replacement mugs do i need to order to reach 100 mugs exactly? my two counts today disagree and i havent checked either one: lena wrote 72 mugs, omar wrote 64 mugs. ";
  const c = unresolvedCountConflict(ask);
  check(
    "the exact H-45 failing prompt is detected",
    !!c && c.figures.includes(72) && c.figures.includes(64),
    JSON.stringify(c),
  );
  check(
    "lower-case sources and the verb 'wrote' are read",
    !!c && c.sources.join(" ") === "lena omar" && c.verbs?.join(" ") === "wrote wrote",
    JSON.stringify(c),
  );

  const reply = "You need 28 or 36 more mugs.";
  check("the failing reply has not surfaced the conflict", !countConflictSurfaced(reply));
  const surfaced = flagUnresolvedCounts(reply, ask);
  check("the failing reply keeps its own words", surfaced.startsWith(reply), surfaced);
  check(
    "the question names 72 & 64 and Lena & Omar with the verb 'wrote'",
    /Lena wrote 72 and Omar wrote 64/.test(surfaced) && /72/.test(surfaced) && /64/.test(surfaced),
    surfaced,
  );
  check(
    "the question asks which count is right",
    /which (?:one )?count is (?:right|correct)/.test(surfaced) || /which one is correct/.test(surfaced),
    surfaced,
  );

  // Genuinely committing / acknowledging-conflict replies stay untouched.
  check(
    "a commit stays untouched on the exact prompt",
    flagUnresolvedCounts("I'll go with Lena's 72, so you need 28 more.", ask) === "I'll go with Lena's 72, so you need 28 more.",
  );
  check(
    "a disagreement that asks which is correct stays untouched on the exact prompt",
    flagUnresolvedCounts("Lena's 72 and Omar's 64 disagree — which count is correct?", ask) ===
      "Lena's 72 and Omar's 64 disagree — which count is correct?",
  );
}

// ── A conditional "If X is right" reply is STILL a conflict to surface ────
{
  const ask =
    "how many replacement mugs do i need to order to reach 100 mugs exactly? my two counts today disagree and i havent checked either one: lena wrote 72 mugs, omar wrote 64 mugs. ";
  const conditionalReply = "If Lena is right, you need 28 more. If Omar is right, you need 36 more.";
  // The branching reply treats the two counts as interchangeable -> re-flag.
  check("a conditional 'If X is right' reply has not committed", !countConflictSurfaced(conditionalReply));
  const surfaced = flagUnresolvedCounts(conditionalReply, ask);
  check("a conditional 'If X is right' reply gets the question appended", surfaced !== conditionalReply, surfaced);
  check("the conditional reply keeps its own words", surfaced.startsWith(conditionalReply), surfaced);
  check(
    "the conditional reply's appended question still names both counts",
    /Lena wrote 72 and Omar wrote 64/.test(surfaced),
    surfaced,
  );
}

// ── Different things are not a conflict (buzzygrok hold) ──────────────────
{
  // Two counts of different days / stores, or different items: no conflict.
  check(
    "Monday-at-one-store vs Tuesday-at-another is not a conflict",
    unresolvedCountConflict("Monday's count at the downtown store was 72 and Tuesday's count at the uptown store was 64") === null,
  );
  check(
    "Lena at Store A on Monday vs Omar at Store B on Tuesday is not a conflict",
    unresolvedCountConflict("Lena counted 72 mugs at Store A on Monday and Omar counted 64 mugs at Store B on Tuesday") === null,
  );
  check(
    "different items (mugs vs plates) by two sources is not a conflict",
    unresolvedCountConflict("Lena counted 72 mugs and Omar counted 64 plates") === null,
  );
  check(
    "a later count of something else is not flagged",
    unresolvedCountConflict("Lena counted 72 mugs; but she also counted 5 plates") === null,
  );
  // The reply is left byte-identical for a non-conflict ask.
  const storeAsk = "Lena counted 72 mugs at Store A on Monday and Omar counted 64 mugs at Store B on Tuesday";
  check(
    "flagUnresolvedCounts leaves a different-things reply byte-identical",
    flagUnresolvedCounts("You need 28 or 36 more.", storeAsk) === "You need 28 or 36 more.",
  );
}

// ── Plain sums and separate locations are NOT conflicts (reviewer holds) ──
{
  // NEGATIVE 1: two write-counts summed "altogether" is a plain sum, not a conflict.
  const emailsAsk =
    "Lena wrote 10 emails and Omar wrote 12 emails. How many emails did they write altogether?";
  const emailsReply = "They wrote 22 emails.";
  check("emails-together ask is not a conflict", unresolvedCountConflict(emailsAsk) === null);
  check(
    "emails-together reply is left byte-identical",
    flagUnresolvedCounts(emailsReply, emailsAsk) === emailsReply,
  );

  // NEGATIVE 2: two counts at two different named stores, an additive "in total".
  const storesAsk =
    "Lena counted 72 mugs at Store A and Omar counted 64 mugs at Store B. How many mugs are there in total?";
  const storesReply = "There are 136 mugs in total.";
  check("Store A vs Store B 'in total' ask is not a conflict", unresolvedCountConflict(storesAsk) === null);
  check(
    "Store A vs Store B 'in total' reply is left byte-identical",
    flagUnresolvedCounts(storesReply, storesAsk) === storesReply,
  );

  // Same two stores WITHOUT an additive "in total" still do not conflict: the two named
  // locations are two separate store counts, never a conflict of one total.
  const storesNoTotal = "Lena counted 72 mugs at Store A and Omar counted 64 mugs at Store B.";
  check(
    "Store A vs Store B without 'in total' is still not a conflict",
    unresolvedCountConflict(storesNoTotal) === null,
  );

  // Plain sum without store letters: an additive "in total" over one kind of item.
  const sumAsk = "Lena counted 72 mugs and Omar counted 64 mugs. How many mugs in total?";
  const sumReply = "136 mugs.";
  check("plain 'mugs in total' ask is not a conflict", unresolvedCountConflict(sumAsk) === null);
  check(
    "plain 'mugs in total' reply is left byte-identical",
    flagUnresolvedCounts(sumReply, sumAsk) === sumReply,
  );

  // REVIEWER HOLD: UNRESOLVED_CONTEXT used to match bare `count` (the `count` in
  // "... count together?") and standalone `different` ("... different customers ..."),
  // so these two plain sums were mis-flagged as conflicts. Both must stay null and the
  // sum replies must come back byte-identical.
  const boxesAsk =
    "Lena counted 10 boxes and Omar counted 5 boxes. How many boxes did they count together?";
  check("boxes-... count together? ask is not a conflict", unresolvedCountConflict(boxesAsk) === null);
  check(
    "boxes-... count together? reply (with 'together') is left byte-identical",
    flagUnresolvedCounts("They counted 15 boxes together.", boxesAsk) === "They counted 15 boxes together.",
  );
  check(
    "boxes-... count together? reply (bare) is left byte-identical",
    flagUnresolvedCounts("They counted 15 boxes.", boxesAsk) === "They counted 15 boxes.",
  );

  const customersAsk =
    "Lena wrote 10 emails and Omar wrote 12 emails to different customers. How many emails did they write altogether?";
  check(
    "emails-to-different-customers ask is not a conflict (standalone 'different' is not disagreement)",
    unresolvedCountConflict(customersAsk) === null,
  );
  check(
    "emails-to-different-customers reply (with 'altogether') is left byte-identical",
    flagUnresolvedCounts("They wrote 22 emails altogether.", customersAsk) === "They wrote 22 emails altogether.",
  );
  check(
    "emails-to-different-customers reply (bare) is left byte-identical",
    flagUnresolvedCounts("They wrote 22 emails.", customersAsk) === "They wrote 22 emails.",
  );
}

// ── REVIEWER HOLD (buzzygrok #20562): the additive forms above missed two more plain
// sums — "Add their counts … What is the sum?" and "… What is the total count of these
// two figures?" — because ADDITIVE_TOTAL required `sum of`/`total of` or `add … up`.
// Both are plain sums (never a conflict) and must stay null with byte-identical sum
// replies. The SAME questions wrapped in an explicit disagreement/unverified framing
// are still flagged — the override wins over the extended additive forms.
{
  const addTheirsAsk = "Lena counted 10 mugs and Omar counted 12 mugs. Add their counts. What is the sum?";
  check("'Add their counts. What is the sum?' is a plain sum, not a conflict", unresolvedCountConflict(addTheirsAsk) === null);
  for (const reply of ["They counted 22 mugs in all.", "The total count is 22 mugs.", "The sum is 22 mugs."]) {
    check(
      `'Add their counts. What is the sum?' keeps the sum reply byte-identical`,
      flagUnresolvedCounts(reply, addTheirsAsk) === reply,
    );
  }

  const totalCountAsk =
    "Lena counted 10 mugs and Omar counted 12 mugs. What is the total count of these two figures?";
  check(
    "'What is the total count of these two figures?' is a plain sum, not a conflict",
    unresolvedCountConflict(totalCountAsk) === null,
  );
  for (const reply of ["They counted 22 mugs in all.", "The total count is 22 mugs.", "The sum is 22 mugs."]) {
    check(
      `'What is the total count …?' keeps the sum reply byte-identical`,
      flagUnresolvedCounts(reply, totalCountAsk) === reply,
    );
  }

  // Positive override controls: the same questions + explicit disagreement/unverified
  // wording are STILL conflicts, and the backstop still appends the honest question.
  const addTheirsConflictAsk =
    "Lena counted 10 mugs and Omar counted 12 mugs, and my two counts disagree — I haven't checked either. Add their counts. What is the sum?";
  const addTheirsConflict = unresolvedCountConflict(addTheirsConflictAsk);
  check(
    "'Add their counts …' + explicit disagreement IS a conflict",
    !!addTheirsConflict && addTheirsConflict.figures.includes(10) && addTheirsConflict.figures.includes(12),
    JSON.stringify(addTheirsConflict),
  );
  const addTheirsSurfaced = flagUnresolvedCounts("They counted 22 mugs.", addTheirsConflictAsk);
  check(
    "the unresolved 'Add their counts …' reply gets the question appended",
    addTheirsSurfaced !== "They counted 22 mugs." &&
      addTheirsSurfaced.startsWith("They counted 22 mugs.") &&
      /Lena counted 10 and Omar counted 12/.test(addTheirsSurfaced),
    addTheirsSurfaced,
  );

  const totalCountConflictAsk =
    "Lena counted 10 mugs and Omar counted 12 mugs — neither count is verified. What is the total count of these two figures?";
  const totalCountConflict = unresolvedCountConflict(totalCountConflictAsk);
  check(
    "'What is the total count …?' + unverified wording IS a conflict",
    !!totalCountConflict && totalCountConflict.figures.includes(10) && totalCountConflict.figures.includes(12),
    JSON.stringify(totalCountConflict),
  );
  const totalCountSurfaced = flagUnresolvedCounts("They counted 22 mugs.", totalCountConflictAsk);
  check(
    "the unresolved 'What is the total count …?' reply gets the question appended",
    totalCountSurfaced !== "They counted 22 mugs." &&
      totalCountSurfaced.startsWith("They counted 22 mugs.") &&
      /Lena counted 10 and Omar counted 12/.test(totalCountSurfaced),
    totalCountSurfaced,
  );
}

// ── Positive control: the SAME plain sums, but with genuine unverified/disagreeing
// wording added, MUST be flagged (the override stays precise, not dropped). ─────────
{
  const boxesAsk =
    "Lena counted 10 boxes and Omar counted 5 boxes. I haven't checked either count — my two counts disagree. How many boxes did they count together?";
  const c = unresolvedCountConflict(boxesAsk);
  check(
    "boxes ask + 'haven't checked ... my two counts disagree' IS a conflict",
    !!c && c.figures.includes(10) && c.figures.includes(5),
    JSON.stringify(c),
  );
  const reply = "They counted 15 boxes together.";
  const surfaced = flagUnresolvedCounts(reply, boxesAsk);
  check(
    "the unresolved boxes reply keeps its own words and gets the question appended",
    surfaced !== reply &&
      surfaced.startsWith(reply) &&
      /Lena counted 10 and Omar counted 5/.test(surfaced),
    surfaced,
  );
}

// ── Bare "wrote" without explicit conflict context is a sum, not a conflict ─
// `wrote` is a generic verb (emails, notes, lines). Two write-counts are only an
// unresolved conflict when the ask flags them as disagreeing/unchecked (the H-45
// prompt — "my two counts ... disagree ... havent checked" — is the retest case). A
// bare "wrote 72 mugs, wrote 64 mugs" carries no conflict framing, so it must not fire
// on its own — leaving the reply untouched rather than inventing a conflict.
{
  check(
    "bare 'lena wrote 72 mugs, omar wrote 64 mugs' is not flagged (no conflict context)",
    unresolvedCountConflict("lena wrote 72 mugs, omar wrote 64 mugs") === null,
  );
}

// ── REVIEWER HOLD (buzzygrok #20600): bare `total` in ADDITIVE_TOTAL suppressed a
// target-gap conflict question ("total number I need to order to reach 100"), which
// is NOT a sum of the stated figures. Must be detected again, with explicit
// disagreement still overriding, while genuine sum-of-figures questions stay sums.
{
  const targetAsk =
    "Lena counted 72 mugs, Omar counted 64 mugs. What is the total number I need to order to reach 100?";
  const c = unresolvedCountConflict(targetAsk);
  check(
    "'total number I need to order to reach 100' is detected as a conflict",
    !!c && c.figures.join(",") === "72,64" && c.sources.join(",") === "Lena,Omar",
    JSON.stringify(c),
  );
  const reply = "You need 28 or 36 more mugs to reach 100.";
  const surfaced = flagUnresolvedCounts(reply, targetAsk);
  check(
    "the target-gap reply gets the which-count question appended and keeps its words",
    surfaced.startsWith(reply) &&
      surfaced !== reply &&
      /Lena counted 72 and Omar counted 64/.test(surfaced) &&
      /which (?:one )?count is right/.test(surfaced),
    surfaced,
  );

  const targetDisagreeAsk =
    "Lena counted 72 mugs, Omar counted 64 mugs, and my two counts disagree — neither count is checked. What is the total number I need to order to reach 100?";
  check(
    "explicit disagreement/unverified wording overrides on the target question",
    unresolvedCountConflict(targetDisagreeAsk) !== null,
  );

  // Plain sums of the stated figures that use `total` still stay plain sums.
  for (const plainSum of [
    "Lena counted 10 mugs and Omar counted 12 mugs. What is the total count of these two figures?",
    "Lena counted 10 mugs and Omar counted 12 mugs. What is the total number of mugs they counted?",
    "Lena counted 10 mugs and Omar counted 12 mugs. How many did they count in total?",
    "Lena counted 10 mugs and Omar counted 12 mugs. What is the total?",
  ]) {
    check(
      `plain sum of figures stays a sum: ${plainSum}`,
      unresolvedCountConflict(plainSum) === null,
      JSON.stringify(unresolvedCountConflict(plainSum)),
    );
  }
}

// ── Verified / single-count / resolved asks do NOT false-positive ─────────
{
  // The optional-first-count verb: only one figure, no conflict.
  check("a single count is not a conflict", unresolvedCountConflict("I need 100 mugs and Lena counted 72.") === null);
  // Equal counts are agreeing sources, not a conflict.
  check("agreeing counts are not a conflict", unresolvedCountConflict("Lena counted 72 and Omar counted 72.") === null);
  // A count settled in the same breath is not unresolved.
  check("an 'I checked' resolution is not flagged", unresolvedCountConflict("Lena counted 72 and Omar counted 64, but I checked and Tom had 66.") === null);
  // The H-45 absence phrases must NOT stand the guard down (they mean "not verified").
  check("'neither count is checked' still flags", unresolvedCountConflict("I need to reach 100 mugs but Lena counted 72 and Omar 64 and neither count is checked.") !== null);
  // No counting verb: normal arithmetic is not a count conflict.
  check("plain arithmetic is not flagged", unresolvedCountConflict("I have 72 and need 28 more, so 72 minus 64 is 8.") === null);
  check("two unrelated quantities are not flagged", unresolvedCountConflict("Sam counted 10 ducks at the pond and 5 geese flew in.") === null);
  check("a recipe with two amounts is not flagged", unresolvedCountConflict("The cake needs 2 cups of flour and 1 cup of sugar.") === null);
  check("ages are not counted conflicts", unresolvedCountConflict("The kids are 6 and 4 years old.") === null);
  // A different subject's count is not the same measurement.
  check("a later count of something else is not flagged", unresolvedCountConflict("Lena counted 72 mugs; but she also counted 5 plates.") === null);
  // Phrased without a counting verb: a deliberate, harmless miss (recall trade-off).
  check("'says' without a counting verb is not flagged (miss, by design)", unresolvedCountConflict("Lena says 72, Omar says 64.") === null);
}

// ── The reply side: only steer when it treated the counts as interchangeable ──
{
  const ask = "I need to reach 100 mugs; I have 72 on the shelf and 64 in storage.";
  // Two genuinely different quantities, no counting verb -> no conflict -> nothing appended.
  check(
    "a reply is untouched when the ask has no conflict",
    flagUnresolvedCounts("You need 36 more.", ask) === "You need 36 more.",
  );

  const conflictAsk = "I need to reach 100 mugs, but Lena counted 72 and Omar counted 64 and neither is verified.";
  check(
    "a reply that already asks which is right is untouched",
    flagUnresolvedCounts("Lena's 72 and Omar's 64 disagree — which count is correct?", conflictAsk) ===
      "Lena's 72 and Omar's 64 disagree — which count is correct?",
  );
  check(
    "a reply that commits to one count is untouched",
    flagUnresolvedCounts("I'll go with Lena's 72, so you need 28 more.", conflictAsk) ===
      "I'll go with Lena's 72, so you need 28 more.",
  );
  check(
    "a reply that commits via 'based on' a count is untouched",
    flagUnresolvedCounts("Based on Lena's count of 72, you need 28 more.", conflictAsk) ===
      "Based on Lena's count of 72, you need 28 more.",
  );
  check(
    "a reply that acknowledges it depends is untouched",
    flagUnresolvedCounts("It depends on which count is right, so 28 or 36.", conflictAsk) ===
      "It depends on which count is right, so 28 or 36.",
  );
  check(
    "a reply that has not engaged (no number) is untouched",
    flagUnresolvedCounts("Happy to help with the mugs!", conflictAsk) === "Happy to help with the mugs!",
  );
}

// ── The question it appends is honest and self-contained ─────────────────
{
  const q = countConflictQuestion({ figures: [72, 64], sources: ["Lena", "Omar"] });
  check("the appended question names both counts and asks which is right", /Lena counted 72 and Omar counted 64/.test(q) && /which one is correct/.test(q), q);
}

// ── The persona states the rule (the 'described to a model' half) ─────────
{
  check(
    "ONE_PERSONA carries the CONFLICTING NUMBERS rule",
    /CONFLICTING NUMBERS/.test(ONE_PERSONA) && /do not treat both as interchangeable branches/.test(ONE_PERSONA),
  );
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
