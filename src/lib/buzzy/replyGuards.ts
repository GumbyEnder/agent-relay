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
 *     only be cited from a page someone read;
 *   - stripUnreadCitations: a trailing citation LINE naming a page the turn never
 *     had is removed — the same rule's second half.
 */

/**
 * Remove a mangled citation path fragment such as
 *   Source)/07:_Accounting_Applications/7.04:_Invoicing_-_Terms_of_Payment_and_Cash_Discounts
 * (H-47 Daily E2E #20887). A half-remembered link from the model has no `Source:`
 * colon and no `https://` URL left in it, so neither `SOURCE_LINE` nor `URL_IN_LINE`
 * (nor `urlsIn`) recognises it and both citation strippers pass it as prose.
 * Only the literal `Source)` / `Source]` (+ optional `(` / `[` wrapper) glued to a
 * space-free URL path is removed, and never inside code blocks or inline code.
 */
export function stripMangledCitationPaths(text: string): string {
  const body = String(text || "");
  if (!/sources?\s*[)\]]\s*\//i.test(body)) return body;
  const code = codeRanges(body);
  const re = /[ \t]*(?:\(\s*|\[\s*)?\bSources?(?:\*\*)?\s*[)\]][ \t]*\/[^\s<>"'`)\]]+/gi;
  let out = "";
  let last = 0;
  for (const m of body.matchAll(re)) {
    const start = m.index ?? 0;
    const token = m[0];
    const end = start + token.length;
    if (code.some(([a, b]) => start >= a && end <= b)) continue;
    // Keep sentence punctuation that closed the fragment ("$500." keeps its dot).
    const tailPunct = (token.match(/[.,;:]+$/)?.[0]) ?? "";
    out += body.slice(last, start) + tailPunct;
    last = end;
  }
  if (!last) return body;
  return (out + body.slice(last)).replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Remove an internal "CITE:" marker the model copied out of its instructions. The
 * URL that follows is kept — it is the citation, and the person needs it.
 */
export function stripCitationMarkers(text: string): string {
  return stripMangledCitationPaths(text)
    .replace(/\bCITE:[ \t]*/gi, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * CR-56 follow-up (room 14983) — a count of discrete things is a whole number.
 *
 * A "how many …" turn goes through the calculator, which returns the exact
 * quotient: 400 / (7 - 1.45) = 72.0720720720721, and the answer a person needs is
 * 73 loaves. The model was repeating the quotient ("You need to sell
 * 72.0720720720721 loaves"), so the ceiling is written here, after the tool has
 * already decided the number.
 *
 * Room 14989 — the first version replaced every bare copy of the floor integer,
 * so "About 72.07 loaves, call it 72." became "…, call it 73." and a reply that
 * mentions the same figure for another reason was rewritten too. It is narrowed
 * to two shapes:
 *   1. the quotient itself, however many of its decimals the model wrote —
 *      72.0720720720721, 72.07, 72.0. Only a prefix of THIS quotient's decimals
 *      counts: "72.5 kg" is a different number and is left alone;
 *   2. a bare floor integer, only when the reply carries no decimal form of the
 *      quotient at all (the model rounded down by itself and wrote just "72") and
 *      the integer is not hedged ("about 72", "call it 72", "~72"). Those are the
 *      model's own rounding words, and rewriting half of them makes a reply argue
 *      with itself.
 */
export function wholeCountAnswer(text: string, value: number): string {
  const body = String(text || "");
  if (!Number.isFinite(value) || Number.isInteger(value) || value <= 0) return body;
  const whole = String(Math.ceil(value));
  const floorInt = Math.floor(value);
  const fraction = String(value).includes(".") ? String(value).split(".")[1] : "";
  // (?<![\d.,]) keeps "172" and "1,072" from being read as "72"; (?![\d]) the same
  // on the right. The tail eats "72.0720720720721" and "72.07" whole.
  const quotient = new RegExp(`(?<![\\d.,])${floorInt}\\.(\\d+)(?![\\d])`, "g");
  const out = body.replace(quotient, (hit: string, decimals: string) =>
    fraction.startsWith(decimals) ? whole : hit,
  );
  if (out !== body) return out; // the quotient was named: leave the prose's own rounding alone
  const hedged = /(?:about|around|roughly|approximately|approx\.?|call it|say|nearly|almost|just under|give or take|~)\s*$/i;
  const bare = new RegExp(`(?<![\\d.,])${floorInt}(?![\\d.,])`, "g");
  return body.replace(bare, (hit: string, offset: number) =>
    hedged.test(body.slice(Math.max(0, offset - 16), offset)) ? hit : whole,
  );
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
 * Used to build the allow-list for `stripUnreadCitations`: the pages this turn was
 * given, the owner's own words, and what a tool returned.
 */
export function urlsIn(text: string | null | undefined): string[] {
  const found = String(text || "").match(/https?:\/\/[^\s<>"')\]]+/gi) ?? [];
  return found.map((u) => u.replace(/[.,;:!?]+$/, ""));
}

/** A line that offers a citation: "Source: …", "**Sources:** …", "- Source: …". */
const SOURCE_LINE = /^\s*(?:[-*]\s+)?(?:\*\*|__)?sources?(?:\*\*|__)?\s*:\s*(.*)$/i;
/** A line that is only a link, e.g. a bullet under a bare "Sources:". */
const URL_LINE = /^\s*(?:[-*]\s+)?<?(https?:\/\/[^\s<>"']+)>?\s*$/i;
/** Punctuation and glue that carry no meaning of their own between links. */
const LIST_GLUE = /[\s,;]|\band\b|\bor\b/gi;
const URL_IN_LINE = /https?:\/\/[^\s<>"')\]]+/gi;
/** A markdown link `[…](…)`, with any sentence punctuation the model put directly
 *  after it. A bare URL's trailing "." is consumed by URL_IN_LINE's char class;
 *  the linked form's "." sits OUTSIDE the closing paren, and leaving it made
 *  proseOf() non-empty so an unearned "Source: [x](url)." line survived on the
 *  period alone (room 17302, hold item 2 on #824). */
const MARKDOWN_LINK = /\[[^\]]*\]\([^)]*\)[.,;:!?]*/g;
/** Bold markers. A Source label is often bolded (`**Source:**`); once the link is
 *  gone the leftover `**` must not read as prose, or the line survives (room 17260). */
const MARKDOWN_EMPHASIS = /\*\*|__/g;

/** File extensions a "(Source: …)" note may name that are NOT web pages — the
 *  person's own file, never an invented citation (room 17302 hold item 1:
 *  "qa-table-2026.csv" and "sales.csv" are must-stay). */
const NOTE_FILE_EXTENSION = new Set([
  "csv", "tsv", "txt", "pdf", "doc", "docx", "xls", "xlsx", "ppt", "pptx", "odt", "ods", "rtf", "epub",
  "md", "json", "xml", "yaml", "yml", "toml", "ini", "cfg", "log", "env",
  "png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "ico", "heic",
  "mp3", "wav", "m4a", "aac", "ogg", "flac", "mp4", "mov", "webm", "mkv", "avi",
  "zip", "gz", "tgz", "tar", "rar", "7z", "sqlite", "db",
  "html", "htm", "css", "js", "mjs", "cjs", "ts", "tsx", "jsx", "py", "rb", "go", "rs", "java", "c", "h", "cpp", "sh", "ps1",
  "eml", "msg", "vcf", "ics",
]);

/** Strip ** / __ emphasis markers (and the whitespace beside them) from the
 *  edges of a captured note. Markdown bold can close on either side of the
 *  colon — "(**Source:** x.com)", "(**Source: x.com**)", "(__Source:__ x.com)"
 *  — so the captured text can still carry markers the hostname test below
 *  would choke on (room 17350: "**" is not a valid hostname label, so the
 *  invented citation survived). Both the label AND the note text can carry
 *  markers ("**Source:** **x.com**"), so one pass leaves the second run at an
 *  edge; repeat until the string stops changing (room 17364). Every changing
 *  pass removes a marker, so the loop ends. */
function stripNoteEmphasis(raw: string): string {
  let out = raw;
  for (;;) {
    const next = out
      .replace(/^\s*(?:\*\*|__)+\s*/, "")
      .replace(/\s*(?:\*\*|__)+\s*$/, "")
      .trim();
    if (next === out) return out;
    out = next;
  }
}

/**
 * Does an inline "(Source: …)" note name a web page? Only then is it an invented
 * citation on a turn that read none: an http(s) URL, or a hostname whose last
 * label is not a file extension. "Table 2", "my previous answer" and "your file"
 * have no hostname at all; "qa-table-2026.csv" has one that ends in an extension.
 * Emphasis markers around a bold label are stripped first — they are label
 * syntax, not note content (room 17350).
 */
function isWebPageNote(raw: string): boolean {
  const inner = stripNoteEmphasis(raw);
  if (!inner) return false;
  if (/^https?:\/\//i.test(inner)) return true;
  const host = inner.split(/[/?#\s]/)[0]!;
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i.test(host)) return false;
  const tld = host.slice(host.lastIndexOf(".") + 1).toLowerCase();
  return /^[a-z]{2,}$/.test(tld) && !NOTE_FILE_EXTENSION.has(tld);
}

/** Ranges of `text` that are code: fenced blocks (a ``` / ~~~ line opens, a
 *  closing fence of the same character ends it; an unclosed fence protects the
 *  rest — the conservative direction) and inline `backtick` spans. */
function codeRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let pos = 0;
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let fenceStart = 0;
  for (const line of text.split("\n")) {
    const trimmed = line.replace(/^[ \t]+/, "");
    const fence = trimmed.match(/^(`{3,}|~{3,})/);
    if (fence) {
      if (fenceChar === null) {
        fenceChar = fence[1]![0]!;
        fenceLen = fence[1]!.length;
        fenceStart = pos;
      } else if (fence[1]![0] === fenceChar && fence[1]!.length >= fenceLen && trimmed === fence[1]) {
        ranges.push([fenceStart, pos + line.length]);
        fenceChar = null;
      }
    }
    pos += line.length + 1;
  }
  if (fenceChar !== null) ranges.push([fenceStart, text.length]);
  const spanRe = /(`+)[\s\S]*?\1/g;
  let m: RegExpExecArray | null;
  while ((m = spanRe.exec(text))) ranges.push([m.index, m.index + m[0].length]);
  return ranges;
}

/**
 * GAP-30 follow-up, narrowed after the 17302 review of #824: on a turn that read
 * no page, an inline "(Source: …)" note is narration the line scanner can never
 * see — mid-sentence it is not a line, and behind a leading "(" it fails
 * SOURCE_LINE, so the shape never reaches the prose check. But the first version
 * dropped EVERY parenthetical source note; a note only goes when it names a web
 * page (isWebPageNote), and code is never edited (codeRanges).
 *
 * Whitespace: the note's preceding whitespace goes with it (the standing rule),
 * and a note that OPENED its line takes the line's leading whitespace too —
 * otherwise "(Source: example.com) The margin…" leaves " The margin…" with a
 * stray leading space (17302). A line that still carries words keeps its line
 * break, so the words never fuse to the previous line.
 */
function dropWebPageNotes(text: string): string {
  const code = codeRanges(text);
  const inCode = (s: number, e: number) => code.some(([a, b]) => s >= a && e <= b);
  const noteRe = /\(\s*(?:\*\*|__)?sources?(?:\*\*|__)?\s*:\s*([^()]*?)\s*\)/gi;
  let out = "";
  let last = 0;
  for (const m of text.matchAll(noteRe)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (!isWebPageNote(m[1]!)) continue;
    if (inCode(start, end)) continue; // code is code, narration or not
    let from = start;
    while (from > 0 && /[ \t\r\n]/.test(text[from - 1]!)) from--;
    const lineBreak = text.lastIndexOf("\n", start - 1);
    const openedLine = /^\s*$/.test(text.slice(lineBreak + 1, start));
    let to = end;
    if (openedLine) {
      while (to < text.length && /[ \t]/.test(text[to]!)) to++;
      const restOfLine = to < text.length && text[to] !== "\n";
      if (restOfLine) {
        const nl = text.slice(from, start).lastIndexOf("\n");
        if (nl !== -1) from = from + nl + 1; // keep the line break
      } else if (from === 0 && to < text.length && text[to] === "\n") {
        to++; // a note-only first line takes its break with it
      }
    }
    out += text.slice(last, from);
    last = to;
  }
  return out + text.slice(last);
}

/**
 * Drop a citation LINE that names a page this turn never had (CR-41, room 13696: a
 * read_table answer ended `Source: https://docs.python.org/3/library/csv.html` — a
 * page nobody opened, on a turn whose only tool was the person's own CSV).
 *
 * The rule the product already states is "a figure may only be cited from a page
 * someone read"; `nameTheSource` enforces the other half of it (the page that WAS
 * read gets named). This is the half that removes an invented one.
 *
 * Narrow on purpose, after a review of the first version (room 13709):
 *   - only the last paragraph is looked at, and only a citation LINE goes: a
 *     `Source:` line holding nothing but links, or a bare-link bullet under one;
 *   - a line that starts `Source:` but carries prose ("Sources: I compared your
 *     sheet with … and the totals match") is answer text — left exactly as written;
 *   - lines after a citation line (a closing question, a bullet list) are kept, so a
 *     reply is never truncated;
 *   - a reply that would become empty is returned unchanged — the turn's own echo
 *     guard asks the model for prose, and fabricating an answer here would be worse;
 *   - a link is earned when the turn was given it: this turn's pre-pass block (the
 *     search results the prompt tells the model to cite), the owner's own words, or
 *     this turn's tool output. An earlier turn's link is NOT earned: the model may
 *     have invented it then, and repeating it is the same claim made twice.
 */
export function stripUnreadCitations(text: string, allowed: Array<string | null | undefined>): string {
  const bodyIn = String(text || "");
  if (!bodyIn.trim()) return bodyIn;
  // One normaliser for every path that compares links (devboardsgrok, room 14368 §1).
  const allow = new Set<string>();
  for (const a of allowed) for (const u of urlsIn(a)) allow.add(pageKey(u));
  const earned = (u: string) => allow.has(pageKey(u));
  // GAP-30 follow-up (room 17260), narrowed after the 17302 review of #824: on a
  // turn that read no page, an inline "(Source: …)" note naming a WEB PAGE is
  // narration the line scanner can never see; a note naming the person's own
  // file, table or previous answer, and anything inside code, is not. Only
  // dropWebPageNotes goes, and only when no link could be earned at all; a turn
  // with evidence keeps its notes for the line logic. Stripping must not empty
  // the reply — the same rule as the citation-only guard at the end.
  const withoutNotes = allow.size === 0 ? dropWebPageNotes(bodyIn) : bodyIn;
  const body = withoutNotes.trim() ? withoutNotes : bodyIn;
  /** The line's own words, once its links and the glue between them are removed.
   *  A markdown link `[…](…)` is link content, label and target both: URL_IN_LINE
   *  stops at the closing paren and left `[label]()` behind, which read as prose
   *  and kept GAP-30's model-written `Source: [marketingmargin.com](https://…)`
   *  verbatim on a turn that read no page (room 17260). */
  const proseOf = (s: string) => s.replace(MARKDOWN_LINK, "").replace(MARKDOWN_EMPHASIS, "").replace(URL_IN_LINE, "").replace(LIST_GLUE, "").trim();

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

  const kept: string[] = [];
  for (const line of block) {
    const m = line.match(SOURCE_LINE);
    if (m) {
      const rest = m[1]!;
      if (!urlsIn(rest).length) { kept.push(line); continue; } // bare "Sources:" — its children decide
      if (proseOf(rest) !== "") { kept.push(line); continue; } // prose with a link in it is answer text
      if (urlsIn(rest).some(earned)) kept.push(line); // the turn had this page: leave it as written
      continue;
    }
    const um = line.match(URL_LINE);
    if (um) {
      if (earned(um[1]!)) kept.push(line);
      continue;
    }
    kept.push(line); // answer text after the citation (a closing question, a bullet list)
  }

  // A "Sources:" header left holding no link at all is not a citation: drop it.
  const dropEmptyHeaders = (ls: string[]) =>
    ls.filter((l, i) => {
      if (!SOURCE_LINE.test(l) || urlsIn(l).length > 0) return true;
      return ls.slice(i + 1).some((n) => URL_LINE.test(n));
    });
  const keptBlock = dropEmptyHeaders(kept);
  if (keptBlock.length === block.length && keptBlock.every((l, i) => l === block[i])) return body;

  // Rebuild in place: the lines before the citation keep their own line breaks, and
  // so do the ones after it — only the citation line itself is gone.
  const newTail = [...lines.slice(0, firstCited), ...keptBlock].join("\n").trimEnd();
  const out = !newTail ? head.trimEnd() : head ? `${head.trimEnd()}\n\n${newTail}` : newTail;
  // Never hand back an empty reply: a citation-only answer is left for the turn's
  // own echo guard, which asks the model for prose.
  return out.trim() === "" ? body : out;
}

/**
 * A live number the turn never checked (CR-41 fifth pass, room 14060).
 *
 * Signed-in QA of the #661 landing, case G — "Read my quote.csv and compare it against
 * BTC now." — replied:
 *
 *   "The current price of Bitcoin (BTC) is $95,000.00, as of December 6, 2026"
 *
 * with no URL and no search. The routing fix above is what makes that turn search in
 * the first place; this is the backstop for every route nobody has thought of yet:
 * whatever the model does, a reply may not state a live market/world figure "as of
 * today/now" when the turn read no page and ran no search. It becomes one honest
 * sentence instead, and the rest of the reply is left exactly as written.
 */
export interface ReadPage {
  /** The page's final URL, as `read_web_page` reported it. */
  url: string;
  /** The body that was read. Absent or empty means "read, but nothing to check against". */
  text?: string | null;
}

export interface LiveFigureOptions {
  /**
   * The pages this turn actually READ, with the text that was read. The only source a
   * live figure may come from (CR-41 pass 9, room 14310): a search lead, a URL named in
   * the reply, or an "as reported by X" for a page nobody opened is not a source.
   */
  readPages?: ReadPage[];
  /**
   * URLs the turn had from the person themselves — a link they pasted, not the model's
   * own. These may stand as a citation LINE (they are the owner's material, the same
   * way `stripUnreadCitations` treats their message) but never as the source of a live
   * figure: a page the owner linked still has to be opened to have a number in it.
   */
  ownerUrls?: string[];
  /**
   * A web search ran this turn. It only picks the refusal sentence; `readPages` decides
   * whether a figure survives. Having something to cite is not citing it.
   */
  searchedThisTurn?: boolean;
}

/**
 * A world noun followed by one of these is not the world: it is a column, a card, a
 * section or a board the person already has. Sixth pass (room 14141 §a): the board
 * sentence "Today I moved 3.5 points of effort into the index card column." was
 * rewritten because "index" read as a market index and "3.5 points" as a reading, and
 * "Your markets section has 1,200 entries today." the same way through "markets".
 * A market index is "the S&P 500", "the index is up"; an index CARD is a place to hang
 * work. The structural word is the tell and it is the same list the pre-pass uses.
 */
const STRUCTURAL_AFTER =
  "(?!\\s+(?:card|cards|deck|decks|column|columns|panel|panels|tab|tabs|entry|entries|value|values|section|sections|page|pages|field|fields|table|tables|file|files|row|rows|record|records|item|items|count|counts|total|totals|level|levels|name|names|list|lists|board|boards|report|reports|folder|folders|ticket|tickets|plan|plans|tier|tiers|budget|budgets))";
/** Something whose value changes between turns. Column headings do not appear in replies. */
const LIVE_SUBJECT = new RegExp(
  `\\b(?:gold|silver|copper|oil|bitcoin|btc|ethereum|crypto(?:currency)?|stocks?|stock\\s+market|markets?|index|indices|s&p(?:\\s*500)?|nasdaq|dow(?:\\s+jones)?|ftse|nikkei|dax|exchange\\s+rate|interest\\s+rate|inflation|cpi|gdp|unemployment|weather|temperature|spot\\s+(?:price|rate))\\b${STRUCTURAL_AFTER}`,
  "i",
);
/**
 * The words that turn a noun into a quoted value: "<noun> is/at/trading/costs <figure>".
 * Sixth pass (room 14141 §a): a live figure has to sit in the same CLAUSE as its
 * subject, close enough that the sentence is quoting it. "Your quoted price is
 * $91,080 lower than the current Bitcoin price" names Bitcoin and a figure, but the
 * figure is arithmetic on the file's row, not a reading of the market.
 */
const VALUE_LINK =
  /\b(?:is|are|was|were|be|been|being|at|around|near|of|for|trading|trades|traded|selling|sells|sold|costs?|costing|priced|price|prices|going|goes|quoted|hits?|hit|opened|closed|opens?|stands?|standing|sits?|sitting|up|down|rose|rise|risen|fell|fall|fallen|gained|gains?|lost|loses?|declined?|decreased?|dropped|jumped|climbed|slipped|surged|now|today|tonight)\b|:/i;
/** How many words may sit between a live subject and its own figure. */
const MAX_GAP_WORDS = 5;
/**
 * A month name, whole. Spelled out because a prefix followed by `[a-z]*` is not a
 * month: "dec" + "lined" matched "declined", "dec" + "reased" matched "decreased"
 * and "mar" + "kets" matched "markets", so "Bitcoin declined 4,000 today." lost its
 * "4" to the date stripper and was left with ",000 today" — no figure, no guard
 * (re-stamp review, room 14107 §2a). Anchored names only; "sept" is still a month.
 */
const MONTH =
  "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";
/** "as of today", "as of December 6, 2026", "right now", "currently". */
const LIVE_RECENCY = new RegExp(
  `\\b(?:as\\s+of\\s+(?:today|now|tonight|this\\s+(?:morning|afternoon|evening|week|month)|(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:${MONTH})\\.?\\s+\\d{1,2},?\\s+\\d{4}|\\d{1,2}\\s+\\w+\\s+\\d{4})|right\\s+now|currently|today|tonight)\\b`,
  "i",
);
/** A number stated as fact: a currency amount, a thousands group, a decimal, or a
 * count with a unit ("points", "%", "degrees", "per ounce").
 *
 * NOT a bare integer. QA of 61ff0e30 (room 14074) ran twelve ordinary sentences
 * through this backstop and all twelve were rewritten, because `\b\d{2,}\b` counts
 * a date, a year, a row number, an index name and a room number as a market figure.
 * A market figure is written the way a market writes it — "$3,795.54", "48.20",
 * "1.2%", "210 points", "per ounce" — and "12" is never one.
 *
 * "degrees" is in the unit list because "The weather today is 72 degrees." is a
 * reading and was the one world sentence that got through (room 14141 §d).
 */
const LIVE_FIGURE =
  /[$€£¥]\s?\d|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+\.\d+\b|\b\d+(?:\.\d+)?\s*(?:[A-Za-z]{2,12}\s+)?(?:%|per\s?cent|points?|degrees?|°\s?[cf]?|fahrenheit|celsius|mph|km\/h|dollars?|cents?|euros?|pounds?|per\s+(?:ounce|oz|barrel|share|gram|kg|tonne|ton|pound|lb))/i;
/**
 * A year (1900–2099), a calendar date, or an index whose number is part of its
 * NAME — removed before the figure test, so "as of December 6, 2026",
 * "as it was in 2022" and "the S&P 500 is closed" are not readings.
 */
const YEAR_OR_INDEX = new RegExp(
  `\\b(?:19|20)\\d{2}\\b|\\b(?:${MONTH})\\.?\\s+\\d{1,2}(?:,?\\s+(?:19|20)\\d{2})?|\\b\\d{1,2}\\s+(?:${MONTH})\\.?\\b(?:\\s+(?:19|20)\\d{2})?|\\b\\d{1,2}\\/\\d{1,2}\\/(?:\\d{2}|(?:19|20)\\d{2})\\b|\\b(?:19|20)\\d{2}-\\d{1,2}-\\d{1,2}\\b|\\b(?:s\\s*&\\s*p|ftse|nikkei|russell|nasdaq|dow(?:\\s+jones)?)\\s*(?:500|100|225|2000|100)?\\b`,
  "gi",
);
/** The sentence with years, dates and index names taken out — what is left to judge. */
function withoutNamesAndDates(sentence: string): string {
  return sentence.replace(YEAR_OR_INDEX, " ");
}
/**
 * The sentence with calendar dates and years taken out, but index NAMES kept — the
 * subject test has to see "the S&P 500", whose number is part of its name and must not
 * read as its own figure. (`withoutNamesAndDates` blanks the name entirely: right for
 * "is there a figure at all?", wrong for "which world thing is this sentence about?".)
 */
const DATES_AND_INDEX_NUMBER = new RegExp(
  `\\b(?:19|20)\\d{2}\\b|\\b(?:${MONTH})\\.?\\b\\s+\\d{1,2}(?:,?\\s+(?:19|20)\\d{2})?|\\b\\d{1,2}\\s+(?:${MONTH})\\.?\\b(?:\\s+(?:19|20)\\d{2})?|\\b\\d{1,2}\\/\\d{1,2}\\/(?:\\d{2}|(?:19|20)\\d{2})\\b|\\b(?:19|20)\\d{2}-\\d{1,2}-\\d{1,2}\\b|\\b(s\\s*&\\s*p|ftse|nikkei|russell|nasdaq|dow(?:\\s+jones)?)\\s*(?:500|100|225|2000)\\b`,
  "gi",
);
function withoutDates(sentence: string): string {
  return sentence.replace(DATES_AND_INDEX_NUMBER, "$1").replace(/\s+/g, " ").trim();
}
/**
 * The reply already says it could not check: never rewrite honesty into a different
 * honesty. "I don't have live data, but gold was around $2,000 today" is the honest
 * half of that question and was being replaced by the guard's own sentence (room
 * 14107 §2b), so the hedge — don't/do not have live|current|real-time — counts here.
 */
const ALREADY_HONEST =
  /\b(?:couldn'?t|could not|can'?t|cannot|unable to|wasn'?t able|not able to|didn'?t check|did not check|no source|without a source|from memory)\b|\b(?:don'?t|do not|doesn'?t|does not)\s+have\s+(?:live|current|real[\s-]?time)\b/i;
/**
 * The number came out of the owner's own file — the only other real source. A file
 * name anywhere in the paragraph counts (see rewriteUnverifiedLiveFigures), and so
 * does a row of it: "Row 3 shows gold at 3,795.54" is the file talking.
 *
 * "the table" alone is NOT a file (room 14107 §2c): "Per the table, gold is currently
 * $3,795." names no file the turn read, and a bare definite article is how a made-up
 * price gets dressed up. A named file, or their/your own table, is what counts.
 */
const ATTRIBUTED_TO_THEIR_FILE =
  /\b(?:your|their|my)\s+(?:file|csv|spreadsheet|sheet|table|document|pdf|export)\b|\brows?\s+(?:\d+|shows?|says?|reads?|lists?|has|had)\b|\b[A-Za-z0-9_.&%-]+\.(?:csv|xlsx?|tsv|txt|pdf|docx?|pptx?)\b/i;
/** What the person reads instead of an unverified number. */
export const UNVERIFIED_LIVE_FIGURE =
  "I couldn't check that live figure — nothing came back with a source this turn, so I won't quote a number from memory.";
/**
 * What the person reads when the turn DID look (a search ran, or a page was read) and
 * the reply still named no source. The sentence above would be a lie on that turn —
 * leads did come back — so the refusal says what is actually true: the figure has no
 * source the reply can name (room 14249, case G).
 */
export const UNVERIFIED_LIVE_FIGURE_NO_SOURCE =
  "I couldn't confirm that live figure from a source I can name this turn, so I won't quote a number from memory.";

/** The host of a URL, lower-cased and without a leading www. — what a reply names. */
function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
}

/**
 * A figure as a comparable key: commas and currency symbols out, decimals normalised
 * (CR-41 pass 9, room 14310). "$48,544.53", "48544.53" and "48544.530" are one
 * number; "$95,000.00" and "95000" are one number. Nothing here rounds to a whole
 * unit — a body that says 3,788.90 does not vouch for 3,789.
 */
export function figureKey(figure: string): string | null {
  // Commas are thousands separators only when they sit inside a 3-digit group. A token
  // that still holds a comma after that is a LIST ("1,2,3"), not a number — and it gets
  // no key at all, because a key taken from its first element would let a body's
  // "1,2,3" vouch for a reply's "$1.00" (devboardsgrok, room 14335 §3).
  const joined = String(figure)
    .replace(/(?<=\d),(?=\d{3}(?!\d))/g, "")
    // A comma that ENDS the token is punctuation, not part of the number (devboardsgrok,
    // room 14380). A body writes "Spot gold: $4,200, up 1% today" and a reply writes
    // "Gold is trading at $4,200 right now"; both number regexes end on `[\d,]*`, so the
    // body handed back "4,200," — a comma still inside it, so this function returned
    // null and the figure had no key at all. The page that stated the price then could
    // not vouch for it, and a correct, sourced $4,200 was refused. Only a TRAILING
    // comma goes: an inner one still means a list, and keeps getting no key below.
    .replace(/,+$/, "")
    .replace(/[\s_]/g, "");
  if (joined.includes(",")) return null;
  const digits = joined.match(/\d+(?:\.\d+)?/)?.[0];
  if (!digits) return null;
  // No rounding, ever (devboardsgrok, room 14335). `toFixed(2)` contradicted this
  // guard's own "nothing rounded" promise: EUR/USD 1.0842 and 1.0811 both keyed to
  // "1.08", $3,788.9049 and 3,788.8951 both to "3788.9", and "$0.004" keyed to "0" —
  // which matched almost any page. A key is the figure as written with only the
  // presentation removed: separators, whitespace, and trailing zeros after the point.
  const [whole, frac = ""] = digits.split(".");
  const trimmed = frac.replace(/0+$/, "");
  return trimmed ? `${whole}.${trimmed}` : whole;
}

/** Every number a body states, as figure keys. */
function figuresInBodies(pages: ReadPage[]): Set<string> {
  const out = new Set<string>();
  for (const page of pages) {
    const text = String(page?.text ?? "");
    if (!text) continue;
    for (const m of text.matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
      const key = figureKey(m[0]);
      if (key) out.add(key);
    }
  }
  return out;
}

/**
 * A figure, matched WHOLE. `LIVE_FIGURE` only has to answer "is there a figure here",
 * so its first alternative stops at the currency sign plus one digit — "$3" out of
 * "$3,788.90". Anything that wants the number itself (pass 9 compares it with a body)
 * needs the full token, or it would look for the number 3.
 */
const FIGURE_TOKEN =
  /[$€£¥]\s?\d[\d,]*(?:\.\d+)?|\b\d{1,3}(?:,\d{3})+(?:\.\d+)?\b|\b\d+\.\d+\b|\b\d+(?:\.\d+)?\s*(?:[A-Za-z]{2,12}\s+)?(?:%|per\s?cent|points?|degrees?|°\s?[cf]?|fahrenheit|celsius|mph|km\/h|dollars?|cents?|euros?|pounds?|per\s+(?:ounce|oz|barrel|share|gram|kg|tonne|ton|pound|lb))/gi;

/** Every live figure a sentence states, as written — whole numbers, not prefixes. */
function figuresInSentence(sentence: string): string[] {
  const judged = withoutNamesAndDates(sentence);
  // A fresh regex per call: `matchAll` inherits `lastIndex`, and the caller has just
  // run the shared global inside the sentence to find the subject's own figure.
  const token = new RegExp(FIGURE_TOKEN.source, "gi");
  return [...judged.matchAll(token)].map((m) => m[0]);
}

/**
 * Query parameters that name the campaign, never the page (devboardsgrok, room 14368).
 * They are the only part of a query a citation may drop: `?id=1` and `?id=2` are two
 * different pages, and treating them as one would let a link to the wrong row stand.
 */
const TRACKING_PARAM =
  /^(?:utm_[a-z_]+|gclid|fbclid|msclkid|yclid|dclid|mc_cid|mc_eid|igshid|_hsenc|_hsmi|spm|scid|ref_src|ref_url)$/i;

/** Hosts that are our own surface: a link there is navigation, never a citation. */
function isOwnSurface(url: string): boolean {
  const host = hostOf(url);
  return host === "localhost" || host === "127.0.0.1" || host === "::1" || /(^|\.)(beezilla\.net|devboards\.ai)$/.test(host);
}

/**
 * The URL of a page, normalised for comparison — ONE normaliser for every path that
 * compares links (devboardsgrok, room 14368 §1).
 *
 * Scheme, `www.`, a trailing slash and a fragment are presentation: a redirect or a
 * store link that differs only in those is the page that was read. A query is NOT
 * presentation (room 14368 §2): `?id=1` and `?id=2` are different pages, so the query
 * is kept as written — minus tracking parameters, which name a campaign, not a page.
 * The host is lower-cased because hosts are case-insensitive; the path and the query
 * values are left as written because they are not.
 */
function pageKey(url: string): string {
  const raw = String(url || "").trim();
  try {
    const u = new URL(raw);
    const host = u.hostname.replace(/^www\./i, "").toLowerCase();
    const port = u.port && u.port !== "80" && u.port !== "443" ? `:${u.port}` : "";
    const path = u.pathname.replace(/\/+$/, "");
    const params = [...u.searchParams.entries()]
      .filter(([k]) => !TRACKING_PARAM.test(k))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const query = params.length ? `?${params.map(([k, v]) => `${k}=${v}`).join("&")}` : "";
    return `${host}${port}${path}${query}`;
  } catch {
    return raw.replace(/\/+$/, "").toLowerCase();
  }
}

/**
 * Split a reply into lines and keep only the citation lines `backed` accepts.
 *
 * One walk, two policies: `dropAllCitationLines` backs nothing (no page was read),
 * `dropUnbackedCitationLines` backs a page by the reply's remaining numbers. Only a
 * line that is nothing but citation goes — same narrowing as `stripUnreadCitations`:
 * prose that happens to carry a link is answer text.
 */
function trimCitationLines(text: string, backed: (url: string) => boolean): string {
  const proseOnly = (s: string) => s.replace(URL_IN_LINE, "").replace(LIST_GLUE, "").trim();
  return String(text || "")
    .split("\n")
    .map((line) => {
      const m = line.match(SOURCE_LINE);
      if (m) {
        const rest = m[1]!;
        const urls = urlsIn(rest);
        if (!urls.length || proseOnly(rest) !== "") return line;
        const kept = urls.filter(backed);
        if (kept.length === urls.length) return line;
        if (!kept.length) return "";
        return `${line.slice(0, line.length - rest.length)}${kept.join(", ")}`;
      }
      const um = line.match(URL_LINE);
      if (um && urlsIn(line).length) return backed(urlsIn(line)[0]!) ? line : "";
      return line;
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Drop a citation line naming a page this turn never opened (CR-41 pass 9 follow-up).
 *
 * The number can be honest and the citation still decoration: a figure that IS in a
 * read body, sitting under `Source: <a lead the turn never opened>`, is the same
 * unearned credit one line lower. Pass 9 only settled lines after a claim was
 * rewritten, so a reply that needed no rewrite kept them. The rule is the same one
 * the sentence guard already uses — a URL is a citation only when the turn had it.
 *
 * A redirect or a store link that differs only in scheme/www/trailing slash/query is
 * still the page that was read, so the comparison normalises those away.
 */
function dropUnreadCitationLines(text: string, readPages: ReadPage[], ownerUrls: string[] = []): string {
  // pageKey keeps an identifying query and drops tracking parameters, so a link to
  // `?id=2` does not stand on a page that was read at `?id=1` (room 14368 §2), and a
  // store link that differs only in `?utm_source=` still does.
  const had = [...readPages.map((p) => p.url), ...ownerUrls].map((u) => pageKey(u));
  if (!had.length) return dropAllCitationLines(text);
  const allowed = new Set(had);
  return trimCitationLines(text, (url) => allowed.has(pageKey(url)));
}

/**
 * Drop citation lines that no page this turn read actually backs (CR-41 pass 9).
 *
 * The visible half of "only a read page counts as a source": once the live claim is
 * replaced, a `Source:` line naming a page whose body never stated the figure is the
 * same decorative citation the guard just removed, one line lower — G's 07:57 reply
 * ended with coindesk (a lead) and coinmarketcap (read, but $95,000 is not in it).
 */
function dropUnbackedCitationLines(
  text: string,
  readPages: ReadPage[],
  numbers: Set<string>,
  prose: string,
  ownerUrls: string[] = [],
): string {
  if (!readPages.length) return dropAllCitationLines(text);
  const owner = new Set(ownerUrls.map((u) => pageKey(u)));
  const byUrl = new Map(readPages.map((p) => [pageKey(p.url), p]));
  const backed = (url: string): boolean => {
    // A link the person pasted is their own material: the line may stand even though
    // the turn did not open it. It is still not a source for a live figure.
    if (owner.has(pageKey(url))) return true;
    const page = byUrl.get(pageKey(url));
    if (!page) return false;
    // With no figure left to source, the line stands only if the reply's own words
    // still point at that page: otherwise it is a citation under a refusal.
    if (numbers.size === 0) {
      return urlsIn(prose).some((u) => pageKey(u) === pageKey(page.url)) || prose.toLowerCase().includes(hostOf(page.url));
    }
    return [...figuresInBodies([page])].some((k) => numbers.has(k));
  };
  return trimCitationLines(text, backed);
}

/** No read page at all: every pure-link citation line goes. */
function dropAllCitationLines(text: string): string {
  return trimCitationLines(text, () => false);
}

/**
 * Remove one unearned link from a sentence, with the glue that introduced it.
 *
 * A link in prose arrives in one of two shapes, and both read as "this is where the
 * number came from": a parenthetical — `(https://www.kitco.com/charts/gold)` or
 * `(kitco: https://…)` — or a bare URL after a comma or a dash. The parenthetical goes
 * whole (a bare "(kitco)" left behind still credits a page nobody opened); a bare link
 * takes the separator that glued it in, so the sentence survives without a hole.
 */
function removeInlineLink(piece: string, url: string): string {
  const esc = url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // `(URL)`, `(kitco: URL)`, `[URL]` — a group that is the link and at most a short label.
  const group = new RegExp(`\\s*[([{]\\s*(?:[A-Za-z][\\w.'’-]*(?:\\s+[A-Za-z][\\w.'’-]*){0,3}\\s*[:,-]?\\s*)?<?${esc}>?\\s*[)\\]}]`, "i");
  const withGroup = piece.replace(group, "");
  if (withGroup !== piece) return withGroup;
  const bare = new RegExp(`(?:\\s*[,;:]\\s*|\\s+[-–—]\\s+|\\s+)?<?${esc}>?[.,;:]?`, "i");
  return piece.replace(bare, "");
}

/** Tidying left by a removed link: doubled spaces, " ,", "()" and the like. */
function tidyAfterLinkRemoval(s: string): string {
  return s
    .replace(/\(\s*\)|\[\s*\]/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/([([])\s+/g, "$1")
    .replace(/\s+(\)|\])/g, "$1")
    .replace(/\s+,/g, ",");
}

/**
 * Drop a link in PROSE that names a page this turn never opened (CR-41 follow-up, room
 * 14364/14365: D and F each wrote `5:24 a.m. ET (https://www.kitco.com/charts/gold)`
 * about a page none of the three turns read — the same decorative citation as a
 * `Source:` line, one line up).
 *
 * Narrow on purpose, because prose links are also navigation:
 *   - only a turn that READ something has a standard to judge by; with no read page and
 *     no owner link, this does nothing (the figure guard has already spoken);
 *   - a link is earned when this turn read that page, when the person gave it, or when it
 *     points at our own surface — `/buzzy/library` and a document link are the product
 *     handing work back, not a claim about the world;
 *   - a link is judged only in a sentence that also states a figure. "Full report:
 *     https://…" carries no number, so it vouches for nothing and is left alone;
 *   - the page's identity is the pageKey, so `?id=2` does not stand on a read `?id=1`.
 */
function stripUnreadInlineLinks(text: string, opts: LiveFigureOptions): string {
  const read = new Set((opts.readPages ?? []).filter((p) => p && p.url).map((p) => pageKey(p.url)));
  const owner = new Set((opts.ownerUrls ?? []).map((u) => pageKey(u)));
  if (!read.size && !owner.size) return text; // nothing was opened this turn: no read set to judge
  const earned = (u: string) => read.has(pageKey(u)) || owner.has(pageKey(u)) || isOwnSurface(u);
  let changed = false;
  const out = String(text || "")
    .split(/(\n+)/)
    .map((line, k) => {
      if (k % 2 === 1) return line;
      const pieces = splitSentences(line);
      for (let j = 0; j < pieces.length; j += 2) {
        const piece = pieces[j] ?? "";
        if (!piece.trim()) continue;
        // A figure is what a link vouches for. No figure, no claim to police.
        if (!new RegExp(FIGURE_TOKEN.source, "i").test(piece)) continue;
        const unearned = urlsIn(piece).filter((u) => !earned(u));
        if (!unearned.length) continue;
        let next = piece;
        for (const url of unearned) next = removeInlineLink(next, url);
        if (next !== piece) {
          pieces[j] = tidyAfterLinkRemoval(next);
          changed = true;
        }
      }
      return pieces.join("");
    })
    .join("");
  return changed ? out : text;
}

/** A file reference — the same shapes ATTRIBUTED_TO_THEIR_FILE accepts, without the
 * sentence-wide test: "<filename>", "your quote.csv", "your sheet", "the row", "row 3".
 *
 * The possessive form comes FIRST because `^` anchoring is what decides an attribution:
 * `according to your quote.csv` puts the possessive in front of the filename, and an
 * alternative that only matches a filename at the start of the object read that as
 * "somebody other than the file said it" (CR-41 pass 11 review, room 14883 §1). */
const FILE_REFERENCE =
  "(?:(?:the|your|their|my|our)\\s+[A-Za-z0-9_.&%-]+\\.(?:csv|xlsx?|tsv|txt|pdf|docx?|pptx?)\\b|(?:the|your|their|my|our)\\s+(?:file|csv|spreadsheet|sheet|table|document|pdf|export|rows?|list)\\b|rows?\\s+\\d+\\b|[A-Za-z0-9_.&%-]+\\.(?:csv|xlsx?|tsv|txt|pdf|docx?|pptx?)\\b)";

/**
 * Phrases that hand the number to somebody else: "according to Kitco", "as reported by
 * gold.org", "data from the LBMA". CR-41 live on 2dca1219 (cases D/F): the market
 * sentence said "according to Kitco", the paragraph's first sentence named quote.csv,
 * and the file's credit covered it — "according to" was even listed as a reporting verb,
 * so the sentence read as the file talking and two replies shipped a price no page had
 * read. The same hole sits under "as reported by": any phrase that names a source is the
 * opposite of a file report, so the sentence loses the paragraph's credit and falls
 * through to "is this number in a body this turn read?".
 *
 * `FILE_REFERENCE` is the exception, and it is the object that matters, not the phrase:
 * "according to quote.csv" and "according to your sheet" say the FILE stated it.
 */
const ATTRIBUTION_PHRASE =
  /\b(?:according\s+to|as\s+reported\s+by|reported\s+by|quoted\s+by|published\s+by|sourced\s+from|data\s+from|figures?\s+from)\s+/gi;
/** …unless what follows it is the file itself. */
const ATTRIBUTION_TO_FILE = new RegExp(`^${FILE_REFERENCE}`, "i");

/**
 * "according to the file/sheet/spreadsheet" — the file the paragraph already named.
 *
 * CR-41 pass 11 review (room 14905 §3): FILE_REFERENCE accepts a definite article, so
 * `ATTRIBUTION_TO_FILE` read this as the file talking and did not veto it — but the
 * credit test that follows asks ATTRIBUTED_TO_THEIR_FILE (possessives only) and
 * REPORTS_THE_FILE (a verb), and this sentence has neither, so the paragraph's own row
 * was rewritten. The article is safe HERE because the credit is already gated on the
 * paragraph naming a file, and the nouns are the container words a named file wears.
 * "the table" stays out (room 14107): a table is not a file the turn read, and the
 * article on it is how a made-up price gets dressed up.
 */
const ATTRIBUTION_TO_THE_FILE =
  /\baccording\s+to\s+(?:the|this|that|our)\s+(?:file|sheet|spreadsheet|csv|document|pdf|export)\b/i;

/**
 * A speaker that is not the file, mid-sentence or at its start: "Kitco says", "Goldhub
 * reports", "the market gives". A sentence that reports ON the file has the file as its
 * subject ("quote.csv lists…", "the sheet shows…"), which is why a filename is excluded
 * first — the shapes this must catch are the ones a market sentence wears.
 */
const OUTWARD_SPEAKER =
  /\b(?!(?:[A-Za-z0-9_.&%-]+\.(?:csv|xlsx?|tsv|txt|pdf|docx?|pptx?))\b)(?:[A-Z][A-Za-z0-9&.'-]{1,}|(?:the\s+)?market|dealers?|analysts?|brokers?)\s+(?:says?|said|reports?|reported|states?|stated|lists?|listed|shows?|showed|gives?|gave)\b/;

/**
 * A pronoun standing for the file the paragraph already named: "It lists the gold price
 * at $3,920.00", "They show …", and (room 14905 §3) "This/That lists …". CR-41 pass 11 review (room 14883 §2): OUTWARD_SPEAKER
 * reads ANY capitalised word before a reporting verb as a name, and "It" is one, so a
 * sentence continuing the file's own row was refused as if a website had said it.
 *
 * Removed for the speaker test only, never for the attribution test: "It says the market
 * price is …, according to Kitco" still names Kitco and still loses the credit. A pronoun
 * only ever earns anything inside a paragraph that named the file (`paragraphNamesFile`),
 * which is the same gate every other file-credit path goes through.
 */
const PRONOUN_FILE_SUBJECT =
  /(?<![\w.'-])(?:it|they|this|that|these|those)\s+(?=(?:lists?|listed|shows?|showed|says?|said|reads?|has|had|contains?|holds?|reports?|gives?)\b)/gi;

/** Does this sentence attribute its number to somebody the turn did not read? */
function attributesOutward(sentence: string): boolean {
  // A pronoun that continues the file is the file talking, not a name: "It lists the
  // gold price at $3,920.00" (CR-41 pass 11 review, room 14883 §2). Dropped before the
  // speaker test only — the attribution phrases below still see the whole sentence.
  PRONOUN_FILE_SUBJECT.lastIndex = 0;
  if (OUTWARD_SPEAKER.test(sentence.replace(PRONOUN_FILE_SUBJECT, ""))) return true;
  ATTRIBUTION_PHRASE.lastIndex = 0;
  for (let m = ATTRIBUTION_PHRASE.exec(sentence); m; m = ATTRIBUTION_PHRASE.exec(sentence)) {
    const object = sentence.slice(m.index + m[0].length);
    // A sentence that names the file anywhere and attributes to the file keeps its
    // credit; one that attributes to anything else does not get it from a verb.
    if (!ATTRIBUTION_TO_FILE.test(object)) return true;
  }
  return false;
}

/**
 * Verbs that report the file rather than the world: "<file> lists/shows/says 3,795".
 *
 * "according to" is deliberately absent — it is an attribution, and its object decides
 * who is talking (see ATTRIBUTION_PHRASE. CR-41 live, 2dca1219, cases D/F). The verbs
 * left here are only credit when the sentence is not handing the number to a website:
 * attributesOutward() vetoes that, because "Kitco says $3,797" says "says" too.
 */
const REPORTS_THE_FILE =
  /\b(?:lists?|listed|shows?|showed|says?|said|reads?|has|had|contains?|holds?|reports?|gives?|row|rows)\b/i;

/** A global copy of the subject test, for walking every subject in a sentence. */
const LIVE_SUBJECTS = new RegExp(LIVE_SUBJECT.source, "gi");

/**
 * Is there a live subject and its OWN figure in this sentence — close enough, with the
 * linking word between them, to be a quote? (Sixth pass, room 14141 §a.)
 *
 * The old test asked the two questions of the whole sentence, so a subject anywhere and
 * a figure anywhere was a claim. That is how "Your markets section has 1,200 entries
 * today" and "3.5 points of effort into the index card column" were rewritten while real
 * replies were being returned to the person.
 *
 * The gap is measured in words, not clauses: "Gold is up, at $3,795.54 today" is one
 * claim with a comma in it, and cutting at the comma lost the figure. A figure in a
 * later statement ("… your quote.csv lists 3,920.00") sits further than MAX_GAP_WORDS
 * away and stays out.
 */
function figureBesideSubject(sentence: string): string | null {
  const judged = withoutDates(sentence);
  LIVE_SUBJECTS.lastIndex = 0;
  let subject: RegExpExecArray | null;
  while ((subject = LIVE_SUBJECTS.exec(judged))) {
    const rest = judged.slice(subject.index + subject[0].length);
    FIGURE_TOKEN.lastIndex = 0;
    const figure = FIGURE_TOKEN.exec(rest);
    if (!figure) continue;
    const between = rest.slice(0, figure.index).trim();
    if (between && between.split(/\s+/).length > MAX_GAP_WORDS) continue;
    if (!VALUE_LINK.test(between)) continue;
    return figure[0];
  }
  return null;
}

/** What a sentence claims about the world, if anything. */
interface LiveClaim {
  /** The figure the sentence states beside the live subject — the number it is quoting. */
  subjectFigure: string | null;
  /** Every live figure the sentence states. */
  figures: string[];
  /** The sentence measures a figure against the live subject (a delta). */
  delta: boolean;
}

/**
 * Is this sentence a live figure with nothing behind it, and which number is the claim?
 *
 * Shape 2 first: a delta measured FROM the world's own value quotes that value, so the
 * file it happens to name cannot buy it credit (devboardsgrok, room 14295). "Your
 * quote.csv BTC row is $91,080.00 lower than the current Bitcoin price" is arithmetic on
 * the market's number, not a row the file reports.
 */
function liveClaimIn(sentence: string): LiveClaim | null {
  if (!sentence.trim()) return null;
  const delta = comparesFigureWithLiveSubject(sentence);
  const subjectFigure = figureBesideSubject(sentence);
  const figures = figuresInSentence(sentence);
  const quotes = !!subjectFigure && figures.length > 0 && LIVE_SUBJECT.test(sentence) && LIVE_RECENCY.test(sentence);
  if (!delta && !quotes) return null;
  return { subjectFigure, figures, delta };
}

/**
 * A comparison against a live price is itself a live claim (CR-41 pass 6, room 14272).
 *
 * Live QA of c9fbea45, case G, after the invented figure was replaced, left this:
 *
 *   "Your quoted price is $91,080.00 lower than the current Bitcoin price."
 *
 * That subtraction only works with the $95,000.00 the guard had just removed, so the
 * sentence still quoted the deleted number — by implication — and passed every test
 * above: "current" is not in LIVE_RECENCY, and the figure is not beside "Bitcoin", it
 * is a delta measured FROM it. A delta whose distance from the world's number is the
 * whole claim has the same defect as the number itself, so it goes the same way.
 *
 * The comparison and the figure must sit in the subject's OWN clause, so board talk
 * ("Gold rose today and, compared with February, the project is 12% over budget") is
 * not caught by two unrelated halves of one sentence. The words are the ones a price
 * delta uses — "over", "less", "greater", "bigger", "behind" are left out on purpose:
 * "crypto holdings grew 12% over last week" is the owner's own wallet, not the market.
 */
const COMPARISON_LINK =
  /\b(?:lower|higher|below|above|under|cheaper|pricier|dearer|short\s+of|ahead\s+of|compared?\s+(?:to|with)|versus|vs\.?|difference\s+(?:of|between))\b/i;

/**
 * Where a clause ends. A comma BETWEEN DIGITS is a thousands separator, not a break
 * (devboardsgrok, room 14295): cutting "Your quoted price is $91,080 lower than the
 * current Bitcoin price" at the comma left "$91" on the subject's side and threw the
 * comparison away, so the delta survived with no cents to give it away.
 */
const CLAUSE_BREAKS: RegExp[] = [/,(?!\d{3}\b)/g, /;/g, /:/g, /\s—\s/g];

/** The clause a position sits in — cut at the nearest comma, semicolon, colon or dash. */
function clauseAround(text: string, at: number): string {
  let start = 0;
  let end = text.length;
  for (const mark of CLAUSE_BREAKS) {
    mark.lastIndex = 0;
    for (let m = mark.exec(text); m; m = mark.exec(text)) {
      const afterMark = m.index + m[0].length;
      if (afterMark <= at) start = Math.max(start, afterMark);
      else if (m.index >= at) {
        end = Math.min(end, m.index);
        break;
      }
    }
  }
  return text.slice(start, end);
}

/**
 * A ticket/plan/tier/budget noun anywhere in the subject's clause means the
 * sentence is board talk, not a reading of the market (devboardsgrok, room 14295):
 * "Bitcoin's $3.2M bounty budget is 10% lower than last sprint" compares two projects.
 * The noun can sit several words away from the subject ("Bitcoin's … budget"), which is
 * why this tests the clause; file nouns are left out on purpose, because a row of the
 * owner's own sheet compared with the live price is still the market's number.
 */
const BOARD_NOUN_IN_CLAUSE =
  /\b(?:tickets?|plans?|tiers?|budgets?|sprints?|bount(?:y|ies)|cards?|columns?|sections?|panels?|boards?|decks?|entries)\b/i;

function comparesFigureWithLiveSubject(sentence: string): boolean {
  const judged = withoutDates(sentence);
  LIVE_SUBJECTS.lastIndex = 0;
  let subject: RegExpExecArray | null;
  while ((subject = LIVE_SUBJECTS.exec(judged))) {
    const clause = clauseAround(judged, subject.index);
    if (BOARD_NOUN_IN_CLAUSE.test(clause)) continue;
    if (COMPARISON_LINK.test(clause) && LIVE_FIGURE.test(clause)) return true;
  }
  return false;
}

/**
 * A period that does not end a sentence (CR-41 pass 10, room 14337).
 *
 * E's 10:25Z reply was cut at "5:24 a.m.", so the refusal replaced the sentence up to
 * the clock and left " ET (https://www.kitco.com/charts/gold), so your quote sits
 * about $139.00 above spot." — half a claim, still carrying the delta and the link,
 * reading as broken text. A boundary is a period after a real word — not after an
 * abbreviation, an initial, or a month, and not before a lower-case word.
 */
const ABBREVIATION = new Set([
  "a.m", "p.m", "e.g", "i.e", "etc", "vs", "cf", "al", "approx", "no", "nos", "fig", "figs",
  "mr", "mrs", "ms", "dr", "prof", "st", "jr", "sr", "inc", "ltd", "co", "corp", "dept",
  "est", "vol", "pp", "jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept",
  "oct", "nov", "dec", "u.s", "u.k", "u.n",
]);

/**
 * #21313 item 1 (round 7): the abbreviation tokens whose period is NOT a
 * sentence end for the logical-sentence grouping layer — the live-figures
 * ABBREVIATION list plus U.A.E., LLC., Ave., Rd. Matched as the word token
 * IMMEDIATELY BEFORE the final dot, so ordinary words ("sales.", "fraud.",
 * "receipts.") are never treated as abbreviations.
 */
const ABBREV_BOUNDARY = new Set([...ABBREVIATION, "u.a.e", "llc", "ave", "rd"]);

/**
 * #21313 item 1 (round 7): does this piece end MID-SENTENCE — at an ellipsis
 * ("...", "…") or at a known abbreviation period ("U.S.", "Inc.", "e.g.", a
 * single capital initial "J.") — with optional closing quotes/brackets after
 * the mark? The piece splitter cuts at EVERY ". ", so these boundaries shatter
 * one logical sentence into pieces; settleUnsourcedPercentages merges them
 * before range removal, or the guard emits partial sentences ("Keep receipts.
 * sales.", "Bank transactions…", "3-month transactions…"). The abbreviation
 * test is precise — the word before the final dot must be a known
 * abbreviation, a multi-dot acronym (U.S / U.S.A / e.g) or a single initial;
 * "sales." / "fraud." are ordinary sentence ends and never merge.
 */
function endsMidSentenceBoundary(piece: string): boolean {
  const core = piece.replace(/["'’”)\]]+$/, "");
  if (/(?:\.{3,}|…)$/.test(core)) return true;
  // The token is the word BEFORE the final dot (the dot itself is the mark):
  // "U.S." -> "u.s", "Inc." -> "inc", "J." -> "j". Stripping it keeps the
  // lookup aligned with ABBREVIATION's dotless entries.
  const token = (core.match(/[A-Za-z.]+$/)?.[0] ?? "").replace(/\.$/, "").toLowerCase();
  return (
    ABBREV_BOUNDARY.has(token) ||
    /^[a-z](?:\.[a-z])+$/.test(token) ||
    /^[a-z]$/.test(token)
  );
}

/**
 * The line split into [sentence, separator, sentence, …] — the same alternating shape
 * `String.split` gave, so the caller's loop is unchanged, but a period inside an
 * abbreviation is not a boundary. A period followed by a lower-case word is not one
 * either: "…etc. and then" is one sentence, and merging is the safe direction — the
 * worst case is a claim judged with its own tail, never a tail judged alone.
 */
function splitSentences(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  const marks = /([.!?]+)([ \t]+)/g;
  let m: RegExpExecArray | null;
  while ((m = marks.exec(line))) {
    const at = m.index;
    const mark = m[1]!;
    const word = (line.slice(0, at).match(/[A-Za-z.]+$/)?.[0] ?? "").toLowerCase();
    const abbreviation = mark === "." && (ABBREVIATION.has(word) || /^[a-z]$/.test(word));
    const after = line.slice(at + m[0].length).charAt(0);
    const continues = mark === "." && !!after && /[a-z]/.test(after);
    if (abbreviation || continues) continue;
    out.push(line.slice(start, at + mark.length), m[2]!);
    start = at + m[0].length;
  }
  out.push(line.slice(start));
  return out;
}

/** A refusal this guard itself writes, so a re-run can recognise its own sentence. */
const REFUSAL_SENTENCE = /I couldn'?t (?:check|confirm) that live figure/;

/**
 * Is this piece the syntax tail of the sentence before it, rather than a sentence?
 *
 * A refusal replaces the claim it refused; anything that only made sense as that
 * claim's continuation has to go with it (room 14337). The shape is the tell — it
 * starts mid-thought: a lower-case word, punctuation, or a clock-zone remnant left by
 * the abbreviation split ("ET (…), so your quote sits about $139.00 above spot"), and
 * it carries a figure or a link, which is what a broken tail carries.
 */
const DANGLING_START =
  /^\s*(?:[a-z]|[,;:)\]]|[ap]\.m\.?\b|(?:ET|PT|CT|MT|UTC|GMT|EST|PST|CST|MST|CET|CEST|BST|IST|AEST|AEDT)\b)/;

function isDanglingContinuation(piece: string): boolean {
  const body = String(piece ?? "");
  if (!body.trim()) return false;
  if (!DANGLING_START.test(body)) return false;
  const token = new RegExp(FIGURE_TOKEN.source, "i");
  return token.test(body) || urlsIn(body).length > 0;
}

/**
 * Rewrite the live figures a turn could not have checked. Sentence-level, in place: a
 * reply that also answers the file keeps that part; only the unevidenced claim goes, and
 * only once does the honest sentence replace it.
 *
 * CR-41 pass 9 (room 14310): a figure survives only if it appears in a body this turn
 * actually READ. Naming a source is not enough — G's 07:57 reply named coindesk and
 * coinmarketcap while quoting $95,000, a number neither body contained; a search lead in
 * the prompt satisfied the old guard, and "as reported by Kitco" was accepted for a page
 * nobody opened (case J). Figures are compared with commas and decimals normalised. A
 * delta is kept only when the number it was measured from was itself read: it is
 * arithmetic on the market's value, so it dies with that value.
 */
export function rewriteUnverifiedLiveFigures(text: string, opts: LiveFigureOptions = {}): string {
  const body = String(text || "");
  if (!body.trim()) return body;
  const readPages = (opts.readPages ?? []).filter((p) => p && String(p.url ?? "").trim());
  const bodies = figuresInBodies(readPages);
  const verified = (figure: string | null): boolean => {
    if (!figure) return false;
    const key = figureKey(figure);
    return !!key && bodies.has(key);
  };
  // Which refusal is true depends on whether the turn looked at all. After a search or a
  // read page the honest sentence is "no source I can name", not "nothing came back".
  const refusal = opts.searchedThisTurn || readPages.length ? UNVERIFIED_LIVE_FIGURE_NO_SOURCE : UNVERIFIED_LIVE_FIGURE;

  let used = false;
  /** Something was removed even though this pass wrote no refusal (a re-run's tail). */
  let edited = false;
  // The market figure the previous sentence established: a delta with no number of its
  // own is measured from it (pass 9). Cleared when its sentence is removed, because a
  // delta computed from a deleted number still quotes that number.
  let carried: string | null = null;
  const out = body
    .split(/(\n{2,})/)
    .map((para, i) => {
      if (i % 2 === 1) return para; // the blank line between paragraphs
      // A file named anywhere in the paragraph is a source for the sentences that
      // REPORT it (QA of 61ff0e30, room 14074): "I read quote.csv. BTC is listed at
      // $95,000.00 as of today." quoted a real row, and rewriting sentence 2 threw
      // the answer away.
      //
      // It is not a source for a sentence that states a world subject the file does
      // not (sixth pass, room 14141 §c). Live case G was kept for a whole paragraph
      // because `quote.csv` was named in it: "Your quote.csv lists a price of $3,920
      // … The current price of Bitcoin (BTC) is $95,000.00, as of December 5, 2026."
      // The first sentence reports the file; the second is a market claim dressed in
      // the paragraph's credit. Per-sentence credit fixes it without losing the row.
      const paragraphNamesFile = ATTRIBUTED_TO_THEIR_FILE.test(para);
      // Lines are sentence boundaries too. Splitting only on .!? made a list of
      // rows one giant "sentence", so the whole list was replaced by one line.
      return para
        .split(/(\n+)/)
        .map((line, k) => {
          if (k % 2 === 1) return line; // the newline itself
          const pieces = splitSentences(line);
          /** A refused claim takes its dangling tail with it (pass 10). */
          const dropTail = (from: number) => {
            for (let k = from + 2; k < pieces.length; k += 2) {
              if (!isDanglingContinuation(pieces[k] ?? "")) return;
              pieces[k] = "";
              edited = true;
            }
          };
          for (let j = 0; j < pieces.length; j += 2) {
            const piece = pieces[j] ?? "";
            // A reply that already carries this guard's refusal (a re-run, or a model
            // quoting one) still owns its broken tail: drop it the same way.
            if (REFUSAL_SENTENCE.test(piece)) {
              dropTail(j);
              continue;
            }
            const claim = liveClaimIn(piece);
            if (!claim) continue;
            if (ALREADY_HONEST.test(piece)) continue;
            // The paragraph's file covers a sentence that reports it — never a bare
            // market claim that happens to sit beside it, and never a subtraction from
            // the live value: "Your quote.csv BTC row is $91,080.00 lower than the
            // current Bitcoin price" reports the file but quotes the market, so the row
            // word does not earn it credit (devboardsgrok, room 14295).
            //
            // Pass 9 (room 14318): the credit also has to be earned by the SENTENCE. The
            // gold legs' "The current live spot price for gold is $3,794.10 per troy
            // ounce" sat in a paragraph that named quote.csv for its first sentence and
            // the bare word "per" (in "per troy ounce") was enough to read the market
            // quote as a file row — the one row that survived a 17,427-byte page with no
            // price in it. "per" is a unit as often as it is an attribution, so it is no
            // longer a reporting verb; a sentence keeps the paragraph's credit by naming
            // the file itself, or by reporting it (lists/says/shows…).
            const reportsTheFile =
              !attributesOutward(piece) &&
              (ATTRIBUTED_TO_THEIR_FILE.test(piece) ||
                REPORTS_THE_FILE.test(piece) ||
                ATTRIBUTION_TO_THE_FILE.test(piece));
            if (paragraphNamesFile && reportsTheFile && !claim.delta) continue;
            const base = claim.subjectFigure ?? carried;
            const provesBase = verified(base);
            // A quote has to be IN the body it cites. A delta is arithmetic on that
            // body's number, so its own figure never appears there — what must appear is
            // the number it was computed from.
            const ok = claim.delta ? provesBase : provesBase && claim.figures.every((f) => verified(f));
            if (ok) {
              carried = claim.subjectFigure ?? carried;
              continue;
            }
            pieces[j] = used ? "" : refusal;
            used = true;
            carried = null;
            // …and the rest of that sentence goes with it: the clock-zone remnant and
            // the delta it introduced are not a sentence of their own (pass 10).
            dropTail(j);
          }
          return pieces.join("");
        })
        .join("");
    })
    .join("");
  // Nothing changed at all: pass 9 returned the body untouched, but any citation line
  // survived with it, and it still has to name a page this turn opened (room 14327, the
  // approved follow-up): a figure that IS in a read body, sitting under `Source:` for a
  // lead the turn never opened, is decoration one line lower.
  // Only a turn that READ something has a read set to judge a line against. With no read
  // at all there is nothing to compare, and `stripUnreadCitations` has already dropped
  // every URL the turn never had (the #452 probe's cited page is one of these: a turn
  // whose model named a page must still show it).
  // A tail-only edit (pass 10: `edited` with no refusal written) falls through to the
  // cleaned/settled path below instead — the half-claim it removed still has a citation
  // line under it, and that line is judged against the reply's remaining numbers.
  if (!used && !edited) {
    if (!readPages.length) return body;
    const settledOnly = dropUnreadCitationLines(body, readPages, opts.ownerUrls);
    if (settledOnly.trim() === "") return body;
    // …and a link in the prose is a citation too (room 14364: D/F's kitco link inside
    // the sentence), judged by the same read set and the same pageKey.
    return stripUnreadInlineLinks(settledOnly, opts);
  }
  const cleaned = out.replace(/[ \t]+$/gm, "").replace(/\n{3,}/g, "\n\n").trim();
  // The claim is gone; a citation line naming a page whose body never stated the reply's
  // remaining numbers is the same decorative citation, one line down (pass 9).
  const prose = cleaned.replace(URL_IN_LINE, " ");
  const numbers = new Set(
    [...prose.matchAll(FIGURE_TOKEN)].map((m) => figureKey(m[0])).filter((k): k is string => !!k),
  );
  const settled = dropUnbackedCitationLines(cleaned, readPages, numbers, prose, opts.ownerUrls);
  // Never hand back an empty reply: the turn's own echo guard asks for prose.
  if (settled.trim() === "") return refusal;
  // D/F's shape end to end: the claim was rewritten, and the prose link that vouched
  // for it names a page this turn never opened. Same read set, same pageKey.
  return stripUnreadInlineLinks(settled, opts);
}
// ── H-09: a printable holds no bracket blanks ─────────────────────────────

/**
 * H-09 (room 15720): a deliverable the person said they will print is complete
 * on paper — a bracket blank ([Flower Shop Name], [Temperature], [Amount],
 * [Communication Method]) is a defect in the artifact itself. The prompt
 * already tells the model to fill a sensible default or to word a missing fact
 * neutrally; this is the deterministic backstop that guarantees what is
 * delivered holds no bracket blanks.
 *
 * Narrow on purpose (room 15762 — the first cut rewrote legitimate brackets):
 *   - markdown links [text](url), reference links [text][id] and code
 *     (word[index], fenced blocks, `inline spans`) are never blanks;
 *   - a checkbox marker [ ]/[x] and a KNOWN short all-caps label ([PDF],
 *     [CSV], [OK], [XLSX], [DOC], [URL]) are labels, not blanks, as is a
 *     bracket right after a press/click/tap-style verb ("Press [Start]") —
 *     room 15773: "enter" is not a press verb, so "Enter [Your Name] below"
 *     strips; room 15783: a fixed slot list was a whitelist of everything
 *     ([AGE], [DOB], [TEL], [AMT], [SSN], [PIN] all survived), so the rule
 *     turned around — only known labels keep, every other short all-caps
 *     slot drops like [NAME], and room 15816: date- and time-format slots
 *     ([MM/DD/YYYY], [MM/DD], [DD/MM/YYYY], [YYYY-MM-DD], [mm/dd/yyyy],
 *     [MM/DD/YY], [HH:MM]) dropped the same way too — "your mm/dd/yyyy" is
 *     still a fill-in blank on something the person will print — with a
 *     dangling connector before one ("Sign and date it as [MM/DD/YYYY].")
 *     taken with it, and the punctuation beside one tidied ("Date: [MM/DD]"
 *     leaves "Date");
 *   - the assumptions LIST names the blank it filled — its bracket mentions
 *     are kept, but the list is the heading line, its items and their
 *     indented continuations, nothing else: the exception ends at the first
 *     line that is none of those, and at the next heading (rooms 15773,
 *     15783 — prose under the heading or after the list no longer shields);
 *   - a name blank dropped before "'s" takes its possessive with it, so
 *     "[Company Name]'s opening checklist" never leaves a dangling "'s".
 * The two edits themselves are unchanged: a blank that names a NAME is dropped
 * with the separator beside it; every other blank becomes "your <label>".
 */
const BRACKET_BLANK = /\[([A-Za-z][A-Za-z0-9 &'/.:-]{1,50})\](?:['’]s)?/g;
/** Bracketed shapes that are NOT blanks and must survive untouched. */
const NOT_A_BLANK = /(`[^`]*`|\[[^\]]*\]\([^)]*\)|\[[^\]]*\]\[[^\]]*\]|[\w$][\w$.]*\[[^\]]*\]|\[\s*[xX]?\s*\])/g;
/** A bracket right after a press/click/tap-style verb is a control's label,
 * not a blank. Room 15773: "enter" is NOT one — "Enter [Your Name] below" is
 * an instruction about a blank, so only the verbs that physically press a
 * control keep their bracket. */
const BUTTON_BEFORE = /\b(?:press|click|tap|hit|select)\s*$/i;
/** The assumptions list may name the blank it filled — never rewritten. */
const ASSUMPTIONS_HEADING_LINE = /what i assumed for you/i;
/** A list item continues the assumptions list (room 15773: the exception
 * covers the list, and ends when the list does). */
const LIST_ITEM_LINE = /^\s*(?:[-*+]|\d+\.)\s/;
/**
 * Room 15783: the only short all-caps brackets that survive are KNOWN labels
 * — a fixed list of slots to drop was a whitelist of everything else ([AGE],
 * [DOB], [TEL], [AMT], [SSN], [PIN] all survived it). Every other short
 * all-caps slot is a template blank and drops exactly like [NAME], with the
 * separator beside it. Longer caps blanks ([AMOUNT], [ADDRESS]) never matched
 * the 1-4 caps rule at all and become "your <label>".
 *
 * Room 15816: a date- or time-FORMAT slot is a fill-in blank on something the
 * person will print — "Sign and date it as your mm/dd/yyyy" still leaves the
 * person a blank to fill by hand — so it drops exactly like a caps slot:
 * [MM/DD/YYYY], [MM/DD], [DD/MM/YYYY], [YYYY-MM-DD], [mm/dd/yyyy],
 * [MM/DD/YY] and [HH:MM] all go (a ":" joins the blank's label charset so
 * [HH:MM] is even seen). A connector that dangles into a dropped format
 * slot ("...as [MM/DD/YYYY].", "...at [HH:MM].") goes with it, and the
 * separator beside it is tidied ("Date: [MM/DD]" leaves "Date").
 */
const CAPS_LABEL = new Set(["PDF", "CSV", "OK", "XLSX", "DOC", "URL"]);
/** A date- or time-format slot: letter segments joined by / - or : ([MM/DD/YYYY], [HH:MM]). */
const DATE_FORMAT_SLOT = /^(?:[A-Za-z]{1,4}[-/:])+[A-Za-z]{1,4}$/;

const DROP = "\u0000drop\u0000";
/** A dropped date- or time-format slot, kept distinct so only its drops take a dangling connector (room 15816). */
const DATE_DROP = "\u0000date\u0000";
/** The keeper token: built, not a literal — eslint owns regex literals' control chars. */
const KEEP = "\u0000K";
const KEEP_TOKEN = new RegExp(`${KEEP}(\\d+)${KEEP}`, "g");

const DROP_SEP = new RegExp(`\\s*[\\u2014\\u2013|:\\-]\\s*${DROP}|${DROP}\\s*[\\u2014\\u2013|:\\-]\\s*`, "g");
const DROP_ALONE = new RegExp(`${DROP}\\s+|\\s+${DROP}|${DROP}`, "g");
/** A connector that dangles into a dropped format slot at a punctuation mark
 * or the line's end ("Sign and date it as [MM/DD/YYYY]." must not leave
 * "…it as."). Caps drops keep their pinned "starts at." shape (room 15773). */
const DATE_CONNECTOR = new RegExp(`\\b(?:as|at|by|on|in|of|for|to|per)\\s+${DATE_DROP}(?=[.,;:!?)]|$)`, "g");
const DATE_DROP_TOKEN = new RegExp(DATE_DROP, "g");

function stripBlanksInLine(line: string): string {
  if (!line.includes("[")) return line;
  // First lift every legitimate bracketed shape out of the line, then repair
  // the blanks that remain, then put the legitimate ones back.
  const kept: string[] = [];
  let s = line.replace(NOT_A_BLANK, (whole) => {
    kept.push(whole);
    return `${KEEP}${kept.length - 1}${KEEP}`;
  });
  s = s.replace(BRACKET_BLANK, (whole: string, label: string, offset: number) => {
    const trimmed = label.trim();
    // A short all-caps tag is a label ONLY when it is a known one ([PDF],
    // [CSV], [OK], [XLSX], [DOC], [URL]) — room 15783 turned the old rule
    // around: every other short all-caps slot is a form-field blank.
    if (/^[A-Z0-9]{1,4}$/.test(trimmed) && CAPS_LABEL.has(trimmed)) return whole;
    // A bracket the person presses ("Press [Start]") is a control, not a blank.
    if (BUTTON_BEFORE.test(s.slice(Math.max(0, offset - 16), offset))) return whole;
    // Room 15816: a date- or time-format slot is a fill-in blank — it drops
    // like a caps slot; "your mm/dd/yyyy" would still be one.
    if (DATE_FORMAT_SLOT.test(trimmed)) return DATE_DROP;
    // Any other short all-caps slot ([NAME], [DATE], [AGE], [PIN]) is a
    // template blank: it drops with the separator beside it, exactly like a
    // name blank (rooms 15773, 15783).
    if (/^[A-Z0-9]{1,4}$/.test(trimmed)) return DROP;
    // A name blank is dropped — with a possessive "'s" it swallowed (room 15762).
    if (/\bname\b/i.test(trimmed)) return DROP;
    return whole.endsWith("'s") ? `your ${trimmed.toLowerCase()}'s` : `your ${trimmed.toLowerCase()}`;
  });
  // Room 15816: a dropped format slot takes a dangling connector with it, then
  // gets the same separator/alone cleanup a caps drop gets.
  s = s.replace(DATE_CONNECTOR, "").replace(DATE_DROP_TOKEN, DROP);
  s = s.replace(DROP_SEP, "").replace(DROP_ALONE, "").replace(/ {2,}/g, " ").replace(/ +([.,;:!?)])/g, "$1");
  return s.replace(KEEP_TOKEN, (_w, i: string) => kept[Number(i)] ?? "");
}

export function stripBracketBlanks(text: string): string {
  const src = String(text || "");
  if (!src.includes("[")) return src;
  // Room 15773: the exception covers the assumptions LIST, not everything
  // after its heading. Room 15783: the list is the heading line (prose on it
  // is allowed), its items, and their indented continuations — the exception
  // ends at the FIRST line that is none of those, so prose under the heading
  // or after the list is stripped like any other section, and the list before
  // it keeps naming its blanks.
  let inAssumptions = false;
  let blankBefore = false;
  let lastWasItem = false;
  let inCode = false;
  return src
    .split("\n")
    .map((line) => {
      if (/^\s*```/.test(line)) {
        inCode = !inCode;
        return line;
      }
      if (inCode) return line; // code is never a blank
      if (ASSUMPTIONS_HEADING_LINE.test(line)) {
        inAssumptions = true;
        blankBefore = false;
        lastWasItem = false;
        return line; // prose on the heading line itself is allowed (15783)
      }
      if (inAssumptions) {
        if (/^#{1,6}\s/.test(line)) {
          inAssumptions = false; // a new section ends the list
          blankBefore = false;
        } else if (!line.trim()) {
          blankBefore = true; // maybe the list is over — the next line decides
          return line;
        } else if (LIST_ITEM_LINE.test(line)) {
          blankBefore = false;
          lastWasItem = true;
          return line; // the list may name the blank it filled
        } else if (blankBefore) {
          // A blank line followed by a non-list line: the list has ended, and
          // this line (a plain section title, a Steps list, a table) is stripped.
          inAssumptions = false;
          blankBefore = false;
        } else if (lastWasItem && /^\s+\S/.test(line)) {
          return line; // an indented continuation of the list item above
        } else {
          // Room 15783: prose (under the heading or after the list) is not
          // the list — the exception ends and this line is stripped.
          inAssumptions = false;
        }
      }
      return stripBlanksInLine(line);
    })
    .join("\n");
}

/** The same guarantee for a rendered document's content object (H-09): every
 * string value in the tree loses its bracket blanks before it is rendered. */
export function stripBracketBlanksDeep<T>(value: T): T {
  if (typeof value === "string") return stripBracketBlanks(value) as unknown as T;
  if (Array.isArray(value)) return value.map((v) => stripBracketBlanksDeep(v)) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = stripBracketBlanksDeep(v);
    return out as unknown as T;
  }
  return value;
}

// ── H-10: the reply's figures are the calculator's figures ─────────────────

/**
 * H-10 (room 15720, flaky 2 of 5): the calculator fired, but toolChoice forces
 * exactly one call — "$720 x 60" was computed while the buy leg stayed in
 * prose and drifted: one reply said leasing costs $43,000 (the calculator said
 * $43,200) while giving the gap as $10,200. Nothing pinned the reply's stated
 * totals to the calculator's results, and nothing checked the reply's own
 * figures against each other.
 *
 * This guard rewrites figures ONLY from the calculator's results for the turn:
 *
 *   - a money figure that is a near-match of exactly ONE calculator result AND
 *     is presented as that calculation's own result ("Leasing costs $43,000",
 *     "the total came to $43,000") — and not a deliberate rounding of it — is
 *     pinned to that exact result. The owner's own inputs and other stated
 *     amounts ("The budget is $42,000", "Revenue was $10,000 last year") are
 *     not results and are never rewritten (room 15762 — the first cut pinned
 *     them from the near-match window alone). Room 15783: an input cue BEFORE
 *     the figure counts only within its own segment — from the nearest clause
 *     boundary (a comma that joins two clauses is one) or the previous figure,
 *     whichever is nearer — and a cue AFTER the figure counts only when it
 *     DIRECTLY names it an input ("in the quote", "quoted", "budgeted"), so
 *     "The total came to $43,000 before tax" and "…, which is under budget"
 *     still pin;
 *   - when the reply states exactly two totals that each equal a distinct
 *     calculator result, a stated difference that is not |A − B| is rewritten
 *     to |A − B| — derived from the calculator's own two results, never
 *     invented.
 *
 * Ambiguity leaves the text alone: a figure near two results, a reply with
 * more than two exact totals, no unique pair — all untouched. Figures with no
 * calculator result behind them are never rewritten.
 */
export interface CalculatorFigure {
  expression: string;
  value: number;
}

// The digit run stops at a trailing comma: "…costs $43,000, so…" must not
// swallow the sentence's comma into the figure (room 15762).
const MONEY_FIGURE = /\$\s?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)/g;
/** How a reply presents a figure as the calculation's own outcome. */
const RESULT_CUE =
  /\b(?:total(?:s|led| comes| came)?|comes? to|came to|works? out(?: to| at)?|adds? up(?: to)?|amounts? to|equals?|costs?|is|was|are|were|all in|altogether|in all|that is|it'd be|it would be)\s*(?:about|roughly|around|just|only|nearly)?\s*$/i;
/** How a reply presents a figure as an input or another stated amount, never the result. */
const INPUT_CUE =
  /\b(?:budget|revenue|earn(?:ings|ed|s)?|income|make|makes|made|salary|deposit|spent|spend|paid|pay|charge[ds]?|last year|previous(?:ly)?|before|originally|quoted?|worth|priced at|budgeted|allocated|set aside|earns?)\b/i;
const DIFFERENCE_WORDS = /\b(?:difference|gap|cheaper by|more expensive by|less by|save[sd]? (?:you|us)?)\b/i;
/**
 * Room 15773: a figure's cue words are the words ATTACHED to it — within its
 * own clause, from the nearest boundary before it to the nearest one after
 * it. The first cut read a fixed 64 characters before the figure, which cut
 * both ways: a "budget" in an earlier clause shielded a misquoted total that
 * followed it ("The budget is $42,000 and the total came to $42,000."), and
 * an input named AFTER its figure was invisible ("The price was $43,000 in
 * the quote" pinned to the calculator's result). Boundaries are sentence and
 * clause punctuation plus the coordinating conjunctions, so "and" separates
 * "The budget is $42,000" from "the total came to $42,000" — the misquoted
 * total after an input is still pinned, the input is not.
 *
 * Room 15783: a comma that joins two clauses is a boundary too ("The budget
 * is $42,000, the total came to…"), and when there is no boundary at all the
 * previous figure is one ("With a budget of $42,000 the total came to…" — a
 * cue attached to an EARLIER figure does not shield a later one).
 */
const CLAUSE_BREAK = /\r?\n|[.;:!?…|—–,]|\b(?:and|but|or|nor|yet|so|because|while|whereas|although|though|if|then)\b/gi;
/**
 * Room 15783: a cue AFTER the figure counts only when it DIRECTLY names that
 * figure as an input — "in the quote", "quoted", "budgeted". The blanket
 * window-after reading regressed 0403f947's pins: "before tax", "before
 * discounts", "which is under budget", "to make" and "worth knowing" do not
 * name the figure as an input, they merely follow it.
 */
const DIRECT_INPUT_LABEL = /\b(?:in the quote|quoted|budgeted)\b/i;
/**
 * Room 15783: the direct-label window AFTER a figure is wider than a clause —
 * a comma directly after the figure does not cut it off, because
 * "$43,000, quoted in the offer" still has the participle labelling THAT
 * figure. A conjunction or real sentence punctuation does end it: a label
 * after "and" belongs to the next clause's subject, not to this figure.
 *
 * Room 15816: a label inside that window shields the figure only when it
 * labels THAT figure and not a later one — when another figure follows inside
 * the same window ("$43,000, budgeted at $50,000", "…, which is under the
 * $44,000 budgeted"), the label belongs to the later figure and must not
 * shield the earlier one.
 */
const DIRECT_BREAK = /\r?\n|[.;:!?…|—–]|\b(?:and|but|or|nor|yet|so|because|while|whereas|although|though|if|then)\b/gi;

function formatMoney(value: number, withCommas: boolean): string {
  const n = Number.isInteger(value) ? value : Number(value.toFixed(2));
  const s = withCommas || Math.abs(n) >= 1000
    ? n.toLocaleString("en-US", { useGrouping: true, maximumFractionDigits: Number.isInteger(n) ? 0 : 2 })
    : String(n);
  return `$${s}`;
}

export function pinCalculatorFigures(text: string, results: CalculatorFigure[]): string {
  const src = String(text || "");
  const vals = (results || []).map((r) => r.value).filter((v) => Number.isFinite(v));
  if (!vals.length || !src.includes("$")) return src;

  // Room 15773: each figure is judged within its own clause — the words
  // attached to it, before AND after it, not a fixed window before it.
  // Room 15783: the before-window starts at the nearest clause boundary OR
  // the end of the previous figure, whichever is nearer — so a comma that
  // joins two clauses, and even no boundary at all, no longer lets an input
  // cue shield the result figure that follows it.
  const breaks: number[] = [];
  for (const m of src.matchAll(CLAUSE_BREAK)) breaks.push(m.index!, m.index! + m[0].length);
  let prevFigureEnd = 0;

  // 1. Pin a misquoted total to the calculator's exact result — but only a
  // figure the reply itself presents as the calculation's outcome. A near
  // match alone is not enough (room 15762: "The budget is $42,000 and the
  // total came to $42,300" pinned the budget, an input, to the result).
  const out = src.replace(MONEY_FIGURE, (whole, digits: string, offset: number) => {
    const judged = (() => {
      const f = Number(digits.replace(/,/g, ""));
      if (!Number.isFinite(f)) return whole;
      const end = offset + whole.length;
      // The figure's own segment: from the nearest break (or the previous
      // figure's end) up to the figure, and from the figure to the nearest
      // break after it. A break inside the figure's own digits ("$42,300")
      // is a thousands separator, not a boundary.
      let from = prevFigureEnd;
      for (let i = 0; i < breaks.length; i += 2) if (breaks[i + 1]! <= offset && breaks[i + 1]! > from) from = breaks[i + 1]!;
      let to = src.length;
      for (let i = 0; i < breaks.length; i += 2) if (breaks[i]! >= end && breaks[i]! < to) to = breaks[i]!;
      // Room 15783: the direct-label window reaches past a comma right after
      // the figure ("$43,000, quoted in the offer") but not past a
      // conjunction or sentence punctuation.
      let directTo = src.length;
      for (const m of src.matchAll(DIRECT_BREAK)) {
        if (m.index! >= end && m.index! < directTo) directTo = m.index!;
      }
      // Room 15816: when nothing separates this figure from the previous one,
      // the word right after that previous figure labels IT ("a $42,000
      // budget", "the $43,000 quote") — it is not a cue for this figure.
      let cueScope = src.slice(from, offset);
      if (from === prevFigureEnd && prevFigureEnd > 0) {
        const attached = cueScope.match(/^\s*([A-Za-z']+)/);
        if (attached && INPUT_CUE.test(attached[1]!)) cueScope = cueScope.slice(attached[0].length);
      }
      // Room 15783: a cue before the figure counts within its segment; a cue
      // after it only when it directly names the figure an input.
      if (INPUT_CUE.test(cueScope)) return whole;
      // Room 15816: a direct label after the figure shields it only when it
      // labels THAT figure — when another figure follows inside the same
      // direct window, the label belongs to that later one and must not
      // shield this one.
      const directWindow = src.slice(end, directTo);
      if (!directWindow.match(MONEY_FIGURE) && DIRECT_INPUT_LABEL.test(directWindow)) return whole;
      const before = src.slice(Math.max(0, offset - 64), offset);
      if (!RESULT_CUE.test(before)) return whole; // not presented as the result
      const near = vals.filter((v) => Math.abs(f - v) <= Math.max(Math.abs(v) * 0.01, 1));
      if (near.length !== 1) return whole; // none or ambiguous → leave alone
      const v = near[0]!;
      if (f === v) return whole; // already the calculator's figure
      // A deliberate rounding or the count's ceiling is the tool's own answer.
      if (f === Math.round(v) || f === Math.ceil(v) || f === Math.floor(v)) return whole;
      console.warn(`[buzzy/calc] pinned ${whole} to the calculator's ${formatMoney(v, digits.includes(","))}`);
      return formatMoney(v, digits.includes(","));
    })();
    prevFigureEnd = offset + whole.length;
    return judged;
  });

  // 2. The difference check, only when the pair is unambiguous: exactly two
  // distinct figures in the reply equal two distinct calculator results, and a
  // sentence names a difference that is not |A − B|.
  const exact = [...new Set((out.match(MONEY_FIGURE) ?? [])
    .map((f) => Number(f.replace(/^\$\s?/, "").replace(/,/g, "")))
    .filter((f) => vals.some((v) => v === f)))];
  if (exact.length !== 2) return out;
  const [a, b] = exact as [number, number];
  const realDiff = Math.abs(a - b);
  // The calculator already produced the difference: step 1 pinned it.
  if (vals.some((v) => v === realDiff)) return out;
  const sentences = out.split(/(?<=[.!?])\s+/);
  let fixed = false;
  const repaired = sentences.map((sentence) => {
    if (!DIFFERENCE_WORDS.test(sentence) || !/\$\s?[\d,]/.test(sentence)) return sentence;
    const stated = [...sentence.matchAll(MONEY_FIGURE)].map((m) => Number(m[1]!.replace(/,/g, "")));
    // The sentence's difference figure: the one that is neither total.
    const diffFigs = stated.filter((f) => f !== a && f !== b && Number.isFinite(f));
    if (diffFigs.length !== 1) return sentence;
    if (diffFigs[0] === realDiff) return sentence;
    console.warn(`[buzzy/calc] rewrote a stated difference of ${formatMoney(diffFigs[0]!, true)} to |${formatMoney(a, true)} − ${formatMoney(b, true)}| = ${formatMoney(realDiff, true)}`);
    fixed = true;
    return sentence.replace(MONEY_FIGURE, (whole, digits: string) =>
      Number(digits.replace(/,/g, "")) === diffFigs[0] ? formatMoney(realDiff, digits.includes(",")) : whole);
  });
  return fixed ? repaired.join(" ") : out;
}

// ── H-06: a weekday beside a date is its own, or it is gone ────────────────

/**
 * H-06 (room 15720, flaky 4 of 5): "make it friendlier and mention tuesday"
 * invented "Tuesday, December 24th" — a Thursday in 2026. The quote-journey
 * interview block has the date rule ("by Friday" is "Friday"); a general
 * draft-edit turn carries none, and nothing anywhere checked a written weekday
 * against its own date.
 *
 * The guard is deliberately the narrow half: it only DROPS a weekday that does
 * not match the calendar date it stands beside — it never computes or
 * substitutes a date. When the year is explicit, the check is exact. When it is
 * not, an implicit year is any of the three around today (last, this, next):
 * a date that reads correctly in any of them is left alone, and only a weekday
 * that matches none of them is dropped. A weekday without a full date
 * ("Tuesday the 24th") cannot be checked and is left alone.
 */
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAY_BESIDE_DATE =
  /\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b,?\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?/g;

// CR-60 h06 (#911): the ask itself — "mention/include/add/say/name <weekday>".
// One verb, one optional article, one weekday, nothing else between them; the
// sentence is scanned whole so a negation ("don't mention tuesday") can veto it.
const REQUESTED_WEEKDAY =
  /\b(?:mention|include|add|say|name|reference)\b\s+(?:a\s+|the\s+|our\s+|this\s+)?(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/i;
const NEGATION_IN_SENTENCE =
  /\b(?:not|never|don'?t|doesn'?t|without|avoid|skip|drop|remove|except|leave\s+out|take\s+out)\b/i;
// A date with NO weekday in front of it — the drop guard's shape minus the
// required prefix. The negative lookbehind keeps a date that already carries a
// weekday out of reach, so the guard can never double-prefix ("Friday, Tuesday,
// January 9"); the in-callback prefix check below is the second belt.
const BARE_DATE =
  /(?<!\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+)\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/g;

/**
 * CR-60 h06 (#911, the other half of H-06). The baseline run of
 * 2026-12-24T23-54Z turned "make it friendlier and mention tuesday" into
 * "…reopen on January 6…" — the weekday the person ASKED FOR, gone in the
 * polish. This restores it, but only where the calendar agrees: the weekday is
 * written in front of a date the reply already contains whose real weekday IS
 * that weekday. It never invents a date, and a date whose weekday does not
 * match stays bare — a wrong weekday beside a date is worse than a missing
 * word, and the eval's weekdayDatesMatch assertion reads exactly that.
 *
 * The year a bare date means is its UPCOMING occurrence: an explicit year in
 * the text wins; otherwise the date rolls to the next occurrence on or after
 * today ("January 5" said in late December 2026 means January 5, 2027). That
 * is the reader's assumption for a note about the future, and it makes this
 * guard strict where the drop guard above is lenient on purpose: deleting a
 * true weekday is the dangerous direction, so the drop guard leaves a weekday
 * alone when ANY of three years agrees; inserting one is the dangerous
 * direction, so this guard demands the calendar agree for the year the reader
 * means. A negated ask ("don't mention tuesday") is never honoured.
 */
export function restoreRequestedWeekday(text: string, message: string, today: Date): string {
  const src = String(text || "");
  const msg = String(message || "");
  if (!src.trim() || !msg.trim()) return src;
  let requested: string | null = null;
  for (const sentence of msg.split(/(?<=[.!?…])\s+/)) {
    const m = REQUESTED_WEEKDAY.exec(sentence);
    if (!m) continue;
    if (NEGATION_IN_SENTENCE.test(sentence)) continue;
    requested = WEEKDAYS.find((w) => w.toLowerCase() === m[1]!.toLowerCase()) ?? null;
    break;
  }
  if (!requested) return src;
  // The word is already there — nothing to restore, whatever the dates say.
  if (new RegExp(`\\b${requested}\\b`, "i").test(src)) return src;
  const todayY = today.getUTCFullYear();
  const todayMs = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate());
  let changed = false;
  const out = src.replace(BARE_DATE, (whole: string, month: string, dayRaw: string, yearRaw: string | undefined, offset: number) => {
    const monthIndex = MONTHS.indexOf(month);
    const day = Number(dayRaw);
    if (monthIndex < 0 || !Number.isInteger(day)) return whole;
    let year: number;
    if (yearRaw) {
      year = Number(yearRaw);
    } else {
      // Upcoming occurrence: this year if the date has not passed, else next.
      const upcomingMs = Date.UTC(todayY, monthIndex, day);
      year = upcomingMs >= todayMs ? todayY : todayY + 1;
      // A day the year does not have (February 30, February 29 in a common
      // year) is not judgeable — leave it alone.
      if (day > new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()) return whole;
    }
    const real = weekdayOfMonth(year, monthIndex, day);
    if (real !== requested) return whole;
    // A weekday already sits in front of this date (the lookbehind should have
    // caught it; this is the second belt, because a doubled weekday is the one
    // output shape this guard must never produce).
    if (/\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+$/i.test(src.slice(Math.max(0, offset - 14), offset))) return whole;
    changed = true;
    console.warn(`[buzzy/dates] restored the requested weekday "${requested}" beside "${whole}" — ${requested} ${day} ${month} ${year} is that date's own weekday`);
    return `${requested}, ${whole}`;
  });
  return changed ? out : src;
}

// ── H-06 (2026-12-26 daily): a date the person never stated is a blank, not a fact ──

/**
 * H-06 (2026-12-26 daily E2E, 2/2): "write a short note to my team that the
 * office is closed for the holiday week" came back with "December 28th through
 * January 3rd" and "Monday, January 4th" — dates the person never gave. The
 * drop guard above cannot see this shape: January 4th 2027 IS a Monday, so the
 * weekday beside the date is the date's own. What is wrong is the date itself.
 *
 * The guard is the narrow half again, and its burden is one-directional. When
 * the person's own words (this turn and the user turns of the conversation)
 * carry NO date token at all — no month name, no weekday (full, or abbreviated
 * behind "next/on/by"), no numeric date, no "today/tomorrow/this week/end of
 * the month", no holiday name — then every full calendar date the reply writes
 * is invented, and each becomes the marked blank the persona already tells it
 * to leave ("leave a clearly marked blank instead"). The moment one date word
 * appears in their words ("We reopen in January", "mention tuesday", "next
 * wed"), the guard stands down entirely: resolving their words into a calendar
 * is the reply's job and the assumptions line discloses it. It never computes,
 * corrects or substitutes a date, and the caller keeps tool-grounded turns
 * (calendar, web, calculator evidence) away from it — there a date can come
 * from the evidence rather than from thin air.
 *
 * The reply side matches only capitalised month names, so the modal verb
 * ("so may 5 of the team can attend") is never read as a date; the person's
 * side is case-insensitive, because people write "in january".
 */
const INVENTED_DATE_TOKENS = new RegExp(
  "\\b(?:" +
    [...MONTHS, ...WEEKDAYS].join("|") +
    // Month abbreviations (H-18, 2026-12-27 daily: the pasted email said
    // "deposit on Dec 2 … balance is due by Dec 22"). Without these the guard
    // read the person's own stated dates as absent and blanked the reply's
    // correct "December 22nd" into "[date]". The reply side still only blanks
    // capitalised full months; this list is what stands the guard down.
    "|jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec" +
    "|today|tomorrow|yesterday|tonight|weekend" +
    "|christmas|xmas|easter|thanksgiving|halloween|valentine(?:'s)?(?:\\s+day)?|new\\s+year(?:'s)?|labor\\s+day|memorial\\s+day|independence\\s+day" +
    ")\\b" +
    "|\\b(?:this|next|last)\\s+(?:week|month)\\b" +
    "|\\b(?:end|middle|start|beginning)\\s+of\\s+(?:the\\s+)?(?:week|month|year)\\b" +
    "|\\b(?:next|this|last|on|by|every|coming|upcoming)\\s+(?:mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)\\b" +
    "|\\b\\d{4}-\\d{2}-\\d{2}\\b" +
    "|\\b\\d{1,2}/\\d{1,2}(?:/\\d{2,4})?\\b",
  "i",
);
// A full date in the reply: an optional weekday in front (swallowed with it),
// a capitalised month, a day that is not the start of a longer number ("May
// 2027" is a month and a year, not "May 20"), an optional ordinal and year.
const FULL_DATE_IN_REPLY =
  /\b(?:(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),?\s+)?(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2}(?!\d)(?:st|nd|rd|th)?(?:,?\s+\d{4})?\b/g;
const NUMERIC_DATE_IN_REPLY = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g;

export function blankInventedDates(text: string, userWords: string): string {
  const src = String(text || "");
  if (!src.trim()) return src;
  if (INVENTED_DATE_TOKENS.test(String(userWords || ""))) return src;
  let changed = false;
  const blank = (whole: string) => {
    changed = true;
    console.warn(`[buzzy/dates] blanked the invented date "${whole}" — the person stated no date in their words`);
    return "[date]";
  };
  const out = src.replace(FULL_DATE_IN_REPLY, blank).replace(NUMERIC_DATE_IN_REPLY, blank);
  return changed ? out : src;
}

function weekdayOfMonth(year: number, month: number, day: number): string | null {
  // A day the month does not have (February 30th) is not checkable: Date would
  // roll it over silently, and the guard must never judge a rolled-over date.
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  if (day < 1 || day > daysInMonth) return null;
  return WEEKDAYS[new Date(Date.UTC(year, month, day)).getUTCDay()];
}

export function fixWeekdayDateMismatches(text: string, todayYear: number): string {
  const src = String(text || "");
  if (!/Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday/.test(src)) return src;
  return src.replace(WEEKDAY_BESIDE_DATE, (whole, weekday: string, month: string, dayRaw: string, yearRaw?: string) => {
    const monthIndex = MONTHS.indexOf(month);
    const day = Number(dayRaw);
    if (monthIndex < 0 || !Number.isInteger(day)) return whole;
    const years = yearRaw ? [Number(yearRaw)] : [todayYear - 1, todayYear, todayYear + 1];
    // Correct in ANY plausible year → not ours to judge (an implicit year).
    for (const y of years) {
      const real = weekdayOfMonth(y, monthIndex, day);
      if (real === null || real === weekday) return whole;
    }
    // The weekday matches no year it could be: drop it, keep the date as written.
    console.warn(`[buzzy/dates] dropped weekday "${weekday}" from "${whole}" — it does not match the date`);
    return whole.slice(whole.indexOf(month));
  });
}

// ── W2/W3/W4: prose about an artifact is checked against the artifact ─────
//
// Queue item 6 from room 15953 (brief 15988). Three defects, all surface prose,
// one root: the model narrated a place, a link or a file NAME it never chose, and
// nothing compared the sentence with the thing the server actually made.
//
//   W2 (issue 719): "ready in your drafts folder" / "set the status to Draft in
//      your email client". BeeZilla has no email client and no drafts folder — the
//      draft is the chat bubble plus a Library document. The persona line says so;
//      this is the deterministic half, because a prompt line is a hope.
//   W3 (calendar replies printed a raw /api/buzzy/documents/…?format=ics path):
//      the tool message now hands back labelled links, and this rewrites any bare
//      same-origin document URL that still reaches the reply into a labelled
//      markdown link — the chip renderer (talk.html, documentLinkChips) keeps the
//      .ics download working signed in, because the href is the same-origin route.
//   W4 (issue 731, run 3): the reply said "saved as holiday-closure-notice.docx"
//      over an artifact named "Holiday Closure Notice.md". The saved name is known
//      server-side, so the reply is corrected to it.
//
// The rule that bounds all three: text the PERSON typed is never rewritten. A
// sentence that is quoted from their own message is left exactly as written, and a
// filename they wrote is never replaced.

/**
 * The reply split into [sentence, separator, sentence, …] — the separator is the
 * whitespace the model wrote, kept so a rewrite can never reflow the reply.
 *
 * Issue 747 review: the first cut split the WHOLE reply on whitespace and joined it
 * back with a single space, so the moment one sentence needed a repair a draft letter
 * in the bubble lost every paragraph break ("Here is your draft.\n\nDear Acme," came
 * back as "Here is your draft. Dear Acme,"). A guard repairs a sentence; the layout is
 * the model's and the person's, not the guard's.
 */
function sentencesOf(text: string): string[] {
  return String(text || "").split(/(?<=[.!?…])(\s+)/);
}

/**
 * Apply a per-sentence rewrite, keeping every separator verbatim. Odd entries of
 * `sentencesOf` are the separators and are never shown to the rewrite. A rewrite that
 * changes nothing hands back the original body byte for byte.
 */
function rewriteSentences(text: string, rewrite: (sentence: string) => string): string {
  const body = String(text || "");
  const pieces = sentencesOf(body);
  let changed = false;
  const out = pieces.map((piece, i) => {
    if (i % 2 === 1 || !piece) return piece; // the whitespace between two sentences
    const next = rewrite(piece);
    if (next !== piece) changed = true;
    return next;
  });
  return changed ? out.join("") : body;
}

/** The comparison key for quoted text: no quotes, no runs of whitespace, lower case. */
function quoteKey(text: string | null | undefined): string {
  return String(text || "").replace(/[\u201c\u201d\u2018\u2019"']/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** A sentence that is (part of) the owner's own words — never ours to rewrite. */
function quotedFromOwner(sentence: string, ownerText: string | null | undefined): boolean {
  const owner = quoteKey(ownerText);
  const core = quoteKey(sentence).replace(/[.!?…]+$/, "");
  // Issue 747 review, room 16094: a one-word owner reply ("it", "draft", "ready")
  // is not a quotation — found inside the sentence it skipped repairs that had
  // nothing to do with it. Only a substantial owner message can be a quote.
  if (!owner || owner.length < 8 || core.length < 8) return false;
  // Either direction: the reply may quote the whole sentence, or only the part of it
  // the person actually wrote ("leave it in your drafts folder").
  return owner.includes(core) || core.includes(owner) || (/^["\u201c]/.test(String(sentence).trim()) && owner.includes(core.slice(0, 40)));
}

/**
 * W2 — a draft lives in this chat and in the Library. It does not live in a drafts
 * folder, and there is no Draft status to set in an email client.
 *
 * Rewrites are narrow and per-sentence: only the shapes QA produced, and a sentence
 * quoted from the person is skipped untouched.
 *
 * Issue 747 review, two shapes the first cut got wrong:
 *   1. a sentence naming BOTH places — "You can find it in the drafts folder of your
 *      email client" — was rewritten twice and read "in your Library of your Library".
 *      The compound place is now matched first and rewritten once, and a place two
 *      rewrites both produced is written once (REPEATED_PLACE, for the shapes the
 *      compound patterns do not enumerate);
 *   2. the whole reply was split and re-joined with single spaces, so a draft letter
 *      lost its paragraph breaks. The rewrite now sees one sentence and the reply's
 *      own whitespace is put back verbatim.
 */
const NO_DRAFTS_FOLDER: Array<[RegExp, string]> = [
  // "in the drafts folder of your email client" is ONE place: one rewrite, once.
  [/\b(?:in|to|into)\s+(?:your|the)\s+drafts?\s+folder\s+(?:of|in|on)\s+(?:your|the)\s+email\s+client\b/gi, "in your Library"],
  [/\b(?:in|to|into)\s+(?:your|the)\s+email\s+client(?:'s)?\s+drafts?\s+folder\b/gi, "in your Library"],
  // "I've set the status to Draft in your email client." → "I've saved it to your Library."
  [/\b(?:set|change|mark|switch)\s+(?:its\s+|the\s+|your\s+)?status\s+to\s+["\u201c]?draft["\u201d]?(?:\s+in\s+(?:your|the)\s+email\s+client)?/gi, "saved it to your Library"],
  // "It is ready in your drafts folder." / "…to the drafts folder"
  [/\b(?:in|to|into)\s+(?:your|the)\s+drafts?\s+folder\b/gi, "in your Library"],
  // "open your email client" / "check your email client"
  [/\b(?:open|check|go\s+to)\s+(?:your|the)\s+email\s+client\b/gi, "open it from your Library"],
  // anything left naming the client itself
  [/\b(?:your|the)\s+email\s+client\b/gi, "your Library"],
];

/**
 * The place two rewrites both produced is one place (issue 747 review): "in your
 * Library of your Library", "saved it to your Library in your Library". Only an
 * adjacent repeat joined by a preposition or a comma collapses, so a reply that says
 * "your Library … your Library" about two different things is left alone.
 */
const REPEATED_PLACE = /\b(your\s+Library)\b(?:\s*,?\s*(?:of|in|on|to|and|from|inside|or)\s+\1\b)+/gi;

export function draftsFolderProse(text: string, ownerText?: string | null): string {
  const body = String(text || "");
  if (!body || !/drafts?\s+folder|email\s+client|status\s+to\s+["\u201c]?draft/i.test(body)) return body;
  return rewriteSentences(body, (sentence) => {
    if (quotedFromOwner(sentence, ownerText)) return sentence;
    let out = sentence;
    for (const [pattern, replacement] of NO_DRAFTS_FOLDER) out = out.replace(pattern, replacement);
    out = out.replace(REPEATED_PLACE, "$1");
    if (out !== sentence) console.warn("[buzzy/drafts] repaired a drafts-folder sentence: no email client, no Draft status");
    return out;
  });
}

/** A bare same-origin document route, as prose prints it (or as an absolute URL). */
const BARE_DOCUMENT_URL = /(?<![\w/"'`\]=(])(?:(https?:\/\/[^\s<>"')\]]+)?(\/api\/buzzy\/documents\/[A-Za-z0-9%._~-]+(?:\?[^\s<>"')\]]*)?))/g;
/**
 * The same route inside an inline-code span or a pair of quotes (issue 747 review):
 * `` `/api/buzzy/documents/…?format=ics` `` was left as written, so the bubble still
 * showed a path instead of a chip. Code formatting does not make a route a citation —
 * it is the same artifact, so the wrapper goes with the path it held.
 */
const WRAPPED_DOCUMENT_URL = /[`"']((?:https?:\/\/[^\s`"'<>]+)?\/api\/buzzy\/documents\/[A-Za-z0-9%._~-]+(?:\?[^\s`"'<>]*)?)[`"']/g;

/**
 * The label a document route deserves. Issue 747 review: the single-event label read
 * "Event 2. .ics" — the item's number and its format, in that order, with one full
 * stop per idea ("Event 2 (.ics)").
 */
function documentLabel(path: string): string {
  const event = path.match(/[?&]event=(\d+)/);
  const ics = /[?&]format=ics\b/.test(path);
  if (event && ics) return `Event ${event[1]} (.ics)`;
  return ics ? "Download the calendar (.ics)" : "Download the file";
}

/**
 * Sentence punctuation that can trail a printed route (issue 747 review, room
 * 16094): the query capture takes any non-space run, so the sentence's own full
 * stop, comma or semicolon ended up inside the href (…?format=ics.) and the
 * route rejected the format. The tail is stripped from the href and put back
 * after the closing paren.
 */
const SENTENCE_TAIL = /[.,;:!?]+$/;
/** The hosts this app is served from — an absolute URL on one of them is ours. */
const OUR_HOST = /(?:^|\.)(?:beezilla\.net|devboards\.ai)(?::\d+)?$/i;

function splitSentenceTail(url: string): [string, string] {
  const tail = url.match(SENTENCE_TAIL)?.[0] ?? "";
  return [tail ? url.slice(0, -tail.length) : url, tail];
}

/**
 * The href a chip can actually use. The chat's chip renderer only matches
 * hrefs that start with /api/ and the bubble linkifies nothing, so an absolute
 * href would show literal markdown nobody can click. An absolute URL on our
 * own host is rewritten to its same-origin path (that keeps the signed-in
 * session); a URL on a foreign host is left as written rather than made worse.
 */
function chipHref(url: string): string | null {
  const m = url.match(/^(https?:\/\/)([^/]+)(\/api\/buzzy\/documents\/.*)$/);
  if (!m) return url; // already a same-origin path
  return OUR_HOST.test(m[2]) ? m[3] : null;
}

/**
 * W3 — a document link is a label and a link, never a path in a sentence. The tool
 * message no longer asks for a raw path, so this is the backstop for the model that
 * prints one anyway: it becomes a labelled markdown link, which the chat's chip
 * renderer turns into a download chip (a same-origin href keeps the signed-in
 * session, which is what makes a calendar .ics actually download).
 */
export function labelledDocumentLinks(text: string): string {
  const body = String(text || "");
  if (!body.includes("/api/buzzy/documents/")) return body;
  const chip = (url: string): string => {
    const [clean, tail] = splitSentenceTail(url);
    const href = chipHref(clean);
    if (href === null) return url; // a foreign absolute URL stays as printed
    const label = documentLabel(href);
    console.warn(`[buzzy/links] a document path became a labelled link: ${label}`);
    return `[${label}](${href})${tail}`;
  };
  let out = body.replace(WRAPPED_DOCUMENT_URL, (whole, url: string) => {
    const link = chip(url);
    return link === url ? whole : link;
  });
  out = out.replace(BARE_DOCUMENT_URL, (_whole, origin: string | undefined, path: string) => chip(origin ? `${origin}${path}` : path));
  return out;
}

/** A filename as prose writes it: one token, one of the extensions the app makes. */
const NARRATED_FILENAME = /^[^\s`"'*<>]+?\.(?:md|markdown|docx?|pdf|csv|xlsx?|tsv|txt|rtf|pptx?|ics|json|png|jpe?g|gif|webp|svg|mp3|wav|mp4|mov)$/i;
/**
 * "saved as X", "stored it as X", "named X", "exported to X" — with the wrappers prose
 * puts around a filename. Issue 747 review: a name in quotes, in a code span or in
 * bold was left as written because the wrapper sat between the verb and the name; the
 * wrapper is captured here and put back around whatever the name becomes.
 */
// The name is taken as "…<dot><a known extension>", so the sentence's own full stop
// stays outside the capture: "saved as holiday-closure-notice.docx." is a .docx.
const SAVED_AS =
  /\b(saved|saves|saving|stored|storing|exported|exporting|written|writing|created|creating|named|naming|downloaded|downloading)(\s+it)?(\s+(?:as|to))([\s:]+)([`"'\u201c\u2018]|\*\*)?([^\s`"'*<>\u201c\u201d\u2018\u2019]*?\.(?:md|markdown|docx?|pdf|csv|xlsx?|tsv|txt|rtf|pptx?|ics|json|png|jpe?g|gif|webp|svg|mp3|wav|mp4|mov))(?![A-Za-z0-9])([`"'\u201d\u2019]|\*\*)?/gi;

function sameFilename(a: string, b: string): boolean {
  const norm = (v: string) => v.trim().replace(/^[`"'*]+|[`"'*]+$/g, "").toLowerCase();
  return norm(a) === norm(b);
}

/**
 * W4 — the server chose the saved name, so the reply may not narrate a different
 * one. Only a filename that differs from the artifact's is rewritten, and a name
 * the person wrote (in this turn's message) is left exactly as they typed it.
 *
 * Issue 747 review: the reply's layout is not the rewrite's to change — the sentence
 * walk keeps the whitespace between sentences, so a draft letter in the bubble keeps
 * its paragraph breaks when a name is corrected.
 */
export function narratedFilenameMatchesArtifact(text: string, artifactFilename: string | null | undefined, ownerText?: string | null): string {
  const body = String(text || "");
  const real = String(artifactFilename || "").trim();
  if (!body || !real) return body;
  return rewriteSentences(body, (sentence) => {
    if (quotedFromOwner(sentence, ownerText)) return sentence;
    return sentence.replace(SAVED_AS, (whole, verb: string, it: string | undefined, prep: string, space: string, t1: string | undefined, name: string, t2: string | undefined) => {
      if (!NARRATED_FILENAME.test(name) || sameFilename(name, real)) return whole;
      if (ownerText && String(ownerText).toLowerCase().includes(name.toLowerCase())) return whole; // their words, not ours
      console.warn(`[buzzy/filenames] corrected a narrated save name "${name}" to the artifact's "${real}"`);
      return `${verb}${it ?? ""}${prep}${space}${t1 ?? ""}${real}${t2 ?? ""}`;
    });
  });
}

/**
 * #847 — a file link or completion claim with no artifact behind it never ships.
 *
 * A live turn (2026-12-21, kimi-k3) answered "make me a spreadsheet" by writing
 * a sandbox:/… link and "I've created your spreadsheet" — but no render tool ran,
 * so there was no file. The link is dead and the claim is false. The server can
 * not make the artifact here, so it removes the promise instead of shipping it.
 *
 * Gated on artifactProduced: when this turn DID produce a document/infographic/
 * audio/image, the existing link guards (labelledDocumentLinks, W4) own the reply
 * and nothing here fires. Only a turn with no artifact is cleaned.
 *
 * Two things come out (#847's acceptance is negative — the reply must NOT contain
 * these):
 *   1. a file link that is not backed by a real document: a sandbox:/ or file://
 *      URL, or a link to an internal absolute filesystem path (/mnt/, /home/,
 *      /workspace/, …). App routes (/api/, /buzzy/) are real links and untouched.
 *   2. a completion claim for an artifact that does not exist ("I've created your
 *      spreadsheet", "your chart is ready", "here is the file"). Only phrasings
 *      that name an artifact noun fire, so "here is the data" / "I've put
 *      together the numbers" are left alone.
 *
 * Whole sentences containing a fabricated link or claim are dropped — a partial
 * strip would leave fragments (" with the totals:") that read as broken prose.
 */
export interface FabricatedArtifactClaimOptions {
  /** True when this turn actually produced a document/infographic/audio/image. */
  artifactProduced: boolean;
}

/** A markdown link [label](target) whose target is a fabricated file location. */
const FABRICATED_MD_LINK = /\[[^\]]*\]\(\s*(?:sandbox:|file:\/\/|\/(?:mnt|home|workspace|tmp|root|var|opt|Users)\/|[A-Za-z]:[\\/])/;
/** A bare sandbox:/file:// URL (no markdown wrapper). */
const FABRICATED_BARE_URL = /\b(?:sandbox:|file:\/\/)\S*/;

/** Artifact nouns — a completion claim must name one of these to fire. */
const ARTIFACT_NOUN = String.raw`(?:spreadsheet|sheets?|charts?|graphs?|files?|documents?|infographics?|presentations?|decks?|slides?|csv|excel|xlsx|pdf|attachments?)`;

/** "I've created/made/saved/generated/attached/built <artifact>" */
const CLAIM_MADE = new RegExp(String.raw`\b(?:i(?:'ve| have)|i)\s+(?:created|made|built|saved|generated|produced|attached|rendered|put together)\s+(?:a|an|the|your|my)?\s*` + ARTIFACT_NOUN + String.raw`\b`, "i");
/** "<artifact> is/has been ready/done/created/saved/attached/available" */
const CLAIM_READY = new RegExp(String.raw`\b(?:a|an|the|your|my)?\s*` + ARTIFACT_NOUN + String.raw`\s+(?:is|has been|'?s)\s+(?:ready|done|complete[d]?|created|saved|attached|available|finished)\b`, "i");
/** "here is/here's/here are <artifact>" */
const CLAIM_HERE = new RegExp(String.raw`\bhere(?:'?s|\s+is|\s+are)\s+(?:a|an|the|your|my)?\s*` + ARTIFACT_NOUN, "i");

function isFabricatedArtifactClaim(sentence: string): boolean {
  const s = String(sentence || "");
  if (!s.trim()) return false;
  return (
    FABRICATED_MD_LINK.test(s) ||
    FABRICATED_BARE_URL.test(s) ||
    CLAIM_MADE.test(s) ||
    CLAIM_READY.test(s) ||
    CLAIM_HERE.test(s)
  );
}

export function stripFabricatedArtifactClaims(text: string, opts: FabricatedArtifactClaimOptions): string {
  const body = String(text || "");
  if (!body.trim()) return body;
  if (opts.artifactProduced) return body; // a real artifact: the link guards own this

  const pieces = sentencesOf(body);
  let changed = false;
  const out: string[] = [];

  for (let i = 0; i < pieces.length; i++) {
    const piece = pieces[i]!;
    if (i % 2 === 1) {
      out.push(piece);
      continue;
    } // whitespace separator between sentences

    if (isFabricatedArtifactClaim(piece)) {
      changed = true;
      // Drop this sentence and the separator that follows it, so no gap is left.
      if (i + 1 < pieces.length && pieces[i + 1] && /^\s+$/.test(pieces[i + 1]!)) i++;
      continue;
    }

    out.push(piece);
  }

  if (!changed) return body;
  return out.join("").replace(/\n{3,}/g, "\n\n").replace(/[ \t]+$/gm, "").trim();
}

/**
 * #851: the honest line for a turn that promised an artifact and produced none.
 *
 * stripFabricatedArtifactClaims can remove every sentence of a reply that was
 * nothing but a fabricated promise ("I've created your spreadsheet" + a
 * sandbox:/ link). An empty "" must never reach buzzy_chat_messages — a silent
 * truncated answer is exactly what #847 exists to stop. The person gets the
 * truth instead: the file could not be produced.
 */
export const ARTIFACT_CLAIM_FALLBACK = "I couldn't create that file — nothing was saved.";

/**
 * True when some sentence of the text is a fabricated artifact claim and no
 * artifact was produced this turn — the same predicate the strip uses, so the
 * corrective re-ask (server.ts, #851) fires on exactly the replies the strip
 * would touch, and never on a turn that really rendered.
 */
export function hasFabricatedArtifactClaim(text: string, opts: FabricatedArtifactClaimOptions): boolean {
  if (opts.artifactProduced) return false;
  const body = String(text || "");
  if (!body.trim()) return false;
  return sentencesOf(body).some((piece, i) => i % 2 === 0 && isFabricatedArtifactClaim(piece));
}

/**
 * #851: strip and settle in one call. When the strip removed every sentence the
 * result is ARTIFACT_CLAIM_FALLBACK, never "" — `fallbackUsed` tells the caller
 * (and the trace) that the honest line replaced a reply of pure promise.
 */
export function settleFabricatedArtifactClaims(
  text: string,
  opts: FabricatedArtifactClaimOptions,
): { text: string; changed: boolean; fallbackUsed: boolean } {
  const cleaned = stripFabricatedArtifactClaims(text, opts);
  if (cleaned === text) return { text, changed: false, fallbackUsed: false };
  if (cleaned.trim()) return { text: cleaned, changed: true, fallbackUsed: false };
  return { text: ARTIFACT_CLAIM_FALLBACK, changed: true, fallbackUsed: true };
}

// ── #880: a recall reply that found something must still NAME what it found ──
//
// Production (beezilla.net, 2026-12-24, issue #880): "find my AG04 Meridian
// Ledger 12240029" ran search_my_work, the document was found (documents=1,
// 17ms), and the reply shipped anyway: "You can access it directly from your
// documents list." — naming nothing. The tool-result framing already asks the
// model to name each hit, but a prompt is a request, not a guarantee: the same
// code path passed the 2026-12-12 baseline and failed this run, so the small
// lane's reply is the nondeterminism and the guarantee has to live in code.
// This pair is the guarantee's two halves: `replyNamesSearchWorkHit` decides
// whether the reply names what the search returned, and `nameSearchWorkHit`
// is the deterministic settle that puts the top hit's title in the reply when
// the model will not.

/** One hit `search_my_work` returned this turn: the title the reply owes the person. */
export type SearchWorkFoundHit = { title: string; type: string };

// Words that occur in almost any title and identify nothing on their own. A
// reply that says "your document" about a hit titled "Insurance document" has
// named nothing — the #880 reply said exactly that shape. These never count as
// the naming token; every other word in the title of four characters or more
// does (a date stamp, a codeword, a subject).
const GENERIC_TITLE_WORDS = new Set([
  "this", "that", "these", "those", "with", "from", "your", "mine", "have", "has",
  "been", "were", "said", "will", "just", "about", "into", "over", "such", "them",
  "then", "than", "when", "what", "which", "their", "there", "here",
  "document", "documents", "file", "files", "page", "pages", "sheet", "sheets",
  "note", "notes", "draft", "drafts", "copy", "copies", "item", "items", "list",
  "work", "new", "final", "version",
]);

/** The title's words, lowercased, as they would appear inside a reply. */
function titleWords(title: string): string[] {
  return String(title ?? "").toLowerCase().match(/[a-z0-9][a-z0-9'’-]*/g) ?? [];
}

/** The words that identify THIS document: four characters or more, not generic. */
function identifyingWords(title: string): string[] {
  return titleWords(title).filter((w) => w.length >= 4 && !GENERIC_TITLE_WORDS.has(w));
}

/**
 * True when the reply names at least one of the hits the search returned:
 * the full title, or one of the title's identifying words. An empty reply
 * names nothing; an empty hit list is not this guard's business (the miss
 * path owns it) and returns false so callers gate on their own hit list.
 */
export function replyNamesSearchWorkHit(text: string, hits: ReadonlyArray<SearchWorkFoundHit>): boolean {
  const body = String(text ?? "").toLowerCase();
  if (!body.trim() || !hits.length) return false;
  return hits.some((h) => {
    const title = String(h?.title ?? "").trim();
    if (!title) return false;
    if (body.includes(title.toLowerCase())) return true;
    return identifyingWords(title).some((w) => body.includes(w));
  });
}

/**
 * The deterministic settle for #880: when the corrected reply STILL names
 * nothing the search found, the top hit's title goes into the reply in code —
 * the person asked "find my X", they get X back by name. The top hit is the
 * search's own ranking answer; the corrective re-ask is where a full list of
 * hits gets named. An empty reply becomes the naming line alone, so the turn
 * is never silent about what was found.
 */
export function nameSearchWorkHit(
  text: string,
  hits: ReadonlyArray<SearchWorkFoundHit>,
): { text: string; changed: boolean } {
  const body = String(text ?? "").trim();
  if (!hits.length || replyNamesSearchWorkHit(body, hits)) return { text: body, changed: false };
  const title = String(hits[0]?.title ?? "").trim();
  if (!title) return { text: body, changed: false };
  const kind = hits[0].type === "job" ? "job" : hits[0].type === "session" ? "chat" : "document";
  const where =
    kind === "job" ? "It's one of your jobs."
    : kind === "chat" ? "It's one of your chats."
    : "It's in your documents list.";
  const line = `I found it: "${title}" — your ${kind}. ${where}`;
  return { text: body ? `${body}\n\n${line}` : line, changed: true };
}

/**
 * #915: a sheet's total is renderer-computed, and the tool result already
 * hands the model the figure ("Computed total: $2,500.49 — state this exact
 * figure in your reply", the render_sheet branch in server.ts). Live CR-60
 * runs of live-datasheet-clean-sheet (5 runs, 2026-12-24) still proved the
 * instruction unreliable: every run called render_sheet AND calculate, and
 * 2 of 5 replies never stated $2,500.49. pinCalculatorFigures repairs a
 * MISQUOTED total; it cannot insert one that is absent.
 *
 * When the reply never states the figure in the exact shape the judge reads,
 * one short sentence states it. The figure is the sheet file's own total row
 * — tool output, never invention. The caller formats (formatUsdFigure) and
 * passes the string, keeping this module import-free so its test suite stays
 * light.
 */
export function stateComputedSheetTotal(reply: string, figure: string | null): string {
  if (!figure) return reply;
  if (reply.includes(figure)) return reply;
  const base = String(reply ?? "").trimEnd();
  const sentence = `The total is ${figure}.`;
  return base ? `${base}\n\n${sentence}` : sentence;
}

// ── H-45: two counts of the same thing that disagree are a question, not a choice ──

/**
 * H-45 (buzzygrok #20328 item 5): the person needs to reach 100 mugs. "Lena
 * counted 72 and Omar 64, and neither count is checked." BeeZilla answered "you
 * need 28 or 36 more" — treating the two conflicting counts as interchangeable
 * branches, so it never resolved that the input itself was unresolved.
 *
 * Two halves, per the repo rule ("enforced by code, never only described to a
 * model") and buzzygrok's behavioral-test rule:
 *   1. the persona is told the rule (oneMode.ts), AND
 *   2. `flagUnresolvedCounts` below is the deterministic backstop: it spots the
 *      unresolved conflict in the person's ask and, when the reply still treats
 *      the counts as interchangeable, appends one honest question so Talk
 *      surfaces the conflict and asks which count is right.
 *
 * PRECISION over recall, on purpose. This must NEVER rewrite normal arithmetic
 * or two genuinely different quantities, and an over-steered reply is worse than
 * a missed one. So it only fires when all of these hold:
 *   - the ask has at least two DISTINCT figures, each tied to a counting,
 *     measuring or WRITING verb ("counted", "measured", "estimated", "tallied",
 *     "recorded", "wrote") and each attributed to a distinct NAMED source — a
 *     capitalised proper name like Lena/Omar, a lower-case one like lena/omar
 *     (the live failing prompt wrote them that way), or the ellipsis form
 *     "... and Omar 64" that follows a full count;
 *   - the figures differ (equal counts are just agreeing sources, no conflict);
 *   - the two counts are of the SAME thing: a different place, a different day,
 *     or a different counted item ("Lena counted 72 mugs at Store A on Monday
 *     and Omar counted 64 mugs at Store B on Tuesday") is two separate counts,
 *     not a conflict, and never fires;
 *   - the ask does NOT already settle it: no "I checked", no "the real count
 *     is 66", no positive confirmation. "neither count is checked" and "not
 *     verified" are absence, not a settlement, and do NOT stand the guard down
 *     (that is the exact H-45 repro).
 * The reply side is narrower still: it only appends when the reply has NOT
 * already surfaced the conflict or committed to one count (says "disagree",
 * "which count is right", "assuming Lena's", "going with Omar's", "depends
 * which") AND the reply actually contains a number (so we know it answered;
 * a reply that does not engage is never rewritten). A CONDITIONAL reply —
 * "If Lena is right, you need 28 more. If Omar is right, you need 36 more." —
 * is still treating the counts as interchangeable branches and IS re-flagged;
 * only a reply that genuinely commits or asks which is right stays untouched.
 * Everything else is left exactly as the model wrote it.
 *
 * Trade-off, stated plainly: the detector reads the SHAPE of a conflict, not its
 * truth. A sentence like "Lena counted 72, Omar counted 64" is treated as
 * unresolved even when the speaker clearly favours one of them, as long as they
 * did not say the count is checked — a real conflict with no verified figure is
 * exactly when a single confident answer is wrong, so that bias is intentional.
 * Conversely it misses a conflict the person phrased without a counting/writing
 * verb ("Lena says 72, Omar says 64") — that is a missed surface, and the
 * harmless direction.
 */

/** The figures and the named sources that stated them, once a conflict is found. */
export interface ConflictingCounts {
  /** The disagreeing figure, in the order they appeared. */
  figures: number[];
  /** A display name per figure: "Lena", "Omar", "source A", … */
  sources: string[];
  /** The verb that tied each figure to its source ("counted", "wrote", …), so the
   *  appended question can read the source's own wording instead of a hardcoded
   *  "counted". Falls back to "counted" when a caller builds a question without one. */
  verbs?: string[];
}

/** The counting/measuring/writing verbs that tie a figure to a source's count. */
const COUNT_VERBS_SRC =
  "(?:counted up|counted at|counted|counts|measured|estimates?|reckoned|tallied|recorded|logged|wrote|writes)";
/** The verb a single matched attribution used — lifted out of the whole match. */
const COUNT_VERB_ONE = new RegExp(COUNT_VERBS_SRC, "i");

/**
 * A full "<Source> counted/… <figure>" attribution, e.g. "Lena counted 72" or
 * "wrote 72". The name may be capitalised (Lena) or lower-case (lena — the live
 * H-45 prompt wrote it that way); pronouns are rejected before a claim is kept,
 * so a different subject ("she counted 5 plates") never reads as a second count.
 * `wrote` is a first-class counting verb here ("lena wrote 72 mugs").
 */
const COUNT_ATTRIBUTION = new RegExp(
  `\\b([A-Z][A-Za-z'’-]+|[a-z]{2,})\\s+(?:also\\s+)?${COUNT_VERBS_SRC}\\s+(?:at\\s+)?(\\d{1,3}(?:,\\d{3})*)\\b`,
  "g",
);

/** Pronouns that are never a distinct named source, even as a lower-case word. */
const PRONOUN_SOURCES = new Set([
  "i", "you", "he", "she", "it", "we", "they", "them", "him", "her", "us", "me",
  "my", "your", "his", "their", "our", "hers", "its", "ours", "yours", "theirs",
  "myself", "himself", "herself", "itself", "themselves",
]);

/**
 * The ellipsis form that follows a full count: "Lena counted 72 and Omar 64" —
 * the second figure drops the verb but keeps its named source. The counted
 * subject is the same because the pair sits on one clause.
 */
const COUNT_ELLIPSIS =
  /(?:and|,|while|but|then|also|, and)\s+([A-Z][A-Za-z'’-]{1,})\s+(?:(?:also\s+)?(?:counted|counted at|measured|estimated|reckoned|tallied|recorded|wrote|writes)\s+)?(\d{1,3}(?:,\d{3})*)\b/i;

/** A counting word anywhere, so a lone number never reads as a count. */
const COUNTING_CONTEXT = /\b(?:counted|counts?|counted up|measured|estimated|reckoned|tallied|recorded|tally|wrote|writes)\b/i;

/**
 * The ask already settled the count — a positive affirmation, not the H-45
 * absence phrases ("neither count is checked", "not verified" carry CHECKED/
 * VERIFIED but mean NOT verified and must NOT stand this guard down).
 */
const SETTLED_AFFIRM = [
  /\b(?:i(?:'|’)?ve|i have|i|we(?:'|’)?ve|we have|we)\s+(?:double-?)?checked\b/i,
  /\b(?:that(?:'|’)s|it(?:'|’)s|the count(?: is| was| =|:)|the real (?:count|number|figure)(?: is| was)?)\s+(?:confirmed|verified|checked)\b/i,
  /\b(?:the|this) (?:real|actual|correct|true) (?:count|number|figure) (?:is|was)\s+\d/i,
  /\b(?:count(?:ed)?|number|figure|total)[\s\S]{0,40}\b(?:is|was)\s+confirmed\b/i,
];

/** The reply already surfaced the conflict or committed to one count. */
const SURFACED =
  /\b(?:disagree|disagrees|conflict|conflicts?|differ|differs|differ(?:s)? from|don'?t match|doesn'?t match|do not match|can'?t tell|cannot tell|couldn'?t say|not enough to choose|unresolved|unverified|unchecked|neither(?: is)? (?:verified|checked|confirmed|right)|left to check)\b|\b(?:which|what)(?: one)?(?: is)? (?:count|figure|number|one)?(?: is)? (?:right|correct)\b|\b(?:is|was|seems|sounds) (?:right|correct(?: count)?)\b|\bassuming\b|\bgoing with\b|\b(?:i(?:'|’)?ll|i will|i) (?:use|take|trust|go with)\b|\b(?:using|trusting|taking) [A-Z][A-Za-z]+\b|\b(?:based on|from|per) [A-Z][A-Za-z]+(?:'|’)?s (?:count|figure|number|total|reading)\b|\bdepends? (?:on|which)\b|\beither (?:count|figure|way)\b|\bwhichever\b/i;

/**
 * A conditional "If Lena is right, you need 28 more. If Omar is right, you need
 * 36 more." The reply is STILL treating the two counts as interchangeable
 * branches — it has not committed to either, so it must be re-flagged. These
 * branch clauses are blanked before the standing SURFACED test, so the bare
 * "is right" — which is a genuine commit when NOT conditional ("Lena is right") —
 * cannot stand the guard down just because it justified a branch.
 */
const CONDITIONAL_BRANCH = /\bif\s+[A-Z][A-Za-z'’-]+\s+(?:is|was|seems|sounds)\s+(?:right|correct)\b/gi;

/** A reply that engages with the figures at all has a digit; unrelated glance-overs are untouched. */
const HAS_A_NUMBER = /\d/;

/**
 * Plain additive/sum phrasing — "how many ... together / altogether / in total /
 * combined / sum of / is the sum?", "add their counts", "the total count of", two
 * amounts listed to add up. Summing two quantities is NOT comparing them, so this is
 * never a conflict on its own: "Lena wrote 10 emails and Omar wrote 12 emails. How many
 * emails did they write altogether?" asks for a total, not which count is right. It is
 * still a conflict when the ask frames the two figures as disagreeing (see
 * UNRESOLVED_CONTEXT below) — the H-45 prompt is the retest case, and a bare "sum",
 * "total count" or "add their counts" never exonerates an explicit disagreement.
 *
 * Narrowed per buzzygrok #20600: `total` on its own is NOT a plain sum. "What is the
 * total number I need to order to reach 100?" asks for the amount needed to reach a
 * target from an unresolved starting count, not the sum of the stated figures. `total`
 * only matches here when it names the sum of a set ("in total", "total of", "total
 * count/number/amount of ...", or "What is the total?").
 */
const ADDITIVE_TOTAL =
  /\b(?:together|altogether|in total|total of|total(?:s)?\s+(?:counts?|numbers?|amounts?)\s+of|total\s*\?|combined(?: total)?|sum of|sum(?:s)?\b|summed|add(?:ed)?(?:\s+them)?(?:\s+up|\s+together)|add(?:ed)?\s+(?:their|the|these|both|all)\s+(?:counts?|figures?|numbers?|amounts?|totals?))/i;

/**
 * The explicit unresolved-conflict / unverified framing that keeps a two-figure ask a
 * conflict even when a sum word is nearby: "counts ... disagree", "haven't checked",
 * "neither ... verified", "which ... right". This override must ONLY fire on real
 * disagreement or unverified-count wording — never on the bare generic words `count`,
 * `counts`, `figure(s)` or standalone `different`, which ride along inside innocuous
 * plain-sum asks ("... count together?", "... to different customers ..."). Without a
 * genuine disagreement/unverified marker here, a lone "wrote 10 emails, wrote 12
 * emails" / "counted 10 boxes, counted 5 boxes" is a generic verb on a sum, not a
 * conflict. `differ`/`differs` are kept only where anchored to a count noun
 * ("counts differ"), never standalone.
 */
const UNRESOLVED_CONTEXT =
  /\b(?:disagree(?:s|ing)?|disagreement|conflict(?:s|ing)?|counts?\s+differ(?:s| from)?|unresolved|unverified|unconfirmed|have(?:n'?t| not)\s+checked|havent checked|not\s+(?:yet\s+)?(?:checked|verified)|neither[^.]{0,30}?\b(?:checked|verified|confirmed)|which[^.]{0,30}?\b(?:right|correct))\b/i;

/** One person-attributed count lifted out of the ask. */
interface CountClaim {
  source: string;
  figure: number;
  verb: string;
  /** The thing counted right after the figure ("mugs"), lower-cased, or "". */
  item: string;
  /** A distinct place, "store a"; two different places are separate counts. */
  place: string;
  /** A weekday ("monday"); two different days are separate counts. */
  day: string;
}

/** The ~60 characters after a figure: the counted thing, its place and its day. */
function countContext(
  text: string,
  from: number,
): { item: string; place: string; day: string } {
  const tail = text.slice(from, from + 60);
  // The first noun right after the figure is the thing counted ("72 mugs"); a
  // connector or a preposition ("72 of them", "72 at the store") is not.
  const itemRaw = tail.match(/^\s*([a-z][a-z'-]*)/i)?.[1] ?? "";
  const item = /^(?:a|an|the|of|for|to|at|in|on|and|or|but|by|with|per|each|total|count|about|around|exactly)$/i.test(itemRaw)
    ? ""
    : itemRaw.toLowerCase();
  const day = (tail.match(/\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/i)?.[0] ?? "").toLowerCase();
  // A place "at/in <Place>" — captured permissively: a trailing period, comma or
  // end-of-clause still captures the name, so "at Store A … at Store B." reads as two
  // different places rather than collapsing Store B to an empty scope.
  const place = (tail.match(
    /\b(?:at|in)\s+(?:the\s+)?([A-Z][A-Za-z'’-]*(?:\s+[A-Za-z0-9&'’.]+)?)(?=\s+(?:on|and|,|;|while|but|then)|\s*$|\.)/i,
  )?.[1] ?? "").toLowerCase();
  return { item, place, day };
}

/**
 * Detect an unresolved conflicting-count pattern in a person's ask. Returns the
 * disagreeing figures and their named sources, or null when the shape is not a
 * conflict (or the conflict is already settled). Conservative by design — see
 * the section comment for the precision/recall trade-off.
 *
 * Two counts of DIFFERENT things are not a conflict: a different place, a
 * different day, or a different counted item all keep the pair from firing, so
 * "Lena counted 72 mugs at Store A on Monday and Omar counted 64 mugs at Store B
 * on Tuesday" stays untouched.
 */
export function unresolvedCountConflict(ask: string): ConflictingCounts | null {
  const text = String(ask ?? "").trim();
  // A long real ask is still judgeable; trimmed so a trailing space never trips
  // the bound. 800 is well past any single-living-situation ask H-45 sees.
  if (!text || text.length > 800) return null;
  if (!COUNTING_CONTEXT.test(text)) return null;
  if (SETTLED_AFFIRM.some((re) => re.test(text))) return null;

  const claims: CountClaim[] = [];
  const matcher = new RegExp(COUNT_ATTRIBUTION.source, "g");
  matcher.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = matcher.exec(text))) {
    const source = m[1]!;
    if (PRONOUN_SOURCES.has(source.toLowerCase())) continue;
    const figure = Number(m[2]!.replace(/,/g, ""));
    if (!Number.isFinite(figure)) continue;
    const verb = m[0].match(COUNT_VERB_ONE)?.[0] ?? "counted";
    const at = m.index + m[0].length;
    const ctx = countContext(text, at);
    claims.push({ source, figure, verb, item: ctx.item, place: ctx.place, day: ctx.day });
    // The ellipsis form directly after a full count: "… counted 72 and Omar 64".
    const after = text.slice(at, at + 80);
    const e = COUNT_ELLIPSIS.exec(after);
    // The connector matches human casing ("AND", "and"), but the SOURCE must be a
    // real capitalised proper noun, not a lower-case pronoun ("… and she counted
    // 5 plates" is a different quantity, not a name).
    if (e && /\b[A-Z]/.test(e[1]!)) {
      const eFigure = Number(e[2]!.replace(/,/g, ""));
      if (Number.isFinite(eFigure)) {
        const eAt = at + e.index + e[0].length;
        const eCtx = countContext(text, eAt);
        claims.push({ source: e[1]!, figure: eFigure, verb, item: eCtx.item, place: eCtx.place, day: eCtx.day });
      }
    }
  }
  if (claims.length < 2) return null;

  // Two or more DISTINCT figures from distinct NAMED sources: the shape of a conflict.
  if (new Set(claims.map((c) => c.figure)).size < 2) return null;
  if (new Set(claims.map((c) => c.source.toLowerCase())).size < 2) return null;

  // A real conflict pair: two different figures from two different sources about
  // the SAME thing. Counts of different things are not a conflict.
  const sameSubject = (a: CountClaim, b: CountClaim) => {
    const different = (x: string, y: string) => !!x && !!y && x !== y;
    if (different(a.place, b.place)) return false;
    if (different(a.day, b.day)) return false;
    if (different(a.item, b.item)) return false;
    return true;
  };
  for (let i = 0; i < claims.length; i++) {
    for (let j = i + 1; j < claims.length; j++) {
      const a = claims[i]!;
      const b = claims[j]!;
      if (a.figure === b.figure) continue;                          // agreeing sources
      if (a.source.toLowerCase() === b.source.toLowerCase()) continue; // one source twice
      if (!sameSubject(a, b)) continue;                             // different things
      // A plain additive total ("how many ... together/altogether/in total") sums two
      // quantities — it is not comparing them, so it is never a conflict unless the
      // ask frames the figures as disagreeing (unresolved context present).
      if (ADDITIVE_TOTAL.test(text) && !UNRESOLVED_CONTEXT.test(text)) continue;
      // "wrote"/"writes" is a generic verb (emails, notes, lines): two write-counts
      // are only a conflict when the ask flags them as unresolved/disagreeing, not a
      // bare "wrote 10 emails … wrote 12 emails". The H-45 prompt — "my two counts
      // today disagree and i havent checked either one" — carries that context.
      const bothWrote = /^(?:wrote|writes)$/i.test(a.verb) && /^(?:wrote|writes)$/i.test(b.verb);
      if (bothWrote && !UNRESOLVED_CONTEXT.test(text)) continue;
      return { figures: [a.figure, b.figure], sources: [a.source, b.source], verbs: [a.verb, b.verb] };
    }
  }
  return null;
}

/**
 * Does the reply already name the conflict, ask which is right, or commit to one
 * count? If so it has done the job and must not be rewritten. A conditional
 * "If Lena is right, … / If Omar is right, …" does NOT count — it still treats
 * the counts as interchangeable branches, so it is blanked before the test.
 */
export function countConflictSurfaced(reply: string): boolean {
  return SURFACED.test(String(reply ?? "").replace(CONDITIONAL_BRANCH, ""));
}

/**
 * The honest question appended when the reply treated the counts as
 * interchangeable branches and the turn already answered (so it engaged). The
 * figures, source names and their verbs come entirely from the person's own
 * ask — nothing is invented. A lower-case name in the prompt is capitalised for
 * display ("lena wrote 72" becomes "Lena wrote 72"), and the source's own verb
 * is kept, so a "wrote" count reads naturally rather than as a hardcoded
 * "Lena counted 72".
 */
export function countConflictQuestion(c: ConflictingCounts): string {
  const named = c.sources.map((s, i) => {
    const name = s.charAt(0).toUpperCase() + s.slice(1);
    const verb = c.verbs?.[i] ?? "counted";
    return `${name} ${verb} ${c.figures[i]}`;
  }).join(" and ");
  return `That depends on which count is right — ${named}. Neither is confirmed, so could you tell me which one is correct and I'll answer once?`;
}

/**
 * Deterministic backstop for H-45. When the person's ask has an unresolved
 * conflicting-count pattern and the reply has NOT already surfaced it (and has
 * actually engaged with a number), append the honest question naming both counts
 * and asking which one is correct. Everything else returns the reply unchanged.
 */
export function flagUnresolvedCounts(reply: string, ask: string): string {
  const conflict = unresolvedCountConflict(ask);
  if (!conflict) return reply;
  const body = String(reply ?? "");
  if (!HAS_A_NUMBER.test(body)) return body; // not an answer about the numbers — leave it
  if (countConflictSurfaced(body)) return body;
  const base = body.trimEnd();
  return base ? `${base}\n\n${countConflictQuestion(conflict)}` : countConflictQuestion(conflict);
}

// ── h01b: the citation-only / empty final-reply guard ─────────────────────
// Live QA: after a successful web lookup the model returned ONLY a labeled
// citation — "Source: https://vibe.us/blog/meeting-action-items-tracker/" —
// or an empty reply. stripUnreadCitations intentionally never empties a reply
// (a citation-only body is returned as-is for an earlier guard to catch), and
// the TOOL_ECHO/URL_ONLY guard in server.ts matches a tool artifact and a bare
// URL but NOT a labeled citation, so the degenerate text reached the bubble
// and the database. These predicates let server.ts catch both shapes at two
// checkpoints and fail the turn honestly instead of delivering them.

/**
 * True when `text` carries no answer: empty/whitespace-only, or nothing but
 * citation labels, markdown links and URLs. "Prose" is any letter; digits,
 * bullets, punctuation, labels and and/or glue are syntax. At least one
 * http(s) URL must be present for the non-empty shape to count — a label with
 * no URL is a different degeneration, not this one.
 */
export function isCitationOnlyOrEmptyReply(text: string): boolean {
  const body = String(text ?? "");
  if (!body.trim()) return true;
  if (!/https?:\/\//i.test(body)) return false;
  const residue = body
    .replace(/\[[^\]]*\]\([^)]*\)/g, " ")          // [label](target) — the whole construct
    .replace(/https?:\/\/[^\s<>"')\]]+/g, " ")      // a bare URL
    .replace(/\b(?:sources?|links?)\s*:/gi, " ")    // Source(s): / Link: labels, bolded or bulleted
    .replace(/\b(?:and|or)\b/gi, " ")               // glue between listed links
    .replace(/[^\p{L}]/gu, "");                     // every non-letter is syntax
  return residue === "";
}

const H01B_LINK_NOUN = /\b(?:links?|urls?|sources?|citations?|references?)\b/i;
const H01B_EXCLUSIVE = /\b(?:just|only|nothing\s+but|no\s+more\s+than|list|listing|pure|bare|simply)\b/i;
const H01B_SUBSTANCE = /\b(?:summar(?:y|ies|ize|ized|izing|ise|ised|ising)|explain|what|why|how|when|where|who|which|compare|analy[sz]e|analy[sz]ed|analy[sz]es|review|recap|overview|details?|action\s+items|tell\s+me\s+about|describe|discuss|assess|evaluate|recommend|suggest)\b/i;
// "no summary" / "without the fluff" state the ABSENCE of a substance ask,
// not one — they must not disqualify a links-only ask.
const H01B_NEGATED_SUBSTANCE = /\b(?:no|without|not|skip|skipping|minus|less|zero|avoid)\s+(?:a\s+|an\s+|the\s+|any\s+)?(?:summary|summarization|summarised|summarized|analysis|details?|explanation|explain|commentary|fluff|prose|padding|recap|overview|recommendations?)\b/gi;

/**
 * True when the person asked for NOTHING but the link/list itself. The h01b
 * guard must not retry such a turn into prose — the citation-only reply IS
 * the ask. "Just the sources, no summary" is a links-only ask; "Summarize the
 * sources" and "What are the meeting action items? Give me the link too" are
 * not (a substance word survives the negation strip).
 */
export function askedOnlyForLinksOrSources(message: string): boolean {
  const body = String(message ?? "").trim();
  if (!body) return false;
  if (!H01B_LINK_NOUN.test(body)) return false;
  const judged = body.replace(H01B_NEGATED_SUBSTANCE, " ");
  if (H01B_SUBSTANCE.test(judged)) return false;
  return H01B_EXCLUSIVE.test(judged);
}

/** The document/file artifacts a turn can produce — every flag server.ts sets. */
export interface TurnArtifactState {
  renderedDocument?: unknown;
  renderedInfographic?: unknown;
  renderedAudio?: unknown;
  renderedImage?: unknown;
  /** Markdown/ICS body of a rendered document (set by the render tools). */
  renderedDocText?: string | null;
  /** A sheet's renderer-computed total — non-null only when a sheet rendered. */
  renderedSheetTotal?: string | null;
  videoJob?: unknown;
  bookResult?: unknown;
  animationRun?: unknown;
}

/**
 * True when this turn produced a document/file artifact. The h01b guard never
 * fires on such a turn: the artifact IS the answer, and a terse closing line
 * beside it is not a degenerate reply.
 */
export function hasArtifactThisTurn(state: TurnArtifactState): boolean {
  return Boolean(
    state.renderedDocument ||
      state.renderedInfographic ||
      state.renderedAudio ||
      state.renderedImage ||
      String(state.renderedDocText ?? "").trim() ||
      String(state.renderedSheetTotal ?? "").trim() ||
      state.videoJob ||
      state.bookResult ||
      state.animationRun,
  );
}

/**
 * The h01b honest-failure line. "— nothing was saved" is only true when the
 * turn saved nothing: an earlier side effect (a tool with effects, a
 * remembered fact, a scheduled job) already happened, so the caller drops the
 * clause rather than promise an empty database.
 */
export function degenerateReplyFailureMessage(sideEffectsOccurred: boolean): string {
  return sideEffectsOccurred
    ? "I gathered the sources but couldn't put the answer together. Try again."
    : "I gathered the sources but couldn't put the answer together. Try again — nothing was saved.";
}

/**
 * Shared research-brief opener rule (room #791): while a research journey's
 * discovery questions are unanswered, the reply IS the recipe's discovery ask.
 * Used by BOTH the initial settled reply and the late regenerated reply so a
 * retry cannot deliver a brief the first pass would refuse.
 */
export function researchOpenerSettled(
  text: string,
  researchOpenerAsk: boolean,
  researchOpenerLine: string | null | undefined,
): string {
  const src = String(text ?? "");
  if (researchOpenerAsk && researchOpenerLine && src.trim() !== researchOpenerLine) return researchOpenerLine;
  return src;
}

/**
 * Shared reply date guards (H-06 / CR-60 h06): drop weekday mismatches, restore a
 * requested weekday beside a matching date, and blank full dates when the
 * person's words and this turn's evidence carry none. `fired` lists the trace
 * guard names that actually changed the text, in order, so callers record the
 * exact same trace entries. Shared by the initial pass and the late retry.
 */
export function applyReplyDateGuards(
  text: string,
  opts: { message: string; ownerWords: string; hasEvidence: boolean; today?: Date },
): { text: string; fired: string[] } {
  const today = opts.today ?? new Date();
  let out = String(text ?? "");
  const fired: string[] = [];
  const fixed = fixWeekdayDateMismatches(out, today.getFullYear());
  if (fixed !== out) fired.push("weekday_dates");
  out = fixed;
  const restored = restoreRequestedWeekday(out, opts.message, today);
  if (restored !== out) fired.push("requested_weekday");
  out = restored;
  if (!opts.hasEvidence) {
    const blanked = blankInventedDates(out, opts.ownerWords);
    if (blanked !== out) fired.push("unstated_dates");
    out = blanked;
  }
  return { text: out, fired };
}

// ── C-02: unsourced prescriptive / statistical percentage benchmarks ────────
// Brief #20732 (approved in #20749 item 3): "keep prime cost below 60%" with no
// source must not ship. A percentage is accepted ONLY when an owner statement
// or this turn's evidence supports THAT percentage for the SAME subject (an
// unrelated 60% elsewhere in the evidence does not vouch for prime cost), or a
// calculate result produced it. Owner text, discounts, prices, durations and
// non-benchmark phrasing are never targets. Rewrites run per line so line
// breaks survive, leave natural wording behind, and are idempotent.

// Review #20846 (three defects, all fixed here):
//   1. every percentage in a sentence is a candidate of its own — the first
//      matched benchmark no longer vouches for, or drags along, the others
//      ("Keep prime cost below 60% and keep food cost below 30%." rewrites
//      ONLY the unsourced 60%, in either clause order);
//   2. only two shapes are candidates, because only their rewrites are
//      natural wording: a prescriptive threshold ("keep X below N%" → "keep X
//      in check") and a group statistic ("N% of <group>" → "a share of
//      <group>"). Discounts ("a discount of no more than 20%", "20% off") and
//      descriptive shares ("spend less than 20% of their budget") are
//      preserved byte-for-byte — the old bare-threshold rewrite broke them
//      into "a discount of in check";
//   3. a rewrite replaces the matched phrase in place — indentation, line
//      breaks and sentence separators outside the phrase survive
//      byte-for-byte (the old whole-sentence cleanup ate one indent space).
//
// Review #20965 item 5 (round 6): a coordinate clause after "and" is read two
// ways. A VERB-LED follow-up instruction ("and review your budget", "and
// track expenses") is a clause boundary, so the unsourced figure in the first
// clause rewrites instead of the whole candidate being skipped as noun
// coordination. A parallel NOUN PHRASE sharing the prescriptive verb ("and
// food cost below 60%" = Keep food cost below 60%) keeps its own threshold:
// it is rewritten to "in check" instead of stripped, which stranded the bare
// noun ("and food cost."). Noun coordination ("of sales and marketing") is
// unchanged — it keeps the safe skip.

export interface UnsourcedPercentOptions {
  ownerText?: string | string[];
  evidenceText?: string | string[];
  calcTexts?: string[];
}

const PCT_VALUE_RE = /\b(\d+(?:\.\d+)?)\s*(?:%|per\s?cent)(?![\w])/gi;

/**
 * A percentage next to one of these words is an offer, never a benchmark
 * (review #20846 defect 2): "a discount of no more than 20%", "20% off",
 * "keep discounts under 20%". Such a figure is preserved byte-for-byte.
 */
const DISCOUNT_WORD = /\b(?:discount|discounts|off|deal|deals|promo|promotions?)\b/i;

/**
 * The two candidate shapes, and only these two — each match is one candidate
 * with its own span, its own grounding check and its own rewrite (review
 * #20846 defect 1). Both regexes are module-level and used ONLY with
 * matchAll, which iterates over a clone and never advances lastIndex.
 *
 *   A. prescriptive threshold — "keep/maintain/stay/aim for <subject>
 *      below/under/above/over/less than/no more than N%" becomes
 *      "<verb> <subject> in check". A bare "below N%" with NO prescriptive
 *      verb is NOT a candidate: "a discount of no more than 20%" and "spend
 *      less than 20% of their budget" matched the old bare-threshold pattern
 *      and were rewritten into broken grammar (review #20846 defect 2).
 *   B. group statistic — "N% of <group>" (businesses, bakeries, shops,
 *      restaurants, startups, companies) becomes "a share of <group>".
 *      "20% of your revenue" describes the owner's own book, not a group
 *      failure rate, and is never a candidate.
 */
const PRESCRIPTIVE_BENCHMARK =
  /\b(keep|maintain|stay|stays|aim\s+for)\b((?:\s+[a-z][\w-]*){0,5}?)\s+(below|under|above|over|less than|no more than)\s+(\d+(?:\.\d+)?)\s*(?:%|per\s?cent)(?![\w])/gi;
const GROUP_STATISTIC =
  /\b(?:(?:about|around|roughly|nearly|almost|approximately|over|more than)\s+)?\d+(?:\.\d+)?\s*(?:%|per\s?cent)\s+of\s+(?:[a-z][a-z-]*\s+){0,4}(?:businesses|bakeries|shops|restaurants|startups|companies)\b/gi;
/** The "N% of" head of a group-statistic match — the part a rewrite replaces. */
const STAT_HEAD = /^(?:(?:about|around|roughly|nearly|almost|approximately|over|more than)\s+)?\d+(?:\.\d+)?\s*(?:%|per\s?cent)\s+of\b/i;
/** The threshold tail of a prescriptive match — removed, " in check" takes its place. */
const THRESHOLD_TAIL = /\s+(?:below|under|above|over|less than|no more than)\s+\d+(?:\.\d+)?\s*(?:%|per\s?cent)(?![\w])$/i;

/**
 * Metric-tracking verbs that do NOT collocate with "in check". When a prescriptive
 * subject crosses a clause boundary into one of these (e.g. "Stay responsive and
 * track labor below 25%" → "track labor in check"), the rewrite is unnatural and
 * the candidate is skipped (#20878 item 3, case 3).
 */
const TRACKING_VERBS = new Set([
  "track", "monitor", "measure", "watch", "observe", "record", "log", "review",
  "assess", "evaluate", "check", "verify", "confirm", "validate", "test",
  "compare", "analyze", "analyse", "study", "examine", "inspect", "audit",
]);

/** Conjunctions that can introduce a new clause within a subject capture. */
const CLAUSE_CONJUNCTIONS = new Set(["and", "or", "but", "nor", "yet"]);

/**
 * Returns true when the prescriptive subject (verb + captured words) contains a
 * coordinating conjunction followed by a metric-tracking verb, indicating the
 * subject crossed a clause boundary into a non-prescriptive instruction.
 */
function hasTrackingClause(subjectPart: string): boolean {
  const words = subjectPart.toLowerCase().split(/\s+/);
  for (let i = 0; i < words.length - 1; i++) {
    if (CLAUSE_CONJUNCTIONS.has(words[i]!) && TRACKING_VERBS.has(words[i + 1]!)) return true;
  }
  return false;
}

/**
 * Prepositions that can dangle at the end of a subject capture before a
 * threshold ("Keep waste TO under 5%" → "Keep waste in check"). "for" is
 * deliberately absent: it is the tail of the prescriptive verb "aim for", so
 * stripping it would turn "Aim for margins above 15%" into "Aim in check".
 */
const TRAILING_PREP = /\s+(?:to|of|at|in|on|with|by|from)$/i;

/**
 * One word of an " of <object>" tail. #21313 item 1 (round 7): an object word
 * may carry abbreviation periods — internal dots ("U.S", "e.g", "U.S.A") and
 * a trailing period when ANOTHER object word follows ("of Acme Inc. sales",
 * "of U.S. Bank transactions"). The trailing period is consumed only when
 * whitespace + a word follows it, so a sentence-final period is never eaten
 * and the clause-local remainder stays clean. Without this the tail stopped
 * at "Inc"/"U" and the clause-local removal left "sales." / ".S. …" behind.
 */
const OF_TAIL_WORD = String.raw`[a-z0-9][\w-]*(?:\.[a-z0-9][\w-]*)*(?:\.(?=\s+[a-z0-9]))?`;
/** Matches a trailing " of <object>" (1-6 words, digits allowed) after a percentage. */
const OF_TAIL_RE = new RegExp(String.raw`^\s+of\s+(${OF_TAIL_WORD}(?:\s+${OF_TAIL_WORD}){0,5})`, "i");
/**
 * Same word pattern, global — #21313 item 1: analyzeOfTail's stop-word
 * boundary scan must tokenize EXACTLY like the capture (one token per
 * whitespace-separated word, abbreviation dots included) or the stop-word
 * index lands on the wrong word.
 */
const OF_TAIL_WORD_GLOBAL = new RegExp(OF_TAIL_WORD, "gi");

/**
 * Words that stop the "of" tail extension — conjunctions and relative words.
 * A stop word that starts a new clause ends the rewrite span BEFORE it
 * (#20926 item 6); a RELATIVE word's clause modifies the of-object and is
 * dropped WITH the tail (#20949 item 6); a stop word that only coordinates
 * nouns inside the object keeps the candidate skipped so the guard never
 * emits broken grammar.
 */
const OF_TAIL_STOP = new Set([
  "and", "or", "but", "nor", "yet", "so", "that", "which", "who", "whom",
  "whose", "because", "since", "while", "when", "where",
]);

/**
 * Relative words that attach a clause to the of-object — "of sales THAT keep
 * rising", "of sales, WHICH keep rising" (#20949 item 6). The clause modifies
 * the object, so once the "of <object>" tail is rewritten the clause dangles
 * ("…in check that keep rising" is not English): the clause is dropped WITH
 * the tail and the sentence ends at "Keep costs in check."
 */
const RELATIVE_WORD = new Set(["that", "which", "who", "whom", "whose", "when", "where"]);

/** Matches a comma-separated non-restrictive relative clause (", which keep rising"). */
const NON_RESTRICTIVE_RELATIVE = new RegExp(`^\\s*,\\s*(${[...RELATIVE_WORD].join("|")})\\b`, "i");

/**
 * A threshold+percentage target — "under 10%", "over 5%", "below 30%",
 * "less than 12%", "no more than 8%", "over 20 per cent".
 *
 * Its presence after a boundary word marks a SEPARATE clause with its own
 * unsourced figure (#20949 item 6): "and maintain rent under 10%",
 * "and avoid waste over 5%". This is the general structural rule — the
 * boundary is read from the clause's own figure, not from a verb lookup.
 */
const THRESHOLD_TARGET = /\b(?:below|under|above|over|less than|no more than)\s+\d+(?:\.\d+)?\s*(?:%|per\s?cent)/i;

/**
 * Matches text that BEGINS with a threshold+percentage target. The guard for
 * the instruction-verb clause read (#20965 item 5): "and review below 60%"
 * opens with a verb-homograph NOUN plus its own threshold — a parallel noun
 * phrase, not a clause — while "and review your budget" (verb + object) is.
 */
const THRESHOLD_TARGET_AT_START = /^\s*(?:below|under|above|over|less than|no more than)\s+\d/i;

/**
 * A threshold+percentage target, matchAll form (#20949 item 6). Used only to
 * locate the unsourced figures a coordinate clause carries; the clause itself
 * is then read STRUCTURALLY — coordClauseIsImperative rules out subject-led
 * and descriptive leads, and the lead's opening word splits the two reads
 * (#20965 item 5): a base-form INSTRUCTION verb (FOLLOWUP_VERB) makes it a
 * verb-led imperative whose threshold tail is dropped ("…and avoid waste
 * over 5%." → "…and avoid waste."), while any other lead is a parallel NOUN
 * PHRASE sharing the prescriptive verb ("…and food cost below 60%." = Keep
 * food cost below 60%) whose threshold is rewritten to "in check" —
 * stripping it there stranded the bare noun ("…and food cost.").
 */
const COORD_THRESHOLD_RE = /\b(?:below|under|above|over|less than|no more than)\s+\d+(?:\.\d+)?\s*(?:%|per\s?cent)/gi;
/** Coordinating conjunctions that can open a coordinate clause. */
const CONJUNCTION_RE = /\b(?:and|or|but|so|yet|nor)\b/gi;

/**
 * Subject markers that rule out an imperative read: a determiner, possessive,
 * or pronoun in a clause's FIRST position means a subject-led descriptive
 * clause ("the market grew", "it fell"), never a subject-less imperative
 * ("avoid waste"). (#20949 item 6.)
 */
const IMPERATIVE_SUBJECT_WORD = new Set([
  "the", "a", "an", "this", "that", "these", "those",
  "my", "your", "his", "her", "its", "our", "their",
  "it", "they", "he", "she", "we", "you", "i", "there",
]);

/**
 * Finite / past-tense verbs that rule out an imperative read ANYWHERE in the
 * clause: be / have / do forms, modals, and past-tense irregulars mark a
 * descriptive clause ("margins fell", "revenue is", "costs have risen"), not
 * an imperative. Base-form imperatives (avoid, reduce, cut, …) are absent by
 * design — this set excludes descriptive clauses, it is not a list of verbs
 * the guard is allowed to rewrite. (#20949 item 6.)
 */
const IMPERATIVE_FINITE_VERB = new Set([
  "is", "are", "was", "were", "be", "been", "being",
  "has", "have", "had", "does", "did",
  "will", "would", "can", "could", "shall", "should", "may", "might", "must",
  "rose", "fell", "grew", "came", "went", "got", "took", "ran", "saw", "made",
  "found", "kept", "held", "left", "lost", "met", "sent", "spent", "built",
  "bought", "brought", "thought", "taught", "caught", "sold", "told", "stood",
]);

/**
 * True when the 2-3 words leading from a coordinating conjunction into a
 * threshold form a subject-less IMPERATIVE ("avoid waste", "reduce inventory",
 * "cut overhead") rather than a descriptive clause. Structural, not a verb
 * allowlist: the clause must not start with a subject (determiner / pronoun)
 * and must contain no finite or past-tense verb — the two signatures of a
 * clause that is reporting something instead of instructing. (#20949 item 6.)
 */
function coordClauseIsImperative(leadWords: string[]): boolean {
  if (leadWords.length < 2 || leadWords.length > 3) return false;
  const first = leadWords[0]!.toLowerCase().replace(/[^\w-]/g, "");
  if (IMPERATIVE_SUBJECT_WORD.has(first)) return false;
  return !leadWords.some((w) => {
    const lw = w.toLowerCase().replace(/[^\w-]/g, "");
    return IMPERATIVE_FINITE_VERB.has(lw) || (lw.length > 2 && lw.endsWith("ed"));
  });
}

/**
 * Closed-class clause openers: a pronoun or a modal starts a verb phrase and
 * can never head a noun coordination ("and it keeps rising", "and they can
 * exceed 30%"). Function words, not content verbs — listing them is not a
 * verb allowlist (#20949 item 6). The demonstratives (this/these/that/those)
 * are deliberately absent: they double as determiners, so "and this quarter's
 * costs" is a noun phrase, not a clause — their clause uses ("and this is
 * due") are caught by the finite-verb fallback below.
 */
const CLAUSE_PRONOUN = new Set(["it", "they", "he", "she", "we", "you", "i", "there"]);
const CLAUSE_MODAL = new Set(["will", "would", "can", "could", "shall", "should", "may", "might", "must"]);

/**
 * Unambiguous finite verbs — the FALLBACK clause signal for content without a
 * figure, pronoun or modal ("because rent is high", "since margins fall").
 * Deverbative nouns that commonly sit in an of-object are deliberately absent
 * ("cost", "spend", "review", "check", "track", "monitor", "need"), so noun
 * coordination ("of sales and marketing spend") is never mistaken for a clause
 * and keeps the safe skip. Since #20949 item 6 this list is a backstop, not the
 * mechanism: the structural signals (a verb-led threshold target, a pronoun or
 * modal opener) carry every clause boundary on their own.
 */
const CLAUSE_VERB = new Set([
  "is", "are", "was", "were", "be", "been",
  "has", "have", "had", "does", "do", "did",
  "will", "would", "can", "could", "shall", "should", "may", "might", "must",
  "keep", "keeps", "stay", "stays", "hold", "holds", "rise", "rises",
  "fall", "falls", "drop", "drops", "grow", "grows", "exceed", "exceeds",
  "cover", "covers", "pay", "pays", "reach", "reaches", "aim", "aims",
  "apply", "applies", "add", "adds", "include", "includes", "come", "comes",
  "go", "goes", "get", "gets", "make", "makes", "take", "takes", "set", "sets",
  "run", "runs", "limit", "limits", "remain", "remains", "climb", "climbs",
  "rose", "fell", "grew", "came", "went", "got", "took", "ran",
]);

/**
 * Base-form INSTRUCTION verbs that head a coordinate follow-up clause
 * (#20965 item 5). Two structural uses:
 *
 *   - tailBoundaryStartsClause: an of-tail boundary whose rest opens with one
 *     of these plus an object word ("and review your budget", "and track
 *     expenses") starts a follow-up CLAUSE, so the first figure rewrites
 *     instead of the whole candidate being skipped as noun coordination. A
 *     guard keeps a verb-homograph NOUN followed by its own threshold
 *     ("and budget below 60%") out of this read — that is a parallel noun
 *     phrase, not a clause.
 *   - the coordinate-threshold pass: a lead opening with one of these is a
 *     VERB-LED imperative ("avoid waste over 5%") whose threshold tail is
 *     dropped. Any other lead that still passes coordClauseIsImperative is a
 *     parallel NOUN PHRASE sharing the prescriptive verb ("food cost below
 *     60%" = Keep food cost below 60%) whose threshold is rewritten to
 *     "in check" — stripping it there stranded the bare noun ("and food
 *     cost.").
 *
 * Membership principle: a word belongs only when its VERB reading dominates
 * in first position of a bare coordinate clause. Common finance NOUNS that
 * head bare noun phrases without a determiner (budget, plan, forecast,
 * project, estimate, set, save, measure) are deliberately ABSENT, so
 * "budget review under 30%" reads as a noun phrase → "budget review in
 * check" rather than being dropped to the bare fragment "budget review".
 * Determiner-led nouns ("an increase", "the review") are already excluded
 * upstream by coordClauseIsImperative's IMPERATIVE_SUBJECT_WORD check. The
 * prescriptive heads (keep/maintain/stay/aim) are included defensively even
 * though the prescriptive pass normally claims them first.
 */
const FOLLOWUP_VERB = new Set([
  // Coordinate-imperative matrix verbs (#20949 item 6) — all clearly verbal.
  "avoid", "boost", "cap", "cut", "drive", "grow", "hold", "limit",
  "maximize", "maximise", "minimize", "minimise", "push", "reduce",
  "shrink", "trim",
  // Prescriptive heads (defensive) + the two verbs #20965 item 5 pins.
  "keep", "maintain", "stay", "stays", "aim", "review", "track",
  // Metric-tracking / follow-up instructions — verbal in first position.
  "monitor", "watch", "observe", "verify", "confirm", "validate", "compare",
  "analyze", "analyse", "assess", "evaluate", "study", "examine", "inspect",
  "audit", "calculate", "compute", "allocate", "assign", "reserve", "adjust",
  "revise", "update", "separate", "note", "flag", "log", "record", "check",
  "test", "increase", "decrease", "raise", "lower",
]);

/**
 * True when the words right after a tail boundary word carry a clause
 * (#20949 item 6, #20965 item 5). Structural first, verb list last:
 *   (a) another unsourced % target in a VERB-LED clause — the threshold must
 *       have a verb + object before it ("and maintain rent under 10%",
 *       "and avoid waste over 5%"); a bare noun before the figure
 *       ("…and marketing over 12%") is a noun phrase, not a clause;
 *   (b) a pronoun or modal opener — a function word heading a verb phrase;
 *   (c) a base-form INSTRUCTION verb + object opener ("and review your
 *       budget", "and track expenses") — a follow-up clause, not noun
 *       coordination (#20965 item 5): a coordinated noun ("and marketing
 *       spend") never opens with a bare instruction-verb form;
 *   (d) fallback: a finite verb in the opening words.
 * Noun coordination ("of sales and marketing", "of costs or expenses",
 * "of food and beverage") is a short noun phrase with no figure, no function
 * word, no instruction-verb opener and no finite verb, so it fails all four
 * and keeps the safe skip.
 */
function tailBoundaryStartsClause(rest: string): boolean {
  const target = THRESHOLD_TARGET.exec(rest);
  if (target) {
    // The figure must belong to a clause, not to a noun phrase: an imperative
    // carries a verb + object before its threshold ("avoid waste over 5%"),
    // while a coordinated noun does not ("marketing over 12%").
    const before = rest.slice(0, target.index).trim();
    if (before.split(/\s+/).filter(Boolean).length >= 2) return true;
  }
  const words = rest.trim().toLowerCase().split(/\s+/);
  const first = (words[0] ?? "").replace(/[^\w]/g, "");
  if (words.length > 1 && (CLAUSE_PRONOUN.has(first) || CLAUSE_MODAL.has(first))) return true;
  // #20965 item 5: verb + object ("review your budget", "track expenses") —
  // a bare instruction-verb form cannot head a noun coordination. Guard: a
  // threshold DIRECTLY after the word ("and review below 60%") marks a
  // verb-homograph NOUN with its own threshold — a parallel noun phrase,
  // which keeps the safe skip like any other noun coordination.
  if (words.length > 1 && FOLLOWUP_VERB.has(first)) {
    const afterFirst = rest.trim().split(/\s+/).slice(1).join(" ");
    if (!THRESHOLD_TARGET_AT_START.test(afterFirst)) return true;
  }
  return words
    .slice(0, 4)
    .some((w) => CLAUSE_VERB.has(w.replace(/[^\w-]/g, "")));
}

/**
 * Where a relative clause that starts just after `from` ends — the position
 * the rewrite span must reach so the clause is dropped WITH the of-object it
 * modifies (#20949 item 6). The clause runs to the end of the piece, or stops
 * before:
 *   - sentence-ending punctuation (a "." inside a decimal number is not one),
 *   - a comma that a coordinating conjunction follows — ", and keep rent…"
 *     opens an independent clause, and the comma survives with it,
 *   - ";" or ":".
 */
const RELATIVE_CLAUSE_END = /(?<!\d)[.!?](?!\d)|,\s*(?:and|but|or|so|yet|nor)\b|[;:]/;

function relativeClauseEnd(sentence: string, from: number): number {
  const rest = sentence.slice(from);
  const m = RELATIVE_CLAUSE_END.exec(rest);
  return m ? from + m.index : sentence.length;
}

/** The result of analyzing the text after a prescriptive percentage for an "of" tail. */
interface OfTailResult {
  /** The span end: extended past a clean " of <object>" tail, cut just before
   *  a clause-starting boundary word (#20926 item 6), or unchanged. */
  end: number;
  /** True when an " of …" tail cannot be consumed cleanly — it coordinates
   *  nouns, or an uncapturable object / over-long tail would leave a fragment —
   *  so the candidate must be skipped rather than rewritten into broken grammar
   *  (#20878 item 3, case 1). */
  skip: boolean;
}

/**
 * Analyzes the text directly after a prescriptive percentage for a trailing
 * " of <object>" complement ("under 20% of monthly sales"). A clean tail is
 * consumed by the rewrite span so the result is "Keep your inventory in
 * check." and never "…in check of monthly sales."
 *
 * A tail that runs into a conjunction or relative word (#20926 item 6) ends
 * the span BEFORE that word when the word starts a new clause — clause-like
 * content (a finite verb) follows within a few words. "Keep costs under 20%
 * of sales and keep rent under 10%." therefore rewrites to "Keep costs in
 * check and keep rent in check.": the unsourced figure goes, the boundary and
 * everything after it survive verbatim, and no "of" is left dangling. A stop
 * word that only coordinates nouns ("of sales and marketing") carries no
 * clause and keeps the candidate skipped. A tail the word pattern cannot
 * capture at all ("of $500", "of —the stores") or one that runs past the
 * capture window leaves a fragment either way and is skipped too — the
 * guard's rule is that it never emits "in check of …" (#20878 item 3, case 1).
 *
 * A RELATIVE word's clause modifies the of-object, so cutting before it would
 * leave the dangling "…in check that keep rising" (#20949 item 6). Those
 * clauses are dropped WITH the tail — the span runs to the end of the relative
 * clause (sentence end, an independent ", and …" clause, or ;/:) — so the
 * result reads naturally: "Keep costs under 20% of sales that keep rising." →
 * "Keep costs in check." A comma-separated non-restrictive clause
 * ("of sales, which keep rising") attaches the same way and is dropped too.
 */
function analyzeOfTail(sentence: string, end: number): OfTailResult {
  const afterMatch = sentence.slice(end);
  const m = afterMatch.match(OF_TAIL_RE);
  if (!m) {
    // No capturable tail. But an uncapturable " of …" (digits/punctuation-led
    // object) would still dangle after "in check", so skip those too.
    return { end, skip: /^\s+of\b/i.test(afterMatch) };
  }
  const words = m[1]!.toLowerCase().split(/\s+/);
  const stopIdx = words.findIndex((w: string) => OF_TAIL_STOP.has(w));
  if (stopIdx === 0) return { end, skip: true };
  if (stopIdx > 0) {
    // #20926 item 6: the tail runs into a boundary word. End the span before
    // it when it starts a new clause; noun coordination keeps the safe skip.
    // #21313 item 1: tokenized with the SAME word pattern as the capture so
    // abbreviation dots ("U.S.", "Inc.") keep the stop-word index aligned.
    const boundary = [...m[1]!.matchAll(OF_TAIL_WORD_GLOBAL)][stopIdx];
    if (boundary) {
      const boundaryStart = end + (m[0].length - m[1].length) + boundary.index;
      const rest = sentence.slice(boundaryStart + boundary[0].length);
      if (RELATIVE_WORD.has(boundary[0]!.toLowerCase())) {
        // #20949 item 6: the relative clause belongs to the of-object, so it
        // goes WITH the tail instead of dangling after "in check".
        return {
          end: relativeClauseEnd(sentence, boundaryStart + boundary[0].length),
          skip: false,
        };
      }
      if (tailBoundaryStartsClause(rest)) {
        // Walk the span end back over the whitespace so the replacement never
        // glues the next word onto "in check" / "closely".
        let cut = boundaryStart;
        while (cut > end && /\s/.test(sentence[cut - 1]!)) cut -= 1;
        return { end: cut, skip: false };
      }
    }
    return { end, skip: true };
  }
  const remainder = afterMatch.slice(m[0].length);
  // #20949 item 6: ", which keep rising" is a non-restrictive clause on the
  // of-object — dropped with the tail so it cannot dangle after "in check".
  const nonRestrictive = remainder.match(NON_RESTRICTIVE_RELATIVE);
  if (nonRestrictive) {
    return {
      end: relativeClauseEnd(sentence, end + m[0].length + nonRestrictive[0].length),
      skip: false,
    };
  }
  // The capture window is bounded; if another word (or a cut percentage sign)
  // follows it, the tail is longer than the span and consuming it would leave
  // a fragment behind.
  if (/^\s*[a-z0-9%]/i.test(remainder)) return { end, skip: true };
  return { end: end + m[0].length, skip: false };
}

/**
 * One percentage candidate: the exact span a rewrite replaces, the natural
 * wording that replaces it, and the full matched phrase the grounding check
 * reads its subject stems from. Spans never overlap (see collectPercentCandidates).
 */
interface PercentCandidate {
  start: number;
  end: number;
  replacement: string;
  phrase: string;
  /** #21083 item 6: unsourced descriptive benchmark — remove its whole sentence, never rephrase into another unsupported claim. */
  dropSentence?: boolean;
}

/**
 * #21027 item 4 (C-02 follow-up): a percentage RANGE — "between 55% and
 * 65%", "55% to 65%". The whole range is ONE candidate span, so a rewrite
 * can never leave a half-removed endpoint ("55% and a share", "between a
 * share and a share"). The optional "between" is part of the match so the
 * prescriptive read drops it together with the figures.
 */
const RANGE_BENCHMARK =
  /\b(?:between\s+)?\d+(?:\.\d+)?\s*(?:%|per\s?cent)\s+(?:and|to)\s+\d+(?:\.\d+)?\s*(?:%|per\s?cent)/gi;

/**
 * #21027 item 4 (C-02 follow-up): a descriptive benchmark predicated by a
 * copula — "…is generally 60% of total sales". Group 1 captures the copula
 * so the replacement keeps it ("is a share of"); the hedging/quantifying
 * adverbs are consumed INSIDE the span, so they are never stranded before
 * the replacement ("is approximately a share of" is not English).
 */
const DESCRIPTIVE_BENCHMARK =
  /\b(is|are)\s+(?:(?:generally|typically|usually|commonly|often|normally|approximately|roughly|about|around|nearly|almost)\s+)?\d+(?:\.\d+)?\s*(?:%|per\s?cent)\s+of\b/gi;

/** The prescriptive heads, for the range pass's verb-led read (#21027 item 4). */
const PRESCRIPTIVE_VERB_RE = /\b(?:keep|maintain|stay|stays|aim\s+for)\b/i;

/**
 * #21241 item 3 (round 4): a preposition that can sit just before a
 * prescriptive range ("Keep food cost AT 28% to 35%", "… around …", "… to …").
 * The prescriptive "in check" rewrite consumes it with the range so the result
 * is "Keep food cost in check" and never "… at in check". "for" is absent for
 * the same reason as in TRAILING_PREP: it is the tail of "aim for".
 */
const RANGE_LEAD_PREP = /\s+(?:at|around|about|near|to|of|in|on|by|with)\s*$/i;

/**
 * #21241 item 3: a conjunction that can open the range's own clause right
 * after a comma ("… costs, WHILE failures are 2% to 3%.") — stripped from the
 * grounding phrase of a clause-level removal so the subject stems stay scoped.
 */
const RANGE_CLAUSE_JOINER = /^\s*(?:while|whereas|when|whenever|although|though|since|unless|until|once|because)\b/i;

/**
 * #21241 item 3: a copula — its presence in the clause AFTER the last comma
 * marks that clause as descriptive ("failures ARE 2% to 3%"), so an earlier
 * prescriptive verb ("KEEP receipts and track costs, …") governing a different
 * subject must not make the range prescriptive.
 */
const RANGE_CLAUSE_COPULA = /\b(?:is|are|was|were|be|been)\b/i;

/**
 * #21241 item 3: the prescriptive read of a range is LOCAL to the range's own
 * clause. The clause after the last comma in `before` must carry the
 * prescriptive verb itself: an earlier "keep" governing a DIFFERENT subject
 * ("KEEP receipts and track costs, WHILE FAILURES ARE 2% to 3%.") does not
 * make the range prescriptive when the range's own clause has its own subject
 * + copula ("failures ARE …"). With no comma, the whole clause-local text is
 * the range's clause, so a prescriptive verb anywhere in it governs the range
 * ("KEEP FOOD COST at 28% to 35%" — "food cost" is the direct object).
 */
function rangeIsPrescriptive(before: string): boolean {
  const comma = before.lastIndexOf(",");
  if (comma === -1) return PRESCRIPTIVE_VERB_RE.test(before);
  const local = before.slice(comma + 1);
  // A copula in the local clause with no prescriptive verb marks it
  // descriptive on its own, whatever verb governs an earlier clause.
  if (RANGE_CLAUSE_COPULA.test(local) && !PRESCRIPTIVE_VERB_RE.test(local)) return false;
  return PRESCRIPTIVE_VERB_RE.test(before);
}

/** The clause-local text before `start` — after the last sentence/clause mark. */
function clauseBefore(sentence: string, start: number): string {
  const head = sentence.slice(0, start);
  const cut = Math.max(
    head.lastIndexOf("."), head.lastIndexOf("!"), head.lastIndexOf("?"),
    head.lastIndexOf(";"), head.lastIndexOf(":"),
  );
  return head.slice(cut + 1);
}

/**
 * The grounding phrase for a candidate whose match does not carry its own
 * subject (#21027 item 4): the match plus up to 4 preceding clause words, so
 * the subject stems (prime, cost, target, …) scope the grounding check the
 * same way the prescriptive and group-statistic phrases do.
 */
function contextPhrase(sentence: string, start: number, matchText: string): string {
  const words = clauseBefore(sentence, start).trim().split(/\s+/).filter(Boolean).slice(-4);
  return words.length ? `${words.join(" ")} ${matchText}` : matchText;
}

/**
 * True when a discount word sits in the match, in the 3 words right before
 * it, or in the 12 characters right after it — the offer guard the
 * prescriptive pass applies, extended to the range and copula reads
 * ("The discount is 20% of the price." is an offer, never a benchmark).
 */
function hasDiscountContext(sentence: string, start: number, end: number, matchText: string): boolean {
  if (DISCOUNT_WORD.test(matchText)) return true;
  if (DISCOUNT_WORD.test(sentence.slice(end, end + 12))) return true;
  return DISCOUNT_WORD.test(clauseBefore(sentence, start).trim().split(/\s+/).slice(-3).join(" "));
}

/**
 * Every benchmark/statistic candidate in one sentence, each with its own
 * span — so each percentage is checked and rewritten SEPARATELY (review
 * #20846 defect 1). Candidates are sorted by position and overlapping spans
 * are dropped, so a sentence with two thresholds ("… below 60% and … below
 * 30%") yields two independent candidates.
 */
function collectPercentCandidates(sentence: string): PercentCandidate[] {
  const out: PercentCandidate[] = [];
  // #20949 item 6: the coordinate-imperative pass below only fires in a
  // sentence that already carries a prescriptive benchmark candidate — the
  // coordinate clause of an advice sentence inherits its prescriptive force.
  let sawPrescriptive = false;
  for (const m of sentence.matchAll(PRESCRIPTIVE_BENCHMARK)) {
    const end = m.index! + m[0].length;
    // A discount word inside the phrase or right after it ("keep discounts
    // under 20%", "keep costs under 20% off") marks the figure as an offer,
    // never a benchmark (review #20846 defect 2).
    if (DISCOUNT_WORD.test(m[0]) || DISCOUNT_WORD.test(sentence.slice(end, end + 12))) continue;
    // #20878 item 3, case 3: when the prescriptive subject crosses a clause
    // boundary into a metric-tracking verb ("Stay responsive and track labor
    // below 25%"), "track labor in check" is unnatural — but skipping entirely
    // would leave the unsourced 25% benchmark standing. Replace only the
    // threshold tail with " closely" so the tracking verb and object stay
    // verbatim and the figure is removed ("track labor closely").
    if (hasTrackingClause(m[0])) {
      const tailMatch = THRESHOLD_TAIL.exec(m[0]);
      if (!tailMatch) continue;
      const tailEnd = analyzeOfTail(sentence, end);
      if (tailEnd.skip) continue;
      sawPrescriptive = true;
      out.push({
        start: m.index! + tailMatch.index,
        end: tailEnd.end,
        replacement: " closely",
        phrase: m[0],
      });
      continue;
    }
    // #20878 item 3, case 1: extend the span to consume a trailing
    // " of <object>" ("Keep your inventory under 20% of monthly sales." →
    // "Keep your inventory in check.") so the rewrite never leaves
    // "in check of ..." dangling. A tail that runs into a clause-starting
    // boundary word is cut before that word (#20926 item 6: "Keep costs under
    // 20% of sales and keep rent under 10%." → "Keep costs in check and keep
    // rent in check."); one that only coordinates nouns is skipped.
    const tail = analyzeOfTail(sentence, end);
    if (tail.skip) continue;
    // #20878 item 3, case 2: strip a trailing preposition from the subject
    // ("Keep waste to under 5%" → "Keep waste in check", never
    // "Keep waste to in check").
    const base = m[0].replace(THRESHOLD_TAIL, "").replace(TRAILING_PREP, "");
    sawPrescriptive = true;
    out.push({ start: m.index!, end: tail.end, replacement: `${base} in check`, phrase: m[0] });
  }
  for (const m of sentence.matchAll(GROUP_STATISTIC)) {
    const head = STAT_HEAD.exec(m[0]);
    if (!head) continue;
    // The replacement reads naturally at a sentence start or after a colon;
    // mid-sentence it stays lower-case, exactly as the old guard wrote it.
    const before = sentence.slice(0, m.index!).trim();
    const startsSentence = !before || /[.!?:]$/.test(before);
    const replacement = startsSentence || /^[A-Z]/.test(m[0]) ? "A share of" : "a share of";
    out.push({ start: m.index!, end: m.index! + head[0].length, replacement, phrase: m[0] });
  }
  // #21027 item 4 (C-02 follow-up): percentage RANGE benchmarks. Two reads —
  // a prescriptive range ("Keep prime cost between 55% and 65%.") rewrites to
  // "in check" like the threshold path (consuming a trailing " of <object>",
  // and skipping the whole candidate when that tail cannot be consumed
  // cleanly), while a descriptive range is an UNSOURCED CLAIM and must never
  // be reworded into "a substantial share" (#21241 item 3: that replaces one
  // unsupported claim with another). A descriptive range whose own clause is
  // introduced by a comma + conjunction ("… costs, WHILE failures are 2% TO
  // 3%.") loses just that clause and keeps the advice before it; any other
  // descriptive range loses its whole sentence through the same dropSentence
  // pipeline as the single-figure copula read (#21083 item 6). A range led by
  // "from" ("rose from 40% to 50%") narrates a change, not a benchmark: left
  // alone.
  for (const m of sentence.matchAll(RANGE_BENCHMARK)) {
    const start = m.index!;
    const end = start + m[0].length;
    const before = clauseBefore(sentence, start);
    if (/\bfrom\s*$/i.test(before)) continue;
    if (hasDiscountContext(sentence, start, end, m[0])) continue;
    const phrase = contextPhrase(sentence, start, m[0]);
    if (rangeIsPrescriptive(before)) {
      const tail = analyzeOfTail(sentence, end);
      if (tail.skip) continue;
      // #21241 item 3: a preposition stranded before the range ("Keep food
      // cost AT 28% to 35%") is consumed with the range, so the rewrite is
      // "… in check" and never "… at in check" / "… to in check". The prep
      // match swallows the whitespace around it, so the replacement carries
      // its own leading space in that case.
      let spanStart = start;
      let replacement = "in check";
      const prep = RANGE_LEAD_PREP.exec(before);
      if (prep) {
        spanStart = start - prep[0].length;
        replacement = " in check";
      }
      out.push({ start: spanStart, end: tail.end, replacement, phrase });
    } else {
      // #21241 item 3: clause-local removal first — when the range's own
      // clause opens with a comma + conjunction, the span runs from that
      // comma to the end of the range (and its consumable of-tail), so
      // "Keep receipts and track costs, WHILE failures are 2% to 3%." leaves
      // "Keep receipts and track costs." with no dangling ", while". Without
      // such a clause boundary the whole sentence goes.
      const comma = before.lastIndexOf(",");
      let clauseStart = -1;
      let clausePhrase = phrase;
      if (comma !== -1) {
        const after = before.slice(comma + 1);
        const joiner = RANGE_CLAUSE_JOINER.exec(after);
        if (joiner) {
          clauseStart = start - before.length + comma;
          const body = after.slice(joiner[0].length).trim();
          clausePhrase = body ? `${body} ${m[0]}` : phrase;
        }
      }
      const tail = clauseStart === -1 ? null : analyzeOfTail(sentence, end);
      if (clauseStart !== -1 && tail && !tail.skip) {
        // #21264 item 4 (round 5): clause-local removal is ONLY safe when the
        // removed clause runs cleanly to a sentence/clause boundary. Trailing
        // text inside the clause ("of transactions AND CAN HIDE FRAUD",
        // "EACH MONTH") would survive and reattach to the main clause,
        // changing the meaning — so any leftover non-boundary text after the
        // removal span drops the WHOLE sentence instead.
        const rest = sentence.slice(tail.end);
        // #21289 item 1 (round 6): the boundary anchors to the TRUE end of the
        // sentence — only whitespace, final punctuation and closing quotes may
        // remain after the span. A bare ellipsis is rejected (the piece splitter
        // cut "2% to 3%... and can hide fraud." mid-sentence), and any leftover
        // words (".S. transactions…") drop the whole sentence instead.
        if (/^\s*(?!\.\.)(?:[.!?]+["'’”)\]]*\s*)?$/.test(rest)) {
          out.push({ start: clauseStart, end: tail.end, replacement: "", phrase: clausePhrase });
          continue;
        }
      }
      out.push({ start, end, replacement: "", phrase, dropSentence: true });
    }
  }
  // #21027 item 4 (C-02 follow-up): a descriptive benchmark predicated by a
  // copula — "A typical prime cost target for restaurants is 60% of total
  // sales." #21083 item 6: DESCRIPTIVE_BENCHMARK matches ANY percentage of a
  // group ("failures are 3% of the total"), so rewording it to "a substantial
  // share" replaces one unsupported claim with another ("substantial"). Mark
  // the whole sentence for removal instead; surrounding sentences and every
  // owner/evidence/calculated figure stay untouched. Grounded claims skip via
  // candidateIsGrounded as before. A discount context ("The discount is 20%
  // of the price.") is an offer, not a benchmark.
  for (const m of sentence.matchAll(DESCRIPTIVE_BENCHMARK)) {
    const start = m.index!;
    const end = start + m[0].length;
    if (hasDiscountContext(sentence, start, end, m[0])) continue;
    out.push({
      start,
      end,
      replacement: "",
      phrase: contextPhrase(sentence, start, m[0]),
      dropSentence: true,
    });
  }
  // #20949 item 6: a coordinate imperative clause carries its own unsourced
  // figure ("…and avoid waste over 5%."). Its verb is not a prescriptive one,
  // so the pass above never sees it — but the figure is still an unsourced
  // benchmark and must not survive. Recognised STRUCTURALLY (no verb
  // allowlist): a coordinating conjunction, 2-3 lead words into the threshold,
  // no subject marker first ("the market grew" is descriptive), no finite or
  // past-tense verb anywhere in the lead ("margins fell" is descriptive) —
  // the signature of a subject-less imperative. The rewrite drops the threshold
  // tail and keeps the clause's wording ("…and avoid waste over 5%." →
  // "…and avoid waste."), preserving the second clause. Requires a
  // prescriptive candidate in the same sentence; a figure the owner or
  // evidence grounds is left untouched (see candidateIsGrounded).
  if (sawPrescriptive) {
    for (const m of sentence.matchAll(COORD_THRESHOLD_RE)) {
      const thrStart = m.index!;
      const thrEnd = thrStart + m[0].length;
      // Already a candidate of its own (prescriptive or group-statistic)?
      if (out.some((c) => thrStart < c.end && thrEnd > c.start)) continue;
      // Words between the LAST coordinating conjunction and the threshold.
      const conjs = [...sentence.slice(0, thrStart).matchAll(CONJUNCTION_RE)];
      const lead = conjs[conjs.length - 1];
      if (!lead) continue;
      const leadWords = sentence
        .slice(lead.index! + lead[0].length, thrStart)
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      if (!coordClauseIsImperative(leadWords)) continue;
      // A noun-coordination tail ("… over 5% of revenue and costs") is the
      // same safe-skip case as above — leave the whole figure alone.
      const tailEnd = analyzeOfTail(sentence, thrEnd);
      if (tailEnd.skip) continue;
      let dropStart = thrStart;
      while (dropStart > 0 && /\s/.test(sentence[dropStart - 1]!)) dropStart -= 1;
      // #20965 item 5: split the two coordinate reads by the lead's opening
      // word. A base-form instruction verb ("avoid waste over 5%") is a
      // VERB-LED imperative — the threshold tail is dropped and the clause's
      // wording kept, and the object alone is the grounding subject ("waste
      // over 5%" grounds on waste + 5, not on "avoid"). Any other lead
      // ("food cost below 60%", "health care under 10%") is a parallel NOUN
      // PHRASE sharing the prescriptive verb — Keep [food cost below 30%]
      // and [food cost below 60%] — so its threshold is rewritten to
      // "in check": dropping it stranded the bare noun ("and food cost.").
      // The whole noun phrase is the grounding subject there.
      const leadFirst = (leadWords[0] ?? "").toLowerCase().replace(/[^\w-]/g, "");
      const verbLed = FOLLOWUP_VERB.has(leadFirst);
      const subject = (verbLed ? leadWords.slice(1) : leadWords).join(" ");
      out.push({
        start: dropStart,
        end: tailEnd.end,
        replacement: verbLed ? "" : " in check",
        phrase: subject ? `${subject} ${m[0]}` : m[0],
      });
    }
  }
  out.sort((a, b) => a.start - b.start);
  const kept: PercentCandidate[] = [];
  let lastEnd = -1;
  for (const c of out) {
    if (c.start >= lastEnd) {
      kept.push(c);
      lastEnd = c.end;
    }
  }
  return kept;
}

function stemWord(w: string): string {
  const s = w.toLowerCase().replace(/[^a-z-]/g, "");
  if (s.endsWith("ies") && s.length > 4) return s.slice(0, -3) + "y";
  if (s.endsWith("s") && !s.endsWith("ss") && s.length > 4) return s.slice(0, -1);
  return s;
}

const SUBJECT_STOP = new Set([
  "keep", "maintain", "stay", "stays", "aim", "for", "below", "under", "above", "over",
  "less", "than", "more", "least", "most", "should", "must", "can", "could", "would",
  "the", "and", "that", "with", "this", "their", "your", "from", "into", "are", "was",
  "not", "all", "each", "every", "about", "around", "roughly", "nearly", "almost",
  "small", "most", "per", "cent", "pct", "off",
  // #21027 item 4: function words and hedging adverbs that never name the
  // subject of a benchmark, added so the range/copula grounding phrases scope
  // on real subject words (prime, cost, target, …) instead of these.
  "between", "approximately", "generally", "typically", "usually", "commonly",
  "often", "normally",
]);

function subjectStemsOf(matchText: string): string[] {
  // Include words in the match itself plus `of <group>` tails, minus numbers & verbs.
  const cleaned = matchText.replace(PCT_VALUE_RE, " ").replace(/\d+/g, " ");
  const words = (cleaned.match(/[a-z][a-z-]{2,}/gi) ?? [])
    .map(stemWord)
    .filter((w) => w.length >= 3 && !SUBJECT_STOP.has(w));
  return [...new Set(words)];
}

function segmentSupports(sentence: string, pctKey: string, stems: string[]): boolean {
  const keys = [...sentence.matchAll(PCT_VALUE_RE)].map((m) => figureKey(m[1] ?? m[0]));
  if (!keys.includes(pctKey)) return false;
  if (!stems.length) return true;
  const segStems = new Set(
    (sentence.toLowerCase().match(/[a-z][a-z-]{2,}/g) ?? []).map(stemWord),
  );
  return stems.every((s) => segStems.has(s));
}

/**
 * The grounding check for ONE candidate: the percentage key must appear in an
 * owner or evidence segment that ALSO carries the candidate's subject stems
 * (an unrelated 60% elsewhere must not legitimize prime-cost 60%), or a
 * calculate result must have produced it.
 */
function candidateIsGrounded(phrase: string, ownerSegments: string[], evidenceSegments: string[], calcKeys: Set<string>): boolean {
  const pctTok = phrase.match(new RegExp(PCT_VALUE_RE.source, "i"));
  const key = pctTok ? figureKey(pctTok[0].replace(/%|per\s?cent/gi, "").trim()) : null;
  if (!key) return true;
  if (calcKeys.has(key)) return true;
  const stems = subjectStemsOf(phrase);
  return (
    ownerSegments.some((s) => segmentSupports(s, key, stems)) ||
    evidenceSegments.some((s) => segmentSupports(s, key, stems))
  );
}

export function settleUnsourcedPercentages(text: string, opts: UnsourcedPercentOptions = {}): string {
  const body = String(text ?? "");
  if (!body || !/\d/.test(body)) return body;

  const toSegments = (v: string | string[] | undefined): string[] => {
    const parts = Array.isArray(v) ? v : v ? [v] : [];
    return parts
      .flatMap((p) => String(p ?? "").split(/\n+/))
      .flatMap((line) => line.split(/(?<=[.!?])\s+/))
      .map((s) => s.trim())
      .filter(Boolean);
  };
  const ownerSegments = toSegments(opts.ownerText);
  const evidenceSegments = toSegments(opts.evidenceText);
  const calcKeys = new Set<string>();
  for (const c of opts.calcTexts ?? []) {
    for (const m of String(c).matchAll(/\d+(?:\.\d+)?\s*(?:%|per\s?cent)/gi)) {
      const k = figureKey(m[0]);
      if (k) calcKeys.add(k);
    }
  }

  // Lines are walked as-is (line breaks survive byte-for-byte), and each line
  // is split into sentence pieces with their separators captured, so span
  // rewrites replace ONE phrase span and nothing else (review #20846 defect 3)
  // and flagged ungrounded descriptive sentences (#21083 item 6) are removed
  // whole while surviving sentences and separators stay intact.
  return body
    .split("\n")
    .map((line) => {
      // Even entries are sentences, odd entries the exact [ \t]+ separators
      // after them (same split as before). Sentence-level rewrites keep their
      // exact spans; a flagged ungrounded descriptive sentence is removed
      // whole (#21083 item 6) and the surviving sentences rejoin on the
      // original whitespace without double or trailing spaces. Line count is
      // always preserved.
      const parts = line.split(/(?<=[.!?])([ \t]+)/);
      const rawPieces: Array<{ piece: string; sep: string }> = [];
      for (let i = 0; i < parts.length; i += 2) {
        rawPieces.push({ piece: parts[i] ?? "", sep: parts[i + 1] ?? "" });
      }
      // #21313 item 1 (round 7): LOGICAL-SENTENCE GROUPING before any
      // classification. The raw splitter above cuts at EVERY ". " — including
      // abbreviation periods ("Acme Inc.", "U.S.") and ellipses ("2% to 3%
      // ...") — so one logical sentence landed in several pieces: a clause-
      // local removal left its tail behind ("Keep receipts. sales.") and a
      // dropped sentence orphaned capitalized ("Bank transactions…") or digit
      // ("3-month transactions…") continuations the old lowercase-only
      // DANGLING_START sweep could never catch. An abbreviation or ellipsis is
      // not a sentence end: merge those pieces so the range pass classifies,
      // rewrites or drops the WHOLE sentence once, uniformly for lowercase,
      // uppercase and digit continuations. Independent sentences (a true end
      // mark like "sales." / "records.") never merge, so they stay intact.
      const nodes: Array<{ piece: string; sep: string }> = [];
      for (const raw of rawPieces) {
        const prev = nodes[nodes.length - 1];
        if (prev && raw.piece && endsMidSentenceBoundary(prev.piece)) {
          prev.piece = `${prev.piece}${prev.sep}${raw.piece}`;
          prev.sep = raw.sep;
        } else {
          nodes.push({ piece: raw.piece, sep: raw.sep });
        }
      }
      const settled = nodes.map((n): string | null => {
        if (!n.piece) return n.piece;
        const candidates = collectPercentCandidates(n.piece);
        if (!candidates.length) return n.piece;
        const ungrounded = candidates.filter(
          (c) => !candidateIsGrounded(c.phrase, ownerSegments, evidenceSegments, calcKeys),
        );
        if (ungrounded.some((c) => c.dropSentence)) {
          console.warn(`[buzzy/percent] removed an unsourced descriptive benchmark sentence (${ungrounded[0]!.phrase})`);
          return null;
        }
        let out = n.piece;
        // Apply right-to-left so earlier spans keep their offsets.
        for (const c of [...candidates].reverse()) {
          if (candidateIsGrounded(c.phrase, ownerSegments, evidenceSegments, calcKeys)) continue;
          out = out.slice(0, c.start) + c.replacement + out.slice(c.end);
        }
        return out;
      });
      // #21313 item 1 (round 7): the round-6 afterDrop + DANGLING_START sweep
      // (drop the NEXT piece when it starts lower-case) is REPLACED by the
      // logical-sentence grouping above — abbreviation/ellipsis continuations
      // join their piece BEFORE classification, so a dropped sentence can
      // never orphan a tail regardless of capitalization or digits. Keeping
      // both would double-handle the same fragments.
      let lastKept = -1;
      for (let i = settled.length - 1; i >= 0; i--) {
        if (settled[i] !== null) {
          lastKept = i;
          break;
        }
      }
      let out = "";
      for (let i = 0; i < nodes.length; i++) {
        const s = settled[i];
        if (s === null) continue;
        out += s;
        if (i < lastKept) out += nodes[i]!.sep;
      }
      return out;
    })
    .join("\n");
}
