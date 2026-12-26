/**
 * /api/buzzy/video-books — a person's video books (videoBookJob.ts, docs/beezilla/VIDEO-BOOK.md).
 *
 *   GET  /api/buzzy/video-books                  → { ok, books: [summary…] }   (theirs, newest first)
 *   GET  /api/buzzy/video-books?session=<id>     → { ok, books: [summary…] }   (made in one conversation)
 *   GET  /api/buzzy/video-books/<id>             → { ok, book: summary }        (what the board and Talk poll)
 *   GET  /api/buzzy/video-books/<id>/timeline    → { ok, timeline }             (what the player plays)
 *   GET  /api/buzzy/video-books/<id>/captions.vtt → text/vtt                   (the captions, a separate track)
 *   POST /api/buzzy/video-books/<id>             → { action: "stop" | "keep-going" | "add" | "pictures", dollars? }
 *
 * Owner-only: every read and every action checks the book is the signed-in person's. "add" raises the
 * budget by an amount the person chose (a button they pressed: "Add $10 more"); nothing else can.
 */
import { defineEventHandler, getMethod, readBody } from "h3";
import { getSessionUserFromHeaders } from "@/lib/auth/verify.server";
import { getSql } from "@/lib/db";
import { getBrandKit } from "./profile";
import { buildTimeline, toVtt } from "./videoBook";
import { addPictures, bookSummary, getBook, kick, listBooks, noteFromPerson, rememberFilm, resumeBooks, resumeOnce } from "./videoBookJob";

