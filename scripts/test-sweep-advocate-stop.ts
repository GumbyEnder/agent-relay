/**
 * "Stop", pressed while BeeZilla is in the middle of something (src/lib/buzzy/advocate.ts): a round can take minutes, and
 * what comes after the press may not be said, handed over, paid or searched any more. And two things a model can keep
 * going for days: a piece that is made again and again, and something bought that no answer comes about. The model and the
 * web are made up here (hive-stand-in.ts); the database, the Hive, the questions and the purse are the real ones.
 *
 * Run: npx tsx scripts/test-sweep-advocate-stop.ts
 */
export {};
delete process.env.DATABASE_URL;
process.env.BZ_KEY_SEAL_SECRET = "only-for-this-test-0123456789abcdef"; // what is kept is sealed with it. Without one: test-sweep-hive-no-secret.ts
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
const { standIn } = await import("./hive-stand-in");
const model = await standIn();
Object.assign(process.env, {
  BZ_CHAT_BASE_URL: model.url, BZ_CHAT_KEY: "k", BZ_CHAT_MODEL: "stand-in", BZ_DEFAULT_PLAN: "pro", BZ_ADVOCATE_PATIENCE_MINUTES: "0", BZ_HIVE_BANK_AT_ONCE: "1",
});
/** Something that happens while a model is thinking about this step, before its answer is there. */
let meanwhile: { step: string; do: () => Promise<unknown> } | null = null;
const send = globalThis.fetch;
globalThis.fetch = (async (url: Parameters<typeof send>[0], init?: Parameters<typeof send>[1]) => {
  if (meanwhile && String(init?.body ?? "").includes(`STEP: ${meanwhile.step}`)) { const now = meanwhile; meanwhile = null; await now.do(); }
  return send(url, init);
}) as typeof send;

