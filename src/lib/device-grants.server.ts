import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { getSql } from "./db";

const CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ";
const CODE_PATTERN = new RegExp(`^[${CODE_ALPHABET}]{8}$`);
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const CREDENTIAL_PATTERN = /^bzd_[A-Za-z0-9_-]{43}$/;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

export const DEVICE_CODE_EXPIRES_IN = 600;
export const DEVICE_POLL_INTERVAL = 5;

export function normalizeUserCode(value: unknown): string | null {
  if (typeof value !== "string" || !/^[a-z]{4}-?[a-z]{4}$/i.test(value.trim())) return null;
  const code = value.trim().toUpperCase().replace("-", "");
  return CODE_PATTERN.test(code) ? `${code.slice(0, 4)}-${code.slice(4)}` : null;
}

export function deviceClientField(value: unknown): string | null {
  if (typeof value !== "string" || /[\p{C}\p{Zl}\p{Zp}]/u.test(value)) return null;
  const trimmed = value.trim();
  return [...trimmed].length <= 80 ? trimmed : null;
}

export type DeviceDetails = {
  client_name: string | null;
  client_host: string | null;
  client_ip: string | null;
  client_version: string | null;
  created_at: Date;
  expires_at: Date;
};

type Account = { name: string; email: string };
type PollError = "authorization_pending" | "slow_down" | "access_denied" | "expired_token";
type Issuance = { device_code: string; user_code: string } | { error: "slow_down" };

export async function issueDeviceCode(client: {
  name: string; host: string; ip: string; version: string;
}): Promise<Issuance> {
  const sql = await getSql();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const device_code = randomBytes(32).toString("base64url");
    const letters = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
    const user_code = `${letters.slice(0, 4)}-${letters.slice(4)}`;
    const [row] = await sql<{ result: string }>`
      SELECT issue_device_grant(${randomUUID()}, ${user_code}, ${hash(device_code)},
                                ${client.name}, ${client.host}, ${client.ip}, ${client.version}) AS result
    `;
    if (row.result === "issued") return { device_code, user_code };
    if (row.result === "slow_down") return { error: "slow_down" };
  }
  throw new Error("Could not assign a unique device code");
}

export async function lookupDeviceCode(userCode: string): Promise<DeviceDetails | null> {
  const sql = await getSql();
  const [row] = await sql<DeviceDetails>`
    WITH expired AS (
      UPDATE device_grants SET status = 'expired'
      WHERE user_code = ${userCode} AND status = 'pending' AND expires_at <= now()
    )
    SELECT client_name, client_host, client_ip, client_version, created_at, expires_at
    FROM device_grants WHERE user_code = ${userCode} AND status = 'pending' AND expires_at > now()
  `;
  return row ?? null;
}

export async function decideDeviceCode(userCode: string, userId: string, approve: boolean): Promise<boolean> {
  const sql = await getSql();
  const [row] = await sql<{ status: string }>`
    UPDATE device_grants
    SET status = CASE WHEN expires_at <= now() THEN 'expired' WHEN ${approve}::boolean THEN 'approved' ELSE 'denied' END,
        user_id = CASE WHEN expires_at > now() THEN ${userId} ELSE NULL END,
        approved_at = CASE WHEN expires_at > now() AND ${approve}::boolean THEN now() ELSE NULL END
    WHERE user_code = ${userCode} AND status = 'pending'
    RETURNING status
  `;
  return row?.status === (approve ? "approved" : "denied");
}

export async function pollDeviceCode(deviceCode: unknown): Promise<
  { error: PollError } | { credential: string; account: Account; grant_id: string }
