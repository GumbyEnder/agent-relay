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
 * Deliberately narrow:
 *   - only balanced emphasis around a non-empty span, bounded like a word, so
 *     arithmetic ("5 * 3") and bullets ("* item") survive untouched;
 *   - UNDERSCORE emphasis only when the span is prose (contains whitespace).
 *     A single-token span between underscores is indistinguishable from a name:
 *     "__init__.py", "src/__main__.py" and "_config_" look exactly like
 *     "__bold__" / "_italic_" to a regex, and the old unbounded rule turned
 *     them into "init.py", "src/main.py" and "config". A lookaround bound alone
 *     does not save them — the dot after the closing pair is punctuation — so
 *     an identifier-shaped span is never emphasis (room 13909). Asterisk
 *     emphasis is unaffected: that is what the model writes, and what 13888
 *     needed.
 *
 * Backticks: Word has no mono run on this path and the PDF is a single
 * built-in Helvetica face, so a code span has no second font to signal it. The
 * caller chooses: Word strips the ticks like other markers; the PDF keeps them,
 * because printing nothing is worse than leaving the only signal that a span is
 * code in a technical document (room 13909).
 */
export function stripInlineMarkup(
  line: string,
  opts: { code?: "strip" | "keep" } = {},
): string {
  const text = String(line ?? "");
  const source = opts.code === "keep" ? text : text.replace(/`([^`\n]+)`/g, "$1");
  return (
    source
      // **bold** — the asterisk pair is what the model writes; the underscore
      // pair below is the one that collided with names.
      .replace(/\*\*([^*\n]+?)\*\*/g, "$1")
      .replace(/(^|[\s([{])__([^_\n]*?\s[^_\n]*?)__(?=$|[\s)\].,;:!?…])/g, "$1$2")
      // *italic*, only where the span reads as a word: a letter in the span, so
      // arithmetic ("5 * 3") and bullets ("* item") survive.
      .replace(
        /(^|[\s([{])\*(?=[^*\n]*[A-Za-z])([^\s*](?:[^*\n]*[^\s*])?)\*(?=$|[\s)\].,;:!?…])/g,
        "$1$2",
      )
      // _italic_ — prose only, same reason as __bold__ above.
      .replace(/(^|[\s([{])_(?=[^_\n]*\s)([^\s_](?:[^_\n]*[^\s_])?)_(?=$|[\s)\].,;:!?…])/g, "$1$2")
  );
}
