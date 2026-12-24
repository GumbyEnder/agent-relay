/**
 * Which hostname is which product.
 *
 * One deployment serves two products, so the hostname — not the build — decides
 * what a visitor is looking at. This module is deliberately dependency-free
 * (no h3, no React) so the Nitro middleware, the auth config and any server
 * helper can all agree on the answer.
 *
 * Host split (2026-12-09): the app answers on `app.beezilla.net`; `beezilla.net`
 * is a separate marketing service (`GumbyEnder/beezilla-webpage`) that forwards
 * `/buzzy/*` and `/api/*` here. The apex is therefore no longer a consumer host
 * — a request for it that reaches THIS service is stale DNS or a stale bookmark.
 *
 * Both knobs below are env-overridable so the move is a variable change rather
 * than a redeploy, and a bad cutover rolls back in seconds:
 *   BZ_CONSUMER_ORIGIN   canonical origin used in absolute links and redirects
 *   BZ_CONSUMER_HOSTS    comma list of hosts that serve the consumer product
 */

/** The address the product is meant to be reached at. */
const DEFAULT_CONSUMER_ORIGIN = "https://app.beezilla.net";

/**
 * Hosts that present the consumer (BeeZilla) product.
 *
 * Review (room 14771 §1): the apex and www stay on this list by default. The split
 * puts the marketing service on `beezilla.net`, but a request for the apex that still
 * reaches THIS service is stale DNS — and with the apex removed from the compiled
 * default it would be a 404 instead of the 302 to /buzzy/talk, and analytics-id would
 * stop classifying beezilla.net as the BeeZilla project. Serving the front door during
 * propagation is the safe failure. `BZ_CONSUMER_HOSTS` can drop them once the marketing
 * service owns the apex; nothing about the canonical origin changes.
 */
const DEFAULT_CONSUMER_HOSTS = ["app.beezilla.net", "beezilla.net", "www.beezilla.net"];

/**
 * `BZ_CONSUMER_ORIGIN` exists because a merge to `main` deploys production: an
 * env value lets one build serve either hostname, so the DNS move and the code
 * move do not have to be the same instant. Only an http(s) origin is accepted —
 * a malformed value is ignored rather than trusted, because it would end up in
 * every magic link and share URL.
 */
export function consumerOriginFromEnv(env: NodeJS.ProcessEnv | undefined = safeEnv()): string {
  const raw = (env?.BZ_CONSUMER_ORIGIN ?? "").trim().replace(/\/+$/, "");
  if (!raw) return DEFAULT_CONSUMER_ORIGIN;
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" && u.protocol !== "http:") return DEFAULT_CONSUMER_ORIGIN;
    return u.origin;
  } catch {
    return DEFAULT_CONSUMER_ORIGIN;
  }
}

/**
 * `process.env` when there is one. This module is imported by a Nitro server
 * today, but a stray client import must not turn a missing global into a crash
 * at module load — an undefined env simply means "use the compiled default".
 */
function safeEnv(): NodeJS.ProcessEnv | undefined {
  return typeof process !== "undefined" ? process.env : undefined;
}

/** Where the consumer product lives when we send console traffic to it. */
export const CONSUMER_ORIGIN = consumerOriginFromEnv();

/** Consumer hosts, overridable with `BZ_CONSUMER_HOSTS=a,b` (tests, cutover). */
export function consumerHosts(env: NodeJS.ProcessEnv | undefined = safeEnv()): string[] {
  const raw = (env?.BZ_CONSUMER_HOSTS ?? "").trim();
  if (!raw) return DEFAULT_CONSUMER_HOSTS;
  const list = raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return list.length ? list : DEFAULT_CONSUMER_HOSTS;
}

/** True when this hostname serves the BeeZilla product. Port is ignored. */
export function isConsumerHost(host: string | null | undefined): boolean {
  // A port on the Host header is not part of the name. `/:\\d+$/` (two backslashes)
  // matches a colon, a backslash and a "d" — review, room 14771 §2.
  const h = (host ?? "").trim().toLowerCase().replace(/:\d+$/, "");
  if (!h) return false;
  return consumerHosts().includes(h);
}
