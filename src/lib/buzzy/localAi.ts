/**
 * The app on a computer (BZ_RUNTIME=local) can be open with no AI behind it: no account or key
 * connected yet, or a BeeZilla sign-in that ran out. The website always has one, so its call would
 * go out with an empty key: the words leave the computer, the provider answers 401, and the person
 * goes looking for a key they never had. Asked before a call, so nothing is sent and the reason
 * given is the right one. Always null on the website.
 */
import { isLocalRuntime } from "./cloudSync";
import { computerAi, MODEL_ON_THIS_COMPUTER, passLapsed } from "./thisComputer";

export { MODEL_ON_THIS_COMPUTER, passLapsed };

export interface NoAi { code: "managed_expired" | "no_ai"; says: string }

const env = (key: string) => (process.env[key] ?? "").trim();

export function noLocalAi(): NoAi | null {
  const ai = computerAi();
  if (ai === "expired") {
    return {
      code: "managed_expired",
      says: "Your BeeZilla sign-in on this computer has expired, so nothing was sent. Open Settings and reconnect, then send it again.",
    };
  }
  if (ai !== "none") return null;
  return {
    code: "no_ai",
    says: "No AI is connected to BeeZilla on this computer yet, so nothing was sent. Open Settings and connect your BeeZilla account or add your own AI key, then send it again.",
  };
}

/** Thrown instead of a request that would leave with no key. Its message is for the person. */
export class NoLocalAi extends Error {
  readonly code: string;
  constructor(why: NoAi) {
    super(why.says);
    this.name = "NoLocalAi";
    this.code = why.code;
  }
}

/** Does this app's AI come from the person's BeeZilla account (and so from its plan)? */
export function managedHere(): boolean {
  return isLocalRuntime() && env("BZ_MUSIC_VIA_GATEWAY") !== "" && env("BZ_CHAT_KEY") !== "";
}
