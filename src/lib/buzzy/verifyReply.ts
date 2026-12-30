/**
 * CR-62 (#740) — every date, figure and citation is checked against its source.
 *
 * replyGuards.ts repairs known SHAPES after the fact: a weekday beside a date, a
 * total near the calculator's result, a citation line for a page nobody opened,
 * a bracket blank. That is a repair layer, and repair is not verification: a date
 * or a number with no source anywhere in the turn has no shape to be repaired
 * from, so it passes untouched. Two live failures came through exactly that gap —
 * an invented "January 5th, 2027" (#731) and an invented "Tuesday, December 24th".
 *
 * This pass is the check, not the repair:
 *   1. it reads the reply and names every DATE, MONEY figure, NUMBER and CITATION
 *      in it, with its span;
 *   2. it normalises each one ('$$2,105.25' → 2105.25, 'Jan 5' → 01-05, 'next
 *      Wednesday' → the Wednesday it means, resolved against today) and looks for
 *      that same fact in the evidence: the person's own words this session, every
 *      tool result this turn (calculator, read_table, a page read, the calendar
 *      tool), and today's date;
 *   3. an item with no source is decided by the policy table below — ask the person
 *      for the fact, or mark it 'unconfirmed' — and never stated as fact.
 *
 * REPORT MODE FIRST. The default is `report`: it logs every unverified item and
 * returns the reply BYTE FOR BYTE. Enforcement is a flag, not an edit —
 * `BZ_VERIFY_REPLY=enforce` turns the same decisions into text changes, so the
 * falsy-positive rate can be measured on real turns before anything is rewritten
 * (CR-60 gates on this; the reason is #740's own risk note: over-flagging makes
 * replies feel evasive).
 *
 * What this pass deliberately does NOT do: it never computes a date from a clock
 * (calendarDates.ts owns that rule — a relative word is resolved only because the
 * person said it and today is known evidence), it never invents a substitute fact,
 * and it does not judge a bare weekday ("mention Tuesday") — a weekday with no date
 * beside it is not a claim about a day, and flagging it would be noise, not evidence.
 *
 * The asymmetry the audit found (CR-62 slice 3, #740): the REPLY is not judged on a
 * bare weekday, but the person's OWN bare weekday ("due friday") IS evidence — a
 * weekday they said is a commitment to a day, and a reply that resolved it to
 * "Friday, December 25th" was being flagged as invented because no scanner reads a
 * bare weekday. Evidence reads wider than claims; the two readers below close the
 * audit's format gaps without widening what a reply may claim.
 */
import { createHash } from "node:crypto";
import { scanDates } from "./calendarDates";
import { figureKey, urlsIn, type CalculatorFigure, type ReadPage } from "./replyGuards";

/** How the pass behaves. `report` is the default and changes nothing. */
export type VerifyMode = "report" | "enforce" | "off";

/** The flag that flips report mode into enforcement, without a code change. */
export const VERIFY_REPLY_FLAG = "BZ_VERIFY_REPLY";

/**
 * Which mode the turn runs in. Unset, empty, "report" or anything unrecognised is
 * `report` — the safe side of the only switch that can rewrite a reply. "off" turns
 * the pass off entirely (it is the escape hatch for a bad deploy); "enforce" rewrites.
 */
export function verifyReplyMode(env: Record<string, string | undefined> = process.env): VerifyMode {
  const raw = String(env?.[VERIFY_REPLY_FLAG] ?? "").trim().toLowerCase();
  if (raw === "enforce") return "enforce";
  if (raw === "off" || raw === "0" || raw === "false" || raw === "no") return "off";
  return "report";
}

/** The kinds of fact the pass checks. One policy row each. */
export type VerifyKind = "date" | "money" | "number" | "citation";

/** What happens to an item the evidence does not back. */
export type VerifyAction = "pass" | "note" | "pin" | "ask" | "mark" | "strip";

/**
 * The policy table (#740's "a policy table per item type decides ask vs mark").
 *
 *   date     — ask. A date is a commitment: a wrong one is a missed meeting, and the
 *              person always knows the answer, so ask rather than hedge.
 *   money    — mark. A figure is usually a computed or quoted one with a result
 *              nearby: `pinCalculatorFigures` repairs it when it is the calculator's
 *              own outcome, so the verifier marks what is left instead of deleting a
 *              comparison the reply is built around. "What is left" excludes figures
 *              the evidence itself reaches: one that a grounded figure times a whole
 *              number of periods, or adds up to, within the rounding those figures
 *              carry, is grounded-with-note (`note`) — kept as written, logged as
 *              derived (CR-62 slice 4, the audit's money class, #740).
 *   number   — mark. Same reasoning, no pin to lean on.
 *   citation — strip. A link is either a source the turn had or it is not a source;
 *              an "unconfirmed" link is still an invented citation.
 */
export const VERIFY_POLICY: Record<VerifyKind, VerifyAction> = {
  date: "ask",
  money: "mark",
  number: "mark",
  citation: "strip",
};

