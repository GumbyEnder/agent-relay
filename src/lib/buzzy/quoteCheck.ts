/**
 * CR-25 — the quote check. What the other side's paper says, picked by the server.
 *
 * The person wrote a statement of work with BeeZilla, then the contractor sent
 * their quote. This module reads that quote ONCE, read-only, and returns one
 * short note: the clauses that are one-sided or vague, each quoted from the
 * person's own document with its line, one plain sentence on why it matters, and
 * the one thing to ask for.
 *
 * The rule is the same one CR-23 lives by: **the server picks the span; the model
 * never supplies one.** A probe is a fixed regex over the cleaned stored lines,
 * and a quote is the stored line verbatim (at most 240 characters, cut at a word
 * boundary). Nothing is paraphrased, and a quote never becomes a fact.
 *
 * What this deliberately does NOT do, so the note cannot overclaim:
 *   - no legal advice and no opinion: every note ends with the product's own
 *     sentence, and no finding says "this is unenforceable" or "this is unfair";
 *   - no price opinion: the module never says whether the total is fair, and it
 *     performs no arithmetic;
 *   - no rewrite: it quotes the page and asks a question, it does not redraft it;
 *   - no contact with anyone: it writes nothing and sends nothing.
 *
 * The body is read in exactly one place (readQuoteCheck), owner-scoped. The read
 * path has no INSERT, UPDATE or DELETE.
 */

import type { Sql } from "@/lib/db";
import { unpackBody } from "./paper";
import { cleanPaperText, type CleanLine } from "./paperClauses";

/** Said in every note. The voice is the one the Library already uses. */
export const QUOTE_NOT_LEGAL =
  "This is a plain-English read of the page, not legal advice — it helps you ask better questions.";

/** A quote is one stored line, capped like CR-23's. */
export const QUOTE_MAX = 240;
/** At most this many findings in one note; the page can have more than a person can act on. */
export const QUOTE_FINDING_MAX = 4;

export type QuoteRisk = "payment_open" | "payment_completion" | "deposit" | "liability" | "changes" | "acceptance";

/**
 * One probe family. `why` and `ask` are fixed sentences — the model does not write
 * them, for the same reason it does not supply the quote: a generated sentence is
 * an opinion this module is not allowed to hold.
 */
export interface QuoteProbeSpec {
  risk: QuoteRisk;
  label: string;
  re: RegExp;
  why: string;
  ask: string;
  /** A line that already answers the worry is not a finding (e.g. "on completion, 30 June"). */
  answered?: RegExp;
  /** The line must carry a money amount (a deposit is a number, not a word). */
  money?: boolean;
}

