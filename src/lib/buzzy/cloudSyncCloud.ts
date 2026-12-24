/**
 * The cloud's half of "the cloud comes down; this computer stays here" (cloudSync.ts).
 *
 * What the website does for a computer the person linked:
 *   - LINK: the computer asks for a short code (startLinkCode), the person types it on the
 *     website, signed in, and says yes (approveLinkCode, refused without `confirm: true`), and
 *     the computer collects its key (collectDeviceKey). The key is random, long, shown once and
 *     kept here only as a hash. Unlink on the website stops it at once.
 *   - DOWN: pullPage hands the computer the person's rows changed since its cursor, one kind
 *     at a time, and fileForDevice a file's bytes. Only ever that person's own rows.
 *   - UP: receiveFile and receiveRows take what the person chose to push. They never trust the
 *     computer: every column is one this file knows, every value is checked, the person's id
 *     is the key's, never the request's, and nothing of another person's can be written over.
 *     A row whose cloud copy changed since the computer last saw it is refused (cloud_changed)
 *     unless the person chose to replace it, so a push never silently overwrites the cloud.
 *     Both refuse before anything else while this account is in Lockdown, whatever version of
 *     the app is asking.
 */
import { createHash, randomBytes, randomInt } from "node:crypto";
import { dbSource, type Sql } from "@/lib/db";
import { cleanWhiteboard, getWhiteboard, ownsBoard, saveWhiteboard } from "./whiteboards";
import { saveOrchestrationGraph } from "./graphs";
import { ORCH_SCHEMA } from "./orchestration";
import { LOCKDOWN_CODE, lockdownNow } from "./lockdown";
import { KIND, PUSHABLE_KINDS, PUSH_OFF_THERE, SYNC_KINDS, isoOf, jsonOf, keyTextSql, stampSql, type Row, type SyncKind } from "./cloudSync";

export const DEVICE_KEY_PREFIX = "bzd1.";
/** How long a code shown on a computer stays good. */
export const LINK_CODE_MINUTES = 10;
/** How often a waiting computer may ask whether the person said yes. */
export const LINK_POLL_SECONDS = 5;
/** Letters that cannot be misread or spell words: no vowels, no 0/O/1/I. */
const CODE_LETTERS = "BCDFGHJKLMNPQRSTVWXZ23456789";
/** A page of rows coming down stops near this many bytes of JSON (a board can be 1 MB). */
export const PAGE_BYTES = 4 * 1024 * 1024;
export const PAGE_ROWS = 200;
/** The Library's own limit for one file (chat.nitro.ts ASSET_MAX_BYTES). */
export const FILE_MAX_BYTES = 25 * 1024 * 1024;
/** One push carries at most this many rows (a conversation's messages, its board, its pictures…). */
export const PUSH_MAX_ROWS = 2000;
const TEXT_MAX = 1_000_000;

const sha256 = (v: string | Uint8Array) => createHash("sha256").update(v).digest("hex");
export const accountTag = (userId: string) => sha256("bz-sync-account:" + userId).slice(0, 24);
/** One line of plain text: control characters (a newline, a tab) become spaces. */
export const plainLine = (v: unknown) =>
  Array.from(String(v ?? ""), (ch) => (ch.charCodeAt(0) < 32 || ch.charCodeAt(0) === 127 ? " " : ch)).join("").trim();
const hex = (n: number) => randomBytes(n).toString("hex");

export interface Device { id: string; userId: string; email: string | null; name: string }
export type Refusal = { ok: false; status: number; code: string; error: string };
const refuse = (status: number, code: string, error: string): Refusal => ({ ok: false, status, code, error });

// ── Linking a computer ─────────────────────────────────────────────────────

/** "ABCD-EFGH": what the person reads off the computer and types on the website. */
export function newUserCode(): string {
  let s = "";
  for (let i = 0; i < 8; i++) s += CODE_LETTERS[randomInt(CODE_LETTERS.length)];
  return s.slice(0, 4) + "-" + s.slice(4);
}

/** What the person typed, in the form it is kept ("abcd efgh" → "ABCD-EFGH"). */
export function cleanUserCode(raw: unknown): string | null {
  const s = String(raw ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.length !== 8 || [...s].some((c) => !CODE_LETTERS.includes(c))) return null;
  return s.slice(0, 4) + "-" + s.slice(4);
}

