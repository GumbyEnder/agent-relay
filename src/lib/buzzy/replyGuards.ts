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

/**
 * Every http(s) URL in a piece of text, as written (no normalisation beyond
 * trailing punctuation that prose puts after a link).
 *
 * Used to build the allow-list for `stripUnreadCitations`: what the person typed
 * and what a tool actually returned are the two places a reply may quote a link from.
 */
export function urlsIn(text: string | null | undefined): string[] {
  const found = String(text || "").match(/https?:\/\/[^\s<>"')\]]+/gi) ?? [];
  return found.map((u) => u.replace(/[.,;:!?]+$/, ""));
}

/** A line that offers a citation: "Source: …", "**Sources:** …", "- Source: …". */
const SOURCE_LINE = /^\s*(?:[-*]\s+)?(?:\*\*|__)?sources?(?:\*\*|__)?\s*:\s*(.*)$/i;
/** A line that is only a link, e.g. a bullet under a bare "Sources:". */
const URL_LINE = /^\s*(?:[-*]\s+)?<?(https?:\/\/[^\s<>"']+)>?\s*$/i;

/**
 * Drop a "Source:" block that names a page this turn never read (CR-41, room
 * 13696: a read_table answer ended `Source: https://docs.python.org/3/library/csv.html`
 * — a page nobody opened, on a turn whose only tool was the person's own file).
 *
 * The rule the product already states is "a figure may only be cited from a page
 * someone read"; `nameTheSource` enforces the other half of it (the page that WAS
 * read gets named). This is the half that removes an invented one.
 *
 * Narrow on purpose: only a trailing citation block is touched, only when every
 * link in it is outside `allowed`. A "Source: qa-table.csv" (a file, no URL), an
 * inline link mid-answer, and a link the person typed or a tool returned all
 * survive untouched. Callers pass the owner's own words and this turn's tool
 * output as `allowed`; a turn that read nothing strips its made-up source.
 */
export function stripUnreadCitations(text: string, allowed: Array<string | null | undefined>): string {
  const body = String(text || "");
  if (!body.trim()) return body;
  const norm = (u: string) => u.replace(/\/+$/, "").toLowerCase();
  const allow = new Set<string>();
  for (const a of allowed) for (const u of urlsIn(a)) allow.add(norm(u));

  // Work on the last paragraph only: a Source line is an ending, never a middle.
  const split = body.lastIndexOf("\n\n");
  const head = split === -1 ? "" : body.slice(0, split);
  const tail = (split === -1 ? body : body.slice(split + 2)).trim();
  const lines = tail.split("\n");

  let firstCited = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(SOURCE_LINE);
    if (m && (urlsIn(m[1]!).length > 0 || m[1]!.trim() === "")) { firstCited = i; break; }
    if (URL_LINE.test(lines[i]!) && i > 0 && SOURCE_LINE.test(lines[i - 1]!)) { firstCited = i - 1; break; }
  }
  if (firstCited === -1) return body;

  const block = lines.slice(firstCited);
  if (!block.some((l) => urlsIn(l).length)) return body; // "Source: qa-table.csv" — no link to judge

  // Drop line by line: a source the turn earned stays, an invented one goes. A
  // header holding only invented links goes with them; a bare "Sources:" header
  // goes when every link under it was removed.
  const kept: string[] = [];
  for (const line of block) {
    const m = line.match(SOURCE_LINE);
    if (m) {
      const linkPart = m[1]!;
      const urls = urlsIn(linkPart);
      if (!urls.length) { kept.push(line); continue; } // bare "Sources:": its children decide
      const earned = urls.filter((u) => allow.has(norm(u)));
      if (!earned.length) continue;
      kept.push(line.replace(linkPart, earned.join(", ")));
      continue;
    }
    const um = line.match(URL_LINE);
    if (um && !allow.has(norm(um[1]!))) continue;
    kept.push(line);
  }
  const blockStillCites = kept.some((l) => urlsIn(l).length > 0);
  const keptBlock = blockStillCites ? kept : [];
  if (keptBlock.length === block.length && keptBlock.every((l, i) => l === block[i])) return body;

  const before = lines.slice(0, firstCited).join("\n").trimEnd();
  const rest = [head.trimEnd(), before, keptBlock.join("\n")].filter((s) => s !== "").join("\n\n").trimEnd();
  return rest;
}
