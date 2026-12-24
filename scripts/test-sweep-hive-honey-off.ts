/**
 * Honey Drops on the Hive are switched off unless somebody switches them on (src/lib/hive/honeySwitch.ts), and off
 * means off: nothing leaves or enters a wallet through the Hive, nobody gets first Honey Drops, no door lets a
 * price past, BeeZilla never asks about one, and no screen shows one. Free trades and swaps go from start to
 * finish. What was under way when somebody switched them off comes back to whose it is.
 *
 * And with them on: only so many can leave one wallet in a day and in a month, whatever anybody said yes to.
 *
 * The database, the Hive, the counter, the approvals and the helper for outside agents are the real ones; a
 * stand-in model answers. Run: npx tsx scripts/test-sweep-hive-honey-off.ts
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
for (const k of ["BZ_RUNTIME", "BZ_HIVE_URL", "BZ_HIVE_KEY", "BZ_HIVE_FIRST_HONEY", "BZ_HIVE_HONEY", "BZ_HIVE_HONEY_A_DAY", "BZ_HIVE_HONEY_A_MONTH"]) delete process.env[k];
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, {
  BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: "1",
});
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/advocate");
const P = await import("../src/lib/buzzy/approvals");
const Hive = await import("../src/lib/hive/public");
const Side = await import("../src/lib/buzzy/hiveSide");
const { advocateRoute, setShare } = await import("../src/lib/buzzy/advocateShare");
const { gettingStartedRoute, startNote } = await import("../src/lib/buzzy/gettingStarted");
const { hiveCounter } = await import("../src/lib/buzzy/hiveCounter");
const { hivePersonRoute, hiveStatusForTalk, noteForTalk } = await import("../src/lib/buzzy/hivePerson");
const { listSkills, saveSkill } = await import("../src/lib/buzzy/skills");
const { HiveClient, HiveNo, counterHere, doorHere, hiveSweep, honeyIn, newMask } = Hive;
import type { CardDraft, Mask, Offer } from "../src/lib/hive/public";

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + (typeof more === "string" ? more : JSON.stringify(more)).slice(0, 600) : "")); }
};
const codeOf = async (fn: () => Promise<unknown>) => { try { await fn(); return "let through"; } catch (e) { return e instanceof HiveNo ? e.code : String(e); } };
/** One part of the check. Something thrown in it is a failure of that part, and the others still run. */
const part = async (name: string, fn: () => Promise<void>) => { console.log("\n" + name); try { await fn(); } catch (e) { check(name + ": ran to its end", false, e instanceof Error ? e.stack : String(e)); } };
const sql = await getSql();
const count = async (table: string, where = "true") => Number((await sql.query<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`))[0]!.n);
const honey = (on: boolean) => { if (on) process.env.BZ_HIVE_HONEY = "on"; else delete process.env.BZ_HIVE_HONEY; };
const TALKS_OF_HONEY = /honey|\bdrops?\b|wallet/i;
/** The one plain sentence. */
const OFF = /Honey Drops are switched off on the Hive for now/;

async function person(id: string, conversations: string[][] = []): Promise<string> {
  await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, true, now(), now())`, [id, "Quill Zanderby", `${id}@people.example`]);
  for (const [i, words] of conversations.entries()) {
    const s = `sess_${id}_${i}`;
    await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${s}, ${id}, ${"Weekly page " + (i + 1)})`;
    for (const w of words) await sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${id}, ${s}, 'user', ${w})`;
  }
  return id;
}
/** Honey Drops they have from the website, which have nothing to do with the Hive. */
const give = async (id: string, n: number) => { await sql`INSERT INTO ar_wallet (user_id, balance) VALUES (${id}, ${n}) ON CONFLICT (user_id) DO UPDATE SET balance = ${n}`; };
const client = (id: string) => new HiveClient(doorHere(sql), counterHere(sql, id));
const pass = async (id: string) => { await sql`DELETE FROM hive_passes_given WHERE account = ${id}`; return (await client(id).getPasses(1))[0]!; };
/** What a card costs. */
const cardPasses = async (id: string) => { await sql`DELETE FROM hive_passes_given WHERE account = ${id}`; return client(id).getPasses(Hive.LIMITS.passesPerCard); };
const round = (who: string) => A.advocateRound(sql, who);
const asks = (who: string) => P.waitingAsks(sql, who);
const yes = async (who: string) => { const a = (await asks(who))[0]!; return P.answerAsk(sql, who, a.id, "once"); };
const HAVE: CardDraft = { side: "have", kind: "skill", topic: "writing", title: "Minutes of a meeting in five lines", body: "Decisions first, then who does what.", tags: ["minutes"], terms: { free: true, honey: null, swap: null, open: false } };
const SKILL = "# Minutes in five lines\n\n## Steps\n1. Write down each decision.\n2. Put a name and a day behind each task.\n\n## Check\n- Would somebody who wasn't there know what to do?";
const goods = { goods: { kind: "skill" as const, title: "Minutes of a meeting in five lines", about: "" } };
const priced: Offer = { host: goods, caller: { honey: 20 } };
const wallets = async () => JSON.stringify([await sql`SELECT user_id, balance FROM ar_wallet ORDER BY 1`, await sql`SELECT user_id, delta FROM ar_wallet_entry ORDER BY id`]);

