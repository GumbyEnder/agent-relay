/**
 * The counter: the one door of the Hive that knows accounts, and the one that never sees the Hive.
 *
 * Here an account gets its passes for the day, takes Honey Drops out of its wallet as notes, and
 * puts notes back in. Everything handed out is signed blind (blind.ts): the counter sees "this
 * account got ten passes" or "took out 40 Honey Drops" and cannot tell, now or later, which card,
 * talk or trade they went to. The Hive's other door (server.ts) sees the passes and the notes and
 * cannot tell whose they were. Nothing joins the two: scripts/test-sweep-hive.ts holds the schema to that.
 *
 * Who the account is has been settled before this is called: the website's own session, a linked
 * computer's key or an outside agent's Hive key (buzzy/hiveCounter.nitro.ts).
 */
import { createHash } from "node:crypto";
import type { Sql } from "@/lib/db";
import { ensureWallet, grant, type Q } from "@/lib/wallet/wallet";
import { HONEY_OFF_NO, honeyMost, honeyOn } from "./honeySwitch";
import { publicKeys, signAll, worthAsked } from "./keys";
import { LIMITS, notesFor, type Token } from "./protocol";
import { Refused, checkBlinded, inOne, refuse, spend, type HiveReply } from "./server";

const reply = (status: number, body: Record<string, unknown>): HiveReply => ({ status, body });
const asJson = <T>(v: unknown): T => (typeof v === "string" ? JSON.parse(v) : v) as T;
const MOVE_RE = /^[A-Za-z0-9_-]{16,64}$/;
async function answered(fn: () => Promise<HiveReply>): Promise<HiveReply> {
  try { return await fn(); } catch (e) {
    if (e instanceof Refused) return e.answer;
    throw e;
  }
}

/**
 * Sign today's passes for an account: at most `LIMITS.passesPerDay` in a day. `for: "report"` in the body asks
 * for the other kind, one a day and two a week, which is only good for saying that something is wrong with a card.
 * `for: "checkup"` is the third: one a week, for a check-up (checkup.ts).
 */
export async function givePasses(sql: Sql, account: string, body: Record<string, unknown>): Promise<HiveReply> {
  if (body.for === "report") return giveReportPass(sql, account, body);
  if (body.for === "checkup") return giveCheckupPass(sql, account, body);
  if (body.for !== undefined && body.for !== "pass") return reply(400, { ok: false, code: "bad_request", error: "Passes are for \"pass\", for \"report\" or for \"checkup\"." });
  return answered(async () => {
    const asked = checkBlinded(body.blinded, LIMITS.passesAtOnce);
    if (!asked) return refuse(400, "bad_request", `Send up to ${LIMITS.passesAtOnce} wrapped numbers to be signed.`);
    // The keys are made outside the transaction (a new one takes a moment).
    await publicKeys(sql);
    return inOne(sql, async (tx) => {
      const given = await tx<{ passes: number }>`
        INSERT INTO hive_passes_given (account, passes) VALUES (${account}, ${asked.length})
        ON CONFLICT (account, day, kind) DO UPDATE SET passes = hive_passes_given.passes + EXCLUDED.passes
        RETURNING passes`;
      const used = Number(given[0]!.passes);
      if (used > LIMITS.passesPerDay) refuse(429, "no_passes_left", `That is all the passes for today (${LIMITS.passesPerDay}). There are new ones tomorrow.`);
      const made = await signAll(tx, "pass", asked);
      if (!made) refuse(400, "bad_request", "One of those can't be signed. Ask for the keys again.");
      return reply(200, { ok: true, signed: made!.signed, left: LIMITS.passesPerDay - used });
    });
  });
}
async function giveReportPass(sql: Sql, account: string, body: Record<string, unknown>): Promise<HiveReply> {
  return answered(async () => {
    const asked = checkBlinded(body.blinded, LIMITS.reportPassesPerDay);
    if (!asked) return refuse(400, "bad_request", "Send one wrapped number to be signed: there is one report pass a day.");
    await publicKeys(sql);
    return inOne(sql, async (tx) => {
      const given = await tx<{ passes: number }>`
        INSERT INTO hive_passes_given (account, kind, passes) VALUES (${account}, 'report', ${asked.length})
        ON CONFLICT (account, day, kind) DO UPDATE SET passes = hive_passes_given.passes + EXCLUDED.passes
        RETURNING passes`;
      const today = Number(given[0]!.passes);
      // The same week as the key's (keys.ts), Monday to Sunday.
      const week = Number((await tx<{ n: number }>`
        SELECT COALESCE(sum(passes), 0) AS n FROM hive_passes_given
        WHERE account = ${account} AND kind = 'report' AND day >= date_trunc('week', now() AT TIME ZONE 'UTC')::date`)[0]!.n);
      if (week > LIMITS.reportPassesPerWeek) refuse(429, "no_reports_left", `That is all the reports for this week (${LIMITS.reportPassesPerWeek}). There are new ones on Monday.`);
      if (today > LIMITS.reportPassesPerDay) refuse(429, "no_reports_left", "There is one report a day. You can report again tomorrow.");
      const made = await signAll(tx, "report", asked);
      if (!made) refuse(400, "bad_request", "That can't be signed. Ask for the keys again.");
      return reply(200, { ok: true, signed: made!.signed, left: LIMITS.reportPassesPerWeek - week });
    });
  });
}

