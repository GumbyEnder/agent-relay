/**
 * calendar-dates — "Keep these dates" (stamped by buzzygrok, room 15326).
 *
 * The carry-through moment: BeeZilla plans plenty that has dates (SOW
 * milestones, rent and bill due dates, appointments, review deadlines) but
 * those dates never reach the person's actual calendar. This module takes the
 * dates OUT OF AN APPROVED JOB and makes them files: one downloadable .ics
 * plus a same-origin single-event .ics per event. Nothing goes out and
 * nothing syncs — BeeZilla generates, the person taps, their calendar app
 * owns it from there. There is no Google/Outlook compose URL anywhere here:
 * a compose link sends the event out on tap, which is exactly the outbound
 * act this surface must not make. No calendar connect either — token exchange
 * does not exist (BEEZILLA-CAPABILITIES), and none may be invented here.
 *
 * The rules this module keeps, verbatim from the stamp:
 *   - Only dates the approved job STATES become events. A date counted from
 *     the server's today is labelled or dropped — nothing here reads a clock
 *     to produce a date. Relative words ("in two weeks", "next Monday") are
 *     never computed; they come back under "needs your date".
 *   - No invented time. Everything is date-only, so every event is an ALL-DAY
 *     event (RFC 5545 DTSTART;VALUE=DATE) and no timezone can shift it.
 *   - Money and health stay "needs your date": a line about money or health
 *     without a stated date is listed, never dated.
 *   - A refusal names itself and returns NOTHING dateable — the model may not
 *     fall back to computing dates itself (the plan_dates lesson).
 *
 * Pure functions only: no database, no model call, no clock inside the
 * builders (generatedAt is passed in, so tests are deterministic).
 */

/** One date the approved work states, with the line that states it. */
export interface StatedEvent {
  /** YYYY-MM-DD, exactly as stated (validated as a real calendar date). */
  date: string;
  /** The stated line, trimmed — what the event IS, in the work's own words. */
  title: string;
  /** The full source line — why it is on the calendar. */
  source: string;
}

/** A line that talks about a date but does not state one. Never dated here. */
export interface NeedsDateLine {
  line: string;
  /** Why it is on the list instead of in the calendar. */
  why: "money-or-health" | "relative-time" | "no-year-stated";
}

export type ExtractResult =
  | { ok: true; events: StatedEvent[]; needsDate: NeedsDateLine[] }
  | { ok: false; error: string };

/** Hard ceiling on events per calendar — named refusal beyond it, never truncation. */
export const MAX_STATED_EVENTS = 50;

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];
const MONTH_ABBR = [
  "jan", "feb", "mar", "apr", "may", "jun",
  "jul", "aug", "sep", "sept", "oct", "nov", "dec",
];
// NON-capturing on purpose: this source is interpolated into the bigger date
// regexes below, and a capturing group here would shift every later group
// (the month name would eat the day group — caught by scripts/test-calendar-dates.ts).
const MONTH_ALTERNATION = [...MONTHS, ...MONTH_ABBR].join("|");
const MONTH_RE = new RegExp(`(?:${MONTH_ALTERNATION})\\.?`, "i");
/** Capturing twin, used ONLY to read the month name back out of a match. */
const MONTH_CAPTURE_RE = new RegExp(`(${MONTH_ALTERNATION})\\.?`, "i");
const MONTH_INDEX: Record<string, number> = {};
MONTHS.forEach((m, i) => { MONTH_INDEX[m] = i + 1; });
// Abbreviations are NOT position-indexed: "sept" sits between "sep" and
// "oct" in the alternation list, so a positional map shifted every month
// after it by one — "sept" read as 10, "oct" as 11, "nov" as 12, and "dec"
// as 13, which isRealDate rejects: "Pay by Dec 23, 2026." stated NO event,
// and "Oct 5, 2026" silently became November 5 (reviewer side-find, room
// 17965). Explicit abbreviation → month mapping instead; the alternation
// list order is untouched (the regex relies on backtracking, sep|sept).
const MONTH_ABBR_INDEX: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12,
};
for (const [abbr, mo] of Object.entries(MONTH_ABBR_INDEX)) {
  if (!(abbr in MONTH_INDEX)) MONTH_INDEX[abbr] = mo;
}

