/**
 * Brief 1 (room 16257, conditions 1–4): a memory-only save never becomes
 * Library work. The live bug (room 16251, reproduced 3/3): "I told you during
 * this session" inside a fact matches the "i told you" arm of
 * isExecuteCommand, isDraftRequest inherits it, and the acknowledgement
 * became a Library draft — job row, doc_ banner, ?job redirect
 * (job_mxnhy01e / job_mxni647j / job_mxni6ozg).
 *
 * Pins the shipped code, not a copy: the three exception regexes are SLICED
 * out of server.ts and built into live RegExps, so the behavior checks judge
 * the code that ships. The clear/guard wiring is pinned as source shape the
 * same way test-remember-fact pins its executors; signed-in live QA proves
 * the behaviour end to end.
 *
 * run: npx tsx scripts/test-memory-only-turn.ts
 */
import { readFileSync } from "node:fs";
import { isDraftRequest, isExecuteCommand } from "../src/lib/buzzy/intent";
import { extractRememberedFact } from "../src/lib/buzzy/remember";
import { nextStep, isGoReply, type OneModeState, type StepInput } from "../src/lib/buzzy/oneMode";

let failures = 0;
function ok(name: string, cond: unknown, detail = "") {
  const pass = Boolean(cond);
  console.log(`${pass ? "PASS" : "FAIL"}  ${name}${pass ? "" : "  — " + detail}`);
  if (!pass) failures++;
}

const serverSource = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");

/** Slice a `const NAME = /…/i;` literal out of server.ts into a live RegExp. */
function sliceRegex(name: string): RegExp | null {
  const m = serverSource.match(new RegExp(`const ${name} =\\s*\\n?\\s*(/[^\\n]+/i);`));
  if (!m) return null;
  return new RegExp(m[1].slice(1, -2), "i");
}

const DRAFT_NOUN_ASK = sliceRegex("DRAFT_NOUN_ASK");
const SONG_ASK = sliceRegex("SONG_ASK");
const DRAFT_IT_ASK = sliceRegex("DRAFT_IT_ASK");
ok("the three exception regexes exist in server.ts", DRAFT_NOUN_ASK && SONG_ASK && DRAFT_IT_ASK, "a literal went missing");

// ── The six repros/controls (room 16251, exact QA strings) ────────────────
// The three repros: the fact contains "I told you during this session", the
// isExecuteCommand arm fires (documented — that function stays untouched),
// but NONE of the three independent-deliverable arms may fire, so the turn
// stays memory-only and the clear closes the gate.
const REPROS = [
  "remember that my wife's birthday is June 3, I told you during this session, QA752-BDAY",
  "remember that my anniversary is June 3, I told you during this session, QA752R-B3",
  "remember that my wife's birthday is June 3, I told you during this session, QA752R-B2",
];
for (const msg of REPROS) {
  ok(`repro is a remember save: ${msg.slice(0, 40)}…`, Boolean(extractRememberedFact(msg)?.ok), "not a save attempt");
  ok(`repro still trips the isExecuteCommand arm (documented collision): ${msg.slice(0, 40)}…`, isExecuteCommand(msg), "arm changed");
  ok(`repro fires no independent-deliverable arm: ${msg.slice(0, 40)}…`,
    !DRAFT_NOUN_ASK?.test(msg) && !SONG_ASK?.test(msg) && !DRAFT_IT_ASK?.test(msg), "an arm fired");
  // 16272: the isDraftRequest arm is gated off by the same execute-command
  // match — the narration collision stays cleared, the gate stays closed.
  ok(`repro's isDraftRequest arm stays false (execute-command match): ${msg.slice(0, 40)}…`,
    !(isDraftRequest(msg) && !isExecuteCommand(msg)), "the new arm fired on the narration");
}
const CONTROLS = [
  "remember that my wife's birthday is June 3, QA752R-B1",
  "remember that the project we discussed in this chat is called QA752-Falcon",
  "remember that the budget I mentioned in this conversation is QA752-40k",
];
for (const msg of CONTROLS) {
  ok(`control is a remember save: ${msg.slice(0, 40)}…`, Boolean(extractRememberedFact(msg)?.ok), "not a save attempt");
  ok(`control opens no draft gate: ${msg.slice(0, 40)}…`, !isDraftRequest(msg), "isDraftRequest fired");
  ok(`control fires no independent-deliverable arm: ${msg.slice(0, 40)}…`,
    !DRAFT_NOUN_ASK?.test(msg) && !SONG_ASK?.test(msg) && !DRAFT_IT_ASK?.test(msg), "an arm fired");
}

