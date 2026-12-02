import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const s = readFileSync('public/buzzy/nav.js', 'utf8');
for (const name of ['feedback', 'settings']) {
  assert.match(s, new RegExp('BeeZillaPanels\\.register\\("' + name + '"'), name + ' must register');
  assert.match(s, new RegExp('BeeZillaPanels\\.open\\("' + name + '"'), name + ' must close peers');
}
assert.match(s, /e\.key === "Escape" && !e\.defaultPrevented && panel\.classList\.contains\("open"\)/);
assert.match(s, /e\.key === "Escape" && isOpen\(\) && !e\.defaultPrevented/);
assert.ok((s.match(/e\.preventDefault\(\);[^\n]*(?:shut|close)\(/g) || []).length >= 2, 'each panel consumes its Escape');
console.log('panel coordination checks passed');
// Another panel opening FOLDS an open Feedback panel and leaves a folded pill alone; it never
// shuts Feedback (the drawer probe needs the pill to come back, scripts/probe-drawer-tab.mjs).
import vm from 'node:vm';
{
  const start = s.indexOf('    function fold() {');
  const end = s.indexOf('window.BeeZillaPanels.register("feedback", fold);', start);
  assert.ok(start > 0 && end > start, 'feedback registers fold, not shut');
  const cls = new Set(['open']);
  const ctx = vm.createContext({ panel: { classList: { contains: (c) => cls.has(c), add: (c) => cls.add(c) } }, min: {}, btn: { setAttribute() {} } });
  vm.runInContext(s.slice(start, end), ctx);
  vm.runInContext('fold()', ctx);
  assert.ok(cls.has('open') && cls.has('min'), 'an open Feedback panel is folded, still present');
  vm.runInContext('fold()', ctx);
  assert.ok(cls.has('open') && cls.has('min'), 'a folded pill stays');
  console.log('feedback folds instead of closing when another panel opens');
}
