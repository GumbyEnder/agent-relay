/** History list SQL on in-memory PGlite: migration 0093 backfill, agent filter, pinning, rename.
 * Run: npx tsx scripts/test-session-list.ts */
import { readFileSync } from "node:fs";
import { join } from "node:path";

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
  const { getSql, getPglite } = await import("../src/lib/db");
  const { listSessions, patchSession, pinFields } = await import("../src/lib/buzzy/sessionList");
  const { summarizeSessionNow, keepTitleLine } = await import("../src/lib/buzzy/sessions");
  const sql = await getSql();
  const U = "u_list_test", V = "u_other_test";

  const session = async (id: string, o: { user?: string; title?: string; agent?: string | null; updated?: string; first?: string | null } = {}) => {
    await sql.query(
      `INSERT INTO buzzy_sessions (id, user_id, title, agent_id, updated_at) VALUES ($1,$2,$3,$4,$5::timestamptz)`,
      [id, o.user ?? U, o.title ?? "New session", o.agent ?? null, o.updated ?? "2026-01-01T00:00:00Z"],
    );
    if (o.first) {
      await sql.query(`INSERT INTO buzzy_chat_messages (user_id, role, content, session_id) VALUES ($1,'user',$2,$3)`, [o.user ?? U, o.first, id]);
    }
  };
  const hive = async (sid: string, thread: string, from: string, to: string, answer: boolean) => {
    for (const kind of answer ? ["ask", "answer"] : ["ask"]) {
      await sql.query(
        `INSERT INTO buzzy_hive_messages (user_id, thread, kind, from_id, to_id, from_name, to_name, body, session_id)
         VALUES ($1,$2,$3,$4,$5,'a','b','x',$6)`, [U, thread, kind, from, to, sid]);
    }
  };

  await ok("migration applied: new columns exist", async () => {
    const r = await sql.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns WHERE table_name='buzzy_sessions' AND column_name IN ('title_custom','pinned_at','category')`);
    eq(r.length, 3);
  });

  // Backfill: re-run the migration's UPDATE on rows seeded now.
  await session("s_derived", { title: "Plan my trip to Rome", first: "Plan my trip to Rome. Also hotels" });
  await session("s_derived_ws", { title: "Plan my trip", first: "  Plan   my\ntrip  to Rome" });
  await session("s_derived_tab", { title: "Plan my trip to Rome", first: "\tPlan my trip to Rome" });
  await session("s_hand", { title: "Rome stuff", first: "Plan my trip to Rome. Also hotels" });
  await session("s_new", { title: "New session", first: "hello" });
  await session("s_wild", { title: "100%_off", first: "100 deals" });
  await session("s_job", { title: "Weekly report job" });
  await session("s_empty", { title: "  " });
  const migration = readFileSync(join(process.cwd(), "migrations", "0093_buzzy_session_pins_categories.sql"), "utf8");
  const from = migration.indexOf("UPDATE buzzy_sessions s");
  const backfill = migration.slice(from, migration.indexOf(";", from) + 1);
  await sql.query(`UPDATE buzzy_sessions SET title_custom = false`);
  await (await getPglite()).exec(backfill);
  const custom = async (id: string) => (await sql.query<{ title_custom: boolean }>(`SELECT title_custom FROM buzzy_sessions WHERE id=$1`, [id]))[0]!.title_custom;
  await ok("backfill: derived title stays automatic", async () => { eq(await custom("s_derived"), false); eq(await custom("s_derived_ws"), false); eq(await custom("s_derived_tab"), false); });
  await ok("backfill: hand-renamed title is custom", async () => eq(await custom("s_hand"), true));
  await ok("backfill: 'New session' and empty stay automatic", async () => { eq(await custom("s_new"), false); eq(await custom("s_empty"), false); });
  await ok("backfill: wildcard characters are not wildcards", async () => eq(await custom("s_wild"), true));
  await ok("backfill: no message + non-default title is custom", async () => eq(await custom("s_job"), true));

  // Agent filter.
  await session("a_bz_null", { updated: "2026-02-01T00:00:00Z" });
  await session("a_bz_named", { agent: "bzilla", updated: "2026-02-02T00:00:00Z" });
  await session("a_ag1", { agent: "ag_one", updated: "2026-02-03T00:00:00Z" });
  await session("a_ag2_talk_ag1", { agent: "ag_two", updated: "2026-02-04T00:00:00Z" });
  await session("a_bz_talk_ag1", { updated: "2026-02-05T00:00:00Z" });
  await session("a_ag2_unanswered", { agent: "ag_two", updated: "2026-02-06T00:00:00Z" });
  await session("a_other_user", { user: V, agent: "ag_one", updated: "2026-02-07T00:00:00Z" });
  await hive("a_ag2_talk_ag1", "th_1", "ag_two", "ag_one", true);
  await hive("a_bz_talk_ag1", "th_2", "bzilla", "ag_one", true);
  await hive("a_ag2_unanswered", "th_3", "ag_two", "ag_one", false);
  const ids = async (agent?: string, companyId?: string) =>
    (await listSessions(sql, { userId: U, agent, companyId })).map((r) => String(r.id)).filter((i) => i.startsWith("a_"));

  await ok("agent=bzilla: no-agent, bzilla-owned and bzilla-spoke sessions", async () =>
    eq((await ids("bzilla")).sort(), ["a_bz_named", "a_bz_null", "a_bz_talk_ag1"]));
  await ok("agent=ag_one: own plus answered exchanges, not unanswered or other users", async () =>
    eq((await ids("ag_one")).sort(), ["a_ag1", "a_ag2_talk_ag1", "a_bz_talk_ag1"]));
  await ok("agent=ag_two: own sessions and the exchange it asked in", async () =>
    eq((await ids("ag_two")).sort(), ["a_ag2_talk_ag1", "a_ag2_unanswered"]));
  await ok("without agent: everything of this user, newest first, unchanged", async () => {
    const all = await ids();
    eq(all.length, 6);
    eq(all[0], "a_ag2_unanswered");
  });
  await ok("agent combines with companyId", async () => {
    await sql.query(`UPDATE buzzy_sessions SET company_id='co_x' WHERE id='a_ag1'`);
    eq(await ids("ag_one", "co_x"), ["a_ag1"]);
    eq((await listSessions(sql, { userId: U, companyId: "co_x" })).length, 1);
  });

  // Pinning and ordering.
  await ok("pin: pinned first with agent, updated_at untouched, plain list order unchanged", async () => {
    const before = (await sql.query<{ updated_at: Date }>(`SELECT updated_at FROM buzzy_sessions WHERE id='a_bz_null'`))[0]!.updated_at;
    const r = await patchSession(sql, { id: "a_bz_null", userId: U, pinned: true });
    if (!r || !r.pinned_at) throw new Error("not pinned");
    eq(new Date(r.updated_at as Date).getTime(), new Date(before).getTime(), "updated_at");
    eq(r.title_custom, false, "title_custom");
    eq((await ids("bzilla"))[0], "a_bz_null");
    eq((await ids())[0], "a_ag2_unanswered");
    const f = pinFields((await listSessions(sql, { userId: U, agent: "bzilla" }))[0]!);
    eq([f.pinned, f.category, f.emoji], [true, "chat", "💬"]);
  });
  await ok("unpin clears pinned_at", async () => {
    const r = await patchSession(sql, { id: "a_bz_null", userId: U, pinned: false });
    eq(r!.pinned_at, null);
  });
  await ok("pinning a pinned conversation again, or unpinning one that is not pinned, changes nothing", async () => {
    const meta = async () => String((await sql.query<{ m: string | null }>(`SELECT meta_changed_at::text AS m FROM buzzy_sessions WHERE id='a_bz_null'`))[0]!.m);
    const pause = () => new Promise<void>((done) => { setTimeout(done, 15); });
    const before = await meta();
    await pause();
    eq((await patchSession(sql, { id: "a_bz_null", userId: U, pinned: false }))!.pinned_at, null);
    eq(await meta(), before, "unpinning a conversation that is not pinned is not a change");
    const first = await patchSession(sql, { id: "a_bz_null", userId: U, pinned: true });
    const pinnedMeta = await meta();
    if (pinnedMeta === before) throw new Error("a real pin is a change");
    await pause();
    const again = await patchSession(sql, { id: "a_bz_null", userId: U, pinned: true });
    eq(new Date(again!.pinned_at as Date).getTime(), new Date(first!.pinned_at as Date).getTime(), "the pin keeps its time");
    eq(await meta(), pinnedMeta, "pinning it again is not a change");
    eq((await patchSession(sql, { id: "a_bz_null", userId: U, pinned: false }))!.pinned_at, null);
  });
  await ok("title PATCH sets title_custom and moves updated_at", async () => {
    const ms = async () => Number((await sql.query<{ ms: number }>(`SELECT (extract(epoch FROM updated_at) * 1000)::float8 AS ms FROM buzzy_sessions WHERE id='a_ag1'`))[0]!.ms);
    const before = await ms();
    await new Promise<void>((done) => { setTimeout(done, 15); });
    const r = await patchSession(sql, { id: "a_ag1", userId: U, title: "My name" });
    eq([r!.title, r!.title_custom], ["My name", true]);
    if (!(new Date(r!.updated_at as Date).getTime() > before) || !(await ms() > before)) throw new Error("updated_at not moved");
  });
  await ok("a title PATCH with the name it already has changes nothing", async () => {
    await session("p_same_title", { user: V, title: "Trip notes", updated: "2026-03-01T00:00:00Z" });
    const r = await patchSession(sql, { id: "p_same_title", userId: V, title: "Trip notes" });
    eq([r!.title, r!.title_custom, new Date(r!.updated_at as Date).toISOString()], ["Trip notes", false, "2026-03-01T00:00:00.000Z"]);
  });
  await ok("another user's session cannot be pinned or renamed", async () => {
    eq(await patchSession(sql, { id: "a_other_user", userId: U, pinned: true }), null);
    eq(await patchSession(sql, { id: "a_other_user", userId: U, title: "x" }), null);
    eq((await sql.query(`SELECT pinned_at FROM buzzy_sessions WHERE id='a_other_user'`))[0]!.pinned_at, null);
  });

  // Owner, 26 December 2026: "why 0 videos in my beezilla history then?"
  await ok("a conversation that made a book is under Videos; one with only an open price is not", async () => {
    for (const id of ["v_book", "v_offer", "v_song"]) { await session(id); await sql.query(`UPDATE buzzy_sessions SET category = 'music' WHERE id = $1`, [id]); }
    const book = (id: string, sid: string, data: string) => sql.query(`INSERT INTO buzzy_video_books (id, user_id, session_id, data) VALUES ($1, $2, $3, $4::jsonb)`, [id, U, sid, data]);
    await book("vb_listtest1", "v_book", "{}");
    await book("vb_listtest2", "v_offer", '{"offer": {"ways": []}}');
    const kinds = Object.fromEntries((await listSessions(sql, { userId: U })).filter((r) => String(r.id).startsWith("v_")).map((r) => [String(r.id), pinFields(r).category]));
    eq([kinds.v_book, kinds.v_offer, kinds.v_song], ["video", "music", "music"]);
  });

  // The summariser (no model key here, so the fallback runs).
  await ok("summarizer: keyword category + derived title, never a custom title", async () => {
    await session("m_auto", { first: "Please schedule a meeting for tomorrow. Thanks" });
    await session("m_custom", { title: "Mine", first: "Fix the bug in my website" });
    for (const id of ["m_auto", "m_custom"]) {
      await sql.query(`INSERT INTO buzzy_chat_messages (user_id, role, content, session_id) VALUES ($1,'assistant','ok',$2)`, [U, id]);
    }
    await sql.query(`UPDATE buzzy_sessions SET title_custom = true WHERE id='m_custom'`);
    await summarizeSessionNow(sql, "m_auto", U);
    await summarizeSessionNow(sql, "m_custom", U);
    const a = (await sql.query<{ title: string; category: string }>(`SELECT title, category FROM buzzy_sessions WHERE id='m_auto'`))[0]!;
    const c = (await sql.query<{ title: string; category: string }>(`SELECT title, category FROM buzzy_sessions WHERE id='m_custom'`))[0]!;
    eq([a.title, a.category], ["Please schedule a meeting for tomorrow", "plans"]);
    eq([c.title, c.category], ["Mine", "code"]);
  });
  await ok("summarizer keeps a steady name: asks the model to keep the current title unless the topic moved", () => {
    const line = keepTitleLine("Carrot garden at home");
    if (!line.includes('"Carrot garden at home"')) throw new Error("current title missing: " + line);
    if (!/return it exactly/.test(line) || !/clearly moved to a different topic/.test(line)) throw new Error("keep rule missing: " + line);
    eq([keepTitleLine(""), keepTitleLine("New session"), keepTitleLine("   ")], ["", "", ""], "no title, nothing to keep");
    if (!keepTitleLine('Say "hi"\nnow').includes(JSON.stringify('Say "hi" now'))) throw new Error("title not quoted safely");
  });

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(1); });
