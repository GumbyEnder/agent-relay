import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const s = readFileSync('public/buzzy/nav.js', 'utf8');
assert.match(s, /if \(busy\) \{[\s\S]*?pendingNavigation\s*=/, 'busy navigation must retain the latest request');
assert.match(s, /busy = false;[\s\S]{0,300}pendingNavigation/, 'completion must process the retained request');
console.log('navigation queue checks passed');

// Exercise the actual shell functions with a held fetch and a cached starting page.
import vm from 'node:vm';
const finishSource = s.slice(s.indexOf('  function finish(key,'), s.indexOf('\n  function stashCurrent()', s.indexOf('  function finish(key,')));
const goSource = s.slice(s.indexOf('  function go(href, opts)'), s.indexOf('\n  // The bee (the logo', s.indexOf('  function go(href, opts)')));
let resolveFetch;
const location = { href: 'https://example.test/buzzy/a' };
const context = {
  URL, Promise, location, currentKey: '/buzzy/a', busy: false, pendingNavigation: null,
  cache: {}, TALK: '/buzzy/talk', displayed: '/buzzy/a',
  isShellPath: () => true, keyOf: u => u.pathname, isTalk: () => false,
  handTalk() {}, ensurePageWrapper() {}, adoptStrays() {}, adoptStyles() {}, setTitle() {}, paintPlacesRow() {},
  stashCurrent() { context.cache['/buzzy/a'] = {}; },
  restore(key) { context.displayed = key; context.finish(key, '', 0); },
  history: { pushState(_s, _t, url) { location.href = 'https://example.test' + url; } },
  document: { getElementById: () => null, body: { insertBefore() {} }, dispatchEvent() {} },
  window: { dispatchEvent() {}, scrollTo() {} }, CustomEvent: class {}, Event: class {},
  fetch: () => new Promise(resolve => { resolveFetch = resolve; }),
  DOMParser: class { parseFromString() { return { title: 'B' }; } },
  buildFromDoc() { return { querySelector: () => null }; }, runScripts: () => Promise.resolve()
};
vm.createContext(context);
vm.runInContext(finishSource + '\n' + goSource, context);
const loading = context.go('/buzzy/b');
location.href = 'https://example.test/buzzy/a';
await context.go(location.href, { push: false });
resolveFetch({ ok: true, text: () => Promise.resolve('<body>B</body>') });
await loading;
assert.equal(location.href, 'https://example.test/buzzy/a');
assert.equal(context.displayed, '/buzzy/a', 'Back restores the starting page after the held fetch');
console.log('held fetch and Back behavior passed');
