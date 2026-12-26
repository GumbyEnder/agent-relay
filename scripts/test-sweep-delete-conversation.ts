// npx tsx scripts/test-sweep-delete-conversation.ts
// Deleting one conversation, on the real schema: every table is filled, the conversation goes, and
// then the schema itself is read, so a table added later that names a conversation can't be forgotten.
// The person's other conversation, another person's and what the question says stays are untouched.
// Also both races: deleted while a reply is on its way, and a page still open on it afterwards.
import assert from "node:assert/strict";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_DEFAULT_PLAN = "pro";
process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:48791/v1";
process.env.BZ_CHAT_KEY = "local-test";
process.env.BZ_CHAT_MODEL = "answers";
process.env.BZ_EXTRACT_MODEL = "answers";
process.env.BZ_SUMMARY_MODEL = "answers";

/** Runs just before the model's answer comes back. */
let meanwhile: (() => Promise<void>) | null = null;
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.pathname === "/v1/models") return Response.json({ data: [{ id: "answers", context_length: 32000 }] });
  const body = JSON.parse(String(init?.body)) as { stream?: boolean };
  const act = meanwhile; meanwhile = null;
  if (act) await act();
  if (body.stream) {
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "Fine." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      { headers: { "content-type": "text/event-stream" } });
  }
  return Response.json({ model: "answers", choices: [{ message: { role: "assistant", content: "Fine." }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } });
}) as typeof fetch;