/** A computer asks to be linked. Nobody is signed in yet: the code means nothing until a yes. */
export async function startLinkCode(
  sql: Sql,
  o: { deviceName?: unknown; origin: string },
): Promise<{ ok: true; deviceCode: string; userCode: string; verifyUrl: string; expiresIn: number; interval: number }> {
  const name = plainLine(o.deviceName).slice(0, 80) || "A computer";
  await sql`DELETE FROM buzzy_sync_link_codes WHERE expires_at < now() - interval '1 day'`;
  for (let attempt = 0; attempt < 5; attempt++) {
    const deviceCode = "bzc1." + randomBytes(32).toString("base64url");
    const userCode = newUserCode();
    const made = await sql`
      INSERT INTO buzzy_sync_link_codes (code_hash, user_code, device_name, expires_at)
      VALUES (${sha256(deviceCode)}, ${userCode}, ${name}, now() + ${LINK_CODE_MINUTES}::int * interval '1 minute')
      ON CONFLICT DO NOTHING RETURNING user_code`;
    if (made.length) {
      return {
        ok: true, deviceCode, userCode,
        verifyUrl: `${o.origin.replace(/\/+$/, "")}/buzzy/cloud?code=${encodeURIComponent(userCode)}`,
        expiresIn: LINK_CODE_MINUTES * 60, interval: LINK_POLL_SECONDS,
      };
    }
  }
  throw new Error("could not make a link code");
}

/** The words the website shows before the yes (cloud.html shows exactly these). */
export function linkQuestion(deviceName: string): string {
  return `Link "${deviceName}" to your BeeZilla account? Everything in your account will come down to it by itself. ` +
    "What is made on that computer stays there until someone pushes it to the cloud from it.";
}

/** What a code is for, before the person says yes (the website shows the computer's name). */
export async function describeLinkCode(sql: Sql, rawCode: unknown): Promise<{ ok: true; deviceName: string; question: string } | Refusal> {
  const code = cleanUserCode(rawCode);
  if (!code) return refuse(400, "bad_code", "That code isn't right. It is eight letters and numbers, like ABCD-EFGH.");
  const rows = await sql<{ device_name: string; expired: boolean; used: boolean }>`
    SELECT device_name, expires_at < now() AS expired, (used_at IS NOT NULL OR approved_at IS NOT NULL) AS used
    FROM buzzy_sync_link_codes WHERE user_code = ${code} LIMIT 1`;
  const r = rows[0];
  if (!r) return refuse(404, "unknown_code", "No computer is waiting with that code. Check the code the BeeZilla app shows.");
  if (r.expired) return refuse(410, "expired", "That code has expired. Ask the BeeZilla app for a new one.");
  if (r.used) return refuse(409, "used", "That code was already used.");
  return { ok: true, deviceName: r.device_name, question: linkQuestion(r.device_name) };
}

/** The person, signed in on the website, says yes to linking the computer showing this code. */
export async function approveLinkCode(
  sql: Sql,
  user: { id: string; email: string | null },
  body: { code?: unknown; confirm?: unknown },
): Promise<{ ok: true; deviceName: string } | Refusal> {
  if (body?.confirm !== true) {
    return refuse(400, "confirm_required", "Linking a computer needs your yes: press Yes, link it.");
  }
  const code = cleanUserCode(body.code);
  if (!code) return refuse(400, "bad_code", "That code isn't right. It is eight letters and numbers, like ABCD-EFGH.");
  // The email goes with the key, so the computer can say which account it is linked to.
  const done = await sql<{ device_name: string }>`
    UPDATE buzzy_sync_link_codes
    SET user_id = ${user.id}, user_email = ${user.email}, approved_at = now()
    WHERE user_code = ${code} AND expires_at > now() AND approved_at IS NULL AND used_at IS NULL
    RETURNING device_name`;
  if (!done.length) {
    const known = await describeLinkCode(sql, code);
    return known.ok ? refuse(409, "used", "That code was already used.") : known;
  }
  return { ok: true, deviceName: done[0]!.device_name };
}

/**
 * The computer asks whether the person said yes. Yes once: the key is made, handed over this
 * one time, and only its hash is kept.
 */