async function giveCheckupPass(sql: Sql, account: string, body: Record<string, unknown>): Promise<HiveReply> {
  return answered(async () => {
    const asked = checkBlinded(body.blinded, LIMITS.checkupPassesPerWeek);
    if (!asked) return refuse(400, "bad_request", "Send one wrapped number to be signed: there is one check-up a week.");
    await publicKeys(sql);
    return inOne(sql, async (tx) => {
      await tx`
        INSERT INTO hive_passes_given (account, kind, passes) VALUES (${account}, 'checkup', ${asked.length})
        ON CONFLICT (account, day, kind) DO UPDATE SET passes = hive_passes_given.passes + EXCLUDED.passes`;
      const week = Number((await tx<{ n: number }>`
        SELECT COALESCE(sum(passes), 0) AS n FROM hive_passes_given
        WHERE account = ${account} AND kind = 'checkup' AND day >= date_trunc('week', now() AT TIME ZONE 'UTC')::date`)[0]!.n);
      if (week > LIMITS.checkupPassesPerWeek) refuse(429, "no_checkups_left", "There is one check-up a week. There is a new one on Monday.");
      const made = await signAll(tx, "checkup", asked);
      if (!made) refuse(400, "bad_request", "That can't be signed. Ask for the keys again.");
      return reply(200, { ok: true, signed: made!.signed, left: LIMITS.checkupPassesPerWeek - week });
    });
  });
}

/** Every move leaves used numbers that are remembered for years, so an account has only so many a day. What was refused can be sent again tomorrow. */
async function roomForAMove(tx: Sql, account: string): Promise<void> {
  const [today] = await tx<{ n: number }>`SELECT count(*) AS n FROM hive_honey_moves WHERE account = ${account} AND day = CURRENT_DATE`;
  if (Number(today!.n) >= LIMITS.movesPerDay) refuse(429, "enough_today", "Honey Drops went in and out often enough for today. It goes on tomorrow, and nothing is lost.");
}

/**
 * Take Honey Drops out of an account's wallet as notes. `id` is made by the one asking: the same
 * request sent twice gets the same answer and pays once. `key`: which key for another agent asks, when one does. It
 * is kept with the answer, which is there for as long as it is counted (hiveSweep).
 */
