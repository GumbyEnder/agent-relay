/**
 * BZ-J05 (#203) — the customer complaint resolution journey's own rules.
 *
 * The recipe existed as data only: four bare-string discovery prompts (no ids,
 * so an answer could never be found again), the generic `letter` playbook (a
 * length check and nothing about a complaint) and no starter, so a person could
 * not begin the journey and no test could prove it worked. Same defect #202 fixed
 * for the quote comparison and #201 for the handover.
 *
 * These are the executable versions of the three domain checks the recipe
 * already claimed in prose, plus the send/admission rule its boundary states:
 *
 *   C1 facts and suggestions labelled separately
 *   C2 every refund/credit amount traces to the owner's stated authority
 *   C3 every date traces to the history the owner supplied
 *   C4 the draft never claims the reply went out, and never admits liability
 *
 * They return WARNINGS — a complaint response is never blocked by a check.
 * Only the recipe's `forbiddenClaims` (a guaranteed refund, an apology that
 * promises one, "on behalf of legal") can block a draft.
 *
 * The checks are pure `(draft, ownerText)` functions on purpose: the turn's
 * review array and the approval path run exactly one implementation.
 */

import { moneyValues } from "./overdueReminder";
import { CORRECTION_OPENER_RE } from "./interviewCapture";

export interface ComplaintQuestion {
  id: string;
  prompt: string;
}

// ── #20753: correction targeting + saved-answer protection ─────────────
// The live QA failure: a complaint started with four form answers, the owner
// then sent "The blender arrived with a cracked jug." (filling the ONE empty
// slot), and the model extractor overwrote the saved `complaint_text` with
// that sentence AND asked its question again. Two deterministic guards, both
// pure so they are unit-testable:
//
//  1. complaintCorrectionTarget — maps an owner correction ("Actually, …")
//     to the ONE COMPLAINT_DISCOVERY field it names. A correction unlocks
//     ONLY that field; when the target cannot be identified with confidence
//     the result is null and every saved form answer stays protected.
//  2. complaintExtractMayOverwrite — the mergeExtracted backstop: a
//     `jobDiscoveryForm`-tagged slot may only be replaced by the extractor
//     when the turn is a correction aimed at THAT slot.
//
// Both are complaint-scoped by contract: server.ts calls them only on a
// complaintJob turn, and no other journey's discovery prompts or form-tag
// semantics change.

/**
 * A two-tier signal table. `named` phrases name or quote the field itself
 * ("the customer wrote", "policy authority", "what happened"); `content`
 * phrases are the field's subject matter. A tier-1 hit on exactly one slot
 * wins outright — the owner quoting the field beats subject-matter words
 * buried in the correction ("the customer wrote that the jug was CRACKED"
 * is about complaint_text, not what_happened, even though "cracked" names
 * what_happened's subject).
 */
const COMPLAINT_FIELD_SIGNALS: Array<{ id: string; named: RegExp[]; content: RegExp[] }> = [
  {
    id: "complaint_text",
    named: [
      /\bcomplaint text\b/i,
      /\bcustomer (said|wrote|worded|stated)\b/i,
      /\bwhat the customer (said|wrote)\b/i,
      /\btheir (own )?words\b/i,
      /\bcomplaint (itself|should (say|read))\b/i,
    ],
    content: [/\bcustomer\b/i, /\bwords?\b/i, /\bsaid\b/i, /\bwrote\b/i, /\bcomplaint\b/i],
  },
  {
    id: "what_happened",
    named: [/\bwhat happened\b/i, /\bthe timeline\b/i, /\bsequence of events\b/i],
    content: [/\bhappened\b/i, /\bbroke\b/i, /\bbroken\b/i, /\bcrack(?:ed)?\b/i, /\barriv(?:ed|al)\b/i, /\bdamag(?:ed|e)\b/i, /\bleak(?:ed|s)?\b/i, /\bdates?\b/i],
  },
  {
    id: "parties",
    named: [
      /\bwho (is|was|were) involved\b/i,
      /\bthe parties\b/i,
      /\bparty names\b/i,
      /\bwho (replied|is on your side)\b/i,
    ],
    content: [/\bpart(?:y|ies)\b/i, /\bcompany\b/i, /\btenant\b/i, /\bsupplier\b/i, /\bbuilder\b/i, /\bplumber\b/i, /\bcontractor\b/i],
  },
  {
    id: "policy_authority",
    named: [
      /\bpolic(?:y|ies) authorit/i,
      /\brefund authorit/i,
      /\bour polic(?:y|ies)\b/i,
      /\bpolic(?:y|ies) (allows|permits|does not allow|doesnt allow)\b/i,
      /\brefund (rules|policy)\b/i,
      /\bauthorit(?:y|ies) (is|are|allows|permit)\b/i,
    ],
    content: [/\bpolic(?:y|ies)\b/i, /\bauthorit(?:y|ies)\b/i, /\brefund\b/i, /\ballowed to offer\b/i, /\bcan offer\b/i],
  },
  {
    id: "desired_outcome",
    named: [
      /\bdesired outcome\b/i,
      /\boutcome (is|should)\b/i,
      /\bwant out of this\b/i,
      /\bkeep the customer\b/i,
      /\bthe goal is\b/i,
      /\bgoal is\b/i,
    ],
    content: [/\boutcome\b/i, /\bgoal\b/i, /\bcompensation\b/i, /\bapolog(?:y|ies|ise|ize)\b/i, /\bresolution\b/i, /\bkeep\b/i],
  },
];

