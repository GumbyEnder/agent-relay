/**
 * Connected delivery channels (CR-42 / #596) — the account side.
 *
 * A person connects a channel here (email rides the deployment's transport and
 * needs no secret; Slack needs an incoming-webhook URL; a generic webhook needs
 * a signing token; publish has no surface yet). Every secret is SEALED at rest
 * with the same AES-256-GCM convention as the person's AI key (userKeys.ts,
 * BZ_KEY_SEAL_SECRET) and is never returned after the write — the page sees at
 * most the last four characters (the hint), the same masking rule as ai-key.
 *
 * The lifecycle is the approval gate in miniature:
 *
 *   pending  → created, nothing can use it yet
 *   active   → the owner approved the account; only then may a delivery or a
 *              read-only test-connection handshake touch it
 *   revoked  → the owner took it back; the row (and its history) stays
 *
 * test-connection is READ-ONLY: email checks the deployment's mail wiring
 * without a network call; Slack/webhook do one GET to the configured URL and
 * record the answer; publish answers not_supported honestly. No executor here
 * ever sends anything — delivery lives in deliveryChannels.ts behind the
 * draft/approval gate.
 */
import type { Sql } from "@/lib/db";
import { sealSecret, openSecret } from "./userKeys";
import { deliveryEnabled, deliveryEnabledFor } from "./mailGate";
import { mailProviderConfigured } from "./mailSender";
import { cleanDeliveryUrl } from "./deliveryGuard";

export const CHANNELS = ["email", "slack", "webhook", "publish"] as const;
export type Channel = (typeof CHANNELS)[number];

export const ACCOUNT_STATUSES = ["pending", "active", "revoked"] as const;
export type AccountStatus = (typeof ACCOUNT_STATUSES)[number];

/** Providers that must carry a secret at creation time. */
const SECRET_REQUIRED: Record<Channel, boolean> = {
  email: false,
  slack: true,
  webhook: true,
  publish: false,
};

export interface AccountSummary {
  id: string;
  provider: Channel;
  label: string;
  status: AccountStatus;
  /** Last four characters of the secret, or null when there is none. Never the secret. */
  secretHint: string | null;
  config: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
}

export interface RouteReply {
  status: number;
  body: Record<string, unknown>;
}

const reply = (status: number, body: Record<string, unknown>): RouteReply => ({ status, body });

function isChannel(raw: unknown): raw is Channel {
  return typeof raw === "string" && (CHANNELS as readonly string[]).includes(raw);
}

/** The page-facing shape. `secret_sealed` is deliberately never selected into it. */
function summarize(row: Record<string, unknown>): AccountSummary {
  return {
    id: String(row.id),
    provider: row.provider as Channel,
    label: String(row.label ?? ""),
    status: row.status as AccountStatus,
    secretHint: row.secret_hint ? String(row.secret_hint) : null,
    config: (row.config && typeof row.config === "object" ? row.config : {}) as Record<string, unknown>,
    createdAt: row.created_at ? new Date(String(row.created_at)).toISOString() : "",
    updatedAt: row.updated_at ? new Date(String(row.updated_at)).toISOString() : "",
    revokedAt: row.revoked_at ? new Date(String(row.revoked_at)).toISOString() : null,
  };
}


export async function listAccounts(sql: Sql, userId: string): Promise<AccountSummary[]> {
  const rows = await sql<{ [k: string]: unknown }>`
    SELECT id, provider, label, status, secret_hint, config, created_at, updated_at, revoked_at
    FROM buzzy_connected_accounts
    WHERE user_id = ${userId}
    ORDER BY created_at DESC LIMIT 100
  `;
  return rows.map(summarize);
}

export type CreateResult =
  | { ok: true; account: AccountSummary }
  | { ok: false; code: string; error: string };

/**
 * Create (or replace, per provider) a connected account. The secret is sealed
 * on the way in and never leaves this function in the clear again: the reply
 * carries the hint only.
 */
