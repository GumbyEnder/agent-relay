import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const s = readFileSync('public/buzzy/login.html', 'utf8');
const code = s.slice(s.indexOf('      function safeNext('), s.indexOf('      // The address bar'));
for (const [next, expected] of [['/\\evil.example','/buzzy/talk'], ['//evil.example','/buzzy/talk'], ['/\t/evil.example','/buzzy/talk'], ['/buzzy/join?token=x','/buzzy/join?token=x']]) {
 const c = { params: new URLSearchParams({ next }), window: { location: { origin: 'https://beezilla.net' } }, URL, encodeURIComponent };
 vm.createContext(c); vm.runInContext(code, c);
 assert.equal(c.destination(), expected);
 assert.equal(c.afterLinkURL().includes('next='), expected === next);
}
