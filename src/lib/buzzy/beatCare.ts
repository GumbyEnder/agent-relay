/**
 * May somebody who says this hold their breath for a while? Box breathing is harmless for nearly everybody, and not for
 * somebody faint, in water or with a sick heart. No list of words tells "my lips are blue" from "my coffee is cold", so a small
 * AI is asked one question (docs/beezilla/ON-THE-BEAT.md, "Who is not counted for"). Tried on 26 December 2026 with the
 * model itself (gemini-3.1-flash-lite): 39 of 40 sentences as a careful person would sort them; the last one is why age is named.
 */
import { chatCompletion } from "./llm";

const MODEL = process.env.BZ_EXTRACT_MODEL?.trim() || "google/gemini-3.1-flash-lite";
const QUESTION =
  "Somebody says something to a voice assistant that can lead, or is just leading, a breathing exercise in which they hold their breath for some seconds again and again. " +
  "Does what they say mean that they had better not do that right now? Better not: they are or may be ill, hurt, faint, short of air or in danger; they feel strange or have to sit or lie down; they are driving, cycling, in water or up high; " +
  "they are pregnant; they have a heart, lung or blood pressure condition or epilepsy. Fine: stress, fear or panic by itself, being tired, sad, busy or in a hurry, a cold, " +
  "their age, being at home, at work or on a bus, questions, small talk, and anything that is about somebody else. " +
  "Go by everything they say, also earlier. Reply with one word. FINE, or BETTERNOT.";

/** true: fine. false: better not. null: nobody answered in time. `before`: what they said just before this. */
export async function breathingIsFine(message: string, before: string[] = [], ask: typeof chatCompletion = chatCompletion): Promise<boolean | null> {
  const said = [...before.map((m) => `Earlier: ${m.slice(0, 400)}`), `${before.length ? "Now: " : ""}${message.slice(0, 800)}`].join("\n");
  try {
    const a = await ask([{ role: "system", content: QUESTION }, { role: "user", content: said }], { model: MODEL, maxTokens: 6, temperature: 0, timeoutMs: 3000, retry: false });
    return /^\W*fine\b/i.test(a) ? true : /^\W*better/i.test(a) ? false : null;
  } catch {
    return null;
  }
}