await part("The switch", async () => {
  const on = (v?: string) => Hive.honeyOn(v === undefined ? {} : { BZ_HIVE_HONEY: v });
  check("it is off when nobody said anything", !on() && !on(""));
  check("and for anything that isn't exactly the word", ["1", "true", "yes", "off", "0", "ON", "on!", "enabled"].every((v) => !on(v)));
  check("only 'on' switches them on", on("on") && on(" on "));
  check("everybody who asks the Hive is told", (await client("nobody").info() as { honey?: { on: boolean; says: string } }).honey?.on === false && OFF.test((await client("nobody").info() as unknown as { honey: { says: string } }).honey.says));
});

await part("The counter", async () => {
  const id = await person("cara_1");
  const ask = (what: string, method = "POST", body: Record<string, unknown> = {}) => hiveCounter(sql, { method, what, authorization: null, signedIn: async () => id, body: async () => body }) as Promise<{ status: number; body: any }>;
  const w = await ask("wallet", "GET");
  check("nobody gets first Honey Drops for coming here", w.status === 200 && w.body.honey === 0 && (await count("ar_wallet_entry")) === 0, w.body);
  check("nor for joining", (await Side.joinTheHive(sql, id)) === 0 && (await Hive.firstHoney(sql, id)).given === 0 && (await count("ar_wallet_entry")) === 0);
  await give(id, 500);
  const before = await wallets();
  const no = await codeOf(() => client(id).drawHoney(20));
  check("nothing is taken out of a wallet", no === "honey_off", no);
  const key = (await client(id).info()).keys.find((k) => k.for === "honey" && k.worth === 20)!;
  const fake = await ask("bank", "POST", { id: "made-up-0123456789abcdef", honey: [{ key: key.id, message: "x", signature: "AAAA" }], why: "sale" });
  check("nothing is put in, and it says why", fake.status === 403 && fake.body.code === "honey_off" && OFF.test(fake.body.error), fake);
  check("no wallet moved by a single one", (await wallets()) === before);
  check("passes are handed out as before", (await client(id).getPasses(2)).length === 2);
});

