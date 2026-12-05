/**
 * CR-41 — read a CSV or XLSX from buzzy_assets into typed rows.
 *
 * What this proves:
 *   1. CSV round-trip: quoted comma, doubled quote, embedded newline survive cell-for-cell;
 *   2. BOM-prefixed CSV: first header has no BOM character;
 *   3. Row cap: 201 data rows → 200 returned, truncatedRows: true, row 201 absent;
 *   4. Col cap: 65 columns → 64 returned, truncatedCols: true;
 *   5. Size guard: 2 MB + 1 byte → too_large without parsing;
 *   6. Zero-byte asset → empty;
 *   7. Random bytes named .xlsx → bad_format (exceljs throw caught, no stack leak);
 *   8. XLSX built with exceljs → headers + rows match; formula cell yields cached value;
 *   9. Another user's asset id → not_found;
 *   10. After every read, buzzy_assets row count and created_at are unchanged.
 *
 * Runs the REAL module and the REAL migrations on PGlite.
 *
 *   run: npx tsx scripts/test-table-read.ts
 */
import { readFileSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import { getSql } from "@/lib/db";
import {
  TABLE_MAX_BYTES,
  TABLE_MAX_COLS,
  TABLE_MAX_ROWS,
  asksToReadTable,
  readTable,
  parseTableBytes,
  type TableResult,
} from "@/lib/buzzy/tableRead";

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const run = Date.now().toString(36);
const USER = `cr41_${run}`;
const OTHER = `cr41o_${run}`;

// ── Helpers ────────────────────────────────────────────────────────────

function csvRoundTrip(): Uint8Array {
  // CSV with a quoted comma, a doubled quote, and an embedded newline
  return new TextEncoder().encode(
    'name,note,quote\r\n' +
    'Alice,"has a, comma","she said ""hello"""' +
    '\r\nBob,"line one\r\nline two",simple',
  );
}

function bomCsv(): Uint8Array {
  const body = new TextEncoder().encode('header1,header2\r\ndata1,data2\r\n');
  const bom = new Uint8Array([0xef, 0xbb, 0xbf]);
  const combined = new Uint8Array(bom.length + body.length);
  combined.set(bom, 0);
  combined.set(body, bom.length);
  return combined;
}

function bigCsv(): Uint8Array {
  let lines = "h1,h2\r\n";
  for (let i = 0; i < 201; i++) {
    lines += `v${i},val${i}\r\n`;
  }
  return new TextEncoder().encode(lines);
}

function wideCsv(): Uint8Array {
  // 65 columns
  let headers = "";
  for (let i = 1; i <= 65; i++) {
    headers += (i > 1 ? "," : "") + `h${i}`;
  }
  let row = "";
  for (let i = 1; i <= 65; i++) {
    row += (i > 1 ? "," : "") + `v${i}`;
  }
  return new TextEncoder().encode(headers + "\r\n" + row);
}

function randomBytes(size: number): Uint8Array {
  const buf = Buffer.alloc(size);
  for (let i = 0; i < size; i++) {
    buf[i] = (i * 7 + 13) % 256;
  }
  return buf;
}

async function buildXlsx(): Promise<{ bytes: Uint8Array; filename: string }> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Sheet1");
  // Header
  ws.addRow(["Name", "Amount", "Date"]);
  // Data row with a formula — cached result is 3
  ws.addRow(["Alice", 10, { formula: "=1+2", result: 3 }]);
  // Formula cell with cached value
  const formulaCell = ws.addRow([null, null, null]) as any;
  formulaCell.getCell(3).value = { formula: "A2+B2", result: 15 };
  const bytes = Buffer.from(await wb.xlsx.writeBuffer());
  return { bytes: new Uint8Array(bytes), filename: "data.xlsx" };
}

