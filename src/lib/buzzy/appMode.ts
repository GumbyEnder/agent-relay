/**
 * What is different inside the BeeZilla app on a computer (BZ_RUNTIME=local), in one place: whose
 * AI answers there, and that the app's privacy mode and the website's are two settings
 * (docs/beezilla/DESKTOP-APP.md has the whole table).
 *
 * The app's mode and the website's are never copied into each other. Everywhere one is shown or
 * changed, the words here say which one it is, and where the other one is changed. On the website
 * nothing is added until a computer is linked: modeWhere() is null, and the page looks as it did.
 */
import type { Sql } from "@/lib/db";
import { cleanCloudUrl, cloudUrl, isLocalRuntime } from "./cloudSync";
import type { PrivacyMode } from "./openBoards";
import { computerAi } from "./thisComputer";

type Env = Record<string, string | undefined>;

// ── whose AI answers in the app ────────────────────────────────────────────

/**
 * What the app answers with, from what its launcher handed it:
 *   beezilla  a short-lived pass of the person's BeeZilla account: BeeZilla's own AI account
 *   expired   that pass has run out, so nothing answers until it is renewed
 *   own       a key the person put in the app's Settings window (or a model they run themselves)
 *   none      nothing is connected yet
 * thisComputer.ts tells them apart. Null on the website, where a person's own key is a saved row (userKeys.ts) and this says nothing.
 */
export type AppAi = "beezilla" | "expired" | "own" | "none";
export function appAi(env: Env = process.env): AppAi | null {
  const ai = computerAi(env);
  return ai === "account" ? "beezilla" : ai;
}

/** Where the app's own key goes when Settings holds no address: the same default as llm.ts. */
const DEFAULT_AI_URL = "https://inference-api.nousresearch.com/v1";
/** The account the person's own key in the app's Settings belongs to, or null when it isn't their own. */
export function appOwnAccount(env: Env = process.env): { baseUrl: string; apiKey: string } | null {
  if (appAi(env) !== "own") return null;
  return { baseUrl: (env.BZ_CHAT_BASE_URL ?? "").trim() || DEFAULT_AI_URL, apiKey: (env.BZ_CHAT_KEY ?? "").trim() };
}

// ── the modes, said truthfully for the app ─────────────────────────────────

/** The website's sentences are MODE_WORDS (openBoards.ts). Some of what they say happens there only. */
export const APP_MODE_WORDS: Record<PrivacyMode, string> = {
  advocate:
    "Your work stays on this computer unless you push it to the cloud, or say yes to something for the Hive. " +
    "Web lookups and the makers are on where they're set up. BeeZilla can look for better ways for you while the app is open, and asks before anything leaves. " +
    "Sharing boards happens on the website.",
  lockdown:
    "BeeZilla goes the extra mile to protect your data: no web lookups, and no music, picture or 3D makers. " +
    "The Inspiration wall is hidden, nothing goes to the Hive, and none of your work goes up to your cloud account. " +
    "But your messages still reach the AI that answers you, and so does anything you say out loud, or voice is off. " +
    "The app also still looks for its own updates, brings down what you made on the website and renews a connected account's sign-in. " +
    "None of that sends anything you made.",
  open: "Your boards and work are shared with everyone, so they can build on them. That needs the website, so it isn't available in the app.",
};

/** What BeeZilla is told about Lockdown in the app, in place of the website's half of that note. */
export const APP_LOCKDOWN_NOTE =
  "This is the BeeZilla app on their computer: in Lockdown it pushes none of their work to the cloud, and what they make on the website still " +
  "comes down. The app still looks for its own updates and renews its sign-in, and neither carries anything they wrote. This Lockdown is the app's own: the website " +
  "keeps its own mode. No other AI model reads what they type, and a model that is down is not replaced by another. What they say out loud goes " +
  "to the same AI account that answers their typed words, to be written down and read back, or voice is off and typing works. ";

/** Said to BeeZilla on every turn in the app, after where things live. */
export const APP_FACTS_NOTE =
  "\n\nIN THIS APP: the privacy mode (Lockdown or Advocate) is this app's own, for this computer; the website keeps its own, and changing one never " +
  "changes the other, so say which one you mean. Open mode and every way of sharing (by link, with a team, with everyone) work on the website " +
  "only: they can push something to the cloud and share it there. The AI account or key is set in the app's own Settings window (the BeeZilla " +
  "menu, then Settings). The app works only while it is open: it doesn't start with the computer, and nothing runs after it is closed. Repeating work runs there only while " +
  "the app is open: say so when they set one up.";

/** Repeating work runs from the app's own clock, while the app is open (localSchedule.ts). */
export const APP_SCHEDULE_SAYS =
  "In the app, repeating work runs only while BeeZilla is open. Work missed by more than a day waits for its next time. Set it up on the website if it has to run while this computer is off.";

/** The app's Settings, where the website shows a plan and what is left of it. */
export const APP_PLAN_SAYS =
  "Plans belong to your BeeZilla account on the website. When the app answers on that account, your plan there counts. With your own keys, your providers' limits do.";

// ── which mode this is, and where the other one is ─────────────────────────

export interface ModeWhere {
  /** Which setting this page changes. */
  here: "app" | "website";
  says: string;
  /** Where the website's is changed, once the app knows an account there. Opens in the browser. */
  link?: { label: string; url: string };
}

export const APP_MODE_IS_ITS_OWN = "This is the mode of the app on this computer. The website keeps its own, and changing one doesn't change the other.";
export const WEBSITE_MODE_IS_ITS_OWN = "This is the website's mode. The BeeZilla app on your linked computer keeps its own, which you change in the app.";
export const CHANGE_THE_WEBSITES = "Change the website's mode";

const websiteModePage = (base: string) => `${base}/buzzy/privacy#mode`;

/**
 * Null when there is only one mode to speak of: on the website with no computer linked. A question
 * that fails says nothing about the other side; the app still says the mode is its own.
 */
export async function modeWhere(sql: Sql, userId: string, env: Env = process.env): Promise<ModeWhere | null> {
  if (!isLocalRuntime(env)) {
    try {
      const rows = await sql`SELECT 1 FROM buzzy_sync_devices WHERE user_id = ${userId} AND revoked_at IS NULL LIMIT 1`;
      return rows.length ? { here: "website", says: WEBSITE_MODE_IS_ITS_OWN } : null;
    } catch { return null; }
  }
  let base: string | null = null;
  try {
    const rows = await sql<{ cloud_url: string }>`
      SELECT cloud_url FROM buzzy_sync_link WHERE user_id = ${userId} AND token_sealed IS NOT NULL LIMIT 1`;
    base = rows[0] ? cleanCloudUrl(rows[0].cloud_url) : null;
  } catch { /* the link can't be read: the sentence stands without it */ }
  // Answering on their BeeZilla account means there is one, linked or not.
  if (!base && ["beezilla", "expired"].includes(appAi(env) ?? "")) base = cloudUrl(env);
  return { here: "app", says: APP_MODE_IS_ITS_OWN, ...(base ? { link: { label: CHANGE_THE_WEBSITES, url: websiteModePage(base) } } : {}) };
}
