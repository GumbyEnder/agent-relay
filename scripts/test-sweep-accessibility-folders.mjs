import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const s = readFileSync("public/buzzy/library.html", "utf8");
assert.match(s, /docfolder\\" role=\\"button\\" tabindex=\\"0\\"/);
assert.match(s, /el\.onkeydown = .*e\.key === "Enter".*e\.key === " ".*el\.click\(\)/);
console.log("pass: folders");
