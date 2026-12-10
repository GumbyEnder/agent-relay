// Bug sweep 2026-12-01 (a07-1): the tidy never forgets a place the PERSON chose, and forgets an
// automatic place only when it is sure the item is gone (its source read worked and was complete).
import assert from 'node:assert/strict';
import { getSql, getPglite } from '../src/lib/db';
import { buildBrain } from '../src/lib/buzzy/brain';

async function places(sql: Awaited<ReturnType<typeof getSql>>, user: string, items: string[]) {
  return (await sql.query<{ item: string; path: string }>(
    'SELECT item, path FROM buzzy_brain_places WHERE user_id = $1 AND item = ANY($2::text[]) ORDER BY item', [user, items]));
}
async function main() {
  delete process.env.DATABASE_URL;
  const sql = await getSql();
  const now = new Date('2021-01-01T00:00:00Z');

  // 1. More files than one tree reads (600): the oldest file's chosen place survives the tidy.
  const big = 'sweep-tidy-big';
  await sql.query(`INSERT INTO buzzy_assets (user_id,sha256,filename,rel_path,bytes,body,created_at) SELECT $1, 'sha-' || i, 'file-' || i, 'file-' || i, 1, decode('61','hex'), '2020-01-01'::timestamptz + i * interval '1 second' FROM generate_series(0,600) i`, [big]);
  const old = (await sql.query<{ id: number }>("SELECT id FROM buzzy_assets WHERE user_id=$1 AND sha256='sha-0'", [big]))[0]!.id;
  await sql.query("INSERT INTO buzzy_brain_places (user_id,item,path,placed_by) VALUES ($1,$2,'assets/other/chosen','person'),($1,'file:beyond','assets/other','auto')", [big, `file:${old}`]);
  await buildBrain(sql, big, { tidy: 'now', now });
  assert.deepEqual((await places(sql, big, [`file:${old}`])).map((r) => r.path), ['assets/other/chosen'], "a person's place is never forgotten");
  assert.equal((await places(sql, big, ['file:beyond'])).length, 1, 'an incomplete read (at its limit) forgets nothing');

  // 2. A complete read: an automatic place for a gone item goes; a person's place stays.
  const small = 'sweep-tidy-small';
  await sql.query(`INSERT INTO buzzy_assets (user_id,sha256,filename,rel_path,bytes,body) VALUES ($1,'s1','a.txt','a.txt',1,decode('61','hex'))`, [small]);
  await sql.query("INSERT INTO buzzy_brain_places (user_id,item,path,placed_by) VALUES ($1,'file:missing','assets/other','auto'),($1,'file:personal','assets/other','person')", [small]);
  await buildBrain(sql, small, { tidy: 'now', now });
  assert.deepEqual((await places(sql, small, ['file:missing', 'file:personal'])).map((r) => r.item), ['file:personal']);

  // 3. A read that fails forgets nothing.
  await sql.query("INSERT INTO buzzy_brain_places (user_id,item,path,placed_by) VALUES ($1,'file:missing','assets/other','auto')", [small]);
  const failing = Object.assign((parts: TemplateStringsArray, ...values: unknown[]) => parts.join('?').includes('FROM buzzy_assets a') ? Promise.reject(new Error('read failed')) : (sql as any)(parts, ...values), { query: sql.query.bind(sql) }) as typeof sql;
  await buildBrain(failing, small, { tidy: 'now', now });
  assert.equal((await places(sql, small, ['file:missing'])).length, 1, 'a failed read forgets nothing');

  await (await getPglite()).close();
  console.log('tidy keeps chosen places and forgets only what is surely gone');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
