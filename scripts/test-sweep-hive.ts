/**
 * The Hive (src/lib/hive), end to end on the real schema: cards, talks, deals, Honey Drops, and the
 * promise that nothing in it says whose anything is.
 *
 * Run: npx tsx scripts/test-sweep-hive.ts
 */
import { readFileSync } from "node:fs";
delete process.env.DATABASE_URL;
process.env.BZ_HIVE_BANK_AT_ONCE = "1"; // Nothing waits here. How it is when things do: test-sweep-hive-pace.ts
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
const { getSql, getPglite } = await import("../src/lib/db");
const {
  HiveClient, HiveNo, counterHere, doorHere, firstHoney, goodsPrint, hiveRoute, hiveSweep, honeyIn, newMask, notesToPayWith, sayOffer, feeOf, priceOf, LIMITS,
} = await import("../src/lib/hive/public");
import type { Answer, CardDraft, Change, Mask, Offer, Resumable } from "../src/lib/hive/public";

let failed = 0;
const check = (name: string, ok: unknown, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};
const no = async (name: string, code: string, fn: () => Promise<unknown>) => {
  try { await fn(); check(name, false, "it was let through"); } catch (e) {
    check(name, e instanceof HiveNo && e.code === code, e instanceof HiveNo ? e.code + ": " + e.message : String(e));
  }
};

const sql = await getSql();
const ANA = "user_ana_4417";
const BEN = "user_ben_9083";
const door = doorHere(sql);
const ana = new HiveClient(door, counterHere(sql, ANA));
const ben = new HiveClient(door, counterHere(sql, BEN));

// ── the schema keeps the promise ─────────────────────────────────────────
const ACCOUNT_SIDE = new Set(["hive_passes_given", "hive_honey_moves"]);
const columns = await sql<{ table_name: string; column_name: string }>`
  SELECT table_name, column_name FROM information_schema.columns WHERE table_name LIKE 'hive\\_%' ORDER BY 1, 2`;
const tables = [...new Set(columns.map((c) => c.table_name))];
check("the Hive has its own tables", tables.length >= 14, tables.join(", "));
const names = columns.filter((c) => /user|account|email|owner|install|device|session|person|\bip\b|address|agent/.test(c.column_name) && !ACCOUNT_SIDE.has(c.table_name));
check("no table of the Hive's names an account, except the counter's two", names.length === 0, JSON.stringify(names));
const crossing = columns.filter((c) => ACCOUNT_SIDE.has(c.table_name) && /mask|token|card|talk|deal|goods|visit|host|caller/.test(c.column_name));
check("and those two name nothing on the Hive", crossing.length === 0, JSON.stringify(crossing));
const exact = await sql<{ table_name: string; column_name: string }>`
  SELECT table_name, column_name FROM information_schema.columns
  WHERE table_name LIKE 'hive\\_%' AND data_type LIKE 'timestamp%'`;
