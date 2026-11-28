/**
 * What the privacy modes do with boards — Open shares, Advocate looks out for you.
 *
 * Owner, 2026-11-28 (the words each mode's description now says, and what it must do):
 *   "The tooltip for advocacy mode. Should be, BZilla looks for opportunities. for
 *    collaboration between your account and others to your benefit.
 *    Lockdown: Beezilla goes the extra mile to protect your data. no web lookups, and no
 *    music, picture or 3D makers. The Inspiration wall is hidden. But your messages still
 *    reach the AI provider that answers you; that is how the website works.
 *    Open: Your boards and work are shared with everyone so they can build on your work and
 *    send you back positive changes.
 *    You should also update them to work like that"
 *
 * OPEN — "shared with everyone so they can build on your work and send you back positive
 * changes":
 *   - While a person is in Open AND said yes to sharing (open_since, set only by the window's
 *     "Yes, share my boards"), every board of theirs with something on it is readable by
 *     everyone signed in to BeeZilla. Read live from their rows: what they change shows, and
 *     leaving Open stops it at once. What is shown is text: each card's kind, title, notes and
 *     web link, and the lines between cards. Never a private path of ours (a picture's or a
 *     song's file shows by its name only), a drawing, a node's settings, a thumbnail, an id of
 *     the account, or the conversation.
 *   - "Build on it" copies that board into a new conversation in the builder's own account,
 *     and remembers what it was copied from.
 *   - "Send back my changes" offers the board's owner what the builder ADDED or IMPROVED
 *     since (removals are never sent: nothing of theirs can be taken away by an offer). It
 *     waits for the owner, who sees exactly what would change and chooses Accept or Decline.
 *     Accept adds it to their board and keeps the board as it was in its history.
 *
 * ADVOCATE — "looks for opportunities for collaboration between your account and others to
 * your benefit": the person's own work stays private; BeeZilla compares it, on this server,
 * with the boards people share openly and shows the ones that could help, with the words they
 * share ("You both work on…") and Build on it. Nothing of the person's is sent anywhere or
 * shown to anyone to do this.
 *
 * LOCKDOWN: nothing here works in Lockdown except reading and answering changes already sent
 * to you; the Inspiration wall (where this lives) is hidden.
 *
 * The desktop app (BZ_RUNTIME=local) has no one to share with: it says so.
 *
 *   GET  /api/buzzy/open-boards                              boards shared by people in Open
 *   GET  /api/buzzy/open-boards/<handle>/<board>             one shared board, read only
 *   POST /api/buzzy/open-boards/<handle>/<board>/build       build on it (a copy in my account)
 *   GET  /api/buzzy/open-boards/builds                       boards I built on
 *   POST /api/buzzy/open-boards/builds/<buildId>/send        send back my changes { note? }
 *   GET  /api/buzzy/open-boards/changes                      changes sent to me, and by me
 *   GET  /api/buzzy/open-boards/changes/<id>                 one, with exactly what it changes
 *   POST /api/buzzy/open-boards/changes/<id>/accept          add them to my board
 *   POST /api/buzzy/open-boards/changes/<id>/decline
 *   GET  /api/buzzy/open-boards/opportunities                Advocate: work that could help me
 */
import { randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import { cleanWhiteboard, getWhiteboard, VERSIONS_KEPT, VERSIONS_MAX_DAYS, type CleanBoard, type WhiteboardState } from "./whiteboards";

export type PrivacyMode = "advocate" | "lockdown" | "open";
export const MODES: readonly PrivacyMode[] = ["advocate", "lockdown", "open"];
/** Every deployment starts on Advocate: nobody shares until they say yes. */
export const DEFAULT_MODE: PrivacyMode = "advocate";

/** How many shared boards one list shows, newest first. */
export const LIST_MAX = 60;
/** Boards one person may build on in all. A build is a new conversation; this is plenty. */
export const MAX_BUILDS = 500;
/** Offers waiting for one owner at once, from everyone. */
export const MAX_WAITING_TO_ONE = 100;
/** One offer holds at most this much. */
export const MAX_ADDED = 100;
export const MAX_IMPROVED = 100;
export const MAX_NEW_LINES = 200;
export const MAX_NOTE = 500;
/** Opportunities shown at once, and what they are chosen from. */
export const OPPORTUNITIES_MAX = 5;
const OPPORTUNITY_POOL = 300;

const BOARD_ID = /^[A-Za-z0-9_-]{1,80}$/;
const HANDLE_RE = /^oh_[a-f0-9]{20}$/;
const BUILD_RE = /^bb_[a-f0-9]{16}$/;
const CHANGE_RE = /^bc_[a-f0-9]{16}$/;

export interface Reply { status: number; body: Record<string, unknown> }
const reply = (status: number, body: Record<string, unknown>): Reply => ({ status, body });
const hex = (bytes: number) => randomBytes(bytes).toString("hex");
const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : "");
const isLocal = (env: Record<string, string | undefined>) => (env.BZ_RUNTIME ?? "").trim().toLowerCase() === "local";

// ── words said to people ─────────────────────────────────────────────────

