/**
 * CR-29 — the money figures.
 *
 * check_paper (CR-21) reports the owner's CONFIRMED lines and one top-ranked
 * total quote; review.ts owns outbound arithmetic. Neither answers the plain
 * question a person asks of an invoice or a quote: what money figures does the
 * page itself print? This module opens the stored body ONCE, read-only, and
 * lists every labelled money line — subtotal, tax, discount, deposit, delivery
 * and total together — in page order.
 *
 * The rules the paper-check family lives by still hold, and three more:
 *
 *   - the server picks every span; the model never supplies one. A quote is the
 *     stored line verbatim — an exact page.slice at its reported offset, at most
 *     240 characters, cut at a word boundary;
 *   - a fixed label table decides what counts. The label must be LINE-LEADING
 *     and word-bounded, and a same-line value must follow a recognised
 *     separator (a colon, a dash or a run of two or more spaces). A single
 *     space is not a separator, so "Total 12 panels" is not a figure line;
 *   - the amount is a STRING exactly as printed. This module never adds,
 *     subtracts, converts, rounds, ranks or compares, and has no value/sum/
 *     currencyCode/total field. A labelled line with no amount after it is a
 *     GAP, never a zero entry.
 *
 * No arithmetic, no rewrite, no document/card/mission/Honey write and no send.
 * The read path writes no row, so two GETs leave the account byte-identical.
 */

import type { Sql } from "@/lib/db";
import { unpackBody } from "./paper";
import { cleanPaperText, type CleanLine, type CleanText } from "./paperClauses";

/** A quote is one stored line, capped like CR-23/CR-25/CR-26/CR-27/CR-28. */
export const MONEY_QUOTE_MAX = 240;
/** At most this many labelled figures in one answer. */
export const MONEY_ENTRY_MAX = 12;
/** At most this many labelled-but-amountless gaps. */
export const MONEY_GAP_MAX = 6;
/** A label is reported as printed, capped here. */
export const MONEY_LABEL_MAX = 60;
/** The amount text is reported as printed, capped here. */
export const MONEY_AMOUNT_MAX = 120;

/** Said at the end of every note. The product's own sentence — not advice, not a read. */
export const MONEY_BOUNDARY =
  "This only lists the money figures the page itself prints; it does not add them up, convert currency, or say what is owed.";

/** One labelled money figure the page prints. */
export interface MoneyEntry {
  /** The label as the page prints it ("Amount due", "GST 10%", "Total (incl. GST)"). */
  label: string;
  /** The value after the separator, exactly as printed. Never parsed or re-formatted. */
  amount: string;
  /** The stored line verbatim, capped at 240 characters at a word boundary. */
  quote: string;
  /** 1-based line number in the pasted text. */
  line: number;
  /** Offset into the PAGE text (/api/buzzy/papers paper.text). */
  offset: number;
  /** True when the 240-character or 120-character cap cut the quote or amount. */
  truncated: boolean;
}

/** One labelled money field with no amount printed after it. Never a zero entry. */
export interface MoneyGap {
  label: string;
  quote: string;
  line: number;
  offset: number;
  reason: "no_amount_printed";
}

export interface MoneyCounts {
  entries: number;
  gaps: number;
  /** Lines dropped because they told BeeZilla what to do. */
  ignoredLines: number;
  /** True when the 12-entry or 6-gap cap cut the list. */
  truncated: boolean;
}

export interface MoneyNote {
  title: string;
  sentences: string[];
  text: string;
}

export interface MoneyScan {
  /** The paper's stored place, so every sentence can cite it. */
  place: string;
  entries: MoneyEntry[];
  gaps: MoneyGap[];
  counts: MoneyCounts;
  prose: "read" | "unreadable";
}

export interface PaperMoney {
  paperId: string;
  jobId: string | null;
  filename: string;
  place: string;
  entries: MoneyEntry[];
  gaps: MoneyGap[];
  counts: MoneyCounts;
  note: MoneyNote;
  boundary: string;
}

