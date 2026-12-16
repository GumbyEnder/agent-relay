/**
 * BZ-F020 — minimal deterministic PDF renderer (no external dependency).
 *
 * One built-in Helvetica face, A4, 12pt/14.4pt leading, ~50 lines per page,
 * plus a Courier table mode at 9pt for fixed-width rows (CR-9 phase C: a memo
 * whose stress table re-flows into unaligned soup is not a memo a lender can
 * read, and a table rendered at 12pt costs a page it does not need).
 * Text streams are UNCOMPRESSED so the output is inspectable and testable
 * (QA-12: an export must contain exactly the chosen version's text).
 * This is a readable business PDF, not a layout engine — no fidelity claims.
 *
 * PAGE COUNT IS A FACT, NOT A GUESS. `renderTextPdfDocument` returns the page
 * count it actually produced, so CR-9 check C39 reads the renderer's number.
 * The renderer re-flows and never truncates: a body that needs three pages
 * produces three pages and says so. A truncated page 3 that "passes" a limit
 * check is the one outcome this file refuses to ship.
 */

import { stripInlineMarkup } from "./inlineMarkup";
import { layoutInfographic, renderInfographicSvg, type InfographicSpec } from "./infographic";

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 56;
const FONT_SIZE = 12;
const LEADING = 14.4;
const HEADING_SIZE = 14;
const HEADING_LEADING = 22.4;
const TITLE_SIZE = 16;
const TITLE_LEADING = 25.6;
const TABLE_SIZE = 9;
const TABLE_LEADING = 11.5;
/** Usable vertical space between margins; pagination counts height, not lines. */
const BODY_HEIGHT = PAGE_H - 2 * MARGIN;
const MAX_CHARS = 88; // rough Helvetica 12pt line width on A4 with margins
const TABLE_MAX_CHARS = 88; // Courier 9pt fits ~89 characters across the margins
const TABLE_GAP = 2;

export interface RenderedPdf {
  bytes: Uint8Array;
  /** Pages the renderer produced. C39 reads this, never a model's claim. */
  pageCount: number;
  /** true when maxPages was given and pageCount <= maxPages; null when not asked. */
  withinLimit: boolean | null;
}

export interface PdfRenderOptions {
  /** Render markdown pipe tables in fixed-width Courier columns. Default true. */
  tables?: boolean;
  /** Page budget, reported as `withinLimit`. The renderer never truncates. */
  maxPages?: number;
}

const WIN_ANSI: Record<string, number> = Object.fromEntries(
  Object.entries({ "€": 0x80, "‚": 0x82, "ƒ": 0x83, "„": 0x84, "…": 0x85, "†": 0x86, "‡": 0x87, "ˆ": 0x88, "‰": 0x89, "Š": 0x8a, "‹": 0x8b, "Œ": 0x8c, "Ž": 0x8e, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "˜": 0x98, "™": 0x99, "š": 0x9a, "›": 0x9b, "œ": 0x9c, "ž": 0x9e, "Ÿ": 0x9f })
);

function escapePdfText(s: string): string {
  return Array.from(s, (ch) => {
    const code = ch.codePointAt(0)!;
    const byte = WIN_ANSI[ch] ?? ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff) ? code : 0x3f);
    const value = String.fromCharCode(byte);
    return value === "\\" || value === "(" || value === ")" ? "\\" + value : value;
  }).join("");
}

function wrapLine(line: string): string[] {
  if (line.length <= MAX_CHARS) return [line];
  const out: string[] = [];
  let rest = line;
  while (rest.length > MAX_CHARS) {
    let cut = rest.lastIndexOf(" ", MAX_CHARS);
    if (cut < MAX_CHARS * 0.5) cut = MAX_CHARS;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest) out.push(rest);
  return out;
}

type Font = "F1" | "F2";

interface PdfLine {
  text: string;
  size: number;
  font: Font;
  height: number;
}

const isTableRow = (line: string): boolean => /^\s*\|.*\|\s*$/.test(line);
const isTableSeparator = (line: string): boolean =>
  isTableRow(line) &&
  line
    .trim()
    .slice(1, -1)
    .split("|")
    .every((cell) => /^\s*:?-{3,}:?\s*$/.test(cell));

