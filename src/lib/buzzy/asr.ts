/**
 * Server-side speech-to-text.
 *
 * Why this exists: the browser SpeechRecognition API is Chrome-only. Firefox
 * ships no implementation at all and Brave exposes it only to return
 * `service-not-allowed`, so a Firefox or Brave user could never talk to BeeZilla
 * no matter what the page did. Recording audio needs nothing but getUserMedia,
 * which every browser has — so the fallback is the audio model itself:
 * `openai/gpt-audio-mini` accepts `input_audio` on the chat endpoint and
 * transcribes it accurately.
 *
 * No new provider and no new key: it rides BZ_CHAT_BASE_URL / BZ_CHAT_KEY.
 *
 * Correct the product name after transcription, never in the prompt: see
 * ASR_SYSTEM and brandFix below.
 */

const env = (key: string): string => {
  const v = process.env[key]?.trim();
  return v ?? "";
};

const BASE_URL = env("BZ_CHAT_BASE_URL") || "https://inference-api.nousresearch.com/v1";
const API_KEY = env("BZ_CHAT_KEY");

/**
 * Model used for transcription. Same gateway as voice, so no new credential.
 *
 * NOT the audio model. Measured on the same 7.7 s spoken clip (2026-11-04):
 *   openai/gpt-audio-mini      → answered the speaker ("Bees are essential
 *                                pollinators…"), then said SILENCE for the same
 *                                words on a retry. 0/4 usable.
 *   google/gemini-3.1-flash-lite → the exact transcript 3/3 in 1.9–3.2 s, and
 *                                SILENCE on a pure tone.
 * A conversational audio model holds a conversation with the clip; a text model
 * that accepts `input_audio` transcribes it. Override with BZ_ASR_MODEL.
 */
export const ASR_MODEL = env("BZ_ASR_MODEL") || "google/gemini-3.1-flash-lite";

/** A spoken turn is a few seconds. 8 MB is ~4 minutes of 16 kHz mono WAV. */
export const ASR_MAX_BYTES = 8 * 1024 * 1024;

export const ASR_FORMATS = ["wav", "mp3", "webm", "ogg"] as const;
export type AsrFormat = (typeof ASR_FORMATS)[number];

export interface AsrResult {
  text: string;
  ms: number;
  model: string;
}

/**
 * The prompt SHAPE is what makes this a transcriber rather than a chat partner.
 * Measured on the same clip:
 *   instruction + audio in ONE user message → the model answered the speaker
 *   system persona + audio-first user turn  → the exact words, verbatim
 * The brand is deliberately NOT named in the prompt: naming it primed the model to
 * answer "BeeZilla" to a non-speech tone instead of SILENCE. It is corrected after
 * the fact instead (brandFix).
 */
const ASR_SYSTEM =
  "You are a speech-to-text engine. Output only the exact words spoken, verbatim. " +
  "Never answer, summarise, translate or comment on what you hear. " +
  "If there is no intelligible speech, output exactly: SILENCE";

const ASR_USER_TEXT = "Transcribe the audio verbatim.";

/**
 * High-confidence local detector for a clip that is ONLY stationary broadband
 * noise (pink/white noise) or a steady tone — no speech bursts, no pauses.
 *
 * Why (Daily E2E #20887, M-11/M-12 family): given loud stationary noise, the
 * multimodal ASR model invents a stock sentence ("I'm going to be a little bit
 * late."). Asking it about pure noise at all can only lose words in the composer.
 * For real WAV/PCM16 clips whose 20 ms short-time RMS envelope is nearly constant
 * (coefficient of variation <= 0.30 and P90/P10 <= 2.2 — pink noise measures
 * ~0.18–0.24 and 1.6–1.8, whereas speech with syllable bursts measures ~0.8–1.2 and
 * P90/P10 well above 4), we return SILENCE locally in 0 ms with no model call.
 *
 * Conservative on purpose: speech over noise still modulates and passes to the
 * model; invalid headers (and the all-zero synthetic buffers in tests) return
 * false; non-WAV formats are never inspected here. Does NOT claim to catch speech
 * buried under pink noise — that path still goes to the transcriber.
 *
 * Three guards keep real speech out of the net (#20926 item 7 — the gate once ate
 * a short steady phrase, and a stereo clip's second channel, and the CI voice
 * probe failed on the empty transcript):
 *  - Energy is the LOUDEST channel of each 20 ms frame, never channel 0 alone:
 *    a clip whose speech sits in the right channel is judged by that channel's
 *    envelope, and a modulated channel saves the clip beside a steady hum.
 *  - A clip under 1.5 s is never gated: the hallucination family this targets
 *    (#20887 M-11) is sustained noise across a turn, and a short steady clip is
 *    as likely to be a hummed note or a monotone phrase as a noise bed. The
 *    model answers SILENCE itself when there is nothing to hear.
 *  - A flat clip oscillating in the voiced band (70–350 positive zero-crossings
 *    per second, the human F0 range with margin) goes to the model too: a
 *    sustained vowel is flat AND in that band. DC and mains hum (0, 50/60 Hz),
 *    steady test tones (1 kHz) and noise beds (1.6k+ crossings/s) are not, and
 *    stay gated — which is what #1006 (#20887 M-11) was for.
 */
