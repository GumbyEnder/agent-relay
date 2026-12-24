/**
 * Signing something without seeing it: the Hive's passes and honey notes.
 *
 * Owner, 2026-12-23: "each time it goes to the cloud and asks something, like the Hive, sorry, it
 * actually uses a different anonymous user… There's no memory of um, the individual BeeZilla
 * install saying something on an individual's behalf. In fact, it shows up as a different BeeZilla
 * install each time. And a different user using it each time."
 *
 * A different name on every request is not enough by itself: whoever hands the names out could keep
 * a list of who got which. So the Hive signs passes and honey notes BLIND. The install makes a
 * random number, wraps it, and the Hive signs the wrapped one (it knows only "this account got one
 * more today"). The install unwraps it, and what comes out is a number with the Hive's own valid
 * signature that the Hive has never seen. When it is used later the Hive can check that it signed
 * it, and that it was not used before, and nothing it holds says who it was given to.
 *
 * This is RFC 9474 (RSA Blind Signatures), variant RSABSSA-SHA384-PSS-Randomized, the one Privacy
 * Pass uses. Not our own invention, on purpose: the raw signing and the final check are both
 * OpenSSL's (node:crypto); only the wrapping and unwrapping, which the RFC spells out step by step,
 * are here. `scripts/test-sweep-hive-blind.ts` runs the RFC's own test vector through it.
 *
 * No imports from the rest of the app: the Hive's client (hive/client.ts) and the helper outside
 * agents run (skills/hive) use the same few functions.
 */
import {
  constants,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPair,
  privateEncrypt,
  publicDecrypt,
  randomBytes,
  verify,
  type KeyObject,
} from "node:crypto";

const HASH = "sha384";
const HASH_LEN = 48;
/** RSABSSA-SHA384-PSS-Randomized: a 48-byte salt and a 32-byte random prefix. */
const SALT_LEN = 48;
const PREFIX_LEN = 32;
/** 2048-bit keys: one signature is about half a millisecond, and a token is 256 bytes. */
export const KEY_BITS = 2048;

const b64 = (b: Uint8Array) => Buffer.from(b).toString("base64url");
const unb64 = (s: string) => Buffer.from(s, "base64url");

function toInt(b: Uint8Array): bigint {
  return b.length ? BigInt("0x" + Buffer.from(b).toString("hex")) : 0n;
}
function toBytes(x: bigint, len: number): Buffer {
  const hex = x.toString(16);
  if (hex.length > len * 2) throw new Error("integer too large");
  return Buffer.from(hex.padStart(len * 2, "0"), "hex");
}
function powMod(base: bigint, exp: bigint, mod: bigint): bigint {
  let out = 1n;
  let b = base % mod;
  for (let e = exp; e > 0n; e >>= 1n) {
    if (e & 1n) out = (out * b) % mod;
    b = (b * b) % mod;
  }
  return out;
}
/** The inverse of a mod n, or null when there is none (then a and n share a factor). */
function inverseMod(a: bigint, n: bigint): bigint | null {
  let [r0, r1] = [n, a % n];
  let [t0, t1] = [0n, 1n];
  while (r1 !== 0n) {
    const q = r0 / r1;
    [r0, r1] = [r1, r0 - q * r1];
    [t0, t1] = [t1, t0 - q * t1];
  }
  if (r0 !== 1n) return null;
  return t0 < 0n ? t0 + n : t0;
}

interface PublicParts { key: KeyObject; n: bigint; e: bigint; bits: number; bytes: number }
const parsed = new Map<string, PublicParts>();

/** A public key as the Hive publishes it: SPKI, base64url. */
function partsOf(publicKey: string): PublicParts {
  const had = parsed.get(publicKey);
  if (had) return had;
  const key = createPublicKey({ key: unb64(publicKey), format: "der", type: "spki" });
  if (key.asymmetricKeyType !== "rsa") throw new Error("not an RSA key");
  const jwk = key.export({ format: "jwk" });
  const nBytes = unb64(String(jwk.n));
  const n = toInt(nBytes);
  const bits = n.toString(2).length;
  if (bits < KEY_BITS) throw new Error("key too small");
  const out = { key, n, e: toInt(unb64(String(jwk.e))), bits, bytes: Math.ceil(bits / 8) };
  if (parsed.size > 200) parsed.clear();
  parsed.set(publicKey, out);
  return out;
}

const digest = (...parts: Uint8Array[]) => {
  const h = createHash(HASH);
  for (const p of parts) h.update(p);
  return h.digest();
};
function mgf1(seed: Uint8Array, len: number): Buffer {
  const out: Buffer[] = [];
  for (let i = 0, have = 0; have < len; i += 1, have += HASH_LEN) {
    const c = Buffer.alloc(4);
    c.writeUInt32BE(i);
    out.push(digest(seed, c));
  }
  return Buffer.concat(out).subarray(0, len);
}
/** EMSA-PSS-ENCODE (RFC 8017, 9.1.1) with SHA-384, MGF1 and a 48-byte salt. */
function pssEncode(message: Uint8Array, emBits: number, salt: Uint8Array): Buffer {
  const emLen = Math.ceil(emBits / 8);
  if (emLen < HASH_LEN + salt.length + 2) throw new Error("encoding error");
  const h = digest(Buffer.alloc(8), digest(message), salt);
  const db = Buffer.concat([Buffer.alloc(emLen - salt.length - HASH_LEN - 2), Buffer.from([1]), salt]);
  const mask = mgf1(h, emLen - HASH_LEN - 1);
  for (let i = 0; i < db.length; i += 1) db[i]! ^= mask[i]!;
  db[0]! &= 0xff >> (8 * emLen - emBits);
  return Buffer.concat([db, h, Buffer.from([0xbc])]);
}

