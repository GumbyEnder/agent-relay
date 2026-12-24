/**
 * The BeeZilla app on a person's own computer and the Hive (desktop/PARITY.md, docs/beezilla/HIVE.md):
 *   - which AI answers there, and whose limits count (thisComputer.ts, ownPlan.ts, entitlements.ts);
 *   - a whole trade from a computer, over HTTP, with somebody on the website: only the counter hears an
 *     account key, and the Hive hears nothing about who it is;
 *   - what a computer never does: be a Hive, give to the pool, send anything in Lockdown.
 * Both sides are in one test database here, under two names. In real life the computer has its own.
 *
 * Run: npx tsx scripts/test-sweep-this-computer.ts
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
delete process.env.DATABASE_URL;
for (const k of ["BZ_RUNTIME", "BZ_HIVE_URL", "BZ_HIVE_KEY", "BZ_MANAGED_EXPIRED", "BZ_MUSIC_VIA_GATEWAY", "BZ_DEFAULT_PLAN", "BZ_DATA_DIR"]) delete process.env[k];
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, { BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "a-key-of-their-own", BZ_CHAT_MODEL: "stand-in", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: "1" });
const { getSql, getPglite } = await import("../src/lib/db");
const { computerAi } = await import("../src/lib/buzzy/thisComputer");
const Share = await import("../src/lib/buzzy/advocateShare");
const { checkQuota, reserveInference, reserveMusic, setPlan } = await import("../src/lib/buzzy/entitlements");
const { whoAnswers } = await import("../src/lib/buzzy/privacyNotes");
const { sealSecret } = await import("../src/lib/buzzy/userKeys");
const { searchProvider } = await import("../src/lib/buzzy/search");
const { hivePersonRoute } = await import("../src/lib/buzzy/hivePerson");
const { answerAsk, waitingAsks } = await import("../src/lib/buzzy/approvals");
const { listSkills, saveSkill, skillById } = await import("../src/lib/buzzy/skills");
const { setMode } = await import("../src/lib/buzzy/openBoards");
const A = await import("../src/lib/buzzy/advocate");
const W = await import("../src/lib/buzzy/advocateWorker");
const H = await import("../src/lib/hive/public");
const hiveDoor = (await import("../src/lib/hive/hive.nitro")).default as unknown as (event: unknown) => Promise<Response>;

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + (typeof more === "string" ? more : JSON.stringify(more)).slice(0, 600) : "")); }
};
const sql = await getSql();
type Env = Record<string, string | undefined>;
/** Do something as the app on a computer: its settings are there only while it does. */
async function onComputer<T>(fn: () => Promise<T>, more: Env = {}): Promise<T> {
  const all: Env = { BZ_RUNTIME: "local", ...more };
  const was = Object.fromEntries(Object.keys(all).map((k) => [k, process.env[k]]));
  const set = (e: Env) => { for (const [k, v] of Object.entries(e)) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  set(all);
  try { return await fn(); } finally { set(was); }
}
const pass = (secondsLeft: number) => `bz1.${Buffer.from(JSON.stringify({ sub: "u", exp: Math.floor(Date.now() / 1000) + secondsLeft })).toString("base64url")}.x`;

// ── which AI answers ─────────────────────────────────────────────────────
const local = (more: Env) => computerAi({ BZ_RUNTIME: "local", ...more });
check("on the website this question isn't asked", computerAi({ BZ_CHAT_KEY: "k" }) === null && computerAi({ BZ_RUNTIME: "cloud", BZ_CHAT_KEY: pass(60) }) === null);
check("a key of their own, or an AI on this computer without one", local({ BZ_CHAT_KEY: "sk-x", BZ_CHAT_BASE_URL: "https://openrouter.ai/api/v1" }) === "own" && local({ BZ_CHAT_BASE_URL: "http://localhost:11434/v1" }) === "own");
check("the BeeZilla account, until its pass runs out", local({ BZ_CHAT_KEY: pass(60) }) === "account" && local({ BZ_CHAT_KEY: pass(-1) }) === "expired");
check("the app that already knows it ran out says so itself", local({ BZ_MANAGED_EXPIRED: "1" }) === "expired");
const RELAY = { BZ_CHAT_KEY: "relay-key", BZ_CHAT_BASE_URL: "http://127.0.0.1:4100/inference", BZ_MUSIC_VIA_GATEWAY: "http://127.0.0.1:4100/inference" };
check("the gateway of a Linux server is the account too, though its address is this computer", local(RELAY) === "account");
check("nothing connected", local({}) === "none");
const answers = await onComputer(() => whoAnswers(sql, "local_owner", process.env as Env), RELAY);
check("so nobody is told that such words stay on this computer", answers?.company === "BeeZilla" && !answers.here && !answers.own, answers);
const ollama = await whoAnswers(sql, "local_owner", { BZ_RUNTIME: "local", BZ_CHAT_BASE_URL: "http://localhost:11434/v1", BZ_CHAT_KEY: "ollama" });
check("with an AI that really runs here they are", ollama?.here && ollama.own, ollama);
check("web search: their own Brave key first, else the account's pass, else none", await onComputer(async () => searchProvider(), { BZ_BRAVE_KEY: "b", BZ_SEARCH_TOKEN: "t", BZ_SEARCH_GATEWAY_URL: "https://x.example" }) === "brave"
  && await onComputer(async () => searchProvider(), { BZ_BRAVE_KEY: undefined, BZ_SEARCH_TOKEN: "t", BZ_SEARCH_GATEWAY_URL: "https://x.example" }) === "beezilla" && await onComputer(async () => searchProvider(), { BZ_BRAVE_KEY: undefined }) === null);

// ── whose limits count ───────────────────────────────────────────────────
const ME = "local_owner";
await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${ME}, 'Rosa Example', 'rosa@people.example', true, now(), now())`;
await sql`INSERT INTO bz_usage (user_id, scope, units, ms, status) SELECT ${ME}, 'inference', 1, 0, 'ok' FROM generate_series(1, 100)`;
check("on the website a free day of 100 is used up", !(await reserveInference({ userId: ME })).ok);
const mine = await onComputer(async () => [await reserveInference({ userId: ME, model: "somebody/expensive" }), await checkQuota({ userId: ME, scope: "image", units: 1 }), await reserveMusic({ userId: ME, seconds: 20 })]);
check("with a key of their own on their computer, BeeZilla's plan limits nothing", mine.every((q) => q.ok), mine);
const account = await onComputer(async () => [await reserveInference({ userId: ME, model: "somebody/expensive" }), await reserveMusic({ userId: ME, seconds: 20 }), await checkQuota({ userId: ME, scope: "image", units: 1 })], { BZ_CHAT_KEY: pass(600) });
check("with the BeeZilla account the gateway keeps the plan, which this computer doesn't know", account[0]!.ok && account[1]!.ok, account);
check("except for pictures, which the gateway would count as words", !account[2]!.ok && account[2]!.code === "plan_required", account[2]);
await sql`DELETE FROM bz_usage WHERE user_id = ${ME}`;

const allowance = () => Share.allowanceFor(sql, ME);
await onComputer(() => Share.setShare(sql, ME, { share: 20 }));
let a = await onComputer(allowance);
check("a key of their own on a computer is their own plan: a share of what that holds", a.month.own && a.status === "working" && a.allowed === 120, a);
check("none of it goes into the pool for new people", (await onComputer(async () => { await Share.giveIfGenerous(sql, ME); return sql`SELECT 1 FROM bz_generous_pool`; })).length === 0);
await onComputer(() => Share.setShare(sql, ME, { share: 10, planSize: "small" }));
check("a small plan is left alone here too", (await onComputer(allowance)).status === "resting" && !(await onComputer(() => Share.worksByItself(sql, ME))));
await onComputer(() => Share.setShare(sql, ME, { share: 10, planSize: "medium" }));
await sql`INSERT INTO bz_usage (user_id, scope, units, ms, status, created_at) SELECT ${ME}, 'inference', 1, 0, 'ok', now() - interval '20 minutes' FROM generate_series(1, 90)`;
a = await onComputer(allowance);
check("90 messages in a day don't stop it by themselves: the free day of the website isn't theirs", !/most of your AI today/.test(a.says), a.says);
await sql`DELETE FROM bz_usage WHERE user_id = ${ME}`;
const before = model.asked.length;
const think = () => Share.advocateThinks(sql, ME, { system: "x", user: "STEP: pick\n" });
const used = async () => Number((await sql<{ n: number }>`SELECT COALESCE(sum(calls), 0) AS n FROM buzzy_advocate_use WHERE user_id = ${ME}`)[0]!.n);
const had = await used();
const [ran, nobody] = [await onComputer(think, { BZ_CHAT_KEY: pass(-5) }), await onComputer(think, { BZ_CHAT_KEY: undefined, BZ_CHAT_BASE_URL: undefined })];
check("when the account's pass ran out, or no AI is connected, it doesn't think and counts nothing", !ran.ok && /ran out/.test(ran.says) && !nobody.ok && /No AI is connected/.test(nobody.says) && model.asked.length === before && (await used()) === had, [ran, nobody]);
await sql`UPDATE buzzy_advocate SET next_at = now() + interval '5 hours', lease = 'before', lease_until = now() + interval '5 minutes' WHERE user_id = ${ME}`;
await W.dueAtStart(sql);
check("each start of the app is a turn, also after one that stopped half way", (await sql`SELECT 1 FROM buzzy_advocate WHERE user_id = ${ME} AND next_at <= now() AND lease IS NULL`).length === 1);

// ── the website: the Hive and its counter, over HTTP ─────────────────────
const KEY = "bzd1.the-key-of-the-linked-computer";
const lines: Array<{ url: string; headers: string; auth: string; body: string }> = [];
await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ('web_rosa', 'Rosa Example', 'rosa@web.people.example', true, now(), now())`;
await H.firstHoney(sql, "web_rosa");
const website = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; }).on("end", () => {
    const auth = String(req.headers.authorization ?? "");
    lines.push({ url: req.url!, headers: JSON.stringify(req.headers), auth, body });
    void (async () => {
      const counter = /^\/api\/buzzy\/hive\/counter\/(passes|draw|bank)$/.exec(req.url!)?.[1] as "passes" | "draw" | "bank" | undefined;
      const out = counter
        ? auth === "Bearer " + KEY ? await H.counterHere(sql, "web_rosa")(counter, JSON.parse(body)) : { status: 401, body: { ok: false, code: "signed_out" } }
        : await H.hiveRoute(sql, { method: req.method!, path: req.url!.slice(H.HIVE_BASE.length) || "/", body, header: (n) => (req.headers[n.toLowerCase()] as string | undefined) ?? null });
      res.writeHead(out.status, { "content-type": "application/json" }); res.end(JSON.stringify(out.body));
    })().catch((e) => { res.writeHead(500); res.end(String(e)); });
  });
});
await new Promise<void>((r) => { website.listen(0, "127.0.0.1", r); });
const NET = { BZ_HIVE_URL: `http://127.0.0.1:${(website.address() as AddressInfo).port}` };
const app = <T>(fn: () => Promise<T>) => onComputer(fn, NET);
const page = async () => (await app(() => hivePersonRoute(sql, ME, "GET", "", {}, new URLSearchParams()))).body as Record<string, any>;