await part("The Hive's own door", async () => {
  const [s, b] = [await person("dora_1"), await person("emil_1")];
  await give(b, 500);
  const [host, caller] = [newMask(), newMask()];
  check("a card with a price isn't taken", (await codeOf(async () => client(s).putUp(newMask(), await cardPasses(s), { ...HAVE, terms: { free: true, honey: 15, swap: null, open: false } }))) === "honey_off");
  check("nor a need that would pay", (await codeOf(async () => client(s).putUp(newMask(), await cardPasses(s), { ...HAVE, side: "need", terms: { free: true, honey: 40, swap: null, open: true } }))) === "honey_off");
  const card = await client(s).putUp(host, await cardPasses(s), HAVE);
  check("a talk can't begin with a price", (await codeOf(async () => client(b).startTalk(newMask(), await pass(b), card.id, "Here is what I'd pay.", priced))) === "honey_off");
  const { talk } = await client(b).startTalk(caller, await pass(b), card.id, "May I have it?");
  check("and none can be put on the table", (await codeOf(() => client(b).offer(caller, talk.id, priced))) === "honey_off" && (await codeOf(() => client(s).offer(host, talk.id, priced))) === "honey_off");
  await client(s).offer(host, talk.id, { host: goods, caller: { nothing: true } }, "It's free.");
  await client(b).answer(caller, talk.id, "accept", 2);
  await client(s).putGoods(host, talk.id, { kind: "skill", body: SKILL });
  check("free goes through whole", (await client(b).goods(caller, talk.id)).goods.body === SKILL && (await client(b).keep(caller, talk.id, 5)).talk.deal?.state === "kept");
  const [m1, m2] = [newMask(), newMask()];
  const c2 = await client(s).putUp(m1, await cardPasses(s), { ...HAVE, terms: { free: false, honey: null, swap: "A way to plan a week", open: false } });
  const t2 = (await client(b).startTalk(m2, await pass(b), c2.id, "Mine for yours?", { host: goods, caller: { goods: { kind: "skill", title: "A way to plan a week", about: "" } } })).talk;
  await client(s).answer(m1, t2.id, "accept", 1);
  await client(b).putGoods(m2, t2.id, { kind: "skill", body: "# A way to plan a week\n\nMondays first, and one evening free." });
  await client(s).putGoods(m1, t2.id, { kind: "skill", body: SKILL });
  await client(b).openBoth(m2, t2.id); // Whoever handed in first has looked too, and that opens it for both.
  check("and so does a swap, at the same moment", (await client(s).goods(m1, t2.id)).goods.body.includes("Mondays first") && (await client(b).goods(m2, t2.id)).goods.body === SKILL);
  check("nobody's wallet knows of either", (await honeyIn(sql, b)) === 500 && (await count("ar_wallet_entry")) === 0 && (await count("hive_honey_moves")) === 0);
  await sql.query("DELETE FROM hive_talks"); await sql.query("DELETE FROM hive_cards");
});

const ANA = await person("ana_4417", [
  ["Make a one page infographic from this week's sales sheet", "again, but with fewer words", "make it simpler, still too much", "change the colours"],
  ["The weekly sales infographic please", "no, fewer numbers", "again"], ["Another weekly infographic from the sheet", "not like that, bigger"],
]);
const BEN = await person("ben_9083", [["Make an infographic from this spreadsheet, three numbers, one page"], ["Now the same infographic for March"], ["And one more infographic for the spring numbers"]]);
await part("Two people's BeeZillas, for free, from the idea to the end", async () => {
  await give(ANA, 300);
  for (const p of [ANA, BEN]) await setShare(sql, p, { share: 10 });
  await round(ANA); await round(BEN);
  const offer = (await asks(BEN))[0];
  check("what Ben is good at is offered for free, and the question says so", offer?.category === "offer" && /give it away for free/.test(offer.why), offer?.why);
  check("nothing in the question is about Honey Drops", !TALKS_OF_HONEY.test(JSON.stringify({ ...offer, honey: undefined, honeySays: offer?.honeySays || undefined })), offer);
  await yes(BEN); await round(BEN); await yes(ANA); await round(ANA); await round(BEN); await round(ANA);
  const take = (await asks(ANA))[0];
  check("Ana is asked whether to take it, and it is free", take?.category === "take_free" && take.honey === 0 && !TALKS_OF_HONEY.test(take.title + take.why), take);
  await yes(ANA); await round(ANA); await round(BEN); await round(ANA); await round(BEN);
  const got = (await listSkills(sql, ANA))[0];
  check("it changed hands, and is hers to use", got?.source === "hive" && got.active && got.paid === 0, got);
  check("the model was never told of a price", !model.asked.some((x) => TALKS_OF_HONEY.test(x.prompt)), model.asked.find((x) => TALKS_OF_HONEY.test(x.prompt))?.prompt.match(/.{80}(?:honey|drops?|wallet).{80}/i)?.[0]);
  const said = (await sql<{ says: string }>`SELECT says FROM buzzy_advocate_log`).map((x) => x.says).join(" | ");
  check("nor was either of them", !TALKS_OF_HONEY.test(said), said);
  const talk = [await hiveStatusForTalk(sql, ANA), await hiveStatusForTalk(sql, BEN), await noteForTalk(sql, ANA)];
  check("nor does BeeZilla say anything of them in Talk", talk[0] && !TALKS_OF_HONEY.test(JSON.stringify(talk)), talk);
  check("no wallet moved", (await honeyIn(sql, ANA)) === 300 && (await count("ar_wallet_entry")) === 0 && (await count("hive_honey_moves")) === 0);
});

