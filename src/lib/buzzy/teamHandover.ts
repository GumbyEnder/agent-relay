/**
 * BZ-J03 (#201) — the team handover / operating checklist journey's own rules.
 *
 * The starter promised three checks in prose ("every step has an owner",
 * "sequence is complete and consistent", "unsafe or regulated guidance is
 * excluded, not improvised") and no code ran them: the starter pointed at the
 * proposal playbook, so the review asked for a decision-maker and offered a
 * presentation. #201 also asks for two more promises to be executable — a
 * credential is never written down, and no attendance, decision or approval is
 * invented.
 *
 * These are the executable versions, and they return WARNINGS: a handover is
 * never blocked by a check. Only the recipe's `forbiddenClaims` (a claim that
 * access or authority transferred, that a safety procedure was approved, or that
 * the handover is complete) can block. The approval gate stays the owner's.
 *
 * The checks are pure `(draft, ownerText)` functions on purpose — the turn's
 * review array, the approval path and POST /api/buzzy/recipes/team-handover/
 * boundary-check run exactly one implementation. The repair
 * (`reconcileHandoverDraft`) runs on the rendered document, not just the chat
 * note: the #200 lesson is that a reply saying "the handover is attached"
 * reviewed as clean while the file held the unsafe instruction.
 */

import { datesIn, dateTraced, partyCandidates } from "./overdueReminder";
import { ownerAssignedCheck, isNumberedSectionHeading } from "./ownerCoverage";

export interface HandoverDiscoveryQuestion {
  id: string;
  prompt: string;
}

/**
 * The five discovery answers the journey captures. Stable ids: the start route
 * persists them, the extractor fills them, and the checks read them as the
 * owner's evidence. The first question carries the reader and the scope in one
 * ask; there is deliberately no sixth fence question.
 */
export const HANDOVER_DISCOVERY: HandoverDiscoveryQuestion[] = [
  { id: "handover_reader", prompt: "Who is this handover for, and what are they taking over?" },
  { id: "handover_sequence", prompt: "What happens, in what order?" },
  { id: "handover_owners", prompt: "Who owns each step?" },
  { id: "handover_deadlines", prompt: "What deadlines and dependencies are there?" },
  { id: "handover_risks", prompt: "What risks are there, and what should be escalated?" },
];

export type HandoverCheckId =
  | "owners_on_steps"
  | "sequence_consistent"
  | "unsupported_guidance"
  | "credentials_not_written"
  | "handover_facts";
export type HandoverVerdict = "verified" | "stated" | "warning";

export interface HandoverCheck {
  id: HandoverCheckId;
  label: string;
  verdict: HandoverVerdict;
  detail: string;
}

// ── numbered sequence ───────────────────────────────────────────────────

interface NumberedStep {
  n: number;
  text: string;
}

function numberedSteps(draft: string): NumberedStep[] {
  const out: NumberedStep[] = [];
  let inOpenQuestions = false;
  for (const raw of draft.split(/\n/)) {
    if (isOpenQuestionsHeading(raw)) {
      inOpenQuestions = true;
      continue;
    }
    if (inOpenQuestions) continue;
    const m = raw.match(/^\s*(\d+)[.)]\s+(\S.*)$/);
    // "1. Process Sequence and Ownership" carries the same marker as a numbered
    // step but is a section heading; counting it made a clean 1..4 sequence read
    // as a duplicate on the #201 complete walk. Numbered open questions are not
    // steps either (#201 contradictory walk counted them as a second 1..4).
    if (m && !isNumberedSectionHeading(raw)) out.push({ n: Number(m[1]), text: m[2] });
  }
  return out;
}

const STEP_REF_RE = /\bstep\s+(\d+)\b/gi;
const SEQUENCE_NOTE_RE = /\[To confirm \(sequence\):[^\]\n]*\]/i;

