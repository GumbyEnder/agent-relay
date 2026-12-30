/**
 * The sender behind the gated mail door (CR-42 / #596).
 *
 * `mailGate.ts` is the one door an outbound email goes through: plan ceiling,
 * rolling-24 h cap, allowlist. This file is the hand that actually delivers —
 * and only when the owner has switched delivery on (`BZ_MAIL_DELIVERY=1`). It
 * re-checks the flag itself, so no stray call from another code path can send
 * while delivery is off.
 *
 * Transport follows the pattern `src/lib/mailer.ts` already uses for console
 * mail: Resend over HTTPS when `RESEND_API_KEY` is set, otherwise SMTP via
 * `SMTP_URL`/`SMTP_HOST` (+ optional `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`).
 * Every credential comes from env — nothing is hardcoded, nothing is logged.
 *
 * Failure is data, not an exception: every unhappy path returns a named code
 * so the approval receipt can record exactly why nothing was sent.
 */
import { createTransport } from "nodemailer";
import { deliveryEnabled } from "./mailGate";

export interface OutboundMailInput {
  to: string;
  subject: string;
  text: string;
}

export type OutboundMailCode =
  | "delivery_off"
  | "transport_not_configured"
  | "send_failed";

export type OutboundMailResult =
  | { ok: true; transport: "resend" | "smtp"; messageId?: string }
  | { ok: false; code: OutboundMailCode; error: string };

function env(key: string): string | undefined {
  const v = process.env[key];
  return v && v.trim() ? v.trim() : undefined;
}

/** True when a provider is configured — the same check the console mailer makes. */
export function mailProviderConfigured(): boolean {
  return Boolean(env("RESEND_API_KEY") || env("SMTP_URL") || env("SMTP_HOST"));
}

/** Owner-set From address; the console mailer's convention is the fallback. */
function fromAddress(): string {
  return (
    env("BZ_MAIL_FROM") ||
    env("SMTP_FROM") ||
    env("MAIL_FROM") ||
    "BeeZilla <noreply@localhost>"
  );
}

/** Provider errors can carry connection strings — strip any credentials. */
function scrub(message: string): string {
  return message
    .replace(/\/\/[^/@\s]+:[^/@\s]+@/g, "//[credentials redacted]@")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

async function sendViaResend(
  from: string,
  key: string,
  input: OutboundMailInput,
): Promise<OutboundMailResult> {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from,
      to: [input.to],
      subject: input.subject,
      text: input.text,
    }),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    return {
      ok: false,
      code: "send_failed",
      error: `the mail provider responded ${res.status}: ${body.slice(0, 200)}`,
    };
  }
  const data = (await res.json().catch(() => ({}))) as { id?: string };
  return { ok: true, transport: "resend", ...(data.id ? { messageId: data.id } : {}) };
}

async function sendViaSmtp(
  from: string,
  input: OutboundMailInput,
): Promise<OutboundMailResult> {
  const port = env("SMTP_PORT") ? Number(env("SMTP_PORT")) : undefined;
  const user = env("SMTP_USER");
  const pass = env("SMTP_PASS");
  const transport = createTransport({
    url: env("SMTP_URL"),
    host: env("SMTP_HOST"),
    port,
    secure: port === 465,
    ...(user && pass ? { auth: { user, pass } } : {}),
  });
  const info = await transport.sendMail({
    from,
    to: input.to,
    subject: input.subject,
    text: input.text,
  });
  return { ok: true, transport: "smtp", ...(info.messageId ? { messageId: info.messageId } : {}) };
}

/**
 * Deliver one gated email. Never throws — every failure is a named receipt
 * code the approval path can record honestly.
 */
export async function deliverOutboundMail(
  input: OutboundMailInput,
): Promise<OutboundMailResult> {
  if (!deliveryEnabled()) {
    return {
      ok: false,
      code: "delivery_off",
      error:
        "delivery is off on this deployment (BZ_MAIL_DELIVERY is not 1) — nothing was sent",
    };
  }
  const key = env("RESEND_API_KEY");
  const smtpUrl = env("SMTP_URL");
  const smtpHost = env("SMTP_HOST");
  if (!key && !smtpUrl && !smtpHost) {
    return {
      ok: false,
      code: "transport_not_configured",
      error:
        "BZ_MAIL_DELIVERY is on but no mail provider is configured — set RESEND_API_KEY, or SMTP_URL/SMTP_HOST; nothing was sent",
    };
  }
  const from = fromAddress();
  try {
    return key
      ? await sendViaResend(from, key, input)
      : await sendViaSmtp(from, input);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, code: "send_failed", error: `the mail transport failed: ${scrub(message)}` };
  }
}