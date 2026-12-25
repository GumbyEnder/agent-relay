/**
 * Deleting one conversation, only after the person says yes in History.
 *
 *   GET    /api/buzzy/conversations/<id>/deleting   what goes and what stays, with counts
 *   DELETE /api/buzzy/conversations/<id>            { confirm: true } → it goes, for good.
 *                                                   Without the yes nothing is deleted.
 *
 * Everything that is only this conversation's goes in one transaction (GOES), always by the
 * person's own id and this conversation's id. What lives on its own stays and is told apart in the
 * question before the yes: files, projects, copies elsewhere (STAYS_NOTE says which columns still
 * name the conversation afterwards). scripts/test-sweep-delete-conversation.ts reads the real schema
 * and fails when a table that names a conversation is on neither list.
 *
 * Nothing calls this by itself. finishDeletion only ends what the person already said yes to: a
 * reply that was still being written while they deleted leaves its rows behind a moment later.
 */
import type { Sql } from "@/lib/db";
import { isLocalRuntime } from "./cloudSync";

export interface Reply { status: number; body: Record<string, unknown> }
const reply = (status: number, body: Record<string, unknown>): Reply => ({ status, body });

const CONVERSATION_ID = /^[A-Za-z0-9_-]{1,80}$/;
/** An id a page can have been given for a conversation (sess_ and letters; the oldest have a second _). */
export const FRESH_ID = /^sess_[A-Za-z0-9_]{6,60}$/;

/**
 * BeeZilla's question "shall I do this every week by myself?" holds a request of theirs word for word
 * (efficiency.ts), and nothing else says which conversation it is from. One whose words are only in this
 * one goes with it. The scheduled work a yes set up is theirs, and stays.
 */
const ASKED_WITH_ITS_WORDS = `a.user_id = $1 AND a.does = 'efficiency.schedule'
    AND EXISTS (SELECT 1 FROM buzzy_chat_messages m WHERE m.user_id = $1 AND m.session_id = $2::text AND m.role = 'user' AND btrim(m.content, E' \\t\\r\\n') = a.data->>'prompt')
    AND NOT EXISTS (SELECT 1 FROM buzzy_chat_messages m WHERE m.user_id = $1 AND m.session_id IS DISTINCT FROM $2::text AND m.role = 'user' AND btrim(m.content, E' \\t\\r\\n') = a.data->>'prompt')`;

/**
 * What goes, in order (rows that point at others first). $1 is the person, $2 the conversation.
 * Whole statements on purpose, as in portability.ts: nothing here is put together from names.
 */
