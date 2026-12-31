/**
 * The delivery executors (CR-42 / #596) — skeletons behind the draft/approval gate.
 *
 * Four channels: email (the deployment's own transport, via mailSender.ts),
 * Slack (the person's connected incoming-webhook URL), a generic webhook
 * (HMAC-signed POST with the person's connected signing token), and publish
 * (an honest not_supported stub — BeeZilla has no publish surface yet, and a
 * skeleton that pretends otherwise would be a lie the owner is told).
 *
 * Every executor obeys the same rules, and the probe
 * (scripts/test-delivery-channels-core.mjs) pins each one:
 *
 *   (a) not_approved — a delivery runs ONLY when a valid approval exists for
 *       the exact artifact + recipient: a buzzy_outbound_actions row on this
 *       account whose status is exactly `approved`, whose kind is the EXACT
 *       channel, whose recipient is the EXACT target, whose doc:version is the
 *       EXACT draft, and whose stored document content is the EXACT text this
 *       call is about to send. Anything else is `not_approved`, an audit row
 *       is written, and the network is untouched. The approval is single-use:
 *       it is consumed atomically (status `approved` -> `sent`) immediately
 *       before the send, so a second call with a fresh idempotency key cannot
 *       spend the same yes twice.
 *   (b) idempotent — one row per (user, idempotency key). The row is RESERVED
 *       atomically before any network work, so two concurrent calls with the
 *       same key cannot both send: the loser returns the in-flight or stored
 *       record and touches the network zero times.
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
 * Every external channel is OFF unless its deployment flag is "1"
 * (BZ_MAIL_DELIVERY, BZ_SLACK_DELIVERY, BZ_WEBHOOK_DELIVERY) — a nil
 * deployment sends nothing. See deliveryEnabledFor() in mailGate.ts.
 *
 * Secrets: the Slack webhook URL and the webhook signing token live sealed
 * (userKeys.ts convention) in buzzy_connected_accounts and are opened here for
 * the duration of one request only. Nothing is logged.
 */
import { createHmac } from "node:crypto";
import type { Sql } from "@/lib/db";
import { deliverOutboundMail } from "./mailSender";
import { deliveryEnabledFor, mailGate, recordMailSent } from "./mailGate";
import { activeAccount, secretOf, type Channel } from "./connectedAccounts";
import { cleanDeliveryUrl } from "./deliveryGuard";

/** Bounded retry budget per send. Never raise this without a reason in review. */
export const DELIVERY_MAX_ATTEMPTS = 3;
const RETRY_BACKOFF_MS = 150;

/** Audit statuses a finished attempt row may end in (the ledger's truth). */
export const ATTEMPT_STATUSES = [
  "reserved",
  "sending",
  "not_approved",
  "sent",
  "failed",
  "skipped",
  "not_supported",
] as const;
export type AttemptStatus = (typeof ATTEMPT_STATUSES)[number];

export interface DeliveryInput {
  channel: Channel;
  /** Where it goes: an address (email), a channel label (slack), a URL host label. Never the secret. */
  target: string;
  /** The artifact the send is gated on: "doc_xxxxxxxx:3". Required. */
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

const localDeliveryAllowed = () => (process.env.BZ_DELIVERY_ALLOW_LOCAL ?? "").trim() === "1";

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
  /** The stored, approved document content — the ONLY text we will send. */
  content?: string;
}

/**
 * (a) The gate. A valid approval is EXACTLY an approved buzzy_outbound_actions
 * row on this account whose kind is this channel, whose recipient is this
 * target, whose doc:version is this draft and whose stored document content is
 * this caller's text. pending/cancelled/blocked/sent and any other status is a
 * refusal. The caller's `text` is not trusted as the payload; only the stored
 * content may leave (returned here, and re-bound by the executor).
 */
