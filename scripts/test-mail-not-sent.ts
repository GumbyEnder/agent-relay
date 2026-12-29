// Issue #596 (CR-42) — the other half of the delivery proof.
//
// test-mail-lockdown.ts proves an approved email goes out when delivery is on,
// and that Lockdown holds it back. This file proves the direction that matters
// while BZ_MAIL_DELIVERY stays unset: an approved email must NOT go out. Every
// path that could answer "sent" without a real send is a lie the owner is told,
// so each one is pinned here to answer not_sent with a named code, to leave the
// action row blocked, and to touch the network zero times.
//
// The delivery flag is never set in this file — flipping BZ_MAIL_DELIVERY is
// Shane's ops decision, not a test fixture. Delivery being OFF is the state
// under test: the fetch stand-in records every request, and the sender-level
// check below sits provider env around a closed door — a refused local SMTP
// port would answer send_failed, so delivery_off coming back proves nodemailer
// and the Resend call were never invoked.
//
// Run: npx tsx scripts/test-mail-not-sent.ts

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
delete process.env.BZ_MAIL_DELIVERY;
Object.assign(process.env, { VITE_AUTH_ENABLED: "true" });

// Every HTTP request the app makes is recorded and answered with a stand-in.
// A scenario that reached a transport would show up here; with delivery off the
// record must stay empty the whole way through.
let asked: { url: string; hostname: string }[] = [];
globalThis.fetch = (async (input: unknown) => {
  asked.push({ url: String(input), hostname: new URL(String(input)).hostname });
  return Response.json({ id: "mail-standin" });
}) as typeof fetch;

const { getSql } = await import("../src/lib/db");
const { deliveryEnabled } = await import("../src/lib/buzzy/mailGate");
const { deliverOutboundMail } = await import("../src/lib/buzzy/mailSender");
const app = new H3().all("/**", (await import("../src/lib/buzzy/chat.nitro")).default);
const sql = await getSql();

const person = async (id: string, plan = "pro") => {
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, 'Mail test', ${`${id}@example.test`}, true, now(), now())`;
  await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt") VALUES (${`${id}-auth`}, ${`${id}-token`}, ${id}, now() + interval '1 day', now(), now())`;
  await sql`INSERT INTO bz_entitlements (user_id, plan) VALUES (${id}, ${plan}) ON CONFLICT (user_id) DO UPDATE SET plan = EXCLUDED.plan`;
  await sql`INSERT INTO buzzy_documents (id, user_id, title, status, accepted_version) VALUES (${`doc-${id}`}, ${id}, 'Letter', 'accepted', 1)`;
  await sql`INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES (${`doc-${id}`}, 1, 'Dear neighbours, the road is closed on Friday.')`;
  await mode(id, "advocate");
};
const mode = (id: string, m: string) => sql`
  INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${id}, ${m}) ON CONFLICT (user_id) DO UPDATE SET mode = EXCLUDED.mode`;
let made = 0;
/** Something of `owner`'s that waits for a yes. */
const waiting = async (owner: string, kind = "email", to = owner) => {
  const id = `out_waiting${String(++made).padStart(4, "0")}`;
  await sql`INSERT INTO buzzy_outbound_actions (id, user_id, doc_id, version, kind, recipient, status, idempotency_key)
    VALUES (${id}, ${owner}, ${`doc-${owner}`}, 1, ${kind}, ${`${to}@example.test`}, 'pending', ${id})`;
  return id;
};
const approve = async (who: string, id: string) => {
  asked = [];
  const res = await app.fetch(new Request(`https://beezilla.test/api/buzzy/outbound/${id}/approve`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${who}-token` }, body: "{}",
  }));
  const said = (await res.json().catch(() => ({}))) as {
    code?: string;
    receipt?: { result?: string; code?: string; reason?: string; plan?: string };
  };
  const now = (await sql<{ status: string }>`SELECT status FROM buzzy_outbound_actions WHERE id = ${id}`)[0]!.status;
  return { status: res.status, code: said.code ?? "", receipt: said.receipt ?? null, now, asked: [...asked] };
};
const cancel = async (who: string, id: string) => {
  asked = [];
  const res = await app.fetch(new Request(`https://beezilla.test/api/buzzy/outbound/${id}/cancel`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${who}-token` }, body: "{}",
  }));
  return { status: res.status, asked: [...asked] };
};
/** A refusal that tells the truth: named code, row still blocked, network untouched. */
const notSent = (r: Awaited<ReturnType<typeof approve>>, code: string) => {
  assert.deepEqual([r.status, r.receipt?.result, r.receipt?.code, r.now, r.asked], [200, "not_sent", code, "blocked", []], JSON.stringify(r));
};

