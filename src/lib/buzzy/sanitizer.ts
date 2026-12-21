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
    for (const key of NEVER_INCLUDE) {
      if (lower.includes(key)) {
        kept.push("[redacted]");
        break;
      }
    }
    if (!kept.length || kept[kept.length - 1] !== "[redacted]") {
      kept.push(line);
    }
  }
  return kept.join("\n");
}

// The desktop attaches its own audio player. Remove the model's duplicate
// markup from settled replies that actually carry audio; leave code examples
// and ordinary replies intact. This is display cleanup, not an HTML sanitizer.
// Every step is linear in the length of the reply, however hostile the reply.
export function stripAttachedAudioMarkup(text: string): string {
  const n = text.length;
  // A parallel mask lets tag matching cross lines without touching Markdown code.
  const protectedChars = new Uint8Array(n);
  // Blockquote markers that open a line are container syntax: a tag or a code
  // span reads straight through them.
  const quoteMarkers = new Uint8Array(n);
  // A "\n" after which the paragraph cannot go on (a blank line, a heading, a
  // list item, a deeper quote, code, an HTML block): code spans, tags and
  // inline comments end there.
  const paragraphEnds = new Uint8Array(n);
  // An HTML block (a comment, or script/pre/style/textarea, opening a line) is
  // not Markdown: a fence-like line inside it is not a fence. Keyed by the "<"
  // that opens the block; the value is where the block's last line ends.
  const htmlBlockEnds = new Map<number, number>();
  let fence: { char: string; length: number; quoteDepth: number } | undefined;
  let htmlBlock: { start: number; end: RegExp; quoteDepth: number } | undefined;
  let offset = 0;
  let tagQuote: string | undefined;
  // An indented code block cannot interrupt a paragraph or an HTML block, so an
  // indented line is code only at the start, after a blank line, after code, or
  // after a heading (an indented <source> inside a player is still the player).
  let codeMayStart = true;
  let previousDepth = 0;
  let previousStandsAlone = false;
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const rawBody = line.replace(/\r?\n$/, "");
    const quotePrefix = rawBody.match(/^(?: {0,3}> ?)+/)?.[0] ?? "";
    const quoteDepth = quotePrefix.match(/>/g)?.length ?? 0;
    const body = rawBody.slice(quotePrefix.length);
    quoteMarkers.fill(1, offset, offset + quotePrefix.length);
    // A quoted fence or HTML block ends when its blockquote ends. In a fence, a
    // closer with extra quote markers is literal text, not a closing fence.
    if (fence && quoteDepth < fence.quoteDepth) fence = undefined;
    if (htmlBlock && quoteDepth < htmlBlock.quoteDepth) {
      htmlBlockEnds.set(htmlBlock.start, offset);
      htmlBlock = undefined;
    }
    const marker = body.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    const inFence = !!fence;
    const inHtml = !!htmlBlock;
    let fenceMarker = false;
    if (fence) {
      if (quoteDepth === fence.quoteDepth && marker && marker[1][0] === fence.char &&
          marker[1].length >= fence.length && /^\s*$/.test(marker[2])) {
        fence = undefined;
        fenceMarker = true;
      }
    } else if (!htmlBlock && marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
      fence = { char: marker[1][0], length: marker[1].length, quoteDepth };
      fenceMarker = true;
    }
    const blank = !/\S/.test(body);
    let columns = 0;
    for (const char of body) {
      if (char === " ") columns++;
      else if (char === "\t") columns += 4 - columns % 4;
      else break;
      if (columns >= 4) break;
    }
    const heading = /^ {0,3}#{1,6}(?:\s|$)/.test(body);
    // A thematic break or a setext underline.
    const rule = /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,}|=+\s*|-+\s*)$/.test(body);
    // A list item that may interrupt a paragraph: a bullet, or "1." / "1)".
    const listItem = /^ {0,3}(?:[-+*]|1[.)])[ \t]+\S/.test(body);
    // A new block ends the paragraph before it, and any tag left open there.
    const newBlock = !inFence && !inHtml &&
      (blank || quoteDepth > previousDepth || previousStandsAlone || heading || rule || listItem);
    if (newBlock) tagQuote = undefined;
    const indentedCode: boolean = !inFence && !fenceMarker && !inHtml && !blank && codeMayStart &&
      tagQuote === undefined && columns >= 4;
    let htmlStart = false;
    if (inHtml && htmlBlock && htmlBlock.end.test(body)) {
      htmlBlockEnds.set(htmlBlock.start, offset + line.length);
      htmlBlock = undefined;
    } else if (!inFence && !fenceMarker && !inHtml && !indentedCode) {
      const start = /^ {0,3}<(?:!--|(script|pre|style|textarea)(?=[\s>]|$))/i.exec(body);
      if (start) {
        htmlStart = true;
        const at = offset + quotePrefix.length + start[0].indexOf("<");
        const end = start[1] ? /<\/\s*(?:script|pre|style|textarea)\s*>/i : /-->/;
        if (end.test(body)) htmlBlockEnds.set(at, offset + line.length);
        else htmlBlock = { start: at, end, quoteDepth };
      }
    }
    const htmlLine: boolean = inHtml || htmlStart;
    const codeLine: boolean = inFence || fenceMarker || indentedCode;
    if (offset > 0 && (newBlock || codeLine || htmlStart)) paragraphEnds[offset - 1] = 1;
    if (codeLine) {
      protectedChars.fill(1, offset, offset + line.length);
    } else if (htmlLine) {
      tagQuote = undefined;
    } else {
      // Continuation lines of a player tag are HTML, even when indented.
      let i = quotePrefix.length;
      const inlineCode = new Uint8Array(line.length);
      const runs = [...line.matchAll(/`+/g)];
      // A run closes at the next run of the same length. Find those in one
      // backward pass: searching from the first run each time is quadratic.
      const nextSameLength = new Int32Array(runs.length).fill(-1);
      const laterRun = new Map<number, number>();
      for (let r = runs.length - 1; r >= 0; r--) {
        nextSameLength[r] = laterRun.get(runs[r][0].length) ?? -1;
        laterRun.set(runs[r][0].length, r);
      }
      for (let r = 0; r < runs.length; r++) {
        const close = nextSameLength[r];
        if (close >= 0) {
          inlineCode.fill(1, runs[r].index, runs[close].index + runs[close][0].length);
          r = close;
        }
      }
      while (i < line.length) {
        if (tagQuote === undefined) {
          // `\s*(?:\/\s*)?`, not `\s*\/?\s*`: two adjacent `\s*` backtrack
          // quadratically on a "<" followed by a long run of whitespace.
          const tag = /<\s*(?:\/\s*)?(?:audio|source|track)(?=[\s/>])/gi;
          tag.lastIndex = i;
          const start = tag.exec(line);
          if (!start) break;
          i = start.index + start[0].length;
          if (inlineCode[start.index]) continue;
          tagQuote = "";
        }
        for (; i < line.length; i++) {
          const char = line[i];
          if (tagQuote) { if (char === tagQuote) tagQuote = ""; }
          else if (char === '"' || char === "'") tagQuote = char;
          else if (char === ">") { tagQuote = undefined; i++; break; }
        }
      }
    }
    codeMayStart = blank || codeLine || htmlLine || heading || rule;
    previousStandsAlone = codeLine || (htmlLine && !htmlBlock) || heading || rule;
    previousDepth = quoteDepth;
    offset += line.length;
  }
  if (htmlBlock) htmlBlockEnds.set(htmlBlock.start, n);

  // Where the paragraph around any position stops, in constant time.
  const nextStop = new Int32Array(n + 1);
  nextStop[n] = n;
  for (let p = n - 1; p >= 0; p--) nextStop[p] = protectedChars[p] || paragraphEnds[p] ? p : nextStop[p + 1];
  // Sorted positions read through a cursor that only moves forward, as the scan
  // below does, so every lookup is amortized constant time.
  const firstAtOrAfter = (positions: number[]) => {
    let k = 0;
    return (from: number) => {
      while (k < positions.length && positions[k] < from) k++;
      return k < positions.length ? positions[k] : -1;
    };
  };
  const byKey = <K>(map: Map<K, number[]>, key: K, at: number) => {
    const list = map.get(key);
    if (list) list.push(at);
    else map.set(key, [at]);
  };
  const finder = <K>(finders: Map<K, (from: number) => number>, positions: Map<K, number[]>, key: K) => {
    let find = finders.get(key);
    if (!find) finders.set(key, find = firstAtOrAfter(positions.get(key) ?? []));
    return find;
  };
  // Backtick runs outside code, by length: a code span closes at the first run
  // of its own length, so an unmatched run no longer rescans the paragraph.
  const runs = new Map<number, number[]>();
  for (let p = 0; p < n;) {
    if (text[p] !== "`" || protectedChars[p]) { p++; continue; }
    const start = p;
    while (p < n && text[p] === "`" && !protectedChars[p]) p++;
    byKey(runs, p - start, start);
  }
  const runFinders = new Map<number, (from: number) => number>();
  const nextCommentEnd = firstAtOrAfter([...text.matchAll(/-->/g)].map(m => m.index));
  const rawEnds = new Map<string, number[]>();
  const rawEndAfter = new Map<number, number>();
  for (const m of text.matchAll(/<\/\s*(script|style|textarea)\s*>/gi)) {
    byKey(rawEnds, m[1].toLowerCase(), m.index);
    rawEndAfter.set(m.index, m.index + m[0].length);
  }
  const rawFinders = new Map<string, (from: number) => number>();

  const removed = new Uint8Array(n);
  const rawStart = /<(script|style|textarea)(?=[\s/>])/iy;
  const tagStart = /<\s*(?:\/\s*)?([a-z][a-z0-9-]*)(?=[\s/>])/iy;
  // HTML tags bind before backticks in their attributes. Code spans, tags and
  // inline comments end with their paragraph; escapes count only outside a
  // code span.
  for (let i = 0; i < n;) {
    if (protectedChars[i]) { i++; continue; }
    if (text[i] === "\\" && i + 1 < n && /[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/.test(text[i + 1])) {
      i += 2;
      continue;
    }
    if (text[i] === "<") {
      const stop = nextStop[i];
      // An HTML block runs to its end marker or its last line, blank lines
      // included; a comment or raw text inside a paragraph must end there.
      const blockEnd = htmlBlockEnds.get(i);
      if (text.startsWith("<!--", i)) {
        const close = nextCommentEnd(i + 2);
        if (blockEnd !== undefined) { i = close >= 0 && close < blockEnd ? close + 3 : blockEnd; continue; }
        if (close >= 0 && close < stop) { i = close + 3; continue; }
      }
      rawStart.lastIndex = i;
      const raw = rawStart.exec(text);
      if (raw) {
        const close = finder(rawFinders, rawEnds, raw[1].toLowerCase())(i + raw[0].length);
        const closeEnd = close >= 0 ? rawEndAfter.get(close) ?? n : n;
        if (blockEnd !== undefined) { i = close >= 0 && close < blockEnd ? closeEnd : blockEnd; continue; }
        if (close >= 0 && close < stop) { i = closeEnd; continue; }
      }
      tagStart.lastIndex = i;
      const start = tagStart.exec(text);
      if (start) {
        // No length cap: a scan only goes on past a "<" inside a quoted value,
        // and scans still running at any point are each in a different quote
        // state (none, " or '), so at most three ever cover a character.
        let end = i + start[0].length;
        let quote = "";
        for (; end < stop; end++) {
          if (quoteMarkers[end]) continue;
          const char = text[end];
          if (quote) { if (char === quote) quote = ""; }
          else if (char === '"' || char === "'") quote = char;
          else if (char === ">" || char === "<") break;
        }
        if (end < stop && text[end] === ">") {
          if (/^(?:audio|source|track)$/i.test(start[1])) removed.fill(1, i, end + 1);
          i = end + 1;
          continue;
        }
      }
    }
    if (text[i] !== "`") { i++; continue; }
    let end = i;
    while (end < n && text[end] === "`" && !protectedChars[end]) end++;
    const close = finder(runFinders, runs, end - i)(end);
    if (close >= 0 && close < nextStop[end]) {
      protectedChars.fill(1, i, close + end - i);
      i = close + end - i;
    } else {
      i = end;
    }
  }
  if (!removed.includes(1)) return text;

  const mask = text.split("").map((char, i) => protectedChars[i] ? "\0" : char).join("");
  let view = mask.split("").map((char, i) => removed[i] ? "\x01" : char).join("");
  // Remove only empty wrappers that actually held removed player markup,
  // however deeply nested: one pass with a stack, not one pass per level.
  // The control markers exist only in this temporary view.
  // eslint-disable-next-line no-control-regex
  const wrapperOpen = /<\s*(p|figure|div|center|span)\b(?:[^<>"'\0\x01]|"[^"\0\x01]*"|'[^'\0\x01]*')*>/iy;
  const wrapperClose = /<\s*\/\s*(p|figure|div|center|span)\s*>/iy;
  const wrappers: { name: string; start: number; held: boolean; empty: boolean }[] = [];
  for (let p = 0; p < n;) {
    if (view[p] === "<") {
      wrapperOpen.lastIndex = p;
      const opened = wrapperOpen.exec(view);
      if (opened) {
        wrappers.push({ name: opened[1].toLowerCase(), start: p, held: false, empty: true });
        p = wrapperOpen.lastIndex;
        continue;
      }
      wrapperClose.lastIndex = p;
      const closed = wrapperClose.exec(view);
      const inner = wrappers[wrappers.length - 1];
      if (closed && inner && inner.name === closed[1].toLowerCase()) {
        wrappers.pop();
        const outer = wrappers[wrappers.length - 1];
        if (inner.empty && inner.held) {
          removed.fill(1, inner.start, wrapperClose.lastIndex);
          if (outer) outer.held = true;
        } else if (outer) {
          outer.empty = false;
        }
        p = wrapperClose.lastIndex;
        continue;
      }
    }
    const inner = wrappers[wrappers.length - 1];
    if (inner) {
      if (view[p] === "\x01") inner.held = true;
      else if (!/\s/.test(view[p])) inner.empty = false;
    }
    p++;
  }
  view = mask.split("").map((char, i) => removed[i] ? "\x01" : char).join("");

  // Collapse only whitespace adjacent to a removal; protected code is opaque.
  let result = "";
  let cursor = 0;
  const whitespace = (char: string) => char === " " || char === "\t" || char === "\r" || char === "\n";
  let scan = 0;
  while (scan < view.length) {
    if (view[scan] !== "\x01") { scan++; continue; }
    const first = scan;
    let last = scan;
    scan++;
    while (scan < view.length && (view[scan] === "\x01" || whitespace(view[scan]))) {
      if (view[scan] === "\x01") last = scan;
      scan++;
    }
    const end = scan;
    const after = view.slice(last + 1, end);
    let start = first;
    // A player that filled a quoted line takes that line's quote markers along.
    if (end === view.length || after.includes("\n")) {
      let back = start;
      while (back > cursor && (view[back - 1] === " " || view[back - 1] === "\t" || quoteMarkers[back - 1])) back--;
      if (back === 0 || view[back - 1] === "\n") start = back;
    }
    while (start > cursor && whitespace(view[start - 1])) start--;
    result += text.slice(cursor, start);
    const before = view.slice(start, first);
    if (start > 0 && end < text.length) {
      if (before.includes("\n") || after.includes("\n")) {
        const newline = (before + after).includes("\r\n") ? "\r\n" : "\n";
        // A code block's own line end just before the gap is already emitted; count it.
        let kept = 0;
        for (let k = result.length - 1; k >= 0 && (result[k] === "\n" || result[k] === "\r"); k--) {
          if (result[k] === "\n") kept++;
        }
        const want = Math.min(2, Math.max(kept + before.split("\n").length - 1, after.split("\n").length - 1));
        result += newline.repeat(Math.max(0, want - kept));
        // The next line keeps its own indentation (a nested list item stays nested).
        if (after.includes("\n")) result += after.slice(after.lastIndexOf("\n") + 1);
      } else {
        result += before || after;
      }
    }
    cursor = end;
  }
  return result + text.slice(cursor);
}
