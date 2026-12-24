// BZ025: use the real schema and read the ZIP the account actually receives.
import assert from "node:assert/strict";
import JSZip from "jszip";
import { getSql, getPglite } from "../src/lib/db";
import { buildExportBundle } from "../src/lib/buzzy/portability";

async function main() {
  assert.ok(!process.env.DATABASE_URL, "use only an isolated embedded database");
  const sql = await getSql();
  try {
    for (const user of ["export-owner", "other-owner"]) {
      await sql.query("INSERT INTO buzzy_sessions (id, user_id, title) VALUES ($1, $2, $3)", [user, user, `${user} conversation`]);
      await sql.query("INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES ($1, $1, 'user', $2), ($1, NULL, 'assistant', 'Legacy chat')", [user, `${user}: Hello, "BeeZilla"\nNext line`]);
      await sql.query("INSERT INTO buzzy_whiteboards (user_id, session_id, state) VALUES ($1, $1, $2::jsonb)", [user, JSON.stringify({ cards: [{ text: `${user} idea` }] })]);
      await sql.query("INSERT INTO buzzy_whiteboard_versions (user_id, session_id, rev, state) VALUES ($1, $1, 1, $2::jsonb)", [user, JSON.stringify({ cards: [{ text: `${user} previous idea` }] })]);
      await sql.query("INSERT INTO buzzy_store_listings (id, user_id, board_id, area_id, snapshot) VALUES ($1, $2, $2, 'a1', $3::jsonb)", [`slst_${user}`, user, JSON.stringify({ v: 1, title: `${user} listed work`, nodes: [] })]);
      await sql.query("INSERT INTO buzzy_documents (id, user_id, title, current_version) VALUES ($1, $1, $2, 2)", [user, `${user} document`]);
      await sql.query("INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES ($1, 1, $2), ($1, 2, $3)", [user, `${user} original document`, `${user} revised document`]);
      await sql.query("INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body) VALUES ($1, 'a', '../same.txt', '../../private/same.txt', 4, decode('0001feff', 'hex')), ($1, 'b', '../same.txt', 'other/same.txt', 0, ''::bytea)", [user]);
      // More than 200 newer unapproved jobs used to hide this approved document.
      await sql.query("INSERT INTO buzzy_jobs (id, user_id, title, data, updated_at) VALUES ($1, $1, 'Old approved document', $2::jsonb, '2000-01-01')", [user, JSON.stringify({ approved: true, draft: `${user} older approved work` })]);
      await sql.query("INSERT INTO buzzy_jobs (id, user_id, title, data) SELECT $1 || n, $1, 'New draft', '{\"draft\":\"new draft\"}' FROM generate_series(1, 205) n", [user]);
    }
    await sql.query("INSERT INTO buzzy_chat_messages (user_id, role, content) SELECT 'export-owner', 'user', 'Paged message ' || n FROM generate_series(1, 205) n");
    const largeBytes = Buffer.alloc(1024 * 1024 + 17, 0xa5);
    await sql.query("INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body) VALUES ('export-owner', 'chunked', 'chunked.bin', 'chunked.bin', $1, $2)", [largeBytes.length, largeBytes]);
    await sql.query("INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body) SELECT 'export-owner', 'page-' || n, 'page-' || n || '.txt', 'page-' || n || '.txt', 1, decode('41', 'hex') FROM generate_series(1, 105) n");
    const bundle = await buildExportBundle(sql, "export-owner");
    const zip = await JSZip.loadAsync(await new Response(bundle.stream).arrayBuffer());
    const names = Object.keys(zip.files);
    const text = async (name: string) => {
      assert.ok(zip.file(name), `${name} is present`);
      return zip.file(name)!.async("string");
    };
    const approved = names.filter((n) => n.startsWith("approved-documents/") && n.endsWith(".md"));
    assert.equal(approved.length, 1, "the approved document older than 205 drafts is exported");
    assert.match(await text(approved[0]), /export-owner older approved work/);
    assert.match(await text("conversations.csv"), /export-owner conversation/);
    assert.match(await text("chat_messages.csv"), /Hello, ""BeeZilla""/);
    assert.match(await text("chat_messages.csv"), /Legacy chat/);
    assert.equal((await text("chat_messages.csv")).match(/Paged message /g)?.length, 205, "every chat ID across decimal digit boundaries is exported");
    assert.match(await text("idea_boards.jsonl"), /export-owner idea/);
    assert.match(await text("idea_board_versions.jsonl"), /export-owner previous idea/);
    assert.match(await text("store_listings.jsonl"), /export-owner listed work/);
    assert.match(await text("jobs.jsonl"), /older approved work/);
    assert.match(await text("documents.jsonl"), /export-owner document/);
    assert.equal(await text("documents/export-owner/v1.md"), "export-owner original document");
    assert.equal(await text("documents/export-owner/v2.md"), "export-owner revised document");
    assert.equal(names.filter((n) => /^files\/\d+\/page-\d+\.txt$/.test(n)).length, 105, "asset pages beyond the first 100 are exported");
    const chunked = names.find((n) => n.endsWith("/chunked.bin"));
    assert.ok(chunked);
    assert.deepEqual(await zip.file(chunked)!.async("nodebuffer"), largeBytes, "multi-chunk database reads preserve exact bytes");
    const assets = names.filter((n) => /^files\/\d+\/same\.txt$/.test(n));
    assert.equal(assets.length, 2, "duplicate filenames have separate safe paths");
    assert.deepEqual(await zip.file(assets[0])!.async("uint8array"), new Uint8Array([0, 1, 254, 255]));
    assert.equal((await zip.file(assets[1])!.async("uint8array")).length, 0, "empty files survive");
    assert.match(await text("files.csv"), /\.\.\/\.\.\/private\/same\.txt/, "original paths retained in manifest");
    for (const name of names) {
      assert.ok(!name.split("/").includes("..") && !name.startsWith("/"), `safe ZIP path: ${name}`);
      if (!zip.files[name].dir) assert.ok(!(await text(name)).includes("other-owner"), `no other account in ${name}`);
    }
    console.log("PASS BZ025: old approvals, conversations, legacy chats, boards/history, documents/all versions and exact file bytes; safe names and account isolation");
  } finally {
    await (await getPglite()).close();
  }
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
