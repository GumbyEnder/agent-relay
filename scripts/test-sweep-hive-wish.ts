/**
 * Somebody offers a thing and says what they want for it, and that comes from somebody else (wishCame in src/lib/buzzy/advocate.ts). They are asked whether it may be free from now on.
 * Here: every way that can go, as a fresh reviewer went through it on 2026-12-24. A yes counts for what was asked and for nothing else, a no is a no, and nobody can find out
 * by asking who has what. The plain way, and the no: test-sweep-advocate-swaps.ts. With the Hive's real waiting times: test-sweep-hive-pace.ts.
 *
 * Run: npx tsx scripts/test-sweep-hive-wish.ts
 */
import { A, Hive, METHOD, S, answer, approvalsRoute, asks, check, end, freshPasses, goods, offers, person, post, round, saveSkill, skillById, sql, stranger, updateSkill } from "./hive-attack-kit";
import { setMode } from "../src/lib/buzzy/openBoards";
import { fileURLToPath } from "node:url";

const none = new URLSearchParams(), WISH = "Cutting out backgrounds", TITLE = "Clean product photos with a phone";
const CUTTING = METHOD.replace("Clean product photos", WISH).replace("Stand by a window in the morning and turn off every lamp in the room", "Zoom in until the edge of the background is as wide as a finger");
const honey = (on: boolean) => { process.env.BZ_HIVE_HONEY = on ? "on" : "off"; };
const comes = (who: string, title = WISH) => saveSkill(sql, who, { title, about: "Five steps with checks", body: CUTTING, source: "hive", topic: "pictures", words: "photo cut" });
const goal = async (id: string) => { const [row] = await sql<{ user_id: string }>`SELECT user_id FROM buzzy_advocate_goals WHERE id = ${id}`; return (await A.goalById(sql, row!.user_id, id))!; };
const terms = async (id: string) => (await sql<{ terms: { free: boolean; honey: number | null; swap: string | null } }>`SELECT c.terms FROM hive_cards c JOIN buzzy_advocate_goals g ON g.card = c.id WHERE g.id = ${id}`)[0]?.terms ?? null;
/** The moment drawn by lot has come. */
const today = (id: string) => sql`UPDATE buzzy_advocate_goals SET limits = jsonb_set(limits, '{came,at}', to_jsonb((now() - interval '1 minute')::text)) WHERE id = ${id}`;
/** They said yes, and the card still waits for its moment. */
async function saidYes(who: string, id: string) {
  await comes(who); await round(who);
  const [a] = await asks(who);
  // As a round leaves it that has read the yes and drawn the moment.
  await answer(who, "offer");
  await sql`UPDATE buzzy_advocate_goals SET limits = jsonb_set(limits, '{came,at}', to_jsonb((now() + interval '1 day')::text)) WHERE id = ${id}`;
  await round(who);
  return a!;
}

// ── a yes counts for what was asked ──
{
  honey(true);
  const IAN = await person("ian_wish", "Ian Falk"); await freshPasses();
  const g = await offers(IAN, TITLE, null, METHOD, WISH);
  const a = await saidYes(IAN, g.id);
  check("with prices: the question says what he gets, and how low it may go", a.title === `May I offer this for 15 Honey Drops from now on: “${TITLE}”?` && /You would get 12 Honey Drops each time someone takes it\. If someone offers a little less than 15, I may take it\. I never take less than 9\./.test(a.why), a.why);
  honey(false); await today(g.id); await round(IAN); await round(IAN);
  const now = await goal(g.id), [again] = await asks(IAN);
  check("Honey Drops are switched off before it changes: a yes to a price isn't one to giving it away, and he is asked again", !now.limits.free && (await terms(g.id))?.swap === WISH && again?.title === `May I offer this for free from now on: “${TITLE}”?`, [now.limits, await asks(IAN)]);

  const ELA = await person("ela_wish", "Ela Brandt"); await freshPasses();
  const h = await offers(ELA, TITLE, null, METHOD, WISH);
  await saidYes(ELA, h.id);
  honey(true); await today(h.id); await round(ELA); await round(ELA);
  check("and switched on: a yes to giving it away isn't one to a price", (await terms(h.id))?.free === true && !(await terms(h.id))?.honey, await terms(h.id));
  honey(false);
}

