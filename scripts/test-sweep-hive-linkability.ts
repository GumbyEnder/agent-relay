/**
 * How well somebody can tie two things on the Hive to one person, measured on the real Hive (src/lib/hive)
 * and the real advocate (advocate.ts, hivePace.ts), with a stand-in model. "No two requests can be tied
 * together" is what the Hive is for, so this plays whoever tries, in two parts, over several seeds:
 *
 *   an outsider    another agent on the Hive, with ordinary passes. It sees cards, words, prices, numbers,
 *                  the order of lists, which day cards come and go, and the second somebody writes to it;
 *   the operator   whoever runs the server. It sees every request with its time, and the database. Network
 *                  addresses are left out: with those it would be easier still.
 *
 * Both know how it works. For each thing they name the likeliest partner twice, and the better of the two counts: the one
 * nearest in time, and the one whose distance in time is likeliest for one person, learned from the other seeds, where
 * they are told the answers. A guess is right when both things are one person's. Next to each number stands plain guessing.
 *
 * Nothing is switched off: a made-up clock lets the days go by (hive-clock.ts), and everybody's worker comes round when it
 * said it would. A round in which nobody has anything to say changes nothing others see, so while people only wait for the
 * moment something new may go out, the rounds between are left out.   BEFORE=1 has everything at once, as it was before the
 * waits: what this finds then is what they are for.
 *
 * "ok" lines are held to. "OPEN" lines are ways to tie things together that work today: they are measured and
 * don't fail the run. HIVE.md has them in its table.
 *
 * Made up, and so only a sign: which words and prices people choose. Not looked at: network addresses, a
 * real model's own style, somebody who runs many accounts, and everything taken together at once.
 *
 * Run: npx tsx scripts/test-sweep-hive-linkability.ts     SEEDS=1,2,3 changes the seeds
 */
delete process.env.DATABASE_URL;
const BEFORE = process.env.BEFORE === "1";
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, {
  BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: BEFORE ? "1" : "",
  // With prices: they are one of the clues. Off, as it is by default, that one is gone.
  BZ_HIVE_HONEY: "on", BZ_HIVE_HONEY_A_DAY: "100000", BZ_HIVE_HONEY_A_MONTH: "100000",
});
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/advocate");
const { answerAsk, waitingAsks } = await import("../src/lib/buzzy/approvals");
const { setMode } = await import("../src/lib/buzzy/openBoards");
const { bankWhatIsDue, collectFrom, payIn, stockPasses } = await import("../src/lib/buzzy/hiveSide");
const { HiveClient, LIMITS, counterHere, doorHere, firstHoney, hiveSweep, maskNumber, newMask } = await import("../src/lib/hive/public");
const { madeUpClock, realNow } = await import("./hive-clock");
import type { Card, CardDraft, HiveClient as Client, Mask } from "../src/lib/hive/public";

const started = realNow();
let failed = 0;
const check = (name: string, ok: unknown, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};
const percent = (n: number): string => `${(n * 100).toFixed(0)}`;
const quietly = async <T>(fn: () => Promise<T>): Promise<T> => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

const SEEDS = (process.env.SEEDS ?? "11,12").split(",").map(Number);
/** Seeded numbers from 0 to 1 (mulberry32). The waits themselves are drawn by the code, and differ each time. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const mean = (x: readonly number[]): number => x.reduce((a, b) => a + b, 0) / x.length;

// ── somebody who guesses ─────────────────────────────────────────────────
interface Thing { by: string; at: number; /** Never compared with one of the same kind: two that write to one card are two people. */ not?: string }
const may = (a: Thing, b: Thing) => a !== b && !(a.not !== undefined && a.not === b.not);
/** For each thing the partner that is likeliest by this clue; between equals it draws. Answers how often that is right. */
function named<T extends Thing>(list: readonly T[], clue: (a: T, b: T) => number): number {
  let right = 0, n = 0;
  for (const a of list) {
    if (!list.some((b) => may(a, b) && b.by === a.by)) continue;
    let best = -Infinity, hits = 0, same = 0;
    for (const b of list) {
      if (!may(a, b)) continue;
      const s = clue(a, b);
      if (s > best) { best = s; hits = 0; same = 0; }
      if (s === best) { same += 1; if (a.by === b.by) hits += 1; }
    }
    right += hits / same; n += 1;
  }
  return n ? right / n : 0;
}
const byChance = <T extends Thing>(list: readonly T[]): number => named(list, () => 0);
const apart = (a: Thing, b: Thing) => Math.abs(a.at - b.at);
/** In which of these steps is this distance in time: finer the nearer. */
const STEPS = [1000, 10_000, MINUTE, 5 * MINUTE, 15 * MINUTE, 30 * MINUTE, 45 * MINUTE, HOUR, 2 * HOUR, 3 * HOUR, 4 * HOUR, 6 * HOUR, 9 * HOUR, 12 * HOUR, 18 * HOUR, DAY, 2 * DAY, 3 * DAY];
const step = (ms: number) => { const i = STEPS.findIndex((s) => ms < s); return i < 0 ? STEPS.length : i; };
/** How much likelier each step is for two things of one person than for two of different people, in these lists. */
function learned(lists: readonly (readonly Thing[])[], of: (a: Thing, b: Thing) => number): (a: Thing, b: Thing) => number {
  const [own, not] = [new Map<number, number>(), new Map<number, number>()];
  let [o, n] = [0, 0];
  for (const l of lists) for (const a of l) for (const b of l) {
    if (!may(a, b)) continue;
    const [m, k] = [a.by === b.by ? own : not, of(a, b)];
    m.set(k, (m.get(k) ?? 0) + 1);
    if (a.by === b.by) o += 1; else n += 1;
  }
  return (a, b) => { const k = of(a, b); return ((own.get(k) ?? 0) + 0.5) / (o + 10) / (((not.get(k) ?? 0) + 0.5) / (n + 10)); };
}

