/**
 * CR-69 explainer and clip caps (approved 16635, conditions 16728):
 *
 *   - free 30s x1/day, starter 60s x5/day, pro 3min x10/day — one explainer is
 *     capped at the band's length, and the plan's jobs-per-day count refuses the
 *     next one on a rolling 24 hours;
 *   - the clip cap tightens NOW: free 1/day, starter 5, pro 5;
 *   - the scopes never share a ledger: an image bought, a clip started or a video
 *     kit run does not eat the explainer count, and an explainer does not eat the
 *     free plan's one daily video (16728's hard condition);
 *   - a ledger that cannot be read refuses (fail closed), never "nothing used yet".
 *
 * The database is injected (entitlements.ts __setEntitlementSqlForTests), so the
 * verdicts run against PGlite in memory — never the one DATABASE_URL names.
 *
 * Run: npx tsx scripts/test-explainer-quota.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { checkQuota, __setEntitlementSqlForTests, type QuotaVerdict } from "../src/lib/buzzy/entitlements";

const pg = new PGlite();
await pg.exec(readFileSync(join(process.cwd(), "migrations", "0001_auth.sql"), "utf8"));
await pg.exec(readFileSync(join(process.cwd(), "migrations", "0051_inference_entitlements.sql"), "utf8"));

// The ledger read goes through this flag when the test wants the database "down":
// the verdict must refuse, never read the outage as zero used.
let failLedger = 0;
const sql = ((strings: TemplateStringsArray, ...values: unknown[]) => {
  let text = "";
  strings.forEach((s, i) => { text += s + (i < values.length ? "$" + (i + 1) : ""); });
  if (failLedger > 0 && /SELECT COALESCE\(SUM\(units\)/.test(text)) { failLedger--; return Promise.reject(new Error("ledger unreadable")); }
  return pg.query(text, values).then((r) => r.rows);
}) as unknown;
__setEntitlementSqlForTests(async () => sql as Awaited<ReturnType<typeof import("../src/lib/db").getSql>>);

let pass = 0;
let fail = 0;
const tests: Array<[string, () => unknown | Promise<unknown>]> = [];
const ok = (name: string, fn: () => unknown | Promise<unknown>) => tests.push([name, fn]);
const truthy = (v: unknown, msg = "expected truthy") => { if (!v) throw new Error(msg); };

const user = async (id: string, plan: string) => {
  await pg.query(`INSERT INTO "user" ("id", "name", "email", "emailVerified") VALUES ($1, $1, $2, true)`, [id, `${id}@test.local`]);
  await pg.query(`INSERT INTO bz_entitlements (user_id, plan) VALUES ($1, $2)`, [id, plan]);
};
const spend = (id: string, scope: string, units: number) =>
  pg.query(`INSERT INTO bz_usage (user_id, scope, units, status) VALUES ($1, $2, $3, 'ok')`, [id, scope, units]);
const quota = (userId: string, scope: "explainer" | "clip", units?: number): Promise<QuotaVerdict> =>
  checkQuota({ userId, scope, units });

console.log("CR-69 caps: explainer bands and clip counts, per plan");

ok("free: one 30s explainer a day, and the band is enforced", async () => {
  await user("u-free", "free");
  const first = await quota("u-free", "explainer", 30);
  truthy(first.ok && first.limit === 1, JSON.stringify(first));
  const tooLong = await quota("u-free", "explainer", 31);
  truthy(!tooLong.ok && tooLong.code === "quota_exhausted" && /capped at 30s/.test(tooLong.error ?? ""), JSON.stringify(tooLong));
});

ok("free: the second explainer of the day is refused on a rolling 24 hours", async () => {
  await spend("u-free", "explainer", 1);
  const second = await quota("u-free", "explainer", 30);
  truthy(!second.ok && second.code === "quota_exhausted" && /1 explainer a day/.test(second.error ?? "") && /rolling 24 hours/.test(second.error ?? ""), JSON.stringify(second));
});

ok("starter: 60s band, five a day", async () => {
  await user("u-starter", "starter");
  truthy((await quota("u-starter", "explainer", 60)).ok, "60s fits the starter band");
  const tooLong = await quota("u-starter", "explainer", 61);
  truthy(!tooLong.ok && /capped at 60s/.test(tooLong.error ?? ""), JSON.stringify(tooLong));
  for (let i = 0; i < 4; i++) await spend("u-starter", "explainer", 1);
  truthy((await quota("u-starter", "explainer", 30)).ok, "the fifth still fits");
  await spend("u-starter", "explainer", 1);
  const sixth = await quota("u-starter", "explainer", 30);
  truthy(!sixth.ok && sixth.code === "quota_exhausted" && /5 explainers a day/.test(sixth.error ?? ""), JSON.stringify(sixth));
});

ok("pro: 3-minute band, ten a day", async () => {
  await user("u-pro", "pro");
  truthy((await quota("u-pro", "explainer", 180)).ok, "180s fits the pro band");
  const tooLong = await quota("u-pro", "explainer", 181);
  truthy(!tooLong.ok && /capped at 180s/.test(tooLong.error ?? ""), JSON.stringify(tooLong));
  await spend("u-pro", "explainer", 1);
  truthy((await quota("u-pro", "explainer", 180)).ok, "ten a day, one spent: still room");
});

ok("clips: free tightens to ONE a day now, starter and pro stay five (16728)", async () => {
  truthy((await quota("u-free", "clip")).ok, "free: the first clip of the day starts");
  await spend("u-free", "clip", 1);
  const second = await quota("u-free", "clip");
  truthy(!second.ok && second.code === "quota_exhausted" && /1 clip a day/.test(second.error ?? ""), JSON.stringify(second));
  truthy((await quota("u-starter", "clip")).ok, "starter: first clip starts");
  for (let i = 0; i < 5; i++) await spend("u-starter", "clip", 1);
  const sixth = await quota("u-starter", "clip");
  truthy(!sixth.ok && /5 clips a day/.test(sixth.error ?? ""), JSON.stringify(sixth));
});

ok("the scopes never share a ledger (16728: an explainer never eats the free plan's one daily video)", async () => {
  await user("u-scope", "free");
  await spend("u-scope", "image", 1);           // a picture bought: not the explainer's business
  await spend("u-scope", "clip", 1);             // the day's one clip: still not the explainer's
  await spend("u-scope", "explainer_image", 8);  // the free band's whole image budget
  const v = await quota("u-scope", "explainer", 30);
  truthy(v.ok, JSON.stringify(v));
  // And the other way: an explainer spent does not eat the clip count.
  await user("u-scope2", "free");
  await spend("u-scope2", "explainer", 1);
  const clip = await quota("u-scope2", "clip");
  truthy(clip.ok, "an explainer spent does not eat the clip count: " + JSON.stringify(clip));
  // While the clip really spent does refuse the clip verdict (the ledger is real).
  const spentClip = await quota("u-scope", "clip");
  truthy(!spentClip.ok, "the free clip is spent — the verdict must see it");
});

ok("a ledger that cannot be read refuses, never reads as zero used", async () => {
  await user("u-down", "free");
  failLedger = 1;
  const v = await quota("u-down", "explainer", 30);
  failLedger = 0;
  truthy(!v.ok && v.code === "usage_unknown" && /won't start more/.test(v.error ?? ""), JSON.stringify(v));
});

for (const [name, fn] of tests) {
  try { await fn(); pass++; console.log(`  ok   ${name}`); }
  catch (e) { fail++; console.log(`  FAIL ${name} — ${(e as Error).message}`); }
}
console.log(`\nexplainer quota: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
