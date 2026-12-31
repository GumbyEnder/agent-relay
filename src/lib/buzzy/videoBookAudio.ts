/** Pure audio acceptance and mixing for the video-book worker. */
const SHORT_FORMS = new Map(Object.entries({ mr: "mister", mrs: "missus", dr: "doctor", st: "saint", mt: "mount", vs: "versus", ok: "okay", dollar: "dollars", cent: "cents",
  grey: "gray", defence: "defense", offence: "offense", licence: "license", practise: "practice", plough: "plow" }));
function spokenWords(s: string): string[] {
  return (String(s ?? "").normalize("NFKC").toLowerCase().replace(/[’‘]/gu, "'")
    .replace(/(\d),(?=\d{3}\b)/g, "$1")
    .replace(/\$\s?(\d+)\.(\d\d)\b/g, (_m, dollars, cents) => `${dollars} dollars${cents === "00" ? "" : ` and ${Number(cents)} cents`}`)
    .replace(/\$\s?(\d+(?:\.\d+)?)/g, "$1 dollars").replace(/(\d)\.(\d+)/g, (_m, whole, rest: string) => `${whole} point ${rest.split("").join(" ")}`)
    .replace(/(^|[\s(“"'])[-−](?=\d)/g, "$1minus ").replace(/%/g, " percent").replace(/\bper cent\b/g, "percent").replace(/&/g, " and ")
    .match(/[\p{L}\p{N}]+(?:'[\p{L}\p{N}]+)*/gu) ?? []).map((word) => SHORT_FORMS.get(word) ?? word);
}

const CARDINALS = new Map<string, number>([
  ..."zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen"
    .split(" ").map((word, i): [string, number] => [word, i]),
  ..."twenty thirty forty fifty sixty seventy eighty ninety".split(" ").map((word, i): [string, number] => [word, (i + 2) * 10]),
  ["hundred", 100], ["thousand", 1000], ["million", 1_000_000],
]);
const ORDINALS = new Map(Object.entries({ first: "one", second: "two", third: "three", fifth: "five", eighth: "eight", ninth: "nine", twelfth: "twelve" }));

function numberWord(word = ""): { value: number; ordinal: boolean } | null {
  const plain = CARDINALS.get(word);
  if (plain != null) return { value: plain, ordinal: false };
  const base = ORDINALS.get(word) ?? (word.endsWith("ieth") ? `${word.slice(0, -4)}y` : word.endsWith("th") ? word.slice(0, -2) : "");
  const value = CARDINALS.get(base);
  return value == null ? null : { value, ordinal: true };
}

/** One written form for numbers, so "forty-nine" matches "49" while an added number still shows. */
function written(words: string[]): string[] {
  const out: string[] = [];
  let total = 0, part = 0, open = false;
  const close = (suffix = "") => {
    if (open) out.push(`#${total + part}${suffix}`);
    total = part = 0;
    open = false;
  };
  words.forEach((word, i) => {
    const digits = /^(\d+)(st|nd|rd|th)?$/.exec(word);
    if (digits) { close(); out.push(`#${Number(digits[1])}${digits[2] ? "o" : ""}`); return; }
    const next = numberWord(words[i + 1]);
    if (word === "and" && open && part % 100 === 0 && next && next.value < 100) return;
    const number = numberWord(word);
    if (!number) { close(); out.push(word); return; }
    const { value, ordinal } = number;
    if (value === 100 && open && part > 0 && part < 100) part *= 100;
    else if (value >= 1000 && open && part > 0) { total += part * value; part = 0; }
    else if (value >= 1000) { close(); total = value; }
    else if (value === 100) { close(); part = value; }
    else {
      const joins = open && value > 0 && total + part > 0 && (part % 100 === 0 || (part % 100 >= 20 && part % 10 === 0 && value < 10));
      if (!joins) close();
      part += value;
    }
    open = true;
    if (ordinal) close("o");
  });
  close();
  // A year read in two halves ("nineteen eighty-four") is the same as "1984".
  return out.reduce<string[]>((joined, word) => {
    const prior = joined.at(-1);
    if (prior && /^#\d\d$/.test(prior) && /^#\d\d$/.test(word)) joined[joined.length - 1] = prior + word.slice(1);
    else joined.push(word);
    return joined;
  }, []);
}

const compared = (meant: string, transcript: string): [string[], string[]] => [written(spokenWords(meant)), written(spokenWords(transcript))];

/** Spellings that sound the same: "Orpah"/"Orpa", "honour"/"honor", "travelling"/"traveling", "metre"/"meter". */
const sound = (word: string) => word.replace(/([aeiou])h$/, "$1").replace(/(\p{L}{2,})our/u, "$1or")
  .replace(/^(travel|cancel|marvel|label|level|model|counsel|jewel|quarrel|signal|equal|fuel|dial|total|shovel|tunnel|channel|towel|unravel)l(?=ed$|ing$|er$|ers$)/, "$1")
  .replace(/^(worship|kidnap)p(?=ed$|ing$|er$|ers$)/, "$1").replace(/(\p{L}{2,})tre(s?)$/u, "$1ter$2").replace(/(\p{L}{3,})is(e|es|ed|ing)$/u, "$1iz$2");
const sameWord = (a: string, b: string) => a === b || sound(a) === sound(b);

/** Words that often start a sentence: a capital does not make them names. */
const COMMON = new Set(("a about after again all also although an and another any are around as at be because been before behold both but by can come could did do down each even every for from go had has have he her here him his how i if in into is it its just let many may me more most my no nor not now of off on once one only or other our out over own same see she should so some still such than that the their them then there these they thing things this those though through thus to too under until up upon us very was we well were what when where whether which while who whom why will with without would yes yet you your").split(" "));

/** How many letters differ between two words. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(next[j - 1]! + 1, row[j]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length]!;
}

/** Sound that exists and is not much longer than these words take to say. Narration runs about
 * a third of a second a word, so extra speech on a short line shows here. When the voice sent no
 * transcript of its audio, length is the only evidence, so the bound is tighter. */
function naturalLength(meant: string, pcm: Buffer, unheard = false): boolean {
  const words = spokenWords(meant).reduce((count, word) => count + (/^\d+$/.test(word) ? word.length : 1), 0);
  const seconds = pcm.length / 48_000;
  const longest = unheard ? Math.max(1.8, words * .6 + .8) : Math.max(2.4, words * .6 + 1.5, words * .85);
  if (!words || !pcm.length || pcm.length % 2 || seconds < Math.max(.08, words * .08) || seconds > longest) return false;
  for (let i = 0; i < pcm.length; i += 2) if (pcm.readInt16LE(i) !== 0) return true;
  return false;
}

/** No timestamps are supplied by the voice lane. Reject suspicious duration or transcript,
 * rather than guessing where to cut audio or retaining a rejected take. */
export function cleanVoiceTake(meant: string, transcript: string, pcm: Buffer, unheard = false): boolean {
  const [wanted, heard] = compared(meant, transcript);
  if (wanted.length !== heard.length || wanted.some((word, i) => !sameWord(word, heard[i]!))) return false;
  return naturalLength(meant, pcm, unheard);
}

/** How far a take that added no words is from the line: words it dropped, or one word the
 * transcript spelt its own way in a longer line. Null when it added words or says something else. */
function slips(meant: string, transcript: string): number | null {
  const [wanted, heard] = compared(meant, transcript);
  if (wanted.length === heard.length && wanted.length >= 5) {
    const wrong = wanted.flatMap((word, i) => sameWord(word, heard[i]!) ? [] : [[word, heard[i]!] as const]);
    if (wrong.length === 1) {
      // Only a name the transcript spells its own way: a letter off, or two in a longer one. Any
      // other word, and any number, is a different word.
      const [word, said] = wrong[0]!;
      const name = !COMMON.has(word) && !COMMON.has(said) &&
        [...meant.matchAll(/\p{Lu}[\p{L}'’]*/gu)].some((m) => spokenWords(m[0])[0] === word && (m.index > 0 || word.length >= 5));
      return name && word.length >= 4 && distance(word, said) <= (word.length >= 5 ? 2 : 1) ? 1 : null;
    }
  }
  let at = 0;
  for (const word of heard) {
    while (at < wanted.length && !sameWord(wanted[at]!, word)) at++;
    if (at++ >= wanted.length) return null;
  }
  const dropped = wanted.length - heard.length;
  return dropped <= wanted.length * .125 ? dropped : null;
}

/**
 * How a line is written for the voice. One that ends in the middle of a sentence ("Ruth said,", or words split off at a
 * semicolon) makes a voice go on with what comes next. Closed with a full stop it ends there, and the words are the same.
 * A line of a few words is closed from the first try, a longer one when a try has gone wrong. (Seen live, 26 December
 * 2026: "Ruth said," came back with the vow behind it, six times out of six.)
 */
export function lineToSay(part: string, attempt: number): string {
  const text = part.trim();
  if (/[.!?…]["'”’)\]]*$/u.test(text) || (attempt === 0 && !fewWords(text))) return text;
  const end = /^([\s\S]*?)[\s,;:–—-]*(["'”’)\]]*)$/u.exec(text)!;
  return `${end[1]}.${end[2]}`;
}
const fewWords = (text: string) => spokenWords(text).length <= 4;

/** What the voice is told to do with that line. */
export function sayOrder(part: string, attempt: number): string {
  if (fewWords(part)) return "Say only those few words aloud and stop there: nothing before them, nothing after them, and do not go on with the story.";
  return attempt ? "Say only that message aloud, every word exactly as written, nothing before or after it." : "Say only that message aloud, exactly as written, as directed.";
}

/** A line in parts of at most `most` letters, split at sentence ends, and with `commas` also inside a sentence. */
export function speechParts(text: string, most = 280, commas = false): string[] {
  const parts: string[] = [];
  let cur = "";
  for (const s of text.match(commas ? /[^.!?;:,]+[.!?;:,]*["'”’)\]]*\s*/g : /[^.!?;:]+[.!?;:]*\s*/g) ?? [text]) {
    if ((cur + s).length > most && cur) { parts.push(cur.trim()); cur = ""; }
    cur += s;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

export type VoiceTake = { pcm: Buffer; transcript: string; unheard?: boolean };
export class VoiceVerificationExhausted extends Error {}
/** A take with added words never enters the book. When no try is exact, one that only slipped on a
 * word is kept (the line is marked for review) so that one stubborn word can't stop a book. */
export async function verifiedVoiceTake(meant: string, tries: number, record: (attempt: number) => Promise<VoiceTake>): Promise<VoiceTake> {
  let spare: (VoiceTake & { slipped: number }) | null = null;
  for (let attempt = 0; attempt < tries; attempt++) {
    const take = await record(attempt);
    if (cleanVoiceTake(meant, take.transcript, take.pcm, take.unheard)) return take;
    const slipped = slips(meant, take.transcript);
    if (slipped != null && naturalLength(meant, take.pcm, take.unheard) && (!spare || slipped < spare.slipped)) spare = { ...take, slipped };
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
