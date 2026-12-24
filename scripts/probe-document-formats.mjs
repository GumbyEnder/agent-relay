// BZ026: real chat -> durable version -> downloaded Office file, using only a local model.
// Built server must use BZ_CHAT_BASE_URL=http://127.0.0.1:$STAND_IN_PORT/v1 and dev mail.
// Usage: STAND_IN_PORT=<spare port> BZ_MAIL_LOG=<dev inbox> node scripts/probe-document-formats.mjs <origin>
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import JSZip from "jszip";

const origin = process.argv[2];
assert.ok(/^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(origin), "local built server required");
const modelPort = Number(process.env.STAND_IN_PORT);
assert.ok(modelPort >= 40000 && modelPort <= 60000, "set a spare STAND_IN_PORT");
const model = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  const messages = body.messages || [];
  const ask = String([...messages].reverse().find((m) => m.role === "user")?.content || "");
  const toolName = /spreadsheet/i.test(ask) ? "render_sheet" : /slides/i.test(ask) ? "render_presentation" : "render_document";
  const revision = /revision 2/i.test(ask) ? 2 : 1;
  const content = toolName === "render_sheet"
    ? { title: "BZ026 Budget", rows: [{ label: `Revision ${revision}`, amount: 25 * revision, quantity: 2 }], taxRate: 0.05 }
    : toolName === "render_presentation"
      ? { title: "BZ026 Launch", slides: [{ title: `Revision ${revision}`, bullets: ["Real slides"], notes: "Keep these speaker notes" }] }
      : { title: "BZ026 Word", sections: [{ heading: "Checks", paragraphs: ["Word still works"] }] };
  const sawResult = messages.some((m) => /render_(sheet|presentation|document) succeeded/.test(String(m.content)));
  const message = sawResult || /Extract these four facts/.test(String(messages[0]?.content))
    ? { role: "assistant", content: "Here is your file." }
    : { role: "assistant", content: null, tool_calls: [{ id: "office", type: "function", function: { name: toolName, arguments: JSON.stringify(content) } }] };
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ id: "stand-in", model: "stand-in", choices: [{ index: 0, message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
});
await new Promise((resolve) => model.listen(modelPort, "127.0.0.1", resolve));

