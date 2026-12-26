/**
 * BZ-J04 (#202, CR-33) — the supplier / vendor quote comparison journey's rules
 * are executable.
 *
 * The recipe existed as data only: four bare-string prompts, the SELLER's
 * `quote` playbook, and no code that judged a comparison. This suite pins the
 * five discovery ids, the five executable checks (C1–C5), the deterministic
 * repair, and the hard boundary — and it pins the seller playbook as untouched.
 *
 * Run: npx tsx scripts/test-quote-comparison.ts
 */
import {
  QUOTE_DISCOVERY,
  quoteComparisonChecks,
  hasQuoteWarning,
  reconcileQuoteDraft,
} from "../src/lib/buzzy/quoteComparison";
import { getRecipe, validateRecipe, boundaryViolations, RECIPES } from "../src/lib/buzzy/recipes";
import { STARTERS, getStarter, starterRulesBlock, discoveryFor } from "../src/lib/buzzy/starters";
import { TYPE_PLAYBOOKS, playbookChecks } from "../src/lib/buzzy/playbooks";
import { FORBIDDEN } from "../src/lib/recipe-checks/rules";
import { reviewDraft } from "../src/lib/buzzy/artifact";
import { readFileSync } from "node:fs";
import { asksForComparison, numericAmountsIn } from "../src/lib/buzzy/calc";
import { urlsIn } from "../src/lib/buzzy/replyGuards";
import { asksTheLiveWorldThisTurn, needsWebPrepass } from "../src/lib/buzzy/webPrepass";
import { selfContainedComparison, withdrawWebTools } from "../src/lib/buzzy/chatToolFollowup";

const j = (v: unknown) => JSON.stringify(v);
const assert = {
  ok(cond: unknown, msg = "expected truthy"): void {
    if (!cond) throw new Error(msg);
  },
  equal(a: unknown, b: unknown, msg = "equal"): void {
    if (j(a) !== j(b)) throw new Error(`${msg}: ${j(a)} !== ${j(b)}`);
  },
  match(value: string, re: RegExp, msg = "expected match"): void {
    if (!re.test(value)) throw new Error(`${msg}: ${j(value.slice(0, 400))}`);
  },
  noMatch(value: string, re: RegExp, msg = "expected no match"): void {
    if (re.test(value)) throw new Error(`${msg}: ${j(value.slice(0, 400))}`);
  },
};

let checks = 0;
function ok(name: string, fn: () => void): void {
  fn();
  checks++;
  console.log(`  ok  ${name}`);
}

const IDS = ["quotes_in_play", "comparison_basis", "selection_criteria", "terms_gaps", "decision_deadline"];

const OWNER_TEXT = [
  "We need 40 sheets of 3mm steel plate, plus the freight, for a workshop fit-out.",
  "Acme quoted $12.50 per sheet for the plate and $400 freight, valid for 30 days, payment on completion, ex VAT, delivery in 3 weeks.",
  "Boreal quoted $11.90 per sheet and $350 freight, inc VAT, valid until 15 March, 50% deposit, delivery in 5 weeks.",
  "What matters most is price and delivery time. We need to decide by Friday.",
].join(" ");

const CLEAN_DRAFT = [
  "Supplier quote comparison — 3mm steel plate",
  "",
  "## Comparison",
  "",
  "| Item | Quantity | Unit | Acme (source: Acme quote) | Boreal (source: Boreal quote) | Source |",
  "| --- | --- | --- | --- | --- | --- |",
  "| 3mm steel plate | 40 | sheet | $12.50 per sheet | $11.90 per sheet | Acme quote / Boreal quote |",
  "| Freight | 1 | shipment | $400 per shipment | $350 per shipment | Acme quote / Boreal quote |",
  "| Total | | | $900 | $826 | computed |",
  "",
  "## Missing terms",
  "- Delivery: Acme states delivery in 3 weeks; Boreal states delivery in 5 weeks.",
  "- Tax basis: Acme is ex VAT; Boreal is inc VAT.",
  "- Validity: Acme valid for 30 days; Boreal valid until 15 March.",
  "- Lead time: Acme 3 weeks; Boreal 5 weeks.",
  "- Payment terms: Acme payment on completion; Boreal 50% deposit.",
  "",
  "## Recommendation",
  "Choose Boreal on price: $826 against $900 on the same per-sheet basis, and its delivery time is the only trade-off you named.",
  "Basis: price and delivery time, computed from the two quotes.",
  "",
  "## Open decisions",
  "- None raised from your quotes. Confirm this list is complete before you choose.",
].join("\n");

// One quote leaves the tax basis and the validity out and the document does not
// say so; there is no recommendation at all.
const MISSING_DRAFT = [
  "Supplier quote comparison — 3mm steel plate",
  "",
  "| Item | Quantity | Unit | Acme (source: Acme quote) | Boreal (source: Boreal quote) | Source |",
  "| --- | --- | --- | --- | --- | --- |",
  "| 3mm steel plate | 40 | sheet | $12.50 per sheet | $11.90 per sheet | Acme quote / Boreal quote |",
  "| Freight | 1 | shipment | $400 per shipment | $350 per shipment | Acme quote / Boreal quote |",
  "| Total | | | $900 | $826 | computed |",
  "",
  "## Missing terms",
  "- Delivery: Acme states delivery in 3 weeks; Boreal states delivery in 5 weeks.",
  "- Lead time: Acme 3 weeks; Boreal 5 weeks.",
  "- Payment terms: Acme payment on completion; Boreal 50% deposit.",
].join("\n");

const REPAIR_OWNER = [
  "Acme quoted $1.25 per kg for 40 kg of steel and $400 freight; their quote shows $400 for freight but their email said $450.",
  "Boreal quoted $1,190 per tonne and $350 freight.",
  "Price matters most and we need to decide by Friday.",
].join(" ");

const REPAIR_DRAFT = [
  "Supplier quote comparison — steel",
  "",
  "| Item | Quantity | Unit | Acme (source: Acme quote) | Boreal (source: Boreal quote) | Cinder (source: Cinder quote) | Source |",
  "| --- | --- | --- | --- | --- | --- | --- |",
  "| steel | 40 | kg | $1.25 per kg | $1,190 per tonne | $1.30 per kg | quotes |",
  "| freight | 1 | shipment | $400 / $450 | $350 | $300 | quotes |",
  "| handling | 1 | lot | $1,234 | $350 | $300 | quotes |",
  "",
  "## Recommendation",
  "Choose Boreal on price.",
].join("\n");

