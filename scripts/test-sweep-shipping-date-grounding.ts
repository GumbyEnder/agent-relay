/**
 * Shipping-date grounding (Option A, brief #21073 / room #21083 item 4) — the
 * freshness block's business-day rule, pinned offline.
 *
 * The live defect (#21048): the owner asked "A customer approved an order on
 * Wednesday, December 30, 2026. It ships after 3 full business days starting
 * the next business day. We are closed on weekends and on Friday, January 1,
 * 2027. What date will it be ready?" and the model answered Wed Jan 6 by
 * INVENTING a New Year's Eve (Dec 31) closure the owner never stated. The
 * correct answer is Tue Jan 5, 2027. The prompt-only fix (Option A) grounds
 * the freshness block: no unstated closures, weekends + owner-stated closures
 * only, and every counted day enumerated with weekday and calendar date before
 * the final answer.
 *
 * This suite is offline only: pure local date math and source pins. NO network
 * calls, NO model calls, NO production chat APIs.
 *
 * Run: npx tsx scripts/test-sweep-shipping-date-grounding.ts
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { buildFreshnessBlock, BUSINESS_DAY_GROUNDING_RULE } from "../src/lib/buzzy/freshness";

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : "—"}`);
  }
}

// ── The built block ────────────────────────────────────────────────────────
// 2026-12-30 18:00 ET (23:00 UTC) — the live case's own clock.
const BLOCK = buildFreshnessBlock(new Date("2026-12-30T23:00:00Z"));

console.log("the freshness block states TODAY IS on the owner's Eastern day:");
check("opens with the verbatim TODAY IS line", BLOCK.includes("\n\nTODAY IS 2026-12-30. When the request says current, now, today, latest or how much, "), BLOCK.slice(0, 80));
check("keeps the superseded-figure guidance", BLOCK.includes("a superseded figure is worse than 'I could not confirm'."));
check("keeps the CR-41 figure-quoting rule", BLOCK.includes("never substitute a number from memory, from a search snippet, or from a different page."));

console.log("the business-day rule forbids invented closures:");
check("bans adding an unstated holiday or closure", BUSINESS_DAY_GROUNDING_RULE.includes("never assume or add an unstated holiday or closure"));
check("names New Year's Eve (December 31) explicitly", BUSINESS_DAY_GROUNDING_RULE.includes("never invent New Year's Eve (December 31)"));
check("names Christmas Eve too", BUSINESS_DAY_GROUNDING_RULE.includes("Christmas Eve"));
check("bans the '(if applicable)' hedge on an invented closure", BUSINESS_DAY_GROUNDING_RULE.includes('never hedge an invented closure with "(if applicable)"'));

console.log("the counting rule is weekends + ONLY owner-stated closures:");
check("counts weekends plus stated closures only", BUSINESS_DAY_GROUNDING_RULE.includes("exclude weekends plus ONLY the closures the owner explicitly stated"));
check("never adds an extra closure of its own", BUSINESS_DAY_GROUNDING_RULE.includes("never add an extra closure"));
check("respects an owner-stated schedule that overrides weekends", BUSINESS_DAY_GROUNDING_RULE.includes("If the owner explicitly states specific working days that override weekends, respect their stated schedule"));
check("excludes weekends plus stated closures only (reviewer wording: otherwise exclude)", BUSINESS_DAY_GROUNDING_RULE.includes("otherwise exclude weekends plus stated closures only"));
check("the old 'otherwise count weekends plus stated closures only' wording is gone", !BUSINESS_DAY_GROUNDING_RULE.includes("otherwise count weekends plus stated closures only"));

console.log("the enumerate-before-answering rule is present:");
check("enumerates every counted day with weekday and date", BUSINESS_DAY_GROUNDING_RULE.includes("enumerate every counted business day in order with its weekday and calendar date"));
check("shows the day 1/2/3 shape", BUSINESS_DAY_GROUNDING_RULE.includes("(day 1 = ..., day 2 = ..., day 3 = ...)"));
check("verifies the final date's weekday label matches the calendar", BUSINESS_DAY_GROUNDING_RULE.includes("verify the final stated date's weekday label matches that calendar date"));

console.log("the enumeration stays out of customer-facing drafts on draft-only asks:");
check("keeps the enumeration as a self-verification step", BUSINESS_DAY_GROUNDING_RULE.includes("Use that enumeration to verify the answer yourself"));
check("forbids inserting the day-by-day enumeration in a draft on draft-only asks", BUSINESS_DAY_GROUNDING_RULE.includes("when the owner asks for a draft or message only, do not include the day-by-day enumeration in the draft"));
check("allows only the resulting date where the draft needs it", BUSINESS_DAY_GROUNDING_RULE.includes("give just the draft text and only the resulting date where the draft needs it"));
check("the draft-only instruction rides inside the built block", BLOCK.includes("do not include the day-by-day enumeration in the draft"));
check("the 'otherwise exclude' wording rides inside the built block", BLOCK.includes("otherwise exclude weekends plus stated closures only"));

console.log("the rule rides inside the block itself (not only the exported constant):");
check("the rule text appears in the built block", BLOCK.includes(BUSINESS_DAY_GROUNDING_RULE));
check("the block ends with the rule, TODAY IS stays first", BLOCK.trimStart().startsWith("TODAY IS ") && BLOCK.trimEnd().endsWith(BUSINESS_DAY_GROUNDING_RULE));

// ── Offline date math (no network, no model) ───────────────────────────────
// Pure UTC date arithmetic. Cross-checked with python3 during authoring:
//   python3 - <<'EOF'
//   import datetime as d
//   def count(ref, n, closed):  # n full business days AFTER ref (ref's
//       day, seen = ref, 0      # next business day is day 1 — the live
//       while True:             # case's own "starting the next business
//           day += d.timedelta(days=1)   # day" semantics), skipping weekends
//           if day.weekday() < 5 and day not in closed:   # and given closures.
//               seen += 1
//               if seen == n: return day
//   A: count(d.date(2026,12,30), 3, {d.date(2027,1,1)})    -> 2027-01-05 Tue
//   B: count(d.date(2026,12,30), 3, set())                 -> 2027-01-04 Mon
//   C: count(d.date(2026,12,28), 3, set())                 -> 2026-12-31 Thu
//   D: count(d.date(2026,12,30), 3, {d.date(2026,12,31), d.date(2027,1,1)})
//                                                          -> 2027-01-06 Wed
//   EOF
// JS Date UTC equivalents below use Date.UTC and getUTCDay() the same way.
const DAY_MS = 86400000;
function isoToUTC(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!));
}
function weekday(iso: string): string {
  return isoToUTC(iso).toLocaleDateString("en-US", { timeZone: "UTC", weekday: "long" });
}
/** Count n full business days after `ref` (the first business day following
 *  ref is day 1), skipping weekends and any explicitly given closures.
 *  Returns the nth day's ISO. */
