import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const s = readFileSync('src/lib/buzzy/art.nitro.ts', 'utf8');
const save = s.indexOf('if (action === "file")');
const edit = s.indexOf('if (action === "edit")');
const privacy = s.indexOf('SELECT mode FROM buzzy_privacy_mode');
assert.ok(privacy > save && privacy < edit, 'all picture-maker actions must check saved mode before edit or generation');
assert.match(s.slice(privacy, edit), /privacy_unknown/);
assert.match(s.slice(privacy, edit), /code: "lockdown"/);