await part("A swap between two BeeZillas", async () => {
  const [eva, finn] = [await person("eva_1"), await person("finn_1")];
  await saveSkill(sql, finn, { title: "Seating plans that work", about: "Who sits where, in ten minutes", body: "# Seating plans that work\n\n## Steps\n1. Put the ones who must sit together first.\n2. Then those who mustn't.\n3. Fill up the rest.\n4. Read it out loud once and move whoever makes you frown.\n\n## What goes wrong\n- Two people who both like to lead at one small table: put a quiet one between them.\n- A table of strangers: give each of them one person they have met before.\n- Children far from the door: seat them where they can leave without climbing over anybody.\n\n## Check\n- Does everybody know somebody at their table?\n- Can whoever needs it get out quickly?", source: "yours", topic: "planning", words: "seating table guests" });
  const out = await A.askForGoal(sql, eva, { side: "have", words: "menus for a party of forty guests", swap: "Seating plans that work" });
  check("she offers hers for one thing", out.ok && !out.goal.limits.free && out.goal.limits.honey === null && out.goal.limits.swap === "Seating plans that work", out);
  const q = (await asks(eva))[0]!;
  check("the question says what she'd get, and that it isn't free", /something of theirs for it: “Seating plans that work”/.test(q.why) && !/for free/.test(q.why) && q.risk === 6 && !TALKS_OF_HONEY.test(q.title + q.why), q.why);
  await yes(eva); await round(eva);
  await A.askForGoal(sql, finn, { side: "need", words: "menus for a party of forty guests" });
  await round(finn); await round(eva); await round(finn);
  const swap = (await asks(finn))[0];
  check("he is asked for his, with every word that would leave", swap?.category === "swap" && swap.leaves[0]!.text.includes("mustn't"), swap);
  await yes(finn); await round(finn); await round(eva); await round(finn); await round(eva); await round(finn);
  check("each has the other's", (await listSkills(sql, eva)).some((s) => s.source === "hive" && s.title === "Seating plans that work") && (await listSkills(sql, finn)).some((s) => s.source === "hive" && /menus/i.test(s.title)), [await listSkills(sql, eva), await listSkills(sql, finn), (await A.talksOf(sql, finn)).map((t) => [t.state, t.outcome])]);
});

await part("A price nobody can ask for", async () => {
  const id = await person("gina_1");
  for (const side of ["have", "need"] as const) {
    const out = await A.askForGoal(sql, id, { side, words: "a weekly plan for a small shop", honey: 25 });
    check(`${side === "have" ? "selling" : "paying"}: said no to, in a sentence`, !out.ok && out.code === "honey_off" && OFF.test(out.error), out);
  }
  const page = await hivePersonRoute(sql, id, "POST", "goals", { side: "have", words: "a weekly plan for a small shop", honey: 25 }, new URLSearchParams());
  check("on the page too", page.status === 409 && (page.body as { code: string }).code === "honey_off");
  check("nothing was asked or put up by that", (await asks(id)).length === 0 && (await count("buzzy_advocate_goals", `user_id = '${id}'`)) === 0);
  const direct = await P.askFirst(sql, id, { category: "spend_honey", title: "Shall I pay?", why: "", does: "advocate.go", honey: 5 });
  check("and no question about paying can come up, whoever asks it", direct.state === "refused" && (await asks(id)).length === 0);
  await P.approvalsRoute(sql, id, "PUT", "rules", { category: "spend_honey", rule: "auto", upTo: 9 }, new URLSearchParams());
  const standing = [];
  for (const more of [{ honey: 1 }, { honey: 50 }, { honey: 5, each: true }, { honey: 5, dedupe: "talk:1:1" }]) standing.push((await P.askFirst(sql, id, { category: "spend_honey", title: "Shall I pay?", why: "", does: "advocate.go", ...more })).state);
  check("no standing yes pays either, small or asked each time", standing.join() === "refused,refused,refused,refused" && (await count("buzzy_approvals", `user_id = '${id}'`)) === 0, standing);
  const other = await Promise.all(P.CATEGORIES.filter((c) => c.id !== "spend_honey").map((c) => P.askFirst(sql, id, { category: c.id, title: "Shall I?", why: "", does: "advocate.go", honey: 5 }).then(() => c.id, () => "")));
  check("and a price can't come in as another kind of thing", !other.some(Boolean) && (await count("buzzy_approvals", `user_id = '${id}'`)) === 0, other);
  const rules = (await P.approvalsRoute(sql, id, "GET", "", {}, new URLSearchParams())).body as { honeyOff: string; rules: Array<{ category: string; says: string }> };
  check("in place of paying the page gets the one sentence", OFF.test(rules.honeyOff) && (await sql`SELECT 1 FROM buzzy_approval_rules WHERE user_id = ${id} AND category = 'spend_honey' AND rule = 'auto'`).length === 1);
  check("Privacy and approvals doesn't list paying, and says nothing of a price", !rules.rules.some((r) => r.category === "spend_honey") && !rules.rules.some((r) => TALKS_OF_HONEY.test(r.says) || /price/.test(r.says)), rules.rules);
});

