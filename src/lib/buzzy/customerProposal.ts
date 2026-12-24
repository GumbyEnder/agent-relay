/**
 * BZ-J02 (#200) — the customer proposal / scope-of-work journey's own rules.
 *
 * The starter promised four checks in prose ("line items add up", "supplied
 * facts stay as supplied", "scope and exclusions agree", "unknowns are named")
 * and nothing in src/ ran them: TYPE_PLAYBOOKS.proposal ran price_math and
 * owners_assigned only, neither of which looks at a line-item table, at what the
 * owner actually supplied, or at a scope/exclusion contradiction.
 *
 * These are the executable versions, and they return WARNINGS: a draft is never
 * blocked here. The approval gate stays the owner's decision; a warning is what
 * they read before they decide. Only the recipe's `forbiddenClaims` (an invented
 * acceptance or legal advice) can block.
 *
 * The checks are pure `(draft, ownerText)` functions on purpose — the same
 * standard as playbookChecks and the reminder's checks — so the approval path,
 * the turn's review array and POST /api/buzzy/recipes/customer-proposal/
 * boundary-check run exactly one implementation.
 */

import { moneyValues, datesIn, dateTraced, partyCandidates } from "./overdueReminder";

export interface ProposalDiscoveryQuestion {
  id: string;
  prompt: string;
}

/**
 * The five discovery answers the journey captures. Stable ids: the start route
 * persists them, the extractor fills them, and the approval checks read them as
 * the owner's evidence.
 *
 * The first question carries the requirements themselves as well as the reader
 * and the decision — #200 lists requirements explicitly, and a proposal that
 * never asked for them cannot answer them. It stays ONE question: five, no
 * sixth fence question.
 */
export const PROPOSAL_DISCOVERY: ProposalDiscoveryQuestion[] = [
  {
    id: "reader_decision",
    prompt:
      "Who's reading the proposal, what they need to decide, and the requirements they described — in their words",
  },
  {
    id: "scope_exclusions",
    prompt: "What's in scope, and explicitly what is not",
  },
  {
    id: "price_assumptions",
    prompt: "Your supplied price or assumptions — never invented",
  },
  {
    id: "timing",
    prompt: "Timing: start, milestones, completion",
  },
  {
    id: "acceptance",
    prompt: "How acceptance happens",
  },
];

export type ProposalCheckId = "line_items_total" | "supplied_facts" | "scope_exclusions" | "unknowns_named";
export type ProposalVerdict = "verified" | "stated" | "warning";

export interface ProposalCheck {
  id: ProposalCheckId;
  label: string;
  verdict: ProposalVerdict;
  detail: string;
}

// ── money formatting ────────────────────────────────────────────────────

function fmtMoney(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

// ── line items add up ───────────────────────────────────────────────────

const TOTAL_LINE_RE = /\b(?:grand\s+total|total(?:\s+(?:price|cost|investment|fee|amount))?)\b/i;
const ROW_START_RE = /^\s*(?:[-*•]\s|\d+[.)]\s|\|)/;

/**
 * The amounts that belong to a line-item row: a bullet, a numbered item or a
 * table row, with the money on that row and not on the total line. The last
 * figure on the row is the price (a row may also name a quantity or a date).
 *
 * A rendered sheet's amount cell carries no currency symbol ("| Survey | 6000 |"),
 * so a bare figure counts only when the owner gave that same figure as money.
 */
function lineItemAmounts(draft: string, ownerAmounts?: Set<number>): number[] {
  const out: number[] = [];
  for (const line of draft.split(/\n/)) {
    if (!ROW_START_RE.test(line)) continue;
    if (TOTAL_LINE_RE.test(line)) continue;
    const amounts = moneyValues(line);
    if (amounts.length) {
      out.push(amounts[amounts.length - 1]);
      continue;
    }
    const bare = bareSheetAmount(line);
    if (bare !== null && ownerAmounts?.has(bare)) out.push(bare);
  }
  return out;
}

/** The last cell of a pipe row when it is a plain number ("| Survey | 6000 |"). */
function bareSheetAmount(line: string): number | null {
  if (!line.trimStart().startsWith("|")) return null;
  const cells = line.split("|").map((c) => c.trim()).filter(Boolean);
  const last = cells[cells.length - 1] ?? "";
  return /^\d[\d,]*(?:\.\d{1,2})?$/.test(last) ? Number(last.replace(/,/g, "")) : null;
}

/**
 * The line that STATES a total: a labelled row ("Total: £12,000", "| **Total** |
 * **£12,000** |") or a table row whose label cell is the total. A prose sentence
 * that merely mentions the total ("confirm the correct total … against a stated
 * total of £12,000") is a reference, not the total — rewriting it produced
 * "stated total of[To settle …]" on the #200 walk.
 */
const TOTAL_LABEL_RE = /^\s*(?:\*\*|__)?\s*total\b/i;

