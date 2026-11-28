/**
 * Boards shared in Open, building on them, sending changes back, and Advocate's
 * opportunities (see openBoards.ts). Signed in only: nothing here is public on the web.
 *
 * Its own handler (registered before the /api/buzzy/** wildcard in vite.config.ts), like
 * pageShare.nitro.ts, so everything about who sees whose boards is in one place.
 */
import { defineEventHandler, getMethod } from "h3";
import { getSessionUserFromHeaders } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { openBoardsRoute } from "./openBoards";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

// Matches pageShare.nitro.ts: h3 hands us node headers, and the auth helper wants a Headers.
function headersFromEvent(event: any): Headers {
  const rawHeaders = event.node?.req?.headers ?? event.req?.headers;
  if (rawHeaders instanceof Headers) return rawHeaders;
  const init: [string, string][] = Object.entries(
    (rawHeaders ?? {}) as Record<string, string | string[] | undefined>,
  ).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v ?? "")]);
  return new Headers(init);
}

export default defineEventHandler(async (event) => {
  const method = getMethod(event);
  const path = ((event.path ?? "").split("?")[0] ?? "").replace(/\/+$/, "");
  const rest = /^\/api\/buzzy\/open-boards(?:\/(.*))?$/.exec(path);
  if (!rest) return json(404, { ok: false, error: "Not found", code: "not_found" });

  const user = await getSessionUserFromHeaders(headersFromEvent(event));
  if (!user) return json(401, { ok: false, error: "Sign in required", code: "signed_out" });

  let body: unknown = null;
  if (method === "POST") {
    try { body = await event.req.json(); } catch { /* an empty body is fine for these */ }
  }
  let which = rest[1] ?? "";
  try { which = decodeURIComponent(which); } catch { return json(404, { ok: false, error: "Not found", code: "not_found" }); }
  const out = await openBoardsRoute(await getSql(), user.id, method, which, body);
  return json(out.status, out.body);
});
