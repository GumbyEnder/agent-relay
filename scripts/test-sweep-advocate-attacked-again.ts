/**
 * What two fresh reviewers found on 2026-12-24 in a person's own BeeZilla on the Hive, tried again: rubbish that called itself a finished
 * piece and got a whole method, a recipe that could never be checked and so was never given back, a stranger who found out which need and
 * which card are one person's, a sale that went on after Stop, a card that stayed up after it, names made of everyday words, and what was
 * said that wasn't so. The model is made up; the database, the Hive, the questions and the purse are the real ones.
 * What people say in Talk is in test-sweep-hive-talk.ts, what a look shows in test-sweep-hive-safety.ts.
 *
 * Run: npx tsx scripts/test-sweep-advocate-attacked-again.ts
 */
import { A, METHOD, S, all, answer, answerAsk, approvalsRoute, asks, check, end, freshPasses, goods, hivePersonRoute, model, needs, noteForTalk, offers, person, post, round, saveSkill, sql, steps, stranger } from "./hive-attack-kit";

const G = await import("../src/lib/buzzy/advocateGoods");
const { askForGoal } = await import("../src/lib/buzzy/hivePerson");
const { saveBoardRecipe } = await import("../src/lib/buzzy/boardRecipes");
const { whoIs } = await import("../src/lib/buzzy/privacyFirst");
const always = (who: string, category: string) => approvalsRoute(sql, who, "PUT", "rules", { category, rule: "auto" }, new URLSearchParams());
const MAL = await stranger("mal_2"), HAL = await stranger("hal_2");
const dealIn = async (t: { mask: import("../src/lib/hive/public").Mask; id: string }) => (await MAL.hive.talk(t.mask, t.id)).talk.deal!;
const SHORT = "Cut it out with the eraser, slowly, then look at it again in the morning, when your eyes are fresh and the light is good.";

// ── rubbish for a whole method ───────────────────────────────────────────
{
  const OLA = await person("ola_2", "Ola Brink");
  const g = await offers(OLA, "Clean product photos with a phone", 40);
  const ends: string[] = [];
  for (const [i, body] of [SHORT, "no ".repeat(300)].entries()) {
    const before = steps("look");
    const t = await MAL.write(g.card!, "Swap?", { host: goods(g.title), caller: goods(`Cutting out backgrounds, 12 steps, ${i}`, `Twelve steps with checks ${i}`, "work") });
    await round(OLA); const q = await answer(OLA, "swap"); await round(OLA);
    if (!i) check("a swap for a finished piece says so: only how long it is can be seen before", /one finished piece/.test(q?.why ?? "") && /not read it/.test(q?.why ?? ""), q?.why);
    await MAL.hive.putGoods(t.mask, t.id, { kind: "work", body });
    await round(OLA);
    ends.push((await dealIn(t)).state + ":" + (steps("look") - before));
  }
  check("rubbish that calls itself a finished piece gets no method either, and no model is asked", ends.join() === "void:0,void:0", ends);

  // The same for something she needs: there the method she gives isn't the goal's own, and it was counted as none.
  const EVE = await person("eve_2", "Eve Lund");
  await saveSkill(sql, EVE, { title: "Clean product photos with a phone", about: "Light, angle and background in five steps", body: METHOD, source: "yours", topic: "pictures", words: "photo product phone" });
  const need = await needs(EVE, "a way to cut out backgrounds");
  const t = await MAL.write(need.card!, "Swap for your photo method?", { host: goods("Clean product photos with a phone"), caller: goods("Cutting out backgrounds, 12 steps", "Twelve steps with checks") });
  await round(EVE); await answer(EVE, "swap"); await round(EVE);
  await MAL.hive.putGoods(t.mask, t.id, { kind: "skill", body: SHORT });
  await round(EVE);
  check("nor does something too short to see any of it, for a need", (await dealIn(t)).state === "void", await dealIn(t));
  check("a letter of another script in it doesn't switch off the question what it is about", !A.sameSubject("Logos in nine steps", "A fair rota. List the shifts and mark the ones nobody likes 折"));
}

