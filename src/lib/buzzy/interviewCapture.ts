/**
 * QA bug 2 (room 17049) — deterministic capture of interview answers.
 *
 * The discovery journeys (reminder, proposal, handover, quote, research,
 * complaint) ask their questions in order, one or two at a time, and track
 * what they already have. The owner answers in plain words. Until this fix
 * the ONLY path from an answer to a stored value was the model extractor
 * (extractDecisions -> mergeExtracted), and its discoveryTokensOwned gate
 * rejects a paraphrase that drops the owner's tokens: a what_happened answer
 * that names dates and a sequence of events gets compressed, fails the gate,
 * and the value is lost — 4 of 5 in QA — and the turn-4 repair could not
 * cite the owner's account afterwards.
 *
 * The fix is structural, not a better prompt: the interview asks in order and
 * knows what it has, so the first question with no value is the one the owner
 * is answering right now. When the turn is an answer — not a command, not a
 * draft/file/card/media request — the owner's own words go straight into that
 * slot, verbatim, owner-stated by construction. The extractor keeps every
 * slot it fills first; capture only fills what it missed.
 *
 * run: npx tsx scripts/test-interview-capture.ts
 */

export interface DiscoveryQuestion {
  id: string;
}

/**
 * The first question with no value yet — the one the interview just asked.
 * A slot counts as answered only when it holds a non-empty string; an empty
 * or missing value is a question still open.
 */
export function pickAskedDiscoveryId(
  journeyDiscovery: ReadonlyArray<DiscoveryQuestion>,
  answered: Readonly<Record<string, string>>,
): string | null {
  for (const q of journeyDiscovery) {
    const v = answered[q.id];
    if (typeof v !== "string" || !v.trim()) return q.id;
  }
  return null;
}

export interface CaptureGuards {
  /** The journey has discovery questions, no draft yet, goHow === "fresh". */
  interviewActive: boolean;
  /** This turn is an answer: not a command, draft, file/card, or media ask. */
  answerTurn: boolean;
}

/**
 * The owner's answer for the question the interview just asked — or nothing.
 * `answered` is jobDiscovery + discoveryValues (persisted + this-turn slots);
 * a slot the extractor already filled this turn is skipped, so the raw words
 * only ever fill what was missed. The value is the owner's raw turn, trimmed
 * and capped at the same 300 chars the extraction path caps at (server.ts
 * answerMap), so a captured slot and an extracted slot are the same shape.
 */
export function captureInterviewAnswer(
  journeyDiscovery: ReadonlyArray<DiscoveryQuestion>,
  answered: Readonly<Record<string, string>>,
  message: string,
  guards: CaptureGuards,
): { askedId: string | null; value: string | null } {
  if (!guards.interviewActive || !guards.answerTurn) return { askedId: null, value: null };
  const askedId = pickAskedDiscoveryId(journeyDiscovery, answered);
  if (!askedId) return { askedId: null, value: null };
  const value = String(message ?? "").trim().slice(0, 300);
  if (!value) return { askedId: null, value: null };
  return { askedId, value };
}