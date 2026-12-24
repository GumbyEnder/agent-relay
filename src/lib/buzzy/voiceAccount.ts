/**
 * Whose account hears and speaks.
 *
 * Voice runs on BeeZilla's own account (asr.ts, voice.ts), also for someone who saved their own
 * AI key. In Lockdown that would send what they say, and what is read to them, to an account they
 * did not choose. So in Lockdown with an own key saved, voice goes to their own provider when it
 * can hear and speak the way ours does, and is off otherwise. Without an own key BeeZilla's
 * account is the one that answers, so it hears and speaks too; outside Lockdown nothing changes.
 * A BeeZilla with no account of its own (the app on a computer, before one is connected) has only the
 * person's, so there it is the same in every mode.
 *
 * In the app on a computer the key in its own Settings window is the main one, and it may be the
 * person's own (appMode.ts). Then the same account answers, hears and speaks in every mode, and
 * BeeZilla's account is not there to fall back on.
 *
 * Asked before every request and remembered nowhere: Lockdown switched on in the middle of a Live
 * conversation counts from the next request on.
 */
import type { Sql } from "@/lib/db";
import { appOwnAccount } from "./appMode";
import { noLocalAi } from "./localAi";
import { LOCKDOWN_CODE, lockdownNow } from "./lockdown";
import { OWN_KEY_UNUSABLE_CODE, OWN_KEY_UNUSABLE_SAYS } from "./theirAi";
import { ownKeyFor } from "./userKeys";
import { voiceAvailable, voiceCompletion, voiceGone, type SpeechAccount } from "./voice";
import { VOICE_GONE_CODE, VOICE_GONE_SAYS, VoiceGoneError } from "./voiceModel";

export const LOCKDOWN_VOICE_CODE = "lockdown_voice";
export const LOCKDOWN_VOICE_SAYS =
  "Voice needs BeeZilla's own speech AI, so with your own AI key in Lockdown it is off. Typing works.";

const KEY_WITHOUT_VOICE_SAYS = "The AI key you saved can't hear or speak, so voice is off. An OpenRouter key can. Typing works.";

/**
 * Providers of an own key that take sound and give it back in the same request shapes as
 * BeeZilla's, by host. A provider goes in here once someone has tried both with a real key.
 */
const VOICE_HOSTS: Readonly<Record<string, { hears: boolean; speaks: boolean }>> = {
  "openrouter.ai": { hears: true, speaks: true },
};

export function voiceOnOwnKey(baseUrl: string): { hears: boolean; speaks: boolean } {
  let host = "";
  try {
    const u = new URL(baseUrl);
    if (u.protocol === "https:" && !u.port) host = u.hostname;
  } catch { /* not an address: no voice */ }
  return Object.hasOwn(VOICE_HOSTS, host) ? { ...VOICE_HOSTS[host]! } : { hears: false, speaks: false };
}

export type VoiceAccount =
  | { kind: "beezilla" }
  | { kind: "own"; account: SpeechAccount }
  /** No voice, and nothing may be sent: what the page shows, and the refusal's code. */
  | { kind: "off"; code: string; says: string };

/** Who hears and speaks for this person when Lockdown is on, whatever the mode is now. */
export async function voiceInLockdown(sql: Sql, userId: string): Promise<VoiceAccount> {
  const own = await ownKeyFor(sql, userId);
  if (own.kind === "none") {
    const theirs = appOwnAccount();
    return theirs ? { kind: "own", account: theirs } : { kind: "beezilla" };
  }
  if (own.kind === "unusable") return { kind: "off", code: OWN_KEY_UNUSABLE_CODE, says: OWN_KEY_UNUSABLE_SAYS };
  const can = voiceOnOwnKey(own.override.baseUrl);
  if (!can.hears || !can.speaks) return { kind: "off", code: LOCKDOWN_VOICE_CODE, says: LOCKDOWN_VOICE_SAYS };
  return { kind: "own", account: { baseUrl: own.override.baseUrl, apiKey: own.override.apiKey } };
}

/** Who hears and speaks for this person now. `locked`: the page said Lockdown, which only ever adds. */
export async function voiceAccountFor(sql: Sql, userId: string, locked = false): Promise<VoiceAccount> {
  let v: VoiceAccount;
  if (locked || (await lockdownNow(sql, userId))) v = await voiceInLockdown(sql, userId);
  else if (voiceAvailable()) v = { kind: "beezilla" };
  else {
    v = await voiceInLockdown(sql, userId);
    if (v.kind === "off" && v.code === LOCKDOWN_VOICE_CODE) v = { ...v, says: KEY_WITHOUT_VOICE_SAYS };
  }
  // The app with no AI connected, or a sign-in that ran out: said, instead of a call with no key.
  const none = v.kind === "beezilla" ? noLocalAi() : null;
  return none ? { kind: "off", code: none.code, says: none.says } : v;
}

/** What the page shows instead of opening the microphone while Lockdown is on, or null. */
export async function lockdownVoiceSays(sql: Sql, userId: string): Promise<string | null> {
  const v = await voiceInLockdown(sql, userId);
  return v.kind === "off" ? v.says : null;
}

/** A page whose Lockdown has not reached the account yet says so with the clip. */
export const saidLockdown = (privacy: unknown): boolean => privacy === LOCKDOWN_CODE;

export interface TurnVoice {
  /** May this turn's answer be read aloud right now? When Lockdown or a missing voice model is why not, `off` says so. */
  ready(): Promise<boolean>;
  /** voiceCompletion on the account it may use, asked again before each request. */
  say: typeof voiceCompletion;
  /** The audio model writes the answer itself. Never in Lockdown: there the AI that answers typed turns does. */
  mayAnswer(): Promise<boolean>;
  off: { code: string; error: string } | null;
}

/** One turn's voice. `locked` is the turn's own mode; Lockdown switched on since counts as well. */
export function turnVoice(sql: Sql, userId: string, locked: boolean): TurnVoice {
  const now = async (): Promise<VoiceAccount> => {
    const v = await voiceAccountFor(sql, userId, locked);
    if (v.kind === "off") turn.off = { code: v.code, error: v.says };
    return v;
  };
  /** The provider no longer has a voice for this account. */
  const gone = (account?: SpeechAccount): boolean => {
    if (!voiceGone(account)) return false;
    turn.off = { code: VOICE_GONE_CODE, error: VOICE_GONE_SAYS };
    return true;
  };
  const turn: TurnVoice = {
    off: null,
    async ready() {
      const v = await now();
      if (v.kind === "off" || (v.kind === "beezilla" && !voiceAvailable())) return false;
      return !gone(v.kind === "own" ? v.account : undefined);
    },
    async say(messages, opts, handlers) {
      const v = await now();
      if (v.kind === "off") throw new Error(v.says);
      const account = v.kind === "own" ? v.account : undefined;
      try {
        return await voiceCompletion(messages, account ? { ...opts, account } : opts, handlers);
      } catch (err) {
        if (err instanceof VoiceGoneError) gone(account);
        throw err;
      }
    },
    async mayAnswer() {
      return !locked && !(await lockdownNow(sql, userId)) && !gone();
    },
  };
  return turn;
}