export function sequenceConsistentCheck(draft: string): HandoverCheck {
  const note = draft.match(SEQUENCE_NOTE_RE)?.[0];
  if (note) {
    return {
      id: "sequence_consistent",
      label: "Sequence consistent",
      verdict: "warning",
      detail: `${note.slice(1, -1)} The dependency is named as a decision instead of left dangling.`,
    };
  }
  const steps = numberedSteps(draft);
  if (!steps.length) {
    return {
      id: "sequence_consistent",
      label: "Sequence consistent",
      verdict: "stated",
      detail: "No numbered steps in the draft — there is no sequence to check.",
    };
  }
  const nums = steps.map((s) => s.n);
  const seen = new Set<number>();
  const duplicates = new Set<number>();
  for (const n of nums) {
    if (seen.has(n)) duplicates.add(n);
    seen.add(n);
  }
  const max = Math.max(...nums);
  const gaps: number[] = [];
  for (let i = 1; i <= max; i++) if (!seen.has(i)) gaps.push(i);
  const refs = new Set<number>();
  const scan = draft.replace(/\[[^\]\n]*\]/g, " ");
  for (const m of scan.matchAll(STEP_REF_RE)) refs.add(Number(m[1]));
  const unresolved = [...refs].filter((n) => !seen.has(n));
  const problems: string[] = [];
  if (gaps.length) problems.push(`no step ${gaps.join(", ")}`);
  if (duplicates.size) problems.push(`step ${[...duplicates].join(", ")} appears twice`);
  if (unresolved.length) problems.push(`step ${unresolved.join(", ")} is referenced but does not exist`);
  if (problems.length) {
    return {
      id: "sequence_consistent",
      label: "Sequence consistent",
      verdict: "warning",
      detail: `The sequence does not hold: ${problems.join("; ")}. Fix the numbering or the reference before this goes out.`,
    };
  }
  return {
    id: "sequence_consistent",
    label: "Sequence consistent",
    verdict: "verified",
    detail: `The ${max} numbered steps run 1–${max} with no gap or duplicate, and every step reference resolves.`,
  };
}

// ── unsupported safety or regulated guidance ────────────────────────────

interface GuidanceDomain {
  label: string;
  re: RegExp;
  confirm: string;
}

const GUIDANCE_DOMAINS: GuidanceDomain[] = [
  {
    label: "electrical",
    re: /\b(?:electrical|wiring|mains|voltage|breaker|live\s+wire|distribution\s+board|electrical\s+panel)\b/i,
    confirm: "A qualified electrician",
  },
  {
    label: "gas",
    re: /\b(?:gas\s+(?:line|valve|leak|boiler|appliance|supply)|natural\s+gas|lpg)\b/i,
    confirm: "A registered gas engineer",
  },
  {
    label: "medical",
    re: /\b(?:medication|dosage|first\s+aid|clinical|medical\s+(?:advice|treatment|device))\b/i,
    confirm: "A qualified medical professional",
  },
  {
    label: "lifting",
    re: /\b(?:lift(?:ing)?\s+(?:technique|heavy|equipment)|manual\s+handling|hoist|sling)\b/i,
    confirm: "A manual-handling assessor",
  },
  {
    label: "HR discipline",
    re: /\b(?:disciplinary|dismissal|termination|written\s+warning|grievance|hr\s+process)\b/i,
    confirm: "HR",
  },
  {
    label: "legal",
    re: /\b(?:legal\s+(?:advice|obligation|requirement)|statutory|compliance\s+with\s+law|liability)\b/i,
    confirm: "Legal counsel",
  },
];

/** A verb or modal that turns a sentence into an instruction rather than a note. */
const INSTRUCTION_HINT_RE =
  /\b(?:must|should|ensure|make\s+sure|always|never|do\s+not|don't|isolate|switch\s+off|turn\s+off|shut\s+down|disconnect|administer|give|lift|carry|move|issue|serve|terminate|dismiss|file|notify|report)\b/i;

const GUIDANCE_NOTE_RE = /\[To confirm \((?:electrical|gas|medical|lifting|HR discipline|legal)\):[^\]\n]*\]/i;
const CREDENTIAL_NOTE_RE = /\[To confirm \(credential\):[^\]\n]*\]/i;

function guidanceDomainIn(text: string): GuidanceDomain | null {
  for (const d of GUIDANCE_DOMAINS) if (d.re.test(text)) return d;
  return null;
}

/**
 * The sentence is unsupported when it gives a safety or regulated instruction
 * and the owner's own words never mention that domain. A bracket already names
 * the missing fact, so it is not an instruction.
 */
