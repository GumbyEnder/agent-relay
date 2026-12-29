/**
 * "It's here": what the bar at the top of every page says about something the person said yes to (hivePerson.ts cameSince, toldUpTo).
 * In a run with a real AI, BeeZilla said "I'll tell you when it arrives", and nothing did. Whole trades are in test-sweep-advocate.ts, a web
 * search in -web.ts, the bar itself in test-sweep-ask-bar.mjs; this is about what is news, to whom, and how often.
 *
 * Run: npx tsx scripts/test-sweep-hive-came.ts
 */
import { approvalsRoute, check, end, hivePersonRoute, hiveStatusForTalk, person, post, saveSkill, sql } from "./hive-attack-kit";
type Came = { id: number; says: string; good: boolean; link: { label: string; href: string } | null };

const none = new URLSearchParams();
const next = async (who: string) => (await approvalsRoute(sql, who, "GET", "next", {}, none)).body as { ok: boolean; came: Came | null; ask: { title: string } | null; waiting: number };
const came = async (who: string) => (await next(who)).came;
const seen = (who: string, id: unknown, method = "POST") => approvalsRoute(sql, who, method, "came", { id } as Record<string, unknown>, none);
const page = (who: string) => hivePersonRoute(sql, who, "GET", "", {}, none);
let n = 0;
/** A line in what BeeZilla did, with the talk, the goal and the yes behind it. */
async function line(who: string, what: string, says: string, o: { side?: string; by?: "you" | "rule" | null; about?: string; got?: string; kind?: string; outcome?: string; done?: boolean; ago?: string } = {}) {
  const i = String(++n).padStart(4, "0"), goal = "go_" + i, talk = "ht_" + i, ask = o.by === null ? null : "ask_" + i;
  const skill = o.got ? (await saveSkill(sql, who, { title: o.got, about: "x", body: `# ${o.got}\n1. One thing.\n2. Another thing.`, source: "hive", topic: "other", words: "x", ...(o.kind ? { kind: o.kind as "work" } : {}) })).id : null;
  if (ask) await sql`INSERT INTO buzzy_approvals (id, user_id, category, risk, title, does, status, decided_by) VALUES (${ask}, ${who}, ${o.about ?? "spend_honey"}, 5, 'x', 'advocate.go', 'done', ${o.by ?? "you"})`;
  await sql`INSERT INTO buzzy_advocate_goals (id, user_id, side, title, body, state, outcome) VALUES (${goal}, ${who}, ${o.side ?? "need"}, ${"Thing " + n}, 'x', ${o.done ? "done" : o.outcome ? "stopped" : "on"}, ${o.outcome ?? ""})`;
  await sql`
    INSERT INTO buzzy_advocate_talks (user_id, id, goal_id, mask, number, with_number, you, card, state, approval_id, skill_id)
    VALUES (${who}, ${talk}, ${goal}, 'x', '111-1111', '222-2222', 'host', '{}'::jsonb, 'done', ${ask}, ${skill})`;
  await sql`INSERT INTO buzzy_advocate_log (user_id, what, says, goal_id, talk_id, at) VALUES (${who}, ${what}, ${says}, ${goal}, ${talk}, now() - ${o.ago ?? "0 minutes"}::interval)`;
  return { goal, talk, skill };
}

// ── once, and never too early ────────────────────────────────────────────
const ANA = await person("ana_came", "Ana Petrova", 10), BEN = await person("ben_came", "Ben Okafor", 10);
check("nothing has come: nothing to say", (await came(ANA)) === null);
await page(ANA);
const first = await line(ANA, "got", "Got “One evening” from BeeZilla 222-2222, for 12 Honey Drops.", { got: "One evening" });
const it = await came(ANA);
check("she looked at the Hive page before anything had happened there: what comes later is still told", it?.good && it.says === "It's here: “One evening”." && it.link?.href === "/buzzy/hive#skill-" + first.skill, JSON.stringify(it));
await hiveStatusForTalk(sql, ANA);
check("asked about in a conversation, it stays news", (await came(ANA))?.id === it!.id);
check("nobody else hears of it", (await came(BEN)) === null);
await seen(BEN, it!.id);
check("nor can they call it seen", (await came(ANA))?.id === it!.id);
check("seen: never again", (await seen(ANA, it!.id)).status === 200 && (await came(ANA)) === null);
await seen(ANA, Number.MAX_SAFE_INTEGER);
const work = await line(ANA, "got", "Got “Newsletter” from BeeZilla 222-2222, for 20 Honey Drops.", { got: "Newsletter", kind: "work" });
const piece = await came(ANA);
check("a number from the future calls nothing seen that comes afterwards", piece?.says === "It's here: “Newsletter”.", JSON.stringify(piece));
check("a finished piece is something to read, not a way to do it", piece?.link?.label === "Read it" && piece.link.href.endsWith(work.skill!));
await line(ANA, "got", "Got “Third” from BeeZilla 222-2222.", { got: "Third" });
const two = await came(ANA);
check("two at once are one line", two?.says === "2 things you wanted are here. The newest: “Third”." && two.link?.href === "/buzzy/hive", JSON.stringify(two));
await page(ANA);
check("the Hive page has them all: nothing is left for the bar", (await came(ANA)) === null);
{
  // It arrives while that page is being put together: it isn't on it, so the bar still has to say it.
  let first = true;
  const meanwhile = new Proxy(sql, { apply: (f, self, a: unknown[]) => {
    if (!first || !/FROM buzzy_advocate_goals/.test(String(a[0]))) return Reflect.apply(f as never, self, a);
    first = false;
    return (Reflect.apply(f as never, self, a) as Promise<unknown>).then(async (rows) => { await line(ANA, "got", "Got “Late” from BeeZilla 222-2222.", { got: "Late" }); return rows; });
  } });
  await hivePersonRoute(meanwhile as typeof sql, ANA, "GET", "", {}, none);
  const late = await came(ANA);
  check("what comes while the page is on its way is still told", !first && late?.says === "It's here: “Late”.", JSON.stringify(late));
  await page(ANA);
}