/** True when y/m/d is a real calendar date (UTC round-trip, no clock read). */
function isRealDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

function isoOf(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const MONEY_RE = /[$£€]\s?\d|\b(rent|bill|invoice|payment|pay|pays|deposit|fee|charge|cost|price|salary|wage|refund|budget|owe[sd]?|loan|mortgage|subscription)\b/i;
const HEALTH_RE = /\b(doctor|dr\.|appointment|medical|dental|dentist|hospital|clinic|therapy|therapist|prescription|medicine|surgery|check-?up|physio|optician|vaccination)\b/i;
const RELATIVE_RE = /\b(tomorrow|tonight|today|next week|next month|next quarter|asap|eod|eow|soon|by (?:end of (?:the )?(?:day|week|month|quarter|year)|eod|eow)|before |until |due |in \d+ ?(?:minutes?|hours?|days?|weeks?|months?)|(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday))\b/i;

/**
 * Did the owner ask, in words, to KEEP the dates as calendar files? The gate
 * is the ask, never the surface (the schedule_job lesson, room 13641): a turn
 * whose tool list is open for another reason must not stage calendar files.
 * Deliberately narrow — a miss falls back to honest chat, a false positive
 * would offer a staging tool on a turn that never asked for one.
 */
export function asksForCalendarDates(message: string): boolean {
  const m = message.toLowerCase();
  // An .ics by name, whatever else the sentence does.
  if (/\.ics\b/.test(m) || /\bics file\b/.test(m) || /\bcalendar file\b/.test(m) || /\bi cal\b/.test(m) || /\bical\b/.test(m)) return true;
  // The skill's own catchphrase — "keep these dates" — aimed at DATES, with
  // no calendar noun required. Excluded when the words are idiomatic
  // ("keep these dates in mind"), which is advice, not a file request.
  if (/\b(keep|save|carry)\b[^.!?\n]{0,25}\b(these|those|the)?\s*(dates|deadlines|milestones)\b/.test(m) && !/\bin mind\b|\bwhile\b/i.test(m)) return true;
  // Dates moved INTO a calendar: "put these dates in my calendar",
  // "export the due dates to my calendar". Deliberately requires a dates
  // noun — "put the dentist on my calendar" is an item placement the tool
  // cannot fulfil (it carries the approved job's stated dates and nothing
  // else), and firing on it would open the surface on a turn the tool
  // can only refuse (room 15356 test-agent-talk fixture, verify run
  // 48762983149). A miss falls back to honest chat; a false positive
  // buffers a streamed turn for a refusal.
  if (/\b(dates|deadlines|milestones|appointments|due dates)\b/.test(m) && /\b(as|into|to|onto|in)\b/.test(m) && /\b(calendar|i-cal|ical|\.ics)\b/.test(m)) return true;
  return false;
}

/**
 * Every date the text STATES, deterministically. Only fully explicit dates
 * become events: ISO (YYYY-MM-DD), "March 5, 2027", "5 March 2027",
 * "the 5th of March 2027". Ambiguous numeric forms (03/05/2027) are skipped —
 * reading them would be guessing. A date with no year ("the 5th of March")
 * is never completed from a clock: it goes to needsDate. Lines about money or
 * health without a stated date go to needsDate untouched — they stay "needs
 * your date", exactly like plan_dates leaves them undated.
 */
export function extractStatedDates(text: string): ExtractResult {
  const lines = String(text ?? "").split(/\r?\n/);
  const events: StatedEvent[] = [];
  const needsDate: NeedsDateLine[] = [];
  const seen = new Set<string>();

  const pushEvent = (date: string, line: string) => {
    const key = `${date}|${line.trim().slice(0, 120)}`;
    if (seen.has(key)) return;
    seen.add(key);
    events.push({ date, title: line.trim().replace(/\s+/g, " ").slice(0, 100), source: line.trim() });
  };

  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.length < 3) continue;
    let stated = false;

    // ISO dates: 2027-03-05.
    for (const mt of line.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
      const y = Number(mt[1]), mo = Number(mt[2]), d = Number(mt[3]);
      if (!isRealDate(y, mo, d)) continue;
      pushEvent(isoOf(y, mo, d), line);
      stated = true;
    }

    // "March 5, 2027" / "Mar 5 2027" (month first, year required).
    for (const mt of line.matchAll(new RegExp(`\\b${MONTH_RE.source}\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "gi"))) {
      const mo = MONTH_INDEX[mt[0].match(MONTH_CAPTURE_RE)![1]!.toLowerCase().replace(/\.$/, "")];
      const d = Number(mt[1]), y = Number(mt[2]);
      if (!mo || !isRealDate(y, mo, d)) continue;
      pushEvent(isoOf(y, mo, d), line);
      stated = true;
    }

    // "5 March 2027" / "the 5th of March 2027" (day first, year required).
    for (const mt of line.matchAll(new RegExp(`\\b(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE.source},?\\s+(\\d{4})\\b`, "gi"))) {
      const d = Number(mt[1]);
      const mo = MONTH_INDEX[mt[0].match(MONTH_CAPTURE_RE)![1]!.toLowerCase().replace(/\.$/, "")];
      const y = Number(mt[2]);
      if (!mo || !isRealDate(y, mo, d)) continue;
      pushEvent(isoOf(y, mo, d), line);
      stated = true;
    }

    if (stated) continue;

    // A date SHAPE with no year ("the 5th of March"): labelled, never completed.
    if (new RegExp(`\\b(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE.source}\\b`, "i").test(line)) {
      needsDate.push({ line, why: "no-year-stated" });
      continue;
    }

    // Money or health without a stated date stays "needs your date".
    if (MONEY_RE.test(line) || HEALTH_RE.test(line)) {
      needsDate.push({ line, why: "money-or-health" });
      continue;
    }

    // A relative deadline that was never computed into a date.
    if (RELATIVE_RE.test(line) && /\b(due|deadline|before|until|by|done|finish|land|deliver|submit|pay)\b/i.test(line)) {
      needsDate.push({ line, why: "relative-time" });
    }
  }

  events.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.title.localeCompare(b.title)));
  if (events.length > MAX_STATED_EVENTS) {
    return {
      ok: false,
      error: `the approved work states ${events.length} dates and a calendar holds at most ${MAX_STATED_EVENTS} — narrow which dates matter and ask again`,
    };
  }
  return { ok: true, events, needsDate: needsDate.slice(0, 20) };
}

// ── CR-62 (#740): the date scanner reply verification reads ─────────────

/** One date-shaped token found in a piece of text, with where it sat. */
export interface ScannedDate {
  /** As written in the text — the token a reply is judged on. */
  raw: string;
  /** Start offset in the scanned text. */
  index: number;
  /** Length of `raw`. */
  length: number;
  /** 1-12. */
  month: number;
  day: number;
  /** The stated year, or null when the text states none ("January 5"). */
  year: number | null;
  /** YYYY-MM-DD when a year is stated, else null. Never completed from a clock. */
  iso: string | null;
}

/**
 * Every date the text STATES, as spans — the reading half of `extractStatedDates`,
 * exported for the reply verifier (CR-62).
 *
 * Deliberately the same grammar as the calendar extractor and deliberately the same
 * refusals: a date with no year comes back with `year: null` (never completed from a
 * clock), and an ambiguous numeric form (03/05/2027) is not read at all — guessing
 * between March and May is how a verifier starts inventing evidence for itself.
 * Pure: no clock, no database.
 */
export function scanDates(text: string): ScannedDate[] {
  const body = String(text ?? "");
  const found: ScannedDate[] = [];
  const push = (m: RegExpMatchArray, month: number, day: number, year: number | null) => {
    if (!isRealDate(year ?? 2000, month, day)) return; // 2000 is a leap year: Feb 29 is real
    if (year !== null && !isRealDate(year, month, day)) return;
    found.push({
      raw: m[0],
      index: m.index ?? 0,
      length: m[0].length,
      month,
      day,
      year,
      iso: year === null ? null : isoOf(year, month, day),
    });
  };
  const monthOf = (s: string): number => {
    const name = (s.match(MONTH_CAPTURE_RE)?.[1] ?? "").toLowerCase().replace(/\.$/, "");
    return MONTH_INDEX[name] ?? 0;
  };

  // ISO dates: 2027-03-05.
  for (const m of body.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    push(m, Number(m[2]), Number(m[3]), Number(m[1]));
  }
  // "March 5, 2027" / "Mar 5 2027" / "March 5th" (year optional). `(?!\d)` keeps
  // "March 2027" from being read as "March 20": a day is one or two digits, whole.
  for (const m of body.matchAll(new RegExp(`\\b${MONTH_RE.source}\\s+(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?`, "gi"))) {
    const mo = monthOf(m[0]);
    if (!mo) continue;
    push(m, mo, Number(m[1]), m[2] ? Number(m[2]) : null);
  }
  // "5 March 2027" / "the 5th of March" (year optional).
  for (const m of body.matchAll(new RegExp(`\\b(?:the\\s+)?(\\d{1,2})(?!\\d)(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH_RE.source}(?:,?\\s+(\\d{4}))?`, "gi"))) {
    const mo = monthOf(m[0]);
    if (!mo) continue;
    push(m, mo, Number(m[1]), m[2] ? Number(m[2]) : null);
  }
  // Overlapping grammars ("5 March 2027" also matches the month-first shape) collapse
  // to one span per date: the longest raw at the same offset wins.
  const bySpan = new Map<string, ScannedDate>();
  for (const d of found) {
    const key = `${d.index}:${d.length}`;
    const prev = bySpan.get(key);
    if (!prev || (prev.year === null && d.year !== null)) bySpan.set(key, d);
  }
  return [...bySpan.values()].sort((a, b) => a.index - b.index);
}


// ── RFC 5545 packing ──────────────────────────────────────────────────────

const PRODID = "-//BeeZilla//calendar-dates//EN";

/** Escape a TEXT value per RFC 5545 §3.3.11 (backslash, semicolon, comma, newline). */
function escapeText(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** Fold one content line to ≤75 octets with CRLF + leading-space continuations. */
function foldLine(line: string): string {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const out: string[] = [];
  let cur = "";
  let curBytes = 0;
  for (const ch of line) {
    // First line caps at 75 octets; a continuation carries a leading space,
    // so its own content caps at 74 (RFC 5545 §3.1, measured in octets).
    const limit = out.length === 0 ? 75 : 74;
    const b = enc.encode(ch).length;
    if (curBytes + b > limit) {
      out.push(cur);
      cur = ch;
      curBytes = b;
    } else {
      cur += ch;
      curBytes += b;
    }
  }
  if (cur) out.push(cur);
  return out.join("\r\n ");
}

/** Deterministic non-clocking UID seed: FNV-1a over the event's own facts. */
function uidFor(seed: string, event: StatedEvent, index: number): string {
  const input = `${seed}|${index}|${event.date}|${event.title}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  const slug = seed.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "buzzy";
  return `${slug}-${h.toString(16).padStart(8, "0")}@buzzy.local`;
}

const TZ_RE = /^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+){1,2}$/;

function veventLines(event: StatedEvent, uid: string, dtstamp: string): string[] {
  // Date-only in, all-day out: DTEND is the next day, exclusive (RFC 5545).
  const [y, m, d] = event.date.split("-").map(Number);
  const end = new Date(Date.UTC(y, m - 1, d + 1));
  const dtEnd = isoOf(end.getUTCFullYear(), end.getUTCMonth() + 1, end.getUTCDate()).replace(/-/g, "");
  return [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART;VALUE=DATE:${event.date.replace(/-/g, "")}`,
    `DTEND;VALUE=DATE:${dtEnd}`,
    `SUMMARY:${escapeText(event.title)}`,
    `DESCRIPTION:${escapeText(`From the approved work: ${event.source}`)}`,
    "TRANSP:TRANSPARENT",
    "END:VEVENT",
  ];
}

function envelope(inner: string[], calName: string, timezone?: string): string {
  const head = [
    "BEGIN:VCALENDAR",
    `PRODID:${PRODID}`,
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(calName)}`,
  ];
  if (timezone && TZ_RE.test(timezone)) head.push(`X-WR-TIMEZONE:${timezone}`);
  return [...head, ...inner, "END:VCALENDAR"].map(foldLine).join("\r\n") + "\r\n";
}

export interface CalendarInput {
  /** Calendar name (usually the work item's title). */
  title: string;
  events: StatedEvent[];
  /** UID salt — the job's id, so re-runs are stable and distinct per job. */
  uidSeed: string;
  /** Passed in, never read here: the only timestamp is the generation stamp. */
  generatedAt: Date;
  /** IANA zone, ONLY if the person named one. All-day events are zone-free. */
  timezone?: string;
}

/** The downloadable .ics: every stated date as an all-day VEVENT. */
export function buildCalendarIcs(input: CalendarInput): string {
  const dtstamp = `${input.generatedAt.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z`;
  const inner: string[] = [];
  input.events.forEach((ev, i) => {
    inner.push(...veventLines(ev, uidFor(input.uidSeed, ev, i), dtstamp));
  });
  return envelope(inner, input.title, input.timezone);
}

/**
 * Pull the nth VEVENT out of a stored calendar and wrap it in its own
 * VCALENDAR — the same-origin single-event .ics. Index is 1-based; returns
 * null when the calendar holds no such event (a clean 404, never an empty file).
 */
export function singleEventIcs(calendarText: string, index: number): string | null {
  if (!Number.isInteger(index) || index < 1) return null;
  const blocks = String(calendarText ?? "").match(/BEGIN:VEVENT[\s\S]*?END:VEVENT/g);
  if (!blocks || blocks.length < index) return null;
  const block = blocks[index - 1]!;
  const nameMatch = String(calendarText).match(/X-WR-CALNAME:([^\r\n]*)/);
  const tzMatch = String(calendarText).match(/X-WR-TIMEZONE:([^\r\n]*)/);
  const inner = block.split(/\r?\n/).filter((l) => l.length > 0);
  // Unfold continuations before re-packing so the output folds cleanly again.
  const unfolded: string[] = [];
  for (const line of inner) {
    if (line.startsWith(" ") && unfolded.length) unfolded[unfolded.length - 1] += line.slice(1);
    else unfolded.push(line);
  }
  return envelope(unfolded, nameMatch ? nameMatch[1]!.trim() || "BeeZilla dates" : "BeeZilla dates", tzMatch ? tzMatch[1]!.trim() : undefined);
}

/** True when stored content really is one of our calendars (version-exact export guard). */
export function looksLikeCalendarIcs(text: string): boolean {
  return /BEGIN:VCALENDAR/.test(String(text ?? "")) && /BEGIN:VEVENT/.test(String(text ?? ""));
}

/** JSON schema for the calendar_dates tool. It takes NO dates from the model. */
export const CALENDAR_DATES_TOOL = {
  type: "function",
  function: {
    name: "calendar_dates",
    description:
      "Take the dates the APPROVED work states and make them calendar files: one downloadable .ics plus a same-origin single-event .ics link per event. " +
      "The tool reads the approved version of this job itself — you supply NO dates and may not add any. " +
      "Only dates the approved text literally states become events; a relative time comes back as 'needs your date', money and health lines stay undated, " +
      "and nothing is ever counted from today. Print the returned dated list and every link VERBATIM. " +
      "Never build a Google/Outlook compose link and never offer to connect a calendar — neither exists here.",
    parameters: {
      type: "object",
      properties: {
        timezone: {
          type: "string",
          description: "IANA timezone (e.g. America/New_York), ONLY if the person named one themselves. Omit otherwise — all-day events need no zone.",
        },
      },
      required: [],
      additionalProperties: false,
    },
  },
} as const;
