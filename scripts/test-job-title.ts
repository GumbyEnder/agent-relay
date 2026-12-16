/**
 * A work item is named after the goal the person opened with, not after the
 * answer they gave last.
 *
 * Measured 2026-12-14 on 42d46876, walking the five-step journey: the owner
 * opened with a goal, answered two interview questions, approved a draft — and
 * the work item was titled "What would make you incredibly satisfied", the
 * extractor's `end_goal` slot, which every later turn rewrites.
 *
 * Proved here, with no database and no browser (the title is a pure decision):
 *
 *   1. goal-then-answers titles from the goal, even with a slot holding the
 *      last answer;
 *   2. the journey's real shape — three owner turns, the item created on the
 *      last one — titles from turn one;
 *   3. a conversation with no earlier message keeps today's behaviour (the
 *      slot, then the message), so a single-message chat is unchanged;
 *   4. a title is never empty, whatever the turn carried;
 *   5. an existing item's title is never rewritten by a follow-up turn, and a
 *      rendered document's own title still wins;
 *   6. a greeting is not a goal, the app's own context line is not a goal, and
 *      "skipped" is not a title.
 *
 *   npx tsx scripts/test-job-title.ts
 */
import { isGoalStatement, openingGoal, resolveJobTitle } from "../src/lib/buzzy/jobTitle";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const GOAL = "I need a contract to sell my bakery to a bigger company";
const Q1 = "What's the deadline you're working to?";
const A1 = "The buyer wants signatures within three weeks";
const Q2 = "What would make you incredibly satisfied?";
const A2 = "Getting it signed without losing the recipe rights";

function main() {
  // ── 1. goal then answers ──────────────────────────────────────────────
  const afterTwoAnswers = resolveJobTitle({
    history: [
      { role: "user", content: GOAL },
      { role: "assistant", content: Q1 },
      { role: "user", content: A1 },
      { role: "assistant", content: Q2 },
    ],
    message: A2,
    endGoal: Q2, // the contaminated slot that produced the defect
    challenge: A2,
  });
  check("goal-then-answers titles from the goal", afterTwoAnswers === GOAL, afterTwoAnswers);
  check("the last answer never becomes the title", afterTwoAnswers !== A2 && afterTwoAnswers !== Q2, afterTwoAnswers);

  // ── 2. the five-step journey, turn by turn ────────────────────────────
  const turns: string[] = [GOAL, A1, A2];
  const history: Array<{ role: string; content: string }> = [];
  let created: string | null = null;
  for (let i = 0; i < turns.length; i++) {
    const title = resolveJobTitle({
      history,
      message: turns[i],
      // The extractor rewrites these every turn: by the last turn `end_goal` is
      // the last answer, which is exactly what used to name the item.
      endGoal: i === turns.length - 1 ? A2 : "",
      challenge: i === 1 ? A1 : "",
    });
    if (i === turns.length - 1) created = title;
    history.push({ role: "user", content: turns[i] });
    history.push({ role: "assistant", content: "noted" });
  }
  check("the item created on the draft turn is named after the opening goal", created === GOAL, String(created));

  // ── 3. no earlier message: today's behaviour ─────────────────────────
  const single = resolveJobTitle({ history: [], message: "A letter to my landlord about the roof" });
  check("a single message titles from that message", single === "A letter to my landlord about the roof", single);
  const singleSlot = resolveJobTitle({ history: null, message: "help me", endGoal: "Send a repair request to the landlord" });
  check("a single message still prefers the slot, as it does today", singleSlot === "Send a repair request to the landlord", singleSlot);
  const noHistoryKey = resolveJobTitle({ message: "A letter to my landlord about the roof" });
  check("an omitted history behaves like no history", noHistoryKey === "A letter to my landlord about the roof", noHistoryKey);

  // ── 4. never empty ────────────────────────────────────────────────────
  const empties = [
    resolveJobTitle({}),
    resolveJobTitle({ message: "   ", history: [] }),
    resolveJobTitle({ message: "", endGoal: "  ", challenge: null, previousTitle: null, renderedDocTitle: "" }),
    resolveJobTitle({ history: [{ role: "user", content: "   " }], message: "\n" }),
  ];
  check("a title is never empty", empties.every((t) => typeof t === "string" && t.trim().length > 0), JSON.stringify(empties));
  check("nothing to go on is a New job", empties[0] === "New job", empties[0]);

  // ── 5. settled titles stay settled ────────────────────────────────────
  const follow = resolveJobTitle({
    history: [{ role: "user", content: GOAL }],
    message: "Make the actual Word document now, as a downloadable file.",
    previousTitle: GOAL,
  });
  check("a follow-up turn does not rename the item", follow === GOAL, follow);
  const docTitle = resolveJobTitle({
    renderedDocTitle: "Bakery sale — asset purchase agreement",
    previousTitle: GOAL,
    history: [{ role: "user", content: GOAL }],
    message: A2,
  });
  check("a rendered document's own title wins", docTitle === "Bakery sale — asset purchase agreement", docTitle);

  // ── 6. noise and placeholders ─────────────────────────────────────────
  check("a greeting is not a goal", isGoalStatement("Hi") === false);
  check("an acknowledgement is not a goal", isGoalStatement("Sounds good") === false);
  check("a short real goal is a goal", isGoalStatement("Fix my roof") === true);
  const skipped = resolveJobTitle({ message: "hello", endGoal: "skipped", challenge: "skipped" });
  check("a skipped slot is not a title", skipped === "hello", skipped);
  const afterGreeting = openingGoal([
    { role: "user", content: "Hi" },
    { role: "assistant", content: "What needs doing?" },
    { role: "user", content: "I need a quote letter for my landlord" },
  ]);
  check("the opening goal skips a greeting", afterGreeting === "I need a quote letter for my landlord", afterGreeting);
  check("only owner turns count as the goal", openingGoal([{ role: "assistant", content: Q2 }]) === "");
  // The app's own preamble is a `user` row in the stored history (server.ts's
  // `cameFromExpert` reads the same prefix). It must not become the folder name.
  const afterPreamble = openingGoal([
    { role: "user", content: "Context: the user came from the 3D Models expert page" },
    { role: "user", content: GOAL },
  ]);
  check("an app preamble is not a goal", afterPreamble === GOAL, afterPreamble);
  const onlyPreamble = resolveJobTitle({
    history: [{ role: "user", content: "Context: the user came from the 3D Models expert page" }],
    message: "make it a low-poly version",
    endGoal: "A low-poly duck for the garden scene",
  });
  check("a preamble-only history falls back to the slot", onlyPreamble === "A low-poly duck for the garden scene", onlyPreamble);

  console.log(failures ? `\n${failures} check(s) failed` : "\nall job-title checks passed");
  if (failures) process.exit(1);
}

main();
