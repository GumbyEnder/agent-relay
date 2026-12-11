/** BZ048: the 3D painter must check its entire repaint count before spending anything. */
import assert from "node:assert/strict";
import { H3 } from "h3";

delete process.env.DATABASE_URL;
process.env.BZ_DEFAULT_PLAN = "starter";
process.env.VITE_AUTH_ENABLED = "true";
process.env.BZ_CHAT_KEY = "bz048-local-test-only";
process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:59999/v1";

// An allowance check never calls a provider, even when it succeeds.
const originalFetch = globalThis.fetch;
let providerCalls = 0;
globalThis.fetch = (async () => {
  providerCalls++;
  throw new Error("BZ048 allowance checks must not make external requests");
}) as typeof fetch;

const { getSql, getPglite } = await import("../src/lib/db");
try {
  const handler = (await import("../src/lib/buzzy/art.nitro")).default;
  const { unitsInWindow } = await import("../src/lib/buzzy/entitlements");
  const sql = await getSql();
  const userId = "bz048-repaint-user";
  const token = "bz048-local-session";
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    VALUES (${userId}, 'BZ048 test', 'bz048@example.test', true, now(), now())`;
  await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
    VALUES ('bz048-session', ${token}, ${userId}, now() + interval '1 day', now(), now())`;
  const app = new H3().all("/**", handler);
  const check = async (units: unknown, signedIn = true) => {
    const response = await app.fetch(new Request("http://bz048.test/api/buzzy/art", {
      method: "POST",
      headers: { "content-type": "application/json", ...(signedIn ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify({ action: "repaint3d_check", units }),
    }));
    return { status: response.status, body: await response.json() };
  };

  await sql`INSERT INTO bz_usage (user_id, scope, units, status) VALUES (${userId}, 'image', 40, 'ok')`;
  const tooMany = await check(21);
  assert.equal(tooMany.status, 429, JSON.stringify(tooMany));
  assert.equal(tooMany.body.code, "quota_exhausted");
  assert.equal(tooMany.body.used, 40);
  assert.equal(tooMany.body.limit, 60);
  assert.match(tooMany.body.error, /20 left/);
  console.log("PASS 21 repaints with only 20 remaining are refused before spending");

  const exactRemaining = await check(20);
  assert.equal(exactRemaining.status, 200);
  assert.equal(exactRemaining.body.units, 20);
  assert.equal(await unitsInWindow(userId, "image"), 40);
  console.log("PASS checking the exact remaining allowance succeeds without charging it");

  await sql`DELETE FROM bz_usage WHERE user_id = ${userId}`;
  for (const units of [1, 20, 21, 60]) {
    const result = await check(units);
    assert.equal(result.status, 200, JSON.stringify(result));
    assert.equal(result.body.units, units, "the full count must survive the check unchanged");
    assert.equal(result.body.used, 0);
  }
  for (const units of [61, 400, Number.MAX_SAFE_INTEGER]) {
    const result = await check(units);
    assert.equal(result.status, 429, JSON.stringify(result));
    assert.equal(result.body.code, "quota_exhausted");
  }
  console.log("PASS counts above 20 stay exact; counts beyond the plan are refused");

  for (const units of [undefined, null, 0, -1, 1.5, "21", true, [], {}, Number.MAX_SAFE_INTEGER + 1, Infinity]) {
    const result = await check(units);
    assert.equal(result.status, 400, `invalid units ${JSON.stringify(units)}: ${JSON.stringify(result)}`);
    assert.equal(result.body.code, "bad_request");
  }
  assert.equal((await check(21, false)).status, 401);
  await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${userId}, 'lockdown')`;
  const locked = await check(21);
  assert.equal(locked.status, 403);
  assert.equal(locked.body.code, "lockdown");
  const [usage] = await sql`SELECT COUNT(*) AS count FROM bz_usage WHERE user_id = ${userId}`;
  assert.equal(Number(usage.count), 0, "neither accepted nor refused checks write usage");
  assert.equal(providerCalls, 0, "no provider call is made by any check");
  console.log("PASS invalid counts are rejected; sign-in, Lockdown and no-spend guarantees hold");
} finally {
  globalThis.fetch = originalFetch;
  await (await getPglite()).close();
}
