/**
 * QA bug 2 (room 17049, review fixes 17066) — deterministic capture of
 * interview answers.
 *
 * what_happened lost 4 of 5 in QA because the only path from an answer to a
 * stored value was the model extractor, and a paraphrase of a dated,
 * sequence-heavy answer fails the discoveryTokensOwned gate. captureInterviewAnswer
 * is the structural fix: the interview asks in order and tracks what it has,
 * so the first question with no value is the one being answered, and the
 * owner's own words go straight into that slot.
 *
 * Review 17066 added three structural rules, pinned here:
 *  - item 1 (wrong slot): the asked slot is decided from the PRE-TURN state.
 *    Capture runs after the extractor merged, so "first empty" over the merged
 *    state names the NEXT slot, not the one asked — the what_happened answer
 *    landed in parties. The fill re-checks the slot is still empty.
 *  - item 2 (non-answers): questions back, skips, corrections and small talk
 *    are not answers and are never stored verbatim (isNonAnswer).
 *  - item 4 (provenance): the "owner said this" mark is NOT persisted. The
 *    value it marks lands in data.discovery; the tag lives for the turn only,
 *    because the repair path treats a persisted discovery_form tag as owner
 *    evidence on later turns (BRIEF 2) — a date stated on an earlier turn then
 *    survived the strip on a later draft turn (BRIEF2 probe, red first).
 *
 * run: npx tsx scripts/test-interview-capture.ts
 */
import { readFileSync } from "node:fs";
import { captureInterviewAnswer, isNonAnswer, pickAskedDiscoveryId } from "../src/lib/buzzy/interviewCapture";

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
//    The extractor filled NOTHING this turn, so the slot is still empty.
const ownerAnswer =
  "On the 3rd of November the water heater leaked, the shutoff valve failed and water ran into the hallway for two days before the tenant noticed.";
const onFile = { complaint_text: "The customer says the unit leaked." };
const r1 = captureInterviewAnswer(COMPLAINT, onFile, { ...onFile }, ownerAnswer, ON);
check("bug-2 replay: the asked slot is what_happened", r1.askedId === "what_happened", JSON.stringify(r1));
check("bug-2 replay: the value is the owner's raw turn, verbatim", r1.value === ownerAnswer, String(r1.value));

// 2. Review item 1 (17066): the extractor filled what_happened THIS TURN.
//    Pre-fix, capture saw the merged state, asked nothing of what_happened and
//    stored the answer in parties. The asked slot is still what_happened (the
//    pre-turn state decides it), but the extractor's value stands — the raw
//    words go nowhere instead of into the next empty slot.
const r2 = captureInterviewAnswer(
  COMPLAINT,
  onFile,
  { ...onFile, what_happened: "Water heater leaked Nov 3; shutoff valve failed; water ran two days." },
  ownerAnswer,
  ON,
);
check(
  "wrong slot: the asked slot is still what_happened, never parties",
  r2.askedId === "what_happened",
  JSON.stringify(r2),
);
check("wrong slot: the extractor's fill stands, nothing is captured", r2.value === null, JSON.stringify(r2));

// 3. Review item 2 (17066): non-answers are skipped, word for word or not.
check("non-answer: a question back is not an answer", isNonAnswer("What do you mean by what happened?"));
check("non-answer: a skip is not an answer", isNonAnswer("skip") && isNonAnswer("I don't know yet.") && isNonAnswer("nothing to add"));
check("non-answer: a correction of an earlier answer is not a new answer", isNonAnswer("Actually, it was Tuesday, not Wednesday."));
check("non-answer: small talk is not an answer", isNonAnswer("hey") && isNonAnswer("thanks!"));
check("non-answer: the vague opener that starts a journey is not an answer (#764 probe)", isNonAnswer("Hi, I'd like a research brief please.") && isNonAnswer("I want a proposal for the Smith job.") && isNonAnswer("Do you mean the timeline"));
check("non-answer: a real answer is not flagged", !isNonAnswer(ownerAnswer) && !isNonAnswer("The tenant and the landlord."));
check("non-answer: the probe's declarative answers are never touched", !isNonAnswer("It's about SKYX ceiling-fixture safety.") && !isNonAnswer("Our install team will read it before a fit-out.") && !isNonAnswer("One screen is enough."));
const r3 = captureInterviewAnswer(COMPLAINT, onFile, { ...onFile }, "What do you mean by what happened?", ON);
check("non-answer: the turn handler captures nothing for a question back", r3.askedId === null && r3.value === null, JSON.stringify(r3));
const r3b = captureInterviewAnswer(COMPLAINT, onFile, { ...onFile }, "skip", ON);
check(
  "skip: no value stored, but the asked slot is consumed (17095 item 3)",
  r3b.askedId === "what_happened" && r3b.value === null && r3b.skipped === true,
  JSON.stringify(r3b),
);

