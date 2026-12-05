/**
 * Read a CSV or XLSX from a buzzy_assets row and return structured rows.
 *
 * Read-only by construction: no INSERT/UPDATE/DELETE, no fetch, no model call.
 * No registry entry, no UI, no route — wiring comes later.
 */

import type { Sql } from "@/lib/db";
import ExcelJS from "exceljs";

// ── Constants ──────────────────────────────────────────────────────────

export const TABLE_MAX_BYTES = 2 * 1024 * 1024; // 2 MiB
export const TABLE_MAX_ROWS = 200;
export const TABLE_MAX_COLS = 64;
export const TABLE_CELL_MAX = 500;

// ── Result types ───────────────────────────────────────────────────────

export interface TableSuccess {
  ok: true;
  headers: string[];
  rows: string[][];
  rowCount: number;
  truncatedRows: boolean;
  truncatedCols: boolean;
  source: { filename: string; contentType: string | null };
  sheet?: string;
}

export interface TableFailure {
  ok: false;
  code: "not_found" | "empty" | "too_large" | "bad_format" | "encrypted" | "no_sheet";
  error: string;
}

export type TableResult = TableSuccess | TableFailure;

// ── CSV parsing (RFC 4180) ────────────────────────────────────────────

function parseCsvLines(bytes: Uint8Array): string[][] {
  // Strip UTF-8 BOM
  let text = "";
  let offset = 0;
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    offset = 3;
  }
  text = new TextDecoder("utf-8", { fatal: false }).decode(bytes.slice(offset));

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;

  while (i < text.length) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (i + 1 < text.length && text[i + 1] === '"') {
          field += '"';
          i += 2;
        } else {
          inQuotes = false;
          i += 1;
        }
      } else if (ch === "\r") {
        // Normalize \r to \n inside quoted fields (RFC 4180 §2.5.2)
        field += "\n";
        i += 1;
        // Skip trailing \n (CRLF → LF)
        if (i < text.length && text[i] === "\n") {
          i += 1;
        }
      } else {
        field += ch;
        i += 1;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
        i += 1;
      } else if (ch === ",") {
        row.push(field);
        field = "";
        i += 1;
      } else if (ch === "\r") {
        // CRLF or bare CR — end of row
        row.push(field);
        field = "";
        rows.push(row);
        row = [];
        if (i + 1 < text.length && text[i + 1] === "\n") {
          i += 2;
        } else {
          i += 1;
        }
      } else if (ch === "\n") {
        row.push(field);
        field = "";
        rows.push(row);
        row = [];
        i += 1;
      } else {
        field += ch;
        i += 1;
      }
    }
  }

  // Last field/row (no trailing newline)
  if (field || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  return rows;
}

function sanitizeCell(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length > TABLE_CELL_MAX) {
    return trimmed.slice(0, TABLE_CELL_MAX) + "…";
  }
  return trimmed;
}

function parseCsv(bytes: Uint8Array): { headers: string[]; rows: string[][]; truncatedCols: boolean } {
  const allRows = parseCsvLines(bytes);
  if (allRows.length === 0) {
    return { headers: [], rows: [], truncatedCols: false };
  }

  // Header row: first non-empty row
  let headerIdx = 0;
  while (headerIdx < allRows.length && allRows[headerIdx].every((c: string) => c.trim() === "")) {
    headerIdx++;
  }
  if (headerIdx >= allRows.length) {
    return { headers: [], rows: [], truncatedCols: false };
  }

  const headers = allRows[headerIdx].map((h: string) => h.trim());
  const dataRows = allRows.slice(headerIdx + 1);

  // Name unnamed columns
  for (let ci = 0; ci < headers.length; ci++) {
    if (headers[ci] === "") {
      headers[ci] = `col_${ci + 1}`;
    }
  }

  const truncatedCols = headers.length > TABLE_MAX_COLS;

  // Sanitize and truncate rows/cols
  const resultRows: string[][] = [];
  const colLimit = Math.min(headers.length, TABLE_MAX_COLS);

  for (const r of dataRows) {
    if (resultRows.length >= TABLE_MAX_ROWS) break;
    const cells: string[] = [];
    for (let ci = 0; ci < colLimit; ci++) {
      cells.push(sanitizeCell(r[ci] ?? ""));
    }
    resultRows.push(cells);
  }

  return { headers: headers.slice(0, TABLE_MAX_COLS), rows: resultRows, truncatedCols };
}

// ── XLSX parsing ──────────────────────────────────────────────────────

