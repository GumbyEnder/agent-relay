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
  /\(isDraftRequest\(message\) && !isExecuteCommand\(message\)\);/.test(serverSource), "the arm went missing");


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
const clearAt = serverSource.indexOf("if (memoryOnlySaveAsk) requestedDraft = false;");
ok("the memory-only clear exists", clearAt >= 0, "clear missing");
ok("the clear sits AFTER the go re-arm", goArmAt >= 0 && clearAt > goArmAt, "clear before the go re-arm");
ok("the clear sits AFTER the C-04 re-arm", c04ArmAt >= 0 && clearAt > c04ArmAt, "clear before the C-04 re-arm");

// ── The belt (condition 3): the end-of-turn guard covers successful saves ──
ok("memorySaveTurn requires a successful save with no deliverable ask and no artifact",
  /const memorySaveTurn =\s*\n\s+Boolean\(rememberedThisTurn\) &&\s*\n\s+!independentDeliverableAsk &&\s*\n\s+renderedDocText === null &&\s*\n\s+renderedDocument === null &&\s*\n\s+!renderedInfographic &&\s*\n\s+!renderedAudio &&\s*\n\s+!renderedImage;/.test(serverSource), "guard shape changed");
ok("saveTurnNoDelivery combines refusals and memory-only saves",
  /const saveTurnNoDelivery = refusedSaveTurn \|\| memorySaveTurn;/.test(serverSource), "combined guard missing");

if (failures) {
  console.error(`\n${failures} check(s) failed`);
  process.exit(1);
}
console.log("\nall checks passed");
