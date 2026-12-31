/**
 * CR-21 — the inbound check, facts-only v0.
 *
 * A paper arrives (paper.ts reads it into five proposed lines). This module
 * answers the other direction: "what has the owner actually confirmed on this
 * paper, where did each line come from, what is still missing, and what should
 * I ask about it?"
 *
 * The one rule that keeps v0 honest: **it quotes only a confirmed fact.** It
 * never invents a line kind. `GET /api/buzzy/papers/:id/check` can be called
 * twice and leave the account byte-identical — the read path
 * (inboundCheck/inboundReport/inboundCards) has no INSERT, UPDATE or DELETE.
 * The tap is the ONE write in this file: inboundWriteCards() backs
 * `POST /api/buzzy/papers/:id/check/cards` and the tool `write_paper_cards`
 * (CR-22, so a Talk turn puts the cards there instead of describing them), and
 * it touches nothing but job.data.board.
 *
 * CR-47 (#601) adds the meeting paper: its confirmed lines are attendees,
 * decisions, actions and the next agenda (meetingCapture.ts reads them). An
 * action is an obligation, so the tap writes one Waiting card per confirmed
 * action through the SAME write_paper_cards path — append-only and idempotent
 * like every other card it writes.
 *
 * CR-23 adds clause quotes beside those facts: paperClauses.ts opens the stored
 * body once, after at least one line is confirmed, and returns exact stored
 * spans. A quote is what the page says; a fact is what the owner confirmed. They
 * travel side by side and are never merged: `clauses`/`clauseFindings` are
 * evidence, `findings` stays exactly the confirmed lines, and no quote becomes a
 * finding, a card, or a confirmed line.
 *
 * What that still costs, stated plainly so the reply cannot overclaim:
 *   - a one-sided or missing-clause finding is never a legal opinion: a stored
 *     page gap suppresses those findings entirely, and the sentence is "I found
 *     no payment-terms line I can quote", never "there are no terms";
 *   - "whether the money adds up" is OUT: review.ts stays the outbound checker
 *     (checkArithmetic still needs two item lines plus a total), and this report
 *     issues no arithmetic verdict at all — see `arithmetic: null`;
 *   - a promise (a commitment sentence) is not quoted: the probes are a fixed
 *     table for addressing, terms, the ask and the total, nothing open-ended.
 *
 * A gap is reported as a gap — "No due date is confirmed" — never as a claim
 * about what the document's prose says. A quote is not a gap either.
 */

import type { Sql } from "@/lib/db";
import { PAPER_KEYS, type PaperKey } from "./paper";
import { MEETING_KEYS, MEETING_LABELS, type MeetingKey } from "./meetingCapture";
import {
  CLAUSE_REPLY_MAX,
  clauseReplySentences,
  readPaperClauses,
  type ClauseFinding,
  type ClauseQuote,
  type ClauseScan,
} from "./paperClauses";

/** The refusal a paper with no confirmed line gets. Named, never a shrug. */
export const INBOUND_NO_FACTS =
  "There is nothing confirmed on this paper for me to quote. Paste or confirm a line first.";

/** Said in every report: what this check does NOT do. */
export const INBOUND_NOTE =
  "This reads only the lines you confirmed. It adds no numbers and gives no arithmetic verdict.";

/**
 * An obligation the owner has to meet, or a plain fact about the paper.
 * asked/amount/due are what a paper asks of someone; parties/date are the
 * setting it comes in. On a meeting paper, an action is the obligation and
 * attendees/decisions/agenda are the setting.
 */
export type InboundKind = "obligation" | "fact";

/** A line kind the report may quote: the five money-paper keys or the four meeting keys. */
export type InboundKey = PaperKey | MeetingKey;

const KIND: Record<InboundKey, InboundKind> = {
  parties: "fact",
  date: "fact",
  amount: "obligation",
  asked: "obligation",
  due: "obligation",
  attendees: "fact",
  decision: "fact",
  action: "obligation",
  agenda: "fact",
};

