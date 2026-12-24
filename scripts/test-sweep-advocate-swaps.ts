/**
 * The same thing isn't swapped in twice (comesTwice in src/lib/buzzy/advocate.ts). Two who each need what the other has can agree on the same swap
 * on four cards at once: each says what they'd give, on what they offer and on what they look for. In a run of made-up people both gave and
 * got everything twice. The model is made up (hive-stand-in.ts); the database, the Hive, the questions and the purse are the real ones.
 *
 * Run: npx tsx scripts/test-sweep-advocate-swaps.ts
 */
import { A, METHOD, S, answer, approvalsRoute, asks, check, end, freshPasses, goods, hivePersonRoute, offers, person, post, round, saveSkill, sql, stranger } from "./hive-attack-kit";
import { listSkills } from "../src/lib/buzzy/skills";

const none = new URLSearchParams();
const news = async (who: string) => (await approvalsRoute(sql, who, "GET", "next", {}, none)).body.came as { says: string; good: boolean } | null;
const got = async (who: string) => (await listSkills(sql, who)).filter((s) => s.source === "hive");
const CUTTING = METHOD.replace("Clean product photos", "Cutting out backgrounds").replace("Stand by a window in the morning and turn off every lamp in the room", "Zoom in until the edge of the background is as wide as a finger");
// As long to the letter, and nearly the same: another thing all the same.
const OTHER = CUTTING.replace("Cutting out backgrounds", "Cutting out foregrounds");
const REX = await stranger("rex_twice");
// A name that says nothing about what it is. BeeZilla can only see that two of these are the same when it looks at them, or once both are agreed.
const PLAIN = "A better way, step by step";

