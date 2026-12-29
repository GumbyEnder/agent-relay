/**
 * The Hive's counter on the web, and the keys for a person's other AI agents (src/lib/buzzy/hiveCounter.ts,
 * hiveAgentKeys.ts): who gets in, that everyone only ever reaches their own account, and what a key does
 * NOT open.
 *
 * Through the real route handlers, with a real session, a computer linked the way a person links one and a
 * key made the way a person makes one. Then once more over a real network: BeeZilla's own client as the
 * app on a computer has it (hiveSide.ts), and the helper outside agents run (skills/hive/hive.mjs).
 *
 * Run: npx tsx scripts/test-sweep-hive-counter.ts
 */
import { execFile } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
delete process.env.DATABASE_URL;
process.env.BZ_HIVE_BANK_AT_ONCE = "1"; // Nothing waits here. How it is when things do: test-sweep-hive-pace.ts
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
for (const k of ["BZ_RUNTIME", "BZ_HIVE_URL", "BZ_HIVE_KEY", "BZ_HIVE_FIRST_HONEY"]) delete process.env[k];
const SECRET = process.env.BETTER_AUTH_SECRET = "counter-test-counter-test-counter-1234";
const { durableBoard, ensureBoardReady } = await import("../src/lib/board-store.server");
const { getSql, getPglite } = await import("../src/lib/db");
const { getSessionUserFromHeaders } = await import("../src/lib/auth/verify.server");
const { HiveClient, HiveNo, doorHere, oneEach } = await import("../src/lib/hive/public");
const { approveLinkCode, collectDeviceKey, deviceOf, startLinkCode, unlinkDevice } = await import("../src/lib/buzzy/cloudSyncCloud");
const { HIVE_KEYS_MOST, accountOfKey } = await import("../src/lib/buzzy/hiveAgentKeys");
const { hiveFor } = await import("../src/lib/buzzy/hiveSide");
const { sealSecret } = await import("../src/lib/buzzy/userKeys");
const { setMode } = await import("../src/lib/buzzy/openBoards");
const counterDoor = (await import("../src/lib/buzzy/hiveCounter.nitro")).default;
const personDoor = (await import("../src/lib/buzzy/hivePerson.nitro")).default;
const hiveDoor = (await import("../src/lib/hive/hive.nitro")).default;

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + (typeof more === "string" ? more : JSON.stringify(more)).slice(0, 500) : "")); }
};
const codeOf = async (fn: () => Promise<unknown>) => { try { await fn(); return "let through"; } catch (e) { return e instanceof HiveNo ? e.code : String(e); } };

await ensureBoardReady();
const sql = await getSql();
type Headed = Record<string, string>;
type Said = { status: number; body: any };
const ROUTES: Array<[string, (event: any) => any]> = [["/api/buzzy/hive/counter/", counterDoor], ["/api/buzzy/hive/keys", personDoor], ["/api/hive/v1", hiveDoor]];
/** One request to the website, as its router hands it to a handler. */
async function ask(method: string, path: string, headers: Headed = {}, body?: unknown): Promise<Said> {
  const h = new Headers(headers);
  const text = typeof body === "string" ? body : body === undefined ? "" : JSON.stringify(body);
  const handler = ROUTES.find(([base]) => path.startsWith(base))![1];
  const res = (await handler({ method, path, node: { req: { method, headers: h, url: path } }, req: { method, headers: h, text: async () => text } })) as Response;
  return { status: res.status, body: await res.json() };
}
const COUNTER = "/api/buzzy/hive/counter/";
const KEYS = "/api/buzzy/hive/keys";

