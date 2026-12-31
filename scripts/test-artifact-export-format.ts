/**
 * #783 — a card's NAME and the bytes behind its LINK must agree.
 *
 * The bug: the chat card took its name from the render (`quibbleflux-orders.xlsx`)
 * and its link's `?format=` from a FAMILY test on the same render's content type.
 * Every Office subtype is `application/vnd.openxmlformats-officedocument.*`, so
 * `/word|officedocument/` matched the SPREADSHEET type too and answered "docx":
 * a card promising a workbook served the turn's Word document. Presentations had
 * it as well (`?format=docx` for a `.pptx` card).
 *
 * What this pins:
 *   1. The exact subtype decides, never the family — a spreadsheet is xlsx, a
 *      presentation is pptx, and only wordprocessingml/msword is docx.
 *   2. The map covers every export the document route offers: ics, xlsx, pptx,
 *      docx, pdf, and md for anything with no binary export of its own.
 *   3. The real MIME strings, with the parameters providers actually send, still
 *      resolve — this is the string that arrives from a live render.
 *   4. The bug cannot come back quietly: the spreadsheet and presentation types
 *      are asserted NOT to be docx, and the family regex the old code used is run
 *      against them here to show it answers "docx" while the real map does not.
 *
 * Pure: no DB, no network, no model. Run: npx tsx scripts/test-artifact-export-format.ts
 */
import { artifactExportFormat, type ArtifactExportFormat } from "../src/lib/buzzy/artifact";

let pass = 0;
let fail = 0;
function ok(name: string, cond: boolean, detail = "") {
  if (cond) {
    pass += 1;
    console.log(`  ok   ${name}`);
  } else {
    fail += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`);
  }
}
function eq(name: string, got: unknown, want: unknown) {
  ok(name, got === want, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);
}

console.log("exact subtype decides");
const cases: Array<[string, string | null | undefined, ArtifactExportFormat]> = [
  ["spreadsheet", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "xlsx"],
  ["presentation", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "pptx"],
  ["word document", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "docx"],
  ["legacy word", "application/msword", "docx"],
  ["pdf", "application/pdf", "pdf"],
  ["calendar", "text/calendar", "ics"],
  ["markdown", "text/markdown", "md"],
  ["plain text", "text/plain", "md"],
  ["empty string", "", "md"],
  ["null", null, "md"],
  ["undefined", undefined, "md"],
];
for (const [name, ct, want] of cases) eq(name, artifactExportFormat(ct), want);

console.log("\nthe real strings a provider sends, parameters and case included");
eq(
  "xlsx with charset",
  artifactExportFormat("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; charset=binary"),
  "xlsx",
);
eq(
  "pptx uppercased",
  artifactExportFormat("Application/VND.openxmlformats-officedocument.PresentationML.Presentation"),
  "pptx",
);
eq("docx with charset", artifactExportFormat("application/vnd.openxmlformats-officedocument.wordprocessingml.document;charset=utf-8"), "docx");
eq("ical with method", artifactExportFormat("text/calendar; charset=utf-8; method=REQUEST"), "ics");

console.log("\nthe #783 bite: the old family test, run against the same strings");
// The exact test the pre-fix code used at server.ts:6427. It is kept here as the
// evidence that this bug class is real, not hypothetical: it answers docx for a
// spreadsheet and a presentation, which is how a .xlsx card came to serve a .docx.
const OLD_FAMILY_TEST = /word|officedocument/i;
const sheet = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const slides = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
ok("the old family test DOES match the spreadsheet type (so it answered docx)", OLD_FAMILY_TEST.test(sheet));
ok("the old family test DOES match the presentation type (so it answered docx)", OLD_FAMILY_TEST.test(slides));
ok("the real map answers xlsx for that same spreadsheet string", artifactExportFormat(sheet) === "xlsx");
ok("the real map answers pptx for that same presentation string", artifactExportFormat(slides) === "pptx");
ok("a spreadsheet is never docx", artifactExportFormat(sheet) !== "docx");
ok("a presentation is never docx", artifactExportFormat(slides) !== "docx");
ok("a spreadsheet is never pptx and a presentation is never xlsx", artifactExportFormat(sheet) !== "pptx" && artifactExportFormat(slides) !== "xlsx");

console.log("\nno export name is invented");
const known = new Set<ArtifactExportFormat>(["ics", "xlsx", "pptx", "docx", "pdf", "md"]);
for (const [name, ct] of cases) {
  ok(`${name}: returns a route the document endpoint serves`, known.has(artifactExportFormat(ct)));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) {
  console.error(`FAIL — ${fail} check(s) failed`);
  process.exit(1);
}
console.log("all checks passed");