// 4. In-order: nothing on file → the first question is the one asked.
check("order: first pending question is asked", pickAskedDiscoveryId(COMPLAINT, {}) === "complaint_text");

// 5. Partially answered → the next empty slot, not the first ever.
check("order: skips answered slots", pickAskedDiscoveryId(COMPLAINT, { complaint_text: "x", what_happened: "y" }) === "parties");

// 6. All five answered → nothing to capture.
check(
  "complete: no asked slot",
  pickAskedDiscoveryId(COMPLAINT, { complaint_text: "a", what_happened: "b", parties: "c", policy_authority: "d", desired_outcome: "e" }) === null,
);

// 7. An empty-string slot counts as unanswered (a skip is not an answer).
check("empty value is unanswered", pickAskedDiscoveryId(COMPLAINT, { complaint_text: "  " }) === "complaint_text");

// 8. Guards: an inactive interview or a non-answer turn captures nothing.
check(
  "guard: inactive interview captures nothing",
  captureInterviewAnswer(COMPLAINT, {}, {}, ownerAnswer, { interviewActive: false, answerTurn: true }).askedId === null,
);
check(
  "guard: non-answer turn captures nothing",
  captureInterviewAnswer(COMPLAINT, {}, {}, ownerAnswer, { interviewActive: true, answerTurn: false }).askedId === null,
);

// 9. No discovery questions → nothing to capture.
check("no questions: nothing captured", captureInterviewAnswer([], {}, {}, ownerAnswer, ON).askedId === null);

// 10. The raw turn is trimmed and capped at the extraction path's 300 chars.
const long = "x".repeat(400);
const r10 = captureInterviewAnswer(COMPLAINT, {}, {}, `  ${long}  `, ON);
check("cap: value trimmed and capped at 300", r10.value === long.slice(0, 300), `len=${r10.value?.length}`);

// 11. A blank turn is not an answer.
check("blank turn: nothing captured", captureInterviewAnswer(COMPLAINT, {}, {}, "   ", ON).askedId === null);

// 12. The full interview: five answers in order, five slots filled, 4-of-5 gone.
const answers = ["The customer says the unit leaked.", ownerAnswer, "The tenant and the landlord.", "The lease, clause 12.", "A replacement unit."];
const filled: Record<string, string> = {};
let complete = true;
for (const a of answers) {
  const r = captureInterviewAnswer(COMPLAINT, filled, filled, a, ON);
  if (!r.askedId || !r.value) {
    complete = false;
    break;
  }
  filled[r.askedId] = r.value;
}
check("full interview: all five slots filled in order", complete && Object.keys(filled).length === 5, JSON.stringify(filled));

