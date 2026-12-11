/**
 * Shared handler for capability-token endpoints.
 *
 * One shape, two capabilities: inference (our LLM quota) and search (our Brave
 * quota). Both are earned the same way — a signed-in owner asks, we mint a
 * short-lived token bound to their account and scoped to exactly one capability.
 *
 * Kept here rather than duplicated in each nitro file so the auth check, the
 * fail-closed configuration check and the response shape cannot drift apart.
 */
import { getSessionUserFromHeaders } from "./auth/verify.server";
import { getEntitlement, inferenceEndpoint, mintInferenceToken, type TokenScope } from "./buzzy/public";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status, headers: { "content-type": "application/json", "cache-control": "no-store" },
  });

export interface CapabilityResponse {
  ok: boolean;
  token?: string;
  plan?: string;
  expiresAt?: string;
  expiresInSeconds?: number;
  /** where to send the credential — named `baseUrl` for inference, `endpoint` for search */
  endpoint?: string;
  baseUrl?: string;
  model?: string;
  error?: string;
  code?: string;
}

export async function handleCapabilityToken(
  req: Request,
  scope: TokenScope | TokenScope[],
  endpoint: () => { url: string; model?: string },
  label: string,
): Promise<Response> {
  if (req.method !== "POST") {
    // "an inference token", "a search token" — the article is a user-facing string too.
    return json(405, { ok: false, error: `use POST to mint ${label === "inference" ? "an" : "a"} ${label} token`, code: "method_not_allowed" });
  }

  const user = await getSessionUserFromHeaders(req.headers);
  if (!user) {
    return json(401, { ok: false, error: `sign in to use BeeZilla ${label}`, code: "unauthenticated" });
  }

  const body = (await req.json().catch(() => ({}))) as { ttlSeconds?: unknown };
  const ttlSeconds = typeof body?.ttlSeconds === "number" ? body.ttlSeconds : undefined;

  // The plan goes in the claims for observability only; the gateway re-reads it from
  // the database, because a 15-minute-old claim must not outlive a downgrade.
  const ent = await getEntitlement(user.id);
  const result = mintCapabilityToken(user.id, ent.plan, scope, endpoint(), ttlSeconds);
  if (!result.ok) {
    // Configuration, not a user error — say so plainly instead of "unauthorized".
    return json(503, { ok: false, error: result.error ?? `could not mint a ${label} token`, code: "not_configured" });
  }
  return json(200, result);
}

type CapabilityTarget = { url: string; model?: string };
type CapabilityPlan = Awaited<ReturnType<typeof getEntitlement>>["plan"];

export const INFERENCE_TOKEN_SCOPES: TokenScope[] = ["inference", "music"];

export function inferenceTarget(): CapabilityTarget {
  const { baseUrl, model } = inferenceEndpoint();
  return { url: baseUrl, model };
}

export function searchTarget(): CapabilityTarget | null {
  const gateway = (process.env.BZ_SEARCH_GATEWAY_URL ?? "").trim().replace(/\/+$/, "");
  return gateway ? { url: gateway } : null;
}

export function musicTarget(): CapabilityTarget | null {
  const gateway = (process.env.BZ_MUSIC_GATEWAY_URL ?? "").trim().replace(/\/+$/, "");
  return gateway ? { url: `${gateway}/music` } : null;
}

export function mintCapabilityToken(
  userId: string,
  plan: CapabilityPlan,
  scope: TokenScope | TokenScope[],
  target: CapabilityTarget,
  ttlSeconds?: number,
): CapabilityResponse {
  const minted = mintInferenceToken({ userId, scope, plan, ttlSeconds });
  if (!minted.ok || !minted.token || !minted.claims) return { ok: false, error: minted.error };

  return {
    ok: true,
    token: minted.token,
    plan,
    expiresAt: new Date(minted.claims.exp * 1000).toISOString(),
    expiresInSeconds: minted.claims.exp - minted.claims.iat,
    endpoint: target.url,
    // The inference client already reads `baseUrl`; keep both names for shipped clients.
    baseUrl: target.url,
    model: target.model,
  };
}
