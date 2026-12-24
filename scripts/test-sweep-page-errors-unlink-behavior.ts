import assert from 'node:assert/strict';
import type { Sql } from '../src/lib/db';
import { sealSecret } from '../src/lib/buzzy/userKeys';
import { unlink } from '../src/lib/buzzy/cloudSyncLocal';

process.env.BZ_KEY_SEAL_SECRET = 'test-only-seal-secret-for-unlink';
let row: any = { cloud_url: 'https://cloud.test', device_id: 'dev_test', token_sealed: sealSecret('device-key') };
const sql = (async (parts: TemplateStringsArray) => {
  const query = parts.join('?');
  if (query.includes('SELECT * FROM buzzy_sync_link')) return row ? [row] : [];
  if (query.includes('UPDATE buzzy_sync_link')) { row = { ...row, token_sealed: null, device_id: null }; return []; }
  throw new Error('Unexpected SQL');
}) as unknown as Sql;
let revoked = false;
const offline = (async () => { throw new Error('offline'); }) as typeof fetch;
const online = (async (_url: any, init: any) => {
  assert.equal(new Headers(init.headers).get('authorization'), 'Bearer device-key');
  revoked = true;
  return new Response(JSON.stringify({ ok: true }), { status: 200 });
}) as typeof fetch;
const first = await unlink(sql, 'person', { fetch: offline });
assert.equal(first.ok, false);
assert.ok(row.token_sealed);
assert.equal(row.device_id, 'dev_test');
assert.equal(revoked, false);
const second = await unlink(sql, 'person', { fetch: online });
assert.equal(second.ok, true);
assert.equal(revoked, true);
assert.equal(row.token_sealed, null);
