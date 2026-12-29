/**
 * One AI in Lockdown: the one that answers.
 *
 * Work done outside a chat turn (a saved flow, building on the board, a browser job) asks here
 * how its model calls may go. Outside Lockdown nothing changes, but if Lockdown comes on before the
 * work ends, a model that fails is no longer replaced by another. In Lockdown every call goes to
 * the person's own AI when they saved a key, else to the model BeeZilla answers with, and never
 * moves on to another model. A saved key that can't be used stops the work: falling back to
 * BeeZilla's account would send their words to a company they did not pick.
 */
import type { Sql } from "@/lib/db";
import { withLlmOverride, withSameModelOnly } from "./llm";
import { lockdownNow } from "./lockdown";
import { ownKeyFor } from "./userKeys";

export const OWN_KEY_UNUSABLE_CODE = "own_key_unusable";
export const OWN_KEY_UNUSABLE_SAYS =
  "Your own AI key can't be used right now, and in Lockdown BeeZilla uses no other AI, so nothing was sent. " +
  "Check it under \"Your AI key\", then try again.";

/** Lockdown is on and the person's saved key can't be used, so no model was called. */
export class OwnKeyUnusable extends Error {
  readonly code = OWN_KEY_UNUSABLE_CODE;
  constructor() {
    super(OWN_KEY_UNUSABLE_SAYS);
    this.name = "OwnKeyUnusable";
  }
}

/** How this piece of work's model calls are run. */
export type AiRunner = <T>(fn: () => Promise<T>) => Promise<T>;

/**
 * The runner for this person's work, decided now: work with several steps asks again for each step
 * (runner.ts). `outside` is what the caller does when Lockdown is off. Throws OwnKeyUnusable
 * before anything has started.
 */
export async function theirAiRunner(
  sql: Sql,
  userId: string,
  outside: AiRunner = (fn) => fn(),
): Promise<AiRunner> {
  if (!(await lockdownNow(sql, userId))) {
    return (fn) => withSameModelOnly(() => lockdownNow(sql, userId), () => outside(fn));
  }
  const own = await ownKeyFor(sql, userId);
  if (own.kind === "unusable") throw new OwnKeyUnusable();
  const override = own.kind === "ready" ? own.override : null;
  return (fn) => withSameModelOnly(true, () => withLlmOverride(override, fn));
}

/** Run fn on the AI this person may use: unchanged outside Lockdown, their one AI inside it. */
export async function onTheirAi<T>(sql: Sql, userId: string, fn: () => Promise<T>): Promise<T> {
  const run = await theirAiRunner(sql, userId);
  return run(fn);
}
