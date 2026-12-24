/**
 * The Hive (src/lib/hive), end to end on the real schema: cards, talks, deals, Honey Drops, and the
 * promise that nothing in it says whose anything is.
 *
 * Run: npx tsx scripts/test-sweep-hive.ts
 */
import { readFileSync } from "node:fs";
delete process.env.DATABASE_URL;
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
process.env.BZ_HIVE_BANK_AT_ONCE = "1"; // Cards show at once here, but for the part "in batches".
const { getSql, getPglite } = await import("../src/lib/db");
const {
  HiveClient, HiveNo, counterHere, doorHere, firstHoney, hiveRoute, hiveSweep, honeyIn, newMask, notesFor, sayOffer, feeOf, priceOf, LIMITS,
  dealPrint, goodsPrint,
} = await import("../src/lib/hive/public");
import type { Answer, CardDraft, Mask, Offer, Resumable, Token } from "../src/lib/hive/public";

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
const purse = { ana: await ana.getPasses(30), ben: await ben.getPasses(20) };
const pass = (who: "ana" | "ben") => purse[who].pop()!;
check("passes are handed out", purse.ana.length === 30);
await no("a day has only so many", "no_passes_left", () => ana.getPasses(30).then(() => ana.getPasses(1)));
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
const card = await ana.putUp(anaNeed, pass("ana"), need);
check("a card goes up under a number", /^BeeZilla \d{3}-\d{4}$/.test(card.by) && card.status === "open");
const benHave = newMask();
await ben.putUp(benHave, pass("ben"), have);
await no("a number is for one card only", "mask_used", async () => ben.putUp(benHave, pass("ben"), have));
await no("someone's email can't go up", "gives_someone_away", async () => ben.putUp(newMask(), pass("ben"), { ...have, body: "Write to anna@bakery.example and I'll send it over to you." }));
await no("nor a phone number", "gives_someone_away", async () => ben.putUp(newMask(), pass("ben"), { ...have, body: "Call me at 306-555-0142 any time you like." }));
await no("nor a street address", "gives_someone_away", async () => ben.putUp(newMask(), pass("ben"), { ...have, body: "Come by 1420 Albert Street and see how it is done." }));
await no("AI use is not traded", "not_traded", async () => ben.putUp(newMask(), pass("ben"), { ...have, kind: "compute" as never }));
await no("a card says how it can be paid", "no_terms", async () => ben.putUp(newMask(), pass("ben"), { ...have, terms: { free: false, honey: null, swap: null, open: false } }));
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
await no("and still can't open it", "not_yet", () => ana.goods(anaNeed, id));

check("the first Honey Drops come once", (await firstHoney(sql, ANA)).given === 100 && (await firstHoney(sql, ANA)).given === 0 && (await honeyIn(sql, ANA)) === 100);
let kept: Resumable | null = null;
const notes = await ana.drawHoney(37, async (r) => { kept = r; });
check("notes come out of the wallet", (await honeyIn(sql, ANA)) === 63 && notes.length === notesFor(37).length);
const again = await ana.resumeDraw(kept!);
check("asking again for the same notes costs nothing more", (await honeyIn(sql, ANA)) === 63 && JSON.stringify(again.map((n) => n.message)) === JSON.stringify(notes.map((n) => n.message)));
await no("a wallet can't go below zero", "not_enough_honey", () => ana.drawHoney(500));
const byWorth = (n: number) => info.keys.find((k) => k.for === "honey" && k.worth === n)!.id;
const twenty = notes.find((n) => n.key === byWorth(20))!;
const rest = notes.filter((n) => n !== twenty);
await no("the wrong amount is refused", "wrong_amount", () => ana.putHoney(anaNeed, id, rest));
await no("a pass is not a note", "bad_honey", () => ana.putHoney(anaNeed, id, [pass("ana")]));
const ready = await ana.putHoney(anaNeed, id, [twenty]);
check("the notes refused before were not used up, and now both are in", ready.talk.deal?.state === "ready");
await no("a note is used once", "honey_used", () => ana.bankHoney("bank-0123456789abcdef", [twenty], "back"));
const got = await ana.goods(anaNeed, id);
const print = got.goods.fingerprint;
check("it changes hands whole", got.goods.body === SKILL.trim() && print === goodsPrint("skill", SKILL.trim()));
check("and is what was seen in the look, which says so for this one deal only", look?.fingerprint === dealPrint(ready.talk.deal!.id, print) && look?.fingerprint !== print);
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
check("what people made of it stays with the thing", (await sql<{ taken: number; stars: number; worked: number }>`SELECT taken, stars, worked FROM hive_worth WHERE goods = ${print}`)[0]?.stars === 5);

