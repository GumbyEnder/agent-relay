/**
 * Which model is BeeZilla's voice: the only place in the code that names it. BZ_VOICE_MODEL picks
 * another.
 *
 * A voice model's maker switches it off on a day it announces. When a provider answers that a model
 * is no more, the one its maker named instead speaks from then on, on the same account (voice.ts);
 * when that is not there either, answers come in writing and say why. Never another maker's model:
 * that is a choice of who hears people, and it takes a setting.
 *
 * What an account answered is remembered in this process only, and per account, so a person's own
 * provider (Lockdown, voiceAccount.ts) never decides for BeeZilla's or the other way round.
 */
import { createHash } from "node:crypto";

export const DEFAULT_VOICE_MODEL = "openai/gpt-audio-mini";
export const VOICE_MODEL = process.env.BZ_VOICE_MODEL?.trim() || DEFAULT_VOICE_MODEL;

/**
 * The day a voice model stops and what its maker offers instead, or null when none is announced.
 * https://developers.openai.com/api/docs/deprecations.md, read 2026-12-24: gpt-audio and
 * gpt-audio-mini stop on 2027-01-20, gpt-audio-1.5 replaces both.
 */
export function voiceRetirement(model: string): { day: string; next: string } | null {
  const m = /^(openai\/)?gpt-audio(?:-mini)?(?:-\d{4}-\d{2}-\d{2})?$/.exec(model);
  return m ? { day: "2027-01-20", next: `${m[1] ?? ""}gpt-audio-1.5` } : null;
}

/** Days before a voice model stops at which it is time to have changed it. */
export const RETIREMENT_NOTICE_DAYS = 14;

/** What to do about `model` on `today` (YYYY-MM-DD), or null while there is time. */
export function voiceModelDue(model: string, today: string): string | null {
  const end = voiceRetirement(model);
  if (!end || Date.parse(today) < Date.parse(end.day) - RETIREMENT_NOTICE_DAYS * 86_400_000) return null;
  return `${model} stops on ${end.day}: set BZ_VOICE_MODEL (its maker names ${end.next})`;
}

/**
 * A minute of speech, in dollars, as a video book counts it (videoBook.ts). gpt-audio-1.5's list
 * price for sound is $64 a million tokens against $20 for gpt-audio-mini (OpenAI, December 2026).
 */
export function voiceMinutePrice(): number {
  return /(?:^|\/)gpt-audio-1\.5\b/.test(voiceModelNow()) ? 0.1 : 0.03;
}

export const VOICE_GONE_CODE = "voice_gone";
export const VOICE_GONE_SAYS = "BeeZilla can't speak right now: the speech AI it uses is no longer available. Answers come in writing.";

/** No model of this account's can speak. `status` makes it a refusal, not a lost connection, to whoever asks. */
export class VoiceGoneError extends Error {
  readonly code = VOICE_GONE_CODE;
  readonly status = 404;
  constructor() { super(VOICE_GONE_SAYS); this.name = "VoiceGoneError"; }
}

/**
 * Does this refusal say that the model is no more? A busy provider, a wrong key or an empty account
 * does not. Once its last day has come, any refusal but those counts: a gateway may put it any way.
 * BeeZilla's own gateway, which the app on a computer goes through, only passes the number on.
 */
export function saysModelGone(status: number, words: string, model: string): boolean {
  if (status === 404 || status === 410) return true;
  if (status === 401 || status === 402 || status === 429) return false;
  if (/not a valid model|model_not_found|no (?:endpoints|allowed providers)\b|\banswered 4(?:04|10)\b|\bmodel\b[^.]{0,100}(?:not found|not exist|no longer|deprecated|retired|discontinued|shut ?down)/i.test(words)) return true;
  const end = voiceRetirement(model);
  return !!end && status >= 400 && status !== 403 && Date.now() >= Date.parse(end.day);
}

/** When neither model speaks both are asked again after this long, so a voice that comes back is heard. */
const ASK_AGAIN_MS = 10 * 60_000;
/** Account and model → until when it is not asked. */
const gone = new Map<string, number>();
const keyOf = (url: string, key: string, model: string) => `${url} ${createHash("sha256").update(key).digest("hex").slice(0, 12)} ${model}`;

/** The models to ask on this account, best first; none when all were gone a moment ago. */
export function voiceModelsFor(url: string, key: string, asked: string = VOICE_MODEL): string[] {
  const next = voiceRetirement(asked)?.next;
  return [asked, ...(next ? [next] : [])].filter((m) => (gone.get(keyOf(url, key, m)) ?? 0) <= Date.now());
}

export function modelGone(url: string, key: string, model: string): void {
  // At most 256 remembered: the oldest is forgotten first (a Map keeps insertion order).
  if (gone.size >= 256) gone.delete(gone.keys().next().value as string);
  gone.set(keyOf(url, key, model), Date.now() + ASK_AGAIN_MS);
  console.warn(`[buzzy/voice] ${model} is not available at ${new URL(url).host} any more (set BZ_VOICE_MODEL)`);
}

let spokeLast = "";
/** `model` spoke. When it stands in for `asked`, that one is not asked again until a restart. */
export function modelSpoke(url: string, key: string, asked: string, model: string, ours: boolean): void {
  if (model !== asked && gone.has(keyOf(url, key, asked))) gone.set(keyOf(url, key, asked), Infinity);
  if (ours) spokeLast = model;
}
/** The model that spoke last on BeeZilla's own account, or the one that would be asked first. */
export const voiceModelNow = (): string => spokeLast || VOICE_MODEL;

/** Test seam: forget what was gone. Never called from runtime code. */
export function __resetVoiceModelForTests(): void { gone.clear(); spokeLast = ""; }

const due = voiceModelDue(VOICE_MODEL, new Date().toISOString().slice(0, 10));
if (due) console.warn(`[buzzy/voice] ${due}`);
