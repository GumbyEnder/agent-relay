/**
 * What the turn's `extractMs` is allowed to count.
 *
 * #540. The slot extractor runs alongside the reply. Its cost must be reported as
 * the extractor's own time, never as "however far the turn clock had advanced when
 * we looked" — the turn clock runs through the reply completion and, on a tool
 * turn, the whole tool loop, so measuring late bills all of that to extraction.
 *
 * Measured before this helper existed: a typed turn reported `extractMs` 21,325
 * against `llmMs` 20,608 (the difference was exactly the 700 ms head start), and a
 * tool turn reported 30,697 against `llmMs` 12,583.
 */
export function creditedExtractMs(input: {
  /** How long the turn actually blocked waiting for the extract (the head start). */
  headStartWaitedMs: number;
  /** When the extract promise settled, measured from its own start; null if it is still running. */
  settledAtMs: number | null;
  /**
   * Wall-clock time this turn spent on a pre-pass that ran concurrently with the
   * extract (the picture draw). It is real time the extract's clock saw but not
   * time the extractor spent, so it is credited to the pre-pass instead.
   */
  overlapMs?: number;
}): number {
  const waited = Math.max(0, Math.round(input.headStartWaitedMs));
  if (input.settledAtMs !== null) {
    return Math.max(0, Math.round(input.settledAtMs) - Math.max(0, Math.round(input.overlapMs ?? 0)));
  }
  return waited;
}

/**
 * The deferred merge runs after the reply. It may raise the figure to the
 * extract's own elapsed time, but it must never include the reply: no clock is
 * read here at all, which is the whole point.
 */
export function deferredExtractMs(headStartMs: number, settledAtMs: number | null, overlapMs = 0): number {
  if (settledAtMs === null) return headStartMs;
  const own = Math.max(0, Math.round(settledAtMs) - Math.max(0, Math.round(overlapMs)));
  return Math.max(headStartMs, own);
}
