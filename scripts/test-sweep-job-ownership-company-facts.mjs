import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync('src/lib/buzzy/chat.nitro.ts', 'utf8');
const start = source.lastIndexOf('INSERT INTO buzzy_company_facts\n            (id, company_id, user_id, fact_key');
assert.ok(start > 0);
const block = source.slice(start, source.indexOf('`;', start));
assert.match(block, /WHERE buzzy_company_facts\.user_id = EXCLUDED\.user_id AND buzzy_company_facts\.company_id = EXCLUDED\.company_id/);
console.log('company fact ownership check passed');
