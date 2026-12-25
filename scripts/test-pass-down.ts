/**
 * Passing a job down to its own board (src/lib/buzzy/passDown.ts, docs/beezilla/SUB-BOARDS.md).
 * Owner, 2026-12-24: "one board can orchestrate to another… I pass this information down to
 * this lesser session."
 * Run: npx tsx scripts/test-pass-down.ts
 */
import { asksToPassDown, passDownReply, readPassDownCalls, saysNotYet, titleFrom } from "../src/lib/buzzy/passDown";
import { cleanWhiteboard } from "../src/lib/buzzy/whiteboards";

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

console.log("an ask to pass work down:");
for (const said of [
  "pass this information down to a lesser session",
  "I pass this information down to this lesser session",
  "Please pass this to its own board: find three venues",
  "hand this off to a new board",
  "give the venue research its own board",
  "on a new board, research venues for the party",
  "put the budget on a separate board",
  "start a new board for the wedding invites",
  "research flights on a sub-board",
  "have another session look into hotels",
  "look into venues while we keep talking",
  "can you research caterers in the background",
  "do that on the side",
  "give the budget its own tab",
]) check(said, asksToPassDown(said));

console.log("not an ask to pass work down:");
for (const said of [
  "give me a new board",
  "open a new tab",
  "new conversation",
  "what did you put on the new board?",
  "how is the venue board doing",
  "make a song with rain in the background",
  "a picture of a beach with palm trees in the background",
  "hand this invoice down to my accountant by email",
  "our board of directors meets on Monday",
  "write the welcome letter",
  "Look up a salad dressing recipe with the dressing on the side.",
  "Check the forecast in a new tab for me.",
  "Can you get another board for the shelf?",
  "Find me a dinner idea and put the sauce on the side.",
  "find a song to play while we go camping",
]) check(said, !asksToPassDown(said, ["Venue research"]));

console.log("a board they already have, by name:");
check("tell the venue board", asksToPassDown("Tell the venue board we only have five hundred dollars", ["Venue research"]));
check("only when there is such a board", !asksToPassDown("Tell the venue board we only have five hundred dollars"));
check("the other board, when there is one", asksToPassDown("add the guest count to the other board", ["Venue research"]));

console.log("add it but don't do it:");
check("not yet", saysNotYet("put it on a new board but don't do it yet"));
check("a plain ask starts", !saysNotYet("put it on a new board and do it"));

console.log("the model's answer:");
const call = (args: unknown) => ({ name: "pass_to_board", arguments: JSON.stringify(args) });
const two = readPassDownCalls([call({ title: "Venues", brief: "Find venues.", start: true }), call({ title: "Invite", brief: "Write the invite.", start: true })], "do both on new boards");
check("two jobs", two.length === 2 && two[0]!.title === "Venues" && two[1]!.brief === "Write the invite.");
check("at most three", readPassDownCalls(Array.from({ length: 5 }, (_, i) => call({ title: `J${i}`, brief: "b", start: true })), "x").length === 3);
check("their don't wins over the model", readPassDownCalls([call({ title: "V", brief: "b", start: true })], "add it to a new board but don't do it")[0]!.start === false);
const none = readPassDownCalls([], "Please pass this to its own board: find three venues", [{ role: "assistant", content: "Sixty people, under 1500." }]);
check("no tool call still passes their words down", none.length === 1 && /find three venues/.test(none[0]!.brief) && /Sixty people/.test(none[0]!.brief), JSON.stringify(none));
check("a name from their words", titleFrom("please research caterers on a new board") === "Research caterers", titleFrom("please research caterers on a new board"));

console.log("what is said back:");
const made = { sessionId: "sess_abcdef123456", title: "Venues", brief: "b", created: true, start: true };
check("says it is starting", /passed that down to its own board, “Venues”\. It's starting now/.test(passDownReply([made])), passDownReply([made]));
check("says it waits", /waits there until you say go/.test(passDownReply([{ ...made, start: false }])));
check("never claims what did not happen", /couldn't make that board/.test(passDownReply([])));

console.log("the card the board keeps:");
const board = cleanWhiteboard({
  v: 2,
  cards: [
    { id: "a", kind: "session", title: "Venues", session: "sess_abcdef123456", at: 5, state: "running", x: 0, y: 0 },
    { id: "b", kind: "note", title: "n", session: "sess_abcdef123456", x: 0, y: 0 },
    { id: "c", kind: "session", title: "Bad", session: "javascript:alert(1)", x: 0, y: 0 },
  ],
  links: [],
});
check("is accepted", board.ok);
if (board.ok) {
  const [a, b, c] = board.state.cards;
  check("a sub-board card keeps its conversation and start time", a!.session === "sess_abcdef123456" && a!.at === 5 && a!.state === "running");
  check("no other card keeps one", b!.session === undefined);
  check("only a real conversation id is kept", c!.session === undefined);
}

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("pass-down: all checks passed");
