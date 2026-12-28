/**
 * Asking first: what BeeZilla may do on its own, what it has to ask about, and what was said.
 *
 * Decided 2026-12-23 (issue #874): what BeeZilla wants to do needs a person's approval. They can give it
 * once or for good, and for each kind of thing the settings say whether BeeZilla asks every time, never
 * asks, or leaves it alone. For something harmless, such as a web search that gives nothing about them
 * away, one yes is enough for the next ones like it.
 *
 * So whatever BeeZilla wants to do by itself has a kind (CATEGORIES) and a risk from 1 to 10, and goes
 * through askFirst():
 *   - a standing answer covers it: it is done, or left alone, at once, and written down so the person
 *     can see it;
 *   - nothing covers it: it waits, as a question that shows every word that would leave;
 *   - the yes, whenever it comes, does it once (whenApproved), however often the button is pressed.
 *
 * And whatever else was said:
 *   - in Lockdown nothing that leaves is asked or done, and a yes to a question from before is refused;
 *   - what is private is asked every time. No standing answer covers it;
 *   - "fine up to" never pays, shares a board or hands over a file: each of those needs an answer of its own;
 *   - a standing yes to paying is good for so much and no more (STANDING_HONEY). Above that they are asked again;
 *   - a yes is a yes to the words that were shown. When a kind becomes "Always yes", other questions of
 *     that kind go on waiting, because each of them shows different words.
 *
 * The shapes a page uses: docs/beezilla/HIVE.md. The test: scripts/test-sweep-approvals.ts,
 * and scripts/test-sweep-approval-limits.ts for what a standing yes never covers.
 */
