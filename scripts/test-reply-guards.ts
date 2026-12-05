/**
 * What the bubble is allowed to contain (signed-in QA of 8074514).
 *
 * The model copied its own instruction into the answer: the web pre-pass named the
 * page to cite under a "CITE:" marker and the reply read "CITE: https://…"; on the
 * same run it cited a blog from the leads instead of the page it had read. These
 * guards make the visible reply true regardless of what the model does with a prompt.
 *
 * Run: npx tsx scripts/test-reply-guards.ts
 */
import { stripCitationMarkers, nameTheSource, stripUnreadCitations, urlsIn } from "../src/lib/buzzy/replyGuards";

let failures = 0;
function expect(label: string, actual: unknown, want: unknown) {
  if (actual === want) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label} — got ${JSON.stringify(actual)}, want ${JSON.stringify(want)}`);
  }
}

const HELP = "https://help.openai.com/en/articles/20001498-how-banked-codex-resets-work";

console.log("the internal marker never reaches the person:");
expect("a marker on its own line loses the word, keeps the URL", stripCitationMarkers(`CITE: ${HELP}`), HELP);
expect(
  "a marker mid-sentence loses the word",
  stripCitationMarkers(`Banked resets come with Plus (CITE: ${HELP}).`),
  `Banked resets come with Plus (${HELP}).`,
);
expect("the word in lower case goes too", stripCitationMarkers(`cite: ${HELP}`), HELP);
expect("a reply with no marker is untouched", stripCitationMarkers("Plus gets banked resets."), "Plus gets banked resets.");
expect("a URL alone is not a marker", stripCitationMarkers(HELP), HELP);
expect("whitespace left behind is tidied", stripCitationMarkers("Answer.\n\nCITE: \n\nSource line."), "Answer.\n\nSource line.");

console.log("the page that was read is the page that gets named:");
expect("named when the reply names no URL", nameTheSource(`Plus gets banked resets.`, HELP), `Plus gets banked resets.\n\nSource: ${HELP}`);
expect("left alone when the reply already has it", nameTheSource(`Plus gets banked resets (${HELP}).`, HELP), `Plus gets banked resets (${HELP}).`);
expect("a host alone counts as named", nameTheSource("See help.openai.com for the plan table.", HELP), "See help.openai.com for the plan table.");
expect("nothing read, nothing added", nameTheSource("Plus gets banked resets.", null), "Plus gets banked resets.");
expect("an unparseable URL adds nothing", nameTheSource("Answer.", "not a url"), "Answer.");
expect("an empty reply becomes the citation alone", nameTheSource("", HELP), `Source: ${HELP}`);

console.log("a citation the turn never earned is removed (CR-41):");
const CSV = "https://docs.python.org/3/library/csv.html";
expect(
  "a made-up Source line after a table read is dropped",
  stripUnreadCitations(`The file has three columns: name, amount, date.\n\nSource: ${CSV}`, []),
  "The file has three columns: name, amount, date.",
);
expect(
  "the same line survives when that page was read this turn",
  stripUnreadCitations(`Plus gets banked resets.\n\nSource: ${HELP}`, [HELP]),
  `Plus gets banked resets.\n\nSource: ${HELP}`,
);
expect(
  "a link the person typed is allowed",
  stripUnreadCitations(`Here is the page you sent.\n\nSource: ${HELP}`, [`have a look at ${HELP}`]),
  `Here is the page you sent.\n\nSource: ${HELP}`,
);
expect(
  "a link a tool returned is allowed",
  stripUnreadCitations(`From the page.\n\nSource: ${HELP}`, [`{"url":"${HELP}","text":"…"}`]),
  `From the page.\n\nSource: ${HELP}`,
);
expect(
  "a Source line naming the person's own file (no link) is left alone",
  stripUnreadCitations("The table holds 12 rows.\n\nSource: qa-table-2026.csv", []),
  "The table holds 12 rows.\n\nSource: qa-table-2026.csv",
);
expect(
  "a bare Sources list is dropped as one block",
  stripUnreadCitations(`Rows are in order.\n\nSources:\n- ${CSV}\n- https://www.geeksforgeeks.org/x/`, []),
  "Rows are in order.",
);
expect(
  "a mixed list keeps only the link the turn earned",
  stripUnreadCitations(`Rows are in order.\n\nSources:\n- ${HELP}\n- ${CSV}`, [HELP]),
  `Rows are in order.\n\nSources:\n- ${HELP}`,
);
expect(
  "an inline link mid-answer is not a citation block",
  stripUnreadCitations(`Compare ${CSV} for the shape.\n\nThen read the rows.`, []),
  `Compare ${CSV} for the shape.\n\nThen read the rows.`,
);
expect(
  "a reply with no citation is untouched",
  stripUnreadCitations("Three rows, all confirmed.", []),
  "Three rows, all confirmed.",
);
expect("urlsIn finds both links", urlsIn(`a ${HELP} b ${CSV}.`).join(" "), [HELP, CSV].join(" "));

console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("reply guards: all checks passed");
