/**
 * BZ-F005/6/8/9 (#165) — pure decision-fill merge + summary.
 *
 * The Decisions Made box fills from conversation: one owner message can carry
 * several of the four statements at once, and the owner can skip any of them.
 * This module is the pure decision layer over that: no I/O, no model calls,
 * no storage — just the rules for merging one turn's delta into the fill
 * state and summarizing what is filled, skipped and still missing.
 *
 * Conventions it aligns with (src/lib/buzzy/questions.ts + server.ts):
 *  - ids are the known slot ids (SLOT_IDS = question bank + statements);
 *  - values ride as `Record<string, string>` (like `discoveryValues`),
 *    skipped ids ride as ids ONLY (like `data.discovery_skipped`), never a
 *    value, so a skip can never become owner evidence;
 *  - the literal slot value "skipped" (as chat.nitro.ts / jobTitle.ts treat
 *    it) marks a skip, not an answer;
 *  - a real value always wins: it un-skips, and a skip never removes a value.
 */

import { REQUIRED_SLOTS, SLOT_IDS } from "./questions";

/** Every id this module accepts: the question bank plus the four statements. */
const ALLOWED_IDS: ReadonlySet<string> = new Set(SLOT_IDS);

/** The literal value older turns stored for a skipped slot; treated as a skip. */
const SKIPPED_LITERAL = "skipped";

/** One turn's extracted fill: values and/or skipped ids for any allowed id. */
export interface DecisionTurnDelta {
  /**
   * A single message can fill several statement/slot ids at once. Values are
   * trimmed; empty, whitespace-only, null or undefined entries are ignored —
   * they never overwrite an existing value and never un-skip. A value equal to
   * "skipped" (any case) marks that id skipped instead of filling it.
   */
  values?: Readonly<Record<string, string | null | undefined>> | null;
  /** Ids the owner explicitly skipped this turn (ids only, never values). */
  skipped?: ReadonlyArray<string> | null;
}

/** The pure fill state: non-empty values plus the ids explicitly skipped. */
export interface DecisionFillState {
  values: Readonly<Record<string, string>>;
  skipped: ReadonlyArray<string>;
}

/** What the Decisions Made box knows after merging, ready to render. */
export interface DecisionFillSummary {
  /** Known ids holding a non-empty value, in SLOT_IDS order. */
  filled: string[];
  /** Known skipped ids (never also filled), in SLOT_IDS order. */
  skipped: string[];
  /** Required ids neither filled nor skipped — still worth asking. */
  missing: string[];
  /** Count of filled ids; skipped ids are NEVER counted here. */
  filledCount: number;
  /** Required ids without a value — skipped required ids still count. */
  remainingCount: number;
}

function isAllowed(id: string): boolean {
  return ALLOWED_IDS.has(id);
}

/** Non-empty after trim, and not the "skipped" literal. */
function isRealValue(v: unknown): v is string {
  if (typeof v !== "string") return false;
  const t = v.trim();
  return t.length > 0 && t.toLowerCase() !== SKIPPED_LITERAL;
}

/**
 * The empty starting state: the box starts empty and fills as the agent
 * extracts each statement.
 */
export function emptyDecisionFillState(): DecisionFillState {
  return { values: {}, skipped: [] };
}

/**
 * Merge one turn's delta into the fill state. Pure: the input state and delta
 * are never mutated; a fresh state is returned.
 *
 * Rules:
 *  - one delta can fill MANY ids at once (a single message answering three
 *    statements fills all three);
 *  - only known ids (SLOT_IDS) are honoured — unknown ids are ignored, in
 *    both `values` and `skipped`;
 *  - a later real value for a skipped id un-skips it (the real value wins);
 *  - an empty/whitespace/null/undefined later value never overwrites an
 *    existing non-empty value and never un-skips;
 *  - a skip never removes an existing value, and an id is never in both
 *    `values` and `skipped` at once;
 *  - output ids are ordered deterministically by SLOT_IDS.
 */
export function mergeDecisionTurn(
  state: DecisionFillState,
  delta: DecisionTurnDelta | null | undefined,
): DecisionFillState {
  const values: Record<string, string> = { ...(state?.values ?? {}) };
  // Drop any unknown ids defensively (state comes from the caller).
  for (const id of Object.keys(values)) {
    if (!isAllowed(id) || !isRealValue(values[id])) delete values[id];
  }
  const skipped = new Set<string>(
    (state?.skipped ?? []).filter((id) => isAllowed(id) && !values[id]),
  );

  const d = delta ?? {};
  const rawValues = d.values ?? {};
  for (const [id, raw] of Object.entries(rawValues)) {
    if (!isAllowed(id)) continue; // unknown id: ignored
    const v = typeof raw === "string" ? raw.trim() : "";
    if (!v) continue; // empty: never overwrites, never un-skips
    if (v.toLowerCase() === SKIPPED_LITERAL) {
      // The literal skip value marks a skip, but a real value already on
      // file wins.
      if (!values[id]) skipped.add(id);
      continue;
    }
    values[id] = v; // real value wins: fills and un-skips in one step
    skipped.delete(id);
  }
  for (const id of d.skipped ?? []) {
    if (!isAllowed(id)) continue; // unknown id: ignored
    if (values[id]) continue; // a real value wins over a late skip
    skipped.add(id);
  }

  const orderedSkipped = SLOT_IDS.filter((id) => skipped.has(id));
  const orderedValues: Record<string, string> = {};
  for (const id of SLOT_IDS) if (values[id]) orderedValues[id] = values[id];
  return { values: orderedValues, skipped: orderedSkipped };
}

/**
 * Summarize the fill state for the Decisions Made box. Pure and defensive:
 * unknown or empty ids are ignored, and skipped ids appear in `skipped`
 * ONLY — never in `filled`, never in `filledCount`.
 *
 *  - `filled` / `filledCount`: known ids with a real value;
 *  - `skipped`: known ids explicitly skipped (visible, so the UI can show
 *    "skipped" instead of pretending the question was never asked);
 *  - `missing`: REQUIRED_SLOTS neither filled nor skipped;
 *  - `remainingCount`: REQUIRED_SLOTS without a value (a skipped required id
 *    is still remaining — skipping it does not complete the box).
 */
export function summarizeDecisionFill(
  state: DecisionFillState | null | undefined,
): DecisionFillSummary {
  const values = state?.values ?? {};
  const skippedSet = new Set(state?.skipped ?? []);
  const filled = SLOT_IDS.filter((id) => isRealValue(values[id]));
  const filledSet = new Set(filled);
  const skipped = SLOT_IDS.filter((id) => skippedSet.has(id) && !filledSet.has(id));
  const skippedSetClean = new Set(skipped);
  const missing = REQUIRED_SLOTS.filter(
    (id) => !filledSet.has(id) && !skippedSetClean.has(id),
  );
  const remainingCount = REQUIRED_SLOTS.filter((id) => !filledSet.has(id)).length;
  return { filled, skipped, missing, filledCount: filled.length, remainingCount };
}