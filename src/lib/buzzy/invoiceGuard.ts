/**
 * H-23 — an invoice's From line is the owner's words or their confirmed
 * profile, and an under-specified invoice asks instead of printing blanks.
 *
 * The live failure: an under-specified "write an invoice" ask produced a
 * deliverable whose From line carried a title `search_my_work` had recalled
 * ("THE NEW US SAFETY STANDARD FOR CEILINGS") and whose fields were generic
 * placeholders ([Client Name], [Your Company], TBD). Neither shape is caught
 * anywhere else: `withoutPlaceholderExamples` only trims an "e.g." clause
 * inside brackets, and `stripBracketBlanks` only runs on a printable turn —
 * so a placeholder invoice and a recalled-title sender both sailed through
 * every existing guard.
 *
 * The two rules this module enforces, deterministically:
 *
 *   (a) a labelled sender line (From / Issued by / Prepared by / Sent by /
 *       Supplier / Vendor) stays ONLY when its value traces to the owner's
 *       own words or confirmed company/profile facts — a value that merely
 *       matches a title `search_my_work` returned this turn is never sender
 *       evidence, and an untraceable line is removed, not printed;
 *   (b) generic placeholders ([Client Name], [Your Company], [Date], TBD…)
 *       are not invoice content: a line whose whole content is placeholders
 *       is removed, the missing facts are named, and the caller turns the
 *       reply into an ask for the missing job/client details — the same move
 *       the #791 research opener makes when the journey is not answered yet.
 *
 * Pure string functions on purpose: the approval path, the turn's review and
 * this guard's tests run exactly one implementation, the same standard as
 * `customerProposalChecks` and the reminder's checks.
 */

// #21228 item 3 (PR #1035 round 2): the follow-up fact extractor must resolve
// the amount the owner SETTLED on — a correction supersedes the superseded
// figure, and a deposit is never the amount due — and must capture the client
// name in full. The money helpers below are the same integer-cents pair the
// dedup path already uses (expenseDedup.ts is import-free, so this adds no
// cycle): parse "$1,200" to cents, format cents back as "$1,200.00".
import { formatCents, parseAmountToCents } from "./expenseDedup";

// ── sender lines ─────────────────────────────────────────────────────────

/**
 * The sender label table. Deliberately narrow — the same families
 * `paperParties.ts` treats as sender fields — and the label must be
 * line-leading (optionally a list marker, bold, or a heading) with a
 * separator, so "from time to time" and "Total from the quote" are not
 * sender lines. Bold may wrap the label ("**From:** Acme") or trail the
 * separator ("From:** Acme"); the captured value is sanitised of `*`.
 */
const SENDER_LABELS_SRC = "(?:from|issued by|prepared by|sent by|supplier|vendor|seller)";
const SENDER_LINE_SRC =
  "^[ \\t]*(?:[-*•][ \\t]*)?(?:\\*{0,2}|#{1,6}[ \\t]*)?" +
  SENDER_LABELS_SRC +
  "(?:\\*{0,2})?[ \\t]*[:\\-–—][ \\t]*(.*)$";
/** One anchored match per line (no `g` flag — `test`/`exec` stay stateless).
 *  The `m` flag lets `looksLikeInvoice` test a whole multi-line surface.
 *  Value may be empty so a label-only "**From:**" line's block is checked. */
const SENDER_LINE_RE = new RegExp(SENDER_LINE_SRC, "im");