/**
 * The label table. Every label must be line-leading and word-bounded. Longest
 * forms are tried first so "amount due" wins over "amount", "service fee" over
 * "fee", and "invoice total" over "total". `tax` labels also accept a printed
 * rate as a qualifier ("GST 10%") — a rate is never an amount on its own.
 */
interface LabelSpec {
  label: string;
  /** Accept ` 10%` as part of the label (a rate qualifies a tax/GST label). */
  rate: boolean;
}

const LABEL_TABLE: readonly LabelSpec[] = [
  { label: "amount due", rate: false },
  { label: "total due", rate: false },
  { label: "balance due", rate: false },
  { label: "amount payable", rate: false },
  { label: "grand total", rate: false },
  { label: "invoice total", rate: false },
  { label: "quote total", rate: false },
  { label: "order total", rate: false },
  { label: "estimate total", rate: false },
  { label: "subtotal", rate: false },
  { label: "sub-total", rate: false },
  { label: "total", rate: false },
  { label: "amount", rate: false },
  { label: "balance", rate: false },
  { label: "due now", rate: false },
  { label: "payable", rate: false },
  { label: "sales tax", rate: true },
  { label: "gst", rate: true },
  { label: "vat", rate: true },
  { label: "tax", rate: true },
  { label: "deposit", rate: false },
  { label: "part payment", rate: false },
  { label: "progress payment", rate: false },
  { label: "discount", rate: false },
  { label: "credit", rate: false },
  { label: "shipping", rate: false },
  { label: "delivery", rate: false },
  { label: "freight", rate: false },
  { label: "surcharge", rate: false },
  { label: "service fee", rate: false },
  { label: "booking fee", rate: false },
  { label: "fee", rate: false },
  { label: "fees", rate: false },
  { label: "unit price", rate: false },
  { label: "line total", rate: false },
  { label: "price", rate: false },
];

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Every label, longest first, each anchored at the start and word-bounded. */
const LABEL_MATCHERS = [...LABEL_TABLE]
  .sort((a, b) => b.label.length - a.label.length || a.label.localeCompare(b.label))
  .map((spec) => ({ ...spec, re: new RegExp(`^${escapeRegex(spec.label)}\\b`, "i") }));

/** `\s*:` or a dash, or a run of two or more spaces. One space is not a separator. */
const SEPARATOR = /^(?:\s*[:–—-]|\s{2,})/;

const ISO_CODES =
  "AUD|USD|EUR|GBP|NZD|CAD|SGD|HKD|JPY|CNY|INR|ZAR|CHF|SEK|NOK|DKK|PLN|MXN|BRL";

/** A currency symbol and a number: "$4,800", "€500.00", "¥ 1,200". */
const SYMBOL_MONEY = /[€£¥₹$]\s?\d[\d,]*(?:\.\d{1,2})?/;
/** An adjacent ISO code before or after the number: "AUD 1,100.00", "1,100 USD". */
const ISO_MONEY = new RegExp(`\\b(?:${ISO_CODES})\\s?\\d[\\d,]*(?:\\.\\d{1,2})?\\b|\\b\\d[\\d,]*(?:\\.\\d{1,2})?\\s?(?:${ISO_CODES})\\b`, "i");
/** A symbol-less two-decimal amount: "1,100.00". */
const DECIMAL_MONEY = /\b\d{1,3}(?:,\d{3})*\.\d{2}\b|\b\d+\.\d{2}\b/;
/** A thousands-grouped integer: "4,800" (accepted only after a label + separator). */
const GROUPED_INTEGER = /\b\d{1,3}(?:,\d{3})+\b/;
/** A plain integer that is the WHOLE value, optionally with an adjacent ISO code. */
const PLAIN_WHOLE_INTEGER = /^(?:[A-Z]{3}\s+)?\d{1,9}(?:\s+[A-Z]{3})?$/i;

/**
 * Is this text a money token on its own? This is the narrow, unlabelled test:
 * a bare "4800" is not money, and neither is "12 panels" or a rate like "10%".
 * A labelled value is wider — see isLabelledAmount — because a printed
 * "Total: 4800" is the page printing an amount after a label.
 */
