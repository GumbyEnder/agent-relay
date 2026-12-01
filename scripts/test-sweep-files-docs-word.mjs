import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const source = readFileSync("src/lib/buzzy/chat.nitro.ts", "utf8");
assert.ok(source.includes("const shaped = sections.filter((s) => s.paragraphs.length || hasHeading)"));
