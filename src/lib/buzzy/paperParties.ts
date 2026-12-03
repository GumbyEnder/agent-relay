/**
 * CR-28 — who's named on this page.
 *
 * CR-23 quotes the addressing lines, CR-25 probes the obligation language, CR-26
 * diffs two versions and CR-27 lists the dates. None of them answers the one
 * question a person asks first about a contract or an invoice: whose names does
 * the page itself print, and in what role? This module opens the stored body
 * ONCE, read-only, and returns the NAMES AND ROLES THE PAGE PRINTS — labelled
 * fields only.
 *
 * The rules CR-23/25/26/27 live by still hold, and two more:
 *
 *   - the server picks every span; the model never supplies one. A quote is the
 *     stored line verbatim — an exact page.slice at its reported offset, at most
 *     240 characters, cut at a word boundary;
 *   - a fixed label table decides what counts. A label must be LINE-LEADING (or
 *     "Label:" form) with word boundaries, so "Total" is not "To" and "from time
 *     to time" is not From. A name mentioned mid-sentence is out of scope: this
 *     lists fields, not prose;
 *   - a labelled line with no name after it is a GAP, never an entry. It is
 *     reported as a field whose name is missing, not as a page with no parties;
 *   - the role is the label as printed. This never translates "Bill to" into
 *     "customer" and never decides who is bound or who may sign. A name printed
 *     under a signature label is reported as "the page prints this name on the
 *     signature line" — the product cannot see a signature;
 *   - no arithmetic, no rewrite, no document/card/mission/Honey write and no
 *     send. The read path writes no row, so two GETs leave the account
 *     byte-identical.
 */

import type { Sql } from "@/lib/db";
import { unpackBody } from "./paper";
import { cleanPaperText, type CleanLine, type CleanText } from "./paperClauses";

/** A quote is one stored line, capped like CR-23/CR-25/CR-26/CR-27. */
export const PARTY_QUOTE_MAX = 240;
/** At most this many named entries in one answer. */
export const PARTY_ENTRY_MAX = 12;
/** At most this many labelled-but-unnamed gaps. */
export const PARTY_GAP_MAX = 6;
/** A "Name:" line only belongs to a signature label within this many lines below it. */
export const NAME_LOOKAHEAD = 4;

/** Said at the end of every note. The product's own sentence — not advice, not a read. */
export const PARTY_BOUNDARY =
  "This only lists the names and roles the page itself prints; it does not say who is bound, who may sign, or give legal advice.";

export type PartyFamily = "sender" | "recipient" | "clause" | "signature";

/** One labelled field the page prints with a name beside it. */
export interface PartyEntry {
  /** The field label as the page prints it ("From", "Bill to", "FAO", "Signed by"). */
  label: string;
  /** The value the page prints after the label, verbatim. Between clauses: the whole clause. */
  name: string;
  /** The stored line verbatim, capped at 240 characters at a word boundary. */
  quote: string;
  /** 1-based line number in the pasted text. */
  line: number;
  /** Offset into the PAGE text (/api/buzzy/papers paper.text). */
  offset: number;
  /** True only when the 240-character cap cut the quote. */
  truncated: boolean;
}

/** One labelled field with no name printed after it. Never an entry every time. */
export interface PartyGap {
  label: string;
  quote: string;
  line: number;
  offset: number;
  reason: "no_name_printed";
}

export interface PartyCounts {
  entries: number;
  gaps: number;
  /** Lines dropped because they told BeeZilla what to do. */
  ignoredLines: number;
  /** True when the 12-entry or 6-gap cap cut the list. */
  truncated: boolean;
}

export interface PartyNote {
  title: string;
  sentences: string[];
  text: string;
}

export interface PartyScan {
  /** The paper's stored place, so every sentence can cite it. */
  place: string;
  entries: PartyEntry[];
  gaps: PartyGap[];
  counts: PartyCounts;
  prose: "read" | "unreadable";
}

export interface PaperParties {
  paperId: string;
  jobId: string | null;
  filename: string;
  place: string;
  entries: PartyEntry[];
  gaps: PartyGap[];
  counts: PartyCounts;
  note: PartyNote;
  boundary: string;
}

