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
const { hivePersonRoute, hiveStatusForTalk, noteForTalk } = await import("../src/lib/buzzy/hivePerson");
const { doTheHive, termsSaid } = await import("../src/lib/buzzy/hiveTools");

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
const status = async (who: string) => (await hiveStatusForTalk(sql, who)).lines.join(" | ");
const note = async (who: string) => (await noteForTalk(sql, who)).map((l) => l.now).join(" | ");
const page = async (who: string) => (await hivePersonRoute(sql, who, "GET", "", {}, new URLSearchParams())).body as { says: string; goals: Array<{ state: string }>; talks: Array<{ state: string }> };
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
check("while it waits, Talk says that it waits", /my question about it waits for you/.test(await status(eva)) && /waits for their yes or no/.test(await note(eva)), [await status(eva), await note(eva)]);
await answer(eva, "swap");
const [then, thenNote, thenPage] = [await status(eva), await note(eva), await page(eva)];
check("right after her yes nothing says that the question still waits", !(await asks(eva)).length && /You said yes/.test(then) && !/waits/.test(then) && /they said yes just now/.test(thenNote) && !/waits/.test(thenNote), [then, thenNote]);
check("nor does the page", !/question/.test(thenPage.says) && ![...thenPage.goals, ...thenPage.talks].some((x) => x.state === "asking"), thenPage);
for (let i = 0; i < 5; i += 1) { await round(eva); await round(finn); }
const [hers, his] = [await listSkills(sql, eva), await listSkills(sql, finn)];
check("she has the finished piece", hers.some((s) => s.source === "hive" && s.kind === "work"), hers.map((s) => [s.source, s.kind, s.title]));
check("and he has what she gave, once", his.filter((s) => s.source === "hive" && s.title === "Seating plans that work").length === 1, his.map((s) => [s.source, s.kind, s.title]));

