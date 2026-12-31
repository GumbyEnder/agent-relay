/**
 * Live voice, the server's part (docs/beezilla/LIVE-VOICE.md). The page keeps the microphone
 * open and decides when someone has finished, or has talked over the reply
 * (public/buzzy/live-voice.js). The turn itself is the ordinary spoken turn; this adds how to
 * speak in a conversation, and a way to stop a reply that is still being written.
 */

/** What a Live turn is told after the person's words. `heard` is their own page's account of the last reply. */
export function liveVoiceNote(heard?: string): string {
  const cutAt = String(heard ?? "").replace(/\s+/g, " ").trim().slice(-240);
  return (
    "LIVE CONVERSATION: this is spoken, back and forth. Answer in one to three short sentences, the way " +
    "people talk: no lists, no headings, no links read out. Ask at most one question. Say more only when " +
    "they ask for more." +
    (cutAt
      ? ` They talked over your last reply. The last words of it they heard were: "${cutAt}". They did not ` +
        "hear the rest, so do not refer to it as said. Answer what they say now; do not start the old reply again."
      : "")
  );
}

// The replies being spoken now, by person and turn. In memory: the page's request to stop
// reaches the process that is speaking on a single server; on another one the reply just
// runs to its end, unheard.
const speaking = new Map<string, AbortController>();
const keyOf = (userId: string, attemptId: string) => `${userId}:${attemptId}`;

export function speakingNow(userId: string, attemptId: string | null, readout: AbortController): () => void {
  if (!attemptId) return () => {};
  const key = keyOf(userId, attemptId);
  speaking.set(key, readout);
  return () => {
    if (speaking.get(key) === readout) speaking.delete(key);
  };
}

/** Stop speaking one turn. Work it started (a document, a picture) goes on. */
export function hush(userId: string, attemptId: string): boolean {
  const readout = speaking.get(keyOf(userId, attemptId));
  readout?.abort();
  return !!readout;
}
