/**
 * /api/buzzy/conversations/<id>… : what deleting a conversation does, and deleting it after the
 * person's yes (deleteConversation.ts). Its own handler, registered before the /api/buzzy/**
 * wildcard in vite.config.ts, so the one door that deletes a conversation is easy to find.
 */
import { defineEventHandler, getMethod } from "h3";
import { getSessionUserFromHeaders } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { conversationRoute } from "./deleteConversation";
import { fromOurPages } from "./door";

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
  const rest = /^\/api\/buzzy\/conversations\/(.+)$/.exec(path);
  if (!rest) return json(404, { ok: false, error: "Not found", code: "not_found" });

  const headers = headersFromEvent(event);
  if (method !== "GET" && method !== "HEAD" && !fromOurPages(headers)) return json(403, { ok: false, error: "That request came from another site.", code: "bad_origin" });
  const user = await getSessionUserFromHeaders(headers);
  if (!user) return json(401, { ok: false, error: "Sign in required", code: "signed_out" });

  let body: unknown = null;
  if (method === "DELETE") {
    try { body = await event.req.json(); } catch { /* an empty body is refused by the route */ }
  }
  const out = await conversationRoute(await getSql(), user.id, method, rest[1]!, body);
  return json(out.status, out.body);
});