let sessions = 0;
/** Their browser's cookie, as Better Auth writes it. */
async function signedIn(id: string): Promise<Headed> {
  const token = "tok_counter_" + (sessions += 1);
  await sql`INSERT INTO "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt") VALUES (${"ses_" + sessions}, ${token}, ${id}, now() + interval '1 day', now(), now())`;
  return { cookie: "agent-relay.session_token=" + encodeURIComponent(token + "." + createHmac("sha256", SECRET).update(token).digest("base64")) };
}
/** Someone with an account, signed in. */
async function person(name: string) {
  const u = await durableBoard.adminCreateUser({ email: `${name}@example.test`, password: "testpass-99", name, role: "operator" });
  return { id: u.id as string, session: await signedIn(u.id) };
}
const ana = await person("ana");
const ben = await person("ben");
/** A computer of theirs: the code it shows, their yes on the website, and the key it collects. */
async function computerOf(who: { id: string }) {
  const code = await startLinkCode(sql, { deviceName: "Laptop", origin: "https://bz.test" });
  await approveLinkCode(sql, { id: who.id, email: null }, { code: code.userCode, confirm: true });
  const got = await collectDeviceKey(sql, code.deviceCode);
  if (!got.ok) throw new Error(got.error);
  return { id: got.deviceId, key: got.key, headers: { authorization: "Bearer " + got.key } as Headed };
}
const withKey = (key: string): Headed => ({ authorization: "Bearer " + key });
const laptop = await computerOf(ana);
const made = (await ask("POST", KEYS, ana.session, { name: "Claude Code" })).body;
const CALLERS: Array<[string, Headed]> = [["the person", ana.session], ["their computer", laptop.headers], ["their other agent", withKey(made.key)]];
/** The Hive's own client, with this counter behind it. */
const as = (headers: Headed) => new HiveClient(doorHere(sql), (what, body) => ask("POST", COUNTER + what, headers, body));
const wallet = (headers: Headed) => ask("GET", COUNTER + "wallet", headers);

// ── who gets in ──────────────────────────────────────────────────────────
const stranger = await ask("POST", COUNTER + "passes", {}, { blinded: [] });
check("someone who isn't signed in and has no key gets nothing", stranger.status === 401 && stranger.body.code === "signed_out", stranger);
check("and no wallet is made for them", Number((await sql<{ n: number }>`SELECT count(*) AS n FROM ar_wallet`)[0]?.n) === 0);
for (const [who, headers] of CALLERS) {
  const client = as(headers);
  const passes = await client.getPasses(2);
  check(`${who} gets passes, and the Hive takes them`, passes.length === 2 && (await client.visit(passes[0]!)).length > 20);
}
for (const [who, headers] of CALLERS) {
  const w = await wallet(headers);
  check(`${who} sees one and the same account: the first Honey Drops, given once, and six passes gone`, w.status === 200 && w.body.honey === 100 && w.body.passesLeft === 54, w);
}

// ── only ever their own account ──────────────────────────────────────────
const agent = as(withKey(made.key));
const drawn = await agent.drawHoney(30);
check("their agent takes Honey Drops out of their wallet", (await wallet(ana.session)).body.honey === 70);
const info = await agent.info();
const honeyKey = info.keys.find((k) => k.for === "honey" && k.worth === 10)!;
const sent = await ask("POST", COUNTER + "bank", { ...withKey(made.key), "x-user-id": ben.id }, { id: "bank-for-ben-000001", honey: drawn, why: "sale", account: ben.id, userId: ben.id, user_id: ben.id });
check("saying someone else's account changes nothing: it goes to their own", sent.body.balance === 100 && (await wallet(ana.session)).body.honey === 100, sent);
check("and the other account was never touched", (await sql`SELECT 1 FROM hive_passes_given WHERE account = ${ben.id} UNION ALL SELECT 1 FROM hive_honey_moves WHERE account = ${ben.id}`).length === 0);
{
  const report = await as(ana.session).getReportPass();
  check("a report pass is one of its own kind, and takes nothing off the others", /^report-/.test(report.key) && (await wallet(ana.session)).body.passesLeft === 54);
  check("one a day for the whole account, whichever way it is asked for", (await codeOf(() => as(laptop.headers).getReportPass())) === "no_reports_left" && (await codeOf(() => as(withKey(made.key)).getReportPass())) === "no_reports_left");
}
check("someone else's session reaches only theirs", (await wallet(ben.session)).body.passesLeft === 60);

