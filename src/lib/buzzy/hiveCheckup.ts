/**
 * The Hive check-up, and one switch: may its scores be shared? Off until the person turns it on (docs/beezilla/HIVE-CHECKUP.md).
 *
 *   1. The account looks at itself, in code: is it safe, is AI use wasted, is anything offered or found, do swaps and trades get
 *      anywhere. No model and no network. When the person presses Check now, and once a week while the switch is on. They see all of it,
 *      and nobody else does.
 *   2. Only while the switch is on, nine answers leave, each one of a few fixed words (hive/checkup.ts), with no name, number or sentence, and one in
 *      five drawn by lot. They go to the Hive like everything else: as nobody, with a pass signed without being seen, hours or days after the pass
 *      was fetched. The Hive adds them to the week's totals and keeps nothing else. What left is shown here word for word.
 *
 * Swaps have nothing to do with the switch: they go by the mode, the share and the approvals, like everything on the Hive (advocateSwaps.ts).
 * Lockdown stops the sharing. Turning it off throws away what hadn't left yet, and it stays off.
 *
 * One account starts with it on: the site owner's own (`ownerStarts`), because the pull request that brought this says so in its first
 * lines and only the owner merges it.
 */
import { randomInt } from "node:crypto";
import type { Sql } from "@/lib/db";
import { CHANCE, HiveNo, QUESTIONS, QUESTION_IDS, type Answers, type Offer, type Question, type Token } from "@/lib/hive/public";
import type { OwnTalk, Round } from "./advocate";
import { tellWhat, workNow } from "./advocateShare";
import { isLocalRuntime } from "./cloudSync";
import { reply, said, wrongMethod, type PersonRoute } from "./door";
import { wasteSeen } from "./efficiency";
import { adminEmails } from "./feedback";
import { hiveAddress, openToken, sealToken } from "./hiveSide";
import { readMode } from "./openBoards";
import { inShort, lookOver } from "./safetyCheck";

export const EVERY_DAYS = 7;
/** What happened longer ago than this isn't about now. */
const DAYS = 28;
/** Asking for this many things shows whether there is waste. With fewer it can't be told. */
const ENOUGH_REQUESTS = 5;
const LIVELY_DAYS = 3;
/** Hours between fetching the pass and using it, drawn by lot. In a production build it can't be switched off. */
const restHours = (): number => (process.env.BZ_HIVE_BANK_AT_ONCE === "1" && process.env.NODE_ENV !== "production" ? 0 : randomInt(2, 60));

export type PartId = "security" | "efficiency" | "opportunity" | "trade";
export interface CheckedPart { id: PartId; name: string; level: "fix" | "look" | "fine"; says: string; link?: { label: string; href: string } }
export interface Checkup { at: string; parts: CheckedPart[]; answers: Answers }
interface Kept {
  on: boolean;
  /** The last look, whoever wanted it, and when the last weekly one was. Looking oneself doesn't put that off. */
  last?: Checkup;
  weekly?: string;
  /** Waiting to leave: the pass, sealed, and when. */
  waits?: { pass: string; from: string };
  /** What left last, word for word, and on which day. */
  sent?: { day: string; answers: Answers };
}

const parsed = <T>(v: unknown, or: T): T => { if (typeof v !== "string") return (v ?? or) as T; try { return JSON.parse(v) as T; } catch { return or; } };
async function kept(sql: Sql, userId: string): Promise<Kept> {
  const r = (await sql<{ checkup: unknown }>`SELECT checkup FROM buzzy_advocate WHERE user_id = ${userId} LIMIT 1`)[0];
  const k = parsed<Partial<Kept>>(r?.checkup, {});
  return { ...k, on: k.on === true };
}
/** Only while it is on: whoever turned it off a moment ago doesn't get anything written back. */
async function change(sql: Sql, userId: string, more: Partial<Kept>, drop: Array<keyof Kept> = []): Promise<boolean> {
  return (await sql`
    UPDATE buzzy_advocate SET checkup = (checkup - ${drop as string[]}::text[]) || ${JSON.stringify(more)}::jsonb
    WHERE user_id = ${userId} AND checkup->>'on' = 'true' RETURNING 1`).length > 0;
}

/** Do they share their scores? Read before every single thing that leaves. */
export async function takesPart(sql: Sql, userId: string): Promise<boolean> {
  return (await kept(sql, userId)).on && (await readMode(sql, userId)).mode !== "lockdown";
}
/** Did they talk to BeeZilla on several of the last days? Their own rows say so, and it stays with them: nobody makes a list of who is most active. */
export async function isLively(sql: Sql, userId: string): Promise<boolean> {
  const [r] = await sql<{ n: number }>`
    SELECT count(DISTINCT created_at::date) AS n FROM buzzy_chat_messages WHERE user_id = ${userId} AND role = 'user' AND created_at > now() - interval '7 days'`;
  return Number(r?.n ?? 0) >= LIVELY_DAYS;
}

