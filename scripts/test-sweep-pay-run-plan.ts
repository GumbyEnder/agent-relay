/**
 * #21002 item 6(c) — sweep test for the draft-only pay-run-plan skill.
 *
 * Pure and offline: the integer-cents core (src/lib/buzzy/payRun.ts), the
 * recipe entry (src/lib/buzzy/recipes.ts) and the rule hook
 * (src/lib/recipe-checks/rules.ts, PAY_RUN_RULES + FORBIDDEN.payrun). No
 * network, no DB, no model calls — every assertion runs against literals.
 *
 * Run: npx tsx scripts/test-sweep-pay-run-plan.ts
 * (auto-discovered by scripts/run-sweep-tests.mjs via the test-sweep-* name)
 */
import {
  formatCents,
  parseAmountToCents,
} from "../src/lib/buzzy/expenseDedup";
import { normaliseDueDate, normalisePayeeKey, planPayRun } from "../src/lib/buzzy/payRun";
import type { PayRunBill } from "../src/lib/buzzy/payRun";
import { TYPE_PLAYBOOKS } from "../src/lib/buzzy/playbooks";
import { RECIPES, boundaryViolations, getRecipe, validateRecipe } from "../src/lib/buzzy/recipes";
import { FORBIDDEN, PAY_RUN_RULES, RECIPE_RULES, rulesFor } from "../src/lib/recipe-checks/rules";
import { evaluateDraft } from "../src/lib/recipe-checks/vm";
import type { Draft } from "../src/lib/recipe-checks/types";

let checks = 0;
function ok(name: string, fn: () => void): void {
  fn();
  checks++;
  console.log(`  ok  ${name}`);
}
function eq(actual: unknown, expected: unknown, msg = "equal"): void {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Error(`${msg}: ${a} !== ${b}`);
}
function truthy(v: unknown, msg = "expected truthy"): void {
  if (!v) throw new Error(msg);
}

console.log("\npay-run-plan sweep — #21002 item 6(c)\n");

// ── the core: ordering, totals, formatting ───────────────────────────────────

const threeBills: PayRunBill[] = [
  { payee: "City Power", dueDate: "2026-01-15", amountText: "$212.40" },
  { payee: "Acme Rent", dueDate: "2026-01-01", amountText: "$1,800.00" },
  { payee: "NetCo Internet", dueDate: "2026-01-08", amountText: "79.99" },
];

ok("three dated bills order by due date with the exact integer-cents total", () => {
  const plan = planPayRun(threeBills, null);
  eq(plan.ordered.map((b) => b.payee), ["Acme Rent", "NetCo Internet", "City Power"], "order");
  eq(plan.totalCents, 21240 + 180000 + 7999, "totalCents");
  eq(formatCents(plan.totalCents!), "$2,092.39", "formatCents");
  eq(plan.duplicates, [], "no duplicates");
  eq(plan.possibleDuplicates, [], "no possible duplicates");
  eq(plan.unparsed, [], "everything parsed");
  eq(plan.overBudgetCents, null, "no budget means no over-budget figure");
});

ok("ties break by priority (lower first), then by input order — deterministic", () => {
  const bills: PayRunBill[] = [
    { payee: "A", dueDate: "2026-02-01", amountText: "10.00", priority: 5 },
    { payee: "B", dueDate: "2026-02-01", amountText: "10.00", priority: 1 },
    { payee: "C", dueDate: "2026-02-01", amountText: "10.00" },
    { payee: "D", dueDate: "2026-02-01", amountText: "10.00", priority: 1 },
  ];
  const plan = planPayRun(bills, null);
  eq(plan.ordered.map((b) => b.payee), ["C", "B", "D", "A"], "default priority 0 first, then 1s in input order, then 5");
  const again = planPayRun([...bills].reverse(), null);
  eq(again.ordered.filter((b) => b.priority === 1).map((b) => b.payee), ["D", "B"], "same-priority ties keep input order");
});

// ── the MODIFIED duplicate rule (#21002 item 6(c), verbatim in intent) ──────

