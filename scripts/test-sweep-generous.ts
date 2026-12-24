/**
 * Generous (20%): what people give really reaches new people, once a month, only from BeeZilla's own
 * plan, and never more than was given (src/lib/buzzy/generousPool.ts).
 *
 * Run: npx tsx scripts/test-sweep-generous.ts
 */
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
Object.assign(process.env, { BZ_DEFAULT_PLAN: "free", BZ_CHAT_KEY: "k", BZ_ALLOW_LOCAL_AI_KEY_URL: "1" });
const { getSql, getPglite } = await import("../src/lib/db");
const S = await import("../src/lib/buzzy/advocateShare");
const G = await import("../src/lib/buzzy/generousPool");
const { recordUsage, reserveInference } = await import("../src/lib/buzzy/entitlements");
const { saveKey } = await import("../src/lib/buzzy/userKeys");
const { DELETION_STATEMENTS } = await import("../src/lib/buzzy/portability");

let failed = 0;
const check = (name: string, ok: unknown, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};
const sql = await getSql();
const account = (id: string, days: number) => sql.query(
  `INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $1, $2, true, now() - $3::int * interval '1 day', now())`, [id, id + "@people.example", days]);
await account("giver", 200); await account("giver2", 200); await account("newbie", 1); await account("newbie2", 3); await account("regular", 40); await account("ownkey", 90);
const pool = async () => { const r = (await sql<{ given: number; used: number }>`SELECT COALESCE(sum(given), 0) AS given, COALESCE(sum(used), 0) AS used FROM bz_generous_pool`)[0]!; return { given: Number(r.given), used: Number(r.used) }; };
const usedUp = (id: string) => sql`INSERT INTO bz_usage (user_id, scope, units, ms, status) SELECT ${id}, 'inference', 1, 0, 'ok' FROM generate_series(1, 100)`;
const view = async (id: string) => (await S.advocateRoute(sql, id, "GET", "", {}, new URLSearchParams())).body as Record<string, any>;

// ── with nothing given, a limit is a limit ───────────────────────────────
await usedUp("newbie");
check("an empty pool lends nothing", !(await reserveInference({ userId: "newbie" })).ok && (await pool()).used === 0);

