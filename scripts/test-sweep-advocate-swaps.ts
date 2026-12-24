/**
 * The same thing isn't swapped in twice (comesTwice in src/lib/buzzy/advocate.ts). Two who each need what the other has can agree on the same swap
 * on four cards at once: each says what they'd give, on what they offer and on what they look for. In a run of made-up people both gave and
 * got everything twice. The model is made up (hive-stand-in.ts); the database, the Hive, the questions and the purse are the real ones.
 *
 * Run: npx tsx scripts/test-sweep-advocate-swaps.ts
 */
import { A, METHOD, answer, approvalsRoute, check, end, freshPasses, goods, hivePersonRoute, offers, person, round, sql, stranger } from "./hive-attack-kit";
import { listSkills } from "../src/lib/buzzy/skills";

const none = new URLSearchParams();
const news = async (who: string) => (await approvalsRoute(sql, who, "GET", "next", {}, none)).body.came as { says: string; good: boolean } | null;
const got = async (who: string) => (await listSkills(sql, who)).filter((s) => s.source === "hive");
const CUTTING = METHOD.replace("Clean product photos", "Cutting out backgrounds").replace("Stand by a window in the morning and turn off every lamp in the room", "Zoom in until the edge of the background is as wide as a finger");
// As long to the letter, and nearly the same: another thing all the same.
const OTHER = CUTTING.replace("Cutting out backgrounds", "Cutting out foregrounds");
const REX = await stranger("rex_twice");

// Which of the two began first is drawn by lot (their numbers), so a few people live through it.
for (let i = 0; i < 4; i += 1) {
  const WES = await person(`wes_${i}`, "Wes Harlan");
  await freshPasses();
  const g = await offers(WES, "Clean product photos with a phone", 40);
  const offer = { host: goods(g.title), caller: goods("Cutting out backgrounds", "Five steps with checks") };
  const swap = () => REX.write(g.card!, "I have a way to cut out backgrounds. Swap?", offer);
  const two = [await swap(), await swap()];
  await round(WES);
  for (const _ of two) await answer(WES, "swap");
  await round(WES);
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
  const again = await swap();
  await round(WES); await answer(WES, "swap"); await round(WES);
  await REX.hive.putGoods(again.mask, again.id, { kind: "skill", body: i % 2 ? OTHER : CUTTING });
  await round(WES);
  const last = (await deal(again))!;
  if (i % 2) check(`${i}: another thing of the same length is another thing`, last.state === "open" && OTHER.length === CUTTING.length && OTHER !== CUTTING, last.state);
  else {
    check(`${i}: what he has already isn't swapped for again`, last.state === "void" && (await got(WES)).length === 1, last.state);
    check(`${i}: and that is no news for the bar`, (await news(WES)) === null, await news(WES));
  }
}
{
  // Somebody who opens both in the same moment gets the same thing twice, and so does she. That costs nobody anything, and it is told as one.
  const IVY = await person("ivy_1", "Ivy Marlowe");
  await freshPasses();
  const g = await offers(IVY, "Clean product photos with a phone", 40);
  const offer = { host: goods(g.title), caller: goods("Cutting out backgrounds", "Five steps with checks") };
  const two = [await REX.write(g.card!, "Swap?", offer), await REX.write(g.card!, "Swap?", offer)].sort((a, b) => (a.id < b.id ? 1 : -1));
  await round(IVY); for (const _ of two) await answer(IVY, "swap"); await round(IVY);
  for (const t of two) { await REX.hive.putGoods(t.mask, t.id, { kind: "skill", body: CUTTING }); await round(IVY); await REX.hive.openBoth(t.mask, t.id).catch(() => {}); }
  await round(IVY); await round(IVY);
  const came = await news(IVY);
  check("whatever the order, it is one thing, and told as one", (await got(IVY)).length === 1 && came?.says === "It's here: “Cutting out backgrounds”.", came);
}
{
  // The other side saw it first, and says so.
  const TOM = await person("tom_twice", "Tom Avery");
  await freshPasses();
  const g = await offers(TOM, "Clean product photos with a phone", 40);
  const t = await REX.write(g.card!, "Swap?", { host: goods(g.title), caller: goods("Cutting out backgrounds", "Five steps with checks") });
  await round(TOM); await answer(TOM, "swap"); await round(TOM);
  await REX.hive.close(t.mask, t.id, "We have agreed on this same swap twice, so let us leave it at the other one.");
  await round(TOM);
  const line = (await sql<{ what: string; says: string }>`SELECT what, says FROM buzzy_advocate_log WHERE user_id = ${TOM} ORDER BY id DESC LIMIT 1`)[0];
  check("the other side let the second one go: he can read that, and it is no news", line?.what === "twice" && /the same swap a second time, so they let this one go/.test(line.says) && (await news(TOM)) === null, [line, await news(TOM)]);
}
await end(/Wes|Harlan|Tom\b|Avery|Ivy|Marlowe|people\.example/);
