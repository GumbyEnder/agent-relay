import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const s = readFileSync('public/buzzy/sketch.html','utf8');
const save = s.slice(s.indexOf('var saveTimer ='), s.indexOf('// Said once, and deliberately not'));
assert.match(save, /retryDelays\s*=\s*\[2000, 5000, 15000, 30000, 60000\]/);
assert.match(save, /setTimeout\(function \(\) \{ flushSave\(\); \}, retryDelays/);
assert.match(save, /beforeunload/);
console.log('retry and leave guard present');
// Exercise the page's actual save functions with a controlled fetch and timer.
import vm from 'node:vm';
let timers = new Map(), next = 0, calls = 0, flags = [], statuses = [];
const context = vm.createContext({
  onScreen: () => true, visit: {}, boardOwners: {},
  jobId: 'job', boardState: 'ready', rasterPending: false, pendingSave: false,
  saveTimer: null, saving: false, saveAgain: false, dirty: false, editVersion: 0, retryCount: 0, manualSave: false,
  retryDelays: [2000, 5000, 15000, 30000, 60000], MAX_BOARD_BYTES: 8*1024*1024,
  blockedBytes: 0, limitNote: '', statusEl: {}, document: {getElementById: () => ({})},
  boardJson: () => ({strokes:['latest']}), bodyBytes: s => s.length,
  setSaved: b => flags.push(b), setStatus: s => statuses.push(s),
  setTimeout: (fn, delay) => { const id = ++next; timers.set(id,{fn,delay}); return id; },
  clearTimeout: id => timers.delete(id),
  fetch: () => { calls++; return calls === 1 ? Promise.reject(Error('offline')) : Promise.resolve({ok:true,status:200}); },
  console,
});
vm.runInContext(s.slice(s.indexOf('function autoSave()'), s.indexOf('function setSaved(')), context);
vm.runInContext('autoSave(); flushSave()', context);
for (let i=0;i<8;i++) await Promise.resolve();
assert.equal(calls, 1);
assert.equal(vm.runInContext('dirty', context), true);
assert.ok([...timers.values()].some(t => t.delay === 2000));
const retry = [...timers.values()].find(t => t.delay === 2000); retry.fn();
for (let i=0;i<8;i++) await Promise.resolve();
assert.equal(calls, 2);
assert.equal(vm.runInContext('dirty', context), false);
assert.equal(flags.at(-1), true);
assert.ok(!statuses.includes('Board saved.'), 'an autosave stays quiet on the status line');
console.log('failed save retries latest board and clears dirty only after success');
// An earlier visit, left behind with unsent work, must not save over what a later visit changed.
calls = 0; context.onScreen = () => false; context.boardOwners.job = {};
vm.runInContext('dirty = true; flushSave()', context);
for (let i=0;i<8;i++) await Promise.resolve();
assert.equal(calls, 0, 'an earlier visit never saves over a newer one');
console.log('an earlier visit leaves the newer drawing alone');
