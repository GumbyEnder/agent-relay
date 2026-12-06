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
// Room 13815: the export printed the title three times. The H1 that matches the
// title is dropped and an untitled intro section renders no heading, so the
// string guard follows the shaping rather than an old half of it. Room 13859
// B1b: "matches" means the same words, separators ignored — the guard follows
// that rule too.
assert.ok(artifact.includes("const titleLine = (line: string) => isDocumentTitleLine(line, title)"));
// Room 13888 (b) put the inline-markup strip in front of the title test: the
// heading is de-marked first, an all-markers line is dropped, and the title
// test runs on the stripped words. The guard follows that order — a title
// written as `**Meeting Minutes**` is still the title, not a second heading.
assert.ok(artifact.includes("const heading = stripInlineMarkup(h[1]).trim()"));
assert.ok(artifact.includes("if (!heading) continue"));
assert.ok(artifact.includes("if (titleLine(heading))"));
assert.ok(artifact.includes("export function isDocumentTitleLine"));
assert.ok(artifact.includes(".filter((s) => s.heading || s.paragraphs.length)"));
assert.ok(artifact.includes("return renderDocument({ title, sections: shaped }, { whole: true, brand })"));
assert.ok(route.includes("renderVersionDocx(title, text, exportBrand)"));
assert.ok(route.includes("brandForRender(await getBrandKit(sql, user.id))"));