/** What there is to guess at, seed by seed, and what was found in words, prices and the database. */
const byTime = new Map<string, { lists: Thing[][]; why: string; of?: (a: Thing, b: Thing) => number }>();
function timed(name: string, list: Thing[], why: string, of?: (a: Thing, b: Thing) => number): void {
  const t = byTime.get(name) ?? { lists: [], why, of };
  t.lists.push(list);
  byTime.set(name, t);
}
const found = new Map<string, { rates: number[]; chance: number[]; why: string }>();
function measured(name: string, rate: number, chance: number, why = ""): void {
  const f = found.get(name) ?? { rates: [], chance: [], why };
  f.rates.push(rate); f.chance.push(chance);
  found.set(name, f);
}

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
const clock = await madeUpClock();
let people = 0;
async function moveIn(): Promise<string> {
  // A name that is in no text: BeeZilla keeps names out.
  const id = `quillon_${(people += 1)}_x`;
  await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, true, now(), now())`, [id, "Somebody", `${id}@people.example`]);
  return id;
}

// ── the lines, with somebody writing down every request ──────────────────
/** One request as the server gets it. `by` is the answer and never a clue. */
interface Request { by: string; door: "hive" | "counter"; what: string; mask: string; at: number }
let heard: Request[] = [];
const now = () => clock.now();
function lineOf(id: string): Client {
  const front = doorHere(sql), desk = counterHere(sql, id);
  return new HiveClient(
    async (req) => { heard.push({ by: id, door: "hive", what: `${req.method} ${req.path.replace(/\?.*/, "")}`, mask: req.headers["x-hive-mask"] ?? "", at: now() }); return front(req); },
    async (what, body) => { heard.push({ by: id, door: "counter", what, mask: "", at: now() }); return desk(what, body); },
  );
}

// ── the days go by ───────────────────────────────────────────────────────
/** What happens at a moment, and when everybody's worker comes round next. */
let events: Array<{ at: number; does: () => Promise<unknown> }> = [];
const worker = new Map<string, number>();
const at = (when: number, does: () => Promise<unknown>) => { events.push({ at: when, does }); };
let rounds = 0;
/**
 * One round. While somebody only waits for the moment something new may go out (`until` isn't so yet), the next one is at that moment.
 * null: no more rounds for them.
 */
async function round(id: string, waitsFor: "talk" | "card" | null): Promise<void> {
  rounds += 1;
  const { nextMinutes } = await quietly(() => A.advocateRound(sql, id, { hive: lineOf(id) }));
  let next = now() + nextMinutes * MINUTE;
  if (waitsFor && !BEFORE) {
    const gates = (await sql<{ k: string; t: number }>`SELECT month AS k, tokens AS t FROM buzzy_advocate_use WHERE user_id = ${id} AND month LIKE 'pace:%' AND tokens > ${now()}::bigint`).map((g) => ({ k: g.k, t: Number(g.t) }));
    const least = (re: RegExp) => Math.min(...gates.filter((g) => re.test(g.k)).map((g) => g.t));
    const [card, again, talk] = [least(/card$/), least(/:up:/), least(/talk$|asked$/)];
    // Some of theirs may be due already, and wait only for the card before them.
    const waiting = (await sql`SELECT 1 FROM buzzy_advocate_goals WHERE user_id = ${id} AND state = 'on' AND card IS NULL`).length > gates.filter((g) => /:up:/.test(g.k)).length;
    const from = waitsFor === "talk" ? talk : Math.max(card === Infinity ? 0 : card, waiting || again === Infinity ? 0 : again);
    if (from && from !== Infinity) next = from + MINUTE;
  }
  worker.set(id, Math.ceil(next / MINUTE) * MINUTE + Math.random() * 3000);
}
/** Go on until there is nothing left to happen, or this moment. `each`: after every round; false when that one needs no more. */
async function goBy(end: number, waitsFor: "talk" | "card" | null, each: (id: string) => Promise<boolean>): Promise<void> {
  for (;;) {
    const e = events.reduce<(typeof events)[number] | null>((x, y) => (!x || y.at < x.at ? y : x), null);
    const w = [...worker].reduce<[string, number] | null>((x, y) => (!x || y[1] < x[1] ? y : x), null);
    const next = Math.min(e?.at ?? Infinity, w?.[1] ?? Infinity);
    if (next > end || next === Infinity) break;
    await clock.set(Math.max(next, now()));
    if (e && e.at === next) { events = events.filter((x) => x !== e); await e.does(); continue; }
    await sql`DELETE FROM hive_passes_given`;
    await round(w![0], waitsFor);
    if (!(await each(w![0]))) worker.delete(w![0]);
  }
  if (end !== Infinity) await clock.set(Math.max(end, now()));
}
const midnight = () => Math.ceil(now() / DAY) * DAY;
/** They looked at the Hive's page some hours before, as people do: that is when the first passes come (hivePerson.ts). */
const comesBy = (id: string, when: number) => at(when, async () => { await sql`DELETE FROM hive_passes_given`; await stockPasses(sql, id, lineOf(id)); });

// ── the outsider ─────────────────────────────────────────────────────────
const spyId = await moveIn();
const spy = lineOf(spyId);
/** Its passes, as many accounts' or days' worth: what it can see does not hang on it. */
const passes = async (n: number) => { await sql`DELETE FROM hive_passes_given WHERE account = ${spyId}`; return spy.getPasses(n); };
async function everything(): Promise<Card[]> {
  const v = await spy.visit((await passes(1))[0]!), out: Card[] = [];
  for (let page = 0; ; page += 1) { const a = await spy.cards(v, { page }); out.push(...a.cards); if (!a.more) return out; }
}
const put = async (as: Client, mask: Mask, card: CardDraft) => as.putUp(mask, await passes(LIMITS.passesPerCard), card);

interface Seen extends Thing { card: Card; order: number }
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

/** A number, with the moments of all its requests in order: whoever runs the server sees them all. */
interface Signed extends Thing { times: number[] }
const nearest = (a: Thing, b: Thing): number => {
  const [x, y] = [(a as Signed).times, (b as Signed).times];
  let least = Infinity;
  for (let i = 0, j = 0; i < x.length && j < y.length;) { least = Math.min(least, Math.abs(x[i]! - y[j]!)); if (x[i]! < y[j]!) i += 1; else j += 1; }
  return least;
};
/** In how many minutes both did something: two that never do can be as telling as two that always do. */
const together = (a: Thing, b: Thing): number => {
  const minutes = (t: Thing) => new Set((t as Signed).times.map((x) => Math.floor(x / MINUTE)));
  const y = minutes(b);
  return Math.min(4, [...minutes(a)].filter((x) => y.has(x)).length);
};

const CROWD = 24;
for (const seed of SEEDS) {
  const r = seeded(seed);
  const pick = <T>(l: readonly T[]): T => l[Math.floor(r() * l.length)]!;
  for (const t of ["hive_talks", "hive_cards", "hive_visits"]) await sql.query(`DELETE FROM ${t}`);
  heard = []; events = []; worker.clear();
  const day0 = midnight() + DAY;

  // ── cards: everybody offers two things they said yes to in one sitting, and asks for two, five minutes apart, half a day later ──
  const crowd: Install[] = [];
  for (let i = 0; i < CROWD; i += 1) {
    const [work, habit, place] = [pick(Object.keys(WORK)), pick(HABITS), `${pick(SIZES)} ${pick(PLACES)}`];
    // Two in five leave the price to BeeZilla (15). The others have one they like.
    crowd.push({ id: await moveIn(), words: [...WORK[work]!].sort(() => r() - 0.5).map((w) => habit(r() < 0.5 ? `${w} for a ${place}` : w)), price: r() < 0.4 ? null : pick(PRICES), at: day0 + r() * 3 * DAY });
  }
  const ask = (id: string, q: { side: "need" | "have"; words: string; honey?: number | null }) => quietly(() => A.askForGoal(sql, id, q, lineOf(id)));
  for (const p of crowd) {
    comesBy(p.id, p.at - 6 * HOUR);
    at(p.at, async () => {
      for (const words of p.words.slice(0, 2)) await ask(p.id, { side: "have", words, honey: p.price });
      for (const a of await waitingAsks(sql, p.id)) await answerAsk(sql, p.id, a.id, "once");
      worker.set(p.id, now());
    });
    for (const [k, words] of p.words.slice(2, 4).entries()) at(p.at + DAY / 2 + k * 5 * MINUTE, async () => { await ask(p.id, { side: "need", words }); worker.set(p.id, now()); });
  }
  // The outsider reads the whole list all the time. It changes at midnight only, so once a day is all the time (held to below).
  const cameAt = new Map<string, { card: Card; at: number }>(), wentAt = new Map<string, number>();
  let noon = "", list = new Set<string>();
  const read = async (t: number) => {
    const cards = await everything();
    for (const c of cards) if (!cameAt.has(c.id)) cameAt.set(c.id, { card: c, at: t });
    for (const id of list) if (!cards.some((c) => c.id === id)) wentAt.set(id, t);
    list = new Set(cards.map((c) => c.id));
    return cards.map((c) => c.id).join();
  };
  const watch = async (from: number, days: number) => { for (let d = 0; d < days; d += 1) at(from + d * DAY + 1, () => read(from + d * DAY)); };
  if (!BEFORE) {
    await watch(day0, 7);
    at(day0 + 2 * DAY + 13 * HOUR, async () => { noon = [...list].sort().join() === (await read(now())).split(",").sort().join() ? "same" : "changed"; });
  }
  const upOf = async (id: string) => sql<{ card: string | null; by: string }>`SELECT card, user_id AS by FROM buzzy_advocate_goals WHERE user_id = ${id} AND state = 'on'`;
  await goBy(Infinity, "card", async (id) => { if (BEFORE) await read(now()); return (await upOf(id)).some((x) => !x.card); });
  const owner = new Map((await sql<{ card: string; by: string }>`SELECT card, user_id AS by FROM buzzy_advocate_goals WHERE card IS NOT NULL`).map((c) => [c.card, c.by]));
  const sentAt = (c: Card) => heard.findLast((h) => h.mask === c.mask && h.what === "POST /cards")!.at;
  const seen: Seen[] = [...cameAt.values()].flatMap(({ card, at: t }) => (owner.has(card.id) ? [{ by: owner.get(card.id)!, card, at: BEFORE ? sentAt(card) : t, order: 0 }] : []));
  [...seen].sort((a, b) => sentAt(a.card) - sentAt(b.card)).forEach((s, i) => { s.order = i; });
  const haves = seen.filter((s) => s.card.side === "have"), needs = seen.filter((s) => s.card.side === "need");
  if (seed === SEEDS[0]) {
    check("the crowd is on the Hive: two offers and two needs each, give or take what stayed home", haves.length > CROWD * 1.6 && needs.length > CROWD * 1.6, `${haves.length} and ${needs.length}`);
    if (!BEFORE) check("the list doesn't change between two midnights", noon === "same", noon);
  }
  const cut = 5 / Math.sqrt(seen.length - 1);
  const ids = seen.map((s) => s.card.id), numbers = seen.map((s) => s.card.mask), order = seen.map((s) => s.order);
  const listed = (await everything()).map((c) => c.id);
  // The list goes by the day, which stands on each card. Within one day its order says nothing.
  const sameDay = [...new Set(seen.map((s) => s.card.day))].map((d) => seen.filter((s) => s.card.day === d)).filter((l) => l.length > 5);
  check(`seed ${seed}: ids, numbers and the order of the list don't say what came first`,
    [rank(ids, order), rank(numbers, order)].every((x) => Math.abs(x) < cut) && sameDay.every((l) => Math.abs(rank(l.map((s) => listed.indexOf(s.card.id)), l.map((s) => s.order))) < 5 / Math.sqrt(l.length - 1)));
  check(`seed ${seed}: no number, id or key is used for two cards`, new Set(numbers).size === seen.length && new Set(ids).size === seen.length && new Set(seen.map((s) => s.card.by)).size === seen.length);
  check(`seed ${seed}: a card says the day and nothing finer`, seen.every((s) => /^\d{4}-\d\d-\d\d$/.test(s.card.day) && /^\d{4}-\d\d-\d\d$/.test(s.card.until) && !/T\d\d:/.test(JSON.stringify(s.card))));
  check(`seed ${seed}: no account is in anything the outsider was shown`, !/quillon_|people\.example/.test(JSON.stringify(seen.map((s) => s.card))));
  timed("two offers put up in one sitting, by when they show", haves, `${CROWD} people in three days: eight others offer something the same day`);
  timed("two needs asked for five minutes apart, by when they show", needs, "the same");
  const priced = named(haves, (a, b) => (a.card.terms.honey === b.card.terms.honey ? 1 / haves.filter((h) => h.card.terms.honey === a.card.terms.honey).length : 0));
  measured("two offers, by the price", priced, byChance(haves), "made up: two in five leave it at 15, the others have one price they like. Gone while Honey Drops are off");
  const alike = alikeIn(seen.map((s) => s.card));
  measured("two offers or needs, by the words", mean([named(haves, (a, b) => alike(a.card, b.card)), named(needs, (a, b) => alike(a.card, b.card))]), byChance(haves), "made up: 8 lines of work, half of all cards say what kind of place it is for, 5 in 8 people have a habit of writing. What people ask for themselves goes up close to their own words");

  // ── ten of them go into Lockdown, each at some moment in three days, and come back a day later ──
  worker.clear(); events = [];
  const from = midnight();
  if (!BEFORE) await watch(from, 11);
  const leaving = new Set(crowd.slice(0, 10).map((p) => p.id));
  const downAt = new Map<string, number>();
  let atOnce = 0;
  for (const id of leaving) {
    const t = from + r() * 3 * DAY;
    at(t, async () => {
      const mine = seen.filter((s) => s.by === id);
      await setMode(sql, id, { mode: "lockdown" });
      await quietly(() => A.advocateRound(sql, id, { hive: lineOf(id) }));
      for (const m of mine) downAt.set(m.card.id, now());
      if ((await sql`SELECT 1 FROM hive_cards WHERE id = ANY(${mine.map((m) => m.card.id)}) AND status = 'open'`).length === 0) atOnce += 1;
    });
    at(t + DAY, async () => { await setMode(sql, id, { mode: "advocate" }); worker.set(id, now()); });
  }
  await goBy(from + 10 * DAY, "card", async (id) => { if (BEFORE) await read(now()); return (await upOf(id)).some((x) => !x.card); });
  const went = seen.filter((s) => leaving.has(s.by) && (BEFORE ? downAt : wentAt).has(s.card.id)).map((s) => ({ by: s.by, at: (BEFORE ? downAt : wentAt).get(s.card.id)! }));
  if (seed === SEEDS[0]) check("in Lockdown everything is down in one round, at once", atOnce === 10 && went.length > 30, `${atOnce} ${went.length}`);
  timed("two cards taken down by Lockdown, by when they leave", went, "ten people in three days, and nobody else's cards go in that time");
  const again = new Map((await sql<{ card: string; by: string }>`SELECT card, user_id AS by FROM buzzy_advocate_goals WHERE card IS NOT NULL AND user_id = ANY(${[...leaving]})`).map((c) => [c.card, c.by]));
  const back = [...cameAt.values()].filter((c) => again.has(c.card.id) && !owner.has(c.card.id));
  timed("two cards that come back after it, by when", back.map((c) => ({ by: again.get(c.card.id)!, at: BEFORE ? sentAt(c.card) : c.at })), "each goes up again six hours to three days later");
  const twin = back.filter(({ card: c }) => seen.some((s) => s.card.title === c.title && s.card.body === c.body && s.card.mask !== c.mask));
  measured("a card and the same card back under a new number, by its words", back.length ? twin.length / back.length : 0, 1 / seen.length, "it is one thing and not two, and says that it was away. Other words would need another yes");

  // ── two needs five minutes apart, and an outsider with two cards for each ──
  await sql.query(`DELETE FROM hive_talks`); await sql.query(`DELETE FROM hive_cards`);
  await sql.query(`UPDATE buzzy_advocate_goals SET state = 'stopped', mask = NULL, card = NULL`);
  await sql.query(`UPDATE buzzy_advocate_talks SET state = 'closed' WHERE state IN ('talking', 'asking', 'dealt')`);
  events = []; worker.clear(); heard = [];
  await clock.set(midnight() - DAY + 9 * HOUR);
  const baits: Array<{ mask: Mask; id: string; about: string }> = [];
  for (const [about, title] of [["plan", "A calendar for a small team"], ["plan", "A calendar for a busy week"], ["poster", "A poster for any market"], ["poster", "A poster in one evening"]] as const) {
    const mask = newMask();
    baits.push({ about, mask, id: (await put(spy, mask, { side: "have", kind: "skill", topic: "planning", title, body: "Steps to follow, and a check at the end.", tags: [title.split(" ")[1]!], terms: { free: true, honey: null, swap: null, open: false } })).id });
  }
  const writers: string[] = [], day1 = midnight() + DAY;
  for (let i = 0; i < CROWD; i += 1) {
    const id = await moveIn(), t = day1 + r() * 3 * DAY;
    writers.push(id);
    comesBy(id, t - 6 * HOUR);
    for (const [k, words] of ["calendar please", "poster please"].entries()) at(t + k * 5 * MINUTE, async () => { await ask(id, { side: "need", words }); worker.set(id, now()); });
  }
  const begun = async (id: string) => (await sql`SELECT 1 FROM buzzy_advocate_talks WHERE user_id = ${id}`).length;
  await goBy(Infinity, "talk", async (id) => (await begun(id)) < 4);
  interface Met extends Thing { mask: string; id: string; bait: string; about: string }
  const talks: Met[] = [];
  const whose = new Map((await sql<{ id: string; by: string }>`SELECT id, user_id AS by FROM buzzy_advocate_talks WHERE user_id = ANY(${writers})`).map((t) => [t.id, t.by]));
  const starts = heard.filter((h) => h.what === "POST /talks");
  for (const b of baits) for (const t of (await spy.mine(b.mask)).talks) {
    const caller = (await sql<{ caller: string }>`SELECT caller FROM hive_talks WHERE id = ${t.id}`)[0]!.caller;
    talks.push({ by: whose.get(t.id)!, at: starts.find((h) => h.mask === caller)!.at, mask: caller, id: t.id, bait: b.id, about: b.about });
  }
  if (seed === SEEDS[0]) check("the crowd writes to the outsider's four cards, for both of their needs", talks.length > CROWD * 3.8, String(talks.length));
  check(`seed ${seed}: each of those talks has a number of its own`, new Set(talks.map((t) => maskNumber(t.mask))).size === talks.length);
  timed("two talks for two needs, by when they begin", talks.map((t) => ({ by: t.by, at: t.at, not: t.about })), "both asked for five minutes apart. The first is written about at once, the second hours later");
  for (const about of ["plan"]) timed("two talks for one need, by when they begin", talks.filter((t) => t.about === about).map((t) => ({ by: t.by, at: t.at, not: t.bait })), "both cards are the outsider's, and fit the same need");

  // ── some hours later the outsider says something in all of them in the same minute, and waits for the answers ──
  heard = []; events = [];
  const said = new Set<string>();
  const calls = now() + HOUR;
  // Passes run low, so everybody fetches new ones in these hours, too.
  await sql.query(`DELETE FROM buzzy_advocate_purse p WHERE kind = 'pass' AND 3 < (SELECT count(*) FROM buzzy_advocate_purse q WHERE q.user_id = p.user_id AND q.kind = 'pass' AND q.id < p.id)`);
  // By now every talk's clock has gone round many times. Here it is set as it would stand then.
  for (const t of talks) if (!BEFORE) await sql`
    INSERT INTO buzzy_advocate_use (user_id, month, tokens) VALUES (${t.by}, ${"pace:" + maskNumber(t.mask)}, ${Math.round(now() + r() * 75 * MINUTE)}) ON CONFLICT (user_id, month) DO UPDATE SET tokens = EXCLUDED.tokens`;
  for (const id of writers) worker.set(id, now() + r() * 5 * MINUTE);
  at(calls, async () => { 
    // Whoever heard nothing for four days has left it by now.
    for (const t of talks) await spy.say(baits.find((b) => b.id === t.bait)!.mask, t.id, "It does. What would it have to do for you?").then(() => said.add(t.id), () => {});
  });
  if (BEFORE) for (const id of writers) at(calls + 1, async () => { worker.set(id, now() + r() * 1.5 * HOUR); });
  await goBy(calls + 1.75 * HOUR, null, async () => true);
  const answered = talks.flatMap((t) => { const h = heard.find((x) => x.by === t.by && x.what === `POST /talks/${t.id}`); return h ? [{ by: t.by, at: h.at, not: t.bait }] : []; });
  if (seed === SEEDS[0]) check("nearly all of them are answered within two hours", said.size > talks.length * 0.6 && answered.length > said.size * 0.9, `${answered.length} of ${said.size}`);
  timed("two talks, by when they answer what was said in both at once", answered, "every talk has a clock of its own");

  // ── the operator, with every request of those hours and its time, and nothing of the website's own tables ──
  const theirs = heard.filter((h) => h.door === "hive" && h.mask && h.by !== spyId);
  const signed: Signed[] = [...new Map(theirs.map((h) => [h.mask, h])).values()].map((h) => ({ by: h.by, at: h.at, times: theirs.filter((x) => x.mask === h.mask).map((x) => x.at) }));
  timed("OPERATOR: two numbers, by how near their requests ever come", signed, "nearly three hours of them. In one round at once it was seconds, every time", nearest);
  timed("OPERATOR: two numbers, by how often they are there in the same minute", signed, "the same", together);

  const given = heard.filter((h) => h.door === "counter" && h.what === "passes");
  const near = heard.filter((h) => h.door === "hive" && h.mask);
  let right = 0;
  for (const g of given) { const next = near.toSorted((a, b) => Math.abs(a.at - g.at) - Math.abs(b.at - g.at))[0]; if (next?.by === g.by) right += 1; }
  if (seed === SEEDS[0]) check("new passes are fetched by themselves", given.length >= writers.length * 0.4, `${given.length} of ${writers.length}`);
  measured("OPERATOR: which account a number is, by when passes are given out", given.length ? right / given.length : 0, 1 / writers.length, "the request with a number that is nearest to it. Fetched in a round in which no number does anything");

  // ── Lockdown in the middle of talks ──
  heard = []; events = []; worker.clear();
  const lock = midnight();
  const stopped = writers.slice(0, 10);
  const left = new Map<string, number>();
  for (const id of stopped) at(lock + r() * 3 * DAY, async () => { left.set(id, now()); await setMode(sql, id, { mode: "lockdown" }); await quietly(() => A.advocateRound(sql, id, { hive: lineOf(id) })); });
  const over = new Map<string, number>(), was = new Set((await sql<{ id: string }>`SELECT id FROM hive_talks WHERE status = 'closed'`).map((t) => t.id));
  for (let h = 0; h < 7.5 * 24; h += 1) at(lock + h * HOUR + 1, async () => {
    if (!BEFORE) await hiveSweep(sql);
    for (const t of await sql<{ id: string }>`SELECT id FROM hive_talks WHERE status = 'closed'`) if (!was.has(t.id) && !over.has(t.id)) over.set(t.id, now());
  });
  await goBy(lock + 7.5 * DAY, null, async () => false);
  const gone = talks.filter((t) => stopped.includes(t.by) && over.has(t.id));
  const ended = gone.map((t) => ({ by: t.by, at: BEFORE ? left.get(t.by)! : over.get(t.id)!, not: t.bait }));
  if (seed === SEEDS[0]) check("the talks of whoever went into Lockdown end, without another word from them", ended.length > 20, String(ended.length));
  timed("two talks ended by Lockdown, by when", ended, "ten people in three days, and no other talk ends in that time");
  timed("OPERATOR: two talks ended by Lockdown, by when", gone.map((t) => ({ by: t.by, at: left.get(t.by)!, not: t.bait })), "Lockdown is at once, so whoever runs the server sees it");

  // ── the operator, with the database alone, and Honey Drops ──
  const traders: Install[] = crowd.slice(0, 20);
  await sql`DELETE FROM hive_passes_given`;
  for (const p of traders) await stockPasses(sql, p.id, lineOf(p.id));
  await clock.set(now() + HOUR);
  for (const p of traders) { await firstHoney(sql, p.id); await sql`UPDATE ar_wallet SET balance = 5000 WHERE user_id = ${p.id}`; }
  await sql.query("DELETE FROM hive_honey_moves");
  const sales: Array<{ day: number; buyer: string; seller: string; talk: string; paidAt: number; drew: Request | undefined }> = [];
  const DAYS = 6, A_DAY = 5;
  for (let d = 0; d < DAYS; d += 1) {
    await sql.query(`UPDATE hive_honey_moves SET day = day - 1`);
    for (let k = 0; k < A_DAY; k += 1) {
      const seller = pick(traders), buyer = pick(traders.filter((t) => t !== seller));
      await sql`DELETE FROM hive_passes_given WHERE account = ANY(${[seller.id, buyer.id]})`;
      const [s, b] = [lineOf(seller.id), lineOf(buyer.id)], [host, caller] = [newMask(), newMask()];
      const price = seller.price ?? 15;
      const card = await s.putUp(host, await s.getPasses(LIMITS.passesPerCard), { side: "have", kind: "skill", topic: "other", title: "A way to do this", body: "Steps, and a check at the end.", tags: [], terms: { free: false, honey: price, swap: null, open: false } });
      await sql`UPDATE hive_cards SET day = CURRENT_DATE - 1 WHERE id = ${card.id}`;
      const { talk } = await b.startTalk(caller, (await b.getPasses(1))[0]!, card.id, "Hello there", { host: { goods: { kind: "skill", title: "A way to do this", about: "" } }, caller: { honey: price } });
      await s.answer(host, talk.id, "accept", 1);
      await s.putGoods(host, talk.id, { kind: "skill", body: `# A way to do this\n\nStep one is this. Step two is that. Number ${sales.length} of ${seed}.` });
      await clock.set(now() + r() * 4 * HOUR);
      const from = heard.length;
      await payIn(sql, buyer.id, b, caller, talk.id, price);
      await b.keep(caller, talk.id, 5);
      const put = heard.slice(from).find((h) => h.what === `POST /talks/${talk.id}/put`)!;
      sales.push({ day: d, buyer: buyer.id, seller: seller.id, talk: talk.id, paidAt: put.at, drew: heard.slice(from).find((h) => h.what === "draw") });
      const owed = (await s.talk(host, talk.id)).talk.deal!.owed;
      await collectFrom(sql, seller.id, s, host, talk.id, owed, "sale");
    }
    // What was earned rests ten minutes to six hours: for about one in eight that is the next day. Here it is the same one.
    await clock.set(now() + 6 * HOUR);
    for (const t of new Set(sales.filter((x) => x.day === d).map((x) => x.seller))) await bankWhatIsDue(sql, t, lineOf(t), false);
  }
  const deals = await sql<{ talk: string; price: number; fee: number; ago: number }>`SELECT talk, price, fee, 0 AS ago FROM hive_deals WHERE price > 0`;
  const moves = await sql<{ account: string; way: string; drops: number; ago: number }>`SELECT account, way, drops, (CURRENT_DATE - day) AS ago FROM hive_honey_moves`;
  let [seller, buyer, plainly] = [0, 0, 0];
  for (const d of deals) {
    const s = sales.find((x) => x.talk === d.talk)!;
    // Whoever put in exactly what was left of the price that day; else anybody who put something in.
    const day = moves.filter((m) => Number(m.ago) === DAYS - 1 - s.day);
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
  const bySecond = sales.map((s) => draws.toSorted((a, b) => Math.abs(a.at - s.paidAt) - Math.abs(b.at - s.paidAt))[0]?.by === s.buyer && s.drew);
  measured("OPERATOR: who bought it, by when Honey Drops are taken out", bySecond.filter(Boolean).length / Math.max(1, sales.filter((s) => s.drew).length), 1 / traders.length, "they are taken out in the same second they are paid, whenever there are no notes left from before");

  // ── the operator, with the website's own tables ──
  await sql.query(`DELETE FROM hive_talks`); await sql.query("DELETE FROM hive_cards");
  const p = crowd[0]!;
  await sql.query("DELETE FROM buzzy_advocate_goals WHERE user_id = $1", [p.id]);
  await sql.query("DELETE FROM hive_passes_given");
  await stockPasses(sql, p.id, lineOf(p.id));
  await clock.set(now() + HOUR);
  for (const words of p.words.slice(2, 4)) { await ask(p.id, { side: "need", words }); await clock.set(now() + 4 * HOUR); await round(p.id, null); }
  const joined = await sql<{ user_id: string }>`SELECT g.user_id FROM hive_cards c JOIN buzzy_advocate_goals g ON g.card = c.id`;
  const cards = (await sql`SELECT 1 FROM hive_cards`).length;
  measured("OPERATOR: whose card it is, from the website's own tables", cards ? joined.filter((j) => j.user_id === p.id).length / cards : 0, 1 / people, "buzzy_advocate_goals.card and buzzy_advocate_talks.id stand next to the account, unsealed. Only on the website; not in the app on a computer");
}

