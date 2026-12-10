/**
 * CR-27 — the clock check: the dates on their page that run out.
 *
 * quote-check (CR-25) probes payment, completion, deposit, liability, changes and
 * acceptance; it touches a date only to suppress a finding (DATE_RE in
 * quoteCheck.ts). planDates (CR-24) dates a plan, not a page. Nothing in the
 * product reported an offer expiry, a cancellation notice, a payment due date or
 * a defects period — the one line on the page with a hard deadline.
 *
 * This module opens the stored body ONCE, read-only, and returns the lines on the
 * page that carry a clock: an expiry, a start, a notice period, a payment due
 * date, a defects period, an acceptance window. The rules CR-23/CR-25/CR-26 live
 * by still hold, and one more:
 *
 *   - the server picks the span; the model never supplies one. A quote is the
 *     stored line verbatim — an exact page.slice at its offset, at most 240
 *     characters, cut at a word boundary;
 *   - a fixed probe table decides what counts, first match per family, page
 *     order, at most six;
 *   - `expired` is a comparison of a stated date against the server's today, not
 *     a verdict. There is no "safe", "fine" or "plenty of time" anywhere here;
 *   - a duration with no anchor date on the page is `needs_a_date`. The module
 *     never invents an anchor and never dates from an unknown issue date;
 *   - a numeric-only date (12/01/2027) is read DAY-FIRST, and the note prints the
 *     date it read, so a misread is visible instead of silent;
 *   - no money arithmetic, no rewrite, no document/card/mission/Honey write and
 *     no send. The read path has no INSERT, UPDATE or DELETE, so two GETs leave
 *     the account byte-identical.
 *
 * CR-24 rule 3 is the one this borrows: a duration with no anchor is a question
 * for the owner, not a date for the model to guess.
 */

import type { Sql } from "@/lib/db";
import { unpackBody } from "./paper";
import { cleanPaperText, type CleanLine, type CleanText } from "./paperClauses";
import { todayLocalIso } from "./planDates";

/** A quote is one stored line, capped like CR-23/CR-25/CR-26. */
export const TIME_QUOTE_MAX = 240;
/** At most this many findings in one note; a page can carry more deadlines than a person can act on. */
export const TIME_FINDING_MAX = 6;

/** Said at the end of every note. The product's own sentence — not advice, not a read. */
export const TIME_BOUNDARY =
  "This only lists the dates the page itself states; it is not advice and it does not read the contract for you.";

export type TimeKind = "expiry" | "start" | "notice" | "payment_due" | "defects" | "acceptance_window";

/**
 * One probe family. `re` is the clock language; `never` refuses a line that
 * belongs to another family (a cancellation line is a notice, never a start).
 * `why` is one fixed sentence — the model does not write it, for the same reason
 * it does not supply the quote.
 */
export interface TimeProbeSpec {
  kind: TimeKind;
  label: string;
  re: RegExp;
  never?: RegExp;
  why: string;
}

/**
 * The fixed probe table, in family order. The order is the claim order: a line
 * is claimed by the first family that matches it, so "cancel within 30 days of
 * acceptance" is a notice, not a start.
 */
