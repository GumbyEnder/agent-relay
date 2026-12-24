/**
 * Privacy notes (src/lib/buzzy/privacyNotes.ts, aiTerms.ts) on the real schema.
 *
 * Owner, 2026-12-23: "we inform them when we think something they're doing is probably bad for their
 * privacy. But we don't hinder them… we should put that allegedly, we believe that way."
 *
 * What the page does with them: scripts/test-sweep-privacy-notes-page.mjs, and in a real browser
 * scripts/probe-privacy-notes.mjs.
 *
 * Run: npx tsx scripts/test-sweep-privacy-notes.ts
 */
import { readFileSync } from "node:fs";
import type { PrivateFind } from "../src/lib/buzzy/privacyFirst";
delete process.env.DATABASE_URL;
delete process.env.BZ_RUNTIME;
const { getSql, getPglite } = await import("../src/lib/db");
const { AI_TERMS, plainNote, termsFor } = await import("../src/lib/buzzy/aiTerms");
const { gotIt, MOST_NOTES, noteForKey, notesFor, privacyNotesRoute } = await import("../src/lib/buzzy/privacyNotes");
const { setMode } = await import("../src/lib/buzzy/openBoards");
const { boardSharingRoute } = await import("../src/lib/buzzy/boardSharing");
const { pageShareRoute } = await import("../src/lib/buzzy/pageShare");

let failed = 0;
const check = (name: string, ok: unknown, more = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + more : "")); }
};

const sql = await getSql();
type Env = Record<string, string | undefined>;
const WEB: Env = { BZ_CHAT_KEY: "k", BZ_CHAT_BASE_URL: "https://inference-api.nousresearch.com/v1" };
const APP: Env = { ...WEB, BZ_RUNTIME: "local" };
// The real one is being built beside this (privacyFirst.ts). Here: one phrase is private, nothing else is.
const SECRET = "my hip operation";
const find = (text: string): PrivateFind[] => (text.includes(SECRET) ? [{ topic: "health", words: SECRET }] : []);
const nothing = (): PrivateFind[] => [];

let clock = 0;
/** Later than everything before it, so "after they connected it" never depends on how fast this runs. */
const tick = () => new Date(Date.UTC(2026, 11, 24, 8, 0, clock++)).toISOString();
const key = async (who: string, url: string) => {
  await sql`INSERT INTO buzzy_user_ai_keys (user_id, base_url, key_sealed, key_hint, updated_at) VALUES (${who}, ${url}, 'v1.x', '1234', ${tick()}::timestamptz)
    ON CONFLICT (user_id) DO UPDATE SET base_url = EXCLUDED.base_url, updated_at = EXCLUDED.updated_at`;
};
const conversation = (who: string, id: string) => sql`INSERT INTO buzzy_sessions (id, user_id, title) VALUES (${id}, ${who}, 'A plan')`;
const wrote = (who: string, id: string, text: string, role = "user") =>
  sql`INSERT INTO buzzy_chat_messages (user_id, session_id, role, content, created_at) VALUES (${who}, ${id}, ${role}, ${text}, ${tick()}::timestamptz)`;
const ids = async (who: string, s: string, env = WEB, f = nothing) => (await notesFor(sql, who, s, env, f)).map((n) => n.id);
const GOOGLE = "https://generativelanguage.googleapis.com/v1beta/openai";
const AI = "ai:generativelanguage.googleapis.com";

// ── what is said about a company ─────────────────────────────────────────
for (const t of AI_TERMS) {
  const sentences = [...t.believe.split(/(?<=[.)])\s+/), ...t.makePrivate.split(/(?<=\.)\s+|\n/)];
  // An instruction to the person says nothing about the company; everything else about its use does.
  const bare = sentences.filter((s) => /\b(uses?|improve|train|rules|count|passes|leaves)\b/i.test(s) && !/^(Turn|In your)\b/.test(s) && !/as we read/i.test(s));
  check(`${t.name}: every sentence about what it does says "as we read"`, bare.length === 0, bare.join(" | "));
  check(`${t.name}: the terms are named, with where and when they were read`, t.source.name && /^https:\/\//.test(t.source.url) && /^2026-/.test(t.source.read) && t.source.link);
}
check("Google: the date of its terms is said", /effective March 23, 2026/.test(termsFor("generativelanguage.googleapis.com")!.believe));
check("only the Gemini API's own address: Google's paid cloud has other terms", termsFor("GenerativeLanguage.googleapis.com")?.name === "Google" && !termsFor("europe-west1-aiplatform.googleapis.com") && !termsFor("googleapis.com"));
check("a name that only looks like it does not", !termsFor("googleapis.com.example.org") && !termsFor("notgoogleapis.com") && !termsFor("myopenrouter.ai"));
check("a company nobody read the terms of: no words of ours about them", !termsFor("api.openai.com") && !termsFor("api.groq.com") && !termsFor(""));

