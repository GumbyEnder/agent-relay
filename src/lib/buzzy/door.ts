/**
 * The same doorway for every small API of BeeZilla's: who is signed in, what they sent, and an
 * answer in JSON. Each one used to carry its own copy of these forty lines (openBoards.nitro.ts,
 * pageShare.nitro.ts, …); new ones say only what they do.
 *
 * A route is a plain function (sql, userId, method, rest, body, query) → { status, body }, so a test
 * calls it without a server. `rest` is the path after the base, without slashes at either end.
 */
import { defineEventHandler, getMethod } from "h3";
import { getSessionUserFromHeaders } from "@/lib/auth/verify.server";
import { getSql, type Sql } from "@/lib/db";

export interface Reply { status: number; body: Record<string, unknown> }
export const reply = (status: number, body: Record<string, unknown>): Reply => ({ status, body });
export const said = (status: number, code: string, error: string, more: Record<string, unknown> = {}): Reply =>
  reply(status, { ok: false, code, error, ...more });
export const notFound = (): Reply => said(404, "not_found", "There is nothing here.");
export const wrongMethod = (m: string): Reply => said(405, "method_not_allowed", `Use ${m}.`);

export type PersonRoute = (sql: Sql, userId: string, method: string, rest: string, body: Record<string, unknown>, query: URLSearchParams) => Promise<Reply>;

export const answerJson = (r: Reply): Response =>
  new Response(JSON.stringify(r.body), { status: r.status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

/** h3 gives node headers; the auth helper wants a Headers. */
export function headersOf(event: { req?: { headers?: unknown }; node?: { req?: { headers?: Record<string, string | string[] | undefined> } } }): Headers {
  const web = event.req?.headers;
  if (web instanceof Headers) return web;
  const raw = event.node?.req?.headers ?? (web as Record<string, string | string[] | undefined>) ?? {};
  return new Headers(Object.entries(raw).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v ?? "")] as [string, string]));
}

const MAX_BODY = 600_000;
export async function bodyOf(event: { req: { text: () => Promise<string> } }, method: string): Promise<Record<string, unknown> | null> {
  if (method === "GET" || method === "HEAD") return {};
  const text = await event.req.text();
  if (!text) return {};
  if (text.length > MAX_BODY) return null;
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch { return null; }
}

/** A handler for `base` and everything under it, for someone who is signed in. */
export function personDoor(base: string, route: PersonRoute) {
  return defineEventHandler(async (event) => {
    const method = getMethod(event);
    const url = new URL(event.path ?? "/", "http://bz.invalid");
    let path = url.pathname;
    try { path = decodeURIComponent(path); } catch { return answerJson(notFound()); }
    path = path.replace(/\/+$/, "");
    if (path !== base && !path.startsWith(base + "/")) return answerJson(notFound());
    const user = await getSessionUserFromHeaders(headersOf(event as never));
    if (!user) return answerJson(said(401, "signed_out", "Sign in first."));
    const body = await bodyOf(event as never, method);
    if (!body) return answerJson(said(400, "bad_body", "That couldn't be read."));
    return answerJson(await route(await getSql(), user.id, method, path.slice(base.length).replace(/^\/+/, ""), body, url.searchParams));
  });
}
