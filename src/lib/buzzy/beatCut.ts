/**
 * Cutting a spoken take ("In… two… three… four.") into its words, and finding the moment each word
 * is HEARD to happen (docs/beezilla/ON-THE-BEAT.md). Sound in, sound out: no page, no network.
 *
 * Words that start at even times do not sound even, and neither do words whose vowels do. Morton,
 * Marcus and Frankish (1976) had people line up spoken digits until they sounded regular: "seven" had
 * to start 80 ms before "eight". Marcus (1981) gave the rule: a word is heard at 0.65 of the way from
 * its first sound to its vowel, plus a quarter of the rest of its length. On the digits of the 1976
 * figure that rule is right to about 10 ms, where the start of the sound and the start of the vowel are
 * each off by up to 80 (scripts/test-on-the-beat.ts). At one beat a second people notice about 25 ms
 * (Friberg and Sundberg, 1995).
 */

/** pcm16 from the voice lane: 24 kHz, mono. */
export const TAKE_RATE = 24_000;

export interface WordCut {
  /** The word alone: a little air before it, faded at both ends, as loud as the others. */
  pcm: Int16Array;
  /** Samples from the start of `pcm` to the moment the word is heard to happen. */
  beat: number;
  /** How long the word itself sounds, in seconds. */
  seconds: number;
  /** What was done to its loudness, in dB. */
  gain: number;
  /** Two ways of finding that moment agree. A swallowed or drawn-out word can leave it open by a good 40 ms. */
  clear: boolean;
}

type Samples = Float32Array | Float64Array;

/** One second-order section, run forwards and then backwards, so nothing is moved in time. */
function filtered(x: Samples, b0: number, b1: number, b2: number, a1: number, a2: number, twice = true): Float64Array {
  const once = (src: Samples): Float64Array => {
    const y = new Float64Array(src.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < src.length; i++) {
      const v = b0 * src[i]! + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = src[i]!; y2 = y1; y1 = v;
      y[i] = v;
    }
    return y;
  };
  if (!twice) return once(x);
  return once(once(x).reverse()).reverse();
}

function bandpass(x: Samples, rate: number, hz: number, width: number): Float64Array {
  const w = (2 * Math.PI * hz) / rate, al = (Math.sin(w) * (width / hz)) / 2, a0 = 1 + al;
  return filtered(x, al / a0, 0, -al / a0, (-2 * Math.cos(w)) / a0, (1 - al) / a0);
}
function lowpass(x: Samples, rate: number, hz: number): Float64Array {
  const w = (2 * Math.PI * hz) / rate, al = Math.sin(w) / Math.SQRT2, c = Math.cos(w), a0 = 1 + al;
  return filtered(x, (1 - c) / 2 / a0, (1 - c) / a0, (1 - c) / 2 / a0, (-2 * c) / a0, (1 - al) / a0);
}

/** The energy in some bands, rectified, summed and smoothed, as a part of its loudest moment. */
function energy(x: Samples, rate: number, bands: number[], width: number): Float64Array {
  const sum = new Float64Array(x.length);
  for (const hz of bands) {
    const band = bandpass(x, rate, hz, hz * width);
    for (let i = 0; i < sum.length; i++) sum[i]! += Math.abs(band[i]!);
  }
  const smooth = lowpass(sum, rate, 10);
  let top = 0;
  for (const v of smooth) top = Math.max(top, v);
  return top > 0 ? smooth.map((v) => v / top) : smooth;
}
/**
 * Where vowels are: the energy from 300 to 2000 Hz (after Cummins and Port, 1996), and only as far as a voice sounds
 * under it. The t of BeeZilla's own "two" is as loud as its vowel and lasts an eighth of a second, all of it breath.
 */
function vowelEnergy(x: Samples, rate: number): Float64Array {
  const tone = energy(x, rate, [330, 480, 700, 1000, 1400, 1900], 0.45), voice = energy(x, rate, [130, 200, 300], 0.6);
  return tone.map((v, i) => Math.min(v, voice[i]!));
}

/**
 * Where the first strong vowel begins, in samples: half way up the rise into it. A later syllable
 * ("seven", "twenty") doesn't count. Null when nothing rises.
 */
