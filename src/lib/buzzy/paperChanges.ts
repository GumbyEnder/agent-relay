/**
 * CR-26 — the revision check. What changed between two versions of the same page.
 *
 * The person pastes or drops a second version of a page they already read (the
 * contractor's revised quote, the re-issued invoice). CR-23/CR-25 read ONE page;
 * nothing in the product compared two stored versions, so the change that matters
 * — a refund term gone, a deposit 10% → 30%, "on completion" replacing a date —
 * was invisible unless the person re-read a page they already believed they knew.
 *
 * This module opens BOTH stored bodies ONCE, read-only, and returns the sentences
 * that differ. The unit is the sentence, not the line: a PDF re-wrap changes where
 * the lines break but not the words, so comparing lines would report a whole page
 * as changed. Matching is exact after whitespace is collapsed — no fuzzy match,
 * no stemming, no model call anywhere in this path. A reworded sentence is one
 * removal plus one addition, which is what the page actually shows.
 *
 * The rule CR-23/CR-25 live by still holds: **the server picks the span; the model
 * never supplies one.** A quote is the stored sentence verbatim — an exact
 * `page.slice` at its reported offset, at most 240 characters, cut at a word
 * boundary. The `why` after a material change is one fixed sentence per class,
 * written here, never model-written.
 *
 * What this deliberately does NOT do, so the note cannot overclaim:
 *   - no verdict: never cheaper / better / worse / safe / fair, in the note or in
 *     a finding;
 *   - no arithmetic: it quotes numbers, it never totals, compares or converts them;
 *   - no rewrite: neither version is redrafted, saved, or re-issued;
 *   - no contact: it writes nothing and sends nothing. The read path has no
 *     INSERT, UPDATE or DELETE, so two GETs leave the account byte-identical.
 */

import type { Sql } from "@/lib/db";
import { unpackBody } from "./paper";
import { cleanPaperText, type CleanText } from "./paperClauses";

/** A quote is one stored sentence, capped like CR-23/CR-25. */
export const CHANGE_QUOTE_MAX = 240;
/** At most this many changes in one note; a full rewrite is not a list to act on. */
export const CHANGE_MAX = 12;

/**
 * Said at the end of every note. The comparison unit is the sentence, so the
 * sentence says so — "line-by-line" would describe a different (and wrong) job.
 */
export const CHANGES_BOUNDARY =
  "This is a sentence-by-sentence comparison of two versions of the same page, not advice.";

export type ChangeClass = "money" | "percent" | "date" | "payment" | "scope";

/**
 * One fixed sentence per class, so a note can say why a change is material
 * without the model writing a judgement. The order is also the classification
 * precedence: an amount beats a percentage, a payment word beats the date that
 * sits beside it, so "30% deposit, due 14 December" reads as percent, not date.
 */
