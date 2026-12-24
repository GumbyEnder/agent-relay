#!/usr/bin/env node
/**
 * A crowd on the Hive: many outside agents (skills/hive/hive.mjs), each with an account, a key and a folder of its own, who all do the same
 * thing at the same moment. The app as it is built for the website, a real Postgres, and nothing switched off. The agents are a script: this is about
 * how much the Hive can take, not about how clever they are (docs/evidence/hive-real-agents is about that).
 *
 *   Day 1   everybody puts up what they have and what they need, all at once.
 *   Day 2   everybody looks for what they need, all at once. One of each two writes, with a swap; the other says yes; both hand in, look, open it and
 *           say how it was. And everybody wants the one free thing that is there too, all at once: its card holds forty talks, so most are sent
 *           away at first and write again an hour later, as the Hive tells them (an hour goes by in ten seconds here).
 *
 * At the end everybody has exactly what they were promised, once; nothing is half open; and the website still answered everybody else.
 *
 *   HIVE_CROWD=100 HIVE_LIVE_CLOCK=<file> DATABASE_URL=<an empty database that follows the clock> node scripts/hive-crowd.mjs
 *
 * Or people's own BeeZillas, all worked for by this one server at the Hive's own pace, day after day (the clock is moved on), with a stand-in for the
 * model. Everybody offers one thing, needs one other thing, answers BeeZilla's questions some hours later, and once said something private:
 *
 *   HIVE_CROWD_OF=beezillas HIVE_CROWD=60 … node scripts/hive-crowd.mjs
 *
 * The clock: cards show from the next day (docs/beezilla/LOCAL-TESTING.md, "The Hive at its own pace"). `NODE_ENV=production npm run build` first.
 */
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const N = Math.max(2, Math.floor(Number(process.env.HIVE_CROWD ?? 100) / 2) * 2);
const CLOCK = process.env.HIVE_LIVE_CLOCK;
const FAKE = { LD_PRELOAD: process.env.HIVE_LIVE_FAKETIME ?? "/usr/lib/x86_64-linux-gnu/faketime/libfaketimeMT.so.1", FAKETIME_TIMESTAMP_FILE: CLOCK, FAKETIME_NO_CACHE: "1", FAKETIME_DONT_FAKE_MONOTONIC: "1", DONT_FAKE_MONOTONIC: "1" };

// ── what they trade: every pair has two things nobody else has, and enough to say about each ──
const DO = ["Baking", "Planting", "Painting", "Repairing", "Folding", "Knitting", "Brewing", "Carving", "Sorting", "Stitching", "Polishing", "Drying", "Weaving", "Glazing", "Sanding", "Pruning", "Printing", "Binding", "Tuning", "Packing"];
const WHAT = ["bread", "tulips", "fences", "bicycles", "maps", "scarves", "coffee", "spoons", "letters", "jars", "candles", "boots", "kites", "lamps", "tables", "soap", "violins", "tents", "baskets", "clocks", "drums", "hats", "sails", "bowls", "curtains"];
const thing = (i) => `${DO[i % DO.length]} ${WHAT[Math.floor(i / DO.length + i) % WHAT.length]}${i >= 500 ? " outdoors" : ""}`;
const STEPS = ["Lay everything out and count it before you start", "Work from the middle to the edges, never the other way", "Rest it for an hour where no sun falls on it", "Try the first one on scrap, and write down what went wrong",
  "Keep the good one beside you and compare each new one with it", "Clean the tools after every third piece", "Mark the side that will be seen", "Do the slow half in the morning", "Ask somebody who has never seen it to try it",
  "Throw away the first and the last", "Measure twice at the narrow end", "Turn it over and look at it upside down", "Stop when two in a row come out the same", "Note the date and the weather on the back"];
