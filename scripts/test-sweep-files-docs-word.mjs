import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
// CR-45 moved the version→docx shaping out of the route and beside renderDocument,
// so the guard reads both files instead of one: the shaping lives in artifact.ts
// (one renderer, and a function a test can call), and the route must call it WITH
// the account's brand — the bug was a route that called the renderer and passed
// nothing, which no renderer-level test could see.
const artifact = readFileSync("src/lib/buzzy/artifact.ts", "utf8");
const route = readFileSync("src/lib/buzzy/chat.nitro.ts", "utf8");
assert.ok(artifact.includes("export async function renderVersionDocx"));
assert.ok(artifact.includes(".filter((s) => s.paragraphs.length || hasHeading)"));
assert.ok(artifact.includes("return renderDocument({ title, sections: shaped }, { whole: true, brand })"));
assert.ok(route.includes("renderVersionDocx(title, text, exportBrand)"));
assert.ok(route.includes("brandForRender(await getBrandKit(sql, user.id))"));