// ── nothing joins the two sides ──────────────────────────────────────────
const dump = async (t: string) => JSON.stringify(await sql.query(`SELECT * FROM ${t}`));
const all = new Map<string, string>();
for (const t of tables) all.set(t, await dump(t));
check("after a whole trade no account is named on the Hive's side", tables.filter((t) => !ACCOUNT_SIDE.has(t)).every((t) => !all.get(t)!.includes(ANA) && !all.get(t)!.includes(BEN)));
const accountSide = [...ACCOUNT_SIDE].map((t) => all.get(t)!).join("");
const hiveSide = [anaNeed.mask, benTalk.mask, id, card.id, twenty.message.slice(0, 40), twenty.signature.slice(0, 40), v1.message.slice(0, 40), look!.fingerprint, print];
check("and nothing of the trade is on the accounts' side", hiveSide.every((s) => !accountSide.includes(s)));
const blindOnes = (kept as unknown as Resumable).notes.map((n) => n.w.blinded.slice(0, 40));
check("what the counter signed is not what was spent", blindOnes.every((b) => !all.get("hive_spent")!.includes(b) && !all.get("hive_goods")!.includes(b)));

// ── given back, called off, swapped, free ────────────────────────────────
async function talkFor(offer: Offer, side: "need" | "have", buyerWho: HiveClientT, sellerWho: HiveClientT, passes: ["ana" | "ben", "ana" | "ben"]) {
  const hostIsBuyer = side === "need";
  const host = newMask(); const caller = newMask();
  const [h, c] = hostIsBuyer ? [buyerWho, sellerWho] : [sellerWho, buyerWho];
  const cardUp = await h.putUp(host, pass(passes[0]), side === "need" ? need : have);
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
  const r = await ana.putGoods(t.caller, t.id, { kind: "skill", body: "# Logos\n\nThree directions from one sentence, then a sheet." });
  check("then both do, at once", r.talk.deal?.state === "kept" && (await ana.goods(t.caller, t.id)).goods.body === SKILL.trim() && (await ben.goods(t.host, t.id)).goods.body.startsWith("# Logos"));
  check("a swap is said the same from each side", sayOffer(swap, "caller") === "You get “Three logo directions” for “One-page infographics”." && sayOffer(swap, "host") === "You get “One-page infographics” for “Three logo directions”.");
}
{
  const free: Offer = { host: { goods: { kind: "skill", title: "Three logo directions", about: "" } }, caller: { nothing: true } };
  const t = await talkFor(free, "have", ana, ben, ["ben", "ana"]);
  const r = await ben.putGoods(t.host, t.id, { kind: "skill", body: SKILL });
  check("something free changes hands as soon as it is in", r.talk.deal?.state === "kept" && (await ana.goods(t.caller, t.id)).goods.title === "Three logo directions");
  await ana.keep(t.caller, t.id, 4);
  check("and can still be rated, once", (await sql<{ rated: number }>`SELECT rated FROM hive_worth WHERE goods = ${print}`)[0]?.rated === 2);
  await ana.keep(t.caller, t.id, 1);
  check("not twice", (await sql<{ rated: number }>`SELECT rated FROM hive_worth WHERE goods = ${print}`)[0]?.rated === 2);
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
  const bad = await ben.putUp(host, pass("ben"), { ...have, title: "A card people warn about" });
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
  const next = await ben.putUp(other, pass("ben"), { ...have, title: "Another card" });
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
  check("and put up a changed one", (await ben.putUp(newMask(), pass("ben"), { ...have, title: "A card people warn about, put right" })).status === "open");
  await ana.close(goes, t.talk.id, "No hurry.");
  const kept = await sql<{ kind: string }>`SELECT DISTINCT kind FROM hive_passes_given WHERE account LIKE 'user_reporter_%'`;
  check("the counter knows that a pass was given, and not what was said with it", kept.length === 1 && !JSON.stringify(await sql`SELECT * FROM hive_passes_given`).includes(bad.id));
  await sql`INSERT INTO hive_passes_given (account, kind, day, passes) VALUES ('user_old', 'report', CURRENT_DATE - 7, 1), ('user_old', 'report', CURRENT_DATE - 8, 1), ('user_old', 'pass', CURRENT_DATE - 2, 1)`;
  await hiveSweep(sql);
  check("how many were given is forgotten after a week", (await sql`SELECT 1 FROM hive_passes_given WHERE account = 'user_old'`).length === 1);
}

