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

export function compactExactScenes<T extends ExactScene>(source: string, proposed: T[], sourceTitle = "Source reading"): T[] {
  const first = proposed[0];
  const words = source.trim().split(/\s+/).filter(Boolean);
  if (!first || !words.length) return proposed;
  // 85 words (34 seconds at 150 wpm) per numbered scene, leaving separate 6–8s images
  // inside it. Round rather than ceil to avoid an isolated short ending.
  const count = Math.max(1, Math.min(24, Math.round(words.length / 85)));
  const sentenceEnds = new Set<number>();
  for (let i = 0; i < words.length; i++) if (/[.!?]["”’')\]]*$/.test(words[i]!)) sentenceEnds.add(i + 1);
  const quoteStates = quoteStateAtWordBoundaries(words);
  const safe = (p: number) => !quoteStates[p]?.double && !quoteStates[p]?.single;
  const plannerEnds = new Set<number>();
  const metadata: Array<{ start: number; end: number; scene: T }> = [];
  let cursor = 0;
  for (const scene of proposed) {
    const match = scene.passage?.trim().split(/\s+/).filter(Boolean) ?? [];
    let start = match.length ? words.indexOf(match[0]!, cursor) : -1;
    while (start >= 0 && !match.every((word, i) => words[start + i] === word)) {
      start = words.indexOf(match[0]!, start + 1);
    }
    if (start < 0) continue;
    cursor = start + match.length;
    metadata.push({ start, end: cursor, scene });
    plannerEnds.add(cursor);
  }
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
    const relevant = metadata.filter(m => m.start < end && m.end > start);
    const scene = relevant[0]?.scene ?? first;
    const middle = (start + end) / 2;
    const nearestTitle = () => metadata.filter(({ scene }) => plannedTitle(scene.title))
      .sort((a, b) => Math.abs((a.start + a.end) / 2 - middle) - Math.abs((b.start + b.end) / 2 - middle))[0]?.scene.title;
    const title = relevant.map(({ scene }) => plannedTitle(scene.title)).find(Boolean)
      ?? nearestTitle()
      ?? proposed.map(scene => plannedTitle(scene.title)).find(Boolean)
      ?? plannedTitle(sourceTitle) ?? "Source reading";
    output.push({
      ...scene,
      n: i + 1, id: `s${i + 1}`,
      title,
      summary: [...new Set(relevant.map(m => m.scene.summary))].join(" ").slice(0, 600) || scene.summary,
      cast: [...new Set((relevant.length ? relevant.map(m => m.scene) : proposed).flatMap(s => s.cast))],
      passage: words.slice(start, end).join(" "),
    });
    start = end;
    if (start >= words.length) break;
  }
  return output;
}
