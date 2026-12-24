/**
 * The Orchestration Store's listing side (#604 / CR-50, see storeListings.ts).
 *
 *   /api/buzzy/store-listings        the signed-in person: the store front (what
 *                                    anyone can open), list (after the window's
 *                                    "List it"), open one, turn off
 *
 * Signed in only — there is no public door here, unlike a page share: the store
 * is read by people signed in, and by search_inspiration, which reads the live
 * rows itself. Its own handler (registered before the /api/buzzy/** wildcard in
 * vite.config.ts) so the listing side is easy to find next to
 * pageShare.nitro.ts, which it follows.
 */
import { defineEventHandler, getMethod } from "h3";
import { getSessionUserFromHeaders } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { fromOurPages } from "./door";
import { storeListingsRoute } from "./storeListings";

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
  const fullPath = event.path ?? "";
  const path = (fullPath.split("?")[0] ?? "").replace(/\/+$/, "");

  const rest = /^\/api\/buzzy\/store-listings(?:\/(.*))?$/.exec(path);
  if (!rest) return json(404, { ok: false, error: "Not found", code: "not_found" });

  const headers = headersFromEvent(event);
  if (method !== "GET" && method !== "HEAD" && !fromOurPages(headers)) return json(403, { ok: false, error: "That request came from another site.", code: "bad_origin" });
  const user = await getSessionUserFromHeaders(headers);
  if (!user) return json(401, { ok: false, error: "Sign in required", code: "signed_out" });

  let body: unknown = null;
  if (method === "POST") {
    try { body = await event.req.json(); } catch { /* an empty body is refused by the route */ }
  }
  const query = new URLSearchParams(fullPath.includes("?") ? fullPath.slice(fullPath.indexOf("?") + 1) : "");
  let which = rest[1] ?? "";
  try { which = decodeURIComponent(which); } catch { return json(404, { ok: false, error: "Not found", code: "not_found" }); }
  const out = await storeListingsRoute(await getSql(), user.id, method, which, query, body);
  return json(out.status, out.body);
});