/** The one sentence a reply says instead of a date it cannot source. */
export const NO_DATE_LINE = "I don't have a date for that — what date should I use?";

/** One fact the pass found in the reply, and what it decided about it. */
export interface VerifyItem {
  kind: VerifyKind;
  /** As written in the reply — what the person would read. */
  text: string;
  /** The normalised key the comparison used: ISO date, figure key, link key. */
  key: string;
  /** Start offset in the reply. */
  index: number;
  /** Length of `text` in the reply. */
  length: number;
  /** `pass` when the evidence vouched for it, `note` when the evidence reaches it by arithmetic within rounding; otherwise the policy's action. */
  action: VerifyAction;
  /** One clause, safe to log: why it passed or failed. */
  reason: string;
  /** The evidence fragment that vouched for it (a quote, a link, "the calculator"). */
  source?: string;
}

/** The turn's evidence: what the reply is allowed to know. */
export interface ReplyEvidence {
  /**
   * The person's messages this session, and any attachment text the turn was given.
   * One entry per message/document, so a log can say which one vouched.
   */
  ownerText?: Array<string | null | undefined>;
  /**
   * Every tool result this turn — the calculator's working, a read_table payload, the
   * body of a page read, the calendar tool's dated list. Tool messages are gone from
   * the prompt by settle time, so the caller collects them as they land.
   */
  toolResults?: Array<string | null | undefined>;
  /** The pages this turn actually READ, body included. */
  readPages?: ReadPage[];
  /** The calculator's results this turn, expression and value. */
  calculator?: CalculatorFigure[];
  /**
   * Today, decided by the caller (the server passes `new Date()`; tests pass a fixed
   * date). Today's date is itself evidence: a reply that says "today" is right.
   */
  today?: Date | string;
}

/** What the pass decided, for the caller and for CR-63's turn log. */
export interface VerifyResult {
  mode: VerifyMode;
  /** The reply after the pass. In `report` and `off` it is the input, byte for byte. */
  text: string;
  /** Every item examined, verified or not. */
  items: VerifyItem[];
  /** Items the evidence did not back. Derived figures are grounded-with-note and are not here. */
  unverified: VerifyItem[];
  /** One line per unverified item, then per noted derivation, plus a tally — what CR-63 logs. */
  log: string[];
  /**
   * sha256 of the judged text, first 12 hex — the draft binding (CR-62 slice 3).
   * Every line this pass logs carries it, so an audit flag binds to the exact text
   * that was verified and not only to the draft that was later saved.
   */
  textHash: string;
}

// ── dates: normalising what the reply says against what the turn knows ─────

const WEEKDAY_NAMES = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** YYYY-MM-DD for a Date in the server's own calendar, or for a YYYY-MM-DD string. */
function ymdOf(when: Date | string | undefined): string {
  if (typeof when === "string") {
    const m = when.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  }
  const d = when instanceof Date && !Number.isNaN(when.getTime()) ? when : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** Add days to a YYYY-MM-DD on the UTC grid (no clock, no DST, no zone). */
function addDays(ymd: string, days: number): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const at = new Date(Date.UTC(y!, m! - 1, d!));
  at.setUTCDate(at.getUTCDate() + days);
  return `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}-${String(at.getUTCDate()).padStart(2, "0")}`;
}

/** 0 = Sunday. */
function weekdayOf(ymd: string): number {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).getUTCDay();
}

/** The MM-DD half of a date, for a date stated without a year. */
function monthDayOf(ymd: string): string {
  return ymd.slice(5);
}

/** One relative date mention, resolved. */
interface RelativeDate {
  raw: string;
  index: number;
  length: number;
  /** Every day the phrase could honestly mean, most-likely first. */
  candidates: string[];
}

/**
 * Every relative date the text states, resolved against `today` — the reading half
 * #740 asks for ("'next Wednesday' resolved against today").
 *
 * The resolutions are the plain-English ones and are stated here so a test can hold
 * them: "today"/"tonight" is today; "tomorrow"/"yesterday" are ±1 day; "this <weekday>"
 * is that weekday in the CURRENT Monday-to-Sunday week (so "this Friday" on a Saturday
 * means the day before); "next <weekday>" is the first such weekday AFTER today, and
 * the same weekday a week later — both are honest readings of "next Wednesday" when it
 * is said on a Monday, and a verifier that picked one would flag the other as invented.
 * A mention verifies when ANY of its readings is in the evidence.
 */