> {
  if (typeof deviceCode !== "string" || !SECRET_PATTERN.test(deviceCode)) return { error: "expired_token" };

  const sql = await getSql();
  const credential = `bzd_${randomBytes(32).toString("base64url")}`;
  // Lock before deciding so racing polls can return a credential only once.
  const [row] = await sql<Account & { id: string; outcome: PollError | "redeem" }>`
    WITH locked AS (
      SELECT id, status, expires_at, last_poll_at, poll_interval_seconds
      FROM device_grants WHERE device_code_hash = ${hash(deviceCode)} FOR UPDATE
    ), decision AS (
      SELECT id, CASE
        WHEN status = 'denied' AND expires_at > now() THEN 'access_denied'
        WHEN status NOT IN ('approved', 'pending') OR expires_at <= now() THEN 'expired_token'
        WHEN last_poll_at + poll_interval_seconds * interval '1 second' > now() THEN 'slow_down'
        WHEN status = 'pending' THEN 'authorization_pending'
        ELSE 'redeem'
      END AS outcome
      FROM locked
    ), updated AS (
      UPDATE device_grants AS device
      SET status = CASE WHEN decision.outcome = 'redeem' THEN 'redeemed'
                        WHEN decision.outcome = 'expired_token' THEN 'expired' ELSE device.status END,
          last_poll_at = CASE WHEN decision.outcome IN ('slow_down', 'authorization_pending', 'redeem')
                              THEN now() ELSE device.last_poll_at END,
          poll_interval_seconds = device.poll_interval_seconds + CASE WHEN decision.outcome = 'slow_down' THEN 5 ELSE 0 END,
          redeemed_at = CASE WHEN decision.outcome = 'redeem' THEN now() ELSE device.redeemed_at END,
          credential_hash = CASE WHEN decision.outcome = 'redeem' THEN ${hash(credential)} ELSE device.credential_hash END
      FROM decision
      WHERE device.id = decision.id AND device.status IN ('pending', 'approved')
      RETURNING device.id, device.user_id, decision.outcome
    )
    SELECT decision.id, decision.outcome, account.name, account.email
    FROM decision LEFT JOIN updated ON updated.id = decision.id
    LEFT JOIN "user" AS account ON account.id = updated.user_id AND decision.outcome = 'redeem'
  `;
  if (!row) return { error: "expired_token" };
  if (row.outcome !== "redeem") return { error: row.outcome };
  if (row.name == null || row.email == null) return { error: "expired_token" };
  return { credential, account: { name: row.name, email: row.email }, grant_id: row.id };
}

export async function listDeviceGrants(userId: string) {
  const sql = await getSql();
  return sql<Pick<DeviceDetails, "client_name" | "client_host" | "created_at"> & {
    id: string; status: "approved" | "redeemed"; credential_last_used_at: Date | null;
  }>`
    SELECT id, status, client_name, client_host, created_at, credential_last_used_at
    FROM device_grants WHERE user_id = ${userId}
      AND (status = 'redeemed' OR (status = 'approved' AND expires_at > now()))
    ORDER BY created_at DESC, id
  `;
}

export async function revokeDeviceGrant(id: string, userId: string): Promise<boolean> {
  const sql = await getSql();
  const rows = await sql`
    UPDATE device_grants SET status = 'revoked', revoked_at = now(), credential_hash = NULL
    WHERE id = ${id} AND user_id = ${userId} AND status IN ('approved', 'redeemed')
    RETURNING id
  `;
  return rows.length > 0;
}

export async function disconnectDeviceGrant(credential: string): Promise<boolean> {
  if (!CREDENTIAL_PATTERN.test(credential)) return false;

  const sql = await getSql();
  const rows = await sql`
    UPDATE device_grants SET status = 'revoked', revoked_at = now(), credential_hash = NULL
    WHERE credential_hash = ${hash(credential)} AND status = 'redeemed'
    RETURNING id
  `;
  return rows.length > 0;
}

export async function deviceCredentialAccount(credential: string): Promise<(Account & { id: string }) | null> {
  if (!CREDENTIAL_PATTERN.test(credential)) return null;

  const sql = await getSql();
  const [row] = await sql<Account & { id: string }>`
    WITH active AS (
      SELECT device.id AS grant_id, account.id, account.name, account.email
      FROM device_grants AS device JOIN "user" AS account ON account.id = device.user_id
      WHERE device.credential_hash = ${hash(credential)} AND device.status = 'redeemed'
        AND NOT EXISTS (
          SELECT 1 FROM ar_user_admin WHERE user_id = account.id AND disabled_at IS NOT NULL
        )
    ), touched AS (
      UPDATE device_grants AS device SET credential_last_used_at = now()
      FROM active
      WHERE device.id = active.grant_id AND device.status = 'redeemed'
        AND (device.credential_last_used_at IS NULL OR device.credential_last_used_at <= now() - interval '1 minute')
    )
    SELECT id, name, email FROM active
  `;
  return row ?? null;
}
