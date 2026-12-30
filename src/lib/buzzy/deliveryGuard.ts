/**
 * One SSRF + shape guard for a delivery destination URL, shared by the
 * connected-account test-connection handshake and the delivery executors so
 * the rule cannot silently diverge between the two doors.
 *
 * The server must not be pointed inside a private network by whatever the page
 * typed. We reject any destination that names or resolves to a loopback,
 * link-local, private, CGNAT, metadata or reserved address — for BOTH http and
 * https — unless the deployment explicitly allows local delivery
 * (BZ_DELIVERY_ALLOW_LOCAL=1, the probe's local stub server).
 *
 * Hostname-string checks are synchronous (IP literals, localhost and the
 * inet_aton shorthand forms) so a test never needs live DNS; DNS-based checks
 * for hostnames are the connection-test's job, where a probe is reached anyway.
 */
import { isIP } from "node:net";
import { isPrivateIp } from "./website";

/** A raw IPv4 shorthand (classic inet_aton / inet_addr) to a dotted quad. */
function normalizeIpv4(hostBase: string): string | null {
  const h = hostBase.toLowerCase();
  if (isIP(h) === 4) return h;
  const parts = h.split(".");
  if (parts.length < 1 || parts.length > 4) return null;
  if (!parts.every((p) => /^\d{1,9}$/.test(p))) return null;
  const toQuad = (v: number) =>
    [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff].join(".");
  if (parts.length === 1) {
    const v = Number(parts[0]);
    return v <= 0xffffffff && parts[0] !== "" ? toQuad(v) : null;
  }
  if (parts.length === 2) {
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    if (a > 255 || b > 0xffffff) return null;
    return toQuad(a * 0x1000000 + b);
  }
  if (parts.length === 3) {
    const a = Number(parts[0]);
    const b = Number(parts[1]);
    const c = Number(parts[2]);
    if (a > 255 || b > 255 || c > 0xffff) return null;
    return toQuad(a * 0x1000000 + b * 0x10000 + c);
  }
  const quad = parts.map(Number);
  if (quad.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return quad.join(".");
}

function isLocalName(host: string): boolean {
  return host === "localhost" || host === "" || host.endsWith(".localhost");
}

/**
 * Returns the canonical URL string when a delivery may be sent to it, else null.
 * `allowLocal` is the explicit deployment override (BZ_DELIVERY_ALLOW_LOCAL=1).
 */
export function cleanDeliveryUrl(raw: unknown, allowLocal: boolean): string | null {
  const s = String(raw ?? "").trim();
  if (!s || s.length > 300) return null;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.username || u.password || u.search || u.hash) return null;
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  const host = u.hostname
    .trim()
    .replace(/^\[|\]$/g, "")
    .toLowerCase();
  if (!host) return null;

  const literal = isIP(host);
  const normalized = normalizeIpv4(host);
  const isPrivate = literal !== 0 ? isPrivateIp(host) : isPrivateIp(normalized ?? host);
  const isLocal = isLocalName(host) || isPrivate;

  // A private/loopback destination needs the explicit local-delivery override,
  // whatever the scheme. Callers elsewhere only ever call with allowLocal for
  // the controlled local stub, never for public traffic.
  if (isLocal && !allowLocal) return null;
  // Plain http to a public host is never allowed — a delivery goes out with
  // transport security unless it is the local stub behind the override.
  if (u.protocol === "http:" && !isLocal) return null;

  return u.toString();
}
