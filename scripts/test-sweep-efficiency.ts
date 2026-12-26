/**
 * Less waste, from the person's own numbers (src/lib/buzzy/efficiency.ts), as a part of the advocate's round. A stand-in
 * answers for the model (hive-stand-in.ts) and nothing goes to the network. The database, the approvals and the share are the real ones.
 *
 * Run: npx tsx scripts/test-sweep-efficiency.ts
 */
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, {
  BZ_KEY_SEAL_SECRET: "test-only-seal-secret-for-efficiency", BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: "1",
});
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/advocate");
const E = await import("../src/lib/buzzy/efficiency");
const { lately, setShare } = await import("../src/lib/buzzy/advocateShare");
const { answerAsk, approvalsRoute, waitingAsks } = await import("../src/lib/buzzy/approvals");
const { setMode } = await import("../src/lib/buzzy/openBoards");
const { createScheduledJob, saveScheduledDraft } = await import("../src/lib/buzzy/scheduled");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + (typeof more === "string" ? more : JSON.stringify(more)) : "")); }
};
const sql = await getSql();

// ── people ───────────────────────────────────────────────────────────────
async function person(id: string, name: string, share = 10): Promise<string> {
  await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, true, now(), now())`, [id, name, `${id}@people.example`]);
  if (share) await setShare(sql, id, { share });
  // Ideas are another test's (test-sweep-advocate.ts), and so is the safety check.
  await sql`INSERT INTO buzzy_advocate (user_id) VALUES (${id}) ON CONFLICT (user_id) DO NOTHING`;
  await sql`UPDATE buzzy_advocate SET thought_on = CURRENT_DATE, checked_on = CURRENT_DATE WHERE user_id = ${id}`;
  return id;
}
const round = (who: string) => A.advocateRound(sql, who);
const asks = (who: string) => waitingAsks(sql, who);
const did = async (who: string) => (await lately(sql, who, 50)).map((l) => l.says);
const used = async (who: string) => Number((await sql<{ calls: number }>`SELECT COALESCE(sum(calls), 0)::int AS calls FROM buzzy_advocate_use WHERE user_id = ${who} AND month LIKE '20%'`)[0]!.calls);

// ── less waste: the person's own numbers ─────────────────────────────────
const DAY = 86_400_000;
async function talk(who: string, id: string, daysAgo: number, words: string[], title = "Some work", answer: { model: string; cost: number; out: number; in?: number } | null = null): Promise<void> {
  const s = `sess_${who}_${id}`;
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${s}, ${who}, ${title}) ON CONFLICT DO NOTHING`;
  for (const [i, w] of words.entries()) {
    const at = new Date(Date.now() - daysAgo * DAY + i * 1000).toISOString();
    await sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content, created_at) VALUES (${who}, ${s}, 'user', ${w}, ${at}::timestamptz)`;
    if (answer) await sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content, created_at, model, prompt_tokens, completion_tokens, cost_usd) VALUES (${who}, ${s}, 'assistant', 'ok', ${at}::timestamptz + interval '1 millisecond', ${answer.model}, ${answer.in ?? 500}, ${answer.out}, ${answer.cost})`;
  }
}
const CHANGES = ["Make an infographic from the sales sheet", "again, with fewer words", "no, simpler", "change the colours"];
const HUE = await person("hue_4001", "Hue Tran");
for (const [i, d] of [3, 9, 20].entries()) await talk(HUE, String(i), d, CHANGES);
await round(HUE);
const hers = (await asks(HUE)).filter((a) => a.category === "ask_hive");
check("many changes on one kind of work becomes a need, asked about like any other, with the numbers in it", hers.length === 1 && hers[0]!.title === "May I look for this on the Hive: “A better way to make infographics”?" && hers[0]!.why.startsWith("In the last 60 days you asked for an infographic 3 times, and for changes to them 9 times."), hers);
check("and it is in what BeeZilla did lately, in one sentence", (await did(HUE)).includes("In the last 60 days you asked for an infographic 3 times, and for changes to them 9 times."));
check("no model was asked, so nothing left and nothing of the share was used", model.asked.length === 0 && (await used(HUE)) === 0, model.asked.map((x) => x.step));
await sql`UPDATE buzzy_advocate_use SET month = replace(month, ${new Date().toISOString().slice(0, 10)}, ${new Date(Date.now() - 10 * DAY).toISOString().slice(0, 10)}) WHERE user_id = ${HUE} AND month LIKE 'efficiency:%'`;
const ASK = "Write the weekly newsletter for our customers with three short news items";
for (const [i, d] of [1, 8, 15, 22].entries()) await talk(HUE, "n" + i, d, [ASK]);
await round(HUE);
check("one a month: ten days later it says nothing, whatever the numbers show", (await did(HUE)).filter((s) => s.startsWith("In the last 60")).length === 1);
await sql`UPDATE buzzy_advocate_use SET month = 'efficiency:' || ${new Date(Date.now() - 31 * DAY).toISOString().slice(0, 10)}::text || ':changes:infographic' WHERE user_id = ${HUE} AND month LIKE 'efficiency:%'`;
await round(HUE);
const plan = (await asks(HUE)).filter((a) => a.category === "set_up");
check("a month later the next thing, not the same one: a request with a rhythm", plan.length === 1 && plan[0]!.title === "In the last 60 days you asked for a newsletter on 4 days, in nearly the same words, about every week. Shall I do it every week by myself?", plan);
check("nothing leaves by it, it isn't remembered as a yes for others, and her words are shown", plan[0]!.leaves.length === 0 && !plan[0]!.remembers && plan[0]!.why.includes(ASK));
await answerAsk(sql, HUE, plan[0]!.id, "yes");
const made = await sql<{ name: string; prompt: string; cadence: string }>`SELECT name, prompt, cadence FROM buzzy_scheduled_jobs WHERE user_id = ${HUE}`;
check("her yes sets it up, in her words", made.length === 1 && made[0]!.cadence === "weekly" && made[0]!.prompt === ASK && made[0]!.name === "Weekly newsletter", made);

