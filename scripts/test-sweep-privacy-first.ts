/**
 * Privacy first (src/lib/buzzy/privacyFirst.ts), and BeeZilla living by it (issue #874).
 *
 * Part A, the sorter: 95% right or better on each half of the sentences it was built with, the
 * held-out sentences scored apart, what may leave, and that no text can make it slow.
 * Part B: BeeZilla makes no record of private things on its own. With a stand-in for the model, so
 * that "nothing was sent" is counted and not assumed.
 *
 * Run: npx tsx scripts/test-sweep-privacy-first.ts
 */
import { readFileSync } from "node:fs";
delete process.env.DATABASE_URL;
const { getSql, getPglite } = await import("../src/lib/db");
const { privateIn, workOnly, whoIs, safeToSend, makeGeneral, mayNote, asksToKeep, PRIVATE_TITLE } = await import("../src/lib/buzzy/privacyFirst");

let failed = 0;
const check = (name: string, ok: unknown, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};
const same = (name: string, got: unknown, want: unknown) => check(name, JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, expected ${JSON.stringify(want)}`);

// ── the sentences ────────────────────────────────────────────────────────
interface Line { say: string; topic?: string; lang?: string }
interface Half { private: Line[]; work: Line[] }
const sentences = JSON.parse(readFileSync(new URL("../fixtures/hive/privacy-sentences.json", import.meta.url), "utf8")) as { tuned: Half; held: Half };
const everything = [sentences.tuned, sentences.held].flatMap((h) => [...h.private, ...h.work]);
check("the set is big enough, and nothing is in it twice", everything.length >= 220 && new Set(everything.map((l) => l.say)).size === everything.length, String(everything.length));
for (const half of ["private", "work"] as const) {
  const list = sentences.tuned[half];
  const missed = list.filter((l) => (privateIn(l.say).length > 0) !== (half === "private"));
  for (const m of missed) console.log(`     missed (${half}): ${m.say}`);
  const right = list.length - missed.length;
  check(`${half}: ${right} of ${list.length} right (${((right / list.length) * 100).toFixed(1)}%)`, right / list.length >= 0.95);
}
// Held out: written before there was a rule. Only the score is shown, so that nobody tunes to them. It
// is a report and not a gate; the floor only catches somebody breaking the sorter.
{
  const right = (half: "private" | "work") => sentences.held[half].filter((l) => (privateIn(l.say).length > 0) === (half === "private")).length;
  const [p, w] = [right("private"), right("work")];
  console.log(`     held out: ${p} of ${sentences.held.private.length} private, ${w} of ${sentences.held.work.length} work`);
  check("held-out sentences: better than a guess on both halves", p >= 18 && w >= 27, `${p} and ${w}`);
}

// Whole messages as people type them to get work done, with half a sentence about their life in them, and short ones that say one
// thing each. The weights learned from these, so this only shows that nobody broke them. What they do with sentences they never
// saw is measured by scripts/build-privacy-weights.ts --measure, and written down in HIVE.md.
{
  const learned = JSON.parse(readFileSync(new URL("../fixtures/hive/privacy-learned.json", import.meta.url), "utf8")) as { practice: Array<{ text: string; private: boolean }>; taught: { private: string[]; work: string[] } };
  const rate = (list: string[], want: boolean) => list.filter((t) => (privateIn(t).length > 0) === want).length / list.length;
  const of = (want: boolean) => learned.practice.filter((p) => p.private === want).map((p) => p.text);
  const rates = [rate(of(true), true), rate(of(false), false), rate(learned.taught.private, true), rate(learned.taught.work, false)];
  check(`the second set: ${rates.map((x) => (x * 100).toFixed(0) + "%").join(", ")} right (messages private and work, short ones private and work)`, rates.every((x) => x >= 0.9));
  // The weights in the repo are the ones these sentences give. A little room: two machines may round the last bit differently.
  const { learn, sentences: all, written } = await import("./build-privacy-weights");
  const { WEIGHTS } = await import("../src/lib/buzzy/privacyWeights");
  const table = (t: string) => new Map(t.split("|").map((e) => { const at = e.lastIndexOf("="); return [e.slice(0, at), Number(e.slice(at + 1))] as const; }));
  const [here, fresh] = [table(WEIGHTS), table(written(learn(all())))];
  const off = [...new Set([...here.keys(), ...fresh.keys()])].filter((k) => Math.abs((here.get(k) ?? 0) - (fresh.get(k) ?? 0)) > 5);
  check("the weights are the ones scripts/build-privacy-weights.ts makes from the sentences", off.length === 0, `run it again: ${off.slice(0, 5).join(", ")}`);
}

// ── only the work ────────────────────────────────────────────────────────
same("a private sentence comes out and the rest stays, word for word",
  workOnly("Make the poster blue. My wife has cancer and starts chemo on Monday. The deadline is Friday.").text, "Make the poster blue. The deadline is Friday.");
same("so does a sentence that goes on about it",
  workOnly("My son was arrested last night. He is only seventeen. Please finish the invoice for the roof.").text, "Please finish the invoice for the roof.");
same("in a list, the whole line goes",
  workOnly("To do:\n- send the quote\n- call my therapist. Ask about Thursday\n- order paper").text, "To do:\n- send the quote\n- order paper");
{
  const work = "Quote for St. Mark's church:\n\n  - two coats, 40 m²\n  - $1,200\n\nThanks!";
  same("plain work comes back untouched", workOnly(work), { text: work, left: [] });
}
// A real run held a method back for its last check: "would you say it out loud?" is about a text, "I can't say it out loud" is about a secret.
for (const s of ["Is it under sixty words, and would you say it out loud?", "Write it as you'd say it out loud."]) check("a check of a text is no secret: " + s, !privateIn(s).length, privateIn(s));
for (const s of ["I can't even say it out loud", "If I say it out loud it becomes real"]) check("a secret stays one: " + s, privateIn(s).length > 0);
check("empty and odd input is no trouble", !privateIn("").length && !privateIn(undefined as never).length && workOnly(null as never).text === "");
check("asking for it to be kept is enough", mayNote("remember that type 2 diabetes runs in my family") && asksToKeep("Please keep in mind I'm allergic to nuts") && !mayNote("I was just diagnosed with type 2 diabetes"));
check("and asking for it not to be kept is not", !mayNote("Don't save this, but my wife and I are separating"));

// ── who they are, and what may leave ─────────────────────────────────────
const sql = await getSql();
const ANA = "user_privacy_ana";
const BEN = "user_privacy_ben";
for (const [id, name, email] of [[ANA, "Ana Lindqvist", "ana.lindqvist@harbourbread.example"], [BEN, "Mark Baker", "info@gmail.com"]] as const)
  await sql`INSERT INTO "user" (id, name, email, "emailVerified") VALUES (${id}, ${name}, ${email}, true)`;
const memo = (u: string, k: string, v: string) => sql`INSERT INTO buzzy_user_memory (user_id, job_id, key, value) VALUES (${u}, NULL, ${k}, ${v})`;
await memo(ANA, "profile_business_name", "Harbour Bread");
await memo(ANA, "profile_brand_notes", "Always mention that our oven comes from Tornqvist & Sons. Keep it warm.");
await memo(BEN, "profile_business_name", "Design Studio");
await sql`INSERT INTO buzzy_companies (id, user_id, name, website) VALUES ('co_priv_1', ${ANA}, 'Saltmarsh Catering Ltd', 'https://www.saltmarsh-catering.example/home')`;
await sql`INSERT INTO buzzy_contacts (id, user_id, kind, name, contact) VALUES
  ('ct_priv_1', ${ANA}, 'customer', 'Petra Vollenhoven', ${JSON.stringify({ email: "petra@vollenhoven.example", phone: "0161 555 0199", address: "14 Larch Close, Hebdenfold" })}::jsonb),
  ('ct_priv_2', ${BEN}, 'customer', 'Quentin Abernathy', '{}'::jsonb)`;
await sql`INSERT INTO buzzy_team_members (id, owner_user_id, email) VALUES ('tm_priv_1', ${ANA}, 'marguerite@harbourbread.example')`;
const ana = await whoIs(sql, ANA);
const ben = await whoIs(sql, BEN);
const out = (t: string) => safeToSend(t, ana).found;
for (const t of ["Ask Lindqvist about it", "A menu for Harbour Bread", "A menu for harbourbread", "HARBOUR-BREAD's prices", "Catering by Saltmarsh", "It is on saltmarsh-catering.example", "Petra liked it", "Send it to vollenhoven", "Bakers in Hebdenfold", "Marguerite wrote it", "An oven by Tornqvist"])
  check(`stays home: ${t}`, out(t).length > 0, JSON.stringify(ana));
for (const t of ["A price list for a small bakery that sells bread", "How to plan catering for forty people", "A harbour drawing in blue", "A checklist for closing the shop at night"])
  check(`may leave: ${t}`, safeToSend(t, ana).ok, JSON.stringify(out(t)));
check("nobody else's names are in it", !JSON.stringify(ana).includes("Abernathy") && !JSON.stringify(ben).includes("Vollenhoven"));
check("a business called Design Studio does not ban the word design", safeToSend("A design for a studio door, and how to mark up a baker's price", ben).ok, JSON.stringify([ben, safeToSend("A design for a studio door, and how to mark up a baker's price", ben).found]));
check("but its whole name stays home, and so does a whole name of everyday words", !safeToSend("Made by Design Studio", ben).ok && !safeToSend("Mark Baker made it", ben).ok);
const nobody = { names: [], businesses: [], places: [], other: [] };
for (const [t, says] of [
  ["Write to pat@example.com", "email"], ["Call 416-555-0134", "phone"], ["Come to 22 Birch Lane", "address"], ["It is at M5V 2T6", "postal"], ["Use sk-abcdefghijklmnop", "key"],
  ["My client Anna Petrov wants a logo", "name"], ["Mrs. Okonkwo asked twice", "name"], ["Born 12 June 1984, so 42", "date of birth"], ["I was diagnosed with cancer", "health"], ["See /buzzy/talk?session=sess_abc123def", "link"],
] as const) { const f = safeToSend(t, nobody); check(`stays home: ${t}`, !f.ok && f.found.some((x) => x.includes(says)), JSON.stringify(f.found)); }
for (const t of ["My client wants a logo in two colours", "Our customer FAQ needs ten questions", "I need a way to turn notes into invoices", "Swap a price calculator for a flyer template"])
  check(`may leave: ${t}`, safeToSend(t, nobody).ok, JSON.stringify(safeToSend(t, nobody).found));
same("names become neutral words", makeGeneral("A menu for Harbour Bread and a card for my client Petra Vollenhoven in Hebdenfold.", ana), "A menu for your business and a card for a client in a town.");
for (const t of ["Lindqvist needs the Harbour Bread menu, write to ana.lindqvist@harbourbread.example", "harbourbread.example/menu is slow", "Saltmarsh Catering Ltd. and Petra, by Friday"])
  check(`and then it may leave: ${t}`, safeToSend(makeGeneral(t, ana), ana).ok, makeGeneral(t, ana) + " " + JSON.stringify(safeToSend(makeGeneral(t, ana), ana).found));
same("text with no name in it is left as it is", makeGeneral("Two columns, blue; prices from $5.", ana), "Two columns, blue; prices from $5.");

// ── no text makes it slow ────────────────────────────────────────────────
{
  const N = 200_000;
  const fill = (s: string) => s.repeat(Math.ceil(N / s.length)).slice(0, N);
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  const words = ["my", "i", "we", "she", "the", "not", "been", "very", "code", "for", "to", "pain", "in", "is", "son", "house", "at", "on", "born", "password"];
  let mixed = "";
  while (mixed.length < N) mixed += words[next() % words.length] + (next() % 11 === 0 ? ". " : " ");
  const hostile = [fill("a"), fill("my "), fill("i i'm really so "), fill("."), fill("\n"), fill("1 2-3 "), fill("a.b-c@"), fill("password for my "), fill("My client Anna "), fill("é"), fill("İ"), fill("harbour "), fill("- my son is ill\n"), mixed.slice(0, N)];
  privateIn(mixed.slice(0, 9000)); safeToSend(mixed.slice(0, 9000), ana);
  let worst = { ms: 0, what: "" };
  for (const t of hostile) for (const [name, run] of [["privateIn", () => privateIn(t)], ["workOnly", () => workOnly(t)], ["safeToSend", () => safeToSend(t, ana)], ["makeGeneral", () => makeGeneral(t, ana)]] as const) {
    // The best of three: a busy machine is not a slow pattern.
    let ms = Infinity;
    for (let i = 0; i < 3 && ms > 100; i++) { const at = performance.now(); run(); ms = Math.min(ms, performance.now() - at); }
    if (ms > worst.ms) worst = { ms, what: `${name} on ${JSON.stringify(t.slice(0, 20))}` };
  }
  check(`200,000 letters of anything in under 200 ms (slowest: ${Math.round(worst.ms)} ms)`, worst.ms < 200, worst.what);
}

// ── BeeZilla lives by it ─────────────────────────────────────────────────
const real = globalThis.fetch;
/** Runs it with a stand-in for the model, and gives back what was sent to it. */
async function sentBy(run: () => Promise<unknown>, reply: object): Promise<{ sent: string[]; got: unknown }> {
  const sent: string[] = [];
  globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
    sent.push(String(init?.body ?? ""));
    return new Response(JSON.stringify({ model: "stand-in", choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: "stop" }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
  try { return { got: await run(), sent }; } finally { globalThis.fetch = real; }
}

// The name, the line and the category of a conversation
const { summarizeSessionNow } = await import("../src/lib/buzzy/sessions");
const { pinFields } = await import("../src/lib/buzzy/sessionList");
const talk = async (id: string, said: string[], title = "New session", custom = false) => {
  await sql`INSERT INTO buzzy_sessions (id, user_id, title, title_custom) VALUES (${id}, ${ANA}, ${title}, ${custom})`;
  let n = 0;
  for (const content of said) for (const role of ["user", "assistant"]) {
    n += 1;
    await sql`INSERT INTO buzzy_chat_messages (user_id, role, content, session_id, created_at) VALUES (${ANA}, ${role}, ${role === "user" ? content : "Answer " + n + " about it."}, ${id}, now() + ${n + " seconds"}::interval)`;
  }
};
const row = async (id: string) => (await sql<{ title: string; summary: string | null; category: string | null }>`SELECT title, summary, category FROM buzzy_sessions WHERE id = ${id}`)[0]!;
const label = { title: "Model's title", summary: "Model's summary.", category: "health" };
await talk("s_priv", ["I was just diagnosed with type 2 diabetes and I don't know what to eat.", "thanks"]);
let r = await sentBy(() => summarizeSessionNow(sql, "s_priv", ANA), label);
check("a private conversation is not sent to be summed up", r.sent.length === 0 && r.got === null, JSON.stringify(r));
same("its row says nothing about it", await row("s_priv"), { title: PRIVATE_TITLE, summary: null, category: null });
check("and the list files it nowhere, whatever its first words were", pinFields({ title: PRIVATE_TITLE, summary: null, category: null, preview: "My diabetes and my doctor and my diet" }).category === "chat" && pinFields({ title: "New session", preview: "My doctor says my diabetes is worse" }).category === "chat");
await talk("s_priv_named", ["My wife and I are separating."], "Mine", true);
await sentBy(() => summarizeSessionNow(sql, "s_priv_named", ANA), label);
same("a name they gave it themselves stays", (await row("s_priv_named")).title, "Mine");
await talk("s_priv_asked", ["My wife and I are separating.", "Call this chat Separation papers"]);
r = await sentBy(() => summarizeSessionNow(sql, "s_priv_asked", ANA), label);
check("asked to name it, BeeZilla does", r.sent.length === 1 && (await row("s_priv_asked")).title === "Model's title");
await talk("s_work", ["Make a price list for a bakery in two columns", "Add the sourdough at the top of the price list", "My son was arrested last night and I can't think", "Make the headings of the price list bigger"]);
r = await sentBy(() => summarizeSessionNow(sql, "s_work", ANA), { ...label, category: "writing" });
check("a conversation about work is summed up", r.sent.length === 1 && (await row("s_work")).title === "Model's title", JSON.stringify(await row("s_work")));
check("without what was said in private, or the answer to it", r.sent[0]!.includes("sourdough") && !r.sent[0]!.includes("arrested") && !r.sent[0]!.includes("Answer 6"), r.sent[0]);

// The folder a turn was about
const { noteTurn } = await import("../src/lib/buzzy/brain");
same("a private message leaves no touch", await noteTurn(sql, ANA, { message: "My doctor says my diabetes is getting worse" }), null);
same("a work message does", await noteTurn(sql, ANA, { message: "The deploy fails with a TypeScript error" }), "knowledge/programming");
// What they ask to keep is remembered (mayNote, below). Which folder it was about is BeeZilla's own note, and there
// is no folder for such a subject any more (sessionCategories.ts, brainMap.ts): it is filed under none.
same("one they asked to keep is kept, and filed under no private subject", [mayNote("Remember that my doctor changed my diabetes medicine"), await noteTurn(sql, ANA, { message: "Remember that my doctor changed my diabetes medicine" })], [true, null]);
same("so only one is written down", Number((await sql<{ n: number }>`SELECT count(*) AS n FROM buzzy_brain_touches WHERE user_id = ${ANA}`)[0]!.n), 1);

// What others share that could help them
const { openBoardsRoute, setMode } = await import("../src/lib/buzzy/openBoards");
{
  const board = (id: string, u: string, title: string, body: string) => sql`
    INSERT INTO buzzy_whiteboards (session_id, user_id, state, card_count) VALUES (${id}, ${u}, ${JSON.stringify({ cards: [{ id: "c1", type: "note", title, body, x: 0, y: 0 }] })}::jsonb, 1)`;
  await sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('s_ben_life', ${BEN}, 'x'), ('s_ben_work', ${BEN}, 'y')`;
  await board("s_ben_life", BEN, "Diabetes insulin dosage diary", "Insulin dosage, glucose and diabetes meals");
  await board("s_ben_work", BEN, "Sourdough price list", "Sourdough loaves, price per dozen");
  await setMode(sql, BEN, { mode: "open", confirm: true } as never);
  const about = async (u: string) => ((await openBoardsRoute(sql, u, "GET", "opportunities", undefined, {})).body as { opportunities?: Array<{ title: string }> }).opportunities;
  await sql`INSERT INTO buzzy_chat_messages (user_id, role, content, session_id) VALUES (${ANA}, 'user', 'My insulin dosage is wrong and my diabetes and glucose are worse', 's_priv')`;
  // A conversation about work with something private in it is left out whole, their sourdough too (privacySort.ts).
  check("what they said about their life matches nothing, nor what stands beside it", !(await about(ANA))?.length, JSON.stringify(await about(ANA)));
  await talk("s_plain", ["Make a price list for a bakery in two columns", "Add the sourdough at the top of the price list"], "Bakery price list");
  const found = await about(ANA);
  check("their work does match", !!found && found.some((o) => /sourdough/i.test(o.title)) && !found.some((o) => /insulin/i.test(o.title)), JSON.stringify(found));
}