// ── a recipe nobody could check ──────────────────────────────────────────
{
  const deep = (n: number) => `${"[".repeat(n)}${"]".repeat(n)}`;
  const odd = [`{"name":"A page from the weekly numbers","cards":[{"kind":{"toString":0},"title":"One","text":"Take the numbers of the week and choose the three that changed the most since the week before."}]}`, `{"name":"x","cards":[{"kind":${deep(9000)},"title":"One","text":"Do it."}]}`, `{"name":{"toString":0},"cards":[{"title":{"toString":0},"text":"Do it."}],"links":[{"from":{"toString":0},"to":1}]}`];
  check("a recipe with things in it that aren't words has an answer: no", odd.every((b) => !G.readRecipe(b).ok), odd.map((b) => G.readRecipe(b)));
  const IDA = await person("ida_2", "Ida Holm");
  const need = await needs(IDA, "a page from the weekly numbers");
  const t = await MAL.write(need.card!, "Just that.", { host: { honey: 40 }, caller: goods("A page from the weekly numbers", "Four steps", "recipe") });
  await round(IDA); await answer(IDA, "spend_honey"); await round(IDA);
  await MAL.hive.putGoods(t.mask, t.id, { kind: "recipe", body: odd[0]! });
  await round(IDA); await round(IDA);
  check("paid for, it goes back, and she has all her Honey Drops again", (await dealIn(t)).state === "returned" && (await all(IDA)) === 100, [(await dealIn(t)).state, await all(IDA)]);
  const overview = async (who: string) => (await hivePersonRoute(sql, who, "GET", "", {}, new URLSearchParams())).body as { off: string | null };
  check("somebody who asked for things themselves is on the Hive, also when nothing is going on; somebody new isn't yet", (await overview(IDA)).off === null && (await overview(await person("new_2", "New Person"))).off === "not_chosen", (await overview(IDA)).off);
  const quinn = await whoIs(sql, await person("quinn_2", "Quinn Abara"));
  const says = (title: string, body: string) => G.recipeForOthers({ name: "Choosing between drafts", graph: { nodes: [{ id: "a", kind: "skill", title: "Lay out all the drafts on one table", body: "Turn the lights off and on again, so that you see them fresh.", x: 0, y: 0 }, { id: "b", kind: "skill", title, body, x: 0, y: 0 }], links: [] } } as never, quinn);
  check("“Ask a friend”, and “Which one…” on the line below, name nobody", says("Ask a friend", "Which one stays with you after a minute?").ok && !JSON.stringify(says("Ask my friend Marta", "Which one stays?")).includes("Marta"), [says("Ask a friend", "Which one stays with you after a minute?"), says("Ask my friend Marta", "Which one stays?")]);
}

// ── which need is whose ──────────────────────────────────────────────────
{
  await freshPasses();
  const [LEA, TOM] = [await person("lea_2", "Lea Marin"), await person("tom_2", "Tom Quint")];
  const card = await offers(LEA, "Paper lanterns that fold flat", 40, METHOD.replaceAll("product", "lantern"));
  const says: string[] = [];
  for (const who of [LEA, TOM]) {
    const need = await needs(who, "a calmer way to plan my week");
    const t = await MAL.write(need.card!, "Swap?", { host: goods(card.title), caller: goods("A calm week, five steps", "Five steps with checks") });
    await round(who);
    says.push((await MAL.hive.talk(t.mask, t.id)).messages.filter((m) => m.from === "host").map((m) => m.kind + ":" + m.say).join());
  }
  check("whoever offers every need a swap for what is on a card doesn't find out whose it is", says[0] !== "" && says[0] === says[1] && !(await asks(LEA)).length, says);
  const need = (await A.goalsOf(sql, LEA, ["on"])).find((g) => g.side === "need")!;
  await sql`UPDATE buzzy_advocate_goals SET limits = jsonb_set(limits, '{swap}', '"my paper lanterns that fold flat"'::jsonb) WHERE id = ${need.id}`;
  await HAL.write(need.card!, "For your lanterns.", { host: goods(card.title), caller: goods("A calm week in four steps", "Four steps with checks") });
  await round(LEA);
  check("unless she said on it herself that she'd give that", (await asks(LEA)).some((q) => q.category === "swap"), (await asks(LEA)).map((q) => q.title));
}

