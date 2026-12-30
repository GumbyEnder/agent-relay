import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const nodes = readFileSync('public/buzzy/board-nodes.js','utf8');
const board = readFileSync('public/buzzy/whiteboard.js','utf8');
assert.match(nodes, /win\.flush = function \(\) \{ saveSoon\.flush\(\); \}/);
assert.match(nodes, /win\.flush = function \(\) \{ saveTask\.flush\(\); saveName\.flush\(\);/);
assert.match(board, /function leaving\(\) \{\s*if \(window\.BeeZillaBoardNodes\) window\.BeeZillaBoardNodes\.flush\(\);/);
console.log('node edits flushed before board save');
