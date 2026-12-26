/**
 * The Hive's signing keys: one for passes, one each for report passes and check-up passes, and one for each worth a note of Honey Drops can have.
 *
 * A blind signature says nothing about what was signed, so what a token is WORTH has to be the key
 * itself: the 5-Drop key signs only 5-Drop notes. Everyone gets the same keys (they are published
 * at GET /api/hive/v1), because a key given to one person only would be a way to mark them.
 *
 * The private halves are sealed in the database with the server's own secret. Pass keys last a
 * month and are taken for one more. The keys for report and check-up passes are a week's, Monday to Sunday, and are taken
 * for three days more: that way they can't be saved up (LIMITS.reportsToHide), and everyone who gets one
 * that week has the same. Honey keys last a year and are taken for two more, so nobody's
 * Honey Drops go stale while a computer is switched off.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes, type KeyObject } from "node:crypto";
import type { Sql } from "@/lib/db";
import { isSigned, newSigningKey, openSigningKey, signUnseen } from "./blind";
import { NOTE_VALUES, type PublicKey, type Token, type TokenKind } from "./protocol";

function sealKey(): Buffer {
  const raw =
    process.env.BZ_KEY_SEAL_SECRET?.trim() || process.env.BETTER_AUTH_SECRET?.trim() || process.env.AUTH_SECRET?.trim() ||
    "beezilla-dev-key-seal-not-for-prod";
  return createHash("sha256").update("bee-hive-key:" + raw, "utf8").digest();
}
export function seal(secret: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", sealKey(), iv);
  const ct = Buffer.concat([c.update(secret, "utf8"), c.final()]);
  return ["h1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), ct.toString("base64url")].join(".");
}
export function unseal(sealed: string | null | undefined): string | null {
  const [v, iv, tag, ct] = String(sealed ?? "").split(".");
  if (v !== "h1" || !iv || !tag || !ct) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", sealKey(), Buffer.from(iv, "base64url"));
    d.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([d.update(Buffer.from(ct, "base64url")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

interface KeyRow { id: string; purpose: TokenKind; worth: number; public_key: string; sealed_key: string; signs: boolean; accepts: boolean; until: string }
/** Opened keys, by their public half: an id can be made again when the request that first made it was undone. */
const opened = new Map<string, KeyObject | null>();

async function rowsNow(sql: Sql): Promise<KeyRow[]> {
  return sql<KeyRow>`
    SELECT id, purpose, worth, public_key, sealed_key, (signs_until > now()) AS signs, (accepts_until > now()) AS accepts,
           to_char(accepts_until, 'YYYY-MM-DD') AS until
    FROM hive_keys WHERE accepts_until > now() ORDER BY purpose, worth, signs_until DESC`;
}
function canSign(r: KeyRow): boolean {
  if (!r.signs) return false;
  if (!opened.has(r.public_key)) {
    const pem = unseal(r.sealed_key);
    opened.set(r.public_key, pem ? openSigningKey(pem) : null);
  }
  return !!opened.get(r.public_key);
}

const WANTED: Array<{ purpose: TokenKind; worth: number }> = [
  { purpose: "pass", worth: 0 },
  { purpose: "report", worth: 0 },
  { purpose: "checkup", worth: 0 },
  ...NOTE_VALUES.map((worth) => ({ purpose: "honey" as const, worth })),
];
let making: Promise<void> | null = null;

