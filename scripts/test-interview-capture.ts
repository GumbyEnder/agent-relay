/**
 * QA bug 2 (room 17049) — deterministic capture of interview answers.
 *
 * what_happened lost 4 of 5 in QA because the only path from an answer to a
 * stored value was the model extractor, and a paraphrase of a dated,
 * sequence-heavy answer fails the discoveryTokensOwned gate. captureInterviewAnswer
 * is the structural fix: the interview asks in order and tracks what it has,
 * so the first question with no value is the one being answered, and the
 * owner's own words go straight into that slot. These checks pin the shape:
 * in-order asking, no overwrite of what the extractor already captured, the
 * answer guards, the trim/cap, and the server.ts wiring (persist + form-set
 * provenance + the complaint journey in the gate).
 *
 * run: npx tsx scripts/test-interview-capture.ts
 */
import { readFileSync } from "node:fs";
import { captureInterviewAnswer, pickAskedDiscoveryId } from "../src/lib/buzzy/interviewCapture";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const COMPLAINT = [
  { id: "complaint_text" },
  { id: "what_happened" },
  { id: "parties" },
  { id: "policy_authority" },
  { id: "desired_outcome" },
];
const ON = { interviewActive: true, answerTurn: true };
const src = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");

// 1. QA replay (17049): complaint_text is on file, the owner's dated
//    what_happened answer is the live turn — the raw words must land verbatim.
const ownerAnswer =
  "On the 3rd of November the water heater leaked, the shutoff valve failed and water ran into the hallway for two days before the tenant noticed.";
const r1 = captureInterviewAnswer(COMPLAINT, { complaint_text: "The customer says the unit leaked." }, ownerAnswer, ON);
check("bug-2 replay: the asked slot is what_happened", r1.askedId === "what_happened", JSON.stringify(r1));
check("bug-2 replay: the value is the owner's raw turn, verbatim", r1.value === ownerAnswer, String(r1.value));

// 2. In-order: nothing on file → the first question is the one asked.
check("order: first pending question is asked", pickAskedDiscoveryId(COMPLAINT, {}) === "complaint_text");

// 3. Partially answered → the next empty slot, not the first ever.
check("order: skips answered slots", pickAskedDiscoveryId(COMPLAINT, { complaint_text: "x", what_happened: "y" }) === "parties");

// 4. All five answered → nothing to capture.
check(
  "complete: no asked slot",
  pickAskedDiscoveryId(COMPLAINT, { complaint_text: "a", what_happened: "b", parties: "c", policy_authority: "d", desired_outcome: "e" }) === null,
);

// 5. A slot the extractor already captured this turn is skipped — capture
//    only fills what was missed, never overwrites a gated pass.
check(
  "extractor hit stands: next empty slot is asked",
  pickAskedDiscoveryId(COMPLAINT, { complaint_text: "a", what_happened: "extractor paraphrase" }) === "parties",
);

// 6. An empty-string slot counts as unanswered (a skip is not an answer).
check("empty value is unanswered", pickAskedDiscoveryId(COMPLAINT, { complaint_text: "  " }) === "complaint_text");

// 7. Guards: an inactive interview or a non-answer turn captures nothing.
check(
  "guard: inactive interview captures nothing",
  captureInterviewAnswer(COMPLAINT, {}, ownerAnswer, { interviewActive: false, answerTurn: true }).askedId === null,
);
check(
  "guard: non-answer turn captures nothing",
  captureInterviewAnswer(COMPLAINT, {}, ownerAnswer, { interviewActive: true, answerTurn: false }).askedId === null,
);

// 8. No discovery questions → nothing to capture.
check("no questions: nothing captured", captureInterviewAnswer([], {}, ownerAnswer, ON).askedId === null);

// 9. The raw turn is trimmed and capped at the extraction path's 300 chars.
const long = "x".repeat(400);
const r9 = captureInterviewAnswer(COMPLAINT, {}, `  ${long}  `, ON);
check("cap: value trimmed and capped at 300", r9.value === long.slice(0, 300), `len=${r9.value?.length}`);

// 10. A blank turn is not an answer.
check("blank turn: nothing captured", captureInterviewAnswer(COMPLAINT, {}, "   ", ON).askedId === null);

// 11. The full interview: five answers in order, five slots filled, 4-of-5 gone.
const answers = ["The customer says the unit leaked.", ownerAnswer, "The tenant and the landlord.", "The lease, clause 12.", "A replacement unit."];
const filled: Record<string, string> = {};
let complete = true;
for (const a of answers) {
  const r = captureInterviewAnswer(COMPLAINT, filled, a, ON);
  if (!r.askedId || !r.value) {
    complete = false;
    break;
  }
  filled[r.askedId] = r.value;
}
check("full interview: all five slots filled in order", complete && Object.keys(filled).length === 5, JSON.stringify(filled));

// 12. Wiring: the turn handler captures, persists, and records owner provenance.
check("wiring: captureInterviewAnswer is called", src.includes("captureInterviewAnswer("));
check("wiring: the captured answer is persisted", /captureInterviewAnswer[\s\S]{0,900}persistJourneyData\(\)/.test(src));
check("wiring: the captured id is owner-stated (jobDiscoveryForm)", /jobDiscoveryForm\.add\(capture\.askedId\)/.test(src));
check("wiring: the capture gate includes the complaint journey", /journeyInterviewOn[\s\S]{0,300}complaintJob/.test(src));

console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);