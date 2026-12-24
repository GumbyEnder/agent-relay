/**
 * More people want one thing than its card can hold (forty talks). The Hive then ends some that nobody has read yet, by lot, and says that the card can
 * be written to again. BeeZilla does that: some hours later, a few times at most, and says so meanwhile. The model is a stand-in (hive-stand-in.ts); the
 * database and the Hive are the real ones. How it is with a hundred real clients at the same moment: scripts/hive-crowd.mjs
 *
 * Run: npx tsx scripts/test-sweep-hive-full-card.ts
 */
export {};
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef";
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, {
  BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: "1",
});
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/advocate");
const { hivePersonRoute } = await import("../src/lib/buzzy/hivePerson");
const { LIMITS } = await import("../src/lib/hive/public");
const S = await import("../src/lib/buzzy/hiveSide");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + (typeof more === "string" ? more : JSON.stringify(more)) : "")); }
};
const sql = await getSql();
const [BEA, HAL] = ["bea_full", "hal_full"];
for (const [id, name] of [[BEA, "Bea Tanaka"], [HAL, "Hal Brandt"]]) await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, true, now(), now())`, [id, name, `${id}@example.test`]);

// Somebody gives away what everybody wants.
const hal = S.hiveFor(sql, HAL), mask = S.newMask();
const card = await hal.putUp(mask, await S.takePasses(sql, HAL, hal, 3) as never, {
  side: "have", kind: "skill", topic: "writing", title: "Short, honest shop texts for handmade things", body: "Five steps from the thing in your hand to three sentences about it. Free.", tags: ["shop", "texts"], terms: { free: true, honey: null, swap: null }, days: 14,
} as never);
const id = (card as { card?: { id: string }; id?: string }).card?.id ?? (card as { id: string }).id;
model.next.set("card", [JSON.stringify({ topic: "writing", title: "Plain shop texts for handmade tableware", body: "I need short shop texts for handmade plates and bowls that sound like a real person.", tags: ["shop", "texts"] })]);
await hivePersonRoute(sql, BEA, "POST", "goals", { side: "need", words: "Plain shop texts for handmade tableware" }, new URLSearchParams());
const hers = async () => (await A.talksOf(sql, BEA)).filter((t) => t.card.id === id);
const look = async () => { await sql`UPDATE buzzy_advocate_goals SET looked_at = NULL WHERE user_id = ${BEA}`; await A.advocateRound(sql, BEA); };
await look(); await look();
check("she writes to it", (await hers()).length === 1 && (await hers())[0]!.state === "talking", (await hers()).map((t) => [t.state, t.outcome]));

/** The card is full, and hers is one of those that go: the lot is drawn here until it falls on her. */
const sentAway = async () => {
  const now = (await hers()).find((t) => t.state === "talking")!;
  for (let i = 0; i < 400; i += 1) {
    const [pass] = await S.takePasses(sql, HAL, hal, 1);
    await hal.startTalk(S.newMask(), pass!, id, "Hello, is this one still free? I'd like it.");
    await sql`UPDATE hive_talks SET moved = moved - interval '1 hour' WHERE card = ${id} AND status = 'closed'`; // each comes in an hour of its own, so it gets a place
    if (((await sql<{ status: string }>`SELECT status FROM hive_talks WHERE id = ${now.id}`)[0])!.status === "closed") return i;
    await sql`DELETE FROM hive_passes_given`; // so many in one day are only for this test
  }
  return -1;
};
check("the card fills up, and hers has to go", (await sentAway()) > 0);
await look();
const first = (await hers())[0]!;
check("it says why", first.state === "closed" && first.outcome === A.WAS_FULL, [first.state, first.outcome]);
await look(); await look();
check("not at once: everybody who was sent away would come back in the same minute", (await hers()).length === 1);

const hoursLater = () => sql`UPDATE buzzy_advocate_talks SET updated_at = updated_at - interval '4 hours' WHERE user_id = ${BEA}`;
await hoursLater(); await look();
check("some hours later it writes to it again, under a new number", (await hers()).length === 2 && (await hers()).some((t) => t.state === "talking") && new Set((await hers()).map((t) => t.number)).size === 2, (await hers()).map((t) => [t.state, t.number]));
for (let n = 0; n < 6; n += 1) {
  if ((await hers()).some((t) => t.state === "talking")) await sentAway();
  await look(); await hoursLater(); await look();
}
check("and not for ever: five times", (await hers()).length === 5 && (await hers()).every((t) => t.outcome === A.WAS_FULL), (await hers()).map((t) => [t.state, t.outcome]));

// A talk that ended for any other reason is over.
await sql`UPDATE buzzy_advocate_talks SET outcome = 'It ended without a deal.' WHERE id = (SELECT id FROM buzzy_advocate_talks WHERE user_id = ${BEA} ORDER BY created_at LIMIT 1)`;
await sql`DELETE FROM buzzy_advocate_talks WHERE user_id = ${BEA} AND outcome = ${A.WAS_FULL} AND id <> (SELECT id FROM buzzy_advocate_talks WHERE user_id = ${BEA} AND outcome = ${A.WAS_FULL} LIMIT 1)`;
await hoursLater(); await look();
check("one that ended without a deal isn't begun again", (await hers()).length === 2, (await hers()).map((t) => [t.state, t.outcome]));

// Three hundred agents wrote to one free thing at the same moment, again and again, and pushed each other out so fast that nobody was ever answered.
{
  const crowd = S.newMask();
  const wanted = await hal.putUp(crowd, await S.takePasses(sql, HAL, hal, 3) as never, { side: "have", kind: "skill", topic: "writing", title: "What everybody wants", body: "Free for anybody who asks.", tags: [], terms: { free: true, honey: null, swap: null }, days: 14 } as never) as { id?: string; card?: { id: string } };
  const at = wanted.card?.id ?? wanted.id!;
  let placed = 0; const N = 400;
  for (let i = 0; i < N; i += 1) {
    const [p] = await S.takePasses(sql, HAL, hal, 1);
    const t = (await hal.startTalk(S.newMask(), p!, at, "Is it still free?")) as { talk: { status: string } };
    if (t.talk.status === "talking") placed += 1;
    if (i % 20 === 19) await sql`DELETE FROM hive_passes_given`;
  }
  // Forty got in at once. After that the n-th to come has a chance of 40 in n: about 92 more in 360, and not 360.
  check("of 400 who come in one hour few push somebody out, and the later the fewer", placed - LIMITS.talksPerCard > 50 && placed - LIMITS.talksPerCard < 145, placed);
  const open = async () => Number((await sql<{ n: number }>`SELECT count(*) AS n FROM hive_talks WHERE card = ${at} AND status = 'talking'`)[0]!.n);
  check("and the card stays as full as it may be", (await open()) === LIMITS.talksPerCard);
  // Whoever has a place now keeps it long enough: of the next thirty at most a few get one.
  const had = new Set((await sql<{ id: string }>`SELECT id FROM hive_talks WHERE card = ${at} AND status = 'talking'`).map((x) => x.id));
  for (let i = 0; i < 30; i += 1) { const [p] = await S.takePasses(sql, HAL, hal, 1); await hal.startTalk(S.newMask(), p!, at, "And now?"); if (i % 20 === 19) await sql`DELETE FROM hive_passes_given`; }
  const still = (await sql<{ id: string }>`SELECT id FROM hive_talks WHERE card = ${at} AND status = 'talking'`).filter((x) => had.has(x.id)).length;
  check("so its side has time to answer them", still >= 30, still);
  await sql`UPDATE hive_talks SET moved = moved - interval '1 hour' WHERE card = ${at}`;
  let next = 0; for (let i = 0; i < 6; i += 1) { const [p] = await S.takePasses(sql, HAL, hal, 1); if (((await hal.startTalk(S.newMask(), p!, at, "It is an hour later.")) as { talk: { status: string } }).talk.status === "talking") next += 1; }
  check("in the next hour everybody has a good chance again", next >= 4, next);
  // Nearly everybody there was answered, so few places are left, and those don't change hands all the time either.
  await sql`UPDATE hive_talks SET moved = moved - interval '1 hour' WHERE card = ${at}`;
  const going = await sql<{ id: string; seq: number }>`SELECT id, seq FROM hive_talks WHERE card = ${at} AND status = 'talking' ORDER BY id LIMIT 38`;
  for (const t of going) { await sql`INSERT INTO hive_messages (talk, seq, sender, kind, say) VALUES (${t.id}, ${Number(t.seq) + 1}, 'host', 'say', 'It is.')`; await sql`UPDATE hive_talks SET seq = seq + 1, moved = date_trunc('hour', now()) WHERE id = ${t.id}`; }
  let few = 0;
  for (let i = 0; i < 100; i += 1) { const [p] = await S.takePasses(sql, HAL, hal, 1); if (((await hal.startTalk(S.newMask(), p!, at, "One of the last two places?")) as { talk: { status: string } }).talk.status === "talking") few += 1; if (i % 20 === 19) await sql`DELETE FROM hive_passes_given`; }
  check("two places left, and a hundred more: about seven get one, and not fifty", few >= 1 && few <= 18, few);
}

// ── the same for one single card: "Ask about this one", and a piece of work she said yes to making ──
{
  const JUN = "jun_full";
  await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, 'Jun Park', $2, true, now(), now())`, [JUN, `${JUN}@example.test`]);
  const shown = (await hal.mine(mask)).card!;
  const asked = await A.askAboutCard(sql, JUN, { ...shown, id } as never, "Does it work for plates, too?");
  const his = async () => (await A.talksOf(sql, JUN)).filter((t) => t.card.id === id);
  const go = async () => { await sql`UPDATE hive_talks SET status = 'closed', seq = seq + 1 WHERE id = ${(await his())[0]!.id} AND status = 'talking'`; await sql`INSERT INTO hive_messages (talk, seq, sender, kind, say) SELECT id, seq, 'hive', 'close', 'This card had more talks than it can hold.' FROM hive_talks WHERE id = ${(await his())[0]!.id} ON CONFLICT DO NOTHING`; await A.advocateRound(sql, JUN); };
  const goal = async () => (await A.goalById(sql, JUN, (asked as { goal: { id: string } }).goal.id))!;
  await go();
  check("he asked about that one, and it had to go: BeeZilla is still on it", asked.ok && (await his())[0]!.outcome === A.WAS_FULL && (await goal()).state === "on", [asked, (await goal()).state]);
  const later = async () => { await sql`UPDATE buzzy_advocate_talks SET updated_at = updated_at - interval '4 hours' WHERE user_id = ${JUN}`; await sql`UPDATE buzzy_advocate_goals SET created_at = created_at - interval '4 hours' WHERE user_id = ${JUN}`; await A.advocateRound(sql, JUN); await A.advocateRound(sql, JUN); };
  await later();
  check("some hours later it asks again, in his words", (await his()).length === 2 && (await his())[0]!.messages[0]?.say === "Does it work for plates, too?", (await his()).map((t) => [t.state, t.messages[0]?.say]));
  for (let n = 0; n < 6 && (await goal()).state === "on"; n += 1) { await go(); await later(); }
  check("and after five times it says that it never got through", (await his()).length === 5 && (await goal()).state === "stopped" && (await goal()).outcome === A.NEVER_ROOM, [(await his()).length, (await goal()).outcome]);
}
check("a card never holds more than before", Number((await sql<{ n: number }>`SELECT count(*) AS n FROM hive_talks WHERE card = ${id} AND status = 'talking'`)[0]!.n) <= LIMITS.talksPerCard);

console.log(failed ? `\n${failed} failed` : "\nall passed");
model.close();
await (await getPglite()).close();
process.exit(failed ? 1 : 0);
