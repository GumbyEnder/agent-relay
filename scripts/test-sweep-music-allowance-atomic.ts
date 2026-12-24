/** BZ021: in-flight music must occupy its seconds before another request starts. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// No deployment database, managed gateway or paid provider may be used by this test.
delete process.env.DATABASE_URL;
delete process.env.BZ_MUSIC_VIA_GATEWAY;
process.env.BZ_DEFAULT_PLAN = "starter";
process.env.BZ_ELEVEN_KEY = "bz021-local-test";

const originalFetch = globalThis.fetch;
let providerCalls = 0;
let release = () => {};
let providerWait = Promise.resolve();
let providerResult: number | "empty" | "network" = 200;
globalThis.fetch = (async (input, init) => {
  assert.equal(String(input), "https://api.elevenlabs.io/v1/music");
  assert.equal(new Headers(init?.headers).get("xi-api-key"), "bz021-local-test");
  providerCalls++;
  await providerWait;
  if (providerResult === "network") throw new Error("BZ021 simulated network failure");
  return new Response(providerResult === "empty" ? "" : "BZ021 mock audio bytes", {
    status: typeof providerResult === "number" ? providerResult : 200,
    headers: { "content-type": "audio/mpeg" },
  });
}) as typeof fetch;

const { getSql, getPglite } = await import("../src/lib/db");
const { gatedMusic, makeSong } = await import("../src/lib/buzzy/music");
const { withTurnSignal } = await import("../src/lib/buzzy/turnCancellation");
const { reserveMusic, recordUsage, unitsInWindow, setPlan, PLANS } = await import("../src/lib/buzzy/entitlements");
const sql = await getSql();

try {
  const userId = "bz021-last-track";
  const seconds = 20;
  const limit = PLANS.starter.musicSecondsPerDay;
  await recordUsage({ userId, scope: "music", units: limit - seconds, ms: 0, status: "ok" });
  providerWait = new Promise<void>((resolve) => { release = resolve; });
  let completed = 0;
  const pending = Array.from({ length: 16 }, () =>
    gatedMusic(userId, "A short instrumental", seconds * 1000).then((r) => { completed++; return r; }));
  try {
    const deadline = Date.now() + 10000;
    while (completed + providerCalls < pending.length && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const used = await unitsInWindow(userId, "music");
    console.log(JSON.stringify({ requests: pending.length, secondsLeft: seconds, providerCalls, completed, used, limit }));
    assert.equal(providerCalls, 1, "only one concurrent request may reach the provider with 20 seconds left");
    assert.equal(completed, 15, "excess requests must be refused while generation is pending");
    assert.equal(used, limit, "in-flight music already occupies its allowance");
  } finally {
    release();
    await Promise.all(pending);
  }
  const results = await Promise.all(pending);
  assert.equal(results.filter((r) => r.ok).length, 1);
  assert.ok(results.filter((r) => !r.ok).every((r) => r.code === "quota_exhausted"));
  assert.equal(await unitsInWindow(userId, "music"), limit, "success is charged exactly once");
  const rows = await sql<{ status: string; units: string }>`SELECT status, units FROM bz_usage WHERE user_id = ${userId}`;
  assert.equal(rows.filter((r) => r.status === "ok").length, 2, "the reservation is settled, not appended again");
  assert.equal(rows.filter((r) => r.status === "refused" && Number(r.units) === 0).length, 15);
  console.log("PASS 16 concurrent requests: 1 generated, 15 refused; exactly 900/900 seconds used");

  const rollingUser = "bz021-rolling";
  await sql`INSERT INTO bz_usage (user_id, scope, units, status, created_at) VALUES
    (${rollingUser}, 'music', 830, 'ok', now() - interval '23 hours'),
    (${rollingUser}, 'music', 900, 'ok', now() - interval '25 hours'),
    (${rollingUser}, 'music', 900, 'failed', now()),
    (${rollingUser}, 'music', 900, 'refused', now()),
    (${rollingUser}, 'inference', 900, 'ok', now())`;
  const lengths = [10, 20, 15, 25, 30, 20, 10, 15];
  const mixed = await Promise.all(lengths.map((length) => gatedMusic(rollingUser, "Mixed durations", length * 1000)));
  const spent = lengths.reduce((sum, length, i) => sum + (mixed[i].ok ? length : 0), 0);
  assert.ok(spent > 0 && spent <= 70);
  assert.equal(await unitsInWindow(rollingUser, "music"), 830 + spent,
    "only successful seconds in this scope's rolling window count");
  assert.ok((await gatedMusic("bz021-independent", "Another account", 20000)).ok);
  assert.equal(await unitsInWindow("bz021-independent", "music"), 20);
  console.log("PASS mixed durations, rolling expiry, status/scope filtering and account isolation");

  for (const result of [401, 402, 429, 500, "empty", "network"] as const) {
    const failureUser = `bz021-failure-${result}`;
    await recordUsage({ userId: failureUser, scope: "music", units: limit - seconds, ms: 0, status: "ok" });
    providerResult = result;
    const failed = await gatedMusic(failureUser, "Provider failure", 20000);
    assert.equal(failed.ok, false);
    assert.equal(await unitsInWindow(failureUser, "music"), limit - seconds, "failure releases the reserved seconds");
    const [row] = await sql<{ status: string; units: string; code: string }>`
      SELECT status, units, code FROM bz_usage WHERE user_id = ${failureUser} ORDER BY id DESC LIMIT 1`;
    assert.equal(row.status, "failed");
    assert.equal(Number(row.units), 0);
    assert.equal(row.code, failed.code);
    providerResult = 200;
    assert.ok((await gatedMusic(failureUser, "Retry", 20000)).ok);
    assert.equal(await unitsInWindow(failureUser, "music"), limit);
  }
  const beforeEmpty = providerCalls;
  assert.equal((await gatedMusic("bz021-no-prompt", " ", 20000)).code, "no_prompt");
  assert.equal(await unitsInWindow("bz021-no-prompt", "music"), 0);
  assert.equal(providerCalls, beforeEmpty);
  console.log("PASS auth/payment/rate/server errors, empty audio, network failure and validation refund reservations");

  // A song (its name is settled first, songNames.ts) spends nothing when there is nothing to make.
  assert.equal((await makeSong("bz021-empty-song", "  \n", 20000)).code, "no_prompt");
  const stop = new AbortController();
  await assert.rejects(withTurnSignal(stop.signal, () => { stop.abort(new Error("stopped")); return makeSong("bz021-stopped-song", "a song for my shop", 20000); }), /stopped/);
  assert.equal(providerCalls, beforeEmpty, "Stop, pressed while the name is being settled, makes no song");
  assert.equal(await unitsInWindow("bz021-stopped-song", "music"), 0, "and gives its seconds back");
  const song = await makeSong("bz021-song", "jazz piano, no vocals", 20000);
  assert.deepEqual([song.ok, song.title, song.file, providerCalls], [true, "Jazz / piano / instrumental", "Jazz - piano - instrumental.mp3", beforeEmpty + 1]);
  console.log("PASS an empty or stopped song costs nothing, and a song comes back under its name");

  // Plan and track-size restrictions still run before any reservation/provider.
  const freeUser = "bz021-free";
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
    VALUES (${freeUser}, 'BZ021', 'bz021-free@example.test', true, now(), now())`;
  await setPlan(freeUser, "free");
  const callsBeforeRefusals = providerCalls;
  assert.equal((await gatedMusic(freeUser, "Free plan", 20000)).code, "plan_required");
  assert.equal((await gatedMusic("bz021-too-long", "Over track cap", 181000)).code, "quota_exhausted");
  assert.equal((await gatedMusic(freeUser, () => assert.fail("a refused song is not planned"), 20000)).code, "plan_required");
  assert.equal(providerCalls, callsBeforeRefusals);
  assert.equal(await unitsInWindow(freeUser, "music"), 0);
  assert.equal(await unitsInWindow("bz021-too-long", "music"), 0);
  console.log("PASS free-plan and per-track caps remain enforced without provider calls");

  const reserved = await reserveMusic({ userId: "bz021-settlement", seconds: 20 });
  assert.ok(reserved.ok);
  await sql`UPDATE bz_usage SET created_at = now() - interval '23 hours'
    WHERE id = ${reserved.reservationId}::bigint`;
  const [before] = await sql<{ stamp: string }>`SELECT created_at::text AS stamp FROM bz_usage WHERE id = ${reserved.reservationId}::bigint`;
  for (const [user, scope] of [["bz021-other", "music"], ["bz021-settlement", "inference"]]) {
    await recordUsage({ userId: user, scope, units: 0, ms: 0, status: "failed", reservationId: reserved.reservationId });
  }
  assert.equal(await unitsInWindow("bz021-settlement", "music"), 20, "another user/scope cannot release this reservation");
  await recordUsage({ userId: "bz021-settlement", scope: "music", units: 20, ms: 42,
    status: "ok", model: "music_v2_5", reservationId: reserved.reservationId });
  const [after] = await sql<{ stamp: string; ms: number }>`
    SELECT created_at::text AS stamp, ms FROM bz_usage WHERE id = ${reserved.reservationId}::bigint`;
  assert.equal(after.stamp, before.stamp, "settling must preserve the original rolling-window timestamp");
  assert.equal(after.ms, 42);
  await sql`UPDATE bz_usage SET created_at = now() - interval '25 hours'
    WHERE id = ${reserved.reservationId}::bigint`;
  assert.equal(await unitsInWindow("bz021-settlement", "music"), 0, "an abandoned reservation expires with the rolling window");
  assert.ok((await gatedMusic("bz021-settlement", "After expiry", 20000)).ok);
  assert.equal(await unitsInWindow("bz021-settlement", "music"), 20);
  console.log("PASS settlement preserves timestamps and is bound to its account and scope");

  const pg = await getPglite();
  await pg.exec(`CREATE FUNCTION bz021_reject_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'BZ021 injected ledger failure'; END; $$;
    CREATE TRIGGER bz021_reject_insert BEFORE INSERT ON bz_usage
    FOR EACH ROW EXECUTE FUNCTION bz021_reject_write();`);
  try {
    const calls = providerCalls;
    assert.equal((await gatedMusic("bz021-unwritable", "No ledger write", 20000)).code, "usage_unknown");
    assert.equal(providerCalls, calls);
  } finally { await pg.exec("DROP TRIGGER bz021_reject_insert ON bz_usage;"); }
  await pg.exec("ALTER TABLE bz_usage RENAME TO bz021_unreadable;");
  try {
    const calls = providerCalls;
    assert.equal((await gatedMusic("bz021-unreadable", "No ledger read", 20000)).code, "usage_unknown");
    assert.equal(providerCalls, calls);
  } finally { await pg.exec("ALTER TABLE bz021_unreadable RENAME TO bz_usage;"); }

  // A failed settlement must hold, not accidentally free, the pending allowance.
  await recordUsage({ userId: "bz021-settlement-failure", scope: "music", units: 880, ms: 0, status: "ok" });
  await pg.exec(`CREATE TRIGGER bz021_reject_update BEFORE UPDATE ON bz_usage
    FOR EACH ROW EXECUTE FUNCTION bz021_reject_write();`);
  try {
    providerResult = 500;
    assert.equal((await gatedMusic("bz021-settlement-failure", "Failed provider", 20000)).ok, false);
    assert.equal(await unitsInWindow("bz021-settlement-failure", "music"), 900);
    const calls = providerCalls;
    assert.equal((await gatedMusic("bz021-settlement-failure", "Retry while ledger broken", 20000)).code, "quota_exhausted");
    assert.equal(providerCalls, calls);
  } finally {
    providerResult = 200;
    await pg.exec("DROP TRIGGER bz021_reject_update ON bz_usage; DROP FUNCTION bz021_reject_write();");
  }
  console.log("PASS unreadable/unwritable metering fails closed; lost settlement holds allowance");

  const up = readFileSync("migrations/0102_buzzy_music_reservation.sql", "utf8");
  const down = readFileSync("migrations/rollback/0102_buzzy_music_reservation.down.sql", "utf8");
  for (let i = 0; i < 2; i++) {
    await pg.exec(down);
    const calls = providerCalls;
    assert.equal((await gatedMusic("bz021-missing-migration", "Migration unavailable", 20000)).code, "usage_unknown");
    assert.equal(providerCalls, calls);
    await pg.exec(up);
    assert.equal(await unitsInWindow(userId, "music"), limit, "rollback/reapply preserves the ledger");
    assert.ok((await gatedMusic(`bz021-restored-${i}`, "Migration restored", 20000)).ok);
  }
  console.log("PASS migration rollback/reapply repeats safely, keeps usage, and fails closed while absent");
} finally {
  release();
  await (await getPglite()).close();
  globalThis.fetch = originalFetch;
}
