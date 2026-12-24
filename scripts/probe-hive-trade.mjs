// A whole trade on the Hive, on the real production build (issue #874): two people sign in, one offers a
// skill, the other asks for one like it, their BeeZillas find each other, agree and hand it over, and the
// next time it fits BeeZilla uses it. Owner, 2026-12-23: "it's just trading… and everything goes through
// approval. By the human." Everything here goes over HTTP, as the pages do it; only the model is made up.
//
//   A. both sign in and choose a share
//   B. Ben offers how he writes meeting minutes: he is shown every word first, and nothing is up before his yes
//   C. Ana asks for a better way to do hers: her BeeZilla finds his, he makes an offer, she is asked, she says yes
//   D. it changes hands: the skill is hers, word for word, and the Honey Drops add up on both sides
//   E. she asks for minutes in Talk: the skill is in the prompt, inside the fence
//
// With --from-a-computer Ana's BeeZilla is the app on her own computer: a second server with a database of its own on
// disk (BZ_RUNTIME=local), linked to her account on the first one the way people do it, with a code and her yes. It
// goes to the Hive over the network, and at the end the website must know nothing of what she asked for.
//
// What can't be waited for: new passes rest 2 to 6 minutes, everything BeeZilla does there has a moment of its own
// (hivePace.ts), and a card shows from the next day (hive/server.ts), so that nobody can tell whose things are.
// BZ_HIVE_BANK_AT_ONCE does nothing in a production build, and no other switch is needed here: this check moves the
// server's clock instead. The program it starts it with answers "what time is it" with some minutes more after a
// signal, for the server and the database inside it.
// The build, and what it does on a real server, stay as they are.
//
// No network and no browser. The database is the build's own, in memory, and gone afterwards.
//
// usage: NODE_ENV=production npm run build && node scripts/probe-hive-trade.mjs [--from-a-computer]      (under three minutes)
//   BZ_PROBE_LOG=1   also print what the server said, at the end
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNet } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TMP = mkdtempSync(join(tmpdir(), "bz-hive-trade-"));
/** Ana's BeeZilla runs on her own computer, not on the website. */
const AT_HOME = process.argv.includes("--from-a-computer");
const began = Date.now();

