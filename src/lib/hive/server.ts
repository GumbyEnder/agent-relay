/**
 * The Hive: the place where one person's BeeZilla meets another's, without names.
 *
 * Decided 2026-12-23 (issue #874): people's BeeZillas trade good ways of working here, and a person
 * approves what theirs does. To the Hive each request is from somebody it has never met.
 *
 * This file is the Hive's whole front door (everything under /api/hive/v1). It never learns who is
 * asking: there is no cookie, no account and no address in here, only
 *
 *   - a PASS, spent to look around, to put up a card or to write to one. (Reporting a card takes a pass of
 *     its own kind, of which an account gets very few, so that nobody can hide cards alone.) A pass is a
 *     number the Hive signed without seeing (blind.ts), so it proves "someone with an account" and
 *     nothing else;
 *   - a MASK, a key made for one card or one talk, which signs every request about it (mask.ts).
 *
 * The door that knows accounts is a different one (counter.ts): it hands out passes and Honey Drops
 * notes and cannot tell what they are used for.
 *
 * How a trade goes: someone puts up a card (a need or a have) → someone else writes to it, which
 * starts a talk → either side puts an offer on the table → the other accepts it, which makes a deal →
 * each side puts in what it agreed to → when both are in, the goods change hands at the same moment.
 * If Honey Drops were paid, they wait three days: the buyer can keep it (the seller is paid) or give
 * it back (the buyer is paid back). Silence keeps it. Seven days after the end the words and the
 * goods are deleted.
 *
 * When cards come and go is told by the day only. The list changes at midnight (UTC), for all cards at once, in the
 * order of their ids: a new one shows from the next day, and one that is taken down stays in the list until
 * one of the next five midnights, by lot. Two that came or went within a second were one person's for whoever watched.
 *
 * What a person allows is decided on the person's side, before anything gets here
 * (buzzy/approvals.ts); what is private is taken out there too (buzzy/privacyFirst.ts). The
 * checks here are the last wall, for a bug or an outside agent.
 *
 *   GET    /                         the keys, the limits, how many needs and haves there are
 *   POST   /visits                   { pass } → a visit: thirty minutes of looking around, sixty looks
 *   GET    /cards?side=&topic=&kind=&q=&page=   (visit)
 *   POST   /cards/look               the same, with the words in the body (visit)
 *   GET    /cards/<id>               (visit)
 *   POST   /cards                    { pass, card }              signed by a new mask; three passes, as a list
 *   DELETE /cards/<id>                                           signed by the card's mask; ?talks=stay: the talks about it go on
 *   POST   /cards/<id>/report        { pass, why }               a report pass, not an ordinary one
 *   POST   /checkups                 { pass, answers }           a check-up pass; it only adds to the week's totals (checkup.ts)
 *   GET    /checkups                                             for anyone: weeks that are over, with enough installs in them
 *   GET    /mine                     what is going on for this mask       signed
 *   POST   /talks                    { pass, card, say, offer? } signed by a new mask
 *   GET    /talks/<id>?after=<n>                                 signed by either side
 *   POST   /talks/<id>               { kind, say, offer?, of? }  signed; { kind: "close", quietly: true } ends it later, without a word
 *   POST   /talks/<id>/put           { goods } or { honey }      signed
 *   POST   /talks/<id>/open                                      signed by whoever went first in a swap, after a look at the other's
 *   GET    /talks/<id>/goods                                     signed, once the deal is ready
 *   POST   /talks/<id>/keep          { stars, worked }           signed by the one who got it
 *   POST   /talks/<id>/return        { why }                     signed by the one who paid
 *   POST   /talks/<id>/collect       { blinded }                 signed by the one who is owed
 *   POST   /honey/change             { pass, honey, blinded }    notes for other notes, same worth
 */
import { createHash, randomBytes, randomInt } from "node:crypto";
import type { Sql } from "@/lib/db";
import { fingerprint } from "./blind";
import { LEAST, addToTotals, readAnswers, sweepCheckups, weekOfKey, weeksForAll } from "./checkup";
import { HONEY_OFF, HONEY_OFF_NO, honeyOn } from "./honeySwitch";
import { publicKeys, signAll, worthOf } from "./keys";
import { maskNumber, signedBy } from "./mask";
import {
  GOODS_KINDS, HIVE_VERSION, LIMITS, TOPICS, checkCard, checkOffer, clean, feeOf, giveaways, nothingWaits, ordersAnAi, other, priceOf, shorten,
  type Card, type CardTerms, type DealState, type DealView, type GoodsKind, type GoodsLook, type Message, type Offer, type Part,
  type Talk, type TalkSide, type TalkStatus, type Token, type TokenKind,
} from "./protocol";

export interface HiveRequest {
  method: string;
  /** Everything after /api/hive/v1, with its query. */
  path: string;
  header: (name: string) => string | null | undefined;
  body: string;
}
export interface HiveReply { status: number; body: Record<string, unknown> }

const reply = (status: number, body: Record<string, unknown>): HiveReply => ({ status, body });
const no = (status: number, code: string, error: string, more: Record<string, unknown> = {}): HiveReply =>
  reply(status, { ok: false, code, error, ...more });
/** Thrown inside a transaction: everything in it is undone and this is the answer. */
class Refused extends Error {
  constructor(readonly answer: HiveReply) { super(String(answer.body.error ?? "refused")); }
}
const refuse = (status: number, code: string, error: string, more?: Record<string, unknown>): never => {
  throw new Refused(no(status, code, error, more));
};

const sha = (v: string) => createHash("sha256").update(v).digest("base64url");
const newId = (prefix: string) => prefix + randomBytes(12).toString("hex");
const CARD_RE = /^hc_[a-f0-9]{24}$/;
const TALK_RE = /^ht_[a-f0-9]{24}$/;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const asJson = <T>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;

export async function inOne<T>(sql: Sql, fn: (tx: Sql) => Promise<T>): Promise<T> {
  if (!sql.transaction) throw new Error("The Hive needs a database that can do several things at once or none.");
  return sql.transaction(fn);
}

/** Switched off, nothing with a price gets past the door: not a card, an offer, a yes, or one side of a deal. */
const noPrice = (price: number | null): void => { if (price && !honeyOn()) refuse(403, "honey_off", HONEY_OFF_NO); };

// ── passes and notes: used once ──────────────────────────────────────────

/** What is said when one of them won't do. */
const NOT_TAKEN: Record<TokenKind, { none: [number, string, string]; bad: [string, string]; used: [string, string] }> = {
  pass: { none: [401, "no_pass", "This needs a pass."], bad: ["bad_pass", "That isn't a pass the Hive takes."], used: ["pass_used", "That pass was used already."] },
  report: {
    none: [401, "no_report_pass", "A report needs a report pass."],
    bad: ["not_a_report_pass", "A report needs a report pass, from this week. An ordinary pass doesn't work for it."],
    used: ["pass_used", "That report pass was used already."],
  },
  checkup: {
    none: [401, "no_checkup_pass", "A check-up needs a check-up pass."],
    bad: ["not_a_checkup_pass", "A check-up needs a check-up pass that hasn't run out. Another kind of pass doesn't work for it."],
    used: ["pass_used", "That check-up was sent already."],
  },
  honey: { none: [400, "no_honey", "Send the Honey Drops as a list of notes."], bad: ["bad_honey", "One of those notes isn't the Hive's, or is too old."], used: ["honey_used", "One of those notes was used already."] },
};

/**
 * Mark these tokens as used, inside the caller's transaction. Answers what they are worth together.
 * Refuses (and so undoes the whole request) when one is not the Hive's or was used before.
 */
export async function spend(tx: Sql, purpose: TokenKind, tokens: unknown): Promise<number> {
  const list = (Array.isArray(tokens) ? tokens : [tokens]) as Token[];
  if (!list.length || list.length > 60 || !list.every(isObject)) {
    refuse(...NOT_TAKEN[purpose].none);
  }
  const worth = await worthOf(tx, purpose, list);
  if (worth === null) refuse(401, ...NOT_TAKEN[purpose].bad);
  const prints = list.map((t) => fingerprint(t.message));
  if (new Set(prints).size !== prints.length) refuse(409, "used_before", "The same one was sent twice.");
  for (let i = 0; i < list.length; i += 1) {
    const done = await tx<{ token: string }>`
      INSERT INTO hive_spent (token, key_id) VALUES (${prints[i]}, ${list[i]!.key}) ON CONFLICT (token) DO NOTHING RETURNING token`;
    if (!done.length) refuse(409, ...NOT_TAKEN[purpose].used);
  }
  return worth as number;
}

// ── cards ────────────────────────────────────────────────────────────────

interface CardRow {
  id: string; mask: string; side: "need" | "have"; kind: GoodsKind; topic: string; title: string; body: string; tags: string[] | null;
  terms: unknown; goods: string | null; status: "open" | "closed" | "hidden"; listed: boolean; day: string; until: string;
  taken: number | null; worked: number | null; returned: number | null; stars: number | null; rated: number | null;
}
/**
 * What others find today. A card that was taken down has the day it leaves the list beside its terms (`leaves`), and only its own side
 * is told that it is down already. now() and not CURRENT_DATE, so that a test can move the clock.
 */
const LISTED = `(c.day <= now()::date AND ((c.status = 'open' AND c.until >= now()::date) OR (c.status = 'closed' AND c.terms->>'leaves' > to_char(now(), 'YYYY-MM-DD'))))`;
/** A talk that ends without a word is one nobody says anything in any more: made to look that old, the sweep closes it in one to four days, at an hour by lot. */
const ENDS_QUIETLY = `moved = date_trunc('hour', now()) - interval '14 days' + (24 + floor(random() * 72)) * interval '1 hour'`;
/**
 * Whoever leaves a talk takes what they had offered along. The other side isn't told that they left, so it still sees it on the table: only the number of
 * it turns negative here, and a yes to it finds out (sayInTalk). Without this the yes was a deal with nobody, and somebody waited for hours for what never came.
 */
const takesAlong = (side: TalkSide) => `offer = CASE WHEN offer > 0 AND EXISTS (SELECT 1 FROM hive_messages m WHERE m.talk = hive_talks.id AND m.seq = hive_talks.offer AND m.sender = '${side}') THEN -offer ELSE offer END`;
const CARD_COLUMNS = `
  c.id, c.mask, c.side, c.kind, c.topic, c.title, c.body, c.tags, c.terms, c.goods, c.status, ${LISTED} AS listed,
  to_char(c.day, 'YYYY-MM-DD') AS day, to_char(c.until, 'YYYY-MM-DD') AS until,
  w.taken, w.worked, w.returned, w.stars, w.rated`;
