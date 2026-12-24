/**
 * Generous (src/lib/buzzy/generous.ts): a quarter of a Generous share really goes to new people, it is never
 * more than was given, nobody's own AI key is ever used for it, and nobody can farm it.
 *
 * A stand-in model answers on a local port. Run: npx tsx scripts/test-sweep-generous.ts
 */
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
delete process.env.DATABASE_URL;

let fails = false;
const seen: string[] = [];
const model = createServer(async (req, res) => {
  let text = "";
  for await (const c of req) text += c;
  if (!req.url?.endsWith("/chat/completions")) { res.statusCode = 404; return res.end("{}"); }
  seen.push(String(req.headers.authorization ?? ""));
  if (fails) { res.statusCode = 400; return res.end('{"error":{"message":"no"}}'); }
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify({ id: "x", model: JSON.parse(text).model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: '{"ok": true}' } }], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } }));
});
await new Promise<void>((r) => model.listen(0, "127.0.0.1", r));
const port = (model.address() as AddressInfo).port;
Object.assign(process.env, { BZ_CHAT_BASE_URL: `http://127.0.0.1:${port}/v1`, BZ_CHAT_KEY: "house-key", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "free", BZ_FREE_MODELS: "stand-in", BZ_ALLOW_LOCAL_AI_KEY_URL: "1" });

const { getSql, getPglite } = await import("../src/lib/db");
const S = await import("../src/lib/buzzy/advocateShare");
const G = await import("../src/lib/buzzy/generous");
const { workFor } = await import("../src/lib/buzzy/advocateWorker");
const { saveKey } = await import("../src/lib/buzzy/userKeys");
const { setPlan, unitsInWindow } = await import("../src/lib/buzzy/entitlements");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more !== "" ? " — " + JSON.stringify(more) : "")); }
};
const sql = await getSql();
const put = (user: string, body: Record<string, unknown>) => S.advocateRoute(sql, user, "PUT", "", body, new URLSearchParams());
const get = async (user: string) => (await S.advocateRoute(sql, user, "GET", "", {}, new URLSearchParams())).body as Record<string, any>;
const think = (user: string, more: Record<string, unknown> = {}) => S.advocateThinks(sql, user, { system: "s", user: "u", ...more });
const account = async (id: string, { days = 1, verified = true } = {}) => {
  await sql`INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES (${id}, 'N', ${id + "@example.com"}, ${verified}, now() - ${days}::int * interval '1 day', now())`;
  return id;
};
const pool = async () => (await sql<{ given: number; used: number; helped: number }>`SELECT COALESCE(sum(given), 0)::int AS given, COALESCE(sum(used), 0)::int AS used, COALESCE(sum(helped), 0)::int AS helped FROM bz_generous_pool`)[0]!;
const fill = (n: number) => sql`INSERT INTO bz_generous_pool AS p (day, given) VALUES (CURRENT_DATE, ${n}) ON CONFLICT (day) DO UPDATE SET given = p.given + ${n}`;
const fullDay = (who: string) => sql`INSERT INTO bz_usage (user_id, scope, units, ms, status) VALUES (${who}, 'inference', 100, 0, 'ok')`;
const calls = async (who: string) => Number((await get(who)).use.calls);

// ── giving ───────────────────────────────────────────────────────────────
const GIA = await account("user_gia", { days: 200 });
await put(GIA, { share: 15 });
check("at 15 nothing is given", !(await S.giveForToday(sql, GIA)) && (await get(GIA)).gives === null);
await put(GIA, { share: 20 });
check("before the first gift it claims nothing", /You gave nothing yet this month/.test((await get(GIA)).gives.says));
check("a day's quarter goes into the pool: 5 of the 20 points of a free plan's day", (await S.giveForToday(sql, GIA)) && (await pool()).given === 5, await pool());
check("and comes off their own day", (await unitsInWindow(GIA, "inference")) === 5);
check("once a day", !(await S.giveForToday(sql, GIA)) && (await pool()).given === 5);
check("nobody helped yet: it says that", (await get(GIA)).gives.says === "This month you gave 5 small AI calls to new people. Nobody has needed them yet.", (await get(GIA)).gives);
check("the 15 that are for them are still theirs", (await get(GIA)).use.allowed === 450 && (await calls(GIA)) === 0);

