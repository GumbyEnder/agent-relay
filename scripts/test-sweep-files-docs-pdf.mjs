import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync("src/lib/buzzy/paper.ts", "utf8");
assert.ok(source.includes("maxOutputLength"));
