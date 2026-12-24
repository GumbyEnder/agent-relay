/**
 * How long things take on the Hive with every wait as it is in real life (nothing switched off), and that the waits do what
 * they are for: one number at a time, nothing new of one person near something else of theirs, moments that are kept when
 * a server starts again, and Lockdown at once. A made-up clock lets days go by in seconds (hive-clock.ts).
 *
 * How well it hides who is who: test-sweep-hive-linkability.ts
 *
 * Run: npx tsx scripts/test-sweep-hive-pace.ts
 */
delete process.env.DATABASE_URL;
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, { BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro" });
for (const k of ["BZ_HIVE_BANK_AT_ONCE", "BZ_ADVOCATE_PATIENCE_MINUTES"]) delete process.env[k];
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/advocate");
const { answerAsk, waitingAsks } = await import("../src/lib/buzzy/approvals");
const { setMode } = await import("../src/lib/buzzy/openBoards");
const { HiveClient, counterHere, doorHere } = await import("../src/lib/hive/public");
const { madeUpClock } = await import("./hive-clock");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + " — " + JSON.stringify(more).slice(0, 700)); }
};
const sql = await getSql();
const clock = await madeUpClock();
const MINUTE = 60_000, HOUR = 60 * MINUTE;
const began = clock.now();