export async function collectDeviceKey(
  sql: Sql,
  deviceCode: unknown,
): Promise<{ ok: true; key: string; deviceId: string; email: string | null; account: string } | Refusal> {
  const code = String(deviceCode ?? "");
  if (!/^bzc1\.[A-Za-z0-9_-]{40,60}$/.test(code)) return refuse(400, "bad_code", "That is not a link code.");
  const rows = await sql<{ user_id: string | null; user_email: string | null; device_name: string; expired: boolean; used: boolean; approved: boolean }>`
    SELECT user_id, user_email, device_name, expires_at < now() AS expired, used_at IS NOT NULL AS used, approved_at IS NOT NULL AS approved
    FROM buzzy_sync_link_codes WHERE code_hash = ${sha256(code)} LIMIT 1`;
  const r = rows[0];
  if (!r) return refuse(404, "unknown_code", "No such link code.");
  if (r.used) return refuse(409, "used", "This link code was already used.");
  if (!r.approved || !r.user_id) {
    if (r.expired) return refuse(410, "expired", "Nobody said yes in time. Ask for a new code.");
    return refuse(428, "waiting", "Waiting for you to say yes on the website.");
  }
  const claimed = await sql`
    UPDATE buzzy_sync_link_codes SET used_at = now()
    WHERE code_hash = ${sha256(code)} AND used_at IS NULL RETURNING 1`;
  if (!claimed.length) return refuse(409, "used", "This link code was already used.");
  const key = DEVICE_KEY_PREFIX + randomBytes(32).toString("base64url");
  const deviceId = "dev_" + hex(12);
  const email = r.user_email ?? null;
  await sql`
    INSERT INTO buzzy_sync_devices (id, user_id, email, name, token_hash, last_seen_at)
    VALUES (${deviceId}, ${r.user_id}, ${email}, ${r.device_name}, ${sha256(key)}, now())`;
  // Which account, without saying its id: the computer only needs to tell one account from another.
  return { ok: true, key, deviceId, email, account: accountTag(r.user_id) };
}

/** The computer a key belongs to, or null (unknown, or unlinked on the website). */
export async function deviceOf(sql: Sql, key: string | null | undefined): Promise<Device | null> {
  const k = String(key ?? "");
  if (!k.startsWith(DEVICE_KEY_PREFIX) || k.length > 100) return null;
  const rows = await sql<{ id: string; user_id: string; email: string | null; name: string; stale: boolean }>`
    SELECT id, user_id, email, name, (last_seen_at IS NULL OR last_seen_at < now() - interval '5 minutes') AS stale
    FROM buzzy_sync_devices WHERE token_hash = ${sha256(k)} AND revoked_at IS NULL LIMIT 1`;
  const r = rows[0];
  if (!r) return null;
  if (r.stale) await sql`UPDATE buzzy_sync_devices SET last_seen_at = now() WHERE id = ${r.id}`;
  return { id: r.id, userId: r.user_id, email: r.email, name: r.name };
}

/** The person's linked computers, for the website's Cloud page. */
export async function listDevices(sql: Sql, userId: string) {
  const rows = await sql<{ id: string; name: string; created_at: unknown; last_seen_at: unknown; last_push_at: unknown }>`
    SELECT id, name, created_at, last_seen_at, last_push_at FROM buzzy_sync_devices
    WHERE user_id = ${userId} AND revoked_at IS NULL ORDER BY created_at ASC`;
  return rows.map((r) => ({
    id: r.id, name: r.name, linkedAt: isoOf(r.created_at), lastSeenAt: isoOf(r.last_seen_at), lastPushAt: isoOf(r.last_push_at),
  }));
}

/** Unlink a computer from the website: its key stops working at once. What it has stays on it. */
export async function unlinkDevice(sql: Sql, userId: string, deviceId: string): Promise<boolean> {
  const done = await sql`
    UPDATE buzzy_sync_devices SET revoked_at = now()
    WHERE id = ${deviceId} AND user_id = ${userId} AND revoked_at IS NULL RETURNING 1`;
  return done.length > 0;
}

/** The account a computer is linked to, as the computer shows it. */
export async function deviceStatus(sql: Sql, device: Device) {
  let mode = "advocate";
  try {
    const pm = await sql<{ mode: string }>`SELECT mode FROM buzzy_privacy_mode WHERE user_id = ${device.userId} LIMIT 1`;
    if (pm[0]?.mode) mode = pm[0].mode;
  } catch { /* an older database: the default */ }
  return { ok: true, deviceId: device.id, email: device.email, name: device.name, mode, kinds: SYNC_KINDS.map((k) => k.kind) };
}

