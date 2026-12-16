// CR-55: a complete request does the work instead of offering questions.
//
// QA asked for a finished piece of work and got the quick choice instead:
//   "Draft a polite payment reminder to a customer 30 days late on invoice 1042
//    for 380 dollars."  →  "a few questions before I start, or just go for it?"
// Nothing was left to ask: the reference (invoice 1042), the amount (380) and
// the lateness (30 days) are the three facts an interview would dig out, yet the
// equation stopped at 0.128 × 4 min × 10 (critical, money) = 5.12 > 3.
//
// The fix is in the assessment (askOrGo.namesTheFactsAnInterviewAsks), so this
// test asserts the DECISION — go, and a size that opens the draft gate — not a
// model's prose. The draft itself is server.ts's goMakesSomething.
//
//   usage: npx tsx scripts/test-sweep-cr55-complete-ask.ts
import { assessRequest, askOrGo, askFirst, namesTheFactsAnInterviewAsks } from "../src/lib/buzzy/askOrGo";
import { nextStep } from "../src/lib/buzzy/oneMode";

let failed = 0;
let passed = 0;
const check = (name: string, ok: boolean, detail?: string) => {
  if (ok) { passed++; console.log("ok   ", name); }
  else { failed++; console.log("FAIL ", name, detail ? "— " + detail : ""); }
};

const QA = "Draft a polite payment reminder to a customer 30 days late on invoice 1042 for 380 dollars.";

// ── The three facts ───────────────────────────────────────────────────────
{
  check("the QA sentence names the facts an interview asks for", namesTheFactsAnInterviewAsks(QA));
  check("money + time alone is not enough", !namesTheFactsAnInterviewAsks("Draft a reminder about $380, 30 days late."));
  check("a reference + time, no amount, is not enough", !namesTheFactsAnInterviewAsks("Draft a reminder for invoice 1042, 30 days late."));
  check("a reference + amount, no time, is not enough", !namesTheFactsAnInterviewAsks("Draft a reminder for invoice 1042 for 380 dollars."));
  check("another shape works: order #88, 45 dollars, by Friday", namesTheFactsAnInterviewAsks("Write to the customer about order #88 for 45 dollars by Friday."));
}

// ── The decision on the QA sentence ──────────────────────────────────────
{
  const a = assessRequest(QA, {});
  const verdict = askOrGo(a);
  const first = askFirst(verdict, null, a);
  console.log(`  QA assessment: ${verdict.why}`);
  console.log(`  why: ${a.why.join(" | ")}`);
  check("the QA sentence goes ahead", first === "go", first);
  check("its size still opens the draft gate (medium, not small)", a.size === "medium", a.size);
  check("the reason is written down", a.why.some((w) => /names the facts/.test(w)), a.why.join(" | "));

  const step = nextStep(null, { message: QA, fresh: verdict, assessment: a, canFollowUp: true });
  check("the first turn does the work, it does not offer the choice", step.step.kind === "go", JSON.stringify(step.step));
}

// ── Nothing else moved: an open request still asks ───────────────────────
{
  const open = "Draft a payment reminder to a customer who is late on an invoice.";
  const a = assessRequest(open, {});
  const first = askFirst(askOrGo(a), null, a);
  check("an open-ended reminder still offers the choice", first === "offer", first);
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