/** Said in the privacy control, word for word, and held true by test-open-boards.ts. */
export const MODE_WORDS: Record<PrivacyMode, string> = {
  advocate: "BeeZilla looks for opportunities for collaboration between your account and others, to your benefit.",
  lockdown:
    "BeeZilla goes the extra mile to protect your data: no web lookups, and no music, picture or 3D makers. " +
    "The Inspiration wall is hidden. But your messages still reach the AI provider that answers you; that is how the website works.",
  open: "Your boards and work are shared with everyone, so they can build on your work and send you back positive changes.",
};
export const CONFIRM_OPEN =
  "Everyone signed in to BeeZilla will be able to see your boards, build on them, and send you changes. " +
  "Nothing of yours changes unless you accept it. Leave Open any time and sharing stops at once.";
const SAYS = {
  lockdown: "Lockdown is on, so this is off. The privacy button on the Talk bar switches it back.",
  local: "Sharing boards works on beezilla.net. The desktop app has no one to share with.",
  notShared: "That board isn't shared. Its owner may have left Open.",
  confirm: "Open shares your boards with everyone. Nothing is shared until you say yes.",
};

// ── the person's mode ────────────────────────────────────────────────────

export interface ModeState { mode: PrivacyMode; saved: boolean; sharing: boolean; openSince: string; handle: string }

export async function readMode(sql: Sql, userId: string): Promise<ModeState> {
  const rows = await sql<{ mode: string; open_since: unknown; open_handle: string | null }>`
    SELECT mode, open_since, open_handle FROM buzzy_privacy_mode WHERE user_id = ${userId} LIMIT 1`;
  const r = rows[0];
  const mode = (r && (MODES as readonly string[]).includes(r.mode) ? r.mode : DEFAULT_MODE) as PrivacyMode;
  const sharing = mode === "open" && !!r?.open_since;
  return { mode, saved: !!r, sharing, openSince: sharing ? iso(r!.open_since) : "", handle: r?.open_handle ?? "" };
}

/**
 * PUT /api/buzzy/privacy. Open asks first: without `confirm: true` it is refused and
 * nothing changes. Any other mode stops sharing at once (open_since is cleared).
 */
export async function setMode(sql: Sql, userId: string, body: unknown): Promise<Reply> {
  const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const mode = b.mode;
  if (mode !== "advocate" && mode !== "lockdown" && mode !== "open") {
    return reply(400, { ok: false, error: "mode must be advocate, lockdown or open", code: "bad_mode" });
  }
  if (mode === "open") {
    if (b.confirm !== true) {
      const now = await readMode(sql, userId);
      return reply(409, { ok: false, error: SAYS.confirm, code: "confirm_needed", confirm: CONFIRM_OPEN, mode: now.mode });
    }
    const handle = "oh_" + hex(10);
    await sql`
      INSERT INTO buzzy_privacy_mode (user_id, mode, open_since, open_handle, updated_at)
      VALUES (${userId}, 'open', now(), ${handle}, now())
      ON CONFLICT (user_id) DO UPDATE SET mode = 'open',
        open_since = COALESCE(buzzy_privacy_mode.open_since, now()),
        open_handle = COALESCE(buzzy_privacy_mode.open_handle, EXCLUDED.open_handle),
        updated_at = now()`;
    const now = await readMode(sql, userId);
    return reply(200, { ok: true, mode: "open", sharing: now.sharing, openSince: now.openSince });
  }
  await sql`
    INSERT INTO buzzy_privacy_mode (user_id, mode, open_since, updated_at) VALUES (${userId}, ${mode}, NULL, now())
    ON CONFLICT (user_id) DO UPDATE SET mode = EXCLUDED.mode, open_since = NULL, updated_at = now()`;
  return reply(200, { ok: true, mode, sharing: false });
}

/** GET /api/buzzy/privacy. */
export async function getModeReply(sql: Sql, userId: string): Promise<Reply> {
  const m = await readMode(sql, userId);
  return reply(200, { ok: true, mode: m.mode, saved: m.saved, defaultMode: DEFAULT_MODE, sharing: m.sharing, openSince: m.openSince, words: MODE_WORDS, confirm: CONFIRM_OPEN });
}

// ── what a shared board shows ────────────────────────────────────────────

