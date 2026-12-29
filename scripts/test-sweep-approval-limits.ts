/**
 * What a standing yes never covers, beside how far one to paying goes (test-sweep-approvals.ts): "fine up to" never
 * pays, shares a board or hands over a file; two payments at the same moment can't get past the most together; each
 * key for another agent has a most of its own, held by the counter; and a mode nobody can read is Lockdown.
 *
 * Run: npx tsx scripts/test-sweep-approval-limits.ts
 */
export {};
delete process.env.DATABASE_URL;
for (const k of ["BZ_RUNTIME", "BZ_HIVE_FIRST_HONEY", "BZ_HIVE_HONEY_A_DAY", "BZ_HIVE_HONEY_A_MONTH"]) delete process.env[k];
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/approvals");
const K = await import("../src/lib/buzzy/hiveAgentKeys");
const { hiveCounter } = await import("../src/lib/buzzy/hiveCounter");
const { HONEY_OFF, HiveClient, HiveNo, doorHere, honeyIn, honeyMost } = await import("../src/lib/hive/public");
import type { CategoryId, NewAsk, RuleLine } from "../src/lib/buzzy/approvals";
import type { Sql } from "../src/lib/db";

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more !== "" ? " — " + (typeof more === "string" ? more : JSON.stringify(more)).slice(0, 600) : "")); }
};
const sql = await getSql();
A.whenApproved("t.do", async () => "Done.");
let n = 0;
const ask = async (user: string, category: CategoryId, more: Partial<NewAsk> = {}, db: Sql = sql) =>
  (await A.askFirst(db, user, { category, title: `Shall I? ${(n += 1)}`, why: "It would help.", does: "t.do", ...(category === "spend_honey" ? { honey: 1 } : {}), ...more })).state;
const put = (user: string, body: Record<string, unknown>) => A.approvalsRoute(sql, user, "PUT", "rules", body, new URLSearchParams());
const page = async (user: string) => (await A.approvalsRoute(sql, user, "GET", "", {}, new URLSearchParams())).body as unknown as { rules: RuleLine[]; honeyOff: string };

// ── "fine up to" ─────────────────────────────────────────────────────────
const own: CategoryId[] = ["spend_honey", "share_board", "send_file"];
{
  await put("ana", { upTo: 9 });
  const said = [];
  for (const c of own) said.push(await ask("ana", c));
  check("fine up to 9 pays nothing, shares no board and hands over no file", said.join() === "waiting,waiting,waiting", said);
  check("whatever the number and the risk", own.every((c) => [0, 4, 9].every((upTo) => A.decide({}, upTo, c, 1) === "waiting")));
  check("what else it covers it still covers", (await ask("ana", "offer")) === "approved" && (await ask("ana", "swap")) === "approved");
  check("each of the three can still have an answer of its own", own.every((c) => A.decide({ [c]: "auto" }, 0, c, 8) === "approved" && A.decide({ [c]: "never" }, 9, c, 1) === "refused"));
  check("the page is told which kinds need one", (await page("ana")).rules.filter((r) => r.own).map((r) => r.category).join() === "spend_honey");
}

// ── two at the same moment ───────────────────────────────────────────────
{
  await put("ben", { category: "spend_honey", rule: "auto" });
  const got = await Promise.all(Array.from({ length: 12 }, () => ask("ben", "spend_honey", { honey: 30 })));
  check("twelve payments of 30 at once: three fit in the month's 100, nine are asked about", got.filter((x) => x === "approved").length === 3 && got.filter((x) => x === "waiting").length === 9, got);
  const same = await Promise.all(Array.from({ length: 4 }, () => ask("ben", "spend_honey", { honey: 40, dedupe: "talk:1" })));
  check("the same one asked four times at once is one question", same.every((x) => x === "waiting") && (await sql`SELECT 1 FROM buzzy_approvals WHERE user_id = 'ben' AND dedupe = 'talk:1'`).length === 1, same);
}