function formatXlsxValue(val: unknown, result?: unknown): string {
  if (val === null || val === undefined) return "";
  // ExcelJS formula object: { formula: "...", result: <number|string> }
  if (typeof val === "object" && !Array.isArray(val) && "formula" in val && "result" in val) {
    const r = (val as any).result;
    if (r === null || r === undefined) return "";
    if (r instanceof Date) return formatXlsxValue(r);
    return String(r);
  }
  // Plain formula string like "=1+2" — use cell.result if available
  if (typeof val === "string" && val.startsWith("=") && result !== undefined && result !== null) {
    if (result instanceof Date) return formatXlsxValue(result);
    return String(result);
  }
  if (val instanceof Date) {
    // ISO YYYY-MM-DD
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, "0");
    const d = String(val.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }
  if (typeof val === "number") {
    return String(val);
  }
  return String(val);
}

async function parseXlsx(bytes: Uint8Array): Promise<{
  headers: string[];
  rows: string[][];
  truncatedCols: boolean;
  sheet?: string;
}> {
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(bytes) as any);

  const ws = workbook.worksheets[0];
  if (!ws) {
    throw new Error("no_sheet");
  }

  // Determine the used range
  let maxRow = 0;
  let maxCol = 0;
  ws.eachRow({ includeEmpty: false }, (row: ExcelJS.Row, rowNumber: number) => {
    if (rowNumber > maxRow) maxRow = rowNumber;
    row.eachCell({ includeEmpty: false }, (cell: ExcelJS.Cell, colNumber: number) => {
      if (colNumber > maxCol) maxCol = colNumber;
    });
  });

  if (maxRow === 0) {
    return { headers: [], rows: [], truncatedCols: false };
  }

  const originalColCount = maxCol;
  const truncatedCols = originalColCount > TABLE_MAX_COLS;

  // Header row (row 1)
  const headers: string[] = [];
  for (let ci = 1; ci <= Math.min(maxCol, TABLE_MAX_COLS); ci++) {
    const cell = ws.getRow(1).getCell(ci);
    const val = formatXlsxValue(cell.value, cell.result);
    headers.push(sanitizeCell(val));
  }

  // Name unnamed columns
  for (let ci = 0; ci < headers.length; ci++) {
    if (headers[ci] === "") {
      headers[ci] = `col_${ci + 1}`;
    }
  }

  // Data rows
  const resultRows: string[][] = [];
  for (let ri = 2; ri <= maxRow && resultRows.length < TABLE_MAX_ROWS; ri++) {
    const row = ws.getRow(ri);
    const cells: string[] = [];
    for (let ci = 1; ci <= Math.min(maxCol, TABLE_MAX_COLS); ci++) {
      const cell = row.getCell(ci);
      cells.push(sanitizeCell(formatXlsxValue(cell.value, cell.result)));
    }
    resultRows.push(cells);
  }

  return {
    headers: headers.slice(0, TABLE_MAX_COLS),
    rows: resultRows,
    truncatedCols,
    sheet: ws.name,
  };
}

// ── Public API ─────────────────────────────────────────────────────────

