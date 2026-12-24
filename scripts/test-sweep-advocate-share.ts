/**
 * The share of AI use BeeZilla may spend on its own (src/lib/buzzy/advocateShare.ts): a ceiling that
 * holds, spread over the month, out of the person's way, and nothing at all before they choose.
 *
 * A stand-in model answers on a local port. Run: npx tsx scripts/test-sweep-advocate-share.ts
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts

let answers: string[] = [];
const seen: Array<{ auth: string; body: { model: string; messages: Array<{ role: string; content: string }> } }> = [];
const model = createServer(async (req, res) => {
  let text = "";
  for await (const c of req) text += c;
  if (!req.url?.endsWith("/chat/completions")) { res.statusCode = 404; return res.end("{}"); }
  seen.push({ auth: String(req.headers.authorization ?? ""), body: JSON.parse(text) });
  const content = answers.shift() ?? '{"ok": true}';
  if (content === "LIMIT") { res.statusCode = 429; return res.end('{"error":{"message":"You exceeded your current quota, please check your plan and billing details.","code":"insufficient_quota"}}'); }
  if (content === "FAIL") { res.statusCode = 400; return res.end('{"error":{"message":"no"}}'); }
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ id: "x", model: JSON.parse(text).model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } }));
});
await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
const port = (model.address() as AddressInfo).port;
Object.assign(process.env, { BZ_CHAT_BASE_URL: `http://127.0.0.1:${port}/v1`, BZ_CHAT_KEY: "house-key", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "free", BZ_FREE_MODELS: "stand-in", BZ_ALLOW_LOCAL_AI_KEY_URL: "1" });

const { getSql, getPglite } = await import("../src/lib/db");
const S = await import("../src/lib/buzzy/advocateShare");
const { withLlmOverride } = await import("../src/lib/buzzy/llm");
const { withUsageTurn } = await import("../src/lib/buzzy/usageLedger");
const { saveKey } = await import("../src/lib/buzzy/userKeys");
const { readModelPrefs } = await import("../src/lib/buzzy/modelPrefs");

let failed = 0;
const check = (name: string, ok: unknown, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};
const sql = await getSql();
const put = (user: string, body: Record<string, unknown>) => S.advocateRoute(sql, user, "PUT", "", body, new URLSearchParams());
const get = async (user: string) => (await S.advocateRoute(sql, user, "GET", "", {}, new URLSearchParams())).body as Record<string, any>;
const think = (user: string, asked = false) => S.advocateThinks(sql, user, { system: "s", user: "u", asked });

// ── the words and the sums ───────────────────────────────────────────────
check("the six choices, and only 0 has a warning", S.CHOICES.map((c) => c.share).join() === "0,3,7,10,15,20" && !!S.CHOICES[0]!.warning && S.CHOICES.slice(1).every((c) => !c.warning));
check("nothing is recommended", !JSON.stringify(S.CHOICES).toLowerCase().includes("recommend"));
check("three pillars", S.PILLARS.map((p) => p.id).join() === "efficiency,security,opportunity");
check("a share is that part of the month", S.callsFor(10, 3000) === 300 && S.callsFor(3, 3000) === 90 && S.callsFor(0, 3000) === 0);
check("generous keeps 15 of its 20 for the person and gives 5", S.callsFor(20, 3000) === 450);
check("however big the plan, there is a roof", S.callsFor(15, 300_000) === S.MOST_CALLS);
const d = (s: string) => new Date(s + "T12:00:00Z");
check("a month starts on the first, or on the day the plan starts over", S.periodOf(d("2026-12-24"), null).start === "2026-12-01" && S.periodOf(d("2026-12-24"), 15).start === "2026-12-15" && S.periodOf(d("2026-12-10"), 15).start === "2026-11-15");
check("a 31st in a short month is its last day", S.periodOf(d("2027-02-28"), 31).start === "2027-02-28" && S.periodOf(d("2027-02-27"), 31).start === "2027-01-31");
check("the share is spread out, three days ahead", S.pacedBy(310, d("2026-12-01"), null) === 40 && S.pacedBy(310, d("2026-12-10"), null) === 130);
check("in the last three days all that is left may go", S.pacedBy(310, d("2026-12-28"), null) === 310 && S.pacedBy(310, d("2026-12-12"), 15) === 310);

// ── nothing before they choose ───────────────────────────────────────────
const ANA = "user_ana";
let v = await get(ANA);
check("a new person has chosen nothing, and nothing runs", v.share === 0 && v.chosen === false && v.status === "off");
let t = await think(ANA);
check("no thought is had for them", !t.ok && seen.length === 0);
t = await think(ANA, true);
check("what they ask for themselves still happens", t.ok && seen.length === 1);
check("a share that isn't one of the six is refused", (await put(ANA, { share: 5 })).status === 400 && (await put(ANA, { share: "" })).status === 400 && (await put(ANA, {})).status === 400);
await put(ANA, { share: 0 });
v = await get(ANA);
check("0 can be a choice, and then it says so", v.chosen === true && v.status === "off" && /You chose 0/.test(v.says));

// ── a ceiling that holds ─────────────────────────────────────────────────
v = (await put(ANA, { share: 3 })).body as Record<string, any>;
check("3% of the free plan's month", v.use.allowed === 90 && v.status === "working" && v.use.says === "Up to 90 small AI calls a month.");
seen.length = 0;
t = await think(ANA);
check("then it thinks, on BeeZilla's AI", t.ok && seen[0]!.auth === "Bearer house-key" && (await get(ANA)).use.calls === 1);
await sql`UPDATE buzzy_advocate_use SET calls = 89 WHERE user_id = ${ANA}`;
await put(ANA, { renewsOn: null });
await sql`UPDATE buzzy_advocate_use SET calls = 90 WHERE user_id = ${ANA}`;
seen.length = 0;
t = await think(ANA);
check("at the limit it stops before a call is made", !t.ok && t.code === "no_share_left" && seen.length === 0 && /share for this month/.test(t.says), JSON.stringify(t));
await sql`UPDATE buzzy_advocate_use SET calls = 0 WHERE user_id = ${ANA}`;
const room = (await S.allowanceFor(sql, ANA)).left;
await sql`UPDATE buzzy_advocate_use SET calls = ${room - 2} WHERE user_id = ${ANA}`;
seen.length = 0;
const many = await Promise.all(Array.from({ length: 8 }, () => think(ANA)));
check("eight at once with room for two: two", many.filter((m) => m.ok).length === 2 && seen.length === 2, `${many.filter((m) => m.ok).length} of ${seen.length}`);
await sql`UPDATE buzzy_advocate_use SET calls = 0 WHERE user_id = ${ANA}`;

// ── out of the person's way ──────────────────────────────────────────────
await sql`INSERT INTO bz_usage (user_id, scope, units, ms, status) SELECT ${ANA}, 'inference', 1, 0, 'ok' FROM generate_series(1, 70)`;
t = await think(ANA);
check("when they use most of their day themselves, it waits", !t.ok && /stays out of the way/.test(t.says));
await sql`DELETE FROM bz_usage WHERE user_id = ${ANA}`;
await put(ANA, { paused: true });
check("paused means paused", !(await think(ANA)).ok && (await get(ANA)).status === "paused");
await put(ANA, { paused: false });
await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${ANA}, 'lockdown')`;
check("Lockdown means nothing by itself", !(await think(ANA)).ok && (await get(ANA)).status === "lockdown");
await sql`DELETE FROM buzzy_privacy_mode WHERE user_id = ${ANA}`;

// ── the right AI, booked to the right person ─────────────────────────────
const BEN = "user_ben";
await put(BEN, { share: 10 });
seen.length = 0;
await withLlmOverride({ baseUrl: "http://127.0.0.1:1/v1", apiKey: "anas-own-key" }, () => withUsageTurn({ userId: ANA, turnId: "ana-turn" }, () => think(BEN)));
check("work for Ben woken inside Ana's turn never uses Ana's key", seen.length === 1 && seen[0]!.auth === "Bearer house-key");
const booked = await sql<{ user_id: string }>`SELECT user_id FROM bz_usage_ledger WHERE turn_id IS NOT NULL ORDER BY id DESC LIMIT 1`;
check("and is booked to Ben", booked[0]?.user_id === BEN);
const own = await saveKey(sql, BEN, { provider: "custom", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "bens-own-key-123", model: "bens-model" });
check("a key of their own can be saved here", own.ok, JSON.stringify(own));
seen.length = 0;
t = await think(BEN);
check("then it is their own AI and their own model", t.ok && seen[0]!.auth === "Bearer bens-own-key-123" && seen[0]!.body.model === "bens-model");
check("an own AI nobody measured yet counts as a small month", (await get(BEN)).use.allowed === 60);
const cost = await sql<{ code: string; units: number; total_tokens: number }>`SELECT code, units, total_tokens FROM bz_usage WHERE user_id = ${BEN} ORDER BY id DESC LIMIT 1`;
check("each thought is on the usage list, with its tokens", cost[0]?.code === "advocate" && Number(cost[0].total_tokens) === 120);
await sql`UPDATE bz_usage SET cost_usd = 0.5 WHERE user_id = ${BEN} AND code = 'advocate'`;
check("and counts toward the person's own monthly budget", (await readModelPrefs(sql, BEN)).spentCents >= 50);

// ── answers that can't be read, and failures ─────────────────────────────
seen.length = 0;
answers = ["Sure! Here is my thinking…", 'Of course: ```json\n{"a": 1}\n```'];
t = await think(BEN);
check("an answer that isn't JSON is asked for once more", t.ok && t.json.a === 1 && seen.length === 2);
answers = ["no", "still no"];
t = await think(BEN);
check("and then it is a failure, not a guess", !t.ok && t.code === "unreadable");
const before = Number((await sql<{ n: number }>`SELECT COALESCE(sum(units), 0) AS n FROM bz_usage WHERE user_id = ${BEN} AND status = 'ok'`)[0]!.n);
answers = ["FAIL", "FAIL", "FAIL", "FAIL"];
t = await think(BEN);
const after = Number((await sql<{ n: number }>`SELECT COALESCE(sum(units), 0) AS n FROM bz_usage WHERE user_id = ${BEN} AND status = 'ok'`)[0]!.n);
check("a call that failed costs the person's plan nothing", !t.ok && t.code === "model_failed" && after === before);
answers = [];

// ── what it did ──────────────────────────────────────────────────────────
await S.tellWhat(sql, BEN, "looked", "Looked for a faster way to make infographics.");
check("what it did is there to read, for its own person only", (await get(BEN)).lately[0]?.says.startsWith("Looked") && (await get(ANA)).lately.length === 0);
let woken = "";
S.onWake((u) => { woken = u; });
check("'Look now' wakes it", (await S.advocateRoute(sql, BEN, "POST", "now", {}, new URLSearchParams())).status === 200 && woken === BEN);
check("but not when it may not work", (await S.advocateRoute(sql, "user_new", "POST", "now", {}, new URLSearchParams())).status === 409);
check("a wrong address or method is said", (await S.advocateRoute(sql, BEN, "DELETE", "", {}, new URLSearchParams())).status === 405 && (await S.advocateRoute(sql, BEN, "GET", "x", {}, new URLSearchParams())).status === 404);

// ── an AI plan of their own: what it can spare ───────────────────────────
const { limitReached } = await import("../src/lib/buzzy/llm");
const err = (status: number, words: string) => Object.assign(new Error(words), { status });
check("a plan that is used up is told from a limit that passes",
  limitReached(err(402, "Payment required")) === "plan" && limitReached(err(429, "You exceeded your current quota, please check your plan and billing details. insufficient_quota")) === "plan"
  && limitReached(err(429, "You exceeded your current quota. Please retry in 20s. RequestsPerMinute")) === "moment" && limitReached(err(429, "you've reached your weekly usage limit")) === "moment" && limitReached(err(429, "Too many requests")) === "moment"
  && limitReached(err(500, "quota")) === null && limitReached(err(401, "bad key")) === null);

const at = (s: string) => new Date(s + "T12:00:00Z");
check("their day known: little at first, most of it near the end, all of it in the last three days",
  S.pacedBy(300, at("2026-12-20"), 15, true) === 22 && S.pacedBy(300, at("2027-01-04"), 15, true) < 90 && S.pacedBy(300, at("2027-01-10"), 15, true) > 200 && S.pacedBy(300, at("2027-01-12"), 15, true) === 300);

const person = async (name: string, more: Record<string, unknown> = {}) => {
  await put(name, { share: 10, renewsOn: 1, ...more });
  await saveKey(sql, name, { provider: "custom", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "own-key-of-" + name, model: "theirs" });
  return name;
};
/** `n` turns of their own, a day, for the `days` before `end`. */
const used = (name: string, n: number, days: number, end: Date) => sql`
  INSERT INTO bz_usage (user_id, scope, units, ms, status, created_at) SELECT ${name}, 'inference', 1, 0, 'ok', ${end.toISOString()}::timestamptz - (d || ' days')::interval - interval '30 hours'
  FROM generate_series(0, ${days - 1}::int) d, generate_series(1, ${n}::int)`;
