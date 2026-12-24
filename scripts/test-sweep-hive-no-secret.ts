/**
 * A server without a secret of its own (BZ_KEY_SEAL_SECRET) can't seal anything, and all that the Hive has to
 * remember for a person is kept sealed (src/lib/buzzy/hiveSide.ts). So there the Hive is closed: it says so in
 * one plain sentence, and does nothing. No round fails, no model is asked for ideas nobody could follow up, no
 * number, pass or Honey Drop is fetched that couldn't be kept. What was up before can still come down.
 *
 * Run: npx tsx scripts/test-sweep-hive-no-secret.ts
 */
delete process.env.DATABASE_URL;
for (const k of ["BZ_RUNTIME", "BZ_HIVE_URL", "BZ_HIVE_KEY", "BZ_KEY_SEAL_SECRET", "BETTER_AUTH_SECRET", "AUTH_SECRET"]) delete process.env[k];
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, {
  BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: "1",
});
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/advocate");
const S = await import("../src/lib/buzzy/hiveSide");
const { setShare } = await import("../src/lib/buzzy/advocateShare");
const { hivePersonRoute } = await import("../src/lib/buzzy/hivePerson");
const { setMode } = await import("../src/lib/buzzy/openBoards");
const W = await import("../src/lib/buzzy/advocateWorker");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more === "" ? "" : " — " + JSON.stringify(more))); }
};
const sql = await getSql();
const count = async (table: string) => Number((await sql.query<{ n: number }>(`SELECT count(*) AS n FROM ${table}`))[0]!.n);
const SECRET = "a-secret-of-this-server-0123456789";
const says = /^The Hive is closed on this server: .*BZ_KEY_SEAL_SECRET.*\.$/;

const ANA = "ana_nosecret";
await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, 'Ana', 'ana@people.example', true, now(), now())`, [ANA]);
for (const [i, words] of [["Make a one page infographic from this week's sales sheet", "make it simpler"], ["The weekly sales infographic please", "again"], ["Another weekly infographic from the sheet"]].entries()) {
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${"s" + i}, ${ANA}, 'Weekly page')`;
  for (const w of words) await sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${ANA}, ${"s" + i}, 'user', ${w})`;
}
await setShare(sql, ANA, { share: 10 });
const goal = (id: string) => sql`INSERT INTO buzzy_advocate_goals (id, user_id, side, topic, title, body, state, from_you) VALUES (${id}, ${ANA}, 'need', 'design', 'Weekly infographics', 'One page every week from a spreadsheet', 'on', true)`;
await goal("go_1");

// ── the round ────────────────────────────────────────────────────────────
const lines: string[] = [];
const { warn, error } = console;
console.warn = console.error = (...a: unknown[]) => { lines.push(a.map((x) => (x instanceof Error ? x.message : String(x))).join(" ")); };
const first = await A.advocateRound(sql, ANA);
const logged = lines.splice(0);
await A.advocateRound(sql, ANA);
await W.workFor(sql, ANA, "none");
const later = lines.splice(0);
Object.assign(console, { warn, error });
check("the server's log says why, once, in one sentence", logged.filter((l) => /BZ_KEY_SEAL_SECRET/.test(l)).length === 1 && says.test(logged.find((l) => /BZ_KEY_SEAL_SECRET/.test(l))!.replace(/^\[advocate\] /, "")) && !later.some((l) => /BZ_KEY_SEAL_SECRET/.test(l)), [logged, later]);
check("nothing in a round fails or throws", ![...logged, ...later].some((l) => /failed/.test(l)), [logged, later]);
check("it did nothing, and looks again in an hour", first.did.length === 0 && first.nextMinutes === 60, first);
check("no model was asked", model.asked.length === 0, model.asked.map((x) => x.step));
check("nothing is on the Hive, and nothing was fetched or written down for it", (await count("hive_cards")) === 0 && (await count("buzzy_advocate_purse")) === 0 && (await sql`SELECT 1 FROM buzzy_advocate_goals WHERE mask IS NOT NULL`).length === 0);

// ── what the person sees ─────────────────────────────────────────────────
const call = (method: string, rest: string, body: Record<string, unknown> = {}) => hivePersonRoute(sql, ANA, method, rest, body, new URLSearchParams());
const around = await call("GET", "around");
check("looking around: that sentence, and no error of the server's own", around.status === 502 && says.test(String(around.body.error)), around);
const page = await call("GET", "");
check("the Hive's page still opens, and doesn't call it on", page.status === 200 && page.body.on === false, page.body.says);
const code = async (fn: () => unknown) => { try { await fn(); return "done"; } catch (e) { return e instanceof S.HiveNo && says.test(e.message) ? "closed" : String(e); } };
check("whatever would be kept is refused with the same words", (await code(() => S.sealMask(S.newMask()))) === "closed" && (await code(() => S.takePass(sql, ANA, S.hiveFor(sql, ANA)))) === "closed" && (await code(() => S.settleMoney(sql, ANA))) === "closed");

// ── what was up can come down, and with a secret all of it is back ───────
process.env.BZ_KEY_SEAL_SECRET = SECRET;
await A.advocateRound(sql, ANA);
check("with a secret the same round puts the card up", (await count("hive_cards")) === 1 && (await sql`SELECT 1 FROM buzzy_advocate_goals WHERE card IS NOT NULL`).length === 1);
delete process.env.BZ_KEY_SEAL_SECRET;
process.env.BETTER_AUTH_SECRET = "local-compose-only-change-me-in-prod-32b";
check("a secret that anybody can read is none", (await code(() => S.settleMoney(sql, ANA))) === "closed");
delete process.env.BETTER_AUTH_SECRET;
check("Lockdown isn't stopped by it", (await setMode(sql, ANA, { mode: "lockdown" })).status === 200 && (await code(() => S.leaveTheHive(sql, ANA))) === "done");

console.log(failed ? `\n${failed} failed` : "\nthe Hive without a secret: all of it holds");
await model.close?.();
await (await getPglite()).close();
process.exit(failed ? 1 : 0);