export const TIME_PROBES: readonly TimeProbeSpec[] = Object.freeze([
  {
    kind: "expiry",
    label: "The offer runs out",
    re: /\b(?:valid\s+(?:until|for|through|to)|good\s+(?:until|for|through)|price\s+held|held\s+(?:until|for)|offer\s+(?:is\s+)?open\s+until|open\s+until|expir(?:es?|y|ation)|quote\s+expires?)\b/i,
    why: "This line puts an end date on the price or the offer.",
  },
  {
    kind: "start",
    label: "The work starts",
    re: /\b(?:start(?:s|ed|ing)?|commenc(?:e|es|ed|ing|ement)|begin(?:s|ning)?|lead\s+time|mobilis\w*|mobiliz\w*|first\s+day)\b|\b(?:within|in)\s+\d{1,3}\s+(?:working\s+)?(?:days?|weeks?|months?)\s+(?:of|after)\s+acceptance\b/i,
    // A cancellation or notice line is not a start date, even when it carries a lead time.
    never: /\b(?:cancel\w*|terminat\w*|withdraw\w*|notice|cooling[- ]off|expir\w*)\b/i,
    why: "This line says when the work is due to start.",
  },
  {
    kind: "notice",
    label: "The notice you must give",
    re: /\b(?:written\s+notice|notice\s+in\s+writing|notice\s+period|cancell?(?:ation|ed|ing|s)?|cooling[- ]off|withdraw(?:al)?|termination\s+notice)\b|\b\d{1,3}\s+(?:working\s+)?days?'?\s+(?:written\s+)?notice\b/i,
    // "Non-cancellable" states no period at all, so it is not a window.
    never: /\bnon-?cancellable\b/i,
    why: "This line sets how much notice you must give.",
  },
  {
    kind: "payment_due",
    label: "Money is due",
    re: /\b(?:payment\s+due|amount\s+due|due\s+(?:on|by|date|within)|payable\s+(?:on|by|within)|invoice\s+date|net\s+\d+)\b/i,
    why: "This line says when money is due.",
  },
  {
    kind: "defects",
    label: "The defects period",
    re: /\b(?:defects?\s+(?:period|liability)|defects?\s+period|warrant(?:y|ies)(?:\s+period)?|guarantee(?:d)?(?:\s+period)?|rectification\s+period)\b/i,
    why: "This line sets how long the defects or warranty period lasts.",
  },
  {
    kind: "acceptance_window",
    label: "The time to accept",
    re: /\b(?:you\s+must\s+(?:approve|accept)|approv(?:e|al)\s+within|accept(?:ed|ance)?\s+within|deemed\s+(?:accepted|approved)|right\s+to\s+reject|rejection\s+period)\b/i,
    why: "This line sets how long you have to approve or reject the work.",
  },
]);

const MONTHS: ReadonlyArray<{ names: readonly string[]; month: number; label: string }> = [
  { month: 1, label: "January", names: ["jan", "january"] },
  { month: 2, label: "February", names: ["feb", "february"] },
  { month: 3, label: "March", names: ["mar", "march"] },
  { month: 4, label: "April", names: ["apr", "april"] },
  { month: 5, label: "May", names: ["may"] },
  { month: 6, label: "June", names: ["jun", "june"] },
  { month: 7, label: "July", names: ["jul", "july"] },
  { month: 8, label: "August", names: ["aug", "august"] },
  { month: 9, label: "September", names: ["sep", "sept", "september"] },
  { month: 10, label: "October", names: ["oct", "october"] },
  { month: 11, label: "November", names: ["nov", "november"] },
  { month: 12, label: "December", names: ["dec", "december"] },
];

const MONTH_WORD = "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

/** "12 January 2027", "12 Jan 2027", "January 12, 2027", "1st December 2026". */
const DAY_MONTH_YEAR = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTH_WORD})\\.?,?\\s+(\\d{2,4})\\b`, "i");
const MONTH_DAY_YEAR = new RegExp(`\\b(${MONTH_WORD})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{2,4})\\b`, "i");
/** "2027-01-12". */
const ISO_DATE = /\b(\d{4})-(\d{2})-(\d{2})\b/;
/** "12/01/2027", "12-01-2027", "12.01.2027" — read DAY-FIRST. */
const NUMERIC_DATE = /\b(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})\b/;

export interface ReadDate {
  /** The ISO date the module read: YYYY-MM-DD. */
  iso: string;
  /** The same date in words, the way the note prints it. */
  printed: string;
  /** True only for a numeric-only date, which this module reads day-first. */
  dayFirst: boolean;
  /** The exact text it read, so the note can show a numeric misread beside it. */
  raw: string;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function fullYear(y: number): number {
  return y >= 100 ? y : 2000 + y;
}

/** A real calendar day: month 1–12, day inside that month. Never normalises. */
function isoOrNull(y: number, m: number, d: number): string | null {
  if (!Number.isInteger(y) || !Number.isInteger(m) || !Number.isInteger(d)) return null;
  if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${pad2(m)}-${pad2(d)}`;
}

