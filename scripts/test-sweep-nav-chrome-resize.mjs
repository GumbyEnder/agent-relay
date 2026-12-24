import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const s = readFileSync('public/buzzy/resize.js', 'utf8');
assert.match(s, /new MutationObserver\(function \(\) \{\s*sync\(el\);\s*fitOne\(el\);\s*\}\)/, 'class changes must refit visible panels after syncing');
console.log('resize visibility check passed');
