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
export function stripAttachedAudioMarkup(text: string): string {
  // A parallel mask lets tag matching cross lines without touching Markdown code.
  const protectedChars = new Uint8Array(text.length);
  let fence: { char: string; length: number; quoteDepth: number } | undefined;
  let offset = 0;
  let tagQuote: string | undefined;
  // An indented code block cannot interrupt a paragraph or an HTML block, so an
  // indented line is code only at the start, after a blank line, after code, or
  // after a heading (an indented <source> inside a player is still the player).
  let codeMayStart = true;
  for (const line of text.match(/[^\n]*\n|[^\n]+$/g) ?? []) {
    const rawBody = line.replace(/\r?\n$/, "");
    const quotePrefix = rawBody.match(/^(?: {0,3}> ?)+/)?.[0] ?? "";
    const quoteDepth = quotePrefix.match(/>/g)?.length ?? 0;
    const body = rawBody.slice(quotePrefix.length);
    // A quoted fence ends when its blockquote ends. In a fence, a closer
    // with extra quote markers is literal text, not a closing fence.
    if (fence && quoteDepth < fence.quoteDepth) fence = undefined;
    const marker = body.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    const inFence = !!fence;
    let fenceMarker = false;
    if (fence && quoteDepth === fence.quoteDepth && marker && marker[1][0] === fence.char &&
        marker[1].length >= fence.length && /^\s*$/.test(marker[2])) {
      fence = undefined;
      fenceMarker = true;
    } else if (!fence && marker && !(marker[1][0] === "`" && marker[2].includes("`"))) {
      fence = { char: marker[1][0], length: marker[1].length, quoteDepth };
      fenceMarker = true;
    }
    const blank = !/\S/.test(body);
    if (blank) tagQuote = undefined;
    let columns = 0;
    for (const char of body) {
      if (char === " ") columns++;
      else if (char === "\t") columns += 4 - columns % 4;
      else break;
      if (columns >= 4) break;
    }
    const indentedCode: boolean = !blank && codeMayStart && tagQuote === undefined && columns >= 4;
    const codeLine: boolean = inFence || fenceMarker || indentedCode;
    if (codeLine) {
      protectedChars.fill(1, offset, offset + line.length);
    } else {
      // Continuation lines of a player tag are HTML, even when indented.
      let i = 0;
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
    codeMayStart = blank || codeLine || /^ {0,3}#{1,6}(?:\s|$)/.test(body) ||
      /^ {0,3}(?:=+|-+)\s*$/.test(body) || /^ {0,3}(?:(?:\*\s*){3,}|(?:-\s*){3,}|(?:_\s*){3,})$/.test(body);
    offset += line.length;
  }

  const removed = new Uint8Array(text.length);
  // HTML tags bind before backticks in their attributes. Code spans cannot
  // cross a blank line; escapes are meaningful only outside a code span.
  for (let i = 0; i < text.length;) {
    if (protectedChars[i]) { i++; continue; }
    if (text[i] === "\\" && i + 1 < text.length && /[!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~]/.test(text[i + 1])) {
      i += 2;
      continue;
    }
    if (text[i] === "<") {
      if (text.startsWith("<!--", i)) {
        const end = text.indexOf("-->", i + 4);
        i = end < 0 ? text.length : end + 3;
        continue;
      }
      const raw = /^<(script|style|textarea)(?=[\s/>])/i.exec(text.slice(i));
      if (raw) {
        const closing = new RegExp(`</\\s*${raw[1]}\\s*>`, "gi");
        closing.lastIndex = i + raw[0].length;
        const end = closing.exec(text);
        i = end ? closing.lastIndex : text.length;
        continue;
      }
      const start = /^<\s*(?:\/\s*)?([a-z][a-z0-9-]*)(?=[\s/>])/i.exec(text.slice(i));
      if (start) {
        let end = i + start[0].length;
        let quote = "";
        for (; end < text.length && end - i < 2000 && !protectedChars[end]; end++) {
          if (text[end] === "\n" && /^\n[ \t\r]*\n/.test(text.slice(end))) break;
          const char = text[end];
          if (quote) { if (char === quote) quote = ""; }
          else if (char === '"' || char === "'") quote = char;
          else if (char === ">" || char === "<") break;
        }
        if (end - i < 2000 && text[end] === ">" && !protectedChars[end]) {
          if (/^(?:audio|source|track)$/i.test(start[1])) removed.fill(1, i, end + 1);
          i = end + 1;
          continue;
        }
      }
    }
    if (text[i] !== "`") { i++; continue; }
    let end = i;
    while (text[end] === "`" && !protectedChars[end]) end++;
    const length = end - i;
    let close = end;
    while (close < text.length && !protectedChars[close]) {
      if (text[close] === "\n" && /^\n(?:[ \t\r]*\n| {0,3}(?:#{1,6}(?:\s|$)|`{3}|~{3}|>|(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})(?:\r?\n|$)))/.test(text.slice(close))) break;
      if (text[close] !== "`") { close++; continue; }
      let runEnd = close;
      while (text[runEnd] === "`" && !protectedChars[runEnd]) runEnd++;
      if (runEnd - close === length) {
        protectedChars.fill(1, i, runEnd);
        end = runEnd;
        break;
      }
      close = runEnd;
    }
    i = end;
  }

  const mask = text.split("").map((char, i) => protectedChars[i] ? "\0" : char).join("");
  // Remove only empty wrappers that actually contained removed player markup.
  let view = mask.split("").map((char, i) => removed[i] ? "\x01" : char).join("");
  // The control marker exists only in this temporary view.
  // eslint-disable-next-line no-control-regex
  const wrapper = /<\s*(p|figure|div|center|span)\b(?:[^<>"'\0\x01]|"[^"\0\x01]*"|'[^'\0\x01]*')*>[\s\x01]*<\s*\/\s*\1\s*>/gi;
  let changed: boolean;
  let passes = 0;
  do {
    changed = false;
    for (const match of view.matchAll(wrapper)) {
      if (!match[0].includes("\x01")) continue;
      removed.fill(1, match.index, match.index + match[0].length);
      changed = true;
    }
    if (changed) view = mask.split("").map((char, i) => removed[i] ? "\x01" : char).join("");
  } while (changed && ++passes < 8);

  if (!removed.includes(1)) return text;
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
    let start = first;
    while (start > cursor && whitespace(view[start - 1])) start--;
    const end = scan;
    result += text.slice(cursor, start);
    const before = view.slice(start, first);
    const after = view.slice(last + 1, end);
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