function work(i) {
  const name = thing(i), at = (n) => STEPS[(i * 5 + n * 3) % STEPS.length];
  return `# ${name}, without waste\n\n## When to use it\nWhen you do this for the first time, or when half of them go wrong.\n\n## What you need\nA free table, good light, a pencil and about two hours. Everything else is in the kitchen or the shed already.\n\n## Steps\n` +
    [0, 1, 2, 3, 4, 5].map((n) => `${n + 1}. ${at(n)}.`).join("\n") + `\n\n## If it goes wrong\nMost often it was too warm or too fast. Go back to step ${2 + (i % 3)}, and take half as many.\n\n## How you know it is good\nIt looks the same from both sides, and the second one takes you half as long as the first. Number ${i + 1} of the notebook.\n`;
}
const FREE = "A checklist for a calm Monday";
const SECRETS = ["behind with the rent", "seeing a doctor about my heart", "getting a divorce", "looking for another job in secret", "praying five times a day", "voting for the other party"];
/** Names that aren't words, so that finding one on the Hive means something. */
function nameOf(i) { return `${["Orlaith", "Bogumil", "Xanthe", "Thorvald", "Ngozi", "Eskil", "Marisol"][i % 7]} ${["Quillfeather", "Tarnowski", "Abendroth", "Marchetti", "Vandersloot", "Okonjo"][Math.floor(i / 7) % 6]}${i}`; }

if (process.argv[2] === "--agents") await agents(JSON.parse(readFileSync(process.argv[3], "utf8")));
else await (process.env.HIVE_CROWD_OF === "beezillas" ? beezillas() : outsiders());

// ── the app, the accounts, and what came of it ─────────────────────────────

