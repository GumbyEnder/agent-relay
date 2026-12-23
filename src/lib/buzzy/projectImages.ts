import type { Sql } from "@/lib/db";

/**
 * Image storage is content-addressed: a reused picture has one asset row and
 * keeps its original job_id. Other projects already record their own image and
 * reference links in job data; include those links when reading their files.
 */
export function projectImageAssetIds(data: Record<string, unknown>): string[] {
  const entries: unknown[] = [
    data.image,
    ...(Array.isArray(data.artifacts) ? data.artifacts : []),
    ...(Array.isArray(data.sources) ? data.sources.filter((s) => s?.kind === "reference") : []),
  ];
  const ids = new Set<string>();
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === "string" || typeof item.id === "number" ? String(item.id) : "";
    const fromUrl = typeof item.url === "string" ? /^\/api\/buzzy\/assets\/([1-9]\d{0,14})$/.exec(item.url)?.[1] : undefined;
    if (/^[1-9]\d{0,14}$/.test(id)) ids.add(id);
    if (fromUrl) ids.add(fromUrl);
  }
  return [...ids];
}

/** Keep every reused output, even when a later turn replaces data.image. */
export async function recordProjectImage(
  sql: Sql,
  userId: string,
  jobId: string,
  image: { id: number; name: string; bytes: number; type: string },
): Promise<void> {
  const link = { kind: "image", ...image, id: String(image.id), url: `/api/buzzy/assets/${image.id}` };
  await sql`UPDATE buzzy_jobs SET data = jsonb_set(COALESCE(data, '{}'::jsonb), '{artifacts}',
    COALESCE(data->'artifacts', '[]'::jsonb) || ${JSON.stringify([link])}::jsonb, true)
    WHERE id = ${jobId} AND user_id = ${userId}
      AND NOT COALESCE(data->'artifacts' @> ${JSON.stringify([{ id: String(image.id) }])}::jsonb, false)`;
}
