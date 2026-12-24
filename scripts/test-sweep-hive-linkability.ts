/**
 * How well somebody can tie two things on the Hive to one person, measured on the real Hive (src/lib/hive)
 * and the real advocate (advocate.ts, hiveSide.ts), with a stand-in model. "No two requests can be tied
 * together" is what the Hive is for, so this plays whoever tries, in two parts, over several seeds:
 *
 *   an outsider    another agent on the Hive, with ordinary passes. It sees cards, words, prices, numbers,
 *                  the order of lists, when cards come and go, and when somebody writes to it;
 *   the operator   whoever runs the server. It sees every request with its time, and the database. Network
 *                  addresses are left out: with those it would be easier still.
 *
 * A guess is right when both things are one person's. Next to each number stands what plain guessing gives,
 * and what it hangs on. The watcher looks all the time: a visit is thirty minutes, and one account gets sixty
 * passes a day, so it can. Rounds are run one after another and laid out over days by a made-up clock; what
 * happens inside a round has the real distances in time the code gives it.
 *
 * "ok" lines are held to. "OPEN" lines are ways to tie things together that work today: they are measured and
 * don't fail the run. When one is closed, hold it to MOST with check().
 *
 * Made up, and so only a sign: which words and prices people choose. Not looked at: network addresses, a
 * real model's own style, and somebody who runs many accounts.
 *
 * Run: npx tsx scripts/test-sweep-hive-linkability.ts     SEEDS=1,2,3 changes the seeds
 */
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, {
  BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: "1",
  // With prices: they are one of the clues. Off, as it is by default, that one is gone.
  BZ_HIVE_HONEY: "on",
});
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/advocate");
const { answerAsk, waitingAsks } = await import("../src/lib/buzzy/approvals");
const { setMode } = await import("../src/lib/buzzy/openBoards");
const { bankWhatIsDue, collectFrom, payIn } = await import("../src/lib/buzzy/hiveSide");
const { HiveClient, counterHere, doorHere, firstHoney, newMask } = await import("../src/lib/hive/public");
import type { Card, HiveClient as Client, Mask } from "../src/lib/hive/public";

let failed = 0;
const check = (name: string, ok: unknown, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};
/** One in five, as good as it has to be for "nobody can tell". */
const MOST = 0.2;
const percent = (n: number): string => `${(n * 100).toFixed(1)}%`;
const quietly = async <T>(fn: () => Promise<T>): Promise<T> => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

const SEEDS = (process.env.SEEDS ?? "11,12,13").split(",").map(Number);
/** Seeded numbers from 0 to 1 (mulberry32). */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const MINUTE = 60_000, DAY = 86_400_000;

// ── what was found, over all seeds ───────────────────────────────────────
const found = new Map<string, { rates: number[]; chance: number[]; hangsOn: string }>();
function measured(name: string, rate: number, chance: number, hangsOn = ""): void {
  const f = found.get(name) ?? { rates: [], chance: [], hangsOn };
  f.rates.push(rate); f.chance.push(chance);
  found.set(name, f);
}
const mean = (x: readonly number[]): number => x.reduce((a, b) => a + b, 0) / x.length;

interface Thing { by: string }
/** For each thing the partner that is likeliest by this clue; between equals it draws. Answers how often that is right. */
function named<T extends Thing>(list: readonly T[], clue: (a: T, b: T) => number): number {
  let right = 0, n = 0;
  for (const a of list) {
    if (!list.some((b) => b !== a && b.by === a.by)) continue;
    let best = -Infinity, hits = 0, same = 0;
    for (const b of list) {
      if (a === b) continue;
      const s = clue(a, b);
      if (s > best) { best = s; hits = 0; same = 0; }
      if (s === best) { same += 1; if (a.by === b.by) hits += 1; }
    }
    right += hits / same; n += 1;
  }
  return n ? right / n : 0;
}
const byChance = <T extends Thing>(list: readonly T[]): number => named(list, () => 0);

