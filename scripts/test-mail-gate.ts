/**
 * CR-42 (#596) — the mail gate, without sending anything.
 *
 * What this pins:
 *   1. the plan ceilings exist and are the owner-approved numbers (0 / 20 / 100);
 *   2. a recipient is allowed only if it is the person's own address or a
 *      CONFIRMED directory entry — a proposed contact is not evidence of consent;
 *   3. the cap is a rolling-24 h SUM over bz_usage scope 'mail', and an unreadable
 *      ledger refuses instead of passing with used = 0;
 *   4. delivery is off unless BZ_MAIL_DELIVERY=1;
 *   5. the gate does not itself send — no sendMail in the approval path; the
 *      sender (mailSender.ts) is reached only through the gate, and it refuses
 *      with a named code instead of crashing when delivery is off or a
 *      provider is not configured.
 *
 * Run: npx tsx scripts/test-mail-gate.ts
 */
import { readFileSync } from "node:fs";
import { PLANS } from "../src/lib/buzzy/entitlements";
import { deliveryEnabled, mailGate, mailVerdict, normalizeAddress, MAIL_SCOPE } from "../src/lib/buzzy/mailGate";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail: unknown = "") {
  if (ok) {
    passed++;
  } else {
    failed++;
    console.log(`FAIL  ${name}  — ${typeof detail === "string" ? detail : JSON.stringify(detail)}`);
  }
}

// ── 1. the plan ceilings ────────────────────────────────────────────────────
check("free sends no mail", PLANS.free.mailSendsPerDay === 0, PLANS.free.mailSendsPerDay);
check("starter is 20 a day", PLANS.starter.mailSendsPerDay === 20, PLANS.starter.mailSendsPerDay);
check("pro is 100 a day", PLANS.pro.mailSendsPerDay === 100, PLANS.pro.mailSendsPerDay);
check("the ledger scope is 'mail'", MAIL_SCOPE === "mail", MAIL_SCOPE);

// ── 2. one address, parsed strictly ─────────────────────────────────────────
check("plain address", normalizeAddress(" Sam@Example.COM ") === "sam@example.com", normalizeAddress(" Sam@Example.COM "));
check("display name is refused", normalizeAddress("Sam <sam@example.com>") === null, normalizeAddress("Sam <sam@example.com>"));
check("a comma list is refused", normalizeAddress("a@b.com, c@d.com") === null);
check("a newline is refused", normalizeAddress("a@b.com\nbcc: x@y.com") === null);
check("no @ is refused", normalizeAddress("example.com") === null);
check("no dot in the domain is refused", normalizeAddress("a@localhost") === null);
check("two @ is refused", normalizeAddress("a@b@c.com") === null);

// ── 3. the verdict ──────────────────────────────────────────────────────────
const base = { limit: 20, selfAddress: "owner@example.com", contacts: ["client@example.com"] };

check(
  "free plan refuses with plan_required, before anything about the address",
  mailVerdict({ ...base, plan: "free", used: 0, limit: 0, to: "owner@example.com" }).code === "plan_required",
  mailVerdict({ ...base, plan: "free", used: 0, limit: 0, to: "owner@example.com" }),
);

check("own address is allowed", mailVerdict({ ...base, plan: "starter", used: 0, to: "owner@example.com" }).ok === true);
check("a confirmed contact is allowed", mailVerdict({ ...base, plan: "starter", used: 0, to: "client@example.com" }).ok === true);
check("contact case/space does not matter", mailVerdict({ ...base, plan: "starter", used: 0, to: " CLIENT@example.com " }).ok === true);

const stranger = mailVerdict({ ...base, plan: "starter", used: 0, to: "stranger@example.com" });
check("a stranger is refused", stranger.ok === false && stranger.code === "not_on_allowlist", stranger);

const noContacts = mailVerdict({ plan: "starter", used: 0, limit: 20, to: "client@example.com", selfAddress: "owner@example.com", contacts: [] });
check("an unconfirmed contact is not in the allowlist", noContacts.code === "not_on_allowlist", noContacts);

check("one under the cap is allowed", mailVerdict({ ...base, plan: "starter", used: 19, to: "owner@example.com" }).ok === true);
const atCap = mailVerdict({ ...base, plan: "starter", used: 20, to: "owner@example.com" });
check("the 21st send is refused", atCap.ok === false && atCap.code === "quota_exhausted", atCap);
check("the refusal says how many are left", String(atCap.error).includes("0 left"), atCap.error);

// ── 4. the async gate reads plan, usage and confirmed contacts ──────────────
type Row = Record<string, unknown>;
type Stub = (strings: TemplateStringsArray, ...vals: unknown[]) => Promise<Row[]>;

function stubSql(opts: { plan?: string | null; used?: number; contacts?: string[]; throwOn?: "plan" | "usage" | "contacts" }): {
  sql: never;
  seen: string[];
} {
  const seen: string[] = [];
  const fn: Stub = async (strings, vals) => {
    const q = strings.join("?").replace(/\s+/g, " ").trim();
    seen.push(q);
    void vals;
    if (q.includes("bz_entitlements")) {
      if (opts.throwOn === "plan") throw new Error("db down");
      if (opts.plan == null) return [];
      return [{ plan: opts.plan, plan_until: null }];
    }
    if (q.includes("SUM(units)")) {
      if (opts.throwOn === "usage") throw new Error("db down");
      return [{ used: String(opts.used ?? 0) }];
    }
    if (q.includes("buzzy_contacts")) {
      if (opts.throwOn === "contacts") throw new Error("db down");
      return (opts.contacts ?? []).map((email) => ({ email }));
    }
    return [];
  };
  return { sql: fn as unknown as never, seen };
}

