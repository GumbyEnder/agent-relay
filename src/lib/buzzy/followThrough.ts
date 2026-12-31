/**
 * CR-85 — "Your next steps": the follow-through derived at the moment of
 * approval (owner brief 17486, reviewer pins 17488).
 *
 * The approved document is the ONLY content input. One structured light-lane
 * call proposes the steps; a deterministic server-side gate validates every
 * field before anything is rendered or persisted:
 *
 *   - a date is kept ONLY when the document states that exact date
 *     (membership in extractStatedDates' output — the same discipline as
 *     planDates: the model never sets a fact-date);
 *   - wording the document cannot ground is labelled "(inferred)", never
 *     silently presented as the owner's own;
 *   - an invalid kind or an unparseable proposal drops the item, never the
 *     card; a model failure falls back to the deterministic derivation
 *     (stated dates + action lines lifted from the text);
 *   - a model answer never drops the document's own dated lines: the
 *     derivation's stated-date items are merged into the gated list
 *     (reviewer HOLD 17504 §1) — a date the document states is a fact, and
 *     the model's curation may not delete it;
 *   - a document with neither stated dates nor actionable text yields NO
 *     card — silence is honest.
 *
 * Pure functions only: no database, no model call, no clock inside the
 * builders (generatedAt is passed in, so tests are deterministic), exactly
 * like calendarDates.ts.
 */

import { extractStatedDates, buildCalendarIcs, type StatedEvent } from "./calendarDates";
import { draftTodayISO } from "./complaintResolution";
import { documentIdForJob } from "./documents";

export type FollowThroughKind = "do" | "expect" | "watch";

/** One persisted step. Dates are null unless the document STATES them. */
export interface FollowThroughItem {
  /** One verb-first line, in the document's own words. */
  text: string;
  kind: FollowThroughKind;
  /** YYYY-MM-DD, only when the document states this exact date. */
  date: string | null;
  /** A date was proposed but the document does not state it — demoted. */
  inferred_date: boolean;
  /** The wording is not grounded in the document — labelled, not hidden. */
  inferred: boolean;
  /** 1-based index into the follow-through .ics, for dated items only. */
  ics_event: number | null;
}

/** What is persisted under buzzy_jobs.data.follow_through. */
export interface FollowThrough {
  v: 1;
  generated_at: string;
  /** "model" = the light-lane proposal (gated); "document" = the fallback. */
  source: "model" | "document";
  /** The canonical document the steps were derived from. */
  source_document: string | null;
  source_title: string | null;
  /** The follow-through calendar row, when any item carries a stated date. */
  calendar_doc: string | null;
  items: FollowThroughItem[];
}

/** Hard ceiling on steps per card — named in the brief (3–7 items). */
export const FOLLOW_THROUGH_MAX_ITEMS = 7;

/** The follow-through calendar lives on its own row; the job's canonical
 *  document (…_calendar for calendar turns) is never touched. Re-approve
 *  replaces THIS row's version, never renumbers existing events. */
export const FOLLOW_THROUGH_DOC_SUFFIX = "_followthrough";

export function followThroughDocIdForJob(jobId: string): string {
  return `${documentIdForJob(jobId)}${FOLLOW_THROUGH_DOC_SUFFIX}`;
}

// ── Deterministic derivation ────────────────────────────────────────────

/** Lines starting with one of these are action lines the document itself
 *  writes as next steps. Deliberately a closed list: the derivation lifts,
 *  it never interprets. */
const ACTION_VERBS = [
  "send", "call", "book", "pay", "sign", "review", "confirm", "prepare",
  "schedule", "deliver", "submit", "arrange", "set up", "follow up",
  "check", "collect", "invoice", "notify", "upload", "print", "file",
  "register", "renew", "cancel", "order", "hire", "train", "install",
  "configure", "test", "publish", "announce", "share", "forward",
  "remind", "update", "create", "draft", "finalize", "verify", "approve",
  "complete", "finish", "start", "begin", "contact", "schedule a",
  "book a", "pay the", "sign the", "send the", "set up the", "book an",
  "pay an", "sign an",
];

/** Checkbox / list markers stripped from lifted lines. */
const LIST_MARKER = /^(?:[-*•]|\d+[.)])\s+/;
const CHECKBOX = /^\[[ xX]?\]\s*/;

function cleanStepText(raw: string): string {
  let t = String(raw ?? "").replace(/\s+/g, " ").trim();
  t = t.replace(LIST_MARKER, "").replace(CHECKBOX, "").trim();
  if (t.length > 160) {
    const cut = t.slice(0, 160);
    const sp = cut.lastIndexOf(" ");
    t = (sp > 80 ? cut.slice(0, sp) : cut) + "…";
  }
  return t;
}

