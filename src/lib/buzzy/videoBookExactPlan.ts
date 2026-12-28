/** Compact real text only. Match suggested bounds against the source in order; the
 * source, not the model, is always the authority for the final scene passages. */
type ExactScene = {
  id: string; n: number; title: string; summary: string; emotion: string; cast: string[]; passage?: string;
};

function plannedTitle(title: string): string | undefined {
  const clean = title.trim();
  return clean && !/^(?:scene|chapter\s+part|part)\s*\d+(?:\s*[.:·–—-]\s*(?:scene|chapter\s+part|part)\s*\d+)*[.!]?$/i.test(clean) ? clean : undefined;
}

/** Quote state after each source word; index zero is before any words. */
export function quoteStateAtWordBoundaries(words: readonly string[]): Array<{ double: boolean; single: boolean }> {
  let double = false, single = false;
  const states = [{ double, single }];
  const isWord = (c: string) => /[\p{L}\p{N}]/u.test(c);
  for (const word of words) {
    for (let i = 0; i < word.length; i++) {
      const mark = word[i];
      const before = word[i - 1] ?? " ", after = word[i + 1] ?? " ";
      if (mark === "“") double = true;
      else if (mark === "”") double = false;
      else if (mark === '"') {
        if (double || !/\d/.test(before) || isWord(after)) double = !double;
      } else if (mark === "‘" || mark === "’" || mark === "'") {
        if (isWord(before) && isWord(after)) continue;
        if (mark === "‘") single = true;
        else if (mark === "’") { if (single && !isWord(after)) single = false; }
        else if (single && !isWord(after)) single = false;
        else if (!single && !isWord(before) && (isWord(after) || word.length === 1) &&
          !/^'(?:tis|twas|twere|twill|em)\b/i.test(word.slice(i))) single = true;
      }
    }
    states.push({ double, single });
  }
  return states;
}

/** How many scenes a text read word for word becomes: 85 words (34 seconds at 150 wpm) each. */
export function exactSceneCount(source: string): number {
  return Math.max(1, Math.min(24, Math.round(source.trim().split(/\s+/).filter(Boolean).length / 85)));
}

export function compactExactScenes<T extends ExactScene>(source: string, proposed: T[], sourceTitle = "Source reading"): T[] {
  const first = proposed[0];
  const words = source.trim().split(/\s+/).filter(Boolean);
  if (!first || !words.length) return proposed;
  // 85 words (34 seconds at 150 wpm) per numbered scene, leaving separate 6–8s images
  // inside it. Round rather than ceil to avoid an isolated short ending.
  const count = exactSceneCount(source);
  const sentenceEnds = new Set<number>();
  for (let i = 0; i < words.length; i++) if (/[.!?]["”’')\]]*$/.test(words[i]!)) sentenceEnds.add(i + 1);
  const quoteStates = quoteStateAtWordBoundaries(words);
  const safe = (p: number) => !quoteStates[p]?.double && !quoteStates[p]?.single;
  const plannerEnds = new Set<number>();
  type Metadata = { start: number; end: number; scene: T; index: number };
  const metadata: Metadata[] = [];
  // The final passage always uses the source's words. A planner's differently
  // punctuated/cased copy is only a hint for matching its metadata.
  const loose = (word: string) => word.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
  const looseWords = words.map(loose);
  const find = (haystack: string[], needle: string[], from: number): number => {
    if (!needle.length) return -1;
    let at = haystack.indexOf(needle[0]!, from);
    while (at >= 0 && !needle.every((word, i) => haystack[at + i] === word)) at = haystack.indexOf(needle[0]!, at + 1);
    return at;
  };
  let cursor = 0;
  proposed.forEach((scene, index) => {
    const match = scene.passage?.trim().split(/\s+/).filter(Boolean) ?? [];
    let start = find(words, match, cursor);
    if (start < 0 && match.length >= 4) start = find(looseWords, match.map(loose), cursor);
    if (start < 0) return;
    cursor = start + match.length;
    metadata.push({ start, end: cursor, scene, index });
    plannerEnds.add(cursor);
  });
  // Unmatched scene suggestions belong in source order, between the nearest
  // matches. Never attach every unmatched output to the first proposal.
  const anchors = [{ start: 0, end: 0, index: -1 }, ...metadata, { start: words.length, end: words.length, index: proposed.length }];
  for (let a = 1; a < anchors.length; a++) {
    const before = anchors[a - 1]!, after = anchors[a]!;
    const missing = after.index - before.index - 1;
    for (let j = 0; j < missing; j++) {
      const index = before.index + 1 + j;
      const start = before.end + Math.round((after.start - before.end) * j / missing);
      const end = before.end + Math.round((after.start - before.end) * (j + 1) / missing);
      if (end > start) metadata.push({ start, end, scene: proposed[index]!, index });
    }
  }
  const usedTitles = new Set<string>();
  const titleKey = (title: string) => title.normalize("NFKC").trim().toLowerCase();
  const uniqueTitle = (choices: string[], n: number): string => {
    const base = choices.find(title => !usedTitles.has(titleKey(title))) ?? choices[0] ?? plannedTitle(sourceTitle) ?? "Source reading";
    let title = base.slice(0, 120), part = n;
    while (usedTitles.has(titleKey(title))) {
      const suffix = ` — Part ${part++}`;
      title = base.slice(0, 120 - suffix.length) + suffix;
    }
    usedTitles.add(titleKey(title));
    return title;
  };
  const min = Math.min(60, Math.floor(words.length / count));
  const output: T[] = [];
  let start = 0;
  for (let i = 0; i < count; i++) {
    const remaining = count - i - 1;
    const ideal = start + Math.round((words.length - start) / (remaining + 1));
    let end = words.length;
    if (remaining) {
      const max = Math.min(words.length - remaining * min, ideal + 24);
      const low = Math.max(start + min, ideal - 24);
      let best = Number.POSITIVE_INFINITY;
      for (let p = low; p <= max; p++) {
        if (!safe(p)) continue;
        const score = Math.abs(p - ideal) - (plannerEnds.has(p) ? 18 : sentenceEnds.has(p) ? 12 : 0);
        if (score < best) { best = score; end = p; }
      }
      if (!Number.isFinite(best)) {
        // A long quote overrides the target length. Never end before a quote closes.
        for (let p = Math.max(start + 1, low); p < words.length; p++) {
          if (safe(p)) { end = p; break; }
        }
      }
    }
    const overlap = (m: Metadata) => Math.min(m.end, end) - Math.max(m.start, start);
    const relevant = metadata.filter(m => overlap(m) > 0).sort((a, b) => overlap(b) - overlap(a) || a.index - b.index);
    const scene = relevant[0]?.scene;
    const titles = relevant.flatMap(({ scene }) => {
      const title = plannedTitle(scene.title);
      return title ? [title] : [];
    });
    const passage = words.slice(start, end).join(" ");
    // With no intersecting proposal, use this passage's own words rather than
    // carrying the first scene's description, emotion or entire cast forward.
    output.push({
      ...(scene ?? first),
      n: i + 1, id: `s${i + 1}`,
      title: uniqueTitle(titles, i + 1),
      summary: [...new Set(relevant.slice().sort((a, b) => a.index - b.index).map(m => m.scene.summary).filter(Boolean))].join(" ").slice(0, 600) || passage.slice(0, 300),
      emotion: scene?.emotion ?? "",
      cast: [...new Set(relevant.flatMap(m => m.scene.cast))],
      passage,
    });
    start = end;
    if (start >= words.length) break;
  }
  return output;
}
