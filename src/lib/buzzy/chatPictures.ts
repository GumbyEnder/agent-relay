/**
 * The pictures in a conversation: uploads kept with it (0073 buzzy_chat_pictures)
 * and pictures generated in it (buzzy_assets.session_id). Reopened from History,
 * "make this photo 3D" still means that photo (independent review, 2026-11-25).
 * Ids only — the picture stays in buzzy_assets — and only the person's own pictures.
 */
import type { Sql } from "@/lib/db";

/** Added pictures, oldest first, counting a repeated file from its last addition. */
export function lastAddedPictures(ids: number[]): number[] {
  return ids.filter((id, i) => ids.lastIndexOf(id) === i);
}

/**
 * Keep a turn's pictures with its conversation, in the order the page knows them:
 *  - `added`: the ones this message carries, in the order they were added — a picture
 *    added again counts from its last time (A, B, then A again: A is the newest) — and they
 *    are the newest of the conversation;
 *  - `earlier`: ones the page still holds from before (newest first), for instance after a
 *    send that failed before it reached here. One already kept keeps its time; one not kept
 *    yet is put between its kept neighbours, in the page's order (never assuming kept times
 *    are a second apart), so History lists them as the page did.
 */
export async function keepConversationPictures(
  sql: Sql,
  userId: string,
  sessionId: string,
  added: number[],
  earlier: number[],
): Promise<void> {
  const fresh = lastAddedPictures(added);
  // Oldest first.
  const before = [...new Set(earlier.filter((id) => !fresh.includes(id)))].reverse();
  // Keep Postgres's microseconds end to end. Date and toISOString() discard the
  // fractional millisecond that lets a recovered picture fit between close neighbours.
  const kept = new Map<number, bigint>();
  for (const id of before) {
    const rows = await sql<{ at: string }>`
      SELECT (extract(epoch FROM added_at) * 1000000)::bigint::text AS at
      FROM buzzy_chat_pictures WHERE user_id = ${userId} AND session_id = ${sessionId} AND asset_id = ${id} LIMIT 1`;
    if (rows[0]) kept.set(id, BigInt(rows[0].at));
  }
  const latest = await sql<{ at: string | null }>`
    SELECT (extract(epoch FROM max(added_at)) * 1000000)::bigint::text AS at
    FROM buzzy_chat_pictures WHERE user_id = ${userId} AND session_id = ${sessionId}`;
  const newestKept = BigInt(latest[0]?.at ?? 0);
  const clock = BigInt(Date.now()) * 1000n;
  const now = clock > newestKept ? clock : newestKept + 1000n;
  const put = async (id: number, at: bigint, again: "keep" | "move") => {
    // Pass whole seconds and the remaining microseconds separately: no floating-point
    // epoch arithmetic or JS date parsing on the way back into the timestamp column.
    const seconds = (at / 1000000n).toString();
    const micros = Number(at % 1000000n);
    if (again === "keep") {
      await sql`
        INSERT INTO buzzy_chat_pictures (user_id, session_id, asset_id, added_at)
        SELECT ${userId}, ${sessionId}, id, to_timestamp(${seconds}::bigint) + ${micros} * interval '1 microsecond'
        FROM buzzy_assets WHERE user_id = ${userId} AND id = ${id}
        ON CONFLICT (user_id, session_id, asset_id) DO NOTHING`;
    } else {
      await sql`
        INSERT INTO buzzy_chat_pictures (user_id, session_id, asset_id, added_at)
        SELECT ${userId}, ${sessionId}, id, to_timestamp(${seconds}::bigint) + ${micros} * interval '1 microsecond'
        FROM buzzy_assets WHERE user_id = ${userId} AND id = ${id}
        ON CONFLICT (user_id, session_id, asset_id) DO UPDATE SET added_at = EXCLUDED.added_at`;
    }
  };
  // Each run of not-yet-kept pictures goes evenly into the gap between the kept ones around
  // it (or before the first kept one, or up to now).
  for (let i = 0; i < before.length;) {
    if (kept.has(before[i]!)) { i++; continue; }
    let j = i;
    while (j < before.length && !kept.has(before[j]!)) j++;
    const n = j - i;
    const hi = j < before.length ? kept.get(before[j]!)! : now;
    const lo = i > 0 ? kept.get(before[i - 1]!)! : hi - BigInt(n + 1) * 1000000n;
    const step = hi - lo > BigInt(n) ? (hi - lo) / BigInt(n + 1) : 1n;
    for (let k = 0; k < n; k++) await put(before[i + k]!, lo + step * BigInt(k + 1), "keep");
    i = j;
  }
  // The ones this message carries: the newest, in the order they were added.
  for (let k = 0; k < fresh.length; k++) await put(fresh[k]!, now + BigInt(1 + k) * 1000n, "move");
}

/**
 * The conversation's pictures, newest first (at most six). Generated pictures already
 * belong to the session in buzzy_assets: include them at their creation time even if
 * History is opened before another send has carried their ids. A later reattachment
 * counts as a new addition, but the same file only occupies one place.
 */
export async function conversationPictures(sql: Sql, userId: string, sessionId: string): Promise<number[]> {
  const rows = await sql<{ asset_id: number | string }>`
    SELECT asset_id FROM (
      SELECT asset_id, added_at AS at FROM buzzy_chat_pictures
      WHERE user_id = ${userId} AND session_id = ${sessionId}
      UNION ALL
      SELECT id AS asset_id, created_at AS at FROM buzzy_assets
      WHERE user_id = ${userId} AND session_id = ${sessionId} AND content_type LIKE 'image/%'
    ) pictures
    GROUP BY asset_id
    ORDER BY max(at) DESC, asset_id DESC LIMIT 6`;
  return rows.map((r) => Number(r.asset_id)).filter((n) => Number.isSafeInteger(n) && n > 0);
}
