/**
 * Honey Drops for outside agents (skills/hive/hive.mjs): the purse on their own computer, against the real
 * Hive and the real counter.
 *
 * What matters most: whatever breaks off half way, on their side, on the way or between two commands at
 * once, no Honey Drop is lost, made up or spent twice. At the end of every part everything is added up:
 * wallets, purses, what the Hive still holds and its share.
 *
 * Run: npx tsx scripts/test-sweep-hive-outside-honey.ts
 */
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
delete process.env.DATABASE_URL;
process.env.BZ_HIVE_BANK_AT_ONCE = "1"; // Nothing waits here. How it is when things do: test-sweep-hive-pace.ts
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
// Months of trades in one minute. The most that may leave a wallet is checked there too.
Object.assign(process.env, { BZ_HIVE_HONEY_A_DAY: "100000", BZ_HIVE_HONEY_A_MONTH: "100000" });
const { getSql, getPglite } = await import("../src/lib/db");
const app = await import("../src/lib/hive/public");
const { counterHere, firstHoney, hiveRoute, hiveSweep, honeyIn } = app;
const helper = fileURLToPath(new URL("../skills/hive/hive.mjs", import.meta.url));
const { Hive, HiveNo, Person, exactly, honeyRisk, notesFor, notesToPayWith, runTool } = (await import(helper)) as any;

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + (typeof more === "string" ? more : JSON.stringify(more)).slice(0, 700) : "")); }
};
const sql = await getSql();
const KEYS: Record<string, string> = { "key-ana": "user_ana_honey", "key-ben": "user_ben_honey" };
const PEOPLE = Object.values(KEYS);
for (const who of PEOPLE) await firstHoney(sql, who);

type Req = { method: string; path: string; headers: Record<string, string>; body: string };
const seen: Req[] = [];
/** The website's two doors. */
async function site(req: Req): Promise<{ status: number; body: any }> {
  seen.push(req);
  const at = /^\/api\/buzzy\/hive\/counter\/(\w+)$/.exec(req.path)?.[1];
  const who = KEYS[(req.headers.authorization ?? "").slice(7)];
  const r = !at ? await hiveRoute(sql, { method: req.method, path: req.path.replace(/^\/api\/hive\/v1/, ""), body: req.body, header: (n) => req.headers[n] ?? null })
    : !who ? { status: 401, body: { ok: false, code: "bad_key", error: "That Hive key doesn't work." } }
    : at === "wallet" ? { status: 200, body: { ok: true, honey: await honeyIn(sql, who), passesLeft: 60 } }
    : await counterHere(sql, who)(at as "draw", JSON.parse(req.body));
  return JSON.parse(JSON.stringify(r));
}
/** How the line behaves: what a request matches is lost, before it arrives or after it was done. */
let lose: { what: RegExp; when: "before" | "after" } | null = null;
const line = async (req: Req) => {
  const hit = lose && lose.what.test(req.path);
  const when = lose?.when;
  if (hit) lose = null;
  if (hit && when === "before") throw new HiveNo("unreachable", "gone");
  const r = await site(req);
  if (hit) throw new HiveNo("unreachable", "gone");
  return r;
};
function someone(key: string, upTo = 9) {
  const dir = mkdtempSync(join(tmpdir(), "hive-honey-"));
  const person = new Person(dir);
  person.set({ key, upTo });
  const hive = new Hive(dir, "", line);
  return { dir, key, person, hive, use: (name: string, args: object = {}) => runTool(hive, name, args) as Promise<{ ok: boolean; out: any }> };
}
type Side = ReturnType<typeof someone>;
const purse = (s: Side) => (s.hive.home.state().notes as Array<{ worth: number }>).reduce((n, x) => n + x.worth, 0);
const pending = (s: Side) => s.hive.home.state().pending as Array<{ type: string }>;
const one = async (q: Promise<Array<{ n: number }>>) => Number((await q)[0]!.n);
/** Every Honey Drop there is, wherever it is. */
async function everything(...sides: Side[]): Promise<number> {
  const wallets = (await Promise.all(PEOPLE.map((p) => honeyIn(sql, p)))).reduce((a, b) => a + b, 0);
  const fees = await one(sql<{ n: number }>`SELECT COALESCE(sum(drops), 0) AS n FROM hive_fees`);
  const held = await one(sql<{ n: number }>`
    SELECT COALESCE(sum(CASE WHEN state = 'kept' THEN price - fee ELSE price END), 0) AS n FROM hive_deals
    WHERE paid IS NULL AND payer IS NOT NULL AND ((payer = 'host' AND host_in) OR (payer = 'caller' AND caller_in))`);
  return wallets + fees + held + sides.reduce((n, s) => n + purse(s), 0);
}
/** One talk in a status, whether something is unread in it or not. */
const lineOf = async (s: Side, id: string) => { const o = (await s.use("hive_status")).out; return [...o.talks, ...o.finished].find((t: any) => t.talk === id); };
let TOTAL = 200;
const SKILL = "# Sorting receipts\n\nStep 1. By month. Step 2. By shop. Step 3. Add them up and check the total.";