// ── The compound control (condition 2): save AND deliver in one message ───
const COMPOUND = "remember that I'm vegetarian, and also draft me a payment reminder for invoice 1042";
ok("compound control is a remember save", Boolean(extractRememberedFact(COMPOUND)?.ok), "not a save attempt");
ok("compound control fires the draft-noun arm (gate stays open)", Boolean(DRAFT_NOUN_ASK?.test(COMPOUND)), "the arm missed the mid-clause ask");
ok("\"draft it\" fires its arm", Boolean(DRAFT_IT_ASK?.test("ok, draft it")), "draft-it arm missing");
ok("\"write it up\" fires its arm", Boolean(DRAFT_IT_ASK?.test("write it up please")), "write-it-up arm missing");
ok("a song ask fires the song arm", Boolean(SONG_ASK?.test("also make me a jingle about invoicing")), "song arm missing");
// A deliverable-noun word buried mid-clause inside a fact is NOT an ask.
ok("a verb buried mid-clause in a fact is not a deliverable ask",
  !DRAFT_NOUN_ASK?.test("remember that I plan to make a payment plan"), "the arm over-fired");
ok("\"just write\" stays outside the exception (conversation gesture, not an ask)",
  !DRAFT_IT_ASK?.test("just write when you can"), "over-fired");

// ── The 16272 gap: isDraftRequest arms the copies above do not cover ──────
// These three opened the gate on main and MUST keep opening it on this
// branch: isDraftRequest fires, and it is NOT an execute command, so the
// isDraftRequest-and-not-execute arm counts them as independent asks.
const GATE_OPEN = [
  "remember that my wife's birthday is June 3, go ahead and draft a card for her",
  "remember my dog is Rex, finalize the invoice",
  "remember that I'm vegetarian, whenever you're ready write the notice",
];
for (const msg of GATE_OPEN) {
  ok(`gate-open case is a remember save: ${msg.slice(0, 40)}…`, Boolean(extractRememberedFact(msg)?.ok), "not a save attempt");
  ok(`gate-open case fires isDraftRequest: ${msg.slice(0, 40)}…`, isDraftRequest(msg), "isDraftRequest missed it");
  ok(`gate-open case is not an execute command: ${msg.slice(0, 40)}…`, !isExecuteCommand(msg), "execute command fired");
}
ok("the isDraftRequest arm is in the shipped exception",
  /\(isDraftRequest\(message\) && !isExecuteCommand\(message\) && !goAheadGesture\);/.test(serverSource), "the arm went missing");


// ── The pressed-button case (condition 2): req.execute outranks the clear ──
ok("independentDeliverableAsk counts a pressed button",
  /const independentDeliverableAsk =\s*\n?\s*wantsLibraryFile \|\|\s*\n?\s*req\.execute === true \|\|/.test(serverSource), "req.execute missing from the exception");

// ── The go-ahead pin (condition 4): a draft conversation's "just go" is
// untouched by the clear — that turn carries no remember ask, so the clear's
// guard (memoryOnlySaveAsk) can never fire on it.
const GO = "just go, I already told you the details";
ok("\"just go, I already told you\" is still a go-ahead", isExecuteCommand(GO), "isExecuteCommand changed");
ok("\"just go, I already told you\" carries no remember ask", !extractRememberedFact(GO), "a save attempt appeared");
ok("the clear keys on a remember attempt, not on the go phrasing",
  /const memoryOnlySaveAsk = Boolean\(rememberAttempt\) && !independentDeliverableAsk;/.test(serverSource), "guard shape changed");

// ── The wiring (condition 1): the clear sits AFTER every re-arming ─────────
ok("the go block re-arms requestedDraft on a non-fresh go",
  /if \(goHow !== "fresh" && !wants3d && !wantsVideo\) requestedDraft = true;/.test(serverSource), "go re-arm changed");
ok("the C-04 written ask re-arms requestedDraft",
  /writtenAsk\s*\n\s*\)\s*\{\s*\n\s*requestedDraft = true;/.test(serverSource), "C-04 re-arm changed");
const goArmAt = serverSource.indexOf('if (goHow !== "fresh"');
const c04ArmAt = serverSource.indexOf("requestedDraft = true;\n  }", serverSource.indexOf("const writtenAsk"));
const clearAt = serverSource.indexOf('if (memoryOnlySaveAsk && !(step.kind === "go" && goHow !== "fresh")) requestedDraft = false;');
ok("the memory-only clear exists", clearAt >= 0, "clear missing");
ok("the clear excludes exactly a non-fresh go — never `goHow === \"fresh\"` alone (16326 condition)",
  /if \(memoryOnlySaveAsk && !\(step\.kind === "go" && goHow !== "fresh"\)\) requestedDraft = false;/.test(serverSource),
  "the clear's guard changed");
