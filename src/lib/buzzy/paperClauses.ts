/**
 * CR-23 — clause quoting. What the page itself says, picked by the server.
 *
 * The inbound check (CR-21) quotes only the five lines the owner confirmed. That
 * is honest but thin: it cannot show a one-sided letter ("From: Acme" and no
 * "To:") or give a total its surrounding line. This module opens the stored body
 * ONCE, read-only, and returns exact spans from it for four questions:
 *
 *   1. from / to   — addressing lines (who the page is between);
 *   2. terms       — the payment-terms line (Net 30, payable by, due within);
 *   3. asked       — the label line naming the service or goods;
 *   4. total       — the line carrying the total, so a number has its context.
 *
 * The one rule that keeps a quote honest: **the server picks the span; the model
 * never supplies one.** A probe is a fixed regex over cleaned stored lines, and a
 * quote is the stored line verbatim (at most 240 chars, cut at a word boundary).
 * Nothing is paraphrased, case-folded or re-spaced, and a quote NEVER becomes a
 * confirmed fact. A probe that finds nothing is named as a missing clause only on
 * a complete page; if paper.ts stored a page gap, the missing/one-sided findings
 * are suppressed entirely — the clause may be on a page we do not have.
 *
 * The body is read in exactly one place on the check path (readPaperClauses),
 * scoped to the owner, and never enters list routes, tool payloads, analytics or
 * logs. `no_confirmed_fact` never reaches this module: inboundCheck returns before
 * it calls in. review.ts is neither imported nor changed — this module issues no
 * arithmetic verdict.
 */

import type { Sql } from "@/lib/db";
import { isInstruction, unpackBody } from "./paper";

/** A quote is one stored line, capped here. */
export const CLAUSE_QUOTE_MAX = 240;
/** The whole check reply, after at most three clause sentences are appended. */
export const CLAUSE_REPLY_MAX = 1600;
export const CLAUSE_MAX = 6;
export const CLAUSE_FINDING_MAX = 4;

export type ClauseProbeName = "from" | "to" | "terms" | "asked" | "total";

/**
 * One probe. `re` is anchored where the family is anchored in paper.ts; the
 * capture in group 1 is the named party for from/to. `generic` refuses a
 * salutation that names nobody. `never` refuses a line outright (a subtotal is
 * not a total). `money` requires an amount on the line, so a total quote always
 * carries the number it is about.
 */
export interface ClauseProbeSpec {
  name: ClauseProbeName;
  re: RegExp;
  generic?: RegExp;
  never?: RegExp;
  money?: boolean;
}

/**
 * The four probe families, as a table the test pins. Probe 1 is two rows — from
 * and to — so every quote says which side it is and a one-sided finding can
 * attach the right line; the other three families are one row each. paper.ts's
 * FROM_RE / TO_RE / ASK_RE / amountRank stay private there (the CR-23 paper.ts
 * diff is two keywords); the family shapes are mirrored here on purpose.
 */
export const CLAUSE_PROBES: readonly ClauseProbeSpec[] = Object.freeze([
  {
    // paper.ts FROM_RE, unchanged.
    name: "from",
    re: /^(?:from|vendor|supplier|issued by|billed from|seller)\s*[:-]\s*(.+)$/i,
  },
  {
    // paper.ts TO_RE, plus "Dear <party>". A bare "Dear Sir or Madam" names no
    // party, so it is not an addressing line for this check.
    name: "to",
    re: /^(?:to|bill to|billed to|sold to|customer|client)\s*[:-]\s*(.+)$|^dear\s+(.+)$/i,
    generic:
      /^(?:sir|madam|sir\s+or\s+madam|sir\s*\/\s*madam|madam\s+or\s+sir|whom\s+it\s+may\s+concern|valued\s+customer|customer|all|team|everyone)\s*[,:;.!]*$/i,
  },
  {
    // paper.ts dueLine, plus "Net 30" and "due within".
    name: "terms",
    re: /\bdue date\b|\bpayment due\b|\bpay by\b|\bpayable by\b|^due\b|\bnet\s+\d+\b|\bdue\s+within\b/i,
  },
  {
    // paper.ts ASK_RE, unchanged: a label line, never a guessed sentence.
    name: "asked",
    re: /^(?:for|description|re|subject|regarding|services|work)\s*[:-]\s*(.+)$/i,
  },
  {
    // paper.ts amountRank's top two ranks. A subtotal is never a total, and no
    // arithmetic is performed — the line is quoted, not added.
    name: "total",
    re: /\b(?:amount|balance)\s+due\b|\bgrand\s+total\b|\btotal\b|\bamount\b/i,
    never: /\bsubtotal\b/i,
    money: true,
  },
]);