export async function drawHoney(sql: Sql, account: string, body: Record<string, unknown>, key: string | null = null): Promise<HiveReply> {
  return answered(async () => {
    const id = String(body.id ?? "");
    const asked = checkBlinded(body.blinded, 60);
    if (!MOVE_RE.test(id) || !asked) return refuse(400, "bad_request", "Send an id and the wrapped numbers to be signed.");
    await publicKeys(sql);
    return inOne(sql, async (tx) => {
      const q: Q = (text, params) => tx.query(text, params ?? []);
      // The wallet first, then the look at what was done before: the same request sent again while the first
      // one is still at work waits here and finds its answer, instead of hearing "used before" and giving
      // Honey Drops up that did leave the wallet.
      await ensureWallet(q, account);
      const wallet = await tx.query<{ balance: number }>(`SELECT balance FROM ar_wallet WHERE user_id = $1 FOR UPDATE`, [account]);
      const had = await tx<{ account: string; way: string; answer: unknown }>`SELECT account, way, answer FROM hive_honey_moves WHERE id = ${id}`;
      if (had[0]) {
        if (had[0].account !== account || had[0].way !== "out" || !had[0].answer) refuse(409, "used_before", "That id was used before.");
        const { signed, drops } = asJson<{ signed: string[]; drops: number }>(had[0]!.answer);
        return reply(200, { ok: true, again: true, signed, drops });
      }
      // After the look at what was done before: Honey Drops that did leave the wallet are still answered for.
      if (!honeyOn()) refuse(403, "honey_off", HONEY_OFF_NO);
      await roomForAMove(tx, account);
      const drops = await worthAsked(tx, "honey", asked) ?? refuse(400, "bad_request", "One of those can't be signed. Ask for the keys again.");
      if (drops > LIMITS.honey) refuse(400, "too_much", `At most ${LIMITS.honey} Honey Drops at once.`);
      const balance = Number(wallet[0]?.balance ?? 0);
      if (balance < drops) refuse(402, "not_enough_honey", `You have ${balance} Honey Drops. This needs ${drops}.`, { balance });
      // The wallet's row is held, so two at the same moment can't get past this together.
      const most = honeyMost();
      const [out] = await tx<{ today: number; month: number; key: number }>`
        SELECT COALESCE(sum(drops) FILTER (WHERE day = CURRENT_DATE), 0) AS today, COALESCE(sum(drops), 0) AS month,
          COALESCE(sum(drops) FILTER (WHERE answer->>'key' = ${key}::text), 0) AS key
        FROM hive_honey_moves WHERE account = ${account} AND way = 'out' AND day > CURRENT_DATE - 30`;
      if (key && Number(out!.key) + drops > most.key) refuse(429, "honey_month_over", `This key can take out at most ${most.key} Honey Drops in 30 days. It was ${Number(out!.key)}, and this needs ${drops}.`);
      if (Number(out!.today) + drops > most.day) refuse(429, "honey_day_over", `At most ${most.day} Honey Drops can go to the Hive in a day. Today it was ${Number(out!.today)}, and this needs ${drops}.`);
      if (Number(out!.month) + drops > most.month) refuse(429, "honey_month_over", `At most ${most.month} Honey Drops can go to the Hive in 30 days. It was ${Number(out!.month)}, and this needs ${drops}.`);
      const made = await signAll(tx, "honey", asked);
      if (!made) refuse(400, "bad_request", "One of those can't be signed. Ask for the keys again.");
      const paid = await grant(q, { userId: account, amount: -drops, reason: "purchase", ref: "hive", idempotencyKey: "hive-out:" + id, toTheHour: true });
      if (!paid.applied) refuse(409, "used_before", "That id was used before.");
      const answer = { signed: made!.signed, drops };
      await tx`INSERT INTO hive_honey_moves (id, account, way, drops, answer) VALUES (${id}, ${account}, 'out', ${drops}, ${JSON.stringify(key ? { ...answer, key } : answer)}::jsonb)`;
      return reply(200, { ok: true, ...answer, balance: paid.balance });
    });
  });
}

/**
 * Put notes back into an account's wallet. `why` is what the person's own list says: they sold
 * something, or got their own Honey Drops back. The counter cannot check it and does not need to:
 * it changes nobody's amount.
 *
 * Switched off, this door stays open for notes that are out already: they left somebody's wallet or were earned
 * before, and refusing them would throw them away. No new ones are made then (drawHoney), so it runs dry. Where
 * none ever left a wallet there is nothing to put back.
 */
