/**
 * CR-85 follow-up (QA live run on c7e9febd, room 17850) — the complaint
 * draft never carries a current-date line the owner never gave.
 *
 * The defect: the prompt says TODAY IS <date> so the model can tell a
 * superseded price from the current one; the complaint draft turned that
 * into a timeline entry — "December 21, 2026: Current date; draft response
 * prepared..." — a date the user never gave, which the follow-through card
 * then hung "Send the draft response to the customer" by.
 *
 * Pinned here:
 *   - stripInventedCurrentDate removes a line stating TODAY'S date unless
 *     the owner gave that date, in every date form datesIn recognises;
 *   - the strip is narrow: a future date the owner did not give stays (the
 *     Dates traced warning is the backstop for everything but today);
 *   - a strip that would empty the document is refused;
 *   - after the strip, Dates traced has nothing left to warn about;
 *   - the artifact rule tells the model the draft never dates itself.
 *
 * Run: npx tsx scripts/test-complaint-current-date.ts
 */
import {
  stripInventedCurrentDate,
  datesSourcedCheck,
  COMPLAINT_RULE,
} from "../src/lib/buzzy/complaintResolution";

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const TODAY = new Date("2026-12-21T15:00:00Z");
const OWNER = "My printer was delivered broken on Dec 2. I want a replacement.";

console.log("the current-date line the owner never gave is removed:");
{
  const draft = [
    "Facts",
    "December 2, 2026: The printer was delivered in a broken state with an open box.",
    "December 21, 2026: Current date; draft response prepared.",
    "Next step",
    "Send the draft response to the customer.",
  ].join("\n");
  const r = stripInventedCurrentDate(draft, OWNER, TODAY);
  check("the current-date line is stripped", r.stripped.length === 1 && r.stripped[0].includes("Current date"), JSON.stringify(r.stripped));
  check("the owner's own dated line survives", r.text.includes("December 2, 2026: The printer was delivered"));
  check("the future step survives", r.text.includes("Send the draft response to the customer."));
  check("exactly one line went", r.text.split("\n").length === draft.split("\n").length - 1, `${r.text.split("\n").length} vs ${draft.split("\n").length}`);
}

console.log("a date the owner gave is never stripped:");
{
  const owner = "The unit arrived December 21, 2026 and nothing works.";
  const draft = "December 21, 2026: The unit arrived broken.";
  const r = stripInventedCurrentDate(draft, owner, TODAY);
  check("the owner's date keeps the line", r.text === draft && r.stripped.length === 0, JSON.stringify(r.stripped));
}

console.log("every date form datesIn recognises, and the narrow scope:");
{
  // Each probe carries a second line: a strip that would empty the document
  // is refused (pinned below), and a one-line document would trip that guard.
  const r1 = stripInventedCurrentDate("Reply by 2026-12-21.\nSend the draft response to the customer.", OWNER, TODAY);
  check("the ISO form of today is stripped", r1.stripped.length === 1 && r1.text.includes("Send the draft response"), JSON.stringify(r1.stripped));
  const r2 = stripInventedCurrentDate("See you on December 21st.\nSend the draft response to the customer.", OWNER, TODAY);
  check("the ordinal named form is stripped", r2.stripped.length === 1 && r2.text.includes("Send the draft response"), JSON.stringify(r2.stripped));
  const r3 = stripInventedCurrentDate("21 December 2026 was the delivery.\nSend the draft response to the customer.", OWNER, TODAY);
  check("the day-first form is stripped", r3.stripped.length === 1 && r3.text.includes("Send the draft response"), JSON.stringify(r3.stripped));
  const r4 = stripInventedCurrentDate("Follow up on December 22, 2026.", OWNER, TODAY);
  check("a future date the owner did not give stays (Dates traced warns)", r4.text === "Follow up on December 22, 2026." && r4.stripped.length === 0, JSON.stringify(r4));
  const r5 = stripInventedCurrentDate("The report is due on Monday.", OWNER, TODAY);
  check("a line with no date is never touched", r5.text === "The report is due on Monday." && r5.stripped.length === 0);
}

console.log("a strip that would empty the document is refused:");
{
  const only = "December 21, 2026: Current date; draft response prepared.";
  const r = stripInventedCurrentDate(only, OWNER, TODAY);
  check("the text is left for the Dates traced warning", r.text === only && r.stripped.length === 0, JSON.stringify(r));
}

console.log("after the strip, Dates traced has nothing to warn about:");
{
  const draft = [
    "December 2, 2026: The printer was delivered in a broken state.",
    "December 21, 2026: Current date; draft response prepared.",
  ].join("\n");
  const r = stripInventedCurrentDate(draft, OWNER, TODAY);
  const traced = datesSourcedCheck(r.text, OWNER);
  check("the only remaining date traces to the owner", traced.verdict === "verified", JSON.stringify(traced));
}

console.log("the rule tells the model the draft never dates itself:");
{
  check("the artifact rule names the current-date failure", COMPLAINT_RULE.includes("never dates itself") && COMPLAINT_RULE.includes("current-date line"));
}

if (failures) {
  console.error(`\n${failures} FAILURE(S)`);
  process.exit(1);
}
console.log("\ncomplaint current-date strip: all checks passed");