export const GOES: Record<string, string> = {
  // The worker making one stops at its next step: its book is gone (videoBookJob.ts runBook).
  buzzy_video_books: "DELETE FROM buzzy_video_books WHERE user_id = $1 AND session_id = $2::text",
  // Before the messages: it is known by them.
  buzzy_approvals: `DELETE FROM buzzy_approvals a WHERE ${ASKED_WITH_ITS_WORDS}`,
  buzzy_chat_messages: "DELETE FROM buzzy_chat_messages WHERE user_id = $1 AND session_id = $2::text",
  buzzy_turn_log: "DELETE FROM buzzy_turn_log WHERE user_id = $1 AND session_id = $2::text",
  buzzy_hive_messages: "DELETE FROM buzzy_hive_messages WHERE user_id = $1 AND session_id = $2::text",
  buzzy_chat_pictures: "DELETE FROM buzzy_chat_pictures WHERE user_id = $1 AND session_id = $2::text",
  // What was remembered in a conversation without a project is kept under the conversation's id.
  buzzy_user_memory: "DELETE FROM buzzy_user_memory WHERE user_id = $1 AND job_id = $2::text",
  buzzy_brain_places: `DELETE FROM buzzy_brain_places WHERE user_id = $1
    AND (item = 'chat:' || $2::text OR starts_with(item, 'fact:' || $2::text || ':'))`,
  buzzy_brain_touches: "DELETE FROM buzzy_brain_touches WHERE user_id = $1 AND session_id = $2::text",
  // A paper with a project belongs to the project and stays with it (below).
  buzzy_paper_facts: `DELETE FROM buzzy_paper_facts WHERE user_id = $1
    AND paper_id IN (SELECT id FROM buzzy_papers WHERE user_id = $1 AND session_id = $2::text AND job_id IS NULL)`,
  buzzy_papers: "DELETE FROM buzzy_papers WHERE user_id = $1 AND session_id = $2::text AND job_id IS NULL",
  // Its public page is turned off and emptied (as in pageShare.ts), its name too.
  buzzy_page_shares: `UPDATE buzzy_page_shares
    SET revoked_at = COALESCE(revoked_at, now()), snapshot = '{}'::jsonb, bytes = 0, title = ''
    WHERE user_id = $1 AND board_id = $2::text`,
  // So is what was listed from it in the Orchestration Store (as in storeListings.ts).
  buzzy_store_listings: `UPDATE buzzy_store_listings
    SET revoked_at = COALESCE(revoked_at, now()), snapshot = '{}'::jsonb, bytes = 0
    WHERE user_id = $1 AND board_id = $2::text`,
  // Shared with a company, the business or with everyone: not any more, and its public name is gone.
  buzzy_board_companies: "DELETE FROM buzzy_board_companies WHERE user_id = $1 AND session_id = $2::text",
  buzzy_board_sharing: "DELETE FROM buzzy_board_sharing WHERE user_id = $1 AND session_id = $2::text",
  // Privacy notes they saw beside it. One kind has the conversation's id in its own name.
  buzzy_privacy_notes: "DELETE FROM buzzy_privacy_notes WHERE user_id = $1 AND (session_id = $2::text OR note = 'private:' || $2::text)",
  // Its board among other people's (portability.ts does the same for a whole account).
  buzzy_board_changes: `DELETE FROM buzzy_board_changes
    WHERE (from_user_id = $1 AND from_board_id = $2::text) OR (to_user_id = $1 AND to_board_id = $2::text)`,
  buzzy_board_builds: "DELETE FROM buzzy_board_builds WHERE user_id = $1 AND board_id = $2::text",
  buzzy_board_builds_sources: `UPDATE buzzy_board_builds SET source_state = '{"cards":[],"lines":[]}'::jsonb, source_title = ''
    WHERE source_user_id = $1 AND source_board_id = $2::text`,
  buzzy_whiteboard_versions: "DELETE FROM buzzy_whiteboard_versions WHERE user_id = $1 AND session_id = $2::text",
  buzzy_whiteboards: "DELETE FROM buzzy_whiteboards WHERE user_id = $1 AND session_id = $2::text",
  // In the app: a question about pushing it holds a copy of it, and so does a version of the cloud's
  // waiting to be picked. The pairs themselves stay: they are what keeps it from coming down again.
  buzzy_sync_offers: `DELETE FROM buzzy_sync_offers WHERE user_id = $1
    AND (items->'scope'->>'sessionId' = $2::text
      OR items->'manifest'->'units' @> jsonb_build_array(jsonb_build_object('kind', 'conversation', 'id', $2::text)))`,
  buzzy_sync_map: `UPDATE buzzy_sync_map SET cloud_row = NULL, state = 'same' WHERE user_id = $1 AND (
    (kind IN ('conversation', 'board', 'chat_picture') AND local_key::jsonb->>0 = $2::text)
    OR (kind = 'brain_place' AND (local_key::jsonb->>0 = 'chat:' || $2::text OR starts_with(local_key::jsonb->>0, 'fact:' || $2::text || ':'))))`,
  // What stays no longer says it came from here.
  buzzy_assets: "UPDATE buzzy_assets SET session_id = NULL WHERE user_id = $1 AND session_id = $2::text",
  buzzy_animations: "UPDATE buzzy_animations SET session_id = NULL WHERE user_id = $1 AND session_id = $2::text",
  buzzy_papers_of_projects: "UPDATE buzzy_papers SET session_id = NULL WHERE user_id = $1 AND session_id = $2::text",
  buzzy_sessions: "DELETE FROM buzzy_sessions WHERE user_id = $1 AND id = $2::text",
};

