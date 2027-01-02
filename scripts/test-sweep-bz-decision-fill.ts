// BZ-F005/6/8/9 (#165) — offline checks for the pure decision-fill merge/summary.
// No server, no network, no model calls: pure functions over plain objects.
//   npx tsx scripts/test-sweep-bz-decision-fill.ts
import assert from "node:assert/strict";
import {
  emptyDecisionFillState,
  mergeDecisionTurn,
  summarizeDecisionFill,
} from "../src/lib/buzzy/decisionFill.ts";
import { REQUIRED_SLOTS, SLOT_IDS } from "../src/lib/buzzy/questions.ts";

let failures = 0;
function check(name: string, fn: () => void) {
  try {
    fn();
    console.log(`PASS  ${name}`);
  } catch (err) {
    failures++;
    console.error(`FAIL  ${name} — ${err instanceof Error ? err.message : String(err)}`);
  }
}

// 1. One message delta fills three statements at once.
check("one delta fills several statement ids at once", () => {
  const s = mergeDecisionTurn(emptyDecisionFillState(), {
    values: {
      challenge: "Fence line down after the storm",
      difficulties: "Crew can't get a truck up the lane",
      end_goal: "Full line back up, gates working",
    },
  });
  const sum = summarizeDecisionFill(s);
  assert.equal(sum.filledCount, 3);
  assert.deepEqual(sum.filled.slice(0, 3), ["challenge", "difficulties", "end_goal"]);
  assert.deepEqual(sum.missing, ["who_involved"]);
  assert.equal(sum.remainingCount, 1);
});

// 2. Skipped ids are visible in `skipped`, never in `filled` or the count.
check("skipped ids stay visible and are never counted as filled", () => {
  const s = mergeDecisionTurn(emptyDecisionFillState(), {
    values: { challenge: "Roof leak" },
    skipped: ["difficulties", "end_goal"],
  });
  const sum = summarizeDecisionFill(s);
  assert.equal(sum.filledCount, 1);
  assert.deepEqual(sum.filled, ["challenge"]);
  assert.deepEqual(sum.skipped, ["difficulties", "end_goal"]);
  assert.deepEqual(sum.missing, ["who_involved"], "only the unasked required id is missing");
  assert.equal(sum.remainingCount, 3, "skipped required ids still remain");
});

// 3. A real answer later un-skips a skipped id (the value wins).
check("a later real value un-skips the id", () => {
  let s = mergeDecisionTurn(emptyDecisionFillState(), { skipped: ["who_involved"] });
  s = mergeDecisionTurn(s, { values: { who_involved: "My neighbour too" } });
  const sum = summarizeDecisionFill(s);
  assert.deepEqual(sum.skipped, []);
  assert.deepEqual(sum.filled, ["who_involved"]);
  assert.equal(sum.filledCount, 1);
  assert.deepEqual(sum.missing, ["challenge", "difficulties", "end_goal"]);
  assert.equal(sum.remainingCount, 3, "only the un-skipped id is no longer remaining");
});

// 4. Empty/undefined later values never overwrite an existing value.
check("empty and undefined values never clobber a stored value", () => {
  let s = mergeDecisionTurn(emptyDecisionFillState(), { values: { challenge: "Real problem" } });
  s = mergeDecisionTurn(s, { values: { challenge: "", who_involved: undefined, end_goal: "   " } });
  const sum = summarizeDecisionFill(s);
  assert.deepEqual(sum.filled, ["challenge"]);
  assert.equal(sum.filledCount, 1);
});

// 5. An empty later value never un-skips either.
check("an empty later value never un-skips", () => {
  let s = mergeDecisionTurn(emptyDecisionFillState(), { skipped: ["challenge"] });
  s = mergeDecisionTurn(s, { values: { challenge: "" } });
  const sum = summarizeDecisionFill(s);
  assert.deepEqual(sum.skipped, ["challenge"]);
  assert.equal(sum.filledCount, 0);
});

