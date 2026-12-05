/**
 * CR-47 (#601) — meeting capture: notes or a transcript into minutes, then action cards.
 *
 * The journey's own rules, executable:
 *   - readMeeting turns pasted notes or a dropped transcript into proposed lines
 *     (attendees, decisions, actions, next agenda) — each ONLY when the source
 *     states it, so nothing is invented at intake;
 *   - meetingChecks is the deterministic guard over the minutes DRAFT: invented
 *     attendance, invented decisions and invented actions warn, and an action
 *     with no stated owner warns. Warnings never block the owner's approval;
 *   - reconcileMeetingDraft strips what the source never said and marks an
 *     ownerless action, recording each removal in the open-questions list.
 *     Idempotent: a clean draft comes back byte-identical.
 *
 * The checks are pure `(draft, ownerText)` functions on purpose — the turn's
 * repair, the approval path and POST /api/buzzy/recipes/meeting-capture/
 * boundary-check run exactly one implementation.
 *
 * The same rule as the team-handover playbook (#201): attendance and decisions
 * are never inferred. An action with no stated owner is an open question, never
 * a done deal.
 */

import type { Sql } from "@/lib/db";

export const MEETING_KEYS = ["attendees", "decision", "action", "agenda"] as const;
export type MeetingKey = (typeof MEETING_KEYS)[number];

export const MEETING_LABELS: Record<MeetingKey, string> = {
  attendees: "Who attended",
  decision: "Decision",
  action: "Action",
  agenda: "Next agenda",
};

export interface MeetingDiscoveryQuestion {
  id: string;
  prompt: string;
}

/**
 * The five discovery answers the journey captures. Stable ids: the start route
 * persists them, the extractor fills them, and the checks read them as the
 * owner's evidence. The first question carries the source in one ask; there is
 * deliberately no sixth fence question.
 */
export const MEETING_DISCOVERY: MeetingDiscoveryQuestion[] = [
  { id: "meeting_source", prompt: "Which notes or transcript does this come from?" },
  { id: "meeting_attendance", prompt: "Who attended — only if the notes record it?" },
  { id: "meeting_decisions", prompt: "What decisions do the notes record?" },
  { id: "meeting_actions", prompt: "What actions do the notes state, and who owns each?" },
  { id: "meeting_agenda", prompt: "What is on the next agenda, if the notes state one?" },
];

// ── intake: is this meeting notes? ─────────────────────────────────────

const MEETING_HEADER_RE =
  /^(?:meeting\s+minutes|minutes\s+of\b|transcript\s+of\b|meeting\s+notes|notes\s+from\s+(?:the\s+)?meeting\b)/i;
const ATTENDEE_HEADER_RE =
  /^(?:attendees?|present|in\s+attendance|attended|participants?|those\s+present)\s*[:–—-]/i;
const DECISION_HEADER_RE =
  /^(?:decision|decisions|resolved|we\s+decided|decided|agreed|it\s+was\s+decided)\s*[:–—-]/i;
const ACTION_HEADER_RE =
  /^(?:action|actions|action\s+items?|to[- ]?dos?|next\s+steps?|follow[- ]?ups?)\s*[:–—-]/i;
const AGENDA_HEADER_RE =
  /^(?:next\s+agenda|agenda|next\s+meeting|follow[- ]?up\s+meeting)\s*[:–—-]/i;
