import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import assert from 'node:assert/strict';
let source = readFileSync(new URL('../public/buzzy/brain.js', import.meta.url), 'utf8');
source = source.replace('    BRANCH: BRANCH,', '    BRANCH: BRANCH, selectRecentsForTest: selectRecents,');
const sandbox = { window: { dispatchEvent() {} }, CustomEvent: function () {} };
runInNewContext(source, sandbox);
const choose = sandbox.window.BeeZillaBrain.selectRecentsForTest;
const rows = [
  { path:'systems/bots/code-monkey', label:'agent.md', kind:'agent-md', at:'2026-11-30T09:00:00Z' },
  { path:'systems/bots/code-monkey', label:'agent.md', kind:'agent-md', at:'2026-11-29T09:00:00Z' },
  { path:'systems/bots/bee', label:'agent.md', kind:'agent-md', at:'2026-11-28T09:00:00Z' },
  ...Array.from({length:9}, (_,i) => ({path:'knowledge/'+i,label:'Memory '+i,kind:'memory',at:`2026-11-${String(27-i).padStart(2,'0')}T09:00:00Z`}))
];
const chosen = Array.from(choose(rows));
assert.equal(chosen.length, 8);
assert.ok(chosen.every(x => x.kind === 'memory'), 'real work takes priority over automatically generated bot files');
assert.ok(chosen.every((x,i) => !i || chosen[i-1].at >= x.at), 'selected entries are newest first');
const duplicates = Array.from(choose(rows.slice(0,3)));
assert.equal(duplicates.length, 2, 'duplicates in the same folder are removed, distinct parents remain');
assert.equal(duplicates[0].at, '2026-11-30T09:00:00Z', 'newest duplicate survives');
const skillCopies = Array.from(choose([
  {path:'systems/skills/code',label:'Search the web',id:'skill:search@code',kind:'skill',at:'2026-11-28'},
  {path:'systems/skills/web',label:'Search the web',id:'skill:search@web',kind:'skill',at:'2026-11-29'}
]));
assert.equal(skillCopies.length, 1, 'a shared skill is shown once even when listed under multiple uses');
assert.equal(skillCopies[0].path, 'systems/skills/web', 'the newest skill use survives');
console.log('memory-recents: deduplication, preference, ordering and limit passed');

// Verify the muted controls still clear 3:1 on the shortcut pane.
function luminance(hex) {
  const rgb = hex.match(/[0-9a-f]{2}/gi).map(v => parseInt(v, 16) / 255).map(v => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  return 0.2126*rgb[0] + 0.7152*rgb[1] + 0.0722*rgb[2];
}
const bg = luminance('#111111');
for (const colour of ['#aaaaaa','#bdbdbd','#4DA3FF','#2DD4BF','#A78BFA']) {
  assert.ok((luminance(colour)+0.05)/(bg+0.05) >= 3, `${colour} does not clear 3:1`);
}
const css = readFileSync(new URL('../public/buzzy/brain.css', import.meta.url), 'utf8');
assert.match(css, /bzb-shortcut-count[^}]*color:\s*#aaa/i);
assert.match(css, /bzb-folder-icon[^}]*color:\s*#bdbdbd/i);
console.log('memory-recents: icon and count colours clear 3:1');