/** One look at somebody's numbers, and what it said. */
const look = async (who: string) => { await round(who); return { says: (await lately(sql, who, 50)).filter((l) => l.what === "efficiency").map((l) => l.says), asks: await asks(who) }; };
{
  const who = await person("ivo_4002", "Ivo Marchetti");
  for (const [i, d] of [3, 9].entries()) await talk(who, String(i), d, CHANGES);
  const r = await look(who);
  check("numbers that don't show it say nothing", r.says.length === 0 && r.asks.length === 0, r);
  await talk(who, "x", 2, CHANGES);
  check("and it looks again after a week, not before", (await look(who)).says.length === 0);
  await sql`UPDATE buzzy_advocate_use SET month = 'efficiency:' || ${new Date(Date.now() - 8 * DAY).toISOString().slice(0, 10)}::text || ':' WHERE user_id = ${who} AND month LIKE 'efficiency:%'`;
  check("then it sees it", (await look(who)).says.length === 1);
}
{
  const who = await person("jan_4003", "Jan Novak");
  for (const [i, d] of [3, 9, 20].entries()) await talk(who, String(i), d, ["Make an infographic about my diabetes", "again, my blood sugar is wrong", "no, my doctor said lower", "My doctor says my diabetes is worse, change it"]);
  for (const [i, d] of [2, 8, 14].entries()) await talk(who, "t" + i, d, CHANGES, "Private conversation");
  const r = await look(who);
  check("private conversations are left out", r.says.length === 0 && r.asks.length === 0, r);
}
// Whole conversations at a time, as Opportunities does: one private thing anywhere in one and none of it is counted.
for (const [what, add] of [
  ["a line of theirs", (who: string, s: string) => sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${who}, ${s}, 'user', 'I was diagnosed with diabetes last week')`],
  ["something the rules only suspect", (who: string, s: string) => sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${who}, ${s}, 'user', 'the lump is bigger')`],
  ["an answer", (who: string, s: string) => sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${who}, ${s}, 'assistant', 'Here is what the insulin does')`],
  ["the end of a long message", (who: string, s: string) => sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${who}, ${s}, 'user', ${"Make the infographic bigger. ".repeat(60) + "I was diagnosed with diabetes last week"})`],
  ["something older than the numbers", (who: string, s: string) => sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content, created_at) VALUES (${who}, ${s}, 'user', 'I was diagnosed with diabetes last week', now() - interval '80 days')`],
  ["its board", (who: string, s: string) => sql`INSERT INTO buzzy_whiteboards (user_id, session_id, state, card_count) VALUES (${who}, ${s}, ${JSON.stringify({ v: 2, cards: [{ id: "c", kind: "note", title: "Insulin", body: "Blood sugar chart" }], links: [] })}::jsonb, 1)`],
  ["a paper in it", (who: string, s: string) => sql`INSERT INTO buzzy_papers (id, user_id, company_id, session_id, filename, body) VALUES (${"pp_" + s}, ${who}, '', ${s}, 'scan.pdf', 'I was diagnosed with diabetes last week')`],
] as const) {
  const who = await person(`pam_${what.replace(/\W/g, "")}`, "Pam Rossi");
  for (const [i, d] of [3, 9, 20].entries()) await talk(who, String(i), d, CHANGES);
  await add(who, `sess_${who}_1`);
  const r = await look(who);
  check(`${what}: that whole conversation doesn't count, and two are not enough`, r.says.length === 0 && r.asks.length === 0, r);
}
{
  const who = await person("quin_4009", "Quin Abara");
  // More conversations than are looked at in one go, each of them still counted.
  for (let i = 0; i < 31; i += 1) await talk(who, String(i), i + 1, i % 2 ? CHANGES : ["My wife and I are separating."]);
  const r = await look(who);
  check("and every conversation about work still does", r.says.length === 1 && r.says[0]!.includes("asked for an infographic 15 times, and for changes to them 45 times"), r);
}
{
  const who = await person("kim_4004", "Kim Osei");
  const job = await createScheduledJob(sql, who, { name: "Monday report", prompt: "Write a report of the week", cadence: "weekly" });
  const id = job.ok ? job.job.id : "";
  const row = { id, user_id: who, company_id: null, name: "Monday report", prompt: "", cadence: "weekly" };
  for (let i = 0; i < 5; i += 1) { await saveScheduledDraft(sql, row, "draft " + i); await sql`UPDATE buzzy_jobs SET id = ${`sched_kim_${i}`}, created_at = now() - ${40 - i * 7}::int * interval '1 day', updated_at = now() - ${40 - i * 7}::int * interval '1 day' WHERE user_id = ${who} AND id NOT LIKE 'sched_kim_%'`; }
  const r = await look(who);
  check("a scheduled job nobody does anything with: it says how many, asks, and says what it can't see", r.asks.length === 1 && /^“Monday report” made 5 drafts since \w+ \d+, and you haven't changed, accepted or talked about any of them\. Shall I turn it off\?$/.test(r.asks[0]!.title) && /can't see whether you read them/.test(r.asks[0]!.why), r);
  await answerAsk(sql, who, r.asks[0]!.id, "yes");
  check("a yes turns it off, and only off", (await sql<{ enabled: boolean }>`SELECT enabled FROM buzzy_scheduled_jobs WHERE id = ${id}`)[0]?.enabled === false);
  await sql`UPDATE buzzy_scheduled_jobs SET enabled = true WHERE id = ${id}`;
  await sql`UPDATE buzzy_jobs SET data = data || '{"approved":true}'::jsonb WHERE id = 'sched_kim_2'`;
  await sql`DELETE FROM buzzy_advocate_use WHERE user_id = ${who} AND month LIKE 'efficiency:%'`;
  check("one accepted draft is enough to leave it alone", (await look(who)).asks.length === 0);
}
{
  const who = await person("lea_4005", "Lea Fontaine");
  for (let i = 0; i < 7; i += 1) await talk(who, "d" + i, i * 3, Array.from({ length: 4 }, () => "What does this word on the invoice mean?"), "Questions", { model: "big/one", cost: 0.05, out: 60 });
  for (let i = 0; i < 7; i += 1) await talk(who, "e" + i, i * 3, Array.from({ length: 4 }, () => "What does this word on the invoice mean?"), "Questions", { model: "small/one", cost: 0.004, out: 60 });
  check("on BeeZilla's own plan the price of an AI is not theirs, so nothing is said", (await look(who)).says.length === 0);
  await sql`DELETE FROM buzzy_advocate_use WHERE user_id = ${who} AND month LIKE 'efficiency:%'`;
  const { sealSecret } = await import("../src/lib/buzzy/userKeys");
  await sql`INSERT INTO buzzy_user_ai_keys (user_id, base_url, model, key_sealed, key_hint) VALUES (${who}, 'https://ai.example/v1', 'big/one', ${sealSecret("k-test")}, 'test')`;
  const says = (await look(who)).says;
  check("with their own key it says what was measured, on both sides, and no more", says.length === 1 && says[0]!.startsWith("In the last 30 days 28 short answers from big/one cost about 5.0 cents each, and 28 from small/one about 0.4 cents each."), says);
}
{
  const who = await person("mia_4006", "Mia Berg");
  for (const [i, d] of [1, 5, 14, 17, 30].entries()) await talk(who, "f" + i, d, ["Make a flyer for the spring sale from this photo"]);
  const r = await look(who);
  check("the same request without a rhythm, about something put in with it: a word about recipes, and no question", r.says.length === 1 && /asked for a flyer on 5 days, in nearly the same words\. A recipe can keep the steps/.test(r.says[0]!) && r.asks.length === 0, r);
}
check("a rhythm is one only when nearly all the gaps say so", E.rhythmOf([1, 8, 15, 22]) === "weekly" && E.rhythmOf([1, 2, 3, 4, 5]) === "daily" && E.rhythmOf([1, 31, 61]) === "monthly" && E.rhythmOf([1, 8, 10, 25]) === null && E.rhythmOf([1]) === null);
for (const [what, prep] of [["at share 0", (w: string) => setShare(sql, w, { share: 0 })], ["paused", (w: string) => setShare(sql, w, { paused: true })], ["in Lockdown", (w: string) => setMode(sql, w, { mode: "lockdown" })]] as const) {
  const who = await person(`ned_${what.replace(/\W/g, "")}`, "Ned Alvarez");
  for (const [i, d] of [3, 9, 20].entries()) await talk(who, String(i), d, CHANGES);
  await prep(who);
  const r = await look(who);
  check(`${what} nobody looks at their numbers`, r.says.length === 0 && r.asks.length === 0, r);
}
{
  const who = await person("oli_4008", "Oli Stein");
  for (const [i, d] of [3, 9, 20].entries()) await talk(who, String(i), d, CHANGES);
  await approvalsRoute(sql, who, "PUT", "rules", { category: "ask_hive", rule: "never" }, new URLSearchParams());
  check("who said never to the Hive doesn't hear about it here either", (await look(who)).says.length === 0);
  const kept = await sql<{ month: string }>`SELECT month FROM buzzy_advocate_use WHERE month LIKE 'efficiency:%'`;
  check("what is written down about it is the kind of thing, never words of theirs", kept.every((k) => /^efficiency:\d{4}-\d\d-\d\d:(?:(?:changes|repeat|unused|model):[\w ./-]+)?$/.test(k.month)), kept);
}

