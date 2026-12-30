/**
 * The document the Library stores must be the document the renderer produced.
 *
 * Gate 9423 caught the product handing the owner a 936-byte PDF containing the
 * assistant's one-sentence confirmation, while the real 10,487-byte scope of work
 * sat unread in `data.artifact`. These checks pin the transform that closes that
 * split — `documentToMarkdown`.
 *
 *   npx tsx scripts/test-document-text.ts
 *
 * This proves the transform. It does not prove the wiring end to end; that needs a
 * live turn with a rendering model and is what the SOW gate re-run covers.
 */
import JSZip from "jszip";
import { documentToMarkdown, renderDocument, renderVersionDocx } from "../src/lib/buzzy/artifact";
import { renderTextPdf } from "../src/lib/buzzy/pdf";

let pass = 0;
let fail = 0;
function check(name: string, cond: boolean, detail = ""): void {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ""}`); }
}

const sow = {
  title: "Scope of Work — Fence Repair",
  sections: [
    { heading: "The Challenge", paragraphs: ["A leaning fence on the west boundary.", "Two panels are broken."] },
    { heading: "Work Required", paragraphs: ["Reset or replace four posts.", "Dig with care: the neighbour's sprinkler line runs under the fence line."] },
  ],
};

const out = documentToMarkdown(sow);
check("renders", out.ok === true, JSON.stringify(out).slice(0, 120));
if (out.ok) {
  check("keeps the renderer's title", out.title === "Scope of Work — Fence Repair", out.title);
  check("emits a markdown title", out.markdown.startsWith("# Scope of Work — Fence Repair"), out.markdown.slice(0, 40));
  check("emits section headings", out.markdown.includes("## The Challenge") && out.markdown.includes("## Work Required"));
  check("keeps every paragraph", out.markdown.includes("Two panels are broken.") && out.markdown.includes("sprinkler line"));
  check("is not the chat reply", !out.markdown.includes("Done —"), out.markdown.slice(0, 60));
  check("is larger than any single paragraph", out.markdown.length > 150, String(out.markdown.length));
  check("no runs of blank lines", !/\n{3,}/.test(out.markdown));
}

// Live QA (room 13815): the exported minutes opened with their own title three
// times — TITLE, first section heading, and that section's only paragraph. The
// document's H1 is the title, so it is printed once.
async function main(): Promise<void> {
  const rendered = await renderVersionDocx(
    "Meeting Minutes",
    "# Meeting Minutes\n\n## Attendees\n- Priya\n- Tomas\n",
  );
  const bytes = rendered.ok ? rendered.bytes! : new Uint8Array();
  const zip = await JSZip.loadAsync(bytes);
  const xml = (await zip.file("word/document.xml")!.async("string")) ?? "";
  const hits = (xml.match(/Meeting Minutes/g) ?? []).length;
  check("the docx prints the title once (room 13815)", rendered.ok && hits === 1, `found ${hits}`);

  // Room 13859 B1b: the title said "Meeting Minutes - QA ops sync" and the
  // model's own first line said "Meeting Minutes: QA ops sync" — one separator
  // apart. The exact-match guard missed it and the docx printed the title twice.
  const nearTitle = await renderVersionDocx(
    "Meeting Minutes - QA ops sync",
    "# Meeting Minutes: QA ops sync\n\n## Attendees\n- Priya\n- Tomas\n",
  );
  const nearZip = await JSZip.loadAsync(nearTitle.ok ? nearTitle.bytes! : new Uint8Array());
  const nearXml = (await nearZip.file("word/document.xml")!.async("string")) ?? "";
  const nearHits = (nearXml.match(/Meeting Minutes/g) ?? []).length;
  check(
    "the title printed once when only the separator differs (room 13859 B1b)",
    nearTitle.ok && nearHits === 1,
    `found ${nearHits}`,
  );
  check("the body survives that shaping", /Attendees/.test(nearXml) && /Tomas/.test(nearXml));

  // Room 13888 (b): the minutes' open-questions header is written as
  // "**Open questions to settle before this goes out:**" in the markdown, and
  // the Word export printed the asterisks. Inline markdown is not a paragraph.
  const bold = await renderVersionDocx(
    "Meeting Minutes",
    "# Meeting Minutes\n\n## Actions\n- Chase the landlord about parking. — [Owner to confirm]\n\n**Open questions to settle before this goes out:**\n",
  );
  const boldZip = await JSZip.loadAsync(bold.ok ? bold.bytes! : new Uint8Array());
  const boldXml = (await boldZip.file("word/document.xml")!.async("string")) ?? "";
  check(
    "inline markdown does not print as asterisks in the Word file (room 13888 b)",
    bold.ok && !/\*\*/.test(boldXml) && /Open questions to settle before this goes out:/.test(boldXml),
    `asterisks: ${(boldXml.match(/\*\*/g) ?? []).length}`,
  );

  // Room 13909: an underscore inside a name is not emphasis. The unbounded
  // __bold__ rule ate dunders whole ("__init__.py" -> "init.py"); a lookaround
  // bound alone does not save it, because the "." after the closing pair is
  // punctuation. A single-token underscore span is indistinguishable from a
  // name, so emphasis is required to be a prose span.
  const idBody = [
    "# Code notes",
    "",
    "Run __init__.py first, then src/__main__.py.",
    "The _config_ file is read before `npm run build`.",
    "**Open questions:** none.",
  ].join("\n");
  const idDocx = await renderVersionDocx("Code notes", idBody);
  const idZip = await JSZip.loadAsync(idDocx.ok ? idDocx.bytes! : new Uint8Array());
  const idXml = (await idZip.file("word/document.xml")!.async("string")) ?? "";
  check(
    "a dunder filename survives the Word export (room 13909)",
    idXml.includes("__init__.py") && idXml.includes("src/__main__.py"),
    idXml.slice(0, 300),
  );
  check("an underscore-named file survives the Word export (room 13909)", idXml.includes("_config_"));
  check(
    "a code span loses only its backticks in Word (room 13909)",
    idXml.includes("npm run build") && !idXml.includes("`npm run build`"),
  );
  check(
    "real bold is still stripped in Word (room 13909)",
    !idXml.includes("**Open questions:**") && idXml.includes("Open questions:"),
  );

  // #658: the Word leg now carries a real mono run instead of a marker, so the
  // same line means the same thing in both exports — the PDF keeps the backticks
  // because it has one face; Word prints the span in Consolas with no marker.
  const runFor = (xml: string, text: string): string => {
    const m = xml.match(new RegExp(`<w:r>(?:(?!<\\/w:r>).)*${text}(?:(?!<\\/w:r>).)*<\\/w:r>`));
    return m ? m[0] : "";
  };
  const buildRun = runFor(idXml, "npm run build");
  check(
    "the code span prints as a mono run in Word (#658)",
    buildRun.length > 0 && /w:ascii="Consolas"/.test(buildRun),
    buildRun.slice(0, 200) || "no run carries the span",
  );
  check(
    "no marker leaks around the code span in Word (#658)",
    !idXml.includes("`") && !buildRun.includes("**"),
    buildRun.slice(0, 120),
  );

  // A heading goes through the same function; a code span in a heading must keep
  // its mono run and its heading style, not lose either.
  const headDocx = await renderVersionDocx("Build notes", "# Build notes\n\n## Run `npm run build` first\nThen ship.");
  const headZip = await JSZip.loadAsync(headDocx.ok ? headDocx.bytes! : new Uint8Array());
  const headXml = (await headZip.file("word/document.xml")!.async("string")) ?? "";
  const headRun = runFor(headXml, "npm run build");
  check(
    "a code span in a heading keeps its mono run (#658)",
    headDocx.ok && /w:ascii="Consolas"/.test(headRun),
    headRun.slice(0, 200) || "no run carries the heading span",
  );
  check(
    "that heading prints once, as a heading (#658)",
    (headXml.match(/Run /g) ?? []).length === 1 && /w:val="Heading1"/.test(headXml),
  );

  // The title test runs on the shaped heading, and shaping keeps the backticks
  // so a span can become a mono run. So a title written as `Build notes` must
  // still be recognised as the title and print once, not a second heading
  // carrying the ticks (#658).
  const titleCode = await renderVersionDocx("Build notes", "# `Build notes`\n\nThen ship.");
  const titleCodeZip = await JSZip.loadAsync(titleCode.ok ? titleCode.bytes! : new Uint8Array());
  const titleCodeXml = (await titleCodeZip.file("word/document.xml")!.async("string")) ?? "";
  check(
    "a backticked title heading prints once, with no marker (#658)",
    titleCode.ok &&
      (titleCodeXml.match(/Build notes/g) ?? []).length === 1 &&
      !titleCodeXml.includes("`"),
    `${(titleCodeXml.match(/Build notes/g) ?? []).length} occurrence(s)`,
  );

  // Bold around a code span is the shape a model writes for a command in a
  // sentence: the markers go, the mono run stays.
  const boldCode = await renderVersionDocx("Install", "# Install\n\nRun **`npm ci`** first.");
  const boldCodeZip = await JSZip.loadAsync(boldCode.ok ? boldCode.bytes! : new Uint8Array());
  const boldCodeXml = (await boldCodeZip.file("word/document.xml")!.async("string")) ?? "";
  const boldCodeRun = runFor(boldCodeXml, "npm ci");
  check(
    "a bold code span keeps the mono run and loses the asterisks (#658)",
    boldCode.ok && /w:ascii="Consolas"/.test(boldCodeRun) && !boldCodeXml.includes("**"),
    boldCodeRun.slice(0, 200) || "no run carries the span",
  );
  check(
    "an unmarked command in the same document is unchanged (#658)",
    boldCodeXml.includes("Run ") && !boldCodeXml.includes("`"),
  );

  const idPdf = Buffer.from(renderTextPdf("Code notes", idBody)).toString("latin1");
  check(
    "a dunder filename survives the PDF export (room 13909)",
    idPdf.includes("__init__.py") && idPdf.includes("src/__main__.py"),
  );
  check("an underscore-named file survives the PDF export (room 13909)", idPdf.includes("_config_"));
  check(
    "the PDF keeps the only signal that a span is code (room 13909)",
    idPdf.includes("`npm run build`"),
  );
  check(
    "real bold is still stripped in the PDF (room 13909)",
    !idPdf.includes("**Open questions:**") && idPdf.includes("Open questions:"),
  );

  // The typed render path (render_document) prints a section heading that is
  // the title — again with a separator apart — as the title twice (room 13859
  // B1b). Same rule, one title.
  const typed = await renderDocument({
    title: "Meeting Minutes - QA ops sync",
    sections: [{ heading: "Meeting Minutes: QA ops sync", paragraphs: ["Attendees: Priya, Tomas."] }],
  });
  const typedZip = await JSZip.loadAsync(typed.ok ? typed.bytes! : new Uint8Array());
  const typedXml = (await typedZip.file("word/document.xml")!.async("string")) ?? "";
  const typedHits = (typedXml.match(/Meeting Minutes/g) ?? []).length;
  check("the typed render prints that title once too (room 13859 B1b)", typed.ok && typedHits === 1, `found ${typedHits}`);
  check("the typed render keeps the body", /Attendees: Priya, Tomas\./.test(typedXml));

  // The same title as a plain first line (no "#") is the title as text.
  const plainTitle = await renderVersionDocx(
    "Overdue reminder",
    "Overdue reminder\n\nDear Acme Ltd,\n\nOur invoice INV-1042 for £940.00 was due on 14 November 2026.",
  );
  const plainTitleZip = await JSZip.loadAsync(plainTitle.ok ? plainTitle.bytes! : new Uint8Array());
  const plainTitleXml = (await plainTitleZip.file("word/document.xml")!.async("string")) ?? "";
  check(
    "a title written as the first plain line prints once",
    plainTitle.ok && (plainTitleXml.match(/Overdue reminder/g) ?? []).length === 1,
    `found ${(plainTitleXml.match(/Overdue reminder/g) ?? []).length}`,
  );
  check("the letter body survives that shaping", /INV-1042/.test(plainTitleXml));

  // The plain-line rule is exact on purpose: a letter whose opening line begins
  // with the title's words is the letter's own words, not a second title.
  const opening = await renderVersionDocx(
    "Invoice INV-1042",
    "Invoice INV-1042 for £940.00 was due on 14 November 2026.",
  );
  const openingZip = await JSZip.loadAsync(opening.ok ? opening.bytes! : new Uint8Array());
  const openingXml = (await openingZip.file("word/document.xml")!.async("string")) ?? "";
  check(
    "a first line that merely starts with the title is kept",
    opening.ok && /for £940\.00 was due on 14 November 2026/.test(openingXml),
    opening.ok ? "body missing" : opening.error,
  );

  // Plain text with no headings is a normal version (the overdue reminder's
  // reply is one). The untitled intro must validate and render with the title
  // above the body — rejecting an empty section heading here was a 422 on every
  // Word export of a plain-text version.
  const plain = "Dear Acme Ltd,\n\nOur invoice INV-1042 for £940.00 was due on 14 November 2026.";
  const plainRender = await renderVersionDocx("Overdue reminder", plain);
  check("a plain-text version makes a Word file", plainRender.ok && (plainRender.bytes?.length ?? 0) > 0, plainRender.error ?? "");
  const plainMd = documentToMarkdown({ title: "Overdue reminder", sections: [{ heading: "", paragraphs: [plain] }] });
  check("an untitled intro emits no empty markdown heading", plainMd.ok && !plainMd.markdown.includes("## "), plainMd.ok ? plainMd.markdown : "");

  // A heading with nothing directly under it is a normal minutes shape: the
  // "## Action items" line followed straight by "### Priya" sub-headings, or a
  // trailing heading. The shaping keeps such a section with `paragraphs: []`,
  // and the validator used to reject it — every such export answered 422.
  // The renderer prints the heading alone; there is no [heading] filler.
  const nested = await renderVersionDocx(
    "T",
    "# T\n## Action items\n### Priya\n- fixed the gate\n### Tomas\n- reviewed the diff\n## Empty",
  );
  check("a heading-only section still makes a Word file", nested.ok && (nested.bytes?.length ?? 0) > 0, nested.error ?? "");
  if (nested.ok) {
    const nestedZip = await JSZip.loadAsync(nested.bytes!);
    const nestedXml = (await nestedZip.file("word/document.xml")!.async("string")) ?? "";
    check("a heading-only section prints its heading", nestedXml.includes("Action items") && nestedXml.includes("Empty"));
    check("no [heading] filler is printed", !nestedXml.includes("[Action items]") && !nestedXml.includes("[Empty]"));
    check("the text under the following sub-headings survives", nestedXml.includes("Priya") && nestedXml.includes("reviewed the diff"));
  }
  // The typed render_document path keeps its contract: body text is required,
  // so a malformed tool call still gets a useful error rather than a bare heading.
  const typedEmpty = documentToMarkdown({ title: "Minutes", sections: [{ heading: "Action items", paragraphs: [] }] });
  check("the typed tool path still rejects a paragraph-less section", typedEmpty.ok === false);

  // A turn that produces no valid document must say so rather than inventing text.
  check("rejects an empty document", documentToMarkdown({}).ok === false);
  check("rejects non-object input", documentToMarkdown("just a sentence").ok === false);

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}
void main();
