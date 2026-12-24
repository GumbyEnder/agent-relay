/**
 * Loose ends that a fresh reviewer showed on 2026-12-24, each on the real app code with a made-up model (hive-stand-in.ts): a question that outlives its
 * talk, two different swaps called one, one card asked about twice, a busy card tried for ever, somebody else's no gone round, and what is said meanwhile.
 *
 * Run: npx tsx scripts/test-sweep-hive-loose-ends.ts
 */
import { A, Hive, METHOD, S, all, answer, approvalsRoute, asks, check, end, freshPasses, goods, hivePersonRoute, hiveStatusForTalk, needs, offers, person, round, saveSkill, skillById, sql, stranger, model } from "./hive-attack-kit";

const none = new URLSearchParams();
const REX = await stranger("rex_ends"), CROWD = await stranger("crowd_ends"), HAL = await stranger("hal_ends");
const news = async (who: string) => (await approvalsRoute(sql, who, "GET", "next", {}, none)).body.came as { says: string; good: boolean } | null;
const log = async (who: string) => sql<{ what: string; says: string }>`SELECT what, says FROM buzzy_advocate_log WHERE user_id = ${who} ORDER BY id`;
/** The Hive ends a talk to make room for others, as makeRoom does (hive/server.ts). */
const lotFallsOn = async (where: string, value: string) => {
  for (const t of await sql.query<{ id: string; seq: number }>(`SELECT id, seq FROM hive_talks WHERE ${where} = $1 AND status = 'talking'`, [value])) {
    await sql`INSERT INTO hive_messages (talk, seq, sender, kind, say) VALUES (${t.id}, ${Number(t.seq) + 1}, 'hive', 'close', 'This card had more talks than it can hold.')`;
    await sql`UPDATE hive_talks SET status = 'closed', seq = seq + 1, offer = 0 WHERE id = ${t.id}`;
  }
};
/** Forty talks on a card, which its side has answered. */
const fill = async (card: string, host: string) => {
  for (let i = 0; i < Hive.LIMITS.talksPerCard; i += 1) {
    const id = "ht_" + "7".repeat(16) + String(i).padStart(8, "0");
    await sql`INSERT INTO hive_talks (id, card, host, caller, seq, moved) VALUES (${id}, ${card}, ${host}, ${"many" + i}, 2, date_trunc('hour', now()))`;
    await sql`INSERT INTO hive_messages (talk, seq, sender, kind, say) VALUES (${id}, 1, 'caller', 'say', 'Is it still free?'), (${id}, 2, 'host', 'say', 'It is.')`;
  }
};

// ── a question, and the talk it is about ──
for (const [who, first] of [["pia_ends", false], ["pia_ends2", true]] as const) {
  await person(who, "Pia Lund");
  await freshPasses();
  const g = await offers(who, "Clean product photos with a phone", 40);
  const t = await REX.write(g.card!, "I have a way to cut out backgrounds. Swap?", { host: goods(g.title), caller: goods("Cutting out backgrounds", "Five steps with checks") });
  await round(who);
  const asked = (await asks(who)).length;
  if (first) await answer(who, "swap");
  await lotFallsOn("id", t.id);
  await round(who); await round(who);
  const lines = await log(who);
  if (first) check("she had said yes, and then the card was full: she hears that it came too late", asked === 1 && lines.some((l) => l.what === "too_late" && l.says === "You said yes to “Clean product photos with a phone”, but the talk had ended by then."), lines.slice(-2));
  else check("the talk made room for others while she thinks: the question about it goes with it", asked === 1 && !(await asks(who)).length, await asks(who));
}
{
  // So that this hardly ever happens, whoever wrote hears one word while the person thinks: a talk its side has answered keeps its place.
  const PIP = await person("pip_ends", "Pip Lund");
  await freshPasses();
  const g = await offers(PIP, "Clean product photos with a phone", 40);
  const t = await REX.write(g.card!, "I have a way to cut out backgrounds. Swap?", { host: goods(g.title), caller: goods("Cutting out backgrounds", "Five steps with checks") });
  await round(PIP); await round(PIP); await round(PIP);
  const said = (await REX.hive.talk(t.mask, t.id)).messages.filter((m) => m.from === "host");
  check("whoever wrote hears one word while the person is asked, and only one", said.length === 1 && said[0]!.say === "Thank you. I'm asking my person, and I come back to you." && (await asks(PIP)).length === 1, said);
  for (let i = 0; i < 90; i += 1) { if (i % 20 === 0) await freshPasses(); await CROWD.write(g.card!, "Hello, is this one still there?").catch((e: { code?: string }) => { if (e.code !== "busy_card") throw e; }); }
  await answer(PIP, "swap"); await round(PIP);
  check("so it is still there when ninety others came meanwhile, and the yes counts", (await REX.hive.talk(t.mask, t.id)).talk.status === "dealt", (await REX.hive.talk(t.mask, t.id)).talk.status);
}