/** Same shape as paper.ts's MONEY, without the /g flag (this only tests). */
const MONEY_RE = /\$\s?\d{1,3}(?:,\d{3})*(?:\.\d{2})?|\b\d{1,3}(?:,\d{3})*\.\d{2}\b/;

/** amountRank, mirrored for picking the best total line (0 = not a total). */
function totalRank(line: string): number {
  const l = line.toLowerCase();
  if (/(amount|balance|total)\s+due|\bdue\s+now\b/.test(l)) return 3;
  if (/grand\s+total|\btotal\b/.test(l) && !/subtotal/.test(l)) return 2;
  if (/\bamount\b/.test(l) && !/subtotal/.test(l)) return 2;
  if (/subtotal|\btax\b|shipping|discount/.test(l)) return 0;
  return 1;
}

/**
 * Does this cleaned line answer this probe? Exported so the table test drives the
 * same path production does, rather than re-implementing it beside the test.
 */
export function probeMatches(spec: ClauseProbeSpec, line: string): boolean {
  if (spec.never && spec.never.test(line)) return false;
  if (spec.money && !MONEY_RE.test(line)) return false;
  const m = line.match(spec.re);
  if (!m) return false;
  // The named party is whichever group carried it (TO_RE group 1, "Dear" group 2).
  const named = String(m[1] ?? m[2] ?? "").trim();
  if (spec.generic && spec.generic.test(named)) return false;
  return true;
}

export interface ClauseQuote {
  /** Stable for the same body: q1..q6 in page order. */
  id: string;
  probe: ClauseProbeName;
  /** The stored line, verbatim, capped at 240 characters at a word boundary. */
  text: string;
  /** "<paper.place>, line N" — e.g. "page 1 of the letter you pasted, line 12". */
  place: string;
  /** 1-based line number in the pasted text (blank/instruction lines still count). */
  line: number;
  /**
   * Offset of `text` in the PAGE text (what /api/buzzy/papers publishes as
   * `paper.text`), so a UI can highlight the quote in the document on screen.
   * This is NOT an offset into the cleaned scan text: cleaned lines drop their
   * outer whitespace, so the two differ by exactly the trimmed characters (the
   * 4–5 character drift the signed-in paper QA measured against the letter).
   */
  offset: number;
  /** True only when the 240-character cap cut the line. */
  truncated: boolean;
}

export interface ClauseFinding {
  kind: "one_sided" | "missing";
  probe: "from" | "to" | "terms";
  sentence: string;
  /** Quotes attached to the finding (`one_sided` carries its line; `missing` none). */
  quoteIds: string[];
}

export interface ClauseScan {
  /** The paper's stored place, so a sentence about the whole page can cite it. */
  place: string;
  clauses: ClauseQuote[];
  clauseFindings: ClauseFinding[];
  prose: "read" | "unreadable";
  /** Lines dropped because they told BeeZilla what to do. */
  ignoredLines: number;
}

export interface CleanLine {
  /** 1-based line number in the pasted text. */
  line: number;
  /** Offset of this line's first visible character in the PAGE text. */
  offset: number;
  /** The stored line, control bytes stripped and outer whitespace removed. */
  text: string;
}

export interface CleanText {
  /** The quotable body: kept lines joined with "\n" (scan coordinates). */
  text: string;
  /** The page as pasted (CRLF → LF), which is what `paper.text` publishes. */
  page: string;
  lines: CleanLine[];
  ignoredLines: number;
}

/**
 * The body, made quotable without changing what it says:
 *   - CRLF → LF;
 *   - control bytes become spaces (tabs and stray \r included);
 *   - blank lines are dropped;
 *   - a line that instructs BeeZilla is dropped by the SAME isInstruction()
 *     paper.ts uses (exported for this; not copied) and counted.
 * Internal spacing and case are left alone: a quote is the page's words.
 */
