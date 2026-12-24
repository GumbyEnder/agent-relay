/**
 * CR-67 (#745) — the per-user usage ledger.
 *
 * One append-only, numbers-only row per model call, written from ONE place: the
 * wrapped gateway calls in `llm.ts` (buffered and streaming, the ladder's retries
 * and fallbacks, the tool follow-ups, and every side call — slot extraction, the
 * interview question, the read-aloud). Those lanes all return through
 * `chatCompletionFull` / `chatCompletionStream`, so wrapping those two is what makes
 * "counted exactly once" a property of the code rather than a habit of each caller.
 *
 * Three things this module refuses to do:
 *
 *   1. **Fail a turn.** `recordModelCall` is awaited (so a test can read the row it
 *      just wrote) but never throws: a ledger that can break a reply has made the
 *      product worse than having no ledger. A failed write is logged once per
 *      message and the turn continues.
 *   2. **Guess.** A call whose gateway reported no usage writes NULL tokens and NULL
 *      cost — "unknown" is not "free" (pricing.ts costOf refuses a missing usage too).
 *      NULL means unknown everywhere in this table.
 *   3. **Store words.** The inputs here are counts, model ids, ids and timestamps. No
 *      message text, prompt, file or password has a column to live in, so no caller
 *      can cause one to be kept by passing it.
 *
 * The turn's identity comes from `withUsageTurn` (builder: `server.ts` chatLoop wraps
 * the whole turn in it, so side calls inherit it without plumbing). A model call made
 * outside any turn (a script, a job with no account) writes nothing: a ledger row with
 * no account is a row nobody owns, and `user_id` is NOT NULL to say so.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";
import { costOf } from "./pricing";

/** The four states a call can be in. A capability use reuses `ok`/`error`. */
export type UsageStatus = "ok" | "error" | "aborted" | "fallback";

/** A model call, or a capability use joined in from the older bz_usage ledger. */
export type UsageKind = "model_call" | "capability_use";

/** Who is spending, and on which turn. `turnId` is minted by the caller of the turn. */
export interface UsageTurn {
  userId: string;
  turnId: string;
  sessionId?: string | null;
  jobId?: string | null;
}

interface TurnStore {
  turn: UsageTurn;
  /** Calls made so far this turn — the (turn_id, call_index, attempt) idempotency key. */
  calls: number;
}

const turnStore = new AsyncLocalStorage<TurnStore>();

/** Warned-once flags: a missing DB (a script, a migration-time import) must not spam. */
const warned = new Set<string>();
const warnOnce = (key: string, message: string) => {
  if (warned.has(key)) return;
  warned.add(key);
  console.warn(message);
};

/** A fresh turn id. A uuid now; when buzzy_turns (#769) lands its id is this same value. */
export function newTurnId(): string {
  return randomUUID();
}

/**
 * Run `fn` as one turn. Every model call inside it inherits the person, turn,
 * session and job — including the side calls the turn makes for itself, which is
 * the whole reason this is an AsyncLocalStorage and not a parameter.
 *
 * Nesting keeps the OUTER turn: a job run started inside a chat turn is still that
 * turn's spend, not a second one.
 */
export function withUsageTurn<T>(turn: UsageTurn, fn: () => Promise<T>): Promise<T> {
  if (turnStore.getStore()) return fn();
  const settled: UsageTurn = {
    userId: turn.userId,
    turnId: (turn.turnId ?? "").trim() || newTurnId(),
    sessionId: turn.sessionId ?? null,
    jobId: turn.jobId ?? null,
  };
  return turnStore.run({ turn: settled, calls: 0 }, fn);
}

/**
 * Run `fn` as a turn of its own, even when it was woken from inside someone's turn: what BeeZilla
 * does by itself (advocateShare.ts) is booked to the person it does it for, never to whoever's turn
 * happened to wake it.
 */
export function asOwnTurn<T>(turn: UsageTurn, fn: () => Promise<T>): Promise<T> {
  return turnStore.exit(() => withUsageTurn(turn, fn));
}

/** The turn in flight, or null outside one. Read by server.ts to stamp the cost row. */
export function currentUsageTurn(): UsageTurn | null {
  return turnStore.getStore()?.turn ?? null;
}

/** One attempt the ladder burned, with the model that burned it (llm.ts CallUsage). */
export interface AttemptUsage {
  model: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens?: number };
}