ok("goHow is the step's how on a go and \"fresh\" otherwise (a plain remember turn is never a non-fresh go)",
  /const goHow = step\.kind === "go" \? step\.how : "fresh";/.test(serverSource), "the goHow ternary changed");
ok("the clear sits AFTER the go re-arm", goArmAt >= 0 && clearAt > goArmAt, "clear before the go re-arm");
ok("the clear sits AFTER the C-04 re-arm", c04ArmAt >= 0 && clearAt > c04ArmAt, "clear before the C-04 re-arm");

// ── The belt (condition 3): the end-of-turn guard covers successful saves ──
ok("memorySaveTurn requires a successful save with no deliverable ask, no non-fresh go, and no artifact",
  /const memorySaveTurn =\s*\n\s+Boolean\(rememberedThisTurn\) &&\s*\n\s+!independentDeliverableAsk &&\s*\n\s+!\(step\.kind === "go" && goHow !== "fresh"\) &&\s*\n\s+renderedDocText === null &&\s*\n\s+renderedDocument === null &&\s*\n\s+!renderedInfographic &&\s*\n\s+!renderedAudio &&\s*\n\s+!renderedImage;/.test(serverSource), "guard shape changed");
ok("saveTurnNoDelivery combines refusals and memory-only saves",
  /const saveTurnNoDelivery = refusedSaveTurn \|\| memorySaveTurn;/.test(serverSource), "combined guard missing");

// ── 16325 (accepted 16326): remember save + go-ahead, one rule, two fixes ──
// The step facts are pinned against the REAL step machine (nextStep), not a
// copy: a pending one-mode state is the only thing that produces a non-fresh
// go (how skipped/ticket/budget), and a fresh chat turns every one of these
// save+go-ahead messages into at most a fresh go.

// A1 (defect 1, job_mxnptkq1): a save that rides a go-ahead answering
// PENDING work still delivers — the go block re-arms the gate, the clear's
// non-fresh-go exclusion (16326 condition) stands aside, the belt's too.
const pendingState = (stage: OneModeState["stage"]): OneModeState => ({
  stage,
  request: "draft a payment reminder for invoice 1042",
  stakes: "product",
  asked: [{ q: "Who is the reminder for?", suggested: "Acme" }],
  answers: [],
});
const stepInput = (message: string): StepInput => ({
  message,
  execute: false,
  choice: null,
  fresh: { ask: false, costOfMisreading: 0, costOfAsking: 3, why: "pin" },
  canFollowUp: true,
  knownBudget: null,
  assessment: { stakes: "product" },
});
const howOf = (s: { kind: string; how?: string }) => (s.kind === "go" ? s.how ?? "" : null);
const A1 = [
  "remember my budget is 40k. Just go for it",
  "remember my budget is 40k, go ahead",
  "remember my budget is 40k, that's enough",
];
for (const msg of A1) {
  ok(`A1 saves: ${msg}`, Boolean(extractRememberedFact(msg)?.ok), "not a save attempt");
  for (const stage of ["offered", "asking", "budget"] as const) {
    const step = nextStep(pendingState(stage), stepInput(msg)).step;
    const how = howOf(step as { kind: string; how?: string });
    ok(`A1 pending ${stage}: a NON-fresh go (clear + belt stand aside): ${msg}`,
      how !== null && how !== "fresh", `step was ${step.kind}${how ? `/${how}` : ""}`);
  }
}
// A1's "ok go": not an isGoReply on main (probed 2026-12-14) — from a pending
// BUDGET question it still goes non-fresh (how=budget) and delivers; from an
// offered stage it reads as more detail (a fresh go) and the turn stays
// memory-only, exactly as on main. Widening isGoReply would change NON-save
// turns, which the brief's no-regression clause forbids: out of scope, pinned
// at the budget stage and named here for the reviewer to see.
{
  const msg = "remember my budget is 40k, ok go";
  ok("A1 'ok go' still saves", Boolean(extractRememberedFact(msg)?.ok), "not a save attempt");
  ok("'ok go' is not a go reply (main's detector, unchanged in this PR)", !isGoReply(msg), "isGoReply changed");
  const step = nextStep(pendingState("budget"), stepInput(msg)).step;
  const how = howOf(step as { kind: string; how?: string });
  ok("A1 'ok go' from a pending budget question is a non-fresh go",
    how !== null && how !== "fresh", `step was ${step.kind}${how ? `/${how}` : ""}`);
}

