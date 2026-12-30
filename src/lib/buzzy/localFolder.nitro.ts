/**
 * /api/buzzy/folder — the BeeZilla folder on this computer (localFolder.ts).
 *
 *   GET  /api/buzzy/folder          → { ok, local, root? }   is there a folder here to show things in?
 *   POST /api/buzzy/folder          → { thing }               show it: "file:12", "chat:sess_…", a Memory
 *                                                              item id, a board card's file address, or "root"
 *
 * Only the BeeZilla app on a computer (BZ_RUNTIME=local) has the folder; the website answers
 * `local: false`, and a POST there is refused, so the page never offers Show in folder.
 */
import { defineEventHandler, getMethod } from "h3";
import { getSessionUserFromHeaders } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { folderRoot, hasLocalFolder, showInFolder } from "./localFolder";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

// Matches the other handlers: h3 hands us node headers, and the auth helper wants a Headers.
function headersFromEvent(event: any): Headers {
  const raw = event.req?.headers ?? event.node?.req?.headers;
  if (raw instanceof Headers) return raw;
  const init: [string, string][] = Object.entries((raw ?? {}) as Record<string, string | string[] | undefined>)
    .map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v ?? "")]);
  return new Headers(init);
}

export default defineEventHandler(async (event) => {
  const method = getMethod(event);
  const user = await getSessionUserFromHeaders(headersFromEvent(event));
  if (!user) return json(401, { error: "Sign in required", code: "signed_out" });
  const local = hasLocalFolder();
  if (method === "GET") return json(200, { ok: true, local, ...(local ? { root: folderRoot() } : {}) });
  if (method !== "POST") return json(405, { error: "method not allowed" });
  let body: Record<string, unknown> = {};
  try {
    const b = await event.req.json();
    if (b && typeof b === "object" && !Array.isArray(b)) body = b as Record<string, unknown>;
  } catch { /* empty body */ }
  const sql = await getSql();
  const r = await showInFolder(sql, user.id, body.thing);
  return r.ok ? json(200, { ok: true, path: r.path }) : json(r.status, { ok: false, code: r.code, error: r.error });
});