function tableCells(line: string): string[] {
  return line
    .trim()
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim().replace(/[*`]/g, ""));
}

/** Fit cells into TABLE_MAX_CHARS: natural widths first, then proportional clip. */
function layoutTable(rows: string[][]): string[] {
  const cols = rows.reduce((n, row) => Math.max(n, row.length), 0);
  const widths: number[] = new Array(cols).fill(0);
  for (const row of rows) {
    for (let c = 0; c < cols; c++) widths[c] = Math.max(widths[c]!, (row[c] ?? "").length);
  }
  const gaps = TABLE_GAP * Math.max(0, cols - 1);
  const natural = widths.reduce((a, b) => a + b, 0) + gaps;
  if (natural > TABLE_MAX_CHARS) {
    // Shrink the widest columns first, floor at 6 characters: a numeric column
    // clipped to three digits silently changes the number, which is worse than
    // a cramped table.
    let over = natural - TABLE_MAX_CHARS;
    while (over > 0) {
      let widest = 0;
      for (let c = 1; c < cols; c++) if (widths[c]! > widths[widest]!) widest = c;
      if (widths[widest]! <= 6) break;
      widths[widest]! -= 1;
      over -= 1;
    }
  }
  const pad = (cell: string, width: number): string => {
    const text = cell.length <= width ? cell : cell.slice(0, Math.max(1, width - 2)) + "..";
    return text.padEnd(width, " ");
  };
  return rows.map((row) => {
    const cells: string[] = [];
    for (let c = 0; c < cols; c++) cells.push(pad(row[c] ?? "", widths[c]!));
    return cells.join(" ".repeat(TABLE_GAP)).trimEnd();
  });
}

/** Walk the body, turning markdown pipe tables into fixed-width blocks. */
function bodyLines(body: string, tables: boolean): PdfLine[] {
  const out: PdfLine[] = [];
  const raw = body.split("\n");
  for (let i = 0; i < raw.length; i++) {
    const line = raw[i]!;
    if (tables && isTableRow(line)) {
      const rows: string[][] = [];
      let j = i;
      let headerSeen = false;
      while (j < raw.length && isTableRow(raw[j]!)) {
        if (isTableSeparator(raw[j]!)) {
          j++;
          continue;
        }
        rows.push(tableCells(raw[j]!));
        headerSeen = true;
        j++;
      }
      if (headerSeen && rows.length) {
        for (const text of layoutTable(rows)) {
          out.push({ text, size: TABLE_SIZE, font: "F2", height: TABLE_LEADING });
        }
        i = j - 1;
        continue;
      }
    }
    const heading = line.match(/^#{1,3}\s+(.*)$/);
    if (heading) {
      out.push({ text: stripInlineMarkup(heading[1]!, { code: "keep" }), size: HEADING_SIZE, font: "F1", height: HEADING_LEADING });
      continue;
    }
    // Same rule as the Word export: inline markdown is not a PDF paragraph
    // (room 13888 b printed the `**` open-questions header into the file). The
    // backticks stay on this leg: one built-in face means no mono run, and a
    // bare word is a worse signal than a visible pair (room 13909).
    for (const wrapped of wrapLine(stripInlineMarkup(line, { code: "keep" }))) {
      out.push({ text: wrapped, size: FONT_SIZE, font: "F1", height: LEADING });
    }
  }
  return out;
}

/**
 * Render a body and report how many pages it actually took.
 * Deterministic: same input, same bytes, same page count.
 */
export function renderTextPdfDocument(
  title: string,
  body: string,
  options: PdfRenderOptions = {},
): RenderedPdf {
  const lines: PdfLine[] = [
    { text: title, size: TITLE_SIZE, font: "F1", height: TITLE_LEADING },
    { text: "", size: FONT_SIZE, font: "F1", height: LEADING },
    ...bodyLines(body, options.tables !== false),
  ];

  const pages: PdfLine[][] = [];
  let current: PdfLine[] = [];
  let used = 0;
  for (const line of lines) {
    if (used + line.height > BODY_HEIGHT && current.length) {
      pages.push(current);
      current = [];
      used = 0;
    }
    current.push(line);
    used += line.height;
  }
  if (current.length) pages.push(current);
  if (!pages.length) pages.push([{ text: "(empty)", size: FONT_SIZE, font: "F1", height: LEADING }]);

  // Object assembly: 1 catalog, 2 pages tree, 3 Helvetica, 4 Courier,
  // then per page: content + page.
  const objects: string[] = [];
  const pageObjIds: number[] = [];
  const contentObjIds: number[] = [];
  for (let i = 0; i < pages.length; i++) {
    contentObjIds.push(5 + i * 2);
    pageObjIds.push(6 + i * 2);
  }

  objects[0] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[1] = `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pages.length} >>`;
  objects[2] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>";

  pages.forEach((pageLines, i) => {
    const ops: string[] = ["BT"];
    let y = PAGE_H - MARGIN;
    let prevKey = "";
    for (const line of pageLines) {
      const key = `${line.font} ${line.size}`;
      if (key !== prevKey) {
        ops.push(`/${line.font} ${line.size} Tf`);
        prevKey = key;
      }
      ops.push(`1 0 0 1 ${MARGIN} ${y.toFixed(2)} Tm (${escapePdfText(line.text)}) Tj`);
      y -= line.height;
    }
    ops.push("ET");
    const stream = ops.join("\n");
    objects[contentObjIds[i]! - 1] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
    objects[pageObjIds[i]! - 1] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] ` +
      `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjIds[i]} 0 R >>`;
  });

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (const off of offsets) {
    pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  return {
    bytes: new Uint8Array(Buffer.from(pdf, "latin1")),
    pageCount: pages.length,
    withinLimit:
      typeof options.maxPages === "number" ? pages.length <= options.maxPages : null,
  };
}

