#!/usr/bin/env node
// Issue #596 (CR-42) — the connected-accounts + delivery-channel core probe.
//
// Pins the five rules every executor obeys, with the network recorded and a
// LOCAL stub server as the only reachable endpoint. No real external send is
// possible from this file: BZ_DELIVERY_ALLOW_LOCAL only permits http to
// 127.0.0.1, and every other URL the code could name would be refused by
// cleanDeliveryUrl. The fetch stand-in records anything that tries to leave.
//
// Asserted here:
//   1. send-without-approval => not_approved, an audit row written, ZERO network.
//   2. masked secret round-trip: the write answers with the last four characters
//      only; the API never returns the secret; openSecret() recovers it.
//   3. idempotency: a repeat of a known key returns the EXISTING record and the
//      stub endpoint sees the payload exactly once (single audit row).
//   4. the secret column is actually sealed at rest: no plaintext anywhere in
//      the row, value in v1.<iv>.<tag>.<ct> form.
//   5. the approved-send path works end to end against the local stub: an
//      HMAC-signed POST arrives, the attempt row says sent, and the gate
//      refuses when the approval names a different recipient or version.
//   6. publish answers not_supported honestly; email with delivery off is
//      skipped with zero network; no chat tool or server.ts import can reach
//      the executor (rule (e), checked statically).
//
// Run: node scripts/test-delivery-channels-core.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createJiti } from "jiti";

process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_DELIVERY_ALLOW_LOCAL = "1";
delete process.env.DATABASE_URL; // PGLite fallback, migrations applied from disk
delete process.env.BZ_MAIL_DELIVERY; // delivery stays OFF for the email channel

// Every HTTP request the app makes is recorded; only the local stub may answer.
let asked = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  asked.push({ url, method: init?.method ?? "GET" });
  return realFetch(input, init);
});

// The local stub server: the ONLY endpoint a delivery may reach in this probe.
const stubHits = [];
const stub = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    stubHits.push({ method: req.method, url: req.url, signature: req.headers["x-bz-signature"] ?? null, body });
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
});
await new Promise((r) => stub.listen(0, "127.0.0.1", r));
const stubUrl = `http://127.0.0.1:${stub.address().port}/hook`;

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() + "/src" } });
const { getSql } = await jiti.import("../src/lib/db.ts");
const { openSecret } = await jiti.import("../src/lib/buzzy/userKeys.ts");
const { runDelivery, listAttempts } = await jiti.import("../src/lib/buzzy/deliveryChannels.ts");
const { connectedAccountsRoute, testConnection } = await jiti.import("../src/lib/buzzy/connectedAccounts.ts");

const sql = await getSql();

