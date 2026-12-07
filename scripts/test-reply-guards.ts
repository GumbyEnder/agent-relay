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
import { stripCitationMarkers, nameTheSource, stripUnreadCitations, urlsIn, rewriteUnverifiedLiveFigures, UNVERIFIED_LIVE_FIGURE, UNVERIFIED_LIVE_FIGURE_NO_SOURCE } from "../src/lib/buzzy/replyGuards";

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
  "a page read this turn is the source, so nothing is rewritten",
  rewriteUnverifiedLiveFigures(G, { sourceUrl: "https://example.com/btc", searchedThisTurn: true }),
  G,
);
expect(
  "a search that returned leads is NOT a citation — the guard still runs",
  rewriteUnverifiedLiveFigures(G, { searchedThisTurn: true, sources: ["https://www.kitco.com/charts/gold"] }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "…and the refusal says what is true after a search: no source it can name",
  rewriteUnverifiedLiveFigures(G, { searchedThisTurn: true }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
);
expect(
  "a reply that names the host of a lead is citing it, and is kept",
  rewriteUnverifiedLiveFigures(`${G}. Check kitco.com for the live number.`, {
    searchedThisTurn: true,
    sources: ["https://www.kitco.com/charts/gold"],
  }),
  `${G}. Check kitco.com for the live number.`,
);
expect(
  "a host inside a longer name is not a citation",
  rewriteUnverifiedLiveFigures(G, { searchedThisTurn: true, sources: ["https://gold.org.example/prices"] }),
  UNVERIFIED_LIVE_FIGURE_NO_SOURCE,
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
  "…but the same URL named in the turn's web evidence is a citation",
  rewriteUnverifiedLiveFigures(`${G}\n\nSource: https://www.coinbase.com/price/bitcoin`, {
    searchedThisTurn: true,
    sources: ["https://www.coinbase.com/price/bitcoin"],
  }),
  `${G}\n\nSource: https://www.coinbase.com/price/bitcoin`,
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
  "a turn that names its source keeps the comparison",
  rewriteUnverifiedLiveFigures(G_SOURCED, { searchedThisTurn: true, sources: ["https://www.coinbase.com/price/bitcoin"] }),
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
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("reply guards: all checks passed");