{
  // Somebody who asks for logos all day, each time for another one: the look may not hold up everybody else's requests.
  const who = await person("pam_4009", "Pam Dorsey");
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) SELECT 'pam_' || n, ${who}, 'Logos' FROM generate_series(1, 50) n`;
  // Every one about something else, so that no two are alike and each is held against all the others.
  const about = "bakery florist garage school band museum clinic farm studio library bridge harbour circus garden tailor orchard bicycle lantern pottery bookshop aquarium sailing carpet window candle mountain river teapot violin umbrella telescope chimney blanket ladder compass feather marble saddle walnut ribbon".split(" ");
  const texts = Array.from({ length: 500 }, (_, i) => `Make a logo for the ${[1, 7, 11, 17, 23, 29].map((k, n) => about[(i * k + n * 13 + Math.floor(i / 40) * (n + 1)) % 40]).join(" ")}`);
  await sql.query("INSERT INTO buzzy_chat_messages (user_id, session_id, role, content, created_at) SELECT $1, 'pam_' || (1 + n % 50), 'user', t, now() - n * interval '1 minute' FROM unnest($2::text[]) WITH ORDINALITY AS x (t, n)", [who, texts]);
  let last = performance.now(), longest = 0;
  const beat = setInterval(() => { longest = Math.max(longest, performance.now() - last); last = performance.now(); }, 5);
  const from = performance.now();
  await look(who);
  clearInterval(beat);
  longest = Math.max(longest, performance.now() - last);
  check("a look at five hundred requests doesn't hold up everybody else", longest < 300 && performance.now() - from < 5000, [Math.round(longest), Math.round(performance.now() - from)]);
}
{
  // Somebody with a lot to say: what BeeZilla learns from is what they said lately, not what they said first.
  const who = await person("quin_4010", "Quin Abara");
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('quin_old', ${who}, 'Old work'), ('quin_new', ${who}, 'New work')`;
  await sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content, created_at) SELECT ${who}, 'quin_old', 'user', 'Sort the receipts of box ' || n, now() - interval '20 days' + n * interval '1 minute' FROM generate_series(1, 1300) n`;
  await sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES (${who}, 'quin_new', 'user', 'Make a poster for the spring market')`;
  const work = await A.workOf(sql, who, await (await import("../src/lib/buzzy/privacyFirst")).whoIs(sql, who));
  check("the newest work is in what it thinks about, however much there was before", work.text.includes("poster for the spring market"), work.text.slice(0, 200));
}

model.close();
await (await getPglite()).close();
if (failed) console.error(`\n${failed} failed`); else console.log("\nall good");
process.exit(failed ? 1 : 0);
