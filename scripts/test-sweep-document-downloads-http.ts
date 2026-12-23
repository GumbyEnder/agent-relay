// BZ026: run the real download handler hermetically, including chosen versions
// and account isolation. No provider, external account or running server.
import assert from "node:assert/strict";
import { H3 } from "h3";
import JSZip from "jszip";
import { renderSheet, renderPresentation } from "../src/lib/buzzy/artifact";
import { materializeDraft } from "../src/lib/buzzy/documents";

delete process.env.DATABASE_URL;
process.env.VITE_AUTH_ENABLED = "true";
const realFetch = globalThis.fetch;
globalThis.fetch = (async () => { throw new Error("BZ026 permits no external requests"); }) as typeof fetch;
const { getSql, getPglite } = await import("../src/lib/db");
try {
  const handler = (await import("../src/lib/buzzy/chat.nitro")).default;
  const app = new H3().all("/**", handler);
  const sql = await getSql();
  for (const id of ["owner", "other"]) {
    await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
      VALUES (${id}, ${id}, ${id + "@bz026.test"}, true, now(), now())`;
    await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
      VALUES (${id}, ${id + "-token"}, ${id}, now() + interval '1 day', now(), now())`;
  }
  const get = (path: string, user = "owner") => app.fetch(new Request("http://127.0.0.1:48726" + path, {
    headers: user ? { authorization: `Bearer ${user}-token` } : {},
  }));
  for (const format of ["xlsx", "pptx"]) {
    const files: Uint8Array[] = [];
    for (const revision of [1, 2]) {
      const rendered = format === "xlsx"
        ? await renderSheet({ title: "Budget", rows: [{ label: `Revision ${revision}`, amount: 25 * revision }] })
        : await renderPresentation({ title: "Launch", slides: [{ title: `Revision ${revision}`, bullets: ["Our launch"], notes: "Speaker notes" }] });
      assert.ok(rendered.ok && rendered.bytes && rendered.filename && rendered.contentType);
      files.push(rendered.bytes);
      await materializeDraft(sql, "owner", format, "Office file", "Here is your file.", { artifact: {
        filename: rendered.filename, bytesB64: Buffer.from(rendered.bytes).toString("base64"), contentType: rendered.contentType,
      } });
    }
    const path = `/api/buzzy/documents/doc_${format}`;
    for (const revision of [1, 2]) {
      const response = await get(`${path}?format=${format}&version=${revision}`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-disposition")!, new RegExp(`-v${revision}\\.${format}"$`));
      assert.match(response.headers.get("content-type")!, new RegExp(format === "xlsx" ? "spreadsheetml.sheet" : "presentationml.presentation"));
      assert.equal(response.headers.get("x-content-type-options"), "nosniff");
      const bytes = new Uint8Array(await response.arrayBuffer());
      assert.deepEqual(bytes, files[revision - 1], "exact chosen version bytes");
      const zip = await JSZip.loadAsync(bytes);
      assert.ok(zip.file(format === "xlsx" ? "xl/workbook.xml" : "ppt/presentation.xml"));
      assert.equal(zip.file("word/document.xml"), null);
    }
    assert.equal((await get(`${path}?format=${format}&version=99`)).status, 404);
    assert.equal((await get(`${path}?format=${format}`, "other")).status, 404);
    assert.equal((await get(`${path}?format=${format}`, "")).status, 401);
    const document = (await (await get(path + "?version=1")).json()).document;
    assert.equal(document.original_format, format);
    assert.equal(document.artifact, undefined, "JSON viewer does not leak binary payloads");
    await materializeDraft(sql, "owner", format, "Office file", "Text-only revision");
    const missing = await get(`${path}?format=${format}&version=3`);
    assert.equal(missing.status, 422);
    assert.equal((await missing.json()).code, "original_file_unavailable");
    console.log(`PASS ${format}: real handler, exact bytes, version selection, file identity, isolation, missing original`);
  }
  await materializeDraft(sql, "owner", "legacy", "Old file", "Legacy text, no saved original");
  assert.equal((await get("/api/buzzy/documents/doc_legacy?format=xlsx")).status, 422);
  console.log("BZ026 download handler: all checks passed");
} finally {
  await (await getPglite()).close();
  globalThis.fetch = realFetch;
}
