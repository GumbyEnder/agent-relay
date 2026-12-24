/**
 * An approved email and Lockdown (CR-42 / #596).
 *
 * Outside Lockdown an email somebody approved goes out. In Lockdown nothing leaves BeeZilla: the
 * approval is refused in plain words, nothing is sent, and the email keeps waiting for a yes. That
 * holds for the person who presses the button and for the account they act for; a mode that can't be
 * read counts as Lockdown; a share link sends nothing and is not held back.
 *
 * The real route with a database in memory. The mail provider is a stand-in that only writes down
 * that it was asked.
 *
 * Run: npx tsx scripts/test-mail-lockdown.ts
 */
import assert from "node:assert/strict";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
Object.assign(process.env, { VITE_AUTH_ENABLED: "true", BZ_MAIL_DELIVERY: "1", RESEND_API_KEY: "stand-in" });
let asked: string[] = [];
globalThis.fetch = (async (input: RequestInfo | URL) => {
  asked.push(new URL(input instanceof Request ? input.url : String(input)).hostname);
  return Response.json({ id: "mail-1" });
}) as typeof fetch;

const { getSql } = await import("../src/lib/db");
const app = new H3().all("/**", (await import("../src/lib/buzzy/chat.nitro")).default);
const sql = await getSql();

const person = async (id: string) => {
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, 'Mail test', ${`${id}@example.test`}, true, now(), now())`;
  await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt") VALUES (${`${id}-auth`}, ${`${id}-token`}, ${id}, now() + interval '1 day', now(), now())`;
  await sql`INSERT INTO bz_entitlements (user_id, plan) VALUES (${id}, 'pro') ON CONFLICT (user_id) DO UPDATE SET plan = 'pro'`;
  await sql`INSERT INTO buzzy_documents (id, user_id, title, status, accepted_version) VALUES (${`doc-${id}`}, ${id}, 'Letter', 'accepted', 1)`;
  await sql`INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES (${`doc-${id}`}, 1, 'Dear neighbours, the road is closed on Friday.')`;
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
const approve = async (who: string, id: string, account?: string) => {
  asked = [];
  const res = await app.fetch(new Request(`https://beezilla.test/api/buzzy/outbound/${id}/approve${account ? `?owner=${account}` : ""}`, {
    method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${who}-token` }, body: "{}",
  }));
  const said = (await res.json()) as { code?: string; error?: string; note?: string };
  const now = (await sql<{ status: string }>`SELECT status FROM buzzy_outbound_actions WHERE id = ${id}`)[0]!.status;
  return { status: res.status, code: said.code, now, asked, words: said.error ?? said.note ?? "" };
};
const held = (r: Awaited<ReturnType<typeof approve>>) => {
  assert.deepEqual([r.status, r.code, r.now, r.asked], [403, "lockdown", "pending", []], JSON.stringify(r));
  assert.match(r.words, /nothing was sent.*still waits for your yes/);
};

await person("sam");
await mode("sam", "advocate");
const open = await approve("sam", await waiting("sam"));
assert.deepEqual([open.status, open.now, open.asked], [200, "sent", ["api.resend.com"]], JSON.stringify(open));
console.log("ok   outside Lockdown the approved email goes out");

await mode("sam", "lockdown");
const mail = await waiting("sam");
held(await approve("sam", mail));
console.log("ok   in Lockdown nothing is sent, and it says so");

await mode("sam", "advocate");
assert.equal((await approve("sam", mail)).now, "sent");
console.log("ok   the same email can go out once Lockdown is off");

await mode("sam", "lockdown");
const link = await approve("sam", await waiting("sam", "share_link"));
assert.deepEqual([link.status, link.asked], [200, []], JSON.stringify(link));
console.log("ok   a share link sends nothing and is not refused");

await sql`ALTER TABLE buzzy_privacy_mode RENAME TO buzzy_privacy_mode_away`;
held(await approve("sam", await waiting("sam")));
await sql`ALTER TABLE buzzy_privacy_mode_away RENAME TO buzzy_privacy_mode`;
console.log("ok   a mode that can't be read counts as Lockdown");

await person("kim");
await sql`INSERT INTO buzzy_team_members (id, owner_user_id, member_user_id, email, role, status) VALUES ('tm_kimforsam', 'sam', 'kim', 'kim@example.test', 'admin', 'active')`;
await mode("sam", "advocate");
await mode("kim", "advocate");
const forSam = await approve("kim", await waiting("sam", "email", "kim"), "sam");
assert.deepEqual([forSam.status, forSam.now], [200, "sent"], JSON.stringify(forSam));
await mode("sam", "lockdown");
held(await approve("kim", await waiting("sam", "email", "kim"), "sam"));
await mode("sam", "advocate");
await mode("kim", "lockdown");
held(await approve("kim", await waiting("sam", "email", "kim"), "sam"));
console.log("ok   it holds for who presses the button and for the account they act for");

console.log("PASS an approved email and Lockdown");
process.exit(0);