export interface OpenCard { id: string; kind: string; title: string; body: string; url: string; x: number; y: number; w?: number; h?: number }
export interface OpenLine { from: string; to: string; label?: string }
export interface OpenState { cards: OpenCard[]; lines: OpenLine[] }

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
function clip(v: unknown, max: number): string {
  return String(v ?? "").split(String.fromCharCode(0)).join("").slice(0, max).replace(LONE_SURROGATE, "�");
}
function num(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(-1e7, Math.min(1e7, n)) : 0;
}
/** Only a web address survives; a path on this site is somebody's private file. */
function outsideLink(v: unknown): string {
  const s = clip(v, 2048).trim();
  return /^https?:\/\/[^\s<>"']+$/i.test(s) ? s : "";
}

/** The text of a board anyone may see: no private paths, drawings, node settings or ids of the account. */
export function openStateOf(state: Partial<WhiteboardState> | null | undefined): OpenState {
  const raw = Array.isArray(state?.cards) ? state!.cards : [];
  const cards: OpenCard[] = [];
  for (const c of raw.slice(0, 400)) {
    const id = clip(c.id, 40);
    if (!id) continue;
    const card: OpenCard = {
      id,
      kind: clip(c.kind, 24) || "note",
      title: clip(c.title, 200),
      body: clip(c.body, 4000),
      url: outsideLink(c.url),
      x: num(c.x),
      y: num(c.y),
    };
    if (c.w !== undefined) card.w = num(c.w);
    if (c.h !== undefined) card.h = num(c.h);
    // A node's notes are written from its settings (boardNodes.ts) and keep no secret, but
    // its settings themselves stay with the owner.
    cards.push(card);
  }
  const ids = new Set(cards.map((c) => c.id));
  const links = Array.isArray(state?.links) ? state!.links : [];
  const lines: OpenLine[] = [];
  for (const l of links.slice(0, 1000)) {
    const from = clip(l.from, 40);
    const to = clip(l.to, 40);
    if (!ids.has(from) || !ids.has(to)) continue;
    const line: OpenLine = { from, to };
    const label = clip(l.label, 40);
    if (label) line.label = label;
    lines.push(line);
  }
  return { cards, lines };
}

/** A name to show for someone who shares: the first word of their name, never an email. */
export function shownName(name: unknown): string {
  const s = clip(name, 120).trim();
  if (!s || s.includes("@")) return "A BeeZilla member";
  return s.split(/\s+/)[0]!.slice(0, 24);
}

function titleFor(sessionTitle: unknown, cards: OpenCard[]): string {
  const t = clip(sessionTitle, 120).trim();
  if (t && !/^new session$/i.test(t)) return t;
  return cards.find((c) => c.title.trim())?.title.trim().slice(0, 80) || "Idea Board";
}

// ── who may ──────────────────────────────────────────────────────────────

type Gate = { ok: true; mode: ModeState } | { ok: false; reply: Reply };
async function viewerGate(sql: Sql, userId: string, env: Record<string, string | undefined>): Promise<Gate> {
  if (isLocal(env)) return { ok: false, reply: reply(409, { ok: false, error: SAYS.local, code: "not_available_here" }) };
  const mode = await readMode(sql, userId);
  if (mode.mode === "lockdown") return { ok: false, reply: reply(403, { ok: false, error: SAYS.lockdown, code: "privacy_lockdown" }) };
  return { ok: true, mode };
}

interface SharedRow {
  user_id: string;
  session_id: string;
  state: unknown;
  rev: number | string;
  updated_at: unknown;
  open_handle: string;
  name: string | null;
  title: string | null;
}
const stateOf = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v) as WhiteboardState;

/** Boards shared right now, newest first. Only people in Open who said yes. */
async function sharedRows(sql: Sql, limit: number, exceptUser = ""): Promise<SharedRow[]> {
  return sql<SharedRow>`
    SELECT w.user_id, w.session_id, w.state, w.rev, w.updated_at, p.open_handle, u.name, s.title
    FROM buzzy_whiteboards w
    JOIN buzzy_privacy_mode p ON p.user_id = w.user_id AND p.mode = 'open' AND p.open_since IS NOT NULL AND p.open_handle IS NOT NULL
    LEFT JOIN buzzy_sessions s ON s.id = w.session_id AND s.user_id = w.user_id
    LEFT JOIN "user" u ON u.id = w.user_id
    WHERE w.card_count > 0 AND w.user_id <> ${exceptUser}
    ORDER BY w.updated_at DESC
    LIMIT ${limit}`;
}

async function sharedOne(sql: Sql, handle: string, boardId: string): Promise<SharedRow | null> {
  if (!HANDLE_RE.test(handle) || !BOARD_ID.test(boardId)) return null;
  const rows = await sql<SharedRow>`
    SELECT w.user_id, w.session_id, w.state, w.rev, w.updated_at, p.open_handle, u.name, s.title
    FROM buzzy_privacy_mode p
    JOIN buzzy_whiteboards w ON w.user_id = p.user_id AND w.session_id = ${boardId}
    LEFT JOIN buzzy_sessions s ON s.id = w.session_id AND s.user_id = w.user_id
    LEFT JOIN "user" u ON u.id = w.user_id
    WHERE p.open_handle = ${handle} AND p.mode = 'open' AND p.open_since IS NOT NULL AND w.card_count > 0
    LIMIT 1`;
  return rows[0] ?? null;
}

function summaryOf(r: SharedRow, viewerId: string) {
  const open = openStateOf(stateOf(r.state));
  return {
    handle: r.open_handle,
    board: r.session_id,
    title: titleFor(r.title, open.cards),
    owner: shownName(r.name),
    cards: open.cards.length,
    titles: open.cards.map((c) => c.title.trim()).filter(Boolean).slice(0, 4),
    updatedAt: iso(r.updated_at),
    mine: r.user_id === viewerId,
  };
}

// ── build on it ──────────────────────────────────────────────────────────