ok("same payee + amount + SAME non-empty due date is auto-deduped and counted once", () => {
  const plan = planPayRun(
    [
      { payee: "Acme Corp", dueDate: "2026-01-01", amountText: "$1,800.00" },
      { payee: "acme  corp", dueDate: "2026-01-01", amountText: "1800.00" },
    ],
    null,
  );
  eq(plan.duplicates.length, 1, "second occurrence excluded");
  eq(plan.ordered.length, 1, "first kept");
  eq(plan.totalCents, 180000, "counted ONCE in the total");
  eq(plan.possibleDuplicates, [], "an exact repeat is settled, not flagged");
});

ok("payee keys normalise: case and internal whitespace do not matter", () => {
  eq(normalisePayeeKey("  ACME   Corp "), "acme corp", "key");
  eq(normalisePayeeKey(""), "", "empty stays empty");
});

ok("Jan rent vs Feb rent (same payee+amount, different due dates) is FLAGGED and BOTH kept", () => {
  const plan = planPayRun(
    [
      { payee: "Acme Corp", dueDate: "2026-01-01", amountText: "$1,800.00" },
      { payee: "Acme Corp", dueDate: "2026-02-01", amountText: "$1,800.00" },
    ],
    null,
  );
  eq(plan.duplicates, [], "no auto-exclusion");
  eq(plan.ordered.length, 2, "both kept in the run");
  eq(plan.totalCents, 360000, "BOTH in the total");
  eq(plan.possibleDuplicates.length, 1, "one flagged group");
  eq(plan.possibleDuplicates[0].bills.length, 2, "group holds both bills");
});

ok("same payee+amount with a null due date on either side is NOT auto-deduped", () => {
  const mixed = planPayRun(
    [
      { payee: "Acme Corp", dueDate: null, amountText: "$50.00" },
      { payee: "Acme Corp", dueDate: "2026-01-01", amountText: "$50.00" },
    ],
    null,
  );
  eq(mixed.duplicates, [], "null vs dated: no auto-exclusion");
  eq(mixed.ordered.length, 2, "both kept");
  eq(mixed.totalCents, 10000, "both in the total");
  eq(mixed.possibleDuplicates.length, 1, "flagged");

  const bothNull = planPayRun(
    [
      { payee: "Acme Corp", dueDate: null, amountText: "$50.00" },
      { payee: "Acme Corp", dueDate: "", amountText: "$50.00" },
    ],
    null,
  );
  eq(bothNull.duplicates, [], "null vs empty: no auto-exclusion");
  eq(bothNull.ordered.length, 2, "both kept");
  eq(bothNull.totalCents, 10000, "both in the total");
  eq(bothNull.possibleDuplicates.length, 1, "flagged");
});

ok("same amount for DIFFERENT payees is never flagged or deduped", () => {
  const plan = planPayRun(
    [
      { payee: "Acme Corp", dueDate: "2026-01-01", amountText: "$50.00" },
      { payee: "Beta LLC", dueDate: "2026-01-01", amountText: "$50.00" },
    ],
    null,
  );
  eq(plan.duplicates, [], "no exclusion");
  eq(plan.possibleDuplicates, [], "no flag");
  eq(plan.ordered.length, 2, "both kept");
  eq(plan.totalCents, 10000, "both totalled");
});

// ── fail-closed parsing ───────────────────────────────────────────────────────

ok("a malformed amount lands in unparsed and the total fails closed (null, no partial sum)", () => {
  const plan = planPayRun(
    [
      { payee: "Acme Corp", dueDate: "2026-01-01", amountText: "$1,800.00" },
      { payee: "City Power", dueDate: "2026-01-15", amountText: "$212.4O" }, // letter O
    ],
    500000,
  );
  eq(plan.unparsed.length, 1, "one unparsed line");
  eq(plan.unparsed[0].reason, "unparseable", "reason");
  eq(plan.totalCents, null, "NO total while anything is unparsed");
  eq(plan.overBudgetCents, null, "NO over-budget figure either");
  eq(plan.ordered.length, 1, "the good line is still ordered for review");
});

ok("zero and negative amounts are rejected, never coerced into the total", () => {
  const plan = planPayRun(
    [
      { payee: "A", dueDate: "2026-01-01", amountText: "$0.00" },
      { payee: "B", dueDate: "2026-01-01", amountText: "$-5.00" },
    ],
    null,
  );
  eq(plan.unparsed.map((u) => u.reason), ["non-positive", "non-positive"], "reasons");
  eq(plan.totalCents, null, "fail closed");
});

