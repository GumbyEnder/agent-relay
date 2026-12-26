/**
 * Buzzy voice lane — speech-to-speech-ish completions.
 *
 * The text lane calls chat/completions with stream:false, so the owner waits
 * for the WHOLE reply before a single word is spoken. This module streams a
 * chat completion that returns text AND audio in the same response, so the
 * avatar can start talking on the first audio chunk (measured: ~1.1s to first
 * audio vs ~7-15s for a buffered text turn).
 *
 * Wire shape (OpenAI-compatible, Nous):
 *   POST /chat/completions
 *   { model, modalities:["text","audio"], audio:{voice,format}, stream:true }
 *   → SSE deltas: choices[0].delta.content (text)
 *                 choices[0].delta.audio.data (base64 PCM16 24kHz mono)
 *                 choices[0].delta.audio.transcript (what was spoken)
 *
 * Audio output REQUIRES stream:true on this provider — a non-streaming call
 * with modalities returns 400 "Audio output requires stream: true".
 */

import { providerWords, requestFailed, sendLateSystemSafely } from "./llm";
import type { CompletionUsage } from "./llm";
import { turnSignal } from "./turnCancellation";
import { traceModel } from "./boardTrace";
import { modelGone, modelSpoke, saysModelGone, VOICE_MODEL, VoiceGoneError, voiceModelsFor } from "./voiceModel";

const env = (key: string): string => process.env[key]?.trim() ?? "";

const BASE_URL = env("BZ_CHAT_BASE_URL") || "https://inference-api.nousresearch.com/v1";
const API_KEY = env("BZ_CHAT_KEY");

export const VOICE_NAME = env("BZ_VOICE_NAME") || "alloy";
/** pcm16 = 24kHz mono 16-bit little-endian — playable straight into Web Audio. */
export const VOICE_FORMAT = env("BZ_VOICE_FORMAT") || "pcm16";

/** Another account to hear or speak on than BeeZilla's: the person's own (voiceAccount.ts). */
export interface SpeechAccount { baseUrl: string; apiKey: string }

export interface VoiceHandlers {
  /** Stop speaking: the response stream disconnected, or the person talked over it. */
  signal?: AbortSignal;
  /** Text as it arrives — render it live, never wait for the full reply. */
  onText?: (text: string) => void;
  /**
   * Live voice: when `signal` above fires the person talked over this reply, so it ends quietly
   * and keeps what was said. A turn that was cancelled (`opts.signal`) still rejects.
   */
  keepPartial?: boolean;
  /** Base64 audio chunk + its container format. */
  onAudio?: (b64: string, format: string) => void;
}

export interface VoiceResult {
  text: string;
  transcript: string;
  model: string;
  /** ms from request start to the first text delta. */
  ttftMs: number | null;
  /** ms from request start to the first audio chunk (time to talk). */
  ttfaMs: number | null;
  totalMs: number;
  audioBytes: number;
  finishReason: string | null;
  /**
   * T-16: the tokens this call burned, when the provider reports them —
   * null until then. CAPTURE-FIRST (15620 §2, 15623): the gateway's gpt-audio
   * stream has not been shown to carry a final usage frame, so this request
   * sends no stream_options.include_usage and this stays null by design.
   * A voice-surface turn is therefore an unreported call and its row keeps
   * cost_usd NULL — by the rule, not by accident. The field exists so the
   * read-aloud plumbing (server.ts readAloud) is already wired the day a
   * captured stream proves usage frames and they are switched on here.
   */
  usage: CompletionUsage | null;
}

export function voiceAvailable(): boolean {
  return API_KEY !== "";
}

const urlFor = (account?: SpeechAccount) => (account?.baseUrl ?? BASE_URL).replace(/\/+$/, "") + "/chat/completions";

/** Has this account just answered that every voice model it could use is gone (voiceModel.ts)? */
export function voiceGone(account?: SpeechAccount): boolean {
  return !voiceModelsFor(urlFor(account), account?.apiKey ?? API_KEY).length;
}

