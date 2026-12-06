/**
 * Inline markdown is not Word and not PDF.
 *
 * A stored document version is markdown-ish text: `##` lines become headings,
 * and every other line becomes a plain paragraph in the exports. Inline
 * emphasis has no paragraph-level meaning there, so the markers printed as
 * characters — the minutes' open-questions header went out in the Word file as
 * "**Open questions to settle before this goes out:**" (room 13888 b). This is
 * the one place that removes markers a reader would never expect to see.
 *
 * Deliberately narrow: only balanced emphasis around a non-empty span, and a
 * single `*`/`_` pair only when it is bounded like a word, so arithmetic
 * ("5 * 3"), bullets ("* item") and snake_case names survive untouched.
 */
export function stripInlineMarkup(line: string): string {
  return String(line ?? "")
    // `code`
    .replace(/`([^`\n]+)`/g, "$1")
    // **bold** and __bold__
    .replace(/\*\*([^*\n]+?)\*\*/g, "$1")
    .replace(/__([^_\n]+?)__/g, "$1")
    // *italic* and _italic_, only where the span reads as a word: a letter in
    // the span, so arithmetic ("5 * 3") and bullets ("* item") survive.
    .replace(
      /(^|[\s([{])[*_](?=[^*_\n]*[A-Za-z])([^\s*_](?:[^*_\n]*[^\s*_])?)[*_](?=$|[\s)\]}.,;:!?…])/g,
      "$1$2",
    );
}
