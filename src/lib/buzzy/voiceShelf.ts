/**
 * The shelf where the words of a count stay when the server restarts (beatVoice.ts; migrations/0106).
 * One row for each phrase or line, in one voice, as the voice said it. Nothing of a person is in it.
 */
import { getSql } from "@/lib/db";
import type { Shelf } from "./beatVoice";

/** Two dozen patterns and voices: more than people ask for. Beyond it a take is kept in memory only, as before. */
const MOST = 120;
/** A take lasts four to six seconds, 250 KB. Now and then the voice goes on in silence for twenty: that one isn't worth a megabyte. */
const LONGEST = 10 * 24_000;

export const voiceShelf: Shelf = {
  async get(key) {
    const sql = await getSql();
    const row = (await sql<{ words: string; pcm: Uint8Array }>`SELECT words, pcm FROM buzzy_voice_takes WHERE key = ${key}`)[0];
    if (!row) return null;
    // A copy: the database driver's bytes may begin at an odd place.
    const bytes = Uint8Array.from(row.pcm);
    return { words: row.words, pcm: new Int16Array(bytes.buffer, 0, bytes.length >> 1) };
  },
  async put(key, { pcm, words }) {
    if (pcm.length > LONGEST) return;
    const sql = await getSql();
    const bytes = Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    await sql`
      INSERT INTO buzzy_voice_takes (key, words, pcm)
      SELECT ${key}::text, ${words}::text, ${bytes}::bytea
      WHERE (SELECT count(*) FROM buzzy_voice_takes) < ${MOST} OR EXISTS (SELECT 1 FROM buzzy_voice_takes WHERE key = ${key})
      ON CONFLICT (key) DO UPDATE SET words = EXCLUDED.words, pcm = EXCLUDED.pcm, created_at = now()`;
  },
};