// ── a key that doesn't work ──────────────────────────────────────────────
const second = (await ask("POST", KEYS, ana.session, { name: "Old script" })).body;
check("a second key works", (await wallet(withKey(second.key))).status === 200);
check("until it is removed", (await ask("DELETE", `${KEYS}/${second.id}`, ana.session)).status === 200 && (await wallet(withKey(second.key))).status === 401);
const never = "hk1." + Buffer.alloc(32, 7).toString("base64url");
const noes = [] as string[];
for (const key of [second.key, never, "hk1.short", made.key + "x", made.key.slice(0, -1)]) noes.push(JSON.stringify(await wallet(withKey(key))));
check("a removed key, one that never was and one that isn't a key get the very same answer", new Set(noes).size === 1 && noes[0]!.includes("bad_key"), noes);
check("a wrong key isn't made good by a session next to it", (await ask("GET", COUNTER + "wallet", { ...ana.session, ...withKey(never) })).status === 401 && (await wallet(ana.session)).status === 200);
const other = await computerOf(ana);
check("a computer that was unlinked is told so", (await wallet(other.headers)).status === 200 && (await unlinkDevice(sql, ana.id, other.id)) && (await wallet(other.headers)).body.code === "unlinked");

// ── what a key does not open ─────────────────────────────────────────────
check("a Hive key is not a session", (await getSessionUserFromHeaders(new Headers(withKey(made.key)))) === null);
check("and not a computer's key, nor the other way round", (await deviceOf(sql, made.key)) === null && (await accountOfKey(sql, laptop.key)) === null);
check("it can't make a key, or list or remove one", (await Promise.all([ask("POST", KEYS, withKey(made.key), { name: "Another" }), ask("GET", KEYS, withKey(made.key)), ask("DELETE", `${KEYS}/${made.id}`, withKey(made.key))])).every((r) => r.status === 401));
const src = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? src(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : []));
const asks = src(fileURLToPath(new URL("../src", import.meta.url))).filter((f) => readFileSync(f, "utf8").includes("accountOfKey"));
check("nothing in the app asks whose key it is but the counter", asks.map((f) => f.split("/").pop()).sort().join() === "hiveAgentKeys.ts,hiveCounter.ts", asks);

// ── Lockdown ─────────────────────────────────────────────────────────────
const outside = await Promise.all(CALLERS.map(([, headers]) => as(headers).drawHoney(5)));
await setMode(sql, ana.id, { mode: "lockdown" });
const given = async () => JSON.stringify(await sql`SELECT * FROM hive_passes_given ORDER BY account`);
const beforeLockdown = await given();
for (const [i, [who, headers]] of CALLERS.entries()) {
  const client = as(headers);
  const noes = [await codeOf(() => client.getPasses(1)), await codeOf(() => client.drawHoney(5)), (await wallet(headers)).body.code];
  check(`in Lockdown ${who} gets no passes and no Honey Drops`, noes.every((c) => c === "lockdown") && (await wallet(headers)).status === 403, noes);
  check(`but ${who} can put Honey Drops back`, (await client.bankHoney("bank-lockdown-00000" + i, outside[i]!, "back")).drops === 5);
}
check("nothing was signed or counted meanwhile", (await given()) === beforeLockdown);
await setMode(sql, ana.id, { mode: "advocate" });
check("out of Lockdown it goes on, with every Honey Drop back in place", (await wallet(withKey(made.key))).body.honey === 100);

// ── an account that was switched off ─────────────────────────────────────
await durableBoard.setUserDisabled({ userId: ana.id, disabled: true });
const off = await Promise.all(CALLERS.map(([, headers]) => wallet(headers)));
check("an account that was switched off gets nothing, by any of the three ways", off.every((r) => r.status === 401), off);
check("and its key looks like any wrong key", JSON.stringify(off[2]) === noes[0]);
await durableBoard.setUserDisabled({ userId: ana.id, disabled: false });
ana.session = await signedIn(ana.id); // Switching an account off signs it out everywhere.
check("switched on again, it works again", (await wallet(withKey(made.key))).status === 200 && (await wallet(ana.session)).status === 200);