const MONEY_RE = /\$\s?\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\b\d{1,3}(?:,\d{3})*\.\d{2}\b/;
/** A date on the line answers "on completion" for this check: the page already fixed it. */
const DATE_RE =
  /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2},?\s+\d{4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\b\d+\s+(?:working\s+)?days?\b/i;

/**
 * The probe families, as a table the test pins. Every sentence is written once,
 * here, so a finding and its test cannot drift apart.
 */
export const QUOTE_PROBES: readonly QuoteProbeSpec[] = Object.freeze([
  {
    risk: "payment_open",
    label: "The payment is left open",
    re: /\b(?:to\s+be\s+(?:agreed|confirmed|decided|determined|arranged)|tbd|tba|price\s+on\s+application)\b/i,
    why: "The amount or the date is still to be decided, so what you owe can change after you sign.",
    ask: "Ask for the full amount and the payment dates written into the quote before you sign it.",
  },
  {
    risk: "payment_completion",
    label: "Payment waits on \u201ccompletion\u201d",
    re: /\b(?:on|upon)\s+completion\b|\bwhen\s+(?:the\s+)?(?:work|job|project)\s+is\s+(?:complete|done|finished)\b/i,
    // "On completion, 30 June" and "within 10 days of completion" already say when.
    answered: DATE_RE,
    why: "Payment is tied to finishing, with no date or sign-off step, so the finish line is theirs to call.",
    ask: "Ask for a completion date and who signs the work off as finished.",
  },
  {
    risk: "deposit",
    label: "A deposit is asked for",
    re: /\bdeposit\b/i,
    // A refund term or a stated percentage is not the vague case this check names.
    answered: /\brefund|returnable|non-?refundable|\b\d{1,3}\s?%/i,
    money: true,
    why: "Money is due before the work starts, and this line says nothing about getting it back.",
    ask: "Ask whether the deposit is refundable, and exactly when it is returned.",
  },
  {
    risk: "liability",
    label: "This line moves responsibility onto you",
    re: /\b(?:not\s+(?:be\s+)?(?:responsible|liable)|no\s+(?:responsibility|liability)|(?:all|any)\s+(?:risk|loss|damage)\s+(?:is|are|shall\s+be)\s+(?:yours|the\s+(?:customer|client|owner)'?s?)|hold\s+harmless|indemnif\w*|indemnity|waive[sd]?\s+(?:any|all))\b/i,
    why: "It says they are not answerable for loss or damage the work causes.",
    ask: "Ask for their insurance details and for damage to stay with whoever caused it.",
  },
  {
    risk: "changes",
    label: "Extra work can be added",
    re: /\b(?:change\s+order|extra\s+work|additional\s+(?:work|costs?|charges?)|variations?|verbal\s+(?:agreement|instruction))\b/i,
    // A change order that names its price is not open-ended.
    answered: MONEY_RE,
    why: "The quote lets more work be added, and this line does not fix what the extra costs.",
    ask: "Ask for every extra to need a signed change order with its price before the work is done.",
  },
  {
    risk: "acceptance",
    label: "The end of the job is not defined",
    re: /\b(?:final\s+payment|retainage|retention|punch\s+list|snag\s+list|sign[- ]?off|acceptance)\b/i,
    why: "Payment and sign-off depend on words this line does not define.",
    ask: "Ask what counts as finished, and who signs it off.",
  },
]);

/** The total line, quoted for context. Never a finding, never arithmetic. */
const TOTAL_PROBE = /\b(?:amount|balance)\s+due\b|\bgrand\s+total\b|\btotal\b|\bamount\b/i;
const NOT_TOTAL = /\bsubtotal\b/i;

export interface QuoteSpan {
  id: string;
  /** The stored line, verbatim, capped at 240 characters at a word boundary. */
  text: string;
  /** "<place>, line N" — e.g. "the quote you pasted, line 12". */
  place: string;
  /** 1-based line number in the pasted text. */
  line: number;
  /** Offset into the PAGE text (the same string /api/buzzy/papers publishes as paper.text). */
  offset: number;
  truncated: boolean;
}

export interface QuoteFinding {
  risk: QuoteRisk;
  label: string;
  quote: QuoteSpan;
  why: string;
  ask: string;
}

export interface QuoteScan {
  place: string;
  /** The line carrying the total, for context. Null when the page has none. */
  total: QuoteSpan | null;
  findings: QuoteFinding[];
  /** True when no probe matched. Not a clean bill — see the note's second sentence. */
  clean: boolean;
  prose: "read" | "unreadable";
  /** Lines dropped because they told BeeZilla what to do. */
  ignoredLines: number;
}

export interface QuoteNote {
  title: string;
  /** Plain lines, already ordered: findings first, then the not-legal-advice sentence. */
  sentences: string[];
  /** The note as one block of text — the "one document out". */
  text: string;
}

export interface QuoteCheck {
  paperId: string;
  jobId: string | null;
  filename: string;
  place: string;
  total: QuoteSpan | null;
  findings: QuoteFinding[];
  clean: boolean;
  note: QuoteNote;
  notLegalAdvice: string;
  ignoredLines: number;
}

/** Cut at 240 characters, preferring a word boundary. Never adds an ellipsis. */
function quoteText(line: string): { text: string; truncated: boolean } {
  if (line.length <= QUOTE_MAX) return { text: line, truncated: false };
  const head = line.slice(0, QUOTE_MAX);
  const at = head.lastIndexOf(" ");
  const text = (at >= QUOTE_MAX - 80 ? head.slice(0, at) : head).replace(/[ \t]+$/, "");
  return { text, truncated: true };
}

function span(id: string, src: CleanLine, place: string): QuoteSpan {
  const cut = quoteText(src.text);
  return {
    id,
    text: cut.text,
    place: `${place}, line ${src.line}`,
    line: src.line,
    offset: src.offset,
    truncated: cut.truncated,
  };
}

function probeMatches(spec: QuoteProbeSpec, line: string): boolean {
  if (spec.money && !MONEY_RE.test(line)) return false;
  if (!spec.re.test(line)) return false;
  if (spec.answered && spec.answered.test(line)) return false;
  return true;
}

/** The highest-ranked total line (amount due > total > amount), never a subtotal. */
function pickTotal(lines: CleanLine[], used: Set<number>): number {
  let best = -1;
  let bestRank = 0;
  for (let i = 0; i < lines.length; i++) {
    if (used.has(i)) continue;
    const line = lines[i].text;
    if (NOT_TOTAL.test(line) || !MONEY_RE.test(line)) continue;
    const m = line.match(TOTAL_PROBE);
    if (!m) continue;
    const l = line.toLowerCase();
    const rank = /(amount|balance|total)\s+due|\bdue\s+now\b/.test(l) ? 3 : 2;
    if (rank > bestRank) {
      best = i;
      bestRank = rank;
    }
  }
  return best;
}

/**
 * The pure scan. `place` is the paper's stored place; the body is the stored
 * buzzy_papers.body (meta line and all). No SQL, no clock, no randomness.
 */
export function scanQuote(place: string, body: string): QuoteScan {
  const meta = unpackBody(String(body ?? ""));
  const clean = cleanPaperText(meta.text);
  const base = String(place ?? "").trim() || "the quote you pasted";

  if (!clean.text.trim()) {
    return { place: base, total: null, findings: [], clean: true, prose: "unreadable", ignoredLines: clean.ignoredLines };
  }

  const used = new Set<number>();
  const hits: Array<{ spec: QuoteProbeSpec; index: number }> = [];
  for (const spec of QUOTE_PROBES) {
    if (hits.length >= QUOTE_FINDING_MAX) break;
    // First matching line wins: a page that repeats a clause says it once.
    const index = clean.lines.findIndex((line, i) => !used.has(i) && probeMatches(spec, line.text));
    if (index === -1) continue;
    used.add(index);
    hits.push({ spec, index });
  }
  // The note reads in page order, so the person can follow it down their own paper.
  hits.sort((a, b) => clean.lines[a.index].offset - clean.lines[b.index].offset);
  const findings: QuoteFinding[] = hits.map((hit, i) => ({
    risk: hit.spec.risk,
    label: hit.spec.label,
    quote: span(`s${i + 1}`, clean.lines[hit.index], base),
    why: hit.spec.why,
    ask: hit.spec.ask,
  }));

  const totalIndex = pickTotal(clean.lines, used);
  const total = totalIndex === -1 ? null : span("total", clean.lines[totalIndex], base);

  return {
    place: base,
    total,
    findings,
    clean: findings.length === 0,
    prose: "read",
    ignoredLines: clean.ignoredLines,
  };
}

/**
 * The note the person gets. Findings in page order, one sentence each, then the
 * product's own not-legal-advice line. A clean page is not called safe: the note
 * says only what the checks did not find.
 */
export function quoteNote(scan: QuoteScan): QuoteNote {
  const title = "What to ask about";
  const sentences: string[] = [];

  if (scan.prose === "unreadable") {
    sentences.push("I couldn't read the words on this page, so I have nothing to quote.");
    sentences.push("Paste the text of the quote, or upload a scan whose words can be read, and I will read it.");
  } else if (scan.clean) {
    sentences.push(`I found no one-sided or vague clause in the lines I can quote (${scan.place}).`);
    sentences.push("That is not a clean bill: it means the words I could read did not trip any of my checks.");
    sentences.push("Keep the written total and the payment dates, and read the whole page before you sign.");
  } else {
    for (const f of scan.findings) {
      sentences.push(`\u201c${f.quote.text}\u201d (${f.quote.place}) — ${f.why} ${f.ask}`);
    }
  }
  sentences.push(QUOTE_NOT_LEGAL);

  return { title, sentences, text: `${title}\n${sentences.map((s, i) => `${i + 1}. ${s}`).join("\n")}` };
}

export type QuoteReadResult =
  | { ok: true; check: QuoteCheck }
  | { ok: false; status: number; code: string; error: string };

/**
 * The only body read on this path: one owner-scoped SELECT. No row is written,
 * so calling it twice leaves the account byte-identical.
 */
export async function readQuoteCheck(sql: Sql, userId: string, paperId: string): Promise<QuoteReadResult> {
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
  const scan = scanQuote(row.place, row.body);
  if (scan.prose === "unreadable") {
    return {
      ok: false,
      status: 200,
      code: "no_text",
      error: "There are no readable words on that paper for me to quote.",
    };
  }
  const note = quoteNote(scan);
  return {
    ok: true,
    check: {
      paperId,
      jobId: row.job_id ?? null,
      filename: row.filename,
      place: scan.place,
      total: scan.total,
      findings: scan.findings,
      clean: scan.clean,
      note,
      notLegalAdvice: QUOTE_NOT_LEGAL,
      ignoredLines: scan.ignoredLines,
    },
  };
}