// Both people are told, each in their own Talk, when they ask and when they don't.
const [evas, finns] = [await hiveStatusForTalk(sql, eva), await hiveStatusForTalk(sql, finn)];
check("she is told that the piece is here, in a swap, and where it opens", /it's here\. You got something for “.*”, in a swap\. It is one finished piece\./.test(evas.lines.join(" | ")) && evas.got.length === 1 && !!evas.got[0]!.link.href, evas);
check("he is told what he got for making it, and where it opens", /it's here\. You got something for a piece of work for someone on the Hive, in a swap\./.test(finns.lines.join(" | ")) && finns.got[0]?.title === "Seating plans that work" && !!finns.got[0].link.href, finns);
check("and BeeZilla has it in mind for both, in every conversation", /came from the Hive and is theirs now, one finished piece/.test(await note(eva)) && /came from the Hive and is theirs now/.test(await note(finn)), [await note(eva), await note(finn)]);
check("for neither of them a question is left, or something still said to be on its way", !(await asks(eva)).length && !(await asks(finn)).length && !/being handed over|waits for/.test(await status(eva) + await status(finn)), [await status(eva), await status(finn)]);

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

// ── a recipe of hers, only for a swap ────────────────────────────────────
const say = (who: string, message: string, args: Record<string, unknown>, more: { lastReply?: string } = {}) => doTheHive(sql, who, args, { message, starts: true, ...more });
const offerOf = async (who: string) => (await asks(who)).find((x) => x.category === "offer");
const nora = await person("nora_1");
await saveBoardRecipe(sql, nora, recipe("How to run a day at a market stall"));
await saveBoardRecipe(sql, nora, recipe(NEWS));
const T: Array<[string, string, unknown]> = [
  ["Offer my logo method on the Hive for a swap", "a swap", { swap: true }], ["Offer my logo method on the Hive, but don't give it away for free, I want something back", "", { swap: true }],
  ["Offer my logo method for free or in exchange for shop photos", "shop photos", { swap: "shop photos", free: true }], ["Offer my logo method on the Hive for free, no swap", "", {}],
  ["Offer my logo method on the Hive", "a month of free work", {}], ["Offer my logo method on the Hive", "a logo method", {}], ["Swap my logo method for a week plan", "a week plan", { swap: "a week plan" }],
];
for (const [m, back, want] of T) check(`the terms are theirs: “${m}”${back ? `, and the model says “${back}”` : ""}`, JSON.stringify(termsSaid(m, back, "logo method")) === JSON.stringify(want), termsSaid(m, back, "logo method"));
const free = await say(nora, "Offer my recipe for running a day at a market stall on the Hive", { action: "offer", what: "running a day at a market stall" });
check("with no terms said it is for free, and Talk says so", /offered for free/.test(free.message) && /give it away for free/.test((await offerOf(nora))?.why ?? ""), [free, await offerOf(nora)]);
const swapOnly = await say(nora, "No, offer my market stall recipe on the Hive only for a swap, not for free", { action: "offer", what: "running a day at a market stall" });
const noras = await offerOf(nora);
check("only for a swap: the card says that it is a swap, and nothing of giving away", !swapOnly.errorCode && /This is for a swap/.test(noras?.why ?? "") && !/for free/.test(noras?.why ?? "") && !/For: free/.test(noras?.leaves[0]?.text ?? ""), [swapOnly, noras]);
check("that question took the place of the other one", (await asks(nora)).length === 1, await asks(nora));
check("and what is handed over is her own recipe, not general advice", /Pick three stories/.test(noras?.leaves[1]?.text ?? "") && /best one first/.test(noras?.leaves[1]?.text ?? ""), noras?.leaves);
check("the card on the Hive says so in plain words", /For: only in a swap, for something I'm looking for/.test(noras?.leaves[0]?.text ?? ""), noras?.leaves[0]);
const asked = await say(nora, "What waits for me on the Hive?", { action: "status" });
check("the risk is said in words first, and then as a number", /The risk: strangers read these words and can keep them\. Your name isn't on them \(6 of 10, a medium risk\)\./.test(asked.message) && !/fair risk/.test(asked.message), asked);
const terms = await say(nora, "Only for a swap", { action: "answer", yes_or_no: "yes" }, { lastReply: noras!.title });
check("“only for a swap” is no yes to a question about offering: nothing goes up, and Talk says how to ask", terms.errorCode === "other_terms" && (await asks(nora)).length === 1, terms);
check("Talk says it too", /only for a swap/.test(swapOnly.message), swapOnly);
const named = await person("nell_1");
await saveBoardRecipe(sql, named, recipe("How to run a day at a market stall"));
await say(named, "Offer my way to run a day at a market stall on the Hive, in return for a bread label", { action: "offer", what: "a method for market days", in_return: "a bread label" });
check("its whole name is enough, without the word recipe, and what she wants for it is on the card", /Pick three stories/.test((await offerOf(named))?.leaves[1]?.text ?? "") && /for a swap\. You would get something of theirs for it: “a bread label”/.test((await offerOf(named))?.why ?? ""), await offerOf(named));
const which = await say(nora, "Offer my sourdough recipe on the Hive", { action: "offer", what: "baking sourdough" });
check("a recipe that isn't there: she is asked which, and nothing is written under its name", which.errorCode === "which_recipe" && which.message.includes(`“${NEWS}”`) && (await asks(nora)).length === 1 && !(await listSkills(sql, nora)).some((x) => /sourdough/i.test(x.title)), which);

await answer(nora, "offer"); await round(nora);
await A.askForGoal(sql, nora, { side: "need", kind: "work", words: "ten short lines for a stall that sells jam" });
await round(nora); await answer(nora, "swap"); await round(nora); await round(nora);
const omer = await person("omer_1", { title: "Lines for a jam stall", body: LINES }, 10);
await round(omer); await answer(omer, "do_work"); await round(omer); await round(nora); await round(nora);
await answer(nora, "swap");
for (let i = 0; i < 5; i += 1) { await round(nora); await round(omer); }
const omers = await listBoardRecipes(sql, omer);
check("he gets that recipe, step by step, and she her lines", omers.length === 1 && /How to run a day/.test(omers[0]!.name) && omers[0]!.graph.nodes.some((n) => /best one first/.test(n.body)) && (await listSkills(sql, nora)).some((x) => x.source === "hive" && x.kind === "work"), [omers.map((b) => b.name), await status(nora), await asks(nora), await asks(omer)]);

// She said no to offering what BeeZilla wrote down for her: then it isn't given in a swap either, before a recipe of hers.
const una = await person("una_1");
await A.askForGoal(sql, una, { side: "have", words: "how I run a day at a market stall", free: true });
check("written with nothing of hers to go by, and the card says so", /wrote this from what I know/.test((await offerOf(una))?.why ?? ""), await offerOf(una));
await answer(una, "offer", "no"); await round(una);
await saveBoardRecipe(sql, una, recipe(NEWS));
await A.askForGoal(sql, una, { side: "need", kind: "work", words: "a short poem about jam for a stall" });
await round(una);
check("what she'd give is her recipe", (await waits(una))[0]?.leaves[0]?.text === `${NEWS}, as a recipe`, await asks(una));

// ── Honey Drops, while they are off ──────────────────────────────────────
const vic = await person("vic_1");
const sell = await say(vic, "Sell my way of folding napkins on the Hive for 10 Honey Drops", { action: "offer", what: "folding napkins" });
check("for a price: nothing goes up, for free or otherwise, and it is said that they are switched off", sell.errorCode === "honey_off" && /switched off/.test(sell.message) && !(await asks(vic)).length, sell);
const pays = await say(vic, "Find me a better way to iron shirts on the Hive, I'd pay 20 Honey Drops", { action: "find", what: "ironing shirts" });
check("somebody who'd pay hears it too, and the search starts", !pays.errorCode && /switched off/.test(pays.message), pays);
check("whatever they ask about it", /switched off/.test((await say(vic, "Could they have 20 Honey Drops for it?", { action: "status" })).message));
check("and nobody hears it who didn't speak of them", !/switched off/.test((await say(vic, "Anything new on the Hive?", { action: "status" })).message));

model.close();
console.log(failed ? `\n${failed} failed` : "\nall good");
process.exit(failed ? 1 : 0);