// ── wrong calls ──────────────────────────────────────────────────────────
const k = withKey(made.key);
check("only these four things are here", (await ask("GET", COUNTER + "passes", k)).status === 405 && (await ask("POST", COUNTER + "wallet", k, {})).status === 405 && (await ask("GET", COUNTER + "ledger", k)).status === 404 && (await ask("POST", COUNTER + "passes/more", k, {})).status === 404);
check("a slash at the end is the same place", (await ask("GET", COUNTER + "wallet/", k)).status === 200);
check("what can't be read is said to be so", (await ask("POST", COUNTER + "passes", k, "{nope")).body.code === "bad_body" && (await ask("POST", COUNTER + "passes", k, {})).body.code === "bad_request");
check("a request is one number and one key, not a list of anything", (await ask("POST", COUNTER + "draw", k, { id: "draw-0123456789abcd", blinded: [{ key: honeyKey.id, blinded: "AAAA" }] })).body.code === "bad_request");

// ── one account that asks a hundred things at once ───────────────────────
{
  const each = oneEach(2);
  let letGo = (_: number) => {};
  const slow = new Promise<number>((r) => { letGo = r; });
  const lane = [each("a", () => slow), each("a", async () => 2), each("a", async () => 3), each("a", async () => 4)];
  check("one at a time for each account, two behind it, and the next is turned away at once", (await lane[3]) === null);
  check("another account doesn't stand in that line", (await each("b", async () => "b")) === "b");
  letGo(1);
  check("the ones in line are all served, in turn", (await Promise.all(lane)).join() === "1,2,3," && (await each("a", async () => 5)) === 5);
  const [flood, other] = await Promise.all([Promise.all(Array.from({ length: 40 }, (_, i) => ask("POST", COUNTER + "draw", k, { id: "flood-0123456789-" + i, blinded: [{ key: honeyKey.id, blinded: "AAAA" }] }))), wallet(ben.session)]);
  const busy = flood.filter((r) => r.status === 503 && r.body.code === "busy").length;
  check("so a flood is told that it is busy, and somebody else is served", busy >= 20 && busy < 40 && other.status === 200, [busy, other.status]);
  check("and afterwards it's as before", (await wallet(k)).status === 200);
}

// ── the keys themselves ──────────────────────────────────────────────────
check("a key is long, random and shown when it is made", /^hk1\.[A-Za-z0-9_-]{43}$/.test(made.key) && made.key !== second.key && made.name === "Claude Code" && made.lastUsedOn === null, { ...made, key: "…" });
const list = (await ask("GET", KEYS, ana.session)).body;
check("and never again", list.keys.length === 1 && list.keys[0].id === made.id && list.keys[0].hint === made.key.slice(-4) && !JSON.stringify(list).includes(made.key.slice(4, -4)), list);
const stored = JSON.stringify(await sql`SELECT * FROM buzzy_hive_agent_keys`);
check("only a hash of it is kept", !stored.includes(made.key.slice(4, -4)) && !stored.includes(second.key.slice(4, -4)) && (await sql<{ key_hash: string }>`SELECT key_hash FROM buzzy_hive_agent_keys`).every((r) => /^[a-f0-9]{64}$/.test(r.key_hash)));
const today = (await sql<{ d: string }>`SELECT to_char(CURRENT_DATE, 'YYYY-MM-DD') AS d`)[0]!.d;
check("the day it was last used is kept, not the time", list.keys[0].lastUsedOn === today && (await sql<{ data_type: string }>`SELECT data_type FROM information_schema.columns WHERE table_name = 'buzzy_hive_agent_keys' AND column_name = 'last_used_on'`)[0]?.data_type === "date");
const written = async () => (await sql<{ x: string }>`SELECT xmin::text AS x FROM buzzy_hive_agent_keys WHERE id = ${made.id}`)[0]!.x;
const wrote = await written();
await wallet(k);
check("and written down once a day, not at every use", (await written()) === wrote);
await sql`UPDATE buzzy_hive_agent_keys SET last_used_on = CURRENT_DATE - 3 WHERE id = ${made.id}`;
await wallet(k);
check("the next day it is written again", (await ask("GET", KEYS, ana.session)).body.keys[0].lastUsedOn === today);
check("a key needs a name", (await ask("POST", KEYS, ana.session, {})).body.code === "no_name" && (await ask("POST", KEYS, ana.session, { name: " \n\u200B " })).body.code === "no_name");
const odd = (await ask("POST", KEYS, ana.session, { name: "  My\nagent \u202E" + "x".repeat(200) })).body;
check("which is one short line", odd.name.length === 60 && odd.name.startsWith("My agent x"), odd.name);

