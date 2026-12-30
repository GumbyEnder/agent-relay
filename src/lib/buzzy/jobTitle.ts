/**
 * What a work item is called.
 *
 * A job is named after the goal the person opened with, not after the answer
 * they gave last. Measured 2026-12-14 on 42d46876, walking the five-step
 * journey: the owner opened with their goal, answered two interview questions,
 * approved a draft — and the work item was called "What would make you
 * incredibly satisfied". The title fell through to the extractor's `end_goal`
 * slot, and every later turn rewrites that slot, so the folder ended up named
 * after the last thing said rather than the thing the job exists for.
 *
 * The rule: the conversation's first substantive owner statement wins, once the
 * conversation has one. Everything that already decided the title keeps its
 * place and its order — a rendered document's own title first, then the title an
 * existing item already carries (a follow-up turn is a revision of that item,
 * not a rename) — and the old fallbacks (`end_goal`, `challenge`, this turn's
 * message) are untouched. Only a conversation that already holds an owner turn
 * is affected, so a single-message chat titles exactly as it does today.
 */

export type ChatTurn = { role: string; content: string };

/**
 * Replies that carry no job description. Bare acknowledgements are skipped so
 * "Hi" or "Sounds good" never becomes a folder name; anything that actually
 * says what the work is gets through ("Fix my roof" is three words and a job).
 */
const FILLER = /^(hi|hello|hey|yes|yeah|yep|no|nope|ok|okay|sure|thanks|thank you|cheers|great|fine|correct|right|exactly|sounds good|got it|do it|go ahead|continue|next|please do)[.!\s]*$/i;

/**
 * A line the app wrote about the turn, not the person speaking. Clients open a
 * conversation with a preamble ("Context: the user came from the 3D Models
 * expert page…"); it is a `user` row in the stored history, and it is four
 * words long, so without this it would be the first "goal" and the folder would
 * be named after the page the person arrived from. server.ts already treats
 * this exact prefix as machine framing (`cameFromExpert`).
 */
const APP_PREAMBLE = /^context:\s*the user came from\b/i;

function clean(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** Does this turn describe the job, or is it the noise around one? */
export function isGoalStatement(text: string): boolean {
  const said = clean(text);
  if (!said) return false;
  if (APP_PREAMBLE.test(said)) return false;
  if (FILLER.test(said)) return false;
  const words = said.split(" ").filter(Boolean);
  return words.length >= 3 || said.length >= 24;
}

/**
 * The person's opening goal: the first substantive owner turn in the
 * conversation, in the order it was said. Empty when the conversation has not
 * got one yet (a first turn, or one that only said hello).
 */
export function openingGoal(history: ReadonlyArray<ChatTurn> | null | undefined): string {
  if (!Array.isArray(history)) return "";
  for (const turn of history) {
    if (!turn || turn.role !== "user") continue;
    const said = clean(turn.content);
    if (isGoalStatement(said)) return said;
  }
  return "";
}

export type TitleInputs = {
  /** Title the turn's rendered document carries, when it made one. */
  renderedDocTitle?: unknown;
  /** Title the existing work item already carries, when this turn continues one. */
  previousTitle?: unknown;
  /** Earlier turns of this conversation, oldest first — the current message is not one of them. */
  history?: ReadonlyArray<ChatTurn> | null;
  /** This turn's message. */
  message?: unknown;
  /** Extractor slots, which later turns rewrite. */
  endGoal?: unknown;
  challenge?: unknown;
};

/**
 * The work item's title. Never empty: a turn with nothing to go on is a
 * "New job", not a blank folder.
 */
export function resolveJobTitle(input: TitleInputs): string {
  const docTitle = clean(input.renderedDocTitle);
  if (docTitle) return docTitle;
  const previous = clean(input.previousTitle);
  if (previous) return previous;
  const goal = openingGoal(input.history);
  if (goal) return goal;
  // A slot set to "skipped" is the interview saying it never got an answer —
  // not a title.
  const endGoal = clean(input.endGoal);
  if (endGoal && endGoal !== "skipped") return endGoal;
  const challenge = clean(input.challenge);
  if (challenge && challenge !== "skipped") return challenge;
  const said = clean(input.message);
  if (said) return said;
  return "New job";
}
