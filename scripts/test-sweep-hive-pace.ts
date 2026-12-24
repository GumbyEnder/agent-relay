/**
 * How long things take on the Hive with every wait as it is in real life (nothing switched off), and that the waits do what
 * they are for: cards that show at midnight, no two talks of one person begun together, moments that are kept when a server
 * starts again, and Lockdown at once. A made-up clock lets days go by in seconds (hive-clock.ts).
 *
 * How well it hides who is who: test-sweep-hive-linkability.ts
 *
 * Run: npx tsx scripts/test-sweep-hive-pace.ts
 */
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, { BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro" });
for (const k of ["BZ_HIVE_BANK_AT_ONCE", "BZ_ADVOCATE_PATIENCE_MINUTES"]) delete process.env[k];
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/advocate");
const { answerAsk, waitingAsks } = await import("../src/lib/buzzy/approvals");
const { setMode } = await import("../src/lib/buzzy/openBoards");
const { HiveClient, counterHere, doorHere, newMask } = await import("../src/lib/hive/public");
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
  const fresh = mine.filter((s) => s.what === "POST /talks" || s.what === "POST /cards");
  if (fresh.length > 1) newTogether += 1;
  if (mine.some((s) => s.what === "counter passes") && mine.some((s) => s.mask)) together += 1;
}
let newTogether = 0, together = 0;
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
const cardsOf = (id: string) => sql<{ card: string | null }>`SELECT card FROM buzzy_advocate_goals WHERE user_id = ${id} AND state = 'on'`;
const upOf = (id: string) => async () => { const c = await cardsOf(id); return c.length > 0 && c.every((x) => x.card); };
const passes: Awaited<ReturnType<InstanceType<typeof HiveClient>["getPasses"]>> = [];
const SPY = await moveIn("spy_1");
const seenNow = async () => { const c = line(SPY); if (!passes.length) passes.push(...(await c.getPasses(30))); return (await c.cards(await c.visit(passes.pop()!), {})).cards.map((x) => x.id); };
const midnight = () => Math.ceil(clock.now() / (24 * HOUR)) * 24 * HOUR;

// ── somebody offers three things in one sitting ──────────────────────────
await clock.set(midnight() + 9 * HOUR);
const BEN = await moveIn("ben_1");
for (const w of ["labels for jam jars", "a price list for a market stall", "folding boxes from one sheet"]) await ask(BEN, "have", w);
await sayYes(BEN)();
check("within a day all three are up", await until(upOf(BEN), 24));
const ups = sent.filter((s) => s.what === "POST /cards").map((s) => s.at).sort((a, b) => a - b);
check("each in a round of its own", ups.length === 3 && ups.slice(1).every((t, i) => t - ups[i]! >= 20 * MINUTE), ups.map((t) => (t - began) / HOUR));
check("others see none of them that day", (await seenNow()).length === 0);
await clock.set(midnight() + 1000);
check("and all of them from midnight", (await seenNow()).length === 3);

// ── a server that starts again, or was off for a day ─────────────────────
const clocks = async (id: string) => JSON.stringify(await sql`SELECT month, tokens FROM buzzy_advocate_use WHERE user_id = ${id} AND month LIKE 'pace:%' ORDER BY month`);
await round(BEN);
const kept = await clocks(BEN), quiet = sent.length;
await round(BEN); await round(BEN);
check("the moments are written down: a server that starts again keeps to them, and nothing goes out before", kept.length > 10 && (await clocks(BEN)) === kept && !sent.slice(quiet).some((s) => s.who === BEN && s.mask), [kept, await clocks(BEN)]);
await clock.set(clock.now() + 30 * HOUR);
const at0 = sent.length;
await round(BEN);
check("back after a day, what was missed doesn't happen all at once", !sent.slice(at0).some((s) => s.who === BEN && s.mask));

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
check("no round begins two new things", newTogether === 0, newTogether);
check("and passes are fetched in a round in which no number does anything", together === 0, together);