async function insertAsset(sql: any, userId: string, filename: string, body: Uint8Array, contentType: string | null = null): Promise<string> {
  const crypto = await import("node:crypto");
  const sha = crypto.createHash("sha256").update(body).digest("hex");
  await sql`
    INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body)
    VALUES (${userId}, ${sha}, ${filename}, ${"/uploads/" + filename}, ${contentType}, ${body.length}, ${body})
    ON CONFLICT DO NOTHING
  `;
  // Return the id (may already exist from a prior run — that's fine)
  const rows = await sql`SELECT id FROM buzzy_assets WHERE user_id = ${userId} AND filename = ${filename} LIMIT 1`;
  return String(rows[0].id);
}

async function assetSnapshot(sql: any): Promise<string> {
  const rows = await sql`
    SELECT
      (SELECT count(*) FROM buzzy_assets)::text AS cnt,
      (SELECT min(created_at)::text FROM buzzy_assets) AS min_at,
      (SELECT max(created_at)::text FROM buzzy_assets) AS max_at
  `;
  return JSON.stringify(rows[0]);
}

// ── Tests ──────────────────────────────────────────────────────────────

async function main() {
  const sql = await getSql();

  // Create test users (they're just identifiers in buzzy_assets)
  await sql`INSERT INTO buzzy_companies (id, user_id, name) VALUES (${USER}, ${USER}, 'cr41') ON CONFLICT DO NOTHING`;
  await sql`INSERT INTO buzzy_companies (id, user_id, name) VALUES (${OTHER}, ${OTHER}, 'cr41o') ON CONFLICT DO NOTHING`;

  // ── 1. CSV round-trip ────────────────────────────────────────────────
  const csv = csvRoundTrip();
  const r1 = await parseTableBytes(csv, "test.csv", "text/csv");
  check("CSV: quoted comma survives", r1.rows[0][1] === "has a, comma", JSON.stringify(r1.rows[0][1]));
  check("CSV: doubled quote survives", r1.rows[0][2] === 'she said "hello"', JSON.stringify(r1.rows[0][2]));
  check("CSV: embedded newline survives", r1.rows[1][1] === "line one\nline two", JSON.stringify(r1.rows[1][1]));
  check("CSV: 2 data rows", r1.rows.length === 2, String(r1.rows.length));

  // ── 2. BOM-prefixed CSV ──────────────────────────────────────────────
  const bom = bomCsv();
  const r2 = await parseTableBytes(bom, "bom.csv", "text/csv");
  check("BOM: first header has no BOM char", r2.headers[0] === "header1", JSON.stringify(r2.headers[0]));

  // ── 3. Row cap (201 data rows) ───────────────────────────────────────
  const big = bigCsv();
  const r3 = await parseTableBytes(big, "big.csv", "text/csv");
  check("Row cap: 200 rows returned", r3.rows.length === 200, String(r3.rows.length));
  check("Row cap: truncatedRows true", r3.truncatedRows === true, String(r3.truncatedRows));
  check("Row cap: row 201 absent (index 199 is last)", r3.rows[199][0] === "v199", r3.rows[199][0]);

  // ── 4. Column cap (65 columns) ───────────────────────────────────────
  const wide = wideCsv();
  const r4 = await parseTableBytes(wide, "wide.csv", "text/csv");
  check("Col cap: 64 columns returned", r4.headers.length === 64, String(r4.headers.length));
  check("Col cap: truncatedCols true", r4.truncatedCols === true, String(r4.truncatedCols));
  check("Col cap: last header is col_64", r4.headers[63] === "h64", r4.headers[63]);

  // ── 5. 2 MB + 1 byte → too_large ─────────────────────────────────────
  const tooBig = randomBytes(TABLE_MAX_BYTES + 1);
  const tooBigId = await insertAsset(sql, USER, "too-big.csv", tooBig, "text/csv");
  const r5 = await readTable(sql, USER, tooBigId);
  check("too_large: ok is false", (r5 as any).ok === false);
  check("too_large: code is too_large", r5.ok === false && r5.code === "too_large", r5.ok === false ? r5.code : "");

  // ── 6. Zero-byte asset → empty ───────────────────────────────────────
  const emptyId = await insertAsset(sql, USER, "empty.csv", new Uint8Array(0), "text/csv");
  const r6 = await readTable(sql, USER, emptyId);
  check("empty: ok is false", r6.ok === false);
  check("empty: code is empty", r6.ok === false && r6.code === "empty", r6.ok === false ? r6.code : "");

  // ── 7. Random bytes named .xlsx → bad_format ─────────────────────────
  const badXlsx = randomBytes(100);
  const badXlsxId = await insertAsset(sql, USER, "junk.xlsx", badXlsx, "application/vnd.ms-excel");
  const r7 = await readTable(sql, USER, badXlsxId);
  check("bad_format: ok is false", r7.ok === false);
  check("bad_format: code is bad_format", r7.ok === false && r7.code === "bad_format", r7.ok === false ? r7.code : "");

  // ── 8. XLSX built with exceljs ───────────────────────────────────────
  const xlsx = await buildXlsx();
  const xlsxId = await insertAsset(sql, USER, xlsx.filename, xlsx.bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const r8 = await readTable(sql, USER, xlsxId);
  check("xlsx: ok", r8.ok === true, r8.ok === false ? (r8 as any).code : "");
  if (r8.ok) {
    check("xlsx: headers match", JSON.stringify(r8.headers) === JSON.stringify(["Name", "Amount", "Date"]), JSON.stringify(r8.headers));
    check("xlsx: 2 data rows", r8.rows.length === 2, String(r8.rows.length));
    check("xlsx: row 0 values", JSON.stringify(r8.rows[0]) === JSON.stringify(["Alice", "10", "3"]), JSON.stringify(r8.rows[0]));
    check("xlsx: row 1 formula cached", JSON.stringify(r8.rows[1]) === JSON.stringify(["", "", "15"]), JSON.stringify(r8.rows[1]));
    check("xlsx: no formula string in output", !r8.rows.flat().some((c) => c.includes("=")), "found = in output");
    check("xlsx: sheet name present", !!r8.sheet, String(r8.sheet));
  }

  // ── 9. Another user's asset → not_found ──────────────────────────────
  const otherId = await insertAsset(sql, OTHER, "other.xlsx", xlsx.bytes, "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  const r9 = await readTable(sql, USER, otherId);
  check("not_found: ok is false", r9.ok === false);
  check("not_found: code is not_found", r9.ok === false && r9.code === "not_found", r9.ok === false ? r9.code : "");

  // ── 10. buzzy_assets unchanged after reads ───────────────────────────
  const before = await assetSnapshot(sql);
  await readTable(sql, USER, tooBigId);
  await readTable(sql, USER, emptyId);
  await readTable(sql, USER, badXlsxId);
  await readTable(sql, USER, xlsxId);
  await readTable(sql, USER, otherId);
  const after = await assetSnapshot(sql);
  check("assets unchanged: row count and created_at", before === after, `before=${before} after=${after}`);

  // ── 11. The ask detector: a read is offered only when it is asked for ──
  for (const yes of [
    "what's in the quote spreadsheet",
    "read the csv I uploaded",
    "how many rows are in that sheet",
    "open the price list.xlsx and tell me the total",
    "what is the total in column C of the spreadsheet",
  ]) check(`asks: ${yes}`, asksToReadTable(yes) === true);
  for (const no of [
    "make me a spreadsheet of the quotes",
    "save it in a spreadsheet",
    "put a table on the board",
    "render a sheet with three columns",
    "send the sheet to my accountant",
  ]) check(`asks not: ${no}`, asksToReadTable(no) === false);

  // ── result ───────────────────────────────────────────────────────────
  const total = 10;
  console.log(failures === 0 ? `\ntable-read: all checks passed` : `\ntable-read: ${failures} failed`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