import { createHash, randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import { HONEY_OFF, HiveNo, LIMITS, clean, honeyOn, shorten } from "@/lib/hive/public";
import { notFound, reply, said, wrongMethod, type PersonRoute } from "./door";

export type CategoryId =
  | "look" | "security_check" | "set_up" | "look_web" | "ask_hive" | "take_free" | "offer" | "do_work" | "spend_honey" | "swap"
  | "share_board" | "send_file" | "personal";
export type Rule = "ask" | "auto" | "never";
export type AskStatus = "waiting" | "approved" | "declined" | "expired" | "done" | "failed";

/** One question, as the person sees it. */
export interface Ask {
  id: string;
  category: CategoryId;
  /** The kind of thing, in words: "Pay Honey Drops". */
  kind: string;
  risk: number;
  riskWord: string;
  /** What the risk is, as the end of a sentence: "your words go to strangers, without your name". */
  riskSays: string;
  title: string;
  why: string;
  /** Every word that would leave, exactly. */
  leaves: Array<{ label: string; text: string }>;
  honey: number;
  /** For a question about Honey Drops: what they are, what they are for and what the person has. Else "". */
  honeySays: string;
  yes: string;
  no: string;
  /** A plain Yes also covers the next ones like it. */
  remembers: boolean;
  status: AskStatus;
  by: "you" | "rule" | null;
  outcome: string;
  createdAt: string;
  decidedAt: string | null;
}
export interface NewAsk {
  category: CategoryId;
  title: string;
  why: string;
  /** Which handler runs on a yes (whenApproved). */
  does: string;
  data?: Record<string, unknown>;
  leaves?: Array<{ label: string; text: string }>;
  honey?: number;
  /** When this one is riskier than its kind usually is. It can raise the risk, never lower it. */
  risk?: number;
  yes?: string;
  no?: string;
  /** The same question is never waiting twice. */
  dedupe?: string;
  /** Asked even when they said "always yes" to this kind: that yes was to BeeZilla's careful words, and these are something else. */
  each?: boolean;
}
export type Handler = (sql: Sql, userId: string, data: Record<string, unknown>, ask: Ask) => Promise<string>;

// ── the kinds of thing, and what 1 to 10 mean ────────────────────────────

export interface Category {
  id: CategoryId;
  /** What it is, in a few words. */
  label: string;
  /** What BeeZilla does then, in one sentence. */
  says: string;
  risk: number;
  /** What could go wrong, so short that it fits behind "5 of 10: ". The one place that says so: a number alone tells nobody ("risk of what?"). */
  danger: string;
  /** Something goes out of the person's account, so Lockdown refuses it. */
  leavesHome: boolean;
  /** Asked every time: it can never be "Always yes". */
  locked: boolean;
  /** Only an answer about this very kind covers it: "fine up to" never does. */
  own?: true;
  /**
   * Something in BeeZilla really asks about this today (askFirst). Only these are listed on Privacy and
   * approvals: a setting that does nothing is a promise. A standing answer to another kind is kept, still
   * counts, and is listed again with it. scripts/test-sweep-approvals.ts looks in the code for who asks.
   */
  live: boolean;
}
/** Every kind there is. The table in HIVE.md says the same, and the test holds the two together. */
export const CATEGORIES: readonly Category[] = [
  { id: "look", label: "Look on the Hive", risk: 2, leavesHome: true, locked: false, live: false, says: "BeeZilla looks on the Hive for a better way to do something, without saying who is asking.", danger: "the Hive sees what BeeZilla looks for, but not who is asking" },
  { id: "security_check", label: "Check your set-up for safety", risk: 2, leavesHome: false, locked: false, live: true, says: "BeeZilla checks that your set-up is safe and up to date, without sending anything to the Hive or the web.", danger: "nothing leaves your account" },
  { id: "set_up", label: "Set something up for you", risk: 4, leavesHome: false, locked: false, live: true, says: "BeeZilla sets up or turns off something in your account, like a scheduled job.", danger: "it changes your set-up, and a scheduled job uses some of your AI" },
  { id: "look_web", label: "Search the web", risk: 3, leavesHome: true, locked: false, live: true, says: "BeeZilla searches the web for a better way to do something, so a search engine sees the words it looks for.", danger: "a search engine sees the words BeeZilla looks for" },
  { id: "ask_hive", label: "Say on the Hive what you need", risk: 3, leavesHome: true, locked: false, live: true, says: "BeeZilla puts up a card that says what you need, with a number on it instead of your name.", danger: "strangers read these words. Your name isn't on them" },
  { id: "take_free", label: "Take in something free", risk: 3, leavesHome: true, locked: false, live: true, says: "BeeZilla brings in something free from the Hive or the web, and checks it before using it.", danger: "a stranger made it, so it may be no good. BeeZilla checks it before it uses it" },
  { id: "offer", label: "Offer what you're good at", risk: 5, leavesHome: true, locked: false, live: true, says: "BeeZilla says on the Hive what you're good at, and hands it over for the price you set.", danger: "strangers read these words and can keep them. Your name isn't on them" },
  { id: "do_work", label: "Do a piece of work for someone", risk: 5, leavesHome: true, locked: false, live: true, says: "BeeZilla does a piece of work for someone on the Hive, with your AI.", danger: "it uses some of your AI, and a stranger keeps the work. Your name isn't on it" },
  { id: "spend_honey", label: "Pay Honey Drops", risk: 4, leavesHome: true, locked: false, own: true, live: true, says: "BeeZilla pays for something with your Honey Drops. Always yes covers 50 at once and 100 in 30 days.", danger: "you pay before you have tried it, and it may help you less than it says" },
  { id: "swap", label: "Swap something", risk: 6, leavesHome: true, locked: false, live: true, says: "BeeZilla gives something of yours for something of theirs.", danger: "a stranger keeps something of yours, and what you get may help you less than it says" },
  { id: "share_board", label: "Share a board", risk: 7, leavesHome: true, locked: false, own: true, live: false, says: "BeeZilla lets other people see one of your boards.", danger: "other people see what is on your board" },
  { id: "send_file", label: "Hand over a file or picture", risk: 8, leavesHome: true, locked: false, own: true, live: false, says: "BeeZilla gives someone a file or picture of yours.", danger: "a stranger gets to keep your file" },
  { id: "personal", label: "Anything about your private life", risk: 10, leavesHome: true, locked: true, live: false, says: "Your health, family, faith, politics or home: BeeZilla asks about these every time.", danger: "it says something about your private life" },
];
const KINDS = new Map<string, Category>(CATEGORIES.map((c) => [c.id, c]));
/** A question of a kind this version doesn't know is held to the strictest rules there are. */
const kindOf = (id: string): Category => KINDS.get(id) ?? { ...KINDS.get("personal")!, id: id as CategoryId, label: "Something else", says: "", danger: "BeeZilla can't tell what this would do" };

/** Paying: up to this many Honey Drops, this risk. */
const PAYING: ReadonlyArray<readonly [most: number, risk: number]> = [[10, 4], [50, 5], [200, 6]];
const PAYING_MORE = 7;
/** What a thing of this kind risks, from 1 (harmless) to 10 (private). An amount nobody gave counts as a big one. */
export function riskOf(category: CategoryId, { honey }: { honey?: number } = {}): number {
  if (category !== "spend_honey") return kindOf(category).risk;
  return PAYING.find(([most]) => honey !== undefined && honey <= most)?.[1] ?? PAYING_MORE;
}

/** The scale as a person reads it, from the number at its harmless end. `shown` works both ways: it also turns what they read back. */
export function riskScale(harmless: 1 | 10) {
  const shown = (risk: number): number => (harmless === 1 ? risk : 11 - risk);
  const words = ["harmless", "almost harmless", "very low risk", "low risk", "some risk", "a medium risk", "high risk", "very high risk", "almost private", "private"];
  return {
    shown,
    words: Object.fromEntries(words.map((word, i) => [shown(i + 1), word])) as Record<number, string>,
    says: `${shown(1)} means nobody could learn anything about you from it, and ${shown(10)} means it is private.`,
  };
}
/**
 * What 1 to 10 mean and which way they run: the ONE place that says so.
 *
 * A scale like this can be read two ways. As how freely a thing may be talked about, 10 is the harmless
 * end. As a risk, 10 is the dangerous end. Which it should be is still open (issue #874, question 3).
 * Until that is settled, 1 is harmless and 10 is private.
 *
 * To turn it round, write 10 here and change nothing else: every number and word this file gives to a
 * person goes through it, and the code itself always counts up from harmless. (skills/hive/hive.mjs
 * runs by itself on other computers and has its own copy.)
 */
export const RISK_WORDS = riskScale(1);

/** At this risk or lower a plain Yes is also a yes to the next ones like it. */
const NO_BIG_DEAL = 3;
const remembers = (kind: Category, risk: number): boolean => risk <= NO_BIG_DEAL && !kind.locked;

// ── standing answers ─────────────────────────────────────────────────────

export interface Standing {
  rules: Partial<Record<CategoryId, Rule>>;
  /** "Fine up to": anything at this risk or lower needs no asking, but for the kinds that need an answer of their own. 0 is nothing. */
  upTo: number;
}
/** The row of buzzy_approval_rules that holds "fine up to", for all kinds at once. */
const ALL_KINDS = "*";
/** What this person said once and for all. Before they say anything: ask about everything. */
export async function standingAnswers(sql: Sql, userId: string): Promise<Standing> {
  const rows = await sql<{ category: string; rule: Rule; up_to: number }>`
    SELECT category, rule, up_to FROM buzzy_approval_rules WHERE user_id = ${userId}`;
  const standing: Standing = { rules: {}, upTo: 0 };
  for (const r of rows) {
    if (r.category === ALL_KINDS) standing.upTo = Number(r.up_to);
    else if (KINDS.has(r.category)) standing.rules[r.category as CategoryId] = r.rule === "auto" && kindOf(r.category).locked ? "ask" : r.rule;
  }
  return standing;
}
async function setRule(sql: Sql, userId: string, category: string, rule: Rule): Promise<void> {
  await sql`
    INSERT INTO buzzy_approval_rules (user_id, category, rule) VALUES (${userId}, ${category}, ${rule})
    ON CONFLICT (user_id, category) DO UPDATE SET rule = EXCLUDED.rule, updated_at = now()`;
}

/** What the standing answers say about a thing of this kind and risk. */
export function decide(rules: Standing["rules"], upTo: number, category: CategoryId, risk: number): "approved" | "waiting" | "refused" {
  const rule = rules[category] ?? "ask";
  if (rule === "never") return "refused";
  if (kindOf(category).locked) return "waiting";
  return rule === "auto" || (risk <= upTo && !kindOf(category).own) ? "approved" : "waiting";
}

/** Paying, while Honey Drops are switched off on the Hive: never asked, never done, not listed. A standing answer to it is kept. */
const cantHappen = (category: string): boolean => category === "spend_honey" && !honeyOn();
const FREE_OR_SWAP = "BeeZilla says on the Hive what you're good at, and hands it over for free or in a swap, as you say.";

/**
 * What a standing yes covers when it costs Honey Drops: this much for one thing, and this much in thirty days. Without a number, one stranger with something that fits and is dear could empty a wallet in a
 * minute. A first guess, not settled yet (docs/beezilla/HIVE.md, "Still open").
 */
export const STANDING_HONEY = { once: 50, month: 100 } as const;
async function overStanding(sql: Sql, userId: string, honey: number): Promise<boolean> {
  if (honey > STANDING_HONEY.once) return true;
  // What was called off, or given back, or agreed anew at another price, was never paid with this yes.
  const [paid] = await sql<{ n: number }>`
    SELECT COALESCE(sum(a.honey), 0) AS n FROM buzzy_approvals a
    WHERE a.user_id = ${userId} AND a.category = 'spend_honey' AND a.decided_by = 'rule' AND a.status IN ('approved', 'done') AND a.created_at > now() - interval '30 days'
      AND NOT EXISTS (SELECT 1 FROM buzzy_advocate_talks t WHERE t.user_id = a.user_id AND t.id = a.data->>'talk' AND (t.approval_id IS DISTINCT FROM a.id
        OR (t.state IN ('closed', 'done') AND COALESCE(t.talk->'deal'->>'state', 'void') IN ('void', 'returned'))))`;
  return Number(paid!.n) + honey > STANDING_HONEY.month;
}

/** One line of the list under Settings. `covers`: how far an Always yes to it goes, when it doesn't cover everything. */
export interface RuleLine { category: CategoryId; label: string; says: string; risk: string; rule: Rule; locked: boolean; own: boolean; covers: string }
const STANDS_FOR = `up to ${STANDING_HONEY.once} Honey Drops at once and ${STANDING_HONEY.month} in 30 days`;
function lineOf(kind: Category, rule: Rule = "ask"): RuleLine {
  const risks = (kind.id === "spend_honey" ? [kind.risk, PAYING_MORE] : [kind.risk]).map(RISK_WORDS.shown).sort((a, b) => a - b);
  return { category: kind.id, label: kind.label, says: kind.id === "offer" && !honeyOn() ? FREE_OR_SWAP : kind.says, risk: risks.join("–"), rule, locked: kind.locked, own: kind.own === true, covers: kind.id === "spend_honey" ? STANDS_FOR : "" };
}
async function settingsOf(sql: Sql, userId: string): Promise<{ rules: RuleLine[]; upTo: number; honeyOff: string }> {
  const { rules, upTo } = await standingAnswers(sql, userId);
  return { rules: CATEGORIES.filter((c) => c.live && !cantHappen(c.id)).map((c) => lineOf(c, rules[c.id])), upTo: upTo && RISK_WORDS.shown(upTo), honeyOff: honeyOn() ? "" : HONEY_OFF };
}

// ── what a yes does ──────────────────────────────────────────────────────

type DeclinedHandler = (sql: Sql, userId: string, data: Record<string, unknown>, ask: Ask) => Promise<void>;
const onYes = new Map<string, Handler>();
const onNo = new Map<string, DeclinedHandler>();
const nameOf = (does: string): string => clean(does, 80, false);
function register<T>(on: Map<string, T>, does: string, run: T): void {
  // Two of them would mean that a yes to one thing does another.
  if (on.has(nameOf(does)) && on.get(nameOf(does)) !== run) console.warn(`[approvals] "${does}" is registered twice; the last one counts`);
  on.set(nameOf(does), run);
}
/**
 * Say what a yes does. Registered once, at load. The string it returns is shown as what came of it.
 * To say in plain words why it could not be done, throw a HiveNo: its message is for the person. Any
 * other error is a fault, and the person only hears that something went wrong.
 */
export function whenApproved(does: string, run: Handler): void { register(onYes, does, run); }
/** Say what has to happen when the answer is no, or never comes. */
export function whenDeclined(does: string, run: DeclinedHandler): void { register(onNo, does, run); }

// ── the questions ────────────────────────────────────────────────────────

/** Questions waiting for one person at once. More than this nobody reads. */
export const MOST_WAITING = 30;
const DONE_SHOWN = 30;
/** Something that is still being done after this long was cut off: the server stopped while it ran. */
const CUT_OFF_MS = 60 * 60_000;
const ASK_ID = /^ask_[a-f0-9]{24}$/;

/** What is said about a question that ended without being done. Read on the page and said by BeeZilla alike. */
const SAYS = {
  wentWrong: "Something went wrong, so this may not be finished.",
  noHandler: "This can't be done any more, so nothing was done.",
  cutOff: "This was cut off before it was finished.",
  tooLate: "This waited too long for an answer, so nothing was done.",
  tooMany: "Too many questions were waiting, so this one was put away and nothing was done.",
  never: "You said never to this kind of thing, so nothing was done.",
};

interface AskRow {
  id: string; category: string; risk: number; title: string; why: string; leaves: unknown; honey: number; yes: string; no: string;
  does: string; data: unknown; status: AskStatus; decided_by: "you" | "rule" | null; outcome: string; created_at: unknown; decided_at: unknown;
}
function parsed<T>(v: unknown, otherwise: T): T {
  if (typeof v !== "string") return (v ?? otherwise) as T;
  try { return (JSON.parse(v) ?? otherwise) as T; } catch { return otherwise; }
}
/** Said once in each question about them: in a run with real agents people asked whether Honey Drops are money. */
const WHAT_HONEY_IS = "Honey Drops are BeeZilla's own credits, not money. They pay for what others offer on the Hive.";
const at = (v: unknown): Date => (v instanceof Date ? v : new Date(String(v)));

function askOf(r: AskRow): Ask {
  const kind = kindOf(r.category);
  const risk = RISK_WORDS.shown(r.risk);
  const cutOff = r.status === "approved" && Date.now() - at(r.decided_at).getTime() > CUT_OFF_MS;
  return {
    id: r.id, category: kind.id, kind: kind.label, risk, riskWord: RISK_WORDS.words[risk]!, riskSays: kind.danger, title: r.title, why: r.why,
    leaves: parsed(r.leaves, []), honey: r.honey, honeySays: r.honey || /\bHoney Drops?\b/.test(`${r.title} ${r.why}`) ? WHAT_HONEY_IS : "", yes: r.yes, no: r.no, remembers: remembers(kind, r.risk),
    status: cutOff ? "failed" : r.status, by: r.decided_by, outcome: cutOff ? SAYS.cutOff : r.outcome,
    createdAt: at(r.created_at).toISOString(), decidedAt: r.decided_at ? at(r.decided_at).toISOString() : null,
  };
}
/** The questions as the person sees them now: one about Honey Drops says what they have today, not what they had when it was asked. */
async function shownNow(sql: Sql, userId: string, rows: AskRow[]): Promise<Ask[]> {
  const asks = rows.map(askOf);
  const about = asks.filter((a) => a.status === "waiting" && a.honeySays);
  if (!about.length) return asks;
  // Loaded when needed: hiveSide.ts reads this file.
  const side = await import("./hiveSide");
  const [{ wallet, held }, promised] = [await side.honeyOf(sql, userId), await side.promisedHoney(sql, userId)];
  // Null on a computer of their own, where the wallet is somewhere else. What is on its way to the wallet is theirs, and pays too.
  // Somebody who has none yet isn't told "0" when they are only offered some.
  if (wallet !== null) for (const a of about) if (a.honey || wallet + held) a.honeySays += ` You have ${Math.max(0, wallet + held - promised).toLocaleString("en-US")}${promised ? ` left. Another ${promised.toLocaleString("en-US")} are set aside for what you said yes to already` : ""}.`;
  return asks;
}
async function rowOf(sql: Sql, userId: string, id: string): Promise<AskRow | null> {
  if (!ASK_ID.test(id)) return null;
  return (await sql<AskRow>`SELECT * FROM buzzy_approvals WHERE id = ${id} AND user_id = ${userId} LIMIT 1`)[0] ?? null;
}
/** Lockdown, a mode this version doesn't know, or one that can't be read: then nothing leaves. Nobody chose one yet: Advocate. */
export async function inLockdown(sql: Sql, userId: string): Promise<boolean> {
  try {
    const mode = (await sql<{ mode: string }>`SELECT mode FROM buzzy_privacy_mode WHERE user_id = ${userId} LIMIT 1`)[0]?.mode;
    return mode !== undefined && mode !== "advocate" && mode !== "open";
  } catch (e) {
    console.warn("[approvals] the mode can't be read, so nothing leaves:", e instanceof Error ? e.message : e);
    return true;
  }
}

/** A mistake in the code that asks: said loudly, where it was made, before anybody is asked anything. */
function must(ok: unknown, what: string): asserts ok {
  if (!ok) throw new Error("approvals: " + what);
}
/** The question as it is kept: words without anything hidden in them (hive/protocol.ts), and nothing cut without saying so. */
function checked(ask: NewAsk) {
  must(KINDS.has(ask.category), `there is no kind "${ask.category}"`);
  const title = shorten(ask.title, 300, false);
  must(title, "a question needs a title");
  const does = nameOf(ask.does);
  must(does, "say what a yes does (does)");
  const honey = ask.honey ?? 0;
  must(Number.isInteger(honey) && honey >= 0 && honey <= LIMITS.honey, `honey is a whole number from 0 to ${LIMITS.honey}`);
  must(ask.category !== "spend_honey" || honey > 0, "a payment says how much (honey)");
  must(ask.category === "spend_honey" || honey === 0, "what costs Honey Drops is spend_honey, whatever else it is: the switch, the most and the asking hang on that");
  const risk = Math.max(riskOf(ask.category, { honey }), ask.risk ?? 1);
  must(Number.isInteger(risk) && risk <= 10, "risk is a whole number from 1 to 10");
  const leaves = (ask.leaves ?? []).map((l) => {
    const whole = clean(l.text, Infinity);
    // The person says yes to exactly these words. What is too long to show whole says so, where it is read first.
    return { label: clean(l.label, 80, false) + (whole.length > LIMITS.goods ? " (only the start: it is too long to show whole)" : ""), text: shorten(whole, LIMITS.goods) };
  }).filter((l) => l.text);
  // For the handler, so it is kept as it came, except for what the database can't hold: zero bytes and half characters.
  const data = JSON.stringify(ask.data ?? {}, (_key, v: unknown) => (typeof v === "string" ? v.replace(/[\0\p{Cs}]/gu, "") : v));
  must(data.length <= 1_000_000, "that is too much to keep with a question (data)");
  const key = clean(ask.dedupe, 10_000, false);
  return {
    category: ask.category, risk, title, why: shorten(ask.why, 1000), leaves, honey, does, data,
    yes: clean(ask.yes, 40, false) || "Yes", no: clean(ask.no, 40, false) || "No thanks",
    // Two long keys that only differ at the end are still two questions.
    dedupe: key.length > 200 ? createHash("sha256").update(key).digest("hex") : key || null,
  };
}
type Checked = ReturnType<typeof checked>;

/** Write a question down: waiting, or answered already by a standing answer. Null: the same one is waiting (buzzy_approvals_once_idx). */
async function write(sql: Sql, userId: string, q: Checked, status: "waiting" | "approved" | "declined", outcome = ""): Promise<AskRow | null> {
  const byRule = status !== "waiting";
  const rows = await sql<AskRow>`
    INSERT INTO buzzy_approvals (id, user_id, category, risk, title, why, leaves, honey, yes, no, does, data, dedupe, status, outcome, decided_by, decided_at)
    VALUES (${"ask_" + randomBytes(12).toString("hex")}, ${userId}, ${q.category}, ${q.risk}, ${q.title}, ${q.why}, ${JSON.stringify(q.leaves)}::jsonb, ${q.honey},
      ${q.yes}, ${q.no}, ${q.does}, ${q.data}::jsonb, ${q.dedupe}, ${status}, ${outcome}, ${byRule ? "rule" : null}, CASE WHEN ${byRule} THEN now() END)
    ON CONFLICT (user_id, dedupe) WHERE dedupe IS NOT NULL AND status = 'waiting' DO NOTHING
    RETURNING *`;
  return rows[0] ?? null;
}

/** Do what the yes was for. Only whoever changed the row to 'approved' comes here, so it happens once. */
async function carryOut(sql: Sql, userId: string, row: AskRow): Promise<AskRow> {
  const run = onYes.get(row.does);
  let status: AskStatus = "failed";
  let outcome = SAYS.noHandler;
  if (!run) console.warn(`[approvals] nothing says what a yes to "${row.does}" does (whenApproved)`);
  else {
    try {
      outcome = shorten(await run(sql, userId, parsed(row.data, {}), askOf(row)), 1000);
      status = "done";
    } catch (e) {
      outcome = (e instanceof HiveNo && shorten(e.message, 1000)) || SAYS.wentWrong;
      console.warn(`[approvals] a yes to "${row.does}" failed:`, e instanceof Error ? e.message : e);
    }
  }
  const rows = await sql<AskRow>`
    UPDATE buzzy_approvals SET status = ${status}, outcome = ${outcome} WHERE id = ${row.id} AND user_id = ${userId} RETURNING *`;
  return rows[0] ?? { ...row, status, outcome };
}
/** Tell whoever asked that it isn't happening. Whatever goes wrong there changes nothing about the answer. */
async function tellNo(sql: Sql, userId: string, rows: AskRow[]): Promise<void> {
  for (const row of rows) {
    try { await onNo.get(row.does)?.(sql, userId, parsed(row.data, {}), askOf(row)); } catch (e) {
      console.warn(`[approvals] a no to "${row.does}" could not be passed on:`, e instanceof Error ? e.message : e);
    }
  }
}

/** Put away what waited too long, or can't happen any more. Runs whenever the questions are read; answers how many there were. */
export async function expireAsks(sql: Sql, userId: string): Promise<number> {
  const rows = await sql<AskRow>`
    UPDATE buzzy_approvals SET status = 'expired', outcome = ${SAYS.tooLate}, decided_at = now()
    WHERE user_id = ${userId} AND status = 'waiting' AND expires_at <= now() RETURNING *`;
  if (cantHappen("spend_honey")) rows.push(...await sql<AskRow>`
    UPDATE buzzy_approvals SET status = 'expired', outcome = ${HONEY_OFF + " So nothing was paid."}, decided_at = now()
    WHERE user_id = ${userId} AND status = 'waiting' AND category = 'spend_honey' RETURNING *`);
  await tellNo(sql, userId, rows);
  return rows.length;
}
/** What came of a yes, once it is known: until then its line among the answered ones only says "I'm on it." */
export async function cameOf(sql: Sql, userId: string, id: string | null, outcome: string): Promise<void> {
  if (id) await sql`UPDATE buzzy_approvals SET outcome = ${shorten(outcome, 1000)} WHERE id = ${id} AND user_id = ${userId} AND status = 'done'`;
}
/**
 * Take back a question that is about nothing any more: the talk ended, the offer changed, the person
 * stopped it. A yes to it would do nothing. For whoever asked, so whenDeclined doesn't run.
 */
export async function takeBack(sql: Sql, userId: string, ids: Array<string | null>, outcome: string): Promise<void> {
  const these = ids.filter((id): id is string => !!id);
  if (!these.length) return;
  await sql`
    UPDATE buzzy_approvals SET status = 'expired', outcome = ${shorten(outcome, 1000)}, decided_at = now()
    WHERE user_id = ${userId} AND id = ANY(${these}) AND status = 'waiting'`;
}
/** One question too many: the least risky of the others goes, the oldest of those first. */
async function makeRoom(sql: Sql, userId: string, newest: string): Promise<void> {
  const rows = await sql<AskRow>`
    UPDATE buzzy_approvals SET status = 'expired', outcome = ${SAYS.tooMany}, decided_at = now()
    WHERE user_id = ${userId} AND status = 'waiting' AND id IN (
      SELECT id FROM buzzy_approvals WHERE user_id = ${userId} AND status = 'waiting' AND id <> ${newest} ORDER BY risk, created_at
      LIMIT GREATEST(0, (SELECT count(*) FROM buzzy_approvals WHERE user_id = ${userId} AND status = 'waiting') - ${MOST_WAITING}))
    RETURNING *`;
  await tellNo(sql, userId, rows);
}
/** Never means never: questions of this kind that were still waiting get the same answer. Nothing leaves by a no, so that needs no asking. */
async function neverMind(sql: Sql, userId: string, category: string): Promise<void> {
  const rows = await sql<AskRow>`
    UPDATE buzzy_approvals SET status = 'declined', outcome = ${SAYS.never}, decided_by = 'rule', decided_at = now()
    WHERE user_id = ${userId} AND category = ${category} AND status = 'waiting' RETURNING *`;
  await tellNo(sql, userId, rows);
}
/** A standing Never. Written down so the person can see it, but the same thing only once in two weeks: a list full of noes hides the rest. */
async function refuse(sql: Sql, userId: string, q: Checked): Promise<string> {
  const before = await sql<{ id: string }>`
    SELECT id FROM buzzy_approvals
    WHERE user_id = ${userId} AND category = ${q.category} AND status = 'declined' AND decided_by = 'rule' AND created_at > now() - interval '14 days'
      AND dedupe IS NOT DISTINCT FROM ${q.dedupe} AND (dedupe IS NOT NULL OR title = ${q.title}) LIMIT 1`;
  if (before[0]) return before[0].id;
  const row = (await write(sql, userId, q, "declined", SAYS.never))!;
  await tellNo(sql, userId, [row]);
  return row.id;
}

/**
 * Ask, or find that a standing answer already covers it. A yes (now or later) runs the `does` handler once.
 *
 * "approved" says the answer was yes and it has been carried out; what came of it is in askById().
 * "refused" with an empty id is Lockdown, or a payment while Honey Drops are switched off: nothing is written down there.
 */
export async function askFirst(sql: Sql, userId: string, ask: NewAsk): Promise<{ state: "approved" | "waiting" | "refused"; id: string }> {
  must(sql.transaction, "ask outside a transaction: a standing yes is carried out at once, and that may use the network");
  const q = checked(ask);
  if (cantHappen(q.category) || (kindOf(q.category).leavesHome && (await inLockdown(sql, userId)))) return { state: "refused", id: "" };
  await expireAsks(sql, userId);
  for (let round = 0; round < 3; round += 1) {
    const same = q.dedupe && (await sql<{ id: string }>`
      SELECT id FROM buzzy_approvals WHERE user_id = ${userId} AND dedupe = ${q.dedupe} AND status = 'waiting' LIMIT 1`)[0];
    if (same) return { state: "waiting", id: same.id };
    const { rules, upTo } = await standingAnswers(sql, userId);
    const standing = decide(rules, upTo, q.category, q.risk);
    if (standing === "refused") return { state: standing, id: await refuse(sql, userId, q) };
    const paying = q.category === "spend_honey";
    const put = async (db: Sql) => {
      const over = paying && standing === "approved" && (await overStanding(db, userId, q.honey));
      const state = standing === "approved" && (ask.each || over) ? "waiting" : standing;
      const row = await write(db, userId, over ? { ...q, why: shorten(q.why, 850) + `\n\nYou let me pay by myself up to ${STANDING_HONEY.once} Honey Drops at once and ${STANDING_HONEY.month} in 30 days. This goes over it, so I'm asking.` } : q, state);
      return { state, row };
    };
    // One payment of a person's at a time: two at the same moment would both find room under the same most.
    const { state, row } = !paying ? await put(sql) : await sql.transaction(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${"paying:" + userId}, 0))`;
      return put(tx);
    });
    if (!row) continue; // Somebody asked the very same thing a moment ago: find that one.
    if (state === "approved") await carryOut(sql, userId, row);
    else await makeRoom(sql, userId, row.id);
    return { state, id: row.id };
  }
  throw new Error("approvals: the same question keeps being asked and answered at once");
}

/** One question of this person's, whatever became of it. */
export async function askById(sql: Sql, userId: string, id: string): Promise<Ask | null> {
  await expireAsks(sql, userId);
  const row = await rowOf(sql, userId, id);
  return row && (await shownNow(sql, userId, [row]))[0]!;
}
/** What waits for an answer, oldest first. */
export async function waitingAsks(sql: Sql, userId: string): Promise<Ask[]> {
  await expireAsks(sql, userId);
  return shownNow(sql, userId, await sql<AskRow>`SELECT * FROM buzzy_approvals WHERE user_id = ${userId} AND status = 'waiting' ORDER BY created_at, id`);
}
/** What was answered, the newest answer first. */
async function answeredAsks(sql: Sql, userId: string): Promise<Ask[]> {
  return (await sql<AskRow>`
    SELECT * FROM buzzy_approvals WHERE user_id = ${userId} AND status <> 'waiting' ORDER BY decided_at DESC, created_at DESC LIMIT ${DONE_SHOWN}`).map(askOf);
}
/**
 * The one question to bring up now. Easy ones first: a risk of 5 or more waits until those are gone.
 * What was put off waits for its day, and in Lockdown nobody is asked for a yes that would be refused.
 */
async function nextAsk(sql: Sql, userId: string): Promise<{ ask: Ask | null; waiting: number }> {
  await expireAsks(sql, userId);
  const anywhere = !(await inLockdown(sql, userId));
  const rows = await sql<AskRow>`
    SELECT * FROM buzzy_approvals WHERE user_id = ${userId} AND status = 'waiting' AND (later_until IS NULL OR later_until <= now())
      AND (${anywhere} OR category = ANY(${CATEGORIES.filter((c) => !c.leavesHome).map((c) => c.id as string)}))
    ORDER BY (risk >= 5), created_at, id LIMIT 1`;
  const n = await sql<{ n: number }>`SELECT count(*) AS n FROM buzzy_approvals WHERE user_id = ${userId} AND status = 'waiting'`;
  return { ask: (await shownNow(sql, userId, rows))[0] ?? null, waiting: Number(n[0]!.n) };
}

// ── the answers ──────────────────────────────────────────────────────────

const ANSWERS = ["yes", "once", "always", "no", "never", "later"] as const;
type No = { ok: false; code: string; error: string };
const no = (code: string, error: string): No => ({ ok: false, code, error });
const alwaysAsked = () => no("always_asked", "BeeZilla asks about your private life every time, so this can't be set to Always yes.");
const over = (row: AskRow | null): No =>
  !row ? no("not_found", "There is nothing here.")
    : row.status === "expired" ? no("expired", row.outcome || SAYS.tooLate)
      : no("answered", "This was answered already.");

/**
 * Answer it as the person: the page's buttons, and BeeZilla in a conversation when they say it there.
 * `rule` is there when the answer also covers the next ones like it.
 */
export async function answerAsk(
  sql: Sql, userId: string, id: string, answer: "yes" | "once" | "always" | "no" | "never" | "later",
): Promise<{ ok: true; ask: Ask; rule?: RuleLine } | { ok: false; code: string; error: string }> {
  must(sql.transaction, "answer outside a transaction: a yes is carried out at once, and that may use the network");
  if (!ANSWERS.includes(answer)) return no("bad_answer", "Answer with yes, once, always, no, never or later.");
  await expireAsks(sql, userId);
  const asked = await rowOf(sql, userId, id);
  if (asked?.status !== "waiting") return over(asked);
  const kind = kindOf(asked.category);

  if (answer === "later") {
    // Tomorrow it is asked again, so it can't run out before then.
    const put = await sql<AskRow>`
      UPDATE buzzy_approvals SET later_until = now() + interval '1 day', expires_at = GREATEST(expires_at, now() + interval '3 days')
      WHERE id = ${id} AND user_id = ${userId} AND status = 'waiting' RETURNING *`;
    return put[0] ? { ok: true, ask: askOf(put[0]) } : over(await rowOf(sql, userId, id));
  }

  const yes = answer === "yes" || answer === "once" || answer === "always";
  if (answer === "always" && kind.locked) return alwaysAsked();
  if (yes && kind.leavesHome && (await inLockdown(sql, userId))) return no("lockdown", "Lockdown is on, so this can't be done. Choose another mode first.");
  const rule: Rule | null = answer === "never" ? "never" : answer === "always" || (answer === "yes" && remembers(kind, asked.risk)) ? "auto" : null;
  const claimed = await sql.transaction(async (tx) => {
    const rows = await tx<AskRow>`
      UPDATE buzzy_approvals SET status = ${yes ? "approved" : "declined"}, decided_by = 'you', decided_at = now()
      WHERE id = ${id} AND user_id = ${userId} AND status = 'waiting' RETURNING *`;
    if (rows[0] && rule) await setRule(tx, userId, asked.category, rule);
    return rows[0];
  });
  if (!claimed) return over(await rowOf(sql, userId, id)); // Pressed twice: the other press has it.

  let row = claimed;
  if (yes) row = await carryOut(sql, userId, claimed);
  else await tellNo(sql, userId, [claimed]);
  if (rule === "never") await neverMind(sql, userId, asked.category);
  return { ok: true, ask: askOf(row), ...(rule ? { rule: lineOf(kind, rule) } : {}) };
}

/**
 * One sentence for BeeZilla to say in a conversation: where this question stands, or what came of it.
 * With the `rule` answerAsk() gave back, a second one says that the next ones are covered too: on the
 * page the button says that, and in a conversation nothing else would.
 */
export function askAnswerSentence(ask: Ask, rule?: RuleLine): string {
  const ended = (s: string) => (/[.!?…]$/.test(s) ? s : s + ".");
  const line = {
    waiting: `This is still waiting for your answer: ${ended(ask.title)}`,
    approved: "That is being done now.",
    done: ask.outcome ? ended(ask.outcome) : "That's done.",
    failed: `That didn't work: ${ended(ask.outcome || SAYS.wentWrong)}`,
    declined: ask.by === "rule" ? SAYS.never : "All right, I won't do that.",
    expired: ended(ask.outcome || SAYS.tooLate),
  }[ask.status];
  if (!rule || rule.rule === "ask") return line;
  return `${line} ${rule.rule === "auto" ? "From now on I won't ask first about this kind of thing" : "I won't ask about this kind of thing again"}: ${rule.label}${rule.rule === "auto" && rule.covers ? `, ${rule.covers}` : ""}.`;
}

