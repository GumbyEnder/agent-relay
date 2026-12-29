import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { readdirSync, readFileSync } from 'node:fs';
import { DELETION_STATEMENTS, deleteAccountData } from '../src/lib/buzzy/portability.ts';

async function main() {
  const db = new PGlite();
  await db.exec(readFileSync('migrations/0048_buzzy_assets.sql', 'utf8'));
  await db.exec(readFileSync('migrations/0052_buzzy_project_deliverables.sql', 'utf8'));
  for (const id of ['alice', 'bob']) {
    await db.query("INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body) VALUES ($1,$1,'private.txt','private.txt',3,decode('010203','hex'))", [id]);
    await db.query("INSERT INTO buzzy_turn_log (user_id, stages, tools, artifacts, error) VALUES ($1,'[{\"phase\":\"private\"}]','[]','[]','private')", [id]);
  }
  // Exercise the actual deletion statements in PGlite, with one row for each
  // account and one for another, including binary asset bytes and turn details.
  for (const [name, statement] of Object.entries(DELETION_STATEMENTS)) {
    if (['buzzy_board_builds_sources', 'buzzy_documents', 'buzzy_assets', 'buzzy_turn_log'].includes(name)) continue;
    const table = statement.match(/(?:DELETE FROM|UPDATE) (\w+)/)![1];
    if (name === 'buzzy_document_versions') {
      await db.exec('CREATE TABLE buzzy_document_versions (doc_id TEXT); CREATE TABLE buzzy_documents (id TEXT, user_id TEXT)');
      await db.query('INSERT INTO buzzy_documents VALUES ($1,$2),($3,$4)', ['a','alice','b','bob']);
      await db.query('INSERT INTO buzzy_document_versions VALUES ($1),($2)', ['a','b']);
    } else if (name === 'buzzy_board_builds') {
      await db.exec(`CREATE TABLE ${table} (user_id TEXT, source_user_id TEXT, source_state JSONB, source_title TEXT)`);
      await db.query(`INSERT INTO ${table} VALUES ($1,$1,'{"cards":[1]}'::jsonb,'private'),($2,$1,'{"cards":[2]}'::jsonb,'private')`, ['alice','bob']);
    } else {
      const columns = [...new Set([...statement.matchAll(/\b(?:from_user_id|to_user_id|owner_user_id|member_user_id|user_id|account)\b/g)].map(m => m[0]))];
      await db.exec(`CREATE TABLE ${table} (${columns.map(c => `${c} TEXT`).join(', ')}${name === 'buzzy_assets' ? ', body BYTEA' : ''})`);
      for (const id of ['alice','bob']) await db.query(`INSERT INTO ${table} (${columns.join(', ')}${name === 'buzzy_assets' ? ', body' : ''}) VALUES (${columns.map(() => '$1').join(', ')}${name === 'buzzy_assets' ? ", decode('010203','hex')" : ''})`, [id]);
    }
  }
  const sql: any = { query: async (q: string, p: unknown[]) => (await db.query(q, p)).rows };
  const receipt = await deleteAccountData(sql, 'alice');
  const source = (await db.query("SELECT source_state, source_title FROM buzzy_board_builds WHERE user_id = 'bob'")).rows as any[];
  assert.deepEqual(source[0].source_state, { cards: [], lines: [] });
  assert.equal(source[0].source_title, '');
  for (const [name, statement] of Object.entries(DELETION_STATEMENTS)) {
    assert.equal(receipt[name], 1, `${name} receipt`);
    if (name === 'buzzy_board_builds_sources') continue;
    const table = statement.match(/(?:DELETE FROM|UPDATE) (\w+)/)![1];
    if (name === 'buzzy_document_versions') {
      assert.equal((await db.query('SELECT * FROM buzzy_document_versions')).rows.length, 1);
    } else {
      const field = name === 'buzzy_board_builds' ? 'user_id' : (statement.match(/WHERE (\w+) = \$1/) || [])[1];
      assert.equal((await db.query(`SELECT * FROM ${table} WHERE ${field} = $1`, ['alice'])).rows.length, 0, name);
      assert.equal((await db.query(`SELECT * FROM ${table} WHERE ${field} = $1`, ['bob'])).rows.length, 1, `${name} preserves another account`);
    }
  }
  // Check every person-keyed BeeZilla table declared in migrations against the
  // deletion list, so a newly introduced table cannot silently escape it.
  const migrationText = readdirSync('migrations').filter(f => f.endsWith('.sql')).map(f => readFileSync(`migrations/${f}`, 'utf8')).join('\n');
  const names = [...migrationText.matchAll(/CREATE TABLE IF NOT EXISTS ((?:buzzy|bz)_\w+)\s*\(([\s\S]*?)\n\);/gi)];
  for (const [, table, body] of names) {
    if (/\b(?:user_id|owner_user_id|member_user_id|from_user_id|to_user_id)\b/.test(body)) assert.ok(DELETION_STATEMENTS[table], `${table} missing from deletion`);
  }
  await db.close();
}
main().catch(e => { console.error(e); process.exit(1); });