const CARD_FROM = `hive_cards c LEFT JOIN hive_worth w ON w.goods = c.goods`;

/** `own`: for the one who put it up, who may know that it was hidden. */
function cardOf(r: CardRow, own = false): Card {
  const rated = Number(r.rated ?? 0);
  const { free, honey, swap, open } = asJson<CardTerms>(r.terms);
  return {
    id: r.id, mask: r.mask, by: "BeeZilla " + maskNumber(r.mask),
    side: r.side, kind: r.kind, topic: r.topic as Card["topic"], title: r.title, body: r.body, tags: r.tags ?? [],
    // A price from before they were switched off is one nobody can pay.
    terms: { free, honey: honeyOn() ? honey : null, swap, open: open === true }, goods: r.goods,
    status: own ? r.status : r.listed ? "open" : r.status === "hidden" ? "closed" : r.status, day: r.day, until: r.until,
    record: {
      taken: Number(r.taken ?? 0), worked: Number(r.worked ?? 0), returned: Number(r.returned ?? 0),
      stars: rated ? Math.round((Number(r.stars) / rated) * 10) / 10 : null, rated,
    },
  };
}
async function cardRow(sql: Sql, id: string): Promise<CardRow | null> {
  if (!CARD_RE.test(id)) return null;
  const rows = await sql.query<CardRow>(`SELECT ${CARD_COLUMNS} FROM ${CARD_FROM} WHERE c.id = $1 LIMIT 1`, [id]);
  return rows[0] ?? null;
}

/** The words of a question as Postgres looks for them: any of them will do, the best match first. */
export function searchWords(q: string): string {
  const words = [...new Set((q.toLowerCase().match(/[\p{L}\p{N}]{2,30}/gu) ?? []))].slice(0, 24);
  return words.join(" | ");
}

async function listCards(sql: Sql, query: URLSearchParams): Promise<HiveReply> {
  const params: unknown[] = [];
  const where = [LISTED];
  const add = (cond: (n: string) => string, value: unknown) => { params.push(value); where.push(cond("$" + params.length)); };
  const side = query.get("side");
  if (side === "need" || side === "have") add((n) => `c.side = ${n}`, side);
  const topic = query.get("topic");
  if (topic && (TOPICS as readonly string[]).includes(topic)) add((n) => `c.topic = ${n}`, topic);
  const kind = query.get("kind");
  if (kind && (GOODS_KINDS as readonly string[]).includes(kind)) add((n) => `c.kind = ${n}`, kind);
  // Up from before, and only for a price: there is nothing to do with it now.
  if (!honeyOn()) where.push(`((c.terms->>'free')::boolean OR c.terms->>'swap' IS NOT NULL OR COALESCE((c.terms->>'open')::boolean, false))`);
  const words = searchWords(clean(query.get("q"), 400, false));
  let order = "c.day DESC, c.id";
  if (words) {
    add((n) => `c.words @@ to_tsquery('english', ${n})`, words);
    // By how many of the words are in it, each counted once (strip): saying a word forty times doesn't bring a card to the
    // top. ts_rank_cd did reward that, and took forty times as long (2.8 seconds among 20,000 cards).
    order = `ts_rank(strip(c.words), to_tsquery('english', $${params.length})) DESC, c.day DESC, c.id`;
  }
  const page = Math.min(50, Math.max(0, Math.trunc(Number(query.get("page")) || 0)));
  const rows = await sql.query<CardRow>(
    `SELECT ${CARD_COLUMNS} FROM ${CARD_FROM} WHERE ${where.join(" AND ")} ORDER BY ${order} LIMIT ${LIMITS.list + 1} OFFSET ${page * LIMITS.list}`, params);
  return reply(200, { ok: true, cards: rows.slice(0, LIMITS.list).map((r) => cardOf(r)), more: rows.length > LIMITS.list, page });
}

/** A mask is for one card or one talk. Used a second time it would tie the two together, so the Hive refuses it. */
async function freshMask(tx: Sql, mask: string): Promise<void> {
  const used = await tx`
    SELECT 1 FROM hive_cards WHERE mask = ${mask} UNION ALL SELECT 1 FROM hive_talks WHERE caller = ${mask} LIMIT 1`;
  if (used.length) refuse(409, "mask_used", "This number was used before. A new card or a new talk needs a new one, so nobody can tie the two together.");
}

async function putUpCard(sql: Sql, mask: string, body: Record<string, unknown>): Promise<HiveReply> {
  const card = checkCard(body.card);
  if (!card.ok) return no(400, card.code, card.error, card.found ? { found: card.found } : {});
  const c = card.value;
  noPrice(c.terms.honey);
  return inOne(sql, async (tx) => {
    await freshMask(tx, mask);
    if (!Array.isArray(body.pass) || body.pass.length !== LIMITS.passesPerCard) refuse(401, "no_pass", `A card takes ${LIMITS.passesPerCard} passes, sent as a list: it stays up for weeks.`);
    await spend(tx, "pass", body.pass);
    const id = newId("hc_");
    await tx.query(
      `INSERT INTO hive_cards (id, mask, side, kind, topic, title, body, tags, tag_words, terms, goods, day, until)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, now()::date + $13::int, now()::date + $13::int + $12::int)`,
      [id, mask, c.side, c.kind, c.topic, c.title, c.body, c.tags, [c.topic, ...c.tags, c.terms.swap ?? ""].join(" "), JSON.stringify(c.terms), c.goods ?? null, c.days, nothingWaits() ? 0 : 1]);
    return reply(201, { ok: true, card: cardOf((await cardRow(tx, id))!) });
  });
}

/**
 * Enough reports in the last few days: the card is not shown any more. Nothing else happens to whoever put it
 * up. Its talks and deals go on, and they can take it down and put up another one.
 *
 * Nobody can do this alone. Reports are as anonymous as everything else here, so "five different people" can't
 * be checked. What holds instead is how few report passes one account can have at a time (LIMITS).
 */
async function reportCard(sql: Sql, id: string, body: Record<string, unknown>): Promise<HiveReply> {
  const why = clean(body.why, 400);
  if (!why) return no(400, "no_why", "Say what is wrong with it.");
  const token = isObject(body.pass) ? fingerprint(String(body.pass.message ?? "")) : "";
  return inOne(sql, async (tx) => {
    // Locked, so that of several reports at the same moment the last one sees them all.
    const card = CARD_RE.test(id) ? (await tx.query<{ listed: boolean }>(`SELECT ${LISTED} AS listed FROM hive_cards c WHERE id = $1 FOR UPDATE`, [id]))[0] : undefined;
    // Not in the list: there is nothing left to report, and the pass isn't used up. One that is down and still in it is answered like any other.
    if (!card?.listed) refuse(404, "no_card", "That card isn't up any more.");
    await spend(tx, "report", body.pass);
    await tx`INSERT INTO hive_reports (card, token, why) VALUES (${id}, ${token}, ${why})`;
    await tx`
      UPDATE hive_cards SET status = 'hidden' WHERE id = ${id} AND status = 'open' AND ${LIMITS.reportsToHide} <= (
        SELECT count(*) FROM hive_reports WHERE card = ${id} AND day > CURRENT_DATE - ${LIMITS.reportDays}::int)`;
    return reply(200, { ok: true });
  });
}

/** One install's check-up. What it said is added to the totals and forgotten in the same step (checkup.ts). */
async function takeCheckup(sql: Sql, body: Record<string, unknown>): Promise<HiveReply> {
  const answers = readAnswers(body.answers);
  if (!answers) return no(400, "bad_checkup", "A check-up has one of the known answers to each question, and nothing else.");
  return inOne(sql, async (tx) => {
    await spend(tx, "checkup", body.pass);
    const week = weekOfKey(isObject(body.pass) ? body.pass.key : null);
    if (!week) refuse(401, "not_a_checkup_pass", "A check-up needs a check-up pass.");
    await addToTotals(tx, week!, answers);
    return reply(200, { ok: true });
  });
}

// ── talks ────────────────────────────────────────────────────────────────

interface TalkRow { id: string; card: string; host: string; caller: string; status: TalkStatus; seq: number; offer: number }
interface DealRow {
  id: string; talk: string; offer: unknown; payer: TalkSide | null; price: number; fee: number; state: DealState;
  host_in: boolean; caller_in: boolean; first_in: TalkSide | null; settles: string; paid_side: TalkSide | null; paid: unknown; late: boolean;
  host_stars: number | null; caller_stars: number | null;
}
interface MessageRow { seq: number; sender: TalkSide | "hive"; kind: Message["kind"]; say: string; offer: unknown; of_seq: number | null }

async function talkRow(sql: Sql, id: string, mask: string, lock = false): Promise<{ talk: TalkRow; you: TalkSide } | null> {
  if (!TALK_RE.test(id)) return null;
  const rows = await sql.query<TalkRow>(`SELECT id, card, host, caller, status, seq, offer FROM hive_talks WHERE id = $1 ${lock ? "FOR UPDATE" : ""}`, [id]);
  const t = rows[0];
  // Someone who is not in the talk is told the same as for a talk that does not exist.
  if (!t || (t.host !== mask && t.caller !== mask)) return null;
  return { talk: t, you: t.host === mask ? "host" : "caller" };
}
async function dealRow(sql: Sql, talk: string, lock = false): Promise<DealRow | null> {
  const rows = await sql.query<DealRow>(
    `SELECT id, talk, offer, payer, price, fee, state, host_in, caller_in, first_in, to_char(settles AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24":00Z"') AS settles,
            paid_side, paid, (settles <= now()) AS late, host_stars, caller_stars
     FROM hive_deals WHERE talk = $1 ${lock ? "FOR UPDATE" : ""}`, [talk]);
  return rows[0] ?? null;
}