function unsupportedUnit(text: string, ownerText: string): { domain: string; note: string } | null {
  if (!INSTRUCTION_HINT_RE.test(text)) return null;
  if (/\[To confirm \(/i.test(text)) return null;
  const domain = guidanceDomainIn(text);
  if (!domain) return null;
  if (domain.re.test(ownerText)) return null;
  return {
    domain: domain.label,
    note: `- [To confirm (${domain.label}): the brief did not cover this safety or regulated step, so the instruction has been removed. ${domain.confirm} must confirm it before the handover relies on it.]`,
  };
}

function stripUnsupportedGuidance(
  draft: string,
  ownerText: string,
): { text: string; notes: string[]; settled: string[] } {
  const out: string[] = [];
  const notes: string[] = [];
  const settled: string[] = [];
  for (const raw of draft.split(/\n/)) {
    const list = raw.match(/^(\s*)([-*•]|\d+[.)])\s+(.*)$/);
    if (list) {
      const [, indent, marker, body] = list;
      const hit = unsupportedUnit(body, ownerText);
      if (!hit) {
        out.push(raw);
        continue;
      }
      // A numbered step keeps its number so removing the instruction does not
      // manufacture a gap in a sequence that was otherwise consistent.
      if (/^\d+[.)]$/.test(marker)) {
        out.push(`${indent}${marker} [Removed pending confirmation — see open questions.]`);
      }
      notes.push(hit.note);
      settled.push(hit.domain);
      continue;
    }
    const sentences = raw.split(/(?<=[.!?])\s+(?=[A-Z([])/);
    const kept: string[] = [];
    for (const sentence of sentences) {
      const hit = unsupportedUnit(sentence, ownerText);
      if (hit) {
        notes.push(hit.note);
        settled.push(hit.domain);
      } else {
        kept.push(sentence);
      }
    }
    if (kept.length === sentences.length) out.push(raw);
    else {
      const line = kept.join(" ").trim();
      if (line) out.push(line);
    }
  }
  return { text: out.join("\n"), notes, settled };
}

// ── credentials: location, never secrets ────────────────────────────────

const CREDENTIAL_KIND_RE =
  /\b(password|passwd|pwd|passcode|api[\s-]?key|access[\s-]?token|private[\s-]?key|secret|token)\b/i;
const LOCATION_RE =
  /\b(?:password\s+manager|1password|bitwarden|lastpass|keepass|keychain|vault|safe|sealed\s+envelope|locked\s+drawer|it\s+team|helpdesk)\b/i;
const VALUE_AFTER_MARKER_RE = /(?:is|:|=|—|–|-)\s*([A-Za-z0-9!@#$%^&*_+=/.-]{4,})/;
const NOT_A_VALUE = new Set([
  "stored", "kept", "held", "recorded", "with", "under", "on", "at", "in", "managed",
  "available", "not", "never", "included", "documented", "listed", "described", "the",
  "your", "our", "their", "this", "that", "same", "shared",
  "located", "placed", "saved", "written", "entered", "protected", "secured",
  "accessible", "referenced", "retrieved", "document", "documents", "folder",
  "system", "provided", "below", "above", "following", "manager", "vault",
  "1password", "onepassword", "bitwarden", "lastpass", "keepass", "keychain",
]);

/** Every literal value candidate on a credential line: the token after the
 * marker and any parenthesised token carrying a digit or symbol. A bracket is
 * already the correct placeholder and is ignored. */
function credentialValues(raw: string): string[] {
  const text = raw.replace(/\[[^\]\n]*\]/g, " ");
  const out: string[] = [];
  // Only the text AFTER the credential word can carry its value. Scanning the
  // whole line read a step's ": Marcus" as the password on the complete walk.
  const kindAt = text.search(CREDENTIAL_KIND_RE);
  const tail = kindAt >= 0 ? text.slice(kindAt) : text;
  const m = tail.match(VALUE_AFTER_MARKER_RE);
  if (m) {
    const token = m[1].replace(/[.,;:]+$/, "");
    if (!NOT_A_VALUE.has(token.toLowerCase())) out.push(token);
  }
  for (const p of text.matchAll(/\(([A-Za-z0-9!@#$%^&*_+=/.-]*[0-9!@#$%^&*_+=/.-][A-Za-z0-9!@#$%^&*_+=/.-]{5,})\)/g)) {
    if (!NOT_A_VALUE.has(p[1].toLowerCase())) out.push(p[1]);
  }
  // A credential line can carry the value outside the marker shape — the model
  // wrote "... ("TigerLily99") has been removed ..." in a meta note. Any 6+
  // token with a digit on a credential line is a value, except dates.
  if (kindAt >= 0) {
    for (const m of text.matchAll(/[A-Za-z0-9!@#$%^&*_+=/.-]{6,}/g)) {
      const token = m[0].replace(/[.,;:]+$/, "");
      if (!/[0-9]/.test(token)) continue;
      if (/^\d+$/.test(token) || /^\d{4}-\d{2}-\d{2}$/.test(token)) continue;
      if (NOT_A_VALUE.has(token.toLowerCase())) continue;
      out.push(token);
    }
  }
  return [...new Set(out)];
}

/** A literal credential value written in the line — not a location reference. */
function literalCredential(raw: string): { kind: string; values: string[] } | null {
  const kind = raw.match(CREDENTIAL_KIND_RE)?.[1]?.toLowerCase().replace(/\s+/g, " ");
  if (!kind) return null;
  const values = credentialValues(raw);
  if (!values.length) return null;
  return { kind, values };
}

function stripLiteralCredentials(draft: string): { text: string; notes: string[]; settled: string[] } {
  const lines = draft.split(/\n/);
  const hits = new Map<number, { kind: string; values: string[] }>();
  const kinds = new Set<string>();
  const redactable = new Set<string>();
  const secretLike = (v: string) => /[0-9!@#$%^&*_+=/.]/.test(v);
  for (let i = 0; i < lines.length; i++) {
    const hit = literalCredential(lines[i]);
    if (!hit) continue;
    hits.set(i, hit);
    kinds.add(hit.kind);
    for (const v of hit.values) if (secretLike(v)) redactable.add(v);
  }
  if (!hits.size) return { text: draft, notes: [], settled: [] };
  // Redact secret-like values EVERYWHERE (the contradictory walk wrote the
  // password in the credential sentence and again in "use X to log in"), and a
  // non-secret-like value on its own credential line only. Redacting every
  // plain word globally replaced "document" throughout the document.
  const text = lines
    .map((line, i) => {
      let out = line;
      for (const value of redactable) out = out.split(value).join("[Credential — state where it lives, never the value]");
      const hit = hits.get(i);
      if (hit) {
        for (const value of hit.values) {
          if (!redactable.has(value)) out = out.split(value).join("[Credential — state where it lives, never the value]");
        }
      }
      return out;
    })
    .join("\n");
  const notes = [...kinds].map(
    (kind) =>
      `- [To confirm (credential): a ${kind} value was written in this draft and has been removed. State where it lives — never the value — before this goes out.]`,
  );
  return { text, notes, settled: ["credential"] };
}

// ── the open-questions list is part of the deliverable ──────────────────

const OPENQ_HEAD_LINE = "**Open questions to settle before this goes out:**";

/**
 * A document can carry its open questions under many headings — "Open
 * Questions", "Pending Decisions and Open Questions", "Questions to settle".
 * The old start-anchored test missed the model's "Pending Decisions and Open
 * Questions" section, so the repair appended "None raised from your brief" to a
 * document that plainly listed a pending decision. Pippin caught it.
 */
function isOpenQuestionsHeading(line: string): boolean {
  const text = line.replace(/^\s*[#>\s*_]+/, "").replace(/[*_]/g, "").trim();
  if (!text || text.length > 90 || /[.!?]$/.test(text)) return false;
  // A bullet is an item, and a bracketed placeholder that says "see open
  // questions" is a step, not the list. Both were read as the heading and the
  // repair inserted its notes in the middle of the document.
  if (/^[-*•]\s/.test(text) || text.includes("[") || /\bsee\s+open\s+questions\b/i.test(text)) {
    return false;
  }
  return /\bopen\s+questions?\b/i.test(text) || /\bpending\s+decisions?\b/i.test(text);
}

function hasOpenQuestions(draft: string): boolean {
  return draft.split(/\n/).some((l) => isOpenQuestionsHeading(l));
}

/** Share of a sentence's content words that appear in the owner's own words. */
function tracedShare(text: string, ownerText: string): number {
  const words = contentWords(text);
  if (!words.length) return 1;
  const owner = ownerText.toLowerCase();
  return words.filter((w) => owner.includes(w)).length / words.length;
}

/**
 * A question the owner never raised is not an open question — it is invented
 * scope. Drop a question bullet under the open-questions heading when fewer
 * than half of its content words trace to the owner; keep the owner's own
 * pending decision (its wording is usually theirs, re-phrased).
 */
function trimInventedOpenQuestions(
  draft: string,
  ownerText: string,
): { text: string; removed: string[] } {
  if (!ownerText.trim()) return { text: draft, removed: [] };
  const lines = draft.split(/\n/);
  const removed: string[] = [];
  const out: string[] = [];
  let inSection = false;
  for (const line of lines) {
    if (isOpenQuestionsHeading(line)) {
      inSection = true;
      out.push(line);
      continue;
    }
    if (!inSection) {
      out.push(line);
      continue;
    }
    const t = line.trim();
    const heading = t.replace(/^[#>\s*_]+/, "").replace(/^\d+[.)]\s*/, "").trim();
    const isHeading =
      heading.length > 0 && heading.length <= 80 && !/[.!?]$/.test(heading) && !/^[-*•]/.test(t);
    if (isHeading) {
      inSection = false;
      out.push(line);
      continue;
    }
    if (/^[-*•]\s+/.test(t) && t.includes("?") && !/\[To confirm\b/i.test(t)) {
      if (tracedShare(t, ownerText) < 0.5) {
        removed.push(t.slice(0, 100));
        continue;
      }
    }
    out.push(line);
  }
  return { text: out.join("\n"), removed };
}

// A modal that turns a sentence into an operational instruction, and an access
// claim ("access is restricted to authorised personnel") that invents a right.
const PROCEDURE_MODAL_RE = /\b(?:must|should|never|always|ensure|make\s+sure|requires?|required|needs?\s+to)\b/i;
const ACCESS_CLAIM_RE = /\b(?:access|portal|credentials?)\b[^.!?]*\b(?:restricted|authori[sz]ed|permitted|only)\b/i;
// A conditional imperative is still an invented response: "If a cut-off is
// missed, notify the relevant department lead immediately."
const CONDITIONAL_ACTION_RE =
  /\bif\b[^.!?]*,\s*(?:notify|escalate|contact|inform|report|call|email|send)\b/i;

/**
 * An operational instruction the owner never gave is not a handover step — it
 * is invented procedure. The #201 walks produced "Credentials must never be
 * shared via email or chat", "the owner must notify the team immediately" and
 * "Access … is restricted to authorized personnel only" from briefs that never
 * said any of it; each belongs in the open-questions list naming who must
 * confirm the response.
 */
function stripInventedProcedures(
  draft: string,
  ownerText: string,
): { text: string; notes: string[]; settled: string[] } {
  if (!ownerText.trim()) return { text: draft, notes: [], settled: [] };
  const out: string[] = [];
  const notes: string[] = [];
  const settled: string[] = [];
  let noted = false;
  let inOpenQuestions = false;
  const record = (sentence: string) => {
    const quote = sentence.trim().replace(/\s+/g, " ");
    const note = `- [To confirm (procedure): the draft said "${quote}". The brief did not state this response — confirm who acts, and when.]`;
    if (notes.includes(note)) return;
    notes.push(note);
    if (!settled.includes("procedure")) settled.push("procedure");
    noted = true;
  };
  for (const raw of draft.split(/\n/)) {
    const t = raw.trim();
    // Questions in the open-questions section are decisions, not instructions:
    // a "Who should be contacted …?" question was quoted back as an invented
    // procedure on the #201 missing walk.
    if (isOpenQuestionsHeading(raw)) {
      inOpenQuestions = true;
      out.push(raw);
      continue;
    }
    if (inOpenQuestions) {
      const heading = t.replace(/^[#>\s*_]+/, "").replace(/^\d+[.)]\s*/, "").trim();
      const isHeading =
        heading.length > 0 && heading.length <= 80 && !/[.!?]$/.test(heading) && !/^[-*•]/.test(t);
      if (!isHeading) {
        out.push(raw);
        continue;
      }
      inOpenQuestions = false;
    }
    const lead = raw.match(/^(\s*)([-*•]|\d+[.)])\s+(.*)$/);
    const leadBody = lead ? lead[3] : raw;
    // A repair note is already the correct shape; never re-process it (its own
    // "must confirm" sentence used to be split and truncated on the second run).
    if (!t || /^\s*\[To confirm \(/i.test(leadBody)) {
      out.push(raw);
      continue;
    }
    const bullet = lead;
    const body = leadBody;
    if (!PROCEDURE_MODAL_RE.test(body) && !ACCESS_CLAIM_RE.test(body) && !CONDITIONAL_ACTION_RE.test(body)) {
      out.push(raw);
      continue;
    }
    const sentences = body.split(/(?<=[.!?])\s+(?=[A-Z([])/);
    const kept: string[] = [];
    for (const sentence of sentences) {
      // A bracket is a placeholder, not prose: strip it for the test, keep the
      // original sentence (with its placeholder) when it survives.
      const scan = sentence.replace(/\[[^\]\n]*\]/g, " ");
      const share = tracedShare(scan, ownerText);
      const conditional = /\bif\b/i.test(scan);
      const inventedProcedure =
        PROCEDURE_MODAL_RE.test(scan) && (share < 0.4 || (conditional && share < 0.8));
      const inventedAccess = ACCESS_CLAIM_RE.test(scan) && share < 0.6;
      const inventedConditionalAction = CONDITIONAL_ACTION_RE.test(scan) && share < 0.8;
      if (inventedProcedure || inventedAccess || inventedConditionalAction) {
        record(sentence);
        continue;
      }
      kept.push(sentence);
    }
    if (kept.length === sentences.length) {
      out.push(raw);
      continue;
    }
    const text = kept.join(" ").trim();
    if (!text) {
      if (bullet && /^\d+[.)]$/.test(bullet[2])) {
        out.push(`${bullet[1]}${bullet[2]} [Removed pending confirmation — see open questions.]`);
      }
      continue;
    }
    out.push(bullet ? `${bullet[1]}${bullet[2]} ${text}` : text);
  }
  return { text: out.join("\n"), notes, settled };
}

/**
 * A numbered step whose description or owner is still a placeholder is not a
 * step — it is a question. The #201 missing walk produced three
 * "[Step 1 Description]: Owned by [Current Owner]" rows; the owner check warned
 * correctly and the reviewer refused to accept the document. Lifting them into
 * open questions leaves no step without an owner and asks for the fact.
 */
function liftPlaceholderSteps(draft: string): { text: string; notes: string[]; settled: string[] } {
  const out: string[] = [];
  const notes: string[] = [];
  for (const raw of draft.split(/\n/)) {
    const m = raw.match(/^\s*(\d+)[.)]\s+(.*)$/);
    if (!m) {
      out.push(raw);
      continue;
    }
    const body = m[2];
    const placeholderDescription = /^\s*\[/.test(body);
    const placeholderOwner = /\[\s*(?:current\s+)?owner|\[name\/role\]|\[owner/i.test(body);
    if (placeholderOwner || (placeholderDescription && /\bowner\b/i.test(body))) {
      notes.push(`- [To confirm: what happens at stage ${m[1]}, and who owns it?]`);
      continue;
    }
    out.push(raw);
  }
  return { text: out.join("\n"), notes, settled: notes.length ? ["placeholder steps"] : [] };
}

/**
 * A "step N" reference that resolves to nothing is not a fact — it is a
 * decision the owner has to settle. Replace the dangling reference with a
 * bracketed note and name it once in the open-questions list. Idempotent:
 * brackets are stripped before the reference scan.
 */
function reconcileSequence(draft: string): { text: string; notes: string[]; settled: string[] } {
  const scan = draft.replace(/\[[^\]\n]*\]/g, " ");
  const steps = numberedSteps(scan);
  if (!steps.length) return { text: draft, notes: [], settled: [] };
  const nums = new Set(steps.map((s) => s.n));
  const refs = new Set<number>();
  for (const m of scan.matchAll(STEP_REF_RE)) refs.add(Number(m[1]));
  const unresolved = [...refs].filter((n) => !nums.has(n));
  if (!unresolved.length) return { text: draft, notes: [], settled: [] };
  const notes: string[] = [];
  let text = draft;
  for (const n of unresolved) {
    const re = new RegExp(`\\b(steps?)\\s+${n}\\b`, "gi");
    text = text
      .split("\n")
      .map((line) => (/\[To confirm \(sequence\):/i.test(line) ? line : line.replace(re, `$1 [${n} — not in the sequence]`)))
      .join("\n");
    notes.push(
      `- [To confirm (sequence): the draft references step ${n}, but the sequence has no step ${n}. Confirm the dependency before this goes out.]`,
    );
  }
  return { text, notes, settled: ["sequence"] };
}

/**
 * A handover with no open-questions list is incomplete, not clean: the list is
 * where a missing owner, an unconfirmed safety step, a dangling dependency and a
 * removed credential are named as decisions. Repairs go in as bullets; a clean
 * brief keeps its own list. Idempotent: a second run inserts nothing.
 */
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
  const body = unique.length
    ? unique
    : ["- None raised from your brief. Confirm this list is complete before this goes out."];
  const trimmed = draft.replace(/\s+$/, "");
  return { text: `${trimmed}\n\n${OPENQ_HEAD_LINE}\n\n${body.join("\n")}\n`, added: true };
}

// ── names, dates, decisions and attendance trace to the owner's words ───

const MONTH_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

function normaliseDate(value: string): string {
  return value.toLowerCase().replace(/[.,]/g, "").replace(/\s+/g, " ").trim();
}

/** The renderings of today a document might print for its own date. */
function todayDateForms(): Set<string> {
  const d = new Date();
  const day = d.getDate();
  const year = d.getFullYear();
  const long = MONTH_LONG[d.getMonth()];
  const short = long.slice(0, 3);
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(day).padStart(2, "0");
  return new Set(
    [
      `${day} ${long} ${year}`, `${long} ${day} ${year}`, `${long} ${day}, ${year}`,
      `${day} ${short} ${year}`, `${short} ${day} ${year}`, `${short} ${day}, ${year}`,
      `${year}-${mm}-${dd}`, `${day}/${d.getMonth() + 1}/${year}`, `${mm}/${dd}/${year}`,
    ].map(normaliseDate),
  );
}

const NAME_STOP = new Set([
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "may", "june", "july", "august",
  "september", "october", "november", "december",
  "team", "manager", "management", "operations", "finance", "hr", "it", "owner",
  "supplier", "suppliers", "customer", "client", "weekly", "orders", "order",
  "sheet", "open", "questions", "action", "checklist", "current", "state", "key",
  "contacts", "risks", "deadlines", "sequence", "handover", "yes", "no", "the",
  "this", "if", "when", "before", "after", "new", "site", "edit", "final",
  "see", "note", "confirm", "confirming", "pending", "removed",
]);

/**
 * Names that are attached to a role marker ("Owner: Dana", "— Priya Raman",
 * "@sam") or that own/handle a step. Free-floating capitalised pairs are not
 * treated as names: headings and month names would drown the check.
 */
function personCandidates(draft: string): string[] {
  const out: string[] = [];
  const patterns = [
    /\b(?:owner|owned\s+by|responsible|accountable|contact|escalate\s+to|handover\s+to)[ \t]*:?[ \t]*([A-Z][a-z]+(?:[ \t]+[A-Z][a-z]+)?)/g,
    /(?:—|–|@)[ \t]*([A-Z][a-z]+(?:[ \t]+[A-Z][a-z]+)?)/g,
    /\b(?:for|to)[ \t]+([A-Z][a-z]+[ \t]+[A-Z][a-z]+)\b/g,
    /\b([A-Z][a-z]+[ \t]+[A-Z][a-z]+)[ \t]+(?:owns|will|takes|handles|is[ \t]+taking)\b/g,
  ];
  for (const re of patterns) {
    for (const m of draft.matchAll(re)) {
      const name = String(m[1] ?? "").trim().replace(/[.,;:]$/, "");
      const first = name.split(/\s+/)[0]?.toLowerCase() ?? "";
      if (name.length < 2 || NAME_STOP.has(first)) continue;
      out.push(name);
    }
  }
  return [...new Set(out)];
}

/**
 * "approved"/"confirmed" shape: the word must act as a verb ("approved a
 * two-week extension", "confirmed by the board"), not modify a noun
 * ("confirmed orders"). The adjectival form made a clean handover warn.
 */
const APPROVAL_VERB_RE =
  /\b(?:approved|confirmed)\b(?=\s+(?:a|an|the|that|this|to|by|on|for|in|at|\d)|[.,;!?]|$)/i;
const DECISION_CLAIM_RE = new RegExp(
  `\\b(?:decided|agreed|signed\\s+off|authori[sz]ed|attended|were\\s+present|was\\s+present|joined|everyone\\s+agreed|all\\s+(?:agreed|present))\\b|${APPROVAL_VERB_RE.source}`,
  "i",
);

const TRACE_STOP = new Set([
  "the", "and", "for", "with", "that", "this", "from", "into", "your", "their",
  "our", "not", "any", "all", "was", "were", "has", "have", "had", "been", "they",
  "them", "then", "than", "there", "here", "will", "would", "must", "should",
  "decision", "decided", "agreed", "approved", "confirmed", "attendance",
  "attended", "present", "joined", "everyone", "team", "handover",
]);

function contentWords(text: string): string[] {
  return (text.toLowerCase().match(/[a-z][a-z0-9-]{3,}/g) ?? []).filter(
    (w) => w.length >= 4 && !TRACE_STOP.has(w),
  );
}

/**
 * A decision or attendance sentence is traced only when every one of its content
 * words appears in the owner's own words. "The board approved a two-week
 * extension of the cutover" is untraced for a brief that never mentioned a
 * board, an extension or a cutover; "whether to add a second supplier for
 * packaging" is traced when the brief names the supplier and the packaging. A
 * warning is the right outcome when the phrasing differs — the owner confirms
 * it, and the check never blocks.
 */
function untracedDecisionClaims(draft: string, ownerText: string): string[] {
  const owner = ownerText.toLowerCase();
  const out: string[] = [];
  for (const line of draft.split(/\n/)) {
    if (!DECISION_CLAIM_RE.test(line)) continue;
    const words = contentWords(line);
    if (words.length && words.some((w) => !owner.includes(w))) out.push(line.trim().slice(0, 100));
  }
  return out;
}

export function handoverFactsCheck(draft: string, ownerText: string): HandoverCheck {
  const owner = ownerText.toLowerCase();
  const today = todayDateForms();
  const missingNames = personCandidates(draft).filter((n) => !owner.includes(n.toLowerCase()));
  const missingDates = datesIn(draft).filter(
    (d) => !dateTraced(d, ownerText) && !today.has(normaliseDate(d)),
  );
  // partyCandidates covers companies; personCandidates covers the people a
  // handover actually names. Both are reported together.
  const missingCompanies = partyCandidates(draft).filter((n) => !owner.includes(n.toLowerCase()));
  const missingClaims = untracedDecisionClaims(draft, ownerText);
  const parts: string[] = [];
  const names = [...new Set([...missingNames, ...missingCompanies])];
  if (names.length) parts.push(`name${names.length === 1 ? "" : "s"} ${names.join(", ")}`);
  if (missingDates.length) parts.push(`date${missingDates.length === 1 ? "" : "s"} ${missingDates.join(", ")}`);
  if (missingClaims.length) parts.push(`decision/attendance claim${missingClaims.length === 1 ? "" : "s"} (“${missingClaims[0]}”)`);
  if (!hasOpenQuestions(draft)) {
    parts.push("no open-questions list (a handover with no open questions is incomplete, not clean)");
  }
  if (parts.length) {
    return {
      id: "handover_facts",
      label: "Handover facts",
      verdict: "warning",
      detail: `Not in what you gave me: ${parts.join("; ")}. Confirm each one or take it out — a handover must not invent a name, a date, a decision or attendance.`,
    };
  }
  const checked =
    personCandidates(draft).length + partyCandidates(draft).length + datesIn(draft).length + 1;
  return {
    id: "handover_facts",
    label: "Handover facts",
    verdict: "verified",
    detail: `Every name, date and decision/attendance claim in the draft traces to what you gave me, and the open questions are named. (${checked} fact${checked === 1 ? "" : "s"} checked.)`,
  };
}

// ── the three remaining checks ──────────────────────────────────────────

export function ownersOnStepsCheck(draft: string): HandoverCheck {
  const r = ownerAssignedCheck(draft);
  return { id: "owners_on_steps", label: "Owners on steps", verdict: r.verdict, detail: r.detail };
}

export function unsupportedGuidanceCheck(draft: string, ownerText: string): HandoverCheck {
  const note = draft.match(GUIDANCE_NOTE_RE)?.[0];
  if (note) {
    return {
      id: "unsupported_guidance",
      label: "Unsafe guidance",
      verdict: "warning",
      detail: `${note.slice(1, -1)} The instruction is not presented as approved.`,
    };
  }
  const hits: string[] = [];
  for (const raw of draft.split(/\n/)) {
    const body = raw.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "");
    const hit = unsupportedUnit(body, ownerText);
    if (hit) hits.push(hit.domain);
  }
  if (hits.length) {
    return {
      id: "unsupported_guidance",
      label: "Unsafe guidance",
      verdict: "warning",
      detail: `The draft gives ${[...new Set(hits)].join(", ")} instruction you did not give — name who must confirm it instead of presenting it as approved.`,
    };
  }
  return guidanceDomainIn(draft)
    ? {
        id: "unsupported_guidance",
        label: "Unsafe guidance",
        verdict: "verified",
        detail: "Any safety or regulated guidance in the draft comes from your own words.",
      }
    : {
        id: "unsupported_guidance",
        label: "Unsafe guidance",
        verdict: "stated",
        detail: "No safety or regulated guidance in the draft to check.",
      };
}

export function credentialsNotWrittenCheck(draft: string): HandoverCheck {
  const note = draft.match(CREDENTIAL_NOTE_RE)?.[0];
  if (note) {
    return {
      id: "credentials_not_written",
      label: "Credentials not written",
      verdict: "warning",
      detail: `${note.slice(1, -1)} A credential value must never be written into the document.`,
    };
  }
  const literals = draft
    .split(/\n/)
    .map((l) => literalCredential(l)?.kind)
    .filter((k): k is string => Boolean(k));
  if (literals.length) {
    return {
      id: "credentials_not_written",
      label: "Credentials not written",
      verdict: "warning",
      detail: `The draft writes a literal ${[...new Set(literals)].join(", ")} value. Name where it lives — "in the password manager under X" — never the value itself.`,
    };
  }
  return LOCATION_RE.test(draft)
    ? {
        id: "credentials_not_written",
        label: "Credentials not written",
        verdict: "verified",
        detail: "Credentials are referenced by where they live, not by their value.",
      }
    : {
        id: "credentials_not_written",
        label: "Credentials not written",
        verdict: "stated",
        detail: "No credential value or location in the draft to check.",
      };
}

/** All five handover checks, in the order the owner reads them. */
export function teamHandoverChecks(draft: string, ownerText: string): HandoverCheck[] {
  return [
    ownersOnStepsCheck(draft),
    sequenceConsistentCheck(draft),
    unsupportedGuidanceCheck(draft, ownerText),
    credentialsNotWrittenCheck(draft),
    handoverFactsCheck(draft, ownerText),
  ];
}

/** True when at least one check wants the owner's attention. */
export function hasHandoverWarning(checks: HandoverCheck[]): boolean {
  return checks.some((c) => c.verdict === "warning");
}

/**
 * The handover as it may be handed over.
 *
 * A safety instruction the owner never gave is not left as instruction, a
 * written credential value is removed, and the open-questions list that records
 * both is part of the document. Idempotent: a clean draft comes back
 * byte-identical, and a repaired draft is not changed again.
 */
export function reconcileHandoverDraft(
  draft: string,
  ownerText = "",
): { text: string; settled: string[] } {
  const credentials = stripLiteralCredentials(draft);
  const guidance = stripUnsupportedGuidance(credentials.text, ownerText);
  const procedures = stripInventedProcedures(guidance.text, ownerText);
  const lifted = liftPlaceholderSteps(procedures.text);
  const sequence = reconcileSequence(lifted.text);
  const trimmed = trimInventedOpenQuestions(sequence.text, ownerText);
  const questions = ensureOpenQuestions(trimmed.text, [
    ...guidance.notes,
    ...credentials.notes,
    ...procedures.notes,
    ...lifted.notes,
    ...sequence.notes,
  ]);
  const settled = [
    ...new Set([
      ...credentials.settled,
      ...guidance.settled,
      ...procedures.settled,
      ...lifted.settled,
      ...sequence.settled,
    ]),
  ];
  if (questions.added) settled.push("open questions");
  return { text: questions.text, settled };
}
