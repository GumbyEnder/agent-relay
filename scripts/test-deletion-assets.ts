/**
 * Closing an account must remove the person's uploaded file bytes.
 *
 * Why this exists: `buzzy_assets` (migration 0048) stores the BYTES of every uploaded
 * file — a content-addressed shelf keyed by (user_id, sha256) — and it was missing from
 * `DELETION_STATEMENTS`. Account deletion therefore left uploaded material in the
 * database while the receipt said the account was gone. Found while writing the BZ-P01
 * storage map (#166); this test pins the fix so the table cannot silently drop out again.
 *
 * Hermetic: in-memory PGlite with every migration, no DATABASE_URL, no network.
 *   npx tsx scripts/test-deletion-assets.ts
 */
delete process.env.DATABASE_URL;

let pass = 0;
let fail = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).message}`); }
};
const eq = (a: unknown, b: unknown, msg = "") => {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${msg} expected ${JSON.stringify(b)}, got ${JSON.stringify(a)}`);
};
const truthy = (v: unknown, msg = "expected truthy") => { if (!v) throw new Error(msg); };

(async () => {
  const { getSql } = await import("../src/lib/db");
  const { deleteAccountData, DELETION_STATEMENTS } = await import("../src/lib/buzzy/portability");
  const sql = await getSql();

  const put = async (user: string, name: string, bytes: string) => {
    // sha256 is unique per (user_id, sha256); the value only has to differ between rows.
    const sha = `${user}-${name}`;
    await sql.query(
      "INSERT INTO buzzy_assets (user_id, sha256, filename, rel_path, content_type, bytes, body) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [user, sha, name, name, "text/plain", bytes.length, Buffer.from(bytes)],
    );
  };
  const rows = async (user: string) =>
    (await sql.query<{ n: number; total: number }>(
      "SELECT count(*)::int AS n, coalesce(sum(octet_length(body)),0)::int AS total FROM buzzy_assets WHERE user_id = $1",
      [user],
    )) as Array<{ n: number; total: number }>;

  console.log("\nThe statement exists and is scoped to one person\n");

  await ok("buzzy_assets is in DELETION_STATEMENTS, scoped by user_id", () => {
    truthy(DELETION_STATEMENTS.buzzy_assets, "buzzy_assets is not removed with the account");
    truthy(/WHERE user_id = \$1/.test(DELETION_STATEMENTS.buzzy_assets!), "and only the person's own");
  });

  console.log("\nClosing an account removes the bytes, and nobody else's\n");

  await ok("deleting k1 removes k1's rows and leaves k2's bytes intact", async () => {
    await put("k1", "invoice.txt", "k1-secret-bytes");
    await put("k1", "photo.txt", "k1-more-bytes");
    await put("k2", "keep.txt", "k2-untouched-bytes");
    const before = await rows("k2");

    const receipt = await deleteAccountData(sql, "k1");

    eq(receipt.buzzy_assets, 2, "the receipt counts the removed assets");
    const gone = await rows("k1");
    eq([gone[0]!.n, gone[0]!.total], [0, 0], "k1 has no asset rows and no bytes left");
    const after = await rows("k2");
    eq(after, before, "k2's rows and byte count are unchanged");
  });

  await ok("a second deletion is a no-op, not an error", async () => {
    const receipt = await deleteAccountData(sql, "k1");
    eq(receipt.buzzy_assets, 0);
  });

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail === 0 ? 0 : 1);
})();