const mid = at("2026-12-16");
const cal = await person("user_cal"), dot = await person("user_dot", { planSize: "medium" });
await used(cal, 5, 28, mid); await used(dot, 5, 28, mid);
const [c1, d1] = [await S.allowanceFor(sql, cal, mid), await S.allowanceFor(sql, dot, mid)];
check("somebody with room left: BeeZilla works, on a share of the plan and not of what they used", c1.status === "working" && c1.allowed === 60 && d1.allowed === 100, JSON.stringify([c1.status, c1.allowed, d1.allowed]));
await used(cal, 40, 28, mid);
const c2 = await S.allowanceFor(sql, cal, mid);
check("using much more doesn't give it more: it stays away and says why", c2.allowed === 60 && c2.status === "resting" && /leaves it to you/.test(c2.says) && /about how much you pay/.test(c2.says), JSON.stringify(c2));
await put(cal, { planSize: "huge" });
check("a big plan has room for the same use", (await S.allowanceFor(sql, cal, mid)).status === "working");
await put(cal, { planSize: "medium" });
check("a middling one hasn't", /about all of your AI plan/.test((await S.allowanceFor(sql, cal, mid)).says));
await sql`INSERT INTO bz_usage_ledger (user_id, turn_id, kind, model, prompt_tokens, completion_tokens, cost_usd, status, attempt, call_index, occurred_at)
  SELECT ${cal}, 'c' || n, 'model_call', 'm', 1, 1, 0.002, 'ok', 0, 0, ${mid.toISOString()}::timestamptz - (n % 28 || ' days')::interval FROM generate_series(1, 100) n`;