export function cleanPaperText(raw: string): CleanText {
  // One normalisation, used TWICE: `page` is what the paper publishes for display,
  // and every line's offset is an index into it. Offsets used to be indexes into
  // the cleaned/joined text, which dropped each line's outer whitespace — so the
  // index drifted early by exactly the trimmed characters and no highlight could
  // land on the letter the owner was reading.
  const page = String(raw ?? "").replace(/\r\n/g, "\n");
  const rawLines = page.split("\n");
  const lines: CleanLine[] = [];
  const kept: string[] = [];
  let ignoredLines = 0;
  let lineStart = 0;
  rawLines.forEach((rawLine, i) => {
    const start = lineStart;
    lineStart += rawLine.length + 1; // + the "\n" that follows this line
    // eslint-disable-next-line no-control-regex -- deliberate: matches control bytes so they can be stripped
    const sanitized = rawLine.replace(/[\u0000-\u001f\u007f]/g, " ");
    const text = sanitized.replace(/^[ \t]+|[ \t]+$/g, "");
    if (!text.trim()) return;
    if (isInstruction(text)) {
      ignoredLines += 1;
      return;
    }
    // Control-byte replacement is length-preserving, so the leading run measured
    // on `sanitized` is the same run in the page text.
    const lead = /^[ \t]*/.exec(sanitized)?.[0].length ?? 0;
    lines.push({ line: i + 1, offset: start + lead, text });
    kept.push(text);
  });
  return { text: kept.join("\n"), page, lines, ignoredLines };
}

/** Cut at 240 characters, preferring a word boundary. Never adds an ellipsis. */
function quoteText(line: string): { text: string; truncated: boolean } {
  if (line.length <= CLAUSE_QUOTE_MAX) return { text: line, truncated: false };
  const head = line.slice(0, CLAUSE_QUOTE_MAX);
  const at = head.lastIndexOf(" ");
  const text = (at >= CLAUSE_QUOTE_MAX - 80 ? head.slice(0, at) : head).replace(/[ \t]+$/, "");
  return { text, truncated: true };
}

/** paper.ts's stored page-gap sentence, matched from meta only (never re-scanned). */
const STORED_PAGE_GAP = /^This file says it is page \d+ of \d+\. The other pages were not included\.$/;

interface Hit {
  spec: ClauseProbeSpec;
  index: number;
  rank: number;
}

/** First hit per probe; for the total probe, the highest-ranked line wins. */
function pickHits(lines: CleanLine[], used: Set<number>): Hit[] {
  const hits: Hit[] = [];
  for (const spec of CLAUSE_PROBES) {
    let best: Hit | null = null;
    for (let i = 0; i < lines.length; i++) {
      if (used.has(i)) continue;
      const line = lines[i].text;
      if (!probeMatches(spec, line)) continue;
      const rank = spec.name === "total" ? totalRank(line) : 0;
      if (!best || rank > best.rank) best = { spec, index: i, rank };
      if (spec.name !== "total") break; // first line wins for every other probe
    }
    if (!best) continue;
    hits.push(best);
    used.add(best.index);
  }
  return hits;
}

/**
 * The pure scan. `place` is the paper's stored place; the body is the stored
 * buzzy_papers.body (meta line and all). No SQL, no clock, no randomness.
 */
export function scanPaperClauses(place: string, body: string): ClauseScan {
  const meta = unpackBody(String(body ?? ""));
  const clean = cleanPaperText(meta.text);
  const base = String(place ?? "").trim() || "this paper";

  if (!clean.text.trim()) {
    return { place: base, clauses: [], clauseFindings: [], prose: "unreadable", ignoredLines: clean.ignoredLines };
  }

  // Bounds 1: a stored page gap suppresses missing/one-sided findings. Do not
  // scan the body or paper.place for "page 1 of 3" — a complete paste may carry
  // that footer and still be complete. Quotes are still returned.
  const pageGap = meta.gaps.some((g) => STORED_PAGE_GAP.test(String(g ?? "").trim()));

  const hits = pickHits(clean.lines, new Set<number>()).slice(0, CLAUSE_MAX);
  hits.sort((a, b) => clean.lines[a.index].offset - clean.lines[b.index].offset);

  const clauses: ClauseQuote[] = hits.map((hit, i) => {
    const src = clean.lines[hit.index];
    const cut = quoteText(src.text);
    return {
      id: `q${i + 1}`,
      probe: hit.spec.name,
      text: cut.text,
      place: `${base}, line ${src.line}`,
      line: src.line,
      offset: src.offset,
      truncated: cut.truncated,
    };
  });

  const byProbe = new Map<ClauseProbeName, ClauseQuote>();
  for (const q of clauses) if (!byProbe.has(q.probe)) byProbe.set(q.probe, q);

  const findings: ClauseFinding[] = [];
  const from = byProbe.get("from");
  const to = byProbe.get("to");
  if (from && !to) {
    findings.push({
      kind: "one_sided",
      probe: "from",
      sentence: "This page names who it is from but never who it is to.",
      quoteIds: [from.id],
    });
  } else if (to && !from) {
    findings.push({
      kind: "one_sided",
      probe: "to",
      sentence: "This page names who it is to but never who it is from.",
      quoteIds: [to.id],
    });
  }
  if (!byProbe.get("terms")) {
    findings.push({
      kind: "missing",
      probe: "terms",
      sentence: "I found no payment-terms line I can quote on this paper.",
      quoteIds: [],
    });
  }

  return {
    place: base,
    clauses,
    clauseFindings: pageGap ? [] : findings.slice(0, CLAUSE_FINDING_MAX),
    prose: "read",
    ignoredLines: clean.ignoredLines,
  };
}