export function hasMoneyToken(text: string): boolean {
  const t = String(text ?? "");
  return SYMBOL_MONEY.test(t) || ISO_MONEY.test(t) || DECIMAL_MONEY.test(t);
}

/**
 * Does the value AFTER a label and a separator carry an amount? A currency
 * token always counts. After a recognised separator, a thousands-grouped or a
 * whole plain integer is also the page printing an amount ("Total: 4,800",
 * "Total: 4800", "AUD 1,100"). A plain integer followed by a unit word is not
 * an amount, and a rate ("10%") never is — it can only qualify a tax/GST label.
 */
export function isLabelledAmount(value: string): boolean {
  const v = String(value ?? "").trim();
  if (!v) return false;
  if (hasMoneyToken(v)) return true;
  if (GROUPED_INTEGER.test(v)) return true;
  const bare = v.replace(/[.,;]+$/, "").trim();
  return PLAIN_WHOLE_INTEGER.test(bare);
}

/** Cut at a cap, preferring a word boundary. Never adds an ellipsis. */
function quoteText(line: string, max: number): { text: string; truncated: boolean } {
  if (line.length <= max) return { text: line, truncated: false };
  const head = line.slice(0, max);
  const at = head.lastIndexOf(" ");
  const text = (at >= Math.max(0, max - 80) ? head.slice(0, at) : head).replace(/[ \t]+$/, "");
  return { text, truncated: true };
}

interface LabelHit {
  /** The label as printed, including a parenthetical or a tax/GST rate. */
  label: string;
  /** The value after a recognised separator, or null when the label is alone. */
  value: string | null;
}

/**
 * Read one cleaned line as a label and (maybe) a value.
 *
 * `null` means the line is not a figure line at all: the label is followed by
 * a single space and prose ("Total 12 panels"), or by something that is not a
 * separator. A label with no separator and nothing after it IS a figure line
 * with no amount (a gap). A separator with nothing usable after it is also a
 * gap; the caller decides after testing the value.
 */
function matchLabelLine(line: string): LabelHit | null {
  for (const matcher of LABEL_MATCHERS) {
    const m = matcher.re.exec(line);
    if (!m) continue;
    let end = m[0].length;
    const afterLabel = line.slice(end);

    // Optional qualifier, kept exactly as printed:
    //   "Total (incl. GST)"  — any label
    //   "GST 10%"            — only a tax label, and only when no separator follows
    const paren = /^\s*\([^)\n]{1,60}\)/.exec(afterLabel);
    if (paren) {
      end += paren[0].length;
    } else if (matcher.rate) {
      const rate = /^\s+\d{1,3}(?:\.\d+)?%/.exec(afterLabel);
      if (rate) end += rate[0].length;
    }

    const label = line.slice(0, end).trim();
    const rest = line.slice(end);

    if (!rest.trim()) return { label, value: null };

    const sep = SEPARATOR.exec(rest);
    if (!sep) return null;
    return { label, value: rest.slice(sep[0].length).trim() };
  }
  return null;
}

function entryFrom(label: string, amount: string, src: CleanLine): MoneyEntry {
  const quoted = quoteText(src.text, MONEY_QUOTE_MAX);
  const cappedLabel = quoteText(label.trim(), MONEY_LABEL_MAX);
  const cappedAmount = quoteText(amount.trim(), MONEY_AMOUNT_MAX);
  return {
    label: cappedLabel.text,
    amount: cappedAmount.text,
    quote: quoted.text,
    line: src.line,
    offset: src.offset,
    truncated: quoted.truncated || cappedLabel.truncated || cappedAmount.truncated,
  };
}

function gapFrom(label: string, src: CleanLine): MoneyGap {
  const quoted = quoteText(src.text, MONEY_QUOTE_MAX);
  return {
    label: quoteText(label.trim(), MONEY_LABEL_MAX).text,
    quote: quoted.text,
    line: src.line,
    offset: src.offset,
    reason: "no_amount_printed",
  };
}

/**
 * The pure scan. `place` is the paper's stored place; the body is the stored
 * buzzy_papers.body (meta line and all). No SQL, no clock, no randomness.
 */
