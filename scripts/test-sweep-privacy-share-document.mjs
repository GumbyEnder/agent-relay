import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const s = readFileSync('src/lib/buzzy/chat.nitro.ts', 'utf8').split('const docShare =')[1].split('// ── GET /api/buzzy/shares')[0];
assert.match(s, /SELECT mode FROM buzzy_privacy_mode/);
assert.match(s, /=== "lockdown"/);
assert.ok(s.indexOf('privacy_lockdown') < s.indexOf('INSERT INTO buzzy_share_links'));
const ui = readFileSync('public/buzzy/share.js', 'utf8');
assert.match(ui, /code === "privacy_lockdown"/);
