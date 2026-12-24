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
 * And quietly: notes earned on the Hive go to the wallet at a random later moment, together with
 * whatever else is there, because "12 Honey Drops were paid" and "12 Honey Drops came in" a second
 * later would say who sold.
 */
import { randomBytes, randomInt } from "node:crypto";
import type { Sql } from "@/lib/db";
import {
  HIVE_BASE, HiveClient, HiveNo, NOTE_VALUES, counterHere, doorHere, doorTo, firstHoney, honeyIn, newMask, notesFor,
  type Answer, type CounterDoor, type Mask, type PublicKey, type Resumable, type Talk, type Token,
} from "@/lib/hive/public";
import { takeBack } from "./approvals";
import { cloudUrl, isLocalRuntime } from "./cloudSync";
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

export function hiveFor(sql: Sql, userId: string): HiveClient {
  const at = hiveAddress();
  return at ? new HiveClient(doorTo(at + HIVE_BASE), counterAt(at, () => computerKey(sql, userId))) : new HiveClient(doorHere(sql), counterHere(sql, userId));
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
async function swapIn(sql: Sql, userId: string, gone: string, notes: Array<{ token: Token; worth: number }>, why: NoteWhy, waitMinutes = 0): Promise<void> {
  // The request is done and what it brought is kept in one step: never both, never neither.
  await sql.transaction!(async (tx) => {
    for (const n of notes) await put(tx, userId, "note", n.token, { worth: n.worth, why, waitMinutes });
    await drop(tx, userId, gone);
  });
}

// ── passes ───────────────────────────────────────────────────────────────

//
// A pass says nothing about who has it. WHEN it was given out does: "this account got passes" and, a
// second later, "a card went up" is a good guess at whose card it is, however blind the signature. So
// passes are fetched ahead, a batch at a time, in a moment when nothing is spent (stockPasses), and a
// new batch rests a while before the first of it is used.

const PASSES_AT_ONCE = 10;
const PASSES_LOW = 5;
/** Minutes after which a new batch has surely rested. */
export const REST_MOST = 7;
const restMinutes = () => (process.env.BZ_HIVE_BANK_AT_ONCE === "1" ? 0 : randomInt(2, REST_MOST));

/** Get a batch of passes when few are left. For a moment when none is being spent. Answers how many came in. */
export async function stockPasses(sql: Sql, userId: string, hive: HiveClient): Promise<number> {
  const had = await sql<{ n: number }>`
    SELECT count(*) AS n FROM buzzy_advocate_purse WHERE user_id = ${userId} AND kind = 'pass' AND created_at > now() - interval '25 days'`;
  if (Number(had[0]?.n ?? 0) >= PASSES_LOW) return 0;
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
const minutesLater = () => (process.env.BZ_HIVE_BANK_AT_ONCE === "1" ? 0 : randomInt(10, 360));

async function finish(sql: Sql, userId: string, hive: HiveClient, id: string, p: Pending): Promise<void> {
  if (p.type === "draw") return swapIn(sql, userId, id, worths(p.r, await hive.resumeDraw(p.r)), "float");
  if (p.type === "change") return swapIn(sql, userId, id, worths(p.r, await hive.resumeChange(p.r)), "float");
  if (p.type === "collect") return swapIn(sql, userId, id, worths(p.r, await hive.resumeCollect(p.mask, p.r)), p.why, minutesLater());
  if (p.type === "bank") { await hive.bankHoney(p.id, p.honey, p.why); await drop(sql, userId, id); return; }
  // A payment that may or may not have gone through: the talk knows. In a deal that was called off before the
  // payment got there, nothing is waiting for it and nothing is owed back, so the notes were never taken.
  let talk: Talk;
  try { ({ talk } = await hive.talk(p.mask, p.talk, 1_000_000)); } catch (e) {
    if (!(e instanceof HiveNo) || e.code !== "no_talk") throw e;
    // Forgotten there. Changing the notes for new ones shows whether they were used: used ones are refused.
    await hive.change(p.honey.map((n) => n.token), p.honey.map((n) => n.worth), async (r) => {
      await sql.transaction!(async (tx) => { await put(tx, userId, "pending", { type: "change", r } satisfies Pending); await drop(tx, userId, id); });
    }).catch((x) => { if (!(x instanceof HiveNo)) throw x; });
    return;
  }
  const d = talk.deal;
  const paid = d && (d.state === "void" ? d.owed > 0 : !(d.state === "open" && d.waitingFor.includes(talk.you)));
  if (paid) await drop(sql, userId, id);
  else await swapIn(sql, userId, id, p.honey, "float");
}
/** Refusals after which the same request can never work: nothing is waiting there any more. */
const OVER = new Set(["used_before", "collected", "nothing_owed", "honey_used", "no_talk", "not_enough_honey"]);
/** Finish every money request that was sent and never answered. */
export async function settleMoney(sql: Sql, userId: string, hive = hiveFor(sql, userId)): Promise<number> {
  const rows = await sql<{ id: string; sealed: string }>`
    SELECT id, sealed FROM buzzy_advocate_purse WHERE user_id = ${userId} AND kind = 'pending' ORDER BY created_at LIMIT 20`;
  let done = 0;
  for (const r of rows) {
    const p = open<Pending>(r.sealed);
    if (!p) { await drop(sql, userId, r.id); continue; }
    try { await finish(sql, userId, hive, r.id, p); done += 1; } catch (e) {
      if (e instanceof HiveNo && OVER.has(e.code) && p.type !== "pay") await drop(sql, userId, r.id);
      else if (!(e instanceof HiveNo)) throw e;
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

/** Get exactly `amount` in notes ready: from the purse, else out of the wallet (in a round amount, so the price isn't what was taken out). */
async function gather(sql: Sql, userId: string, hive: HiveClient, amount: number): Promise<Array<{ id: string; worth: number; token: Token }>> {
  const total = (n: Array<{ worth: number }>) => n.reduce((s, x) => s + x.worth, 0);
  let notes = await held(sql, userId);
  if (total(notes) < amount) {
    const need = amount - total(notes);
    const round = Math.ceil(need / 10) * 10;
    for (const drops of round === need ? [need] : [round, need]) {
      let pending = "";
      try {
        const got = await hive.drawHoney(drops, async (r) => { pending = await put(sql, userId, "pending", { type: "draw", r } satisfies Pending); });
        await swapIn(sql, userId, pending, got.map((token, i) => ({ token, worth: notesFor(drops)[i]! })), "float");
        break;
      } catch (e) {
        if (!(e instanceof HiveNo && e.code === "not_enough_honey")) throw e;
        if (pending) await drop(sql, userId, pending);
        if (drops === need) throw e;
      }
    }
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
      for (const n of from) await drop(tx, userId, n.id);
      return put(tx, userId, "pending", { type: "change", r } satisfies Pending);
    });
  });
  await swapIn(sql, userId, pending, got.map((token, i) => ({ token, worth: into[i]! })), "float");
  const now = exactly(await held(sql, userId), amount);
  if (!now) throw new HiveNo("no_change", "The exact amount couldn't be put together.", 0);
  return now;
}

/** Pay what was agreed in a talk. The notes leave the purse as 'pending' first and only go for good once the Hive has them. */
export async function payIn(sql: Sql, userId: string, hive: HiveClient, mask: Mask, talk: string, amount: number) {
  const notes = await gather(sql, userId, hive, amount);
  const pending = await sql.transaction!(async (tx) => {
    for (const n of notes) await drop(tx, userId, n.id);
    return put(tx, userId, "pending", { type: "pay", talk, mask, honey: notes.map(({ token, worth }) => ({ token, worth })) } satisfies Pending);
  });
  const out = await hive.putHoney(mask, talk, notes.map((n) => n.token));
  await drop(sql, userId, pending);
  return out;
}

/** Collect what a talk owes: earned, or given back. It goes to the wallet later (bankWhatIsDue). */
export async function collectFrom(sql: Sql, userId: string, hive: HiveClient, mask: Mask, talk: string, owed: number, why: "sale" | "back"): Promise<void> {
  let pending = "";
  const amounts = notesFor(owed);
  const got = await hive.collect(mask, talk, owed, async (r) => { pending = await put(sql, userId, "pending", { type: "collect", talk, mask, r, why } satisfies Pending); });
  await swapIn(sql, userId, pending, got.map((token, i) => ({ token, worth: amounts[i]! })), why, minutesLater());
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
      for (const r of rows) await drop(tx, userId, r.id);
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

/** Take down everything of a person's on the Hive: on Lockdown, and before an account is deleted. Best effort: a card that can't be reached runs out by itself. */
export async function leaveTheHive(sql: Sql, userId: string): Promise<number> {
  const hive = hiveFor(sql, userId);
  let down = 0;
  const goals = await sql<{ id: string; card: string; mask: string }>`
    SELECT id, card, mask FROM buzzy_advocate_goals WHERE user_id = ${userId} AND card IS NOT NULL AND mask IS NOT NULL`;
  for (const g of goals) {
    const mask = openMask(g.mask);
    if (!mask) continue;
    try { await hive.takeDown(mask, g.card); down += 1; } catch (e) { if (!(e instanceof HiveNo)) throw e; }
    await sql`UPDATE buzzy_advocate_goals SET card = NULL, updated_at = now() WHERE id = ${g.id} AND user_id = ${userId}`;
  }
  const talks = await sql<{ id: string; mask: string; approval_id: string | null }>`SELECT id, mask, approval_id FROM buzzy_advocate_talks WHERE user_id = ${userId} AND state IN ('talking', 'asking')`;
  await takeBack(sql, userId, talks.map((t) => t.approval_id), "That talk is over, so there is nothing to answer any more.");
  for (const t of talks) {
    const mask = openMask(t.mask);
    if (mask) try { await hive.close(mask, t.id); } catch (e) { if (!(e instanceof HiveNo)) throw e; }
    await sql`UPDATE buzzy_advocate_talks SET state = 'closed', updated_at = now() WHERE id = ${t.id} AND user_id = ${userId}`;
  }
  return down;
}

export { HiveNo, NOTE_VALUES, type HiveClient, type Mask, type PublicKey, type Token };