function relativeDatesIn(text: string, today: string): RelativeDate[] {
  const body = String(text ?? "");
  const out: RelativeDate[] = [];
  const push = (raw: string, index: number, candidates: string[]) => {
    out.push({ raw, index, length: raw.length, candidates });
  };
  for (const m of body.matchAll(/\b(today|tonight|tomorrow|yesterday)\b/gi)) {
    const word = m[1]!.toLowerCase();
    const iso =
      word === "tomorrow" ? addDays(today, 1) : word === "yesterday" ? addDays(today, -1) : today;
    push(m[0], m.index ?? 0, [iso]);
  }
  for (const m of body.matchAll(/\b(next|this)\s+(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi)) {
    const which = m[1]!.toLowerCase();
    const target = WEEKDAY_NAMES.indexOf(m[2]!.toLowerCase());
    if (target < 0) continue;
    const todayWeekday = weekdayOf(today);
    if (which === "next") {
      const ahead = (target - todayWeekday + 7) % 7 || 7; // strictly after today
      const imminent = addDays(today, ahead);
      push(m[0], m.index ?? 0, [imminent, addDays(imminent, 7)]);
    } else {
      // This week, Monday-based: the Monday of today's week, then forward to the day.
      const mondayOffset = (todayWeekday + 6) % 7;
      const monday = addDays(today, -mondayOffset);
      const fromMonday = (target + 6) % 7;
      push(m[0], m.index ?? 0, [addDays(monday, fromMonday)]);
    }
  }
  return out;
}

/**
 * A bare weekday word — "friday" with no "this"/"next" in front of it.
 *
 * The reply side deliberately does not judge one (the header: a weekday with no
 * date beside it is not a claim about a day). The person's OWN bare weekday is
 * different: it is a commitment to a day, and the audit's format gap (CR-62 slice
 * 3, messages 6559→6560) was a reply that resolved "due friday" to "Friday,
 * December 25th" while the evidence held no date at all, because neither scanDates
 * nor relativeDatesIn reads a bare weekday. Resolve it the way the qualified forms
 * are resolved — the current week's occurrence, the next occurrence, and the most
 * recent past one — and let ANY reading vouch for the reply. A bare weekday is
 * honest about any of them, so a verifier that picked one would flag the other two
 * as invented. "last friday" falls through to this reader too, and its past reading
 * covers the plain-English sense.
 *
 * Evidence-side only: used on the person's words, never on a reply or a tool result.
 */
const BARE_WEEKDAY_RE = /(?<!this\s)(?<!next\s)\b(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi;

function bareWeekdayDatesIn(text: string, today: string): string[] {
  const out = new Set<string>();
  const todayWeekday = weekdayOf(today);
  for (const m of String(text ?? "").matchAll(BARE_WEEKDAY_RE)) {
    const target = WEEKDAY_NAMES.indexOf(m[1]!.toLowerCase());
    if (target < 0) continue;
    const mondayOffset = (todayWeekday + 6) % 7;
    const monday = addDays(today, -mondayOffset);
    out.add(addDays(monday, (target + 6) % 7)); // this week's occurrence
    out.add(addDays(today, (target - todayWeekday + 7) % 7 || 7)); // the next one
    out.add(addDays(today, -(((todayWeekday - target + 7) % 7) || 7))); // the last one
  }
  return [...out];
}

/**
 * A numeric month/day pair with no year — "3/9". scanDates deliberately refuses
 * ambiguous numeric forms (guessing between March and May is how a verifier starts
 * inventing evidence); on the EVIDENCE side that refusal left the audit's second
 * format gap: the person said "3/9", the reply said "March 9, 2026", and the
 * evidence held no month/day at all. Read both ways — M/D and D/M — and vouch for
 * month and day only: the pair never completes a year, and a reply that states one
 * is held to it alone (pairBacked). Slash-separated only: dashes and dots collide
 * with ISO dates, ranges and decimals, and the recorded gap was a slash.
 */
const NUM_MONTH_DAY_RE = /(?<!\d)(\d{1,2})\/(\d{1,2})(?!\d)/g;

function numericMonthDaysIn(text: string): Array<{ month: number; day: number }> {
  const out: Array<{ month: number; day: number }> = [];
  for (const m of String(text ?? "").matchAll(NUM_MONTH_DAY_RE)) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a >= 1 && a <= 12 && b >= 1 && b <= 31) out.push({ month: a, day: b }); // M/D
    if (b >= 1 && b <= 12 && a >= 1 && a <= 31) out.push({ month: b, day: a }); // D/M
  }
  return out;
}

/** A date span taken out of a reply, either absolute or relative. */
interface ReplyDate {
  raw: string;
  index: number;
  length: number;
  /** Canonical key: YYYY-MM-DD when known, else MM-DD (a yearless date). */
  key: string;
  /** True when the reply stated no year, so the key is MM-DD only. */
  yearless: boolean;
  /** For a relative mention: every day it could honestly mean. */
  candidates?: string[];
}

function replyDatesIn(text: string, today: string): ReplyDate[] {
  const absolute: ReplyDate[] = scanDates(text).map((d) => ({
    raw: d.raw,
    index: d.index,
    length: d.length,
    key: d.iso ?? `${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`,
    yearless: d.iso === null,
  }));
  const relative: ReplyDate[] = relativeDatesIn(text, today).map((r) => ({
    raw: r.raw,
    index: r.index,
    length: r.length,
    key: r.candidates[0]!,
    yearless: false,
    candidates: r.candidates,
  }));
  // A relative word inside an absolute date's span ("Tuesday, December 24th" has no
  // such word, but "December 24th" inside "next Wednesday, December 24th" would) is
  // the same claim twice — one item per span.
  const all = [...absolute, ...relative].sort((a, b) => a.index - b.index || b.length - a.length);
  const kept: ReplyDate[] = [];
  for (const d of all) {
    if (kept.some((k) => d.index < k.index + k.length && k.index < d.index + d.length)) continue;
    kept.push(d);
  }
  return kept;
}

