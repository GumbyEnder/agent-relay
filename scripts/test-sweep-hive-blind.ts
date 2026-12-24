/**
 * Signing without seeing (src/lib/hive/blind.ts), against RFC 9474's own numbers.
 *
 * The vector is Appendix A's first one, RSABSSA-SHA384-PSS-Randomized, copied as published. Every
 * step is compared, not only the end: a wrapping that happens to unwrap is not the RFC's wrapping.
 *
 * Run: npx tsx scripts/test-sweep-hive-blind.ts
 */
import { createPrivateKey, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import * as B from "../src/lib/hive/blind";
import { newMask, maskName, maskNumber, signAs, signedBy } from "../src/lib/hive/mask";

let failed = 0;
const check = (name: string, ok: unknown, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};

const v = JSON.parse(readFileSync(new URL("../fixtures/hive/rfc9474-pss-randomized.json", import.meta.url), "utf8")) as Record<string, string>;
const hex = (s: string) => Buffer.from(s, "hex");
const u = (s: string) => hex(s).toString("base64url");
const back = (s: string) => Buffer.from(s, "base64url").toString("hex");
const int = (s: string) => BigInt("0x" + s);
const even = (x: bigint) => { const s = x.toString(16); return s.length % 2 ? "0" + s : s; };
const inverse = (a: bigint, n: bigint) => {
  let [r0, r1] = [n, a % n], [t0, t1] = [0n, 1n];
  while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [t0, t1] = [t1, t0 - q * t1]; }
  return t0 < 0n ? t0 + n : t0;
};
const [p, q, d] = [int(v.p!), int(v.q!), int(v.d!)];
const priv = createPrivateKey({
  format: "jwk",
  key: { kty: "RSA", n: u(v.n!), e: u(v.e!), d: u(v.d!), p: u(v.p!), q: u(v.q!), dp: u(even(d % (p - 1n))), dq: u(even(d % (q - 1n))), qi: u(even(inverse(q, p))) },
});
const pub = createPublicKey(priv).export({ type: "spki", format: "der" }).toString("base64url");

const w = B.wrap(pub, hex(v.msg!), { prefix: hex(v.msg_prefix!), salt: hex(v.salt!), inverse: hex(v.inv!) });
check("RFC 9474: the prepared message", back(w.message) === v.prepared_msg);
check("RFC 9474: the wrapped message", back(w.blinded) === v.blinded_msg);
const blindSig = B.signUnseen(priv, pub, w.blinded)!;
check("RFC 9474: the signature on it", back(blindSig) === v.blind_sig);
const sig = B.unwrap(pub, w, blindSig);
check("RFC 9474: the unwrapped signature", sig !== null && back(sig) === v.sig);
check("OpenSSL takes it as an ordinary RSA-PSS signature", B.isSigned(pub, w.message, sig!));

const made = await B.newSigningKey();
const key = B.openSigningKey(made.privateKey);
const text = B.tokenText("pass-1", "0123456789abcdef0123");
const one = B.wrap(made.publicKey, text);
const two = B.wrap(made.publicKey, text);
check("the same thing wrapped twice looks different both times", one.blinded !== two.blinded && one.message !== two.message);
const signedOne = B.signUnseen(key, made.publicKey, one.blinded)!;
const good = B.unwrap(made.publicKey, one, signedOne)!;
check("a new key signs and unwraps", !!good && B.isSigned(made.publicKey, one.message, good));
check("what the signer saw is in none of what is used later", ![one.message, good].some((s) => s.includes(one.blinded.slice(0, 40)) || s.includes(signedOne.slice(0, 40))));
check("the signature is not good for another message", !B.isSigned(made.publicKey, two.message, good));
check("another key's signature unwraps to nothing", B.unwrap(pub, w, u("00".repeat(512))) === null);
check("a wrapped number of the wrong size is refused", B.signUnseen(key, made.publicKey, "AAAA") === null);
check("a number as big as the key is refused", B.signUnseen(key, made.publicKey, Buffer.alloc(256, 0xff).toString("base64url")) === null);
check("zero is refused", B.signUnseen(key, made.publicKey, Buffer.alloc(256).toString("base64url")) === null);
check("rubbish is not a signature", !B.isSigned(made.publicKey, "x", "y") && !B.isSigned("nonsense", one.message, good));
check("a used token is remembered by a hash, not by its number", B.fingerprint(one.message) !== one.message && B.fingerprint(one.message).length === 43);

// Masks.
const m = newMask();
const other = newMask();
check("two masks have nothing in common", m.mask !== other.mask && m.secret !== other.secret && maskNumber(m.mask) !== maskNumber(other.mask));
check("a mask reads as a number", /^BeeZilla \d{3}-\d{4}$/.test(maskName(m.mask)) && maskName(m.mask) === maskName(m.mask));
const h = signAs(m, "POST", "/talks?x=1", '{"a":1}');
const get = (n: string) => h[n] ?? null;
const as = (method: string, path: string, body: string, now?: number) => signedBy(get, method, path, body, now);
check("its signature holds", as("POST", "/talks?x=1", '{"a":1}').ok);
check("not for another body, address or method", !as("POST", "/talks?x=1", '{"a":2}').ok && !as("POST", "/talks?x=2", '{"a":1}').ok && !as("GET", "/talks?x=1", '{"a":1}').ok);
check("not an hour later", !as("POST", "/talks?x=1", '{"a":1}', Date.now() + 3_600_000).ok);
const forged = { ...h, "x-hive-mask": other.mask } as Record<string, string>;
check("not as another mask", !signedBy((n) => forged[n] ?? null, "POST", "/talks?x=1", '{"a":1}').ok);
check("no secret half is ever in what is sent", !JSON.stringify(h).includes(m.secret));

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
