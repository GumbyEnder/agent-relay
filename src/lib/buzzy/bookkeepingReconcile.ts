// Deterministic bookkeeping reconciliation for chat (buzzygrok #21097 item 3,
// approved option B in brief #21103 / room #21120). Pure and deterministic:
// no DB, no network, no LLM, no clock. Money is INTEGER CENTS everywhere,
// parsed with `parseAmountToCents` from `./expenseDedup` (a pure money helper —
// the reply-deduplication settler is NEVER imported here) and formatted with
// `formatMatchTotal` from `./receiptStatementMatch`.
//
// The live bug this fixes (#21097 item 3, live #1012 reconciliation):
//  - R2 was automatically matched to S2 on date+amount while R3 (the same
//    $25.00) was marked missing in bank — a guess the matcher forbids;
//  - the summary showed a combined net difference;
//  - several amounts rendered as "$[not in your table]" because the figure
//    guard had no evidence for the deterministic worksheet figures;
//  - receipt R13 (-$6.00) and statement S12 (+$6.00) were combined in one row
//    as a "$12.00 difference" instead of being listed separately as unmatched.
//
// The contract (the matcher's, restated for the chat surface):
//  - exact 1:1 integer-cent matching ONLY, both source refs on every pair;
//  - ambiguous amount groups are HELD for owner confirmation, never auto-
//    matched and never dropped into the unmatched lists or totals;
//  - unmatched receipts and unmatched statement lines are two separate lists
//    with two separate exact signed totals — never netted into one difference;
//  - a negative amount pairs only with an exactly equal negative amount;
//  - STRICT completeness: every R/S entry segment must parse. A missing ref,
//    a duplicated ref, or an amount that cannot be read asks the owner to
//    correct it — nothing is silently dropped, and an armed turn never falls
//    back to model arithmetic;
//  - a candidate is confirmed ONLY on an explicit AFFIRMATIVE owner
//    confirmation naming both refs ("confirm R2 S2", "yes, match R2 with
//    S2") — never on a bare "yes" (that asks the owner to name both refs
//    instead), and never on a NEGATION ("do not match R2 with S2",
//    "don't confirm R2 S2") or a QUESTION about matching ("Does R2 match
//    S2?") — #21164 item 2 defect 1;
//  - confirming one held group never drops an earlier confirmation: every
//    explicit confirmation the owner already gave is replayed in order —
//    #21164 item 2 defect 2;
//  - entry data is taken from the LATEST message that supplies each ref, so
//    a corrected resend replaces the stale copy and its old parse error is
//    never repeated — #21164 item 2 defect 3;
//  - a follow-up turn that supplies one side COMBINES with the earlier
//    turn's entries instead of asking for a resend — #21164 item 2 defect 4;
//  - a pipe-table row that names an R#/S# ref is an ENTRY row and is parsed,
//    never silently dropped; a trailing-minus amount ("$12.50-") is an
//    unsupported format that is flagged, never matched as positive —
//    #21164 item 2 defect 5.
//
// Arming (buzzygrok #21120 item 3): a fresh no-job chat arms from the message
// text ALONE — naming the bookkeeping-prep recipe (or asking to prepare a
// draft bookkeeping worksheet / match receipts to a bank statement) together
// with receipt/statement entries or R#/S# refs — and the SAME pass is reused
// when an existing bookkeeping-prep job is active. Fresh-chat arming never
// creates a job row; the worksheet is chat-only (no files, nothing sent).

import { parseAmountToCents } from "./expenseDedup";
import {
  confirmCandidatePair,
  formatMatchTotal,
  matchReceiptsToStatement,
  type MatchItemInput,
  type MatchResult,
} from "./receiptStatementMatch";
import { parsePastedTables, type TableFigureEvidence, type TablePayload } from "./dataSheet";

// ── parsing ────────────────────────────────────────────────────────────────

const MONTHS =
  "January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec";
/** "Dec 2", "December 12", "Dec 2, 2026", "December 12th" — a date, not a figure. */
const DATE_RE = new RegExp(String.raw`\b(${MONTHS})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(?:19|20)\d{2})?\b`, "i");
/** A source ref: R# for receipts, S# for statement lines. */
const REF_RE = /\b([RS])(\d+)\b/g;
const RS_REF_RE = /\b[RS]\d+\b/;
/**
 * An amount token, captured WHOLE so a malformed amount ("$12.345") is
 * rejected instead of silently mis-parsed as its valid prefix. Sign forms:
 * "$42.15", "-$12.50", "$-12.50", "($12.50)", Unicode minus "−$12.50"
 * (normalised to "-" before parsing). A bare number with no "$", sign or
 * parentheses is NOT an amount — "Dec 12" must never read as 12.00.
 */
const AMOUNT_TOKEN_RE = /\(?[-−]?\$?[-−]?\d[\d,]*(?:\.\d+)?\)?/g;
/**
 * A TRAILING minus ("$12.50-") — an unsupported negative format. The token
 * parser reads the digits BEFORE the minus as a POSITIVE amount, so such an
 * entry must be flagged and refused, never matched against a positive line
 * (#21164 item 2 defect 5). The minus must sit directly against the amount
 * and not precede another digit (a "$12.50-13.00" range is not this form).
 */
