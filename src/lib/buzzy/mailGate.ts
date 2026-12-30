/**
 * The one door an outbound email goes through.
 *
 * CR-42 (#596) is parked on the owner's word, and this file is the part of it that
 * can be built without sending anything: the decision, not the delivery. Shane,
 * 2026-12-10: "yes for now" — email only, an allowlist, a counted daily cap, and
 * the existing preview-then-approve stays. So:
 *
 *   · allowlist  — a recipient is allowed only if it is the account's own address
 *                  or a CONFIRMED directory entry (`buzzy_contacts.status =
 *                  'confirmed'`, email in `contact->>'email'`). A `proposed`
 *                  contact is not evidence that the owner agreed to mail them.
 *   · cap        — `PLANS[plan].mailSendsPerDay`, counted as a rolling-24 h SUM
 *                  over `bz_usage` scope 'mail'. Free is 0: an unverified account
 *                  must not be able to send in BeeZilla's name at all.
 *   · no send    — `deliveryEnabled()` is false unless BZ_MAIL_DELIVERY=1. Until
 *                  then every approved action still records `not_sent`; what
 *                  changes is that it now says WHY, instead of a blanket reason.
 *
 * The verdict is a pure function so it can be asserted without a database; the
 * async wrapper only reads plan, contacts and usage.
 */
import type { Sql } from "@/lib/db";
import { PLANS, type PlanName } from "@/lib/buzzy/entitlements";

/** Ledger scope for a send. Never rename: existing rows are summed by this string. */
export const MAIL_SCOPE = "mail";

/** Hours the cap is measured over. Rolling, like every other plan quota. */
export const MAIL_WINDOW_HOURS = 24;

export type MailRefusal =
  | "plan_required"
  | "quota_exhausted"
  | "not_on_allowlist"
  | "usage_unknown"
  | "delivery_off";

export interface MailVerdict {
  ok: boolean;
  code?: MailRefusal;
  /** Plain words for the person, not for a log. */
  error?: string;
  plan: PlanName;
  used?: number;
  limit?: number;
}

/**
 * One address, or null. Deliberately strict: a display name, a comma list or a
 * newline is not an address, and "obviously fixable" input is how a header
 * injection or a second recipient sneaks past an allowlist match.
 */
