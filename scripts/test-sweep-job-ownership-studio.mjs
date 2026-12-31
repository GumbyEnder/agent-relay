import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync('src/lib/buzzy/studio.ts', 'utf8');
const block = source.slice(source.indexOf('export async function registerChatTrack'), source.indexOf('export interface RenderOutcome'));
assert.match(block, /WHERE buzzy_jobs\.user_id = EXCLUDED\.user_id\s+RETURNING id/);
assert.match(block, /if \(!saved\.length\) throw/);
console.log('studio ownership check passed');
