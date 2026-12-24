/**
 * Does this page view carry the outside page-view tag (OpenPanel)?
 *
 * Never in the BeeZilla app on a computer. A signed-out visitor gets it, as before. Someone signed
 * in gets it only once their mode was read and is not Lockdown: a question that fails, or takes too
 * long (pages.nitro.ts gives up on it), means no tag, because a page view we miss costs nothing.
 */

export interface AnalyticsFacts {
  /** The BeeZilla app on a computer (BZ_RUNTIME=local). */
  local: boolean;
  /** The request brought a session cookie. */
  hasSession: boolean;
  /** The account behind it; null when there is none or it could not be checked. */
  user: string | null;
  /** null: not known. */
  lockdown: boolean | null;
}

export function analyticsWanted({ local, hasSession, user, lockdown }: AnalyticsFacts): boolean {
  if (local) return false;
  if (!hasSession) return true;
  // The session check answers "nobody" when it fails, too, so a session without an account is not
  // proof of a signed-out visitor. Signing out takes the cookie away.
  return user !== null && lockdown === false;
}

/** The name ends the same whatever prefix it wears (SESSION_TOKEN_COOKIE in auth/server.ts). */
export function carriesSession(cookie: string | undefined): boolean {
  return /(?:^|;)\s*[^=;]*session_token=[^;]/.test(cookie ?? "");
}

/** Asks only what the answer depends on: nothing in the app, nothing for a signed-out visitor. */
export async function askAnalytics(
  request: { local: boolean; cookie: string | undefined },
  ask: { userId: () => Promise<string | null>; inLockdown: (userId: string) => Promise<boolean> },
): Promise<boolean> {
  const facts: AnalyticsFacts = { local: request.local, hasSession: carriesSession(request.cookie), user: null, lockdown: null };
  if (!facts.local && facts.hasSession) {
    try {
      facts.user = await ask.userId();
      if (facts.user !== null) facts.lockdown = await ask.inLockdown(facts.user);
    } catch {
      /* not known, so no tag */
    }
  }
  return analyticsWanted(facts);
}