await part("What the screens are told", async () => {
  const id = await person("hana_1");
  await give(id, 80);
  const hive = (await hivePersonRoute(sql, id, "GET", "", {}, new URLSearchParams())).body as { honey: { wallet: number | null; off?: string } };
  check("the Hive page: no wallet, and the one sentence", hive.honey.wallet === null && OFF.test(hive.honey.off ?? ""), hive.honey);
  const keys = (await hivePersonRoute(sql, id, "GET", "keys", {}, new URLSearchParams())).body as { honey?: boolean };
  check("keys for other agents: they can't spend any", keys.honey === false);
  const share = (await advocateRoute(sql, id, "GET", "", {}, new URLSearchParams())).body as { pillars: Array<{ says: string }> };
  check("what BeeZilla works on: nothing about earning honey", !TALKS_OF_HONEY.test(JSON.stringify(share.pillars)), share.pillars);
  const start = (await gettingStartedRoute(sql, id, "GET", "", {}, new URLSearchParams())).body as { honeyOn?: boolean; steps: Array<{ id: string; asks: Array<{ q: string; a: string }> }> };
  const asked = start.steps.find((s) => s.id === "hive")!.asks;
  check("getting started: told that they are off, and that everything there is free or a swap", start.honeyOn === false && asked.some((x) => OFF.test(x.a) && /free/.test(x.a) && /swap/.test(x.a)) && !asked.some((x) => /pay each other|earns them/.test(x.a)), asked);
  check("and so is the model that answers there", !/or for Honey Drops/.test(startNote("hive", "what is this", "website") ?? "") && OFF.test(startNote("hive", "what is this", "website") ?? ""));
  const done = (await gettingStartedRoute(sql, id, "PUT", "", { done: true }, new URLSearchParams())).body as { honey: { given: number } | null };
  check("finishing brings none", !done.honey?.given && (await honeyIn(sql, id)) === 80, done.honey);
  const js = readFileSync(new URL("../public/buzzy/hive.js", import.meta.url), "utf8") + readFileSync(new URL("../public/buzzy/privacy-page.js", import.meta.url), "utf8") + readFileSync(new URL("../public/buzzy/getting-started.js", import.meta.url), "utf8");
  check("and the pages read it", /honey\.off/.test(js) && /body\.honey === false/.test(js) && /honeyOn === false/.test(js));
});

await part("Another agent, with the helper", async () => {
  const ID = await person("iris_1");
  await give(ID, 200);
  const helper = fileURLToPath(new URL("../skills/hive/hive.mjs", import.meta.url));
  const H = (await import(helper)) as any;
  const site = async (req: { method: string; path: string; headers: Record<string, string>; body: string }) => {
    const at = /^\/api\/buzzy\/hive\/counter\/(\w+)$/.exec(req.path)?.[1];
    const r = at ? await hiveCounter(sql, { method: req.method, what: at, authorization: null, signedIn: async () => ID, body: async () => JSON.parse(req.body || "{}") })
      : await Hive.hiveRoute(sql, { method: req.method, path: req.path.replace(/^\/api\/hive\/v1/, ""), body: req.body, header: (n) => req.headers[n] ?? null });
    return JSON.parse(JSON.stringify(r));
  };
  const dir = mkdtempSync(join(tmpdir(), "hive-off-"));
  new H.Person(dir).set({ key: "k", upTo: 9 });
  const hive = new H.Hive(dir, "", site);
  const use = async (name: string, args: object = {}) => (await H.runTool(hive, name, args)) as { ok: boolean; out: any };
  const says = (r: { ok: boolean; out: unknown }) => !r.ok && OFF.test(JSON.stringify(r.out));
  const card = { side: "have", kind: "skill", topic: "documents", title: "Sorting a box of receipts", body: "A way to sort and add up a year of receipts." };
  const sold = await use("hive_put_up", { ...card, honey: 37 });
  check("a card with a price: a clear sentence", says(sold), sold);
  // The person asked about everything isn't asked about something that can't happen either.
  new H.Person(dir).set({ upTo: 0 });
  const quiet = await use("hive_put_up", { ...card, honey: 37 });
  check("before its person is asked anything", says(quiet) && hive.home.questions().length === 0, quiet);
  new H.Person(dir).set({ upTo: 9 });
  const wallet = await use("hive_honey");
  check("hive_honey says it, and shows no amount to spend", wallet.ok && OFF.test(JSON.stringify(wallet.out)) && !("to_spend" in wallet.out), wallet);
  check("taking some out: the same", says(await use("hive_honey", { take_out: 20 })) && (await honeyIn(sql, ID)) === 200);
  const free = await use("hive_put_up", { ...card, free: true, honey: 0 });
  check("a free card goes up, also from an agent that writes 0 for no price", free.ok && !!free.out.card, free);
  const theirs = await client(ANA).putUp(newMask(), await cardPasses(ANA), HAVE);
  const pay = await use("hive_write", { card: theirs.id, say: "I'd like that one.", get: { kind: "skill", title: HAVE.title }, pay_honey: 10 });
  check("paying in a talk: the same sentence", says(pay), pay);
  const swap = await use("hive_write", { card: theirs.id, say: "May I have that one?", get: { kind: "skill", title: HAVE.title } });
  check("asking for it free works", swap.ok && !!swap.out.talk, swap);
});