const DECIDED_SENTENCE_RE = /^(?:we|the\s+team|everyone)\s+(?:decided|agreed)\s+(?:to\s+|that\s+)/i;
const ACTION_SENTENCE_RE =
  /^[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\s+(?:will|to|is\s+going\s+to|is\s+responsible\s+for|owns?|handles?|leads?|runs?|covers?)\b/i;

/**
 * Deterministic meeting-notes detection. Conservative on purpose: a letter that
 * happens to say "we decided to…" is not meeting notes, so a single marker is
 * never enough — either a strong header (meeting minutes / transcript of) or at
 * least two distinct marker groups must be present.
 */
export function isMeetingNotes(text: string): boolean {
  const lines = String(text || "").split(/\r?\n/);
  let strong = 0;
  let groups = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    if (MEETING_HEADER_RE.test(line)) strong++;
    if (ATTENDEE_HEADER_RE.test(line)) groups++;
    if (DECISION_HEADER_RE.test(line)) groups++;
    if (ACTION_HEADER_RE.test(line)) groups++;
    if (AGENDA_HEADER_RE.test(line)) groups++;
    if (DECIDED_SENTENCE_RE.test(line)) groups++;
    if (ACTION_SENTENCE_RE.test(line)) groups++;
  }
  return strong > 0 || groups >= 2;
}

// ── intake: proposed lines ──────────────────────────────────────────────

export interface MeetingLine {
  key: MeetingKey;
  label: string;
  value: string;
  status: "proposed" | "unknown";
  place: string;
}

function cleanLine(raw: string): string {
  return raw
    // eslint-disable-next-line no-control-regex -- deliberate: matches control bytes so they can be stripped
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * The proposed lines for the paper panel. Each line exists ONLY when the
 * source states it: no attendees line when the notes never name who attended,
 * no decision line when nothing was decided, no agenda line when none is
 * stated. An action keeps the owner and date exactly as stated — the minutes
 * must not add either.
 */
export function readMeeting(input: { text: string; place: string }): MeetingLine[] {
  const lines: string[] = [];
  for (const raw of String(input.text).replace(/\r\n/g, "\n").split("\n")) {
    const line = cleanLine(raw);
    if (!line) continue;
    lines.push(line);
  }
  const out: MeetingLine[] = [];
  const seen = new Set<string>();
  const push = (key: MeetingKey, value: string) => {
    const v = value
      .trim()
      .replace(/[.;]+$/, "")
      .replace(/\s+/g, " ");
    if (!v || seen.has(v.toLowerCase())) return;
    seen.add(v.toLowerCase());
    out.push({
      key,
      label: MEETING_LABELS[key],
      value: v.slice(0, 280),
      status: "proposed",
      place: input.place,
    });
  };
  for (const line of lines) {
    let m = line.match(ATTENDEE_HEADER_RE);
    if (m) {
      push("attendees", line.slice(m[0].length));
      continue;
    }
    m = line.match(DECISION_HEADER_RE);
    if (m) {
      push("decision", line.slice(m[0].length));
      continue;
    }
    m = line.match(ACTION_HEADER_RE);
    if (m) {
      push("action", line.slice(m[0].length));
      continue;
    }
    m = line.match(AGENDA_HEADER_RE);
    if (m) {
      push("agenda", line.slice(m[0].length));
      continue;
    }
    m = line.match(DECIDED_SENTENCE_RE);
    if (m) {
      push("decision", line);
      continue;
    }
    m = line.match(ACTION_SENTENCE_RE);
    if (m) {
      push("action", line);
      continue;
    }
  }
  return out;
}

// ── the deterministic guard over the minutes draft ───────────────────────

export type MeetingCheckId =
  "attendance_sourced" | "decisions_sourced" | "actions_sourced" | "actions_owned";
export type MeetingVerdict = "verified" | "stated" | "warning";

export interface MeetingCheck {
  id: MeetingCheckId;
  label: string;
  verdict: MeetingVerdict;
  detail: string;
}

const ATTENDANCE_SECTION_RE = /\battend(?:ee|ees|ance|ed)\b/i;
const DECISION_SECTION_RE = /\b(?:decision|decisions|decided|agreed|resolved)\b/i;
const ACTION_SECTION_RE = /\b(?:action|actions|to[- ]?do|next\s+steps?|follow[- ]?up)\b/i;

/** A heading-like line: short, no sentence punctuation, not a bullet. */
function isHeadingLike(line: string): boolean {
  const text = line
    .replace(/^#{1,6}\s*/, "")
    .replace(/[*_]/g, "")
    .trim();
  if (!text || text.length > 60) return false;
  if (/[.!?]$/.test(text)) return false;
  if (/^[-*•]/.test(text)) return false;
  return true;
}

/** The bullet items under the first section whose heading matches `word`. */
function sectionItems(draft: string, word: RegExp): string[] {
  const out: string[] = [];
  let inSection = false;
  for (const raw of draft.split(/\n/)) {
    const t = raw.trim();
    if (!t) continue;
    if (isHeadingLike(t)) {
      inSection = word.test(t);
      continue;
    }
    if (!inSection) continue;
    const item = t
      .replace(/^[-*•]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .trim();
    if (item) out.push(item);
  }
  return out;
}

const TRACE_STOP = new Set([
  "the",
  "and",
  "for",
  "with",
  "that",
  "this",
  "from",
  "into",
  "your",
  "their",
  "our",
  "not",
  "any",
  "all",
  "was",
  "were",
  "has",
  "have",
  "had",
  "been",
  "they",
  "them",
  "then",
  "than",
  "there",
  "here",
  "will",
  "would",
  "must",
  "should",
  "decision",
  "decided",
  "agreed",
  "approved",
  "confirmed",
  "attendance",
  "attended",
  "present",
  "joined",
  "everyone",
  "meeting",
  "minutes",
  "action",
  "actions",
  "owner",
  "owners",
  "agenda",
  "notes",
  "note",
  "next",
  "said",
  "say",
  "confirm",
  "confirming",
]);

function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) ?? []).filter(
    (w) => w.length >= 4 && !TRACE_STOP.has(w),
  );
}