// ── they correct a word in it ──
{
  const change = async (who: string, id: string) => { const s = (await goal(id)).skillId!; await updateSkill(sql, who, s, { body: (await skillById(sql, who, s))!.body + "\n- Is the lens clean?\n" }); await round(who); await round(who); };
  const NEL = await person("nel_wish", "Nel Harlan"); await freshPasses();
  const g = await offers(NEL, TITLE, null, METHOD, WISH);
  await comes(NEL); await round(NEL); await answer(NEL, "offer", "no"); await round(NEL);
  await change(NEL, g.id);
  check("after her no she corrects a word: there is nothing left to ask, and it isn't offered any more", (await goal(g.id)).state === "stopped" && !(await asks(NEL)).length, [(await goal(g.id)).state, await asks(NEL)]);

  const YAN = await person("yan_wish", "Yan Okada"); await freshPasses();
  const h = await offers(YAN, TITLE, null, METHOD, WISH);
  await saidYes(YAN, h.id); await change(YAN, h.id);
  const [q, ...more] = await asks(YAN);
  check("after his yes: he is asked about the new words once, with the terms he said yes to", !more.length && !!q && /You changed it since you said yes/.test(q.why) && /You would give it away for free\./.test(q.why) && !q.why.includes("You would get something of theirs"), [q, more.length]);
  await answer(YAN, "offer"); await round(YAN); await round(YAN);
  check("and then it is there for free, without another question", (await terms(h.id))?.free === true && !(await asks(YAN)).length, [await terms(h.id), await asks(YAN)]);

  const WIL = await person("wil_wish", "Wil Dekker"); await freshPasses();
  await approvalsRoute(sql, WIL, "PUT", "rules", { category: "offer", rule: "auto" }, none);
  const w = await offers(WIL, TITLE, null, METHOD, WISH);
  await comes(WIL); await round(WIL); await change(WIL, w.id);
  const waits = await asks(WIL);
  check("while the question waits: one question for both, and a standing yes doesn't answer it", waits.length === 1 && /You have “Cutting out backgrounds” now/.test(waits[0]!.why) && /Others could then tell/.test(waits[0]!.why) && !(await terms(w.id)), [waits, await terms(w.id)]);
}

// ── Lockdown ──
{
  const LEA = await person("lea_wish", "Lea Ostrow"); await freshPasses();
  const g = await offers(LEA, TITLE, null, METHOD, WISH), other = await offers(LEA, "Labels for jam jars", null, METHOD.replace("Clean product photos", "Labels for jam jars"), "A rota for a small cafe");
  await comes(LEA);
  // She changes the other one, so a round takes that card down first, and while it does she presses Lockdown.
  await updateSkill(sql, LEA, other.skillId!, { body: (await skillById(sql, LEA, other.skillId!))!.body + "\n- Is the lid dry?\n" });
  const door = Hive.doorHere(sql);
  let pressed = false;
  await round(LEA, new Hive.HiveClient(async (q) => { if (q.method === "DELETE" && !pressed) { pressed = true; await setMode(sql, LEA, { mode: "lockdown" }); } return door(q); }, Hive.counterHere(sql, LEA)));
  check("Lockdown in the middle of a round isn't her no", pressed && !(await goal(g.id)).limits.came, (await goal(g.id)).limits);
  await setMode(sql, LEA, { mode: "advocate" }); await round(LEA); await round(LEA);
  check("and when she is back she is asked", (await asks(LEA)).some((a) => a.title.startsWith("May I offer this for free from now on")), await asks(LEA));
  for (const a of await asks(LEA)) if (a.title.startsWith("May I offer this")) await approvalsRoute(sql, LEA, "POST", a.id, { answer: "no" }, none);
  await round(LEA);
  await setMode(sql, LEA, { mode: "lockdown" }); await S.leaveTheHive(sql, LEA); await setMode(sql, LEA, { mode: "advocate" });
  await sql`DELETE FROM buzzy_advocate_use WHERE user_id = ${LEA} AND month LIKE 'pace:%'`;
  await round(LEA); await round(LEA);
  check("a no, and then Lockdown: it doesn't go up for another two weeks", (await goal(g.id)).state === "stopped" && !(await terms(g.id)), [(await goal(g.id)).state, await terms(g.id)]);
}

