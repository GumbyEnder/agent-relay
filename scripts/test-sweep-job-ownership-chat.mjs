import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const server = readFileSync('src/lib/buzzy/server.ts', 'utf8');
const writes = [...server.matchAll(/INSERT INTO buzzy_jobs[\s\S]*?ON CONFLICT \(id\) DO UPDATE SET[\s\S]*?`/g)];
assert.equal(writes.length, 3);
for (const [write] of writes) {
  assert.match(write, /WHERE buzzy_jobs\.user_id = EXCLUDED\.user_id\s+RETURNING id/);
}
assert.match(server, /if \(!savedJob\.length\) throw new Error/);
console.log('job ownership checks passed');
