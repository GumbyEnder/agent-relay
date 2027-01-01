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
 * Scope of the guard, stated plainly so the next reviewer does not have to guess
 * (revised by review 15463 — the three holds and their fixes):
 *   - It arms on the journey's own terms: a read_table payload arms it ONLY
 *     when the turn is the data-sheet journey (the job carries starter/recipe
 *     "data-sheet"), and a table PASTED into the owner's message arms it on its
 *     own — pasting is the journey's other intake door and never calls
 *     read_table. Any other turn — a table read for an unrelated reason, a chat
 *     with no table in it — is untouched: a guard that strips every number from
 *     every reply would be worse than none.
 *   - The evidence set is: every cell of every header and row this turn read OR
 *     pasted, the parsed rowCount, every figure in a calculate result message,
 *     and the figures in the OWNER'S OWN messages in this conversation
 *     (journey-guards' evidence parity: the person's words are always evidence —
 *     "does my total of 1,250 match row 3?" must not be answered by deleting
 *     their own number).
 *   - Calendar years, dates, ordinals and row/column indices ("row 3") are not
 *     data figures and are not judged — same narrowing the live-figure guard
 *     applies through withoutDates/YEAR_OR_INDEX. A bare 19xx/20xx is judged
 *     UNLESS a calendar word or preposition fronts it ("in 2024", "December
 *     2024"): "the total is 2042" is a figure; "founded in 1999" is a date.
 *   - An ordered-list marker ("1.", "2)") is structure, never a figure. A sign
 *     is part of its token: a cell of "-40" never vouches for a reply's "40".
 *     "item" and "number" are NOT index words — an item's number is a value in
 *     a data sheet (this fixture table's own header is "Item").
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
 * One figure as written: optional sign, digits, optional thousands commas,
 * optional decimals, optional percent sign. The leading boundary keeps digits
 * INSIDE identifiers ("Q3", "col_3", "cell B2") out — they name things, they
 * are not values. The sign is part of the token (review 15463): a cell of
 * "-40" states a different number than "40" and must never vouch for it, so
 * the sign chars also join the lookbehind class — "col_-3" stays an
 * identifier, not a signed figure.
 */
const NUMBER_TOKEN = String.raw`[-+]?\d[\d,]*(?:\.\d+)?%?`;
const NUM_LOOKBEHIND = String.raw`(?<![\w.+-])`;
const NUM_RE = new RegExp(`${NUM_LOOKBEHIND}${NUMBER_TOKEN}`, "g");
/** Same pattern, global, for replace callbacks. A fresh object per use: matchAll/replace inherit lastIndex traps. */
function numRe(): RegExp {
  return new RegExp(`${NUM_LOOKBEHIND}${NUMBER_TOKEN}`, "g");
}

const MONTH =
  String.raw`january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec`;

/**
 * Date expressions, blanked before judging. "December 11", "11 December 2026",
 * "2026-12-11" and "12/11/2026" are calendars, not data figures — the same
 * narrowing replyGuards applies through YEAR_OR_INDEX.
 *
 * A BARE 19xx/20xx is deliberately NOT blanked here (review 15463): "the total
 * is 2042" is a figure and must be judged. It is excused lower down, in
 * inCalendarContext, only when a calendar cue fronts it ("in 2024",
 * "December 2024", "since 1999") — the same rule, one place.
 */
const DATE_RE = new RegExp(
  String.raw`\b(?:${MONTH})\.?\s*\d{1,2}(?:st|nd|rd|th)?(?:,?\s*(?:19|20)\d{2})?|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:${MONTH})\.?(?:\s*(?:19|20)\d{2})?|\b(?:19|20)\d{2}-\d{1,2}-\d{1,2}\b|\b\d{1,2}/\d{1,2}/(?:\d{2}|(?:19|20)\d{2})\b`,
  "gi",
);

/**
 * A bare year is a calendar year only when something calendar-ish fronts it
 * within the last few words: a month name or a time preposition ("founded in
 * 1999", "in the 1990s", "reported since 2020", "late 1998"). "The total is
 * 2042" carries no cue — it is judged. Deliberately tight: "of"/"about"/
 * "around" are NOT cues, because "the sum of 2042" and "about 2042 dollars"
 * are figures, not dates.
 */
const YEAR_CUE_WORD_RE = new RegExp(
  String.raw`^(?:(?:${MONTH})\.?|in|on|by|since|until|till|from|during|through|before|after|circa|late|early|mid|years?)$`,
  "i",
);
const YEAR_CUE_WINDOW = 3;

/**
 * Words whose following number is an index, not a value: "row 3", "#12".
 * "item" and "number" are NOT here (review 15463): an item's number is a value
 * in a data sheet — this journey's own fixture table has an "Item" column — so
 * "item 9999" and "number 7777" must be judged like any other figure.
 */
const INDEX_WORD_RE =
  /(?:\b(?:row|rows|line|lines|entry|entries|record|records|page|pages|step|steps|question|no|#)\s*)$/i;

/** An ordered-list marker at the head of a line or sentence: "1. ", "2)", a lone "1." fragment.
 *  Structure, never a figure. The lookahead keeps "3.5" a decimal, not a marker. */
const LIST_MARKER_RE = /^\s*\d+[.)](?=\s|$)/;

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

function signedFigureKey(token: string): string | null {
  const neg = token.startsWith("-");
  const key = figureKey(neg ? token.slice(1) : token);
  if (!key) return null;
  // The sign is part of the figure (review 15463): "-40" and "40" are different
  // numbers, so a cell of "-40" must never vouch for a reply's "40". "+" is
  // presentation and folds away with figureKey.
  return neg ? `-${key}` : key;
}

function keysIn(text: string, into: Set<string>): void {
  for (const m of String(text ?? "").matchAll(numRe())) {
    const key = signedFigureKey(m[0]);
    // signedFigureKey returns null for list-shaped tokens ("1,2,3") — not a
    // number, never judged, never vouching.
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

// ── Pasted-table intake (review 15463 hold 1) ──────────────────────────
//
// The journey's discovery offers two doors — upload the file (read_table) or
// paste the table into the chat. Only the first ever reached the guard, so a
// pasted table armed nothing and an invented total walked through. These
// parsers give the second door the same treatment: the cells of a table the
// OWNER pasted are evidence, and finding one arms the guard by itself.
//
// Every shape demands internal consistency — uniform width, at least one
// numeric cell — so ordinary prose never parses as a table and never arms.

/** A cell that reads as a number: sign, currency, thousands, decimals, percent, accounting parens. */
const PASTED_NUM_CELL = /^[-+($€£¥]?\s*[-+]?\d[\d,]*(?:\.\d+)?\)?%?$/;

function pastedCellIsNumeric(cell: string): boolean {
  return PASTED_NUM_CELL.test(String(cell ?? "").trim());
}

function endsInNumericToken(tokens: string[]): boolean {
  return pastedCellIsNumeric(tokens[tokens.length - 1] ?? "");
}

/** Assemble a payload from uniform-width rows; the first row is the header when it carries no figure. */
function payloadFromRows(rows: string[][]): TablePayload | null {
  if (rows.length < 2) return null;
  const width = rows[0].length;
  if (width < 2) return null;
  if (!rows.every((r) => r.length === width)) return null;
  if (!rows.some((r) => r.some(pastedCellIsNumeric))) return null;
  const hasHeader = !rows[0].some(pastedCellIsNumeric);
  const headers = hasHeader ? rows[0] : rows[0].map((_, i) => `Column ${i + 1}`);
  const data = hasHeader ? rows.slice(1) : rows;
  return { headers, rows: data, rowCount: data.length };
}

const PIPE_SEPARATOR_ROW = /^[\s|:-]+$/;

function splitPipeRow(line: string): string[] | null {
  const t = line.trim();
  if (!t.startsWith("|") || !t.endsWith("|") || t.length < 2) return null;
  const cells = t.slice(1, -1).split("|").map((c) => c.trim());
  return cells.length >= 2 ? cells : null;
}

/**
 * The longest consecutive sub-run of `run` whose lines ALL carry the delimiter.
 * A paste usually sits inside a message ("here are the numbers:" above it, a
 * question below); the delimiter itself is the strong signal, so the lines
 * around it are excluded rather than failing the whole block. Prose lines
 * rarely carry tabs/semicolons, and the uniform-width + numeric-cell gates in
 * payloadFromRows do the safety work for the looser delimiters.
 */
function longestDelimitedRun(run: string[], has: (l: string) => boolean): string[] {
  let best: string[] = [];
  let cur: string[] = [];
  for (const l of run) {
    if (has(l)) {
      cur.push(l);
      if (cur.length > best.length) best = [...cur];
    } else {
      cur = [];
    }
  }
  return best;
}

/** One run of consecutive lines: try every shape, the first that parses wins. */
function parsePastedRun(run: string[]): TablePayload | null {
  if (run.length >= 2) {
    // Markdown pipe table, alignment rows dropped before assembly. Pipes are
    // unambiguous — every line of the block must carry them.
    const pipe = run.map(splitPipeRow);
    if (pipe.every((r): r is string[] => r !== null)) {
      const body = pipe.filter((cells) => !PIPE_SEPARATOR_ROW.test(cells.join("|")));
      const p = payloadFromRows(body);
      if (p) return p;
    }
    // Consistent delimiters, tightest first: tab, 2+ spaces, semicolon, comma.
    for (const [has, cut] of [
      [(l: string) => l.includes("\t"), (l: string) => l.split("\t")],
      [(l: string) => /\s{2,}/.test(l), (l: string) => l.trim().split(/\s{2,}/)],
      [(l: string) => l.includes(";"), (l: string) => l.split(";")],
      [(l: string) => l.includes(","), (l: string) => l.split(",")],
    ] as Array<[(l: string) => boolean, (l: string) => string[]]>) {
      const block = longestDelimitedRun(run, has);
      if (block.length < 2) continue;
      const p = payloadFromRows(block.map((l) => cut(l).map((c) => c.trim())));
      if (p) return p;
    }
    // Space-aligned columns — the loosest signal, so the strictest rule: a
    // HEADER-like first row (no numeric cell), uniform width, and every data
    // line ENDING in a number. Prose like "The rent is 2400 / The utilities
    // are 800" has no header and never parses; a real paste almost always
    // carries its header. Trailing lines that end in prose ("…what is the
    // total?") are trimmed, never guessed.
    const rows = run.map((l) => l.split(/\s+/).filter(Boolean));
    while (rows.length > 2 && !endsInNumericToken(rows[rows.length - 1])) rows.pop();
    if (
      rows.length >= 2 &&
      !rows[0].some(pastedCellIsNumeric) &&
      rows.every((r) => r.length >= 2) &&
      rows.every((r) => r.length === rows[0].length)
    ) {
      let endsOk = true;
      for (let i = 1; i < rows.length; i++) if (!endsInNumericToken(rows[i])) { endsOk = false; break; }
      if (endsOk) {
        const p = payloadFromRows(rows);
        if (p) return p;
      }
    }
  }
  // One line, " / "-separated segments — the chat-typed form:
  // "Item Amount / Widget 100 / Gadget 250 / what is the total?"
  if (run.length === 1) {
    const segs = run[0].split(/\s+\/\s+/).map((s) => s.trim()).filter(Boolean);
    if (segs.length >= 3) {
      const tok = segs.map((s) => s.split(/\s+/));
      const firstNum = tok.findIndex(endsInNumericToken);
      if (firstNum >= 1) {
        const dataRows = tok.slice(firstNum).filter(endsInNumericToken);
        if (dataRows.length >= 2) {
          const width = Math.max(...dataRows.map((r) => r.length));
          // The header must be the same shape as the rows — "Item Amount /
          // Widget 100 / Gadget 250" yes; "I have 3 dogs / 2 cats / 1 bird"
          // (a 4-token lead over 2-token rows) no.
          if (tok[0].length === width) {
            const rows = dataRows.map((r) => (r.length === width ? r : r.concat(Array(width - r.length).fill(""))));
            return { headers: tok[0], rows, rowCount: rows.length };
          }
        }
      }
    }
  }
  return null;
}

/** Every table pasted into a message, in order. Conservative: prose never parses as a table. */
export function parsePastedTables(text: string): TablePayload[] {
  const src = String(text ?? "");
  const out: TablePayload[] = [];
  if (!src.trim()) return out;
  const runs: string[][] = [];
  let cur: string[] = [];
  for (const line of src.split(/\r?\n/)) {
    const t = line.trim();
    if (t) cur.push(t);
    else if (cur.length) { runs.push(cur); cur = []; }
  }
  if (cur.length) runs.push(cur);
  for (const run of runs) {
    const p = parsePastedRun(run);
    if (p) out.push(p);
  }
  return out;
}

export interface TableFigureEvidence {
  /** The tables this turn READ with read_table — they vouch only on a journey turn. */
  tables?: TablePayload[];
  /** Tables PARSED from the owner's message THIS turn — they arm the guard on their own
   *  (review 15463 hold 1): pasting is the journey's other intake door and never calls read_table. */
  pastedTables?: TablePayload[];
  /** Tables parsed from EARLIER owner messages in this conversation — evidence only, never arming. */
  historyTables?: TablePayload[];
  /** The calculate result messages of this turn (steps + value). */
  calcTexts?: string[];
  /** The renderer-computed total of the sheet THIS turn rendered (approved
   *  option 1, brief #20861 / room #20878): render_sheet computes the grand
   *  total itself and hands the figure to the model in the tool result, so it
   *  is tool output, never invention — admitting it lets the model echo the
   *  computed total without a calculate result vouching for it. ONLY that one
   *  figure: the sheet's own text and every other figure stay unevidenced.
   *  Null/empty/absent = nothing rendered this turn; nothing is admitted. */
  sheetTotalText?: string | null;
  /** The owner's own message this turn — their words are evidence, and when
   *  `pastedTables` is not supplied it is also scanned for a pasted table
   *  (so a direct caller only needs the message to arm the guard). */
  ownerText?: string;
  /** The owner's earlier messages this conversation — their words are evidence too. */
  historyOwnerText?: string;
  /** True when this turn IS the data-sheet journey (the job carries starter/recipe "data-sheet").
   *  A read_table payload arms the guard only when this is true (review 15463 hold 3). Omitted = false. */
  inJourney?: boolean;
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
  // A bare 19xx/20xx is a calendar year only when a month name or a time
  // preposition fronts it within the last few words (review 15463): "in 2024"
  // and "in the 1990s" are dates; "the total is 2042" is a figure and stays
  // judged.
  const token = sentence.slice(start, end);
  if (/^[-+]?(?:19|20)\d{2}$/.test(token)) {
    const words = before
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(-YEAR_CUE_WINDOW)
      .map((w) => w.replace(/[^\w]+$/, ""));
    if (words.some((w) => YEAR_CUE_WORD_RE.test(w))) return true;
  }
  return false;
}

/**
 * Strip the figures a data-sheet answer could not have sourced.
 *
 * Token level in prose AND inside structured lines (#848), both leaving a
 * reply that still answers everything it could source.
 *
 * Arming (review 15463, holds 1 and 3): a table PARSED from the owner's message
 * THIS turn arms the guard by itself — pasting is the journey's other intake
 * door and never calls read_table — and read_table payloads arm it ONLY on a
 * data-sheet journey turn (`inJourney`), so a turn that read a table for an
 * unrelated reason leaves its reply untouched. Anything else is inert: a guard
 * that strips every number from every reply would be worse than none. See the
 * module header for the full scope statement.
 */
export function stripUnverifiedTableFigures(text: string, ev: TableFigureEvidence): TableFigureGuardResult {
  const body = String(text || "");
  if (!body.trim()) return { text: body, stripped: [] };

  // Pasted-table intake, with a fallback so a direct caller only needs the
  // owner's message: when `pastedTables` was not supplied (undefined), scan
  // `ownerText` for one. A caller that supplies an EMPTY array has already
  // parsed and found nothing — that empty is honoured, not rescanned. The
  // server supplies the parsed tables; the scan keeps the guard honest for
  // every other caller (and for the review probes).
  const pasted = ev.pastedTables ?? parsePastedTables(String(ev.ownerText ?? ""));
  const readArmed = Boolean(ev.inJourney) && Boolean(ev.tables && ev.tables.length);
  if (!pasted.length && !readArmed) return { text: body, stripped: [] };

  // Evidence: every cell of every table read or pasted — this turn's AND
  // earlier in the conversation — plus calculate results and the owner's own
  // words (journey-guards' parity: the person's words are always evidence).
  const allowed = new Set<string>();
  const historyTables = ev.historyTables ?? parsePastedTables(String(ev.historyOwnerText ?? ""));
  for (const t of [...(ev.tables ?? []), ...pasted, ...historyTables]) {
    for (const k of tableFigureKeys(t)) allowed.add(k);
  }
  for (const c of ev.calcTexts ?? []) keysIn(String(c ?? ""), allowed);
  // Approved option 1 (#20861): the renderer-computed sheet total is evidence
  // through the SAME figureKey normalization as every other source — "$2,500.49"
  // vouches for the reply's "2,500.49" and never for a raw-string twin.
  if (ev.sheetTotalText) keysIn(String(ev.sheetTotalText), allowed);
  keysIn(String(ev.ownerText ?? ""), allowed);
  keysIn(String(ev.historyOwnerText ?? ""), allowed);

  const stripped: string[] = [];
  const out = body
    .split("\n")
    .map((line) => {
      if (!line.trim()) return line;
      if (STRUCTURED_LINE.test(line)) {
        // A table row or list item keeps its shape; only the token goes. An
        // ordered-list marker ("1. ", "2) ") is structure, never a figure
        // (review 15463 hold 2): skip past it before judging tokens.
        const marker = LIST_MARKER_RE.exec(line);
        const markerEnd = marker ? marker[0].length : 0;
        let hit = false;
        const replaced = line.replace(numRe(), (token: string, offset: number, whole: string) => {
          if (offset < markerEnd) return token;
          const key = signedFigureKey(token);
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
      // Prose: #848 — token-level, the same shape as the structured lines above.
      // Replacing a whole sentence used to kill the person's OWN figures whenever
      // one invented number shared the sentence with them (QA recipe-843 Turn 1:
      // read as "you refused the numbers I pasted"). Only the unsourced token
      // goes; the placeholder carries no digits, so idempotence holds unchanged.
      const marker = LIST_MARKER_RE.exec(line);
      const markerEnd = marker ? marker[0].length : 0;
      return line.replace(numRe(), (token: string, offset: number, whole: string) => {
        if (offset < markerEnd) return token;
        const key = signedFigureKey(token);
        if (key && !allowed.has(key) && !inCalendarContext(whole, offset, offset + token.length)) {
          stripped.push(token);
          return DATA_SHEET_UNVERIFIED_CELL;
        }
        return token;
      });
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  return { text: out, stripped };
}

// ── The canonical parsed-rows → render_sheet mapping ───────────────────

export interface SheetBuild {
  title: string;
  /** The amount column's header, verbatim from the parse. Chart kind selection
   *  reads it to tell a part-to-whole table ("Share of spend") from the rest. */
  amountHeader: string;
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
  return { title: stem || "Data sheet", amountHeader: String(headers[amountCol] ?? "").trim(), rows: mapped };
}

// ── The same rows, as a chart ────────────────────────────────────────────────

export interface ChartBuild {
  kind: "bar" | "line" | "pie";
  title: string;
  rows: Array<{ label: string; value: number }>;
}

/** A month, a quarter, a year, a day of the week — the order a line chart needs.
 *  Every alternative is anchored to the whole label: "True" is not Tuesday. */
const TIME_LABEL_RE =
  /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*$|\bq[1-4]\b|^(19|20)\d{2}$|^(mon|tue|wed|thu|fri|sat|sun)[a-z]*$/i;

/** A column whose header says the rows are parts of one whole: shares, splits,
 *  a mix. This is the only thing that unlocks a pie — a bar never becomes one
 *  on its own, because a pie claims the rows sum to something meaningful. */
const PART_TO_WHOLE_HEADER_RE = /share|percent|%|split|breakdown|composition|allocat|portion|proportion|distribution|\bmix\b/i;

/**
 * The chart counterpart of buildSheetContent: the SAME parsed rows, the SAME
 * amount column, the SAME refusals — reshaped for the infographic renderer.
 * If the table does not map to a sheet it does not map to a chart either, and
 * a table that maps to more rows than the chart path holds (its limit is 8)
 * offers the sheet instead of a truncated picture. Values stay numbers so the
 * renderer's grounding sees the same figures the reply guard already vouched
 * for — a chart is a picture of the table, never a second source of numbers.
 *
 * Kind selection (CR-46 slice 2): bar is the default. Line only when the rows
 * are a time series (three or more time-ordered labels), because a line draws
 * a trend that only exists if the categories are ordered. Pie only when the
 * amount column's header says the rows are parts of one whole, every value is
 * a positive part, and there are at least two rows to split; everything else
 * stays a bar. The machine path never invents a kind the table does not earn.
 */
export function buildChartContent(
  payload: TablePayload & { sourceFilename?: string },
): ChartBuild | null {
  const sheet = buildSheetContent(payload);
  if (!sheet || sheet.rows.length > 8) return null;
  const rows = sheet.rows.map(({ label, amount }) => ({ label: label.slice(0, 32), value: amount }));
  const title = sheet.title === "Data sheet" ? "Data chart" : sheet.title;
  const timeOrdered = rows.length >= 3 && rows.every((r) => TIME_LABEL_RE.test(r.label.trim()));
  // A pie claims the rows sum to a meaningful whole, so every value must be a
  // real part of one: zero earns no slice and falls back to a bar. Negatives
  // never reach here — parseAmountCell refuses them and buildSheetContent
  // refuses the whole table when any row's amount is missing or negative.
  const partToWhole =
    rows.length >= 2 && rows.every((r) => r.value > 0) && PART_TO_WHOLE_HEADER_RE.test(sheet.amountHeader);
  const kind: ChartBuild["kind"] = partToWhole ? "pie" : timeOrdered ? "line" : "bar";
  return { kind, title, rows };
}