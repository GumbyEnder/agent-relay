/**
 * AG-02 — the spoken operators reach the calculator (room 15576).
 *
 * Live on main 203c138a: "What is 568,406 times 2?" → tools: null, the model
 * answered in prose, nothing recorded. "times" is neither an ASK verb nor a
 * symbol operator, so asksForArithmetic's two doors both missed it. The ruling
 * extends the detector with the word operators (times, multiplied by, plus,
 * minus, divided by, over) ONLY when the operator sits between two numbers AND
 * the words ask for the result.
 *
 * What this proves:
 *   1. the catalog case and every spoken form reach the detector;
 *   2. the symbol path is untouched ("What is 568,406 * 2?" still computes,
 *      "multiply 568,406 by 2" still works through the ASK verbs);
 *   3. the exclusions the ruling named stay out: "times" as a frequency
 *      ("3 times a week", "I did it 3 times", "call 2 times"), "over" not
 *      between numbers ("what is the total over 3 months", "sales over 500"),
 *      the hard masks (dates, phones, clock times, dimensions, 24/7), and the
 *      drafting turn ("draft a reminder … 380 dollars, 30 days late?");
 *   4. the routing is the symbol path's own: the same asksForArithmetic feeds
 *      the same surface and the same forced toolChoice — grep that the server
 *      wiring is unchanged (no separate voice path, no retry machinery).
 *
 *   run: npx tsx scripts/test-word-operators.ts
 */
import { readFileSync } from "node:fs";
import { asksForArithmetic } from "../src/lib/buzzy/calc";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

function main() {
  // ── 1. the spoken forms reach the detector ────────────────────────────
  const asks = [
    "What is 568,406 times 2?",
    "what is 10 over 2",
    "what's 3 plus 4",
    "what is 9 minus 4",
    "what is 100 divided by 4",
    "what is 12 multiplied by 5",
    "what is $80 plus $20",
  ];
  for (const m of asks) check(`ask: ${JSON.stringify(m)}`, asksForArithmetic(m), "returned false");

  // ── 2. the symbol path and the ASK verbs still work ───────────────────
  check("the symbol path still computes", asksForArithmetic("What is 568,406 * 2?"), "returned false");
  check("multiply-by still computes (ASK verbs)", asksForArithmetic("multiply 568,406 by 2"), "returned false");
  check("240/6 still computes", asksForArithmetic("240/6"), "returned false");

  // ── 3. the exclusions stay out ────────────────────────────────────────
  const notAsks = [
    "3 times a week",
    "I did it 3 times",
    "call 2 times",
    "what is the total over 3 months",
    "sales over 500",
    "over the last 30 days",
    "draft a reminder for invoice 1042 for 380 dollars, 30 days late?",
    "Are you open 24/7?",
    "What happened on 2026-12-10?",
    "My number is 555-123-4567, can you remember it?",
    "the screen is 1920x1080",
    "10 over",
    "over 2",
    "hello",
    "",
  ];
  for (const m of notAsks) check(`no ask: ${JSON.stringify(m)}`, !asksForArithmetic(m), "returned true");

  // ── 4. the routing is the symbol path's own — CR-61 moved the wiring into
  // toolSelect.ts: the detector feeds the asks object, the stand-down rule
  // rides it (a browser or schedule turn still wins), and the calculate rule
  // fires on it. Guarantees unchanged, pinned at the new home.
  const selSrc = readFileSync("src/lib/buzzy/toolSelect.ts", "utf8");
  check("the detector is still the one door (arithmeticTool wiring)", /const arithmetic = asksForArithmetic\(message\)/.test(selSrc), "detector moved");
  check(
    "the stand-down rule is unchanged (a browser or schedule turn wins)",
    /arithmeticTool: arithmetic && !facts\.browserTurn && !scheduleJob,/.test(selSrc),
    "arithmeticTool changed",
  );
  check(
    "the forced call is unchanged",
    /tool: "calculate",\s*\n\s*why: [^\n]*\n\s*when: \(a\) => a\.arithmeticTool,/.test(selSrc),
    "toolChoice changed",
  );
  check(
    "no retry machinery was added to calc.ts",
    !/\bretry[A-Za-z]*\s*\(|for\s*\(\s*let\s+attempt|maxAttempts/.test(readFileSync("src/lib/buzzy/calc.ts", "utf8")),
    "calc.ts grew retry machinery",
  );

  // ── result ──────────────────────────────────────────────────────────────
  console.log(failures === 0 ? "\nword-operators: all checks passed" : `\nword-operators: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main();