// ── the look ─────────────────────────────────────────────────────────────

const isSwap = (o: Offer | undefined): boolean => !!o && "goods" in o.host && "goods" in o.caller;
const things = (n: number, one: string, more = one + "s"): string => `${n} ${n === 1 ? one : more}`;
const HIVE = { label: "Open the Hive", href: "/buzzy/hive" };

/** Everything at once. It only reads. */
export async function lookAtInstall(sql: Sql, userId: string, now = new Date()): Promise<Checkup> {
  const parts: CheckedPart[] = [];
  const found = await lookOver(sql, userId, now);
  const security: Answers["security"] = found.some((f) => f.level === "fix") ? "fix" : found.some((f) => f.level === "look") ? "look" : "fine";
  parts.push({ id: "security", name: "Security", level: security, says: inShort(found), link: { label: "Safety check", href: "/buzzy/privacy#safety" } });

  const waste = await wasteSeen(sql, userId);
  const skills = await sql<{ used: number }>`SELECT used FROM buzzy_skills WHERE user_id = ${userId} AND source = 'hive'`;
  const used = skills.filter((s) => Number(s.used) > 0).length;
  const efficiency: Answers["efficiency"] = waste.says.length ? "waste" : waste.requests >= ENOUGH_REQUESTS ? "fine" : "cant_tell";
  parts.push({
    id: "efficiency", name: "Efficiency", level: efficiency === "waste" ? "look" : "fine",
    says: [waste.says[0] ?? (efficiency === "fine" ? "BeeZilla sees no wasted AI use." : "There isn't enough work here yet to tell."),
      skills.length ? `Of ${things(skills.length, "thing")} you got on the Hive, ${used || "none"} ${used === 1 ? "is" : "are"} in use.` : ""].filter(Boolean).join(" "),
  });

  const goals = await sql<{ id: string; side: string }>`SELECT id, side FROM buzzy_advocate_goals WHERE user_id = ${userId} AND state = 'on'`;
  const talks = await sql<{ you: OwnTalk["you"]; state: OwnTalk["state"]; outcome: string; messages: unknown; talk: unknown; approval: string | null; card: unknown }>`
    SELECT t.you, t.state, t.outcome, t.messages, t.talk, t.card, a.status AS approval FROM buzzy_advocate_talks t
    LEFT JOIN buzzy_approvals a ON a.id = t.approval_id AND a.user_id = t.user_id
    WHERE t.user_id = ${userId} AND t.updated_at > now() - ${DAYS}::int * interval '1 day'`;
  const offers = goals.filter((g) => g.side === "have").length, needs = goals.length - offers;
  const wrote = talks.filter((t) => t.you === "host" && parsed<{ side?: string }>(t.card, {}).side === "have").length;
  parts.push({
    id: "opportunity", name: "Opportunity", level: offers ? "fine" : "look", link: HIVE,
    says: offers ? `You offer ${things(offers, "thing")} on the Hive. ${wrote ? `${wrote === 1 ? "Somebody" : `${wrote} others`} wrote about it in the last four weeks.` : "Nobody wrote about it yet."}`
      : "You don't offer anything on the Hive yet. Tell BeeZilla what you're good at, and it asks you before it offers it.",
  });

  let swap = 0, trade = 0;
  const ended = { own_no: 0, other_side: 0, not_as_promised: 0 };
  for (const t of talks) {
    const view = parsed<{ deal?: { offer: Offer; state: string } | null }>(t.talk, {});
    const deal = view.deal ?? null;
    const done = deal?.state === "kept";
    const far = done ? 3 : deal && deal.state !== "void" && deal.state !== "returned" ? 2 : 1;
    trade = Math.max(trade, far);
    const swaps = isSwap(deal?.offer) || parsed<Array<{ offer?: Offer }>>(t.messages, []).some((m) => isSwap(m.offer));
    if (swaps) swap = Math.max(swap, far);
    if (done || (t.state !== "closed" && t.state !== "done")) continue;
    if (t.approval === "declined") ended.own_no += 1; else if (deal) ended.not_as_promised += 1; else ended.other_side += 1;
  }
  const worst = (Object.entries(ended) as Array<[keyof typeof ended, number]>).sort((a, b) => b[1] - a[1])[0]!;
  const FAR = ["none", "proposed", "agreed", "done"] as const;
  parts.push({
    id: "trade", name: "Swaps and trades", level: trade === 0 ? "look" : "fine", link: HIVE,
    says: [["No trade in the last four weeks.", "BeeZilla talked with others, and nothing is agreed yet.", "A trade is agreed and on its way.", "A trade went all the way."][trade]!,
      ["No swap was proposed yet.", "A swap was proposed.", "A swap is agreed.", "A swap went all the way."][swap]!].join(" "),
  });

  return {
    at: now.toISOString(), parts,
    answers: {
      security, efficiency,
      bought_used: !skills.length ? "none_yet" : used ? "used" : "not_used",
      offers: offers > 1 ? "more" : offers ? "one" : "none",
      interest: !offers ? "nothing_up" : wrote ? "yes" : "no",
      needs: needs > 1 ? "more" : needs ? "one" : "none",
      swaps: FAR[swap]!, trades: trade === 1 ? "talked" : (FAR[trade] as Answers["trades"]),
      stopped_by: worst[1] ? worst[0] : "nothing",
    },
  };
}