export function scanPaperMoney(place: string, body: string): MoneyScan {
  const meta = unpackBody(String(body ?? ""));
  const clean: CleanText = cleanPaperText(meta.text);
  const base = String(place ?? "").trim() || "this paper";

  if (!clean.text.trim()) {
    return {
      place: base,
      entries: [],
      gaps: [],
      counts: { entries: 0, gaps: 0, ignoredLines: clean.ignoredLines, truncated: false },
      prose: "unreadable",
    };
  }

  const entries: MoneyEntry[] = [];
  const gaps: MoneyGap[] = [];
  let overflow = false;

  for (const src of clean.lines) {
    const hit = matchLabelLine(src.text);
    if (!hit) continue;

    if (hit.value !== null && isLabelledAmount(hit.value)) {
      if (entries.length >= MONEY_ENTRY_MAX) overflow = true;
      else entries.push(entryFrom(hit.label, hit.value, src));
      continue;
    }

    // A label alone, or a value with no amount ("TBD", "$", "12 panels", a
    // rate). It is a gap — never a zero entry, never a dropped line.
    if (gaps.length >= MONEY_GAP_MAX) overflow = true;
    else gaps.push(gapFrom(hit.label, src));
  }

  return {
    place: base,
    entries,
    gaps,
    counts: {
      entries: entries.length,
      gaps: gaps.length,
      ignoredLines: clean.ignoredLines,
      truncated: overflow,
    },
    prose: "read",
  };
}

/**
 * What the person gets: each labelled figure the page prints, then each label
 * that has no amount after it. The boundary sentence is always last.
 */
export function moneyNote(scan: MoneyScan): MoneyNote {
  const title = "The money figures";
  const sentences: string[] = [];

  if (scan.prose === "unreadable") {
    sentences.push("There are no readable words on that paper for me to read an amount from.");
    sentences.push("Paste the text of the page, or upload a scan whose words can be read, and I will read it.");
  } else {
    for (const e of scan.entries) {
      sentences.push(
        `The page prints its "${e.label}" figure as "${e.amount}" (${scan.place}, line ${e.line}).`,
      );
    }
    for (const g of scan.gaps) {
      sentences.push(
        `The page prints a "${g.label}" label with no amount after it ("${g.quote}", ${scan.place}, line ${g.line}).`,
      );
    }
    if (scan.counts.truncated) {
      sentences.push(
        `The page prints more money figures than I list here; I kept the first ${MONEY_ENTRY_MAX} in page order.`,
      );
    }
  }
  sentences.push(MONEY_BOUNDARY);

  return { title, sentences, text: `${title}\n${sentences.map((s, i) => `${i + 1}. ${s}`).join("\n")}` };
}

export type MoneyReadResult =
  | { ok: true; money: PaperMoney }
  | { ok: false; status: number; code: string; error: string };

/**
 * The only body read on this path: one owner-scoped SELECT. No row is written,
 * so calling it twice leaves the account byte-identical. A page with no money
 * label at all is a 200 no_money — never an empty all-clear; a page with no
 * readable words is a 200 no_text.
 */
export async function readPaperMoney(
  sql: Sql,
  userId: string,
  paperId: string,
): Promise<MoneyReadResult> {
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
  const scan = scanPaperMoney(row.place, row.body);
  if (scan.prose === "unreadable") {
    return {
      ok: false,
      status: 200,
      code: "no_text",
      error: "There are no readable words on that paper for me to read an amount from.",
    };
  }
  if (!scan.entries.length && !scan.gaps.length) {
    return {
      ok: false,
      status: 200,
      code: "no_money",
      error:
        "This only lists amounts printed next to a label on the page; I found no labelled amount, so there is nothing to list.",
    };
  }
  return {
    ok: true,
    money: {
      paperId,
      jobId: row.job_id ?? null,
      filename: row.filename,
      place: scan.place,
      entries: scan.entries,
      gaps: scan.gaps,
      counts: scan.counts,
      note: moneyNote(scan),
      boundary: MONEY_BOUNDARY,
    },
  };
}