function startsWithActionVerb(line: string): boolean {
  const lower = line.toLowerCase();
  return ACTION_VERBS.some((v) => lower.startsWith(v + " ") || lower.startsWith(v + ","));
}

function normKey(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9 ]+/g, "").replace(/\s+/g, " ").trim();
}

/**
 * QA bug (room 17942, CR-85 card FAIL): when a draft wrote its timeline as ONE
 * paragraph — "December 2, 2026: Delivery… December 23, 2026: Deadline to send…
 * December 28, 2026: Deadline to ship…" — extractStatedDates keyed events by
 * (date, whole line), so every dated sentence in the paragraph lifted as the
 * SAME whole-paragraph item: the past Dec 2 fact leaked onto the card and the
 * Dec 28 step was swallowed (both items dated 2026-12-23). Splitting the line
 * into sentence units BEFORE the past/narration filter keeps each stated step
 * as its own item with its own date.
 * Split rule: a period followed by whitespace and a NEW SENTENCE (next char
 * uppercase). That never fires inside "2026.12" (no space), inside "Dec. 23"
 * (digit follows), or inside an ellipsis (lowercase/period follows) — those
 * lines keep the whole-line fallback, exactly today's behaviour.
 */
function sentenceUnits(line: string): string[] {
  const parts = String(line ?? "")
    .split(/(?<=\.)[ \t\n]+(?=[A-Z])/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length ? parts : [String(line ?? "").trim()].filter(Boolean);
}

/**
 * The sentence unit of `line` that states `date`, else null. extractStatedDates
 * found the date in this line, so some unit states it; if none does (paranoia),
 * the caller falls back to the whole line — never to nothing.
 */
function unitStatingDate(line: string, date: string): string | null {
  for (const unit of sentenceUnits(line)) {
    const r = extractStatedDates(unit);
    if (r.ok && r.events.some((e) => e.date === date)) return unit.trim();
  }
  return null;
}

/**
 * Rewrite every stated event's title/source to the sentence unit that states
 * its date (room 17942). The past/narration filter, the date tie, the merge
 * and the model prompt then each see ONE step, not the paragraph around it.
 * An event whose date no unit states keeps its whole line — the split never
 * drops an event. Same (date, unit) pairs from two lines collapse to one.
 */
function sentenceSplitEvents(events: StatedEvent[]): StatedEvent[] {
  const seen = new Set<string>();
  const out: StatedEvent[] = [];
  for (const ev of events) {
    const line = String(ev.source ?? ev.title ?? "").trim();
    const unit = line ? unitStatingDate(line, ev.date) : null;
    if (!unit) { out.push(ev); continue; }
    const key = `${ev.date}|${unit}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ date: ev.date, title: unit.replace(/\s+/g, " ").slice(0, 100), source: unit });
  }
  return out;
}

/**
 * Order the card do → expect → watch (dated-first inside each kind), then
 * apply the ceiling RESERVING ROOM FOR STATED-DATE ITEMS: every dated item
 * keeps a slot and undated steps are dropped first — across kinds — so a date
 * the document states never loses its slot to an undated step (reviewer
 * HOLD 17504 §1). The ceiling stays FOLLOW_THROUGH_MAX_ITEMS; if the stated
 * dates alone exceed it, the highest-ranked ones survive.
 *
 * Shared by the derivation (so the deterministic fallback keeps stated dates)
 * and the final compose (so the merged card does too).
 */
function orderAndCap(items: FollowThroughItem[]): FollowThroughItem[] {
  const rank: Record<FollowThroughKind, number> = { do: 0, expect: 1, watch: 2 };
  const byOrder = (a: FollowThroughItem, b: FollowThroughItem): number => {
    if (a.kind !== b.kind) return rank[a.kind] - rank[b.kind];
    const ad = a.date ? 0 : 1;
    const bd = b.date ? 0 : 1;
    return ad - bd; // stable: input order inside a tie
  };
  const sorted = items.slice().sort(byOrder);
  const dated = sorted.filter((it) => it.date !== null);
  const undated = sorted.filter((it) => it.date === null);
  const keepDated = dated.slice(0, FOLLOW_THROUGH_MAX_ITEMS);
  const room = FOLLOW_THROUGH_MAX_ITEMS - keepDated.length;
  const keepUndated = room > 0 ? undated.slice(0, room) : [];
  return [...keepDated, ...keepUndated].sort(byOrder);
}

export interface DerivedFollowThrough {
  items: FollowThroughItem[];
  /** False when the text holds neither stated dates nor action lines — the
   *  card does not render at all (silence is honest). */
  actionable: boolean;
}

/**
 * Narration and past-tense markers: a stated-date line carrying one of these
 * is the document TALKING ABOUT itself or the past — a timeline fact, a
 * "current date" note, a status line — never a next step. The live QA
 * (room 17850) caught all three on one card:
 *   "December 2, 2026: The printer was delivered in a broken state…"
 *   "December 21, 2026: Current date; draft response prepared…"
 * Steps are future actions; the past belongs to the timeline, not the card.
 */
const NARRATION_MARKERS =
  /\b(?:current date|today'?s? date|as of (?:today|now)|status update|draft (?:response |reply )?prepared|happened|occurred|was|were|has been|had been)\b/i;

/** Future actions only: a stated event strictly before `today` is a past
 *  timeline fact, not a step. Null (the default for direct callers) keeps the
 *  filter inert — the compose path always passes the card's generatedAt.
 *  The day boundary is the OWNER's Eastern day (draftTodayISO — the same
 *  helper the date strip uses), not the UTC day: at 7:30 PM ET the UTC clock
 *  has already rolled to the next day, and a step due today would be judged
 *  past every evening. */
function isPastStatedDate(evDate: string, today: Date | null): boolean {
  if (!today) return false;
  return evDate < draftTodayISO(today);
}

/**
 * Lift the next steps out of the approved text without any model:
 *   1. every stated date (extractStatedDates) becomes a dated item — a line
 *      that already reads as an action keeps kind "do", anything else is
 *      something the person EXPECTS — but a line that is PAST (before
 *      `today`) or mere narration (NARRATION_MARKERS) is a timeline fact,
 *      not a step, and is never lifted (room 17850);
 *   2. checkbox lines and imperative-verb lines become "do" items;
 *   3. stated dates are attached to the item whose line states them.
 * Items are lifted verbatim (the owner's own words), capped and ordered.
 */
export function deriveFollowThrough(text: string, today: Date | null = null): DerivedFollowThrough {
  const body = String(text ?? "");
  const stated = extractStatedDates(body);
  // Room 17942: split multi-date lines into sentence units BEFORE the
  // past/narration filter, so a timeline written as ONE paragraph lifts each
  // dated step separately and the past fact drops out with its own sentence.
  const statedEvents: StatedEvent[] = sentenceSplitEvents(stated.ok ? stated.events : [])
    .filter((ev) => !isPastStatedDate(ev.date, today));
  const lines = body.split("\n").map((l) => l.trim()).filter(Boolean);
  const items: FollowThroughItem[] = [];
  const seen = new Set<string>();

  const push = (raw: string, kind: FollowThroughKind, date: string | null) => {
    const t = cleanStepText(raw);
    if (t.length < 3) return;
    const key = normKey(t);
    if (!key || seen.has(key)) return;
    seen.add(key);
    items.push({ text: t, kind, date, inferred_date: false, inferred: false, ics_event: null });
  };

  // Stated-date lines first: they are the document's own dated commitments —
  // but only when they read as the future (an action, or an expectation the
  // document states without narrating). Past facts and status notes stay off
  // the card (room 17850: the printer timeline and the current-date note).
  for (const ev of statedEvents) {
    const line = String(ev.source ?? ev.title ?? "").trim();
    if (!line) continue;
    if (NARRATION_MARKERS.test(line)) continue;
    push(line, startsWithActionVerb(line) ? "do" : "expect", ev.date);
  }
  // Then the action lines that carry no date of their own.
  for (const line of lines) {
    const bare = line.replace(LIST_MARKER, "").replace(CHECKBOX, "").trim();
    if (!bare) continue;
    const isCheckbox = /^\[[ xX]?\]/.test(line) || CHECKBOX.test(line.replace(LIST_MARKER, ""));
    if (!isCheckbox && !startsWithActionVerb(bare)) continue;
    // Re 18016: when this line was split into sentence units, the
    // stated-date loop above already lifted every dated unit as its own
    // item — the container must not re-join the card beside its own units
    // ("Send the response by December 23, 2026. Ship the replacement by
    // December 28, 2026." listed the whole line next to both sentences).
    // Structural containment only, never a word-set match: the units that
    // carry no date of their own but still read as steps lift in the
    // container's place, so the split never drops a step and the over-broad
    // collapse of Re 17992 never comes back.
    const units = sentenceUnits(bare);
    if (units.length > 1) {
      for (const u of units) {
        const uk = normKey(cleanStepText(u));
        if (!uk || seen.has(uk)) continue; // already on the card as its own item
        if (NARRATION_MARKERS.test(u)) continue; // narration is never a step
        const uStated = extractStatedDates(u);
        const uEvents = uStated.ok ? uStated.events : [];
        // A unit that states a past date is a timeline fact (room 17850) —
        // the split never resurrects it as an undated step.
        if (uEvents.some((ev) => isPastStatedDate(ev.date, today))) continue;
        const uCheckbox = /^\[[ xX]?\]/.test(u) || CHECKBOX.test(u.replace(LIST_MARKER, ""));
        if (!uCheckbox && !startsWithActionVerb(u)) continue; // not a step
        push(u, "do", null);
      }
      continue;
    }
    // Attach a stated date when this line is (or contains) the stated line.
    let date: string | null = null;
    const key = normKey(bare);
    for (const ev of statedEvents) {
      const evKey = normKey(String(ev.source ?? ""));
      if (!evKey) continue;
      if (key === evKey || key.includes(evKey) || evKey.includes(key)) {
        date = ev.date;
        break;
      }
    }
    push(bare, "do", date);
  }

  // Order: do → expect → watch, dated items first inside each kind; cap 7 —
  // but with stated dates reserved a slot before the cap bites (HOLD 17504
  // §1), so the deterministic fallback keeps every date the document states.
  const capped = orderAndCap(items);
  return { items: capped, actionable: capped.length > 0 };
}

// ── The deterministic gate ──────────────────────────────────────────────

const STOPWORDS = new Set([
  "the", "and", "for", "that", "with", "have", "from", "this", "will",
  "your", "their", "into", "onto", "over", "under", "about", "after",
  "before", "when", "then", "than", "them", "they", "what", "which",
  "who", "whom", "whose", "where", "there", "here", "been", "being",
  "were", "was", "has", "had", "does", "did", "doing", "done", "could",
  "would", "should", "can", "cannot", "shall", "may", "might", "must",
  "also", "just", "only", "very", "more", "most", "other", "some",
  "such", "into", "not", "but", "out", "its", "his", "her", "you",
]);

function contentWords(s: string): string[] {
  return String(s ?? "").toLowerCase().match(/[a-z0-9']+/g)
    ?.filter((w) => w.length >= 4 && !STOPWORDS.has(w)) ?? [];
}

/** Grounding: ≥60% of the step's content words appear in the document. */
function groundedIn(stepText: string, docText: string): boolean {
  const words = contentWords(stepText);
  if (!words.length) return false; // nothing to ground against
  const docWords = new Set(contentWords(docText));
  const hits = words.filter((w) => docWords.has(w)).length;
  return hits / words.length >= 0.6;
}

const KINDS: FollowThroughKind[] = ["do", "expect", "watch"];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Strip date spellings out of a line so the WORDS can be compared: "Pay the
 * invoice by December 23, 2026" and "Pay the invoice" must tie once the date
 * tokens are gone. Covers ISO dates, month-name dates (with ordinals) in
 * both orders, and numeric d/m/y — the same shapes extractStatedDates reads.
 */
const DATE_TEXT_RES: RegExp[] = [
  /\b\d{4}-\d{2}-\d{2}\b/g,
  /\b\d{1,2}[./-]\d{1,2}(?:[./-]\d{2,4})?\b/g,
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?(?:,?\s*\d{4})?\b/gi,
  /\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b(?:,?\s*\d{4})?/gi,
];

function stripDateText(s: string): string {
  let t = String(s ?? "");
  for (const re of DATE_TEXT_RES) t = t.replace(re, " ");
  return t;
}

/**
 * The document ties a date to an action only when the line that STATES the
 * date is about that action (room 17850: "Send the draft response" was
 * dated "by 2026-12-21" — a date the draft only stated in its "Current
 * date" note). Same matching discipline the derivation uses to attach
 * dates, applied date-token-stripped so the date itself never manufactures
 * the tie.
 */
function dateIsTiedTo(itemText: string, statedLine: string): boolean {
  const a = normKey(stripDateText(itemText));
  const b = normKey(stripDateText(statedLine));
  if (!a || !b) return false; // a date-only line ties to nothing
  return a === b || a.includes(b) || b.includes(a);
}

/**
 * Validate a model proposal against the document. Returns [] when nothing
 * survives (caller falls back to the derivation — never an empty card).
 * A proposed date is kept ONLY as stated AND tied: the line that states it
 * must be about this step (dateIsTiedTo) — otherwise the date is demoted
 * (no value, no chip, labelled "inferred date"), because a date the document
 * states SOMEWHERE is not a date the document gives THIS step.
 */
export function gateProposedItems(
  proposed: unknown,
  statedEvents: StatedEvent[],
  docText: string,
): FollowThroughItem[] {
  if (!Array.isArray(proposed)) return [];
  const out: FollowThroughItem[] = [];
  const seen = new Set<string>();
  for (const p of proposed) {
    if (!p || typeof p !== "object") continue;
    const kind = (p as { kind?: unknown }).kind;
    if (typeof kind !== "string" || !KINDS.includes(kind as FollowThroughKind)) continue;
    const t = cleanStepText(String((p as { text?: unknown }).text ?? ""));
    if (t.length < 3) continue;
    const key = normKey(t);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const rawDate = (p as { date?: unknown }).date;
    let date: string | null = null;
    let inferredDate = false;
    if (typeof rawDate === "string" && rawDate.trim()) {
      const d = rawDate.trim();
      const tiedLine = statedEvents.find((e) => e.date === d && dateIsTiedTo(t, String(e.source ?? e.title ?? "")));
      if (DATE_RE.test(d) && tiedLine) date = d;
      else inferredDate = true; // demoted: never a fact, never a chip
    }
    out.push({
      text: t,
      kind: kind as FollowThroughKind,
      date,
      inferred_date: inferredDate,
      inferred: !groundedIn(t, docText),
      ics_event: null,
    });
  }
  // Reserve room for stated dates before the ceiling bites (HOLD 17504 §1):
  // a dated proposal keeps its slot, undated ones are dropped first, across
  // kinds. Same rule the derivation and the final compose use.
  return orderAndCap(out);
}

/**
 * Reviewer HOLD 17504 §1 — merge the derivation's STATED-DATE items into the
 * gated model list. A dateless (or partial) model answer used to replace the
 * derivation entirely, and the document's own dates vanished with it.
 *
 *   - a dated derivation item whose step the gated list already holds (same
 *     normalized text, or one containing the other — the same matching
 *     deriveFollowThrough uses to attach dates) LENDS its date to that item;
 *     a demoted (inferred) date described the model's rejected proposal, so
 *     the lent stated date also clears inferred_date — the date now on the
 *     item is the document's own;
 *   - a step that already carries a DIFFERENT stated date keeps both lines,
 *     so every date the document states survives on the card;
 *   - anything else joins the list verbatim.
 *
 * Undated derivation lines stay replaceable — curating the steps is the
 * model's job; protecting the document's dates is not. Mutates the gated
 * items' date fields (fresh objects from gateProposedItems); derivation
 * items are copied before joining.
 */
function mergeStatedDateItems(
  derivedItems: FollowThroughItem[],
  gated: FollowThroughItem[],
): FollowThroughItem[] {
  const out = gated.slice();
  for (const d of derivedItems) {
    if (!d.date) continue; // only stated-date items are protected
    const dk = normKey(d.text);
    if (!dk) continue;
    if (out.some((g) => normKey(g.text) === dk && g.date === d.date)) continue; // already on the card
    let matched: FollowThroughItem | null = null;
    for (const g of out) {
      const gk = normKey(g.text);
      if (!gk) continue;
      if (gk === dk || gk.includes(dk) || dk.includes(gk)) { matched = g; break; }
    }
    if (matched && !matched.date) {
      matched.date = d.date;
      matched.inferred_date = false;
      continue;
    }
    if (matched && matched.date === d.date) continue; // this step already carries the date
    // The model dropped this dated line (or holds a different date for it):
    // the document's own dated line joins the card verbatim.
    out.push({ ...d });
  }
  return out;
}

/**
 * Reviewer HOLD 17965, tightened by Re 17992 — collapse restatements of the
 * SAME step. Next steps and Timeline restate one deadline in different words
 * ("…will be shipped by December 28, 2026." vs "December 28, 2026: Deadline
 * to ship the replacement printer."), and the sentence split makes each
 * restatement its own item — the live card listed both.
 *
 * One step = the SAME content words, as a set, after the date is stripped,
 * template placeholders are dropped, and the verb is stemmed. Anything less
 * does not collapse. The old ≥2-shared-words + Jaccard ≥ 0.4 match collapsed
 * pairs that share a date and a few names/objects but are different steps —
 * "Send the invoice to Dana Ruiz" vs "Send the receipt to Dana Ruiz",
 * "Review the response" vs "Send the response", "Ship the replacement
 * printer" vs "Ship the replacement cable", "Call Dana Ruiz about the
 * replacement printer" vs "Ship the replacement printer to Dana Ruiz"
 * (Re 17992): the shared names (Dana, Ruiz) and objects (replacement) are
 * not the step — the verb and the object are. Equal word sets never miss a
 * true restatement the old match caught (equality implies the old
 * thresholds), and never collapse a pair it should not.
 *
 * An undated restatement of a dated step collapses too (Re 17992): the
 * model's "Ship the replacement printer by December 28, 2026." loses its
 * date at the gate (the document states the same step as "A replacement
 * printer will be shipped by December 28, 2026."), and the two lines are
 * one step — the dated line wins, the undated restatement drops. Items with
 * DIFFERENT stated dates never collapse: a moved deadline is not a
 * duplicate.
 */
/** Irregular past forms that the -ed/-ing rules cannot reach. */
const IRREGULAR_STEMS: Record<string, string> = {
  sent: "send", told: "tell", sold: "sell", kept: "keep", held: "hold",
  left: "leave", meant: "mean", felt: "feel", lost: "lose", built: "build",
  spent: "spend", found: "find", made: "make", wrote: "write", spoke: "speak",
  chose: "choose", drove: "drive", gave: "give", took: "take", came: "come",
  led: "lead", caught: "catch", taught: "teach", thought: "think",
  brought: "bring", froze: "freeze", stole: "steal", wore: "wear",
  drew: "draw", grew: "grow", knew: "know", threw: "throw",
};

/** Naive inflectional stem so "shipped" and "ship" compare equal (the two
 *  restatements use different forms of the same verb). Doubling first, then
 *  -ing/-ed, then the irregular map; anything it cannot stem compares as-is. */
function stemWord(w: string): string {
  if (w.endsWith("pped")) return w.slice(0, -4) + "p";
  if (w.endsWith("tted")) return w.slice(0, -4) + "t";
  if (w.endsWith("ing") && w.length > 5) return w.slice(0, -3);
  if (w.endsWith("ed") && w.length > 4) return w.slice(0, -2);
  return IRREGULAR_STEMS[w] ?? w;
}

/** Framing words that never make a step distinct: the global stopword list
 *  plus "deadline" ("Deadline to send X" and "Send X" are the same step). */
const COLLAPSE_STOP = new Set([...STOPWORDS, "deadline"]);

/** The step's identity for collapse purposes: stemmed content words with
 *  the date tokens gone and template placeholders ("[Your business name]")
 *  dropped, so neither the date nor the draft chrome ever votes. Stemming
 *  runs BEFORE the length filter so "asked" and "ask" compare as the same
 *  (filtered-out) word, not as a set mismatch. */
function stepSignature(text: string): Set<string> {
  const bare = String(text ?? "").replace(/\[[^\]]*\]/g, " ");
  const out = new Set<string>();
  for (const raw of stripDateText(bare).toLowerCase().match(/[a-z0-9']+/g) ?? []) {
    const w = stemWord(raw);
    if (w.length >= 4 && !COLLAPSE_STOP.has(w)) out.add(w);
  }
  return out;
}

function sameSignature(a: Set<string>, b: Set<string>): boolean {
  if (a.size < 2 || b.size < 2) return false; // too thin to compare — never collapse
  if (a.size !== b.size) return false;
  for (const w of a) if (!b.has(w)) return false;
  return true;
}

function collapseRestatedSteps(items: FollowThroughItem[]): FollowThroughItem[] {
  const out: FollowThroughItem[] = [];
  const outSigs: Set<string>[] = [];
  for (const it of items) {
    const sig = stepSignature(it.text);
    let dup = -1;
    for (let i = 0; i < out.length; i++) {
      if (sameSignature(sig, outSigs[i]!)) { dup = i; break; }
    }
    if (dup === -1) { out.push(it); outSigs.push(sig); continue; }
    const kept = out[dup]!;
    if (!it.date && !kept.date) { out.push(it); outSigs.push(sig); continue; } // two undated look-alikes (a numbered list) are not duplicates
    if (!it.date) continue; // undated restatement of a dated step — it drops
    if (!kept.date) { out[dup] = it; outSigs[dup] = sig; continue; } // the dated line wins
    if (kept.date === it.date) continue; // same stated date — keep the first occurrence
    out.push(it); outSigs.push(sig); // a different stated date is not a duplicate
  }
  return out;
}

// ── Composition ─────────────────────────────────────────────────────────

export interface ComposeContext {
  jobId?: string;
  title?: string | null;
  /** Injected for deterministic tests; production callers omit it. */
  generatedAt?: Date;
}

/**
 * The whole derivation in one call: stated dates + the model proposal (or
 * its fallback) → the card payload, or null when the document holds nothing
 * actionable (no card, no calendar row, no persisted key — silence is honest).
 */
export function composeFollowThrough(
  approvedText: string,
  proposed: unknown,
  ctx: ComposeContext = {},
): FollowThrough | null {
  const body = String(approvedText ?? "").trim();
  if (!body) return null;
  const generatedAt = ctx.generatedAt ?? new Date();
  // The past filter (room 17850) needs the card's own clock: a stated date
  // before generatedAt is a timeline fact, not a next step.
  const derived = deriveFollowThrough(body, generatedAt);
  if (!derived.actionable) return null;

  const stated = extractStatedDates(body);
  const statedEvents = sentenceSplitEvents(stated.ok ? stated.events : []);
  let gated = gateProposedItems(proposed, statedEvents, body);
  // The gate keeps a date the document STATES and TIES — but a past date is
  // a timeline fact however well-tied it is: the hostile QA proposal (the
  // room 17850 replay) offered "December 2, 2026: The printer was delivered
  // in a broken state…" as a dated step, and a stated, tied past date is
  // still the past. The derivation drops past lines with the card's own
  // clock; the gated list gets the same rule, same clock — and "today" is
  // the owner's Eastern day (draftTodayISO), not the UTC day: at 7:30 PM ET
  // the UTC clock has rolled to the next day, and a step due today would
  // lose its date and its chip every evening.
  const cardToday = draftTodayISO(generatedAt);
  gated = gated.filter((it) => !it.date || it.date >= cardToday);
  const useModel = gated.length > 0;
  // HOLD 17504 §1: the model's list must not drop the document's own dated
  // lines — merge the derivation's stated-date items into the gated list
  // instead of letting the model answer replace the derivation outright.
  let items = useModel ? mergeStatedDateItems(derived.items, gated) : derived.items;
  // HOLD 17965: Next steps and Timeline restate the same deadline in
  // different words; the sentence split made each restatement its own item.
  // Collapse restatements of the SAME step (same stated date, same content
  // words after the date is stripped) before ordering and numbering, so the
  // chip indexes stay dense. Different steps sharing a date survive.
  items = collapseRestatedSteps(items);

  // Final order + cap, then number the dated items for the .ics chips.
  // orderAndCap keeps the do → expect → watch order with dated-first inside
  // each kind, and reserves room for stated dates before the 7-item ceiling
  // drops anything: undated steps go first, across kinds (HOLD 17504 §1).
  items = orderAndCap(items);
  let n = 0;
  for (const it of items) {
    it.ics_event = it.date ? ++n : null;
  }

  const jobId = typeof ctx.jobId === "string" && ctx.jobId ? ctx.jobId : null;
  const dated = items.some((it) => it.date);
  return {
    v: 1,
    generated_at: generatedAt.toISOString(),
    source: useModel ? "model" : "document",
    source_document: jobId ? documentIdForJob(jobId) : null,
    source_title: typeof ctx.title === "string" && ctx.title ? ctx.title : null,
    calendar_doc: jobId && dated ? followThroughDocIdForJob(jobId) : null,
    items,
  };
}

// ── The follow-through .ics ─────────────────────────────────────────────

/**
 * One small calendar document per approved job: the dated steps as all-day
 * VEVENTs, in card order. Built by calendarDates' own packer, so the export
 * route's format=ics and &event=N paths work unchanged. uidSeed is namespaced
 * per job so the row never collides with a calendar-turn document.
 */
export function buildFollowThroughIcs(
  ft: FollowThrough,
  generatedAt: Date,
  title: string | null,
  uidSeed: string,
): string {
  const events: StatedEvent[] = ft.items
    .filter((it) => typeof it.date === "string" && it.date)
    .map((it) => ({ date: it.date as string, title: it.text, source: it.text }));
  return buildCalendarIcs({
    title: title ? `${title} — next steps` : "BeeZilla next steps",
    events,
    uidSeed: `${uidSeed}${FOLLOW_THROUGH_DOC_SUFFIX}`,
    generatedAt,
  });
}

// ── The light-lane proposal ─────────────────────────────────────────────

const FOLLOW_THROUGH_SYSTEM = [
  "You turn one approved document into the person's next steps.",
  "Reply with ONLY a JSON array — no prose, no code fences.",
  "",
  "The array holds at most 7 objects:",
  '{"text": "<one verb-first line, in the document\'s own words>", "kind": "do" | "expect" | "watch", "date": "<YYYY-MM-DD>"}',
  "",
  'Rules:',
  '- "text": lift the step from the document. Never add a fact, a person, a number or a deadline the document does not contain. One line, verb-first.',
  '- "kind": "do" = something the person does; "expect" = something they wait for; "watch" = a risk. For expect and watch, start "text" with the matching verb ("Expect …", "Watch out for …").',
  '- "date": include ONLY when the document states that exact date for that step, using one of the stated dates listed below. Never compute, guess or shift a date. Omit "date" otherwise.',
  "- Order: what the person does first, then what they expect, then what to watch.",
  "- If the document has no actionable steps, reply with an empty array.",
].join("\n");

export interface ProposeOptions {
  approvedText: string;
  title: string | null;
  /** The light-lane call, injected so tests never touch the network. */
  callChat: (
    messages: Array<{ role: string; content: string }>,
    opts?: Record<string, unknown>,
  ) => Promise<string>;
}

/** Parse the model's answer into candidate steps. null = unusable (the
 *  caller falls back to the derivation — a failed call is never an error). */
export function parseFollowThroughProposals(raw: string): Array<{ text: string; kind: string; date?: string }> | null {
  let s = String(raw ?? "").trim();
  if (!s) return null;
  s = s.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  const start = s.indexOf("[");
  const end = s.lastIndexOf("]");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(s.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out: Array<{ text: string; kind: string; date?: string }> = [];
  for (const p of parsed) {
    if (!p || typeof p !== "object") continue;
    const text = (p as { text?: unknown }).text;
    const kind = (p as { kind?: unknown }).kind;
    if (typeof text !== "string" || typeof kind !== "string") continue;
    const date = (p as { date?: unknown }).date;
    out.push({ text, kind, ...(typeof date === "string" ? { date } : {}) });
  }
  return out;
}

/**
 * The ONE structured light-lane call at approval. Any failure — timeout,
 * empty completion, unparseable JSON — returns null and the caller renders
 * the deterministic derivation instead. The document text is truncated for
 * the prompt; the gate re-checks every item against the FULL text.
 */
export async function proposeFollowThroughSteps(opts: ProposeOptions): Promise<Array<{ text: string; kind: string; date?: string }> | null> {
  try {
    const stated = extractStatedDates(opts.approvedText);
    // Room 17942: one dated sentence per stated line, so the model sees the
    // step that states each date instead of a whole timeline paragraph.
    const statedLines = stated.ok && stated.events.length
      ? sentenceSplitEvents(stated.events).map((e) => `${e.date} — "${String(e.source).slice(0, 100)}"`)
      : ["(none — omit every date)"];
    const user = [
      opts.title ? `Work item title: ${opts.title}` : "",
      "Dates the document states (use one of these EXACT values, or omit date):",
      statedLines.join("\n"),
      "",
      "Approved document:",
      opts.approvedText.slice(0, 6000),
    ].filter((l) => l !== "").join("\n");
    const raw = await opts.callChat(
      [
        { role: "system", content: FOLLOW_THROUGH_SYSTEM },
        { role: "user", content: user },
      ],
      { temperature: 0.2, maxTokens: 600 },
    );
    return parseFollowThroughProposals(raw);
  } catch {
    return null;
  }
}

// ── Read side (the prompt block + client validation) ────────────────────

/** Validate a persisted payload's items (defensive: the row is read back by
 *  the prompt builder and by the client after a reload). */
export function followThroughItemsOf(ft: unknown): FollowThroughItem[] {
  if (!ft || typeof ft !== "object") return [];
  const items = (ft as { items?: unknown }).items;
  if (!Array.isArray(items)) return [];
  const out: FollowThroughItem[] = [];
  for (const it of items) {
    if (!it || typeof it !== "object") continue;
    const text = (it as { text?: unknown }).text;
    const kind = (it as { kind?: unknown }).kind;
    if (typeof text !== "string" || !text.trim()) continue;
    if (typeof kind !== "string" || !KINDS.includes(kind as FollowThroughKind)) continue;
    const date = (it as { date?: unknown }).date;
    out.push({
      text: String(text),
      kind: kind as FollowThroughKind,
      date: typeof date === "string" && DATE_RE.test(date) ? date : null,
      inferred_date: Boolean((it as { inferred_date?: unknown }).inferred_date),
      inferred: Boolean((it as { inferred?: unknown }).inferred),
      ics_event: Number.isInteger((it as { ics_event?: unknown }).ics_event)
        ? Number((it as { ics_event?: unknown }).ics_event)
        : null,
    });
  }
  return out;
}

/**
 * The job-context prompt lines (server.ts): the persisted card is READ INTO
 * the prompt block so "what do I do next?" is answered from the person's own
 * approved steps — never invented. Read-only: nothing here writes.
 */
export function followThroughPromptLines(ft: unknown): string {
  const items = followThroughItemsOf(ft).filter((it) => !it.inferred_date);
  if (!items.length) return "";
  const lines = items.map((it) => {
    const date = it.date ? ` (by ${it.date})` : "";
    const label = it.inferred ? " (inferred)" : "";
    return `- ${it.text}${date}${label}`;
  });
  return (
    "\n\nThe person's approved next steps are on file for this job — derived when they approved the document, read-only. " +
    "If they ask what to do next, answer from this list only; never invent steps, dates or deadlines beyond it:\n" +
    lines.join("\n")
  );
}