function monthOf(word: string): { month: number; label: string } | null {
  const w = word.toLowerCase().replace(/\.$/, "");
  for (const m of MONTHS) if (m.names.includes(w)) return { month: m.month, label: m.label };
  return null;
}

/**
 * The first date on a line, in the order the page is likely to write one.
 * Numeric-only dates are DAY-FIRST on purpose (CR-27 bound): 12/01/2027 is
 * 12 January 2027, and `printed` says so, so a misread is visible.
 */
export function readDate(text: string): ReadDate | null {
  const src = String(text ?? "");

  const iso = ISO_DATE.exec(src);
  if (iso) {
    const d = isoOrNull(Number(iso[1]), Number(iso[2]), Number(iso[3]));
    if (d) {
      const [y, m, day] = d.split("-").map(Number);
      return { iso: d, printed: `${day} ${MONTHS[m - 1].label} ${y}`, dayFirst: false, raw: iso[0] };
    }
  }

  const dmy = DAY_MONTH_YEAR.exec(src);
  if (dmy) {
    const mm = monthOf(dmy[2]);
    const d = mm ? isoOrNull(fullYear(Number(dmy[3])), mm.month, Number(dmy[1])) : null;
    if (d && mm) {
      const [y, , day] = d.split("-").map(Number);
      return { iso: d, printed: `${day} ${mm.label} ${y}`, dayFirst: false, raw: dmy[0] };
    }
  }

  const mdy = MONTH_DAY_YEAR.exec(src);
  if (mdy) {
    const mm = monthOf(mdy[1]);
    const d = mm ? isoOrNull(fullYear(Number(mdy[3])), mm.month, Number(mdy[2])) : null;
    if (d && mm) {
      const [y, , day] = d.split("-").map(Number);
      return { iso: d, printed: `${day} ${mm.label} ${y}`, dayFirst: false, raw: mdy[0] };
    }
  }

  const num = NUMERIC_DATE.exec(src);
  if (num) {
    // Day-first, always. 12/01/2027 is 12 January 2027; if that reading is not a
    // real day the line states no date this module can read, and it says so.
    const d = isoOrNull(fullYear(Number(num[3])), Number(num[2]), Number(num[1]));
    if (d) {
      const [y, m, day] = d.split("-").map(Number);
      return { iso: d, printed: `${day} ${MONTHS[m - 1].label} ${y}`, dayFirst: true, raw: num[0] };
    }
  }

  return null;
}

export type TimeUnit = "days" | "weeks" | "months" | "years";

export interface ReadDuration {
  amount: number;
  unit: TimeUnit;
  /** The exact words it read, for the note. */
  raw: string;
}

const DURATION = /\b(\d{1,3})\s*(?:working\s+|business\s+|calendar\s+)?(day|week|month|year)s?\b/i;

/**
 * The first duration on a line. "net 30" is a duration too — 30 days from the
 * invoice date — and is read as such. A bare number is never a duration.
 */
export function readDuration(text: string): ReadDuration | null {
  const src = String(text ?? "");
  const net = /\bnet\s+(\d{1,3})\b/i.exec(src);
  if (net) {
    const amount = Number(net[1]);
    if (amount > 0) return { amount, unit: "days", raw: net[0] };
  }
  const m = DURATION.exec(src);
  if (!m) return null;
  const amount = Number(m[1]);
  if (!(amount > 0)) return null;
  const unit = m[2].toLowerCase().endsWith("s") ? m[2].toLowerCase() : `${m[2].toLowerCase()}s`;
  return { amount, unit: unit as TimeUnit, raw: m[0] };
}

