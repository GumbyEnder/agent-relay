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
import { fromOurPages } from "./door";
import { fileHeaders, isFilePath, openBoardsRoute, readFile } from "./openBoards";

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

  const headers = headersFromEvent(event);
  if (method !== "GET" && method !== "HEAD" && !fromOurPages(headers)) return json(403, { ok: false, error: "That request came from another site.", code: "bad_origin" });
  const user = await getSessionUserFromHeaders(headers);
  if (!user) return json(401, { ok: false, error: "Sign in required", code: "signed_out" });

  let which = rest[1] ?? "";
  try { which = decodeURIComponent(which); } catch { return json(404, { ok: false, error: "Not found", code: "not_found" }); }

  // The work on a shared board (a picture, a song, a 3D model): served as the file itself,
  // only while it is on a board that is shared, or in a change sent to or by this person.
  if (isFilePath(which)) {
    if (method !== "GET" && method !== "HEAD") return json(405, { ok: false, error: "Use GET.", code: "method_not_allowed" });
    const f = await readFile(await getSql(), user.id, which);
    if (!f.body) return json(f.status, { ok: false, error: f.error ?? "That file isn't shared.", code: "not_shared" });
    const size = f.body.byteLength;
    const headers: Record<string, string> = { ...fileHeaders(f), "accept-ranges": "bytes" };
    // A song or a video is asked for in pieces by Safari and iPhones: answer the piece.
    const range = /^bytes=(\d*)-(\d*)$/.exec(String(event.req?.headers?.get?.("range") ?? event.node?.req?.headers?.range ?? ""));
    if (range && (range[1] || range[2])) {
      const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
      let end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (!range[1]) end = size - 1;
      if (start >= size || start > end) {
        return new Response(null, { status: 416, headers: { "content-range": `bytes */${size}` } });
      }
      const part = f.body.subarray(start, end + 1);
      return new Response(method === "HEAD" ? null : (part as unknown as BodyInit), {
        status: 206,
        headers: { ...headers, "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(part.byteLength) },
      });
    }
    return new Response(method === "HEAD" ? null : (f.body as unknown as BodyInit), { status: 200, headers: { ...headers, "content-length": String(size) } });
  }

  let body: unknown = null;
  if (method === "POST") {
    try { body = await event.req.json(); } catch { /* an empty body is fine for these */ }
  }
  const before = new URLSearchParams((event.path ?? "").split("?")[1] ?? "").get("before") ?? "";
  const out = await openBoardsRoute(await getSql(), user.id, method, which, body, process.env, before);
  return json(out.status, out.body);
});