// ── Down: the person's rows, changed since the computer last looked ────────

export interface Cursor { s: string; k: string }

function cleanCursor(raw: unknown): Cursor {
  const c = (raw ?? {}) as Partial<Cursor>;
  const s = typeof c.s === "string" && !Number.isNaN(Date.parse(c.s)) ? c.s : "";
  const k = typeof c.k === "string" ? c.k.slice(0, 400) : "";
  return { s, k };
}

/** The SELECT list for a kind coming down (a file's bytes travel on their own). */
function selectList(k: SyncKind): string {
  const cols = [...new Set([...k.key, ...k.columns])].map((c) => `t.${c}`);
  if (k.extra) cols.push(k.extra);
  return cols.join(", ");
}

/**
 * When the oldest transaction still open on this database began (null: none). If that cannot be
 * read on a shared database, nothing is handed out (the computer asks again next minute): a guess
 * could let a cursor pass a row still being written. An embedded database (PGlite, one
 * connection) has nothing else open.
 */
async function openSince(sql: Sql): Promise<string | null> {
  try {
    const rows = await sql.query<{ h: string | null }>(
      `SELECT to_char(min(xact_start) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS h
       FROM pg_stat_activity
       WHERE xact_start IS NOT NULL AND pid <> pg_backend_pid() AND usename = current_user`);
    // Only this app's own database role writes BeeZilla's rows, and its sessions are always fully
    // visible to it; another role's (an admin's psql) are not guarded (docs/beezilla/CLOUD-SYNC.md).
    return rows[0]?.h ?? null;
  } catch (e) {
    if (dbSource === "pglite") return null;
    throw Object.assign(new Error("The cloud can't tell yet what is safe to hand out. Try again in a minute."), { code: "busy", cause: e });
  }
}

export async function pullPage(
  sql: Sql,
  device: Device,
  kindName: unknown,
  afterRaw: unknown,
): Promise<{ ok: true; kind: string; rows: Row[]; next: Cursor; more: boolean } | Refusal> {
  const k = KIND[String(kindName ?? "")];
  if (!k) return refuse(400, "unknown_kind", "No such kind of thing.");
  const after = cleanCursor(afterRaw);
  const own = k.owned ? "t.user_id = $1" : k.owner!;
  // A row's stamp is when its transaction STARTED (now()). While a transaction is still open,
  // rows it writes are not visible yet but will carry its start time; handing out anything at
  // or after the oldest open transaction's start would let the computer's cursor pass them for
  // good. So a page stops just before that moment, and the rest comes next time.
  const horizon = await openSince(sql);
  const text =
    `SELECT ${selectList(k)}, ${stampSql(k)} AS _stamp, ${keyTextSql(k)} AS _k FROM ${k.table} t ` +
    `WHERE ${own}${k.where ? ` AND ${k.where}` : ""} ` +
    `AND ((${k.stamp}) > $2::timestamptz OR ((${k.stamp}) = $2::timestamptz AND ${keyTextSql(k)} > $3)) ` +
    `AND (${k.stamp}) < COALESCE($4::timestamptz, 'infinity'::timestamptz) ` +
    `ORDER BY (${k.stamp}) ASC, ${keyTextSql(k)} ASC LIMIT ${PAGE_ROWS + 1}`;
  const got = await sql.query<Row>(text, [device.userId, after.s || "-infinity", after.k, horizon]);
  const rows: Row[] = [];
  let bytes = 0;
  let more = got.length > PAGE_ROWS;
  for (const r of got.slice(0, PAGE_ROWS)) {
    const size = JSON.stringify(r).length;
    if (rows.length && bytes + size > PAGE_BYTES) { more = true; break; }
    rows.push(r);
    bytes += size;
  }
  const last = rows[rows.length - 1];
  const next = last ? { s: String(last._stamp), k: String(last._k) } : after;
  return { ok: true, kind: k.kind, rows, next, more };
}

