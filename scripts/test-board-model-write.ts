/**
 * CR-40 (#594), answer (b): the board writes a MODEL may propose on a chat turn.
 *
 * These pin the whitelist and the gates that must NOT open: a verb off
 * BOARD_WRITE_VERBS is refused in words and never downgraded to a note, the scale
 * (a title of two to six words, one optional sentence) holds, the turn's own words
 * must name the board or a card, and edit/remove stay out — no offered tool, no
 * ask-free destructive step. The spoken path keeps its own Allow on the whole-board
 * clear. Run: npx tsx scripts/test-board-model-write.ts
 */
import { BOARD_WRITE_VERBS, boardStep, modelBoardStep } from "../src/lib/buzzy/boardPilot";
import { TOOL_POLICIES, offeredToolNames, policyFor } from "../src/lib/buzzy/toolRegistry";
import { ORCH_TOOLS, isKnownOrchTool } from "../src/lib/buzzy/orchTools";

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const GROUNDED = "add a card for the budget risk to the board";

console.log("the whitelist: one verb, a note");
check("BOARD_WRITE_VERBS is exactly the note", JSON.stringify(BOARD_WRITE_VERBS) === '["note"]', JSON.stringify(BOARD_WRITE_VERBS));

const added = modelBoardStep("note", { title: "Budget risk", body: "The numbers may not hold." }, GROUNDED);
check("a grounded note is proposed as a board step", added.ok && added.step.do === "board" && added.step.value === "note");
check("the step carries what the page reads", added.ok && added.step.title === "Budget risk" && added.step.text === "The numbers may not hold.");
check("the step says what it will do", added.ok && /note/i.test(added.step.say) && /Budget risk/.test(added.step.say));
const bare = modelBoardStep("note", { title: "Idea" }, GROUNDED);
check("a note without a body still adds", bare.ok && bare.step.text === undefined);

console.log("the scale holds: two to six words, one sentence");
check("a seven-word title is refused", !modelBoardStep("note", { title: "one two three four five six seven" }, GROUNDED).ok);
check("a six-word title passes", modelBoardStep("note", { title: "one two three four five six" }, GROUNDED).ok);
check("a second sentence is refused", !modelBoardStep("note", { title: "Budget risk", body: "First. Second." }, GROUNDED).ok);
check("an empty title is refused", !modelBoardStep("note", { title: "" }, GROUNDED).ok);

console.log("grounding: the turn must name the board or a card");
check("a turn that names nothing adds no card", !modelBoardStep("note", { title: "Budget risk" }, "do the thing with it").ok);
check("naming a card alone grounds it", modelBoardStep("note", { title: "Budget risk" }, "add a card for the budget risk").ok);
check("naming the board alone grounds it", modelBoardStep("note", { title: "Budget risk" }, "put it on the board").ok);

console.log("the Allow gates do NOT open");
for (const verb of ["edit", "remove", "delete", "connect", "clear"]) {
  const verdict = modelBoardStep(verb, { title: "Budget risk" }, GROUNDED);
  check(
    `"${verb}" is refused in words, never downgraded`,
    !verdict.ok && /Allow/i.test(verdict.ok ? "" : verdict.reason),
    verdict.ok ? "a step was proposed!" : undefined,
  );
}
check(
  "no edit or remove board tool is offered",
  !TOOL_POLICIES.some((p) => /board/.test(p.name) && /edit|remove|delete|clear/i.test(p.name)),
  TOOL_POLICIES.filter((p) => /board/.test(p.name)).map((p) => p.name).join(","),
);
check("the whole-board clear still asks", (() => { const s = boardStep("clear the board"); return !!s && s.ask === true; })());

console.log("the registry: only the note is offered");
check("the note tool is offered on an ordinary turn", offeredToolNames({ draftGateOpen: false }).includes("add_idea_board_note"));
const note = policyFor("add_idea_board_note");
check("its gate is always and its effect writes the account", note?.gate === "always" && note?.sideEffects === "writes-account");
check("the flow-side card append stays withheld", policyFor("add_idea_board_card")?.offered === false);
check("save_draft stays withheld", policyFor("save_draft")?.offered === false);
check("the note is a known orch tool", isKnownOrchTool("add_idea_board_note"));
check("the note is declared, not run by a flow", ORCH_TOOLS.some((t) => t.name === "add_idea_board_note" && t.runnable === false));

console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("board model writes: all checks passed");