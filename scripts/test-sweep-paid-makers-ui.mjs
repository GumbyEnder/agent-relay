import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const src = readFileSync('public/buzzy/voice-stage.js', 'utf8');
const start = src.indexOf('forget.addEventListener');
const section = src.slice(start, src.indexOf('    sel.focus()', start));
async function check(response, removed) {
  let click, painted = false, noteGone = false;
  const msg = { textContent: '' };
  vm.runInNewContext(section, { forget: { addEventListener(_name, fn) { click = fn; } },
    fetch: async () => response, paintNow: () => { painted = true; }, privacyNote: (n) => { noteGone = n === null; }, msg });
  click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(painted, removed);
  // What was said about that AI's privacy goes with its key (privacyNotes.ts), and only then.
  assert.equal(noteGone, removed);
  assert.equal(msg.textContent.includes('Removed.'), removed);
  return msg.textContent;
}
assert.equal(await check({ ok: false, json: async () => ({ ok: false, error: 'Sign in required' }) }, false), 'Sign in required');
await check({ ok: true, json: async () => ({ ok: true }) }, true);
await check({ ok: true, json: async () => ({ ok: false }) }, false);
console.log('key removal reflects HTTP and body status');