/**
 * The columns that may still name a deleted conversation, and why.
 *
 * What BeeZilla does by itself names none (0111: buzzy_advocate_goals, _talks, _log, buzzy_skills): an idea
 * comes from a month of work, and the Hive's own tables know no one (0110). So nothing can tell which of it
 * began here, and it stays: the question says so, and where to stop or remove it (whatDeletingDoes).
 */
export const STAYS_NOTE: Record<string, string> = {
  "buzzy_turns.session_id": "how long a turn took and what it cost: no words",
  "buzzy_tool_calls.session_id": "which tool ran and for how long: no words",
  "buzzy_voice_metrics.session_id": "how fast a spoken reply came: no words",
  "bz_usage_ledger.session_id": "the usage record: numbers only",
  "buzzy_page_shares.board_id": "a page that was turned off, and emptied: its address answers that it is gone",
  "buzzy_store_listings.board_id": "a listing that was turned off, and emptied: it answers that the author turned it off",
  "buzzy_board_builds.source_board_id": "somebody else's copy, which is theirs; what it said of this board is emptied",
};

/** Is this conversation on the person's account now? */
export async function conversationIsHere(sql: Sql, userId: string, id: string): Promise<boolean> {
  return (await sql`SELECT 1 FROM buzzy_sessions WHERE id = ${id} AND user_id = ${userId} LIMIT 1`).length > 0;
}

function inOne<T>(sql: Sql, fn: (tx: Sql) => Promise<T>): Promise<T> {
  if (!sql.transaction) throw new Error("This SQL client does not support transactions");
  return sql.transaction(fn);
}
async function runGoes(tx: Sql, userId: string, id: string): Promise<void> {
  for (const statement of Object.values(GOES)) await tx.query(statement, [userId, id]);
}

/** After the yes: all of it, or (when anything fails) none of it. False: it is not on this account. */
export async function deleteConversation(sql: Sql, userId: string, id: string): Promise<boolean> {
  return inOne(sql, async (tx) => {
    const own = await tx`SELECT 1 FROM buzzy_sessions WHERE id = ${id} AND user_id = ${userId} FOR UPDATE`;
    if (!own.length) return false;
    await runGoes(tx, userId, id);
    return true;
  });
}

/**
 * A reply ended whose conversation was there when it began. Deleted meanwhile (that yes is the only
 * thing that takes one conversation away): what the reply wrote after it goes too. Still there, or
 * started again: nothing is touched.
 */
export async function finishDeletion(sql: Sql, userId: string, id: string): Promise<boolean> {
  if (await conversationIsHere(sql, userId, id)) return false;
  return inOne(sql, async (tx) => {
    if (await conversationIsHere(tx, userId, id)) return false;
    await runGoes(tx, userId, id);
    return true;
  });
}

/**
 * A page still open on a conversation that was deleted sends to an id nobody has: it goes on in a
 * new, empty conversation under that id, instead of writing messages that no list shows.
 */
export async function startAgainIfGone(sql: Sql, userId: string, id: string): Promise<void> {
  if (FRESH_ID.test(id)) await sql`INSERT INTO buzzy_sessions (id, user_id) VALUES (${id}, ${userId}) ON CONFLICT (id) DO NOTHING`;
}

const n = (count: number, one: string, many = one + "s") => `${count} ${count === 1 ? one : many}`;
const named = (titles: string[], one: string, many: string) =>
  titles.length === 1 ? `the ${one} “${titles[0]}”` : `${titles.length} ${many}`;
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export interface Deleting { title: string; goes: string[]; stays: string[] }