/**
 * The label table. Every label must be line-leading and word-bounded, and a
 * same-line value is required to follow a colon or dash — that is what keeps
 * prose out: "from time to time" has no separator, and "Total" fails `^to\b`.
 * Longest alternatives come first so "signed by" wins over "signed" and
 * "bill to" wins over "to".
 */
const SENDER_LABELS =
  "from|issued by|prepared by|sent by|supplier|vendor|seller|lessor|service provider|contractor";
const RECIPIENT_LABELS =
  "to|bill to|invoice to|delivered to|client|customer|purchaser|buyer|lessee|hirer|principal|attention|attn|fao|for the attention of|prepared for|recipient|addressee";
const SIGNATURE_LABELS =
  "signature|signed by|signed|for and on behalf of|authorised signatory|authorized signatory|witness|print name";
const CLAUSE_PARTY_LABELS = "party a|party b";

const SEP = "\\s*[:\\-–—]\\s*";

function valueRe(labels: string): RegExp {
  // A same-line value needs the separator; a bare label is handled by blankRe.
  return new RegExp(`^(${labels})\\b${SEP}(\\S.*)$`, "i");
}
function blankRe(labels: string): RegExp {
  // The exact label, optionally followed by its separator, and nothing else.
  return new RegExp(`^(${labels})\\b(?:${SEP})?$`, "i");
}

const SENDER_VALUE = valueRe(SENDER_LABELS);
const SENDER_BLANK = blankRe(SENDER_LABELS);
const RECIPIENT_VALUE = valueRe(RECIPIENT_LABELS);
const RECIPIENT_BLANK = blankRe(RECIPIENT_LABELS);
const SIGNATURE_VALUE = valueRe(SIGNATURE_LABELS);
const SIGNATURE_BLANK = blankRe(SIGNATURE_LABELS);
const CLAUSE_PARTY_VALUE = valueRe(CLAUSE_PARTY_LABELS);
const CLAUSE_PARTY_BLANK = blankRe(CLAUSE_PARTY_LABELS);

/** "Name:" — a party label only inside a signature block (see NAME_LOOKAHEAD). */
const NAME_VALUE = new RegExp(`^(name)\\b${SEP}(\\S.*)$`, "i");

/** "Between Smith and Sons and Acme Pty Ltd" — one clause, the whole line. */
const BETWEEN_RE = /^between\b.+\band\b/i;

/** Labels that mean "a signature block", used only to choose the note's sentence. */
const SIGNATURE_LABEL_SET = new Set([
  "signature",
  "signed",
  "signed by",
  "for and on behalf of",
  "authorised signatory",
  "authorized signatory",
  "witness",
  "print name",
  "name",
]);

function isSignatureLabel(label: string): boolean {
  return SIGNATURE_LABEL_SET.has(String(label ?? "").trim().toLowerCase());
}

/** A value that is only rules, underscores, slashes, a dash or dots names nobody. */
function isBlankName(value: string): boolean {
  return !value || /^[\s_\-–—/.\\|]*$/.test(value);
}

/** Cut at 240 characters, preferring a word boundary. Never adds an ellipsis. */
function quoteText(line: string): { text: string; truncated: boolean } {
  if (line.length <= PARTY_QUOTE_MAX) return { text: line, truncated: false };
  const head = line.slice(0, PARTY_QUOTE_MAX);
  const at = head.lastIndexOf(" ");
  const text = (at >= PARTY_QUOTE_MAX - 80 ? head.slice(0, at) : head).replace(/[ \t]+$/, "");
  return { text, truncated: true };
}

function entryFrom(label: string, name: string, src: CleanLine): PartyEntry {
  const cut = quoteText(src.text);
  return {
    label,
    // Cap a long value the same way the line is capped; keep it verbatim.
    name: quoteText(name.trim()).text,
    quote: cut.text,
    line: src.line,
    offset: src.offset,
    truncated: cut.truncated,
  };
}

function gapFrom(label: string, src: CleanLine): PartyGap {
  const cut = quoteText(src.text);
  return { label, quote: cut.text, line: src.line, offset: src.offset, reason: "no_name_printed" };
}