function isXlsxLike(contentType: string | null, filename: string): boolean {
  if (contentType === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") return true;
  if (contentType === "application/vnd.ms-excel") return true;
  const ext = filename.split(".").pop()?.toLowerCase();
  return ext === "xlsx" || ext === "xls";
}

export async function parseTableBytes(
  bytes: Uint8Array,
  filename: string,
  contentType?: string | null,
): Promise<{
  headers: string[];
  rows: string[][];
  truncatedRows: boolean;
  truncatedCols: boolean;
  sheet?: string;
}> {
  const isXlsx = isXlsxLike(contentType ?? null, filename);

  let parsed: { headers: string[]; rows: string[][]; truncatedCols: boolean; sheet?: string };

  if (isXlsx) {
    try {
      parsed = await parseXlsx(bytes);
    } catch (err) {
      // exceljs throws on bad/encrypted files — surface as bad_format
      if (err instanceof Error && /encrypted|password/i.test(err.message)) {
        throw { code: "encrypted" as const, error: "The spreadsheet is encrypted." };
      }
      throw { code: "bad_format" as const, error: "The file is not a recognisable spreadsheet." };
    }
  } else {
    // Treat as CSV
    parsed = parseCsv(bytes);
  }

  const truncatedRows = parsed.rows.length >= TABLE_MAX_ROWS;

  return {
    headers: parsed.headers,
    rows: parsed.rows,
    truncatedRows,
    truncatedCols: parsed.truncatedCols,
    sheet: parsed.sheet,
  };
}

/**
 * Read a table from the person's buzzy_assets.
 *
 * Resolves `ref` against `buzzy_assets` for `userId` only:
 *   - numeric id → row with that id
 *   - otherwise → filename exact or case-insensitive match, newest first
 */
export async function readTable(
  sql: Sql,
  userId: string,
  ref: string,
): Promise<TableResult> {
  // Resolve the asset
  let assetRow: { id: string; filename: string; content_type: string | null; bytes: number; body: Uint8Array | Buffer } | null = null;

  // Try numeric id first
  const numericId = Number(ref);
  if (!Number.isNaN(numericId) && Number.isFinite(numericId)) {
    const rows = await sql<Record<string, unknown>>`
      SELECT id, filename, content_type, bytes, body
      FROM buzzy_assets
      WHERE user_id = ${userId} AND id = ${numericId}
      ORDER BY created_at DESC
      LIMIT 1
    `;
    if (rows.length > 0) {
      assetRow = rows[0] as any;
    }
  }

  // Fallback: filename match (exact, then insensitive), newest first
  if (!assetRow) {
    const rows = await sql<Record<string, unknown>>`
      SELECT id, filename, content_type, bytes, body
      FROM buzzy_assets
      WHERE user_id = ${userId}
        AND (filename = ${ref} OR LOWER(filename) = LOWER(${ref}))
      ORDER BY created_at DESC
      LIMIT 1
    `;
    if (rows.length > 0) {
      assetRow = rows[0] as any;
    }
  }

  if (!assetRow) {
    return { ok: false, code: "not_found", error: `Asset "${ref}" not found.` };
  }

  // Size check before parsing
  const byteLen = assetRow.bytes ?? 0;
  if (byteLen === 0) {
    return { ok: false, code: "empty", error: "The file is empty." };
  }
  if (byteLen > TABLE_MAX_BYTES) {
    return { ok: false, code: "too_large", error: `The file is ${byteLen.toLocaleString()} bytes — the limit is ${TABLE_MAX_BYTES.toLocaleString()}.` };
  }

  // Parse
  try {
    const parsed = await parseTableBytes(assetRow.body as Uint8Array, assetRow.filename, assetRow.content_type);
    return {
      ok: true,
      headers: parsed.headers,
      rows: parsed.rows,
      rowCount: parsed.rows.length,
      truncatedRows: parsed.truncatedRows,
      truncatedCols: parsed.truncatedCols,
      source: { filename: assetRow.filename, contentType: assetRow.content_type },
      sheet: parsed.sheet,
    };
  } catch (err) {
    if (err && typeof err === "object" && "code" in err) {
      const e = err as { code: string; error: string };
      return { ok: false, code: e.code as any, error: e.error };
    }
    return { ok: false, code: "bad_format", error: "The file could not be parsed." };
  }
}

// ── The chat tool (CR-41 part 1, wired by the parent) ────────────────────
// One read-only tool over the module above. `always` means registrable on any
// turn; the SURFACE rule in server.ts is what offers it only when the words ask
// for a table, because a non-empty tool list turns streaming off.

export const READ_TABLE_TOOL = {
  type: "function",
  function: {
    name: "read_table",
    description:
      "Read the rows of a CSV or Excel file the person already uploaded (a Library file or an attachment). " +
      "Returns headers and up to 200 rows of values as data. Read-only; never writes and never fetches the web.",
    parameters: {
      type: "object",
      properties: {
        ref: {
          type: "string",
          description: "The file's exact stored name (or its numeric asset id). Use the name as it appears in the Library; if you are unsure, ask which file.",
        },
      },
      required: ["ref"],
    },
  },
} as const;

/**
 * Did the owner ask, in words, to read a table they already have?
 *
 * Narrow on purpose: a spreadsheet word alone is not enough ("put a table on the
 * board"), and a making verb rules the turn out (that is a render, not a read).
 */
export function asksToReadTable(message: string): boolean {
  const m = String(message || "").trim();
  if (!m) return false;
  if (/^\s*(?:make|create|render|draw|build|generate|export|add|put|save|store|keep)\b/i.test(m)) return false;
  if (!/\b(?:csv|xlsx|xls|spreadsheet|sheet|table)\b/i.test(m)) return false;
  if (/\b(?:per\s+my|according\s+to)\b/i.test(m)) return true;
  return /\b(?:read|open|look\s+at|check|parse|from|in|what(?:'s|\s+is)?\s+(?:in|on)|how\s+many|total|column|row|header|cell|value)\b/i.test(m);
}