// ── the page's door ──────────────────────────────────────────────────────

const isRule = (v: unknown): v is Rule => v === "ask" || v === "auto" || v === "never";
async function changeSettings(sql: Sql, userId: string, body: Record<string, unknown>) {
  const has = (k: string) => Object.hasOwn(body, k);
  if (!has("category") && !has("rule") && !has("upTo")) return said(400, "nothing_to_change", "Send category and rule, or upTo.");
  if (has("category") || has("rule")) {
    if (typeof body.category !== "string" || !KINDS.has(body.category)) return said(400, "bad_category", "There is no such kind of thing.");
    if (!isRule(body.rule)) return said(400, "bad_rule", "rule is ask, auto or never.");
    if (body.rule === "auto" && kindOf(body.category).locked) return said(409, alwaysAsked().code, alwaysAsked().error);
  }
  const upTo = has("upTo") && Number.isInteger(body.upTo) ? Number(body.upTo) && RISK_WORDS.shown(Number(body.upTo)) : NaN;
  if (has("upTo") && !(upTo >= 0 && upTo <= 9)) return said(400, "bad_up_to", "upTo is a whole number from 0 to 9.");
  if (isRule(body.rule)) {
    await setRule(sql, userId, String(body.category), body.rule);
    if (body.rule === "never") await neverMind(sql, userId, String(body.category));
  }
  if (has("upTo")) {
    await sql`
      INSERT INTO buzzy_approval_rules (user_id, category, up_to) VALUES (${userId}, ${ALL_KINDS}, ${upTo})
      ON CONFLICT (user_id, category) DO UPDATE SET up_to = EXCLUDED.up_to, updated_at = now()`;
  }
  return reply(200, { ok: true, ...(await settingsOf(sql, userId)) });
}

