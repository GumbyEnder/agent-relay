import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const s = readFileSync("public/buzzy/sketch.html", "utf8");
assert.match(s, /if \(e\.key === "Escape" && cvPanel\.classList\.contains\("on"\)\) \{[\s\S]*?cvPanel\.classList\.remove\("on"\);[\s\S]*?document\.getElementById\("canvasBtn"\)\.focus\(\);[\s\S]*?return;[\s\S]*?var tag = \(e\.target/);
console.log("pass: escape");