export function isStationaryNoiseWav(audio: Uint8Array): boolean {
  try {
    if (audio.byteLength < 1000) return false;
    const dv = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
    const str4 = (off: number) => String.fromCharCode(audio[off]!, audio[off + 1]!, audio[off + 2]!, audio[off + 3]!);
    if (str4(0) !== "RIFF" || str4(8) !== "WAVE") return false;

    let fmtSeen = false;
    let pcmFormat = false;
    let channels = 0;
    let sampleRate = 0;
    let bits = 0;
    let dataOff = -1;
    let dataLen = 0;
    let off = 12;
    while (off + 8 <= audio.byteLength) {
      const id = str4(off);
      const size = dv.getUint32(off + 4, true);
      const body = off + 8;
      if (id === "fmt " && body + 16 <= audio.byteLength) {
        fmtSeen = true;
        pcmFormat = dv.getUint16(body, true) === 1;
        channels = dv.getUint16(body + 2, true);
        sampleRate = dv.getUint32(body + 4, true);
        bits = dv.getUint16(body + 14, true);
      } else if (id === "data") {
        dataOff = body;
        dataLen = Math.min(size, audio.byteLength - body);
        break;
      }
      off = body + size + (size % 2);
    }
    if (!fmtSeen || !pcmFormat || bits !== 16 || (channels !== 1 && channels !== 2)) return false;
    if (dataOff < 0 || sampleRate < 8000 || sampleRate > 48000) return false;

    const bytesPerSample = 2 * channels;
    const totalSamples = Math.floor(dataLen / bytesPerSample);
    // #20926 item 7: a short steady clip is as likely to be a hummed note or a
    // monotone phrase as a noise bed, and the hallucination family this gate
    // targets (#20887 M-11) is sustained noise across a turn. Under 1.5 s the
    // clip goes to the model, which answers SILENCE itself when there is nothing.
    if (totalSamples < sampleRate * 1.5) return false;

    const frameLen = Math.max(1, Math.round(sampleRate * 0.02)); // 20 ms
    const frameCount = Math.floor(totalSamples / frameLen);
    if (frameCount < 20) return false;
    // Per-frame energy is the LOUDEST channel's RMS, never channel 0 alone
    // (#20926 item 7): a stereo clip whose voice sits in the right channel is
    // measured there too, and the voiced-band check below reads every channel,
    // so a steady hum on one channel cannot hide speech on the other.
    const rms: number[] = [];
    for (let f = 0; f < frameCount; f++) {
      let best = 0;
      for (let c = 0; c < channels; c++) {
        let sumSq = 0;
        const base = dataOff + f * frameLen * bytesPerSample + c * 2;
        for (let i = 0; i < frameLen; i++) {
          const s = dv.getInt16(base + i * bytesPerSample, true) / 32768;
          sumSq += s * s;
        }
        best = Math.max(best, Math.sqrt(sumSq / frameLen));
      }
      rms.push(best);
    }
    const mean = rms.reduce((a, b) => a + b, 0) / rms.length;
    if (mean < 0.003 || mean > 0.98) return false; // digital silence / clipping floor untouched
    const sorted = [...rms].sort((a, b) => a - b);
    const p10 = sorted[Math.floor(rms.length * 0.1)]!;
    const p90 = sorted[Math.floor(rms.length * 0.9)]!;
    const ratio = p90 / Math.max(p10, 1e-4);
    if (ratio > 2.2) return false;
    const sd = Math.sqrt(rms.reduce((s, v) => s + (v - mean) * (v - mean), 0) / rms.length);
    const cv = sd / mean;
    if (cv > 0.3) return false;
    // Flat alone is not noise (#20926 item 7): a sustained vowel — one steady
    // phrase, a hummed note — has a flat envelope too. Require the signal to sit
    // OUTSIDE the voiced band: 70–350 positive zero-crossings per second is the
    // human F0 range with margin, and speech-like cadence lives there. Measured:
    // the CI voice probe's tone cadence (299–899/s) and a sustained vowel are in
    // the band and pass; DC hum (0/s), mains hum (50/60/s), a 1 kHz test tone
    // (1000/s) and pink/white noise (1600+/s) are outside and stay gated. Every
    // channel is counted, so a right-channel voice passes even when the left
    // channel carries a hum.
    for (let c = 0; c < channels; c++) {
      let cross = 0;
      let prev = dv.getInt16(dataOff + c * 2, true);
      for (let i = 1; i < totalSamples; i++) {
        const v = dv.getInt16(dataOff + (i * channels + c) * 2, true);
        if (prev < 0 && v >= 0) cross++;
        prev = v;
      }
      const zcr = cross / (totalSamples / sampleRate);
      if (zcr >= 70 && zcr <= 350) return false;
    }
    return true;
  } catch {
    return false;
  }
}

