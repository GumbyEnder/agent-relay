/**
 * Nitro handler for /api/recipes/local/** — the app's own recipe shelf.
 *
 * An install on a computer keeps recipes as files in its data folder, not in the website's
 * registry, so these paths never touch the database. Every bundle is checked against the
 * publishers pinned in this build before it is stored AND before it is served: the shelf is not
 * a way to launder a recipe nobody vouches for. Registered ahead of /api/recipes/** (vite.config.ts);
 * on the website there is no such shelf and the answer is 404.
 *
 *   GET  /api/recipes/local           what is on the shelf
 *   POST /api/recipes/local           add a bundle ({ bundle: base64 })
 *   POST /api/recipes/local/verify    check a bundle without keeping it
 *   GET  /api/recipes/local/catalog   what the catalog offers
 *   POST /api/recipes/local/fetch     download one from the catalog ({ id })
 */
import { defineEventHandler, getMethod, readBody, setResponseStatus } from "h3";
import { isLocalRuntime, localDataDir } from "@/lib/runtime";
import { resolveLocalRequester } from "@/lib/local-owner";
import { listRecipes, putRecipe } from "./cache";
import { catalogBaseUrl, fetchCatalog, installRecipe } from "./catalog";
import { defaultAnchors, verifyTrustedBundle } from "./trust";

export default defineEventHandler(async (event) => {
  if (!isLocalRuntime()) {
    setResponseStatus(event, 404);
    return { ok: false, error: "Not found", code: "not_found" };
  }
  const method = getMethod(event);
  const path = new URL(event.req.url, "http://127.0.0.1").pathname.replace(/\/+$/, "");
  const user = await resolveLocalRequester(new Headers(event.req.headers)).catch(() => null);
  if (!user) {
    setResponseStatus(event, 401);
    return { ok: false, error: "Unauthorized", code: "unauthorized" };
  }
  const dataDir = localDataDir();
  const anchors = defaultAnchors();

  // POST body carries the bundle as base64 (a ZIP cannot ride in JSON otherwise).
  let body: unknown = undefined;
  if (method === "POST") body = await readBody(event).catch(() => ({}));

  if (path === "/api/recipes/local" && method === "GET") {
    const listed = listRecipes(dataDir, anchors);
    setResponseStatus(event, 200);
    return { ok: true, pins: anchors.length, ...listed };
  }

  if (path === "/api/recipes/local" && method === "POST") {
    const b64 = typeof (body as { bundle?: unknown })?.bundle === "string"
      ? ((body as { bundle: string }).bundle)
      : "";
    if (!b64) {
      setResponseStatus(event, 400);
      return { ok: false, error: "body.bundle (base64) is required", code: "bad_request" };
    }
    const bytes = new Uint8Array(Buffer.from(b64, "base64"));
    const result = putRecipe(dataDir, bytes, anchors);
    setResponseStatus(event, result.ok ? 201 : 422);
    return {
      ok: result.ok,
      reason: result.verdict.reason,
      detail: result.verdict.detail,
      anchor: result.verdict.anchor,
      cached: result.cached
        ? { id: result.cached.id, version: result.cached.version, title: result.cached.title, sha256: result.cached.sha256 }
        : undefined,
    };
  }

  // The catalog is the only cloud call a local install makes. Listing is
  // read-only; fetching installs ONLY after the bundle verifies against a pinned
  // publisher, so a compromised catalog cannot install code.
  if (path === "/api/recipes/local/catalog" && method === "GET") {
    let base = "";
    try {
      base = catalogBaseUrl();
    } catch (err) {
      setResponseStatus(event, 200);
      return { ok: false, configured: false, entries: [], error: err instanceof Error ? err.message : String(err) };
    }
    if (!base) {
      setResponseStatus(event, 200);
      return { ok: false, configured: false, entries: [], error: "no catalog configured (set BZ_CATALOG_URL)" };
    }
    const result = await fetchCatalog(base);
    setResponseStatus(event, 200);
    return { ok: result.ok, configured: true, catalog: base, entries: result.entries, error: result.error };
  }

  if (path === "/api/recipes/local/fetch" && method === "POST") {
    const id = typeof (body as { id?: unknown })?.id === "string" ? (body as { id: string }).id.trim() : "";
    if (!id) {
      setResponseStatus(event, 400);
      return { ok: false, error: "body.id is required", code: "bad_request" };
    }
    let base = "";
    try {
      base = catalogBaseUrl();
    } catch (err) {
      setResponseStatus(event, 400);
      return { ok: false, error: err instanceof Error ? err.message : String(err), code: "bad_catalog" };
    }
    const listing = await fetchCatalog(base);
    if (!listing.ok) {
      setResponseStatus(event, 502);
      return { ok: false, error: listing.error, code: "catalog_unreachable" };
    }
    const entry = listing.entries.find((e) => e.id === id);
    if (!entry) {
      setResponseStatus(event, 404);
      return { ok: false, error: `no recipe '${id}' in the catalog`, code: "not_found" };
    }
    const installed = await installRecipe(dataDir, entry, { anchors, base });
    setResponseStatus(event, installed.ok ? 201 : 422);
    return {
      ok: installed.ok,
      reason: installed.verdict?.reason,
      detail: installed.verdict?.detail,
      error: installed.error,
      entry: { id: entry.id, version: entry.version, title: entry.title },
      cached: installed.cached
        ? { id: installed.cached.id, version: installed.cached.version, title: installed.cached.title, sha256: installed.cached.sha256 }
        : undefined,
    };
  }

  if (path === "/api/recipes/local/verify" && method === "POST") {
    const b64 = typeof (body as { bundle?: unknown })?.bundle === "string"
      ? ((body as { bundle: string }).bundle)
      : "";
    if (!b64) {
      setResponseStatus(event, 400);
      return { ok: false, error: "body.bundle (base64) is required", code: "bad_request" };
    }
    const verdict = verifyTrustedBundle(new Uint8Array(Buffer.from(b64, "base64")), anchors);
    setResponseStatus(event, 200);
    return {
      ok: verdict.ok,
      trusted: verdict.trusted,
      reason: verdict.reason,
      detail: verdict.detail,
      anchor: verdict.anchor,
      recipe: verdict.manifest
        ? { id: verdict.manifest.id, version: verdict.manifest.version, title: verdict.manifest.listing?.title }
        : undefined,
    };
  }

  setResponseStatus(event, 404);
  return { ok: false, error: "Not found", code: "not_found" };
});