let p = await page();
check("a computer that isn't linked is told what to do, and nothing about it is sent", p.off === "not_linked" && /Link this computer/.test(p.says) && lines.every((l) => !l.auth), p);
await sql`INSERT INTO buzzy_sync_link (user_id, cloud_url, token_sealed, linked_at) VALUES (${ME}, ${NET.BZ_HIVE_URL}, ${sealSecret(KEY)}, now())`;
p = await page();
check("linked, it is on the Hive", p.on && p.off === null && lines.some((l) => l.auth === "Bearer " + KEY), p);

// ── a trade ──────────────────────────────────────────────────────────────
const DAN = "web_dan";
await sql`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES (${DAN}, 'Dan Reyes', 'dan@people.example', true, now(), now())`;
await H.firstHoney(sql, DAN);
// The website's free plan has only its own two models, and the stand-in is neither.
await setPlan(DAN, "pro");
await Share.setShare(sql, DAN, { share: 10 });
const skill = await saveSkill(sql, DAN, { title: "Clean product photos with a phone", about: "Light, angle and background in five steps", source: "yours", body: "# Clean product photos\n\n## Steps\n1. Stand by a window.\n2. Put white paper under and behind it.\n3. Hold the phone level with it.\n4. Take three from each side.\n5. Keep the one with the softest shadow.\n\n## Check\n- Is the background white?" });
await sql`INSERT INTO buzzy_advocate_goals (id, user_id, side, topic, title, body, tags, skill_id, limits, state)
  VALUES ('go_0123456789abcdef01234567', ${DAN}, 'have', 'pictures', 'Clean product photos with a phone', 'Light, angle and background in five steps', '["photo"]'::jsonb, ${skill.id}, ${JSON.stringify({ honey: 10, free: false, swap: null, least: 8, print: A.wordsPrint((await skillById(sql, DAN, skill.id))!) })}::jsonb, 'on')`;