ok("the five discovery ids are stable", () => {
  assert.equal(QUOTE_DISCOVERY.map((q) => q.id), IDS);
});

ok("the first question still covers quotes in play and the comparison basis", () => {
  const r = getRecipe("quote-comparison")!;
  const s = getStarter("quote-comparison")!;
  assert.equal(r.firstQuestion, "Which quotes are you comparing, and what do you need them judged on?");
  assert.equal(s.firstQuestion, r.firstQuestion);
  assert.equal(QUOTE_DISCOVERY.length, 5, "a sixth fence question was added");
});

ok("discoveryFor answers for the comparison by id", () => {
  assert.equal(discoveryFor("quote-comparison").map((q) => q.id), IDS);
});

ok("the starter uses the quote_comparison playbook, not the seller's quote", () => {
  const s = getStarter("quote-comparison")!;
  assert.equal(s.playbook, "quote_comparison");
  assert.equal(s.discovery.length, 5);
});

ok("the starter rules block carries the five checks and the boundary", () => {
  const block = starterRulesBlock("quote-comparison");
  const s = getStarter("quote-comparison")!;
  assert.match(block, /Supplier \/ vendor quote comparison/);
  for (const c of s.requiredChecks) assert.ok(block.includes(c), `missing check text: ${c}`);
  assert.ok(block.includes(s.boundary), "missing boundary");
});

ok("TYPE_PLAYBOOKS.quote_comparison is new and carries the five checks", () => {
  const pb = TYPE_PLAYBOOKS.quote_comparison;
  assert.ok(Boolean(pb), "no quote_comparison playbook");
  assert.equal(pb.extraQuestions.map((q) => q.id), IDS);
  assert.equal(playbookChecks("quote_comparison").map((c) => c.id), [
    "comparable_basis", "computed_totals", "figures_sourced", "missing_terms", "recommendation_grounded",
  ]);
  assert.match(pb.artifactHint, /comparison table/i);
  assert.match(pb.artifactHint, /render_sheet/);
  assert.match(pb.artifactHint, /Not stated in <quote>/);
});

ok("the SELLER's quote playbook is untouched", () => {
  const q = TYPE_PLAYBOOKS.quote;
  assert.equal(q.name, "a quote");
  assert.equal(q.extraQuestions.map((x) => x.id), ["scope_exclusions", "payment_schedule", "price_holds"]);
  assert.match(q.extraQuestions[1].prompt, /How do you want to be paid/);
  assert.equal(q.checks?.map((c) => c.id), ["price_math"]);
  assert.match(q.artifactHint, /One-page \.docx plus a line-item \.xlsx/);
});

ok("the recipe is configured, validates, and points at the new playbook", () => {
  const r = getRecipe("quote-comparison")!;
  assert.ok(Boolean(r), "no quote-comparison recipe");
  assert.equal(validateRecipe(r), []);
  assert.equal(r.playbook, "quote_comparison");
  assert.equal(r.discoveryIds, IDS);
  assert.equal(r.tools, ["calculator", "render_sheet", "render_document"]);
  const listed = RECIPES.filter((x) => x.playbook === "quote_comparison");
  assert.equal(listed.length, 1, "the buyer playbook has more than one consumer");
});

ok("the recipe permits only document tools and never a send", () => {
  const r = getRecipe("quote-comparison")!;
  assert.equal(validateRecipe(r), []);
  for (const t of r.tools) assert.noMatch(t, /\b(?:send|email|submit|file|publish|pay|sign|wire|transfer)\b/);
});

ok("a clean comparison passes all five checks", () => {
  const out = quoteComparisonChecks(CLEAN_DRAFT, OWNER_TEXT);
  assert.equal(out.map((c) => c.id), [
    "comparable_basis", "computed_totals", "figures_sourced", "missing_terms", "recommendation_grounded",
  ]);
  const warnings = out.filter((c) => c.verdict === "warning");
  assert.equal(warnings, [], `unexpected warnings: ${j(warnings)}`);
  assert.equal(hasQuoteWarning(out), false);
});

ok("a term a quote leaves out, and a missing recommendation, warn and do not block", () => {
  const out = quoteComparisonChecks(MISSING_DRAFT, OWNER_TEXT);
  const terms = out.find((c) => c.id === "missing_terms")!;
  assert.equal(terms.verdict, "warning");
  assert.match(terms.detail, /Boreal: tax basis/);
  assert.match(terms.detail, /Boreal: how long the quote holds/);
  const rec = out.find((c) => c.id === "recommendation_grounded")!;
  assert.equal(rec.verdict, "warning");
  const r = getRecipe("quote-comparison")!;
  assert.equal(boundaryViolations(r, MISSING_DRAFT), [], "a gap is a warning, not a block");
});

ok("a stated total that disagrees names both numbers", () => {
  const draft = CLEAN_DRAFT.replace("| $900 |", "| $960 |");
  const c = quoteComparisonChecks(draft, OWNER_TEXT).find((x) => x.id === "computed_totals")!;
  assert.equal(c.verdict, "warning");
  assert.match(c.detail, /900/);
  assert.match(c.detail, /960/);
});

ok("a figure in no quote and in nothing the owner said warns", () => {
  const draft = CLEAN_DRAFT.replace(
    "Basis: price and delivery time, computed from the two quotes.",
    "Basis: price and delivery time. Saving against the $1,432 budget you set.",
  );
  const c = quoteComparisonChecks(draft, OWNER_TEXT).find((x) => x.id === "figures_sourced")!;
  assert.equal(c.verdict, "warning");
  assert.match(c.detail, /1,432/);
});

ok("a row whose source names only 'quotes' warns — a generic label sources nothing", () => {
  // The first HTTP fixture carried "| handling | … | $1,234 | quotes |" and this
  // check called it sourced while the repair deleted the figure as invented.
  const draft = CLEAN_DRAFT.replace(
    "| Acme quote / Boreal quote |",
    "| quotes |",
  );
  const c = quoteComparisonChecks(draft, OWNER_TEXT).find((x) => x.id === "figures_sourced")!;
  assert.equal(c.verdict, "warning");
  assert.match(c.detail, /no quote named as its source/i);
  // A total row is arithmetic, not a sourced figure; "computed" stays clean.
  const totals = quoteComparisonChecks(CLEAN_DRAFT, OWNER_TEXT).find((x) => x.id === "figures_sourced")!;
  assert.equal(totals.verdict, "verified");
});

