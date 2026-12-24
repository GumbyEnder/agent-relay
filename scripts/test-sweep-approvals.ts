/**
 * Asking first (src/lib/buzzy/approvals.ts), on the real schema: what is asked, what a yes does and how
 * far it reaches, what Lockdown and private things never let through, and that one person's questions
 * are nobody else's.
 *
 * Run: npx tsx scripts/test-sweep-approvals.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
delete process.env.DATABASE_URL;
process.env.BZ_HIVE_HONEY = "on"; // With prices. How it is without: test-sweep-hive-honey-off.ts
const { getSql, getPglite } = await import("../src/lib/db");
const A = await import("../src/lib/buzzy/approvals");
const { HiveNo, LIMITS } = await import("../src/lib/hive/public");
import type { Ask, CategoryId, NewAsk, Rule, RuleLine } from "../src/lib/buzzy/approvals";

let failed = 0;
const check = (name: string, ok: unknown, more: unknown = "") => {
  if (ok) console.log("ok   " + name);
  else { failed += 1; console.error("FAIL " + name + (more ? " — " + (typeof more === "string" ? more : JSON.stringify(more)) : "")); }
};
const throws = async (name: string, says: RegExp, fn: () => Promise<unknown>) => {
  try { check(name, false, "it was let through: " + JSON.stringify(await fn())); } catch (e) { check(name, says.test(String(e)), String(e)); }
};
/** What went to the log instead of to the person. */
const warned: string[] = [];
console.warn = (...a: unknown[]) => { warned.push(a.map(String).join(" ")); };

const sql = await getSql();
let people = 0;
/** Every part of this test gets a person of its own. */
const someone = (name: string) => `user_${name}_${(people += 1)}`;
const call = (user: string, method: string, rest: string, body: Record<string, unknown> = {}) => A.approvalsRoute(sql, user, method, rest, body, new URLSearchParams());
interface Page { ok: boolean; waiting: Ask[]; done: Ask[]; rules: RuleLine[]; upTo: number; scale: { says: string; words: Record<number, string> } }
const page = async (user: string) => (await call(user, "GET", "")).body as unknown as Page;
const next = async (user: string) => (await call(user, "GET", "next")).body as unknown as { ok: boolean; ask: Ask | null; waiting: number };
const answer = async (user: string, id: string, a: string) => {
  const r = await call(user, "POST", id, { answer: a });
  return { status: r.status, ...(r.body as { ok: boolean; code?: string; error?: string; ask?: Ask; rule?: RuleLine }) };
};
const settings = (user: string, body: Record<string, unknown>) => call(user, "PUT", "rules", body);
const ruleFor = async (user: string, kind: CategoryId) => (await A.standingAnswers(sql, user)).rules[kind] ?? "ask";
const mode = (user: string, m: string) => sql`
  INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${user}, ${m}) ON CONFLICT (user_id) DO UPDATE SET mode = EXCLUDED.mode`;
const rows = async (user: string) => Number((await sql<{ n: number }>`SELECT count(*) AS n FROM buzzy_approvals WHERE user_id = ${user}`)[0]!.n);

/** What was done, and what was told that it isn't happening. */
const did: Array<{ user: string; data: Record<string, unknown>; ask: Ask }> = [];
const undone: Array<{ user: string; data: Record<string, unknown>; ask: Ask }> = [];
A.whenApproved("t.do", async (_sql, user, data, ask) => { did.push({ user, data, ask }); return "Your card is up on the Hive."; });
A.whenDeclined("t.do", async (_sql, user, data, ask) => { undone.push({ user, data, ask }); });
const didFor = (user: string) => did.filter((d) => d.user === user);
const undoneFor = (user: string) => undone.filter((d) => d.user === user);
const q = (more: Partial<NewAsk> = {}): NewAsk => ({ category: "offer", title: "Shall I offer your logo skill on the Hive?", why: "You make logos quickly.", does: "t.do", ...more });
const ask = (user: string, more: Partial<NewAsk> = {}) => A.askFirst(sql, user, q(more));

