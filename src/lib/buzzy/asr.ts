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

/**
 * Output-token budget for a transcript. This is the ONLY knob in the whole
 * transcribe path that can silently *cut words the model heard* (M-13 2026-12-29:
 * a signed-in 27 s dictation came back missing "bakery" and "sourdough"). The
 * clip is sent whole and un-chunked (chat.nitro.ts /api/buzzy/transcribe → this
 * file), every post-rewrite (brandFix, applyVocab) only rewrites words the model
 * already produced, and there is no summarising clean-up pass — so a word can
 * only be lost if the model runs out of output budget and stops mid-transcript.
 *
 * Set well above any realistic turn so the cap is a safety net, not a shipment.
 * A dense one-minute dictation is ~8 words/s × 60 s ≈ 480 words ≈ ~800 tokens
 * (subword + punctuation), and the route admits up to 4 minutes of 16 kHz mono
 * (ASR_MAX_BYTES), so 4000 covers the whole allowance with room. A higher cap
 * never *forces* output: the model stops at the verbatim transcript; only a
 * misbehaving model could go on, and ASR_SYSTEM + the saidNothing filter +
 * the 4000-char slice below contain that.
 *
 * Override to tune in one place, read by scripts/test-sweep-m13-dictation-chunks.ts.
 */
export const ASR_MAX_TOKENS = Number(process.env.BZ_ASR_MAX_TOKENS) || 4000;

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
 * Correct ASR text only, after silence filtering. Keep in sync with Talk's
 * brandName: require a Be/Bee prefix (not bare "Zil" or "Zilla"), allow the
 * heard "Bezella", clipped "Beezill" and misheard "Beezillic" (M-06 daily
 * 2026-12-28), and consume only an explicit .net or spoken "dot net".
 * Never retarget another host, email or longer word.
 */
export const brandFix = (text: string) =>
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
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${API_KEY}` },
    body: JSON.stringify({
      model: ASR_MODEL,
      temperature: 0,
      max_tokens: ASR_MAX_TOKENS,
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
  return {
    text: saidNothing ? "" : brandFix(applyVocab(text, vocab)).slice(0, 4000),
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