// ── the evidence, as sets a fact can be looked up in ───────────────────────

interface EvidenceIndex {
  /** Every date the turn knows, as YYYY-MM-DD. */
  dates: Set<string>;
  /** Every date's MM-DD, for a reply that gives no year. */
  monthDays: Map<string, Set<number>>;
  /** Every figure key the turn knows. */
  figures: Set<string>;
  /** Where each figure key first appeared, so a derivation note can name its source. */
  figureSource: Map<string, string>;
  /** Every link key the turn knows (host+path, no scheme/www/tracking). */
  links: Set<string>;
  /** Where each date came from, so a log can name it ("your message", "the calendar tool"). */
  dateSource: Map<string, string>;
}

/** A link's identity: no scheme, no "www.", no trailing slash, no tracking params. */
function linkKey(url: string): string {
  const raw = String(url ?? "").trim();
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^www\./i, "").toLowerCase();
    const path = u.pathname.replace(/\/+$/, "");
    return `${host}${path}`.toLowerCase();
  } catch {
    return raw.replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/i, "").toLowerCase();
  }
}

/** Every figure key in a blob of text, optionally recording where each key came from. */
function figuresIn(
  text: string,
  into: Set<string>,
  sourceMap?: Map<string, string>,
  source?: string,
): void {
  for (const m of String(text ?? "").matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const key = figureKey(m[0]);
    if (!key) continue;
    into.add(key);
    if (sourceMap && source && !sourceMap.has(key)) sourceMap.set(key, source);
  }
}

/** The rounding unit a figure as written carries: "$485" ±0.5, "$485.40" ±0.005. */
function halfUnit(key: string): number {
  const frac = key.includes(".") ? key.split(".")[1]!.length : 0;
  return 0.5 / 10 ** frac;
}

/**
 * The whole-number periods a person actually means. An open-ended multiplier would
 * let any small grounded figure "derive" almost any amount; the set is bounded to
 * doublings, quarters, months and weeks.
 */
const DERIVATION_MULTIPLIERS = [2, 3, 4, 5, 6, 8, 10, 12, 13, 24, 26, 52] as const;

/**
 * Can this figure be reached from figures the evidence already backs — by
 * multiplication or by addition — within the rounding the stated figures carry?
 *
 * CR-62 slice 4, the audit's money verdict (#740): 12 of the 15 unbacked money
 * flags in the live report-mode logs were the model doing arithmetic on figures
 * the evidence did back ("$485 a month" → "$5,820 for the year"). Those replies
 * are arithmetically right, so marking them unconfirmed would make the verifier
 * the thing that is wrong. They are not "pass" either — the reply states a
 * figure the evidence never states — so they get their own action, "note":
 * kept as written, logged as derived, counted as grounded-with-note.
 *
 * Rounding: a base stated whole ("$485") may have been rounded from cents, so
 * an ×n product carries up to half a unit per term and a sum up to one unit;
 * the stated figure itself may be rounded too. `figureKey` never rounds
 * (room 14335), so this is the only place rounding is admitted — and only for
 * the note, never for a pass or a pin.
 */
function derivationOf(
  value: number,
  key: string,
  idx: EvidenceIndex,
): { expr: string; source?: string } | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  const bases: Array<{ v: number; key: string }> = [];
  for (const k of idx.figures) {
    const v = Number(k);
    if (Number.isFinite(v) && v > 0 && v <= value) bases.push({ v, key: k });
  }
  if (!bases.length) return null;
  // ×n: one grounded figure times a whole number of periods.
  for (const b of bases) {
    for (const n of DERIVATION_MULTIPLIERS) {
      const target = b.v * n;
      if (Math.abs(value - target) <= halfUnit(b.key) * n + halfUnit(key) + 0.01) {
        return { expr: `${b.v} × ${n} = ${target}`, source: idx.figureSource.get(b.key) };
      }
    }
  }
  // sums: two grounded figures added (a pair may repeat — "$200 each", two of them).
  bases.sort((a, b) => a.v - b.v);
  for (let i = 0; i < bases.length; i++) {
    for (let j = i; j < bases.length; j++) {
      const total = bases[i]!.v + bases[j]!.v;
      if (total > value + 1.52) break; // sorted by value: further sums only overshoot further
      if (Math.abs(value - total) <= halfUnit(bases[i]!.key) + halfUnit(bases[j]!.key) + halfUnit(key) + 0.01) {
        return {
          expr: `${bases[i]!.v} + ${bases[j]!.v} = ${total}`,
          source: idx.figureSource.get(bases[i]!.key),
        };
      }
    }
  }
  return null;
}

