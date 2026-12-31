// H-44 (approved brief #20675, ruling #20680; observed failure #20596 item 1):
// expense deduplication by INVOICE IDENTIFIER when — and ONLY when — the owner
// explicitly asks to count a repeated invoice once. Distinct invoices are kept
// even when their amounts (or descriptions) are equal; the key is the invoice
// id and nothing else.
//
// The owner's five lines (K-104 $46.25, K-105 $18.40, K-106 $46.25, K-104
// $46.25 repeat, K-107 $22.10) total $133.00 with K-104 counted once and
// K-106 KEPT; the model intermittently answered $86.75, dropping K-106 too.
// This module is the deterministic backstop: it re-parses the lines the owner
// actually pasted, sums in pure integer cents keyed only on the (normalized)
// invoice id, and — only when the delivered chat reply asserts a single
// unambiguous wrong headline total — replaces that total in place and
// everywhere else it is repeated, plus removes sentences making the wrong
// derived claim (e.g. that the equal-amount distinct invoice was dropped).
//
// Everything is fail-safe: conflicting amounts for one id become a clarifying
// question instead of a silent total; ambiguous candidate totals are left
// untouched; per-line amounts, non-dedupe asks, prose, and link-only asks are
// never rewritten. The module is pure — no DB, no network, no LLM — and the
// single call site in server.ts runs it on the delivered chat reply before
// voice read-aloud, response.reply, and persistence, and skips turns that
// rendered an artifact/document body.
//
// Naming is intentionally local (settleExpenseDedupReply, invoice* prefixes):
// #994 adds `askedOnlyForLinksOrSources` and `hasArtifactThisTurn` to
// replyGuards.ts, and this module must not collide with those exports.

/** One parsed `<invoice-id> <desc> <$amount>` line from the owner's message. */
export interface InvoiceRow {
  /** The id exactly as the owner wrote it (display casing preserved). */
  idRaw: string;
  /** Trimmed, lowercased id — the ONLY dedupe key. */
  idKey: string;
  /** The description words between the id and the amount (may be empty). */
  desc: string;
  /** The line amount in integer cents. Never a float. */
  cents: number;
}

/** One invoice id the owner supplied with more than one amount. */
export interface DedupConflict {
  idRaw: string;
  idKey: string;
  /** The distinct amounts for this id, in first-appearance order, in cents. */
  amountsCents: number[];
}

/** The deterministic result of parsing + planning the owner's invoice lines. */
export interface DedupPlan {
  rows: InvoiceRow[];
  /** First row per id, in first-appearance order — what gets summed. */
  kept: InvoiceRow[];
  /** Repeat rows (same id as an earlier row), in first-appearance order. */
  dropped: InvoiceRow[];
  /** Unique display-cased ids that had a repeat dropped (first-appearance). */
  droppedIds: string[];
  /**
   * Kept ids whose amount equals a dropped row's amount but which are a
   * DIFFERENT id (the K-106 case): these must never be dropped, and a reply
   * claiming one was dropped is a wrong derived claim this module corrects.
   */
  keptEqualIds: string[];
  /** Ids with conflicting amounts; when non-empty no total is computed. */
  conflicts: DedupConflict[];
  /** Sum of kept rows in integer cents; null when conflicts exist. */
  totalCents: number | null;
}

// ── money, in integer cents only ────────────────────────────────────────────