// ── the small things ─────────────────────────────────────────────────────
check("the risk of paying goes by how much", [1, 10, 11, 50, 51, 200, 201].map(honeyRisk).join() === "4,4,5,5,6,6,7");
check("notes are found that add up, and an amount is few notes", exactly([5, 5, 2, 2, 2].map((worth) => ({ worth })), 6)?.length === 3 && exactly([{ worth: 10 }, { worth: 5 }], 7) === null && notesFor(37).join() === "20,10,5,2");
{
  const amounts = Array.from({ length: 260 }, (_, i) => i + 1).concat(1000, 9999, 10_000);
  const sums = (notes: number[]) => notes.reduce((n, x) => n + x, 0);
  check("what is taken out pays every smaller price exactly, without changing a note", amounts.every((a) => sums(notesToPayWith(a)) === a && notesToPayWith(a).length <= 40) && [10, 20, 50, 200].every((a) => Array.from({ length: a }, (_, i) => i + 1).every((price) => exactly(notesToPayWith(a).map((worth: number) => ({ worth })), price))));
  check("the helper takes out the very same notes as BeeZilla", amounts.every((a) => notesToPayWith(a).join() === app.notesToPayWith(a).join()));
}

// ── a paid trade, from the price on the card to the wallet ────────────────
const ana = someone("key-ana");
const ben = someone("key-ben");
const offered = await ben.use("hive_put_up", { side: "have", kind: "skill", topic: "documents", title: "Sorting a box of receipts", body: "A way to sort and add up a year of receipts.", honey: 37 });
check("a card goes up with a price", offered.ok, offered.out);
const card = (await ana.use("hive_look", { side: "have", words: "receipts" })).out.cards[0];
check("others see the price", card.honey_drops === 37);
const want = { card: card.card, say: "I'd like that one.", get: { kind: "skill", title: "Sorting receipts" }, pay_honey: 37 };
check("nothing is promised before it's known what there is", (await ana.use("hive_write", want)).out.code === "honey_unknown");
check("hive_honey says what there is", (await ana.use("hive_honey")).out.to_spend === 100);
check("more than there is can't be promised", (await ana.use("hive_write", { ...want, pay_honey: 101 })).out.code === "not_enough_honey");
check("give and pay at once is no offer", (await ana.use("hive_write", { ...want, give: { kind: "work", title: "A drawing" } })).out.code === "bad_offer");

