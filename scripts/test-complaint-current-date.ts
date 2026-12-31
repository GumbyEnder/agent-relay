/**
 * CR-85 follow-up (QA live run, room 17850/17873) — the complaint draft
 * never carries an invented current-date line, and the strip never eats a
 * line it has no business eating.
 *
 * The defect: the prompt says TODAY IS <date> so the model can tell a
 * superseded price from the current one; the complaint draft turned that
 * into a timeline entry — "December 21, 2026: Current date; draft response
 * prepared..." — a date the owner never gave.
 *
 * #835's first strip fixed the QA line but regressed the review (room
 * 17873): it removed EVERY line mentioning today's month-day — real
 * deadlines, another year's lines, owner-supplied dates — and judged
 * "today" in UTC, so after 7 PM ET the invented line survived. Pinned
 * here, case by case:
 *   - the QA line goes, in every date form (named, ISO, numeric, ordinal,
 *     day-first) — including the evening hours, judged on the owner's
 *     Eastern calendar day;
 *   - a line that merely MENTIONS today's date stays: deadlines, "as of"
 *     framing, past facts, other years' lines, year-less social closings;
 *   - a date the owner gave is never stripped;
 *   - a strip that would empty the document is refused;
 *   - after the strip, Dates traced has nothing left to warn about;
 *   - the artifact rule and the complaint guidance tell the model the draft
 *     never dates itself, and the server actually calls the strip.
 *
 * Run: npx tsx scripts/test-complaint-current-date.ts
 */