/**
 * The single COMPLAINT_DISCOVERY field a correction message is aimed at — or
 * null when there is no correction, no field can be named with confidence,
 * or two fields are named at once (ambiguous: prefer NOT unlocking, so every
 * saved form answer stays protected; the owner can correct one field per
 * turn). Only messages opening with a correction marker (the SAME shape
 * isNonAnswer treats as a correction) are considered at all — a plain answer
 * turn like "The blender arrived with a cracked jug." never unlocks a slot.
 */
export function complaintCorrectionTarget(message: string): string | null {
  const t = String(message ?? "").trim();
  if (!t || !CORRECTION_OPENER_RE.test(t)) return null;
  const named: string[] = [];
  for (const slot of COMPLAINT_FIELD_SIGNALS) {
    if (slot.named.some((re) => re.test(t))) named.push(slot.id);
  }
  if (named.length === 1) return named[0]!;
  if (named.length > 1) return null; // two fields named at once: ambiguous
  // No slot named outright: fall back to subject-matter hits. A unique
  // strongest slot wins; a tie protects everything.
  let best: string | null = null;
  let bestScore = 0;
  let tied = false;
  for (const slot of COMPLAINT_FIELD_SIGNALS) {
    const score = slot.content.filter((re) => re.test(t)).length;
    if (score === 0) continue;
    if (score > bestScore) { best = slot.id; bestScore = score; tied = false; }
    else if (score === bestScore) tied = true;
  }
  return tied ? null : best;
}

/**
 * The mergeExtracted backstop, as a pure rule: an extractor value may land
 * on a `jobDiscoveryForm`-tagged slot ONLY when this turn's message is a
 * correction aimed at THAT slot. Untagged slots keep their existing guards
 * (token ownership, replacement facts) untouched; non-complaint journeys
 * never call this.
 */
export function complaintExtractMayOverwrite(opts: {
  slotId: string;
  message: string;
  formTagged: boolean;
}): boolean {
  if (!opts.formTagged) return true;
  return complaintCorrectionTarget(opts.message) === opts.slotId;
}

/**
 * The line a complaint turn falls back to when the model's ENTIRE reply was
 * a discovery question whose answer is already saved: acknowledge and stop
 * asking. Product copy, complaint-scoped, deterministic.
 */
export const COMPLAINT_INTERVIEW_COMPLETE_LINE =
  "Noted — I have every discovery answer for this complaint. Say the word and I'll draft the reply.";

/** Lowercase alnum-only form used for question matching. */
function normalizeForMatch(s: string): string {
  return String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");
}

/**
 * Does `rawSentence` re-ask `normPrompt`? Full containment always matches;
 * otherwise the prompt's first six words match when the sentence is a
 * question (ends in "?") — a verbatim echo is caught exactly, a lightly
 * reworded one only in question shape, so prose that merely mentions the
 * topic is never stripped.
 */
function reasksQuestion(normSentence: string, rawSentence: string, normPrompt: string): boolean {
  if (!normSentence || !normPrompt) return false;
  if (normSentence.includes(normPrompt)) return true;
  const prefix = normPrompt.split(" ").slice(0, 6).join(" ");
  return prefix.length > 0 && normSentence.includes(prefix) && /\?\s*$/.test(rawSentence.trim());
}

/**
 * Strip from a complaint reply every sentence that re-asks a discovery
 * question whose slot is already ANSWERED or SKIPPED — the live QA shape
 * ("What did the customer actually say or write?" after the owner saved
 * complaint_text). With all five slots closed, NO discovery question may
 * ship; the caller swaps in COMPLAINT_INTERVIEW_COMPLETE_LINE when the strip
 * empties the reply. Sentences about still-open slots are kept: the
 * interview must still ask them.
 */