export function vowelStart(x: Samples, rate = TAKE_RATE): number | null {
  // Smoothing reaches past both ends: a word that starts with the clip still has its whole rise.
  const pad = Math.round(rate * 0.15), y = new Float64Array(x.length + pad * 2);
  for (let i = 0; i < x.length; i++) y[i + pad] = x[i]!;
  const env = vowelEnergy(y, rate);
  let top = 0;
  for (const v of env) top = Math.max(top, v);
  if (top <= 0) return null;
  let peak = -1;
  for (let i = 1; i < env.length - 1 && peak < 0; i++) {
    if (env[i]! >= 0.55 * top && env[i]! >= env[i - 1]! && env[i]! > env[i + 1]!) peak = i;
  }
  if (peak < 0) return null;
  let low = peak;
  for (let i = peak; i > 0; i--) {
    if (env[i]! < env[low]!) low = i;
    // Back up again past the dip before it: that is another sound's fall, not this one's rise.
    else if (env[i]! > env[low]! + 0.15 * env[peak]!) break;
  }
  // Half way up: the rest of the way can take a vowel a tenth of a second ("in"), and nobody waits for that.
  const half = (env[low]! + env[peak]!) / 2;
  let at = peak;
  while (at > low && env[at]! > half) at--;
  return Math.max(0, at - pad);
}

/** The same start found another way, on the voice alone: under 400 Hz it is at half its height for the first time. */
function voiceStart(x: Samples, rate: number): number | null {
  const step = Math.round(rate * 0.002), k = 1 - Math.exp((-2 * Math.PI * 400) / rate), power: number[] = [];
  let y = 0, z = 0, sum = 0;
  for (let i = 0; i < x.length; i++) {
    y += (x[i]! - y) * k;
    z += (y - z) * k;
    sum += z * z;
    if ((i + 1) % step === 0) { power.push(sum); sum = 0; }
  }
  const level = power.slice(2).map((v, i) => Math.sqrt(v + power[i + 1]! + power[i]!)), half = level.reduce((m, v) => Math.max(m, v), 0) / 2;
  const at = half > 0 ? level.findIndex((v) => v >= half) : -1;
  return at < 0 ? null : (at + 1.5) * step;
}

/** Marcus's rule. Any unit; the three moments are where the word's sound starts, its vowel starts, and it ends. */
export function heardAt(from: number, vowel: number, to: number): number {
  return from + 0.65 * (vowel - from) + 0.25 * (to - vowel);
}

/** Loudness as the ear weighs it (ITU-R BS.1770's curve), over the loud part of a word, in dB. */
export function loudness(x: Samples, rate = TAKE_RATE): number {
  const shelf = (() => {
    const a = 10 ** (4 / 40), w = (2 * Math.PI * 1682) / rate, al = Math.sin(w) / (2 * 0.7072), c = Math.cos(w), r = 2 * Math.sqrt(a) * al;
    const a0 = a + 1 - (a - 1) * c + r;
    return filtered(x, (a * (a + 1 + (a - 1) * c + r)) / a0, (-2 * a * (a - 1 + (a + 1) * c)) / a0, (a * (a + 1 + (a - 1) * c - r)) / a0,
      (2 * (a - 1 - (a + 1) * c)) / a0, (a + 1 - (a - 1) * c - r) / a0, false);
  })();
  const step = Math.round(rate * 0.01), rows: number[] = [];
  for (let i = 0; i + step <= shelf.length; i += step) {
    let s = 0;
    for (let k = i; k < i + step; k++) s += shelf[k]! * shelf[k]!;
    rows.push(s / step);
  }
  const top = Math.max(1e-12, ...rows), loud = rows.filter((v) => v > top / 30);
  return 10 * Math.log10(loud.reduce((s, v) => s + v, 0) / Math.max(1, loud.length) || 1e-12);
}

/** Loudness every word is brought to: about where the voice lane speaks. */
export const WORD_LOUDNESS = -20;
const MAX_GAIN_DB = 10, AIR = 0.03, TAIL = 0.09;

interface Stretch { from: number; to: number }