// B1 (defect 2, job_mxnpdke7 / job_mxnpffdw): a bare go-ahead phrase on a
// FRESH save turn is a gesture — the save lands, no draft/job/doc/banner.
// The step is a fresh go at most, so the clear and the belt both fire.
const B1 = [
  "remember my dog is Rex, go ahead",
  "remember my dog is Rex, that's enough",
  "remember my dog is Rex, whenever you're ready",
  "remember my dog is Rex, just go for it",
];
for (const msg of B1) {
  ok(`B1 saves: ${msg}`, Boolean(extractRememberedFact(msg)?.ok), "not a save attempt");
  const step = nextStep(null, stepInput(msg)).step;
  const how = howOf(step as { kind: string; how?: string });
  ok(`B1 fresh chat: never a non-fresh go (clear + belt both fire): ${msg}`,
    how === null || how === "fresh", `step was ${step.kind}${how ? `/${how}` : ""}`);
}
// The gesture predicate: remember attempt + no draft on file + no work ask in
// the remainder (leading remember clause stripped). Present in the shipped
// code, and its regexes sliced out and judged.
ok("the gesture predicate keys on the save, the draft on file, and the remainder",
  /const goAheadGesture =\s*\n\s+Boolean\(rememberAttempt\) &&\s*\n\s+!hasExistingDraft &&\s*\n\s+!REMAINDER_WORK_ASK\.test\(message\.replace\(REMEMBER_CLAUSE_RE, ""\)\);/.test(serverSource),
  "gesture shape changed");
const REMEMBER_CLAUSE_RE = sliceRegex("REMEMBER_CLAUSE_RE");
const REMAINDER_WORK_ASK = sliceRegex("REMAINDER_WORK_ASK");
ok("the 16325 regexes exist in server.ts", Boolean(REMEMBER_CLAUSE_RE && REMAINDER_WORK_ASK), "a literal went missing");
for (const msg of B1) {
  ok(`B1 remainder names no work: ${msg}`,
    !REMAINDER_WORK_ASK?.test(msg.replace(REMEMBER_CLAUSE_RE!, "")), "the remainder test fired on a gesture");
}
// Keep-green: the 16272 gate-open set keeps counting — the remainder still
// names work ("card"/"invoice"/"notice" are outside DRAFT_NOUN_ASK's noun
// list, which is why this test is noun-list-broader than the copies).
for (const msg of GATE_OPEN) {
  ok(`gate-open remainder still names work: ${msg.slice(0, 40)}…`,
    REMAINDER_WORK_ASK?.test(msg.replace(REMEMBER_CLAUSE_RE!, "")), "the remainder test missed the work ask");
}
ok("a making verb buried in the fact leaks no work into the remainder",
  !REMAINDER_WORK_ASK?.test("remember that I plan to make a payment plan".replace(REMEMBER_CLAUSE_RE!, "")),
  "the fact clause leaked into the remainder test");

