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
// Allow BOTH comma-grouped ($1,000.00) and uncomma'd ($1000.00) thousands —
// the old \d{1,3}(?:,\d{3})* dropped uncomma'd >=1000 rows from the sum.
const AMOUNT_SHAPE = /^\$?\s*-?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/;

// ── #21141 H-44: invoices carried INLINE on one line ────────────────────────
// The E2E message puts ALL FIVE invoices after the ask on the SAME physical
// line ("... repeated. inv K-104 - printer ink - $46.25 inv K-105 - ...").
// The per-line parser reads one row per physical line, so such a line parsed
// to nothing and went to `unparsed` — the dedup guard bailed on the unread
// line and the model's wrong total stood. This splits such a line into the
// prose before the first invoice and the invoice segments after it. Every
// segment must still parse as a row (id + amount); if any fails, the caller
// keeps the fail-safe (the whole line goes to `unparsed`, the reply is never
// rewritten). A segment starts where an `inv`/`invoice`/… keyword is followed
// by an id token, or where an id token sits right after an amount token. A
// bare single-row line ("K-104 printer ink $46.25") never activates this —
// the per-line parser keeps owning it, byte-for-byte.

const ROW_KEYWORD = /^(?:inv|invoice|bill|no\.?|num\.?|number|#|ref\.?)$/i;

function isIdToken(token: string): boolean {
  return ID_SHAPE.test(token) && /\d/.test(token);
}

export interface InlineInvoiceSplit {
  /** Everything before the first invoice segment — the ask lives here. */
  prose: string;
  /** Each invoice segment, keyword stripped, ready for the row parser. */
  segments: string[];
}

/**
 * Split one line that carries its invoices inline into prose + segments.
 * Returns null when the line is not an inline-invoice line (a bare single-row
 * line, prose, a table row) — the caller then uses the per-line parser
 * unchanged. Activation needs a keyword-led segment (the per-line parser never
 * read those) or at least two segments: a lone id-after-amount pair in prose
 * ("paid $5 K-104 and $6 K-105") stays with the per-line parser and keeps
 * failing safe to `unparsed`.
 */
export function splitInlineInvoiceRows(line: string): InlineInvoiceSplit | null {
  const tokens = String(line ?? "").split(/\s+/).filter(Boolean);
  if (tokens.length < 4) return null;
  const starts: number[] = [];
  let keywordLed = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const next = tokens[i + 1];
    const bare = t.replace(/[.,;:]+$/g, "");
    const afterKeyword = ROW_KEYWORD.test(bare) && next !== undefined && isIdToken(next);
    const afterAmount = i > 0 && isIdToken(t) && AMOUNT_SHAPE.test(tokens[i - 1]!.replace(/[|;]+$/g, ""));
    if (afterKeyword) keywordLed++;
    if (afterKeyword || afterAmount) starts.push(i);
  }
  if (starts.length < 2 && keywordLed === 0) return null;
  const prose = tokens.slice(0, starts[0]!).join(" ");
  const segments: string[] = [];
  for (let s = 0; s < starts.length; s++) {
    const from = starts[s]!;
    const to = s + 1 < starts.length ? starts[s + 1]! : tokens.length;
    let seg = tokens.slice(from, to);
    if (ROW_KEYWORD.test(seg[0]!.replace(/[.,;:]+$/g, ""))) seg = seg.slice(1);
    if (seg.length === 0) return null;
    segments.push(seg.join(" "));
  }
  return { prose, segments };
}

/** Parse one row's tokens (`<id> <desc…> <$amount>`); null when unreadable. */
function parseRowTokens(tokens: string[]): InvoiceRow | null {
  const amountToken = tokens[tokens.length - 1]!.replace(/[|;]+$/g, "").trim();
  const idToken = tokens[0]!;
  if (!ID_SHAPE.test(idToken) || !/\d/.test(idToken) || tokens.length < 2 || !AMOUNT_SHAPE.test(amountToken)) return null;
  const cents = parseAmountToCents(amountToken);
  if (cents === null) return null;
  // Pure separator tokens ("-" between id and amount in the inline shape) are
  // not part of a description.
  const desc = tokens.slice(1, -1).filter((t) => !/^[-–—:.*•]+$/.test(t)).join(" ");
  return { idRaw: idToken, idKey: idToken.trim().toLowerCase(), desc, cents };
}

/**
 * Parse the owner's invoice lines and also report lines that LOOK like an
 * invoice row (carry an id token with a digit or a $ amount) but could not be
 * read in full — e.g. a malformed table row. Supported shapes:
 *   - `<id> <desc…> <$amount>` (description optional) and bullet/numbered forms
 *   - Markdown / pipe table rows `| K-107 | Rent | $50.00 |` (header and
 *     `|---|` separator lines are skipped)
 * Anything else in prose (instructions, headers without amounts) is ignored,
 * NOT reported as an unread invoice row. When `unparsed` is non-empty the
 * caller must leave the model's reply unchanged rather than settle a partial
 * sum over only the rows it happened to read.
 */
