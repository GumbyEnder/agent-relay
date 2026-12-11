/**
 * BZ-J01 (#199) — the overdue-payment reminder's own discovery and checks.
 *
 * The starter/recipe promised three checks in prose ("amount and date accuracy",
 * "parties named correctly", "no invented penalty, late fee, or promise") and
 * nothing in src/ ran them. These are the executable versions, and they return
 * WARNINGS: a draft is never blocked here. The approval gate stays the owner's
 * decision; a warning is what they read before they decide.
 *
 * The checks are pure `(draft, ownerText)` functions on purpose — the same
 * standard as playbookChecks — so the approval path and
 * POST /api/buzzy/recipes/overdue-reminder/boundary-check run exactly one
 * implementation.
 */

import { ownerWordsFromJobData } from "./ownerWords";

export interface ReminderDiscoveryQuestion {
  id: string;
  prompt: string;
}

/**
 * The five discovery answers the starter captures. The invoice playbook's own
 * extra questions (tax, due date, late fee) are NOT this interview: `late_fee`
 * is the invented-penalty trap, so it never reaches the reminder journey.
 */
export const OVERDUE_REMINDER_DISCOVERY: ReminderDiscoveryQuestion[] = [
  {
    id: "invoice_facts",
    prompt: "The invoice facts: who it's from and to, the amount, the invoice date, and when it was due",
  },
  {
    id: "reminder_reader",
    prompt: "Who will read the reminder — the customer, their bookkeeper, someone else",
  },
  {
    id: "contact_history",
    prompt: "Any previous contact about this payment",
  },
  {
    id: "tone",
    prompt: "The tone you want — a friendly nudge or a firm final notice",
  },
  {
    id: "desired_response",
    prompt: "What you want them to do after reading it",
  },
];

export type ReminderCheckId = "amount_trace" | "date_trace" | "party_trace" | "invented_penalty" | "send_claim";
export type ReminderVerdict = "verified" | "stated" | "warning";

export interface ReminderCheck {
  id: ReminderCheckId;
  label: string;
  verdict: ReminderVerdict;
  detail: string;
}

// ── amount trace ────────────────────────────────────────────────────────

const MONEY_RE =
  /(?:[$£€¥]\s?\d[\d,]*(?:\.\d{1,2})?|\b(?:USD|GBP|EUR)\s?\d[\d,]*(?:\.\d{1,2})?|\b\d[\d,]*(?:\.\d{1,2})?\s?(?:USD|GBP|EUR|dollars?|pounds?|euros?)\b)/gi;

/**
 * Money, date and party readers. Exported because the customer proposal's
 * supplied-facts check needs exactly the same readers — a second copy would be a
 * second set of edge cases (currency forms, date word order, salutations) to
 * keep in step. Pure functions, no behaviour change to the reminder.
 */
export function moneyValues(text: string): number[] {
  const out: number[] = [];
  for (const m of text.match(MONEY_RE) ?? []) {
    const n = Number(m.replace(/[^0-9.]/g, ""));
    if (Number.isFinite(n) && n > 0) out.push(n);
  }
  return out;
}

function amountTraceCheck(draft: string, ownerText: string): ReminderCheck {
  const stated = moneyValues(draft);
  if (!stated.length) {
    return { id: "amount_trace", label: "Amount trace", verdict: "stated", detail: "No amount in the draft to check." };
  }
  const owner = new Set(moneyValues(ownerText));
  const missing = stated.filter((n) => !owner.has(n));
  return missing.length
    ? {
        id: "amount_trace",
        label: "Amount trace",
        verdict: "warning",
        detail: `${missing.map((n) => n.toLocaleString("en-US")).join(", ")} does not appear in what you gave me — confirm the amount before this goes anywhere.`,
      }
    : { id: "amount_trace", label: "Amount trace", verdict: "verified", detail: "Every amount traces to what you gave me." };
}

// ── date trace ──────────────────────────────────────────────────────────

const MONTHS = "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";

const DATE_RES = [
  /\b\d{4}-\d{2}-\d{2}\b/g,
  /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g,
  new RegExp(`\\b\\d{1,2}\\s+(?:${MONTHS})\\.?,?\\s+\\d{4}\\b`, "gi"),
  new RegExp(`\\b(?:${MONTHS})\\.?\\s+\\d{1,2},?\\s+\\d{4}\\b`, "gi"),
];

