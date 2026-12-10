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
import { asksForArithmetic, calculate } from "../src/lib/buzzy/calc";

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
  const server = readFileSync(path.join(path.resolve(import.meta.dirname, ".."), "src/lib/buzzy/server.ts"), "utf8");
  check("server.ts asks the detector", /const arithmeticAsk = asksForArithmetic\(message\);/.test(server));
  check("an arithmetic ask stands down for the browser and the schedule", /const arithmeticTool = arithmeticAsk && !browserTurn && !scheduleJobAsk;/.test(server));
  check("the arithmetic tool opens the surface", /readTableAsk \|\| arithmeticTool \|\|/.test(server));
  check("an arithmetic ask is forced onto the tool lane", /const toolTurnNeeded = [^;]*\|\| arithmeticAsk;/.test(server));
  check("the calculate tool is forced", /: arithmeticTool\s*\n\s*\? \{ type: "function", function: \{ name: "calculate" \} \}/.test(server));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
