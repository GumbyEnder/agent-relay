/** Pure audio acceptance and mixing for the video-book worker. */
function spokenWords(s: string): string[] {
  return String(s ?? "").normalize("NFKC").toLowerCase().replace(/[’‘]/gu, "'")
    .match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) ?? [];
}

/** No timestamps are supplied by the voice lane. Reject suspicious duration or transcript,
 * rather than guessing where to cut audio or retaining a rejected take. */
export function cleanVoiceTake(meant: string, transcript: string, pcm: Buffer): boolean {
  const wanted = spokenWords(meant);
  const heard = spokenWords(transcript);
  const seconds = pcm.length / 48_000;
  if (!wanted.length || wanted.length !== heard.length || wanted.some((word, i) => word !== heard[i])) return false;
  if (!pcm.length || pcm.length % 2 || seconds < Math.max(.08, wanted.length * .08) ||
      seconds > Math.max(2, wanted.length * .9 + .8)) return false;
  for (let i = 0; i < pcm.length; i += 2) if (pcm.readInt16LE(i) !== 0) return true;
  return false;
}

export type VoiceTake = { pcm: Buffer; transcript: string };
export class VoiceVerificationExhausted extends Error {}
/** Each failed take stays out of the book; provider usage is metered by the recorder. */
export async function verifiedVoiceTake(meant: string, tries: number, record: (attempt: number) => Promise<VoiceTake>): Promise<VoiceTake> {
  for (let attempt = 0; attempt < tries; attempt++) {
    const take = await record(attempt);
    if (cleanVoiceTake(meant, take.transcript, take.pcm)) return take;
  }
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
