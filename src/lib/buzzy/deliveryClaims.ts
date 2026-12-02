/**
 * A reply may only point at an artifact this turn actually produced.
 *
 * The prompt used to tell the model to say "it's in the Library", and a
 * capability guard used to substitute exactly that sentence — so a turn that
 * produced nothing could still announce a file. Measured: a two-minute track
 * request answered "The track is in your Library." with the Library empty.
 *
 * The first fix replaced the WHOLE reply whenever a pattern matched anywhere in
 * it, and that threw the answer away. Measured on two models (#542, 2026-12-01):
 * a person sent "The budget is £12,000 and the rollout starts 12 January. Priya
 * signs off." and BeeZilla answered with the Library disclaimer — the facts they
 * had just supplied, and the acknowledgement of them, deleted by the guard. A
 * disclaimer about a Library nobody mentioned is not a safer answer than the one
 * the model wrote; it is a different non-answer.
 *
 * So the guard now rewrites the CLAIM, not the turn: strip the sentences (or the
 * conjunction-separated clauses) that claim a delivery, keep every other word,
 * and fall back to the canned line only when nothing usable survives. The shape
 * is the same one `withoutImageClaims` in `artReply.ts` already uses.
 *
 * A sentence that denies or reports failure ("I couldn't save it — the export
 * failed") is not a claim: it is already honest, and rewriting it would put the
 * product's words in front of the real error.
 */

/**
 * "in your Library", "saved the file", "is ready for your approval",
 * "I've created it" — the phrases a reply uses to point at a deliverable.
 *
 * Exported so another guard can name the same pattern: the check and the strip in
 * `server.ts` both go through `claimsDelivery()` underneath it, so the two can
 * never drift apart.
 */
export const CLAIMS_DELIVERY =
  /\b(in your library|saved (it|that|this|the (file|document|track|song))|generated and saved|is ready for your approval|your (track|song|file|document) (is|has been) (ready|saved|generated)|i'?ve (saved|generated|created) (it|that|the))\b/i;

/** A denial, a failure report or a "nothing was saved" is not a delivery claim. */
const FAILURE_OR_DENIAL =
  /\b(can'?t|cannot|can not|unable|not able|failed|didn'?t|doesn'?t|don'?t|won'?t|nothing|never|wasn'?t|isn'?t|no longer)\b/i;

/** The same boundary `audioClaim.ts` uses: after terminal punctuation and space. */
const SENTENCE = /(?<=[.!?])\s+/;

/** A claim and a fact can share one sentence; this is where they part. */
const CLAUSE = /\s+(?:and|but)\s+/i;

/** `- item`, `* item`, `1. item` — a stripped bullet must not leave a bare marker. */
const BULLET = /^(\s*(?:[-*•]|\d+[.)])\s+)([\s\S]*)$/;

/** True when some sentence of the reply claims a deliverable. */
export function claimsDelivery(text: string): boolean {
  return String(text ?? "")
    .split(SENTENCE)
    .some((sentence) => CLAIMS_DELIVERY.test(sentence) && !FAILURE_OR_DENIAL.test(sentence));
}

/**
 * One line, minus its delivery claims.
 *
 * A sentence that claims is dropped whole; if that sentence also carries facts
 * ("The budget is £12,000 and I've saved it to your Library") the non-claiming
 * clauses stay, so the person's facts survive even when the model packed them
 * into the claiming sentence.
 */
function stripClaimsFromLine(line: string): string {
  const kept: string[] = [];
  for (const sentence of line.split(SENTENCE)) {
    if (!claimsDelivery(sentence)) {
      kept.push(sentence);
      continue;
    }
    const clauses = sentence.split(CLAUSE).filter((clause) => clause.trim() && !claimsDelivery(clause));
    if (clauses.length) kept.push(clauses.join(" and "));
  }
  const joined = kept.join(" ").replace(/\s+/g, " ").trim();
  if (!joined) return "";
  // A clause lifted from mid-sentence starts lower-case; the line still starts a
  // sentence, so put the capital back rather than handing the person "the budget…".
  const sentence = /^[A-Z]/.test(line.trim()) ? joined.charAt(0).toUpperCase() + joined.slice(1) : joined;
  // The dropped clause may have carried the full stop ("…and I've saved it.").
  const terminator = /[.!?]$/.exec(line.trim())?.[0] ?? "";
  return terminator && !/[.!?]$/.test(sentence) ? sentence + terminator : sentence;
}

/**
 * The reply without its delivery claims, every other line kept as it was.
 *
 * Bullets keep their markers and their surviving items; a paragraph whose only
 * sentence claimed delivery disappears instead of leaving a blank gap.
 */
export function withoutDeliveryClaims(text: string): string {
  const out: string[] = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (!line.trim()) {
      out.push("");
      continue;
    }
    const bullet = BULLET.exec(line);
    const body = bullet ? stripClaimsFromLine(bullet[2]) : stripClaimsFromLine(line);
    if (!body) continue;
    out.push(bullet ? bullet[1] + body : body);
  }
  return out
    .join("\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * What the bubble says when the whole reply was a false claim.
 *
 * `reason` is appended after the first sentence — it explains a real deployment
 * limit (music not configured) without changing the shape of the sentence.
 */
export function deliveryDisclaimer(reason = ""): string {
  return (
    "I did not actually produce anything that turn, so nothing was saved to your Library." +
    reason +
    " Nothing on my side claims otherwise. Tell me to build it again and I will run the tool and report exactly what it returned."
  );
}
