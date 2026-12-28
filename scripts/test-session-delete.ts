/** Conversation delete SQL on in-memory PGlite: cascade scope, ownership, survivors, receipt.
 * Run: npx tsx scripts/test-session-delete.ts */

delete process.env.DATABASE_URL;

let pass = 0, fail = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  try { await fn(); pass++; console.log(`PASS ${name}`); }
  catch (e) { fail++; console.log(`FAIL ${name} — ${(e as Error).message}`); }
};
const eq = (a: unknown, b: unknown, msg = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};

async function main() {
  const { getSql } = await import("../src/lib/db");
  const { deleteSession, listSessions } = await import("../src/lib/buzzy/sessionList");
  const sql = await getSql();
  const U = "u_del_test", V = "u_del_other";

  // ── Fixtures ──────────────────────────────────────────────────────────────
  // The conversation being deleted: one of everything that lives inside it.
  await sql.query(`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('s_del',$1,'QA sub-board 1227')`, [U]);
  for (const [role, content] of [["user", "hello"], ["assistant", "hi"], ["user", "again"]] as const) {
    await sql.query(`INSERT INTO buzzy_chat_messages (user_id, role, content, session_id) VALUES ($1,$2,$3,'s_del')`, [U, role, content]);
  }
  await sql.query(`INSERT INTO buzzy_turns (turn_id, user_id, session_id) VALUES ('turn_del',$1,'s_del')`, [U]);
  await sql.query(`INSERT INTO buzzy_tool_calls (user_id, tool, session_id, turn_id) VALUES ($1,'web','s_del','turn_del')`, [U]);
  await sql.query(`INSERT INTO buzzy_tool_calls (user_id, tool, session_id) VALUES ($1,'search','s_del')`, [U]);
  await sql.query(`INSERT INTO buzzy_voice_metrics (user_id, session_id) VALUES ($1,'s_del')`, [U]);
  await sql.query(`INSERT INTO buzzy_turn_log (user_id, session_id, surface) VALUES ($1,'s_del','text')`, [U]);
  await sql.query(`INSERT INTO buzzy_brain_touches (user_id, path, agent_id, session_id) VALUES ($1,'/notes/x','bzilla','s_del')`, [U]);
  for (const kind of ["ask", "answer"]) {
    await sql.query(
      `INSERT INTO buzzy_hive_messages (user_id, thread, kind, from_id, to_id, from_name, to_name, body, session_id)
       VALUES ($1,'th_del',$2,'ag_a','ag_b','a','b','x','s_del')`, [U, kind]);
  }
  // Assets: the source picture and the gif the animation made from it, plus a picture link.
  const asset = async (name: string) => {
    const r = await sql.query<{ id: number }>(
      `INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body)
       VALUES ($1,$2,$3,$4,0,''::bytea) RETURNING id`,
      [U, `sha_${name}`, name, `assets/${name}`]);
    return Number(r[0]!.id);
  };
  const aSource = await asset("source.png");
  const aGif = await asset("anim.gif");
  const aPic = await asset("pic.png");
  await sql.query(`INSERT INTO buzzy_animations (user_id, session_id, source_asset_id, gif_asset_id) VALUES ($1,'s_del',$2,$3)`, [U, aSource, aGif]);
  await sql.query(`INSERT INTO buzzy_chat_pictures (user_id, session_id, asset_id) VALUES ($1,'s_del',$2)`, [U, aPic]);
  await sql.query(`INSERT INTO buzzy_whiteboards (user_id, session_id, state) VALUES ($1,'s_del','{"v":2,"cards":[],"links":[]}'::jsonb)`, [U]);
  for (const rev of [1, 2]) {
    await sql.query(`INSERT INTO buzzy_whiteboard_versions (user_id, session_id, rev, state) VALUES ($1,'s_del',$2,'{"v":2,"cards":[],"links":[]}'::jsonb)`, [U, rev]);
  }
  // What must survive the conversation's death.
  await sql.query(`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('s_keep',$1,'Keep me')`, [U]);
  await sql.query(`INSERT INTO buzzy_chat_messages (user_id, role, content, session_id) VALUES ($1,'user','stay','s_keep')`, [U]);
  await sql.query(`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('s_other',$1,'Not yours')`, [V]);
  await sql.query(`INSERT INTO buzzy_chat_messages (user_id, role, content, session_id) VALUES ($1,'user','private','s_other')`, [V]);
  await sql.query(`INSERT INTO buzzy_chat_messages (user_id, role, content, session_id) VALUES ($1,'user','stray','s_del')`, [V]); // wrong user, same session id
  await sql.query(`INSERT INTO buzzy_jobs (id, user_id) VALUES ('job_del',$1)`, [U]);
  await sql.query(`UPDATE buzzy_sessions SET job_id = 'job_del' WHERE id = 's_del'`);
  await sql.query(`INSERT INTO buzzy_documents (id, user_id, title) VALUES ('doc_del',$1,'The brief')`, [U]);
  await sql.query(`INSERT INTO buzzy_papers (id, user_id, company_id, session_id) VALUES ('paper_del',$1,'co_1','s_del')`, [U]);
  await sql.query(`INSERT INTO buzzy_video_books (id, user_id, session_id, title) VALUES ('book_del',$1,'s_del','A book')`, [U]);
  await sql.query(`INSERT INTO bz_usage_ledger (user_id, turn_id, session_id, status, model) VALUES ($1,'turn_del','s_del','ok','m')`, [U]);

  const count = async (table: string, where: string, ...params: unknown[]) =>
    Number((await sql.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table} ${where}`, params))[0]!.n);

  // ── The delete ────────────────────────────────────────────────────────────
  let receipt: Record<string, number> | null = null;
  await ok("delete returns a receipt with the rows it removed", async () => {
    receipt = await deleteSession(sql, { id: "s_del", userId: U });
    eq(receipt, {
      buzzy_chat_pictures: 1,
      buzzy_tool_calls: 2,
      buzzy_voice_metrics: 1,
      buzzy_turn_log: 1,
      buzzy_turns: 1,
      buzzy_brain_touches: 1,
      buzzy_hive_messages: 2,
      buzzy_animations: 1,
      buzzy_whiteboard_versions: 2,
      buzzy_whiteboards: 1,
      buzzy_chat_messages: 3,
      buzzy_sessions: 1,
    });
  });

  await ok("the conversation and its transcript are gone", async () => {
    eq(await count("buzzy_sessions", `WHERE id='s_del'`), 0);
    eq(await count("buzzy_chat_messages", `WHERE session_id='s_del' AND user_id=$1`, U), 0);
  });
  await ok("the turn trace and telemetry are gone", async () => {
    eq(await count("buzzy_turns", `WHERE session_id='s_del'`), 0);
    eq(await count("buzzy_tool_calls", `WHERE session_id='s_del'`), 0);
    eq(await count("buzzy_voice_metrics", `WHERE session_id='s_del'`), 0);
    eq(await count("buzzy_turn_log", `WHERE session_id='s_del'`), 0);
    eq(await count("buzzy_brain_touches", `WHERE session_id='s_del'`), 0);
  });
  await ok("the hive exchange, board and picture links are gone", async () => {
    eq(await count("buzzy_hive_messages", `WHERE session_id='s_del'`), 0);
    eq(await count("buzzy_whiteboards", `WHERE session_id='s_del'`), 0);
    eq(await count("buzzy_whiteboard_versions", `WHERE session_id='s_del'`), 0);
    eq(await count("buzzy_chat_pictures", `WHERE session_id='s_del'`), 0);
    eq(await count("buzzy_animations", `WHERE session_id='s_del'`), 0);
  });
  await ok("the list no longer shows it", async () => {
    const ids = (await listSessions(sql, { userId: U })).map((r) => String(r.id));
    eq(ids.includes("s_del"), false);
    eq(ids.includes("s_keep"), true);
  });

  await ok("survivors: job, document, paper, video book, ledger and the asset blobs", async () => {
    eq(await count("buzzy_jobs", `WHERE id='job_del'`), 1, "job ");
    eq(await count("buzzy_documents", `WHERE id='doc_del'`), 1, "document ");
    eq(await count("buzzy_papers", `WHERE id='paper_del'`), 1, "paper ");
    eq(await count("buzzy_video_books", `WHERE id='book_del'`), 1, "video book ");
    eq(await count("bz_usage_ledger", `WHERE session_id='s_del'`), 1, "ledger ");
    eq(await count("buzzy_assets", `WHERE id=${aSource}`), 1, "source picture ");
    eq(await count("buzzy_assets", `WHERE id=${aPic}`), 1, "chat picture blob ");
    // The gif blob stays too: the FK cascades asset→animation (deleting the blob would
    // delete the row), never animation→asset, and blobs are deduped — the same bytes may
    // be referenced from another conversation. The animation RECORD went; the blob is inert.
    eq(await count("buzzy_assets", `WHERE id=${aGif}`), 1, "gif blob ");
  });
  await ok("another session's rows are untouched, and so is another person's row that names the session", async () => {
    eq(await count("buzzy_chat_messages", `WHERE session_id='s_keep'`), 1);
    eq(await count("buzzy_sessions", `WHERE id='s_other'`), 1);
    eq(await count("buzzy_chat_messages", `WHERE session_id='s_other'`), 1);
    eq(await count("buzzy_chat_messages", `WHERE session_id='s_del' AND user_id=$1`, V), 1, "stray row of the other user ");
  });

  await ok("deleting it again is not found", async () => {
    eq(await deleteSession(sql, { id: "s_del", userId: U }), null);
  });
  await ok("another person's conversation is not found and nothing of theirs is deleted", async () => {
    eq(await deleteSession(sql, { id: "s_other", userId: U }), null);
    eq(await count("buzzy_sessions", `WHERE id='s_other'`), 1);
    eq(await count("buzzy_chat_messages", `WHERE session_id='s_other'`), 1);
  });
  await ok("a conversation that does not exist is not found", async () => {
    eq(await deleteSession(sql, { id: "s_nope", userId: U }), null);
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  if (fail) process.exitCode = 1;
}

main().catch((e) => { console.error(e); process.exitCode = 1; });