/** Their press of a button after seeing a finished scene: make the rest, not just the preview. */
async function restApproved(sql: Awaited<ReturnType<typeof getSql>>, id: string, userId: string): Promise<void> {
  await sql`UPDATE buzzy_video_books SET data = data - 'previewFirst' - 'previewHeld'
    WHERE id = ${id} AND user_id = ${userId} AND data->>'previewHeld' = 'true'`;
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

function headersFromEvent(event: any): Headers {
  const rawHeaders = event.node?.req?.headers ?? event.req?.headers;
  if (rawHeaders instanceof Headers) return rawHeaders;
  const init: [string, string][] = Object.entries(
    (rawHeaders ?? {}) as Record<string, string | string[] | undefined>,
  ).map(([k, v]) => [k, Array.isArray(v) ? v.join(", ") : (v ?? "")]);
  return new Headers(init);
}

const BOOK_ID = /^vb_[A-Za-z0-9]{6,20}$/;
const SESSION = /^[A-Za-z0-9_-]{1,80}$/;

export default defineEventHandler(async (event: any) => {
  const method = getMethod(event);
  const user = await getSessionUserFromHeaders(headersFromEvent(event));
  if (!user) return json(401, { ok: false, error: "Sign in required", code: "signed_out" });
  resumeOnce();
  const fullPath = String(event.path ?? "");
  const [pathOnly, qs = ""] = fullPath.split("?");
  const parts = pathOnly!.replace(/^\/api\/buzzy\/video-books\/?/, "").split("/").filter(Boolean);
  const params = new URLSearchParams(qs);
  const sql = await getSql();

  if (!parts.length) {
    if (method !== "GET") return json(405, { ok: false, error: "method not allowed" });
    void resumeBooks(sql, user.id).catch(() => undefined);
    const session = params.get("session");
    if (session && !SESSION.test(session)) return json(400, { ok: false, error: "bad session", code: "bad_request" });
    const rows = await listBooks(sql, user.id, session ?? undefined);
    const books = await Promise.all(rows.map((r) => bookSummary(sql, r)));
    return json(200, { ok: true, books });
  }

  const id = parts[0]!;
  if (!BOOK_ID.test(id)) return json(404, { ok: false, error: "No such video book", code: "not_found" });
  const row = await getBook(sql, id, user.id);
  if (!row) return json(404, { ok: false, error: "No such video book", code: "not_found" });

  if (method === "GET" && parts.length === 1) {
    void resumeBooks(sql, user.id).catch(() => undefined);
    return json(200, { ok: true, book: await bookSummary(sql, row) });
  }
  if (method === "GET" && parts[1] === "timeline") {
    const kit = await getBrandKit(sql, user.id).catch(() => null);
    const accent = kit?.colors?.[0];
    const timeline = buildTimeline(row.id, row.data, accent ? { accent } : {}, kit?.bodyFont || "Inter");
    return json(200, { ok: true, timeline });
  }
  if (method === "GET" && parts[1] === "captions.vtt") {
    const timeline = buildTimeline(row.id, row.data);
    return new Response(toVtt(timeline.captions), {
      status: 200,
      headers: {
        "content-type": "text/vtt; charset=utf-8",
        "content-disposition": `attachment; filename="${(row.data.brief.title || "video-book").replace(/[^\w -]+/g, "").slice(0, 80) || "video-book"}.vtt"`,
        "cache-control": "no-store",
      },
    });
  }
  if (method === "POST" && parts.length === 1) {
    const body = (await readBody(event).catch(() => ({}))) as Record<string, unknown>;
    const action = String(body.action ?? "");
    // The price is still open: a button that carries on takes the first way at its price, nothing else starts it.
    if (row.data.offer && action !== "stop") {
      if (action !== "keep-going") return json(409, { ok: false, error: "Pick how to make it first, in the conversation where you asked for it.", code: "pick_first" });
      await noteFromPerson(sql, row, "go ahead");
      const begun = await getBook(sql, id, user.id);
      return json(200, { ok: true, book: begun ? await bookSummary(sql, begun) : null });
    }
    if (action === "film") {
      return (await rememberFilm(sql, row, Number(body.asset), String(body.version ?? ""))) ? json(200, { ok: true }) : json(400, { ok: false, error: "That file isn't this book's film.", code: "bad_film" });
    } else if (action === "stop") {
      await sql`UPDATE buzzy_video_books SET status = 'stopped', updated_at = now() WHERE id = ${id} AND user_id = ${user.id} AND status IN ('running', 'held')`;
    } else if (action === "keep-going") {
      await restApproved(sql, id, user.id);
      await sql`UPDATE buzzy_video_books SET status = 'running', held_for = NULL, resume_at = NULL, error = NULL, updated_at = now()
        WHERE id = ${id} AND user_id = ${user.id} AND status IN ('stopped', 'held', 'failed')`;
      kick(id);
    } else if (action === "pictures") {
      // A book made sound only gets its pictures (their own press, on a button that names the amount).
      await restApproved(sql, id, user.id);
      if (!(await addPictures(sql, (await getBook(sql, id, user.id))!))) return json(409, { ok: false, error: "Pictures can't be added to this book right now.", code: "no_pictures" });
      kick(id);
    } else if (action === "add") {
      // Their own choice, pressed on a button that names the amount: the only other way a budget grows.
      const add = Number(body.dollars);
      if (!Number.isFinite(add) || add < 1 || add > 10_000) return json(400, { ok: false, error: "Say how much to add, between $1 and $10,000.", code: "bad_amount" });
      const base = row.budget_cents ?? 0;
      await restApproved(sql, id, user.id);
      await sql`UPDATE buzzy_video_books SET budget_cents = ${base + Math.round(add * 100)}, status = CASE WHEN status IN ('held', 'stopped') THEN 'running' ELSE status END,
        held_for = CASE WHEN status IN ('held', 'stopped') THEN NULL ELSE held_for END, updated_at = now()
        WHERE id = ${id} AND user_id = ${user.id}`;
      kick(id);
    } else {
      return json(400, { ok: false, error: "Unknown action", code: "bad_request" });
    }
    const after = await getBook(sql, id, user.id);
    return json(200, { ok: true, book: after ? await bookSummary(sql, after) : null });
  }
  return json(405, { ok: false, error: "method not allowed" });
});
