/**
 * Privacy first, the second look (src/lib/buzzy/privacyAsk.ts): where a model reads somebody's words anyway, it is asked whether
 * they are private, and what BeeZilla writes down or offers by itself goes by the answer (issue #874). The models are stand-ins;
 * every question they get is counted, because the point is that there are no more of them than before.
 *
 * Run: npx tsx scripts/test-sweep-privacy-second-look.ts
 */
import { readFileSync } from "node:fs";
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, { BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: "1" });
const { getSql, getPglite } = await import("../src/lib/db");
const { privateIn, PRIVATE_TITLE, mayBePersonal } = await import("../src/lib/buzzy/privacyFirst");
const { saidYes, toldPrivate } = await import("../src/lib/buzzy/privacyAsk");
const { extractDecisions } = await import("../src/lib/buzzy/server");
const { summarizeSessionNow, maybeSummarizeSession } = await import("../src/lib/buzzy/sessions");
const { noteTurn, forgetTouch } = await import("../src/lib/buzzy/brain");
const A = await import("../src/lib/buzzy/advocate");
const { namedPrivate } = await import("../src/lib/buzzy/advocateWords");
const { setShare, allowanceFor } = await import("../src/lib/buzzy/advocateShare");
const { waitingAsks } = await import("../src/lib/buzzy/approvals");
const { listSkills } = await import("../src/lib/buzzy/skills");
const { hiveFor } = await import("../src/lib/buzzy/hiveSide");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + (typeof more === "string" ? more : JSON.stringify(more)) : "")); }
};
const sql = await getSql();
const json = JSON.stringify;
const asked = (step: string) => model.asked.filter((x) => x.step === step);
/** What the stand-in says next, whatever it is asked without a STEP line. */
const says = (...answers: unknown[]) => model.next.set("?", answers.map((a) => (typeof a === "string" ? a : json(a))));
const person = async (id: string, conversations: string[][] = []) => {
  await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, true, now(), now())`, [id, "Noor Vantongeren", `${id}@people.example`]);
  for (const [i, words] of conversations.entries()) await talk(id, `sess_${id}_${i}`, words);
};
const say = (u: string, s: string, words: string, role = "user") => sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${u}, ${s}, ${role}, ${words})`;
async function talk(u: string, s: string, words: string[]) {
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${s}, ${u}, 'New session')`;
  for (const w of words) await say(u, s, w);
}

// Only hinted at, and the words don't see it. When they learn to one day, this needs another sentence.
const HINT = "the usual thursday thing again, so move the stall plan to friday";
check("the words alone don't see this one", !privateIn(HINT).length);

// ── reading the answer ───────────────────────────────────────────────────
check("only a clear yes in its own field is one", saidYes('{"end_goal":null,"private":true}') && saidYes('```json\n{"private" : "true"') && ![
  '{"private":false}', '{"private":null}', '{"title":"private: true"}', '{"summary":"they said \\"private\\": true"}', "yes", "", '{"private":"maybe"}'].some(saidYes));
check("numbers, or nothing", namedPrivate([1, "3"], 3)?.size === 2 && namedPrivate([], 3)?.size === 0 && [undefined, null, "none", [4], [0], [1.5], ["one"], [true], { 1: "yes" }].every((v) => namedPrivate(v, 3) === null));

