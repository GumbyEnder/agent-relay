/** BZ027: revoked devices must fail on their next request, even with a warm cookie cache. */
import assert from "node:assert/strict";
import { betterAuth } from "better-auth";

// Import the app only after excluding deployment databases and outbound mail.
delete process.env.DATABASE_URL;
for (const key of Object.keys(process.env)) {
  if (/^(SMTP_|RESEND_|BETTER_AUTH_|GROK_AUTH_|GITHUB_|GOOGLE_)/.test(key)) delete process.env[key];
}
process.env.VITE_AUTH_ENABLED = "true";
process.env.NODE_ENV = "development";
process.env.AGENT_RELAY_DEV_MAIL = "0";
const { auth } = await import("../src/lib/auth/server");
const { getPglite } = await import("../src/lib/db");

const origin = "http://127.0.0.1:8090";
// Model cookies issued by the old deployment, using the same DB and signing
// secret. Disabling cache must also invalidate those already in people's browsers.
const legacyAuth = betterAuth({
  ...auth.options,
  session: { ...auth.options.session, cookieCache: { enabled: true, maxAge: 300 } },
});
const ctx = await auth.$context;

class Device {
  readonly cookies = new Map<string, string>();
  get cookie() { return [...this.cookies].map(([key, value]) => `${key}=${value}`).join("; "); }
  async call(path: string, body?: unknown, handler = auth.handler) {
    const response = await handler(new Request(`${origin}/api/auth${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { origin, cookie: this.cookie, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }));
    for (const cookie of response.headers.getSetCookie()) {
      const pair = cookie.split(";")[0];
      const i = pair.indexOf("=");
      if (/max-age=0(?:;|$)/i.test(cookie)) this.cookies.delete(pair.slice(0, i));
      else this.cookies.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return { status: response.status, data: await response.json() };
  }
}

try {
  for (const path of ["/change-password", "/email-first/set-password"]) {
    const email = `${path === "/change-password" ? "change" : "reset"}@bz027.example.com`;
    const user = await ctx.internalAdapter.createUser({ name: "BZ027", email, emailVerified: true });
    await ctx.internalAdapter.linkAccount({
      userId: user.id, providerId: "credential", accountId: user.id,
      password: await ctx.password.hash("old-honeycomb-42"),
    });
    const current = new Device();
    const other = new Device();
    const unrelated = new Device();
    // A different account must remain signed in after this account's change.
    const unrelatedUser = await ctx.internalAdapter.createUser({
      name: "Other", email: `other-${email}`, emailVerified: true,
    });
    await ctx.internalAdapter.linkAccount({
      userId: unrelatedUser.id, providerId: "credential", accountId: unrelatedUser.id,
      password: await ctx.password.hash("other-honeycomb-42"),
    });
    for (const device of [current, other]) {
      assert.equal((await device.call("/sign-in/email", {
        email, password: "old-honeycomb-42",
      }, legacyAuth.handler)).status, 200);
      assert.ok(device.cookies.has("agent-relay.session_data"), "real legacy cache cookie retained");
    }
    assert.equal((await unrelated.call("/sign-in/email", {
      email: unrelatedUser.email, password: "other-honeycomb-42",
    }, legacyAuth.handler)).status, 200);
    // A warm cache must resolve before revocation, so a broken sign-in cannot
    // give the test a false pass. Preserve it unchanged for the revocation probe.
    const legacyCookies = other.cookie;
    assert.equal((await legacyAuth.api.getSession({ headers: new Headers({ cookie: legacyCookies }) }))?.user.id, user.id);
    const changed = await current.call(path, path === "/change-password"
      ? { currentPassword: "old-honeycomb-42", newPassword: "new-honeycomb-77", revokeOtherSessions: true }
      : { newPassword: "new-honeycomb-77" });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    const sessions = await ctx.internalAdapter.listSessions(user.id);
    assert.equal(sessions.length, 1, "only the current device remains in the DB");
    // Server-function and Nitro callers use this API without disableCookieCache.
    assert.equal(await auth.api.getSession({ headers: new Headers({ cookie: legacyCookies }) }), null,
      `${path}: revoked device's legacy cache must not authenticate server requests`);
    assert.equal((await other.call("/get-session")).data, null,
      `${path}: revoked device must be signed out immediately with its complete cookie jar`);
    assert.ok(!other.cookies.has("agent-relay.session_data"), "old cache cookie cleared");
    assert.equal((await other.call("/email-first/status")).status, 401, "protected route rejects revoked device");
    assert.equal((await current.call("/get-session")).data?.user.id, user.id, "current device stays signed in");
    assert.equal((await unrelated.call("/get-session")).data?.user.id, unrelatedUser.id, "other account stays signed in");
    const fresh = new Device();
    assert.equal((await fresh.call("/sign-in/email", { email, password: "old-honeycomb-42" })).status, 401);
    assert.equal((await fresh.call("/sign-in/email", { email, password: "new-honeycomb-77" })).status, 200);
    assert.ok(!fresh.cookies.has("agent-relay.session_data"), "new sign-ins do not mint a stale auth cache");
    assert.equal((await fresh.call("/get-session")).data?.user.id, user.id);
    console.log(`PASS ${path}: warm legacy cookies revoked immediately; current/other account retained; new password works`);
  }
} finally {
  await (await getPglite()).close();
}