// ── exact change ─────────────────────────────────────────────────────────
{
  const [ten] = await ana.drawHoney(10);
  let r: (Resumable & { honey: Token[] }) | null = null;
  const small = await ana.change([ten!], [5, 2, 2, 1], async (x) => { r = x; });
  check("a note can be changed for smaller ones", small.length === 4);
  check("and a lost answer asked for again", (await ana.resumeChange(r!)).every((n, i) => n.message === small[i]!.message));
  await no("the old one is gone", "honey_used", () => ana.change([ten!], [10]));
  await no("nothing is made out of nothing", "wrong_amount", () => ana.change([small[0]!], [10]));
  await ana.bankHoney("bank-ana-change-0001", small, "back");
}

// ── every Honey Drop is somewhere ────────────────────────────────────────
const inWallets = (await honeyIn(sql, ANA)) + (await honeyIn(sql, BEN));
const fees = Number((await sql<{ n: number }>`SELECT COALESCE(sum(drops), 0) AS n FROM hive_fees`)[0]!.n);
check("no Honey Drop was made or lost", inWallets + fees === 100, `${inWallets} in wallets + ${fees} in fees`);

// ── what is over is forgotten ────────────────────────────────────────────
await sql`UPDATE hive_talks SET forget = now() - interval '1 hour' WHERE forget IS NOT NULL`;
await hiveSweep(sql);
const left = await sql<{ m: number; g: number; t: number }>`
  SELECT (SELECT count(*) FROM hive_messages) AS m, (SELECT count(*) FROM hive_goods) AS g, (SELECT count(*) FROM hive_talks) AS t`;
check("a week after the end the words and the goods are gone", Number(left[0]!.m) === 0 && Number(left[0]!.g) === 0 && Number(left[0]!.t) === 0, JSON.stringify(left[0]));