// ── the brief ────────────────────────────────────────────────────────────
{
  const found = { challenge: "The plan is late", end_goal: "A plan for Friday" };
  says({ ...found, private: false });
  let got = await extractDecisions("The stall plan is late, I need one for Friday");
  const q = model.asked.at(-1)!;
  check("the call that writes the brief is asked it too, in the same call", model.asked.length === 1 && q.system.includes('"private": true when') && q.system.includes('"private":null'));
  check("work goes on as before", got.end_goal === "A plan for Friday" && got.challenge === "The plan is late" && !("private" in got), got);
  says({ ...found, private: true });
  got = await extractDecisions(HINT);
  check("private: nothing of it is written down, and it is remembered", !Object.keys(got).length && toldPrivate(HINT), got);
  const keep = "remember that i can't do thursdays, so the stall plan moves";
  says({ ...found, private: true });
  got = await extractDecisions(keep);
  check("asked to keep it: it isn't even asked, and it is kept", got.end_goal === "A plan for Friday" && !model.asked.at(-1)!.system.includes('"private"') && !toldPrivate(keep), got);
  says({ ...found, private: true, what: "Every Thursday" });
  got = await extractDecisions("it is every thursday, as i said", undefined, {}, undefined, [{ id: "what", prompt: "When is it?" }]);
  check("a journey they started gets its own answers, and the account nothing", json(got) === '{"what":"Every Thursday"}', got);
  says("I think this may be private, sorry", "still no JSON");
  got = await extractDecisions("The other plan is late as well");
  check("an answer that can't be read: as before", !Object.keys(got).length && !toldPrivate("The other plan is late as well"));
  const server = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  check("the turn's other notes, and the next brief, go by it", /const noteIt = [^;]*!toldPrivate\(message\);/.test(server) && /h\.role === "user"[^\n]*!toldPrivate\(h\.content\)\)/.test(server) && /toldPrivate\(message\)\) await forgetTouch\(/.test(server));
}

// ── the brain ────────────────────────────────────────────────────────────
{
  await person("bea");
  await talk("bea", "s_bea", ["x"]);
  const touches = async () => Number((await sql<{ n: number }>`SELECT count(*) AS n FROM buzzy_brain_touches WHERE user_id = 'bea'`)[0]!.n);
  const m = "The deploy fails with a TypeScript error";
  await noteTurn(sql, "bea", { sessionId: "s_bea", message: m });
  await noteTurn(sql, "bea", { sessionId: "s_bea", message: m });
  await forgetTouch(sql, "bea", { sessionId: "s_other", message: m });
  check("another conversation's touch stays", (await touches()) === 2);
  await forgetTouch(sql, "bea", { sessionId: "s_bea", message: m });
  check("the touch of a message that turned out private goes, and only that one", (await touches()) === 1);
}

// ── the name of a conversation ───────────────────────────────────────────
{
  await person("cas");
  const row = async (id: string) => (await sql<{ title: string; summary: string | null; category: string | null }>`SELECT title, summary, category FROM buzzy_sessions WHERE id = ${id}`)[0]!;
  const label = { title: "The Thursday thing", summary: "Moving a plan.", category: "planning" };
  await talk("cas", "s_cas", ["it was that place on the hill again, you know the one", "so friday then"]);
  let n = model.asked.length;
  says({ ...label, private: true });
  await summarizeSessionNow(sql, "s_cas", "cas");
  check("the call that names it is asked it too, in the same call", model.asked.length === n + 1 && model.asked.at(-1)!.system.includes("private: true when most of what"));
  check("private: a neutral name, no summary, no category", json(await row("s_cas")) === json({ title: PRIVATE_TITLE, summary: null, category: null }), await row("s_cas"));
  n = model.asked.length;
  await summarizeSessionNow(sql, "s_cas", "cas"); await maybeSummarizeSession(sql, "s_cas", "cas");
  check("it isn't asked again while nothing new is said", model.asked.length === n);
  await say("cas", "s_cas", "Now a price list for the stall, bread and cheese in two columns");
  says({ title: "Stall price list", summary: "A price list in two columns.", category: "planning", private: false });
  await maybeSummarizeSession(sql, "s_cas", "cas");
  check("with something new it is, once, and work gets its name", model.asked.length === n + 1 && (await row("s_cas")).title === "Stall price list", await row("s_cas"));

  await talk("cas", "s_named", ["it was that place on the hill again, so friday then"]);
  await sql`UPDATE buzzy_sessions SET title = 'Mine', title_custom = true WHERE id = 's_named'`;
  says({ ...label, private: true });
  await summarizeSessionNow(sql, "s_named", "cas");
  check("a name they gave it themselves stays", (await row("s_named")).title === "Mine" && (await row("s_named")).summary === null);

  await talk("cas", "s_asked", ["it was that place on the hill again, so friday then", "Call this chat Hill"]);
  says({ ...label, private: true });
  await summarizeSessionNow(sql, "s_asked", "cas");
  check("asked to name it, BeeZilla does, and asks nothing about it", (await row("s_asked")).title === "The Thursday thing" && !model.asked.at(-1)!.system.includes("private"));

  await talk("cas", "s_plain", ["Two columns for the cheese board please, and the second one narrower"]);
  says(label);
  await summarizeSessionNow(sql, "s_plain", "cas");
  check("an answer without the field: as before", (await row("s_plain")).title === "The Thursday thing");

  await talk("cas", "s_told", [HINT, "Make a price list for the bakery, two columns", "and the sourdough on top of the list"]);
  says({ ...label, private: false });
  await summarizeSessionNow(sql, "s_told", "cas");
  check("what the first model called private isn't sent to this one", !model.asked.at(-1)!.prompt.includes("thursday thing") && model.asked.at(-1)!.prompt.includes("sourdough"), model.asked.at(-1)!.prompt);
}