/**
 * How a confirmed line is stated back. The owner's own words are quoted as they
 * confirmed them — nothing is re-worded, re-ordered or rounded.
 */
const CONFIRMED: Record<InboundKey, (value: string) => string> = {
  parties: (v) => `You confirmed the parties: ${v}.`,
  date: (v) => `You confirmed the date: ${v}.`,
  amount: (v) => `You confirmed the amount: ${v}.`,
  asked: (v) => `You confirmed what's being asked: ${v}.`,
  due: (v) => `You confirmed the due date: ${v}.`,
  attendees: (v) => `You confirmed who attended: ${v}.`,
  decision: (v) => `You confirmed the decision: ${v}.`,
  action: (v) => `You confirmed the action: ${v}.`,
  agenda: (v) => `You confirmed the next agenda: ${v}.`,
};

/**
 * The same five words paper.ts shows on the panel. Duplicated on purpose: 10591
 * says paper.ts stays untouched, and a gap has no fact row to borrow a label
 * from. Keys come from PAPER_KEYS, so a sixth key is a type error here.
 */
const LABELS: Record<InboundKey, string> = {
  parties: "Who it's between",
  date: "The date",
  amount: "The amount",
  asked: "What's being asked",
  due: "The due date",
  attendees: MEETING_LABELS.attendees,
  decision: MEETING_LABELS.decision,
  action: MEETING_LABELS.action,
  agenda: MEETING_LABELS.agenda,
};

/** A gap is about the confirmation, not about the page. */
const GAP_SAID: Record<InboundKey, string> = {
  parties: "No parties are confirmed on this paper.",
  date: "No date is confirmed on this paper.",
  amount: "No amount is confirmed on this paper.",
  asked: "Nothing is confirmed about what this paper is asking for.",
  due: "No due date is confirmed on this paper.",
  attendees: "No attendance is confirmed on this paper.",
  decision: "No decision is confirmed on this paper.",
  action: "No action is confirmed on this paper.",
  agenda: "No next agenda is confirmed on this paper.",
};

/** The question a gap asks, once a confirmed line is there to stand on. */
const GAP_QUESTION: Record<InboundKey, string> = {
  parties: "Who is it between?",
  date: "What date should the reply carry?",
  amount: "How much is owed?",
  asked: "What is it asking for?",
  due: "What date is it due?",
  attendees: "Who attended — only if the notes record it?",
  decision: "What decision do the notes record?",
  action: "What action do the notes state, and who owns it?",
  agenda: "What is on the next agenda, if the notes state one?",
};

export interface InboundFinding {
  key: InboundKey;
  label: string;
  kind: InboundKind;
  /** Exactly what the owner confirmed. Never a derived number or a guess. */
  value: string;
  /** Where that line was confirmed from — "the file X", "page 1 of the letter you pasted". Never empty. */
  place: string;
  /** One sentence the chat may say: "You confirmed the amount: $1,250.00." */
  sentence: string;
  /** Short board-chip form: "The amount: $1,250.00". */
  title: string;
}

export interface InboundGap {
  key: InboundKey;
  label: string;
  sentence: string;
}

export interface InboundQuestion {
  question: string;
  /** The missing line this question is about. */
  about: InboundKey;
  /**
   * The confirmed line the question stands on. Null when the question stands on
   * the gap itself (there is no confirmed line to lead with).
   */
  fact: { key: InboundKey; value: string; place: string } | null;
}