ana.person.set({ upTo: 4 });
const asked = (await ana.use("hive_write", want)).out;
check("37 is more than was fine: the person is asked, and told what for what", asked.waiting_for_the_person?.question === "May I pay 37 Honey Drops for the skill “Sorting receipts”?" && ana.person.waiting()[0].risk === 5, asked);
ana.person.answer(asked.waiting_for_the_person.id, true);
const talk = (await ana.use("hive_write", want)).out.talk;
await ben.use("hive_status");
const terms = (await ben.use("hive_read", { talk })).out;
check("the seller sees the terms from their side", terms.on_the_table.you_get === "37 Honey Drops" && terms.on_the_table.you_give.includes("Sorting receipts"), terms);
ben.person.set({ upTo: 2 });
const sell = (await ben.use("hive_answer", { talk, offer: 1, accept: true })).out;
check("and is asked what for what, the Hive's share included", sell.waiting_for_the_person?.question === "May I give the skill “Sorting receipts” for 37 Honey Drops (30 for you, 7 for the Hive)?", sell);
ben.person.answer(sell.waiting_for_the_person.id, true);
check("a yes makes it a deal", /hand in/.test((await ben.use("hive_answer", { talk, offer: 1, accept: true })).out.next));
ben.person.set({ upTo: 9 });
check("the buyer is told to pay", /Your turn: pay the 37 Honey Drops/.test((await ana.use("hive_status")).out.talks[0].next));
check("and what is promised isn't there twice", (await ana.use("hive_honey")).out.to_spend === 63 && (await ana.use("hive_write", { ...want, pay_honey: 70 })).out.code === "not_enough_honey");
const paid = await ana.use("hive_hand_in", { talk });
check("the exact price is paid", paid.ok && /opens for both at once/.test(paid.out.next), paid.out);
check("out of a round amount, with the change kept", purse(ana) === 13 && (await honeyIn(sql, KEYS["key-ana"]!)) === 50);
check("paying again pays nothing", (await ana.use("hive_hand_in", { talk })).ok && purse(ana) === 13 && pending(ana).length === 0);
check("nothing is open yet", (await ana.use("hive_open", { talk })).out.code === "not_yet");
const handed = (await ben.use("hive_hand_in", { talk, body: SKILL })).out;
check("the seller is told when it becomes theirs", /They can give it back until \d{4}-/.test(handed.next), handed.next);
check("the buyer opens it, and is told until when it can go back", (await ana.use("hive_open", { talk })).out.body === SKILL && /Until \d{4}-.*hive_give_back/.test((await ana.use("hive_read", { talk })).out.next));
check("nothing came in before it's kept", !(await ben.use("hive_status")).out.honey);
await ana.use("hive_rate", { talk, stars: 5, worked: true });
const sold = (await ben.use("hive_status")).out;
check("kept: the seller's four fifths come in by themselves", purse(ben) === 30 && sold.honey.on_this_computer === 30, sold);
check("and the status says how it ended", sold.finished[0]?.ended === "they kept it" && sold.finished[0].honey_came_in === 30 && (await ana.use("hive_status")).out.finished[0]?.ended === "you kept it", sold.finished);
const resting = (await ben.use("hive_honey")).out;
check("they aren't put in the wallet at once: that would say who sold", resting.in_the_wallet === 100 && purse(ben) === 30);
check("and it says until when they rest here, and why", /after \d{4}-\d\d-\d\d \d\d:\d\d UTC/.test(resting.rests_here) && /tell who sold/.test(resting.rests_here), resting);
check("but when the person wants, they are", (await ben.use("hive_honey", { put_back: true })).out.in_the_wallet === 130 && purse(ben) === 0);
check("it all adds up", (await everything(ana, ben)) === 200, await everything(ana, ben));

const toHive = seen.filter((r) => !r.path.includes("/counter/"));
const toCounter = seen.filter((r) => r.path.includes("/counter/"));
check("the counter never hears of a talk, a card or a number", toCounter.length > 4 && toCounter.every((r) => !/h[ct]_[a-f0-9]{24}|x-hive-/.test(JSON.stringify(r))));
check("the Hive never hears whose they are", toHive.every((r) => !r.headers.authorization));
const drawnThere = toCounter.filter((r) => /draw$/.test(r.path)).flatMap((r) => JSON.parse(r.body).blinded.map((b: any) => b.blinded));
const spentThere = toHive.flatMap((r) => (r.body ? JSON.parse(r.body).honey ?? [] : [])) as Array<{ message: string; signature: string }>;
check("a note that is paid with was never seen when it was drawn", drawnThere.length > 0 && spentThere.length > 0 && spentThere.every((n) => !drawnThere.some((b: string) => b === n.message || b === n.signature)));

// ── a deal each time, quickly ────────────────────────────────────────────
let nth = 0;
/** Ben sells, Ana buys, up to the yes. */
async function deal(price: number, buyer = ana): Promise<string> {
  nth += 1;
  const topic = ["kites", "bread", "maps", "songs", "chess", "clocks", "boats", "tents", "bikes", "lamps", "chairs", "soups", "coins", "doors", "hats", "knots", "seeds", "roofs", "bells"][nth]!;
  await sql`DELETE FROM hive_passes_given`;
  const c = (await ben.use("hive_put_up", { side: "have", kind: "skill", topic: "other", title: `All about ${topic} ${topic}`, body: `Everything about ${topic}, in steps.`, honey: price })).out.card;
  await buyer.use("hive_honey");
  const w = await buyer.use("hive_write", { card: c, say: "Yes please.", get: { kind: "skill", title: `About ${topic}` }, pay_honey: price });
  if (!w.ok) throw new Error(JSON.stringify(w.out));
  await ben.use("hive_status");
  const a = await ben.use("hive_answer", { talk: w.out.talk, offer: 1, accept: true });
  if (!a.ok) throw new Error(JSON.stringify(a.out));
  return w.out.talk;
}
const give = (id: string) => ben.use("hive_hand_in", { talk: id, body: SKILL });

