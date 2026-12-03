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
 */
function lineItemAmounts(draft: string): number[] {
  const out: number[] = [];
  for (const line of draft.split(/\n/)) {
    if (!ROW_START_RE.test(line)) continue;
    if (TOTAL_LINE_RE.test(line)) continue;
    const amounts = moneyValues(line);
    if (amounts.length) out.push(amounts[amounts.length - 1]);
  }
  return out;
}

/** The draft's stated total, if it names one ("Total: £12,000"). */
function statedTotal(draft: string): number | null {
  let found: number | null = null;
  for (const line of draft.split(/\n/)) {
    if (!TOTAL_LINE_RE.test(line)) continue;
    const amounts = moneyValues(line);
    if (amounts.length) found = amounts[amounts.length - 1];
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

function lineItemsTotalCheck(draft: string, _ownerText: string): ProposalCheck {
  const items = lineItemAmounts(draft);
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
  const total = statedTotal(draft);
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

/** Split a scope/exclusion list into subjects ("a, b and c", "1. a 2. b" → subjects). */
function subjectPhrases(text: string): string[] {
  return text
    .split(/[;,]|\band\b|(?:^|\s)\d+[.)]\s+/i)
    .map(itemKey)
    .filter((x) => x.length >= 3);
}

/**
 * The draft's lines. A proposal lists scope as bullets, as numbered items inline
 * ("1. A. 2. B.") and as prose ("… includes A and B"); all three are read here.
 */
function scopeUnits(draft: string): string[] {
  const out: string[] = [];
  for (const raw of draft.split(/\n/)) {
    const line = raw.replace(/^[#>\s]+/, "").trim();
    if (line) out.push(line);
  }
  return out;
}

function markerHits(unit: string): Array<{ index: number; length: number; kind: "in" | "out" }> {
  const hits: Array<{ index: number; length: number; kind: "in" | "out" }> = [];
  for (const [kind, re] of [["out", EXCLUSION_HEAD_RE], ["in", INCLUSION_HEAD_RE]] as const) {
    const g = new RegExp(re.source, "gi");
    let m: RegExpExecArray | null;
    while ((m = g.exec(unit))) hits.push({ index: m.index, length: m[0].length, kind });
  }
  return hits.sort((a, b) => a.index - b.index);
}

function scopeSections(draft: string): { inScope: string[]; excluded: string[] } {
  const inScope: string[] = [];
  const excluded: string[] = [];
  let mode: "in" | "out" | null = null;
  for (const unit of scopeUnits(draft)) {
    // A bullet is an ITEM, not a sentence that names its own list. A list row
    // that happens to contain "not included" or "excluded" in its wording
    // ("Hardware supply … are not included") must not be swallowed as a marker.
    if (/^(?:[-*•]\s|\d+[.)]\s|\|)/.test(unit)) {
      if (mode) {
        const item = itemKey(unit.replace(/^\d+[.)]\s+/, ""));
        if (item) (mode === "in" ? inScope : excluded).push(item);
      }
      continue;
    }
    const hits = markerHits(unit);
    if (!hits.length) {
      // A short line with no sentence punctuation is a HEADING; it ends the
      // previous list so the next section's bullets are not attributed to it.
      if (unit.length <= 70 && !/[.!?]/.test(unit)) mode = null;
      continue;
    }
    // Each marker owns the text up to the next marker: one line can carry both
    // an in-scope list and an exclusions list.
    for (let i = 0; i < hits.length; i++) {
      const h = hits[i];
      const end = hits[i + 1]?.index ?? unit.length;
      const rest = unit.slice(h.index + h.length, end).replace(/^[^:]*:\s*/, "");
      const items = subjectPhrases(rest);
      if (items.length) (h.kind === "in" ? inScope : excluded).push(...items);
    }
    // A heading ("In scope:", "Explicitly out of scope:") owns the bullets under
    // it. A prose sentence does not — it carries its own items only.
    if (unit.length <= 70 && !/[.!?]/.test(unit)) mode = hits[0].kind;
  }
  return { inScope, excluded };
}

function scopeExclusionsCheck(draft: string, _ownerText: string): ProposalCheck {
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