export function parseInvoiceRowsChecked(message: string): { rows: InvoiceRow[]; unparsed: string[] } {
  const rows: InvoiceRow[] = [];
  const unparsed: string[] = [];
  for (const rawLine of String(message ?? "").split(/\r?\n/)) {
    const stripped = rawLine.replace(/^\s*(?:[-*•]\s+|\d+[.)]\s+)/, "").trim();
    if (!stripped) continue;

    if (stripped.includes("|")) {
      if (/^[\s|:-]+$/.test(stripped)) continue; // |---|---| separator
      const cells = stripped.split("|").map((c) => c.trim()).filter((c) => c.length > 0);
      if (cells.length < 2) continue;
      // Header row: no currency figure anywhere and no id-like cell with a digit.
      if (!cells.some((c) => /\$/.test(c)) && !cells.some((c) => ID_SHAPE.test(c) && /\d/.test(c))) continue;
      const idIdx = cells.findIndex((c) => ID_SHAPE.test(c) && /\d/.test(c));
      const idRaw = idIdx >= 0 ? cells[idIdx] : "";
      // Prefer the last cell as the amount column (standard `| id | desc | amount |`).
      const amountToken = cells[cells.length - 1].replace(/[|;]+$/g, "").trim();
      const cents = AMOUNT_SHAPE.test(amountToken) ? parseAmountToCents(amountToken) : null;
      if (idIdx >= 0 && cents !== null) {
        const desc = cells.filter((_, i) => i !== idIdx && i !== cells.length - 1).join(" ");
        rows.push({ idRaw, idKey: idRaw.trim().toLowerCase(), desc, cents });
      } else {
        unparsed.push(rawLine.trim());
      }
      continue;
    }

    // #21141 H-44: invoices carried INLINE on one line — split into segments
    // and parse each; the prose never reads as a row. Any unreadable segment
    // fails the WHOLE line safe to `unparsed` (the reply is never rewritten).
    const inline = splitInlineInvoiceRows(stripped);
    if (inline) {
      let allParsed = true;
      for (const seg of inline.segments) {
        const row = parseRowTokens(seg.split(/\s+/));
        if (!row) { allParsed = false; break; }
        rows.push(row);
      }
      if (allParsed) continue;
      unparsed.push(rawLine.trim());
      continue;
    }

    const tokens = stripped.split(/\s+/);
    const amountToken = tokens[tokens.length - 1].replace(/[|;]+$/g, "").trim();
    const idToken = tokens[0];
    const looksLikeRow =
      (ID_SHAPE.test(idToken) && /\d/.test(idToken)) || /\$\s?\d/.test(stripped);
    if (!looksLikeRow) continue; // prose instruction line, not an invoice row
    if (!ID_SHAPE.test(idToken) || !/\d/.test(idToken) || tokens.length < 2 || !AMOUNT_SHAPE.test(amountToken)) {
      unparsed.push(rawLine.trim());
      continue;
    }
    const cents = parseAmountToCents(amountToken);
    if (cents === null) {
      unparsed.push(rawLine.trim());
      continue;
    }
    rows.push({ idRaw: idToken, idKey: idToken.trim().toLowerCase(), desc: tokens.slice(1, -1).join(" "), cents });
  }
  return { rows, unparsed };
}