/** The level in dB of every 5 ms, and the loudest of them. */
interface Levels { level: number[]; step: number; top: number }
function levels(x: Float32Array, rate: number): Levels {
  const step = Math.round(rate * 0.005), level: number[] = [];
  for (let i = 0; i + step <= x.length; i += step) {
    let s = 0;
    for (let k = i; k < i + step; k++) s += x[k]! * x[k]!;
    level.push(10 * Math.log10(s / step + 1e-12));
  }
  return { level, step, top: level.reduce((m, v) => Math.max(m, v), -120) };
}

/** Stretches of sound louder than `under` dB below the loudest moment, gaps under 60 ms closed. */
function stretches({ level, step, top }: Levels, under: number): Stretch[] {
  if (top < -50) return [];
  const out: Stretch[] = [];
  let quiet = Infinity;
  level.forEach((v, i) => {
    if (v < top - under) { quiet++; return; }
    if (out.length && quiet < 12) out[out.length - 1]!.to = (i + 1) * step;
    else out.push({ from: i * step, to: (i + 1) * step });
    quiet = 0;
  });
  return out;
}

/**
 * How far under the loudest moment the hush between the words lies: a voice comes with air, or a room. A word's soft
 * edges are only as wide as they stand out from that; taken for part of the word, it would move where the word is heard.
 */
function hushUnder({ level, step, top }: Levels, rate: number, words: Stretch[]): number {
  const near = rate * 0.06, still = level.filter((_, i) => words.every((w) => (i + 1) * step < w.from - near || i * step > w.to + near)).sort((a, b) => a - b);
  return still.length < 8 ? Infinity : top - still[Math.floor(still.length * 0.8)]! - 6;
}

/**
 * How long a stretch of a word is for the ear, in samples: all of it where it is within 24 dB of the word's loudest moment,
 * nothing 36 dB under it, and part of it in between. The f of "four" is a tenth of a second long and hardly heard; in the
 * drawings that the rule was made from it shows for half of that. Counted in full, "four" would come 40 ms late.
 */
function counts({ level, step, top }: Levels, from: number, to: number, peak: number, hush: number): number {
  const line = Math.max(peak - 36, top - hush);
  let sum = 0;
  for (let i = Math.floor(from / step); i < level.length && i * step < to; i++) {
    const inside = Math.min(to, (i + 1) * step) - Math.max(from, i * step);
    sum += Math.max(0, inside) * Math.max(0, Math.min(1, (level[i]! - line) / 12));
  }
  return sum;
}

/**
 * The stretches that can be a word by themselves, each with the crumbs that belong to it: the t of "out" is a short
 * burst after a silence of up to a sixth of a second, and without it the word is another one. A crumb nearer to no word is a click.
 */
function wordLike(all: Stretch[], rate: number): Stretch[] {
  const words = all.filter((s) => s.to - s.from >= rate * 0.06).map((s) => ({ ...s }));
  for (const c of all) {
    if (c.to - c.from >= rate * 0.06) continue;
    const before = words.filter((w) => w.to <= c.from).at(-1), after = words.find((w) => w.from >= c.to);
    const back = before ? c.from - before.to : Infinity, on = after ? after.from - c.to : Infinity;
    if (before && back <= rate * 0.17 && back <= on) before.to = c.to;
    else if (after && on <= rate * 0.05) after.from = c.from;
  }
  return words;
}

/**
 * The `n` words of a take, in order, or null when it can't be cut cleanly: a word ran into the next
 * one, one is missing, or something else was said. The caller then asks for another take.
 */
