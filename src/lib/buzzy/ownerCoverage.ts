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

const OWNER_ATTACHED_RE = /(?:—|–|\s-\s)\s*[A-Z][a-zA-Z]+|owner\s*:|@[A-Za-z0-9_.-]+/i;
const OWNER_HEADER_RE = /^(?:owner|who|responsible|accountable|assigned\s+to)$/i;
const TABLE_SEPARATOR_RE = /^:?-{2,}:?$/;
const EMPTY_OWNER_CELL_RE = /^(?:[—–-]|\?|tbd|n\/a|\[owner\])$/i;
const STEP_HEADING_RE = /\b(?:steps?|checklist|actions?|procedure|routine|runbook|what\s+happens)\b/i;
const OPENQ_HEADING_RE = /^\s*(?:#{1,6}\s*)?(?:\*\*|__)?\s*open\s+questions?\b/i;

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

/**
 * Deterministic owner coverage over bullets, numbered items and owner-column
 * table rows. Placeholders do not count as an owner: "[Owner]" is the missing
 * fact, not the fact.
 *
 * Only step-shaped bullets count. A handover also lists risks and open
 * questions as bullets, and neither is a step; when the document has a Steps /
 * Checklist / Procedure heading, coverage is scoped to those sections. A
 * bracket-led bullet is a placeholder or an open question, never a step.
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
    const bullet = raw.match(/^\s*(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      const body = bullet[1].trim();
      if (!body || body.length <= 8 || body.startsWith("[")) continue;
      (section === "steps" ? stepBullets : otherBullets).push(raw);
      continue;
    }
    if (trimmed.startsWith("|")) continue;
    // A heading owns the bullets under it. A sentence leaves the section alone.
    const heading = trimmed.replace(/^[#>\s]+/, "").replace(/[*_]/g, "").trim();
    if (heading.length > 0 && heading.length <= 80 && !/[.!?]/.test(heading)) {
      if (OPENQ_HEADING_RE.test(trimmed)) section = "other";
      else if (STEP_HEADING_RE.test(heading)) {
        section = "steps";
        sawStepHeading = true;
      } else section = "other";
    }
  }
  const stepLines = sawStepHeading ? stepBullets : [...stepBullets, ...otherBullets];
  const missingBullets = stepLines.filter((l) => !OWNER_ATTACHED_RE.test(l));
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
