/**
 * BZ-F040 / #165 — modelPolicy fixture-gate sweep (Lane 09).
 *
 * Pure offline regression tests for src/lib/buzzy/modelPolicy.ts:
 * no server, no network, no model calls. Runs standalone:
 *   npx tsx scripts/test-sweep-bz-model-policy-fixture-gate.ts
 *
 * Pins the documented contract: 'cheapest' orders by DECLARED catalog price
 * and refuses rather than guessing — a partially-priced entry (one side of
 * the price map missing) has NO declared total and must not be treated as
 * costing only its known side.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { selectModel, MODEL_POLICY_VERSION } from "../src/lib/buzzy/modelPolicy";
import { __resetModelCatalogForTests, type CatalogModel } from "../src/lib/buzzy/llm";

let pass = 0;
const failures: string[] = [];
function check(name: string, fn: () => void): void {
  try {
    fn();
    pass++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  FAIL ${name} — ${e instanceof Error ? e.message : String(e)}`);
  }
}

// ── Fixtures ─────────────────────────────────────────────────────────
const FULL_PRICED: CatalogModel[] = [
  { label: "Marvin", model: "m1", provider: "nous", priceInPerMTok: 0.1, priceOutPerMTok: 0.3 },
  { label: "Fast Tina", model: "f1", provider: "nous", priceInPerMTok: 0.05, priceOutPerMTok: 0.05 },
];

// The gap fixture: an entry that declares ONLY an input price.
const PARTIAL_PRICED: CatalogModel[] = [
  { label: "Marvin", model: "m1", provider: "nous", priceInPerMTok: 0.1, priceOutPerMTok: 0.3 },
  { label: "Half Priced", model: "h1", provider: "nous", priceInPerMTok: 0.01 }, // no output price
];

const NO_PRICES: CatalogModel[] = [
  { label: "Marvin", model: "m1", provider: "nous" },
];

const BASE = { jobType: "marketing", phase: "discovery" as const };

console.log(`modelPolicy fixture gate ${MODEL_POLICY_VERSION}\n`);

// ── 1. Valid baseline ────────────────────────────────────────────────
__resetModelCatalogForTests(FULL_PRICED);
check("valid baseline: default value policy picks first eligible entry", () => {
  const d = selectModel({ ...BASE });
  assert.equal(d.model, "m1");
  assert.equal(d.refused, undefined);
  assert.equal(d.policyVersion, MODEL_POLICY_VERSION);
});

check("valid baseline: cheapest orders by full declared price", () => {
  const d = selectModel({ ...BASE, preference: "cheapest" });
  assert.equal(d.model, "f1"); // 0.05 + 0.05 = 0.10 < 0.1 + 0.3 = 0.40
  assert.notEqual(d.refused, true);
});

// ── 2. Deny boundaries ───────────────────────────────────────────────
check("deny boundary: cheapest with no price map refuses, never guesses", () => {
  __resetModelCatalogForTests(NO_PRICES);
  const d = selectModel({ ...BASE, preference: "cheapest" });
  assert.equal(d.refused, true);
  assert.equal(d.refusedReason, "no_price_map");
  assert.equal(d.model, "");
});

check("deny boundary: unknown provider is refused by name", () => {
  __resetModelCatalogForTests(FULL_PRICED);
  const d = selectModel({ ...BASE, provider: "anthropic" });
  assert.equal(d.refused, true);
  assert.equal(d.refusedReason, "unknown_provider");
  assert.equal(d.model, "");
});

check("deny boundary: budget at cap refuses before any model choice", () => {
  __resetModelCatalogForTests(FULL_PRICED);
  const d = selectModel({ ...BASE, budgetCapCents: 100, spentCents: 100 });
  assert.equal(d.refused, true);
  assert.equal(d.refusedReason, "budget_refused");
  assert.equal(d.model, "");
});

// ── 3. Gap regression: partial price map must not be treated as $0 ───
check("gap regression: half-priced entry is excluded from cheapest ranking", () => {
  __resetModelCatalogForTests(PARTIAL_PRICED);
  const d = selectModel({ ...BASE, preference: "cheapest" });
  // "h1" declares only an input price; its total is NOT declared, so it must
  // not win as 0.01/Mtok. The fully-priced m1 (0.40/Mtok) is the only honest
  // candidate — guessing 0.01 for h1 would violate the no-guess contract.
  assert.notEqual(d.model, "h1", "cheapest guessed a total for a partially-priced entry");
  if (d.refused === true) {
    assert.equal(d.refusedReason, "no_price_map");
  } else {
    assert.equal(d.model, "m1");
  }
});

check("gap regression: cheapest refuses when ONLY partial prices exist", () => {
  __resetModelCatalogForTests([
    { label: "Half A", model: "a1", provider: "nous", priceOutPerMTok: 0.01 },
    { label: "Half B", model: "b1", provider: "nous", priceInPerMTok: 0.01 },
  ]);
  const d = selectModel({ ...BASE, preference: "cheapest" });
  assert.equal(d.refused, true);
  assert.equal(d.refusedReason, "no_price_map");
  assert.equal(d.model, "");
});

// ── 4. Empty / malformed inputs ──────────────────────────────────────
check("empty catalog refuses with empty_catalog", () => {
  __resetModelCatalogForTests([]);
  const d = selectModel({ ...BASE });
  assert.equal(d.refused, true);
  assert.equal(d.refusedReason, "empty_catalog");
  assert.equal(d.model, "");
});

check("malformed: unknown override model falls back to default, not a guess", () => {
  __resetModelCatalogForTests(FULL_PRICED);
  const d = selectModel({ ...BASE, overrideModel: "not-in-catalog" });
  assert.equal(d.model, "m1");
  assert.notEqual(d.refused, true);
  assert.match(d.reason, /not in the approved catalog/);
});

check("malformed: override excluded by provider constraint is refused, not substituted", () => {
  __resetModelCatalogForTests([
    { label: "Marvin", model: "m1", provider: "nous", priceInPerMTok: 0.1, priceOutPerMTok: 0.3 },
    { label: "Local Llama", model: "ll1", provider: "local", local: true },
  ]);
  const d = selectModel({ ...BASE, overrideModel: "m1", localOnly: true });
  // m1 is in the catalog but localOnly excludes it — must refuse by name.
  assert.equal(d.refused, true);
  assert.equal(d.model, "");
});

// ── 5. Non-mutation of inputs ────────────────────────────────────────
check("non-mutation: opts and catalog are untouched by selectModel", () => {
  const catalog: CatalogModel[] = FULL_PRICED.map((e) => ({ ...e }));
  __resetModelCatalogForTests(catalog);
  const opts = { ...BASE, preference: "cheapest" as const, provider: "nous" };
  const optsBefore = JSON.stringify(opts);
  const catalogBefore = JSON.stringify(catalog);
  selectModel(opts);
  assert.equal(JSON.stringify(opts), optsBefore, "opts mutated");
  assert.equal(JSON.stringify(catalog), catalogBefore, "catalog mutated");
});

// ── 6. Fixture-suite convention gate (read-only) ─────────────────────
check("fixture convention: expert-fixtures.json carries suite + semver version", () => {
  const raw = readFileSync(join(process.cwd(), "fixtures", "expert-fixtures.json"), "utf8");
  const fx = JSON.parse(raw) as { suite?: unknown; version?: unknown };
  assert.equal(typeof fx.suite, "string", "fixture suite name missing");
  assert.match(String(fx.version), /^\d+\.\d+\.\d+$/, "fixture version is not semver");
});

__resetModelCatalogForTests();

console.log(`\n${pass} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.log("\nfailures:");
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}