export function cutWords(pcm: Int16Array, n: number, rate = TAKE_RATE): WordCut[] | null {
  if (n < 1 || pcm.length < rate * 0.1) return null;
  const x = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) x[i] = pcm[i]! / 32768;
  const all = levels(x, rate);
  // Soft consonants first (the f of "four" is 35 dB under its vowel); less and less of them when words touch.
  let found: Stretch[] | null = null;
  for (const under of [40, 34, 28, 23]) {
    const s = wordLike(stretches(all, under), rate);
    if (s.length < n) continue;
    // Too many pieces: a word with a stop in it ("eight", "six") falls apart. Join across the smallest gaps, as long
    // as those are clearly smaller than the pauses that stay.
    while (s.length > n) {
      const gaps = s.slice(1).map((v, i) => v.from - s[i]!.to);
      const at = gaps.indexOf(Math.min(...gaps));
      s.splice(at, 2, { from: s[at]!.from, to: s[at + 1]!.to });
    }
    const pauses = s.slice(1).map((v, i) => v.from - s[i]!.to);
    if (pauses.some((p) => p < rate * 0.1)) continue;
    // Far longer than the others: two words that ran together, while another one fell in two.
    const long = s.map((v) => (v.to - v.from) / rate).sort((a, b) => a - b);
    if (long.at(-1)! > 1.3 || (n > 2 && long.at(-1)! > 0.7 && long.at(-1)! > 2.3 * long[long.length >> 1]!)) continue;
    found = s;
    break;
  }
  if (!found) return null;
  // A word found at 23 dB may have lost its soft consonant: its edges are where it is 46 dB under the loudest moment, as
  // long as that stays on its own side of the pause.
  const hush = hushUnder(all, rate, found), soft = stretches(all, Math.min(46, hush));
  const words = found.map((w, i) => {
    const whole = soft.find((s) => s.from <= w.from && s.to >= w.to);
    const before = i ? found![i - 1]!.to : 0, after = i + 1 < found!.length ? found![i + 1]!.from : x.length;
    const from = i ? Math.max(before + (w.from - before) * 0.5, Math.min(w.from, whole ? whole.from : w.from)) : Math.min(w.from, whole ? whole.from : w.from);
    const to = Math.min(after - (after - w.to) * (i + 1 < found!.length ? 0.5 : 0), Math.max(w.to, whole ? whole.to : w.to));
    return { from, to };
  });
  const cuts: WordCut[] = [];
  for (const [i, w] of words.entries()) {
    const from = Math.max(i ? Math.ceil(words[i - 1]!.to) : 0, Math.round(w.from - AIR * rate));
    const to = Math.min(i + 1 < words.length ? Math.floor(words[i + 1]!.from) : x.length, Math.round(w.to + TAIL * rate));
    const piece = x.slice(from, to);
    const vowel = vowelStart(piece, rate);
    if (vowel === null || vowel > piece.length * 0.8) return null;
    let top = -120;
    for (let i = Math.floor(w.from / all.step); i * all.step < w.to && i < all.level.length; i++) top = Math.max(top, all.level[i]!);
    const heard = (v: number) => heardAt(v - counts(all, w.from, from + v, top, hush), v, v + counts(all, from + v, w.to, top, hush));
    const one = heard(vowel), two = heard(voiceStart(piece, rate) ?? vowel), clear = Math.abs(one - two) <= rate * 0.025;
    const beat = Math.max(0, clear ? one : (one + two) / 2);
    // From its first sound to its last, for telling a drawn-out word.
    const sounds = (i: number) => all.level[i]! >= Math.max(top - 36, all.top - hush);
    let a = Math.floor(w.from / all.step), z = Math.min(all.level.length - 1, Math.ceil(w.to / all.step) - 1);
    while (a < z && !sounds(a)) a++;
    while (z > a && !sounds(z)) z--;
    let peak = 0;
    for (const v of piece) peak = Math.max(peak, Math.abs(v));
    const gain = Math.max(-MAX_GAIN_DB, Math.min(MAX_GAIN_DB, WORD_LOUDNESS - loudness(piece, rate)));
    const k = Math.min(10 ** (gain / 20), 0.89 / Math.max(peak, 1e-6));
    const rise = Math.min(Math.round(rate * 0.005), piece.length >> 2), fall = Math.min(Math.round(rate * 0.04), piece.length >> 2);
    const out = new Int16Array(piece.length);
    for (let j = 0; j < piece.length; j++) {
      const fade = Math.min(1, j / rise, (piece.length - 1 - j) / fall);
      out[j] = Math.round(Math.max(-1, Math.min(1, piece[j]! * k * fade)) * 32767);
    }
    cuts.push({ pcm: out, beat: Math.round(beat), seconds: ((z - a + 1) * all.step) / rate, gain: 20 * Math.log10(k), clear });
  }
  return cuts;
}
