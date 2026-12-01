import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync('src/lib/buzzy/scheduled.ts', 'utf8');
assert.match(source, /WHERE buzzy_jobs\.user_id = EXCLUDED\.user_id\s+RETURNING id/);
assert.match(source, /if \(!saved\.length\) throw/);
console.log('scheduled draft ownership check passed');
