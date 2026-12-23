/** Pure audio acceptance and mixing for the video-book worker. */
const SHORT_FORMS: Record<string, string> = { mr: "mister", mrs: "missus", dr: "doctor", st: "saint", mt: "mount", vs: "versus" };
function spokenWords(s: string): string[] {
  return (String(s ?? "").normalize("NFKC").toLowerCase().replace(/[’‘]/gu, "'")
    .match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) ?? []).map((word) => SHORT_FORMS[word] ?? word);
}

/** A transcript writes numbers its own way ("49" or "forty-nine"), so they are not compared. */
const NUMBER_WORD = /^(?:\p{N}+(?:st|nd|rd|th|s)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|thousand|million|first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)$/u;
/** Both sides' words; numbers are left out only when the line itself has one, so added ones still show. */
function compared(meant: string, transcript: string): [string[], string[]] {
  const wanted = spokenWords(meant), heard = spokenWords(transcript);
  if (!wanted.some((word) => NUMBER_WORD.test(word))) return [wanted, heard];
  const plain = (words: string[]) => words.filter((word) => !NUMBER_WORD.test(word));
  return [plain(wanted), plain(heard)];
}

/** The same word, allowing one letter of spelling difference in a longer word ("Marah", "Mara"). */
function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  if (short.length < 4 || long.length - short.length > 1) return false;
  let i = 0;
  while (i < short.length && short[i] === long[i]) i++;
  return short.slice(short.length === long.length ? i + 1 : i) === long.slice(i + 1);
}

/** Sound that exists and is not much longer than these words take to say. Narration runs about
 * a third of a second a word, so extra speech on a short line shows here. */
function naturalLength(meant: string, pcm: Buffer): boolean {
  const words = spokenWords(meant).length;
  const seconds = pcm.length / 48_000;
  if (!words || !pcm.length || pcm.length % 2 || seconds < Math.max(.08, words * .08) ||
      seconds > Math.max(2.4, words * .6 + 1.5)) return false;
  for (let i = 0; i < pcm.length; i += 2) if (pcm.readInt16LE(i) !== 0) return true;
  return false;
}

/** No timestamps are supplied by the voice lane. Reject suspicious duration or transcript,
 * rather than guessing where to cut audio or retaining a rejected take. */
export function cleanVoiceTake(meant: string, transcript: string, pcm: Buffer): boolean {
  const [wanted, heard] = compared(meant, transcript);
  if (wanted.length !== heard.length || wanted.some((word, i) => !sameWord(word, heard[i]!))) return false;
  return naturalLength(meant, pcm);
}

/** How far a take that added no words is from the line: words it dropped, or one word the
 * transcript wrote differently in a longer line. Null when it added words or differs more. */
function slips(meant: string, transcript: string): number | null {
  const [wanted, heard] = compared(meant, transcript);
  if (wanted.length === heard.length && wanted.length >= 5 &&
      wanted.filter((word, i) => !sameWord(word, heard[i]!)).length === 1) return 1;
  let at = 0;
  for (const word of heard) {
    while (at < wanted.length && !sameWord(wanted[at]!, word)) at++;
    if (at++ >= wanted.length) return null;
  }
  const dropped = wanted.length - heard.length;
  return dropped <= wanted.length * .125 ? dropped : null;
}

export type VoiceTake = { pcm: Buffer; transcript: string };
export class VoiceVerificationExhausted extends Error {}
/** A take with added words never enters the book. When no try is exact, one that only slipped on a
 * word is kept (the line is marked for review) so that one stubborn word can't stop a book. */
export async function verifiedVoiceTake(meant: string, tries: number, record: (attempt: number) => Promise<VoiceTake>): Promise<VoiceTake> {
  let spare: (VoiceTake & { slipped: number }) | null = null;
  for (let attempt = 0; attempt < tries; attempt++) {
    const take = await record(attempt);
    if (cleanVoiceTake(meant, take.transcript, take.pcm)) return take;
    const slipped = slips(meant, take.transcript);
    if (slipped != null && naturalLength(meant, take.pcm) && (!spare || slipped < spare.slipped)) spare = { ...take, slipped };
  }
  if (spare) return { pcm: spare.pcm, transcript: spare.transcript };
  throw new VoiceVerificationExhausted("The voice could not read the line exactly within a natural duration.");
}

/** Record separate voices staggered by 40ms. Give the group up to +6dB of gain,
 * limited by the actual mixed peak, not clipping individual samples. */
export function mixGroupPcm16(parts: Buffer[], rate = 24_000): Buffer {
  if (parts.length === 1) return parts[0]!;
  const offsets = parts.map((_, i) => Math.round(i * .040 * rate));
  const samples = Math.max(0, ...parts.map((part, i) => (part.length >> 1) + offsets[i]!));
  const out = Buffer.alloc(samples * 2);
  let peak = 0;
  for (let i = 0; i < samples; i++) {
    let sum = 0;
    for (let j = 0; j < parts.length; j++) {
      const take = parts[j]!;
      const index = (i - offsets[j]!) * 2;
      if (index >= 0 && index + 1 < take.length) sum += take.readInt16LE(index);
    }
    const average = Math.round(sum / parts.length);
    out.writeInt16LE(average, i * 2);
    peak = Math.max(peak, Math.abs(average));
  }
  const gain = peak ? Math.min(2, 32767 / peak) : 1;
  // A full-scale take is already as loud as it can safely be.
  if (gain > 1) for (let i = 0; i < out.length; i += 2) {
    out.writeInt16LE(Math.round(out.readInt16LE(i) * gain), i);
  }
  return out;
}

/** Fold a tiny reporting tag into immediately preceding narration, never across
 * a different speaker, a scene boundary, or already recorded audio. */
export function mergeShortNarrationTags<T extends { say: string; who: string; speakers?: string[]; voice?: unknown }>(lines: T[], narrator: string): T[] {
  const merged: T[] = [];
  for (const line of lines) {
    const prior = merged.at(-1);
    const words = spokenWords(line.say);
    const tag = words.length >= 2 && words.length <= 4 &&
      /\b(?:said|says|asked|answered|replied|spoke|cried|whispered|shouted|added|told)\b/i.test(line.say) &&
      !/["“”]/.test(line.say);
    if (tag && prior && prior.who === narrator && line.who === narrator &&
        !prior.speakers?.length && !line.speakers?.length && !prior.voice && !line.voice) {
      merged[merged.length - 1] = { ...prior, say: prior.say + " " + line.say };
    } else merged.push(line);
  }
  return merged;
}
