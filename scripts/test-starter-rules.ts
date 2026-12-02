/**
 * A starter journey's own rules must reach the turn (#199/#200/#201).
 *
 * Measured on c37aaa45: `requiredChecks` and `discovery` in starters.ts were display
 * metadata only — the start route stored {starter, outcome, boundary} and no server
 * code read it, so all three starter documents invented specifics nobody supplied
 * (a 50/25/25 payment schedule, "mobile-responsive web application", an "EOD"
 * cutoff, a "finance department", "I've attached a copy of the invoice").
 *
 *   npx tsx scripts/test-starter-rules.ts
 */
import { readFileSync } from "node:fs";
import { STARTERS, starterRulesBlock } from "../src/lib/buzzy/starters";

let fail = 0;
const check = (ok: boolean, what: string) => {
  console.log((ok ? "  ok   " : "  FAIL ") + what);
  if (!ok) fail += 1;
};

for (const s of STARTERS) {
  const block = starterRulesBlock(s.id);
  check(block.includes(s.name), s.id + ": names the journey");
  check(s.requiredChecks.every((c) => block.includes(c)), s.id + ": carries every required check");
  check(/not given|not said|placeholder/i.test(block), s.id + ": forbids inventing what was not supplied");
  check(block.includes(s.boundary), s.id + ": carries the boundary");
}
check(starterRulesBlock("nope") === "", "an unknown id yields nothing");
check(starterRulesBlock(null) === "", "no id yields nothing");

const server = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
check(/starterRulesBlock\(/.test(server) && /jobCtxSection \+ starterSection/.test(server),
  "the turn's system prompt includes the starter block");

console.log("");
console.log(fail === 0 ? "starter-rules: all checks passed" : "starter-rules: " + fail + " FAILED");
if (fail > 0) process.exit(1);