/**
 * Build the lookup the reply is judged against.
 *
 * Every source is treated the same way on purpose: the person's words, a tool result
 * and a page this turn read are all "the turn knew this". What differs is only the
 * label in the log, which is what makes a false positive diagnosable.
 */
function buildEvidence(evidence: ReplyEvidence, today: string): EvidenceIndex {
  const idx: EvidenceIndex = { dates: new Set(), monthDays: new Map(), figures: new Set(), figureSource: new Map(), links: new Set(), dateSource: new Map() };
  const addDate = (iso: string, source: string, withYear = true) => {
    // A yearless date in the evidence ("Jan 5" in a message) can only vouch for the
    // month and day — its year was never stated, so it adds no day to the exact set.
    if (withYear) idx.dates.add(iso);
    const md = monthDayOf(iso);
    if (!idx.monthDays.has(md)) idx.monthDays.set(md, new Set());
    idx.monthDays.get(md)!.add(Number(iso.slice(0, 4)));
    if (withYear && !idx.dateSource.has(iso)) idx.dateSource.set(iso, source);
  };
  const readBlob = (blob: string, source: string) => {
    const text = String(blob ?? "");
    if (!text.trim()) return;
    for (const d of scanDates(text)) {
      const iso = d.iso ?? `${today.slice(0, 4)}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
      addDate(iso, source, d.iso !== null);
    }
    for (const r of relativeDatesIn(text, today)) for (const iso of r.candidates) addDate(iso, source);
    figuresIn(text, idx.figures, idx.figureSource, source);
    for (const u of urlsIn(text)) idx.links.add(linkKey(u));
  };

  // The person's own words get two readings the shared scanner deliberately refuses
  // — the audit's two format gaps (CR-62 slice 3). A reply or a tool result gets
  // neither: a weekday or a "3/9" inside a page or a tool payload is not the person
  // committing to a day.
  (evidence.ownerText ?? []).forEach((t) => {
    const text = String(t ?? "");
    readBlob(text, "your message");
    for (const iso of bareWeekdayDatesIn(text, today)) addDate(iso, "your message");
    for (const { month, day } of numericMonthDaysIn(text)) {
      // Month and day only, at today's year — the pair never completes a year.
      addDate(`${today.slice(0, 4)}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`, "your message", false);
    }
  });
  (evidence.toolResults ?? []).forEach((t, i) => readBlob(String(t ?? ""), i === 0 ? "the tool result" : "a tool result"));
  for (const page of evidence.readPages ?? []) {
    if (page?.url) idx.links.add(linkKey(page.url));
    readBlob(String(page?.text ?? ""), "the page this turn read");
  }
  for (const c of evidence.calculator ?? []) {
    if (Number.isFinite(c?.value)) {
      const key = figureKey(String(c.value));
      if (key) {
        idx.figures.add(key);
        if (!idx.figureSource.has(key)) idx.figureSource.set(key, "the calculator");
      }
      // The calculator's own result string, in either presentation: "2105.25" and
      // "2,105.25" are the same number to a reader.
      figuresIn(c.value.toLocaleString("en-US", { maximumFractionDigits: 2 }), idx.figures, idx.figureSource, "the calculator");
      figuresIn(String(c.value), idx.figures, idx.figureSource, "the calculator");
    }
    if (c?.expression) figuresIn(c.expression, idx.figures, idx.figureSource, "the calculator");
  }
  addDate(today, "today");
  return idx;
}

// ── reading the reply: money, numbers, citations ───────────────────────────

interface Span {
  text: string;
  index: number;
  length: number;
}

const MONEY_SPAN = /[$€£¥]\s?\d[\d,]*(?:\.\d+)?/g;
/**
 * A number the reply states as a fact. Not a bare integer: "12" is a count of
 * something, a row, a room or an index far more often than it is a figure someone can
 * verify (the same narrowing LIVE_FIGURE took, room 14074 — twelve ordinary sentences
 * were rewritten before it). A number worth checking is written the way a figure is:
 * grouped thousands, a decimal, or a number with a unit.
 */
const NUMBER_SPAN =
  /\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+\.\d+\b|\b\d+(?:\.\d+)?\s*(?:%|per\s?cent|points?|days?|weeks?|months?|years?|hours?|minutes?|kg|kgs|lb|lbs|oz|miles?|km|units?|seats?|people|items?|rows?|pages?)\b/gi;

const overlaps = (a: Span | ReplyDate, b: Span | ReplyDate) =>
  a.index < b.index + b.length && b.index < a.index + a.length;

function moneySpansIn(text: string): Span[] {
  // CR-62 slice 2 (#740): MONEY_SPAN's `[\d,]*` swallows a comma that sits
  // right after the amount ("total is $2,400, and ..."). That comma is not
  // part of the figure. Trim it so the claim text, span length, log quote and
  // mark position describe the amount alone — figureKey already tolerated
  // this (room 14380); this fixes the span itself for every consumer.
  return [...text.matchAll(MONEY_SPAN)].map((m) => {
    const raw = m[0].replace(/,+$/, "");
    return { text: raw, index: m.index ?? 0, length: raw.length };
  });
}

function numberSpansIn(text: string, taken: Array<Span | ReplyDate>): Span[] {
  const out: Span[] = [];
  for (const m of text.matchAll(NUMBER_SPAN)) {
    const span = { text: m[0], index: m.index ?? 0, length: m[0].length };
    // A year is a date, not a figure; a figure inside a URL is the link's own text.
    if (/^(?:19|20)\d{2}$/.test(span.text.trim())) continue;
    if (taken.some((t) => overlaps(span, t))) continue;
    out.push(span);
  }
  return out;
}

function citationSpansIn(text: string): Span[] {
  return urlsIn(text).map((u) => {
    const index = text.indexOf(u);
    return { text: u, index: index < 0 ? 0 : index, length: u.length };
  });
}

// ── the sentence an item sits in ──────────────────────────────────────────

/** The sentence (or list line) around an offset: [start, end), terminators excluded. */
function sentenceAround(text: string, index: number): { start: number; end: number } {
  // A full stop between two digits is a decimal point, not a sentence's end
  // ("$2,105.25" is one word).
  const isStop = (i: number) => {
    const ch = text[i]!;
    if (ch === "." && /\d/.test(text[i - 1] ?? "") && /\d/.test(text[i + 1] ?? "")) return false;
    return ch === "." || ch === "!" || ch === "?";
  };
  let start = 0;
  for (let i = index - 1; i >= 0; i--) {
    const ch = text[i]!;
    if (ch === "\n") { start = i + 1; break; }
    if (isStop(i) && (text[i + 1] === " " || text[i + 1] === "\n" || i + 1 === text.length)) {
      start = i + 1;
      break;
    }
  }
  let end = text.length;
  for (let i = index; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "\n") { end = i; break; }
    if (isStop(i)) { end = i + 1; break; }
  }
  // Trim the sentence's own leading whitespace so the replacement sits where the
  // sentence did rather than after the newline.
  while (start < end && /\s/.test(text[start]!)) start += 1;
  return { start, end };
}

// ── the pass ──────────────────────────────────────────────────────────────

/**
 * One log line per flagged item — and per noted derivation, same shape: claim,
 * source, status, decision (CR-62's acceptance criterion). A pinned figure names
 * the source it is pinned against
 * ("the calculator"); everything else honestly says the turn had no source for
 * it — the reason text alone never made that explicit enough to grep for.
 */
function logLine(item: VerifyItem, mode: VerifyMode, textHash: string): string {
  const verb =
    item.action === "ask"
      ? mode === "enforce" ? "asked for the fact instead" : "would ask for the fact"
      : item.action === "mark"
        ? mode === "enforce" ? "marked unconfirmed" : "would mark it unconfirmed"
        : item.action === "strip"
          ? mode === "enforce" ? "removed it" : "would remove it"
          : item.action === "note"
            ? "kept it, noting it is derived from grounded figures"
            : "left for the calculator pin";
  const source = item.source ?? "none in the turn";
  // The sha binds the flag to the exact text this pass judged (CR-62 slice 3):
  // guards between here and the save may rewrite the reply, and an audit reading
  // a flag must be able to tell which draft the flag is about.
  return `[buzzy/verify] ${mode}: ${item.kind} "${item.text}" source=${source}; ${item.reason}; ${verb} sha=${textHash}`;
}

/**
 * Verify every date, figure and citation in the reply against the turn's evidence.
 *
 * Pure in the sense that matters: it reads no clock (today is passed in), no database
 * and no model. In `report` mode the returned text is the input, byte for byte; only
 * `enforce` writes the policy table's decision into the reply.
 */
export function verifyReply(
  reply: string,
  evidence: ReplyEvidence = {},
  mode: VerifyMode = verifyReplyMode(),
): VerifyResult {
  const original = String(reply ?? "");
  // The draft binding (CR-62 slice 3): every line this pass logs carries the hash of
  // the exact text it judged, so a flag can be bound to the saved draft's ancestor.
  const textHash = createHash("sha256").update(original).digest("hex").slice(0, 12);
  if (mode === "off" || !original.trim()) return { mode, text: original, items: [], unverified: [], log: [], textHash };

  const today = ymdOf(evidence.today);
  const idx = buildEvidence(evidence, today);
  const items: VerifyItem[] = [];

  // 1. Dates.
  const dates = replyDatesIn(original, today);
  for (const d of dates) {
    if (d.candidates) {
      const hit = d.candidates.find((c) => idx.dates.has(c));
      if (hit) {
        items.push({ kind: "date", text: d.raw, key: hit, index: d.index, length: d.length, action: "pass", reason: `resolves to ${hit}`, source: idx.dateSource.get(hit) });
      } else {
        items.push({ kind: "date", text: d.raw, key: d.key, index: d.index, length: d.length, action: VERIFY_POLICY.date, reason: `resolves to ${d.candidates.join(" or ")}, and nothing in the turn states either` });
      }
      continue;
    }
    let hit = d.yearless ? yearlessDateHit(idx, d.key, today) : idx.dates.has(d.key);
    // The pair gap (CR-62 slice 3): a yearful reply ("2026-03-09") whose month/day
    // the person's own "3/9" knows but whose year only the reply states.
    if (!hit && !d.yearless) hit = pairBacked(idx, d.key, today);
    if (hit) {
      const source = d.yearless ? idx.dateSource.get([...idx.dates].find((iso) => monthDayOf(iso) === d.key) ?? "") : idx.dateSource.get(d.key);
      items.push({ kind: "date", text: d.raw, key: d.key, index: d.index, length: d.length, action: "pass", reason: "stated in the turn's evidence", source });
    } else {
      items.push({ kind: "date", text: d.raw, key: d.key, index: d.index, length: d.length, action: VERIFY_POLICY.date, reason: "no date in the turn's evidence matches it" });
    }
  }

  // 2. Money, then the numbers that are not money, not a date and not inside a link.
  const links = citationSpansIn(original);
  const money = moneySpansIn(original);
  for (const m of money) {
    if (dates.some((d) => overlaps(m, d))) continue;
    const key = figureKey(m.text);
    if (!key) continue;
    const exact = idx.figures.has(key);
    const nearCalc = nearestCalculator(evidence.calculator, Number(key));
    if (exact) {
      items.push({ kind: "money", text: m.text, key, index: m.index, length: m.length, action: "pass", reason: "matches a figure in the evidence", source: nearCalc ? "the calculator" : undefined });
    } else if (nearCalc) {
      items.push({ kind: "money", text: m.text, key, index: m.index, length: m.length, action: "pin", reason: `is not the calculator's ${nearCalc}`, source: "the calculator" });
    } else {
      // Grounded-with-note (CR-62 slice 4): the figure the evidence reaches by
      // arithmetic is not "no figure matches it" — it is derived, and a derived
      // total is kept, logged, and never marked unconfirmed for being right.
      const deriv = derivationOf(Number(key), key, idx);
      if (deriv) {
        items.push({
          kind: "money",
          text: m.text,
          key,
          index: m.index,
          length: m.length,
          action: "note",
          reason: `derivable from grounded figures (${deriv.expr}, within rounding)`,
          source: deriv.source,
        });
      } else {
        items.push({ kind: "money", text: m.text, key, index: m.index, length: m.length, action: VERIFY_POLICY.money, reason: "no figure in the turn's evidence matches it" });
      }
    }
  }
  const numbers = numberSpansIn(original, [...dates, ...money, ...links]);
  for (const n of numbers) {
    if (links.some((l) => overlaps(n, l))) continue;
    const key = figureKey(n.text);
    if (!key) continue;
    if (idx.figures.has(key)) {
      items.push({ kind: "number", text: n.text, key, index: n.index, length: n.length, action: "pass", reason: "matches a number in the evidence" });
    } else {
      items.push({ kind: "number", text: n.text, key, index: n.index, length: n.length, action: VERIFY_POLICY.number, reason: "no number in the turn's evidence matches it" });
    }
  }

  // 3. Citations: a link is earned only by the turn having had it.
  for (const l of links) {
    const key = linkKey(l.text);
    if (idx.links.has(key)) {
      items.push({ kind: "citation", text: l.text, key, index: l.index, length: l.length, action: "pass", reason: "the turn had this page" });
    } else {
      items.push({ kind: "citation", text: l.text, key, index: l.index, length: l.length, action: VERIFY_POLICY.citation, reason: "no page the turn read or was given matches this link" });
    }
  }

  items.sort((a, b) => a.index - b.index);
  // "note" items are grounded-with-note (CR-62 slice 4): derived from figures the
  // evidence backs, within rounding. Not unverified — they leave this list and get
  // their own log lines after the flagged ones (the replay gate reads by index).
  const unverified = items.filter((i) => i.action !== "pass" && i.action !== "note");
  const noted = items.filter((i) => i.action === "note");
  const log = [...unverified, ...noted].map((i) => logLine(i, mode, textHash));
  if (items.length) {
    const tally = items.reduce<Record<string, string>>((acc, i) => {
      const k = i.kind;
      const [ok, all] = (acc[k] ?? "0/0").split("/").map(Number);
      acc[k] = `${ok! + (i.action === "pass" || i.action === "note" ? 1 : 0)}/${all! + 1}`;
      return acc;
    }, {});
    log.push(
      `[buzzy/verify] ${mode}: ${unverified.length} of ${items.length} items unverified (${Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(", ")}) sha=${textHash}`,
    );
  }

  if (mode === "report" || unverified.length === 0) {
    return { mode, text: original, items, unverified, log, textHash };
  }
  return { mode, text: enforce(original, items), items, unverified, log, textHash };
}

