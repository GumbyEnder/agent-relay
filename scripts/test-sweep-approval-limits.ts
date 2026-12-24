/**
 * How far a standing yes goes (approvals.ts, 0113): "fine up to" never pays, shares a board, sends a file or
 * touches private life; Always yes to paying, offering and swapping carries a most for thirty days that two
 * at once can't pass and that is given back when nothing came of it; a yes from before there was a most asks
 * again; a mode nobody can read is Lockdown; and each key for another agent has a most of its own, held by the
 * counter.
 *
 * Run: npx tsx scripts/test-sweep-approval-limits.ts
 */
import { readFileSync } from "node:fs";
delete process.env.DATABASE_URL;
process.env.BZ_HIVE_HONEY = "on";
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/approvals");
const K = await import("../src/lib/buzzy/hiveAgentKeys");
const { hiveCounter } = await import("../src/lib/buzzy/hiveCounter");
const { HONEY_OFF, HiveClient, HiveNo, doorHere, honeyIn } = await import("../src/lib/hive/public");
const { grant } = await import("../src/lib/wallet/wallet");
import type { Ask, CategoryId, NewAsk, RuleLine } from "../src/lib/buzzy/approvals";
import type { Sql } from "../src/lib/db";

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more !== "" ? " — " + (typeof more === "string" ? more : JSON.stringify(more)).slice(0, 600) : "")); }
};
const sql = await getSql();
let people = 0;
const someone = (name: string) => `user_${name}_${(people += 1)}`;
let fails = false;
A.whenApproved("t.do", async () => { if (fails) throw new HiveNo("no", "Their side was gone.", 409); return "Done."; });
let n = 0;
const ask = (user: string, category: CategoryId, more: Partial<NewAsk> = {}) =>
  A.askFirst(sql, user, { category, title: `Shall I? ${(n += 1)}`, why: "It would help.", does: "t.do", ...(category === "spend_honey" ? { honey: 10 } : {}), ...more });
const pay = (user: string, honey: number, more: Partial<NewAsk> = {}) => ask(user, "spend_honey", { honey, ...more });
const put = async (user: string, body: Record<string, unknown>) => {
  const r = await A.approvalsRoute(sql, user, "PUT", "rules", body, new URLSearchParams());
  return { status: r.status, ...(r.body as { code?: string; error?: string; rules: RuleLine[]; upTo: number; honeySays: string }) };
};
const page = async (user: string) => (await A.approvalsRoute(sql, user, "GET", "", {}, new URLSearchParams())).body as unknown as { rules: RuleLine[]; upTo: number; honeySays: string; waiting: Ask[] };
const line = async (user: string, kind: CategoryId) => (await page(user)).rules.find((r) => r.category === kind)!;
const see = async (user: string, id: string) => (await A.askById(sql, user, id))!;
const older = (id: string, days: number) => sql`UPDATE buzzy_approvals SET decided_at = decided_at - ${days}::int * interval '1 day' WHERE id = ${id}`;

// ── "fine up to" ─────────────────────────────────────────────────────────
{
  const ana = someone("ana");
  await put(ana, { upTo: 9 });
  const own: CategoryId[] = ["spend_honey", "share_board", "send_file", "personal"];
  const said: string[] = [];
  for (const c of own) said.push((await ask(ana, c, c === "spend_honey" ? { honey: 1 } : {})).state);
  check("fine up to 9 pays nothing, shares no board, hands over no file and touches nothing private", said.join() === "waiting,waiting,waiting,waiting", said);
  check("not one way of being told so by a number", own.every((c) => Array.from({ length: 10 }, (_, upTo) => A.decide({}, upTo, c, 1)).every((x) => x === "waiting")));
  check("each of the first three can have an answer of its own", (["spend_honey", "share_board", "send_file"] as const).every((c) => A.decide({ [c]: "auto" }, 0, c, 8) === "approved" && A.decide({ [c]: "never" }, 9, c, 1) === "refused"));
  check("anything else that costs Honey Drops isn't covered by a number either", (await ask(ana, "ask_hive", { honey: 5 })).state === "waiting" && (await ask(ana, "ask_hive")).state === "approved");
  check("the page is told which ones need their own answer", (await page(ana)).rules.filter((r) => r.own).map((r) => r.category).join() === "spend_honey");
}

