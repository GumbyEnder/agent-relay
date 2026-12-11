/**
 * CR-46 (#600) — the spreadsheet and data journey.
 *
 * The tools already existed and did the work: `read_table` (CR-41 — the person's
 * own uploaded CSV/XLSX as typed rows, or a table on a page they pointed at),
 * `calculate` (BZ-F038 — exact arithmetic, computed here and never by the model)
 * and `render_sheet` (an .xlsx packed from label/amount rows). What did not
 * exist was a journey that forces the order — read the table, answer from ITS
 * cells, compute anything the table does not hold — and a deterministic check
 * that an invented figure cannot reach the bubble.
 *
 * This module adds three things:
 *
 *   1. the discovery that changes the work (which table, what to ask, whether a
 *      sheet should come back), and the rule in the owner's words;
 *   2. the canonical parsed-rows → render_sheet mapping (buildSheetContent), so
 *      "a sheet built from the same rows" is one tested implementation and not
 *      a shape each turn improvises;
 *   3. ONE deterministic guard, in the replyGuards spirit: every figure in the
 *      answer must be in this turn's read_table payload or be a calculate
 *      result, else it is stripped. The comparison reuses `figureKey` from
 *      replyGuards.ts — separators and trailing zeros are presentation, and
 *      "$1,250.75", "1250.75" and "1,250.750" are one number there too.
 *
 * Scope of the guard, stated plainly so the next reviewer does not have to guess:
 *   - It arms only when the turn actually READ a table (at least one successful
 *     read_table payload). A chat turn with no table in it is untouched — a
 *     guard that strips every number from every reply would be worse than none.
 *   - The evidence set is: every cell of every header and row this turn read,
 *     the parsed rowCount, every figure in a calculate result message, and the
 *     figures in the OWNER'S OWN message this turn (journey-guards' evidence
 *     parity: the person's words are always evidence — "does my total of 1,250
 *     match row 3?" must not be answered by deleting their own number).
 *   - Calendar years, dates, ordinals and row/column indices ("row 3") are not
 *     data figures and are not judged — same narrowing the live-figure guard
 *     applies through withoutDates/YEAR_OR_INDEX.
 *   - Prose: a sentence carrying an unvouched figure is replaced whole by an
 *     honest sentence (the deliveryClaims lesson — strip the claim, keep the
 *     rest of the reply). Table rows and list items keep their structure and
 *     carry a bracketed placeholder in place of the token. Both outputs contain
 *     no digits, so a second pass is a no-op: the guard is idempotent.
 */

import { figureKey } from "./replyGuards";

// ── The journey ────────────────────────────────────────────────────────

export interface DataSheetQuestion {
  id: string;
  prompt: string;
}

/** Asked after the four universal statements. Ids persist the answers. */
export const DATA_SHEET_DISCOVERY: DataSheetQuestion[] = [
  {
    id: "table_source",
    prompt: "Which table are we working from — upload the CSV or Excel file here, or paste the table into the chat?",
  },
  {
    id: "the_question",
    prompt: "What do you want to know from it — a total, a comparison, or a figure from a specific row or column?",
  },
  {
    id: "keep_a_sheet",
    prompt: "Do you also want a clean sheet back, built from the same rows?",
  },
];

/** The rule, in the owner's words, for the artifact hint and the recipe contract. */
export const DATA_SHEET_RULE =
  "Answer from the cells of the table this turn read, or from a calculate result — never from memory. A figure the table does not hold and the calculator did not produce does not appear in the answer. When the table was cut at the row or column limit, say so instead of guessing the rest.";

// ── Figures ────────────────────────────────────────────────────────────

/**
 * One figure as written: digits, optional thousands commas, optional decimals,
 * optional percent sign. The leading boundary keeps digits INSIDE identifiers
 * ("Q3", "col_3", "cell B2") out — they name things, they are not values.
 */
const NUMBER_TOKEN = String.raw`\d[\d,]*(?:\.\d+)?%?`;
const NUM_RE = new RegExp(`(?<![\\w.])${NUMBER_TOKEN}`, "g");
/** Same pattern, global, for replace callbacks. A fresh object per use: matchAll/replace inherit lastIndex traps. */
function numRe(): RegExp {
  return new RegExp(`(?<![\\w.])${NUMBER_TOKEN}`, "g");
}

const MONTH =
  String.raw`january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec`;

/**
 * Date expressions, blanked before judging. "December 11", "11 December 2026",
 * "2026-12-11", "12/11/2026" and a bare 19xx/20xx year are calendars, not data
 * figures — the same narrowing replyGuards applies through YEAR_OR_INDEX.
 */