// ── two different swaps for one thing ──
{
  const TOM = await person("tom_ends", "Tom Avery"), MAX = await stranger("max_ends");
  await freshPasses();
  const g = await offers(TOM, "Clean product photos with a phone", 40);
  await REX.write(g.card!, "Backgrounds for your photos. Swap?", { host: goods(g.title), caller: goods("Cutting out backgrounds", "Five steps with checks") });
  const two = await MAX.write(g.card!, "My list for a market stall. Swap?", { host: goods(g.title), caller: goods("A packing list for a market stall", "Everything you need for a day outside, by box") });
  await round(TOM); for (let i = 0; i < 3; i += 1) { await answer(TOM, "swap"); await round(TOM); }
  await MAX.hive.close(two.mask, two.id, "Sorry, I'd rather keep my packing list.");
  await round(TOM);
  const last = (await log(TOM)).at(-1);
  check("one of two different swaps is called off: that is what he hears, and not that it was the same one twice", last?.what === "called_off" && !/a second time/.test(last.says) && (await news(TOM))?.good === false, [last, await news(TOM)]);
}

// ── "Ask about this one", pressed twice ──
{
  const BEA = await person("bea_ends", "Bea Tanaka");
  await Hive.firstHoney(sql, BEA);
  await freshPasses();
  const { mask, card } = await HAL.putUp("Clean product photos with a phone", "Light, angle and background in five steps.", 20, ["photo"]);
  const shown = (await HAL.hive.mine(mask)).card!, press = () => A.askAboutCard(sql, BEA, shown, "Does it work for plates, too?");
  const first = await press();
  await lotFallsOn("card", card.id); await round(BEA);
  await sql`UPDATE buzzy_advocate_goals SET created_at = created_at - interval '1 hour' WHERE user_id = ${BEA}`; await round(BEA);
  const waits = (await hiveStatusForTalk(sql, BEA)).lines.join(" ");
  check("while it waits to try again, that is what she hears", /So many are writing to them that nobody has read mine yet\. I try again in some hours\./.test(waits), waits);
  const second = await press();
  check("pressed once more meanwhile: it is on it already", first.ok && !second.ok && second.code === "already", second);
  await sql`UPDATE buzzy_advocate_talks SET updated_at = updated_at - interval '4 hours' WHERE user_id = ${BEA}`;
  await round(BEA); await round(BEA);
  for (const t of (await HAL.hive.mine(mask)).talks.filter((x) => x.status === "talking")) await HAL.hive.offer(mask, t.id, { host: goods("Clean product photos with a phone", "Light, angle and background in five steps."), caller: { honey: 20 } }, "Yes, it does. Here it is.");
  await round(BEA);
  const questions = await asks(BEA), before = await all(BEA);
  for (const _ of questions) await answer(BEA, "spend_honey");
  await round(BEA);
  for (const t of (await HAL.hive.mine(mask)).talks.filter((x) => x.status === "dealt")) await HAL.hive.putGoods(mask, t.id, { kind: "skill", body: METHOD });
  for (let i = 0; i < 3; i += 1) await round(BEA);
  check("so she is asked once, and pays once", questions.length === 1 && before - (await all(BEA)) === 20, [questions.length, before - (await all(BEA))]);
}

// ── every place on a card is taken by a talk that goes on ──
{
  const JUN = await person("jun_ends", "Jun Okada");
  await freshPasses();
  const mask = S.newMask();
  const card = await HAL.hive.putUp(mask, await S.takePasses(sql, HAL.id, HAL.hive, 3), { side: "have", kind: "skill", topic: "writing", title: "Short shop texts for handmade things", body: "Five steps. Free.", tags: ["shop"], terms: { free: true, honey: null, swap: null, open: false } });
  await fill(card.id, mask.mask);
  const shown = (await HAL.hive.mine(mask)).card!;
  const out = await A.askAboutCard(sql, JUN, shown);
  check("he asks about it, and hears that it is tried again later", out.ok && /there is no room, so I try again in a few hours/.test(out.says), out);
  const goal = async () => (await A.goalsOf(sql, JUN))[0]!, tried = async () => (await A.talksOf(sql, JUN)).length, steps = model.asked.length;
  for (let i = 0; i < 6; i += 1) await round(JUN);
  check("not again in every round", (await tried()) === 1 && (await goal()).state === "on", [await tried(), (await goal()).state]);
  await sql`UPDATE buzzy_advocate_goals SET created_at = created_at - interval '1 hour' WHERE user_id = ${JUN}`;
  for (let i = 0; i < 12; i += 1) { await freshPasses(); await sql`UPDATE buzzy_advocate_talks SET updated_at = updated_at - interval '4 hours' WHERE user_id = ${JUN}`; await round(JUN); }
  check("five times at most, and then he hears that it never got through", (await tried()) === 5 && (await goal()).state === "stopped" && (await goal()).outcome === A.NEVER_ROOM && model.asked.length - steps <= 6, [await tried(), (await goal()).state, (await goal()).outcome, model.asked.length - steps]);
}