export interface InboundReport {
  paperId: string;
  jobId: string | null;
  kind: string;
  filename: string;
  /** The paper's own place, as stored when it was read. */
  place: string;
  /** How many confirmed lines this report quotes. A confirmed line with no recorded place is counted in `uncited`, not here. */
  confirmed: number;
  findings: InboundFinding[];
  gaps: InboundGap[];
  /**
   * Confirmed lines this check refused to quote because no place was recorded
   * for them. Should never happen (paper.ts always stores a place); it exists so
   * a missing place can never turn into a finding without one.
   */
  uncited: Array<{ key: InboundKey; label: string; sentence: string }>;
  questions: InboundQuestion[];
  /** v0 issues no arithmetic verdict. Named null so nobody reads a silence as a pass. */
  arithmetic: null;
  note: string;
  /**
   * CR-23: exact stored spans the server picked for four questions. Evidence,
   * never confirmed facts. Empty when the page could not be read, when there was
   * nothing to open (no confirmed line), or when no probe found a line.
   */
  clauses: ClauseQuote[];
  /** Bounds 1: suppressed entirely when paper.ts stored a page gap. */
  clauseFindings: ClauseFinding[];
  prose: "read" | "unreadable";
  /** Lines dropped because they told BeeZilla what to do. Never quoted. */
  ignoredLines: number;
  /** One paragraph the chat may say instead of composing its own. */
  reply: string;
}

/** Confirmed rows straight from buzzy_paper_facts. Only these four fields are read. */
export interface InboundFactRow {
  fact_key: string;
  label: string;
  value: string;
  place: string;
}

export type InboundCheckResult =
  | { ok: true; check: InboundReport }
  | { ok: false; status: number; code: string; error: string };

function isInboundKey(k: string): k is InboundKey {
  return (PAPER_KEYS as readonly string[]).includes(k) || (MEETING_KEYS as readonly string[]).includes(k);
}

function tie(f: InboundFinding): { key: InboundKey; value: string; place: string } {
  return { key: f.key, value: f.value, place: f.place };
}

/** Hard cap for the whole reply; a word boundary keeps the cut from splitting a word. */
function capReply(reply: string): string {
  if (reply.length <= CLAUSE_REPLY_MAX) return reply;
  const head = reply.slice(0, CLAUSE_REPLY_MAX);
  const at = head.lastIndexOf(" ");
  return (at > CLAUSE_REPLY_MAX - 80 ? head.slice(0, at) : head).replace(/[ \t]+$/, "");
}

/**
 * The report, from confirmed rows only. Pure: no SQL, no clock, no randomness —
 * the same facts always produce the same report (and the same card ids).
 */
