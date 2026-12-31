/**
 * CR-62 (#740) — verify every date, figure and citation against its source.
 *
 * The cases are the lived failures, not invented ones: "January 5th, 2027" (#731, live),
 * "Tuesday, December 24th" (a Thursday in 2026), a misquoted quote-comparison total, and
 * a citation for a page nobody opened. Plus the two things that make the pass usable at
 * all: a figure the calculator produced is NOT flagged, and report mode changes nothing.
 *
 * Run: npx tsx scripts/test-verify-reply.ts
 */
import { verifyReply, verifyReplyMode, VERIFY_POLICY, NO_DATE_LINE, VERIFY_REPLY_FLAG } from "../src/lib/buzzy/verifyReply";
import { scanDates } from "../src/lib/buzzy/calendarDates";
import { pinCalculatorFigures, fixWeekdayDateMismatches, stripUnreadCitations, stripBracketBlanks } from "../src/lib/buzzy/replyGuards";

let failures = 0;
let checks = 0;
function expect(label: string, actual: unknown, want: unknown) {
  checks += 1;
  if (actual === want) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label} — got ${JSON.stringify(actual)}, want ${JSON.stringify(want)}`);
  }
}

/** Monday, 14 December 2026 — the clock every case below is resolved against. */
const TODAY = "2026-12-14";
const TODAY_DATE = new Date(Date.UTC(2026, 11, 14, 12));

console.log("the flag decides the mode, and report is the default:");
expect("unset is report", verifyReplyMode({}), "report");
expect("empty is report", verifyReplyMode({ [VERIFY_REPLY_FLAG]: "" }), "report");
expect("enforce is enforce", verifyReplyMode({ [VERIFY_REPLY_FLAG]: "enforce" }), "enforce");
expect("ENFORCE is enforce", verifyReplyMode({ [VERIFY_REPLY_FLAG]: " ENFORCE " }), "enforce");
expect("off is off", verifyReplyMode({ [VERIFY_REPLY_FLAG]: "off" }), "off");
expect("an unknown value stays the safe side", verifyReplyMode({ [VERIFY_REPLY_FLAG]: "yes please" }), "report");

console.log("a date scanner never completes a year it was not given:");
const scanned = scanDates("Due January 5th, 2027 and again Feb 29 and Feb 30.");
expect("a stated year comes back as ISO", scanned[0]?.iso, "2027-01-05");
expect("a yearless date keeps year null", scanned[1]?.year, null);
expect("…and its own raw text", scanned[1]?.raw, "Feb 29");
expect("a day the month does not have is not a date", scanned.some((d) => d.raw === "Feb 30"), false);
expect("a month and a year is not a day", scanDates("The March 2027 plan.").length, 0);

console.log("an invented date is flagged, and report mode does not touch the text:");
const INVENTED = "I've put the kickoff on January 5th, 2027. The review comes after that.";
const report = verifyReply(INVENTED, { ownerText: ["Plan the kickoff for me."], today: TODAY }, "report");
expect("report mode returns the reply byte for byte", report.text, INVENTED);
expect("the invented date is unverified", report.unverified.length, 1);
expect("…as a date", report.unverified[0]?.kind, "date");
expect("…with the ask policy", report.unverified[0]?.action, VERIFY_POLICY.date);
expect("…keeping the text as written", report.unverified[0]?.text, "January 5th, 2027");
expect("the log says so", report.log.some((l) => l.includes("January 5th, 2027") && l.includes("report")), true);

console.log("…and enforce mode replaces the sentence with the one honest line:");
const enforced = verifyReply(INVENTED, { ownerText: ["Plan the kickoff for me."], today: TODAY }, "enforce");
expect("the invented date is gone", enforced.text.includes("January 5th, 2027"), false);
expect("the reply asks for the date instead", enforced.text.includes(NO_DATE_LINE), true);
expect("the rest of the reply survives", enforced.text.includes("The review comes after that"), true);
expect("the ask is said once", enforced.text.split(NO_DATE_LINE).length - 1, 1);

console.log("a date the person stated themselves passes untouched:");
const ownerSaid = verifyReply("You asked for January 5th, 2027 — I have it as the kickoff.", {
  ownerText: ["Let's do the kickoff on January 5th, 2027."],
  today: TODAY,
}, "enforce");
expect("no unverified items", ownerSaid.unverified.length, 0);
expect("the text is unchanged", ownerSaid.text, "You asked for January 5th, 2027 — I have it as the kickoff.");

console.log("a date the calendar tool returned passes:");
const calendar = verifyReply("Done — the review is set for January 5, 2027.", {
  ownerText: ["Keep these dates: a review on January 5, 2027."],
  toolResults: ["BEGIN:VCALENDAR\nDTSTART;VALUE=DATE:20270105\nSUMMARY:Review\nEND:VCALENDAR"],
  today: TODAY,
}, "enforce");
expect("the calendar-tool date is verified", calendar.unverified.length, 0);
expect("…and nothing is rewritten", calendar.text, "Done — the review is set for January 5, 2027.");
expect("the item is a pass", calendar.items.find((i) => i.kind === "date")?.action, "pass");

console.log("'next Wednesday' is resolved against today, not guessed:");
// Monday 2026-12-14 → the coming Wednesday is 2026-12-16; "next week's" is 2026-12-23.
const nextWed = verifyReply("I'll book the room for next Wednesday.", {
  ownerText: ["Book it for next Wednesday please."],
  today: TODAY_DATE,
}, "report");
const wedItem = nextWed.items.find((i) => i.kind === "date");
expect("it resolves to the Wednesday after today", wedItem?.key, "2026-12-16");
expect("the person's own words resolve to the same day, so it verifies", wedItem?.action, "pass");
for (const [label, day] of [["the coming Wednesday", "2026-12-16"], ["next week's Wednesday", "2026-12-23"]] as const) {
  const hit = verifyReply("I'll book the room for next Wednesday.", {
    ownerText: ["Book it for next Wednesday please."],
    toolResults: [`Calendar entry: ${day}`],
    today: TODAY_DATE,
  }, "report");
  expect(`…and ${label} in a tool result vouches for it`, hit.unverified.length, 0);
}
const nextWedNoSource = verifyReply("I'll book the room for next Wednesday.", {
  ownerText: ["Book the room for the team offsite."],
  today: TODAY_DATE,
}, "enforce");
expect("with nothing to resolve it against, it does not pass", nextWedNoSource.unverified.length, 1);
expect("…and the reply asks rather than asserting a day", nextWedNoSource.text, NO_DATE_LINE);
const thisFriday = verifyReply("See you this Friday.", { ownerText: ["See you this Friday."], today: TODAY_DATE }, "report");
expect("'this Friday' is the Friday of the current week", thisFriday.items.find((i) => i.kind === "date")?.key, "2026-12-18");

console.log("today's own date is grounded by the clock:");
const saidToday = verifyReply("The kickoff is December 14th, 2026.", {
  ownerText: ["When is the kickoff?"],
  today: TODAY,
}, "report");
const todayItem = saidToday.items.find((i) => i.kind === "date");
expect("stating today's date verifies", todayItem?.action, "pass");
expect("…and its source is the clock", todayItem?.source, "today");
expect("nothing else in the reply is flagged", saidToday.unverified.length, 0);

console.log("a calculator figure matches and is not flagged:");
const CALC = { expression: "1875 + 230.25", value: 2105.25 };
const withCalc = verifyReply("Your total comes to $2,105.25.", {
  ownerText: ["Add 1,875 and 230.25."],
  calculator: [CALC],
  toolResults: ["calculate: 1875 + 230.25 = 2105.25"],
  today: TODAY,
}, "enforce");
expect("the computed figure is verified", withCalc.unverified.length, 0);
expect("the figure is a pass", withCalc.items.find((i) => i.kind === "money")?.action, "pass");
expect("…and cites the calculator", withCalc.items.find((i) => i.kind === "money")?.source, "the calculator");
expect("the reply is unchanged", withCalc.text, "Your total comes to $2,105.25.");

console.log("'$$2,105.25' and '2105.25' are the same number:");
const dollarVsBare = verifyReply("The quote total is $2,105.25.", {
  toolResults: ["quote.csv total column: 2105.25"],
  today: TODAY,
}, "enforce");
expect("a dollar-form figure matches a bare number in a tool result", dollarVsBare.unverified.length, 0);
const bareVsDollar = verifyReply("The quote total is 2105.25.", {
  toolResults: ["quote.csv total column: $2,105.25"],
  today: TODAY,
}, "enforce");
expect("a bare figure matches the dollar-form in the tool result", bareVsDollar.unverified.length, 0);
const inventedTotal = verifyReply("The quote total is $2,400.", {
  toolResults: ["quote.csv total column: 2105.25"],
  ownerText: ["Compare these two quotes."],
  today: TODAY,
}, "enforce");
expect("an invented total is unverified", inventedTotal.unverified.length, 1);
expect("…and it is marked, not deleted (money policy)", inventedTotal.text, "The quote total is $2,400 (unconfirmed).");

console.log("a comma right after the amount is not part of the figure (CR-62 slice 2):");
const commaAfterAmount = verifyReply("The quote total is $2,400, and we will invoice it.", {
  toolResults: ["quote.csv total column: 2105.25"],
  ownerText: ["Compare these two quotes."],
  today: TODAY,
}, "enforce");
expect("the swallowed comma does not create a second money item", commaAfterAmount.items.filter((i) => i.kind === "money").length, 1);
expect("…and the claim text is the amount alone", commaAfterAmount.items.find((i) => i.kind === "money")?.text, "$2,400");
expect("…the mark lands right after the amount, not after the comma", commaAfterAmount.text, "The quote total is $2,400 (unconfirmed), and we will invoice it.");
expect("…and the log quote carries the amount, not the comma", commaAfterAmount.log.some((l) => l.includes('"$2,400"')), true);
expect("…and the log quote never carries the swallowed comma", commaAfterAmount.log.some((l) => l.includes('"$2,400,"')), false);

console.log("a misquoted computed total is left to the calculator pin:");
const misquoted = verifyReply("The total came to $2,100.", {
  toolResults: ["calculate: 1875 + 230.25 = 2105.25"],
  calculator: [CALC],
  today: TODAY,
}, "report");
const misItem = misquoted.items.find((i) => i.kind === "money");
expect("the near-miss is not called a pass", misItem?.action, "pin");
expect("report mode still logs it", misquoted.log.some((l) => l.includes("2,100")), true);
const misEnforced = verifyReply("The total came to $2,100.", {
  toolResults: ["calculate: 1875 + 230.25 = 2105.25"],
  calculator: [CALC],
  today: TODAY,
}, "enforce");
expect("enforce mode leaves it for pinCalculatorFigures", misEnforced.text, "The total came to $2,100.");

console.log("a citation the turn never had is stripped in enforce mode:");
const unread = verifyReply("CSV files are documented at https://docs.python.org/3/library/csv.html.", {
  ownerText: ["Read my quote.csv and summarise it."],
  today: TODAY,
}, "enforce");
expect("the invented citation is flagged", unread.unverified.some((i) => i.kind === "citation"), true);
expect("the link is gone", unread.text.includes("docs.python.org"), false);
const readPage = verifyReply("The price is at https://example.com/pricing today.", {
  readPages: [{ url: "https://example.com/pricing", text: "Pro is $40 per seat." }],
  today: TODAY,
}, "enforce");
expect("a page this turn read vouches for its own link", readPage.unverified.length, 0);

console.log("a reply that is entirely sourced raises nothing:");
const SOURCED = "Your CSV has 12 rows and 2.5% of them are blank. The total is $2,105.25.";
const clean = verifyReply(SOURCED, {
  ownerText: ["Check my CSV."],
  toolResults: ["read_table: 12 rows, 2.5% blank. total 2105.25"],
  calculator: [CALC],
  today: TODAY,
}, "report");
expect("no unverified items", clean.unverified.length, 0);
expect("the text is byte for byte", clean.text, SOURCED);
expect("every item passed", clean.items.every((i) => i.action === "pass"), true);

console.log("a date and a figure in one sentence keeps the figure and marks the date:");
const mixed = verifyReply("The invoice lands on January 5th, 2027 for $2,105.25.", {
  calculator: [CALC],
  toolResults: ["calculate: 1875 + 230.25 = 2105.25"],
  today: TODAY,
}, "enforce");
expect("the verified figure survives the date repair", mixed.text.includes("$2,105.25"), true);
expect("…and the date is not left unqualified", mixed.text.includes("January 5th, 2027 (unconfirmed)"), true);

console.log("off is off:");
const off = verifyReply(INVENTED, { ownerText: [], today: TODAY }, "off");
expect("no items are read", off.items.length, 0);
expect("the text is unchanged", off.text, INVENTED);

console.log("the repair guards still run on verified output:");
// verifyReply runs BEFORE the guards in the reply path. Report mode changes no text,
// so each guard still sees — and still repairs — exactly what the verifier read.
const weekday = verifyReply("Let's meet Tuesday, December 24th.", { today: TODAY }, "report");
expect("the verifier leaves the weekday reply to the repair layer", weekday.text, "Let's meet Tuesday, December 24th.");
expect("…and fixWeekdayDateMismatches still drops the impossible weekday", fixWeekdayDateMismatches(weekday.text, 2026), "Let's meet December 24th.");

const misquote = verifyReply("The total came to $2,100.", {
  toolResults: ["calculate: 1875 + 230.25 = 2105.25"],
  calculator: [CALC],
  today: TODAY,
}, "report");
expect("the verifier flags the misquoted total instead of patching it", misquote.unverified.some((i) => i.kind === "money"), true);
expect("…and pinCalculatorFigures still pins it to the calculator's result", pinCalculatorFigures(misquote.text, [CALC]), "The total came to $2,105.25.");

// ── CR-62 slice 4: the audit's money class (#740) ───────────────────────────
// 12 of the 15 unbacked money flags in the live report-mode logs were the model
// doing arithmetic on figures the evidence did back ("$485 a month" → "$5,820
// for the year"). A derived total is arithmetically right, so the pass keeps it
// as written and notes it — never marks a correct total unconfirmed.
const derivedAnnual = verifyReply("That comes to $5,820 for the year.", {
  ownerText: ["the storage plan is $485 a month"],
  today: TODAY,
}, "enforce");
expect("an annualized total is not unverified", derivedAnnual.unverified.filter((i) => i.kind === "money").length, 0);
expect("…the item is kept, noted as derived", derivedAnnual.items.find((i) => i.kind === "money")?.action, "note");
expect("…the reply is untouched — a derived total is not a wrong total", derivedAnnual.text, "That comes to $5,820 for the year.");
expect("…the log names the derivation", derivedAnnual.log.some((l) => l.includes("485 × 12 = 5820")), true);
const derivedSum = verifyReply("Parts and labour come to $350 altogether.", {
  ownerText: ["$200 for parts and $150 for labour"],
  today: TODAY,
}, "enforce");
expect("a sum of two grounded figures is grounded-with-note", derivedSum.items.find((i) => i.kind === "money")?.action, "note");
const unreachable = verifyReply("That comes to $5,900 for the year.", {
  ownerText: ["the storage plan is $485 a month"],
  today: TODAY,
}, "enforce");
expect("a figure no arithmetic reaches is still marked", unreachable.text, "That comes to $5,900 (unconfirmed) for the year.");
const exactFigure = verifyReply("The plan is $485 a month.", {
  ownerText: ["the plan is $485 a month"],
  today: TODAY,
}, "enforce");
expect("an exact match is still a plain pass, not a note", exactFigure.items.find((i) => i.kind === "money")?.action, "pass");

const cited = verifyReply("The file has three columns: name, amount, date.\n\nSource: https://docs.python.org/3/library/csv.html", {
  ownerText: ["Read my quote.csv and summarise it."],
  today: TODAY,
}, "report");
expect("the verifier flags the unread Source line without stripping it", cited.text.includes("docs.python.org"), true);
expect("…and stripUnreadCitations still drops it", stripUnreadCitations(cited.text, []), "The file has three columns: name, amount, date.");

const blanked = verifyReply("Set the thermostat to [Temperature].", { today: TODAY }, "report");
expect("a bracket blank is not date, money or number-shaped, so nothing is flagged", blanked.unverified.length, 0);
expect("…and stripBracketBlanks still fills it", stripBracketBlanks(blanked.text), "Set the thermostat to your temperature.");

console.log("");
if (failures > 0) {
  console.error(`${failures} of ${checks} check(s) failed`);
  process.exit(1);
}
console.log(`verify reply: all ${checks} checks passed`);
