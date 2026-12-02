import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
const source = readFileSync('public/buzzy/graph.html', 'utf8');
const match = source.match(/function rid\(\) \{[^\n]+\}/);
assert.ok(match);
const state = {seq: 2, nodes: [{key:'n1'}, {key:'n3'}]};
const rid = runInNewContext(`(${match[0]})`, {state});
assert.equal(rid(), 'n4');
