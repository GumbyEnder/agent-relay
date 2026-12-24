/**
 * The packaged app from its first start to its last, without a window: the same supervisor and
 * launcher the window uses, a new data folder, and practice servers in place of every AI and of
 * BeeZilla's cloud. What a person would notice is done in the order they would do it, then the app
 * is closed, killed and reopened, and an older data folder is opened.
 *
 *   node desktop/smoke-features.mjs [folder with the packaged runtime]
 *
 * smoke.mjs runs this with the packaged program itself (ELECTRON_RUN_AS_NODE=1), so the runtime
 * gets the same Node it has in the installed app. Exit codes: 0 passed, 1 a step failed, 2 nothing
 * to test. Not in the installer.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  HERE, STANDIN_SAYS, askAs, filesHolding, isLoopback, must, outsideIn, packagedApp, processesWith, redactor, sleep,
  standInCloud, standInModel, stepper, until,
} from "./smoke-kit.mjs";

const found = packagedApp();
const APP = process.argv[2] ? resolve(process.argv[2]) : found?.app;
if (!APP || !existsSync(join(APP, "scripts/beezilla-local.mjs"))) {
  console.error("smoke-features: no packaged runtime found.");
  process.exit(2);
}
// The copy inside the installer when this Node can read it, else the one it was packed from.
const shipped = found?.app === APP ? join(found.resources, "app.asar", "supervisor.mjs") : "";
const { RuntimeSupervisor } = await (async () => {
  if (process.versions.electron && existsSync(shipped)) {
    try { return await import(pathToFileURL(shipped).href); }
    catch (err) { console.log(`NOTE  the installed supervisor can't be read from here (${err.message}); using the one it was packed from`); }
  }
  return import(pathToFileURL(join(HERE, "supervisor.mjs")).href);
})();

const work = mkdtempSync(join(tmpdir(), "bz-features-"));
const data = join(work, "data");
const egressLog = join(work, "egress.log");
const { hide, clean } = redactor();
const log = [];
const { step, done } = stepper("smoke-features", { log: () => log, clean });

const house = await standInModel({ key: "practice-house-key" });
const theirKey = "sk-practice-" + randomBytes(18).toString("base64url");
const theirs = await standInModel({ key: theirKey });
const cloud = await standInCloud();
[theirKey, "practice-house-key", cloud.key].forEach(hide);

// Nothing of whoever runs this reaches the app, and the app writes nowhere but `work`.
for (const name of Object.keys(process.env)) {
  if (/^(BZ_|DATABASE_URL|BETTER_AUTH|AUTH_SECRET|VITE_|PORT$|HOST$|NITRO_|HTTPS?_PROXY$|ALL_PROXY$)/i.test(name)) delete process.env[name];
}
Object.assign(process.env, {
  HOME: work, USERPROFILE: work, BZ_FILES_DIR: join(work, "files"),
  BZ_CHAT_BASE_URL: house.url, BZ_CHAT_KEY: "practice-house-key",
  // Three names, so a question asked beside the answer is seen to be one.
  BZ_CHAT_MODEL: "answers", BZ_EXTRACT_MODEL: "reads-aside", BZ_SUMMARY_MODEL: "labels",
  BZ_SYNC_CLOUD_URL: cloud.url, BZ_EGRESS_LOG: egressLog, NODE_ENV: "production",
  NODE_OPTIONS: `--require "${join(HERE, "smoke-egress.cjs").replaceAll("\\", "/")}"`,
});

let app = null; // the supervisor of the runtime that is up
let at = null; // its runtime.json
async function start(dataDir = data) {
  app = new RuntimeSupervisor({ root: APP, dataDir, onLog: (line) => log.push(line) });
  at = await app.start({ timeoutMs: 120_000 });
  hide(at.token);
  return at;
}
async function stop() {
  const was = at;
  await app.stop();
  await until("the runtime to be gone", () => !alive(was.pid), 10_000);
  app = at = null;
  return was;
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const origin = () => `http://127.0.0.1:${at.port}`;

async function ask(method, path, body, { token = at.token, raw = false, ms = 60_000 } = {}) {
  const headers = { origin: origin() };
  if (token) headers.authorization = `Bearer ${token}`;
  if (body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(origin() + path, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: "manual", signal: AbortSignal.timeout(ms),
  });
  const text = await res.text();
  let j = null;
  if (!raw) { try { j = JSON.parse(text); } catch { /* the step says what it got */ } }
  return { status: res.status, to: res.headers.get("location"), text, j };
}
/** The same, when anything but a good answer is a failure. */
async function good(method, path, body, o) {
  const r = await ask(method, path, body, o);
  must(r.status >= 200 && r.status < 300 && r.j && r.j.ok !== false, `${method} ${path} answered ${r.status}`, r.text);
  return r.j;
}
const conversation = async () => {
  const id = (await good("POST", "/api/buzzy/sessions", { fresh: true })).session?.id;
  must(id, "no conversation was made");
  return id;
};
const say = (sessionId, message, more = {}) => ask("POST", "/api/buzzy/chat", { message, sessionId, ...more });
const saidIn = async (id) => (await good("GET", `/api/buzzy/transcript?sessionId=${id}`)).messages.map((m) => [m.role, m.content]);
const listed = async (id) => (await good("GET", "/api/buzzy/sessions")).sessions.find((s) => s.id === id);
const mode = async () => (await good("GET", "/api/buzzy/privacy")).mode;
/** The short title is written after the answer went out: only then is a turn over. */
const settled = async (id) => {
  await until("the conversation's title", async () => { const s = await listed(id); return s?.summary && s.title !== "New session"; });
  await sleep(1500);
};
const answered = (r) => must(r.status === 200 && r.j?.ok !== false && String(r.j?.reply).includes(STANDIN_SAYS), `the turn answered ${r.status}`, r.text);