/** What the question says, counted from the person's own rows. Null: not on this account. */
export async function whatDeletingDoes(sql: Sql, userId: string, id: string, local = isLocalRuntime()): Promise<Deleting | null> {
  const own = (await sql<{ title: string | null; job_id: string | null }>`
    SELECT title, job_id FROM buzzy_sessions WHERE id = ${id} AND user_id = ${userId} LIMIT 1`)[0];
  if (!own) return null;
  const c = (await sql.query<Record<string, number | string>>(
    `SELECT
      (SELECT count(*) FROM buzzy_chat_messages WHERE user_id = $1 AND session_id = $2::text) AS messages,
      (SELECT count(*) FROM buzzy_whiteboards WHERE user_id = $1 AND session_id = $2::text) AS boards,
      (SELECT count(*) FROM buzzy_user_memory WHERE user_id = $1 AND job_id = $2::text) AS facts,
      (SELECT count(*) FROM buzzy_hive_messages WHERE user_id = $1 AND session_id = $2::text) AS talks,
      (SELECT count(*) FROM buzzy_papers WHERE user_id = $1 AND session_id = $2::text AND job_id IS NULL) AS papers,
      (SELECT count(*) FROM buzzy_page_shares WHERE user_id = $1 AND board_id = $2::text AND revoked_at IS NULL) AS pages,
      (SELECT count(*) FROM buzzy_store_listings WHERE user_id = $1 AND board_id = $2::text AND revoked_at IS NULL) AS listed,
      (SELECT count(*) FROM buzzy_board_sharing WHERE user_id = $1 AND session_id = $2::text AND (world_at IS NOT NULL OR business_at IS NOT NULL))
        + (SELECT count(*) FROM buzzy_board_companies WHERE user_id = $1 AND session_id = $2::text) AS shared,
      (SELECT count(*) FROM buzzy_approvals a WHERE ${ASKED_WITH_ITS_WORDS}) AS asked,
      (SELECT count(*) FROM buzzy_advocate_goals WHERE user_id = $1) + (SELECT count(*) FROM buzzy_skills WHERE user_id = $1) AS on_hive,
      (SELECT count(*) FROM buzzy_board_changes WHERE status <> 'replaced' AND
        ((from_user_id = $1 AND from_board_id = $2::text) OR (to_user_id = $1 AND to_board_id = $2::text))) AS changes,
      (SELECT count(*) FROM buzzy_assets WHERE user_id = $1 AND (session_id = $2::text
        OR id IN (SELECT asset_id FROM buzzy_chat_pictures WHERE user_id = $1 AND session_id = $2::text))) AS files,
      (SELECT count(*) FROM buzzy_user_memory WHERE user_id = $1 AND job_id IS NULL) AS account_facts,
      (SELECT count(*) FROM buzzy_board_builds WHERE source_user_id = $1 AND source_board_id = $2::text) AS copies,
      (SELECT count(*) FROM buzzy_sync_map WHERE user_id = $1 AND kind = 'conversation' AND local_key::jsonb->>0 = $2::text) AS in_cloud,
      (SELECT count(*) FROM buzzy_sync_devices WHERE user_id = $1 AND revoked_at IS NULL) AS computers`,
    [userId, id],
  ))[0]!;
  const has = (k: string) => Number(c[k] ?? 0);
  const books = await sql<{ title: string }>`SELECT title FROM buzzy_video_books WHERE user_id = ${userId} AND session_id = ${id}`;
  // The work this conversation started or belongs to. A picture or a song made in it can have made a
  // project under the conversation's own id.
  const projects = await sql<{ id: string; title: string | null }>`
    SELECT id, title FROM buzzy_jobs WHERE user_id = ${userId} AND (id = ${id} OR id = ${own.job_id}
      OR id IN (SELECT job_id FROM buzzy_chat_messages WHERE user_id = ${userId} AND session_id = ${id} AND job_id IS NOT NULL)
      OR id IN (SELECT job_id FROM buzzy_turn_log WHERE user_id = ${userId} AND session_id = ${id} AND job_id IS NOT NULL))`;
  const keepsFacts = projects.some((p) => p.id !== id);

  const goes = [has("messages") ? `The conversation and its ${n(has("messages"), "message")}` : "The conversation"];
  if (has("boards")) goes.push("Its Idea Board, with the board's earlier versions");
  if (has("facts")) goes.push(`${n(has("facts"), "thing")} BeeZilla remembered from it`);
  if (has("talks")) goes.push("What your agents asked each other in it");
  if (has("papers")) goes.push(`${n(has("papers"), "paper")} read in it, with what was taken from ${has("papers") === 1 ? "it" : "them"}`);
  if (books.length) {
    goes.push(upper(named(books.map((b) => b.title || "Untitled"), "video book", "video books")) +
      `: the story and the player, even if ${books.length === 1 ? "it is" : "they are"} still being made`);
  }
  if (has("pages")) goes.push("Its public page: the link stops working");
  if (has("listed")) goes.push(`${n(has("listed"), "listing")} in the Orchestration Store`);
  if (has("shared")) goes.push("Sharing its board with a company, your business or everyone");
  if (has("asked")) goes.push(`${n(has("asked"), "question")} BeeZilla asked you with your words from it`);
  if (has("changes")) goes.push(`${n(has("changes"), "change")} sent to its board or from it`);

  const stays: string[] = [];
  if (has("files") || books.length) stays.push(`${has("files") ? n(has("files"), "file") : "Files"} made or added in it, in your Library`);
  if (projects.length) {
    stays.push(upper(named(projects.map((p) => p.title || "Untitled"), "project", "projects")) +
      `, with ${projects.length === 1 ? "its" : "their"} documents` + (keepsFacts ? " and what BeeZilla remembers for the work" : ""));
  }
  if (has("account_facts")) stays.push("What BeeZilla remembers about you for every conversation");
  stays.push("Recipes, agents and scheduled work you set up in it");
  if (has("on_hive")) {
    stays.push("What BeeZilla looks for or offers on the Hive for you, and your skills: none of it says which conversation it came from. " +
      "You can stop or remove each on the Hive page");
  }
  if (has("copies")) stays.push(`${n(has("copies"), "copy", "copies")} other people built from its board`);
  if (local) {
    if (has("in_cloud")) stays.push("Its copy in your BeeZilla account on the website, and on other computers linked to it");
    stays.push("Its file in your BeeZilla folder on this computer, if there is one");
  } else {
    if (has("computers")) stays.push("Its copy on the computers linked to your account");
    stays.push("Encrypted backups, until they age out");
  }
  stays.push("Usage numbers, which hold none of your words");
  return { title: String(own.title || "Untitled conversation"), goes, stays };
}