// ── two things asked for at once ─────────────────────────────────────────
{
  const id = await moveIn("two_things");
  await (await import("../src/lib/buzzy/hiveSide")).stockPasses(sql, id, line(id));
  await clock.set(clock.now() + 20 * MINUTE);
  const from = clock.now(), n = sent.length;
  await ask(id, "need", "labels for jam jars"); await ask(id, "need", "folding boxes from one sheet");
  const begun = () => sent.slice(n).filter((s) => s.who === id && s.what === "POST /talks").map((s) => (s.at - from) / HOUR);
  await until(async () => begun().length >= 2, 30);
  console.log(`     two asked for at once: written about after ${begun().map((h) => h.toFixed(1)).join(" and ")} hours`);
  check("the first is written about at once, the second some hours later and not beside it", begun()[0]! < 0.1 && begun()[1]! >= 0.7 && begun()[1]! < 9, begun());
}

// ── Lockdown ─────────────────────────────────────────────────────────────
const before = await seenNow();
const theirs = (await sql<{ id: string }>`SELECT g.card AS id FROM buzzy_advocate_goals g WHERE g.user_id = ${BEN} AND g.card IS NOT NULL`).map((c) => c.id);
await setMode(sql, BEN, { mode: "lockdown" });
await round(BEN);
const status = await sql<{ status: string }>`SELECT status FROM hive_cards WHERE id = ANY(${theirs})`;
check("Lockdown takes everything down in one round", theirs.length === 3 && status.every((c) => c.status === "closed") && (await cardsOf(BEN)).every((c) => !c.card), [theirs, status]);
check("the list others see doesn't show that they went together", (await seenNow()).join() === before.join(), before);
const c = line(SPY);
passes.push(...(await c.getPasses(30)));
const no = await c.startTalk(newMask(), passes.pop()!, theirs[0]!, "Hello there.").then(() => "", (e: { code: string }) => e.code);
check("though nobody can write to one any more", no === "no_card", no);

// Whoever tries to find out the minute it went, without paying for it.
{
  const [gone, open] = [theirs.find((t) => before.includes(t))!, await (async () => { const m = newMask(); const id = (await c.putUp(m, passes.splice(0, 3), { side: "have", kind: "skill", topic: "other", title: "One that is up", body: "Somebody else's, and nothing is wrong with it.", tags: [], terms: { free: true, honey: null, swap: null, open: false } })).id; await sql`UPDATE hive_cards SET day = day - 1 WHERE id = ${id}`; return id; })()];
  const door = doorHere(sql);
  const { signAs } = await import("../src/lib/hive/mask");
  const tried = async (id: string) => {
    const out: unknown[] = [];
    for (const [path, body] of [
      ["/talks", { card: id, say: "" }], ["/talks", { card: id, say: "Hello there." }], ["/talks", { card: id, say: "Hello there.", pass: { key: "x", message: "y", signature: "z" } }],
      ["/talks", { card: id, say: "Hello there.", offer: { host: { nothing: true }, caller: { goods: { kind: "skill", title: "The wrong way round", about: "" } } } }],
      [`/cards/${id}/report`, { why: "It is a trick" }],
    ] as Array<[string, Record<string, unknown>]>) {
      const text = JSON.stringify(body);
      const a = await door({ method: "POST", path, headers: signAs(newMask(), "POST", path, text) as unknown as Record<string, string>, body: text });
      out.push([a.status, a.body.code]);
    }
    const visit = await c.visit(passes.pop()!);
    const seen = await c.card(id, { visit });
    return JSON.stringify([out, seen.status, "leaves" in seen.terms]);
  };
  const [x, y] = [await tried(gone), await tried(open)];
  check("a request with a mistake in it gets the same answer about a card that is down as about one that is up", !!gone && x === y, [x, y]);
}