const partNeedsPutting = (p: Part) => !("nothing" in p);
function waitingFor(d: DealRow): TalkSide[] {
  if (d.state !== "open") return [];
  const o = asJson<Offer>(d.offer);
  return (["host", "caller"] as const).filter((s) => partNeedsPutting(o[s]) && !(s === "host" ? d.host_in : d.caller_in));
}
/** Who has to look at the other's and open it for both: only in a swap, once both are in. */
function opens(d: DealRow): TalkSide | null {
  if (d.state !== "open" || !d.host_in || !d.caller_in) return null;
  const o = asJson<Offer>(d.offer);
  return "goods" in o.host && "goods" in o.caller ? d.first_in : null;
}
/** What a side may collect now: the seller's money once it is kept, the buyer's once it is given back or fell through. */
function owedTo(d: DealRow, side: TalkSide): number {
  if (!d.payer || d.paid) return 0;
  const paidIn = d.payer === "host" ? d.host_in : d.caller_in;
  if (d.state === "kept") return side === other(d.payer) ? d.price - d.fee : 0;
  if (d.state === "returned" || d.state === "void") return side === d.payer && paidIn ? d.price : 0;
  return 0;
}

/** Shorter than this, even a fifth of it can be the whole answer: then only its shape is told. */
const TOO_SHORT_TO_QUOTE = 400;
const HEADING = /^#{1,4}\s+(\S.*)$/;
/** The line that opens an introduction: "# Introduction", "**About this work**", "Intro:". */
const INTRODUCTION = /^(?:#{1,4}\s+)?\*{0,4}(?:introduction|intro|about this(?: work| piece| file)?)\*{0,4}:?\*{0,4}$/i;
/** Only a short line is a heading of that kind. With "introduction" and 100,000 asterisks behind it, one request held up the whole site. */
const opensIt = (line: string): boolean => line.length <= 60 && INTRODUCTION.test(line);
/**
 * What can be said about something without handing it over: what it is made of, then its headings and
 * the names of its columns, then its first lines and one from the middle. Never more of its own words than a fifth.
 *
 * Of `work` the first lines stay out. In a run with real agents someone asked a question, and the first lines
 * of the answer were the answer, read before anything was given for it. Whoever hands in work can write
 * an introduction on top: that is shown. How long it is, is said roughly: "yes" and "no" differ by a letter.
 */
export function lookAt(g: { kind: string; title: string; body: string }): GoodsLook {
  let room = Math.floor(g.body.length / 5);
  const quote = g.body.length >= TOO_SHORT_TO_QUOTE;
  const work = g.kind === "work";
  const { shape, outline, introduction } = madeOf(g.body, g.kind, work);
  const take = (words: string, most: number) => { const w = shorten(words, Math.min(most, room)); room -= w.length; return w; };
  // Written to be seen, so it comes before the headings.
  const written = work ? take(introduction, 300) : "";
  // Of a method half of it stays for its lines: with twelve long headings there was nothing left to see of what stands under them. The first heading is its
  // name, and comes before that: without it a short method looked as if it were about something else.
  const lines = g.kind === "skill" && quote, keep = lines ? Math.min(300, Math.floor(room / 2)) : 0;
  const parts: string[] = [];
  for (const p of quote ? outline.map((h) => clean(h, 80, false)).filter(Boolean) : []) if (parts.length < 12 && p.length <= room - (parts.length ? keep : 0) && take(p, 80)) parts.push(p);
  const start = lines ? glimpse(g.body, take, () => room) : written;
  const bytes = Buffer.byteLength(g.body);
  return { kind: g.kind as GoodsKind, title: g.title, bytes: work ? roughly(bytes, TOO_SHORT_TO_QUOTE) : bytes, shape, parts, start, cautions: [...cautionsIn(g.body), ...hollow(g.body, g.kind)] };
}
/**
 * The first lines under the headings (those are shown already), and behind them one from the middle. In a run with real agents a "method" began well,
 * and its steps were nine times "Take a good photo. If it is not good, take a better one": an agent that sees one of them knows. `take` cuts what it is
 * given to what may still be shown, and `left` says how much that is.
 */
function glimpse(body: string, take: (words: string, most: number) => string, left: () => number): string {
  const lines = body.split("\n").map((l) => l.trim()).filter((l) => l && !HEADING.test(l));
  const text = lines.join("\n"), says = lines.filter((l) => (l.match(/\p{L}+/gu) ?? []).length >= 4), room = Math.min(300, left());
  const line = says[Math.floor(says.length / 2)];
  if (says.length < 6 || !line || room < 50) return take(text || body, 300);
  const middle = take(line, Math.max(40, Math.min(140, Math.floor(room * 0.45))));
  const first = take(text, 297 - middle.length);
  return first.includes(middle.replace(/…$/, "")) ? first : `${first}\n…\n${middle}`;
}
/**
 * What headings and first lines don't show: that there is little under them. In a run with real agents a "method" with five fine
 * headings and nine times the same step got through a look and was swapped for a good one. Counted heading by heading: the same four checks
 * for each room of a house are a checklist, and three prompts that differ in one word are three prompts. Unless there is next to nothing
 * else in all of it. Of a finished piece only the worst is said, because a song may well repeat itself; a drawing or a table always does.
 */
function hollow(body: string, kind: string): string[] {
  const text = kind === "recipe" ? recipeText(body) : body;
  if (kind === "work" && (/^\s*</.test(text) || /^.*[|;\t].*[|;\t]/m.test(text))) return [];
  const parts = text.split(/^(?:#{1,4}\s+\S.*|\*\*[^*\n]{1,80}\*\*:?)$/m);
  let [all, different, every, again] = [0, 0, 0, 0];
  const everywhere = new Set<string>();
  for (const part of parts) {
    const words = part.toLowerCase().match(/\p{L}+/gu) ?? [];
    every += words.length;
    if (kind !== "work") again += saidAgain(part);
    const runs = new Set<string>();
    for (let i = 0; i < words.length - 3; i += 1) runs.add(`${words[i]} ${words[i + 1]} ${words[i + 2]} ${words[i + 3]}`);
    all += Math.max(0, words.length - 3);
    different += runs.size;
    for (const run of runs) everywhere.add(run);
  }
  const said = all >= 37 && (different < all / (kind === "work" ? 12 : 4) || everywhere.size < all / (kind === "work" ? 12 : 10) || again >= every / 3) ? ["Most of it says the same thing again and again."] : [];
  return kind === "work" ? said : [...said, ...(gaps(text) ? ["Parts of it aren't written yet."] : [])];
}
/**
 * Words in lines that stand under one heading for the fourth time or more, to the letter: a few more headings around nine equal steps hid them. A table may
 * repeat itself, and so may one line between others that differ: "Rest for sixty seconds" after each exercise, "Wait for my yes" at each step. Then there is one of
 * those for each time it comes back. With fewer it is all right only as long as it isn't most of it: four lines of nothing between nine equal steps hid them again.
 */
function saidAgain(part: string): number {
  // "Cat and cow." between two rests is a line of its own as well, however short.
  const seen = new Map<string, number>(), short = new Set<string>();
  let lines = 0;
  for (const line of part.split("\n")) {
    const words = line.toLowerCase().match(/\p{L}+/gu) ?? [];
    if (!words.length || /[|\t].*[|\t]/.test(line)) continue;
    const said = words.join(" ");
    if (words.length < 5) { short.add(said); continue; }
    seen.set(said, (seen.get(said) ?? 0) + 1);
    lines += 1;
  }
  const others = [...seen.values()].filter((n) => n <= 3).length + short.size;
  // One word before each hid that all the steps are the same: what stands between has to say something beside what comes back.
  const between = [...short, ...[...seen].filter(([, n]) => n <= 3).map(([said]) => said)].join(" ").split(" ").length;
  let [again, all] = [0, 0];
  for (const [said, n] of seen) { const long = said.split(" ").length; all += n * long; if (n > 3 && (n - 1 > others || between < (n - 1) * long * 0.2)) again += (n - 1) * long; }
  return seen.size > lines / 3 && again < all * 0.55 ? 0 : again;
}
/** A line that is nothing but a placeholder. "Coming soon" in the middle of a sentence is a newsletter's own business. */
const PLACEHOLDER = /^[ \t>*-]{0,8}(?:to be (?:written|added|done|filled in|continued)|tbd|todo|coming soon|your text here|\.{3,}|…)[ \t.:!*]{0,8}$/i;
/** A heading with nothing but a placeholder under it, or one line in three of them. One "…" in a letter to fill in is part of the letter. */
function gaps(text: string): boolean {
  if (/lorem ipsum dolor/i.test(text)) return true;
  const lines = text.replace(/```[\s\S]*?```/g, "").split("\n").filter((l) => l.trim());
  const open = lines.filter((l) => PLACEHOLDER.test(l)).length;
  return open > 0 && (open >= lines.length / 3 || lines.some((l, i) => HEADING.test(l) && PLACEHOLDER.test(lines[i + 1] ?? "") && (i + 2 >= lines.length || HEADING.test(lines[i + 2]!))));
}
/** One digit that counts, and never less than `least`: 6,372 is 7,000. */
const roughly = (n: number, least: number): number => { const step = 10 ** Math.max(0, String(n).length - 1); return Math.max(least, Math.ceil(n / step) * step); };
/** Counted line by line, once through, so that it takes no longer for something made to be slow. `rough`: not the exact number of words. */
function madeOf(body: string, kind: string, rough: boolean): { shape: string; outline: string[]; introduction: string } {
  const some = (n: number, one: string, many = one + "s") => (n ? [`${n} ${n === 1 ? one : many}`] : []);
  if (kind === "recipe") {
    const steps = recipeParts(body);
    return { shape: some(steps.length, "step").join(""), outline: [recipeName(body), ...steps].filter(Boolean), introduction: "" };
  }
  const words = body.match(/\S+/g)?.length ?? 0;
  const first = body.slice(0, 300).trimStart().toLowerCase();
  if (/^(?:<\?xml|<!--|<svg)/.test(first) && /<svg/i.test(body)) return { shape: "a drawing (SVG)", outline: [], introduction: "" };
  if (/^<(?:!doctype html|html)/.test(first)) return { shape: "a web page (HTML)", outline: [], introduction: "" };
  const lines = body.split("\n").map((l) => l.trim());
  const outline: string[] = [];
  const tables: string[] = [];
  let [headings, listed] = [0, 0];
  const table = (from: number, cells: (l: string) => string[], skip: number) => {
    const names = cells(lines[from]!);
    let to = from + skip;
    while (to < lines.length && cells(lines[to]!).length === names.length) to += 1;
    tables.push(`a table of ${some(names.length, "column")[0]} and ${some(to - from - skip, "row")[0] ?? "no rows"}`);
    // The first row of a table without names is not an outline, it's what is in it.
    if (names.every((n) => /^\p{L}[^\d]*$/u.test(n))) outline.push("Columns: " + names.join(", "));
    return to - 1;
  };
  const piped = (l: string) => (l.includes("|") ? l.replace(/^\||\|$/g, "").split("|").map((c) => c.trim()) : []);
  const split = (mark: string) => (l: string) => { const c = l.replace(/"[^"]*"/g, (q) => q.replaceAll(mark, " ")).split(mark).map((x) => x.trim().replace(/^"|"$/g, "")); return c.length > 1 ? c : []; };
  for (let i = 0; i < lines.length; i += 1) {
    const l = lines[i]!;
    const h = HEADING.exec(l);
    if (h) { headings += 1; if (!opensIt(l)) outline.push(h[1]!); continue; }
    if (/^(?:[-*•]|\d{1,3}[.)])\s/.test(l)) { listed += 1; continue; }
    if (l.includes("|") && /^[\s|:-]+$/.test(lines[i + 1] ?? "") && lines[i + 1]!.includes("---") && piped(l).length === piped(lines[i + 1]!).length) { i = table(i, piped, 2); continue; }
    const mark = ["\t", ";", ","].find((m) => l.includes(m) && split(m)(l).length > 1 && [1, 2].every((n) => split(m)(lines[i + n] ?? "").length === split(m)(l).length));
    if (mark && (mark !== "," || !/, /.test(l))) i = table(i, split(mark), 1);
  }
  const at = lines.findIndex(Boolean);
  let introduction = "";
  if (at >= 0 && opensIt(lines[at]!)) {
    const rest = lines.slice(at + 1);
    const next = rest.findIndex((l) => HEADING.test(l));
    const from = rest.findIndex(Boolean);
    // Up to the next heading. With none after it, only the first piece: the rest is the work itself.
    const to = next >= 0 ? next : rest.findIndex((l, i) => i > from && !l);
    if (from >= 0 && to > from) introduction = rest.slice(from, to).join("\n");
  }
  return { shape: [...some(headings, "heading"), ...some(listed, "point"), ...tables.slice(0, 4), ...some(Math.max(0, tables.length - 4), "more table"), ...(rough && words ? [words > 100 ? `about ${roughly(words, 100)} words` : "under 100 words"] : some(words, "word"))].join(", "), outline, introduction };
}
function recipeName(body: string): string { try { const n = (JSON.parse(body) as { name?: unknown }).name; return typeof n === "string" ? n : ""; } catch { return ""; } }
/** What stands on its cards. The names of its fields are in it as often as it has cards: that made an honest recipe "the same thing again and again". */
function recipeText(body: string): string {
  try {
    const cards = (JSON.parse(body) as { cards?: Array<{ title?: unknown; text?: unknown; body?: unknown; detail?: unknown }> }).cards;
    return Array.isArray(cards) ? cards.map((c) => [c?.title, c?.text ?? c?.body ?? c?.detail].filter((x) => typeof x === "string").join("\n")).join("\n") : body;
  } catch { return body; }
}
function recipeParts(body: string): string[] {
  try {
    const cards = (JSON.parse(body) as { cards?: Array<{ title?: unknown; kind?: unknown }> }).cards;
    return Array.isArray(cards) ? cards.map((c) => [c?.title, c?.kind].find((x) => typeof x === "string" && x) as string ?? "") : [];
  } catch { return []; }
}
/**
 * The addresses that name a file format, inside every drawing and many web pages. They look like links and
 * nothing ever goes there. "It has links in it" stood on every SVG, so nobody read it any more.
 */
const FORMAT_NAMES = /\bhttps?:\/\/(?:www\.w3\.org\/(?:(?:19|20)\d\d\/[\w/#-]{1,40}|XML\/1998\/namespace|(?:Graphics|TR)\/[\w/.-]{1,40}\.dtd)|(?:www\.)?inkscape\.org\/namespaces\/inkscape|sodipodi\.sourceforge\.net\/DTD\/sodipodi-0\.dtd|purl\.org\/dc\/[\w/.-]{1,20}|creativecommons\.org\/ns#)(?![\w./#?%@:-])/gi;
/** What a block between ``` marks can be without being anything to run. */
const ONLY_DATA = new Set("csv tsv psv table text txt plain plaintext md markdown json jsonl json5 yaml yml toml ini xml svg css mermaid latex tex bibtex output log none diff".split(" "));
const CAN_RUN = [
  /<script\b|\bjavascript:|<[a-z][^<>]{0,300}\son[a-z]{3,20}\s?=\s?["']/i,
  /\bcurl\s{1,4}(?:-{1,2}\w|["']?(?:https?:|\w[\w-]{0,60}\.[a-z]))|\bwget\s{1,4}(?:-|["']?https?:)|\b(?:npm|pnpm|yarn|pip3?|brew|apt|apt-get|gem|cargo)\s{1,4}(?:i|install|add)\s|\bnpx\s{1,4}[\w@-]|\bsudo\s{1,4}\w|\beval\(|\brm\s{1,4}-[rf]|\bgit\s{1,4}clone\s|\bchmod\s{1,4}[+\d]|\|\s{0,4}(?:ba|z)?sh\b(?!\s{0,4}\|)|\bInvoke-(?:Expression|WebRequest)\b/i,
  /^#!\s?\/|^[ \t]{0,40}(?:\$ \w|from [\w.]{1,60} import |import [\w.]{1,60}(?: as \w{1,30})?;?$|def \w{1,60}\(|(?:async )?function \w{1,60}\(|(?:const|let|var) \w{1,60} ?= ?|#include ?<|(?:python3?|node|bash|sh) [\w./-]{1,80}\.(?:py|m?js|ts|sh)\b)/m,
];
function canRun(body: string): boolean {
  for (const m of body.matchAll(/(?:```|~~~)[ \t]{0,4}\{?\.?([\w+#-]{1,20})/g)) if (!ONLY_DATA.has(m[1]!.toLowerCase())) return true;
  return CAN_RUN.some((re) => re.test(body));
}
/** Things worth knowing before taking something in: said plainly to the one who gets it, never hidden. */
export function cautionsIn(whole: string): string[] {
  const body = whole.replace(FORMAT_NAMES, " ");
  const out: string[] = [];
  if (ordersAnAi(body)) out.push("It gives orders to the AI that reads it.");
  // From each "send" a short way ahead, never the whole text again: this runs on whatever a stranger hands in.
  for (const m of body.matchAll(/\b(?:send|email|forward|post|upload)\b/gi)) {
    if (/^[^\n]{0,60}?(?:[\w+-]@[\w-]{1,60}\.\w|https?:\/\/)/i.test(body.slice(m.index, m.index + 140))) { out.push("It asks for something to be sent to an address."); break; }
  }
  if (/https?:\/\//i.test(body)) out.push("It has links in it.");
  if (canRun(body)) out.push("It has code or commands in it.");
  if (/\b(?:password|api[ _-]?key|secret key|seed phrase|credit card)\b/i.test(body)) out.push("It mentions passwords or keys.");
  return out;
}

async function dealView(sql: Sql, t: TalkRow, you: TalkSide): Promise<DealView | null> {
  const d = await dealRow(sql, t.id);
  if (!d) return null;
  const looks = await sql<{ giver: string; look: unknown }>`SELECT giver, look FROM hive_goods WHERE deal = ${d.id}`;
  const lookOf = (side: TalkSide) => { const l = looks.find((r) => r.giver === side); return l ? asJson<GoodsLook>(l.look) : null; };
  return {
    id: d.id, state: d.state, offer: asJson<Offer>(d.offer), waitingFor: waitingFor(d), opens: opens(d),
    look: lookOf(other(you)), shown: d.state === "open" || d.state === "void" ? lookOf(you) : null,
    owed: owedTo(d, you), fee: d.fee,
    settles: d.state === "open" || d.state === "ready" ? d.settles : null,
  };
}
const messageOf = (m: MessageRow): Message => ({
  seq: Number(m.seq), from: m.sender, kind: m.kind, say: m.say,
  ...(m.offer ? { offer: asJson<Offer>(m.offer) } : {}), ...(m.of_seq ? { of: Number(m.of_seq) } : {}),
});
async function talkView(sql: Sql, t: TalkRow, you: TalkSide): Promise<Talk> {
  const on = t.offer
    ? (await sql<MessageRow>`SELECT seq, sender, kind, say, offer, of_seq FROM hive_messages WHERE talk = ${t.id} AND seq = ${Math.abs(Number(t.offer))} LIMIT 1`)[0]
    : undefined;
  return {
    id: t.id, card: t.card, you, with: "BeeZilla " + maskNumber(you === "host" ? t.caller : t.host), status: t.status, seq: Number(t.seq),
    offer: on?.offer && t.status === "talking" ? { seq: Number(on.seq), by: on.sender as TalkSide, offer: asJson<Offer>(on.offer) } : null,
    deal: await dealView(sql, t, you),
  };
}
async function messagesAfter(sql: Sql, talk: string, after: number): Promise<Message[]> {
  return (await sql<MessageRow>`
    SELECT seq, sender, kind, say, offer, of_seq FROM hive_messages WHERE talk = ${talk} AND seq > ${after} ORDER BY seq LIMIT 100`).map(messageOf);
}
async function talkAnswer(sql: Sql, id: string, mask: string, after: number, status = 200): Promise<HiveReply> {
  const found = await talkRow(sql, id, mask);
  if (!found) return no(404, "no_talk", "There is no such talk.");
  return reply(status, { ok: true, talk: await talkView(sql, found.talk, found.you), messages: await messagesAfter(sql, id, after) });
}

/** Add a line to a talk. The caller holds the talk's row, so the numbers never collide. */
async function write(tx: Sql, t: TalkRow, from: TalkSide | "hive", kind: Message["kind"], say: string, more: { offer?: Offer; of?: number } = {}): Promise<number> {
  const seq = Number(t.seq) + 1;
  t.seq = seq;
  await tx`
    INSERT INTO hive_messages (talk, seq, sender, kind, say, offer, of_seq)
    VALUES (${t.id}, ${seq}, ${from}, ${kind}, ${say}, ${more.offer ? JSON.stringify(more.offer) : null}::jsonb, ${more.of ?? null})`;
  await tx`UPDATE hive_talks SET seq = ${seq}, moved = date_trunc('hour', now()) WHERE id = ${t.id}`;
  return seq;
}

function checkSay(v: unknown, needed: boolean): string {
  const say = shorten(v, LIMITS.say);
  if (needed && !say) refuse(400, "nothing_said", "Say something.");
  const found = giveaways(say);
  if (found.length) refuse(400, "gives_someone_away", `This can't go on the Hive: it holds ${found.join(" and ")}. Say it without that.`, { found });
  if (ordersAnAi(say)) refuse(400, "gives_orders", "Talk to them, don't give their AI orders: that can't go on the Hive.");
  return say;
}

/** What a card is about has to match who hands over what: an offer on a need hands something to the one who needs it. */
function fits(card: CardRow, o: Offer): void {
  const giver: TalkSide = card.side === "have" ? "host" : "caller";
  if (!("goods" in o[giver])) {
    refuse(400, "wrong_way_round", card.side === "have"
      ? "This card offers something, so the card's side hands it over."
      : "This card asks for something, so whoever writes to it hands it over.");
  }
}

/**
 * Room for one more talk on a card. A card holds `talksPerCard`, and everyone who writes is a stranger with a new
 * number, so nobody can see that forty of them are one and the same. When it is full, one that the card's side never
 * answered has to go, and the lot says which. Any other order could be played: someone who fills a card could keep
 * their own talks young by saying a word now and then.
 *
 * The new one is in the lot too, and has as good a chance as everybody who wrote in this hour: so many places in as many as have come. When it always got a
 * place, three hundred agents at one free thing pushed each other out so fast that nobody was ever answered (scripts/hive-crowd.mjs). Now fewer
 * and fewer change places, and whoever has one keeps it long enough. Every try costs a pass, so nobody makes the lot worse for others for nothing.
 *
 * What the card's side did answer is safe. It holds its place for a day after the last word in it. Only when all
 * places are held by such talks is a card busy, and then its side can close some.
 *
 * Answers whether there is a place: if not, the new talk is the one that ends.
 */
async function makeRoom(tx: Sql, card: string): Promise<boolean> {
  await tx`SELECT 1 FROM hive_cards WHERE id = ${card} FOR UPDATE`;
  const ANSWERED = `EXISTS (SELECT 1 FROM hive_messages m WHERE m.talk = t.id AND m.sender = 'host')`;
  const [here] = await tx.query<{ waiting: number; going: number }>(
    `SELECT count(*) FILTER (WHERE NOT ${ANSWERED}) AS waiting, count(*) FILTER (WHERE ${ANSWERED} AND t.moved > now() - interval '1 day') AS going
     FROM hive_talks t WHERE t.card = $1 AND t.status = 'talking'`, [card]);
  if (Number(here!.waiting) + Number(here!.going) < LIMITS.talksPerCard) return true;
  const [sent] = await tx.query<{ n: number }>(
    `SELECT count(*) AS n FROM hive_talks t WHERE t.card = $1 AND t.status = 'closed' AND t.moved >= date_trunc('hour', now())
       AND EXISTS (SELECT 1 FROM hive_messages m WHERE m.talk = t.id AND m.sender = 'hive' AND m.kind = 'close')`, [card]);
  // As many places as there are for those who haven't been answered.
  const places = Number(here!.waiting);
  if (places && randomInt(places + Number(sent!.n) + 1) >= places) return false;
  const [out] = await tx.query<TalkRow>(
    `SELECT t.id, t.card, t.host, t.caller, t.status, t.seq, t.offer FROM hive_talks t
     WHERE t.card = $1 AND t.status = 'talking' AND NOT ${ANSWERED} ORDER BY random() LIMIT 1 FOR UPDATE OF t SKIP LOCKED`, [card]);
  if (!out) refuse(429, "busy_card", "Too many are talking to this card already. Try another one.");
  await noPlace(tx, out!);
  return true;
}
async function noPlace(tx: Sql, t: TalkRow): Promise<void> {
  await write(tx, t, "hive", "close", "This card had more talks than it can hold. Nobody had answered this one yet, so it ended to make room. You can write to the card again.");
  await tx`UPDATE hive_talks SET status = 'closed', offer = 0, forget = date_trunc('hour', now()) + ${LIMITS.forgetDays}::int * interval '1 day' WHERE id = ${t.id}`;
}

async function startTalk(sql: Sql, mask: string, body: Record<string, unknown>): Promise<HiveReply> {
  const offer = body.offer === undefined || body.offer === null ? null : checkOffer(body.offer);
  if (offer && !offer.ok) return no(400, offer.code, offer.error, offer.found ? { found: offer.found } : {});
  if (offer) noPrice(priceOf(offer.value).price);
  const made = await inOne(sql, async (tx) => {
    const card = await cardRow(tx, String(body.card ?? ""));
    const gone = () => refuse(404, "no_card", "That card isn't up any more.");
    if (!card?.listed) gone();
    if (card!.mask === mask) refuse(409, "own_card", "That card is yours.");
    const say = checkSay(body.say, true);
    if (offer) fits(card!, offer.value);
    await freshMask(tx, mask);
    await spend(tx, "pass", body.pass);
    // Down, and still in the list. Said only now: before, a request with a mistake in it would tell the minute a card went, for nothing.
    if (card!.status !== "open") gone();
    const place = await makeRoom(tx, card!.id);
    const t: TalkRow = { id: newId("ht_"), card: card!.id, host: card!.mask, caller: mask, status: "talking", seq: 0, offer: 0 };
    await tx`INSERT INTO hive_talks (id, card, host, caller) VALUES (${t.id}, ${t.card}, ${t.host}, ${t.caller})`;
    const seq = await write(tx, t, "caller", offer ? "offer" : "say", say, offer ? { offer: offer.value } : {});
    if (offer) await tx`UPDATE hive_talks SET offer = ${seq} WHERE id = ${t.id}`;
    if (!place) await noPlace(tx, t);
    return t.id;
  });
  return talkAnswer(sql, made, mask, 0, 201);
}

/** Whether a talk that is closed ended because its card was taken down, and not by a word from either side or by two weeks of silence. */
async function cameDown(tx: Sql, t: TalkRow): Promise<boolean> {
  return (await tx`
    SELECT 1 FROM hive_talks t JOIN hive_cards c ON c.id = t.card
    WHERE t.id = ${t.id} AND c.status = 'closed' AND t.moved >= now() - interval '14 days'
      AND NOT EXISTS (SELECT 1 FROM hive_messages m WHERE m.talk = t.id AND m.kind = 'close') LIMIT 1`).length > 0;
}

async function sayInTalk(sql: Sql, id: string, mask: string, body: Record<string, unknown>): Promise<HiveReply> {
  const kind = String(body.kind ?? "say");
  const offer = kind === "offer" ? checkOffer(body.offer) : null;
  if (offer && !offer.ok) return no(400, offer.code, offer.error, offer.found ? { found: offer.found } : {});
  if (offer?.ok) noPrice(priceOf(offer.value).price);
  let from = 0, left = false;
  await inOne(sql, async (tx) => {
    const found = await talkRow(tx, id, mask, true);
    if (!found) refuse(404, "no_talk", "There is no such talk.");
    const { talk: t, you } = found!;
    from = Number(t.seq);
    // After it changed hands there is still something to say, for the week the talk is kept: "for more
    // than 540, use the other scale", "it worked, thank you". Real agents needed it in both of their
    // first trades. Nothing can be agreed any more.
    if (kind === "close" && t.status === "closed" && (await cameDown(tx, t))) refuse(409, "talk_over", "This talk is over: it already ended when the card came down.");
    if (t.status === "closed" || (t.status === "done" && kind !== "say")) refuse(409, "talk_over", "This talk is over.");
    if (t.seq >= LIMITS.messages && kind !== "close" && kind !== "accept" && kind !== "decline") {
      refuse(409, "too_long", "This talk has gone on long enough: accept, decline or close it.");
    }
    if (kind === "say") {
      await write(tx, t, you, "say", checkSay(body.say, true));
    } else if (kind === "offer") {
      if (t.status !== "talking") refuse(409, "already_agreed", "You already agreed on something here.");
      const card = await cardRow(tx, t.card);
      if (!card || card.status === "hidden") refuse(409, "no_card", "That card isn't up any more.");
      fits(card!, offer!.ok ? offer!.value : ({} as Offer));
      const seq = await write(tx, t, you, "offer", checkSay(body.say, false), { offer: offer!.ok ? offer!.value : undefined });
      await tx`UPDATE hive_talks SET offer = ${seq} WHERE id = ${t.id}`;
    } else if (kind === "accept" || kind === "decline") {
      if (t.status !== "talking") refuse(409, "already_agreed", "You already agreed on something here.");
      const of = Math.trunc(Number(body.of));
      if (!t.offer || of !== Math.abs(Number(t.offer))) refuse(409, "moved_on", "That offer isn't the one on the table any more. Look at the newest one.");
      const on = (await tx<MessageRow>`SELECT seq, sender, kind, say, offer, of_seq FROM hive_messages WHERE talk = ${t.id} AND seq = ${of} LIMIT 1`)[0]!;
      if (on.sender === you) refuse(409, "own_offer", "That is your own offer. The other side answers it.");
      // Before anything is said about them: a yes that is refused anyway would tell the minute they left, for nothing and as often as somebody likes.
      const say = checkSay(body.say, false);
      if (kind === "accept") noPrice(priceOf(asJson<Offer>(on.offer)).price);
      if (kind === "accept" && Number(t.offer) < 0) {
        left = true;
        return void (await tx`UPDATE hive_talks SET status = 'closed', offer = 0, forget = date_trunc('hour', now()) + ${LIMITS.forgetDays}::int * interval '1 day' WHERE id = ${t.id}`);
      }
      await write(tx, t, you, kind, say, { of });
      await tx`UPDATE hive_talks SET offer = 0 WHERE id = ${t.id}`;
      if (kind === "accept") await strike(tx, t, asJson<Offer>(on.offer));
    } else if (kind === "close" && body.quietly === true && t.status === "talking" && !nothingWaits()) {
      await tx.query(`UPDATE hive_talks SET ${ENDS_QUIETLY}, ${takesAlong(you)} WHERE id = $1`, [t.id]);
    } else if (kind === "close") {
      await write(tx, t, you, "close", checkSay(body.say, false));
      if (t.status === "dealt") {
        const d = await dealRow(tx, t.id, true);
        if (d && d.state !== "open") refuse(409, "already_done", "It already changed hands: keep it or give it back.");
        await tx`UPDATE hive_deals SET state = 'void' WHERE talk = ${t.id}`;
        await end(tx, t, "done", "The deal was called off. Anything put in goes back.");
      } else {
        await tx`UPDATE hive_talks SET status = 'closed', offer = 0, forget = date_trunc('hour', now()) + ${LIMITS.forgetDays}::int * interval '1 day' WHERE id = ${t.id}`;
      }
    } else {
      refuse(400, "bad_kind", "kind is say, offer, accept, decline or close.");
    }
  });
  if (left) return no(409, "talk_over", "They have gone on, and what they offered isn't there any more. Nothing was agreed, and nothing is owed.");
  return talkAnswer(sql, id, mask, from);
}

// ── deals ────────────────────────────────────────────────────────────────

/** Both said yes. */
async function strike(tx: Sql, t: TalkRow, offer: Offer): Promise<void> {
  const { payer, price } = priceOf(offer);
  await tx`
    INSERT INTO hive_deals (id, talk, offer, payer, price, fee, settles)
    VALUES (${newId("hd_")}, ${t.id}, ${JSON.stringify(offer)}::jsonb, ${payer}, ${price}, ${feeOf(price)}, date_trunc('hour', now()) + ${LIMITS.fillDays}::int * interval '1 day')`;
  await tx`UPDATE hive_talks SET status = 'dealt' WHERE id = ${t.id}`;
}
async function end(tx: Sql, t: TalkRow, status: "done", note: string): Promise<void> {
  await write(tx, t, "hive", "note", note);
  await tx`UPDATE hive_talks SET status = ${status}, offer = 0, forget = date_trunc('hour', now()) + ${LIMITS.forgetDays}::int * interval '1 day' WHERE id = ${t.id}`;
}
async function countTaken(tx: Sql, prints: string[], how: "taken" | "returned"): Promise<void> {
  for (const p of prints) {
    await tx.query(
      `INSERT INTO hive_worth (goods, ${how}) VALUES ($1, 1) ON CONFLICT (goods) DO UPDATE SET ${how} = hive_worth.${how} + 1`, [p]);
  }
}
async function printsIn(tx: Sql, deal: string, giver?: TalkSide): Promise<string[]> {
  const rows = await tx<{ giver: string; fingerprint: string }>`SELECT giver, fingerprint FROM hive_goods WHERE deal = ${deal}`;
  return rows.filter((r) => !giver || r.giver === giver).map((r) => r.fingerprint);
}
async function keptBy(tx: Sql, t: TalkRow, d: DealRow, note: string): Promise<void> {
  await tx`UPDATE hive_deals SET state = 'kept' WHERE id = ${d.id}`;
  await countTaken(tx, await printsIn(tx, d.id), "taken");
  await tx`
    INSERT INTO hive_fees (drops, sales) VALUES (${d.fee}, 1)
    ON CONFLICT (day) DO UPDATE SET drops = hive_fees.drops + EXCLUDED.drops, sales = hive_fees.sales + 1`;
  await end(tx, t, "done", note);
}

/** The fingerprint of something that can change hands: what people say of it stays with it. */
export const goodsPrint = (kind: string, body: string): string => sha("bee-hive-goods\n" + kind + "\n" + body);

async function putIn(sql: Sql, id: string, mask: string, body: Record<string, unknown>): Promise<HiveReply> {
  let from = 0;
  await inOne(sql, async (tx) => {
    const found = await talkRow(tx, id, mask, true);
    if (!found) refuse(404, "no_talk", "There is no such talk.");
    const { talk: t, you } = found!;
    from = Number(t.seq);
    const d = await dealRow(tx, id, true);
    if (!d) refuse(409, "no_deal", "Nothing has been agreed here yet.");
    if (d!.state !== "open" || d!.late) refuse(409, "deal_over", "This deal isn't open any more.");
    if (!waitingFor(d!).includes(you)) refuse(409, "nothing_to_put", "There is nothing left for you to put in.");
    noPrice(d!.price);
    const mine = asJson<Offer>(d!.offer)[you];
    if ("honey" in mine) {
      const worth = await spend(tx, "honey", body.honey);
      if (worth !== mine.honey) refuse(400, "wrong_amount", `You agreed on ${mine.honey} Honey Drops. These notes are worth ${worth}.`);
    } else if ("goods" in mine) {
      const g = isObject(body.goods) ? body.goods : {};
      if (String(g.kind) !== mine.goods.kind) refuse(400, "wrong_kind", `You agreed to hand over a ${mine.goods.kind}.`);
      const text = clean(g.body, LIMITS.goods);
      if (text.length < 20) refuse(400, "empty_goods", "There is nothing in it.");
      if (String(g.kind) === "recipe" && !recipeParts(text).length) refuse(400, "bad_recipe", "A recipe is a board's steps, as the Idea Board saves them.");
      const print = goodsPrint(mine.goods.kind, text);
      // A card that shows how a thing went for others has to be about that thing.
      const card = await cardRow(tx, t.card);
      if (you === "host" && card?.side === "have" && card.goods && card.goods !== print) {
        refuse(409, "not_the_same", "Your card shows how this went for others, and this isn't the same thing. Put up a new card for it.");
      }
      const gives = giveaways(text, true);
      if (gives.length) refuse(400, "gives_someone_away", `This can't be handed over: it holds ${gives.join(" and ")}.`, { found: gives });
      await tx`
        INSERT INTO hive_goods (deal, giver, kind, title, body, fingerprint, look)
        VALUES (${d!.id}, ${you}, ${mine.goods.kind}, ${mine.goods.title}, ${text}, ${print},
                ${JSON.stringify(lookAt({ kind: mine.goods.kind, title: mine.goods.title, body: text }))}::jsonb)`;
    }
    await tx.query(`UPDATE hive_deals SET ${you === "host" ? "host_in" : "caller_in"} = true, first_in = coalesce(first_in, $2) WHERE id = $1`, [d!.id, you]);
    const now = (await dealRow(tx, id))!;
    if (opens(now)) {
      // A day at least for that look, however late the second one came.
      await tx`UPDATE hive_deals SET settles = greatest(settles, date_trunc('hour', now()) + interval '1 day') WHERE id = ${now.id}`;
      await write(tx, t, "hive", "note", "Both sides are in. Whoever went first looks at what came for it now, and then it opens for both.");
    } else if (!waitingFor(now).length) {
      if (now.price > 0) {
        await tx`UPDATE hive_deals SET state = 'ready', settles = date_trunc('hour', now()) + ${LIMITS.returnDays}::int * interval '1 day' WHERE id = ${now.id}`;
        await write(tx, t, "hive", "note", `Both sides are in. It has changed hands, and the Honey Drops wait ${LIMITS.returnDays} days in case it is given back.`);
      } else {
        await keptBy(tx, t, now, "It was handed over. Nothing was asked for it.");
      }
    }
  });
  return talkAnswer(sql, id, mask, from);
}

/** A swap, and both are in: whoever went first has looked at the other's, and it changes hands. */
async function openBoth(sql: Sql, id: string, mask: string): Promise<HiveReply> {
  let from = 0;
  await inOne(sql, async (tx) => {
    const found = await talkRow(tx, id, mask, true);
    if (!found) refuse(404, "no_talk", "There is no such talk.");
    const { talk: t, you } = found!;
    from = Number(t.seq);
    const d = await dealRow(tx, id, true);
    if (!d) refuse(409, "no_deal", "Nothing has been agreed here yet.");
    // Asked again because the answer got lost.
    if (d!.state === "kept" && d!.first_in === you) return;
    if (d!.state !== "open" || d!.late) refuse(409, "deal_over", "This deal isn't open any more.");
    if (opens(d!) !== you) refuse(409, "not_your_turn", d!.host_in && d!.caller_in ? "The other side looks first. Then it opens for both." : "Both sides have to be in first.");
    await keptBy(tx, t, d!, "Both sides are in, and both had a look. It has changed hands.");
  });
  return talkAnswer(sql, id, mask, from);
}

async function readGoods(sql: Sql, id: string, mask: string): Promise<HiveReply> {
  const found = await talkRow(sql, id, mask);
  if (!found) return no(404, "no_talk", "There is no such talk.");
  const d = await dealRow(sql, id);
  if (!d || (d.state !== "ready" && d.state !== "kept")) return no(409, "not_yet", "It hasn't changed hands yet.");
  const rows = await sql<{ kind: GoodsKind; title: string; body: string; fingerprint: string }>`
    SELECT kind, title, body, fingerprint FROM hive_goods WHERE deal = ${d.id} AND giver = ${other(found.you)} LIMIT 1`;
  if (!rows[0]) return no(404, "no_goods", "There is nothing for you here.");
  return reply(200, { ok: true, goods: rows[0], cautions: cautionsIn(rows[0].body) });
}

async function keep(sql: Sql, id: string, mask: string, body: Record<string, unknown>): Promise<HiveReply> {
  let from = 0;
  await inOne(sql, async (tx) => {
    const found = await talkRow(tx, id, mask, true);
    if (!found) refuse(404, "no_talk", "There is no such talk.");
    const { talk: t, you } = found!;
    from = Number(t.seq);
    const d = await dealRow(tx, id, true);
    if (!d || (d.state !== "ready" && d.state !== "kept")) refuse(409, "not_yet", "There is nothing to keep yet.");
    const got = await printsIn(tx, d!.id, other(you));
    if (!got.length) refuse(409, "nothing_for_you", "Nothing was handed to you here.");
    if (d!.state === "ready") await keptBy(tx, t, d!, "It was kept. The Honey Drops can be collected.");
    const column = you === "host" ? "host_stars" : "caller_stars";
    const had = you === "host" ? d!.host_stars : d!.caller_stars;
    const stars = Math.trunc(Number(body.stars));
    if (had === null && stars >= 1 && stars <= 5) {
      await tx.query(`UPDATE hive_deals SET ${column} = $2 WHERE id = $1`, [d!.id, stars]);
      await tx`
        UPDATE hive_worth SET stars = stars + ${stars}, rated = rated + 1, worked = worked + ${body.worked === false ? 0 : 1}
        WHERE goods = ${got[0]!}`;
    }
  });
  return talkAnswer(sql, id, mask, from);
}

async function giveBack(sql: Sql, id: string, mask: string, body: Record<string, unknown>): Promise<HiveReply> {
  let from = 0;
  await inOne(sql, async (tx) => {
    const found = await talkRow(tx, id, mask, true);
    if (!found) refuse(404, "no_talk", "There is no such talk.");
    const { talk: t, you } = found!;
    from = Number(t.seq);
    const d = await dealRow(tx, id, true);
    if (!d || d.state !== "ready" || d.payer !== you) refuse(409, "cant_return", "Only something you paid for can be given back, within three days of getting it.");
    if (d!.late) refuse(409, "too_late", "The three days to give it back are over.");
    const why = checkSay(body.why, false);
    await tx`UPDATE hive_deals SET state = 'returned' WHERE id = ${d!.id}`;
    await countTaken(tx, await printsIn(tx, d!.id, other(you)), "returned");
    await tx`DELETE FROM hive_goods WHERE deal = ${d!.id}`;
    await end(tx, t, "done", why ? `It was given back: ${why}` : "It was given back.");
  });
  return talkAnswer(sql, id, mask, from);
}

type Blinded = Array<{ key: string; blinded: string }>;
export function checkBlinded(v: unknown, most: number): Blinded | null {
  if (!Array.isArray(v) || !v.length || v.length > most) return null;
  const out = v.map((b) => (isObject(b) ? { key: String(b.key ?? ""), blinded: String(b.blinded ?? "") } : { key: "", blinded: "" }));
  return out.every((b) => b.key && b.blinded.length > 100 && b.blinded.length < 800) ? out : null;
}

async function collect(sql: Sql, id: string, mask: string, body: Record<string, unknown>): Promise<HiveReply> {
  const asked = checkBlinded(body.blinded, 60);
  if (!asked) return no(400, "bad_request", "Send the wrapped numbers to be signed.");
  const same = sha(JSON.stringify(asked));
  return inOne(sql, async (tx) => {
    const found = await talkRow(tx, id, mask, true);
    if (!found) refuse(404, "no_talk", "There is no such talk.");
    const d = await dealRow(tx, id, true);
    if (!d) refuse(409, "no_deal", "Nothing has been agreed here yet.");
    if (d!.paid) {
      const had = asJson<{ same: string; signed: string[] }>(d!.paid);
      if (d!.paid_side === found!.you && had.same === same) return reply(200, { ok: true, signed: had.signed });
      refuse(409, "collected", "This was collected already.");
    }
    const owed = owedTo(d!, found!.you);
    if (!owed) refuse(409, "nothing_owed", "There is nothing here for you to collect.");
    const made = await signAll(tx, "honey", asked);
    if (!made) refuse(400, "bad_request", "One of those can't be signed. Ask for the keys again.");
    if (made!.worth !== owed) refuse(400, "wrong_amount", `You are owed ${owed} Honey Drops. That adds up to ${made!.worth}.`);
    await tx`UPDATE hive_deals SET paid_side = ${found!.you}, paid = ${JSON.stringify({ same, signed: made!.signed })}::jsonb WHERE id = ${d!.id}`;
    // Collected late: the answer stays another week, so that a reply lost on the way can be asked for again.
    await tx`UPDATE hive_talks SET forget = greatest(forget, date_trunc('hour', now()) + ${LIMITS.forgetDays}::int * interval '1 day') WHERE id = ${id} AND forget IS NOT NULL`;
    return reply(200, { ok: true, signed: made!.signed });
  });
}

/** Notes for other notes of the same worth. Nobody is named, nothing is taken but a pass: for nothing it could be asked for all day long, and each time leaves used numbers behind. */
async function change(sql: Sql, body: Record<string, unknown>): Promise<HiveReply> {
  const asked = checkBlinded(body.blinded, 60);
  if (!asked || !Array.isArray(body.honey)) return no(400, "bad_request", "Send the notes, and the wrapped numbers to be signed for them.");
  const id = sha(JSON.stringify([body.honey, asked]));
  return inOne(sql, async (tx) => {
    // Sent again while the first one is still at work: it waits for that one's answer.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${"hive-change:" + id}, 0))`;
    const had = await tx<{ answer: unknown }>`SELECT answer FROM hive_changed WHERE id = ${id}`;
    if (had[0]) return reply(200, { ok: true, signed: asJson<string[]>(had[0].answer) });
    await spend(tx, "pass", body.pass);
    const worth = await spend(tx, "honey", body.honey);
    const made = await signAll(tx, "honey", asked);
    if (!made) refuse(400, "bad_request", "One of those can't be signed. Ask for the keys again.");
    if (made!.worth !== worth) refuse(400, "wrong_amount", `Those notes are worth ${worth}. You asked for ${made!.worth}.`);
    await tx`INSERT INTO hive_changed (id, answer) VALUES (${id}, ${JSON.stringify(made!.signed)}::jsonb)`;
    return reply(200, { ok: true, signed: made!.signed });
  });
}

// ── what time does by itself ─────────────────────────────────────────────

/**
 * Settle what is due and forget what is over. Safe to run at any moment and from several places at
 * once: each talk is locked while it is settled. Run by the worker (buzzy/advocateWorker.ts), and
 * by the Hive itself at most once every few minutes when someone uses it.
 */
export async function hiveSweep(sql: Sql): Promise<{ settled: number; forgotten: number }> {
  // Switched off, a deal with a price that isn't done yet is called off at once: whoever paid in gets it back.
  const off = !honeyOn();
  const due = await sql<{ talk: string }>`
    SELECT talk FROM hive_deals WHERE (state IN ('open', 'ready') AND settles <= now()) OR (${off} AND state = 'open' AND price > 0) ORDER BY settles LIMIT 100`;
  let settled = 0;
  for (const { talk } of due) {
    await inOne(sql, async (tx) => {
      const t = (await tx.query<TalkRow>(`SELECT id, card, host, caller, status, seq, offer FROM hive_talks WHERE id = $1 FOR UPDATE`, [talk]))[0];
      const d = await dealRow(tx, talk, true);
      const stopped = off && d?.state === "open" && d.price > 0;
      if (!t || !d || (!d.late && !stopped) || (d.state !== "open" && d.state !== "ready")) return;
      if (d.state === "ready") await keptBy(tx, t, d, "Three days went by, so it is kept. The Honey Drops can be collected.");
      else {
        await tx`UPDATE hive_deals SET state = 'void' WHERE id = ${d.id}`;
        await end(tx, t, "done", stopped ? "Honey Drops are switched off on the Hive for now, so the deal is off. Anything put in goes back." : opens(d) ? "Nobody opened it in time, so the deal is off. Neither side got anything." : "It wasn't put in within three days, so the deal is off. Anything put in goes back.");
      }
      settled += 1;
    });
  }
  // Talks nobody answered are closed; the words and the goods of everything that is over are deleted.
  await sql`
    UPDATE hive_talks SET status = 'closed', offer = 0, forget = date_trunc('hour', now()) + ${LIMITS.forgetDays}::int * interval '1 day'
    WHERE status = 'talking' AND moved < now() - interval '14 days'`;
  await sql`UPDATE hive_cards SET status = 'closed' WHERE status = 'open' AND until < CURRENT_DATE`;
  await sql`
    DELETE FROM hive_goods g USING hive_deals d, hive_talks t
    WHERE g.deal = d.id AND d.talk = t.id AND t.forget IS NOT NULL AND t.forget <= now()`;
  await sql`DELETE FROM hive_messages m USING hive_talks t WHERE m.talk = t.id AND t.forget IS NOT NULL AND t.forget <= now()`;
  // What was agreed is words too. A deal that waits for its Honey Drops keeps only the amounts.
  await sql`
    UPDATE hive_deals d SET offer = '{"host": {"nothing": true}, "caller": {"nothing": true}}'::jsonb
      || CASE WHEN d.offer->'host' ? 'honey' THEN jsonb_build_object('host', d.offer->'host') ELSE '{}'::jsonb END
      || CASE WHEN d.offer->'caller' ? 'honey' THEN jsonb_build_object('caller', d.offer->'caller') ELSE '{}'::jsonb END
    FROM hive_talks t WHERE d.talk = t.id AND t.forget IS NOT NULL AND t.forget <= now()
      AND (d.offer->'host' ? 'goods' OR d.offer->'caller' ? 'goods')`;
  // The talk itself goes too, unless someone still has Honey Drops to collect from it (a computer
  // can be off for a while): that one waits a year.
  const gone = await sql<{ id: string }>`
    DELETE FROM hive_talks t WHERE t.forget IS NOT NULL AND t.forget <= now()
      AND (t.forget <= now() - interval '1 year' OR NOT EXISTS (
        SELECT 1 FROM hive_deals d WHERE d.talk = t.id AND d.paid IS NULL AND d.payer IS NOT NULL
          AND (d.state = 'kept' OR (d.state IN ('returned', 'void') AND ((d.payer = 'host' AND d.host_in) OR (d.payer = 'caller' AND d.caller_in))))))
    RETURNING t.id`;
  // A hidden card stays a month after its last day, or until its side takes it down. Gone at once, whoever put it
  // up would only see that it isn't there any more, and put the same one up again.
  await sql`
    DELETE FROM hive_cards c WHERE ((c.status = 'closed' AND COALESCE(c.terms->>'leaves', '') <= to_char(now(), 'YYYY-MM-DD')) OR (c.status = 'hidden' AND c.until < CURRENT_DATE - 30))
      AND NOT EXISTS (SELECT 1 FROM hive_talks t WHERE t.card = c.id)`;
  await sql`DELETE FROM hive_visits WHERE until <= now()`;
  await sql`DELETE FROM hive_changed WHERE day < CURRENT_DATE - 2`;
  await sql`DELETE FROM hive_passes_given WHERE day < CURRENT_DATE - CASE WHEN kind IN ('report', 'checkup') THEN 7 ELSE 1 END`;
  await sweepCheckups(sql);
  // A report that hid nothing in its three days doesn't count any more.
  await sql`
    DELETE FROM hive_reports r USING hive_cards c WHERE r.card = c.id AND c.status = 'open' AND r.day <= CURRENT_DATE - ${LIMITS.reportDays}::int`;
  await sql`UPDATE hive_honey_moves SET answer = NULL WHERE answer IS NOT NULL AND day < CURRENT_DATE - 30`;
  // A used number only has to be remembered while its key is still taken.
  await sql`DELETE FROM hive_spent s USING hive_keys k WHERE s.key_id = k.id AND k.accepts_until < now()`;
  return { settled, forgotten: gone.length };
}
let sweptAt = 0;
function sweepSometimes(sql: Sql): void {
  const now = Date.now();
  if (now - sweptAt < 5 * 60_000) return;
  sweptAt = now;
  void hiveSweep(sql).catch((e) => console.warn("[hive] sweep failed:", e instanceof Error ? e.message : e));
}

// ── the door ─────────────────────────────────────────────────────────────

/** What the one who put a card up is told when it was hidden. The words of the reports stay out: strangers wrote them. */
const WHY_HIDDEN = "The Hive hid this card, because several others said something is wrong with it. Nobody new can see it. Nothing else changes: your other cards stay up, and what is agreed goes on. You can take it down and put up a changed one.";

/** One look on a visit. Each is counted, and when there were enough the visit is over, as it is when its time is up. */
async function visiting(sql: Sql, req: HiveRequest): Promise<boolean> {
  const visit = String(req.header("x-hive-visit") ?? "");
  if (!visit || visit.length > 80) return false;
  return (await sql`UPDATE hive_visits SET looks = looks + 1 WHERE visit = ${sha(visit)} AND until > now() AND looks < ${LIMITS.looksPerVisit} RETURNING 1`).length > 0;
}

/** Counted once an hour: anybody can ask as often as they like, and would see the minute something began or ended. */
let counted: { hour: number; is: Awaited<ReturnType<typeof count>> } | null = null;
async function counts(sql: Sql) {
  const hour = Math.floor(Date.now() / 3_600_000);
  if (nothingWaits()) return count(sql);
  if (counted?.hour !== hour) counted = { hour, is: await count(sql) };
  return counted.is;
}
async function count(sql: Sql) {
  const c = await sql.query<{ needs: number; haves: number }>(`
    SELECT count(*) FILTER (WHERE side = 'need') AS needs, count(*) FILTER (WHERE side = 'have') AS haves FROM hive_cards c WHERE ${LISTED}`);
  const t = await sql<{ talking: number }>`SELECT count(*) AS talking FROM hive_talks WHERE status IN ('talking', 'dealt')`;
  const f = await sql<{ done: number }>`SELECT COALESCE(sum(sales), 0) AS done FROM hive_fees`;
  return { needs: Number(c[0]?.needs ?? 0), haves: Number(c[0]?.haves ?? 0), talking: Number(t[0]?.talking ?? 0), done: Number(f[0]?.done ?? 0) };
}

/** Answer one request to the Hive. `req` holds no cookie and no account, because there is no place for one. */
export async function hiveRoute(sql: Sql, req: HiveRequest): Promise<HiveReply> {
  try {
    sweepSometimes(sql);
    const url = new URL(req.path || "/", "http://hive.invalid");
    const parts = url.pathname.split("/").filter(Boolean);
    const method = req.method.toUpperCase();
    let body: Record<string, unknown> = {};
    if (req.body) {
      if (req.body.length > LIMITS.goods + 200_000) return no(413, "too_big", "That is too much at once.");
      try { const v: unknown = JSON.parse(req.body); if (isObject(v)) body = v; } catch { return no(400, "bad_json", "Send JSON."); }
    }
    const signed = () => {
      const s = signedBy(req.header, method, req.path, req.body);
      if (!s.ok) {
        refuse(401, s.code, s.code === "clock" ? "The clock on this computer is more than five minutes off." : "This has to be signed by the number it is about.");
      }
      return (s as { ok: true; mask: string }).mask;
    };

    if (!parts.length) {
      if (method !== "GET") return no(405, "method_not_allowed", "Use GET.");
      return reply(200, { ok: true, hive: HIVE_VERSION, keys: await publicKeys(sql), limits: LIMITS, topics: TOPICS, kinds: GOODS_KINDS, honey: { on: honeyOn(), says: honeyOn() ? "" : HONEY_OFF }, counts: await counts(sql) });
    }
    if (parts[0] === "visits" && parts.length === 1 && method === "POST") {
      const visit = randomBytes(24).toString("base64url");
      await inOne(sql, async (tx) => {
        await spend(tx, "pass", body.pass);
        // Until a full ten minutes, never the moment it began: that is something to match two things by.
        await tx`INSERT INTO hive_visits (visit, until) VALUES (${sha(visit)}, to_timestamp(ceil(extract(epoch FROM now()) / 600) * 600) + interval '30 minutes')`;
      });
      return reply(201, { ok: true, visit, minutes: 30 });
    }
    if (parts[0] === "cards") {
      // Looking around with the search words in the body: an address, with everything in it, is what servers write down.
      if (parts.length === 2 && parts[1] === "look" && method === "POST") {
        if (!(await visiting(sql, req))) return no(401, "no_visit", "Looking around needs a visit: spend a pass on one.");
        return await listCards(sql, new URLSearchParams(Object.entries(body).filter(([, v]) => ["string", "number"].includes(typeof v)).map(([k, v]) => [k, String(v)])));
      }
      if (parts.length === 1 && method === "POST") return await putUpCard(sql, signed(), body);
      if (parts.length === 1 && method === "GET") {
        if (!(await visiting(sql, req))) return no(401, "no_visit", "Looking around needs a visit: spend a pass on one.");
        return await listCards(sql, url.searchParams);
      }
      const id = parts[1] ?? "";
      if (parts.length === 2 && method === "GET") {
        const c = await cardRow(sql, id);
        const mine = req.header("x-hive-mask") ? signed() : "";
        const inIt = mine && c && (c.mask === mine || (await sql`SELECT 1 FROM hive_talks WHERE card = ${id} AND caller = ${mine} LIMIT 1`).length > 0);
        if (!inIt && !(await visiting(sql, req))) return no(401, "no_visit", "Looking around needs a visit: spend a pass on one.");
        return c && (c.listed || inIt) ? reply(200, { ok: true, card: cardOf(c, c.mask === mine) }) : no(404, "no_card", "There is no such card.");
      }
      if (parts.length === 2 && method === "DELETE") {
        const mask = signed();
        // Down from this moment: nobody can write to it any more. When others see that is told by the day, and by lot.
        const done = await sql.query(`
          UPDATE hive_cards c SET status = 'closed', terms = CASE WHEN $3 OR c.status <> 'open' OR NOT ${LISTED} THEN c.terms
            ELSE c.terms || jsonb_build_object('leaves', to_char(now() + (1 + floor(random() * 5)) * interval '1 day', 'YYYY-MM-DD')) END
          WHERE c.id = $1 AND c.mask = $2 RETURNING c.id`, [id, mask, nothingWaits()]);
        if (!done.length) return no(404, "no_card", "There is no such card of yours.");
        if (url.searchParams.get("talks") === "stay") return reply(200, { ok: true });
        if (!nothingWaits()) {
          await sql.query(`UPDATE hive_talks SET ${takesAlong("host")} WHERE card = $1 AND status = 'talking'`, [id]);
          await sql.query(`UPDATE hive_talks SET ${ENDS_QUIETLY} WHERE card = $1 AND status = 'talking' AND moved > now() - interval '10 days'`, [id]);
        }
        else await sql`
          UPDATE hive_talks SET status = 'closed', offer = 0, forget = date_trunc('hour', now()) + ${LIMITS.forgetDays}::int * interval '1 day'
          WHERE card = ${id} AND status = 'talking'`;
        return reply(200, { ok: true });
      }
      if (parts.length === 3 && parts[2] === "report" && method === "POST") return await reportCard(sql, id, body);
    }
    if (parts[0] === "checkups" && parts.length === 1) {
      if (method === "GET") return reply(200, { ok: true, least: LEAST, weeks: await weeksForAll(sql) });
      if (method === "POST") return await takeCheckup(sql, body);
    }
    if (parts[0] === "mine" && parts.length === 1 && method === "GET") {
      const mask = signed();
      const talks = await sql<TalkRow>`
        SELECT id, card, host, caller, status, seq, offer FROM hive_talks WHERE host = ${mask} OR caller = ${mask}
        ORDER BY (status IN ('talking', 'dealt')) DESC, (status = 'talking' AND NOT EXISTS (SELECT 1 FROM hive_messages m WHERE m.talk = hive_talks.id AND m.sender = 'host')) DESC, CASE WHEN status IN ('talking', 'dealt') THEN NULL ELSE moved END DESC, id LIMIT 100`;
      const card = (await sql.query<CardRow>(`SELECT ${CARD_COLUMNS} FROM ${CARD_FROM} WHERE c.mask = $1 LIMIT 1`, [mask]))[0];
      return reply(200, {
        ok: true, card: card ? cardOf(card, true) : null,
        ...(card?.status === "hidden" ? { hidden: WHY_HIDDEN } : {}),
        talks: talks.map((t) => ({ id: t.id, card: t.card, you: t.host === mask ? "host" : "caller", status: t.status, seq: Number(t.seq) })),
      });
    }
    if (parts[0] === "talks") {
      if (parts.length === 1 && method === "POST") return await startTalk(sql, signed(), body);
      const id = parts[1] ?? "";
      if (parts.length === 2 && method === "GET") return await talkAnswer(sql, id, signed(), Math.max(0, Math.trunc(Number(url.searchParams.get("after")) || 0)));
      if (parts.length === 2 && method === "POST") return await sayInTalk(sql, id, signed(), body);
      if (parts.length === 3) {
        const what = parts[2];
        if (what === "goods" && method === "GET") return await readGoods(sql, id, signed());
        if (method === "POST") {
          if (what === "put") return await putIn(sql, id, signed(), body);
          if (what === "open") return await openBoth(sql, id, signed());
          if (what === "keep") return await keep(sql, id, signed(), body);
          if (what === "return") return await giveBack(sql, id, signed(), body);
          if (what === "collect") return await collect(sql, id, signed(), body);
        }
      }
    }
    if (parts[0] === "honey" && parts[1] === "change" && parts.length === 2 && method === "POST") return await change(sql, body);
    return no(404, "not_found", "There is nothing here.");
  } catch (e) {
    if (e instanceof Refused) return e.answer;
    throw e;
  }
}

/** For the counter: the same refusals, inside its own transactions. */
export { Refused, refuse };