export const CHANGE_CLASSES: ReadonlyArray<{ klass: ChangeClass; re: RegExp; why: string }> =
  Object.freeze([
    {
      klass: "money",
      // A currency-marked amount, a thousands-separated number, or a 2-decimal
      // amount. A bare "30" is not money; "30%" is a percentage.
      re: /(?:[$£€]\s?\d|\b(?:USD|EUR|GBP|AUD|CAD|NZD)\s?\d|\b\d{1,3}(?:,\d{3})+(?:\.\d{2})?\b|\b\d+\.\d{2}\b)/i,
      why: "This line carries an amount — check the new number is the one you agreed.",
    },
    {
      klass: "percent",
      re: /\b\d{1,3}(?:\.\d+)?\s?(?:%|per\s?cent\b|percent\b)/i,
      why: "This line carries a percentage — check the share is still the one you agreed.",
    },
    {
      klass: "payment",
      re: /\b(?:deposit|payments?|payable|paid|prepaid|invoice|refund(?:able)?|retainer|instal?l?ments?|advance|net\s+\d+|due|on\s+completion|upon\s+completion|up\s?front|on\s+signing|balance)\b/i,
      why: "This line is about payment — check when and how you pay is still what you agreed.",
    },
    {
      klass: "date",
      // Calendar dates, ISO dates, d/m/y, and day-count deadlines. Not every
      // number: "within 7 days" is a date, "12 panels" is scope.
      re: /\b(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?\s+\d{1,2},?\s+\d{4}\b|\b\d{1,2}\s+(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\.?,?\s+\d{4}\b|\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b|\b(?:within|in|after|before)\s+\d+\s+(?:working\s+)?(?:days?|weeks?|months?)\b|\b\d+\s+(?:working\s+)?days?\s+(?:of|from|after)\b/i,
      why: "This line carries a date or a deadline — check the timing is still what you agreed.",
    },
    {
      klass: "scope",
      re: /\b(?:include[sd]?|including|exclude[sd]?|excluding|not\s+included|suppl(?:y|ies|ied)|instal?l(?:s|ed|ation|ations)?|replace[sd]?|replacement|repairs?|labour|labor|materials?|scope|workmanship|warrant(?:y|ies)|guarantee[sd]?|panels?|posts?|units?|quantity|square\s+met(?:er|re)s?|site|access|hours?)\b/i,
      why: "This line is about what the work covers — check the job still includes what you agreed.",
    },
  ]);

/** The class a sentence falls in (first match wins), or null when it is not material. */
export function classOf(sentence: string): ChangeClass | null {
  for (const c of CHANGE_CLASSES) if (c.re.test(sentence)) return c.klass;
  return null;
}

/** The fixed explanation for a class. Null for a non-material sentence. */
export function whyFor(klass: ChangeClass | null): string | null {
  if (!klass) return null;
  return CHANGE_CLASSES.find((c) => c.klass === klass)?.why ?? null;
}

interface Sentence {
  /** The stored sentence, verbatim: an exact page.slice at `offset`. */
  text: string;
  /** Whitespace-collapsed text, the exact match key. Never lower-cased. */
  key: string;
  /** Offset of the first character in the PAGE text (/api/buzzy/papers paper.text). */
  offset: number;
  /** 1-based line number in the pasted text. */
  line: number;
}

/**
 * The page as a stream of sentences with exact page offsets.
 *
 * The flow is built from cleanPaperText's KEPT lines (so an instruction line is
 * never compared or quoted), with one normalised space between them. Sentence
 * boundaries are punctuation-only — a boundary that depended on line length
 * would move when a PDF re-wraps, which is the whole reason the unit is the
 * sentence. `at[n]` maps a normalised index to its index in the page text, so
 * every span the caller sees is `page.slice(offset, offset + text.length)`.
 */
export function sentencesOf(clean: CleanText): Sentence[] {
  const page = clean.page;
  const { norm, at } = flowWithMap(clean);
  const lineStarts: number[] = [0];
  for (let i = 0; i < page.length; i++) if (page[i] === "\n") lineStarts.push(i + 1);
  const lineAt = (offset: number): number => {
    let lo = 0;
    let hi = lineStarts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (lineStarts[mid] <= offset) lo = mid;
      else hi = mid - 1;
    }
    return lo + 1;
  };

  const out: Sentence[] = [];
  for (const [start, end] of sentenceSpans(norm)) {
    const text = page.slice(at[start], at[end - 1] + 1);
    out.push({ text, key: norm.slice(start, end), offset: at[start], line: lineAt(at[start]) });
  }
  return out;
}

/** A hard boundary marker: a bullet or numbered item starts a new thought. */
const BREAK = "\u0001";
/** A bullet or numbered line start (survives re-wrap; a wrapped line never starts with one). */
const BULLET = /^(?:[-*\u2022\u00b7\u2013\u2014]|\(?\d{1,2}[.)])\s+/;
/** "Total:" / "Bill to:" — a label that starts its own sentence after a page heading. */
const LABEL = /(?:^| )((?:[A-Z][A-Za-z]{1,15})(?: [A-Z][A-Za-z]{1,15}){0,2}):/g;

/** Collapse whitespace runs to one space while remembering where each char came from. */
function flowWithMap(clean: CleanText): { norm: string; at: number[] } {
  let norm = "";
  const at: number[] = [];
  let space = false;
  const pushSpace = (pageIndex: number) => {
    if (space) return;
    norm += " ";
    at.push(pageIndex);
    space = true;
  };
  for (const ln of clean.lines) {
    if (norm.length) {
      if (BULLET.test(ln.text)) {
        norm += BREAK;
        at.push(ln.offset);
        space = false;
      } else {
        pushSpace(ln.offset);
      }
    }
    for (let i = 0; i < ln.text.length; i++) {
      const ch = ln.text[i];
      if (ch === "\n" || ch === "\r" || ch === "\t" || ch === " ") {
        pushSpace(ln.offset + i);
        continue;
      }
      space = false;
      norm += ch;
      at.push(ln.offset + i);
    }
  }
  return { norm, at };
}

/**
 * [start, end) spans of normalised text, trimmed of outer spaces.
 *
 * Boundaries are the things a PDF re-wrap cannot move: terminal punctuation, a
 * bullet or numbered item, and a label such as "Total:". NOT line ends — a
 * wrapped sentence must compare equal to the same sentence unwrapped.
 */
function sentenceSpans(norm: string): Array<[number, number]> {
  const cuts = new Set<number>([0, norm.length]);
  for (let i = 0; i < norm.length; i++) {
    const ch = norm[i];
    if (ch === BREAK) {
      cuts.add(i);
      cuts.add(i + 1);
      continue;
    }
    if (ch !== "." && ch !== "!" && ch !== "?") continue;
    let j = i + 1;
    // A closing quote or bracket belongs to the sentence it closes.
    while (j < norm.length && /["'\u201d\u2019)\]]/.test(norm[j])) j++;
    if (j < norm.length && norm[j] !== " ") continue; // a decimal "4.80" is not a boundary
    cuts.add(j);
    i = j - 1;
  }
  for (const m of norm.matchAll(LABEL)) {
    const at = (m.index ?? 0) + (m[0].startsWith(" ") ? 1 : 0);
    if (at > 0) cuts.add(at);
  }

  const points = [...cuts].sort((a, b) => a - b);
  const spans: Array<[number, number]> = [];
  for (let k = 0; k + 1 < points.length; k++) {
    let s = points[k];
    let e = points[k + 1];
    while (s < e && (norm[s] === " " || norm[s] === BREAK)) s++;
    while (e > s && (norm[e - 1] === " " || norm[e - 1] === BREAK)) e--;
    if (e > s) spans.push([s, e]);
  }
  return spans;
}

export type ChangeSide = "removed" | "added";

export interface SentenceChange {
  /** Stable for the same pair: c1..c12 in note order. */
  id: string;
  /** removed = only in the earlier version; added = only in the newer one. */
  side: ChangeSide;
  /** The material class of this sentence, or null when none of the five matched. */
  klass: ChangeClass | null;
  /** True when klass is set; material changes are listed first. */
  material: boolean;
  /** The stored sentence, verbatim, capped at 240 characters at a word boundary. */
  text: string;
  /** "<place>, line N" for the version the sentence came from. */
  place: string;
  line: number;
  /** Offset into THAT version's page text, so a UI can highlight the sentence. */
  offset: number;
  truncated: boolean;
  /** The fixed class sentence (material only), never model-written. */
  why: string | null;
}

export interface PaperVersionRef {
  paperId: string;
  filename: string;
  place: string;
  createdAt: string;
  sentences: number;
}

export interface ChangeCounts {
  removed: number;
  added: number;
  material: number;
  total: number;
  shown: number;
}

export interface ChangeNote {
  title: string;
  sentences: string[];
  text: string;
}

export interface PaperChanges {
  paperId: string;
  jobId: string;
  filename: string;
  current: PaperVersionRef;
  previous: PaperVersionRef;
  changes: SentenceChange[];
  counts: ChangeCounts;
  /** Lines dropped because they told BeeZilla what to do, per version. */
  ignoredLines: { current: number; previous: number };
  note: ChangeNote;
  boundary: string;
}

/** Cut at 240 characters, preferring a word boundary. Never adds an ellipsis. */
function quoteText(sentence: string): { text: string; truncated: boolean } {
  if (sentence.length <= CHANGE_QUOTE_MAX) return { text: sentence, truncated: false };
  const head = sentence.slice(0, CHANGE_QUOTE_MAX);
  const at = head.lastIndexOf(" ");
  const text = (at >= CHANGE_QUOTE_MAX - 80 ? head.slice(0, at) : head).replace(/[ \t]+$/, "");
  return { text, truncated: true };
}

/**
 * The change sequence: an LCS over exact sentence keys. Every op that is not a
 * match is a removal or an addition, emitted in reading order, so a reworded
 * sentence reads as its removal followed by its replacement.
 */
function changeOps(a: Sentence[], b: Sentence[]): Array<{ side: ChangeSide; index: number }> {
  const n = a.length;
  const m = b.length;
  const out: Array<{ side: ChangeSide; index: number }> = [];
  if (n * m > 4_000_000) {
    // Bounded memory for a pathological page: still exact, just not interleaved.
    for (let i = 0; i < n; i++) out.push({ side: "removed", index: i });
    for (let j = 0; j < m; j++) out.push({ side: "added", index: j });
    return out;
  }
  const w = m + 1;
  const dp = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * w + j] =
        a[i].key === b[j].key
          ? dp[(i + 1) * w + (j + 1)] + 1
          : Math.max(dp[(i + 1) * w + j], dp[i * w + (j + 1)]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i].key === b[j].key) {
      i++;
      j++;
    } else if (dp[(i + 1) * w + j] >= dp[i * w + (j + 1)]) {
      out.push({ side: "removed", index: i });
      i++;
    } else {
      out.push({ side: "added", index: j });
      j++;
    }
  }
  while (i < n) out.push({ side: "removed", index: i++ });
  while (j < m) out.push({ side: "added", index: j++ });
  return out;
}

