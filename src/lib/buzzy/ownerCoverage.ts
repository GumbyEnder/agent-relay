/**
 * One owner reader for every journey that checks who is accountable for a step.
 *
 * The team-handover starter promises "Every step has an owner" (#201) and the
 * customer proposal's playbook already ran an owner check (#200). Two copies of
 * that reader would keep drifting apart — a table the bullet reader misses, a
 * placeholder it accepts — so the coverage check lives here once and both
 * journeys import it.
 *
 * It reads the DELIVERABLE (a rendered document or the settled note) and returns
 * a warning at most. It never blocks: the approval gate is the owner's decision.
 */

export interface OwnerCoverageResult {
  verdict: "verified" | "stated" | "warning";
  detail: string;
}

const OWNER_ATTACHED_RE =
  /(?:—|–|\s-\s)\s*[A-Z][a-zA-Z]+|\b(?:owner|owned\s+by|responsible|accountable)\b\s*(?::|is|was|=)\s*[A-Z@]|@[A-Za-z0-9_.-]+/i;
const OWNER_HEADER_RE = /^(?:owner|who|responsible|accountable|assigned\s+to)$/i;
const TABLE_SEPARATOR_RE = /^:?-{2,}:?$/;
const EMPTY_OWNER_CELL_RE = /^(?:[—–-]|\?|tbd|n\/a|\[owner\])$/i;
const STEP_HEADING_RE = /\b(?:steps?|checklist|actions?|procedure|routine|runbook|what\s+happens|sequence|ownership|responsibilit(?:y|ies))\b/i;
const OPENQ_HEADING_RE = /\b(?:open\s+questions?|pending\s+decisions?)\b/i;

interface TableOwnerCoverage {
  total: number;
  missing: string[];
}

/**
 * A markdown table with an Owner / Who / Responsible column: every data row is a
 * step, and its owner cell must name someone. A table without such a column is
 * not a step table and is left alone.
 */