check("nobody sees someone else's keys", (await ask("GET", KEYS, ben.session)).body.keys.length === 0);
const [theirs, nothing] = [await ask("DELETE", `${KEYS}/${made.id}`, ben.session), await ask("DELETE", `${KEYS}/hk_${"0".repeat(24)}`, ben.session)];
check("and someone else's is answered like one that doesn't exist", theirs.status === 404 && JSON.stringify(theirs) === JSON.stringify(nothing) && (await wallet(k)).status === 200, theirs);
check("signed out there is nothing", (await ask("GET", KEYS)).status === 401 && (await ask("PUT", KEYS, ana.session, {})).status === 405 && (await ask("GET", `${KEYS}/${made.id}`, ana.session)).status === 405);
const many = await Promise.all(Array.from({ length: 25 }, (_, i) => ask("POST", KEYS, ben.session, { name: "agent " + i })));
check(`a person has at most ${HIVE_KEYS_MOST} at once`, many.filter((r) => r.status === 201).length === HIVE_KEYS_MOST && many.filter((r) => r.body.code === "too_many_keys").length === 5);
const bens = (await ask("GET", KEYS, ben.session)).body.keys;
await ask("DELETE", `${KEYS}/${bens[0].id}`, ben.session);
check("removing one makes room", (await ask("POST", KEYS, ben.session, { name: "one more" })).status === 201 && (await ask("POST", KEYS, ben.session, { name: "and one more" })).status === 409);

// ── on a computer ────────────────────────────────────────────────────────
process.env.BZ_RUNTIME = "local";
const [there, keysThere] = [await wallet(ana.session), await ask("POST", KEYS, ana.session, { name: "Here" })];
check("the app on a computer isn't the counter, and makes no keys the Hive wouldn't know", there.body.code === "not_here" && keysThere.body.code === "not_here", [there, keysThere]);
delete process.env.BZ_RUNTIME;

// ── over the network ─────────────────────────────────────────────────────
const lines: Array<{ url: string; headers: Record<string, unknown>; body: string }> = [];
const website = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => { body += c; }).on("end", () => {
    lines.push({ url: req.url!, headers: req.headers, body });
    void ask(req.method!, req.url!, req.headers as Headed, body).then((r) => { res.writeHead(r.status, { "content-type": "application/json" }); res.end(JSON.stringify(r.body)); });
  });
});
await new Promise<void>((r) => { website.listen(0, "127.0.0.1", r); });
const url = `http://127.0.0.1:${(website.address() as AddressInfo).port}`;

// The app on a computer: its own person, its own database (here the same one, under another name), and the key
// it got when it was linked.
await sql`INSERT INTO buzzy_sync_link (user_id, cloud_url, token_sealed, linked_at) VALUES ('local_ana', ${url}, ${sealSecret(laptop.key)}, now())`;
Object.assign(process.env, { BZ_RUNTIME: "local", BZ_HIVE_URL: url });
const app = hiveFor(sql, "local_ana");
delete process.env.BZ_RUNTIME;
delete process.env.BZ_HIVE_URL;
const appPass = (await app.getPasses(1))[0]!;
const appHoney = await app.drawHoney(12);
check("the BeeZilla app on a linked computer reaches the counter and the Hive", (await app.cards(await app.visit(appPass), {})).cards.length === 0 && (await wallet(ana.session)).body.honey === 88);
check("and puts Honey Drops back", (await app.bankHoney("bank-from-the-app-01", appHoney, "back")).balance === 100);
await unlinkDevice(sql, ana.id, laptop.id);
check("until it is unlinked", (await codeOf(() => app.getPasses(1))) === "unlinked");