function nthBusinessDayAfter(ref: string, n: number, closures: Set<string>): string {
  // Day 1 is the first business day AFTER ref — the loop must not test ref itself.
  let day = new Date(isoToUTC(ref).getTime() + DAY_MS);
  for (let seen = 0; ; day = new Date(day.getTime() + DAY_MS)) {
    const dow = day.getUTCDay();
    const iso = day.toISOString().slice(0, 10);
    if (dow !== 0 && dow !== 6 && !closures.has(iso)) {
      seen += 1;
      if (seen === n) return iso;
    }
  }
}

console.log("offline date math — the live case and its neighbours:");
{
  // A (the live case): approval Wed 2026-12-30; day 1 = Thu Dec 31 (the next
  //    business day); closed weekends + the owner-stated Fri 2027-01-01 only.
  //    day 1 = Thu Dec 31, day 2 = Mon Jan 4, day 3 = Tue Jan 5.
  const a = nthBusinessDayAfter("2026-12-30", 3, new Set(["2027-01-01"]));
  check("A (weekends + stated Jan 1 closure) = 2027-01-05 (Tuesday)", a === "2027-01-05" && weekday(a) === "Tuesday", `${a} (${weekday(a)})`);

  // B: same start, weekends only closed — dropping the owner's stated closure
  //    turns Fri Jan 1 into business day 2 and gives Mon Jan 4.
  const b = nthBusinessDayAfter("2026-12-30", 3, new Set());
  check("B (weekends only, Jan 1 open) = 2027-01-04 (Monday)", b === "2027-01-04" && weekday(b) === "Monday", `${b} (${weekday(b)})`);

  // C: start Mon 2026-12-28, count 3 business days Mon-Fri, no holiday
  //    closures: day 1 = Tue Dec 29, day 2 = Wed Dec 30, day 3 = Thu Dec 31.
  const c = nthBusinessDayAfter("2026-12-28", 3, new Set());
  check("C (Mon 2026-12-28 + 3 business days, no closures) = 2026-12-31 (Thursday)", c === "2026-12-31" && weekday(c) === "Thursday", `${c} (${weekday(c)})`);
}

console.log("negative control D — the hallucination trap the rule forbids:");
{
  // D: wrongly adding an UNSTATED Dec 31 closure on top of the owner's stated
  //    closures: day 1 = Mon Jan 4, day 2 = Tue Jan 5, day 3 = Wed Jan 6.
  //    This is the Wed Jan 6 the live model produced by inventing New Year's
  //    Eve — the exact move BUSINESS_DAY_GROUNDING_RULE exists to forbid.
  const d = nthBusinessDayAfter("2026-12-30", 3, new Set(["2026-12-31", "2027-01-01"]));
  check("D (invented Dec 31 closure) = 2027-01-06 (Wednesday) — the trap", d === "2027-01-06" && weekday(d) === "Wednesday", `${d} (${weekday(d)})`);
  check("the trap differs from the correct answer", d !== "2027-01-05");
  check("the prompt rule explicitly forbids exactly this move", BUSINESS_DAY_GROUNDING_RULE.includes("never invent New Year's Eve (December 31)"));
}

// ── Source pins (server.ts wiring; no overlap with existing test pins) ─────
console.log("server.ts still builds and concatenates the freshness block:");
{
  const src = readFileSync(fileURLToPath(new URL("../src/lib/buzzy/server.ts", import.meta.url)), "utf8");
  check("server.ts imports buildFreshnessBlock from ./freshness", src.includes('import { buildFreshnessBlock } from "./freshness";'));
  check("server.ts builds freshnessBlock via the helper", src.includes("const freshnessBlock = buildFreshnessBlock(new Date());"));
  // Non-overlapping with test-complaint-current-date.ts pins (which assert on
  // complaint strings): assert the freshnessBlock identifier rides the
  // systemPrompt concatenation, without touching any text that suite checks.
  const lines = src.split("\n");
  const promptIdx = lines.findIndex((l: string) => l.includes("const systemPrompt ="));
  check("the systemPrompt concatenation still includes freshnessBlock", promptIdx !== -1 && lines[promptIdx + 1]!.includes("+ freshnessBlock +"));
  // The old inline text is gone (single source of truth in freshness.ts).
  check("no duplicate TODAY IS template left inline in server.ts", !src.includes("TODAY IS ${todayISO}"));
}

if (failures) {
  console.error(`\n${failures} FAILURE(S)`);
  process.exit(1);
}
console.log("\nshipping-date grounding (Option A): all checks passed");