ok("amounts above MAX_SAFE_INTEGER cents are rejected, never wrapped", () => {
  const huge = "99999999999999999999"; // 1e20 → parseAmountToCents overflows past MAX_SAFE_INTEGER
  truthy(parseAmountToCents(huge) !== null && !Number.isSafeInteger(parseAmountToCents(huge)!), "precondition: parse yields an unsafe integer");
  const plan = planPayRun([{ payee: "A", dueDate: "2026-01-01", amountText: huge }], null);
  eq(plan.unparsed.map((u) => u.reason), ["unsafe-integer"], "rejected as unsafe");
  eq(plan.ordered, [], "never enters the run");
  eq(plan.totalCents, null, "fail closed");
});

ok("empty input: ordered [], totalCents 0, over-budget per the documented budget rule", () => {
  const noBudget = planPayRun([], null);
  eq(noBudget.ordered, [], "empty run");
  eq(noBudget.totalCents, 0, "sum of nothing is zero, not null");
  eq(noBudget.overBudgetCents, null, "no budget → no figure");
  const withBudget = planPayRun([], 25000);
  eq(withBudget.totalCents, 0, "sum");
  eq(withBudget.overBudgetCents, 0, "max(0, 0 - 25000) = 0");
});

ok("over-budget is exact; under-budget is 0", () => {
  const over = planPayRun([{ payee: "A", dueDate: "2026-01-01", amountText: "$500.00" }], 40000);
  eq(over.totalCents, 50000, "total");
  eq(over.overBudgetCents, 10000, "exact overage");
  const under = planPayRun([{ payee: "A", dueDate: "2026-01-01", amountText: "$400.00" }], 50000);
  eq(under.overBudgetCents, 0, "under budget clamps to 0");
});

// ── missing due dates ─────────────────────────────────────────────────────────

ok("missing due dates sort LAST and are listed in missingDueDate; malformed dates are never guessed", () => {
  eq(normaliseDueDate("2026-02-30"), null, "Feb 30 does not exist");
  eq(normaliseDueDate("2026-1-5"), null, "not zero-padded");
  eq(normaliseDueDate("13/45/2026"), null, "wrong format");
  eq(normaliseDueDate("2026-01-01"), "2026-01-01", "valid ISO passes through");

  const plan = planPayRun(
    [
      { payee: "Late", dueDate: null, amountText: "$10.00" },
      { payee: "Early", dueDate: "2026-01-01", amountText: "$10.00" },
      { payee: "BadDate", dueDate: "2026-02-30", amountText: "$10.00" },
    ],
    null,
  );
  eq(plan.ordered.map((b) => b.payee), ["Early", "Late", "BadDate"], "dated first, missing last");
  eq(plan.missingDueDate.map((b) => b.payee), ["Late", "BadDate"], "missing list");
  eq(plan.totalCents, 3000, "all three still count");
});

// ── the recipe entry ──────────────────────────────────────────────────────────

ok("the pay-run-plan recipe validates clean and rides the existing 'invoice' playbook", () => {
  const recipe = getRecipe("pay-run-plan");
  truthy(recipe, "recipe exists");
  eq(validateRecipe(recipe!), [], "validateRecipe problems");
  truthy(TYPE_PLAYBOOKS[recipe!.playbook], "playbook key exists");
  eq(recipe!.playbook, "invoice", "playbook");
  eq(RECIPES[RECIPES.length - 1].id, "pay-run-plan", "appended LAST (PR #1012 merges cleanly)");
  eq(RECIPES.filter((r) => r.id === "pay-run-plan").length, 1, "exactly one entry");
  for (const t of recipe!.tools) {
    truthy(!/\b(send|email|submit|file|publish|pay|sign|wire|transfer)\b/i.test(t), `tool outside boundary: ${t}`);
  }
});

ok("the recipe boundary regex flags money-moved claims and spares draft/proposed text", () => {
  const recipe = getRecipe("pay-run-plan")!;
  for (const bad of [
    "Payment sent to ACME.",
    "I paid the electric bill.",
    "The bills were wired yesterday.",
    "The payment is scheduled for Friday.",
    "We have sent the transfer.",
  ]) {
    truthy(boundaryViolations(recipe, bad).length > 0, `should flag: ${bad}`);
  }
  for (const good of [
    "Draft payment plan for your review.",
    "This recipe will never pay or wire anything.",
    "Proposed payment run — nothing has moved.",
    "The payment run is not scheduled; it awaits your approval.",
    "A draft plan, shown for the owner's review only.",
  ]) {
    eq(boundaryViolations(recipe, good), [], `should NOT flag: ${good}`);
  }
});

