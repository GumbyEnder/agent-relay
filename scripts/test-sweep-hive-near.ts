/**
 * Two needs that are nearly the same, with an offer for each (run 10 with real AIs, 2026-12-24): one question at a time, and what was
 * said yes to is no longer counted as free. Also that what was got for a need is used for the next thing that need was about.
 * The model is a stand-in (hive-stand-in.ts); the database, the Hive, the approvals and the purse are the real ones.
 *
 * Run: npx tsx scripts/test-sweep-hive-near.ts
 */
export {};
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, {
  BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: "1",
});
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/advocate");
const { answerAsk, waitingAsks } = await import("../src/lib/buzzy/approvals");
const { hivePersonRoute, noteForTalk } = await import("../src/lib/buzzy/hivePerson");
const { listSkills, skillsForTurn } = await import("../src/lib/buzzy/skills");
const S = await import("../src/lib/buzzy/hiveSide");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + (typeof more === "string" ? more : JSON.stringify(more)) : "")); }
};
const sql = await getSql();
for (const [id, name] of [["bea_1", "Bea Tanaka"], ["hal_1", "Hal Brandt"]]) await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, true, now(), now())`, [id, name, `${id}@people.example`]);
const [BEA, HAL] = ["bea_1", "hal_1"];
const round = () => A.advocateRound(sql, BEA);
const pays = async () => (await waitingAsks(sql, BEA)).filter((a) => a.category === "spend_honey");

const TEXTS = { topic: "writing", title: "Plain product descriptions for handmade tableware", body: "I need short shop descriptions for handmade plates, bowls, mugs and vases that sound like a real person.", tags: ["descriptions", "shop", "handmade", "ceramics", "plain"] };
const BOWL = { topic: "writing", title: "One finished shop description for a blue stoneware serving bowl", body: "I need one finished description for a handmade blue stoneware serving bowl, plain and not like an advert.", tags: ["description", "shop", "stoneware", "bowl", "plain"] };
const want = async (card: typeof TEXTS, kind?: "work") => {
  model.next.set("card", [JSON.stringify(card)]);
  await hivePersonRoute(sql, BEA, "POST", "goals", { side: "need", words: card.title, ...(kind ? { kind } : {}) }, new URLSearchParams());
};
await want(TEXTS); await want(BOWL, "work"); await round();
const cards = await sql<{ id: string; kind: string }>`SELECT id, kind FROM hive_cards WHERE side = 'need' AND status = 'open'`;
check("both are looked for, side by side", cards.length === 2, cards);

const hal = S.hiveFor(sql, HAL);
/** Somebody offers something for one of the two. */
const offers = async (kind: "skill" | "work", title: string) => {
  const mask = S.newMask();
  const [pass] = await S.takePasses(sql, HAL, hal, 1);
  const talk = await hal.startTalk(mask, pass!, cards.find((c) => c.kind === kind)!.id, `I can help you with this: ${title}.`);
  const id = (talk as { talk: { id: string } }).talk.id;
  await hal.offer(mask, id, { host: { honey: 15 }, caller: { goods: { kind, title, about: "It is good" } } }, "This is it.");
  return { mask, id };
};
const method = await offers("skill", "Short, honest shop texts for handmade things"), piece = await offers("work", BOWL.title);
await round(); await round();
const first = await pays();
check("one of them is asked about, and the other one waits", first.length === 1, first.map((a) => a.title));
const isPiece = /^Someone can make/.test(first[0]!.title), now = isPiece ? piece : method, next = isPiece ? method : piece;
check("nothing is promised yet, so all of it is there", /You have 100\.$/.test(first[0]!.honeySays), first[0]!.honeySays);
const goals = await noteForTalk(sql, BEA);
check("the short note for Talk has both, and says which one waits for her", goals.length === 2 && goals.filter((g) => /waits for their yes or no/.test(g.now)).length === 1 && goals.some((g) => /nothing has come yet/.test(g.now)), goals);
await answerAsk(sql, BEA, first[0]!.id, "once");
check("after her yes 15 of the 100 are set aside", (await S.promisedHoney(sql, BEA)) === 15 && (await S.honeyOf(sql, BEA)).wallet === 100);
await round(); await round();
check("agreed and not here yet: the other one still waits", (await pays()).length === 0 && (await A.talkById(sql, BEA, now.id))!.state === "dealt");
const page = (await hivePersonRoute(sql, BEA, "GET", "", {}, new URLSearchParams())).body as { honey: { promised: number } };
check("the Hive page hears of it too", page.honey.promised === 15);
const STEPS = "# Shop texts\n\n## Steps\n1. Collect the facts: what it is for, how big, how heavy.\n2. Write the first sentence about using it, and start with a verb.\n3. Answer what buyers ask, also when the answer is no.\n4. Read it aloud and cut what nobody would say.\n";
await hal.putGoods(now.mask, now.id, { kind: isPiece ? "work" : "skill", body: STEPS });
await round(); await round(); await round();
const then = await pays();
check("when the first is over, the second is asked about", then.length === 1 && then[0]!.id !== first[0]!.id, then.map((a) => a.title));
check("and says what is really left", /You have 85\.$/.test(then[0]!.honeySays) && (await S.promisedHoney(sql, BEA)) === 0, then[0]?.honeySays);

// An unanswered question doesn't hold up the other one for good.
await answerAsk(sql, BEA, then[0]!.id, "once"); await round();
await hal.putGoods(next.mask, next.id, { kind: isPiece ? "skill" : "work", body: STEPS + "5. Leave it for an hour and read it again.\n" });
await round(); await round(); await round();
check("both came", (await listSkills(sql, BEA)).filter((s) => s.source === "hive").length === 2 && (await noteForTalk(sql, BEA)).filter((n) => n.link).length === 2, await listSkills(sql, BEA));

// ── and it is used for what it was got for ───────────────────────────────
const used = async (message: string, earlier: string[] = []) => (await skillsForTurn(sql, BEA, { message, earlier })).used.map((s) => s.title);
const mug = "that one is good, I can use it. now do the mug for the shop too. stoneware, dishwasher safe, customers keep asking that";
{
  const got = (await used(mug)).length;
  const asks = ["Do the plates and mugs go in the dishwasher?", "Do the mugs and bowls match?", "Do handmade mugs sell well online?"];
  const taken: string[] = [];
  for (const m of asks) if ((await used(m)).length) taken.push(m);
  check("and a question that begins with “do” isn't answered by it", got === 1 && !taken.length, [got, taken]);
}
check("the mug's text is made with the method that was got for such texts", (await used(mug)).length === 1 && (await used("just go for it", [mug])).length === 1, [await used(mug)]);
check("a picture of a mug isn't", (await used("Draw a picture of a mug for the shop")).length === 0 && (await used("How do I clean a mug?")).length === 0);

// ── BeeZilla's own idea, and the same thing from the person in the same minute (run 14) ──
const ROTA = { topic: "planning", title: "A fair rota for volunteers, using points and swaps", body: "Shares shifts fairly among volunteers: unpopular shifts earn points.", tags: ["rota", "volunteers", "shifts", "fairness"] };
const IDEA = { side: "have", topic: "planning", title: "A fair volunteer rota using points and swaps", body: "Shares unpopular shifts fairly by giving points for them.", tags: ["rota", "volunteers", "points", "fairness", "shifts"], why: "You do it the same way every time." };
const { setShare } = await import("../src/lib/buzzy/advocateShare");
const offering = async (who: string) => (await A.goalsOf(sql, who, ["asking", "on"])).filter((g) => g.side === "have");
const offersIt = (who: string) => { model.next.set("card", [JSON.stringify(ROTA)]); return hivePersonRoute(sql, who, "POST", "goals", { side: "have", words: "How I make a fair rota: points, and two free swaps", swap: "Posters people can read from the road" }, new URLSearchParams()); };
for (const [i, when] of ["the idea first", "both at once", "hers first, and the idea is still being written down"].entries()) {
  const who = `cat_${i}`;
  await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, 'Cat Novak', $2, true, now(), now())`, [who, who + "@people.example"]);
  for (const [n, w] of ["Make the rota for our volunteers, my usual way with points", "The November rota, the same way", "The December rota, as always"].entries()) {
    await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${`s_${who}_${n}`}, ${who}, 'The rota')`;
    await sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${who}, ${`s_${who}_${n}`}, 'user', ${w})`;
  }
  await setShare(sql, who, { share: 10 });
  model.next.set("ideas", [JSON.stringify({ ideas: [IDEA] })]);
  if (i === 0) { await A.advocateRound(sql, who); check(`${when}: BeeZilla asks whether it may offer it`, (await offering(who)).length === 1 && (await offering(who))[0]!.fromYou === false, await offering(who)); await offersIt(who); }
  else if (i === 1) await Promise.all([A.advocateRound(sql, who), offersIt(who)]);
  else { const idea = A.advocateRound(sql, who); await new Promise((r) => setTimeout(r, 20)); await offersIt(who); await idea; }
  // Whatever came first: at the latest the next round sees it.
  await A.advocateRound(sql, who);
  const left = await offering(who);
  check(`${when}: one offer is left, hers, for what she wants for it`, left.length === 1 && left[0]!.fromYou && left[0]!.limits.swap === "Posters people can read from the road", left.map((g) => [g.title, g.fromYou, g.limits.swap]));
  check(`${when}: one question about it, and one method in her list`, (await waitingAsks(sql, who)).filter((q) => q.category === "offer").length === 1 && (await listSkills(sql, who)).length === 1, [(await waitingAsks(sql, who)).map((q) => q.title), (await listSkills(sql, who)).map((s) => s.title)]);
}
check("two wishes that differ in a small word are one", A.sameNeed({ title: "Posters that can be read from across the road", tags: ["posters", "readable", "design", "signs", "distance"] }, { title: "A way to make posters people can read from the road", tags: ["posters", "design", "readable", "road"] }));
check("and two that differ in one that matters are two", !A.sameNeed({ title: "Posters that can be read from across the road", tags: ["posters", "readable", "design"] }, { title: "Posters that can be printed from across the road", tags: ["posters", "readable", "design"] }));