export async function createAccount(
  sql: Sql,
  userId: string,
  input: Record<string, unknown>,
): Promise<CreateResult> {
  if (!isChannel(input.provider)) {
    return { ok: false, code: "bad_provider", error: "Connect one of: email, slack, webhook, publish." };
  }
  const provider = input.provider;
  const label = typeof input.label === "string" ? input.label.trim().slice(0, 120) : "";
  const secretRaw = typeof input.secret === "string" ? input.secret : "";
  const secret = secretRaw.trim();
  if (SECRET_REQUIRED[provider] && (secret.length < 8 || secret.length > 400 || /\s/.test(secret))) {
    return {
      ok: false,
      code: "bad_secret",
      error:
        provider === "slack"
          ? "Slack needs the incoming-webhook URL (it is a secret: it is sealed here and never shown again)."
          : "That signing token doesn't look right. Paste the whole token, no spaces.",
    };
  }
  if (secret.length > 400 || /[\r\n]/.test(secret)) {
    return { ok: false, code: "bad_secret", error: "That secret is too long or malformed." };
  }
  let config: Record<string, unknown> = {};
  if (input.config && typeof input.config === "object" && !Array.isArray(input.config)) {
    config = input.config as Record<string, unknown>;
  }
  // A webhook account may carry its destination URL in config; keep it bounded.
  // The same SSRF guard as a delivery destination: https to any public host;
  // private/loopback http ONLY when the deployment explicitly allows local
  // delivery (BZ_DELIVERY_ALLOW_LOCAL=1 — the probe's local stub server),
  // mirroring the deliveryChannels.ts rule via the shared deliveryGuard.
  if (typeof config.url === "string") {
    const url = config.url.trim();
    const allowLocal = (process.env.BZ_DELIVERY_ALLOW_LOCAL ?? "").trim() === "1";
    const usable = cleanDeliveryUrl(url, allowLocal);
    if (url.length > 300 || !usable) {
      return { ok: false, code: "bad_config", error: "The webhook URL has to start with https:// (or be the local stub on a local runtime) and be under 300 characters." };
    }
    config = { ...config, url };
  } else if ("url" in config) {
    delete config.url;
  }

  const id = `ca_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const sealed = secret ? sealSecret(secret) : "";
  const hint = secret ? secret.slice(-4) : "";
  await sql`
    INSERT INTO buzzy_connected_accounts (id, user_id, provider, label, secret_sealed, secret_hint, config, status)
    VALUES (${id}, ${userId}, ${provider}, ${label}, ${sealed}, ${hint}, ${JSON.stringify(config)}::jsonb, 'pending')
    ON CONFLICT (id) DO UPDATE SET
      label = EXCLUDED.label, secret_sealed = EXCLUDED.secret_sealed,
      secret_hint = EXCLUDED.secret_hint, config = EXCLUDED.config,
      status = 'pending', updated_at = now(), revoked_at = NULL
  `;
  const rows = await sql<{ [k: string]: unknown }>`SELECT id, provider, label, status, secret_hint, config, created_at, updated_at, revoked_at FROM buzzy_connected_accounts WHERE id = ${id}`;
  return { ok: true, account: summarize(rows[0]!) };
}

async function ownedAccount(sql: Sql, userId: string, id: string) {
  const rows = await sql<{ [k: string]: unknown }>`
    SELECT id, provider, label, status, secret_hint, config, created_at, updated_at, revoked_at
    FROM buzzy_connected_accounts
    WHERE id = ${id} AND user_id = ${userId} LIMIT 1
  `;
  return rows[0] ?? null;
}

export async function approveAccount(sql: Sql, userId: string, id: string): Promise<RouteReply> {
  const row = await ownedAccount(sql, userId, id);
  if (!row) return reply(404, { ok: false, error: "That account isn't on yours.", code: "not_found" });
  if (row.status === "revoked") {
    return reply(409, { ok: false, error: "That account was revoked — connect it again to approve it.", code: "revoked" });
  }
  await sql`
    UPDATE buzzy_connected_accounts SET status = 'active', updated_at = now(), revoked_at = NULL
    WHERE id = ${id} AND user_id = ${userId}
  `;
  return reply(200, {
    ok: true,
    account: summarize({ ...(await ownedAccount(sql, userId, id))! }),
    note: "Approved. The channel can now be used by an approved delivery, and a read-only test can reach it.",
  });
}

export async function revokeAccount(sql: Sql, userId: string, id: string): Promise<RouteReply> {
  const row = await ownedAccount(sql, userId, id);
  if (!row) return reply(404, { ok: false, error: "That account isn't on yours.", code: "not_found" });
  await sql`
    UPDATE buzzy_connected_accounts SET status = 'revoked', revoked_at = now(), updated_at = now()
    WHERE id = ${id} AND user_id = ${userId}
  `;
  return reply(200, { ok: true, account: summarize({ ...(await ownedAccount(sql, userId, id))! }), note: "Revoked. Nothing can use it; its history stays." });
}

export async function deleteAccount(sql: Sql, userId: string, id: string): Promise<RouteReply> {
  const row = await ownedAccount(sql, userId, id);
  if (!row) return reply(404, { ok: false, error: "That account isn't on yours.", code: "not_found" });
  await sql`DELETE FROM buzzy_connected_accounts WHERE id = ${id} AND user_id = ${userId}`;
  return reply(200, { ok: true, deleted: id });
}

/** The account a delivery may use, or null. Only an ACTIVE account qualifies. */
export async function activeAccount(sql: Sql, userId: string, provider: Channel) {
  const rows = await sql<{ [k: string]: unknown }>`
    SELECT id, provider, label, status, secret_hint, config, created_at, updated_at, revoked_at, secret_sealed FROM buzzy_connected_accounts
    WHERE user_id = ${userId} AND provider = ${provider} AND status = 'active'
    ORDER BY updated_at DESC LIMIT 1
  `;
  return rows[0] ?? null;
}

/** Open the sealed secret for an active account, or null (missing/tampered). */
export function secretOf(row: Record<string, unknown> | null): string | null {
  if (!row) return null;
  return openSecret(String(row.secret_sealed ?? ""));
}

export interface TestResult {
  ok: boolean;
  code: string;
  /** Plain words for the person. */
  note: string;
  /** HTTP status the remote answered, when a network probe ran. */
  httpStatus?: number;
  /** True when this probe touched the network (email/publish never do). */
  network?: boolean;
}

/**
 * Read-only handshake. Refused with not_approved unless the account is ACTIVE —
 * a pending or revoked account gets no probe at all, so a creation that was
 * never approved cannot even be checked against a remote.
 */
export async function testConnection(sql: Sql, userId: string, id: string): Promise<RouteReply> {
  const row = await ownedAccount(sql, userId, id);
  if (!row) return reply(404, { ok: false, error: "That account isn't on yours.", code: "not_found" });
  if (row.status !== "active") {
    return reply(403, {
      ok: false,
      code: "not_approved",
      error: "Approve this account first — nothing is probed until the owner says yes.",
    });
  }
  const provider = row.provider as Channel;
  if (provider === "publish") {
    return reply(200, {
      ok: false,
      code: "not_supported",
      note: "There is no publish surface in BeeZilla yet, so there is nothing to handshake with. Nothing was sent.",
    });
  }
  if (provider === "email") {
    // No network for email: report the deployment's wiring honestly.
    const configured = mailProviderConfigured();
    const on = deliveryEnabled();
    return reply(200, {
      ok: configured && on,
      code: configured && on ? "configured" : configured ? "delivery_off" : "transport_not_configured",
      note: configured
        ? on
          ? "Mail transport is configured and delivery is on."
          : "Mail transport is configured, but delivery is off on this deployment (BZ_MAIL_DELIVERY is not 1) — nothing would go out."
        : "No mail provider is configured on this deployment — nothing would go out.",
      network: false,
    });
  }
  // Slack and webhook are external channels behind their own default-off flag.
  // With the flag unset there is NO network call at all — not even a probe.
  if (!deliveryEnabledFor(provider)) {
    const flag = provider === "slack" ? "BZ_SLACK_DELIVERY" : "BZ_WEBHOOK_DELIVERY";
    return reply(200, {
      ok: false,
      code: "delivery_off",
      note: `${provider} delivery is off on this deployment (${flag} is not 1) — nothing would be probed.`,
      network: false,
    });
  }
  // slack / webhook: one READ-ONLY GET to the configured URL. Slack's webhook
  // URL is the secret; a generic webhook's URL may live in config.url. The
  // same SSRF guard as a delivery destination is applied (private/loopback
  // hosts refused unless the deployment allows local delivery).
  const allowLocal = (process.env.BZ_DELIVERY_ALLOW_LOCAL ?? "").trim() === "1";
  const url =
    provider === "slack"
      ? secretOf(row)
      : typeof (row.config as Record<string, unknown> | null)?.url === "string"
        ? String((row.config as Record<string, unknown>).url)
        : null;
  const usable = !!url && !!cleanDeliveryUrl(url, allowLocal);
  if (!usable) {
    return reply(200, { ok: false, code: "bad_url", note: "No usable public https URL is configured for this account.", network: false });
  }
  try {
    const res = await fetch(url, { method: "GET", redirect: "manual", signal: AbortSignal.timeout(5000) });
    return reply(200, {
      ok: res.status < 500,
      code: res.status < 500 ? "reachable" : "unreachable",
      note: res.status < 500
        ? `The endpoint answered (HTTP ${res.status}). This was a read-only check — nothing was delivered.`
        : `The endpoint answered HTTP ${res.status}. Nothing was delivered.`,
      httpStatus: res.status,
      network: true,
    });
  } catch {
    return reply(200, { ok: false, code: "unreachable", note: "The endpoint could not be reached. Nothing was delivered.", network: true });
  }
}

/**
 * The route: /api/buzzy/connected-accounts[/:id[/approve|/revoke|/test]].
 * Mirrors the agentsRoute pattern so chat.nitro.ts stays a thin wrapper.
 */
export async function connectedAccountsRoute(
  sql: Sql,
  userId: string,
  method: string,
  rest: string,
  body: unknown,
): Promise<RouteReply> {
  const parts = String(rest ?? "").split("/").filter(Boolean);
  const obj = (body && typeof body === "object" && !Array.isArray(body) ? body : {}) as Record<string, unknown>;

  if (parts.length === 0) {
    if (method === "GET") {
      return reply(200, {
        ok: true,
        accounts: await listAccounts(sql, userId),
        channels: CHANNELS,
        note: "Secrets are sealed and never returned — only the last four characters are shown.",
      });
    }
    if (method === "POST") {
      const made = await createAccount(sql, userId, obj);
      return made.ok
        ? reply(201, { ok: true, account: made.account, note: "Saved sealed and pending. Approve it before anything can use it." })
        : reply(400, made);
    }
    return reply(405, { ok: false, error: "Use GET or POST.", code: "method_not_allowed" });
  }

  const id = decodeURIComponent(parts[0]);
  if (parts.length === 1) {
    if (method === "GET") {
      const row = await ownedAccount(sql, userId, id);
      if (!row) return reply(404, { ok: false, error: "That account isn't on yours.", code: "not_found" });
      return reply(200, { ok: true, account: summarize(row) });
    }
    if (method === "DELETE") return deleteAccount(sql, userId, id);
    return reply(405, { ok: false, error: "Use GET or DELETE.", code: "method_not_allowed" });
  }

  if (parts.length === 2 && method === "POST") {
    if (parts[1] === "approve") return approveAccount(sql, userId, id);
    if (parts[1] === "revoke") return revokeAccount(sql, userId, id);
    if (parts[1] === "test") return testConnection(sql, userId, id);
  }
  return reply(404, { ok: false, error: "That API path doesn't exist.", code: "not_found" });
}