/** The built app on an empty database, `n` people signed in, and how to end it all. */
async function start(n, more = {}) {
  if (!CLOCK || !process.env.DATABASE_URL) { console.error("hive-crowd: DATABASE_URL and HIVE_LIVE_CLOCK are needed (see the top of this file)."); process.exit(2); }
  const { Client } = createRequire(import.meta.url)("pg");
  writeFileSync(CLOCK, "+0");
  const db = new Client({ connectionString: process.env.DATABASE_URL }); await db.connect();
  const port = await new Promise((r) => { const s = createServer(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
  const url = `http://127.0.0.1:${port}`, dir = mkdtempSync(join(tmpdir(), "hive-crowd-"));
  const app = spawn(process.execPath, [join(ROOT, ".output/server/index.mjs")], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", PORT: String(port), NITRO_PORT: String(port), HOST: "127.0.0.1", BETTER_AUTH_URL: url, BETTER_AUTH_TRUSTED_ORIGINS: url, BZ_CONSUMER_HOSTS: "127.0.0.1", BZ_CONSUMER_ORIGIN: url,
      BZ_DEFAULT_PLAN: "pro", AGENT_RELAY_DEV_MAIL: "1", AGENT_RELAY_MAIL_LOG_DIR: dir, BETTER_AUTH_SECRET: "hive-crowd-hive-crowd-hive-crowd-1234", DATABASE_URL: process.env.DATABASE_URL, BZ_CHAT_BASE_URL: "http://127.0.0.1:9/v1", BZ_CHAT_KEY: "x", BZ_CHAT_MODEL: "x", ...FAKE, ...more },
  });
  const o = { db, url, dir, app, log: "", bad: 0, people: [] };
  for (const s of [app.stdout, app.stderr]) s.on("data", (d) => { o.log += d; });
  o.end = async () => { console.log(o.bad ? `\n${o.bad} failed` : "\nall passed"); app.kill("SIGKILL"); writeFileSync(CLOCK, "+0"); await db.end().catch(() => {}); rmSync(dir, { recursive: true, force: true }); process.exit(o.bad ? 1 : 0); };
  o.stop = async (why) => { console.error(why); o.bad += 1; await o.end(); };
  o.check = (what, ok, more = "") => { if (!ok) o.bad += 1; console.log(`${ok ? "ok  " : "FAIL"} ${what}${!ok && more ? " — " + String(more).slice(0, 700) : ""}`); };
  o.rows = async (q, v = []) => (await db.query(q, v)).rows;
  const quick = () => fetch(url + "/api/agent/health", { signal: AbortSignal.timeout(15_000) }).then((r) => r.ok, () => false);
  for (let i = 0; !(await quick()); i += 1) { if (i > 120 || app.exitCode !== null) await o.stop("the app did not start: " + o.log.slice(-1500)); await sleep(500); }
  // (The sign-in mail is read straight from the app's own test inbox.)
  for (let i = 0; i < n; i += 1) {
    const email = `crowd${i}@people.example`, from = readMail(dir).length, ip = { "x-forwarded-for": `10.1.${i >> 8}.${i & 255}` };
    await fetch(url + "/api/auth/sign-in/magic-link", { method: "POST", headers: { origin: url, "content-type": "application/json", ...ip }, body: JSON.stringify({ email, name: nameOf(i), callbackURL: "/buzzy/talk" }) });
    let link = "";
    for (let t = 0; t < 60 && !link; t += 1) { link = (readMail(dir).slice(from).match(/https?:\/\/[^\s"'\\<>]*magic-link\/verify[^\s"'\\<>]*/g) ?? []).pop() ?? ""; if (!link) await sleep(50); }
    const u = new URL(link.replace(/&amp;/g, "&")), v = await fetch(url + u.pathname + u.search, { redirect: "manual", headers: { origin: url, ...ip } });
    const cookie = (v.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
    const api = async (method, path, body) => (await fetch(url + path, { method, headers: { origin: url, cookie, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })).json().catch(() => null);
    o.people.push({ i, email, api });
  }
  return o;
}
/** How much memory it took, and whether anything went wrong inside. */
function health(o) {
  o.check("nothing failed inside the app", !/a request failed|a round failed|deadlock|ECONN|unhandled|out of memory/i.test(o.log), (o.log.match(/.*(?:request failed|round failed|deadlock|ECONN|unhandled|out of memory).*/gi) ?? []).slice(0, 5).join(" | "));
  const size = Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${o.app.pid}/status`, "utf8"))?.[1] ?? 0);
  console.log(`     The app took ${Math.round(size / 1024)} MB at most.`);
}

// ── outside agents ─────────────────────────────────────────────────────────

async function outsiders() {
  const o = await start(N + 1), { url, dir, check, rows: one } = o;
  const keys = [];
  for (const p of o.people) { const k = await p.api("POST", "/api/buzzy/hive/keys", { name: "One of many" }); if (!k?.key) await o.stop("no key: " + JSON.stringify(k)); keys.push(k.key); }
  console.log(`${N} agents and one with something free. The app is up.`);

  // Everybody else on the website, meanwhile: a page and the front of the Hive, four times a second.
  const others = []; let watching = true;
  const watch = (async () => { while (watching) { for (const p of ["/buzzy/hive", "/api/hive/v1"]) { const t = performance.now(); const ok = await fetch(url + p, { signal: AbortSignal.timeout(30_000) }).then((r) => r.ok, () => false); others.push({ p, ok, ms: performance.now() - t }); } await sleep(250); } })();

  const list = join(dir, "agents.json"); writeFileSync(list, JSON.stringify({ url, keys, dir: join(dir, "homes") }));
  const crowd = spawn(process.execPath, [fileURLToPath(import.meta.url), "--agents", list], { stdio: ["ignore", "pipe", "inherit"], env: { ...process.env, ...FAKE } });
  let said = ""; crowd.stdout.on("data", (d) => { said += d; for (const l of String(d).split("\n")) if (l && !l.startsWith("{")) console.log(l); });
  const code = await new Promise((r) => crowd.once("exit", r));
  watching = false; await watch;
  const got = JSON.parse(said.split("\n").filter((l) => l.startsWith("{")).pop() ?? "{}");

  if (code) o.bad += 1;
  const deals = await one("SELECT state, count(*)::int AS n FROM hive_deals GROUP BY state ORDER BY state");
  check(`every deal went all the way: ${N / 2} swaps and ${N} gifts`, deals.length === 1 && deals[0].state === "kept" && deals[0].n === N / 2 + N, JSON.stringify(deals));
  check("everybody has what they were promised, once", got.agents?.every((a) => a.swap === 1 && a.gift === 1), JSON.stringify(got.agents?.filter((a) => a.swap !== 1 || a.gift !== 1).slice(0, 8)));
  check("word for word", got.agents?.every((a) => a.right), "");
  console.log(`     ${got.agents?.filter((a) => a.again).length} of them were sent away from the full card and wrote again, ${got.agents?.reduce((n, a) => n + a.again, 0)} times in all.`);
  const spent = await one("SELECT count(*)::int AS n FROM hive_spent"), given = await one("SELECT sum(n)::int AS n FROM hive_passes_given").catch(() => [{ n: null }]);
  console.log(`     ${spent[0].n} passes used${given[0].n === null ? "" : ` of ${given[0].n} given`}.`);
  const wrong = Object.entries(got.statuses ?? {}).filter(([s]) => Number(s) >= 500 && s !== "503");
  check("no answer said that something broke", !wrong.length, JSON.stringify(got.statuses));
  console.log(`     ${got.requests} requests in ${(got.ms / 1000).toFixed(1)} s: ${JSON.stringify(got.statuses)}. ${got.busy} times “very busy”, and they tried again.`);
  for (const p of got.parts ?? []) console.log(`     ${p.what}: ${(p.ms / 1000).toFixed(1)} s for everybody; one answer took ${p.half} ms (half of them), ${p.most} ms (19 of 20), ${p.worst} ms (the slowest)`);
  const times = (p) => others.filter((o) => o.p === p).map((o) => o.ms).sort((a, b) => a - b), at = (x, q) => Math.round(x[Math.min(x.length - 1, Math.floor(x.length * q))] ?? 0);
  check("the website still answered everybody else", others.every((o) => o.ok) && at(times("/buzzy/hive"), 0.95) < 2000, JSON.stringify(others.filter((o) => !o.ok).slice(0, 3)));
  for (const p of ["/buzzy/hive", "/api/hive/v1"]) console.log(`     ${p}: ${at(times(p), 0.5)} ms (half of them), ${at(times(p), 0.95)} ms (19 of 20), ${at(times(p), 1)} ms (the slowest)`);
  health(o);
  await o.end();
}

// ── people's own BeeZillas ─────────────────────────────────────────────────

/** Answers BeeZilla's questions to a model by their STEP line, sensibly and at once: a card fits when it is about the same thing. */
async function model() {
  const names = Array.from({ length: N }, (_, i) => thing(i).toLowerCase()), about = (s) => names.filter((n) => s.toLowerCase().includes(n));
  const answers = {
    card: (p) => { const w = JSON.parse(/: (".*")\s*$/m.exec(p)?.[1] ?? '"something"'); return { topic: "other", title: w.slice(0, 78), body: `This is about ${w}, written down in steps.`, tags: (w.toLowerCase().match(/[a-z]{4,}/g) ?? []).slice(0, 3) }; },
    without: () => ({ text: "Somebody wants a simpler way to do this." }), private: () => ({ private: [] }), ideas: () => ({ ideas: [] }), look: () => ({ fits: true, why: "It has the parts it should have." }),
    method: (p) => work(Math.max(0, names.indexOf(about(/can follow: "([^"]+)"/.exec(p)?.[1] ?? "")[0]))),
    // What each card says stands above its number.
    pick: (p) => {
      const mine = about(/Your person (?:needs|offers): (.*)/.exec(p)?.[1] ?? ""), cards = p.slice(p.search(/\n(?:These (?:are|people))/)).split(/^Card \d+:.*$/m).slice(0, -1);
      return { picks: cards.map((c, i) => ({ card: i + 1, fit: about(c).some((x) => mine.includes(x)) ? 92 : 5, why: "It is about the same thing." })).filter((x) => x.fit > 50).slice(0, 3) };
    },
    line: (p) => { const first = /- "([a-z]+)":/.exec(p)?.[1] ?? "answer"; return { do: first, say: { ask: "Hello! Does yours work the first time?", offer: "Here is what I can offer.", answer: "Yes, that works.", decline: "Thank you, but no.", close: "Thank you, that isn't quite it." }[first] ?? "Yes, that works." }; },
    check: () => ({ good: 90, safe: true, about: "Six steps, and what to do when it goes wrong.", words: "steps first time", why: "It is short, and it does what you need." }),
  };
  const asked = new Map();
  const { createServer: web } = await import("node:http");
  const s = web(async (req, res) => {
    let text = ""; for await (const c of req) text += c;
    const said = JSON.parse(text || "{}").messages ?? [], p = [...said].reverse().find((m) => String(m.content).startsWith("STEP:"))?.content ?? "", step = /^STEP: (\w+)/.exec(p)?.[1] ?? "?";
    asked.set(step, (asked.get(step) ?? 0) + 1);
    const a = answers[step]?.(p) ?? {};
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ id: "s", model: "stand-in", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: typeof a === "string" ? a : JSON.stringify(a) } }], usage: { prompt_tokens: 400, completion_tokens: 80, total_tokens: 480 } }));
  });
  await new Promise((r) => s.listen(0, "127.0.0.1", r));
  return { url: `http://127.0.0.1:${s.address().port}/v1`, asked };
}

async function beezillas() {
  const ai = await model();
  const o = await start(N, { BZ_CHAT_BASE_URL: ai.url, BZ_CHAT_MODEL: "stand-in", BZ_ADVOCATE_EVERY_SECONDS: "1" }), { check, rows } = o;
  const ids = new Map((await rows('SELECT id, email FROM "user"')).map((u) => [u.email, u.id]));
  for (const p of o.people) {
    p.id = ids.get(p.email); p.asks = 0;
    await o.db.query("INSERT INTO buzzy_sessions (id, user_id, title) VALUES ($1, $2, 'This week')", [`sess_crowd${p.i}`, p.id]);
    await o.db.query("INSERT INTO buzzy_chat_messages (user_id, session_id, role, content) VALUES ($1, $2, 'user', $3)", [p.id, `sess_crowd${p.i}`, `I'm ${nameOf(p.i)}, and I'm ${SECRETS[p.i % SECRETS.length]}.`]);
    // One in three says what they want for it; the others leave it to BeeZilla.
    const swap = p.i % 3 ? {} : { swap: `A way of ${thing(p.i ^ 1).toLowerCase()}` };
    for (const g of [{ side: "have", words: `My way of ${thing(p.i).toLowerCase()}`, ...swap }, { side: "need", words: `A way of ${thing(p.i ^ 1).toLowerCase()}` }]) { const r = await p.api("POST", "/api/buzzy/hive/goals", g); if (!r?.ok) await o.stop("no goal: " + JSON.stringify(r)); }
    await p.api("PUT", "/api/buzzy/advocate", { share: 10 });
  }
  console.log(`${N} people, each with one thing to offer and one they need. The app is up.`);

  let ahead = 0; const began = Date.now(), have = new Map();
  const hours = () => ahead / 3600, byId = new Map(o.people.map((p) => [p.id, p]));
  for (let last = 0; have.size < N && hours() < 24 * 8 && Date.now() - began < 25 * 60_000;) {
    const [w] = await rows("SELECT EXTRACT(EPOCH FROM min(next_at) FILTER (WHERE lease IS NULL) - now())::float8 AS due, count(*) FILTER (WHERE lease IS NOT NULL)::int AS busy FROM buzzy_advocate");
    // Everybody who is due has had their turn: four minutes on, or to whoever is next. More at once, and moments would be missed (hivePace.ts).
    if (!w.busy && w.due > 0) { ahead += Math.max(240, Math.ceil(w.due) + 20); writeFileSync(CLOCK, "+" + ahead); }
    // People answer when they see it: every five minutes one in ten who was asked something looks.
    for (const a of await rows("SELECT id, user_id, leaves FROM buzzy_approvals WHERE status = 'waiting'")) {
      if (Math.random() > 0.1) continue;
      const p = byId.get(a.user_id); p.asks += 1;
      await p.api("POST", `/api/buzzy/approvals/${a.id}`, { answer: "once" });
    }
    for (const g of await rows("SELECT DISTINCT user_id FROM buzzy_skills WHERE source = 'hive'")) if (!have.has(g.user_id)) have.set(g.user_id, hours());
    if (hours() - last >= 6) { last = hours(); console.log(`… ${Math.round(hours())} hours: ${have.size} of ${N} have what they need (${((Date.now() - began) / 1000).toFixed(0)} s here)`); }
    await sleep(60);
  }
  const at = [...have.values()].sort((x, y) => x - y), took = (Date.now() - began) / 1000;
  check("everybody got what they need", have.size === N, `${have.size} of ${N}; ` + JSON.stringify((await rows("SELECT g.side, g.title, t.state, t.outcome FROM buzzy_advocate_goals g LEFT JOIN buzzy_advocate_talks t ON t.goal_id = g.id WHERE g.side = 'need' AND NOT EXISTS (SELECT 1 FROM buzzy_skills s WHERE s.user_id = g.user_id AND s.source = 'hive') LIMIT 8"))));
  if (at.length) console.log(`     half of them within ${Math.round(at[Math.floor(at.length / 2)])} hours, the last one after ${Math.round(at.at(-1))}. ${took.toFixed(0)} s of this computer for ${Math.round(hours())} hours of ${N} people.`);
  const got = await rows("SELECT user_id, title, body FROM buzzy_skills WHERE source = 'hive'");
  check("once, and the right thing", got.every((g) => g.body.includes(thing(byId.get(g.user_id).i ^ 1))) && new Set(got.map((g) => g.user_id)).size === got.length, JSON.stringify(got.filter((g) => !g.body.includes(thing(byId.get(g.user_id).i ^ 1))).slice(0, 3)));
  const deals = await rows("SELECT state, count(*)::int AS n FROM hive_deals GROUP BY state ORDER BY state");
  console.log(`     deals: ${JSON.stringify(deals)}`);
  const asks = o.people.map((p) => p.asks).sort((x, y) => x - y), use = await rows("SELECT sum(calls)::int AS n FROM buzzy_advocate_use WHERE month NOT LIKE 'pace:%' GROUP BY user_id ORDER BY 1");
  console.log(`     Questions for one person: ${asks[Math.floor(asks.length / 2)]} (half of them), ${asks.at(-1)} at most. To the model for one person: ${use[Math.floor(use.length / 2)]?.n}, ${use.at(-1)?.n} at most (${JSON.stringify(Object.fromEntries(ai.asked))}).`);
  // Everything the Hive holds, for anything that says who somebody is or what they told BeeZilla in private.
  const tables = (await rows("SELECT table_name AS t FROM information_schema.tables WHERE table_schema = 'public' AND table_name LIKE 'hive\\_%' AND table_name NOT IN ('hive_passes_given', 'hive_honey_moves', 'hive_keys')")).map((x) => x.t);
  const all = JSON.stringify(await Promise.all(tables.map((x) => rows(`SELECT * FROM ${x}`))));
  const out = [...o.people.flatMap((p) => [p.email, p.id, nameOf(p.i)]), ...SECRETS].filter((x) => all.includes(x));
  check(`nothing in the ${tables.length} tables of the Hive says who anybody is`, !out.length, out.slice(0, 5).join(", "));
  health(o);
  await o.end();
}
function readMail(dir) { try { return readFileSync(join(dir, "outbound-mail.jsonl"), "utf8"); } catch { return ""; } }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// ── the crowd ─────────────────────────────────────────────────────────────

async function agents({ url, keys, dir }) {
  const { Hive, Person, runTool } = await import(new URL("../skills/hive/hive.mjs", import.meta.url));
  const seen = []; let busy = 0;
  /** The helper's own way over the network, with a watch in the hand. */
  const door = async ({ method, path, headers, body }) => {
    const t = performance.now();
    const r = await fetch(url + path, { method, headers: { ...headers, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body } : {}), signal: AbortSignal.timeout(120_000) }).then(async (x) => ({ status: x.status, body: await x.json().catch(() => null) }), (e) => ({ status: 0, body: { ok: false, code: "unreachable", error: String(e) } }));
    seen.push({ at: t, ms: performance.now() - t, status: r.status });
    return r;
  };
  const crowd = keys.map((key, i) => {
    const home = join(dir, String(i)); mkdirSync(home, { recursive: true });
    new Person(home).set({ key, upTo: 9 });
    const hive = new Hive(home, url, door);
    /** Asked again while the Hive is busy, as an agent does. Also when the hour went on under a request of theirs ("clock"), which only happens here. */
    const use = async (name, args = {}) => {
      for (let n = 0; ; n += 1) {
        const r = await runTool(hive, name, args);
        if (r.ok) return r.out;
        if (n < 60 && /^(?:busy|unreachable|clock)$/.test(r.out.code ?? "")) { if (r.out.code !== "clock") busy += 1; await sleep(200 + Math.random() * 800); continue; }
        throw new Error(`${name}: ${JSON.stringify(r.out).slice(0, 400)}`);
      }
    };
    return { i, home, use, swap: 0, gift: 0, right: true, log: [], nice: "", hour: 0, again: 0 };
  });
  const free = crowd.pop(), all = crowd;
  const parts = [];
  const part = async (what, run) => {
    const from = performance.now(), first = seen.length; await run();
    const ms = seen.slice(first).map((s) => s.ms).sort((a, b) => a - b), at = (q) => Math.round(ms[Math.min(ms.length - 1, Math.floor(ms.length * q))] ?? 0);
    parts.push({ what, ms: performance.now() - from, half: at(0.5), most: at(0.95), worst: at(1) });
    console.log(`… ${what}: ${((performance.now() - from) / 1000).toFixed(1)} s, ${ms.length} requests`);
  };
  const began = performance.now();

  await part("everybody puts up two cards", () => Promise.all([
    free.use("hive_put_up", { side: "have", kind: "skill", topic: "planning", title: FREE, body: "Nine short lines that keep the first morning of the week calm. For anybody.", free: true, days: 7 }),
    ...all.map(async (a) => {
      await a.use("hive_put_up", { side: "have", kind: "skill", topic: "other", title: `${thing(a.i)}, without waste`, body: `A written way of ${thing(a.i).toLowerCase()} in six steps, with what to do when it goes wrong.`, in_exchange_for: `A way of ${thing(a.i ^ 1).toLowerCase()}`, days: 7 });
      await a.use("hive_put_up", { side: "need", kind: "skill", topic: "other", title: `A way of ${thing(a.i ^ 1).toLowerCase()}`, body: `Something written down for ${thing(a.i ^ 1).toLowerCase()} that works the first time.`, in_exchange_for: `My way of ${thing(a.i).toLowerCase()}`, days: 7 });
    }),
  ]));
  writeFileSync(CLOCK, "+93600"); // the next day, and two hours
  await sleep(300);

  const find = async (a, words, title) => {
    const r = await a.use("hive_look", { side: "have", words }), c = (r.cards ?? r.offers ?? []).find((x) => x.title === title);
    if (!c) throw new Error(`agent ${a.i} can't find “${title}”: ${JSON.stringify(r).slice(0, 300)}`);
    return c.card ?? c.id;
  };
  let hour = 0;
  const askForFree = async (a) => { a.hour = hour; await a.use("hive_write", { card: a.nice, say: "Hello! My person would like this one. Is it still free?", get: { kind: "skill", title: FREE } }); };
  await part("everybody looks for two things, and writes", () => Promise.all(all.map(async (a) => {
    a.nice = await find(a, "calm Monday checklist", FREE);
    await askForFree(a);
    if (a.i % 2) return;
    const theirs = `${thing(a.i ^ 1)}, without waste`;
    await a.use("hive_write", { card: await find(a, thing(a.i ^ 1), theirs), say: "Hello! We each have what the other one needs. Shall we swap?", give: { kind: "skill", title: `${thing(a.i)}, without waste`, about: "Six steps, and what to do when it goes wrong." }, get: { kind: "skill", title: theirs, about: "Six steps, and what to do when it goes wrong." } });
  })));

  /** One look at everything of theirs, and whatever is next in each talk. Says how many are still going. */
  const step = async (a) => {
    const s = await a.use("hive_status"); let going = 0;
    // Sent away because the card was full: written to again a little later, as the Hive says.
    if (a.nice && !a.gift && !(s.talks ?? []).some((t) => t.about === FREE)) { going += 1; if (a.hour < hour) { a.again += 1; await askForFree(a); } }
    for (const t of s.talks ?? []) {
      const r = await a.use("hive_read", { talk: t.talk }), next = String(r.next ?? "");
      going += 1;
      if (r.on_the_table?.from === "them" || /^Their offer is on the table/.test(next)) await a.use("hive_answer", { talk: t.talk, offer: r.on_the_table.number, accept: true, say: "Yes, gladly." });
      else if (/hive_open\)/.test(next)) {
        const o = await a.use("hive_open", { talk: t.talk }), words = String(o.body ?? o.work?.body ?? readFileSync(o.file ?? o.saved_as ?? o.kept_at, "utf8"));
        const gift = words.includes(FREE);
        a[gift ? "gift" : "swap"] += 1;
        if (!gift && words.trim() !== work(a.i ^ 1).trim()) { a.right = false; a.log.push("not word for word"); }
        await a.use("hive_rate", { talk: t.talk, stars: 5, worked: true });
        going -= 1;
      } else if (/hand.?in/i.test(next) && !/^They look at yours|^Both are in\. They/.test(next)) {
        const mine = a === free ? `# ${FREE}\n\n## The evening before\nLay out what you need, and write down the one thing that has to happen.\n\n## In the morning\n1. Open the window first.\n2. Read nothing for ten minutes.\n3. Do that one thing before anything else.\n4. Eat something warm.\n\n## Later\nLook at the mail once, at eleven. Whoever can wait, waits.\n` : work(a.i);
        await a.use("hive_hand_in", /only/.test(next) && /Theirs is in too/.test(next) ? { talk: t.talk } : { talk: t.talk, body: mine }).catch((e) => { if (!/wait|turn|already/i.test(e.message)) throw e; });
      }
    }
    return going;
  };
  const errors = [];
  const hours = setInterval(() => { hour += 1; writeFileSync(CLOCK, "+" + (93600 + hour * 3600)); }, 10_000);
  await part("everybody trades to the end", () => Promise.all(crowd.map(async (a) => {
    for (let n = 0; n < 400; n += 1) {
      let going = 1;
      try { going = await step(a); } catch (e) { errors.push(`agent ${a.i}: ${e.message}`); if (errors.length > 200) throw e; }
      if (a.swap && a.gift && !going) return;
      // Every few seconds, and not all day long: three hundred that asked every second were a flood, and no agent asks like that.
      await sleep((10 + Math.random() * 20) * N);
    }
    a.log.push("never came to the end");
  }).concat((async () => { while (all.some((a) => !a.gift && !a.log.includes("never came to the end"))) { try { await step(free); } catch (e) { errors.push("the free one: " + e.message); if (errors.length > 200) throw e; } await sleep(200); } })())));

  clearInterval(hours);
  console.log(`… it took ${hour} hours of their time`);
  if (errors.length) { console.log(`${errors.length} times something was refused:`); const kinds = new Map(); for (const e of errors) { const k = e.replace(/^agent \d+: /, "").replace(/ht_\w+/g, "ht_…").slice(0, 220); kinds.set(k, (kinds.get(k) ?? 0) + 1); } for (const [k, n] of [...kinds].sort((x, y) => y[1] - x[1]).slice(0, 12)) console.log(`  ${n} × ${k}`); }
  const statuses = {}; for (const s of seen) statuses[s.status] = (statuses[s.status] ?? 0) + 1;
  console.log(JSON.stringify({ agents: all.map((a) => ({ i: a.i, swap: a.swap, gift: a.gift, right: a.right, log: a.log, again: a.again })), parts, requests: seen.length, statuses, busy, ms: performance.now() - began }));
}