/** What one logical gateway call burned, as llm.ts already reports it (CallLedger). */
export interface CallBurn {
  entries: AttemptUsage[];
  /** Attempts that ran and reported no usage. Unknown is not zero. */
  unreported: number;
}

export interface RecordModelCallInput {
  /** What the call burned: the ladder's dropped attempts, then the one that answered. */
  ledger: CallBurn;
  /** The model that answered, or the model that was asked when nothing answered. */
  model?: string | null;
  /** The call's outcome. `ok` also covers "answered on a fallback" (see `status` below). */
  status: "ok" | "error" | "aborted";
  /** For a capability use recorded through this path (unused today; kept explicit). */
  scope?: string | null;
  /** A related Honey movement, when there is one. */
  walletEntryId?: number | null;
}

/** A row as this module writes it, before it is SQL. */
interface PlannedRow {
  model: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  costUsd: number | null;
  status: UsageStatus;
  attempt: number;
}

/**
 * The rows one call writes: each attempt that reported usage gets its own row (so the
 * attempt column means what it says and tokens reconcile with the turn's own totals),
 * and an attempt that reported nothing gets a NULL-token row rather than a zero — the
 * provider's silence is recorded as silence.
 */
async function planRows(input: RecordModelCallInput): Promise<PlannedRow[]> {
  const { entries, unreported } = input.ledger;
  const rows: PlannedRow[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const e = entries[i]!;
    const last = i === entries.length - 1;
    // The attempt that answered is the last entry. Anything before it failed and was
    // retried; a call that had to retry (or move down the ladder) is a `fallback`.
    const status: UsageStatus =
      input.status === "ok" ? (last ? (entries.length > 1 ? "fallback" : "ok") : "error") : input.status;
    rows.push({
      model: e.model || null,
      promptTokens: Number.isFinite(e.usage.promptTokens) ? e.usage.promptTokens : null,
      completionTokens: Number.isFinite(e.usage.completionTokens) ? e.usage.completionTokens : null,
      costUsd: null,
      status,
      attempt: i,
    });
  }
  // The provider ran the call and sent no usage frame. Recorded, never priced.
  for (let u = 0; u < Math.max(0, unreported); u += 1) {
    rows.push({
      model: null,
      promptTokens: null,
      completionTokens: null,
      costUsd: null,
      status: input.status === "ok" ? "ok" : input.status,
      attempt: entries.length + u,
    });
  }
  // Nothing was learned about this call at all: a 4xx, a transport error, a cancel.
  if (rows.length === 0) {
    rows.push({
      model: input.model ?? null,
      promptTokens: null,
      completionTokens: null,
      costUsd: null,
      status: input.status,
      attempt: 0,
    });
  }
  for (const row of rows) {
    if (row.promptTokens === null || row.completionTokens === null) continue;
    row.costUsd = await costOf(row.model ?? input.model ?? "", row.promptTokens, row.completionTokens).catch(() => null);
  }
  return rows;
}

/**
 * Write one model call to the ledger. Called from llm.ts once per logical gateway
 * call — the single choke point.
 *
 * Never throws, never blocks a reply on a failure, and never writes without a turn
 * (no account = no row). Idempotent by (turn_id, call_index, attempt): a resent
 * request cannot count one call twice.
 */