async function checkApproval(
  sql: Sql,
  userId: string,
  input: DeliveryInput,
): Promise<ApprovalCheck> {
  if (!input.approvalRef || !/^out_[A-Za-z0-9_-]{4,64}$/.test(input.approvalRef)) {
    return {
      ok: false,
      code: "not_approved",
      reason:
        "no approval: a delivery needs an approved action for this exact artifact and recipient",
    };
  }
  const rows = await sql<{
    id: string;
    doc_id: string;
    version: number;
    kind: string;
    recipient: string;
    status: string;
    decided_at: unknown;
    content: string | null;
  }>`
    SELECT a.id, a.doc_id, a.version, a.kind, a.recipient, a.status, a.decided_at, v.content
    FROM buzzy_outbound_actions a
    LEFT JOIN buzzy_document_versions v ON v.doc_id = a.doc_id AND v.version = a.version
    WHERE a.id = ${input.approvalRef} AND a.user_id = ${userId} LIMIT 1
  `;
  const action = rows[0];
  if (!action) {
    return {
      ok: false,
      code: "not_approved",
      reason: "no approval: that action isn't on this account",
    };
  }
  // Strictly approved only — never pending, cancelled, blocked, or an already
  // sent action. (The schema's statuses are extended with 'approved' in 0107.)
  if (action.status !== "approved" || action.decided_at == null) {
    return {
      ok: false,
      code: "not_approved",
      reason: `not approved: the action is ${action.status}, not approved`,
    };
  }
  if (action.kind !== input.channel) {
    return {
      ok: false,
      code: "not_approved",
      reason: `not approved: the approval covers ${action.kind}, not ${input.channel}`,
    };
  }
  if (String(action.recipient) !== String(input.target)) {
    return {
      ok: false,
      code: "not_approved",
      reason: "not approved: the approval names a different recipient",
    };
  }
  // The draft is required and must be the exact approved version.
  const draftRef = String(input.draftRef ?? "").trim();
  const exact = `${action.doc_id}:${action.version}`;
  if (!draftRef || draftRef !== exact) {
    return {
      ok: false,
      code: "not_approved",
      reason: "not approved: the approval covers a different draft version",
    };
  }
  // Bind the caller's text to the approved document content. Whatever the
  // caller claims is sent is refused unless it is exactly the stored text.
  const content = String(action.content ?? "").trim();
  const callerText = String(input.text ?? "").trim();
  if (!content || callerText !== content) {
    return {
      ok: false,
      code: "not_approved",
      reason: "not approved: the text to send does not match the approved document",
    };
  }
  return {
    ok: true,
    code: "approved",
    reason: "the owner approved this exact artifact and recipient",
    content,
  };
}

/** Read one attempt row back as its public shape. `duplicate` marks a read of an
 * existing row (a repeat/loser), not a fresh send that was just finalized. */
async function readAttempt(
  sql: Sql,
  userId: string,
  key: string,
  duplicate = false,
): Promise<DeliveryAttempt | null> {
  const rows = await sql<{
    id: string;
    channel: string;
    target: string;
    status: string;
    attempts: number;
    provider_response: unknown;
  }>`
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
    duplicate,
  };
}

/**
 * (b) Reserve the attempt row atomically BEFORE any network work. A second
 * concurrent or sequential call with the same key hits the UNIQUE
 * (user_id, idempotency_key) constraint and loses — it gets the existing (or
 * in-flight) record without sending.
 */
async function reserveAttempt(
  sql: Sql,
  userId: string,
  input: DeliveryInput,
  key: string,
): Promise<{ won: boolean; existing?: DeliveryAttempt | null }> {
  const id = `da_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const rows = await sql<{ id: string }>`
    INSERT INTO buzzy_delivery_attempts
      (id, user_id, channel, target, draft_ref, approval_ref, status, provider_response, attempts, idempotency_key)
    VALUES (${id}, ${userId}, ${input.channel}, ${input.target.slice(0, 300)}, ${input.draftRef ?? null},
            ${input.approvalRef ?? null}, 'reserved',
            ${JSON.stringify({ code: "reserved", reason: "send in progress" })}::jsonb, 0, ${key})
    ON CONFLICT (user_id, idempotency_key) DO NOTHING
    RETURNING id
  `;
  if (rows.length) return { won: true };
  return { won: false, existing: await readAttempt(sql, userId, key, true) };
}