/** What stays with the install between asking for a signature and getting it. */
export interface Wrapped {
  /** What is sent to the Hive to be signed. */
  blinded: string;
  /** Kept here: the number itself (random prefix and message) and what undoes the wrapping. */
  message: string;
  inverse: string;
}

/**
 * Wrap a message so that it can be signed unseen (RFC 9474, Prepare and Blind). `fixed` is for the
 * test vector only: everything random is drawn fresh when it is absent.
 */
export function wrap(publicKey: string, message: Uint8Array, fixed?: { prefix: Uint8Array; salt: Uint8Array; inverse: Uint8Array }): Wrapped {
  const pk = partsOf(publicKey);
  const prepared = Buffer.concat([fixed?.prefix ?? randomBytes(PREFIX_LEN), message]);
  const m = toInt(pssEncode(prepared, pk.bits - 1, fixed?.salt ?? randomBytes(SALT_LEN)));
  for (let i = 0; i < 100; i += 1) {
    // r is uniform in [1, n): drawn a full byte wider than n would bias it, so it is drawn again instead.
    let r: bigint;
    let inv: bigint | null;
    if (fixed) {
      inv = toInt(fixed.inverse);
      const back = inverseMod(inv, pk.n);
      if (back === null) throw new Error("blinding error");
      r = back;
    } else {
      r = toInt(randomBytes(pk.bytes));
      if (r === 0n || r >= pk.n) continue;
      inv = inverseMod(r, pk.n);
      if (inv === null) continue;
    }
    const z = (m * powMod(r, pk.e, pk.n)) % pk.n;
    return { blinded: b64(toBytes(z, pk.bytes)), message: b64(prepared), inverse: b64(toBytes(inv, pk.bytes)) };
  }
  throw new Error("blinding error");
}

/** Unwrap the Hive's signature (RFC 9474, Finalize). Null when it is not a valid signature: nothing is kept then. */
export function unwrap(publicKey: string, w: Wrapped, blindSignature: string): string | null {
  const pk = partsOf(publicKey);
  const z = unb64(blindSignature);
  if (z.length !== pk.bytes) return null;
  const s = (toInt(z) * toInt(unb64(w.inverse))) % pk.n;
  const signature = b64(toBytes(s, pk.bytes));
  return isSigned(publicKey, w.message, signature) ? signature : null;
}

/** Is this the holder's signature under this key? OpenSSL's own RSASSA-PSS check. */
export function isSigned(publicKey: string, message: string, signature: string): boolean {
  try {
    return verify(
      HASH,
      unb64(message),
      { key: partsOf(publicKey).key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: SALT_LEN },
      unb64(signature),
    );
  } catch {
    return false;
  }
}

/**
 * The Hive's side (RFC 9474, BlindSign): sign a wrapped number. It learns nothing from it. The
 * result is checked against the public key before it leaves, as the RFC asks (a fault in the
 * private operation would otherwise give the key away). Null for anything that is not a number
 * this key can sign.
 */
export function signUnseen(privateKey: KeyObject, publicKey: string, blinded: string): string | null {
  const pk = partsOf(publicKey);
  const m = unb64(blinded);
  if (m.length !== pk.bytes || toInt(m) >= pk.n || toInt(m) === 0n) return null;
  const s = privateEncrypt({ key: privateKey, padding: constants.RSA_NO_PADDING }, m);
  const back = publicDecrypt({ key: pk.key, padding: constants.RSA_NO_PADDING }, s);
  if (!back.equals(m)) throw new Error("signing failure");
  return b64(s);
}

/** A new signing key: the public half as it is published, the private half to be sealed and stored. */
export async function newSigningKey(): Promise<{ publicKey: string; privateKey: string }> {
  return new Promise((resolve, reject) => {
    generateKeyPair("rsa", {
      modulusLength: KEY_BITS,
      publicExponent: 0x10001,
      publicKeyEncoding: { type: "spki", format: "der" },
      privateKeyEncoding: { type: "pkcs8", format: "der" },
    }, (err, pub, priv) => (err ? reject(err) : resolve({ publicKey: b64(pub), privateKey: b64(priv) })));
  });
}
export const openSigningKey = (privateKey: string): KeyObject =>
  createPrivateKey({ key: unb64(privateKey), format: "der", type: "pkcs8" });

/** What a token's number says: that it is the Hive's, and for which key, so a signature can't be used for anything else. */
export const tokenText = (keyId: string, serial: string): Buffer => Buffer.from(`bee-hive:${keyId}:${serial}`);

/** What a token's number is kept as once it was used: its hash, so the used list can't be spent from. */
export const fingerprint = (message: string): string => createHash("sha256").update(unb64(message)).digest("base64url");
