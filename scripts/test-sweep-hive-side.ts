/**
 * The person's side of the Hive (src/lib/buzzy/hiveSide.ts): passes and Honey Drops, sealed, and
 * safe against a reply that never arrives.
 *
 * The second half is the one that matters: dozens of trades over a line that loses one request in
 * four, either before it arrives or after it was done. Afterwards every Honey Drop has to be somewhere.
 *
 * Run: npx tsx scripts/test-sweep-hive-side.ts
 */
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
// Months of trades in one minute. The most that may leave a wallet is checked there too.
Object.assign(process.env, { BZ_HIVE_HONEY_A_DAY: "100000", BZ_HIVE_HONEY_A_MONTH: "100000" });
process.env.BZ_HIVE_BANK_AT_ONCE = "1";
// No model here: BeeZilla falls back on its own plain words.
process.env.BZ_CHAT_BASE_URL = "http://127.0.0.1:9/v1";
const { getSql, getPglite } = await import("../src/lib/db");
const H = await import("../src/lib/hive/public");
const S = await import("../src/lib/buzzy/hiveSide");
import type { CounterDoor, HiveDoor, Offer } from "../src/lib/hive/public";

let failed = 0;
const check = (name: string, ok: unknown, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};
const sql = await getSql();
const [ANA, BEN] = ["user_ana_side", "user_ben_side"];

// ── which Hive ───────────────────────────────────────────────────────────
check("on the website the Hive is right here", S.hiveAddress({}) === null && S.hiveAddress({ BZ_RUNTIME: "cloud" }) === null);
check("a computer goes to the website's", S.hiveAddress({ BZ_RUNTIME: "local" }) === "https://app.beezilla.net");
check("another address only over https, or this same machine", S.hiveAddress({ BZ_HIVE_URL: "https://hive.example/" }) === "https://hive.example" && S.hiveAddress({ BZ_HIVE_URL: "http://127.0.0.1:81" }) === "http://127.0.0.1:81" && S.hiveAddress({ BZ_HIVE_URL: "http://evil.example" }) === null);

