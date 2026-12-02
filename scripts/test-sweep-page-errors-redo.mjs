import { readFileSync } from "node:fs"; import assert from "node:assert/strict";
const s=readFileSync("public/buzzy/code-monkey.js","utf8"); const part=s.slice(s.indexOf('    if (t.hasAttribute("data-cm-sendback"))'),s.indexOf('  // Esc closes'));
assert.match(part,/budget_used_up/); assert.match(part,/t\.disabled = false/); assert.match(part,/\.catch\(/); assert.match(part,/textContent/);
