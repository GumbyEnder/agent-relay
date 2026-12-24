// npx tsx scripts/test-sweep-delete-conversation-blind.ts
// Deleting one conversation, without knowing the tables. A conversation is had through the real API:
// it writes, remembers, schedules, draws, makes music, reads a paper, shares its board, looks for
// a skill. Every message holds a made-up word. Then it is deleted, and every column of every table is
// searched for that word and for the conversation's id. What is still found has to be on the short
// list below, with the reason the person was given before they said yes.
import assert from "node:assert/strict";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
Object.assign(process.env, {
  VITE_AUTH_ENABLED: "true", BZ_DEFAULT_PLAN: "pro", BZ_CHAT_BASE_URL: "https://house.stand-in.test/v1", BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "answers",
  BZ_EXTRACT_MODEL: "reads-aside", BZ_SUMMARY_MODEL: "labels", BZ_IMAGE_MODEL: "paints", BZ_ELEVEN_KEY: "k", BZ_FEEDBACK_PEPPER: "pepper", BZ_KEY_SEAL_SECRET: "a-seal-secret-for-tests",
  BZ_HIVE_BANK_AT_ONCE: "1", // passes needn't rest first
});
const WORD = "quillfeather"; // in nobody's vocabulary but this conversation's
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const { getSql, getPglite } = await import("../src/lib/db");
const handlers = {
  chat: (await import("../src/lib/buzzy/chat.nitro")).default, conversations: (await import("../src/lib/buzzy/conversations.nitro")).default,
  shares: (await import("../src/lib/buzzy/boardSharing.nitro")).default, pages: (await import("../src/lib/buzzy/pageShare.nitro")).default,
  hive: (await import("../src/lib/buzzy/hivePerson.nitro")).default, notes: (await import("../src/lib/buzzy/privacyNotes.nitro")).default,
  approvals: (await import("../src/lib/buzzy/approvals.nitro")).default,
};
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  if (url.hostname === "api.elevenlabs.io") return new Response("a track", { headers: { "content-type": "audio/mpeg" } });
  if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "answers", context_length: 32000 }] });
  const body = String(init?.body ?? "");
  // Every model says the word back, as a real one would: titles, search words, facts and answers.
  const said = body.includes('"model":"reads-aside"') ? JSON.stringify({ topic: `the ${WORD} harbour`, end_goal: `a ${WORD} party`, who_involved: WORD })
    : body.includes('"model":"labels"') ? JSON.stringify({ title: `${WORD} party`, summary: `Planning the ${WORD} party`, category: "chat", tags: [WORD, "party"] }) : `The ${WORD} party is on Friday.`;
  const message = body.includes('"model":"paints"') ? { role: "assistant", content: "", images: [{ image_url: { url: "data:image/png;base64," + PNG } }] } : { role: "assistant", content: said };
  if (body.includes('"stream":true')) return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: said }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  return Response.json({ model: "answers", choices: [{ message, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
}) as typeof fetch;

/** "table.column": why the word or the id may still be there, as the question before the yes says it. */
const MAY_STAY: Record<string, string> = {
  "buzzy_asset_tags.description": "the search words of a file made in it: files stay in the Library",
  "buzzy_asset_tags.tags": "the same",
  "buzzy_assets.job_id": "the same: which project a file belongs to",
  "buzzy_documents.title": "a project the conversation started stays, with its documents",
  "buzzy_document_versions.content": "the same",
  "buzzy_document_versions.brief_revision": "the same",
  "buzzy_jobs.title": "the same",
  "buzzy_jobs.data": "the same",
  "buzzy_jobs.id": "the same: a picture or a tune makes a project under the conversation's id",
  "buzzy_music_edits.instruction": "the same: what was asked of a tune",
  "buzzy_music_edits.job_id": "the same",
  "buzzy_user_memory.key": "what BeeZilla remembers for every conversation, because it was told to",
  "buzzy_user_memory.value": "the same",
  "buzzy_page_shares.board_id": "a page that was turned off, and emptied",
  "buzzy_turns.session_id": "usage numbers",
  "buzzy_voice_metrics.session_id": "usage numbers",
  "bz_usage_ledger.session_id": "usage numbers",
  "buzzy_advocate_goals.title": "what they asked BeeZilla to look for on the Hive: it says no conversation, and stays until they stop it",
  "buzzy_advocate_goals.body": "the same",
  "buzzy_advocate_log.says": "the same: what BeeZilla did about it",
  "buzzy_approvals.title": "the same: \"May I look for this?\", in the words they typed on the Hive page, taken back when they stop it",
  "buzzy_approvals.leaves": "the same",
  "hive_cards.title": "the same: the card they said yes to, up until they stop it",
  "hive_cards.body": "the same",
  "buzzy_feedback.body": "feedback they sent to the people who make BeeZilla",
};
/** …and what is left once they also delete those projects and files. */
const MAY_STAY_THEN = [...Object.keys(MAY_STAY).filter((x) => /^buzzy_(?:advocate_goals|advocate_log|approvals)\.|^hive_cards\./.test(x)), "buzzy_feedback.body", "buzzy_job_events.job_id", "buzzy_page_shares.board_id", "buzzy_turns.session_id", "buzzy_user_memory.key", "buzzy_user_memory.value", "buzzy_voice_metrics.session_id", "bz_usage_ledger.session_id"];
let pass = 0, fail = 0;
const ok = async (name: string, fn: () => void | Promise<void>) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).stack?.split("\n").slice(0, 40).join("\n       ")}`); }
};
try {
  const sql = await getSql();
  const ME = "blind-me", ID = "sess_blindaaaaaaaaaaaaaaa";
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${ME}, 'Me', 'blind@example.test', true, now(), now())`;
  await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt") VALUES ('blind-auth', 'blind-token', ${ME}, now() + interval '1 day', now(), now())`;
  await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${ME}, 'advocate')`;
  const call = async (to: keyof typeof handlers, method: string, path: string, body?: unknown) => {
    const res = await new H3().all("/**", handlers[to]).fetch(new Request(`https://beezilla.test${path}`, {
      method, headers: { "content-type": "application/json", authorization: "Bearer blind-token" }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    const text = await res.text();
    let json: Record<string, any> = {};
    try { json = JSON.parse(text); } catch { /* a file */ }
    return { status: res.status, text, json };
  };
  const say = async (message: string, more: Record<string, unknown> = {}) => {
    const r = await call("chat", "POST", "/api/buzzy/chat", { message, sessionId: ID, ...more });
    if (process.env.SHOW) console.log("RESULT", r.status, message, "→", r.text.slice(0, 260));
    return r;
  };
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${ID}, ${ME}, 'New session')`;
  const log = async (what: string, r: Promise<{ status: number; text: string }>) => { const x = await r; if (process.env.SHOW) console.log("RESULT", x.status, what, x.text.slice(0, 200)); return x; };

  await say(`Help me plan the ${WORD} harbour party`);
  await say(`Remember that the ${WORD} party needs forty chairs`);
  await say(`Write me a one page letter to the ${WORD} neighbours about the party`, { execute: true });
  await say(`Draw me a picture of the ${WORD} boat`);
  await say(`Make a 10 second instrumental tune for the ${WORD} party`);
  await say(`Remind me every Monday to call the ${WORD} harbour master`);
  await say(`Would I rather have the ${WORD} party on Friday or Saturday?`);
  const board = { v: 2, cards: [{ id: "c1", kind: "note", title: `${WORD} list`, body: `${WORD} chairs`, x: 0, y: 0 }], links: [], view: { x: 0, y: 0, z: 1 } };
  await log("board", call("chat", "PUT", `/api/buzzy/whiteboards/${ID}`, { state: board, baseRev: 0 }));
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ('blind-mate', 'Mate', 'mate@example.test', true, now(), now())`;
  await sql`INSERT INTO buzzy_team_members (id, owner_user_id, member_user_id, email, role, status) VALUES ('tm_blind0000', ${ME}, 'blind-mate', 'mate@example.test', 'member', 'active')`;
  await log("share", call("shares", "PUT", `/api/buzzy/board-sharing/${ID}`, { business: true, world: true, confirm: true }));
  await log("page", call("pages", "POST", "/api/buzzy/page-shares", { board: ID, confirm: true }));
  await log("need", call("hive", "POST", "/api/buzzy/hive/goals", { side: "need", words: `A quicker way to draw a logo for the ${WORD} party` }));
  await log("note", call("notes", "POST", `/api/buzzy/privacy-notes/${(await call("notes", "GET", `/api/buzzy/privacy-notes?session=${ID}`)).json.notes?.find((n: { id: string }) => /world|link/.test(n.id))?.id}/gone`, { session: ID }));
  await log("feedback", call("chat", "POST", "/api/buzzy/feedback", { body: `The ${WORD} board is slow`, sessionId: ID, page: "/buzzy/talk" }));
  await new Promise((r) => setTimeout(r, 400)); // labels and search words are written after the answer
  // "May I look for this on the Hive?" They say yes, and the next round puts it up.
  const [ask] = await sql<{ id: string }>`SELECT id FROM buzzy_approvals WHERE user_id = ${ME} AND does = 'advocate.go'`;
  await log("yes", call("approvals", "POST", `/api/buzzy/approvals/${ask?.id}`, { answer: "once" }));
  await (await import("../src/lib/buzzy/advocate")).advocateRound(sql, ME); // the worker is not on in a test

  const columns = await sql.query<{ t: string; c: string }>(`SELECT c.table_name AS t, c.column_name AS c FROM information_schema.columns c
    JOIN information_schema.tables x ON x.table_schema = c.table_schema AND x.table_name = c.table_name AND x.table_type = 'BASE TABLE' WHERE c.table_schema = 'public' ORDER BY 1, 2`, []);
  const find = async (needle: string) => {
    const out: string[] = [];
    for (const { t, c } of columns) {
      const n = Number((await sql.query<{ n: number }>(`SELECT count(*) AS n FROM "${t}" WHERE position($1 in lower("${c}"::text)) > 0`, [needle]))[0]!.n);
      if (n) out.push(`${t}.${c}`);
    }
    return out;
  };
  const before = { word: await find(WORD), id: await find(ID) };
  if (process.env.SHOW) console.log("RESULT before", before);
  const question = await call("conversations", "GET", `/api/buzzy/conversations/${ID}/deleting`);
  if (process.env.SHOW) console.log("RESULT", question.text);
  const r = await call("conversations", "DELETE", `/api/buzzy/conversations/${ID}`, { confirm: true });
  const after = { word: await find(WORD), id: await find(ID) };
  if (process.env.SHOW) console.log("RESULT after", after);
  const known = (found: string[], list: string[]) => found.filter((x) => !list.includes(x));
  await ok("the conversation had left its word in many places, and is gone", () => {
    assert.equal(r.status, 200, r.text);
    for (const t of ["buzzy_chat_messages.content", "buzzy_whiteboards.state", "buzzy_sessions.title", "buzzy_page_shares.snapshot", "buzzy_user_memory.value", "buzzy_documents.title", "buzzy_asset_tags.tags"]) {
      assert.ok(before.word.includes(t), `${t} was never filled: ${before.word}`);
    }
  });
  await ok("its board was shared, and a note beside it was read: both named it", () => {
    for (const t of ["buzzy_board_sharing.session_id", "buzzy_privacy_notes.session_id"]) assert.ok(before.id.includes(t), `${t} was never filled: ${before.id}`);
  });
  await ok("its word and its id are nowhere but where the question said something stays", () => {
    assert.deepEqual(known([...after.word, ...after.id], Object.keys(MAY_STAY)), []);
    assert.deepEqual(Object.keys(MAY_STAY).filter((x) => ![...before.word, ...before.id].includes(x)), [], "on the list, but nothing was there");
    const stays = (question.json.stays as string[]).join("\n");
    for (const said of [/2 files made or added in it/, /projects, with their documents/, /remembers about you for every conversation/, /looks for or offers on the Hive for you.*stop or remove each on the Hive page/, /Usage numbers/]) assert.match(stays, said);
  });
  await ok("nothing BeeZilla did for them on the Hive names the conversation", async () => {
    assert.equal((await sql`SELECT 1 FROM buzzy_advocate_goals WHERE user_id = ${ME}`).length, 1, "it was asked to look");
    assert.deepEqual(before.id.filter((x) => /^(?:buzzy_(?:advocate|approvals|skills|hive_agent)|hive_)/.test(x)), []);
  });
  await ok("with its projects and files deleted too, only the promised rows are left", async () => {
    for (const j of await sql<{ id: string }>`SELECT id FROM buzzy_jobs WHERE user_id = ${ME}`) assert.equal((await call("chat", "DELETE", `/api/buzzy/jobs/${j.id}`)).status, 200);
    for (const a of await sql<{ id: number }>`SELECT id FROM buzzy_assets WHERE user_id = ${ME}`) assert.equal((await call("chat", "DELETE", `/api/buzzy/assets/${a.id}`)).status, 200);
    assert.deepEqual(known([...(await find(WORD)), ...(await find(ID))], MAY_STAY_THEN), []);
  });
  await ok("stopping it on the Hive page, as the question says, takes the card down", async () => {
    const [g] = await sql<{ id: string }>`SELECT id FROM buzzy_advocate_goals WHERE user_id = ${ME}`;
    assert.equal((await call("hive", "POST", `/api/buzzy/hive/goals/${g!.id}/stop`)).status, 200);
    // Closed: nobody is shown it, and the Hive's own clearing deletes the row (hive/server.ts).
    assert.deepEqual((await sql<{ status: string }>`SELECT status FROM hive_cards WHERE position(${WORD} in title) > 0`).map((c) => c.status), ["closed"]);
  });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exitCode = fail ? 1 : 0;
} finally {
  await (await getPglite()).close();
}