/** Lines that END the sender address/contact block (next invoice field, list, etc.). */
const SENDER_BLOCK_STOP_RE =
  /^\s*(?:[-*•]\s*)?(?:\*{0,2})?(?:to|bill\s+to|invoice\s+to|client|customer|recipient|date|invoice\s*(?:number|no\.?|#)?|inv\s*#|due(?:\s+date)?|total|subtotal|amount|balance(?:\s+due)?|terms|notes?|description|item|service|job|project|reference|po\s*#|for|from|issued\s+by|prepared\s+by|sent\s+by|supplier|vendor|seller)\b\s*[:#\-–—]/i;

function isSenderBlockBreak(line: string): boolean {
  const t = String(line ?? "");
  if (!t.trim()) return true;
  if (/^\s*#{1,6}\s/.test(t) || /^\s*\|/.test(t)) return true;
  if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(t)) return true;
  if (/^\s*\**invoice\s*\**$/i.test(t)) return true;
  return SENDER_BLOCK_STOP_RE.test(t);
}

function cleanSenderLineText(raw: string): string {
  return String(raw ?? "").replace(/\*/g, " ").replace(/\s+/g, " ").trim();
}

/** Words that carry no identity in a sender value: filler and company suffixes. */
const SENDER_STOPWORDS = new Set([
  "the", "and", "for", "with", "from", "that", "this", "your", "into", "over",
  "have", "has", "was", "were", "are", "you", "all", "any", "but", "not",
  "ltd", "limited", "llc", "inc", "co", "company", "pty", "plc", "gmbh",
]);

function normalizeEvidence(text: string): string {
  return String(text ?? "").toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * #21180 item 3 (PR #1030 round 2): curly quotes (U+2019 ’ / U+2018 ‘, as
 * typed by mobile keyboards and macOS) carry the same meaning as the
 * straight apostrophe in every negation/cancellation pattern here.
 * Normalising the input ONCE at the top of the public entry points is the
 * safest fix — every regex below then matches both spellings without a
 * `['’]` class sprinkled through a dozen patterns.
 */
function normalizeApostrophes(text: string): string {
  return String(text ?? "").replace(/[\u2018\u2019\u201A\u201B\u02BC\uFF07]/g, "'");
}

/**
 * True when the sender value traces to the evidence (the owner's own words
 * plus confirmed company/profile facts). Whole-value substring first; then
 * every significant word of the value must appear — a value whose only
 * missing word is a company suffix ("Acme Roofing Ltd" against "Acme
 * Roofing") still traces, while a recalled document title ("THE NEW US
 * SAFETY STANDARD FOR CEILINGS") traces only when the owner said those
 * words too, which is exactly the rule: owner words, never a search hit.
 */
function senderTraced(value: string, evidenceNorm: string): boolean {
  const v = value.toLowerCase().replace(/\s+/g, " ").trim();
  if (v.length < 2) return false;
  if (evidenceNorm.includes(v)) return true;
  const words = v.match(/[a-z0-9][a-z0-9&'.-]{3,}/g) ?? [];
  const significant = words.filter((w) => !SENDER_STOPWORDS.has(w));
  if (!significant.length) return false;
  return significant.every((w) => evidenceNorm.includes(w));
}

// ── generic placeholders ─────────────────────────────────────────────────

/**
 * The generic placeholder shapes an invoice must not print. Bracketed
 * placeholders naming a concrete missing fact are this product's convention
 * on OTHER journeys (a proposal's open question is allowed to name its
 * blank); on an invoice the reviewer's rule is stricter — ask for the fact
 * instead. Scoped to invoice-marked surfaces, so nothing elsewhere changes.
 */
const PLACEHOLDER_BODY_SRC =
  "(?:" +
  "client(?:'?s)?|customer(?:'?s)?|your\\s+company|company|business|your\\s+name|name|address|date|amount|total|price|due\\s+date|invoice|your\\s+details?|details?|contact|phone|email" +
  ")\\s*(?:name|number|no\\.?|#|details?|info(?:rmation)?|address)?";
const PLACEHOLDER_SRC = `\\[\\s*${PLACEHOLDER_BODY_SRC}\\s*\\]`;
const GENERIC_PLACEHOLDER_RE_G = new RegExp(PLACEHOLDER_SRC, "gi");
const TBD_RE = /\bT(?:BD|BC)\b/;
/**
 * Field labels a placeholder-only line may carry. Explicit on purpose: a
 * line with real content plus one placeholder ("Roofing repair - [Date]")
 * is NOT placeholder-only and stays — the guard reports the missing fact
 * and asks, it never eats prose.
 */
const FIELD_LABEL_RE = new RegExp(
  "^\\s*(?:bill to|invoice to|from|issued by|prepared by|sent by|to|client(?:'?s)?|customer(?:'?s)?|supplier|vendor|seller|address|date|amount|total|price|due date|contact|phone|email|your\\s+company|company|business|your\\s+name|name|invoice\\s*(?:number|no\\.?|#)?|inv\\s*#|details?)\\s*[:\\-–—]\\s*",
  "i",
);

/** Civilian name of the fact a placeholder stands for, for the ask. */
function factName(placeholder: string): string {
  const p = placeholder.toLowerCase();
  if (/^t(?:bd|bc)$/i.test(p)) return `the detail you left as ${p.toUpperCase()}`;
  if (/client|customer/.test(p)) return "the client's name";
  if (/company|business/.test(p)) return "your company or business name";
  if (/your name/.test(p)) return "your name";
  if (/address/.test(p)) return "the address";
  if (/due/.test(p)) return "the due date";
  if (/date/.test(p)) return "the date";
  if (/amount|total|price/.test(p)) return "the amount";
  if (/number|no\.?|#/.test(p)) return "the invoice number";
  if (/contact|phone|email/.test(p)) return "the contact details";
  if (/details?/.test(p)) return "the details";
  return p;
}

/**
 * True when the line's whole content is placeholders: strip list markers,
 * bold, a leading field label and separators, and what is left is nothing
 * but placeholder/TBD tokens, commas, "and" and whitespace. "Bill to:
 * [Client Name]" and "- [Your Company]" and a lone "TBD" are placeholder
 * lines; "Bill to: [Client Name] — confirm before sending" is prose that
 * happens to carry one and stays (its placeholder is still reported).
 */
function isPlaceholderOnlyLine(line: string): boolean {
  const rest = line
    .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
    .replace(/\*{1,2}/g, "")
    .replace(FIELD_LABEL_RE, "")
    .trim();
  if (!rest) return false;
  const stripped = rest
    .replace(GENERIC_PLACEHOLDER_RE_G, "")
    .replace(TBD_RE, "")
    .replace(/[,;+]|\band\b/gi, "")
    .trim();
  return !stripped;
}

// ── the invoice test and the settle ──────────────────────────────────────

/**
 * Is this surface an invoice? It must carry a labelled sender line AND an
 * invoice-specific mark: a Bill-to/Invoice-to field, an invoice number, an
 * "Invoice" heading, or a line that is nothing but "Invoice". A letter or
 * minutes that happens to open "From: Dana" or mention "invoice 1042" in
 * prose is NOT caught — the overdue-reminder journey keeps its own checks.
 */
export function looksLikeInvoice(text: string): boolean {
  const src = String(text ?? "");
  if (!src.trim()) return false;
  // An invoice is identified by its own heading or its invoice-number field —
  // a From line is NOT required (an invoice missing From must still be checked).
  // Ordinary letters mentioning "invoice 1042" in prose match none of these.
  const invoiceHeading =
    /^\s*#{1,6}\s*\**invoice\b/im.test(src) || /^\s*\**invoice\s*\**$/im.test(src);
  const invoiceNumberField =
    /^\s*(?:[-*•]\s*)?(?:\*\*)?(?:invoice\s*(?:number|no\.?|#)|inv\s*(?:#|no\.?))\s*\**\s*[:#\-–—]/im.test(src);
  if (invoiceHeading || invoiceNumberField) return true;
  if (!SENDER_LINE_RE.test(src)) return false;
  return /\b(?:bill to|invoice to)\b/i.test(src) || /\binvoice\s*(?:number|no\.?|#)\b/i.test(src);
}

export interface InvoiceSettleOptions {
  /**
   * The owner's own words plus confirmed company/profile facts, joined —
   * the ONLY sender evidence. `search_my_work` hit titles must never be
   * part of it; pass them as `searchTitles` so they can be reported.
   */
  ownerWords: string;
  /** Titles `search_my_work` returned this turn, for the log line. */
  searchTitles?: ReadonlyArray<string>;
}

export interface InvoiceSettle {
  /** The deliverable with untraceable sender lines and placeholder lines removed. */
  text: string;
  /** Sender lines removed because the owner never stated the value. */
  strippedSenders: string[];
  /** Of those, the ones matching a title `search_my_work` recalled this turn. */
  searchTitleSenders: string[];
  /** Civilian names of the missing facts a placeholder stood for. */
  missing: string[];
  /** True when the invoice must not ship as-is: the caller turns it into an ask. */
  underSpecified: boolean;
  /** The deterministic ask, when `underSpecified`. */
  ask: string | null;
}

function joinList(items: string[]): string {
  if (items.length === 1) return items[0];
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * Settle one invoice-marked surface. Sender lines whose value does not
 * trace to the owner's words / confirmed facts are removed (a recalled
 * document title is never sender evidence); placeholder-only lines are
 * removed and their facts named; when anything was removed, the result is
 * `underSpecified` with an ask for the missing job/client details — an
 * invoice with blanks or a guessed sender is worse than a question.
 */
export function settleInvoiceDraft(text: string, opts: InvoiceSettleOptions): InvoiceSettle {
  const src = String(text ?? "");
  const evidence = normalizeEvidence(opts.ownerWords);
  const titles = (opts.searchTitles ?? [])
    .map((t) => String(t ?? "").trim().toLowerCase())
    .filter(Boolean);

  const strippedSenders: string[] = [];
  const searchTitleSenders: string[] = [];
  const missing: string[] = [];
  const outLines: string[] = [];
  let missingSenderBlock = false;
  const isTitleHit = (v: string) =>
    titles.some((t) => v.toLowerCase() === t || v.toLowerCase().includes(t));

  const lines = src.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const sender = SENDER_LINE_RE.exec(line);
    if (sender) {
      const value = cleanSenderLineText(sender[1] ?? "");
      let tracedInline = false;
      if (value) {
        const traced = senderTraced(value, evidence);
        if (isTitleHit(value)) searchTitleSenders.push(value);
        if (traced) {
          tracedInline = true;
          outLines.push(line);
        } else {
          strippedSenders.push(value); // an untraceable sender line is never printed
        }
      } else {
        outLines.push(line); // label-only "**From:**" — keep only if its block traces
      }

      // Whole sender block: lines under From (extra name lines, street/city
      // address lines, contact lines). A recalled title on the line UNDER
      // "From: SKYX Platforms Corp." is caught here; legitimate profile
      // address lines trace to profile/company evidence and are kept verbatim.
      let blockKept = tracedInline ? 1 : 0;
      let j = i + 1;
      for (; j < lines.length && j - i <= 5; j++) {
        const next = lines[j];
        if (isSenderBlockBreak(next)) break;
        const blockVal = cleanSenderLineText(next.replace(/^\s*[-*•]\s+/, ""));
        if (!blockVal) break;
        if (senderTraced(blockVal, evidence)) {
          outLines.push(next);
          blockKept++;
        } else {
          strippedSenders.push(blockVal);
          if (isTitleHit(blockVal)) searchTitleSenders.push(blockVal);
        }
      }
      i = j - 1;
      if (!tracedInline && blockKept === 0 && !value) {
        outLines.pop(); // drop the dangling label-only From line
        missingSenderBlock = true;
      }
      continue;
    }

    const placeholders = line.match(GENERIC_PLACEHOLDER_RE_G) ?? [];
    const tbd = line.match(TBD_RE);
    if (placeholders.length || tbd) {
      for (const p of placeholders) {
        const name = factName(p);
        if (!missing.includes(name)) missing.push(name);
      }
      if (tbd) {
        const name = factName(tbd[0]);
        if (!missing.includes(name)) missing.push(name);
      }
      if (isPlaceholderOnlyLine(line)) continue; // the blank line is not content
    }
    outLines.push(line);
  }

  const settledText = outLines.join("\n");
  const senderProblem = strippedSenders.length > 0 || missingSenderBlock;
  const underSpecified = senderProblem || missing.length > 0;
  let ask: string | null = null;
  if (underSpecified) {
    const needs: string[] = [];
    if (senderProblem) {
      needs.push("who the invoice is from — your name or business, in your own words");
    }
    for (const m of missing) needs.push(m);
    const why = senderProblem
      ? "its From line would name someone or carry a detail you never said"
      : "it would go out with blanks in it";
    ask =
      `I can't write this invoice yet — ${why}. ` +
      `Tell me ${joinList(needs)}, and I'll write it from your own facts only.`;
  }

  return { text: settledText, strippedSenders, searchTitleSenders, missing, underSpecified, ask };
}

// ── Pre-turn under-specified invoice ask (H-23 Daily E2E #20887) ─────────────

/** The make/send verb + "invoice" shape (not a question ABOUT an invoice). */
const INVOICE_WRITE_ASK_RE =
  /\b(?:send|write|draft|make|create|prepare|generate|bill|issue)\b[^.!?\n]{0,30}\binvoices?\b/i;

/**
 * buzzygrok #20926 item 4: the interceptor only owns NEW invoice-creation
 * asks that lack essential facts. Every shape below is NOT that, and each one
 * was reproduced being wrongly intercepted at 7f17f341:
 *
 *   (a) edits/refinements of an invoice that already exists
 *       ("Make this invoice shorter", "change/update the invoice …");
 *   (b) how-to/explanation questions ("Can you explain how to write an
 *       invoice in QuickBooks?");
 *   (c) negated, show-only or query turns ("Don't send the invoice, just show
 *       me the totals", "Make a list of invoices that are overdue");
 *   (d) template/sample requests ("Generate an invoice template I can reuse");
 *   (e) asks that point at details already given ("Create an invoice from the
 *       details above") — the conversation carries the facts, and the
 *       render-time placeholder guard is the backstop for a truly blank one.
 */
/** (a) A demonstrative/possessive pointing at an invoice already on the table. */
const EXISTING_INVOICE_RE = /\b(?:this|that|these|those|the|it|its|our|my|your|last|previous|existing|current|same|draft)\s+invoices?\b/i;
/** (a) Refinement verbs/adjectives — an edit, not a creation. */
const INVOICE_REFINE_RE =
  /\b(?:shorten|shorter|shortens|longer|lengthen|change|changed|changing|changes|updates?|updating|revis(?:e|es|ed|ing)|revision|revisions|edits?|editing|fix(?:es|ed)?|correct(?:s|ed|ing)?|adjust(?:s|ed|ing)?|tweak(?:s|ed|ing)?|amend(?:s|ed|ing)?|rewrit(?:e|es|ing|ten)|rework(?:s|ed|ing)?|polish(?:es|ed|ing)?|improv(?:e|es|ed|ing)|reformat|restructure|simplif(?:y|ies|ied)|redo|finali[sz]e[ds]?)\b/i;
/** (b) How-to / explanation shapes anywhere in the ask. */
const INVOICE_HOWTO_RE =
  /\b(?:how\s+to|how\s+do(?:es)?|how\s+can|how\s+would|how\s+should|explain|walk\s+(?:me|us)\s+through|step[-\s]by[-\s]step|steps?\s+(?:to|for)|tutorial|guide\s+to|teach\s+me|best\s+way\s+to|tips?\s+for|what\s+are\s+the\s+steps)\b/i;
/** (c) The send/write verb is negated or held off. */
const INVOICE_NEGATED_RE =
  /\b(?:don't|dont|do\s+not|never|stop|hold\s+off|holding\s+off|not)\s+(?:to\s+)?(?:send|write|draft|create|make|generate|prepare|issue|bill|produce|submit)\b/i;
/**
 * #21131 item 1: the negation targets the CREATION of the invoice
 * ("Don't write the invoice for Acme Corp.", "don't create/draft/make/…").
 * Delivery verbs (send/submit) are deliberately absent — "do not send
 * anything" scopes sending, not the writing, and stays an answer.
 *
 * #21164 item 3 (PR #1030 review): the refusal-to-create phrasings the
 * verb-adjacent form missed — "I don't want you to write an invoice…",
 * "No invoice for Acme Corp, please.", "I no longer need the invoice…",
 * "I don't need that invoice…" — are refusals too and must leave the
 * forced path. `send` stays OUT of every branch: "do not send the invoice
 * to Acme Corp yet." prohibits delivery, not creation, and stays an answer.
 *
 * #21180 item 3 (PR #1030 round 2): "I don't want an invoice…" — the
 * want-form with no creation verb — is a refusal too; and every regex here
 * runs on apostrophe-normalised input, so curly quotes (U+2019) typed on
 * mobile/macOS match exactly like straight ones (see normalizeApostrophes).
 */
const INVOICE_NEGATED_CREATION_RE = new RegExp(
  "\\b(?:don't|dont|do\\s+not|never|stop)\\s+(?:to\\s+)?(?:write|draft|create|make|generate|prepare|issue|bill|produce)\\b" +
  "|" +
  "\\b(?:don't|dont|do\\s+not|never)\\s+want\\s+(?:you\\s+|us\\s+|anyone\\s+)?(?:to\\s+)?(?:write|draft|create|make|generate|prepare|issue|bill|produce)\\b" +
  "|" +
  "\\b(?:don't|dont|do\\s+not|never)\\s+want\\s+(?:an?\\s+|the\\s+|that\\s+|this\\s+|my\\s+|our\\s+|your\\s+)?invoices?\\b" +
  "|" +
  "\\bno\\s+invoices?\\b(?!\\s*(?:number|no\\.?|#))" +
  "|" +
  "\\bno\\s+longer\\s+(?:need|want)\\s+(?:an?\\s+|the\\s+|that\\s+|this\\s+|my\\s+|our\\s+|your\\s+)?invoices?\\b" +
  "|" +
  "\\b(?:don't|dont|do\\s+not|never)\\s+need\\s+(?:an?\\s+|the\\s+|that\\s+|this\\s+|my\\s+|our\\s+|your\\s+)?invoices?\\b",
  "i",
);
/**
 * #21131 item 1: an explicit cancellation or refusal of the invoice/ask
 * itself ("Cancel that.", "Never mind the invoice.", "Call it off",
 * "Scrap the invoice", "Forget it"). These are refusals to create the
 * invoice, not answers to the missing-facts ask — they keep the ordinary
 * path and must never force the follow-up draft.
 *
 * #21164 item 3 (PR #1030 review): cancellation detection is limited to
 * ACTUAL cancellation instructions — the verb must carry an object or
 * pronoun ("cancel that", "cancel it", "cancel the/this invoice",
 * "cancel my invoice request", "scrap the invoice"). The bare stems
 * (`cancel`, `scrap`) are gone: a past-tense adjective describing the JOB
 * ("cancelled order cleanup", "scrap metal cleanup") is work content, not
 * a cancellation, and must never cancel the ask.
 */
const INVOICE_CANCEL_RE = new RegExp(
  "^(?:stop|hold\\s+off|forget\\s+(?:it|that|this)|never\\s+mind|cancel)\\b" +
    "|" +
    // #21180 item 3 (PR #1030 round 2): a bare `cancel` at a clause/sentence
    // boundary — optionally behind a politeness/adverb marker ("Please
    // cancel.", "Actually cancel.", "Go ahead and cancel.") — or `cancel`
    // directly on `invoice` with no article ("Cancel invoice."). The
    // boundary lookahead (punctuation, clause end, or bare `invoice`) keeps
    // job descriptions like "cancelled order cleanup" and "cancel fees
    // cleanup" out: neither has `cancel` at a boundary followed by nothing
    // but punctuation or `invoice`.
    "(?:^|[.!?]\\s+|[,;:]\\s+)(?:(?:please|actually|just)\\s+|go\\s+ahead\\s+and\\s+)?cancel\\b(?:\\s*(?:[.,!?;:]|$)|\\s+invoices?\\b)" +
    "|" +
    "\\b(?:" +
    "cancel(?:s|led)?\\s+(?:it|that|this|them|off)\\b|" +
    "cancel(?:s|led)?\\s+(?:my|our|your|the)\\s+(?:invoices?|bills?|requests?)\\b|" +
    "never\\s*mind\\b|" +
    "forget\\s+(?:it|that|this|the\\s+invoices?|your\\s+invoices?|our\\s+invoices?)|" +
    "scrap(?:s|ped)?\\s+(?:it|that|this|them|off)\\b|" +
    "scrap(?:s|ped)?\\s+(?:my|our|your|the)\\s+(?:invoices?|bills?|requests?)\\b|" +
    "abort\\b|" +
    "call\\s+(?:it|that|this)\\s+off\\b|call\\s+off\\b|" +
    "drop\\s+(?:it|that|this)\\b|" +
    "leave\\s+(?:it|that|this)(?:\\s+alone)?\\b|" +
    "skip\\s+(?:it|that|this)\\b|" +
    "stop\\s+(?:it|that|this)\\b" +
  ")",
  "i",
);
/** (c) A display/review-only ask ("just show me the totals"). */
const INVOICE_SHOW_ONLY_RE = /\b(?:just|only|instead)\s+(?:show|display|give|read|tell|print|list|review|see)\b/i;
/**
 * (c) Retrieval/listing turns about invoices that already exist — actual
 * retrieval intent only (#20949 item 5 case 1). The previous shape also
 * matched any state word within 30 characters after "invoice"
 * (`invoices?\b[^.?!]{0,30}\b(?:...|late|aged|due|sent|received|paid)\b`),
 * so creation asks like "Create an invoice that is due next Friday",
 * "...due in 30 days" and "...include late payment terms" were excluded as
 * queries and never asked for their missing client/work/amount. Branch 1 now
 * allows the retrieval verbs to carry me/us, a determiner and a state word
 * ("Show me the overdue invoices"); branch 2 requires a relative clause
 * ("invoices that are overdue/unpaid") — a bare "due"/"late" near "invoice"
 * is no longer retrieval evidence.
 */
const INVOICE_QUERY_RE =
  /\b(?:list|show|find|get|check|retrieve|pull|which|any|all|some)\s+(?:of\s+)?(?:me\s+|us\s+)?(?:my|our|the|all|these|those)?\s*(?:overdue|outstanding|unpaid|past\s+due|late|aged)?\s*(?:of\s+)?invoices?\b|\binvoices?\b\s+(?:that|which)\s+(?:are|is|were|remain)\s+(?:overdue|outstanding|unpaid|past\s+due|aged)\b/i;
/** (d) A template/example/blank invoice, not a billable one. */
const INVOICE_TEMPLATE_RE =
  /\binvoices?\s+(?:template|templates|example|examples|sample|samples|blank|boilerplate)\b|\b(?:template|boilerplate|blank)\s+invoices?\b/i;
/** (e) The ask points at details/conversation/artifacts already present. */
const INVOICE_PRIOR_REF_RE =
  /\b(?:from|using|use[ds]?|with|per|based\s+on|as|like|out\s+of|according\s+to)\s+(?:the|those|these|my|our|any|the\s+above)?\s*(?:details?|facts?|info|information|notes?|above|earlier|before|previously|conversation|chat|history|messages?|what\s+i\s+said|what\s+we\s+(?:said|discussed|agreed)|last\s+time|estimate|quote|quotation|proposal|order|timesheet|job\s+sheet|contract)\b/i;

/** Conversation context the ask may point at (recent user turns + active draft). */
export interface InvoiceAskContext {
  /**
   * Prior conversation text: recent user messages and/or the session's active
   * draft. A fact already stated there is not missing — the ask is read
   * against the conversation, not the message in isolation (#20926 item 4).
   */
  priorText?: string;
  /**
   * PR #1030 review (buzzygrok): the prior USER turns, one entry per turn,
   * in order. Facts are read per turn as well as across the joined
   * `priorText`, so a generic pointer in an early turn ("…for the job we
   * finished last week") can no longer mask a work description stated in a
   * later turn ("I did kitchen plumbing repairs for them") when the joined
   * text is scanned for the first match only.
   */
  priorTurns?: ReadonlyArray<string>;
}

/**
 * PR #1030 review: a fact is supplied by the prior conversation when the
 * joined `priorText` carries it (billing context only) OR any single prior
 * USER turn carries it on its own. The server joins the recent user turns
 * with newlines, so each line of `priorText` IS one prior turn: scanning
 * line by line is what keeps the 3-turn case whole — turn 1's "the job we
 * finished" trips `namesWorkIn`'s generic-job gate for the WHOLE joined
 * string, and only a per-turn scan finds turn 2's "I did kitchen plumbing
 * repairs". Explicit `priorTurns` entries are scanned the same way.
 */
function priorSuppliesFact(
  context: InvoiceAskContext | undefined,
  check: (text: string) => boolean,
): boolean {
  const prior = String(context?.priorText ?? "");
  if (prior.trim() && BILLING_CONTEXT_RE.test(prior) && check(prior)) return true;
  for (const raw of prior.split("\n")) {
    const turn = raw.trim();
    if (turn && BILLING_CONTEXT_RE.test(turn) && check(turn)) return true;
  }
  for (const raw of context?.priorTurns ?? []) {
    const turn = String(raw ?? "");
    if (turn.trim() && BILLING_CONTEXT_RE.test(turn) && check(turn)) return true;
  }
  return false;
}

/**
 * Does this text name a client? Capitalized name right after to/for
 * ("to Acme Corp", "for Lena Ortiz"); a lowercase bill-to party
 * ("invoice to acme corp" — #20926 item 4 case 7, where the client WAS
 * named); or a draft bill-to field carrying a real value
 * ("Bill to: Northfield Homes", never the [Client Name] placeholder).
 *
 * #20949 item 5 case 2: generic phrases are NOT names — "I need to WRITE
 * an invoice" (verb after "to"), "to OUR client", "to SOMEONE", "to the
 * client" must not satisfy the client fact, while lowercase SPECIFIC names
 * ("to acme corp") still do. The verb/person filter keeps that line: a word
 * that is an invoice verb or a generic person placeholder carries no
 * identity, wherever it appears after to/bill-to.
 */
const CLIENT_NON_NAME_SRC =
  "the\\b|a\\b|an\\b|our\\b|my\\b|your\\b|clients?\\b|customers?\\b|boss\\b|whom\\b|whoever\\b|" +
  "someone\\b|somebody\\b|anyone\\b|anybody\\b|everyone\\b|them\\b|us\\b|me\\b|you\\b|it\\b|" +
  "writes?\\b|writing\\b|drafts?\\b|drafting\\b|creates?\\b|creating\\b|makes?\\b|making\\b|" +
  "prepares?\\b|preparing\\b|generates?\\b|generating\\b|issues?\\b|issuing\\b|produces?\\b|" +
  "prints?\\b|prints?\\b|emails?\\b|types?\\b|composes?\\b|raises?\\b|needs?\\b|wants?\\b|" +
  "be\\b|get\\b|see\\b|confirm\\b|checks?\\b|double\\b|verif(?:y|ies)\\b|approves?\\b|ensures?\\b|knows?\\b|" +
  "sends?\\b|shows?\\b|pays?\\b|bills?\\b|go\\b|starts?\\b|begins?\\b|have\\b|has\\b";

function namesClientIn(text: string): boolean {
  const t = String(text ?? "");
  if (!t.trim()) return false;
  // Capitalized name right after to/for; generic capitalized words like
  // "to Client" still carry no identity. The preposition is matched
  // case-insensitively (a sentence-initial "For Acme Corp." counts exactly
  // like a mid-sentence "for Acme Corp"), but the captured NAME must still
  // start capitalized, and the generic-word exclusions are unchanged.
  // (JS has no inline `(?i:…)` groups, so the name's first letter is checked
  // programmatically instead of inside one regex.)
  const prepName = /\b(?:to|for)\s+(?!the\b|a\b|an\b|our\b|my\b|your\b)([\w'.-]+)/i.exec(t);
  if (prepName && /^[A-Z]/.test(prepName[1]) &&
      !/\b(?:to|for)\s+(?:Client|Customer|Boss|Someone|Somebody|Anyone|Everybody)\b/i.test(t)) return true;
  // Lowercase bill-to party ("invoice to acme corp" — #20926 item 4 case 7):
  // a SPECIFIC word counts; invoice verbs and generic person placeholders do not.
  if (new RegExp(`\\bto\\s+(?!${CLIENT_NON_NAME_SRC})([a-z][\\w'.-]*)`, "i").test(t)) return true;
  if (new RegExp(`\\b(?:bill|invoice)\\s+to\\b\\s*:?\\s*(?!\\[|TBD\\b|${CLIENT_NON_NAME_SRC})([A-Za-z][\\w'.-]{2,})`, "i").test(t)) return true;
  // #21048 item 3: the discovery answer states the party with a copula or a
  // label — "The client is Acme Corp", "client: Acme Corp", "the customer is
  // Northfield Homes". A capitalized name after is/: counts; a generic word,
  // a placeholder or a description ("the client is unhappy") carries no
  // identity.
  if (/\b(?:[Cc]lient|[Cc]ustomer)(?:\s+is\s+|:)\s*(?!the\b|a\b|an\b|our\b|my\b|your\b|someone\b|somebody\b|anyone\b|TBD\b|TBC\b|\[)([A-Z][\w'.-]*)/.test(t)) return true;
  return false;
}

/** Does this text carry a billable amount? */
function hasAmountIn(text: string): boolean {
  return /(?:[$£€]\s?\d|\b\d[\d,]*(?:\.\d+)?\s?(?:dollars?|bucks?|usd|eur|gbp)\b)/i.test(String(text ?? ""));
}

/**
 * Does this text name the job/work being billed? "for the job we finished"
 * is a pointer, not a name; "for plumbing", "for the roof repair" is work.
 *
 * #20949 item 5 case 3: the captured phrase is checked at both ends — a
 * phrase ENDING in a generic person word ("for a new CLIENT", "for the
 * client") names the client, not the work, and a phrase starting with a
 * generic word ("for the amount", "for TBD") carries no work either.
 *
 * #1003 round 4 (buzzygrok #20965 item 4): work stated as the object of a
 * doing verb ("I did plumbing for Acme Corp and they owe $300.") names the
 * work even though the client follows "for" — the verb-object phrase is
 * checked with the same generic-ends rule.
 */
const GENERIC_WORK_TAIL_RE =
  /^(?:clients?|customers?|boss|someone|somebody|anyone|anybody|everyone|them|us|me|you)$/i;
const GENERIC_WORK_WORD_RE =
  /^(?:clients?|customers?|jobs?|amounts?|prices?|totals?|charges?|costs?|someone|somebody|anyone|anybody|everyone|them|us|me|you|it|the|a|an|our|my|your|tbd|tbc|whatever|anything|nothing|stuff|things?)$/i;

/** True when a captured phrase actually names work (both ends non-generic). */
function isWorkPhrase(phrase: string): boolean {
  const words = phrase.split(/\s+/);
  if (GENERIC_WORK_TAIL_RE.test(words[words.length - 1])) return false;
  return !GENERIC_WORK_WORD_RE.test(words[0]);
}

/**
 * Work as the object of a doing verb. Continuation words are stop-listed so
 * "did plumbing for Acme Corp" captures "plumbing", never "plumbing for
 * Acme".
 */
const WORK_VERB_RE =
  /\b(?:did|doing|done|performed|performs|completed|completes|finished|finishes|worked\s+on|working\s+on|carried\s+out)\s+(?:(?:the|a|an)\s+)?([a-z][a-z'-]{2,}(?:\s+(?!for\b|to\b|and\b|with\b|of\b|at\b|in\b|on\b|by\b|from\b|that\b|which\b|who\b|they\b|he\b|she\b|we\b|you\b|it\b|them\b|us\b|me\b|my\b|our\b|your\b|his\b|her\b|their\b|is\b|was\b|are\b|were\b|has\b|have\b|had\b|but\b|or\b|so\b|as\b)[a-z][a-z'-]{2,}){0,2})/i;

/**
 * #21164 item 3 (PR #1030 review): the discovery answer states the work as a
 * bare phrase right beside the amount ("Scrap metal cleanup, $1,200.") — no
 * doing verb, no "for". A 1-3 word phrase sitting immediately against a
 * punctuation-separated amount names the work when neither end is generic or
 * a function word ("them for $1,200", "plumbing for, $300" name nothing).
 */
const WORK_NEAR_AMOUNT_RE = new RegExp(
  "\\b([a-z][a-z'-]{2,}(?:\\s+[a-z][a-z'-]{2,}){0,2})\\s*[,:]\\s*" +
    "(?:[$£€]\\s?\\d|\\b\\d[\\d,]*(?:\\.\\d+)?\\s?(?:dollars?|bucks?|usd|eur|gbp)\\b)",
  "i",
);
/** Function/invoice-field words that carry no work identity at a phrase edge. */
const FUNCTION_EDGE_RE = new RegExp(
  "^(?:for|to|of|in|on|at|by|with|from|and|or|the|a|an|my|your|our|their|his|her|its|" +
    "it|that|this|these|those|them|us|me|you|he|she|we|i|is|was|were|be|been|being|" +
    "will|would|can|could|should|do|does|did|done|have|has|had|about|around|plus|less|per|via|" +
    "due|total|amount|price|cost|balance|invoice|bills?|payment|pay|paid|owe[sd]?|owing|" +
    "estimates?|quotes?|quotations?|clients?|customers?|charges?|charged)\\b",
  "i",
);

/**
 * #21180 item 3 (PR #1030 round 2): uncertainty/filler phrases name NO
 * work. "The client is Acme Corp. Not sure, $1,200." previously matched
 * `WORK_NEAR_AMOUNT_RE` on "Not sure" and returned [] — forcing the draft —
 * where the honest answer is to ask which job or work it bills for. Checked
 * against every captured work phrase (doing-verb object, "for …", and
 * near-amount), so an uncertainty anywhere in the answer stays an ask.
 * The curly-apostrophe class covers prior turns read straight from history.
 */
const UNCERTAINTY_WORK_RE = new RegExp(
  "^(?:" +
    "not\\s+(?:sure|certain|decided|known)(?:\\s+(?:yet|just))?|" +
    "not\\s+sure\\s+yet|unsure|uncertain|unknown|undecided|" +
    "tbd|tbc|idk|dunno|no\\s+idea|nothing\\s+yet|not\\s+yet|" +
    "haven['’]?t\\s+decided|have\\s+not\\s+decided|anything|whatever" +
  ")\\b",
  "i",
);

function namesWorkIn(text: string): boolean {
  const t = String(text ?? "");
  if (!t.trim()) return false;
  const genericJob =
    /\bfor\s+(?:the\s+|a\s+)?job(?:\s+(?:we|i|they)\b|\s*(?:[.,!?]|$))/i.test(t) ||
    /\b(?:the|this|that)\s+job\s+(?:we|i|they)\b/i.test(t);
  if (genericJob) return false;
  const workVerb = WORK_VERB_RE.exec(t);
  if (workVerb && isWorkPhrase(workVerb[1]) && !UNCERTAINTY_WORK_RE.test(workVerb[1])) return true;
  const m = /\bfor\s+(?:(?:the|a|an)\s+)?([a-z][a-z'-]{2,}(?:\s+[a-z][a-z'-]{2,}){0,2})/i.exec(t);
  if (m && isWorkPhrase(m[1]) && !UNCERTAINTY_WORK_RE.test(m[1])) return true;
  // #21164 item 3 (PR #1030 review): the discovery answer states the work as
  // a bare phrase right beside the amount ("Scrap metal cleanup, $1,200.") —
  // no doing verb, no "for". A 1-3 word phrase sitting immediately against a
  // punctuation-separated amount names the work when neither end is generic
  // or a function word ("them for $1,200", "plumbing for, $300" name nothing).
  // #21180 item 3 (round 2): an uncertainty phrase ("Not sure, $1,200.")
  // names no work either, however non-generic its edges look.
  const nearAmount = WORK_NEAR_AMOUNT_RE.exec(t);
  if (nearAmount) {
    const words = nearAmount[1].split(/\s+/);
    // #21180 item 3 (round 2): the capture can start AFTER a short leading
    // word the pattern's `[a-z'-]{3,}` skips ("No idea, $1,200." captures
    // only "idea"), so the uncertainty check runs on the preceding word
    // joined to the capture — "No idea" names no work either.
    const before = t.slice(0, nearAmount.index).trimEnd();
    const lastBefore = /([A-Za-z'’]+)\s*$/.exec(before)?.[1] ?? "";
    const phraseWithLead = lastBefore ? `${lastBefore} ${nearAmount[1]}` : nearAmount[1];
    if (
      isWorkPhrase(nearAmount[1]) &&
      !FUNCTION_EDGE_RE.test(words[0]) &&
      !FUNCTION_EDGE_RE.test(words[words.length - 1]) &&
      !UNCERTAINTY_WORK_RE.test(nearAmount[1]) &&
      !UNCERTAINTY_WORK_RE.test(phraseWithLead)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * #20949 item 5 case 3: prior conversation text may fill client/work/amount
 * facts ONLY when it is actually invoice/billing context. Unrelated personal
 * spending chatter ("I spent $20 for lunch today") must never become the
 * invoice's work and amount.
 *
 * #1003 round 4 (buzzygrok #20965 item 4): the receivable-verb family was
 * matched only in the past tense (`\bowed\b`), so "they owe $300" / "he owes
 * me" / "still owing" failed the gate and a fully specified prior turn was
 * ignored. The whole owe-family plus the receivable adjectives (unpaid,
 * outstanding) now count; "balance due" is already covered by `\bbalance\b`.
 * Personal spending ("I spent $20 for lunch today.") matches none of them.
 */
const BILLING_CONTEXT_RE =
  /\binvoices?\b|\bbills?\b|\bbilling\b|\bcharges?\b|\bcharged\b|\bquote[sd]?\b|\bestimat\w*\b|\bproposal\w*\b|\bpayment\w*\b|\bpay\b|\bpaid\b|\bow(?:e|es|ed|ing)\b|\bunpaid\b|\boutstanding\b|\bclients?\b|\bcustomers?\b|\bjobs?\b|\bprojects?\b|\bamount\b|\btotal\b|\bprice\b|\bcost\b|\bcontract\b|\brepairs?\b|\binstalls?\b|\bhours?\b|\brates?\b|\bbalance\b|\bcredit\b|\brefunds?\b|\bdeposits?\b|\bbilled\b|\binvoicing\b/i;

/**
 * #20949 item 5 case 4: an ask that points at a concrete artifact ("based on
 * the estimate", "from that quote") only suppresses the questions when that
 * artifact actually exists in the prior text. A reference to the conversation
 * itself ("from the details above", "use those details") is satisfied by any
 * non-empty prior text.
 */
const PRIOR_ARTIFACT_RE = /\b(estimates?|quotes?|quotations?|proposals?|orders?|timesheets?|job\s+sheets?|contracts?)\b/i;
const PRIOR_ARTIFACT_SYNONYMS: Array<[RegExp, RegExp]> = [
  [/^estimates?$/i, /estimat|quote|quotation|proposal|price|cost|\$\s?\d|\b\d[\d,]*(?:\.\d+)?\s?(?:dollars?|bucks?)\b/i],
  [/^quotes?$/i, /quote|quotation|estimat|proposal|\$\s?\d/i],
  [/^quotations?$/i, /quote|quotation|estimat|proposal|\$\s?\d/i],
  [/^proposals?$/i, /propos|quote|quotation|estimat|\$\s?\d/i],
  [/^orders?$/i, /order|quote|estimat|job|\$\s?\d/i],
  [/^timesheets?$/i, /timesheet|job|hours?|quote|estimat|\$\s?\d/i],
  [/^job\s+sheets?$/i, /job|timesheet|hours?|quote|estimat/i],
  [/^contracts?$/i, /contract|agreement|quote|proposal|\$\s?\d/i],
];

function referencedArtifactInPrior(message: string, prior: string): boolean {
  const art = PRIOR_ARTIFACT_RE.exec(message);
  if (!art) return true; // the ask points at the conversation/details themselves
  for (const [word, synonyms] of PRIOR_ARTIFACT_SYNONYMS) {
    if (word.test(art[1])) return synonyms.test(prior);
  }
  return true;
}

/**
 * A fresh request to write/send an invoice that leaves client, job/work or
 * amount unspecified ("send an invoice to the client for the job we finished
 * last week").
 *
 * Intercepted BEFORE oneMode's interview: otherwise oneMode sizes "send an
 * invoice…" as a medium, irreversible door, and a remembered "ask" preference (or
 * offer) answers with OPENING_QUESTIONS[0] — "What problem are you trying to
 * solve?" — plus a model suggestion drawn from old company memory (SKYX…).
 *
 * Scope (#20926 item 4): NEW invoice-creation asks only. Edits/refinements of
 * an existing invoice, how-to/explanation questions, negated/show-only/query
 * turns, template asks, and asks pointing at details already in the
 * conversation are all left alone. `context.priorText` (recent user turns +
 * the session's active draft) supplies facts the ask may rely on, so
 * "Create an invoice from the details above" and follow-ups are read against
 * what was already said.
 *
 * Returns the missing facts as human answer-phrases ("which client it's for"),
 * or [] when the ask is specified enough to draft, or is about an existing
 * numbered invoice / arithmetic on an invoice.
 */
export function underSpecifiedInvoiceMissing(message: string, context?: InvoiceAskContext): string[] {
  // #21180 item 3 (PR #1030 round 2): curly quotes normalised once, at the
  // top — every pattern below then matches mobile/macOS apostrophes too.
  const m = normalizeApostrophes(String(message || "")).trim();
  if (m.length < 8 || !INVOICE_WRITE_ASK_RE.test(m)) return [];
  // A leading information question ("How do I write an invoice…") is a how-to, not an invoice to produce.
  if (/^\s*(?:how|what|what's|when|where|why|which)\b/i.test(m) && !/^\s*(?:can|could|would)\s+you\b/i.test(m)) return [];
  // Referring to a specific existing invoice number is not a blank new-invoice ask.
  if (/\binvoices?\s*(?:#|no\.?|number)\s*\d+/i.test(m)) return [];
  // (a) An edit/refinement of an invoice already on the table.
  if (EXISTING_INVOICE_RE.test(m) && INVOICE_REFINE_RE.test(m)) return [];
  // (b) A how-to/explanation question about invoices.
  if (INVOICE_HOWTO_RE.test(m)) return [];
  // #21164 item 3 (PR #1030 review): a clear REFUSAL to create the invoice
  // ("I don't want you to write an invoice…", "No invoice for Acme Corp,
  // please.", "I no longer need the invoice…") is not an under-specified ask
  // either — it leaves the ask path entirely instead of being re-asked for
  // facts it will never supply. A delivery prohibition is NOT a refusal here
  // (the delivery verbs stay out of the negated-creation regex), so a
  // don't-SEND-only turn keeps its existing behaviour.
  if (isInvoiceCancelOrRefusal(m)) return [];
  // (c) Negated, show-only, or retrieval/query turns.
  if (INVOICE_NEGATED_RE.test(m) || INVOICE_SHOW_ONLY_RE.test(m) || INVOICE_QUERY_RE.test(m)) return [];
  // (d) A template/sample/blank invoice ask.
  if (INVOICE_TEMPLATE_RE.test(m)) return [];

  // Facts are read against the message AND the prior conversation: a client
  // named in a recent turn or in the active draft is not missing (#20926
  // item 4). #20949 item 5 gates that reuse:
  //   (case 3) prior text fills client/work/amount facts ONLY when the ask
  //     explicitly refers to prior details/artifacts (and the referenced
  //     content actually exists there) OR the prior text is actually
  //     invoice/billing context — unrelated personal spending chatter
  //     ("I spent $20 for lunch today") must never become the invoice's
  //     work and amount;
  //   (case 4) a prior-details ask ("Create an invoice based on the
  //     estimate") suppresses the questions ONLY when that referenced
  //     context actually exists in priorText — with empty prior context it
  //     still asks for the missing facts.
  const prior = String(context?.priorText ?? "");
  // #1003 round 4 (buzzygrok #20965 item 4): a reference to the conversation
  // ("from the details above", "use those details") may suppress the questions
  // ONLY when priorText actually carries substantive invoice/billing facts.
  // An EMPTY prior (or unrelated spending chatter) must still ask — the old
  // `!prior.trim()` branch let a conversation reference through with nothing
  // behind it and returned no missing facts at all.
  // PR #1030 review (#21131): facts are read per prior turn as well as across
  // the joined text, so a generic pointer in an early turn can no longer mask
  // a fact stated in a later one.
  const priorHasFacts =
    priorSuppliesFact(context, namesClientIn) ||
    priorSuppliesFact(context, namesWorkIn) ||
    priorSuppliesFact(context, hasAmountIn);
  // A concrete-artifact reference ("based on the estimate") additionally
  // requires that artifact to exist in prior (#20949 item 5 case 4);
  // `referencedArtifactInPrior` is a no-true for conversation-level asks.
  if (INVOICE_PRIOR_REF_RE.test(m) && priorHasFacts && referencedArtifactInPrior(m, prior)) {
    return [];
  }

  const missing: string[] = [];
  if (!namesClientIn(m) && !priorSuppliesFact(context, namesClientIn)) missing.push("which client it's for");
  if (!namesWorkIn(m) && !priorSuppliesFact(context, namesWorkIn)) missing.push("which job or work it bills for");
  if (!hasAmountIn(m) && !priorSuppliesFact(context, hasAmountIn)) missing.push("what amount to charge");
  return missing;
}

/** Deterministic ask for the missing invoice facts; nothing is sent without approval. */
const INVOICE_MISSING_ASK_PREFIX = "Before I write the invoice, tell me ";
const INVOICE_MISSING_ASK_SUFFIX = "Nothing is sent until you approve it.";

// ── #21212 item 1 (live #1030 follow-up failure): the deterministic draft ────
//
// The live failure on 752091b0: the follow-up answer supplied every fact and
// the turn went (invoice_followup_go), but the reply the owner received ONLY
// CLAIMED a draft — no client line, no work line, no total — and the sentence
// was broken ("…in the amount of $1,200. is ready for your review…", a
// template tacked onto a model sentence ending in a period) while unstated
// SKYX Platforms Corp. branding and Net 30 terms leaked in from memory. The
// guard never verified the reply carried an invoice BODY, and nothing
// deterministic produced one from the owner's own facts.
//
// These builders produce the whole reply from the owner's stated facts only:
// a labelled Bill-to line, the work as its own line, the amount as a total
// line, and a draft-only boundary sentence. No From/sender line, no branding,
// no payment terms — a fact the owner did not state is a fact that is absent.

export interface InvoiceFollowupFacts {
  /** The client's name in the owner's own words — in FULL (#21228 item 3:
   *  "Acme Building Supply Company", never truncated at three words). */
  client: string;
  /** The work being billed, as the owner described it. */
  work: string;
  /** The amount, exactly as stated ($1,200 stays $1,200) — or, when the owner
   *  stated a deposit against a total (#21228 item 3), the resolved BALANCE
   *  due ($1,000.00), never the deposit itself. */
  amount: string;
  /** #21228 item 3: the resolved deposit breakdown when the owner stated a
   *  deposit against a total; `amount` is then the balance. */
  deposit?: { total: string; paid: string; balance: string };
}

export interface InvoiceFollowupDraft {
  /** The full, clean draft reply — the invoice body IS the reply. */
  text: string;
  /** The facts it was built from, for the body check. */
  facts: InvoiceFollowupFacts;
}

/** All money amounts in a turn, scanned globally. #21228 item 3: the old
 *  single-`exec` capture took the FIRST amount found, so a deposit ($200)
 *  shipped as the amount due when the total ($1,200) came later, and a
 *  superseded figure ("$1,200,") kept its trailing clause comma.
 *  #21289 item 3 (PR #1035 round 4): the dollar branch must never ABSORB a
 *  trailing clause comma either — "$1,200, not $1,500" scanned as "$1,200,"
 *  put the token's end PAST the `, not` comparison cue, so the settled total
 *  was excluded from the figures before the cue and the DEPOSIT ($200) won.
 *  `\d(?:[\d,]*\d)?` keeps an interior comma ("$1,200") but stops before a
 *  trailing one. */
const INVOICE_AMOUNT_SCAN_RE = /([$£€]\s?\d(?:[\d,]*\d)?(?:\.\d+)?|\b\d[\d,]*(?:\.\d+)?\s?(?:dollars?|bucks?|usd|eur|gbp)\b)/gi;

/** Money already paid against the total — never the amount due (#21228 item 3). */
const INVOICE_DEPOSIT_CUE_RE =
  /\b(?:deposits?|down\s*-?\s*payments?|downpayments?|prepaid|pre-?\s*paid|prepayments?|advances?|part\s*-?\s*payments?|partial\s*payments?|initial\s*payments?)\b/i;
/** The whole-price cue ("the total is", "grand total", "amount due"). */
const INVOICE_TOTAL_CUE_RE = /\b(?:grand\s+)?totals?\b|\btotal\s+amount\b|\bamount\s+due\b/i;
/** A figure stated after these SUPERSEDES the earlier ones (#21228 item 3):
 *  "It was $1,200, correction, it was $1,500" settles on the $1,500.
 *  #21264 item 3 (PR #1035 round 3): `rather` is NOT a correction cue —
 *  "A rather than B" compares the NEW figure (A, before the cue) to the old
 *  one (B, after), the opposite order from "correction, it was $X"; it is
 *  handled by `INVOICE_COMPARISON_CUE_RE` below instead. */
const INVOICE_CORRECTION_CUE_RE =
  /\b(?:corrections?|corrected|actually|i\s+mean(?:t)?|make\s+it|make\s+that|should\s+(?:be|have\s+been)|scratch\s+(?:that|it)|no\s+wait|correct\s+(?:that|it)|change\s+(?:that|it)|i\s+meant)\b/i;
/**
 * #21264 item 3 (PR #1035 round 3): the COMPARISON cue — "A rather than B"
 * and "A, not B" settle on A, the figure BEFORE the cue ("$1,500 rather than
 * $1,200" bills $1,500). Requiring a figure on BOTH sides keeps an unresolved
 * pile ("$300 or maybe $400, not sure.") from settling on the first figure.
 */
const INVOICE_COMPARISON_CUE_RE = /\brather\s+than\b|,\s*not\b/i;
/**
 * #21264 item 3 (PR #1035 round 3): a deposit is deducted ONLY when the owner
 * says it was actually PAID ("already paid a $200 deposit", "paid $200
 * deposit", "we received a $200 deposit"). An UNPAID deposit ("haven't paid
 * the $200 deposit") or a REQUESTED one ("please include a $200 deposit") is
 * never deducted — the full total stays due.
 * #21289 item 3 (PR #1035 round 4): the bare present/future `pay|pays` is GONE
 * — "They will pay a $200 deposit", "They are going to pay a $200 deposit"
 * and "They still need to pay a $200 deposit" state NO money received yet and
 * were wrongly deducted. Only affirmative COMPLETED-payment cues count here;
 * a future/necessity marker before `pay` is vetoed by
 * `INVOICE_DEPOSIT_FUTURE_RE` below.
 */
const INVOICE_DEPOSIT_PAID_RE = /\b(?:paid|received|remitted|made\s+a\s+payment|put\s+down)\b/i;
/**
 * #21289 item 3 (PR #1035 round 4): a future or necessity marker before `pay`
 * ("will pay", "would pay", "'ll pay", "going to pay", "need to pay",
 * "have to pay", "supposed to pay") means the deposit is NOT yet paid, even
 * when the word `paid` never appears. Checked BEFORE the affirmative cue.
 */
const INVOICE_DEPOSIT_FUTURE_RE =
  /\b(?:will|would|shall|going\s+to|need\s+to|needs\s+to|have\s+to|has\s+to|supposed\s+to|'ll)\b[^.;\n]{0,40}?\bpay\b/i;
const INVOICE_DEPOSIT_UNPAID_RE =
  /\b(?:haven'?t|hasn'?t|have\s+not|has\s+not|never|didn'?t|did\s+not|not)\s+(?:yet\s+)?(?:paid|received|made)\b|\bunpaid\b|\byet\s+to\s+(?:pay|receive|be\s+paid)\b/i;
const INVOICE_DEPOSIT_REQUESTED_RE = /\b(?:include|including|includes|request|requested|require[sd]?|add|added)\b/i;

/** Was THIS deposit figure stated as already paid by the owner? The clause
 *  carrying the figure is the evidence window (capped at 120 characters):
 *  a future/necessity phrasing, an unpaid phrasing or a requested phrasing
 *  vetoes, and an affirmative COMPLETED paid/received verb is required.
 *  No explicit paid statement -> not deducted. */
function invoiceDepositWasPaid(turn: string, token: InvoiceAmountToken): boolean {
  const clauseStart =
    Math.max(
      turn.lastIndexOf(".", token.start - 1),
      turn.lastIndexOf(";", token.start - 1),
      turn.lastIndexOf("!", token.start - 1),
      turn.lastIndexOf("?", token.start - 1),
    ) + 1;
  const before = turn.slice(Math.max(clauseStart, token.start - 120), token.start);
  if (INVOICE_DEPOSIT_UNPAID_RE.test(before)) return false;
  if (INVOICE_DEPOSIT_REQUESTED_RE.test(before)) return false;
  if (INVOICE_DEPOSIT_FUTURE_RE.test(before)) return false;
  if (INVOICE_DEPOSIT_PAID_RE.test(before)) return true;
  // #21320 (PR #1035 round 6): the LABEL form — "Deposit: $200 paid.",
  // "The $200 deposit was paid." — states the paid verb AFTER the figure.
  // Scan the bounded clause tail for it; the unpaid/future vetoes still
  // apply to the tail first, so "The $200 deposit remains unpaid" never
  // counts as paid.
  let clauseEnd = turn.length;
  for (let i = token.end; i < turn.length; i++) {
    if (".!?;\n".includes(turn[i])) {
      clauseEnd = i;
      break;
    }
  }
  const after = turn.slice(token.end, Math.min(clauseEnd, token.end + 60));
  if (INVOICE_DEPOSIT_UNPAID_RE.test(after)) return false;
  if (INVOICE_DEPOSIT_FUTURE_RE.test(after)) return false;
  return INVOICE_DEPOSIT_PAID_RE.test(after);
}

interface InvoiceAmountToken {
  raw: string;
  start: number;
  end: number;
}

function scanInvoiceAmountTokens(turn: string): InvoiceAmountToken[] {
  const out: InvoiceAmountToken[] = [];
  const re = new RegExp(INVOICE_AMOUNT_SCAN_RE.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(turn)) !== null) {
    out.push({ raw: m[1], start: m.index, end: m.index + m[0].length });
    if (re.lastIndex === m.index) re.lastIndex += 1;
  }
  return out;
}

/** Strip trailing clause punctuation — "$1,200," must never ship (#21228). */
function cleanInvoiceAmount(raw: string): string {
  return String(raw ?? "").replace(/\s+/g, " ").replace(/[\s.,;:]+$/g, "").trim();
}

/** Distance from a token to its NEAREST cue occurrence (0 when adjacent). */
function nearestCueDistance(turn: string, token: InvoiceAmountToken, cue: RegExp): number {
  let best = Number.POSITIVE_INFINITY;
  const re = new RegExp(cue.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(turn)) !== null) {
    const cs = m.index;
    const ce = cs + m[0].length;
    const d = token.end <= cs ? cs - token.end : ce <= token.start ? token.start - ce : 0;
    if (d < best) best = d;
  }
  return best;
}

function lastCueIndex(turn: string, cue: RegExp): number | null {
  let last: number | null = null;
  const re = new RegExp(cue.source, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(turn)) !== null) last = m.index;
  return last;
}

/**
 * #21299 item 3 (PR #1035 round 5): an UNMODELED monetary adjustment — a
 * credit, discount, coupon, gift card, voucher, rebate, refund, write-off,
 * allowance, or a `deduct`/`deduction` that is NOT a deposit — is something
 * the deterministic builder cannot account for. The round-4 head wrongly
 * resolved "The total is $1,200, not $1,500; please deduct the $300 credit."
 * to a confident `Amount due: $1,200` that silently dropped the $300 credit
 * (the pre-round-4 head correctly returned NO draft). `credit card` is a
 * payment METHOD, not an adjustment, and `deduct ... deposit` is the modeled
 * deposit path — both are excluded. When such an adjustment is stated
 * alongside invoice amounts, `resolveInvoiceAmount` returns "ambiguous" so
 * `invoiceFollowupFacts` yields NO deterministic draft and the ordinary
 * reply / clean ask / correct model invoice stands.
 */
const INVOICE_UNMODELED_ADJUSTMENT_RE =
  /\b(?:credits?(?!\s+cards?)|discounts?|coupons?|gift\s+cards?|vouchers?|rebates?|refunds?|write[\s-]?offs?|allowances?)\b|\b(?:deduct|deducts|deducted|deduction)(?![^.;]{0,30}\bdeposits?\b)\b/i;

/**
 * #21320 (PR #1035 round 6): a DETERMINISTIC invoice is single-currency and
 * bills THIS customer only. A non-USD currency symbol or code anywhere in the
 * turn ("They paid a €200 deposit", "The total is £300", "200 EUR as a
 * deposit") means the figures cannot be reconciled into one currency — the
 * builder must stand down (NO deterministic draft) rather than emit a
 * `$0.00`/wrong-currency invoice. Checked turn-wide so a mixed-currency turn
 * is rejected even when the foreign figure sits in its own clause.
 */
const INVOICE_NON_USD_CURRENCY_RE = /[€£¥]|(?:^|[^A-Za-z])(?:EUR|GBP|JPY|CAD|AUD)(?:[^A-Za-z]|$)|\b(?:euros?|pounds?|yen|francs?)\b/i;
/** A monetary clause paid by ANOTHER customer is not this invoice's money —
 *  "another customer paid a $300 deposit" must never be summed into THIS
 *  customer's deposit (#21320). */
const INVOICE_OTHER_CUSTOMER_RE = /\b(?:another|other|different)\s+(?:customer|client|party|person|company|account)\b|\bsomeone\s+else\b/i;
/**
 * #21320: a monetary clause that states DEBT, a FEE, or a COST the builder
 * cannot model ("They also owe $300 for materials", "Take off $100", "There
 * is a $50 delivery fee", "Add $40 tax", "The parts cost $400") is an
 * UNRECOGNIZED invoice clause — the whole turn resolves to NO deterministic
 * draft so the ordinary reply / clean ask / correct model invoice stands.
 * (`credit`/`discount`/`deduct` are already caught by the adjustment guard.)
 */
const INVOICE_DEBT_FEE_MONEY_RE =
  /\b(?:owe|owes|owing|owed|take\s+off|takeoff|fee|fees|tax|taxes|materials?|cost|costs|shipping|surcharge|charge|charges|charged)\b/i;
/**
 * #21320: a deposit RETRACTION — a correction that negates payment of the
 * deposit ("Correction, they did not pay the $200 deposit", "Correction, they
 * haven't paid the deposit") clears the paid flag, so the deposit is NOT
 * deducted and the FULL total is due with no "Deposit paid:" line.
 */
const INVOICE_DEPOSIT_RETRACTION_RE =
  /\b(?:did\s+not|didn'?t|has\s+not|hasn'?t|have\s+not|haven'?t|never|was\s+not|were\s+not|is\s+not|are\s+not)\s+(?:yet\s+|ever\s+)?(?:pay|paid|received|remitted|made)\b/i;

/** Split a turn into clauses on `. ! ? ;` and newlines. A `.` followed by a
 *  digit is a DECIMAL POINT inside an amount ("$1,200.50"), not a clause
 *  break; a `.` ending a sentence ("Acme Corp. I did") IS. #21320. */
function segmentInvoiceClauses(turn: string): string[] {
  const parts: string[] = [];
  let cur = "";
  for (let i = 0; i < turn.length; i++) {
    const ch = turn[i];
    if (ch === "." && !/\d/.test(turn[i + 1] ?? "")) {
      parts.push(cur);
      cur = "";
    } else if (ch === ";" || ch === "!" || ch === "?" || ch === "\n") {
      parts.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean);
}

/**
 * #21320 clause-level allowlist: EVERY clause that mentions money must be a
 * recognized invoice clause (a clear total, or a deposit clearly paid/unpaid
 * for THIS customer). A clause that states another customer's money, a
 * foreign currency, or debt/fee/cost the builder cannot model makes the whole
 * turn unrecognized → NO deterministic draft. Non-monetary clauses (client
 * name, work description, framing) are ignored.
 */
function invoiceMonetaryClausesRecognized(turn: string): boolean {
  for (const clause of segmentInvoiceClauses(turn)) {
    if (scanInvoiceAmountTokens(clause).length === 0) continue; // non-monetary
    if (INVOICE_OTHER_CUSTOMER_RE.test(clause)) return false;
    if (INVOICE_DEBT_FEE_MONEY_RE.test(clause)) return false;
  }
  return true;
}

/** Clause (sentence/`;`-delimited segment) bounds around `idx`. */
function clauseBounds(turn: string, idx: number): [number, number] {
  let start = 0;
  for (let i = 0; i < idx && i < turn.length; i++) {
    if (".!?;\n".includes(turn[i])) start = i + 1;
  }
  let end = turn.length;
  for (let i = idx; i < turn.length; i++) {
    if (".!?;\n".includes(turn[i])) {
      end = i;
      break;
    }
  }
  return [start, end];
}

/** Is a TOTAL cue stated in the SAME clause as this token? A figure whose
 *  nearest `total` cue lives in a DIFFERENT clause ("The parts cost $400.
 *  Correction, the total is $1,500.") is a stray figure, not a stated total
 *  (#21299 item 3 accounting guard). */
function isTotalStatedInClause(turn: string, token: InvoiceAmountToken): boolean {
  const [s, e] = clauseBounds(turn, token.start);
  return INVOICE_TOTAL_CUE_RE.test(turn.slice(s, e));
}

/** The resolved amount the owner SETTLED on — or "ambiguous" when several
 *  amounts carry no clear resolution (the caller then builds NO draft: it
 *  never guesses, the ordinary reply or a clean ask stands), or null when the
 *  turn names no amount at all. #21228 item 3: a correction supersedes the
 *  superseded figure; a deposit against a total resolves to the BALANCE due,
 *  never to the deposit itself.
 *  #21264 item 3 (PR #1035 round 3): only a deposit the owner says was
 *  actually PAID is deducted; a correction may target the DEPOSIT; "A rather
 *  than B" / "A, not B" settles on A.
 *  #21289 item 3 (PR #1035 round 4): a cue-settled TOTAL still deducts an
 *  already-PAID deposit stated anywhere in the turn (any clause).
 *  #21299 item 3 (PR #1035 round 5): (a) an unmodeled credit/discount/...
 *  adjustment → "ambiguous" (no draft); (b) corrections are applied IN TEXT
 *  ORDER, each target-aware — a `deposit` + payment verb ("they paid a $300
 *  deposit") targets the DEPOSIT and sets it PAID, an amount-only deposit
 *  correction ("the deposit was $300") targets the DEPOSIT and INHERITS the
 *  existing paid flag, `the total`/untargeted ("it was $1,500") targets the
 *  TOTAL; (c) MULTIPLE paid deposits SUM; (d) an amount-only correction never
 *  converts an UNPAID deposit to paid; (e) an accounting guard returns
 *  "ambiguous" when a stated dollar figure cannot be explained as a total, a
 *  rejected alternate, a deposit amount, or a corrected-old amount. */
type InvoiceAmountResolution =
  | { amount: string; deposit?: { total: string; paid: string; balance: string } }
  | "ambiguous"
  | null;

interface CorrectionPlan {
  cueIdx: number;
  figure: InvoiceAmountToken | null;
  target: "deposit" | "total";
  explicitPaid: boolean;
  /** #21320: the correction RETRACTS payment ("Correction, they did not pay
   *  the $200 deposit") — the deposit is cleared to unpaid, never deducted. */
  retraction: boolean;
}

function resolveInvoiceAmount(turn: string): InvoiceAmountResolution {
  const tokens = scanInvoiceAmountTokens(turn);
  if (tokens.length === 0) return null;
  // #21299 item 3: an unmodeled credit/discount/... adjustment is never guessed.
  if (INVOICE_UNMODELED_ADJUSTMENT_RE.test(turn)) return "ambiguous";
  // #21320 (PR #1035 round 6): a deterministic invoice is single-currency —
  // any non-USD symbol/code ("€200", "£300", "200 EUR") stands the builder
  // down rather than emitting a $0.00/wrong-currency invoice.
  if (INVOICE_NON_USD_CURRENCY_RE.test(turn)) return "ambiguous";
  // #21320: clause-level allowlist — every monetary clause must be a
  // recognized invoice clause; another customer's money or debt/fee/cost
  // money makes the whole turn unrecognized → NO deterministic draft.
  if (!invoiceMonetaryClausesRecognized(turn)) return "ambiguous";
  if (tokens.length === 1) return { amount: cleanInvoiceAmount(tokens[0].raw) };

  // ── correction cues, in text order, each claiming the figure after it ──
  const correctionCues: number[] = [];
  {
    const re = new RegExp(INVOICE_CORRECTION_CUE_RE.source, "gi");
    let m: RegExpExecArray | null;
    while ((m = re.exec(turn)) !== null) correctionCues.push(m.index);
  }
  const correctionPlans: CorrectionPlan[] = [];
  const correctionFigures = new Set<InvoiceAmountToken>();
  for (const cueIdx of correctionCues) {
    const cueClauseEnd = clauseBounds(turn, cueIdx)[1];
    const clauseText = turn.slice(cueIdx, cueClauseEnd);
    // #21320: a correction that NEGATES payment of the deposit retracts it.
    const retraction =
      INVOICE_DEPOSIT_RETRACTION_RE.test(clauseText) && INVOICE_DEPOSIT_CUE_RE.test(clauseText);
    const figure = tokens.find((t) => t.start >= cueIdx && t.start < cueClauseEnd) ?? null;
    if (!figure) {
      // A figure-less correction is only recognized when it retracts payment
      // ("Correction, they haven't paid the deposit") — otherwise do not guess.
      if (retraction) {
        correctionPlans.push({ cueIdx, figure: null, target: "deposit", explicitPaid: false, retraction: true });
        continue;
      }
      return "ambiguous";
    }
    correctionFigures.add(figure);
    const [, ce] = clauseBounds(turn, figure.start);
    const between = turn.slice(cueIdx, figure.start);
    const clauseTail = turn.slice(figure.end, ce);
    const window = `${between} ${clauseTail}`;
    const dd = nearestCueDistance(turn, figure, INVOICE_DEPOSIT_CUE_RE);
    const td = nearestCueDistance(turn, figure, INVOICE_TOTAL_CUE_RE);
    const target: "deposit" | "total" =
      INVOICE_DEPOSIT_CUE_RE.test(window) && dd < td ? "deposit" : "total";
    correctionPlans.push({
      cueIdx,
      figure,
      target,
      explicitPaid: target === "deposit" && !retraction && invoiceDepositWasPaid(turn, figure),
      retraction: target === "deposit" && retraction,
    });
  }

  // ── comparison cue: settles the figure BEFORE it, rejects the rest ──
  // #21299 item 3: an ALREADY-PAID deposit-classified figure after the cue is
  // the deposit, not a rejected alternate, and must stay deductible ("...
  // rather than $1,200; they paid a $200 deposit" — the $200 sits in a
  // FOLLOWING clause and may even sit closer to the `deposit` cue than to
  // `total`); every other figure after the cue is a rejected alternate
  // (#21289 item 3 keeps the cross-clause paid deposit deducting).
  let totalTok: InvoiceAmountToken | null = null;
  let totalSettledByCue = false;
  const rejected = new Set<InvoiceAmountToken>();
  const isDepositClassified = (t: InvoiceAmountToken): boolean =>
    nearestCueDistance(turn, t, INVOICE_DEPOSIT_CUE_RE) <
    nearestCueDistance(turn, t, INVOICE_TOTAL_CUE_RE);
  const cmpIdx = lastCueIndex(turn, INVOICE_COMPARISON_CUE_RE);
  if (cmpIdx !== null) {
    const cmpClauseEnd = clauseBounds(turn, cmpIdx)[1];
    const before = tokens.filter((t) => t.end <= cmpIdx && !correctionFigures.has(t));
    // #21320 (PR #1035 round 6): a figure AFTER the comparison cue inside the
    // SAME clause is a rejected alternate — never a payment ("They paid $200,
    // not $300, as a deposit" counts ONLY the affirmed $200). A figure in a
    // FOLLOWING clause keeps the round-4/5 cross-clause exemption: an
    // already-PAID deposit-classified figure there is THIS customer's deposit,
    // not a rejected alternate ("... rather than $1,200; they paid a $200
    // deposit").
    const after = tokens.filter((t) => {
      if (t.start < cmpIdx || correctionFigures.has(t)) return false;
      if (t.start < cmpClauseEnd) return true; // same clause → rejected alternate
      return !(isDepositClassified(t) && invoiceDepositWasPaid(turn, t));
    });
    const beforeSettle = before.filter((t) => !isDepositClassified(t));
    if ((beforeSettle.length || before.length) && after.length) {
      totalTok = (beforeSettle.length ? beforeSettle : before)[
        (beforeSettle.length ? beforeSettle : before).length - 1
      ];
      totalSettledByCue = true;
      for (const t of after) rejected.add(t);
    }
  }

  // ── base tokens (neither a correction figure nor a rejected alternate) ──
  const baseTokens = tokens.filter((t) => !correctionFigures.has(t) && !rejected.has(t));
  const baseDeposits = baseTokens.filter(
    (t) =>
      nearestCueDistance(turn, t, INVOICE_DEPOSIT_CUE_RE) <
      nearestCueDistance(turn, t, INVOICE_TOTAL_CUE_RE),
  );
  const baseTotalStated = baseTokens.filter((t) => isTotalStatedInClause(turn, t));

  // ── apply corrections IN ORDER: deposit corrections set the deposit, total
  //    corrections supersede the running total (#21299 item 3). A deposit
  //    RETRACTION (#21320) clears the paid flag — the deposit is never
  //    deducted, full total due. ──
  let depositTok: InvoiceAmountToken | null = null;
  let depositPaidExplicit = false;
  let depositRetracted = false;
  let priorTotal = totalTok;
  for (const plan of correctionPlans) {
    if (plan.target === "deposit") {
      if (plan.retraction) {
        depositRetracted = true;
        depositTok = null; // the retracted deposit is not deducted
        continue;
      }
      depositTok = plan.figure;
      depositRetracted = false; // a later affirmative deposit correction wins
      if (plan.explicitPaid) depositPaidExplicit = true;
    } else {
      if (priorTotal) rejected.add(priorTotal); // superseded old total
      totalTok = plan.figure;
      totalSettledByCue = true;
      priorTotal = plan.figure;
    }
  }

  // ── settle the total when no cue did: exactly one clause-stated total ──
  if (!totalTok) {
    if (baseTotalStated.length !== 1) return "ambiguous";
    totalTok = baseTotalStated[0];
  }

  // ── resolve the deposit. A retraction (#21320) forces NO deduction.
  //    Otherwise a correction replaces the deposit; failing that the PAID
  //    base deposits SUM THEIR PAYMENT EVENTS (#21320 — "$100 yesterday and
  //    another $100 today" = $200 paid; distinct amounts no longer dedupe
  //    into one event), skipping any deposit a later retraction cleared. ──
  let depositPaidCents: number | null = null;
  if (depositRetracted) {
    depositPaidCents = null;
  } else if (depositTok) {
    const inheritedPaid = baseDeposits.some((t) => invoiceDepositWasPaid(turn, t));
    const depositPaid = depositPaidExplicit || inheritedPaid;
    const paidC = parseAmountToCents(cleanInvoiceAmount(depositTok.raw));
    if (depositPaid && paidC !== null) depositPaidCents = paidC;
  } else if (baseDeposits.length) {
    let sum = 0;
    let anyPaid = false;
    for (const t of baseDeposits) {
      if (!invoiceDepositWasPaid(turn, t)) continue;
      anyPaid = true;
      const c = parseAmountToCents(cleanInvoiceAmount(t.raw));
      if (c !== null) sum += c;
    }
    if (anyPaid) depositPaidCents = sum;
  }

  const totalC = parseAmountToCents(cleanInvoiceAmount(totalTok.raw));
  if (totalC === null) return "ambiguous";

  // ── accounting guard (#21299 item 3): every stated dollar figure must be
  //    explained as a total, a rejected alternate, a deposit amount, or a
  //    corrected-old amount — an unexplained stray figure means NO draft ──
  const explained = new Set<InvoiceAmountToken>();
  explained.add(totalTok);
  for (const t of rejected) explained.add(t);
  for (const t of correctionFigures) explained.add(t);
  for (const t of baseDeposits) explained.add(t);
  if (totalSettledByCue) for (const t of baseTotalStated) explained.add(t); // superseded
  // a bare/total correction also supersedes an unclassified figure stated in
  // the SAME clause just before its cue ("It was $1,200, correction, ...")
  for (const plan of correctionPlans) {
    if (plan.target !== "total") continue;
    const [cs] = clauseBounds(turn, plan.cueIdx);
    for (const t of tokens) {
      if (t.start >= cs && t.start < plan.cueIdx && !explained.has(t)) {
        if (!isTotalStatedInClause(turn, t) && !baseDeposits.includes(t)) explained.add(t);
      }
    }
  }
  for (const t of tokens) {
    if (!explained.has(t)) return "ambiguous"; // a stray, unexplained figure
  }

  // ── resolve the balance ──
  if (depositPaidCents !== null) {
    if (totalC > depositPaidCents) {
      const balanceC = totalC - depositPaidCents;
      return {
        amount: formatCents(balanceC),
        deposit: {
          total: formatCents(totalC),
          paid: formatCents(depositPaidCents),
          balance: formatCents(balanceC),
        },
      };
    }
    // A paid deposit that is not smaller than the total: do not guess.
    return "ambiguous";
  }
  return { amount: cleanInvoiceAmount(totalTok.raw) };
}

/** The client as a copula/label ("The client is Acme Corp", "client: Acme Corp").
 *  #21228 item 3: capture the FULL name — the greedy run of capitalized words
 *  stops at the first non-capital word (a period, newline, semicolon, comma,
 *  or the next clause), so "Acme Building Supply Company" is no longer
 *  truncated at three words while "Acme Corp" keeps working. */
const CLIENT_COPULA_CAPTURE_RE =
  /\b(?:[Cc]lient|[Cc]ustomer)(?:\s+is\s+|:)\s*(?!the\b|a\b|an\b|our\b|my\b|your\b|someone\b|somebody\b|anyone\b|TBD\b|TBC\b|\[)([A-Z][\w'.-]*(?:\s+[A-Z][\w'-]+)*)/;
/** The client as a capitalized to/for party ("for Acme Corp", "to Acme Corp").
 *  #21228 item 3: same full-name capture, no three-word cap. */
const CLIENT_PREP_CAPTURE_RE =
  /\b(?:to|for)\s+(?!the\b|a\b|an\b|our\b|my\b|your\b|the\s+client\b|them\b|us\b|me\b|you\b)([A-Z][\w'.-]{2,}(?:\s+[A-Z][\w'-]+)*)/;

function trimClientCapture(raw: string): string {
  // #21228 item 3: trim trailing clause punctuation and filler words cleanly
  // ("Acme Corp." / "Acme Corp For" → "Acme Corp").
  return String(raw ?? "").replace(/[\s.,;]+$/g, "").replace(/\s+(?:for|and|to|of)$/i, "").trim();
}

function extractClientFact(turn: string): string | null {
  const copula = CLIENT_COPULA_CAPTURE_RE.exec(turn);
  if (copula) return trimClientCapture(copula[1]);
  const prep = CLIENT_PREP_CAPTURE_RE.exec(turn);
  if (prep && !/\b(?:Client|Customer|Boss|Someone|Somebody|Anyone|Everybody)\b/i.test(prep[0])) return trimClientCapture(prep[1]);
  return null;
}

function extractWorkFact(turn: string): string | null {
  // A generic pointer ("for the job we finished") names no work — the same
  // gate `namesWorkIn` applies, or the extractor would harvest "last week".
  const genericJob =
    /\bfor\s+(?:the\s+|a\s+)?job(?:\s+(?:we|i|they)\b|\s*(?:[.,!?]|$))/i.test(turn) ||
    /\b(?:the|this|that)\s+job\s+(?:we|i|they)\b/i.test(turn);
  if (genericJob) return null;
  const verb = WORK_VERB_RE.exec(turn);
  if (verb && isWorkPhrase(verb[1]) && !UNCERTAINTY_WORK_RE.test(verb[1])) return verb[1].trim();
  const forPhrase = /\bfor\s+(?:(?:the|a|an)\s+)?([a-z][a-z'-]{2,}(?:\s+[a-z][a-z'-]{2,}){0,2})/i.exec(turn);
  if (forPhrase && isWorkPhrase(forPhrase[1]) && !UNCERTAINTY_WORK_RE.test(forPhrase[1])) return forPhrase[1].trim();
  // The near-amount form ("Scrap metal cleanup, $1,200.") — the same capture
  // and edge/uncertainty gates `namesWorkIn` applies to it.
  const nearAmount = WORK_NEAR_AMOUNT_RE.exec(turn);
  if (nearAmount) {
    const words = nearAmount[1].split(/\s+/);
    const before = turn.slice(0, nearAmount.index).trimEnd();
    const lastBefore = /([A-Za-z'’]+)\s*$/.exec(before)?.[1] ?? "";
    const phraseWithLead = lastBefore ? `${lastBefore} ${nearAmount[1]}` : nearAmount[1];
    if (
      isWorkPhrase(nearAmount[1]) &&
      !FUNCTION_EDGE_RE.test(words[0]) &&
      !FUNCTION_EDGE_RE.test(words[words.length - 1]) &&
      !UNCERTAINTY_WORK_RE.test(nearAmount[1]) &&
      !UNCERTAINTY_WORK_RE.test(phraseWithLead)
    ) {
      return nearAmount[1].trim();
    }
  }
  return null;
}

/**
 * Pull the three invoice facts out of the follow-up answer and the prior
 * turns (newest first — a fact stated in the answer wins over an older one).
 * Returns null when any fact is missing: the caller then keeps the ordinary
 * model reply untouched — this builder never guesses a fact.
 */
export function invoiceFollowupFacts(message: string, context?: InvoiceAskContext): InvoiceFollowupFacts | null {
  const turns: string[] = [normalizeApostrophes(String(message ?? ""))];
  for (const raw of [...(context?.priorTurns ?? [])].reverse()) turns.push(normalizeApostrophes(String(raw ?? "")));
  for (const raw of [...String(context?.priorText ?? "").split("\n")].reverse()) {
    const t = raw.trim();
    if (t) turns.push(normalizeApostrophes(t));
  }
  let client: string | null = null;
  let work: string | null = null;
  let amount: string | null = null;
  let deposit: InvoiceFollowupFacts["deposit"];
  let amountAmbiguous = false;
  for (const turn of turns) {
    if (!client) client = extractClientFact(turn);
    if (!work) work = extractWorkFact(turn);
    // #21228 item 3: the amount is RESOLVED, not first-found — a correction
    // supersedes the superseded figure, a deposit against a total resolves to
    // the balance due, and several amounts with no clear resolution make the
    // whole fact set null (no draft, no overwrite — the ordinary reply or a
    // clean ask stands). An ambiguous turn also blocks older figures: the
    // owner's latest uncertainty supersedes what they said earlier.
    if (!amount && !amountAmbiguous) {
      const resolved = resolveInvoiceAmount(turn);
      if (resolved === "ambiguous") amountAmbiguous = true;
      else if (resolved) {
        amount = resolved.amount;
        deposit = resolved.deposit;
      }
    }
    if (client && work && (amount || amountAmbiguous)) break;
  }
  if (!client || !work || !amount) return null;
  return deposit ? { client, work, amount, deposit } : { client, work, amount };
}

function capitalizeFirst(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

/**
 * Build the whole draft reply from the owner's facts. One clean builder, one
 * set of complete sentences: no template can be appended onto a half-sentence
 * (the live ". is ready for your review" fragment), and nothing unstated —
 * no sender, no branding (SKYX…), no payment terms (Net 30…) — can ride along.
 */
export function buildInvoiceFollowupDraft(facts: InvoiceFollowupFacts): InvoiceFollowupDraft {
  // #21228 item 3: a deposit against a total prints the owner's OWN figures —
  // total, deposit paid, and the balance due — so "Amount due" is never the
  // deposit. The no-deposit path is byte-identical to before.
  const money = facts.deposit
    ? `Total: ${facts.deposit.total}\nDeposit paid: ${facts.deposit.paid}\nAmount due: ${facts.deposit.balance}\n`
    : `Amount due: ${facts.amount}\n`;
  const text =
    "**Draft invoice** — for your review, and nothing has been sent.\n\n" +
    `Bill to: ${facts.client}\n` +
    `${capitalizeFirst(facts.work)}\n` +
    money +
    "\n" +
    "This is a draft only. Nothing has been sent, and I will not send or email it until you tell me to.";
  return { text, facts };
}

/**
 * Does `reply` actually CARRY the invoice body? A claim ("I have drafted the
 * invoice for Acme Corp. … in the amount of $1,200 …") names the facts in
 * prose but has no invoice content: the check requires the client and the
 * amount to appear AND the reply to be structured — a labelled invoice field
 * line (Bill to / Total / Amount due / Description …) or at least three
 * distinct content lines. The live broken single-paragraph claim fails; the
 * real draft (heading + Bill-to + work + total lines) passes.
 */
export function invoiceReplyCarriesDraftBody(reply: string, facts: InvoiceFollowupFacts): boolean {
  const r = String(reply ?? "");
  if (!r.trim()) return false;
  const lower = r.toLowerCase();
  const clientOk = lower.includes(String(facts.client).toLowerCase());
  const carries = (value: string): boolean => {
    const v = String(value ?? "");
    const norm = v.replace(/[$£€]\s?/g, "").replace(/,/g, "");
    return lower.includes(v.toLowerCase()) || lower.includes(norm.toLowerCase());
  };
  // #21228 item 3: for a resolved deposit the reply carries the body when it
  // shows the BALANCE due — or the owner's own total AND deposit pair (a
  // correct breakdown invoice is never overwritten by a stale draft).
  const amountOk = facts.deposit
    ? carries(facts.deposit.balance) || (carries(facts.deposit.total) && carries(facts.deposit.paid))
    : carries(facts.amount);
  const workOk = String(facts.work)
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 4)
    .every((w) => lower.includes(w));
  if (!clientOk || !amountOk || !workOk) return false;
  const lines = r.split("\n").map((l) => l.trim()).filter(Boolean);
  const labelled = lines.some((l) =>
    /^\**\s*(?:bill\s+to|invoice\s+to|client|customer|to|total|subtotal|amount(?:\s+due)?|description|item|itemi[sz]ed|service|job|line\s+item)\**\s*[:\-–—]/i.test(l),
  );
  return labelled || lines.length >= 3;
}

/**
 * The one call the server makes on a forced follow-up: extract the facts and,
 * when all three are present, build the deterministic draft. null when any
 * fact is missing — the ordinary model reply then stands untouched.
 */
export function invoiceFollowupDraftReply(message: string, context?: InvoiceAskContext): InvoiceFollowupDraft | null {
  const facts = invoiceFollowupFacts(message, context);
  return facts ? buildInvoiceFollowupDraft(facts) : null;
}

export function invoiceMissingQuestion(missing: string[]): string {
  const items = missing.length ? missing : ["which client it's for", "which job or work it bills for", "what amount to charge"];
  return `${INVOICE_MISSING_ASK_PREFIX}${joinList(items)}. ${INVOICE_MISSING_ASK_SUFFIX}`;
}

/**
 * #21048 item 3: is `text` THIS guard's own missing-facts ask? Matched on the
 * invariant fragments the ask is built from (one definition — the constants
 * above), so the server can recognise the ask in history and read the next
 * owner turn as its answer instead of a cold new request.
 */
export function isInvoiceMissingFactsAsk(text: string): boolean {
  const t = String(text ?? "").trim();
  return t.startsWith(INVOICE_MISSING_ASK_PREFIX.trimEnd()) && t.endsWith(INVOICE_MISSING_ASK_SUFFIX);
}

/** The negated-verb phrase, global — for stripping negations before an affirmative check. */
const INVOICE_NEGATED_VERB_G = new RegExp(INVOICE_NEGATED_RE.source, "gi");

/**
 * PR #1030 review (buzzygrok): is this turn a CANCELLATION or a refusal to
 * CREATE/WRITE the invoice ("Don't write the invoice for Acme Corp.",
 * "Cancel that.", "Never mind", "Scrap the invoice")? Such a turn is not an
 * answer to the missing-facts ask and must never force the follow-up draft —
 * it falls through to the ordinary path. A delivery prohibition is NOT this:
 * "do not send anything" / "do not send or email anything" scopes sending,
 * not the writing, so the delivery verbs are deliberately absent from
 * `INVOICE_NEGATED_CREATION_RE` and a don't-send-only answer stays an answer.
 */
export function isInvoiceCancelOrRefusal(text: string): boolean {
  const t = normalizeApostrophes(String(text ?? ""));
  return INVOICE_NEGATED_CREATION_RE.test(t) || INVOICE_CANCEL_RE.test(t);
}

/**
 * #21048 item 3 (live #1003 follow-up bug): the follow-up ANSWER to the
 * missing-facts ask. Read cold by the ask-or-go ladder, an answer that
 * supplies every fact and states a delivery prohibition ("draft only; send
 * nothing") sizes as large multi-part work and stops for the generic
 * interview opener — the exact question this guard exists to keep off invoice
 * turns.
 *
 * Returns the facts STILL missing ([] when the answer completed the invoice —
 * the caller then lets the turn go and the draft is written), or null when
 * the turn is not an answer to the ask at all (a topic change, a how-to, a
 * retrieval turn, a negation with no affirmative clause left) and the ordinary
 * ladder keeps it. The fresh-ask exclusions that are also wrong in answer
 * position are reused here; the plain negation exclusion is NOT — a delivery
 * prohibition scopes sending, not the writing, and the live repro is exactly
 * that shape. It only excludes a turn whose ONLY invoice verb is negated,
 * with no affirmative creation clause left.
 */
export function invoiceFollowUpMissing(message: string, context?: InvoiceAskContext): string[] | null {
  // #21180 item 3 (PR #1030 round 2): curly quotes normalised once, at the
  // top — every pattern below (and the negation strip) matches both spellings.
  const m = normalizeApostrophes(String(message || "")).trim();
  if (!m || m.length > 800) return null;
  // A leading information question is not an answer.
  if (/^\s*(?:how|what|what's|when|where|why|which)\b/i.test(m) && !/^\s*(?:can|could|would)\s+you\b/i.test(m)) return null;
  // The exclusions that are wrong in answer position too: a how-to, a
  // show-only or a retrieval turn, a template ask.
  if (INVOICE_HOWTO_RE.test(m) || INVOICE_SHOW_ONLY_RE.test(m) || INVOICE_QUERY_RE.test(m) || INVOICE_TEMPLATE_RE.test(m)) return null;
  // PR #1030 review (#21131 item 1): a CANCELLATION or a refusal to create
  // the invoice ("Don't write the invoice for Acme Corp.", "Cancel that.")
  // is NOT an answer — it returns null so the ordinary path keeps the turn
  // and `invoice_followup_go` is never forced. Returning [] here would be
  // truthy in the caller and would force the draft the owner just refused.
  // A delivery prohibition ("do not send anything") is deliberately NOT a
  // cancellation: it scopes sending, not the writing, so it stays an answer.
  if (isInvoiceCancelOrRefusal(m)) return null;
  // A negated turn with no affirmative clause left ("don't send the invoice, I
  // changed my mind") is a topic change. An affirmative clause alongside a
  // prohibition ("write a draft invoice … do not send anything", or "just draft
  // it … do not send or email anything") IS the answer — the prohibition scopes
  // sending, not the writing. The affirmative check runs on the message with
  // the negated verb phrases stripped, and counts a creation ask, a bare
  // continuation ("draft it"), or any supplied fact.
  if (INVOICE_NEGATED_RE.test(m)) {
    const rest = m.replace(INVOICE_NEGATED_VERB_G, " ");
    const affirmative =
      INVOICE_WRITE_ASK_RE.test(rest) ||
      /\b(?:write|draft|create|make|prepare|generate|issue)\s+(?:it|that|them|up|out|one)\b/i.test(rest) ||
      namesClientIn(rest) ||
      namesWorkIn(rest) ||
      hasAmountIn(rest);
    if (!affirmative) return null;
  }
  // An answer speaks to the invoice: it names a fact the ask wanted, it asks
  // for the invoice, or it is a bare continuation ("go ahead", "write it").
  // Anything else is a topic change — the ordinary ladder keeps it. The
  // continuation gate is deliberately narrow: a bare verb with a different
  // object ("write me a poem") is NOT a continuation.
  const suppliesFact = namesClientIn(m) || namesWorkIn(m) || hasAmountIn(m);
  const asksForIt = INVOICE_WRITE_ASK_RE.test(m);
  const bareContinuation =
    m.split(/\s+/).length <= 6 &&
    (/\b(?:yes|yeah|yep|yup|ok|okay|sure|right|correct|exactly|go\s+ahead|do\s+it|continue|proceed)\b/i.test(m) ||
      /\b(?:write|draft|create|make|send|issue|generate|prepare)\s+(?:it|that|them|up|out)\b/i.test(m));
  if (!suppliesFact && !asksForIt && !bareContinuation) return null;
  // Facts still missing — read against the message AND the prior conversation,
  // exactly like the fresh-ask predicate (#20949 item 5: prior text fills a
  // fact only when it is billing context). PR #1030 review (#21131 item 1):
  // the prior conversation is read PER TURN as well — each line of the joined
  // `priorText` (the server joins one user turn per line) and each explicit
  // `context.priorTurns` entry is scanned on its own, so a work description
  // stated in one answer turn survives the next turn that supplies only the
  // amount: the joined scan alone sees the first generic pointer ("the job we
  // finished") and loses the work.
  const missing: string[] = [];
  if (!namesClientIn(m) && !priorSuppliesFact(context, namesClientIn)) missing.push("which client it's for");
  if (!namesWorkIn(m) && !priorSuppliesFact(context, namesWorkIn)) missing.push("which job or work it bills for");
  if (!hasAmountIn(m) && !priorSuppliesFact(context, hasAmountIn)) missing.push("what amount to charge");
  return missing;
}