// ── paying ───────────────────────────────────────────────────────────────
{
  const ben = someone("ben");
  const q = await pay(ben, 40);
  const said = await see(ben, q.id);
  check("the question says what Always yes would mean, with its number", /Always yes/.test(said.alwaysSays) && /up to 100 Honey Drops in 30 days/.test(said.alwaysSays) && /asks? /.test(said.alwaysSays), said.alwaysSays);
  check("a question of a kind without a most says nothing of the sort", (await see(ben, (await ask(ben, "do_work")).id)).alwaysSays === "");
  const r = await A.answerAsk(sql, ben, q.id, "always");
  check("Always yes sets it, and says it", r.ok && r.rule?.rule === "auto" && r.rule.limit?.most === 100 && /up to 100 Honey Drops in 30 days/.test(A.askAnswerSentence(r.ask, r.rule)), r);
  check("the one it was said to counts too", (await line(ben, "spend_honey")).limit!.used === 40, await line(ben, "spend_honey"));
  check("within it nothing is asked", (await pay(ben, 60)).state === "approved" && (await line(ben, "spend_honey")).limit!.used === 100);
  const more = await pay(ben, 1);
  const words = await see(ben, more.id);
  check("above it BeeZilla asks, and says why", more.state === "waiting" && /100 Honey Drops in 30 days/.test(words.why) && /100 so far/.test(words.why), words.why);
  await A.answerAsk(sql, ben, more.id, "yes");
  check("a yes of their own to one that was asked takes nothing off it", (await line(ben, "spend_honey")).limit!.used === 100);
  await put(ben, { category: "spend_honey", most: 130 });
  check("they can set another number, and there is room again", (await line(ben, "spend_honey")).limit!.most === 130 && (await line(ben, "spend_honey")).rule === "auto" && (await pay(ben, 30)).state === "approved" && (await pay(ben, 1)).state === "waiting");
  await put(ben, { category: "spend_honey", most: 20 });
  check("a lower one counts at once", (await pay(ben, 1)).state === "waiting");
  await put(ben, { category: "spend_honey", rule: "ask" });
  await put(ben, { category: "spend_honey", rule: "auto" });
  check("off and on again hands nothing out twice, and keeps their number", (await line(ben, "spend_honey")).limit!.most === 20 && (await line(ben, "spend_honey")).limit!.used === 130);
}
{
  const cat = someone("cat");
  await put(cat, { category: "spend_honey", rule: "auto" });
  check("Always yes on the page starts at 100 as well", (await line(cat, "spend_honey")).limit!.most === 100);
  const both = await Promise.all(Array.from({ length: 12 }, () => pay(cat, 30)));
  check("twelve at the same moment: three fit, nine are asked", both.filter((x) => x.state === "approved").length === 3 && both.filter((x) => x.state === "waiting").length === 9 && (await line(cat, "spend_honey")).limit!.used === 90, both.map((x) => x.state));
  for (const x of both) if (x.state === "approved") await older(x.id, 29);
  check("29 days later they still count", (await pay(cat, 30)).state === "waiting");
  for (const x of both) if (x.state === "approved") await older(x.id, 1);
  check("after thirty days they don't", (await pay(cat, 100)).state === "approved");
  check("nobody else's most is touched", (await line(someone("else"), "spend_honey")).limit!.used === 0);
}
{
  const dan = someone("dan");
  await sql`INSERT INTO buzzy_approval_rules (user_id, category, rule) VALUES (${dan}, 'spend_honey', 'auto')`;
  const q = await pay(dan, 5);
  check("a yes from before there was a most asks again", q.state === "waiting" && (await line(dan, "spend_honey")).rule === "ask");
  await put(dan, { category: "spend_honey", most: 50 });
  check("setting a number alone doesn't bring it back", (await line(dan, "spend_honey")).rule === "ask" && (await pay(dan, 5)).state === "waiting");
}
{
  const dan = someone("dan");
  await sql`INSERT INTO buzzy_approval_rules (user_id, category, rule) VALUES (${dan}, 'spend_honey', 'auto')`;
  const q = await pay(dan, 5);
  check("and what was kept isn't rewritten", (await sql<{ rule: string }>`SELECT rule FROM buzzy_approval_rules WHERE user_id = ${dan}`)[0]!.rule === "auto");
  await A.answerAsk(sql, dan, q.id, "always");
  check("said again, with the number in the question, it counts", (await pay(dan, 5)).state === "approved");
}

