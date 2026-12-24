/** BZ012: concurrent turns must reserve the last daily slot only once. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// Always use the hermetic database, never an inherited deployment connection.
delete process.env.DATABASE_URL;
process.env.BZ_DEFAULT_PLAN = "free";
const { getSql, getPglite } = await import("../src/lib/db");
const { reserveInference, recordUsage, unitsInWindow, PLANS } = await import("../src/lib/buzzy/entitlements");
const sql = await getSql();

try {
  const userId = "bz012-last-slot";
  await recordUsage({ userId, scope: "inference", units: PLANS.free.inferencePerDay - 1, ms: 0, status: "ok" });
  const results = await Promise.all(Array.from({ length: 16 }, () => reserveInference({ userId })));
  const admitted = results.filter((r) => r.ok).length;
  const used = await unitsInWindow(userId, "inference");
  console.log(JSON.stringify({ requests: results.length, available: 1, admitted, used, limit: PLANS.free.inferencePerDay }));
  assert.equal(admitted, 1, "only one concurrent turn may take the last daily slot");
  assert.equal(used, PLANS.free.inferencePerDay, "the ledger cannot exceed the allowance");
  assert.ok(results.filter((r) => !r.ok).every((r) => r.code === "quota_exhausted"));

  const multiple = "bz012-three-slots";
  await sql`INSERT INTO bz_usage (user_id, scope, units, status, created_at) VALUES
    (${multiple}, 'inference', 97, 'ok', now() - interval '23 hours'),
    (${multiple}, 'inference', 100, 'ok', now() - interval '25 hours'),
    (${multiple}, 'inference', 100, 'failed', now()),
    (${multiple}, 'inference', 100, 'refused', now()),
    (${multiple}, 'music', 100, 'ok', now())`;
  const many = await Promise.all(Array.from({ length: 16 }, () => reserveInference({ userId: multiple })));
  assert.equal(many.filter((r) => r.ok).length, 3, "all available slots, and only those slots, can be used");
  assert.equal(await unitsInWindow(multiple, "inference"), 100, "expired/failed/refused/other-scope rows do not count");
  console.log("PASS rolling window, several slots, and refusal codes");

  const blocked = await reserveInference({ userId: "bz012-model", model: "unlisted/model" });
  assert.equal(blocked.code, "model_not_allowed");
  assert.equal(await unitsInWindow("bz012-model", "inference"), 0, "a model refusal reserves nothing");

  const slot = results.find((r) => r.ok)!;
  assert.ok(slot.ok);
  await recordUsage({ userId, scope: "inference", units: 1, ms: 42, status: "ok",
    reservationId: slot.reservationId, model: "actual/model", code: "ask_agent",
    usage: { promptTokens: 10, completionTokens: 5, totalTokens: 15 }, costUsd: 0.01 });
  assert.equal(await unitsInWindow(userId, "inference"), 100, "settling success does not double-charge");
  const [settled] = await sql<{ total_tokens: number; cost_usd: string; ms: number }>`
    SELECT total_tokens, cost_usd, ms FROM bz_usage WHERE id = ${slot.reservationId}::bigint`;
  assert.deepEqual([settled.total_tokens, Number(settled.cost_usd), settled.ms], [15, 0.01, 42]);

  // A different account cannot settle or release this account's reservation.
  await recordUsage({ userId: "bz012-other", scope: "inference", units: 0, ms: 0,
    status: "failed", reservationId: slot.reservationId });
  assert.equal(await unitsInWindow(userId, "inference"), 100);
  await recordUsage({ userId, scope: "inference", units: 0, ms: 10, status: "failed",
    code: "provider_auth", reservationId: slot.reservationId });
  const retried = await reserveInference({ userId, jti: "bz012-test-token" });
  assert.ok(retried.ok, "provider refusal gives the slot back");
  assert.equal(await unitsInWindow(userId, "inference"), 100);
  assert.ok((await reserveInference({ userId: "bz012-other" })).ok, "accounts have independent allowances");
  console.log("PASS one charge per success, provider-failure release, tokens/cost and account isolation");

  // Prove a failed INSERT fails closed, even though the preview SELECT works.
  const pg = await getPglite();
  await pg.exec(`CREATE FUNCTION bz012_reject_write() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'BZ012 injected ledger write failure'; END; $$;
    CREATE TRIGGER bz012_reject_write BEFORE INSERT ON bz_usage
    FOR EACH ROW EXECUTE FUNCTION bz012_reject_write();`);
  try {
    const failed = await reserveInference({ userId: "bz012-write-failure" });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, "usage_unknown");
    assert.equal(await unitsInWindow("bz012-write-failure", "inference"), 0);
  } finally {
    await pg.exec("DROP TRIGGER bz012_reject_write ON bz_usage; DROP FUNCTION bz012_reject_write();");
  }
  await pg.exec("ALTER TABLE bz_usage RENAME TO bz012_unreadable;");
  try {
    const failed = await reserveInference({ userId: "bz012-read-failure" });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, "usage_unknown");
  } finally {
    await pg.exec("ALTER TABLE bz012_unreadable RENAME TO bz_usage;");
  }
  console.log("PASS unreadable and unwritable ledger both fail closed");

  const up = readFileSync("migrations/0101_buzzy_inference_reservation.sql", "utf8");
  const down = readFileSync("migrations/rollback/0101_buzzy_inference_reservation.down.sql", "utf8");
  for (let i = 0; i < 2; i++) {
    await pg.exec(down);
    assert.equal((await reserveInference({ userId: "bz012-missing-migration" })).code, "usage_unknown");
    await pg.exec(up);
    assert.equal(await unitsInWindow(userId, "inference"), 100, "migration/rollback keeps the ledger");
  }
  console.log("PASS migration/rollback repeat safely; missing migration fails closed");
} finally {
  await (await getPglite()).close();
}