export function inboundReport(input: {
  paperId: string;
  jobId: string | null;
  kind: string;
  filename: string;
  place: string;
  facts: InboundFactRow[];
  /**
   * CR-23 evidence, read by paperClauses.readPaperClauses() only after a
   * confirmed row exists. Absent for pure callers and tests: nothing is quoted
   * and `prose` says "unreadable", because this report did not read a page.
   */
  scan?: ClauseScan;
}): InboundReport {
  // Every confirmed row, grouped by key, in the order the owner confirmed them.
  // A key can legitimately repeat: a meeting confirms several actions, and each
  // one is its own obligation with its own card. Collapsing to the first row per
  // key silently dropped every action after the first (found in review on
  // CR-47) — invoices and quotes still produce one row per key, so their report
  // is unchanged. A key we do not know is not a paper key (a later line kind),
  // so it is not quoted here.
  const byKey = new Map<InboundKey, InboundFactRow[]>();
  for (const f of input.facts) {
    if (!isInboundKey(f.fact_key)) continue;
    const value = String(f.value ?? "").trim();
    if (!value) continue;
    const row = { ...f, value };
    const rows = byKey.get(f.fact_key);
    if (rows) rows.push(row);
    else byKey.set(f.fact_key, [row]);
  }

  // A meeting paper's lines are the four meeting keys; any other paper's are
  // the five money keys. The other family is never quoted as a gap — a meeting
  // has no "amount" to be missing, and an invoice has no "decision".
  const relevantKeys: InboundKey[] = input.kind === "meeting" ? [...MEETING_KEYS] : [...PAPER_KEYS];

  const findings: InboundFinding[] = [];
  const uncited: Array<{ key: InboundKey; label: string; sentence: string }> = [];
  for (const key of relevantKeys) {
    for (const row of byKey.get(key) ?? []) {
      // A confirmed line with no recorded place cannot be cited: a finding without
      // a place is exactly what this CR must never emit. It is named in `uncited`
      // instead, never quoted.
      const place = String(row.place ?? "").trim();
      const label = String(row.label || "").trim() || key;
      if (!place) {
        uncited.push({
          key,
          label,
          sentence: `A line is confirmed for ${key}, but no place was recorded for it, so I can't quote it.`,
        });
        continue;
      }
      findings.push({
        key,
        label,
        kind: KIND[key],
        value: row.value,
        place,
        sentence: CONFIRMED[key](row.value),
        title: `${label}: ${row.value}`,
      });
    }
  }

  // Gaps are keys with nothing confirmed at all. A key that IS confirmed but had
  // no place is in `uncited`, not here — "No amount is confirmed" would be false.
  const gaps: InboundGap[] = relevantKeys.filter((k) => !byKey.has(k)).map((k) => ({
    key: k,
    label: LABELS[k],
    sentence: GAP_SAID[k],
  }));

  // Up to three questions, each standing on a confirmed line. One question per
  // missing key; the lead-in is the confirmed sentence itself, so the tie is
  // visible to the owner and to whoever reads the JSON. The anchor rotates so
  // three questions do not all begin with the same line.
  const questions: InboundQuestion[] = [];
  let anchorAt = 0;
  // CR-47 (#601): a meeting paper asks no questions — its open items (an
  // unconfirmed decision, an ownerless action) belong in the minutes document,
  // where the guard names them, not as board cards. The board gets exactly the
  // confirmed actions.
  if (input.kind !== "meeting") {
    for (const gap of gaps) {
      if (questions.length >= 3) break;
      const anchor = findings[anchorAt % findings.length];
      if (!anchor) continue;
      anchorAt += 1;
      questions.push({
        question: `${anchor.sentence} ${GAP_QUESTION[gap.key]}`,
        about: gap.key,
        fact: tie(anchor),
      });
    }
  }

  const replyParts = [
    `I'll quote only the lines you confirmed on this paper: ${findings.length}.`,
    ...findings.map((f) => `${f.sentence} That is from ${f.place}.`),
    ...uncited.map((u) => u.sentence),
    ...gaps.map((g) => g.sentence),
    ...questions.map((q) => q.question),
    INBOUND_NOTE,
    "Nothing is sent or filed from this.",
  ];

  // CR-23: at most three clause sentences, each quote carrying its place, and
  // never past the reply cap. A sentence that will not fit is dropped whole —
  // a half-quote would be a different claim.
  const scan: ClauseScan = input.scan ?? {
    place: input.place,
    clauses: [],
    clauseFindings: [],
    prose: "unreadable",
    ignoredLines: 0,
  };
  let reply = replyParts.join(" ");
  if (scan.clauses.length) {
    for (const sentence of clauseReplySentences(scan)) {
      if (reply.length + 1 + sentence.length > CLAUSE_REPLY_MAX) break;
      reply += " " + sentence;
    }
  }
  reply = capReply(reply);

  return {
    paperId: input.paperId,
    jobId: input.jobId,
    kind: input.kind,
    filename: input.filename,
    place: input.place,
    confirmed: findings.length,
    findings,
    gaps,
    uncited,
    questions,
    arithmetic: null,
    note: INBOUND_NOTE,
    clauses: scan.clauses,
    clauseFindings: scan.clauseFindings,
    prose: scan.prose,
    ignoredLines: scan.ignoredLines,
    reply,
  };
}

function notFound(): InboundCheckResult {
  return { ok: false, status: 404, code: "not_found", error: "That paper isn't on your account." };
}

/**
 * GET /api/buzzy/papers/:id/check — the read.
 *
 * Read-only by construction: two queries for the facts, then one owner-scoped
 * body query for the clause quotes (and only when a confirmed row exists). No
 * writes. Another owner's paper is a 404 (same answer as a paper that does not
 * exist), and a locked PDF never has a row at all — savePaper refuses it with
 * locked_pdf before any INSERT — so it is a 404 here too.
 */
