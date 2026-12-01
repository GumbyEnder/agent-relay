import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const s = readFileSync('public/buzzy/sketch.html','utf8');
const click = s.slice(s.indexOf('getElementById("save").addEventListener'), s.indexOf('// The vector marks are already vectors'));
assert.doesNotMatch(click, /setStatus\("Board saved\."\)/);
const save = s.slice(s.indexOf('function flushSave()'), s.indexOf('function setSaved('));
assert.match(save, /if \(!r\.ok\) throw[\s\S]*setStatus\("Board saved\."\)/);
console.log('save confirmation follows acceptance');
// Autosaves stay quiet: only a save started by the Save button says "Board saved.", and a
// take-back of the "still over the limit" note is never covered by it (probe-sketch-tools E57).
const okPart = save.slice(save.indexOf('if (!r.ok) throw'), save.indexOf('.catch('));
assert.match(okPart, /if \(manualSave && sentVersion === editVersion && !saveAgain\) \{[\s\S]*if \(!tookBack\) setStatus\("Board saved\."\)/);
assert.ok(okPart.indexOf('within the 8 MB save limit now') < okPart.indexOf('setStatus("Board saved.")'), 'the limit note is taken back first');
assert.match(click, /manualSave = true;/);
console.log('only the Save button announces a save; the limit note still gets taken back');
