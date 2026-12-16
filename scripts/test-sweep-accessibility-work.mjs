import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const s = readFileSync("public/buzzy/library.html", "utf8");
assert.match(s, /jobcard' role='button' tabindex='0'/);
assert.match(s, /e\.target === el && \(e\.key === "Enter" \|\| e\.key === " "\)/);
console.log("pass: work");