await part("Switched off in the middle", async () => {
  for (const t of ["hive_talks", "hive_cards", "buzzy_advocate_goals", "buzzy_advocate_talks", "buzzy_approvals", "ar_wallet_entry"]) await sql.query(`DELETE FROM ${t}`);
  const [seller, buyer] = [await person("jon_1"), await person("kim_1")];
  await give(seller, 0); await give(buyer, 100);
  honey(true);
  const all = async () => (await honeyIn(sql, seller)) + (await honeyIn(sql, buyer)) + Number((await sql<{ n: number }>`SELECT COALESCE(sum(worth), 0) AS n FROM buzzy_advocate_purse WHERE kind = 'note'`)[0]!.n);
  const deal = async (price: number, upTo: "agreed" | "paid" | "ready" | "kept"): Promise<{ host: Mask; caller: Mask; id: string }> => {
    const [host, caller] = [newMask(), newMask()], [s, b] = [client(seller), client(buyer)];
    const card = await s.putUp(host, await cardPasses(seller), { ...HAVE, terms: { free: false, honey: price, swap: null, open: false } });
    const { talk } = await b.startTalk(caller, await pass(buyer), card.id, "I'd like it.", { host: goods, caller: { honey: price } });
    await s.answer(host, talk.id, "accept", 1);
    if (upTo !== "agreed") await Side.payIn(sql, buyer, b, caller, talk.id, price);
    if (upTo === "ready" || upTo === "kept") await s.putGoods(host, talk.id, { kind: "skill", body: SKILL + "\n" + talk.id });
    if (upTo === "kept") await b.keep(caller, talk.id, 5);
    return { host, caller, id: talk.id };
  };
  const agreed = await deal(10, "agreed"), paid = await deal(20, "paid"), back = await deal(10, "ready"), stays = await deal(10, "ready"), kept = await deal(10, "kept");
  const open = [newMask(), newMask()] as const;
  const shown = await client(seller).putUp(open[0], await cardPasses(seller), { ...HAVE, title: "Only for a price", terms: { free: false, honey: 15, swap: null, open: false } });
  const t = (await client(buyer).startTalk(open[1], await pass(buyer), shown.id, "What about this?", { host: goods, caller: { honey: 15 } })).talk;
  const mixed = await client(seller).putUp(newMask(), await cardPasses(seller), { ...HAVE, title: "Free or for a price", terms: { free: true, honey: 15, swap: null, open: false } });
  honey(false);

  const visit = await client(buyer).visit(await pass(buyer));
  const around = (await client(buyer).cards(visit, {})).cards;
  check("a card that only has a price isn't shown any more, and one that is free too is shown without its price", !around.some((c) => c.id === shown.id) && around.find((c) => c.id === mixed.id)?.terms.honey === null, around.map((c) => [c.title, c.terms]));
  check("a price that lay on the table can't be accepted, only declined", (await codeOf(() => client(seller).answer(open[0], t.id, "accept", 1))) === "honey_off" && (await client(seller).answer(open[0], t.id, "decline", 1)).talk.offer === null);
  check("what was agreed can't be paid any more", (await codeOf(() => Side.payIn(sql, buyer, client(buyer), agreed.caller, agreed.id, 10))) === "honey_off");
  check("nor handed over for what was paid in", (await codeOf(() => client(seller).putGoods(paid.host, paid.id, { kind: "skill", body: SKILL }))) === "honey_off");
  await hiveSweep(sql);
  const off = (await client(buyer).talk(paid.caller, paid.id)).talk.deal!;
  check("a deal that was paid and not delivered is called off, at once", off.state === "void" && off.owed === 20, off);
  await Side.collectFrom(sql, buyer, client(buyer), paid.caller, paid.id, 20, "back");
  await client(buyer).giveBack(back.caller, back.id, "It isn't what I needed.");
  await Side.collectFrom(sql, buyer, client(buyer), back.caller, back.id, 10, "back");
  check("what had changed hands can still be given back, within its three days", (await client(buyer).talk(back.caller, back.id)).talk.deal?.state === "returned");
  await client(buyer).keep(stays.caller, stays.id, 5);
  for (const d of [stays, kept]) await Side.collectFrom(sql, seller, client(seller), d.host, d.id, 8, "sale");
  await Side.settleMoney(sql, buyer); await Side.settleMoney(sql, seller);
  await Side.bankWhatIsDue(sql, buyer, client(buyer), true); await Side.bankWhatIsDue(sql, seller, client(seller), true);
  check("everybody has what is theirs: the buyer all but two sales, the seller those two", (await honeyIn(sql, buyer)) === 80 && (await honeyIn(sql, seller)) === 16 && (await all()) === 96, [await honeyIn(sql, buyer), await honeyIn(sql, seller), await all()]);
  check("nothing is left behind", (await count("buzzy_advocate_purse", "kind IN ('note', 'pending')")) === 0);
  check("and the door is shut behind it", (await codeOf(() => client(buyer).drawHoney(5))) === "honey_off");

  // A request whose answer was lost: they did leave the wallet, so the same request still gets its notes.
  honey(true);
  let lost: Parameters<InstanceType<typeof HiveClient>["resumeDraw"]>[0] | null = null;
  const late = await deal(5, "agreed");
  await client(buyer).drawHoney(5, async (r) => { lost = r; });
  honey(false);
  const again = await client(buyer).resumeDraw(lost!);
  check("an answer that was lost can still be asked for", again.length > 0 && (await honeyIn(sql, buyer)) === 75);
  check("but it can't pay with them: a note that is out already is no way round the switch", (await codeOf(() => client(buyer).putHoney(late.caller, late.id, again))) === "honey_off");
  await client(buyer).bankHoney("home-again-0123456789", again, "back");
  check("and goes home", (await honeyIn(sql, buyer)) === 80);
});

