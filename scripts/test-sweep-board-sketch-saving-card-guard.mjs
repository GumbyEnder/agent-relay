import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const s = readFileSync('src/lib/buzzy/whiteboards.ts','utf8');
assert.match(s, /for \(const key of \["drawing", "node"\]/);
assert.match(s, /code: "card_content_too_large"/);
console.log('JSON field size guard present');