/**
 * Up to three sentences the reply may append, each quote carrying its place.
 * Findings lead (a one-sided page is the thing to say), then terms, then the ask
 * and total together. A page-gap suppression leaves the quotes and drops the
 * finding, so the sentence says what the page shows, never what it lacks.
 */
export function clauseReplySentences(scan: ClauseScan): string[] {
  const byProbe = new Map<ClauseProbeName, ClauseQuote>();
  for (const q of scan.clauses) if (!byProbe.has(q.probe)) byProbe.set(q.probe, q);
  const finding = (probe: ClauseFinding["probe"]) => scan.clauseFindings.find((f) => f.probe === probe);

  const out: string[] = [];
  const from = byProbe.get("from");
  const to = byProbe.get("to");
  const fromF = finding("from");
  const toF = finding("to");
  if (fromF && from) {
    out.push(`This page names who it is from but never who it is to; the line reads "${from.text}" (${from.place}).`);
  } else if (toF && to) {
    out.push(`This page names who it is to but never who it is from; the line reads "${to.text}" (${to.place}).`);
  } else if (from && to) {
    out.push(`The page's addressing lines read "${from.text}" (${from.place}) and "${to.text}" (${to.place}).`);
  } else if (from) {
    out.push(`The page's addressing line reads "${from.text}" (${from.place}).`);
  } else if (to) {
    out.push(`The page's addressing line reads "${to.text}" (${to.place}).`);
  }

  const termsF = finding("terms");
  const terms = byProbe.get("terms");
  if (termsF) {
    const at = scan.place ? ` (${scan.place})` : "";
    out.push(`${termsF.sentence.replace(/\.$/, "")}${at}.`);
  } else if (terms) {
    out.push(`The payment-terms line reads "${terms.text}" (${terms.place}).`);
  }

  const asked = byProbe.get("asked");
  const total = byProbe.get("total");
  if (asked && total) {
    out.push(`The page asks for "${asked.text}" (${asked.place}); its total line reads "${total.text}" (${total.place}).`);
  } else if (asked) {
    out.push(`The page names what is asked: "${asked.text}" (${asked.place}).`);
  } else if (total) {
    out.push(`The total line reads "${total.text}" (${total.place}).`);
  }

  return out.slice(0, 3);
}

export type ClauseReadResult =
  | { ok: true; scan: ClauseScan }
  | { ok: false; status: number; code: string; error: string };

/**
 * The only body read on the check path: one owner-scoped SELECT. inboundCheck
 * calls this only after it has at least one confirmed row, so a 404 and a
 * no_confirmed_fact answer never open the body at all.
 */
export async function readPaperClauses(sql: Sql, userId: string, paperId: string): Promise<ClauseReadResult> {
  if (!/^pp_[a-z0-9]{8,32}$/.test(paperId)) {
    return { ok: false, status: 404, code: "not_found", error: "That paper isn't on your account." };
  }
  const rows = await sql.query<{ place: string; body: string }>(
    `SELECT place, body
       FROM buzzy_papers
      WHERE id = $1 AND user_id = $2
      LIMIT 1`,
    [paperId, userId],
  );
  if (!rows.length) {
    return { ok: false, status: 404, code: "not_found", error: "That paper isn't on your account." };
  }
  return { ok: true, scan: scanPaperClauses(rows[0].place, rows[0].body) };
}