await part("Switched off while two BeeZillas are at it", async () => {
  for (const t of ["hive_talks", "hive_cards", "buzzy_advocate_goals", "buzzy_advocate_talks", "buzzy_approvals"]) await sql.query(`DELETE FROM ${t}`);
  const [lea, max] = [await person("lea_1"), await person("max_1")];
  honey(true);
  await A.askForGoal(sql, max, { side: "have", words: "menus for a party of forty guests", honey: 30 });
  await yes(max); await round(max);
  await A.askForGoal(sql, lea, { side: "need", words: "menus for a party of forty guests" });
  await round(lea); await round(max); await round(lea);
  const q = (await asks(lea))[0]!;
  check("(there is a question about paying)", q?.category === "spend_honey" && q.honey === 30, q);
  await P.approvalsRoute(sql, lea, "PUT", "rules", { category: "spend_honey", rule: "auto" }, new URLSearchParams());
  honey(false);
  const late = await P.answerAsk(sql, lea, q.id, "yes");
  check("a yes to it does nothing, and says why", !late.ok && OFF.test(late.error), late);
  check("it isn't waiting any more", (await asks(lea)).length === 0 && ((await P.approvalsRoute(sql, lea, "GET", "next", {}, new URLSearchParams())).body as { ask: unknown }).ask === null);
  await round(max); await round(lea); await round(max); await round(lea);
  const his = (await A.goalsOf(sql, max))[0]!;
  check("what he sold is off the Hive, and he is told; it isn't given away instead", his.state === "stopped" && OFF.test(his.outcome) && (await count("hive_cards", "side = 'have' AND status = 'open'")) === 0 && (await count("hive_deals")) === 0, [his.state, his.outcome]);
  check("nobody paid, whatever was said yes to for good", (await count("hive_honey_moves", `account IN ('${lea}', '${max}')`)) === 0 && (await honeyIn(sql, lea)) === (await honeyIn(sql, max)));
  check("her need stays up, without a price", (await A.goalsOf(sql, lea))[0]!.state === "on" && (await count("hive_cards", "side = 'need' AND status = 'open'")) === 1);

  honey(true);
  await A.askForGoal(sql, max, { side: "have", words: "menus for a party of fifty guests", honey: 20 });
  await yes(max); await round(max);
  await sql`UPDATE buzzy_advocate_goals SET looked_at = NULL WHERE user_id = ${lea}`;
  await round(lea); await round(max); await round(lea); await round(lea);
  const talk = (await A.talksOf(sql, lea)).find((x) => x.state === "dealt");
  check("(with a standing yes she agreed by herself)", !!talk);
  honey(false);
  await round(max); await round(lea); await round(max); await round(lea);
  const ended = (await A.talkById(sql, lea, talk!.id))!;
  check("agreed and not paid: called off on both sides, with the reason", ended.state === "done" && OFF.test(ended.outcome) && (await count("hive_deals", "state = 'open'")) === 0 && (await count("hive_honey_moves", `account = '${lea}'`)) === 0, [ended.state, ended.outcome]);
});