// ── a key for another agent ──────────────────────────────────────────────
{
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ('joe', 'Joe', 'joe@people.example', true, now(), now())`;
  await sql`INSERT INTO ar_wallet (user_id, balance) VALUES ('joe', 1000)`;
  const keys = async (method = "GET", body = {}) => (await K.hiveKeysRoute(sql, "joe", method, "", body, new URLSearchParams())).body as Record<string, any>;
  const [one, two] = [await keys("POST", { name: "one" }), await keys("POST", { name: "two" })];
  const answers: string[] = [];
  const client = (key: string) => new HiveClient(doorHere(sql), async (what, body) => {
    const r = await hiveCounter(sql, { method: "POST", what, authorization: "Bearer " + key, signedIn: async () => null, body: async () => body });
    answers.push(JSON.stringify(r.body));
    return { status: r.status, body: r.body as Record<string, unknown> };
  });
  const draw = async (key: string, drops: number) => { try { await client(key).drawHoney(drops); return "let through"; } catch (e) { return e instanceof HiveNo ? `${e.code}: ${e.message}` : String(e); } };
  const later = (days: number) => sql`UPDATE hive_honey_moves SET day = day - ${days}::int WHERE account = 'joe'`;
  check("the list says how much each key may use", (await keys()).keyMost === honeyMost().key && honeyMost({}).key === 100 && honeyMost({ BZ_HIVE_HONEY_A_KEY: "0" }).key === 0, await keys());
  check("a key takes out what it is asked for", (await draw(one.key, 70)) === "let through");
  await later(1);
  const both = await Promise.all([draw(one.key, 30), draw(one.key, 30)]);
  check("two at the same moment don't get past its most together", both.filter((x) => x === "let through").length === 1, both);
  const before = await honeyIn(sql, "joe"), no = await draw(one.key, 1);
  check("past it the counter gives that key nothing, in words its agent knows", /^honey_month_over: This key .*100 Honey Drops .*30 days/.test(no) && (await honeyIn(sql, "joe")) === before, no);
  check("another key still has its own", (await draw(two.key, 60)) === "let through");
  check("and the whole wallet's day stands above them all", (await draw(two.key, 20)).startsWith("honey_day_over"));
  await later(1);
  let sent: Parameters<InstanceType<typeof HiveClient>["resumeDraw"]>[0] | null = null;
  await client(two.key).drawHoney(10, async (r) => { sent = r; });
  const again = await client(two.key).resumeDraw(sent!);
  check("the same request sent again is answered as before, and which key it was stays inside", again.length > 0 && /"again":true/.test(answers.at(-1)!) && !answers.some((x) => x.includes(one.id) || x.includes(two.id)), answers.at(-1));
  await later(30);
  check("thirty days later there is room again", (await draw(one.key, 100)) === "let through");
}

// ── a mode nobody can read ───────────────────────────────────────────────
{
  await put("ida", { category: "ask_hive", rule: "auto" });
  await sql.query("ALTER TABLE buzzy_privacy_mode DROP CONSTRAINT IF EXISTS buzzy_privacy_mode_mode_check");
  await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES ('ida', 'vault')`;
  check("a mode this version doesn't know is Lockdown: nothing leaves", (await ask("ida", "ask_hive")) === "refused");
  check("what stays home goes on", (await ask("ida", "set_up")) === "waiting");
  const pass = await hiveCounter(sql, { method: "POST", what: "passes", authorization: null, signedIn: async () => "ida", body: async () => ({}) });
  check("the counter hands nothing out then either", pass.status === 403 && (pass.body as { code?: string }).code === "lockdown", pass);
  await sql`UPDATE buzzy_privacy_mode SET mode = 'advocate' WHERE user_id = 'ida'`;
  check("(in Advocate it goes)", (await ask("ida", "ask_hive")) === "approved");
  const real = sql as unknown as (...a: unknown[]) => Promise<unknown>;
  const down = Object.assign((s: TemplateStringsArray, ...v: unknown[]) => (s.join("?").includes("buzzy_privacy_mode") ? Promise.reject(new Error("connection lost")) : real(s, ...v)), { query: sql.query, transaction: sql.transaction }) as unknown as Sql;
  check("one that can't be read is Lockdown too", (await ask("ida", "ask_hive", {}, down)) === "refused");
}

check("while Honey Drops are on the page has nothing to say about them being off", (await page("ana")).honeyOff === "");
delete process.env.BZ_HIVE_HONEY;
check("switched off, one plain sentence stands where paying stood", (await page("ana")).honeyOff === HONEY_OFF && !(await page("ana")).rules.some((r) => r.category === "spend_honey"));
await (await getPglite())?.close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