// ── given back ───────────────────────────────────────────────────────────
{
  const eve = someone("eve");
  await put(eve, { category: "spend_honey", rule: "auto" });
  fails = true;
  await pay(eve, 70);
  fails = false;
  check("a yes that couldn't be carried out gives its Honey Drops back", (await line(eve, "spend_honey")).limit!.used === 0);
  A.whenApproved("advocate.go", async () => "I'm on it.");
  const talk = async (approval: string, state: string, deal: string | null) => {
    await sql`INSERT INTO buzzy_advocate_talks (user_id, id, goal_id, mask, number, with_number, you, card, talk, state, approval_id)
      VALUES (${eve}, ${"talk_" + (n += 1)}, 'g', 'm', '1', '2', 'caller', '{}'::jsonb, ${JSON.stringify({ deal: deal ? { state: deal } : null })}::jsonb, ${state}, ${approval})`;
  };
  const used = async () => (await line(eve, "spend_honey")).limit!.used;
  const real = (honey: number) => pay(eve, honey, { does: "advocate.go" });
  const steps: Array<[string, string, string | null, number]> = [
    ["agreed and not settled yet: it counts", "dealt", "open", 10], ["paid and kept: it counts", "done", "kept", 20],
    ["called off: given back", "done", "void", 20], ["given back by the person: so are the Honey Drops", "done", "returned", 20], ["they had left before it was agreed: given back", "closed", null, 20],
  ];
  for (const [name, state, deal, after] of steps) { await talk((await real(10)).id, state, deal); check(name, (await used()) === after, await used()); }
  const lost = await real(10);
  check("a yes that no talk has taken up yet counts", (await used()) === 30);
  await sql`UPDATE buzzy_approvals SET decided_at = now() - interval '2 hours' WHERE id = ${lost.id}`;
  check("an hour on, still in no talk, it was for terms that changed: given back", (await used()) === 20);
  await used();
  check("and never twice", (await used()) === 20 && (await pay(eve, 80)).state === "approved" && (await pay(eve, 1)).state === "waiting");
}

// ── offers and swaps ─────────────────────────────────────────────────────
for (const [kind, start, words] of [["offer", 10, /offer up to 10 things in 30 days/], ["swap", 5, /swap up to 5 things in 30 days/]] as const) {
  const fay = someone(kind);
  const q = await see(fay, (await ask(fay, kind)).id);
  check(`${kind}: the question says how many Always yes would mean`, words.test(q.alwaysSays), q.alwaysSays);
  await put(fay, { category: kind, rule: "auto" });
  const got = await Promise.all(Array.from({ length: start + 3 }, () => ask(fay, kind)));
  check(`${kind}: that many go ahead in thirty days, and then it asks`, got.filter((x) => x.state === "approved").length === start && (await line(fay, kind)).limit!.used === start, got.map((x) => x.state));
  await put(fay, { category: kind, most: start + 1 });
  check(`${kind}: one more is one more`, (await ask(fay, kind)).state === "approved" && (await ask(fay, kind)).state === "waiting");
}
{
  const gus = someone("gus");
  await put(gus, { upTo: 6 });
  const got = await Promise.all(Array.from({ length: 12 }, () => ask(gus, "offer")));
  check("a number on the scale can't be the way round it: ten offers, then it asks", got.filter((x) => x.state === "approved").length === 10, got.map((x) => x.state));
  await sql`INSERT INTO buzzy_approval_rules (user_id, category, rule) VALUES (${gus}, 'swap', 'auto')`;
  check("an Always yes to swaps from before keeps counting, up to the usual number", (await ask(gus, "swap")).state === "approved" && (await line(gus, "swap")).limit!.most === 5);
}