// "People", "around" and "across" say what a thing is about, unless they are only a turn of phrase.
for (const [a, b] of [
  ["How to photograph people at a wedding", "How to photograph food at a wedding"], ["Portraits of people in pencil", "Portraits of dogs in pencil"], ["A walking route around the lake", "A walking route across the lake"],
  ["Icons of people for an app", "Icons of tools for an app"], ["Signs that can be read from the road", "Signs that people can follow in the building"], ["Photos of people for our website", "Photos for our website"],
] as const) check(`“${a}” and “${b}” are two`, !A.sameNeed({ title: a, tags: ["one", "two"] }, { title: b, tags: ["one", "two"] }));

// What she said yes to stays until she says yes to something in its place.
{
  const who = "cat_yes", offered = async () => (await offering(who)).map((g) => `${g.title} [${g.state}${g.card ? ", up" : ""}]`);
  await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, 'Cat Novak', $2, true, now(), now())`, [who, who + "@people.example"]);
  for (const [n, w] of ["Make the rota for our volunteers, my usual way with points", "The November rota, the same way", "The December rota, as always"].entries()) {
    await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${`s_${who}_${n}`}, ${who}, 'The rota')`;
    await sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${who}, ${`s_${who}_${n}`}, 'user', ${w})`;
  }
  await setShare(sql, who, { share: 10 });
  const says = async (yes: boolean) => { for (const q of (await waitingAsks(sql, who)).filter((x) => x.category === "offer")) await answerAsk(sql, who, q.id, yes ? "once" : "no"); await A.advocateRound(sql, who); await A.advocateRound(sql, who); };
  model.next.set("ideas", [JSON.stringify({ ideas: [IDEA] })]);
  await A.advocateRound(sql, who); await says(true);
  const up = await offered();
  check("BeeZilla's idea of it is up, after her yes", up.length === 1 && /\[on, up\]$/.test(up[0]!), up);
  await offersIt(who); await A.advocateRound(sql, who);
  check("she offers the same herself: until she has read the words, hers waits and the other one stays up", (await offered()).length === 2 && (await offered()).includes(up[0]!), await offered());
  await says(false);
  check("she says no to the words, and what she had said yes to is still there, its method too", (await offered()).join() === up[0] && (await listSkills(sql, who)).some((s) => s.title === IDEA.title), await offered());
  await offersIt(who); await says(true);
  const now = await offering(who);
  check("she says yes to them, and hers takes its place", now.length === 1 && now[0]!.fromYou && now[0]!.state === "on" && (now[0]!.limits.instead ?? []).length === 1, now.map((g) => [g.title, g.fromYou, g.state, g.limits.instead]));
}

model.close();
await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\ntwo needs that are nearly one: all passed");
process.exit(failed ? 1 : 0);