const his = () => A.advocateRound(sql, DAN);
const mineRound = () => app(() => A.advocateRound(sql, ME));
await his();
const asked = await app(() => A.askForGoal(sql, ME, { side: "need", words: "better product photos with my phone" }));
check("they ask for something on their computer", asked.ok, asked);
await mineRound(); await his(); await mineRound();
const q = (await waitingAsks(sql, ME))[0];
check("the offer comes to them with its price, and nothing is agreed yet", q?.category === "spend_honey" && q.honey === 10, q);
if (q) await app(() => answerAsk(sql, ME, q.id, "once"));
await mineRound(); await his(); await mineRound(); await his();
const kept = await listSkills(sql, ME);
check("their yes brings it onto their computer", kept.length === 1 && kept[0]!.source === "hive" && kept[0]!.paid === 10, kept);
const counterLines = lines.filter((l) => l.url.startsWith("/api/buzzy/hive/counter/"));
const hiveLines = lines.filter((l) => l.url.startsWith(H.HIVE_BASE));
check("the account's key goes to the counter and never to the Hive", counterLines.length > 1 && counterLines.every((l) => !l.auth || l.auth === "Bearer " + KEY) && hiveLines.length > 5 && hiveLines.every((l) => !l.auth && !/cookie/i.test(l.headers) && !(l.headers + l.body + l.url).includes(KEY)));
check("nothing that leaves says who they are", !/Rosa|people\.example|local_owner|web_rosa|a-key-of-their-own/.test(JSON.stringify(lines)));

// ── what a computer never does ───────────────────────────────────────────
const door = (path: string) => onComputer(() => hiveDoor({ path, method: "GET", req: { method: "GET", headers: new Headers() } }));
const asHive = await door("/api/hive/v1/");
check("it is not a Hive for others", asHive.status === 404 && ((await asHive.json()) as { code: string }).code === "not_here");
await app(() => A.askForGoal(sql, ME, { side: "need", words: "a quicker way to answer ten emails" }));
await mineRound();
await app(() => setMode(sql, ME, { mode: "lockdown", confirm: true }));
await mineRound(); await mineRound();
const from = lines.length;
await mineRound(); await page(); await app(() => A.askForGoal(sql, ME, { side: "need", words: "another thing" })); await mineRound();
check("in Lockdown, once what was up is down, nothing goes out any more", lines.length === from && (await sql`SELECT 1 FROM hive_cards WHERE side = 'need' AND status = 'open'`).length === 0, lines.slice(from).map((l) => l.url));

website.close(); model.close();
console.log(failed ? `\n${failed} failed` : "\nall good");
await (await getPglite()).close();
process.exit(failed ? 1 : 0);