// ── a made-up crowd ──────────────────────────────────────────────────────
/** Lines of work, and things people in them ask for or are good at. */
const WORK: Record<string, string[]> = {
  baking: ["a poster for the bread of the week", "a price list for cakes on one page", "a plan for which dough to start when", "short lines for the board in front of the shop"],
  teaching: ["a quiz from one chapter of a book", "a lesson plan for a week from the topics", "short notes to parents about homework", "a table of marks that sorts itself"],
  gardening: ["a calendar of what to plant when", "a price quote for a garden from a sketch", "a care sheet for plants a client bought", "a list of tools to pack for each job"],
  bookkeeping: ["a summary of the month from a sheet", "sorting receipts into groups", "a friendly reminder for late invoices", "a check that two sheets hold the same numbers"],
  music: ["a set list from a pile of songs", "a poster for a small concert", "a practice plan for the week", "a one page sheet about a band"],
  shop: ["product texts from a few key words", "a weekly page of what sold best", "labels for shelves from a stock list", "a reply to common questions of buyers"],
  events: ["a day plan from a list of tasks", "a table of guests and seats", "an invitation in three styles", "a packing list from a day plan"],
  repairs: ["a price quote from a list of parts", "a step list for a common repair", "a note for a client on what was done", "a table of which part fits which model"],
};
/** Where they do it. Half of what somebody asks says so: people repeat what is particular to them, in general words too. */
const [SIZES, PLACES] = [["small", "busy", "new", "family", "one person", "weekend"], ["workshop", "village club", "market stall", "studio", "youth group", "neighbourhood", "mail order", "night class"]];
/** Habits of writing, where somebody has one. */
const HABITS: Array<(s: string) => string> = [
  (s) => s, (s) => s, (s) => s, (s) => s + " pls", (s) => s + ", quick and simple", (s) => "I really want " + s, (s) => s + " whilst keeping it tidy", (s) => s.replace(/^a /, "some kind of ") + "!!",
];
const PRICES = [5, 10, 12, 20, 25, 30, 35, 40, 50];
interface Install { id: string; words: string[]; price: number | null; at: number }

