/**
 * Masks: the one-time names BeeZilla uses on the Hive.
 *
 * Owner, 2026-12-23: "each time it goes to the cloud and asks something… it actually uses a
 * different anonymous user. So anonymous user 727, and its own ID in the Hive is different every
 * time it asks."
 *
 * A mask is a fresh key pair, made on the person's own side for ONE card or ONE talk and never used
 * for another. Its public half is the name the others see (shown as a number: "BeeZilla 962-4892");
 * its secret half stays with the person's BeeZilla and signs every request that mask makes, so no
 * one else can speak as it, and there is no password or account for the Hive to keep. Two masks of
 * one person have nothing in common: that is what makes two requests impossible to tie together.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from "node:crypto";

export interface Mask {
  /** The public key (raw Ed25519, base64url): the name on the Hive. */
  mask: string;
  /** The secret key (raw seed, base64url). Sealed wherever it is stored; never sent. */
  secret: string;
}

const PUBLIC_DER = Buffer.from("302a300506032b6570032100", "hex");
const SECRET_DER = Buffer.from("302e020100300506032b657004220420", "hex");
export const MASK_RE = /^[A-Za-z0-9_-]{43}$/;
/** How far a request's clock may be off. Every request is safe to repeat, so a replay inside this does nothing new. */
export const CLOCK_SLACK_MS = 5 * 60_000;

export function newMask(): Mask {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "der" },
    privateKeyEncoding: { type: "pkcs8", format: "der" },
  });
  return {
    mask: publicKey.subarray(PUBLIC_DER.length).toString("base64url"),
    secret: privateKey.subarray(SECRET_DER.length).toString("base64url"),
  };
}

/**
 * The number people see: "BeeZilla 962-4892". Worked out from the mask alone, so every side shows
 * the same number for it and a new mask is a new number.
 */
export function maskNumber(mask: string): string {
  const n = createHash("sha256").update("beezilla-hive-number:" + mask).digest().readUIntBE(0, 6) % 9_000_000 + 1_000_000;
  const s = String(n);
  return s.slice(0, 3) + "-" + s.slice(3);
}
export const maskName = (mask: string): string => "BeeZilla " + maskNumber(mask);

const textOf = (method: string, path: string, time: string, body: string) =>
  Buffer.from(["bee-hive-v1", method.toUpperCase(), path, time, createHash("sha256").update(body).digest("base64url")].join("\n"));

/** The headers a mask's request carries. `path` is everything after /api/hive/v1, with its query. */
export function signAs(m: Mask, method: string, path: string, body: string, now = Date.now()): Record<string, string> {
  const time = String(now);
  const key = createPrivateKey({ key: Buffer.concat([SECRET_DER, Buffer.from(m.secret, "base64url")]), format: "der", type: "pkcs8" });
  return {
    "x-hive-mask": m.mask,
    "x-hive-time": time,
    "x-hive-sign": sign(null, textOf(method, path, time, body), key).toString("base64url"),
  };
}

export type Signed = { ok: true; mask: string } | { ok: false; code: "no_mask" | "bad_mask" | "clock" | "bad_sign" };

/** Which mask made this request, if its signature holds. */
export function signedBy(
  get: (header: string) => string | null | undefined,
  method: string,
  path: string,
  body: string,
  now = Date.now(),
): Signed {
  const mask = String(get("x-hive-mask") ?? "").trim();
  if (!mask) return { ok: false, code: "no_mask" };
  if (!MASK_RE.test(mask)) return { ok: false, code: "bad_mask" };
  const time = String(get("x-hive-time") ?? "");
  if (!/^\d{10,16}$/.test(time) || Math.abs(now - Number(time)) > CLOCK_SLACK_MS) return { ok: false, code: "clock" };
  try {
    const key = createPublicKey({ key: Buffer.concat([PUBLIC_DER, Buffer.from(mask, "base64url")]), format: "der", type: "spki" });
    const good = verify(null, textOf(method, path, time, body), key, Buffer.from(String(get("x-hive-sign") ?? ""), "base64url"));
    return good ? { ok: true, mask } : { ok: false, code: "bad_sign" };
  } catch {
    return { ok: false, code: "bad_sign" };
  }
}
