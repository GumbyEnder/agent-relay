/**
 * Live talk, the server's half: stop talking without giving up the turn.
 *
 * When someone talks over a reply, the page stops the sound at once. The turn behind it still runs:
 * the reply has to be stored, and closing the stream would cancel the work (chat.nitro.ts
 * personLeft). Until now the page had to wait for the whole reply to be read out, and paid for,
 * before the next message could go. A hush ends only the reading.
 *
 * Kept in this process's memory: a hush that reaches another server process finds nothing and says
 * so (`stopped: false`), and the page waits for the reading to end, as it always did.
 */

export interface Speaking {
  /** Stops reading a finished reply aloud. The words are settled, so nothing is lost. */
  reading: AbortController;
  /** Stops a reply that is spoken as it is written. What was said so far is the reply. */
  talking: AbortController;
}

const speaking = new Map<string, Speaking>();
const keyOf = (userId: string, attemptId: string) => `${userId}\n${attemptId}`;

/** A spoken turn starts. Call what comes back when it ends. */
export function speakingTurn(userId: string, attemptId: string | null | undefined, turn: Speaking): () => void {
  if (!attemptId) return () => {};
  const key = keyOf(userId, attemptId);
  speaking.set(key, turn);
  return () => { if (speaking.get(key) === turn) speaking.delete(key); };
}

/**
 * Be quiet now. `keep`: a reply spoken as it is written may finish its words, and only the
 * reading of a finished one stops. Only the person's own turn: the key starts with their id.
 */
export function hush(userId: string, attemptId: string, keep = false): boolean {
  const turn = speaking.get(keyOf(userId, attemptId));
  if (!turn) return false;
  turn.reading.abort();
  if (!keep) turn.talking.abort();
  return true;
}

/** What the page says was heard of the last reply before they talked over it: the end of it. */
export function cleanHeard(value: unknown): string | null {
  if (typeof value !== "string") return null;
  return value.replace(/\s+/g, " ").trim().slice(-160);
}

/**
 * Tells the model where the person stopped listening. The words are quoted only when they really
 * are in its last reply, so this can never put words in its mouth.
 */
export function heardNote(heard: string | null, lastReply: string | null | undefined): string | null {
  if (heard === null || !lastReply) return null;
  const reply = lastReply.replace(/\s+/g, " ").trim();
  const at = heard ? reply.lastIndexOf(heard) : -1;
  if (heard && at >= 0 && !/[\p{L}\p{N}]/u.test(reply.slice(at + heard.length))) return null; // heard it all
  const where = !heard
    ? "They heard none of it aloud."
    : at >= 0
      ? `The last words they heard were: "${heard.slice(-80).replace(/^\S*\s/, "").replace(/"/g, "'")}".`
      : "They heard only the start of it.";
  return (
    "This is a live spoken conversation, and the person started talking while your last reply was being read aloud. " +
    `${where} Don't assume they know the rest, and don't start it over: answer what they just said, and bring back ` +
    "something from the part they missed only if it matters to that."
  );
}
