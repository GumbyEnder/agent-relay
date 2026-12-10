// Bug sweep 2026-12-01 (C05-01): every deletion statement runs against the REAL schema
// (all migrations applied) — a wrong table or column name would stop deleteAccountData
// part-way in production — and an account's files and turn logs are really gone.
import assert from "node:assert/strict";
import { getSql, getPglite } from "../src/lib/db";
import { deleteAccountData, DELETION_STATEMENTS } from "../src/lib/buzzy/portability";

async function main() {
  delete process.env.DATABASE_URL;
  const sql = await getSql();
  for (const id of ["sweep-gone", "sweep-stay"]) {
    await sql.query("INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body) VALUES ($1, $1, 'private.txt', 'private.txt', 3, decode('010203','hex'))", [id]);
    await sql.query("INSERT INTO buzzy_turn_log (user_id, stages, tools, artifacts, error) VALUES ($1, '[]', '[]', '[]', 'private')", [id]);
  }
  const receipt = await deleteAccountData(sql, "sweep-gone");   // throws if any statement is wrong
  assert.equal(Object.keys(receipt).length, Object.keys(DELETION_STATEMENTS).length, "every statement ran");
  for (const table of ["buzzy_assets", "buzzy_turn_log"]) {
    const gone = await sql.query(`SELECT 1 FROM ${table} WHERE user_id = $1`, ["sweep-gone"]);
    const stay = await sql.query(`SELECT 1 FROM ${table} WHERE user_id = $1`, ["sweep-stay"]);
    assert.equal(gone.length, 0, `${table}: the deleted account's rows are gone`);
    assert.equal(stay.length, 1, `${table}: another account's rows stay`);
  }
  await (await getPglite()).close();
  console.log(`account deletion: ${Object.keys(receipt).length} statements ran on the real schema; files and turn logs removed`);
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
