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
// #658: shaping keeps the backticks (`code: "keep"`) so the Word renderer can
// turn a span into a real mono run; stripping them here is exactly what made the
// export print plain text for a command. The guard follows the shaping, and the
// run-side assertions below are what stop the shaping reverting alone.
assert.ok(artifact.includes('const heading = stripInlineMarkup(h[1], { code: "keep" }).trim()'));
assert.ok(artifact.includes('const paragraph = stripInlineMarkup(raw, { code: "keep" }).trim()'));
assert.ok(artifact.includes("function printedRuns(line: string): TextRun[]"));
assert.ok(artifact.includes("new TextRun(run.code ? { text: run.text, font: MONO_FONT }"));
assert.ok(artifact.includes("children: printedRuns(s.heading)"));
assert.ok(artifact.includes("children: printedRuns(p)"));
assert.ok(artifact.includes("if (!heading) continue"));
assert.ok(artifact.includes("if (titleLine(heading))"));
assert.ok(artifact.includes("export function isDocumentTitleLine"));
assert.ok(artifact.includes(".filter((s) => s.heading || s.paragraphs.length)"));
assert.ok(artifact.includes("return renderDocument({ title, sections: shaped }, { whole: true, brand })"));
// CR-9 (#347): the Talk docx export keeps the branch's table-preserving shaper
// (documentContentFromMarkdown → renderDocument) and carries the CR-45 brand kit
// into it, so the pin follows the call that now carries the brand. The 2026-12
// merge with main keeps BZ016's acting-account brand lookup — pinned as it is
// what feeds exportBrand now.
assert.ok(route.includes("renderDocument(shaped.content, { brand: exportBrand })"));
assert.ok(route.includes("brandForRender(await getBrandKit(sql, acting.accountId))"));
