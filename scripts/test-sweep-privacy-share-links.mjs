import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const s = readFileSync('public/buzzy/share.js', 'utf8');
assert.match(s, /function loadPublicLinks\(/);
assert.match(s, /on\.forEach\(/);
assert.match(s, /encodeURIComponent\(item\.id\)/);
assert.match(s, /item\.version/);
const server = readFileSync('src/lib/buzzy/chat.nitro.ts', 'utf8').split('// ── GET /api/buzzy/shares')[1].split('// ── DELETE')[0];
assert.doesNotMatch(server, /LIMIT 100/);