// Leaving a talk without a word: who left knows, the other side hears of it days later.
{
  const host = newMask(), caller = newMask();
  const card = await c.putUp(host, passes.splice(0, 3), { side: "have", kind: "skill", topic: "other", title: "Somebody writes to this", body: "And then leaves without a word.", tags: [], terms: { free: true, honey: null, swap: null, open: false } });
  await sql`UPDATE hive_cards SET day = day - 1 WHERE id = ${card.id}`;
  const { talk } = await c.startTalk(caller, passes.pop()!, card.id, "Hello there.");
  await c.leave(caller, talk.id);
  const { hiveSweep } = await import("../src/lib/hive/public");
  const looks = async () => { await hiveSweep(sql); const t = await c.talk(host, talk.id); return [t.talk.status, t.messages.length].join(); };
  const now = await looks(), a = clock.now();
  await clock.set(a + 23 * HOUR); const nextDay = await looks();
  await clock.set(a + 98 * HOUR); const later = await looks();
  check("who leaves a talk quietly isn't seen to for a day, and in four days it is over", now === "talking,1" && nextDay === "talking,1" && later === "closed,1", [now, nextDay, later]);
}
// What they had offered goes with them. With sixty people on one Hive somebody said yes to an offer whose owner had left, and waited four hours for nothing.
{
  const goods = { goods: { kind: "skill" as const, title: "Clean product photos", about: "Five steps" } }, gives = { host: goods, caller: { nothing: true as const } };
  const talkOn = async (offerer: "host" | "caller") => {
    const host = newMask(), caller = newMask();
    const card = await c.putUp(host, passes.splice(0, 3), { side: "have", kind: "skill", topic: "other", title: "Clean product photos", body: "Five steps, and what to check.", tags: [], terms: { free: true, honey: null, swap: null, open: false } });
    await sql`UPDATE hive_cards SET day = day - 1 WHERE id = ${card.id}`;
    const { talk } = await c.startTalk(caller, passes.pop()!, card.id, "Hello there.");
    await c.offer(offerer === "host" ? host : caller, talk.id, gives, "Here it is.");
    return { host, caller, card, id: talk.id };
  };
  const yes = async (as: ReturnType<typeof newMask>, id: string) => { try { return (await c.answer(as, id, "accept", (await c.talk(as, id)).talk.offer!.seq, "Yes, gladly.")).talk.status; } catch (e) { return (e as { code?: string }).code ?? String(e); } };
  const deals = async (id: string) => Number((await sql<{ n: number }>`SELECT count(*) AS n FROM hive_deals WHERE talk = ${id}`)[0]!.n);
  for (const [how, go] of [["left the talk", (x: Awaited<ReturnType<typeof talkOn>>) => c.leave(x.host, x.id)], ["took the card down", (x: Awaited<ReturnType<typeof talkOn>>) => c.takeDown(x.host, x.card.id)]] as const) {
    const x = await talkOn("host"), before = JSON.stringify(await c.talk(x.caller, x.id));
    await go(x);
    check(`whoever made the offer ${how}: the other side sees no difference`, JSON.stringify(await c.talk(x.caller, x.id)) === before, await c.talk(x.caller, x.id));
    const said = await yes(x.caller, x.id), after = await c.talk(x.caller, x.id);
    check(`whoever made the offer ${how}: a yes to it hears at once that it is gone, and nothing was agreed`, said === "talk_over" && after.talk.status === "closed" && !after.talk.offer && !after.talk.deal && (await deals(x.id)) === 0, [said, after.talk]);
  }
  // Their own card is down, because they have found the right one: they can still say yes to what lies on the table from the other side.
  const x = await talkOn("caller");
  await c.takeDown(x.host, x.card.id);
  check("what the other side has offered is still there after a card came down", (await yes(x.host, x.id)) === "dealt" && (await deals(x.id)) === 1);
  // And nobody's offer is touched by the other one leaving.
  const y = await talkOn("host");
  await c.leave(y.caller, y.id);
  const still = await sql<{ offer: number }>`SELECT offer FROM hive_talks WHERE id = ${y.id}`;
  check("the other one leaves: an offer isn't theirs to take along", Number(still[0]!.offer) > 0, still);
}
{
  process.env.BZ_HIVE_BANK_AT_ONCE = "1";
  const was = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  const { nothingWaits } = await import("../src/lib/hive/public");
  check("the switch for tests does nothing in a production build", !nothingWaits());
  if (was === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = was;
  check("and is on in a test", nothingWaits());
  delete process.env.BZ_HIVE_BANK_AT_ONCE;
}

const after = sent.length;
await clock.set(clock.now() + 2 * HOUR);
await round(BEN); await round(BEN);
check("and after it nothing leaves at all", sent.slice(after).every((s) => s.who !== BEN));
const left: number[] = [];
for (let d = 0; d < 5; d += 1) { await clock.set(midnight() + 1000); const l = await seenNow(); left.push(theirs.filter((t) => l.includes(t)).length); }
check("they are gone from it within five nights", left[4] === 0, left);
await setMode(sql, BEN, { mode: "advocate" });
nextAt.set(BEN, clock.now());
const back = sent.length, backAt = clock.now();
await until(upOf(BEN), 80);
const again = sent.slice(back).filter((s) => s.who === BEN && s.what === "POST /cards").map((s) => (s.at - backAt) / HOUR);
check("back from it, what comes up again waits hours or days, each its own", again.length === 3 && again.every((h) => h >= 0) && again[2]! - again[0]! > 0.3, again);

// Somebody offers two things for the same wish, and it comes from somebody else (wishCame in advocate.ts). Whoever gave it to them can watch which cards change after
// that: so nothing does before their yes, and then not right away, and not both together.
{
  const { saveSkill, skillById } = await import("../src/lib/buzzy/skills");
  nextAt.clear();
  const LEA = await moveIn("lea_pace"), WISH = "Cutting out backgrounds", ids = ["go_lea_1", "go_lea_2"];
  const method = (title: string) => `# ${title}\n\n## Steps\n1. Lay everything out on a table and count it.\n2. Do the slow half first, while it is light.\n3. Look at the first one from two metres away.\n4. Do the others the same way.\n\n## Check\n- Do two in a row look the same?\n`;
  for (const [i, title] of ["Labels for jam jars", "Boxes folded from one sheet"].entries()) {
    const skill = await saveSkill(sql, LEA, { title, about: "Four steps with a check", body: method(title), source: "yours", topic: "other", words: "" });
    const print = A.wordsPrint((await skillById(sql, LEA, skill.id))!);
    await sql`INSERT INTO buzzy_advocate_goals (id, user_id, side, topic, title, body, tags, skill_id, limits, state, from_you)
      VALUES (${ids[i]!}, ${LEA}, 'have', 'other', ${title}, 'A short method, in a few steps.', '[]'::jsonb, ${skill.id}, ${JSON.stringify({ honey: null, free: false, swap: WISH, least: 1, print })}::jsonb, 'on', true)`;
  }
  nextAt.set(LEA, clock.now());
  const both = async () => Promise.all(ids.map(async (id) => (await A.goalById(sql, LEA, id))!));
  await until(async () => (await both()).every((g) => g.card), 60);
  const cards = (await both()).map((g) => g.card), asked = async () => (await waitingAsks(sql, LEA)).filter((a) => a.title.startsWith("May I offer this for free from now on"));
  await clock.set(clock.now() + 5 * HOUR);
  await saveSkill(sql, LEA, { title: WISH, about: "Five steps with checks", body: method(WISH), source: "hive", topic: "pictures", words: "" });
  await until(async () => (await asked()).length === 2, 12);
  check("their wish has come: they are asked about both, and nothing has changed on the Hive", (await asked()).length === 2 && (await both()).every((g, i) => g.card === cards[i]), [(await asked()).length, cards, (await both()).map((g) => g.card)]);
  // Two write to the first card meanwhile: one proposes the swap that it asks for, and one only says hello.
  await clock.set(midnight() + HOUR); await sql`DELETE FROM hive_passes_given`;
  const wrote = async (say: string, offer?: Parameters<HiveClient["startTalk"]>[4]) => { const mask = newMask(), { talk } = await c.startTalk(mask, passes.pop()!, cards[0]!, say, offer); return { mask, id: talk.id }; };
  const goods = (title: string) => ({ goods: { kind: "skill" as const, title, about: "Four steps with a check" } });
  const [swaps, hello] = [await wrote("Shall we swap?", { host: goods("Labels for jam jars"), caller: goods(WISH) }), await wrote("Hello! Does it work for small jars, too?")];
  const heard = async (x: { mask: ReturnType<typeof newMask>; id: string }) => (await c.talk(x.mask, x.id)).messages.filter((m) => m.from === "host").map((m) => [m.kind, m.say]);
  await until(async () => (await heard(swaps)).length > 0 && (await heard(hello)).length > 0, 6);
  await until(async () => false, 6);
  const old = (await c.talk(hello.mask, hello.id)).talk.offer?.offer;
  check("while they think, whoever proposes the swap for what they have already hears the one word that everybody hears then", JSON.stringify(await heard(swaps)) === JSON.stringify([["say", "Thank you. I'm asking my person, and I come back to you."]])
    && !(await waitingAsks(sql, LEA)).some((a) => a.category === "swap"), await heard(swaps));
  check("and a hello is answered as ever, with what the card asks for: silence would tell whose wish has come", (await heard(hello)).some(([kind]) => kind === "offer") && !!old && "goods" in old.caller && old.caller.goods.title === WISH, [await heard(hello), old]);
  for (const a of await asked()) await answerAsk(sql, LEA, a.id, "once");
  nextAt.set(LEA, clock.now());
  const yes = clock.now(), changed = new Map<string, number>();
  const free = async (x: { mask: ReturnType<typeof newMask>; id: string }) => { const o = (await c.talk(x.mask, x.id)).talk.offer; return o?.by === "host" && "nothing" in o.offer.caller; };
  await until(async () => (await free(swaps)) && (await free(hello)), 5);
  check("from their yes on it is free for whoever is in a talk about it, hours before the card says so", (await free(swaps)) && (await free(hello)) && (await both()).every((g, i) => g.card === cards[i]), [await heard(swaps), await heard(hello), (clock.now() - yes) / HOUR]);
  // Somebody writes to the first card right before its moment.
  await until(async () => (await both())[0]!.limits.came?.at, 6);
  const moment = Date.parse((await both())[0]!.limits.came!.at!);
  let late: Awaited<ReturnType<typeof wrote>> | null = null;
  const lastMinute = async () => { if (late || clock.now() < moment - 20 * MINUTE || (await both())[0]!.card !== cards[0]) return; await sql`DELETE FROM hive_passes_given`; late = await wrote("Hello, is it still there?"); };
  await until(async () => clock.now() >= moment - 20 * MINUTE, 90, async () => { for (const [i, g] of (await both()).entries()) if (g.card !== cards[i] && !changed.has(g.id)) changed.set(g.id, (clock.now() - yes) / HOUR); });
  await lastMinute();
  await until(async () => changed.size === 2, 90, async () => { for (const [i, g] of (await both()).entries()) if (g.card !== cards[i] && !changed.has(g.id)) changed.set(g.id, (clock.now() - yes) / HOUR); });
  const took = [...changed.values()].sort((a, b) => a - b);
  check("whoever was in a talk about it still has it on the table for nothing, though the card is another one now", (await free(hello)) && (await c.answer(hello.mask, hello.id, "accept", (await c.talk(hello.mask, hello.id)).talk.offer!.seq, "Then yes, gladly.")).talk.status === "dealt", (await c.talk(hello.mask, hello.id)).talk);
  check("after their yes each changes hours or days later, at a moment of its own", took.length === 2 && took[0]! >= 6 && took[1]! <= 74 && took[1]! - took[0]! > 0, took);
  check("and so has whoever wrote in the last minutes before it changed", !!late && (await until(async () => free(late!), 6)), late && (await c.talk(late.mask, late.id)));
  await until(async () => (await both()).every((g) => g.card && g.limits.free), 24);
  check("and then both are there for free", (await both()).every((g) => g.card && g.limits.free && !g.limits.swap && !g.limits.came), (await both()).map((g) => [g.card, g.limits]));
}

model.close();
await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
export {};