// ── 16345 (review of #755): unpunctuated compounds keep the work ask ────
// The clause strip ended only at , . ! ?, so a compound joined without
// punctuation ("…Rex and go ahead and draft a card for her") kept the whole
// message inside the clause, the remainder tested empty, and the real work
// ask was eaten as a gesture. The strip must end at the go-ahead joins
// (and/then/;/&/and no joiner) — the phrase itself stays in the remainder,
// so the making verb after it still names work.
const UNPUNCTUATED_WORK = [
  "remember my dog is Rex and go ahead and draft a card for her",
  "remember my dog is Rex then go ahead and draft a card for her",
  "remember my dog is Rex; go ahead and draft a card for her",
  "remember my dog is Rex & go ahead and draft a card for her",
  "remember my dog is Rex go ahead and draft a card for her",
  // 16377: every go-ahead phrase of intent.ts's list, not just "go ahead",
  // ends the clause at the unpunctuated joins — the remainder must still
  // name work, or the ask is eaten as a gesture.
  "remember my dog is Rex and finalize the invoice",
  "remember my dog is Rex then finalize the invoice",
  "remember my dog is Rex; finalize the invoice",
  "remember my dog is Rex & finalize the invoice",
  "remember my dog is Rex finalize the invoice",
  "remember my dog is Rex and write it up as a letter",
  "remember my dog is Rex and just write the notice",
  "remember my dog is Rex and draft it as a memo document",
  "remember my dog is Rex and whenever you're ready draft the contract",
  // 16396: the noun list spelled stories?/summaries? — the plural matched
  // "stories"/"summaries" but the singular "story"/"summary" did not, so a
  // remember save + go-ahead + singular noun ask was read as a gesture and
  // the work was eaten. stor(?:y|ies) and summar(?:y|ies) pin both numbers.
  "remember my dog is Rex and go ahead and write the story",
  "remember my dog is Rex, go ahead and write the story",
  "remember my dog is Rex and go ahead and write the summary",
  "remember my dog is Rex, go ahead and write the summary",
  "remember my dog is Rex and finalize the story",
  "remember my dog is Rex and finalize the summary",
];
for (const msg of UNPUNCTUATED_WORK) {
  ok(`unpunctuated compound is a remember save: ${msg}`,
    Boolean(extractRememberedFact(msg)?.ok), "not a save attempt");
  ok(`unpunctuated compound fires the isDraftRequest arm: ${msg}`,
    isDraftRequest(msg) && !isExecuteCommand(msg), "the gate arm missed the compound");
  ok(`the go-ahead join ends the clause, the remainder names work: ${msg}`,
    REMAINDER_WORK_ASK?.test(msg.replace(REMEMBER_CLAUSE_RE!, "")), "the work ask was eaten by the clause strip");
}
// The belt to the same fix: a bare go-ahead joined without punctuation and
// with NO work after it stays a gesture — memory-only, no Library draft.
const UNPUNCTUATED_GESTURE = [
  "remember my dog is Rex and go ahead",
  "remember my dog is Rex then go ahead",
  "remember my dog is Rex; go ahead",
  "remember my dog is Rex go ahead",
  // 16377: the same belt for the other phrases of the list — a bare
  // unpunctuated join with no work after it stays a gesture.
  "remember my dog is Rex and finalize",
  "remember my dog is Rex then that's enough",
  "remember my dog is Rex; whenever you're ready",
  "remember my dog is Rex and write it up",
];
for (const msg of UNPUNCTUATED_GESTURE) {
  ok(`unpunctuated bare gesture names no work: ${msg}`,
    !REMAINDER_WORK_ASK?.test(msg.replace(REMEMBER_CLAUSE_RE!, "")), "the remainder test fired on a gesture");
  const step = nextStep(null, stepInput(msg)).step;
  const how = howOf(step as { kind: string; how?: string });
  ok(`unpunctuated bare gesture stays memory-only on a fresh chat: ${msg}`,
    how === null || how === "fresh", `step was ${step.kind}${how ? `/${how}` : ""}`);
}

// ── 16326 extra pins ──────────────────────────────────────────────────────
// (1) a PLAIN remember save opens no Library work on a fresh chat AND with
// a draft job in progress: the arm needs isDraftRequest evidence, a plain
// save has none, and the gesture's !hasExistingDraft term cannot resurrect
// an arm that did not fire — with a draft on file the gesture only ever
// widens the gate for a message that ALSO carries a go-ahead phrase.
const PLAIN = ["remember my cat is Milo", "remember that my hourly rate is $85"];
for (const msg of PLAIN) {
  ok(`plain save stays a save: ${msg}`, Boolean(extractRememberedFact(msg)?.ok), "not a save attempt");
  ok(`plain save opens no draft gate: ${msg}`, !isDraftRequest(msg), "isDraftRequest fired");
  ok(`plain save fires no independent arm: ${msg}`,
    !DRAFT_NOUN_ASK?.test(msg) && !SONG_ASK?.test(msg) && !DRAFT_IT_ASK?.test(msg), "an arm fired");
  const step = nextStep(null, stepInput(msg)).step;
  const how = howOf(step as { kind: string; how?: string });
  ok(`plain save is never a non-fresh go (clear + belt fire with a job open too): ${msg}`,
    how === null || how === "fresh", `step was ${step.kind}${how ? `/${how}` : ""}`);
}
// (2) the #753 I-told-you repros are not go replies, so no go exclusion can
// spare them: the belt still eats the Library work on every one of them.
for (const msg of REPROS) {
  ok(`I-told-you repro is not a go reply: ${msg.slice(0, 40)}…`, !isGoReply(msg), "a go reply appeared");
}
// (3) "remember my dog is Rex, go ahead" INSIDE an in-progress job still
// delivers: the gesture requires !hasExistingDraft, so with a draft on file
// the go-ahead keeps counting and neither the clear nor the belt applies.
ok("the gesture stands down when a draft is on file (the go-ahead answers it)",
  /!hasExistingDraft &&/.test(serverSource), "the draft-on-file term went missing");

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