// ── nothing to say ───────────────────────────────────────────────────────
await conversation("ana", "s_ana");
await wrote("ana", "s_ana", "Make a plan for my logos");
check("BeeZilla's own AI, plain work: no note", (await ids("ana", "s_ana")).length === 0);
check("no conversation named: no note, no error", (await ids("ana", "")).length === 0 && (await ids("ana", "../../etc")).length === 0);

// ── 1. after connecting an AI ────────────────────────────────────────────
await key("ana", GOOGLE);
const first = await noteForKey(sql, "ana", WEB);
check("right after the key: the note about Google", first?.id === AI && first.title === "You plugged in Google" && /As we read its terms, Google uses/.test(first.body), JSON.stringify(first));
check("with how to make it private and where to read it", /Turn on billing/.test(first!.fix) && first!.more?.href === "https://ai.google.dev/gemini-api/terms");
check("not on the board yet: it comes after the first conversation", (await ids("ana", "s_ana")).length === 0);
await wrote("ana", "s_ana", "Here is your plan", "assistant");
check("BeeZilla's own words are not the conversation", (await ids("ana", "s_ana")).length === 0);
await wrote("ana", "s_ana", "And one for my flyers");
const board = await notesFor(sql, "ana", "s_ana", WEB, nothing);
check("after it: on the board, once", board.length === 1 && board[0].id === AI && !!Date.parse(board[0].at), JSON.stringify(board));
check("a note is plain: nothing of the workings goes out", board.every((n) => Object.keys(n).every((k) => ["id", "title", "body", "fix", "at", "more"].includes(k))));
check("somebody else sees nothing of it", (await ids("ben", "s_ana")).length === 0 && (await noteForKey(sql, "ben", WEB)) === null);
await key("ora", "https://api.openai.com/v1");
const ora = await noteForKey(sql, "ora", WEB);
check("a key at a company nobody read the terms of: a plain note that it goes there, under its terms", ora?.id === "ai:api.openai.com" && ora.title === "You plugged in OpenAI" && /goes to OpenAI/.test(ora.body) && /under OpenAI's own terms/.test(ora.body) && !ora.more, JSON.stringify(ora));
check("and it claims nothing about them", !/as we read|train|improve|sells?|keeps?|private/i.test(ora!.body + plainNote("Any AI").believe) && !/billing|opt out/i.test(ora!.fix), JSON.stringify(ora));
await key("ora", "https://europe-west1-aiplatform.googleapis.com/v1");
check("Google's paid cloud: that plain note, not the Gemini API's terms", /under Google's own terms/.test((await noteForKey(sql, "ora", WEB))?.body ?? ""));
await key("lou", "http://localhost:11434/v1");
check("an AI on the person's own computer: no note", (await noteForKey(sql, "lou", APP)) === null);
await key("rou", "https://openrouter.ai/api/v1");
check("OpenRouter: the careful general one", /^As we read its guide/.test((await noteForKey(sql, "rou", WEB))?.body ?? ""));
const chat = readFileSync(new URL("../src/lib/buzzy/chat.nitro.ts", import.meta.url), "utf8");
check("saving a key only says that the note will be there", /works, problem, noteWaits: \(await noteForKey\(sql, user\.id\)\) !== null/.test(chat) && /import \{ noteForKey \} from "\.\/privacyNotes"/.test(chat));

// ── the route, and Got it ────────────────────────────────────────────────
const call = (who: string, method: string, rest = "", body: Record<string, unknown> = {}, q = "") => privacyNotesRoute(sql, who, method, rest, body, new URLSearchParams(q));
const list = await call("ana", "GET", "", {}, "session=s_ana");
check("GET lists them", list.status === 200 && (list.body.notes as { id: string }[]).map((n) => n.id).join() === AI, JSON.stringify(list));
check("a note is never made by asking for it", (await sql`SELECT 1 FROM buzzy_privacy_notes`).length === 0);
check("other methods and places are refused", (await call("ana", "POST")).status === 405 && (await call("ana", "GET", AI + "/gone")).status === 405 && (await call("ana", "POST", AI)).status === 404 && (await call("ana", "POST", "a/b/gone")).status === 404);
check("Got it for a note that isn't there: not found, nothing kept", (await call("ben", "POST", AI + "/gone", { session: "s_ana" })).status === 404 && (await call("ana", "POST", "made-up/gone")).status === 404 && (await sql`SELECT 1 FROM buzzy_privacy_notes`).length === 0);
check("Got it", (await call("ana", "POST", AI + "/gone", { session: "s_ana" })).status === 200 && (await ids("ana", "s_ana")).length === 0);
check("pressed twice is fine", (await call("ana", "POST", AI + "/gone", { session: "s_ana" })).status === 200);
await key("ana", GOOGLE);
await wrote("ana", "s_ana", "One more");
check("it stays gone, also when the same key is saved again", (await ids("ana", "s_ana")).length === 0 && (await noteForKey(sql, "ana", WEB)) === null);

// ── once means once ──────────────────────────────────────────────────────
await conversation("uma", "s_uma");
await key("uma", GOOGLE);
await wrote("uma", "s_uma", "A plan for my shop");
const seesNow = async (q: string) => ((await call("uma", "GET", "", {}, q)).body.notes as { id: string }[]).map((n) => n.id).join();
check("(it is there)", (await seesNow("session=s_uma")) === AI);
check("the page says that it was on the screen", (await call("uma", "POST", AI + "/shown", { session: "s_uma" })).status === 200);
check("while it is on the screen it stays there", (await seesNow("session=s_uma&showing=" + encodeURIComponent(AI))) === AI);
check("the board opened again: it isn't said a second time, without a Got it", (await seesNow("session=s_uma")) === "" && (await noteForKey(sql, "uma", WEB)) === null);
await call("uma", "POST", AI + "/gone", { session: "s_uma" });
check("after Got it the page can't hold on to it", (await seesNow("session=s_uma&showing=" + encodeURIComponent(AI))) === "");
check("a note that isn't there can't be shown, and showing has one way in", (await call("ben", "POST", AI + "/shown", { session: "s_uma" })).status === 404 && (await call("uma", "GET", AI + "/shown")).status === 405);

// ── 2. Lockdown with an outside AI ───────────────────────────────────────
await setMode(sql, "ana", { mode: "lockdown" }, WEB);
let [lock] = await notesFor(sql, "ana", "s_ana", WEB, nothing);
check("Lockdown says where it stops and names the company", lock?.id === "outside-ai" && /What you write to your AI still goes to Google/.test(lock.body), JSON.stringify(lock));
check("on the website it doesn't promise to keep things out of the cloud", !/cloud/.test(lock.body));
[lock] = await notesFor(sql, "ana", "s_ana", APP, nothing);
check("in the app it says both", lock.body.startsWith("Lockdown keeps your things out of the cloud and the Hive. What you write to your AI still goes to Google"), lock.body);
await setMode(sql, "lou", { mode: "lockdown" }, APP);
check("Lockdown with an AI on this computer: nothing to say", (await ids("lou", "", APP)).length === 0);
await setMode(sql, "ana", { mode: "advocate" }, WEB);
check("Advocate: gone at once", (await ids("ana", "s_ana")).length === 0);

// ── 3 and 4. Open, and a link ────────────────────────────────────────────
check("Open", (await setMode(sql, "ana", { mode: "open", confirm: true }, WEB)).status === 200);
check("Open says everyone can see the boards", (await ids("ana", "s_ana")).join() === "open");
const share = await pageShareRoute(sql, "ana", "POST", "", new URLSearchParams(), { board: "s_ana", confirm: true, searchBlocked: false }, WEB);
check("(a page is shared)", share.status === 201, JSON.stringify(share.body));
const linked = await notesFor(sql, "ana", "s_ana", WEB, nothing);
check("a link says anyone with it can read, and that searches find it", linked.map((n) => n.id).join() === "open,link" && /Anyone with the link can read/.test(linked[1].body) && /web searches/.test(linked[1].body), JSON.stringify(linked));
check("only on the board that is shared", (await ids("ana", "s_other")).join() === "open");
await call("ana", "POST", "open/shown", { session: "s_ana" });
check("Open was on the screen: not said again while it stays on", !(await ids("ana", "s_ana")).includes("open"));
await gotIt(sql, "ana", "link", "s_ana", WEB, nothing);
await gotIt(sql, "ana", "open", "s_ana", WEB, nothing);
check("Got it for both", (await ids("ana", "s_ana")).length === 0);
await new Promise((r) => setTimeout(r, 1100));   // openBoards.ts keeps whole seconds
await setMode(sql, "ana", { mode: "advocate" }, WEB);
await setMode(sql, "ana", { mode: "open", confirm: true }, WEB);
check("Open switched on again later is said again", (await ids("ana", "s_ana")).includes("open"));
await pageShareRoute(sql, "ana", "DELETE", (share.body.share as { id: string }).id, new URLSearchParams(), {}, WEB);
check("a link that is off is not mentioned", !(await ids("ana", "s_ana")).includes("link"));

// ── 4b. one board, shared with the world on its own ──────────────────────
await conversation("wim", "s_wim");
await wrote("wim", "s_wim", "Hello");
await sql`INSERT INTO buzzy_whiteboards (user_id, session_id, state, card_count) VALUES ('wim', 's_wim', ${JSON.stringify({ v: 1, cards: [{ id: "c1", kind: "note", title: "Prices", body: "From 200", x: 0, y: 0, w: 200, h: 100 }], links: [] })}::jsonb, 1)`;
check("a board nobody shared: nothing to say", !(await ids("wim", "s_wim")).includes("world"));
const put = (body: Record<string, unknown>) => boardSharingRoute(sql, "wim", "PUT", "s_wim", body, undefined, WEB);
const worldOn = await put({ world: true, confirm: true });
check("(it is shared with the world)", worldOn.status === 200, JSON.stringify(worldOn.body));
const world = (await notesFor(sql, "wim", "s_wim", WEB, nothing)).find((n) => n.id === "world");
check("shared with the world: said on that board, with where to stop it", !!world && /Everyone signed in to BeeZilla can see this board/.test(world.body) && /Press Share on the board/.test(world.fix) && !!Date.parse(world.at), JSON.stringify(world));
check("only on that board, and only to its owner", !(await ids("wim", "s_other")).includes("world") && !(await ids("ben", "s_wim")).includes("world"));
await gotIt(sql, "wim", "world", "s_wim", WEB, nothing);
check("Got it", !(await ids("wim", "s_wim")).includes("world"));
await put({ world: false });
await new Promise((r) => setTimeout(r, 20));
await put({ world: true, confirm: true });
check("shared again later is said again", (await ids("wim", "s_wim")).includes("world"));
await setMode(sql, "wim", { mode: "open", confirm: true }, WEB);
check("in Open the wider note says it, once", (await ids("wim", "s_wim")).join() === "open");
await setMode(sql, "wim", { mode: "lockdown" }, WEB);
check("Lockdown stops it, and the note with it", !(await ids("wim", "s_wim")).includes("world"));

// ── 5. what looks private ────────────────────────────────────────────────
await conversation("eva", "s_eva");
await conversation("eva", "s_eva2");
await wrote("eva", "s_eva", `Remind me what to ask about ${SECRET}`);
await wrote("eva", "s_eva2", "A price list, please");
const priv = await notesFor(sql, "eva", "s_eva", WEB, find);
const whole = JSON.stringify(priv);
check("it looks private: said, in that conversation only", priv.map((n) => n.id).join() === "private" && (await ids("eva", "s_eva2", WEB, find)).length === 0, whole);
check("it never repeats the detail or names the subject", !/hip|operation|health|medical|doctor/i.test(whole), whole);
check("it says where it goes and what stays out", /It goes to .+ to be answered\. It stays out of what BeeZilla keeps and does on its own\./.test(priv[0].body), priv[0].body);
check("the website's own words are true: BeeZilla's AI company is named", /Nous/i.test(priv[0].body), priv[0].body);
const other = await notesFor(sql, "eva", "s_eva", WEB, (t) => (t.includes(SECRET) ? [{ topic: "money_trouble", words: "x" }] : []));
check("the note is the same whatever was found", JSON.stringify(other) === whole);
await wrote("lou", "s_lou", SECRET);
check("answered on their own computer: nothing to say", (await ids("lou", "s_lou", APP, find)).length === 0);
check("what BeeZilla wrote is not what they wrote", (await wrote("eva", "s_eva2", `About ${SECRET}`, "assistant"), (await ids("eva", "s_eva2", WEB, find)).length === 0));
check("somebody else's conversation is like none", (await ids("ben", "s_eva", WEB, find)).length === 0 && !(await gotIt(sql, "ben", "private", "s_eva", WEB, find)));
await wrote("eva", "s_eva2", SECRET);
check("until it was said, it can come in any conversation", (await ids("eva", "s_eva2", WEB, find)).join() === "private");
check("Got it", (await gotIt(sql, "eva", "private", "s_eva", WEB, find)) && (await ids("eva", "s_eva", WEB, find)).length === 0);
const about = async (who: string) => JSON.stringify(await sql`SELECT note, session_id FROM buzzy_privacy_notes WHERE user_id = ${who} ORDER BY note`);
check("what is kept says that this kind was seen, and not in which conversation", (await about("eva")) === '[{"note":"private","session_id":""}]', await about("eva"));
check("so it is said once, and not again in each private conversation", (await ids("eva", "s_eva2", WEB, find)).length === 0);
// Rows an earlier version of this feature kept named the conversation: they become the one row that doesn't.
await conversation("old", "s_old"); await conversation("old", "s_old2");
await wrote("old", "s_old2", SECRET);
await sql`INSERT INTO buzzy_privacy_notes (user_id, note, session_id, shown_at, gone_at) VALUES ('old', 'private:s_old', 's_old', now(), now()), ('old', 'private:s_x', 's_x', now(), now()), ('ira', 'private:s_ira', 's_ira', now(), now())`;
check("rows that named a conversation: the note stays gone, and the names go", (await ids("old", "s_old2", WEB, find)).length === 0 && (await about("old")) === '[{"note":"private","session_id":""}]', await about("old"));
check("only their own", /private:s_ira/.test(await about("ira")));
await conversation("pia", "s_pia");
await wrote("pia", "s_pia", SECRET);

// ── at most two, and never in the way ────────────────────────────────────
await key("pia", GOOGLE);
await wrote("pia", "s_pia", "Thanks");
await setMode(sql, "pia", { mode: "open", confirm: true }, WEB);
await pageShareRoute(sql, "pia", "POST", "", new URLSearchParams(), { board: "s_pia", confirm: true }, WEB);
check("four are true: two are shown, the most important first", MOST_NOTES === 2 && (await ids("pia", "s_pia", WEB, find)).join() === "private,open");
await gotIt(sql, "pia", "private", "s_pia", WEB, find);
check("Got it makes room for the next", (await ids("pia", "s_pia", WEB, find)).join() === "open,link");
const broken = await ids("pia", "s_pia", WEB, () => { throw new Error("no"); });
check("one that can't be worked out takes nothing else with it", broken.join() === "open,link", broken.join());
const dead = Object.assign(async () => { throw new Error("down"); }, { query: async () => { throw new Error("down"); } }) as unknown as typeof sql;
check("no database: no notes and no error", (await notesFor(dead, "eva", "s_eva2", WEB, find)).length === 0 && (await noteForKey(dead, "eva", WEB)) === null);
const turn = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
check("a turn never waits for them", !/privacyNotes/.test(turn));

console.log(failed ? `\n${failed} failed` : "\nprivacy notes: all of it holds");
await (await getPglite()).close();
process.exit(failed ? 1 : 0);
