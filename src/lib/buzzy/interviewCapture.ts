/**
 * QA bug 2 (room 17049, review fixes 17066) — deterministic capture of
 * interview answers.
 *
 * The discovery journeys (reminder, proposal, handover, quote, research,
 * complaint) ask their questions in order, ONE AT A TIME, and track what they
 * already have. The owner answers in plain words. Until this fix the ONLY path
 * from an answer to a stored value was the model extractor (extractDecisions
 * -> mergeExtracted), and its discoveryTokensOwned gate rejects a paraphrase
 * that drops the owner's tokens: a what_happened answer that names dates and a
 * sequence of events gets compressed, fails the gate, and the value is lost —
 * 4 of 5 in QA — and the turn-4 repair could not cite the owner's account
 * afterwards.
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
 * QA bug 2 review item 2 (room 17066): a turn is not always an answer. These
 * are the non-answers that used to be stored word for word — a question back
 * ("What do you mean by what happened?"), a skip ("skip", "I don't know
 * yet."), a correction of an earlier answer ("Actually, it was Tuesday"), and
 * small talk ("hey", "thanks!"). isCommandAnswer only catches turns that START
 * with a command verb, so it cannot see any of these. Deliberately conservative:
 * only whole-message skips and small talk, clear correction/question openers.
 * An arbitrary off-topic paragraph cannot be caught deterministically — that
 * is the model lane's job; this guard covers the shapes QA actually hit.
 */
export function isNonAnswer(text: string): boolean {
  const t = text.trim();
  if (!t) return true;
  // A question back to BeeZilla rather than an answer to it.
  if (t.endsWith("?")) return true;
  if (/^(what|why|how|who|whom|when|where|which)\s+(do|does|did|is|are|was|were|can|could|would|should|shall|may|might)\b/i.test(t)) return true;
  if (/^(do|does|did|will)\s+(you|we)\b/i.test(t)) return true;
  // A request to START the work, not an answer to the interview: the vague
  // opener that begins a journey ("Hi, I'd like a research brief please.")
  // was captured verbatim into the first slot on the PR head — the #764 probe
  // (test-research-brief-http.mjs "the opener persisted no discovery answer")
  // caught it. The greeting and "please" are optional; the request core is
  // what matters. isCommandAnswer only catches command-verb starts, so these
  // polite and first-person forms are this guard's. Trade-off: an answer that
  // genuinely starts "I need …" is left to the extractor lane — bounded loss,
  // and the probe's declarative answers ("It's about …", "One screen is
  // enough.") are never touched.
  if (/^(?:(?:hi|hey|hello|yo|sup)\b[,!]\s+)?(?:please\s+)?(?:i'?d like|i would like|i want|i need|can you|could you|would you|help me|give me|set up|start (?:a|an|the|my|our)\b|make (?:a|an|the|me)\b|write (?:a|an|the|me|up)\b|create (?:a|an|the)\b|build (?:a|an|the|me)\b|produce (?:a|an|the)\b)/i.test(t)) return true;
  // A skip — whole message only, so "skip it" is a skip but "no, the roof
  // leaked" (a correction with content) is not swallowed here.
  if (/^(skip( it| this)?|next( question| one)?|pass|move on|nothing( to add| for now)?|none|no|nope|n\/?a|idk|i ?don'?t know( yet)?|do ?n'?t know( yet)?|not sure( yet)?|unsure|no idea|haven'?t (got|decided|done|thought about it)( yet)?|maybe later|later|tbd|ask me again)[\s.!]*$/i.test(t)) return true;
  // A correction of an earlier answer: it belongs to the slot that already
  // holds a value, never to the slot being asked now.
  if (/^(actually\b|no,|no —|no -|i meant\b|i correct|correction|that'?s wrong|that is wrong|wrong,|oops\b|scratch that|let me (rephrase|correct|say|redo)\b|not quite|close,? but|hold on|wait\b)/i.test(t)) return true;
  // Small talk — the off-topic turns an interview actually gets.
  if (/^(hi|hey|hello|yo|sup|good (morning|afternoon|evening)|thanks|thank you|ty|thx|bye|goodbye|see (ya|you)|ok|okay|k|cool|nice|great|sure|yes|yeah|yep|nope|lol|haha)\b[\s.!]*$/i.test(t)) return true;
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
 * the extractor, the what_happened answer stored in parties). `currentAnswered`
 * is the state at capture time: if the extractor filled the asked slot during
 * this turn, its value stands and the raw words go nowhere — capture only fills
 * what was missed, never overwrites a gated pass.
 *
 * The value is the owner's raw turn, trimmed and capped at the same 300 chars
 * the extraction path caps at (server.ts answerMap), so a captured slot and an
 * extracted slot are the same shape. Non-answers (isNonAnswer) capture nothing.
 */
export function captureInterviewAnswer(
  journeyDiscovery: ReadonlyArray<DiscoveryQuestion>,
  preTurnAnswered: Readonly<Record<string, string>>,
  currentAnswered: Readonly<Record<string, string>>,
  message: string,
  guards: CaptureGuards,
): { askedId: string | null; value: string | null } {
  if (!guards.interviewActive || !guards.answerTurn) return { askedId: null, value: null };
  const askedId = pickAskedDiscoveryId(journeyDiscovery, preTurnAnswered);
  if (!askedId) return { askedId: null, value: null };
  const value = String(message ?? "").trim();
  if (!value || isNonAnswer(value)) return { askedId: null, value: null };
  // The extractor may have filled the asked slot during this turn — its value
  // stands; the raw words do not go into the next empty slot instead.
  const now = currentAnswered[askedId];
  if (typeof now === "string" && now.trim()) return { askedId, value: null };
  return { askedId, value: value.slice(0, 300) };
}