check("no exact time is kept of who did what when", exact.every((c) => ["hive_keys", "hive_visits", "hive_talks", "hive_deals"].includes(c.table_name)), JSON.stringify(exact));
const front = readFileSync(new URL("../src/lib/hive/hive.nitro.ts", import.meta.url), "utf8") + readFileSync(new URL("../src/lib/hive/server.ts", import.meta.url), "utf8");
const code = front.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
check("the front door reads no cookie, no key and no address", !/cookie|authorization|remoteAddress|forwarded|getSessionUser|auth\//i.test(code), code.match(/cookie|authorization|remoteAddress|forwarded|getSessionUser|auth\//i)?.[0] ?? "");

// ── passes ───────────────────────────────────────────────────────────────
const info = await ana.info();
check("everyone is told the same keys", info.keys.filter((k) => k.for === "pass").length === 1 && info.keys.filter((k) => k.for === "report").length === 1 && info.keys.filter((k) => k.for === "honey").length === 10);
check("and the private halves are sealed", (await sql<{ sealed_key: string }>`SELECT sealed_key FROM hive_keys`).every((r) => r.sealed_key.startsWith("h1.")));
const purse = { ana: await ana.getPasses(30), ben: [...await ben.getPasses(30), ...await ben.getPasses(30)] };
const pass = (who: "ana" | "ben") => purse[who].pop()!;
/** What a card costs. */
const three = (who: "ana" | "ben") => [pass(who), pass(who), pass(who)];
check("passes are handed out", purse.ana.length === 30);
await no("a day has only so many", "no_passes_left", async () => { purse.ana.push(...await ana.getPasses(30)); await ana.getPasses(1); });
const v1 = pass("ana");
const visit = await ana.visit(v1);
await no("a pass is used once", "pass_used", () => ana.visit(v1));
await no("a made-up pass is not taken", "bad_pass", () => ana.visit({ ...pass("ana"), signature: "AAAA" }));
await no("looking around needs a visit", "no_visit", () => ana.cards("nope", {}));

// ── cards ────────────────────────────────────────────────────────────────
const need: CardDraft = {
  side: "need", kind: "skill", topic: "pictures", title: "A faster way to make weekly sales infographics",
  body: "One page a week from a spreadsheet, for a small food business. Takes two hours now.", tags: ["infographic", "sales"],
  terms: { free: true, honey: 40, swap: "a clean way to make logos", open: false },
};
const have: CardDraft = {
  side: "have", kind: "skill", topic: "pictures", title: "Logos in three directions, from one sentence",
  body: "Steps and prompts that give three clean logo directions and a one-page sheet.", tags: ["logo"],
  terms: { free: false, honey: 25, swap: null, open: false },
};
const anaNeed = newMask();
const card = await ana.putUp(anaNeed, three("ana"), need);
check("a card goes up under a number", /^BeeZilla \d{3}-\d{4}$/.test(card.by) && card.status === "open");
const benHave = newMask();
await ben.putUp(benHave, three("ben"), have);
await no("a number is for one card only", "mask_used", async () => ben.putUp(benHave, three("ben"), have));
await no("someone's email can't go up", "gives_someone_away", async () => ben.putUp(newMask(), three("ben"), { ...have, body: "Write to anna@bakery.example and I'll send it over to you." }));
await no("nor a phone number", "gives_someone_away", async () => ben.putUp(newMask(), three("ben"), { ...have, body: "Call me at 306-555-0142 any time you like." }));
await no("nor a street address", "gives_someone_away", async () => ben.putUp(newMask(), three("ben"), { ...have, body: "Come by 1420 Albert Street and see how it is done." }));
await no("AI use is not traded", "not_traded", async () => ben.putUp(newMask(), three("ben"), { ...have, kind: "compute" as never }));
await no("a card says how it can be paid", "no_terms", async () => ben.putUp(newMask(), three("ben"), { ...have, terms: { free: false, honey: null, swap: null, open: false } }));
const found = await ben.cards(await ben.visit(pass("ben")), { side: "need", q: "infographics from a spreadsheet, quicker" });
check("the words find it, any of them", found.cards.length === 1 && found.cards[0]!.id === card.id);
check("the other side is not in it", (await ben.cards(visit, { side: "have", q: "infographic" })).cards.length === 0);
check("odd characters in a search are only words", (await ben.cards(visit, { q: "logo' | !! & <-> :* \\ ) ('" })).cards.length === 2);

// ── a talk and a sale ────────────────────────────────────────────────────
const SKILL = "# One-page infographics\n\nWork from the sheet.\n\n## Steps\n1. Take the three numbers that changed most.\n2. One shape per number.\n\n## Check\n- Can it be read from across a room?\n" + "Keep the words few. ".repeat(20);
const benTalk = newMask();
const sell = (honey: number): Offer => ({ host: { honey }, caller: { goods: { kind: "skill", title: "One-page infographics", about: "Steps, prompts and a check" } } });
const opened = await ben.startTalk(benTalk, pass("ben"), card.id, "I have a way that takes about six minutes a week.", sell(35));
const id = opened.talk.id;
check("writing to a card starts a talk with an offer on the table", opened.talk.you === "caller" && opened.talk.offer?.by === "caller" && opened.talk.offer.seq === 1);
check("both sides see numbers, not names", opened.talk.with === card.by);
await no("a number that was used for a card can't start a talk", "mask_used", async () => ben.startTalk(benHave, pass("ben"), card.id, "Hello there"));
await no("an offer has to hand over what the card is about", "wrong_way_round", async () => ben.startTalk(newMask(), pass("ben"), card.id, "Buy mine?", { host: { goods: { kind: "skill", title: "What you have", about: "" } }, caller: { honey: 5 } }));
await no("Honey Drops for nothing is no offer", "bad_offer", async () => ben.startTalk(newMask(), pass("ben"), card.id, "Give me some", { host: { honey: 5 }, caller: { nothing: true } }));
const mine = await ana.mine(anaNeed);
check("the card's side finds the talk", mine.talks.length === 1 && mine.talks[0]!.id === id && mine.talks[0]!.you === "host");
await no("nobody else can read it", "no_talk", () => ana.talk(newMask(), id));
const stolen = { ...newMask(), mask: anaNeed.mask };
await no("nor by saying someone's number without its key", "bad_sign", () => ana.talk(stolen, id));
await no("your own offer is not yours to accept", "own_offer", () => ben.answer(benTalk, id, "accept", 1));
const counter = await ana.offer(anaNeed, id, sell(20), "That is a lot for me. Would 20 do?");
check("a new offer takes the old one's place", counter.talk.offer?.seq === 2 && counter.talk.offer.by === "host");
await no("an offer that is off the table can't be accepted", "moved_on", () => ana.answer(anaNeed, id, "accept", 1));
await no("what is said is checked too", "gives_someone_away", () => ben.say(benTalk, id, "Mail me: ben@example.com"));
const dealt = await ben.answer(benTalk, id, "accept", 2, "Yes, 20 is fine.");
check("a yes makes a deal", dealt.talk.status === "dealt" && dealt.talk.deal?.state === "open" && dealt.talk.deal.waitingFor.length === 2);
check("the Hive's share is there for both to see", dealt.talk.deal?.fee === feeOf(20) && feeOf(20) === 4);

await no("nothing is handed over yet", "not_yet", () => ana.goods(anaNeed, id));
const put = await ben.putGoods(benTalk, id, { kind: "skill", body: SKILL });
check("the seller puts it in", put.talk.deal?.waitingFor.join() === "host");
const look = (await ana.talk(anaNeed, id)).talk.deal?.look;
check("the buyer sees what it is before paying, not the thing itself", look?.parts.join("|") === "One-page infographics|Steps|Check" && look.start.length <= 300 && look.start.length < SKILL.length / 4 && !JSON.stringify(look).includes("across a room"), JSON.stringify(look));
const PRINT = goodsPrint("skill", SKILL.trim());
check("nor anything to try answers against", !JSON.stringify(look).includes(PRINT));
await no("and still can't open it", "not_yet", () => ana.goods(anaNeed, id));

check("the first Honey Drops come once", (await firstHoney(sql, ANA)).given === 100 && (await firstHoney(sql, ANA)).given === 0 && (await honeyIn(sql, ANA)) === 100);
let kept: Resumable | null = null;
const notes = await ana.drawHoney(37, async (r) => { kept = r; });
check("notes come out of the wallet", (await honeyIn(sql, ANA)) === 63 && notes.length === notesToPayWith(37).length);
const again = await ana.resumeDraw(kept!);
check("asking again for the same notes costs nothing more", (await honeyIn(sql, ANA)) === 63 && JSON.stringify(again.map((n) => n.message)) === JSON.stringify(notes.map((n) => n.message)));
await no("a wallet can't go below zero", "not_enough_honey", () => ana.drawHoney(500));
const byWorth = (n: number) => info.keys.find((k) => k.for === "honey" && k.worth === n)!.id;
const twenty = notes.filter((n) => n.key === byWorth(10));
const rest = notes.filter((n) => !twenty.includes(n));
await no("the wrong amount is refused", "wrong_amount", () => ana.putHoney(anaNeed, id, rest));
await no("a pass is not a note", "bad_honey", () => ana.putHoney(anaNeed, id, [pass("ana")]));
const ready = await ana.putHoney(anaNeed, id, twenty);
check("the notes refused before were not used up, and now both are in", ready.talk.deal?.state === "ready");
await no("a note is used once", "honey_used", () => ana.bankHoney("bank-0123456789abcdef", twenty, "back"));
const got = await ana.goods(anaNeed, id);
check("it changes hands whole", got.goods.body === SKILL.trim() && got.goods.fingerprint === PRINT);
await no("the seller can't collect before it is kept", "nothing_owed", () => ben.collect(benTalk, id, 16));
await no("the seller can't keep it for the buyer", "nothing_for_you", () => ben.keep(benTalk, id, 5));
const done = await ana.keep(anaNeed, id, 5);
check("the buyer keeps it", done.talk.status === "done" && done.talk.deal?.state === "kept" && done.talk.deal.owed === 0);
check("the seller is owed the price less the Hive's share", (await ben.talk(benTalk, id)).talk.deal?.owed === 16);
await no("the buyer can't take it back after keeping it", "cant_return", () => ana.giveBack(anaNeed, id, "changed my mind"));
let sale: Resumable | null = null;
const earned = await ben.collect(benTalk, id, 16, async (r) => { sale = r; });
check("asking again for the same pay gives the same pay", JSON.stringify(await ben.resumeCollect(benTalk, sale!)) .length === JSON.stringify(earned).length && (await ben.resumeCollect(benTalk, sale!)).every((n, i) => n.message === earned[i]!.message));
await no("but not a second one", "collected", () => ben.collect(benTalk, id, 16));
check("it lands in the seller's wallet", (await ben.bankHoney("bank-ben-0123456789", earned, "sale")).balance === 16);
check("once", (await ben.bankHoney("bank-ben-0123456789", earned, "sale")).balance === 16);
check("the change goes back", (await ana.bankHoney("bank-ana-0123456789", rest, "back")).balance === 80);
check("what people made of it stays with the thing", (await sql<{ taken: number; stars: number; worked: number }>`SELECT taken, stars, worked FROM hive_worth WHERE goods = ${PRINT}`)[0]?.stars === 5);

// ── nothing joins the two sides ──────────────────────────────────────────
const dump = async (t: string) => JSON.stringify(await sql.query(`SELECT * FROM ${t}`));
const all = new Map<string, string>();
for (const t of tables) all.set(t, await dump(t));
check("after a whole trade no account is named on the Hive's side", tables.filter((t) => !ACCOUNT_SIDE.has(t)).every((t) => !all.get(t)!.includes(ANA) && !all.get(t)!.includes(BEN)));
const accountSide = [...ACCOUNT_SIDE].map((t) => all.get(t)!).join("");
const hiveSide = [anaNeed.mask, benTalk.mask, id, card.id, twenty[0]!.message.slice(0, 40), twenty[0]!.signature.slice(0, 40), v1.message.slice(0, 40), PRINT];
check("and nothing of the trade is on the accounts' side", hiveSide.every((s) => !accountSide.includes(s)));
const blindOnes = (kept as unknown as Resumable).notes.map((n) => n.w.blinded.slice(0, 40));
check("what the counter signed is not what was spent", blindOnes.every((b) => !all.get("hive_spent")!.includes(b) && !all.get("hive_goods")!.includes(b)));
/** Everything written down so far that has a time in it, in seconds. */
const times = async (table: string, column: string, where = "true") => (await sql.query<{ t: number }>(`SELECT extract(epoch FROM ${column})::bigint AS t FROM ${table} WHERE ${column} IS NOT NULL AND ${where}`)).map((r) => Number(r.t));
{
  // To the second, talks that ended together were one person's, and a sale was the payment of the same second.
  const onTheHive = (await Promise.all(exact.filter((c) => !["hive_keys", "hive_visits"].includes(c.table_name)).map((c) => times(c.table_name, c.column_name)))).flat();
  const [visits, wallet] = [await times("hive_visits", "until"), await times("ar_wallet_entry", "created_at", "ref = 'hive'")];
  check("every time on the Hive is a full hour, and the wallet says no more than that about it", onTheHive.length > 2 && wallet.length > 2 && [...onTheHive, ...wallet].every((s) => s % 3600 === 0), JSON.stringify([onTheHive, wallet]));
  check("a visit's is a full ten minutes, and it lasts its thirty", visits.length > 0 && visits.every((s) => s % 600 === 0 && s >= Date.now() / 1000 + 29 * 60), JSON.stringify(visits));
}

// ── given back, called off, swapped, free ────────────────────────────────
async function talkFor(offer: Offer, side: "need" | "have", buyerWho: HiveClientT, sellerWho: HiveClientT, passes: ["ana" | "ben", "ana" | "ben"]) {
  const hostIsBuyer = side === "need";
  const host = newMask(); const caller = newMask();
  const [h, c] = hostIsBuyer ? [buyerWho, sellerWho] : [sellerWho, buyerWho];
  const cardUp = await h.putUp(host, three(passes[0]), side === "need" ? need : have);
  const t = await c.startTalk(caller, pass(passes[1]), cardUp.id, "Here is what I can do.", offer);
  await h.answer(host, t.talk.id, "accept", 1);
  return { id: t.talk.id, host, caller, card: cardUp.id };
}
type HiveClientT = InstanceType<typeof HiveClient>;
const five: Offer = { host: { goods: { kind: "skill", title: "Three logo directions", about: "" } }, caller: { honey: 5 } };
const drawFive = async (who: HiveClientT) => who.drawHoney(5);
{
  const t = await talkFor(five, "have", ana, ben, ["ben", "ana"]);
  await ana.putHoney(t.caller, t.id, await drawFive(ana));
  await ben.putGoods(t.host, t.id, { kind: "skill", body: SKILL });
  await no("only the one who paid can give it back", "cant_return", () => ben.giveBack(t.host, t.id, "no"));
  const r = await ana.giveBack(t.caller, t.id, "It needs a tool I don't have.");
  check("given back in time, the buyer is owed all of it", r.talk.deal?.state === "returned" && r.talk.deal.owed === 5);
  await no("and can't open it any more", "not_yet", () => ana.goods(t.caller, t.id));
  await no("the seller gets nothing", "nothing_owed", () => ben.collect(t.host, t.id, 4));
  await ana.bankHoney("bank-ana-return-0001", await ana.collect(t.caller, t.id, 5), "back");
  check("and has it back", (await honeyIn(sql, ANA)) === 80);
}
{
  const t = await talkFor(five, "have", ana, ben, ["ben", "ana"]);
  await ana.putHoney(t.caller, t.id, await drawFive(ana));
  await sql`UPDATE hive_deals SET settles = now() - interval '1 hour' WHERE talk = ${t.id}`;
  await no("a deal nobody filled in time takes nothing more", "deal_over", () => ben.putGoods(t.host, t.id, { kind: "skill", body: SKILL }));
  await hiveSweep(sql);
  const r = await ana.talk(t.caller, t.id);
  check("it is off, and what was put in goes back", r.talk.deal?.state === "void" && r.talk.deal.owed === 5);
  await ana.bankHoney("bank-ana-void-000001", await ana.collect(t.caller, t.id, 5), "back");
}
{
  const t = await talkFor(five, "have", ana, ben, ["ben", "ana"]);
  await ben.putGoods(t.host, t.id, { kind: "skill", body: SKILL });
  await ana.putHoney(t.caller, t.id, await drawFive(ana));
  await sql`UPDATE hive_deals SET settles = now() - interval '1 hour' WHERE talk = ${t.id}`;
  await no("after three days it can't be given back", "too_late", () => ana.giveBack(t.caller, t.id, "too late"));
  await hiveSweep(sql);
  check("silence keeps it", (await ben.talk(t.host, t.id)).talk.deal?.owed === 4);
  await ben.bankHoney("bank-ben-silence-001", await ben.collect(t.host, t.id, 4), "sale");
}
{
  const swap: Offer = { host: { goods: { kind: "skill", title: "Three logo directions", about: "" } }, caller: { goods: { kind: "skill", title: "One-page infographics", about: "" } } };
  const t = await talkFor(swap, "have", ana, ben, ["ben", "ana"]);
  await ben.putGoods(t.host, t.id, { kind: "skill", body: SKILL });
  await no("in a swap neither has it until both are in", "not_yet", () => ana.goods(t.caller, t.id));
  await no("and nobody opens anything alone", "not_your_turn", () => ben.openBoth(t.host, t.id));
  await sql`UPDATE hive_deals SET settles = date_trunc('hour', now()) + interval '2 hours' WHERE talk = ${t.id}`;
  const both = await ana.putGoods(t.caller, t.id, { kind: "skill", body: "# Logos\n\nThree directions from one sentence, then a sheet." });
  check("both are in: whoever went first looks, before it changes hands", both.talk.deal?.state === "open" && both.talk.deal.opens === "host" && !both.talk.deal.waitingFor.length && (await ben.talk(t.host, t.id)).talk.deal?.look?.title === "One-page infographics", both.talk.deal);
  check("and has a day for it, however late the other one was", new Date(both.talk.deal!.settles!).getTime() - Date.now() > 22 * 3_600_000, both.talk.deal?.settles);
  await no("until then nobody has it", "not_yet", () => ana.goods(t.caller, t.id));
  await no("nor the one who looks", "not_yet", () => ben.goods(t.host, t.id));
  await no("the second one saw a look before, so it isn't theirs to open", "not_your_turn", () => ana.openBoth(t.caller, t.id));
  const r = await ben.openBoth(t.host, t.id);
  check("asked again because the answer got lost, it is the same", (await ben.openBoth(t.host, t.id)).talk.deal?.state === "kept");
  check("then both do, at once", r.talk.deal?.state === "kept" && r.talk.deal.opens === null && (await ana.goods(t.caller, t.id)).goods.body === SKILL.trim() && (await ben.goods(t.host, t.id)).goods.body.startsWith("# Logos"));
  check("a swap is said the same from each side", sayOffer(swap, "caller") === "You get “Three logo directions” for “One-page infographics”." && sayOffer(swap, "host") === "You get “One-page infographics” for “Three logo directions”.");
}
{
  // Rubbish for a good method: whoever went first sees it in time, and calls it off.
  const swap: Offer = { host: { goods: { kind: "skill", title: "Three logo directions", about: "" } }, caller: { goods: { kind: "skill", title: "One-page infographics", about: "" } } };
  const talks = [await talkFor(swap, "have", ana, ben, ["ben", "ana"]), await talkFor(swap, "have", ana, ben, ["ben", "ana"])];
  for (const t of talks) { await ben.putGoods(t.host, t.id, { kind: "skill", body: SKILL }); await ana.putGoods(t.caller, t.id, { kind: "skill", body: "no no no no no no no no no no no no" }); }
  const off = await ben.close(talks[0]!.host, talks[0]!.id, "That isn't it.");
  await no("called off after that look: it never changed hands", "not_yet", () => ana.goods(talks[0]!.caller, talks[0]!.id));
  check("for neither side", off.talk.deal?.state === "void");
  await sql`UPDATE hive_deals SET settles = now() - interval '1 hour' WHERE talk = ${talks[1]!.id}`;
  await no("too late to open", "deal_over", () => ben.openBoth(talks[1]!.host, talks[1]!.id));
  await hiveSweep(sql);
  const over = await ana.talk(talks[1]!.caller, talks[1]!.id);
  check("never opened: it is off, and neither side got anything", over.talk.deal?.state === "void" && /Neither side got anything/.test(over.messages.at(-1)!.say), over.messages.at(-1));
}
{
  const free: Offer = { host: { goods: { kind: "skill", title: "Three logo directions", about: "" } }, caller: { nothing: true } };
  const t = await talkFor(free, "have", ana, ben, ["ben", "ana"]);
  const r = await ben.putGoods(t.host, t.id, { kind: "skill", body: SKILL });
  check("something free changes hands as soon as it is in", r.talk.deal?.state === "kept" && (await ana.goods(t.caller, t.id)).goods.title === "Three logo directions");
  await ana.keep(t.caller, t.id, 4);
  check("and can still be rated, once", (await sql<{ rated: number }>`SELECT rated FROM hive_worth WHERE goods = ${PRINT}`)[0]?.rated === 2);
  await ana.keep(t.caller, t.id, 1);
  check("not twice", (await sql<{ rated: number }>`SELECT rated FROM hive_worth WHERE goods = ${PRINT}`)[0]?.rated === 2);
}
{
  const t = await talkFor(five, "have", ana, ben, ["ben", "ana"]);
  await ana.putHoney(t.caller, t.id, await drawFive(ana));
  const r = await ben.close(t.host, t.id, "Something came up.");
  check("a deal can be called off before it changes hands", r.talk.deal?.state === "void" && (await ana.talk(t.caller, t.id)).talk.deal?.owed === 5);
  await ana.bankHoney("bank-ana-calledoff-1", await ana.collect(t.caller, t.id, 5), "back");
}

// ── something is wrong with a card ───────────────────────────────────────
{
  const say = (n: number) => new HiveClient(door, counterHere(sql, "user_reporter_" + n));
  const statusOf = async (id: string) => (await sql<{ status: string }>`SELECT status FROM hive_cards WHERE id = ${id}`)[0]?.status;
  await sql`DELETE FROM hive_passes_given`;
  purse.ana.push(...await ana.getPasses(20));
  purse.ben.push(...await ben.getPasses(20));
  const host = newMask();
  const bad = await ben.putUp(host, three("ben"), { ...have, title: "A card people warn about" });
  const goes = newMask();
  const t = await ana.startTalk(goes, pass("ana"), bad.id, "Could I have this for 5?", five);
  await no("an ordinary pass is no good for a report", "not_a_report_pass", async () => ben.report(pass("ben"), bad.id, "I don't like it."));
  const first = await ana.getReportPass();
  await no("there is one report pass a day", "no_reports_left", () => ana.getReportPass());
  await no("a report pass opens nothing else", "bad_pass", () => ana.visit(first));
  await ana.report(first, bad.id, "It asks for a deposit first.");
  await no("and it is used once", "pass_used", () => ana.report(first, bad.id, "Again."));
  // Another day, and then the week's are gone.
  const daysAgo = () => sql`UPDATE hive_passes_given SET day = day - 1 WHERE kind = 'report'`;
  const monday = (await sql<{ n: number }>`SELECT extract(isodow FROM now() AT TIME ZONE 'UTC')::int AS n`)[0]!.n === 1;
  if (!monday) {
    await daysAgo();
    await ana.report(await ana.getReportPass(), bad.id, "Still there.");
    if ((await sql<{ n: number }>`SELECT extract(isodow FROM now() AT TIME ZONE 'UTC')::int AS n`)[0]!.n > 2) {
      await daysAgo();
      await no("and two a week", "no_reports_left", () => ana.getReportPass());
    }
  }
  check("one person can't hide a card", (await statusOf(bad.id)) === "open");
  const key = (await sql<{ days: number; monday: string; id: string }>`
    SELECT extract(epoch FROM accepts_until - signs_until)::int / 86400 AS days, extract(isodow FROM signs_until AT TIME ZONE 'UTC')::text AS monday, id FROM hive_keys WHERE purpose = 'report'`)[0]!;
  check("a report pass is a week's, and can't be saved up", key.days === 3 && key.monday === "1", JSON.stringify(key));
  check("at most four of one account's can count at the same time", 2 * LIMITS.reportPassesPerWeek < LIMITS.reportsToHide && LIMITS.reportDays <= 7 - key.days);
  // What people said some days ago doesn't add up with today's.
  await sql`UPDATE hive_reports SET day = CURRENT_DATE - ${LIMITS.reportDays}::int WHERE card = ${bad.id}`;
  for (let i = 1; i < LIMITS.reportsToHide; i += 1) await say(i).report(await say(i).getReportPass(), bad.id, "It is a trick.");
  check("reports of three days ago don't count any more", (await statusOf(bad.id)) === "open");
  await hiveSweep(sql);
  check("and they are forgotten", Number((await sql<{ n: number }>`SELECT count(*) AS n FROM hive_reports WHERE card = ${bad.id}`)[0]!.n) === LIMITS.reportsToHide - 1);
  await say(5).report(await say(5).getReportPass(), bad.id, "It is a trick.");
  check("five people in three days do hide it", (await statusOf(bad.id)) === "hidden");
  const sixth = await say(6).getReportPass();
  await no("then there is nothing left to report", "no_card", () => say(6).report(sixth, bad.id, "It is a trick."));
  const other = newMask();
  const next = await ben.putUp(other, three("ben"), { ...have, title: "Another card" });
  await say(6).report(sixth, next.id, "Wrong shelf.");
  check("and the pass for that wasn't used up", (await statusOf(next.id)) === "open");
  await no("nobody else can see it", "no_card", async () => ana.card(bad.id, { visit: await ana.visit(pass("ana")) }));
  const own = await ben.mine(host);
  check("whoever put it up is told that it is hidden, and why, without a stranger's words", own.card?.status === "hidden" && /several others said something is wrong/.test(own.hidden ?? "") && !JSON.stringify(own).includes("trick"), JSON.stringify(own));
  check("someone in a talk about it only hears that it isn't up", (await ana.card(bad.id, { as: goes })).status === "closed" && !(await ana.mine(goes)).hidden);
  await hiveSweep(sql);
  check("it is still there to be told of after a sweep", (await ben.mine(host)).card?.status === "hidden");
  check("their talk goes on", (await ben.answer(host, t.talk.id, "accept", 1)).talk.status === "dealt");
  await ben.takeDown(host, bad.id);
  check("they can take it down", (await ben.mine(host)).card?.status === "closed" && (await ana.talk(goes, t.talk.id)).talk.status === "dealt");
  check("and put up a changed one", (await ben.putUp(newMask(), three("ben"), { ...have, title: "A card people warn about, put right" })).status === "open");
  await ana.close(goes, t.talk.id, "No hurry.");
  const kept = await sql<{ kind: string }>`SELECT DISTINCT kind FROM hive_passes_given WHERE account LIKE 'user_reporter_%'`;
  check("the counter knows that a pass was given, and not what was said with it", kept.length === 1 && !JSON.stringify(await sql`SELECT * FROM hive_passes_given`).includes(bad.id));
  await sql`INSERT INTO hive_passes_given (account, kind, day, passes) VALUES ('user_old', 'report', CURRENT_DATE - 7, 1), ('user_old', 'report', CURRENT_DATE - 8, 1), ('user_old', 'pass', CURRENT_DATE - 2, 1)`;
  await hiveSweep(sql);
  check("how many were given is forgotten after a week", (await sql`SELECT 1 FROM hive_passes_given WHERE account = 'user_old'`).length === 1);
}

// ── exact change ─────────────────────────────────────────────────────────
{
  const drawn = await ana.drawHoney(20);
  const ten = drawn.find((n) => n.key === byWorth(10))!;
  let r: Change | null = null;
  const small = await ana.change(pass("ana"), [ten], [5, 2, 2, 1], async (x) => { r = x; });
  check("a note can be changed for smaller ones", small.length === 4);
  check("and a lost answer asked for again", (await ana.resumeChange(r!)).every((n, i) => n.message === small[i]!.message));
  await no("the old one is gone", "honey_used", () => ana.change(pass("ana"), [ten], [10]));
  const left = pass("ana");
  await no("nothing is made out of nothing", "wrong_amount", () => ana.change(left, [small[0]!], [10]));
  const bare = new HiveClient((q) => door({ ...q, body: q.body.replace(/"pass":\{[^}]*\},/, "") }));
  await no("and for nothing it can't be asked for all day long", "no_pass", () => bare.change(left, [small[0]!], [5]));
  const ones = await ana.change(left, [small[1]!], [1, 1]);
  check("a pass for a change that was refused is still good", ones.length === 2);
  await ana.bankHoney("bank-ana-change-0001", [...drawn.filter((n) => n !== ten), small[0]!, small[2]!, small[3]!, ...ones], "back");
}