/** Does a yearless reply date match an evidence date of the same month/day, near today? */
function yearlessDateHit(idx: EvidenceIndex, monthDay: string, today: string): boolean {
  const years = idx.monthDays.get(monthDay);
  if (!years) return false;
  const todayYear = Number(today.slice(0, 4));
  return [...years].some((y) => Math.abs(y - todayYear) <= 1);
}

/**
 * Does a YEARFUL reply date ("2026-03-09") rest on a month/day the evidence knows
 * without a year — the person wrote "3/9", the reply completed the year? The pair
 * vouches for month and day only, so the exact-date set has nothing; the completion
 * is honest when it is the year the evidence's own month/day sits in — a yearless
 * month/day is always resolved against today's year. Any other year is still a claim
 * the evidence does not back, and the yearless path's ±1 tolerance is deliberately
 * NOT lent to a yearful claim: stating a year is stating a year.
 */
function pairBacked(idx: EvidenceIndex, key: string, today: string): boolean {
  const years = idx.monthDays.get(monthDayOf(key));
  if (!years) return false;
  return years.has(Number(key.slice(0, 4))) && years.has(Number(today.slice(0, 4)));
}

/** The calculator's value when the reply's figure is within 1% of it (the pin tolerance). */
function nearestCalculator(calc: CalculatorFigure[] | undefined, value: number): number | null {
  const vals = (calc ?? []).map((c) => c?.value).filter((v) => Number.isFinite(v));
  const near = vals.filter((v) => Math.abs(value - v) <= Math.max(Math.abs(v) * 0.01, 1));
  return near.length === 1 ? near[0]! : null;
}

