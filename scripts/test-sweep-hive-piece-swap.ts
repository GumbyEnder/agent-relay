/**
 * Somebody asks for one finished piece while Honey Drops are off. Nobody's BeeZilla makes one for nothing, so BeeZilla asks what
 * they would give for it (src/lib/buzzy/advocateSwaps.ts), and then the piece is made and swapped, from start to finish. The
 * database, the Hive and the approvals are the real ones; a stand-in model answers.
 *
 * Run: npx tsx scripts/test-sweep-hive-piece-swap.ts
 */
export {};
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef";
for (const k of ["BZ_RUNTIME", "BZ_HIVE_URL", "BZ_HIVE_KEY", "BZ_HIVE_HONEY", "BZ_ADMIN_EMAILS"]) delete process.env[k];
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, { BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: "1" });
const { getSql } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/advocate");
const { answerAsk, waitingAsks } = await import("../src/lib/buzzy/approvals");
const { setShare } = await import("../src/lib/buzzy/advocateShare");
const { swapKind, swapWords } = await import("../src/lib/buzzy/advocateGoods");
const { listSkills, saveSkill } = await import("../src/lib/buzzy/skills");
const { listBoardRecipes, saveBoardRecipe } = await import("../src/lib/buzzy/boardRecipes");
const { hiveStatusForTalk, noteForTalk } = await import("../src/lib/buzzy/hivePerson");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + (typeof more === "string" ? more : JSON.stringify(more)).slice(0, 900) : "")); }
};
const sql = await getSql();
async function person(id: string, skill?: { title: string; body: string }, share = 0): Promise<string> {
  await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, 'Quill Zanderby', $2, true, now(), now())`, [id, `${id}@people.example`]);
  if (skill) await saveSkill(sql, id, { ...skill, about: "", source: "yours", topic: "writing" });
  if (share) await setShare(sql, id, { share });
  return id;
}
const round = (who: string) => A.advocateRound(sql, who);
const asks = (who: string) => waitingAsks(sql, who);
const answer = async (who: string, category: string, what: "once" | "no" = "once") => { const a = (await asks(who)).find((x) => x.category === category); if (a) await answerAsk(sql, who, a.id, what); return a; };
const card = async (who: string) => (await sql<{ terms: unknown }>`SELECT c.terms FROM hive_cards c JOIN buzzy_advocate_goals g ON g.card = c.id WHERE g.user_id = ${who} AND g.kind = 'work' AND g.side = 'need' AND c.status = 'open'`).map((c) => (typeof c.terms === "string" ? JSON.parse(c.terms) : c.terms) as { swap: string | null })[0];
const told = async (who: string) => (await sql<{ says: string }>`SELECT says FROM buzzy_advocate_log WHERE user_id = ${who} AND what = 'nothing_to_give'`).map((x) => x.says);
const PLAN = "# Seating plans that work\n\n## Steps\n1. Put the ones who must sit together first.\n2. Then those who mustn't.\n3. Fill up the rest by age, and leave two chairs free at the door.\n\n## Check\n- Does everybody know somebody at the table?\n- Can the ones who serve get past every chair?\n\n## Common mistakes\n- Starting with the head table, and squeezing in the others.\n- No chair left for the one who comes late.";
const LINES = "# Lines for a market stall\n\n## Steps\n1. Smell and warmth first.\n2. Under nine words.\n3. Read it out loud, and cut what you stumble over.\n\n## Check\n- Would somebody stop for it?";

// ── from the wish to the piece, at a share of 0 ──────────────────────────
const eva = await person("eva_1", { title: "Seating plans that work", body: PLAN });
const finn = await person("finn_1", { title: "Lines for a market stall", body: LINES }, 10);
const out = await A.askForGoal(sql, eva, { side: "need", kind: "work", words: "ten short lines for a market stall that sells bread" });
check("she asks for one finished piece", out.ok && out.goal.kind === "work", out);
await round(eva);
const q = (await asks(eva))[0];
check("she is asked what she'd give for it, though BeeZilla does nothing by itself for her", q?.category === "swap" && q.title.includes("Seating plans that work") && /Hardly anybody makes a finished piece for nothing/.test(q.why), q);
check("and only the name of it would go up", q?.leaves.length === 1 && q.leaves[0]!.text === "Seating plans that work" && /you read every word/.test(q.why), q?.leaves);
check("before her yes the card says nothing of it", (await card(eva))?.swap == null, await card(eva));
await round(eva); await round(eva);
check("it is asked once", (await asks(eva)).length === 1);
await answer(eva, "swap"); await round(eva); await round(eva);
check("after it the card says what she'd give", (await card(eva))?.swap === "Seating plans that work", await card(eva));

await round(finn);
const make = await answer(finn, "do_work");
check("his BeeZilla asks whether to make it, for something of hers", !!make && /something of theirs for it: “Seating plans that work”/.test(make.why), make ?? (await asks(finn)));
await round(finn); await round(eva); await round(eva);
const swap = (await asks(eva)).find((x) => x.category === "swap");
check("she is asked again, with every word that would leave", !!swap && swap.leaves[0]!.text.includes("those who mustn't"), swap ?? (await asks(eva)));
await answer(eva, "swap");
for (let i = 0; i < 5; i += 1) { await round(eva); await round(finn); }
const [hers, his] = [await listSkills(sql, eva), await listSkills(sql, finn)];
check("she has the finished piece", hers.some((s) => s.source === "hive" && s.kind === "work"), hers.map((s) => [s.source, s.kind, s.title]));
check("and he has what she gave, once", his.filter((s) => s.source === "hive" && s.title === "Seating plans that work").length === 1, his.map((s) => [s.source, s.kind, s.title]));

// ── nothing that could be given, a no, and what is nobody else's business ─
const gus = await person("gus_1");
await A.askForGoal(sql, gus, { side: "need", kind: "work", words: "a short welcome text for a village library" });
for (let i = 0; i < 3; i += 1) await round(gus);
check("with nothing to give, that is said, and once", (await told(gus)).length === 1 && !(await asks(gus)).length, await told(gus));
await saveSkill(sql, gus, { title: "Reminders for late library books", about: "", body: LINES, source: "yours", topic: "writing" });
await round(gus);
check("when there is something later, the question comes", (await asks(gus)).some((x) => x.category === "swap"), await asks(gus));
await answer(gus, "swap", "no"); await round(gus); await round(gus);
check("a no is a no: the card doesn't say it, and it isn't asked again", !(await asks(gus)).length && (await card(gus))?.swap == null);

const ida = await person("ida_1", { title: "Letters to Dr Brandt about my epilepsy", body: LINES });
await A.askForGoal(sql, ida, { side: "need", kind: "work", words: "a short poem about the sea for a school wall" });
await round(ida); await round(ida);
check("something private is never suggested, not even to her", !(await asks(ida)).some((x) => x.category === "swap") && (await told(ida)).length === 1, await asks(ida));

const jan = await person("jan_1", { title: "Packing lists for a week away", body: LINES });
await A.askForGoal(sql, jan, { side: "need", words: "a way to plan a small street party" });
await round(jan); await round(jan);
check("for a way of doing something it stays BeeZilla's own idea: nothing is asked at a share of 0", !(await asks(jan)).some((x) => x.category === "swap") && !(await told(jan)).length, await asks(jan));

// ── somebody whose only thing to give is a recipe on their board ─────────
const recipe = (name: string, extra = "") => ({
  name,
  graph: {
    nodes: [
      { id: "n1", kind: "agent" as const, title: "agent.md", body: `Write like a neighbour: short and warm. ${extra}`, x: 0, y: 0 },
      { id: "n2", kind: "skill" as const, title: "Pick three stories", body: "Take the three things that changed most this week, and skip anything older.", x: 1, y: 0 },
      { id: "n3", kind: "skill" as const, title: "Write it", body: "One short paragraph for each story, the best one first, and a question at the end.", x: 2, y: 0 },
      { id: "n4", kind: "output" as const, title: "The newsletter", body: "Under 300 words, with a subject line.", x: 3, y: 0 },
    ],
    links: [{ from: "n1", to: "n2" }, { from: "n2", to: "n3" }, { from: "n3", to: "n4" }],
  },
});
const waits = async (who: string) => (await asks(who)).filter((x) => x.category === "swap");
const status = async (who: string) => (await hiveStatusForTalk(sql, who)).lines.join(" | ");
const note = async (who: string) => (await noteForTalk(sql, who)).map((l) => l.now).join(" | ");
const NEWS = "News people read to the end";
const long = swapWords("recipe", "My grandmother's recipe " + "and another word ".repeat(8));
check("the name says that it is a recipe, also a long one, and one that has the word in it", swapKind(long) === "recipe" && long.length <= 100 && swapKind(swapWords("recipe", "Sourdough recipe")) === "recipe" && swapKind(swapWords("skill", "Sourdough recipe")) === "skill", long);
const kim = await person("kim_1"), leo = await person("leo_1", { title: "Short poems for a wall", body: LINES }, 10);
await saveBoardRecipe(sql, kim, recipe(NEWS));
await A.askForGoal(sql, kim, { side: "need", kind: "work", words: "a short poem about a lighthouse for the harbour cafe" });
await round(kim);
const kims = (await waits(kim))[0];
check("she is asked about her recipe, and it is said that this one is a recipe", kims?.leaves[0]?.text === `${NEWS}, as a recipe` && /copy of your recipe/.test(kims.why), kims ?? (await told(kim)));
check("and reads all of the copy before anything is said of it", /Pick three stories/.test(kims?.leaves[1]?.text ?? "") && /best one first/.test(kims?.leaves[1]?.text ?? ""), kims?.leaves);
await answer(kim, "swap"); await round(kim); await round(kim);
check("her card says it", (await card(kim))?.swap === `${NEWS}, as a recipe`, await card(kim));
await round(leo);
const leos = await answer(leo, "do_work");
check("he is asked whether to make it for that recipe", !!leos?.why.includes(`${NEWS}, as a recipe`), leos ?? (await asks(leo)));
await round(leo); await round(kim); await round(kim);
check("she is asked again, with every word", /best one first/.test((await waits(kim))[0]?.leaves[0]?.text ?? ""), await asks(kim));
await answer(kim, "swap");
for (let i = 0; i < 5; i += 1) { await round(kim); await round(leo); }
check("she has the piece", (await listSkills(sql, kim)).some((s) => s.source === "hive" && s.kind === "work"), await status(kim));
check("he has the recipe, with his own recipes, once", (await listBoardRecipes(sql, leo)).filter((b) => b.name.startsWith(NEWS)).length === 1, (await listBoardRecipes(sql, leo)).map((b) => b.name));
check("her own recipe is where it was", (await listBoardRecipes(sql, kim)).length === 1);

const max = await person("max_1");
await saveBoardRecipe(sql, max, recipe(NEWS));
await A.askForGoal(sql, max, { side: "need", kind: "work", words: "a short toast for a retirement party" });
await round(max); await answer(max, "swap", "no"); await round(max); await round(max);
check("a no to that: the copy goes, the recipe stays, and he isn't asked again", !(await waits(max)).length && !(await listSkills(sql, max)).length && (await listBoardRecipes(sql, max)).length === 1, await listSkills(sql, max));
check("in Talk he hears why it may not come", /you said no to giving something/.test(await status(max)), await status(max));

const nia = await person("nia_1");
await saveBoardRecipe(sql, nia, recipe(NEWS, "My name is Quill Zanderby and I live at 14 Larch Close."));
await A.askForGoal(sql, nia, { side: "need", kind: "work", words: "a short riddle for a garden party" });
await round(nia); await round(nia);
check("a recipe with something about her in it is no answer", !(await waits(nia)).length && !(await listSkills(sql, nia)).length && (await told(nia)).length === 1, await asks(nia));
check("asked in Talk, BeeZilla says that it has nothing to give, and what would help", /I have nothing of yours to give for it\. Tell me something you're good at, or make a recipe/.test(await status(nia)) && !/Nobody has offered/.test(await status(nia)), await status(nia));
check("and it has that in mind in every conversation", /nothing of theirs to give for it/.test(await note(nia)), await note(nia));

// ── whoever gave something hears that somebody has it ────────────────────
const omar = await person("omar_1"), pia = await person("pia_1");
await A.askForGoal(sql, omar, { side: "have", words: "how I fold napkins into swans in two minutes", free: true });
await answer(omar, "offer"); await round(omar);
check("before anybody has it, that is said too", /Nobody is asking about it right now/.test(await status(omar)) && !/took it/.test(await note(omar)), await status(omar));
await A.askForGoal(sql, pia, { side: "need", words: "how to fold napkins into swans" });
for (let i = 0; i < 3; i += 1) { await round(pia); await round(omar); }
await answer(pia, "take_free");
for (let i = 0; i < 3; i += 1) { await round(pia); await round(omar); }
check("it changed hands", (await listSkills(sql, pia)).some((s) => s.source === "hive"), await asks(pia));
check("asked in Talk, BeeZilla says that somebody took it", /Someone there took it/.test(await status(omar)) && !/Nobody is asking/.test(await status(omar)), await status(omar));
check("and it has that in mind in every conversation", /someone there took it/.test(await note(omar)), await note(omar));

model.close();
console.log(failed ? `\n${failed} failed` : "\nall good");
process.exit(failed ? 1 : 0);