async function buildOn(sql: Sql, userId: string, handle: string, boardId: string): Promise<Reply> {
  const src = await sharedOne(sql, handle, boardId);
  if (!src) return reply(404, { ok: false, error: SAYS.notShared, code: "not_shared" });
  if (src.user_id === userId) return reply(409, { ok: false, error: "That board is already yours.", code: "already_yours" });
  const count = await sql<{ n: string | number }>`SELECT count(*) AS n FROM buzzy_board_builds WHERE user_id = ${userId}`;
  if (Number(count[0]?.n ?? 0) >= MAX_BUILDS) {
    return reply(429, { ok: false, error: `You have built on ${MAX_BUILDS} boards already.`, code: "too_many_builds" });
  }
  const open = openStateOf(stateOf(src.state));
  const sourceTitle = titleFor(src.title, open.cards);
  const clean = cleanWhiteboard({
    v: 2,
    cards: open.cards,
    links: open.lines.map((l, i) => ({ id: "l" + i + "_" + hex(3), from: l.from, to: l.to, ...(l.label ? { label: l.label } : {}) })),
    view: { x: 0, y: 0, z: 1 },
  });
  if (!clean.ok) return reply(clean.status, { ok: false, error: clean.error, code: clean.code });
  const sessionId = `sess_${hex(10)}`;
  const title = clip("Built on: " + sourceTitle, 120);
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${sessionId}, ${userId}, ${title})`;
  const json = JSON.stringify(clean.state);
  await sql`
    INSERT INTO buzzy_whiteboards (user_id, session_id, state, rev, card_count, bytes)
    VALUES (${userId}, ${sessionId}, ${json}::jsonb, 1, ${clean.cards}, ${clean.bytes})`;
  await insertVersion(sql, userId, sessionId, 1, json, clean);
  const id = "bb_" + hex(8);
  const sourceJson = JSON.stringify(open);
  await sql`
    INSERT INTO buzzy_board_builds (id, user_id, board_id, source_user_id, source_board_id, source_title, source_rev, source_state)
    VALUES (${id}, ${userId}, ${sessionId}, ${src.user_id}, ${src.session_id}, ${sourceTitle}, ${Number(src.rev)}, ${sourceJson}::jsonb)`;
  return reply(201, { ok: true, build: { id, board: sessionId, title, sourceTitle, owner: shownName(src.name) } });
}

/** A new history entry for a board (never folded into the one before it). */
async function insertVersion(sql: Sql, userId: string, boardId: string, rev: number, json: string, board: CleanBoard): Promise<void> {
  await sql`
    INSERT INTO buzzy_whiteboard_versions (user_id, session_id, rev, state, card_count, bytes, titles, reason)
    VALUES (${userId}, ${boardId}, ${rev}, ${json}::jsonb, ${board.cards}, ${board.bytes}, ${board.titles}, 'save')`;
  await sql`
    DELETE FROM buzzy_whiteboard_versions
    WHERE user_id = ${userId} AND session_id = ${boardId}
      AND (saved_at < now() - ${VERSIONS_MAX_DAYS}::int * interval '1 day'
           OR id NOT IN (SELECT id FROM buzzy_whiteboard_versions
                         WHERE user_id = ${userId} AND session_id = ${boardId}
                         ORDER BY id DESC LIMIT ${VERSIONS_KEPT}))`;
}

// ── send back my changes ─────────────────────────────────────────────────

export interface Improved { id: string; before: { title: string; body: string; url: string }; after: { title: string; body: string; url: string } }
export interface Offer { added: OpenCard[]; improved: Improved[]; lines: OpenLine[] }

/** What the builder added or improved since the copy. Removals are never part of it. */
export function positiveChanges(base: OpenState, now: OpenState): Offer {
  const before = new Map(base.cards.map((c) => [c.id, c]));
  const added: OpenCard[] = [];
  const improved: Improved[] = [];
  for (const c of now.cards) {
    const b = before.get(c.id);
    if (!b) {
      if (c.title.trim() || c.body.trim() || c.url) added.push(c);
      continue;
    }
    if (b.title !== c.title || b.body !== c.body || b.url !== c.url) {
      // Emptying a card takes something away: that is not sent.
      if (!c.title.trim() && !c.body.trim() && !c.url) continue;
      improved.push({ id: c.id, before: { title: b.title, body: b.body, url: b.url }, after: { title: c.title, body: c.body, url: c.url } });
    }
  }
  const known = new Set([...base.cards.map((c) => c.id), ...added.map((c) => c.id)]);
  const had = new Set(base.lines.map((l) => l.from + "\u0000" + l.to));
  const lines = now.lines.filter((l) => known.has(l.from) && known.has(l.to) && !had.has(l.from + "\u0000" + l.to));
  return { added: added.slice(0, MAX_ADDED), improved: improved.slice(0, MAX_IMPROVED), lines: lines.slice(0, MAX_NEW_LINES) };
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
export function summarise(o: Offer): string {
  const names = (list: string[]) => {
    const shown = list.map((t) => t.trim()).filter(Boolean).slice(0, 3).map((t) => (t.length > 40 ? t.slice(0, 39) + "…" : t));
    return shown.length ? ` (${shown.join(", ")}${list.length > shown.length ? ", …" : ""})` : "";
  };
  const parts: string[] = [];
  if (o.added.length) parts.push(`added ${plural(o.added.length, "card")}${names(o.added.map((c) => c.title))}`);
  if (o.improved.length) parts.push(`improved ${plural(o.improved.length, "card")}${names(o.improved.map((c) => c.after.title || c.before.title))}`);
  if (o.lines.length) parts.push(`drew ${plural(o.lines.length, "new line")}`);
  const s = parts.join(", ").replace(/, ([^,]*)$/, " and $1");
  return s ? s[0]!.toUpperCase() + s.slice(1) + "." : "";
}

interface BuildRow {
  id: string;
  user_id: string;
  board_id: string;
  source_user_id: string;
  source_board_id: string;
  source_title: string;
  source_state: unknown;
  created_at: unknown;
}

async function sendBack(sql: Sql, userId: string, buildId: string, body: unknown): Promise<Reply> {
  if (!BUILD_RE.test(buildId)) return reply(404, { ok: false, error: "There is no such board you built on.", code: "not_found" });
  const rows = await sql<BuildRow>`SELECT * FROM buzzy_board_builds WHERE id = ${buildId} AND user_id = ${userId} LIMIT 1`;
  const build = rows[0];
  if (!build) return reply(404, { ok: false, error: "There is no such board you built on.", code: "not_found" });
  const owner = await readMode(sql, build.source_user_id);
  if (!owner.sharing) {
    return reply(409, { ok: false, error: "Its owner stopped sharing, so changes can't be sent to them now.", code: "not_shared_any_more" });
  }
  const mine = await getWhiteboard(sql, userId, build.board_id);
  const base = (typeof build.source_state === "string" ? JSON.parse(build.source_state) : build.source_state) as OpenState;
  const offer = positiveChanges(base, openStateOf(mine?.state));
  const summary = summarise(offer);
  if (!summary) {
    return reply(409, { ok: false, error: "You haven't added or improved anything on this board yet.", code: "nothing_to_send" });
  }
  const waiting = await sql<{ n: string | number }>`
    SELECT count(*) AS n FROM buzzy_board_changes WHERE to_user_id = ${build.source_user_id} AND status = 'waiting' AND build_id <> ${buildId}`;
  if (Number(waiting[0]?.n ?? 0) >= MAX_WAITING_TO_ONE) {
    return reply(429, { ok: false, error: "Its owner has too many changes waiting already. Try again later.", code: "too_many_waiting" });
  }
  const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const note = clip(b.note, MAX_NOTE).trim();
  const json = JSON.stringify(offer);
  const id = "bc_" + hex(8);
  // One waiting offer per build: sending again replaces what is waiting.
  const saved = await sql<{ id: string; status: string; created_at: unknown }>`
    INSERT INTO buzzy_board_changes (id, build_id, from_user_id, from_board_id, to_user_id, to_board_id, changes, summary, note)
    VALUES (${id}, ${buildId}, ${userId}, ${build.board_id}, ${build.source_user_id}, ${build.source_board_id}, ${json}::jsonb, ${summary}, ${note})
    ON CONFLICT (build_id) WHERE status = 'waiting' DO UPDATE
      SET changes = EXCLUDED.changes, summary = EXCLUDED.summary, note = EXCLUDED.note, updated_at = now()
    RETURNING id, status, created_at`;
  return reply(201, { ok: true, change: { id: saved[0]!.id, status: saved[0]!.status, summary, note } });
}

async function listBuilds(sql: Sql, userId: string): Promise<Reply> {
  const rows = await sql<BuildRow & { owner_name: string | null; title: string | null }>`
    SELECT b.*, u.name AS owner_name, s.title
    FROM buzzy_board_builds b
    LEFT JOIN "user" u ON u.id = b.source_user_id
    LEFT JOIN buzzy_sessions s ON s.id = b.board_id AND s.user_id = b.user_id
    WHERE b.user_id = ${userId}
    ORDER BY b.created_at DESC
    LIMIT 100`;
  const out = [];
  for (const r of rows) {
    const owner = await readMode(sql, r.source_user_id);
    const last = await sql<{ id: string; status: string; summary: string; updated_at: unknown }>`
      SELECT id, status, summary, updated_at FROM buzzy_board_changes WHERE build_id = ${r.id} ORDER BY updated_at DESC LIMIT 1`;
    out.push({
      id: r.id,
      board: r.board_id,
      title: clip(r.title, 120) || "Built on: " + r.source_title,
      sourceTitle: r.source_title,
      owner: shownName(r.owner_name),
      createdAt: iso(r.created_at),
      canSend: owner.sharing,
      why: owner.sharing ? "" : "Its owner stopped sharing, so changes can't be sent to them now.",
      lastSent: last[0] ? { id: last[0].id, status: last[0].status, summary: last[0].summary, at: iso(last[0].updated_at) } : null,
    });
  }
  return reply(200, { ok: true, builds: out });
}

// ── changes sent to me ───────────────────────────────────────────────────

interface ChangeRow {
  id: string;
  build_id: string;
  from_user_id: string;
  from_board_id: string;
  to_user_id: string;
  to_board_id: string;
  changes: unknown;
  summary: string;
  note: string;
  status: string;
  created_at: unknown;
  updated_at: unknown;
  decided_at: unknown;
  from_name: string | null;
  to_name: string | null;
  board_title: string | null;
}
const offerOf = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v) as Offer;

function changeOf(r: ChangeRow, full: boolean) {
  const o = offerOf(r.changes);
  return {
    id: r.id,
    from: shownName(r.from_name),
    to: shownName(r.to_name),
    board: r.to_board_id,
    boardTitle: clip(r.board_title, 120) || "Idea Board",
    summary: r.summary,
    note: r.note,
    status: r.status,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    decidedAt: iso(r.decided_at),
    ...(full
      ? { added: o.added, improved: o.improved, lines: o.lines.length }
      : { added: o.added.length, improved: o.improved.length, lines: o.lines.length }),
  };
}

async function changeRows(sql: Sql, where: "to" | "from" | "id", value: string, userId: string): Promise<ChangeRow[]> {
  const select = (rows: Promise<ChangeRow[]>) => rows;
  if (where === "id") {
    return select(sql<ChangeRow>`
      SELECT c.*, fu.name AS from_name, tu.name AS to_name, s.title AS board_title
      FROM buzzy_board_changes c
      LEFT JOIN "user" fu ON fu.id = c.from_user_id
      LEFT JOIN "user" tu ON tu.id = c.to_user_id
      LEFT JOIN buzzy_sessions s ON s.id = c.to_board_id AND s.user_id = c.to_user_id
      WHERE c.id = ${value} AND (c.to_user_id = ${userId} OR c.from_user_id = ${userId})
      LIMIT 1`);
  }
  if (where === "to") {
    return select(sql<ChangeRow>`
      SELECT c.*, fu.name AS from_name, tu.name AS to_name, s.title AS board_title
      FROM buzzy_board_changes c
      LEFT JOIN "user" fu ON fu.id = c.from_user_id
      LEFT JOIN "user" tu ON tu.id = c.to_user_id
      LEFT JOIN buzzy_sessions s ON s.id = c.to_board_id AND s.user_id = c.to_user_id
      WHERE c.to_user_id = ${userId}
      ORDER BY (c.status = 'waiting') DESC, c.updated_at DESC
      LIMIT 100`);
  }
  return select(sql<ChangeRow>`
    SELECT c.*, fu.name AS from_name, tu.name AS to_name, s.title AS board_title
    FROM buzzy_board_changes c
    LEFT JOIN "user" fu ON fu.id = c.from_user_id
    LEFT JOIN "user" tu ON tu.id = c.to_user_id
    LEFT JOIN buzzy_sessions s ON s.id = c.to_board_id AND s.user_id = c.to_user_id
    WHERE c.from_user_id = ${userId}
    ORDER BY c.updated_at DESC
    LIMIT 100`);
}

/** Accept: what was offered is added to the owner's board; the board as it was stays in its history. */
async function accept(sql: Sql, userId: string, id: string): Promise<Reply> {
  const rows = await changeRows(sql, "id", id, userId);
  const r = rows[0];
  if (!r || r.to_user_id !== userId) return reply(404, { ok: false, error: "There is no such change for you.", code: "not_found" });
  if (r.status !== "waiting") return reply(409, { ok: false, error: `You already ${r.status} this.`, code: "already_decided" });
  const offer = offerOf(r.changes);
  for (let attempt = 0; attempt < 3; attempt++) {
    const board = await getWhiteboard(sql, userId, r.to_board_id);
    if (!board) return reply(409, { ok: false, error: "That board is no longer on your account.", code: "board_gone" });
    const cards = board.state.cards.map((c) => ({ ...c }));
    const byId = new Map(cards.map((c) => [String(c.id), c]));
    let improved = 0;
    for (const ch of offer.improved) {
      const c = byId.get(ch.id);
      if (!c) continue;                       // the owner removed it since: not brought back
      c.title = ch.after.title;
      c.body = ch.after.body;
      if (ch.after.url) c.url = ch.after.url;
      improved++;
    }
    const idMap = new Map<string, string>();
    let added = 0;
    for (const a of offer.added) {
      let nid = a.id;
      if (byId.has(nid)) nid = (a.id.slice(0, 30) + "_" + hex(3)).slice(0, 40);
      idMap.set(a.id, nid);
      const card: Record<string, string | number | boolean> = { id: nid, kind: a.kind, title: a.title, body: a.body, url: a.url, x: a.x, y: a.y };
      if (a.w !== undefined) card.w = a.w;
      if (a.h !== undefined) card.h = a.h;
      cards.push(card);
      byId.set(nid, card);
      added++;
    }
    const links = board.state.links.map((l) => ({ ...l }));
    const have = new Set(links.map((l) => l.from + "\u0000" + l.to));
    for (const l of offer.lines) {
      const from = idMap.get(l.from) ?? l.from;
      const to = idMap.get(l.to) ?? l.to;
      if (!byId.has(from) || !byId.has(to) || have.has(from + "\u0000" + to)) continue;
      links.push({ id: "l_" + hex(5), from, to, ...(l.label ? { label: l.label } : {}) });
      have.add(from + "\u0000" + to);
    }
    const clean = cleanWhiteboard({ ...board.state, cards, links });
    if (!clean.ok) return reply(clean.status, { ok: false, error: clean.error, code: clean.code });
    const json = JSON.stringify(clean.state);
    const moved = await sql<{ rev: number | string }>`
      UPDATE buzzy_whiteboards
      SET state = ${json}::jsonb, rev = rev + 1, card_count = ${clean.cards}, bytes = ${clean.bytes}, updated_at = now()
      WHERE user_id = ${userId} AND session_id = ${r.to_board_id} AND rev = ${board.rev}
      RETURNING rev`;
    if (!moved.length) continue;              // saved on another computer in between: read again
    const rev = Number(moved[0]!.rev);
    await insertVersion(sql, userId, r.to_board_id, rev, json, clean);
    await sql`UPDATE buzzy_board_changes SET status = 'accepted', decided_at = now(), updated_at = now() WHERE id = ${id} AND status = 'waiting'`;
    return reply(200, { ok: true, accepted: true, board: r.to_board_id, rev, added, improved });
  }
  return reply(409, { ok: false, error: "Your board kept changing while this was being added. Try again.", code: "busy" });
}

async function decline(sql: Sql, userId: string, id: string): Promise<Reply> {
  const rows = await sql<{ id: string }>`
    UPDATE buzzy_board_changes SET status = 'declined', decided_at = now(), updated_at = now()
    WHERE id = ${id} AND to_user_id = ${userId} AND status = 'waiting' RETURNING id`;
  if (!rows.length) return reply(404, { ok: false, error: "There is no change waiting for you with that name.", code: "not_found" });
  return reply(200, { ok: true, declined: true });
}

// ── Advocate: work that could help me ────────────────────────────────────

const STOP = new Set((
  "about above after again against also among and another any anything are around because been before being below between both " +
  "but came can cannot could does doing done down during each even ever every from further get gets getting give given goes going " +
  "gone good have having here hers herself himself how however into its itself just keep know last less like made make makes " +
  "making many more most much must need needs never next none nothing now off often once one only onto other others our ours " +
  "ourselves out over own please quite rather really said same say says see seem seems shall she should show since some something " +
  "still such sure take than thank thanks that the their theirs them themselves then there these they thing things think this " +
  "those though through thus till too toward under until upon use used using very want wants was way well were what whatever when " +
  "where whether which while who whom whose why will with within without would yes yet you your yours yourself yourselves " +
  "beezilla buzzy board boards card cards idea ideas note notes session sessions conversation untitled new built help maybe today " +
  "tomorrow week weeks year years time times first second third start started"
).split(/\s+/));

/** The words of a text that say what it is about: 4+ letters, not common, plural folded. */
export function wordsOf(text: string): string[] {
  const out: string[] = [];
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z'-]{3,}/g)) {
    let w = m[0].replace(/['-]+$/g, "").replace(/'s$/, "");
    if (w.length > 4 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
    if (w.length < 4 || STOP.has(w)) continue;
    out.push(w);
  }
  return out;
}

function boardText(open: OpenState, title: string): string {
  return [title, ...open.cards.map((c) => c.title + " " + c.body)].join("\n");
}

async function opportunities(sql: Sql, userId: string, mode: ModeState): Promise<Reply> {
  if (mode.mode !== "advocate") {
    return reply(200, {
      ok: true,
      mode: mode.mode,
      active: false,
      opportunities: [],
      message: "BeeZilla looks for these while you are in Advocate.",
    });
  }
  // My side: my boards, my conversations' names and what I asked lately. Read here, used
  // here, never stored or sent.
  const mineRows = await sql<{ state: unknown; title: string | null }>`
    SELECT w.state, s.title FROM buzzy_whiteboards w
    LEFT JOIN buzzy_sessions s ON s.id = w.session_id AND s.user_id = w.user_id
    WHERE w.user_id = ${userId} AND w.card_count > 0
    ORDER BY w.updated_at DESC LIMIT 40`;
  const titles = await sql<{ title: string }>`
    SELECT title FROM buzzy_sessions WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT 60`;
  const asked = await sql<{ content: string }>`
    SELECT content FROM buzzy_chat_messages WHERE user_id = ${userId} AND role = 'user' ORDER BY created_at DESC LIMIT 40`;
  const mine = new Map<string, number>();
  const add = (text: string, weight: number) => { for (const w of wordsOf(text)) mine.set(w, (mine.get(w) ?? 0) + weight); };
  for (const r of mineRows) add(boardText(openStateOf(stateOf(r.state)), clip(r.title, 120)), 2);
  for (const t of titles) add(clip(t.title, 120), 2);
  for (const a of asked) add(clip(a.content, 2000), 1);
  if (!mine.size) {
    return reply(200, { ok: true, mode: "advocate", active: true, opportunities: [], message: "Once you have a board or a conversation, BeeZilla looks for work that could help with it." });
  }
  const built = new Set((await sql<{ source_user_id: string; source_board_id: string }>`
    SELECT source_user_id, source_board_id FROM buzzy_board_builds WHERE user_id = ${userId}`).map((b) => b.source_user_id + "\u0000" + b.source_board_id));
  const pool = (await sharedRows(sql, OPPORTUNITY_POOL, userId)).filter((r) => !built.has(r.user_id + "\u0000" + r.session_id));
  const docs = pool.map((r) => {
    const open = openStateOf(stateOf(r.state));
    const title = titleFor(r.title, open.cards);
    return { r, open, title, words: new Set(wordsOf(boardText(open, title))) };
  });
  const df = new Map<string, number>();
  for (const d of docs) for (const w of d.words) df.set(w, (df.get(w) ?? 0) + 1);
  const n = docs.length;
  const idf = (w: string) => Math.log((n + 1) / ((df.get(w) ?? 0) + 1)) + 1;
  const scored = docs.map((d) => {
    const shared = [...d.words].filter((w) => mine.has(w));
    shared.sort((a, b) => idf(b) * Math.log1p(mine.get(b)!) - idf(a) * Math.log1p(mine.get(a)!));
    const score = shared.reduce((s, w) => s + idf(w) * Math.log1p(mine.get(w)!), 0) / Math.sqrt(Math.max(8, d.words.size));
    return { d, shared, score };
  }).filter((s) => s.shared.length >= 2 && s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, OPPORTUNITIES_MAX);
  const list = (ws: string[]) => (ws.length > 1 ? ws.slice(0, -1).join(", ") + " and " + ws[ws.length - 1] : ws[0] ?? "");
  return reply(200, {
    ok: true,
    mode: "advocate",
    active: true,
    opportunities: scored.map(({ d, shared, score }) => ({
      handle: d.r.open_handle,
      board: d.r.session_id,
      title: d.title,
      owner: shownName(d.r.name),
      cards: d.open.cards.length,
      titles: d.open.cards.map((c) => c.title.trim()).filter(Boolean).slice(0, 4),
      words: shared.slice(0, 5),
      why: `You both work on ${list(shared.slice(0, 3))}.`,
      score: Math.round(score * 1000) / 1000,
      updatedAt: iso(d.r.updated_at),
    })),
  });
}

// ── the route ────────────────────────────────────────────────────────────

/**
 * /api/buzzy/open-boards… for a signed-in person (openBoards.nitro.ts checks the session;
 * `rest` is the path after /api/buzzy/open-boards, without a leading slash).
 */
export async function openBoardsRoute(
  sql: Sql,
  userId: string,
  method: string,
  rest: string,
  body: unknown,
  env: Record<string, string | undefined> = process.env,
): Promise<Reply> {
  const parts = rest.split("/").filter((p) => p !== "");
  const want = (m: string) => (method === m ? null : reply(405, { ok: false, error: `Use ${m}.`, code: "method_not_allowed" }));

  // Changes sent to me can always be read and answered: that sends nothing anywhere.
  if (parts[0] === "changes") {
    if (parts.length === 1) {
      const bad = want("GET"); if (bad) return bad;
      const incoming = (await changeRows(sql, "to", "", userId)).map((r) => changeOf(r, false));
      const outgoing = (await changeRows(sql, "from", "", userId)).map((r) => changeOf(r, false));
      return reply(200, { ok: true, incoming, outgoing, waiting: incoming.filter((c) => c.status === "waiting").length });
    }
    const id = parts[1] ?? "";
    if (!CHANGE_RE.test(id)) return reply(404, { ok: false, error: "There is no such change.", code: "not_found" });
    if (parts.length === 2) {
      const bad = want("GET"); if (bad) return bad;
      const r = (await changeRows(sql, "id", id, userId))[0];
      if (!r) return reply(404, { ok: false, error: "There is no such change.", code: "not_found" });
      return reply(200, { ok: true, change: changeOf(r, true), yours: r.to_user_id === userId });
    }
    if (parts.length === 3 && parts[2] === "accept") { const bad = want("POST"); if (bad) return bad; return accept(sql, userId, id); }
    if (parts.length === 3 && parts[2] === "decline") { const bad = want("POST"); if (bad) return bad; return decline(sql, userId, id); }
    return reply(404, { ok: false, error: "Not found", code: "not_found" });
  }

  const gate = await viewerGate(sql, userId, env);
  if (!gate.ok) return gate.reply;
  const mode = gate.mode;

  if (parts.length === 0) {
    const bad = want("GET"); if (bad) return bad;
    const rows = await sharedRows(sql, LIST_MAX);
    const myShared = mode.sharing
      ? Number((await sql<{ n: string | number }>`SELECT count(*) AS n FROM buzzy_whiteboards WHERE user_id = ${userId} AND card_count > 0`)[0]?.n ?? 0)
      : 0;
    return reply(200, { ok: true, mode: mode.mode, sharing: mode.sharing, myShared, boards: rows.map((r) => summaryOf(r, userId)) });
  }

  if (parts[0] === "opportunities" && parts.length === 1) {
    const bad = want("GET"); if (bad) return bad;
    return opportunities(sql, userId, mode);
  }

  if (parts[0] === "builds") {
    if (parts.length === 1) { const bad = want("GET"); if (bad) return bad; return listBuilds(sql, userId); }
    if (parts.length === 3 && parts[2] === "send") { const bad = want("POST"); if (bad) return bad; return sendBack(sql, userId, parts[1] ?? "", body); }
    return reply(404, { ok: false, error: "Not found", code: "not_found" });
  }

  if (parts.length === 2 || (parts.length === 3 && parts[2] === "build")) {
    const [handle, boardId] = [parts[0] ?? "", parts[1] ?? ""];
    if (parts.length === 3) { const bad = want("POST"); if (bad) return bad; return buildOn(sql, userId, handle, boardId); }
    const bad = want("GET"); if (bad) return bad;
    const r = await sharedOne(sql, handle, boardId);
    if (!r) return reply(404, { ok: false, error: SAYS.notShared, code: "not_shared" });
    const open = openStateOf(stateOf(r.state));
    return reply(200, {
      ok: true,
      board: { ...summaryOf(r, userId), rev: Number(r.rev), cards: open.cards, lines: open.lines },
    });
  }

  return reply(404, { ok: false, error: "Not found", code: "not_found" });
}
