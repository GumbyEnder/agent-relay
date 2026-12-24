// Bug sweep 2026-12-01 (a09-4, Talk side): a 413 from the chat route is shown in plain words.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const s = readFileSync(new URL("../public/buzzy/talk.html", import.meta.url), "utf8");
const at = s.indexOf("err && err.status === 413 ?");
assert.ok(at > 0, "the typed lane names a 413");
assert.match(s.slice(at, at + 200), /This message is too large/);
console.log("a too-large message is explained");