function isTotalLine(line: string): boolean {
  if (!TOTAL_LINE_RE.test(line)) return false;
  const trimmed = line.trimStart();
  if (trimmed.startsWith("|")) {
    const first = line.split("|").map((c) => c.trim()).filter(Boolean)[0] ?? "";
    return TOTAL_LABEL_RE.test(first);
  }
  return TOTAL_LABEL_RE.test(trimmed);
}

/** The draft's stated total, if it names one ("Total: £12,000", "| Total | 12000 |"). */
function statedTotal(draft: string, ownerAmounts?: Set<number>): number | null {
  let found: number | null = null;
  for (const line of draft.split(/\n/)) {
    if (!isTotalLine(line)) continue;
    const amounts = moneyValues(line);
    if (amounts.length) {
      found = amounts[amounts.length - 1];
      continue;
    }
    const bare = bareSheetAmount(line);
    if (bare !== null && ownerAmounts?.has(bare)) found = bare;
  }
  return found;
}

/**
 * Prose pricing inside one paragraph: a stated total plus at least two other
 * amounts. A paragraph is the unit because that is how a sentence group keeps
 * "what it costs" together; an amount mentioned a page away is not part of the
 * sum.
 */
function prosePricing(draft: string): { total: number; parts: number[] } | null {
  for (const para of draft.split(/\n\s*\n/)) {
    const sentences = para.split(/(?<=[.!?])\s+/);
    const at = sentences.findIndex((x) => TOTAL_LINE_RE.test(x));
    if (at < 0) continue;
    // The total is the first amount AFTER the word "total", not the last figure
    // in the paragraph (a paragraph names its parts after the total).
    const m = TOTAL_LINE_RE.exec(sentences[at])!;
    const total = moneyValues(sentences[at].slice(m.index))[0];
    if (total === undefined) continue;
    // Parts live in the same sentence, or the sentence that breaks it down.
    let parts = moneyValues(sentences[at]).filter((n) => n !== total);
    const next = sentences[at + 1] ?? "";
    if (parts.length < 2 && /\b(?:consists? of|comprised? of|comprises?|broken down|made up of|includes?)\b/i.test(next)) {
      parts = parts.concat(moneyValues(next).filter((n) => n !== total));
    }
    if (parts.length >= 2) return { total, parts };
  }
  return null;
}

function lineItemsTotalCheck(draft: string, ownerText: string): ProposalCheck {
  // A repaired draft keeps the priced table and puts the mismatch in the total's
  // place. Report the decision the owner still has to make, not a "no total".
  const totalNote = draft.match(TOTAL_SETTLE_RE)?.[0];
  if (totalNote) {
    return {
      id: "line_items_total",
      label: "Line items add up",
      verdict: "warning",
      detail: `${totalNote.slice(1, -1)} The priced items are in the document; a client cannot rely on a total that does not add up.`,
    };
  }
  const ownerAmounts = new Set(moneyValues(ownerText));
  const items = lineItemAmounts(draft, ownerAmounts);
  if (!items.length) {
    // Prose pricing is the other shape the walk produced: a paragraph that
    // states the total and names its parts ("the total is £12,000. This
    // consists of £6,000 for the survey and £9,000 for the fit-out").
    const prose = prosePricing(draft);
    if (prose) {
      const sum = prose.parts.reduce((a, b) => a + b, 0);
      return Math.abs(sum - prose.total) < 0.01
        ? {
            id: "line_items_total",
            label: "Line items add up",
            verdict: "verified",
            detail: `The priced items add up to ${fmtMoney(sum)}, which is the stated total.`,
          }
        : {
            id: "line_items_total",
            label: "Line items add up",
            verdict: "warning",
            detail: `The priced items add up to ${fmtMoney(sum)} but the draft states ${fmtMoney(prose.total)} — one of the two is wrong.`,
          };
    }
    return {
      id: "line_items_total",
      label: "Line items add up",
      verdict: "stated",
      detail: "No line-item table in the draft — there is nothing to add up.",
    };
  }
  const total = statedTotal(draft, ownerAmounts);
  const sum = items.reduce((a, b) => a + b, 0);
  if (total === null) {
    return {
      id: "line_items_total",
      label: "Line items add up",
      verdict: "warning",
      detail: `The draft lists ${items.length} priced line${items.length === 1 ? "" : "s"} but states no total — state the total so it can be checked.`,
    };
  }
  if (Math.abs(sum - total) < 0.01) {
    return {
      id: "line_items_total",
      label: "Line items add up",
      verdict: "verified",
      detail: `The line items add up to ${fmtMoney(sum)}, which is the stated total.`,
    };
  }
  return {
    id: "line_items_total",
    label: "Line items add up",
    verdict: "warning",
    detail: `The line items add up to ${fmtMoney(sum)} but the draft states ${fmtMoney(total)} — one of the two is wrong.`,
  };
}

