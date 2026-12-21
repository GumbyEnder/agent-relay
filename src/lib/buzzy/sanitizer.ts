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
  const once = stripAudioPass(text);
  // An HTML block that lost its opening line is Markdown now, which can read
  // its other lines differently (a player that a comment only the browser
  // reads hid is a player then): that result is read once more.
  return once.reread ? stripAudioPass(once.text).text : once.text;
}

function stripAudioPass(text: string): { text: string; reread: boolean } {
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
  // Every line of a paragraph, and of an HTML block a tag opens (CommonMark
  // types 6 and 7, which run to a blank line), in order: where the text it
  // goes on with starts (its paragraph's, its block's, or for a block's first
  // line the paragraph it breaks off), where the line starts, where its
  // containers' prefix ends, where list or quote markers it opens start (at
  // its text when none), where its own text starts and ends, whether that
  // text is indented four columns or more past its containers, whether the
  // line is in all of them, and where its HTML block starts (-1 for a
  // paragraph). See the cleanup of what a removal leaves, below.
  const lines: { paragraph: number; lineStart: number; prefixEnd: number; markersFrom: number; textStart: number;
    lineEnd: number; deep: boolean; allMatched: boolean; block: number }[] = [];
  // Those HTML blocks, by start: whether a lone tag (type 7) opened it.
  const tagBlocks = new Map<number, boolean>();
  // Setext heading underlines: where the heading's text starts, and the underline.
  const underlines: { paragraph: number; start: number; end: number }[] = [];
  // List items: where the marker starts and ends, where its line ends, and
  // the item. One that holds nothing past its first line loses its marker to
  // a player that fills that line, as a quoted line loses its quote markers;
  // one that holds more keeps it (see the cleanup below).
  const items: { markerStart: number; markerEnd: number; lineEnd: number; container: { more: boolean } }[] = [];
  const listMarkers = new Uint8Array(n);
  // By where a line starts: whether it broke off a paragraph (a block opened
  // on it while a paragraph was open), and whether its text is a run of "-"
  // or "=" (a setext underline under a paragraph just above it).
  const interrupts = new Uint8Array(n + 1);
  const underlineLike = new Uint8Array(n + 1);
  let paragraphStart = 0;
  // The Markdown containers open at the current line, outermost first, as in
  // CommonMark: a blockquote, or a list item whose text starts `indent`
  // columns in from where its parent's text starts. `filled` says whether it
  // holds anything yet: a list item can begin with at most one blank line.
  // `more` says whether a line after its first one holds anything in it.
  const containers: { quote: boolean; indent: number; filled: boolean; more: boolean }[] = [];
  // Where the blockquotes are in `containers`, in order: a blank line stays in
  // every list item up to the next blockquote, found here in log time instead
  // of item by item (that was quadratic under a deep list).
  const quoteIndexes: number[] = [];
  const closeFrom = (depth: number) => {
    for (let k = containers.length - 1; k > 0 && k >= depth; k--) if (containers[k].more) containers[k - 1].more = true;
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
  // be read one way, so a failing match gives back linearly. Here it checks a
  // lone tag line; inside paragraphs the tag reader below reads the same
  // grammar.
  const space = "(?:[ \\t]+(?:\\r?\\n[ \\t]*)?|\\r?\\n[ \\t]*)";
  const optionalSpace = "[ \\t]*(?:\\r?\\n[ \\t]*)?";
  const tagGrammar = "(?:[a-z][a-z0-9-]*(?:" + space + "[a-z_:][a-z0-9_.:-]*(?:" + optionalSpace + "=" + optionalSpace +
    "(?:[^\"'=<>`\\x00-\\x20]+|'[^']*'|\"[^\"]*\"))?)*" + optionalSpace + "\\/?|\\/[a-z][a-z0-9-]*" + optionalSpace + ")>";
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
  // Whether a line's text would open a block other than a paragraph, by the
  // checks the line loop below makes: where it would interrupt a paragraph
  // (`interrupting`; lazily, out of some containers, when not `allMatched`)
  // or where it would start one. Used after that loop, on the text a line
  // keeps; `key` tells lines apart for `isRule`.
  const opensBlock = (line: string, key: number, interrupting: boolean, allMatched: boolean) => {
    body = line;
    offset = key;
    const rule = isRule(0);
    if (line[0] === ">" || rule === 1 || (interrupting && allMatched && rule === 2)) return true;
    itemAt.lastIndex = 0;
    const item = itemAt.exec(line);
    if (item) {
      let gapEnd = itemAt.lastIndex;
      while (gapEnd < line.length && (line[gapEnd] === " " || line[gapEnd] === "\t")) gapEnd++;
      if (!interrupting || !allMatched || (gapEnd < line.length && (item[1] === undefined || Number(item[1]) === 1))) {
        return true;
      }
    }
    fenceAt.lastIndex = 0;
    const fence = fenceAt.exec(line);
    if (fence && !(fence[1][0] === "`" && fence[2].includes("`"))) return true;
    htmlAt.lastIndex = 0;
    blockTagAt.lastIndex = 0;
    loneTagAt.lastIndex = 0;
    headingAt.lastIndex = 0;
    return htmlAt.test(line) || blockTagAt.test(line) || (!interrupting && loneTagAt.test(line)) || headingAt.test(line);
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
    if (matched > 0 && runEnd < body.length) containers[matched - 1].more = true;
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
        if (!leaf.end) {
          lines.push({ paragraph: leaf.start, lineStart: offset, prefixEnd: offset + pos, markersFrom: offset + runEnd,
            textStart: offset + runEnd, lineEnd: offset + body.length, deep: runCol - col >= 4, allMatched: true,
            block: leaf.start });
        }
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
      const markersFrom = offset + runEnd;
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
          containers.push({ quote: true, indent: 0, filled: false, more: false });
          matched++;
          takeQuoteMarker(offset);
          started = true;
          continue;
        }
        // A thematic break, or a setext underline under the paragraph (a lone
        // "-" elsewhere is an empty list item, and "=" is text).
        const rule = isRule(at);
        const dashes = rule !== 0 && /^(?:=+|-+)[ \t]*$/.test(body.slice(at));
        if (dashes) underlineLike[offset] = 1;
        if (rule === 1 || (rule === 2 && paragraphOpen && allMatched && !started)) {
          if (dashes && paragraphOpen && allMatched && !started) {
            underlines.push({ paragraph: paragraphStart, start: offset + at, end: offset + body.length });
          }
          break;
        }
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
            const container = { quote: false, indent: markerCol - col + padding, filled: false, more: false };
            containers.push(container);
            items.push({ markerStart: offset + at, markerEnd: offset + markerEnd, lineEnd: offset + body.length, container });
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
        const typeSix = blockTagAt.test(body);
        if (typeSix || ((!paragraphOpen || started) && loneTagAt.test(body))) {
          opens = { kind: "html", start: offset + at, end: undefined };
          tagBlocks.set(offset + at, !typeSix);
          lines.push({ paragraph: paragraphOpen && !started ? paragraphStart : offset + at, lineStart: offset,
            prefixEnd: offset + pos, markersFrom, textStart: offset + at, lineEnd: offset + body.length, deep: false,
            allMatched, block: offset + at });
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
        if (containers.length > 0) containers[containers.length - 1].more = true;
        lines.push({ paragraph: paragraphStart, lineStart: offset, prefixEnd: offset + pos, markersFrom,
          textStart: offset + runEnd, lineEnd: offset + body.length, deep: runCol - col >= 4, allMatched, block: -1 });
      } else {
        // Anything else closes the containers the line left, and the paragraph.
        if (paragraphOpen && runEnd < body.length) interrupts[offset] = 1;
        closeFrom(matched);
        leaf = lineText ? { kind: "paragraph" } : opens;
        if (lineText) {
          paragraphStart = offset + runEnd;
          lines.push({ paragraph: paragraphStart, lineStart: offset, prefixEnd: offset + pos, markersFrom,
            textStart: offset + runEnd, lineEnd: offset + body.length, deep: false, allMatched: true, block: -1 });
        }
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
  closeFrom(0);
  for (const item of items) if (!item.container.more) listMarkers.fill(1, item.markerStart, item.markerEnd);

  // Where the paragraph around any position stops, in constant time.
  const nextStop = new Int32Array(n + 1);
  nextStop[n] = n;
  for (let p = n - 1; p >= 0; p--) nextStop[p] = protectedChars[p] || paragraphEnds[p] ? p : nextStop[p + 1];
  // Every tag is read two ways: as the browser reads it (where it ends) and
  // by CommonMark's tag grammar (whether it is one). Each reader carries all
  // the tags being read along at once: tags in the same state at the same
  // place read on alike from there, so they travel together as one list,
  // settled when the list ends, and a character costs at most one step per
  // state however many tags overlap (read one by one, overlapping tags were
  // quadratic). A tag starts at "<" or "</" and a letter; it never runs past
  // its paragraph or into kept code, and reads straight through blockquote
  // markers. Each reader gives, for every "<", where the tag ends (its ">"),
  // or -1 when it is no tag, and where its reading stopped (the end of the
  // reply when it never did).
  const END = -1;
  const FAIL = -2;
  const tagOpen = /<\/?[a-z]/iy;
  const readTags = (states: number, first: (close: boolean) => number, step: (state: number, p: number) => number) => {
    const ends = new Int32Array(n).fill(-1);
    const reach = new Int32Array(n).fill(n);
    const nodeStart: number[] = [];
    const nodeNext: number[] = [];
    let heads = new Int32Array(states).fill(-1);
    let tails = new Int32Array(states);
    let nextHeads = new Int32Array(states);
    let nextTails = new Int32Array(states);
    const settle = (node: number, end: number, at: number) => {
      for (; node >= 0; node = nodeNext[node]) {
        ends[nodeStart[node]] = end;
        reach[nodeStart[node]] = at;
      }
    };
    let reading = false;
    let start = -1;
    let startAt = -1;
    let startState = 0;
    for (let p = 0; p < n;) {
      if (p === startAt) {
        // Past the tag's first letter: it reads on with the others.
        const node = nodeStart.push(start) - 1;
        nodeNext.push(-1);
        if (heads[startState] < 0) heads[startState] = node;
        else nodeNext[tails[startState]] = node;
        tails[startState] = node;
        reading = true;
        startAt = -1;
      }
      if (!reading && startAt < 0) {
        // Nothing is being read: go straight to the next "<".
        const next = text.indexOf("<", p);
        if (next < 0) break;
        p = next;
      }
      if (text[p] === "<") {
        tagOpen.lastIndex = p;
        if (tagOpen.test(text)) {
          start = p;
          startAt = tagOpen.lastIndex;
          startState = first(text[p + 1] === "/");
        }
      }
      if (!reading || quoteMarkers[p]) { p++; continue; }
      const stops = protectedChars[p] === 1 || paragraphEnds[p] === 1;
      reading = false;
      nextHeads.fill(-1);
      for (let state = 0; state < states; state++) {
        const head = heads[state];
        if (head < 0) continue;
        const to = stops ? FAIL : step(state, p);
        if (to === END) settle(head, p, p);
        else if (to === FAIL) settle(head, -1, p);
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
    return { ends, reach };
  };
  // The browser's tag states, as far as they decide where a tag ends: 0 the
  // name, 1 before an attribute name (also after a quoted value or a "/"),
  // 2 an attribute name or after one, 3 before a value, 4 and 5 a value in
  // double or single quotes, 6 an unquoted value. A quote opens a value only
  // after an attribute name and "=" (a "=" before any name starts a name, and
  // an apostrophe in an unquoted value is just a letter); tab, line feed, form
  // feed, carriage return and space are whitespace. Outside a quoted value a
  // "<" means it was no tag.
  const { ends: tagEnd, reach: tagReach } = readTags(7, () => 0, (state, p) => {
    const char = text[p];
    if (state === 4) return char === '"' ? 1 : 4;
    if (state === 5) return char === "'" ? 1 : 5;
    if (char === ">") return END;
    if (char === "<") return FAIL;
    const space = char === " " || char === "\t" || char === "\n" || char === "\r" || char === "\f";
    if (state === 3) return space ? 3 : char === '"' ? 4 : char === "'" ? 5 : 6;
    if (state === 6) return space ? 1 : 6;
    if (space) return state === 2 ? 2 : 1;
    if (char === "/") return 1;
    if (state === 0) return 0;
    return state === 2 && char === "=" ? 3 : 2;
  });
  // CommonMark's tag grammar (the one `tagGrammar` spells out), read the same
  // way: 0 an open tag's name, 1 a closing tag's name, 2 after a name or a
  // value, 3 and 4 spaces after that, 5 an attribute name, 6 and 7 spaces
  // after it, 8 and 9 after "=" and spaces, 10 an unquoted value, 11 and 12 a
  // value in double or single quotes, 13 after "/", 14 and 15 spaces in a
  // closing tag. In each pair of space states the second has seen a line end,
  // and a run of spaces may hold only one; a carriage return counts only as
  // part of "\r\n".
  const { ends: grammarEnd, reach: grammarReach } = readTags(16, close => close ? 1 : 0, (state, p) => {
    const char = text[p];
    if (state === 11) return char === '"' ? 2 : 11;
    if (state === 12) return char === "'" ? 2 : 12;
    if (char === "\r") return text[p + 1] === "\n" ? state : FAIL;
    const code = text.charCodeAt(p);
    const letter = (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
    const digit = code >= 48 && code <= 57;
    if (state < 2) {
      if (letter || digit || char === "-") return state;
      state = state === 0 ? 2 : 14;
    }
    if (char === "\n") {
      return state === 2 || state === 3 || state === 10 ? 4 : state === 5 || state === 6 ? 7 :
        state === 8 ? 9 : state === 14 ? 15 : FAIL;
    }
    if (char === " " || char === "\t") return state === 2 || state === 10 ? 3 : state === 5 ? 6 : state === 13 ? FAIL : state;
    if (char === ">") return state === 8 || state === 9 ? FAIL : END;
    if (state >= 13) return FAIL;
    const unquoted = code > 32 && char !== '"' && char !== "'" && char !== "=" && char !== "<" && char !== "`";
    if (state === 8 || state === 9) return char === '"' ? 11 : char === "'" ? 12 : unquoted ? 10 : FAIL;
    if (state === 10) return unquoted ? 10 : FAIL;
    if (char === "/") return 13;
    if (state === 5) {
      return letter || digit || char === "_" || char === "." || char === ":" || char === "-" ? 5 : char === "=" ? 8 : FAIL;
    }
    if (char === "=") return state === 6 || state === 7 ? 8 : FAIL;
    // An attribute starts only after spaces.
    return state !== 2 && (letter || char === "_" || char === ":") ? 5 : FAIL;
  });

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
  const nextBangCommentEnd = firstAtOrAfter([...text.matchAll(/--!>/g)].map(m => m.index));
  // CommonMark's other raw HTML: a processing instruction ends at "?>", a
  // declaration at its first ">" (not a blockquote marker), CDATA at "]]>".
  const nextInstructionEnd = firstAtOrAfter([...text.matchAll(/\?>/g)].map(m => m.index));
  const nextCdataEnd = firstAtOrAfter([...text.matchAll(/]]>/g)].map(m => m.index));
  const closers: number[] = [];
  for (let p = text.indexOf(">"); p >= 0; p = text.indexOf(">", p + 1)) if (!quoteMarkers[p]) closers.push(p);
  const nextCloser = firstAtOrAfter(closers);
  // An end tag ends raw text when only ASCII whitespace or "/" comes between
  // its name and the ">" where the browser ends it, which is inside its
  // paragraph or HTML block: a blockquote marker of a line it runs over is
  // container syntax, never that ">". An end tag with attributes is not
  // recognised.
  const rawEnds = new Map<string, number[]>();
  const rawEndAfter = new Map<number, number>();
  for (const m of text.matchAll(/<\/(script|style|textarea)(?=[\t\n\f\r />])/gi)) {
    const end = tagEnd[m.index];
    let p = m.index + m[0].length;
    while (p < end && (quoteMarkers[p] || text[p] === "/" || " \t\n\f\r".includes(text[p]))) p++;
    if (end < 0 || p < end) continue;
    byKey(rawEnds, m[1].toLowerCase(), m.index);
    rawEndAfter.set(m.index, end + 1);
  }
  const rawFinders = new Map<string, (from: number) => number>();

  const removed = new Uint8Array(n);
  const rawStart = /<(script|style|textarea)(?=[\t\n\f\r />])/iy;
  // Players and wrappers by name, where the browser ends a name.
  const namedTag = /<\/?(audio|source|track|p|figure|div|center|span)(?=[\t\n\f\r />])/iy;
  // The wrapper tags read here, in order, for the wrapper cleanup below.
  const wrapperTags: { start: number; end: number; name: string; close: boolean }[] = [];
  // What this pass reads as literal text (an escaped character, an HTML comment,
  // script/style/textarea content) is kept whole, and the wrapper cleanup
  // below must not read a tag inside it either.
  const keep = (from: number, to: number) => {
    protectedChars.fill(1, from, to);
    return to;
  };
  // Where this pass reads a "<" as text (no tag, comment or other markup).
  const textLts: number[] = [];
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
        // CommonMark ends a comment at "-->" ("<!-->" and "<!--->" included).
        // In an HTML block the browser reads it, and it also ends one at
        // "--!>", though not at the "--!>" of "<!--!>" or "<!---!>".
        const dash = nextCommentEnd(i + 2);
        let close = dash >= 0 ? dash + 3 : -1;
        if (rawHtml[i] === 1) {
          const bang = nextBangCommentEnd(i + 4);
          if (bang >= 0 && (close < 0 || bang + 4 < close)) close = bang + 4;
        }
        if (blockEnd !== undefined) { i = keep(i, close >= 0 && close <= blockEnd ? close : blockEnd); continue; }
        if (close >= 0 && close <= stop) { i = keep(i, close); continue; }
        // In an HTML block an unclosed comment runs on to the block's end.
        if (rawHtml[i] === 1) { i = keep(i, stop); continue; }
      }
      // CommonMark's other raw HTML in Markdown (a processing instruction, a
      // declaration, a CDATA section) is kept whole like a comment: nothing
      // in it is a tag. In an HTML block the browser reads any other "<?",
      // "<!" or "</" that starts no tag as a comment up to its first ">" (to
      // the block's end when there is none).
      const second = text[i + 1];
      let otherEnd = -1;
      if (rawHtml[i] === 1) {
        if (second === "?" || (second === "!" && !text.startsWith("<!--", i)) ||
            (second === "/" && i + 2 < n && !/[a-z>]/i.test(text[i + 2]))) {
          const closer = nextCloser(i + 2);
          const limit = blockEnd ?? stop;
          otherEnd = closer >= 0 && closer < limit ? closer + 1 : limit;
        }
      } else if (second === "?") {
        const close = nextInstructionEnd(i + 2);
        if (close >= 0 && close + 1 < stop) otherEnd = close + 2;
      } else if (second === "!" && /[a-z]/i.test(text[i + 2] ?? "")) {
        const closer = nextCloser(i + 2);
        if (closer >= 0 && closer < stop) otherEnd = closer + 1;
      } else if (text.startsWith("<![CDATA[", i)) {
        const close = nextCdataEnd(i + 9);
        if (close >= 0 && close + 2 < stop) otherEnd = close + 3;
      }
      if (otherEnd >= 0) { i = keep(i, otherEnd); continue; }
      rawStart.lastIndex = i;
      const raw = rawStart.exec(text);
      // Raw text opens with a whole tag: by CommonMark's grammar in Markdown,
      // any the browser reads in an HTML block (or a script block's start).
      const openEnd = raw ? tagEnd[i] : -1;
      if (raw && (blockEnd !== undefined || (openEnd >= 0 && (rawHtml[i] === 1 || grammarEnd[i] === openEnd)))) {
        const close = finder(rawFinders, rawEnds, raw[1].toLowerCase())(openEnd >= 0 ? openEnd + 1 : i + raw[0].length);
        const closeEnd = close >= 0 ? rawEndAfter.get(close) ?? n : n;
        if (blockEnd !== undefined) { i = keep(i, close >= 0 && closeEnd <= blockEnd ? closeEnd : blockEnd); continue; }
        if (close >= 0 && closeEnd <= stop) { i = keep(i, closeEnd); continue; }
        // In an HTML block unclosed raw text runs on to the block's end.
        if (rawHtml[i] === 1) { i = keep(i, stop); continue; }
      }
      // A tag by the grammar ends where the browser's reading ends it, so
      // the browser's reading delimits a tag; the grammar then decides.
      const end = tagEnd[i];
      if (end >= 0) {
        namedTag.lastIndex = i;
        const name = namedTag.exec(text)?.[1].toLowerCase() ?? "";
        const player = name === "audio" || name === "source" || name === "track";
        const wrapper = name !== "" && !player;
        // In an HTML block the browser reads tags, and it forgives what
        // CommonMark's grammar does not. Elsewhere, text that only looks like
        // a player or wrapper tag (say, with an unquoted address holding "=")
        // is still the model's markup, so it counts too, but only when nothing
        // inside it could start code or other markup.
        let counts = rawHtml[i] === 1 || grammarEnd[i] === end;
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
      textLts.push(i);
      i++;
      continue;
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
  if (!removed.includes(1)) return { text, reread: false };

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

  // What a removal leaves must read as it did beside the player, by the same
  // CommonMark and browser rules. Where it would not, a zero-width space goes
  // in (U+200B: no width and no line break, and not whitespace to CommonMark),
  // or a blank line:
  // - after a "<" read as text when a removal follows that its reading
  //   reaches: a tag the browser or the grammar was still reading there (one
  //   that could still be a player or a wrapper, for the browser's reading in
  //   Markdown), a comment, processing instruction or CDATA whose closer the
  //   removal could form, or any "<" right before a removal; else that "<"
  //   could open a tag or a comment with what the removal brings to it
  //   ("<<audio></audio>audio src=x>" would leave a player);
  // - between two backticks that a removal brings together in Markdown (the
  //   runs would merge and pair as other code), and between an unfinished
  //   entity and the rest of it;
  // - before a line's first character, when that line would now open a block
  //   (a heading, a list item, a blockquote, a fence, a thematic break, a
  //   setext underline or an HTML block) where it went on with a paragraph or
  //   started one, or where it was a line of an HTML block whose opening tag
  //   the removal took (that block's lines are Markdown now), or when the
  //   list markers it opens and its text would now make a thematic break;
  // - a line that held only removed markup and broke off a paragraph (a list
  //   item, a blockquote line, an HTML block) leaves a blank line when the
  //   next line would otherwise go on with that paragraph or underline it.
  // A line indented four columns or more past its containers goes on with a
  // paragraph after kept text whatever it holds; to start one it loses that
  // indentation (it would be code). A setext heading whose text is all
  // removed loses its underline too.
  const ZWSP = "\u200b";
  // Where a zero-width space goes: before or after the character there.
  const BEFORE = 1;
  const AFTER = 2;
  const marks = new Uint8Array(n);
  const keptCount = () => {
    const counts = new Int32Array(n + 1);
    for (let p = 0; p < n; p++) {
      const char = text[p];
      const kept = !removed[p] && !quoteMarkers[p] && char !== " " && char !== "\t" && char !== "\r" && char !== "\n";
      counts[p + 1] = counts[p] + (kept ? 1 : 0);
    }
    return counts;
  };
  let keptBefore = keptCount();
  let underlineGone = false;
  for (const underline of underlines) {
    if (keptBefore[underline.start] === keptBefore[underline.paragraph]) {
      removed.fill(1, underline.start, underline.end);
      underlineGone = true;
    }
  }
  if (underlineGone) keptBefore = keptCount();
  // A line's first kept character (not removed, not a space or tab), or -1.
  const firstKept = (from: number, to: number) => {
    while (from < to && (removed[from] || text[from] === " " || text[from] === "\t" || text[from] === "\r")) from++;
    return from < to ? from : -1;
  };
  // What a line keeps from `from` on, with the zero-width spaces decided so far.
  const keptText = (from: number, to: number) => {
    let out = "";
    for (let p = from; p < to; p++) if (!removed[p]) out += text[p] + (marks[p] & AFTER ? ZWSP : "");
    return out;
  };
  const nextRemoved = new Int32Array(n + 1);
  nextRemoved[n] = n;
  for (let p = n - 1; p >= 0; p--) nextRemoved[p] = removed[p] ? p : nextRemoved[p + 1];
  const nextRemovedFrom = (p: number) => nextRemoved[p];
  // An HTML block a tag opened is gone when what its first line keeps opens
  // no such block there any more; its lines are Markdown then.
  const dissolved = new Set<number>();
  for (const line of lines) {
    if (line.block !== line.textStart) continue;
    const first = firstKept(line.textStart, line.lineEnd);
    if (first === line.textStart) continue;
    if (first >= 0) {
      const rest = keptText(first, line.lineEnd);
      blockTagAt.lastIndex = 0;
      loneTagAt.lastIndex = 0;
      if (blockTagAt.test(rest) || (tagBlocks.get(line.block) && loneTagAt.test(rest))) continue;
    }
    dissolved.add(line.block);
  }
  // Lines of those blocks, and where such a line that keeps text starts.
  const dissolvedLine = new Uint8Array(n + 1);
  const dissolvedKept = new Uint8Array(n + 1);
  for (const line of lines) {
    if (line.block < 0 || !dissolved.has(line.block)) continue;
    dissolvedLine.fill(1, line.lineStart, line.lineEnd + 1);
    if (firstKept(line.textStart, line.lineEnd) >= 0) dissolvedKept[line.lineStart] = 1;
  }
  const dropped = new Uint8Array(n);
  const drops: number[] = [];
  // The lines to look at: each with its first kept character and whether
  // text of its paragraph is kept before it. A line that keeps nothing, or
  // that goes on inside a code span from the line above, cannot change.
  const looks: { line: (typeof lines)[number]; k: number; first: number; afterKept: boolean }[] = [];
  lines.forEach((line, k) => {
    if (line.block >= 0 && !dissolved.has(line.block)) return;
    const first = firstKept(line.textStart, line.lineEnd);
    if (first < 0 || (first > 0 && protectedChars[first] && protectedChars[first - 1] && !removed[first - 1])) return;
    const afterKept = keptBefore[line.lineStart] > keptBefore[line.paragraph];
    if (line.deep) {
      if (afterKept) return;
      dropped.fill(1, line.prefixEnd, line.textStart);
      drops.push(line.prefixEnd, line.textStart);
    }
    looks.push({ line, k, first, afterKept });
  });
  // A list item that holds more than its first line keeps its marker when a
  // player filled that line, with a zero-width space as its text there: a
  // bare marker would read as an empty item (one that cannot break off a
  // paragraph, so a setext underline or text there) or join a thematic break.
  const pinned = new Uint8Array(n);
  for (const item of items) {
    const gap = item.markerEnd;
    if (!item.container.more || gap >= item.lineEnd || (text[gap] !== " " && text[gap] !== "\t")) continue;
    if (firstKept(gap, item.lineEnd) >= 0 || nextRemovedFrom(gap) >= item.lineEnd) continue;
    pinned[gap] = 1;
    marks[gap] |= AFTER;
  }

  // Where removed markup joins two characters directly, as the collapse below
  // joins them (no space or line end left between them), and those two could
  // close a comment, a processing instruction or CDATA ("-" and "->", "?" and
  // ">", "]" and "]>").
  const collapsible = (p: number) => !protectedChars[p] && !dropped[p] && !pinned[p] &&
    (text[p] === " " || text[p] === "\t" || text[p] === "\r" || text[p] === "\n");
  const commentStitches: number[] = [];
  const instructionStitches: number[] = [];
  const cdataStitches: number[] = [];
  for (let p = 0; p < n;) {
    if (!removed[p]) { p++; continue; }
    const first = p;
    let last = p;
    let lineBreak = false;
    for (; p < n && (removed[p] || collapsible(p)); p++) {
      if (removed[p]) last = p;
      if (text[p] === "\n") lineBreak = true;
    }
    if (lineBreak || first === 0 || last + 1 !== p || p >= n || collapsible(first - 1)) continue;
    const left = text[first - 1];
    const right = text[p];
    if (left === "-" && (right === "-" || right === ">")) commentStitches.push(first);
    else if (left === "?" && right === ">") instructionStitches.push(first);
    else if (left === "]" && (right === "]" || right === ">")) cdataStitches.push(first);
  }
  const nextCommentStitch = firstAtOrAfter(commentStitches);
  const nextInstructionStitch = firstAtOrAfter(instructionStitches);
  const nextCdataStitch = firstAtOrAfter(cdataStitches);
  // Whether a closer that the removal forms comes before the paragraph ends.
  const closes = (at: number, next: (from: number) => number) => {
    const stitch = next(at);
    return (stitch >= 0 && stitch < nextStop[at]) || !lasting(nextStop[at]);
  };
  // A paragraph end goes when the line after it is a line of an HTML block
  // that is gone and keeps text: that text goes on with the paragraph now.
  const lasting = (at: number) => at >= n || !paragraphEnds[at] || !dissolvedKept[at + 1];
  const reachOf = (at: number) => lasting(at) ? at : n;
  // Whether a tag from `at` could still be a player or a wrapper once the
  // removal at `removal` is gone: its name runs into the removal, or it is one.
  const namedTagAt = (at: number, removal: number) => {
    let p = at + (text[at + 1] === "/" ? 2 : 1);
    while (p < removal && !" \t\n\f\r/><".includes(text[p])) p++;
    if (p >= removal || text[p] === "<") return true;
    namedTag.lastIndex = at;
    return namedTag.test(text);
  };
  for (const at of textLts) {
    const removal = nextRemoved[at + 1];
    if (removal >= n) break;
    const second = text[at + 1];
    let mark = removal === at + 1 || (second === "/" && removal === at + 2);
    if (!mark && (second === "!" || second === "?")) {
      // CommonMark's other raw HTML: an opener the removal cuts, or one left
      // open whose closer the removal could form before the paragraph ends.
      const cut = removal - at <= 8 ? text.slice(at, removal) : "";
      if (cut && ("<!--".startsWith(cut) || "<![CDATA[".startsWith(cut))) mark = true;
      else if (second === "?") mark = closes(at, nextInstructionStitch);
      else if (text.startsWith("<!--", at)) mark = closes(at, nextCommentStitch);
      else if (text.startsWith("<![CDATA[", at)) mark = closes(at, nextCdataStitch);
      else if (/[a-z]/i.test(text[at + 2] ?? "")) mark = !lasting(nextStop[at]);
    } else if (!mark) {
      tagOpen.lastIndex = at;
      if (tagOpen.test(text)) {
        mark = reachOf(grammarReach[at]) >= removal ||
          (reachOf(tagReach[at]) >= removal && (rawHtml[at] === 1 || namedTagAt(at, removal)));
      }
    }
    if (mark) marks[at] |= AFTER;
  }
  for (const { line, k, first, afterKept } of looks) {
    let opens = opensBlock(keptText(first, line.lineEnd), -2 - 2 * k, afterKept, line.allMatched);
    if (!opens && line.markersFrom < line.textStart) {
      body = keptText(line.markersFrom, line.lineEnd);
      offset = -3 - 2 * k;
      opens = isRule(0) === 1;
    }
    if (opens) marks[first] |= BEFORE;
  }
  const nextMark = new Int32Array(n + 1);
  nextMark[n] = n;
  for (let p = n - 1; p >= 0; p--) nextMark[p] = marks[p] ? p : nextMark[p + 1];

  // Copies text over, left to right, with the zero-width spaces above and
  // without the indentation dropped above.
  const plain = (from: number, to: number) => {
    let out = "";
    for (let mark = nextMark[from]; mark < to; mark = nextMark[from]) {
      out += text.slice(from, mark) + (marks[mark] & BEFORE ? ZWSP : "") + text[mark] + (marks[mark] & AFTER ? ZWSP : "");
      from = mark + 1;
    }
    return out + text.slice(from, Math.max(from, to));
  };
  let nextDrop = 0;
  const copy = (from: number, to: number) => {
    let out = "";
    while (nextDrop < drops.length && drops[nextDrop] < to) {
      out += plain(from, Math.max(from, drops[nextDrop]));
      from = Math.max(from, drops[nextDrop + 1]);
      nextDrop += 2;
    }
    return out + plain(from, Math.max(from, to));
  };

  // A temporary view: "\0" marks kept text and "\x01" removed markup. A reply's
  // own "\0" or "\x01" shows as "\x02", so it can never pass for a marker, and
  // so does indentation dropped above, so that no removal's whitespace takes
  // it in.
  const view = text.split("").map((char, i) => removed[i] ? "\x01" : protectedChars[i] ? "\0" :
    dropped[i] || pinned[i] || char === "\0" || char === "\x01" ? "\x02" : char).join("");

  // Collapse only whitespace adjacent to a removal; protected code is opaque.
  // The gap keeps its line ends: as many as its fullest stretch of whitespace
  // held (a blank line at most), and one where only removed markup held one.
  // The line where the text goes on keeps its own indentation, up to its
  // first removal (not the whitespace after a removal).
  // The output goes into pieces joined at the end: reading back into a string
  // built by appending copies all of it each time (quadratic over many gaps),
  // so what the gaps need to know of its end is kept beside it: how many line
  // ends it ends with (up to two; a "\r" between them aside) and its last
  // characters.
  const pieces: string[] = [];
  let emitted = 0;
  let endBreaks = 0;
  let tail = "";
  const emit = (piece: string) => {
    if (piece === "") return;
    pieces.push(piece);
    emitted += piece.length;
    let c = piece.length - 1;
    let breaks = 0;
    for (; c >= 0 && (piece[c] === "\n" || piece[c] === "\r"); c--) if (piece[c] === "\n") breaks++;
    endBreaks = Math.min(2, c < 0 ? endBreaks + breaks : breaks);
    tail = (piece.length >= 33 ? piece : tail + piece).slice(-33);
  };
  let cursor = 0;
  const whitespace = (char: string) => char === " " || char === "\t" || char === "\r" || char === "\n";
  let scan = 0;
  while (scan < view.length) {
    if (view[scan] !== "\x01") { scan++; continue; }
    const first = scan;
    let last = scan;
    let most = 0;
    let stretch = 0;
    let removedBreak = false;
    let lineStart = -1;
    let resume = -1;
    for (; scan < view.length && (view[scan] === "\x01" || whitespace(view[scan])); scan++) {
      if (view[scan] === "\x01") {
        last = scan;
        most = Math.max(most, stretch);
        stretch = 0;
        if (text[scan] === "\n") {
          removedBreak = true;
          lineStart = scan + 1;
          resume = -1;
        } else if (resume < 0) {
          resume = scan;
        }
      } else if (view[scan] === "\n") {
        stretch++;
        lineStart = scan + 1;
        resume = -1;
      }
    }
    const end = scan;
    const after = view.slice(last + 1, end);
    let start = first;
    // A player that filled a quoted line or a list item's line takes that
    // line's quote and list markers along.
    if (end === view.length || after.includes("\n")) {
      let back = start;
      while (back > cursor && (view[back - 1] === " " || view[back - 1] === "\t" || quoteMarkers[back - 1] ||
        listMarkers[back - 1])) back--;
      if (back === 0 || view[back - 1] === "\n") start = back;
    }
    while (start > cursor && whitespace(view[start - 1])) start--;
    // A line the gap takes whole that broke off a paragraph, when the line
    // after the gap broke off none (it would go on with that paragraph) or
    // would be its setext underline.
    let breakOff = false;
    if (end < n && lineStart >= 0 && (!interrupts[lineStart] || underlineLike[lineStart])) {
      let from = start === 0 || text[start - 1] === "\n" ? start : -1;
      for (let q = start; q < end && !breakOff; q++) {
        if (text[q] !== "\n") continue;
        if (from >= 0 && interrupts[from]) breakOff = true;
        from = q + 1;
      }
    }
    emit(copy(cursor, start));
    const before = view.slice(start, first);
    const beforeBreaks = before.split("\n").length - 1;
    const lineBreak = beforeBreaks > 0 || most > 0 || stretch > 0 || removedBreak;
    const indent = lineStart >= 0 ? view.slice(lineStart, resume >= 0 ? resume : end) :
      before.slice(before.lastIndexOf("\n") + 1);
    // Line ends go back only between kept text, never ahead of the first.
    if (emitted > 0 && end < text.length) {
      if (lineBreak) {
        const newline = (before + after).includes("\r\n") ? "\r\n" : "\n";
        // A code block's own line end just before the gap is already emitted; count it.
        const kept = endBreaks;
        const want = Math.min(2, Math.max(kept + beforeBreaks, most, stretch, 1, breakOff ? 2 : 0));
        emit(newline.repeat(Math.max(0, want - kept)) + indent);
      } else if (quoteMarkers[start - 1]) {
        // Right after a blockquote marker a line keeps only its own space.
        emit(before);
      } else if (before === "" && after === "") {
        // Two characters the removal brings together (see above).
        const markdown = !rawHtml[end] || dissolvedLine[end];
        if (!tail.endsWith(ZWSP) && ((markdown && text[start - 1] === "`" && text[end] === "`") ||
            (/&[#a-z0-9]{0,32}$/i.test(tail) && /^[#a-z0-9]{0,32};/i.test(text.slice(end, end + 33))))) {
          emit(ZWSP);
        }
      } else {
        emit(before || after);
      }
    } else if (end < text.length && lineBreak) {
      // Before any kept text the next line still keeps its own indentation.
      emit(indent);
    }
    cursor = end;
  }
  emit(copy(cursor, n));
  return { text: pieces.join(""), reread: dissolved.size > 0 };
}
