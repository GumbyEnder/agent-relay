/**
 * #540 — the "what happened" strip named the wrong cause.
 *
 * timings.extractMs was computed as `now - extractStarted` at report time, which is
 * after the reply. On any text turn where no slots landed inside the 700 ms head
 * start (most turns) the whole model wait was billed to slot extraction: a 21.3 s
 * "extraction" on a 20.6 s reply.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const S = await import("../src/lib/buzzy/server");
let passed = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) throw new assert.AssertionError({ message: "FAIL " + what });
  passed += 1;
  console.log("  ok   " + what);
};

// The head start is the only time a turn waits: never more than the budget.
check(S.slotExtractionMs({ waitedMs: 717, artMs: 0, budgetMs: 700 }) === 700, "the 700 ms head start reports as 700, not the reply that followed");
check(S.slotExtractionMs({ waitedMs: 12, artMs: 0, budgetMs: 700 }) === 12, "a fast extract reports its own cost");
check(S.slotExtractionMs({ waitedMs: 21325, artMs: 0, budgetMs: 700 }) === 700, "a 21.3 s report collapses to what was actually waited on");
check(S.slotExtractionMs({ waitedMs: 200, artMs: 5000, budgetMs: 700 }) === 0, "an art pre-pass inside the clock is subtracted, never negative");
check(S.slotExtractionMs({ waitedMs: 0, artMs: 0, budgetMs: 700 }) === 0, "voice never waits, so it reports zero");

const src = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
const stale = src.match(/extractMs = Math\.max\(0, Date\.now\(\) - extractStarted - artMs\)/g) || [];
check(stale.length === 0, "no report-time recompute of extractMs is left");
check(/extractMs = slotExtractionMs\(\{ waitedMs: Date\.now\(\) - extractStarted/.test(src), "the text lane measures at the moment it stops waiting");
check(/Voice never waits for the extract/.test(src), "and the voice lane says why its number is zero");

console.log("\nALL " + passed + " TURN-TIMING CHECKS PASSED");
