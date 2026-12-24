/**
 * Which AI answers in the BeeZilla app on a person's own computer (BZ_RUNTIME=local).
 *
 * There the key doesn't sit in the database, as on the website (userKeys.ts). The app keeps it in its own
 * store and hands it to this process in BZ_CHAT_KEY (desktop/main.mjs, linux/gateway/runtime-env.mjs). It
 * can be two very different things, and they must not be mixed up:
 *
 *   own      a key of their own, or an AI that runs on this computer. Their plan, their limits, their bill.
 *   account  their BeeZilla account's: a pass that lasts 15 minutes (`bz1.…`, inferenceToken.ts), or on a Linux
 *            server the gateway in front of it, which renews that pass itself. What the plan holds is known
 *            only at BeeZilla's own gateway, and it is kept there.
 *   expired  that pass ran out. The app gets a new one when they write something; until then nobody answers.
 *   none     nothing is connected yet, or an address was given without the key it needs.
 *
 * On a Linux server the account's AI has an address on this very computer. That address says nothing about
 * where the words end up, so nothing may call it "an AI that runs here".
 * What the app says about each is in appMode.ts and localAi.ts; both ask here, so they can't disagree.
 * No imports, so anything may use it. scripts/test-sweep-this-computer.ts.
 */
type Env = Record<string, string | undefined>;
export type ComputerAi = "own" | "account" | "expired" | "none";

/** A model running on this computer (Ollama and the like) needs no key. */
export const MODEL_ON_THIS_COMPUTER = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i;

const get = (env: Env, k: string) => (env[k] ?? "").trim();
const bare = (url: string) => url.replace(/\/+$/, "");
export const onAComputer = (env: Env = process.env): boolean => get(env, "BZ_RUNTIME").toLowerCase() === "local";

/**
 * Has this pass of a BeeZilla account run out? It lasts minutes, and the app is open for hours: what
 * was good when the engine started is refused later. Anything that isn't such a pass never lapses, and
 * one that can't be read here is for the gateway to judge.
 */
export function passLapsed(pass: string, now = Date.now()): boolean {
  const [prefix, claims] = pass.split(".");
  if (prefix !== "bz1" || !claims) return false;
  try {
    const { exp } = JSON.parse(Buffer.from(claims, "base64url").toString("utf8")) as { exp?: unknown };
    return typeof exp === "number" && exp * 1000 <= now;
  } catch {
    return false;
  }
}

/** Null on the website: this question is only about a person's own computer. */
export function computerAi(env: Env = process.env, now = Date.now()): ComputerAi | null {
  if (!onAComputer(env)) return null;
  // The launcher says so itself, and sends no key along then. It counts first: better nobody asked than the wrong one.
  if (get(env, "BZ_MANAGED_EXPIRED") === "1") return "expired";
  const key = get(env, "BZ_CHAT_KEY"), at = bare(get(env, "BZ_CHAT_BASE_URL"));
  if (key.startsWith("bz1.")) return passLapsed(key, now) ? "expired" : "account";
  if (key) {
    // The app sets this address only for the BeeZilla account, to the same one as the AI's.
    const viaAccount = bare(get(env, "BZ_MUSIC_VIA_GATEWAY"));
    return viaAccount && viaAccount === at ? "account" : "own";
  }
  return MODEL_ON_THIS_COMPUTER.test(at) ? "own" : "none";
}