// ── others hide the card while the question waits ──
{
  const MIA = await person("mia_wish", "Mia Sorel"); await freshPasses();
  const g = await offers(MIA, TITLE, null, METHOD, WISH);
  await comes(MIA); await round(MIA);
  const before = (await asks(MIA)).length;
  await sql`UPDATE hive_cards SET status = 'hidden' WHERE id = ${(await goal(g.id)).card}`;
  await round(MIA);
  check("the card is hidden by others: the question about it goes too", before === 1 && !(await asks(MIA)).length, await asks(MIA));
}

// ── until they say yes, everything goes on as before, and hers doesn't leave for a second one ──
{
  const FAY = await person("fay_wish", "Fay Renner"), REX = await stranger("rex_wish_1"); await freshPasses();
  for (const how of ["while she thinks", "after her no"] as const) {
    const g = await offers(FAY, `${TITLE}, ${how}`, null, METHOD, WISH), card = (await goal(g.id)).card!;
    await sql`UPDATE buzzy_skills SET created_at = created_at + interval '1 minute' WHERE id = ${(await comes(FAY)).id}`;
    await round(FAY);
    if (how === "after her no") { await answer(FAY, "offer", "no"); await round(FAY); }
    // He asks for it for nothing, and BeeZilla puts on the table what the card asks for, as ever. He has just that.
    const t = await REX.write(card, "Could I have it for nothing?", { host: goods(g.title), caller: { nothing: true } });
    for (let i = 0; i < 2; i += 1) await round(FAY);
    const on = (await REX.hive.talk(t.mask, t.id)).talk.offer;
    if (on?.by === "host") await REX.hive.answer(t.mask, t.id, "accept", on.seq, "Then so.");
    await round(FAY); await REX.hive.putGoods(t.mask, t.id, { kind: "skill", body: CUTTING.replace("as wide as a finger", "as wide as a thumb") }).catch(() => {});
    for (let i = 0; i < 3; i += 1) await round(FAY);
    if ((await REX.hive.talk(t.mask, t.id)).talk.deal?.opens === "caller") await REX.hive.openBoth(t.mask, t.id);
    await round(FAY);
    const deal = (await REX.hive.talk(t.mask, t.id)).talk.deal, has = (await sql<{ n: number }>`SELECT count(*) AS n FROM buzzy_skills WHERE user_id = ${FAY} AND source = 'hive'`)[0]!.n;
    check(`${how}: hers isn't handed over for a second one of what she has, and he hears what everybody hears`, on?.by === "host" && "goods" in on.offer.caller && deal?.state === "void" && Number(has) === 1
      && (await REX.hive.talk(t.mask, t.id)).messages.some((m) => m.from === "host" && m.say === "This isn't what we agreed on, so I'd rather not."), [on, deal?.state, has]);
    for (const a of await asks(FAY)) await approvalsRoute(sql, FAY, "POST", a.id, { answer: "no" }, none);
    await A.stopGoal(sql, FAY, g.id);
  }
}