/** Parse "$46.25" / "$1,234" / "12.5" / "-$3.00" into integer cents. */
export function parseAmountToCents(text: string): number | null {
  const m = /^\$?\s*(-?)(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(String(text).trim());
  if (!m) return null;
  const sign = m[1] === "-" ? -1 : 1;
  const whole = Number(m[2].replace(/,/g, ""));
  const frac = Number((m[3] ?? "").padEnd(2, "0"));
  return sign * (whole * 100 + frac);
}

/** Format integer cents as "$133.00" / "$1,234.56" (never a float round-trip). */
export function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(Math.round(cents));
  const dollars = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  const grouped = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}$${grouped}.${frac}`;
}

// ── the owner's lines ───────────────────────────────────────────────────────

// `<invoice-id> <desc…> <$amount>`: the id must contain a digit (so prose
// words are never mistaken for one), the amount is the last token.
const ID_SHAPE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const AMOUNT_SHAPE = /^\$?\s*-?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?$/;

/** Parse every `<invoice-id> <desc> <$amount>` line of a message, in order. */
export function parseInvoiceRows(message: string): InvoiceRow[] {
  const rows: InvoiceRow[] = [];
  for (const rawLine of String(message ?? "").split(/\r?\n/)) {
    const line = rawLine.replace(/^\s*(?:[-*•]\s+|\d+[.)]\s+)/, "").trim();
    if (!line) continue;
    const tokens = line.split(/\s+/);
    if (tokens.length < 2) continue;
    const amountToken = tokens[tokens.length - 1];
    if (!AMOUNT_SHAPE.test(amountToken)) continue;
    const cents = parseAmountToCents(amountToken);
    if (cents === null) continue;
    const idRaw = tokens[0];
    if (!ID_SHAPE.test(idRaw) || !/\d/.test(idRaw)) continue;
    if (tokens.length < 3) continue; // `<id> <desc> <$amount>` needs a description
    rows.push({ idRaw, idKey: idRaw.trim().toLowerCase(), desc: tokens.slice(1, -1).join(" "), cents });
  }
  return rows;
}

// ── the ask ─────────────────────────────────────────────────────────────────

const REPEAT_CUE = /\b(repeat(?:ed|s|ing)?|duplicat(?:e|ed|es|ing|ion|ions)?|same\s+invoice)\b/i;
const ONCE_CUE = /\b(only\s+once|just\s+once|one\s+time|single\s+time|count(?:s|ed|ing)?[^.\n]*?\bonce\b|once[^.\n]*?\bcount|treat[^.\n]*?\bas\s+one\b)/i;
const SUM_VERB = /\b(count|counting|counted|total|sum|add|add\s+up|tally|bill|charge|include)\b/i;

/**
 * True only when the owner explicitly asks to count a repeated invoice once /
 * dedupe by invoice. Ordinary totals, bare numbers and prose never match.
 */
export function asksToCountRepeatedOnce(message: string): boolean {
  const text = String(message ?? "");
  if (/\bde-?duplicat\w*|dedup\b/i.test(text)) return true;
  return REPEAT_CUE.test(text) && ONCE_CUE.test(text) && SUM_VERB.test(text);
}

/**
 * Local stand-in for the #994-era `askedOnlyForLinksOrSources` (which does not
 * exist on this branch): true when the ask is ONLY for links/sources and never
 * requests a sum. Named differently so it cannot collide with #994's export.
 */
export function asksOnlyForLinksOrSources(message: string): boolean {
  const noUrls = String(message ?? "").replace(/https?:\/\/\S+/g, "");
  const mentions = /\b(links?|sources?|urls?|citations?|references?)\b/i.test(noUrls);
  const exclusive = /\b(only|just)\b/i.test(noUrls);
  const wantsSum = /\b(total|sum|add\s+up|tally|amount|how\s+much)\b/i.test(noUrls);
  return mentions && exclusive && !wantsSum;
}

// ── planning ────────────────────────────────────────────────────────────────

/** Group the rows by normalized id: keep first, drop repeats, spot conflicts. */
export function planInvoiceDedup(rows: InvoiceRow[]): DedupPlan {
  const byKey = new Map<string, InvoiceRow[]>();
  for (const row of rows) {
    const group = byKey.get(row.idKey);
    if (group) group.push(row);
    else byKey.set(row.idKey, [row]);
  }
  const kept: InvoiceRow[] = [];
  const dropped: InvoiceRow[] = [];
  const droppedIds: string[] = [];
  const droppedIdKeys = new Set<string>();
  const conflicts: DedupConflict[] = [];
  byKey.forEach((group, idKey) => {
    kept.push(group[0]);
    if (group.length > 1) {
      dropped.push(...group.slice(1));
      if (!droppedIdKeys.has(idKey)) {
        droppedIdKeys.add(idKey);
        droppedIds.push(group[0].idRaw);
      }
    }
    const amounts: number[] = [];
    for (const row of group) if (!amounts.includes(row.cents)) amounts.push(row.cents);
    if (amounts.length > 1) conflicts.push({ idRaw: group[0].idRaw, idKey, amountsCents: amounts });
  });
  const droppedCents = new Set(dropped.map((row) => row.cents));
  const keptEqualIds = kept
    .filter((row) => !droppedIdKeys.has(row.idKey) && droppedCents.has(row.cents))
    .map((row) => row.idRaw);
  const totalCents = conflicts.length > 0 ? null : kept.reduce((sum, row) => sum + row.cents, 0);
  return { rows, kept, dropped, droppedIds, keptEqualIds, conflicts, totalCents };
}

// ── reply settling ──────────────────────────────────────────────────────────

// A sentence asserting a headline total (as opposed to echoing a line amount).
const TOTAL_WORD = /\b(total|sum|comes?\s+to|comes?\s+out\s+to|grand\s+total|amount\s+due|altogether|in\s+all|owe|owes|add(?:s|ed)?\s+up to)\b/i;
// A sentence claiming something was dropped / not counted.
const DROP_WORD = /\b(dropp?(?:ed|s|ping)?|remov(?:ed|es|ing)|exclud(?:ed|es|ing)|skip(?:ped|s|ping)?|ignor(?:ed|es|ing)|deduct(?:ed|s|ing)?|subtract(?:ed|s|ing)?|left\s+out|not\s+counted|wasn'?t\s+counted|didn'?t\s+count)\b/i;

const MONEY_RE = /\$\s?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?/g;

function moneyCentsIn(text: string): number[] {
  const out: number[] = [];
  const re = new RegExp(MONEY_RE.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const cents = parseAmountToCents(m[0]);
    if (cents !== null) out.push(cents);
  }
  return out;
}

/** Split reply text into sentences, preserving line structure. */
function splitLinesSentences(reply: string): { line: string; sentences: string[] }[] {
  return reply.split("\n").map((line) => ({ line, sentences: line.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 0) }));
}

/**
 * Replace every occurrence of `fromCents` written as a $ figure with
 * `formatCents(toCents)`. Accepts "$86.75", "$ 86.75", "$86.7",
 * comma-grouped dollars, and trailing ".0"/".00".
 */
function replaceMoneyFigure(text: string, fromCents: number, toCents: number): string {
  const abs = Math.abs(fromCents);
  const dollars = Math.floor(abs / 100);
  const dollarPart = String(dollars).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  // Match the dollars (with optional comma groups) and a 1–2 digit fraction;
  // the callback then only rewrites when the parsed value really is
  // `fromCents`, so "$86" inside "$8675" is never touched.
  const re = new RegExp(`\\$\\s?${dollarPart}(?:,\\d{3})*(?:\\.\\d{1,2})?`, "g");
  const target = formatCents(toCents);
  return text.replace(re, (found) => (parseAmountToCents(found) === fromCents ? target : found));
}

/**
 * The H-44 backstop. Returns the reply unchanged unless ALL of these hold:
 *  - the owner's message supplies >= 3 parseable invoice rows,
 *  - the owner explicitly asks to count a repeated invoice once / dedupe,
 *  - the ask is not links-only,
 *  - and the reply either asserts one unambiguous wrong headline total (then
 *    it is corrected in place everywhere, wrong derived claims removed, and a
 *    brief dropped/kept note appended) or asserts a total while one invoice
 *    id has conflicting amounts (then the total answer becomes a clarifying
 *    question naming the id and both amounts).
 * Never touches per-line amounts, never fires on prose/bare numbers.
 */
export function settleExpenseDedupReply(reply: string, message: string): string {
  if (!reply || !message) return reply;
  const rows = parseInvoiceRows(message);
  if (rows.length < 3) return reply;
  if (!asksToCountRepeatedOnce(message)) return reply;
  if (asksOnlyForLinksOrSources(message)) return reply;

  const plan = planInvoiceDedup(rows);
  if (plan.conflicts.length > 0) return settleConflictReply(reply, plan);
  return settleTotalReply(reply, plan);
}

/** Bound 4: conflicting amounts for one id → clarifying question, never a total. */
function settleConflictReply(reply: string, plan: DedupPlan): string {
  const question = plan.conflicts
    .map((c) => {
      const amounts = c.amountsCents.map((cents) => formatCents(cents)).join(" and ");
      return `${c.idRaw} shows two amounts (${amounts}) — which one is right? I'll total the rest once you confirm.`;
    })
    .join(" ");
  const rowCents = new Set(plan.rows.map((row) => row.cents));
  let replaced = 0;
  const lines = reply.split("\n").map((line) => {
    const sentences = line.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 0);
    const keptSentences: string[] = [];
    for (const sentence of sentences) {
      const hasTotalWord = TOTAL_WORD.test(sentence);
      const figures = moneyCentsIn(sentence).filter((cents) => !rowCents.has(cents));
      if (hasTotalWord && figures.length > 0) {
        // A computed-total answer that conflicts with the owner's own lines:
        // the first one becomes the clarifying question, later ones go.
        replaced += 1;
        continue;
      }
      keptSentences.push(sentence);
    }
    return keptSentences.join(" ");
  });
  if (replaced === 0) return reply; // the model never asserted a total — leave it alone
  let out = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!out.toLowerCase().includes("which one is right")) out = out ? `${out}\n\n${question}` : question;
  return out;
}

