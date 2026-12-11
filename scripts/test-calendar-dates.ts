/**
 * calendar-dates — tests for the stamped bounds (room 15326) and the packer.
 *
 * What is pinned here is the set of promises the stamp made: only dates the
 * approved work STATES become events, nothing is counted from a clock, no
 * invented time (date-only = all-day), money and health stay "needs your
 * date", a refusal names itself and returns nothing dateable, the per-event
 * link is a same-origin single-event .ics (never a compose URL), and the tool
 * rides the ask like schedule_job does.
 *
 * Run: npx tsx scripts/test-calendar-dates.ts
 */
import {
  asksForCalendarDates,
  extractStatedDates,
  buildCalendarIcs,
  singleEventIcs,
  looksLikeCalendarIcs,
  CALENDAR_DATES_TOOL,
  MAX_STATED_EVENTS,
  type StatedEvent,
} from "../src/lib/buzzy/calendarDates";
import { offeredToolNames, policyFor, refusalFor } from "../src/lib/buzzy/toolRegistry";
import { TOOL_REGISTRY, DECLARED_TOOL_NAMES } from "../src/lib/buzzy/tools";

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const GENERATED = new Date("2026-12-11T09:00:00Z");

console.log("the ask detector fires on keeping words, not on chat:");
{
  const yes = [
    "put these dates in my calendar",
    "keep these dates for me",
    "give me an .ics for the milestones",
    "export the due dates as a calendar file",
    "add the deadlines to my calendar",
    "download a calendar file of the agreed dates",
    "save these dates onto my calendar",
  ];
  for (const m of yes) check(`fires: "${m.slice(0, 44)}"`, asksForCalendarDates(m), String(asksForCalendarDates(m)));
  const no = [
    "what's on my calendar today",
    "remind me every Monday to review the sales numbers",
    "when will this be done?",
    "write up the plan as a document",
    "the lease says march and that's about it",
    "work out when the steps land",
    // Regression guard (verify run 48762983149): the test-agent-talk hive
    // fixture shares a word with an agent's job and must NOT open the
    // calendar surface — placing an item is not keeping stated dates.
    "put the dentist on my calendar for Tuesday",
    "add time to my calendar this week",
    "ask Bunnyzilla about my calendar",
  ];
  for (const m of no) check(`silent: "${m.slice(0, 44)}"`, !asksForCalendarDates(m), String(asksForCalendarDates(m)));
}

console.log("only stated dates become events:");
{
  const r = extractStatedDates([
    "Milestone 1: draft SOW sent 2027-03-05.",
    "Client review on March 19, 2027.",
    "Final delivery 12 April 2027.",
    "Kickoff the 5th of March 2027, venue TBC.",
    "Ambiguous numeric stays out: 03/05/2027 is not parsed.",
    "A month alone is not a date: due March 2027.",
  ].join("\n"));
  check("extraction succeeded", r.ok, r.ok ? "" : r.error);
  if (r.ok) {
    const dates = r.events.map((e) => e.date);
    check("ISO date kept", dates.includes("2027-03-05"), dates.join(","));
    check("month-first long form kept", dates.includes("2027-03-19"), dates.join(","));
    check("day-first long form kept", dates.includes("2027-04-12"), dates.join(","));
    check("'the 5th of March 2027' kept", r.events.some((e) => e.source.includes("venue TBC") && e.date === "2027-03-05"), JSON.stringify(r.events.map((e) => [e.date, e.source])));
    check("ambiguous 03/05/2027 NOT parsed", !r.events.some((e) => e.source.includes("03/05/2027")), JSON.stringify(r.events.map((e) => e.source)));
    check("events sorted by date", dates.every((d, i) => i === 0 || dates[i - 1]! <= d), dates.join(","));
    check("no event from the bare month line", !r.events.some((e) => e.source.includes("due March 2027")), JSON.stringify(r.events.map((e) => e.source)));
  }
}

console.log("undated lines are labelled, never dated:");
{
  const r = extractStatedDates([
    "Rent £1,450 due monthly.",
    "Dental appointment next week.",
    "Sign-off the 5th of March, pending legal.",
    "Deliver by end of month.",
    "The sky is blue today.",
  ].join("\n"));
  check("extraction succeeded", r.ok, r.ok ? "" : r.error);
  if (r.ok) {
    check("no events at all", r.events.length === 0, JSON.stringify(r.events));
    const whys = r.needsDate.map((n) => n.why);
    check("money line -> money-or-health", whys.includes("money-or-health"), whys.join(","));
    check("health line -> money-or-health", r.needsDate.filter((n) => n.why === "money-or-health").length >= 2, whys.join(","));
    check("year-less date -> no-year-stated", whys.includes("no-year-stated"), whys.join(","));
    check("relative deadline -> relative-time", whys.includes("relative-time"), whys.join(","));
    check("an unrelated line is untouched", !r.needsDate.some((n) => n.line.includes("sky is blue")), JSON.stringify(r.needsDate));
  }
}

