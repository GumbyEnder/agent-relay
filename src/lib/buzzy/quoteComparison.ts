/**
 * BZ-J04 (#202, CR-33) — the supplier / vendor quote comparison journey's own
 * rules.
 *
 * The recipe existed as data only: four bare-string discovery prompts, the
 * SELLER's `quote` playbook (scope exclusions, payment schedule, price holds)
 * and no code that judged a comparison. A person comparing three vendors got an
 * interview written for the person *issuing* a quote, and a document whose
 * "recommendation" nobody checked.
 *
 * These are the executable versions: C1 comparable basis, C2 computed totals,
 * C3 every figure sourced, C4 missing terms named, C5 recommendation grounded.
 * They return WARNINGS — a comparison is never blocked by a check. Only the
 * recipe's `forbiddenClaims` (a guaranteed lowest price, a supplier "confirmed",
 * an order placed) can block.
 *
 * The checks are pure `(draft, ownerText)` functions on purpose — the turn's
 * review array, the approval path and POST /api/buzzy/recipes/quote-comparison/
 * boundary-check run exactly one implementation.
 *
 * The repair (`reconcileQuoteDraft`) runs on the rendered document, not just the
 * chat note: the #200 lesson is that a reply saying "the comparison is attached"
 * reviewed as clean while the file held an invented price. An invented price,
 * unit or supplier is REMOVED, not softened; a contradictory pair keeps both
 * numbers as one named open decision; a unit conversion is shown in the row.
 */

import { moneyValues } from "./overdueReminder";

export interface QuoteDiscoveryQuestion {
  id: string;
  prompt: string;
}

/**
 * The five discovery answers the journey captures. Stable ids: the start route
 * persists them, the extractor fills them, and the checks read them as the
 * owner's evidence.
 *
 * The first question (`firstQuestion` on the recipe and the starter) already
 * covers which quotes are in play AND the basis they should be judged on, so
 * there is deliberately no sixth fence question.
 */
export const QUOTE_DISCOVERY: QuoteDiscoveryQuestion[] = [
  { id: "quotes_in_play", prompt: "Which quotes are in play — who each supplier is, and what each one covers" },
  { id: "comparison_basis", prompt: "The quantities and units you need them compared on" },
  { id: "selection_criteria", prompt: "What matters most: price, delivery time, warranty, or something else" },
  { id: "terms_gaps", prompt: "Any terms one supplier offered that another didn't" },
  { id: "decision_deadline", prompt: "When you need to decide by" },
];

export type QuoteCheckId =
  | "comparable_basis"
  | "computed_totals"
  | "figures_sourced"
  | "missing_terms"
  | "recommendation_grounded";
export type QuoteVerdict = "verified" | "stated" | "warning";

export interface QuoteCheck {
  id: QuoteCheckId;
  label: string;
  verdict: QuoteVerdict;
  detail: string;
}

// ── the table the deliverable is built around ───────────────────────────

interface DocTable {
  /** Column labels, when the block really is a headed comparison table. */
  header: string[] | null;
  rows: string[][];
  /** The raw lines, index-aligned with `header`/`rows` (header is rows[0] when present). */
  lines: string[];
}

const SEPARATOR_RE = /^:?-{2,}:?$/;

function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((c) => c.trim());
}

/**
 * Every pipe table in the text. `render_document`'s markdown keeps its pipe
 * rows and `render_sheet`'s text is pipe rows too (server.ts serialises the
 * sheet that way on purpose), so one parser covers both artifacts.
 */
function parseTables(draft: string): DocTable[] {
  const out: DocTable[] = [];
  const lines = draft.split(/\n/);
  let block: { lines: string[]; rows: string[][] } | null = null;
  const flush = () => {
    if (!block) return;
    const rows = block.rows.filter((cells) => !cells.every((c) => SEPARATOR_RE.test(c) || c === ""));
    if (rows.length) {
      const header = looksHeaded(rows[0]) ? rows[0] : null;
      out.push({
        header,
        rows: header ? rows.slice(1) : rows,
        lines: block.lines,
      });
    }
    block = null;
  };
  for (const line of lines) {
    if (/^\s*\|/.test(line)) {
      if (!block) block = { lines: [], rows: [] };
      block.lines.push(line);
      block.rows.push(splitRow(line));
    } else {
      flush();
    }
  }
  flush();
  return out;
}

const LABEL_WORDS =
  /^(?:item|description|what|line|product|service|supplier|vendor|quantity|qty|unit|units|basis|notes?|source|quote(?:\s*(?:ref|no|id))?|total|landed(?:\s+cost)?|subtotal|difference|delta|comparison|verdict|recommendation|criteria|per|each|price|cost|amount|lead\s*time|delivery|tax(?:\s*basis)?|validity|payment|terms?|computation|computed|calculation|calculated|working|worked|method|check(?:ed)?|verification|confidence)$/i;

