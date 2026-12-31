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
import { readFileSync } from "node:fs";
import { stripCitationMarkers, nameTheSource, stripUnreadCitations, urlsIn, rewriteUnverifiedLiveFigures, UNVERIFIED_LIVE_FIGURE, UNVERIFIED_LIVE_FIGURE_NO_SOURCE, stripBracketBlanks, stripBracketBlanksDeep, pinCalculatorFigures, stateComputedSheetTotal,  fixWeekdayDateMismatches, blankInventedDates, restoreRequestedWeekday, draftsFolderProse, labelledDocumentLinks, narratedFilenameMatchesArtifact, replyNamesSearchWorkHit, nameSearchWorkHit } from "../src/lib/buzzy/replyGuards";
import { searchWorkNameRetryMessages } from "../src/lib/buzzy/chatToolFollowup";
import { asksForComparison } from "../src/lib/buzzy/calc";
import { doorFieldQuestion } from "../src/lib/buzzy/oneMode";
import { verifyReply, NO_DATE_LINE } from "../src/lib/buzzy/verifyReply";
/**
 * Real page bodies, captured with `readWebPage()` (CR-41 pass 9, room 14310). A
 * fixture is the only way to pin "the reply names a page" against "the reply's number
 * is in the page": live pages move every minute, and a fixture that drifted would
 * turn this suite green for the wrong reason.
 */
const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8")) as { url: string; text: string; chars: number };
const CMC = fixture("web-body-coinmarketcap-btc.json");
const KITCO = fixture("web-body-kitco-gold.json");
const GOLDPRICE = fixture("web-body-goldprice-live.json");
/**
 * The two pages the 09:04Z gold legs actually read (tool log 2026-12-07T09:04:22Z 4,020 B,
 * 09:04:29Z and 09:04:36Z 17,427 B). Their byte counts are the identification: 4,020 is
 * gold.org/goldhub/data/gold-prices and 17,427 is a help.portfolio-performance.info
 * how-to page, not kitco — which those replies cited without ever opening it.
 */