const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/advocate");
const G = await import("../src/lib/buzzy/advocateGoods");
const Web = await import("../src/lib/buzzy/advocateWeb");
const { setShare } = await import("../src/lib/buzzy/advocateShare");
const { answerAsk, waitingAsks } = await import("../src/lib/buzzy/approvals");
const { listSkills, saveSkill } = await import("../src/lib/buzzy/skills");
const S = await import("../src/lib/buzzy/hiveSide");
const Hive = await import("../src/lib/hive/public");

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + (typeof more === "string" ? more : JSON.stringify(more))?.slice(0, 600) : "")); }
};
const sql = await getSql();
const count = async (table: string, where = "true") => Number((await sql.query<{ n: number }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`))[0]!.n);
async function person(id: string, name: string, share = 0): Promise<string> {
  await sql.query(`INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, true, now(), now())`, [id, name, `${id}@people.example`]);
  if (share) await setShare(sql, id, { share: 10 });
  return id;
}
const round = (who: string, hive?: import("../src/lib/hive/public").HiveClient) => A.advocateRound(sql, who, { hive });
const answer = async (who: string, category: string) => { const a = (await waitingAsks(sql, who)).find((x) => x.category === category); if (a) await answerAsk(sql, who, a.id, "once"); return a; };
const all = async (who: string) => { const h = await S.honeyOf(sql, who); return h.wallet! + h.held; };
const steps = (name: string) => model.asked.filter((x) => x.step === name).length;
const first = async (who: string) => (await A.goalsOf(sql, who))[0]!;
const stop = async (who: string) => A.stopGoal(sql, who, (await first(who)).id);
/** The Hive as it is, with something that happens the first time this is asked of it, before it is. */
const hiveWhen = (who: string, when: RegExp, then: () => Promise<unknown>) => {
  const door = Hive.doorHere(sql);
  let done = false;
  return new Hive.HiveClient(async (q) => { if (!done && when.test(`${q.method} ${q.path}`)) { done = true; await then(); } return door(q); }, Hive.counterHere(sql, who));
};
const hal = S.hiveFor(sql, await person("hal_1", "Out Sider"));
await Hive.firstHoney(sql, "hal_1");
/** Somebody who isn't BeeZilla puts up something for others. */
async function sells(title: string, words: string[]) {
  const mask = S.newMask();
  await hal.putUp(mask, await S.takePasses(sql, "hal_1", hal, 3), { side: "have", kind: "skill", topic: "pictures", title, body: "It works well.", tags: words, terms: { free: false, honey: 5, swap: null, open: false } });
  return mask;
}
const GOOD = "# Photos\n\n## Steps\n1. Stand by a window and turn off the lamp.\n2. Use white paper under the product.\n3. Step back and zoom in a little.\n\n## Check\n- No hard shadow.";

// ── stopped while it looks for somebody ──────────────────────────────────
const photos = await sells("Clean product photos", ["photos", "product"]);
const ANA = await person("ana_1", "Ana Petrova");
await A.askForGoal(sql, ANA, { side: "need", words: "clean product photos" });
meanwhile = { step: "pick", do: () => stop(ANA) };
await round(ANA);
check("stopped while it was choosing: nobody is written to any more", (await count("hive_talks")) === 0 && (await first(ANA)).state === "stopped");
await A.askForGoal(sql, ANA, { side: "need", words: "clean product photos" });
meanwhile = { step: "line", do: () => stop(ANA) };
await round(ANA);
check("nor when it was about to write", (await count("hive_talks")) === 0);
await round(ANA);
check("and nothing of it stays up", (await count("hive_cards", "side = 'need' AND status = 'open'")) === 0);

// ── stopped just before it is paid ───────────────────────────────────────
const BEN = await person("ben_1", "Ben Okafor");
async function agreed(who: string, mask = photos): Promise<string> {
  await A.askForGoal(sql, who, { side: "need", words: "clean product photos" }); await round(who);
  const id = (await A.talksOf(sql, who))[0]!.id;
  await hal.offer(mask, id, { host: { goods: { kind: "skill", title: "Clean product photos", about: "Five steps" } }, caller: { honey: 5 } }, "This is it.");
  await round(who); await answer(who, "spend_honey"); await round(who);
  await hal.putGoods(mask, id, { kind: "skill", body: GOOD });
  return id;
}
const bens = await agreed(BEN);
await round(BEN, hiveWhen(BEN, /GET \/?.*talks\//, () => stop(BEN)));
let t = (await A.talkById(sql, BEN, bens))!;
check("stopped a moment before the payment: nothing is paid, and it is called off", (await all(BEN)) === 100 && t.talk?.deal?.state === "void" && (await listSkills(sql, BEN)).length === 0, [await all(BEN), t.talk?.deal?.state, t.outcome]);

// ── a yes and a stop, right after each other ─────────────────────────────
const CAT = await person("cat_1", "Cat Moore", 10);
const cats = await A.addGoal(sql, CAT, { side: "need", topic: "pictures", title: "Calmer photo pages", body: "I need calmer pages.", tags: [], why: "", fromYou: false, limits: { honey: null, free: true, swap: null }, state: "asking" });
{
  const { askFirst } = await import("../src/lib/buzzy/approvals");
  const q = await askFirst(sql, CAT, { category: "ask_hive", title: "May I?", why: "", leaves: [], does: "advocate.go", data: { goal: cats.id } });
  await sql`UPDATE buzzy_advocate_goals SET approval_id = ${q.id} WHERE id = ${cats.id}`;
  await answerAsk(sql, CAT, q.id, "once");
  // The round read her questions, and then she pressed Stop.
  const slow = Object.assign(((...a: Parameters<typeof sql>) => sql(...a)) as typeof sql, sql);
  let stopped = false;
  const wait = async () => { if (!stopped) { stopped = true; await A.stopGoal(sql, CAT, cats.id); } };
  const late = new Proxy(slow, {
    apply: async (_f, _t, a: unknown[]) => { if (/SELECT \* FROM buzzy_approvals WHERE id/.test((a[0] as string[]).join("?"))) await wait(); return (sql as unknown as (...x: unknown[]) => unknown)(...a); },
  });
  await A.advocateRound(late, CAT, {});
}
check("a stop right after the yes is the last word", (await A.goalById(sql, CAT, cats.id))!.state === "stopped" && (await count("hive_cards", "title = 'Calmer photo pages' AND status = 'open'")) === 0, (await A.goalById(sql, CAT, cats.id))!.state);

// ── stopped while it searches the web ────────────────────────────────────
const read: string[] = [];
Web.theWeb.on = () => true;
Web.theWeb.search = async (q) => ({ ok: true, query: q, results: [{ title: "A page", url: "https://a.example/x", snippet: "" }] });
Web.theWeb.read = async (url) => { read.push(url); return { ok: true, text: "Keep three numbers and use the same page every week. ".repeat(12), finalUrl: url }; };
const DEE = await person("dee_1", "Dee Larsen");
const searching = async () => { await A.askForGoal(sql, DEE, { side: "need", words: "kinder reminders for late invoices" }); await round(DEE); await answer(DEE, "look_web"); };
await searching();
meanwhile = { step: "way", do: () => stop(DEE) };
await round(DEE); await round(DEE);
check("stopped while it reads the web: nothing is kept, and nothing is asked about it", (await listSkills(sql, DEE)).length === 0 && (await waitingAsks(sql, DEE)).length === 0, (await waitingAsks(sql, DEE)).map((a) => a.title));
await searching(); read.length = 0;
Web.theWeb.search = async (q) => { await stop(DEE); return { ok: true, query: q, results: [{ title: "A page", url: "https://a.example/x", snippet: "" }] }; };
await round(DEE);
check("stopped while it searches: no page is opened", read.length === 0, read);

// ── a piece of work ──────────────────────────────────────────────────────
const METHOD = "# Market stall slogans\n\n## Steps\n1. Write down what somebody smells and hears before they see the stall at all.\n2. Take the shortest true sentence about it and cross out every word that sells.\n3. Read all of them aloud to somebody who is walking past in a hurry.";
async function works(who: string, buyer: string): Promise<string> {
  await sql`UPDATE hive_cards SET status = 'closed'`;
  await saveSkill(sql, who, { title: "Slogans for a market stall", about: "Short lines that make people stop", body: METHOD, source: "yours", topic: "writing", words: "slogan market stall lines" });
  await A.askForGoal(sql, buyer, { side: "need", kind: "work", words: `slogans for a market stall of ${buyer}` });
  await round(buyer); await round(who); await answer(who, "do_work"); await round(who); await round(buyer); await answer(buyer, "spend_honey"); await round(buyer);
  return (await A.talksOf(sql, who))[0]!.id;
}
const UMA = await person("uma_1", "Uma Castellan", 10), ZOE = await person("zoe_1", "Zoe Marchetti");
const umas = await works(UMA, ZOE);
meanwhile = { step: "work", do: async () => { const g = (await A.goalsOf(sql, UMA)).find((x) => x.kind === "work")!; await A.stopGoal(sql, UMA, g.id); } };
await round(UMA);
t = (await A.talkById(sql, UMA, umas))!;
check("stopped while the piece is made: it isn't handed over", (await count("hive_goods", "kind = 'work'")) === 0 && t.talk?.deal?.state === "void", [t.talk?.deal?.state, t.outcome]);

const VAL = await person("val_1", "Val Ortega", 10), YAN = await person("yan_1", "Yan Oduya");
const vals = await works(VAL, YAN);
const made = steps("work");
// A model that never answers the check in a way that can be read.
model.next.set("check", Array(60).fill("It looks rather nice to me."));
for (let i = 0; i < 6; i += 1) await round(VAL);
t = (await A.talkById(sql, VAL, vals))!;
check("a piece is made twice at most, whatever the check answers", steps("work") - made <= 2, steps("work") - made);
check("and then it is called off: nobody waits for days, and nobody paid", t.talk?.deal?.state === "void" && (await all(YAN)) === 100, [t.state, t.outcome]);

const named = (at: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><g ${at}><path d="M 1 1 L 50 50 L 90 10 Z"/><text x="5" y="90">Bread that was dough at midnight</text></g></svg>`;
const WES = await person("wes_1", "Wes Quillfeather", 10), YUL = await person("yul_1", "Yul Brandt");
const wess = await works(WES, YUL);
model.next.set("check", []);
model.next.set("work", [named('id="wes-quillfeather"'), named('aria-label="Drawn by Wes Quillfeather"')]);
await round(WES);
check("a name in a part of a drawing that isn't seen doesn't leave either", (await count("hive_goods", "kind = 'work'")) === 0 && !/quillfeather/i.test(JSON.stringify((await A.talkById(sql, WES, wess))!.talk)), (await A.talkById(sql, WES, wess))!.outcome);
check("and a drawing without one is fine", G.pieceNo(named('id="bread"')) === null);

// ── bought, and no answer about it that can be read ──────────────────────
await sql`UPDATE hive_cards SET status = 'closed'`;
const again = await sells("Clean product photos", ["photos", "product"]);
const FAY = await person("fay_1", "Fay Adeyemi");
const fays = await agreed(FAY, again);
const checks = steps("check");
model.next.set("check", Array(60).fill("Lovely."));
for (let i = 0; i < 8; i += 1) await round(FAY);
t = (await A.talkById(sql, FAY, fays))!;
check("something no model has a readable answer about goes back after a few tries, with the money", (await all(FAY)) === 100 && t.state === "done" && (await listSkills(sql, FAY)).length === 0, [await all(FAY), t.state, t.outcome]);
check("and doesn't go on asking for days", steps("check") - checks <= 8, steps("check") - checks);

// ── whose turn it is, when there are many ────────────────────────────────
{
  await sql`UPDATE buzzy_advocate SET next_at = now() + interval '5 hours', lease = NULL, lease_until = NULL`;
  const W = await import("../src/lib/buzzy/advocateWorker");
  const { setMode } = await import("../src/lib/buzzy/openBoards");
  const many = Array.from({ length: 11 }, (_, i) => `many_${i}`);
  for (const id of many) { await person(id, "Some One"); await sql`INSERT INTO buzzy_advocate (user_id, next_at) VALUES (${id}, now() - interval '2 hours')`; }
  const LOU = await person("lou_1", "Lou Marsh");
  await A.askForGoal(sql, LOU, { side: "need", words: "a calmer way to sort receipts" }); await round(LOU);
  await sql`UPDATE buzzy_advocate SET next_at = now() + interval '30 minutes' WHERE user_id = ${LOU}`;
  await setMode(sql, LOU, { mode: "lockdown" });
  await W.lockdownIsDue(sql);
  const [who] = await W.claim(sql, 1, "one");
  check("Lockdown goes before everybody who was waiting", who === LOU, who);
  if (who) await W.workFor(sql, who, "one");
  check("so what was up is down", (await count("hive_cards", "title LIKE 'a calmer way%' AND status = 'open'")) === 0);
  process.env.BZ_ADVOCATE_EVERY_SECONDS = "2";
  W.startAdvocate();
  await new Promise((r) => { setTimeout(r, 3500); });
  W.stopAdvocate();
  check("in one go everybody has their turn, not only three", (await count("buzzy_advocate", "user_id LIKE 'many_%' AND next_at > now()")) === many.length, await count("buzzy_advocate", "user_id LIKE 'many_%' AND next_at > now()"));
}

console.log(failed ? `\n${failed} failed` : "\nall good");
model.close();
await (await getPglite()).close();
process.exit(failed ? 1 : 0);
