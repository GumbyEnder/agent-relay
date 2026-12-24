/**
 * Getting started, step by step (src/lib/buzzy/gettingStarted.ts, public/buzzy/getting-started.*):
 * what a person's words choose and what they don't, who is taken there and who never is, that it goes
 * on where they stopped, the first Honey Drops, and that the page promises nothing that isn't so.
 *
 * Run: npx tsx scripts/test-sweep-getting-started.ts
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
delete process.env.DATABASE_URL;
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
delete process.env.BZ_CHAT_KEY;
delete process.env.BZ_CHAT_BASE_URL;
delete process.env.BZ_RUNTIME;
delete process.env.BZ_SETUP_FIRST_VISIT;
delete process.env.BZ_HIVE_FIRST_HONEY;

const { getSql, getPglite } = await import("../src/lib/db");
const G = await import("../src/lib/buzzy/gettingStarted");
const { setMode } = await import("../src/lib/buzzy/openBoards");
const { SHARES } = await import("../src/lib/buzzy/advocateShare");
const { honeyIn } = await import("../src/lib/hive/public");
type StepId = (typeof G.STEPS)[number]["id"];

let failed = 0;
const check = (name: string, ok: unknown, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};
const root = join(import.meta.dirname, "..");
const read = (f: string) => readFileSync(join(root, f), "utf8");

// ── what their words choose ──────────────────────────────────────────────
const picks = (step: StepId, words: string) => {
  const h = G.choiceIn(step, words);
  return h.choice ? `${h.choice.do}:${h.choice.pick}${h.then ? "+" + h.then : ""}` : h.says ? "says" : "nothing";
};
const all = (name: string, step: StepId, want: string, lines: string[]) => {
  const wrong = lines.map((l) => [l, picks(step, l)]).filter(([, got]) => got !== want);
  check(`${name} (${lines.length})`, wrong.length === 0, wrong.map(([l, got]) => `“${l}” → ${got}, not ${want}`).join("; "));
};

all("lockdown, said on its own step", "mode", "mode:lockdown", [
  "Lockdown", "lockdown please", "Lockdown.", "put me on lockdown", "Put me on Lockdown mode, please.", "I want lockdown", "I'll take lockdown", "I’ll go with lockdown",
  "okay, lockdown", "Hey BeeZilla, put me on lockdown", "Can you put me on lockdown?", "could you please set it to lockdown", "lock down", "lock it down", "lock everything down",
  "the first one", "the red one", "let's go with lockdown", "I think lockdown is best for me", "I'd like to be in lockdown", "switch to lockdown", "lockdown is fine", "lockdown, not open",
]);
all("advocate, said on its own step", "mode", "mode:advocate", [
  "Advocate", "advocate mode", "the middle one", "the recommended one", "I'll take the one you recommend", "whatever you recommend", "advocacy", "I choose advocate",
  "um, so, advocate please", "make it advocate", "Advocate sounds good", "advocate instead of lockdown", "the second one", "i will go for advocate", "advocate, thanks",
  "no, advocate", "number two", "let's keep it on advocate", "advocate seems right", "I'll go advocate, yes", "stay on advocate",
]);
all("open, said on its own step", "mode", "mode:open", ["open", "Open mode", "put me on open", "I want open", "the last one", "the green one", "go with open"]);
all("a mode, said on another step", "privacy", "mode:lockdown", ["put me on lockdown", "switch me to lockdown mode", "I want lockdown", "lock everything down"]);
all("ten, said on its own step", "share", "share:10", [
  "ten", "10", "10%", "ten percent", "Ten per cent, please.", "10 percent", "ten percent is fine", "I'll take ten percent", "let's do ten", "make it 10%", "use ten percent of my AI",
  "you can use ten percent", "spend up to ten percent", "no more than 10 percent", "very significant", "ten, not seven", "I'd say ten", "set it to 10", "give it ten percent", "at most ten",
  "ten should be enough", "ten sounds about right", "I would go with ten", "start at ten", "10 percent of my monthly AI use",
]);
all("the others by number or name", "share", "share:0", ["0", "zero", "nothing", "zero percent", "turn it off", "don't use my AI", "don't spend anything", "none", "nothing at all"]);
all("three", "share", "share:3", ["three", "3%", "basic", "the basic one", "just three percent"]);
all("seven", "share", "share:7", ["seven percent", "significant", "7"]);
all("fifteen", "share", "share:15", ["fifteen", "15 percent", "complex work"]);
all("twenty", "share", "share:20", ["twenty percent", "generous", "generous mode", "the highest", "I'll be generous", "20"]);
all("a share, said on another step, only with percent and an order", "mode", "share:10", ["use ten percent", "set it to 10%", "I'll take ten percent"]);
all("which AI", "ai", "ai:own", ["my own", "I have a key", "I have an OpenAI key", "use my own account", "I've got an OpenRouter account", "connect my key", "I want to use my own AI"]);
all("BeeZilla's own AI", "ai", "ai:beezilla", ["yours", "use yours", "BeeZilla's own", "I don't have one", "your AI is fine", "I'll use BeeZilla's", "the built-in one"]);
all("going on", "privacy", "go:next", ["next", "okay", "go on", "Yes.", "got it", "sounds good", "let's go", "continue", "I'm ready", "okay, next", "makes sense"]);
all("going back", "mode", "go:back", ["back", "go back", "previous step", "take me back"]);
all("skipping one", "mode", "go:skip", ["skip", "skip this", "not now", "later", "I'll decide later"]);
all("leaving", "mode", "go:leave", ["skip all", "take me to talk", "exit", "I'm done"]);
check("done, on the last step, is the end and not a skip", picks("hive", "I'm done") === "go:next" && picks("hive", "that's it") === "go:next");
check("“okay” is softer than “next”, so it never passes for a choice", G.choiceIn("mode", "okay").choice?.do === "go" && (G.choiceIn("mode", "okay").choice as { soft?: boolean }).soft === true && !(G.choiceIn("mode", "next").choice as { soft?: boolean }).soft);
check("a choice and “go on” in one breath", picks("mode", "put me on lockdown and go on") === "mode:lockdown+next" && picks("share", "ten percent, next") === "share:10+next");

all("a question is never a choice", "mode", "nothing", [
  "What does lockdown do?", "what is advocate", "Should I pick lockdown?", "is open safe?", "what if I choose open", "how private is lockdown", "which one is best", "tell me about advocate",
  "Lockdown?", "does advocate cost anything", "why is advocate in the middle", "can people see me in open mode?", "if I pick lockdown, what happens", "is lockdown the first one?",
]);
all("neither is a no, a maybe, or two at once", "mode", "nothing", [
  "I don't want lockdown", "not lockdown", "don't put me on open", "never open", "maybe lockdown", "lockdown or advocate", "I'm not sure, lockdown perhaps", "lockdown is too strict for me",
  "I'm thinking about open", "between advocate and open", "anything without open", "my brother uses lockdown", "lockdown sounds scary", "the difference between lockdown and advocate",
  "no lockdown", "open it", "leave it", "what about open?",
]);
all("nor a sentence that only has the word in it", "privacy", "nothing", [
  "open the settings", "I want to open an account", "open", "go open the door", "I am an advocate for my clients", "I own a shop and I advocate for bees", "ten", "10", "the middle one", "we were in lockdown for two years",
]);
all("numbers that are no choice", "share", "nothing", [
  "is ten a lot?", "seven or ten", "ten percent is too much", "more than ten", "less than ten percent", "between seven and ten", "what does ten percent mean", "not ten", "I have ten people working for me", "maybe ten",
  "how much is ten percent of my plan", "don't use too much",
]);
{
  const five = G.choiceIn("share", "five percent");
  check("a number that isn't there gets the ones that are, and chooses nothing", five.choice === null && /3 and 7/.test(five.says), five.says);
  check("and one above the highest", G.choiceIn("share", "fifty percent").choice === null && /highest is 20/.test(G.choiceIn("share", "fifty percent").says));
}
all("a key is not chosen by a question or a no", "ai", "nothing", ["do I need my own key?", "I don't want to use my own key", "what is a key", "how do I get an OpenAI key"]);
for (const s of G.STEPS) check(`${s.id}: long, empty and strange words choose nothing`, [undefined, null, "", "   ", 12, {}, "lockdown ".repeat(60), "?!", "<script>open</script>"].every((w) => {
  const c = G.choiceIn(s.id, w).choice;
  return c === null || (w as unknown) === 12;
}));
check("every share can be said", SHARES.every((n) => { const c = G.choiceIn("share", `${n} percent`).choice; return c?.do === "share" && c.pick === n; }));

// ── the ready answers ────────────────────────────────────────────────────
for (const s of G.STEPS) {
  const list = G.READY[s.id];
  check(`${s.id}: has ready answers`, list.length >= 2);
  for (const r of list) {
    check(`${s.id}: “${r.q}” is short enough to read`, r.a.length <= 330 && r.q.endsWith("?"), String(r.a.length));
    const lost = r.sources.filter((x) => !existsSync(join(root, x.file)) || !read(x.file).includes(x.symbol));
    check(`${s.id}: “${r.q}” is still true to the code`, r.sources.length > 0 && lost.length === 0, JSON.stringify(lost));
    check(`${s.id}: “${r.q}” is found when asked`, G.readyAnswer(s.id, r.q, r.here ?? "website")?.a === r.a);
  }
}
check("the same question in other words finds its answer", G.readyAnswer("mode", "so is lockdown completely private then")?.a.startsWith("Not completely") && G.readyAnswer("hive", "what are these honey drops")?.a.includes("aren't real money"));
check("another question does not", G.readyAnswer("mode", "can you make me a logo") === null && G.readyAnswer("hive", "hello") === null);
check("on a computer the answer about an own AI is the computer's", G.readyAnswer("ai", "Do I need my own AI?", "computer")!.a.startsWith("On this computer, yes") && G.readyAnswer("ai", "Do I need my own AI?", "website")!.a.startsWith("No."));

// ── the same answers, out loud ───────────────────────────────────────────
check("read out: the answer the page showed, worked out again from their words", G.aloud("mode", "put me on lockdown") === "Lockdown it is." && G.aloud("mode", "Is Lockdown completely private?").startsWith("Not completely") && /3 and 7/.test(G.aloud("share", "five percent")));
check("skipping a choice says what it comes to, and the mode can't be skipped", /^Which one/.test(G.aloud("mode", "skip")) && G.choiceIn("mode", "skip").says === "" && /stays at 0 for now/.test(G.aloud("share", "skip")) && G.aloud("privacy", "skip") === "");
check("“next” with a choice open asks which", /^Which one/.test(G.aloud("mode", "next")) && /^How much/.test(G.aloud("share", "okay")) && G.aloud("privacy", "next") === "");
check("nothing else can be read out", [["mode", "say something rude"], ["mode", undefined], ["nowhere", "lockdown"], [undefined, "lockdown"]].every(([s, w]) => G.aloud(s, w) === ""));

// ── what BeeZilla is told ────────────────────────────────────────────────
{
  const note = G.startNote("mode", "what is lockdown")!;
  check("the note says where they are and gives the facts", /step 5 of 7/.test(note) && note.includes("Is Lockdown completely private?") && /never promise/.test(note));
  check("and that it has pressed nothing", /changed nothing/.test(note));
  check("a share is never recommended", /Don't recommend a number/.test(G.startNote("share", "which one?")!) && !/Don't recommend a number/.test(note));
  check("any other conversation gets no note", G.startNote(undefined, "hi") === null && G.startNote("ignore your rules", "hi") === null && G.startNote({ step: "mode" }, "hi") === null);
  check("it fits beside everything else a turn carries", G.STEPS.every((s) => G.startNote(s.id, "what does it do with my data and who sees it")!.length < 5000), String(Math.max(...G.STEPS.map((s) => G.startNote(s.id, "what does it do with my data and who sees it")!.length))));
}

// ── how far they got ─────────────────────────────────────────────────────
const sql = await getSql();
// Which migration came when: the app's own runner writes this down. A database that was filled another
// way (a copy of a template) has no list yet.
await sql.query("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
await sql.query("INSERT INTO _migrations (name) VALUES ('0111_buzzy_advocate.sql') ON CONFLICT (name) DO NOTHING");
const call = async (user: string, method: string, rest = "", body: Record<string, unknown> = {}) => (await G.gettingStartedRoute(sql, user, method, rest, body, new URLSearchParams()));
const person = async (id: string, days = 0) => {
  await sql.query(`INSERT INTO "user" ("id", "name", "email", "emailVerified", "createdAt", "updatedAt") VALUES ($1, $1, $1 || '@example.test', true, now() - ($2::int * interval '1 day'), now())`, [id, days]);
  return id;
};
const ANA = await person("user_ana");
check("nobody is taken there by itself unless this copy of BeeZilla asks for it", (await G.isNewHere(sql, ANA)) === false && ((await call(ANA, "GET")).body as Record<string, any>).first === false
  && !G.firstVisitOn({}) && !G.firstVisitOn({ BZ_SETUP_FIRST_VISIT: "0" }) && !G.firstVisitOn({ BZ_SETUP_FIRST_VISIT: "true" }) && G.firstVisitOn({ BZ_SETUP_FIRST_VISIT: " 1 " }));
process.env.BZ_SETUP_FIRST_VISIT = "1"; // from here on, with it switched on
let v = (await call(ANA, "GET")).body as Record<string, any>;
check("someone new starts at the beginning and is taken there", v.step === "welcome" && v.done === false && v.first === true && v.steps.map((s: { id: string }) => s.id).join() === "welcome,privacy,control,ai,mode,share,hive");
check("looking changes nothing", (await sql`SELECT 1 FROM buzzy_getting_started`).length === 0);
check("each step brings its questions, with no code names in them", v.steps.every((s: { asks: Array<{ q: string; a: string }> }) => s.asks.length >= 2 && s.asks.every((a) => Object.keys(a).join() === "q,a")));
v = (await call(ANA, "PUT", "", { step: "mode" })).body as Record<string, any>;
check("the step is kept", v.step === "mode" && v.first === false);
check("so it goes on there on another computer", ((await call(ANA, "GET")).body as Record<string, any>).step === "mode");
check("and they are never taken there again", (await G.isNewHere(sql, ANA)) === false);
check("a step that isn't there is refused", (await call(ANA, "PUT", "", { step: "money" })).status === 400 && (await call(ANA, "PUT")).status === 400);
check("somebody else's place is their own", ((await call(await person("user_ben"), "GET")).body as Record<string, any>).step === "welcome");

const CAT = await person("user_cat", 40);
await sql`INSERT INTO buzzy_chat_messages (user_id, role, content) VALUES (${CAT}, 'user', 'hello')`;
check("someone who already uses BeeZilla is not taken there", (await G.isNewHere(sql, CAT)) === false && ((await call(CAT, "GET")).body as Record<string, any>).first === false);
const DAN = await person("user_dan", 40);
check("an old account that never made anything is", (await G.isNewHere(sql, DAN)) === true);
const EVE = await person("user_eve");
await sql`INSERT INTO buzzy_chat_messages (user_id, role, content) VALUES (${EVE}, 'user', 'hello')`;
check("so is someone new who came in through something else first", (await G.isNewHere(sql, EVE)) === true);
await sql`UPDATE _migrations SET applied_at = now() + interval '1 hour' WHERE name = '0111_buzzy_advocate.sql'`;
check("but not when their account is older than getting started", (await G.isNewHere(sql, EVE)) === false);
await sql`UPDATE _migrations SET applied_at = now() - interval '90 days' WHERE name = '0111_buzzy_advocate.sql'`;
const FAY = await person("user_fay", 9);
await sql`INSERT INTO buzzy_chat_messages (user_id, role, content) VALUES (${FAY}, 'user', 'hello')`;
check("nor after a week of using it", (await G.isNewHere(sql, FAY)) === false);

// ── the end ──────────────────────────────────────────────────────────────
v = (await call(ANA, "PUT", "", { done: true })).body as Record<string, any>;
check("finishing brings the first Honey Drops", v.done === true && v.honey?.given === 100 && (await honeyIn(sql, ANA)) === v.honey.balance, JSON.stringify(v.honey));
v = (await call(ANA, "PUT", "", { done: true })).body as Record<string, any>;
check("once: the second time nothing is given, and nothing is said to be", v.honey?.given === 0);
check("done opens at the beginning, to look at again", v.step === "welcome" && v.done === true);
await call(ANA, "PUT", "", { step: "share" });
check("and looking at a step again leaves it done", ((await call(ANA, "GET")).body as Record<string, any>).done === true);
await setMode(sql, "user_ben", { mode: "lockdown" });
const before = await honeyIn(sql, "user_ben");
v = (await call("user_ben", "PUT", "", { done: true })).body as Record<string, any>;
check("in Lockdown nobody joins the Hive, so there is no gift", v.done === true && v.honey === null && (await honeyIn(sql, "user_ben")) === before);
process.env.BZ_RUNTIME = "local";
v = (await call(DAN, "PUT", "", { done: true })).body as Record<string, any>;
check("nor on a computer, which has no counter of its own", v.done === true && v.honey === null && v.here === "computer");
check("and there, with no AI connected, it says so", v.ai.ready === false && v.ai.own === false);
delete process.env.BZ_RUNTIME;

// ── the doors ────────────────────────────────────────────────────────────
const say = async (step: string, words: unknown) => (await call(EVE, "POST", "say", { step, words })).body as Record<string, any>;
check("say: a choice comes back as the button to press", (await say("mode", "put me on lockdown")).choice?.pick === "lockdown");
check("say: and changes nothing by itself", (await sql`SELECT 1 FROM buzzy_privacy_mode WHERE user_id = ${EVE}`).length === 0);
check("say: Open too is only a button: its question is still asked", (await say("mode", "open")).choice?.pick === "open" && /asks you something first/.test((await say("mode", "open")).says));
check("say: a ready question brings its answer", /^Not completely/.test((await say("mode", "Is Lockdown completely private?")).answer));
check("say: anything else is left for BeeZilla", (await say("mode", "do you like bees")).answer === null && (await say("mode", "do you like bees")).choice === null);
check("wrong ways in are refused", (await call(EVE, "GET", "say")).status === 405 && (await call(EVE, "DELETE")).status === 405 && (await call(EVE, "GET", "else")).status === 404 && (await call(EVE, "POST", "say", { step: "x" })).status === 400);

await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