const DATE_RE = new RegExp(
  String.raw`\b(?:${MONTH})\.?\s*\d{1,2}(?:st|nd|rd|th)?(?:,?\s*(?:19|20)\d{2})?|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:${MONTH})\.?(?:\s*(?:19|20)\d{2})?|\b(?:19|20)\d{2}-\d{1,2}-\d{1,2}\b|\b\d{1,2}/\d{1,2}/(?:\d{2}|(?:19|20)\d{2})\b|\b(?:19|20)\d{2}\b`,
  "gi",
);

/** Words whose following number is an index, not a value: "row 3", "item #12". */
const INDEX_WORD_RE =
  /(?:\b(?:row|rows|line|lines|item|items|entry|entries|record|records|page|pages|step|steps|question|number|no|#)\s*)$/i;

/** Ordinal suffixes: "the 3rd row" — the 3 is a position. */
const ORDINAL_RE = /^(?:st|nd|rd|th)\b/i;

/** Lines that carry structure: markdown table rows and list items. */
const STRUCTURED_LINE = /^\s*(?:\||[-*•]\s|\d+[.)]\s)/;

/** What the person reads where a prose figure could not be sourced. No digits — idempotence. */
export const DATA_SHEET_UNVERIFIED_FIGURE =
  "That figure isn't in the cells of the table I read, and the calculator didn't produce it — I won't quote a number I can't source.";
/** What the person reads inside a table row or list item whose figure could not be sourced. */
export const DATA_SHEET_UNVERIFIED_CELL = "[not in your table]";

/** A table as this turn read it: the parsed headers, rows and count. */
export interface TablePayload {
  headers: string[];
  rows: string[][];
  rowCount?: number;
}

function keysIn(text: string, into: Set<string>): void {
  for (const m of String(text ?? "").matchAll(numRe())) {
    const key = figureKey(m[0]);
    // figureKey returns null for list-shaped tokens ("1,2,3") — not a number,
    // never judged, never vouching.
    if (key) into.add(key);
  }
}

/** Every figure key a read table states: headers, every cell, and the parsed row count. */
export function tableFigureKeys(payload: TablePayload): Set<string> {
  const keys = new Set<string>();
  for (const h of payload.headers ?? []) keysIn(h, keys);
  for (const row of payload.rows ?? []) for (const cell of row ?? []) keysIn(String(cell ?? ""), keys);
  if (typeof payload.rowCount === "number") keysIn(String(payload.rowCount), keys);
  return keys;
}

export interface TableFigureEvidence {
  /** The tables this turn actually read — at least one is what arms the guard. */
  tables?: TablePayload[];
  /** The calculate result messages of this turn (steps + value). */
  calcTexts?: string[];
  /** The owner's own message this turn — their words are evidence. */
  ownerText?: string;
}

export interface TableFigureGuardResult {
  text: string;
  /** The figures caught, as written — for the log and the fixtures. */
  stripped: string[];
}

/** Is this token a date/ordinal/index context rather than a data figure? */
function inCalendarContext(sentence: string, start: number, end: number): boolean {
  for (const m of sentence.matchAll(DATE_RE)) {
    const s = m.index ?? 0;
    if (start < s + m[0].length && s < end) return true;
  }
  const before = sentence.slice(Math.max(0, start - 24), start);
  if (INDEX_WORD_RE.test(before)) return true;
  const after = sentence.slice(end, end + 4);
  if (ORDINAL_RE.test(after)) return true;
  return false;
}

/** The unvouched figure tokens in one piece of prose, as written. */
function unvouchedIn(sentence: string, allowed: Set<string>): string[] {
  const found: string[] = [];
  for (const m of sentence.matchAll(numRe())) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (inCalendarContext(sentence, start, end)) continue;
    const key = figureKey(m[0]);
    if (key && !allowed.has(key)) found.push(m[0]);
  }
  return found;
}

/**
 * Strip the figures a data-sheet answer could not have sourced.
 *
 * Sentence level in prose, token level inside structured lines, both leaving a
 * reply that still answers everything it could source. Inert unless the turn
 * read at least one table — see the module header for why.
 */
