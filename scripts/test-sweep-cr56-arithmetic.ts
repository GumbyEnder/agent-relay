// CR-56: a numeric answer goes through the calculator, on voice and on text.
//
// QA asked a spoken word problem — loaves sold at $7, each costing $1.45, to
// cover $400 of rent — and got 57, then 58. The margin never entered the sum
// (400 / 7 is where 57 comes from); 400 / (7 − 1.45) = 72.07, so the answer is
// 73 loaves. The audio lane carries no tools, so nothing ever computed it.
//
// The fix: asksForArithmetic() puts a tool surface on a numeric ask and
// server.ts forces the calculate tool, on both surfaces (a voice turn with
// arithmetic takes the text lane and is read back). This test pins the
// detector, the arithmetic that produced the wrong answer, and the wiring.
//
//   usage: npx tsx scripts/test-sweep-cr56-arithmetic.ts
import { readFileSync } from "node:fs";
import path from "node:path";
import { asksForArithmetic, asksForCount, calculate } from "../src/lib/buzzy/calc";
import { wholeCountAnswer } from "../src/lib/buzzy/replyGuards";

let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail?: string) => {
  if (ok) { passed++; console.log("ok   ", name); }
  else { failed++; console.log("FAIL ", name, detail ? "— " + detail : ""); }
};

// ── 1. The detector ──────────────────────────────────────────────────────
const asks: string[] = [
  "If I sell loaves at $7 and each one costs me $1.45, how many do I need to sell to cover $400 rent?",
  "How many loaves at 7 dollars with 1.45 cost each to cover 400 rent",
  "what's the total of 320 and 45.50?",
  "Can you work out 400 / (7 - 1.45)",
  "I sold 12 at $30 each — how much did I make?",
  "240/6?",
  // A real operator line still counts on its own, with no ask in words.
  "400 - 90",
  "$400 - $90",
  "12 x 7",
  "7-1.45",
  // Room 14989: the small sums the first mask swallowed. A question that asks for
  // the result is a sum even when the numbers are small, and a bare division puts
  // the larger number first.
  "what is 15/3",
  "what's 9/3?",
  "what is 20/4",
  "15/3",
  "12/6",
  "can you do 8/2 for me",
  "what is 7-3",
  "what is 30 - 12",
  "100 - 40",
];
for (const m of asks) check(`asks for arithmetic: ${JSON.stringify(m.slice(0, 46))}`, asksForArithmetic(m));

const notAsks: string[] = [
  "Draft a polite payment reminder to a customer 30 days late on invoice 1042 for 380 dollars.",
  "How much did invoice 1042 come to?",
  "I have 2 kids and 3 dogs.",
  "Write a launch tweet for our new app.",
  "Remind me every Monday at 9 about the 2 invoices.",
  "What is BeeZilla?",
  // Review, CR-56: a trailing "?" plus two numbers is not an ask. These three are the
  // browser's and the schedule's work, and a payment reminder is a drafting request.
  "Can you draft a polite payment reminder to a customer 30 days late on invoice 1042 for 380 dollars?",
  "Use your browser to compare 2 sites and 3 prices?",
  "Schedule a reminder every Monday at 9 about the 2 invoices?",
  // CR-56 follow-up, booked QA on a867cbe6: all four of these were forced onto the
  // calculator by the bare operator test, and none of them is a sum. A tool surface
  // turns streaming off; on the voice lane it also takes the turn off the audio model.
  "What happened on 2026-12-10?",
  "Are you open 24/7?",
  "My number is 555-123-4567, can you remember it?",
  "Book it for 3-5 days.",
  // …and the neighbours of the same shapes: dimensions, ranges, ratios, dates.
  "Our screens are 1920x1080 and the 2x4 tiles are on order.",
  "The quarter runs 10/12 to 12/15.",
  "We are open 9-5.",
  "The plan covers 2026-2027.",
  "Call me on (555) 123-4567.",
  // Room 14989: the widened detector must still refuse these — an idiom, and a date
  // that is also a "what is" question.
  "What is your 24/7 support number?",
  "What is 2026-12-10?",
];
for (const m of notAsks) check(`is not arithmetic: ${JSON.stringify(m.slice(0, 46))}`, !asksForArithmetic(m));