export async function recordModelCall(input: RecordModelCallInput): Promise<void> {
  const store = turnStore.getStore();
  if (!store) {
    warnOnce(
      "no-turn",
      "[buzzy/usage-ledger] a model call ran outside any turn — not counted (no account to count it against)",
    );
    return;
  }
  const callIndex = store.calls;
  store.calls += 1;
  try {
    const rows = await planRows(input);
    // Loaded here, not at the top: llm.ts imports this file, and reading the agent or brain
    // helpers that call llm.ts must not start a database (BZ007).
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    const values: unknown[] = [];
    // 13 bound values per row; `kind` is the literal 'model_call'.
    const tuples = rows.map((row, i) => {
      const b = i * 13;
      const at = Array.from({ length: 13 }, (_, k) => `$${b + k + 1}`);
      values.push(
        store.turn.userId,
        store.turn.turnId,
        store.turn.sessionId ?? null,
        store.turn.jobId ?? null,
        row.model,
        row.promptTokens,
        row.completionTokens,
        row.costUsd,
        input.scope ?? null,
        row.status,
        row.attempt,
        callIndex,
        input.walletEntryId ?? null,
      );
      return `(${at[0]}, ${at[1]}, ${at[2]}, ${at[3]}, 'model_call', ${at[4]}, ${at[5]}, ${at[6]}, ${at[7]}, ${at[8]}, ${at[9]}, ${at[10]}, ${at[11]}, ${at[12]})`;
    });
    await sql.query(
      `INSERT INTO bz_usage_ledger
         (user_id, turn_id, session_id, job_id, kind, model,
          prompt_tokens, completion_tokens, cost_usd, scope, status, attempt, call_index,
          wallet_entry_id)
       VALUES ${tuples.join(", ")}
       ON CONFLICT (turn_id, call_index, attempt) DO NOTHING`,
      values,
    );
  } catch (err) {
    warnOnce(
      `write:${err instanceof Error ? err.message : String(err)}`,
      `[buzzy/usage-ledger] could not record a model call: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/**
 * The person's own AI provider said the limit was reached. Kept on their share (advocateShare.ts), so that
 * BeeZilla doesn't go on spending by itself what they have run out of. `whole`: the plan, and not only this
 * minute or day. Nothing happens for somebody who never chose a share. Never throws.
 */
export async function noteOwnLimit(whole: boolean): Promise<void> {
  const userId = turnStore.getStore()?.turn.userId;
  if (!userId) return;
  try {
    const { getSql } = await import("@/lib/db");
    const sql = await getSql();
    await sql`UPDATE buzzy_advocate SET limited_at = now(), limited_whole = ${whole} WHERE user_id = ${userId}`;
  } catch (err) {
    warnOnce("own-limit", `[buzzy/usage-ledger] could not note a provider's limit: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** A row as the person's own screen sees it. Numbers and ids, never words. */
export interface UsageEntry {
  id: string;
  occurred_at: string;
  day: string;
  kind: UsageKind;
  model: string | null;
  scope: string | null;
  status: UsageStatus;
  attempt: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  total_tokens: number | null;
  /** Capability uses are measured in units (requests, seconds), not tokens. */
  units: number | null;
  cost_usd: number | null;
  turn_id: string | null;
  session_id: string | null;
  job_id: string | null;
  wallet_entry_id: number | null;
}

export interface UsageTotals {
  model_calls: number;
  capability_uses: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number | null;
  errors: number;
  fallbacks: number;
  /** Days whose cost could not be priced (`cost_usd` NULL) — the total excludes them. */
  unpriced_rows: number;
}

export interface UsageDay extends UsageTotals {
  day: string;
}

export interface UsageHistory {
  from: string | null;
  to: string | null;
  limit: number;
  offset: number;
  entries: UsageEntry[];
  days: UsageDay[];
  totals: UsageTotals;
}

export interface UsageWindow {
  /** ISO date or timestamp. Inclusive. */
  from?: string | null;
  /** ISO date or timestamp. Exclusive end when a bare date is given. */
  to?: string | null;
  limit?: number;
  offset?: number;
}

/** Guard rails, not policy: the screen asks for a page, the export asks for more. */
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 5000;

/**
 * The person's own history: model calls from the ledger joined with capability uses
 * from bz_usage (0051), which is the ledger the quotas already read. Joining them here
 * rather than duplicating them at write time keeps one source per kind.
 *
 * Newest first, with per-day totals computed over the WHOLE window (not over the page),
 * so a day's total never depends on how far someone scrolled. `$1` is ALWAYS the
 * caller's own id — there is no parameter that can ask for someone else's rows.
 */
export async function myUsageHistory(sql: Sql, userId: string, w: UsageWindow = {}): Promise<UsageHistory> {
  const limit = Math.min(Math.max(1, Math.trunc(w.limit ?? DEFAULT_LIMIT)), MAX_LIMIT);
  const offset = Math.max(0, Math.trunc(w.offset ?? 0));
  const from = (w.from ?? "").trim() || null;
  const to = (w.to ?? "").trim() || null;

  // One shape, two sources. Capability uses carry units where model calls carry
  // tokens; a status outside the ledger's four values (a quota refusal) reads as an
  // error here, because the ledger's vocabulary is what the screen renders.
  const union = `
    SELECT 'model_call'::text AS kind,
           l.id::text AS id,
           l.occurred_at AS occurred_at,
           (l.occurred_at AT TIME ZONE 'UTC')::date AS day,
           l.model AS model,
           l.scope AS scope,
           l.status AS status,
           l.attempt AS attempt,
           l.prompt_tokens::float8 AS prompt_tokens,
           l.completion_tokens::float8 AS completion_tokens,
           NULL::float8 AS units,
           l.cost_usd AS cost_usd,
           l.turn_id AS turn_id,
           l.session_id AS session_id,
           l.job_id AS job_id,
           l.wallet_entry_id::text AS wallet_entry_id
      FROM bz_usage_ledger l
     WHERE l.user_id = $1
    UNION ALL
    SELECT 'capability_use'::text AS kind,
           u.id::text AS id,
           u.created_at AS occurred_at,
           (u.created_at AT TIME ZONE 'UTC')::date AS day,
           u.model AS model,
           u.scope AS scope,
           CASE WHEN u.status = 'ok' THEN 'ok' ELSE 'error' END AS status,
           0 AS attempt,
           NULL::float8 AS prompt_tokens,
           NULL::float8 AS completion_tokens,
           u.units::float8 AS units,
           -- 0099: bz_usage carries the price the meter counted for the piece (the
           -- video book records spentDollars' per-piece amount here). NULL stays
           -- NULL — unknown, never free — and the day totals sum it like any cost.
           -- A bot-to-bot completion (BZ007 keeps it here for the quota and the monthly
           -- cap) already has its price on its model_call row: counted once.
           -- What BeeZilla does by itself ('advocate') is kept the same way, for the same reason.
           CASE WHEN u.code IN ('ask_bzilla', 'ask_agent', 'advocate') THEN NULL ELSE u.cost_usd::float8 END AS cost_usd,
           NULL AS turn_id,
           NULL AS session_id,
           NULL AS job_id,
           NULL AS wallet_entry_id
      FROM bz_usage u
     WHERE u.user_id = $1
  `;
  const between = `($2::timestamptz IS NULL OR occurred_at >= $2::timestamptz)
               AND ($3::timestamptz IS NULL OR occurred_at < $3::timestamptz)`;

  const entries = await sql.query<Record<string, unknown>>(
    `SELECT * FROM (${union}) t
      WHERE ${between}
      ORDER BY occurred_at DESC, kind ASC, id DESC
      LIMIT $4::int OFFSET $5::int`,
    [userId, from, to, limit, offset],
  );

  const days = await sql.query<Record<string, unknown>>(
    `SELECT day,
            count(*) FILTER (WHERE kind = 'model_call')::int AS model_calls,
            count(*) FILTER (WHERE kind = 'capability_use')::int AS capability_uses,
            coalesce(sum(prompt_tokens), 0)::float8 AS prompt_tokens,
            coalesce(sum(completion_tokens), 0)::float8 AS completion_tokens,
            sum(cost_usd)::float8 AS cost_usd,
            count(*) FILTER (WHERE status = 'error')::int AS errors,
            count(*) FILTER (WHERE status = 'fallback')::int AS fallbacks,
            count(*) FILTER (WHERE kind = 'model_call' AND cost_usd IS NULL)::int AS unpriced_rows
       FROM (${union}) t
      WHERE ${between}
      GROUP BY day
      ORDER BY day DESC`,
    [userId, from, to],
  );

  const shape = (r: Record<string, unknown>): UsageEntry => {
    const prompt = r.prompt_tokens === null || r.prompt_tokens === undefined ? null : Number(r.prompt_tokens);
    const completion = r.completion_tokens === null || r.completion_tokens === undefined ? null : Number(r.completion_tokens);
    return {
      id: String(r.id),
      occurred_at: String(r.occurred_at),
      day: typeof r.day === "string" ? r.day.slice(0, 10) : String(r.day).slice(0, 10),
      kind: r.kind === "capability_use" ? "capability_use" : "model_call",
      model: (r.model as string | null) ?? null,
      scope: (r.scope as string | null) ?? null,
      status: (r.status as UsageStatus) ?? "error",
      attempt: Number(r.attempt ?? 0),
      prompt_tokens: prompt,
      completion_tokens: completion,
      total_tokens: prompt === null && completion === null ? null : (prompt ?? 0) + (completion ?? 0),
      units: r.units === null || r.units === undefined ? null : Number(r.units),
      cost_usd: r.cost_usd === null || r.cost_usd === undefined ? null : Number(r.cost_usd),
      turn_id: (r.turn_id as string | null) ?? null,
      session_id: (r.session_id as string | null) ?? null,
      job_id: (r.job_id as string | null) ?? null,
      wallet_entry_id: r.wallet_entry_id === null || r.wallet_entry_id === undefined ? null : Number(r.wallet_entry_id),
    };
  };

  const dayRows: UsageDay[] = days.map((r) => ({
    day: typeof r.day === "string" ? r.day.slice(0, 10) : String(r.day).slice(0, 10),
    model_calls: Number(r.model_calls ?? 0),
    capability_uses: Number(r.capability_uses ?? 0),
    prompt_tokens: Number(r.prompt_tokens ?? 0),
    completion_tokens: Number(r.completion_tokens ?? 0),
    total_tokens: Number(r.prompt_tokens ?? 0) + Number(r.completion_tokens ?? 0),
    cost_usd: r.cost_usd === null || r.cost_usd === undefined ? null : Number(r.cost_usd),
    errors: Number(r.errors ?? 0),
    fallbacks: Number(r.fallbacks ?? 0),
    unpriced_rows: Number(r.unpriced_rows ?? 0),
  }));

  const totals: UsageTotals = {
    model_calls: dayRows.reduce((n, d) => n + d.model_calls, 0),
    capability_uses: dayRows.reduce((n, d) => n + d.capability_uses, 0),
    prompt_tokens: dayRows.reduce((n, d) => n + d.prompt_tokens, 0),
    completion_tokens: dayRows.reduce((n, d) => n + d.completion_tokens, 0),
    total_tokens: dayRows.reduce((n, d) => n + d.total_tokens, 0),
    // NULL, not 0, when nothing in the window could be priced: the same NULL rule the
    // turn's own cost row uses.
    cost_usd: dayRows.some((d) => d.cost_usd !== null) ? dayRows.reduce((n, d) => n + (d.cost_usd ?? 0), 0) : null,
    errors: dayRows.reduce((n, d) => n + d.errors, 0),
    fallbacks: dayRows.reduce((n, d) => n + d.fallbacks, 0),
    unpriced_rows: dayRows.reduce((n, d) => n + d.unpriced_rows, 0),
  };

  return { from, to, limit, offset, entries: entries.map(shape), days: dayRows, totals };
}

/** Columns the CSV export prints, in order. Numbers and ids only — never words. */
const CSV_COLUMNS = [
  "occurred_at",
  "day",
  "kind",
  "model",
  "scope",
  "status",
  "attempt",
  "prompt_tokens",
  "completion_tokens",
  "total_tokens",
  "units",
  "cost_usd",
  "turn_id",
  "session_id",
  "job_id",
  "wallet_entry_id",
] as const;

function csvCell(v: unknown): string {
  if (v === null || v === undefined) return "";
  const s = String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * The export: exactly the rows (and totals) the screen showed, as text a spreadsheet
 * opens. The totals block is printed first so a person can check one against the
 * other without summing by hand.
 */
export function usageCsv(history: UsageHistory): string {
  const lines: string[] = [];
  lines.push(`# BeeZilla usage export`);
  lines.push(`# Window,${csvCell(history.from ?? "all")},${csvCell(history.to ?? "now")}`);
  lines.push(`# Model calls,${history.totals.model_calls}`);
  lines.push(`# Capability uses,${history.totals.capability_uses}`);
  lines.push(`# Prompt tokens,${history.totals.prompt_tokens}`);
  lines.push(`# Completion tokens,${history.totals.completion_tokens}`);
  lines.push(`# Estimated cost USD,${history.totals.cost_usd === null ? "" : history.totals.cost_usd}`);
  lines.push(CSV_COLUMNS.join(","));
  for (const e of history.entries) {
    lines.push(CSV_COLUMNS.map((c) => csvCell((e as unknown as Record<string, unknown>)[c])).join(","));
  }
  return lines.join("\n") + "\n";
}

/**
 * The whole window as CSV, unpaged: the export must match the on-screen totals, and a
 * page-bounded export silently would not. Capped so one request cannot pull a year a
 * row at a time out of the database.
 */
export async function myUsageCsv(sql: Sql, userId: string, w: UsageWindow = {}): Promise<string> {
  const history = await myUsageHistory(sql, userId, { ...w, limit: MAX_LIMIT, offset: 0 });
  return usageCsv(history);
}