// ── Stop means stop ──────────────────────────────────────────────────────
{
  await freshPasses();
  const ends: string[] = [];
  for (const [i, how] of (["stop", "lockdown"] as const).entries()) {
    const who = await person("ned_2" + i, "Ned Cole");
    const g = await offers(who, "Clean product photos with a phone", 15);
    const t = await MAL.write(g.card!, "I'd like it.", { host: goods(g.title), caller: { honey: 15 } });
    await round(who);
    // Hers is in, and they haven't paid yet.
    await round(who);
    if (how === "stop") await A.stopGoal(sql, who, g.id); else await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${who}, 'lockdown')`;
    await round(who);
    const paid = await S.payIn(sql, MAL.id, MAL.hive, t.mask, t.id, 15).then(() => "paid", (e: { code?: string }) => e.code);
    ends.push([(await dealIn(t)).state, paid, await MAL.hive.goods(t.mask, t.id).then(() => "HAS IT", () => "nothing")].join(":"));
  }
  check("after Stop, and after Lockdown, nobody can pay for it and get it any more", ends.every((e) => /^void:.*:nothing$/.test(e)), ends);

  // Stopped, or Lockdown pressed, in the very moment its card is on its way: whoever did that found no card, and forgot the number.
  const left: string[] = [];
  for (const [i, how] of (["stop", "lockdown"] as const).entries()) {
    const who = await person("pia_2" + i, "Pia Reyes");
    const g = await A.addGoal(sql, who, { side: "need", topic: "other", title: `A calmer way to fold lanterns ${i}`, body: "I need a calmer way to do this.", tags: ["lantern"], why: "", fromYou: true, limits: { honey: null, free: true, swap: null }, state: "on" });
    const real = S.hiveFor(sql, who, { leaving: true });
    const hive = new Proxy(real, { get: (o, k) => (k === "putUp" ? async (...a: Parameters<typeof real.putUp>) => {
      if (how === "stop") await A.stopGoal(sql, who, g.id); else { await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${who}, 'lockdown')`; await S.leaveTheHive(sql, who); }
      return real.putUp(...a);
    } : Reflect.get(o, k)) });
    await round(who, hive); await round(who);
    const [up] = await sql<{ status: string }>`SELECT status FROM hive_cards WHERE title = ${g.title}`;
    left.push(`${up?.status}:${(await A.goalById(sql, who, g.id))!.mask ? "key" : ""}`);
  }
  check("a card that went up in that moment comes down again", left.join() === "closed:,closed:", left);

  // A moment later: whoever takes it down has asked and found no card, and before the number is forgotten the round writes the card down. On Postgres 2 of 60 stayed up.
  const who = await person("pia_3", "Pia Reyes");
  const g = await A.addGoal(sql, who, { side: "need", topic: "other", title: "A calmer way to fold lanterns, late", body: "I need a calmer way to do this.", tags: ["lantern"], why: "", fromYou: true, limits: { honey: null, free: true, swap: null }, state: "on" });
  const real = S.hiveFor(sql, who, { leaving: true });
  let [down, asked] = [Promise.resolve(false), (): void => {}];
  const slow = new Proxy(real, { get: (o, k) => (k === "mine" ? async (...a: Parameters<typeof real.mine>) => {
    const found = await real.mine(...a);
    asked();
    for (let i = 0; i < 200 && !(await A.goalById(sql, who, g.id))!.card; i += 1) await new Promise((ok) => setTimeout(ok, 5));
    return found;
  } : Reflect.get(o, k)) });
  await round(who, new Proxy(real, { get: (o, k) => (k === "putUp" ? async (...a: Parameters<typeof real.putUp>) => {
    const none = new Promise<void>((ok) => { asked = ok; });
    down = A.takeDownGoal(sql, who, (await A.goalById(sql, who, g.id))!, slow);
    await none;
    return real.putUp(...a);
  } : Reflect.get(o, k)) }));
  await down;
  const [late] = await sql<{ status: string }>`SELECT status FROM hive_cards WHERE title = ${g.title}`;
  check("and one written down while its number was being forgotten", late?.status === "closed" && !(await A.goalById(sql, who, g.id))!.mask, [late, down]);
}