const rows = [...byTime].map(([name, { lists, why, of }]) => {
  const chance = mean(lists.map(byChance));
  const how = of ?? ((a: Thing, b: Thing) => step(apart(a, b)));
  const plain = lists.map((l) => named(l, (a, b) => -(of ?? apart)(a, b)));
  const knows = lists.length > 1 ? lists.map((l, i) => named(l, learned(lists.filter((_, k) => k !== i), of === nearest ? (a: Thing, b: Thing) => step(nearest(a, b)) : how))) : [];
  return { name, rates: knows.length && mean(knows) > mean(plain) ? knows : plain, chance, why };
}).concat([...found].map(([name, f]) => ({ name, rates: f.rates, chance: mean(f.chance), why: f.why })));
console.log(`\n${SEEDS.length} seeds, ${CROWD} people each, right so many times in 100${BEFORE ? ", with everything at once as before" : ""} (${rounds} rounds, ${Math.round((realNow() - started) / 1000)} seconds)\n`);
/** Not clearly better than guessing: at most fifteen in a hundred more than that. */
const HIDES = 0.15;
/**
 * A few dozen talks or passes by lot: two seeds come out anywhere from 2 to 43 in a hundred, and twelve of them at 17 and 6. At once it
 * is 100. So with few seeds these two are only held to being far from that. More seeds (SEEDS) say it exactly.
 */
const FEW = /^two talks ended|passes are given out/;
const slack = (name: string) => (FEW.test(name) && SEEDS.length < 5 ? 0.5 : HIDES);
/** What holds, and has to go on holding. */
const HELD = /show$|two needs, by when|answer what was said|Lockdown, by when they leave|^two talks (?:for two|ended)|in the same minute|ever come|passes are given out/;
for (const { name, rates, chance, why } of rows) {
  const line = `${name}: ${percent(mean(rates))} (${rates.map(percent).join(", ")}), guessing ${percent(chance)}`;
  const hides = mean(rates) < chance + slack(name);
  if (!BEFORE && HELD.test(name) && !name.startsWith("OPERATOR: two talks ended")) check(line, hides);
  else console.log(`${hides ? "low  " : "OPEN "}${line}`);
  if (why) console.log(`       ${why}`);
}
// The watcher is no fool, and the crowd is not a trick: what plainly stands next to the account has to be found.
check("the operator with the website's own tables is always right, as HIVE.md says", mean(found.get("OPERATOR: whose card it is, from the website's own tables")!.rates) === 1);

model.close();
await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
