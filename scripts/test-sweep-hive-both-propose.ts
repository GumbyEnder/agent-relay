/**
 * Two people each need what the other one has, and both BeeZillas find that out on the same morning (new cards show for everybody at midnight). Then both propose the same swap,
 * each in the words of its own cards. In a real run (docs/evidence/hive-real-agents/run-19) one of them was asked twice about it within ten minutes: "Shall I propose
 * a swap: your rota for someone's posters?", yes, and then "Shall I swap your rota for posters?". One of the two proposals goes on, and one yes is enough for each.
 *
 * Run: npx tsx scripts/test-sweep-hive-both-propose.ts
 */
import { A, METHOD, answerAsk, asks, check, end, freshPasses, person, round, saveSkill, skillById, sql, model } from "./hive-attack-kit";
import { listSkills } from "../src/lib/buzzy/skills";

process.env.BZ_HIVE_HONEY = "off";
const ROTA = METHOD.replace(/Clean product photos/g, "A fair rota for helpers").replace("Stand by a window in the morning and turn off every lamp in the room", "Write down who had the late shifts last month");
const POSTERS = METHOD.replace(/Clean product photos/g, "Posters people can read").replace("Stand by a window in the morning and turn off every lamp in the room", "Take three words and one picture, and nothing else");
let n = 0;
async function moves(id: string, name: string, has: { title: string; body: string }, needs: { title: string; gives: string }) {
  await person(id, name, 10);
  const skill = await saveSkill(sql, id, { title: has.title, about: "Five steps with checks", body: has.body, source: "yours", topic: "planning", words: "" });
  const print = A.wordsPrint((await skillById(sql, id, skill.id))!);
  await sql`INSERT INTO buzzy_advocate_goals (id, user_id, side, topic, title, body, tags, skill_id, limits, state, from_you)
    VALUES (${"go_h_" + id}, ${id}, 'have', 'planning', ${has.title}, 'A short method, in a few steps.', '[]'::jsonb, ${skill.id}, ${JSON.stringify({ honey: null, free: false, swap: needs.title, least: 1, print })}::jsonb, 'on', true)`;
  await sql`INSERT INTO buzzy_advocate_goals (id, user_id, side, topic, title, body, tags, limits, state, from_you)
    VALUES (${"go_n_" + id}, ${id}, 'need', 'planning', ${needs.title}, 'I need a way to do this.', '[]'::jsonb, ${JSON.stringify({ honey: null, free: true, swap: needs.gives })}::jsonb, 'on', true)`;
  return id;
}
const asked = new Map<string, string[]>();
/** Everybody says yes to whatever is asked, and it is written down. */
const yes = async (id: string) => { for (const a of await asks(id)) { asked.set(id, [...(asked.get(id) ?? []), a.title]); await answerAsk(sql, id, a.id, "once"); } };
const got = async (id: string) => (await listSkills(sql, id)).filter((s) => s.source === "hive").length;

for (const first of ["ida", "tom"] as const) {
  n += 1;
  await freshPasses();
  const IDA = await moves(`ida_both_${n}`, "Ida Bergstrom", { title: "A fair volunteer rota using points for unpopular shifts", body: ROTA }, { title: "Posters that people can read from the road", gives: "A fair rota for volunteers, with points" });
  const TOM = await moves(`tom_both_${n}`, "Tom Achterberg", { title: "Posters people can read from across the road", body: POSTERS }, { title: "A fair way to make a rota for helpers", gives: "Posters people can read from across the road, three words" });
  const order = first === "ida" ? [IDA, TOM] : [TOM, IDA];
  // Everybody's cards are up before anybody looks around: new ones show for all at the same midnight.
  await sql`UPDATE buzzy_advocate_goals SET looked_at = now() WHERE user_id = ANY(${order})`;
  for (const id of order) { await round(id); await round(id); }
  await sql`UPDATE buzzy_advocate_goals SET looked_at = NULL WHERE user_id = ANY(${order})`;
  for (let i = 0; i < 16; i += 1) {
    await freshPasses();
    for (const id of order) await round(id);
    // Both say yes in the same quarter of an hour, after both were asked.
    if (i % 2) for (const id of order) await yes(id);
  }
  const about = (id: string) => (asked.get(id) ?? []).filter((q) => /swap/i.test(q));
  check(`${first} first: both have what they need, once`, (await got(IDA)) === 1 && (await got(TOM)) === 1, [await got(IDA), await got(TOM)]);
  check(`${first} first: each was asked once about the swap`, about(IDA).length === 1 && about(TOM).length === 1, [about(IDA), about(TOM)]);
  const deals = await sql<{ state: string }>`SELECT d.state FROM hive_deals d JOIN hive_talks t ON t.id = d.talk JOIN buzzy_advocate_talks b ON b.id = t.id WHERE b.user_id = ${IDA}`;
  check(`${first} first: one swap was agreed, and none called off`, deals.length === 1 && deals[0]!.state === "kept", deals);
  await sql`UPDATE hive_cards SET status = 'closed'`; await sql`UPDATE buzzy_advocate_goals SET state = 'stopped' WHERE state = 'on'`;
}
void model;
await end(/Ida\b|Bergstrom|Tom\b|Achterberg|people\.example/);