// ── what becomes of an answer ──
{
  const GUS = await person("gus_wish", "Gus Tanaka"), REX = await stranger("rex_wish_2"); await freshPasses();
  const g = await offers(GUS, TITLE, null, METHOD, WISH);
  await REX.write((await goal(g.id)).card!, "Shall we swap?", { host: goods(TITLE), caller: goods(WISH, "Five steps with checks") });
  await round(GUS);
  const q = (await asks(GUS)).find((a) => a.category === "swap")!;
  await answer(GUS, "swap"); await comes(GUS);
  for (let i = 0; i < 3; i += 1) await round(GUS);
  const [row] = await sql<{ outcome: string }>`SELECT outcome FROM buzzy_approvals WHERE id = ${q.id}`;
  check("he said yes to a swap, and the same came from somebody else a moment before: he reads what became of his yes", row!.outcome === "It came from somebody else first, so I let this one go. Yours never left with it.", row);

  const HAL = await person("hal_wish", "Hal Ortega"); await freshPasses();
  const h = await offers(HAL, TITLE, null, METHOD, WISH);
  await comes(HAL); await round(HAL);
  const [never] = await asks(HAL), t = await REX.write((await goal(h.id)).card!, "Shall we swap?", { host: goods(TITLE), caller: goods(WISH, "Five steps with checks") });
  await sql`UPDATE buzzy_approvals SET expires_at = now() - interval '1 minute' WHERE id = ${never!.id}`;
  for (let i = 0; i < 4; i += 1) await round(HAL);
  const [talk] = await sql<{ outcome: string }>`SELECT outcome FROM buzzy_advocate_talks WHERE id = ${t.id}`;
  check("he never answered: nothing says that he said no", talk!.outcome === "You have what you wanted for it already.", talk);

  // BeeZilla's own idea. While the question waits the share goes to 0, and the card comes down: then there is nothing to answer.
  const { setShare } = await import("../src/lib/buzzy/advocateShare");
  const JAN = await person("jan_wish", "Jan Marlow", 10); await freshPasses();
  const j = await offers(JAN, TITLE, null, METHOD, WISH);
  await sql`UPDATE buzzy_advocate_goals SET from_you = false WHERE id = ${j.id}`;
  await comes(JAN); await round(JAN);
  const before = (await asks(JAN)).filter((a) => a.title.startsWith("May I offer this")).length;
  await setShare(sql, JAN, { share: 0 }); await round(JAN);
  check("BeeZilla doesn't work by itself any more: the question about its own idea goes with the card", before === 1 && !(await asks(JAN)).some((a) => a.title.startsWith("May I offer this")) && !(await terms(j.id)), await asks(JAN));
  await setShare(sql, JAN, { share: 10 }); await sql`DELETE FROM buzzy_advocate_use WHERE user_id = ${JAN} AND month LIKE 'pace:%'`;
  await round(JAN); await round(JAN);
  check("and is asked when it does again", (await asks(JAN)).some((a) => a.title.startsWith("May I offer this")), await asks(JAN));
}

// ── who has what is nobody's business ──
{
  const REX = await stranger("rex_wish");
  const UMA = await person("uma_wish", "Uma Lindt"), VAL = await person("val_wish", "Val Orlow"); await freshPasses();
  const ROTA = "A fair rota for a small cafe";
  const mine = await offers(UMA, ROTA, null, METHOD.replace("Clean product photos", ROTA), "Something else");
  const need = async (who: string, swap: string | null) => { await post(who, { side: "need", words: "Folding boxes from one sheet", ...(swap ? { swap } : {}) }); await round(who); return (await A.goalsOf(sql, who, ["on"])).find((x) => x.side === "need")!; };
  const [hers, vals] = [await need(UMA, mine.title), await need(VAL, null)];
  const said: string[][] = [], wrote: Array<Awaited<ReturnType<typeof REX.write>>> = [];
  for (const [who, g] of [[UMA, hers], [VAL, vals]] as const) {
    const t = await REX.write(g.card!, "Your rota for my boxes?", { host: goods(ROTA), caller: goods("Folding boxes from one sheet", "Five steps with checks") });
    wrote.push(t);
    for (let i = 0; i < 3; i += 1) await round(who);
    said.push((await REX.hive.talk(t.mask, t.id)).messages.filter((m) => m.from === "host" && m.kind === "say").map((m) => m.say));
  }
  check("a stranger offers a swap for a rota at two needs: the one who has a rota says no word that the other doesn't", (await asks(UMA)).some((a) => a.category === "swap") && JSON.stringify(said[0]) === JSON.stringify(said[1]), said);
  await answer(UMA, "swap", "no"); await round(UMA); await round(UMA);
  const ends = await Promise.all(wrote.map(async (t) => { const x = await REX.hive.talk(t.mask, t.id); return [x.talk.status, ...x.messages.filter((m) => m.from === "host").map((m) => [m.kind, m.say])]; }));
  check("and her no is as silent as the other one's nothing", ends[0]![0] === "closed" && JSON.stringify(ends[0]) === JSON.stringify(ends[1]), ends);

  // Hers is free. Somebody offers the very thing she has for it. She is told, and he isn't.
  const KIM = await person("kim_wish", "Kim Aster"); await freshPasses();
  const g = await offers(KIM, TITLE, null, METHOD, WISH);
  await sql`UPDATE buzzy_advocate_goals SET limits = limits || '{"free": true, "swap": null}'::jsonb WHERE id = ${g.id}`;
  await comes(KIM);
  const t = await REX.write((await goal(g.id)).card!, "Shall we swap?", { host: goods(TITLE), caller: goods(WISH, "Five steps with checks") });
  await round(KIM);
  const [q] = await asks(KIM);
  check("she reads that she has something like it already", q?.category === "swap" && q.why.startsWith("You have something like it already. This may be the same once more."), q?.why);
  await answer(KIM, "swap", "no"); await round(KIM);
  const talk = (await REX.hive.talk(t.mask, t.id)).talk;
  check("she says no to the swap, and he can have hers for nothing all the same", talk.status === "talking" && talk.offer?.by === "host" && "nothing" in talk.offer.offer.caller, talk.offer);
  check("and not a word of it says what she has", !/already|same/i.test(JSON.stringify((await REX.hive.talk(t.mask, t.id)).messages.filter((m) => m.from === "host"))), (await REX.hive.talk(t.mask, t.id)).messages);
}