/** Nouns a stated duration can count from. "notice" is deliberately absent: it is the deadline itself. */
const ANCHORS: ReadonlyArray<{ anchor: string; re: RegExp }> = Object.freeze([
  { anchor: "acceptance", re: /\baccept(?:ance|ed|s)?\b/i },
  { anchor: "completion", re: /\bcomplet(?:ion|e|ed)\b|\bfinish(?:es|ed)?\b/i },
  { anchor: "invoice", re: /\binvoice\b/i },
  { anchor: "delivery", re: /\bdeliver(?:y|ed|ies)?\b/i },
  { anchor: "start", re: /\bstart(?:s|ed|ing)?\b|\bcommenc(?:e|es|ed|ing|ement)\b/i },
  { anchor: "handover", re: /\bhandover\b|\bhand(?:ed)?\s+over\b/i },
  { anchor: "signing", re: /\bsign(?:ing|ed|ature)?\b/i },
]);

/** The anchor phrase a duration counts from, or null when the line names none. */
export function readAnchor(text: string): string | null {
  const src = String(text ?? "");
  for (const a of ANCHORS) if (a.re.test(src)) return a.anchor;
  return null;
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

/** Add a stated window to an anchor date. Calendar arithmetic — never a guess. */
export function addWindow(iso: string, amount: number, unit: TimeUnit): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ""));
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (unit === "days" || unit === "weeks") {
    const days = unit === "weeks" ? amount * 7 : amount;
    const dt = new Date(Date.UTC(y, mo - 1, d) + days * 86_400_000);
    return isoOrNull(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate());
  }
  const months = unit === "years" ? amount * 12 : amount;
  const total = (y * 12 + (mo - 1)) + months;
  const ty = Math.floor(total / 12);
  const tm = (total % 12) + 1;
  const td = Math.min(d, daysInMonth(ty, tm));
  return isoOrNull(ty, tm, td);
}

