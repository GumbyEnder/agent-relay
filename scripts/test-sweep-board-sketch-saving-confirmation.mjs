import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const s = readFileSync('public/buzzy/sketch.html','utf8');
const click = s.slice(s.indexOf('getElementById("save").addEventListener'), s.indexOf('// The vector marks are already vectors'));
assert.doesNotMatch(click, /setStatus\("Board saved\."\)/);
const save = s.slice(s.indexOf('function flushSave()'), s.indexOf('function setSaved('));
assert.match(save, /if \(!r\.ok\) throw[\s\S]*setStatus\("Board saved\."\)/);
console.log('save confirmation follows acceptance');