// ── a piece for somebody whose card is full ──
{
  const WIM = await person("wim_ends", "Wim Dekker", 10);
  await freshPasses();
  const mask = S.newMask();
  const card = await HAL.hive.putUp(mask, await S.takePasses(sql, HAL.id, HAL.hive, 3), { side: "need", kind: "work", topic: "writing", title: "Ten lines for the board of a market stall", body: "Short lines that make people stop.", tags: [], terms: { free: false, honey: 20, swap: null, open: false } });
  const skill = await saveSkill(sql, WIM, { title: "Lines for a board", about: "Short lines that stop people", body: METHOD, source: "yours", topic: "writing", words: "lines board" });
  await sql`INSERT INTO buzzy_advocate_goals (id, user_id, side, kind, topic, title, body, tags, skill_id, limits, state, from_you, created_at)
    VALUES ('go_wim_ends', ${WIM}, 'have', 'work', 'writing', ${card.title}, ${card.body}, '[]'::jsonb, ${skill.id}, ${JSON.stringify({ honey: 20, free: false, swap: null, least: 12, only: card.id, card })}::jsonb, 'on', true, now() - interval '1 hour')`;
  await round(WIM); await lotFallsOn("card", card.id); await round(WIM);
  const says = (await hiveStatusForTalk(sql, WIM)).lines.join(" ");
  check("he isn't told that somebody has his offer when nobody has read it", /so many are writing to them that nobody has read it yet\. I try again in some hours\./.test(says) && !/waiting for their answer/.test(says), says);
}

// ── somebody else's no ──
{
  process.env.BZ_HIVE_HONEY = "off";
  const PAM = await person("pam_ends", "Pam Ortega", 10), QUIN = await person("quin_ends", "Quin Marlow");
  await freshPasses();
  model.next.set("card", [JSON.stringify({ topic: "writing", title: "Posters people can read from the road", body: "I need posters that can be read from a car.", tags: ["posters", "readable", "road", "signs"] })]);
  await needs(QUIN, "posters people can read from the road");
  const offered = async (id: string, title: string, about: string, fromYou: boolean) => {
    const k = await saveSkill(sql, PAM, { title, about, body: METHOD.replace("Clean product photos", title), source: "yours", topic: "writing", words: "posters road" });
    const print = A.wordsPrint((await skillById(sql, PAM, k.id))!);
    await sql`INSERT INTO buzzy_advocate_goals (id, user_id, side, topic, title, body, tags, skill_id, limits, state, from_you) VALUES (${id}, ${PAM}, 'have', 'writing', ${title}, ${about}, '["posters","readable","road","signs"]'::jsonb, ${k.id}, ${JSON.stringify({ honey: null, free: true, swap: null, least: 1, print })}::jsonb, 'on', ${fromYou})`;
  };
  await offered("go_pam_ends_b", "Posters that can be read from across the road", "Three words, one picture, and a check from the other side of the street", false);
  await round(PAM); await round(QUIN); await round(QUIN);
  const first = (await asks(QUIN)).length;
  await answer(QUIN, "take_free", "no"); await round(QUIN); await round(PAM);
  await offered("go_pam_ends_a", "A way to make posters people can read from the road", "How I make big posters: few words, thick letters, tried out from my own window", true);
  for (let i = 0; i < 2; i += 1) { await sql`UPDATE buzzy_advocate_goals SET looked_at = NULL WHERE user_id = ${PAM}`; await freshPasses(); await round(PAM); }
  await round(QUIN); await round(QUIN);
  check("Quin said no to Pam's method. When Pam offers it herself instead of her BeeZilla, Quin isn't asked again", first === 1 && !(await asks(QUIN)).length, [first, (await asks(QUIN)).map((a) => a.title)]);
  process.env.BZ_HIVE_HONEY = "on";
}
void hivePersonRoute;
await end(/Pia\b|Pip\b|Lund|Tom\b|Avery|Bea\b|Tanaka|Jun\b|Okada|Wim\b|Dekker|Pam\b|Ortega|Quin|Marlow|people\.example/);
