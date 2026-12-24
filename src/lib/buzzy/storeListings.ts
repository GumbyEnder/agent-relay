/**
 * The Orchestration Store lists open-source orchestrations — #604 / CR-50.
 *
 * #767 (060e7ed0) removed the money trades from the share chooser and left the
 * listing side unwritten; docs/decisions/CR-50-ORCHESTRATION-STORE.md option (b)
 * is what this file implements: **open source only, and it moves no money.**
 * There is no price, charge, payout or Drops column anywhere (migration 0104
 * pins `terms` to 'open' with a CHECK, and this route never reads a price or a
 * term from the request — a body carrying one is ignored), and a paid tier is a
 * separate future decision that would need its own migration and its own ledger
 * decision. The payout split of the sealed-recipe rail (RECIPE-MARKETPLACE-
 * PROTOCOL.md) is not reused here and must not be: it is somebody else's money.
 *
 *   GET    /api/buzzy/store-listings                 the store front: live listings,
 *                                                    newest first (optionally ?board=<id>)
 *   POST   /api/buzzy/store-listings                 { board, area, examples, confirm:true }
 *                                                    → makes or updates the listing. Without
 *                                                      `confirm: true` nothing is listed.
 *   GET    /api/buzzy/store-listings/<id>            one listing, with its copy
 *   DELETE /api/buzzy/store-listings/<id>            turns it off and empties the copy
 *
 * A listing is built the same way as a page share (0064): a copy made at the
 * moment the person confirms, from their own rows, never from what the browser
 * sends — the area's graph, capped and text-only, with the same discipline. Two
 * rules of the decision memo are enforced here, not just printed:
 *
 *   - "Who it serves stays yours" (whiteboard.js PERSON_WITHHELD): a `person`
 *     card in the area leaves as the withheld note, server-side, whatever the
 *     board holds.
 *   - A stored `share` on an area is a preference, never consent. The first
 *     listing waits for a fresh confirm — the pageShare.ts:269-270 pattern:
 *     "Nothing is listed until you confirm." Copies already opened by others
 *     cannot be recalled; the confirm window says so, in those words.
 *
 * Privacy modes keep their word (mayList below): only Open lists. Advocate and
 * Lockdown refuse and say how to switch; the desktop runtime has no store to
 * list from, like it has no public address to share a page from.
 *
 * One live listing per person, board and area: listing again updates the copy
 * (same id) instead of piling up rows. Turning a listing off sets revoked_at
 * AND empties the copy, so nothing lingers in the table; the store front and
 * search_inspiration read only live rows.
 */
import { randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import { getWhiteboard, ownsBoard, SCRATCH_BOARD } from "./whiteboards";
import type { WhiteboardCard, WhiteboardLink } from "./whiteboards";
import { CONSUMER_HOST_LABEL, DEFAULT_MODE } from "./openBoards";
import { MAX_SNAPSHOT_BYTES } from "./pageShare";

/** Live listings one person may hold at once: the store front is not free storage. */
export const MAX_LIVE_LISTINGS = 50;
/** The area's graph, capped like a page share (the whole discipline travels together). */
export const MAX_LISTING_NODES = 400;
const MAX_LISTING_LINKS = 1000;
const MAX_BODY_CHARS = 2000;
const BOARD_ID = /^[A-Za-z0-9_-]{1,80}$/;
export const LISTING_ID_RE = /^slst_[a-f0-9]{16}$/;

/**
 * The area's geometry, mirrored from the board (whiteboard.js ANCHOR_X/ANCHOR_Y
 * and inArea): a card "is" where its title sits, near the top. The server works
 * out what is inside the area from the person's own rows — never from a list
 * the browser sends.
 */
const ANCHOR_X = 105;
const ANCHOR_Y = 34;
/** The conversation card is the board's own talk, not part of any orchestration. */
const CHAT_CARD_ID = "chat";

/** Said in the confirm window, word for word, and held true here (whiteboard.js keeps the same words). */
export const PERSON_WITHHELD = "Left out when shared: whoever uses this fills in who they are.";

export interface ListingNode {
  id: string;
  kind: string;
  title: string;
  body: string;
  /** A web address (http or https) the card points at. Never a private path of ours. */
  url: string;
  /** The card's place on the board: a listing is the graph the board already draws. */
  x: number;
  y: number;
}
export interface ListingLink { from: string; to: string }
export interface ListingSnapshot {
  v: 1;
  title: string;
  /** A short description: the first card's own words, clipped. */
  about: string;
  listedAt: string;
  nodes: ListingNode[];
  links: ListingLink[];
}

export interface Reply { status: number; body: Record<string, unknown> }
const reply = (status: number, body: Record<string, unknown>): Reply => ({ status, body });

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
function clip(v: unknown, max: number): string {
  return String(v ?? "").split(String.fromCharCode(0)).join("").slice(0, max).replace(LONE_SURROGATE, "�");
}
/** Only a web address survives as a link; a path on this site is somebody's private file. */
function outsideLink(v: unknown): string {
  const s = clip(v, 2048).trim();
  return /^https?:\/\/[^\s<>"']+$/i.test(s) ? s : "";
}
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : "");
const kindOf = (c: WhiteboardCard) => String(c.kind ?? "note");

/**
 * The copy of one area's orchestration, from the person's own rows. A `person`
 * card leaves as the withheld note — "Who it serves stays yours" is enforced
 * here, not just printed in the window.
 */
type Built = { ok: true; snapshot: ListingSnapshot } | { ok: false; status: number; code: string; error: string };

export async function buildListingSnapshot(sql: Sql, userId: string, boardId: string, areaId: string, now = new Date()): Promise<Built> {
  if (!BOARD_ID.test(boardId) || !(await ownsBoard(sql, userId, boardId))) {
    return { ok: false, status: 404, code: "not_your_conversation", error: "That conversation isn't on your account, so there is nothing of it to list." };
  }
  const stored = await getWhiteboard(sql, userId, boardId);
  const raw = (stored?.state?.cards ?? []) as WhiteboardCard[];
  const links = (stored?.state?.links ?? []) as WhiteboardLink[];
  const area = raw.find((c) => String(c.id) === areaId && kindOf(c) === "area");
  if (!area) {
    return { ok: false, status: 404, code: "no_such_area", error: "That area is no longer on the board." };
  }
  const ax = Number(area.x) || 0;
  const ay = Number(area.y) || 0;
  const aw = Number(area.w) || 0;
  const ah = Number(area.h) || 0;
  const members = raw.filter((c) => {
    const id = String(c.id);
    if (id === areaId || id === CHAT_CARD_ID || kindOf(c) === "area") return false;
    // inArea, mirrored: the card's anchor (its title) must sit inside the area.
    const x = (Number(c.x) || 0) + ANCHOR_X;
    const y = (Number(c.y) || 0) + ANCHOR_Y;
    return x >= ax && x <= ax + aw && y >= ay && y <= ay + ah;
  });
  if (!members.length) {
    return { ok: false, status: 409, code: "nothing_to_list", error: "This area has no cards to list yet. Put the orchestration's cards inside it first." };
  }
  const kept = members.slice(0, MAX_LISTING_NODES);
  const ids = new Set(kept.map((c) => String(c.id)));
  const nodes: ListingNode[] = kept
    .map((c) => {
      const id = String(c.id);
      const k = kindOf(c);
      if (k === "person") {
        // "Who it serves stays yours: it's left blank for whoever uses this."
        // Enforced server-side: the person's own words never leave in a listing.
        return { id, kind: "note", title: "Who it serves", body: PERSON_WITHHELD, url: "", x: Number(c.x) || 0, y: Number(c.y) || 0 };
      }
      return {
        id,
        kind: clip(c.kind, 24) || "note",
        title: clip(c.title, 200),
        body: clip(c.body, MAX_BODY_CHARS),
        url: outsideLink(c.url),
        x: Number(c.x) || 0,
        y: Number(c.y) || 0,
      };
    })
    .sort((a, b) => a.y - b.y || a.x - b.x);
  const listingLinks: ListingLink[] = links
    .filter((l) => ids.has(String(l.from)) && ids.has(String(l.to)))
    .slice(0, MAX_LISTING_LINKS)
    .map((l) => ({ from: String(l.from), to: String(l.to) }));
  // A short description: the first card's own words — never the withheld note.
  const aboutSource = nodes.find((c) => c.body && !(c.kind === "note" && c.title === "Who it serves"));
  const snapshot: ListingSnapshot = {
    v: 1,
    title: clip(area.title, 120).trim() || "My orchestration",
    about: clip(aboutSource?.body, 200).trim(),
    listedAt: now.toISOString(),
    nodes,
    links: listingLinks,
  };
  if (JSON.stringify(snapshot).length > MAX_SNAPSHOT_BYTES) {
    return { ok: false, status: 413, code: "too_big", error: "This orchestration is too big to list as one listing. List a smaller area." };
  }
  return { ok: true, snapshot };
}

// ── who may list, and where ───────────────────────────────────────────────

type Gate = { ok: true } | { ok: false; code: string; error: string };
/** Open lists; the desktop runtime has no store to list from; Advocate and Lockdown keep their word. */
export async function mayList(sql: Sql, userId: string, env: Record<string, string | undefined> = process.env): Promise<Gate> {
  const local = (env.BZ_RUNTIME ?? "").trim().toLowerCase() === "local";
  if (local) {
    return { ok: false, code: "not_available_here", error: `The Orchestration Store works on ${CONSUMER_HOST_LABEL}. The desktop app has no store to list from.` };
  }
  const rows = await sql<{ mode: string }>`SELECT mode FROM buzzy_privacy_mode WHERE user_id = ${userId} LIMIT 1`;
  const mode = rows[0]?.mode ?? DEFAULT_MODE;
  if (mode === "advocate") {
    return { ok: false, code: "privacy_advocate", error: "Privacy is set to Advocate, so your work stays private. Switch to Open (the privacy button on the Talk bar) if you want to list this orchestration." };
  }
  if (mode === "lockdown") {
    return { ok: false, code: "privacy_lockdown", error: "Privacy is set to Lockdown, so nothing leaves BeeZilla. Switch to Open (the privacy button on the Talk bar) if you want to list this orchestration." };
  }
  return { ok: true };
}

// ── the routes ────────────────────────────────────────────────────────────

interface Row {
  id: string; user_id: string; board_id: string; area_id: string; terms: string; examples: string;
  title: string | null; about: string | null; card_count: number | string | null;
  created_at: unknown; updated_at: unknown;
}
/**
 * What every answer says about a listing. Never the account it came from: the
 * store lists the work, not the person behind it. The column list is written
 * out where it is used, like pageShare's queries — there is no fragment to
 * reuse, and the SQL is the contract the store front reads.
 */
function listingOf(r: Row, userId: string): Record<string, unknown> {
  return {
    id: r.id,
    boardId: r.board_id,
    areaId: r.area_id,
    title: r.title || "My orchestration",
    about: r.about || "",
    cardCount: Number(r.card_count ?? 0),
    terms: r.terms,
    examples: r.examples,
    listedAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    mine: r.user_id === userId,
  };
}

/**
 * /api/buzzy/store-listings… for a signed-in person (storeListings.nitro.ts
 * checks the session; `rest` is the path after /api/buzzy/store-listings,
 * without a leading slash). Signed in only — there is no public door here; the
 * store is read by people signed in, and by search_inspiration, which reads the
 * live rows itself.
 */
export async function storeListingsRoute(
  sql: Sql,
  userId: string,
  method: string,
  rest: string,
  query: URLSearchParams,
  body: unknown,
  env: Record<string, string | undefined> = process.env,
): Promise<Reply> {
  if (rest === "") {
    // ── the store front: what anyone signed in can open, newest first ──────
    if (method === "GET") {
      const boardQ = query.get("board");
      if (boardQ === null) {
        const rows = await sql<Row>`
          SELECT id, user_id, board_id, area_id, terms, examples,
                 snapshot->>'title' AS title, snapshot->>'about' AS about,
                 jsonb_array_length(COALESCE(snapshot->'nodes', '[]'::jsonb)) AS card_count,
                 created_at, updated_at
          FROM buzzy_store_listings WHERE revoked_at IS NULL
          ORDER BY created_at DESC LIMIT 60`;
        return reply(200, { ok: true, listings: rows.map((r) => listingOf(r, userId)) });
      }
      const boardId = boardOf(boardQ);
      const rows = await sql<Row>`
        SELECT id, user_id, board_id, area_id, terms, examples,
               snapshot->>'title' AS title, snapshot->>'about' AS about,
               jsonb_array_length(COALESCE(snapshot->'nodes', '[]'::jsonb)) AS card_count,
               created_at, updated_at
        FROM buzzy_store_listings WHERE revoked_at IS NULL AND board_id = ${boardId}
        ORDER BY created_at DESC LIMIT 60`;
      return reply(200, { ok: true, listings: rows.map((r) => listingOf(r, userId)) });
    }

    // ── listing: only after the person says yes ────────────────────────────
    if (method === "POST") {
      const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
      // The window's "List it" is the only thing that sends this. A stored
      // `share` on an area is a preference given to a store that did not exist;
      // it is never read as consent to publish. Without the confirm, nothing is
      // listed — the pageShare.ts:269-270 rule, word for word.
      if (b.confirm !== true) {
        return reply(400, { ok: false, error: "Nothing is listed until you confirm.", code: "confirm_needed" });
      }
      const boardId = boardOf(b.board);
      const areaId = clip(b.area, 80).trim();
      if (!areaId) return reply(400, { ok: false, error: "Name the area to list.", code: "area_needed" });
      // Open-source only: the terms are written here, never read from the
      // request. A body carrying a price or a term is ignored — 0104 has no
      // column for money, and nothing here gives it one to land in.
      const examples = b.examples === "yes" || b.examples === "no" ? String(b.examples) : "ask";
      const gate = await mayList(sql, userId, env);
      if (!gate.ok) return reply(409, { ok: false, error: gate.error, code: gate.code });
      const live = await sql<{ n: string | number }>`
        SELECT count(*) AS n FROM buzzy_store_listings
        WHERE user_id = ${userId} AND board_id = ${boardId} AND area_id = ${areaId} AND revoked_at IS NULL`;
      if (!Number(live[0]?.n ?? 0)) {
        const count = await sql<{ n: string | number }>`
          SELECT count(*) AS n FROM buzzy_store_listings WHERE user_id = ${userId} AND revoked_at IS NULL`;
        if (Number(count[0]?.n ?? 0) >= MAX_LIVE_LISTINGS) {
          return reply(429, { ok: false, error: `You already have ${MAX_LIVE_LISTINGS} listings in the store. Turn one off first.`, code: "too_many_listings" });
        }
      }
      const built = await buildListingSnapshot(sql, userId, boardId, areaId);
      if (!built.ok) return reply(built.status, { ok: false, error: built.error, code: built.code });
      const json = JSON.stringify(built.snapshot);
      const id = "slst_" + randomBytes(8).toString("hex");
      // One live listing per person, board and area: listing again updates the
      // copy (same id) instead of piling up rows.
      const rows = await sql<Row & { created: boolean }>`
        INSERT INTO buzzy_store_listings (id, user_id, board_id, area_id, terms, examples, snapshot, bytes)
        VALUES (${id}, ${userId}, ${boardId}, ${areaId}, 'open', ${examples}, ${json}::jsonb, ${json.length})
        ON CONFLICT (user_id, board_id, area_id) WHERE revoked_at IS NULL DO UPDATE
          SET examples = EXCLUDED.examples, snapshot = EXCLUDED.snapshot,
              bytes = EXCLUDED.bytes, updated_at = now()
        RETURNING id, user_id, board_id, area_id, terms, examples,
                  snapshot->>'title' AS title, snapshot->>'about' AS about,
                  jsonb_array_length(COALESCE(snapshot->'nodes', '[]'::jsonb)) AS card_count,
                  created_at, updated_at, (xmax = 0) AS created`;
      const row = rows[0]!;
      // Copying takes a moment. Whoever left Open meanwhile ended what was listed by then, not this one.
      const still = await mayList(sql, userId, env);
      if (!still.ok) {
        await sql`UPDATE buzzy_store_listings SET revoked_at = now(), snapshot = '{}'::jsonb, bytes = 0 WHERE id = ${row.id} AND user_id = ${userId}`;
        return reply(409, { ok: false, error: still.error, code: still.code });
      }
      return reply(row.created ? 201 : 200, { ok: true, created: row.created === true, listing: listingOf(row, userId) });
    }

    return reply(405, { ok: false, error: "Use GET or POST.", code: "method_not_allowed" });
  }

  if (LISTING_ID_RE.test(rest)) {
    // ── opening one listing ────────────────────────────────────────────────
    if (method === "GET") {
      const rows = await sql<Row & { snapshot: unknown }>`
        SELECT id, user_id, board_id, area_id, terms, examples,
               snapshot->>'title' AS title, snapshot->>'about' AS about,
               jsonb_array_length(COALESCE(snapshot->'nodes', '[]'::jsonb)) AS card_count,
               created_at, updated_at, snapshot
        FROM buzzy_store_listings WHERE id = ${rest} AND revoked_at IS NULL LIMIT 1`;
      if (rows[0]) {
        return reply(200, { ok: true, listing: { ...listingOf(rows[0], userId), snapshot: rows[0].snapshot } });
      }
      const gone = await sql<{ id: string }>`
        SELECT id FROM buzzy_store_listings WHERE id = ${rest} AND revoked_at IS NOT NULL LIMIT 1`;
      if (gone.length) {
        return reply(410, { ok: false, error: "The author turned this listing off.", code: "listing_revoked" });
      }
      return reply(404, { ok: false, error: "There is no such listing.", code: "not_found" });
    }

    // ── turning a listing off ──────────────────────────────────────────────
    if (method === "DELETE") {
      // Turned off AND emptied: the copy does not outlive the listing.
      const rows = await sql<{ id: string }>`
        UPDATE buzzy_store_listings SET revoked_at = now(), snapshot = '{}'::jsonb, bytes = 0
        WHERE id = ${rest} AND user_id = ${userId} AND revoked_at IS NULL RETURNING id`;
      return reply(200, { ok: true, revoked: rows.length > 0 });
    }

    return reply(405, { ok: false, error: "Use GET or DELETE.", code: "method_not_allowed" });
  }

  return reply(404, { ok: false, error: "There is no such listing.", code: "not_found" });
}

function boardOf(raw: unknown): string {
  const s = typeof raw === "string" ? raw.trim() : "";
  return BOARD_ID.test(s) ? s : SCRATCH_BOARD;
}