// ── giving ───────────────────────────────────────────────────────────────
await S.setShare(sql, "giver", { share: 15 });
check("only Generous gives", (await pool()).given === 0);
let v = (await S.setShare(sql, "giver", { share: 20 })).body as Record<string, any>;
check("choosing it gives this month's part: 5 points of a free plan's 3,000", (await pool()).given === 150 && v.use.gave === 150 && v.use.allowed === 450, JSON.stringify(v.use));
check("and says so", /150 more are put aside for new people/.test(v.use.says) && v.lately[0]?.says.startsWith("Put 150 small AI calls aside"));
await S.setShare(sql, "giver", { share: 0 }); await S.setShare(sql, "giver", { share: 20 });
await Promise.all([S.giveIfGenerous(sql, "giver"), S.giveIfGenerous(sql, "giver"), S.giveIfGenerous(sql, "giver")]);
check("once a month, however often it is asked", (await pool()).given === 150);
await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES ('giver2', 'lockdown')`;
await S.setShare(sql, "giver2", { share: 20 });
check("nothing is given out of Lockdown", (await pool()).given === 150);
const key = await saveKey(sql, "ownkey", { provider: "custom", baseUrl: "http://127.0.0.1:9/v1", apiKey: "their-own-key-1", model: "m" });
v = (await S.setShare(sql, "ownkey", { share: 20 })).body as Record<string, any>;
check("use of an own AI key is never passed on, and they are told", key.ok && (await pool()).given === 150 && v.use.gave === 0 && /can't be passed on/.test(v.choices[5].says));
check("so all of their 20 is for them", v.use.allowed === 120, String(v.use.allowed));

// ── having it ────────────────────────────────────────────────────────────
const one = await reserveInference({ userId: "newbie" });
check("a new person whose day is used up goes on from it", one.ok && !!one.reservationId && (await pool()).used === 1, JSON.stringify(one));
if (one.ok) await recordUsage({ userId: "newbie", scope: "inference", units: 1, ms: 5, status: "ok", code: null, reservationId: one.reservationId });
check("it is on their usage list like any other", Number((await sql<{ n: number }>`SELECT count(*) AS n FROM bz_usage WHERE user_id = 'newbie' AND ms = 5`)[0]!.n) === 1);
await usedUp("regular");
check("someone who isn't new has the day's limit", !(await reserveInference({ userId: "regular" })).ok && (await pool()).used === 1);
check("someone new who has room of their own doesn't take from it", (await reserveInference({ userId: "newbie2" })).ok && (await pool()).used === 1);
let got = 1;
while ((await reserveInference({ userId: "newbie" })).ok) got += 1;
check("one person has sixty in all", got === G.HEAD_START && (await pool()).used === G.HEAD_START, String(got));
await usedUp("newbie2");
await sql`UPDATE bz_generous_pool SET used = given - 2`;
const many = await Promise.all(Array.from({ length: 6 }, () => reserveInference({ userId: "newbie2" })));
const p = await pool();
check("six at once with two left: two", many.filter((m) => m.ok).length === 2 && p.used === p.given, `${many.filter((m) => m.ok).length}, ${JSON.stringify(p)}`);
check("another AI model than the plan's is still refused", (await reserveInference({ userId: "newbie2", model: "somebody/expensive" })).code === "model_not_allowed");

// ── who it isn't for ─────────────────────────────────────────────────────
await sql`UPDATE bz_generous_pool SET given = given + 10`;
const before = (await pool()).used;
await account("unconfirmed", 1); await sql`UPDATE "user" SET "emailVerified" = false WHERE id = 'unconfirmed'`; await usedUp("unconfirmed");
check("an address nobody confirmed gets nothing: those are too easy to make", !(await reserveInference({ userId: "unconfirmed" })).ok);
await account("newkey", 1); await saveKey(sql, "newkey", { provider: "custom", baseUrl: "http://127.0.0.1:9/v1", apiKey: "their-own-key-2", model: "m" }); await usedUp("newkey");
check("nor somebody with an AI key of their own: that isn't BeeZilla's AI", !(await reserveInference({ userId: "newkey" })).ok && (await pool()).used === before);
await account("here", 90);
process.env.BZ_RUNTIME = "local";
// On their BeeZilla account, as the app hands it over (thisComputer.ts). A key of their own is in test-sweep-this-computer.ts.
const [keyWas, passHere] = [process.env.BZ_CHAT_KEY, `bz1.${Buffer.from(JSON.stringify({ exp: 4_000_000_000 })).toString("base64url")}.x`];
process.env.BZ_CHAT_KEY = passHere;
v = (await S.setShare(sql, "here", { share: 20 })).body as Record<string, any>;
check("in the app on a computer there is nobody to give to, so all 20 are theirs and nothing says otherwise", v.use.gave === 0 && v.use.allowed === 600 && !/new people/.test(JSON.stringify(v)), JSON.stringify(v.use));
delete process.env.BZ_RUNTIME;
if (keyWas === undefined) delete process.env.BZ_CHAT_KEY; else process.env.BZ_CHAT_KEY = keyWas;
await sql`UPDATE bz_generous_pool SET given = given - 10`;

// ── off, and gone ────────────────────────────────────────────────────────
await sql`UPDATE bz_generous_pool SET given = given + 10`;
process.env.BZ_GENEROUS = "off";
check("a deployment can switch it off, and then nothing promises it", !(await reserveInference({ userId: "newbie2" })).ok && !/new people/.test(JSON.stringify((await view("giver2")).choices)));
delete process.env.BZ_GENEROUS;
const names = JSON.stringify(await sql`SELECT * FROM bz_generous_pool`);
check("the pool names nobody", !/giver|newbie/.test(names));
await sql.query(DELETION_STATEMENTS.buzzy_advocate_use!, ["giver"]);
check("what one gave is deleted with their account, and stays given", (await G.gaveThisMonth(sql, "giver")) === 0 && (await pool()).given === p.given + 10);

await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