export async function inboundCheck(sql: Sql, userId: string, paperId: string): Promise<InboundCheckResult> {
  if (!/^pp_[a-z0-9]{8,32}$/.test(paperId)) return notFound();

  const papers = await sql.query<{
    id: string;
    job_id: string | null;
    filename: string;
    kind: string;
    place: string;
  }>(
    // No `body`: this check cites confirmed lines, not prose.
    `SELECT id, job_id, filename, kind, place
       FROM buzzy_papers
      WHERE id = $1 AND user_id = $2
      LIMIT 1`,
    [paperId, userId],
  );
  if (!papers.length) return notFound();

  const facts = await sql.query<InboundFactRow>(
    // Confirmed and not blank. A blank line cannot be confirmed at all
    // (updatePaperLine refuses it), so a whitespace value never lands here —
    // btrim is the second lock, not the only one.
    `SELECT fact_key, label, value, place
       FROM buzzy_paper_facts
      WHERE paper_id = $1 AND user_id = $2
        AND status = 'confirmed'
        AND btrim(value) <> ''
      ORDER BY created_at ASC`,
    [paperId, userId],
  );

  if (!facts.length) {
    // 200, not 4xx: the paper is the owner's and the answer is a sentence about
    // it ("nothing is confirmed yet"), not a failed request. The body still says
    // ok:false so a caller cannot mistake it for a report.
    //
    // CR-23 bounds 4: return HERE. A no_confirmed_fact answer must not open
    // buzzy_papers.body — the check confirms first, and only then may it quote.
    return { ok: false, status: 200, code: "no_confirmed_fact", error: INBOUND_NO_FACTS };
  }

  // The only body read on this path, and only now that a confirmed line exists.
  // It is owner-scoped and write-free; a race that removed the paper is a 404,
  // the same answer the read above gives.
  const scanned = await readPaperClauses(sql, userId, paperId);
  if (!scanned.ok) return scanned;

  const row = papers[0];
  return {
    ok: true,
    check: inboundReport({
      paperId: row.id,
      jobId: row.job_id,
      kind: row.kind,
      filename: row.filename,
      place: row.place,
      facts,
      scan: scanned.scan,
    }),
  };
}

/**
 * The paper this turn is about: the newest one on the job, on this account.
 * check_paper and write_paper_cards both read it through here, so the model
 * cannot aim either tool at another paper — the id is never an argument.
 */
export async function newestPaperId(sql: Sql, userId: string, jobId: string): Promise<string | null> {
  const rows = await sql.query<{ id: string }>(
    `SELECT id, created_at
       FROM buzzy_papers
      WHERE job_id = $1 AND user_id = $2
      ORDER BY created_at DESC, id DESC
      LIMIT 1`,
    [jobId, userId],
  );
  return rows.length ? rows[0].id : null;
}

