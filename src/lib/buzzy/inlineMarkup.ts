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

/** The font Word uses for a code span — the fixed-pitch face every install has. */
export const MONO_FONT = "Consolas";

/** One piece of a printed line: plain prose, or a code span that needs a mono run. */
export type InlineRun = { text: string; code: boolean };

// A code span is swapped for this marker before the emphasis rules run, so
// `**`npm run build`**` loses its asterisks instead of printing them around the
// mono run. The marker is a character no markdown rule touches.
const CODE_SLOT = "\u0000";

/**
 * A line as Word runs (CR-45/#658).
 *
 * Word has a second face and the PDF does not, so the same source line must not
 * mean two different things in the two exports. The PDF keeps the backticks
 * (`stripInlineMarkup(line, { code: "keep" })`) because Helvetica is the only
 * face it has. Word gets the real signal instead: a `Consolas` run around the
 * span, and no visible marker — so `npm run build` reads as code in both files,
 * by the only means each one has.
 *
 * Emphasis is stripped over the whole line with the code spans held aside, so a
 * bold code span ("**`x`**") loses its markers rather than leaking them, and
 * nothing inside a span is treated as markup.
 */
export function inlineRuns(line: string): InlineRun[] {
  const text = String(line ?? "");
  const codes: string[] = [];
  const held = text.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    codes.push(code);
    return `${CODE_SLOT}${codes.length - 1}${CODE_SLOT}`;
  });
  const stripped = stripInlineMarkup(held, { code: "keep" });
  const runs: InlineRun[] = [];
  const slot = new RegExp(`${CODE_SLOT}(\\d+)${CODE_SLOT}`, "g");
  let last = 0;
  for (const m of stripped.matchAll(slot)) {
    const at = m.index ?? 0;
    if (at > last) runs.push({ text: stripped.slice(last, at), code: false });
    runs.push({ text: codes[Number(m[1])] ?? "", code: true });
    last = at + m[0].length;
  }
  if (last < stripped.length) runs.push({ text: stripped.slice(last), code: false });
  return runs.filter((r) => r.code || r.text.length > 0);
}