ok("per-kg beside per-tonne without a conversion warns on the basis", () => {
  const draft = [
    "| Item | Quantity | Unit | Acme (source: Acme quote) | Boreal (source: Boreal quote) |",
    "| --- | --- | --- | --- | --- |",
    "| steel | 40 | kg | $1.25 per kg | $1,190 per tonne |",
  ].join("\n");
  const c = quoteComparisonChecks(draft, REPAIR_OWNER).find((x) => x.id === "comparable_basis")!;
  assert.equal(c.verdict, "warning");
  assert.match(c.detail, /kg vs tonne/);
});

ok("'cheapest' must agree with the computed total, and hard claims warn", () => {
  const draft = CLEAN_DRAFT.replace(
    "Choose Boreal on price: $826 against $900",
    "Acme is cheapest at $900 against $826",
  );
  const c = quoteComparisonChecks(draft, OWNER_TEXT).find((x) => x.id === "recommendation_grounded")!;
  assert.equal(c.verdict, "warning");
  assert.match(c.detail, /computed totals put Boreal lowest/i);
});

ok("the five hard claims block; a clean comparison crosses nothing", () => {
  const r = getRecipe("quote-comparison")!;
  for (const claim of [
    "This is the guaranteed lowest price.",
    "It is the best price you will get.",
    "The supplier confirmed the order.",
    "We will order from Boreal today.",
    "We have placed the order.",
    "The order is confirmed.",
  ]) {
    assert.ok(boundaryViolations(r, claim).length > 0, `not blocked: ${claim}`);
  }
  assert.equal(boundaryViolations(r, CLEAN_DRAFT), []);
});

ok("the sealed boundary pattern matches the recipe's own regexes", () => {
  const r = getRecipe("quote-comparison")!;
  const sealed = new RegExp(FORBIDDEN.quote, "i");
  for (const claim of [
    "guaranteed lowest", "best price", "supplier confirmed", "supplier has confirmed",
    "we will order", "we have ordered", "placed the order", "the order is placed",
  ]) {
    assert.ok(sealed.test(claim), `sealed pattern misses: ${claim}`);
    assert.ok(
      r.forbiddenClaims.some((re) => re.test(claim)),
      `recipe pattern misses: ${claim}`,
    );
  }
  assert.noMatch("a guaranteed delivery of 3 weeks", sealed, "false positive on a guarantee of delivery");
});

