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
 * OPEN — "Your boards and work are shared with everyone so they can build on your work and
 * send you back positive changes":
 *   - While a person is in Open AND said yes to sharing (open_since, set only by the window's
 *     "Yes, share my boards"), every board of theirs with something on it, and the work on it
 *     (the pictures, music, videos and 3D models its cards hold), can be seen by everyone
 *     signed in to BeeZilla. Read live from their rows: what they change shows, and leaving
 *     Open stops it at once. Shown: each card's kind, title, notes, web link and file, and the
 *     lines between cards. Never the "Who it serves" and "How it works" cards (the person's own,
 *     whatever the mode), a drawing, a node's settings, a thumbnail, a file that is not on one of their shared
 *     boards, an id or email of the account, or the conversation.
 *   - "Build on it" copies that board, and the files on it, into a new conversation in the
 *     builder's own account. One copy per person and board: asking again opens the same one.
 *   - "Send back my changes" offers the board's owner what the builder ADDED or IMPROVED
 *     since (removals are never sent: nothing of theirs can be taken away by an offer).
 *     Instruction cards (agent.md, skills, memory, API and browser nodes) never change by an offer:
 *     a change to one arrives as a note to read. The owner sees exactly what would change and
 *     chooses Accept or Decline; each send is its own offer, so what they saw is what they
 *     accept. Accept adds it to their board, never writes over a card they changed since
 *     (the suggestion is added beside it), and keeps the board as it was in its history.
 *
 * ADVOCATE — "looks for opportunities for collaboration between your account and others to
 * your benefit": the person's own work stays private; BeeZilla compares it, on this server,
 * with the boards people share openly and shows the ones that could help, with the words they
 * share ("You both work on…") and Build on it. Nothing of the person's is sent anywhere or
 * shown to anyone to do this. Conversations that fixed rules find private, or can't place, are sorted
 * out before any of it is compared (privacySort.ts; rules can miss some), and nothing keeps which ones.
 *
 * LOCKDOWN: nothing here works in Lockdown except reading and answering changes already sent
 * to you; the Inspiration wall (where this lives) is hidden. Switching to it stops everything the
 * person shares, at once: their boards, one by one shared or all of them, and their page links.
 *
 * ONE BOARD (decided 2026-12-23): in Advocate too, one board can be shared on its own.
 * boardSharing.ts keeps the switches; who sees what is decided here, once, for lists, a board, its
 * files, copies and offers alike ("who sees which board" below). Such a board has a handle of its
 * own and, to the world, no name on it, so nobody can tell that two boards are one person's.
 *
 * The desktop app (BZ_RUNTIME=local) has no one to share with: it says so, and Open is not
 * offered there.
 *
 *   GET  /api/buzzy/open-boards[?before=<next>]              boards shared with everyone, a page at a time; the first
 *                                                            page also has those shared by my team and my business
 *   GET  /api/buzzy/open-boards/business                     boards shared with my business, by name
 *   GET  /api/buzzy/open-boards/<handle>/<board>             one shared board, read only
 *   GET  /api/buzzy/open-boards/<handle>/<board>/files/<id>  a file on that board
 *   POST /api/buzzy/open-boards/<handle>/<board>/build       build on it (a copy in my account)
 *   GET  /api/buzzy/open-boards/builds                       boards I built on
 *   POST /api/buzzy/open-boards/builds/<buildId>/send        send back my changes { note? }
 *   GET  /api/buzzy/open-boards/changes                      changes sent to me, and by me
 *   GET  /api/buzzy/open-boards/changes/<id>                 one, with exactly what it changes
 *   GET  /api/buzzy/open-boards/changes/<id>/files/<fid>     a file in it
 *   POST /api/buzzy/open-boards/changes/<id>/accept          add them to my board
 *   POST /api/buzzy/open-boards/changes/<id>/decline
 *   GET  /api/buzzy/open-boards/opportunities                Advocate: work that could help me
 */
