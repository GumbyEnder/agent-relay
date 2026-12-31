// H-47 (E2E #20597, family H-19/H-24/H-36): a fully specified self-contained
// arithmetic question — a balance question with every operand given ($1,250 −
// $400 − $350 = $500) — goes straight to answering and NEVER gets the interview
// OFFER_TEXT ("I can ask a few questions before I start, or just go for it…").
//
// Before the fix, phrasings that named a budget or used gerund narration were
// sized as work and priced as a door: "I have a $1,250 budget. After paying $400
// for materials and $350 for labor, what's my balance?" read medium/critical/
// can't-undo → 0.102 × 4 × 10 × 10 = 40.8 > 3 → the offer. The word "budget"
// (a MEDIUM_NOUN), the ";" clause bump (MULTI_PART) and the gerund "after paying"
// (MONEY_AMOUNT, which only past-tense narration was blanked for) each fed it.
//
// The fix: isSelfContainedArithmetic() recognises a question that asks for a
// computed result with two or more numbers in the words, and assessRequest sizes
// it as "a question to answer" and never reads it as a door. What keeps the
// gating for work that moves money: a leading channel verb, an order to make
// something, or a base-form/intended payment anywhere ("pay $400 to the vendor",
// "I need to pay $400") all stay out of the arithmetic reading.
//
//   usage: npx tsx scripts/test-sweep-h47-self-contained-math.ts
import { assessRequest, askOrGo, askFirst, isSelfContainedArithmetic } from "../src/lib/buzzy/askOrGo";
import { nextStep, OFFER_TEXT } from "../src/lib/buzzy/oneMode";

let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail?: string) => {
  if (ok) { passed++; console.log("ok   ", name); }
  else { failed++; console.log("FAIL ", name, detail ? "— " + detail : ""); }
};

// The whole path a real turn takes: assessment → equation → askFirst → nextStep.
// None of these may ever produce the offer (or the questions) for a fresh turn.
const goesDirectly = (m: string): { ok: boolean; detail: string } => {
  const a = assessRequest(m);
  const v = askOrGo(a);
  const first = askFirst(v, null, a);
  const r = nextStep(null, {
    message: m, execute: false, choice: null, fresh: v, assessment: a,
    remembered: null, makerLane: false, agentWork: false, knownBudget: null,
    buildsOnBoard: false, browserGo: false, canFollowUp: true,
  });
  const detail = `${a.size}/${a.stakes}/irr=${a.irreversible} first=${first} step=${r.step.kind} — ${v.why}`;
  return { ok: first === "go" && r.step.kind === "go" && !r.step.toString().includes(OFFER_TEXT), detail };
};

// ── 1. The detector ──────────────────────────────────────────────────────
const sums: string[] = [
  "I have $1,250 and spent $400 on materials and $350 on labor — how much do I have left?",
  "I have $1,250. After $400 and $350 in expenses, what's my balance?",
  "I have a $1,250 budget. After paying $400 for materials and $350 for labor, what's my balance?",
  "I have a budget of $1,250. I spent $400 on materials and $350 on labor — how much do I have left?",
  "My budget is $1,250; I paid $400 for materials and $350 for labor — what's left?",
  "I have $1,250 minus $400 minus $350 — what's my balance?",
  "How much is 1250 - 400 - 350?",
  "Calculate my remaining balance: I started with $1,250 and paid $400 and $350.",
  "I have $1,250. Materials cost $400 and labor cost $350 — what is my remaining balance?",
  "If I have $1,250 and spend $400 and $350, how much is left?",
];
for (const m of sums) check(`self-contained arithmetic: ${JSON.stringify(m.slice(0, 50))}`, isSelfContainedArithmetic(m));

const notSums: string[] = [
  // Under-specified: an order to make something, with numbers in it.
  "Write a report on the 3 stores and 5 warehouses — what's the total sales?",
  "Draft an invoice for the $400 materials and $350 labor for my client.",
  "Build me a budget spreadsheet with 12 rows and 4 columns.",
  // A payment instruction, not a sum about one: the door stays.
  "Pay $400 for materials and $350 for labor — how much do I have left?",
  "I need to pay $400 for materials and $350 for labor — what's my balance?",
  "wire $2,000 to the vendor. what's my balance?",
  "Send $400 to the landlord and tell me what's left of the $1,250.",
  // One number only: not every operand is given.
  "How much did invoice 1042 come to?",
  "What is the total for the $400 materials order?",
  // A question with no arithmetic ask at all.
  "I have $1,250 in the bank and $400 in savings.",
  "The materials were $400 and the labor was $350.",
];
for (const m of notSums) check(`not self-contained arithmetic: ${JSON.stringify(m.slice(0, 50))}`, !isSelfContainedArithmetic(m));

// ── 2. The H-47 question itself goes straight to the answer ─────────────
for (const m of [
  "I have $1,250 and spent $400 on materials and $350 on labor — how much do I have left?",
  "I have $1,250. After $400 and $350 in expenses, what's my balance?",
  "I have a $1,250 budget. After paying $400 for materials and $350 for labor, what's my balance?",
  "I have a budget of $1,250. I spent $400 on materials and $350 on labor — how much do I have left?",
  "My budget is $1,250; I paid $400 for materials and $350 for labor — what's left?",
  "I have $1,250. I paid $400 for materials and $350 for labor. What's my balance?",
  "I have $1,250, then paid $400 for materials and $350 for labor — what's my remaining balance?",
  "I have $1,250 in my account and I've paid $400 on materials and $350 on labor. What's my balance?",
  "Hi BeeZilla, I have a budget of $1,250. After paying $400 for materials and $350 for labor, what's my balance? Just the number.",
]) {
  const { ok, detail } = goesDirectly(m);
  check(`no interview offer, straight to the answer: ${JSON.stringify(m.slice(0, 60))}`, ok, detail);
}