/**
 * The pure comparison. `previous` and `current` are the stored bodies and the
 * label each page is quoted with; nothing here touches SQL, the clock or a model.
 */
export function comparePaperText(
  previous: { place: string; body: string },
  current: { place: string; body: string },
): { changes: SentenceChange[]; counts: ChangeCounts; previousSentences: number; currentSentences: number; ignoredPrevious: number; ignoredCurrent: number } {
  const prevClean = cleanPaperText(unpackBody(String(previous.body ?? "")).text);
  const curClean = cleanPaperText(unpackBody(String(current.body ?? "")).text);
  const prevBase = String(previous.place ?? "").trim() || "the earlier version";
  const curBase = String(current.place ?? "").trim() || "the newer version";

  const prevSentences = sentencesOf(prevClean);
  const curSentences = sentencesOf(curClean);

  const ops = changeOps(prevSentences, curSentences).map((op) => {
    const src = op.side === "removed" ? prevSentences[op.index] : curSentences[op.index];
    const base = op.side === "removed" ? prevBase : curBase;
    const cut = quoteText(src.text);
    const klass = classOf(src.key);
    return {
      id: "",
      side: op.side,
      klass,
      material: klass !== null,
      text: cut.text,
      place: `${base}, line ${src.line}`,
      line: src.line,
      offset: src.offset,
      truncated: cut.truncated,
      why: whyFor(klass),
    } satisfies SentenceChange;
  });

  const removed = ops.filter((c) => c.side === "removed").length;
  const added = ops.filter((c) => c.side === "added").length;
  const material = ops.filter((c) => c.material).length;

  // Material changes first; within each group, the reading order the diff found.
  // Array.prototype.sort is stable, so equal material flags keep their order.
  const ordered = ops.slice().sort((x, y) => Number(y.material) - Number(x.material));
  const changes: SentenceChange[] = ordered.slice(0, CHANGE_MAX).map((row, i) => ({ ...row, id: `c${i + 1}` }));

  return {
    changes,
    counts: { removed, added, material, total: removed + added, shown: changes.length },
    previousSentences: prevSentences.length,
    currentSentences: curSentences.length,
    ignoredPrevious: prevClean.ignoredLines,
    ignoredCurrent: curClean.ignoredLines,
  };
}