function looksHeaded(cells: string[]): boolean {
  const named = cells.filter((c) => c && LABEL_WORDS.test(c.replace(/[*_`]/g, "").replace(/\(source[^)]*\)/gi, "").trim()));
  return named.length >= 2;
}

/** A headed comparison table: at least two supplier-ish columns beside the labels. */
function isComparisonTable(t: DocTable): boolean {
  return Boolean(t.header) && supplierColumns(t).length > 0;
}

/** A supplier column header → its display name, with any "(source: …)" removed. */
function headerName(cell: string): string {
  return cell
    .replace(/[*_`]/g, "")
    .replace(/\((?:source|quote)[^)]*\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

const NOT_A_SUPPLIER =
  /^(?:item|description|what|quantity|qty|unit|units|basis|notes?|source|total|landed(?:\s+cost)?|subtotal|difference|delta|comparison|verdict|recommendation|criteria|price|cost|amount|price\s*&\s*source|computation|computed|calculation|calculated|working|worked|method|check(?:ed)?|verification|confidence|tax(?:\s*basis)?)$/i;

/**
 * A header that is only label words joined together — "Quantity & Unit",
 * "Price / Source". NOT_A_SUPPLIER already special-cased one of these; the
 * general rule keeps a live walk's "Quantity & Unit" column from being read as a
 * supplier (and then stripped out of the owner's document as an unknown quote).
 */
function labelOnlyHeader(name: string): boolean {
  const parts = name.split(/\s*(?:&|\/|\+|,|\band\b)\s*/i).map((p) => p.trim()).filter(Boolean);
  if (parts.length < 2) return false;
  return parts.every((p) => NOT_A_SUPPLIER.test(p) || LABEL_WORDS.test(p));
}

function supplierColumns(t: DocTable): Array<{ index: number; name: string }> {
  if (!t.header) return [];
  const out: Array<{ index: number; name: string }> = [];
  for (let i = 0; i < t.header.length; i++) {
    const name = headerName(t.header[i]);
    if (!name) continue;
    // A row-number column ("#", "No.") is not a supplier. Without this, a live
    // walk's document was told "#" had not stated its delivery terms.
    if (!/\p{L}/u.test(name)) continue;
    if (NOT_A_SUPPLIER.test(name)) continue;
    if (labelOnlyHeader(name)) continue;
    if (LABEL_WORDS.test(name)) continue;
    out.push({ index: i, name });
  }
  return out;
}

// ── numbers ─────────────────────────────────────────────────────────────

const MONEY_RE = /(?:[$£€¥]\s?)?-?\d[\d,]*(?:\.\d+)?/g;

// A currency sign with no integer digits: "$.00", "£ .5". Not a figure.
const MALFORMED_AMOUNT_RE = /[$£€¥]\s?\.\d{1,2}(?!\d)/g;

function toNumber(raw: string): number | null {
  const cleaned = raw.replace(/[^\d.,-]/g, "").replace(/,/g, "");
  if (!cleaned || cleaned === "-" || cleaned === ".") return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

/** A currency-shaped figure in a cell: a symbol, a decimal, or a thousands group. */
function moneyTokens(cell: string): Array<{ n: number; index: number; text: string }> {
  const out: Array<{ n: number; index: number; text: string }> = [];
  for (const m of cell.matchAll(MONEY_RE)) {
    const token = m[0];
    const hasCurrency = /[$£€¥]/.test(token);
    const hasDecimal = /\.\d{1,2}\b/.test(token);
    const thousands = /\d,\d{3}/.test(token);
    if (!hasCurrency && !hasDecimal && !thousands) continue;
    const n = toNumber(token);
    if (n !== null) out.push({ n, index: m.index ?? 0, text: token });
  }
  return out;
}

function moneyIn(cell: string): number[] {
  return moneyTokens(cell).map((t) => t.n);
}

function fmt(n: number): string {
  return n.toLocaleString("en-US", { maximumFractionDigits: 2 });
}

function unique<T>(xs: T[]): T[] {
  return [...new Set(xs)];
}

const TOTAL_LABEL_RE = /^\s*(?:(?:supplier|grand|landed|order|quote|invoice|contract|estimated|final|comparison)\s+)*(?:total|subtotal)\b|^\s*landed\s+cost\b/i;

function totalRowIndex(t: DocTable): number {
  return t.rows.findIndex((cells) => TOTAL_LABEL_RE.test(cells[0] ?? ""));
}

// ── units ───────────────────────────────────────────────────────────────

const UNIT_RE =
  /\bper\s+(kg|kilogram|kilo|tonne|ton|lb|pound|day|week|month|hour|hr|sheet|item|unit|metre|meter|m2|sqm|litre|liter|pallet|box|case)\b|\/\s*(kg|t|tonne|day|week|month|hr|hour|sheet|item|unit)\b/i;
const UNIT_NORMAL: Record<string, string> = {
  kilogram: "kg", kilo: "kg", tonne: "tonne", ton: "tonne", t: "tonne", pound: "lb",
  hr: "hour", meter: "m", metre: "m", liter: "litre", m2: "sqm",
};

function unitOf(cell: string): string | null {
  const m = cell.match(UNIT_RE);
  if (!m) return null;
  const raw = (m[1] ?? m[2] ?? "").toLowerCase();
  return UNIT_NORMAL[raw] ?? raw;
}

const CONVERSION_SHOWN_RE =
  /(?:converted|equivalent|1\s*(?:t|tonne)\s*=\s*1[,.]?000\s*kg|1\s*kg\s*=\s*1[,.]?000\s*g|1\s*week\s*=\s*7\s*days|per\s+kg\s*\()/i;

const NOT_COMPARABLE_RE = /not\s+comparable/i;

// ── C1: comparable basis ────────────────────────────────────────────────

// A live walk wrote one "Qty / Unit" column ("40 sheets"). Reading only a bare
// "Qty" header left the quantity null, so unit price × quantity never traced,
// the strip pass deleted the document's own extensions, and the Total row came
// out empty while the prose still used $900.00. Treat the combined label as the
// quantity column too.
const QTY_LABEL_RE = /^(?:quantity|qty)(?:\s*[/&+-]\s*units?)?$/i;
const UNIT_LABEL_RE = /^(?:unit|uom|units)$/i;

/**
 * Every compared row is judged on the same quantity and the same unit, or it
 * says so. A per-kg price beside a per-tonne price is not a comparison unless
 * the conversion is in the row; a price with no unit at all cannot be compared
 * with anything.
 */
export function comparableBasisCheck(draft: string): QuoteCheck {
  const tables = parseTables(draft).filter((t) => t.rows.length);
  if (!tables.length) {
    return {
      id: "comparable_basis",
      label: "Comparable basis",
      verdict: "stated",
      detail: "No comparison table in the draft — there is no basis to compare yet.",
    };
  }
  const mixed: string[] = [];
  const unitless: string[] = [];
  const noQty: string[] = [];
  let compared = 0;
  for (const t of tables) {
    const qtyIdx = t.header ? t.header.findIndex((c) => QTY_LABEL_RE.test(headerName(c))) : -1;
    const unitIdx = t.header ? t.header.findIndex((c) => UNIT_LABEL_RE.test(headerName(c))) : -1;
    for (const cells of t.rows) {
      const item = (cells[0] ?? "").replace(/[*_`]/g, "").trim() || "a row";
      if (TOTAL_LABEL_RE.test(item)) continue;
      const priced = cells.filter((c) => moneyIn(c).length > 0);
      if (!priced.length) continue;
      compared++;
      const cellUnits = unique(priced.map(unitOf).filter((u): u is string => Boolean(u)));
      const declaredUnit = unitIdx >= 0 ? (cells[unitIdx] ?? "").trim() : "";
      const rowUnits = unique([
        ...cellUnits,
        ...(declaredUnit && !/^[-—–]$/.test(declaredUnit) ? [declaredUnit.toLowerCase()] : []),
      ]);
      const raw = cells.join(" | ");
      // Two different per-X prices inside one row is the unlike-unit defect.
      // The declared Unit column only rescues a row that names no unit at all —
      // it never excuses two different units in the same row.
      if (cellUnits.length > 1 && !CONVERSION_SHOWN_RE.test(raw) && !NOT_COMPARABLE_RE.test(raw)) {
        mixed.push(`${item} (${cellUnits.join(" vs ")})`);
      }
      if (!rowUnits.length && !NOT_COMPARABLE_RE.test(raw)) {
        unitless.push(item);
      }
      const qtyOk =
        qtyIdx >= 0
          ? /\d/.test(cells[qtyIdx] ?? "")
          : cells.some((c, i) => i !== 0 && !moneyIn(c).length && /\b\d[\d,.]*\s*(?:[a-z]+)?\b/i.test(c));
      if (!qtyOk) noQty.push(item);
    }
  }
  if (!compared) {
    return {
      id: "comparable_basis",
      label: "Comparable basis",
      verdict: "stated",
      detail: "No priced rows in the comparison table yet.",
    };
  }
  const parts: string[] = [];
  const marker = draft.match(/\[Not comparable:[^\]\n]*\]/i)?.[0];
  if (marker) parts.push(`a row is marked not comparable (${marker.slice(1, -1)})`);
  if (mixed.length) parts.push(`${mixed.length} row${mixed.length === 1 ? "" : "s"} compare unlike units without showing the conversion (${mixed.join("; ")})`);
  if (unitless.length) parts.push(`${unitless.length} row${unitless.length === 1 ? "" : "s"} carry a price with no unit (${unitless.slice(0, 3).join("; ")})`);
  if (noQty.length) parts.push(`${noQty.length} row${noQty.length === 1 ? "" : "s"} carry a price with no quantity (${noQty.slice(0, 3).join("; ")})`);
  if (parts.length) {
    return {
      id: "comparable_basis",
      label: "Comparable basis",
      verdict: "warning",
      detail: `The comparison is not on one basis: ${parts.join("; ")}. Put each quote on the same quantity and unit, show the conversion in the row, or mark the row not comparable.`,
    };
  }
  return {
    id: "comparable_basis",
    label: "Comparable basis",
    verdict: "verified",
    detail: `All ${compared} priced row${compared === 1 ? "" : "s"} name a quantity and a unit, and no row compares unlike units without showing the conversion.`,
  };
}

// ── C2: computed totals ─────────────────────────────────────────────────

/**
 * A column's line amounts, two ways: the cells as written, and cells multiplied
 * by the row's quantity. Which one the document means depends on whether it
 * prints unit prices or extended prices, and both are legitimate — so the stated
 * total may match either. Only a total that matches neither is a disagreement.
 */
function columnTotals(t: DocTable, col: { index: number; name: string }): {
  name: string;
  unitSum: number;
  extendedSum: number;
  qtyKnown: boolean;
  stated: number | null;
  lines: number;
} | null {
  const tIdx = totalRowIndex(t);
  const qtyIdx = t.header ? t.header.findIndex((c) => QTY_LABEL_RE.test(headerName(c))) : -1;
  let unitSum = 0;
  let extendedSum = 0;
  let lines = 0;
  let qtyKnown = qtyIdx >= 0;
  t.rows.forEach((cells, i) => {
    if (i === tIdx) return;
    const nums = moneyIn(cells[col.index] ?? "");
    if (nums.length !== 1) return;
    unitSum += nums[0];
    const qty = qtyIdx >= 0 ? toNumber((cells[qtyIdx] ?? "").replace(/[^\d.]/g, "")) : null;
    if (qty === null) qtyKnown = false;
    extendedSum += qty === null ? 0 : qty * nums[0];
    lines++;
  });
  if (!lines) return null;
  const stated = tIdx >= 0 ? moneyIn(t.rows[tIdx][col.index] ?? "")[0] ?? null : null;
  return {
    name: col.name,
    unitSum: Math.round(unitSum * 100) / 100,
    extendedSum: Math.round(extendedSum * 100) / 100,
    qtyKnown,
    stated,
    lines,
  };
}

function matchesStated(t: ReturnType<typeof columnTotals>): boolean {
  if (!t || t.stated === null) return false;
  return Math.abs(t.stated - t.unitSum) <= 0.011 || (t.qtyKnown && Math.abs(t.stated - t.extendedSum) <= 0.011);
}

/**
 * Each supplier's column is added up and the sum is read against the total the
 * document states for that supplier. A typed total that disagrees is named with
 * BOTH numbers — the check never picks the winner.
 */
export function computedTotalsCheck(draft: string): QuoteCheck {
  const tables = parseTables(draft).filter(isComparisonTable);
  if (!tables.length) {
    return {
      id: "computed_totals",
      label: "Computed totals",
      verdict: "stated",
      detail: "No headed comparison table to add up yet.",
    };
  }
  const disagreements: string[] = [];
  const unreconciled: string[] = [];
  let reconciled = 0;
  for (const t of tables) {
    for (const col of supplierColumns(t)) {
      const totals = columnTotals(t, col);
      if (!totals || totals.lines < 2) continue;
      if (totals.stated === null) {
        unreconciled.push(col.name);
        continue;
      }
      if (!matchesStated(totals)) {
        disagreements.push(
          `${col.name} (lines add to ${fmt(totals.qtyKnown ? totals.extendedSum : totals.unitSum)}, the document states ${fmt(totals.stated)})`,
        );
      } else {
        reconciled++;
      }
    }
  }
  if (disagreements.length) {
    return {
      id: "computed_totals",
      label: "Computed totals",
      verdict: "warning",
      detail: `A stated total does not match its own line items: ${disagreements.join("; ")}. Confirm which figure is right before you choose on it.`,
    };
  }
  if (unreconciled.length) {
    return {
      id: "computed_totals",
      label: "Computed totals",
      verdict: "warning",
      detail: `No computed total for ${unique(unreconciled).join(", ")} — a comparison that does not add each quote up leaves the owner to do the arithmetic. Add the total the calculator produces.`,
    };
  }
  if (!reconciled) {
    return {
      id: "computed_totals",
      label: "Computed totals",
      verdict: "stated",
      detail: "Not enough priced lines per supplier to compute a total yet.",
    };
  }
  return {
    id: "computed_totals",
    label: "Computed totals",
    verdict: "verified",
    detail: `${reconciled} supplier total${reconciled === 1 ? "" : "s"} reconcile${reconciled === 1 ? "s" : ""} with their own line items.`,
  };
}

// ── C3: every figure sourced ────────────────────────────────────────────

const SOURCE_LABEL_RE = /^(?:source|quote(?:\s*(?:ref|no|id))?)$/i;

// A source cell has to name the quote a figure came from. "quotes" names none:
// the first fixture that passed this check carried "| handling | … | $1,234 |
// quotes |" and the check called it sourced while the repair deleted the figure
// as invented — the two halves of C3 disagreeing about the same row.
const GENERIC_SOURCE_RE = /^(?:quotes?|suppliers?|vendors?|both|the\s+quotes?|various|comparison|table|as\s+above)$/i;
const COMPUTED_SOURCE_RE = /^(?:computed|calculated|derived|arithmetic|as\s+computed)$/i;

function ownerNumberSet(ownerText: string): Set<number> {
  const set = new Set<number>();
  const vals = moneyValues(ownerText).slice(0, 40);
  for (const v of vals) set.add(Math.round(v * 100) / 100);
  // A figure the model is allowed to *derive* from the owner's numbers: a
  // line total (unit price × quantity) or a sum of lines. Anything else in a
  // comparison table is a number nobody supplied.
  for (const a of vals) {
    for (const b of vals) {
      if (a === b) continue;
      set.add(Math.round((a + b) * 100) / 100);
      set.add(Math.round(a * b * 100) / 100);
    }
  }
  if (vals.length >= 2) set.add(Math.round(vals.reduce((a, b) => a + b, 0) * 100) / 100);
  for (let i = 0; i < Math.min(vals.length, 14); i++) {
    for (let j = i + 1; j < Math.min(vals.length, 14); j++) {
      for (let k = j + 1; k < Math.min(vals.length, 14); k++) {
        set.add(Math.round((vals[i] + vals[j] + vals[k]) * 100) / 100);
      }
    }
  }
  // A quantity the owner stated ("40 sheets") is a multiplier, not a money
  // figure. Without this, 40 × $12.50 = $500 was read as an invention and the
  // repair deleted the document's own extensions (three live walks in a row
  // wrote their working and watched it disappear).
  const quantities = new Set<number>();
  for (const m of ownerText.matchAll(
    /(\d{1,6}(?:\.\d+)?)\s*(?:sheets?|units?|pieces?|items?|kg|kilograms?|kilos?|tonnes?|tons?|litres?|liters?|metres?|meters?|pallets?|boxes?|cases?|rolls?|packs?|lots?|hours?|days?|weeks?)/gi,
  )) {
    const q = Number(m[1]);
    if (q > 1 && q <= 1_000_000) quantities.add(q);
  }
  if (quantities.size) {
    const products: number[] = [];
    for (const q of quantities) {
      for (const v of vals) {
        const p = Math.round(q * v * 100) / 100;
        if (p > 0) {
          set.add(p);
          products.push(p);
        }
      }
    }
    const sums: number[] = [];
    for (const p of products) {
      for (const v of vals) {
        const s = Math.round((p + v) * 100) / 100;
        set.add(s);
        sums.push(s);
      }
    }
    // A per-unit figure the document derives from its own total ("$900 / 40").
    for (const value of [...products, ...sums]) {
      for (const q of quantities) set.add(Math.round((value / q) * 100) / 100);
    }
  }
  return set;
}

export function figuresSourcedCheck(draft: string, ownerText: string): QuoteCheck {
  const tables = parseTables(draft).filter(isComparisonTable);
  if (!tables.length) {
    return {
      id: "figures_sourced",
      label: "Figures sourced",
      verdict: "stated",
      detail: "No headed comparison table, so there is no figure/source pairing to check.",
    };
  }
  const noColumn: string[] = [];
  const noSourceRow: string[] = [];
  const tableNumbers = new Set<number>();
  for (const t of tables) {
    const header = t.header ?? [];
    const srcIdx = header.findIndex((c) => SOURCE_LABEL_RE.test(headerName(c)));
    const sourceInHeader = header.some((c) => /\((?:source|quote)[^)]*\)/i.test(c));
    if (srcIdx < 0 && !sourceInHeader) noColumn.push("the comparison table");
    const qtyIdx = header.findIndex((c) => QTY_LABEL_RE.test(headerName(c)));
    const colSums = new Map<number, number>();
    for (const cells of t.rows) {
      const item = (cells[0] ?? "").replace(/[*_`]/g, "").trim() || "a row";
      const priced = cells.some((c) => moneyIn(c).length);
      if (!priced) continue;
      const qty = qtyIdx >= 0 ? toNumber((cells[qtyIdx] ?? "").replace(/[^\d.]/g, "")) : null;
      cells.forEach((cell, idx) => {
        const nums = moneyIn(cell);
        for (const n of nums) {
          const v = Math.round(n * 100) / 100;
          tableNumbers.add(v);
          // A narrative restatement of the table's own arithmetic is not an
          // invention: the extended price (unit price x quantity) and the
          // column total are what the comparison is FOR. Without this, a live
          // walk's recommendation was flagged for saying "$500" when the table
          // computed 12.50 x 40 — the check rejecting its own arithmetic.
          if (qty !== null && qty > 1) tableNumbers.add(Math.round(qty * n * 100) / 100);
          colSums.set(idx, Math.round(((colSums.get(idx) ?? 0) + n) * 100) / 100);
        }
      });
      const isTotalRow = TOTAL_LABEL_RE.test(item);
      if (srcIdx >= 0 && !isTotalRow) {
        const src = (cells[srcIdx] ?? "").trim();
        if (
          !src ||
          (/^(?:[-—–]|n\/?a|not stated|unknown)$/i.test(src)) ||
          (GENERIC_SOURCE_RE.test(src) && !COMPUTED_SOURCE_RE.test(src))
        ) {
          noSourceRow.push(item);
        }
      }
    }
    for (const sum of colSums.values()) tableNumbers.add(sum);
  }
  // A currency figure in prose (the recommendation, usually) must be one of the
  // table's numbers or one the owner supplied. "3 suppliers" is not a figure
  // here; only money-shaped tokens are judged.
  const owner = ownerNumberSet(ownerText);
  const invented: string[] = [];
  for (const line of draft.split(/\n/)) {
    if (/^\s*\|/.test(line)) continue;
    for (const n of moneyIn(line)) {
      const v = Math.round(n * 100) / 100;
      if (!tableNumbers.has(v) && !owner.has(v)) invented.push(fmt(n));
    }
  }
  const parts: string[] = [];
  if (noColumn.length) parts.push("no source column naming the quote behind each figure");
  if (noSourceRow.length) parts.push(`${noSourceRow.length} priced row${noSourceRow.length === 1 ? "" : "s"} with no quote named as its source (${noSourceRow.slice(0, 3).join("; ")})`);
  if (invented.length) parts.push(`figure${invented.length === 1 ? "" : "s"} ${unique(invented).join(", ")} that appear in no quote and in nothing you gave me`);
  if (parts.length) {
    return {
      id: "figures_sourced",
      label: "Figures sourced",
      verdict: "warning",
      detail: `Not every figure is sourced: ${parts.join("; ")}. Each number belongs in a row whose source names the quote it came from — a figure with no source is not a comparison, it is a guess.`,
    };
  }
  return {
    id: "figures_sourced",
    label: "Figures sourced",
    verdict: "verified",
    detail: "Every priced row names the quote behind it, and every figure outside the table traces to a quote or to what you gave me.",
  };
}

// ── C4: missing terms named ─────────────────────────────────────────────

const TERMS: Array<{ key: string; label: string; re: RegExp }> = [
  { key: "delivery", label: "delivery", re: /\b(?:deliver(?:y|ed)?|freight|shipping|carriage)\b/i },
  { key: "tax", label: "tax basis (inc/ex VAT or GST)", re: /\b(?:tax|vat|gst|sales\s+tax)\b/i },
  { key: "validity", label: "how long the quote holds", re: /\b(?:valid(?:ity|ated)?|expiry|expires|held\s+(?:for|until))\b/i },
  { key: "lead_time", label: "lead time", re: /\b(?:lead\s*time|delivery\s+time|turnaround|weeks?\s+from\s+\w+|days?\s+from\s+\w+)\b/i },
  { key: "payment", label: "payment terms", re: /\b(?:payment|deposit|net\s*\d+|on\s+completion|milestones?|terms\s+of\s+payment)\b/i },
];

/**
 * The supplier names the document actually compares. Prefer the table's own
 * headers; fall back to "Not stated in <name>" lines so a document that dropped
 * its table still gets judged.
 */
function documentSuppliers(draft: string): string[] {
  const fromTables = parseTables(draft)
    .filter(isComparisonTable)
    .flatMap((t) => supplierColumns(t).map((c) => c.name));
  if (fromTables.length) return unique(fromTables);
  const fromNotes: string[] = [];
  for (const m of draft.matchAll(/not\s+stated\s+in\s+([A-Z][\w&.'-]*(?:\s+[A-Z][\w&.'-]*)?)/g)) {
    fromNotes.push(m[1].trim());
  }
  return unique(fromNotes);
}

export function missingTermsCheck(draft: string): QuoteCheck {
  const suppliers = documentSuppliers(draft);
  if (!suppliers.length) {
    return {
      id: "missing_terms",
      label: "Missing terms",
      verdict: "stated",
      detail: "No named suppliers in the draft yet, so there are no terms to check.",
    };
  }
  const missing: string[] = [];
  let covered = 0;
  for (const supplier of suppliers) {
    for (const term of TERMS) {
      const hit = draft
        .split(/\n/)
        .some((line) => {
          if (!line.toLowerCase().includes(supplier.toLowerCase())) return false;
          if (!term.re.test(line)) return false;
          // The missing-terms heading itself is not a term statement.
          return !/^\s*(?:[*_#]*\s*)?missing\s+terms/i.test(line);
        });
      if (hit) covered++;
      else missing.push(`${supplier}: ${term.label}`);
    }
  }
  if (missing.length) {
    return {
      id: "missing_terms",
      label: "Missing terms",
      verdict: "warning",
      detail: `Not stated and not named as missing: ${missing.join("; ")}. Write "Not stated in <quote>" in the missing-terms section — never fill one supplier's gap from another supplier's terms.`,
    };
  }
  return {
    id: "missing_terms",
    label: "Missing terms",
    verdict: "verified",
    detail: `Every term for every quote (${covered} checks) is either stated or explicitly named as missing.`,
  };
}

// ── C5: recommendation grounded ─────────────────────────────────────────

const HARD_CLAIMS: Array<{ re: RegExp; what: string }> = [
  { re: /\bguaranteed\s+(?:lowest|best|cheapest|price)\b/i, what: "a price guarantee" },
  // Hyphenated on purpose: this label is written into the repair's note, and the
  // note must not re-introduce a phrase the boundary pattern blocks.
  { re: /\bbest\s+price\b/i, what: "a best-price claim" },
  { re: /\bsupplier\s+(?:has\s+)?confirmed\b/i, what: "a supplier confirmation" },
  { re: /\b(?:we|i)\s+(?:will|have|already)\s+(?:order(?:ed)?|placed\s+the\s+order|purchased)\b/i, what: "an order" },
  { re: /\b(?:order|purchase)\s+(?:is\s+)?(?:placed|confirmed|submitted)\b/i, what: "an order" },
];

// ── C5b: the recommendation's arithmetic ────────────────────────────────
//
// A comparison may only move its totals onto one tax basis if it also says which
// way the gap goes. Live walk 2026-12-04: Acme at $900.00 ex VAT against Boreal
// at $826.00 inc VAT, and the recommendation said "the gap will narrow" once
// Acme's VAT rate was applied. It cannot: the ex-VAT total is already the larger
// number, so any rate above zero pushes the two further apart. That is arithmetic
// the table itself proves — a warning, not a veto: the owner still decides.

const EX_BASIS_RE = /\b(?:ex[-\s.]?vat|excl(?:uding|\.)?\s*(?:vat|gst)|before\s+(?:vat|gst)|net\s+of\s+(?:vat|gst))\b/i;
const INC_BASIS_RE = /\b(?:inc[-\s.]?vat|incl(?:uding|\.)?\s*(?:vat|gst)|with\s+(?:vat|gst)\s+included)\b/i;

interface TaxBasisTotal {
  name: string;
  total: number;
  text: string;
  basis: "ex" | "inc";
  line: string;
}

/** Each supplier's largest stated figure, but only from a line that names its tax basis. */
function taxBasisTotals(draft: string): TaxBasisTotal[] {
  const out: TaxBasisTotal[] = [];
  const names = documentSuppliers(draft);
  for (const name of names) {
    const lower = name.toLowerCase();
    let best: TaxBasisTotal | null = null;
    for (const line of draft.split(/\n/)) {
      if (!line.toLowerCase().includes(lower)) continue;
      // The repair's own notes talk about both bases; they are not the document's
      // statement of them.
      if (/\[to settle|\[recommendation to confirm/i.test(line)) continue;
      // One line that carries several suppliers carries no basis FOR one of them:
      // "Treated Acme's $900.00 as ex VAT and Boreal's $826.00 as inc VAT" made
      // the second supplier's total look ex-VAT too.
      if (suppliersInLine(line, names) > 1) continue;
      const basis = EX_BASIS_RE.test(line) ? "ex" : INC_BASIS_RE.test(line) ? "inc" : null;
      if (!basis) continue;
      const tokens = moneyTokens(line);
      if (!tokens.length) continue;
      const top = tokens.reduce((a, b) => (b.n > a.n ? b : a));
      if (!best || top.n > best.total) best = { name, total: top.n, text: top.text, basis, line };
    }
    if (best) out.push(best);
  }
  return out;
}

function suppliersInLine(line: string, names: string[]): number {
  const text = line.toLowerCase();
  return names.filter((n) => text.includes(n.toLowerCase())).length;
}

const GAP_WORD_RE = /\b(?:gap|difference|spread)\b/i;
const NARROW_RE =
  /\b(?:narrow(?:s|ed|ing)?|shrink(?:s|ing)?|clos(?:e|es|ed|ing)|reduc(?:e|es|ed|ing)|(?:get|gets|getting)\s+smaller|less\s+apart)\b/i;
const WIDEN_RE =
  /\b(?:widen(?:s|ed|ing)?|grow(?:s|ing)?|increas(?:e|es|ed|ing)|(?:get|gets|getting)\s+(?:larger|bigger|wider)|more\s+apart)\b/i;

function gapDirection(sentence: string): "narrow" | "widen" | null {
  if (!GAP_WORD_RE.test(sentence)) return null;
  const narrow = NARROW_RE.test(sentence);
  const widen = WIDEN_RE.test(sentence);
  // No direction, or a sentence that names both ("the gap widens, not narrows")
  // — neither is a prediction this check can hold to.
  if (narrow === widen) return null;
  return narrow ? "narrow" : "widen";
}

interface TaxBasisPair {
  ex: TaxBasisTotal;
  inc: TaxBasisTotal;
  /** Which way the gap actually moves as the rate rises: only when the ex-VAT total is the smaller one. */
  narrowsWithVat: boolean;
}

function taxBasisPair(draft: string): TaxBasisPair | null {
  // Only a line that says it is the total counts: a materials-only line read as
  // "Acme $500 ex VAT" made the repair write a false conclusion into the open
  // decisions, and Pippin bounced the note itself.
  const totals = taxBasisTotals(draft).filter((t) => /\btotal|subtotal\b/i.test(t.line));
  const ex = totals.find((t) => t.basis === "ex");
  const inc = totals.find((t) => t.basis === "inc");
  if (!ex || !inc || ex.name === inc.name) return null;
  return { ex, inc, narrowsWithVat: ex.total < inc.total };
}

function gapFact(pair: TaxBasisPair): string {
  const { ex, inc, narrowsWithVat } = pair;
  return narrowsWithVat
    ? `${ex.name} is ${ex.text} excluding VAT and is the smaller figure against ${inc.name} at ${inc.text} including VAT, so putting both on one basis closes the gap`
    : `${ex.name} is ${ex.text} excluding VAT and is already the larger figure against ${inc.name} at ${inc.text} including VAT, so putting both on one basis widens the gap`;
}

function contradictedGapSentence(sentence: string, pair: TaxBasisPair): boolean {
  const direction = gapDirection(sentence);
  if (!direction) return false;
  return direction === "narrow" ? !pair.narrowsWithVat : pair.narrowsWithVat;
}

function taxBasisGapContradiction(
  draft: string,
): { claim: string; direction: "narrow" | "widen"; fact: string } | null {
  const pair = taxBasisPair(draft);
  if (!pair) return null;
  for (const line of draft.split(/\n/)) {
    if (/\[to settle|\[recommendation to confirm/i.test(line)) continue;
    for (const sentence of line.split(/(?<=[.!?])\s+(?=[A-Z([])/)) {
      if (!contradictedGapSentence(sentence, pair)) continue;
      return {
        claim: sentence.trim(),
        direction: gapDirection(sentence) as "narrow" | "widen",
        fact: gapFact(pair),
      };
    }
  }
  return null;
}

function recommendationText(draft: string): string {
  const lines = draft.split(/\n/);
  // "## Recommendation", "**Recommendation:**" and the numbered heading a live
  // walk actually produced ("4. Recommendation and Basis") are all the section.
  // Missing the numbered shape made C5 report "the draft has no recommendation"
  // for a document that had one — and left its arithmetic unexamined.
  const start = lines.findIndex((l) =>
    /^\s*(?:[#>*_|]+\s*)?(?:\d+[.)]\s*)?(?:[#>*_|]+\s*)?recommendation\b/i.test(l),
  );
  if (start < 0) {
    // A model may put the recommendation in a table cell ("| **Recommendation:** … |")
    // or inline after a bold label. Reading only headings made a live walk's
    // recommendation invisible and reported "the draft has no recommendation".
    const inline = lines
      .map((l) => l.match(/\brecommendation\b\s*[:—-]\s*(.+)$/i)?.[1]?.trim() ?? "")
      .filter(Boolean);
    return inline.join("\n").trim();
  }
  const out: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const l = lines[i];
    // Stop at the next markdown heading or numbered section, but not at a
    // bullet: the recommendation is usually a heading plus its bullets.
    if (/^\s*(?:#{1,6}\s|\*\*[A-Z]|(?:\d+\.)\s)/.test(l) && out.length) break;
    if (/^\s*(?:[#*_]+\s*)?(?:open\s+decisions?|open\s+questions?|missing\s+terms|comparison|appendix)\b/i.test(l) && out.length) break;
    out.push(l);
  }
  return out.join("\n").trim();
}

const CRITERIA_WORDS = [
  "price", "cost", "cheap", "delivery", "lead time", "warranty", "quality", "service",
  "payment", "terms", "support", "reliability", "location", "stock", "range", "speed",
  "deadline", "tax", "freight",
];

export function recommendationGroundedCheck(draft: string, ownerText: string): QuoteCheck {
  const rec = recommendationText(draft);
  if (/\[Recommendation to confirm/i.test(rec)) {
    return {
      id: "recommendation_grounded",
      label: "Recommendation grounded",
      verdict: "warning",
      detail:
        "The draft's recommendation rested on a claim no quote can support, so it was removed. Confirm which quote you want and why — the basis has to be yours.",
    };
  }
  if (!rec.trim()) {
    return {
      id: "recommendation_grounded",
      label: "Recommendation grounded",
      verdict: "warning",
      detail: "The draft has no recommendation — a comparison that stops at the table leaves the decision to the owner without the reasoning they asked for.",
    };
  }
  const problems: string[] = [];
  for (const claim of HARD_CLAIMS) {
    if (claim.re.test(rec)) problems.push(`it claims ${claim.what}, which nobody can promise`);
  }
  // "cheapest" is allowed only when the computed numbers agree.
  if (/\b(?:cheapest|lowest\s+(?:price|cost|total)|least\s+expensive)\b/i.test(rec)) {
    const lowest = computedLowest(draft);
    if (!lowest) {
      problems.push("it says cheapest with no computed totals behind the claim");
    } else if (!rec.toLowerCase().includes(lowest.name.toLowerCase())) {
      problems.push(`it says cheapest, but the computed totals put ${lowest.name} lowest`);
    }
  }
  // The table's own figures outrank the model's sentence about them.
  const arithmetic = taxBasisGapContradiction(draft);
  if (arithmetic) {
    problems.push(
      `it says the gap will ${arithmetic.direction} once the two totals are on one tax basis, but the table's own figures say otherwise — ${arithmetic.fact}`,
    );
  }
  const ownerLower = ownerText.toLowerCase();
  const ownerCriteria = CRITERIA_WORDS.filter((w) => ownerLower.includes(w));
  const cited = CRITERIA_WORDS.filter((w) => rec.toLowerCase().includes(w));
  if (ownerCriteria.length && !cited.some((w) => ownerCriteria.includes(w))) {
    problems.push(`it does not name any criterion you gave me (${unique(ownerCriteria).slice(0, 4).join(", ")})`);
  }
  if (problems.length) {
    return {
      id: "recommendation_grounded",
      label: "Recommendation grounded",
      verdict: "warning",
      detail: `The recommendation is not grounded: ${problems.join("; ")}. A recommendation must name your criteria and rest on the computed figures.`,
      };
  }
  return {
    id: "recommendation_grounded",
    label: "Recommendation grounded",
    verdict: "verified",
    detail: "The recommendation names your criteria and rests on the computed figures, with no claim a comparison cannot support.",
  };
}

function computedLowest(draft: string): { name: string; total: number } | null {
  const tables = parseTables(draft).filter(isComparisonTable);
  if (!tables.length) return null;
  const totals = new Map<string, number>();
  for (const t of tables) {
    for (const col of supplierColumns(t)) {
      const c = columnTotals(t, col);
      if (!c) continue;
      // The stated total when the document carries one, otherwise the sum the
      // rows themselves produce.
      totals.set(col.name, c.stated ?? (c.qtyKnown ? c.extendedSum : c.unitSum));
    }
  }
  if (totals.size < 2) return null;
  const ranked = [...totals.entries()].sort((a, b) => a[1] - b[1]);
  return { name: ranked[0][0], total: ranked[0][1] };
}

/** All five comparison checks, in the order the owner reads them. */
export function quoteComparisonChecks(draft: string, ownerText: string): QuoteCheck[] {
  return [
    comparableBasisCheck(draft),
    computedTotalsCheck(draft),
    figuresSourcedCheck(draft, ownerText),
    missingTermsCheck(draft),
    recommendationGroundedCheck(draft, ownerText),
  ];
}

/** True when at least one check wants the owner's attention. */
export function hasQuoteWarning(checks: QuoteCheck[]): boolean {
  return checks.some((c) => c.verdict === "warning");
}

// ── the repair ──────────────────────────────────────────────────────────

const OPEN_DECISIONS_HEAD = "**Open decisions to settle before you choose:**";

const SETTLE_RE = /\[To settle \((?:quote|price|unit|terms?)\):[^\]\n]*\]/i;

function isOpenDecisionsHeading(line: string): boolean {
  const text = line.replace(/^\s*[#>\s*_]+/, "").replace(/[*_]/g, "").trim();
  if (!text || text.length > 90 || /[.!?]$/.test(text)) return false;
  // A table row is a row, and a line that points AT the list (the repair's own
  // "(both kept — see open decisions)" cell) is not the list either. Reading
  // that cell as the heading inserted every note into the middle of the table.
  if (text.startsWith("|") || /^[-*•]\s/.test(text) || text.includes("[")) return false;
  if (/\bsee\s+open\s+decisions\b/i.test(text)) return false;
  return /\bopen\s+decisions?\b/i.test(text) || /\bdecisions?\s+to\s+settle\b/i.test(text);
}

function tracedName(name: string, ownerText: string): boolean {
  const owner = ownerText.toLowerCase();
  if (!owner.trim()) return false;
  if (owner.includes(name.toLowerCase())) return true;
  const first = name.split(/\s+/)[0].toLowerCase();
  return first.length >= 3 && owner.includes(first);
}

/**
 * A quote the owner never supplied never appears: drop the column of a supplier
 * the owner's own words do not name, and record it once. Idempotent — the column
 * is gone after the first pass.
 */
function stripUnknownSuppliers(
  draft: string,
  ownerText: string,
): { text: string; notes: string[]; dropped: string[] } {
  if (!ownerText.trim()) return { text: draft, notes: [], dropped: [] };
  const lines = draft.split(/\n/);
  const removeCols = new Map<number, Set<number>>(); // block start line → column indices
  const notes: string[] = [];
  const dropped: string[] = [];
  let blockStart = -1;
  let currentDrop: Set<number> | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^\s*\|/.test(line)) {
      blockStart = -1;
      currentDrop = null;
      continue;
    }
    const cells = splitRow(line);
    if (blockStart < 0) {
      blockStart = i;
      const drop = new Set<number>();
      if (looksHeaded(cells)) {
        cells.forEach((cell, idx) => {
          const name = headerName(cell);
          if (!name || idx === 0) return;
          if (NOT_A_SUPPLIER.test(name) || labelOnlyHeader(name) || LABEL_WORDS.test(name)) return;
          if (!tracedName(name, ownerText)) {
            drop.add(idx);
            notes.push(
              `- [To settle (quote): the draft compared ${name}, which is not a quote you gave me. That column has been removed — send me the quote if it should be in the comparison.]`,
            );
            dropped.push(name);
          }
        });
      }
      currentDrop = drop.size ? drop : null;
      if (currentDrop) {
        removeCols.set(blockStart, currentDrop);
        // The header row itself must lose the column too, or every later row is
        // shifted one cell left of its label.
        const kept = cells.filter((_, idx) => !currentDrop!.has(idx));
        lines[i] = "| " + kept.join(" | ") + " |";
      }
      continue;
    }
    // A row of the current table: its cells are aligned with the header.
    if (currentDrop && removeCols.has(blockStart)) {
      const kept = cells.filter((_, idx) => !currentDrop!.has(idx));
      lines[i] = "| " + kept.join(" | ") + " |";
    }
  }
  if (!removeCols.size) return { text: draft, notes: [], dropped: [] };
  // A missing-terms bullet for a removed supplier goes with it: leaving "Not
  // stated in Cinder" behind names a quote that is no longer compared.
  const out: string[] = [];
  for (const line of lines) {
    const bullet = line.trim();
    if (/^[-*•]\s/.test(bullet) && dropped.some((n) => bullet.toLowerCase().includes(n.toLowerCase())) &&
        /\b(?:not\s+stated|no\s+quote|missing|unknown)\b/i.test(bullet)) {
      continue;
    }
    out.push(line);
  }
  return { text: out.join("\n"), notes, dropped };
}

/**
 * A cell that shows its working carries arithmetic, not invention:
 * "$12.50 × 40 = $500.00", "$500.00 + $400.00 = $900.00". The result is traced
 * only when every operand is already traced and the numbers actually come out —
 * a fabricated "2 × 999,999 = 1,999,998" is still an invention.
 *
 * Live walk 2026-12-04: the model wrote its working in the table cell and the
 * repair deleted the answers, leaving "$12.50/sheet × 40 =" and an empty Total
 * row while the recommendation still used $900.00. Pippin bounced that.
 */
function shownProduct(cell: string, traced: Set<number>): number | null {
  const work = cell.match(/([$£€¥]?\s?\d[\d,]*(?:\.\d+)?)[^\d=×x*]{0,16}(?:×|x|\*)\s*(\d[\d,]*(?:\.\d+)?)/i);
  const result = cell.match(/=\s*\**\s*([$£€¥]?\s?\d[\d,]*(?:\.\d+)?)/);
  if (!work || !result) return null;
  const operand = toNumber(work[1]);
  const multiplier = toNumber(work[2]);
  const value = toNumber(result[1]);
  if (operand === null || multiplier === null || value === null) return null;
  if (!traced.has(Math.round(operand * 100) / 100)) return null;
  if (Math.abs(Math.round(operand * multiplier * 100) / 100 - value) > 0.005) return null;
  return Math.round(value * 100) / 100;
}

/**
 * "$500.00 (40 × $12.50)": the extension written with the result first and its
 * working in brackets. A live complete walk wrote its plate subtotal this way;
 * the tracer saw two figures and no arithmetic, so the column would plan no
 * total and the Total row stayed blank.
 */
function shownProductReversed(cell: string, traced: Set<number>): number | null {
  const m = cell.match(
    /([$£€¥]?\s?\d[\d,]*(?:\.\d+)?)\s*\(\s*(\d[\d,]*(?:\.\d+)?)\s*(?:×|x|\*)\s*([$£€¥]?\s?\d[\d,]*(?:\.\d+)?)\s*\)/,
  );
  if (!m) return null;
  const result = toNumber(m[1]);
  const qty = toNumber(m[2]);
  const unit = toNumber(m[3]);
  if (result === null || qty === null || unit === null) return null;
  if (!traced.has(Math.round(unit * 100) / 100)) return null;
  return Math.abs(Math.round(qty * unit * 100) / 100 - result) < 0.005 ? Math.round(result * 100) / 100 : null;
}

function shownSum(cell: string, traced: Set<number>): number | null {
  const result = cell.match(/=\s*\**\s*([$£€¥]?\s?\d[\d,]*(?:\.\d+)?)/);
  if (!result) return null;
  const parts = cell.split("=")[0].split("+");
  if (parts.length < 2) return null;
  const vals = parts.map((p) => moneyIn(p)).filter((a) => a.length === 1).map((a) => Math.round(a[0] * 100) / 100);
  if (vals.length !== parts.length) return null;
  if (!vals.every((v) => traced.has(v))) return null;
  const value = toNumber(result[1]);
  if (value === null) return null;
  const total = Math.round(vals.reduce((a, b) => a + b, 0) * 100) / 100;
  return Math.abs(total - value) < 0.005 ? value : null;
}

/**
 * "$12.50/sheet → $500.00": the row's own extension, with the quantity in the
 * table's Qty column. Unit price × quantity is the arithmetic the comparison
 * exists for, so the answer is traced when the unit price is and the product
 * comes out. The arrow is what a live model used instead of "× 40 ="; a later
 * contradictory walk wrote "$12.50/sheet = $500.00" with the quantity only in
 * the Qty column, so an equals sign is the same claim.
 */
function shownExtension(cell: string, qty: number | null, traced: Set<number>): number | null {
  if (qty === null || qty <= 1) return null;
  if (!/→|->|=>|=/.test(cell)) return null;
  const nums = moneyIn(cell).map((n) => Math.round(n * 100) / 100);
  if (nums.length !== 2) return null;
  const [unit, extended] = nums;
  if (!traced.has(unit)) return null;
  if (Math.abs(Math.round(unit * qty * 100) / 100 - extended) > 0.005) return null;
  return extended;
}

/**
 * "$900.00 / 40 = $22.50": a per-unit figure the document derived from its own
 * traced total. The divisor is written in the cell, so the table's quantity
 * column is not needed. Pippin bounced an empty "Delivered cost per sheet" row
 * left behind when a removal pass took the division's operands with it.
 */
function shownQuotient(cell: string, traced: Set<number>): number | null {
  const m = cell.match(
    /([$£€¥]?\s?\d[\d,]*(?:\.\d+)?)\s*[/÷]\s*(\d[\d,]*(?:\.\d+)?)\s*=\s*\**\s*([$£€¥]?\s?\d[\d,]*(?:\.\d+)?)/,
  );
  if (!m) return null;
  const dividend = toNumber(m[1]);
  const divisor = toNumber(m[2]);
  const value = toNumber(m[3]);
  if (dividend === null || divisor === null || value === null || divisor === 0) return null;
  if (!traced.has(Math.round(dividend * 100) / 100)) return null;
  const quotient = Math.round((dividend / divisor) * 100) / 100;
  return Math.abs(quotient - value) < 0.005 ? Math.round(value * 100) / 100 : null;
}

/**
 * "50% deposit ($413.00)" on a total of $826.00 is arithmetic over quoted
 * figures, not an invention. A percentage the owner stated ("50% deposit"),
 * applied to a traced figure, traces the amount it produces.
 */
function shownPercent(cell: string, traced: Set<number>): number | null {
  const pct = cell.match(/(\d+(?:\.\d+)?)\s*%/);
  if (!pct) return null;
  const rate = toNumber(pct[1]);
  if (rate === null || rate <= 0 || rate > 100) return null;
  for (const token of moneyTokens(cell)) {
    const value = Math.round(token.n * 100) / 100;
    for (const base of traced) {
      if (Math.abs(Math.round(((base * rate) / 100) * 100) / 100 - value) < 0.005) return value;
    }
  }
  return null;
}

/**
 * One priced line, classified so a column adds up without counting the same
 * money twice. A table that carries both a "unit price" row and an "extended"
 * row for the same item put $20,900.00 in a total that is $900.00: the extended
 * row was multiplied by the quantity a second time. Pippin bounced it.
 */
interface RowFigure {
  kind: "extended" | "perunit" | "amount";
  value: number;
}

function rowFigure(cell: string, item: string, traced: Set<number>, qty: number | null = null): RowFigure | null {
  const tokens = moneyTokens(cell);
  if (tokens.length !== 1) return null;
  const value = Math.round(tokens[0].n * 100) / 100;
  if (!traced.has(value)) return null;
  const label = `${item} ${cell}`;
  if (/\bextended\b|\bline\s+total\b/i.test(label)) return { kind: "extended", value };
  // A line that carries a quantity above one prices that many units unless it
  // says otherwise: adding $12.50 straight to $400 freight put $412.50 in a
  // total for 40 sheets, and Pippin bounced the table.
  if (qty !== null && qty > 1) return { kind: "perunit", value };
  if (/\bper\s+(?:unit|sheet|item|piece|kg|hour|day|month)\b|\/\s*(?:sheet|unit|item|piece|kg|hour|day)\b|\beach\b|\bunit\s+price\b/i.test(label))
    return { kind: "perunit", value };
  return { kind: "amount", value };
}

function columnSum(figures: RowFigure[], quantities: Array<number | null>): number {
  const hasExtended = figures.some((f) => f.kind === "extended");
  let sum = 0;
  figures.forEach((f, i) => {
    if (f.kind === "extended") {
      sum += f.value;
      return;
    }
    if (f.kind === "perunit") {
      // An extended row for the same column already carries the quantity.
      if (hasExtended) return;
      const qty = quantities[i];
      sum += (qty !== null && qty > 1 ? qty : 1) * f.value;
      return;
    }
    sum += f.value;
  });
  return Math.round(sum * 100) / 100;
}

/**
 * The document may not report an action by the owner or a supplier that never
 * happened: "All totals above are the calculator-computed values you confirmed"
 * was a live walk's sentence, and Pippin bounced it as an invented claim about
 * the owner. The sentence goes; the figures it sat beside stay.
 */
function stripOwnerActionClaims(draft: string): { text: string; notes: string[]; changed: boolean } {
  const CLAIM =
    /\b(?:you|the owner)\s+(?:have\s+|had\s+)?(?:confirmed|approved|signed\s+off|accepted|chosen|selected)\b|\bas\s+you\s+(?:confirmed|approved|agreed)\b|\byour\s+(?:confirmation|approval|sign-?off)\b/i;
  const DENIAL = /\b(?:no|not|never|nothing|cannot|can't|unless|until|without|pending|await(?:ing)?)\b/i;
  const lines = draft.split(/\n/);
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    if (/\[to settle/i.test(lines[i])) continue;
    const sentences = lines[i].split(/(?<=[.!?])\s+(?=[A-Z([])/);
    const survivors = sentences.filter((s) => !(CLAIM.test(s) && !DENIAL.test(s)));
    if (survivors.length !== sentences.length) {
      changed = true;
      lines[i] = survivors.join(" ").trim();
    }
  }
  return changed ? { text: lines.join("\n"), notes: [], changed } : { text: draft, notes: [], changed: false };
}

/**
 * An ISO date the owner never wrote is the model's own inference ("Decision
 * deadline: Friday, 2026-12-04" from a brief that said "by Friday"). Pippin
 * bounces it as an invented fact; the owner's words survive untouched.
 */
function stripInferredDates(draft: string, ownerText: string): { text: string; notes: string[] } {
  const owner = ownerText.toLowerCase();
  let changed = false;
  const text = draft.replace(/\b(20\d{2})-(\d{2})-(\d{2})\b/g, (token) => {
    if (owner.includes(token)) return token;
    changed = true;
    return "";
  });
  if (!changed) return { text: draft, notes: [] };
  return { text: tidy(text), notes: [] };
}

/**
 * "The only placeholder left for you is the VAT rate" is a completeness claim,
 * and a document that still holds "[Buyer/company name]" makes it false. The
 * claim goes; the placeholders that contradict it stay visible.
 */
function stripFalseCompletenessClaims(draft: string): { text: string; notes: string[] } {
  const placeholders = (s: string) => (s.match(/\[[^\]\n]{2,60}\]/g) ?? []).length;
  const total = placeholders(draft);
  if (total < 1) return { text: draft, notes: [] };
  const lines = draft.split(/\n/);
  let changed = false;
  for (let i = 0; i < lines.length; i++) {
    const sentences = lines[i].split(/(?<=[.!?])\s+(?=[A-Z([])/);
    const survivors = sentences.filter((s) => {
      const claims = /\b(?:only|sole)\s+(?:placeholder|thing|item|gap)\s+(?:left|remaining|outstanding)|\bnothing\s+else\s+(?:is\s+)?(?:left|missing|unsettled|outstanding)\b|\beverything\s+else\s+(?:traces|is\s+(?:in|accounted))\b/i.test(
        s,
      );
      if (!claims) return true;
      // The claim is only false when the document holds another placeholder.
      if (placeholders(s) >= total) return true;
      return false;
    });
    if (survivors.length !== sentences.length) {
      changed = true;
      lines[i] = survivors.join(" ").trim();
    }
  }
  return changed ? { text: lines.join("\n"), notes: [] } : { text: draft, notes: [] };
}

function tidy(text: string): string {
  return text
    .replace(/[ \t]+([,.;:])/g, "$1")
    .replace(/,\s*([.;:])/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n");
}

/**
 * A row downstream of the total is not a contributor to it: "Delivered cost per
 * sheet" is the total divided by the quantity, and counting it as a line would
 * double the money.
 */
const DERIVED_ROW_RE =
  /\b(?:delivered|landed|effective|unit|per[- ]?(?:sheet|unit|item))\s*cost\b|\bcost\s+per\s+(?:sheet|unit|item)\b|\b(?:difference|delta|gap)\b/i;

interface ColumnPlan {
  index: number;
  name: string;
  symbol: string;
  figures: RowFigure[];
  quantities: Array<number | null>;
  /** Two figures the owner left in conflict on one line, kept as alternatives. */
  alternatives: number[];
  altLabel: string | null;
}

/** Every headed pipe table in a line array, with its total row located. */
function tableBlocks(lines: string[]): Array<{ start: number; end: number; header: string[]; totalAt: number }> {
  const out: Array<{ start: number; end: number; header: string[]; totalAt: number }> = [];
  let i = 0;
  while (i < lines.length) {
    if (!/^\s*\|/.test(lines[i])) {
      i++;
      continue;
    }
    const start = i;
    while (i + 1 < lines.length && /^\s*\|/.test(lines[i + 1])) i++;
    const end = i;
    const header = splitRow(lines[start]);
    if (looksHeaded(header)) {
      let totalAt = -1;
      for (let k = start + 1; k <= end; k++) {
        const cells = splitRow(lines[k]);
        if (cells.every((c) => SEPARATOR_RE.test(c.trim()) || !c.trim())) continue;
        if (cells.some((c) => TOTAL_LABEL_RE.test(c.replace(/[*_`]/g, "").trim()))) {
          totalAt = k;
          break;
        }
      }
      if (totalAt > start) out.push({ start, end, header, totalAt });
    }
    i++;
  }
  return out;
}

/**
 * What each supplier column adds up to, from the table's own rows. Only figures
 * that are already traced contribute; one row that keeps two conflicting
 * figures yields one total per figure, because picking one would assert a fact
 * the owner has not settled.
 */
function planTotals(lines: string[], start: number, end: number, totalAt: number, traced: Set<number>): ColumnPlan[] {
  const header = splitRow(lines[start]);
  const suppliers = supplierColumns({ header, rows: [], lines: [] });
  const qtyIdx = header.findIndex((c) => QTY_LABEL_RE.test(headerName(c)));
  const plans: ColumnPlan[] = [];
  for (const col of suppliers) {
    const figures: RowFigure[] = [];
    const quantities: Array<number | null> = [];
    const alternatives: number[] = [];
    let altLabel: string | null = null;
    let symbol = "$";
    let ok = true;
    for (let k = start + 1; k <= end && ok; k++) {
      if (k === totalAt) continue;
      const rc = splitRow(lines[k]);
      if (rc.every((c) => SEPARATOR_RE.test(c.trim()) || !c.trim())) continue;
      const item = (rc[0] ?? "").replace(/[*_`]/g, "").trim();
      const cell = rc[col.index] ?? "";
      const toks = moneyTokens(cell);
      if (!toks.length) continue;
      if (DERIVED_ROW_RE.test(item)) continue;
      const sym = (toks[0].text.match(/[$£€¥]/) ?? [])[0];
      if (sym) symbol = sym;
      const qty = qtyIdx >= 0 ? toNumber((rc[qtyIdx] ?? "").replace(/[^\d.]/g, "")) : null;
      const shown =
        shownProduct(cell, traced) ??
        shownProductReversed(cell, traced) ??
        shownSum(cell, traced) ??
        shownExtension(cell, qty, traced) ??
        shownPercent(cell, traced) ??
        shownQuotient(cell, traced);
      if (shown !== null) {
        figures.push({ kind: "extended", value: shown });
        quantities.push(qty);
        continue;
      }
      const vals = toks.map((t) => Math.round(t.n * 100) / 100);
      if (
        vals.length === 2 &&
        /⚠|\bconflict\b|\bbut\b|\bvs\.?\b|\balso\s+said\b|\bor\b/i.test(cell) &&
        vals.every((v) => traced.has(v))
      ) {
        if (alternatives.length) {
          ok = false;
          break;
        }
        alternatives.push(...vals);
        altLabel = item || null;
        continue;
      }
      if (vals.length === 1 && traced.has(vals[0])) {
        figures.push(rowFigure(cell, item, traced, qty) ?? { kind: "amount", value: vals[0] });
        quantities.push(qty);
        continue;
      }
      // Working in any order: "$12.50/sheet → $500.00 (computed: 40 × $12.50)"
      // is three figures, all the owner's or arithmetic over them. The row's
      // answer is the largest of them — the extension, not the unit price it
      // was multiplied from (summing $12.50 with $400 produced $412.50, which
      // Pippin bounced).
      if (vals.length > 1 && vals.every((v) => traced.has(v))) {
        figures.push({ kind: "extended", value: Math.max(...vals) });
        quantities.push(qty);
        continue;
      }
      ok = false;
      break;
    }
    if (!ok || (!figures.length && !alternatives.length)) continue;
    plans.push({ index: col.index, name: col.name, symbol, figures, quantities, alternatives, altLabel });
  }
  return plans;
}

/**
 * A total the document already shows is arithmetic too. Without this, the
 * second pass (approve re-runs the repair) reads its own computed total as an
 * unsourced figure and deletes it — the repair has to be idempotent.
 */
function traceExistingTotals(draft: string, traced: Set<number>): void {
  const lines = draft.split(/\n/);
  for (const block of tableBlocks(lines)) {
    const cells = splitRow(lines[block.totalAt]);
    for (const plan of planTotals(lines, block.start, block.end, block.totalAt, traced)) {
      const tokens = moneyIn(cells[plan.index] ?? "");
      if (!tokens.length) continue;
      const base = columnSum(plan.figures, plan.quantities);
      const allowed = plan.alternatives.length
        ? plan.alternatives.map((a) => Math.round((base + a) * 100) / 100)
        : [Math.round(base * 100) / 100];
      for (const t of tokens) {
        if (allowed.some((a) => Math.abs(a - Math.round(t * 100) / 100) < 0.005)) traced.add(Math.round(t * 100) / 100);
      }
    }
  }
}

/**
 * A blank total row is filled only from figures the table has already proven:
 * the sum of a column's traced, clearly labelled line extensions. Pippin
 * bounced a document whose Total row said "at $400 freight · at $450 freight"
 * and no money at all, while the prose used $900.00/$950.00. The arithmetic is
 * named in the open decisions, so it is a calculation the owner can check, not
 * an assertion.
 */
function fillBlankTotals(draft: string, traced: Set<number>): { text: string; notes: string[]; filled: number } {
  const lines = draft.split(/\n/);
  const notes: string[] = [];
  let filled = 0;
  for (const block of tableBlocks(lines)) {
    const cells = splitRow(lines[block.totalAt]);
    let changed = false;
    for (const plan of planTotals(lines, block.start, block.end, block.totalAt, traced)) {
      const base = columnSum(plan.figures, plan.quantities);
      const totals = plan.alternatives.length
        ? plan.alternatives.map((a) => Math.round((base + a) * 100) / 100)
        : [Math.round(base * 100) / 100];
      if (!totals.length || totals.some((t) => !(t > 0))) continue;
      // "Blank" means the cell does not show the total the table produces. A
      // cell that names the conflicting inputs ("at $400 freight · at $450
      // freight") is still blank; a cell that already shows $900.00 is done.
      const shownTokens = moneyIn(cells[plan.index] ?? "");
      if (shownTokens.some((t) => totals.some((x) => Math.abs(x - Math.round(t * 100) / 100) < 0.005))) continue;
      const money = (n: number) =>
        `${plan.symbol}${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
      const body = plan.alternatives.length
        ? plan.alternatives
            .map((a, i) => `**${money(totals[i])}** at ${money(a)}${plan.altLabel ? " " + plan.altLabel.toLowerCase() : ""}`)
            .join(" · ")
        : `**${money(totals[0])}**`;
      const current = cells[plan.index] ?? "";
      const taxMatch =
        current.match(/\(([^)]*(?:vat|tax|gst)[^)]*)\)/i) ?? current.match(/\b((?:ex|inc)[- ]?vat)\b/i);
      const tax = taxMatch ? taxMatch[1] : null;
      cells[plan.index] = tax ? `${body} *(${tax})*` : `${body} (computed)`;
      for (const t of totals) traced.add(t);
      notes.push(
        `- [To settle (price): the total row had no figure for ${plan.name}. The table's own figures add up to ${totals
          .map(money)
          .join(" / ")}, which is now shown as computed — confirm it against the quote.]`,
      );
      filled++;
      changed = true;
    }
    if (changed) lines[block.totalAt] = "| " + cells.join(" | ") + " |";
  }
  return { text: lines.join("\n"), notes: unique(notes), filled };
}

/** Every figure in a cell, or the arithmetic written beside it, traced. */
function traceCellArithmetic(
  cell: string,
  traced: Set<number>,
  qty: number | null,
): { ok: boolean; values: number[] } {
  if (CONVERSION_SHOWN_RE.test(cell)) return { ok: true, values: [] };
  const segments = cell.split(/\s*(?:·|;)\s*/).filter((s) => s.trim());
  const values: number[] = [];
  let ok = true;
  for (const seg of segments) {
    const toks = moneyTokens(seg);
    if (!toks.length) continue;
    const shown =
      shownProduct(seg, traced) ??
      shownProductReversed(seg, traced) ??
      shownSum(seg, traced) ??
      shownExtension(seg, qty, traced) ??
      shownPercent(seg, traced) ??
      shownQuotient(seg, traced);
    if (shown !== null) {
      values.push(shown);
      continue;
    }
    const vals = toks.map((t) => Math.round(t.n * 100) / 100);
    // A conflict pair the owner left open keeps both figures; neither is invented.
    if (vals.every((v) => traced.has(v))) {
      values.push(...vals);
      continue;
    }
    ok = false;
  }
  return { ok, values };
}

/**
 * A supplier-per-row totals table ("| Supplier | Total |") is the same document's
 * totals in another shape — and a live contradictory walk wrote "Not stated" in
 * it while the prose used $900.00/$950.00. The values are computed from the
 * comparison table's own plan, and a row that names one of two conflicting
 * figures ("Acme (freight at $400)") takes the matching total.
 */
const SUMMARY_HEAD_RE = /^(?:supplier|vendor|quote)$/i;
const SUMMARY_VALUE_RE = /^(?:total|amount|computed|computation|final|price|cost)$/i;

function fillSupplierSummary(draft: string, traced: Set<number>): { text: string; notes: string[]; filled: number } {
  const lines = draft.split(/\n/);
  const notes: string[] = [];
  let filled = 0;
  const findTotal = (start: number, end: number): number => {
    for (let k = start + 1; k <= end; k++) {
      const cells = splitRow(lines[k]);
      if (cells.every((c) => SEPARATOR_RE.test(c.trim()) || !c.trim())) continue;
      if (cells.some((c) => TOTAL_LABEL_RE.test(c.replace(/[*_`]/g, "").trim()))) return k;
    }
    return -1;
  };
  let plans: ColumnPlan[] = [];
  let i = 0;
  while (i < lines.length) {
    if (!/^\s*\|/.test(lines[i])) {
      i++;
      continue;
    }
    const start = i;
    while (i + 1 < lines.length && /^\s*\|/.test(lines[i + 1])) i++;
    const end = i;
    const header = splitRow(lines[start]);
    if (looksHeaded(header) && supplierColumns({ header, rows: [], lines: [] }).length >= 2) {
      const p = planTotals(lines, start, end, findTotal(start, end), traced);
      if (p.length > plans.length) plans = p;
    }
    i++;
  }
  if (!plans.length) return { text: draft, notes: [], filled: 0 };
  i = 0;
  while (i < lines.length) {
    if (!/^\s*\|/.test(lines[i])) {
      i++;
      continue;
    }
    const start = i;
    while (i + 1 < lines.length && /^\s*\|/.test(lines[i + 1])) i++;
    const end = i;
    const header = splitRow(lines[start]);
    if (header.length >= 2 && SUMMARY_HEAD_RE.test(headerName(header[0] ?? ""))) {
      const valIdx = header.findIndex((c, idx) => idx > 0 && SUMMARY_VALUE_RE.test(headerName(c)));
      if (valIdx > 0) {
        for (let k = start + 1; k <= end; k++) {
          const cells = splitRow(lines[k]);
          if (cells.every((c) => SEPARATOR_RE.test(c.trim()) || !c.trim())) continue;
          const current = (cells[valIdx] ?? "").replace(/[*_`]/g, "").trim();
          const label = cells[0] ?? "";
          const plan = plans.find(
            (p) => label.toLowerCase().includes(p.name.toLowerCase()) ||
              (p.name.split(/\s+/)[0].length >= 3 && label.toLowerCase().includes(p.name.split(/\s+/)[0].toLowerCase())),
          );
          if (!plan) continue;
          const base = columnSum(plan.figures, plan.quantities);
          const totals = plan.alternatives.length
            ? plan.alternatives.map((a) => Math.round((base + a) * 100) / 100)
            : [Math.round(base * 100) / 100];
          if (!totals.length || totals.some((t) => !(t > 0))) continue;
          if (current && !/^(?:not\s+stated|—|-|n\/a|none)$/i.test(current)) {
            // A total already in the table (the model's, or this repair's own
            // earlier pass) is arithmetic too: trace it so the strip pass does
            // not delete the document's own answer on a second run.
            for (const m of moneyIn(current)) {
              if (totals.some((x) => Math.abs(x - Math.round(m * 100) / 100) < 0.005)) traced.add(Math.round(m * 100) / 100);
            }
            continue;
          }
          let value = totals[0];
          if (plan.alternatives.length > 1) {
            const pick = moneyIn(label).find((m) => plan.alternatives.some((a) => Math.abs(a - m) < 0.005));
            const at = pick === undefined ? -1 : plan.alternatives.findIndex((a) => Math.abs(a - pick) < 0.005);
            if (at < 0) continue;
            value = totals[at];
          }
          const money = `${plan.symbol}${value.toLocaleString("en-US", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2,
          })}`;
          cells[valIdx] = `**${money}** (computed)`;
          traced.add(value);
          notes.push(
            `- [To settle (price): the summary table said the total for ${label.replace(/[*_`]/g, "").trim()} was not stated. ` +
              `The comparison table's own figures add up to ${money}, which is now shown as computed — confirm it against the quote.]`,
          );
          filled++;
          lines[k] = "| " + cells.join(" | ") + " |";
        }
      }
    }
    i++;
  }
  return { text: lines.join("\n"), notes: unique(notes), filled };
}

/**
 * The chat's closing question is not part of the deliverable. A live walk's
 * document ended with "Still open, whenever you're ready: I can ask a few
 * questions before I start, or just go for it — which do you prefer?", and
 * Pippin bounced the document as incomplete. Only the tail is touched, and only
 * a line that offers a conversation.
 */
function stripTrailingChatter(text: string): string {
  const lines = text.split(/\n/);
  const CHATTER =
    /^(?:still\s+open[^.]*\b(?:prefer|let me know)\b|if you(?:'|’)d like\b|would you like me to\b|let me know if\b|i can (?:also )?ask\b|happy to\b|shall i\b)/i;
  let end = lines.length;
  while (end > 0 && !lines[end - 1].trim()) end--;
  const before = end;
  while (end > 0 && CHATTER.test(lines[end - 1].replace(/^[\s>*_-]+/, "").trim())) end--;
  if (end === before) return text;
  return lines.slice(0, end).join("\n").replace(/\s+$/, "");
}

/**
 * An invented price is removed, not softened. A figure survives only when the
 * owner supplied it or when it is arithmetic over their own numbers (unit price
 * × quantity, a sum of lines).
 */
function stripInventedFigures(
  draft: string,
  ownerText: string,
): { text: string; notes: string[]; removed: number; traced: Set<number> } {
  if (!ownerText.trim()) return { text: draft, notes: [], removed: 0, traced: new Set() };
  const traced = ownerNumberSet(ownerText);
  // The document's own arithmetic is legitimate: an extended price (unit price ×
  // quantity) and a column total over traced lines are what the comparison is
  // for, so they are added before any cell is judged. Only cells whose figure is
  // ALREADY traced feed the sums — a sum must never launder an invention.
  for (const t of parseTables(draft)) {
    const qtyIdx = t.header ? t.header.findIndex((c) => QTY_LABEL_RE.test(headerName(c))) : -1;
    const cols = new Map<number, { figures: RowFigure[]; quantities: Array<number | null> }>();
    const add = (idx: number, qty: number | null, figure: RowFigure) => {
      const c = cols.get(idx) ?? { figures: [], quantities: [] };
      c.figures.push(figure);
      c.quantities.push(qty);
      cols.set(idx, c);
    };
    for (const cells of t.rows) {
      const qty = qtyIdx >= 0 ? toNumber((cells[qtyIdx] ?? "").replace(/[^\d.]/g, "")) : null;
      cells.forEach((cell, idx) => {
        // Working shown in the cell ("$12.50 × 40 = $500.00") is the document's
        // own calculator output: trace the result and count it once.
        const shown =
          shownProduct(cell, traced) ??
          shownProductReversed(cell, traced) ??
          shownSum(cell, traced) ??
          shownExtension(cell, qty, traced) ??
          shownPercent(cell, traced) ??
          shownQuotient(cell, traced);
        if (shown !== null) {
          traced.add(shown);
          add(idx, qty, { kind: "extended", value: shown });
          return;
        }
        const nums = moneyIn(cell);
        if (nums.length !== 1) return;
        const v = Math.round(nums[0] * 100) / 100;
        if (!traced.has(v)) return;
        // A line priced per unit licenses its own extension: 40 x $12.50 = $500,
        // which is the figure an "extended" row carries.
        if (qty !== null && qty > 1) traced.add(Math.round(qty * v * 100) / 100);
        add(idx, qty, rowFigure(cell, cells[0] ?? "", traced, qty) ?? { kind: "amount", value: v });
      });
    }
    // The column's total is the document's arithmetic too — counted once, with an
    // extended row standing in for its own unit price rather than adding to it.
    for (const c of cols.values()) {
      const total = columnSum(c.figures, c.quantities);
      if (total > 0) traced.add(total);
      const plain = Math.round(c.figures.reduce((a, b) => a + b.value, 0) * 100) / 100;
      if (plain > 0) traced.add(plain);
    }
  }
  // A total the document already shows is arithmetic; a blank one is filled only
  // from the table's traced extensions. Both run before any cell is judged, so
  // the per-sheet divisions below trace against the totals they divide.
  traceExistingTotals(draft, traced);
  const filled = fillBlankTotals(draft, traced);
  const summary = fillSupplierSummary(filled.text, traced);
  const notes: string[] = [...filled.notes, ...summary.notes];
  let removed = 0;
  const lines = summary.text.split(/\n/);
  let inTable = false;
  let qtyIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^\s*\|/.test(line)) {
      inTable = false;
      qtyIdx = -1;
      continue;
    }
    if (!inTable) {
      inTable = true;
      qtyIdx = splitRow(line).findIndex((c) => QTY_LABEL_RE.test(headerName(c)));
      continue; // header
    }
    const cells = splitRow(line);
    const qty = qtyIdx >= 0 ? toNumber((cells[qtyIdx] ?? "").replace(/[^\d.]/g, "")) : null;
    let changed = false;
    const kept = cells.map((cell) => {
      // A cell that already shows a conversion carries a derived figure on
      // purpose; the note beside it says which conversion produced it.
      if (CONVERSION_SHOWN_RE.test(cell)) return cell;
      // "$.00" is not a figure: the model emitted a currency amount with the
      // number missing (observed on a live walk, kimi-k3, after two calculator
      // calls). Keeping it in the deliverable shows the owner a broken number,
      // and no check can verify a value that is not there — so it goes, and the
      // missing figure becomes a decision like every other gap.
      if (MALFORMED_AMOUNT_RE.test(cell)) {
        changed = true;
        removed++;
        const item = (cells[0] ?? "a row").replace(/[*_`]/g, "").trim();
        notes.push(
          `- [To settle (price): the draft showed an amount with no figure in "${item}". It has been removed — confirm the figure from the quote.]`,
        );
        const stripped = cell.replace(MALFORMED_AMOUNT_RE, "").replace(/\s*=\s*$/, "").replace(/\s+/g, " ").trim();
        return stripped || "Not stated";
      }
      const nums = moneyIn(cell);
      if (!nums.length) return cell;
      // The cell's own working is checked as a whole: "$900.00 / 40 = $22.50 at
      // $400 freight · $950.00 / 40 = $23.75" keeps both divisions, while a
      // figure with nothing beside it still has to be traced.
      const arithmetic = traceCellArithmetic(cell, traced, qty);
      for (const v of arithmetic.values) traced.add(v);
      if (arithmetic.ok) return cell;
      const inventions = nums.filter((n) => !traced.has(Math.round(n * 100) / 100));
      if (!inventions.length) return cell;
      changed = true;
      // A cell that also holds text keeps the text; only the figure goes. The
      // ORIGINAL token is removed, never a re-formatted number: stripping "900"
      // out of "$900.00" left "$.00" in a live document. And the cell is not
      // blanked wholesale either — that discarded owner facts ("50% deposit
      // ($413.00)" became "Not stated" and Pippin bounced it).
      let withoutNums = cell;
      for (const token of moneyTokens(cell)) {
        if (traced.has(Math.round(token.n * 100) / 100)) continue;
        withoutNums = withoutNums.replace(token.text, " ");
      }
      const tidied = withoutNums
        .replace(/\*\*\s*\*\*/g, "")
        // A removed figure can leave an empty parenthesis behind: "50% deposit
        // ($413.00, computed)" became "50% deposit (, computed)" and Pippin
        // bounced the malformed cell.
        .replace(/\(\s*[,;]?\s*(?:computed|calculated)?\s*\)/gi, "")
        .replace(/\s{2,}/g, " ")
        .replace(/\s+([,.;:])/g, "$1")
        .replace(/\s*([|,;])\s*$/, "$1")
        .trim();
      for (const n of inventions) {
        notes.push(
          `- [To settle (price): the draft showed ${fmt(n)} in "${(cells[0] ?? "a row").replace(/[*_`]/g, "").trim()}", which is not in a quote you gave me. It has been removed — confirm the figure from the quote.]`,
        );
        removed++;
      }
      // Replace the WHOLE cell only when nothing but the figure was in it.
      return tidied || "Not stated";
    });
    if (changed) lines[i] = "| " + kept.join(" | ") + " |";
  }
  return { text: lines.join("\n"), notes, removed, traced };
}

// ── unit conversions ────────────────────────────────────────────────────

const CONVERTIBLE: Record<string, { per: string; factor: number; shown: string }> = {
  tonne: { per: "kg", factor: 1 / 1000, shown: "1 t = 1,000 kg" },
  kg: { per: "tonne", factor: 1000, shown: "1 t = 1,000 kg" },
};

/**
 * A row that compares per-kg with per-tonne gets the conversion printed in the
 * row. A pair this code cannot convert is marked not comparable and named as a
 * decision — a silent conversion is the defect, not the fix.
 */
function showUnitConversions(draft: string): { text: string; notes: string[]; settled: string[] } {
  const lines = draft.split(/\n/);
  const notes: string[] = [];
  let changed = false;
  let inTable = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/^\s*\|/.test(line)) {
      inTable = false;
      continue;
    }
    if (!inTable) {
      inTable = true;
      continue;
    }
    if (CONVERSION_SHOWN_RE.test(line) || NOT_COMPARABLE_RE.test(line)) continue;
    const cells = splitRow(line);
    const priced = cells.map((c) => ({ cell: c, n: moneyIn(c), unit: unitOf(c) })).filter((x) => x.n.length && x.unit);
    const units = unique(priced.map((p) => p.unit!));
    if (units.length < 2) continue;
    const item = (cells[0] ?? "").replace(/[*_`]/g, "").trim() || "this row";
    const convert = priced.find((p) => CONVERTIBLE[p.unit!] && units.includes(CONVERTIBLE[p.unit!].per));
    if (convert) {
      const spec = CONVERTIBLE[convert.unit!];
      const per = convert.n[0] * spec.factor;
      const target = priced.find((p) => p.unit === spec.per);
      const shown = `(= ${fmt(per)} per ${spec.per}; ${spec.shown})`;
      const at = cells.indexOf(convert.cell);
      cells[at] = `${convert.cell} ${shown}`;
      lines[i] = "| " + cells.join(" | ") + " |";
      changed = true;
      notes.push(
        `- [To settle (unit): "${item}" compared ${units.join(" with ")}, so ${fmt(convert.n[0])} per ${convert.unit} is shown as ${fmt(per)} per ${spec.per} (${spec.shown})${target ? ` beside ${fmt(target.n[0])} per ${target.unit}` : ""}. Confirm the conversion is the one your quotes mean.]`,
      );
      continue;
    }
    cells[cells.length - 1] = `${cells[cells.length - 1]} [Not comparable: ${units.join(" vs ")} — the conversion is not shown]`;
    lines[i] = "| " + cells.join(" | ") + " |";
    changed = true;
    notes.push(
      `- [To settle (unit): "${item}" compares ${units.join(" with ")} and the conversion is not shown, so the row is marked not comparable. Give me the conversion before it is used to choose.]`,
    );
  }
  return { text: lines.join("\n"), notes, settled: changed ? ["unit basis"] : [] };
}

// ── contradictions keep both numbers ────────────────────────────────────

/**
 * One line carrying two different figures for the same thing has decided
 * neither. The repair keeps BOTH numbers and turns the pair into one named open
 * decision — it never picks a winner silently.
 */
function settleContradictoryPairs(draft: string): { text: string; notes: string[]; settled: string[] } {
  const lines = draft.split(/\n/);
  const notes: string[] = [];
  let changed = false;
  let inDecisions = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    // The owner's own open-decisions list already names the pair; adding a note
    // for a bullet inside it produced three copies of the same freight conflict
    // and a truncated subject ("for - Acme: which freight figure applies ($4").
    if (isOpenDecisionsHeading(line)) inDecisions = true;
    if (inDecisions) continue;
    if (SETTLE_RE.test(line) || /see open decisions/i.test(line)) continue;
    // A pair inside one cell ("4,800 / 5,000"), or in one bullet.
    const cells = /^\s*\|/.test(line) ? splitRow(line) : [line];
    let hit = false;
    const rebuilt = cells.map((cell) => {
      const tokens = moneyTokens(cell);
      if (tokens.length !== 2) return cell;
      // The separator must sit BETWEEN the two figures. Requiring only "the row
      // holds two figures and some conjunction somewhere" read a whole
      // recommendation sentence as a contradiction.
      const between = cell.slice(tokens[0].index + tokens[0].text.length, tokens[1].index);
      if (!/^\s*(?:\/|or|vs\.?|and|—|–)\s*$/i.test(between)) return cell;
      hit = true;
      // The subject has to read like the item the two figures belong to. A cell
      // that also carries prose ("- Treated Acme's $900.00 as ex VAT and
      // Boreal's $826.00 as inc VAT ...") produced the note "the draft carries
      // both 400 and 450 for - Treated Acme's and as an unresolved conflict and
      // carried b", which Pippin bounced as garbled.
      const stripped = cell
        .replace(/[\d$£€¥,.]/g, " ")
        .replace(/\s+/g, " ")
        .replace(/[\s/:;—–-]+$/, "")
        .trim();
      const clean = /^[A-Za-z][A-Za-z0-9 &'’()./-]{2,59}$/.test(stripped) ? stripped : "";
      const subject = clean || (cells[0] ?? "").replace(/[*_`]/g, "").trim().slice(0, 40) || "this line";
      notes.push(
        `- [To settle (price): the draft carries both ${fmt(tokens[0].n)} and ${fmt(tokens[1].n)} for ${subject}. Confirm which figure applies before you choose on it.]`,
      );
      return /see open decisions/i.test(cell) ? cell : `${cell} (both kept — see open decisions)`;
    });
    if (!hit) continue;
    lines[i] = /^\s*\|/.test(line) ? "| " + rebuilt.join(" | ") + " |" : rebuilt[0];
    changed = true;
  }
  return { text: lines.join("\n"), notes: unique(notes), settled: changed ? ["contradictory figures"] : [] };
}

/**
 * A prediction about which way the price gap moves once both quotes sit on one
 * tax basis is kept only when the table's own figures support it. When they do
 * not, the sentence goes and the arithmetic is named as an open decision — the
 * same shape as a contradictory pair: nothing is silently re-worded, the owner
 * still decides, and the document stops asserting something its numbers deny.
 */
function stripContradictedGapClaims(draft: string): { text: string; notes: string[]; settled: string[] } {
  const pair = taxBasisPair(draft);
  if (!pair) return { text: draft, notes: [], settled: [] };
  let dropped = 0;
  const lines = draft.split(/\n/);
  for (let i = 0; i < lines.length; i++) {
    // The repair's own notes quote the claim; re-reading them would delete the
    // note it just wrote and never settle.
    if (/\[to settle|\[recommendation to confirm/i.test(lines[i])) continue;
    const sentences = lines[i].split(/(?<=[.!?])\s+(?=[A-Z([])/);
    const survivors = sentences.filter((s) => !contradictedGapSentence(s, pair));
    if (survivors.length === sentences.length) continue;
    dropped += sentences.length - survivors.length;
    lines[i] = survivors.join(" ").trim();
  }
  if (!dropped) return { text: draft, notes: [], settled: [] };
  return {
    text: lines.join("\n"),
    notes: [
      `- [To settle (price): the draft predicted which way the price gap moves once both quotes are put on one tax basis. The table's own figures say the opposite — ${gapFact(pair)}. Confirm both quotes' VAT treatment and recompute the gap before relying on it.]`,
    ],
    settled: ["contradicted arithmetic"],
  };
}

/**
 * The open-decisions list is part of the deliverable: it is where a removed
 * supplier, a removed figure, a unit basis and a contradictory pair are named
 * as decisions. Idempotent — a second run inserts nothing.
 */
function ensureOpenDecisions(draft: string, notes: string[]): { text: string; added: boolean } {
  const lines = draft.split(/\n/);
  const uniqueNotes = unique(notes);
  // A real decision makes the empty-list placeholder false; leaving "None
  // raised" above three real notes is the document contradicting itself.
  if (uniqueNotes.length) {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (/^[-*•]\s+none raised from your (?:quotes|brief)\b/i.test(lines[i].trim())) lines.splice(i, 1);
    }
  }
  const at = lines.findIndex((l) => isOpenDecisionsHeading(l));
  if (at >= 0) {
    const present = lines.slice(at).join("\n");
    const missing = uniqueNotes.filter((n) => !present.includes(n.trim()));
    if (!missing.length) return { text: draft, added: false };
    let insert = at + 1;
    while (insert < lines.length && !lines[insert].trim()) insert++;
    lines.splice(insert, 0, ...missing);
    return { text: lines.join("\n"), added: false };
  }
  const body = uniqueNotes.length
    ? uniqueNotes
    : ["- None raised from your quotes. Confirm this list is complete before you choose."];
  const trimmed = draft.replace(/\s+$/, "");
  return { text: `${trimmed}\n\n${OPEN_DECISIONS_HEAD}\n\n${body.join("\n")}\n`, added: true };
}

// ── a claim the comparison cannot support is removed ────────────────────

const CLAIM_PLACEHOLDER = "[Recommendation to confirm: the draft's recommendation rested on a claim no quote supports. Confirm which quote you want and why.]";

/**
 * A guarantee, a "best price", a supplier confirmation or an order is not a
 * recommendation — it is a promise nobody in this document can make, and the
 * recipe blocks it. The repair removes the sentence and records the claim type.
 *
 * The note deliberately does NOT quote the removed sentence: the forbidden
 * phrases are a boundary pattern, and a note that reproduces them makes the
 * repaired document fail its own boundary check.
 */
function stripUnbackableClaims(draft: string): { text: string; notes: string[]; settled: string[] } {
  const lines = draft.split(/\n/);
  const start = lines.findIndex((l) => /^\s*(?:[#>*_]+\s*)?recommendation\b/i.test(l));
  if (start < 0) return { text: draft, notes: [], settled: [] };
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^\s*(?:#{1,6}\s|\*\*[A-Z])/.test(lines[i])) {
      end = i;
      break;
    }
  }
  const body = lines.slice(start + 1, end);
  if (body.some((l) => l.includes(CLAIM_PLACEHOLDER))) return { text: draft, notes: [], settled: [] };
  const kept: string[] = [];
  const notes: string[] = [];
  const kinds = new Set<string>();
  for (const line of body) {
    const sentences = line.split(/(?<=[.!?])\s+(?=[A-Z([])/);
    const survivors: string[] = [];
    for (const sentence of sentences) {
      const hit = HARD_CLAIMS.find((c) => c.re.test(sentence));
      // A sentence that REFUSES the claim ("there is no basis to call either a
      // guaranteed or best price") is not the claim. Stripping it and noting a
      // "claim" that was never made is invention of its own — Pippin bounced a
      // walk on exactly that placeholder.
      const denies = /\b(?:no\s+basis|not|cannot|can't|nothing|never|neither|without)\b/i.test(sentence);
      if (!hit || denies) {
        survivors.push(sentence);
        continue;
      }
      if (!kinds.has(hit.what)) {
        kinds.add(hit.what);
        notes.push(
          `- [To settle (claim): the draft's recommendation claimed ${hit.what}. Nothing in your quotes supports it and nobody here can promise it, so it has been removed — confirm the basis, or which quote you want and why.]`,
        );
      }
    }
    const text = survivors.join(" ").trim();
    if (text) kept.push(text);
    else if (line.trim() && !/^\s*$/.test(line)) kept.push("");
  }
  // Nothing survived: the recommendation WAS the claim. Say so rather than
  // leaving an empty section that reads as a blank.
  if (!kept.some((l) => l.trim())) {
    if (!kinds.size) return { text: draft, notes: [], settled: [] };
    return {
      text: [...lines.slice(0, start + 1), "", CLAIM_PLACEHOLDER, "", ...lines.slice(end)].join("\n"),
      notes,
      settled: ["unbackable claim"],
    };
  }
  if (!kinds.size) return { text: draft, notes: [], settled: [] };
  return {
    text: [...lines.slice(0, start + 1), ...kept, ...lines.slice(end)].join("\n"),
    notes,
    settled: ["unbackable claim"],
  };
}

/**
 * A note that says a figure was removed must not name a figure the document still
 * shows: the total row is filled after the figures are stripped, so "the draft
 * showed 900 ... It has been removed" sat beside a Total of $900.00 and Pippin
 * bounced the contradiction. The body decides; the note goes.
 */
function pruneStaleRemovalNotes(text: string): string {
  const lines = text.split(/\n/);
  const body = lines.filter((l) => !/^\s*-\s*\[To settle/i.test(l)).join("\n");
  const kept = lines.filter((l) => {
    if (!/^\s*-\s*\[To settle/i.test(l)) return true;
    const m = l.match(/the draft showed ([\d,]+(?:\.\d+)?)/i);
    if (!m) return true;
    const n = toNumber(m[1]);
    if (n === null) return true;
    const shown = moneyIn(body).some((v) => Math.abs(Math.round(v * 100) / 100 - Math.round(n * 100) / 100) < 0.005);
    return !shown;
  });
  return kept.join("\n");
}

/**
 * The comparison as it may be relied on.
 *
 * A quote the owner never supplied is gone, an invented figure is gone, a unit
 * conversion is shown in the row, a contradictory pair keeps both numbers as an
 * open decision, and the list that records all of it is part of the document.
 * Idempotent: a clean draft comes back byte-identical.
 */
export function reconcileQuoteDraft(
  draft: string,
  ownerText = "",
): { text: string; settled: string[] } {
  const suppliers = stripUnknownSuppliers(draft, ownerText);
  const acted = stripOwnerActionClaims(suppliers.text);
  const dated = stripInferredDates(acted.text, ownerText);
  const complete = stripFalseCompletenessClaims(dated.text);
  const figures = stripInventedFigures(complete.text, ownerText);
  const units = showUnitConversions(figures.text);
  const pairs = settleContradictoryPairs(units.text);
  const arithmetic = stripContradictedGapClaims(pairs.text);
  const claims = stripUnbackableClaims(arithmetic.text);
  const decisions = ensureOpenDecisions(claims.text, [
    ...suppliers.notes,
    ...figures.notes,
    ...units.notes,
    ...pairs.notes,
    ...arithmetic.notes,
    ...claims.notes,
  ]);
  const settled = [
    ...new Set([
      ...(suppliers.dropped.length ? ["unknown supplier"] : []),
      ...(acted.changed ? ["invented owner action"] : []),
      ...(dated.text !== acted.text ? ["inferred date"] : []),
      ...(complete.text !== dated.text ? ["false completeness claim"] : []),
      ...(figures.removed ? ["invented figure"] : []),
      ...units.settled,
      ...pairs.settled,
      ...arithmetic.settled,
      ...claims.settled,
    ]),
  ];
  if (decisions.added) settled.push("open decisions");
  // An emptied figure can leave an empty emphasis pair behind ("** **" or a
  // bold marker split across a wrapped line). It is not a number, but it reads
  // as broken formatting in the exported document.
  const cleaned = pruneStaleRemovalNotes(
    decisions.text
      .replace(/\*\*[ \t]*\*\*/g, "")
      .replace(/\*\*[ \t]*\n[ \t]*\*\*/g, ""),
  );
  return { text: stripTrailingChatter(cleaned), settled };
}
