import { readFileSync } from "node:fs"; import assert from "node:assert/strict";
const s=readFileSync("public/buzzy/board-nodes.js","utf8"); const part=s.slice(s.indexOf("    function flush()"),s.indexOf("    function point(e)"));
assert.match(part,/privacy_unknown/); assert.match(part,/queue\.unshift\.apply\(queue, batch\)/); assert.match(part,/say\(/); assert.match(part,/couldn't be confirmed/i);