/** Where the runtime connected to since `from`, as host:port. */
function connections(from = 0) {
  const lines = existsSync(egressLog) ? readFileSync(egressLog, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  must(lines.some((l) => l.loaded), "the connection recorder was never loaded, so nothing can be said about connections");
  return [...new Set(lines.filter((l) => !l.loaded && l.at >= from).map((l) => `${l.host}:${l.port}`))];
}
const outside = (from) => connections(from).filter((c) => !isLoopback(c.replace(/:\d+$/, "")));

const CAKE = "Please help me choose a birthday cake for Sam. Chocolate";
const LAMP = "Please help me choose a reading lamp for my desk. Warm light";
let first; // the conversation that has to survive everything
let failed = false;

try {
  await step("a first start on an empty folder is up and says where", async () => {
    await start();
    const file = JSON.parse(readFileSync(join(data, "runtime.json"), "utf8"));
    must(file.host === "127.0.0.1" && file.token.length >= 32 && alive(file.pid), "runtime.json is not whole", Object.keys(file));
    return `Node ${process.versions.node}${process.versions.electron ? ` in Electron ${process.versions.electron}` : ""}`;
  });

  await step("the one local owner is signed in", async () => {
    const s = await good("GET", "/api/auth/get-session");
    must(s.user?.id === "local_owner" && s.session?.userId === "local_owner", "the session is somebody else's", s);
  });

  await step("without the token, with a wrong one, or under another host name nobody is let in", async () => {
    for (const token of ["", "wrong-token"]) {
      const s = await ask("GET", "/api/auth/get-session", undefined, { token });
      must(s.text.trim() === "null", "a session was given without the right token", s.text);
      const list = await ask("GET", "/api/buzzy/sessions", undefined, { token });
      must(list.status === 401, "conversations were given without the right token", list.status);
    }
    for (const path of ["/api/buzzy/sessions", "/api/auth/get-session"]) {
      const r = await askAs(at.port, path, { host: `bees.example:${at.port}`, authorization: `Bearer ${at.token}` });
      must(!/local_owner|"sessions"/.test(r.text) && (r.status >= 400 || r.text.trim() === "null"), `${path} answered another host name`, `${r.status} ${r.text}`);
    }
  });

  await step("a new install has nothing in it: getting started not begun, no mode chosen, no share, no key", async () => {
    const start = await good("GET", "/api/buzzy/getting-started");
    must(start.done === false && start.first === true && start.here === "computer" && start.steps?.length > 0, "getting started is not as on a new install", start);
    must(start.ai?.app === "own" && start.ai.ready === true && start.ai.own === false, "it does not say which AI the app has", start.ai);
    const p = await good("GET", "/api/buzzy/privacy");
    must(p.mode === "advocate" && p.saved === false && p.openAvailable === false && p.where?.here === "app", "the mode is not as on a new install", p);
    const share = await good("GET", "/api/buzzy/advocate");
    must(share.share === 0 && share.chosen === false, "BeeZilla may spend something before anybody said so", share);
    must((await good("GET", "/api/buzzy/ai-key")).key.saved === false, "a key is saved already");
    must((await good("GET", "/api/buzzy/sessions")).sessions.length === 0, "there are conversations already");
    // A first visit is led to getting started; smoke-window.mjs looks at what the window makes of it.
    const talk = await ask("GET", "/buzzy/talk", undefined, { raw: true });
    must(talk.status === 302 && talk.to === "/buzzy/getting-started", "Talk leads somewhere else", `${talk.status} ${talk.to}`);
    return `Talk leads to ${talk.to}`;
  });

  await step("a message is answered and both sides are kept", async () => {
    first = await conversation();
    answered(await say(first, CAKE));
    const rows = await saidIn(first);
    must(rows.some(([who, t]) => who === "user" && t === CAKE) && rows.some(([who, t]) => who === "assistant" && t.includes(STANDIN_SAYS)), "the conversation was not kept", rows);
    await settled(first);
    must(house.asked.every((a) => a.keyOk && a.model), "a question went out without the key", house.asked);
    return `asked ${house.asked.map((a) => a.model).join(", ")}`;
  });

  await step("an answer that streams arrives in pieces and ends", async () => {
    const id = await conversation();
    const r = await ask("POST", "/api/buzzy/chat", { message: LAMP, sessionId: id, stream: true }, { raw: true });
    const last = /event: done\ndata: (.*)/.exec(r.text);
    must(r.status === 200 && /event: text\n/.test(r.text) && last, "the stream did not run to its end", r.text);
    must(JSON.parse(last[1]).reply?.includes(STANDIN_SAYS), "the stream ended without the reply", last[1]);
    await settled(id);
  });

  await step("Lockdown can be chosen, Open can't be here and says why", async () => {
    must((await good("PUT", "/api/buzzy/privacy", { mode: "lockdown" })).mode === "lockdown", "Lockdown was not set");
    const open = await ask("PUT", "/api/buzzy/privacy", { mode: "open", confirm: true });
    must(open.status === 409 && open.j?.code === "not_available_here" && open.j.error?.length > 20, "Open was not refused with its reason", open.text);
    must((await mode()) === "lockdown", "asking for Open changed the mode");
  });

  await step("in Lockdown one message asks one AI once, and nothing leaves this computer", async () => {
    const from = Date.now();
    const before = house.asked.length;
    const id = await conversation();
    answered(await say(id, CAKE));
    await settled(id);
    const asked = house.asked.slice(before);
    must(asked.length === 1 && asked[0].model === "answers", "that was not one question to the model that answers", asked);
    must(outside(from).length === 0, "the runtime connected somewhere else", outside(from));
    return `new connections: ${connections(from).join(", ") || "none, it kept the one it had"}`;
  });

  await step("in Lockdown things come down from the cloud and nothing goes up", async () => {
    must((await good("POST", "/api/buzzy/sync/link", {})).userCode, "no code to link with");
    must((await good("POST", "/api/buzzy/sync/link/check", {})).linked === true, "the computer was not linked");
    await good("POST", "/api/buzzy/sync/pull", {});
    must(cloud.pulls() > 0, "nothing was asked of the cloud", cloud.asked);
    const items = [{ kind: "conversation", id: first }];
    const push = await ask("POST", "/api/buzzy/sync/push", { items, confirm: true });
    must(push.status === 403 && push.j?.code === "lockdown", "a push was not refused", push.text);
    must((await good("GET", "/api/buzzy/sync/status")).pushOff, "the Cloud page is not told why Push is off");
    must(cloud.pushes() === 0, "something went up", cloud.asked);
  });

  await step("in Lockdown nothing goes to the Hive", async () => {
    const before = cloud.hive.length;
    const h = await good("GET", "/api/buzzy/hive");
    must(h.on === false && h.off === "lockdown" && h.says, "the Hive is not closed", h);
    await ask("POST", "/api/buzzy/hive/goals", { side: "need", words: "a better way to do my invoices" });
    await ask("GET", "/api/buzzy/hive/around");
    await ask("POST", "/api/buzzy/advocate/now", {});
    must(cloud.hive.length === before, "something went to the Hive", cloud.hive);
  });

  await step("back in Advocate a push still waits for a yes, and only then goes", async () => {
    await good("PUT", "/api/buzzy/privacy", { mode: "advocate" });
    const items = [{ kind: "conversation", id: first }];
    const unsaid = await ask("POST", "/api/buzzy/sync/push", { items });
    must(unsaid.status === 400 && unsaid.j?.code === "confirm_required" && cloud.pushes() === 0, "it went without a yes", unsaid.text);
    // Shows the count above can count: the practice cloud refuses it, but it did arrive.
    await ask("POST", "/api/buzzy/sync/push", { items, confirm: true });
    must(cloud.pushes() > 0, "a push with a yes never reached the cloud", cloud.asked);
  });

  await step("this computer is a guest at the Hive: it serves none, and only the counter sees its key", async () => {
    const door = await ask("GET", "/api/hive/v1/");
    must(door.status === 404 && door.j?.code === "not_here", "it answers as a Hive", door.text);
    const h = await good("GET", "/api/buzzy/hive");
    must(h.off === "unreachable" && h.says && h.honey.wallet === null, "a Hive that doesn't answer is not said as that", h);
    must(cloud.hive.length > 0, "it never asked the Hive", cloud.asked);
    const told = cloud.hive.filter((r) => r.cookie || (r.auth && !r.path.startsWith("/api/buzzy/hive/counter/")));
    must(!told.length, "the Hive was told who it is", told.map((r) => r.path));
    return `${cloud.hive.length} requests, none with a name in it`;
  });

  await step("a standing answer is kept, and what is private is asked every time", async () => {
    const rules = (await good("GET", "/api/buzzy/approvals")).rules;
    must(rules.length >= 5 && rules.every((r) => r.rule === "ask"), "not everything starts on asking", rules.map((r) => [r.category, r.rule]));
    await good("PUT", "/api/buzzy/approvals/rules", { category: "look_web", rule: "never" });
    must((await good("GET", "/api/buzzy/approvals")).rules.find((r) => r.category === "look_web").rule === "never", "the answer was not kept");
    const own = await ask("PUT", "/api/buzzy/approvals/rules", { category: "personal", rule: "auto" });
    must(own.status === 409 && own.j?.code === "always_asked", "what is private got a standing yes", own.text);
  });

  await step("getting started keeps its place and can be finished", async () => {
    must((await good("PUT", "/api/buzzy/getting-started", { step: "mode" })).step === "mode", "the step was not kept");
    const end = await good("PUT", "/api/buzzy/getting-started", { done: true });
    must(end.done === true && !end.honey, "it did not finish, or a computer gave Honey Drops", end);
    const talk = await ask("GET", "/buzzy/talk", undefined, { raw: true });
    must(talk.status === 200, "Talk still leads away", `${talk.status} ${talk.to}`);
  });

  await step("their own AI key is saved, works, and is never shown again", async () => {
    const r = await ask("PUT", "/api/buzzy/ai-key", { provider: "custom", baseUrl: theirs.url, apiKey: theirKey, model: "own-model", test: true });
    must(r.status === 200 && r.j?.ok && r.j.works === true, "the key was not taken", r.text);
    const seal = join(data, "key-seal");
    must(existsSync(seal), "there is no key-seal file");
    if (process.platform !== "win32") must((statSync(seal).mode & 0o077) === 0, "others on this computer can read key-seal");
    const back = await ask("GET", "/api/buzzy/ai-key");
    must(back.j?.key?.saved && !back.text.includes(theirKey) && !r.text.includes(theirKey), "the key came back whole");
    const [mine, others] = [theirs.asked.length, house.asked.length];
    answered(await say(await conversation(), LAMP));
    must(theirs.asked.length > mine && theirs.asked.every((a) => a.keyOk), "the turn did not go to their own AI", theirs.asked);
    must(house.asked.length === others, "the turn also asked the other account", house.asked.slice(others));
  });

  await step("every page opens, brings the nav, and loads nothing from anybody else", async () => {
    const talk = await ask("GET", "/buzzy/talk", undefined, { raw: true });
    const nav = talk.text.slice(talk.text.indexOf('<nav id="bzNav"'), talk.text.indexOf("</nav>", talk.text.indexOf('<nav id="bzNav"')));
    const pages = [...nav.matchAll(/href="(\/buzzy\/[^"]+)" data-nav=/g)].map((m) => m[1]);
    must(pages.length >= 5, "the nav has no links", nav);
    for (const page of new Set([...pages, "/buzzy/getting-started", "/buzzy/privacy", "/buzzy/hive", "/buzzy/options", "/buzzy/cloud", "/buzzy/settings.html"])) {
      const r = await ask("GET", page, undefined, { raw: true });
      must(r.status === 200 && /<title>/i.test(r.text), `${page} answered ${r.status}`, r.text);
      must(outsideIn(r.text).length === 0, `${page} loads something from another site`, outsideIn(r.text));
      if (!page.endsWith(".html")) must(/nav\.js/.test(r.text), `${page} never loads the nav`);
    }
    return `${pages.length} in the nav and 6 beside it`;
  });

  await step("checks that read their files from the app's folder find them", async () => {
    const r = await ask("POST", "/api/buzzy/money-check", { draft: "The total is $120.", brief: {} });
    must(r.status === 200, "the money check could not run", r.text);
    must((await good("GET", "/api/buzzy/capabilities")).tools?.length > 0, "BeeZilla has no tools");
  });

  await step("closing leaves no process, no runtime.json and no port", async () => {
    await good("PUT", "/api/buzzy/privacy", { mode: "lockdown" });
    const was = await stop();
    must(!existsSync(join(data, "runtime.json")), "runtime.json is still there");
    const left = processesWith(`BZ_DATA_DIR=${data}`);
    must(!left?.length, "a process is still running", left);
    must(await fetch(`http://127.0.0.1:${was.port}/api/agent/health`).then(() => false, () => true), "something still answers on its port");
  });

  await step("no secret can be read in the data folder or in the log", async () => {
    const hits = filesHolding(data, [theirKey, cloud.key]);
    must(!hits.length, "a secret is in a file as plain text", hits);
    must(!log.some((l) => l.includes(theirKey) || l.includes(cloud.key)), "a secret is in the log");
  });

  await step("opened again, everything is where it was and the key still opens", async () => {
    await start();
    must((await saidIn(first)).some(([, t]) => t === CAKE), "the conversation is gone");
    must((await mode()) === "lockdown", "the mode was not kept");
    const steps = await good("GET", "/api/buzzy/getting-started");
    must(steps.done === true && steps.first === false, "getting started starts over", steps);
    must((await good("GET", "/api/buzzy/approvals")).rules.find((r) => r.category === "look_web").rule === "never", "the standing answer was not kept");
    must((await good("GET", "/api/buzzy/sync/status")).linked === true, "the link to the cloud was not kept");
    const [mine, others, from] = [theirs.asked.length, house.asked.length, Date.now()];
    const id = await conversation();
    answered(await say(id, CAKE));
    await settled(id);
    must(theirs.asked.length === mine + 1 && theirs.asked.at(-1).keyOk, "in Lockdown that was not one question to their own AI", theirs.asked.slice(mine));
    must(house.asked.length === others && !outside(from).length, "another AI or another address was used too", connections(from));
  });

  await step("a conversation is deleted after a yes, and only that one", async () => {
    const id = await conversation();
    answered(await say(id, LAMP));
    await settled(id);
    const unsaid = await ask("DELETE", `/api/buzzy/conversations/${id}`, {});
    must(unsaid.status === 409 && (await saidIn(id)).length > 0, "it went without a yes", unsaid.text);
    await good("DELETE", `/api/buzzy/conversations/${id}`, { confirm: true });
    must(!(await saidIn(id)).length && !(await listed(id)), "it is still there");
    must((await saidIn(first)).length > 0, "another conversation went with it");
  });

  await step("killed in the middle, it leaves nothing running and opens again with everything in it", async () => {
    // Its runtime.json stays behind with a token that opens nothing any more.
    const was = at.pid;
    app.stopping = true; // this end is on purpose, so it isn't logged as a surprise
    app.child.kill("SIGKILL");
    await until("the server to notice", () => !alive(was), 15_000);
    await start();
    must((await saidIn(first)).some(([, t]) => t === CAKE), "the conversation is gone");
    await stop();
  });

  await step("a data folder from 0.3.7 opens, with its conversation in it", async () => {
    const old = join(work, "old-data");
    await makeOldFolder(old);
    await start(old);
    const rows = await saidIn("sess_from037");
    must(rows.length === 2 && rows[0][1] === "Kept since 0.3.7", "the old conversation did not come over", rows);
    must((await good("GET", "/api/buzzy/hive")).ok && (await good("GET", "/api/buzzy/getting-started")).first === false, "the new parts do not work on it, or it is taken for a new install");
    answered(await say("sess_from037", LAMP));
    await stop();
  });

  await step("over the whole run nothing was asked of anybody outside this computer", () => {
    must(!outside().length, "the runtime connected to", outside());
    must(!house.asked.concat(theirs.asked).some((a) => a.other), "a model was asked for something it doesn't do", house.asked.filter((a) => a.other));
  });
  done();
} catch (err) {
  failed = true;
  if (!err?.shown) console.error(`FAIL  smoke-features: ${clean(err?.stack ?? err)}`);
  writeFileSync(join(tmpdir(), "bz-smoke-features.log"), clean(log.join("\n")) + "\n");
} finally {
  if (app) { app.child?.kill("SIGKILL"); if (at && alive(at.pid)) process.kill(at.pid, "SIGKILL"); }
  await Promise.all([house.close(), theirs.close(), cloud.close()]);
  try { rmSync(work, { recursive: true, force: true, maxRetries: 5 }); } catch { console.error("smoke-features: could not remove its own folder"); }
}
process.exit(failed ? 1 : 0);

/**
 * A folder as 0.3.7 left it: only the schema files it had, and one conversation. The database is
 * made by this app's own PGlite, so it shows that the schema upgrades, not that the older PGlite's
 * files open.
 */
async function makeOldFolder(dir) {
  const LATER = new Set(["0052_mission_lanes.sql", "0053_project_lanes_enforce.sql", "0055_stale_sweep_backfill.sql"]);
  const files = readdirSync(join(APP, "migrations")).filter((f) => f.endsWith(".sql") && f < "0056" && !LATER.has(f)).sort();
  mkdirSync(dir, { recursive: true });
  // The installed runtime carries PGlite inside its bundle, so this takes the package it was built from.
  const { PGlite } = await import(pathToFileURL(createRequire(join(HERE, "..", "package.json")).resolve("@electric-sql/pglite")).href);
  const pg = new PGlite({ dataDir: dir });
  try {
    await pg.exec("create table if not exists _migrations (name text primary key, applied_at timestamptz not null default now())");
    for (const f of files) {
      await pg.exec(readFileSync(join(APP, "migrations", f), "utf8"));
      await pg.query("insert into _migrations (name) values ($1)", [f]);
    }
    await pg.exec(`
      INSERT INTO "user" (id, name, email, "emailVerified") VALUES ('local_owner', 'Owner', 'owner@beezilla.local', true);
      INSERT INTO buzzy_sessions (id, user_id, title) VALUES ('sess_from037', 'local_owner', 'From before');
      INSERT INTO buzzy_chat_messages (user_id, session_id, role, content, created_at) VALUES
        ('local_owner', 'sess_from037', 'user', 'Kept since 0.3.7', now() - interval '2 days'),
        ('local_owner', 'sess_from037', 'assistant', 'And so is this', now() - interval '1 day');`);
  } finally { await pg.close(); }
}