// 6. The literal "skipped" value marks a skip, not an answer.
check('the literal value "skipped" marks a skip, not a fill', () => {
  const s = mergeDecisionTurn(emptyDecisionFillState(), { values: { challenge: "skipped" } });
  const sum = summarizeDecisionFill(s);
  assert.deepEqual(sum.skipped, ["challenge"]);
  assert.equal(sum.filledCount, 0);
  assert.deepEqual(sum.missing, ["difficulties", "who_involved", "end_goal"]);
  assert.equal(sum.remainingCount, 4, "a skipped required id still counts as remaining");
});

// 7. Unknown ids are ignored in both values and skipped.
check("unknown ids are ignored everywhere", () => {
  const s = mergeDecisionTurn(emptyDecisionFillState(), {
    values: { not_a_slot: "x", challenge: "Real" },
    skipped: ["also_not_a_slot", "end_goal"],
  });
  assert.ok(!("not_a_slot" in s.values));
  assert.ok(!s.skipped.includes("also_not_a_slot"));
  const sum = summarizeDecisionFill(s);
  assert.deepEqual(sum.filled, ["challenge"]);
  assert.deepEqual(sum.skipped, ["end_goal"]);
  // Nothing unknown leaked into any list.
  for (const id of [...sum.filled, ...sum.skipped, ...sum.missing]) {
    assert.ok(SLOT_IDS.includes(id), `unknown id leaked: ${id}`);
  }
});

// 8. A skip never removes a value that is already on file.
check("a late skip never removes an existing value", () => {
  let s = mergeDecisionTurn(emptyDecisionFillState(), { values: { challenge: "Fence down" } });
  s = mergeDecisionTurn(s, { skipped: ["challenge"] });
  const sum = summarizeDecisionFill(s);
  assert.deepEqual(sum.filled, ["challenge"]);
  assert.deepEqual(sum.skipped, [], "an id is never both filled and skipped");
  assert.equal(sum.filledCount, 1);
});

// 9. Initial empty state summarizes to all four statements missing.
check("the initial empty state has all required statements missing", () => {
  const sum = summarizeDecisionFill(emptyDecisionFillState());
  assert.deepEqual(sum.filled, []);
  assert.deepEqual(sum.skipped, []);
  assert.deepEqual(sum.missing, REQUIRED_SLOTS);
  assert.equal(sum.filledCount, 0);
  assert.equal(sum.remainingCount, REQUIRED_SLOTS.length);
  assert.equal(sum.remainingCount, 4);
});

// 10. mergeDecisionTurn never mutates its inputs.
check("merge never mutates the state or the delta", () => {
  const state = { values: { challenge: "Old" }, skipped: ["difficulties"] };
  const stateSnapshot = JSON.stringify(state);
  const delta = { values: { end_goal: "New goal" }, skipped: ["who_involved"] };
  const deltaSnapshot = JSON.stringify(delta);
  const out = mergeDecisionTurn(state, delta);
  assert.equal(JSON.stringify(state), stateSnapshot, "state mutated");
  assert.equal(JSON.stringify(delta), deltaSnapshot, "delta mutated");
  assert.notEqual(out, state, "merge must return a fresh object");
  const sum = summarizeDecisionFill(out);
  assert.deepEqual(sum.filled.sort(), ["challenge", "end_goal"].sort());
  assert.deepEqual(sum.skipped.sort(), ["difficulties", "who_involved"].sort());
});

// 11. summarizeDecisionFill tolerates a null state and dirty ids.
check("summarize tolerates null state and ignores dirty stored ids", () => {
  const clean = summarizeDecisionFill(null);
  assert.deepEqual(clean.missing, REQUIRED_SLOTS);
  const dirty = summarizeDecisionFill({
    values: { bogus: "x" },
    skipped: ["ghost"],
  });
  assert.deepEqual(dirty.filled, []);
  assert.deepEqual(dirty.skipped, []);
  assert.equal(dirty.filledCount, 0);
});

// 12. Whitespace-trimmed values are stored trimmed.
check("values are stored trimmed", () => {
  const s = mergeDecisionTurn(emptyDecisionFillState(), { values: { challenge: "  Padded  " } });
  assert.equal(s.values.challenge, "Padded");
});

if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("ALL DECISION-FILL CHECKS PASSED");