// ── a swap that is nearly done ───────────────────────────────────────────
{
  await freshPasses();
  const NIA = await person("nia_2", "Nia Vance");
  const g = await offers(NIA, "Clean product photos with a phone", 40);
  const t = await MAL.write(g.card!, "Swap?", { host: goods(g.title), caller: goods("Soft edges on photos", "Six steps") });
  await round(NIA); await answer(NIA, "swap"); await round(NIA);
  // They ask something after the yes. Whoever asks waits for the answer before they hand in, and hive.mjs tells them to.
  await MAL.hive.say(t.mask, t.id, "Shall I write it for one kind of phone?");
  const lines = steps("line");
  await round(NIA); await round(NIA);
  const answers = (await MAL.hive.talk(t.mask, t.id)).messages.filter((m) => m.from === "host" && m.kind === "say" && /the way you think fits best/.test(m.say)).length;
  check("a question after the yes gets one answer, and no model is needed for it", answers === 1 && steps("line") === lines, [answers, steps("line") - lines]);
  // The question can come with the yes itself.
  const PIP = await person("pip_2", "Pip Vance");
  const sells = await offers(PIP, "Clean product photos with a phone", 15);
  const b = await HAL.write(sells.card!, "What would you like for it?");
  model.next.set("line", [JSON.stringify({ do: "offer", say: "Here is what I can offer." })]);
  await round(PIP);
  model.next.delete("line");
  await HAL.hive.answer(b.mask, b.id, "accept", (await HAL.hive.talk(b.mask, b.id)).talk.offer!.seq, "Yes, gladly. Does it work for shoes too?");
  await round(PIP); await round(PIP);
  const said = (await HAL.hive.talk(b.mask, b.id)).messages.filter((m) => m.from === "host" && m.kind === "say").map((m) => m.say);
  check("and so does one that came with the yes itself", said.filter((x) => /can't add anything/.test(x)).length === 1, said);
  await MAL.hive.putGoods(t.mask, t.id, { kind: "skill", body: METHOD.replace("Clean product photos", "Soft edges on photos").replaceAll("product", "photo") });
  await round(NIA);
  await sql`UPDATE hive_deals SET settles = settles - interval '50 hours' WHERE talk = ${t.id}`;
  await round(NIA);
  check("both are in, and they have a day at least to look, however long it took to get there", (await dealIn(t)).state === "open", (await A.talkById(sql, NIA, t.id))!.outcome);
  await sql`UPDATE buzzy_advocate_talks SET updated_at = now() - interval '25 hours' WHERE id = ${t.id}`;
  await round(NIA);
  check("after two days it does end, and she hears what happened", (await dealIn(t)).state === "void" && /never opened it/.test((await A.talkById(sql, NIA, t.id))!.outcome), (await A.talkById(sql, NIA, t.id))!.outcome);

  // A recipe's name says what it is about. Its look had only its steps, so an honest one was "about something else".
  const recipe = { name: "A logo in one afternoon", cards: [["Read the brief", "Note what must be said, in the client's words."], ["Pick a mood", "Calm, loud or funny. One word is enough."], ["Three rough sketches", "Ten minutes for each, with a thick pen."], ["Look from afar", "Two metres is enough to see what stays."], ["Clean it up", "Even gaps, two colours, nothing thin."]].map(([title, text], i) => ({ id: "c" + i, kind: "skill", title, text })), links: [{ from: "c0", to: "c1" }, { from: "c1", to: "c2" }] };
  const r = await HAL.write(g.card!, "Swap?", { host: goods(g.title), caller: goods("A logo in one afternoon", "Five steps for the Idea Board", "recipe") });
  await round(NIA);
  for (const q of await asks(NIA)) await answerAsk(sql, NIA, q.id, q.title.includes("A logo in one afternoon") ? "once" : "no");
  await round(NIA);
  await HAL.hive.putGoods(r.mask, r.id, { kind: "recipe", body: JSON.stringify(recipe) });
  await round(NIA);
  check("an honest recipe in a swap isn't sent away", (await HAL.hive.talk(r.mask, r.id)).talk.deal!.opens === "caller", (await A.talkById(sql, NIA, r.id))!.outcome);
}
{
  // The same for something she needs. There an offer of anybody's cut the time they have, counted from the yes, and she was told that nothing ever came.
  await freshPasses();
  const EVA = await person("eva_2", "Eva Lund");
  await saveSkill(sql, EVA, { title: "Clean product photos with a phone", about: "Light, angle and background in five steps", body: METHOD, source: "yours", topic: "pictures", words: "photo product phone" });
  const g = await needs(EVA, "a way to cut out backgrounds");
  const t = await MAL.write(g.card!, "Swap for your photo method?", { host: goods("Clean product photos with a phone"), caller: goods("Cutting out backgrounds, 5 steps", "Five steps with checks") });
  await round(EVA); await answer(EVA, "swap"); await round(EVA);
  await sql`UPDATE hive_deals SET settles = settles - interval '10 hours' WHERE talk = ${t.id}`;
  await round(EVA);
  await MAL.hive.putGoods(t.mask, t.id, { kind: "skill", body: METHOD.replace("Clean product photos", "Cutting out backgrounds").replaceAll("product", "background") });
  await round(EVA);
  const both = await dealIn(t);
  await HAL.write(g.card!, "Mine could do too.", { host: { honey: 90 }, caller: goods("Something with scissors", "By hand") });
  await round(EVA); await round(EVA);
  check("both are in and they are looking: somebody else's offer doesn't end it", both.opens === "caller" && (await dealIn(t)).state === "open", [both.opens, (await dealIn(t)).state, (await A.talkById(sql, EVA, t.id))!.outcome]);
}
{
  // She makes a piece for a method. The other side hands in first, and her share of AI is used up: the piece waits, and what came was judged anew every five minutes.
  await freshPasses();
  await sql`UPDATE hive_cards SET status = 'closed'`;
  const NEL = await person("nel_2", "Nel Vance", 10);
  await saveSkill(sql, NEL, { title: "Slogans for a market stall", about: "Short lines that make people stop", body: METHOD.replace("Clean product photos", "Slogans for a market stall"), source: "yours", topic: "writing", words: "slogan market stall lines" });
  const mask = S.newMask();
  await MAL.hive.putUp(mask, await S.takePasses(sql, MAL.id, MAL.hive, 3), { side: "need", kind: "work", topic: "writing", title: "Ten slogans for a market stall", body: "For a stall that sells bread. Ten short lines.", tags: ["slogan", "market"], terms: { free: false, honey: null, swap: "Clean product photos, five steps", open: false } });
  await round(NEL); await answer(NEL, "do_work"); await round(NEL);
  const talk = (await MAL.hive.mine(mask)).talks[0]!;
  await MAL.hive.answer(mask, talk.id, "accept", (await MAL.hive.talk(mask, talk.id)).talk.offer!.seq);
  await MAL.hive.putGoods(mask, talk.id, { kind: "skill", body: METHOD });
  await sql`UPDATE buzzy_advocate_use SET calls = 100000 WHERE user_id = ${NEL} AND month ~ '^[0-9]'`;
  const looks = steps("look");
  for (let i = 0; i < 6; i += 1) await round(NEL);
  check("the same look is judged once, however many rounds it waits", (await MAL.hive.talk(mask, talk.id)).talk.deal!.state === "open" && steps("look") - looks === 1, [(await A.talkById(sql, NEL, talk.id))!.outcome, steps("look") - looks]);
}
{
  // The same swap for what she offers, offered again and again by one who only takes another number.
  await freshPasses();
  const KAY = await person("kay_2", "Kay Soto");
  const g = await offers(KAY, "Clean product photos with a phone", 40);
  let asked = 0;
  for (let i = 0; i < 6; i += 1) {
    if (i % 4 === 0) await freshPasses();
    await MAL.write(g.card!, "Swap?", { host: goods(g.title), caller: goods("Soft edges on photos", "Six steps") });
    await round(KAY); if (await answer(KAY, "swap", "no")) asked += 1; await round(KAY);
  }
  check("three noes in a day are enough for what she offers too", asked === 3, asked);
}
{
  // Quotation marks in what a card gives in exchange: after both yeses it was "not what you said yes to".
  await freshPasses();
  const NIA = await person("nia_3", "Nia Vance", 10);
  await saveSkill(sql, NIA, { title: "Slogans for a market stall", about: "Short lines that make people stop", body: METHOD.replace("Clean product photos", "Slogans for a market stall"), source: "yours", topic: "writing", words: "slogan market stall lines" });
  await sql`UPDATE hive_cards SET status = 'closed'`;
  const mask = S.newMask();
  await MAL.hive.putUp(mask, await S.takePasses(sql, MAL.id, MAL.hive, 3), { side: "need", kind: "work", topic: "writing", title: "Ten slogans for a market stall", body: "For a stall that sells bread. Ten short lines.", tags: ["slogan", "market"], terms: { free: false, honey: null, swap: 'Photos with "soft" edges, five steps', open: false } });
  await round(NIA); await answer(NIA, "do_work"); await round(NIA);
  const talk = (await MAL.hive.mine(mask)).talks[0]!;
  await MAL.hive.answer(mask, talk.id, "accept", (await MAL.hive.talk(mask, talk.id)).talk.offer!.seq);
  await round(NIA);
  check("quotation marks in what they give don't break the trade", (await MAL.hive.talk(mask, talk.id)).talk.deal!.state === "open", (await A.talkById(sql, NIA, talk.id))!.outcome);
}

// ── what she asks for is never dropped, and nobody is turned away for a slip ──
{
  await freshPasses();
  const BEA = await person("bea_2", "Bea Holm");
  const say = async (title: string, tags: string[]) => { model.next.set("card", [JSON.stringify({ topic: "other", title, body: `I need ${title.toLowerCase()}.`, tags })]); return post(BEA, { side: "need", words: title }); };
  for (const [title, tags] of [["A poster for the gym", ["poster", "gym"]], ["A poster for the bar", ["poster", "bar"]], ["A weekly newsletter for a small bakery in town", ["newsletter"]], ["A weekly menu for a small bakery in town", ["menu"]]] as const) await say(title, [...tags]);
  check("a poster for the gym and one for the bar are two, and so are a newsletter and a menu", (await A.goalsOf(sql, BEA, ["on"])).length === 4, (await A.goalsOf(sql, BEA, ["on"])).map((g) => g.title));
  const turned = await person("bea_3", "Bea Holm");
  for (const title of ["Turn a PDF into a Word file", "Turn a Word file into a PDF", "A C# style guide", "A C++ style guide"]) { model.next.set("card", [JSON.stringify({ topic: "other", title, body: title + ".", tags: [] })]); await post(turned, { side: "need", words: title }); }
  check("so are a PDF into Word and Word into a PDF, and C# and C++", (await A.goalsOf(sql, turned, ["on"])).length === 4, (await A.goalsOf(sql, turned)).map((g) => [g.title, g.outcome]));
  await say("The poster for the gym", ["poster", "gym"]);
  const stall = { side: "need" as const, topic: "planning" as const, body: "I need a plan.", tags: ["market", "stall", "plan"] };
  check("a plan for a stall in winter isn't one for a stall in summer", !A.sameNeed({ ...stall, title: "A plan for a market stall in winter" }, { ...stall, title: "A plan for a market stall in summer" }));
  check("the same said again is one", (await A.goalsOf(sql, BEA, ["on"])).length === 4);
  // Written down twice at the same moment (two windows, a press that came twice).
  await A.addGoal(sql, BEA, { side: "need", topic: "other", title: "A poster for the gym", body: "I need a poster for the gym.", tags: ["poster", "gym"], why: "", fromYou: true, limits: { honey: null, free: true, swap: null }, state: "on" });
  await round(BEA);
  check("and so it is when it was written down twice at once", (await A.goalsOf(sql, BEA, ["on"])).length === 4);

  const MIA = await person("mia_2", "Mia Falk");
  const g = await needs(MIA, "better product photos with my phone");
  const t = await MAL.write(g.card!, "Just that, and free.", { host: { nothing: true }, caller: goods("Photos by a window", "Better product photos with a phone") });
  const odd = [`{"pick":[{"card":1,"fit":92}]}`, `{"picks":"card 1 fits very well (92)"}`, `{"picks":["card 1 fits (92)"]}`, `{"picks":[{"card":0,"fit":92}]}`];
  model.next.set("pick", [...odd]);
  for (let i = 0; i < odd.length; i += 1) await round(MIA);
  model.next.delete("pick");
  check("an answer in the wrong form is no judgement: a good offer isn't sent away for it", (await A.talkById(sql, MIA, t.id))!.state === "talking", (await A.talkById(sql, MIA, t.id))!.outcome);
  await round(MIA);
  check("and she is asked about it once it can be read", (await asks(MIA)).some((q) => q.category === "take_free"));

  // She asks herself for what BeeZilla was looking for already. The one seller there is was written to, and may be written to only once.
  const ZOE = await person("zoe_2", "Zoe Bright", 10);
  const up = await HAL.putUp("A market stall day plan", "A plan for a whole day at a market stall, hour by hour.", 20, ["market", "stall", "plan"]);
  const idea = await A.addGoal(sql, ZOE, { side: "need", topic: "planning", title: "A market stall day plan that works, from packing to closing up", body: "I need a plan for a day at a market stall.", tags: ["market", "stall", "plan"], why: "You asked three times.", fromYou: false, limits: { honey: null, free: true, swap: null }, state: "on" });
  model.next.set("pick", Array(4).fill(JSON.stringify({ picks: [{ card: 1, fit: 95, why: "It is just that." }] })));
  await round(ZOE);
  const wrote = (await A.talksOf(sql, ZOE, true, idea.id)).filter((x) => x.card.id === up.card.id);
  model.next.set("card", [JSON.stringify({ topic: "planning", title: "A ready-to-follow plan for a day selling at a market stall", body: "I need a plan for a day at a market stall.", tags: ["market", "stall", "plan"] })]);
  await post(ZOE, { side: "need", words: "a ready plan for a day selling at a market stall" });
  const hers = (await A.goalsOf(sql, ZOE, ["on"]))[0]!;
  check("the talk with the only seller goes on when she asks for it herself", wrote.length === 1 && (await A.talksOf(sql, ZOE, true, hers.id)).some((x) => x.id === wrote[0]!.id && x.state === "talking"), [wrote.length, hers.title, (await A.talksOf(sql, ZOE)).map((x) => [x.goalId, x.state, x.outcome])]);

  // Both written down in the same minute: then a round makes them one, and the same goes for that.
  await freshPasses();
  await sql`UPDATE hive_cards SET status = 'closed'`;
  const ZED = await person("zed_2", "Zed Bright", 10);
  const other = await HAL.putUp("A market stall day plan, hour by hour", "A plan for a whole day at a market stall.", 20, ["market", "stall", "plan"]);
  const one = { side: "need" as const, topic: "planning" as const, body: "I need a plan for a day at a market stall.", tags: ["market", "stall", "plan"], why: "", limits: { honey: null, free: true, swap: null }, state: "on" as const };
  await A.addGoal(sql, ZED, { ...one, title: idea.title, fromYou: false });
  await round(ZED);
  const mine = await A.addGoal(sql, ZED, { ...one, title: hers.title, fromYou: true });
  await round(ZED);
  check("and when a round makes the two one", (await A.talksOf(sql, ZED, true, mine.id)).some((x) => x.card.id === other.card.id && x.state === "talking"), (await A.talksOf(sql, ZED)).map((x) => [x.goalId === mine.id, x.state, x.outcome]));
  model.next.delete("pick"); model.next.delete("card");
}

// ── names made of everyday words, and names in a title ───────────────────
{
  const { namesIn, maybeNames } = await import("../src/lib/buzzy/privacyFirst");
  const NAMES = ["late invoices from Jack Miller", "a reminder for Mark Taylor and Rose Walker", "a card for Frank Baker's shop", "a sign for Miller & Cook", "late invoices from Miller since March", "Jack Miller still owes us for March", "Late Invoice Reminders For Jack Miller", "Mrs Baker cancelled twice"];
  const NONE = ["Cut thin vinyl on my Cricut without tearing it", "Open it in Canva, press Save, then Print", "Use a Mason jar for the flowers", "Mark Day 1 in the calendar", "Black & White photos for the menu", "Salt & Pepper shakers", "the May Sale poster", "Art Price List For Galleries", "Mark the price on each tag", "a Kindle cover for a short story", "in the Golden Hour before sunset", "Hope this helps"];
  check("a name made of everyday words is a name", NAMES.every((s) => namesIn(s).length), NAMES.filter((s) => !namesIn(s).length));
  check("and a machine, a button or a colour isn't", NONE.every((s) => !namesIn(s).length), NONE.map((s) => [s, namesIn(s)]).filter(([, n]) => n!.length));
  check("where nobody can tell, that is said", maybeNames("Compare Baxter Prices").includes("Baxter") && !maybeNames("Check the prices").length);
  const begins = ["Baxter still owes for March.", "Miller hasn't paid since March", "Smith's bill is open", "Rose always pays late"], work = ["Pick five dishes that are in season", "Mark the ones that are sold out", "Bill the client at the end of the month", "Hope it goes well", "Print it on my Epson"];
  check("so is a name a sentence begins with", begins.every((s) => maybeNames(s).length) && work.every((s) => !maybeNames(s).length), [begins.filter((s) => !maybeNames(s).length), work.filter((s) => maybeNames(s).length)]);

  await freshPasses();
  const waits: number[] = [];
  for (const [i, [name, step]] of ([["Jack Miller", "Check the prices"], ["the supplier", "Compare Baxter Prices"]] as const).entries()) {
    const ROS = await person("ros_2" + i, "Rosa Quint");
    await always(ROS, "offer");
    await saveBoardRecipe(sql, ROS, { name: "Weekly menu board", graph: { nodes: [{ id: "a", kind: "skill", title: "Pick five dishes", body: "Take what is in season and what was asked for most.", x: 0, y: 0 }, { id: "b", kind: "skill", title: step, body: `Ask what each one costs this week. Leave out what ${name} still hasn't paid for since March.`, x: 9, y: 0 }], links: [] } });
    await post(ROS, { side: "have", words: "offer my weekly menu board recipe", honey: 10 });
    await round(ROS);
    waits.push((await asks(ROS)).length);
  }
  check("a recipe with what may be a name in it is read first, also under Always yes", waits.join() === "1,1", waits);

  const TIA = await person("tia_2", "Tia Holm");
  model.next.set("card", [JSON.stringify({ topic: "business", title: "Late Invoice Reminders For Baxter", body: "I need a better way to remind Baxter about late invoices, friendly at first.", tags: ["invoices", "baxter"] })]);
  model.next.set("without", Array(4).fill(JSON.stringify({ text: "I need a better way to remind a customer about late invoices, friendly at first." })));
  await post(TIA, { side: "need", words: "a better way to remind Baxter about late invoices" });
  const LOW = await person("tia_3", "Tia Holm");
  model.next.set("card", [JSON.stringify({ topic: "business", title: "Late invoice reminders for baxter", body: "I need a better way to remind a customer, friendly at first.", tags: ["invoices", "baxters"] })]);
  model.next.set("without", Array(4).fill(JSON.stringify({ text: "Friendly reminders about late invoices" })));
  await post(LOW, { side: "need", words: "a better way to remind Baxter about late invoices" });
  model.next.delete("without");
  check("nor in small letters", !/baxter/i.test(JSON.stringify((await A.goalsOf(sql, LOW)).map((g) => [g.title, g.body, g.tags]))), await A.goalsOf(sql, LOW));
  await round(TIA);
  const up = await sql<{ title: string; tags: unknown }>`SELECT title, tags FROM hive_cards WHERE title ILIKE '%late invoice%' ORDER BY id DESC`;
  check("a name noticed in the text doesn't stay in a title With Capitals", up.length > 0 && !/baxter/i.test(JSON.stringify(up)), up);
  const JO = await person("jo_2", "Jo Berg");
  model.next.set("without", Array(4).fill("I'm sorry, I can't help with that."));
  const no = await post(JO, { side: "need", words: "a better way to chase late invoices from Baxter & Sons" });
  model.next.delete("without");
  check("and when it can't be said without, that is the reason she hears", no.status === 409 && /“Baxter”/.test(String(no.body.error)) && !/about you/.test(String(no.body.error)), no.body);
}

// ── a method goes out whole, and what is said is so ──────────────────────
{
  const VIK = await person("vik_2", "Vik Lund");
  await always(VIK, "offer");
  const named = METHOD.replace("1. Stand by a window in the morning", "1. Stand by the window at Baxter & Sons in the morning");
  model.next.set("method", [named, METHOD.split("\n").filter((l) => !l.startsWith("1. ")).join("\n")]);
  const out = await post(VIK, { side: "have", words: "clean product photos with a phone" });
  await round(VIK);
  check("told to say one step differently, the model leaves it out: then it isn't offered", out.status === 409 && !(await A.goalsOf(sql, VIK)).length, out.body);
  const fewer = METHOD.split("\n").filter((l) => !l.startsWith("1. ")).map((l) => l.replace(/^(\d)\./, (_all, d: string) => `${Number(d) - 1}.`)).join("\n") + "\n- The colours look right.";
  model.next.set("method", [named, fewer]);
  check("nor when it numbers them anew and adds a line somewhere else", (await post(VIK, { side: "have", words: "clean product photos with a phone" })).status === 409);
  model.next.set("method", [named, named]);
  const why = await post(VIK, { side: "have", words: "clean product photos with a phone" });
  model.next.delete("method");
  check("and she hears that a name was in the way, and not that she should say more", /“Baxter”/.test(String(why.body.error)) && !/bit more/.test(String(why.body.error)), why.body);
  check("steps that begin at 2, or jump, are missing one; a list that begins again under a new heading isn't", A.jumps("2. Two\n3. Three") && A.jumps("1. One\n3. Three") && !A.jumps("## A\n1. One\n2. Two\n## B\n1. One") && !A.jumps("## A\n1. One\n2. Two\n## B\n3. Three") && !A.jumps("In 2026.\n24 posts"));

  const UTE = await person("ute_2", "Ute Holm");
  await always(UTE, "offer");
  const up = await post(UTE, { side: "have", words: "clean product photos with a phone, by a window" });
  await round(UTE);
  check("under Always yes nobody is told to read it and say yes: it is up", up.status === 201 && /goes up on the Hive now/.test(String(up.body.says)) && !/say yes/.test(String(up.body.says)) && !!(await A.goalsOf(sql, UTE))[0]!.card, up.body);

  const MAX = await person("max_2", "Max Falk");
  await always(MAX, "ask_hive");
  const ask = await askForGoal(sql, MAX, { side: "need", words: "a smarter way to hide a tattoo for an interview", ask: true });
  await round(MAX);
  check("whoever only asked a question reads the words first, whatever they said yes to before", ask.ok && !!ask.waits && !(await A.goalsOf(sql, MAX))[0]!.card, ask);
  const [line] = await noteForTalk(sql, MAX);
  check("and beside an ordinary message BeeZilla knows that nothing has gone out yet", /nothing has gone out/.test(line?.now ?? "") && line?.asks === (ask.ok ? ask.waits?.title : ""), line);
  await answer(MAX, "ask_hive"); await round(MAX);
  await sql`UPDATE buzzy_advocate SET paused = true WHERE user_id = ${MAX}`;
  check("paused, it says so", /it is paused/.test((await noteForTalk(sql, MAX))[0]?.now ?? ""), await noteForTalk(sql, MAX));
}
{
  // A standing yes to paying ends at 100 in thirty days. Two trades that never came used it up, and not one Honey Drop had been paid.
  await freshPasses();
  const FAY = await person("fay_2", "Fay Adeyemi");
  await always(FAY, "spend_honey");
  const g = await needs(FAY, "better product photos with my phone");
  for (const name of ["Window light", "Two lamps and a sheet"]) {
    const t = await MAL.write(g.card!, "Have a look.", { host: { honey: 50 }, caller: goods(name, name + ", for shop pictures") });
    await round(FAY); await round(FAY);
    await sql`UPDATE hive_deals SET settles = settles - interval '30 hours' WHERE talk = ${t.id}`;
    await round(FAY); await round(FAY);
  }
  await HAL.write(g.card!, "Have a look.", { host: { honey: 5 }, caller: goods("White paper bends", "White paper bends, for shop pictures") });
  await round(FAY); await round(FAY);
  check("what was called off doesn't count against a standing yes", (await all(FAY)) === 100 && !(await asks(FAY)).length, (await asks(FAY)).map((q) => q.why));
  // The page says who goes first as it is.
  const OLE = await person("ole_2", "Ole Abara");
  const mine = await offers(OLE, "Clean product photos with a phone", 40);
  const t = await MAL.write(mine.card!, "Swap?", { host: goods(mine.title), caller: goods("Soft edges on photos", "Six steps") });
  await round(OLE); await answer(OLE, "swap"); await round(OLE);
  const page = (await hivePersonRoute(sql, OLE, "GET", "talks/" + t.id, {}, new URLSearchParams())).body as { talk: { deal: { says: string } } };
  check("while BeeZilla waits for theirs, the page doesn't say that hers goes in next", /Waiting for the other side/.test(page.talk.deal.says), page.talk.deal.says);
  const need = await needs(OLE, "soft edges on cut-out photos");
  const buys = await HAL.write(need.card!, "Just that.", { host: { honey: 20 }, caller: goods("Soft edges on cut-out photos", "Five steps") });
  await round(OLE); await answer(OLE, "spend_honey"); await round(OLE);
  const paying = (await hivePersonRoute(sql, OLE, "GET", "talks/" + buys.id, {}, new URLSearchParams())).body as typeof page;
  check("nor when it pays only once theirs is there", /for 20 Honey Drops.*Waiting for the other side/.test(paying.talk.deal.says), paying.talk.deal.says);
}
await end(/Brink|Lund|Holm|Abara|Marin|Quint|Cole|Reyes|Vance|Soto|Falk|Bright|Berg|Adeyemi|Baxter|Miller|people\.example/);