/** The tool the owner's confirmed lines are read through (toolRegistry gate "paper"). */
export const CHECK_PAPER_TOOL = {
  type: "function",
  function: {
    name: "check_paper",
    description:
      "Read back the lines the owner has CONFIRMED on the paper in this job: parties, date, amount, ask, due — " +
      "each with the place it came from — plus what is still unconfirmed and up to three questions. " +
      "It quotes only confirmed lines. It adds no numbers and gives no arithmetic verdict. " +
      "Never state a line this tool did not return.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
} as const;

/**
 * The tool the tap is called through (toolRegistry gate "paper"), so a Talk turn
 * puts the cards on the board instead of describing them.
 *
 * No parameters on purpose. The paper is the newest one on THIS job, on this
 * account (newestPaperId) — the same row check_paper reads — so nothing the
 * model writes can aim the write at another paper or another owner. The write
 * itself is inboundWriteCards(): the board, and only the board.
 */
export const WRITE_PAPER_CARDS_TOOL = {
  type: "function",
  function: {
    name: "write_paper_cards",
    description:
      "Put this paper's cards on the job's board: one Waiting card per confirmed obligation (the amount, what is " +
      "asked, the due date, or a meeting action) and one Needs you card per question still open. Parties, the date, " +
      "attendance, decisions and the agenda are context, so they make no card; a gap makes no card. Safe to call " +
      "twice — a second call changes nothing and never moves a card the owner has already moved. It writes the " +
      "board only: no mission, no plan, no spend. Call it when the owner asks for the tickets or cards on the board, " +
      "and never claim a card it did not return.",
    parameters: {
      type: "object",
      properties: {},
      required: [],
      additionalProperties: false,
    },
  },
} as const;

/**
 * Did the owner ask, in words, for this paper's cards on the board? ("put those
 * tickets on the board", "add the cards to my board".)
 *
 * Only this opens a tool surface on an otherwise plain chat turn — a non-empty
 * tool list is what turns streaming off — so the pattern stays narrow: a board
 * word AND a placing verb AND something to place. "How do I put cards on the
 * board?" is a question, not an instruction; "can you put those on the board?"
 * is an instruction and does match.
 */
export function asksForPaperCards(message: string): boolean {
  const m = String(message || "");
  if (!m.trim()) return false;
  // A question ABOUT the board is not a request to act on it. "Can you…" and
  // "could you…" are requests, so only a leading interrogative is refused.
  if (/^\s*(how|why|what|when|where|which|who)\b/i.test(m)) return false;
  if (/\b(how (do|can|should|would) i|what'?s the best way)\b/i.test(m)) return false;
  if (!/\b(board|waiting column|needs you|to-?do list)\b/i.test(m)) return false;
  if (!/\b(put|add|place|make|create|write|drop|stick|move|send)\b/i.test(m)) return false;
  // "actions" is here because of the meeting journey (CR-47 B2): "Put the
  // confirmed actions on the board" is the same request as "…as cards", and it
  // wrote nothing while the model asked for the notes again.
  return /\b(cards?|tickets?|to-?dos?|tasks?|obligations?|actions?|follow[- ]?ups?|them|those|these|it)\b/i.test(m);
}

/** The four columns already on a Talk job (talk.html emptyJob / goBoard, and savePaper's new job). */
export const INBOUND_COLUMNS = ["Waiting", "Working", "Needs you", "Done"] as const;
export type InboundColumn = (typeof INBOUND_COLUMNS)[number];

export interface InboundCard {
  /** Stable and deterministic: the same paper and key always make the same id. */
  id: string;
  title: string;
  note: string;
  /** Where the line came from. Null only for a card that stands on a gap. */
  place: string | null;
  column: InboundColumn;
}

function clip(s: string, n: number): string {
  const t = s.trim();
  return t.length > n ? t.slice(0, n).trim() : t;
}

/**
 * The cards the tap writes onto job.data.board — built here, written by
 * inboundWriteCards() below:
 *   - a confirmed OBLIGATION (amount, asked, due, or a meeting action) →
 *     Waiting. It is work the owner has to meet, so it starts where nothing
 *     has begun;
 *   - a fact (parties, date, attendance, decisions, agenda) → no card. Who a
 *     paper is between and when it is dated are the setting the obligation
 *     comes in, not work: a card for them would sit in Waiting forever and
 *     mean nothing (10628);
 *   - a question the owner must answer → Needs you;
 *   - a gap → no card. A gap stays a gap; there is nothing to put on the board.
 */
export function inboundCards(report: InboundReport): InboundCard[] {
  const cards: InboundCard[] = [];
  // A meeting paper can confirm several actions; each gets its own Waiting
  // card, numbered in the order the owner confirmed them. Deterministic: the
  // same confirmed lines always make the same ids, so a second tap writes 0.
  const actionCounts: Record<string, number> = {};
  for (const f of report.findings) {
    if (f.kind !== "obligation") continue;
    if (f.key === "action") {
      const n = (actionCounts.action ?? 0) + 1;
      actionCounts.action = n;
      cards.push({
        id: `meeting:${report.paperId}:action:${n}`,
        title: clip(f.title, 90),
        note: f.sentence,
        place: f.place,
        column: "Waiting",
      });
      continue;
    }
    cards.push({
      id: `inbound:${report.paperId}:${f.key}`,
      title: clip(f.title, 90),
      note: f.sentence,
      place: f.place,
      column: "Waiting",
    });
  }
  report.questions.forEach((q, i) => {
    cards.push({
      id: `inbound:${report.paperId}:q${i + 1}`,
      title: clip(q.question, 90),
      note: q.fact ? `${q.fact.value} — from ${q.fact.place}` : GAP_SAID[q.about],
      place: q.fact?.place ?? null,
      column: "Needs you",
    });
  });
  return cards;
}

/**
 * A Talk board is exactly the four columns, each an array. Anything else on
 * job.data.board is somebody else's surface (the Sketch canvas stores
 * {strokes, images, …} there), and the tap refuses rather than overwrite it.
 */
function talkBoard(raw: unknown): Record<string, unknown[]> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (Object.keys(obj).length !== INBOUND_COLUMNS.length) return null;
  const board: Record<string, unknown[]> = {};
  for (const col of INBOUND_COLUMNS) {
    const arr = obj[col];
    if (!Array.isArray(arr)) return null;
    board[col] = arr.slice();
  }
  return board;
}

function boardCardId(entry: unknown): string | null {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return null;
  const id = (entry as Record<string, unknown>).id;
  return typeof id === "string" ? id : null;
}

/** The card as it lands on the board. Deterministic: no clock, no counter. */
function placedCard(card: InboundCard): Record<string, unknown> {
  return { id: card.id, title: card.title, note: card.note, place: card.place, source: "inbound" };
}

/** Scalars as text, so comparing a stored jsonb value never depends on key order. */
function canonValue(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export type InboundWriteResult =
  | {
      ok: true;
      paperId: string;
      jobId: string;
      /** True when the job had no board and the four empty columns were created. */
      createdBoard: boolean;
      /** Cards appended this call. A second identical POST writes 0. */
      written: number;
      /** Cards already on the board under the same id (including one the owner moved). */
      kept: number;
      cards: InboundCard[];
      board: Record<string, unknown[]>;
    }
  | { ok: false; status: number; code: string; error: string };

/**
 * What a turn may say the tap did — built from the result, never from the
 * model's memory of it. "Nothing changed" is a sentence, not a failure: a second
 * call, a paper whose confirmed lines are only parties/date, and a card the
 * owner already moved all end here.
 */
export function inboundTapLine(result: { written: number; kept: number; cards: InboundCard[] }): string {
  if (!result.cards.length) {
    return "There was nothing to place: this paper has no confirmed obligation and no open question, so the board is unchanged.";
  }
  if (result.written === 0) {
    return result.kept === 1
      ? "That card was already on the board, so the board is unchanged."
      : `Those ${result.kept} cards were already on the board, so the board is unchanged.`;
  }
  const made = result.written === 1 ? "one card" : `${result.written} cards`;
  const rest =
    result.kept === 0
      ? ""
      : result.kept === 1
        ? " The other card was already on the board and stayed where you put it."
        : ` The other ${result.kept} cards were already on the board and stayed where you put them.`;
  return `Put ${made} on the board.${rest}`;
}

/**
 * POST /api/buzzy/papers/:id/check/cards — the tap (10628).
 *
 * The ONE write in CR-21. What it does, in this order:
 *   1. the same paper lookup as the read (malformed id, another owner, missing
 *      paper → 404 and nothing written);
 *   2. run inboundCheck; no confirmed line → the accepted sentence, nothing
 *      written (the read's answer is the whole answer);
 *   3. the paper must sit on a job the owner owns — otherwise `no_job`;
 *   4. the job's board must be the four-column Talk board, or absent (then the
 *      four empty columns are created). A Sketch canvas or any other shape is
 *      refused by name and left byte-identical — savePaper does not create a
 *      board on an existing jobId, and neither does this tap overwrite one;
 *   5. upsert by the deterministic `inbound:…`/`meeting:…` ids: a card already
 *      in its column
 *      is refreshed in place; a card the owner moved to Working/Done is left
 *      exactly where they put it; unrelated cards are never touched;
 *   6. no execution, mission, spend or Honey Drops key is written — only
 *      job.data.board.
 */
export async function inboundWriteCards(sql: Sql, userId: string, paperId: string): Promise<InboundWriteResult> {
  const checked = await inboundCheck(sql, userId, paperId);
  if (!checked.ok) return checked;
  const report = checked.check;

  if (!report.jobId) {
    return {
      ok: false,
      status: 409,
      code: "no_job",
      error: "This paper isn't on a job yet, so there is nowhere to put its cards. Open a job and drop the paper into it first.",
    };
  }

  const jobs = await sql.query<{ id: string; data: unknown }>(
    `SELECT id, data FROM buzzy_jobs WHERE id = $1 AND user_id = $2 LIMIT 1`,
    [report.jobId, userId],
  );
  if (!jobs.length) {
    return {
      ok: false,
      status: 409,
      code: "no_job",
      error: "This paper's job isn't on your account, so there is nowhere to put its cards.",
    };
  }

  const cards = inboundCards(report);
  const data = jobs[0].data && typeof jobs[0].data === "object" && !Array.isArray(jobs[0].data)
    ? (jobs[0].data as Record<string, unknown>)
    : {};
  const existing = data.board;

  let createdBoard = false;
  let board: Record<string, unknown[]>;
  if (existing == null) {
    if (!cards.length) {
      // Nothing to place: leave the job alone rather than create an empty board.
      return { ok: true, paperId: report.paperId, jobId: report.jobId, createdBoard: false, written: 0, kept: 0, cards, board: {} };
    }
    board = Object.fromEntries(INBOUND_COLUMNS.map((c) => [c, [] as unknown[]]));
    createdBoard = true;
  } else {
    const talk = talkBoard(existing);
    if (!talk) {
      return {
        ok: false,
        status: 409,
        code: "board_not_talk",
        error: "This job's board isn't the Talk board (it looks like a sketch), so I won't overwrite it. Open a new conversation for these cards.",
      };
    }
    board = talk;
  }

  let written = 0;
  let kept = 0;
  let changed = createdBoard;
  for (const card of cards) {
    const next = placedCard(card);
    let at = -1;
    let elsewhere = false;
    for (const col of INBOUND_COLUMNS) {
      board[col].forEach((entry, i) => {
        if (boardCardId(entry) !== card.id) return;
        if (col === card.column && at === -1) at = i;
        else if (col !== card.column) elsewhere = true;
      });
    }
    if (at >= 0) {
      // Already in its column: refresh the words, keep the position and any field
      // the board added. Compared field by field — jsonb hands keys back in its
      // own order, and a key-order difference is not a change (a second POST must
      // not bump updated_at).
      const entry = board[card.column][at] as Record<string, unknown>;
      const differs = Object.keys(next).some((k) => canonValue(entry[k]) !== canonValue(next[k]));
      if (differs) {
        board[card.column][at] = { ...entry, ...next };
        changed = true;
      }
      kept += 1;
    } else if (elsewhere) {
      // The owner moved it out of Waiting / Needs you. Their move wins.
      kept += 1;
    } else {
      board[card.column].push(next);
      written += 1;
      changed = true;
    }
  }

  if (changed) {
    // Only job.data.board. execution/mission/spend are not written, let alone
    // cleared: the board is set beside whatever the job already holds.
    await sql.query(
      `UPDATE buzzy_jobs
          SET data = jsonb_set(COALESCE(data, '{}'::jsonb), '{board}', $3::jsonb, true),
              updated_at = now()
        WHERE id = $1 AND user_id = $2`,
      [report.jobId, userId, JSON.stringify(board)],
    );
  }

  return { ok: true, paperId: report.paperId, jobId: report.jobId, createdBoard, written, kept, cards, board };
}