// 13. Wiring: the turn handler captures from the PRE-TURN snapshot, persists
//     the VALUE, and keeps the owner-stated tag in memory for this turn only
//     (review 17066 — persisting the tag is the BRIEF2 stored-date trap).
check("wiring: captureInterviewAnswer is called", src.includes("captureInterviewAnswer("));
check("wiring: the asked slot is decided from the pre-merge snapshot", /captureInterviewAnswer\(\s*journeyDiscovery,\s*preTurnDiscovery,\s*discoveryValues,/.test(src));
check("wiring: the pre-merge snapshot exists", /const preTurnDiscovery/.test(src));
check("wiring: the captured answer is persisted", /captureInterviewAnswer[\s\S]{0,900}persistJourneyData\(\)/.test(src));
check("wiring: the captured id is owner-stated (jobDiscoveryForm)", /jobDiscoveryForm\.add\(capture\.askedId\)/.test(src));
check("wiring: the owner-stated mark is NOT persisted (BRIEF2 stored-date trap)", !/discovery_form\s*=\s*\[\.\.\.jobDiscoveryForm\]/.test(src) && !/payload\.discovery_form/.test(src));
check("wiring: the capture gate includes the complaint journey", /journeyInterviewOn[\s\S]{0,300}complaintJob/.test(src));

// 14. Review item 3 (17066): the interview asks ONE question per turn, so the
//     first empty slot is unambiguous. "one or two at a time" is gone.
check("one-at-a-time: no journey prompt asks two questions at once", !src.includes("one or two at a time"));
check("one-at-a-time: the journey prompts say one at a time", src.includes("one at a time"));

// 15. Review 17095 item 1: the guard was rejecting REAL answers. Each of these
//     is the owner answering the slot the interview asked; the raw words must
//     land, not be swallowed by the request/correction/skip/small-talk guards.
const REAL_ANSWERS_17095 = [
  "I want to keep the customer",
  "I'd like to close it cleanly",
  "I need a refund and an apology",
  "No, the roof leaked as well",
  "Yes",
  "No",
  "None",
  "Who did it was the plumber",
  "When did it happen: Nov 3",
  "Produce a clean sheet",
];
for (const a of REAL_ANSWERS_17095) {
  check(`17095 item 1: a real answer is not flagged — ${JSON.stringify(a)}`, !isNonAnswer(a), "isNonAnswer rejected it");
  const r = captureInterviewAnswer(COMPLAINT, onFile, { ...onFile }, a, ON);
  check(
    `17095 item 1: captured verbatim into the asked slot — ${JSON.stringify(a)}`,
    r.askedId === "what_happened" && r.value === a && r.skipped === undefined,
    JSON.stringify(r),
  );
}

// 16. Review 17095 item 2: question-backs without a "?", corrections and
//     off-topic small talk were still stored. They must be caught.
const NON_ANSWERS_17095 = [
  "Which one",
  "Huh",
  "I don't understand",
  "Sorry, I meant the tenant only",
  "hello there",
];
for (const n of NON_ANSWERS_17095) {
  check(`17095 item 2: a non-answer is caught — ${JSON.stringify(n)}`, isNonAnswer(n), "isNonAnswer missed it");
  const r = captureInterviewAnswer(COMPLAINT, onFile, { ...onFile }, n, ON);
  check(`17095 item 2: nothing captured for it — ${JSON.stringify(n)}`, r.askedId === null && r.value === null, JSON.stringify(r));
}

// 17. Review 17095 item 3: a skip CONSUMES the asked slot. After "skip" on
//     what_happened, the next turn's parties answer lands in parties — not in
//     the skipped what_happened (the 17095 repro).
{
  const onFile2 = { complaint_text: "The customer says the unit leaked." };
  const skip = captureInterviewAnswer(COMPLAINT, onFile2, { ...onFile2 }, "skip", ON);
  const afterSkip = new Set([skip.askedId ?? ""]);
  check("17095 item 3: the skip consumes what_happened", skip.askedId === "what_happened" && skip.skipped === true, JSON.stringify(skip));
  check("17095 item 3: the picker moves past the skipped slot to parties", pickAskedDiscoveryId(COMPLAINT, onFile2, afterSkip) === "parties", pickAskedDiscoveryId(COMPLAINT, onFile2, afterSkip) ?? "null");
  const next = captureInterviewAnswer(COMPLAINT, onFile2, { ...onFile2 }, "The tenant and our building manager.", ON, afterSkip);
  check(
    "17095 item 3: the next answer lands in parties, never the skipped what_happened",
    next.askedId === "parties" && next.value === "The tenant and our building manager.",
    JSON.stringify(next),
  );
}

// 18. Review 17095 wiring: the skipped-slot set is loaded, snapshotted pre-turn,
//     passed to capture, consumed on a skip, and persisted as ids only.
check("wiring: the skipped set is declared", /const jobDiscoverySkipped = new Set<string>\(\)/.test(src));
check("wiring: discovery_skipped is read on load", /data\.discovery_skipped/.test(src) && /jobDiscoverySkipped\.add/.test(src));
check("wiring: the pre-turn skipped snapshot exists", /const preTurnSkipped = new Set\(jobDiscoverySkipped\)/.test(src));
check("wiring: capture is passed the pre-turn skipped set", /preTurnSkipped,\n\s*\);/.test(src));
check("wiring: a skip consumes the slot", /capture\.skipped && capture\.askedId/.test(src) && /jobDiscoverySkipped\.add\(capture\.askedId\)/.test(src));
check("wiring: discovery_skipped is persisted", /const patch(?:: [^=]+)? = \{ discovery, statements, discovery_skipped \}/.test(src) && /JSON\.stringify\(patch\)/.test(src));