// ── what is news ─────────────────────────────────────────────────────────
await line(BEN, "called_off", "The trade about “Door text” is off. The other side called it off, so you didn't get it and it costs you nothing.");
const off = await came(BEN);
check("he said yes and it won't come: that is told, without a link", off?.good === false && off.link === null && off.says.startsWith("The trade about “Door text” is off."), JSON.stringify(off));
await seen(BEN, off!.id);
await line(BEN, "not_kept", "It wasn't what was promised. It is only headings. I gave it back and you get your 12 Honey Drops.");
check("what wasn't good enough is told with what it was for", (await came(BEN))?.says === `About “Thing ${n}”: It wasn't what was promised. It is only headings. I gave it back and you get your 12 Honey Drops.`, JSON.stringify(await came(BEN)));
await line(BEN, "got", "Got “Better” from BeeZilla 222-2222.", { got: "Better" });
check("something good and something bad: the good is said", (await came(BEN))?.says === "It's here: “Better”.");
await page(BEN);
for (const [what, o] of [
  ["a standing yes made that trade: that nothing came of it is no news", { by: "rule" }],
  ["a talk that ended before anybody was asked is no news", { by: null }],
  ["what they stopped themselves is no news", { outcome: "You stopped it." }],
  ["when they have it from somebody else by now, that this one came to nothing is no news", { done: true }],
  ["nor is a sale that came to nothing", { side: "have", about: "offer" }],
  ["nor what is older than three days", { ago: "4 days" }],
] as const) {
  await line(BEN, "called_off", "The trade about “Door text” is off.", o);
  check(what, (await came(BEN)) === null, JSON.stringify(await came(BEN)));
}
await line(BEN, "called_off", "The trade about “My way” is off.", { side: "have", about: "swap" });
check("but a swap is: he would have got something for it", (await came(BEN))?.says === "The trade about “My way” is off.");
await page(BEN);
await line(BEN, "called_off", "The trade about “Lamp” is off.", { outcome: "It didn't look right, so I called it off." });
check("they asked about one card, and it ended with that: it is told", (await came(BEN))?.says === "The trade about “Lamp” is off.");
await page(BEN);
await line(BEN, "got", "Got “By itself” from BeeZilla 222-2222.", { got: "By itself", by: "rule" });
check("what a standing yes brought is told: it is theirs now", (await came(BEN))?.says === "It's here: “By itself”.");
await sql`DELETE FROM buzzy_skills WHERE user_id = ${BEN}`;
check("not when they have deleted it already", (await came(BEN)) === null);
for (const what of ["wrote", "heard", "agreed", "paid", "back", "earned", "kept_back", "thought"]) await line(BEN, what, "A step on the way.");
check("the steps on the way are no news", (await came(BEN)) === null);

// ── the door ─────────────────────────────────────────────────────────────
check("only a number of a line will do", (await Promise.all([0, -1, 1.5, "7", null, undefined].map((id) => seen(ANA, id)))).every((r) => r.status === 400));
check("and only as a change", (await seen(ANA, 1, "GET")).status === 405);
await post(ANA, { side: "need", words: "a faster way to plan our spring open day" });
await sql`INSERT INTO buzzy_approvals (id, user_id, category, risk, title, does) VALUES ('ask_waits', ${ANA}, 'spend_honey', 5, 'Shall I get it?', 'advocate.go')`;
await line(ANA, "got", "Got “Fourth” from BeeZilla 222-2222.", { got: "Fourth" });
const both = await next(ANA);
check("a question and news come together, and the bar chooses", both.ask?.title === "Shall I get it?" && both.came?.says === "It's here: “Fourth”.", JSON.stringify(both));
await sql`ALTER TABLE buzzy_advocate RENAME COLUMN told TO gone`;
const still = await next(ANA);
check("news that can't be read never keeps a question back", still.ok && still.ask?.title === "Shall I get it?" && still.came === null, JSON.stringify(still));
await sql`ALTER TABLE buzzy_advocate RENAME COLUMN gone TO told`;
await end(/Ana|Petrova|Ben|Okafor|people\.example/);
