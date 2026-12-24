/**
 * Public origin for a URL the server hands back (connect snippet, OpenAPI
 * `servers`). `new URL(req.url).origin` is `http://…` behind Railway's TLS
 * terminator, so an agent was told to call http://app.devboards.ai. Build it
 * from the forwarded proto + host, the same way auth/server.ts requestOrigin()
 * builds redirects. Local http stays http; a missing header falls back to the
 * request's own origin.
 */
export function requestPublicOrigin(req: Request, url: URL): string {
  const proto =
    (req.headers.get("x-forwarded-proto") ?? "").split(",")[0]!.trim() ||
    url.protocol.replace(":", "");
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? url.host)
    .split(",")[0]!
    .trim();
  return host ? `${proto}://${host}` : url.origin;
}