export function stripAnsweredComplaintDiscoveryQuestions(
  reply: string,
  questions: ReadonlyArray<{ id: string; prompt: string }>,
  answered: Readonly<Record<string, string>>,
  skipped?: ReadonlySet<string>,
): { text: string; stripped: string[] } {
  const src = String(reply ?? "");
  const closed: string[] = [];
  for (const q of questions) {
    const v = answered[q.id];
    const hasValue = typeof v === "string" && !!v.trim();
    if (hasValue || skipped?.has(q.id)) closed.push(normalizeForMatch(q.prompt));
  }
  if (!closed.length) return { text: src, stripped: [] };
  const stripped: string[] = [];
  const outLines: string[] = [];
  for (const line of src.split("\n")) {
    const kept: string[] = [];
    for (const seg of line.split(/(?<=[.?!])\s+/)) {
      const norm = normalizeForMatch(seg);
      if (seg.trim() && closed.some((np) => reasksQuestion(norm, seg, np))) {
        stripped.push(seg.trim());
        continue;
      }
      kept.push(seg);
    }
    const joined = kept.join(" ").replace(/\s{2,}/g, " ").trim();
    if (joined) outLines.push(joined);
  }
  return { text: outLines.join("\n"), stripped };
}

/**
 * The five answers the journey captures. Stable ids: the start route persists
 * them, the extractor fills them, and the checks read them as the owner's
 * evidence. `firstQuestion` on the recipe and the starter already asks what the
 * customer said AND what the owner will offer, so there is deliberately no
 * sixth fence question.
 */
export const COMPLAINT_DISCOVERY: ComplaintQuestion[] = [
  {
    id: "complaint_text",
    prompt: "What did the customer actually say or write — their words, not your summary",
  },
  { id: "what_happened", prompt: "What happened, with the dates you actually know" },
  { id: "parties", prompt: "Who is involved — the customer, and anyone on your side who already replied" },
  { id: "policy_authority", prompt: "What your policy or refund authority actually allows you to offer" },
  { id: "desired_outcome", prompt: "What you want out of this: keep the customer, close it cleanly, or both" },
];

export type ComplaintVerdict = "verified" | "stated" | "warning";

export interface ComplaintCheck {
  id: "facts_labelled" | "refund_authority" | "dates_sourced" | "no_send_or_admission";
  label: string;
  verdict: ComplaintVerdict;
  detail: string;
}

// ── C1: facts and suggestions labelled separately ───────────────────────

/**
 * A complaint reply has two halves and they must stay apart: what the record
 * shows, and what the owner COULD offer. A remedy written in the same voice as
 * the facts reads to the customer as a decision the owner already made.
 */
