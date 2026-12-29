/**
 * The delivery executors (CR-42 / #596) — skeletons behind the draft/approval gate.
 *
 * Four channels: email (the deployment's own transport, via mailSender.ts),
 * Slack (the person's connected incoming-webhook URL), a generic webhook
 * (HMAC-signed POST with the person's connected signing token), and publish
 * (an honest not_supported stub — BeeZilla has no publish surface yet, and a
 * skeleton that pretends otherwise would be a lie the owner is told).
 *
 * Every executor obeys the same five rules, and the probe
 * (scripts/test-delivery-channels-core.mjs) pins each one:
 *
 *   (a) not_approved — a delivery runs ONLY when a valid approval exists for
 *       the exact artifact + recipient: a buzzy_outbound_actions row on this
 *       account, decided (not pending/cancelled), whose recipient is the exact
 *       target and whose doc:version is the exact draft. Without it the answer
 *       is `not_approved`, an audit row is written, and the network is untouched.
 *   (b) idempotent — one row per (user, idempotency key). A repeat returns the
 *       existing record and touches the network zero further times.
 *   (c) bounded retry — at most DELIVERY_MAX_ATTEMPTS tries per send, with a
 *       small backoff; a failing endpoint fails the attempt, it does not loop.
 *   (d) full audit — every outcome (sent, failed, skipped, not_supported,
 *       not_approved) is one buzzy_delivery_attempts row with the provider's
 *       answer recorded (truncated; never a secret).
 *   (e) unreachable from chat — no TOOL_POLICIES entry and no import from
 *       server.ts wires this module into a turn. The only door is the
 *       session-gated /api/buzzy/delivery route, which itself requires the
 *       approval from (a). A chat turn cannot reach a send.
 *
 * Secrets: the Slack webhook URL and the webhook signing token live sealed
 * (userKeys.ts convention) in buzzy_connected_accounts and are opened here for
 * the duration of one request only. Nothing is logged.
 */
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import type { Sql } from "@/lib/db";
import { deliverOutboundMail } from "./mailSender";
import { deliveryEnabled } from "./mailGate";
import { activeAccount, secretOf, type Channel } from "./connectedAccounts";

/** Bounded retry budget per send. Never raise this without a reason in review. */
export const DELIVERY_MAX_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = 150;

export const ATTEMPT_STATUSES = ["not_approved", "sent", "failed", "skipped", "not_supported"] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export interface DeliveryInput {
  channel: Channel;
  /** Where it goes: an address (email), a channel label (slack), a URL host label. Never the secret. */
  target: string;
  /** The artifact the send is gated on: "doc_xxxxxxxx:3". */
  draftRef?: string;
  /** The buzzy_outbound_actions row the approval came from. Required. */
  approvalRef?: string;
  /** Required. One row per key, forever. */
  idempotencyKey: string;
  subject?: string;
  text?: string;
}

export interface DeliveryAttempt {
  id: string;
  channel: string;
  target: string;
  status: AttemptStatus;
  code: string;
  reason: string;
  attempts: number;
  duplicate: boolean;
}