/** (d) Finalize a reserved row with the outcome. Never writes a second row. */
async function finalizeAttempt(
  sql: Sql,
  userId: string,
  input: DeliveryInput,
  key: string,
  status: AttemptStatus,
  code: string,
  reason: string,
  tries: number,
  extra: Record<string, unknown> = {},
): Promise<DeliveryAttempt> {
  await sql`
    UPDATE buzzy_delivery_attempts
    SET status = ${status},
        provider_response = ${JSON.stringify({ code, reason, ...extra })}::jsonb,
        attempts = ${tries}, updated_at = now()
    WHERE user_id = ${userId} AND idempotency_key = ${key}
  `;
  const row = await readAttempt(sql, userId, key);
  const attempt = row ?? {
    id: `da_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`,
    channel: input.channel,
    target: input.target,
    status,
    code,
    reason,
    attempts: tries,
    duplicate: false,
  };
  return attempt;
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
      if (ok)
        return {
          ok: true,
          status: res.status,
          answer: scrubAnswer(text) || "accepted",
          tries: attempt,
        };
      last = {
        ok: false,
        status: res.status,
        answer: `the endpoint answered HTTP ${res.status}: ${scrubAnswer(text)}`,
        tries: attempt,
      };
    } catch (err) {
      last = {
        ok: false,
        status: last.status,
        answer: `the endpoint could not be reached: ${err instanceof Error ? err.message.slice(0, 120) : "unknown error"}`,
        tries: attempt,
      };
    }
    if (attempt < DELIVERY_MAX_ATTEMPTS) await sleep(RETRY_BACKOFF_MS * attempt);
  }
  return last;
}

/**
 * Consume the approval atomically and return the stored content to send: only
 * one concurrent or sequential call can flip `approved` -> `sent`, so one yes
 * can never be spent twice even by two different idempotency keys.
 */
async function consumeApproval(
  sql: Sql,
  userId: string,
  approvalRef: string,
): Promise<{ won: boolean; content: string }> {
  const rows = await sql<{ content: string | null }>`
    UPDATE buzzy_outbound_actions a
    SET status = 'sent', decided_at = COALESCE(a.decided_at, now())
    FROM buzzy_document_versions v
    WHERE a.id = ${approvalRef} AND a.user_id = ${userId} AND a.status = 'approved'
      AND v.doc_id = a.doc_id AND v.version = a.version
    RETURNING v.content
  `;
  if (!rows.length) return { won: false, content: "" };
  return { won: true, content: String(rows[0].content ?? "").trim() };
}

/**
 * The one door. Validates the key, reserves the idempotency row, runs the
 * approval gate, then dispatches to the channel executor. Never throws for a
 * delivery that did not happen — every unhappy path is a named status + audit row.
 */