/**
 * A line is traced when every one of its content words appears in the owner's
 * own words. "Move the launch to March" is traced for notes that say "we
 * decided to move the launch to March"; "Marcus to redesign the website" is
 * not, for notes that never mention Marcus, a redesign or a website.
 */
function traced(text: string, ownerText: string): boolean {
  const words = contentWords(text);
  if (!words.length) return true;
  const owner = ownerText.toLowerCase();
  return words.every((w) => owner.includes(w));
}

const NAME_STOP = new Set([
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "team",
  "manager",
  "management",
  "operations",
  "finance",
  "hr",
  "it",
  "owner",
  "supplier",
  "suppliers",
  "customer",
  "client",
  "weekly",
  "meeting",
  "minutes",
  "agenda",
  "action",
  "actions",
  "decision",
  "decisions",
  "notes",
  "note",
  "the",
  "this",
  "next",
  "open",
  "questions",
  "question",
  "yes",
  "no",
  "see",
  "note",
]);

/** Capitalised names in a line, minus months, days and document nouns. */
function namesIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?\b/g)) {
    const name = m[0].trim().replace(/[.,;:]+$/, "");
    const first = name.split(/\s+/)[0]?.toLowerCase() ?? "";
    if (name.length < 2 || NAME_STOP.has(first)) continue;
    out.push(name);
  }
  return [...new Set(out)];
}