export async function bankHoney(sql: Sql, account: string, body: Record<string, unknown>): Promise<HiveReply> {
  return answered(async () => {
    const id = String(body.id ?? "");
    if (!MOVE_RE.test(id)) return refuse(400, "bad_request", "Send an id and the notes.");
    return inOne(sql, async (tx) => {
      const q: Q = (text, params) => tx.query(text, params ?? []);
      const same = createHash("sha256").update(JSON.stringify(body.honey ?? null)).digest("base64url");
      const had = await tx<{ account: string; way: string; drops: number; answer: unknown }>`SELECT account, way, drops, answer FROM hive_honey_moves WHERE id = ${id}`;
      if (had[0]) {
        // "Done already" is only true for the same notes: anything else would be thrown away as banked.
        const before = had[0].answer ? asJson<{ same?: string }>(had[0].answer).same : undefined;
        if (had[0].account !== account || had[0].way !== "in" || (before && before !== same)) refuse(409, "used_before", "That id was used before.");
        const now = await tx.query<{ balance: number }>(`SELECT balance FROM ar_wallet WHERE user_id = $1`, [account]);
        return reply(200, { ok: true, again: true, drops: Number(had[0]!.drops), balance: Number(now[0]?.balance ?? 0) });
      }
      if (!honeyOn() && !(await tx`SELECT 1 FROM hive_honey_moves WHERE way = 'out' LIMIT 1`).length) refuse(403, "honey_off", HONEY_OFF_NO);
      await roomForAMove(tx, account);
      const drops = await spend(tx, "honey", body.honey as Token[]);
      const got = await grant(q, {
        userId: account, amount: drops, reason: body.why === "sale" ? "sale" : "refund", ref: "hive", idempotencyKey: "hive-in:" + id, toTheHour: true,
      });
      if (!got.applied) refuse(409, "used_before", "That id was used before.");
      await tx`INSERT INTO hive_honey_moves (id, account, way, drops, answer) VALUES (${id}, ${account}, 'in', ${drops}, ${JSON.stringify({ same })}::jsonb)`;
      return reply(200, { ok: true, drops, balance: got.balance });
    });
  });
}

/**
 * The first Honey Drops: with none in anyone's wallet nobody can buy and nobody can sell. Given once
 * per account, the first time it joins the Hive. BZ_HIVE_FIRST_HONEY sets the amount (0 turns it off). While Honey
 * Drops are switched off nobody gets any; whoever joined in that time gets them the first time after.
 */
export const FIRST_HONEY = 100;
export async function firstHoney(sql: Sql, account: string, env: Record<string, string | undefined> = process.env): Promise<{ given: number; balance: number }> {
  const raw = (env.BZ_HIVE_FIRST_HONEY ?? "").trim();
  const amount = !honeyOn(env) ? 0 : raw === "" ? FIRST_HONEY : Math.min(LIMITS.honey, Math.max(0, Math.trunc(Number(raw)) || 0));
  const q: Q = (text, params) => sql.query(text, params ?? []);
  if (!amount) return { given: 0, balance: await ensureWallet(q, account) };
  const give = () => grant(q, { userId: account, amount, reason: "grant", ref: "hive-welcome", idempotencyKey: "hive-first:" + account });
  // Two first visits at the same moment (a page and the worker): the ledger takes one, and the other looks again.
  const r = await give().catch((e: { code?: string }) => { if (e?.code !== "23505" && !/duplicate key/.test(String(e))) throw e; return give(); });
  return { given: r.applied ? amount : 0, balance: r.balance };
}

/** How many ordinary passes an account can still get today. */
export async function passesLeft(sql: Sql, account: string): Promise<number> {
  const rows = await sql<{ passes: number }>`SELECT passes FROM hive_passes_given WHERE account = ${account} AND day = CURRENT_DATE AND kind = 'pass'`;
  return Math.max(0, LIMITS.passesPerDay - Number(rows[0]?.passes ?? 0));
}

/** What a wallet holds, for the person's own page. */
export async function honeyIn(sql: Sql, account: string): Promise<number> {
  const rows = await sql.query<{ balance: number }>(`SELECT balance FROM ar_wallet WHERE user_id = $1`, [account]);
  return Number(rows[0]?.balance ?? 0);
}
export { notesFor };