/** Render plain text (markdown-ish headings become larger lines). */
export function renderTextPdf(title: string, body: string): Uint8Array {
  return renderTextPdfDocument(title, body).bytes;
}

// ── CR-52: the infographic PDF ─────────────────────────────────────────
//
// The picture on the page and the picture in the PDF must be the SAME
// drawing. Writing a second layout computation in PDF would let the two
// drift (one wraps the deck, the other clips it), so this emitter reads the
// SVG the renderer produced — a subset we generate ourselves, with fixed
// attribute order — and replays its <rect> and <text> elements as PDF
// operators. No fonts to embed: the renderer already picks Helvetica, which
// is a PDF base-14 face. Streams stay uncompressed so the PDF is inspectable
// and a test can look for a figure's own string.

interface RectOp {
  x: number; y: number; w: number; h: number;
  fill: string | null; stroke: string | null;
}
interface TextOp {
  x: number; y: number; size: number; bold: boolean;
  fill: string; text: string;
}

function attrs(raw: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of raw.matchAll(/([a-zA-Z-]+)="([^"]*)"/g)) out[m[1]!] = m[2]!;
  return out;
}

function unescapeXml(s: string): string {
  return s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

function pdfColor(hex: string): string {
  const h = hex.replace(/^#/, "");
  const full = h.length === 3 ? h.split("").map((c) => c + c).join("") : h;
  const n = Number.parseInt(full.slice(0, 6), 16);
  if (!Number.isFinite(n)) return "0 0 0";
  const r = ((n >> 16) & 0xff) / 255;
  const g = ((n >> 8) & 0xff) / 255;
  const b = (n & 0xff) / 255;
  return `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)}`;
}

// ── text-anchor: the one SVG layout rule a PDF operator does not inherit ──
//
// PDF's text matrix always places the START of the string at x; SVG's
// text-anchor="middle" places its CENTRE there. On a slide-layout column chart
// the renderer anchors the bar values and the row labels in the middle of each
// column, so replaying x as a left edge printed 3900 / 4050 / 4200 and Week 1-3
// shifted right by half their own width — they sat on the right half of the bar.
// The offset is half (middle) or all (end) of the advance width, so the widths
// below are the real Helvetica and Helvetica-Bold AFM advances for the WinAnsi
// base range (/1000 em), not a 0.53-per-char guess: a centring error of a couple
// of points is exactly the kind of "looks nearly right" the owner circles.
const HELV = [
  // 32..126
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];
const HELV_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584, 611,
  975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333, 584, 556,
  333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611,
  611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280, 389, 584,
];
/** Characters the renderer actually emits above 126 (dashes, ellipsis, quotes). */
const HELV_EXTRA: Record<number, [number, number]> = {
  0x2013: [556, 500], // –
  0x2014: [1000, 1000], // —
  0x2018: [222, 278], // ‘
  0x2019: [222, 278], // ’
  0x201c: [333, 500], // “
  0x201d: [333, 500], // ”
  0x2026: [1000, 1000], // …
  0x2022: [350, 350], // •
};

/** Advance width of `text` in Helvetica (or Helvetica-Bold) at `size` points. */
export function helveticaTextWidth(text: string, size: number, bold = false): number {
  const table = bold ? HELV_BOLD : HELV;
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code >= 32 && code <= 126) em += table[code - 32]!;
    else em += HELV_EXTRA[code]?.[bold ? 1 : 0] ?? 556;
  }
  return (em / 1000) * size;
}