import { readFileSync } from "node:fs";
import {
  stripInventedCurrentDate,
  draftTodayISO,
  datesSourcedCheck,
  COMPLAINT_RULE,
} from "../src/lib/buzzy/complaintResolution";

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : "—"}`);
  }
}

// 2026-12-21 10:00 ET — a morning run, the QA repro's own clock.
const TODAY = new Date("2026-12-21T15:00:00Z");
const OWNER = "My printer was delivered broken on Dec 2. I want a replacement.";

console.log("the QA repro: the current-date line the owner never gave is removed:");
{
  const draft = [
    "Facts",
    "December 2, 2026: The printer was delivered in a broken state with an open box.",
    "December 21, 2026: Current date; draft response prepared.",
    "Next step",
    "Send the draft response to the customer.",
  ].join("\n");
  const r = stripInventedCurrentDate(draft, OWNER, TODAY);
  check("the current-date line is stripped", r.stripped.length === 1 && r.stripped[0]!.includes("Current date"), JSON.stringify(r.stripped));
  check("the owner's own dated line survives", r.text.includes("December 2, 2026: The printer was delivered"));
  check("the future step survives", r.text.includes("Send the draft response to the customer."));
  check("exactly one line went", r.text.split("\n").length === draft.split("\n").length - 1, `${r.text.split("\n").length} vs ${draft.split("\n").length}`);
}

console.log("every date form of the invented note is stripped:");
{
  // Each probe carries a second line: a strip that would empty the document
  // is refused (pinned below), and a one-line document would trip that guard.
  const STEP = "Send the draft response to the customer.";
  const probes: Array<[string, string]> = [
    ["named with year", "December 21, 2026: Current date; draft response prepared."],
    ["named, note only", "December 21, 2026: Current date"],
    ["ISO", "2026-12-21: Current date"],
    ["numeric US month-first", "Current date: 12/21/2026"],
    ["numeric day-first", "21/12/2026: Current date"],
    ["ordinal", "December 21st, 2026: Current date; draft response prepared."],
    ["day-first named", "21 December 2026: Current date"],
    ["today-is shape", "Today is December 21, 2026; draft response prepared."],
    ["year-less with a note", "December 21: Current date; draft prepared."],
    ["a line that is nothing but the date", "2026-12-21"],
    ["draft-prepared note", "The draft reply was prepared on December 21, 2026."],
  ];
  for (const [name, line] of probes) {
    const r = stripInventedCurrentDate(`${line}\n${STEP}`, OWNER, TODAY);
    check(`${name} goes`, r.stripped.length === 1 && r.text.includes(STEP), JSON.stringify(r.stripped));
  }
}

console.log("the reviewer's keep-list: lines that merely MENTION today stay:");
{
  // Room 17873 defect 3 — #835 removed every one of these.
  const keeps = [
    "Please reply by December 21, 2026 with a replacement.",
    "Deadline: 2026-12-21",
    "As of December 21, 2026 the printer is still broken and we request a refund of $200.",
    "- December 21, 2025: The printer was purchased.",
    "See you on December 21st.",
    "21 December 2026 was the delivery.",
    "Reply by 2026-12-21.",
    "Follow up on December 22, 2026.",
    "The report is due on Monday.",
    "Call the supplier on December 21, 2026 as planned.",
  ];
  for (const line of keeps) {
    const r = stripInventedCurrentDate(`${line}\nSend the draft response to the customer.`, OWNER, TODAY);
    check(`keeps: ${line.slice(0, 52)}`, r.stripped.length === 0 && r.text.startsWith(line), JSON.stringify(r.stripped));
  }
}

console.log("a date the owner gave is never stripped:");
{
  const owner = "The unit arrived December 21, 2026 and nothing works.";
  const draft = "December 21, 2026: Current date; the unit arrived broken.";
  const r = stripInventedCurrentDate(draft, owner, TODAY);
  check("the owner's date keeps the line", r.text === draft && r.stripped.length === 0, JSON.stringify(r.stripped));
  const ownerNamed = "It broke on Dec 21 and the box was open.";
  const r2 = stripInventedCurrentDate("December 21, 2026: Current date; the unit arrived broken.", ownerNamed, TODAY);
  check("the owner's year-less date keeps the line too", r2.stripped.length === 0, JSON.stringify(r2.stripped));
}

console.log("the evening hours are judged on the owner's day, not UTC's:");
{
  // Room 17873 defect 4: after 7 PM ET, UTC is already tomorrow. #835 judged
  // "today" in UTC and let the invented December 21 line stay at 7:30 PM.
  check("7:30 PM ET on Dec 21 is still Dec 21 for the draft", draftTodayISO(new Date("2026-12-22T00:30:00Z")) === "2026-12-21");
  check("11:59 PM ET on Dec 21 is still Dec 21", draftTodayISO(new Date("2026-12-22T04:59:00Z")) === "2026-12-21");
  check("midnight ET on Dec 22 is Dec 22", draftTodayISO(new Date("2026-12-22T05:00:00Z")) === "2026-12-22");
  check("EST in winter is UTC-5", draftTodayISO(new Date("2026-01-15T04:59:00Z")) === "2026-01-14" && draftTodayISO(new Date("2026-01-15T05:00:00Z")) === "2026-01-15");
  check("EDT in summer is UTC-4", draftTodayISO(new Date("2026-07-01T03:59:00Z")) === "2026-06-30" && draftTodayISO(new Date("2026-07-01T04:00:00Z")) === "2026-07-01");
  const evening = new Date("2026-12-22T00:30:00Z"); // 7:30 PM ET, Dec 21
  const draft = [
    "December 2, 2026: The printer was delivered in a broken state.",
    "December 21, 2026: Current date; draft response prepared.",
    "Send the draft response to the customer.",
  ].join("\n");
  const r = stripInventedCurrentDate(draft, OWNER, evening);
  check("the invented line goes at 7:30 PM ET too", r.stripped.length === 1 && r.stripped[0]!.includes("December 21, 2026"), JSON.stringify(r.stripped));
  check("the rest of the evening draft survives", r.text.includes("December 2, 2026") && r.text.includes("Send the draft response"));
}

console.log("a strip that would empty the document is refused:");
{
  const only = "December 21, 2026: Current date; draft response prepared.";
  const r = stripInventedCurrentDate(only, OWNER, TODAY);
  check("the text is left for the Dates traced warning", r.text === only && r.stripped.length === 0, JSON.stringify(r));
}

console.log("after the strip, Dates traced has nothing to warn about:");
{
  const draft = [
    "December 2, 2026: The printer was delivered in a broken state.",
    "December 21, 2026: Current date; draft response prepared.",
  ].join("\n");
  const r = stripInventedCurrentDate(draft, OWNER, TODAY);
  const traced = datesSourcedCheck(r.text, OWNER);
  check("the only remaining date traces to the owner", traced.verdict === "verified", JSON.stringify(traced));
}

console.log("the rule and the wiring tell the model and the server what to do:");
{
  check("the artifact rule names the current-date failure", COMPLAINT_RULE.includes("never dates itself") && COMPLAINT_RULE.includes("current-date line"));
  const server = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check("the complaint guidance forbids a current-date timeline entry", server.includes("the timeline lists ONLY the dates the owner gave you in their answers") && server.includes("never add a 'current date' entry, a 'draft prepared' note, a status line"));
  check("the server strips the rendered document", server.includes("stripInventedCurrentDate(renderedDocText"));
  check("the server strips the chat note", server.includes("stripInventedCurrentDate(cleanReply"));
  check("the strip is skipped on calendar turns (.ics stays byte-identical)", server.includes("if (complaintJob && !calStaged) {"));
}

if (failures) {
  console.error(`\n${failures} FAILURE(S)`);
  process.exit(1);
}
console.log("\ncomplaint current-date strip: all checks passed");