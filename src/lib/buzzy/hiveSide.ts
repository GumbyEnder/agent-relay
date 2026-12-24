/**
 * The person's own side of the Hive: which Hive, as whom, and with what in the purse.
 *
 * The Hive's client (hive/client.ts) keeps nothing. What has to be remembered between two requests is
 * kept here, for one account, sealed (userKeys.ts): the passes not used yet, notes of Honey Drops, and
 * the secret halves of the one-time numbers. On the website that is the person's account; in the app
 * on a computer it never leaves the computer.
 *
 * Money first, always: a request that moves Honey Drops is written down BEFORE it is sent ('pending'),
 * so when a computer goes to sleep half way the same request is sent again and gets the same answer
 * (settleMoney), instead of the Honey Drops being gone.
 *
 * And quietly: notes earned on the Hive go to the wallet one by one, each at a random later moment,
 * because "12 Honey Drops were paid" and "12 Honey Drops came in" a second later would say who sold.
 * What is to be paid is taken out some time before.
 */
import { randomBytes, randomInt } from "node:crypto";
import type { Sql } from "@/lib/db";
import {
  HIVE_BASE, HiveClient, HiveNo, NOTE_VALUES, counterHere, doorHere, doorTo, firstHoney, honeyIn, newMask, nothingWaits, notesFor,
  type Answer, type CounterDoor, type Mask, type PublicKey, type Resumable, type Token,
} from "@/lib/hive/public";
import { takeBack } from "./approvals";
import { cloudUrl, isLocalRuntime } from "./cloudSync";
import { readMode } from "./openBoards";
import { openSecret, sealSecret } from "./userKeys";

// ── which Hive ───────────────────────────────────────────────────────────