/** A file's bytes, only the person's own. */
export async function fileForDevice(sql: Sql, device: Device, idRaw: unknown) {
  const id = Number(idRaw);
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const rows = await sql<{ filename: string; content_type: string | null; body: Uint8Array; sha256: string }>`
    SELECT filename, content_type, body, sha256 FROM buzzy_assets WHERE id = ${id} AND user_id = ${device.userId} LIMIT 1`;
  return rows[0] ?? null;
}

// ── Up: what the person chose to push ──────────────────────────────────────

/** A file the person pushed. Kept once per account however often it is sent (its sha256). */
export async function receiveFile(
  sql: Sql,
  device: Device,
  meta: { sha256?: unknown; filename?: unknown; contentType?: unknown; relPath?: unknown; sessionId?: unknown; jobId?: unknown },
  body: Uint8Array,
): Promise<{ ok: true; id: number } | Refusal> {
  if (await lockdownNow(sql, device.userId)) return refuse(403, LOCKDOWN_CODE, PUSH_OFF_THERE);
  if (!body.byteLength) return refuse(400, "empty", "That file is empty.");
  if (body.byteLength > FILE_MAX_BYTES) return refuse(413, "too_big", `That file is over ${FILE_MAX_BYTES / 1048576} MB.`);
  const sum = sha256(body);
  if (typeof meta.sha256 === "string" && meta.sha256 && meta.sha256 !== sum) {
    return refuse(400, "damaged", "That file arrived damaged. Push it again.");
  }
  const filename = clipText(meta.filename, 255) || "file";
  const relPath = clipText(meta.relPath, 1024) || filename;
  const type = clipText(meta.contentType, 120) || null;
  let sessionId = clipText(meta.sessionId, 80) || null;
  if (sessionId && !(await ownsRow(sql, "buzzy_sessions", sessionId, device.userId))) sessionId = null;
  const jobId = clipText(meta.jobId, 80) || null;
  const made = await sql<{ id: number }>`
    INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body, session_id, job_id)
    VALUES (${device.userId}, ${sum}, ${filename}, ${relPath}, ${type}, ${body.byteLength}, ${body}, ${sessionId}, ${jobId})
    ON CONFLICT (user_id, sha256) DO NOTHING RETURNING id`;
  const had = made.length ? made : await sql<{ id: number }>`SELECT id FROM buzzy_assets WHERE user_id = ${device.userId} AND sha256 = ${sum} LIMIT 1`;
  await sql`UPDATE buzzy_sync_devices SET last_push_at = now() WHERE id = ${device.id}`;
  return { ok: true, id: Number(had[0]!.id) };
}

export interface PushRow {
  kind: string;
  /** The row's key in the cloud: null for a new message (the cloud numbers it). */
  key: (string | null)[];
  /** The computer's own key for the row, handed back so it can pair the two. */
  local: string;
  values: Row;
  /** The cloud's change stamp the computer last saw, or null for a row new to the cloud. */
  base: string | null;
}
export interface PushResult { local: string; ok: boolean; key?: (string | null)[]; stamp?: string; code?: string; error?: string }

function clipText(v: unknown, max: number): string {
  if (v === null || v === undefined) return "";
  return String(v).split(String.fromCharCode(0)).join("").slice(0, max);
}

const SAFE_ID = /^[A-Za-z0-9_.:-]{1,120}$/;
/** Time columns that are never empty (a missing one is now); every other time column may be. */
const ALWAYS_SET_TIMES = new Set(["created_at", "updated_at", "added_at", "placed_at"]);

async function ownsRow(sql: Sql, table: "buzzy_sessions" | "buzzy_documents" | "buzzy_assets", id: string | number, userId: string): Promise<boolean> {
  const rows = await sql.query(`SELECT 1 FROM ${table} WHERE id = $1 AND user_id = $2 LIMIT 1`, [id, userId]);
  return rows.length > 0;
}

/** A column's value, checked against what the column is: never trusted as it came. */
function valueFor(k: SyncKind, col: string, v: unknown): unknown {
  if (v === undefined || v === null) return null;
  if (k.json?.includes(col)) {
    const j = jsonOf(v);
    const text = JSON.stringify(j ?? null);
    if (text.length > TEXT_MAX) throw Object.assign(new Error(`${col} is too big`), { code: "too_big" });
    return text;
  }
  if (k.times?.includes(col)) return isoOf(v);
  if (typeof v === "boolean" || typeof v === "number") return v;
  if (typeof v === "object") throw Object.assign(new Error(`${col} is not a value`), { code: "bad_row" });
  return clipText(v, TEXT_MAX);
}