async function signIn() {
  const email = `office-${Date.now()}-${Math.random().toString(36).slice(2)}@test.local`;
  const response = await fetch(origin + "/api/auth/sign-in/magic-link", { method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify({ email, callbackURL: "/buzzy/library" }) });
  assert.equal(response.status, 200);
  for (let i = 0; i < 40; i++) {
    if (existsSync(process.env.BZ_MAIL_LOG)) {
      const mail = readFileSync(process.env.BZ_MAIL_LOG, "utf8").trim().split("\n").map((l) => JSON.parse(l)).reverse().find((m) => m.to === email);
      const link = mail?.actionUrl || mail?.text?.match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0];
      if (link) {
        const verified = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, origin), { redirect: "manual" });
        const cookie = verified.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
        assert.ok(cookie);
        return cookie;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("local dev inbox did not receive sign-in");
}
try {
  const cookie = await signIn();
  const otherCookie = await signIn();
  const api = async (path, data) => {
    const r = await fetch(origin + path, { method: data ? "POST" : "GET", headers: { origin, cookie, "content-type": "application/json" }, ...(data ? { body: JSON.stringify(data) } : {}) });
    assert.ok(r.ok, `${path}: ${r.status} ${await r.clone().text()}`);
    return r.json();
  };
  const outputs = [];
  for (const format of ["xlsx", "pptx", "docx"]) {
    const kind = { xlsx: "spreadsheet", pptx: "slides", docx: "Word document" }[format];
    const first = await api("/api/buzzy/chat", { message: `Create a ${kind} file for revision 1`, attemptId: `office-${format}-1` });
    assert.ok(first.document?.downloadUrl, JSON.stringify(first).slice(0, 600));
    assert.match(first.document.downloadUrl, new RegExp(`format=${format}&version=1$`));
    const download = async (url, revision) => {
      const r = await fetch(origin + url, { headers: { cookie } });
      assert.equal(r.status, 200, await r.clone().text());
      assert.match(r.headers.get("content-disposition"), new RegExp(`-v\\d+\\.${format}"$`));
      assert.match(r.headers.get("content-type"), new RegExp({ xlsx: "spreadsheetml.sheet", pptx: "presentationml.presentation", docx: "wordprocessingml.document" }[format]));
      const bytes = Buffer.from(await r.arrayBuffer());
      const zip = await JSZip.loadAsync(bytes);
      const entry = { xlsx: "xl/sharedStrings.xml", pptx: "ppt/slides/slide1.xml", docx: "word/document.xml" }[format];
      assert.match(await zip.file(entry).async("string"), format === "docx" ? /Word still works/ : new RegExp(`Revision ${revision}`));
      if (format !== "docx") assert.equal(zip.file("word/document.xml"), null);
      if (format === "pptx") assert.match(await zip.file("ppt/notesSlides/notesSlide1.xml").async("string"), /Keep these speaker notes/);
      return bytes;
    };
    const bytes = await download(first.document.downloadUrl, 1);
    const denied = await fetch(origin + first.document.downloadUrl, { headers: { cookie: otherCookie } });
    assert.equal(denied.status, 404, "another account cannot download the file");
    if (format === "docx") {
      const repeat = await api("/api/buzzy/chat", { message: `Create a ${kind} file for revision 1`, jobId: first.jobId, attemptId: "office-docx-repeat" });
      assert.match(repeat.document.downloadUrl, /version=1$/, "unchanged Word text keeps its existing no-op behavior");
    }
    if (format !== "docx") {
      const second = await api("/api/buzzy/chat", { message: `Create a ${kind} file for revision 2`, jobId: first.jobId, attemptId: `office-${format}-2` });
      assert.match(second.document.downloadUrl, /version=2$/);
      await download(second.document.downloadUrl, 2);
      assert.deepEqual(await download(first.document.downloadUrl, 1), bytes, "old chat link retains exact original bytes");
      const list = await api("/api/buzzy/documents");
      assert.equal(list.documents.find((d) => d.id === first.document.documentId).original_format, format);
      const edited = await api(`/api/buzzy/documents/${first.document.documentId}/edit`, { content: "A text edit, with no corresponding Office file" });
      assert.equal(edited.version, 3);
      const missing = await fetch(origin + `/api/buzzy/documents/${first.document.documentId}?version=3&format=${format}`, { headers: { cookie } });
      assert.equal(missing.status, 422);
      assert.equal((await missing.json()).code, "original_file_unavailable");
      await download(first.document.downloadUrl, 1);
      // Leave the latest version as a real Office file for the Library browser probe.
      const final = await api("/api/buzzy/chat", { message: `Create a ${kind} file for revision 2`, jobId: first.jobId, attemptId: `office-${format}-4` });
      outputs.push({ format, documentId: first.document.documentId, downloadUrl: final.document.downloadUrl });
    }
    const wrongFormat = await fetch(origin + `/api/buzzy/documents/${first.document.documentId}?version=1&format=${format === "xlsx" ? "pptx" : "xlsx"}`, { headers: { cookie } });
    assert.equal(wrongFormat.status, 422, "never return a different Office format");
    console.log(`PASS ${format}: real chat, MIME, extension, ZIP structure/content, account isolation${format === "docx" ? "" : ", version pinning, manual edit, original bytes"}`);
  }
  if (process.env.BZ026_SESSION_FILE) writeFileSync(process.env.BZ026_SESSION_FILE, JSON.stringify({ origin, cookie, outputs }));
  console.log("BZ026 HTTP downloads: all checks passed");
} finally {
  await new Promise((resolve) => model.close(resolve));
}