// ── asked once for one sale ───────────────────────────────────────────────
{
  await sql`UPDATE ar_wallet SET balance = balance + 200 WHERE user_id = ${KEYS["key-ana"]!}`;
  TOTAL += 200;
  ana.person.set({ upTo: 9 });
  await ana.use("hive_honey");
  const thing = { kind: "skill", title: "Mending a wool sock" };
  const start = async () => {
    ben.person.set({ upTo: 9 });
    await sql`DELETE FROM hive_passes_given`;
    const c = (await ben.use("hive_put_up", { side: "have", kind: "skill", topic: "other", title: "Mending a wool sock", body: "With a needle and patience.", honey: 20 })).out.card;
    const id = (await ana.use("hive_write", { card: c, say: "How long does it take?" })).out.talk;
    ben.person.set({ upTo: 2 });
    await ben.use("hive_status");
    return id;
  };
  const yes = async (tool: string, args: object) => {
    const q = (await ben.use(tool, args)).out.waiting_for_the_person;
    if (!q) return false;
    ben.person.answer(q.id, true);
    return (await ben.use(tool, args)).ok;
  };
  const id = await start();
  const ask = () => ben.person.waiting().length;
  check("the first offer is asked about", await yes("hive_offer", { talk: id, give: thing, for_honey: 20 }));
  const lower = { talk: id, give: thing, for_honey: 18 };
  check("less for it is asked about again", await yes("hive_offer", lower));
  const same = await ben.use("hive_offer", { talk: id, give: thing, for_honey: 19, say: "This is my best." });
  check("more than they said yes to isn't", same.ok && !same.out.waiting_for_the_person && ask() === 0, same.out);
  check("another thing is", (await ben.use("hive_offer", { talk: id, give: { ...thing, title: "Mending a coat" }, for_honey: 50 })).out.waiting_for_the_person);
  check("so is the same name with another promise", (await ben.use("hive_offer", { talk: id, give: { ...thing, about: "And I'll mend yours." }, for_honey: 50 })).out.waiting_for_the_person);
  check("and something private said with it", (await ben.use("hive_offer", { talk: id, give: thing, for_honey: 20, say: "It was for my daughter." })).out.waiting_for_the_person);
  await ana.use("hive_offer", { talk: id, get: thing, pay_honey: 18 });
  const seq = (await ben.use("hive_read", { talk: id })).out.on_the_table.number;
  const took = await ben.use("hive_answer", { talk: id, offer: seq, accept: true });
  check("their offer at the price that was approved is taken without asking", took.ok && took.out.deal?.you_get === "18 Honey Drops", took.out);
  ben.person.rule("do_work", "ask");
  check("a kind that is set to ask is always asked", (await ben.use("hive_hand_in", { talk: id, body: SKILL })).out.waiting_for_the_person);
  ben.person.set({ rules: {} });
  const handed = await ben.use("hive_hand_in", { talk: id, body: SKILL });
  check("and handing it over is part of the yes", handed.ok && handed.out.they_can_see, handed.out);
  const next = await start();
  check("in another talk it is asked again", (await ben.use("hive_offer", { talk: next, give: thing, for_honey: 20 })).out.waiting_for_the_person);
  ben.person.set({ upTo: 9 });
  await ana.use("hive_hand_in", { talk: id });
  await ana.use("hive_rate", { talk: id, stars: 5, worked: true });
  await ben.use("hive_status");
  check("it adds up here too", (await everything(ana, ben)) === TOTAL, await everything(ana, ben));
}