// ── every Honey Drop is somewhere ────────────────────────────────────────
const inWallets = (await honeyIn(sql, ANA)) + (await honeyIn(sql, BEN));
const fees = Number((await sql<{ n: number }>`SELECT COALESCE(sum(drops), 0) AS n FROM hive_fees`)[0]!.n);
check("no Honey Drop was made or lost", inWallets + fees === 100, `${inWallets} in wallets + ${fees} in fees`);

// ── one account that wants everything ────────────────────────────────────
{
  const two = [pass("ben"), pass("ben")];
  await no("a card costs three passes", "no_pass", () => ben.putUp(newMask(), two, have));
  const quiet = await ben.putUp(newMask(), [...two, pass("ben")], { ...have, title: "Plan a workshop day that ends on time", body: "Timings, breaks, and an agenda counted back from the end.", tags: ["workshop"] });
  check("and the two that weren't enough are still good", quiet.status === "open");
  await ben.putUp(newMask(), three("ben"), { ...have, title: "Workshop workshop workshop", body: "Best workshop day. ".repeat(60), tags: ["workshop", "day"] });
  const looks = await ana.visit(pass("ana"));
  const found = (await ana.cards(looks, { side: "have", q: "an agenda for a workshop day that ends on time" })).cards;
  check("saying a word sixty times brings no card to the top", found[0]?.id === quiet.id && found.length > 1, found.map((c) => c.title).join(" | "));
  await sql`UPDATE hive_visits SET looks = ${LIMITS.looksPerVisit - 1}`;
  check("a visit is good for so many looks", (await ana.cards(looks, {})).cards.length > 0);
  await no("and then it is over", "no_visit", () => ana.cards(looks, {}));

  const cal = new HiveClient(door, counterHere(sql, "user_cal"));
  await firstHoney(sql, "user_cal");
  const his = await cal.drawHoney(10);
  await sql`INSERT INTO hive_honey_moves (id, account, way, drops) SELECT 'before-' || i, 'user_cal', 'out', 1 FROM generate_series(1, ${LIMITS.movesPerDay - 1}) i`;
  await no("Honey Drops move only so often in a day", "enough_today", () => cal.drawHoney(10));
  await no("in as well as out", "enough_today", () => cal.bankHoney("bank-cal-0123456789", his, "back"));
  await sql`UPDATE hive_honey_moves SET day = day - 1 WHERE account = 'user_cal'`;
  check("the next day it goes on, and nothing was lost", (await cal.bankHoney("bank-cal-0123456789", his, "back")).balance === 100);
  const drawing = readFileSync(new URL("../src/lib/hive/counter.ts", import.meta.url), "utf8").split("export async function drawHoney")[1]!.split("export async function")[0]!;
  check("whether it can be paid is known before the heavy work of signing", drawing.indexOf("not_enough_honey") > 0 && drawing.indexOf("not_enough_honey") < drawing.indexOf("signAll("));
}

// ── what is over is forgotten ────────────────────────────────────────────
await sql`UPDATE hive_talks SET forget = now() - interval '1 hour' WHERE forget IS NOT NULL`;
await hiveSweep(sql);
const left = await sql<{ m: number; g: number; t: number }>`
  SELECT (SELECT count(*) FROM hive_messages) AS m, (SELECT count(*) FROM hive_goods) AS g, (SELECT count(*) FROM hive_talks) AS t`;
check("a week after the end the words and the goods are gone", Number(left[0]!.m) === 0 && Number(left[0]!.g) === 0 && Number(left[0]!.t) === 0, JSON.stringify(left[0]));

// ── the raw door ─────────────────────────────────────────────────────────
const raw = (method: string, path: string, body = ""): Promise<Answer> => hiveRoute(sql, { method, path, body, header: () => null });
check("rubbish is answered in words, not by falling over", (await raw("POST", "/cards", "{nope")).status === 400 && (await raw("GET", "/nothing")).status === 404 && (await raw("POST", "/cards", "{}")).status === 401 && (await raw("PUT", "/")).status === 405);
check("a price has one payer", priceOf(five).payer === "caller" && priceOf(five).price === 5);
void ({} as Mask);

await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