/** Parse every readable `<invoice-id> <desc> <$amount>` (or table) row, in order. */
export function parseInvoiceRows(message: string): InvoiceRow[] {
  return parseInvoiceRowsChecked(message).rows;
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
  // Normalize curly/typographic apostrophes (U+2019 is the iPhone default) so
  // "Don’t" and "Don't" are the same text to the matcher below.
  const raw = String(message ?? "").replace(/[\u2018\u2019\u02bc]/g, "'");
  // Respect explicit declines of deduplication FIRST, and mask the ENTIRE
  // declined phrase out of the text — not just the "do not/don't" prefix — so
  // the removed phrase cannot leave "only once"/"count" cues or a leftover
  // "deduplicat*" fragment behind to re-arm the checks below. Covers:
  //   do not / don't / never / without / no need to / not / skip / avoid
  //   [count|treat|use|...] dedup* | duplicate* | treat ... as one | count ... once
  const DECLINE = /\b(?:do\s+not|don't|dont|never|without|no\s+need\s+to|not|skip|avoid)\b\s*(?:[^.\n;!?]{0,40}?\s+)?(?:de-?duplicat\w*|dedup\w*|duplicat\w*|treat[^.\n;!?]{0,30}?\bas\s+one\b|count[^.\n;!?]{0,30}?\bonce\b)/gi;
  let text = raw.replace(DECLINE, " ");
  // Postposed declines ("Deduplicating these invoices is not necessary" and
  // the bare adjective "…is unnecessary" / "…isn't needed") are likewise
  // non-requests: mask the whole clause up to sentence end.
  text = text.replace(/\b(?:de-?duplicat\w*|dedup\w*|duplicat\w*)[^.\n;!?]{0,60}?\b(?:is|are|was)\s+(?:not\s+(?:necessary|needed|required)|unnecessary)\b[^.\n!?]*[.!?]?/gi, " ");
  text = text.replace(/\b(?:de-?duplicat\w*|dedup\w*|duplicat\w*)[^.\n;!?]{0,60}?\b(?:isn't|is\s+not|aren't|are\s+not)\s+(?:needed|necessary|required)\b[^.\n!?]*[.!?]?/gi, " ");
  // Same postposed decline on a counting clause ("Counting repeated invoices once is not necessary").
  text = text.replace(/[^.\n;!?]*\b(?:count\w*)\b[^.\n;!?]{0,50}?\b(?:is|are)\s+(?:not\s+(?:necessary|needed|required)|unnecessary)\b[^.\n!?]*[.!?]?/gi, " ");
  // "count duplicates twice / every line / separately" is an every-line ask.
  if (/\b(?:count|total|include|treat|keep)\w*\s+(?:duplicat\w*|dedup\w*|repeats?)\s+(?:twice|again|separately|every\s+line|in\s+full)\b/i.test(text)) return false;
  if (/\b(?:count|include|keep)\s+(?:every|all|each)\b/i.test(text) && !ONCE_CUE.test(text)) return false;
  // Review #20786: base imperative ONLY — `deduplicate`/`dedupe` with a word
  // boundary right after `e`, never `\w*` (which also matched the gerund
  // "Deduplicating…" and the participle "Deduplicated…"). The verb may open any
  // sentence or clause (after `.`, `;`, `:`, newline), optionally prefixed by
  // "please" and/or "can/could/would you" ("Could you please …" included), or
  // follow an explicit imperative sum request joined by "and" ("Total these
  // invoices and deduplicate them"). Clauses are segments of one line before the
  // invoice rows begin.
  const DEDUPE_BASE = "(?:de-?duplicat(?:e)|dedupe)";
  const IMPERATIVE_DEDUPE = new RegExp(`^[ \\t]*(?:please[ \\t]+)?(?:(?:can|could|would)[ \\t]+you[ \\t]+(?:please[ \\t]+)?)?${DEDUPE_BASE}\\b`, "i");
  const SUM_IMPERATIVE = /^[ \t]*(?:please[ \t]+)?(?:total|sum|count|add(?:[ \t]+up)?|tally)\b/i;
  // Instruction lines anywhere in the message count (before AND after the
  // invoice rows — #20809 item 2 regression: rows first, then "Deduplicate
  // these invoices." on its own line must still fire). Lines that ARE parsed
  // invoice rows are skipped so row text can never be read as the ask.
  const instructionLines: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    // #21141 H-44: a line that carries its invoices INLINE (prose + segments)
    // is a row line AND an ask line: the segments never read as the ask, the
    // prose does. Without this, teaching the parser the inline shape would
    // hide the ask from the predicate below (the row line gets skipped, ask
    // and all) and the conditional ask would never fire.
    const inline = splitInlineInvoiceRows(line);
    if (inline) {
      if (inline.prose.trim()) instructionLines.push(inline.prose);
      continue;
    }
    if (parseInvoiceRowsChecked(line).rows.length > 0) continue;
    instructionLines.push(line);
  }
  const instructionText = instructionLines.join("\n");
  for (const seg of instructionText.split(/[.!?;:\n]+/)) {
    if (!seg.trim()) continue;
    if (IMPERATIVE_DEDUPE.test(seg)) return true;
    // Coordinated imperative after an affirmative sum verb:
    // "Please total these invoices and deduplicate them"
    for (const part of seg.split(/\s+and\s+/i)) {
      if (IMPERATIVE_DEDUPE.test(part)) {
        const beforeIdx = seg.indexOf(part);
        const before = beforeIdx > 0 ? seg.slice(0, beforeIdx) : "";
        if (SUM_IMPERATIVE.test(before) || IMPERATIVE_DEDUPE.test(seg)) return true;
      }
    }
  }
  // Repeated-invoices-only-once branch: affirmative-only (#20809 item 2).
  // Only a base-verb imperative ("Count repeated invoices only once.") or a
  // direct polite request ("Can you count duplicate invoices only once?")
  // qualifies — questions about behaviour ("Is it better to count…?"), gerunds
  // and declines, and past descriptions ("I already counted…") never fire.
  const POLITE_PREFIX = /^(?:can|could|would)[ \t]+you[ \t]+(?:please[ \t]+)?/i;
  for (const seg of instructionText.split(/[.!?;:,\n]+|\s+and\s+/i)) {
    const trimmed = seg.trim();
    if (!trimmed) continue;
    const head = trimmed.replace(POLITE_PREFIX, "").replace(/^[ \t]*please[ \t]+/i, "");
    if (!/^count\b/i.test(head)) continue;
    if (REPEAT_CUE.test(trimmed) && ONCE_CUE.test(trimmed)) return true;
  }
  // #21141 H-44: the rule stated as a CONDITION — "if the exact same invoice
  // shows up twice only count it once" — is not an imperative, so the `^count`
  // head above never sees it. Sentence-bounded (split on [.!?;] and newlines
  // ONLY, never on commas or "and"): the condition and its count-once
  // instruction must sit in the SAME sentence. Questions about behaviour
  // ("Is it better to count…?"), gerunds, declines and past descriptions never
  // open a sentence with if/when/whenever/in case, so the pinned negatives
  // above stay false.
  const CONDITIONAL_ONCE =
    /^\s*(?:if|when|whenever|in\s+case)\b[^.!?]*?\b(?:same\s+invoices?|repeat\w*|duplicat\w*|twice|appears?\s+twice|shows?\s+up\s+twice)\b[^.!?]*?\b(?:count|include|keep|treat|total)\w*[^.!?]*?\bonce\b/i;
  for (const sent of instructionText.split(/[.!?;\n]+/)) {
    if (CONDITIONAL_ONCE.test(sent.trim())) return true;
  }
  return false;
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
// A subtotal / partial sum is NOT the grand total and is never rewritten as one.
const SUBTOTAL_CUE = /\b(?:sub[\s-]?total|partial\s+(?:total|sum)|(?:first|second|third)\s+(?:page|group|section)'?s?\s+total)\b/i;

function isHeadlineTotalSentence(sentence: string): boolean {
  return TOTAL_WORD.test(sentence) && !SUBTOTAL_CUE.test(sentence);
}
// A sentence claiming something was dropped / not counted.
const DROP_WORD = /\b(dropp?(?:ed|s|ping)?|remov(?:ed|es|ing)|exclud(?:ed|es|ing)|skip(?:ped|s|ping)?|ignor(?:ed|es|ing)|deduct(?:ed|s|ing)?|subtract(?:ed|s|ing)?|left\s+out|not\s+counted|wasn'?t\s+counted|didn'?t\s+count)\b/i;

// Match a FULL $ amount — grouped ($1,070.00) or ungrouped ($1070.00) — never a
// 3-digit prefix like "$107" of "$1070.00" (which mangled "$1070.00" into
// "$1,070.000.00"). The (?![\d.]) lookahead forbids stopping mid-number.
const MONEY_RE = /\$\s?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?(?!\d)(?!\.\d)/g;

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
  // Scan complete money tokens via MONEY_RE and rewrite only exact value hits —
  // structurally impossible to splice a replacement inside a longer figure.
  // Also never rewrite inside a subtotal/partial-sum sentence.
  // Original line breaks are preserved byte-for-byte: split on "\n", rewrite
  // each line's sentences (splitting on [ \t]+ ONLY, so a paragraph break
  // inside a line chunk is never eaten), and rejoin with "\n".
  const target = formatCents(toCents);
  return text
    .split("\n")
    .map((line) =>
      line
        .split(/(?<=[.!?])[ \t]+/)
        .map((sentence) => {
          if (SUBTOTAL_CUE.test(sentence)) return sentence;
          return sentence.replace(new RegExp(MONEY_RE.source, "g"), (found) =>
            parseAmountToCents(found) === fromCents ? target : found,
          );
        })
        .join(" "),
    )
    .join("\n");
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
  const parsed = parseInvoiceRowsChecked(message);
  // Fail safe on ANY unread invoice row: never rewrite a reply to a total that
  // silently drops a row we could not parse. Also require a repeat/conflict to
  // exist before correcting anything (nothing to dedupe -> reply is its own).
  if (parsed.unparsed.length > 0) return reply;
  const rows = parsed.rows;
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
  let replaced = 0;
  const lines = reply.split("\n").map((line) => {
    const sentences = line.split(/(?<=[.!?])\s+/).filter((s) => s.trim().length > 0);
    const keptSentences: string[] = [];
    for (const sentence of sentences) {
      // A reported headline total during a conflict must trigger the question
      // EVEN when its number equals one of the row amounts ($90.00 row vs a
      // claimed $90.00 total — the old !rowCents filter missed that case).
      const hasTotalWord = isHeadlineTotalSentence(sentence);
      const figures = moneyCentsIn(sentence);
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
      if (!isHeadlineTotalSentence(sentence)) continue; // never a subtotal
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