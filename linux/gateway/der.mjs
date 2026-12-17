import { createHash, sign } from "node:crypto";
import { isIP } from "node:net";

function tagged(tag, value) {
  const length = [];
  for (let size = value.length; size > 0; size = Math.floor(size / 256)) length.unshift(size % 256);
  const header = value.length < 128 ? [tag, value.length] : [tag, 0x80 | length.length, ...length];
  return Buffer.concat([Buffer.from(header), value]);
}

export function integer(value) {
  let bytes;
  if (typeof value === "bigint") {
    if (value < 0n) throw new RangeError("DER integer must be positive or zero.");
    const hex = value.toString(16);
    bytes = Buffer.from(hex.length % 2 ? "0" + hex : hex, "hex");
  } else {
    bytes = Buffer.from(value);
  }
  let start = 0;
  while (start < bytes.length && bytes[start] === 0) start++;
  const magnitude = bytes.subarray(start);
  return tagged(2, !magnitude.length || magnitude[0] & 0x80
    ? Buffer.concat([Buffer.of(0), magnitude]) : magnitude);
}

export const bitString = (value, unused = 0) => tagged(3, Buffer.concat([Buffer.of(unused), value]));
export const octetString = (value) => tagged(4, value);
export const nullValue = () => tagged(5, Buffer.alloc(0));
export const boolean = (value) => tagged(1, Buffer.of(value ? 0xff : 0));

export function oid(value) {
  if (!/^\d+(?:\.\d+)+$/.test(value)) throw new Error("Use dotted decimal for a DER object identifier.");
  const [first, second, ...tail] = value.split(".").map(BigInt);
  if (first > 2n || (first < 2n && second > 39n)) throw new Error("The DER object identifier has an invalid prefix.");
  const bytes = [];
  for (let arc of [40n * first + second, ...tail]) {
    const encoded = [Number(arc & 127n)];
    while ((arc >>= 7n) > 0n) encoded.unshift(128 + Number(arc & 127n));
    bytes.push(...encoded);
  }
  return tagged(6, Buffer.from(bytes));
}

export const utf8String = (value) => tagged(12, Buffer.from(value, "utf8"));
export function printableString(value) {
  if (!/^[A-Za-z0-9 '()+,\-./:=?]*$/.test(value)) throw new Error("The value has characters outside the DER PrintableString alphabet.");
  return tagged(19, Buffer.from(value, "ascii"));
}
export function time(date) {
  const year = date.getUTCFullYear();
  const stamp = date.toISOString().slice(0, 19).replace(/[-:T]/g, "") + "Z";
  return year >= 1950 && year < 2050 ? tagged(23, Buffer.from(stamp.slice(2))) : tagged(24, Buffer.from(stamp));
}
export const sequence = (...items) => tagged(0x30, Buffer.concat(items));
export const set = (...items) => tagged(0x31, Buffer.concat(items.sort(Buffer.compare)));
export function context(number, value, { constructed = false } = {}) {
  if (!Number.isInteger(number) || number < 0 || number >= 31) throw new RangeError("Use a context tag from 0 through 30.");
  return tagged(0x80 | (constructed ? 0x20 : 0) | number, value);
}

export function ipBytes(value) {
  const version = isIP(value);
  if (version === 4) return Buffer.from(value.split(".").map(Number));
  if (version !== 6 || value.includes("%")) throw new Error("Use an IP address without a zone for a certificate name.");
  // URL normalizes embedded IPv4 endings and the hex representation before
  // we expand the single "::" compression into the missing 16-bit groups.
  const normalized = new URL("http://[" + value + "]").hostname.slice(1, -1);
  const [prefix, suffix] = normalized.split("::");
  const left = prefix ? prefix.split(":") : [];
  const right = suffix ? suffix.split(":") : [];
  const groups = suffix === undefined ? left : [...left, ...Array(8 - left.length - right.length).fill("0"), ...right];
  const bytes = Buffer.alloc(16);
  groups.forEach((group, index) => bytes.writeUInt16BE(parseInt(group, 16), index * 2));
  return bytes;
}

function names(dnsNames, ipAddresses) {
  return sequence(...dnsNames.map((name) => {
    if (!/^[\x21-\x7e]+$/.test(name)) throw new Error("Use ASCII DNS names in certificate subject alternative names.");
    return context(2, Buffer.from(name, "ascii"));
  }), ...ipAddresses.map((ip) => context(7, ipBytes(ip))));
}

const algorithm = () => sequence(oid("1.2.840.10045.4.3.2"));
const name = (commonName) => commonName ? sequence(set(sequence(oid("2.5.4.3"), utf8String(commonName)))) : sequence();
const extension = (id, value, critical = false) =>
  sequence(oid(id), ...(critical ? [boolean(true)] : []), octetString(value));
const san = (dnsNames, ipAddresses, critical = false) => extension("2.5.29.17", names(dnsNames, ipAddresses), critical);

export function selfSignedCertificate({
  privateKey, publicKey, commonName, dnsNames = [], ipAddresses = [], notBefore, notAfter, serial,
}) {
  const identity = name(commonName);
  const spki = publicKey.export({ type: "spki", format: "der" });
  const { x, y } = publicKey.export({ format: "jwk" });
  // SKI hashes the EC point contained in subjectPublicKey, not the SPKI wrapper.
  const point = Buffer.concat([Buffer.of(4), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]);
  const ski = createHash("sha1").update(point).digest();
  const tbs = sequence(context(0, integer(2n), { constructed: true }), integer(serial), algorithm(), identity,
    sequence(time(notBefore), time(notAfter)), identity, spki,
    context(3, sequence(
      extension("2.5.29.19", sequence(), true), // cA defaults to FALSE, so DER omits it.
      extension("2.5.29.15", bitString(Buffer.of(0x80), 7), true),
      extension("2.5.29.37", sequence(oid("1.3.6.1.5.5.7.3.1"))),
      san(dnsNames, ipAddresses, !commonName),
      extension("2.5.29.14", octetString(ski)),
    ), { constructed: true }));
  const der = sequence(tbs, algorithm(), bitString(sign("sha256", tbs, privateKey)));
  return "-----BEGIN CERTIFICATE-----\n" + der.toString("base64").match(/.{1,64}/g).join("\n") + "\n-----END CERTIFICATE-----\n";
}

export function certificateSigningRequest({ privateKey, publicKey, dnsNames = [], ipAddresses = [] }) {
  const attr = sequence(oid("1.2.840.113549.1.9.14"), set(sequence(san(dnsNames, ipAddresses, true))));
  const info = sequence(integer(0n), name(), publicKey.export({ type: "spki", format: "der" }),
    context(0, attr, { constructed: true })); // Attributes is an implicitly tagged SET OF.
  return sequence(info, algorithm(), bitString(sign("sha256", info, privateKey)));
}
