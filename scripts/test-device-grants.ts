/** Drive the device routes, auth, and token verifier against the app's PGlite schema. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
process.env.BETTER_AUTH_URL = "http://127.0.0.1:8090";
process.env.BETTER_AUTH_SECRET = "device-grant-test-secret-with-no-production-access";
delete process.env.SMTP_HOST;
delete process.env.SMTP_URL;
delete process.env.RESEND_API_KEY;
process.env.AGENT_RELAY_DEV_MAIL = "1";
const inbox = mkdtempSync(join(tmpdir(), "beezilla-device-test-"));
process.env.AGENT_RELAY_MAIL_LOG_DIR = inbox;
process.on("exit", () => rmSync(inbox, { recursive: true, force: true }));
process.env.BZ_INFERENCE_SIGNING_KEY = "device-grant-test-signing-key-with-no-production-access";
process.env.BZ_INFERENCE_BASE_URL = "https://gateway.example.test/api/inference";
process.env.BZ_SEARCH_GATEWAY_URL = "https://gateway.example.test/api/search/";
process.env.BZ_MUSIC_GATEWAY_URL = "https://gateway.example.test/api/inference/";

const { handleAuthRequest } = await import("../src/lib/auth/server");
const { latestDevMailFor } = await import("../src/lib/mailer");
const { getPglite, getSql } = await import("../src/lib/db");
const { verifyInferenceToken } = await import("../src/lib/buzzy/public");
const { default: pages } = await import("../src/lib/buzzy/pages.nitro");
const { default: hostRouter } = await import("../src/lib/host-router.nitro");
const { decideSurface, isConsumerPath } = await import("../src/lib/product-surface");
const { default: device } = await import("../src/lib/device-grants.nitro");
const { default: inference } = await import("../src/lib/inference-token.nitro");
const { default: music } = await import("../src/lib/music-token.nitro");
const { default: search } = await import("../src/lib/search-token.nitro");

const origin = process.env.BETTER_AUTH_URL;
const app = new H3();
app.use(hostRouter);
app.all("/api/device/**", device);
app.post("/api/inference-token", inference);
app.post("/api/search-token", search);
app.post("/api/music-token", music);
app.all("/buzzy/**", pages);
const sql = await getSql();

async function signIn(email: string) {
  const sent = await handleAuthRequest(new Request(origin + "/api/auth/sign-in/magic-link", {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ email, callbackURL: "/buzzy/device" }),
  }));
  assert.equal(sent.status, 200);
  const link = latestDevMailFor(email)?.actionUrl;
  assert.ok(link);
  const result = await handleAuthRequest(new Request(link));
  const cookie = result.headers.getSetCookie().map((value) => value.split(";")[0])
    .find((value) => /session_token=./.test(value));
  assert.ok(cookie);
  return cookie;
}

async function ask(path: string, body?: object, headers: Record<string, string> = {}, method = body ? "POST" : "GET") {
  const res = await app.fetch(new Request(origin + path, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body && JSON.stringify(body),
  }));
  assert.equal(res.headers.get("cache-control"), "no-store");
  return { status: res.status, data: await res.json() };
}
const call = (path: string, body?: object, headers?: Record<string, string>) =>
  ask("/api/device/" + path, body, headers);

const metadata = { client_name: "  Home server  ", client_host: "home.local ", client_version: "0.3.7" };
const issue = (ip = "198.51.100.2", headers?: Record<string, string>) =>
  call("code", metadata, { "x-forwarded-for": "192.0.2.9, " + ip, ...headers });
const approving = (user_code: string, headers: Record<string, string>, approve = true) =>
  call("approve", { user_code, approve }, headers);
const poll = (device_code: string) => call("token", { device_code });
const lookup = (code: string, headers?: Record<string, string>) => call("lookup?user_code=" + code, undefined, headers);
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

const email = "device-owner@example.test";
const owner = { cookie: await signIn(email), origin };
const other = { cookie: await signIn("device-other@example.test"), origin };
const [account] = await sql<{ id: string; name: string; email: string }>`
  SELECT id, name, email FROM "user" WHERE email = ${email}
`;

const code = await issue();
assert.equal(code.status, 200);
const { user_code, device_code } = code.data;
assert.match(user_code, /^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/);
assert.match(device_code, /^[A-Za-z0-9_-]{43}$/);
assert.equal(Buffer.from(device_code, "base64url").length, 32);
assert.equal(code.data.verification_uri, origin + "/buzzy/device");
assert.equal(code.data.verification_uri_complete, origin + "/buzzy/device?code=" + user_code);
assert.equal(code.data.expires_in, 600);
assert.equal(code.data.interval, 5);
const approvalPage = await app.fetch(new Request(code.data.verification_uri_complete, { headers: owner }));
assert.equal(approvalPage.status, 200);
assert.equal(approvalPage.headers.get("x-frame-options"), "DENY");
assert.equal(approvalPage.headers.get("content-security-policy"), "frame-ancestors 'none'");
assert.match(await approvalPage.text(), /<input id="device-confirm" type="checkbox"/);
const head = await app.fetch(new Request(code.data.verification_uri, { method: "HEAD" }));
assert.equal(head.status, 200);
assert.equal(head.headers.get("x-frame-options"), "DENY");
assert.equal(head.headers.get("content-security-policy"), "frame-ancestors 'none'");
const download = await app.fetch(new Request(origin + "/buzzy/download", { method: "HEAD" }));
assert.equal(download.status, 200);
assert.equal(download.headers.get("x-frame-options"), null);
assert.equal(download.headers.get("content-security-policy"), null);
// Stand in for Nitro's static asset handler after the real host middleware.
const assets = new H3().use(hostRouter).get("/**", () => "static asset");
for (const path of ["/buzzy/device.html", "/buzzy/%64evice.html"]) {
  const alias = await assets.fetch(new Request(origin + path));
  assert.equal(alias.status, 200);
  assert.equal(alias.headers.get("x-frame-options"), "DENY");
  assert.equal(alias.headers.get("content-security-policy"), "frame-ancestors 'none'");
}
console.log("  ok   approval page denies framing on GET, HEAD, and static aliases, with Download headers unchanged");
// The uri follows the request when it has one and falls back to the canonical
// consumer origin (product-hosts' DEFAULT_CONSUMER_ORIGIN) when it does not.
// #689 moved that fallback from beezilla.net to app.beezilla.net, so the
// desktop/file case now says the new origin; the https case on beezilla.net
// keeps the honest request host — beezilla.net remains a consumer host that
// can mint, and this pin keeps proving it.
assert.equal((await issue("198.51.100.7", {
  "x-forwarded-proto": "https", "x-forwarded-host": "beezilla.net",
})).data.verification_uri, "https://beezilla.net/buzzy/device");
assert.equal((await issue("198.51.100.7", {
  "x-forwarded-proto": "file", "x-forwarded-host": "beezilla.net",
})).data.verification_uri, "https://app.beezilla.net/buzzy/device");
assert.equal((await call("code", { ...metadata, client_host: "a\u0000b" })).status, 400);
assert.equal((await call("code", { ...metadata, client_name: "x".repeat(81) })).status, 400);
assert.equal((await call("grants")).status, 401);
assert.equal((await lookup(user_code)).status, 401);
assert.equal((await approving(user_code, { origin })).status, 401);
const details = await lookup(user_code.toLowerCase().replace("-", ""), owner);
assert.equal(details.status, 200);
assert.equal(details.data.client_name, "Home server");
assert.equal(details.data.client_host, "home.local");
assert.equal(details.data.client_ip, "198.51.100.2");
assert.equal(details.data.client_version, "0.3.7");
assert.equal(Date.parse(details.data.expires_at) - Date.parse(details.data.created_at), 600_000);
assert.equal(Object.keys(details.data).length, 6);
console.log("  ok   code shape, validation, proxy origin and IP, session-gated lookup");

assert.deepEqual(await poll(device_code), { status: 400, data: { error: "authorization_pending" } });
assert.deepEqual(await poll(device_code), { status: 400, data: { error: "slow_down" } });
await sql`UPDATE device_grants SET last_poll_at = now() - interval '6 seconds' WHERE user_code = ${user_code}`;
assert.deepEqual(await poll(device_code), { status: 400, data: { error: "slow_down" } });
assert.equal((await sql<{ poll_interval_seconds: number }>`
  SELECT poll_interval_seconds FROM device_grants WHERE user_code = ${user_code}
`)[0].poll_interval_seconds, 15);
assert.equal((await approving(user_code, { ...owner, origin: "https://foreign.example.test" })).status, 403);
assert.equal((await approving(user_code, { cookie: owner.cookie })).status, 403);
assert.equal((await approving(user_code, owner)).status, 200);
assert.equal((await approving(user_code, other)).status, 404);
assert.equal((await lookup(user_code, owner)).status, 404);
await sql`UPDATE device_grants SET last_poll_at = now() - interval '16 seconds' WHERE user_code = ${user_code}`;
const results = await Promise.all([poll(device_code), poll(device_code)]);
const redeemed = results.find((r) => r.status === 200);
assert.ok(redeemed);
assert.deepEqual(results.find((r) => r !== redeemed), { status: 400, data: { error: "expired_token" } });
const { credential, grant_id } = redeemed.data;
assert.match(credential, /^bzd_[A-Za-z0-9_-]{43}$/);
assert.deepEqual(redeemed.data.account, { name: account.name, email });
const stored = (await sql`SELECT * FROM device_grants WHERE id = ${grant_id}`)[0];
assert.equal(stored.device_code_hash, sha256(device_code));
assert.equal(stored.credential_hash, sha256(credential));
assert.equal(stored.user_id, account.id);
assert.ok(!JSON.stringify(stored).includes(device_code));
assert.ok(!JSON.stringify(stored).includes(credential));
assert.deepEqual((await call("grants", undefined, other)).data, { grants: [] });
const listed = (await call("grants", undefined, owner)).data.grants;
assert.equal(listed.length, 1);
assert.deepEqual(Object.keys(listed[0]).sort(), ["client_host", "client_name", "created_at", "credential_last_used_at", "id", "status"]);
assert.equal(listed[0].id, grant_id);
assert.equal(listed[0].status, "redeemed");
assert.equal(listed[0].credential_last_used_at, null);
console.log("  ok   pending, backoff, same-origin approval, ownership, and concurrent one-time redemption with hashed storage");

const requested = ["inference", "search", "music"] as const;
const mint = () => call("mint", { scopes: requested }, { authorization: "Bearer " + credential });
const minted = await mint();
assert.equal(minted.status, 200);
assert.deepEqual(minted.data.account, redeemed.data.account);
assert.equal((await ask("/api/inference-token", {})).status, 401);
for (const scope of requested) {
  const legacy = await ask("/api/" + scope + "-token", {}, owner);
  assert.equal(legacy.status, 200);
  const { token, expiresAt, ...payload } = minted.data[scope];
  const { token: legacyToken, expiresAt: legacyExpiry, ...legacyPayload } = legacy.data;
  assert.deepEqual(payload, legacyPayload);
  assert.equal(payload.expiresInSeconds, 900);
  assert.ok(Number.isFinite(Date.parse(legacyExpiry)));
  const verified = verifyInferenceToken(token, { scope });
  const legacyVerified = verifyInferenceToken(legacyToken, { scope });
  assert.ok(verified.ok && legacyVerified.ok);
  assert.equal(verified.claims?.sub, account.id);
  assert.deepEqual(verified.claims?.scopes, legacyVerified.claims?.scopes);
  assert.equal(expiresAt, new Date(verified.claims!.exp * 1000).toISOString());
}
const lastUsed = async () => (await call("grants", undefined, owner)).data.grants[0].credential_last_used_at;
const initialUse = await lastUsed();
assert.ok(initialUse);
assert.equal((await mint()).status, 200);
assert.equal(await lastUsed(), initialUse);
await sql`UPDATE device_grants SET credential_last_used_at = now() - interval '61 seconds' WHERE id = ${grant_id}`;
assert.equal((await mint()).status, 200);
assert.ok(Date.parse(await lastUsed()) >= Date.parse(initialUse));
delete process.env.BZ_MUSIC_GATEWAY_URL;
const partial = await mint();
assert.equal(partial.data.inference.ok, true);
assert.equal(partial.data.search.ok, true);
assert.deepEqual(partial.data.music, { ok: false, notDeployed: true });
delete process.env.BZ_INFERENCE_SIGNING_KEY;
const unavailable = await mint();
for (const scope of requested) assert.deepEqual(unavailable.data[scope], { ok: false, notDeployed: true });
assert.equal((await call("revoke", { id: grant_id }, { ...owner, origin: "https://foreign.example.test" })).status, 403);
assert.equal((await call("revoke", { id: grant_id }, { cookie: owner.cookie })).status, 403);
assert.equal((await call("revoke", { id: grant_id }, other)).status, 404);
assert.equal((await call("revoke", { id: grant_id }, owner)).status, 200);
assert.deepEqual(await mint(), { status: 401, data: { ok: false, code: "device_revoked" } });
assert.deepEqual(await call("mint", { scopes: requested }, { authorization: "Bearer bzd_" + "A".repeat(43) }),
  { status: 401, data: { ok: false, code: "device_revoked" } });
assert.deepEqual((await call("grants", undefined, owner)).data, { grants: [] });
console.log("  ok   no-store token responses, gateway verification, per-scope failures, last-used throttle, owner-only revocation");

const disconnectCode = await issue("198.51.100.9");
assert.equal(disconnectCode.status, 200);
assert.equal((await approving(disconnectCode.data.user_code, owner)).status, 200);
const disconnectGrant = await poll(disconnectCode.data.device_code);
assert.equal(disconnectGrant.status, 200);
const disconnectHeaders = { authorization: "Bearer " + disconnectGrant.data.credential };
const disconnect = (headers: Record<string, string>) => ask("/api/device/disconnect", undefined, headers, "POST");
const revoked = { status: 401, data: { ok: false, code: "device_revoked" } };
assert.deepEqual(await disconnect({ cookie: owner.cookie }), revoked);
assert.deepEqual(await disconnect({ authorization: "Bearer bzd_" + "A".repeat(43) }), revoked);
assert.deepEqual(await disconnect(disconnectHeaders), { status: 200, data: { ok: true } });
assert.deepEqual(await call("mint", { scopes: requested }, disconnectHeaders), revoked);
assert.deepEqual(await disconnect(disconnectHeaders), revoked);
const [disconnected] = await sql`
  SELECT status, revoked_at, credential_hash FROM device_grants WHERE id = ${disconnectGrant.data.grant_id}
`;
assert.equal(disconnected.status, "revoked");
assert.ok(disconnected.revoked_at);
assert.equal(disconnected.credential_hash, null);
console.log("  ok   bearer-only disconnect clears the credential, rejects repeat disconnects, and prevents minting");

const withdrawal = await issue("198.51.100.10");
assert.equal(withdrawal.status, 200);
assert.equal((await approving(withdrawal.data.user_code, owner)).status, 200);
const waiting = (await call("grants", undefined, owner)).data.grants;
assert.equal(waiting.length, 1);
assert.equal(waiting[0].status, "approved");
assert.equal(waiting[0].credential_last_used_at, null);
assert.deepEqual((await call("grants", undefined, other)).data, { grants: [] });
assert.equal((await call("revoke", { id: waiting[0].id }, other)).status, 404);
assert.equal((await call("revoke", { id: waiting[0].id }, owner)).status, 200);
assert.deepEqual(await poll(withdrawal.data.device_code), { status: 400, data: { error: "expired_token" } });
assert.deepEqual((await call("grants", undefined, owner)).data, { grants: [] });
console.log("  ok   the owner can list and withdraw an approved grant before the server redeems it");

const expired = (await issue()).data;
await sql`UPDATE device_grants SET expires_at = now() - interval '1 second' WHERE user_code = ${expired.user_code}`;
assert.equal((await lookup(expired.user_code, owner)).status, 404);
assert.equal((await approving(expired.user_code, owner)).status, 404);
assert.deepEqual(await poll(expired.device_code), { status: 400, data: { error: "expired_token" } });
assert.equal((await sql`SELECT status FROM device_grants WHERE user_code = ${expired.user_code}`)[0].status, "expired");
const approvedAndExpired = (await issue()).data;
assert.equal((await approving(approvedAndExpired.user_code, owner)).status, 200);
await sql`UPDATE device_grants SET expires_at = now() - interval '1 second' WHERE user_code = ${approvedAndExpired.user_code}`;
assert.deepEqual(await poll(approvedAndExpired.device_code), { status: 400, data: { error: "expired_token" } });
const denied = (await issue()).data;
assert.equal((await approving(denied.user_code, owner, false)).status, 200);
assert.deepEqual(await poll(denied.device_code), { status: 400, data: { error: "access_denied" } });
console.log("  ok   denial and lazy expiry before and after approval");

const ip = "203.0.113.1";
const pending = await Promise.all([issue(ip), issue(ip), issue(ip), issue(ip)]);
assert.equal(pending.filter((r) => r.status === 200).length, 3);
assert.deepEqual(pending.find((r) => r.status === 429), { status: 429, data: { error: "slow_down" } });
await sql`UPDATE device_grants SET expires_at = now() - interval '1 second' WHERE client_ip = ${ip}`;
for (let i = 3; i < 10; i++) {
  const next = await issue(ip);
  assert.equal(next.status, 200);
  assert.equal((await approving(next.data.user_code, owner, false)).status, 200);
}
assert.deepEqual(await issue(ip), { status: 429, data: { error: "slow_down" } });
await sql`UPDATE device_grants SET created_at = now() - interval '61 minutes' WHERE client_ip = ${ip}`;
assert.equal((await issue(ip)).status, 200);
assert.equal((await issue("203.0.113.2")).status, 200);
console.log("  ok   concurrent pending cap, hourly IP cap, expiry frees pending slots");

assert.ok(isConsumerPath("/api/device/mint"));
assert.equal(decideSurface({
  surface: "buzzy", host: "beezilla.net", pathname: "/api/device/mint", method: "POST", search: "",
  moveEnabled: true, consumerOrigin: "https://beezilla.net", isConsumerHost: true,
}).kind, "allow");
const pg = await getPglite();
await pg.exec(readFileSync(new URL("../migrations/rollback/0092_device_grants.down.sql", import.meta.url), "utf8"));
assert.equal((await sql`SELECT to_regclass('device_grants')::text AS table_name`)[0].table_name, null);
await pg.close();
console.log("  ok   consumer routing and migration rollback");
console.log("device grants: ok");