async function stampOf(sql: Sql, k: SyncKind, where: string, params: unknown[]): Promise<string | null> {
  const rows = await sql.query<{ s: string }>(`SELECT ${stampSql(k)} AS s FROM ${k.table} t WHERE ${where} LIMIT 1`, params);
  return rows[0]?.s ?? null;
}

/**
 * Take the rows of one push, in the order given (a conversation before its messages and its
 * board). Each row stands or falls on its own; the computer is told which, and why.
 */
export async function receiveRows(sql: Sql, device: Device, rowsRaw: unknown, force = false): Promise<PushResult[] | Refusal> {
  if (await lockdownNow(sql, device.userId)) return refuse(403, LOCKDOWN_CODE, PUSH_OFF_THERE);
  if (!Array.isArray(rowsRaw)) return refuse(400, "bad_push", "Send the rows to push.");
  if (rowsRaw.length > PUSH_MAX_ROWS) return refuse(413, "too_big", `Push at most ${PUSH_MAX_ROWS} things at a time.`);
  const out: PushResult[] = [];
  for (const raw of rowsRaw as PushRow[]) {
    const local = clipText(raw?.local, 400);
    const k = KIND[String(raw?.kind ?? "")];
    if (!k || !PUSHABLE_KINDS.includes(k.kind)) { out.push({ local, ok: false, code: "unknown_kind", error: "That can't be pushed." }); continue; }
    try {
      out.push({ local, ...(await receiveOne(sql, device, k, raw, force)) });
    } catch (e) {
      const err = e as Error & { code?: string };
      out.push({ local, ok: false, code: err.code || "bad_row", error: err.code ? err.message : "That could not be saved in the cloud." });
    }
  }
  await sql`UPDATE buzzy_sync_devices SET last_push_at = now() WHERE id = ${device.id}`;
  return out;
}

type One = Omit<PushResult, "local">;
const changed = (): One => ({ ok: false, code: "cloud_changed", error: "It changed in the cloud too since this computer last saw it." });
const notYours = (): One => ({ ok: false, code: "not_yours", error: "That isn't on your account." });