/** The note's rendering of a quote: same words, re-wrapped for reading aloud. */
function spoken(text: string): string {
  return text.replace(/\s+/g, " ");
}

/**
 * What the person gets: how many sentences were in each version, each changed
 * sentence quoted with its side and place, one fixed why for material changes,
 * then the product's own boundary sentence. No verdict is written here.
 */
export function changesNote(input: {
  previousLabel: string;
  currentLabel: string;
  previousSentences: number;
  currentSentences: number;
  changes: SentenceChange[];
  counts: ChangeCounts;
}): ChangeNote {
  const title = "What changed";
  const sentences: string[] = [];
  sentences.push(
    `I compared ${input.previousSentences} sentences in "${input.previousLabel}" with ${input.currentSentences} in "${input.currentLabel}".`,
  );

  if (input.counts.total === 0) {
    sentences.push("No sentence I can read changed between these two versions.");
  } else {
    for (const c of input.changes) {
      const lead = c.side === "removed" ? "Removed" : "Added";
      const quote = `"${spoken(c.text)}"`;
      // A quote is verbatim; the note only adds the sentence break it needs to
      // read aloud, and only when the stored sentence has none of its own.
      const end = /[.!?]$/.test(c.text) ? "" : ".";
      sentences.push(`${lead} (${c.place}): ${quote}${end}${c.why ? ` ${c.why}` : ""}`);
    }
    const more = input.counts.total - input.counts.shown;
    if (more > 0) {
      sentences.push(`I stopped at ${input.counts.shown} of ${input.counts.total} changed sentences; ${more} more did not fit.`);
    }
  }

  sentences.push(CHANGES_BOUNDARY);
  return { title, sentences, text: `${title}\n${sentences.map((s, i) => `${i + 1}. ${s}`).join("\n")}` };
}