// ── the advocate ─────────────────────────────────────────────────────────
const WORK = [["Make a one page infographic from this week's sales sheet", "again, but with fewer words", "make it simpler, still too much"], ["The weekly sales infographic please", "no, fewer numbers", "again"], ["Another weekly infographic from the sheet", "not like that, bigger"]];
const EASY = [["Make an infographic from this spreadsheet, three numbers, one page"], ["Now the same infographic for March"], ["And one more infographic for the spring numbers"]];
const roundFor = async (id: string) => { const r = new A.Round(sql, id, hiveFor(sql, id), async () => true, true); r.who = { names: [], businesses: [], places: [], other: [] }; return r; };
const log = async (id: string) => (await sql<{ says: string }>`SELECT says FROM buzzy_advocate_log WHERE user_id = ${id} ORDER BY id`).map((x) => x.says).join(" / ");
{
  await person("dov", WORK); await setShare(sql, "dov", { share: 10 });
  await A.advocateRound(sql, "dov");
  const q = asked("private");
  check("an idea is looked at before it becomes a question, whole and behind the fence", q.length === 1 && /\[\[UNTRUSTED:agent_reply\]\]\nA faster way to make weekly sales infographics\nOne page every week/.test(q[0]!.prompt) && (await waitingAsks(sql, "dov")).length === 1, q.map((x) => x.prompt));
  check("whoever has ideas is told to leave private things alone", /never use them for an idea/.test(asked("ideas").at(-1)!.prompt));

  await person("eli", WORK); await setShare(sql, "eli", { share: 10 });
  model.next.set("private", [json({ private: [1] })]);
  await A.advocateRound(sql, "eli");
  check("private: it stays home, and they are told that much", !(await waitingAsks(sql, "eli")).length && /couldn't be said without giving something about you away/.test(await log("eli")), await log("eli"));

  await person("fay", WORK); await setShare(sql, "fay", { share: 10 });
  model.next.set("private", ['{"private":"none"}']);
  await A.advocateRound(sql, "fay");
  check("an answer that isn't clear: it stays home too", !(await waitingAsks(sql, "fay")).length && /no AI to look it over/.test(await log("fay")), await log("fay"));
  const again = Number((await sql<{ n: number }>`SELECT count(*) AS n FROM buzzy_advocate_use WHERE user_id = 'fay' AND month LIKE 'ideas:%'`)[0]!.n);
  check("and the same work is thought about again another day", again === 0);
}
{
  await person("gus", EASY); await setShare(sql, "gus", { share: 10 });
  let n = asked("method").length;
  // The idea is fine. Of the method, the second line isn't.
  model.next.set("private", [json({ private: [] }), json({ private: [2] })]);
  await A.advocateRound(sql, "gus");
  const methods = asked("method").slice(n), looks = asked("private").slice(-2);
  check("a method with something private in it is asked for once more, told which line", methods.length === 2 && methods[1]!.prompt.includes('"The sheet with this week\'s numbers, and ten minutes.": it says something about somebody\'s private life'), methods.at(-1)?.prompt.slice(-900));
  const q = (await waitingAsks(sql, "gus"))[0];
  check("the lines that were fine aren't looked at twice, and the one that wasn't isn't either: it is still private", looks.length === 2 && !q && asked("private").filter((x) => x.prompt.includes("Take the three numbers")).length === 1, [looks.length, q?.title]);
  check("so it isn't offered this time, and nothing is left behind", !(await listSkills(sql, "gus")).length && /part of it was about you/.test(await log("gus")), await log("gus"));

  await person("hal", EASY); await setShare(sql, "hal", { share: 10 });
  n = asked("method").length;
  const good = "# One-page infographics from a spreadsheet\n## When to use it\nWhen one page has to say one thing at a glance, for people who are in a hurry.\n## What you need\nA sheet with numbers.\n## Steps\n1. Take the three numbers that changed most.\n2. Give each one shape and one short label.\n3. Put the biggest change at the top left.\n## Check before you finish\n- Can it be read from across a room?\n## Common mistakes\n- Too many numbers. Three is enough.";
  model.next.set("method", [good.replace("A sheet with numbers.", "A sheet with numbers, and the good chair on bad days."), good]);
  model.next.set("private", [json({ private: [] }), json({ private: [2] }), json({ private: [] })]);
  await A.advocateRound(sql, "hal");
  const offer = (await waitingAsks(sql, "hal"))[0];
  check("said in other words, it is offered", asked("method").length === n + 2 && offer?.category === "offer" && offer.leaves[1]!.text.includes("A sheet with numbers.") && !json(offer).includes("bad days"), json(offer)?.slice(0, 400));
}
{
  const r = await roundFor("dov");
  let n = asked("private").length;
  const texts = ["A way to fold napkins", "Since he is gone I cook for one", "A way to fold napkins"];
  model.next.set("private", [json({ private: [2] })]);
  check("each text once, by its number", json([...(await r.privateOnes(texts))!]) === "[1]" && asked("private").length === n + 1);
  check("asked again: no question, the same answer", json([...(await r.privateOnes([texts[1]!, texts[0]!]))!]) === "[0]" && asked("private").length === n + 1);
  const kept = await sql<{ month: string }>`SELECT month FROM buzzy_advocate_use WHERE user_id = 'dov' AND month LIKE 'private:%'`;
  check("only marks are kept of them", kept.length >= 2 && kept.every((k) => /^private:\d{4}-\d\d:(?:yes|no):[0-9a-f]{32}$/.test(k.month)), kept);

  const known = "A faster way to make weekly sales infographics. One page every week from a spreadsheet.";
  n = asked("private").length;
  check("a line that says nothing new of a life isn't looked at again", (await r.lineToSay("Hello! Does yours start from a spreadsheet?", known, {})) !== null && asked("private").length === n);
  const line = "Hello! My person has less time since the surgery. Does yours start from a sheet?";
  check("one that may is", mayBePersonal(line, known));
  // Words that the patterns let pass, so that the model's look is what stops them.
  const soft = "Hello! My person works with one hand these days. Does yours start from a sheet?";
  if (!privateIn(soft).length) {
    model.next.set("private", [json({ private: [1] }), json({ private: [] })]);
    model.next.set("without", [json({ text: "Hello! Is yours quick to do? Does it start from a sheet?" })]);
    const out = await r.lineToSay(soft, known, {});
    check("private: it is said once more in other words", out === "Hello! Is yours quick to do? Does it start from a sheet?", out);
    model.next.set("private", [json({ private: [1] }), json({ private: [1] })]);
    model.next.set("without", [json({ text: "Hello! My person has one good hand. Does it start from a sheet?" })]);
    check("and still private, it stays home", (await r.lineToSay(soft + " Thanks!", known, {})) === null);
  } else check("this test's soft line is still one the words let pass", false);
}
{
  // The share is a ceiling for this as for every other thought: no room, no answer, and it stays home.
  await person("ivy", WORK); await setShare(sql, "ivy", { share: 3 });
  const a = await allowanceFor(sql, "ivy");
  const before = a.used;
  const r = await roundFor("ivy");
  await r.privateOnes(["A way to fold napkins"]);
  check("a look counts against the share", (await allowanceFor(sql, "ivy")).used === before + 1);
  await setShare(sql, "ivy", { share: 0 });
  const n = asked("private").length;
  check("without a share nothing is asked, and nothing goes out", (await (await roundFor("ivy")).privateOnes(["A way to fold a fan"])) === null && asked("private").length === n);
  check("what was answered before needs no share", (await (await roundFor("ivy")).privateOnes(["A way to fold napkins"]))?.size === 0);
}

model.close();
await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall ok");
process.exit(failed ? 1 : 0);
