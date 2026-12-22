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
  // An HTML block (types 6 and 7) whose opening line no longer opens it once
  // the player markup is gone is no HTML block any more: its lines are the
  // paragraph they now make, where Markdown reads them (a code span there
  // keeps its player; a player that a comment only the browser reads hid is
  // a player). So when a pass finds such blocks, the reply is read again from
  // the start with those blocks read as that paragraph, and what the pass
  // removed at the start of their opening lines (with the other tag of each
  // wrapper pair it took there) removed again. Such a paragraph stays apart
  // from the text before and after it, as the block was. That reading opens
  // no new HTML block, so it settles; at most three passes, each linear.
  let prior: Dissolved | undefined;
  for (let round = 1; ; round++) {
    const pass = stripAudioPass(text, prior, round === 3);
    if (!pass.again) return pass.text;
    prior = pass.again;
  }
}

// HTML blocks read as paragraphs: where each starts and where the line after
// it starts; and the removals to make again.
type Dissolved = { blocks: Map<number, number>; forced: Uint8Array };

function stripAudioPass(text: string, prior: Dissolved | undefined, last: boolean):
  { text: string; again?: Dissolved } {
  const n = text.length;
  // A parallel mask lets tag matching cross lines without touching Markdown code.
  const protectedChars = new Uint8Array(n);
  // What is removed. A later pass starts with what an earlier one removed at
  // the start of the opening lines of HTML blocks it reads as paragraphs.
  const removed = prior ? Uint8Array.from(prior.forced) : new Uint8Array(n);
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
  // The Markdown containers, as in CommonMark: a blockquote, or a list item
  // whose text starts `indent` columns in from where its parent's text
  // starts; the one it is in (`parent`). `filled` says whether it holds
  // anything yet: a list item can begin with at most one blank line. `more`
  // says, once the removals are known, whether a line after its first one
  // keeps anything in it. `at` is where the line that opened it starts.
  type Container = {
    quote: boolean; indent: number; filled: boolean; more: boolean; parent: Container | undefined; at: number;
    fill: number; seq: number; closed: number;
  };
  // Every container in the order the lines open them, so each comes after the
  // one it is in.
  const opened: Container[] = [];
  // A container holds something from the line at `offset` on; for a list
  // item whose marker line was empty, that line is its first (`fill`).
  const fill = (container: Container, offset: number) => {
    if (!container.filled && !container.quote && container.at < offset) container.fill = offset;
    container.filled = true;
  };
  // Lines after a container's first one that hold something in it: the part
  // of the line in it, from `from` to `to`.
  const holds: { container: Container; from: number; to: number }[] = [];
  // List items: where the marker starts and ends, where its line ends, and
  // the item. One that keeps nothing on its first line after the player
  // markup there, and nothing after that line, goes with its marker, as a
  // quoted line goes with its quote markers; one that keeps more keeps its
  // marker (see the cleanup below).
  const items: { markerStart: number; markerEnd: number; lineEnd: number; container: Container }[] = [];
  // By where a line starts: whether it broke off a paragraph (a block opened
  // on it while a paragraph was open), whether it is the first line with
  // text after an HTML block read as a paragraph (which the block ended),
  // whether its text is a run of "-" or "=" (a setext underline under a
  // paragraph just above it), and whether it opens an HTML block read as a
  // paragraph (in a later pass).
  const interrupts = new Uint8Array(n + 1);
  // For a line that broke off a paragraph, where that paragraph starts, how
  // many containers it was in, and the innermost of them. For a line whose first new
  // container is an item that cannot interrupt a paragraph (an empty one, or
  // one numbered other than 1), how many of the open containers it stays in
  // (it opened only because the paragraph above it was in more), the last
  // blockquote among them, and its own markers for them, as a blank line
  // holds them. Right after a paragraph in no more containers than it stays
  // in, where each of its blockquotes holds that paragraph (not one a removed
  // line opened, which the line opens again), as removed lines can leave it,
  // the line would go on with that paragraph instead (when it keeps text).
  const broke = new Map<number, { start: number; depth: number; container: Container | undefined }>();
  const weak = new Map<number, { stays: number; quote: Container | undefined; separator: string }>();
  const ended = new Uint8Array(n + 1);
  const underlineLike = new Uint8Array(n + 1);
  const asText = new Uint8Array(n + 1);
  // Lines that leave containers (not lazily): how many of the open ones they
  // stay in, and the outermost one they leave. And by where a line starts,
  // whether a paragraph was open at the end of the line before it, and
  // whether a fence or an HTML block that takes in blank lines was.
  const closings = new Map<number, { depth: number; container: Container }>();
  const openParagraph = new Uint8Array(n + 1);
  const openRaw = new Uint8Array(n + 1);
  let paragraphStart = 0;
  // The containers open at the current line, outermost first.
  const containers: Container[] = [];
  const open = (quote: boolean, indent: number) => {
    const container = { quote, indent, filled: false, more: false, parent: containers[containers.length - 1], at: offset, fill: -1,
      seq: opened.length, closed: Infinity };
    containers.push(container);
    opened.push(container);
    return container;
  };
  // Where the blockquotes are in `containers`, in order: a blank line stays in
  // every list item up to the next blockquote, found here in log time instead
  // of item by item (that was quadratic under a deep list).
  const quoteIndexes: number[] = [];
  // A container is in another (or is it) when it opened while that one was
  // open (`seq`, its place in `opened`; `closed`, the place the next one
  // opened would take when it closed).
  const closeFrom = (depth: number) => {
    for (let k = depth; k < containers.length; k++) containers[k].closed = opened.length;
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
  // In a later pass, where the HTML block being read as a paragraph ends (the
  // start of the line after it), or -1. Where such a paragraph meets text
  // before or after it that the output would run into it, a blank line keeps
  // them apart there, as the block was apart from them (`seams`: the line
  // where they meet, where the text before it starts, where the text from it
  // ends, or the paragraph it starts whose end that is, and the blank line).
  // The blank line stays in the blockquotes the text before it is in (a bare
  // one would close them, and the line after it closes those it leaves); a
  // list item needs nothing on a blank line, but a blockquote inside one is
  // indented to the item's text.
  let paragraphUntil = -1;
  const seams: { line: number; from: number; to: number; para: number; separator: string }[] = [];
  const separator = () => {
    let out = "";
    for (const container of containers) out += container.quote ? "> " : " ".repeat(container.indent);
    return out.replace(/[ \t]+$/, "");
  };
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    body = line.replace(/\r?\n$/, "");
    pos = 0;
    col = 0;
    measure();
    // Which of the open containers this line stays in.
    const depth = containers.length;
    const deepest = containers[depth - 1];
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
    if (matched > 0 && runEnd < body.length) {
      holds.push({ container: containers[matched - 1], from: offset + runEnd, to: offset + body.length });
    }
    // The line after an HTML block read as a paragraph starts afresh, as it
    // did after the block: it does not go on with that paragraph, not lazily
    // either (the block ended because the line was blank or left a container).
    let joinFrom = -1;
    if (paragraphUntil >= 0 && (offset >= paragraphUntil || !allMatched || runEnd >= body.length)) {
      if (runEnd < body.length) {
        joinFrom = paragraphStart;
        ended[offset] = 1;
      }
      if (leaf?.kind === "paragraph") leaf = undefined;
      paragraphUntil = -1;
    }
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
    if (paragraphUntil > offset) {
      // A later line of an HTML block read as a paragraph goes on with it, as
      // it went on with the block, whatever it holds.
      continues = true;
      lines.push({ paragraph: paragraphStart, lineStart: offset, prefixEnd: offset + pos, markersFrom: offset + runEnd,
        textStart: offset + runEnd, lineEnd: offset + body.length, deep: runCol - col >= 4, allMatched: true, block: -1 });
    } else if (!codeLine && !htmlLine) {
      const paragraphOpen = leaf?.kind === "paragraph";
      let started = false;
      let lineText = false;
      // Whether the line is the opening line of an HTML block read as a
      // paragraph: one of its own, as the block was.
      let apart = false;
      // Whether it opens an HTML block with a lone tag (which cannot
      // interrupt a paragraph).
      let lone = false;
      let opens: typeof leaf;
      const markersFrom = offset + runEnd;
      // The open containers the line stays in, and the outermost one it leaves.
      const stayed = matched;
      const left = containers[matched];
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
          if (matched > 0) fill(containers[matched - 1], offset);
          quoteIndexes.push(matched);
          open(true, 0);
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
            if (matched > 0) fill(containers[matched - 1], offset);
            if (!started && (empty || (item[1] !== undefined && Number(item[1]) !== 1))) {
              // The containers it left are closed by now: the last blockquote is its own.
              const quote = quoteIndexes.length > 0 ? containers[quoteIndexes[quoteIndexes.length - 1]] : undefined;
              let markers = at;
              while (markers > 0 && (body[markers - 1] === " " || body[markers - 1] === "\t")) markers--;
              weak.set(offset, { stays: matched, quote, separator: body.slice(0, markers) });
            }
            const container = open(false, markerCol - col + padding);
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
          const until = prior?.blocks.get(offset + at);
          if (until !== undefined) {
            lineText = apart = true;
            paragraphUntil = until;
            break;
          }
          opens = { kind: "html", start: offset + at, end: undefined };
          tagBlocks.set(offset + at, !typeSix);
          lone = !typeSix;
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
      if (lineText && paragraphOpen && !started && !apart) {
        // The paragraph goes on (lazily, when the line left some containers).
        continues = true;
        if (matched < containers.length) {
          holds.push({ container: containers[containers.length - 1], from: offset + runEnd, to: offset + body.length });
        }
        lines.push({ paragraph: paragraphStart, lineStart: offset, prefixEnd: offset + pos, markersFrom,
          textStart: offset + runEnd, lineEnd: offset + body.length, deep: runCol - col >= 4, allMatched, block: -1 });
      } else {
        // Anything else closes the containers the line left, and the paragraph.
        if (paragraphOpen && runEnd < body.length) {
          interrupts[offset] = 1;
          broke.set(offset, { start: paragraphStart, depth, container: deepest });
        }
        if (left) closings.set(offset, { depth: stayed, container: left });
        // In the output an HTML block read as a paragraph is text: it breaks
        // off nothing there (it is kept apart below).
        if (apart && !started) asText[offset] = 1;
        if (apart && paragraphOpen && !started) {
          seams.push({ line: offset, from: paragraphStart, to: paragraphUntil, para: -1, separator: separator() });
        }
        // After an HTML block read as a paragraph, the output has no block to
        // end it: text, indented code or a lone tag would go on with it.
        if (joinFrom >= 0 && !started && (lineText || opens?.kind === "code" || lone)) {
          seams.push({ line: offset, from: joinFrom, to: apart ? paragraphUntil : offset + body.length,
            para: lineText && !apart ? offset + runEnd : -1, separator: separator() });
        }
        closeFrom(matched);
        leaf = lineText ? { kind: "paragraph" } : opens;
        if (lineText) {
          paragraphStart = offset + runEnd;
          lines.push({ paragraph: paragraphStart, lineStart: offset, prefixEnd: offset + pos, markersFrom,
            textStart: offset + runEnd, lineEnd: offset + body.length, deep: false, allMatched: true, block: -1 });
        }
      }
      // Whatever the line holds past its markers fills the innermost container.
      if (runEnd < body.length && containers.length > 0) fill(containers[containers.length - 1], offset);
    }
    // Code spans, tags and inline comments end with their paragraph.
    if (offset > 0 && !continues) paragraphEnds[offset - 1] = 1;
    if (codeLine) protectedChars.fill(1, offset, offset + line.length);
    if (htmlLine) rawHtml.fill(1, offset, offset + line.length);
    if (leaf?.kind === "paragraph") openParagraph[offset + line.length] = 1;
    if (leaf?.kind === "fence" || (leaf?.kind === "html" && leaf.end)) openRaw[offset + line.length] = 1;
    offset += line.length;
  }
  if (leaf?.kind === "html") htmlBlockEnds.set(leaf.start, n);
  closeFrom(0);
  if (seams.length > 0) {
    const paragraphTo = new Map<number, number>();
    for (const line of lines) if (line.block < 0) paragraphTo.set(line.paragraph, line.lineEnd);
    for (const seam of seams) if (seam.para >= 0) seam.to = paragraphTo.get(seam.para) ?? seam.to;
  }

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
    if (text[p] !== "`" || protectedChars[p] || rawHtml[p] || removed[p]) { p++; continue; }
    const start = p;
    while (p < n && text[p] === "`" && !protectedChars[p] && !rawHtml[p] && !removed[p]) p++;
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

  const rawStart = /<(script|style|textarea)(?=[\t\n\f\r />])/iy;
  // Players and wrappers by name, where the browser ends a name.
  const namedTag = /<\/?(audio|source|track|p|figure|div|center|span)(?=[\t\n\f\r />])/iy;
  // The wrapper tags read here, in order, for the wrapper cleanup below.
  const wrapperTags: { start: number; end: number; name: string; close: boolean }[] = [];
  // What this pass reads as literal text (an escaped character, an HTML comment,
  // script/style/textarea content) or as code is kept whole (even what an
  // earlier pass removed there), and the wrapper cleanup below must not read
  // a tag inside it either.
  const keep = (from: number, to: number) => {
    protectedChars.fill(1, from, to);
    removed.fill(0, from, to);
    return to;
  };
  // Where this pass reads a "<" as text (no tag, comment or other markup).
  const textLts: number[] = [];
  // The lines of HTML blocks read as paragraphs: a player tag there that the
  // browser read in the block is the model's player, and it goes even where
  // Markdown alone would keep a look-alike (its removal takes all of it, so
  // nothing in it can open code). Markdown still decides what is code or
  // literal text there, and which other tags count.
  const wasHtml = new Uint8Array(n);
  for (const [start, end] of prior?.blocks ?? []) wasHtml.fill(1, start, end);
  // Left to right, as CommonMark reads inline text: a tag binds before a
  // backtick in its quoted value, and a code span before a "<" inside it.
  // Code spans, tags and inline comments end with their paragraph; escapes
  // count only outside a code span.
  for (let i = 0; i < n;) {
    if (protectedChars[i] || removed[i]) { i++; continue; }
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
        let counts = rawHtml[i] === 1 || grammarEnd[i] === end || (player && wasHtml[i] === 1);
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
    while (end < n && text[end] === "`" && !protectedChars[end] && !removed[end]) end++;
    const close = finder(runFinders, runs, end - i)(end);
    if (close >= 0 && close < nextStop[end]) {
      i = keep(i, close + end - i);
    } else {
      i = end;
    }
  }
  if (!removed.includes(1)) return { text };

  // Remove only empty wrappers that actually held removed player markup,
  // however deeply nested: one pass with a stack over the wrapper tags read
  // above (so never one inside kept text), and each wrapper removes only its
  // own two tags (what it held is gone already). Blockquote markers are
  // container syntax, not content. `pairs` gives, for each tag removed so,
  // the other tag of its wrapper.
  const pairs = new Map<number, { start: number; end: number }>();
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
          pairs.set(inner.start, tag);
          pairs.set(tag.start, inner);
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
  // - after the blockquote markers of a paragraph's first line that held only
  //   removed markup, when the paragraph's first line that keeps text goes
  //   on with it lazily (see `openers`);
  // - before a line's first character, when that line would now open a block
  //   (a heading, a list item, a blockquote, a fence, a thematic break, a
  //   setext underline or an HTML block) where it went on with a paragraph or
  //   started one, on a line of an HTML block read as a paragraph too, or
  //   when the list markers it opens and its text would now make a thematic
  //   break;
  // - a line that held only removed markup and broke off a paragraph (a list
  //   item, a blockquote line, an HTML block), or that an HTML block read as
  //   a paragraph ended at, leaves a blank line when the next line is not
  //   blank and would otherwise go on with that paragraph or underline it;
  // - such a line that left containers of the text before it (a blockquote,
  //   a list item), when the next line would otherwise go on in them (or a
  //   blank line left there would, in a fence or a raw HTML block in list
  //   items), leaves what keeps them closed: a blank line in the containers
  //   it stayed in, for a blockquote; for a list item a line of their own
  //   outside it, with a zero-width space (see `leftOpen`);
  // - an HTML block read as a paragraph keeps a blank line between it and the
  //   text before or after it that would otherwise run into it (that line
  //   holds the blockquote markers of the text before it, so no blockquote
  //   splits in two: see the line loop).
  // A line indented four columns or more past its containers goes on with a
  // paragraph after kept text whatever it holds; to start one it loses that
  // indentation (it would be code). A setext heading whose text is all
  // removed loses its underline too.
  const ZWSP = "\u200b";
  // Where a zero-width space goes: before or after the character there; and
  // a line end after which a blank line goes.
  const BEFORE = 1;
  const AFTER = 2;
  const APART = 4;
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
  const findRemoved = () => {
    nextRemoved[n] = n;
    for (let p = n - 1; p >= 0; p--) nextRemoved[p] = removed[p] ? p : nextRemoved[p + 1];
  };
  findRemoved();
  const nextRemovedFrom = (p: number) => nextRemoved[p];

  // What a list item keeps, and what goes with it. A character counts as
  // kept text when it is not removed and not whitespace, a blockquote marker
  // or a list marker (`ownBefore`, before each position). An item whose first
  // line keeps no text after its marker, though markup was removed there,
  // goes with its marker unless it keeps more: text on a later line in it,
  // or in an item or quote in it (`more`, read from `holds` once the removals
  // are known, then passed up from each container to the one it is in). Any
  // other item's marker stays, and counts as something its line keeps.
  const listMarkers = new Uint8Array(n);
  for (const item of items) listMarkers.fill(1, item.markerStart, item.markerEnd);
  const ownBefore = new Int32Array(n + 1);
  for (let p = 0; p < n; p++) {
    const char = text[p];
    const own = !removed[p] && !quoteMarkers[p] && !listMarkers[p] && char !== " " && char !== "\t" && char !== "\r" &&
      char !== "\n";
    ownBefore[p + 1] = ownBefore[p] + (own ? 1 : 0);
  }
  const emptied = (item: (typeof items)[number]) =>
    ownBefore[item.lineEnd] === ownBefore[item.markerEnd] && nextRemovedFrom(item.markerEnd) < item.lineEnd;
  const stays = new Uint8Array(n);
  for (const item of items) if (!emptied(item)) stays.fill(1, item.markerStart, item.markerEnd);
  const keepsBefore = new Int32Array(n + 1);
  for (let p = 0; p < n; p++) keepsBefore[p + 1] = keepsBefore[p] + ownBefore[p + 1] - ownBefore[p] + stays[p];
  for (const { container, from, to } of holds) if (keepsBefore[to] > keepsBefore[from]) container.more = true;
  for (let k = opened.length - 1; k >= 0; k--) {
    const { more, parent } = opened[k];
    if (more && parent) parent.more = true;
  }
  for (const item of items) if (item.container.more) stays.fill(1, item.markerStart, item.markerEnd);
  // A paragraph's first line in a blockquote, or in a list item past its
  // marker line, that held removed markup and keeps nothing, when the first
  // of the paragraph's lines that keeps text goes on with it lazily (left
  // a container), keeps its markers and indentation, with a zero-width space
  // as its text (`openers`, the last character before the text): else the
  // text would leave the blockquote or the item, and a code span or a tag
  // going on from it into a later quoted line would no longer, or a fence
  // later in the item would leave it.
  const openers: number[] = [];
  let openerParagraph = -1;
  let openerLine: (typeof lines)[number] | undefined;
  let settled = true;
  for (const line of lines) {
    if (line.block >= 0) continue;
    if (line.paragraph !== openerParagraph) {
      openerParagraph = line.paragraph;
      openerLine = line;
      // Settled when the first line keeps text or held no removed markup.
      settled = ownBefore[line.lineEnd] > ownBefore[line.textStart] || nextRemovedFrom(line.textStart) >= line.lineEnd;
      continue;
    }
    if (settled || !openerLine || ownBefore[line.lineEnd] === ownBefore[line.textStart]) continue;
    settled = true;
    if (line.allMatched) continue;
    let q = openerLine.textStart - 1;
    while (q > openerLine.lineStart && (text[q] === " " || text[q] === "\t") && !quoteMarkers[q]) q--;
    // A list item's marker on the line: the item rule keeps it (see `pinned`).
    const indented = q === openerLine.lineStart && (text[q] === " " || text[q] === "\t");
    if (q < openerLine.lineStart || !(quoteMarkers[q] || indented)) continue;
    for (let p = openerLine.lineStart; p < openerLine.textStart; p++) if (quoteMarkers[p]) stays[p] = 1;
    openers.push(openerLine.textStart - 1);
  }
  // So does the first line of text of a list item whose marker line was
  // empty, when that line held only removed markup and the item keeps more:
  // an empty item ends at a blank line.
  const lineAt = new Map<number, (typeof lines)[number]>();
  for (const line of lines) lineAt.set(line.lineStart, line);
  for (const { container } of items) {
    const line = container.fill >= 0 && container.more ? lineAt.get(container.fill) : undefined;
    if (!line || line.textStart <= line.lineStart || ownBefore[line.lineEnd] !== ownBefore[line.textStart]) continue;
    if (nextRemovedFrom(line.textStart) >= line.lineEnd) continue;
    for (let p = line.lineStart; p < line.textStart; p++) if (quoteMarkers[p] || listMarkers[p]) stays[p] = 1;
    openers.push(line.textStart - 1);
  }
  // A line that held removed markup and keeps nothing else goes whole: its
  // blockquote markers go, and the markers of the items that go. A line that
  // stays for a marker that stays keeps all its markers (taking an inner
  // item's marker away would let the next line go on with the line's text);
  // when the markers left from one of its list markers on would read as a
  // thematic break (`'- - - <audio></audio>'`, `'* - - - <audio></audio>'`),
  // its last item gets a zero-width space as its text (`ruled`, see
  // `pinned`).
  let gone = false;
  const ruled = new Set<number>();
  for (let from = 0; from < n;) {
    let to = text.indexOf("\n", from);
    if (to < 0) to = n;
    if (nextRemovedFrom(from) < to && ownBefore[to] === ownBefore[from]) {
      let keeps = false;
      for (let p = from; p < to && !keeps; p++) keeps = stays[p] === 1;
      for (let p = from; p < to && !keeps; p++) {
        if (quoteMarkers[p] || listMarkers[p]) {
          removed[p] = 1;
          gone = true;
        }
      }
      if (keeps) {
        // A container opens at each list marker, and what is left of the line
        // from any of them on must not read as a thematic break: read from
        // the line's end, `run` is the one character all the non-blank
        // characters from `p` on are ("" once they differ), `count` how many.
        const end = to > from && text[to - 1] === "\r" ? to - 1 : to;
        let run: string | undefined;
        let count = 0;
        for (let p = end - 1; p >= from; p--) {
          if (removed[p] || text[p] === " " || text[p] === "\t") continue;
          if (run === undefined || run === text[p]) {
            run = text[p];
            count++;
          } else run = "";
          if (run !== "" && count >= 3 && listMarkers[p] && (run === "-" || run === "*")) {
            ruled.add(end);
            break;
          }
        }
      }
    }
    from = to + 1;
  }
  if (underlineGone || gone) keptBefore = keptCount();
  if (gone) findRemoved();

  // An HTML block a tag opened is gone when what its first line keeps opens
  // no such block there any more. Then the reply is read again from the
  // start with that block read as a paragraph (see the top), and with what
  // this pass removed at the start of its first line, and the other tag of
  // each wrapper taken there, removed again.
  const dissolved: number[] = [];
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
    dissolved.push(line.block);
  }
  if (dissolved.length > 0 && !last) {
    const blocks = new Map(prior?.blocks);
    const forced = prior ? Uint8Array.from(prior.forced) : new Uint8Array(n);
    for (const start of dissolved) {
      blocks.set(start, htmlBlockEnds.get(start) ?? n);
      for (let p = start; p < n && removed[p]; p++) {
        forced[p] = 1;
        const other = pairs.get(p);
        if (other) forced.fill(1, other.start, other.end);
      }
    }
    return { text, again: { blocks, forced } };
  }
  const dropped = new Uint8Array(n);
  const drops: number[] = [];
  // A list item that keeps more than its first line keeps its marker when a
  // player filled that line, with a zero-width space as its text there: a
  // bare marker would read as an empty item (one that cannot break off a
  // paragraph, so a setext underline or text there) or join a thematic break.
  const pinned = new Uint8Array(n);
  for (const item of items) {
    const gap = item.markerEnd;
    const after = ruled.has(item.lineEnd) ? listMarkers.indexOf(1, gap) : 0;
    const last = ruled.has(item.lineEnd) && (after < 0 || after >= item.lineEnd);
    if (!(item.container.more || last) || gap >= item.lineEnd || (text[gap] !== " " && text[gap] !== "\t")) continue;
    if (firstKept(gap, item.lineEnd) >= 0 || nextRemovedFrom(gap) >= item.lineEnd) continue;
    // All the whitespace up to the removal stays: it sets where the item's
    // text starts, and so which later lines go on in it.
    let space = gap;
    while (space + 1 < item.lineEnd && !removed[space + 1] && (text[space + 1] === " " || text[space + 1] === "\t")) space++;
    pinned.fill(1, gap, space + 1);
    marks[space] |= AFTER;
  }
  for (const at of openers) {
    pinned[at] = 1;
    marks[at] |= AFTER;
  }
  // Zero-width spaces kept as a line's text (above) before each position,
  // each counted where the text it stands for would start: they are text of
  // their paragraph, as kept text is.
  const spaced = new Int32Array(n + 1);
  for (let p = 0; p < n; p++) spaced[p + 1] = spaced[p] + (p > 0 && pinned[p - 1] && marks[p - 1] & AFTER ? 1 : 0);
  const textBefore = (p: number) => keptBefore[p] + spaced[p];
  // The lines to look at: each with its first kept character and whether
  // text of its paragraph is kept before it. A line that keeps nothing, or
  // that goes on inside a code span from the line above, cannot change; but
  // a line of an HTML block read as a paragraph could always open a block of
  // its own (it would get a zero-width space even inside a code span there).
  const looks: { line: (typeof lines)[number]; k: number; first: number; afterKept: boolean }[] = [];
  let lookParagraph = -1;
  let lookFrom = 0;
  lines.forEach((line, k) => {
    if (line.block >= 0) return;
    if (line.paragraph !== lookParagraph) {
      lookParagraph = line.paragraph;
      lookFrom = line.lineStart;
    }
    const first = firstKept(line.textStart, line.lineEnd);
    if (first < 0) return;
    if (!wasHtml[line.textStart] && first > 0 && protectedChars[first] && protectedChars[first - 1] && !removed[first - 1]) {
      return;
    }
    const afterKept = keptBefore[line.lineStart] > keptBefore[line.paragraph] || spaced[line.lineStart] > spaced[lookFrom];
    if (line.deep) {
      if (afterKept) return;
      dropped.fill(1, line.prefixEnd, line.textStart);
      drops.push(line.prefixEnd, line.textStart);
    }
    looks.push({ line, k, first, afterKept });
  });
  // An HTML block read as a paragraph stays apart from text before and after
  // it, when both keep text (on a blank line in their blockquotes, above).
  const separators = new Map<number, string>();
  for (const { line, from, to, separator } of seams) {
    if (textBefore(line) > textBefore(from) && textBefore(to) > textBefore(line)) {
      marks[line - 1] |= APART;
      separators.set(line - 1, separator);
    }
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
    return stitch >= 0 && stitch < nextStop[at];
  };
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
    } else if (!mark) {
      tagOpen.lastIndex = at;
      if (tagOpen.test(text)) {
        mark = grammarReach[at] >= removal || (tagReach[at] >= removal && (rawHtml[at] === 1 || namedTagAt(at, removal)));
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
    // Nor from any of its list markers on (`'> - --<audio></audio>'`): read
    // from the line's end, as for `ruled`, until two kinds of character meet.
    let run: string | undefined;
    let count = 0;
    for (let p = line.lineEnd - 1; !opens && p >= line.markersFrom; p--) {
      if (removed[p] || text[p] === " " || text[p] === "\t") continue;
      if (run !== undefined && run !== text[p]) break;
      run = text[p];
      count++;
      opens = count >= 3 && p < line.textStart && listMarkers[p] === 1 && (run === "-" || run === "*");
    }
    if (opens) marks[first] |= BEFORE;
  }
  const nextMark = new Int32Array(n + 1);
  nextMark[n] = n;
  for (let p = n - 1; p >= 0; p--) nextMark[p] = marks[p] ? p : nextMark[p + 1];

  // Copies text over, left to right, with the zero-width spaces and blank
  // lines above and without the indentation dropped above.
  const plain = (from: number, to: number) => {
    let out = "";
    for (let mark = nextMark[from]; mark < to; mark = nextMark[from]) {
      out += text.slice(from, mark) + (marks[mark] & BEFORE ? ZWSP : "") + text[mark] + (marks[mark] & AFTER ? ZWSP : "") +
        (marks[mark] & APART ? separators.get(mark) + (text[mark - 1] === "\r" ? "\r\n" : "\n") : "");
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

  // Whether the line from `end` is blank as the output has it: it keeps
  // nothing but spaces, tabs and blockquote markers (a ">" of code or text is
  // none).
  const blankFrom = (end: number) => {
    for (let p = end; p < n && text[p] !== "\n" && !(text[p] === "\r" && text[p + 1] === "\n"); p++) {
      if (removed[p] || dropped[p]) continue;
      if (marks[p] & BEFORE || (text[p] !== " " && text[p] !== "\t" && !(text[p] === ">" && quoteMarkers[p]))) return false;
      if (marks[p] & AFTER) return false;
    }
    return true;
  };
  // A gap from `start` to `end` that takes whole the lines from the first one
  // after the text before it up to `lineStart`: when one of them held removed
  // markup and left containers open at the text before the gap (`closings`),
  // and the line after the gap (its indentation `indent`, then the text from
  // `end` as the output has it) would go on in the outermost of them, by the
  // line loop's checks, that container has to stay closed. So does a list
  // item in no blockquote where the gap leaves a blank line (`blank`) after
  // a fence or an HTML block that takes in blank lines: the blank line would
  // go on in the item, and in that block. Then: the prefix of the containers
  // it is in (as a line's start, and as a blank line), and whether a
  // paragraph was open before the gap.
  const leftOpen = (start: number, lineStart: number, indent: string, end: number, blank: boolean) => {
    let from = start === 0 || text[start - 1] === "\n" ? start : -1;
    let afterText = from;
    let vanished = -1;
    let closing: { depth: number; container: Container } | undefined;
    for (let q = start; q < lineStart; q++) {
      if (text[q] !== "\n") continue;
      if (from >= 0 && nextRemoved[from] < q) {
        if (vanished < 0) vanished = from;
        const line = closings.get(from);
        if (line && line.container.at < vanished && (!closing || line.depth < closing.depth)) closing = line;
      }
      from = q + 1;
      if (afterText < 0) afterText = from;
    }
    if (!closing) return undefined;
    const chain: Container[] = [];
    for (let container: Container | undefined = closing.container; container; container = container.parent) {
      chain.push(container);
    }
    const parts: string[] = [];
    for (let k = chain.length - 1; k >= 1; k--) parts.push(chain[k].quote ? "> " : " ".repeat(chain[k].indent));
    const prefix = parts.join("");
    const found = { quote: closing.container.quote, prefix, blank: prefix.replace(/[ \t]+$/, ""),
      paragraph: afterText >= 0 && openParagraph[afterText] === 1 };
    if (blank && afterText >= 0 && openRaw[afterText] && chain.every(container => !container.quote)) return found;
    // The line after the gap, as far as its containers' prefix goes.
    let line = "";
    let textAfter = false;
    for (let p = end; p < n && text[p] !== "\n" && !(text[p] === "\r" && text[p + 1] === "\n"); p++) {
      if (removed[p] || dropped[p]) continue;
      if (marks[p] & BEFORE || (text[p] !== " " && text[p] !== "\t" && text[p] !== ">")) {
        textAfter = true;
        break;
      }
      line += text[p];
      if (marks[p] & AFTER) {
        textAfter = true;
        break;
      }
    }
    line = indent + line;
    // Where only blanks are left of it. Each container reads on from where
    // the one it is in stopped, only as far as it needs (not to the end of the
    // blanks each time: quadratic over many containers).
    let blankAfter = line.length;
    while (blankAfter > 0 && (line[blankAfter - 1] === " " || line[blankAfter - 1] === "\t")) blankAfter--;
    let at = 0;
    let column = 0;
    for (let k = chain.length - 1; k >= 0; k--) {
      const container = chain[k];
      if (at >= blankAfter && !textAfter) {
        // A blank line stays in list items, not in blockquotes.
        if (container.quote) return undefined;
        continue;
      }
      if (container.quote) {
        let run = at;
        let runColumn = column;
        while (run < line.length && (line[run] === " " || line[run] === "\t") && runColumn - column <= 3) {
          runColumn += line[run] === "\t" ? 4 - runColumn % 4 : 1;
          run++;
        }
        if (runColumn - column > 3 || line[run] !== ">") return undefined;
        at = run + 1;
        column = runColumn + 1;
        if (line[at] === " " || line[at] === "\t") {
          column += line[at] === "\t" ? 4 - column % 4 : 1;
          at++;
        }
      } else {
        let want = container.indent;
        while (want > 0 && at < line.length && (line[at] === " " || line[at] === "\t")) {
          const width = line[at] === "\t" ? 4 - column % 4 : 1;
          at++;
          column += width;
          want -= width;
        }
        if (want > 0) return undefined;
      }
    }
    return found;
  };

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
    while (start > cursor && whitespace(view[start - 1])) start--;
    // A line the gap takes whole that broke off a paragraph (or that an HTML
    // block read as a paragraph ended at), when the line after the gap broke
    // off none (it would go on with that paragraph) or would be its setext
    // underline, and is not blank. Or that broke off a paragraph in no more
    // containers than the line after the gap stays in, when that line opens
    // an item that cannot interrupt a paragraph (`weak`).
    // Or a line end in the gap where text is kept apart (see above).
    let apartAt = -1;
    for (let q = start; q < end && apartAt < 0; q++) if (marks[q] & APART) apartAt = q;
    let breakOff = apartAt >= 0;
    let separatorLine = apartAt >= 0 ? separators.get(apartAt) : undefined;
    const item = lineStart >= 0 ? weak.get(lineStart) : undefined;
    if (!breakOff && end < n && lineStart >= 0 &&
        (!interrupts[lineStart] || item || underlineLike[lineStart] || asText[lineStart]) &&
        !blankFrom(end)) {
      const any = !interrupts[lineStart] || underlineLike[lineStart] || asText[lineStart];
      let from = start === 0 || text[start - 1] === "\n" ? start : -1;
      for (let q = start; q < end && !breakOff; q++) {
        if (text[q] !== "\n") continue;
        const paragraph = any ? undefined : broke.get(from);
        if (from >= 0 && (any ? interrupts[from] || ended[from] : paragraph && item && paragraph.depth <= item.stays &&
            textBefore(from) > textBefore(paragraph.start) &&
            (!item.quote || (paragraph.container !== undefined && item.quote.seq <= paragraph.container.seq &&
              paragraph.container.seq < item.quote.closed)))) {
          breakOff = true;
          if (!any) separatorLine = item!.separator;
        }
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
      // A code block's own line end just before the gap is already emitted; count it.
      const kept = endBreaks;
      const want = Math.min(2, Math.max(kept + beforeBreaks, most, stretch, 1, breakOff ? 2 : 0));
      const left = lineStart >= 0 ? leftOpen(start, lineStart, indent, end, lineBreak && want === 2) : undefined;
      if (lineBreak) {
        const newline = (before + after).includes("\r\n") ? "\r\n" : "\n";
        if (left) {
          // A container the gap's lines left stays closed: a blockquote at a
          // blank line in the containers it is in; a list item at a line of
          // their own outside it (a zero-width space), after a blank line
          // where a paragraph would take that line in, and before one (the
          // line after the gap starts afresh, as it did).
          let piece = kept === 0 ? newline : "";
          if (left.quote) {
            if (kept < 2) piece += left.blank + newline;
          } else {
            if (left.paragraph && kept < 2) piece += left.blank + newline;
            piece += left.prefix + ZWSP + newline + left.blank + newline;
          }
          emit(piece + indent);
        } else {
          const lead = Math.max(0, want - kept);
          // A blank line that keeps text apart holds its blockquote markers.
          emit(separatorLine !== undefined && lead > 0 ? newline.repeat(lead - 1) + separatorLine + newline + indent :
            newline.repeat(lead) + indent);
        }
      } else if (start === 0 || text[start - 1] === "\n" || dropped[start - 1]) {
        // Where a line's text starts (after code, or indentation dropped
        // above), the whitespace after a removal would indent it, into code;
        // the line's own indentation before the removal stays (it keeps the
        // line in its list items).
        emit(before);
      } else if (quoteMarkers[start - 1]) {
        // Right after a blockquote marker a line keeps only its own space.
        emit(before);
      } else if (before === "" && after === "") {
        // Two characters the removal brings together (see above).
        if (!tail.endsWith(ZWSP) && ((!rawHtml[end] && text[start - 1] === "`" && text[end] === "`") ||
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
  return { text: pieces.join("") };
}