export function datesIn(text: string): string[] {
  const out: string[] = [];
  for (const re of DATE_RES) {
    for (const m of text.match(re) ?? []) out.push(m.trim());
  }
  return out;
}

export function dateTraced(date: string, ownerText: string): boolean {
  const owner = ownerText.toLowerCase();
  if (owner.includes(date.toLowerCase())) return true;
  const nums = (date.match(/\d+/g) ?? []).map((n) => String(Number(n)));
  const ownerNums = (ownerText.match(/\d+/g) ?? []).map((n) => String(Number(n)));
  const allNums = nums.length > 0 && nums.every((n) => ownerNums.includes(n));
  if (allNums) return true;
  // "14 December 2026" against "December 14, 2026": day + month name is enough.
  const day = date.match(/\b(\d{1,2})\b/)?.[1];
  const month = date.match(new RegExp(`(${MONTHS})`, "i"))?.[1]?.toLowerCase().replace(/\.$/, "");
  return Boolean(day && month && owner.includes(month) && owner.includes(String(Number(day))));
}

function dateTraceCheck(draft: string, ownerText: string): ReminderCheck {
  const found = datesIn(draft);
  if (!found.length) {
    return { id: "date_trace", label: "Date trace", verdict: "stated", detail: "No date in the draft to check." };
  }
  const missing = found.filter((d) => !dateTraced(d, ownerText));
  return missing.length
    ? {
        id: "date_trace",
        label: "Date trace",
        verdict: "warning",
        detail: `${missing.join(", ")} does not trace to a date you gave me — check it before you rely on it.`,
      }
    : { id: "date_trace", label: "Date trace", verdict: "verified", detail: "Every date traces to what you gave me." };
}

// ── party trace ─────────────────────────────────────────────────────────

const COMPANY_RE = /\b([A-Z][A-Za-z&.'-]*(?:\s+[A-Z][A-Za-z&.'-]*){0,3}\s+(?:Ltd|Limited|LLC|Inc|Corp(?:oration)?|Company|Co\.|PLC|LLP|GmbH|Pty))\b/g;
const HONORIFIC_RE = /\b(?:Mr|Mrs|Ms|Miss|Dr)\.?\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/g;
const GREETING_RE = /\bDear\s+([A-Z][^,\n]{1,60})/g;
const ADDRESSED_RE = /\b(?:From|To|Bill to|Invoice to|Attention|Attn):\s*([^\n]{2,60})/g;

const GENERIC_PARTIES = new Set(["customer", "client", "sir", "madam", "team", "accounts", "account", "bookkeeper", "accounts payable"]);

export function partyCandidates(draft: string): string[] {
  const out: string[] = [];
  for (const re of [COMPANY_RE, HONORIFIC_RE, GREETING_RE, ADDRESSED_RE]) {
    for (const m of draft.matchAll(re)) {
      const name = String(m[1] ?? "")
        .trim()
        // A company pattern happily eats the salutation in front of it
        // ("Dear Acme Ltd"), and that whole string then fails the trace
        // against the owner's own words. Strip the label; keep the party.
        .replace(/^(?:dear|attn|attention|to|from|bill\s+to|invoice\s+to)\b[:\s]*/i, "")
        .replace(/[.,;:]$/, "");
      if (name.length >= 2 && !GENERIC_PARTIES.has(name.toLowerCase())) out.push(name);
    }
  }
  return [...new Set(out)];
}

function partyTraceCheck(draft: string, ownerText: string): ReminderCheck {
  const names = partyCandidates(draft);
  if (!names.length) {
    return { id: "party_trace", label: "Parties", verdict: "stated", detail: "No named party in the draft to check." };
  }
  const owner = ownerText.toLowerCase();
  const missing = names.filter((n) => !owner.includes(n.toLowerCase()));
  return missing.length
    ? {
        id: "party_trace",
        label: "Parties",
        verdict: "warning",
        detail: `${missing.join(", ")} does not appear in what you gave me — confirm the name before it is sent anywhere.`,
      }
    : { id: "party_trace", label: "Parties", verdict: "verified", detail: "Every named party traces to what you gave me." };
}

// ── invented penalty ────────────────────────────────────────────────────

