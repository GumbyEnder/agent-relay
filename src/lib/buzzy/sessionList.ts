/**
 * The History tab's session list and the pin/rename update, kept apart from the route so a
 * hermetic test can run the real SQL on PGlite (scripts/test-session-list.ts).
 */
import { PRIVATE_TITLE, workOnly } from "./privacyFirst";
import { categorize, categoryOf } from "./sessionCategories";

type Sql = {
  query: <T = Record<string, unknown>>(text: string, params?: unknown[]) => Promise<T[]>;
  /** Optional so the hermetic test can pass a plain query-only object; deleteSession falls back to sequential deletes without it. */
  transaction?: <T>(fn: (sql: Sql) => Promise<T>) => Promise<T>;
};

/** An agent id as the route accepts it. */
export const AGENT_PARAM = /^[A-Za-z0-9_-]{1,80}$/;

export interface ListOptions {
  userId: string;
  companyId?: string | null;
  /** One bot's conversations only (and pinned first). Absent: every conversation, most recent first. */
  agent?: string | null;
}

/**
 * The person's conversations, newest first (100 at most).
 *
 * With `agent`: that bot's conversations — its own, BeeZilla's own ("bzilla" also takes those with
 * no agent), and those it took part in as a speaker in a bot-to-bot exchange (a question with an
 * answer in the same thread, exactly what talkersIn reads) — pinned ones first.
 */
export async function listSessions(sql: Sql, opts: ListOptions): Promise<Array<Record<string, unknown>>> {
  const params: unknown[] = [opts.userId];
  let where = "s.user_id = $1";
  if (opts.companyId) {
    params.push(opts.companyId);
    where += ` AND s.company_id = $${params.length}`;
  }
  let order = "s.updated_at DESC";
  if (opts.agent) {
    params.push(opts.agent);
    const a = `$${params.length}`;
    const own = opts.agent === "bzilla" ? `s.agent_id IS NULL OR s.agent_id = 'bzilla'` : `s.agent_id = ${a}`;
    where += ` AND (${own} OR EXISTS (
        SELECT 1 FROM buzzy_hive_messages h
        WHERE h.user_id = s.user_id AND h.session_id = s.id AND h.kind = 'ask'
          AND (h.from_id = ${a} OR h.to_id = ${a})
          AND EXISTS (SELECT 1 FROM buzzy_hive_messages x
                      WHERE x.user_id = h.user_id AND x.session_id = h.session_id
                        AND x.thread = h.thread AND x.kind = 'answer')))`;
    order = "s.pinned_at DESC NULLS LAST, s.updated_at DESC";
  }
  return sql.query(
    `SELECT s.id, s.job_id, s.title, s.summary, s.company_id, s.agent_id, s.created_at, s.updated_at,
            s.pinned_at, s.category, s.title_custom,
       EXISTS (SELECT 1 FROM buzzy_video_books b WHERE b.user_id = s.user_id AND b.session_id = s.id AND b.data->'offer' IS NULL) AS has_book,
       (SELECT count(*) FROM buzzy_chat_messages m WHERE m.session_id = s.id) AS message_count,
       (SELECT left(m.content, 220) FROM buzzy_chat_messages m
         WHERE m.session_id = s.id AND m.role = 'user'
         ORDER BY m.created_at ASC LIMIT 1) AS preview
     FROM buzzy_sessions s
     WHERE ${where}
     ORDER BY ${order}
     LIMIT 100`,
    params,
  );
}

/** The fields every session row shows for pin, category and hand-naming. */
export function pinFields(r: Record<string, unknown>): {
  pinned: boolean; pinnedAt: unknown; category: string; emoji: string; titleCustom: boolean;
} {
  // A conversation that made an audiobook or a video book is found under Videos, whatever else was said in it.
  const stored = r.has_book === true ? "video" : typeof r.category === "string" && r.category ? r.category : null;
  // Not stored yet: work it out from what the row says (never written back by a read).
  // Nothing private is filed under a subject (#874), here either.
  const key = stored ?? categorize(r.title === PRIVATE_TITLE ? "" : workOnly([r.title, r.summary, r.preview].filter((v) => typeof v === "string").join("\n")).text);
  const cat = categoryOf(key);
  const pinnedAt = r.pinned_at ?? null;
  return {
    pinned: pinnedAt !== null,
    pinnedAt: pinnedAt instanceof Date ? pinnedAt.toISOString() : pinnedAt,
    category: cat.key,
    emoji: cat.emoji,
    titleCustom: r.title_custom === true,
  };
}

/**
 * Tables that exist only inside a conversation, in delete order: children first.
 * Every statement is scoped by session AND user, so a stray row that names this
 * session but belongs to someone else is never touched.
 *
 * Order notes:
 *  - buzzy_tool_calls goes before buzzy_turns: its turn_id FK is ON DELETE SET
 *    NULL, so deleting turns first would strand the call rows with a null turn.
 *  - buzzy_whiteboard_versions is deleted explicitly before its parent even
 *    though the FK cascades, so the receipt counts what went (same convention
 *    as DELETION_STATEMENTS in portability.ts).
 */