export function normalizeAddress(raw: unknown): string | null {
  const s = String(raw ?? "").trim().toLowerCase();
  if (!s || s.length > 254) return null;
  if (/[\s,;<>"]/.test(s)) return null;
  const at = s.indexOf("@");
  if (at <= 0 || at !== s.lastIndexOf("@")) return null;
  const domain = s.slice(at + 1);
  if (!domain.includes(".") || domain.startsWith(".") || domain.endsWith(".")) return null;
  return s;
}

export interface MailVerdictInput {
  plan: PlanName;
  used: number;
  limit: number;
  to: string;
  /** The account's own sign-in address, if it has one. */
  selfAddress: string | null;
  /** Emails of CONFIRMED directory entries only. */
  contacts: readonly string[];
}

export function mailVerdict(input: MailVerdictInput): MailVerdict {
  const { plan, used, limit } = input;
  const to = normalizeAddress(input.to);

  if (limit <= 0) {
    return {
      ok: false,
      code: "plan_required",
      plan,
      limit,
      error: `the ${plan} plan does not include sending mail from BeeZilla — that is part of the paid plans`,
    };
  }
  if (!to) {
    return {
      ok: false,
      code: "not_on_allowlist",
      plan,
      used,
      limit,
      error: "that is not an email address BeeZilla can send to — one address, no names or lists",
    };
  }

  const self = normalizeAddress(input.selfAddress);
  const allowed = new Set<string>();
  if (self) allowed.add(self);
  for (const c of input.contacts) {
    const a = normalizeAddress(c);
    if (a) allowed.add(a);
  }
  if (!allowed.has(to)) {
    return {
      ok: false,
      code: "not_on_allowlist",
      plan,
      used,
      limit,
      error: `BeeZilla has not been given ${to} as a confirmed contact, so it will not mail them. Add them to your people list first, or send it to yourself.`,
    };
  }

  if (used + 1 > limit) {
    return {
      ok: false,
      code: "quota_exhausted",
      plan,
      used,
      limit,
      error: `${plan} includes ${limit} sends a day — ${Math.max(0, limit - used)} left, back on a rolling 24 hours`,
    };
  }

  return { ok: true, plan, used, limit };
}

/** Delivery stays off until the owner switches it on. Build the gate, hold the send. */
export function deliveryEnabled(): boolean {
  return String(process.env.BZ_MAIL_DELIVERY ?? "").trim() === "1";
}

/**
 * Per-channel delivery flag, same convention as BZ_MAIL_DELIVERY: a channel is
 * OFF until its deployment explicitly sets the flag to "1". Every external
 * channel is opt-in so a fresh deployment makes no network requests at all.
 */
const CHANNEL_FLAGS: Record<"email" | "slack" | "webhook", string> = {
  email: "BZ_MAIL_DELIVERY",
  slack: "BZ_SLACK_DELIVERY",
  webhook: "BZ_WEBHOOK_DELIVERY",
};

export function deliveryEnabledFor(channel: string): boolean {
  const flag = CHANNEL_FLAGS[channel as "email" | "slack" | "webhook"];
  if (!flag) return false; // publish has no surface — nothing to switch on
  return String(process.env[flag] ?? "").trim() === "1";
}

const asPlan = (raw: unknown): PlanName => {
  const v = String(raw ?? "").toLowerCase();
  return v === "starter" || v === "pro" || v === "free" ? (v as PlanName) : "free";
};

/**
 * The verdict for one prospective send, read from the database.
 *
 * Its own queries rather than `getEntitlement()` on purpose: this takes the caller's
 * `sql`, so a test can drive it with a tagged-template stub and so a caller already
 * holding a transaction does not open a second connection to answer "may I".
 */
export async function mailGate(
  sql: Sql,
  opts: { userId: string; to: string; selfAddress?: string | null },
): Promise<MailVerdict> {
  const userId = String(opts.userId ?? "").trim();
  if (!userId) {
    return { ok: false, code: "not_on_allowlist", plan: "free", error: "no account to send from" };
  }

  let plan: PlanName = "free";
  try {
    const rows = await sql<{ plan: string; plan_until: string | null }>`
      SELECT plan, plan_until FROM bz_entitlements WHERE user_id = ${userId} LIMIT 1
    `;
    const row = rows[0];
    if (row) {
      const until = row.plan_until ? new Date(row.plan_until) : null;
      // A lapsed paid plan downgrades to free, exactly as getEntitlement decides.
      plan = until && until.getTime() < Date.now() ? "free" : asPlan(row.plan);
    }
  } catch {
    return {
      ok: false,
      code: "usage_unknown",
      plan,
      error: "BeeZilla can't read this account's plan right now, so it won't send anything — try again in a moment",
    };
  }

  const limit = (PLANS[plan] ?? PLANS.free).mailSendsPerDay;

  let used = 0;
  try {
    const rows = await sql<{ used: string | number | null }>`
      SELECT COALESCE(SUM(units), 0) AS used
      FROM bz_usage
      WHERE user_id = ${userId}
        AND scope = ${MAIL_SCOPE}
        AND status = 'ok'
        AND created_at > now() - (${MAIL_WINDOW_HOURS}::text || ' hours')::interval
    `;
    used = Number(rows[0]?.used ?? 0);
    if (!Number.isFinite(used)) throw new Error("unreadable");
  } catch {
    // A ledger we cannot read is not a ledger that says "nothing sent yet".
    return {
      ok: false,
      code: "usage_unknown",
      plan,
      limit,
      error: "BeeZilla can't read how many sends are left today, so it won't send more until it can — try again in a moment",
    };
  }

  let contacts: string[] = [];
  try {
    const rows = await sql<{ email: string | null }>`
      SELECT contact->>'email' AS email
      FROM buzzy_contacts
      WHERE user_id = ${userId} AND status = 'confirmed'
    `;
    contacts = rows.map((r) => String(r.email ?? "")).filter(Boolean);
  } catch {
    // No readable directory means no confirmed contacts, which is the safe side:
    // the person's own address still works.
    contacts = [];
  }

  return mailVerdict({
    plan,
    used,
    limit,
    to: opts.to,
    selfAddress: opts.selfAddress ?? null,
    contacts,
  });
}

/**
 * Write the ledger row for one send that actually happened.
 *
 * Called only after delivery returns, never before: a reservation would have to be
 * released on a failure path, and a row that says 'ok' for a send that failed is
 * worse than a cap that is one send late.
 */
export async function recordMailSent(
  sql: Sql,
  opts: { userId: string; ms: number },
): Promise<void> {
  try {
    await sql`
      INSERT INTO bz_usage (user_id, scope, units, ms, status, code, model, jti)
      VALUES (${opts.userId}, ${MAIL_SCOPE}, 1, ${Math.max(0, Math.round(opts.ms))}, 'ok', NULL, NULL, NULL)
    `;
  } catch {
    /* a failed audit write must not un-send a mail that went */
  }
}
