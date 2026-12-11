/**
 * The owner's own words for a work item, assembled from what was persisted:
 * the journey's discovery answers plus the four universal statements.
 *
 * ONE implementation, shared by every journey's executable checks (the overdue
 * reminder's and the customer proposal's). It used to live inside
 * overdueReminder.ts as `reminderOwnerText`; the proposal needed exactly the
 * same reader, and a second copy would be a second set of edge cases to keep in
 * step. `reminderOwnerText` remains an alias so the reminder path — and its
 * tests — call the same function they always did.
 *
 * The draft is deliberately absent: a draft must never become its own evidence.
 *
 * PROVENANCE (room 15437/15439 — the same rule #718 gives the repairs and the
 * extraction merge): a stored discovery value counts as the owner's words only
 * when it is form-tagged (data.discovery_form — the start routes tag what they
 * wrote from the form) or every date token and figure token in it appears,
 * whole, in the owner's own turns. Statements are confirmed lines, not
 * discovery, and are collected unchanged. An untagged value with no transcript
 * to check against is EXCLUDED, not trusted: these checks are warnings-only,
 * and an unbacked date should draw the warning rather than ride through on
 * trust. Untagged is the default; tagging is earned.
 */

// BRIEF 2 (room 15403/15407/15412). Discovery values reach the job two doors:
// the start routes store the owner's typed form answers verbatim (tagged
// data.discovery_form), and the extractor writes model-mediated values. Whole
// tokens only: "5" inside "15" or "2025" is not "5" (the digit-substring trap
// mentionsInventedAmount pays in server.ts), and a word date like "Friday" is
// matched as a whole word, the same as a digit token. This machinery lives
// here (room 15439 condition 3) so the executable checks and the chat turn
// gate on ONE token check — server.ts imports it back.
const DATE_WORD_RE =
  /\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|yesterday|january|february|march|april|may|june|july|august|september|october|november|december)\b/gi;

export interface DiscoveryTokens {
  iso: string[];
  words: string[];
  figures: string[];
}

/** The date and figure tokens a string carries — whole tokens, never substrings.
 *  An ISO date is one token; a word date is one word; a figure is one number
 *  (commas stripped so "$1,234" and "1234" are the same figure). */
export function discoveryTokens(value: string): DiscoveryTokens {
  return {
    iso: value.match(/\b20\d{2}-\d{2}-\d{2}\b/g) ?? [],
    words: value.toLowerCase().match(DATE_WORD_RE) ?? [],
    figures: (value.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((d) => d.replace(/,/g, "")),
  };
}

export const hasTokens = (t: DiscoveryTokens) => t.iso.length + t.words.length + t.figures.length > 0;

/** True when every date token and figure token in `value` appears, whole, in
 *  the owner's own words. A value carrying no date or figure tokens passes
 *  vacuously: there is nothing to trace, and the repairs' other rules judge it. */
export function discoveryTokensOwned(value: string, ownerWords: string): boolean {
  const v = discoveryTokens(value);
  if (!hasTokens(v)) return true;
  const src = discoveryTokens(ownerWords);
  const srcIso = new Set(src.iso);
  const srcWords = new Set(src.words);
  const srcFigures = new Set(src.figures);
  return (
    v.iso.every((t) => srcIso.has(t)) &&
    v.words.every((t) => srcWords.has(t)) &&
    v.figures.every((t) => srcFigures.has(t))
  );
}

/** The form-tag ids a job row carries: an array of ids (the shape the start
 *  routes write) or an object map (tolerated so a hand-seeded row still tags).
 *  An older row has no tag at all — its values then get the token check. */
function formTaggedIds(row: Record<string, unknown>): Set<string> {
  const ids = new Set<string>();
  const formTag = row.discovery_form;
  if (Array.isArray(formTag)) {
    for (const v of formTag) if (typeof v === "string" && v.trim()) ids.add(v.trim());
  } else if (formTag && typeof formTag === "object" && !Array.isArray(formTag)) {
    for (const [k, v] of Object.entries(formTag as Record<string, unknown>)) if (v) ids.add(k);
  }
  return ids;
}

/**
 * The ONE filtered view over the discovery union (room 15439 condition 1).
 * An entry qualifies only when it is form-tagged or every date token and
 * figure token in it appears, whole, in the owner's own turns (`ownerWords`).
 * This is the map the repair owner texts, the meeting repair's evidence and
 * the prompt's "Already answered" blocks all read, so a stored untagged
 * inference reaches none of them. `entries` is the union
 * {...jobDiscovery, ...discoveryValues}; this turn's extractor merges live in
 * it and already passed the same check at merge time, so they stay in.
 */
export function ownerBackedDiscovery(
  entries: Record<string, string>,
  formIds: Set<string>,
  ownerWords: string,
): Record<string, string> {
  const kept: Record<string, string> = {};
  for (const [id, v] of Object.entries(entries)) {
    if (formIds.has(id) || discoveryTokensOwned(v, ownerWords)) kept[id] = v;
  }
  return kept;
}

export function ownerWordsFromJobData(data: unknown, ownerTurns?: string): string {
  if (!data) return "";
  let row: unknown = data;
  if (typeof row === "string") {
    try { row = JSON.parse(row); } catch { return ""; }
  }
  if (!row || typeof row !== "object" || Array.isArray(row)) return "";
  const d = row as Record<string, unknown>;
  const lines: string[] = [];
  const collect = (value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return;
    for (const v of Object.values(value as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim()) lines.push(v.trim());
    }
  };
  // Discovery, gated: form-tagged answers are the owner's typed words by
  // construction; everything else must show every date and figure token in the
  // owner's own turns. With no transcript at all, untagged values are excluded
  // (room 15439 condition 4) — a value nobody can back with the owner's words
  // draws the warning instead of passing as owner-stated.
  const form = formTaggedIds(d);
  const transcript = typeof ownerTurns === "string" ? ownerTurns.trim() : "";
  const discovery = d.discovery;
  if (discovery && typeof discovery === "object" && !Array.isArray(discovery)) {
    for (const [id, v] of Object.entries(discovery as Record<string, unknown>)) {
      if (typeof v !== "string" || !v.trim()) continue;
      if (form.has(id)) lines.push(v.trim());
      else if (transcript && discoveryTokensOwned(v, transcript)) lines.push(v.trim());
    }
  }
  // Statements are confirmed lines — never discovery — and stay unchanged.
  collect(d.statements);
  return lines.join("\n");
}