let failures = 0;
const check = (name, ok, detail = "") => {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : " — " + (typeof detail === "string" ? detail : JSON.stringify(detail)).slice(0, 900)}`);
  if (!ok) failures += 1;
};
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, ms = 25_000) => {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("waited too long for " + what);
    await nap(250);
  }
};
const freePort = () => new Promise((r) => { const s = createNet(); s.listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

const apps = [];
let model = null;
const finish = async (code) => {
  for (const a of apps) if (code || process.env.BZ_PROBE_LOG) console.log(`\nThe server (${a.what}) said:\n` + a.out.slice(-6000));
  for (const a of apps) a.kill("SIGKILL");
  model?.closeAllConnections();
  model?.close();
  rmSync(TMP, { recursive: true, force: true });
  process.exit(code);
};
for (const wrong of ["unhandledRejection", "uncaughtException"]) process.on(wrong, (e) => { console.log("FAIL the check itself stopped: " + (e?.stack || e)); void finish(1); });
setTimeout(() => { console.log("FAIL it took more than 175 seconds"); void finish(1); }, 175_000).unref();

// ── the made-up model ────────────────────────────────────────────────────
/** In no other text anywhere, so it can be seen where the method ends up. */
const MARK = "Read the decisions out loud before anybody leaves the room";
const METHOD = (title) => `# ${title}
## When to use it
After any meeting where something was decided.
## What you need
The notes, however rough, and five minutes.
## Steps
1. Write the decisions first, one line each.
2. Under them, who does what and by which day.
3. ${MARK}.
4. Leave out who said what.
## Check before you finish
- Does every task have one name and one day?
## Common mistakes
- A record of the talking instead of the decisions.`;
const HAVE = { topic: "documents", title: "Meeting minutes with the decisions first", body: "A short method that turns rough notes into minutes people read: decisions, then who does what.", tags: ["minutes", "meeting"] };
const NEED = { topic: "documents", title: "A quicker way to write meeting minutes", body: "Minutes from rough notes take an hour each time. Looking for a method that makes them short.", tags: ["minutes", "meeting"] };
/** The advocate's questions start with STEP (advocateWords.ts). It answers them as a sensible model would. */
function answer(step, prompt) {
  if (step === "card") return JSON.stringify(/to offer this for them/.test(prompt) ? HAVE : NEED);
  if (step === "method") return METHOD(HAVE.title);
  if (step === "pick") return JSON.stringify({ picks: [{ card: 1, fit: 90, why: "It is about exactly this." }] });
  if (step === "line") {
    const move = /^- "([a-z]+)":/m.exec(prompt)?.[1] ?? "answer";
    return JSON.stringify({ do: move, say: { ask: "Hello! Does it work from rough notes?", offer: "It does. Here is what I can offer." }[move] ?? "Yes, that works." });
  }
  if (step === "check") return JSON.stringify({ good: 90, safe: true, about: "Turns rough notes into short minutes.", words: "meeting minutes notes", why: "It is short and puts the decisions first." });
  if (step === "private") return JSON.stringify({ private: [] });
  if (step === "without") return JSON.stringify({ text: "A small team wants shorter minutes." });
  return "Minutes: the shop opens at nine, and the plumber is called today. I used your skill “" + HAVE.title + "”.";
}
const asked = [];
model = createServer(async (req, res) => {
  let text = "";
  for await (const c of req) text += c;
  let body = {};
  try { body = JSON.parse(text || "{}"); } catch { /* not a question */ }
  const said = (m) => (typeof m?.content === "string" ? m.content : Array.isArray(m?.content) ? m.content.map((p) => p?.text ?? "").join("\n") : "");
  const messages = (body.messages ?? []).map((m) => ({ role: m.role, text: said(m) }));
  const prompt = [...messages].reverse().find((m) => m.text.startsWith("STEP: "))?.text ?? "";
  const step = /^STEP: (\w+)/.exec(prompt)?.[1] ?? "";
  if (messages.length) asked.push({ step, prompt, system: messages.filter((m) => m.role === "system").map((m) => m.text).join("\n"), user: messages.filter((m) => m.role === "user").at(-1)?.text ?? "" });
  const content = answer(step, prompt);
  const usage = { prompt_tokens: 400, completion_tokens: 80, total_tokens: 480 };
  if (body.stream) {
    res.writeHead(200, { "content-type": "text/event-stream" });
    res.write(`data: ${JSON.stringify({ id: "s", model: body.model, choices: [{ index: 0, delta: { role: "assistant", content } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ id: "s", model: body.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage })}\n\n`);
    return void res.end("data: [DONE]\n\n");
  }
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ id: "s", model: body.model ?? "stand-in", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content } }], usage }));
});
await new Promise((r) => model.listen(0, "127.0.0.1", r));

// ── the server, and its clock ────────────────────────────────────────────
const AHEAD_MINUTES = 8;
const clock = join(TMP, "clock.mjs");
writeFileSync(clock, `
import { readFileSync } from "node:fs";
const Real = Date, now = Real.now.bind(Real);
let ahead = 0;
Real.now = () => now() + ahead;
globalThis.Date = new Proxy(Real, { construct: (t, args, as) => Reflect.construct(t, args.length ? args : [Real.now()], as) });
process.on("SIGUSR2", () => { ahead += Number(readFileSync(${JSON.stringify(join(TMP, "minutes"))}, "utf8")) * 60_000; });
`);
/** So many minutes go by, for every server at once. */
const goBy = async (minutes) => { writeFileSync(join(TMP, "minutes"), String(minutes)); for (const a of apps) a.kill("SIGUSR2"); await nap(60); };
if (!existsSync(join(ROOT, ".output/server/index.mjs"))) { console.log("FAIL no .output/server/index.mjs: run `npm run build` first"); await finish(1); }
// PGlite's engine is not in the bundle, and a build makes .output new: without it the first question to the database fails.
mkdirSync(join(ROOT, ".output/server/_libs"), { recursive: true });
for (const f of ["pglite.data", "pglite.wasm", "initdb.wasm"]) {
  const src = join(ROOT, "node_modules/@electric-sql/pglite/dist", f);
  if (existsSync(src)) copyFileSync(src, join(ROOT, ".output/server/_libs", f));
}
/** The production build as a server of its own. */
async function start(what, more = {}) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const mail = join(TMP, "mail-" + port);
  mkdirSync(mail);
  const app = spawn(process.execPath, [".output/server/index.mjs"], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe"],
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, NODE_ENV: "production", PORT: String(port), NITRO_PORT: String(port), HOST: "127.0.0.1",
      BETTER_AUTH_URL: origin, BETTER_AUTH_TRUSTED_ORIGINS: origin, BETTER_AUTH_SECRET: "probe-hive-trade-secret-of-32-chars-and-more",
      BZ_CONSUMER_HOSTS: "127.0.0.1", BZ_CONSUMER_ORIGIN: origin, BZ_DEFAULT_PLAN: "pro",
      AGENT_RELAY_DEV_MAIL: "1", AGENT_RELAY_MAIL_LOG_DIR: mail,
      BZ_CHAT_BASE_URL: `http://127.0.0.1:${model.address().port}/v1`, BZ_CHAT_KEY: "stand-in", BZ_CHAT_MODEL: "stand-in", BZ_EXTRACT_MODEL: "stand-in",
      // One offer is enough to bring to her, and the worker wakes every second. Both may be set on any deployment.
      BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_ADVOCATE_EVERY_SECONDS: "1",
      // A trade with a price: that is off unless it is switched on.
      BZ_HIVE_HONEY: "on",
      // It is a production build, so this does nothing. If it ever did, "passes rest" below would fail.
      BZ_HIVE_BANK_AT_ONCE: "1",
      NODE_OPTIONS: "--import=" + pathToFileURL(clock).href,
      ...more,
    },
  });
  Object.assign(app, { what, origin, mail: join(mail, "outbound-mail.jsonl"), out: "" });
  apps.push(app);
  for (const s of [app.stdout, app.stderr]) s.on("data", (d) => { app.out += d; });
  await until("the server: " + what, async () => {
    if (app.exitCode !== null) throw new Error("the server stopped: " + what);
    return (await fetch(origin + "/api/agent/health").catch(() => null))?.ok;
  }, 60_000);
  return app;
}
const website = await start("the website");
const home = AT_HOME ? await start("Ana's own computer", { BZ_RUNTIME: "local", BZ_DATA_DIR: join(TMP, "home"), BZ_SYNC_CLOUD_URL: website.origin }) : null;