const NOT_HERE = "That conversation is no longer there.";

/** /api/buzzy/conversations/<id>… for a signed-in person (conversations.nitro.ts checks the session). */
export async function conversationRoute(sql: Sql, userId: string, method: string, rest: string, body: unknown): Promise<Reply> {
  const [id = "", what, ...more] = rest.split("/");
  if (!CONVERSATION_ID.test(id) || more.length || (what !== undefined && what !== "deleting")) {
    return reply(404, { ok: false, error: NOT_HERE, code: "not_found" });
  }
  if (what === "deleting") {
    if (method !== "GET") return reply(405, { ok: false, error: "Use GET.", code: "method_not_allowed" });
    const says = await whatDeletingDoes(sql, userId, id);
    return says ? reply(200, { ok: true, id, ...says }) : reply(404, { ok: false, error: NOT_HERE, code: "not_found" });
  }
  if (method !== "DELETE") return reply(405, { ok: false, error: "Use DELETE.", code: "method_not_allowed" });
  // The question's Delete is the only thing that sends this.
  if ((body as { confirm?: unknown } | null)?.confirm !== true) {
    return reply(409, { ok: false, error: "Nothing is deleted until you confirm.", code: "confirm_needed" });
  }
  return (await deleteConversation(sql, userId, id))
    ? reply(200, { ok: true, deleted: id })
    : reply(404, { ok: false, error: NOT_HERE, code: "not_found" });
}