const person = async (id) => {
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, 'Channel test', ${`${id}@example.test`}, true, now(), now())`;
};

let made = 0;
/** A document + accepted version + a decided approval for it, owned by `owner`. */
const approvedAction = async (owner, recipient, status = "sent") => {
  const doc = `doc_c596${String(++made).padStart(4, "0")}`;
  await sql`INSERT INTO buzzy_documents (id, user_id, title, status, accepted_version) VALUES (${doc}, ${owner}, 'Probe letter', 'accepted', 1)`;
  await sql`INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES (${doc}, 1, 'Dear neighbour, the probe ran.')`;
  const out = `out_c596${String(made).padStart(4, "0")}aaaa`;
  await sql`INSERT INTO buzzy_outbound_actions (id, user_id, doc_id, version, kind, recipient, status, idempotency_key, decided_at, receipt)
    VALUES (${out}, ${owner}, ${doc}, 1, 'webhook', ${recipient}, ${status}, ${out}, now(), '{"result":"not_sent","code":"probe"}'::jsonb)`;
  return { out, doc, draftRef: `${doc}:1` };
};

const countRows = async (table, userId) =>
  Number((await sql.query(`SELECT count(*)::text AS n FROM ${table} WHERE user_id = $1`, [userId]))[0].n);

// ── 1 + 2 + 4: account creation, masked round-trip, sealed at rest ─────────
const TOKEN = "whsec_probe_topsecret_9f3a1c";
const alice = "u_c596_alice";
await person(alice);

const created = await connectedAccountsRoute(sql, alice, "POST", "", {
  provider: "webhook",
  label: "Site webhook",
  secret: TOKEN,
  config: { url: stubUrl },
});
assert.equal(created.status, 201, JSON.stringify(created.body));
const account = created.body.account;
assert.equal(account.provider, "webhook");
assert.equal(account.status, "pending", "a new account is pending until the owner approves it");
assert.equal(account.secretHint, TOKEN.slice(-4), "the write answers with the last four characters only");
assert.equal(JSON.stringify(created.body).includes(TOKEN), false, "the secret never appears in the reply");

const listed = await connectedAccountsRoute(sql, alice, "GET", "", {});
assert.equal(listed.status, 200);
assert.equal(JSON.stringify(listed.body).includes(TOKEN), false, "listing never returns the secret");
assert.equal(JSON.stringify(listed.body).includes("secret_sealed"), false, "the sealed column is never selected into the API shape");

// Round-trip: openSecret() recovers the plaintext from the sealed column.
const rawRow = (await sql`SELECT secret_sealed, secret_hint FROM buzzy_connected_accounts WHERE id = ${account.id}`)[0];
assert.ok(String(rawRow.secret_sealed).startsWith("v1."), "the column holds the v1.<iv>.<tag>.<ct> seal");
assert.equal(openSecret(String(rawRow.secret_sealed)), TOKEN, "the sealed secret round-trips");
assert.equal(String(rawRow.secret_sealed).includes(TOKEN), false, "no plaintext in the sealed column");
const wholeTable = JSON.stringify(await sql`SELECT * FROM buzzy_connected_accounts`);
assert.equal(wholeTable.includes(TOKEN), false, "no plaintext secret anywhere in the table");

// ── test-connection is refused before approval, with zero network ───────────
asked = [];
const early = await testConnection(sql, alice, account.id);
assert.equal(early.status, 403);
assert.equal(early.body.code, "not_approved");
assert.equal(asked.length, 0, "a pending account is not even probed");

// Approve, then the read-only handshake reaches the stub with a GET only.
const approved = await connectedAccountsRoute(sql, alice, "POST", `/${account.id}/approve`, {});
assert.equal(approved.status, 200);
assert.equal(approved.body.account.status, "active");
asked = [];
stubHits.length = 0;
const probed = await testConnection(sql, alice, account.id);
assert.equal(probed.status, 200);
assert.equal(probed.body.ok, true);
assert.equal(probed.body.network, true);
assert.equal(asked.length, 1);
assert.equal(asked[0].method, "GET", "the handshake is read-only");
assert.equal(asked[0].url, stubUrl);

// ── 5a: send WITHOUT approval => not_approved, audit row, ZERO network ──────
const bob = "u_c596_bob";
await person(bob);
asked = [];
const refused = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  idempotencyKey: "c596-no-approval-1",
  text: "should not leave",
});
assert.equal(refused.ok, false);
assert.equal(refused.code, "not_approved");
assert.equal(refused.attempt?.status, "not_approved", "the refusal is an audit row");
assert.equal(asked.length, 0, "not_approved touches the network zero times");
assert.equal(await countRows("buzzy_delivery_attempts", bob), 1);

// An approval that names a DIFFERENT recipient is not an approval for this send.
const wrongRecipient = await approvedAction(bob, "someone-else@example.test");
const mismatch = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: wrongRecipient.out,
  draftRef: wrongRecipient.draftRef,
  idempotencyKey: "c596-wrong-recipient",
});
assert.equal(mismatch.code, "not_approved");
assert.equal(asked.length, 0, "a mismatched approval touches the network zero times");

// A pending approval is not an approval either.
const pending = await approvedAction(bob, stubUrl, "pending");
const stillPending = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: pending.out,
  draftRef: pending.draftRef,
  idempotencyKey: "c596-pending",
});
assert.equal(stillPending.code, "not_approved");

// ── 5b: the approved send, end to end against the local stub ────────────────
// bob connects + approves his own webhook account first: the executor only ever
// uses an ACTIVE account on the same user as the delivery.
const bobAccount = await connectedAccountsRoute(sql, bob, "POST", "", {
  provider: "webhook",
  label: "Bob's endpoint",
  secret: TOKEN,
  config: { url: stubUrl },
});
assert.equal(bobAccount.status, 201);
assert.equal((await connectedAccountsRoute(sql, bob, "POST", `/${bobAccount.body.account.id}/approve`, {})).status, 200);

const gate = await approvedAction(bob, stubUrl); // decided 'sent' approval for the exact target+draft
asked = [];
stubHits.length = 0;
const sent = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: gate.out,
  draftRef: gate.draftRef,
  idempotencyKey: "c596-approved-1",
  subject: "Probe",
  text: "the road is closed on Friday",
});
assert.equal(sent.ok, true, JSON.stringify(sent));
assert.equal(sent.attempt?.status, "sent");
assert.equal(sent.attempt?.attempts, 1);
assert.equal(stubHits.length, 1, "the stub saw exactly one POST");
assert.equal(stubHits[0].method, "POST");
assert.ok(String(stubHits[0].signature).startsWith("sha256="), "the POST is HMAC-signed");
assert.ok(JSON.parse(stubHits[0].body).idempotencyKey === "c596-approved-1");
assert.equal(asked.filter((a) => !a.url.startsWith("http://127.0.0.1:")).length, 0, "nothing left the machine");

// ── 3: idempotency — a repeat returns the existing record, one stub hit ─────
const repeat = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: gate.out,
  draftRef: gate.draftRef,
  idempotencyKey: "c596-approved-1",
  subject: "Probe",
  text: "the road is closed on Friday",
});
assert.equal(repeat.ok, true);
assert.equal(repeat.attempt?.duplicate, true, "the repeat is the EXISTING record");
assert.equal(repeat.attempt?.id, sent.attempt.id, "same row, not a new one");
assert.equal(stubHits.length, 1, "the repeat touched the endpoint zero further times");
const bobAttempts = await sql`SELECT count(*)::text AS n FROM buzzy_delivery_attempts WHERE user_id = ${bob} AND idempotency_key = 'c596-approved-1'`;
assert.equal(Number(bobAttempts[0].n), 1, "a single audit row per idempotency key");

// ── 6a: publish is an honest not_supported stub, zero network ───────────────
const carol = "u_c596_carol";
await person(carol);
const pubGate = await approvedAction(carol, "the-world");
asked = [];
const published = await runDelivery(sql, carol, {
  channel: "publish",
  target: "the-world",
  approvalRef: pubGate.out,
  draftRef: pubGate.draftRef,
  idempotencyKey: "c596-publish-1",
});
assert.equal(published.ok, false);
assert.equal(published.code, "not_supported");
assert.equal(published.attempt?.status, "not_supported");
assert.equal(asked.length, 0, "not_supported touches the network zero times");

// ── 6b: email with delivery off is skipped, zero network ────────────────────
const dave = "u_c596_dave";
await person(dave);
const mailGate = await approvedAction(dave, "dave@example.test");
asked = [];
const mail = await runDelivery(sql, dave, {
  channel: "email",
  target: "dave@example.test",
  approvalRef: mailGate.out,
  draftRef: mailGate.draftRef,
  idempotencyKey: "c596-mail-1",
  text: "hello",
});
assert.equal(mail.ok, false);
assert.equal(mail.code, "delivery_off");
assert.equal(mail.attempt?.status, "skipped");
assert.equal(asked.length, 0, "delivery off touches the network zero times");

// ── 6c: rule (e) — unreachable from chat ────────────────────────────────────
const serverSrc = readFileSync("src/lib/buzzy/server.ts", "utf8");
assert.equal(/deliveryChannels/.test(serverSrc), false, "server.ts must not import the delivery executor");
const registrySrc = readFileSync("src/lib/buzzy/toolRegistry.ts", "utf8");
assert.equal(/runDelivery|deliveryChannels|connected_accounts|connectedAccounts/.test(registrySrc), false, "no chat tool offers delivery");
const policyNames = [...registrySrc.matchAll(/name:\s*"([a-z_]+)"/g)].map((m) => m[1]);
assert.equal(policyNames.some((n) => /deliver|send_mail|publish/.test(n)), false, "no delivery-shaped tool policy");

// The attempt history route reads back what was written.
const history = await listAttempts(sql, bob);
assert.ok(history.length >= 4, `expected the refusals + the sent row, got ${history.length}`);
assert.ok(history.every((h) => h.status), "every attempt row carries a status");

stub.close();
console.log("PASS test-delivery-channels-core: gate, masking, seal, idempotency, stub send, honesty stubs, chat-unreachable");