/**
 *   GET  /api/buzzy/approvals          what waits, the last 30 answers, the standing answers, and what the numbers mean
 *   GET  /api/buzzy/approvals/next     the one question to bring up now, how many wait, and what came of something they said yes to
 *   POST /api/buzzy/approvals/came     { id }: they have seen that
 *   POST /api/buzzy/approvals/<id>     { answer }
 *   PUT  /api/buzzy/approvals/rules    { category, rule } or { upTo }
 */
export const approvalsRoute: PersonRoute = async (sql, userId, method, rest, body) => {
  if (rest === "") {
    if (method !== "GET") return wrongMethod("GET");
    const waiting = await waitingAsks(sql, userId);
    return reply(200, {
      ok: true, waiting, done: await answeredAsks(sql, userId), ...(await settingsOf(sql, userId)),
      scale: { says: RISK_WORDS.says, words: RISK_WORDS.words },
    });
  }
  if (rest === "next") {
    if (method !== "GET") return wrongMethod("GET");
    // Loaded when needed: hivePerson.ts reads this file. News that can't be read never keeps a question back.
    const came = await (await import("./hivePerson")).cameSince(sql, userId).catch((e: unknown) => { console.warn("[approvals] what came couldn't be read:", e instanceof Error ? e.message : e); return null; });
    return reply(200, { ok: true, ...(await nextAsk(sql, userId)), came });
  }
  if (rest === "came") {
    if (method !== "POST") return wrongMethod("POST");
    if (!Number.isSafeInteger(body.id) || Number(body.id) < 1) return said(400, "bad_id", "id is the number of the line.");
    await (await import("./hivePerson")).toldUpTo(sql, userId, Number(body.id));
    return reply(200, { ok: true });
  }
  if (rest === "rules") return method === "PUT" ? changeSettings(sql, userId, body) : wrongMethod("PUT");
  if (!ASK_ID.test(rest)) return notFound();
  if (method !== "POST") return wrongMethod("POST");
  const r = await answerAsk(sql, userId, rest, body.answer as "yes");
  if (r.ok) return reply(200, { ...r });
  return said(r.code === "not_found" ? 404 : r.code === "bad_answer" ? 400 : 409, r.code, r.error);
};
