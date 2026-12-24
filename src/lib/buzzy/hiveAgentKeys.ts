/**
 * Keys for the person's other AI agents (Claude Code, Codex, a script of their own), so that those can
 * take part in the Hive too, with skills/hive (issue #874).
 *
 * A key opens the counter (hiveCounter.ts) and nothing else: passes, and Honey Drops in and out of the
 * person's own wallet. It can't read a conversation, a board, a file or a setting, and it can't make
 * another key: only the person can, signed in.
 *
 * Each key can take only so many Honey Drops out in any thirty days. The person sees and sets that per key, and the
 * counter holds it to that (hive/counter.ts): what an agent keeps in a file on its own computer can't change it.
 *
 * It is long and random, shown once, and kept here only as a hash, so nobody can read it back out of
 * the database, not even us. The day it was last used is kept, never the time: enough to see which key
 * is still in use, and nothing to lay beside what happened on the Hive that minute.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import { clean, honeyMost, honeyOn } from "@/lib/hive/public";
import { CONSUMER_ORIGIN } from "@/lib/product-hosts";
import { isLocalRuntime } from "./cloudSync";
import { notFound, reply, said, wrongMethod, type PersonRoute } from "./door";

export const HIVE_KEY_PREFIX = "hk1.";
/** Keys one person can have at once. */
export const HIVE_KEYS_MOST = 20;
const NAME_MOST = 60;
/** Honey Drops a key can use in thirty days until the person says another number. */
export const KEY_HONEY = 100;
/** The highest they can say: more never leaves a wallet, for all keys and BeeZilla together. */
const honeyTop = (): number => honeyMost().month;
const mostOf = (set: number | null): number => Math.min(honeyTop(), set === null ? KEY_HONEY : Number(set));
const KEY_RE = /^hk1\.[A-Za-z0-9_-]{43}$/;
const ID_RE = /^hk_[a-f0-9]{24}$/;

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");

export interface HiveKey {
  id: string;
  name: string;
  /** Its last four characters, to tell one from another. */
  hint: string;
  createdAt: string;
  /** A day ("2026-12-24"), or null when it was never used. */
  lastUsedOn: string | null;
  /** Honey Drops it can take out in any thirty days, and what it took in the last thirty. */
  most: number;
  used: number;
}
interface KeyRow { id: string; name: string; hint: string; created_at: string; last_used_on: string | null; most_honey: number | null; used: number }
const COLUMNS = `id, name, hint, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS created_at, to_char(last_used_on, 'YYYY-MM-DD') AS last_used_on, most_honey,
  (SELECT COALESCE(sum(m.drops), 0) FROM hive_honey_moves m WHERE m.account = buzzy_hive_agent_keys.user_id AND m.by_key = buzzy_hive_agent_keys.id AND m.way = 'out' AND m.day > CURRENT_DATE - 30) AS used`;
const keyOf = (r: KeyRow): HiveKey => ({ id: r.id, name: r.name, hint: r.hint, createdAt: r.created_at, lastUsedOn: r.last_used_on, most: mostOf(r.most_honey), used: Number(r.used) });

/** The keys that work now, oldest first. Never the keys themselves: they are not here. */
export async function listHiveKeys(sql: Sql, userId: string): Promise<HiveKey[]> {
  return (await sql.query<KeyRow>(
    `SELECT ${COLUMNS} FROM buzzy_hive_agent_keys WHERE user_id = $1 AND revoked_at IS NULL ORDER BY buzzy_hive_agent_keys.created_at, id`, [userId])).map(keyOf);
}

/** Make a key. This answer is the only place it is ever written out. */
export async function makeHiveKey(
  sql: Sql, userId: string, rawName: unknown,
): Promise<{ ok: true; key: string; made: HiveKey } | { ok: false; status: number; code: string; error: string }> {
  const name = clean(rawName, NAME_MOST, false);
  if (!name) return { ok: false, status: 400, code: "no_name", error: "Give it a name, so you can tell later which agent has it." };
  const key = HIVE_KEY_PREFIX + randomBytes(32).toString("base64url");
  return sql.transaction!(async (tx) => {
    // One at a time per person, so two presses at once can't both be the twentieth.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${"hive-keys:" + userId}, 0))`;
    const had = await tx<{ n: number }>`SELECT count(*) AS n FROM buzzy_hive_agent_keys WHERE user_id = ${userId} AND revoked_at IS NULL`;
    if (Number(had[0]?.n ?? 0) >= HIVE_KEYS_MOST) {
      return { ok: false as const, status: 409, code: "too_many_keys", error: `You have ${HIVE_KEYS_MOST} keys already. Remove one you don't use any more first.` };
    }
    const rows = await tx.query<KeyRow>(
      `INSERT INTO buzzy_hive_agent_keys (id, user_id, name, key_hash, hint) VALUES ($1, $2, $3, $4, $5) RETURNING ${COLUMNS}`,
      ["hk_" + randomBytes(12).toString("hex"), userId, name, hashOf(key), key.slice(-4)]);
    return { ok: true as const, key, made: keyOf(rows[0]!) };
  });
}

