/**
 * Delivery evidence (#223).
 *
 * The review measured 136/817 deliveries carrying usage data and zero of them
 * having their artifacts checked: a delivery's links were taken on trust, so a
 * board could show Done with three dead URLs under it and nothing anywhere said
 * so. The trust story rested on harness honesty.
 *
 * This checks each artifact when it is delivered and records the result as a
 * mission comment. It is deliberately **not** blocking: a delivery whose link is
 * broken is still a delivery, and turning evidence into a gate would let a flaky
 * CDN fail someone's work. The board gets the fact; the person decides.
 *
 * A check is a HEAD with a short timeout:
 *   · 2xx/3xx          → reachable
 *   · 401/403/405      → reachable but refusing this method — recorded as such,
 *                        because "the file exists and needs auth" is different
 *                        from "the file is not there"
 *   · 404/410          → not found
 *   · timeout / throw  → unreachable (the honest answer when we cannot tell)
 *   · not an http(s) URL (a file path, a `git:` reference) → skipped, not judged
 *
 * ## The probe never touches a private address
 *
 * The URL comes from an agent, so a HEAD on it is a request the agent can aim.
 * Without a guard, a delivery artifact of `http://169.254.169.254/latest/meta-data/`
 * made the server fetch cloud metadata and put the status in a mission comment;
 * `127.0.0.1`, `10.0.0.0/8` and a redirect onto either were equally reachable.
 * So the probe now refuses, before any socket is opened:
 *
 *   · a scheme that is not http(s), and a host that is not public;
 *   · loopback, private, CGNAT, link-local (including 169.254.169.254), TEST-NET,
 *     multicast, reserved and IPv4-mapped forms — for the literal host and for
 *     every address the name resolves to, since a name is the usual way in;
 *   · `.local`, `.internal`, `.localhost`, `.home.arpa` and `localhost` by name.
 *
 * Redirects are followed by hand, at most three hops, and each hop is checked
 * the same way: a 302 to `http://127.0.0.1/` stops there instead of being
 * followed. A refused link is recorded as "not checked", never as "missing" —
 * we did not look, so we do not claim a fact about it.
 *
 * The address check is a resolution-time check, not a connect-time pin: a name
 * that resolves differently between the check and the socket is out of scope
 * here (undici would need a custom connect), so the honest description is
 * "refuses the obvious ways in", not "immune to DNS rebinding".
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { MissionUsage } from "./types";

export interface ArtifactCheck {
  url: string;
  /** true = answered, false = broken, null = not something we can check. */
  reachable: boolean | null;
  status: number | null;
  note: string;
  /** true = refused before any request was made (private/internal address). */
  blocked?: boolean;
}

export interface ProbeOptions {
  /** A test answers without a network; a future caller can swap in another prober. */
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** Injectable so a test does not need DNS. Returns every address a name resolves to. */
  resolve?: (hostname: string) => Promise<string[]>;
  maxRedirects?: number;
}

const TIMEOUT_MS = 2000;
const MAX_REDIRECTS = 3;

async function defaultResolve(hostname: string): Promise<string[]> {
  const rows = await lookup(hostname, { all: true });
  return rows.map((row) => row.address);
}

/** Loopback, private, CGNAT, link-local (metadata), TEST-NET, multicast, reserved. */
function blockedIPv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // this-network, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
  if (a === 169 && b === 254) return true; // link-local, incl. 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // IETF protocol, TEST-NET-1
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 198 && b === 51 && c === 100) return true; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true; // TEST-NET-3
  if (a >= 224) return true; // multicast, reserved, broadcast
  return false;
}

/** Eight hextets, with an embedded IPv4 tail turned into two of them. */
function expandIPv6(ip: string): number[] | null {
  let text = ip.split("%")[0].toLowerCase();
  const v4tail = text.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (v4tail) {
    const p = v4tail[2].split(".").map(Number);
    if (p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    text = `${v4tail[1]}${((p[0] << 8) | p[1]).toString(16)}:${((p[2] << 8) | p[3]).toString(16)}`;
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - head.length - tail.length;
    if (missing < 0) return null;
    groups = [...head, ...Array<string>(missing).fill("0"), ...tail];
  } else {
    groups = head;
  }
  if (groups.length !== 8) return null;
  const out = groups.map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : Number.NaN));
  return out.some((n) => Number.isNaN(n)) ? null : out;
}

function blockedIPv6(ip: string): boolean {
  const g = expandIPv6(ip);
  if (!g) return true; // unparseable: refuse rather than guess
  if (g.every((n) => n === 0)) return true; // ::
  if (g.slice(0, 7).every((n) => n === 0) && g[7] === 1) return true; // ::1
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique-local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  const asV4 = (hi: number, lo: number) => blockedIPv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  if (g.slice(0, 5).every((n) => n === 0) && g[5] === 0xffff) return asV4(g[6], g[7]); // ::ffff:a.b.c.d
  if (g[0] === 0x0064 && g[1] === 0xff9b && g.slice(2, 6).every((n) => n === 0)) return asV4(g[6], g[7]); // NAT64
  return false;
}

function blockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blockedIPv4(address);
  if (family === 6) return blockedIPv6(address);
  return true;
}

const BLOCKED_NAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "instance-data",
]);
const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".lan", ".onion"];

function webUrl(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (!url.hostname) return null;
  return url;
}