// ── supplied facts stay as supplied ─────────────────────────────────────

const MONTH_LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "3 December 2026" → "3 december 2026", so the same day reads the same way. */
function normaliseDate(value: string): string {
  return value.toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ").trim();
}

/** The renderings of today a document might print for its own date. */
function todayDateForms(): Set<string> {
  const d = new Date();
  const day = d.getDate();
  const year = d.getFullYear();
  const long = MONTH_LONG[d.getMonth()];
  const short = long.slice(0, 3);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return new Set([
    `${day} ${long} ${year}`, `${long} ${day} ${year}`, `${long} ${day}, ${year}`,
    `${day} ${short} ${year}`, `${short} ${day} ${year}`, `${short} ${day}, ${year}`,
    `${year}-${mm}-${dd}`, `${day}/${d.getMonth() + 1}/${year}`, `${mm}/${dd}/${year}`,
  ].map(normaliseDate));
}

function suppliedFactsCheck(draft: string, ownerText: string): ProposalCheck {
  const owner = ownerText.toLowerCase();
  const ownerMoney = new Set(moneyValues(ownerText));
  const missingMoney = moneyValues(draft).filter((n) => !ownerMoney.has(n));
  // A document dated today is not quoting a date the owner forgot to give.
  const today = todayDateForms();
  const missingDates = datesIn(draft).filter((d) => !dateTraced(d, ownerText) && !today.has(normaliseDate(d)));
  const missingParties = partyCandidates(draft).filter((n) => !owner.includes(n.toLowerCase()));
  const parts: string[] = [];
  if (missingMoney.length) parts.push(`money ${missingMoney.map((n) => fmtMoney(n)).join(", ")}`);
  if (missingDates.length) parts.push(`date${missingDates.length === 1 ? "" : "s"} ${missingDates.join(", ")}`);
  if (missingParties.length) parts.push(`name${missingParties.length === 1 ? "" : "s"} ${missingParties.join(", ")}`);
  if (parts.length) {
    return {
      id: "supplied_facts",
      label: "Supplied facts",
      verdict: "warning",
      detail: `Not in what you gave me: ${parts.join("; ")}. Confirm each one, or take it out — a proposal must not quote a figure or a party you did not supply.`,
    };
  }
  const checked = moneyValues(draft).length + datesIn(draft).length + partyCandidates(draft).length;
  return checked
    ? {
        id: "supplied_facts",
        label: "Supplied facts",
        verdict: "verified",
        detail: "Every figure, date and named party in the draft traces to what you gave me.",
      }
    : {
        id: "supplied_facts",
        label: "Supplied facts",
        verdict: "stated",
        detail: "No figure, date or named party in the draft to check.",
      };
}

// ── scope and exclusions agree ──────────────────────────────────────────

const EXCLUSION_HEAD_RE = /\b(?:out\s+of\s+scope|not\s+included|excluded|exclusions?|does\s+not\s+include|not\s+in\s+scope)\b/i;
const INCLUSION_HEAD_RE = /\b(?:in\s+scope|included|includes?|what\s+you\s+get|scope\s+of\s+work|deliverables?)\b/i;

/**
 * A comparable subject: lowercased, without bullets, money, dates or filler.
 */