/** How many Honey Drops this key can take out in thirty days, 0 for none. Null when it isn't one of this person's that still works. */
export async function setKeyMost(sql: Sql, userId: string, id: string, most: number): Promise<HiveKey | null> {
  if (!ID_RE.test(id)) return null;
  const rows = await sql.query<KeyRow>(`UPDATE buzzy_hive_agent_keys SET most_honey = $3::int WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING ${COLUMNS}`, [id, userId, most]);
  return rows[0] ? keyOf(rows[0]) : null;
}

/** Stop a key at once. False when it isn't one of this person's that still works. */
export async function removeHiveKey(sql: Sql, userId: string, id: string): Promise<boolean> {
  if (!ID_RE.test(id)) return false;
  return (await sql`
    UPDATE buzzy_hive_agent_keys SET revoked_at = now() WHERE id = ${id} AND user_id = ${userId} AND revoked_at IS NULL RETURNING id`).length > 0;
}

/** Whose key this is. Null for one that never was, one that was removed and one that isn't a key at all: they look the same from outside. */
export async function accountOfKey(sql: Sql, key: string | null | undefined): Promise<{ userId: string; keyId: string; most: number } | null> {
  const k = String(key ?? "");
  if (!KEY_RE.test(k)) return null;
  const r = (await sql<{ id: string; user_id: string; most_honey: number | null; today: boolean | null }>`
    SELECT id, user_id, most_honey, (last_used_on = CURRENT_DATE) AS today FROM buzzy_hive_agent_keys WHERE key_hash = ${hashOf(k)} AND revoked_at IS NULL LIMIT 1`)[0];
  if (!r) return null;
  if (!r.today) await sql`UPDATE buzzy_hive_agent_keys SET last_used_on = CURRENT_DATE WHERE id = ${r.id}`;
  return { userId: r.user_id, keyId: r.id, most: mostOf(r.most_honey) };
}

/**
 * /api/buzzy/hive/keys, for the person signed in. `rest` is what comes after it: nothing, or a key's id.
 *
 *   GET            { keys: [{ id, name, hint, createdAt, lastUsedOn, most, used }], most, honey, honeyTop }    `honey`: whether a key can spend any
 *   POST { name }  { key, id, name, hint, createdAt, lastUsedOn, most, used }    the key, this once
 *   PUT /<id> { most }   how many Honey Drops it can take out in thirty days, from 0 to `honeyTop`
 *   DELETE /<id>
 */
export const hiveKeysRoute: PersonRoute = async (sql, userId, method, rest, body) => {
  // A key made on a computer would be in that computer's own database, where the Hive never looks.
  if (isLocalRuntime()) return said(409, "not_here", `Keys for your other agents are made on ${new URL(CONSUMER_ORIGIN).host}, signed in to your account.`);
  if (rest) {
    if (method === "PUT") {
      if (!Number.isInteger(body.most) || Number(body.most) < 0 || Number(body.most) > honeyTop()) return said(400, "bad_most", `Choose a whole number from 0 to ${honeyTop()}.`);
      const key = await setKeyMost(sql, userId, rest, Number(body.most));
      return key ? reply(200, { ok: true, ...key }) : notFound();
    }
    if (method !== "DELETE") return wrongMethod("PUT or DELETE");
    return (await removeHiveKey(sql, userId, rest)) ? reply(200, { ok: true }) : notFound();
  }
  if (method === "GET") return reply(200, { ok: true, keys: await listHiveKeys(sql, userId), most: HIVE_KEYS_MOST, honey: honeyOn(), honeyTop: honeyTop() });
  if (method !== "POST") return wrongMethod("GET or POST");
  const r = await makeHiveKey(sql, userId, body.name);
  return r.ok ? reply(201, { ok: true, key: r.key, ...r.made }) : said(r.status, r.code, r.error);
};
