import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync("public/buzzy/project.html", "utf8");
assert.ok(source.includes("+ esc(label) + '</span>"));
