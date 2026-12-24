import type { Sql } from "@/lib/db";

/** Distinguish a new job id from one already owned by another account. */
export async function jobAccess(sql: Sql, jobId: string, userId: string): Promise<"own" | "none" | "foreign"> {
  const rows = await sql<{ own: boolean }>`
    SELECT user_id = ${userId} AS own FROM buzzy_jobs WHERE id = ${jobId} LIMIT 1
  `;
  return rows.length ? (rows[0]!.own ? "own" : "foreign") : "none";
}