// The assessment says it is a question to answer, small, and never a door.
{
  const a = assessRequest("I have a $1,250 budget. After paying $400 for materials and $350 for labor, what's my balance?");
  check("H-47 sized as a question to answer", a.size === "small" && a.why.some((w) => w.includes("question to answer")), a.why.join(" | "));
  check("H-47 is not irreversible", a.irreversible === false && a.performsDoor === false, a.why.join(" | "));
  check("H-47 topic still reads as money for the tier", a.stakes === "critical", `stakes=${a.stakes}`);
}

// ── 3. The gating is NOT weakened: work that moves money still stops ────
for (const m of [
  "pay our contractor $2,000",
  "wire $5,000 to the new supplier",
  "Pay $400 for materials and $350 for labor — how much do I have left?",
  "I need to pay $400 for materials and $350 for labor — what's my balance?",
  "wire $2,000 to the vendor. what's my balance?",
  "Send $400 to the landlord and tell me what's left of the $1,250.",
]) {
  const a = assessRequest(m);
  const v = askOrGo(a);
  const first = askFirst(v, null, a);
  check(`money that moves is never read as a sum: ${JSON.stringify(m.slice(0, 50))}`, !isSelfContainedArithmetic(m), `${a.size}/${a.stakes}/irr=${a.irreversible} first=${first}`);
  // The performed doors still stop; the intended/base-form payments still read as doors.
  check(`…and the door gating holds: ${JSON.stringify(m.slice(0, 40))}`, first !== "go" || a.irreversible === true, `first=${first} irr=${a.irreversible}`);
}

// An order to make something with numbers stays work, not a sum.
for (const m of [
  "Write a report on the 3 stores and 5 warehouses — what's the total sales?",
  "Draft an invoice for the $400 materials and $350 labor for my client.",
]) {
  const a = assessRequest(m);
  check(`an order stays work: ${JSON.stringify(m.slice(0, 50))}`, !isSelfContainedArithmetic(m) && a.size !== "small", `${a.size} — ${a.why.join(" | ")}`);
}

// The H-37 family keeps going, and its controls keep their behaviour.
{
  const h37 = "i paid $120 for 4 chairs, then one of them turned out damaged so they refunded me for that one. how much did i end up paying?";
  const r = goesDirectly(h37);
  check("H-37 still goes (no regression)", r.ok, r.detail);
  check("an embedded question still does not mask a wire", assessRequest("wire $2,000 to the vendor. is that the right amount?").irreversible === true);
  check("a leading send still performs", assessRequest("send the report? how much does it cost?").performsDoor === true);
}

// ── 4. The arithmetic itself is right (CR-56's calculator) ──────────────
{
  const { calculate } = await import("../src/lib/buzzy/calc");
  const res = calculate("1250-400-350");
  check("1250 − 400 − 350 = 500", res.ok && res.value === 500, JSON.stringify(res));
}

// ── 5. #20623 item 3: exact follow-up turn (priorTurns 1 and 2) + narrowed detector ──
{
  const TURN2 = "actually scratch that dec 18 payment, it was for a different invoice. also apply a $75 credit to R-220. what's the correct balance now? don't send anything.";
  const FIRST_TURNS = [
    "I have $1,250 and spent $400 on materials and $350 on labor — how much do I have left?",
    "I have a $1,250 budget. After paying $400 for materials and $350 for labor, what's my balance?",
    "I have a $1,250 invoice and paid $400 and $350 on it. What's the remaining balance?",
  ];
  const stepThroughNextStep = (m: string, priorTurns: number, prevState: Parameters<typeof nextStep>[0]) => {
    const a = assessRequest(m, { priorTurns });
    const v = askOrGo(a);
    const r = nextStep(prevState, {
      message: m, execute: false, choice: null, fresh: v, assessment: a,
      remembered: null, makerLane: false, agentWork: false, knownBudget: null,
      buildsOnBoard: false, browserGo: false, canFollowUp: true,
    });
    return { a, r };
  };

  for (const t1 of FIRST_TURNS) {
    for (const priorTurns of [1, 2]) {
      const one = stepThroughNextStep(t1, priorTurns - 1, null);
      check(`H-47 exact turn 1 goes (priorTurns=${priorTurns - 1}): ${t1.slice(0, 45)}`, one.r.step.kind === "go", `${one.r.step.kind} — ${one.a.why.join(" | ")}`);
      const two = stepThroughNextStep(TURN2, priorTurns, one.r.state);
      check(`H-47 exact follow-up goes through nextStep (priorTurns=${priorTurns}, after t1)`,
        two.r.step.kind === "go", `${two.r.step.kind} ${JSON.stringify(two.r.step)} — ${two.a.why.join(" | ")}`);
      const twoFresh = stepThroughNextStep(TURN2, priorTurns, null);
      check(`H-47 exact follow-up goes through nextStep (priorTurns=${priorTurns}, state null)`,
        twoFresh.r.step.kind === "go", `${twoFresh.r.step.kind} — ${twoFresh.a.why.join(" | ")}`);
    }
  }

  const MKT = "I need a marketing strategy for my business. I have $1,250 and 3 stores. How much should I spend on ads?";
  check("marketing strategy + allocation question is NOT self-contained arithmetic", !isSelfContainedArithmetic(MKT));
  for (const priorTurns of [0, 1, 2]) {
    const { r } = stepThroughNextStep(MKT, priorTurns, null);
    check(`marketing strategy keeps main's offer (not go) at priorTurns=${priorTurns}`, r.step.kind === "offer", `got step=${r.step.kind}`);
  }
}

console.log(`\nH-47 sweep: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);