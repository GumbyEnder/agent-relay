import { readFileSync } from "node:fs"; import assert from "node:assert/strict";
const s=readFileSync("src/lib/buzzy/cloudSyncLocal.ts","utf8"); const part=s.slice(s.indexOf("export async function unlink("),s.indexOf("// ── Pairing"));
assert.match(part,/r\.status/); assert.match(part,/r\.body/); assert.match(part,/return refuse/);
const page=readFileSync("public/buzzy/cloud.html","utf8"); const ui=page.slice(page.indexOf('  $("unlinkHere").addEventListener'),page.indexOf('  // ── The website'));
assert.match(ui,/r\.ok/); assert.match(ui,/r\.error/);