export function stripUnverifiedTableFigures(text: string, ev: TableFigureEvidence): TableFigureGuardResult {
  const body = String(text || "");
  if (!body.trim() || !(ev.tables && ev.tables.length)) return { text: body, stripped: [] };

  const allowed = new Set<string>();
  for (const t of ev.tables!) for (const k of tableFigureKeys(t)) allowed.add(k);
  for (const c of ev.calcTexts ?? []) keysIn(String(c ?? ""), allowed);
  keysIn(String(ev.ownerText ?? ""), allowed);

  const stripped: string[] = [];
  const out = body
    .split("\n")
    .map((line) => {
      if (!line.trim()) return line;
      if (STRUCTURED_LINE.test(line)) {
        // A table row or list item keeps its shape; only the token goes.
        let hit = false;
        const replaced = line.replace(numRe(), (token: string, offset: number, whole: string) => {
          const key = figureKey(token);
          if (key && !allowed.has(key)) {
            if (!inCalendarContext(whole, offset, offset + token.length)) {
              hit = true;
              stripped.push(token);
              return DATA_SHEET_UNVERIFIED_CELL;
            }
          }
          return token;
        });
        return replaced;
      }
      // Prose: split into sentences, replace the ones that carry an unvouched figure.
      const sentences = line.split(/(?<=[.!?])\s+/);
      if (sentences.length === 1) {
        const bad = unvouchedIn(line, allowed);
        if (!bad.length) return line;
        stripped.push(...bad);
        return DATA_SHEET_UNVERIFIED_FIGURE;
      }
      return sentences
        .map((s) => {
          const bad = unvouchedIn(s, allowed);
          if (!bad.length) return s;
          stripped.push(...bad);
          return DATA_SHEET_UNVERIFIED_FIGURE;
        })
        .join(" ");
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { text: out, stripped };
}

// ── The canonical parsed-rows → render_sheet mapping ───────────────────

export interface SheetBuild {
  title: string;
  rows: Array<{ label: string; amount: number }>;
}

/** Parse one money-ish cell: "$1,250.75", "842", "12%" → number. Blank/text/negative → null. */
function parseAmountCell(cell: unknown): number | null {
  const raw = String(cell ?? "").trim();
  if (!raw) return null;
  // Accounting negatives "(123)" are real but do not map onto a sheet row whose
  // amount must be non-negative — the build refuses instead of flipping signs.
  if (/^\(.*\)$/.test(raw)) return null;
  const cleaned = raw.replace(/^[$€£¥]\s?/, "").replace(/[,\s]/g, "").replace(/%$/, "");
  if (!cleaned) return null;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100) / 100;
}

/**
 * The rows this turn read, mapped onto the shape render_sheet packs: one row per
 * data row, a text label, and an amount taken from the table's own numeric
 * column. Returns null when the table does not map cleanly (no majority-numeric
 * column, a row without an amount, or a negative anywhere) — then the journey
 * answers in chat and offers no machine-built sheet, rather than building one
 * with figures someone chose. quantity is deliberately never set: render_sheet
 * multiplies amount×quantity, and a Qty column in a data table is not a unit
 * price. Subtotal and Total stay the renderer's computed rows, never typed.
 */
export function buildSheetContent(
  payload: TablePayload & { sourceFilename?: string },
): SheetBuild | null {
  const rows = payload.rows ?? [];
  const headers = payload.headers ?? [];
  if (!rows.length || !headers.length) return null;
  const cols = headers.length;

  const numericRatio: number[] = [];
  for (let ci = 0; ci < cols; ci++) {
    let filled = 0;
    let numeric = 0;
    for (const r of rows) {
      const cell = r?.[ci];
      if (cell === undefined || cell === null || String(cell).trim() === "") continue;
      filled++;
      if (parseAmountCell(cell) !== null) numeric++;
    }
    numericRatio.push(filled ? numeric / filled : 0);
  }

  // Amount column: header says money first, otherwise the rightmost column that
  // is mostly numeric. Rightmost because a leading ID/date column rarely is.
  let amountCol = -1;
  for (let ci = 0; ci < cols; ci++) {
    if (numericRatio[ci] >= 0.5 && /amount|total|price|cost|value|sum|fee/i.test(headers[ci] ?? "")) {
      amountCol = ci;
      break;
    }
  }
  if (amountCol < 0) {
    for (let ci = cols - 1; ci >= 0; ci--) {
      if (numericRatio[ci] >= 0.5) {
        amountCol = ci;
        break;
      }
    }
  }
  if (amountCol < 0) return null;

  const mapped: Array<{ label: string; amount: number }> = [];
  for (let ri = 0; ri < rows.length; ri++) {
    const row = rows[ri] ?? [];
    const amount = parseAmountCell(row[amountCol]);
    if (amount === null) return null; // a row without its amount: the table does not map
    let labelCol = -1;
    for (let ci = 0; ci < cols; ci++) {
      if (ci === amountCol) continue;
      const cell = String(row[ci] ?? "").trim();
      if (cell && parseAmountCell(cell) === null) {
        labelCol = ci;
        break;
      }
    }
    const label = (labelCol >= 0 ? String(row[labelCol] ?? "").trim() : "") || `Row ${ri + 1}`;
    mapped.push({ label: label.slice(0, 150), amount });
  }

  const stem = String(payload.sourceFilename ?? "")
    .replace(/\.(csv|tsv|xlsx|xls)$/i, "")
    .trim()
    .slice(0, 30);
  return { title: stem || "Data sheet", rows: mapped };
}