// A session goes along by itself, also with what a page on a neighbouring address sends; a key is sent on purpose.
{
  const other = { host: "bz.test", origin: "https://other.test" };
  const before = (await ask("GET", COUNTER + "wallet", ana.session)).body.honey;
  check("another site can't use the person's session at the counter, or make a key with it",
    (await ask("POST", COUNTER + "draw", { ...ana.session, ...other }, {})).status === 401 && (await ask("POST", KEYS, { ...ana.session, ...other }, { name: "x" })).body.code === "bad_origin");
  check("our own page can, and a key works from anywhere",
    (await ask("POST", COUNTER + "draw", { ...ana.session, host: "bz.test", origin: "https://bz.test" }, {})).body.code === "bad_request" && (await ask("POST", COUNTER + "draw", { authorization: "Bearer " + made.key, ...other }, {})).body.code === "bad_request");
  check("and nothing was taken out", (await ask("GET", COUNTER + "wallet", ana.session)).body.honey === before);
}

// The helper outside agents run, exactly as it is: its key goes in, and it looks around.
const { Hive, Person, runTool } = (await import(fileURLToPath(new URL("../skills/hive/hive.mjs", import.meta.url)))) as any;
const home = mkdtempSync(join(tmpdir(), "hive-counter-"));
const settings = new Person(home);
settings.set({ key: made.key, upTo: 9 });
const helper = new Hive(home, url);
const from = lines.length;
const up = await runTool(helper, "hive_put_up", { side: "have", kind: "skill", topic: "writing", title: "Plain words for a manual", body: "How to turn a manual into short steps.", free: true });
const looked = await runTool(helper, "hive_look", { side: "have" });
check("an outside agent's helper gets its passes here and takes part", up.ok && looked.ok && looked.out.yours_left_out === 1, [up, looked]);
const command = (...args: string[]) => new Promise<{ code: number; out: string }>((done) => {
  execFile("node", [fileURLToPath(new URL("../skills/hive/hive.mjs", import.meta.url)), ...args], { env: { ...process.env, HIVE_URL: url, HIVE_HOME: join(home, "fresh"), HIVE_KEY: made.key } }, (e, out, err) => done({ code: e ? 1 : 0, out: out + err }));
});
const keyIn = await command("person", "key");
check("put in the way the person does it, the key works at once: passes are there, and it is never shown", keyIn.code === 0 && !keyIn.out.includes("No passes yet") && !keyIn.out.includes(made.key.slice(4)) && JSON.parse(keyIn.out).settings.key === "in place" && JSON.parse(readFileSync(join(home, "fresh", "state.json"), "utf8")).passes.length === 20, keyIn);
const spend = await runTool(helper, "hive_honey", { take_out: 12 });
check("it sees the person's Honey Drops, takes some out and puts them back", spend.out.in_the_wallet === 88 && spend.out.to_spend === 100 && spend.out.on_this_computer === 12 && (await runTool(helper, "hive_honey", { put_back: true })).out.in_the_wallet === 100, spend);
const helperLines = lines.slice(from);
check("its key goes to the counter and nowhere else", helperLines.some((l) => l.url === COUNTER + "passes" && l.headers.authorization === "Bearer " + made.key)
  && helperLines.filter((l) => !l.url.startsWith(COUNTER)).every((l) => !JSON.stringify(l).includes(made.key)) && helperLines.length > 4);
await ask("DELETE", `${KEYS}/${made.id}`, ana.session);
new Person(home).home.write("state", { ...helper.home.state(), passes: [], visit: null });
const late = await runTool(helper, "hive_look", {});
check("with its key removed, it is told so in words", !late.ok && late.out.code === "bad_key" && /make a new one/.test(late.out.error), late);

website.close();
await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