console.log("a wall of dates refuses by name instead of truncating:");
{
  const many = Array.from({ length: MAX_STATED_EVENTS + 1 }, (_, i) => `Item ${i}: due 2027-01-${String((i % 28) + 1).padStart(2, "0")}`).join("\n");
  const r = extractStatedDates(many);
  check("over the cap is a named refusal", !r.ok && /at most 50/.test(r.error ?? ""), String((r as { error?: string }).error));
}

console.log("the .ics is honest RFC 5545:");
{
  const events: StatedEvent[] = [
    { date: "2027-03-05", title: "Draft SOW sent", source: "Milestone 1: draft SOW sent 2027-03-05." },
    { date: "2026-12-31", title: "Year end, with a ; comma and a\\ colon", source: "Books close 2026-12-31; final entries, reviewed." },
  ];
  const ics = buildCalendarIcs({ title: "ACME SOW dates", events, uidSeed: "job_abc", generatedAt: GENERATED });
  check("CRLF line endings", ics.includes("\r\n") && !/[^\r]\n/.test(ics));
  check("VCALENDAR envelope", ics.startsWith("BEGIN:VCALENDAR\r\n") && ics.trimEnd().endsWith("END:VCALENDAR"));
  check("VERSION 2.0 and PRODID", /VERSION:2\.0/.test(ics) && /PRODID:-\/\/BeeZilla\/\/calendar-dates\/\/EN/.test(ics));
  check("all-day: DTSTART;VALUE=DATE", /DTSTART;VALUE=DATE:20270305/.test(ics));
  check("no invented time anywhere", !/DTSTART(;TZID)?:[0-9]{8}T/.test(ics) && !/TZID=/.test(ics));
  check("DTEND is the next day, exclusive", /DTEND;VALUE=DATE:20270306/.test(ics));
  check("year rollover handled", /DTSTART;VALUE=DATE:20261231[\s\S]*DTEND;VALUE=DATE:20270101/.test(ics));
  check("text escaped (; , \\)", /SUMMARY:Year end\\, with a \\; comma and a\\\\ colon/.test(ics), ics.split("\r\n").find((l) => l.startsWith("SUMMARY")));
  check("description carries the source line", /DESCRIPTION:From the approved work: /.test(ics));
  check("TRANSP transparent (a milestone is not a busy block)", /TRANSP:TRANSPARENT/.test(ics));
  check("one VEVENT per stated date", (ics.match(/BEGIN:VEVENT/g) ?? []).length === 2);
  check("no compose URL, no connect", !/google\.com|outlook\.live|office\.com|calendar\/add|https?:\/\//.test(ics));
  // Folding: every physical line <= 75 octets.
  const longTitle = "X".repeat(200);
  const folded = buildCalendarIcs({
    title: "Folding test",
    events: [{ date: "2027-01-15", title: longTitle, source: longTitle }],
    uidSeed: "job_fold",
    generatedAt: GENERATED,
  });
  const over = folded.split("\r\n").filter((l) => new TextEncoder().encode(l).length > 75);
  check("every line folds to <=75 octets", over.length === 0, over.slice(0, 2).join("|"));
  check("continuations start with a space", folded.split("\r\n").some((l) => l.startsWith(" ") && l.length > 1));
  // Determinism: same seed + same facts = same UIDs.
  const again = buildCalendarIcs({ title: "ACME SOW dates", events, uidSeed: "job_abc", generatedAt: GENERATED });
  const uids = (s: string) => (s.match(/UID:[^\r\n]+/g) ?? []).join(",");
  check("UIDs are deterministic", uids(ics) === uids(again), `${uids(ics)} vs ${uids(again)}`);
  check("UIDs differ across jobs", uids(ics) !== uids(buildCalendarIcs({ title: "t", events, uidSeed: "job_xyz", generatedAt: GENERATED })));
  // Timezone rides only when given, and only in IANA shape.
  check("no X-WR-TIMEZONE when none given", !/X-WR-TIMEZONE/.test(ics));
  const tz = buildCalendarIcs({ title: "t", events, uidSeed: "j", generatedAt: GENERATED, timezone: "America/New_York" });
  check("IANA zone recorded when given", /X-WR-TIMEZONE:America\/New_York/.test(tz));
  const badTz = buildCalendarIcs({ title: "t", events, uidSeed: "j", generatedAt: GENERATED, timezone: "not a zone; evil" });
  check("a malformed zone is dropped, not injected", !/X-WR-TIMEZONE/.test(badTz));
}

console.log("leap day rolls over correctly:");
{
  const ics = buildCalendarIcs({
    title: "leap",
    events: [{ date: "2028-02-28", title: "Leap eve", source: "s" }],
    uidSeed: "j",
    generatedAt: GENERATED,
  });
  check("2028-02-28 ends 2028-02-29", /DTEND;VALUE=DATE:20280229/.test(ics));
}

console.log("the single-event .ics is the same origin, one event:");
{
  const events: StatedEvent[] = [
    { date: "2027-03-05", title: "First", source: "first line" },
    { date: "2027-04-12", title: "Second, with comma", source: "second line" },
    { date: "2027-05-20", title: "Third", source: "third line" },
  ];
  const ics = buildCalendarIcs({ title: "Three dates", events, uidSeed: "job_triplet", generatedAt: GENERATED });
  const one = singleEventIcs(ics, 2)!;
  check("one VEVENT only", (one.match(/BEGIN:VEVENT/g) ?? []).length === 1);
  check("it is the second event", /DTSTART;VALUE=DATE:20270412/.test(one) && !/20270305/.test(one));
  check("its UID matches the parent's second UID", (one.match(/UID:[^\r\n]+/) ?? [])[0] === (ics.match(/UID:[^\r\n]+/g) ?? [])[1]);
  check("still a full VCALENDAR", one.startsWith("BEGIN:VCALENDAR") && one.trimEnd().endsWith("END:VCALENDAR"));
  check("escaped comma survives the round trip", /SUMMARY:Second\\, with comma/.test(one), one.split("\r\n").find((l) => l.startsWith("SUMMARY")));
  check("index 0 is refused", singleEventIcs(ics, 0) === null);
  check("out of range is null, not empty", singleEventIcs(ics, 4) === null);
  check("non-integer is refused", singleEventIcs(ics, 1.5) === null);
  check("looksLikeCalendarIcs accepts ours", looksLikeCalendarIcs(ics));
  check("looksLikeCalendarIcs rejects prose", !looksLikeCalendarIcs("March 5, 2027 sounds good"));
}

console.log("the registry wiring matches the stamp:");
{
  const policy = policyFor("calendar_dates");
  check("policy exists", !!policy);
  check("gate is the ask ('calendar')", policy?.gate === "calendar");
  check("cost is free (the stamp: free or llm-priced, never Light)", policy?.cost === "free");
  check("no egress — nothing leaves BeeZilla", policy?.egress !== true);
  check("declared in TOOL_REGISTRY", DECLARED_TOOL_NAMES.has("calendar_dates"));
  const decl = TOOL_REGISTRY.find((t) => t.name === "calendar_dates");
  check("declaration cost class is free", decl?.costClass === "free", decl?.costClass);
  check("not offered on an ordinary turn", !offeredToolNames({ draftGateOpen: false }).includes("calendar_dates"));
  check("not offered on a draft-gate turn that never asked", !offeredToolNames({ draftGateOpen: true }).includes("calendar_dates"));
  check("offered when the words ask", offeredToolNames({ draftGateOpen: true, calendar: true }).includes("calendar_dates"));
  const refusal = refusalFor("calendar_dates", { draftGateOpen: true });
  check("an unasked call is refused by name with a reason", !!refusal && /calendar files/.test(refusal), String(refusal));
  check("the schema takes no dates from the model", (() => {
    const params = (CALENDAR_DATES_TOOL as unknown as { function?: { parameters?: { properties?: Record<string, unknown>; required?: string[] } } }).function?.parameters;
    return !!params && Object.keys(params.properties ?? {}).every((k) => k === "timezone") && (params.required ?? []).length === 0;
  })());
  check("the schema forbids extra properties", (() => {
    const params = (CALENDAR_DATES_TOOL as unknown as { function?: { parameters?: { additionalProperties?: boolean } } }).function?.parameters;
    return params?.additionalProperties === false;
  })());
}

if (failures) {
  console.error(`\n${failures} FAILURE(S)`);
  process.exit(1);
}
console.log("\ncalendar-dates: all checks passed");
