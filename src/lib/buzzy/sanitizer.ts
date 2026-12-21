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
  // Lines of an HTML block are raw HTML, not Markdown: a backtick or a
  // backslash there is plain text, and a player there is a real player.
  const rawHtml = new Uint8Array(n);
  // An HTML block (a comment, or script/pre/style/textarea, opening a block) is
  // not Markdown: a fence-like line inside it is not a fence. Keyed by the "<"
  // that opens the block; the value is where the block's last line ends.
  const htmlBlockEnds = new Map<number, number>();
  // The Markdown containers open at the current line, outermost first, as in
  // CommonMark: a blockquote, or a list item whose text starts `indent`
  // columns in from where its parent's text starts. `filled` says whether it
  // holds anything yet: a list item can begin with at most one blank line.
  const containers: { quote: boolean; indent: number; filled: boolean }[] = [];
  // Where the blockquotes are in `containers`, in order: a blank line stays in
  // every list item up to the next blockquote, found here in log time instead
  // of item by item (that was quadratic under a deep list).
  const quoteIndexes: number[] = [];
  const closeFrom = (depth: number) => {
    containers.length = depth;
    while (quoteIndexes.length > 0 && quoteIndexes[quoteIndexes.length - 1] >= depth) quoteIndexes.pop();
  };
  const nextQuote = (from: number) => {
    let low = 0;
    let high = quoteIndexes.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (quoteIndexes[middle] < from) low = middle + 1;
      else high = middle;
    }
    return low < quoteIndexes.length ? quoteIndexes[low] : containers.length;
  };
  // The leaf block open in the innermost container.
  let leaf:
    | { kind: "paragraph" }
    | { kind: "fence"; char: string; length: number }
    | { kind: "html"; start: number; end: RegExp | undefined }
    | { kind: "code" }
    | undefined;
  // HTML and CommonMark syntax takes ASCII whitespace only, never "\s": a
  // no-break space or a line separator is text there.
  const fenceAt = /(`{3,}|~{3,})([\s\S]*)/y;
  const htmlAt = /<(?:!--|(script|pre|style|textarea)(?=[ \t>]|$))/iy;
  // CommonMark ends a script/pre/style/textarea block at a literal end tag.
  const rawBlockEnd = /<\/(?:script|pre|style|textarea)>/i;
  // HTML blocks that run to a blank line: a block-level tag (CommonMark type 6),
  // or any other lone complete tag where no paragraph goes on (type 7).
  const blockTagAt = new RegExp("</?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|" +
    "colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|" +
    "head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|" +
    "search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[ \\t>]|/>|$)", "iy");
  // CommonMark's tag grammar: an open tag (a name, then attributes each after
  // spaces, tabs or one line end, each with an optional value, then ">" or
  // "/>") or a closing tag; an unquoted value holds no control character, as
  // in commonmark.js. What only looks like a tag is text. Each part can only
  // be read one way, so a failing match gives back linearly.
  const space = "(?:[ \\t]+(?:\\r?\\n[ \\t]*)?|\\r?\\n[ \\t]*)";
  const optionalSpace = "[ \\t]*(?:\\r?\\n[ \\t]*)?";
  const tagGrammar = "(?:[a-z][a-z0-9-]*(?:" + space + "[a-z_:][a-z0-9_.:-]*(?:" + optionalSpace + "=" + optionalSpace +
    "(?:[^\"'=<>`\\x00-\\x20]+|'[^']*'|\"[^\"]*\"))?)*" + optionalSpace + "\\/?|\\/[a-z][a-z0-9-]*" + optionalSpace + ")>";
  const wholeTag = new RegExp("^<" + tagGrammar + "$", "i");
  const loneTagAt = new RegExp("<(?!\\/?(?:script|style|pre|textarea)(?![a-z0-9-]))" + tagGrammar + "[ \\t]*$", "iy");
  const headingAt = /#{1,6}(?:[ \t]|$)/y;
  const itemAt = /(?:[-+*]|(\d{1,9})[.)])(?=[ \t]|$)/y;
  // The line being read: `pos` indexes it and `col` is the column there (a
  // tab runs to the next multiple of four); the whitespace at `pos` ends at
  // `runEnd`, in column `runCol`.
  let body = "";
  let pos = 0;
  let col = 0;
  let runEnd = 0;
  let runCol = 0;
  const measure = () => {
    runEnd = pos;
    runCol = col;
    while (runEnd < body.length && (body[runEnd] === " " || body[runEnd] === "\t")) {
      runCol += body[runEnd] === "\t" ? 4 - runCol % 4 : 1;
      runEnd++;
    }
  };
  // Moves past the ">" at `runEnd` and one space after it; blockquote markers
  // are container syntax, so a tag or a code span reads straight through them.
  const takeQuoteMarker = (offset: number) => {
    const from = pos;
    pos = runEnd + 1;
    col = runCol + 1;
    if (body[pos] === " " || body[pos] === "\t") {
      col += body[pos] === "\t" ? 4 - col % 4 : 1;
      pos++;
    }
    quoteMarkers.fill(1, offset + from, offset + pos);
    measure();
  };
  let offset = 0;
  // Whether the rest of the line from `at` is a thematic break (1) or only a
  // setext heading underline (2). Worked out once per line, from its end: a
  // regular expression tried after each of many list markers was quadratic.
  let ruleLine = -1;
  let ruleChar = "";
  let ruleFrom = 0;
  let ruleThird = -1;
  let ruleRun = 0;
  const isRule = (at: number) => {
    if (ruleLine !== offset) {
      ruleLine = offset;
      let end = body.length;
      while (end > 0 && (body[end - 1] === " " || body[end - 1] === "\t")) end--;
      ruleChar = end > 0 ? body[end - 1] : "";
      // The last unbroken run of that character, and how far back the line
      // holds only it and whitespace (with the third one from the end).
      ruleRun = end;
      while (ruleRun > 0 && body[ruleRun - 1] === ruleChar) ruleRun--;
      ruleFrom = end;
      ruleThird = -1;
      let count = 0;
      while (ruleFrom > 0 && (body[ruleFrom - 1] === ruleChar || body[ruleFrom - 1] === " " || body[ruleFrom - 1] === "\t")) {
        ruleFrom--;
        if (body[ruleFrom] === ruleChar && ++count === 3) ruleThird = ruleFrom;
      }
    }
    const char = body[at];
    if (char !== ruleChar || at < ruleFrom) return 0;
    if ((char === "-" || char === "*" || char === "_") && at <= ruleThird) return 1;
    return (char === "-" || char === "=") && at >= ruleRun ? 2 : 0;
  };
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    body = line.replace(/\r?\n$/, "");
    pos = 0;
    col = 0;
    measure();
    // Which of the open containers this line stays in.
    let matched = 0;
    for (; matched < containers.length; matched++) {
      if (containers[matched].quote) {
        if (runCol - col > 3 || body[runEnd] !== ">") break;
        takeQuoteMarker(offset);
      } else if (runEnd >= body.length) {
        // A blank line does not end a list item, unless the item is still
        // empty (only the innermost container can be).
        matched = nextQuote(matched);
        if (matched === containers.length && !containers[matched - 1].filled) matched--;
        break;
      } else {
        // A list item goes on while its lines are indented to its text.
        let want = containers[matched].indent;
        if (runCol - col < want) break;
        while (want > 0 && pos < runEnd) {
          const width = body[pos] === "\t" ? 4 - col % 4 : 1;
          pos++;
          col += width;
          want -= width;
        }
      }
    }
    const allMatched = matched === containers.length;
    let codeLine = false;
    let htmlLine = false;
    // Whether this line goes on with the paragraph or HTML block above it.
    let continues = false;
    // A fence, an HTML block or indented code takes in the lines that stay in
    // all its containers; any other line ends it (only a paragraph is lazy).
    if (leaf && leaf.kind !== "paragraph") {
      if (allMatched && leaf.kind === "fence") {
        fenceAt.lastIndex = runEnd;
        const close = runCol - col <= 3 ? fenceAt.exec(body) : null;
        // Only spaces and tabs may follow a closing fence.
        if (close && close[1][0] === leaf.char && close[1].length >= leaf.length && /^[ \t]*$/.test(close[2])) {
          leaf = undefined;
        }
        codeLine = true;
      } else if (allMatched && leaf.kind === "html" && (leaf.end || runEnd < body.length)) {
        if (leaf.end?.test(body.slice(pos))) {
          htmlBlockEnds.set(leaf.start, offset + line.length);
          leaf = undefined;
        }
        htmlLine = continues = true;
      } else if (allMatched && leaf.kind === "code" && (runEnd >= body.length || runCol - col >= 4)) {
        codeLine = true;
      } else {
        if (leaf.kind === "html") htmlBlockEnds.set(leaf.start, offset);
        leaf = undefined;
      }
    }
    if (!codeLine && !htmlLine) {
      const paragraphOpen = leaf?.kind === "paragraph";
      let started = false;
      let lineText = false;
      let opens: typeof leaf;
      // New containers and blocks, read from where the open containers end.
      while (runEnd < body.length) {
        const at = runEnd;
        if (runCol - col >= 4) {
          // Indented code cannot interrupt a paragraph, not even a lazy one.
          if (!paragraphOpen || started) {
            opens = { kind: "code" };
            codeLine = true;
          } else {
            lineText = true;
          }
          break;
        }
        if (body[at] === ">") {
          closeFrom(matched);
          if (matched > 0) containers[matched - 1].filled = true;
          quoteIndexes.push(matched);
          containers.push({ quote: true, indent: 0, filled: false });
          matched++;
          takeQuoteMarker(offset);
          started = true;
          continue;
        }
        // A thematic break, or a setext underline under the paragraph (a lone
        // "-" elsewhere is an empty list item, and "=" is text).
        const rule = isRule(at);
        if (rule === 1 || (rule === 2 && paragraphOpen && allMatched && !started)) break;
        itemAt.lastIndex = at;
        const item = itemAt.exec(body);
        if (item) {
          const markerEnd = itemAt.lastIndex;
          const markerCol = runCol + markerEnd - at;
          let gapEnd = markerEnd;
          let gapCol = markerCol;
          while (gapEnd < body.length && (body[gapEnd] === " " || body[gapEnd] === "\t")) {
            gapCol += body[gapEnd] === "\t" ? 4 - gapCol % 4 : 1;
            gapEnd++;
          }
          const empty = gapEnd >= body.length;
          // Where the line could go on with a paragraph, only a bullet or "1."
          // with text after it starts an item; in a list ("2." after "1.") or
          // past a blockquote's end, any number does.
          if (!(paragraphOpen && allMatched && !started) ||
              (!empty && (item[1] === undefined || Number(item[1]) === 1))) {
            const gap = gapCol - markerCol;
            const padding = empty || gap > 4 ? 1 : gap;
            closeFrom(matched);
            if (matched > 0) containers[matched - 1].filled = true;
            containers.push({ quote: false, indent: markerCol - col + padding, filled: false });
            matched++;
            if (empty || gap <= 4) {
              pos = gapEnd;
              col = gapCol;
            } else {
              // Five or more spaces: the text is indented code one space in.
              pos = markerEnd + 1;
              col = markerCol + (body[markerEnd] === "\t" ? 4 - markerCol % 4 : 1);
            }
            measure();
            started = true;
            continue;
          }
        }
        fenceAt.lastIndex = at;
        const fence = fenceAt.exec(body);
        if (fence && !(fence[1][0] === "`" && fence[2].includes("`"))) {
          opens = { kind: "fence", char: fence[1][0], length: fence[1].length };
          codeLine = true;
          break;
        }
        htmlAt.lastIndex = at;
        const html = htmlAt.exec(body);
        if (html) {
          const end = html[1] ? rawBlockEnd : /-->/;
          if (end.test(body.slice(at))) htmlBlockEnds.set(offset + at, offset + line.length);
          else opens = { kind: "html", start: offset + at, end };
          htmlLine = true;
          break;
        }
        blockTagAt.lastIndex = at;
        loneTagAt.lastIndex = at;
        if (blockTagAt.test(body) || ((!paragraphOpen || started) && loneTagAt.test(body))) {
          opens = { kind: "html", start: offset + at, end: undefined };
          htmlLine = true;
          break;
        }
        headingAt.lastIndex = at;
        lineText = !headingAt.test(body);
        break;
      }
      if (lineText && paragraphOpen && !started) {
        // The paragraph goes on (lazily, when the line left some containers).
        continues = true;
      } else {
        // Anything else closes the containers the line left, and the paragraph.
        closeFrom(matched);
        leaf = lineText ? { kind: "paragraph" } : opens;
      }
      // Whatever the line holds past its markers fills the innermost container.
      if (runEnd < body.length && containers.length > 0) containers[containers.length - 1].filled = true;
    }
    // Code spans, tags and inline comments end with their paragraph.
    if (offset > 0 && !continues) paragraphEnds[offset - 1] = 1;
    if (codeLine) protectedChars.fill(1, offset, offset + line.length);
    if (htmlLine) rawHtml.fill(1, offset, offset + line.length);
    offset += line.length;
  }
  if (leaf?.kind === "html") htmlBlockEnds.set(leaf.start, n);

  // Where the paragraph around any position stops, in constant time.
  const nextStop = new Int32Array(n + 1);
  nextStop[n] = n;
  for (let p = n - 1; p >= 0; p--) nextStop[p] = protectedChars[p] || paragraphEnds[p] ? p : nextStop[p + 1];
  // Where the tag starting at each "<" ends (its ">"), or -1. Read as the
  // browser reads a tag: a quote opens a value only right after "=" (an
  // apostrophe in an unquoted value is just a letter), and outside a quoted
  // value a "<" means it was no tag; a tag never runs past its paragraph or
  // into kept code, and reads straight through blockquote markers. Every tag
  // being read is carried along in one pass: tags in the same state at the
  // same place read on alike from there, so they travel together as one
  // list, and a character costs at most five steps however many tags overlap.
  // States: 0 names, 1 after "=", 2 an unquoted value, 3 and 4 a value in
  // double or single quotes.
  const tagEnd = new Int32Array(n).fill(-1);
  const tagName = /<\/?[a-z][a-z0-9-]*(?=[\t\n\f\r />])/iy;
  const nodeStart: number[] = [];
  const nodeNext: number[] = [];
  let heads = [-1, -1, -1, -1, -1];
  let tails = [-1, -1, -1, -1, -1];
  let nextHeads = [-1, -1, -1, -1, -1];
  let nextTails = [-1, -1, -1, -1, -1];
  const settle = (node: number, end: number) => {
    for (; node >= 0; node = nodeNext[node]) tagEnd[nodeStart[node]] = end;
  };
  let reading = false;
  let nameEnd = -1;
  let nameStart = -1;
  for (let p = 0; p < n;) {
    if (p === nameEnd) {
      // A tag's name ends here: it starts reading in state 0.
      const node = nodeStart.push(nameStart) - 1;
      nodeNext.push(-1);
      if (heads[0] < 0) heads[0] = node;
      else nodeNext[tails[0]] = node;
      tails[0] = node;
      reading = true;
      nameEnd = -1;
    }
    if (!reading && nameEnd < 0) {
      // Nothing is being read: go straight to the next "<".
      const next = text.indexOf("<", p);
      if (next < 0) break;
      p = next;
    }
    const char = text[p];
    if (char === "<") {
      tagName.lastIndex = p;
      if (tagName.test(text)) {
        nameStart = p;
        nameEnd = tagName.lastIndex;
      }
    }
    if (!reading || quoteMarkers[p]) { p++; continue; }
    const stops = protectedChars[p] === 1 || paragraphEnds[p] === 1;
    const space = char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f";
    reading = false;
    for (let state = 0; state < 5; state++) nextHeads[state] = nextTails[state] = -1;
    for (let state = 0; state < 5; state++) {
      const head = heads[state];
      if (head < 0) continue;
      // The next state, or 5 for the end of the tag, or 6 for no tag.
      let to: number;
      if (stops) to = 6;
      else if (state === 3) to = char === '"' ? 0 : 3;
      else if (state === 4) to = char === "'" ? 0 : 4;
      else if (char === ">") to = 5;
      else if (char === "<") to = 6;
      else if (state === 0) to = char === "=" ? 1 : 0;
      else if (state === 1) to = space ? 1 : char === '"' ? 3 : char === "'" ? 4 : 2;
      else to = space ? 0 : 2;
      if (to === 5) settle(head, p);
      else if (to === 6) settle(head, -1);
      else {
        if (nextHeads[to] < 0) nextHeads[to] = head;
        else nodeNext[nextTails[to]] = head;
        nextTails[to] = tails[state];
        reading = true;
      }
    }
    [heads, nextHeads] = [nextHeads, heads];
    [tails, nextTails] = [nextTails, tails];
    p++;
  }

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
    if (text[p] !== "`" || protectedChars[p] || rawHtml[p]) { p++; continue; }
    const start = p;
    while (p < n && text[p] === "`" && !protectedChars[p] && !rawHtml[p]) p++;
    byKey(runs, p - start, start);
  }
  const runFinders = new Map<number, (from: number) => number>();
  const nextCommentEnd = firstAtOrAfter([...text.matchAll(/-->/g)].map(m => m.index));
  const rawEnds = new Map<string, number[]>();
  const rawEndAfter = new Map<number, number>();
  for (const m of text.matchAll(/<\/(script|style|textarea)[\t\n\f\r ]*>/gi)) {
    byKey(rawEnds, m[1].toLowerCase(), m.index);
    rawEndAfter.set(m.index, m.index + m[0].length);
  }
  const rawFinders = new Map<string, (from: number) => number>();

  const removed = new Uint8Array(n);
  const rawStart = /<(script|style|textarea)(?=[\t\n\f\r />])/iy;
  const tagStart = /<\/?([a-z][a-z0-9-]*)(?=[\t\n\f\r />])/iy;
  // Whether a delimited candidate is a tag by CommonMark's grammar, read
  // through the blockquote markers inside it (they are container syntax).
  const isTag = (from: number, to: number) => {
    let candidate = "";
    for (let k = from; k < to;) {
      const run = k;
      while (k < to && !quoteMarkers[k]) k++;
      candidate += text.slice(run, k);
      while (k < to && quoteMarkers[k]) k++;
    }
    return wholeTag.test(candidate);
  };
  // The wrapper tags read here, in order, for the wrapper cleanup below.
  const wrapperTags: { start: number; end: number; name: string; close: boolean }[] = [];
  // What this pass reads as literal text (an escaped character, an HTML comment,
  // script/style/textarea content) is kept whole, and the wrapper cleanup
  // below must not read a tag inside it either.
  const keep = (from: number, to: number) => {
    protectedChars.fill(1, from, to);
    return to;
  };
  // Left to right, as CommonMark reads inline text: a tag binds before a
  // backtick in its quoted value, and a code span before a "<" inside it.
  // Code spans, tags and inline comments end with their paragraph; escapes
  // count only outside a code span.
  for (let i = 0; i < n;) {
    if (protectedChars[i]) { i++; continue; }
    if (text[i] === "\\" && !rawHtml[i] && i + 1 < n && /[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/.test(text[i + 1])) {
      i = keep(i, i + 2);
      continue;
    }
    if (text[i] === "<") {
      const stop = nextStop[i];
      // An HTML block runs to its end marker or its last line, blank lines
      // included; a comment or raw text inside a paragraph must end there.
      const blockEnd = htmlBlockEnds.get(i);
      if (text.startsWith("<!--", i)) {
        const close = nextCommentEnd(i + 2);
        if (blockEnd !== undefined) { i = keep(i, close >= 0 && close < blockEnd ? close + 3 : blockEnd); continue; }
        if (close >= 0 && close < stop) { i = keep(i, close + 3); continue; }
      }
      rawStart.lastIndex = i;
      const raw = rawStart.exec(text);
      // Raw text opens with a whole tag: by CommonMark's grammar in Markdown,
      // any the browser reads in an HTML block (or a script block's start).
      const openEnd = raw ? tagEnd[i] : -1;
      if (raw && (blockEnd !== undefined || (openEnd >= 0 && (rawHtml[i] === 1 || isTag(i, openEnd + 1))))) {
        const close = finder(rawFinders, rawEnds, raw[1].toLowerCase())(openEnd >= 0 ? openEnd + 1 : i + raw[0].length);
        const closeEnd = close >= 0 ? rawEndAfter.get(close) ?? n : n;
        if (blockEnd !== undefined) { i = keep(i, close >= 0 && close < blockEnd ? closeEnd : blockEnd); continue; }
        if (close >= 0 && close < stop) { i = keep(i, closeEnd); continue; }
      }
      tagStart.lastIndex = i;
      const start = tagStart.exec(text);
      // A tag by the grammar ends where the browser's reading ends it, so
      // the pass above delimits it; the grammar then decides.
      const end = start ? tagEnd[i] : -1;
      if (start && end >= 0) {
        const name = start[1].toLowerCase();
        const player = name === "audio" || name === "source" || name === "track";
        const wrapper = /^(?:p|figure|div|center|span)$/.test(name);
        // In an HTML block the browser reads tags, and it forgives what
        // CommonMark's grammar does not. Elsewhere, text that only looks like
        // a player or wrapper tag (say, with an unquoted address holding "=")
        // is still the model's markup, so it counts too, but only when nothing
        // inside it could start code or other markup.
        let counts = rawHtml[i] === 1 || isTag(i, end + 1);
        if (!counts && (player || wrapper)) {
          counts = true;
          for (let k = i + 1; counts && k < end; k++) counts = text[k] !== "`" && text[k] !== "<";
        }
        if (counts) {
          if (player) removed.fill(1, i, end + 1);
          else if (wrapper) wrapperTags.push({ start: i, end: end + 1, name, close: text[i + 1] === "/" });
          i = end + 1;
          continue;
        }
      }
    }
    if (text[i] !== "`" || rawHtml[i]) { i++; continue; }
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

  // Remove only empty wrappers that actually held removed player markup,
  // however deeply nested: one pass with a stack over the wrapper tags read
  // above (so never one inside kept text), and each wrapper removes only its
  // own two tags (what it held is gone already). Blockquote markers are
  // container syntax, not content.
  const wrappers: { name: string; start: number; end: number; held: boolean; empty: boolean }[] = [];
  for (let p = 0, next = 0; p < n;) {
    const tag = wrapperTags[next];
    const inner = wrappers[wrappers.length - 1];
    if (tag?.start === p) {
      next++;
      if (!tag.close) {
        wrappers.push({ name: tag.name, start: tag.start, end: tag.end, held: false, empty: true });
      } else if (inner?.name === tag.name) {
        wrappers.pop();
        const outer = wrappers[wrappers.length - 1];
        if (inner.empty && inner.held) {
          removed.fill(1, inner.start, inner.end);
          removed.fill(1, tag.start, tag.end);
          if (outer) outer.held = true;
        } else if (outer) {
          outer.empty = false;
        }
      } else if (inner) {
        inner.empty = false;
      }
      p = tag.end;
      continue;
    }
    if (inner) {
      if (removed[p]) inner.held = true;
      else if (protectedChars[p] || (!quoteMarkers[p] && !/\s/.test(text[p]))) inner.empty = false;
    }
    p++;
  }

  // A temporary view: "\0" marks kept text and "\x01" removed markup. A reply's
  // own "\0" or "\x01" shows as "\x02", so it can never pass for a marker.
  const view = text.split("").map((char, i) =>
    removed[i] ? "\x01" : protectedChars[i] ? "\0" : char === "\0" || char === "\x01" ? "\x02" : char).join("");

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
    // Line ends go back only between kept text, never ahead of the first.
    if (result.length > 0 && end < text.length) {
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
