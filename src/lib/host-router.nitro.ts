/**
 * Host/product split for the two products that share this repo.
 *
 * Since stage 2 of the split (2026-11-17) there can be TWO services from this one
 * repo: the console service (everything) and the BeeZilla service (consumer
 * surface only). `BZ_SURFACE` says which one this process is:
 *
 *   all     — default, one service, hostname decides (the pre-split behaviour)
 *   buzzy   — consumer service: `/buzzy/*`, the BeeZilla APIs, auth, capability
 *             endpoints and the platform healthcheck. Console paths 404 here.
 *   console — operator service: Buzzy pages 301 to the product domain.
 *
 * The decision itself lives in `./product-surface` as a pure function so
 * `scripts/test-surface-routing.ts` can drive every case in CI. This file is only
 * the h3 adapter: read the request, ask for a decision, act on it. That split
 * exists because a routing bug lands on a page a customer is looking at, and the
 * old version could only be tested by deploying it.
 */
import { defineEventHandler, getRequestURL, sendRedirect, setResponseHeader, setResponseStatus } from "h3";
import type { H3Event } from "h3";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { CONSUMER_ORIGIN, isConsumerHost } from "./product-hosts";
import { decideSurface, moveEnabled, surfaceFromEnv } from "./product-surface";

/** Request host without port, honouring the proxy header Railway sets. */
function requestHost(event: H3Event): string {
  const headers = event.node?.req?.headers ?? {};
  const forwarded = headers["x-forwarded-host"];
  const raw = (Array.isArray(forwarded) ? forwarded[0] : forwarded) ?? headers.host ?? "";
  return String(raw).split(",")[0].trim().toLowerCase().replace(/:\d+$/, "");
}

/** `beezilla.net/`. If the file is ever missing, visitors get Talk as before, not an error. */
async function frontPage(event: H3Event) {
  // The source tree in development, the build output in production (as pages.nitro.ts does).
  for (const file of ["public/front/beezilla.html", ".output/public/front/beezilla.html"]) {
    try {
      const page = await readFile(resolve(process.cwd(), file), "utf8");
      return new Response(event.node?.req?.method === "HEAD" ? null : page, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-cache",
          "x-content-type-options": "nosniff",
          "referrer-policy": "strict-origin-when-cross-origin",
        },
      });
    } catch {
      /* try the next place */
    }
  }
  return sendRedirect(event, "/buzzy/talk", 302);
}

export default defineEventHandler((event) => {
  const url = getRequestURL(event);
  const host = requestHost(event);

  // Nitro decodes public asset paths before lookup. Protect the raw HTML too,
  // including escaped spellings that bypass the extensionless page handler.
  let assetPath = url.pathname.replace(/\/+$/, "");
  try { assetPath = decodeURI(assetPath); } catch { /* Leave malformed paths to the router. */ }
  if (assetPath === "/buzzy/device.html") {
    setResponseHeader(event, "x-frame-options", "DENY");
    setResponseHeader(event, "content-security-policy", "frame-ancestors 'none'");
  }

  const decision = decideSurface({
    surface: surfaceFromEnv(),
    host,
    pathname: url.pathname,
    method: event.node?.req?.method ?? "GET",
    search: url.search,
    moveEnabled: moveEnabled(),
    consumerOrigin: CONSUMER_ORIGIN,
    isConsumerHost: isConsumerHost(host),
  });

  if (decision.kind === "front-page") return frontPage(event);
  if (decision.kind === "redirect") return sendRedirect(event, decision.to, decision.status);
  if (decision.kind === "deny") {
    // Loud on purpose: a console path on the consumer service is a deployment
    // mistake, and a redirect to /buzzy/talk would hide it behind a chat page.
    setResponseStatus(event, decision.status);
    return { error: "Not here", code: "wrong_surface", detail: decision.reason };
  }
  return;
});