check("when their calls have a price it goes by the money: many small ones are not a full plan", (await S.allowanceFor(sql, cal, mid)).status === "working");
await sql`UPDATE bz_usage_ledger SET cost_usd = 0.3 WHERE user_id = ${cal}`;
check("and few dear ones are", (await S.allowanceFor(sql, cal, mid)).status === "resting");

const eve = await person("user_eve", { planSize: "small" });
seen.length = 0;
t = await think(eve);
check("a plan of up to $20 is left alone, and it says so in a sentence", !t.ok && seen.length === 0 && /small one/.test(t.says) && !(await S.worksByItself(sql, eve)));
check("what they ask for still happens", (await think(eve, true)).ok && seen.length === 1);
v = await get(eve);
check("and no number of calls is promised", v.use.allowed === 0 && v.use.says === "" && v.planSize === "small" && v.own === true);

const fay = await person("user_fay", { planSize: "large", renewsOn: null });
answers = Array(4).fill("LIMIT");
t = await think(fay, true);
check("their provider says the plan is used up: it is kept", !t.ok && (await sql`SELECT 1 FROM buzzy_advocate WHERE user_id = ${fay} AND limited_at IS NOT NULL AND limited_whole`).length === 1);
seen.length = 0; answers = [];
t = await think(fay);
check("then BeeZilla makes no call by itself", !t.ok && seen.length === 0 && /limit was reached/.test(t.says), JSON.stringify(t));
t = await S.advocateThinks(sql, fay, { system: "s", user: "u", asked: true, byItself: true });
check("nor for what they asked for while they aren't there", !t.ok && seen.length === 0);
const day = new Date(Date.now() + 25 * 3_600_000);
check("without a day it is over after a day", (await S.allowanceFor(sql, fay, day)).status === "working");
await put(fay, { renewsOn: new Date(Date.now() + 5 * 86_400_000).getUTCDate() });
check("with one, when the plan starts over, and it names the day", /starts over on \d+ [A-Z]/.test((await S.allowanceFor(sql, fay, day)).says) && (await S.allowanceFor(sql, fay, new Date(Date.now() + 5.9 * 86_400_000))).status === "working", (await S.allowanceFor(sql, fay, day)).says);
await saveKey(sql, fay, { provider: "custom", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "another-key-of-fay", model: "theirs" });
check("another key is another plan", (await S.allowanceFor(sql, fay)).status === "working");
await put(ANA, { share: 3 });
answers = Array(4).fill("LIMIT");
await think(ANA, true);
answers = [];
check("a limit on BeeZilla's own key is not theirs", (await sql`SELECT 1 FROM buzzy_advocate WHERE user_id = ${ANA} AND limited_at IS NOT NULL`).length === 0);

// ── what they may say, and needn't ───────────────────────────────────────
v = await get(ANA);
check("nothing said is where everybody starts", v.planSize === null && v.cares === null && v.sizes.length === 4 && v.caresAbout.length === 2);
check("what matters more is kept, and can be taken back", ((await put(ANA, { cares: "price" })).body as any).cares === "price" && ((await put(ANA, { cares: null })).body as any).cares === null);
check("anything else is refused", (await put(ANA, { cares: "both" })).status === 400 && (await put(ANA, { planSize: "tiny" })).status === 400);
const g = async (who: string) => { await put(who, { share: 20 }); return get(who); };
const [mine, theirs] = [await g(ANA), await g(BEN)];
const saysAt20 = (x: Record<string, any>) => x.choices.find((c: any) => c.share === 20).says as string;
check("Generous says that a quarter helps new people only where it does", /helps new people/.test(saysAt20(mine)) && mine.use.gave === 150 && mine.pillars.length === 4 && /can't be passed on/.test(saysAt20(theirs)) && theirs.use.gave === 0 && theirs.pillars.length === 3);

model.close();
await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