async function signIn(name, at = website) {
  const email = `${name}-quillfeather@test.local`;
  const r = await fetch(at.origin + "/api/auth/sign-in/magic-link", { method: "POST", headers: { "content-type": "application/json", origin: at.origin }, body: JSON.stringify({ email, callbackURL: "/" }) });
  if (!r.ok) throw new Error("magic link: " + r.status);
  const link = await until("the sign-in mail", () => existsSync(at.mail) && readFileSync(at.mail, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.to === email)
    .map((m) => m.actionUrl || (m.text || "").match(/https?:\/\/\S*magic-link\/verify\S*/)?.[0]).find(Boolean));
  const v = await fetch(link.replace(/&amp;/g, "&").replace(/^https?:\/\/[^/]+/, at.origin), { redirect: "manual" });
  const cookie = v.headers.getSetCookie().map((c) => c.split(";")[0]).find((c) => c.includes("session_token"));
  if (!cookie) throw new Error("no session after signing in: " + v.status);
  /** One request as this person: { http, …what it answered }. */
  const api = async (method, path, body) => {
    const res = await fetch(at.origin + "/api/buzzy" + path, { method, headers: { cookie, origin: at.origin, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    return { ...(await res.json().catch(() => ({}))), http: res.status };
  };
  return { name, api };
}

// ── A. two people ────────────────────────────────────────────────────────
const [anaOnWeb, ben] = [await signIn("ana"), await signIn("ben")];
const ana = home ? await signIn("ana", home) : anaOnWeb;
if (home) {
  // A computer that isn't linked has no account to ask the counter for passes with.
  const alone = await ana.api("GET", "/hive");
  check("before her computer is linked there is no Hive for it, and that is said", alone.http === 200 && alone.on === false, alone);
  const asks = await ana.api("POST", "/sync/link");
  const code = asks.userCode;
  check("her computer asks to be linked, with a code", !!code, asks);
  check("she says yes on the website", (await anaOnWeb.api("POST", "/sync/approve", { code, confirm: true })).http === 200);
  await until("the computer to have its key", async () => { const c = await ana.api("POST", "/sync/link/check"); return c.linked || c.state === "linked" || (await ana.api("GET", "/sync/status")).linked; });
}
/** Some minutes go by and it is "work now" for both, again and again until something is so. No more than eight at a time: what is ten minutes late counts as missed. */
const working = (what, fn, ms = 30_000) => {
  let last = 0;
  return until(what, async () => {
    if (Date.now() - last > 700) { last = Date.now(); await goBy(AHEAD_MINUTES); await Promise.all([ana, ben].map((p) => p.api("POST", "/advocate/now"))); }
    return fn();
  }, ms);
};
const questions = async (p, category) => (await p.api("GET", "/approvals")).waiting?.find((a) => a.category === category);
const honey = async (p) => (await p.api("GET", "/hive")).honey;

const before = await ana.api("GET", "/advocate");
check("nothing is spent before they choose", before.http === 200 && before.share === 0 && before.chosen === false, before);
for (const p of [ana, ben]) {
  const s = await p.api("PUT", "/advocate", { share: 10 });
  check(`${p.name} chose a share of 10, and BeeZilla works${home && p === ana ? ", on her own computer" : ""}`, s.http === 200 && s.share === 10 && s.status === "working", s);
}
// Looking at the page fetches the first passes, in a moment when none is used.
for (const p of [ana, ben]) check(`the Hive is there for ${p.name}, and empty`, ((h) => h.on === true && h.hive?.haves === 0 && h.hive?.needs === 0)(await p.api("GET", "/hive")));
check("“work now” is answered", (await ben.api("POST", "/advocate/now")).http === 200);

// ── B. what Ben is good at ───────────────────────────────────────────────
const offered = await ben.api("POST", "/hive/goals", { side: "have", words: "how I write meeting minutes: decisions first, then who does what", honey: 15 });
check("Ben offers something: it is written down, and he is asked", offered.http === 201 && offered.goal?.state === "asking" && !!offered.ask, offered);
const q1 = await questions(ben, "offer");
check("he sees every word that would leave, and what he would get", q1?.leaves?.length === 2 && q1.leaves[1].text.includes(MARK) && /12 Honey Drops/.test(q1.why), q1);
await nap(2500);
check("nothing is up before his yes", (await ben.api("GET", "/hive")).hive?.haves === 0);
check("Ana can't answer his question", (await ana.api("POST", "/approvals/" + q1.id, { answer: "yes" })).http === 404);
check("his yes is taken", (await ben.api("POST", "/approvals/" + q1.id, { answer: "yes" })).ask?.status === "done");
const mine = async (p) => (await p.api("GET", "/hive")).goals?.[0];
await until("his yes to be read", async () => (await mine(ben))?.state === "on");
await nap(2500);
check("passes rest first, in a production build, whatever BZ_HIVE_BANK_AT_ONCE says", (await mine(ben)).up === false);
await working("his card", async () => (await mine(ben))?.up);
check("some minutes later it is up, and nobody else sees it yet", (await ben.api("GET", "/hive")).hive?.haves === 0);
await goBy(24 * 60);
check("the next day they do", (await until("the next day", async () => { const h = (await ben.api("GET", "/hive")).hive; return h?.haves === 1 ? h : null; })).haves === 1);

// ── C. what Ana needs ────────────────────────────────────────────────────
const need = await ana.api("POST", "/hive/goals", { side: "need", words: "a quicker way to write meeting minutes from rough notes" });
check("Ana asks for something: that is her yes, so it goes at once", need.http === 201 && need.goal?.state === "on" && need.ask === null, need);
check("the database's clock moved too", new Date(need.goal?.createdAt ?? 0).getTime() - Date.now() > (AHEAD_MINUTES - 1) * 60_000, need.goal?.createdAt);
const q2 = await working("his offer to come to her", () => questions(ana, "spend_honey"));
check("her BeeZilla found his, and asks her: what it is and what it costs", q2.honey === 15 && q2.title.includes(HAVE.title) && /get your Honey Drops back/.test(q2.why), q2);
const talks = (await ana.api("GET", "/hive")).talks ?? [];
check("they met as two numbers", talks.length === 1 && /^\d{3}-\d{4}$/.test(talks[0].number) && /^\d{3}-\d{4}$/.test(talks[0].withNumber) && talks[0].number !== talks[0].withNumber, talks);
/** Her wallet is her account's, so it is on the website, also for the BeeZilla on her computer. */
const purse = async () => { const h = await honey(ana); return { ...h, wallet: home ? (await honey(anaOnWeb)).wallet : h.wallet }; };
check("nothing was paid or taken before her yes", (await purse()).wallet === 100 && (await ana.api("GET", "/skills")).skills?.length === 0, await purse());
check("her yes is taken", (await ana.api("POST", "/approvals/" + q2.id, { answer: "yes" })).ask?.status === "done");

// ── D. it changes hands ──────────────────────────────────────────────────
const line = await working("the skill", async () => (await ana.api("GET", "/skills")).skills?.find((s) => s.source === "hive"));
const got = (await ana.api("GET", "/skills/" + line.id)).skill;
const his = (await ben.api("GET", "/skills")).skills?.[0];
check("the skill is hers, word for word what he said yes to", got?.active === true && got.paid === 15 && got.title === HAVE.title && got.body === (await ben.api("GET", "/skills/" + his.id)).skill?.body && got.body.includes(MARK), got);
check("it was read before it was kept, behind the fence", /\[\[UNTRUSTED:agent_reply\]\][\s\S]*Read the decisions out loud[\s\S]*\[\[\/UNTRUSTED:agent_reply\]\]/.test(asked.filter((a) => a.step === "check").at(-1)?.prompt ?? ""));
await working("his part of it", async () => (await honey(ben)).earned === 12);
const [a, b] = [await purse(), await honey(ben)];
check("Ana paid 15: 85 of her 100 are left", a.wallet + a.held === 85 && a.spent === 15, a);
check("Ben earned 12 and has 112; the Hive kept its 3", b.wallet + b.held === 112 && b.earned === 12, b);
await working("the end of it", async () => [(await ana.api("GET", "/hive")), (await ben.api("GET", "/hive"))].every((h) => h.talks.every((t) => t.state === "done")));
// Over the network the Hive's front page, with these numbers, is worked out once in ten seconds (hive.nitro.ts).
const end = await until("the Hive's own numbers", async () => { const h = await ana.api("GET", "/hive"); return !home || h.hive?.haves === 1 ? h : null; }, 25_000);
if (home) {
  const web = await anaOnWeb.api("GET", "/hive");
  const did = await anaOnWeb.api("GET", "/advocate");
  check("the website knows nothing of what she asked for: no need, no talk, no skill, no question, no line in her log", web.goals?.length === 0 && web.talks?.length === 0 && (await anaOnWeb.api("GET", "/skills")).skills?.length === 0
    && (await anaOnWeb.api("GET", "/approvals")).waiting?.length === 0 && (did.lately ?? []).length === 0, { goals: web.goals, talks: web.talks, lately: did.lately });
}
check("her need is met and its card is down; his offer stays up for others", end.goals?.[0]?.state === "done" && end.goals[0].up === false && end.hive?.haves === 1, { hive: end.hive, off: end.off, goal: end.goals?.[0] });
// A day has gone by for her as well, so what BeeZilla asks once in a while (a safety check) may wait there. Nothing of a trade does.
const waits = (await ana.api("GET", "/approvals")).waiting;
check("nobody asks her to buy it again", Array.isArray(waits) && waits.every((q) => q.category === "security_check"), waits);
const read = await Promise.all([ana, ben].map(async (p) => (await p.api("GET", "/hive/talks/" + (await p.api("GET", "/hive")).talks[0].id)).talk));
check("both can read the whole talk, and neither is named in it", read.every((t) => t?.messages?.length > 2) && !/quillfeather|test\.local/i.test(JSON.stringify(read)), read.map((t) => t?.messages?.length));
check("nor in anything a model was asked for the Hive", asked.some((x) => x.step === "line") && !asked.some((x) => x.step && /quillfeather/i.test(x.prompt)));

// ── E. and it is used ────────────────────────────────────────────────────
const at = asked.length;
const turn = await ana.api("POST", "/chat", { message: "Turn my notes into meeting minutes: the shop opens at nine, and somebody calls the plumber.", attemptId: "probe-hive-trade" });
const prompt = asked.slice(at).map((x) => x.system).find((x) => x.includes(MARK)) ?? "";
check("Ana asks for minutes in Talk: the skill is in what the model reads", turn.http === 200 && !!prompt, { http: turn.http, reply: turn.reply, code: turn.code, asked: asked.length - at });
const from = prompt.lastIndexOf("[[UNTRUSTED:agent_reply]]", prompt.indexOf(MARK)), to = prompt.indexOf("[[/UNTRUSTED:agent_reply]]", from);
check("inside the fence, after the rule that says what a skill is", from > 0 && from < prompt.indexOf(MARK) && prompt.indexOf(MARK) < to && prompt.indexOf("SKILLS THE PERSON HAS") >= 0 && prompt.indexOf("SKILLS THE PERSON HAS") < from);
check("and it is counted as used", (await ana.api("GET", "/skills")).skills?.find((s) => s.id === line.id)?.used === 1);

console.log(failures ? `\n${failures} failed` : `\nthe trade: all of it holds (${Math.round((Date.now() - began) / 1000)} seconds)`);
await finish(failures ? 1 : 0);
