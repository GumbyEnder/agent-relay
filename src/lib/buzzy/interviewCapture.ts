/**
 * QA bug 2 (room 17049, review fixes 17066, review 17095) — deterministic
 * capture of interview answers.
 *
 * The discovery journeys (reminder, proposal, handover, quote, research,
 * complaint, data sheet) ask their questions in order, ONE AT A TIME, and track
 * what they already have. The owner answers in plain words. Until this fix the
 * ONLY path from an answer to a stored value was the model extractor
 * (extractDecisions -> mergeExtracted), and its discoveryTokensOwned gate
 * rejects a paraphrase that drops the owner's tokens: a what_happened answer
 * that names dates and a sequence of events gets compressed, fails the gate,
 * and the value is lost — 4 of 5 in QA — and the turn-4 repair could not cite
 * the owner's account afterwards.
 *
 * The fix is structural, not a better prompt: the interview asks in order and
 * knows what it has, so the first question with no value is the one the owner
 * is answering right now. When the turn is an answer — not a command, not a
 * draft/file/card/media request, not a question back, skip, correction or
 * small talk — the owner's own words go straight into that slot, verbatim,
 * owner-stated by construction. The extractor keeps every slot it fills first;
 * capture only fills what it missed.
 *
 * Review 17066 added three structural rules:
 *  - item 1 (wrong slot): capture runs AFTER the extractor merged this turn,
 *    so the asked slot must be decided from the PRE-TURN state. Over the merged
 *    state "first empty" names the NEXT slot, not the one asked — the repro
 *    stored a what_happened answer in parties. The fill re-checks the slot is
 *    still empty; if the extractor got there first, the raw words go nowhere.
 *  - item 2 (non-answers): isNonAnswer skips questions back, skips,
 *    corrections of an earlier answer and small talk. They are never stored
 *    word for word as answers.
 *  - item 3 (ambiguity): the journey prompts ask one question per turn, so
 *    "first empty" is unambiguous. If a model still asks two, the pre-turn
 *    snapshot plus the still-empty re-check keeps the damage to at most one
 *    slot and never overwrites the extractor.
 *
 * Review 17095 re-tuned the guard and added the skip advance:
 *  - isNonAnswer was rejecting real answers ("I want to keep the customer",
 *    "I need a refund and an apology", "Who did it was the plumber", bare
 *    "Yes"/"No"/"None") and still missing question-backs without a "?"
 *    ("Which one", "Huh", "I don't understand", "Sorry, I meant …", "hello
 *    there"). The request guard now fires only on a real request shape (a
 *    greeting, a second-person ask, or a first-person desire naming one of the
 *    journey DELIVERABLES) — a bare "I want/need/like + goal or outcome" is an
 *    answer. A wh + auxiliary is a question back only when it is aimed at
 *    BeeZilla (you/we); a cleft answer that starts the same way ("Who did it
 *    was the plumber") carries no you/we and passes.
 *  - item 3 (skip): an explicit skip ("skip", "next", "I don't know") now marks
 *    the asked slot CONSUMED so the next turn's answer lands in the NEXT slot,
 *    not the skipped one. Without it the first-empty picker named the skipped
 *    slot again and the parties answer was stored in what_happened.
 *
 * Review 17102 (item 2 regressed in part at 1be49be7): narrowing the wh +
 * auxiliary rule to the you/we forms let question-backs and clarifications
 * through again — "what does that mean", "Who is involved", "What happened",
 * "Come again", "Sorry what" were STORED in the next empty slot on the server
 * path, and "Tell me what you mean", "Meaning what", "how so", "and then
 * what", "wdym", "sorry, can you repeat that", "repeat the question", "not
 * sure what you mean" were stored at unit level. The guard now also catches:
 *  - a wh + auxiliary opener whose ENTIRE remainder is question-frame filler
 *    (FRAME_FILLER) and carries no colon value — "what does that mean", "Who
 *    is involved" — while a cleft answer ("Who did it was the plumber": a
 *    non-filler word) or a dated frame ("When did it happen: Nov 3": a colon
 *    value) is content and passes;
 *  - the question echoed back ("What happened") and the short clarification /
 *    repetition / explanation family above, including the apology-prefixed
 *    second-person ask ("Sorry, can you repeat that").
 *
 * Review 17120 (at c82c168b): the clarification legs matched on a PREFIX and
 * ate real answers that were stored at 1be49be7 — "Repeat customers", "How so
 * ever the tenant acted, we refunded them", "How so many complaints piled up
 * is unclear", "Come again customers are our best", "Tell me what happened is
 * not what I said; the tenant told me", "How come the refund never arrived is
 * unclear". Every clarification leg is now anchored to the WHOLE turn or the
 * clarification shape itself (the way "and then what" is): "repeat" only as
 * "repeat (that|the question|please|…)", "tell me + wh" only as a whole turn
 * or with a "you mean" tail, "how so/come", "come/say again", "meaning what"
 * all end-of-turn. The smaller list — bare "sorry"/"pardon", "Who all is
 * involved", "what's going on", "which one is it", "please repeat" — is caught
 * by whole-turn shapes that eat nothing else. The six real answers are pinned
 * as survivors in scripts/test-interview-capture.ts section 21.
 *
 * run: npx tsx scripts/test-interview-capture.ts
 */