/** What really leaves: the same questions, with one answer in five drawn by lot. */
export function byLot(answers: Answers, lot: (below: number) => number = randomInt): Answers {
  return Object.fromEntries(QUESTION_IDS.map((q) => {
    const all = QUESTIONS[q].answers;
    return [q, lot(CHANCE) === 0 ? all[lot(all.length)]! : answers[q]];
  })) as Answers;
}

// ── once a week ──────────────────────────────────────────────────────────

export async function checkupIsDue(sql: Sql, userId: string): Promise<boolean> {
  const k = await kept(sql, userId);
  if (!k.on || (await readMode(sql, userId)).mode === "lockdown") return false;
  return !k.weekly || Date.now() - Date.parse(k.weekly) >= EVERY_DAYS * 86_400_000 || (!!k.waits && Date.parse(k.waits.from) <= Date.now());
}

/** In the person's round: look, fetch a pass, and in a later round send. Never both in one. */
export async function checkupRound(r: Round): Promise<void> {
  const { sql, userId } = r;
  if (r.over || !(await checkupIsDue(sql, userId))) return;
  const k = await kept(sql, userId);
  if (k.waits && Date.parse(k.waits.from) <= Date.now()) return leave(r, k);
  const last = await lookAtInstall(sql, userId);
  if (!(await change(sql, userId, { last, weekly: last.at }))) return;
  await tellWhat(sql, userId, "checkup", "Did the Hive check-up. You can read it in Privacy and approvals, under Hive check-up.");
  r.did.push("Did the Hive check-up.");
  // A moment in which passes are used is no moment to fetch one: the two would point at each other. The next look is in a week, so it waits its turn.
  let pass: Token;
  try { pass = await r.hive.getCheckupPass(); } catch (e) {
    // One a week: there was one this week already, or the Hive can't be reached. Then only the person sees this one.
    if (e instanceof HiveNo) return;
    throw e;
  }
  await change(sql, userId, { waits: { pass: sealToken(pass), from: new Date(Date.now() + restHours() * 3_600_000).toISOString() } });
}
async function leave(r: Round, k: Kept): Promise<void> {
  const { sql, userId } = r;
  const pass = openToken(k.waits!.pass);
  if (!pass || !k.last || !(await takesPart(sql, userId))) return void (await change(sql, userId, {}, ["waits"]));
  const answers = byLot(k.last.answers);
  try { await r.hive.sendCheckup(pass, answers); } catch (e) {
    if (!(e instanceof HiveNo)) throw e;
    // No answer: tried again, with the same pass, so it counts once. Anything else is a no, and this week's stays at home.
    if (e.code === "unreachable" || e.code === "unreadable" || e.code === "lockdown" || e.code === "not_my_turn") return;
    return void (await change(sql, userId, {}, ["waits"]));
  }
  await change(sql, userId, { sent: { day: new Date().toISOString().slice(0, 10), answers } }, ["waits"]);
}

// ── the site owner's own account ─────────────────────────────────────────

/**
 * The owner of the site starts with the switch on: they merged the pull request that says so in its first lines. Nobody else does, so
 * this is as narrow as it can be. Only on the server that is the Hive itself: anywhere else it would be somebody who never read that. Only when
 * the site's private list of admins (BZ_ADMIN_EMAILS) holds exactly one address: with two, which one is the owner is a guess, and then nobody
 * starts with it on. Only once: whatever they chose since stays.
 */
export async function ownerStarts(sql: Sql, env: Record<string, string | undefined> = process.env): Promise<boolean> {
  const admins = [...adminEmails(env)];
  if (admins.length !== 1 || hiveAddress(env) || isLocalRuntime(env)) return false;
  const all = await sql<{ id: string }>`SELECT id FROM "user" WHERE lower(email) = ${admins[0]!} AND "emailVerified" LIMIT 2`;
  if (all.length !== 1) return false;
  const now = await sql`
    INSERT INTO buzzy_advocate (user_id, checkup) VALUES (${all[0]!.id}, '{"on": true}'::jsonb)
    ON CONFLICT (user_id) DO UPDATE SET checkup = '{"on": true}'::jsonb, updated_at = now() WHERE buzzy_advocate.checkup IS NULL RETURNING 1`;
  if (now.length) await tellWhat(sql, all[0]!.id, "checkup", "Sharing test scores is on for you, because you merged it on GitHub. You can turn it off in Privacy and approvals, under Hive check-up.");
  return now.length > 0;
}