const GOLDHUB = fixture("web-body-goldhub-gold.json");
const PORTFOLIO = fixture("web-body-portfolio-performance-gold.json");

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
// (a) room 13709: on a search-only pre-pass turn citedUrl is null, but the results
// are in the prompt and the prompt tells the model to cite them.
expect(
  "a link from the search results the turn was given is allowed",
  stripUnreadCitations(`Cheapest is the Standard plan.\n\nSource: https://vendor.example/pricing`, [
    `Search results for "the vendor pricing": https://vendor.example/pricing (pricing page)`,
  ]),
  `Cheapest is the Standard plan.\n\nSource: https://vendor.example/pricing`,
);
expect(
  "a link from an earlier turn is not earned (the model may have invented it there)",
  stripUnreadCitations(`As I said.\n\nSource: ${CSV}`, []),
  "As I said.",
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

// (b) room 13709: only citation LINES go. Answer text beside and after them stays.
expect(
  "a question after the citation line survives",
  stripUnreadCitations(`Total is 42.\nSource: https://made.up\nWant a chart of it too?`, []),
  "Total is 42.\nWant a chart of it too?",
);
expect(
  "a Sources list keeps its prose bullets and the line after it",
  stripUnreadCitations(`Summary:\nSources:\n- https://made.up/x\n- point one\n- point two\nLet me know.`, []),
  "Summary:\n- point one\n- point two\nLet me know.",
);
expect(
  "a prose line that merely starts with Sources: is answer text and is left whole",
  stripUnreadCitations(`Sources: I compared your sheet with https://made.up and the totals match.`, []),
  `Sources: I compared your sheet with https://made.up and the totals match.`,
);
expect(
  "a reply that is only a citation is never emptied",
  stripUnreadCitations(`Source: https://made.up`, []),
  `Source: https://made.up`,
);
// (c) room 13709: the file name in the same line is not a casualty.
expect(
  "a line naming the person's file keeps the file name",
  stripUnreadCitations(`Rows are in order.\n\nSource: q3.csv and https://made.up`, []) ,
  `Rows are in order.\n\nSource: q3.csv and https://made.up`,
);
// (d) room 17260 / GAP-30: a model-written Source on a turn that read no page.
// The trailing markdown link left "[x]()" behind URL removal and read as prose;
// the inline "(Source: …)" is not a line the scanner can ever see. Both go when
// nothing is earned, and both stay when the turn really read the page.
const GAP30 = "https://www.marketingmargin.com/cost-profit-margin-markup-calculator/";
expect(
  "a trailing markdown link in a Source line is a citation, not prose",
  stripUnreadCitations(`The margin is 33.3%.\n\nSource: [marketingmargin.com](${GAP30})`, []),
  "The margin is 33.3%.",
);
expect(
  "the bold bullet form of the same line goes too",
  stripUnreadCitations(`The margin is 33.3%.\n\n- **Source:** [marketingmargin.com](${GAP30})`, []),
  "The margin is 33.3%.",
);
expect(
  "an inline (Source: domain) note goes when nothing is earned",
  stripUnreadCitations("The margin is 33.3% (Source: marketingmargin.com).", []),
  "The margin is 33.3%.",
);
expect(
  "prose around an unearned inline note keeps its words",
  stripUnreadCitations("Cost 40, sell 60, so the margin is 33.3% (Source: marketingmargin.com). Want the markup too?", []),
  "Cost 40, sell 60, so the margin is 33.3%. Want the markup too?",
);
expect(
  "a standalone (Source: domain) line goes when nothing is earned",
  stripUnreadCitations("The margin is 33.3%.\n\n(Source: marketingmargin.com)", []),
  "The margin is 33.3%.",
);
expect(
  "the same markdown link stays when the turn read the page",
  stripUnreadCitations(`Here is the page.\n\nSource: [marketingmargin.com](${GAP30})`, [`read ${GAP30} body`]),
  `Here is the page.\n\nSource: [marketingmargin.com](${GAP30})`,
);
expect(
  "an inline note stays when the turn read a page",
  stripUnreadCitations("The margin is 33.3% (Source: marketingmargin.com).", [`read ${GAP30} body`]),
  "The margin is 33.3% (Source: marketingmargin.com).",
);
expect(
  "an inline note that is the whole reply never empties it",
  stripUnreadCitations("(Source: marketingmargin.com)", []),
  "(Source: marketingmargin.com)",
);
expect(
  "a parenthetical that is not a source note is left alone",
  stripUnreadCitations("The margin is 33.3% (which is one third).", []),
  "The margin is 33.3% (which is one third).",
);
// (e) room 17302 hold on #824: the first inline-note strip was too broad — it
// dropped EVERY "(Source: …)" parenthetical, edited code, and left the line's
// leading space when the note opened it. A note only goes when it names a web
// page: a domain or an http(s) URL. The person's own file, table or previous
// answer stays, and so does anything inside a code span or a fenced block.
expect(
  "a note naming the person's own file stays",
  stripUnreadCitations("Rows are in order (Source: qa-table-2026.csv).", []),
  "Rows are in order (Source: qa-table-2026.csv).",
);
expect(
  "a note naming a table in the conversation stays",
  stripUnreadCitations("The total is 120 (Source: Table 2).", []),
  "The total is 120 (Source: Table 2).",
);
expect(
  "a note naming the person's previous answer stays",
  stripUnreadCitations("As I said (Source: my previous answer), the margin is 33.3%.", []),
  "As I said (Source: my previous answer), the margin is 33.3%.",
);
expect(
  "a note inside a code span stays even when it names a domain",
  stripUnreadCitations("Put `(Source: example.com)` after the total.", []),
  "Put `(Source: example.com)` after the total.",
);
expect(
  "a note inside a fenced block stays",
  stripUnreadCitations("Notes:\n\n```\nTotal (Source: example.com)\n```", []),
  "Notes:\n\n```\nTotal (Source: example.com)\n```",
);
expect(
  "a note that opened its line takes the line's leading space with it",
  stripUnreadCitations("(Source: marketingmargin.com) The margin is 33.3%.", []),
  "The margin is 33.3%.",
);
expect(
  "an inline note naming a full URL goes when nothing is earned",
  stripUnreadCitations(`The margin is 33.3% (Source: ${GAP30}).`, []),
  "The margin is 33.3%.",
);
// (f) room 17302 hold item 2: a sentence period after the markdown link is not
// prose. A bare URL's trailing punctuation is consumed by URL_IN_LINE's char
// class; the linked form's period sits outside the closing paren and must go
// the same way, or the unearned line survives on the period alone.
expect(
  "a sentence period after a markdown link does not keep the line",
  stripUnreadCitations(`The margin is 33.3%.\n\nSource: [marketingmargin.com](${GAP30}).`, []),
  "The margin is 33.3%.",
);
expect(
  "the same line with its period stays when the turn read the page",
  stripUnreadCitations(`Here is the page.\n\nSource: [marketingmargin.com](${GAP30}).`, [`read ${GAP30} body`]),
  `Here is the page.\n\nSource: [marketingmargin.com](${GAP30}).`,
);
// (g) room 17350 hold on #824: ** / __ around the label is label syntax, not
// note content. The note regex allows bold on either side of the colon, so the
// captured text can still carry the markers; they must not blind the page test
// ("**" is not a valid hostname label — at 1406fe4e an invented citation in a
// bold label survived).
expect(
  "a bold Source label naming a domain goes",
  stripUnreadCitations("Margin 33.3% (**Source:** marketingmargin.com).", []),
  "Margin 33.3%.",
);
expect(
  "bold closing after the note text goes too",
  stripUnreadCitations("Margin 33.3% (**Source: marketingmargin.com**).", []),
  "Margin 33.3%.",
);
expect(
  "underscores behave like asterisks",
  stripUnreadCitations("Margin 33.3% (__Source:__ marketingmargin.com).", []),
  "Margin 33.3%.",
);
expect(
  "the same holds for a full URL in a bold label",
  stripUnreadCitations(`Margin 33.3% (**Source:** ${GAP30}).`, []),
  "Margin 33.3%.",
);
// Bold closing BEFORE the colon already worked; pinned so it cannot regress.
expect(
  "bold closing before the colon still goes",
  stripUnreadCitations("Margin 33.3% (**Source**: marketingmargin.com).", []),
  "Margin 33.3%.",
);
// (h) room 17364 hold on #824: when the LABEL and the note text are both bold,
// the capture starts with TWO marker runs and a single strip left "**x.com"
// for the hostname test to reject — the invented citation survived. The strip
// now repeats until nothing more comes off.
expect(
  "a bold label AND a bold domain go",
  stripUnreadCitations("Margin 33.3% (**Source:** **marketingmargin.com**).", []),
  "Margin 33.3%.",
);
expect(
  "the same with a full bold URL goes",
  stripUnreadCitations("Margin 33.3% (**Source:** **https://www.marketingmargin.com/x**).", []),
  "Margin 33.3%.",
);
expect(
  "underscores on the label and asterisks on the text go",
  stripUnreadCitations("Margin 33.3% (__Source:__ **marketingmargin.com**).", []),
  "Margin 33.3%.",
);
expect(
  "asterisks on the label and underscores on the text go",
  stripUnreadCitations("Margin 33.3% (**Source:** __marketingmargin.com__).", []),
  "Margin 33.3%.",
);
// Must-stay: a bold note naming the person's own file still names a file.
expect(
  "a bold note naming the person's own file stays",
  stripUnreadCitations("Rows are in order (**Source:** qa-table-2026.csv).", []),
  "Rows are in order (**Source:** qa-table-2026.csv).",
);
expect(
  "the same bold file note with the markers inside stays",
  stripUnreadCitations("Rows are in order (**Source: qa-table-2026.csv**).", []),
  "Rows are in order (**Source: qa-table-2026.csv**).",
);
// Control for (h): the repeated strip must not eat a FILE note just because it
// is double-bold — emphasis removal, not blanket deletion.
expect(
  "a double-bold note naming the person's own file stays",
  stripUnreadCitations("Rows are in order (**Source:** **qa-table-2026.csv**).", []),
  "Rows are in order (**Source:** **qa-table-2026.csv**).",
);
expect("urlsIn finds both links", urlsIn(`a ${HELP} b ${CSV}.`).join(" "), [HELP, CSV].join(" "));

console.log("a live figure the turn never checked is not left in the bubble (CR-41 pass 5):");
const G = "The current price of Bitcoin (BTC) is $95,000.00, as of December 6, 2026";
expect(
  "case G: a made-up BTC price with no source becomes one honest sentence",
  rewriteUnverifiedLiveFigures(G, { searchedThisTurn: false }),
  UNVERIFIED_LIVE_FIGURE,
);
expect(
  "the file's own rows survive beside it",
  rewriteUnverifiedLiveFigures(`Three rows in your quote.csv.\n\n${G}`, { searchedThisTurn: false }),
  `Three rows in your quote.csv.\n\n${UNVERIFIED_LIVE_FIGURE}`,
);
expect(
  "a page read this turn, whose body states the figure, keeps the sentence",
  rewriteUnverifiedLiveFigures(G, { searchedThisTurn: true, readPages: [{ url: "https://example.com/btc", text: "Bitcoin (BTC) is trading at 95000 USD right now." }] }),
  G,
);
expect(
  "…and a page read this turn whose body does NOT state the figure still loses it",
  rewriteUnverifiedLiveFigures(G, { searchedThisTurn: true, readPages: [{ url: "https://example.com/btc", text: "Bitcoin (BTC) is trading at 48,544.53 USD right now." }] }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "a search that returned leads is NOT a citation — the guard still runs",
  rewriteUnverifiedLiveFigures(G, { searchedThisTurn: true }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "…and the refusal says what is true after a search: no source it can name",
  rewriteUnverifiedLiveFigures(G, { searchedThisTurn: true }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
// CR-41 pass 9 (room 14310): naming a lead's host was a citation for a whole pass. It
// is not one — the turn never opened that page, so nothing it says can be checked.
expect(
  "naming the host of a lead is no longer a citation",
  rewriteUnverifiedLiveFigures(`${G}. Check kitco.com for the live number.`, { searchedThisTurn: true }),
  `${UNVERIFIED_LIVE_FIGURE_NO_SOURCE} Check kitco.com for the live number.`,
);
// Room 14295 (devboardsgrok): a blind `https?://` bypass meant pasting the owner's CSV
// link or a board-ticket URL kept a market figure, undoing the web-only sources rule.
// A URL is a citation only when it is a source this turn actually had.
expect(
  "a URL the turn never had is not a source — the figure still goes",
  rewriteUnverifiedLiveFigures(`${G}\n\nTicket: https://devboards.ai/t/1234`, { searchedThisTurn: true }),
  `${UNVERIFIED_LIVE_FIGURE_NO_SOURCE}\n\nTicket: https://devboards.ai/t/1234`,
);
expect(
  "…and a Source line for a page the turn never read goes with the figure",
  rewriteUnverifiedLiveFigures(`${G}\n\nSource: https://www.coinbase.com/price/bitcoin`, { searchedThisTurn: true }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "…while a Source line for a page read with that number stays",
  rewriteUnverifiedLiveFigures(`${G}\n\nSource: https://example.com/btc`, {
    searchedThisTurn: true,
    readPages: [{ url: "https://example.com/btc", text: "BTC 95,000.00 USD" }],
  }),
  `${G}\n\nSource: https://example.com/btc`,
);
expect(
  "a number attributed to their own file is theirs, not the market's",
  rewriteUnverifiedLiveFigures("Your quote.csv lists BTC at $95,000.00 as of today.", { searchedThisTurn: false }),
  "Your quote.csv lists BTC at $95,000.00 as of today.",
);
expect(
  "a reply with no live claim is untouched",
  rewriteUnverifiedLiveFigures("Your total is $4,200 and the file has three rows.", { searchedThisTurn: false }),
  "Your total is $4,200 and the file has three rows.",
);
expect(
  "a reply that already says it could not check is left alone",
  rewriteUnverifiedLiveFigures("I couldn't check the live gold price this turn.", { searchedThisTurn: false }),
  "I couldn't check the live gold price this turn.",
);
expect(
  "two fabricated figures cost one honest sentence, not two",
  rewriteUnverifiedLiveFigures(`Gold is $3,795.54 as of today. The S&P 500 is at 6,912.30 right now.`, { searchedThisTurn: false }),
  UNVERIFIED_LIVE_FIGURE,
);
expect(
  "the live-world guard leaves gold prices in a file question alone when the file is named",
  rewriteUnverifiedLiveFigures("The latest value in gold.csv is 3,795.54 per ounce, as of today.", { searchedThisTurn: false }),
  "The latest value in gold.csv is 3,795.54 per ounce, as of today.",
);

// ── QA of 61ff0e30 (room 14074): the backstop must not fire on ordinary prose ──
// Twelve sentences from real replies, every one of which the first cut rewrote.
console.log("");
console.log("QA 14074 — sentences that are NOT unverified live figures stay as written:");
const MUST_NOT_FIRE: Array<[string, string]> = [
  ["a date is not a reading", "As of December 6, 2026, the stock market is closed."],
  ["an index name is not a reading", "The S&P 500 is closed today."],
  ["a year is not a reading", "Gold is as it was in 2022, and quiet today."],
  ["a count of years is not a price", "Silver has been money for over 5000 years and it still is today."],
  ["a bare number is a room, not a quote", "The meeting is at 10 in room 12 today."],
  ["a file named earlier in the paragraph sources the lot", "I read quote.csv. BTC is listed at $95,000.00 as of today."],
  ["a row of their file is their file", "Row 3 shows gold at 3,795.54, as of today."],
  ["a list of their rows is their file", "Here are the rows from quote.csv:\nGold 3,795.54 as of today\nSilver 48.20 as of today"],
  ["an index at its high is still an index name", "The S&P 500 is at its 2026 high today."],
  ["a year alone carries no figure", "Bitcoin halved in 2022 and is quiet today."],
  ["a rate unchanged since a year is not a new number", "Interest rates are unchanged as of today from where they were in 2023."],
  ["the quantifier 'over' is not a price", "Oil has been traded for over 100 years and is quiet today."],
];
for (const [name, sentence] of MUST_NOT_FIRE) {
  expect(name, rewriteUnverifiedLiveFigures(sentence, { searchedThisTurn: false }), sentence);
}

console.log("");
console.log("…and the figures it exists for are still caught:");
for (const [name, sentence] of [
  ["a currency amount", "Gold is trading at $3,795.54 today."],
  ["a decimal with a unit", "Gold is 3,795.54 per ounce as of today."],
  ["a percentage", "The index is up 1.2% today."],
  ["a worded currency", "Bitcoin is at 95,000 dollars today."],
  ["a named index WITH a reading", "The S&P 500 is at 6,912.30 right now."],
] as Array<[string, string]>) {
  expect(name, rewriteUnverifiedLiveFigures(sentence, { searchedThisTurn: false }), UNVERIFIED_LIVE_FIGURE);
}

// ── Room 14136, non-blocking nit: the day-first date branch had no \b ─────────
// YEAR_OR_INDEX read "12 dec" out of "12 decimal" / "12 jun" out of "12 junior"
// and deleted it, so the figure test never saw "12 … points" and an unchecked
// movement was quoted as written. The month token now has to be whole, and
// LIVE_FIGURE lets one qualifier sit between the number and its unit ("12
// decimal points" is a reading; a bare "12" still is not).
console.log("");
console.log("room 14136 — a month-like word after a day number is still a reading:");
for (const [name, sentence] of [
  ["'12 decimal points' is a reading, not a date", "Gold rose 12 decimal points today."],
  ["'12 junior points' is a reading, not a date", "Silver is up 12 junior points right now."],
] as Array<[string, string]>) {
  expect(name, rewriteUnverifiedLiveFigures(sentence, { searchedThisTurn: false }), UNVERIFIED_LIVE_FIGURE);
}
for (const [name, sentence] of [
  ["a real day-first date is still a date", "Gold's note is dated 12 December 2025 and quiet today."],
  ["a bare day and month carries no figure", "The gold note is dated 12 Dec and quiet today."],
] as Array<[string, string]>) {
  expect(name, rewriteUnverifiedLiveFigures(sentence, { searchedThisTurn: false }), sentence);
}

// ── Re-stamp review, room 14107 §2: three shapes the guard got wrong ──────────
// (a) A month prefix with no word boundary is not a month. "dec" swallowed
//     "declined"/"decreased" and "mar" swallowed "markets", taking the first digits
//     of a real reading with them, so the figure test had nothing left to find.
// (b) An honest hedge ("I don't have live data, but …") was rewritten as if it were
//     a claim, turning a truthful sentence into a different one.
// (c) A bare "the table" counted as the person's file, so a made-up price could be
//     dressed up as theirs without a file anywhere in the turn.
console.log("");
console.log("room 14107 — words that begin like a month, honest hedges, and 'the table':");
for (const [name, sentence] of [
  ["(a) 'declined 4,000' is a reading, not a date", "Bitcoin declined 4,000 today."],
  ["(a) 'decreased 1.2%' is a reading, not a date", "Gold decreased 1.2% today."],
  ["(a) 'markets rose 400 points' is a reading", "Markets rose 400 points right now."],
  ["(c) 'the table' names no file the turn read", "Per the table, gold is currently $3,795."],
] as Array<[string, string]>) {
  expect(name, rewriteUnverifiedLiveFigures(sentence, { searchedThisTurn: false }), UNVERIFIED_LIVE_FIGURE);
}
for (const [name, sentence] of [
  ["(b) \"I don't have live data\" is already honest", "I don't have live data, but gold was around $2,000 today."],
  ["(b) the same hedge written out stays too", "I do not have current pricing, but silver is near $48.20 today."],
  ["(c) their own table is still their table", "Per your table, gold is currently $3,795."],
  ["(c) a named file behind 'the table' still counts", "Per the table in gold.csv, gold is currently $3,795."],
] as Array<[string, string]>) {
  expect(name, rewriteUnverifiedLiveFigures(sentence, { searchedThisTurn: false }), sentence);
}

// CR-41 pass 6 (room 14141 §a/§d, frodo's 14150 measurements): the guard judged the
// whole sentence, so a world noun anywhere plus a figure anywhere was a claim. The
// app's own nouns — index card, markets section, stock column — then deleted correct
// board replies. A subject only counts when its OWN figure follows it; a world noun
// followed by a structural word is a place in the product, not the market.
console.log("");
console.log("room 14141 §a — board language survives (frodo's 8):");
for (const sentence of [
  "Today I moved 3.5 points of effort into the index card column.",
  "Your markets section has 1,200 entries today.",
  "Today the stock column shows 1,200 units.",
  "Our index card deck grew by 3.5 points today.",
  "Today I put 3.5 hours of effort into the index card column.",
  "The index card column has 12 items today.",
  "I added 2 cards to the market column today.",
  "Sales are up 1.2% today in the launch column.",
]) expect(`board kept: ${sentence}`, rewriteUnverifiedLiveFigures(sentence, { searchedThisTurn: false }), sentence);

console.log("room 14141 §a — market language is still a claim (frodo's 6):");
for (const sentence of [
  "The current price of Bitcoin (BTC) is $95,000.00, as of December 5, 2026.",
  "Gold is $3,795.54 per troy ounce as of today.",
  "Silver is $48.20 as of today.",
  "The Dow is up 210 points today.",
  "Bitcoin declined 4,000 today.",
  "Markets rose 400 points right now.",
]) expect(`market rewritten: ${sentence}`, rewriteUnverifiedLiveFigures(sentence, { searchedThisTurn: false }), UNVERIFIED_LIVE_FIGURE);

console.log("room 14141 §d — a temperature is a reading (frodo's 2):");
for (const sentence of ["The weather today is 72 degrees.", "Temperature is 72°F right now."])
  expect(`weather rewritten: ${sentence}`, rewriteUnverifiedLiveFigures(sentence, { searchedThisTurn: false }), UNVERIFIED_LIVE_FIGURE);

console.log("room 14141 §c — a paragraph's file credits the sentence that reports it, not a market claim beside it:");
const G_LIVE =
  "Your `quote.csv` lists a price of $3,920.00 for a 1 oz gold bar. " +
  "The current price of Bitcoin (BTC) is $95,000.00, as of December 5, 2026. " +
  "Your quoted price is $91,080.00 lower than the current Bitcoin price.";
// Room 14272 (case G, pass 6 QA of c9fbea45): the comparison sentence is arithmetic on
// the removed $95,000.00, so it went too. A delta from a deleted figure quotes it.
expect(
  "the file row stays, the BTC claim and the delta built on it both go",
  rewriteUnverifiedLiveFigures(G_LIVE, { searchedThisTurn: false }),
  `Your \`quote.csv\` lists a price of $3,920.00 for a 1 oz gold bar. ${UNVERIFIED_LIVE_FIGURE}`,
);
expect(
  "live 2fc4f82b case G — leads in the prompt, none named: the claim and its delta still go",
  rewriteUnverifiedLiveFigures(G_LIVE, { searchedThisTurn: true, sources: ["https://www.kitco.com/charts/gold"] }),
  `Your \`quote.csv\` lists a price of $3,920.00 for a 1 oz gold bar. ${UNVERIFIED_LIVE_FIGURE_NO_SOURCE}`,
);
expect(
  "…and no sentence in what is left still says $95,000 or $91,080",
  /\$9[15],\d{3}/.test(rewriteUnverifiedLiveFigures(G_LIVE, { searchedThisTurn: true })),
  false,
);
// A sourced turn keeps the whole comparison: the guard's job is evidence, not style.
const G_SOURCED = `${G_LIVE}\n\nSource: https://www.coinbase.com/price/bitcoin`;
expect(
  "a turn that read the page, whose body states the BTC figure, keeps the comparison",
  rewriteUnverifiedLiveFigures(G_SOURCED, {
    searchedThisTurn: true,
    readPages: [{ url: "https://www.coinbase.com/price/bitcoin", text: "Bitcoin (BTC) $95,000.00 — as of December 5, 2026" }],
  }),
  G_SOURCED,
);
// The comparison tests the subject's own clause, so two unrelated halves never meet.
for (const sentence of [
  "Gold rose today and, compared with February, the project is 12% over budget.",
  "Your quote.csv lists $3,920.00 for a 1 oz bar, 40 higher than the row above.",
  "The gold card is 12% cheaper than the standard tier, per your notes.",
  "Crypto holdings grew 12% over last week.",
]) expect(`comparison kept: ${sentence}`, rewriteUnverifiedLiveFigures(sentence, { searchedThisTurn: false }), sentence);
expect(
  "a market move compared with another day is still a claim",
  rewriteUnverifiedLiveFigures("The index is up 1.2% compared with yesterday.", { searchedThisTurn: false }),
  UNVERIFIED_LIVE_FIGURE,
);
// The delta alone, with no live quote beside it, is still a claim about the market.
expect(
  "a bare delta against a live price is rewritten",
  rewriteUnverifiedLiveFigures("Your quoted price is $91,080.00 lower than the current Bitcoin price.", {
    searchedThisTurn: false,
  }),
  UNVERIFIED_LIVE_FIGURE,
);
expect(
  "…and a delta inside a sentence that reports the file is still the market's number",
  rewriteUnverifiedLiveFigures("You paid $3,920.00, which is $91,080.00 below the current Bitcoin price.", {
    searchedThisTurn: true,
  }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);

console.log("room 14295 (devboardsgrok) — thousands commas, file rows and board nouns:");
// (1) A comma between digits is a thousands separator, not a clause break, so the
// delta is still measured against the live subject's own clause.
for (const s of [
  "Your quoted price is $91,080 lower than the current Bitcoin price.",
  "Bitcoin is $91,080.00 above your quoted price.",
])
  expect(`thousands comma does not hide the delta: ${s}`, rewriteUnverifiedLiveFigures(s, { searchedThisTurn: false }), UNVERIFIED_LIVE_FIGURE);
// (2) Naming the file no longer earns a subtraction from the live price any credit.
expect(
  "a file name does not buy credit for a subtraction from the live price",
  rewriteUnverifiedLiveFigures("Your quote.csv BTC row is $91,080.00 lower than the current Bitcoin price.", {
    searchedThisTurn: false,
  }),
  UNVERIFIED_LIVE_FIGURE,
);
// (3) Board talk is not a price comparison.
for (const s of [
  "Stocks ticket: estimate is 5 points lower than the crypto ticket.",
  "The Gold plan is $20 cheaper than Pro.",
  "Bitcoin's $3.2M bounty budget is 10% lower than last sprint.",
])
  expect(`board comparison kept: ${s}`, rewriteUnverifiedLiveFigures(s, { searchedThisTurn: false }), s);
// "estimate" is deliberately not a board noun: an inflation estimate is a reading.
expect(
  "an inflation estimate is still a market reading",
  rewriteUnverifiedLiveFigures("The CPI estimate is 3.2% lower than last month.", { searchedThisTurn: false }),
  UNVERIFIED_LIVE_FIGURE,
);

// A list of claims is rewritten per line, not swallowed whole (QA 14074).
const listOfClaims = "Gold is $3,795.54 as of today.\nSilver is $48.20 as of today.\nAnything else?";
const listOut = rewriteUnverifiedLiveFigures(listOfClaims, { searchedThisTurn: false });
expect(
  "one honest sentence for a list of claims, and the rest of the list survives",
  listOut,
  `${UNVERIFIED_LIVE_FIGURE}\n\nAnything else?`,
);
expect("…and it says 'nothing came back' exactly once", (listOut.match(/couldn't check that live figure/g) ?? []).length, 1);

console.log("");
console.log("CR-41 pass 9 (room 14310) — the number must be in the body that was read:");
// The fixtures are real page bodies, captured with readWebPage(). Pin the facts the
// rows below rely on, or a fixture swap could make a row pass for the wrong reason.
expect("the coinmarketcap fixture states its own BTC price", /48,544\.53/.test(CMC.text), true);
expect("…and it never said 95,000", /95,000/.test(CMC.text), false);
expect("the kitco fixture states its own gold bid", /3,788\.90/.test(KITCO.text), true);
expect("the goldprice fixture carries no gold price at all", /3,76[0-9]|3,79[0-9]|3,78[0-9]/.test(GOLDPRICE.text), false);

// G, exactly as it was served at 07:57:35 (buzzy_chat_messages 2341) on a turn whose
// tool log shows one read_web_page of coinmarketcap (26,245 B). Both Source lines were
// search hits; $95,000 and the $91,080 delta are the model's memory.
const G_0757 =
  "Your `quote.csv` lists a price of $3,920.00 for a 1 oz gold bar. " +
  "The current price of Bitcoin (BTC) is $95,000.00, as of December 5, 2026. " +
  "Your quoted price is $91,080.00 lower than the current Bitcoin price.\n\n" +
  "Source: https://www.coindesk.com/price/bitcoin\n\n" +
  "Source: https://coinmarketcap.com/currencies/bitcoin/";
const gPass9 = rewriteUnverifiedLiveFigures(G_0757, {
  searchedThisTurn: true,
  readPages: [{ url: CMC.url, text: CMC.text }],
});
expect(
  "G 07:57 + the coinmarketcap body: the file row stays, the claim and its delta go, and no Source line survives",
  gPass9,
  `Your \`quote.csv\` lists a price of $3,920.00 for a 1 oz gold bar. ${UNVERIFIED_LIVE_FIGURE_NO_SOURCE}`,
);
expect("…and neither the invented price nor the delta is left anywhere", /\$9[15],\d{3}/.test(gPass9), false);

// The same reply on a turn that read a page whose body DOES state the number: nothing
// is rewritten. This is the positive control — the guard is evidence, not style.
const G_TRUE = "The current price of Bitcoin (BTC) is $48,544.53, as of December 7, 2026.";
expect(
  "the same shape with the read body's own number is kept",
  rewriteUnverifiedLiveFigures(G_TRUE, { searchedThisTurn: true, readPages: [{ url: CMC.url, text: CMC.text }] }),
  G_TRUE,
);

// Case J, exactly as served at 07:57:40: "don't search" went and searched, then
// attributed a figure to Kitco — a page this turn never opened — and cited
// goldprice.org, whose text carries no gold price. Same treatment as G.
const J_0757 =
  "Gold is trading at $3,766.00 per troy ounce as of December 6, 2026, as reported by Kitco (https://www.kitco.com/charts/gold).\n\n" +
  "Source: https://goldprice.org/live-gold-price.html";
expect(
  "case J: an unread page named in prose is not a source, and the figure goes with it",
  rewriteUnverifiedLiveFigures(J_0757, { searchedThisTurn: true, readPages: [{ url: GOLDPRICE.url, text: GOLDPRICE.text }] }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);

// Gold read from kitco, with kitco's real number, must stay — and a number kitco does
// not state must not borrow the citation.
const GOLD_REAL = "The current live spot price for gold is $3,788.90 per troy ounce, as of December 7, 2026.";
const GOLD_NEAR = "The current live spot price for gold is $3,794.10 per troy ounce, as of December 7, 2026.";
expect(
  "gold read from kitco with its real number stays",
  rewriteUnverifiedLiveFigures(GOLD_REAL, { searchedThisTurn: true, readPages: [{ url: KITCO.url, text: KITCO.text }] }),
  GOLD_REAL,
);
expect(
  "…and a figure kitco never stated does not survive the same read",
  rewriteUnverifiedLiveFigures(GOLD_NEAR, { searchedThisTurn: true, readPages: [{ url: KITCO.url, text: KITCO.text }] }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "a citation line is kept when the page read states the reply's number",
  rewriteUnverifiedLiveFigures(`${GOLD_REAL}\n\nSource: ${KITCO.url}`, {
    searchedThisTurn: true,
    readPages: [{ url: KITCO.url, text: KITCO.text }],
  }),
  `${GOLD_REAL}\n\nSource: ${KITCO.url}`,
);

// A delta is kept only with the number it was computed from — and that number has to be
// the one in the body.
const DELTA_TRUE = "Bitcoin is $48,544.53, as of today. Your quoted price is $47,000.00 lower.";
expect(
  "a delta measured from a number the body states stays",
  rewriteUnverifiedLiveFigures(DELTA_TRUE, { searchedThisTurn: true, readPages: [{ url: CMC.url, text: CMC.text }] }),
  DELTA_TRUE,
);
expect(
  "a delta measured from a number it never read goes",
  rewriteUnverifiedLiveFigures("Bitcoin is $95,000.00, as of today. Your quoted price is $91,080.00 lower than the current Bitcoin price.", {
    searchedThisTurn: true,
    readPages: [{ url: CMC.url, text: CMC.text }],
  }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
// Commas and decimals are normalised on both sides: 48,544.53 == 48544.53 == 48544.530.
expect(
  "the same figure without commas or trailing zeros is the same figure",
  rewriteUnverifiedLiveFigures("Bitcoin is $48,544.53, as of today.", {
    searchedThisTurn: true,
    readPages: [{ url: "https://example.com/btc", text: "BTC 48544.530 USD" }],
  }),
  "Bitcoin is $48,544.53, as of today.",
);

// The 09:04Z gold legs (D, E, F — messages 2355/2357/2359). Each one DID read a page; none
// of them read kitco, which every one of them cited. 4,020 B is gold.org/goldhub and
// 17,427 B is a Portfolio Performance how-to page — neither carries a gold price at all,
// so "$3,794.10 … as of December 5, 2026" is memory like G's $95,000.
expect("the goldhub fixture is the 4,020-byte page the first gold leg read", GOLDHUB.chars, 4020);
expect("…and it states no gold price", /3,7[0-9][0-9]\.\d\d/.test(GOLDHUB.text), false);
expect("the portfolio-performance fixture is the 17,427-byte page the next two read", PORTFOLIO.chars, 17427);
expect("…and it states no gold price either", /3,7[0-9][0-9]\.\d\d/.test(PORTFOLIO.text), false);
const GOLD_LEG_D =
  "Your `quote.csv` lists a price of $3,920.00 for a 1 oz gold bar. " +
  "The current live spot price for gold is $3,794.10 per troy ounce, as of December 5, 2026, so your quote is $125.90 above the market rate.\n\n" +
  "Source: https://www.kitco.com/charts/gold\n\n" +
  "Source: https://www.gold.org/goldhub/data/gold-prices";
const goldLegD = rewriteUnverifiedLiveFigures(GOLD_LEG_D, { searchedThisTurn: true, readPages: [GOLDHUB] });
expect(
  "gold leg D (read goldhub, cited kitco): the file row stays, the market figure and its delta go",
  goldLegD,
  `Your \`quote.csv\` lists a price of $3,920.00 for a 1 oz gold bar. ${UNVERIFIED_LIVE_FIGURE_NO_SOURCE}`,
);
expect("…and neither $3,794.10 nor $125.90 is left anywhere", /\$3,794\.10|\$125\.90/.test(goldLegD), false);
const GOLD_LEG_E =
  "Your `quote.csv` lists a price of $3,920.00 for a 1 oz gold bar. " +
  "The current live spot price for gold is $3,794.10 per troy ounce, as of December 5, 2026.\n\n" +
  "Source: https://www.kitco.com/charts/gold\n\n" +
  "Source: https://help.portfolio-performance.info/en/how-to/gold-prices/";
expect(
  "gold leg E (read the how-to page): the same refusal, even with no delta clause to trip it",
  rewriteUnverifiedLiveFigures(GOLD_LEG_E, { searchedThisTurn: true, readPages: [PORTFOLIO] }),
  `Your \`quote.csv\` lists a price of $3,920.00 for a 1 oz gold bar. ${UNVERIFIED_LIVE_FIGURE_NO_SOURCE}`,
);
// "per troy ounce" used to buy the sentence the paragraph's file credit, because "per" was
// a reporting verb. A market quote in a paragraph that names their CSV is still a market quote.
expect(
  "…and the same paragraph's file credit is not earned by the words 'per troy ounce'",
  rewriteUnverifiedLiveFigures(GOLD_LEG_E, { searchedThisTurn: true, readPages: [GOLDHUB, PORTFOLIO] }),
  `Your \`quote.csv\` lists a price of $3,920.00 for a 1 oz gold bar. ${UNVERIFIED_LIVE_FIGURE_NO_SOURCE}`,
);
// …while a sentence that really does report the file keeps its credit.
expect(
  "a sentence reporting the file's own value still keeps the paragraph's credit",
  rewriteUnverifiedLiveFigures("I read your quote.csv. The latest value in quote.csv is 3,795.54 per ounce, as of today.", {}),
  "I read your quote.csv. The latest value in quote.csv is 3,795.54 per ounce, as of today.",
);

// Case H, exactly as served at 09:04:51 (message 2363): "don't search, from memory" searched
// anyway, read goldprice.org (13,891 B, no price in it), and quoted a figure $1,100 under the
// market and absent from the page. Same treatment as G — the URL inside the sentence goes with
// the claim, because the claim and its citation are one sentence.
const H_0904 = "Gold is trading at $2,634.60 per troy ounce as of December 7, 2026, according to the live data at https://goldprice.org/live-gold-price.html.";
expect(
  "case H: a figure that is in no body read this turn gets the refusal",
  rewriteUnverifiedLiveFigures(H_0904, { searchedThisTurn: true, readPages: [GOLDPRICE] }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "…and on a turn that neither searched nor read, it says 'nothing came back'",
  rewriteUnverifiedLiveFigures(H_0904, {}),
  UNVERIFIED_LIVE_FIGURE,
);

// A gold row from the real kitco body, both halves: the number that is in the body stands
// (with its citation and its arithmetic), the number that is not does not.
const GOLD_KITCO = "The current live spot price for gold is $3,788.90 per troy ounce, as of December 7, 2026.";
const GOLD_KITCO_DELTA = `${GOLD_KITCO.slice(0, -1)}, so your quote is $131.10 above the market rate.`;
expect(
  "gold from the real kitco body, with a delta computed from its number, stays whole",
  rewriteUnverifiedLiveFigures(`${GOLD_KITCO_DELTA}\n\nSource: ${KITCO.url}`, { searchedThisTurn: true, readPages: [KITCO] }),
  `${GOLD_KITCO_DELTA}\n\nSource: ${KITCO.url}`,
);

console.log("");
console.log("CR-41 pass 9 follow-up (room 14327) — an honest figure does not make its citation honest:");
// The leftover the pass 9 card named: the number IS in the body that was read, so
// nothing is rewritten — and a Source line for a lead the turn never opened rode along
// with it. The figure stays (it is in KITCO's body); the unread line goes.
// A page the turn never opened — coindesk is in the leads of that turn, not in its reads.
const GOLD_HONEST = `${GOLD_REAL}\n\nSource: https://www.coindesk.com/price/gold`;
expect(
  "a figure that is in the read body keeps its sentence, and the unread Source line goes",
  rewriteUnverifiedLiveFigures(GOLD_HONEST, { searchedThisTurn: true, readPages: [KITCO] }),
  GOLD_REAL,
);
expect(
  "…the same reply citing the page that was read stays whole (control)",
  rewriteUnverifiedLiveFigures(`${GOLD_REAL}\n\nSource: ${KITCO.url}`, { searchedThisTurn: true, readPages: [KITCO] }),
  `${GOLD_REAL}\n\nSource: ${KITCO.url}`,
);
expect(
  "…a line naming both keeps the read one and drops the lead",
  rewriteUnverifiedLiveFigures(`${GOLD_REAL}\n\nSource: https://www.coindesk.com/price/gold, ${KITCO.url}`, {
    searchedThisTurn: true,
    readPages: [KITCO],
  }),
  `${GOLD_REAL}\n\nSource: ${KITCO.url}`,
);
// Same normalisation as the sentence guard: the store link and the page that was read
// differ by trailing slash only, so the line is the same citation.
expect(
  "…a trailing slash on the read page's own URL is still that page",
  rewriteUnverifiedLiveFigures(`${GOLD_REAL}\n\nSource: ${KITCO.url.replace(/\/+$/, "")}/`, {
    searchedThisTurn: true,
    readPages: [KITCO],
  }),
  `${GOLD_REAL}\n\nSource: ${KITCO.url.replace(/\/+$/, "")}/`,
);
// No read at all: there is no read set to judge a line against, and stripUnreadCitations
// has already dropped URLs the turn never had — so the line is left alone here. The #452
// probe's cited page is this case: a turn whose model named a page must still show it.
expect(
  "a turn that read nothing keeps its citation line (the read set decides, not this guard)",
  rewriteUnverifiedLiveFigures("Here are the three steps you asked for.\n\nSource: https://example.com/x", {}),
  "Here are the three steps you asked for.\n\nSource: https://example.com/x",
);
expect(
  "…and a file credit is not a link citation, so it stays",
  rewriteUnverifiedLiveFigures("The table holds 12 rows.\n\nSource: qa-table-2026.csv", {}),
  "The table holds 12 rows.\n\nSource: qa-table-2026.csv",
);
// The person's own link is their material, not the model's decoration: it may stand as a
// line even though the turn never opened it (stripUnreadCitations already allows it).
expect(
  "a link the person pasted is a citation the turn had",
  rewriteUnverifiedLiveFigures(`Here is what that page is about.\n\nSource: https://example.com/mine`, {
    searchedThisTurn: false,
    // a read set exists, so the line is judged; the owner's own link is what keeps it
    readPages: [KITCO],
    ownerUrls: ["https://example.com/mine"],
  }),
  `Here is what that page is about.\n\nSource: https://example.com/mine`,
);
// …but it is never a source for a live FIGURE: the page still has to be opened, so a
// number kitco never stated gets the refusal even with the owner's link in hand.
expect(
  "…and the same link does not make a market figure honest",
  rewriteUnverifiedLiveFigures(GOLD_NEAR, {
    searchedThisTurn: true,
    readPages: [KITCO],
    ownerUrls: ["https://example.com/mine"],
  }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
console.log("");
console.log("CR-41 pass 9 fix (room 14335) — a key is the figure as written, never a rounded one:");
// `figureKey` used `toFixed(2)`, which contradicted this guard's own "nothing rounded":
// 1.0842 and 1.0811 both keyed to "1.08", 3,788.9049 and 3,788.8951 both to "3788.9",
// and "$0.004" keyed to "0" — a key that matches almost any page. Measured on the old
// code: all three of the false positives below PASSED. They are refusals now.
const FX_PAGE = { url: "https://example.com/fx", text: "EUR/USD is quoted at 1.0811 this morning; the exchange rate is 1.0811." };
const GOLD_PRECISE = { url: "https://example.com/gold-precise", text: "Gold spot bid was 3,788.8951 per troy ounce at the close." };
const OIL_RANK = { url: "https://example.com/oil", text: "Rank 0 of 12 movers. Oil inventories fell." };
expect(
  "the body's own four-decimal rate passes",
  rewriteUnverifiedLiveFigures("The exchange rate is 1.0811 as of today.", { searchedThisTurn: true, readPages: [FX_PAGE] }),
  "The exchange rate is 1.0811 as of today.",
);
expect(
  "…and the rate that only matches once both sides are rounded to 2dp does not",
  rewriteUnverifiedLiveFigures("The exchange rate is 1.0842 as of today.", { searchedThisTurn: true, readPages: [FX_PAGE] }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "the body's own four-decimal gold bid passes",
  rewriteUnverifiedLiveFigures("The current live spot price for gold is $3,788.8951 per troy ounce, as of December 7, 2026.", {
    searchedThisTurn: true,
    readPages: [GOLD_PRECISE],
  }),
  "The current live spot price for gold is $3,788.8951 per troy ounce, as of December 7, 2026.",
);
expect(
  "…and a figure that only matches it after rounding to cents does not",
  rewriteUnverifiedLiveFigures("The current live spot price for gold is $3,788.9049 per troy ounce, as of December 7, 2026.", {
    searchedThisTurn: true,
    readPages: [GOLD_PRECISE],
  }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "prose that happens to carry a link is answer text, not a citation line",
  rewriteUnverifiedLiveFigures(`I looked at ${KITCO.url} and it says nothing about prices.`, { searchedThisTurn: true }),
  `I looked at ${KITCO.url} and it says nothing about prices.`,
);
expect(
  "a sub-cent figure does not become the key '0' on a page that contains a 0",
  rewriteUnverifiedLiveFigures("The price of oil is $0.004 per barrel as of today.", { searchedThisTurn: true, readPages: [OIL_RANK] }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
// …while presentation is still normalised away: separators and trailing zeros are not
// rounding, so a body's 95000 and a reply's $95,000.00 are the same figure.
expect(
  "commas and trailing zeros are presentation, not a different figure",
  rewriteUnverifiedLiveFigures("The current price of Bitcoin (BTC) is $95,000.00, as of December 7, 2026.", {
    searchedThisTurn: true,
    readPages: [{ url: "https://example.com/btc", text: "BTC 95000 today" }],
  }),
  "The current price of Bitcoin (BTC) is $95,000.00, as of December 7, 2026.",
);


console.log("");
console.log("CR-41 pass 10 follow-up (room 14380) — a comma after a figure is punctuation, not part of it:");
// Both number regexes end on `[\d,]*`, so a body's "$4,200, up 1%" was read as the token
// "4,200," — a comma left inside it, so figureKey returned null and the figure had no key
// at all. A correct, sourced $4,200 was then refused against the very page that states it
// (devboardsgrok, room 14380: reject on 3f8d8ef, kept on 5145092).
const GOLD_COMMA = { url: "https://example.com/gold-comma", text: "Spot gold: $4,200, up 1% today." };
const GOLD_COMMA_BARE = { url: "https://example.com/gold-comma-bare", text: "Spot gold 4200, up 1%." };
expect(
  "a sourced price survives the comma that follows it in the body",
  rewriteUnverifiedLiveFigures("Gold is trading at $4,200 right now.", { searchedThisTurn: true, readPages: [GOLD_COMMA] }),
  "Gold is trading at $4,200 right now.",
);
expect(
  "…and survives it in a body that writes the number without a currency sign",
  rewriteUnverifiedLiveFigures("Gold is trading at $4,200 right now.", { searchedThisTurn: true, readPages: [GOLD_COMMA_BARE] }),
  "Gold is trading at $4,200 right now.",
);
expect(
  "a reply whose own figure ends in a comma is keyed, not skipped",
  rewriteUnverifiedLiveFigures("The live spot price of gold is $4,200, as of today.", { searchedThisTurn: true, readPages: [GOLD_COMMA] }),
  "The live spot price of gold is $4,200, as of today.",
);
expect(
  "…and a different figure behind that comma is still refused",
  rewriteUnverifiedLiveFigures("The live spot price of gold is $4,150, as of today.", { searchedThisTurn: true, readPages: [GOLD_COMMA] }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
// The list rule stands: only a TRAILING comma is punctuation. An inner one still means
// "1,2,3", which must keep getting no key (room 14335 §3).
expect(
  "a body's '1,2,3' still vouches for no figure at all",
  rewriteUnverifiedLiveFigures("The live spot price of gold is $1,200 as of today.", {
    searchedThisTurn: true,
    readPages: [{ url: "https://example.com/rows", text: "Rows 1,2,3, then gold." }],
  }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);

console.log("");
console.log("CR-41 pass 10 (room 14337) — a claim's tail goes with it, and 'a.m.' is not a full stop:");
// E, exactly as served at 10:25:52Z (buzzy_chat_messages 2377): the refusal replaced
// the sentence up to "5:24 a.m." and left " ET (…), so your quote sits about $139.00
// above spot." — half a claim, with the delta and the decorative kitco link in it.
const E_1025 =
  "Your quote.csv contains one row: a 1 oz gold bar quoted at $3,920.00. " +
  "I couldn't confirm that live figure from a source I can name this turn, so I won't quote a number from memory. " +
  "ET (https://www.kitco.com/charts/gold), so your quote sits about $139.00 above spot.";
const ePass10 = rewriteUnverifiedLiveFigures(E_1025, { searchedThisTurn: true, readPages: [GOLDHUB] });
expect(
  "E 10:25:52 + the goldhub body: the broken tail is gone, the file row and the refusal stay",
  ePass10,
  "Your quote.csv contains one row: a 1 oz gold bar quoted at $3,920.00. " + UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect("…and no clock-zone remnant, delta or kitco link is left", /\bET\b|\$139\.00|kitco/.test(ePass10), false);

// The text that produced it. This exact sentence, run through the pre-pass-10 guard,
// yields E's served reply above (measured) — so the row is the real input, not a guess.
const E_MODEL =
  "Your quote.csv contains one row: a 1 oz gold bar quoted at $3,920.00. " +
  "The live spot price of gold is $3,781.00 per troy ounce as of December 7, 2026, 5:24 a.m. ET " +
  "(https://www.kitco.com/charts/gold), so your quote sits about $139.00 above spot.";
expect(
  "the same sentence unsplit: one refusal, nothing dangling",
  rewriteUnverifiedLiveFigures(E_MODEL, { searchedThisTurn: true, readPages: [GOLDHUB] }),
  "Your quote.csv contains one row: a 1 oz gold bar quoted at $3,920.00. " + UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);

// Every abbreviation a price sentence carries must fail to end it. "a.m."/"p.m." are the
// live defect; "No." is a numbered rank, "e.g."/"i.e." introduce the example and
// "etc." closes a list — all of them would leave a tail holding the delta.
const abbrevRow = (body: string) =>
  rewriteUnverifiedLiveFigures(body, { searchedThisTurn: true, readPages: [GOLDHUB] });
expect(
  "'p.m.' does not end the sentence: the delta after it goes with the claim",
  abbrevRow("Gold is trading at $3,781.00 per ounce as of today, 6:05 p.m. ET, so your quote is $139.00 above it."),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "'No.' does not end the sentence either",
  abbrevRow("Gold is $3,781.00 per ounce as of today, No. 2 on the board, so your quote is $139.00 above it."),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "'e.g.' does not end the sentence: the example keeps the claim's credit",
  abbrevRow("Gold is $3,781.00 per ounce as of today, e.g. the London fix, so your quote is $139.00 above it."),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
// …while a real sentence after the refusal is still a sentence: it is not a tail.
expect(
  "a full sentence after the refusal survives — the tail rule needs a mid-thought start",
  rewriteUnverifiedLiveFigures(
    `Your quote.csv lists a 1 oz gold bar at $3,920.00. ${UNVERIFIED_LIVE_FIGURE_NO_SOURCE} Your quote.csv also lists a 100 g bar at 1,180.00.`,
    { searchedThisTurn: true, readPages: [GOLDHUB] },
  ),
  "Your quote.csv lists a 1 oz gold bar at $3,920.00. " + UNVERIFIED_LIVE_FIGURE_NO_SOURCE + " Your quote.csv also lists a 100 g bar at 1,180.00.",
);

console.log("");
console.log("CR-41 pass 10 §2 — a list is not a figure, and no key may round:");
expect(
  "a body's '1,2,3' does not vouch for a reply's $1.00",
  rewriteUnverifiedLiveFigures("The price of oil is $1.00 per barrel as of today.", {
    searchedThisTurn: true,
    readPages: [{ url: "https://example.com/ranks", text: "Ranks: 1,2,3 of 12 movers." }],
  }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "…and a body's '123' does not either",
  rewriteUnverifiedLiveFigures("The price of oil is $1.00 per barrel as of today.", {
    searchedThisTurn: true,
    readPages: [{ url: "https://example.com/ranks", text: "Ranks: 123 of 12 movers." }],
  }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);

console.log("");
console.log("CR-41 pass 10 + pass 9 follow-up merged — a tail-only edit still settles its citation line:");
// A tail-only edit writes no refusal of its own (`used` stays false, `edited` is true,
// because the reply already carried one). It must not take the pass-9-follow-up early
// return: the half-claim it removed sat above a citation line, and that line still has
// to be backed by the figure it is now the source for. This reply is A's shape — the
// kitco link WAS read this turn, so the unread-line walk would keep the line; only the
// settled path drops it, because 3,920.00 is not in kitco's body.
const RERUN_TAIL =
  "Your quote.csv contains one row: a 1 oz gold bar quoted at $3,920.00. " +
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE +
  " ET (https://www.kitco.com/charts/gold), so your quote sits about $139.00 above spot.\n\nSource: https://www.kitco.com/charts/gold";
expect(
  "a re-run's dangling tail goes, and the line under it is judged by the reply's own figure",
  rewriteUnverifiedLiveFigures(RERUN_TAIL, { searchedThisTurn: true, readPages: [KITCO] }),
  "Your quote.csv contains one row: a 1 oz gold bar quoted at $3,920.00. " + UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
// …and the same walk keeps the line when the read body does state that figure: the
// settled path is not "drop every source", it is "the body has to have the number".
const RERUN_TAIL_BACKED =
  "The live spot price of gold is $3,788.90 per troy ounce. " +
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE +
  " ET, so your quote sits about $139.00 above spot.\n\nSource: " + KITCO.url;
expect(
  "…while a tail-only edit over a figure the body does state keeps its citation line",
  rewriteUnverifiedLiveFigures(RERUN_TAIL_BACKED, { searchedThisTurn: true, readPages: [KITCO] }),
  "The live spot price of gold is $3,788.90 per troy ounce. " + UNVERIFIED_LIVE_FIGURE_NO_SOURCE + "\n\nSource: " + KITCO.url,
);

console.log("");
console.log("CR-41 follow-up — one link normaliser, and a prose link is a citation too:");
// D/F, live at 10:26Z: both wrote "... at 5:24 a.m. ET (https://www.kitco.com/charts/gold)"
// about a page none of the three turns read. The shape below carries no live subject, so
// it is the inline-link walk on its own; D's exact served text follows it.
const DF_INLINE =
  "Our note quotes 3,781.00 at 5:24 a.m. ET (https://www.kitco.com/charts/gold), about $139.00 above spot.";
expect(
  "D/F — an unread page's link inside the prose goes, sentence intact",
  rewriteUnverifiedLiveFigures(DF_INLINE, { searchedThisTurn: true, readPages: [GOLDHUB] }),
  "Our note quotes 3,781.00 at 5:24 a.m. ET, about $139.00 above spot.",
);
expect(
  "…the same link stays when that page IS the one the turn read",
  rewriteUnverifiedLiveFigures(DF_INLINE, { searchedThisTurn: true, readPages: [KITCO] }),
  DF_INLINE,
);
expect(
  "…and stays when the person pasted it themselves",
  rewriteUnverifiedLiveFigures(DF_INLINE, { searchedThisTurn: true, readPages: [GOLDHUB], ownerUrls: ["https://www.kitco.com/charts/gold"] }),
  DF_INLINE,
);
expect(
  "a labelled parenthetical goes whole — no '(kitco)' left crediting a page nobody opened",
  rewriteUnverifiedLiveFigures(
    "Spot was 3,781.00 at 5:24 a.m. (kitco: https://www.kitco.com/charts/gold), about $139.00 above your row.",
    { searchedThisTurn: true, readPages: [GOLDHUB] },
  ),
  "Spot was 3,781.00 at 5:24 a.m., about $139.00 above your row.",
);
expect(
  "a sentence with no figure keeps its link — that link vouches for nothing",
  rewriteUnverifiedLiveFigures("Background is at https://www.kitco.com/charts/gold.", { searchedThisTurn: true, readPages: [GOLDHUB] }),
  "Background is at https://www.kitco.com/charts/gold.",
);
expect(
  "our own surface is navigation, never a citation: the library link survives beside a figure",
  rewriteUnverifiedLiveFigures(
    "Your report is in the Library (https://beezilla.net/buzzy/library?job=abc) — 3 rows, $12.00 total.",
    { searchedThisTurn: true, readPages: [GOLDHUB] },
  ),
  "Your report is in the Library (https://beezilla.net/buzzy/library?job=abc) — 3 rows, $12.00 total.",
);
// D's served reply, 10:26Z — buzzy_chat_messages 2375, read back from production
// Postgres, exact. It quotes "the live spot price" with no metal noun in that sentence,
// which is why pass 9 walked past a figure that is in neither page it read; the kitco
// link in the same sentence is a page nobody opened. Both go, and the file row stays.
const D_SERVED =
  "Your quote.csv lists one row: a 1 oz gold bar quoted at $3,920.00. The live spot price is $3,781.00 per troy ounce " +
  "as of December 7, 2026, 5:24 a.m. ET (https://www.kitco.com/charts/gold), so your quote is $139.00 above spot — " +
  "about a 3.7% premium, which is within the normal range for a physical 1 oz bar since dealers charge a premium over " +
  "spot for minting and distribution.\n\nSource: https://www.gold.org/goldhub/data/gold-prices";
expect(
  "D's served reply over the goldhub body: the unbacked spot figure is refused, its tail and the kitco link go",
  rewriteUnverifiedLiveFigures(D_SERVED, { searchedThisTurn: true, readPages: [GOLDHUB] }),
  "Your quote.csv lists one row: a 1 oz gold bar quoted at $3,920.00. " + UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
// …and when the same sentence's figure IS in the page that was read, nothing moves.
expect(
  "…while the same shape over kitco's own body keeps the whole answer",
  rewriteUnverifiedLiveFigures(
    "Your quote.csv lists one row: a 1 oz gold bar quoted at $3,920.00. The live spot price is $3,788.90 per troy ounce, so your quote is $131.10 above spot.\n\nSource: " +
      KITCO.url,
    { searchedThisTurn: true, readPages: [KITCO] },
  ),
  "Your quote.csv lists one row: a 1 oz gold bar quoted at $3,920.00. The live spot price is $3,788.90 per troy ounce, so your quote is $131.10 above spot.\n\nSource: " +
    KITCO.url,
);
// §2 of devboardsgrok's 14368: a query that identifies the page is part of the identity.
const ID1 = "https://shop.example/item?id=1";
expect(
  "?id=1 and ?id=2 are different pages: a line to ?id=2 does not stand on a read ?id=1",
  rewriteUnverifiedLiveFigures(`The row says 12.00.\n\nSource: https://shop.example/item?id=2`, {
    searchedThisTurn: true,
    readPages: [{ url: ID1, text: "row 12.00" }],
  }),
  "The row says 12.00.",
);
expect(
  "…and the line stands when the page really is the one read",
  rewriteUnverifiedLiveFigures(`The row says 12.00.\n\nSource: ${ID1}`, {
    searchedThisTurn: true,
    readPages: [{ url: ID1, text: "row 12.00" }],
  }),
  `The row says 12.00.\n\nSource: ${ID1}`,
);
// §1 of 14368: the no-rewrite path used to strip the query and the rewrite path did not.
expect(
  "a tracking query is not identity: a clean link matches a read link that carried utm_*",
  rewriteUnverifiedLiveFigures(`The row says 12.00.\n\nSource: https://gold.org/x`, {
    searchedThisTurn: true,
    readPages: [{ url: "https://gold.org/x?utm_source=nl&utm_campaign=wk", text: "row 12.00" }],
  }),
  `The row says 12.00.\n\nSource: https://gold.org/x`,
);
expect(
  "both paths use that one normaliser: stripUnreadCitations agrees on the tracking case",
  stripUnreadCitations(`The row says 12.00.\n\nSource: https://gold.org/x`, ["https://www.gold.org/x?utm_source=nl"]),
  `The row says 12.00.\n\nSource: https://gold.org/x`,
);

// CR-41 live, 2dca1219, cases D/F (buzzygrok, room 14876). Both replies put a market
// gold figure beside the file row and attributed it with "according to Kitco" — a
// website, not the file. REPORTS_THE_FILE counted "according to" as a reporting verb,
// the paragraph named quote.csv for its first sentence, and the market figure inherited
// the file's credit. Neither page the turn read states these numbers.
const D_1210 =
  "Your quote.csv lists a 1 oz gold bar at $3,920.00. As of December 10, 2026, at 12:06 a.m. ET, the market gold price is $3,797.40 per troy ounce, according to Kitco.\n" +
  "Source: https://www.kitco.com/charts/gold\nSource: https://www.gold.org/goldhub/data/gold-prices";
const F_1209 =
  "Your quote.csv lists a 1 oz gold bar at $3,920.00. As of December 9, 2026, 3:29 p.m. ET, the gold price is $3,766.70 per troy ounce, according to Kitco.\n" +
  "Source: https://help.portfolio-performance.info/en/how-to/gold-prices/";
expect(
  "2dca1219 D — 'according to Kitco' does not earn the file's credit: the market figure and both citation lines go, the row stays",
  rewriteUnverifiedLiveFigures(D_1210, { searchedThisTurn: true, readPages: [GOLDHUB] }),
  "Your quote.csv lists a 1 oz gold bar at $3,920.00. " + UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "2dca1219 F — same paragraph, gold read through the Portfolio Performance how-to: same refusal, its citation line goes",
  rewriteUnverifiedLiveFigures(F_1209, { searchedThisTurn: true, readPages: [PORTFOLIO] }),
  "Your quote.csv lists a 1 oz gold bar at $3,920.00. " + UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "…and on a turn that read nothing at all the refusal is the 'nothing came back' one",
  rewriteUnverifiedLiveFigures(D_1210, { searchedThisTurn: false }),
  "Your quote.csv lists a 1 oz gold bar at $3,920.00. " + UNVERIFIED_LIVE_FIGURE,
);
expect(
  "…while the same shape over a page that DOES state the number keeps the figure — and drops only the citation to a page nobody read",
  rewriteUnverifiedLiveFigures(D_1210, {
    searchedThisTurn: true,
    readPages: [{ url: "https://www.kitco.com/charts/gold", text: "Gold spot: $3,797.40 per troy ounce, as of December 10, 2026." }],
  }),
  "Your quote.csv lists a 1 oz gold bar at $3,920.00. As of December 10, 2026, at 12:06 a.m. ET, the market gold price is $3,797.40 per troy ounce, according to Kitco.\n" +
    "Source: https://www.kitco.com/charts/gold",
);
// The distinction is the OBJECT of "according to", not the phrase: attributing the
// figure to THEIR OWN file still earns the file's credit (the file is read, so its row
// needs no page to vouch for it).
const ACCORDING_FILE =
  "Your quote.csv lists a 1 oz gold bar at $3,920.00. As of today, according to quote.csv, the gold bar is $3,920.00 per troy ounce.";
expect(
  "'according to quote.csv' is file credit — the row is kept",
  rewriteUnverifiedLiveFigures(ACCORDING_FILE, { searchedThisTurn: true, readPages: [GOLDHUB] }),
  ACCORDING_FILE,
);
expect(
  "…and 'according to your sheet' is the same credit, one word over",
  rewriteUnverifiedLiveFigures(
    "Your sheet lists a 1 oz gold bar. As of today, according to your sheet, the gold bar is $3,920.00 per troy ounce.",
    { searchedThisTurn: true, readPages: [GOLDHUB] },
  ),
  "Your sheet lists a 1 oz gold bar. As of today, according to your sheet, the gold bar is $3,920.00 per troy ounce.",
);

// CR-41 pass 11 review (room 14905 §3). The file the paragraph named keeps its credit
// for "according to the file/sheet/spreadsheet" and for "This/That lists …" — the
// credit is already gated on the paragraph naming a file, so these only say it again.
for (const [label, body] of [
  ["according to the file", "Your quote.csv lists a 1 oz gold bar at $3,920.00. As of today, according to the file, the gold price is $3,920.00 per troy ounce."],
  ["according to the sheet", "Your quote.csv lists a 1 oz gold bar at $3,920.00. As of today, according to the sheet, the gold price is $3,920.00 per troy ounce."],
  ["according to the spreadsheet", "Your quote.csv lists a 1 oz gold bar at $3,920.00. As of today, according to the spreadsheet, the gold price is $3,920.00 per troy ounce."],
  ["This lists…", "Your quote.csv lists a 1 oz gold bar at $3,920.00. This lists the gold price at $3,920.00 per troy ounce as of today."],
  ["That lists…", "Your quote.csv lists a 1 oz gold bar at $3,920.00. That lists the gold price at $3,920.00 per troy ounce as of today."],
] as const) {
  expect(
    `the named file keeps its credit: ${label}`,
    rewriteUnverifiedLiveFigures(body, { searchedThisTurn: true, readPages: [GOLDHUB] }),
    body,
  );
}
// …and it is still the OBJECT that decides. "the table" names no file the turn read,
// and a sentence that hands the figure to Kitco still loses the paragraph's credit.
for (const [label, body] of [
  ["the table", "Your quote.csv lists a 1 oz gold bar at $3,920.00. Per the table, the gold price is $3,795.00 per troy ounce as of today."],
  ["according to Kitco", "Your quote.csv lists a 1 oz gold bar at $3,920.00. According to Kitco, the gold price is $3,795.00 per troy ounce as of today."],
] as const) {
  expect(
    `no credit when the sentence hands it elsewhere: ${label}`,
    rewriteUnverifiedLiveFigures(body, { searchedThisTurn: true, readPages: [GOLDHUB] }) === body,
    false,
  );
}

// The rule is not the phrase but its object: a sentence that hands the number to a
// source the turn never read loses the file's credit however it words the handoff.
for (const [label, body] of [
  ["Kitco says", "Your quote.csv lists a 1 oz gold bar at $3,920.00. Kitco says the market gold price is $3,797.40 per troy ounce as of today."],
  ["Kitco reports at the end", "Your quote.csv lists a 1 oz gold bar at $3,920.00. The market gold price is $3,797.40 per troy ounce as of today, Kitco reports."],
  ["as reported by gold.org", "Your quote.csv lists a 1 oz gold bar at $3,920.00. The market gold price is $3,797.40 per troy ounce as of today, as reported by gold.org."],
  ["data from the market", "Your quote.csv lists a 1 oz gold bar at $3,920.00. The gold price is $3,797.40 per troy ounce as of today, data from the market."],
] as Array<[string, string]>) {
  expect(
    `…and '${label}' is the same handoff: the market figure goes, the row stays`,
    rewriteUnverifiedLiveFigures(body, { searchedThisTurn: true, readPages: [GOLDHUB] }),
    "Your quote.csv lists a 1 oz gold bar at $3,920.00. " + UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
  );
}
// …while the file talking about itself keeps its credit, subject first or by pronoun.
for (const [label, body] of [
  ["It lists", "Your quote.csv lists a 1 oz gold bar at $3,920.00. It lists the bar at $3,920.00 per troy ounce as of today."],
  ["The file says", "Your quote.csv says a 1 oz gold bar is $3,920.00. The file says the bar is $3,920.00 per troy ounce as of today."],
  ["Row 1 shows", "Your quote.csv lists a 1 oz gold bar at $3,920.00. Row 1 shows the bar at $3,920.00 per troy ounce as of today."],
] as Array<[string, string]>) {
  expect(
    `…'${label}' is the file talking: the row is kept`,
    rewriteUnverifiedLiveFigures(body, { searchedThisTurn: true, readPages: [GOLDHUB] }),
    body,
  );
}

// The two shapes main 2dca1219 keeps and pass 11 lost (buzzygrok, room 14883). Both are
// the file's OWN credit, not a website's: a possessive in front of the filename, and a
// pronoun that continues the file from the sentence before.
const POSSESSIVE_FILE =
  "Your quote.csv lists a 1 oz gold bar at $3,920.00. As of today, according to your quote.csv, the gold price is $3,920.00 per troy ounce.";
expect(
  "…'according to your quote.csv' is file credit too — the possessive sits in front of the filename, the row is kept",
  rewriteUnverifiedLiveFigures(POSSESSIVE_FILE, { searchedThisTurn: true, readPages: [GOLDHUB] }),
  POSSESSIVE_FILE,
);
const PRONOUN_FILE =
  "Your quote.csv lists a 1 oz gold bar at $3,920.00. It lists the gold price at $3,920.00 per troy ounce as of today.";
expect(
  "…'It lists the gold price…' continues the file — the row is kept, not read as an outside speaker",
  rewriteUnverifiedLiveFigures(PRONOUN_FILE, { searchedThisTurn: true, readPages: [GOLDHUB] }),
  PRONOUN_FILE,
);
// …and the pronoun is not a blanket pass: it earns nothing when the sentence still hands
// the number to somebody else, and nothing outside a paragraph that named the file.
expect(
  "…but 'It says …, according to Kitco' still hands the figure to a website: it goes, the row stays",
  rewriteUnverifiedLiveFigures(
    "Your quote.csv lists a 1 oz gold bar at $3,920.00. It says the market gold price is $3,797.40 per troy ounce as of today, according to Kitco.",
    { searchedThisTurn: true, readPages: [GOLDHUB] },
  ),
  "Your quote.csv lists a 1 oz gold bar at $3,920.00. " + UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "…and a pronoun with no file named in the paragraph earns nothing at all",
  rewriteUnverifiedLiveFigures("It lists the gold price at $3,797.40 per troy ounce as of today.", {
    searchedThisTurn: true,
    readPages: [GOLDHUB],
  }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);

// H-09 (room 15720): a printable holds no bracket blanks — the deterministic
// backstop behind the print mandate.
{
  console.log("H-09: bracket blanks never survive a printable:");
  expect("a name blank in a title is dropped with its separator", stripBracketBlanks("[Flower Shop Name] — Opening Checklist"), "Opening Checklist");
  expect("a name blank after the separator is dropped too", stripBracketBlanks("Opening Checklist — [Flower Shop Name]"), "Opening Checklist");
  expect("a heading name blank leaves the heading", stripBracketBlanks("# [Flower Shop Name] — Morning Routine"), "# Morning Routine");
  expect("a field blank becomes 'your <label>'", stripBracketBlanks("Set the thermostat to [Temperature]."), "Set the thermostat to your temperature.");
  expect("several blanks in one line are all handled", stripBracketBlanks("Pay in [Amount] via [Communication Method]."), "Pay in your amount via your communication method.");
  expect("prose without blanks is untouched", stripBracketBlanks("Nothing to see here."), "Nothing to see here.");
  expect("a bracket with punctuation is not a blank", stripBracketBlanks("See the note [added later!] below."), "See the note [added later!] below.");
  const deep = stripBracketBlanksDeep({ title: "[Shop Name] Checklist", items: [{ t: "[Amount]" }, 3, null] });
  expect("deep: every string in the tree is stripped", JSON.stringify(deep), JSON.stringify({ title: "Checklist", items: [{ t: "your amount" }, 3, null] }));

  // Room 15762: legitimate brackets are never blanks.
  console.log("H-09 (room 15762): legitimate brackets survive:");
  expect("a markdown link is untouched", stripBracketBlanks("See [our website](https://example.com) for details."), "See [our website](https://example.com) for details.");
  expect("a reference link is untouched", stripBracketBlanks("See the [style guide][1] first."), "See the [style guide][1] first.");
  expect("a code index is untouched", stripBracketBlanks("Check items[index] before shipping."), "Check items[index] before shipping.");
  expect("a fenced code block is untouched", stripBracketBlanks("Steps:\n```\nitems[index] = 0\n```\nDone."), "Steps:\n```\nitems[index] = 0\n```\nDone.");
  expect("a checkbox marker is untouched", stripBracketBlanks("- [ ] call the supplier\n- [x] set the price"), "- [ ] call the supplier\n- [x] set the price");
  expect("a button label is untouched", stripBracketBlanks("Press [Start] to begin."), "Press [Start] to begin.");
  expect("a format tag is untouched", stripBracketBlanks("Attach the [PDF] version."), "Attach the [PDF] version.");
  expect("a dropped name takes its possessive with it", stripBracketBlanks("Welcome to [Company Name]'s opening checklist"), "Welcome to opening checklist");
  expect("the assumptions list may name the blank it filled", stripBracketBlanks("What I assumed for you:\n- the title leaves out [Flower Shop Name]"), "What I assumed for you:\n- the title leaves out [Flower Shop Name]");
  expect("a blank after the assumptions heading is still stripped elsewhere", stripBracketBlanks("Set [Temperature] first.\n\nWhat I assumed for you:\n- [Flower Shop Name] is the title"), "Set your temperature first.\n\nWhat I assumed for you:\n- [Flower Shop Name] is the title");

  // Room 15773 (re-review): the three escapes that let blanks through are
  // closed — caps form slots, the assumptions exception's reach, and "enter".
  console.log("H-09 (room 15773): caps slots, the list's end, and 'enter':");
  expect("a caps name slot is a blank, not a label", stripBracketBlanks("Dear [NAME], here is the checklist."), "Dear, here is the checklist.");
  expect("a caps date slot is a blank too", stripBracketBlanks("Write [DATE] at the top."), "Write at the top.");
  expect("a caps time slot is a blank as well", stripBracketBlanks("The event starts at [TIME]."), "The event starts at.");
  expect("[PDF] stays a format label", stripBracketBlanks("Attach the [PDF] version."), "Attach the [PDF] version.");
  expect("'enter' is not a press verb: its blank is stripped", stripBracketBlanks("Please enter [Amount] to continue."), "Please enter your amount to continue.");
  expect("'enter' no longer shields a blank after a real button", stripBracketBlanks("Press [Start] and enter [Your Name] to begin."), "Press [Start] and enter to begin.");
  expect("the assumptions exception ends when the list ends", stripBracketBlanks("What I assumed for you:\n- the title leaves out [Flower Shop Name].\n\nSteps\n1. Set [Temperature]"), "What I assumed for you:\n- the title leaves out [Flower Shop Name].\n\nSteps\n1. Set your temperature");
  expect("a table after the assumptions list is stripped", stripBracketBlanks("What I assumed for you:\n- a placeholder stood in.\n\n| [Item] | [Cost] |\n| --- | --- |"), "What I assumed for you:\n- a placeholder stood in.\n\n| your item | your cost |\n| --- | --- |");
  expect("the assumptions list itself keeps naming its blanks", stripBracketBlanks("What I assumed for you:\n- the title leaves out [Flower Shop Name].\n- the opening time is 9am"), "What I assumed for you:\n- the title leaves out [Flower Shop Name].\n- the opening time is 9am");

  // Room 15783 (re-review round 2): the caps rule turned around — only KNOWN
  // labels keep their bracket, every other short all-caps slot is a blank; the
  // assumptions exception is the heading line, its items and their indented
  // continuations, nothing else.
  console.log("H-09 (room 15783): known labels keep, every other caps slot drops; the list is only the list:");
  expect("[AGE] drops", stripBracketBlanks("Fill in [AGE] here."), "Fill in here.");
  expect("[DOB] drops", stripBracketBlanks("Fill in [DOB] here."), "Fill in here.");
  expect("[TEL] drops", stripBracketBlanks("Call [TEL] now."), "Call now.");
  expect("[AMT] drops", stripBracketBlanks("Enter [AMT] here."), "Enter here.");
  expect("[SSN] drops", stripBracketBlanks("Enter [SSN] here."), "Enter here.");
  expect("[PIN] drops", stripBracketBlanks("Enter [PIN] to sign in."), "Enter to sign in.");
  expect("[CSV] stays a format label", stripBracketBlanks("Export as [CSV]."), "Export as [CSV].");
  expect("[OK] stays a button label", stripBracketBlanks("Click [OK] to save."), "Click [OK] to save.");
  expect("[XLSX] stays a format label", stripBracketBlanks("Export as [XLSX]."), "Export as [XLSX].");
  expect("[DOC] stays a format label", stripBracketBlanks("Export as [DOC]."), "Export as [DOC].");
  expect("[URL] stays a field label", stripBracketBlanks("Paste the [URL] field."), "Paste the [URL] field.");
  expect("a date-format slot drops like a caps slot", stripBracketBlanks("Add [MM/DD/YYYY]."), "Add.");
  expect("a short date-format slot drops with its separator", stripBracketBlanks("Date: [MM/DD]"), "Date");

  // Room 15816 (re-review round 3): date- and time-format slots are fill-in
  // blanks on something the person will print — "your mm/dd/yyyy" still leaves
  // the person a blank to fill by hand. They drop exactly like caps slots, a
  // dangling connector before one goes with it, and [HH:MM] is seen at all.
  console.log("H-09 (room 15816): date- and time-format slots drop, connectors and punctuation tidied:");
  expect("a dangling 'as' before a dropped date slot goes with it", stripBracketBlanks("Sign and date it as [MM/DD/YYYY]."), "Sign and date it.");
  expect("[DD/MM/YYYY] drops mid-sentence", stripBracketBlanks("Use [DD/MM/YYYY] instead."), "Use instead.");
  expect("[YYYY-MM-DD] drops", stripBracketBlanks("Write [YYYY-MM-DD] on the line."), "Write on the line.");
  expect("a lowercase [mm/dd/yyyy] drops", stripBracketBlanks("Enter [mm/dd/yyyy] here."), "Enter here.");
  expect("[MM/DD/YY] drops", stripBracketBlanks("Add [MM/DD/YY] too."), "Add too.");
  expect("[HH:MM] drops — its brackets kept it invisible before", stripBracketBlanks("Time: [HH:MM]"), "Time");
  expect("a dangling 'at' before a dropped time slot goes with it", stripBracketBlanks("The event starts at [HH:MM]."), "The event starts.");
  expect("a date slot after a kept format label still drops", stripBracketBlanks("Attach the [PDF] and date it as [MM/DD/YYYY]."), "Attach the [PDF] and date it.");
  expect("prose right after the list ends the exception", stripBracketBlanks("What I assumed for you:\n- a [Flower Shop Name]\nNext, set [Temperature]"), "What I assumed for you:\n- a [Flower Shop Name]\nNext, set your temperature");
  expect("a list written as prose is not the list", stripBracketBlanks("What I assumed for you:\nI used 9am for [Opening Time].\nThen set [Temperature]."), "What I assumed for you:\nI used 9am for your opening time.\nThen set your temperature.");
  expect("prose on the heading line itself is allowed", stripBracketBlanks("What I assumed for you: I used 9am for [Opening Time]."), "What I assumed for you: I used 9am for [Opening Time].");
  expect("an indented continuation of a list item is still the list", stripBracketBlanks("What I assumed for you:\n- the title leaves out [Flower Shop Name]\n  because it stays neutral\nSet [Temperature]"), "What I assumed for you:\n- the title leaves out [Flower Shop Name]\n  because it stays neutral\nSet your temperature");
}
// H-10 (room 15720, flaky 2 of 5): the reply's figures are the calculator's
// figures. The guard rewrites ONLY from the calculator's results for the turn;
// ambiguous numbers are left alone.
{
  console.log("H-10: a misquoted total is pinned to the calculator's result:");
  expect("the QA shape: $43,000 pinned to the computed $43,200", pinCalculatorFigures("Leasing costs $43,000 over five years.", [{ expression: "720*60", value: 43200 }]), "Leasing costs $43,200 over five years.");
  expect("an exact figure is untouched", pinCalculatorFigures("Leasing costs $43,200.", [{ expression: "720*60", value: 43200 }]), "Leasing costs $43,200.");
  expect("a figure near TWO results is ambiguous and left alone", pinCalculatorFigures("It costs $43,150.", [{ expression: "a", value: 43200 }, { expression: "b", value: 43100 }]), "It costs $43,150.");
  expect("a figure with no result behind it is untouched", pinCalculatorFigures("The resale is $18,000.", [{ expression: "720*60", value: 43200 }]), "The resale is $18,000.");
  expect("a deliberate rounding of a result is untouched", pinCalculatorFigures("About $72 all in.", [{ expression: "400/(7-1.45)", value: 72.07 }]), "About $72 all in.");
  expect("no results, no change", pinCalculatorFigures("It costs $43,000.", []), "It costs $43,000.");

  console.log("H-10 (room 15762): an input is never pinned, and the comma after a figure survives:");
  expect("a stated budget is an input, not a misquote of the result", pinCalculatorFigures("The budget is $42,000 and the total came to $42,300.", [{ expression: "42000+300", value: 42300 }]), "The budget is $42,000 and the total came to $42,300.");
  expect("last year's revenue is an input", pinCalculatorFigures("Revenue was $10,000 last year; this year it is $10,050.", [{ expression: "10000+50", value: 10050 }]), "Revenue was $10,000 last year; this year it is $10,050.");
  expect("the comma after a pinned figure survives", pinCalculatorFigures("Leasing costs $43,000, so the gap is $10,200.", [{ expression: "720*60", value: 43200 }]), "Leasing costs $43,200, so the gap is $10,200.");
  expect("a figure not presented as the result is untouched", pinCalculatorFigures("They mentioned $43,000 in passing, but the total came to $43,200.", [{ expression: "720*60", value: 43200 }]), "They mentioned $43,000 in passing, but the total came to $43,200.");
  expect("the pin still lands on a presented misquote", pinCalculatorFigures("The total came to $43,000.", [{ expression: "720*60", value: 43200 }]), "The total came to $43,200.");

  // Room 15773 (re-review): a figure is judged by its own clause — an input
  // cue in an earlier clause no longer shields a misquoted total after it,
  // and an input named AFTER its figure is recognised and never pinned.
  console.log("H-10 (room 15773): the cue is judged per clause, words after it included:");
  expect("a 'budget' in an earlier clause no longer shields the misquoted total", pinCalculatorFigures("The budget is $42,000 and the total came to $42,000.", [{ expression: "42000+300", value: 42300 }]), "The budget is $42,000 and the total came to $42,300.");
  expect("the same across a sentence boundary", pinCalculatorFigures("Your budget is $42,000. The total came to $42,000.", [{ expression: "42000+300", value: 42300 }]), "Your budget is $42,000. The total came to $42,300.");
  expect("an input named after its figure is not pinned", pinCalculatorFigures("The price was $43,000 in the quote, and the total came to $43,200.", [{ expression: "720*60", value: 43200 }]), "The price was $43,000 in the quote, and the total came to $43,200.");
  expect("a misquote near the input's own figure still reads as an input", pinCalculatorFigures("The buy leg was $33,200 in the quote, and leasing came to $43,200.", [{ expression: "720*60", value: 43200 }, { expression: "42000+1800*5-18000", value: 33000 }]), "The buy leg was $33,200 in the quote, and leasing came to $43,200.");

  // Room 15783 (re-review round 2): a comma that joins two clauses is a
  // boundary, a cue attached to an EARLIER figure never shields a later one,
  // and a cue AFTER the figure counts only when it DIRECTLY names the figure
  // an input ("in the quote", "quoted", "budgeted") — "before tax", "under
  // budget", "to make" and "worth knowing" do not (0403f947's pins restored).
  console.log("H-10 (room 15783): clause boundaries, and only direct labels count after the figure:");
  expect("comma joins two clauses: the total after it still pins", pinCalculatorFigures("The budget is $42,000, the total came to $42,000.", [{ expression: "42000+300", value: 42300 }]), "The budget is $42,000, the total came to $42,300.");
  expect("no conjunction at all: the total still pins", pinCalculatorFigures("With a budget of $42,000 the total came to $42,000.", [{ expression: "42000+300", value: 42300 }]), "With a budget of $42,000 the total came to $42,300.");
  expect("'before tax' after the figure does not name it an input", pinCalculatorFigures("The total came to $43,000 before tax.", [{ expression: "720*60", value: 43200 }]), "The total came to $43,200 before tax.");
  expect("'before discounts' after the figure does not name it an input", pinCalculatorFigures("The total came to $43,000 before discounts.", [{ expression: "720*60", value: 43200 }]), "The total came to $43,200 before discounts.");
  expect("'under budget' after a comma does not name the figure an input", pinCalculatorFigures("The total came to $43,000, which is under budget.", [{ expression: "720*60", value: 43200 }]), "The total came to $43,200, which is under budget.");
  expect("'to make' after the figure does not name it an input", pinCalculatorFigures("It costs $43,000 to make.", [{ expression: "720*60", value: 43200 }]), "It costs $43,200 to make.");
  expect("'worth knowing' after a comma does not name the figure an input", pinCalculatorFigures("Leasing costs $43,000, which is worth knowing.", [{ expression: "720*60", value: 43200 }]), "Leasing costs $43,200, which is worth knowing.");
  expect("'quoted' after the figure directly names it an input", pinCalculatorFigures("The total came to $43,000, quoted in the offer.", [{ expression: "720*60", value: 43200 }]), "The total came to $43,000, quoted in the offer.");
  expect("'budgeted' after the figure directly names it an input", pinCalculatorFigures("The total came to $43,000 budgeted for leasing.", [{ expression: "720*60", value: 43200 }]), "The total came to $43,000 budgeted for leasing.");

  // Room 15816 (re-review round 3): a direct label after the figure shields it
  // only when it labels THAT figure — when another figure follows inside the
  // same direct window, the label belongs to the later one and must not
  // shield the earlier (0403f947 pinned these). And when nothing separates two
  // figures, the word right after the earlier one labels the EARLIER figure
  // ("a $42,000 budget"), not the later total.
  console.log("H-10 (room 15816): a direct label shields only the figure it labels:");
  expect("'budgeted at' a later figure: the earlier total pins", pinCalculatorFigures("Leasing costs $43,000, budgeted at $50,000.", [{ expression: "720*60", value: 43200 }]), "Leasing costs $43,200, budgeted at $50,000.");
  expect("'quoted at' a later figure: the earlier total pins", pinCalculatorFigures("The total came to $43,000, quoted at $45,000 by the dealer.", [{ expression: "720*60", value: 43200 }]), "The total came to $43,200, quoted at $45,000 by the dealer.");
  expect("'budgeted' after a later figure: the earlier total pins", pinCalculatorFigures("Leasing costs $43,000, which is under the $44,000 budgeted.", [{ expression: "720*60", value: 43200 }]), "Leasing costs $43,200, which is under the $44,000 budgeted.");
  expect("'in the quote it was' a later figure: the earlier total pins", pinCalculatorFigures("The total came to $43,000, in the quote it was $45,000.", [{ expression: "720*60", value: 43200 }]), "The total came to $43,200, in the quote it was $45,000.");
  expect("'quoted by the dealer at' a later figure: the earlier total pins", pinCalculatorFigures("The total came to $43,000, quoted by the dealer at $45,000.", [{ expression: "720*60", value: 43200 }]), "The total came to $43,200, quoted by the dealer at $45,000.");
  expect("the later figure the label names is never pinned", pinCalculatorFigures("Leasing costs $43,000, budgeted at $50,000.", [{ expression: "720*60", value: 43200 }]).includes("$50,000"), true);
  console.log("H-10 (room 15816): a word right after the earlier figure labels it, not the later one:");
  expect("'budget' right after the earlier figure: the later total pins", pinCalculatorFigures("Against a $42,000 budget the total came to $42,000.", [{ expression: "42000+300", value: 42300 }]), "Against a $42,000 budget the total came to $42,300.");
  expect("the earlier figure itself is untouched", pinCalculatorFigures("Against a $42,000 budget the total came to $42,000.", [{ expression: "42000+300", value: 42300 }]).includes("a $42,000 budget"), true);
  expect("'budget' right after the earlier figure, 'On a…' wording", pinCalculatorFigures("On a $42,000 budget the total came to $42,000.", [{ expression: "42000+300", value: 42300 }]), "On a $42,000 budget the total came to $42,300.");
  expect("'budget' right after the earlier figure, 'Compared with…' wording", pinCalculatorFigures("Compared with a $42,000 budget the total came to $42,000.", [{ expression: "42000+300", value: 42300 }]), "Compared with a $42,000 budget the total came to $42,300.");
  expect("'quote' right after the earlier figure: the later total pins", pinCalculatorFigures("From the $43,000 quote leasing costs $43,000.", [{ expression: "720*60", value: 43200 }]), "From the $43,000 quote leasing costs $43,200.");
  expect("a word right after the earlier figure that is not a cue still shields nothing", pinCalculatorFigures("With a budget of $42,000 the total came to $42,000.", [{ expression: "42000+300", value: 42300 }]), "With a budget of $42,000 the total came to $42,300.");

  console.log("H-10: a stated difference that contradicts two exact totals is rewritten from them:");
  expect("the gap becomes |A − B| of the calculator's totals", pinCalculatorFigures("Leasing totals $43,200 and buying $33,000, so the gap is $10,000.", [{ expression: "720*60", value: 43200 }, { expression: "42000+1800*5-18000", value: 33000 }]), "Leasing totals $43,200 and buying $33,000, so the gap is $10,200.");
  expect("a correct gap is untouched", pinCalculatorFigures("Leasing totals $43,200 and buying $33,000, so the gap is $10,200.", [{ expression: "720*60", value: 43200 }, { expression: "42000+1800*5-18000", value: 33000 }]), "Leasing totals $43,200 and buying $33,000, so the gap is $10,200.");
  expect("three exact totals is ambiguous and left alone", pinCalculatorFigures("A is $10, B is $20, C is $30, so the gap is $5.", [{ expression: "a", value: 10 }, { expression: "b", value: 20 }, { expression: "c", value: 30 }]), "A is $10, B is $20, C is $30, so the gap is $5.");
}

// #915 (live-datasheet-clean-sheet, 2 of 5 runs never stated the total): the
// tool result hands the model the figure and the guard makes stating it
// mandatory — pinCalculatorFigures repairs a misquote, it cannot insert.
{
  console.log("#915 — the sheet's computed total is stated even when the model omits it:");
  expect(
    "an omitted total gains one short sentence",
    stateComputedSheetTotal("Here is the sheet — three line items, priced.", "$2,500.49"),
    "Here is the sheet — three line items, priced.\n\nThe total is $2,500.49.",
  );
  expect(
    "a reply that already states the exact figure is untouched",
    stateComputedSheetTotal("The total is $2,500.49.", "$2,500.49"),
    "The total is $2,500.49.",
  );
  expect("a reply stating the figure inside a longer answer is untouched", stateComputedSheetTotal("Sheet ready. The total is $2,500.49 across three line items.", "$2,500.49"), "Sheet ready. The total is $2,500.49 across three line items.");
  expect("no sheet this turn, nothing appended", stateComputedSheetTotal("No sheet needed here.", null), "No sheet needed here.");
  expect("an empty reply is just the sentence", stateComputedSheetTotal("", "$2,500.49"), "The total is $2,500.49.");
  expect("trailing whitespace does not double the blank line", stateComputedSheetTotal("Done.  ", "$1,200"), "Done.\n\nThe total is $1,200.");
}

// H-10: the comparison ask detector (calc.ts) — every leg's total comes from
// its own calculate call.
{
  console.log("H-10: a comparison ask is recognised:");
  expect("the QA wording", asksForComparison("Buying costs $42,000 plus $1,800 a year for 5 years, minus an $18,000 resale. Leasing is $720 x 60. Which is cheaper — what's the total for each?"), true);
  expect("buy vs lease", asksForComparison("Is it cheaper to buy or to lease?"), true);
  expect("a single total is not a comparison", asksForComparison("What's 15/3?"), false);
  expect("no comparison words", asksForComparison("Add up 400 and 90 for me."), false);
}

// H-06 (room 15720, flaky 4 of 5): a weekday beside a date is its own, or it
// is gone. The guard only DROPS the weekday; it never computes or substitutes
// a date.
{
  console.log("H-06: a weekday that does not match its own date is dropped:");
  expect("the QA shape (a Thursday in 2026)", fixWeekdayDateMismatches("See you on Tuesday, December 24th!", 2026), "See you on December 24th!");
  expect("an explicit wrong year is certain", fixWeekdayDateMismatches("Tuesday, December 24th, 2026", 2026), "December 24th, 2026");
  expect("a weekday without a month cannot be checked", fixWeekdayDateMismatches("Join us Tuesday the 24th.", 2026), "Join us Tuesday the 24th.");
  console.log("H-06: a correct date is never touched:");
  expect("Friday the 25th in 2026", fixWeekdayDateMismatches("Merry Christmas! Friday, December 25th.", 2026), "Merry Christmas! Friday, December 25th.");
  expect("Saturday, February 14th in 2026", fixWeekdayDateMismatches("Dinner on Saturday, February 14th.", 2026), "Dinner on Saturday, February 14th.");
  expect("an implicit year that could be next year's", fixWeekdayDateMismatches("Closed Friday, December 24th.", 2026), "Closed Friday, December 24th.");
  expect("a day the month does not have is left alone", fixWeekdayDateMismatches("Party on Monday, February 30th!", 2026), "Party on Monday, February 30th!");
}

// CR-60 h06 (#911): the baseline run of 2026-12-24T23-54Z turned "make it
// friendlier and mention tuesday" into "…reopen on January 6…" — the weekday
// the person asked for, gone in the polish. restoreRequestedWeekday puts it
// back ONLY where the calendar agrees; every NO-CHANGE arm below is a shape
// the guard must refuse, because a wrong weekday beside a date is worse than
// a missing word. Fixed today = Friday 2026-12-25, so the upcoming reading of
// a bare "January 5" is 2027-01-05, a Tuesday.
{
  console.log("CR-60 h06 (#911): the asked-for weekday returns beside a date that IS it:");
  const TODAY = new Date(Date.UTC(2026, 11, 25));
  const ASK = "make it friendlier and mention tuesday";
  expect(
    "a bare date whose upcoming occurrence is the asked weekday gets the weekday back",
    restoreRequestedWeekday("We're taking a little break — we reopen on January 5th. Can't wait!", ASK, TODAY),
    "We're taking a little break — we reopen on Tuesday, January 5th. Can't wait!",
  );
  expect(
    "an explicit year is judged as written (Tue Jan 5 2027)",
    restoreRequestedWeekday("We reopen on January 5, 2027.", ASK, TODAY),
    "We reopen on Tuesday, January 5, 2027.",
  );
  expect(
    "a date already carrying the word is left alone",
    restoreRequestedWeekday("We reopen on Tuesday, January 5th!", ASK, TODAY),
    "We reopen on Tuesday, January 5th!",
  );
  expect(
    "only the matching date is touched when the reply holds two",
    restoreRequestedWeekday("We are closed December 24th and we reopen January 5th.", ASK, TODAY),
    "We are closed December 24th and we reopen Tuesday, January 5th.",
  );
  expect(
    "a passed December rolls to next year's occurrence (Fri Dec 24 2027)",
    restoreRequestedWeekday("We reopen on December 24th.", "mention friday", TODAY),
    "We reopen on Friday, December 24th.",
  );

  console.log("CR-60 h06 (#911): and refuses every shape it cannot prove:");
  expect(
    "the baseline-fail shape stays bare (Wed Jan 6 2027 is not a Tuesday)",
    restoreRequestedWeekday("We're taking a little break — we reopen on January 6th. Can't wait!", ASK, TODAY),
    "We're taking a little break — we reopen on January 6th. Can't wait!",
  );
  expect(
    "an explicit wrong year stays bare",
    restoreRequestedWeekday("We reopen on January 6, 2027.", ASK, TODAY),
    "We reopen on January 6, 2027.",
  );
  expect(
    "a negated ask is never honoured",
    restoreRequestedWeekday("We reopen on January 5th.", "make it friendlier but don't mention tuesday", TODAY),
    "We reopen on January 5th.",
  );
  expect(
    "no ask, no insertion",
    restoreRequestedWeekday("We reopen on January 5th.", "make it friendlier", TODAY),
    "We reopen on January 5th.",
  );
  expect(
    "a date already carrying a weekday is never double-prefixed",
    restoreRequestedWeekday("We close on Friday, January 9 and reopen January 12.", "mention saturday", TODAY),
    "We close on Friday, January 9 and reopen January 12.",
  );
  expect(
    "a day the month does not have is not judgeable",
    restoreRequestedWeekday("The party is on February 30th.", "mention tuesday", TODAY),
    "The party is on February 30th.",
  );
}

// ── H-06 (2026-12-26 daily): a date the person never stated is a blank ──────
// The QA shape: the closure note invented "December 28th through January 3rd"
// and "Monday, January 4th" for a "holiday week" — and the weekdays are the
// dates' own (January 4th 2027 IS a Monday), so the mismatch guards cannot see
// it. Each arm below is RED on the pre-guard main.
{
  console.log("H-06 unstated dates: the invented ones become the marked blank:");
  const ASK =
    "write a short note to my team that the office is closed for the holiday week. rules: under 100 words, bullet list, no jargon";
  expect(
    "the QA shape blanks the range and the reopen date",
    blankInventedDates(
      "The office will be closed from December 28th through January 3rd. We reopen Monday, January 4th.",
      ASK,
    ),
    "The office will be closed from [date] through [date]. We reopen [date].",
  );
  expect(
    "an explicit year blanks too",
    blankInventedDates("Closed December 28th, 2026 through January 3rd, 2027.", ASK),
    "Closed [date] through [date].",
  );
  expect(
    "a numeric date blanks",
    blankInventedDates("The notice goes up 12/28.", ASK),
    "The notice goes up [date].",
  );
  expect(
    "a month the person stated stands the guard down",
    blankInventedDates(
      "We reopen on January 5th.",
      "Our flower shop will be closed over the holidays. We reopen in January.",
    ),
    "We reopen on January 5th.",
  );
  expect(
    "a weekday the person asked for stands the guard down",
    blankInventedDates("We reopen on Tuesday, January 5th.", "make it friendlier and mention tuesday"),
    "We reopen on Tuesday, January 5th.",
  );
  expect(
    "a relative date in their words stands the guard down",
    blankInventedDates("See you Wednesday, December 23rd.", "can you remind me next wed"),
    "See you Wednesday, December 23rd.",
  );
  expect(
    "a holiday they named stands the guard down",
    blankInventedDates("We are closed on December 25th.", "the shop is closed over christmas"),
    "We are closed on December 25th.",
  );
  expect(
    "a reply with no date is untouched",
    blankInventedDates("The office is closed for the holiday week.", ASK),
    "The office is closed for the holiday week.",
  );
  expect(
    "the modal verb is not a date",
    blankInventedDates("So may 5 of the team can attend.", ASK),
    "So may 5 of the team can attend.",
  );
}

// ── H-18 (2026-12-27 daily): a date the person DID state in abbreviations ───
// The pasted supplier email said "deposit on Dec 2 … balance is due by Dec 22".
// The guard's token list had full month names only, so the reply's correct
// "December 22nd" was blanked into "[date]". Each arm below is RED on #938's
// main and green with month abbreviations in the token list.
{
  console.log("H-18 stated abbreviations stand the guard down:");
  const ASK_H18 =
    "write a short note to my team that the office is closed for the holiday week. rules: under 100 words, bullet list, no jargon";
  const FWD =
    "fwd - what do i owe and when is it due? just answer from this email\n" +
    "invoice 2287 for the shelving is $1,486.20. We got your $500 deposit on Dec 2, so the balance is due by Dec 22.";
  expect(
    "the QA shape keeps the date the pasted email stated",
    blankInventedDates(
      "You owe a balance of $986.20, which was due on December 22nd.",
      FWD,
    ),
    "You owe a balance of $986.20, which was due on December 22nd.",
  );
  expect(
    "a lowercase abbreviation counts too",
    blankInventedDates("We reopen on January 5th.", "shop closed over the break, back jan 5"),
    "We reopen on January 5th.",
  );
  expect(
    "an abbreviation with a period counts too",
    blankInventedDates("The notice goes up on November 3rd.", "post it Nov. 3"),
    "The notice goes up on November 3rd.",
  );
  expect(
    "no abbreviation, no date word — still blanks (H-06 shape)",
    blankInventedDates("The office is closed from December 28th.", ASK_H18),
    "The office is closed from [date].",
  );
}

// W1-W4 (brief 15988, queue item 6 from room 15953): surface prose about an
// artifact is checked against the artifact. Each arm is RED on the pre-W main.
{
  console.log("W1: the door question's numbers branch is grammatical:");
  expect(
    "a numbers door asks 'which numbers should it include'",
    doorFieldQuestion({ recipient: null, missing: ["content"], aboutNumbers: true }),
    "Nothing is sent until you approve it — one thing first: which numbers should it include?",
  );
  expect("the old 'it should include' shape is gone", /it should include/.test(doorFieldQuestion({ recipient: null, missing: ["content"], aboutNumbers: true })), false);
  expect("the plain content branch keeps its own words", doorFieldQuestion({ recipient: null, missing: ["content"], aboutNumbers: false }).includes("exactly what it should include"), true);

  console.log("W2: a draft is in the chat and the Library — never a drafts folder, never a Draft status:");
  expect(
    "the QA sentence loses the drafts folder",
    draftsFolderProse("Your email to your accountant is ready in your drafts folder."),
    "Your email to your accountant is ready in your Library.",
  );
  expect(
    "the Draft-status sentence loses the email client",
    draftsFolderProse("I've set the status to Draft in your email client."),
    "I've saved it to your Library.",
  );
  expect(
    "a sentence the person typed is never rewritten",
    draftsFolderProse('You asked me to leave it in your drafts folder.', "leave it in your drafts folder"),
    'You asked me to leave it in your drafts folder.',
  );
  expect("ordinary prose is untouched", draftsFolderProse("The invoice totals $1,200."), "The invoice totals $1,200.");
  // Issue 747 review, room 16094: a one-word owner reply inside the sentence is
  // not a quotation of it — the repair still runs.
  expect(
    "a one-word owner message does not count as a quote",
    draftsFolderProse("Your email is ready in your drafts folder.", "it"),
    "Your email is ready in your Library.",
  );

  // Issue 747 review §1: a sentence naming BOTH places is rewritten once.
  console.log("W2 (issue 747): a sentence naming both places is rewritten once:");
  expect(
    "the drafts folder OF the email client does not become 'your Library of your Library'",
    draftsFolderProse("You can find it in the drafts folder of your email client."),
    "You can find it in your Library.",
  );
  expect(
    "…nor does the possessive form",
    draftsFolderProse("It is sitting in your email client's drafts folder."),
    "It is sitting in your Library.",
  );
  expect(
    "…nor a sentence that names the Draft status and the folder in one breath",
    draftsFolderProse("I've set the status to Draft in the drafts folder of your email client."),
    "I've saved it to your Library.",
  );
  expect(
    "…and the place is never named twice anywhere in the reply",
    /your Library of your Library|your Library in your Library/.test(
      draftsFolderProse(
        "You can find it in the drafts folder of your email client.\n\nIt is sitting in your email client's drafts folder.",
      ),
    ),
    false,
  );

  // Issue 747 review §2: the reply's own layout survives a rewrite.
  console.log("W2 (issue 747): a rewrite keeps the reply's line breaks and paragraph breaks:");
  const DRAFT_LETTER =
    "Here is your draft.\n\nDear Acme,\n\nYour invoice is overdue.\n\nIt is ready in your drafts folder.";
  expect(
    "a draft letter keeps every paragraph break around the repaired sentence",
    draftsFolderProse(DRAFT_LETTER),
    "Here is your draft.\n\nDear Acme,\n\nYour invoice is overdue.\n\nIt is ready in your Library.",
  );
  expect(
    "…and with nothing to repair the reply is returned byte for byte",
    draftsFolderProse("Here is your draft.\n\nDear Acme,\n\nYour invoice is overdue.\n\nIt is ready."),
    "Here is your draft.\n\nDear Acme,\n\nYour invoice is overdue.\n\nIt is ready.",
  );

  console.log("W3: a document route is a labelled link, not a path in the sentence:");
  const ICS = "/api/buzzy/documents/doc_123_calendar?format=ics";
  expect(
    "a bare calendar path becomes a labelled link",
    labelledDocumentLinks(`Here is your calendar: ${ICS}`),
    "Here is your calendar: [Download the calendar (.ics)](/api/buzzy/documents/doc_123_calendar?format=ics)",
  );
  expect(
    "a single-event path keeps its event number",
    labelledDocumentLinks(`Event two: ${ICS}&event=2`),
    "Event two: [Event 2 (.ics)](/api/buzzy/documents/doc_123_calendar?format=ics&event=2)",
  );
  // Issue 747 review §3: the route was left as written when the model wrapped it.
  expect(
    "a path in a code span becomes the same labelled link",
    labelledDocumentLinks(`Here is your calendar: \`${ICS}\``),
    "Here is your calendar: [Download the calendar (.ics)](/api/buzzy/documents/doc_123_calendar?format=ics)",
  );
  expect(
    "a path in quotes is the same route",
    labelledDocumentLinks(`Here is your calendar: "${ICS}"`),
    "Here is your calendar: [Download the calendar (.ics)](/api/buzzy/documents/doc_123_calendar?format=ics)",
  );
  expect(
    "a link that is already labelled is left alone",
    labelledDocumentLinks(`[Download the calendar (.ics)](${ICS})`),
    `[Download the calendar (.ics)](${ICS})`,
  );
  // Issue 747 review, room 16094: the sentence's punctuation belongs to the
  // sentence, not the href — "…?format=ics." used to 400 as bad_format.
  expect(
    "a trailing full stop stays out of the href",
    labelledDocumentLinks(`Your calendar is ready: ${ICS}.`),
    "Your calendar is ready: [Download the calendar (.ics)](/api/buzzy/documents/doc_123_calendar?format=ics).",
  );
  expect(
    "a trailing comma stays out of the href",
    labelledDocumentLinks(`Here it is, ${ICS}, ready to download.`),
    "Here it is, [Download the calendar (.ics)](/api/buzzy/documents/doc_123_calendar?format=ics), ready to download.",
  );
  expect(
    "a trailing semicolon stays out of the href",
    labelledDocumentLinks(`Two things; first ${ICS};`),
    "Two things; first [Download the calendar (.ics)](/api/buzzy/documents/doc_123_calendar?format=ics);",
  );
  expect(
    "a trailing full stop after a .docx stays out of the href",
    labelledDocumentLinks(`Your file: /api/buzzy/documents/doc_55?format=docx.`),
    "Your file: [Download the file](/api/buzzy/documents/doc_55?format=docx).",
  );
  // The chip renderer only matches /api/ hrefs, so our own absolute URL is
  // rewritten same-origin; a foreign one is left as printed.
  expect(
    "an absolute URL on our host becomes a same-origin link",
    labelledDocumentLinks(`Your calendar is ready: https://beezilla.net${ICS}`),
    "Your calendar is ready: [Download the calendar (.ics)](/api/buzzy/documents/doc_123_calendar?format=ics)",
  );
  expect(
    "an absolute URL on a foreign host is left alone",
    labelledDocumentLinks(`Someone else's copy: https://example.com/api/buzzy/documents/doc_123_calendar?format=ics`),
    "Someone else's copy: https://example.com/api/buzzy/documents/doc_123_calendar?format=ics",
  );
  expect("a reply with no document route is untouched", labelledDocumentLinks("Your calendar is below."), "Your calendar is below.");

  console.log("W4: the saved name in the reply is the artifact's own:");
  expect(
    "a .docx narrated over a .md artifact is corrected",
    narratedFilenameMatchesArtifact("Saved as holiday-closure-notice.docx.", "Holiday Closure Notice.md"),
    "Saved as Holiday Closure Notice.md.",
  );
  expect(
    "a name the person typed is never replaced",
    narratedFilenameMatchesArtifact("Saved as holiday-closure-notice.docx.", "Holiday Closure Notice.md", "call the file holiday-closure-notice.docx please"),
    "Saved as holiday-closure-notice.docx.",
  );
  expect("an artifact with no name changes nothing", narratedFilenameMatchesArtifact("Saved as a.docx.", null), "Saved as a.docx.");
  expect("the right name is left alone", narratedFilenameMatchesArtifact("Saved as Brief.md.", "Brief.md"), "Saved as Brief.md.");

  // Issue 747 review §3 and §2: the wrappers prose puts around a name, and the reply's
  // own layout when a name is corrected.
  console.log("W4 (issue 747): a wrapped name is corrected inside its wrapper, and the layout survives:");
  expect(
    "a name in quotes is corrected, and stays quoted",
    narratedFilenameMatchesArtifact('Saved as "holiday-closure-notice.docx".', "Holiday Closure Notice.md"),
    'Saved as "Holiday Closure Notice.md".',
  );
  expect(
    "a name in bold is corrected, and stays bold",
    narratedFilenameMatchesArtifact("Saved as **holiday-closure-notice.docx**.", "Holiday Closure Notice.md"),
    "Saved as **Holiday Closure Notice.md**.",
  );
  expect(
    "a name in a code span is corrected, and stays code",
    narratedFilenameMatchesArtifact("Saved as `holiday-closure-notice.docx`.", "Holiday Closure Notice.md"),
    "Saved as `Holiday Closure Notice.md`.",
  );
  const LETTER_MISNAMED =
    "Here is your draft.\n\nDear Acme,\n\nYour invoice is overdue.\n\nIt is saved as holiday-closure-notice.docx.";
  expect(
    "a draft letter keeps its paragraph breaks when the saved name is corrected",
    narratedFilenameMatchesArtifact(LETTER_MISNAMED, "Holiday Closure Notice.md"),
    "Here is your draft.\n\nDear Acme,\n\nYour invoice is overdue.\n\nIt is saved as Holiday Closure Notice.md.",
  );
  expect(
    "…and with nothing to correct the reply is returned byte for byte",
    narratedFilenameMatchesArtifact("Here is your draft.\n\nDear Acme,\n\nYour invoice is overdue.", "Holiday Closure Notice.md"),
    "Here is your draft.\n\nDear Acme,\n\nYour invoice is overdue.",
  );

  console.log("W3: the chat renders a labelled document link as a download chip:");
  const talkSrc = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
  const mdSrc = readFileSync(new URL("../public/buzzy/reply-markdown.js", import.meta.url), "utf8");
  // Bug 4 shape A (room 17343): the bubble body is nodes, so the chip rule moved
  // with it — same regex, same same-origin surface, same download behaviour. The
  // string renderer had exactly one caller (the body); the pins below hold the rule.
  expect("the node renderer defines the chip rule", mdSrc.includes("doc-chip") && mdSrc.includes("[^[\\]\\n]{1,90}"), true);
  expect("the bubble paints reply bodies through the node renderer", talkSrc.includes("data-bz-reply") && talkSrc.includes("BeeZillaReplyMarkdown.renderInto"), true);
  // CR-61 (room 17907/17911): the reply body is bulletized before it reaches the
  // renderer — the pin that replaced the string-pipeline one when the bubble went node.
  expect("the reply body is bulletized before painting", /bulletize\(shown\)/.test(talkSrc), true);
  expect("a same-origin document route is chipped", mdSrc.includes("/api\\/buzzy\\/documents"), true);
  expect("an .ics chip downloads", mdSrc.includes("format=ics") && mdSrc.includes("download"), true);

  // The other half of W3: the tool message itself no longer asks for a bare path,
  // and the date-discipline sentence survives the edit word for word.
  const serverSrc = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  expect("the calendar tool message no longer prints a bare route", /Downloadable \.ics: \$\{baseUrl\}/.test(serverSrc), false);
  expect("it hands back the labelled link the chip renderer consumes", /\[Download the calendar \(\.ics\)\]\(\$\{baseUrl\}\)/.test(serverSrc), true);
  expect("the single-event links are labelled", /\[Event \$\{i \+ 1\}: \$\{ev\.date\}/.test(serverSrc), true);
  expect("the date-discipline sentence is verbatim", serverSrc.includes("Never add, move or infer a date"), true);
}

// ── CR-62 (#740): verification runs BEFORE the repair layer ────────────────
// The guards above fix known SHAPES. verifyReply decides whether a date, figure or
// citation has a source at all, and the server runs it first so the repairs act on a
// checked text. These cases hold the ORDER, which is the part a later refactor can
// silently invert: a verified figure must survive both passes untouched, and a
// misquoted total must still reach pinCalculatorFigures' repair (that is the "if it is
// a computed figure, pin it to the tool result" half of #740).
{
  console.log("CR-62: verification runs first, and the repair layer still repairs:");
  const CALC = { expression: "1875 + 230.25", value: 2105.25 };
  const evidence = {
    ownerText: ["Add 1,875 and 230.25."],
    toolResults: ["calculate: 1875 + 230.25 = 2105.25"],
    calculator: [CALC],
    today: "2026-12-14",
  };

  const correct = "Your total comes to $2,105.25.";
  const verifiedCorrect = verifyReply(correct, evidence, "enforce");
  expect("a computed figure verifies", verifiedCorrect.unverified.length, 0);
  expect("…and the pin layer leaves it exactly as written", pinCalculatorFigures(verifiedCorrect.text, [CALC]), correct);

  // A total within the pin's own tolerance is the pin's case: the verifier must leave
  // it alone so the pin can fix it. (A total far from every calculator result is not a
  // near-miss at all — verifyReply marks that one 'unconfirmed' itself; see
  // scripts/test-verify-reply.ts.)
  const misquoted = "The total came to $2,100.";
  const verifiedWrong = verifyReply(misquoted, evidence, "enforce");
  expect("a misquoted total is not passed", verifiedWrong.unverified.length, 1);
  expect("…and is left for the pin, not marked or deleted", verifiedWrong.text, misquoted);
  expect(
    "…which then pins it to the calculator's own result, in the same turn",
    pinCalculatorFigures(verifiedWrong.text, [CALC]),
    "The total came to $2,105.25.",
  );

  // The H-06 shape, after verification: a weekday that does not match its date is
  // still dropped by the repair layer, in either verification mode.
  const badWeekday = "Let's meet Tuesday, December 24th.";
  const reportMode = verifyReply(badWeekday, { today: "2026-12-14" }, "report");
  expect("report mode hands the reply to the repair layer unchanged", reportMode.text, badWeekday);
  expect(
    "…and the weekday guard still drops the impossible weekday",
    fixWeekdayDateMismatches(reportMode.text, 2026),
    "Let's meet December 24th.",
  );

  const invented = "I've put it on January 5th, 2027.";
  const enforced = verifyReply(invented, { today: "2026-12-14" }, "enforce");
  expect("enforce mode asks instead of asserting the date", enforced.text, NO_DATE_LINE);
  expect(
    "…and the repair layer finds nothing left to repair",
    fixWeekdayDateMismatches(pinCalculatorFigures(enforced.text, [CALC]), 2026),
    NO_DATE_LINE,
  );

  // Report mode is a measurement, not a no-op: the same turn logs what enforcement
  // would have done, which is the number #740's false-positive rate is read from.
  expect("report mode still logs the decision", reportMode.log.length >= 1, true);
  expect("…naming the mode, so a replay can separate the two", reportMode.log[0]?.includes("report:"), true);
}

console.log("a recall reply that found something must NAME it (#880):");
// The exact production failure (beezilla.net, 2026-12-24): search_my_work found
// the document (documents=1, tool ok in 17ms) and the reply still shipped
// "You can access it directly from your documents list." — naming nothing.
const AG04_HIT = { title: "AG04 Meridian Ledger 12240029", type: "document" };
expect(
  "the #880 reply names nothing",
  replyNamesSearchWorkHit("You can access it directly from your documents list.", [AG04_HIT]),
  false,
);
expect(
  "a reply with the full title names it",
  replyNamesSearchWorkHit('I have retrieved the document "AG04 Meridian Ledger 12240029" from your Library.', [AG04_HIT]),
  true,
);
expect("one identifying word is enough", replyNamesSearchWorkHit("Found your Meridian ledger.", [AG04_HIT]), true);
expect("an empty reply names nothing", replyNamesSearchWorkHit("", [AG04_HIT]), false);
expect("no hits is not this guard's business", replyNamesSearchWorkHit("anything", []), false);
// A generic title is not identified by its own generic word: "your document"
// about a hit titled "Insurance document" is the #880 shape with a different title.
expect(
  "a generic title word does not count as naming",
  replyNamesSearchWorkHit("Your document is in your documents list.", [{ title: "Insurance document", type: "document" }]),
  false,
);
expect(
  "the subject word does count",
  replyNamesSearchWorkHit("Your insurance document is ready.", [{ title: "Insurance document", type: "document" }]),
  true,
);
// The deterministic settle: when the corrected reply STILL names nothing, the
// top hit's title goes into the reply in code.
const settled880 = nameSearchWorkHit("You can access it directly from your documents list.", [AG04_HIT]);
expect("the settle changes the reply", settled880.changed, true);
expect("the settled reply names the document", replyNamesSearchWorkHit(settled880.text, [AG04_HIT]), true);
expect(
  "the settle keeps the model's words and adds the title",
  settled880.text.includes("You can access it directly from your documents list."),
  true,
);
expect("the settle names the kind", settled880.text.includes("your document"), true);
expect(
  "an empty reply becomes the naming line alone",
  nameSearchWorkHit("", [AG04_HIT]).text,
  'I found it: "AG04 Meridian Ledger 12240029" — your document. It\'s in your documents list.',
);
const untouched880 = nameSearchWorkHit("I found the Meridian ledger for you.", [AG04_HIT]);
expect("a reply that already names it is untouched", untouched880.text, "I found the Meridian ledger for you.");
expect("…and reports no change", untouched880.changed, false);
const noHits880 = nameSearchWorkHit("Answer.", []);
expect("no hits, no settle", noHits880.text, "Answer.");
expect("…and reports no change", noHits880.changed, false);
expect(
  "a job hit is named as a job",
  nameSearchWorkHit("Here you go.", [{ title: "Q3 pricing plan", type: "job" }]).text.includes("your job"),
  true,
);
expect(
  "a chat hit is named as a chat",
  nameSearchWorkHit("Here you go.", [{ title: "Q3 pricing plan", type: "session" }]).text.includes("your chat"),
  true,
);
// The corrective re-ask: quotes the answer back, lists what the search returned,
// and asks for the title. Same shape as the #851 artifact-claim re-ask.
const retryMsgs = searchWorkNameRetryMessages(
  [{ role: "user", content: "find my AG04 Meridian Ledger 12240029" }],
  "You can access it directly from your documents list.",
  [AG04_HIT],
);
expect("the re-ask quotes the answer back", retryMsgs[retryMsgs.length - 2]?.content.includes("documents list"), true);
expect(
  "the re-ask lists what the search returned",
  retryMsgs[retryMsgs.length - 1]?.content.includes("AG04 Meridian Ledger 12240029"),
  true,
);
expect(
  "the re-ask requires naming the title",
  /name what was found by its title/i.test(String(retryMsgs[retryMsgs.length - 1]?.content)),
  true,
);

console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("reply guards: all checks passed");