/** The keys in use now, made if this is the first time or the old ones ran out. */
async function keysNow(sql: Sql): Promise<KeyRow[]> {
  let rows = await rowsNow(sql);
  const missing = () => WANTED.filter((w) => !rows.some((r) => r.purpose === w.purpose && Number(r.worth) === w.worth && canSign(r)));
  if (!missing().length) return rows;
  // One maker per process; two processes at once each make a key and the first one in keeps its
  // place (the id says which month or year it is for), so everyone still ends up with the same.
  making ??= (async () => {
    const at = new Date();
    // The database's own Monday: it is the one that says when a key stops.
    const [week] = await sql<{ monday: string }>`SELECT to_char(date_trunc('week', now() AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS monday`;
    for (const w of missing()) {
      const aWeek = w.purpose === "report" || w.purpose === "checkup";
      const period = aWeek ? week!.monday : w.purpose === "pass" ? at.toISOString().slice(0, 7) : String(at.getUTCFullYear());
      const sealedElsewhere = rows.some((r) => r.purpose === w.purpose && Number(r.worth) === w.worth && r.signs && !canSign(r));
      const id = `${w.purpose}${w.worth ? "-" + w.worth : ""}-${period}${sealedElsewhere ? "-" + randomBytes(3).toString("hex") : ""}`;
      const k = await newSigningKey();
      const [signs, accepts] = aWeek ? ["7 days", "10 days"] : w.purpose === "pass" ? ["1 month", "2 months"] : ["1 year", "3 years"];
      await sql.query(
        `INSERT INTO hive_keys (id, purpose, worth, public_key, sealed_key, signs_until, accepts_until)
         VALUES ($1, $2, $3, $4, $5, $8::timestamptz + $6::interval, $8::timestamptz + $7::interval) ON CONFLICT (id) DO NOTHING`,
        [id, w.purpose, w.worth, k.publicKey, seal(k.privateKey), signs, accepts, aWeek ? week!.monday + "T00:00:00Z" : at.toISOString()],
      );
    }
  })().finally(() => { making = null; });
  await making;
  rows = await rowsNow(sql);
  return rows;
}

/** What everyone is told: the keys that sign now, and the older ones still taken. */
export async function publicKeys(sql: Sql): Promise<Array<PublicKey & { signs: boolean }>> {
  return (await keysNow(sql)).map((r) => ({
    id: r.id, for: r.purpose, worth: Number(r.worth), key: r.public_key, until: r.until, signs: canSign(r),
  }));
}

/** What wrapped numbers would be worth, before any is signed: signing is the heavy part, and an amount can be refused without it. */
export async function worthAsked(sql: Sql, purpose: TokenKind, asked: Array<{ key: string }>): Promise<number | null> {
  const rows = (await keysNow(sql)).filter((k) => k.purpose === purpose && canSign(k));
  let worth = 0;
  for (const a of asked) {
    const r = rows.find((k) => k.id === a.key);
    if (!r) return null;
    worth += Number(r.worth);
  }
  return worth;
}

/** Sign wrapped numbers. Null when a key is unknown, of the other kind, or a number is not one it can sign. */
export async function signAll(sql: Sql, purpose: TokenKind, asked: Array<{ key: string; blinded: string }>): Promise<{ signed: string[]; worth: number } | null> {
  const rows = await keysNow(sql);
  const signed: string[] = [];
  let worth = 0;
  for (const a of asked) {
    const r = rows.find((k) => k.id === a.key && k.purpose === purpose);
    if (!r || !canSign(r)) return null;
    const s = signUnseen(opened.get(r.public_key)!, r.public_key, String(a.blinded ?? ""));
    if (!s) return null;
    signed.push(s);
    worth += Number(r.worth);
  }
  return { signed, worth };
}

/** What these tokens are worth together, or null when one of them is not the Hive's, is too old, or is for something else. */
export async function worthOf(sql: Sql, purpose: TokenKind, tokens: Token[]): Promise<number | null> {
  const rows = await rowsNow(sql);
  let worth = 0;
  for (const t of tokens) {
    const r = rows.find((k) => k.id === t?.key && k.purpose === purpose && k.accepts);
    if (!r || typeof t.message !== "string" || typeof t.signature !== "string" || t.message.length > 400) return null;
    // The number is 32 random bytes and then the text it was made with.
    const text = Buffer.from(t.message, "base64url").subarray(32).toString("utf8");
    if (!text.startsWith(`bee-hive:${r.id}:`) || text.length < `bee-hive:${r.id}:`.length + 16) return null;
    if (!isSigned(r.public_key, t.message, t.signature)) return null;
    worth += Number(r.worth);
  }
  return worth;
}