/**
 * Stream one spoken reply. Throws on transport/HTTP failure so the caller can
 * fall back to the text lane rather than going silent. A model the provider no
 * longer has is not a failure yet: the one its maker named instead is asked
 * (voiceModel.ts), and VoiceGoneError says that there is none.
 */
export async function voiceCompletion(
  messages: Array<{ role: string; content: string }>,
  opts: {
    model?: string;
    voice?: string;
    format?: string;
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
    account?: SpeechAccount;
  },
  handlers: VoiceHandlers = {},
): Promise<VoiceResult> {
  turnSignal(opts.signal)?.throwIfAborted();
  if (!opts.account && !API_KEY) throw new Error("BZ_CHAT_KEY is not set");
  const wanted = opts.model || VOICE_MODEL;
  const format = opts.format || VOICE_FORMAT;
  const url = urlFor(opts.account);
  const key = opts.account?.apiKey ?? API_KEY;
  for (const model of voiceModelsFor(url, key, wanted)) {
    try {
      const out = await voiceCompletionBy(model, messages, opts, handlers, format, url);
      if (out.audioBytes) modelSpoke(url, key, wanted, model, !opts.account);
      return out;
    } catch (err) {
      // The refusal comes before any word or sound, so asking the next one says nothing twice.
      const { status } = err as { status?: unknown };
      if (typeof status !== "number" || !saysModelGone(status, providerWords(err), model)) throw err;
      modelGone(url, key, model);
    }
  }
  throw new VoiceGoneError();
}

async function voiceCompletionBy(
  model: string,
  messages: Array<{ role: string; content: string }>,
  opts: Parameters<typeof voiceCompletion>[1],
  handlers: VoiceHandlers,
  format: string,
  url: string,
): Promise<VoiceResult> {
  // The "How it works" box (boardTrace.ts): the spoken answer is a model call that talks back.
  const span = traceModel({ model, url, purpose: "spoken reply", stream: true });
  const asked = Date.now();
  try {
    const out = await voiceCompletionOnce(messages, opts, handlers, model, format, url);
    span.done(`Spoke ${out.text.length.toLocaleString("en-US")} chars of answer`);
    return out;
  } catch (err) {
    if (talkedOver(opts.signal, handlers)) {
      // Talked over before its first word: nothing was said, and nothing failed.
      span.done("Stopped before it spoke");
      return { text: "", transcript: "", model, ttftMs: null, ttfaMs: null, totalMs: Date.now() - asked, audioBytes: 0, finishReason: null, usage: null };
    }
    span.fail(err instanceof Error ? err.message.slice(0, 200) : "The spoken reply failed");
    throw err;
  }
}

/** The person spoke over this reply, and is still there to go on with the turn. */
function talkedOver(signal: AbortSignal | undefined, handlers: VoiceHandlers): boolean {
  return !!handlers.keepPartial && !!handlers.signal?.aborted && !turnSignal(signal)?.aborted;
}

