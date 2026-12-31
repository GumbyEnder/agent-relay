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
 * The SHAPES a reply uses to point at a deliverable — not a phrase list.
 *
 * #554 measured what a fixed noun/phrase list costs: "it's ready for your
 * approval." and "Your report has been saved." were not recognised at all, so a
 * turn that produced nothing could still send the person to an empty Library.
 * The nouns a model reaches for are unbounded (report, proposal, plan, draft,
 * summary, spreadsheet, deck, invoice…); the grammar it uses is not. So this
 * matches the shape instead:
 *
 *   <subject> (is | 's | are | was | has been | have been) (saved | ready | in your Library …)
 *
 * where the subject is a pronoun or "the/your/my … <one to three words>".
 *
 * `ready` is the one word that needs context: "it's ready for your approval"
 * points at a deliverable, but "the price is ready" is about the price. So
 * `ready` only counts when it ends the clause or names a delivery outcome.
 *
 * Exported so another guard can name the same pattern: the check and the strip in
 * `server.ts` both go through `claimsDelivery()` underneath it, so the two can
 * never drift apart.
 */
const SUBJECT =
  "(?:it|that|this|they|these|(?:the|your|my|our|their|his|her|its)(?:\\s+[\\w'’-]+){1,3})";
const COPULA = "(?:['’]s|['’]re|is|are|was|were|has been|have been)";
const DELIVERED_VERB = "(?:saved|generated|created|exported|written|uploaded)";
const DELIVERED_READY =
  "(?:ready\\s+(?:for\\s+your\\s+approval|for\\s+you|now|to\\s+(?:download|open|share|send|review|use|read))|ready(?=\\s*[.!?,;:]|\\s*$))";
// Library only. "Drops" is the Honey wallet, and a balance sentence is the most
// ordinary thing BeeZilla says about it ("You have 20 Honey left in your Drops"),
// not a claim that this turn wrote a file. #564: including it made the guard
// answer a wallet question with the Library disclaimer.
const DELIVERED_WHERE = "(?:in|to)\\s+(?:your|the)\\s+library";
const DELIVERED = `(?:${DELIVERED_VERB}\\b|${DELIVERED_READY}|${DELIVERED_WHERE})`;

const CLAIM_SHAPES = [
  // "<subject> is/'s/has been (saved|ready|in your Library)" — the #554 shape.
  `\\b${SUBJECT}\\s*${COPULA}\\s+${DELIVERED}`,
  // "…in your Library" — pointing at the shelf. (The Honey wallet is not a shelf.)
  `\\b${DELIVERED_WHERE}`,
  // "saved it", "saved the file" — the verb without a subject.
  "\\bsaved\\s+(?:it|that|this|them|the\\s+(?:file|document|track|song|report|draft))\\b",
  "\\bgenerated and saved\\b",
  // "I've created it", "I have exported the deck" — first-person completion.
  "\\bi(?:['’]ve| have)\\s+(?:saved|generated|created|exported|uploaded|written)\\b",
];
export const CLAIMS_DELIVERY = new RegExp(CLAIM_SHAPES.join("|"), "i");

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
 *
 * #554: dropping the claiming clause used to leave the surviving clause's own
 * claim in place — "I've created the document and it's ready for your approval."
 * came out as "It's ready for your approval." So the strip now repeats until the
 * line no longer claims, and a line that still claims after that is dropped: a
 * partial claim must never be re-emitted.
 */
function stripClaimsFromLine(line: string): string {
  let current = line;
  for (let pass = 0; pass < 4 && claimsDelivery(current); pass += 1) {
    const kept: string[] = [];
    for (const sentence of current.split(SENTENCE)) {
      if (!claimsDelivery(sentence)) {
        kept.push(sentence);
        continue;
      }
      const clauses = sentence.split(CLAUSE).filter((clause) => clause.trim() && !claimsDelivery(clause));
      if (clauses.length) {
        let keptSentence = clauses.join(" and ").trimEnd();
        // The claiming clause sometimes owned the sentence's punctuation.
        // Restore it here before joining with the next honest sentence.
        const terminator = /[.!?]+$/.exec(sentence.trimEnd())?.[0];
        if (terminator && !/[.!?]$/.test(keptSentence)) {
          keptSentence = keptSentence.replace(/[,;:]$/, "") + terminator;
        }
        kept.push(keptSentence);
      }
    }
    const next = kept.join(" ").replace(/\s+/g, " ").trim();
    if (next === current) break;
    current = next;
    if (!current) return "";
  }
  if (claimsDelivery(current)) return "";
  const joined = current;
  if (!joined) return "";
  // A clause lifted from mid-sentence starts lower-case; the line still starts a
  // sentence, so put the capital back rather than handing the person "the budget…".
  return /^[A-Z]/.test(line.trim()) ? joined.charAt(0).toUpperCase() + joined.slice(1) : joined;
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