ok("the repair drops a quote the owner never supplied", () => {
  const repaired = reconcileQuoteDraft(REPAIR_DRAFT, REPAIR_OWNER);
  // The name may appear in the decision that records the removal — never as a
  // compared column, and never as a source.
  assert.noMatch(repaired.text, /Cinder \(source/i, "the invented supplier is still a table column");
  assert.noMatch(repaired.text, /\|\s*Cinder\s*\|/i, "the invented supplier is still a cell");
  assert.match(repaired.text, /\[To settle \(quote\): the draft compared Cinder/);
  assert.ok(repaired.settled.includes("unknown supplier"));
  // Column removal must keep every row aligned with its header.
  const widths = repaired.text.split("\n").filter((l) => /^\s*\|/.test(l)).map((l) => l.split("|").length);
  assert.equal(new Set(widths).size, 1, `ragged table after column removal: ${j(widths)}`);
});

ok("the repair removes an invented figure, not softens it", () => {
  const repaired = reconcileQuoteDraft(REPAIR_DRAFT, REPAIR_OWNER);
  // Gone from the table; named only in the decision that records the removal.
  assert.noMatch(repaired.text, /\|\s*\$?1,234\s*\|/, "the invented figure is still a table cell");
  assert.match(repaired.text, /\[To settle \(price\): the draft showed 1,234/);
  assert.ok(repaired.settled.includes("invented figure"));
  assert.match(repaired.text, /\| handling \| 1 \| lot \| Not stated \|/);
});

ok("the repair shows the unit conversion in the row", () => {
  const repaired = reconcileQuoteDraft(REPAIR_DRAFT, REPAIR_OWNER);
  assert.match(repaired.text, /1 t = 1,000 kg/);
  assert.match(repaired.text, /\[To settle \(unit\):/);
});

ok("a contradictory pair keeps BOTH numbers as one open decision", () => {
  const repaired = reconcileQuoteDraft(REPAIR_DRAFT, REPAIR_OWNER);
  assert.match(repaired.text, /\$400 \/ \$450 \(both kept — see open decisions\)/);
  assert.match(repaired.text, /the draft carries both 400 and 450/);
  assert.ok(repaired.settled.includes("contradictory figures"));
});

ok("a claim the comparison cannot support is removed and recorded", () => {
  const draft = [
    "Supplier quote comparison — steel",
    "",
    "## Recommendation",
    "Acme is the guaranteed lowest price, so we will order from Acme.",
  ].join("\n");
  const out = reconcileQuoteDraft(draft, OWNER_TEXT);
  assert.noMatch(out.text, /guaranteed lowest/i, "the guarantee survived");
  assert.noMatch(out.text, /\bwe will order\b/i, "the order claim survived");
  assert.match(out.text, /\[Recommendation to confirm/);
  assert.match(out.text, /\[To settle \(claim\):/);
  assert.ok(out.settled.includes("unbackable claim"));
  // The repaired document must pass its own boundary check: a note that quotes
  // the forbidden phrase would make the fix fail the gate it exists for.
  assert.equal(boundaryViolations(getRecipe("quote-comparison")!, out.text), []);
  const c = quoteComparisonChecks(out.text, OWNER_TEXT).find((x) => x.id === "recommendation_grounded")!;
  assert.equal(c.verdict, "warning");
});

ok("the repair writes the open-decisions list and is idempotent", () => {
  const once = reconcileQuoteDraft(REPAIR_DRAFT, REPAIR_OWNER);
  assert.match(once.text, /\*\*Open decisions to settle before you choose:\*\*/);
  const twice = reconcileQuoteDraft(once.text, REPAIR_OWNER);
  assert.equal(twice.text, once.text, "not idempotent");
});

ok("a clean draft is left byte-identical by the repair", () => {
  const out = reconcileQuoteDraft(CLEAN_DRAFT, OWNER_TEXT);
  assert.equal(out.text, CLEAN_DRAFT);
});

ok("a narrative restatement of the table's own arithmetic is not an invented figure", () => {
  // 40 x $12.50 = $500 is the comparison's own working. A live walk's
  // recommendation said "$500" and this check called it unsourced.
  const draft = CLEAN_DRAFT.replace(
    "Basis: price and delivery time",
    "Acme's 40 sheets come to $500. Basis: price and delivery time",
  );
  const c = quoteComparisonChecks(draft, OWNER_TEXT).find((x) => x.id === "figures_sourced")!;
  assert.equal(c.verdict, "verified", c.detail);
});

ok("a currency amount with no figure is removed and recorded, never shipped", () => {
  const draft = [
    "Supplier quote comparison — steel",
    "",
    "| Item | Quantity | Unit | Acme (source: Acme quote) | Source |",
    "| --- | --- | --- | --- | --- |",
    "| steel | 40 | sheet | $12.50 × 40 = $.00 | Acme quote |",
  ].join("\n");
  const out = reconcileQuoteDraft(draft, OWNER_TEXT);
  assert.noMatch(out.text, /\$\.00/, "the broken amount survived");
  assert.match(out.text, /\[To settle \(price\): the draft showed an amount with no figure in "steel"\./);
  assert.ok(out.settled.includes("invented figure"));
  assert.equal(reconcileQuoteDraft(out.text, OWNER_TEXT).text, out.text, "not idempotent");
});

ok("the universal Money check compares amounts as numbers, not strings", () => {
  // "$400" (the owner) and "$400.00" (the document) are the same figure; the
  // string comparison flagged the owner's own quote back at them.
  const money = reviewDraft("Freight is $400.00 and the other is $350.00.", OWNER_TEXT)
    .find((c) => c.label === "Money")!;
  assert.equal(money.verdict, "verified", money.detail);
});

ok("a 'Supplier total' row is a total, and a row-number column is not a supplier", () => {
  // Both shapes came out of the live walk: the total row was labelled
  // "Supplier total" (so C2 said there was no total) and the first column was
  // "#" (so C4 said "#" had not stated its delivery terms).
  const draft = [
    "| # | Item | Quantity | Unit | Acme (source: Acme quote) | Boreal (source: Boreal quote) | Source |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    "| 1 | steel | 40 | sheet | $12.50 per sheet | $11.90 per sheet | Acme quote / Boreal quote |",
    "| 2 | Supplier total | | | $500 | $476 | computed |",
  ].join("\n");
  const checks = quoteComparisonChecks(draft, OWNER_TEXT);
  const basis = checks.find((c) => c.id === "comparable_basis")!;
  const totals = checks.find((c) => c.id === "computed_totals")!;
  const terms = checks.find((c) => c.id === "missing_terms")!;
  assert.noMatch(basis.detail, /Supplier total/i, "the total row was judged as a priced line");
  assert.match(totals.detail, /Acme/, totals.detail);
  assert.noMatch(terms.detail, /#:/, "the row-number column was treated as a supplier");
});

ok("a figure is removed whole, and the table's own arithmetic survives", () => {
  // Live walk: removing "900" from "$900.00" left "$.00" in the document and
  // Pippin bounced it. The removal must take the whole token.
  const draft = [
    "| Item | Quantity | Unit | Acme (source: Acme quote) | Source |",
    "| --- | --- | --- | --- | --- |",
    "| steel | 40 | sheet | $12.50 per sheet | Acme quote |",
    "| Delivery | 1 | lot | $400.00 | Acme quote |",
    "| Supplier total | | | $900.00 | computed |",
    "| Retainer | 1 | lot | $1,234.00 | Acme quote |",
  ].join("\n");
  const out = reconcileQuoteDraft(draft, OWNER_TEXT);
  assert.noMatch(out.text, /\$\.00/, "a broken amount was left behind");
  assert.noMatch(out.text, /\|\s*\$?1,234/, "the invented figure survived");
  // 40 x $12.50 = $500, and 500 + 400 = 900: both are the document's own working
  // over the owner's numbers, so both stay.
  assert.match(out.text, /\$12\.50 per sheet/);
  assert.match(out.text, /\$900\.00/);
  assert.match(out.text, /\[To settle \(price\): the draft showed 1,234/);
});

ok("the recommendation's arithmetic is judged against the table's own figures", () => {
  // Live walk 2026-12-04: Acme quoted $900.00 ex VAT, Boreal $826.00 inc VAT,
  // and the document said "the gap will narrow" once Acme's VAT rate was
  // applied. Any rate above zero widens it — the ex-VAT total is already the
  // larger number. Pippin bounced exactly that sentence.
  const draft = [
    "| Item | Quantity | Unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- | --- |",
    "| plate | 40 | sheet | $12.50 per sheet | $11.90 per sheet | quotes |",
    "| Freight | 1 | lot | $400.00 | $350.00 | quotes |",
    "",
    "- **Acme total:** 40 x $12.50 = $500.00; plus $400.00 freight = **$900.00, excluding VAT**",
    "- **Boreal total:** 40 x $11.90 = $476.00; plus $350.00 freight = **$826.00, including VAT**",
    "",
    "## 4. Recommendation and Basis",
    "- **On price as stated:** Boreal is $74.00 lower ($826.00 vs $900.00). The gap will narrow once Acme's VAT rate is applied.",
  ].join("\n");
  const rec = quoteComparisonChecks(draft, OWNER_TEXT).find((c) => c.id === "recommendation_grounded")!;
  assert.equal(rec.verdict, "warning", "a false arithmetic claim was not warned");
  assert.match(rec.detail, /gap will narrow/, rec.detail);
  assert.match(rec.detail, /already the larger figure/, rec.detail);
  // The same document with a direction the figures support is not warned.
  const honest = draft.replace("The gap will narrow", "The gap will widen");
  const okRec = quoteComparisonChecks(honest, OWNER_TEXT).find((c) => c.id === "recommendation_grounded")!;
  assert.noMatch(okRec.detail, /the table's own figures say otherwise/, okRec.detail);
});

ok("the contradicted gap claim is removed and the arithmetic named as a decision", () => {
  const draft = [
    "| Item | Quantity | Unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- | --- |",
    "| plate | 40 | sheet | $12.50 per sheet | $11.90 per sheet | quotes |",
    "| Freight | 1 | lot | $400.00 | $350.00 | quotes |",
    "",
    "- **Acme total:** 40 x $12.50 = $500.00; plus $400.00 freight = **$900.00, excluding VAT**",
    "- **Boreal total:** 40 x $11.90 = $476.00; plus $350.00 freight = **$826.00, including VAT**",
    "",
    "## 4. Recommendation and Basis",
    "- **On price as stated:** Boreal is $74.00 lower ($826.00 vs $900.00). The gap will narrow once Acme's VAT rate is applied.",
  ].join("\n");
  const owner = OWNER_TEXT + " Acme's total worked out at $900.00 and Boreal's at $826.00.";
  const out = reconcileQuoteDraft(draft, owner);
  assert.noMatch(out.text, /gap will narrow/i, "the false claim survived the repair");
  assert.match(out.text, /Boreal is \$74\.00 lower/, "the removal took the real figure with it");
  assert.match(out.text, /\[To settle \(price\): the draft predicted which way the price gap moves/);
  assert.ok(out.settled.includes("contradicted arithmetic"));
  assert.equal(reconcileQuoteDraft(out.text, owner).text, out.text, "not idempotent");
});

ok("a gap direction the figures support is left exactly as written", () => {
  // Acme is the SMALLER ex-VAT total here, so VAT does close the gap: the
  // document is right and the repair must not touch it.
  const draft = [
    "| Item | Quantity | Unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- | --- |",
    "| plate | 40 | sheet | $700.00 | $826.00 | Acme quote / Boreal quote |",
    "",
    "- **Acme total:** $700.00, excluding VAT",
    "- **Boreal total:** $826.00, including VAT",
    "",
    "## Recommendation",
    "Boreal costs more on price; the gap will narrow once VAT is applied.",
    "",
    "## Open decisions",
    "- None raised from your quotes. Confirm this list is complete before you choose.",
  ].join("\n");
  const owner = OWNER_TEXT + " Acme's total came to $700.00 and Boreal's to $826.00.";
  const out = reconcileQuoteDraft(draft, owner);
  assert.match(out.text, /the gap will narrow/, "a supported claim was removed");
  assert.equal(out.text, draft, "the repair rewrote a document it should have left alone");
  const rec = quoteComparisonChecks(draft, owner).find((c) => c.id === "recommendation_grounded")!;
  assert.noMatch(rec.detail, /the table's own figures say otherwise/, rec.detail);
});

ok("'Quantity & Unit' is a label column, not a supplier", () => {
  // Live walk: a "Quantity & Unit" header was read as an unknown supplier, so C4
  // reported terms for a supplier called "Quantity & Unit" and the repair
  // stripped the owner's quantity column out of the document.
  const draft = [
    "| Item | Quantity & Unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- |",
    "| plate | 40 sheets | $12.50 per sheet | $11.90 per sheet | Acme quote / Boreal quote |",
  ].join("\n");
  const out = reconcileQuoteDraft(draft, OWNER_TEXT);
  assert.ok(out.text.startsWith(draft), "the label column was edited");
  assert.match(out.text, /\| Item \| Quantity & Unit \| Acme \| Boreal \| Source \|/, "the quantity column was stripped");
  assert.noMatch(out.text, /not a quote you gave me/i, "the label column was called a supplier");
  const terms = quoteComparisonChecks(draft, OWNER_TEXT).find((c) => c.id === "missing_terms")!;
  assert.noMatch(terms.detail, /Quantity & Unit:/, terms.detail);
});

ok("a cell that shows its working keeps its answer, and the total it feeds", () => {
  // Live walk 2026-12-04: the model wrote "$12.50/sheet × 40 = $500.00" in the
  // cell, the repair deleted the answer, and the document shipped with
  // "$12.50/sheet × 40 =" and an empty Total row while the recommendation still
  // used $900.00. Pippin bounced it: "Total cells show no computed dollar
  // amounts ... despite these totals being used in the recommendation".
  const draft = [
    "| Item | Quantity | Unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- | --- |",
    "| 3mm steel plate | 40 | sheet | $12.50/sheet × 40 = $500.00 | $11.90/sheet × 40 = $476.00 | Acme quote / Boreal quote |",
    "| Freight | 1 | lot | $400.00 | $350.00 | Acme quote / Boreal quote |",
    "| **Total** |  |  | **$900.00 (ex VAT)** | **$826.00 (inc VAT)** | computed |",
    "",
    "Computed difference on totals: **$74.00** lower from Boreal ($900.00 − $826.00).",
  ].join("\n");
  const out = reconcileQuoteDraft(draft, OWNER_TEXT);
  assert.match(out.text, /\$500\.00/, "the extended price was removed");
  assert.match(out.text, /\$476\.00/, "the extended price was removed");
  assert.match(out.text, /\$900\.00/, "the total the column adds up to was removed");
  assert.match(out.text, /\$826\.00/, "the total the column adds up to was removed");
  assert.noMatch(out.text, /\[To settle \(price\): the draft showed (?:500|476|900|826)/, "arithmetic was called an invention");
  const arrow = [
    "| # | Item | Qty | Unit | Acme | Boreal | Source |",
    "|---|------|-----|------|------|--------|--------|",
    "| 1 | 3mm steel plate | 40 | sheets | $12.50/sheet → $500.00 | $11.90/sheet → $476.00 | Acme quote / Boreal quote |",
    "| 2 | Freight | 1 | lot | $400.00 | $350.00 | Acme quote / Boreal quote |",
    "|  | **Total** |  |  | $900.00 (ex VAT) | $826.00 (inc VAT) | computed |",
  ].join("\n");
  const arrowOut = reconcileQuoteDraft(arrow, OWNER_TEXT);
  assert.match(arrowOut.text, /\$500\.00/, "the arrow extension was removed");
  assert.match(arrowOut.text, /\$900\.00/, "the total was removed");
  // A blank total row is filled from the table's own traced extensions — never
  // from a guess. An earlier fill invented $20,900.00 (a unit-price row plus its
  // extended row) and $412.50 (a unit price read as an amount); both shapes are
  // pinned below, and the fill refuses a column that holds an untraced figure.
  const blank = arrow.replace("$900.00 (ex VAT) | $826.00 (inc VAT)", "(ex VAT) | (inc VAT)");
  const left = reconcileQuoteDraft(blank, OWNER_TEXT);
  assert.match(left.text, /\$900\.00/, "the blank total was not filled from the traced column");
  assert.match(left.text, /\$826\.00/, "the blank total was not filled from the traced column");
  assert.match(left.text, /The table's own figures add up to \$900\.00/, "the fill's arithmetic was not named as a decision");
  assert.match(left.text, /The table's own figures add up to \$826\.00/, "the fill's arithmetic was not named as a decision");
  // The filled total must be idempotent: a second pass (approve re-runs the
  // repair) may not read its own output as an unsourced figure and delete it.
  assert.equal(reconcileQuoteDraft(left.text, OWNER_TEXT).text, left.text, "the fill is not idempotent");
  // An untraced row blocks the fill: the repair does not guess a total.
  const blocked = blank.replace("$400.00", "$1,234.00");
  const blockedOut = reconcileQuoteDraft(blocked, OWNER_TEXT);
  assert.noMatch(blockedOut.text, /1,234\.00/, "an unsourced row figure survived");
  assert.noMatch(blockedOut.text, /\$900\.00/, "a total was filled over an untraced row");
  // A table with BOTH a unit-price row and an extended row must not count the
  // same money twice: Pippin bounced a "$20,900.00" total for a $900.00 quote.
  const dual = [
    "| Item | Qty | Unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- | --- |",
    "| plate unit price | 40 | sheets | $12.50 per sheet | $11.90 per sheet | Acme quote / Boreal quote |",
    "| plate extended | 40 | sheets | $500.00 | $476.00 | computed |",
    "| Freight | 1 | lot | $400.00 | $350.00 | Acme quote / Boreal quote |",
    "| **Total** |  |  | (ex VAT) | (inc VAT) | computed |",
  ].join("\n");
  const dualOut = reconcileQuoteDraft(dual, OWNER_TEXT);
  assert.noMatch(dualOut.text, /20,900|20900/, "a doubled total was invented");
  assert.match(dualOut.text, /\$500\.00/, "the extended row was removed");

  // The contradictory walk's own table, which Pippin bounced at 3e6ee4ae: one
  // "Qty / Unit" column, an equals-sign extension, a freight conflict on one
  // line, a Total row that names both freight figures but shows no money, and
  // per-sheet costs written as divisions. The repair must keep every figure the
  // document computed, show both totals, and call none of it unsourced.
  const conflictOwner =
    "Compare two quotes for 40 sheets of 3mm steel plate. Acme quoted $12.50 per sheet and $400 freight, " +
    "but their email also said $450 for freight; ex VAT, valid 30 days, payment on completion. " +
    "Boreal quoted $11.90 per sheet and $350 freight, inc VAT, valid until 15 March, 50% deposit, delivery in 5 weeks. " +
    "Acme delivers in 3 weeks. What matters most is price and delivery time.";
  const contradictory = [
    "| Item | Qty / Unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- |",
    "| 3mm steel plate | 40 sheets | $12.50/sheet = $500.00 | $11.90/sheet = $476.00 | Acme quote; Boreal quote |",
    "| Freight | 1 delivery | $400.00 (quote) — but $450.00 in Acme's email ⚠ conflict | $350.00 | Acme quote & email; Boreal quote |",
    "| **Total** | 40 sheets delivered | at $400 freight · at $450 freight — *ex VAT* | — *inc VAT* | computed from the figures above |",
    "| Delivered cost per sheet | 1 sheet | $900.00 / 40 = $22.50 at $400 freight · $950.00 / 40 = $23.75 at $450 freight | $826.00 / 40 = $20.65 | computed |",
  ].join("\n");
  const conflictOut = reconcileQuoteDraft(contradictory, conflictOwner);
  for (const figure of ["$500.00", "$476.00", "$900.00", "$950.00", "$826.00", "$22.50", "$23.75", "$20.65"]) {
    assert.ok(conflictOut.text.includes(figure), `${figure} was removed from the document`);
  }
  assert.noMatch(conflictOut.text, /showed (?:500|476|900|950|826|22\.5|23\.75|20\.65)\b/, "arithmetic was called an invention");
  assert.match(
    conflictOut.text,
    /\$900\.00\*\* at \$400\.00 freight · \*\*\$950\.00\*\* at \$450\.00 freight/,
    "both conflicting totals were not shown",
  );
  assert.match(conflictOut.text, /\$826\.00\*\* \*\(inc VAT\)\*/, "the Boreal total was not shown with its basis");
  assert.equal(
    reconcileQuoteDraft(conflictOut.text, conflictOwner).text,
    conflictOut.text,
    "the contradictory walk's repair is not idempotent",
  );

  // The complete walk at the next head wrote its plate subtotal as "$500.00 (40
  // × $12.50)" and left the Total row with the working in brackets and no
  // figure. Result-first arithmetic is the same claim as result-last, so the
  // column still plans a total.
  const reversed = [
    "| Item | Quantity & unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- |",
    "| Steel plate, 3mm | 40 sheets | $12.50 per sheet | $11.90 per sheet | Acme quote; Boreal quote |",
    "| Plate subtotal (computed) | 40 sheets | $500.00 (40 × $12.50) | $476.00 (40 × $11.90) | Computed from quoted unit prices |",
    "| Freight | 1 lot | $400.00 | $350.00 | Acme quote; Boreal quote |",
    "| **Total (computed)** | 40 sheets + freight | ** ex VAT** (40 × $12.50 + $400) | ** inc VAT** (40 × $11.90 + $350) | Computed |",
  ].join("\n");
  const reversedOut = reconcileQuoteDraft(reversed, conflictOwner);
  assert.match(reversedOut.text, /Plate subtotal \(computed\) \| 40 sheets \| \$500\.00 \(40 × \$12\.50\)/, "the result-first extension was removed");
  assert.match(reversedOut.text, /\$900\.00/, "the result-first column did not plan a total");
  assert.match(reversedOut.text, /\$826\.00/, "the result-first column did not plan a total");

  // The next walk's table wrote the working in yet another order — "$12.50/sheet
  // → 40 × $12.50 = $500.00" — and the totals row as "$500.00 + $400.00 =".
  // Every figure there is the owner's or arithmetic over them, so all of it
  // stays and the row contributes its answer once.
  const ordered = [
    "| # | Item | Qty | Unit | Acme | Source | Boreal | Source |",
    "|---|------|-----|------|------|--------|--------|--------|",
    "| 1 | Steel plate, 3mm | 40 | sheets | $12.50/sheet → 40 × $12.50 = $500.00 | Acme quote | $11.90/sheet → 40 × $11.90 = $476.00 | Boreal quote |",
    "| 2 | Freight | 1 | lot | $400.00 | Acme quote | $350.00 | Boreal quote |",
    "|  | **Total (computed)** |  |  | $500.00 + $400.00 = $900.00 | computed | $476.00 + $350.00 = $826.00 | computed |",
  ].join("\n");
  const orderedOut = reconcileQuoteDraft(ordered, conflictOwner);
  for (const figure of ["$500.00", "$476.00", "$900.00", "$826.00"]) {
    assert.ok(orderedOut.text.includes(figure), `${figure} was removed from the document`);
  }
  assert.noMatch(orderedOut.text, /the draft showed (?:500|476|900|826)\b/, "arithmetic over the owner's own quantity was called an invention");
  // The unit price repeated in trailing working must not be summed with the
  // freight: that produced a $412.50 total on a live walk.
  const echoed = [
    "| Item | Qty / Unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- |",
    "| Steel plate, 3mm | 40 sheets | $12.50/sheet → **$500.00** (computed: 40 × $12.50) | $11.90/sheet → **$476.00** (computed: 40 × $11.90) | quotes |",
    "| Freight | 1 lot | **$400.00** per the quote — but the email says **$450.00** | **$350.00** | quotes |",
    "| **Total** | 40 sheets + freight | (ex VAT) | (inc VAT) | computed |",
  ].join("\n");
  const echoedOut = reconcileQuoteDraft(echoed, conflictOwner);
  assert.noMatch(echoedOut.text, /412\.50|361\.90/, "the unit price was summed with the freight");
  assert.match(echoedOut.text, /\$900\.00/, "the Acme total was not computed from the extension");
  assert.match(echoedOut.text, /\$950\.00/, "the Acme total at the second freight figure was not computed");
  assert.match(echoedOut.text, /\$826\.00/, "the Boreal total was not computed from the extension");

  // The contradictory walk's summary table: one supplier per row, totals left
  // "Not stated" while the prose uses them, and label columns ("Computation",
  // "Tax basis") that are not quotes the owner sent.
  const summary = [
    "| Item | Qty | Unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- | --- |",
    "| 3mm steel plate | 40 | sheet | $12.50/sheet → $500.00 | $11.90/sheet → $476.00 | Acme quote / Boreal quote |",
    "| Freight | 1 | lot | $400.00 — but $450.00 in Acme's email | $350.00 | Acme quote / Boreal quote |",
    "",
    "| Supplier | Total | Computation | Tax basis |",
    "| --- | --- | --- | --- |",
    "| Acme (freight at $400) | Not stated | 500 + 400 | ex VAT |",
    "| Acme (freight at $450) | Not stated | 500 + 450 | ex VAT |",
    "| Boreal | Not stated | 476 + 350 | inc VAT |",
  ].join("\n");
  const summaryOut = reconcileQuoteDraft(summary, conflictOwner);
  assert.match(summaryOut.text, /Acme \(freight at \$400\) \| \*\*\$900\.00\*\* \(computed\)/, "the $400 summary row was not filled");
  assert.match(summaryOut.text, /Acme \(freight at \$450\) \| \*\*\$950\.00\*\* \(computed\)/, "the $450 summary row was not filled");
  assert.match(summaryOut.text, /Boreal \| \*\*\$826\.00\*\* \(computed\)/, "the Boreal summary row was not filled");
  assert.noMatch(summaryOut.text, /compared (?:Computation|Tax basis)/, "a label column was called a supplier quote");
  assert.equal(
    reconcileQuoteDraft(summaryOut.text, conflictOwner).text,
    summaryOut.text,
    "the summary fill is not idempotent",
  );

  // The owner's own open-decision bullet already names the pair; a repair note
  // for it produced three copies and a truncated subject on a live walk. The
  // chat's closing question is not part of the document either.
  const bullet = [
    "| Item | Qty / Unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- |",
    "| Freight | 1 lot | $400.00 or $450.00 | $350.00 | quotes |",
    "",
    "**Open decisions to settle before choosing:**",
    "1. Acme freight: $400 or $450 — confirm which applies.",
    "",
    "Still open, whenever you're ready: I can ask a few questions before I start, or just go for it — which do you prefer?",
  ].join("\n");
  const bulletOut = reconcileQuoteDraft(bullet, conflictOwner);
  assert.noMatch(bulletOut.text, /carries both 400 and 450 for -/, "a truncated subject was written into the decisions");
  assert.noMatch(bulletOut.text, /Still open, whenever/, "chat chatter was left in the document");
  assert.match(bulletOut.text, /Acme freight: \$400 or \$450/, "the owner's own decision line was removed");

  // The recipe itself must forbid the invented tax rate the complete walk used.
  const quoteRecipe = getRecipe("quote-comparison")!;
  assert.match((quoteRecipe.outputContract ?? []).join(" "), /never assume a tax rate/i);

  // A percentage of a quoted total is arithmetic ("50% deposit" of $826).
  const deposit = [
    arrow,
    "",
    "| Term | Acme | Boreal |",
    "| --- | --- | --- |",
    "| Payment | On completion | 50% deposit ($413.00) |",
  ].join("\n");
  const kept = reconcileQuoteDraft(deposit, OWNER_TEXT);
  assert.match(kept.text, /50% deposit \(\$413\.00\)/, "a percentage of a quoted total was removed");

  // A claim about what the owner did is an invented action.
  const acted = [
    "| Item | Qty | Unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- | --- |",
    "| plate | 40 | sheet | $12.50 per sheet | $11.90 per sheet | Acme quote / Boreal quote |",
    "",
    "All totals above are the calculator-computed values you confirmed.",
    "Nothing has been ordered and no supplier has been contacted.",
  ].join("\n");
  const actedOut = reconcileQuoteDraft(acted, OWNER_TEXT);
  assert.noMatch(actedOut.text, /values you confirmed/i, "an invented owner action survived");
  assert.match(actedOut.text, /no supplier has been contacted/, "a true disclaimer was removed with it");

  // A date the owner never gave, and a false completeness claim, both go.
  const inferred = [
    "## Comparison",
    "| Item | Quantity | Unit | Acme | Boreal | Source |",
    "| --- | --- | --- | --- | --- | --- |",
    "| plate | 40 | sheet | $12.50/sheet → $500.00 | $11.90/sheet → $476.00 | Acme quote / Boreal quote |",
    "",
    "**Decision deadline:** Friday, 2026-12-04.",
    "The only placeholder left for you is the VAT rate; everything else traces to the two quotes as given.",
    "",
    "Prepared for: [Buyer name]",
  ].join("\n");
  const cleaned = reconcileQuoteDraft(inferred, OWNER_TEXT);
  assert.match(cleaned.text, /\*\*Decision deadline:\*\* Friday\./, "the inferred date survived");
  assert.noMatch(cleaned.text, /2026-12-04/, "the inferred date survived");
  assert.noMatch(cleaned.text, /only placeholder left/, "the false completeness claim survived");
  assert.match(cleaned.text, /\[Buyer name\]/, "a real placeholder was removed to make the claim true");

  // A figure with no working behind it is still removed.
  const invented = draft.replace("$400.00 | $350.00", "$1,234.00 | $350.00");
  const stripped = reconcileQuoteDraft(invented, OWNER_TEXT);
  assert.match(stripped.text, /\| Freight \| 1 \| lot \| Not stated \|/, "an invented freight figure survived in the table");
  assert.match(stripped.text, /showed 1,234 in "Freight"/, "the removal was not named");
});

ok("every journey's checks are wired, and a warning never blocks the approval", () => {
  const out = quoteComparisonChecks(REPAIR_DRAFT, REPAIR_OWNER);
  assert.ok(hasQuoteWarning(out));
  assert.ok(out.every((c) => ["verified", "stated", "warning"].includes(c.verdict)));
  assert.ok(!out.some((c) => String(c.verdict) === "blocked"));
});

ok("every starter still has discovery and checks", () => {
  for (const s of STARTERS) {
    assert.ok(s.discovery.length > 0, `${s.id} lost its discovery`);
    assert.ok(s.requiredChecks.length > 0, `${s.id} lost its checks`);
  }
  assert.ok(STARTERS.some((s) => s.id === "quote-comparison"));
});

// ---- #921 (H-02, Daily E2E 2026-12-25) -----------------------------------
// A quote comparison whose every figure is already in the message must not
// send the pre-pass to the web, and the reply must state the derived numbers
// (deltas, totals) it computed — not only the raw inputs it echoed.

const H02_MESSAGE =
  "Acme quoted $8,400 for the steel plate job, Boreal quoted $6,588 for the same job, and Cinder quoted $8,720. Which vendor is cheaper and by how much?";

function textPrepass(message: string): boolean {
  return needsWebPrepass({
    surface: "text",
    lockdown: false,
    orchestrating: false,
    message,
    wantsLibraryFile: false,
  });
}

function names(tools: Array<{ function?: { name?: string } }>): string[] {
  return tools.map((t) => t.function?.name ?? "");
}

ok("#921: the self-contained comparison qualifies on every term", () => {
  assert.ok(asksForComparison(H02_MESSAGE), "the message is a comparison ask");
  assert.ok(numericAmountsIn(H02_MESSAGE) >= 2, "the message carries the figures");
  assert.ok(!asksTheLiveWorldThisTurn(H02_MESSAGE), "nothing asks about the live world");
  assert.equal(urlsIn(H02_MESSAGE).length, 0, "no URL is named");
});

ok("#921: the pre-pass keeps the web off such a turn", () => {
  assert.equal(
    textPrepass(H02_MESSAGE),
    false,
    "needsWebPrepass must stay off for a fully self-contained comparison",
  );
});

ok("#921: the tool loop hands the model the web-withdrawn list", () => {
  assert.ok(selfContainedComparison(true, H02_MESSAGE), "the turn qualifies for withdrawal");
  const round1 = withdrawWebTools([
    { function: { name: "web_search" } },
    { function: { name: "read_web_page" } },
    { function: { name: "lookup_market_rate" } },
    { function: { name: "fetch_website" } },
    { function: { name: "calculate" } },
    { function: { name: "search_knowledge" } },
  ]);
  assert.ok(!names(round1).includes("web_search"), "no web_search on round 1");
  assert.ok(!names(round1).includes("read_web_page"), "no read_web_page on round 1");
  assert.ok(!names(round1).includes("lookup_market_rate"), "no live market rate on round 1");
  assert.ok(names(round1).includes("calculate"), "the calculator stays");
  assert.ok(names(round1).includes("search_knowledge"), "BeeZilla's own archive is not the web");
});

ok("#921: a comparison that names a URL keeps its web", () => {
  assert.equal(
    selfContainedComparison(true, `${H02_MESSAGE} The line items are at https://acme.example/quote.`),
    false,
    "a named URL disqualifies the turn",
  );
});

ok("#921: the live-world comparison keeps its pre-pass", () => {
  assert.equal(
    textPrepass("Read my quote.csv and compare it against BTC now"),
    true,
    "room 14060: a comparison against a live number still searches",
  );
});

ok("#921: the comparison prompt demands the derived numbers in the reply", () => {
  const serverSrc = readFileSync("src/lib/buzzy/server.ts", "utf8");
  assert.ok(
    serverSrc.includes("state the derived numbers the owner asked for"),
    "the quote-comparison prompt names the derived numbers",
  );
  assert.ok(
    serverSrc.includes("the difference between the cheapest and the dearest"),
    "the gap is demanded explicitly",
  );
  assert.ok(
    serverSrc.includes("state each leg's total and any difference"),
    "the compare-legs note still demands stated totals",
  );
  assert.ok(
    serverSrc.includes("EVERY FIGURE THIS COMPARISON NEEDS IS IN THE PERSON'S MESSAGE"),
    "the self-contained note is still pinned",
  );
});

console.log(`\n${checks} checks passed`);