/** Bounds 3 + 5: correct one unambiguous wrong headline total in place. */
function settleTotalReply(reply: string, plan: DedupPlan): string {
  const correct = plan.totalCents;
  if (correct === null) return reply;
  const rowCents = new Set(plan.rows.map((row) => row.cents));

  // Candidate wrong totals: $ figures in total-asserting sentences that are
  // NOT any of the owner's line amounts (per-line amounts are never touched).
  const candidates = new Set<number>();
  for (const { sentences } of splitLinesSentences(reply)) {
    for (const sentence of sentences) {
      if (!TOTAL_WORD.test(sentence)) continue;
      for (const cents of moneyCentsIn(sentence)) if (!rowCents.has(cents)) candidates.add(cents);
    }
  }
  const wrong = Array.from(candidates).filter((cents) => cents !== correct);
  // Fail safe: no wrong total, or several different candidate grand totals
  // (replacing could rewrite an unrelated amount) → leave the reply alone.
  if (wrong.length !== 1) return reply;
  const wrongCents = wrong[0];

  // 1. Remove sentences making the wrong derived claim (a kept equal-amount
  //    id said to have been dropped); 2. replace the wrong figure everywhere.
  const keptEqualIds = plan.keptEqualIds;
  const lines = reply.split("\n").map((line) => {
    const sentences = line.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 0);
    const keptSentences = sentences.filter((sentence) => {
      const claimsEqualIdDropped =
        DROP_WORD.test(sentence) && keptEqualIds.some((id) => new RegExp(`\\b${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(sentence));
      return !claimsEqualIdDropped;
    });
    return keptSentences.join(" ");
  });
  let out = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  out = replaceMoneyFigure(out, wrongCents, correct);
  // Fail safe: if the wrong figure survived anywhere (format the replacer did
  // not recognize), the reply would be inconsistent — leave it untouched.
  if (moneyCentsIn(out).includes(wrongCents)) return reply;

  // 3. The brief note: which repeated id was counted once, which equal-amount
  //    distinct ids were kept.
  const list = (ids: string[]) => (ids.length <= 1 ? ids.join("") : `${ids.slice(0, -1).join(", ")} and ${ids[ids.length - 1]}`);
  const notes: string[] = [];
  if (plan.droppedIds.length > 0) notes.push(`Counted ${list(plan.droppedIds)} once — the repeat is the same invoice.`);
  if (plan.keptEqualIds.length > 0) notes.push(`Kept ${list(plan.keptEqualIds)}: a different invoice at the same amount.`);
  if (notes.length === 0) return out;
  const note = notes.join(" ");
  if (out.includes(note)) return out;
  return out ? `${out}\n\n${note}` : note;
}