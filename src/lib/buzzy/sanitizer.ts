/**
 * Buzzy — civilian jargon guard + payload sanitizer.
 *
 * Ported from beezilla-adapter's copy/jargon.ts and memory/payload.ts.
 * Keeps the LLM from leaking Dev Boards / model internals into memory.
 */

/** Forbidden words that must never appear in client-facing output. */
const FORBIDDEN = [
  "mission",
  "claim",
  "dev boards",
  "token",
  "gpt",
  "claude",
] as const;

/**
 * Check whether *text* leaks any forbidden jargon (case-insensitive).
 * Returns true if a leak is detected.
 */
export function leaksJargon(text: string): boolean {
  const lower = text.toLowerCase();
  for (const word of FORBIDDEN) {
    if (lower.includes(word)) return true;
  }
  return false;
}

/** Fields that must never appear in any memory row. */
const NEVER_INCLUDE = new Set([
  "wallet",
  "model_id",
  "token_count",
  "transcript",
]);

/**
 * Sanitize text before writing to memory.
 * - Drops lines that contain forbidden jargon.
 * - Drops lines mentioning wallet/model/token/transcript.
 * - Returns the cleaned text (original if no changes needed).
 */
export function sanitizeMemoryText(text: string): string {
  const lines = text.split("\n");
  const kept: string[] = [];
  for (const line of lines) {
    const lower = line.toLowerCase();
    if ([...NEVER_INCLUDE].some((key) => lower.includes(key))) {
      kept.push("[redacted]");
    } else {
      kept.push(line);
    }
  }
  return kept.join("\n");
}

/**
 * Fields that are ours, not the owner's words: a reply must never carry them.
 * Deliberately much shorter than NEVER_INCLUDE — see sanitizeReplyText.
 */
const REPLY_NEVER_INCLUDE = new Set(["model_id", "token_count"]);

/**
 * Sanitize the reply the owner reads.
 *
 * CR-47 B3: the visible reply used to go through sanitizeMemoryText, which
 * redacts every line containing "transcript" (a word the meeting product's own
 * prompt uses) and "wallet" (a surface the product sells). A memory row and a
 * reply are different documents: the first must not hoard a transcript, the
 * second must be able to say the word. Only internal identifiers are redacted
 * here; a line with nothing private in it is returned byte-identical.
 */
export function sanitizeReplyText(text: string): string {
  if (!REPLY_NEVER_INCLUDE.size) return text;
  let changed = false;
  const kept = text.split("\n").map((line) => {
    const lower = line.toLowerCase();
    if ([...REPLY_NEVER_INCLUDE].some((key) => lower.includes(key))) {
      changed = true;
      return "[redacted]";
    }
    return line;
  });
  return changed ? kept.join("\n") : text;
}

/**
 * Raw <audio>/<video> tags the model sometimes writes after making one (E2E,
 * room 16624: '<audio src=… controls></audio>' shown as literal text in the
 * music reply). The page attaches real players itself — a tag in the text is
 * never a player, so it is stripped from what the owner reads and what the
 * voice reads out.
 */
const EMBED_TAG =
  /<\/?(?:audio|video)\b[^>]*>|(?:<audio\b[^>]*>)(?:[\s\S]*?<\/audio>)?|(?:<video\b[^>]*>)(?:[\s\S]*?<\/video>)?/gi;
export function stripEmbedTags(text: string): string {
  if (!/<\/?(audio|video)\b/i.test(text)) return text;
  return text
    .replace(EMBED_TAG, " ")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/^[ \t]+|[ \t]+$/gm, "");
}