type Match = { family: PartyFamily; label: string; value: string } | null;

/**
 * The "Name:" line that belongs to a signature label, if the page prints one
 * within NAME_LOOKAHEAD lines BELOW it. Returns the line index, or -1.
 *
 * Both shapes of a signature label look here. A bare `Signature:` and a label
 * whose value is only rules or dots (`Signature: ______`, `Signature: ........`)
 * are the same field; the name is printed on the next line either way. The
 * rule-value branch used to stop at its own blank check, so that page reported
 * a gap and never read the name while a bare `Signature:` read it.
 */
function signatureNameBelow(lines: CleanLine[], index: number, consumed: Set<number>): number {
  for (let j = index + 1; j < lines.length && j <= index + NAME_LOOKAHEAD; j++) {
    if (consumed.has(j)) continue;
    if (NAME_VALUE.test(lines[j].text)) return j;
  }
  return -1;
}

/** First family that matches the line, in table order. */
function matchLabel(line: string): Match {
  let m = SENDER_VALUE.exec(line);
  if (m) return { family: "sender", label: m[1], value: m[2] };
  m = RECIPIENT_VALUE.exec(line);
  if (m) return { family: "recipient", label: m[1], value: m[2] };
  m = CLAUSE_PARTY_VALUE.exec(line);
  if (m) return { family: "clause", label: m[1], value: m[2] };
  m = SIGNATURE_VALUE.exec(line);
  if (m) return { family: "signature", label: m[1], value: m[2] };
  return null;
}

/** First family whose label appears alone (no value) on the line. */
function matchBlank(line: string): Match {
  let m = SENDER_BLANK.exec(line);
  if (m) return { family: "sender", label: m[1], value: "" };
  m = RECIPIENT_BLANK.exec(line);
  if (m) return { family: "recipient", label: m[1], value: "" };
  m = CLAUSE_PARTY_BLANK.exec(line);
  if (m) return { family: "clause", label: m[1], value: "" };
  m = SIGNATURE_BLANK.exec(line);
  if (m) return { family: "signature", label: m[1], value: "" };
  return null;
}

/**
 * The pure scan. `place` is the paper's stored place; the body is the stored
 * buzzy_papers.body (meta line and all). No SQL, no clock, no randomness.
 */
