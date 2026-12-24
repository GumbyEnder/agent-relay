import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const s = readFileSync('public/buzzy/nav.js', 'utf8');
const code = s.slice(s.indexOf('  function signOut(e)'), s.indexOf('  /** Who is signed in?'));
for (const mode of ['http', 'network', 'success']) {
 let error = '', cleared = false;
 const window = { location: { href: '' }, localStorage: { removeItem() {} }, alert: m => { error = m; } };
 const c = { window, writeIdentityCache: () => { cleared = true; }, fetch: () => mode === 'network' ? Promise.reject(new Error('offline')) : Promise.resolve({ ok: mode === 'success' }) };
 vm.createContext(c); vm.runInContext(code, c);
 c.signOut(); await new Promise(resolve => setImmediate(resolve));
 assert.equal(window.location.href, mode === 'success' ? '/buzzy/' : '');
 assert.equal(cleared, mode === 'success');
 assert.equal(Boolean(error), mode !== 'success');
}