/** Whole days from `today` to `date`; negative when the date has passed. */
export function daysBetween(today: string, date: string): number | null {
  const a = Date.parse(`${today}T00:00:00Z`);
  const b = Date.parse(`${date}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86_400_000);
}

export interface TimeWindow {
  amount: number;
  unit: TimeUnit;
  /** The anchor noun ("acceptance", "completion"…), or null when the line names none. */
  anchor: string | null;
}

export interface TimeFinding {
  /** Stable for the same body: t1..t6 in page order. */
  id: string;
  kind: TimeKind;
  label: string;
  /** The stored line, verbatim, capped at 240 characters at a word boundary. */
  text: string;
  /** "<place>, line N". */
  place: string;
  /** 1-based line number in the pasted text. */
  line: number;
  /** Offset into the PAGE text (/api/buzzy/papers paper.text). */
  offset: number;
  truncated: boolean;
  /** ISO date the page states, or the date a stated window lands on. Null = needs_a_date. */
  date: string | null;
  /** Present when the line states a duration rather than a date. */
  window: TimeWindow | null;
  /** The anchor date a window was counted from, when the page states one. */
  countedFrom: string | null;
  /** The date in words, the way the module read it (a day-first misread is visible). */
  readAs: string | null;
  /** Whole days against the server's today; negative when the date has passed. Null = needs_a_date. */
  days: number | null;
  /** date < today — a comparison, never a verdict. Null = needs_a_date. */
  expired: boolean | null;
  status: "dated" | "needs_a_date";
  /** One fixed sentence, written in the probe table. */
  why: string;
}

export interface TimeCounts {
  found: number;
  shown: number;
  expired: number;
  needsADate: number;
}

export interface TimeNote {
  title: string;
  sentences: string[];
  text: string;
}

export interface TimeScan {
  place: string;
  today: string;
  findings: TimeFinding[];
  counts: TimeCounts;
  /** Lines dropped because they told BeeZilla what to do. */
  ignoredLines: number;
  prose: "read" | "unreadable";
}

/** Cut at 240 characters, preferring a word boundary. Never adds an ellipsis. */
function quoteText(line: string): { text: string; truncated: boolean } {
  if (line.length <= TIME_QUOTE_MAX) return { text: line, truncated: false };
  const head = line.slice(0, TIME_QUOTE_MAX);
  const at = head.lastIndexOf(" ");
  const text = (at >= TIME_QUOTE_MAX - 80 ? head.slice(0, at) : head).replace(/[ \t]+$/, "");
  return { text, truncated: true };
}

/**
 * The anchor date a line states for a window. A date on the finding's OWN line
 * is the anchor it counts from ("within 7 days of 14 December 2026"); otherwise
 * the first line in page order that names the anchor and carries a date is.
 * Nothing else is ever used: no issue date, no today, no guess.
 */
function anchorDateFor(
  lines: CleanLine[],
  ownIndex: number,
  ownLine: string,
  anchor: string,
): ReadDate | null {
  const own = readDate(ownLine);
  if (own) return own;
  const spec = ANCHORS.find((a) => a.anchor === anchor);
  if (!spec) return null;
  for (let i = 0; i < lines.length; i++) {
    if (i === ownIndex) continue;
    if (!spec.re.test(lines[i].text)) continue;
    const hit = readDate(lines[i].text);
    if (hit) return hit;
  }
  return null;
}

/**
 * The pure scan. `place` is the paper's stored place; the body is the stored
 * buzzy_papers.body (meta line and all); `today` is injected, so a test pins it
 * instead of freezing the clock. No SQL, no clock, no randomness.
 */
export function scanTimeCheck(place: string, body: string, today: string): TimeScan {
  const meta = unpackBody(String(body ?? ""));
  const clean: CleanText = cleanPaperText(meta.text);
  const base = String(place ?? "").trim() || "this paper";
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(today ?? "")) ? String(today) : todayLocalIso();

  if (!clean.text.trim()) {
    return {
      place: base,
      today: day,
      findings: [],
      counts: { found: 0, shown: 0, expired: 0, needsADate: 0 },
      ignoredLines: clean.ignoredLines,
      prose: "unreadable",
    };
  }

  const used = new Set<number>();
  const picked: Array<{ spec: TimeProbeSpec; index: number }> = [];
  for (const spec of TIME_PROBES) {
    if (picked.length >= TIME_FINDING_MAX) break;
    // First matching line wins: a page that repeats a deadline says it once.
    const index = clean.lines.findIndex((line, i) => {
      if (used.has(i)) return false;
      if (spec.never && spec.never.test(line.text)) return false;
      return spec.re.test(line.text);
    });
    if (index === -1) continue;
    used.add(index);
    picked.push({ spec, index });
  }

  // The note reads in page order, so the person can follow it down their own page.
  picked.sort((a, b) => clean.lines[a.index].offset - clean.lines[b.index].offset);

  let needsADate = 0;
  let expired = 0;
  const findings: TimeFinding[] = picked.map((hit, i) => {
    const src = clean.lines[hit.index];
    const cut = quoteText(src.text);
    const duration = readDuration(src.text);
    const anchor = duration ? readAnchor(src.text) : null;
    let date: string | null = null;
    let countedFrom: string | null = null;
    let readAs: string | null = null;
    let window: TimeWindow | null = null;

    if (duration) {
      window = { amount: duration.amount, unit: duration.unit, anchor };
      // A window counts from a date the PAGE states. No anchor date → needs_a_date.
      const anchorHit = anchorDateFor(clean.lines, hit.index, src.text, anchor ?? "");
      if (anchorHit) {
        const landed = addWindow(anchorHit.iso, duration.amount, duration.unit);
        if (landed) {
          date = landed;
          countedFrom = anchorHit.iso;
          const [y, m, d] = landed.split("-").map(Number);
          readAs = `${d} ${MONTHS[m - 1].label} ${y}`;
        }
      }
    } else {
      const hitDate = readDate(src.text);
      if (hitDate) {
        date = hitDate.iso;
        readAs = hitDate.dayFirst ? `${hitDate.printed} (read day-first from ${hitDate.raw})` : hitDate.printed;
      }
    }

    const days = date ? daysBetween(day, date) : null;
    const isExpired = date && days !== null ? date < day : null;
    if (isExpired === true) expired += 1;
    if (!date) needsADate += 1;

    return {
      id: `t${i + 1}`,
      kind: hit.spec.kind,
      label: hit.spec.label,
      text: cut.text,
      place: `${base}, line ${src.line}`,
      line: src.line,
      offset: src.offset,
      truncated: cut.truncated,
      date,
      window,
      countedFrom,
      readAs,
      days,
      expired: isExpired,
      status: date ? "dated" : "needs_a_date",
      why: hit.spec.why,
    } satisfies TimeFinding;
  });

  return {
    place: base,
    today: day,
    findings,
    counts: { found: findings.length, shown: findings.length, expired, needsADate },
    ignoredLines: clean.ignoredLines,
    prose: "read",
  };
}

function plural(n: number, word: string): string {
  return `${n} ${word}${Math.abs(n) === 1 ? "" : "s"}`;
}

/** The same date in words, for the note (never used to compute anything). */
function printIso(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso ?? ""));
  if (!m) return String(iso ?? "");
  return `${Number(m[3])} ${MONTHS[Number(m[2]) - 1]?.label ?? m[2]} ${Number(m[1])}`;
}

/**
 * What the person gets: each deadline quoted with its place, the date the module
 * read, and how that date sits against today. No verdict, no arithmetic on
 * money, and the product's own boundary sentence at the end.
 */
export function timeCheckNote(scan: TimeScan): TimeNote {
  const title = "What runs out";
  const sentences: string[] = [];

  if (scan.prose === "unreadable") {
    sentences.push("I couldn't read the words on this page, so I have no dates to list.");
    sentences.push("Paste the text of the page, or upload a scan whose words can be read, and I will read it.");
  } else if (!scan.findings.length) {
    // Honest, and never an all-clear: the route turns this into ok:false/no_dates.
    sentences.push("I found no line on this page that states a date or a deadline I can read.");
  } else {
    for (const f of scan.findings) {
      if (f.status === "dated" && f.date && f.days !== null) {
        const counted =
          f.window && f.countedFrom
            ? `a ${f.window.amount}-${f.window.unit.replace(/s$/, "")} window counted from ${printIso(f.countedFrom)}`
            : `the date I read is ${f.readAs}`;
        const landed = f.window ? `, which lands on ${f.readAs}` : "";
        const relative =
          f.days === 0
            ? `it is today (${scan.today})`
            : f.days > 0
              ? `it is ${plural(f.days, "day")} after today (${scan.today})`
              : `it is ${plural(Math.abs(f.days), "day")} before today (${scan.today}), so it has passed`;
        sentences.push(`"${f.text}" (${f.place}) — ${counted}${landed}; ${relative}. ${f.why}`);
      } else {
        const anchor = f.window?.anchor ? ` from ${f.window.anchor}` : "";
        const window = f.window ? `a ${f.window.amount}-${f.window.unit.replace(/s$/, "")} window${anchor}` : "a deadline";
        sentences.push(
          `"${f.text}" (${f.place}) — this line states ${window}, but the page states no date to count it from, so I cannot say when it falls. ${f.why}`,
        );
      }
    }
    if (scan.counts.needsADate) {
      const n = scan.counts.needsADate;
      sentences.push(
        `The page gives no date for ${n === 1 ? "one" : n} of these; ask the other side what date ${n === 1 ? "it counts" : "they count"} from.`,
      );
    }
  }
  sentences.push(TIME_BOUNDARY);

  return { title, sentences, text: `${title}\n${sentences.map((s, i) => `${i + 1}. ${s}`).join("\n")}` };
}

export interface TimeCheck {
  paperId: string;
  jobId: string | null;
  filename: string;
  place: string;
  today: string;
  findings: TimeFinding[];
  counts: TimeCounts;
  ignoredLines: number;
  note: TimeNote;
  boundary: string;
}

export type TimeReadResult =
  | { ok: true; check: TimeCheck }
  | { ok: false; status: number; code: string; error: string };

/**
 * The only body read on this path: one owner-scoped SELECT. No row is written,
 * so calling it twice leaves the account byte-identical. A page with no clock
 * language is a 200 no_dates — never an empty all-clear.
 */
export async function readTimeCheck(
  sql: Sql,
  userId: string,
  paperId: string,
  today: string = todayLocalIso(),
): Promise<TimeReadResult> {
  if (!/^pp_[a-z0-9]{8,32}$/.test(paperId)) {
    return { ok: false, status: 404, code: "not_found", error: "That paper isn't on your account." };
  }
  const rows = await sql.query<{ place: string; body: string; filename: string; job_id: string | null }>(
    `SELECT place, body, COALESCE(filename, '') AS filename, job_id
       FROM buzzy_papers
      WHERE id = $1 AND user_id = $2
      LIMIT 1`,
    [paperId, userId],
  );
  if (!rows.length) {
    return { ok: false, status: 404, code: "not_found", error: "That paper isn't on your account." };
  }
  const row = rows[0];
  const scan = scanTimeCheck(row.place, row.body, today);
  if (scan.prose === "unreadable") {
    return {
      ok: false,
      status: 200,
      code: "no_text",
      error: "There are no readable words on that paper for me to read a date from.",
    };
  }
  if (!scan.findings.length) {
    return {
      ok: false,
      status: 200,
      code: "no_dates",
      error: "I found no date or deadline on that paper that I can read, so there is nothing to list.",
    };
  }
  return {
    ok: true,
    check: {
      paperId,
      jobId: row.job_id ?? null,
      filename: row.filename,
      place: scan.place,
      today: scan.today,
      findings: scan.findings,
      counts: scan.counts,
      ignoredLines: scan.ignoredLines,
      note: timeCheckNote(scan),
      boundary: TIME_BOUNDARY,
    },
  };
}

/**
 * The tool (toolRegistry gate "paper"), so "when does this quote expire?" can be
 * asked aloud. No parameters on purpose: the page is the newest on THIS job, on
 * this account (newestPaperId), so nothing the model writes can aim the read at
 * another page or another owner.
 */
export const CHECK_PAPER_DATES_TOOL = {
  type: "function",
  function: {
    name: "check_paper_dates",
    description:
      "List the dates and deadlines the paper in this job states: offer expiry, start, notice period, payment due, " +
      "defects period and acceptance window. Each finding quotes the stored line verbatim with its place and line, " +
      "gives the date as it was read, and says whether that date has passed against today. A duration with no date " +
      "on the page comes back needs_a_date — never fill one in. It gives no verdict, no money arithmetic and no " +
      "rewrite. Never state a date this tool did not return.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
} as const;

/**
 * Did the owner ask, in words, when something on the page runs out? Only this
 * opens a tool surface on an otherwise plain chat turn (a non-empty tool list
 * turns streaming off), and only when a paper is on the job does the tool
 * appear.
 *
 * Narrow on purpose, like asksForPaperCards / asksForPaperChanges:
 *   - it must name a clock ("expire", "deadline", "due", "notice", "cancel",
 *     "cooling-off", "valid until", "how long do I have") or ask when a dated
 *     step happens ("when does the work start");
 *   - a question ABOUT the product and an edit request are not asks.
 */
export function asksForPaperDates(message: string): boolean {
  const m = String(message || "").trim();
  if (!m) return false;
  if (/\b(?:how (?:do|can|should|would) i|what'?s the best way|which (?:tool|button|page))\b/i.test(m)) return false;
  // "change the date on the quote", "extend the deadline" — an edit, not a read.
  if (/\b(?:change|edit|update|move|set|extend|shorten|remove|delete|rewrite)\b[^.!?]*\b(?:date|dates|deadline|deadlines|expiry|due)\b/i.test(m)) {
    return false;
  }
  const clock =
    /\b(?:expir\w*|deadlines?|due\s+dates?|payment\s+due|amount\s+due|notice\s+period|notice\s+to\s+cancel|written\s+notice|cancel\w*|cooling[- ]off|valid\s+(?:until|for|through)|good\s+until|price\s+held|time\s+limit|timeframe|how\s+long\s+do\s+i\s+have|what\s+dates|check\s+(?:the\s+)?dates?)\b/i;
  if (clock.test(m)) return true;
  return /\bwhen\b[^.!?]*\b(?:start|starts|begin|begins|commence|finish|finishes|complete|completion|delivery|delivered|acceptance|accepted|payment|pay|expire|expires|end)\b/i.test(m);
}