export interface DiscoveryQuestion {
  id: string;
}

/**
 * The first question that is still open — the one the interview just asked.
 * A slot counts as answered only when it holds a non-empty string; an empty or
 * missing value is a question still open. A slot the owner explicitly SKIPPED
 * (17095 item 3) is consumed even though it holds no value, so the picker moves
 * on to the next one instead of naming the skipped slot again.
 */
export function pickAskedDiscoveryId(
  journeyDiscovery: ReadonlyArray<DiscoveryQuestion>,
  answered: Readonly<Record<string, string>>,
  skipped?: ReadonlySet<string>,
): string | null {
  for (const q of journeyDiscovery) {
    const v = answered[q.id];
    const hasValue = typeof v === "string" && !!v.trim();
    if (hasValue) continue;
    if (skipped && skipped.has(q.id)) continue;
    return q.id;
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
 * The journey DELIVERABLES — the artifacts the journeys exist to produce. A
 * first-person "I want/need/like" naming one of these is a request to START the
 * work (the journey opener: "I want a proposal for the Smith job", "I need to
 * send a proposal…"); the same form naming a goal or an outcome ("I want to
 * keep the customer", "I need a refund and an apology") is an ANSWER, not a
 * request (17095 item 1). Kept deliberately tight to the specific artifacts so
 * a common noun in an answer is not mistaken for a deliverable.
 */
const DELIVERABLE = /\b(proposal|proposals|brief|briefs|quote|quotes|quotation|comparisons?|reminders?|handover|data sheets?)\b/i;
/** A second-person ask — always a request to BeeZilla, never an answer. */
const SECOND_PERSON_ASK = /^(?:can|could|would|will)\s+you\b|^help me\b|^give me\b/i;
/** A greeting opening the turn ("Hi, …"), the shape a journey opener takes. */
const GREETING = /^(?:hi|hey|hello|yo|sup)\b[,!]?\s+/i;
/** A first-person desire ("I want…", "I'd like…", "I need…", "we'd like…"). */
const FIRST_PERSON_DESIRE = /\b(?:i'?d like|i would like|i want|i need|we'?d like|we would like|we want)\b/i;
/**
 * Question-frame filler (review 17102 item 2): words that can appear inside a
 * wh + auxiliary question frame without carrying the answer's content. A wh +
 * aux opener whose ENTIRE remainder is filler (or empty) and carries no colon
 * value is a question back — "what does that mean", "Who is involved", "How
 * did it go" — the question bounced back without it. A cleft answer ("Who did
 * it was the plumber") or a dated frame ("When did it happen: Nov 3") adds
 * content beyond the filler — a word that is not frame vocabulary, or a colon
 * value — and is an answer.
 */
const FRAME_FILLER = new Set([
  "that", "this", "these", "those", "it", "its", "them", "you", "u", "your",
  "yours", "we", "our", "us", "mean", "means", "meaning", "happen", "happens",
  "happening", "involved", "work", "works", "working", "sound", "sounds",
  "look", "looks", "feel", "feels", "go", "goes", "going", "went", "about",
  "by", "in", "on", "at", "of", "to", "for", "with", "the", "a", "an", "is",
  "are", "was", "were", "be", "been", "being", "do", "does", "did", "done",
  "so", "such", "really", "exactly",
]);

/**
 * #20753: the correction-opener shape, extracted from isNonAnswer so the
 * complaint correction-targeting helper (complaintResolution.ts) can share
 * the ONE definition — an "Actually, …" turn is a non-answer for verbatim
 * capture AND the only shape that may unlock a single form-tagged slot.
 * Byte-identical to the regex isNonAnswer has always used.
 */
export const CORRECTION_OPENER_RE =
  /^(?:(?:sorry|oops|pardon|oh|ah|wait|hold on)[,!]?\s+)?(?:actually\b|i meant\b|i mean\b|i correct|correction\b|that'?s wrong|that is wrong|wrong,|scratch that|let me (?:rephrase|correct|say|redo)\b|not quite|close,? but\b|i take that back\b|no,?\s+(?:actually|i meant|it was|it'?s not|that'?s not|the answer|rather)\b)/i;

/**
 * An explicit skip — the whole message is the owner declining to answer the
 * question now ("skip", "next", "pass", "move on", "I don't know yet", "nothing
 * to add"). Unlike a question back or a correction, a skip CONSUMES the slot it
 * was given (17095 item 3): the interview moves on, and so must capture, or the
 * next turn's answer falls into the skipped slot. Bare "no"/"none"/"yes" are
 * NOT skips — they are answers to yes/no and existence questions (17095 item 1).
 */
export function isExplicitSkip(text: string): boolean {
  const t = text.trim();
  return /^(skip( it| this)?|next( question| one)?|pass|move on|nothing( to add| for now)?|n\/?a|idk|i ?don'?t know( yet)?|do ?n'?t know( yet)?|not sure( yet)?|unsure|no idea|haven'?t (got|decided|done|thought about it)( yet)?|maybe later|later|tbd|ask me again)[\s.!]*$/i.test(t);
}

/**
 * QA bug 2 review item 2 (room 17066), re-tuned by review 17095: a turn is not
 * always an answer. These are the non-answers that must never be stored word
 * for word — a question back ("What do you mean by what happened?", "Which
 * one"), a skip ("skip", "I don't know yet."), a correction of an earlier
 * answer ("Actually, it was Tuesday", "Sorry, I meant the tenant only"), a
 * confusion ("Huh", "I don't understand"), small talk ("hey", "hello there"),
 * and the journey opener that asks BeeZilla to start the work ("Hi, I'd like a
 * research brief please."). isCommandAnswer only catches turns that START with
 * a command verb, so it cannot see any of these.
 *
 * Deliberately balanced (17095, re-tuned 17102): the guard must not swallow a
 * real answer. A bare "I want/need/like + goal" ("I want to keep the
 * customer"), a cleft answer that opens with a wh word ("Who did it was the
 * plumber"), a "No, …" that adds information ("No, the roof leaked as well")
 * and a bare "Yes"/"No"/"None" are all answers. The request guard fires only
 * on a greeting, a second-person ask, or a first-person desire naming a
 * journey deliverable. A wh + auxiliary question back is caught when it is
 * aimed at you/we OR its remainder is question-frame filler with no colon
 * value (17102); an arbitrary off-topic paragraph cannot be caught
 * deterministically — that is the model lane's job; this guard covers the
 * shapes QA actually hit.
 */
export function isNonAnswer(text: string): boolean {
  const t = text.trim();
  if (!t) return true;

  // ── A question back to BeeZilla rather than an answer to it ──────────────
  // A trailing "?" is the clearest case. Without one, a wh + auxiliary opener
  // is still a question back when it is aimed at BeeZilla (you/we: "What do
  // you mean…", "Why don't you…") or when the rest of the turn adds no answer
  // content (17102 item 2: "what does that mean", "Who is involved", "How did
  // it go"). A cleft ANSWER that opens the same way ("Who did it was the
  // plumber") or a dated frame ("When did it happen: Nov 3") names the actor
  // or the date — content beyond the question frame — and passes.
  if (t.endsWith("?")) return true;
  const WH_AUX_OPENER = /^(what|why|how|who|whom|when|where|which)\s+(do|does|did|is|are|was|were|can|could|would|should|shall|may|might)\b/i;
  if (WH_AUX_OPENER.test(t)) {
    if (/\b(you|u|your|yours|we|our|us)\b/i.test(t)) return true;
    if (!/:/.test(t)) {
      const words = t.replace(WH_AUX_OPENER, "").toLowerCase().split(/[^a-z']+/).filter(Boolean);
      if (words.length === 0 || words.every((w) => FRAME_FILLER.has(w))) return true;
    }
  }
  if (/^(do|does|did|will)\s+(you|we)\b/i.test(t)) return true;
  // The question echoed back instead of answered — "What happened", "How
  // come" (17102 item 2): the owner repeats the slot's question; no facts.
  // The echo rule is exact-shape only — a longer sentence that opens the same
  // way ("What happened next was the tenant called") is a narrative answer.
  if (/^(?:what|how|who|when|where|why)\s+(?:happened|go|went)\b[\s.!]*$/i.test(t)) return true;
  if (/^how come\b[\s.?]*$/i.test(t)) return true;
  // 17120 smaller list, whole-turn shapes only: a colloquial question back
  // ("Who all is involved" — a cleft like "Who all came was the family" has a
  // verb, not is/are/was/were, and passes) and "what's going on" ("What's
  // going on with the roof is that it leaks" is an answer and passes).
  if (/^who\s+all\s+(?:is|are|was|were)\b/i.test(t)) return true;
  if (/^what'?s\s+going\s+on\b[\s.?]*$/i.test(t)) return true;

  // ── A short clarification or confusion — no "?" but still not an answer ──
  // (17095 item 2): "Which one", "Huh", "I don't understand". These ask
  // BeeZilla to re-ask or explain; they carry no facts for the slot.
  if (/^(huh+|hm+|hmm+|mm+|mph)\b[\s.?]*$/i.test(t)) return true;
  if (/^(?:which|what)\s+(?:one|ones)\b(?:\s+(?:is|was)\s+(?:it|that|this))?\b[\s.?]*$/i.test(t)) return true;
  if (/^(?:i|i'?m|we|i am)\b(?:\s+\w+){0,2}\s*(?:don'?t|do\s+not|dont|am\s+not|'?m\s+not|are\s+not|'?re\s+not)\s*(?:understand|get\s+it|get\b|follow|be\s+following|know\s+what\s+you\s+mean|see\b|catch\b|be\s+sure\b)/i.test(t)) return true;
  if (/^(?:i'?m\s+lost|we'?re\s+lost)\b/i.test(t)) return true;
  // 17102 item 2 — the clarifications QA actually hit, all still stored on the
  // review build: a request to REPEAT ("Come again", "Sorry what", "sorry, can
  // you repeat that", "repeat the question"), a request to EXPLAIN ("Tell me
  // what you mean", "Meaning what", "not sure what you mean", "wdym") and the
  // short bounces ("how so", "and then what"). None carries facts for a slot.
  // 17120: every leg here is anchored to the WHOLE turn or the clarification
  // shape itself — the unanchored prefix forms ate real answers ("Repeat
  // customers", "How so ever the tenant acted, we refunded them", "Come again
  // customers are our best", "Tell me what happened is not what I said; the
  // tenant told me"). A clarification tail is only words that carry no facts.
  if (/^(?:come|say)\s+(?:that\s+|it\s+)?again\b[\s.?]*$/i.test(t)) return true;
  if (/^(?:sorry|pardon),?\s+what\b/i.test(t)) return true;
  // a bare apology is not an answer; "Sorry, I meant …" and "Sorry, can you
  // repeat that" are not bare and fall through to the rules that own them
  if (/^(?:sorry|pardon|oops)\b[\s.,!?]*$/i.test(t)) return true;
  if (/^(?:please\s+)?repeat\b(?:\s+(?:that|this|it|again|please|the\s+question|what\s+you\s+(?:said|meant|mean)))?\b[\s.?]*$/i.test(t)) return true;
  if (/^meaning what\b[\s.?]*$/i.test(t)) return true;
  if (/^how (?:so|come)\b[\s.?]*$/i.test(t)) return true;
  // "and then what" as a WHOLE turn is a bounce; "and then what happened was
  // …" is a narrative answer, so the bounce is anchored to the exact shape.
  if (/^(?:and\s+)?then what\b[\s.?]*$/i.test(t)) return true;
  if (/^wdym\b/i.test(t)) return true;
  if (/^tell me\s+(?:what|who|when|where|why|how)\b(?:\s+(?:you|it)\s+(?:mean|meant|say|said))?\b[\s.?]*$/i.test(t)) return true;
  if (/^(?:i'?m\s+|i\s+am\s+|we'?re\s+|we\s+are\s+)?not sure\b\s+(?:what|who|when|where|why|how)\b/i.test(t)) return true;
  if (/^(?:i'?m\s+|i\s+am\s+|we'?re\s+|we\s+are\s+)?not sure\b.*\byou mean\b/i.test(t)) return true;

  // ── A request to START the work — the journey opener — not an answer ─────
  // The vague opener that begins a journey ("Hi, I'd like a research brief
  // please.") was captured verbatim into the first slot on the PR head — the
  // #764 probe (test-research-brief-http.mjs "the opener persisted no discovery
  // answer") caught it. It is a request, so it is a non-answer — but only a
  // real request shape is (17095 item 1): a greeting, a second-person ask, or a
  // first-person desire naming a journey deliverable. A bare "I want to keep
  // the customer" (a goal), "I need a refund and an apology" (an outcome) or an
  // imperative like "Produce a clean sheet" is an ANSWER and is left here.
  if (SECOND_PERSON_ASK.test(t)) return true;
  // A second-person ask behind an apology ("Sorry, can you repeat that" —
  // 17102 item 2): the ask rule is prefix-strict, so strip the apology
  // interjection and re-test. "Sorry, I meant …" is unaffected — no
  // second-person ask inside it; the correction rule below owns that shape.
  if (/^(?:sorry|pardon|oops)[,!]?\s+/i.test(t) && SECOND_PERSON_ASK.test(t.replace(/^(?:sorry|pardon|oops)[,!]?\s+/i, ""))) return true;
  if (GREETING.test(t) && (FIRST_PERSON_DESIRE.test(t) || /\bplease\b/i.test(t) || SECOND_PERSON_ASK.test(t))) return true;
  if (FIRST_PERSON_DESIRE.test(t) && DELIVERABLE.test(t)) return true;

  // ── A skip — whole message only, and it consumes the slot (item 3) ───────
  if (isExplicitSkip(t)) return true;

  // ── A correction of an earlier answer: it belongs to the slot that already
  // holds a value, never to the slot being asked now. An apology interjection
  // ("Sorry, I meant…") prefixes it. Bare "no," is NOT a marker — "No, the roof
  // leaked as well" adds information and is an answer (17095 item 1).
  // #20753: the pattern is the shared CORRECTION_OPENER_RE (byte-identical) so
  // the complaint correction-targeting helper unlocks exactly the turns this
  // guard treats as corrections.
  if (CORRECTION_OPENER_RE.test(t)) return true;

  // ── Small talk — the off-topic turns an interview actually gets. A trailing
  // "there"/"my friend" does not make it a greeting plus an answer ("hello
  // there"); a bare "Yes"/"No" is not small talk — it is an answer (17095).
  if (/^(?:hi|hey|hello|yo|sup|good (?:morning|afternoon|evening)|thanks|thank you|ty|thx|bye|goodbye|see (?:ya|you)|ok|okay|k|cool|nice|great|sure|lol|haha)\b(?:\s+(?:there|my friend|buddy|mate))?\b[\s.!]*$/i.test(t)) return true;

  return false;
}

/**
 * The owner's answer for the question the interview just asked — or nothing.
 *
 * `preTurnAnswered` is the discovery state BEFORE this turn's extractor merge
 * (jobDiscovery + discoveryValues as they stood at turn start): the asked slot
 * is decided from it, because by capture time the extractor has already merged
 * and "first empty" over the merged state names the NEXT slot, not the one
 * asked (17066 item 1 repro: complaint_text on file, what_happened filled by
 * the extractor, the what_happened answer stored in parties). `preTurnSkipped`
 * is the set of slots the owner already skipped on an EARLIER turn (17095
 * item 3) — those are consumed, so the picker names the next open slot.
 * `currentAnswered` is the state at capture time: if the extractor filled the
 * asked slot during this turn, its value stands and the raw words go nowhere —
 * capture only fills what was missed, never overwrites a gated pass.
 *
 * The value is the owner's raw turn, trimmed and capped at the same 300 chars
 * the extraction path caps at (server.ts answerMap), so a captured slot and an
 * extracted slot are the same shape. Non-answers (isNonAnswer) capture nothing.
 * An explicit skip returns `skipped: true` with the asked id so the caller can
 * consume the slot and the next answer lands in the following one.
 */
export function captureInterviewAnswer(
  journeyDiscovery: ReadonlyArray<DiscoveryQuestion>,
  preTurnAnswered: Readonly<Record<string, string>>,
  currentAnswered: Readonly<Record<string, string>>,
  message: string,
  guards: CaptureGuards,
  preTurnSkipped?: ReadonlySet<string>,
): { askedId: string | null; value: string | null; skipped?: boolean } {
  if (!guards.interviewActive || !guards.answerTurn) return { askedId: null, value: null };
  const askedId = pickAskedDiscoveryId(journeyDiscovery, preTurnAnswered, preTurnSkipped);
  if (!askedId) return { askedId: null, value: null };
  const value = String(message ?? "").trim();
  if (!value) return { askedId: null, value: null };
  // An explicit skip consumes the asked slot (17095 item 3) — unless the
  // extractor already filled it this turn, in which case there is nothing to
  // skip and the slot holds the extractor's value.
  if (isExplicitSkip(value)) {
    const now = currentAnswered[askedId];
    if (typeof now === "string" && now.trim()) return { askedId: null, value: null };
    return { askedId, value: null, skipped: true };
  }
  if (isNonAnswer(value)) return { askedId: null, value: null };
  // The extractor may have filled the asked slot during this turn — its value
  // stands; the raw words do not go into the next empty slot instead.
  const now = currentAnswered[askedId];
  if (typeof now === "string" && now.trim()) return { askedId, value: null };
  return { askedId, value: value.slice(0, 300) };
}
/**
 * Apply a model-extracted value into a discovery slot. A form-entered tag marks
 * the ORIGINAL form-entered value, never whatever the extractor later writes
 * into that slot (#20641 H-23). When an extracted value lands on a slot that
 * still carries a form tag, the tag is removed from BOTH the live set and the
 * `revokedFormTags` set (so persistJourneyData also removes it from persisted
 * data.discovery_form instead of letting a stale tag re-trust the replaced
 * value on later turns).
 */
export function applyExtractedDiscoveryValue(opts: {
  slotId: string;
  value: string;
  discoveryValues: Record<string, string>;
  formTags: Set<string>;
  revokedFormTags?: Set<string>;
}): void {
  const { slotId, value, discoveryValues, formTags, revokedFormTags } = opts;
  if (formTags.has(slotId)) {
    formTags.delete(slotId);
    revokedFormTags?.add(slotId);
  }
  discoveryValues[slotId] = value;
}

/** Persisted discovery_form ids minus those revoked by an extractor replacement. */
export function withoutRevokedDiscoveryFormTags(
  persistedFormTags: Iterable<string>,
  revokedFormTags: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  for (const id of persistedFormTags) {
    if (!revokedFormTags.has(id) && !out.includes(id)) out.push(id);
  }
  return out;
}