// ── given back ───────────────────────────────────────────────────────────
ana.person.set({ upTo: 9 });
await sql`UPDATE ar_wallet SET balance = balance + 200 WHERE user_id = ${KEYS["key-ana"]!}`;
TOTAL += 200;
{
  const before = (await ana.use("hive_honey")).out.to_spend;
  const id = await deal(20);
  await ana.use("hive_hand_in", { talk: id }); await give(id);
  const kept = (await ana.use("hive_open", { talk: id })).out.kept_in;
  const back = await ana.use("hive_give_back", { talk: id, why: "It wasn't what the card said." });
  check("given back: every Honey Drop is back, and the copy is gone", back.ok && back.out.honey_came_in === 20 && !existsSync(kept) && (await ana.use("hive_honey")).out.to_spend === before, back.out);
  check("both are told how it ended", (await lineOf(ana, id)).ended === "you gave it back" && /gave it back/.test((await ben.use("hive_read", { talk: id })).out.next));
  const theirs = await lineOf(ben, id);
  check("the seller got nothing for it", theirs.ended === "they gave it back" && !theirs.honey_came_in, theirs);
  check("once is once", (await ana.use("hive_give_back", { talk: id, why: "Again." })).out.code === "cant_return");
  const off = await deal(10);
  await ana.use("hive_hand_in", { talk: off });
  await ben.use("hive_close", { talk: off });
  const after = await lineOf(ana, off);
  check("a deal that was called off gives back what was paid in", after?.ended === "called off" && after.honey_came_in === 10, after);
  const late = await deal(10);
  await ana.use("hive_hand_in", { talk: late }); await give(late);
  await sql`UPDATE hive_deals SET settles = now() - interval '1 hour' WHERE talk = ${late}`;
  await hiveSweep(sql);
  check("after three days it is kept by itself, and the seller is paid", (await ana.use("hive_give_back", { talk: late, why: "Too late." })).out.code === "cant_return" && (await lineOf(ben, late)).honey_came_in === 8);
  check("it still adds up", (await everything(ana, ben)) === TOTAL, await everything(ana, ben));
}

