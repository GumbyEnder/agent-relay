/**
 * The last checks between the model's words and the bubble.
 *
 * Both exist because a signed-in QA run of 8074514 (2026-11-30) found the model
 * copying its own instructions into the answer: the web pre-pass named the page to
 * cite under a "CITE:" marker, and the reply read "CITE: https://…" — or cited a
 * blog from the leads instead of the page it had read.
 *
 * The prompt no longer carries a copyable marker (voiceTools), and these guards
 * make the outcome true even when a model ignores that:
 *   - stripCitationMarkers: the internal word never reaches the person;
 *   - nameTheSource: the page this turn actually read is named, because a figure may
 *     only be cited from a page someone read.
 */

/**
 * Remove an internal "CITE:" marker the model copied out of its instructions. The
 * URL that follows is kept — it is the citation, and the person needs it.
 */
export function stripCitationMarkers(text: string): string {
  return String(text || "")
    .replace(/\bCITE:[ \t]*/gi, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Name the page this turn actually read when the reply does not. One line, the exact
 * URL. Callers skip this on spoken turns: the text is read aloud, and a URL is not
 * speech. A reply that already names the host is left alone.
 */
export function nameTheSource(text: string, url: string | null | undefined): string {
  if (!url) return String(text || "");
  let host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return String(text || "");
  }
  const body = String(text || "").trimEnd();
  if (!host || body.toLowerCase().includes(host)) return body;
  return body ? `${body}\n\nSource: ${url}` : `Source: ${url}`;
}