// 1 — The flag stays unset. That is the state under test, asserted not assumed.
assert.equal(process.env.BZ_MAIL_DELIVERY, undefined);
assert.equal(deliveryEnabled(), false);
console.log("ok   delivery is off because nobody flipped it");

await person("sam");

// 2 — Own address, plan headroom: the gate passes and delivery is still off.
const off = await approve("sam", await waiting("sam", "email", "sam"));
notSent(off, "delivery_off");
assert.match(off.receipt?.reason ?? "", /BZ_MAIL_DELIVERY is not 1/);
console.log("ok   an approved email to your own address records delivery_off");

// 3 — Off-list: a stranger is refused by the gate before delivery matters.
notSent(await approve("sam", await waiting("sam", "email", "stranger")), "not_on_allowlist");

// 4 — Two addresses in one field is not an address at all.
notSent(await approve("sam", await waiting("sam", "email", "a, b")), "not_on_allowlist");
console.log("ok   off-list and malformed recipients are refused, nothing sent");

// 5 — A CONFIRMED directory entry is allowlisted — and still not sent while off.
await sql`INSERT INTO buzzy_contacts (id, user_id, kind, name, role, contact, status)
  VALUES ('ct_ana', 'sam', 'person', 'Ana', 'neighbour', '{"email":"ana@example.test"}'::jsonb, 'confirmed')`;
notSent(await approve("sam", await waiting("sam", "email", "ana")), "delivery_off");

// 6 — A PROPOSED entry is not evidence of consent.
await sql`INSERT INTO buzzy_contacts (id, user_id, kind, name, role, contact, status)
  VALUES ('ct_pro', 'sam', 'person', 'Prospect', '', '{"email":"prospect@example.test"}'::jsonb, 'proposed')`;
notSent(await approve("sam", await waiting("sam", "email", "prospect")), "not_on_allowlist");
console.log("ok   confirmed contacts pass the allowlist and still get delivery_off; proposed ones do not");

// 7 — Over cap: starter includes 20 a day and 20 are already counted.
await person("tim", "starter");
await sql`INSERT INTO bz_usage (user_id, scope, units, status) VALUES ('tim', 'mail', 20, 'ok')`;
const over = await approve("tim", await waiting("tim", "email", "tim"));
notSent(over, "quota_exhausted");
assert.match(over.receipt?.reason ?? "", /includes 20 sends a day/);

// 8 — No headroom at all: the free plan includes zero.
await person("fay", "free");
notSent(await approve("fay", await waiting("fay", "email", "fay")), "plan_required");
console.log("ok   over-cap and zero-headroom plans are refused with named codes");

// 9 — A share link is not mail: the gate is never consulted and nothing leaves.
const link = await approve("sam", await waiting("sam", "share_link", "sam"));
notSent(link, "no_delivery_channel");
assert.match(link.receipt?.reason ?? "", /no delivery channel/);
console.log("ok   a share link records no_delivery_channel and is not held back");

// 10 — Unapproved: nobody decided, so nothing happens; a cancelled action stays cancelled.
const undecided = await waiting("sam", "email", "sam");
asked = [];
assert.equal((await sql<{ status: string }>`SELECT status FROM buzzy_outbound_actions WHERE id = ${undecided}`)[0]!.status, "pending");
assert.deepEqual(asked, []);
assert.equal((await cancel("sam", undecided)).status, 200);
const twice = await approve("sam", undecided);
assert.deepEqual([twice.status, twice.code, twice.now, twice.asked], [409, "already_decided", "cancelled", []], JSON.stringify(twice));
console.log("ok   an undecided action stays pending; a cancelled one cannot be re-approved into a send");

// 11 — Stale: the accepted version changed since preview, so the approval is void.
await person("zoe");
const stale = await waiting("zoe", "email", "zoe");
await sql`UPDATE buzzy_documents SET accepted_version = 2 WHERE id = 'doc-zoe'`;
const staleRes = await approve("zoe", stale);
assert.deepEqual([staleRes.status, staleRes.code, staleRes.now, staleRes.asked], [409, "stale_action", "cancelled", []], JSON.stringify(staleRes));
console.log("ok   a stale version is cancelled, not sent");