function tableOwnerCoverage(lines: string[]): TableOwnerCoverage {
  const missing: string[] = [];
  let ownerCol = -1;
  let total = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith("|")) {
      ownerCol = -1;
      continue;
    }
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (!cells.length || cells.every((c) => TABLE_SEPARATOR_RE.test(c))) continue;
    if (ownerCol < 0) {
      // The first non-separator row is the header. Only a table that names an
      // owner column is a step table.
      ownerCol = cells.findIndex((c) => OWNER_HEADER_RE.test(c.replace(/[*_`]/g, "")));
      continue;
    }
    total++;
    const cell = (cells[ownerCol] ?? "").replace(/[*_`]/g, "").trim();
    if (!cell || EMPTY_OWNER_CELL_RE.test(cell)) missing.push(line.slice(0, 80));
  }
  return { total, missing };
}

const IMPERATIVE_RE =
  /^(?:review|confirm|send|reconcile|chase|check|verify|update|submit|prepare|draft|collect|record|escalate|notify|contact|order|place|file|complete|close|open|run|create|add|remove|schedule|follow|monitor|track|approve|sign|hand|brief|train|document|maintain|manage|coordinate|ensure|assess|compare|receive|issue|publish)\b/i;

const COLON_STOP = new Set([
  "owner", "owners", "owned", "deadline", "deadlines", "due", "dependency", "dependencies", "note", "notes",
  "priority", "status", "time", "date", "by", "before", "after", "review", "approval", "step",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "april", "may", "june", "july", "august", "september",
  "october", "november", "december",
  "insert", "name", "role", "location", "whether", "what", "who", "where", "when", "why", "how",
  "any", "risk", "risks", "escalation", "escalate", "decision", "decisions", "question", "questions",
  "supplier", "suppliers", "budget", "scope", "pending", "open", "frequency", "day", "days",
]);

/**
 * Does this step line name an owner? Accepts the shapes the model actually
 * writes: "Owner: Dana", "Owner is Dana", "— Dana", "@dana", and a bare
 * "Step title: Dana". The colon shape needs a name-like first word — ": Monday"
 * is a deadline, not an owner.
 */
export function hasOwner(line: string): boolean {
  if (OWNER_ATTACHED_RE.test(line)) return true;
  const re = /:\s*([A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})\b/g;
  for (const m of line.matchAll(re)) {
    const first = m[1].split(/\s+/)[0]?.toLowerCase() ?? "";
    if (first && !COLON_STOP.has(first)) return true;
  }
  return false;
}

/**
 * A numbered section heading ("1. Process Sequence and Ownership") is not a
 * numbered step: it is short, has no colon, names no owner and starts with no
 * verb. Shared by the owner and sequence checks so the two never disagree.
 */
export function isNumberedSectionHeading(line: string): boolean {
  const m = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
  if (!m) return false;
  const body = m[2].trim();
  if (!body || body.length > 70 || /[:;]/.test(body) || /[.!?]$/.test(body)) return false;
  // "4. Open Questions and Pending Decisions" is a heading even though it opens
  // with the imperative "Open".
  if (OPENQ_HEADING_RE.test(body)) return true;
  if (hasOwner(line)) return false;
  return !IMPERATIVE_RE.test(body);
}

interface HeadingMatch {
  section: "steps" | "other";
  step: boolean;
}

/**
 * A heading owns the bullets under it. A prose sentence is not a heading and
 * must not end the section, so anything that is long or punctuated returns null.
 */
function headingMatch(rawHeading: string): HeadingMatch | null {
  const heading = rawHeading
    .replace(/^[#>\s]+/, "")
    .replace(/[*_]/g, "")
    .replace(/^\s*\d+[.)]\s*/, "")
    .trim();
  if (!heading || heading.length > 80 || /[.!?]/.test(heading)) return null;
  // "Acceptance Record and Open Questions" is an open-questions heading; the old
  // start-anchored test missed it, so its bullets were counted as steps.
  if (OPENQ_HEADING_RE.test(heading)) return { section: "other", step: false };
  if (STEP_HEADING_RE.test(heading)) return { section: "steps", step: true };
  return { section: "other", step: false };
}

/**
 * Deterministic owner coverage over bullets, numbered items and owner-column
 * table rows. Placeholders do not count as an owner: "[Owner]" is the missing
 * fact, not the fact.
 *
 * Only step-shaped bullets count. A handover also lists risks and open
 * questions as bullets, and neither is a step; when the document has a Steps /
 * Checklist / Procedure heading, coverage is scoped to those sections. A
 * bracket-led bullet is a placeholder or an open question, never a step.
 *
 * A numbered section heading ("1. Process Sequence and Ownership") is not a
 * step even though it carries the same marker as a numbered step: it is short,
 * has no colon, names no owner and starts with no verb. Without that test the
 * heading was counted as an unowned step on the #201 complete walk.
 */
export function ownerAssignedCheck(draft: string): OwnerCoverageResult {
  const lines = draft.split(/\n/);
  const stepBullets: string[] = [];
  const otherBullets: string[] = [];
  let section: "steps" | "other" = "other";
  let sawStepHeading = false;
  for (const raw of lines) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const bullet = raw.match(/^\s*(?:([-*•])|(\d+)[.)])\s+(.*)$/);
    if (bullet) {
      const body = bullet[3].trim();
      const numbered = Boolean(bullet[2]);
      if (!body || body.length <= 8) continue;
      // A bullet that opens with a bracket is an open question / placeholder,
      // not a step. A numbered line is different: "[Step 5 description]: [Owner]"
      // is a step whose owner is a placeholder, and it must warn.
      if (!numbered && body.startsWith("[")) continue;
      const headingish = numbered && isNumberedSectionHeading(raw);
      if (headingish) {
        const applied = headingMatch(raw.replace(/^\s*\d+[.)]\s+/, ""));
        if (applied) {
          section = applied.section;
          if (applied.step) sawStepHeading = true;
        }
        continue;
      }
      (section === "steps" ? stepBullets : otherBullets).push(raw);
      continue;
    }
    if (trimmed.startsWith("|")) continue;
    // A heading owns the bullets under it; a prose sentence leaves it alone.
    const applied = headingMatch(trimmed);
    if (applied) {
      section = applied.section;
      if (applied.step) sawStepHeading = true;
    }
  }
  const stepLines = sawStepHeading ? stepBullets : [...stepBullets, ...otherBullets];
  const missingBullets = stepLines.filter((l) => !hasOwner(l));
  const table = tableOwnerCoverage(lines);
  const total = stepLines.length + table.total;
  const missing = missingBullets.length + table.missing.length;
  if (total === 0) {
    return { verdict: "stated", detail: "No step list to check for owners." };
  }
  return missing === 0
    ? { verdict: "verified", detail: `All ${total} steps name an owner.` }
    : {
        verdict: "warning",
        detail: `${missing} of ${total} steps have no owner against them — someone has to be accountable for each.`,
      };
}
