#!/usr/bin/env node
// Issue #596 (CR-42) — the connected-accounts + delivery-channel core probe.
//
// Pins the rules every executor obeys, with the network recorded and a LOCAL
// stub server as the only reachable endpoint. No real external send is possible
// from this file: BZ_DELIVERY_ALLOW_LOCAL only permits http to the local stub,
// the SSRF guard refuses every private/loopback destination otherwise, and the
// fetch stand-in records anything that tries to leave.
//
// Asserted here:
//   1. send-without-approval => not_approved, an audit row written, ZERO network.
//   2. masked secret round-trip: the write answers with the last four characters
//      only; openSecret() recovers it; the secret is sealed at rest.
//   3. idempotency + atomic reservation: a second concurrent/sequential call
//      with a known key is refused without touching the network (reserved row),
//      and a later repeat returns the existing record — one stub hit.
//   4. every external channel is behind its own default-off flag: with
//      BZ_SLACK_DELIVERY / BZ_WEBHOOK_DELIVERY unset, delivery AND the
//      connection test make ZERO fetch calls; with the flag set they run.
//   5. the strict approval gate: only a status exactly `approved`, matching
//      kind + recipient + draftRef + document content, and single-use (one
//      approval can never be spent twice, even with a fresh idempotency key).
//   6. the SSRF guard: cleanDeliveryUrl and the connection test reject
//      localhost, 127.0.0.0/8, RFC1918, link-local/metadata, ::1 and shorthand
//      spellings for both http and https, while accepting a public https URL.
//   7. publish answers not_supported honestly; email with delivery off is
//      skipped with zero network; the executor is unreachable from chat.
//
// Run: node scripts/test-delivery-channels-core.mjs

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createJiti } from "jiti";

process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_DELIVERY_ALLOW_LOCAL = "1";
// External channels start OFF and must be switched on explicitly for the
// positive-path sends below; the flag-off assertions unset them again.
process.env.BZ_WEBHOOK_DELIVERY = "1";
process.env.BZ_SLACK_DELIVERY = "1";
delete process.env.DATABASE_URL; // PGLite fallback, migrations applied from disk
delete process.env.BZ_MAIL_DELIVERY; // email delivery stays OFF

// Every HTTP request the app makes is recorded; only the local stub may answer.
let asked = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  asked.push({ url, method: init?.method ?? "GET" });
  return realFetch(input, init);
};

// The local stub server: the ONLY endpoint a delivery may reach in this probe.
const stubHits = [];
const stub = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    stubHits.push({
      method: req.method,
      url: req.url,
      signature: req.headers["x-bz-signature"] ?? null,
      body,
    });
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
const { cleanDeliveryUrl } = await jiti.import("../src/lib/buzzy/deliveryGuard.ts");
const { connectedAccountsRoute, testConnection } = await jiti.import(
  "../src/lib/buzzy/connectedAccounts.ts",
);

const sql = await getSql();