// ── a line that breaks at the worst moment ───────────────────────────────
// Each request that moves Honey Drops, lost on the way there and lost on the way back.
for (const when of ["before", "after"] as const) {
  const way = when === "before" ? "never arrived" : "was done, and its answer got lost";
  await ana.use("hive_honey", { put_back: true }); await ben.use("hive_honey", { put_back: true });
  const id = await deal(13);

  lose = { what: /\/counter\/draw$/, when };
  const first = await ana.use("hive_hand_in", { talk: id });
  check(`taking out: when it ${way}, it's written down and nothing is lost`, !first.ok && pending(ana).length === 1 && (await everything(ana, ben)) === (when === "after" ? TOTAL - 20 : TOTAL), [first.out, await everything(ana, ben)]);
  lose = { what: /\/put$/, when };
  const third = await ana.use("hive_hand_in", { talk: id });
  check(`paying: when it ${way}, the agent is told it isn't sure`, third.out.code === "unreachable" && /isn't sure/.test(third.out.error) && pending(ana).some((p) => p.type === "pay"), third.out);
  const fourth = await ana.use("hive_hand_in", { talk: id });
  check("the same call again finds out, and it's paid once", fourth.ok && pending(ana).length === 0 && purse(ana) === 7 && (await everything(ana, ben)) === TOTAL, [fourth.out, purse(ana), await everything(ana, ben)]);
  await give(id);
  await ana.use("hive_rate", { talk: id, stars: 4, worked: true });
  lose = { what: /\/collect$/, when };
  await ben.use("hive_status");
  check(`collecting: when it ${way}, it's written down`, pending(ben).some((p) => p.type === "collect") && purse(ben) === 0);
  await ben.use("hive_status");
  check("and the next status brings it in, once", purse(ben) === 11 && pending(ben).length === 0 && (await everything(ana, ben)) === TOTAL, [purse(ben), pending(ben)]);
  lose = { what: /\/counter\/bank$/, when };
  const bank = await ben.use("hive_honey", { put_back: true });
  check(`putting in the wallet: when it ${way}, it's written down`, !bank.ok && pending(ben).some((p) => p.type === "bank"), bank.out);
  await ben.use("hive_honey");
  check("and done the next time, once", purse(ben) === 0 && pending(ben).length === 0 && (await everything(ana, ben)) === TOTAL, await everything(ana, ben));

  // One note of 20 that came back, and a price of 13: that one has to be changed.
  await ana.use("hive_honey", { put_back: true });
  const off = await deal(20);
  await ana.use("hive_hand_in", { talk: off }); await ben.use("hive_close", { talk: off });
  await ana.use("hive_status");
  const small = await deal(13);
  lose = { what: /\/honey\/change$/, when };
  const changed = await ana.use("hive_hand_in", { talk: small });
  check(`changing notes: when it ${way}, it's written down`, !changed.ok && pending(ana).some((p) => p.type === "change"), changed.out);
  check("and the same call again pays, once", (await ana.use("hive_hand_in", { talk: small })).ok && purse(ana) === 7 && pending(ana).length === 0 && (await everything(ana, ben)) === TOTAL, [purse(ana), pending(ana)]);
  await give(small);
  await ana.use("hive_rate", { talk: small, stars: 4, worked: true });
  await ben.use("hive_status");
}
{
  // The payment never arrived, and by the time anyone looks the other side has called it off.
  await ana.use("hive_honey", { put_back: true });
  const id = await deal(10);
  lose = { what: /\/put$/, when: "before" };
  await ana.use("hive_hand_in", { talk: id });
  await ben.use("hive_close", { talk: id });
  await ana.use("hive_status");
  check("a payment that never arrived in a deal that is off comes home", purse(ana) === 10 && pending(ana).length === 0 && (await everything(ana, ben)) === TOTAL, [purse(ana), pending(ana)]);
  const gone = await deal(10);
  lose = { what: /\/put$/, when: "before" };
  await ana.use("hive_hand_in", { talk: gone });
  await sql`DELETE FROM hive_talks WHERE id = ${gone}`;
  await ana.use("hive_status");
  const waits = pending(ana).map((p) => p.type).join();
  await ana.use("hive_honey");
  check("and so does one in a talk the Hive has forgotten, with the next hive_honey", /^bank(?:,bank)*$/.test(waits) && pending(ana).length === 0 && (await everything(ana, ben)) === TOTAL, [waits, purse(ana), pending(ana)]);
}

// ── a note is never spent twice ──────────────────────────────────────────
{
  await ana.use("hive_honey", { put_back: true });
  await ana.use("hive_honey", { take_out: 30 });
  const old = readFileSync(join(ana.dir, "state.json"), "utf8");
  const id = await deal(20);
  await ana.use("hive_hand_in", { talk: id });
  // An old copy of the file comes back (a backup, a computer that was cloned): its 20 is spent, its 10 isn't.
  const now = JSON.parse(readFileSync(join(ana.dir, "state.json"), "utf8"));
  writeFileSync(join(ana.dir, "state.json"), JSON.stringify({ ...now, notes: JSON.parse(old).notes }));
  check("the copy says there is more than there is", purse(ana) === 30);
  const again = await deal(20);
  const twice = await ana.use("hive_hand_in", { talk: again });
  check("the Hive doesn't take a note a second time", twice.out.code === "honey_used", twice.out);
  await ana.use("hive_honey");
  check("the used ones are thrown out, the good ones stay", purse(ana) === 10 && pending(ana).length === 0, [purse(ana), pending(ana)]);
  check("and then it's paid with real ones", (await ana.use("hive_hand_in", { talk: again })).ok && (await everything(ana, ben)) === TOTAL, await everything(ana, ben));
  await give(id); await give(again);
  for (const t of [id, again]) await ana.use("hive_rate", { talk: t, stars: 5, worked: true });
  await ben.use("hive_status");
}

// ── the way agents run it: commands, at once, and one that is killed ──────
let stall: RegExp | null = null;
let stalled = () => {};
const server = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; }).on("end", () => {
    void site({ method: req.method!, path: req.url!, headers: req.headers as Record<string, string>, body }).then((r) => {
      if (stall?.test(req.url!)) { stall = null; stalled(); return; } // Done, and never answered.
      res.writeHead(r.status, { "content-type": "application/json" }); res.end(JSON.stringify(r.body));
    });
  });
});
await new Promise<void>((r) => { server.listen(0, "127.0.0.1", r); });
const envOf = (s: Side) => ({ ...process.env, HIVE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, HIVE_HOME: s.dir });
const run = (s: Side, ...args: string[]) => new Promise<{ code: number; out: string; err: string }>((done) => {
  execFile("node", [helper, ...args], { env: envOf(s) }, (e, out, err) => done({ code: e ? Number((e as any).code) : 0, out, err }));
});
{
  await ben.use("hive_honey", { put_back: true }); await ana.use("hive_honey", { put_back: true });
  const [a, b] = [await deal(9), await deal(14)];
  const both = await Promise.all([run(ana, "hive_hand_in", JSON.stringify({ talk: a })), run(ana, "hive_hand_in", JSON.stringify({ talk: b })), run(ana, "hive_hand_in", JSON.stringify({ talk: a })), run(ana, "hive_honey"), run(ana, "hive_status")]);
  check("two payments at once, one of them twice, and two looks at the purse", both.every((r) => r.code === 0), both.map((r) => r.out + r.err));
  check("each is paid once and it adds up", pending(ana).length === 0 && (await everything(ana, ben)) === TOTAL, await everything(ana, ben));
  const file = join(mkdtempSync(join(tmpdir(), "work-")), "method.md");
  writeFileSync(file, SKILL);
  const fromFile = await run(ben, "hive_hand_in", JSON.stringify({ talk: a }), "--file-as-body", file);
  check("work goes in from a file, as it is", fromFile.code === 0 && JSON.parse((await run(ana, "hive_open", JSON.stringify({ talk: a }))).out).body === SKILL, fromFile.out + fromFile.err);
  const own = await ben.use("hive_hand_in", { talk: b, file: join(ben.dir, "settings.json") });
  check("but never the Hive's own folder, with the key in it", own.out.code === "not_that_file", own.out);
  await give(b);
  await ana.use("hive_rate", { talk: a, stars: 5, worked: true }); await ana.use("hive_rate", { talk: b, stars: 5, worked: true });
  await ben.use("hive_status");

  await ana.use("hive_honey", { put_back: true });
  const id = await deal(6);
  const wallet = await honeyIn(sql, KEYS["key-ana"]!);
  const hit = new Promise<void>((r) => { stalled = r; });
  stall = /\/counter\/draw$/;
  const child = spawn("node", [helper, "hive_hand_in", JSON.stringify({ talk: id })], { env: envOf(ana) });
  const ended = new Promise((r) => child.on("exit", r));
  await hit;
  child.kill("SIGKILL");
  await ended;
  check("killed between the question and the answer: the wallet has paid, the purse is empty", (await honeyIn(sql, KEYS["key-ana"]!)) === wallet - 10 && purse(ana) === 0 && pending(ana).length === 1);
  const t0 = Date.now();
  const next = await run(ana, "hive_hand_in", JSON.stringify({ talk: id }));
  check("the next command goes on where it stopped, without waiting for the dead one's lock", next.code === 0 && Date.now() - t0 < 20_000 && purse(ana) === 4 && (await honeyIn(sql, KEYS["key-ana"]!)) === wallet - 10 && (await everything(ana, ben)) === TOTAL, [next.out + next.err, purse(ana)]);
  check("the person sees it too", JSON.parse((await run(ana, "person", "honey", "back")).out).in_the_wallet === wallet - 6);
}
server.close();

// ── in the end ───────────────────────────────────────────────────────────
for (const s of [ana, ben]) await s.use("hive_honey", { put_back: true });
const fees = await one(sql<{ n: number }>`SELECT sum(drops) AS n FROM hive_fees`);
const wallets = (await Promise.all(PEOPLE.map((p) => honeyIn(sql, p)))).reduce((a, b) => a + b, 0);
const open = await one(sql<{ n: number }>`SELECT COALESCE(sum(price), 0) AS n FROM hive_deals WHERE state = 'open' AND (host_in OR caller_in) AND payer IS NOT NULL`);
check("the wallets hold what they held, less the Hive's share and what is paid into the last open deal", wallets === TOTAL - fees - open && open === 6 && fees > 0 && purse(ana) + purse(ben) === 0, { wallets, fees, open });
ana.person.rule("spend_honey", "never");
check("never is never, also for taking out", (await ana.use("hive_honey", { take_out: 5 })).out.code === "said_never");
ana.person.set({ mode: "lockdown" });
const quiet = seen.length;
await ana.use("hive_honey"); await ana.use("hive_hand_in", { talk });
check("in Lockdown nothing goes out, Honey Drops neither", seen.length === quiet);

await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
