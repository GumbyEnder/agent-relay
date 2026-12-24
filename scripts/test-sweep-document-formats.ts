// BZ026: original Office bytes survive immutable versions and desktop sync.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import JSZip from "jszip";
import type { Sql } from "../src/lib/db";
import { materializeDraft } from "../src/lib/buzzy/documents";
import { documentArtifactFormat, renderSheet, renderPresentation, type DocumentArtifact } from "../src/lib/buzzy/artifact";

const db = new PGlite();
const sql = (async (parts: TemplateStringsArray, ...values: unknown[]) => {
  const text = parts.reduce((s, p, i) => s + (i ? `$${i}` : "") + p, "");
  return (await db.query(text, values)).rows;
}) as Sql;
try {
  for (const migration of ["0028_buzzy_documents.sql", "0029_buzzy_document_provenance.sql"]) {
    await db.exec(readFileSync(new URL(`../migrations/${migration}`, import.meta.url), "utf8"));
  }
  await db.exec("INSERT INTO buzzy_documents (id, user_id, title) VALUES ('doc_old', 'owner', 'Old file'); INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES ('doc_old', 1, 'Existing text');");
  await db.exec(readFileSync(new URL("../migrations/0103_buzzy_version_artifact.sql", import.meta.url), "utf8"));
  assert.deepEqual((await db.query("SELECT content, artifact FROM buzzy_document_versions WHERE doc_id = 'doc_old'")).rows, [{ content: "Existing text", artifact: null }]);
  // Migration remains safe when reapplied; pre-existing rows need no backfill.
  await db.exec(readFileSync(new URL("../migrations/0103_buzzy_version_artifact.sql", import.meta.url), "utf8"));
  for (const format of ["xlsx", "pptx"]) {
    const render = (revision: number) => format === "xlsx"
      ? renderSheet({ title: "Budget", rows: [{ label: `Revision ${revision}`, amount: 125 * revision, quantity: 2 }], taxRate: 0.05 })
      : renderPresentation({ title: "Launch", slides: [{ title: `Revision ${revision}`, bullets: ["Keep the real slides"], notes: "Speaker notes survive" }] });
    const artifact = async (revision: number): Promise<DocumentArtifact> => {
      const r = await render(revision);
      assert.ok(r.ok && r.bytes && r.filename && r.contentType, r.error);
      assert.equal(documentArtifactFormat(r.contentType), format);
      return { filename: r.filename, contentType: r.contentType, bytesB64: Buffer.from(r.bytes).toString("base64") };
    };
    const first = await artifact(1);
    const second = await artifact(2);
    const save = (a?: DocumentArtifact, text = "Here is your file.") => materializeDraft(sql, "owner", format, "Office output", text, { artifact: a });
    assert.deepEqual(await save(first), { id: `doc_${format}`, version: 1, changed: true });
    assert.equal((await save(first)).changed, false, "identical bytes and text are a no-op");
    assert.equal((await save(second)).version, 2, "changed bytes create a version even when the chat text is identical");
    const stored = (await db.query<{ version: number; artifact: DocumentArtifact }>("SELECT version, artifact FROM buzzy_document_versions WHERE doc_id = $1 ORDER BY version", [`doc_${format}`])).rows;
    assert.deepEqual(stored.map((v) => v.artifact), [first, second], "both original files survive exactly");
    const zip = await JSZip.loadAsync(Buffer.from(stored[0].artifact.bytesB64, "base64"));
    assert.ok(zip.file(format === "xlsx" ? "xl/workbook.xml" : "ppt/presentation.xml"));
    assert.equal(zip.file("word/document.xml"), null, "the original is not a Word file");
    const body = await zip.file(format === "xlsx" ? "xl/sharedStrings.xml" : "ppt/slides/slide1.xml")!.async("string");
    assert.match(body, /Revision 1/);
    if (format === "pptx") assert.match(await zip.file("ppt/notesSlides/notesSlide1.xml")!.async("string"), /Speaker notes survive/);
    assert.equal((await save(undefined)).changed, false, "a text-only re-save does not erase a file");
    assert.equal((await save(undefined, "Manual text revision")).version, 3);
    assert.equal((await db.query<{ artifact: unknown }>("SELECT artifact FROM buzzy_document_versions WHERE doc_id = $1 AND version = 3", [`doc_${format}`])).rows[0].artifact, null, "text edits never borrow stale Office bytes");
    console.log(`PASS ${format}: MIME, file structure/content, immutable bytes, binary-only revisions, no-op, text edit`);
  }
  console.log("BZ026 version storage: all checks passed");
} finally {
  await db.close();
}