export async function runDelivery(
  sql: Sql,
  userId: string,
  input: DeliveryInput,
): Promise<DeliveryOutcome> {
  const key = String(input.idempotencyKey ?? "").trim();
  if (!key || key.length > 120 || /[\s"']/.test(key)) {
    return {
      ok: false,
      code: "bad_key",
      error: "Give the send an idempotency key: one short word, no spaces.",
    };
  }
  if (!(["email", "slack", "webhook", "publish"] as string[]).includes(input.channel)) {
    return {
      ok: false,
      code: "bad_channel",
      error: "Deliver over one of: email, slack, webhook, publish.",
    };
  }
  const target = String(input.target ?? "")
    .trim()
    .slice(0, 300);
  if (!target)
    return {
      ok: false,
      code: "bad_target",
      error: "Where is this going? Name the recipient or channel.",
    };

  // (b) Reserve before any network work. A repeat of a known key (or a second
  // concurrent call with the same key) returns the existing/in-flight record
  // and touches the network zero further times.
  const reservation = await reserveAttempt(sql, userId, { ...input, target }, key);
  if (!reservation.won) {
    const existing = reservation.existing;
    if (!existing) {
      return {
        ok: false,
        code: "bad_reservation",
        error: "Could not reserve this send — try again in a moment.",
      };
    }
    if (existing.status === "reserved" || existing.status === "sending") {
      return {
        ok: false,
        code: "in_flight",
        error: "A send with this key is already in progress.",
        attempt: existing,
      };
    }
    return { ok: existing.status === "sent", attempt: existing };
  }

  // (a) The gate: no strict approval for the exact artifact + recipient + text → nothing leaves.
  const approval = await checkApproval(sql, userId, { ...input, target });
  if (!approval.ok) {
    const attempt = await finalizeAttempt(
      sql,
      userId,
      { ...input, target },
      key,
      "not_approved",
      approval.code,
      approval.reason,
      0,
    );
    return { ok: false, code: "not_approved", error: approval.reason, attempt };
  }

  const text = String(approval.content ?? "").slice(0, 20_000);
  const subject = String(input.subject ?? "").slice(0, 300);

  if (input.channel === "publish") {
    // (d) Honest stub: there is no publish surface in this repo. Say so; send nothing.
    const attempt = await finalizeAttempt(
      sql,
      userId,
      { ...input, target },
      key,
      "not_supported",
      "not_supported",
      "BeeZilla has no publish surface yet — nothing was sent and nothing can be.",
      0,
    );
    return { ok: false, code: "not_supported", error: attempt.reason, attempt };
  }

  if (input.channel === "email") {
    // Email rides the deployment's own transport (mailSender), which re-checks
    // BZ_MAIL_DELIVERY itself: delivery off → skipped, network untouched.
    if (!deliveryEnabledFor("email")) {
      const attempt = await finalizeAttempt(
        sql,
        userId,
        { ...input, target },
        key,
        "skipped",
        "delivery_off",
        "delivery is off on this deployment (BZ_MAIL_DELIVERY is not 1) — nothing was sent",
        0,
      );
      return { ok: false, code: "delivery_off", error: attempt.reason, attempt };
    }
    // Same mailGate door as /api/buzzy/outbound (chat.nitro.ts): plan ceiling,
    // rolling-24 h cap and confirmed-contact allowlist. A gate refusal never
    // spends the approval — the owner can add the contact or wait out the cap.
    const userRows = await sql<{ email: string | null }>`
      SELECT email FROM "user" WHERE id = ${userId} LIMIT 1
    `;
    const gate = await mailGate(sql, {
      userId,
      to: target,
      selfAddress: userRows[0]?.email ?? null,
    });
    if (!gate.ok) {
      const code = String(gate.code ?? "not_on_allowlist");
      const reason = gate.error ?? "the mail gate refused this send";
      const attempt = await finalizeAttempt(
        sql,
        userId,
        { ...input, target },
        key,
        "not_approved",
        code,
        reason,
        0,
      );
      return { ok: false, code, error: reason, attempt };
    }
    // Single-use approval: spend it atomically before the send, exactly as the
    // Slack and webhook branches do, so a fresh idempotency key cannot reuse it.
    const consumed = await consumeApproval(sql, userId, input.approvalRef!);
    if (!consumed.won) {
      const attempt = await finalizeAttempt(
        sql,
        userId,
        { ...input, target },
        key,
        "failed",
        "approval_used",
        "that approval was already spent",
        0,
      );
      return { ok: false, code: "approval_used", error: attempt.reason, attempt };
    }
    const started = Date.now();
    const send = await deliverOutboundMail({
      to: target,
      subject: subject || "A document from BeeZilla",
      text: consumed.content || text,
    });
    if (send.ok) {
      await recordMailSent(sql, { userId, ms: Date.now() - started });
      const attempt = await finalizeAttempt(
        sql,
        userId,
        { ...input, target },
        key,
        "sent",
        "sent",
        `delivered over ${send.transport}`,
        1,
        {
          transport: send.transport,
          ...(send.messageId ? { messageId: send.messageId } : {}),
        },
      );
      return { ok: true, attempt };
    }
    const attempt = await finalizeAttempt(
      sql,
      userId,
      { ...input, target },
      key,
      "failed",
      send.code,
      send.error,
      1,
    );
    return { ok: false, code: send.code, error: send.error, attempt };
  }

  // slack / webhook: the person's connected account supplies the secret.
  // Both are behind their own default-off deployment flag.
  if (!deliveryEnabledFor(input.channel)) {
    const flag = input.channel === "slack" ? "BZ_SLACK_DELIVERY" : "BZ_WEBHOOK_DELIVERY";
    const attempt = await finalizeAttempt(
      sql,
      userId,
      { ...input, target },
      key,
      "skipped",
      "delivery_off",
      `delivery is off on this deployment (${flag} is not 1) — nothing was sent`,
      0,
    );
    return { ok: false, code: "delivery_off", error: attempt.reason, attempt };
  }

  const account = await activeAccount(sql, userId, input.channel);
  if (!account) {
    const attempt = await finalizeAttempt(
      sql,
      userId,
      { ...input, target },
      key,
      "failed",
      "no_connected_account",
      `no active ${input.channel} account is connected — approve one first; nothing was sent`,
      0,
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
      const attempt = await finalizeAttempt(
        sql,
        userId,
        { ...input, target },
        key,
        "failed",
        "bad_url",
        "the connected Slack webhook URL is not a usable address",
        0,
      );
      return { ok: false, code: "bad_url", error: attempt.reason, attempt };
    }
    // Single-use approval: spend it atomically before the send.
    const consumed = await consumeApproval(sql, userId, input.approvalRef!);
    if (!consumed.won) {
      const attempt = await finalizeAttempt(
        sql,
        userId,
        { ...input, target },
        key,
        "failed",
        "approval_used",
        "that approval was already spent",
        0,
      );
      return { ok: false, code: "approval_used", error: attempt.reason, attempt };
    }
    const res = await postBounded(
      url,
      {},
      JSON.stringify({ text: subject ? `*${subject}*\n${consumed.content}` : consumed.content }),
    );
    const status: AttemptStatus = res.ok ? "sent" : "failed";
    const attempt = await finalizeAttempt(
      sql,
      userId,
      { ...input, target },
      key,
      status,
      res.ok ? "sent" : "send_failed",
      res.answer,
      res.tries,
      { httpStatus: res.status },
    );
    return res.ok
      ? { ok: true, attempt }
      : { ok: false, code: "send_failed", error: res.answer, attempt };
  }

  // webhook: HMAC-signed POST. The signing token is the sealed secret.
  const cfg = (account.config ?? {}) as Record<string, unknown>;
  const url = cleanDeliveryUrl(cfg.url, localDeliveryAllowed());
  const token = secretOf(account);
  if (!url || !token) {
    const attempt = await finalizeAttempt(
      sql,
      userId,
      { ...input, target },
      key,
      "failed",
      "bad_account",
      "the connected webhook account has no usable https URL or signing token",
      0,
    );
    return { ok: false, code: "bad_account", error: attempt.reason, attempt };
  }
  const consumed = await consumeApproval(sql, userId, input.approvalRef!);
  if (!consumed.won) {
    const attempt = await finalizeAttempt(
      sql,
      userId,
      { ...input, target },
      key,
      "failed",
      "approval_used",
      "that approval was already spent",
      0,
    );
    return { ok: false, code: "approval_used", error: attempt.reason, attempt };
  }
  const signature = createHmac("sha256", token).update(payload).digest("hex");
  const res = await postBounded(url, { "x-bz-signature": `sha256=${signature}` }, payload);
  const status: AttemptStatus = res.ok ? "sent" : "failed";
  const attempt = await finalizeAttempt(
    sql,
    userId,
    { ...input, target },
    key,
    status,
    res.ok ? "sent" : "send_failed",
    res.answer,
    res.tries,
    { httpStatus: res.status },
  );
  return res.ok
    ? { ok: true, attempt }
    : { ok: false, code: "send_failed", error: res.answer, attempt };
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