export function scanPaperParties(place: string, body: string): PartyScan {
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

  const entries: PartyEntry[] = [];
  const gaps: PartyGap[] = [];
  const consumed = new Set<number>();
  let overflow = false;

  /** Take the "Name:" line at `named` as the entry — the line it is printed on. */
  const addNameLine = (named: number) => {
    const nameLine = clean.lines[named];
    const m = NAME_VALUE.exec(nameLine.text) as RegExpExecArray;
    consumed.add(named);
    if (entries.length >= PARTY_ENTRY_MAX) overflow = true;
    else entries.push(entryFrom(m[1], m[2], nameLine));
  };

  for (let i = 0; i < clean.lines.length; i++) {
    if (consumed.has(i)) continue;
    const src = clean.lines[i];

    // A clause is its own shape: line-leading "Between … and …", whole line kept.
    if (BETWEEN_RE.test(src.text)) {
      if (entries.length >= PARTY_ENTRY_MAX) {
        overflow = true;
      } else {
        entries.push(entryFrom("Between … and …", src.text, src));
      }
      continue;
    }

    const valued = matchLabel(src.text);
    if (valued) {
      if (isBlankName(valued.value)) {
        // A value that is only rules, dots or a dash names nobody BY ITSELF, but
        // on a signature label it is the same field as a bare "Signature:": the
        // page may print the name on a "Name:" line within NAME_LOOKAHEAD lines
        // below. That name is the entry; the signature line is not a gap.
        if (valued.family === "signature") {
          const named = signatureNameBelow(clean.lines, i, consumed);
          if (named !== -1) {
            addNameLine(named);
            continue;
          }
        }
        if (gaps.length >= PARTY_GAP_MAX) overflow = true;
        else gaps.push(gapFrom(valued.label, src));
        continue;
      }
      if (entries.length >= PARTY_ENTRY_MAX) overflow = true;
      else entries.push(entryFrom(valued.label, valued.value, src));
      continue;
    }

    const blank = matchBlank(src.text);
    if (!blank) continue;

    if (blank.family === "signature") {
      // "Name:" counts only within a few lines BELOW a signature label. If the
      // name is printed there, the signature line is named by that line and is
      // not a gap; otherwise the empty signature line is a gap.
      const named = signatureNameBelow(clean.lines, i, consumed);
      if (named !== -1) {
        addNameLine(named);
      } else {
        if (gaps.length >= PARTY_GAP_MAX) overflow = true;
        else gaps.push(gapFrom(blank.label, src));
      }
      continue;
    }

    if (gaps.length >= PARTY_GAP_MAX) overflow = true;
    else gaps.push(gapFrom(blank.label, src));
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
 * What the person gets: each name the page prints, with the line it is printed
 * on, and each field printed without a name. A signature-line name is reported
 * as what the page prints — never as a signature.
 */
export function partiesNote(scan: PartyScan): PartyNote {
  const title = "Who's named";
  const sentences: string[] = [];

  if (scan.prose === "unreadable") {
    sentences.push("I couldn't read the words on this page, so I have no names to list.");
    sentences.push("Paste the text of the page, or upload a scan whose words can be read, and I will read it.");
  } else {
    for (const e of scan.entries) {
      const place = `${scan.place}, line ${e.line}`;
      if (isSignatureLabel(e.label)) {
        sentences.push(`"${e.quote}" (${place}) — the page prints this name on the signature line.`);
      } else if (e.label === "Between … and …") {
        sentences.push(`The page prints this as one clause: "${e.quote}" (${place}).`);
      } else {
        sentences.push(`The page prints a name against its "${e.label}" field: "${e.quote}" (${place}).`);
      }
    }
    for (const g of scan.gaps) {
      const place = `${scan.place}, line ${g.line}`;
      if (isSignatureLabel(g.label)) {
        sentences.push(`A signature line has no name printed after it ("${g.quote}", ${place}).`);
      } else {
        sentences.push(`The page prints its "${g.label}" field but no name after it ("${g.quote}", ${place}).`);
      }
    }
    if (scan.counts.truncated) {
      sentences.push(`The page has more labelled fields than I list here; I kept the first ${PARTY_ENTRY_MAX} in page order.`);
    }
  }
  sentences.push(PARTY_BOUNDARY);

  return { title, sentences, text: `${title}\n${sentences.map((s, i) => `${i + 1}. ${s}`).join("\n")}` };
}

export type PartyReadResult =
  | { ok: true; parties: PaperParties }
  | { ok: false; status: number; code: string; error: string };

/**
 * The only body read on this path: one owner-scoped SELECT. No row is written,
 * so calling it twice leaves the account byte-identical. A page with no field
 * label at all is a 200 no_parties — never an empty all-clear.
 */
export async function readPaperParties(
  sql: Sql,
  userId: string,
  paperId: string,
): Promise<PartyReadResult> {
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
  const scan = scanPaperParties(row.place, row.body);
  if (scan.prose === "unreadable") {
    return {
      ok: false,
      status: 200,
      code: "no_text",
      error: "There are no readable words on that paper for me to read a name from.",
    };
  }
  if (!scan.entries.length && !scan.gaps.length) {
    return {
      ok: false,
      status: 200,
      code: "no_parties",
      error:
        "This only lists names and roles the page prints next to a field label; I found no such labelled field on this page, so there is nothing to list.",
    };
  }
  return {
    ok: true,
    parties: {
      paperId,
      jobId: row.job_id ?? null,
      filename: row.filename,
      place: scan.place,
      entries: scan.entries,
      gaps: scan.gaps,
      counts: scan.counts,
      note: partiesNote(scan),
      boundary: PARTY_BOUNDARY,
    },
  };
}

/**
 * The tool (toolRegistry gate "paper"), so "who's named on this page?" can be
 * asked aloud. No parameters on purpose: the page is the newest on THIS job, on
 * this account (newestPaperId), so nothing the model writes can aim the read at
 * another page or another owner.
 */
export const CHECK_PAPER_PARTIES_TOOL = {
  type: "function",
  function: {
    name: "check_paper_parties",
    description:
      "List the names and roles the paper in this job prints next to field labels: From, To, Bill to, Client, " +
      "Prepared for, attention/FAO, Between clauses and signature blocks. Each entry quotes the stored line verbatim " +
      "with its place and line, and a labelled line with no name after it comes back as a gap, never as a name. " +
      "It only reports what the page prints; it does not decide who is bound or who may sign, and gives no legal " +
      "opinion. Never state a name this tool did not return.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
} as const;

/**
 * Did the owner ask, in words, whose names the page prints? Only this opens a
 * tool surface on an otherwise plain chat turn (a non-empty tool list turns
 * streaming off), and only when a paper is on the job does the tool appear.
 *
 * Narrow on purpose, like asksForPaperCards / asksForPaperChanges / asksForPaperDates:
 *   - it must carry a PARTY sense ("who's named", "the parties", "who signed it",
 *     "who is it from/to", "Bill to", "prepared for", "addressed to whom"), not
 *     the bare words from/to/name/sign;
 *   - a question ABOUT the product, an edit request and a request to sign are
 *     not asks;
 *   - a clock question stays with check_paper_dates (server.ts gives dates
 *     precedence when both would match).
 */
export function asksForPaperParties(message: string): boolean {
  const m = String(message || "").trim();
  if (!m) return false;
  // A question about how the product works, or where a control lives, is not a read.
  if (/\b(?:how (?:do|can|should|would) i|what'?s the best way|which (?:tool|button|page))\b/i.test(m)) return false;
  // "change the client name", "add Dana as a party" — an edit, not a read.
  if (
    /\b(?:add|change|edit|update|move|set|remove|delete|rewrite|insert|replace)\b[^.!?]*\b(?:party|parties|name|names|label|field|from|to|signature|signatory)\b/i.test(m)
  ) {
    return false;
  }
  // "can you sign this" is a request to act, not a question about who is named.
  if (/\b(?:can|could|would|will)\s+you\s+(?:please\s+)?sign\b/i.test(m)) return false;
  // "from this invoice, what's the total" is a quote question, not a parties one.
  if (/\b(?:total|amount|balance|how\s+much|price|cost)\b/i.test(m) && !/\bwho\b/i.test(m)) return false;

  // Exact party-sense phrases: these need no page word.
  if (/\bwho(?:'s| is| are| was| were)?\s+named\b/i.test(m)) return true;
  if (/\bwho\s+(?:signed|signs)\b/i.test(m)) return true;
  if (/\bwho(?:'s| is)\s+(?:it|this|that|the\s+\w+)\s+(?:from|to)\b/i.test(m)) return true;
  if (/\bwho(?:'s| is)\s+(?:it\s+)?between\b/i.test(m)) return true;
  if (/\bwho(?:'s| is| are)\s+(?:the\s+)?(?:parties|client|customer|supplier|contractor|sender|recipient)\b/i.test(m)) return true;
  if (/\b(?:bill|invoice|deliver(?:ed)?)\s+to\b/i.test(m)) return true;
  if (/\bprepared\s+for\b/i.test(m)) return true;
  if (/\b(?:for\s+the\s+attention\s+of|attention\s+of|fao|attn)\b/i.test(m) && pageRef(m)) return true;
  if (/\b(?:addressed|addressee)\b/i.test(m)) return true;
  if (/\bfrom\s+whom\b|\bto\s+whom\b/i.test(m)) return true;
  // "which names are on the invoice", "what names are on this document".
  if (/\b(?:which|what|whose)\s+(?:names?|people|persons?)\b/i.test(m)) return true;

  // Otherwise a party word AND a page reference — never a bare "name"/"from"/"to".
  return partyWord(m) && pageRef(m);
}

function pageRef(m: string): boolean {
  return /\b(?:this|it|that|page|paper|quote|contract|letter|invoice|document|agreement|form)\b/i.test(m);
}

function partyWord(m: string): boolean {
  return /\b(?:party|parties|signatory|signatories|named|addressed|addressee)\b/i.test(m);
}