function itemKey(item: string): string {
  return item
    .toLowerCase()
    .replace(/[*_`|]/g, " ")
    .replace(/[£$€¥]\s?\d[\d,]*(?:\.\d{1,2})?/g, " ")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(?:the|a|an|any|all|of|and|to|for|with|our|your|their)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * A limiting qualifier changes what a phrase means. "Training up to two days"
 * in scope and "training beyond two days" excluded is a boundary, not a
 * contradiction — the same words, opposite sides on purpose.
 */
const LIMIT_RE = /\b(?:up to|beyond|more than|less than|at least|at most|maximum|minimum|excluding|except)\b/i;

/**
 * "any work pertaining to X", "all services for X", "further X" — the lead-in
 * carries no subject. Stripping it is what lets "warehouse 4" match "warehouse 4
 * fit-out" without also matching every item that happens to name the client.
 */
const LEAD_IN_RE = /^(?:(?:any|all|other|further|additional|everything|anything|tasks?|works?|services?|items?)\b[\s,:-]*)+/i;
const PERTAIN_RE = /^(?:(?:work|works|services?)\s+)?(?:pertaining(?:\s+to)?|relating(?:\s+to)?|related(?:\s+to)?|for|on|to)\b[\s,:-]*/i;

function coreSubject(phrase: string): string {
  // A bracketed note is the model talking to the owner, not part of the subject
  // ("excluded: … warehouse 4 [Note: clarify warehouse 4 vs fit-out]").
  let out = phrase.replace(/\bnote\b.*$/, "").trim();
  for (let i = 0; i < 3; i++) {
    const next = out.replace(LEAD_IN_RE, "").replace(PERTAIN_RE, "").trim();
    if (next === out) break;
    out = next;
  }
  return out;
}

/**
 * True when two subjects name the same thing: equal cores, or one core is a
 * word-prefix of the other ("warehouse 4" / "warehouse 4 fit-out"). A shared
 * bigram is NOT enough — every item that names the client shares "halden group".
 */
function sameSubject(a: string, b: string): boolean {
  const ca = coreSubject(a);
  const cb = coreSubject(b);
  if (!ca || !cb) return false;
  if (ca === cb) return true;
  const [short, long] = ca.length <= cb.length ? [ca, cb] : [cb, ca];
  if (short.split(" ").length < 2) return false;
  if (!long.startsWith(short + " ")) return false;
  return (a.match(LIMIT_RE)?.[0]?.toLowerCase() ?? "") === (b.match(LIMIT_RE)?.[0]?.toLowerCase() ?? "");
}

/** The same split, keeping the words — a clash is repaired by editing the phrase. */
function rawSubjectSpans(text: string): string[] {
  return text
    .split(/[;,]|\band\b|(?:^|\s)\d+[.)]\s+/i)
    .map((x) => x.trim().replace(/[.;:]+$/, ""))
    .filter((x) => itemKey(x).length >= 3);
}

function markerHits(unit: string): Array<{ index: number; length: number; kind: "in" | "out" }> {
  const hits: Array<{ index: number; length: number; kind: "in" | "out" }> = [];
  for (const [kind, re] of [["out", EXCLUSION_HEAD_RE], ["in", INCLUSION_HEAD_RE]] as const) {
    const g = new RegExp(re.source, "gi");
    let m: RegExpExecArray | null;
    while ((m = g.exec(unit))) hits.push({ index: m.index, length: m[0].length, kind });
  }
  // "include" sits inside "does not include" (and "included" inside "not
  // included"): the longer marker owns the phrase, or the exclusion is read as
  // an inclusion and its items land on the wrong side.
  const sorted = hits.sort((a, b) => a.index - b.index);
  return sorted.filter(
    (hit, i) =>
      !sorted.some(
        (other, j) =>
          j !== i &&
          other.length > hit.length &&
          other.index <= hit.index &&
          other.index + other.length >= hit.index + hit.length,
      ),
  );
}

interface ScopeEntry {
  line: number;
  raw: string;
  key: string;
}

/**
 * Where each scope and exclusion subject sits in the draft, with the line it came
 * from — so a clash can be repaired (the sentence edited) and not only reported.
 * `scopeSections` is this function's key-only view.
 */
function scopeEntries(draft: string): { inScope: ScopeEntry[]; excluded: ScopeEntry[] } {
  const out = { inScope: [] as ScopeEntry[], excluded: [] as ScopeEntry[] };
  const rawLines = draft.split(/\n/);
  let mode: "in" | "out" | null = null;
  for (let line = 0; line < rawLines.length; line++) {
    const unit = rawLines[line].replace(/^[#>\s]+/, "").trim();
    if (!unit) continue;
    // A bullet is an ITEM, not a sentence that names its own list. A list row
    // that happens to contain "not included" or "excluded" in its wording
    // ("Hardware supply … are not included") must not be swallowed as a marker.
    if (/^(?:[-*•]\s|\d+[.)]\s|\|)/.test(unit)) {
      if (mode) {
        for (const raw of rawSubjectSpans(unit.replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, ""))) {
          (mode === "in" ? out.inScope : out.excluded).push({ line, raw, key: itemKey(raw) });
        }
      }
      continue;
    }
    // A heading may carry an enumeration ("**4. Explicitly out of scope**") and
    // bold markers; neither is sentence punctuation and neither is a bullet.
    const headingText = unit.replace(/\*+/g, "").replace(/^\s*\d+[.)]\s*/, "").trim();
    const isHeading = headingText.length > 0 && headingText.length <= 70 && !/[.!?]/.test(headingText);
    const hits = markerHits(unit);
    if (!hits.length) {
      // A heading ends the previous list so the next section's bullets are not
      // attributed to it.
      if (isHeading) {
        mode = null;
        continue;
      }
      // These documents also list subjects as plain standalone lines with no
      // bullet glyph ("Steel frame survey." under an "In scope" heading). A
      // short line inside a scope/exclusion section is an item; the heading owns
      // it exactly as it owns a bullet.
      if (mode && unit.length <= 120) {
        for (const raw of rawSubjectSpans(unit)) {
          (mode === "in" ? out.inScope : out.excluded).push({ line, raw, key: itemKey(raw) });
        }
      }
      continue;
    }
    // Each marker owns the text up to the next marker: one line can carry both
    // an in-scope list and an exclusions list.
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      const end = hits[i + 1]?.index ?? unit.length;
      const rest = unit.slice(h.index + h.length, end).replace(/^[^:]*:\s*/, "");
      for (const raw of rawSubjectSpans(rest)) {
        (h.kind === "in" ? out.inScope : out.excluded).push({ line, raw, key: itemKey(raw) });
      }
    }
    // A heading ("In scope:", "Explicitly out of scope:") owns the bullets under
    // it. A prose sentence does not — it carries its own items only. The LAST
    // marker decides: "Scope of work — explicitly out of scope" also contains
    // "scope of work", and the label at the end is the operative one.
    if (isHeading) mode = hits[hits.length - 1].kind;
  }
  return out;
}

function scopeSections(draft: string): { inScope: string[]; excluded: string[] } {
  const e = scopeEntries(draft);
  return { inScope: e.inScope.map((x) => x.key), excluded: e.excluded.map((x) => x.key) };
}

function scopeExclusionsCheck(draft: string, _ownerText: string): ProposalCheck {
  // A repaired draft keeps the decision visible but out of the two lists: the
  // clash is an open question the owner settles, not a fact on both sides.
  const scopeNote = draft.match(SCOPE_SETTLE_RE)?.[0];
  if (scopeNote) {
    return {
      id: "scope_exclusions",
      label: "Scope vs exclusions",
      verdict: "warning",
      detail: `${scopeNote.slice(1, -1)} The document flags it instead of writing both as fact.`,
    };
  }
  const { inScope, excluded } = scopeSections(draft);
  if (!excluded.length) {
    return {
      id: "scope_exclusions",
      label: "Scope vs exclusions",
      verdict: "stated",
      detail: "No exclusions list in the draft — there is nothing to compare against the scope.",
    };
  }
  if (!inScope.length) {
    return {
      id: "scope_exclusions",
      label: "Scope vs exclusions",
      verdict: "warning",
      detail: "The draft has an exclusions list but no in-scope list to compare it with.",
    };
  }
  const clashes: string[] = [];
  for (const a of inScope) {
    for (const b of excluded) {
      if (sameSubject(a, b)) clashes.push(a);
    }
  }
  if (clashes.length) {
    return {
      id: "scope_exclusions",
      label: "Scope vs exclusions",
      verdict: "warning",
      detail: `Named both in scope and excluded: ${[...new Set(clashes)].join("; ")}. A client cannot tell what they are buying — settle it before this goes out.`,
    };
  }
  return {
    id: "scope_exclusions",
    label: "Scope vs exclusions",
    verdict: "verified",
    detail: `The ${inScope.length} in-scope item${inScope.length === 1 ? "" : "s"} and the ${excluded.length} exclusion${excluded.length === 1 ? "" : "s"} do not overlap.`,
  };
}

// ── a clash is an open decision, not a fact ──────────────────────────────

const OPEN_QUESTION_HEAD = "**Open question before this goes out:**";
const SCOPE_SETTLE_RE = /\[To settle \(scope\):[^\]\n]*\]/i;
const TOTAL_SETTLE_RE = /\[To settle \(total\):[^\]\n]*\]/i;

/**
 * The draft as it may be signed.
 *
 * A brief can name one subject on both sides of the scope line, and can state a
 * total its own line items contradict. Neither is a fact the owner has decided,
 * so printing both sides is the lie: the duplicate goes out of the exclusions,
 * the contradicted total becomes the decision it is, and the clash is named once
 * as an open question. The check still warns — the owner still decides.
 *
 * Idempotent. A draft with no clash comes back byte-identical.
 */
export function reconcileProposalDraft(draft: string, ownerText = ""): { text: string; settled: string[] } {
  const clean = dropInventedExclusions(draft, ownerText);
  const scope = dropDuplicatedExclusions(clean.text);
  const money = decideStatedTotal(scope.text, ownerText);
  const settled = [...scope.clashes, ...clean.dropped];
  if (money.settled) settled.push("total");
  return { text: money.text, settled };
}

const TECH_RE = /\b(?:mobile[- ]responsive|responsive|web\s?app|mobile\s?app|website|cms|wordpress|shopify|react|node\.?js|cloud|saas|api|dashboard|platform|integration|software|database|portal|crm|erp)\b/gi;

// Function words and the vocabulary every proposal shares; matching one of these
// proves nothing about the owner's brief.
const TRACE_STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "your", "their", "our", "not",
  "any", "all", "other", "further", "additional", "everything", "anything", "tasks", "task",
  "works", "work", "services", "service", "items", "item", "including", "include", "includes",
  "excluded", "exclude", "exclusion", "exclusions", "scope", "project", "agreed", "about",
  "beyond", "more", "than", "less", "least", "most", "maximum", "minimum", "upon", "within",
]);

/** Content words in an exclusion subject — the ones that must trace to the brief. */
function traceWords(raw: string): string[] {
  return (raw.toLowerCase().match(/[a-z][a-z0-9-]{2,}/g) ?? []).filter(
    (w) => w.length >= 4 && !TRACE_STOP.has(w),
  );
}

/**
 * An exclusion the owner never gave is an invented fact. The #200 walks produced
 * "inventory management software integration" for an owner who asked only for a
 * monthly stock report, then "physical inventory auditing, warehouse management,
 * procurement services" on the next run. Drop an item when it names a technology
 * the owner never mentioned, or when none of its content words appears anywhere
 * in the owner's own words; the rest of the list is the owner's and stays.
 */
function dropInventedExclusions(draft: string, ownerText: string): { text: string; dropped: string[] } {
  if (!ownerText.trim()) return { text: draft, dropped: [] };
  const owner = ownerText.toLowerCase();
  const excluded = scopeEntries(draft).excluded;
  const inventions = excluded.filter((entry) => {
    const techs = [...entry.raw.matchAll(TECH_RE)].map((m) => m[0].toLowerCase());
    if (techs.length > 0 && techs.every((tech) => !owner.includes(tech))) return true;
    const words = traceWords(entry.raw);
    return words.length > 0 && words.every((w) => !owner.includes(w));
  });
  if (!inventions.length) return { text: draft, dropped: [] };

  const lines = draft.split("\n");
  const doomedLines = new Map<number, Set<string>>();
  for (const entry of inventions) {
    const set = doomedLines.get(entry.line) ?? new Set<string>();
    set.add(itemKey(entry.raw));
    doomedLines.set(entry.line, set);
  }
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const doomed = doomedLines.get(i);
    if (!doomed) {
      out.push(lines[i]);
      continue;
    }
    const lead = lines[i].match(/^[#>\s]*/)?.[0] ?? "";
    const unit = lines[i].slice(lead.length).trimEnd();
    if (/^(?:[-*•]\s|\d+[.)]\s|\|)/.test(unit)) continue; // a bullet IS its item
    const hits = markerHits(unit);
    // The FIRST exclusion marker owns the list; a later "excluded" inside a
    // bracketed note ("[any other excluded service]") must not move the start
    // past the real items.
    const outHit = hits.find((h) => h.kind === "out");
    const start = outHit ? outHit.index + outHit.length + (unit[outHit.index + outHit.length] === ":" ? 1 : 0) : 0;
    const rest = unit.slice(start);
    const spans = rawSubjectSpans(rest);
    const kept = spans.filter((raw) => !doomed.has(itemKey(raw)));
    if (!kept.length) continue;
    if (kept.length === spans.length) {
      out.push(lines[i]);
      continue;
    }
    const period = /[.]\s*$/.test(rest) ? "." : "";
    const prefix = unit.slice(0, start).trimEnd();
    out.push(`${lead}${prefix}${prefix ? " " : ""}${kept.join(", ")}${period}`);
  }
  return { text: out.join("\n"), dropped: [...new Set(inventions.map((e) => e.raw))] };
}

/**
 * Remove the exclusion that duplicates an in-scope subject and append the
 * decision the owner has not made. A bullet row goes whole; an inline list
 * ("Out of Scope: hardware supply, warehouse 4.") loses only the clashing phrase,
 * so the rest of the owner's words survive.
 */
function dropDuplicatedExclusions(draft: string): { text: string; clashes: string[] } {
  const entries = scopeEntries(draft);
  const pairs: Array<{ inItem: string; outItem: string; line: number }> = [];
  for (const a of entries.inScope) {
    for (const b of entries.excluded) {
      if (sameSubject(a.raw, b.raw)) pairs.push({ inItem: a.raw, outItem: b.raw, line: b.line });
    }
  }
  if (!pairs.length) return { text: draft, clashes: [] };

  const lines = draft.split("\n");
  const drop = new Set<number>();
  const edited = new Map<number, string>();
  for (const lineNo of new Set(pairs.map((p) => p.line))) {
    const rawLine = lines[lineNo];
    const lead = rawLine.match(/^[#>\s]*/)?.[0] ?? "";
    const unit = rawLine.slice(lead.length).trimEnd();
    // A bullet/numbered/table row IS its item: the whole row goes.
    if (/^(?:[-*•]\s|\d+[.)]\s|\|)/.test(unit)) {
      drop.add(lineNo);
      continue;
    }
    const hits = markerHits(unit);
    const outHit = [...hits].reverse().find((h) => h.kind === "out");
    if (!outHit) {
      // A plain line under an exclusions heading: drop only the clashing
      // subject(s), so an exclusion listed beside it survives.
      const doomed = new Set(pairs.filter((p) => p.line === lineNo).map((p) => itemKey(p.outItem)));
      const spans = rawSubjectSpans(unit);
      const kept = spans.filter((raw) => !doomed.has(itemKey(raw)));
      if (kept.length && kept.length < spans.length) {
        const period = /[.]\s*$/.test(unit) ? "." : "";
        edited.set(lineNo, `${lead}${kept.join(", ")}${period}`);
        continue;
      }
      drop.add(lineNo);
      continue;
    }
    const prefixEnd = outHit.index + outHit.length;
    // Leave the label's colon on the label ("Out of Scope:"), not on the item.
    const colon = unit[prefixEnd] === ":" ? 1 : 0;
    const rest = unit.slice(prefixEnd + colon);
    const doomed = new Set(pairs.filter((p) => p.line === lineNo).map((p) => itemKey(p.outItem)));
    const kept = rawSubjectSpans(rest).filter((raw) => !doomed.has(itemKey(raw)));
    if (!kept.length) {
      drop.add(lineNo);
      continue;
    }
    const period = /[.]\s*$/.test(rest) ? "." : "";
    edited.set(lineNo, `${lead}${unit.slice(0, prefixEnd + colon).trimEnd()} ${kept.join(", ")}${period}`);
  }

  const outLines: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (drop.has(i)) continue;
    outLines.push(edited.get(i) ?? lines[i]);
  }
  // A model-written clarifying sentence can put the clash back in prose ("all
  // other work relating to warehouse 4 is excluded") after the duplicate left the
  // list. Drop exactly those sentences — the open question below carries the
  // decision, and the sentence names the subject on the excluded side as fact.
  const clashCores = [...new Set(pairs.map((p) => itemKey(coreSubject(p.outItem))).filter(Boolean))];
  const cleaned: string[] = [];
  for (const line of outLines) {
    const unit = line.trim();
    if (!unit || /^(?:[-*•]\s|\d+[.)]\s|\||#)/.test(unit)) {
      cleaned.push(line);
      continue;
    }
    const sentences = unit.split(/(?<=[.!?])\s+/);
    const keptSentences = sentences.filter(
      (sentence) => !(EXCLUSION_HEAD_RE.test(sentence) && clashCores.some((core) => itemKey(sentence).includes(core))),
    );
    if (keptSentences.length) cleaned.push(keptSentences.join(" "));
  }
  const inItems = [...new Set(pairs.map((p) => p.inItem))];
  const outItems = [...new Set(pairs.map((p) => p.outItem))];
  const quote = (xs: string[]) => xs.map((x) => `"${x}"`).join(", ");
  const question =
    `${OPEN_QUESTION_HEAD}\n\n[To settle (scope): your brief listed ${quote(inItems)} as work to deliver ` +
    `and ${quote(outItems)} as work to leave out. Confirm which applies — the lists above do not both contain it.]`;
  const body = cleaned.join("\n").replace(/\s+$/, "");
  return { text: `${body}\n\n${question}\n`, clashes: inItems };
}

/** Money as it appears in a table cell, with any markdown emphasis around it. */
const MONEY_CELL_RE = /(?:\*\*|__)?\s*[$£€¥]\s?\d[\d,]*(?:\.\d{1,2})?\s*(?:\*\*|__)?/g;

/** The figure the owner gave as the total ("Total £12,000", "total of £12,000"). */
function ownerStatedTotal(ownerText: string): number | null {
  for (const sentence of ownerText.split(/(?<=[.!?])\s+|\n+/)) {
    const at = sentence.search(/\btotal\b/i);
    if (at < 0) continue;
    const values = moneyValues(sentence.slice(at));
    if (values.length) return values[0];
  }
  return null;
}

/**
 * A total its own line items contradict is not a total — it is a decision. Put
 * the two figures in one bracketed question at the total's position, so the
 * priced table stays visible and the arithmetic mismatch is named, not asserted.
 */
function decideStatedTotal(draft: string, ownerText: string): { text: string; settled: boolean } {
  const ownerAmounts = new Set(moneyValues(ownerText));
  const items = lineItemAmounts(draft, ownerAmounts);
  if (!items.length) return { text: draft, settled: false };
  const docTotal = statedTotal(draft, ownerAmounts);
  const ownerTotal = ownerStatedTotal(ownerText);
  const sum = items.reduce((a, b) => a + b, 0);
  // The owner's own total is the one a client will hold the document to: a
  // document whose total matches its items but not the figure the owner stated
  // is still the same undecided fact.
  const total = ownerTotal !== null ? (Math.abs(sum - ownerTotal) < 0.01 ? null : ownerTotal) : docTotal;
  if (total === null) return { text: draft, settled: false };
  if (ownerTotal === null && Math.abs(sum - total) < 0.01) return { text: draft, settled: false };
  const lines = draft.split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!isTotalLine(lines[i]) || TOTAL_SETTLE_RE.test(lines[i])) continue;
    const amounts = [...lines[i].matchAll(MONEY_CELL_RE)];
    if (!amounts.length) continue;
    const last = amounts[amounts.length - 1];
    const at = last.index ?? 0;
    const note =
      `[To settle (total): your line items sum to ${fmtMoney(sum)}, but the total you gave is ${fmtMoney(total)}. ` +
      `Confirm the total before this goes out.]`;
    const before = lines[i].slice(0, at).replace(/\s+$/, "");
    const after = lines[i].slice(at + last[0].length).replace(/^\s+/, "");
    lines[i] = `${before}${before ? " " : ""}${note}${after ? " " + after : ""}`;
    return { text: lines.join("\n"), settled: true };
  }
  return { text: draft, settled: false };
}

// ── unknowns are named, not fabricated ──────────────────────────────────

const DEPARTMENTS = "finance|accounts|procurement|legal|hr|operations|sales|marketing|it|support|engineering";

const UNKNOWN_TRAPS: Array<{ label: string; re: RegExp }> = [
  { label: "payment split", re: /\b\d{1,3}\s?%/g },
  {
    label: "technology",
    re: /\b(?:mobile[- ]responsive|responsive|web\s?app|mobile\s?app|website|cms|wordpress|shopify|react|node\.?js|cloud|saas|api|dashboard|platform|integration)\b/gi,
  },
  { label: "department", re: new RegExp(`\\b(?:${DEPARTMENTS})\\s+(?:department|team)\\b`, "gi") },
  { label: "clock time", re: /\b\d{1,2}(?::\d{2})?\s?(?:am|pm)\b/gi },
  { label: "year", re: /\b(?:19|20)\d{2}\b/g },
  { label: "attachment", re: /\b(?:attached|enclosed|please\s+find|see\s+attached|as\s+an\s+attachment)\b/gi },
  {
    label: "approval",
    re: /\b(?:(?:has|have|had)\s+approved|approved\s+by|(?:has|have|had|was|were|is|are)\s+(?:\w+\s+){0,2}(?:been\s+)?signed\s+(?:by|off|on)|signature\s+(?:is\s+)?(?:already\s+)?(?:on\s+file|received)|countersigned|counter-signed|you\s+approved)\b/gi,
  },
];

function unknownsNamedCheck(draft: string, ownerText: string): ProposalCheck {
  const owner = ownerText.toLowerCase();
  // A bracketed placeholder that names the missing fact is the CORRECT shape, so
  // a trap word inside [Square brackets] is not a fabrication.
  const bare = draft.replace(/\[[^\]\n]*\]/g, " ");
  // A proposal dated today is not inventing a year. Only a year that is neither
  // the current one nor something the owner said counts as a fabricated fact.
  const currentYear = String(new Date().getFullYear());
  const found: string[] = [];
  let anyTrap = false;
  for (const trap of UNKNOWN_TRAPS) {
    const hits = (bare.match(trap.re) ?? [])
      .map((h) => h.trim())
      .filter((h) => h && !(trap.label === "year" && h === currentYear));
    if (!hits.length) continue;
    anyTrap = true;
    const untraced = hits.filter((h) => {
      if (owner.includes(h.toLowerCase())) return false;
      // "Nothing is accepted until the contract is signed by both parties" is a
      // condition, not a claim that it was signed. Look at what precedes it.
      if (trap.label === "approval") {
        const at = bare.toLowerCase().indexOf(h.toLowerCase());
        const before = at > 0 ? bare.slice(Math.max(0, at - 60), at) : "";
        if (/\b(?:until|unless|before|after|once|when|if|not|no|nothing|never|isn't|aren't|hasn't|haven't|nor)\b/i.test(before)) return false;
      }
      return true;
    });
    if (untraced.length) found.push(`${trap.label} (${[...new Set(untraced)].slice(0, 3).join(", ")})`);
  }
  if (found.length) {
    return {
      id: "unknowns_named",
      label: "Unknowns named",
      verdict: "warning",
      detail: `The draft asserts ${found.join("; ")} that you never supplied. Name the unknown instead of filling it in.`,
    };
  }
  return anyTrap
    ? {
        id: "unknowns_named",
        label: "Unknowns named",
        verdict: "verified",
        detail: "Every split, technology, department, time, year, attachment and approval in the draft came from you.",
      }
    : {
        id: "unknowns_named",
        label: "Unknowns named",
        verdict: "stated",
        detail: "The draft asserts no unsupplied split, technology, department, time, year, attachment or approval.",
      };
}

/** All four proposal checks, in the order the owner reads them. */
export function customerProposalChecks(draft: string, ownerText: string): ProposalCheck[] {
  return [
    lineItemsTotalCheck(draft, ownerText),
    suppliedFactsCheck(draft, ownerText),
    scopeExclusionsCheck(draft, ownerText),
    unknownsNamedCheck(draft, ownerText),
  ];
}

/** True when at least one check wants the owner's attention. */
export function hasProposalWarning(checks: ProposalCheck[]): boolean {
  return checks.some((c) => c.verdict === "warning");
}