// ── #21141 M-11: noise-hallucination rejection ───────────────────────────────
// The stationary gate above catches sustained noise beds BEFORE the model. This
// is the other half: a clip that slips past the gate (under its 1.5 s floor, or
// mildly modulated) can still draw a stock noise hallucination — "I'm going to
// be a little bit late." on a loud noise bed. The clip's own frame-RMS stats
// decide whether the room could have produced the words; a rejection needs BOTH
// a stock phrase AND noise-like energy, because real speech is never flat
// (measured: speech crest 2.14-2.57 / cv 0.63-0.95, white noise crest 1.06,
// pink noise 1.64, modulated noise 1.90). The page applies the same rule before
// words reach the composer (public/buzzy/dictation-guard.js) — keep the two
// phrase lists in sync.

export interface DictationClipStats {
  rms: number;
  peakRms: number;
  durationMs: number;
  envelope: { cv: number; p90p10: number };
}

export interface DictationTranscriptCheck {
  text: string;
  /** Mean frame RMS of the clip; < 0 = unmeasurable (non-WAV, or too short). */
  rms: number;
  peakRms: number;
  durationMs: number;
  envelope?: { cv: number; p90p10: number };
}

const NOISE_HALLUCINATION_PHRASES = [
  "i'm going to be a little bit late",
  "i'm going to be a star",
  "thank you",
  "thanks for watching",
  "thank you for watching",
];
// Machine artifacts, never dictation: rejected on ANY clip, stats or not.
const MACHINE_ARTIFACT_STARTS = [
  /^(?:subtitles?|captions?)\s+by\b/i,
  /^(?:www\.)?amara\.org\b/i,
  /^(?:please\s+)?like\s+(?:and|&)\s+subscribe\b/i,
];
const MACHINE_ARTIFACT_EXACT = ["[music]", "[applause]", "please subscribe"];
const SPEECH_CREST = 2.0;
const SILENCE_RMS = 0.003; // the same digital-silence floor the noise gate uses
const MIN_MS_PER_WORD = 120; // faster than this nobody speaks: the words are invented