async function voiceCompletionOnce(
  messages: Array<{ role: string; content: string }>,
  opts: {
    model?: string;
    voice?: string;
    format?: string;
    temperature?: number;
    maxTokens?: number;
    signal?: AbortSignal;
    account?: SpeechAccount;
  },
  handlers: VoiceHandlers,
  model: string,
  format: string,
  url: string,
): Promise<VoiceResult> {
  const key = opts.account?.apiKey ?? API_KEY;
  const turn = turnSignal(opts.signal);
  const over = handlers.keepPartial ? handlers.signal : undefined;
  const signal = turn && over ? AbortSignal.any([turn, over]) : turn ?? over;
  const started = Date.now();

  // A provider that refuses a system message after the person's gets the late notes
  // inside their message instead (llm.ts sendLateSystemSafely); the refusal arrives
  // before any word or sound, so nothing is said twice.
  const res = await sendLateSystemSafely({ url, model, key }, messages, async (sent) => {
    const r = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${key}`,
      },
      body: JSON.stringify({
        model,
        messages: sent,
        modalities: ["text", "audio"],
        audio: { voice: opts.voice || VOICE_NAME, format },
        temperature: opts.temperature ?? 0.6,
        max_tokens: opts.maxTokens ?? 400,
        stream: true,
      }),
      signal,
    });
    if (!r.ok || !r.body) {
      const text = await r.text().catch(() => "");
      throw requestFailed("Voice", r.status, text, 300);
    }
    return r;
  }, signal);
  if (!res.body) throw new Error(`Voice request failed (${res.status}): no body`);

  let text = "";
  let transcript = "";
  let sawContent = false;
  let ttftMs: number | null = null;
  let ttfaMs: number | null = null;
  let audioBytes = 0;
  let finishReason: string | null = null;
  let buffer = "";

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      // Some streams use CRLF or close immediately after the last finish
      // frame. Flush it once, including any multibyte text split across reads.
      buffer += done ? decoder.decode() + "\n\n" : decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n/g, "\n");
      // SSE frames are separated by a blank line; keep the tail for the next read.
      let idx: number;
      while ((idx = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        for (const line of frame.split("\n")) {
          signal?.throwIfAborted();
          if (!line.startsWith("data:")) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === "[DONE]") continue;
          let parsed: {
            choices?: Array<{
              delta?: {
                content?: string | null;
                audio?: { data?: string; transcript?: string };
              };
              finish_reason?: string | null;
            }>;
            model?: string;
            error?: { code?: unknown; message?: unknown };
          };
          try {
            parsed = JSON.parse(payload);
          } catch {
            continue;
          }
          // A provider that fails after the stream has opened says so in it. With nothing said yet
          // it is a refusal like any other; later it is a voice that broke off.
          if (parsed.error) {
            const code = Number(parsed.error.code);
            const failed = requestFailed("Voice", code >= 400 && code < 600 ? code : 502, JSON.stringify(parsed.error), 300);
            throw text || audioBytes ? new Error(failed.message) : failed;
          }
          const choice = parsed.choices?.[0];
          if (choice?.finish_reason) finishReason = choice.finish_reason;
          const delta = choice?.delta;
          if (!delta) continue;
          if (typeof delta.content === "string" && delta.content) {
            if (ttftMs === null) ttftMs = Date.now() - started;
            sawContent = true;
            text += delta.content;
            handlers.onText?.(delta.content);
          }
          const audio = delta.audio;
          if (audio?.data) {
            if (ttfaMs === null) ttfaMs = Date.now() - started;
            audioBytes += Math.floor((audio.data.replace(/=+$/, "").length * 3) / 4);
            handlers.onAudio?.(audio.data, format);
          }
          if (audio?.transcript) {
            transcript += audio.transcript;
            // gpt-audio models speak the words but send NO content deltas — the
            // spoken text arrives as `audio.transcript`. Forward it as text so
            // the transcript bubble fills while the avatar talks, but never
            // double-count when a model sends both content and transcript.
            if (!sawContent) {
              if (ttftMs === null) ttftMs = Date.now() - started;
              text += audio.transcript;
              handlers.onText?.(audio.transcript);
            }
          }
        }
      }
      if (done) break;
    }
  } catch (err) {
    // Talked over: what was said so far is the reply. Anything else is a failure or a cancelled turn.
    if (!talkedOver(opts.signal, handlers)) throw err;
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  turn?.throwIfAborted();

  // Some providers return the spoken words only in the transcript stream.
  if (!text.trim() && transcript.trim()) text = transcript.trim();

  return {
    text: text.trim(),
    transcript: transcript.trim(),
    model,
    ttftMs,
    ttfaMs,
    totalMs: Date.now() - started,
    audioBytes,
    finishReason,
    // T-16 capture-first: null by design until a captured stream proves the
    // gateway sends usage frames (see VoiceResult.usage).
    usage: null,
  };
}