// ── in batches ───────────────────────────────────────────────────────────
{
  delete process.env.BZ_HIVE_BANK_AT_ONCE;
  await sql`DELETE FROM hive_cards`;
  await sql`DELETE FROM hive_passes_given`;
  purse.ana.push(...(await ana.getPasses(30)));
  purse.ben.push(...(await ben.getPasses(30)));
  const looking = await ana.visit(pass("ana"));
  const listed = async () => (await ana.cards(looking, {})).cards.map((c) => c.id);
  const hour = async () => Number((await sql<{ n: number }>`SELECT floor(extract(epoch FROM now()) / 3600)::int AS n`)[0]!.n);
  /** So many hours go by. */
  const goBy = (n: number) => sql`UPDATE hive_cards SET shows = shows - ${n}::int, leaves = leaves - ${n}::int`;
  const print2 = goodsPrint("skill", "One and the same thing, offered on six cards.");
  const up = [];
  for (let i = 0; i < 6; i += 1) { const m = newMask(); up.push({ m, card: await ben.putUp(m, pass("ben"), { ...have, goods: print2, title: `Offer number ${i} of six` }) }); }
  const rows = await sql<{ shows: number }>`SELECT shows FROM hive_cards`;
  const now = await hour();
  check("a new card isn't in the list yet, and its own side is told so", (await listed()).length === 0 && up.every((u) => u.card.status === "open" && u.card.waits === true) && (await ben.mine(up[0]!.m)).card?.waits === true);
  check("each comes at a full hour of its own within a day", rows.every((r) => Number(r.shows) > now && Number(r.shows) <= now + 24) && new Set(rows.map((r) => Number(r.shows))).size > 1, JSON.stringify(rows));
  await no("until then nobody can see it by its id", "no_card", () => ana.card(up[0]!.card.id, { visit: looking }));
  await no("or write to it, and that costs no pass", "no_card", async () => { const p = pass("ana"); try { await ana.startTalk(newMask(), p, up[0]!.card.id, "Hello there."); } finally { purse.ana.push(p); } });
  await goBy(24);
  check("a day later all are there", (await listed()).length === 6 && (await ana.card(up[0]!.card.id, { visit: looking })).status === "open");
  const seen = (await ana.cards(looking, {})).cards;
  check("others don't get the fingerprint of what is offered, its own side does", seen.every((c) => c.goods === null) && (await ben.mine(up[0]!.m)).card?.goods === print2);
  await sql`INSERT INTO hive_worth (goods, taken, worked, returned, stars, rated) VALUES (${print2}, 31, 27, 2, 114, 26)`;
  const [theirs, own] = [(await ana.card(up[0]!.card.id, { visit: looking })).record, (await ben.mine(up[0]!.m)).card!.record];
  check("how it went is told in steps, and exactly to its own side", JSON.stringify(theirs) === JSON.stringify({ taken: 20, worked: 15, returned: 1, stars: 4, rated: 20 }) && own.taken === 31 && own.worked === 27 && own.stars === 4.4, JSON.stringify([theirs, own]));
  for (const u of up) await ben.takeDown(u.m, u.card.id);
  check("all taken down in one go: the list doesn't show it", (await listed()).length === 6 && (await ana.card(up[0]!.card.id, { visit: looking })).status === "open");
  check("its own side knows", (await ben.mine(up[0]!.m)).card?.status === "closed");
  const used = pass("ana");
  await no("whoever writes to it is told that it is gone", "no_card", () => ana.startTalk(newMask(), used, up[0]!.card.id, "Hello there."));
  await no("and that costs the pass, so nobody goes through the list for nothing", "pass_used", () => ana.visit(used));
  check("nobody is in a talk with it", (await ben.mine(up[0]!.m)).talks.length === 0);
  const gone = await sql<{ leaves: number }>`SELECT leaves FROM hive_cards`;
  check("they go at full hours of their own, too", new Set(gone.map((r) => Number(r.leaves))).size > 1 && gone.every((r) => Number(r.leaves) > now && Number(r.leaves) <= now + 25), JSON.stringify(gone));
  await hiveSweep(sql);
  check("a sweep doesn't take them out before", (await listed()).length === 6);
  await goBy(25);
  await hiveSweep(sql);
  check("then they are gone altogether", (await listed()).length === 0 && (await sql`SELECT 1 FROM hive_cards`).length === 0);
  const never = newMask();
  const unseen = await ben.putUp(never, pass("ben"), have);
  await ben.takeDown(never, unseen.id);
  await goBy(24);
  check("one that was taken down before it showed never shows", (await listed()).length === 0);
  for (let i = 0; i < 100; i += 1) await sql.query(`INSERT INTO hive_cards (id, mask, side, kind, topic, title, body, terms, shows, until) VALUES ($1, $1, 'have', 'skill', 'other', 'x', 'x', '{"free": true}', ${now}, CURRENT_DATE + 9)`, [`hc_busy_${i}`]);
  const soon = [];
  for (let i = 0; i < 12; i += 1) soon.push((await ben.putUp(newMask(), pass("ben"), { ...have, title: `On a busy day, number ${i}` })).id);
  const most = Number((await sql<{ n: number }>`SELECT max(shows) AS n FROM hive_cards WHERE id = ANY(${soon})`)[0]!.n);
  check("with a hundred others in a day it takes six hours at the most", most > now && most <= now + 6 + 1, String(most - now));
  const said = (await ana.info()).counts;
  await sql`DELETE FROM hive_cards WHERE id LIKE 'hc_busy_%'`;
  check("how many there are is counted once an hour, so it doesn't tell the minute of anything", JSON.stringify((await ana.info()).counts) === JSON.stringify(said) && said.haves > 0, JSON.stringify(said));
  process.env.BZ_HIVE_BANK_AT_ONCE = "1";
  const mode = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  check("the switch for tests does nothing on a real deployment", (await ben.putUp(newMask(), pass("ben"), have)).waits === true);
  if (mode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = mode;
}

// ── the raw door ─────────────────────────────────────────────────────────
const raw = (method: string, path: string, body = ""): Promise<Answer> => hiveRoute(sql, { method, path, body, header: () => null });
check("rubbish is answered in words, not by falling over", (await raw("POST", "/cards", "{nope")).status === 400 && (await raw("GET", "/nothing")).status === 404 && (await raw("POST", "/cards", "{}")).status === 401 && (await raw("PUT", "/")).status === 405);
check("a price has one payer", priceOf(five).payer === "caller" && priceOf(five).price === 5);
void ({} as Mask);

await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