function normaliseDictationText(text: string): string {
  const s = String(text ?? "").replace(/[\u2018\u2019\u02bc]/g, "'").trim().toLowerCase();
  return s
    .replace(/^["'\u201c\u201d\u2018\u2019\u00ab\u00bb]+/, "")
    .replace(/["'\u201c\u201d\u2018\u2019\u00ab\u00bb]+$/, "")
    .replace(/[.!?]+$/, "")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * The clip's own energy, measured the way the noise gate above measures it
 * (20 ms frames, loudest channel RMS) — but WITHOUT the gate's 1.5 s floor and
 * zero-crossing vote, so a SHORT or mildly modulated noise bed that slips past
 * the gate still gets measured here. null = not a readable PCM16 WAV (or too
 * short to measure): the caller must not reject a clip it cannot measure.
 */
export function wavClipStats(audio: Uint8Array): DictationClipStats | null {
  try {
    if (audio.byteLength < 100) return null;
    const dv = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
    const str4 = (off: number) => String.fromCharCode(audio[off]!, audio[off + 1]!, audio[off + 2]!, audio[off + 3]!);
    if (str4(0) !== "RIFF" || str4(8) !== "WAVE") return null;
    let pcmFormat = false;
    let channels = 0;
    let sampleRate = 0;
    let bits = 0;
    let dataOff = -1;
    let dataLen = 0;
    let off = 12;
    while (off + 8 <= audio.byteLength) {
      const id = str4(off);
      const size = dv.getUint32(off + 4, true);
      const body = off + 8;
      if (id === "fmt " && body + 16 <= audio.byteLength) {
        pcmFormat = dv.getUint16(body, true) === 1;
        channels = dv.getUint16(body + 2, true);
        sampleRate = dv.getUint32(body + 4, true);
        bits = dv.getUint16(body + 14, true);
      } else if (id === "data") {
        dataOff = body;
        dataLen = Math.min(size, audio.byteLength - body);
        break;
      }
      off = body + size + (size % 2);
    }
    if (!pcmFormat || bits !== 16 || (channels !== 1 && channels !== 2)) return null;
    if (dataOff < 0 || sampleRate < 8000 || sampleRate > 48000) return null;
    const bytesPerSample = 2 * channels;
    const totalSamples = Math.floor(dataLen / bytesPerSample);
    const frameLen = Math.max(1, Math.round(sampleRate * 0.02)); // 20 ms
    const frameCount = Math.floor(totalSamples / frameLen);
    if (frameCount < 8) return null;
    const rms: number[] = [];
    for (let f = 0; f < frameCount; f++) {
      let best = 0;
      for (let c = 0; c < channels; c++) {
        let sumSq = 0;
        const base = dataOff + f * frameLen * bytesPerSample + c * 2;
        for (let i = 0; i < frameLen; i++) {
          const s = dv.getInt16(base + i * bytesPerSample, true) / 32768;
          sumSq += s * s;
        }
        best = Math.max(best, Math.sqrt(sumSq / frameLen));
      }
      rms.push(best);
    }
    const mean = rms.reduce((a, b) => a + b, 0) / rms.length;
    const peak = rms.reduce((a, b) => Math.max(a, b), 0);
    const sorted = [...rms].sort((a, b) => a - b);
    const p10 = sorted[Math.floor(rms.length * 0.1)]!;
    const p90 = sorted[Math.floor(rms.length * 0.9)]!;
    const sd = Math.sqrt(rms.reduce((s, v) => s + (v - mean) * (v - mean), 0) / rms.length);
    return {
      rms: mean,
      peakRms: peak,
      durationMs: Math.round((totalSamples / sampleRate) * 1000),
      envelope: { cv: mean > 0 ? sd / mean : 0, p90p10: p90 / Math.max(p10, 1e-4) },
    };
  } catch {
    return null;
  }
}

/**
 * True when the transcript is allowed to be a turn: real words always pass; a
 * stock noise hallucination passes only when the clip's own energy says speech
 * (or the clip cannot be measured); machine artifacts (subtitle credits,
 * [music]) never pass. Mirrors shouldAcceptDictationTranscript in
 * public/buzzy/dictation-guard.js — keep the two in sync.
 */
export function shouldAcceptDictationTranscript(check: DictationTranscriptCheck): boolean {
  const text = normaliseDictationText(check.text);
  if (!text) return true; // nothing heard — not a rejection
  if (MACHINE_ARTIFACT_EXACT.includes(text)) return false;
  if (MACHINE_ARTIFACT_STARTS.some((re) => re.test(text))) return false;
  if (!NOISE_HALLUCINATION_PHRASES.includes(text)) return true; // real words pass
  const words = text.split(" ").length;
  if (check.durationMs > 0 && check.durationMs < words * MIN_MS_PER_WORD) return false;
  const { rms, peakRms } = check;
  if (!(rms >= 0) || !(peakRms >= 0)) return true; // unmeasurable: never "noise"
  if (rms < SILENCE_RMS) return false; // digital silence: nothing was heard
  const env = check.envelope;
  if (env && env.cv <= 0.3 && env.p90p10 <= 2.2) return false; // flat envelope
  return peakRms / Math.max(rms, 1e-6) >= SPEECH_CREST;
}

/**
 * Correct ASR text only, after silence filtering. Keep in sync with Talk's
 * brandName: require a Be/Bee prefix (not bare "Zil" or "Zilla"), allow the
 * heard "Bezella", clipped "Beezill" and misheard "Beezillic" (M-06 daily
 * 2026-12-28), and consume only an explicit .net or spoken "dot net".
 * Never retarget another host, email or longer word.
 */
const brandFix = (text: string) =>
  text.replace(
    /(^|[^\p{L}\p{M}\p{N}_@./-])(?:bee?[ \t-]?(?:zilla?|zila|zilli?[ck]?)|bee?zella)([ \t]+dot[ \t]+net|[ \t]*\.net)?(?![\p{L}\p{M}\p{N}_@-]|[ \t]*\.[\p{L}\p{N}]|[ \t]+dot[ \t]+\p{L})/giu,
    (_, before: string, domain?: string) => before + (domain ? "beezilla.net" : "BeeZilla"),
  );

/**
 * Squashed form of a term: letters and digits only, lowercase. This is what
 * makes a rewrite *boundary-insensitive* — "Honey Crumb", "honeycrumb" and
 * "Honey-Crumb" all squash to `honeycrumb`, so one comparison catches all three
 * spellings without a list of separator variants.
 */
const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The per-request vocabulary (BZ-22). NOT a prompt glossary.
 *
 * Measured 2026-11-10 on a spoken clip of "Add a bakery job for Honey Crumb,
 * three locations, opening in spring.": the live model returns "Honeycrumb"
 * 2/2 — it joins the two-word name. Adding "Honey Crumb" to the system prompt
 * *or* to the user turn fixes that clip 2/2 and then makes a pure 1 kHz tone
 * transcribe as "Honey Crumb, Honey Drops, BeeZilla" 2/2 — a phantom user turn,
 * which is far worse than the miss (same priming trap the brand name hit).
 *
 * So the correction is post-hoc and one-directional: it only rewrites words the
 * model already heard, and only when the transcript is non-empty. It can never
 * introduce a word on silence.
 */
export function normalizeVocab(raw: unknown, minSquash = 3): string[] {
  const list = Array.isArray(raw)
    ? raw
    : typeof raw === "string"
      ? raw.split(",")
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const term = String(item ?? "").trim().replace(/\s+/g, " ");
    if (term.length < 3 || term.length > 48) continue;
    // Letters, digits, spaces and the punctuation a name actually carries. A
    // term with a quote or a newline in it is not a name, it is an injection.
    if (!/[a-z]/i.test(term) || /[^A-Za-z0-9 .'&-]/.test(term)) continue;
    const key = squash(term);
    if (key.length < minSquash || seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length >= 24) break;
  }
  return out;
}

/**
 * Rewrite every word run in `text` whose squashed form equals a vocabulary
 * term's squashed form. Words are only joined across whitespace or hyphens, so
 * "Honey, Crumb" is left alone — a comma is a different phrase, not a spelling.
 */
export function applyVocab(text: string, terms: string[]): string {
  if (!text || terms.length === 0) return text;
  const canonical = new Map<string, string>();
  let longest = 0;
  for (const term of terms) {
    const key = squash(term);
    if (!key) continue;
    if (!canonical.has(key)) canonical.set(key, term);
    longest = Math.max(longest, key.length);
  }
  if (canonical.size === 0) return text;

  const words: Array<{ start: number; end: number }> = [];
  const wordRe = /[A-Za-z0-9']+/g;
  for (let m = wordRe.exec(text); m; m = wordRe.exec(text)) {
    words.push({ start: m.index, end: m.index + m[0].length });
  }
  if (words.length === 0) return text;

  let out = "";
  let cursor = 0;
  let i = 0;
  while (i < words.length) {
    let matched = false;
    // Longest run first: "Honey Crumb Bakery" must not be eaten by "Honey".
    const maxRun = Math.min(6, words.length - i);
    for (let n = maxRun; n >= 1; n--) {
      let gapOk = true;
      for (let k = i; k < i + n - 1; k++) {
        const gap = text.slice(words[k].end, words[k + 1].start);
        if (!/^[\s-]*$/.test(gap)) {
          gapOk = false;
          break;
        }
      }
      if (!gapOk) continue;
      const span = text.slice(words[i].start, words[i + n - 1].end);
      const key = squash(span);
      if (key.length > longest) continue;
      const want = canonical.get(key);
      if (!want) continue;
      out += text.slice(cursor, words[i].start) + want;
      cursor = words[i + n - 1].end;
      i += n;
      matched = true;
      break;
    }
    if (!matched) i += 1;
  }
  return out + text.slice(cursor);
}

/**
 * Transcribe one recorded clip. Throws on transport failure; an empty string is a
 * legitimate result (silence), not an error.
 */
export async function transcribeAudio(
  audio: Uint8Array,
  format: AsrFormat,
  vocab: string[] = [],
): Promise<AsrResult> {
  if (!API_KEY) throw new Error("transcription is not configured (BZ_CHAT_KEY missing)");
  // #20315: the invalid-audio sentences are the ones worth showing the person;
  // everything else thrown from here is classified below or genericised by the
  // route (transcribeErrorPayload). The flag marks "safe to show as-is".
  if (audio.byteLength === 0) throw Object.assign(new Error("no audio"), { userSafe: true });
  if (audio.byteLength > ASR_MAX_BYTES) throw Object.assign(new Error("audio too large"), { userSafe: true });

  const url = BASE_URL.replace(/\/+$/, "") + "/chat/completions";
  const started = Date.now();
  // Pure stationary noise / steady tone never reaches the model: no speech can be
  // transcribed from it, and asking only invites a hallucinated stock sentence.
  if (format === "wav" && isStationaryNoiseWav(audio)) {
    return { text: "", ms: Date.now() - started, model: ASR_MODEL };
  }
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${API_KEY}` },
    body: JSON.stringify({
      model: ASR_MODEL,
      temperature: 0,
      max_tokens: 400,
      messages: [
        { role: "system", content: ASR_SYSTEM },
        {
          role: "user",
          // Audio FIRST, then the instruction — the order the model transcribes from.
          content: [
            {
              type: "input_audio",
              input_audio: {
                data: Buffer.from(audio).toString("base64"),
                format,
              },
            },
            { type: "text", text: ASR_USER_TEXT },
          ],
        },
      ],
    }),
  });

  const ms = Date.now() - started;
  if (!res.ok) {
    const detail = await res.text().catch(() => "");
    // Dec 29 incident: a gateway 402 body is raw provider JSON
    // ({"status":402,"code":"key_spend_limit_reached",...}) and the dictation
    // status line showed it verbatim. The raw body goes to the log only; what
    // is thrown is a person-facing sentence, classified so the transcribe
    // route can answer with the right code. #20315: busy (429) is told apart
    // from outage (402 spend limit, 5xx) — both say it is not the person's side.
    console.error("[buzzy/asr] transcription failed:", res.status, detail.slice(0, 300));
    const spendLimit =
      res.status === 402 || /key_spend_limit_reached|spend limit/i.test(detail);
    const busy = res.status === 429;
    const outage = spendLimit || (res.status >= 500 && res.status <= 599);
    const err = new Error(
      spendLimit
        ? "Transcription is temporarily unavailable — the AI key has reached its spend limit. This is on BeeZilla's side, not yours; please try again later."
        : busy
          ? "The transcription provider is busy right now — it is rate-limiting requests. This is not your side; try again in a moment."
          : outage
            ? "The transcription provider is having trouble right now — that's not your side. Try again in a moment."
            : `Transcription failed (${res.status}).`,
    );
    const flagged = err as Error & { providerOutage?: boolean; providerBusy?: boolean };
    flagged.providerOutage = outage;
    flagged.providerBusy = busy;
    throw err;
  }
  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const raw = data.choices?.[0]?.message?.content ?? "";
  // Models sometimes wrap the transcript in quotes, answer "no speech", or
  // apologise instead of staying silent. A refusal must never reach the
  // composer: it would be typed in as if the owner had said it.
  const text = String(raw)
    .trim()
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .replace(/^transcript:\s*/i, "")
    .trim();
  const saidNothing =
    !text ||
    /^silence\.?$/i.test(text) ||
    /^\[?(silence|no speech|no audio|inaudible)\]?\.?$/i.test(text) ||
    /^(i'?m sorry|sorry)[,.]?\s*(but)?\s*i (can'?t|cannot|couldn'?t|could not)/i.test(text) ||
    /(can'?t|cannot|couldn'?t) hear any (speech|audio)/i.test(text) ||
    /no (intelligible )?speech/i.test(text) ||
    // Meta-answers: the model talking about the request instead of doing it.
    /(provide|send|share) (the|some|your) (audio|speech|recording)/i.test(text) ||
    /you would like (me )?to transcribe/i.test(text) ||
    /^understood[.,]?\s+please\s+(provide|send|share)/i.test(text);
  // #21141 M-11: saidNothing catches the model ADMITTING silence; this catches
  // the model INVENTING words on noise — the stock sentence it falls back to
  // when a clip holds no speech. The clip's own energy decides; real speech
  // always passes (the check needs BOTH a stock phrase AND noise-like stats).
  // The page applies the same check before words reach the composer
  // (public/buzzy/dictation-guard.js).
  const clip = format === "wav" ? wavClipStats(audio) : null;
  const accepted = shouldAcceptDictationTranscript(
    clip
      ? { text, rms: clip.rms, peakRms: clip.peakRms, durationMs: clip.durationMs, envelope: clip.envelope }
      : { text, rms: -1, peakRms: -1, durationMs: 0 },
  );
  return {
    text: saidNothing || !accepted ? "" : brandFix(applyVocab(text, vocab)).slice(0, 4000),
    ms,
    model: ASR_MODEL,
  };
}

/** About eight seconds of what the pages record (16 kHz, 16 bit, mono). */
const SHORT = 256 * 1024;

/**
 * The words of a clip somebody is waiting for: a short one is asked about twice at once, and the first answer counts. For a
 * few words the transcriber takes 0.8 to 2.7 seconds, and which it will be is chance: half of the answers came within 1.4
 * seconds and nine in ten within 2.7, but of two at once, within 1.1 and 1.5 (beezilla.net, 26 December 2026, 12 pairs). It
 * doubles a cost of about a hundredth of a cent, next to the answer that follows. "Nothing was said" is an answer too: words made
 * out of noise would be a turn that nobody took, which is worse than saying something again.
 */
export async function transcribeFirst(audio: Uint8Array, format: AsrFormat, vocab: string[] = []): Promise<AsrResult> {
  const one = () => transcribeAudio(audio, format, vocab);
  if (audio.byteLength > SHORT) return one();
  return Promise.any([one(), one()]).catch((err) => { throw err instanceof AggregateError ? err.errors[0] : err; });
}

/**
 * What the transcribe route answers when transcribeAudio/transcribeFirst
 * throws (#20315). Pure, so the mapping is testable without a server: the raw
 * exception message NEVER goes out — only the classified sentences asr.ts
 * built (or the fixed invalid-audio ones). The route logs the raw error; the
 * person gets a sentence that says whose side it is on.
 */
export function transcribeErrorPayload(
  e: unknown,
): { httpStatus: number; code: string; error: string } {
  const flagged =
    e instanceof Error
      ? (e as Error & { providerOutage?: boolean; providerBusy?: boolean; userSafe?: boolean })
      : null;
  if (flagged?.providerOutage) return { httpStatus: 503, code: "provider_outage", error: flagged.message };
  if (flagged?.providerBusy) return { httpStatus: 503, code: "provider_busy", error: flagged.message };
  if (flagged?.userSafe) return { httpStatus: 502, code: "transcribe_failed", error: flagged.message };
  return { httpStatus: 502, code: "transcribe_failed", error: "Transcription failed — please try again." };
}

/** Content-Type → format, for the client that posts a raw audio body. */
export function formatFromContentType(ct: string | undefined): AsrFormat | null {
  const v = (ct || "").toLowerCase();
  if (v.includes("wav")) return "wav";
  if (v.includes("mpeg") || v.includes("mp3")) return "mp3";
  if (v.includes("webm")) return "webm";
  if (v.includes("ogg")) return "ogg";
  return null;
}