/**
 * Refuse a target before a request is made. A name is checked by what it
 * resolves to, because `https://internal.example/` is the usual way to reach
 * somewhere private — and if resolution fails, the request is allowed to fail
 * as unreachable, which is the honest answer.
 */
async function targetVerdict(
  url: URL,
  resolve: (hostname: string) => Promise<string[]>,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase().replace(/\.$/, "");
  if (!host) return { ok: false, reason: "has no host" };
  const blockedReason = "is a private or internal address";
  if (BLOCKED_NAMES.has(host) || BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    return { ok: false, reason: blockedReason };
  }
  if (isIP(host)) return blockedAddress(host) ? { ok: false, reason: blockedReason } : { ok: true };
  let addresses: string[] = [];
  try {
    addresses = await resolve(host);
  } catch {
    return { ok: true }; // let the request fail on its own, as unreachable
  }
  if (addresses.some(blockedAddress)) return { ok: false, reason: blockedReason };
  return { ok: true };
}

function judged(url: string, status: number): ArtifactCheck {
  if (status >= 200 && status < 400) return { url, reachable: true, status, note: "answered" };
  if (status === 401 || status === 403 || status === 405) {
    return {
      url,
      reachable: true,
      status,
      note: `answered ${status} — the file is there but refuses a plain check`,
    };
  }
  return { url, reachable: false, status, note: `answered ${status}` };
}

/**
 * One artifact. A HEAD with a short timeout, following redirects by hand so
 * every hop is checked; `fetchImpl`, `resolve` and `timeoutMs` exist so a test
 * can answer without a network.
 */
export async function probeArtifact(url: string, opts: ProbeOptions = {}): Promise<ArtifactCheck> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? TIMEOUT_MS;
  const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;
  const resolve = opts.resolve ?? defaultResolve;

  const clean = url.trim();
  const first = webUrl(clean);
  if (!first) {
    return { url: clean, reachable: null, status: null, note: "not a web address — not checked" };
  }

  let target = first;
  try {
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const verdict = await targetVerdict(target, resolve);
      if (!verdict.ok) {
        return {
          url: clean,
          reachable: null,
          status: null,
          blocked: true,
          note: `not checked — ${target.origin} ${verdict.reason}`,
        };
      }
      const res = await fetchImpl(target.toString(), {
        method: "HEAD",
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
      const location = res.headers?.get?.("location") ?? null;
      if (res.status >= 300 && res.status < 400 && location) {
        const next = new URL(location, target);
        if (!webUrl(next.toString())) {
          return {
            url: clean,
            reachable: null,
            status: null,
            blocked: true,
            note: `not checked — the redirect leaves http(s) (${next.origin})`,
          };
        }
        target = next;
        continue;
      }
      return judged(clean, res.status);
    }
    return {
      url: clean,
      reachable: false,
      status: null,
      note: `too many redirects (more than ${maxRedirects})`,
    };
  } catch (e) {
    const name = (e as Error)?.name;
    const why = name === "TimeoutError" || name === "AbortError" ? "no answer in 2 s" : "could not be reached";
    return { url: clean, reachable: false, status: null, note: why };
  }
}

export async function checkArtifacts(
  urls: readonly string[],
  opts: ProbeOptions = {},
): Promise<ArtifactCheck[]> {
  const out: ArtifactCheck[] = [];
  for (const u of urls) out.push(await probeArtifact(u, opts));
  return out;
}

/**
 * The comment a board gets. Written for the person reading the board, not for a
 * log: it says what was checked, what failed, and that the delivery still stands.
 */
export function evidenceNote(checks: readonly ArtifactCheck[]): string | null {
  const judged = checks.filter((c) => c.reachable !== null);
  const refused = checks.filter((c) => c.blocked === true);
  if (!judged.length && !refused.length) return null;
  const broken = judged.filter((c) => c.reachable === false);
  const odd = judged.filter((c) => c.reachable === true && c.status !== null && c.status >= 400);
  if (!broken.length && !odd.length && !refused.length) return null;

  const lines: string[] = [];
  if (judged.length) {
    lines.push(
      `Delivery evidence: ${judged.length} link${judged.length === 1 ? "" : "s"} checked — ` +
        `${judged.length - broken.length} answered` +
        (broken.length ? `, ${broken.length} did not` : "") +
        (odd.length ? `, ${odd.length} answered with a refusal` : "") +
        ".",
    );
  } else {
    lines.push("Delivery evidence: no links could be checked.");
  }
  for (const c of broken) lines.push(`· ${c.url} — ${c.note}`);
  for (const c of odd) lines.push(`· ${c.url} — ${c.note}`);
  // A refused link is named, not silently dropped: an agent handing the server
  // a metadata or loopback address is worth a line on the board — but as "we did
  // not look", never as "it is missing".
  for (const c of refused) lines.push(`· ${c.url} — ${c.note}`);
  lines.push("Recorded, not blocking: the delivery stands.");
  return lines.join("\n");
}

/**
 * Estimated usage (#223, second half): when a delivery reports tokens but no
 * money, say the cost is an estimate rather than leaving the field empty. The
 * field is what analytics splits on, so it has to name its source.
 */
export function withEstimatedSource(usage: MissionUsage | null, estimateUsd: number | null): MissionUsage | null {
  if (!usage) return usage;
  if (typeof usage.estimatedUsd === "number") return usage;
  if (estimateUsd === null || !Number.isFinite(estimateUsd)) return usage;
  return { ...usage, estimatedUsd: Math.round(estimateUsd * 1e6) / 1e6, pricingSource: "estimated-server" };
}