const OWNED_ACTION_RE =
  /^(?:[A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)\s+(?:to\s+|will\s+|is\s+going\s+to\s+|is\s+responsible\s+for\s+|owns?|handles?|leads?|runs?|covers?)\b/i;
const OWNER_MARKER_RE =
  /\b(?:owner|owned\s+by|responsible|accountable|escalate\s+to)\s*:?\s*[A-Z][a-z]+/i;
const DASH_OWNER_RE = /(?:—|–|@)\s*[A-Z][a-z]+/;

/** An action names its owner when a person leads it ("Dana to send…", "Dana will…"). */
function actionHasOwner(item: string): boolean {
  return OWNED_ACTION_RE.test(item) || OWNER_MARKER_RE.test(item) || DASH_OWNER_RE.test(item);
}

/** A bracket already names the missing owner — the repair's own marker. */
const OWNER_BRACKET_RE = /\[(?:Owner to confirm|To confirm \(owner\))/i;

export function attendanceSourcedCheck(draft: string, ownerText: string): MeetingCheck {
  const items = sectionItems(draft, ATTENDANCE_SECTION_RE);
  if (!items.length) {
    return {
      id: "attendance_sourced",
      label: "Attendance sourced",
      verdict: "stated",
      detail: "No attendance section in the minutes — nothing to check.",
    };
  }
  const owner = ownerText.toLowerCase();
  const untraced: string[] = [];
  for (const item of items) {
    for (const n of namesIn(item)) {
      if (!owner.includes(n.toLowerCase())) untraced.push(n);
    }
  }
  if (untraced.length) {
    return {
      id: "attendance_sourced",
      label: "Attendance sourced",
      verdict: "warning",
      detail: `Not in the notes: ${[...new Set(untraced)].join(", ")}. Confirm who attended or take the name out — the minutes must not invent attendance.`,
    };
  }
  return {
    id: "attendance_sourced",
    label: "Attendance sourced",
    verdict: "verified",
    detail: "Every name in the attendance section appears in the notes.",
  };
}

export function decisionsSourcedCheck(draft: string, ownerText: string): MeetingCheck {
  const items = sectionItems(draft, DECISION_SECTION_RE);
  const untraced = items.filter((i) => !traced(i, ownerText));
  if (untraced.length) {
    return {
      id: "decisions_sourced",
      label: "Decisions sourced",
      verdict: "warning",
      detail: `Not in the notes: “${untraced[0].slice(0, 100)}”. Confirm the decision or take it out — the minutes must not record a decision nobody stated.`,
    };
  }
  if (!items.length) {
    return {
      id: "decisions_sourced",
      label: "Decisions sourced",
      verdict: "stated",
      detail: "No decisions section in the minutes — nothing to check.",
    };
  }
  return {
    id: "decisions_sourced",
    label: "Decisions sourced",
    verdict: "verified",
    detail: "Every decision in the minutes appears in the notes.",
  };
}

export function actionsSourcedCheck(draft: string, ownerText: string): MeetingCheck {
  const items = sectionItems(draft, ACTION_SECTION_RE);
  const untraced = items.filter((i) => !traced(i, ownerText));
  if (untraced.length) {
    return {
      id: "actions_sourced",
      label: "Actions sourced",
      verdict: "warning",
      detail: `Not in the notes: “${untraced[0].slice(0, 100)}”. Confirm the action or take it out — the minutes must not record an action nobody stated.`,
    };
  }
  if (!items.length) {
    return {
      id: "actions_sourced",
      label: "Actions sourced",
      verdict: "stated",
      detail: "No actions section in the minutes — nothing to check.",
    };
  }
  return {
    id: "actions_sourced",
    label: "Actions sourced",
    verdict: "verified",
    detail: "Every action in the minutes appears in the notes.",
  };
}

export function actionsOwnedCheck(draft: string): MeetingCheck {
  const items = sectionItems(draft, ACTION_SECTION_RE);
  const ownerless = items.filter((i) => !actionHasOwner(i) && !OWNER_BRACKET_RE.test(i));
  if (ownerless.length) {
    return {
      id: "actions_owned",
      label: "Actions owned",
      verdict: "warning",
      detail: `No stated owner: “${ownerless[0].slice(0, 100)}”. Every action needs a name against it — confirm who owns it or mark it as open.`,
    };
  }
  if (!items.length) {
    return {
      id: "actions_owned",
      label: "Actions owned",
      verdict: "stated",
      detail: "No actions section in the minutes — nothing to check.",
    };
  }
  return {
    id: "actions_owned",
    label: "Actions owned",
    verdict: "verified",
    detail: "Every action in the minutes has a stated owner.",
  };
}

/** All four meeting checks, in the order the owner reads them. */
export function meetingChecks(draft: string, ownerText: string): MeetingCheck[] {
  return [
    attendanceSourcedCheck(draft, ownerText),
    decisionsSourcedCheck(draft, ownerText),
    actionsSourcedCheck(draft, ownerText),
    actionsOwnedCheck(draft),
  ];
}

/** True when at least one check wants the owner's attention. */
export function hasMeetingWarning(checks: MeetingCheck[]): boolean {
  return checks.some((c) => c.verdict === "warning");
}

// ── the repair: strip what the source never said, mark what is open ──────

type MeetingSection = "attendees" | "decisions" | "actions";

function sectionForHeading(line: string): MeetingSection | null {
  if (ATTENDANCE_SECTION_RE.test(line)) return "attendees";
  if (DECISION_SECTION_RE.test(line)) return "decisions";
  if (ACTION_SECTION_RE.test(line)) return "actions";
  return null;
}

function clip(s: string, n: number): string {
  const t = s.trim().replace(/\s+/g, " ");
  return t.length > n ? t.slice(0, n).trim() : t;
}

const OPENQ_HEAD_LINE = "**Open questions to settle before this goes out:**";

function isOpenQuestionsHeading(line: string): boolean {
  const text = line
    .replace(/^#{1,6}\s*/, "")
    .replace(/[*_]/g, "")
    .trim();
  if (!text || text.length > 90 || /[.!?]$/.test(text)) return false;
  if (/^[-*•]/.test(text) || text.includes("[") || /\bsee\s+open\s+questions\b/i.test(text))
    return false;
  return /\bopen\s+questions?\b/i.test(text) || /\bpending\s+decisions?\b/i.test(text);
}

function ensureOpenQuestions(draft: string, notes: string[]): { text: string; added: boolean } {
  const lines = draft.split(/\n/);
  const at = lines.findIndex((l) => isOpenQuestionsHeading(l));
  const unique = [...new Set(notes)];
  if (at >= 0) {
    const present = lines.slice(at).join("\n");
    const missing = unique.filter((n) => !present.includes(n.trim()));
    if (!missing.length) return { text: draft, added: false };
    let insert = at + 1;
    while (insert < lines.length && !lines[insert].trim()) insert++;
    lines.splice(insert, 0, ...missing);
    return { text: lines.join("\n"), added: false };
  }
  // A clean draft with nothing to record stays byte-identical: the list is
  // where a removal is named, and there is no removal to name.
  if (!unique.length) return { text: draft, added: false };
  const body = unique;
  const trimmed = draft.replace(/\s+$/, "");
  return { text: `${trimmed}\n\n${OPENQ_HEAD_LINE}\n\n${body.join("\n")}\n`, added: true };
}

/**
 * The minutes as they may be relied on.
 *
 * An attendee, decision or action the notes never stated is removed and named
 * once in the open-questions list; an action with no stated owner keeps its
 * words and is marked "[Owner to confirm]". Idempotent: a clean draft comes
 * back byte-identical, and a repaired draft is not changed again.
 */
export function reconcileMeetingDraft(
  draft: string,
  ownerText = "",
): { text: string; settled: string[] } {
  const notes: string[] = [];
  const settled: string[] = [];
  const lines = draft.split(/\n/);
  const out: string[] = [];
  let section: MeetingSection | null = null;
  let sectionStart = -1;
  let sectionHadItems = false;
  let sectionKeptAny = false;

  const closeSection = () => {
    // A section whose every item was removed is not a section: drop the
    // heading too, so the minutes do not print an empty "## Attendees".
    if (section && sectionHadItems && !sectionKeptAny) out.splice(sectionStart, 1);
    section = null;
  };

  const record = (note: string, kind: string) => {
    if (!notes.includes(note)) notes.push(note);
    if (!settled.includes(kind)) settled.push(kind);
  };

  for (const raw of lines) {
    const t = raw.trim();
    if (!t) {
      out.push(raw);
      continue;
    }
    if (isHeadingLike(t)) {
      closeSection();
      section = sectionForHeading(t);
      sectionStart = out.length;
      sectionHadItems = false;
      sectionKeptAny = false;
      out.push(raw);
      continue;
    }
    if (!section) {
      out.push(raw);
      continue;
    }
    const item = t
      .replace(/^[-*•]\s+/, "")
      .replace(/^\d+[.)]\s+/, "")
      .trim();
    if (!item) {
      out.push(raw);
      continue;
    }
    sectionHadItems = true;
    if (section === "attendees") {
      if (!ownerText.trim()) {
        sectionKeptAny = true;
        out.push(raw);
        continue;
      }
      const owner = ownerText.toLowerCase();
      const untraced = namesIn(item).filter((n) => !owner.includes(n.toLowerCase()));
      if (untraced.length) {
        record(
          `- [To confirm (attendance): the minutes said “${clip(item, 100)}”. The notes do not record this attendance — confirm who attended before this goes out.]`,
          "attendance",
        );
        continue;
      }
      sectionKeptAny = true;
      out.push(raw);
      continue;
    }
    if (section === "decisions") {
      if (!ownerText.trim() || traced(item, ownerText)) {
        sectionKeptAny = true;
        out.push(raw);
        continue;
      }
      record(
        `- [To confirm (decision): the minutes said “${clip(item, 100)}”. The notes do not record this decision — confirm it before this goes out.]`,
        "decision",
      );
      continue;
    }
    // actions
    if (!ownerText.trim() || traced(item, ownerText)) {
      if (actionHasOwner(item) || OWNER_BRACKET_RE.test(item)) {
        sectionKeptAny = true;
        out.push(raw);
        continue;
      }
      record(
        `- [To confirm (owner): “${clip(item, 100)}” has no stated owner — name who owns it before this goes out.]`,
        "owner",
      );
      sectionKeptAny = true;
      out.push(`${raw} — [Owner to confirm]`);
      continue;
    }
    record(
      `- [To confirm (action): the minutes said “${clip(item, 100)}”. The notes do not record this action — confirm it before this goes out.]`,
      "action",
    );
  }
  closeSection();

  const questions = ensureOpenQuestions(out.join("\n"), notes);
  const allSettled = [...new Set([...settled, ...(questions.added ? ["open questions"] : [])])];
  return { text: questions.text, settled: allSettled };
}

// ── the source the checks trace against ──────────────────────────────────

/** The notes text behind a stored paper body (the BZMETA line is the read's metadata). */
function paperText(body: string): string {
  const nl = body.indexOf("\n");
  const first = nl === -1 ? body : body.slice(0, nl);
  return first.startsWith("BZMETA\t") ? body.slice(nl + 1) : body;
}

/**
 * The owner's own words for a meeting job: the newest paper's notes text, the
 * confirmed lines, and whatever the caller adds (the turn's message, the
 * persisted discovery answers). The draft is deliberately absent — a draft must
 * never become its own evidence.
 */
export async function meetingSourceText(
  sql: Sql,
  userId: string,
  jobId: string | null,
  extra: string[] = [],
): Promise<string> {
  const parts: string[] = [...extra];
  if (jobId) {
    const papers = await sql<{ body: string }>`
      SELECT body FROM buzzy_papers
      WHERE user_id = ${userId} AND job_id = ${jobId}
      ORDER BY created_at DESC, id DESC LIMIT 1
    `;
    if (papers.length) {
      const text = paperText(String(papers[0].body ?? ""));
      if (text.trim()) parts.push(text);
    }
    const facts = await sql<{ value: string }>`
      SELECT value FROM buzzy_paper_facts
      WHERE user_id = ${userId} AND job_id = ${jobId}
        AND status = 'confirmed' AND btrim(value) <> ''
      ORDER BY updated_at ASC
    `;
    for (const f of facts) parts.push(String(f.value ?? ""));
  }
  return parts.join("\n");
}
