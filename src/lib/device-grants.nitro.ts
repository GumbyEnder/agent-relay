import { assertBodySize, defineEventHandler, getRequestIP } from "h3";
import { isIP } from "node:net";
import { getSessionUserFromHeaders } from "./auth/verify.server";
import { clientIp, getEntitlement, UNKNOWN_IP, type TokenScope } from "./buzzy/public";
import {
  INFERENCE_TOKEN_SCOPES, inferenceTarget, mintCapabilityToken, musicTarget, searchTarget,
} from "./capability-token.server";
import {
  decideDeviceCode, DEVICE_CODE_EXPIRES_IN, DEVICE_POLL_INTERVAL, deviceClientField, disconnectDeviceGrant,
  deviceCredentialAccount, issueDeviceCode, listDeviceGrants, lookupDeviceCode, normalizeUserCode,
  pollDeviceCode, revokeDeviceGrant,
} from "./device-grants.server";
import { CONSUMER_ORIGIN } from "./product-hosts";
import { requestPublicOrigin } from "./request-public-origin";

const json = (status: number, body: unknown) => Response.json(body, {
  status, headers: { "cache-control": "no-store" },
});
const codeUnavailable = "This code is no longer available. Ask your server for a new code.";
const scopes = ["inference", "search", "music"] as const;
const routes = {
  code: "POST", token: "POST", mint: "POST", disconnect: "POST",
  approve: "POST", lookup: "GET", grants: "GET", revoke: "POST",
} as const;

function deviceOrigin(req: Request, url: URL): string | null {
  try {
    const publicUrl = new URL(requestPublicOrigin(req, url));
    if (!["http:", "https:"].includes(publicUrl.protocol) || publicUrl.username || publicUrl.password
        || publicUrl.pathname !== "/" || publicUrl.search || publicUrl.hash) return null;
    return publicUrl.origin;
  } catch {
    return null;
  }
}

function deviceIp(headers: Headers, peer: string | undefined): string {
  for (const address of [clientIp(headers), peer ?? ""]) {
    if (isIP(address) === 4) return address;
    if (isIP(address) === 6) {
      const canonical = new URL(`http://[${address.split("%")[0]}]`).hostname.slice(1, -1);
      // A dual-stack listener can report the same IPv4 address in mapped IPv6 form.
      const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(canonical);
      if (!mapped) return canonical;
      const high = parseInt(mapped[1], 16);
      const low = parseInt(mapped[2], 16);
      return [high >> 8, high & 255, low >> 8, low & 255].join(".");
    }
  }
  return UNKNOWN_IP;
}

function isScope(scope: unknown): scope is TokenScope {
  return scopes.some((known) => known === scope);
}

export default defineEventHandler(async (event) => {
  const req = event.req as Request;
  const url = new URL(req.url);
  const route = url.pathname.slice("/api/device/".length) as keyof typeof routes;
  if (!Object.hasOwn(routes, route)) return json(404, { error: "Not found." });
  if (req.method !== routes[route]) return json(405, { error: "Method not allowed." });

  const credential = /^Bearer (\S+)$/i.exec(req.headers.get("authorization") ?? "")?.[1];
  const deviceRevoked = () => json(401, { ok: false, code: "device_revoked" });
  if (route === "disconnect") {
    return credential && await disconnectDeviceGrant(credential) ? json(200, { ok: true }) : deviceRevoked();
  }
  if (route === "mint" && !credential) return deviceRevoked();

  const origin = deviceOrigin(req, url);
  if ((route === "approve" || route === "revoke") && (!origin || req.headers.get("origin") !== origin)) {
    return json(403, { error: "Open this page on BeeZilla and try again." });
  }

  let body: Record<string, unknown> = {};
  if (req.method === "POST") {
    try {
      await assertBodySize(event, 4096);
    } catch (error) {
      return json((error as { status?: number }).status === 413 ? 413 : 400, { error: "invalid_request" });
    }
    const parsed: unknown = await req.json().catch(() => null);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json(400, { error: "invalid_request" });
    body = parsed as Record<string, unknown>;
  }

  if (route === "code") {
    const name = deviceClientField(body.client_name);
    const host = deviceClientField(body.client_host);
    const version = deviceClientField(body.client_version);
    if (name === null || host === null || version === null) return json(400, { error: "invalid_request" });
    const result = await issueDeviceCode({ name, host, version, ip: deviceIp(req.headers, getRequestIP(event)) });
    if ("error" in result) return json(429, result);
    const verificationUri = `${origin ?? CONSUMER_ORIGIN}/buzzy/device`;
    return json(200, {
      ...result,
      verification_uri: verificationUri,
      verification_uri_complete: `${verificationUri}?code=${result.user_code}`,
      expires_in: DEVICE_CODE_EXPIRES_IN,
      interval: DEVICE_POLL_INTERVAL,
    });
  }

  if (route === "token") {
    const result = await pollDeviceCode(body.device_code);
    return json("error" in result ? 400 : 200, result);
  }

  if (route === "mint") {
    const active = await deviceCredentialAccount(credential!);
    if (!active) return deviceRevoked();
    if (!Array.isArray(body.scopes) || body.scopes.length === 0 || !body.scopes.every(isScope)) {
      return json(400, { ok: false, error: "invalid_scope" });
    }
    const { id, name, email } = active;
    const { plan } = await getEntitlement(id);
    const targets = { inference: inferenceTarget, search: searchTarget, music: musicTarget };
    const tokens = Object.fromEntries([...new Set<TokenScope>(body.scopes)].map((scope) => {
      const target = targets[scope]();
      const result = target && mintCapabilityToken(id, plan, scope === "inference" ? INFERENCE_TOKEN_SCOPES : scope, target);
      return [scope, result?.ok ? result : { ok: false, notDeployed: true }];
    }));
    return json(200, { ok: true, account: { name, email }, ...tokens });
  }

  const user = await getSessionUserFromHeaders(req.headers);
  if (!user) return json(401, { error: "Sign in to continue." });

  if (route === "lookup") {
    const code = normalizeUserCode(url.searchParams.get("user_code"));
    const details = code && await lookupDeviceCode(code);
    return details ? json(200, details) : json(404, { error: codeUnavailable });
  }
  if (route === "approve") {
    if (typeof body.approve !== "boolean") return json(400, { error: "Choose whether to approve this server." });
    const code = normalizeUserCode(body.user_code);
    return code && await decideDeviceCode(code, user.id, body.approve)
      ? json(200, { ok: true }) : json(404, { error: codeUnavailable });
  }
  if (route === "revoke") {
    if (typeof body.id !== "string" || !body.id || body.id.length > 80) {
      return json(400, { error: "Choose a server to revoke." });
    }
    return await revokeDeviceGrant(body.id, user.id)
      ? json(200, { ok: true }) : json(404, { error: "This server is no longer connected." });
  }
  return json(200, { grants: await listDeviceGrants(user.id) });
});