// ── the page's door ──────────────────────────────────────────────────────

const WORDS: { [Q in Question]: Record<Answers[Q], string> } = {
  security: { fix: "something to fix", look: "something to look at", fine: "yes" },
  efficiency: { waste: "yes", fine: "no", cant_tell: "can't tell yet" },
  bought_used: { none_yet: "nothing came yet", not_used: "no", used: "yes" },
  offers: { none: "nothing", one: "one thing", more: "more than one thing" },
  interest: { nothing_up: "nothing is offered", no: "no", yes: "yes" },
  needs: { none: "nothing", one: "one thing", more: "more than one thing" },
  swaps: { none: "there was none", proposed: "proposed", agreed: "agreed", done: "all the way" },
  trades: { none: "there was none", talked: "talked about", agreed: "agreed", done: "all the way" },
  stopped_by: { nothing: "nothing did", own_no: "a no from this side", other_side: "the other side left", not_as_promised: "it wasn't as promised" },
};
const spoken = (a: Answers) => QUESTION_IDS.map((q) => ({ asks: QUESTIONS[q].asks, answer: (WORDS[q] as Record<string, string>)[a[q]]! }));

/** What the switch says. The page shows it before anybody turns it on. */
export const LEAVES = [
  "Once a week nine short answers leave, like “Is the set-up safe? Yes.” No name, no email, none of your words, nothing about your work.",
  "Nobody is told who sent them. One in five is picked by chance, so no answer proves anything about you.",
  "The totals can be shown in public, on GitHub too, but only when ten or more accounts share theirs.",
  "While only a few do, whoever runs the Hive could guess that an answer is yours.",
] as const;

async function view(sql: Sql, userId: string): Promise<Record<string, unknown>> {
  const k = await kept(sql, userId);
  const lockdown = (await readMode(sql, userId)).mode === "lockdown";
  return {
    ok: true, on: k.on, leaves: LEAVES, questions: QUESTION_IDS.map((q) => ({ asks: QUESTIONS[q].asks, answers: Object.values(WORDS[q]) })),
    says: !k.on ? "Off. Only you see your scores." : lockdown ? "On, but Lockdown stops it. Nothing leaves." : "On. BeeZilla checks once a week and shares the nine answers.",
    checkedAt: k.last?.at ?? null, parts: k.last?.parts ?? [],
    sent: k.sent ? { day: k.sent.day, answers: spoken(k.sent.answers) } : null,
  };
}
export async function setCheckup(sql: Sql, userId: string, on: boolean): Promise<void> {
  if (!on) {
    // What was found and what left stays for them to read; what hadn't left never does.
    await sql`UPDATE buzzy_advocate SET checkup = (checkup - 'waits') || '{"on": false}'::jsonb, updated_at = now() WHERE user_id = ${userId} AND checkup IS NOT NULL`;
    return;
  }
  await sql`
    INSERT INTO buzzy_advocate (user_id, checkup) VALUES (${userId}, '{"on": true}'::jsonb)
    ON CONFLICT (user_id) DO UPDATE SET checkup = COALESCE(buzzy_advocate.checkup, '{}'::jsonb) || '{"on": true}'::jsonb, updated_at = now()`;
}
export const checkupRoute: PersonRoute = async (sql, userId, method, _rest, body) => {
  if (method === "GET") return reply(200, await view(sql, userId));
  if (method === "PUT") {
    if (typeof body.on !== "boolean") return said(400, "bad_request", "Say on or off.");
    if ((await kept(sql, userId)).on !== body.on) {
      await setCheckup(sql, userId, body.on);
      await tellWhat(sql, userId, "checkup", body.on ? "You let BeeZilla share your test scores." : "You stopped sharing your test scores. Nothing more leaves.");
      if (body.on) await workNow(sql, userId);
    }
    return reply(200, await view(sql, userId));
  }
  if (method === "POST") {
    const last = await lookAtInstall(sql, userId);
    await sql`
      INSERT INTO buzzy_advocate (user_id, checkup) VALUES (${userId}, ${JSON.stringify({ on: false, last })}::jsonb)
      ON CONFLICT (user_id) DO UPDATE SET checkup = COALESCE(buzzy_advocate.checkup, '{"on": false}'::jsonb) || ${JSON.stringify({ last })}::jsonb, updated_at = now()`;
    return reply(200, await view(sql, userId));
  }
  return wrongMethod("GET, PUT or POST");
};