// ── the kinds, and the numbers ───────────────────────────────────────────
const manual = readFileSync(new URL("../docs/beezilla/HIVE.md", import.meta.url), "utf8");
const table = [...manual.matchAll(/^\| `(\w+)` \| (.+?) \| (\d+)(.*?) \|$/gm)].map((m) => ({ id: m[1]!, risk: Number(m[3]), more: m[4]! }));
check("thirteen kinds, the same ones in the same order as the manual's table", A.CATEGORIES.length === 13 && A.CATEGORIES.map((c) => c.id).join() === table.map((t) => t.id).join(), table.map((t) => t.id));
check("with the same risks", A.CATEGORIES.every((c, i) => c.risk === table[i]?.risk && A.riskOf(c.id, c.id === "spend_honey" ? { honey: 1 } : {}) === c.risk));
const steps = [...("4" + (table.find((t) => t.id === "spend_honey")?.more ?? "")).matchAll(/(\d+) up to (\d+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);
check("paying gets riskier by the steps the manual says", steps.length === 3 && steps.every(([risk, most]) => A.riskOf("spend_honey", { honey: most }) === risk && A.riskOf("spend_honey", { honey: most + 1 }) === risk + 1), steps);
check("which are 4 up to 10, 5 up to 50, 6 up to 200 and 7 above", [1, 10, 11, 50, 51, 200, 201, 10_000].map((honey) => A.riskOf("spend_honey", { honey })).join() === "4,4,5,5,6,6,7,7");
check("an amount nobody gave counts as a big one", A.riskOf("spend_honey") === 7 && A.riskOf("spend_honey", { honey: NaN }) === 7);
check("only the security check and setting something up stay home", A.CATEGORIES.filter((c) => !c.leavesHome).map((c) => c.id).join() === "security_check,set_up");
{
  // Read from the code: who calls askFirst, and with what kind. A kind nobody asks about isn't in the settings.
  const lib = new URL("../src/lib/buzzy/", import.meta.url);
  const asked = new Set(readdirSync(lib).filter((f) => f.endsWith(".ts") && f !== "approvals.ts").map((f) => readFileSync(new URL(f, lib), "utf8")).filter((t) => /\baskFirst\(/.test(t))
    .flatMap((t) => [...t.matchAll(/\bcategory: ([^,\n]+)/g)].flatMap((m) => [...m[1]!.matchAll(/"(\w+)"/g)].map((x) => x[1]!))));
  const wrongly = A.CATEGORIES.filter((c) => c.live !== asked.has(c.id)).map((c) => c.id);
  check("only what something really asks about is live", wrongly.length === 0, { wrongly, asked: [...asked] });
  check("the manual names the ones that are not", A.CATEGORIES.filter((c) => !c.live).every((c) => /Not asked about by anything yet: ([^.]+)\./.exec(manual.replace(/\s+/g, " "))![1]!.includes("`" + c.id + "`")));
}
check("only private things are locked, at 10", A.CATEGORIES.filter((c) => c.locked).map((c) => `${c.id} ${c.risk}`).join() === "personal 10");
check("every kind has a few words and a plain sentence", A.CATEGORIES.every((c) => c.label.length <= 32 && !c.label.endsWith(".") && /^[A-Z].+\.$/.test(c.says) && c.says.length <= 120));
check("every kind says what its risk is, in one short clause that fits behind the number", A.CATEGORIES.every((c) => /^[a-z]|^(?:BeeZilla|Honey|the Hive)/.test(c.danger) && c.danger.length <= 90 && !/[.!?]$/.test(c.danger)) && new Set(A.CATEGORIES.map((c) => c.danger)).size === 13);
check("ten different words, from harmless to private", new Set(Object.values(A.RISK_WORDS.words)).size === 10 && A.RISK_WORDS.words[1] === "harmless" && A.RISK_WORDS.words[5] === "some risk" && A.RISK_WORDS.words[10] === "private");
check("and a sentence that says which way they run", /^1 means .+, and 10 means it is private\.$/.test(A.RISK_WORDS.says), A.RISK_WORDS.says);
const turned = A.riskScale(10);
check("turning it round takes the words along with the numbers", turned.shown(2) === 9 && turned.words[9] === A.RISK_WORDS.words[2] && turned.words[1] === "private" && /^10 means nobody .+, and 1 means it is private\.$/.test(turned.says));

// ── decide ───────────────────────────────────────────────────────────────
check("nothing said: it asks", A.decide({}, 0, "look", 2) === "waiting" && A.decide({ look: "ask" }, 0, "look", 1) === "waiting");
check("Always yes is a yes, whatever the risk of this one", A.decide({ swap: "auto" }, 0, "swap", 9) === "approved");
check("Never is a no, even under 'fine up to'", A.decide({ look: "never" }, 9, "look", 1) === "refused");
check("'fine up to' covers that risk and lower, and nothing above", A.decide({}, 5, "offer", 5) === "approved" && A.decide({}, 5, "offer", 6) === "waiting" && A.decide({ offer: "ask" }, 5, "offer", 4) === "approved");
check("an answer about one kind says nothing about another", A.decide({ look: "auto", swap: "never" }, 0, "look_web", 3) === "waiting");
const all = A.CATEGORIES.flatMap((c) => (["ask", "auto", "never", undefined] as Array<Rule | undefined>).flatMap((rule) =>
  Array.from({ length: 10 }, (_, upTo) => Array.from({ length: 10 }, (_v, i) => ({ c, rule, upTo, risk: i + 1, says: A.decide(rule ? { [c.id]: rule } : {}, upTo, c.id, i + 1) }))).flat()));
check("private things are never approved by a standing answer: not one of 400 ways", all.filter((x) => x.c.locked).length === 400 && all.every((x) => !x.c.locked || x.says !== "approved"));
check("Never always refuses, and nothing else does", all.every((x) => (x.rule === "never") === (x.says === "refused")));
check("and no number covers paying, a board or a file: only Always yes to that very kind", all.filter((x) => x.c.own).length === 1200 && all.every((x) => !x.c.own || (x.says === "approved") === (x.rule === "auto")));
check("nothing goes ahead without Always yes or 'fine up to'", all.every((x) => x.says !== "approved" || x.rule === "auto" || x.risk <= x.upTo));

// ── a question ───────────────────────────────────────────────────────────
const ANA = someone("ana");
const first = await ask(ANA, { category: "ask_hive", leaves: [{ label: "Title", text: "A faster way to make weekly sales infographics" }, { label: "What it says", text: "One page a week.\nTakes two hours now." }] });
check("what nothing covers waits", first.state === "waiting" && /^ask_[a-f0-9]{24}$/.test(first.id));
const seen = (await A.askById(sql, ANA, first.id))!;
check("the question has the shape the manual gives it", Object.keys(seen).join() === "id,category,kind,risk,riskWord,riskSays,title,why,leaves,honey,honeySays,yes,no,remembers,status,by,outcome,createdAt,decidedAt", Object.keys(seen));
check("it says what it is, how risky, and why", seen.kind === "Say on the Hive what you need" && seen.risk === 3 && seen.riskWord === "very low risk" && seen.riskSays === "strangers read these words. Your name isn't on them" && seen.why === "You make logos quickly." && seen.honey === 0);
check("it shows every word that would leave, as it is", isDeepStrictEqual(seen.leaves, [{ label: "Title", text: "A faster way to make weekly sales infographics" }, { label: "What it says", text: "One page a week.\nTakes two hours now." }]), seen.leaves);
check("nobody answered it, and nothing was done", seen.status === "waiting" && seen.by === null && seen.decidedAt === null && seen.outcome === "" && !Number.isNaN(Date.parse(seen.createdAt)) && !didFor(ANA).length);
check("it has two buttons when nobody named them", seen.yes === "Yes" && seen.no === "No thanks");
const named = (await A.askById(sql, ANA, (await ask(ANA, { yes: "Yes, put it up", no: "Not this one" })).id))!;
check("and the ones it was given when somebody did", named.yes === "Yes, put it up" && named.no === "Not this one");

const dirty = (await A.askById(sql, ANA, (await ask(ANA, {
  title: "  Shall\u0000 I \u202Eput\u202C\n this\u200B up?  " + "x".repeat(500), why: "y".repeat(5000), yes: "z".repeat(90), leaves: [{ label: "L".repeat(300), text: " a\u0000b\uD83D " }, { label: "Nothing", text: "  " }],
})).id))!;
check("hidden and broken characters are taken out of the words", dirty.title.startsWith("Shall I put this up?") && dirty.leaves[0]!.text === "ab");
check("every string has a limit", dirty.title.length <= 300 && dirty.why.length <= 1000 && dirty.yes.length === 40 && dirty.leaves[0]!.label.length === 80);
check("a part with no words in it is not shown", dirty.leaves.length === 1);
const long = async (text: string) => (await A.askById(sql, ANA, (await ask(ANA, { leaves: [{ label: "The steps", text }] })).id))!.leaves[0]!;
const whole = await long("w".repeat(LIMITS.goods));
check("the longest thing the Hive takes is shown whole", whole.text.length === LIMITS.goods && whole.label === "The steps");
const cut = await long("w".repeat(LIMITS.goods) + " and more");
check("what is longer says so where it is read first", cut.text.length === LIMITS.goods && /^The steps \(only the start/.test(cut.label), cut.label);

check("this one can be called riskier than its kind", (await A.askById(sql, ANA, (await ask(ANA, { category: "look", risk: 6 })).id))!.risk === 6);
check("but never less risky", (await A.askById(sql, ANA, (await ask(ANA, { category: "send_file", risk: 1 })).id))!.risk === 8);
const before = await rows(ANA);
await throws("a kind there isn't is a mistake in the code", /no kind "gamble"/, () => ask(ANA, { category: "gamble" as CategoryId }));
await throws("so is a question without words", /needs a title/, () => ask(ANA, { title: " \u200B " }));
await throws("and one that doesn't say what a yes does", /what a yes does/, () => ask(ANA, { does: "" }));
await throws("a payment says how much", /says how much/, () => ask(ANA, { category: "spend_honey" }));
await throws("in whole Honey Drops", /whole number/, () => ask(ANA, { category: "spend_honey", honey: 1.5 }));
await throws("not fewer than none", /whole number/, () => ask(ANA, { honey: -5 }));
await throws("and not more than the Hive moves", /whole number/, () => ask(ANA, { category: "spend_honey", honey: LIMITS.honey + 1 }));
await throws("a price can't hide under 'free', or under any other kind", /is spend_honey/, () => ask(ANA, { category: "take_free", honey: 5 }));
await throws("a risk is on the scale", /1 to 10/, () => ask(ANA, { risk: 11 }));
await throws("a question carries only so much", /too much to keep/, () => ask(ANA, { data: { text: "d".repeat(1_100_000) } }));
await throws("nobody asks from inside a transaction, because a yes may be carried out at once", /outside a transaction/, () => sql.transaction!((tx) => A.askFirst(tx, ANA, q())));
check("none of those left anything behind", (await rows(ANA)) === before);

// ── the same question ────────────────────────────────────────────────────
const BEN = someone("ben");
const one = await ask(BEN, { dedupe: "card:1" });
const two = await ask(BEN, { dedupe: "card:1", title: "Shall I offer it, in other words?" });
check("the same question isn't asked twice", two.state === "waiting" && two.id === one.id && (await rows(BEN)) === 1);
const atOnce = await Promise.all(Array.from({ length: 12 }, () => ask(BEN, { dedupe: "card:2" })));
check("not even twelve times at the same moment", new Set(atOnce.map((r) => r.id)).size === 1 && atOnce.every((r) => r.state === "waiting") && (await rows(BEN)) === 2, atOnce);
await throws("the database itself refuses a second one", /buzzy_approvals_once_idx|duplicate key/, () => sql`
  INSERT INTO buzzy_approvals (id, user_id, category, risk, title, does, dedupe) VALUES ('ask_x', ${BEN}, 'offer', 5, 'again', 't.do', 'card:1')`);
await answer(BEN, one.id, "no");
const again = await ask(BEN, { dedupe: "card:1" });
check("once it is answered it can be asked again", again.state === "waiting" && again.id !== one.id);
const long1 = "talk:" + "k".repeat(400);
check("two long names that only differ at the end are two questions", (await ask(BEN, { dedupe: long1 + "1" })).id !== (await ask(BEN, { dedupe: long1 + "2" })).id && (await ask(BEN, { dedupe: long1 + "1" })).id !== "");
check("without a name every question is its own", (await ask(BEN)).id !== (await ask(BEN)).id);

// ── standing answers ─────────────────────────────────────────────────────
const CAT = someone("cat");
await settings(CAT, { category: "offer", rule: "auto" });
const covered = await ask(CAT, { data: { card: "c1" } });
const coveredAsk = (await A.askById(sql, CAT, covered.id))!;
check("Always yes: it is done at once", covered.state === "approved" && didFor(CAT).length === 1 && didFor(CAT)[0]!.data.card === "c1");
check("and written down, so they can see it", coveredAsk.status === "done" && coveredAsk.by === "rule" && coveredAsk.outcome === "Your card is up on the Hive." && !!coveredAsk.decidedAt && (await page(CAT)).done[0]!.id === covered.id);
await settings(CAT, { category: "swap", rule: "never" });
const refused = await ask(CAT, { category: "swap", dedupe: "swap:1" });
const refusedAsk = (await A.askById(sql, CAT, refused.id))!;
check("Never: it is left alone, and written down too", refused.state === "refused" && refusedAsk.status === "declined" && refusedAsk.by === "rule" && refusedAsk.outcome === "You said never to this kind of thing, so nothing was done." && didFor(CAT).length === 1);
check("whoever asked hears that it isn't happening", undoneFor(CAT).length === 1 && undoneFor(CAT)[0]!.ask.id === refused.id);
const count = await rows(CAT);
const refusedAgain = await ask(CAT, { category: "swap", dedupe: "swap:1" });
check("asking the same again doesn't fill their list with noes", refusedAgain.state === "refused" && refusedAgain.id === refused.id && (await rows(CAT)) === count);
check("something else of that kind is written down on its own", (await ask(CAT, { category: "swap", dedupe: "swap:2" })).id !== refused.id && (await ask(CAT, { category: "swap", title: "Swap A?" })).id !== (await ask(CAT, { category: "swap", title: "Swap B?" })).id);
await settings(CAT, { upTo: 4 });
check("'fine up to 4' does what risks 4 without asking, and still asks about a payment that does", (await ask(CAT, { category: "set_up" })).state === "approved" && (await ask(CAT, { category: "spend_honey", honey: 10 })).state === "waiting");
{
  // A standing yes to paying has an end. Without one, something that fits and is dear could empty a wallet in a minute.
  const PAM = someone("pam");
  await settings(PAM, { category: "spend_honey", rule: "auto" });
  const pays = async (honey: number) => { const a = await ask(PAM, { category: "spend_honey", honey }); return { state: a.state, why: (await A.askById(sql, PAM, a.id))!.why, id: a.id }; };
  const big = await pays(51);
  check("Always yes pays 50 Honey Drops at once, and asks about 51, saying why", (await pays(50)).state === "approved" && big.state === "waiting" && /by myself up to 50 Honey Drops at once and 100 in 30 days.*goes over it/.test(big.why), big);
  check("and no more than 100 in 30 days, however small the pieces", (await pays(40)).state === "approved" && (await pays(11)).state === "waiting" && (await pays(10)).state === "approved" && (await pays(1)).state === "waiting");
  await sql`UPDATE buzzy_approvals SET created_at = created_at - interval '31 days' WHERE user_id = ${PAM} AND decided_by = 'rule'`;
  check("a month later it is good again", (await pays(20)).state === "approved");
  await call(PAM, "POST", big.id, { answer: "once" });
  check("what they said yes to themselves isn't counted against it", (await pays(50)).state === "approved" && (await pays(30)).state === "approved");
  check("the manual and the settings name the same numbers", new RegExp(`good for ${A.STANDING_HONEY.once} Honey Drops at once and ${A.STANDING_HONEY.month} in 30 days`).test(manual) && A.CATEGORIES.find((c) => c.id === "spend_honey")!.says.includes(`${A.STANDING_HONEY.once} at once and ${A.STANDING_HONEY.month} in 30 days`));
}
await settings(CAT, { upTo: 9 });
check("private things are asked about even with everything on", (await ask(CAT, { category: "personal" })).state === "waiting" && (await ask(CAT, { category: "look_web" })).state === "approved");
await sql`INSERT INTO buzzy_approval_rules (user_id, category, rule) VALUES (${CAT}, 'personal', 'auto')`;
check("even if the table says otherwise", (await ask(CAT, { category: "personal", risk: 10 })).state === "waiting" && (await ruleFor(CAT, "personal")) === "ask");

// ── yes, once, always ────────────────────────────────────────────────────
const DAN = someone("dan");
const deep = { list: [1, { a: "“quotes” and \\u0000 as words" }], emoji: "🐝", nothing: null, zero: "a\u0000b", half: "c\uD83D" };
const web = await ask(DAN, { category: "look_web", title: "Shall I search the web for quicker infographics?", data: deep });
check("a harmless question says that a yes covers the next ones", (await A.askById(sql, DAN, web.id))!.remembers === true);
const webYes = await answer(DAN, web.id, "yes");
check("yes does it, and says what came of it", webYes.status === 200 && webYes.ok && webYes.ask!.status === "done" && webYes.ask!.by === "you" && webYes.ask!.outcome === "Your card is up on the Hive." && !!webYes.ask!.decidedAt);
const got = didFor(DAN)[0]!;
check("the handler gets what was kept for it, as it was", isDeepStrictEqual(got.data, { ...deep, zero: "ab", half: "c" }), got.data);
check("and the question, already said yes to", got.ask.id === web.id && got.ask.status === "approved" && got.ask.by === "you");
check("at a low risk that yes is a yes to the next one like it", webYes.rule?.category === "look_web" && webYes.rule.rule === "auto" && (await ruleFor(DAN, "look_web")) === "auto" && (await ask(DAN, { category: "look_web" })).state === "approved");
const look1 = await ask(DAN, { category: "look" });
const lookOnce = await answer(DAN, look1.id, "once");
check("just this once is once", lookOnce.ask!.status === "done" && !lookOnce.rule && (await ruleFor(DAN, "look")) === "ask" && (await ask(DAN, { category: "look" })).state === "waiting");
const offer1 = await ask(DAN);
const offerYes = await answer(DAN, offer1.id, "yes");
check("above 3 a plain yes is for this one only", offerYes.ask!.status === "done" && offerYes.ask!.remembers === false && !offerYes.rule && (await ruleFor(DAN, "offer")) === "ask");
const risky = await ask(DAN, { category: "ask_hive", risk: 5 });
check("also when only this one is riskier than its kind", !(await answer(DAN, risky.id, "yes")).rule && (await ruleFor(DAN, "ask_hive")) === "ask");
const [offer2, offer3] = [await ask(DAN), await ask(DAN)];
const offerAlways = await answer(DAN, offer2.id, "always");
check("Always yes sets it for any risk", offerAlways.ask!.status === "done" && offerAlways.rule?.rule === "auto" && (await ruleFor(DAN, "offer")) === "auto");
check("the others already waiting showed other words: they go on waiting", (await A.askById(sql, DAN, offer3.id))!.status === "waiting");
const priv = await ask(DAN, { category: "personal", title: "Shall I look for a doctor near you?" });
const privAlways = await answer(DAN, priv.id, "always");
check("Always yes to private things is refused, in words", privAlways.status === 409 && privAlways.code === "always_asked" && /every time/.test(privAlways.error!) && (await A.askById(sql, DAN, priv.id))!.status === "waiting");
check("a yes to this one is fine, and stays with this one", (await answer(DAN, priv.id, "yes")).ask!.status === "done" && (await ruleFor(DAN, "personal")) === "ask");

// ── no, never, later ─────────────────────────────────────────────────────
const EVE = someone("eve");
const n1 = await ask(EVE, { data: { n: 1 } });
const no1 = await answer(EVE, n1.id, "no");
check("no is no: nothing is done, and whoever asked hears it", no1.ask!.status === "declined" && no1.ask!.by === "you" && !no1.rule && !didFor(EVE).length && undoneFor(EVE).length === 1 && undoneFor(EVE)[0]!.data.n === 1);
check("it says nothing about the next one", (await ruleFor(EVE, "offer")) === "ask" && (await ask(EVE)).state === "waiting");
const [n2, n3, other] = [await ask(EVE, { data: { n: 2 } }), await ask(EVE, { data: { n: 3 } }), await ask(EVE, { category: "swap" })];
const never = await answer(EVE, n2.id, "never");
check("never is a no, and stays one", never.ask!.status === "declined" && never.ask!.by === "you" && never.rule?.rule === "never" && (await ask(EVE)).state === "refused");
const n3Ask = (await A.askById(sql, EVE, n3.id))!;
check("what else was waiting of that kind is put away with it", n3Ask.status === "declined" && n3Ask.by === "rule" && undoneFor(EVE).some((u) => u.data.n === 3));
check("other kinds are not", (await A.askById(sql, EVE, other.id))!.status === "waiting");
await sql`UPDATE buzzy_approvals SET expires_at = now() + interval '2 hours' WHERE id = ${other.id}`;
const later = await answer(EVE, other.id, "later");
const until = (await sql<{ hours: number; left: number }>`
  SELECT extract(epoch FROM later_until - now())::float8 / 3600 AS hours, extract(epoch FROM expires_at - now())::float8 / 3600 AS left FROM buzzy_approvals WHERE id = ${other.id}`)[0]!;
check("later: it waits, and comes back tomorrow", later.ask!.status === "waiting" && !later.rule && until.hours > 23 && until.hours <= 24, until);
check("a question put off doesn't run out before then", until.left > 48, until);
check("until then it isn't brought up, but it is on the list", (await next(EVE)).ask === null && (await next(EVE)).waiting === 1 && (await page(EVE)).waiting[0]!.id === other.id);
await sql`UPDATE buzzy_approvals SET later_until = now() - interval '1 minute' WHERE id = ${other.id}`;
check("the day after it is", (await next(EVE)).ask?.id === other.id);

// ── two presses ──────────────────────────────────────────────────────────
const FAY = someone("fay");
const pressed = await ask(FAY);
const both = await Promise.all([answer(FAY, pressed.id, "yes"), answer(FAY, pressed.id, "yes"), answer(FAY, pressed.id, "yes")]);
check("pressed three times at once, it is done once", didFor(FAY).length === 1 && both.filter((b) => b.ok).length === 1 && both.filter((b) => b.code === "answered" && b.status === 409).length === 2, both.map((b) => b.code ?? b.status));
const torn = await ask(FAY);
const yesNo = await Promise.all([answer(FAY, torn.id, "no"), answer(FAY, torn.id, "yes")]);
const winner = yesNo.find((b) => b.ok)!.ask!.status;
check("a yes and a no at once: one of them counts", yesNo.filter((b) => b.ok).length === 1 && (winner === "done" ? didFor(FAY).length === 2 : didFor(FAY).length === 1 && undoneFor(FAY).length === 1) && (await A.askById(sql, FAY, torn.id))!.status === winner);
const late = await answer(FAY, pressed.id, "no");
check("an answer can't be changed afterwards, and it says so", late.status === 409 && late.code === "answered" && late.error === "This was answered already.");

// ── nobody else's ────────────────────────────────────────────────────────
const [GUS, HAL] = [someone("gus"), someone("hal")];
const gus1 = await ask(GUS, { dedupe: "same", title: "Only Gus should see this" });
const hal1 = await ask(HAL, { dedupe: "same", title: "Only Hal should see this" });
check("two people can be asked the same thing", gus1.id !== hal1.id && gus1.state === "waiting" && hal1.state === "waiting");
check("each sees only their own", (await page(HAL)).waiting.map((a) => a.id).join() === hal1.id && (await next(HAL)).ask?.id === hal1.id && (await next(HAL)).waiting === 1 && (await A.askById(sql, HAL, gus1.id)) === null && !JSON.stringify(await page(HAL)).includes("Only Gus"));
const theirs = await call(HAL, "POST", gus1.id, { answer: "yes" });
const nobodys = await call(HAL, "POST", "ask_" + "0".repeat(24), { answer: "yes" });
check("somebody else's question is answered like one that isn't there", theirs.status === 404 && JSON.stringify(theirs) === JSON.stringify(nobodys));
for (const a of ["once", "always", "no", "never", "later"]) await call(HAL, "POST", gus1.id, { answer: a });
check("and stays as it was, whatever they press", (await A.askById(sql, GUS, gus1.id))!.status === "waiting" && !didFor(GUS).length && !undoneFor(GUS).length && (await ruleFor(GUS, "offer")) === "ask" && (await ruleFor(HAL, "offer")) === "ask");
await settings(HAL, { category: "offer", rule: "never" });
await settings(HAL, { upTo: 9 });
check("one person's standing answers are not the other's", (await A.askById(sql, GUS, gus1.id))!.status === "waiting" && (await page(GUS)).upTo === 0 && (await ask(GUS)).state === "waiting");

// ── Lockdown ─────────────────────────────────────────────────────────────
const IDA = someone("ida");
await settings(IDA, { category: "look", rule: "auto" });
const [out, out2] = [await ask(IDA, { category: "swap" }), await ask(IDA, { category: "ask_hive" })];
await mode(IDA, "lockdown");
const had = await rows(IDA);
const shut = [await ask(IDA, { category: "look" }), await ask(IDA, { category: "personal" }), await ask(IDA)];
check("in Lockdown nothing that leaves is done or asked, whatever was allowed before", shut.every((r) => r.state === "refused" && r.id === "") && !didFor(IDA).length);
check("and nothing is written down about it", (await rows(IDA)) === had && !undoneFor(IDA).length);
const tries = [await answer(IDA, out.id, "yes"), await answer(IDA, out.id, "once"), await answer(IDA, out.id, "always")];
check("a yes to a question from before is refused, in words", tries.every((t) => t.status === 409 && t.code === "lockdown" && /^Lockdown is on/.test(t.error!)) && !didFor(IDA).length && (await ruleFor(IDA, "swap")) === "ask");
check("the question is still there", (await A.askById(sql, IDA, out.id))!.status === "waiting" && (await page(IDA)).waiting.length === 2);
check("but it isn't brought up, because a yes would not work", (await next(IDA)).ask === null && (await next(IDA)).waiting === 2);
const safe = await ask(IDA, { category: "security_check", title: "Shall I check your set-up?" });
check("what stays home goes on as always", safe.state === "waiting" && (await next(IDA)).ask?.id === safe.id && (await answer(IDA, safe.id, "yes")).ask!.status === "done");
check("a no is taken in any mode", (await answer(IDA, out2.id, "no")).ask!.status === "declined");
await mode(IDA, "advocate");
check("out of Lockdown the yes works again", (await answer(IDA, out.id, "yes")).ask!.status === "done");

// ── what a yes does, and when it can't ───────────────────────────────────
const JAN = someone("jan");
A.whenApproved("t.fault", async () => { throw new Error("connect ECONNREFUSED 10.0.0.3:5432"); });
A.whenApproved("t.no", async () => { throw new HiveNo("no_passes_left", "There are no passes left for today.", 429); });
A.whenApproved("t.quiet", async () => undefined as never);
A.whenApproved("t.long", async () => "  It\u0000 worked.\u202E  " + "o".repeat(3000));
const yesTo = async (user: string, does: string, more: Partial<NewAsk> = {}) => (await answer(user, (await ask(user, { does, ...more })).id, "yes")).ask!;
warned.length = 0;
const nobody = await yesTo(JAN, "t.not_there");
check("a yes nobody knows how to carry out is never 'done'", nobody.status === "failed" && nobody.outcome === "This can't be done any more, so nothing was done." && warned.some((w) => w.includes("t.not_there")));
warned.length = 0;
const fault = await yesTo(JAN, "t.fault");
check("when it breaks, the person gets one plain sentence", fault.status === "failed" && fault.outcome === "Something went wrong, so this may not be finished." && !JSON.stringify(await page(JAN)).includes("ECONNREFUSED"));
check("and the log gets the rest", warned.some((w) => w.includes("t.fault") && w.includes("ECONNREFUSED")));
check("a reason meant for people is passed on", (await yesTo(JAN, "t.no")).outcome === "There are no passes left for today.");
check("having nothing to say is fine", (await yesTo(JAN, "t.quiet")).status === "done");
const wordy = await yesTo(JAN, "t.long");
check("what comes back is cleaned and has a limit", wordy.outcome.startsWith("It worked. ") && wordy.outcome.length <= 1000 && wordy.outcome.length > 0);
await settings(JAN, { category: "swap", rule: "auto" });
const byRule = await ask(JAN, { category: "swap", does: "t.fault" });
check("the same when a standing yes breaks", byRule.state === "approved" && (await A.askById(sql, JAN, byRule.id))!.status === "failed");
let inside = "";
A.whenApproved("t.tx", async (db, user, _data, a) => db.transaction!(async (tx) => {
  inside = (await tx<{ status: string }>`SELECT status FROM buzzy_approvals WHERE id = ${a.id} AND user_id = ${user}`)[0]!.status;
  return "Done in one go.";
}));
check("a yes is carried out after it is written down, outside any transaction", (await yesTo(JAN, "t.tx")).outcome === "Done in one go." && inside === "approved");
let follow = { state: "", id: "" };
A.whenApproved("t.next", async (db, user) => { follow = await A.askFirst(db, user, q({ dedupe: "talk:9", title: "They want 5 more. Still fine?" })); return "I asked them."; });
await yesTo(JAN, "t.next", { dedupe: "talk:9" });
check("what a yes starts may ask the next question itself", follow.state === "waiting" && (await A.askById(sql, JAN, follow.id))!.title === "They want 5 more. Still fine?");
A.whenDeclined("t.badno", async () => { throw new Error("no such goal"); });
check("trouble with passing on a no doesn't change the no", (await answer(JAN, (await ask(JAN, { does: "t.badno" })).id, "no")).ask!.status === "declined" && warned.some((w) => w.includes("t.badno")));
warned.length = 0;
A.whenApproved("t.twice", async () => "a");
A.whenApproved("t.twice", async () => "b");
check("two things under one name are pointed out", warned.length === 1 && /registered twice/.test(warned[0]!));
const stuck = await ask(JAN);
await sql`UPDATE buzzy_approvals SET status = 'approved', decided_by = 'you', decided_at = now() - interval '5 minutes' WHERE id = ${stuck.id}`;
check("something that is being done says so", (await A.askById(sql, JAN, stuck.id))!.status === "approved");
await sql`UPDATE buzzy_approvals SET decided_at = now() - interval '2 hours' WHERE id = ${stuck.id}`;
const stuckAsk = (await A.askById(sql, JAN, stuck.id))!;
check("but not for ever: after an hour it was cut off", stuckAsk.status === "failed" && stuckAsk.outcome === "This was cut off before it was finished.");

// ── running out ──────────────────────────────────────────────────────────
const KIM = someone("kim");
const makeOld = (id: string) => sql`UPDATE buzzy_approvals SET expires_at = now() - interval '1 minute' WHERE id = ${id}`;
const days = (await sql<{ days: number }>`SELECT extract(epoch FROM expires_at - created_at)::float8 / 86400 AS days FROM buzzy_approvals WHERE id = ${(await ask(KIM, { data: { n: 0 }, dedupe: "k" })).id}`)[0]!.days;
check("a question waits two weeks", Math.round(days) === 14);
const old = (await page(KIM)).waiting[0]!.id;
await makeOld(old);
const reads = await Promise.all([page(KIM), page(KIM), next(KIM), A.waitingAsks(sql, KIM)]);
const gone = (await page(KIM)).done[0]!;
check("then it is put away when the questions are read", reads[0].waiting.length === 0 && reads[3].length === 0 && gone.id === old && gone.status === "expired" && gone.by === null && gone.outcome === "This waited too long for an answer, so nothing was done.");
check("and whoever asked hears it once, however many read at the same time", undoneFor(KIM).length === 1 && undoneFor(KIM)[0]!.ask.status === "expired");
const tooLate = await answer(KIM, old, "yes");
check("a yes that comes too late does nothing, and says so", tooLate.status === 409 && tooLate.code === "expired" && /waited too long/.test(tooLate.error!) && !didFor(KIM).length);
const fresh = await ask(KIM, { dedupe: "k" });
await makeOld(fresh.id);
const justLate = await answer(KIM, fresh.id, "yes");
check("even when nobody read the list in between", justLate.code === "expired" && !didFor(KIM).length);
const stale = await ask(KIM, { dedupe: "k" });
await makeOld(stale.id);
const renewed = await ask(KIM, { dedupe: "k" });
check("one that ran out doesn't keep the question from being asked again", renewed.state === "waiting" && renewed.id !== stale.id);
const lou = await ask(someone("lou"));
await makeOld(lou.id);
await makeOld(renewed.id);
check("putting away counts, and only touches this person's", (await A.expireAsks(sql, KIM)) === 1 && (await A.expireAsks(sql, KIM)) === 0 && (await sql<{ status: string }>`SELECT status FROM buzzy_approvals WHERE id = ${lou.id}`)[0]!.status === "waiting");

// ── a question about nothing any more ────────────────────────────────────
const [OLA, PAT] = [someone("ola"), someone("pat")];
const [gone1, gone2, stays, pats] = [await ask(OLA), await ask(OLA), await ask(OLA), await ask(PAT)];
await answer(OLA, gone2.id, "yes");
await A.takeBack(sql, OLA, [gone1.id, gone2.id, pats.id, null], "That talk is over.");
const back = (await A.askById(sql, OLA, gone1.id))!;
check("whoever asked can take a question back, and it says why", back.status === "expired" && back.outcome === "That talk is over." && (await answer(OLA, gone1.id, "yes")).error === "That talk is over." && didFor(OLA).length === 1 && !undoneFor(OLA).length);
check("only what waits, and only this person's", (await A.askById(sql, OLA, gone2.id))!.status === "done" && (await A.askById(sql, OLA, stays.id))!.status === "waiting" && (await A.askById(sql, PAT, pats.id))!.status === "waiting");

// ── thirty at most ───────────────────────────────────────────────────────
const MAX = someone("max");
const kinds: CategoryId[] = ["swap", "ask_hive", "send_file"];
const many: string[] = [];
for (let i = 0; i < A.MOST_WAITING; i += 1) many.push((await ask(MAX, { category: kinds[i % 3]!, data: { i } })).id);
check("thirty questions can wait", A.MOST_WAITING === 30 && (await page(MAX)).waiting.length === 30 && !undoneFor(MAX).length);
const extra = await ask(MAX, { category: "look", data: { i: 30 } });
const pushed = (await A.askById(sql, MAX, many[1]!))!;
check("with one more, the oldest of the least risky goes", (await page(MAX)).waiting.length === 30 && pushed.status === "expired" && /Too many questions/.test(pushed.outcome) && undoneFor(MAX).length === 1 && undoneFor(MAX)[0]!.data.i === 1);
check("never the new one, even if it is the least risky", (await A.askById(sql, MAX, extra.id))!.status === "waiting");
await Promise.all(Array.from({ length: 8 }, () => ask(MAX, { category: "send_file" })));
const kept = (await page(MAX)).waiting;
check("eight more at once: still thirty, and the riskier ones are still there", kept.length === 30 && many.filter((_, i) => i % 3 !== 1).every((id) => kept.some((k) => k.id === id)), kept.length);

// ── the page's door ──────────────────────────────────────────────────────
const NED = someone("ned");
const empty = await call(NED, "GET", "");
const start = empty.body as unknown as Page;
check("the page gets everything it shows", empty.status === 200 && Object.keys(start).join() === "ok,waiting,done,rules,upTo,honeyOff,scale" && start.ok && !start.waiting.length && !start.done.length && start.upTo === 0, Object.keys(start));
check("every kind that can come up, asking about each to begin with", start.rules.map((r) => r.category).join() === A.CATEGORIES.filter((c) => c.live).map((c) => c.id).join() && start.rules.every((r) => r.rule === "ask" && Object.keys(r).join() === "category,label,says,risk,rule,locked,own,covers" && !!r.covers === (r.category === "spend_honey")) && !start.rules.some((r) => r.locked));
check("paying shows its range, the others their number", start.rules.find((r) => r.category === "spend_honey")!.risk === "4–7" && start.rules.find((r) => r.category === "security_check")!.risk === "2" && start.rules.find((r) => r.category === "swap")!.risk === "6");
check("and what the numbers mean", start.scale.words[1] === "harmless" && start.scale.words[10] === "private" && Object.keys(start.scale.words).length === 10 && start.scale.says.length > 20 && JSON.stringify(start.scale) === JSON.stringify(JSON.parse(JSON.stringify(start.scale))));
check("nothing to bring up", JSON.stringify((await call(NED, "GET", "next")).body) === JSON.stringify({ ok: true, ask: null, waiting: 0, came: null }));
const bar: string[] = [];
for (const [category, risk] of [["swap", 6], ["offer", 5], ["ask_hive", 3], ["spend_honey", 4], ["look", 2]] as const) bar.push((await ask(NED, { category, honey: category === "spend_honey" ? 5 : 0, title: `Risk ${risk}?` })).id);
check("the list is oldest first", (await page(NED)).waiting.map((a) => a.id).join() === bar.join());
const order: string[] = [];
for (let i = 0; i < 5; i += 1) { const n = await next(NED); order.push(n.ask!.title + n.waiting); await answer(NED, n.ask!.id, "no"); }
check("the bar brings up the easy ones first, the oldest of them first, and 5 or more last", order.join() === "Risk 3?5,Risk 4?4,Risk 2?3,Risk 6?2,Risk 5?1", order);
check("answered ones are listed newest first", (await page(NED)).done.map((a) => a.title).join() === "Risk 5?,Risk 6?,Risk 2?,Risk 4?,Risk 3?");
await settings(NED, { category: "offer", rule: "auto" });
for (let i = 0; i < 31; i += 1) await ask(NED, { title: `Offer ${i}` });
const lastThirty = (await page(NED)).done;
check("and only the last thirty", lastThirty.length === 30 && lastThirty[0]!.title === "Offer 30" && lastThirty[29]!.title === "Offer 1");

const set = await settings(NED, { category: "look_web", rule: "never" });
check("a standing answer can be set, and the list comes back", set.status === 200 && Object.keys(set.body).join() === "ok,rules,upTo,honeyOff" && (set.body as unknown as Page).rules.find((r) => r.category === "look_web")!.rule === "never");
check("and taken back", ((await settings(NED, { category: "look_web", rule: "ask" })).body as unknown as Page).rules.find((r) => r.category === "look_web")!.rule === "ask");
check("'fine up to' goes from 0 to 9", ((await settings(NED, { upTo: 9 })).body as unknown as Page).upTo === 9 && ((await settings(NED, { upTo: 0 })).body as unknown as Page).upTo === 0);
const twoInOne = (await settings(NED, { category: "swap", rule: "auto", upTo: 3 })).body as unknown as Page;
check("both can be sent at once", twoInOne.upTo === 3 && twoInOne.rules.find((r) => r.category === "swap")!.rule === "auto");
await settings(NED, { upTo: 0 });
const waitingOffer = await ask(NED, { category: "share_board" });
await settings(NED, { category: "share_board", rule: "auto" });
check("Always yes in the settings doesn't answer what is already waiting", (await A.askById(sql, NED, waitingOffer.id))!.status === "waiting");
await settings(NED, { category: "share_board", rule: "never" });
check("Never in the settings does", (await A.askById(sql, NED, waitingOffer.id))!.status === "declined");
const wasSet = JSON.stringify((await page(NED)).rules) + (await page(NED)).upTo;
const wrong: Array<[number, string, Record<string, unknown>]> = [
  [400, "nothing_to_change", {}], [400, "nothing_to_change", { something: 1 }], [400, "bad_category", { rule: "auto" }], [400, "bad_category", { category: "gamble", rule: "auto" }],
  [400, "bad_category", { category: "*", rule: "auto" }], [400, "bad_category", { category: ["look"], rule: "auto" }], [400, "bad_category", { category: "__proto__", rule: "auto" }],
  [400, "bad_rule", { category: "look" }], [400, "bad_rule", { category: "look", rule: "always" }], [400, "bad_rule", { category: "look", rule: null }], [409, "always_asked", { category: "personal", rule: "auto" }],
  ...[-1, 10, 1.5, "3", null, true, [2]].map((upTo) => [400, "bad_up_to", { upTo }] as [number, string, Record<string, unknown>]), [400, "bad_up_to", { category: "look", rule: "auto", upTo: 10 }],
];
for (const [status, code, body] of wrong) {
  const r = await settings(NED, body);
  if (r.status !== status || r.body.code !== code || r.body.ok !== false || !/^[A-Za-z].+\.$/.test(String(r.body.error))) check("settings refuse " + JSON.stringify(body), false, r);
}
check(`${wrong.length} wrong settings are refused in words, and change nothing`, JSON.stringify((await page(NED)).rules) + (await page(NED)).upTo === wasSet);
check("a kind that isn't listed keeps its answer all the same", (await settings(NED, { category: "personal", rule: "never" })).status === 200 && (await ruleFor(NED, "personal")) === "never" && !(await page(NED)).rules.some((r) => r.category === "personal") && (await ask(NED, { category: "personal" })).state === "refused");

const open = await ask(NED, { category: "do_work" });
for (const a of [undefined, null, "", "YES", "maybe", 1, ["yes"], { yes: true }]) {
  const r = await call(NED, "POST", open.id, a === undefined ? {} : { answer: a });
  if (r.status !== 400 || r.body.code !== "bad_answer") check("an answer that isn't one: " + JSON.stringify(a), false, r);
}
check("an answer that isn't one is refused, and the question waits", (await A.askById(sql, NED, open.id))!.status === "waiting");
const answered = await call(NED, "POST", open.id, { answer: "yes" });
check("an answer comes back with the question, and a rule only when one was set", answered.status === 200 && Object.keys(answered.body).join() === "ok,ask");
const statusOf = async (method: string, rest: string) => { const r = await call(NED, method, rest, { answer: "no" }); return r.status + (r.body.ok === false && typeof r.body.error === "string" ? "" : "!"); };
check("the wrong method is said", (await Promise.all([statusOf("POST", ""), statusOf("PUT", ""), statusOf("POST", "next"), statusOf("GET", "rules"), statusOf("DELETE", "rules"), statusOf("GET", open.id), statusOf("DELETE", open.id)])).every((s) => s === "405"));
check("and what isn't there isn't", (await Promise.all([statusOf("GET", "nope"), statusOf("POST", "ask_zz"), statusOf("POST", open.id + "/x"), statusOf("POST", open.id.toUpperCase()), statusOf("PUT", "rules/look"), statusOf("POST", "ask_" + "f".repeat(24)), statusOf("POST", "' OR 1=1 --")])).every((s) => s === "404"));
await sql`INSERT INTO buzzy_approvals (id, user_id, category, risk, title, does) VALUES (${"ask_" + "a".repeat(24)}, ${NED}, 'time_travel', 4, 'From a newer BeeZilla', 't.do')`;
const newer = (await page(NED)).waiting.find((a) => a.title === "From a newer BeeZilla")!;
check("a question of a kind this version doesn't know is shown, and held to the strictest rules", newer.kind === "Something else" && (await answer(NED, newer.id, "always")).code === "always_asked");

// ── what BeeZilla says about it ──────────────────────────────────────────
const say = A.askAnswerSentence;
const line = (more: Partial<Ask>): string => say({ ...seen, ...more });
check("one sentence for each way it can stand", [
  [line({ status: "waiting", title: "Shall I search the web?" }), "This is still waiting for your answer: Shall I search the web?"],
  [line({ status: "waiting", title: "Search the web" }), "This is still waiting for your answer: Search the web."],
  [line({ status: "approved" }), "That is being done now."],
  [line({ status: "done", outcome: "Your card is up on the Hive." }), "Your card is up on the Hive."],
  [line({ status: "done", outcome: "" }), "That's done."],
  [line({ status: "failed", outcome: "There are no passes left for today." }), "That didn't work: There are no passes left for today."],
  [line({ status: "declined", by: "you" }), "All right, I won't do that."],
  [line({ status: "declined", by: "rule" }), "You said never to this kind of thing, so nothing was done."],
  [line({ status: "expired", outcome: "This waited too long for an answer, so nothing was done." }), "This waited too long for an answer, so nothing was done."],
].every(([a, b]) => a === b));
check("and a second when the answer covers the next ones too, since no button says so there", say(webYes.ask!, webYes.rule) === "Your card is up on the Hive. From now on I won't ask first about this kind of thing: Search the web."
  && say(never.ask!, never.rule) === "All right, I won't do that. I won't ask about this kind of thing again: Offer what you're good at.", say(webYes.ask!, webYes.rule));

await (await getPglite()).close();
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
