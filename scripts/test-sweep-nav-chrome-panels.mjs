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