import { createHash, randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import { leaveOut, SORT_MAX_CHARS } from "./privacySort";
import { cleanWhiteboard, getWhiteboard, VERSIONS_KEPT, VERSIONS_MAX_DAYS, type CleanBoard, type WhiteboardCard, type WhiteboardState } from "./whiteboards";
import { MADE_NAME } from "./fileNames";
import { PLAIN_TYPE, plainMedia } from "./plainMedia";
import { songTitleOf } from "./songNames";
import { CONSUMER_ORIGIN } from "@/lib/product-hosts";
import { PRIVATE_TITLE, workOnly } from "./privacyFirst";

export type PrivacyMode = "advocate" | "lockdown" | "open";
export const MODES: readonly PrivacyMode[] = ["advocate", "lockdown", "open"];
/** Every deployment starts on Advocate: nobody shares until they say yes. */
export const DEFAULT_MODE: PrivacyMode = "advocate";

/** How many shared boards one answer holds, newest first; `next` asks for the ones after them, without end. */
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
/** Files copied by one build, and their total size. Oversized builds are refused in full. */
export const MAX_BUILD_FILES = 40;
export const MAX_BUILD_FILE_BYTES = 200 * 1024 * 1024;
/** Opportunities shown at once, and what they are chosen from. */
export const OPPORTUNITIES_MAX = 5;
const OPPORTUNITY_POOL = 300;
/** How much of the person's own Advocate looks at: conversations, boards, questions, and characters in all. */
const MY_TALKS = 60;
const MY_BOARDS = 40;
const MY_QUESTIONS = 40;
const MY_MAX_CHARS = 1_500_000;

const BOARD_ID = /^[A-Za-z0-9_-]{1,80}$/;
const HANDLE_RE = /^oh_[a-f0-9]{20}$/;
const BUILD_RE = /^bb_[a-f0-9]{16}$/;
const CHANGE_RE = /^bc_[a-f0-9]{16}$/;
const FILE_RE = /^\d{1,15}$/;
/** A card that holds one of the person's own stored files. */
const OWN_FILE = /^\/api\/buzzy\/assets\/(\d{1,15})(?:[/?#].*)?$/;
/** The kinds of work that are shown and copied. Anything else (a page, a script) is not served. */
const SHAREABLE_TYPE = /^(image\/(png|jpeg|gif|webp|avif)|audio\/(mpeg|mp3|mp4|aac|wav|x-wav|wave|ogg|webm|flac|x-m4a)|video\/(mp4|webm)|model\/gltf-binary)$/;
/** Cards whose words BeeZilla follows (boardRecipes.ts, boardNodes.ts): an offer never changes them. */
const INSTRUCTION_KINDS = new Set(["agent", "skill", "memory", "api", "browser"]);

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
    "The Inspiration wall is hidden, nothing goes to the Hive, and the app sends none of your work up to your cloud account. " +
    "But your messages still reach the AI provider that answers you, and any voice goes through BeeZilla's " +
    "speech AI; with your own AI key, yours, or it is off. " +
    "On the website, your work is already in your cloud account.",
  open: "Your boards and work are shared with everyone, so they can build on your work and send you back positive changes.",
};
export const CONFIRM_OPEN =
  "Everyone signed in to BeeZilla will be able to see your boards and the pictures, music and 3D models on them, " +
  "build on them, and send you changes. Nothing of yours changes unless you accept it. Leave Open any time and sharing stops at once. " +
  "Open isn't meant for a business, client work or anything private.";
/** The product's host, printed in the copy. Review (room 14771): a hardcoded
 *  app.beezilla.net would keep saying the new host after a rollback, so the words
 *  follow the same knob the links do. */
export const CONSUMER_HOST_LABEL = new URL(CONSUMER_ORIGIN).host;
export const OPEN_NOT_HERE = `Open shares boards on ${CONSUMER_HOST_LABEL}. The desktop app has no one to share with, so it stays private here.`;
const BUSY_COPY = "Your copy of this board is being made right now. It will be in your conversations in a moment.";
const SAYS = {
  lockdown: "Lockdown is on, so this is off. Settings (the gear) switches it back.",
  local: `Sharing boards works on ${CONSUMER_HOST_LABEL}. The desktop app has no one to share with.`,
  notShared: "That board isn't shared. Its owner may have stopped sharing it.",
  confirm: "Open shares your boards with everyone. Nothing is shared until you say yes.",
};

// ── the person's mode ────────────────────────────────────────────────────

export interface ModeState { mode: PrivacyMode; saved: boolean; sharing: boolean; openSince: string; handle: string }

/** The desktop app has no one to share with (boardSharing.ts asks too). */
export const sharingWorksHere = (env: Record<string, string | undefined> = process.env) => !isLocal(env);
export const SHARING_NOT_HERE = SAYS.local;

/** Nothing chosen yet is Advocate; a word this app doesn't know is Lockdown, the mode that lets nothing out. */
export async function readMode(sql: Sql, userId: string): Promise<ModeState> {
  const rows = await sql<{ mode: string; open_since: unknown; open_handle: string | null }>`
    SELECT mode, open_since, open_handle FROM buzzy_privacy_mode WHERE user_id = ${userId} LIMIT 1`;
  const r = rows[0];
  const mode = (!r ? DEFAULT_MODE : (MODES as readonly string[]).includes(r.mode) ? r.mode : "lockdown") as PrivacyMode;
  const sharing = mode === "open" && !!r?.open_since;
  return { mode, saved: !!r, sharing, openSince: sharing ? iso(r!.open_since) : "", handle: r?.open_handle ?? "" };
}

/** Every page link of this person's ($1) is off, and its copy is emptied. */
const STOP_LINKS = "UPDATE buzzy_page_shares SET revoked_at = now(), snapshot = '{}'::jsonb, bytes = 0 WHERE user_id = $1 AND revoked_at IS NULL";
/** Everything they listed in the Orchestration Store is off, and its copy is emptied (as storeListings.ts turns one off). */
const STOP_LISTINGS = "UPDATE buzzy_store_listings SET revoked_at = now(), snapshot = '{}'::jsonb, bytes = 0 WHERE user_id = $1 AND revoked_at IS NULL";

/**
 * PUT /api/buzzy/privacy. Open asks first: without `confirm: true` it is refused and
 * nothing changes. Any other mode stops sharing at once (open_since is cleared).
 */
export async function setMode(sql: Sql, userId: string, body: unknown, env: Record<string, string | undefined> = process.env): Promise<Reply> {
  const b = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;
  const mode = b.mode;
  if (mode !== "advocate" && mode !== "lockdown" && mode !== "open") {
    return reply(400, { ok: false, error: "mode must be advocate, lockdown or open", code: "bad_mode" });
  }
  // A Lockdown that a browser kept for another account (privacy.js) is never put on this one.
  if (b.owner !== undefined && b.owner !== userId) return reply(403, { ok: false, error: "That mode was chosen on another account.", code: "other_account" });
  if (mode === "open") {
    const now = await readMode(sql, userId);
    if (isLocal(env)) return reply(409, { ok: false, error: OPEN_NOT_HERE, code: "not_available_here", mode: now.mode });
    if (b.confirm !== true) {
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
    const after = await readMode(sql, userId);
    return reply(200, { ok: true, mode: "open", sharing: after.sharing, openSince: after.openSince });
  }
  // The mode and what it ends go in one statement: both, or neither.
  //   Lockdown: everything they share stops, boards shared on their own and page links (each link's copy too).
  //   Leaving Open: "sharing stops at once" (CONFIRM_OPEN) is meant for every board, also one shared with
  //   the world on its own before. Their business and their companies keep what they have.
  //   Either way what they listed in the store ends: only Open lists (storeListings.ts).
  await sql.query(
    `WITH was AS (SELECT mode FROM buzzy_privacy_mode WHERE user_id = $1),
      set_mode AS (
        INSERT INTO buzzy_privacy_mode (user_id, mode, open_since, updated_at) VALUES ($1, $2, NULL, now())
        ON CONFLICT (user_id) DO UPDATE SET mode = EXCLUDED.mode, open_since = NULL,
          updated_at = CASE WHEN buzzy_privacy_mode.mode = EXCLUDED.mode THEN buzzy_privacy_mode.updated_at ELSE now() END),
      no_links AS (${STOP_LINKS} AND $2 = 'lockdown'),
      no_companies AS (DELETE FROM buzzy_board_companies WHERE user_id = $1 AND $2 = 'lockdown'),
      no_listings AS (${STOP_LISTINGS})
    UPDATE buzzy_board_sharing SET world_at = NULL,
      business_at = CASE WHEN $2 = 'lockdown' THEN NULL ELSE business_at END,
      handle = CASE WHEN $2 = 'lockdown' OR (business_at IS NULL AND NOT EXISTS (SELECT 1 FROM buzzy_board_companies c
        WHERE c.user_id = buzzy_board_sharing.user_id AND c.session_id = buzzy_board_sharing.session_id)) THEN NULL ELSE handle END, updated_at = now()
    WHERE user_id = $1 AND ($2 = 'lockdown' OR (world_at IS NOT NULL AND EXISTS (SELECT 1 FROM was WHERE mode = 'open')))`,
    [userId, mode],
  );
  // And once more, now that the mode is there for everyone to read: a board or a page being shared at this
  // very moment may have been written too late for the statement above to see. Sharing looks at the mode
  // again after it wrote (boardSharing.ts, pageShare.ts), so one of the two always sees the other.
  if (mode === "lockdown") {
    await sql.query(
      `WITH no_links AS (${STOP_LINKS}), no_companies AS (DELETE FROM buzzy_board_companies WHERE user_id = $1), no_listings AS (${STOP_LISTINGS})
      UPDATE buzzy_board_sharing SET world_at = NULL, business_at = NULL, handle = NULL, updated_at = now()
      WHERE user_id = $1 AND (world_at IS NOT NULL OR business_at IS NOT NULL OR handle IS NOT NULL)`, [userId]);
  }
  return reply(200, { ok: true, mode, sharing: false });
}

/** GET /api/buzzy/privacy. */
export async function getModeReply(sql: Sql, userId: string, env: Record<string, string | undefined> = process.env): Promise<Reply> {
  const m = await readMode(sql, userId);
  const openAvailable = !isLocal(env);
  return reply(200, {
    ok: true, owner: userId, mode: m.mode, saved: m.saved, defaultMode: DEFAULT_MODE, sharing: m.sharing, openSince: m.openSince,
    words: MODE_WORDS, confirm: CONFIRM_OPEN, openAvailable, ...(openAvailable ? {} : { openSays: OPEN_NOT_HERE }),
  });
}

// ── what a shared board shows ────────────────────────────────────────────

export interface OpenCard {
  id: string; kind: string; title: string; body: string; url: string; x: number; y: number; w?: number; h?: number;
  /** The id of a stored file this card holds (a picture, song, video or 3D model), in its owner's account. */
  file?: number;
  /** What kind of file the card says it is (a hint for showing it; the stored row decides). */
  type?: string;
}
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
/** Only a web address survives as a link; a path on this site is somebody's private page. */
function outsideLink(v: unknown): string {
  const s = clip(v, 2048).trim();
  return /^https?:\/\/[^\s<>"']+$/i.test(s) ? s : "";
}
const typeOf = (v: unknown) => clip(v, 120).toLowerCase().split(";")[0]!.trim();

/**
 * Who it serves is the person's own: never shared, matched on, copied or sent back (owner,
 * 2026-11-20: "that needs to be obfuscated whenever something is shared with somebody else"; the
 * board itself says "It stays private when you share."). So is How it works (kind "trace"): what
 * BeeZilla did for them, step by step. A shared page (pageShare.ts) asks this too.
 */
export const staysPrivate = (c: { kind?: unknown }) => /^(?:person|trace)$/.test(clip(c.kind, 24).trim().toLowerCase());

/** What anyone may see of a board: no drawings, node settings, thumbnails, private pages or ids of the account. */
export function openStateOf(state: Partial<WhiteboardState> | null | undefined): OpenState {
  const raw = Array.isArray(state?.cards) ? state!.cards : [];
  const cards: OpenCard[] = [];
  for (const c of raw.slice(0, 400)) {
    const id = clip(c.id, 40);
    if (!id) continue;
    if (staysPrivate(c)) continue;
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
    // The work on the board: a card holding one of the owner's stored files. Only its
    // number travels; the file is served only while it is on a shared board (readFile).
    const own = OWN_FILE.exec(clip(c.url, 2048).trim());
    if (own) {
      card.file = Number(own[1]);
      const t = typeOf(c.contentType);
      if (t) card.type = t;
    }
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

/** The card as a board keeps it, pointing at a file in the account it is written to. */
function boardCardOf(c: OpenCard, file?: number): WhiteboardCard {
  const out: WhiteboardCard = { id: c.id, kind: c.kind, title: c.title, body: c.body, url: c.url, x: c.x, y: c.y };
  if (c.w !== undefined) out.w = c.w;
  if (c.h !== undefined) out.h = c.h;
  if (file !== undefined) {
    out.url = `/api/buzzy/assets/${file}`;
    if (c.type) out.contentType = c.type;
  }
  return out;
}

/** A name to show for someone who shares: the first word of their name, never an email. */
export function shownName(name: unknown): string {
  const s = clip(name, 120).trim();
  if (!s || s.includes("@")) return "A BeeZilla member";
  return s.split(/\s+/)[0]!.slice(0, 24);
}

/** What a board calls its own cards until someone names them (whiteboard.js KIND_LABEL): nothing about the work. */
const PLAIN_NAME = /^(?:chat|conversation|how it works|core identity|agent\.?md|who it serves|note|text|memory|(?:new |api |browser )?skill|tool|start|decision|at the same time|repeat|approval|when|(?:my )?orchestration|file|document|spreadsheet|slides|pdf|video book|(?:your )?picture|image|drawing|sketch|animation|video|music|3d model|(?:my )?area|end result|api call|browser job|untitled|idea board)$/i;
/** Cards that say how the work was made, not what it is. */
const STEP_KINDS = new Set([
  "chat", "ask", "trace", "agent", "memory", "skill", "api", "browser",
  "start", "tool", "decision", "parallel", "loop", "approval", "trigger", "subflow",
]);
const FILE_NAME = /\.(?:png|jpe?g|gif|webp|avif|mp3|m4a|aac|wav|ogg|flac|mp4|webm|mov|glb|gltf|pdf|docx?|xlsx?|pptx?|csv|txt|md)$/i;
const plain = (c: OpenCard) => !c.title.trim() || PLAIN_NAME.test(c.title.trim());

/** "falcon-1-drone.png" says "Falcon 1 drone"; a camera's or a maker's number ("IMG_2034.png") says nothing. */
function fileInWords(name: string): string {
  if (MADE_NAME.test(name)) return "";
  const song = songTitleOf(name);
  if (song) return song;
  const words = name.replace(FILE_NAME, "").replace(/[-_.\s]+/g, " ").replace(/(?<!\S)(?=\S*\d)\S{8,}/g, "").replace(/\s+/g, " ").trim();
  const left = words.replace(/(?<!\S)(?:img|image|dsc|pxl|photo|picture|screen ?shot|pasted|untitled|download|file|frame|video|audio|beezilla)(?!\S)/gi, "");
  return /\p{L}{3,}/u.test(left) ? words.charAt(0).toUpperCase() + words.slice(1) : "";
}

/**
 * A shared name comes only from shared cards: conversation titles stay private. Every board starts
 * with a card called "Chat", so the name is the first card that says what the work is, then a
 * file's name in words, then a step's.
 */
function titleFor(cards: OpenCard[]): string {
  const named = cards.filter((c) => !plain(c));
  const work = named.filter((c) => !STEP_KINDS.has(c.kind.toLowerCase()));
  const said = (list: OpenCard[]) => list.find((c) => !FILE_NAME.test(c.title.trim()))?.title;
  return clip((said(work) || work.map((c) => fileInWords(c.title.trim())).find(Boolean) || said(named) || A_THING[kindsOf(cards)[0] ?? ""] || "Idea Board").trim(), 80);
}
/** The names on a board that say something, for its card in a list. */
const namesOn = (cards: OpenCard[]) => cards.filter((c) => !plain(c) && !MADE_NAME.test(c.title.trim())).map((c) => c.title.trim()).slice(0, 4);

/**
 * The kinds of work on a board, in the board's own order: what Inspiration's filters (All, Pictures, Videos, Music,
 * 3D, Documents) go by, across everything on the page (owner, 2026-12-23: "you can say all or music across all those
 * panels"). A card that holds a file is what its file is.
 */
const A_THING: Record<string, string> = { photo: "A picture", video: "A video", audio: "A song", "3d": "A 3D model" };
function kindsOf(cards: OpenCard[]): string[] {
  const kinds = cards.map((c) => {
    const what = c.file !== undefined && c.type ? c.type.toLowerCase() : c.kind.toLowerCase();
    return /^(?:image\/|photo$|image$|picture$)/.test(what) ? "photo"
      : /^(?:video\/|video$)/.test(what) ? "video"
      : /^(?:audio\/|audio$|music$|track$)/.test(what) ? "audio"
      : /^(?:model\/|3d$|model$)/.test(what) ? "3d"
      : /^(?:document|doc|sheet|spreadsheet|slides|presentation|pdf)$/.test(what) ? "document" : "";
  });
  return [...new Set(kinds.filter(Boolean))];
}
/** Is there anything to see? A chat card and "How it works" hold only what stays private. */
const hasWork = (cards: OpenCard[]) => cards.some((c) => !/^(?:chat|ask|trace)$/i.test(c.kind));

// ── files: the work on a board ───────────────────────────────────────────

export interface FileRead { status: number; type: string; filename: string; body: Uint8Array | null; error?: string }
const noFile = (status = 404, error = "That file isn't shared."): FileRead => ({ status, type: "", filename: "", body: null, error });

/**
 * One of a person's files as it goes to somebody else: without where, when and with what it was made (plainMedia.ts).
 * What is left out makes it a file of its own, with a checksum of its own. What may still say where, or isn't what
 * its label says, stays home; a 3D model goes as it is stored.
 */
async function fileRow(sql: Sql, userId: string, id: number) {
  const rows = await sql<{ filename: string; content_type: string | null; body: Buffer | Uint8Array; sha256: string; bytes: number }>`
    SELECT filename, content_type, body, sha256, bytes FROM buzzy_assets WHERE id = ${id} AND user_id = ${userId} LIMIT 1`;
  const r = rows[0];
  if (!r || !SHAREABLE_TYPE.test(typeOf(r.content_type))) return null;
  const body = new Uint8Array(r.body), clean = plainMedia(body, typeOf(r.content_type))?.body;
  if (!clean) return PLAIN_TYPE.test(typeOf(r.content_type)) ? null : r;
  if (clean.byteLength === body.byteLength && Buffer.compare(clean, body) === 0) return r;
  return { ...r, body: Buffer.from(clean), bytes: clean.byteLength, sha256: createHash("sha256").update(clean).digest("hex") };
}

/** Copy one of `fromUser`'s files into `toUser`'s account; the same file is kept once. */
async function copyFile(sql: Sql, fromUser: string, id: number, toUser: string): Promise<{ id: number; bytes: number; type: string } | null> {
  const r = await fileRow(sql, fromUser, id);
  if (!r) return null;
  const made = await sql<{ id: number | string }>`
    INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body)
    VALUES (${toUser}, ${r.sha256}, ${r.filename}, ${r.filename}, ${typeOf(r.content_type)}, ${Number(r.bytes)}, ${r.body})
    ON CONFLICT (user_id, sha256) DO NOTHING
    RETURNING id`;
  const had = made.length ? made : await sql<{ id: number | string }>`SELECT id FROM buzzy_assets WHERE user_id = ${toUser} AND sha256 = ${r.sha256} LIMIT 1`;
  return had[0] ? { id: Number(had[0].id), bytes: Number(r.bytes), type: typeOf(r.content_type) } : null;
}

/** Copies have different IDs per account, but keep their content-addressed identity. */
async function sameStoredFile(sql: Sql, owner: string, current: number | undefined, builder: string, before: number | undefined): Promise<boolean> {
  if (current === undefined || before === undefined) return current === before;
  // Read only identities, not the media bytes. A missing baseline is a conflict too:
  // without it we cannot establish that the owner's file is still the one copied.
  const rows = await sql<{ id: number }>`
    SELECT current_file.id FROM buzzy_assets current_file
    JOIN buzzy_assets before_file ON before_file.sha256 = current_file.sha256
    WHERE current_file.id = ${current} AND current_file.user_id = ${owner}
      AND before_file.id = ${before} AND before_file.user_id = ${builder}
    LIMIT 1`;
  if (rows.length) return true;
  // A photo loses where it was taken on its way out (fileRow), and so its checksum: then only what the
  // owner's file would go out as now says whether it is still the one that was copied.
  const copy = (await sql<{ sha256: string; content_type: string | null }>`SELECT sha256, content_type FROM buzzy_assets WHERE id = ${before} AND user_id = ${builder} LIMIT 1`)[0];
  return !!copy && PLAIN_TYPE.test(typeOf(copy.content_type)) && (await fileRow(sql, owner, current))?.sha256 === copy.sha256;
}

/**
 * GET …/<handle>/<board>/files/<id> — a file that is on a shared board right now — and
 * GET …/changes/<cid>/files/<id> — a file in a change sent to or by the viewer.
 */
export async function readFile(sql: Sql, viewerId: string, rest: string, env: Record<string, string | undefined> = process.env): Promise<FileRead> {
  const parts = rest.split("/").filter((p) => p !== "");
  if (parts.length !== 4 || parts[2] !== "files" || !FILE_RE.test(parts[3] ?? "")) return noFile();
  const id = Number(parts[3]);
  if (parts[0] === "changes") {
    if (!CHANGE_RE.test(parts[1] ?? "")) return noFile();
    const rows = await sql<{ from_user_id: string; to_user_id: string; changes: unknown }>`
      SELECT from_user_id, to_user_id, changes FROM buzzy_board_changes
      WHERE id = ${parts[1]} AND (to_user_id = ${viewerId} OR from_user_id = ${viewerId}) LIMIT 1`;
    const r = rows[0];
    if (!r) return noFile();
    const o = offerOf(r.changes);
    const listed = o.added.some((c) => c.file === id) || o.improved.some((c) => c.after.file === id);
    if (!listed) return noFile();
    const f = await fileRow(sql, r.from_user_id, id);
    return f ? { status: 200, type: typeOf(f.content_type), filename: f.filename, body: new Uint8Array(f.body) } : noFile();
  }
  const gate = await viewerGate(sql, viewerId, env);
  if (!gate.ok) return noFile(gate.reply.status, String(gate.reply.body.error));
  const src = await sharedOne(sql, parts[0] ?? "", parts[1] ?? "", viewerId);
  if (!src) return noFile();
  if (!openStateOf(stateOf(src.state)).cards.some((c) => c.file === id)) return noFile();
  const f = await fileRow(sql, src.user_id, id);
  return f ? { status: 200, type: typeOf(f.content_type), filename: f.filename, body: new Uint8Array(f.body) } : noFile();
}

/** The headers a shared file is served with: shown in place, never run, never cached by others. */
export function fileHeaders(f: FileRead): Record<string, string> {
  const ascii = f.filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "");
  return {
    "content-type": f.type,
    "content-disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(f.filename)}`,
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
    "content-security-policy": "default-src 'none'; sandbox",
    "referrer-policy": "no-referrer",
  };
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
}
const jsonOf = (v: unknown): unknown => (typeof v === "string" ? JSON.parse(v) : v);
const stateOf = (v: unknown) => jsonOf(v) as WhiteboardState;

// ── who sees which board ─────────────────────────────────────────────────
// Three ways to be let in, each written once as SQL about named columns, so that a list, one board,
// its files, a copy and an offer can never disagree. Nothing a person typed ever goes into these.

/** Its owner is in Open and said yes: every board of theirs. */
const inOpen = (owner: string) =>
  `EXISTS (SELECT 1 FROM buzzy_privacy_mode p WHERE p.user_id = ${owner} AND p.mode = 'open' AND p.open_since IS NOT NULL AND p.open_handle IS NOT NULL)`;
/** Its owner is not in Lockdown. A mode this app doesn't know counts as Lockdown (readMode does the same). */
const mayLeave = (owner: string) =>
  `NOT EXISTS (SELECT 1 FROM buzzy_privacy_mode p WHERE p.user_id = ${owner} AND p.mode NOT IN ('advocate', 'open'))`;
/** This board alone is shared with everyone (`s`: its row in buzzy_board_sharing). Never while its owner is in Lockdown. */
const inWorld = (s: string) =>
  `(${s}.world_at IS NOT NULL AND ${s}.handle IS NOT NULL AND ${mayLeave(`${s}.user_id`)})`;
/** `viewer` is on `owner`'s team now (team.ts: an active member of the account they own). */
const onTeamOf = (owner: string, viewer: string) =>
  `EXISTS (SELECT 1 FROM buzzy_team_members t WHERE t.owner_user_id = ${owner} AND t.member_user_id = ${viewer} AND t.status = 'active')`;
/** `who` is in company `c` now: it is theirs, or they were added and said yes (companyPeople.ts). */
const isIn = (c: string, who: string) =>
  `(${c}.user_id = ${who} OR EXISTS (SELECT 1 FROM buzzy_company_people cp WHERE cp.company_id = ${c}.id AND cp.member_user_id = ${who}))`;
/** The companies this board is shared with that `viewer` is in, and whoever shares it still is too. Another company of theirs counts for nothing. */
const ofCompanies = (s: string, viewer: string) =>
  `FROM buzzy_board_companies bc JOIN buzzy_companies co ON co.id = bc.company_id
    WHERE bc.user_id = ${s}.user_id AND bc.session_id = ${s}.session_id AND ${isIn("co", `${s}.user_id`)} AND ${isIn("co", viewer)}`;
const inCompany = (s: string, viewer: string) => `EXISTS (SELECT 1 ${ofCompanies(s, viewer)})`;
/** This board alone is shared with its owner's business or a company they are in, and `viewer` is in it. Never while its owner is in Lockdown. */
const inBusiness = (s: string, viewer: string) =>
  `(${s}.handle IS NOT NULL AND ${mayLeave(`${s}.user_id`)} AND ((${s}.business_at IS NOT NULL AND ${onTeamOf(`${s}.user_id`, viewer)}) OR ${inCompany(s, viewer)}))`;
/** May `viewer` see that board of `owner`'s right now, whichever way it is shared? */
const maySee = (owner: string, board: string, viewer: string) =>
  `(${inOpen(owner)} OR EXISTS (SELECT 1 FROM buzzy_board_sharing s WHERE s.user_id = ${owner} AND s.session_id = ${board} AND (${inWorld("s")} OR ${inBusiness("s", viewer)})))`;
/**
 * May `viewer` be told whose board it is? People in Open share under their name, and a team or a company
 * knows whose the boards are that are shared with it. Nobody else is told, also afterwards, on the copies
 * people made: not once the owner stopped sharing it, left Open, or deleted the board or the account.
 */
const mayName = (owner: string, board: string, viewer: string) =>
  `(${inOpen(owner)} OR EXISTS (SELECT 1 FROM buzzy_board_sharing s WHERE s.user_id = ${owner} AND s.session_id = ${board} AND ${inBusiness("s", viewer)}))`;
/** A board shared on its own is a conversation's: once that is gone, so is the sharing. */
const ofConversation = "JOIN buzzy_sessions c ON c.id = w.session_id AND c.user_id = w.user_id";

/** Where the next page starts: after this board, as `<when it changed, to the microsecond>~<its id>`. */
const NEXT_RE = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6})~([A-Za-z0-9_-]{1,80})$/;

/**
 * A board can be a megabyte and a list holds sixty, so a list takes only what its cards show of each: what kind of
 * thing it is, its name and its file. `state` is a column, never something a person typed.
 */
const briefCards = (state: string) => `(SELECT jsonb_agg(jsonb_build_object('id', c.v->'id', 'kind', c.v->'kind', 'title', left(c.v->>'title', 200),
    'url', left(c.v->>'url', 200), 'contentType', c.v->'contentType') ORDER BY c.n)
  FROM jsonb_array_elements(CASE jsonb_typeof(${state}->'cards') WHEN 'array' THEN ${state}->'cards' ELSE '[]'::jsonb END) WITH ORDINALITY AS c(v, n))`;
const briefState = (state: string) => `jsonb_build_object('cards', ${briefCards(state)})`;

/**
 * Boards shared with everyone right now, newest first: those of people in Open, and single ones. Never one their
 * own business shares with the viewer: that is listed for them with its owner's name (businessRows), and a board is
 * shown once. `except` and `only` are people in Open, by name: a single board shared with the world says nobody's
 * name, so it is never sorted by whose team its owner is on either. `notMine` leaves out the viewer's own.
 */
async function sharedRows(
  sql: Sql, limit: number, viewerId: string,
  pick: { notMine?: boolean; except?: string[]; only?: string[]; before?: string; brief?: boolean } = {},
): Promise<Array<SharedRow & { at: string }>> {
  const from = NEXT_RE.exec(pick.before ?? "");
  return await sql.query(`
    SELECT b.user_id, b.session_id, b.rev, b.updated_at, b.open_handle, b.name, ${pick.brief ? briefState("b.state") : "b.state"} AS state,
      to_char(b.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS at
    FROM (
      SELECT w.user_id, w.session_id, w.state, w.rev, w.updated_at, p.open_handle, u.name, false AS single
      FROM buzzy_privacy_mode p
      JOIN buzzy_whiteboards w ON w.user_id = p.user_id
      LEFT JOIN "user" u ON u.id = w.user_id
      WHERE p.mode = 'open' AND p.open_since IS NOT NULL AND p.open_handle IS NOT NULL AND w.card_count > 0
      UNION ALL
      SELECT w.user_id, w.session_id, w.state, w.rev, w.updated_at, s.handle AS open_handle, NULL AS name, true AS single
      FROM buzzy_board_sharing s
      JOIN buzzy_whiteboards w ON w.user_id = s.user_id AND w.session_id = s.session_id ${ofConversation}
      WHERE ${inWorld("s")} AND NOT ${inOpen("s.user_id")} AND w.card_count > 0
    ) b
    WHERE (NOT $3::boolean OR b.user_id <> $2)
      AND (b.single OR b.user_id <> ALL($4::text[]))
      AND ($5::text[] IS NULL OR (NOT b.single AND b.user_id = ANY($5::text[])))
      AND ($6::timestamp IS NULL OR (b.updated_at, b.session_id) < ($6::timestamp AT TIME ZONE 'UTC', $7::text))
      AND NOT EXISTS (SELECT 1 FROM buzzy_board_sharing s WHERE s.user_id = b.user_id AND s.session_id = b.session_id AND ${inBusiness("s", "$2")})
    ORDER BY b.updated_at DESC, b.session_id DESC
    LIMIT $1`, [limit, viewerId, pick.notMine ?? false, pick.except ?? [], pick.only ?? null, from?.[1] ?? null, from?.[2] ?? ""]) as unknown as Array<SharedRow & { at: string }>;
}

/** In a business people go by their whole name. An email never stands in for one. */
const ownName = (name: unknown) => { const s = clip(name, 80).trim(); return s && !s.includes("@") ? s : "Someone in your business"; };

/**
 * Boards people share with a business or a company this person is in, newest first, each under its owner's own name
 * and, for a company, with the company's.
 */
async function businessRows(sql: Sql, limit: number, viewerId: string): Promise<Array<SharedRow & { company: string | null }>> {
  return await sql.query(`
    SELECT w.user_id, w.session_id, ${briefState("w.state")} AS state, w.rev, w.updated_at, s.handle AS open_handle,
      u.name, (SELECT string_agg(DISTINCT co.name, ', ') ${ofCompanies("s", "$2")}) AS company
    FROM buzzy_board_sharing s
    JOIN buzzy_whiteboards w ON w.user_id = s.user_id AND w.session_id = s.session_id ${ofConversation}
    LEFT JOIN "user" u ON u.id = w.user_id
    WHERE s.user_id IN (SELECT owner_user_id FROM buzzy_team_members WHERE member_user_id = $2 AND status = 'active'
        UNION SELECT b.user_id FROM buzzy_board_companies b JOIN buzzy_companies c ON c.id = b.company_id WHERE ${isIn("c", "$2")})
      AND s.user_id <> $2 AND ${inBusiness("s", "$2")} AND w.card_count > 0
    ORDER BY w.updated_at DESC
    LIMIT $1`, [limit, viewerId]) as unknown as Array<SharedRow & { company: string | null }>;
}

/** One board by its address, if this person may see it. Anything else reads as not shared. */
async function sharedOne(sql: Sql, handle: string, boardId: string, viewerId: string): Promise<SharedRow | null> {
  if (!HANDLE_RE.test(handle) || !BOARD_ID.test(boardId)) return null;
  const rows = await sql.query(`
    SELECT w.user_id, w.session_id, w.state, w.rev, w.updated_at, p.open_handle, u.name
    FROM buzzy_privacy_mode p
    JOIN buzzy_whiteboards w ON w.user_id = p.user_id AND w.session_id = $2
    LEFT JOIN "user" u ON u.id = w.user_id
    WHERE p.open_handle = $1 AND p.mode = 'open' AND p.open_since IS NOT NULL AND w.card_count > 0
    UNION ALL
    SELECT w.user_id, w.session_id, w.state, w.rev, w.updated_at, s.handle AS open_handle,
      CASE WHEN ${inBusiness("s", "$3")} THEN u.name END AS name
    FROM buzzy_board_sharing s
    JOIN buzzy_whiteboards w ON w.user_id = s.user_id AND w.session_id = s.session_id ${ofConversation}
    LEFT JOIN "user" u ON u.id = w.user_id
    WHERE s.handle = $1 AND s.session_id = $2 AND w.card_count > 0 AND (${inWorld("s")} OR ${inBusiness("s", "$3")})
    LIMIT 1`, [handle, boardId, viewerId]) as unknown as SharedRow[];
  return rows[0] ?? null;
}

/** Where one shared board's files are read from (readFile checks, every time, that it is still shared). */
const filesBase = (r: SharedRow) => `/api/buzzy/open-boards/${r.open_handle}/${r.session_id}`;
const shows = (c: OpenCard, what: "image" | "video" | "audio") => c.file !== undefined &&
  (c.type ? c.type.startsWith(what + "/") : (what === "image" ? /^(photo|image|picture)$/i : what === "video" ? /^video$/i : /^(audio|music|track)$/i).test(c.kind));

/**
 * What a shared board shows itself with: the newest picture made on it, else the first picture on
 * it, else its first video (the page shows a still of it). Owner, 2026-12-23: "the inspiration page
 * should try to find an image wherever possible. So if you made a single image in something, it
 * should use that image."
 */
function coverOf(cards: OpenCard[], base?: string): { picture?: string; video?: string } {
  // Without a shared board's address these are my own files, on my own copy.
  const at = (c: OpenCard) => base ? `${base}/files/${c.file}` : `/api/buzzy/assets/${c.file}`;
  const pictures = cards.filter((c) => shows(c, "image"));
  const made = pictures.filter((c) => /^(output|end)$/i.test(c.kind));
  const lead = made[made.length - 1] ?? pictures[0];
  if (lead) return { picture: at(lead) };
  const film = cards.find((c) => shows(c, "video"));
  return film ? { video: at(film) } : {};
}

function summaryOf(r: SharedRow, viewerId: string, open: OpenState = openStateOf(stateOf(r.state))) {
  return {
    handle: r.open_handle,
    board: r.session_id,
    title: titleFor(open.cards),
    owner: shownName(r.name),
    cards: open.cards.length,
    files: open.cards.filter((c) => c.file !== undefined).length,
    titles: namesOn(open.cards),
    kinds: kindsOf(open.cards),
    ...coverOf(open.cards, filesBase(r)),
    ...songOf(open.cards, filesBase(r)),
    updatedAt: iso(r.updated_at),
    mine: r.user_id === viewerId,
  };
}

/** The first song on it, to play on its card. */
function songOf(cards: OpenCard[], base: string): { song?: { url: string; title: string } } {
  const c = cards.find((x) => shows(x, "audio"));
  if (!c) return {};
  const said = c.title.trim();
  return { song: { url: `${base}/files/${c.file}`, title: clip((plain(c) ? "" : FILE_NAME.test(said) ? fileInWords(said) : said) || "A song", 80) } };
}

/**
 * The people I share a team with: whoever's account I was let into or let into mine, and the others in it. Of a company
 * only its owner and I know of each other: who else is in it is not told to me by where their open boards are listed.
 */
async function teamOf(sql: Sql, userId: string): Promise<string[]> {
  const rows = await sql<{ who: string }>`
    WITH mine AS (
      SELECT ${userId}::text AS account
      UNION SELECT owner_user_id FROM buzzy_team_members WHERE member_user_id = ${userId} AND status = 'active'
    )
    SELECT account AS who FROM mine WHERE account <> ${userId}
    UNION SELECT t.member_user_id FROM buzzy_team_members t JOIN mine ON mine.account = t.owner_user_id
      WHERE t.status = 'active' AND t.member_user_id IS NOT NULL AND t.member_user_id <> ${userId}
    UNION SELECT p.owner_user_id FROM buzzy_company_people p WHERE p.member_user_id = ${userId} AND p.owner_user_id <> ${userId}
    UNION SELECT p.member_user_id FROM buzzy_company_people p
      WHERE p.owner_user_id = ${userId} AND p.member_user_id IS NOT NULL AND p.member_user_id <> ${userId}`;
  return rows.map((r) => r.who);
}

/** A card as a page shows it: the file by an address that checks, every time, that it is still shared. */
const withFileUrl = (c: OpenCard, base: string) => (c.file !== undefined ? { ...c, fileUrl: `${base}/files/${c.file}` } : c);

// ── build on it ──────────────────────────────────────────────────────────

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

async function buildOn(sql: Sql, userId: string, handle: string, boardId: string): Promise<Reply> {
  const src = await sharedOne(sql, handle, boardId, userId);
  if (!src) return reply(404, { ok: false, error: SAYS.notShared, code: "not_shared" });
  if (src.user_id === userId) return reply(409, { ok: false, error: "That board is already yours.", code: "already_yours" });
  // One copy per person and board: asking again opens the copy they have.
  const had = await sql<BuildRow & { title: string | null; alive: boolean; stale: boolean }>`
    SELECT b.*, s.title, (s.id IS NOT NULL) AS alive, (b.created_at < now() - interval '2 minutes') AS stale FROM buzzy_board_builds b
    LEFT JOIN buzzy_sessions s ON s.id = b.board_id AND s.user_id = b.user_id
    WHERE b.user_id = ${userId} AND b.source_user_id = ${src.user_id} AND b.source_board_id = ${src.session_id} LIMIT 1`;
  if (had[0]?.alive) {
    const h = had[0];
    return reply(200, { ok: true, already: true, build: { id: h.id, board: h.board_id, title: clip(h.title, 120) || "Built on: " + h.source_title, sourceTitle: h.source_title, owner: shownName(src.name) } });
  }
  // A copy still being made (another press a moment ago) is left to finish; one whose
  // conversation was deleted is cleared so a new copy can be made.
  if (had[0] && !had[0].stale) return reply(409, { ok: false, error: BUSY_COPY, code: "busy" });
  if (had[0]) await sql`DELETE FROM buzzy_board_builds WHERE id = ${had[0].id}`;
  const count = await sql<{ n: string | number }>`SELECT count(*) AS n FROM buzzy_board_builds WHERE user_id = ${userId}`;
  if (Number(count[0]?.n ?? 0) >= MAX_BUILDS) {
    return reply(429, { ok: false, error: `You have built on ${MAX_BUILDS} boards already.`, code: "too_many_builds" });
  }
  const open = openStateOf(stateOf(src.state));
  // Check the whole copy before claiming it or writing any files. Only available,
  // shareable files count, once each even when several cards hold the same file.
  // Read metadata here so an oversized board never loads all its media into memory.
  const fileIds = [...new Set(open.cards.flatMap((c) => c.file === undefined ? [] : [c.file]))];
  const rows = fileIds.length ? await sql<{ id: number | string; content_type: string | null; bytes: number | string }>`
    SELECT id, content_type, bytes FROM buzzy_assets
    WHERE user_id = ${src.user_id} AND id = ANY(${fileIds}::bigint[])` : [];
  const shareable = rows.filter((r) => SHAREABLE_TYPE.test(typeOf(r.content_type)));
  if (shareable.length > MAX_BUILD_FILES || shareable.reduce((n, r) => n + Number(r.bytes), 0) > MAX_BUILD_FILE_BYTES) {
    return reply(413, {
      ok: false, code: "build_file_limit",
      error: `This board has more files than can be copied at once (up to ${MAX_BUILD_FILES} files and ${MAX_BUILD_FILE_BYTES / (1024 * 1024)} MiB). No copy was made.`,
    });
  }
  const available = new Set(shareable.map((r) => Number(r.id)));
  const sourceTitle = titleFor(open.cards);
  const id = "bb_" + hex(8);
  const sessionId = `sess_${hex(10)}`;
  // The one copy is claimed first: a second press at the same moment finds it and opens it.
  const claimed = await sql<{ id: string }>`
    INSERT INTO buzzy_board_builds (id, user_id, board_id, source_user_id, source_board_id, source_title, source_rev, source_state)
    VALUES (${id}, ${userId}, ${sessionId}, ${src.user_id}, ${src.session_id}, ${sourceTitle}, ${Number(src.rev)}, '{"cards":[],"lines":[]}'::jsonb)
    ON CONFLICT DO NOTHING RETURNING id`;
  if (!claimed.length) {
    const other = await sql<{ id: string; board_id: string; alive: boolean }>`
      SELECT b.id, b.board_id, (s.id IS NOT NULL) AS alive FROM buzzy_board_builds b
      LEFT JOIN buzzy_sessions s ON s.id = b.board_id AND s.user_id = b.user_id
      WHERE b.user_id = ${userId} AND b.source_user_id = ${src.user_id} AND b.source_board_id = ${src.session_id} LIMIT 1`;
    // The other press is still making the copy: say so rather than name a conversation that isn't there yet.
    if (!other[0]?.alive) return reply(409, { ok: false, error: BUSY_COPY, code: "busy" });
    return reply(200, { ok: true, already: true, build: { id: other[0].id, board: other[0].board_id, title: clip("Built on: " + sourceTitle, 120), sourceTitle, owner: shownName(src.name) } });
  }
  try {
  // The work comes too: each file on the board is copied into the builder's account.
  const fileFor = new Map<number, number>();
  const cards: WhiteboardCard[] = [];
  for (const c of open.cards) {
    let file: number | undefined;
    if (c.file !== undefined && available.has(c.file)) {
      if (!fileFor.has(c.file)) {
        const copied = await copyFile(sql, src.user_id, c.file, userId);
        if (copied) fileFor.set(c.file, copied.id);
        await sql`UPDATE buzzy_board_builds SET created_at = now() WHERE id = ${id}`;
      }
      file = fileFor.get(c.file);
    }
    cards.push(boardCardOf(c, file));
  }
  const clean = cleanWhiteboard({
    v: 2,
    cards,
    links: open.lines.map((l, i) => ({ id: "l" + i + "_" + hex(3), from: l.from, to: l.to, ...(l.label ? { label: l.label } : {}) })),
    view: { x: 0, y: 0, z: 1 },
  });
  if (!clean.ok) {
    await sql`DELETE FROM buzzy_board_builds WHERE id = ${id}`;
    return reply(clean.status, { ok: false, error: clean.error, code: clean.code });
  }
  const title = clip("Built on: " + sourceTitle, 120);
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${sessionId}, ${userId}, ${title})`;
  const json = JSON.stringify(clean.state);
  await sql`
    INSERT INTO buzzy_whiteboards (user_id, session_id, state, rev, card_count, bytes)
    VALUES (${userId}, ${sessionId}, ${json}::jsonb, 1, ${clean.cards}, ${clean.bytes})`;
  await insertVersion(sql, userId, sessionId, 1, json, clean);
  // What the builder starts from, as the builder's own copy sees it: what they add or
  // improve later is told apart from this.
  const sourceJson = JSON.stringify(openStateOf(clean.state));
  const kept = await sql<{ id: string }>`UPDATE buzzy_board_builds SET source_state = ${sourceJson}::jsonb WHERE id = ${id} RETURNING id`;
  if (!kept.length) {
    await sql`DELETE FROM buzzy_whiteboard_versions WHERE user_id = ${userId} AND session_id = ${sessionId}`;
    await sql`DELETE FROM buzzy_whiteboards WHERE user_id = ${userId} AND session_id = ${sessionId}`;
    await sql`DELETE FROM buzzy_sessions WHERE id = ${sessionId} AND user_id = ${userId}`;
    return reply(409, { ok: false, error: BUSY_COPY, code: "busy" });
  }
  return reply(201, { ok: true, build: { id, board: sessionId, title, sourceTitle, owner: shownName(src.name), files: fileFor.size } });
  } catch (e) {
    await sql`DELETE FROM buzzy_board_builds WHERE id = ${id}`;
    await sql`DELETE FROM buzzy_whiteboard_versions WHERE user_id = ${userId} AND session_id = ${sessionId}`;
    await sql`DELETE FROM buzzy_whiteboards WHERE user_id = ${userId} AND session_id = ${sessionId}`;
    await sql`DELETE FROM buzzy_sessions WHERE id = ${sessionId} AND user_id = ${userId}`;
    throw e;
  }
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

export interface CardText { title: string; body: string; url: string; file?: number; type?: string }
export interface Improved { id: string; before: CardText; after: CardText }
export interface Offer {
  added: OpenCard[]; improved: Improved[]; lines: OpenLine[];
  /** Instruction cards whose change went as a note: their new words, so it is not offered twice. */
  noted?: Array<CardText & { id: string }>;
}

const textOf = (c: OpenCard): CardText => ({ title: c.title, body: c.body, url: c.url, ...(c.file !== undefined ? { file: c.file } : {}), ...(c.type ? { type: c.type } : {}) });
const sameText = (a: CardText, b: CardText) => a.title === b.title && a.body === b.body && a.url === b.url && (a.file ?? null) === (b.file ?? null);
const isEmpty = (c: CardText) => !c.title.trim() && !c.body.trim() && !c.url && c.file === undefined;

/** Clearing part of a card is a removal too. Keep its link/file as one field. */
function withoutRemovals(before: CardText, after: CardText): CardText {
  const link = after.url || after.file !== undefined ? after : before;
  return {
    title: after.title.trim() ? after.title : before.title,
    body: after.body.trim() ? after.body : before.body,
    url: link.url,
    ...(link.file !== undefined ? { file: link.file } : {}),
    ...(link.type ? { type: link.type } : {}),
  };
}

/**
 * What the builder added or improved since the copy. Removals are never part of it, and
 * an instruction card (agent.md, a skill, an API or browser node) is never changed by it:
 * a new one arrives as a note, a change to one arrives as a note beside it.
 */
export function positiveChanges(base: OpenState, now: OpenState): Offer {
  const before = new Map(base.cards.map((c) => [c.id, c]));
  const added: OpenCard[] = [];
  const improved: Improved[] = [];
  const noted: Array<CardText & { id: string }> = [];
  for (const c of now.cards) {
    const b = before.get(c.id);
    if (!b) {
      if (isEmpty(textOf(c))) continue;
      added.push(INSTRUCTION_KINDS.has(c.kind) ? { ...c, kind: "note" } : c);
      continue;
    }
    const was = textOf(b);
    const is = withoutRemovals(was, textOf(c));
    if (sameText(was, is)) continue;
    // Emptying a card takes something away: that is not sent.
    if (isEmpty(is)) continue;
    if (INSTRUCTION_KINDS.has(b.kind)) {
      added.push({ ...c, ...is, id: (c.id.slice(0, 30) + "_note").slice(0, 40), kind: "note", title: clip("Suggested change: " + is.title, 200), x: c.x + 40, y: c.y + 40 });
      noted.push({ id: c.id, ...is });
      continue;
    }
    improved.push({ id: c.id, before: was, after: is });
  }
  const known = new Set([...base.cards.map((c) => c.id), ...added.map((c) => c.id)]);
  const had = new Set(base.lines.map((l) => l.from + "\u0000" + l.to));
  const lines = now.lines.filter((l) => known.has(l.from) && known.has(l.to) && !had.has(l.from + "\u0000" + l.to));
  return { added: added.slice(0, MAX_ADDED), improved: improved.slice(0, MAX_IMPROVED), lines: lines.slice(0, MAX_NEW_LINES), ...(noted.length ? { noted } : {}) };
}

/** The builder's starting point once an offer was answered: it is never offered again. */
export function foldOffer(base: OpenState, o: Offer): OpenState {
  const cards = base.cards.map((c) => {
    const after = o.improved.find((i) => i.id === c.id)?.after ?? (o.noted ?? []).find((n) => n.id === c.id);
    if (!after) return c;
    const next: OpenCard = { ...c, title: after.title, body: after.body, url: after.url };
    if (after.file !== undefined) next.file = after.file; else delete next.file;
    return next;
  });
  const ids = new Set(cards.map((c) => c.id));
  for (const a of o.added) if (!ids.has(a.id)) cards.push(a);
  const have = new Set(base.lines.map((l) => l.from + "\u0000" + l.to));
  const lines = [...base.lines, ...o.lines.filter((l) => !have.has(l.from + "\u0000" + l.to))];
  return { cards, lines };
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

const baseOf = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : v) as OpenState;

async function sendBack(sql: Sql, userId: string, buildId: string, body: unknown): Promise<Reply> {
  if (!BUILD_RE.test(buildId)) return reply(404, { ok: false, error: "There is no such board you built on.", code: "not_found" });
  const rows = await sql<BuildRow>`SELECT * FROM buzzy_board_builds WHERE id = ${buildId} AND user_id = ${userId} LIMIT 1`;
  const build = rows[0];
  if (!build) return reply(404, { ok: false, error: "There is no such board you built on.", code: "not_found" });
  const open = await sql.query(`SELECT 1 WHERE ${maySee("$1", "$2", "$3")}`, [build.source_user_id, build.source_board_id, userId]);
  if (!open.length) {
    return reply(409, { ok: false, error: "Its owner stopped sharing, so changes can't be sent to them now.", code: "not_shared_any_more" });
  }
  const mine = await getWhiteboard(sql, userId, build.board_id);
  const offer = positiveChanges(baseOf(build.source_state), openStateOf(mine?.state));
  const summary = summarise(offer);
  if (!summary) {
    return reply(409, { ok: false, error: "You haven't added or improved anything on this board since you last sent it.", code: "nothing_to_send" });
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
  // Each send is its own offer: one still waiting is replaced, so the owner never accepts
  // something other than what they looked at (an Accept names the offer it saw).
  await sql`UPDATE buzzy_board_changes SET status = 'replaced', updated_at = now() WHERE build_id = ${buildId} AND status = 'waiting'`;
  await sql`DELETE FROM buzzy_board_changes WHERE build_id = ${buildId} AND status = 'replaced' AND updated_at < now() - interval '7 days'`;
  await sql`
    INSERT INTO buzzy_board_changes (id, build_id, from_user_id, from_board_id, to_user_id, to_board_id, changes, summary, note)
    VALUES (${id}, ${buildId}, ${userId}, ${build.board_id}, ${build.source_user_id}, ${build.source_board_id}, ${json}::jsonb, ${summary}, ${note})`;
  return reply(201, { ok: true, change: { id, status: "waiting", summary, note } });
}

async function listBuilds(sql: Sql, userId: string): Promise<Reply> {
  const rows = await sql.query(`
    SELECT b.id, b.board_id, b.source_title, b.created_at, w.updated_at AS changed_at, n.title,
      CASE WHEN ${mayName("b.source_user_id", "b.source_board_id", "$1")} THEN u.name END AS owner_name,
      ${briefCards("w.state")} AS cards,
      ${maySee("b.source_user_id", "b.source_board_id", "$1")} AS sharing,
      c.id AS change_id, c.status AS change_status, c.summary AS change_summary, c.updated_at AS change_updated_at
    FROM buzzy_board_builds b
    LEFT JOIN "user" u ON u.id = b.source_user_id
    JOIN buzzy_sessions n ON n.id = b.board_id AND n.user_id = b.user_id
    LEFT JOIN buzzy_whiteboards w ON w.session_id = b.board_id AND w.user_id = b.user_id
    LEFT JOIN LATERAL (
      SELECT id, status, summary, updated_at FROM buzzy_board_changes
      WHERE build_id = b.id AND status <> 'replaced' ORDER BY updated_at DESC LIMIT 1
    ) c ON true
    WHERE b.user_id = $1
    ORDER BY b.created_at DESC
    LIMIT 100`, [userId]) as unknown as Array<{ id: string; board_id: string; source_title: string; created_at: unknown; changed_at: unknown; cards: unknown;
    owner_name: string | null; title: string | null; sharing: boolean;
    change_id: string | null; change_status: string | null; change_summary: string | null; change_updated_at: unknown }>;
  const out = [];
  for (const r of rows) {
    const cards = openStateOf({ cards: jsonOf(r.cards) as WhiteboardCard[] }).cards;
    out.push({
      id: r.id,
      board: r.board_id,
      titles: namesOn(cards),
      kinds: kindsOf(cards),
      ...coverOf(cards),
      updatedAt: iso(r.changed_at ?? r.created_at),
      title: clip(r.title, 120) || "Built on: " + r.source_title,
      sourceTitle: r.source_title,
      owner: shownName(r.owner_name),
      createdAt: iso(r.created_at),
      canSend: r.sharing,
      why: r.sharing ? "" : "Its owner stopped sharing, so changes can't be sent to them now.",
      lastSent: r.change_id ? { id: r.change_id, status: r.change_status, summary: r.change_summary, at: iso(r.change_updated_at) } : null,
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
function offerOf(v: unknown): Offer {
  const o = (typeof v === "string" ? JSON.parse(v) : v) as Partial<Offer> | null;
  return {
    added: Array.isArray(o?.added) ? o!.added.filter((c) => !staysPrivate(c)) : [],
    // Offers sent before this guard must be safe to preview and accept as well.
    improved: Array.isArray(o?.improved) ? o!.improved.map((ch) => ({ ...ch, after: withoutRemovals(ch.before, ch.after) })) : [],
    lines: Array.isArray(o?.lines) ? o!.lines : [], ...(Array.isArray(o?.noted) ? { noted: o!.noted } : {}),
  };
}

function changeOf(r: ChangeRow, viewerId: string, full: boolean) {
  const o = offerOf(r.changes);
  const base = `/api/buzzy/open-boards/changes/${r.id}`;
  const forOwner = r.to_user_id === viewerId;
  return {
    id: r.id,
    from: shownName(r.from_name),
    to: shownName(r.to_name),
    // Only the owner needs to know which of their boards it is for; its title is their conversation's.
    ...(forOwner ? { board: r.to_board_id, boardTitle: clip(r.board_title, 120) || "Idea Board" } : {}),
    summary: r.summary,
    note: r.note,
    status: r.status,
    createdAt: iso(r.created_at),
    updatedAt: iso(r.updated_at),
    decidedAt: iso(r.decided_at),
    ...(full
      ? {
          added: o.added.map((c) => withFileUrl(c, base)),
          improved: o.improved.map((c) => ({ ...c, ...(c.after.file !== undefined ? { fileUrl: `${base}/files/${c.after.file}` } : {}) })),
          lines: o.lines.length,
        }
      : { added: o.added.length, improved: o.improved.length, lines: o.lines.length }),
  };
}

const CHANGE_SELECT = `
  SELECT c.*, fu.name AS from_name, CASE WHEN ${mayName("c.to_user_id", "c.to_board_id", "c.from_user_id")} THEN tu.name END AS to_name, s.title AS board_title
  FROM buzzy_board_changes c
  LEFT JOIN "user" fu ON fu.id = c.from_user_id
  LEFT JOIN "user" tu ON tu.id = c.to_user_id
  LEFT JOIN buzzy_sessions s ON s.id = c.to_board_id AND s.user_id = c.to_user_id`;

async function changeById(sql: Sql, id: string, userId: string): Promise<ChangeRow | null> {
  const rows = await sql.query(`${CHANGE_SELECT} WHERE c.id = $1 AND (c.to_user_id = $2 OR c.from_user_id = $2) LIMIT 1`, [id, userId]) as unknown as ChangeRow[];
  return rows[0] ?? null;
}
async function changesFor(sql: Sql, userId: string, side: "to" | "from"): Promise<ChangeRow[]> {
  const where = side === "to"
    ? `WHERE c.to_user_id = $1 AND c.status <> 'replaced' ORDER BY (c.status = 'waiting') DESC, c.updated_at DESC LIMIT 100`
    : `WHERE c.from_user_id = $1 AND c.status <> 'replaced' ORDER BY c.updated_at DESC LIMIT 100`;
  return await sql.query(`${CHANGE_SELECT} ${where}`, [userId]) as unknown as ChangeRow[];
}

/**
 * Accept: what was offered is added to the owner's board. It never writes over a card the
 * owner changed since the copy (the suggestion is added beside it), files are copied into
 * the owner's account, and the board as it was stays in its history.
 */
async function accept(sql: Sql, userId: string, id: string): Promise<Reply> {
  const r = await changeById(sql, id, userId);
  if (!r || r.to_user_id !== userId) return reply(404, { ok: false, error: "There is no such change for you.", code: "not_found" });
  // Claimed first, so two presses can't both add it.
  const claimed = await sql<{ id: string }>`
    UPDATE buzzy_board_changes SET status = 'accepted', decided_at = now(), updated_at = now()
    WHERE id = ${id} AND to_user_id = ${userId} AND status = 'waiting' RETURNING id`;
  if (!claimed.length) {
    const now = (await changeById(sql, id, userId))?.status ?? r.status;
    return reply(409, { ok: false, error: now === "replaced" ? "They sent a newer version of this. Look at that one." : `You already ${now} this.`, code: now === "replaced" ? "replaced" : "already_decided" });
  }
  const undo = async (out: Reply) => {
    await sql`UPDATE buzzy_board_changes SET status = 'waiting', decided_at = NULL, updated_at = now() WHERE id = ${id} AND status = 'accepted'`;
    return out;
  };
  try {
    const offer = offerOf(r.changes);
    const from = shownName(r.from_name);
    // The files come into the owner's account once, whatever happens to the sender's.
    const fileFor = new Map<number, number>();
    let copiedFiles = 0;
    let copiedBytes = 0;
    const fetchFile = async (f: number | undefined) => {
      if (f === undefined) return undefined;
      if (!fileFor.has(f) && copiedFiles < MAX_BUILD_FILES && copiedBytes < MAX_BUILD_FILE_BYTES) {
        const c = await copyFile(sql, r.from_user_id, f, userId);
        if (c) { fileFor.set(f, c.id); copiedFiles++; copiedBytes += c.bytes; }
      }
      return fileFor.get(f);
    };
    for (let attempt = 0; attempt < 3; attempt++) {
      const board = await getWhiteboard(sql, userId, r.to_board_id);
      if (!board) return await undo(reply(409, { ok: false, error: "That board is no longer on your account.", code: "board_gone" }));
      const cards = board.state.cards.map((c) => ({ ...c }));
      const byId = new Map(cards.map((c) => [String(c.id), c]));
      const fresh = (base: string) => { let nid = base.slice(0, 40); while (byId.has(nid)) nid = (base.slice(0, 33) + "_" + hex(3)).slice(0, 40); return nid; };
      let improved = 0;
      let added = 0;
      for (const ch of offer.improved) {
        const c = byId.get(ch.id);
        if (!c) continue;                       // the owner removed it since: not brought back
        // A note in the shared copy may now be an instruction on the owner's board.
        const instruction = INSTRUCTION_KINDS.has(String(c.kind ?? "note"));
        const nowText = { title: String(c.title ?? ""), body: String(c.body ?? ""), url: outsideLink(c.url) };
        const ownFile = OWN_FILE.exec(clip(c.url, 2048).trim());
        const currentFile = ownFile ? Number(ownFile[1]) : undefined;
        const unchanged = !instruction && nowText.title === ch.before.title && nowText.body === ch.before.body && nowText.url === ch.before.url
          && await sameStoredFile(sql, userId, currentFile, r.from_user_id, ch.before.file);
        // A picture they didn't touch stays the owner's own, not the copy that went out and came back.
        const file = unchanged && ch.after.file === ch.before.file ? currentFile : await fetchFile(ch.after.file);
        if (unchanged) {
          c.title = ch.after.title;
          c.body = ch.after.body;
          if (ch.after.url) c.url = ch.after.url;
          if (file !== undefined) { c.url = `/api/buzzy/assets/${file}`; if (ch.after.type) c.contentType = ch.after.type; }
          improved++;
        } else {
          // Theirs stays; an instruction's suggestion is only a note to read.
          const card = boardCardOf({ ...ch.after, id: fresh(ch.id + "_s"), kind: instruction ? "note" : String(c.kind ?? "note"), x: Number(c.x ?? 0) + 40, y: Number(c.y ?? 0) + 40, title: clip(`${ch.after.title || ch.before.title} (suggested by ${from})`, 200) } as OpenCard, file);
          cards.push(card);
          byId.set(String(card.id), card);
          added++;
        }
      }
      const idMap = new Map<string, string>();
      for (const a of offer.added) {
        const nid = fresh(a.id);
        idMap.set(a.id, nid);
        const card = boardCardOf({ ...a, id: nid }, await fetchFile(a.file));
        cards.push(card);
        byId.set(nid, card);
        added++;
      }
      const links = board.state.links.map((l) => ({ ...l }));
      const have = new Set(links.map((l) => l.from + "\u0000" + l.to));
      for (const l of offer.lines) {
        const lf = idMap.get(l.from) ?? l.from;
        const lt = idMap.get(l.to) ?? l.to;
        if (!byId.has(lf) || !byId.has(lt) || have.has(lf + "\u0000" + lt)) continue;
        links.push({ id: "l_" + hex(5), from: lf, to: lt, ...(l.label ? { label: l.label } : {}) });
        have.add(lf + "\u0000" + lt);
      }
      const clean = cleanWhiteboard({ ...board.state, cards, links });
      if (!clean.ok) return await undo(reply(clean.status, { ok: false, error: clean.error, code: clean.code }));
      const json = JSON.stringify(clean.state);
      const moved = await sql<{ rev: number | string }>`
        UPDATE buzzy_whiteboards
        SET state = ${json}::jsonb, rev = rev + 1, card_count = ${clean.cards}, bytes = ${clean.bytes}, updated_at = now()
        WHERE user_id = ${userId} AND session_id = ${r.to_board_id} AND rev = ${board.rev}
        RETURNING rev`;
      if (!moved.length) continue;              // saved on another computer in between: read again
      const rev = Number(moved[0]!.rev);
      await insertVersion(sql, userId, r.to_board_id, rev, json, clean);
      await foldIntoBuild(sql, r.build_id, offer);
      return reply(200, { ok: true, accepted: true, board: r.to_board_id, rev, added, improved });
    }
    return await undo(reply(409, { ok: false, error: "Your board kept changing while this was being added. Try again.", code: "busy" }));
  } catch (e) {
    await undo(reply(500, {}));
    throw e;
  }
}

/** Once an offer is answered, the builder's next send starts after it. */
async function foldIntoBuild(sql: Sql, buildId: string, offer: Offer): Promise<void> {
  const rows = await sql<{ source_state: unknown }>`SELECT source_state FROM buzzy_board_builds WHERE id = ${buildId} LIMIT 1`;
  if (!rows[0]) return;
  const next = JSON.stringify(foldOffer(baseOf(rows[0].source_state), offer));
  await sql`UPDATE buzzy_board_builds SET source_state = ${next}::jsonb WHERE id = ${buildId}`;
}

async function decline(sql: Sql, userId: string, id: string): Promise<Reply> {
  const rows = await sql<{ id: string; build_id: string; changes: unknown }>`
    UPDATE buzzy_board_changes SET status = 'declined', decided_at = now(), updated_at = now()
    WHERE id = ${id} AND to_user_id = ${userId} AND status = 'waiting' RETURNING id, build_id, changes`;
  if (!rows.length) return reply(404, { ok: false, error: "There is no change waiting for you with that name.", code: "not_found" });
  // A "no" is not asked again: the builder's next send starts after it.
  await foldIntoBuild(sql, rows[0]!.build_id, offerOf(rows[0]!.changes));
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
  "tomorrow week weeks year years time times first second third start started " +
  // How people ask BeeZilla for things, not what a board is about: "Tell me what you see based on this
  // image" was offered as an opportunity because both people had asked about a picture (2026-12-23).
  "tell telling told show showing shown look looks looking looked describe described based asked asking image images picture " +
  "pictures photo photos file files skill skills output outputs result results answer answers read reading find found"
).split(/\s+/));

/** The words of a text that say what it is about: 4+ letters, not common, plural folded. */
export function wordsOf(text: string): string[] {
  const out: string[] = [];
  for (const m of text.toLowerCase().matchAll(/[a-z][a-z'-]{3,}/g)) {
    // Counted back by hand: /['-]+$/ looks again from every mark, and one long run of them on a shared
    // board would hold up everyone's Inspiration.
    let end = m[0].length;
    while (end && (m[0][end - 1] === "'" || m[0][end - 1] === "-")) end--;
    let w = m[0].slice(0, end).replace(/'s$/, "");
    if (w.length > 4 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
    if (w.length < 4 || STOP.has(w)) continue;
    out.push(w);
  }
  return out;
}

function boardText(open: OpenState, title: string): string {
  return [title, ...open.cards.map((c) => c.title + " " + c.body)].join("\n");
}

/** Every word on a board, also the ones inside its chats, nodes and flows: judged, never matched as such. */
function boardWords(state: Partial<WhiteboardState>): string[] {
  const out: string[] = [];
  for (const c of Array.isArray(state.cards) ? state.cards : []) {
    out.push([c.title, c.body, c.err, outsideLink(c.url)].filter(Boolean).join("\n"));
    for (const json of [c.chat, c.frames, c.orch, c.node, c.trace]) {
      if (!json) continue;
      let inside: unknown;
      try { inside = JSON.parse(String(json)); } catch { inside = String(json); }
      const open = [inside];
      while (open.length) {
        const v = open.pop();
        if (typeof v === "string") { if (!v.startsWith("/")) out.push(v); } // not the path of a file
        else if (v && typeof v === "object") for (const x of Object.values(v)) open.push(x);
      }
    }
  }
  for (const l of Array.isArray(state.links) ? state.links : []) if (l.label) out.push(String(l.label));
  return out;
}

export interface Talk { id: string; title: string | null; summary: string | null; job_id: string | null; at: unknown }
interface Said { session_id: string; role: string; content: string }

/**
 * Which of these conversations leaveOut() lets through, each judged whole: its name and line, every
 * message, its board and its papers. Too long is out, and so is what comes after the newest
 * MY_MAX_CHARS. Used at once and forgotten: which ones are left out is not stored, logged, counted
 * or told to anyone, the person included.
 */
async function workAmong(sql: Sql, userId: string, all: readonly Talk[]): Promise<{ kept: Set<string>; states: Map<string, WhiteboardState>; messages: Said[] }> {
  const talks = new Map(all.map((t) => [t.id, t] as const));
  if (!talks.size) return { kept: new Set(), states: new Map(), messages: [] };
  const when = (t: Talk) => new Date(String(t.at)).getTime() || 0;
  const ids = [...talks.values()].sort((a, b) => when(b) - when(a)).map((t) => t.id);
  const jobs = [...new Set([...talks.values()].map((t) => t.job_id).filter((j): j is string => !!j))];

  // How long each one is, before any of it is read: too long is out, and so is what comes after
  // the newest MY_MAX_CHARS.
  const long = new Map<string, number>();
  const count = (id: string, n: unknown) => long.set(id, (long.get(id) ?? 0) + Number(n));
  for (const m of await sql<{ session_id: string; n: number | string }>`
    SELECT session_id, sum(length(content)) AS n FROM buzzy_chat_messages
    WHERE user_id = ${userId} AND session_id = ANY(${ids}::text[]) GROUP BY session_id`) count(m.session_id, m.n);
  // A paper belongs to the conversation it was dropped in, or to every one of its project.
  const paperRows = await sql<{ id: string; session_id: string | null; job_id: string | null; n: number | string }>`
    SELECT id, session_id, job_id, length(body) AS n FROM buzzy_papers
    WHERE user_id = ${userId} AND (session_id = ANY(${ids}::text[]) OR (session_id IS NULL AND job_id = ANY(${jobs}::text[])))`;
  const papersOf = (t: Talk) => paperRows.filter((p) => (p.session_id ? p.session_id === t.id : p.job_id === t.job_id));
  for (const t of talks.values()) for (const p of papersOf(t)) count(t.id, p.n);
  const readable: string[] = [];
  let total = 0;
  for (const id of ids) {
    const n = long.get(id) ?? 0;
    if (n > SORT_MAX_CHARS) continue;
    total += n;
    if (total > MY_MAX_CHARS) break;
    readable.push(id);
  }

  const states = new Map((await sql<{ session_id: string; state: unknown }>`
    SELECT session_id, state FROM buzzy_whiteboards
    WHERE user_id = ${userId} AND card_count > 0 AND session_id = ANY(${readable}::text[])`).map((b) => [b.session_id, stateOf(b.state)] as const));
  const messages = await sql<Said>`
    SELECT session_id, role, content FROM buzzy_chat_messages
    WHERE user_id = ${userId} AND session_id = ANY(${readable}::text[]) ORDER BY created_at DESC, id DESC`;
  const read = new Set(readable);
  const paperIds = [...talks.values()].filter((t) => read.has(t.id)).flatMap((t) => papersOf(t).map((p) => p.id));
  const papers = new Map((await sql<{ id: string; filename: string; body: string }>`
    SELECT id, filename, body FROM buzzy_papers WHERE user_id = ${userId} AND id = ANY(${paperIds}::text[])`).map((p) => [p.id, p] as const));
  const said = new Map<string, string[]>();
  for (const m of messages) {
    if (!said.has(m.session_id)) said.set(m.session_id, []);
    said.get(m.session_id)!.push(m.content);
  }

  const kept = new Set<string>();
  for (const id of readable) {
    const t = talks.get(id)!;
    const board = states.get(id);
    const parts = [t.title, t.summary, ...(board ? boardWords(board) : []), ...(said.get(id) ?? [])];
    for (const p of papersOf(t)) parts.push(papers.get(p.id)?.filename ?? null, papers.get(p.id)?.body ?? null);
    if (!leaveOut(parts)) kept.add(id);
    await new Promise<void>((next) => setImmediate(next)); // sixty long ones must not hold up everybody else
  }
  return { kept, states, messages };
}

/** The same for any number of conversations: as many at a time as always fit, so none is out for its place in the row. */
export async function workConversations(sql: Sql, userId: string, all: readonly Talk[]): Promise<Set<string>> {
  const kept = new Set<string>();
  const atOnce = Math.floor(MY_MAX_CHARS / SORT_MAX_CHARS);
  for (let i = 0; i < all.length; i += atOnce) for (const id of (await workAmong(sql, userId, all.slice(i, i + atOnce))).kept) kept.add(id);
  return kept;
}

interface MyWork { boards: { state: WhiteboardState; title: string }[]; titles: string[]; asked: string[] }

/** The person's own work that may be compared: only the conversations workAmong() lets through. */
async function myWork(sql: Sql, userId: string): Promise<MyWork> {
  const recent = await sql<Talk>`
    SELECT id, title, summary, job_id, updated_at AS at FROM buzzy_sessions
    WHERE user_id = ${userId} ORDER BY updated_at DESC LIMIT ${MY_TALKS}`;
  const onBoards = await sql<Talk>`
    SELECT w.session_id AS id, s.title, s.summary, s.job_id, w.updated_at AS at FROM buzzy_whiteboards w
    LEFT JOIN buzzy_sessions s ON s.id = w.session_id AND s.user_id = w.user_id
    WHERE w.user_id = ${userId} AND w.card_count > 0
    ORDER BY w.updated_at DESC LIMIT ${MY_BOARDS}`;
  const work: MyWork = { boards: [], titles: [], asked: [] };
  const { kept, states, messages } = await workAmong(sql, userId, [...onBoards, ...recent]);
  for (const b of onBoards) if (kept.has(b.id) && states.has(b.id)) work.boards.push({ state: states.get(b.id)!, title: clip(b.title, 120) });
  for (const t of recent) if (kept.has(t.id)) work.titles.push(clip(t.title, 120));
  for (const m of messages) if (m.role === "user" && kept.has(m.session_id) && work.asked.length < MY_QUESTIONS) work.asked.push(clip(m.content, 2000));
  return work;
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
  // My side: my boards, my conversations' names and what I asked lately, sorted first. Read here,
  // used here, never stored or sent.
  const work = await myWork(sql, userId);
  const mine = new Map<string, number>();
  // Two nets (#874): whole conversations that are private or mixed are out already (workAmong, privacySort.ts), and of
  // what is left only the work is looked at, line by line (privacyFirst.ts).
  const add = (text: string, weight: number) => { for (const w of wordsOf(workOnly(text).text)) mine.set(w, (mine.get(w) ?? 0) + weight); };
  for (const b of work.boards) add(boardText(openStateOf(b.state), b.title), 2);
  for (const t of work.titles) if (t !== PRIVATE_TITLE) add(t, 2);
  for (const a of work.asked) add(a, 1);
  const none = "Nothing that matches your work yet. When people share boards in Open, BeeZilla shows the ones that could help you here.";
  if (!mine.size) {
    return reply(200, { ok: true, mode: "advocate", active: true, opportunities: [], message: "Once you have a board or a conversation, BeeZilla looks here for shared work that could help with it." });
  }
  const built = new Set((await sql<{ source_user_id: string; source_board_id: string }>`
    SELECT source_user_id, source_board_id FROM buzzy_board_builds WHERE user_id = ${userId}`).map((b) => b.source_user_id + "\u0000" + b.source_board_id));
  const pool = (await sharedRows(sql, OPPORTUNITY_POOL, userId, { notMine: true, except: await teamOf(sql, userId) })).filter((r) => !built.has(r.user_id + "\u0000" + r.session_id));
  const docs = pool.map((r) => {
    const open = openStateOf(stateOf(r.state));
    const title = titleFor(open.cards);
    return { r, open, title, words: new Set(wordsOf(boardText(open, title))) };
  }).filter((d) => hasWork(d.open.cards));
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
    ...(scored.length ? {} : { message: none }),
    opportunities: scored.map(({ d, shared, score }) => ({
      handle: d.r.open_handle,
      board: d.r.session_id,
      title: d.title,
      owner: shownName(d.r.name),
      cards: d.open.cards.length,
      files: d.open.cards.filter((c) => c.file !== undefined).length,
      titles: namesOn(d.open.cards),
      kinds: kindsOf(d.open.cards),
      ...coverOf(d.open.cards, filesBase(d.r)),
      ...songOf(d.open.cards, filesBase(d.r)),
      words: shared.slice(0, 5),
      why: `You both work on ${list(shared.slice(0, 3))}.`,
      score: Math.round(score * 1000) / 1000,
      updatedAt: iso(d.r.updated_at),
    })),
  });
}

// ── the route ────────────────────────────────────────────────────────────

/** Is this a request for a file (served as the file, not as JSON)? */
export const isFilePath = (rest: string) => /^(?:oh_[a-f0-9]{20}\/[A-Za-z0-9_-]{1,80}|changes\/bc_[a-f0-9]{16})\/files\/\d{1,15}$/.test(rest);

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
  before = "",
): Promise<Reply> {
  const parts = rest.split("/").filter((p) => p !== "");
  const want = (m: string) => (method === m ? null : reply(405, { ok: false, error: `Use ${m}.`, code: "method_not_allowed" }));

  // Changes sent to me can always be read and answered: that sends nothing anywhere.
  if (parts[0] === "changes") {
    if (parts.length === 1) {
      const bad = want("GET"); if (bad) return bad;
      const incoming = (await changesFor(sql, userId, "to")).map((r) => changeOf(r, userId, false));
      const outgoing = (await changesFor(sql, userId, "from")).map((r) => changeOf(r, userId, false));
      return reply(200, { ok: true, incoming, outgoing, waiting: incoming.filter((c) => c.status === "waiting").length });
    }
    const id = parts[1] ?? "";
    if (!CHANGE_RE.test(id)) return reply(404, { ok: false, error: "There is no such change.", code: "not_found" });
    if (parts.length === 2) {
      const bad = want("GET"); if (bad) return bad;
      const r = await changeById(sql, id, userId);
      if (!r) return reply(404, { ok: false, error: "There is no such change.", code: "not_found" });
      return reply(200, { ok: true, change: changeOf(r, userId, true), yours: r.to_user_id === userId });
    }
    if (parts.length === 3 && parts[2] === "accept") { const bad = want("POST"); if (bad) return bad; return accept(sql, userId, id); }
    if (parts.length === 3 && parts[2] === "decline") { const bad = want("POST"); if (bad) return bad; return decline(sql, userId, id); }
    return reply(404, { ok: false, error: "Not found", code: "not_found" });
  }

  const gate = await viewerGate(sql, userId, env);
  if (!gate.ok) return gate.reply;
  const mode = gate.mode;

  const inMyBusiness = (r: SharedRow & { company: string | null }) => {
    const open = openStateOf(stateOf(r.state));
    return hasWork(open.cards) ? [{ ...summaryOf(r, userId, open), owner: ownName(r.name), ...(r.company ? { company: clip(r.company, 120) } : {}) }] : [];
  };
  if (parts.length === 0) {
    const bad = want("GET"); if (bad) return bad;
    if (before && !NEXT_RE.test(before)) return reply(400, { ok: false, error: "There is no such page.", code: "bad_page" });
    // My team's own shared boards are listed apart ("From your team"), once, with the first page: what is shared
    // with the business I am in, under its owner's whole name, and the boards of teammates who are in Open.
    const team = await teamOf(sql, userId);
    const rows = await sharedRows(sql, LIST_MAX, userId, { except: team, before, brief: true });
    const theirs = before || !team.length ? [] : await sharedRows(sql, LIST_MAX, userId, { only: team, brief: true });
    const business = before ? [] : await businessRows(sql, LIST_MAX, userId);
    const listed = (r: SharedRow) => {
      const open = openStateOf(stateOf(r.state));
      return hasWork(open.cards) ? [summaryOf(r, userId, open)] : [];
    };
    const last = rows.length === LIST_MAX ? rows[rows.length - 1]! : null;
    const myShared = mode.sharing
      ? Number((await sql<{ n: string | number }>`
          SELECT count(*) AS n FROM buzzy_whiteboards WHERE user_id = ${userId} AND card_count > 0
            AND EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(state->'cards') = 'array' THEN state->'cards' END) c WHERE lower(btrim(COALESCE(c->>'kind', ''))) NOT IN ('person', 'trace'))`)[0]?.n ?? 0)
      : 0;
    return reply(200, {
      ok: true, mode: mode.mode, sharing: mode.sharing, myShared, boards: rows.flatMap(listed),
      next: last ? `${last.at}~${last.session_id}` : null,
      inTeam: team.length > 0, team: [...business.flatMap(inMyBusiness), ...theirs.flatMap(listed)],
    });
  }

  if (parts[0] === "business" && parts.length === 1) {
    const bad = want("GET"); if (bad) return bad;
    const rows = await businessRows(sql, LIST_MAX, userId);
    return reply(200, { ok: true, boards: rows.flatMap(inMyBusiness) });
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
    const r = await sharedOne(sql, handle, boardId, userId);
    if (!r) return reply(404, { ok: false, error: SAYS.notShared, code: "not_shared" });
    const open = openStateOf(stateOf(r.state));
    const base = `/api/buzzy/open-boards/${r.open_handle}/${r.session_id}`;
    return reply(200, {
      ok: true,
      board: { ...summaryOf(r, userId), rev: Number(r.rev), cards: open.cards.map((c) => withFileUrl(c, base)), lines: open.lines },
    });
  }

  return reply(404, { ok: false, error: "Not found", code: "not_found" });
}