const TRAILING_MINUS_RE = /(\$\d[\d,]*(?:\.\d+)?)\s*[-−](?!\d)(?!\s*[A-Za-z])/;

export interface ReconcileEntry {
  /** Source ref as written, e.g. "R1" / "S12". */
  ref: string;
  side: "receipt" | "statement";
  label?: string;
  date?: string;
  /** Signed integer cents (negative for refunds/credits). */
  amountCents: number;
  /** The entry text as written, for the ask-to-correct reply. */
  raw: string;
}

export interface ReconcileParseProblem {
  kind:
    | "missing-ref"
    | "duplicate-ref"
    | "missing-amount"
    | "unparsable-amount"
    | "multiple-amounts";
  ref?: string;
  /** Names the offending entry/ref so the owner knows what to correct. */
  detail: string;
}

export interface ReconcileParse {
  entries: ReconcileEntry[];
  problems: ReconcileParseProblem[];
}

/** Amount-shaped tokens in `text`, whitespace-collapsed, filtered to real amounts. */
function amountTokens(text: string): string[] {
  const out: string[] = [];
  for (const m of String(text ?? "").matchAll(AMOUNT_TOKEN_RE)) {
    const t = m[0].replace(/\s+/g, "");
    if (!t) continue;
    // Keep only tokens that carry "$", a leading sign, or parentheses — a bare
    // number ("12" in "Dec 12") is not an amount.
    if (t.includes("$") || /^[-(]/.test(t)) out.push(t);
  }
  return out;
}

/** Normalise every supported sign/paren form and parse to signed integer cents. Null when unreadable. */
function parseEntryAmount(token: string): number | null {
  let t = token.replace(/\u2212/g, "-").replace(/\s+/g, "");
  let neg = false;
  if (t.startsWith("(") && t.endsWith(")")) {
    neg = !neg;
    t = t.slice(1, -1);
  }
  if (t.startsWith("-")) {
    neg = !neg;
    t = t.slice(1);
  }
  if (t.startsWith("$-")) {
    neg = !neg;
    t = "$" + t.slice(2);
  }
  const cents = parseAmountToCents(t);
  if (cents === null || !Number.isSafeInteger(cents)) return null;
  return neg ? -cents : cents;
}

function toInput(e: ReconcileEntry): MatchItemInput {
  const input: MatchItemInput = { ref: e.ref, amountCents: e.amountCents };
  if (e.label !== undefined) input.label = e.label;
  if (e.date !== undefined) input.date = e.date;
  return input;
}

/**
 * Strict entry parser. Segments are separated by ";" or newlines; "Receipts:"
 * / "Statement:" headers set the section context. Within a segment, every
 * R#/S# ref starts one entry whose text runs to the next ref (so one segment
 * can carry several entries, e.g. "R6 ... $31.40. Statement: S1 ... $42.15").
 * Every entry must yield {ref, amountCents}: a missing ref, a duplicated ref,
 * a missing or unreadable amount, or two amounts in one entry is a structured
 * problem — the caller asks the owner to correct it and NEVER matches or
 * totals partial data.
 */
export function parseReconcileEntries(text: string): ReconcileParse {
  const entries: ReconcileEntry[] = [];
  const problems: ReconcileParseProblem[] = [];
  const normalized = String(text ?? "").replace(/\u2212/g, "-");
  let section: "receipt" | "statement" | null = null;
  for (const segment of normalized.split(/[;\n]+/)) {
    if (!segment.trim()) continue;
    // A pipe-table row with NO R#/S# ref is table data for the figure guard:
    // skip it so it can never raise a false missing-ref problem against the
    // entries in the same message. A row that DOES name a ref is an ENTRY row
    // (#21164 item 2 defect 5) — it parses like any other entry and is never
    // silently dropped.
    if (segment.trim().startsWith("|") && !RS_REF_RE.test(segment)) continue;
    if (/\breceipts?\s*:/i.test(segment)) section = "receipt";
    else if (/\bstatements?\s*:/i.test(segment)) section = "statement";
    const refMatches = [...segment.matchAll(REF_RE)];
    const reportMissingRef = (span: string) => {
      const amounts = amountTokens(span);
      if (amounts.length && (DATE_RE.test(span) || section)) {
        problems.push({
          kind: "missing-ref",
          detail: `"${span.trim()}" carries an amount but no R#/S# ref — every entry needs its source ref`,
        });
      }
    };
    if (!refMatches.length) {
      reportMissingRef(segment);
      continue;
    }
    // Prose before the first ref in the segment (the ask sentence, a
    // "Receipts:" header) is checked for a ref-less entry line too.
    reportMissingRef(segment.slice(0, refMatches[0].index ?? 0));
    for (let i = 0; i < refMatches.length; i++) {
      const m = refMatches[i];
      const start = m.index ?? 0;
      const end = i + 1 < refMatches.length ? (refMatches[i + 1].index ?? segment.length) : segment.length;
      const entryText = segment.slice(start, end);
      const ref = `${m[1]}${m[2]}`;
      const side: "receipt" | "statement" = m[1] === "R" ? "receipt" : "statement";
      const amounts = amountTokens(entryText);
      if (!amounts.length) {
        problems.push({ kind: "missing-amount", ref, detail: `${ref} has no readable amount` });
        continue;
      }
      if (amounts.length > 1) {
        problems.push({
          kind: "multiple-amounts",
          ref,
          detail: `${ref} carries more than one amount (${amounts.join(", ")}) — which one is the entry?`,
        });
        continue;
      }
      // #21164 item 2 defect 5: a TRAILING minus ("$12.50-") is an unsupported
      // negative form — the token parser reads the digits BEFORE the minus as a
      // POSITIVE amount. Flag it and refuse the entry: it is never matched
      // against a positive line and never silently dropped.
      const trailing = TRAILING_MINUS_RE.exec(entryText);
      if (trailing && trailing[1] === amounts[0]) {
        const paren = `(${trailing[1]})`;
        problems.push({
          kind: "unparsable-amount",
          ref,
          detail:
            `${ref} amount "${trailing[1]}-" is an unsupported trailing-minus form — ` +
            `write it as -${trailing[1]} or ${paren} so the sign is unambiguous; it was NOT matched as positive`,
        });
        continue;
      }
      const cents = parseEntryAmount(amounts[0]);
      if (cents === null) {
        problems.push({
          kind: "unparsable-amount",
          ref,
          detail: `${ref} amount "${amounts[0]}" is not a readable amount in cents`,
        });
        continue;
      }
      const dateMatch = entryText.match(DATE_RE);
      // The entry text starts at its ref: drop the ref first so the label
      // never carries it, then the date, then the amount.
      let rest = entryText.slice(m[0].length);
      let date: string | undefined;
      if (dateMatch) {
        date = dateMatch[0].replace(/\s+/g, " ").trim();
        rest = rest.replace(dateMatch[0], " ");
      }
      rest = rest.replace(amounts[0], " ");
      const label = rest
        .replace(/\b(?:receipts?|statements?)\s*:/gi, " ")
        .replace(/[.,;:|]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      entries.push({ ref, side, label: label || undefined, date, amountCents: cents, raw: entryText.trim() });
    }
  }
  // Duplicated ref on one side (#20965 item 7 semantics): refuse, never drop.
  const seen = new Map<string, "receipt" | "statement">();
  for (const e of entries) {
    const prev = seen.get(e.ref);
    if (prev === e.side) {
      problems.push({ kind: "duplicate-ref", ref: e.ref, detail: `${e.ref} appears more than once on the ${e.side} side` });
    }
    seen.set(e.ref, e.side);
  }
  return { entries, problems };
}

// ── conversation entry rebuild (#21164 item 2, defects 3 + 4) ──────────────

interface RefState {
  /** The LATEST clean entry supplied for this ref — a corrected resend
   *  replaces the stale copy instead of piling onto it. */
  entry?: ReconcileEntry;
  /** Problems for this ref from the latest message that raised any. */
  problems: ReconcileParseProblem[];
}

interface CollectedItems {
  entries: ReconcileEntry[];
  problems: ReconcileParseProblem[];
}

/**
 * Rebuild the entry set from a conversation, LATEST-WINS per ref: when the
 * owner resends corrected entries, the latest message that supplies a ref
 * replaces the stale copy, and that ref's older parse problems are erased
 * with it — #21164 item 2 defect 3: the old error is never repeated after the
 * owner fixed it. A problem for a ref stands only while no later message
 * supplies a clean entry for it; a ref-less problem stands only while the
 * message that raised it is the latest one that raised any problem. Only
 * texts that carry refs AND amounts are entry messages — confirmation turns
 * ("confirm R2 S2") and ordinary chatter are skipped, never parsed as
 * entries. `current` (when given) is always the latest layer, even when it
 * carries no amounts yet — its parse problems must surface.
 */
function collectEntryItems(historyTexts: string[], current?: ReconcileParse): CollectedItems {
  const layers: ReconcileParse[] = [];
  for (const t of historyTexts) {
    const text = String(t ?? "");
    if (!RS_REF_RE.test(text) || !amountTokens(text).length) continue;
    layers.push(parseReconcileEntries(text));
  }
  if (current) layers.push(current);
  const state = new Map<string, RefState>();
  const refless: Array<{ problem: ReconcileParseProblem; msg: number }> = [];
  layers.forEach((parse, msg) => {
    for (const e of parse.entries) {
      const st = state.get(e.ref) ?? { problems: [] };
      st.entry = e;
      st.problems = [];
      state.set(e.ref, st);
    }
    for (const pr of parse.problems) {
      if (pr.ref) {
        const st = state.get(pr.ref) ?? { problems: [] };
        st.problems = [pr];
        state.set(pr.ref, st);
      } else {
        refless.push({ problem: pr, msg });
      }
    }
  });
  const entries: ReconcileEntry[] = [];
  const problems: ReconcileParseProblem[] = [];
  for (const st of state.values()) {
    if (st.problems.length) problems.push(...st.problems);
    else if (st.entry) entries.push(st.entry);
  }
  // A ref-less problem ("an amount line with no R#/S# ref") cannot be keyed to
  // a ref, so it stands only while the message that raised it is still the
  // LATEST layer: a corrected resend retires it (#21164 item 2 defect 3).
  const latest = layers.length - 1;
  for (const r of refless) {
    if (r.msg === latest) problems.push(r.problem);
  }
  return { entries, problems };
}

// ── arming ─────────────────────────────────────────────────────────────────

const RECIPE_NAMED_RE = /bookkeeping[\s-]?prep/i;
const WORKSHEET_ASK_RE = /\b(?:draft|prepare|build|make|create)\b[^.!?]{0,160}\bworksheet\b/i;
const MATCH_ASK_RE = /\bmatch(?:ing|ed)?\b[^.!?]{0,200}\breceipts?\b[^.!?]{0,200}\b(?:bank\s+)?statements?\b/i;
const RECONCILE_ASK_RE = /\breconcil\w*\b[^.!?]{0,200}\b(?:receipts?|statements?)\b/i;
const SECTION_HEADER_RE = /\b(?:receipts?|statements?)\s*:/i;
const CONFIRM_VERB_RE = /\b(?:confirm|matched?|match|pair|accept|approve|yes)\b/i;
/**
 * #21164 item 2 defect 1: a NEGATION is not an affirmation. "Do not match
 * R2 with S2", "Don't confirm R2 S2", "never pair R1 with S3" all refuse the
 * pairing — treating them as a confirmation would confirm the exact pair the
 * owner just vetoed. Fail closed: the owner restates the confirmation.
 */
const NEGATION_RE =
  /\b(?:do|does|did)\s+not\b|\b(?:don'?t|doesn'?t|didn'?t|won'?t|wouldn'?t|shan'?t|can'?t|couldn'?t|shouldn'?t|never)\b|\bnot\s+\w*(?:match|confirm|pair|accept|approve)/i;
/**
 * #21164 item 2 defect 1: a QUESTION about the matching ("Does R2 match
 * S2?", "what pairs with R1?", "is R2 matched to S2?") asks — it does not
 * confirm. A "?" anywhere, an interrogative opener, or an interrogative
 * word before the confirm verb disqualifies the message.
 */
const QUESTION_RE =
  /\?|^\s*(?:does|do|can|could|should|would|is|are|was|were|what|which|who|whom|why|how)\b|\b(?:does|is|are|was|were|what|which|how)\b[^.!?]*\b(?:match|confirm|pair|accept|approve)\w*/i;
/** A message that is NOTHING but an affirmation — never a confirmation of a specific pair. */
const BARE_AFFIRM_RE = /^\s*(?:yes|yeah|yep|yup|ok|okay|sure|do it|go ahead|confirm it|confirmed)\b[.!?]*\s*$/i;
/**
 * The held-candidates header the deterministic worksheet renders. WITH the
 * opening parenthesis means the worksheet actually HOLDS candidates
 * ("Held for your confirmation (1 group):"); WITHOUT it ("Held for your
 * confirmation: none — nothing was ambiguous.") means there is nothing to
 * confirm, so a bare affirmation is not answered with a confirmation ask.
 */
export const HELD_HEADER = "Held for your confirmation";
export const HELD_HEADER_HOLDS = "Held for your confirmation (";

export interface OwnerConfirmation {
  receiptRef: string;
  statementRef: string;
}

/**
 * An EXPLICIT owner confirmation naming exactly one receipt ref and one
 * statement ref ("confirm R2 S2", "yes, match R2 with S2"). A bare "yes" —
 * or a message naming more than one ref on either side — is NOT a
 * confirmation: null, so nothing is ever confirmed on an ambiguous reply.
 * #21164 item 2 defect 1: neither is a NEGATION ("do not match R2 with S2",
 * "Don't confirm R2 S2") or a QUESTION about the matching ("Does R2 match
 * S2?") — those refuse or ask; they never confirm. Explicit affirmatives
 * ("confirm R2 S2", "yes, match R2 to S2", "please confirm R2 and S2")
 * still confirm.
 */
export function parseOwnerConfirmation(message: string): OwnerConfirmation | null {
  const text = String(message ?? "");
  if (!CONFIRM_VERB_RE.test(text)) return null;
  if (NEGATION_RE.test(text) || QUESTION_RE.test(text)) return null;
  const refs = [...text.matchAll(REF_RE)].map((m) => `${m[1]}${m[2]}`);
  const rRefs = [...new Set(refs.filter((r) => r.startsWith("R")))];
  const sRefs = [...new Set(refs.filter((r) => r.startsWith("S")))];
  if (rRefs.length !== 1 || sRefs.length !== 1) return null;
  return { receiptRef: rRefs[0], statementRef: sRefs[0] };
}

export interface ReconcileArmingInput {
  message: string;
  /** Owner turns of this conversation, oldest first. */
  historyUserTexts?: string[];
  /** Assistant turns of this conversation, oldest first. */
  historyAssistantTexts?: string[];
  /** True when the active job's recipe/starter id is "bookkeeping-prep". */
  activeBookkeepingJob?: boolean;
}

function armingSignals(input: ReconcileArmingInput) {
  const message = String(input.message ?? "");
  const historyUserTexts = (input.historyUserTexts ?? []).map((t) => String(t ?? ""));
  const historyAssistantTexts = (input.historyAssistantTexts ?? []).map((t) => String(t ?? ""));
  const active = input.activeBookkeepingJob === true;
  const parse = parseReconcileEntries(message);
  const hasRsRefs = RS_REF_RE.test(message);
  const hasEntryContent = parse.entries.length > 0 || parse.problems.length > 0;
  const confirmation = parseOwnerConfirmation(message);
  const historyHasEntryContent = historyUserTexts.some((t) => RS_REF_RE.test(t) || SECTION_HEADER_RE.test(t));
  const recipeNamed = RECIPE_NAMED_RE.test(message);
  const worksheetAsk = WORKSHEET_ASK_RE.test(message) || MATCH_ASK_RE.test(message) || RECONCILE_ASK_RE.test(message);
  // A bare affirmation right after a worksheet that holds candidates: armed,
  // but answered with "name both refs" — never with a confirmation and never
  // with model arithmetic.
  const lastAssistant = historyAssistantTexts.length ? historyAssistantTexts[historyAssistantTexts.length - 1] : "";
  const bareAffirmAfterHeld =
    confirmation === null && BARE_AFFIRM_RE.test(message) && historyHasEntryContent && lastAssistant.includes(HELD_HEADER_HOLDS);
  // #21164 item 2 defect 4: a follow-up turn that supplies REAL entry data
  // (parsed entries, not just refs or questions) in a conversation that
  // already carried entries — e.g. "Statement: S1 Paper $42.15" after a
  // receipts-only turn — arms as a CONTINUATION: the pass combines it with
  // the earlier entries instead of asking the owner to resend both sides.
  const followUpArmed = historyHasEntryContent && parse.entries.length > 0;
  return {
    message,
    historyUserTexts,
    active,
    parse,
    hasRsRefs,
    hasEntryContent,
    confirmation,
    historyHasEntryContent,
    recipeNamed,
    worksheetAsk,
    bareAffirmAfterHeld,
    followUpArmed,
  };
}

/**
 * The arming predicate, pure and exported for tests. Arms when:
 *  (a) the message names the bookkeeping-prep recipe AND carries receipt/
 *      statement entries or R#/S# refs (fresh no-job chat, text alone);
 *  (b) the message asks for a draft bookkeeping worksheet / matching receipts
 *      to a bank statement AND carries such entries (the second repro);
 *  (c) a bookkeeping-prep job is active AND the message supplies or references
 *      entries, refs or a confirmation;
 *  (d) the message is an explicit confirmation AND either the job is active
 *      or the conversation already carried entries;
 *  (e) the message is a bare affirmation right after a worksheet that holds
 *      candidates — answered with "name both refs", never a confirmation;
 *  (f) the conversation already carried entries AND the message supplies
 *      real entry data — a one-sided follow-up (e.g. the statement side sent
 *      after a receipts-only turn) COMBINES with the earlier entries instead
 *      of asking the owner to resend both sides — #21164 item 2 defect 4.
 * It does NOT arm on unrelated chats that merely mention a dollar amount.
 */
export function armsBookkeepingReconcile(input: ReconcileArmingInput): boolean {
  const s = armingSignals(input);
  return (
    (s.recipeNamed && (s.hasRsRefs || s.hasEntryContent)) ||
    (s.worksheetAsk && s.hasEntryContent) ||
    (s.active && (s.hasEntryContent || s.hasRsRefs || s.confirmation !== null)) ||
    (s.confirmation !== null && (s.active || s.historyHasEntryContent)) ||
    s.bareAffirmAfterHeld ||
    s.followUpArmed
  );
}

// ── rendering ──────────────────────────────────────────────────────────────

/** "label, date" for a compact held-candidate line; "" when neither is given. */
function describeBare(item: { label?: string; date?: string }): string {
  const bits: string[] = [];
  if (item.label) bits.push(item.label);
  if (item.date) bits.push(item.date);
  return bits.join(", ");
}

/** "label (date)" for a pair/unmatched line; "" when neither is given. */
function describe(item: { label?: string; date?: string }, other?: { label?: string; date?: string }): string {
  const label = item.label || other?.label || "";
  const date = item.date || other?.date || "";
  if (label && date) return `${label} (${date})`;
  if (label) return label;
  return date;
}

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/**
 * The deterministic worksheet. Every figure in it comes from `formatMatchTotal`
 * of an exact integer-cent amount or total, so the evidence builder below can
 * vouch for each one and the figure guard never renders "$[not in your table]"
 * for it. The two unmatched totals are stated separately and are NEVER combined
 * into a net difference (the R13 -$6.00 / S12 +$6.00 case: "$12.00" must not
 * appear anywhere in the reply).
 */
export function renderReconciliation(result: MatchResult, opts?: { confirmedNote?: string }): string {
  const lines: string[] = [];
  lines.push("Bookkeeping worksheet — draft, chat only");
  lines.push("");
  lines.push(`Matched 1:1 (${plural(result.pairs.length, "pair")}):`);
  if (!result.pairs.length) lines.push("- none");
  for (const p of result.pairs) {
    const desc = describe(p.receipt, p.statement);
    lines.push(`- ${p.receipt.ref} ↔ ${p.statement.ref}${desc ? ` — ${desc}` : ""} — ${formatMatchTotal(p.amountCents)}`);
  }
  lines.push(`Matched total: ${formatMatchTotal(result.matchedTotalCents)}`);
  lines.push("");
  if (!result.duplicateCandidates.length) {
    // No parenthesis: a bare affirmation after THIS worksheet is not answered
    // with a confirmation ask (there is nothing held to confirm).
    lines.push(`${HELD_HEADER}: none — nothing was ambiguous.`);
  } else {
    lines.push(`${HELD_HEADER} (${plural(result.duplicateCandidates.length, "group")}):`);
    for (const c of result.duplicateCandidates) {
      const rPart = c.receipts.map((r) => `${r.ref}${describeBare(r) ? ` (${describeBare(r)})` : ""}`).join(", ");
      const sPart = c.statementLines.map((s) => `${s.ref}${describeBare(s) ? ` (${describeBare(s)})` : ""}`).join(", ");
      const example = `confirm ${c.receipts[0].ref} ${c.statementLines[0].ref}`;
      lines.push(
        `- ${formatMatchTotal(c.amountCents)} — receipts ${rPart} vs statement ${sPart}. ` +
          `Held, not matched and not dropped. To confirm a pair, name both refs, e.g. "${example}".`,
      );
    }
  }
  lines.push("");
  lines.push(`Unmatched receipts (${plural(result.unmatchedReceipts.length, "receipt")}):`);
  if (!result.unmatchedReceipts.length) lines.push("- none");
  for (const r of result.unmatchedReceipts) {
    const desc = describe(r);
    lines.push(`- ${r.ref}${desc ? ` — ${desc}` : ""} — ${formatMatchTotal(r.amountCents)}`);
  }
  lines.push(`Unmatched receipts total: ${formatMatchTotal(result.unmatchedReceiptTotalCents)}`);
  lines.push("");
  lines.push(`Unmatched statement lines (${plural(result.unmatchedStatementLines.length, "line")}):`);
  if (!result.unmatchedStatementLines.length) lines.push("- none");
  for (const s of result.unmatchedStatementLines) {
    const desc = describe(s);
    lines.push(`- ${s.ref}${desc ? ` — ${desc}` : ""} — ${formatMatchTotal(s.amountCents)}`);
  }
  lines.push(`Unmatched statement lines total: ${formatMatchTotal(result.unmatchedStatementTotalCents)}`);
  lines.push("");
  lines.push(
    `Summary — matched total ${formatMatchTotal(result.matchedTotalCents)} · unmatched receipts total ` +
      `${formatMatchTotal(result.unmatchedReceiptTotalCents)} · unmatched statement lines total ` +
      `${formatMatchTotal(result.unmatchedStatementTotalCents)}.`,
  );
  if (opts?.confirmedNote) lines.push(opts.confirmedNote);
  lines.push("");
  lines.push("Draft worksheet only — this reply stays in the chat: no files were created and nothing was sent.");
  return lines.join("\n");
}

/**
 * The exact deterministic figures/text as figure-guard evidence (calcTexts):
 * the rendered worksheet itself plus every formatted amount and total from the
 * MatchResult. Only these — nothing invented rides along, so an unrelated
 * fabricated figure appended to the reply is still stripped by
 * stripUnverifiedTableFigures.
 */
export function bookkeepingGuardEvidence(result: MatchResult, rendered: string): string[] {
  const texts: string[] = [rendered];
  for (const p of result.pairs) texts.push(formatMatchTotal(p.amountCents));
  for (const c of result.duplicateCandidates) texts.push(formatMatchTotal(c.amountCents));
  for (const r of result.unmatchedReceipts) texts.push(formatMatchTotal(r.amountCents));
  for (const s of result.unmatchedStatementLines) texts.push(formatMatchTotal(s.amountCents));
  texts.push(formatMatchTotal(result.matchedTotalCents));
  texts.push(formatMatchTotal(result.unmatchedReceiptTotalCents));
  texts.push(formatMatchTotal(result.unmatchedStatementTotalCents));
  return texts;
}

/**
 * Build the TableFigureEvidence object for a bookkeeping-reconciliation turn:
 * the deterministic figures ride in as `calcTexts` (the SAME channel a
 * calculate result uses), so the guard admits exactly the worksheet's figures
 * and nothing else — no section is exempt, and an invented figure in the
 * surrounding text is still stripped. `tables`/`pastedTables`/`historyTables`
 * stay the server's own payloads (a pipe table the owner pasted still vouches
 * for its cells); `inJourney` follows the active-job flag.
 */
export function bookkeepingFigureEvidence(args: {
  evidenceTexts: string[];
  message: string;
  historyOwnerTexts: string[];
  tables?: TablePayload[];
  pastedTables?: TablePayload[];
  inJourney?: boolean;
}): TableFigureEvidence {
  return {
    tables: args.tables ?? [],
    pastedTables: args.pastedTables ?? parsePastedTables(args.message),
    historyTables: args.historyOwnerTexts.flatMap((t) => parsePastedTables(String(t ?? ""))),
    calcTexts: args.evidenceTexts,
    ownerText: args.message,
    historyOwnerText: args.historyOwnerTexts.join("\n"),
    inJourney: args.inJourney === true,
  };
}

// ── deterministic replies for the non-worksheet cases ──────────────────────

function renderAskToCorrect(problems: ReconcileParseProblem[]): string {
  const lines = [
    "I can't reconcile these entries yet — please correct them. Nothing has been matched, dropped or totalled:",
  ];
  for (const p of problems) lines.push(`- ${p.detail}`);
  lines.push(
    "Fix the entries above and resend them (each with its R# or S# ref and one amount). " +
      "I'll then match them 1:1 in exact cents, hold anything ambiguous for you, and keep the reply in chat.",
  );
  return lines.join("\n");
}

function renderAskForEntries(receiptCount: number, statementCount: number): string {
  if (!receiptCount && !statementCount) {
    return (
      'I don\'t have any receipt or statement entries yet. Send them with their refs — R# for receipts, ' +
      'S# for statement lines — one per line or separated by semicolons, each entry with its ref, a label ' +
      'and the amount exactly as you wrote it. I\'ll then match them one receipt to one statement line in ' +
      'exact cents in chat. Draft only: no files, nothing sent.'
    );
  }
  const sides = [
    receiptCount ? plural(receiptCount, "receipt") : "no receipts",
    statementCount ? plural(statementCount, "statement line") : "no statement lines",
  ];
  return (
    `So far I have ${sides[0]} and ${sides[1]} — a reconciliation needs both sides. ` +
    `Send the missing side with its refs (R# for receipts, S# for statement lines) and I'll match them ` +
    `one receipt to one statement line in exact cents in chat. Draft only: no files, nothing sent.`
  );
}

function renderNotAHeldCandidate(result: MatchResult, confirmation: OwnerConfirmation): string {
  const lines = [
    `${confirmation.receiptRef}/${confirmation.statementRef} is not a held candidate, so I can't confirm it — ` +
      `nothing was matched or dropped.`,
  ];
  if (result.duplicateCandidates.length) {
    lines.push("Currently held candidates:");
    for (const c of result.duplicateCandidates) {
      const rPart = c.receipts.map((r) => r.ref).join(", ");
      const sPart = c.statementLines.map((s) => s.ref).join(", ");
      lines.push(`- ${formatMatchTotal(c.amountCents)} — receipts ${rPart} vs statement ${sPart}`);
    }
    lines.push('Name both refs of the pair you want confirmed, e.g. "confirm R2 S2".');
  } else {
    lines.push("There are no held candidates right now — every parsed entry is already matched or unmatched.");
  }
  return lines.join("\n");
}

function renderBareAffirm(): string {
  return (
    'A bare "yes" doesn\'t confirm anything — I only confirm a pair you name explicitly. ' +
    'Name both refs of the pair you want confirmed, e.g. "confirm R2 S2" (the receipt ref and the statement ref). ' +
    "Nothing has been matched or dropped in the meantime."
  );
}

function renderMatchFailure(err: unknown): string {
  const detail = err instanceof Error ? err.message : String(err);
  return (
    `I couldn't run the reconciliation on these entries (${detail}). Nothing has been matched, dropped or ` +
    `totalled — please correct the entries and resend them. Draft only: no files, nothing sent.`
  );
}

// ── the pass ───────────────────────────────────────────────────────────────

export interface ReconcilePassInput {
  message: string;
  /** Owner turns of this conversation, oldest first (for confirmation rebuilds). */
  historyUserTexts?: string[];
  /** Assistant turns of this conversation, oldest first (bare-affirm detection). */
  historyAssistantTexts?: string[];
  activeBookkeepingJob?: boolean;
}

export interface ReconcilePassResult {
  armed: boolean;
  /** Why the turn armed (tests/pins); absent when not armed. */
  reason?: "recipe" | "worksheet-ask" | "active-job" | "confirmation" | "follow-up";
  kind?: "worksheet" | "confirmation" | "ask-to-correct" | "ask-for-entries" | "ask-for-refs";
  /** The deterministic reply. Present exactly when armed. */
  reply?: string;
  /** Exact deterministic figures/text for the figure guard's calcTexts. */
  evidenceTexts?: string[];
  /** The MatchResult behind a worksheet/confirmation reply (tests/pins). */
  matchResult?: MatchResult;
}

/**
 * The one deterministic pass, used by BOTH arming doors: a fresh no-job chat
 * armed from message text alone, and an active bookkeeping-prep job. Returns
 * the reply text plus the figure-guard evidence; never touches the DB, the
 * network, a model or a clock, and never creates a job, a file or a send.
 */
export function runBookkeepingReconcilePass(input: ReconcilePassInput): ReconcilePassResult {
  const s = armingSignals(input);
  const recipeArmed = s.recipeNamed && (s.hasRsRefs || s.hasEntryContent);
  const askArmed = s.worksheetAsk && s.hasEntryContent;
  const jobArmed = s.active && (s.hasEntryContent || s.hasRsRefs || s.confirmation !== null);
  const confirmArmed = s.confirmation !== null && (s.active || s.historyHasEntryContent);
  // #21164 item 2 defect 4: a follow-up that supplies real entry data in a
  // conversation that already carried entries arms as a CONTINUATION and
  // combines with the earlier entries instead of asking for a resend.
  if (!recipeArmed && !askArmed && !jobArmed && !confirmArmed && !s.bareAffirmAfterHeld && !s.followUpArmed) return { armed: false };

  const reason: ReconcilePassResult["reason"] = recipeArmed
    ? "recipe"
    : askArmed
      ? "worksheet-ask"
      : jobArmed
        ? "active-job"
        : s.followUpArmed && s.confirmation === null && !s.bareAffirmAfterHeld
          ? "follow-up"
          : "confirmation";

  // 0) A bare affirmation after a held-candidates worksheet: ask the owner to
  //    name both refs. Never a confirmation, never model arithmetic.
  if (s.bareAffirmAfterHeld) {
    return { armed: true, reason: reason ?? "confirmation", kind: "ask-for-refs", reply: renderBareAffirm() };
  }

  // 1) Explicit confirmation — rebuild the items from the conversation's own
  //    entry messages (LATEST message that supplies each ref wins, so a
  //    corrected resend replaces the stale copy and its old parse error is
  //    never repeated — #21164 item 2 defect 3), replay every EARLIER explicit
  //    confirmation the owner already gave in chronological order (so
  //    confirming a second held group never drops the first — defect 2), then
  //    confirm ONLY the named pair when it is a held candidate. A confirmation
  //    never falls back to the model. Only history texts that carry refs AND
  //    amounts are entry messages: the confirmation reply itself
  //    ("confirm R2 S2") and ordinary chatter are skipped, never parsed as
  //    entries.
  if (s.confirmation) {
    const collected = collectEntryItems(s.historyUserTexts);
    if (collected.problems.length) {
      return { armed: true, reason, kind: "ask-to-correct", reply: renderAskToCorrect(collected.problems) };
    }
    const receipts = collected.entries.filter((e) => e.side === "receipt").map(toInput);
    const statements = collected.entries.filter((e) => e.side === "statement").map(toInput);
    if (!receipts.length || !statements.length) {
      return { armed: true, reason, kind: "ask-for-entries", reply: renderAskForEntries(receipts.length, statements.length) };
    }
    let base: MatchResult;
    try {
      base = matchReceiptsToStatement(receipts, statements);
    } catch (err) {
      return { armed: true, reason, kind: "ask-to-correct", reply: renderMatchFailure(err) };
    }
    // Replay the earlier confirmations first, oldest turn first. A past
    // confirmation whose pair is no longer held (already confirmed, or the
    // entries were corrected underneath it) is skipped — the CURRENT
    // confirmation below decides this turn's reply.
    let current = base;
    const confirmedNotes: string[] = [];
    for (const t of s.historyUserTexts) {
      const past = parseOwnerConfirmation(t);
      if (!past) continue;
      const pastIdx = current.duplicateCandidates.findIndex(
        (c) =>
          c.receipts.some((r) => r.ref === past.receiptRef) &&
          c.statementLines.some((st) => st.ref === past.statementRef),
      );
      if (pastIdx < 0) continue;
      try {
        current = confirmCandidatePair(current, pastIdx, past.receiptRef, past.statementRef);
        confirmedNotes.push(`${past.receiptRef} ↔ ${past.statementRef}`);
      } catch {
        // An ambiguous or stale past confirmation never blocks the current one.
      }
    }
    const idx = current.duplicateCandidates.findIndex(
      (c) =>
        c.receipts.some((r) => r.ref === s.confirmation!.receiptRef) &&
        c.statementLines.some((st) => st.ref === s.confirmation!.statementRef),
    );
    if (idx < 0) {
      return { armed: true, reason, kind: "ask-to-correct", reply: renderNotAHeldCandidate(current, s.confirmation) };
    }
    let confirmed: MatchResult;
    try {
      confirmed = confirmCandidatePair(current, idx, s.confirmation.receiptRef, s.confirmation.statementRef);
    } catch (err) {
      return { armed: true, reason, kind: "ask-to-correct", reply: renderMatchFailure(err) };
    }
    confirmedNotes.push(`${s.confirmation.receiptRef} ↔ ${s.confirmation.statementRef}`);
    const reply = renderReconciliation(confirmed, {
      confirmedNote: `Confirmed by the owner: ${confirmedNotes.join(", ")}.`,
    });
    return {
      armed: true,
      reason,
      kind: "confirmation",
      reply,
      evidenceTexts: bookkeepingGuardEvidence(confirmed, reply),
      matchResult: confirmed,
    };
  }

  // 2) Fresh / active entry pass — STRICT: any parse problem asks the owner to
  //    correct it; partial data is never matched or totalled.
  //    #21164 item 2 defect 4: when THIS message supplies only ONE side, it
  //    COMBINES with the entries the conversation already carries (latest wins
  //    per ref) instead of asking the owner to resend both sides. A message
  //    that carries both sides stands alone — a fresh worksheet never mixes
  //    with an earlier one.
  const currentHasReceipts = s.parse.entries.some((e) => e.side === "receipt");
  const currentHasStatements = s.parse.entries.some((e) => e.side === "statement");
  const oneSided = currentHasReceipts !== currentHasStatements;
  const collected = oneSided
    ? collectEntryItems(s.historyUserTexts, s.parse)
    : { entries: s.parse.entries, problems: s.parse.problems };
  if (collected.problems.length) {
    return { armed: true, reason, kind: "ask-to-correct", reply: renderAskToCorrect(collected.problems) };
  }
  const receipts = collected.entries.filter((e) => e.side === "receipt").map(toInput);
  const statements = collected.entries.filter((e) => e.side === "statement").map(toInput);
  if (!receipts.length || !statements.length) {
    return { armed: true, reason, kind: "ask-for-entries", reply: renderAskForEntries(receipts.length, statements.length) };
  }
  let result: MatchResult;
  try {
    result = matchReceiptsToStatement(receipts, statements);
  } catch (err) {
    return { armed: true, reason, kind: "ask-to-correct", reply: renderMatchFailure(err) };
  }
  const reply = renderReconciliation(result);
  return {
    armed: true,
    reason,
    kind: "worksheet",
    reply,
    evidenceTexts: bookkeepingGuardEvidence(result, reply),
    matchResult: result,
  };
}