const giver = async (id: string, set: () => Promise<unknown>) => { await account(id, { days: 200 }); await put(id, { share: 20 }); await set(); return S.giveForToday(sql, id); };
check("not on a day they need themselves", !(await giver("g_busy", () => fullDay("g_busy"))));
check("not while paused", !(await giver("g_paused", () => put("g_paused", { paused: true }))));
check("not in Lockdown", !(await giver("g_locked", () => sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES ('g_locked', 'lockdown')`)) && /stands still/.test((await get("g_locked")).gives.says));
check("never from a key of their own", !(await giver("g_own", () => saveKey(sql, "g_own", { provider: "custom", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "their-own-key-1", model: "m" }))) && (await get("g_own")).gives === null);
process.env.BZ_RUNTIME = "local";
check("nor on a computer, where there is nobody to give to", !(await giver("g_here", async () => {})) && (await get("g_here")).gives === null);
delete process.env.BZ_RUNTIME;
check("none of these put anything in", (await pool()).given === 5);
await account("g_worker", { days: 200 });
await put("g_worker", { share: 20 });
await sql`UPDATE buzzy_advocate SET lease = 'l', lease_until = now() + interval '5 minutes' WHERE user_id = 'g_worker'`;
await workFor(sql, "g_worker", "l");
check("the worker gives by itself", (await pool()).given === 10, await pool());

// ── helping somebody new ─────────────────────────────────────────────────
const NEW = await account("user_new");
seen.length = 0;
check("at 0 nothing runs for them, gifts or not", !(await think(NEW)).ok && seen.length === 0 && (await pool()).used === 0);
await put(NEW, { share: 3 });
check("once they chose, it says who pays for the start", (await get(NEW)).status === "working" && /what other people gave/.test((await get(NEW)).says));
check("the first thought is a gift: it costs neither their day nor their share", (await think(NEW)).ok && seen[0] === "Bearer house-key" && (await unitsInWindow(NEW, "inference")) === 0 && (await calls(NEW)) === 0 && (await pool()).used === 1);
check("a person is counted once, however many calls", (await think(NEW)).ok && (await pool()).helped === 1 && (await pool()).used === 2);
check("the giver reads it, in numbers only", (await get(GIA)).gives.says === "This month you gave 5 small AI calls to new people. All gifts together helped 1 new person get started.", (await get(GIA)).gives.says);
await fullDay(NEW);
check("when their own day is full, a gift still carries on", (await think(NEW)).ok && (await think(NEW, { asked: true })).ok && (await think(NEW, { asked: true, byItself: true })).ok && (await pool()).used === 5);
await put(NEW, { paused: true });
check("paused is paused", !(await think(NEW)).ok && (await pool()).used === 5);
await put(NEW, { paused: false });

const NEW2 = await account("user_new2");
await put(NEW2, { share: 3 });
fails = true;
await think(NEW2);
fails = false;
check("a call that failed goes back, and nobody counts as helped by it", (await pool()).used === 5 && (await pool()).helped === 1, await pool());

// ── who doesn't get any ──────────────────────────────────────────────────
await fill(1000);
const gets = async (id: string, how: { days?: number; verified?: boolean } = {}, set: () => Promise<unknown> = async () => {}) => { await account(id, how); await put(id, { share: 3 }); await set(); return G.poolHas(sql, id); };
check("somebody new gets ten a day", (await gets("n_plain")) === 10);
check("not after a month", (await gets("n_old", { days: 31 })) === 0);
check("not with an address nobody confirmed", (await gets("n_unconfirmed", { verified: false })) === 0);
check("not on a paid plan", (await gets("n_paid", {}, () => setPlan("n_paid", "starter"))) === 0);
check("not with an AI key of their own", (await gets("n_key", {}, () => saveKey(sql, "n_key", { provider: "custom", baseUrl: `http://127.0.0.1:${port}/v1`, apiKey: "their-own-key-2", model: "m" }))) === 0);
check("not somebody who gives", (await gets("n_giver", {}, () => put("n_giver", { share: 20 }))) === 0);
check("not an account that isn't there", (await G.poolHas(sql, "user_nobody")) === 0 && !(await G.poolPays(sql, "user_nobody")));

// ── limits that hold ─────────────────────────────────────────────────────
const take = (who: string, n: number) => Promise.all(Array.from({ length: n }, () => G.poolPays(sql, who))).then((l) => l.filter(Boolean).length);
check("fifteen at once for one person: ten", (await take("n_plain", 15)) === G.NEW_PERSON.aDay);
await sql`UPDATE buzzy_advocate_use SET calls = 0 WHERE user_id = 'n_plain' AND month LIKE 'pool:%'`;
await sql`UPDATE buzzy_advocate_use SET calls = 38 WHERE user_id = 'n_plain' AND month = 'pool'`;
check("forty in all, whatever the day", (await take("n_plain", 5)) === 2 && (await G.poolHas(sql, "n_plain")) === 0);
seen.length = 0;
await think("n_plain");
check("then their own share goes on", seen.length === 1 && (await calls("n_plain")) === 1);
const used = (await pool()).used;
process.env.BZ_GENEROUS_A_DAY = String(used + 1);
await account("n_a"); await account("n_b");
check("everybody together has a roof for the day", (await take("n_a", 3)) + (await take("n_b", 3)) === 1);
process.env.BZ_GENEROUS_A_DAY = "0";
check("0 turns it off", (await G.poolHas(sql, "n_b")) === 0);
delete process.env.BZ_GENEROUS_A_DAY;
await sql`UPDATE bz_generous_pool SET given = used + 2`;
check("never more than was given", (await take("n_b", 6)) === 2 && (await pool()).given === (await pool()).used);
await sql`UPDATE bz_generous_pool SET day = CURRENT_DATE - 61, given = given + 50`;
check("a gift nobody used in two months is let go", (await G.poolHas(sql, "n_b")) === 0);

// ── no names, on either side ─────────────────────────────────────────────
const columns = (await sql<{ c: string }>`SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'bz_generous_pool' ORDER BY 1`).map((r) => r.c).join();
check("the pool holds numbers per day and nothing about anybody", columns === "day,given,helped,used", columns);
check("getting started asks the pool only when somebody's own day is used up", /quota\.code === "quota_exhausted" && !!pageNote && \(await poolPays\(/.test(readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8")));

model.close();
await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
