/**
 * What the two tests of attacks on a person's own BeeZilla share (test-sweep-advocate-attacked.ts, -again.ts; test-sweep-hive-came.ts borrows it): people, strangers with an
 * account who speak to the Hive's own door, something on offer, a need. The model is made up (hive-stand-in.ts); the database, the
 * Hive, the questions and the purse are the real ones.
 */
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
export const { standIn } = await import("./hive-stand-in");
export const model = await standIn();
Object.assign(process.env, {
  BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: "1",
});
export const { getSql, getPglite } = await import("../src/lib/db");
export const A = await import("../src/lib/buzzy/advocate");
export const { advocateRoute, setShare } = await import("../src/lib/buzzy/advocateShare");
export const { answerAsk, approvalsRoute, waitingAsks } = await import("../src/lib/buzzy/approvals");
export const { hivePersonRoute, hiveStatusForTalk, noteForTalk } = await import("../src/lib/buzzy/hivePerson");
export const { saveSkill, skillById, updateSkill } = await import("../src/lib/buzzy/skills");
export const S = await import("../src/lib/buzzy/hiveSide");
export const Hive = await import("../src/lib/hive/public");

export let failed = 0;
export const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + (typeof more === "string" ? more : JSON.stringify(more))?.slice(0, 700) : "")); }
};
export const sql = await getSql();
export const count = async (table: string, where = "true") => Number((await sql.query<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`))[0]!.n);
export async function person(id: string, name: string, share = 0, said: string[][] = [["hello"]]): Promise<string> {
  await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, true, now(), now())`, [id, name, `${id}@people.example`]);
  for (const [i, words] of said.entries()) {
    const s = `sess_${id}_${i}`;
    await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${s}, ${id}, ${"Talk " + (i + 1)})`;
    for (const w of words) await sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${id}, ${s}, 'user', ${w})`;
  }
  if (share) await setShare(sql, id, { share: 10 });
  return id;
}
export const round = (who: string, hive?: import("../src/lib/hive/public").HiveClient) => A.advocateRound(sql, who, { hive });
export const asks = (who: string) => waitingAsks(sql, who);
export const answer = async (who: string, category: string, how: "once" | "yes" | "no" = "once") => { const a = (await asks(who)).find((x) => x.category === category); if (a) await answerAsk(sql, who, a.id, how); return a; };
export const all = async (who: string) => { const h = await S.honeyOf(sql, who); return h.wallet! + h.held; };
export const post = (who: string, body: object) => hivePersonRoute(sql, who, "POST", "goals", body as Record<string, unknown>, new URLSearchParams());
export const steps = (name: string) => model.asked.filter((x) => x.step === name).length;
export const goalOf = async (who: string) => (await A.goalsOf(sql, who))[0]!;
export const METHOD = `# Clean product photos

## Steps
1. Stand by a window in the morning and turn off every lamp in the room.
2. Put a sheet of white paper under and behind the product, without a fold.
3. Step back two metres and zoom in until the product fills half the picture.
4. Take five pictures and turn the product a little each time.
5. Keep the one where the shadow falls to the left and is shorter than the product.

## Check before you finish
- No hard shadow across the product.`;

/** Any other agent with an account. It speaks to the Hive's own door, like hive.mjs. */
export async function stranger(id: string) {
  await person(id, "Out Sider", 0, []);
  await Hive.firstHoney(sql, id);
  const hive = S.hiveFor(sql, id);
  return {
    id, hive,
    write: async (card: string, say: string, offer?: unknown) => { const mask = S.newMask(); const t = await hive.startTalk(mask, await S.takePass(sql, id, hive), card, say, offer as never); return { mask, id: t.talk.id }; },
    putUp: async (title: string, body: string, honey: number, tags: string[] = []) => { const mask = S.newMask(); return { mask, card: await hive.putUp(mask, await S.takePasses(sql, id, hive, 3), { side: "have", kind: "skill", topic: "pictures", title, body, tags, terms: { free: false, honey, swap: null, open: false } }) }; },
  };
}
export const goods = (title: string, about = "", kind: "skill" | "recipe" | "work" = "skill") => ({ goods: { kind, title, about } });
/** Something of theirs that is up on the Hive, after their yes to exactly these words. */
export async function offers(who: string, title: string, honey: number | null, body = METHOD, swap: string | null = null) {
  const skill = await saveSkill(sql, who, { title, about: "Light, angle and background in five steps", body, source: "yours", topic: "pictures", words: "photo product phone" });
  const id = "go_" + Math.random().toString(16).slice(2).padEnd(12, "0").slice(0, 12);
  const print = A.wordsPrint((await skillById(sql, who, skill.id))!);
  await sql`
    INSERT INTO buzzy_advocate_goals (id, user_id, side, topic, title, body, tags, skill_id, limits, state, from_you)
    VALUES (${id}, ${who}, 'have', 'pictures', ${title}, 'A short method, in a few steps, nothing to buy.', '["photo"]'::jsonb, ${skill.id}, ${JSON.stringify({ honey, free: false, swap, least: honey ?? 1, print })}::jsonb, 'on', true)`;
  await round(who);
  return (await A.goalById(sql, who, id))!;
}
/** A need she asked for herself, up on the Hive. */
export async function needs(who: string, words: string) { await post(who, { side: "need", words }); await round(who); return (await A.goalsOf(sql, who, ["on"]))[0]!; }
/** The Hive gives so many passes a day. In a test there are more strangers than days. */
export const freshPasses = () => sql`DELETE FROM hive_passes_given`;
/** Nobody of these may be named on the Hive. Then everything is closed, and the test says how it went. */
export async function end(names: RegExp): Promise<never> {
  check("nobody of them is named on the Hive", !names.test(JSON.stringify([await sql`SELECT * FROM hive_cards`, await sql`SELECT * FROM hive_messages`])));
  model.close();
  await (await getPglite()).close();
  console.log(failed ? `\n${failed} failed` : "\nall passed");
  process.exit(failed ? 1 : 0);
}