/** The x shift a text-anchor asks for, given the string's own width. */
export function textAnchorOffset(anchor: string | undefined, width: number): number {
  if (anchor === "middle") return width / 2;
  if (anchor === "end") return width;
  return 0;
}

export function renderInfographicPdf(spec: InfographicSpec): Uint8Array {
  const frames = layoutInfographic(spec);
  const svg = renderInfographicSvg(spec);
  const width = frames.width;
  const height = frames.height;

  const ops: string[] = [];
  for (const m of svg.matchAll(/<rect ([^>]*?)\/>/g)) {
    const a = attrs(m[1]!);
    const rect: RectOp = {
      x: Number(a.x), y: Number(a.y), w: Number(a.width), h: Number(a.height),
      fill: a.fill && a.fill !== "none" ? a.fill : null,
      stroke: a.stroke && a.stroke !== "none" ? a.stroke : null,
    };
    if (![rect.x, rect.y, rect.w, rect.h].every(Number.isFinite)) continue;
    // SVG is top-down, PDF bottom-up: the rect's bottom edge flips.
    const py = height - (rect.y + rect.h);
    if (rect.fill) ops.push(`${pdfColor(rect.fill)} rg`, `${rect.x} ${py} ${rect.w} ${rect.h} re`, "f");
    if (rect.stroke) ops.push(`${pdfColor(rect.stroke)} RG`, "1 w", `${rect.x} ${py} ${rect.w} ${rect.h} re`, "S");
  }
  // Text after shapes: the SVG draws it after its cards, and the order is the
  // one the renderer chose (a card's fill must never cover its words).
  for (const m of svg.matchAll(/<text ([^>]*)>([^<]*)<\/text>/g)) {
    const a = attrs(m[1]!);
    const size = Number(a["font-size"]);
    const x = Number(a.x);
    const y = Number(a.y);
    if (![size, x, y].every(Number.isFinite)) continue;
    const text = unescapeXml(m[2]!);
    if (!text) continue;
    const bold = a["font-weight"] === "700";
    const font = bold ? "/F2" : "/F1";
    // A left-anchored label keeps its x exactly; only middle/end move, by the
    // string's own advance width.
    const startX = x - textAnchorOffset(a["text-anchor"], helveticaTextWidth(text, size, bold));
    ops.push(
      "BT",
      `${pdfColor(a.fill ?? "#000000")} rg`,
      `${font} ${size} Tf`,
      `1 0 0 1 ${Number(startX.toFixed(2))} ${(height - y).toFixed(2)} Tm`,
      `(${escapePdfText(text)}) Tj`,
      "ET",
    );
  }
  // The <title> element is metadata, not ink; the headline is drawn as text.
  const stream = ops.join("\n");

  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] ` +
      "/Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
  ];

  let pdf = "%PDF-1.4\n";
  const offsets: number[] = [];
  for (let i = 0; i < objects.length; i++) {
    offsets.push(pdf.length);
    pdf += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += "0000000000 65535 f \n";
  for (const off of offsets) pdf += `${String(off).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  return new Uint8Array(Buffer.from(pdf, "latin1"));
}