/**
 * The tool (toolRegistry gate "paper"), so "what's the total?" can be answered
 * aloud from the page. No parameters on purpose: the page is the newest on THIS
 * job, on this account (newestPaperId), so nothing the model writes can aim the
 * read at another page or another owner.
 */
export const CHECK_PAPER_MONEY_TOOL = {
  type: "function",
  function: {
    name: "check_paper_money",
    description:
      "List every labelled money figure the paper in this job prints: subtotal, tax, discount, deposit, " +
      "delivery and total together, each quoted verbatim with its label and amount exactly as printed. " +
      "A labelled line with no amount after it comes back as a gap, never as zero. It never adds, subtracts, " +
      "converts, compares or rounds an amount, and never says what is owed or whether a figure is correct. " +
      "Never state an amount this tool did not return.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
} as const;

/**
 * Did the owner ask, in words, what money figures the page prints? Only this
 * opens a tool surface on an otherwise plain chat turn (a non-empty tool list
 * turns streaming off), and only when a paper is on the job does the tool appear.
 *
 * Narrow on purpose, like asksForPaperCards / asksForPaperChanges /
 * asksForPaperDates / asksForPaperParties:
 *   - it must carry a MONEY sense ("total", "subtotal", "amount", "balance",
 *     "tax", "deposit", "price", "figures", "how much", "owe"), not a bare
 *     number or the word "page";
 *   - a clock question stays with check_paper_dates ("when is the amount due?");
 *   - a party question stays with check_paper_parties ("who signed it and
 *     what's the total?");
 *   - an edit, a product question, an arithmetic check ("does it add up",
 *     "is the total right") and price advice ("can I afford", "cheapest") are
 *     not asks.
 */
export function asksForPaperMoney(message: string): boolean {
  const m = String(message || "").trim();
  if (!m) return false;

  // A clock question stays with check_paper_dates.
  if (/^(?:when|how long|what dates?|by when|from when|until when)\b/i.test(m)) return false;
  if (/\b(?:deadline|expiry|expires?|valid until|notice period|cooling[\s-]?off|due date|how long)\b/i.test(m)) {
    return false;
  }

  // A party question stays with check_paper_parties.
  if (
    /\b(?:who|whose|named|signed|signatory|signatories|parties|party|bill(?:ed)?\s+to|prepared\s+for|fao|attn|attention\s+of)\b/i.test(m)
  ) {
    return false;
  }

  // An arithmetic check or a price verdict is review.ts's or the owner's job.
  if (/\b(?:does|do|did)\s+(?:it|this|these|they|the\s+\w+)\s+add\s+up\b/i.test(m)) return false;
  if (/\b(?:check|verify|audit)\s+the\s+(?:maths?|math|arithmetic|sum|totals?)\b/i.test(m)) return false;
  if (/\b(?:is|are)\s+(?:the\s+)?(?:total|amount|figures?|numbers?|maths?)\s+(?:right|correct)\b/i.test(m)) return false;
  if (/\breconcile\b/i.test(m)) return false;
  if (
    /\b(?:can|could)\s+i\s+afford\b|\bshould\s+i\s+pay\b|\bgood\s+price\b|\bcheapest\b|\bworth\s+(?:it|paying)\b/i.test(m)
  ) {
    return false;
  }

  // An edit request or a question about the product is not a read.
  if (
    /\b(?:add|change|edit|update|move|set|remove|delete|rewrite|insert|replace)\b[^.!?]*\b(?:amount|total|price|figure|fee|tax|discount|deposit|label|field|money)\b/i.test(m)
  ) {
    return false;
  }
  if (/\b(?:how (?:do|can|should|would) i|what'?s the best way|which (?:tool|button|page))\b/i.test(m)) return false;

  // Finally: a money sense. "how much" counts; a bare number does not.
  return /\b(?:total|subtotal|sub-total|amount|balance|tax|gst|vat|deposit|discount|shipping|delivery|freight|fees?|surcharge|prices?|costs?|charges?|money|figures?|payable|owe|owes|owed)\b|\bhow\s+much\b/i.test(m);
}