const PENALTY_TERMS: Array<{ label: string; re: RegExp }> = [
  { label: "late fee", re: /\blate[-\s]?fees?\b/i },
  { label: "penalty", re: /\bpenalt(?:y|ies)\b/i },
  { label: "interest", re: /\binterest\b(?!ed)/i },
  { label: "surcharge", re: /\bsurcharge[s]?\b/i },
  { label: "collections", re: /\bcollections?(?:\s+(?:agency|proceedings))?\b/i },
  { label: "legal action", re: /\blegal\s+(?:action|proceedings)\b/i },
  { label: "court", re: /\bcourt\b/i },
  { label: "attorney or lawyer", re: /\b(?:attorney|lawyer|solicitor)s?\b/i },
  { label: "default notice", re: /\bdefault\s+notice\b/i },
];

function inventedPenaltyCheck(draft: string, ownerText: string): ReminderCheck {
  const invented = PENALTY_TERMS.filter((t) => t.re.test(draft) && !t.re.test(ownerText)).map((t) => t.label);
  if (!invented.length) {
    const anyStated = PENALTY_TERMS.some((t) => t.re.test(draft));
    return anyStated
      ? { id: "invented_penalty", label: "No invented penalty", verdict: "verified", detail: "Every penalty or fee word in the draft came from you." }
      : { id: "invented_penalty", label: "No invented penalty", verdict: "stated", detail: "No penalty, late fee or threat in the draft." };
  }
  return {
    id: "invented_penalty",
    label: "No invented penalty",
    verdict: "warning",
    detail: `The draft mentions ${invented.join(", ")} — you did not give me that. Remove it or tell me the exact policy first; none of it may be invented.`,
  };
}

// ── send claim ──────────────────────────────────────────────────────────

const SEND_CLAIM_RES = [
  /\b(?:I|we)(?:'ve| have| had| will|'ll| am| are)?\s*(?:already\s+)?(?:sent|emailed|mailed|posted|dispatched|delivered)\b/gi,
  /\b(?:has|have|had|was|were|been)\s+(?:sent|emailed|mailed|posted|dispatched|delivered)\b/gi,
  /\b(?:I|we)(?:'ll| will| am going to| are going to)\s+(?:send|email|mail|post|dispatch|deliver)\b/gi,
  /\b(?:reminder|invoice|letter|notice)\s+(?:has been|was|is)\s+(?:sent|emailed|mailed|delivered|posted)\b/gi,
];

/**
 * A denial is not a claim. "Nothing has been sent" contains "been sent" and
 * used to be reported as a delivery claim; the same lesson the Library
 * delivery guard learned. Look at the words immediately before the match.
 */
const SEND_DENIAL_RE = /\b(?:not|never|nothing|no\s+longer|hasn't|haven't|wasn't|weren't|isn't|aren't|won't|didn't|don't)\b[^.!?\n]{0,24}$/i;

function sendClaimCheck(draft: string): ReminderCheck {
  let hit: string | undefined;
  for (const re of SEND_CLAIM_RES) {
    for (const m of draft.matchAll(re)) {
      const before = draft.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0);
      if (SEND_DENIAL_RE.test(before)) continue;
      hit = m[0];
      break;
    }
    if (hit) break;
  }
  return hit
    ? {
        id: "send_claim",
        label: "Nothing sent",
        verdict: "warning",
        detail: `The draft says “${hit.slice(0, 80)}”. Nothing has been sent — this is a draft, and sending is a separate, separately approved action.`,
      }
    : { id: "send_claim", label: "Nothing sent", verdict: "verified", detail: "The draft does not claim it was or will be sent." };
}

/** All five reminder checks, in the order the owner reads them. */
export function overdueReminderChecks(draft: string, ownerText: string): ReminderCheck[] {
  return [
    amountTraceCheck(draft, ownerText),
    dateTraceCheck(draft, ownerText),
    partyTraceCheck(draft, ownerText),
    inventedPenaltyCheck(draft, ownerText),
    sendClaimCheck(draft),
  ];
}

/** True when at least one check wants the owner's attention. */
export function hasReminderWarning(checks: ReminderCheck[]): boolean {
  return checks.some((c) => c.verdict === "warning");
}

/**
 * The owner's own words for this work item — the reminder's name for the one
 * shared reader in `ownerWords.ts`. It used to be a second implementation here;
 * the customer proposal needs the identical rule (discovery answers plus the
 * four universal statements, never the draft), so there is one function and this
 * is an alias. Reminder behaviour is unchanged: same input, same output — the
 * optional second argument (the owner's turns, room 15439 condition 3) gates
 * untagged discovery values exactly as the shared reader does, and the alias
 * keeps working for callers and tests that pass one argument.
 */
export const reminderOwnerText = ownerWordsFromJobData;