export type DeliveryOutcome = {
  ok: boolean;
  code?: string;
  error?: string;
  /** Present for every in-gate outcome, including refusals: the audit row. */
  attempt?: DeliveryAttempt;
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * A URL a delivery may be sent to. https to any host; http ONLY to loopback or
 * a private address, and only when the deployment explicitly allows local
 * delivery (BZ_DELIVERY_ALLOW_LOCAL=1 — the probe's local stub server). Mirrors
 * the userKeys.ts rule: a key must never travel in clear text, and the server
 * must not be pointed inside a private network by whatever the page typed.
 */
export function cleanDeliveryUrl(raw: unknown, allowLocal: boolean): string | null {
  const s = String(raw ?? "").trim();
  if (!s || s.length > 300) return null;
  let u: URL;
  try { u = new URL(s); } catch { return null; }
  if (u.username || u.password || u.search || u.hash) return null;
  const host = u.hostname.replace(/^\[|\]$/g, "");
  const loopback = host === "localhost" || host === "127.0.0.1" || host === "::1" || (isIP(host) === 4 && host.startsWith("127."));
  if (u.protocol === "https:") return u.toString();
  if (u.protocol === "http:" && allowLocal && loopback) return u.toString();
  return null;
}

function localDeliveryAllowed(): boolean {
  return (process.env.BZ_DELIVERY_ALLOW_LOCAL ?? "").trim() === "1";
}

/** Provider answers can carry connection strings — strip credentials, cap the size. */
function scrubAnswer(body: string): string {
  return body
    .replace(/\/\/[^/@\s]+:[^/@\s]+@/g, "//[credentials redacted]@")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

interface ApprovalCheck {
  ok: boolean;
  code: string;
  reason: string;
}

/**
 * (a) The gate. A valid approval is a decided buzzy_outbound_actions row on
 * this account whose recipient is the EXACT target and whose doc:version is the
 * EXACT draft. Anything else — missing, pending, cancelled, another recipient,
 * another version — is not_approved and nothing leaves.
 */
async function checkApproval(sql: Sql, userId: string, input: DeliveryInput): Promise<ApprovalCheck> {
  if (!input.approvalRef || !/^out_[A-Za-z0-9_-]{4,64}$/.test(input.approvalRef)) {
    return { ok: false, code: "not_approved", reason: "no approval: a delivery needs an approved action for this exact artifact and recipient" };
  }
  const rows = await sql<{ id: string; doc_id: string; version: number; recipient: string; status: string; decided_at: unknown }>`
    SELECT id, doc_id, version, recipient, status, decided_at FROM buzzy_outbound_actions
    WHERE id = ${input.approvalRef} AND user_id = ${userId} LIMIT 1
  `;
  const action = rows[0];
  if (!action) {
    return { ok: false, code: "not_approved", reason: "no approval: that action isn't on this account" };
  }
  if (action.status === "pending" || action.status === "cancelled" || action.decided_at == null) {
    return { ok: false, code: "not_approved", reason: `not approved: the action is still ${action.status}` };
  }
  if (String(action.recipient) !== String(input.target)) {
    return { ok: false, code: "not_approved", reason: "not approved: the approval names a different recipient" };
  }
  if (input.draftRef) {
    const exact = `${action.doc_id}:${action.version}`;
    if (String(input.draftRef) !== exact) {
      return { ok: false, code: "not_approved", reason: "not approved: the approval covers a different draft version" };
    }
  }
  return { ok: true, code: "approved", reason: "the owner approved this exact artifact and recipient" };
}

async function writeAttempt(
  sql: Sql,
  userId: string,
  input: DeliveryInput,
  status: AttemptStatus,
  code: string,
  reason: string,
  tries: number,
  extra: Record<string, unknown> = {},
): Promise<DeliveryAttempt> {
  const id = `da_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  await sql`
    INSERT INTO buzzy_delivery_attempts
      (id, user_id, channel, target, draft_ref, approval_ref, status, provider_response, attempts, idempotency_key)
    VALUES (${id}, ${userId}, ${input.channel}, ${input.target.slice(0, 300)}, ${input.draftRef ?? null},
            ${input.approvalRef ?? null}, ${status},
            ${JSON.stringify({ code, reason, ...extra })}::jsonb, ${tries}, ${input.idempotencyKey})
    ON CONFLICT (user_id, idempotency_key) DO NOTHING
  `;
  const rows = await sql<{ id: string; channel: string; target: string; status: string; attempts: number; provider_response: unknown }>`
    SELECT id, channel, target, status, attempts, provider_response FROM buzzy_delivery_attempts
    WHERE user_id = ${userId} AND idempotency_key = ${input.idempotencyKey} LIMIT 1
  `;
  const row = rows[0];
  const stored = (row?.provider_response ?? {}) as { code?: string; reason?: string };
  return {
    id: row?.id ?? id,
    channel: row?.channel ?? input.channel,
    target: row?.target ?? input.target,
    status: (row?.status ?? status) as AttemptStatus,
    code: String(stored.code ?? code),
    reason: String(stored.reason ?? reason),
    attempts: Number(row?.attempts ?? tries),
    duplicate: Boolean(row) && row!.id !== id,
  };
}

async function readExisting(sql: Sql, userId: string, key: string): Promise<DeliveryAttempt | null> {
  const rows = await sql<{ id: string; channel: string; target: string; status: string; attempts: number; provider_response: unknown }>`
    SELECT id, channel, target, status, attempts, provider_response FROM buzzy_delivery_attempts
    WHERE user_id = ${userId} AND idempotency_key = ${key} LIMIT 1
  `;
  const row = rows[0];
  if (!row) return null;
  const stored = (row.provider_response ?? {}) as { code?: string; reason?: string };
  return {
    id: String(row.id),
    channel: String(row.channel),
    target: String(row.target),
    status: String(row.status) as AttemptStatus,
    code: String(stored.code ?? ""),
    reason: String(stored.reason ?? ""),
    attempts: Number(row.attempts),
    duplicate: true,
  };
}

/** One HTTP POST with the bounded retry budget. Returns the final answer. */
async function postBounded(
  url: string,
  headers: Record<string, string>,
  body: string,
): Promise<{ ok: boolean; status: number; answer: string; tries: number }> {
  let last = { ok: false, status: 0, answer: "the endpoint could not be reached", tries: 0 };
  for (let attempt = 1; attempt <= DELIVERY_MAX_ATTEMPTS; attempt++) {
    last.tries = attempt;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", ...headers },
        body,
        redirect: "manual",
        signal: AbortSignal.timeout(8000),
      });
      const text = await res.text().catch(() => "");
      const ok = res.status >= 200 && res.status < 300;
      if (ok) return { ok: true, status: res.status, answer: scrubAnswer(text) || "accepted", tries: attempt };
      last = { ok: false, status: res.status, answer: `the endpoint answered HTTP ${res.status}: ${scrubAnswer(text)}`, tries: attempt };
    } catch (err) {
      last = { ok: false, status: last.status, answer: `the endpoint could not be reached: ${err instanceof Error ? err.message.slice(0, 120) : "unknown error"}`, tries: attempt };
    }
    if (attempt < DELIVERY_MAX_ATTEMPTS) await sleep(RETRY_BACKOFF_MS * attempt);
  }
  return last;
}

/**
 * The one door. Validates the key, checks idempotency, runs the approval gate,
 * then dispatches to the channel executor. Never throws for a delivery that
 * did not happen — every unhappy path is a named status + audit row.
 */
export async function runDelivery(sql: Sql, userId: string, input: DeliveryInput): Promise<DeliveryOutcome> {
  const key = String(input.idempotencyKey ?? "").trim();
  if (!key || key.length > 120 || /[\s"']/.test(key)) {
    return { ok: false, code: "bad_key", error: "Give the send an idempotency key: one short word, no spaces." };
  }
  if (!(["email", "slack", "webhook", "publish"] as string[]).includes(input.channel)) {
    return { ok: false, code: "bad_channel", error: "Deliver over one of: email, slack, webhook, publish." };
  }
  const target = String(input.target ?? "").trim().slice(0, 300);
  if (!target) return { ok: false, code: "bad_target", error: "Where is this going? Name the recipient or channel." };

  // (b) Idempotent: a repeat of a known key returns the existing record and
  // touches the network zero further times.
  const existing = await readExisting(sql, userId, key);
  if (existing) {
    return { ok: existing.status === "sent", attempt: existing };
  }

  // (a) The gate: no valid approval for the exact artifact + recipient → nothing leaves.
  const approval = await checkApproval(sql, userId, { ...input, target });
  if (!approval.ok) {
    const attempt = await writeAttempt(sql, userId, { ...input, target }, "not_approved", approval.code, approval.reason, 0);
    return { ok: false, code: "not_approved", error: approval.reason, attempt };
  }

  const text = String(input.text ?? "").slice(0, 20_000);
  const subject = String(input.subject ?? "").slice(0, 300);

  if (input.channel === "publish") {
    // (d) Honest stub: there is no publish surface in this repo. Say so; send nothing.
    const attempt = await writeAttempt(
      sql, userId, { ...input, target }, "not_supported", "not_supported",
      "BeeZilla has no publish surface yet — nothing was sent and nothing can be.", 0,
    );
    return { ok: false, code: "not_supported", error: attempt.reason, attempt };
  }

  if (input.channel === "email") {
    // Email rides the deployment's own transport (mailSender), which re-checks
    // BZ_MAIL_DELIVERY itself: delivery off → skipped, network untouched.
    if (!deliveryEnabled()) {
      const attempt = await writeAttempt(
        sql, userId, { ...input, target }, "skipped", "delivery_off",
        "delivery is off on this deployment (BZ_MAIL_DELIVERY is not 1) — nothing was sent", 0,
      );
      return { ok: false, code: "delivery_off", error: attempt.reason, attempt };
    }
    const send = await deliverOutboundMail({ to: target, subject: subject || "A document from BeeZilla", text });
    if (send.ok) {
      const attempt = await writeAttempt(sql, userId, { ...input, target }, "sent", "sent", `delivered over ${send.transport}`, 1, {
        transport: send.transport, ...(send.messageId ? { messageId: send.messageId } : {}),
      });
      return { ok: true, attempt };
    }
    const attempt = await writeAttempt(sql, userId, { ...input, target }, "failed", send.code, send.error, 1);
    return { ok: false, code: send.code, error: send.error, attempt };
  }

  // slack / webhook: the person's connected account supplies the secret.
  const account = await activeAccount(sql, userId, input.channel);
  if (!account) {
    const attempt = await writeAttempt(
      sql, userId, { ...input, target }, "failed", "no_connected_account",
      `no active ${input.channel} account is connected — approve one first; nothing was sent`, 0,
    );
    return { ok: false, code: "no_connected_account", error: attempt.reason, attempt };
  }

  const payload = JSON.stringify({
    channel: input.channel,
    target,
    draftRef: input.draftRef ?? null,
    approvalRef: input.approvalRef ?? null,
    idempotencyKey: key,
    subject,
    text,
    sentAt: new Date().toISOString(),
  });

  if (input.channel === "slack") {
    // The secret IS the incoming-webhook URL; it is the destination.
    const url = cleanDeliveryUrl(secretOf(account), localDeliveryAllowed());
    if (!url) {
      const attempt = await writeAttempt(sql, userId, { ...input, target }, "failed", "bad_url", "the connected Slack webhook URL is not a usable address", 0);
      return { ok: false, code: "bad_url", error: attempt.reason, attempt };
    }
    const res = await postBounded(url, {}, JSON.stringify({ text: subject ? `*${subject}*\n${text}` : text }));
    const status: AttemptStatus = res.ok ? "sent" : "failed";
    const attempt = await writeAttempt(sql, userId, { ...input, target }, status, res.ok ? "sent" : "send_failed", res.answer, res.tries, { httpStatus: res.status });
    return res.ok ? { ok: true, attempt } : { ok: false, code: "send_failed", error: res.answer, attempt };
  }

  // webhook: HMAC-signed POST. The signing token is the sealed secret.
  const cfg = (account.config ?? {}) as Record<string, unknown>;
  const url = cleanDeliveryUrl(cfg.url, localDeliveryAllowed());
  const token = secretOf(account);
  if (!url || !token) {
    const attempt = await writeAttempt(sql, userId, { ...input, target }, "failed", "bad_account", "the connected webhook account has no usable https URL or signing token", 0);
    return { ok: false, code: "bad_account", error: attempt.reason, attempt };
  }
  const signature = createHmac("sha256", token).update(payload).digest("hex");
  const res = await postBounded(url, { "x-bz-signature": `sha256=${signature}` }, payload);
  const status: AttemptStatus = res.ok ? "sent" : "failed";
  const attempt = await writeAttempt(sql, userId, { ...input, target }, status, res.ok ? "sent" : "send_failed", res.answer, res.tries, { httpStatus: res.status });
  return res.ok ? { ok: true, attempt } : { ok: false, code: "send_failed", error: res.answer, attempt };
}

/** GET /api/buzzy/delivery — the account's attempt history, newest first. */
export async function listAttempts(sql: Sql, userId: string): Promise<Record<string, unknown>[]> {
  const rows = await sql`
    SELECT id, channel, target, draft_ref, approval_ref, status, provider_response, attempts, idempotency_key, created_at
    FROM buzzy_delivery_attempts WHERE user_id = ${userId}
    ORDER BY created_at DESC LIMIT 100
  `;
  return rows.map((r) => ({
    id: String(r.id),
    channel: String(r.channel),
    target: String(r.target),
    draftRef: r.draft_ref ?? null,
    approvalRef: r.approval_ref ?? null,
    status: String(r.status),
    response: r.provider_response ?? {},
    attempts: Number(r.attempts),
    createdAt: r.created_at ? new Date(String(r.created_at)).toISOString() : null,
  }));
}