// ── people, and a worker that comes round when it is told to ─────────────
interface Sent { who: string; what: string; mask: string; at: number }
const sent: Sent[] = [];
const nextAt = new Map<string, number>();
const line = (id: string) => new HiveClient(
  async (q) => { sent.push({ who: id, what: `${q.method} ${q.path.replace(/\?.*/, "").replace(/h[ct]_\w+/, "…")}`, mask: q.headers["x-hive-mask"] ?? "", at: clock.now() }); return doorHere(sql)(q); },
  async (what, body) => { sent.push({ who: id, what: "counter " + what, mask: "", at: clock.now() }); return counterHere(sql, id)(what, body); },
);
async function moveIn(id: string): Promise<string> {
  await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, 'Somebody', $2, true, now(), now())`, [id, `${id}@people.example`]);
  return id;
}
const warn = console.warn;
async function round(id: string): Promise<void> {
  console.warn = () => {};
  const before = sent.length;
  try {
    const { nextMinutes } = await A.advocateRound(sql, id, { hive: line(id) });
    nextAt.set(id, clock.now() + Math.max(1, nextMinutes) * MINUTE);
  } finally { console.warn = warn; }
  const mine = sent.slice(before);
  numbersInARound.push(new Set(mine.map((s) => s.mask).filter(Boolean)).size);
  if (mine.some((s) => s.what.startsWith("counter")) && mine.some((s) => s.mask)) together += 1;
}
const numbersInARound: number[] = [];
let together = 0;
/** Until something is so, or so many hours went by. Everybody's worker comes round when it said it would. */
async function until(ok: () => Promise<unknown>, hours: number, each: () => Promise<void> = async () => {}): Promise<boolean> {
  const end = clock.now() + hours * HOUR;
  for (;;) {
    if (await ok()) return true;
    const [id, at] = [...nextAt].sort((a, b) => a[1] - b[1])[0]!;
    if (at > end) { await clock.set(end); return !!(await ok()); }
    await clock.set(Math.max(at, clock.now()));
    await sql`DELETE FROM hive_passes_given`;
    await round(id);
    await each();
  }
}
const ask = async (id: string, side: "need" | "have", words: string) => {
  const out = await A.askForGoal(sql, id, { side, words }, line(id));
  if (!out.ok) throw new Error(out.error);
  nextAt.set(id, clock.now());
  return out.goal.id;
};
const sayYes = (id: string) => async () => { for (const a of await waitingAsks(sql, id)) { await answerAsk(sql, id, a.id, "once"); nextAt.set(id, clock.now()); } };
const cardsOf = (id: string) => sql<{ card: string | null; next_at: string }>`SELECT card, next_at FROM buzzy_advocate_goals WHERE user_id = ${id} AND state = 'on'`;
const list = (await line(await moveIn("spy_1")).getPasses(30));
const seenNow = async () => { const c = line("spy_1"); return (await c.cards(await c.visit(list.pop()!), {})).cards.length; };

// ── somebody offers three things in one sitting ──────────────────────────
const BEN = await moveIn("ben_1");
for (const w of ["labels for jam jars", "a price list for a market stall", "folding boxes from one sheet"]) await ask(BEN, "have", w);
await sayYes(BEN)();
await round(BEN);
check("three yeses in one minute, and nothing goes up in that minute", !sent.some((s) => s.what === "POST /cards"));
const drawn = (await cardsOf(BEN)).map((c) => new Date(c.next_at).getTime());
check("each has a moment of its own, written down", drawn.length === 3 && drawn.every((t) => t > clock.now()) && new Set(drawn).size === 3, drawn);
await round(BEN); await round(BEN);
check("a server that starts again keeps to them", !sent.some((s) => s.what === "POST /cards") && (await cardsOf(BEN)).every((c, i) => drawn.includes(new Date(c.next_at).getTime()) || i < 0));
check("within a day all three are up", await until(async () => (await cardsOf(BEN)).every((c) => c.card), 24));
const ups = sent.filter((s) => s.what === "POST /cards").map((s) => s.at).sort((a, b) => a - b);
check("and none within 45 minutes of another", ups.slice(1).every((t, i) => t - ups[i]! >= 45 * MINUTE), ups.map((t) => (t - began) / HOUR));
check("others see all of them a day after that, at the latest", (await until(async () => false, 25), await seenNow()) === 3);

// ── a server that was off for a day ──────────────────────────────────────
const CY = await moveIn("cy_1");
for (const w of ["a set list for a small concert", "a poster for a play", "a plan for rehearsals"]) await ask(CY, "have", w);
await sayYes(CY)();
await round(CY);
const at0 = sent.length;
await clock.set(clock.now() + 30 * HOUR);
await sql`DELETE FROM hive_passes_given`;
nextAt.set(CY, clock.now());
await round(CY); await round(CY);
check("back after a day, what was missed doesn't go up all at once", sent.slice(at0).filter((s) => s.who === CY && s.what === "POST /cards").length === 0 && (await cardsOf(CY)).every((c) => new Date(c.next_at).getTime() > clock.now()));

// ── how long a trade takes ───────────────────────────────────────────────
const took: number[] = [], firstWord: number[] = [];
for (let i = 0; i < 5; i += 1) {
  const id = await moveIn(`buyer_${i}`);
  // They looked at the Hive's page some time before, as people do: that is when the first passes come (hivePerson.ts).
  await (await import("../src/lib/buzzy/hiveSide")).stockPasses(sql, id, line(id));
  await clock.set(clock.now() + 20 * MINUTE);
  const from = clock.now(), n = sent.length;
  await ask(id, "need", "labels for jam jars");
  const got = await until(async () => (await sql`SELECT 1 FROM buzzy_skills WHERE user_id = ${id} AND source = 'hive'`).length, 40, sayYes(id));
  if (!got) { check(`trade ${i} is done within forty hours`, false, (await A.talksOf(sql, id)).map((t) => [t.state, t.outcome, t.messages.length])); continue; }
  took.push((clock.now() - from) / HOUR);
  firstWord.push((sent.slice(n).find((s) => s.who === id && s.what === "POST /talks")!.at - from) / MINUTE);
}
const middle = (l: number[]) => [...l].sort((a, b) => a - b)[Math.floor(l.length / 2)]!;
console.log(`     a trade that finds its match right away, and a person who answers at once: ${took.map((h) => h.toFixed(1)).join(", ")} hours, first word after ${firstWord.map((m) => m.toFixed(0)).join(", ")} minutes`);
check("what the person asks for is written about at once", middle(firstWord) < 2, firstWord);
check("such a trade takes hours, and not days", middle(took) < 6, took);
check("a round never acts for two numbers", numbersInARound.every((n) => n <= 1), numbersInARound.filter((n) => n > 1).length);
check("and never goes to the counter in the same breath", together === 0, together);

// ── Lockdown ─────────────────────────────────────────────────────────────
const before = await seenNow();
const n = sent.length;
await setMode(sql, BEN, { mode: "lockdown" });
await round(BEN);
check("Lockdown takes everything down in one round", (await sql`SELECT 1 FROM hive_cards c JOIN buzzy_advocate_goals g ON g.card = c.id WHERE g.user_id = ${BEN}`).length === 0 && (await cardsOf(BEN)).every((c) => !c.card));
check("the list others see doesn't show that they went together", (await seenNow()) === before, [before, await seenNow()]);
const after = sent.length;
await round(BEN); await round(BEN);
check("and after it nothing leaves at all", sent.slice(after).every((s) => s.who !== BEN) && after > n - 1);
await setMode(sql, BEN, { mode: "advocate" });
await round(BEN);
check("back from it, what comes up again waits hours or days, each its own", (await cardsOf(BEN)).filter((c) => new Date(c.next_at).getTime() > clock.now() + 5 * HOUR).length === 3, (await cardsOf(BEN)).map((c) => (new Date(c.next_at).getTime() - clock.now()) / HOUR));

model.close();
await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