type Env = Record<string, string | undefined>;
/** The Hive's address, or null when it is right here (the website). */
export function hiveAddress(env: Env = process.env): string | null {
  const set = (env.BZ_HIVE_URL ?? "").trim().replace(/\/+$/, "");
  if (/^https:\/\//.test(set) || /^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(set)) return set;
  return isLocalRuntime(env) ? cloudUrl(env) : null;
}

/** The counter, over the network: as this linked computer, or with a Hive key a person put in the settings. */
function counterAt(base: string, bearer: () => Promise<string | null>): CounterDoor {
  return async (what, body): Promise<Answer> => {
    const key = await bearer();
    if (!key) return { status: 401, body: { ok: false, code: "not_linked", error: "Link this computer to your BeeZilla account first (settings, Cloud). The Hive needs to know there is an account; it never learns which." } };
    try {
      const res = await fetch(`${base}/api/buzzy/hive/counter/${what}`, {
        method: "POST", redirect: "error", credentials: "omit", signal: AbortSignal.timeout(20_000),
        headers: { "content-type": "application/json", authorization: "Bearer " + key }, body: JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    } catch {
      return { status: 0, body: { ok: false, code: "unreachable", error: "The Hive can't be reached right now." } };
    }
  };
}
async function computerKey(sql: Sql, userId: string): Promise<string | null> {
  const own = (process.env.BZ_HIVE_KEY ?? "").trim();
  if (own) return own;
  const r = await sql<{ token_sealed: string | null }>`SELECT token_sealed FROM buzzy_sync_link WHERE user_id = ${userId} LIMIT 1`;
  return openSecret(r[0]?.token_sealed);
}

/**
 * The Hive, for one person. Every single request is checked before it leaves: in Lockdown none does,
 * however far something had got when Lockdown was chosen. `leaving` is the one exception, for taking
 * down what is up. `still` is for a round of the worker: once its turn is over it may not act any more.
 */
export function hiveFor(sql: Sql, userId: string, how: { leaving?: boolean; still?: () => Promise<boolean> } = {}): HiveClient {
  const at = hiveAddress();
  const door = at ? doorTo(at + HIVE_BASE) : doorHere(sql);
  const counter = at ? counterAt(at, () => computerKey(sql, userId)) : counterHere(sql, userId);
  const stop = async (): Promise<Answer | null> => {
    if (!how.leaving && (await readMode(sql, userId)).mode === "lockdown") return { status: 0, body: { ok: false, code: "lockdown", error: "Lockdown is on, so nothing goes to the Hive." } };
    if (how.still && !(await how.still())) return { status: 0, body: { ok: false, code: "not_my_turn", error: "Another round took over." } };
    return null;
  };
  return new HiveClient(async (req) => (await stop()) ?? door(req), async (what, body) => (await stop()) ?? counter(what, body));
}

// ── sealed things ────────────────────────────────────────────────────────

const newId = (p: string) => p + randomBytes(12).toString("hex");
const seal = (v: unknown) => sealSecret(JSON.stringify(v));
function open<T>(sealed: string | null | undefined): T | null {
  const s = openSecret(sealed);
  if (!s) return null;
  try { return JSON.parse(s) as T; } catch { return null; }
}
export const sealMask = (m: Mask): string => seal(m);
export const openMask = (sealed: string | null | undefined): Mask | null => open<Mask>(sealed);
export { newMask };

type Kind = "pass" | "note" | "pending";
/** What a note is there for: earned, given back, or change kept for the next payment. */
type NoteWhy = "sale" | "back" | "float";
async function put(sql: Sql, userId: string, kind: Kind, what: unknown, more: { worth?: number; why?: string; waitMinutes?: number } = {}): Promise<string> {
  const id = newId("pu_");
  await sql`
    INSERT INTO buzzy_advocate_purse (id, user_id, kind, worth, why, sealed, not_before)
    VALUES (${id}, ${userId}, ${kind}, ${more.worth ?? 0}, ${more.why ?? ""}, ${seal(what)}, now() + ${more.waitMinutes ?? 0}::int * interval '1 minute')`;
  return id;
}
const drop = (sql: Sql, userId: string, id: string) => sql`DELETE FROM buzzy_advocate_purse WHERE id = ${id} AND user_id = ${userId}`;
/** Take notes out of the purse, all or none: another round may have taken one of them a moment ago, and one note can't pay twice. */
async function takeOut(tx: Sql, userId: string, ids: string[]): Promise<void> {
  const gone = await tx`DELETE FROM buzzy_advocate_purse WHERE id = ANY(${ids}) AND user_id = ${userId} AND kind = 'note' RETURNING 1`;
  if (gone.length !== ids.length) throw new HiveNo("purse_changed", "Something else is using those Honey Drops right now. BeeZilla tries again by itself.", 0);
}
async function swapIn(sql: Sql, userId: string, gone: string, notes: Array<{ token: Token; worth: number }>, why: NoteWhy, waits: () => number = () => 0): Promise<void> {
  // The request is done and what it brought is kept in one step: never both, never neither.
  // Two answers to one request (it was sent again while the first was still under way) are the same notes:
  // whoever finds the request still written down keeps them, and the other has nothing to add. The same note
  // twice in one payment is refused whole.
  await sql.transaction!(async (tx) => {
    if (!(await tx`DELETE FROM buzzy_advocate_purse WHERE id = ${gone} AND user_id = ${userId} RETURNING 1`).length) return;
    for (const n of notes) await put(tx, userId, "note", n.token, { worth: n.worth, why, waitMinutes: waits() });
  });
}

// ── passes ───────────────────────────────────────────────────────────────
//
// A pass says nothing about who has it. WHEN it was given out does: "this account got passes" and, a
// second later, "a card went up" is a good guess at whose card it is, however blind the signature. So
// passes are fetched ahead, a batch at a time, at a moment of their own when nothing else is done there
// (advocate.ts, errands), and a new batch rests a while before the first of it is used.

const PASSES_AT_ONCE = 10;
const PASSES_LOW = 5;
/** Minutes after which a new batch has surely rested. */
export const REST_MOST = 7;
const restMinutes = () => (nothingWaits() ? 0 : randomInt(2, REST_MOST));

export async function fewPasses(sql: Sql, userId: string): Promise<boolean> {
  const had = await sql<{ n: number }>`
    SELECT count(*) AS n FROM buzzy_advocate_purse WHERE user_id = ${userId} AND kind = 'pass' AND created_at > now() - interval '25 days'`;
  return Number(had[0]?.n ?? 0) < PASSES_LOW;
}
/** Is there one that has rested, so that something can go out now without a word to the counter? */
export const hasPass = async (sql: Sql, userId: string): Promise<boolean> =>
  (await sql`SELECT 1 FROM buzzy_advocate_purse WHERE user_id = ${userId} AND kind = 'pass' AND created_at > now() - interval '25 days' AND not_before <= now() LIMIT 1`).length > 0;
/** Get a batch of passes when few are left. For a moment when none is being spent. Answers how many came in. */
export async function stockPasses(sql: Sql, userId: string, hive: HiveClient): Promise<number> {
  if (!(await fewPasses(sql, userId))) return 0;
  const fresh = await hive.getPasses(PASSES_AT_ONCE);
  const waitMinutes = restMinutes();
  for (const t of fresh) await put(sql, userId, "pass", t, { waitMinutes });
  return fresh.length;
}

/**
 * One pass, taken out of the purse. When there is none that has rested, BeeZilla working by itself waits
 * (`passes_resting`, a few minutes) rather than using one the moment it was given out. `present`: the
 * person is there and waits for the answer, so then a new one will do.
 */
export async function takePass(sql: Sql, userId: string, hive: HiveClient, present = false): Promise<Token> {
  for (let round = 0; round < 2; round += 1) {
    const got = await sql<{ sealed: string }>`
      DELETE FROM buzzy_advocate_purse WHERE id = (
        SELECT id FROM buzzy_advocate_purse WHERE user_id = ${userId} AND kind = 'pass' AND created_at > now() - interval '25 days'
          AND (${present} OR not_before <= now())
        ORDER BY (not_before <= now()) DESC, random() LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING sealed`;
    const token = open<Token>(got[0]?.sealed);
    if (token) return token;
    if (round === 0) await stockPasses(sql, userId, hive);
  }
  const resting = await sql`SELECT 1 FROM buzzy_advocate_purse WHERE user_id = ${userId} AND kind = 'pass' AND not_before > now() LIMIT 1`;
  if (resting.length) throw new HiveNo("passes_resting", "New passes just came in. They wait a few minutes, so that nobody can tell whose they are.", 429);
  throw new HiveNo("no_passes_left", "There are no passes left for today.", 429);
}

// ── Honey Drops ──────────────────────────────────────────────────────────

type Pending =
  | { type: "draw"; r: Resumable }
  | { type: "collect"; talk: string; mask: Mask; r: Resumable; why: NoteWhy }
  | { type: "change"; r: Resumable & { honey: Token[] } }
  | { type: "bank"; id: string; honey: Token[]; why: "sale" | "back" }
  | { type: "pay"; talk: string; mask: Mask; honey: Array<{ token: Token; worth: number }> };

const worths = (r: Resumable, tokens: Token[]) => tokens.map((token, i) => ({ token, worth: r.notes[i]!.key.worth }));
/** For each note by itself: an hour to two days. "12 came in on that day" would say who sold something for 15. */
const minutesLater = () => (nothingWaits() ? 0 : randomInt(60, 2 * 24 * 60));

/** Notes nobody can say are still good go to the wallet, one by one: the good ones arrive, and the Hive refuses the ones that were used. */
async function sendHome(sql: Sql, userId: string, id: string, honey: Token[]): Promise<void> {
  await sql.transaction!(async (tx) => {
    for (const token of honey) await put(tx, userId, "pending", { type: "bank", id: randomBytes(18).toString("base64url"), honey: [token], why: "back" } satisfies Pending);
    await drop(tx, userId, id);
  });
}
/** Did a payment that got no answer arrive? The talk knows. "over": it can't arrive any more, and nothing shows that it did. */
async function paidIn(hive: HiveClient, p: Pending & { type: "pay" }): Promise<"yes" | "not_yet" | "over"> {
  try {
    const { talk } = await hive.talk(p.mask, p.talk, 1_000_000);
    if (!talk.deal) return "over";
    if (talk.deal.state === "open") return talk.deal.waitingFor.includes(talk.you) ? "not_yet" : "yes";
    // Called off: what was put in is owed back. Nothing owed says that nothing was put in, or that it was collected.
    return talk.deal.state === "void" && !talk.deal.owed ? "over" : "yes";
  } catch (e) {
    if (e instanceof HiveNo && e.code === "no_talk") return "over";
    throw e;
  }
}
/** Finish one request. False: not yet. */
async function finish(sql: Sql, userId: string, hive: HiveClient, id: string, p: Pending): Promise<boolean> {
  if (p.type === "draw") await swapIn(sql, userId, id, worths(p.r, await hive.resumeDraw(p.r)), "float");
  else if (p.type === "change") await swapIn(sql, userId, id, worths(p.r, await hive.resumeChange(p.r)), "float");
  else if (p.type === "collect") await swapIn(sql, userId, id, worths(p.r, await hive.resumeCollect(p.mask, p.r)), p.why, minutesLater);
  else if (p.type === "bank") { await hive.bankHoney(p.id, p.honey, p.why); await drop(sql, userId, id); }
  else {
    const paid = await paidIn(hive, p);
    // Not yet: the same notes are sent again by payIn, never others beside them, so nothing is paid twice.
    if (paid === "not_yet") return false;
    if (paid === "yes") await drop(sql, userId, id);
    else await sendHome(sql, userId, id, p.honey.map((h) => h.token));
  }
  return true;
}
/** Refusals after which the same request can never work: nothing is waiting there any more. */
const OVER = new Set(["used_before", "collected", "nothing_owed", "honey_used", "bad_honey", "no_talk", "not_enough_honey"]);
/** Refusals that say the wallet let nothing out: switched off, or past what may leave it in a day or a month (hive/honeySwitch.ts). */
const OVER_THE_MOST = new Set(["honey_day_over", "honey_month_over"]);
export const NOT_DRAWN = new Set(["honey_off", ...OVER_THE_MOST]);
/** One of the notes is no good: the others still are. */
const BAD_NOTE = new Set(["honey_used", "bad_honey"]);
/** Finish every money request that was sent and never answered. */
export async function settleMoney(sql: Sql, userId: string, hive = hiveFor(sql, userId)): Promise<number> {
  const rows = await sql<{ id: string; sealed: string }>`
    SELECT id, sealed FROM buzzy_advocate_purse WHERE user_id = ${userId} AND kind = 'pending' ORDER BY created_at LIMIT 60`;
  let done = 0;
  for (const r of rows) {
    const p = open<Pending>(r.sealed);
    if (!p) { await drop(sql, userId, r.id); continue; }
    try { if (await finish(sql, userId, hive, r.id, p)) done += 1; } catch (e) {
      if (!(e instanceof HiveNo)) throw e;
      const sent = p.type === "change" ? p.r.honey : p.type === "bank" ? p.honey : [];
      if (BAD_NOTE.has(e.code) && (sent.length > 1 || (p.type === "change" && sent.length))) await sendHome(sql, userId, r.id, sent);
      else if ((OVER.has(e.code) && p.type !== "pay") || (NOT_DRAWN.has(e.code) && p.type === "draw")) await drop(sql, userId, r.id);
    }
  }
  return done;
}

async function held(sql: Sql, userId: string): Promise<Array<{ id: string; worth: number; token: Token }>> {
  const rows = await sql<{ id: string; worth: number; sealed: string }>`
    SELECT id, worth, sealed FROM buzzy_advocate_purse WHERE user_id = ${userId} AND kind = 'note' ORDER BY worth DESC, created_at`;
  return rows.flatMap((r) => { const token = open<Token>(r.sealed); return token ? [{ id: r.id, worth: Number(r.worth), token }] : []; });
}
/** Notes that add up to exactly this, if there are some: biggest first, trying the next when that doesn't fit. */
export function exactly<T extends { worth: number }>(notes: T[], amount: number): T[] | null {
  const sorted = [...notes].sort((a, b) => b.worth - a.worth);
  let steps = 0;
  const go = (from: number, left: number): T[] | null => {
    if (left === 0) return [];
    if (++steps > 20_000) return null;
    for (let i = from; i < sorted.length; i += 1) {
      const n = sorted[i]!;
      if (n.worth > left || (i > from && n.worth === sorted[i - 1]!.worth)) continue;
      const rest = go(i + 1, left - n.worth);
      if (rest) return [n, ...rest];
    }
    return null;
  };
  return go(0, amount);
}

/** What the person has: in the wallet, and in notes on the way in or out. */
export async function honeyOf(sql: Sql, userId: string): Promise<{ wallet: number | null; held: number }> {
  const h = await sql<{ n: number }>`SELECT COALESCE(sum(worth), 0) AS n FROM buzzy_advocate_purse WHERE user_id = ${userId} AND kind = 'note'`;
  return { wallet: hiveAddress() ? null : await honeyIn(sql, userId), held: Number(h[0]?.n ?? 0) };
}

/**
 * What is taken out of the wallet when `need` is missing: 20, 50 or a round hundred, so that the amount says little about a
 * price, and exactly what is needed when the wallet, or the most for a day, doesn't allow more. What is left over goes home after a day.
 */
const roundUp = (need: number): number => (need <= 20 ? 20 : need <= 50 ? 50 : Math.ceil(need / 100) * 100);
async function draw(sql: Sql, userId: string, hive: HiveClient, need: number, waits: () => number): Promise<void> {
  const round = roundUp(need);
  for (const drops of round === need ? [need] : [round, need]) {
    let pending = "";
    try {
      const got = await hive.drawHoney(drops, async (r) => { pending = await put(sql, userId, "pending", { type: "draw", r } satisfies Pending); });
      await swapIn(sql, userId, pending, got.map((token, i) => ({ token, worth: notesFor(drops)[i]! })), "float", waits);
      return;
    } catch (e) {
      // Nothing left the wallet, so there is nothing to finish later.
      if (pending && e instanceof HiveNo && (e.code === "not_enough_honey" || NOT_DRAWN.has(e.code))) await drop(sql, userId, pending);
      if (!(e instanceof HiveNo && (e.code === "not_enough_honey" || OVER_THE_MOST.has(e.code))) || drops === need) throw e;
    }
  }
}
const inNotes = async (sql: Sql, userId: string, rested: boolean): Promise<number> => Number((await sql<{ n: number }>`
  SELECT COALESCE(sum(worth), 0) AS n FROM buzzy_advocate_purse WHERE user_id = ${userId} AND kind = 'note' AND (${!rested} OR why <> 'float' OR not_before <= now())`)[0]?.n ?? 0);
/**
 * Honey Drops for what is agreed, taken out some time before they are paid: drawn in the second they are paid, they said who
 * bought. "drawn": just now. The first payment out of them waits up to an hour.
 */
export async function drawAhead(sql: Sql, userId: string, hive: HiveClient, amount: number): Promise<"there" | "drawn"> {
  const have = await inNotes(sql, userId, false);
  if (have >= amount) return "there";
  await draw(sql, userId, hive, amount - have, () => (nothingWaits() ? 0 : randomInt(10, 60)));
  return "drawn";
}
/** Can this be paid out of notes that have rested? */
export const readyToPay = async (sql: Sql, userId: string, amount: number): Promise<boolean> => nothingWaits() || (await inNotes(sql, userId, true)) >= amount;
/** Is anything here on its way to the wallet, and has its moment come? */
export async function homeAt(sql: Sql, userId: string): Promise<Date | null> {
  const r = await sql<{ at: string | null }>`
    SELECT min(CASE WHEN why = 'float' THEN created_at + interval '1 day' ELSE not_before END) AS at FROM buzzy_advocate_purse WHERE user_id = ${userId} AND kind = 'note'`;
  return r[0]?.at ? new Date(r[0].at) : null;
}

/** Get exactly `amount` in notes ready: from the purse, else out of the wallet. */
async function gather(sql: Sql, userId: string, hive: HiveClient, amount: number): Promise<Array<{ id: string; worth: number; token: Token }>> {
  const total = (n: Array<{ worth: number }>) => n.reduce((s, x) => s + x.worth, 0);
  let notes = await held(sql, userId);
  if (total(notes) < amount) {
    await draw(sql, userId, hive, amount - total(notes), () => 0);
    notes = await held(sql, userId);
  }
  const fits = exactly(notes, amount);
  if (fits) return fits;
  // Change the smallest note that is big enough (or everything, when none is) into the exact amount and the rest.
  const big = [...notes].reverse().find((n) => n.worth > amount);
  const from = big ? [big] : notes;
  let pending = "";
  const into = [...notesFor(amount), ...notesFor(total(from) - amount)];
  const got = await hive.change(from.map((n) => n.token), into, async (r) => {
    pending = await sql.transaction!(async (tx) => {
      await takeOut(tx, userId, from.map((n) => n.id));
      return put(tx, userId, "pending", { type: "change", r } satisfies Pending);
    });
  });
  await swapIn(sql, userId, pending, got.map((token, i) => ({ token, worth: into[i]! })), "float");
  const now = exactly(await held(sql, userId), amount);
  if (!now) throw new HiveNo("no_change", "The exact amount couldn't be put together.", 0);
  return now;
}

/** A payment for this talk that was sent and never answered. */
async function onItsWay(sql: Sql, userId: string, talk: string): Promise<{ id: string; p: Pending & { type: "pay" } } | null> {
  const rows = await sql<{ id: string; sealed: string }>`SELECT id, sealed FROM buzzy_advocate_purse WHERE user_id = ${userId} AND kind = 'pending'`;
  for (const r of rows) { const p = open<Pending>(r.sealed); if (p?.type === "pay" && p.talk === talk) return { id: r.id, p }; }
  return null;
}
/**
 * Pay what was agreed in a talk. The notes leave the purse as 'pending' first and only go for good once
 * the Hive has them. When an earlier try got no answer, exactly those notes are sent again: the Hive
 * takes them once, so however often this runs, it is paid once.
 */
export async function payIn(sql: Sql, userId: string, hive: HiveClient, mask: Mask, talk: string, amount: number) {
  const before = await onItsWay(sql, userId, talk);
  let id = before?.id ?? "";
  let honey = before?.p.honey ?? [];
  if (!before) {
    const notes = await gather(sql, userId, hive, amount);
    honey = notes.map(({ token, worth }) => ({ token, worth }));
    id = await sql.transaction!(async (tx) => {
      await takeOut(tx, userId, notes.map((n) => n.id));
      return put(tx, userId, "pending", { type: "pay", talk, mask, honey } satisfies Pending);
    });
  }
  try {
    const out = await hive.putHoney(mask, talk, honey.map((h) => h.token));
    await drop(sql, userId, id);
    return out;
  } catch (e) {
    if (!(e instanceof HiveNo)) throw e;
    // The earlier try did arrive, or another round was a moment faster: settleMoney finds out whose notes they were.
    if (e.code === "nothing_to_put") { await sendHome(sql, userId, id, honey.map((h) => h.token)); return hive.talk(mask, talk); }
    if (BAD_NOTE.has(e.code) || e.code === "wrong_amount" || e.code === "honey_off") await sendHome(sql, userId, id, honey.map((h) => h.token));
    throw e;
  }
}

/** Collect what a talk owes: earned, or given back. It goes to the wallet later (bankWhatIsDue). */
export async function collectFrom(sql: Sql, userId: string, hive: HiveClient, mask: Mask, talk: string, owed: number, why: "sale" | "back"): Promise<void> {
  let pending = "";
  const amounts = notesFor(owed);
  const got = await hive.collect(mask, talk, owed, async (r) => { pending = await put(sql, userId, "pending", { type: "collect", talk, mask, r, why } satisfies Pending); });
  await swapIn(sql, userId, pending, got.map((token, i) => ({ token, worth: amounts[i]! })), why, minutesLater);
}

/** Put the notes whose moment has come into the wallet, all together. Answers how many Honey Drops went in. */
export async function bankWhatIsDue(sql: Sql, userId: string, hive: HiveClient, all = false): Promise<number> {
  let banked = 0;
  for (const why of ["sale", "back"] as const) {
    // Change that has been lying around for a day goes home too, as what it is: the person's own.
    const rows = await sql<{ id: string; worth: number; sealed: string }>`
      SELECT id, worth, sealed FROM buzzy_advocate_purse
      WHERE user_id = ${userId} AND kind = 'note' AND (${all} OR not_before <= now())
        AND (why = ${why} OR (${why} = 'back' AND why = 'float' AND (${all} OR created_at < now() - interval '1 day'))) LIMIT 50`;
    const honey = rows.flatMap((r) => { const t = open<Token>(r.sealed); return t ? [t] : []; });
    if (!honey.length) continue;
    const id = randomBytes(18).toString("base64url");
    const pending = await sql.transaction!(async (tx) => {
      await takeOut(tx, userId, rows.map((r) => r.id));
      return put(tx, userId, "pending", { type: "bank", id, honey, why } satisfies Pending);
    });
    await hive.bankHoney(id, honey, why);
    await drop(sql, userId, pending);
    banked += rows.reduce((s, r) => s + Number(r.worth), 0);
  }
  return banked;
}

/** The first Honey Drops, the first time a person's BeeZilla joins the Hive (on the website; a computer's comes from the counter). */
export async function joinTheHive(sql: Sql, userId: string): Promise<number> {
  return hiveAddress() ? 0 : (await firstHoney(sql, userId)).given;
}

// ── a moment for each thing ──────────────────────────────────────────────

/** From and to, in minutes. */
export type Between = readonly [number, number];
export const later = ([from, to]: Between): string => new Date(Date.now() + (from + Math.random() * (to - from)) * 60_000).toISOString();
/** How long something waits that was up before and goes up again: six hours to three days. */
export const REST_AGAIN: Between = [6 * 60, 3 * 24 * 60];

/** Refusals that say it isn't there any more, so there is nothing left to take down or to close. */
const GONE = new Set(["no_card", "no_talk", "talk_over", "already_done"]);
/** Take one card down. True once it is down; false when the Hive couldn't be reached, so somebody has to try again. */
export async function takeCardDown(hive: HiveClient, mask: Mask, card: string | null): Promise<boolean> {
  try {
    // Without a card: it was sent, and the answer never came. The number it was sent with knows if it is up.
    const id = card ?? (await hive.mine(mask)).card?.id;
    if (id) await hive.takeDown(mask, id);
    return true;
  } catch (e) {
    if (!(e instanceof HiveNo)) throw e;
    return GONE.has(e.code);
  }
}
/**
 * Take down everything of a person's on the Hive: on Lockdown, and before an account is deleted. What
 * can't be reached now stays written down, so the next try takes it down (and a card runs out by itself).
 * Something already agreed is left alone: nothing more of theirs goes there, so it is called off after
 * three days, and what they paid in can be collected when they are back.
 */
export async function leaveTheHive(sql: Sql, userId: string): Promise<number> {
  const hive = hiveFor(sql, userId, { leaving: true });
  let down = 0;
  const goals = await sql<{ id: string; card: string | null; mask: string }>`
    SELECT id, card, mask FROM buzzy_advocate_goals WHERE user_id = ${userId} AND mask IS NOT NULL`;
  for (const g of goals) {
    const mask = openMask(g.mask);
    if (mask && !(await takeCardDown(hive, mask, g.card))) continue;
    if (g.card) down += 1;
    // If they come back soon, none of these goes up again before some days are over, each at another time.
    await sql`UPDATE buzzy_advocate_goals SET card = NULL, mask = NULL, next_at = ${nothingWaits() ? null : later(REST_AGAIN)}, updated_at = now() WHERE id = ${g.id} AND user_id = ${userId}`;
  }
  const talks = await sql<{ id: string; mask: string; approval_id: string | null }>`SELECT id, mask, approval_id FROM buzzy_advocate_talks WHERE user_id = ${userId} AND state IN ('talking', 'asking')`;
  await takeBack(sql, userId, talks.map((t) => t.approval_id), "That talk is over, so there is nothing to answer any more.");
  for (const t of talks) {
    const mask = openMask(t.mask);
    if (mask) {
      try {
        const id = t.id.startsWith("new_") ? (await hive.mine(mask)).talks[0]?.id : t.id;
        if (id) await hive.close(mask, id);
      } catch (e) {
        if (!(e instanceof HiveNo)) throw e;
        if (!GONE.has(e.code)) continue;
      }
    }
    down += 1;
    await sql`
      UPDATE buzzy_advocate_talks SET state = 'closed', outcome = 'BeeZilla left the Hive.', updated_at = now() WHERE id = ${t.id} AND user_id = ${userId}`;
  }
  return down;
}

export { HiveNo, NOTE_VALUES, nothingWaits, type HiveClient, type Mask, type PublicKey, type Token };