const SESSION_DELETE_ORDER: Array<[table: string, bySession: boolean]> = [
  ["buzzy_chat_pictures", true],     // this conversation's picture links; the asset blobs stay (deduped, shared)
  ["buzzy_tool_calls", true],
  ["buzzy_voice_metrics", true],
  ["buzzy_turn_log", true],
  ["buzzy_turns", true],
  ["buzzy_brain_touches", true],
  ["buzzy_hive_messages", true],     // the bot-to-bot exchange that happened in it
  ["buzzy_animations", true],        // the animation records made from its pictures; their blobs stay (deduped, shared)
  ["buzzy_whiteboard_versions", true],
  ["buzzy_whiteboards", true],       // the conversation's own Idea Board (PK is user+session)
  ["buzzy_chat_messages", true],     // the transcript itself
  ["buzzy_sessions", false],         // last: the row every other statement hangs off
];

/**
 * Delete one of the person's own conversations for good: the session, its
 * transcript, and everything that only exists inside it (SESSION_DELETE_ORDER).
 * One transaction — a half-deleted conversation is worse than either extreme.
 *
 * What deliberately SURVIVES, and why:
 *  - the job, its documents and deliverables: the job is the work, the
 *    conversation is the interview that led to it. Job-deletion semantics are
 *    still an open owner decision (docs/BZ-P01-OWNERSHIP-MAP.md §8.4); a
 *    conversation delete is not that decision.
 *  - buzzy_assets: content-addressed and deduped across conversations — only
 *    this conversation's chat_pictures links go; the blobs may still be
 *    referenced from elsewhere.
 *  - papers and their accepted facts: company-scoped artefacts; session_id
 *    only records where one was dropped.
 *  - video books: Library artefacts with their own budget, plan and lifecycle.
 *  - bz_usage_ledger: the accounting record of what the turns spent, numbers
 *    only — it goes with the account (CR-67), not with a conversation.
 *  - board builds and changes: they carry no session reference at all.
 *
 * Cloud sync has no tombstones ("Nothing on this computer is deleted or written
 * over by what comes down"), so this deletes the cloud copy; a linked computer
 * keeps its local copy until the person deletes it there.
 *
 * Returns per-table row counts (the receipt), or null when the conversation is
 * not theirs (same 404 shape as patchSession — existence is never leaked).
 */
export async function deleteSession(
  sql: Sql,
  opts: { id: string; userId: string },
): Promise<Record<string, number> | null> {
  const owned = await sql.query(
    `SELECT id FROM buzzy_sessions WHERE id = $1 AND user_id = $2`,
    [opts.id, opts.userId],
  );
  if (!owned.length) return null;
  const receipt: Record<string, number> = {};
  const runCascade = async (exec: Sql) => {
    for (const [table, bySession] of SESSION_DELETE_ORDER) {
      const where = bySession
        ? `DELETE FROM ${table} WHERE session_id = $1 AND user_id = $2 RETURNING 1`
        : `DELETE FROM ${table} WHERE id = $1 AND user_id = $2 RETURNING 1`;
      const rows = await exec.query(where, [opts.id, opts.userId]);
      receipt[table] = rows.length;
    }
  };
  if (sql.transaction) await sql.transaction(async (tx) => { await runCascade(tx); });
  else await runCascade(sql);
  return receipt;
}

/**
 * Rename and/or pin one of the person's own conversations. A new title makes it custom (the
 * summariser leaves it alone) and counts as activity; the title it already has changes nothing.
 * A pin is not activity, so updated_at only moves with a new title. A pin or unpin that changes something moves meta_changed_at, which
 * cloud sync reads so a linked computer still sees the change; pinning a pinned conversation
 * again (or unpinning one that is not pinned) keeps its pin time and changes nothing.
 * Returns the row, or null when it is not theirs.
 */
export async function patchSession(
  sql: Sql,
  opts: { id: string; userId: string; title?: string; pinned?: boolean },
): Promise<Record<string, unknown> | null> {
  const title = opts.title ?? null;
  const pinned = typeof opts.pinned === "boolean" ? opts.pinned : null;
  const rows = await sql.query(
    `UPDATE buzzy_sessions SET
       title = COALESCE($3::text, title),
       title_custom = title_custom OR ($3::text IS NOT NULL AND $3::text IS DISTINCT FROM title),
       updated_at = CASE WHEN $3::text IS NOT NULL AND $3::text IS DISTINCT FROM title THEN now() ELSE updated_at END,
       pinned_at = CASE WHEN $4::boolean IS NULL THEN pinned_at WHEN $4::boolean THEN COALESCE(pinned_at, now()) ELSE NULL END,
       meta_changed_at = CASE WHEN $4::boolean IS NULL OR $4::boolean = (pinned_at IS NOT NULL) THEN meta_changed_at ELSE now() END
     WHERE id = $1 AND user_id = $2
     RETURNING id, job_id, title, summary, created_at, updated_at, pinned_at, title_custom, category,
       (SELECT left(m.content, 220) FROM buzzy_chat_messages m
         WHERE m.session_id = buzzy_sessions.id AND m.role = 'user'
         ORDER BY m.created_at ASC LIMIT 1) AS preview`,
    [opts.id, opts.userId, title, pinned],
  );
  return rows[0] ?? null;
}