export type PaperChangeRead =
  | { ok: true; change: PaperChanges }
  | { ok: false; status: number; code: string; error: string };

function iso(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  const d = new Date(String(v ?? ""));
  return Number.isNaN(d.getTime()) ? String(v ?? "") : d.toISOString();
}

interface PaperRow {
  id: string;
  place: string;
  body: string;
  filename: string;
  job_id: string | null;
  created_at: unknown;
}

/**
 * The only body reads on this path: two owner-scoped SELECTs (the page asked for,
 * and the version just before it on the same job). No row is written, so two
 * calls leave the account byte-identical. A page with no older version is a 200
 * no_previous — it never diffs against nothing.
 */
export async function readPaperChanges(sql: Sql, userId: string, paperId: string): Promise<PaperChangeRead> {
  if (!/^pp_[a-z0-9]{8,32}$/.test(paperId)) {
    return { ok: false, status: 404, code: "not_found", error: "That paper isn't on your account." };
  }
  const cols = `SELECT id, place, body, COALESCE(filename, '') AS filename, job_id, created_at
                  FROM buzzy_papers
                 WHERE id = $1 AND user_id = $2
                 LIMIT 1`;
  const rows = await sql.query<PaperRow>(cols, [paperId, userId]);
  if (!rows.length) {
    return { ok: false, status: 404, code: "not_found", error: "That paper isn't on your account." };
  }
  const current = rows[0];
  if (!current.job_id) {
    return {
      ok: false,
      status: 200,
      code: "no_previous",
      error: "This page isn't on a job with an earlier version, so there is nothing to compare it with.",
    };
  }
  const earlierRows = await sql.query<PaperRow>(
    `SELECT id, place, body, COALESCE(filename, '') AS filename, job_id, created_at
       FROM buzzy_papers
      WHERE job_id = $1 AND user_id = $2 AND id <> $3
        AND (created_at, id) < (SELECT created_at, id FROM buzzy_papers WHERE id = $3 AND user_id = $2)
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [current.job_id, userId, current.id],
  );
  if (!earlierRows.length) {
    return {
      ok: false,
      status: 200,
      code: "no_previous",
      error: "There is no earlier version of this page on this job to compare with.",
    };
  }
  const previous = earlierRows[0];

  const prevClean = cleanPaperText(unpackBody(String(previous.body ?? "")).text);
  const curClean = cleanPaperText(unpackBody(String(current.body ?? "")).text);
  if (!prevClean.text.trim() || !curClean.text.trim()) {
    return {
      ok: false,
      status: 200,
      code: "no_text",
      error: "One of those two versions has no readable words, so there is nothing to compare.",
    };
  }

  const compared = comparePaperText(previous, current);
  const previousLabel = previous.filename || previous.place || "the earlier version";
  const currentLabel = current.filename || current.place || "the newer version";
  const note = changesNote({
    previousLabel,
    currentLabel,
    previousSentences: compared.previousSentences,
    currentSentences: compared.currentSentences,
    changes: compared.changes,
    counts: compared.counts,
  });

  return {
    ok: true,
    change: {
      paperId: current.id,
      jobId: String(current.job_id),
      filename: current.filename,
      current: {
        paperId: current.id,
        filename: current.filename,
        place: current.place,
        createdAt: iso(current.created_at),
        sentences: compared.currentSentences,
      },
      previous: {
        paperId: previous.id,
        filename: previous.filename,
        place: previous.place,
        createdAt: iso(previous.created_at),
        sentences: compared.previousSentences,
      },
      changes: compared.changes,
      counts: compared.counts,
      ignoredLines: { current: compared.ignoredCurrent, previous: compared.ignoredPrevious },
      note,
      boundary: CHANGES_BOUNDARY,
    },
  };
}

/**
 * The tool (toolRegistry gate "paper"), so "what changed?" can be asked by voice.
 * No parameters on purpose: the page is the newest on THIS job, on this account
 * (newestPaperId), and its predecessor is chosen by created_at — nothing the
 * model writes can aim the read at another page or another owner.
 */
export const COMPARE_PAPER_VERSIONS_TOOL = {
  type: "function",
  function: {
    name: "compare_paper_versions",
    description:
      "Compare the newest paper on this job with the version before it and report exactly which sentences were removed " +
      "or added. Each change quotes the stored sentence verbatim with its version and line, and a material change " +
      "(money, percent, date, payment, scope) carries one fixed explanation. It gives no verdict, no arithmetic and no " +
      "rewrite. Never describe a change this tool did not return.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
} as const;

/**
 * Did the owner ask, in words, what changed between versions? Only this opens a
 * tool surface on an otherwise plain chat turn (a non-empty tool list turns
 * streaming off), and only when a paper is on the job does the tool appear.
 *
 * Narrow on purpose, like asksForPaperCards: it must be a comparison question
 * ("what changed", "what's different", "compare", "the new version") AND name
 * what is compared — a version, a revision, a page or a paper — or be the plain
 * "what changed", which on a job with a paper means this paper.
 * "How do I compare two documents?" and "change the date on the quote" are not
 * asks: one is a question about the product, the other is an edit.
 */
export function asksForPaperChanges(message: string): boolean {
  const m = String(message || "").trim();
  if (!m) return false;
  if (/^\s*(?:how|why)\b/i.test(m)) return false;
  if (/\b(?:best way|which (?:tool|button|page))\b/i.test(m)) return false;
  const comparison =
    /\b(?:what(?:'s|\s+is|\s+has|\s+did)?\s+(?:chang|differ)|chang(?:ed|es)\s+(?:between|from|since|in\s+the)|differen(?:ce|ces)\s+(?:between|from)|compare|comparison|\bdiff\b|revisions?\b|(?:new|second|updated|revised)\s+version)/i;
  if (!comparison.test(m)) return false;
  return (
    /\b(?:versions?|revis\w*|pages?|papers?|quotes?|documents?|contracts?|letters?|invoices?)\b/i.test(m) ||
    /^\s*what(?:'s|\s+has|\s+did)?\s+chang/i.test(m) ||
    /^\s*what(?:'s|\s+is)\s+differ/i.test(m)
  );
}