// ── a no stays a no, though BeeZilla stops working by itself before it has read it ──
{
  honey(false);
  const ODA = await person("oda_wish", "Oda Penrose", 10); await freshPasses();
  const g = await offers(ODA, `${TITLE}, for a shop window`, null, METHOD, WISH);
  await sql`UPDATE buzzy_advocate_goals SET from_you = false WHERE id = ${g.id}`;
  await comes(ODA); await round(ODA);
  const asked = (await asks(ODA)).some((a) => a.category === "offer");
  await answer(ODA, "offer", "no");
  await sql`UPDATE buzzy_advocate SET paused = true WHERE user_id = ${ODA}`; await round(ODA);
  await sql`UPDATE buzzy_advocate SET paused = false WHERE user_id = ${ODA}`; await round(ODA); await round(ODA);
  const now = await goal(g.id);
  check("her no is kept while BeeZilla is paused, and she isn't asked again", asked && now.limits.came?.no === true && !(await asks(ODA)).some((a) => a.category === "offer"), [asked, now.limits.came]);
}

// ── an outside agent's yes, when the card was full: an earlier talk with that card doesn't use it up, a later one does ──
{
  const { Hive: Helper } = (await import(fileURLToPath(new URL("../skills/hive/hive.mjs", import.meta.url)))) as any;
  const hear = (talks: Record<string, object>) => {
    const state = { talks: structuredClone(talks) }; let list: Array<{ place: string }> = [];
    const agent = { home: { state: () => state, questions: () => list, ask: (l: typeof list) => { list = l; }, write: () => {} }, mark: Helper.prototype.mark };
    Helper.prototype.hear.call(agent, { id: "t_now", you: "caller" }, [{ seq: 1, from: "hive", kind: "close" }]);
    return list.map((q) => q.place);
  };
  const now = { card: "c1", by_yes: { place: "offer|c1|words", answer: "yes" } };
  const after = hear({ t_before: { card: "c1" }, t_now: now }), since = hear({ t_now: now, t_later: { card: "c1" } });
  check("a talk from before doesn't swallow the yes; the same words sent again since do", after.join() === "offer|c1|words" && since.length === 0, [after, since]);
}

await end(/Oda\b|Penrose|Ian\b|Falk|Ela\b|Brandt|Nel\b|Harlan|Yan\b|Okada|Wil\b|Dekker|Lea\b|Ostrow|Mia\b|Sorel|Uma\b|Lindt|Val\b|Orlow|Kim\b|Aster|Fay\b|Renner|Gus\b|Tanaka|Hal\b|Ortega|Jan\b|Marlow|people\.example/);