// ── what can be set ──────────────────────────────────────────────────────
{
  const hal = someone("hal");
  const wrong: Array<[Record<string, unknown>, string]> = [
    ...[0, -1, 501, 1.5, "10", null].map((most) => [{ category: "spend_honey", most }, "bad_most"] as [Record<string, unknown>, string]),
    [{ category: "offer", most: 101 }, "bad_most"], [{ category: "look_web", most: 5 }, "no_most"], [{ most: 5 }, "bad_category"], [{ category: "spend_honey", rule: "auto", most: 0 }, "bad_most"],
  ];
  const got = [];
  for (const [body, code] of wrong) { const r = await put(hal, body); if (r.status !== 400 || r.code !== code || !r.error) got.push([body, r]); }
  check("a number that can't be is refused in words, and changes nothing", !got.length && (await sql`SELECT 1 FROM buzzy_approval_rules WHERE user_id = ${hal}`).length === 0, got);
  const ok = await put(hal, { category: "spend_honey", rule: "auto", most: 500 });
  check("the most there is, is what the counter lets out in thirty days", ok.status === 200 && ok.rules.find((r) => r.category === "spend_honey")!.limit!.top === 500);
  await put(hal, { category: "swap", most: 3 });
  check("a number alone is no yes", (await line(hal, "swap")).rule === "ask" && (await line(hal, "swap")).limit!.most === 3 && (await ask(hal, "swap")).state === "waiting");
  check("the page says what the counter lets out, whatever is set", /at most 100 Honey Drops .*a day.* 500 in 30 days/i.test((await page(hal)).honeySays), (await page(hal)).honeySays);
  process.env.BZ_HIVE_HONEY = "";
  const off = await page(hal);
  check("switched off there is one plain sentence instead", off.honeySays === HONEY_OFF && !off.rules.some((r) => r.category === "spend_honey"));
  process.env.BZ_HIVE_HONEY = "on";
}