// 19. Review 17102 item 2 (regression at 1be49be7): narrowing the request
//     guard to the you/we question-backs let clarifications through again —
//     each of these was STORED word for word on the server path (the first
//     five, in the next empty slot) or still stored at unit level. The guard
//     must catch a wh + auxiliary question back whose rest adds no answer
//     content, and the short clarification phrases — WITHOUT eating the
//     item-1 answers pinned in section 15 ("Who did it was the plumber",
//     "When did it happen: Nov 3" are re-checked there by the same run).
const NON_ANSWERS_17102 = [
  // server-path probes (17102): stored in complaint_text / what_happened /
  // parties / policy_authority / desired_outcome on the review build
  "what does that mean",
  "Who is involved",
  "What happened",
  "Come again",
  "Sorry what",
  // unit-level probes (17102)
  "Tell me what you mean",
  "Meaning what",
  "how so",
  "and then what",
  "wdym",
  "sorry, can you repeat that",
  // same family, capitalised — pins the case-insensitive apology strip
  "Sorry, can you repeat that",
  "repeat the question",
  "not sure what you mean",
];
for (const n of NON_ANSWERS_17102) {
  check(`17102 item 2: a non-answer is caught — ${JSON.stringify(n)}`, isNonAnswer(n), "isNonAnswer missed it");
  const r = captureInterviewAnswer(COMPLAINT, onFile, { ...onFile }, n, ON);
  check(`17102 item 2: nothing captured for it — ${JSON.stringify(n)}`, r.askedId === null && r.value === null, JSON.stringify(r));
}

// 20. Review 17102: the fix must not bring back the item-1 rejections. The
//     wh + auxiliary shapes that ARE answers — a cleft naming the actor
//     ("Who did it was the plumber") and a dated frame ("When did it happen:
//     Nov 3") — are pinned here again so the question-back rule cannot eat
//     them. Same strings as section 15; re-asserted because section 19's
//     guard is the one that could break them.
for (const a of ["Who did it was the plumber", "When did it happen: Nov 3", "No, the roof leaked as well", "I want to keep the customer", "I need a refund and an apology", "What happened next was the tenant called", "and then what happened was the tenant left"]) {
  check(`17102: a real answer survives the question-back rule — ${JSON.stringify(a)}`, !isNonAnswer(a), "isNonAnswer rejected it");
}

// 21. Review 17120 (c82c168b): the clarification legs matched on a PREFIX and
//     ate real answers that were stored at 1be49be7. buzzygrok's server-path
//     probes — all six must survive.
for (const a of [
  "Repeat customers",
  "How so ever the tenant acted, we refunded them",
  "How so many complaints piled up is unclear",
  "Come again customers are our best",
  "Tell me what happened is not what I said; the tenant told me",
  "How come the refund never arrived is unclear",
]) {
  check(`17120: a real answer survives the clarification legs — ${JSON.stringify(a)}`, !isNonAnswer(a), "isNonAnswer rejected it");
}

// 22. Review 17120 smaller list: still stored at c82c168b. The legs are
//     whole-turn shapes, so catching these eats nothing else.
const NON_ANSWERS_17120 = [
  "sorry",
  "pardon",
  "Who all is involved",
  "what's going on",
  "which one is it",
  "please repeat",
];
for (const n of NON_ANSWERS_17120) {
  check(`17120: a non-answer is caught — ${JSON.stringify(n)}`, isNonAnswer(n), "isNonAnswer missed it");
  const r = captureInterviewAnswer(COMPLAINT, onFile, { ...onFile }, n, ON);
  check(`17120: nothing captured for it — ${JSON.stringify(n)}`, r.askedId === null && r.value === null, JSON.stringify(r));
}

console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exit(failures ? 1 : 0);