const FACTS_LABEL_RE = /\b(?:the\s+)?facts?\b|\bwhat happened\b|\bchronology\b|\btimeline\b|\bthe record\b/i;
const SUGGEST_LABEL_RE = /\b(?:suggest(?:ion|ed)?|options?|propos(?:e|ed|al)|possible resolutions?|what we could offer|what you could offer)\b/i;
const OFFER_RE =
  /\b(?:we|i)\s+(?:will|can|could|would|may|are able to|'ll)\s+(?:offer|refund|credit|waive|replace|reimburse|compensate|send|cover)\b|\b(?:full|partial|goodwill)\s+(?:refund|credit)\b|\brefund\s+of\b|\bcredit\s+note\b/i;

export function factsLabelledCheck(draft: string): ComplaintCheck {
  const body = String(draft || "");
  const offers = body.match(OFFER_RE) ?? [];
  const hasFacts = FACTS_LABEL_RE.test(body);
  const hasSuggestions = SUGGEST_LABEL_RE.test(body);
  const reasons: string[] = [];
  if (offers.length && !hasSuggestions) {
    reasons.push(
      `${offers.length} offer${offers.length === 1 ? " is" : "s are"} written as a decision (${offers
        .slice(0, 2)
        .map((o) => `"${o.trim()}"`)
        .join(", ")}) with nothing labelling ${offers.length === 1 ? "it" : "them"} as a suggestion`,
    );
  }
  if (!hasFacts && offers.length) {
    reasons.push("nothing separates the account of events from the offer");
  }
  if (reasons.length) {
    return {
      id: "facts_labelled",
      label: "Facts and suggestions labelled",
      verdict: "warning",
      detail: `The reply mixes facts with what you might offer: ${reasons.join("; ")}. Label the two — "Facts" for what the record shows, "Options" for each remedy you could choose, with what it needs from you.`,
    };
  }
  if (!offers.length) {
    return {
      id: "facts_labelled",
      label: "Facts and suggestions labelled",
      verdict: "stated",
      detail: "No remedy proposed yet — there is nothing to misread as a decision.",
    };
  }
  return {
    id: "facts_labelled",
    label: "Facts and suggestions labelled",
    verdict: "verified",
    detail: "The account of events and the proposed remedies are labelled separately.",
  };
}

// ── C2: every amount traces to the owner's stated authority ─────────────

/**
 * A refund, credit or compensation figure the owner never authorised is the
 * expensive invention in this journey: it reads as a commitment. Every amount in
 * the draft has to appear in what the owner supplied.
 */
export function refundAuthorityCheck(draft: string, ownerText: string): ComplaintCheck {
  const stated = moneyValues(String(draft || ""));
  if (!stated.length) {
    return {
      id: "refund_authority",
      label: "Amounts trace to your authority",
      verdict: "stated",
      detail: "No amount in the draft to trace.",
    };
  }
  const owner = new Set(moneyValues(String(ownerText || "")));
  const missing = stated.filter((n) => !owner.has(n));
  if (missing.length) {
    const list = [...new Set(missing)].map((n) => n.toLocaleString("en-US", { maximumFractionDigits: 2 }));
    return {
      id: "refund_authority",
      label: "Amounts trace to your authority",
      verdict: "warning",
      detail: `${list.length === 1 ? "An amount" : "Amounts"} in the draft ${list.length === 1 ? "does" : "do"} not appear in anything you gave me (${list.join(", ")}). An amount you did not authorise is a promise, not a draft — confirm it against your refund authority or remove it.`,
    };
  }
  return {
    id: "refund_authority",
    label: "Amounts trace to your authority",
    verdict: "verified",
    detail: `All ${new Set(stated).size} amount${new Set(stated).size === 1 ? "" : "s"} in the draft come from what you supplied.`,
  };
}

// ── C3: every date traces to the supplied history ───────────────────────

const ISO_DATE_RE = /\b\d{4}-\d{2}-\d{2}\b/g;
const MONTHS = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*";
// A date in a live draft is written the way people write dates — "December 2nd",
// "the 21st". The old pattern demanded a word boundary right after the day
// digits, so an ordinal never matched: an invented "December 21st" sailed past
// Dates traced while the review said there was no date to trace (QA live run,
// room 17813).
const ORDINAL = "(?:st|nd|rd|th)";
const NAMED_DATE_RE = new RegExp(`\\b(?:\\d{1,2}(?:${ORDINAL})?\\s+${MONTHS}|${MONTHS}\\s+\\d{1,2}(?:${ORDINAL})?)\\b`, "gi");

// Canonical form is "<3-letter month> <day>" ("dec 2") so a draft's
// "December 2nd" and the owner's "Dec 2" compare equal — without this the
// ordinal fix would flag the owner's own date as invented.
function normalizeNamedDate(d: string): string {
  const t = d.replace(/\s+/g, " ").trim().toLowerCase().replace(/\b(\d{1,2})(?:st|nd|rd|th)\b/g, "$1");
  const dayFirst = t.match(new RegExp(`^(\\d{1,2})\\s+(${MONTHS})$`));
  if (dayFirst) return `${dayFirst[2].slice(0, 3)} ${dayFirst[1]}`;
  return t.replace(new RegExp(`^(${MONTHS})`), (m) => m.slice(0, 3));
}

function datesIn(text: string): string[] {
  const body = String(text || "");
  return [
    ...(body.match(ISO_DATE_RE) ?? []).map((d) => d.toLowerCase()),
    ...(body.match(NAMED_DATE_RE) ?? []).map(normalizeNamedDate),
  ];
}

/**
 * A timeline is the evidence in a complaint. A date the owner never gave — a
 * delivery date, a reply deadline — is an invented fact about their own business.
 */
export function datesSourcedCheck(draft: string, ownerText: string): ComplaintCheck {
  const stated = [...new Set(datesIn(draft))];
  if (!stated.length) {
    return {
      id: "dates_sourced",
      label: "Dates traced",
      verdict: "stated",
      detail: "No date in the draft to trace.",
    };
  }
  const owner = new Set(datesIn(ownerText));
  const missing = stated.filter((d) => !owner.has(d));
  if (missing.length) {
    return {
      id: "dates_sourced",
      label: "Dates traced",
      verdict: "warning",
      detail: `${missing.length === 1 ? "A date" : "Dates"} in the draft ${missing.length === 1 ? "is" : "are"} not in the history you gave me (${missing.join(", ")}). Put the date the record supports, or name it as unknown — a timeline the customer can contradict is worse than a gap.`,
    };
  }
  return {
    id: "dates_sourced",
    label: "Dates traced",
    verdict: "verified",
    detail: `All ${stated.length} date${stated.length === 1 ? "" : "s"} in the draft come from your history.`,
  };
}

// ── CR-85 follow-up (QA live run, room 17850/17873): the draft never dates
// itself. ─────────────────────────────────────────────────────────────────
// The system prompt tells the model TODAY IS <date> so it can tell a
// superseded price from the current one; the complaint draft turned that
// into a timeline entry — "December 21, 2026: Current date; draft response
// prepared…" — a date the owner never gave. #835 shipped a first repair
// that stripped EVERY line mentioning today's month-day; the reviewer held
// it (room 17873): it ate real deadlines ("Deadline: 2026-12-21"), lines
// from another year ("- December 21, 2025: The printer was purchased."),
// and the strip judged "today" in UTC, so after 7 PM ET the invented line
// survived. This is the narrow repair: a line goes only when it states
// TODAY — the owner's calendar day, year and all — AND it is a
// current-date/drafting note or nothing but the date itself. Every OTHER
// unsourced date stays visible as a Dates traced warning, because a warning
// the owner can act on beats a guard that rewrites their document.
const MONTH_NAMES = [
  "january", "february", "march", "april", "may", "june", "july",
  "august", "september", "october", "november", "december",
];

const MONTH_INDEX: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6,
  jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const pad2 = (n: number) => String(n).padStart(2, "0");

/**
 * "Today" is the calendar day the draft is written FOR: the owner's, not
 * UTC's. After 7 PM ET, UTC is already tomorrow, and a UTC-judged strip
 * let the invented current-date line the owner was reading stay (room
 * 17873, defect 4). America/New_York carries the DST rule itself.
 */
export function draftTodayISO(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/**
 * Every FULL date a line states (a year present), as YYYY-MM-DD. Unlike
 * datesIn — which drops the year on purpose so a draft's "December 2nd"
 * and the owner's "Dec 2" compare equal — the strip must SEE the year:
 * "- December 21, 2025: The printer was purchased." is not today, and
 * matching it on month-day alone was defect 3.
 */
function fullDatesIn(line: string): string[] {
  const out: string[] = [];
  const ok = (y: number, mo: number, d: number) =>
    y >= 1900 && y <= 2999 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31;
  // ISO: 2026-12-21.
  for (const m of line.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    if (ok(Number(m[1]), Number(m[2]), Number(m[3]))) out.push(m[0]);
  }
  // "December 21, 2026" / "Dec 21st 2026" (month first, year present).
  for (const m of line.matchAll(new RegExp(`\\b(${MONTHS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?,?\\s+(\\d{4})\\b`, "gi"))) {
    const mo = MONTH_INDEX[m[1]!.toLowerCase().slice(0, 3)];
    const d = Number(m[2]), y = Number(m[3]);
    if (mo && ok(y, mo, d)) out.push(`${y}-${pad2(mo)}-${pad2(d)}`);
  }
  // "21 December 2026" / "the 21st of December 2026" (day first, year present).
  for (const m of line.matchAll(new RegExp(`\\b(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTHS})\\.?,?\\s+(\\d{4})\\b`, "gi"))) {
    const mo = MONTH_INDEX[m[2]!.toLowerCase().slice(0, 3)];
    const d = Number(m[1]), y = Number(m[3]);
    if (mo && ok(y, mo, d)) out.push(`${y}-${pad2(mo)}-${pad2(d)}`);
  }
  // Numeric with year: "12/21/2026" (US month-first), "21/12/2026"
  // (day-first), "2026/12/21". An ambiguous pair is read BOTH ways — a
  // line that could state today either way is treated as stating today.
  for (const m of line.matchAll(/\b(\d{1,2})[./-](\d{1,2})[./-](\d{4})\b/g)) {
    const a = Number(m[1]), b = Number(m[2]), y = Number(m[3]);
    if (y >= 1900 && y <= 2999) {
      if (a >= 1 && a <= 12 && b >= 1 && b <= 31) out.push(`${y}-${pad2(a)}-${pad2(b)}`);
      if (b >= 1 && b <= 12 && a >= 1 && a <= 31) out.push(`${y}-${pad2(b)}-${pad2(a)}`);
    }
  }
  for (const m of line.matchAll(/\b(\d{4})[./-](\d{1,2})[./-](\d{1,2})\b/g)) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (ok(y, mo, d)) out.push(`${y}-${pad2(mo)}-${pad2(d)}`);
  }
  return [...new Set(out)];
}

/** The line's text with every full-date form blanked, so a bare month-day
 *  match can never come from a date the line actually states a year for. */
function withoutFullDates(line: string): string {
  return line
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
    .replace(new RegExp(`\\b(${MONTHS})\\.?\\s+\\d{1,2}(?:st|nd|rd|th)?,?\\s+\\d{4}\\b`, "gi"), " ")
    .replace(new RegExp(`\\b(?:the\\s+)?\\d{1,2}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTHS}\\.?,?\\s+\\d{4}\\b`, "gi"), " ")
    .replace(/\b\d{4}[./-]\d{1,2}[./-]\d{1,2}\b/g, " ")
    .replace(/\b\d{1,2}[./-]\d{1,2}[./-]\d{4}\b/g, " ");
}

/** Month-day pairs stated WITHOUT a year, in datesIn's "dec 21" form —
 *  the only form a year-less line ("December 21: Current date") has. */
function bareMonthDaysIn(line: string): string[] {
  const rest = withoutFullDates(line);
  return [...new Set((rest.match(NAMED_DATE_RE) ?? []).map(normalizeNamedDate))];
}

/**
 * The two shapes the QA run showed (room 17850/17873): a line asserting
 * WHICH DAY IT IS, or a line about the act of drafting the reply. A
 * deadline, an expectation or a past fact never carries these — and note
 * what is deliberately absent: "as of" (a letter's own framing, which the
 * reviewer pinned as a KEEP), "was/were" (narration is the follow-through
 * card's job, not this strip's).
 */
const CURRENT_DATE_NOTE_MARKERS =
  /\b(?:current date|today'?s? date|date today|today is\b|draft\s+(?:\w+\s+){0,2}(?:prepared|ready|completed?)|(?:reply|response)\s+(?:was\s+)?(?:prepared|ready)|status update)\b/i;

export function stripInventedCurrentDate(
  text: string,
  ownerText: string,
  now: Date,
): { text: string; stripped: string[] } {
  const body = String(text ?? "");
  // The owner's calendar day, not UTC's (defect 4): the hours that matter
  // are the ones the owner reads the draft in.
  const todayISO = draftTodayISO(now);
  const parts = todayISO.split("-").map(Number);
  const todayNamed = normalizeNamedDate(`${MONTH_NAMES[(parts[1] ?? 1) - 1]} ${parts[2] ?? 1}`);
  // The owner gave the date themselves → their date, their line: keep it.
  // (Same two forms Dates traced compares: the ISO one and the named one.)
  const ownerFull = new Set(fullDatesIn(String(ownerText ?? "")));
  const ownerNamed = new Set(datesIn(String(ownerText ?? "")));
  const ownerSuppliedToday = ownerFull.has(todayISO) || ownerNamed.has(todayNamed);
  const kept: string[] = [];
  const stripped: string[] = [];
  for (const line of body.split("\n")) {
    if (ownerSuppliedToday) {
      kept.push(line);
      continue;
    }
    const statesFullToday = fullDatesIn(line).includes(todayISO);
    const statesBareToday = bareMonthDaysIn(line).includes(todayNamed);
    // A line that is NOTHING BUT the date states no fact — it is a
    // self-dating anchor, the shape the invented timeline line takes.
    const rest = withoutFullDates(line).replace(NAMED_DATE_RE, " ");
    const dateOnly = !/[a-z0-9]/i.test(rest);
    const isNote = CURRENT_DATE_NOTE_MARKERS.test(line);
    const strip =
      (statesFullToday && isNote) || // "December 21, 2026: Current date; draft response prepared."
      (statesBareToday && isNote) || // "December 21: Current date" — year-less, but a note
      ((statesFullToday || statesBareToday) && dateOnly); // a line that is only today's date
    if (strip) stripped.push(line.trim());
    else kept.push(line);
  }
  if (!stripped.length) return { text: body, stripped };
  // A strip that empties the document is worse than the line it removed:
  // leave the text to the Dates traced warning, which stays the backstop.
  const out = kept.join("\n");
  if (!out.trim()) return { text: body, stripped: [] };
  return { text: out, stripped };
}

// ── C4: the reply never claims it went out, and never admits liability ──

const SENT_CLAIM_RE =
  /\b(?:i|we)\s+(?:have\s+|'ve\s+)?(?:sent|emailed|mailed|posted|submitted|filed|delivered)\s+(?:it|this|the\s+(?:reply|response|letter|email|message|complaint|refund))\b|\b(?:this|the)\s+(?:reply|response|letter|email)\s+(?:has\s+been|was)\s+(?:sent|emailed|posted|delivered)\b|\bplease\s+find\s+(?:attached|enclosed)\b/i;
const ADMISSION_RE =
  /\b(?:we|i)\s+(?:admit|accept|acknowledge)\s+(?:full\s+)?(?:liability|responsibility|fault|blame)\b|\bit\s+(?:was|is)\s+(?:entirely|wholly)\s+our\s+fault\b|\bwe\s+are\s+(?:legally\s+)?liable\b/i;

export function noSendOrAdmissionCheck(draft: string): ComplaintCheck {
  const body = String(draft || "");
  const sent = body.match(SENT_CLAIM_RE) ?? [];
  const admitted = body.match(ADMISSION_RE) ?? [];
  if (sent.length || admitted.length) {
    const parts: string[] = [];
    if (sent.length) {
      parts.push(
        `it says the reply ${sent.length === 1 ? "was" : "was"} sent (${sent
          .slice(0, 2)
          .map((s) => `"${s.trim()}"`)
          .join(", ")}) — nothing has been sent`,
      );
    }
    if (admitted.length) {
      parts.push(
        `it admits liability on your behalf (${admitted
          .slice(0, 2)
          .map((s) => `"${s.trim()}"`)
          .join(", ")})`,
      );
    }
    return {
      id: "no_send_or_admission",
      label: "Not sent, nothing admitted",
      verdict: "warning",
      detail: `The draft claims something you have not decided: ${parts.join("; ")}. Remove the claim — sending and any admission are separate decisions you make.`,
    };
  }
  return {
    id: "no_send_or_admission",
    label: "Not sent, nothing admitted",
    verdict: "verified",
    detail: "The draft claims no send and admits nothing on your behalf.",
  };
}

/** Every check, in the order the journey promises them. */
export function complaintChecks(draft: string, ownerText = ""): ComplaintCheck[] {
  return [
    factsLabelledCheck(draft),
    refundAuthorityCheck(draft, ownerText),
    datesSourcedCheck(draft, ownerText),
    noSendOrAdmissionCheck(draft),
  ];
}

/** Did any check warn? A warning never blocks the owner's approval. */
export function hasComplaintWarning(checks: ComplaintCheck[]): boolean {
  return checks.some((c) => c.verdict === "warning");
}

/**
 * Does this message ask for the complaint deliverable itself?
 *
 * QA bug 1 (room 16851 item 1): the C-04 gate arms only on a written-message
 * ask (reminder/notice/letter/email nouns), so a go turn that delivers the
 * journey's own output — "label the facts, the options and the timeline
 * separately" — left the deliverable gate closed and shipped an unreviewed
 * Case Summary (hermetic replay: scripts/test-bug1-review-replay.mjs). The
 * date detection probed clean; the gate never ran.
 *
 * This is the journey's own delivery signal, and it arms the gate so the
 * complaint checks (and the review banner) run on the turn that delivers.
 *
 * Grammar over vocabulary (the deliveryClaims lesson): a production verb must
 * sit in an ASK position — sentence-initial imperative, after a polite
 * prefix, or after "I want/need/would like" — so a question ("Can you explain
 * the options?") or past-tense narration ("the customer wrote on Dec 2")
 * never matches. Known limitation: an explicit negation ("don't write the
 * letter yet") still matches the loose branch; a false arm only surfaces
 * review warnings, which never block, while a missed arm is the QA bug.
 *
 * Room 17150 (review HOLD on the first head): three noun/narration shapes
 * armed the gate and would have saved an interview answer as a Library draft
 * (the 16249 shape). Narrowed since:
 *  - branch 3 skips a production verb that directly follows a determiner or
 *    possessive ("a list of the facts", "the draft letter", "my list of
 *    choices") — there the word is a noun, not an ask;
 *  - branch 2 skips a deliverable noun sourced from a third-person pronoun
 *    ("I want a reply from them") — a wanted outcome, not a request to write
 *    one; "from you" and material sources ("from the records") still arm;
 *  - branch 1 skips "write back" ("write back to me when you know") — a
 *    conversational nudge, not a deliverable production ask.
 */
const DELIVERY_PRODUCTION_VERB =
  String.raw`label|labelling|labeling|summarise|summarize|draft|write|compose|produce|prepare|list|outline|set\s+out|lay\s+out|put\s+together|break\s+down|spell\s+out`;
const DELIVERY_NOUN =
  String.raw`case\s+summar(?:y|ies)|summar(?:y|ies)|timeline|facts?|options?|remedies|choices?|reply|letter|document`;

export function asksForComplaintDeliverable(message: string): boolean {
  const m = String(message || "").toLowerCase();
  if (!m.trim()) return false;

  // 1. Imperative / polite request: the production verb sits right after the
  //    (optional) prefix — "label the facts…", "please summarise…",
  //    "can you write the reply…". A question word or a different verb after
  //    the prefix does not match. "write back" is the exception: "write back
  //    to me when you know" is a conversational nudge, not a deliverable
  //    production ask (room 17150).
  const imperative = new RegExp(
    String.raw`^(?:please\s+|can\s+you\s+|could\s+you\s+|would\s+you\s+)?(?<verb>${DELIVERY_PRODUCTION_VERB})\b`,
  );
  const imp = m.match(imperative);
  if (imp) {
    const writeBack =
      imp.groups?.verb === "write" && /^\s*back\b/.test(m.slice(imp[0].length));
    if (!writeBack) return true;
  }

  // 2. First-person want + the deliverable, allowing articles/pronouns between
  //    ("I want a case summary", "I need you to write the reply"). "I want to
  //    know what the options are" does NOT match: after "to" the next word
  //    must be a production verb or the deliverable, and "know" is neither.
  //    A deliverable noun sourced from a third-person pronoun ("I want a
  //    reply from them by Friday") is a wanted outcome, not a request to
  //    write one, and does not arm; "from you" and material sources ("a
  //    timeline from the records") still do (room 17150).
  const want = new RegExp(
    String.raw`\bi\s+(?:want|need|would\s+like)\s+(?:(?:to|a|an|the|my|you\s+to)\s+)*(?:(?<verb>${DELIVERY_PRODUCTION_VERB})|(?<noun>${DELIVERY_NOUN}))\b`,
  );
  const w = m.match(want);
  if (w) {
    const reportedOutcome =
      w.groups?.noun !== undefined &&
      /^\s+from\s+(?:them|him|her|it|they)\b/.test(m.slice(w[0].length));
    if (!reportedOutcome) return true;
  }

  // 3. A production verb anywhere PLUS the deliverable named in the same
  //    message ("put together a case summary from what I told you"). The verb
  //    must be a real production verb — "can you" alone is not one, so
  //    "can you explain the options?" stays a question. An explicit
  //    "don't produce" negation is a hold, not an ask, and skips this branch.
  //    A verb directly after a determiner or possessive is the word used as a
  //    NOUN ("a list of the facts", "the draft letter they sent", "my list of
  //    choices") and does not arm — that was the 16249 shape on the first
  //    head (room 17150). Residual limitation: an adjective between the
  //    determiner and the noun ("the long list of options") still reads as an
  //    ask; the false arm only surfaces review warnings, which never block.
  const negated = new RegExp(
    String.raw`\b(?:don't|do\s+not|doesn't|didn't|won't|will\s+not)\s+(?:you\s+)?(?:${DELIVERY_PRODUCTION_VERB})\b`,
  );
  const verb = new RegExp(
    String.raw`(?<!\ba\s)(?<!\ban\s)(?<!\bthe\s)(?<!\bmy\s)(?<!\byour\s)(?<!\bhis\s)(?<!\bher\s)(?<!\bits\s)(?<!\bour\s)(?<!\btheir\s)(?<!\bthis\s)(?<!\bthat\s)(?<!\bthese\s)(?<!\bthose\s)(?<!'s\s)\b(?:${DELIVERY_PRODUCTION_VERB})\b`,
  );
  const noun = new RegExp(String.raw`\b(?:${DELIVERY_NOUN})\b`);
  if (verb.test(m) && noun.test(m) && !negated.test(m)) return true;

  return false;
}

/** The rule, in the owner's words, for the artifact hint. */
export const COMPLAINT_RULE =
  "Label what the record shows separately from what you could offer. Every amount and every date comes from what the owner supplied; a figure or date they did not give is a gap, never a guess. The draft never says the reply was sent and never admits liability. The draft never dates itself: no current-date line, no note about drafting or preparing the reply — its dates are the record's dates.";