// ── 2. The arithmetic the QA turn got wrong ──────────────────────────────
{
  const right = calculate("400/(7-1.45)");
  check("400 / (7 − 1.45) computes", right.ok, right.ok ? "" : right.error);
  if (right.ok) {
    check("…to 72.07 loaves", Math.abs(right.value - 72.072) < 0.01, String(right.value));
    check("…so 73 whole loaves (the QA answer was 57)", Math.ceil(right.value) === 73, String(Math.ceil(right.value)));
  }
  const wrong = calculate("400/7");
  check("the answer QA heard is 400 / 7, the sum without the cost", wrong.ok && Math.round(wrong.value) === 57, wrong.ok ? String(wrong.value) : wrong.error);
  const prose = calculate("how many loaves at $7 if each costs $1.45 to cover $400");
  check("the calculator refuses prose rather than guessing", !prose.ok);
}

// ── 3. The wiring in server.ts ───────────────────────────────────────────
{
  // CR-61 moved tool selection out of server.ts; the detector, the stand-down
  // and the surface now live in toolSelect.ts (server.ts still owns the lane
  // decision and the reply rewrite below).
  const server = readFileSync(path.join(path.resolve(import.meta.dirname, ".."), "src/lib/buzzy/server.ts"), "utf8");
  const toolSelect = readFileSync(path.join(path.resolve(import.meta.dirname, ".."), "src/lib/buzzy/toolSelect.ts"), "utf8");
  check("toolSelect asks the detector", /const arithmetic = asksForArithmetic\(message\);/.test(toolSelect));
  check("an arithmetic ask stands down for the browser and the schedule", /arithmeticTool: arithmetic && !facts\.browserTurn && !scheduleJob,/.test(toolSelect));
  check("the arithmetic tool opens the surface", /a\.readTable \|\|\s*a\.arithmeticTool \|\|/.test(toolSelect));
  // Room 14983: the LANE decision reads the tool that is actually forced, not the raw
  // ask — arithmeticAsk stands down for a browser or a schedule turn, and a turn with
  // no forced tool must keep the audio model.
  check("the forced tool decides the lane, not the ask", /const toolTurnNeeded = [^;]*\|\| arithmeticTool;/.test(server) && !/const toolTurnNeeded = [^;]*\|\| arithmeticAsk;/.test(server));
  check("a count ask settles the calculator's value for the reply", /const countAsk = calc\.ok && !Number\.isInteger\(calc\.value\) && asksForCount\(message\)/.test(server) && /if \(countAsk && calc\.ok\) countAnswerValue = calc\.value;/.test(server));
  check("the tool says the whole count out loud", /This is a count of whole things, so the answer is \$\{Math\.ceil\(calc\.value\)\}/.test(server));
  check("the reply is rewritten to the whole count", /if \(countAnswerValue !== null\) cleanReply = wholeCountAnswer\(cleanReply, countAnswerValue\);/.test(server));
  check("the calculate tool is forced", /tool: "calculate",\s*why: "asked for a sum, and the number must come from the calculator",\s*when: \(a\) => a\.arithmeticTool,/.test(toolSelect));
}

// ── 4. A count of whole things is a whole number (room 14983) ────────────
{
  const ask = "If I sell loaves at $7 and each one costs me $1.45, how many do I need to sell to cover $400 rent?";
  check("a how-many ask is a count ask", asksForCount(ask));
  check("a what-is ask is not", !asksForCount("What happened on 2026-12-10?"));
  check("the raw quotient is replaced by the ceiling",
    wholeCountAnswer("You need to sell 72.0720720720721 loaves to cover your $400 rent.", 72.0720720720721) ===
      "You need to sell 73 loaves to cover your $400 rent.");
  check("the rounded quotient is rewritten, the model's own rounding is left alone",
    wholeCountAnswer("About 72.07 loaves, call it 72.", 72.0720720720721) === "About 73 loaves, call it 72.");
  check("a bare whole count is lifted to the ceiling",
    wholeCountAnswer("You need 72 loaves.", 72.0720720720721) === "You need 73 loaves.");
  check("a hedged bare count is the model's own rounding and is left alone",
    wholeCountAnswer("About 72 loaves should cover it.", 72.0720720720721) === "About 72 loaves should cover it.");
  check("a different decimal is not the quotient",
    wholeCountAnswer("That tray is 72.5 cm wide.", 72.0720720720721) === "That tray is 72.5 cm wide.");
  check("a longer number is not rewritten",
    wholeCountAnswer("That is 172 units and 1,072 in total.", 72.0720720720721) === "That is 172 units and 1,072 in total.");
  check("a whole answer is left alone", wholeCountAnswer("You need 73 loaves.", 73) === "You need 73 loaves.");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