async function receiveOne(sql: Sql, device: Device, k: SyncKind, raw: PushRow, force: boolean): Promise<One> {
  const u = device.userId;
  const key = Array.isArray(raw.key) ? raw.key.map((v) => (v === null || v === undefined ? null : String(v))) : [];
  const values = (raw.values && typeof raw.values === "object" ? raw.values : {}) as Row;
  const base = typeof raw.base === "string" ? raw.base : null;

  if (k.kind === "message") {
    const sessionId = clipText(values.session_id, 80) || null;
    if (sessionId && !(await ownsRow(sql, "buzzy_sessions", sessionId, u))) return notYours();
    const attempt = `sync:${device.id}:${clipText(raw.local, 200)}`;
    const had = await sql<{ id: number; s: string }>`
      SELECT id, to_char(sync_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS s FROM buzzy_chat_messages
      WHERE user_id = ${u} AND attempt_id = ${attempt} LIMIT 1`;
    if (had.length) return { ok: true, key: [String(had[0]!.id)], stamp: had[0]!.s };
    const made = await sql<{ id: number; s: string }>`
      INSERT INTO buzzy_chat_messages (user_id, job_id, session_id, role, content, model, created_at, attempt_id)
      VALUES (${u}, ${clipText(values.job_id, 80) || null}, ${sessionId}, ${clipText(values.role, 20)},
              ${clipText(values.content, TEXT_MAX)}, ${clipText(values.model, 120) || null},
              COALESCE(${isoOf(values.created_at)}::timestamptz, now()), ${attempt})
      RETURNING id, to_char(sync_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS s`;
    if (sessionId) await sql`UPDATE buzzy_sessions SET updated_at = now() WHERE id = ${sessionId} AND user_id = ${u}`;
    return { ok: true, key: [String(made[0]!.id)], stamp: made[0]!.s };
  }

  if (k.kind === "board") {
    const sessionId = key[0] ?? "";
    if (!(await ownsBoard(sql, u, sessionId)) || sessionId === "talk") return notYours();
    const clean = cleanWhiteboard(jsonOf(values.state));
    if (!clean.ok) return { ok: false, code: clean.code, error: clean.error };
    const current = await getWhiteboard(sql, u, sessionId);
    if (current) {
      const now = await stampOf(sql, k, "t.user_id = $1 AND t.session_id = $2", [u, sessionId]);
      if (!force && now !== base) return changed();
    }
    // Its own History entry ("Pushed from a computer"): the cloud's board before it stays there.
    const saved = await saveWhiteboard(sql, u, sessionId, clean, current ? current.rev : null, "pushed");
    if (!saved.ok) return changed();
    return { ok: true, key: [sessionId], stamp: (await stampOf(sql, k, "t.user_id = $1 AND t.session_id = $2", [u, sessionId])) ?? undefined };
  }

  if (k.kind === "orchestration") {
    const id = key[0] ?? "";
    if (!SAFE_ID.test(id)) return { ok: false, code: "bad_row", error: "That orchestration has no proper id." };
    const spec = jsonOf(values.spec) as Record<string, unknown> | null;
    if (!spec || spec.schema !== ORCH_SCHEMA) return { ok: false, code: "bad_row", error: "Only orchestrations made in the Orchestrate editor can be pushed." };
    const owner = await sql.query<{ user_id: string; version: number; s: string }>(
      `SELECT t.user_id, t.version, ${stampSql(k)} AS s FROM buzzy_graphs t WHERE t.id = $1 LIMIT 1`, [id]);
    if (owner.length && owner[0]!.user_id !== u) return notYours();
    if (owner.length && !force && owner[0]!.s !== base) return changed();
    // The version read with the stamp is the one replaced, checked again as it is written, so an
    // edit on the website between the two is never written over.
    try {
      // Not there when read: only made now, never over one that appeared meanwhile.
      await saveOrchestrationGraph(u, { ...spec, id }, sql,
        !owner.length ? { createOnly: true } : !force ? { expectVersion: Number(owner[0]!.version) } : undefined);
    } catch (e) {
      if ((e as { code?: string }).code === "changed") return changed();
      throw e;
    }
    return { ok: true, key: [id], stamp: (await stampOf(sql, k, "t.id = $1 AND t.user_id = $2", [id, u])) ?? undefined };
  }

  if (k.kind === "file") return { ok: false, code: "bad_row", error: "Files are pushed on their own." };

  // Everything else: one row, upserted by its key, never over another person's row.
  if (key.length !== k.key.length || key.some((v) => v === null || !SAFE_ID.test(v))) {
    return { ok: false, code: "bad_row", error: "That has no proper key." };
  }
  // The rows that hang off a parent must hang off one of this person's.
  if (k.fileKey) {
    for (const c of k.fileKey) {
      const v = key[k.key.indexOf(c)];
      if (!v || !(await ownsRow(sql, "buzzy_assets", Number(v), u))) return notYours();
    }
  }
  if (k.kind === "chat_picture" && !(await ownsRow(sql, "buzzy_sessions", key[0]!, u))) return notYours();
  if (k.kind === "document_version" && !(await ownsRow(sql, "buzzy_documents", key[0]!, u))) return notYours();

  const keyWhere = k.key.map((c, i) => `t.${c}::text = $${i + 1}`).join(" AND ");
  const keyParams = key as string[];
  // Someone else's row is refused before anything is tried (a row's owner never changes).
  if (k.owned) {
    const ownerOf = await sql.query<{ user_id: string }>(`SELECT t.user_id FROM ${k.table} t WHERE ${keyWhere} LIMIT 1`, keyParams);
    if (ownerOf.length && ownerOf[0]!.user_id !== u) return notYours();
  }

  // A column the computer did not send (a computer older than the cloud) is left as it is: the
  // table's default for a new row, the cloud's own value for a row already there.
  const sent = k.columns.filter((c) => c === "updated_at" || ALWAYS_SET_TIMES.has(c) || values[c] !== undefined);
  const cols = [...(k.owned ? ["user_id"] : []), ...k.key, ...sent];
  const params: unknown[] = [];
  const placeholders: string[] = [];
  const put = (v: unknown, cast = "") => { params.push(v); placeholders.push(`$${params.length}${cast}`); };
  if (k.owned) put(u);
  key.forEach((v, i) => put(k.fileKey?.includes(k.key[i]!) ? Number(v) : v));
  for (const c of sent) {
    // A row pushed now changed in the cloud now, by the database's own clock (the one every
    // computer's cursor follows), so the next computer sees it.
    if (c === "updated_at") { placeholders.push("now()"); continue; }
    const v = valueFor(k, c, values[c]);
    if (k.json?.includes(c)) put(v, "::jsonb");
    else if (ALWAYS_SET_TIMES.has(c)) { params.push(v); placeholders.push(`COALESCE($${params.length}::timestamptz, now())`); }
    else if (k.times?.includes(c)) put(v, "::timestamptz");
    else put(v);
  }
  // A computer from before typed titles sends no title_custom. A conversation it makes with a
  // name of its own may have been named by the person, so the new row keeps that name as typed
  // (as migration 0093 did for every title it could not prove automatic); an unnamed one
  // ('New session') stays automatic. For a row already there, see the update rule below.
  const oldComputerTitle = k.columns.includes("title_custom") && values.title_custom === undefined && values.title !== undefined;
  if (oldComputerTitle) {
    cols.push("title_custom");
    params.push(values.title === null ? null : String(values.title));
    placeholders.push(`(coalesce(btrim($${params.length}::text), '') NOT IN ('', 'New session'))`);
  }
  // One statement decides and writes: a row already there is replaced only if it is this
  // person's AND still the version the computer last saw (its stamp is `base`), unless the
  // person chose to replace the cloud's (force). A row the computer has never seen (base null)
  // is never written over. Checked as it is written, so a change on the website a moment
  // before is never lost.
  const updates = sent.map((c) => `${c} = EXCLUDED.${c}`);
  // A computer from before typed titles sends no title_custom. A title it changes may have been
  // typed there, so it is kept as typed: the cloud's summariser must never rename it back.
  if (oldComputerTitle) updates.push("title_custom = t.title_custom OR t.title IS DISTINCT FROM EXCLUDED.title");
  if (k.stamp.includes("sync_at")) updates.push("sync_at = now()");
  // A row not used on the computer since the cloud's last activity (only pinned, summarised…)
  // keeps the cloud's activity time, so it does not jump to the top of every list; its stamp
  // still moves, through the quiet column, so the other computers see the change. A computer
  // that sends no activity time is taken as active, as before.
  const activity = updates.indexOf("updated_at = EXCLUDED.updated_at");
  if (k.quietAt && activity >= 0) {
    params.push(isoOf(values.updated_at));
    const was = `$${params.length}::timestamptz`;
    updates[activity] = `updated_at = CASE WHEN ${was} <= t.updated_at THEN t.updated_at ELSE EXCLUDED.updated_at END`;
    updates.push(`${k.quietAt} = CASE WHEN ${was} <= t.updated_at THEN now() ELSE t.${k.quietAt} END`);
  }
  const conds: string[] = [];
  if (k.owned) conds.push("t.user_id = EXCLUDED.user_id");
  if (!force) {
    if (base) { params.push(base); conds.push(`(${stampSql(k)}) = $${params.length}`); }
    else conds.push("false");
  }
  const text =
    `INSERT INTO ${k.table} AS t (${cols.join(", ")}) VALUES (${placeholders.join(", ")}) ` +
    `ON CONFLICT (${k.pk.join(", ")}) DO ${k.appendOnly ? "NOTHING" : `UPDATE SET ${updates.join(", ")}${conds.length ? ` WHERE ${conds.join(" AND ")}` : ""}`} ` +
    `RETURNING ${stampSql(k)} AS s`;
  const written = await sql.query<{ s: string }>(text, params);
  if (written[0]?.s) return { ok: true, key, stamp: written[0].s };
  // Nothing written: someone else's row, a row that changed in the cloud, or (append-only) the same row again.
  const now = await sql.query<{ user_id?: string; s: string }>(
    `SELECT ${k.owned ? "t.user_id, " : ""}${stampSql(k)} AS s FROM ${k.table} t WHERE ${keyWhere} LIMIT 1`, keyParams);
  if (!now.length) return { ok: false, code: "bad_row", error: "That could not be saved in the cloud." };
  if (k.owned && now[0]!.user_id !== u) return notYours();
  if (k.appendOnly) return { ok: true, key, stamp: now[0]!.s };
  return changed();
}