// ── passes ───────────────────────────────────────────────────────────────
const hive = S.hiveFor(sql, ANA);
const p1 = await S.takePass(sql, ANA, hive);
const purse = await sql<{ kind: string; sealed: string }>`SELECT kind, sealed FROM buzzy_advocate_purse WHERE user_id = ${ANA}`;
check("passes come ten at a time and one is used", purse.length === 9);
check("what is kept is sealed", purse.every((r) => r.sealed.startsWith("v1.") && !r.sealed.includes("pass-")) && !!p1.signature);
const five = await Promise.all(Array.from({ length: 5 }, () => S.takePass(sql, ANA, hive)));
check("five at once are five different ones", new Set(five.map((t) => t.message)).size === 5);
check("another person's purse is not touched", (await sql`SELECT 1 FROM buzzy_advocate_purse WHERE user_id = ${BEN}`).length === 0);
{
  // BZ_HIVE_BANK_AT_ONCE stands for "nothing has to wait" and is on in this test; real life is with it off.
  delete process.env.BZ_HIVE_BANK_AT_ONCE;
  const asked: string[] = [];
  const cy = "user_cy_side";
  const c = new H.HiveClient(H.doorHere(sql), (what, body) => { asked.push(what); return H.counterHere(sql, cy)(what, body); });
  const code = async (fn: () => Promise<unknown>) => { try { await fn(); return "one"; } catch (e) { return e instanceof S.HiveNo ? e.code : String(e); } };
  const some = async () => Number((await sql<{ n: number }>`SELECT count(*) AS n FROM buzzy_advocate_purse WHERE user_id = ${cy} AND kind = 'pass'`)[0]!.n);
  check("a pass is never used in the breath it was given out in", (await code(() => S.takePass(sql, cy, c))) === "passes_resting" && (await some()) === 10 && asked.length === 1);
  check("asking again while they rest gets no more of them", (await code(() => S.takePass(sql, cy, c))) === "passes_resting" && asked.length === 1);
  check("someone who is there and waits isn't kept waiting", (await code(() => S.takePass(sql, cy, c, true))) === "one" && asked.length === 1);
  const rests = Number((await sql<{ m: number }>`SELECT extract(epoch FROM max(not_before) - now()) / 60 AS m FROM buzzy_advocate_purse WHERE user_id = ${cy}`)[0]!.m);
  check("they rest a few minutes, less than BeeZilla waits for them", rests > 1 && rests < S.REST_MOST, String(rests));
  await sql`UPDATE buzzy_advocate_purse SET not_before = now() - interval '1 minute' WHERE user_id = ${cy}`;
  check("then nine are used without the counter hearing of it", (await Promise.all(Array.from({ length: 9 }, () => code(() => S.takePass(sql, cy, c))))).every((x) => x === "one") && asked.length === 1);
  check("with enough left, nothing is fetched", (await S.stockPasses(sql, cy, c)) === 10 && (await S.stockPasses(sql, cy, c)) === 0 && asked.length === 2);
  await sql`UPDATE buzzy_advocate_purse SET not_before = now() WHERE user_id = ${cy} AND id IN (SELECT id FROM buzzy_advocate_purse WHERE user_id = ${cy} LIMIT 6)`;
  for (let i = 0; i < 6; i += 1) await S.takePass(sql, cy, c);
  const before = asked.length;
  await S.stockPasses(sql, cy, c);
  check("new ones come in while old ones are still there, and the old ones go first", before === 2 && asked.length === 3 && (await some()) === 14);
  await sql`UPDATE buzzy_advocate_purse SET not_before = now() + interval '1 hour' WHERE user_id = ${cy}`;
  await sql`UPDATE buzzy_advocate_purse SET not_before = now() WHERE user_id = ${cy} AND id IN (SELECT id FROM buzzy_advocate_purse WHERE user_id = ${cy} LIMIT 2)`;
  check("a card needs three: with two that rested, none is taken", (await code(() => S.takePasses(sql, cy, c, 3))) === "passes_resting" && (await some()) === 14);
  await sql`UPDATE buzzy_advocate_purse SET not_before = now() WHERE user_id = ${cy}`;
  const three = await S.takePasses(sql, cy, c, 3);
  check("and with enough, three different ones at once", new Set(three.map((x) => x.message)).size === 3 && (await some()) === 11);
  await sql`DELETE FROM buzzy_advocate_purse WHERE user_id = ${cy}`;
  process.env.BZ_HIVE_BANK_AT_ONCE = "1";
  const mode = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  check("set by accident on a real deployment, that switch does nothing", (await code(() => S.takePass(sql, cy, c))) === "passes_resting");
  if (mode === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = mode;
  await sql`DELETE FROM buzzy_advocate_purse WHERE user_id = ${cy}`;
}
const m = S.newMask();
check("a number's secret half is sealed and comes back whole", !S.sealMask(m).includes(m.secret) && S.openMask(S.sealMask(m))?.secret === m.secret && S.openMask("v1.nonsense") === null);

// ── exact amounts ────────────────────────────────────────────────────────
const w = (...a: number[]) => a.map((worth) => ({ worth }));
check("notes are found that add up", S.exactly(w(5, 5, 2, 2, 2), 6)?.length === 3 && S.exactly(w(10, 5, 1), 16)?.length === 3 && S.exactly(w(10, 5), 7) === null && S.exactly(w(1), 0)?.length === 0);

// ── trades over a bad line ───────────────────────────────────────────────
let loss = 0;
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const lost = () => ({ status: 0, body: { ok: false, code: "unreachable", error: "lost" } });
const bad = (door: HiveDoor): HiveDoor => async (r) => {
  if (rnd() < loss / 2) return lost();                       // it never arrived
  const out = await door(r);
  return rnd() < loss / 2 ? lost() : out;                    // it was done, and the answer was lost
};
const badCounter = (door: CounterDoor): CounterDoor => async (what, body) => {
  if (rnd() < loss / 2) return lost();
  const out = await door(what, body);
  return rnd() < loss / 2 ? lost() : out;
};
const side = (user: string) => new H.HiveClient(bad(H.doorHere(sql)), badCounter(H.counterHere(sql, user)));
await H.firstHoney(sql, ANA);
await H.firstHoney(sql, BEN);
/** Again until it isn't lost. Settling is what a real BeeZilla does at the start of its next round. */
async function until<T>(user: string, fn: () => Promise<T>, settle = true): Promise<T> {
  for (let i = 0; ; i += 1) {
    try { return await fn(); } catch (e) {
      if (!(e instanceof S.HiveNo) || (e.code !== "unreachable" && !["pass_used", "mask_used"].includes(e.code)) || i > 60) throw e;
      if (settle) { try { await S.settleMoney(sql, user, side(user)); } catch (x) { if (!(x instanceof S.HiveNo)) throw x; } }
    }
  }
}
const SKILL = "# A way to do it\n\nThree steps, one check, and nothing else. ".repeat(3);
async function trade(buyer: string, seller: string, price: number, end: "keep" | "return" | "void"): Promise<void> {
  const [b, s] = [side(buyer), side(seller)];
  const offer: Offer = { host: { goods: { kind: "skill", title: "A way to do it", about: "" } }, caller: { honey: price } };
  // Setting up needs no luck: the line is good until there is something to pay.
  const was = loss; loss = 0;
  const host = S.newMask(); const caller = S.newMask();
  const [cardPasses, talkPass] = [await threePasses(seller), await freshPass(buyer)];
  const card = await s.putUp(host, cardPasses, { side: "have", kind: "skill", topic: "other", title: "A way to do it", body: "Three steps and one check, short and clear.", tags: [], terms: { free: false, honey: price, swap: null, open: false } });
  const t = await b.startTalk(caller, talkPass, card.id, "I'd like that one.", offer);
  await s.answer(host, t.talk.id, "accept", 1);
  loss = was;
  const id = t.talk.id;
  const inYet = async () => { const l = loss; loss = 0; const d = (await b.talk(caller, id)).talk.deal!; loss = l; return !d.waitingFor.includes("caller"); };
  await until(buyer, async () => { if (!(await inYet())) await S.payIn(sql, buyer, b, caller, id, price); });
  if (end === "void") {
    loss = 0; await s.close(host, id); loss = was;
    await until(buyer, async () => { const o = await owedNow(b, caller, id); if (o) await S.collectFrom(sql, buyer, b, caller, id, o, "back"); });
    return;
  }
  loss = 0;
  await s.putGoods(host, id, { kind: "skill", body: SKILL });
  if (end === "keep") await b.keep(caller, id, 5); else await b.giveBack(caller, id, "Not for me.");
  loss = was;
  if (end === "keep") await until(seller, async () => { const o = await owedNow(s, host, id); if (o) await S.collectFrom(sql, seller, s, host, id, o, "sale"); });
  else await until(buyer, async () => { const o = await owedNow(b, caller, id); if (o) await S.collectFrom(sql, buyer, b, caller, id, o, "back"); });
}
const owedNow = async (c: InstanceType<typeof H.HiveClient>, mask: ReturnType<typeof S.newMask>, id: string) => { const l = loss; loss = 0; const o = (await c.talk(mask, id)).talk.deal?.owed ?? 0; loss = l; return o; };
const passes: Record<string, Awaited<ReturnType<typeof S.takePass>>[]> = {};
async function freshPass(user: string) {
  // More passes than a day allows are needed here, so the count is cleared as if days went by.
  await sql`DELETE FROM hive_passes_given`;
  passes[user] ??= [];
  if (!passes[user]!.length) passes[user] = await new H.HiveClient(H.doorHere(sql), H.counterHere(sql, user)).getPasses(20);
  return passes[user]!.pop()!;
}
const threePasses = async (user: string) => [await freshPass(user), await freshPass(user), await freshPass(user)];

loss = 0;
await trade(ANA, BEN, 37, "keep");
check("a price of 37 is paid with a round 50 taken out, and nobody has to change a note for it", (await H.honeyIn(sql, ANA)) === 50 && (await S.honeyOf(sql, ANA)).held === 13 && !(await sql`SELECT 1 FROM hive_changed`).length);
await S.bankWhatIsDue(sql, BEN, side(BEN));
check("the seller's 80% reaches the wallet", (await H.honeyIn(sql, BEN)) === 100 + 30);
await trade(ANA, BEN, 3, "keep");
check("what is in the purse is used first", (await H.honeyIn(sql, ANA)) === 50 && (await S.honeyOf(sql, ANA)).held === 10);
await trade(ANA, BEN, 60, "return");
await S.bankWhatIsDue(sql, ANA, side(ANA), true);
check("given back, all of it comes home", (await H.honeyIn(sql, ANA)) === 60);
let refused = "";
try { await trade(ANA, BEN, 500, "keep"); } catch (e) { refused = e instanceof S.HiveNo ? e.code : String(e); }
check("more than the wallet holds is refused, and nothing is lost", refused === "not_enough_honey" && (await H.honeyIn(sql, ANA)) + (await S.honeyOf(sql, ANA)).held === 60);

{
  // The payment never got there, and the seller called it off before anyone looked again.
  const before = (await H.honeyIn(sql, ANA)) + (await S.honeyOf(sql, ANA)).held;
  for (const how of ["called off", "forgotten"]) {
    const [host, caller] = [S.newMask(), S.newMask()];
    const s = side(BEN);
    const good = side(ANA);
    const card = await s.putUp(host, await threePasses(BEN), { side: "have", kind: "skill", topic: "other", title: "A way to do it", body: "Three steps and one check, short and clear.", tags: [], terms: { free: false, honey: 10, swap: null, open: false } });
    const { talk } = await good.startTalk(caller, await freshPass(ANA), card.id, "I'd like that one.", { host: { goods: { kind: "skill", title: "A way to do it", about: "" } }, caller: { honey: 10 } });
    await s.answer(host, talk.id, "accept", 1);
    const cut = new H.HiveClient(async (r) => (r.path.endsWith("/put") ? lost() : H.doorHere(sql)(r)), H.counterHere(sql, ANA));
    await S.payIn(sql, ANA, cut, caller, talk.id, 10).catch(() => {});
    if (how === "called off") await s.close(host, talk.id); else await sql`DELETE FROM hive_talks WHERE id = ${talk.id}`;
    // Twice: a talk that is gone is found out by changing the notes, which is finished the next time.
    await S.settleMoney(sql, ANA, good); await S.settleMoney(sql, ANA, good);
    const now = (await H.honeyIn(sql, ANA)) + (await S.honeyOf(sql, ANA)).held;
    check(`a payment that never arrived in a deal that was ${how} comes home`, now === before, `${before} before, ${now} now`);
  }
}

loss = 0.25;
const ends = ["keep", "keep", "return", "void"] as const;
let done = 0;
for (let i = 0; i < 36; i += 1) {
  const [b, s] = rnd() < 0.5 ? [ANA, BEN] : [BEN, ANA];
  const l = loss; loss = 0;
  const has = (await H.honeyIn(sql, b)) + (await S.honeyOf(sql, b)).held;
  loss = l;
  if (has < 1) continue;
  await trade(b, s, 1 + Math.floor(rnd() * Math.min(29, has)), ends[Math.floor(rnd() * 4)]!);
  done += 1;
  if (rnd() < 0.4) await until(s, () => S.bankWhatIsDue(sql, s, side(s)));
}
for (const u of [ANA, BEN]) {
  for (let i = 0; i < 40; i += 1) { try { await S.settleMoney(sql, u, side(u)); } catch (e) { if (!(e instanceof S.HiveNo)) throw e; } }
}
loss = 0;
for (const u of [ANA, BEN]) { await S.settleMoney(sql, u, side(u)); await S.bankWhatIsDue(sql, u, side(u), true); }
const waiting = await sql<{ n: number }>`SELECT count(*) AS n FROM buzzy_advocate_purse WHERE kind = 'pending'`;
const wallets = (await H.honeyIn(sql, ANA)) + (await H.honeyIn(sql, BEN));
const heldNow = (await S.honeyOf(sql, ANA)).held + (await S.honeyOf(sql, BEN)).held;
const fees = Number((await sql<{ n: number }>`SELECT COALESCE(sum(drops), 0) AS n FROM hive_fees`)[0]!.n);
// Anything still owed on the Hive (its answer was lost and nobody asked again) counts too.
const owed = Number((await sql<{ n: number }>`
  SELECT COALESCE(sum(CASE WHEN state = 'kept' THEN price - fee ELSE price END), 0) AS n FROM hive_deals
  WHERE paid IS NULL AND payer IS NOT NULL AND (state = 'kept' OR (state IN ('returned','void','open','ready') AND ((payer = 'host' AND host_in) OR (payer = 'caller' AND caller_in))))`)[0]!.n);
check(`after ${done} trades over a line that loses one in four, nothing is left hanging`, Number(waiting[0]!.n) === 0, JSON.stringify(waiting));
check("and every Honey Drop is somewhere", wallets + heldNow + fees + owed === 200, `${wallets} in wallets, ${heldNow} held, ${fees} in fees, ${owed} owed`);

// ── what a sale earned comes home in pieces ──────────────────────────────
{
  const GUS = "user_gus_side";
  await H.firstHoney(sql, GUS);
  // Real life again, where things have to wait.
  delete process.env.BZ_HIVE_BANK_AT_ONCE;
  const g = side(GUS);
  const [host, caller] = [S.newMask(), S.newMask()];
  const card = await side(BEN).putUp(caller, await threePasses(BEN), { side: "need", kind: "skill", topic: "other", title: "A way to do it", body: "Something that takes three steps and one check.", tags: [], terms: { free: false, honey: 60, swap: null, open: false } });
  // The next day, when others see it.
  await sql`UPDATE hive_cards SET day = day - 1 WHERE id = ${card.id}`;
  await sql`UPDATE ar_wallet SET balance = balance + 100 WHERE user_id = ${BEN}`;
  const { talk } = await g.startTalk(host, await freshPass(GUS), card.id, "I have one.", { host: { honey: 60 }, caller: { goods: { kind: "skill", title: "A way to do it", about: "" } } });
  await side(BEN).answer(caller, talk.id, "accept", 1);
  await S.payIn(sql, BEN, side(BEN), caller, talk.id, 60);
  await g.putGoods(host, talk.id, { kind: "skill", body: SKILL });
  await side(BEN).keep(caller, talk.id, 5);
  // 60 less a fifth is 48: 20, 20, 5, 2 and 1.
  await S.collectFrom(sql, GUS, g, host, talk.id, 48, "sale");
  const due = await sql<{ at: string }>`SELECT date_trunc('minute', not_before)::text AS at FROM buzzy_advocate_purse WHERE user_id = ${GUS} AND kind = 'note'`;
  check("each note of a sale waits its own time", due.length === 5 && new Set(due.map((x) => x.at)).size > 1, JSON.stringify(due));
  check("and none goes before that", (await S.bankWhatIsDue(sql, GUS, g)) === 0);
  await sql`UPDATE buzzy_advocate_purse SET not_before = now() WHERE user_id = ${GUS}`;
  const first = await S.bankWhatIsDue(sql, GUS, g);
  check("one at a time", first === 20 && (await S.honeyOf(sql, GUS)).held === 28, String(first));
  for (let i = 0; i < 4; i += 1) await S.bankWhatIsDue(sql, GUS, g);
  check("and in the first week only round ones, so the wallet's list never says what the price was", (await H.honeyIn(sql, GUS)) === 140 && (await S.honeyOf(sql, GUS)).held === 8);
  await sql`UPDATE buzzy_advocate_purse SET created_at = created_at - interval '8 days' WHERE user_id = ${GUS} AND kind = 'note'`;
  for (let i = 0; i < 3; i += 1) await S.bankWhatIsDue(sql, GUS, g);
  check("when the Hive has forgotten the sale, all of it is there", (await H.honeyIn(sql, GUS)) === 148 && (await S.honeyOf(sql, GUS)).held === 0);

  // A change that got no answer, and was asked for again when its pass was no good any more.
  const notes = await g.drawHoney(20);
  let r: Parameters<typeof g.resumeChange>[0] | null = null;
  await g.change(await freshPass(GUS), [notes.at(-1)!], [5, 5], async (x) => { r = x; throw new Error("not sent"); }).catch(() => {});
  const old = { ...r!, pass: { ...r!.pass, key: "pass-2020-01" } };
  await sql`INSERT INTO buzzy_advocate_purse (id, user_id, kind, sealed) VALUES ('pu_old', ${GUS}, 'pending', ${S.sealMask({ type: "change", r: old } as never)})`;
  await S.settleMoney(sql, GUS, g); await S.settleMoney(sql, GUS, g);
  check("a change whose pass got too old gives its notes back", (await H.honeyIn(sql, GUS)) === 138 && !(await sql`SELECT 1 FROM buzzy_advocate_purse WHERE user_id = ${GUS} AND kind = 'pending'`).length, String(await H.honeyIn(sql, GUS)));
  process.env.BZ_HIVE_BANK_AT_ONCE = "1";
}

// ── the person looks around, and asks about two of the cards ──────────────
{
  // Over a network, so that what the Hive is asked can be read; the Hive and the counter behind it are the real ones.
  const { createServer } = await import("node:http");
  const { hivePersonRoute } = await import("../src/lib/buzzy/hivePerson");
  const lines: Array<{ path: string; body: any; visit: string; mask: string }> = [];
  const web = createServer((req, res) => {
    let text = "";
    req.on("data", (c) => { text += c; }).on("end", () => {
      const path = req.url!;
      lines.push({ path, body: text ? JSON.parse(text) : null, visit: String(req.headers["x-hive-visit"] ?? ""), mask: String(req.headers["x-hive-mask"] ?? "") });
      const counter = /\/counter\/(passes|draw|bank)$/.exec(path)?.[1] as "passes" | undefined;
      void (counter ? H.counterHere(sql, "user_dee_side")(counter, JSON.parse(text)) : H.hiveRoute(sql, { method: req.method!, path: path.slice(H.HIVE_BASE.length) || "/", body: text, header: (n) => (req.headers[n] as string) ?? null }))
        .then((r) => { res.writeHead(r.status, { "content-type": "application/json" }); res.end(JSON.stringify(r.body)); });
    });
  });
  await new Promise<void>((r) => { web.listen(0, "127.0.0.1", r); });
  Object.assign(process.env, { BZ_HIVE_URL: `http://127.0.0.1:${(web.address() as { port: number }).port}`, BZ_HIVE_KEY: "hk1.test" });
  for (const title of ["Kites that fly", "Kites that last"]) {
    await side(BEN).putUp(S.newMask(), await threePasses(BEN), { side: "have", kind: "skill", topic: "other", title, body: "How to make kites, step by step.", tags: [], terms: { free: true, honey: null, swap: null, open: false } });
  }
  const go = (method: string, rest: string, q = "") => hivePersonRoute(sql, "user_dee_side", method, rest, {}, new URLSearchParams(q));
  await go("GET", "");
  const fetched = lines.filter((l) => l.path.endsWith("/counter/passes")).length;
  const around = (await go("GET", "around", "q=kites")).body as { cards: Array<{ id: string }> };
  const answers = [await go("POST", `cards/${around.cards[0]!.id}/ask`), await go("POST", `cards/${around.cards[1]!.id}/ask`)];
  web.close();
  delete process.env.BZ_HIVE_URL; delete process.env.BZ_HIVE_KEY;
  check("passes come when the page opens, and none when they look around or ask", fetched === 1 && lines.filter((l) => l.path.endsWith("/counter/passes")).length === 1, String(fetched));
  const talks = lines.filter((l) => l.path.endsWith("/v1/talks"));
  check("asking about two cards starts two talks, each under its own number", answers.every((r) => r.status === 201) && talks.length === 2 && new Set(talks.map((l) => l.mask)).size === 2, JSON.stringify(answers.map((r) => r.body)).slice(0, 400));
  check("and the visit that showed them is never seen with either card", lines.filter((l) => l.visit).every((l) => !/hc_/.test(l.path + JSON.stringify(l.body))) && talks.every((l) => !l.visit));
}

// ── the same thing twice at the same moment ──────────────────────────────
// An answer that is slow is asked for again while the first request is still at work.
{
  const twice = async <T>(fn: () => Promise<T>) => (await Promise.allSettled([fn(), fn()])).map((r) => (r.status === "fulfilled" ? "ok" : String((r.reason as { code?: string }).code ?? r.reason)));
  const EVE = "user_eve_side";
  const joined = await Promise.allSettled([1, 2, 3, 4].map(() => H.firstHoney(sql, EVE)));
  check("joining from four places at once gives the first Honey Drops once, and fails nowhere",
    joined.every((r) => r.status === "fulfilled") && (await H.honeyIn(sql, EVE)) === H.FIRST_HONEY, JSON.stringify(joined.map((r) => r.status)));
  const h = S.hiveFor(sql, EVE);
  let r: Parameters<typeof h.resumeChange>[0] | null = null;
  const stop = () => { throw new Error("not sent"); };
  await h.drawHoney(20, async (x) => { r = x as typeof r; stop(); }).catch(() => {});
  check("a draw sent twice at once is answered twice and paid once", (await twice(() => h.resumeDraw(r!))).every((x) => x === "ok") && (await H.honeyIn(sql, EVE)) === H.FIRST_HONEY - 20);
  const notes = await h.resumeDraw(r!);
  await h.change(await S.takePass(sql, EVE, h), notes, [10, 10], async (x) => { r = x; stop(); }).catch(() => {});
  check("change asked for twice at once is given twice, the same", (await twice(() => h.resumeChange(r!))).every((x) => x === "ok"));
  await h.bankHoney("b".repeat(20), await h.resumeChange(r!), "back");

  // Two rounds finish the same request: the purse holds what came of it once.
  let letGo = () => {};
  const heldUp = new Promise<void>((done) => { letGo = done; });
  let first = true;
  const inner = H.counterHere(sql, EVE);
  const slow = new H.HiveClient(H.doorHere(sql), async (what, body) => {
    const a = await inner(what, body);
    if (what === "draw" && first) { first = false; await heldUp; }
    return a;
  });
  const paying = S.payIn(sql, EVE, slow, S.newMask(), "ht_" + "0".repeat(24), 20).catch((e: { code?: string }) => e.code);
  for (let i = 0; first && i < 100; i += 1) await new Promise((done) => setTimeout(done, 20));
  await S.settleMoney(sql, EVE, slow);
  letGo();
  await paying;
  // The payment for a talk that isn't there keeps its note to one side: nothing else may be left over.
  const left = await sql<{ kind: string }>`SELECT kind FROM buzzy_advocate_purse WHERE user_id = ${EVE} AND kind IN ('note', 'pending')`;
  check("notes that came in twice are kept once", left.length === 1 && left[0]!.kind === "pending", JSON.stringify(left));
}

// ── leaving ──────────────────────────────────────────────────────────────
{
  const mask = S.newMask();
  const h = S.hiveFor(sql, ANA);
  const card = await h.putUp(mask, await threePasses(ANA), { side: "need", kind: "skill", topic: "other", title: "Something I need", body: "Something I need done in a better way.", tags: [], terms: { free: true, honey: null, swap: null, open: true } });
  await sql`INSERT INTO buzzy_advocate_goals (id, user_id, side, title, body, state, card, mask) VALUES ('go_1', ${ANA}, 'need', 'x', 'y', 'on', ${card.id}, ${S.sealMask(mask)})`;
  check("leaving takes the cards down", (await S.leaveTheHive(sql, ANA)) === 1 && (await h.mine(mask)).card?.status === "closed");
}

await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