await part("Asked about while they were on, answered after", async () => {
  const id = await person("olga_1");
  honey(true);
  await A.askForGoal(sql, id, { side: "have", words: "menus for a party of sixty guests", honey: 30 });
  const q = (await asks(id))[0]!;
  check("(there is a question about offering it for a price)", q?.category === "offer" && /Honey Drops/.test(q.why), q);
  honey(false);
  const up = await count("hive_cards");
  await yes(id); await round(id); await round(id);
  const g = (await A.goalsOf(sql, id))[0]!;
  check("a yes to that puts nothing up, and gives nothing away", (await count("hive_cards")) === up && g.state === "stopped" && OFF.test(g.outcome), [g.state, g.outcome]);
});

await part("With them on: only so many in a day and a month", async () => {
  honey(true);
  check("the usual most", Hive.honeyMost({}).day === 100 && Hive.honeyMost({}).month === 500);
  check("a deployment can say another, and nonsense changes nothing", Hive.honeyMost({ BZ_HIVE_HONEY_A_DAY: "40", BZ_HIVE_HONEY_A_MONTH: "90" }).day === 40 && Hive.honeyMost({ BZ_HIVE_HONEY_A_DAY: "lots", BZ_HIVE_HONEY_A_MONTH: "-3" }).day === 100 && Hive.honeyMost({ BZ_HIVE_HONEY_A_MONTH: "-3" }).month === 500);
  const id = await person("nora_1");
  await give(id, 5000);
  await client(id).drawHoney(60);
  check("past the day's most nothing leaves", (await codeOf(() => client(id).drawHoney(50))) === "honey_day_over" && (await honeyIn(sql, id)) === 4940);
  await client(id).drawHoney(40);
  check("up to it, it does", (await honeyIn(sql, id)) === 4900 && (await codeOf(() => client(id).drawHoney(1))) === "honey_day_over");
  const two = await Promise.all([1, 2].map(async (d) => { await sql`UPDATE hive_honey_moves SET day = day - ${d}::int WHERE account = ${id}`; return d; }));
  const both = await Promise.all([client(id).drawHoney(100).then(() => 1, () => 0), client(id).drawHoney(100).then(() => 1, () => 0)]);
  check("two at the same moment don't get past it together", two.length === 2 && both[0]! + both[1]! === 1 && (await honeyIn(sql, id)) === 4800);
  for (let d = 0; d < 3; d += 1) { await sql`UPDATE hive_honey_moves SET day = day - 1 WHERE account = ${id}`; await client(id).drawHoney(100); }
  await sql`UPDATE hive_honey_moves SET day = day - 1 WHERE account = ${id}`;
  check("nor past the month's, on a new day", (await codeOf(() => client(id).drawHoney(10))) === "honey_month_over" && (await honeyIn(sql, id)) === 4500);
  await sql`UPDATE hive_honey_moves SET day = day - 30 WHERE account = ${id}`;
  check("thirty days later it does again", (await client(id).drawHoney(10)).length > 0);
  honey(false);
});


model.close();
await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
