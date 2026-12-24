/**
 * CR-41 part 2 (#595) — the structure a web page actually has.
 *
 * `read_web_page` answers with the page's visible text, which keeps a price
 * table as a run of loose words: the columns are there in the words and gone in
 * the answer, so "what does the middle column say for the 2-year plan" cannot be
 * answered from it. This module extracts the tables themselves.
 *
 * No DOM, no dependency: a small scanner over the HTML. Deliberate limits, all
 * stated rather than guessed:
 *   - only the outermost `<table>` is read (a nested layout table inside a cell
 *     is part of that cell's text, not a second table);
 *   - `colspan` pads the row so the grid stays aligned; `rowspan` is not
 *     modelled, and a table that uses it is reported as `ragged` so the reply can
 *     say the grid may not line up rather than inventing the missing cells;
 *   - a header row is a `<thead>` row or a first row that is all `<th>`;
 *     otherwise every row is data and the columns are named `col_1`, `col_2`.
 *
 * Pure: no fetch, no Sql, no model. The caller fetches and applies the caps.
 */

export interface HtmlTable {
  /** `<caption>` text, when the page has one. */
  caption?: string;
  headers: string[];
  rows: string[][];
  /** True when `rowspan` cells were seen: the grid may not line up. */
  ragged: boolean;
  /** True when the headers were the page's own `<th>` row, not generated names. */
  headed: boolean;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  pound: "£",
  euro: "€",
  times: "×",
  hellip: "…",
};

export function decodeEntities(text: string): string {
  return String(text ?? "").replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      try {
        return String.fromCodePoint(code);
      } catch {
        return whole;
      }
    }
    const named = ENTITIES[body.toLowerCase()];
    return named ?? whole;
  });
}

/** A cell's visible text: tags gone, entities decoded, whitespace collapsed. */
export function cellText(html: string): string {
  return decodeEntities(
    String(html ?? "")
      .replace(/<br\s*\/?>/gi, " ")
      // A block inside a cell is a space, not a run-together word.
      .replace(/<\/(?:p|div|li|h[1-6])>/gi, " ")
      .replace(/<[^>]*>/g, ""),
  )
    .replace(/\s+/g, " ")
    .trim();
}

/** Strip what is never content: comments, scripts, styles, and nested tables. */
function stripNonContent(html: string): string {
  return html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, "")
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, "");
}

/** The outermost `<table>` blocks, in document order. */
function outerTableBlocks(html: string): string[] {
  const blocks: string[] = [];
  const open = /<table\b[^>]*>/gi;
  let m: RegExpExecArray | null;
  while ((m = open.exec(html))) {
    const start = m.index;
    let depth = 1;
    let i = start + m[0].length;
    const tag = /<\/?table\b[^>]*>/gi;
    tag.lastIndex = i;
    let t: RegExpExecArray | null;
    let end = -1;
    while ((t = tag.exec(html))) {
      if (/^<\/table/i.test(t[0])) {
        depth -= 1;
        if (depth === 0) {
          end = t.index + t[0].length;
          break;
        }
      } else {
        depth += 1;
      }
      i = t.index + t[0].length;
    }
    if (end < 0) break; // unclosed table: nothing trustworthy after this point
    blocks.push(html.slice(start, end));
    // A nested table is never a second block: resume after this one.
    open.lastIndex = end;
  }
  return blocks;
}

/** One row's cells, with colspan padding; reports whether any rowspan was seen. */
function rowCells(rowHtml: string): { cells: string[]; rowspan: boolean } {
  const cells: string[] = [];
  let rowspan = false;
  const cell = /<t([hd])\b([^>]*)>([\s\S]*?)<\/t\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = cell.exec(rowHtml))) {
    const attrs = m[2] || "";
    const span = Number((attrs.match(/\bcolspan\s*=\s*["']?(\d+)/i) || [])[1] ?? 1);
    if (/\browspan\s*=\s*["']?([2-9]|\d{2,})/i.test(attrs)) rowspan = true;
    cells.push(cellText(m[3]));
    for (let extra = 1; extra < Math.min(Math.max(span, 1), 64); extra++) cells.push("");
  }
  return { cells, rowspan };
}

/**
 * Every table on the page, outermost only, with the header rule above.
 * Empty tables (no rows, or rows with no cells) are dropped: a layout table is
 * not an answer.
 */
export function parseHtmlTables(html: string): HtmlTable[] {
  const source = stripNonContent(String(html ?? ""));
  const blocks = outerTableBlocks(source);
  const tables: HtmlTable[] = [];

  for (const block of blocks) {
    // The block's own tags come off first: a nested table inside a cell is part
    // of that cell's text, never this table's rows. (Stripping nested tables from
    // the whole block would eat the block itself — it starts with `<table`.)
    const inner = block.replace(/^<table\b[^>]*>/i, "").replace(/<\/table>\s*$/i, "");
    const withoutNested = inner.replace(/<table\b[\s\S]*?<\/table>/gi, " ");
    const caption = (withoutNested.match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i) || [])[1];
    const thead = (withoutNested.match(/<thead\b[^>]*>([\s\S]*?)<\/thead>/i) || [])[1] || "";
    const bodyHtml = withoutNested.replace(/<thead\b[^>]*>[\s\S]*?<\/thead>/gi, "");

    let ragged = false;
    const rowHtmls = (bodyHtml.match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || []).map((row) => row);
    const rows: string[][] = [];
    for (const rowHtml of rowHtmls) {
      const parsed = rowCells(rowHtml);
      if (parsed.rowspan) ragged = true;
      if (parsed.cells.length) rows.push(parsed.cells);
    }

    // A header row: the page's own `<thead>` cells, or a first row that is all
    // `<th>` and nothing else.
    let headers: string[] = [];
    let headed = false;
    if (thead.trim()) {
      const parsed = rowCells(thead);
      if (parsed.cells.length) {
        headers = parsed.cells;
        headed = true;
      }
    }
    if (!headers.length && rows.length) {
      const firstRowHtml = rowHtmls[0] || "";
      const thCount = (firstRowHtml.match(/<th\b/gi) || []).length;
      const tdCount = (firstRowHtml.match(/<td\b/gi) || []).length;
      if (thCount > 0 && tdCount === 0) {
        headers = rows.shift() as string[];
        headed = true;
      }
    }

    if (!rows.length && !headers.length) continue;
    const width = Math.max(headers.length, ...rows.map((r) => r.length), 0);
    if (!width) continue;
    if (!headers.length) headers = Array.from({ length: width }, (_, i) => `col_${i + 1}`);
    for (const row of rows) while (row.length < width) row.push("");

    tables.push({
      caption: caption ? cellText(caption) || undefined : undefined,
      headers,
      rows,
      ragged,
      headed,
    });
  }

  return tables;
}

/**
 * The table a question is most likely about: the one with the most cells
 * (a price list is bigger than a layout table), the first one on a tie.
 */
export function pickTable(tables: HtmlTable[]): { table: HtmlTable; index: number } | null {
  let best: { table: HtmlTable; index: number } | null = null;
  for (let i = 0; i < tables.length; i++) {
    const cells = tables[i].rows.length * Math.max(tables[i].headers.length, 1);
    const bestCells = best ? best.table.rows.length * Math.max(best.table.headers.length, 1) : -1;
    if (cells > bestCells) best = { table: tables[i], index: i };
  }
  return best;
}