// ── a mode nobody can read ───────────────────────────────────────────────
{
  const ida = someone("ida");
  const q = await ask(ida, "offer");
  await put(ida, { category: "ask_hive", rule: "auto" });
  await sql.query("ALTER TABLE buzzy_privacy_mode DROP CONSTRAINT IF EXISTS buzzy_privacy_mode_mode_check");
  await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${ida}, 'vault')`;
  const yes = await A.answerAsk(sql, ida, q.id, "yes");
  check("a mode this version doesn't know is Lockdown: nothing leaves", (await ask(ida, "ask_hive")).state === "refused" && !yes.ok && yes.code === "lockdown", yes);
  check("what stays home goes on", (await ask(ida, "set_up")).state === "waiting");
  await sql`UPDATE buzzy_privacy_mode SET mode = 'advocate' WHERE user_id = ${ida}`;
  check("(in Advocate it goes)", (await ask(ida, "ask_hive")).state === "approved");
  // The same database, with only the mode out of reach.
  const down = ((s: TemplateStringsArray, ...v: unknown[]) => (s.join("?").includes("buzzy_privacy_mode") ? Promise.reject(new Error("connection lost")) : (sql as unknown as (...a: unknown[]) => Promise<unknown>)(s, ...v))) as unknown as Sql;
  Object.assign(down, { query: sql.query, transaction: sql.transaction });
  check("so is one that can't be read", (await A.askFirst(down, ida, { category: "ask_hive", title: "Shall I?", why: "", does: "t.do" })).state === "refused");
}

// ── keys for other agents ────────────────────────────────────────────────
{
  const joe = someone("joe");
  await grant((text, params) => sql.query(text, params ?? []), { userId: joe, amount: 1000, reason: "grant", ref: "test", idempotencyKey: "joe" });
  await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${joe}, 'Joe', 'joe@example.test', true, now(), now()) ON CONFLICT DO NOTHING`;
  const route = async (method: string, rest = "", body: Record<string, unknown> = {}, who = joe) => { const r = await K.hiveKeysRoute(sql, who, method, rest, body, new URLSearchParams()); return { status: r.status, body: r.body as any }; };
  const [one, two] = [(await route("POST", "", { name: "one" })).body, (await route("POST", "", { name: "two" })).body];
  const client = (key: string) => new HiveClient(doorHere(sql), async (what, body) => {
    const r = await hiveCounter(sql, { method: "POST", what, authorization: "Bearer " + key, signedIn: async () => null, body: async () => body });
    return { status: r.status, body: r.body as Record<string, unknown> };
  });
  const no = async (fn: () => Promise<unknown>) => { try { await fn(); return "let through"; } catch (e) { return e instanceof HiveNo ? e.code + ": " + e.message : String(e); } };
  const keys = async () => (await route("GET")).body.keys as Array<{ id: string; most: number; used: number }>;
  check("a new key has a most of its own, and the list says so", one.most === 100 && (await keys()).every((k) => k.most === 100 && k.used === 0) && (await route("GET")).body.honeyTop === 500, one);
  check("it can be changed there", (await route("PUT", one.id, { most: 30 })).body.most === 30 && (await keys())[0]!.most === 30 && (await keys())[1]!.most === 100);
  await client(one.key).getPasses(1); // The first visit is when its first Honey Drops come.
  const start = await honeyIn(sql, joe);
  await client(one.key).drawHoney(20);
  const said = await no(() => client(one.key).drawHoney(20));
  check("past it the server gives that key nothing, in words an agent knows", said.startsWith("honey_month_over: ") && /this key/.test(said) && /30/.test(said) && (await honeyIn(sql, joe)) === start - 20, said);
  check("what it took is on the list, on its own line", (await keys()).map((k) => k.used).join() === "20,0", await keys());
  const both = await Promise.all([no(() => client(one.key).drawHoney(10)), no(() => client(one.key).drawHoney(10))]);
  check("two at the same moment don't get past it together", both.filter((x) => x === "let through").length === 1, both);
  check("the other key still has its own", (await no(() => client(two.key).drawHoney(40))) === "let through");
  check("and the most for the whole wallet stands above all of them", (await no(() => client(two.key).drawHoney(40))).startsWith("honey_day_over"));
  await sql`UPDATE hive_honey_moves SET day = day - 30 WHERE account = ${joe}`;
  check("thirty days later there is room again", (await keys())[0]!.used === 0 && (await no(() => client(one.key).drawHoney(30))) === "let through");
  await route("PUT", two.id, { most: 0 });
  check("at 0 a key can look and talk, and pay nothing", (await no(() => client(two.key).drawHoney(1))).startsWith("honey_month_over") && (await client(two.key).getPasses(1)).length === 1);
  const wrong = [];
  for (const most of [-1, 501, 2.5, "9", null, undefined]) { const r = await route("PUT", one.id, { most }); if (r.status !== 400 || r.body.code !== "bad_most") wrong.push([most, r]); }
  check("a number that can't be is refused in words", !wrong.length && (await keys())[0]!.most === 30, wrong);
  check("nobody changes someone else's key", (await route("PUT", one.id, { most: 5 }, someone("kim"))).status === 404 && (await keys())[0]!.most === 30);
}

// ── undoing it ───────────────────────────────────────────────────────────
{
  const file = (p: string) => readFileSync(new URL("../migrations/" + p, import.meta.url), "utf8");
  const has = async () => (await sql<{ c: string }>`SELECT table_name || '.' || column_name AS c FROM information_schema.columns
    WHERE (table_name, column_name) IN (('buzzy_approval_rules', 'most'), ('buzzy_approvals', 'counts'), ('buzzy_hive_agent_keys', 'most_honey'), ('hive_honey_moves', 'by_key'))`).length;
  const pg = (await getPglite())!;
  await pg.exec(file("rollback/0113_buzzy_approval_limits.down.sql"));
  const none = await has();
  await pg.exec(file("0113_buzzy_approval_limits.sql"));
  await pg.exec(file("0113_buzzy_approval_limits.sql"));
  check("0113 can be undone, done and done again", none === 0 && (await has()) === 4, [none, await has()]);
}
await (await getPglite())?.close();
console.log(failed ? `\n${failed} failed` : "\nall ok");
process.exit(failed ? 1 : 0);
