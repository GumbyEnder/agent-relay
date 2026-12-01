import { readFileSync } from "node:fs"; import assert from "node:assert/strict";
const page=readFileSync("public/buzzy/board-nodes.js","utf8"), server=readFileSync("src/lib/buzzy/boardNodes.nitro.ts","utf8");
const s=page.slice(page.indexOf("    function onStop()"),page.indexOf("    function onRecord()"));
assert.match(s,/j\.ok/); assert.match(s,/\.catch\(/); assert.match(server,/method !== "DELETE" && !\(method === "POST" && action === "stop"\)/);