const main = async () => {
  const ok = stubSql({ plan: "starter", used: 3, contacts: ["client@example.com"] });
  const v1 = await mailGate(ok.sql, { userId: "u1", to: "client@example.com", selfAddress: "owner@example.com" });
  check("starter contact: allowed", v1.ok === true, v1);
  check("starter contact: plan and numbers carried", v1.plan === "starter" && v1.used === 3 && v1.limit === 20, v1);
  check(
    "the contact query counts confirmed entries only",
    ok.seen.some((q) => q.includes("buzzy_contacts") && /status\s*=\s*'confirmed'/.test(q)),
    ok.seen,
  );
  check(
    "usage is summed over bz_usage in a rolling window, not read from a counter",
    ok.seen.some((q) => q.includes("SUM(units)") && q.includes("bz_usage") && /interval/.test(q) && /status\s*=\s*'ok'/.test(q)),
    ok.seen,
  );

  const free = stubSql({ plan: "free", used: 0 });
  const v2 = await mailGate(free.sql, { userId: "u2", to: "owner@example.com", selfAddress: "owner@example.com" });
  check("a free account is refused even for its own address", v2.ok === false && v2.code === "plan_required", v2);

  const noRow = stubSql({ plan: null });
  const v3 = await mailGate(noRow.sql, { userId: "u3", to: "owner@example.com", selfAddress: "owner@example.com" });
  check("no entitlement row falls back to free, which cannot send", v3.code === "plan_required", v3);

  const badUsage = stubSql({ plan: "pro", throwOn: "usage" });
  const v4 = await mailGate(badUsage.sql, { userId: "u4", to: "owner@example.com", selfAddress: "owner@example.com" });
  check("an unreadable ledger refuses rather than sending", v4.ok === false && v4.code === "usage_unknown", v4);

  const badPlan = stubSql({ throwOn: "plan" });
  const v5 = await mailGate(badPlan.sql, { userId: "u5", to: "owner@example.com", selfAddress: "owner@example.com" });
  check("an unreadable plan refuses", v5.ok === false && v5.code === "usage_unknown", v5);

  const noDir = stubSql({ plan: "pro", used: 0, throwOn: "contacts" });
  const v6 = await mailGate(noDir.sql, { userId: "u6", to: "owner@example.com", selfAddress: "owner@example.com" });
  check("an unreadable directory still allows the person's own address", v6.ok === true, v6);

  // ── 5. delivery is off, and the gate never sends ─────────────────────────
  delete process.env.BZ_MAIL_DELIVERY;
  check("delivery is off by default", deliveryEnabled() === false);
  process.env.BZ_MAIL_DELIVERY = "1";
  check("BZ_MAIL_DELIVERY=1 switches it on", deliveryEnabled() === true);
  process.env.BZ_MAIL_DELIVERY = "0";
  check("any other value is off", deliveryEnabled() === false);
  delete process.env.BZ_MAIL_DELIVERY;

  // ── 6. the sender behind the gate (CR-42) ─────────────────────────────────
  const { deliverOutboundMail } = await import("../src/lib/buzzy/mailSender");
  delete process.env.RESEND_API_KEY;
  delete process.env.SMTP_URL;
  delete process.env.SMTP_HOST;

  const offSend = await deliverOutboundMail({ to: "owner@example.com", subject: "test", text: "test" });
  check(
    "the sender refuses with delivery_off while the flag is off",
    offSend.ok === false && offSend.code === "delivery_off" && /BZ_MAIL_DELIVERY/.test(String(offSend.error)),
    offSend,
  );

  process.env.BZ_MAIL_DELIVERY = "1";
  const unwired = await deliverOutboundMail({ to: "owner@example.com", subject: "test", text: "test" });
  check(
    "the flag on without a provider is a clear transport error, not a crash",
    unwired.ok === false && unwired.code === "transport_not_configured" && /RESEND_API_KEY|SMTP_URL|SMTP_HOST/.test(String(unwired.error)),
    unwired,
  );
  delete process.env.BZ_MAIL_DELIVERY;

  const chat = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8");
  check("the approval path imports no sender", !/sendMail\s*\(/.test(chat), "chat.nitro.ts calls sendMail");
  check("the approval path consults the gate", /mailGate\(/.test(chat), "no mailGate call");
  check("a share link is not gated as mail", /action\.kind === "email"/.test(chat), "kind check missing");
  check("the approval path wires the gated sender", /deliverOutboundMail\(/.test(chat), "no deliverOutboundMail call");
  check("a delivered send writes the usage ledger", /recordMailSent\(/.test(chat), "no recordMailSent call");
  check("the receipt chain no longer ends at sender_not_wired", !/sender_not_wired/.test(chat), "sender_not_wired still present");

  console.log(failed === 0 ? `ok — ${passed} checks` : `${failed} check(s) failed, ${passed} passed`);
  if (failed > 0) process.exit(1);
};

void main();