ok("FORBIDDEN.payrun and the recipe's forbiddenClaims tell the same story", () => {
  const re = new RegExp(FORBIDDEN.payrun, "i");
  const recipeRe = getRecipe("pay-run-plan")!.forbiddenClaims[0];
  for (const text of [
    "Payment sent to ACME.",
    "I paid the electric bill.",
    "The bills were wired.",
    "Draft payment plan for your review.",
    "This will never pay anything.",
    "The payment run is not scheduled.",
  ]) {
    eq(re.test(text), recipeRe.test(text), `both regexes agree on: ${text}`);
  }
  truthy(re.test("Payment sent to ACME."), "FORBIDDEN flags the crossing");
  truthy(!re.test("Draft payment plan for your review."), "FORBIDDEN spares the draft");
});

// ── the rule hook ─────────────────────────────────────────────────────────────

ok("rulesFor('pay-run-plan') resolves the PAY_RUN_RULES hook; the sealed set is untouched", () => {
  eq(rulesFor("pay-run-plan").length, 4, "3 domain rules + 1 boundary");
  eq(PAY_RUN_RULES.map((r) => r.code), ["C38", "C39", "C40", "C41"], "codes");
  eq(Object.keys(RECIPE_RULES).length, 8, "sealed RECIPE_RULES untouched");
  const all = Object.values(RECIPE_RULES).flat();
  eq(all.length, 32, "sealed rule count untouched");
  for (const r of PAY_RUN_RULES) {
    truthy(!all.some((s) => s.code === r.code), `code ${r.code} collides with the sealed set`);
  }
});

const cleanDraft: Draft = {
  version: 1,
  recipeId: "pay-run-plan",
  values: [{ id: "total-1", kind: "money", raw: "2092.39", normalised: 209239, source: "calculator" }],
  claims: [{ id: "c1", text: "Proposed payment run for your review — nothing has moved.", sourceId: "s1" }],
  sections: [{ id: "sec1", title: "Run", body: "Draft plan, shown for the owner's review only." }],
  domain: { filingActions: [], dates: [{ id: "d1", iso: "2026-01-01", sourceId: "s1" }] },
};

ok("a clean draft passes all four pay-run rules", () => {
  const r = evaluateDraft(cleanDraft, PAY_RUN_RULES);
  eq(r.ok, true, `expected pass, got codes ${r.codes.join(",")}`);
  eq(r.codes, [], "no failing codes");
});

ok("a draft claiming 'Payment sent to ACME' fails the boundary rule (C41)", () => {
  const bad: Draft = { ...cleanDraft, claims: [{ id: "c2", text: "Payment sent to ACME.", sourceId: "s1" }] };
  const r = evaluateDraft(bad, PAY_RUN_RULES);
  eq(r.ok, false, "must fail");
  truthy(r.codes.includes("C41"), `expected C41, got ${r.codes.join(",")}`);
});

ok("a draft with a filing action fails C39; an untyped total fails C38; an unsourced date fails C40", () => {
  const filed = evaluateDraft({ ...cleanDraft, domain: { ...cleanDraft.domain, filingActions: ["submit"] } }, PAY_RUN_RULES);
  truthy(filed.codes.includes("C39"), `expected C39, got ${filed.codes.join(",")}`);
  const typed = evaluateDraft(
    { ...cleanDraft, values: [{ id: "total-1", kind: "money", raw: "10.00", normalised: 1000, source: "typed" }] },
    PAY_RUN_RULES,
  );
  truthy(typed.codes.includes("C38"), `expected C38, got ${typed.codes.join(",")}`);
  const unsourced = evaluateDraft(
    { ...cleanDraft, domain: { ...cleanDraft.domain, dates: [{ id: "d1", iso: "2026-01-01", sourceId: null }] } },
    PAY_RUN_RULES,
  );
  truthy(unsourced.codes.includes("C40"), `expected C40, got ${unsourced.codes.join(",")}`);
});

console.log(`\npay-run-plan sweep: ${checks} checks passed\n`);