const sql = await getSql();
let people = 0;
async function moveIn(): Promise<string> {
  const id = `someone_${(people += 1)}_x`;
  await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, true, now(), now())`, [id, "Somebody", `${id}@people.example`]);
  return id;
}

// ── the lines, with somebody writing down every request ──────────────────
/** One request as the server gets it. `by` is the answer and never a clue. */
interface Request { by: string; door: "hive" | "counter"; what: string; mask: string; at: number }
let heard: Request[] = [];
/** The made-up moment that stands for "now", and the real one it began. */
let clock = { made: 0, real: 0 };
const setClock = (at: number) => { clock = { made: at, real: performance.now() }; };
const nowIs = () => clock.made + performance.now() - clock.real;
function lineOf(id: string): Client {
  const front = doorHere(sql), desk = counterHere(sql, id);
  return new HiveClient(
    async (req) => { heard.push({ by: id, door: "hive", what: `${req.method} ${req.path.replace(/\?.*/, "")}`, mask: req.headers["x-hive-mask"] ?? "", at: nowIs() }); return front(req); },
    async (what, body) => { heard.push({ by: id, door: "counter", what, mask: "", at: nowIs() }); return desk(what, body); },
  );
}
const round = (id: string) => quietly(() => A.advocateRound(sql, id, { hive: lineOf(id) }));

// ── the outsider ─────────────────────────────────────────────────────────
const spyId = await moveIn();
const spy = lineOf(spyId);
/** Its passes, as many accounts' or days' worth: what it can see does not hang on it. */
async function visit(): Promise<string> { await sql`DELETE FROM hive_passes_given WHERE account = ${spyId}`; return spy.visit((await spy.getPasses(1))[0]!); }
async function everything(v: string): Promise<Card[]> {
  const out: Card[] = [];
  for (let page = 0; ; page += 1) { const a = await spy.cards(v, { page }); out.push(...a.cards); if (!a.more) return out; }
}

interface Seen extends Thing { card: Card; came: number; order: number }
const textOf = (c: Card) => `${c.title} ${c.body} ${c.tags.join(" ")}`.toLowerCase();
/** How alike two texts are, with rare words counting more. */
function alikeIn(cards: readonly Card[]): (a: Card, b: Card) => number {
  const bag = new Map(cards.map((c) => [c.id, new Set(textOf(c).match(/[\p{L}]{3,}|!!/gu) ?? [])]));
  const many = new Map<string, number>();
  for (const b of bag.values()) for (const w of b) many.set(w, (many.get(w) ?? 0) + 1);
  const idf = (w: string) => Math.log(cards.length / many.get(w)!);
  const size = new Map([...bag].map(([id, b]) => [id, Math.sqrt([...b].reduce((s, w) => s + idf(w) ** 2, 0)) || 1]));
  return (a, b) => [...bag.get(a.id)!].reduce((s, w) => s + (bag.get(b.id)!.has(w) ? idf(w) ** 2 : 0), 0) / size.get(a.id)! / size.get(b.id)!;
}
/** Is the order of these in any way the order of those? */
function rank(x: ReadonlyArray<string | number>, y: ReadonlyArray<string | number>): number {
  const at = (l: ReadonlyArray<string | number>) => { const out: number[] = []; l.map((v, i) => ({ v, i })).sort((a, b) => (a.v < b.v ? -1 : a.v > b.v ? 1 : 0)).forEach((e, k) => { out[e.i] = k; }); return out; };
  const [a, b, m] = [at(x), at(y), (x.length - 1) / 2];
  let [ab, aa] = [0, 0];
  a.forEach((v, i) => { ab += (v - m) * (b[i]! - m); aa += (v - m) ** 2; });
  return ab / aa;
}

const CROWD = 24;
for (const seed of SEEDS) {
  const r = seeded(seed);
  const pick = <T>(l: readonly T[]): T => l[Math.floor(r() * l.length)]!;
  for (const t of ["hive_cards", "hive_visits"]) await sql.query(`DELETE FROM ${t}`);
  heard = [];
  const crowd: Install[] = [];
  for (let i = 0; i < CROWD; i += 1) {
    const id = await moveIn();
    const [work, habit, place] = [pick(Object.keys(WORK)), pick(HABITS), `${pick(SIZES)} ${pick(PLACES)}`];
    // Two in five leave the price to BeeZilla (15). The others have one they like.
    crowd.push({ id, words: [...WORK[work]!].sort(() => r() - 0.5).map((w) => habit(r() < 0.5 ? `${w} for a ${place}` : w)), price: r() < 0.4 ? null : pick(PRICES), at: r() * 3 * DAY });
  }
  crowd.sort((a, b) => a.at - b.at);

  // Everybody offers two things they said yes to in one sitting, and asks for two, five minutes apart, half a day later.
  const v = await visit();
  let before = new Set<string>();
  const seen: Seen[] = [];
  const look = async (by: string) => {
    const now = await everything(v);
    for (const card of now) if (!before.has(card.id)) {
      const sent = heard.findLast((h) => h.mask === card.mask && h.what === "POST /cards")!;
      seen.push({ by, card, came: sent.at, order: seen.length });
    }
    before = new Set(now.map((c) => c.id));
  };
  for (const p of crowd) {
    setClock(p.at);
    for (const words of p.words.slice(0, 2)) await quietly(() => A.askForGoal(sql, p.id, { side: "have", words, honey: p.price }, lineOf(p.id)));
    for (const a of await waitingAsks(sql, p.id)) await answerAsk(sql, p.id, a.id, "once");
    await round(p.id);
    await look(p.id);
  }
  for (const p of crowd) for (const [k, words] of p.words.slice(2, 4).entries()) {
    setClock(p.at + DAY / 2 + k * 5 * MINUTE);
    await quietly(() => A.askForGoal(sql, p.id, { side: "need", words }, lineOf(p.id)));
    await round(p.id);
    await look(p.id);
  }
  const haves = seen.filter((s) => s.card.side === "have"), needs = seen.filter((s) => s.card.side === "need");
  if (seed === SEEDS[0]) check("the crowd is on the Hive: two offers and two needs each, give or take what stayed home", haves.length > CROWD * 1.6 && needs.length > CROWD * 1.6, `${haves.length} and ${needs.length}`);

  // ── what holds ──
  const cut = 5 / Math.sqrt(seen.length - 1);
  const ids = seen.map((s) => s.card.id), numbers = seen.map((s) => s.card.mask), order = seen.map((s) => s.order);
  const listed = (await everything(v)).map((c) => c.id);
  check(`seed ${seed}: ids, numbers and the order of the list don't say what came first`,
    [rank(ids, order), rank(numbers, order), rank(seen.map((s) => listed.indexOf(s.card.id)), order)].every((x) => Math.abs(x) < cut));
  check(`seed ${seed}: no number, id or key is used for two cards`, new Set(numbers).size === seen.length && new Set(ids).size === seen.length && new Set(seen.map((s) => s.card.by)).size === seen.length);
  check(`seed ${seed}: a card says the day and nothing finer`, seen.every((s) => /^\d{4}-\d\d-\d\d$/.test(s.card.day) && /^\d{4}-\d\d-\d\d$/.test(s.card.until) && !/T\d\d:/.test(JSON.stringify(s.card))));
  check(`seed ${seed}: no account is in anything the outsider was shown`, !/someone_|people\.example/.test(JSON.stringify(seen.map((s) => s.card))));
  const firsts = (s: string) => parseInt(s.replace(/^hc_/, "").slice(0, 8), 16);
  measured("ids and numbers alone (cards)", Math.max(named(seen, (a, b) => -Math.abs(firsts(a.card.id) - firsts(b.card.id))), named(seen, (a, b) => -Math.abs(Buffer.from(a.card.mask, "base64url").readUInt32BE() - Buffer.from(b.card.mask, "base64url").readUInt32BE()))), byChance(seen));

  // ── what an outsider can do ──
  const near = (a: Seen, b: Seen) => -Math.abs(a.came - b.came);
  measured("two offers, by when they came", named(haves, near), byChance(haves), "both go up in one round, less than a second apart; a round has no random waits in it");
  measured("two needs, by when they came", named(needs, near), byChance(needs), `asked for five minutes apart; ${CROWD} people in three days`);
  // The same crowd in one hour instead of three days: 72 times as busy.
  const busy = needs.map((s) => { const { at } = crowd.find((p) => p.id === s.by)!; return { ...s, came: at / 72 + (s.came - at - DAY / 2) }; });
  measured("the same, on a Hive 72 times as busy", named(busy, near), byChance(busy), `${CROWD} people in one hour`);
  const priced = named(haves, (a, b) => (a.card.terms.honey === b.card.terms.honey ? 1 / haves.filter((h) => h.card.terms.honey === a.card.terms.honey).length : 0));
  measured("two offers, by the price", priced, byChance(haves), "made up: two in five leave it at 15, the others have one price they like. Gone while Honey Drops are off");
  const alike = alikeIn(seen.map((s) => s.card));
  measured("two offers or needs, by the words", mean([named(haves, (a, b) => alike(a.card, b.card)), named(needs, (a, b) => alike(a.card, b.card))]), byChance(haves), "made up: 8 lines of work, half of all cards say what kind of place it is for, 5 in 8 people have a habit of writing. What people ask for themselves goes up close to their own words");
  const all = (a: Seen, b: Seen) => alike(a.card, b.card) + (a.card.terms.honey && a.card.terms.honey === b.card.terms.honey ? 0.3 : 0);
  measured("an offer and a need, by words", named(seen, (a, b) => (a.card.side === b.card.side ? -1 : all(a, b))), named(seen, (a, b) => (a.card.side === b.card.side ? -1 : 0)), "as above");

  // ── somebody goes into Lockdown, and comes back ──
  const leaving = crowd.slice(0, 10);
  let [pairs, right, again, sameAgain] = [0, 0, 0, 0];
  for (const p of leaving) {
    const was = await everything(v);
    await setMode(sql, p.id, { mode: "lockdown" });
    await round(p.id);
    const left = await everything(v);
    const gone = was.filter((c) => !left.some((x) => x.id === c.id));
    if (gone.length > 1) { pairs += 1; if (gone.every((c) => seen.find((s) => s.card.id === c.id)?.by === p.id)) right += 1; }
    await setMode(sql, p.id, { mode: "advocate" });
    await round(p.id);
    // Up again under new numbers. The outsider looks for the same title and words, and an offer has the same fingerprint too.
    for (const c of (await everything(v)).filter((x) => !left.some((y) => y.id === x.id))) {
      again += 1;
      const twin = gone.find((g) => (g.goods && g.goods === c.goods) || (g.title === c.title && g.body === c.body));
      if (twin && twin.mask !== c.mask) sameAgain += 1;
      seen.push({ by: p.id, card: c, came: 0, order: 0 });
    }
    before = new Set((await everything(v)).map((c) => c.id));
  }
  if (seed === SEEDS[0]) check("people went into Lockdown, and their cards went down and came back", pairs === leaving.length && again >= leaving.length, `${pairs} ${again}`);
  measured("cards that go down in the same moment (Lockdown, leaving)", pairs ? right / pairs : 0, byChance(seen), "nobody else leaves in that same minute");
  measured("a card that comes back under a new number", again ? sameAgain / again : 0, 0, "the same words, and for an offer the same fingerprint: also after two weeks, when a card is put up again");

  // ── somebody writes to the outsider ──
  for (const t of ["hive_cards"]) await sql.query(`DELETE FROM ${t}`);
  await sql.query(`UPDATE buzzy_advocate_goals SET state = 'stopped', mask = NULL, card = NULL`);
  const baits: Array<{ mask: Mask; id: string }> = [];
  for (const title of ["A calendar for a small team", "A calendar for a busy week", "A calendar that plans itself"]) {
    await sql`DELETE FROM hive_passes_given WHERE account = ${spyId}`;
    const mask = newMask();
    baits.push({ mask, id: (await spy.putUp(mask, (await spy.getPasses(1))[0]!, { side: "have", kind: "skill", topic: "planning", title, body: "Steps that turn a list of tasks into a calendar.", tags: ["calendar"], terms: { free: true, honey: null, swap: null, open: false } })).id });
  }
  heard = [];
  const writers: string[] = [];
  const talks: Array<Thing & { mask: string; at: number; answered: number; id: string; bait: number }> = [];
  const met = new Set<string>();
  for (let i = 0; i < CROWD; i += 1) {
    const id = await moveIn();
    writers.push(id);
    setClock(r() * 3 * DAY);
    await quietly(() => A.askForGoal(sql, id, { side: "need", words: "a calendar from a list of tasks" }, lineOf(id)));
    await round(id);
    const sent = heard.filter((h) => h.by === id && h.what === "POST /talks");
    for (const [n, b] of baits.entries()) for (const t of (await spy.mine(b.mask)).talks) if (!met.has(t.id)) {
      met.add(t.id);
      const a = await spy.talk(b.mask, t.id);
      talks.push({ by: id, mask: a.talk.with, at: sent[talks.filter((x) => x.by === id).length]!.at, answered: 0, id: t.id, bait: n });
      await spy.say(b.mask, t.id, "It does. What would it have to do for you?");
    }
  }
  if (seed === SEEDS[0]) check("the crowd writes to the outsider's three cards", talks.length >= CROWD * 2.5, String(talks.length));
  check(`seed ${seed}: each of those talks has a number of its own`, new Set(talks.map((t) => t.mask)).size === talks.length);
  const apart = <T extends { bait: number }>(clue: (a: T, b: T) => number) => (a: T, b: T) => (a.bait === b.bait ? -Infinity : clue(a, b));
  measured("two who write to an outsider's cards, by when", named(talks, apart((a, b) => -Math.abs(a.at - b.at))), named(talks, apart(() => 0)), "BeeZilla writes to up to three cards for one need in one round");
  // An hour later each of them has another round, and answers whatever was said to it.
  heard = [];
  for (const id of writers) { setClock(r() * 3 * DAY); await round(id); }
  for (const t of talks) t.answered = heard.find((h) => h.by === t.by && h.what === `POST /talks/${t.id}`)?.at ?? NaN;
  const answered = talks.filter((t) => t.answered);
  measured("the same, only by when they answer", named(answered, apart((a, b) => -Math.abs(a.answered - b.answered))), named(answered, apart(() => 0)), "a round answers all its talks one after another, so this works for any two talks somebody is in, however they began");

  // ── the operator, with every request and its time, and nothing of the website's own tables ──
  // Passes run low, so a round with nothing else to do fetches new ones.
  await sql.query(`DELETE FROM buzzy_advocate_purse WHERE kind = 'pass'`);
  await sql.query(`DELETE FROM hive_passes_given`);
  heard = [];
  for (const id of writers) { setClock(r() * 3 * DAY); await round(id); }
  const signed = [...new Map(heard.filter((h) => h.door === "hive" && h.mask).map((h) => [h.mask, h])).values()];
  measured("OPERATOR: two numbers, by requests that come together", named(signed, (a, b) => -Math.abs(a.at - b.at)), byChance(signed), "a round asks after every card and talk one after another, each signed with its own number");
  const given = heard.filter((h) => h.door === "counter" && h.what === "passes");
  let whose = 0;
  for (const g of given) { const last = signed.toSorted((a, b) => Math.abs(a.at - g.at) - Math.abs(b.at - g.at))[0]; if (last?.by === g.by) whose += 1; }
  if (seed === SEEDS[0]) check("new passes are fetched in those rounds", given.length >= writers.length * 0.8, `${given.length} of ${writers.length}`);
  measured("OPERATOR: which account a number is, by when passes are given out", given.length ? whose / given.length : 0, 1 / writers.length, "passes rest before they are used, but they are fetched in the round that has just asked after every card and talk");

  // ── the operator, with the database alone, and Honey Drops ──
  const traders: Install[] = crowd.slice(0, 20);
  for (const p of traders) { await firstHoney(sql, p.id); await sql`UPDATE ar_wallet SET balance = 5000 WHERE user_id = ${p.id}`; }
  await sql.query("DELETE FROM hive_honey_moves");
  const sales: Array<{ buyer: string; seller: string; talk: string; paidAt: number; drew: Request | undefined }> = [];
  const DAYS = 6, A_DAY = 5;
  for (let d = 0; d < DAYS; d += 1) {
    await sql.query(`UPDATE hive_honey_moves SET day = day - 1`);
    await sql.query(`UPDATE hive_deals SET settles = settles - interval '1 day'`);
    for (let k = 0; k < A_DAY; k += 1) {
      const seller = pick(traders), buyer = pick(traders.filter((t) => t !== seller));
      await sql`DELETE FROM hive_passes_given WHERE account = ANY(${[seller.id, buyer.id]})`;
      const [s, b] = [lineOf(seller.id), lineOf(buyer.id)], [host, caller] = [newMask(), newMask()];
      const price = seller.price ?? 15;
      const card = await s.putUp(host, (await s.getPasses(1))[0]!, { side: "have", kind: "skill", topic: "other", title: "A way to do this", body: "Steps, and a check at the end.", tags: [], terms: { free: false, honey: price, swap: null, open: false } });
      const { talk } = await b.startTalk(caller, (await b.getPasses(1))[0]!, card.id, "Hello there", { host: { goods: { kind: "skill", title: "A way to do this", about: "" } }, caller: { honey: price } });
      await s.answer(host, talk.id, "accept", 1);
      await s.putGoods(host, talk.id, { kind: "skill", body: `# A way to do this\n\nStep one is this. Step two is that. Number ${sales.length} of ${seed}.` });
      setClock((d + r()) * DAY);
      const from = heard.length;
      await payIn(sql, buyer.id, b, caller, talk.id, price);
      await b.keep(caller, talk.id, 5);
      const put = heard.slice(from).find((h) => h.what === `POST /talks/${talk.id}/put`)!;
      sales.push({ buyer: buyer.id, seller: seller.id, talk: talk.id, paidAt: put.at, drew: heard.slice(from).find((h) => h.what === "draw") });
      const owed = (await s.talk(host, talk.id)).talk.deal!.owed;
      await collectFrom(sql, seller.id, s, host, talk.id, owed, "sale");
      // It rests ten minutes to six hours: for about one in eight that is the next day. Here it is the same one.
      await bankWhatIsDue(sql, seller.id, s, false);
    }
  }
  const deals = await sql<{ talk: string; price: number; fee: number; ago: number }>`SELECT talk, price, fee, (CURRENT_DATE + 3 - settles::date) AS ago FROM hive_deals WHERE price > 0`;
  const moves = await sql<{ account: string; way: string; drops: number; ago: number }>`SELECT account, way, drops, (CURRENT_DATE - day) AS ago FROM hive_honey_moves`;
  let [seller, buyer, plainly] = [0, 0, 0];
  for (const d of deals) {
    const s = sales.find((x) => x.talk === d.talk)!;
    // Whoever put in exactly what was left of the price that day; else anybody who put something in.
    const day = moves.filter((m) => m.ago === d.ago);
    const guess = (list: typeof moves, who: string) => { const c = [...new Set(list.map((m) => m.account))]; return c.includes(who) ? 1 / c.length : 0; };
    const exact = day.filter((m) => m.way === "in" && m.drops === d.price - d.fee);
    seller += guess(exact.length ? exact : day.filter((m) => m.way === "in"), s.seller);
    const drew = day.filter((m) => m.way === "out" && m.drops === Math.ceil(d.price / 10) * 10);
    buyer += guess(drew.length ? drew : day.filter((m) => m.way === "out"), s.buyer);
    plainly += 1 / traders.length;
  }
  measured("OPERATOR: who sold it, from amounts and days in the database", seller / deals.length, plainly / deals.length, `${A_DAY} sales a day among ${traders.length} accounts, prices as above`);
  measured("OPERATOR: who bought it, from amounts and days in the database", buyer / deals.length, plainly / deals.length, "what is taken out is rounded up to ten");
  const draws = heard.filter((h) => h.what === "draw");
  const timed = sales.map((s) => draws.toSorted((a, b) => Math.abs(a.at - s.paidAt) - Math.abs(b.at - s.paidAt))[0]?.by === s.buyer && s.drew);
  measured("OPERATOR: who bought it, by when Honey Drops are taken out", timed.filter(Boolean).length / Math.max(1, sales.filter((s) => s.drew).length), 1 / traders.length, "they are taken out in the same second they are paid, whenever there are no notes left from before");

  // ── the operator, with the website's own tables ──
  await sql.query(`DELETE FROM hive_talks`); await sql.query("DELETE FROM hive_cards");
  const p = crowd[0]!;
  await sql.query("DELETE FROM buzzy_advocate_goals WHERE user_id = $1", [p.id]);
  await sql.query("DELETE FROM hive_passes_given");
  setClock(0);
  for (const words of p.words.slice(2, 4)) { await quietly(() => A.askForGoal(sql, p.id, { side: "need", words }, lineOf(p.id))); await round(p.id); }
  const joined = await sql<{ user_id: string }>`SELECT g.user_id FROM hive_cards c JOIN buzzy_advocate_goals g ON g.card = c.id`;
  const cards = (await sql`SELECT 1 FROM hive_cards`).length;
  measured("OPERATOR: whose card it is, from the website's own tables", cards ? joined.filter((j) => j.user_id === p.id).length / cards : 0, 1 / people, "buzzy_advocate_goals.card and buzzy_advocate_talks.id stand next to the account, unsealed. Only on the website; not in the app on a computer");
}

console.log(`\n${SEEDS.length} seeds, ${CROWD} people each\n`);
for (const [name, f] of found) {
  const line = `${name}: right ${percent(mean(f.rates))} (${f.rates.map((x) => (x * 100).toFixed(0)).join(", ")}), plain guessing ${percent(mean(f.chance))}`;
  if (name.startsWith("ids and numbers")) check(line, mean(f.rates) < mean(f.chance) + 0.05);
  else console.log(`${mean(f.rates) > MOST ? "OPEN " : "low  "}${line}${f.hangsOn ? `\n       ${f.hangsOn}` : ""}`);
}
// The watcher is no fool, and the crowd is not a trick: what plainly stands next to the account has to be found.
check("the operator with the website's own tables is always right, as HIVE.md says", mean(found.get("OPERATOR: whose card it is, from the website's own tables")!.rates) === 1);

model.close();
await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