let pass = 0, fail = 0;
const ok = async (name: string, fn: () => Promise<void>) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).stack?.split("\n").slice(0, 14).join(" | ")}`); }
};

const { getSql, getPglite } = await import("../src/lib/db");
try {
  const sql = await getSql();
  const gone = await import("../src/lib/buzzy/deleteConversation");
  const conversations = new H3().all("/**", (await import("../src/lib/buzzy/conversations.nitro")).default);
  const chat = new H3().all("/**", (await import("../src/lib/buzzy/chat.nitro")).default);

  const person = async (id: string) => {
    await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
      VALUES (${id}, 'Delete test', ${`${id}@example.test`}, true, now(), now())`;
    await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
      VALUES (${`${id}-auth`}, ${`${id}-token`}, ${id}, now() + interval '1 day', now(), now())`;
  };
  const call = async (who: string | null, method: string, path: string, body?: unknown) => {
    const res = await (path.startsWith("/api/buzzy/conversations/") ? conversations : chat).fetch(new Request(`http://127.0.0.1:48792${path}`, {
      method, headers: { "content-type": "application/json", ...(who ? { authorization: `Bearer ${who}-token` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    return { status: res.status, body: await res.json() as Record<string, any> };
  };
  const count = async (table: string, where: string, params: unknown[]) =>
    Number((await sql.query<{ n: number | string }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, params))[0]!.n);

  const ME = "del-me", THEM = "del-them";
  await person(ME);
  await person(THEM);

  /** A conversation with something in every place one can leave something. `project`: it has one. */
  let serial = 0;
  const fill = async (user: string, id: string, other: string, project: string | null) => {
    const k = `${id}-${++serial}`, listing = listingOf(serial);
    const q = (text: string, params: unknown[]) => sql.query<{ id: any }>(text, params);
    const cards = JSON.stringify({ v: 2, cards: [{ id: "c1", title: "private card" }], links: [], view: { x: 0, y: 0, z: 1 } });
    if (project) await q("INSERT INTO buzzy_jobs (id, user_id, title, status, data) VALUES ($1, $2, 'The kitchen', 'In progress', '{}')", [project, user]);
    await q("INSERT INTO buzzy_sessions (id, user_id, job_id, title, summary) VALUES ($1, $2, $3, 'Private title', 'private line')", [id, user, project]);
    for (const role of ["user", "assistant"]) await q("INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES ($1, $2, $3, 'private words')", [user, id, role]);
    await q("INSERT INTO buzzy_whiteboards (user_id, session_id, state, card_count) VALUES ($1, $2, $3::jsonb, 1)", [user, id, cards]);
    await q("INSERT INTO buzzy_whiteboard_versions (user_id, session_id, rev, state, titles) VALUES ($1, $2, 1, $3::jsonb, 'private card')", [user, id, cards]);
    await q("INSERT INTO buzzy_user_memory (user_id, job_id, key, value) VALUES ($1, $2, 'budget', 'private fact')", [user, id]);
    if (project) await q("INSERT INTO buzzy_user_memory (user_id, job_id, key, value) VALUES ($1, $2, 'budget', 'the project''s fact')", [user, project]);
    await q("INSERT INTO buzzy_brain_places (user_id, item, path) VALUES ($1, 'chat:' || $2::text, 'knowledge/home'), ($1, 'fact:' || $2::text || ':budget', 'knowledge/home')", [user, id]);
    await q("INSERT INTO buzzy_brain_touches (user_id, path, agent_id, session_id) VALUES ($1, 'knowledge/home', 'bzilla', $2)", [user, id]);
    await q("INSERT INTO buzzy_hive_messages (user_id, thread, kind, from_id, to_id, from_name, to_name, body, session_id) VALUES ($1, $2, 'ask', 'bzilla', 'bzilla', 'a', 'b', 'private question', $3)", [user, k, id]);
    await q("INSERT INTO buzzy_turn_log (user_id, session_id) VALUES ($1, $2)", [user, id]);
    const file = (await q("INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, bytes, body, session_id) VALUES ($1, $2, 'cat.png', 'cat.png', 3, decode('010203','hex'), $3) RETURNING id", [user, `sha-${serial}`, id]))[0]!.id;
    await q("INSERT INTO buzzy_chat_pictures (user_id, session_id, asset_id) VALUES ($1, $2, $3)", [user, id, file]);
    await q("INSERT INTO buzzy_animations (user_id, session_id, gif_asset_id) VALUES ($1, $2, $3)", [user, id, file]);
    await q("INSERT INTO buzzy_papers (id, user_id, company_id, job_id, session_id, body) VALUES ($1, $2, 'co', $3, $4, 'private paper')", [`pp_${k}`, user, project, id]);
    await q("INSERT INTO buzzy_paper_facts (id, paper_id, user_id, company_id, job_id, fact_key, label, value) VALUES ($1, $2, $3, 'co', $4, 'k', 'l', 'private')", [`pf_${k}`, `pp_${k}`, user, project]);
    await q("INSERT INTO buzzy_page_shares (id, user_id, board_id, token, title, snapshot, bytes) VALUES ($1, $2, $3, $4, 'Private title', '{\"v\":1,\"cards\":[],\"messages\":[]}', 9)", [`pgs_${k}`, user, id, tokenOf(k)]);
    await q("INSERT INTO buzzy_store_listings (id, user_id, board_id, area_id, snapshot, bytes) VALUES ($1, $2, $3, 'c1', '{\"v\":1,\"title\":\"Private title\",\"nodes\":[]}', 9)", [listing, user, id]);
    await q("INSERT INTO buzzy_board_builds (id, user_id, board_id, source_user_id, source_board_id, source_title, source_state) VALUES ($1, $2, $3, $4, $5, 'src', '{}')", [`bb_${k}`, user, id, other, `src-${k}`]);
    await q("INSERT INTO buzzy_board_builds (id, user_id, board_id, source_user_id, source_board_id, source_title, source_state) VALUES ($1, $2, $3, $4, $5, 'Private title', '{\"cards\":[{\"id\":\"private\"}]}')", [`bbs_${k}`, other, `copy-${k}`, user, id]);
    await q("INSERT INTO buzzy_board_changes (id, build_id, from_user_id, from_board_id, to_user_id, to_board_id, changes) VALUES ($1, $1, $2, $3, $4, 'x', '{}'), ($5, $5, $4, 'y', $2, $3, '{}')", [`bcf_${k}`, user, id, other, `bct_${k}`]);
    await q("INSERT INTO buzzy_video_books (id, user_id, session_id, title, status, data) VALUES ($1, $2, $3, 'The fox', 'stopped', '{}')", [`vb_${k}`, user, id]);
    await q("INSERT INTO buzzy_sync_offers (id, user_id, items) VALUES ($1, $2, $3::jsonb)", [`off_${k}`, user, JSON.stringify({ scope: { sessionId: "elsewhere", everything: true }, manifest: { units: [{ kind: "file", id: "9" }, { kind: "conversation", id }], rows: ["private words"] } })]);
    for (const [kind, key] of [["conversation", [id]], ["board", [id]], ["chat_picture", [id, String(file)]], ["brain_place", [`chat:${id}`]], ["brain_place", [`fact:${id}:budget`]]] as const) {
      await q("INSERT INTO buzzy_sync_map (user_id, kind, local_key, cloud_key, origin, state, cloud_row) VALUES ($1, $2, $3, $3, 'cloud', 'both_changed', '{\"title\":\"private\"}')", [user, kind, JSON.stringify(key)]);
    }
    await q("INSERT INTO buzzy_board_sharing (user_id, session_id, world_at, handle) VALUES ($1, $2, now(), $3)", [user, id, `oh_${k}`]);
    await q("INSERT INTO buzzy_companies (id, user_id, name) VALUES ($1, $2, 'Bakery') ON CONFLICT DO NOTHING", [`co_${user}`, user]);
    await q("INSERT INTO buzzy_board_companies (user_id, session_id, company_id) VALUES ($1, $2, $3)", [user, id, `co_${user}`]);
    // The note about a private conversation has its id in its own name too (privacyNotes.ts).
    await q("INSERT INTO buzzy_privacy_notes (user_id, note, session_id, gone_at) VALUES ($1, 'private:' || $2::text, $2, now()), ($1, 'shared-world', $2, now())", [user, id]);
    // "Shall I do it every week by myself?", with a request of theirs word for word (efficiency.ts).
    await q("INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES ($1, $2, 'user', $3)", [user, id, ` Write the private list of ${id}\n`]);
    for (const status of ["waiting", "declined"]) {
      await q("INSERT INTO buzzy_approvals (id, user_id, category, risk, title, why, does, data, status) VALUES ($1, $2, 'set_up', 3, 'Shall I?', $3, 'efficiency.schedule', $4::jsonb, $5)",
        [`ask_${k}_${status}`, user, `In your words: Write the private list of ${id}`, JSON.stringify({ name: "Weekly list", prompt: `Write the private list of ${id}`, cadence: "weekly" }), status]);
    }
    await q("INSERT INTO buzzy_turns (turn_id, user_id, session_id) VALUES ($1, $2, $3)", [`t_${k}`, user, id]);
    await q("INSERT INTO buzzy_tool_calls (user_id, session_id, tool) VALUES ($1, $2, 'web_search')", [user, id]);
    await q("INSERT INTO buzzy_voice_metrics (user_id, session_id) VALUES ($1, $2)", [user, id]);
    await q("INSERT INTO bz_usage_ledger (user_id, turn_id, session_id, status) VALUES ($1, $2, $3, 'ok')", [user, `t_${k}`, id]);
    return { k, file: Number(file), listing };
  };
  const listingOf = (n: number) => "slst_" + String(n).padStart(16, "0");
  const tokenOf = (k: string) => "ps_" + Buffer.from(k.padEnd(33, "x").slice(-33)).toString("base64url").slice(0, 43).padEnd(43, "A");

  /** Every row of a person, table by table, as text: what "untouched" is compared with. */
  const columns = await sql.query<{ table_name: string; column_name: string }>(
    `SELECT c.table_name, c.column_name FROM information_schema.columns c
     JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
     WHERE c.table_schema = 'public' ORDER BY 1, 2`, []);
  const tables = [...new Set(columns.map((c) => c.table_name))];
  const everythingOf = async (id: string) => {
    const out: Record<string, string[]> = {};
    for (const t of tables.filter((x) => /^(buzzy|bz)_/.test(x))) {
      const rows = await sql.query<{ row: string }>(`SELECT row_to_json(t)::text AS row FROM ${t} t WHERE position($1 in row_to_json(t)::text) > 0 ORDER BY 1`, [id]);
      if (rows.length) out[t] = rows.map((r) => r.row);
    }
    return out;
  };

  const A = "sess_aaaaaaaaaaaaaaaaaaaa", B = "sess_bbbbbbbbbbbbbbbbbbbb", C = "sess_cccccccccccccccccccc", P = "sess_pppppppppppppppppppp";
  const a = await fill(ME, A, THEM, null);
  await fill(ME, B, THEM, null);
  await fill(THEM, C, ME, null);
  const p = await fill(ME, P, THEM, "job_kitchen");
  await sql`INSERT INTO buzzy_user_memory (user_id, job_id, key, value) VALUES (${ME}, NULL, 'remember:tea', 'likes tea')`;
  // Asked in both A and B: the question about it stays while B is there.
  const SAME = "Write the weekly newsletter";
  for (const id of [A, B]) await sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${ME}, ${id}, 'user', ${SAME})`;
  await sql`INSERT INTO buzzy_approvals (id, user_id, category, risk, title, does, data) VALUES ('ask_both', ${ME}, 'set_up', 3, 'Shall I?', 'efficiency.schedule', ${JSON.stringify({ prompt: SAME })}::jsonb)`;
  // What it is after on the Hive, and a skill: neither says where the idea came from.
  await sql`INSERT INTO buzzy_advocate_goals (id, user_id, side, title, body) VALUES ('go_1', ${ME}, 'need', 'A better way to make flyers', 'With fewer rounds')`;
  await sql`INSERT INTO buzzy_skills (id, user_id, title, body, source) VALUES ('sk_1', ${ME}, 'Flyers', 'Start with the date.', 'yours')`;
  // An id is not a pattern: one that only looks alike (a _ matches anything in LIKE) stays.
  await sql`INSERT INTO buzzy_brain_places (user_id, item, path) VALUES (${ME}, ${"fact:" + A.replace("_", "x") + ":budget"}, 'knowledge/home')`;

  await ok("the question tells what goes and what stays, with counts, and deletes nothing", async () => {
    const before = await everythingOf(A);
    const r = await call(ME, "GET", `/api/buzzy/conversations/${A}/deleting`);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.title, "Private title");
    assert.deepEqual(r.body.goes, [
      "The conversation and its 4 messages", "Its Idea Board, with the board's earlier versions", "1 thing BeeZilla remembered from it",
      "What your agents asked each other in it", "1 paper read in it, with what was taken from it",
      "The video book “The fox”: the story and the player, even if it is still being made",
      "Its public page: the link stops working", "1 listing in the Orchestration Store", "Sharing its board with a company, your business or everyone", "2 questions BeeZilla asked you with your words from it", "2 changes sent to its board or from it",
    ]);
    assert.deepEqual(r.body.stays, [
      "1 file made or added in it, in your Library", "What BeeZilla remembers about you for every conversation",
      "Recipes, agents and scheduled work you set up in it",
      "What BeeZilla looks for or offers on the Hive for you, and your skills: none of it says which conversation it came from. You can stop or remove each on the Hive page",
      "1 copy other people built from its board",
      "Encrypted backups, until they age out", "Usage numbers, which hold none of your words",
    ]);
    assert.deepEqual(await everythingOf(A), before);
  });
  await ok("with a project, the question names it and its paper is not counted as going", async () => {
    const says = (await gone.whatDeletingDoes(sql, ME, P))!;
    assert.ok(says.stays.includes("The project “The kitchen”, with its documents and what BeeZilla remembers for the work"), says.stays.join(" / "));
    assert.ok(!says.goes.some((g) => /paper/.test(g)), says.goes.join(" / "));
  });
  await ok("in the app it tells of the copies on the website and in the folder", async () => {
    const says = (await gone.whatDeletingDoes(sql, ME, A, true))!;
    assert.ok(says.stays.some((s) => /BeeZilla account on the website/.test(s)) && says.stays.some((s) => /BeeZilla folder on this computer/.test(s)));
    assert.ok(!says.stays.some((s) => /backups/.test(s)));
  });

  await ok("without a yes, signed out, or by somebody else, nothing goes", async () => {
    const before = await everythingOf(A);
    const at = `/api/buzzy/conversations/${A}`;
    assert.equal((await call(ME, "DELETE", at)).status, 409);
    assert.equal((await call(ME, "DELETE", at, { confirm: "true" })).body.code, "confirm_needed");
    assert.equal((await call(null, "DELETE", at, { confirm: true })).status, 401);
    assert.equal((await call(THEM, "DELETE", at, { confirm: true })).status, 404);
    assert.equal((await call(THEM, "GET", `${at}/deleting`)).status, 404);
    assert.equal((await call(ME, "DELETE", "/api/buzzy/conversations/talk", { confirm: true })).status, 404);
    assert.deepEqual(await everythingOf(A), before);
  });

  await ok("all or nothing: a step that fails puts everything back", async () => {
    const before = await everythingOf(A);
    const broken = { ...sql, transaction: undefined } as never;
    await assert.rejects(gone.deleteConversation(broken, ME, A));
    const last = gone.GOES.buzzy_sessions!;
    gone.GOES.buzzy_sessions = "DELETE FROM no_such_table WHERE user_id = $1 AND id = $2::text";
    try { await assert.rejects(gone.deleteConversation(sql, ME, A)); } finally { gone.GOES.buzzy_sessions = last; }
    assert.deepEqual(await everythingOf(A), before);
  });

  const others = { B: await everythingOf(B), C: await everythingOf(C), P: await everythingOf(P) };
  await ok("after the yes it goes, and the other conversations are exactly as they were", async () => {
    const r = await call(ME, "DELETE", `/api/buzzy/conversations/${A}`, { confirm: true });
    assert.deepEqual([r.status, r.body], [200, { ok: true, deleted: A }]);
    assert.deepEqual({ B: await everythingOf(B), C: await everythingOf(C), P: await everythingOf(P) }, others);
    assert.equal((await call(ME, "DELETE", `/api/buzzy/conversations/${A}`, { confirm: true })).status, 404);
    const list = await call(ME, "GET", "/api/buzzy/sessions");
    assert.deepEqual(list.body.sessions.map((s: { id: string }) => s.id).sort(), [B, P]);
  });

  // The schema decides, not this file: any column that names a conversation or its board.
  const naming = columns.filter((c) => /^(buzzy|bz)_/.test(c.table_name) && /^(session_id|board_id|\w+_board_id)$/.test(c.column_name));
  await ok("every column that names a conversation is empty of it, or on the list of what may keep it", async () => {
    assert.ok(naming.length >= 20, `only ${naming.length} such columns found`);
    for (const { table_name: t, column_name: col } of naming) {
      const note = gone.STAYS_NOTE[`${t}.${col}`];
      assert.ok(note || gone.GOES[t], `${t}.${col} names a conversation: say in deleteConversation.ts what deleting one does to it`);
      const left = await count(t, `${col} = $1`, [A]);
      if (note) assert.equal(left, 1, `${t}.${col} was meant to stay (${note}); fill it in this test`);
      else assert.equal(left, 0, `${t}.${col} still names the deleted conversation`);
      // The other conversation of the same person shows that this table was filled at all.
      assert.ok((await count(t, `${col} = $1`, [B])) > 0, `${t}.${col}: this test puts nothing in it`);
    }
    for (const key of Object.keys(gone.STAYS_NOTE)) assert.ok(naming.some((c) => `${c.table_name}.${c.column_name}` === key), `${key} is on the list but not in the schema`);
  });
  await ok("nothing of its words is left anywhere, under any column", async () => {
    const left = await everythingOf(A);
    assert.deepEqual(Object.keys(left).sort(), ["buzzy_board_builds", "buzzy_page_shares", "buzzy_store_listings", "buzzy_sync_map", "buzzy_tool_calls", "buzzy_turns", "buzzy_voice_metrics", "bz_usage_ledger"]);
    assert.ok(!/private|cat\.png/i.test(JSON.stringify(left)), JSON.stringify(left));
    assert.equal(left.buzzy_sync_map!.length, 5, "the pairs stay, so it does not come down again");
    assert.ok(left.buzzy_sync_map!.every((r) => JSON.parse(r).state === "same"), "and none of them asks to pick a version");
  });
  await ok("what was said to stay is there: the file, the memory for every conversation, the look-alike", async () => {
    const file = (await sql<{ session_id: string | null; bytes: number }>`SELECT session_id, bytes FROM buzzy_assets WHERE id = ${a.file} AND user_id = ${ME}`)[0];
    assert.deepEqual([file?.session_id, Number(file?.bytes)], [null, 3]);
    assert.equal(await count("buzzy_animations", "gif_asset_id = $1 AND session_id IS NULL", [a.file]), 1);
    assert.equal(await count("buzzy_user_memory", "user_id = $1 AND job_id IS NULL", [ME]), 1);
    assert.equal(await count("buzzy_brain_places", "user_id = $1 AND item = $2", [ME, "fact:" + A.replace("_", "x") + ":budget"]), 1);
  });
  await ok("what BeeZilla is after on the Hive and the skills stay, and so does a question that another conversation has the words of", async () => {
    assert.equal(await count("buzzy_advocate_goals", "id = 'go_1'", []), 1);
    assert.equal(await count("buzzy_skills", "id = 'sk_1'", []), 1);
    assert.equal(await count("buzzy_approvals", "id = 'ask_both'", []), 1);
    assert.equal(await count("buzzy_approvals", "user_id = $1 AND position($2 in data::text) > 0", [ME, B]), 2, "B's own are untouched");
  });
  await ok("the public link answers that the page is gone", async () => {
    await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${ME}, 'open')`;
    const { readPublicPage } = await import("../src/lib/buzzy/pageShare");
    assert.equal((await readPublicPage(sql, tokenOf(a.k))).status, 410);
    await sql`DELETE FROM buzzy_privacy_mode WHERE user_id = ${ME}`;
  });
  await ok("what it listed in the store is off and emptied; the other conversation's is still there", async () => {
    const { storeListingsRoute } = await import("../src/lib/buzzy/storeListings");
    const get = (rest: string) => storeListingsRoute(sql, THEM, "GET", rest, new URLSearchParams(), undefined);
    assert.equal((await get(a.listing)).status, 410);
    const live = ((await get("")).body.listings as Array<{ id: string; boardId: string }>).map((l) => l.boardId);
    assert.deepEqual([live.includes(A), live.includes(B)], [false, true]);
  });
  await ok("the conversation of a project goes; the project, its paper and what is remembered for it stay", async () => {
    assert.equal(await gone.deleteConversation(sql, ME, P), true);
    assert.equal(await count("buzzy_jobs", "id = 'job_kitchen' AND user_id = $1", [ME]), 1);
    assert.equal(await count("buzzy_user_memory", "job_id = 'job_kitchen' AND user_id = $1", [ME]), 1);
    assert.equal(await count("buzzy_papers", "id = $1 AND session_id IS NULL AND job_id = 'job_kitchen'", [`pp_${p.k}`]), 1);
    assert.equal(await count("buzzy_paper_facts", "paper_id = $1", [`pp_${p.k}`]), 1);
    assert.equal(await count("buzzy_user_memory", "job_id = $1", [P]), 0);
  });

  // ── The two races ───────────────────────────────────────────────────────
  const say = (id: string) => call(ME, "POST", "/api/buzzy/chat", { sessionId: id, message: "Plan a trip to Paris for me and my sister in May" });
  const rowsOf = async (id: string) => {
    const out: string[] = [];
    for (const { table_name: t, column_name: col } of naming) if (!gone.STAYS_NOTE[`${t}.${col}`] && (await count(t, `${col} = $1`, [id]))) out.push(t);
    if (await count("buzzy_user_memory", "job_id = $1", [id])) out.push("buzzy_user_memory");
    if (await count("buzzy_sessions", "id = $1", [id])) out.push("buzzy_sessions");
    return out;
  };
  await ok("deleted while the reply is on its way: the reply arrives, and nothing it wrote is kept", async () => {
    const D = "sess_dddddddddddddddddddd";
    await sql`INSERT INTO buzzy_sessions (id, user_id) VALUES (${D}, ${ME})`;
    let deleted = false;
    meanwhile = async () => { deleted = await gone.deleteConversation(sql, ME, D); };
    const r = await say(D);
    assert.ok(deleted, "it was deleted before the model answered");
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(await rowsOf(D), []);
  });
  await ok("a page still open on a deleted conversation goes on in a new, empty one under its id", async () => {
    const r = await say(A);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(await count("buzzy_sessions", "id = $1 AND user_id = $2", [A, ME]), 1);
    assert.equal(await count("buzzy_chat_messages", "session_id = $1", [A]), 2);
    assert.equal(await count("buzzy_board_sharing", "session_id = $1", [A]), 0, "and it isn't shared again by itself");
    assert.ok((await call(ME, "GET", "/api/buzzy/sessions")).body.sessions.some((s: { id: string }) => s.id === A), "and History lists it");
  });
  await ok("a turn never takes anything away by itself: not another person's id, not an id that was never here", async () => {
    const theirs = await everythingOf(C);
    await say(C);
    const kept = await sql<{ n: number | string }>`SELECT count(*) AS n FROM buzzy_chat_messages WHERE session_id = ${C} AND user_id = ${ME}`;
    assert.equal(Number(kept[0]!.n), 2);
    assert.equal(await count("buzzy_sessions", "id = $1 AND user_id = $2", [C, THEM]), 1);
    const now = await everythingOf(C);
    for (const [t, rows] of Object.entries(theirs)) for (const row of rows) assert.ok(now[t]?.includes(row), `${t}: a row of theirs changed`);
    await say("odd-id");
    assert.equal(await count("buzzy_chat_messages", "session_id = 'odd-id' AND user_id = $1", [ME]), 2);
  });
  await ok("a video book being made stops when its conversation is deleted, and does not bring the board back", async () => {
    const E = "sess_eeeeeeeeeeeeeeeeeeee", id = "vb_deleted1";
    const books = await import("../src/lib/buzzy/videoBookJob");
    const data = {
      v: 1,
      brief: { idea: "A quiet harbour", title: "The harbour", subtitle: "", audience: "everyone", purpose: "", minutes: 1, format: "audiobook", language: "English", source: { kind: "original", name: "" } },
      pillars: { brand: "", palette: [], look: "", feel: "", emotion: "", writing: "", music: "", era: "", rules: [] },
      cast: [], questions: [], researched: true, deepResearched: true,
      scenes: [{ n: 1, title: "Morning", summary: "Boats go out.", state: "done", beats: [], shots: [], cast: [], seconds: 10 }],
      research: { notes: ["n"], sources: [], searches: 1 },
      spend: { pictures: 0, looks: 0, voiceSeconds: 0, musicSeconds: 0, clipSeconds: 0, searches: 0, planningCalls: 0 },
      written: {}, log: [], inbox: [{ at: new Date().toISOString(), words: "Make the harbour sound calm" }],
    };
    await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${E}, ${ME}, 'Harbour')`;
    await sql`INSERT INTO buzzy_video_books (id, user_id, session_id, title, status, stage, budget_cents, data)
      VALUES (${id}, ${ME}, ${E}, 'The harbour', 'running', 'plan', 1000, ${JSON.stringify(data)}::jsonb)`;
    await books.drawBoard(sql, (await books.getBook(sql, id))!);
    assert.equal(await count("buzzy_whiteboards", "session_id = $1", [E]), 1, "it draws on the board while it is there");
    let deleted = false;
    meanwhile = async () => { deleted = await gone.deleteConversation(sql, ME, E); };
    books.kick(id);
    await books.settled(id);
    assert.ok(deleted, "it was deleted during a step");
    assert.deepEqual(await rowsOf(E), []);
  });
  await new Promise((r) => setTimeout(r, 300)); // summaries still on their way
} finally {
  await (await getPglite()).close();
}
console.log(`delete a conversation: ${pass} passed, ${fail} failed`);
if (fail) process.exitCode = 1;
