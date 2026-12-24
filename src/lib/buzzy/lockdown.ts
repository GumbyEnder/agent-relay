/**
 * "Is this account in Lockdown right now?", asked the same way everywhere.
 *
 * Reads the saved mode each time and remembers nothing, so switching Lockdown on counts from
 * the next question on, also in the middle of a long job. A mode that cannot be read counts as
 * Lockdown: the worst a failed read costs is a refused step. The one exception is a database
 * older than the modes (no such table), where nobody can have chosen Lockdown.
 */
import type { Sql } from "@/lib/db";

/** The `code` of every refusal that is Lockdown's doing. */
export const LOCKDOWN_CODE = "lockdown";
/** Where a person changes the mode, for the end of a refusal. */
export const LOCKDOWN_WHERE = "The privacy button on the Talk bar switches it back.";

const MISSING_TABLE = "42P01";

export async function lockdownNow(sql: Sql, userId: string): Promise<boolean> {
  return (await lockdownState(sql, userId)) !== "off";
}

/** The same question for work that waits instead of refusing: a failed read is worth asking again soon. */
export async function lockdownState(sql: Sql, userId: string): Promise<"on" | "off" | "unread"> {
  try {
    const rows = await sql<{ mode: string }>`SELECT mode FROM buzzy_privacy_mode WHERE user_id = ${userId} LIMIT 1`;
    return rows[0]?.mode === LOCKDOWN_CODE ? "on" : "off";
  } catch (err) {
    return (err as { code?: unknown } | null)?.code === MISSING_TABLE ? "off" : "unread";
  }
}