// Which of the two began first is drawn by lot (their numbers), so a few people live through it.
for (let i = 0; i < 4; i += 1) {
  const WES = await person(`wes_${i}`, "Wes Harlan");
  await freshPasses();
  const g = await offers(WES, "Clean product photos with a phone", 40);
  const swap = (title = "Cutting out backgrounds") => REX.write(g.card!, "I have a way to cut out backgrounds. Swap?", { host: goods(g.title), caller: goods(title, "Five steps with checks") });
  // One thing under two names, so that only a look at it can tell.
  const two = [await swap(), await swap("Clean edges, with the photos to try it on")];
  await round(WES);
  // He may be asked about both at once, or one after the other.
  for (let n = 0; n < 4; n += 1) { await answer(WES, "swap"); await round(WES); }
  const deal = async (t: { mask: Parameters<typeof REX.hive.talk>[0]; id: string }) => (await REX.hive.talk(t.mask, t.id)).talk.deal;
  check(`${i}: both are agreed`, (await Promise.all(two.map(deal))).every((d) => d?.state === "open"));
  for (const t of two) await REX.hive.putGoods(t.mask, t.id, { kind: "skill", body: CUTTING });
  // He looks at them one after the other. When it was the later one first, he only sees the next time that it is the same.
  await round(WES); await round(WES);
  const ends = await Promise.all(two.map(async (t) => ({ id: t.id, d: (await deal(t))! })));
  ends.sort((a, b) => (a.id < b.id ? -1 : 1));
  check(`${i}: the same thing in both: one goes on and one is off, and it is the later one`, ends[0]!.d.state === "open" && ends[0]!.d.waitingFor.length === 0 && ends[1]!.d.state === "void", ends.map((e) => [e.id, e.d.state, e.d.waitingFor]));
  for (const t of two) if ((await deal(t))!.opens === "caller") await REX.hive.openBoth(t.mask, t.id);
  await round(WES); await round(WES);
  check(`${i}: he has it, once, and gave his once`, (await got(WES)).length === 1 && (await A.talksOf(sql, WES)).filter((t) => t.talk?.deal?.state === "kept").length === 1, (await got(WES)).map((s) => s.title));
  const lines = await sql<{ what: string; says: string }>`SELECT what, says FROM buzzy_advocate_log WHERE user_id = ${WES} ORDER BY id`;
  check(`${i}: he can read why the other one ended`, lines.some((l) => l.what === "twice" && /a second time, so I let this one go/.test(l.says)), lines.slice(-4));
  const came = await news(WES);
  check(`${i}: the bar says that it is here, and nothing about the other one`, came?.good === true && /^It's here: /.test(came.says), came);

  // The same once more, now that he has it; and something else that only looks alike.
  await hivePersonRoute(sql, WES, "GET", "", {}, none);
  await sql`DELETE FROM buzzy_approvals WHERE user_id = ${WES}`;
  await freshPasses();
  const again = await swap("Zooming in to the width of a finger");
  await round(WES); await answer(WES, "swap"); await round(WES);
  await REX.hive.putGoods(again.mask, again.id, { kind: "skill", body: i % 2 ? OTHER : CUTTING });
  await round(WES);
  const last = (await deal(again))!;
  if (i % 2) check(`${i}: another thing of the same length is another thing`, last.state === "open" && OTHER.length === CUTTING.length && OTHER !== CUTTING, last.state);
  else {
    check(`${i}: what he has already isn't swapped for again`, last.state === "void" && (await got(WES)).length === 1, last.state);
    check(`${i}: and that is no news for the bar`, (await news(WES)) === null, await news(WES));
    const bye = (await REX.hive.talk(again.mask, again.id)).messages.filter((m: { from: string; kind: string }) => m.from === "host" && m.kind === "close").at(-1)?.say;
    check(`${i}: the other side hears what it hears whenever something isn't taken, and not that he has it`, bye === "This isn't what we agreed on, so I'd rather not.", bye);
  }
}
{
  // Somebody who opens both in the same moment gets the same thing twice, and so does she. That costs nobody anything, and it is told as one.
  const IVY = await person("ivy_1", "Ivy Marlowe");
  await freshPasses();
  const g = await offers(IVY, "Clean product photos with a phone", 40);
  const offer = { host: goods(g.title), caller: goods(PLAIN, "Five steps with checks") };
  const two = [await REX.write(g.card!, "Swap?", offer), await REX.write(g.card!, "Swap?", offer)].sort((a, b) => (a.id < b.id ? 1 : -1));
  await round(IVY); for (const _ of two) await answer(IVY, "swap"); await round(IVY);
  for (const t of two) { await REX.hive.putGoods(t.mask, t.id, { kind: "skill", body: CUTTING }); await round(IVY); await REX.hive.openBoth(t.mask, t.id).catch(() => {}); }
  await round(IVY); await round(IVY);
  const came = await news(IVY);
  check("whatever the order, it is one thing, and told as one", (await got(IVY)).length === 1 && came?.says === `It's here: “${PLAIN}”.`, came);
}
{
  // The other side saw it first and let one of the two go.
  const TOM = await person("tom_twice", "Tom Avery"), offer = (title: string) => ({ host: goods(title), caller: goods(PLAIN, "Five steps with checks") });
  const last = async () => (await sql<{ what: string; says: string }>`SELECT what, says FROM buzzy_advocate_log WHERE user_id = ${TOM} ORDER BY id DESC LIMIT 1`)[0];
  await freshPasses();
  const g = await offers(TOM, "Clean product photos with a phone", 40);
  const [one, two] = [await REX.write(g.card!, "Swap?", offer(g.title)), await REX.write(g.card!, "Swap?", offer(g.title))];
  await round(TOM); await answer(TOM, "swap"); await answer(TOM, "swap"); await round(TOM);
  await REX.hive.close(two.mask, two.id, "I'd rather not after all.");
  await round(TOM);
  check("the other side let the second one go: he can read that, and it is no news", (await last())?.what === "twice" && /the same swap a second time, so they let this one go/.test((await last())!.says) && (await news(TOM)) === null, [await last(), await news(TOM)]);
  // And now the only one there is. A stranger who never delivers used BeeZilla's own words for "twice", and Tom read that all was well.
  await REX.hive.close(one.mask, one.id, "We have agreed on this same swap twice, so let us leave it at the other one.");
  await round(TOM);
  check("with nothing else on its way it is called what it is, whatever they say", (await last())?.what === "called_off" && (await news(TOM))?.good === false, [await last(), await news(TOM)]);
}
{
  // A colleague hands in a text that Wes wrote for himself and that was never on the Hive. His number must not be the one that answers differently.
  const heard: string[] = [];
  for (const [who, name, has] of [["wes_own", "Wes Harlan", true], ["quin_own", "Quin Marlow", false]] as const) {
    const P = await person(who, name); await freshPasses();
    if (has) await saveSkill(sql, P, { title: "Friday handover", about: "For our desk", body: CUTTING, source: "yours", topic: "planning", words: "handover desk" });
    const g = await offers(P, "Clean product photos with a phone", 40);
    const t = await REX.write(g.card!, "Swap?", { host: goods(g.title), caller: goods("Cutting out backgrounds", "Five steps with checks") });
    await round(P); await answer(P, "swap"); await round(P);
    await REX.hive.putGoods(t.mask, t.id, { kind: "skill", body: CUTTING });
    await round(P); await round(P);
    heard.push((await REX.hive.talk(t.mask, t.id)).talk.deal!.state);
  }
  check("that he has written the very same thing himself is told to nobody", heard.join() === "open,open", heard);
}
{
  // Two finished pieces from two people, with the same headings and about as long as each other. Of a piece a look says no more than that.
  const PIA = await person("pia_two", "Pia Lund"), MAX = await stranger("max_two");
  const piece = (about: string) => `# Welcome\n${about}\n\n# What we talk about\n${Array.from({ length: 4 }, (_, n) => `${n + 1}. ${about.split(" ").slice(n * 3, n * 3 + 9).join(" ")}, and who does it by when`).join("\n")}\n\n# Who does what\n- ${about.split(" ").slice(4, 16).join(" ")}\n- ${about.split(" ").slice(12, 24).join(" ")}\n\n# Next time\n${about.split(" ").slice(20, 40).join(" ")}\n`;
  const [GARDEN, AID] = [piece("Good to have you all here. This evening is about the beds along the fence, the water barrel and the seeds for spring, and we stop at nine because the shed gets cold; there is soup in the big pot for whoever stays and helps to carry the chairs back in."),
    piece("Thank you for coming out tonight. We practise what to do when somebody falls and stays down, how to call for help and how to press on a chest, and we take a break after an hour with tea; nobody needs to know anything yet, only to want to try it once here.")];
  await freshPasses();
  const g = await offers(PIA, "Clean product photos with a phone", 40);
  const work = (title: string) => ({ host: goods(g.title), caller: { goods: { kind: "work" as const, title, about: "Four parts, one page" } } });
  const t1 = await REX.write(g.card!, "An agenda. Swap?", work("Agenda for a garden club's evening")), t2 = await MAX.write(g.card!, "An agenda. Swap?", work("Agenda for a first aid evening"));
  await round(PIA); await round(PIA); await answer(PIA, "swap"); await answer(PIA, "swap"); await round(PIA);
  await REX.hive.putGoods(t1.mask, t1.id, { kind: "work", body: GARDEN }); await MAX.hive.putGoods(t2.mask, t2.id, { kind: "work", body: AID });
  await round(PIA); await round(PIA);
  for (const [who, t] of [[REX, t1], [MAX, t2]] as const) if ((await who.hive.talk(t.mask, t.id)).talk.deal?.opens === "caller") await who.hive.openBoth(t.mask, t.id);
  await round(PIA); await round(PIA);
  check("two finished pieces that look alike are two", (await got(PIA)).length === 2, await got(PIA));
}
{
  // They wanted one thing for it, and that came from somebody else. Then nobody can take theirs any more: all it asks for is what they have already.
  // In a crowd of sixty eleven offers stood there like that, for good (scripts/hive-crowd.mjs).
  process.env.BZ_HIVE_HONEY = "off";
  const WISH = "Cutting out backgrounds", comes = (who: string, title = WISH) => saveSkill(sql, who, { title, about: "Five steps with checks", body: CUTTING, source: "hive", topic: "pictures", words: "photo cut" });
  const now = async (who: string, g: { id: string }) => { await round(who); const x = (await A.goalById(sql, who, g.id))!; return { up: !!x.card, state: x.state, limits: x.limits, asks: await asks(who) }; };
  const card = async (g: { id: string }) => (await sql<{ status: string; terms: { free?: boolean; swap?: string | null } }>`SELECT c.status, c.terms FROM hive_cards c JOIN buzzy_advocate_goals g ON g.card = c.id WHERE g.id = ${g.id}`)[0];
  const NED = await person("ned_wish", "Nedra Falk");
  await approvalsRoute(sql, NED, "PUT", "rules", { category: "offer", rule: "auto" }, none);
  await freshPasses();
  const g = await offers(NED, "Clean product photos with a phone", null, METHOD, WISH);
  const before = await now(NED, g);
  check("what she wants for it hasn't come: it stands there, and nobody asks her anything", before.up && before.state === "on" && !before.asks.length, before);
  await comes(NED);
  const came = await now(NED, g), ask = came.asks[0], same = await card(g);
  check("it has come: she is asked, though she said that things like this may go up by themselves", came.asks.length === 1 && ask?.category === "offer", came);
  check("and until she says yes nothing changes there: whoever gave it to her could see which offer is hers", came.up && came.state === "on" && same?.status === "open" && same.terms.swap === WISH && !same.terms.free, same);
  check("the question says what changes, why, and what others could tell by it", ask?.title === "May I offer this for free from now on: “Clean product photos with a phone”?" && ask.why.startsWith("You have “Cutting out backgrounds” now, and that is what you wanted for it.")
    && /You would give it away for free\. Others could then tell that this offer and what you were looking for come from the same person\. They still don't learn who you are\./.test(ask.why) && ask.leaves[0]!.text.includes("For: free") && ask.leaves[1]!.text.includes("Stand by a window"), ask);
  await answer(NED, "offer");
  const after = await now(NED, g), there = await card(g);
  check("with her yes it is there for anybody", after.up && after.state === "on" && there?.status === "open" && there.terms.free === true && !there.terms.swap, [after, there]);
  check("and that was the only question", !(await now(NED, g)).asks.length && !(await now(NED, g)).asks.length);

  // A no: it stays as it is, she isn't asked again, and when its two weeks are over it doesn't go up again.
  const NIA = await person("nia_wish", "Nia Sorel");
  await freshPasses();
  const nias = await offers(NIA, "Clean product photos with a phone", null, METHOD, WISH);
  await comes(NIA); await now(NIA, nias);
  await answer(NIA, "offer", "no");
  const no = await now(NIA, nias), still = await card(nias);
  check("after a no it stays as it is, and she isn't asked again", no.up && no.state === "on" && !no.asks.length && still?.status === "open" && still.terms.swap === WISH && !(await now(NIA, nias)).asks.length, [no, still]);
  await sql`UPDATE hive_cards SET status = 'closed' WHERE id = (SELECT card FROM buzzy_advocate_goals WHERE id = ${nias.id})`;
  const over = await now(NIA, nias);
  check("and once its time is over it doesn't go up again", !over.up && over.state === "stopped" && !over.asks.length, over);

  // She stops it, or changes the words, while the question waits: then there is nothing to answer any more.
  const IDA = await person("ida_wish", "Ida Brun");
  await freshPasses();
  const own = await offers(IDA, "Clean product photos with a phone", null, METHOD, WISH);
  await comes(IDA); await now(IDA, own);
  const one = (await asks(IDA)).length;
  await A.stopGoal(sql, IDA, own.id);
  check("stopped while the question waits: the question goes too", one === 1 && !(await asks(IDA)).length, await asks(IDA));

  // What they had before they named it isn't what they meant, and what helped only a little is still looked for.
  const ODA = await person("oda_wish", "Oda Winther"), LIV = await person("liv_wish", "Liv Aster");
  await comes(ODA); await sql`UPDATE buzzy_skills SET created_at = now() - interval '1 day' WHERE user_id = ${ODA}`;
  await freshPasses();
  const [had, half] = [await offers(ODA, "Clean product photos with a phone", null, METHOD, WISH), await offers(LIV, "Clean product photos with a phone", null, METHOD, WISH)];
  check("something like it that they had already changes nothing", (await now(ODA, had)).up && !(await asks(ODA)).length, await now(ODA, had));
  await post(LIV, { side: "need", words: WISH });
  await round(LIV); await comes(LIV);
  const looks = await now(LIV, half);
  check("while they still look for it, it stays as it is", looks.up && looks.state === "on" && !looks.asks.some((x) => x.category === "offer"), looks);

  // They agreed on a swap and the other side never put anything in. The same swap isn't gone for again. The same thing for free is: it may only be that they had got what they wanted elsewhere.
  const PAM = await person("pam_never", "Pam Orlow");
  await freshPasses();
  const mine = await offers(PAM, "Clean product photos with a phone", null);
  await post(PAM, { side: "need", words: WISH, swap: mine.title }); await round(PAM);
  const need = (await A.goalsOf(sql, PAM, ["on"])).find((x) => x.side === "need")!;
  const writes = (back: { nothing: true } | ReturnType<typeof goods>) => REX.write(need.card!, "I have what you need.", { host: back, caller: goods(WISH, "Five steps with checks") });
  const first = await writes(goods(mine.title));
  await round(PAM); await answer(PAM, "swap"); await round(PAM);
  const agreed = (await REX.hive.talk(first.mask, first.id)).talk.status;
  await REX.hive.close(first.mask, first.id);
  await round(PAM);
  const second = await writes(goods(mine.title));
  await round(PAM);
  check("a swap that never came isn't gone for a second time", agreed === "dealt" && (await REX.hive.talk(second.mask, second.id)).talk.status === "closed" && !(await asks(PAM)).length, [agreed, await asks(PAM)]);
  const third = await writes({ nothing: true });
  await round(PAM); await round(PAM);
  check("the same thing for free is", (await REX.hive.talk(third.mask, third.id)).talk.status === "talking" && (await asks(PAM)).some((x) => x.category === "take_free"), [(await REX.hive.talk(third.mask, third.id)).messages.at(-1), await asks(PAM)]);
  await answer(PAM, "take_free"); await round(PAM);
  await REX.hive.close(third.mask, third.id);
  await round(PAM);
  const fourth = await writes({ nothing: true });
  await round(PAM); await round(PAM);
  check("but not when that never came either", (await REX.hive.talk(fourth.mask, fourth.id)).talk.status === "closed" && !(await asks(PAM)).length, await asks(PAM));

  // Bea would rather keep hers. That is a no to the swap, and not to the same thing for nothing: in the same talk, or on a card later.
  for (const where of ["in the same talk", "on a card"] as const) {
    const BEA = await person(where === "on a card" ? "bea_free2" : "bea_free1", "Bea Holm"), HERS = "Cutting out backgrounds", IT = "Clean product photos with a phone";
    await freshPasses();
    await saveSkill(sql, BEA, { title: HERS, about: "How I cut things out", body: CUTTING, source: "yours", topic: "pictures", words: "photo cut" });
    await post(BEA, { side: "need", words: IT }); await round(BEA);
    const wants = (await A.goalsOf(sql, BEA, ["on"]))[0]!;
    const t = await REX.write(wants.card!, "I have that. Yours for mine?", { host: goods(HERS), caller: goods(IT, "Light, angle and background in five steps") });
    await round(BEA);
    if (where === "in the same talk") {
      await REX.hive.offer(t.mask, t.id, { host: { nothing: true }, caller: goods(IT, "Light, angle and background in five steps") }, "My person gives it away for nothing now.");
      await answer(BEA, "swap", "no");
      for (let i = 0; i < 3; i += 1) await round(BEA);
    } else {
      await answer(BEA, "swap", "no"); await round(BEA); await freshPasses();
      await REX.hive.putUp(S.newMask(), await S.takePasses(sql, REX.id, REX.hive, 3), { side: "have", kind: "skill", topic: "pictures", title: IT, body: "Light, angle and background in five steps", tags: ["photo"], terms: { free: true, honey: null, swap: null, open: false } });
      for (let i = 0; i < 4; i += 1) { await freshPasses(); await sql`UPDATE buzzy_advocate_goals SET looked_at = NULL WHERE user_id = ${BEA}`; await round(BEA); }
    }
    const wrote = (await sql<{ n: number }>`SELECT count(*) AS n FROM buzzy_advocate_talks WHERE user_id = ${BEA} AND you = 'caller'`)[0]!.n;
    check(`she said no to giving hers for it, and then it is free ${where}: her BeeZilla goes after it`, where === "on a card" ? Number(wrote) === 1 : (await asks(BEA)).some((a) => a.category === "take_free"), [await asks(BEA), wrote]);
    await A.stopGoal(sql, BEA, wants.id); await sql`UPDATE hive_cards SET status = 'closed' WHERE title = ${IT}`;
  }

  // Whoever offered it has left without a word, and nobody can see that yet (takesAlong in src/lib/hive/server.ts; when nothing waits a talk ends at once, so it is marked here by hand).
  const UMA = await person("uma_gone", "Uma Brandt");
  await freshPasses();
  await post(UMA, { side: "need", words: WISH }); await round(UMA);
  const hers = (await A.goalsOf(sql, UMA, ["on"]))[0]!;
  const gone = await REX.write(hers.card!, "I have what you need.", { host: { nothing: true }, caller: goods(WISH, "Five steps with checks") });
  await round(UMA); await round(UMA);
  await sql`UPDATE hive_talks SET offer = -offer WHERE id = ${gone.id}`;
  const took = await answer(UMA, "take_free");
  await round(UMA); await round(UMA);
  const told = await sql<{ what: string; says: string }>`SELECT what, says FROM buzzy_advocate_log WHERE user_id = ${UMA} ORDER BY id`, on = (await A.goalById(sql, UMA, hers.id))!;
  check("a yes to what has just gone: they hear it, once, and it is still looked for", !!took && told.filter((l) => l.what === "too_late" && l.says === `You said yes to “${on.title}”, but the talk had ended by then.`).length === 1
    && !told.some((l) => l.what === "agreed") && on.state === "on", [told.slice(-3), on.state]);
  process.env.BZ_HIVE_HONEY = "on";
}
await end(/Wes|Harlan|Tom\b|Avery|Ivy|Marlowe|Nedra|Falk|Nia\b|Sorel|Ida\b|Brun\b|Winther|Aster|Pam\b|Orlow|Uma\b|Brandt|Bea\b|Holm|people\.example/);
