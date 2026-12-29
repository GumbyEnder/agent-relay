// A shared page stops being readable the moment its owner leaves Open or goes to Lockdown, and doesn't
// come back by itself. Which links open is decided in the query (pageShare.ts OPENS), so this runs on the
// real schema.
import assert from 'node:assert/strict';
delete process.env.DATABASE_URL;
const { getSql, getPglite } = await import('../src/lib/db');
const { readPublicPage } = await import('../src/lib/buzzy/pageShare');
const { setMode } = await import('../src/lib/buzzy/openBoards');
const sql = await getSql();
const token = 'ps_' + 'a'.repeat(43);
const status = async () => (await readPublicPage(sql, token)).status;
const go = (mode: string) => setMode(sql, 'owner', { mode, confirm: true }, {});

await go('open');
await sql`INSERT INTO buzzy_page_shares (id, user_id, board_id, token, title, search_blocked, snapshot)
  VALUES ('pgs_1', 'owner', 'talk', ${token}, 'Secret', false, ${JSON.stringify({ v: 1, title: 'Secret', cards: [], messages: [] })}::jsonb)`;
assert.equal(await status(), 200, 'Open: anyone with the link reads it');
await go('advocate');
assert.equal(await status(), 410, 'leaving Open stops it');
// Shared again while in Advocate (allowed since 2026-12-23).
await sql`UPDATE buzzy_page_shares SET updated_at = now() WHERE id = 'pgs_1'`;
assert.equal(await status(), 200, 'Advocate: a link made there opens');
await go('advocate');
assert.equal(await status(), 200, 'choosing Advocate again turns nothing off');
await sql`UPDATE buzzy_privacy_mode SET mode = 'lockdown' WHERE user_id = 'owner'`;
assert.equal(await status(), 410, 'Lockdown: no link opens, whatever its date');
await go('lockdown');
await go('advocate');
assert.equal(await status(), 410, 'after Lockdown it stays off');
// Somebody who never chose a mode is in Advocate. A link from when everyone still started in Open stays off;
// one made since opens.
const theirs = 'ps_' + 'b'.repeat(43);
const read = async () => (await readPublicPage(sql, theirs)).status;
await sql`INSERT INTO buzzy_page_shares (id, user_id, board_id, token, title, search_blocked, snapshot, updated_at)
  VALUES ('pgs_2', 'newcomer', 'talk', ${theirs}, 'Secret', false, ${JSON.stringify({ v: 1, title: 'Secret', cards: [], messages: [] })}::jsonb, '2026-11-25T12:00:00Z')`;
assert.equal(await read(), 410, 'no mode chosen: an old link does not come back by itself');
await sql`UPDATE buzzy_page_shares SET updated_at = now() WHERE id = 'pgs_2'`;
assert.equal(await read(), 200, 'no mode chosen: a link made now opens');
await (await getPglite()).close();
console.log('ok   shared pages follow the mode');
process.exit(0);