// ── enforcement: the same decisions, written into the reply ────────────────

interface Edit {
  start: number;
  end: number;
  replace: string;
}

/**
 * Write the policy's decision into the reply.
 *
 * The decisions are applied as span edits from the end backwards, so no earlier edit
 * moves a later offset. Two shapes only:
 *   - mark: " (unconfirmed)" after the figure, inside the sentence the figure is in
 *     — a marked figure is still the sentence's figure;
 *   - ask: the whole sentence an unsourced date sits in becomes the one line above.
 *     A sentence that also carries a figure the evidence DOES back is marked instead
 *     of replaced: deleting a correct total to ask about a date would be a worse
 *     reply than the one being repaired. Only the first unsourced date asks; later
 *     ones are marked, so a reply cannot say the same question twice.
 *   - strip: the link goes and, if what is left of its line is only the word
 *     "Source:", the line goes too (the same shape stripUnreadCitations repairs).
 */
function enforce(text: string, items: VerifyItem[]): string {
  const edits: Edit[] = [];
  // A derived figure is arithmetically grounded: a sentence carrying one keeps its
  // right to demote a date ask to a mark (same rule as a passed figure).
  const verifiedSpans = items.filter((i) => i.action === "pass" || i.action === "note");
  let asked = false;
  for (const item of items) {
    if (item.action === "pass") continue;
    if (item.action === "pin") continue; // pinCalculatorFigures repairs this one, after us
    if (item.action === "note") continue; // grounded-with-note: the figure stays as written (#740 slice 4)
    if (item.action === "mark") {
      edits.push({ start: item.index + item.length, end: item.index + item.length, replace: " (unconfirmed)" });
      continue;
    }
    if (item.action === "strip") {
      const sentence = sentenceAround(text, item.index);
      const lineOnly = isCitationOnlySpan(text, sentence, item);
      if (lineOnly) {
        edits.push({ start: sentence.start, end: sentence.end, replace: "" });
      } else {
        edits.push({ start: item.index, end: item.index + item.length, replace: "" });
      }
      continue;
    }
    // ask
    const sentence = sentenceAround(text, item.index);
    const carriesVerified = verifiedSpans.some((v) => v.index >= sentence.start && v.index + v.length <= sentence.end);
    if (asked || carriesVerified || sentence.end - sentence.start > 220) {
      edits.push({ start: item.index + item.length, end: item.index + item.length, replace: " (unconfirmed)" });
      continue;
    }
    edits.push({ start: sentence.start, end: sentence.end, replace: NO_DATE_LINE });
    asked = true;
  }
  return applyEdits(text, edits);
}

/** Is the sentence nothing but a citation line ("Source: <url>")? */
function isCitationOnlySpan(text: string, sentence: { start: number; end: number }, item: VerifyItem): boolean {
  const said = text.slice(sentence.start, sentence.end).replace(item.text, "").trim();
  return /^(?:[-*]\s*)?(?:\*\*|__)?sources?(?:\*\*|__)?\s*:?[\s-]*$/i.test(said);
}

/** Apply non-overlapping span edits from the end; tidy the seams once. */
function applyEdits(text: string, edits: Edit[]): string {
  const ordered = [...edits].sort((a, b) => b.start - a.start || b.end - a.end);
  let out = text;
  let floor = Number.POSITIVE_INFINITY;
  for (const e of ordered) {
    if (e.start < 0 || e.end > out.length || e.end > floor) continue; // overlapping edit: the later span already went
    out = out.slice(0, e.start) + e.replace + out.slice(e.end);
    floor = e.start;
  }
  return out
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}(?=\n|$)/g, "")
    .trim();
}