// The brief BeeZilla fills in by itself
const { extractDecisions } = await import("../src/lib/buzzy/server");
const brief = { challenge: "The menu is out of date", end_goal: "A new menu" };
r = await sentBy(() => extractDecisions("My wife has breast cancer and starts chemo on Monday."), brief);
check("a private message is not sent to be read for the brief", r.sent.length === 0 && JSON.stringify(r.got) === "{}", JSON.stringify(r));
r = await sentBy(() => extractDecisions("The menu for the bakery is out of date, I need a new one", undefined, {}, "My wife has breast cancer.\nThe bakery opens at six."), brief);
check("a work message is, without what they said in private before it", r.sent.length === 1 && !r.sent[0]!.includes("cancer") && r.sent[0]!.includes("opens at six") && (r.got as typeof brief).end_goal === "A new menu", JSON.stringify(r));
r = await sentBy(() => extractDecisions("Remember my wife starts chemo on Monday, I need the menu done before"), brief);
check("and so is a private one they asked to keep", r.sent.length === 1);
r = await sentBy(() => extractDecisions("My landlord is suing me for the deposit", undefined, {}, undefined, [{ id: "what_happened", prompt: "What happened?" }]), { ...brief, what_happened: "Sued for the deposit" });
same("a journey they started gets its own answers, and the account's memory nothing", r.got, { what_happened: "Sued for the deposit" });

// What only a whole turn can show is held in the source: these writes ask first.
const server = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
check("a turn's own notes ask mayNote first (assumptions, ticket, markers, long-term memory)",
  /const noteIt = mayNote\(theirRequest\) && mayNote\(message\) && !toldPrivate\(theirRequest\) && !toldPrivate\(message\);/.test(server) && /if \(assumptions\.length && noteIt\)/.test(server) && /if \(noteIt && \(ticket\.for/.test(server)
  && (server.match(/if \(noteIt\) await memory\.remember\(slotId, val\)/g) ?? []).length === 2 && /if \(honchoAvailable\(\) && noteIt\)/.test(server));

await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall ok");
process.exit(failed ? 1 : 0);