// 12 — Unauthenticated: no session, no send, and the action keeps waiting.
const anon = await waiting("sam", "email", "sam");
asked = [];
const anonRes = await app.fetch(new Request(`https://beezilla.test/api/buzzy/outbound/${anon}/approve`, {
  method: "POST", headers: { "content-type": "application/json", authorization: "Bearer nobody" }, body: "{}",
}));
assert.equal(anonRes.status, 401);
assert.deepEqual(asked, []);
assert.equal((await sql<{ status: string }>`SELECT status FROM buzzy_outbound_actions WHERE id = ${anon}`)[0]!.status, "pending");
console.log("ok   an unauthenticated approve is refused and sends nothing");

// 13 — The sender itself refuses before any transport, even with a provider looking configured.
// The SMTP canary: 127.0.0.1:59999 refuses instantly, so a transport attempt would
// answer send_failed — delivery_off coming back proves nodemailer and the Resend
// call were never invoked. The key below is a literal placeholder, not a credential.
Object.assign(process.env, { RESEND_API_KEY: "***", SMTP_HOST: "127.0.0.1", SMTP_PORT: "59999" });
assert.equal(deliveryEnabled(), false, "provider env must not flip delivery on");
asked = [];
const unit: { ok: boolean; code?: string } = await deliverOutboundMail({ to: "sam@example.test", subject: "stand-in", text: "must not send" });
assert.deepEqual([unit.ok, unit.code, asked], [false, "delivery_off", []]);
delete process.env.RESEND_API_KEY;
delete process.env.SMTP_HOST;
delete process.env.SMTP_PORT;
console.log("ok   the sender refuses with delivery off even when a provider looks configured");

// 14 — The usage ledger is untouched: the only mail row is the cap fixture above.
const ledger = (await sql<{ n: number }>`SELECT COUNT(*)::int AS n FROM bz_usage WHERE scope = 'mail'`)[0]!;
assert.equal(Number(ledger.n), 1, "recordMailSent wrote a usage row without a real send");
console.log("ok   no usage row was recorded — nothing was counted as sent");

// 15 — Source pins: the order of the guards is part of the proof.
const sender = readFileSync(new URL("../src/lib/buzzy/mailSender.ts", import.meta.url), "utf8");
const gate = readFileSync(new URL("../src/lib/buzzy/mailGate.ts", import.meta.url), "utf8");
const chat = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8");
const self = readFileSync(new URL(import.meta.url), "utf8");
const fnAt = sender.indexOf("export async function deliverOutboundMail");
const guardAt = sender.indexOf("if (!deliveryEnabled())", fnAt);
const resendAt = sender.indexOf("await sendViaResend(", fnAt);
const smtpAt = sender.indexOf("await sendViaSmtp(", fnAt);
assert.ok(fnAt >= 0 && guardAt > fnAt, "deliverOutboundMail re-checks the delivery flag");
assert.ok(resendAt > guardAt, "the Resend transport sits behind the flag guard");
assert.ok(smtpAt > guardAt, "the SMTP transport sits behind the flag guard");
assert.ok(/result: "not_sent"[\s\S]{0,160}code: send\.code/.test(chat), "a failed send does not record not_sent with the sender's code");
assert.ok(/code: "delivery_off"[\s\S]{0,160}nothing was sent/.test(chat), "delivery off is a named not_sent code");
assert.ok(/if \(send\.ok\)[\s\S]{0,300}recordMailSent\(/.test(chat), "the usage ledger is written only after a real send");
assert.ok(!/sendMail\(/.test(gate), "the gate never sends");
assert.ok(/deliverOutboundMail\(/.test(chat), "the route delivers through mailSender");
assert.ok(!/BZ_MAIL_DELIVERY\s*(?:=|:)\s*["']?1/.test(self), "this test never flips the delivery flag");
console.log("ok   the guards sit in the order the receipts claim");

assert.equal(process.env.BZ_MAIL_DELIVERY, undefined, "the flag must stay unset for the whole run");
console.log("PASS the mail gate holds and nothing is sent while delivery is off");
process.exit(0);