const person = async (id) => {
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${id}, 'Channel test', ${`${id}@example.test`}, true, now(), now())`;
};

const APPROVED_TEXT = "Dear neighbour, the probe ran.";

let made = 0;
/**
 * A document + accepted version + an outbound action for it, owned by `owner`.
 * `status` defaults to exactly `approved` (the only status the gate accepts);
 * `kind` and `text`/`content` are configurable so the rejection matrix below can
 * name the wrong channel, a different draft, or a mismatched text.
 */
const approvedAction = async (
  owner,
  recipient,
  { kind = "webhook", status = "approved", content = APPROVED_TEXT, idempotency = null } = {},
) => {
  const doc = `doc_c596${String(++made).padStart(4, "0")}`;
  await sql`INSERT INTO buzzy_documents (id, user_id, title, status, accepted_version) VALUES (${doc}, ${owner}, 'Probe letter', 'accepted', 1)`;
  await sql`INSERT INTO buzzy_document_versions (doc_id, version, content) VALUES (${doc}, 1, ${content})`;
  const out = `out_c596${String(made).padStart(4, "0")}aaaa`;
  await sql`INSERT INTO buzzy_outbound_actions (id, user_id, doc_id, version, kind, recipient, status, idempotency_key, decided_at, receipt)
    VALUES (${out}, ${owner}, ${doc}, 1, ${kind}, ${recipient}, ${status}, ${idempotency ?? out}, now(), '{"result":"not_sent","code":"probe"}'::jsonb)`;
  return { out, doc, draftRef: `${doc}:1` };
};

const countRows = async (table, userId) =>
  Number(
    (await sql.query(`SELECT count(*)::text AS n FROM ${table} WHERE user_id = $1`, [userId]))[0].n,
  );

/** Enable / silently with the external delivery flags for a scoped block. */
const flags = {
  on: () => {
    process.env.BZ_WEBHOOK_DELIVERY = "1";
    process.env.BZ_SLACK_DELIVERY = "1";
  },
  allOff: () => {
    delete process.env.BZ_WEBHOOK_DELIVERY;
    delete process.env.BZ_SLACK_DELIVERY;
  },
};

// ── 1 + 2: account creation, masked round-trip, sealed at rest ─────────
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
assert.equal(
  account.secretHint,
  TOKEN.slice(-4),
  "the write answers with the last four characters only",
);
assert.equal(
  JSON.stringify(created.body).includes(TOKEN),
  false,
  "the secret never appears in the reply",
);

const listed = await connectedAccountsRoute(sql, alice, "GET", "", {});
assert.equal(listed.status, 200);
assert.equal(
  JSON.stringify(listed.body).includes(TOKEN),
  false,
  "listing never returns the secret",
);
assert.equal(
  JSON.stringify(listed.body).includes("secret_sealed"),
  false,
  "the sealed column is never selected into the API shape",
);

const rawRow = (
  await sql`SELECT secret_sealed, secret_hint FROM buzzy_connected_accounts WHERE id = ${account.id}`
)[0];
assert.ok(
  String(rawRow.secret_sealed).startsWith("v1."),
  "the column holds the v1.<iv>.<tag>.<ct> seal",
);
assert.equal(openSecret(String(rawRow.secret_sealed)), TOKEN, "the sealed secret round-trips");
assert.equal(
  String(rawRow.secret_sealed).includes(TOKEN),
  false,
  "no plaintext in the sealed column",
);
const wholeTable = JSON.stringify(await sql`SELECT * FROM buzzy_connected_accounts`);
assert.equal(wholeTable.includes(TOKEN), false, "no plaintext secret anywhere in the table");

// test-connection is refused before approval, with zero network.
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

// ── 5: send WITHOUT approval => not_approved, audit row, ZERO network ──
const bob = "u_c596_bob";
await person(bob);
asked = [];
const refused = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  idempotencyKey: "c596-no-approval-1",
  text: APPROVED_TEXT,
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

// ── 5 + 7b: the strict approval gate — every non-approved status is refused ──
// (the schema's status CHECK permits only these, plus the positive 'approved'.)
for (const status of ["pending", "cancelled", "blocked", "sent"]) {
  const a = await approvedAction(bob, stubUrl, { status });
  const r = await runDelivery(sql, bob, {
    channel: "webhook",
    target: stubUrl,
    approvalRef: a.out,
    draftRef: a.draftRef,
    idempotencyKey: `c596-status-${status}`,
  });
  assert.equal(r.code, "not_approved", `status ${status} must be refused`);
}
assert.equal(asked.length, 0, "no network for any non-approved status");

// A pending approval is not an approval either (explicit, from the old suite).
const pending = await approvedAction(bob, stubUrl, { status: "pending" });
const stillPending = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: pending.out,
  draftRef: pending.draftRef,
  idempotencyKey: "c596-pending",
});
assert.equal(stillPending.code, "not_approved");

// Wrong kind (approval says email, the send is a webhook).
const wrongKind = await approvedAction(bob, stubUrl, { kind: "email" });
const kindMiss = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: wrongKind.out,
  draftRef: wrongKind.draftRef,
  idempotencyKey: "c596-wrong-kind",
});
assert.equal(kindMiss.code, "not_approved");

// Missing draftRef is refused.
const noDraft = await approvedAction(bob, stubUrl);
const noDraftRef = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: noDraft.out,
  idempotencyKey: "c596-no-draftref",
});
assert.equal(noDraftRef.code, "not_approved");

// Mismatched caller text is refused — the caller cannot claim a different body.
const otherText = await approvedAction(bob, stubUrl);
const textMiss = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: otherText.out,
  draftRef: otherText.draftRef,
  idempotencyKey: "c596-bad-text",
  text: "an entirely different message the owner never saw",
});
assert.equal(textMiss.code, "not_approved");
assert.equal(asked.length, 0, "a mismatched text never leaves");

// ── 3 + 5b: the approved send, end to end against the local stub ─────────
const bobAccount = await connectedAccountsRoute(sql, bob, "POST", "", {
  provider: "webhook",
  label: "Bob's endpoint",
  secret: TOKEN,
  config: { url: stubUrl },
});
assert.equal(bobAccount.status, 201);
assert.equal(
  (await connectedAccountsRoute(sql, bob, "POST", `/${bobAccount.body.account.id}/approve`, {}))
    .status,
  200,
);

const gate = await approvedAction(bob, stubUrl);
asked = [];
stubHits.length = 0;
const sent = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: gate.out,
  draftRef: gate.draftRef,
  idempotencyKey: "c596-approved-1",
  subject: "Probe",
  text: APPROVED_TEXT,
});
assert.equal(sent.ok, true, JSON.stringify(sent));
assert.equal(sent.attempt?.status, "sent");
assert.equal(sent.attempt?.attempts, 1);
assert.equal(sent.attempt?.duplicate, false);
assert.equal(stubHits.length, 1, "the stub saw exactly one POST");
assert.equal(stubHits[0].method, "POST");
assert.ok(String(stubHits[0].signature).startsWith("sha256="), "the POST is HMAC-signed");
assert.equal(
  asked.filter((a) => !a.url.startsWith("http://127.0.0.1:")).length,
  0,
  "nothing left the machine",
);

// ── 5c: the approval is SINGLE-USE — a second call with a NEW key is refused ──
asked = [];
stubHits.length = 0;
const reused = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: gate.out,
  draftRef: gate.draftRef,
  idempotencyKey: "c596-reused-fresh-key",
  text: APPROVED_TEXT,
});
assert.equal(reused.ok, false, "one approval cannot be spent twice");
assert.equal(reused.code, "not_approved", "the spent approval is no longer approved");
assert.equal(stubHits.length, 0, "the second use of one approval sends nothing");

// ── 3: idempotency — a repeat of a known key returns the existing record ──
const repeat = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: gate.out,
  draftRef: gate.draftRef,
  idempotencyKey: "c596-approved-1",
  subject: "Probe",
  text: APPROVED_TEXT,
});
assert.equal(repeat.ok, true);
assert.equal(repeat.attempt?.duplicate, true, "the repeat is the EXISTING record");
assert.equal(repeat.attempt?.id, sent.attempt.id, "same row, not a new one");
assert.equal(stubHits.length, 0, "the repeat touched the endpoint zero further times");
const bobAttempts =
  await sql`SELECT count(*)::text AS n FROM buzzy_delivery_attempts WHERE user_id = ${bob} AND idempotency_key = 'c596-approved-1'`;
assert.equal(Number(bobAttempts[0].n), 1, "a single audit row per idempotency key");

// ── 4: concurrency — two simultaneous sends with the SAME key, at most ONE network call ──
const conKey = "c596-concurrent";
const conGate = await approvedAction(bob, stubUrl);
asked = [];
stubHits.length = 0;
const [r1, r2] = await Promise.all([
  runDelivery(sql, bob, {
    channel: "webhook",
    target: stubUrl,
    approvalRef: conGate.out,
    draftRef: conGate.draftRef,
    idempotencyKey: conKey,
    text: APPROVED_TEXT,
  }),
  runDelivery(sql, bob, {
    channel: "webhook",
    target: stubUrl,
    approvalRef: conGate.out,
    draftRef: conGate.draftRef,
    idempotencyKey: conKey,
    text: APPROVED_TEXT,
  }),
]);
const networkSends = stubHits.length;
assert.equal(
  networkSends,
  1,
  "two concurrent same-key sends must produce AT MOST one network send",
);
assert.equal(
  asked.filter((a) => a.method === "POST" && a.url.startsWith("http://127.0.0.1:")).length,
  1,
  "exactly one POST reached the stub",
);
// Whichever call reserved the key first is the one that may send; the other is
// refused before any network work and resolves to the SAME single attempt row.
assert.ok(
  r1.attempt?.id && r1.attempt.id === r2.attempt.id,
  "both calls resolved to the SAME attempt row",
);
assert.equal([r1.ok, r2.ok].some(Boolean), true, "at least one call reports the send");
const conRows =
  await sql`SELECT count(*)::text AS n, min(status) AS status FROM buzzy_delivery_attempts WHERE user_id = ${bob} AND idempotency_key = ${conKey}`;
assert.equal(Number(conRows[0].n), 1, "one reserved-then-finalized row per key");
assert.equal(String(conRows[0].status), "sent", "that single row ended as sent");

// The atomic reservation also refuses a caller who shows up while a send for
// the same key is still in flight: pre-reserve a row (a crashed/restarted or
// longer-running send), then a fresh call must NOT send.
const inflightKey = "c596-reserved-inflight";
await sql`INSERT INTO buzzy_delivery_attempts (id, user_id, channel, target, status, provider_response, attempts, idempotency_key)
  VALUES ('da_inflight', ${bob}, 'webhook', ${stubUrl}, 'reserved', '{"code":"reserved","reason":"send in progress"}'::jsonb, 0, ${inflightKey})`;
asked = [];
stubHits.length = 0;
const inflightCall = await runDelivery(sql, bob, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: conGate.out,
  draftRef: conGate.draftRef,
  idempotencyKey: inflightKey,
  text: APPROVED_TEXT,
});
assert.equal(inflightCall.ok, false);
assert.equal(inflightCall.code, "in_flight", "an already-reserved key is refused as in-flight");
assert.equal(stubHits.length, 0, "an in-flight key sends nothing");

// ── 4: flag-off — Slack + webhook delivery and connection tests make ZERO network calls ──
const mallory = "u_c596_mallory";
const carlos = "u_c596_carlos";
await person(mallory);
await person(carlos);

// A slack account whose secret is the stub (an active, approved account).
const slackMade = await connectedAccountsRoute(sql, mallory, "POST", "", {
  provider: "slack",
  label: "mallory slack",
  secret: stubUrl,
});
assert.equal(slackMade.status, 201);
assert.equal(
  (await connectedAccountsRoute(sql, mallory, "POST", `/${slackMade.body.account.id}/approve`, {}))
    .status,
  200,
);
const webhookMade = await connectedAccountsRoute(sql, carlos, "POST", "", {
  provider: "webhook",
  label: "carlos webhook",
  secret: TOKEN,
  config: { url: stubUrl },
});
assert.equal(webhookMade.status, 201);
assert.equal(
  (await connectedAccountsRoute(sql, carlos, "POST", `/${webhookMade.body.account.id}/approve`, {}))
    .status,
  200,
);

const slackGate = await approvedAction(mallory, "channel", { kind: "slack" });
const webhookGate = await approvedAction(carlos, stubUrl, { kind: "webhook" });

flags.allOff();
asked = [];
const slackOff = await runDelivery(sql, mallory, {
  channel: "slack",
  target: "channel",
  approvalRef: slackGate.out,
  draftRef: slackGate.draftRef,
  idempotencyKey: "c596-slack-off",
  text: APPROVED_TEXT,
});
assert.equal(slackOff.ok, false);
assert.equal(slackOff.code, "delivery_off");
assert.equal(slackOff.attempt?.status, "skipped");
const webhookOff = await runDelivery(sql, carlos, {
  channel: "webhook",
  target: stubUrl,
  approvalRef: webhookGate.out,
  draftRef: webhookGate.draftRef,
  idempotencyKey: "c596-webhook-off",
  text: APPROVED_TEXT,
});
assert.equal(webhookOff.code, "delivery_off");
const slackProbeOff = await testConnection(sql, mallory, slackMade.body.account.id);
assert.equal(slackProbeOff.body.code, "delivery_off");
assert.equal(slackProbeOff.body.network, false);
const webhookProbeOff = await testConnection(sql, carlos, webhookMade.body.account.id);
assert.equal(webhookProbeOff.body.code, "delivery_off");
assert.equal(webhookProbeOff.body.network, false);
assert.equal(
  asked.length,
  0,
  "with the flags unset, slack/webhook delivery AND probes make zero fetch calls",
);
flags.on();

// And they run only when the flag is set: the same slack account can be delivered to the stub.
stubHits.length = 0;
const slackOn = await runDelivery(sql, mallory, {
  channel: "slack",
  target: "channel",
  approvalRef: slackGate.out,
  draftRef: slackGate.draftRef,
  idempotencyKey: "c596-slack-on",
  subject: "S",
  text: APPROVED_TEXT,
});
assert.equal(slackOn.ok, true, JSON.stringify(slackOn));
assert.equal(slackOn.attempt?.status, "sent");
assert.equal(stubHits.length, 1, "a slack send reaches the stub when BZ_SLACK_DELIVERY=1");

// ── 6: SSRF — cleanDeliveryUrl and the connection test refuse private/loopback ──
// cleanDeliveryUrl with allowLocal OFF must refuse every private + loopback form,
// for both http AND https, and still accept a public https URL.
const BLOCKED = [
  "http://127.0.0.1/x",
  "https://127.0.0.1/x",
  "http://localhost/x",
  "https://localhost/x",
  "http://foo.localhost/x",
  "https://foo.localhost/x",
  "http://10.0.0.1/x",
  "https://10.0.0.7/x",
  "http://172.16.0.1/x",
  "https://172.31.255.254/x",
  "http://192.168.1.1/x",
  "https://192.168.0.5/x",
  "http://169.254.169.254/latest/meta-data",
  "https://169.254.169.254/x",
  "http://0.0.0.0/x",
  "https://0.0.0.0/x",
  "http://[::1]/x",
  "https://[::1]/x",
  "http://2130706433/x", // decimal 127.0.0.1
  "http://127.1/x", // inet_aton shorthand -> 127.0.0.1
];
for (const bad of BLOCKED) {
  assert.equal(cleanDeliveryUrl(bad, false), null, `allowLocal=off must refuse ${bad}`);
}
assert.ok(cleanDeliveryUrl("https://hooks.example.com/x", false), "a public https URL is accepted");
assert.equal(
  cleanDeliveryUrl("http://hooks.example.com/x", false),
  null,
  "public http is never allowed",
);

// The connection test applies the same guard: point an account's URL at a
// private host, allowLocal off, and it is refused with no network.
const webhookPrivate = await connectedAccountsRoute(sql, bob, "POST", "", {
  provider: "webhook",
  label: "private url",
  secret: TOKEN,
  config: { url: "https://hooks.example.com/ok" },
});
assert.equal(webhookPrivate.status, 201);
await connectedAccountsRoute(sql, bob, "POST", `/${webhookPrivate.body.account.id}/approve`, {});
await sql`UPDATE buzzy_connected_accounts SET config = ${JSON.stringify({ url: "http://10.0.0.5/private" })}::jsonb WHERE id = ${webhookPrivate.body.account.id}`;
const oldAllow = process.env.BZ_DELIVERY_ALLOW_LOCAL;
process.env.BZ_DELIVERY_ALLOW_LOCAL = "0"; // no local delivery override
asked = [];
const privateProbe = await testConnection(sql, bob, webhookPrivate.body.account.id);
assert.equal(privateProbe.status, 200);
assert.equal(privateProbe.body.code, "bad_url");
assert.equal(privateProbe.body.network, false);
assert.equal(asked.length, 0, "an internal destination is never probed");
process.env.BZ_DELIVERY_ALLOW_LOCAL = oldAllow;

// ── 7a: publish is an honest not_supported stub, zero network ─────────────
const dave = "u_c596_dave";
await person(dave);
const pubGate = await approvedAction(dave, "the-world", { kind: "publish" });
asked = [];
const published = await runDelivery(sql, dave, {
  channel: "publish",
  target: "the-world",
  approvalRef: pubGate.out,
  draftRef: pubGate.draftRef,
  idempotencyKey: "c596-publish-1",
  text: APPROVED_TEXT,
});
assert.equal(published.ok, false);
assert.equal(published.code, "not_supported");
assert.equal(published.attempt?.status, "not_supported");
assert.equal(asked.length, 0, "not_supported touches the network zero times");

// ── 7b: email with delivery off is skipped, zero network ─────────────────
const erin = "u_c596_erin";
await person(erin);
const mailGate = await approvedAction(erin, "erin@example.test", { kind: "email" });
asked = [];
const mail = await runDelivery(sql, erin, {
  channel: "email",
  target: "erin@example.test",
  approvalRef: mailGate.out,
  draftRef: mailGate.draftRef,
  idempotencyKey: "c596-mail-1",
  text: APPROVED_TEXT,
});
assert.equal(mail.ok, false);
assert.equal(mail.code, "delivery_off");
assert.equal(mail.attempt?.status, "skipped");
assert.equal(asked.length, 0, "email delivery off touches the network zero times");

// ── 7c: rule (e) — unreachable from chat ─────────────────────────────────
const serverSrc = readFileSync("src/lib/buzzy/server.ts", "utf8");
assert.equal(
  /deliveryChannels/.test(serverSrc),
  false,
  "server.ts must not import the delivery executor",
);
const registrySrc = readFileSync("src/lib/buzzy/toolRegistry.ts", "utf8");
assert.equal(
  /runDelivery|deliveryChannels|connected_accounts|connectedAccounts/.test(registrySrc),
  false,
  "no chat tool offers delivery",
);
const policyNames = [...registrySrc.matchAll(/name:\s*"([a-z_]+)"/g)].map((m) => m[1]);
assert.equal(
  policyNames.some((n) => /deliver|send_mail|publish/.test(n)),
  false,
  "no delivery-shaped tool policy",
);

// The attempt history route reads back what was written.
const history = await listAttempts(sql, bob);
assert.ok(history.length >= 4, `expected the refusals + the sent row, got ${history.length}`);
assert.ok(
  history.every((h) => h.status),
  "every attempt row carries a status",
);

// ── email branch: mailGate allowlist/cap + single-use approval consumption ──
// Scoped BZ_MAIL_DELIVERY=1 with NO mail transport configured: mailGate refusals
// stop before the transport and a winning email consumes the approval before
// deliverOutboundMail can report transport_not_configured — zero real sends.
{
  const carol = "u_c596_carol";
  await person(carol);
  await sql.query(
    "INSERT INTO bz_entitlements (user_id, plan) VALUES ($1, 'pro') ON CONFLICT (user_id) DO UPDATE SET plan = 'pro'",
    [carol],
  );
  process.env.BZ_MAIL_DELIVERY = "1";
  const savedMailEnv = { RESEND_API_KEY: process.env.RESEND_API_KEY, SMTP_URL: process.env.SMTP_URL, SMTP_HOST: process.env.SMTP_HOST };
  delete process.env.RESEND_API_KEY; delete process.env.SMTP_URL; delete process.env.SMTP_HOST;
  try {
    const askedBefore = asked.length;
    const stranger = "not-in-contacts@example.test";
    const strangerApproval = await approvedAction(carol, stranger, { kind: "email" });
    const refusedGate = await runDelivery(sql, carol, {
      channel: "email",
      target: stranger,
      draftRef: strangerApproval.draftRef,
      approvalRef: strangerApproval.out,
      text: APPROVED_TEXT,
      idempotencyKey: "mail-gate-stranger-1",
    });
    assert.equal(refusedGate.ok, false, "unlisted email recipient is refused");
    assert.equal(refusedGate.code, "not_on_allowlist", `mailGate code surfaced, got ${refusedGate.code}`);
    const stillApproved = await sql.query(
      "SELECT status FROM buzzy_outbound_actions WHERE id = $1",
      [strangerApproval.out],
    );
    assert.equal(stillApproved[0].status, "approved", "mailGate refusal does NOT spend the approval");
    assert.equal(asked.length, askedBefore, "mailGate refusal touches the network zero times");

    // Allowlisted self-recipient: mailGate passes, email must CONSUME the approval
    // before the transport. With no provider env configured the transport refuses
    // offline with transport_not_configured, and the row is now status='sent'.
    const selfEmail = `${carol}@example.test`;
    const selfApproval = await approvedAction(carol, selfEmail, { kind: "email" });
    const firstSend = await runDelivery(sql, carol, {
      channel: "email",
      target: selfEmail,
      draftRef: selfApproval.draftRef,
      approvalRef: selfApproval.out,
      text: APPROVED_TEXT,
      idempotencyKey: "mail-self-first-1",
    });
    assert.equal(firstSend.code, "transport_not_configured", `transport reached once after gate+consume, got ${firstSend.code}`);
    const spentRow = await sql.query(
      "SELECT status FROM buzzy_outbound_actions WHERE id = $1",
      [selfApproval.out],
    );
    assert.equal(spentRow[0].status, "sent", "email consumed the approval before sending");
    const secondSend = await runDelivery(sql, carol, {
      channel: "email",
      target: selfEmail,
      draftRef: selfApproval.draftRef,
      approvalRef: selfApproval.out,
      text: APPROVED_TEXT,
      idempotencyKey: "mail-self-second-2",
    });
    assert.equal(secondSend.ok, false, "second call with a NEW idempotency key cannot reuse the email approval");
    assert.equal(asked.length, askedBefore, "email gate+consume path touched the network zero times");
  } finally {
    delete process.env.BZ_MAIL_DELIVERY;
    for (const [k, v] of Object.entries(savedMailEnv)) { if (v !== undefined) process.env[k] = v; }
  }
}

stub.close();
console.log(
  "PASS test-delivery-channels-core: gate, masking, seal, atomic idempotency, flags, single-use approval, SSRF, concurrency, honesty stubs, chat-unreachable",
);
