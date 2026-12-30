/**
 * CR-63 (#741) — one trace record per turn.
 *
 * buzzy_tool_calls answers "which tools ran". It cannot answer "why was this turn bad?":
 * which prompt version it ran, which models it burned, which tools it was OFFERED, why the
 * tool surface was open, which guards rewrote the reply, how many rounds it spent, what it
 * cost, or how it ended. That question used to be answered by reading a session by hand
 * (#728, #732, the search_my_work id leak).
 *
 * So a turn leaves exactly one row in buzzy_turns. This module is the collector and the
 * only writer:
 *
 *   startTurnTrace(req)          a value at the top of the turn; no I/O
 *   recordTurnStart(sql, trace)  one INSERT, BEFORE the model is called — because
 *                                buzzy_tool_calls.turn_id is a foreign key to this row,
 *                                and a call recorded mid-turn must join to something real
 *   note…(trace, …)              what the turn did, as it happens
 *   recordTurnEnd(sql, trace)    one UPDATE at the end; if the skeleton never landed
 *                                (a failed insert), a full INSERT instead
 *
 * NO MESSAGE TEXT. There is no field here for the owner's words or for the reply. Capturing
 * text is CR-58's scope — its own 60-day switch and its own redaction rules — and this table
 * must stay metadata-only until that rule is settled. The prompt is recorded as a hash of
 * what was sent, never as the text: enough to say "the prompt changed", never enough to read
 * it back.
 *
 * Every write is best-effort. A lost trace row must never cost the owner a turn — the same
 * rule toolTelemetry.ts follows.
 */

import { createHash, randomUUID } from "node:crypto";
import type { Sql } from "@/lib/db";

export type TurnSurface = "text" | "voice";

/** One tool call this turn made. `round` is the model-paced loop pass that asked for it. */
export interface TracedToolCall {
  tool: string;
  round: number;
  ok: boolean;
  code?: string | null;
  ms?: number | null;
  gate?: string | null;
}

/** The live collector. Mutable on purpose: the turn fills it in as it goes. */
export interface TurnTrace {
  turnId: string;
  userId: string;
  jobId: string | null;
  sessionId: string | null;
  surface: TurnSurface;
  lane: "text" | "audio" | null;
  startedAt: number;
  endedAt: number | null;
  promptVersion: string | null;
  models: string[];
  offered: string[];
  selectionReasons: string[];
  calls: TracedToolCall[];
  guards: string[];
  tokensIn: number | null;
  tokensOut: number | null;
  tokensTotal: number | null;
  costUsd: number | null;
  finishReason: string | null;
  errorCode: string | null;
  ok: boolean | null;
  toolLimitHit: boolean;
  stages: Record<string, number | null>;
  /** True once recordTurnStart ran; the end write then knows an UPDATE can work. */
  skeletonWritten: boolean;
}

export interface TraceSeed {
  userId: string;
  jobId?: string | null;
  sessionId?: string | null;
  surface?: TurnSurface | null;
  /** The client's idempotency key. Used as the turn id when present, so a retried send
   *  and its tool calls land on ONE row instead of two. */
  attemptId?: string | null;
}

const MAX_LIST = 40;
const MAX_TOOLS = 40;
const MAX_CALLS = 80;
const MAX_GUARDS = 20;

/** A turn id a client can never collide with: `attemptId` when the client sent one. */
function newTurnId(seed: TraceSeed): string {
  const given = typeof seed.attemptId === "string" ? seed.attemptId.trim() : "";
  if (given) return given.slice(0, 80);
  return `turn_${randomUUID()}`;
}

export function startTurnTrace(seed: TraceSeed): TurnTrace {
  return {
    turnId: newTurnId(seed),
    userId: seed.userId,
    jobId: seed.jobId ?? null,
    sessionId: seed.sessionId ?? null,
    surface: seed.surface === "voice" ? "voice" : "text",
    lane: null,
    startedAt: Date.now(),
    endedAt: null,
    promptVersion: null,
    models: [],
    offered: [],
    selectionReasons: [],
    calls: [],
    guards: [],
    tokensIn: null,
    tokensOut: null,
    tokensTotal: null,
    costUsd: null,
    finishReason: null,
    errorCode: null,
    ok: null,
    toolLimitHit: false,
    stages: {},
    skeletonWritten: false,
  };
}

/**
 * The version of the prompt that ran: a hash of the instructions this turn sent — the system
 * prompt plus the notes built for this turn. Two turns with the same version were told the
 * same thing; a changed version says the prompt moved, which is all a trace should say.
 */
export function promptVersionOf(parts: Array<string | null | undefined>): string {
  const h = createHash("sha256");
  for (const part of parts) {
    h.update(String(part ?? ""));
    // A separator that cannot appear in either part, so ["ab","c"] and ["a","bc"] differ.
    h.update("\u0000");
  }
  return `p_${h.digest("hex").slice(0, 16)}`;
}

export function notePromptVersion(trace: TurnTrace, parts: Array<string | null | undefined>): void {
  trace.promptVersion = promptVersionOf(parts);
}

/** A model this turn actually called. Order is the order it was tried. */
export function noteModel(trace: TurnTrace, model: string | null | undefined): void {
  const m = typeof model === "string" ? model.trim() : "";
  if (!m || trace.models.includes(m)) return;
  if (trace.models.length >= MAX_LIST) return;
  trace.models.push(m);
}

export function noteModels(trace: TurnTrace, models: Array<string | null | undefined>): void {
  for (const m of models) noteModel(trace, m);
}

/** The tool list the model was handed on its first round. */
export function noteOfferedTools(
  trace: TurnTrace,
  tools: Array<{ function?: { name?: string }; name?: string }>,
  reasons: string[] = [],
): void {
  for (const t of tools) {
    const name = String(t?.function?.name ?? t?.name ?? "").trim();
    if (!name || trace.offered.includes(name)) continue;
    if (trace.offered.length >= MAX_TOOLS) break;
    trace.offered.push(name);
  }
  for (const r of reasons) {
    if (r && !trace.selectionReasons.includes(r)) trace.selectionReasons.push(r);
  }
}

export function noteToolCall(trace: TurnTrace, call: TracedToolCall): void {
  if (trace.calls.length >= MAX_CALLS) return;
  trace.calls.push({
    tool: String(call.tool ?? "").slice(0, 80),
    round: Number.isFinite(call.round) ? call.round : 0,
    ok: call.ok === true,
    code: call.code ?? null,
    ms: typeof call.ms === "number" ? Math.round(call.ms) : null,
    gate: call.gate ?? null,
  });
}

/** A guard that CHANGED the reply, or a rule that fired. Silent guards are not recorded. */
export function noteGuard(trace: TurnTrace, name: string): void {
  if (!name || trace.guards.includes(name) || trace.guards.length >= MAX_GUARDS) return;
  trace.guards.push(name);
}

/** Guard helper: "record it only if this pass actually rewrote the text". */
export function noteGuardIfChanged(trace: TurnTrace, name: string, before: string, after: string): void {
  if (before !== after) noteGuard(trace, name);
}

export interface TraceSettle {
  sessionId?: string | null;
  lane?: "text" | "audio" | null;
  models?: Array<string | null | undefined>;
  tokensIn?: number | null;
  tokensOut?: number | null;
  tokensTotal?: number | null;
  costUsd?: number | null;
  finishReason?: string | null;
  stages?: Record<string, number | null | undefined>;
}

/** What the turn learned by the time the reply existed. Called once, near the end. */
export function noteSettle(trace: TurnTrace, s: TraceSettle): void {
  if (s.sessionId) trace.sessionId = s.sessionId;
  if (s.lane === "text" || s.lane === "audio") trace.lane = s.lane;
  if (s.models) noteModels(trace, s.models);
  if (s.tokensIn !== undefined) trace.tokensIn = s.tokensIn ?? null;
  if (s.tokensOut !== undefined) trace.tokensOut = s.tokensOut ?? null;
  if (s.tokensTotal !== undefined) trace.tokensTotal = s.tokensTotal ?? null;
  if (s.costUsd !== undefined) trace.costUsd = s.costUsd ?? null;
  if (s.finishReason !== undefined) trace.finishReason = s.finishReason ?? null;
  if (s.stages) {
    for (const [k, v] of Object.entries(s.stages)) {
      if (v === undefined) continue;
      trace.stages[k] = v === null ? null : Math.round(v);
    }
  }
}

/** What the turn looked like from outside: the response's own verdict. */
export function noteOutcome(
  trace: TurnTrace,
  outcome: { ok?: boolean; code?: string | null; totalMs?: number | null; model?: string | null },
): void {
  trace.endedAt = Date.now();
  trace.ok = outcome.ok !== false;
  trace.errorCode = outcome.code ?? (trace.ok ? null : "error");
  // A turn that died on the tool budget is named exactly that; the code is the only place
  // the loop says it (server.ts returns code 'tool_limit').
  trace.toolLimitHit = trace.toolLimitHit || outcome.code === "tool_limit";
  if (typeof outcome.totalMs === "number") trace.stages.totalMs = Math.round(outcome.totalMs);
  if (outcome.model) noteModel(trace, outcome.model);
}

const JSONB = (v: unknown) => JSON.stringify(v ?? null);

/**
 * Write the row's skeleton, before the model is called.
 *
 * The foreign key on buzzy_tool_calls.turn_id means a tool call recorded during this turn
 * must join to a row that already exists; inserting at the end would fail every call in the
 * FK and lose them silently. One indexed insert by primary key, and a failure is a warning.
 */
export async function recordTurnStart(sql: Sql, trace: TurnTrace): Promise<void> {
  try {
    await sql`
      INSERT INTO buzzy_turns
        (turn_id, user_id, job_id, session_id, surface, started_at)
      VALUES
        (${trace.turnId}, ${trace.userId}, ${trace.jobId}, ${trace.sessionId},
         ${trace.surface}, to_timestamp(${trace.startedAt / 1000}))
      ON CONFLICT (turn_id) DO NOTHING
    `;
    trace.skeletonWritten = true;
  } catch (err) {
    console.warn("[buzzy/turn-trace] start insert failed:", err instanceof Error ? err.message : err);
  }
}

/** Everything the collector knows, as the column values the table expects. */
export function turnColumns(trace: TurnTrace) {
  return {
    turn_id: trace.turnId,
    user_id: trace.userId,
    job_id: trace.jobId,
    session_id: trace.sessionId,
    surface: trace.surface,
    lane: trace.lane,
    started_at: trace.startedAt,
    ended_at: trace.endedAt ?? Date.now(),
    latency_ms: Math.max(0, (trace.endedAt ?? Date.now()) - trace.startedAt),
    stage_ms: trace.stages,
    prompt_version: trace.promptVersion,
    models: trace.models,
    tokens_in: trace.tokensIn,
    tokens_out: trace.tokensOut,
    tokens_total: trace.tokensTotal,
    cost_usd: trace.costUsd,
    tools_offered: trace.offered,
    tools_called: trace.calls,
    selection_reasons: trace.selectionReasons,
    guards_fired: trace.guards,
    finish_reason: trace.finishReason,
    error_code: trace.errorCode,
    ok: trace.ok ?? true,
    tool_limit_hit: trace.toolLimitHit,
  };
}

/**
 * Write what the turn did. One UPDATE by primary key; if the skeleton insert never landed
 * (the database was down when the turn began) this is a full INSERT instead, so a turn still
 * leaves a row when it can. Best-effort: never throws.
 */
export async function recordTurnEnd(sql: Sql, trace: TurnTrace): Promise<void> {
  if (trace.endedAt === null) trace.endedAt = Date.now();
  const c = turnColumns(trace);
  try {
    const updated = await sql`
      UPDATE buzzy_turns SET
        job_id = ${c.job_id},
        session_id = ${c.session_id},
        surface = ${c.surface},
        lane = ${c.lane},
        ended_at = to_timestamp(${c.ended_at / 1000}),
        latency_ms = ${c.latency_ms},
        stage_ms = ${JSONB(c.stage_ms)}::jsonb,
        prompt_version = ${c.prompt_version},
        models = ${JSONB(c.models)}::jsonb,
        tokens_in = ${c.tokens_in},
        tokens_out = ${c.tokens_out},
        tokens_total = ${c.tokens_total},
        cost_usd = ${c.cost_usd},
        tools_offered = ${JSONB(c.tools_offered)}::jsonb,
        tools_called = ${JSONB(c.tools_called)}::jsonb,
        selection_reasons = ${JSONB(c.selection_reasons)}::jsonb,
        guards_fired = ${JSONB(c.guards_fired)}::jsonb,
        finish_reason = ${c.finish_reason},
        error_code = ${c.error_code},
        ok = ${c.ok},
        tool_limit_hit = ${c.tool_limit_hit}
      WHERE turn_id = ${c.turn_id}
      RETURNING turn_id
    `;
    if (updated.length > 0) return;
    await sql`
      INSERT INTO buzzy_turns
        (turn_id, user_id, job_id, session_id, surface, lane, started_at, ended_at,
         latency_ms, stage_ms, prompt_version, models, tokens_in, tokens_out, tokens_total,
         cost_usd, tools_offered, tools_called, selection_reasons, guards_fired,
         finish_reason, error_code, ok, tool_limit_hit)
      VALUES
        (${c.turn_id}, ${c.user_id}, ${c.job_id}, ${c.session_id}, ${c.surface}, ${c.lane},
         to_timestamp(${c.started_at / 1000}), to_timestamp(${c.ended_at / 1000}),
         ${c.latency_ms}, ${JSONB(c.stage_ms)}::jsonb, ${c.prompt_version},
         ${JSONB(c.models)}::jsonb, ${c.tokens_in}, ${c.tokens_out}, ${c.tokens_total},
         ${c.cost_usd}, ${JSONB(c.tools_offered)}::jsonb, ${JSONB(c.tools_called)}::jsonb,
         ${JSONB(c.selection_reasons)}::jsonb, ${JSONB(c.guards_fired)}::jsonb,
         ${c.finish_reason}, ${c.error_code}, ${c.ok}, ${c.tool_limit_hit})
      ON CONFLICT (turn_id) DO NOTHING
    `;
  } catch (err) {
    console.warn("[buzzy/turn-trace] end write failed:", err instanceof Error ? err.message : err);
  }
}

// ── The read side: GET /api/buzzy/admin/turns ──────────────────────────────────────────

/** Who is asking. `platformAdmin` (BZ_ADMIN_EMAILS) may read across accounts. */
export interface TurnsViewer {
  accountId: string;
  role: string;
  platformAdmin?: boolean;
  email?: string | null;
}

export interface TurnsQuery {
  sessionId?: string | null;
  /** YYYY-MM-DD, on the owner's calendar (UTC day boundaries). */
  day?: string | null;
  tool?: string | null;
  guard?: string | null;
  error?: string | null;
  turnId?: string | null;
  /** Only honoured for a platform admin: another account's turns. */
  account?: string | null;
  limit?: number | null;
}

export interface TurnsAnswer {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Owner or admin of an account may read that account's turns. A member or a reviewer may
 * not: turns name the tools and the errors of somebody else's work, and the person who
 * asked for the run is the owner. Reading ACROSS accounts needs the deployment's admin list,
 * never a role on one account.
 */
export function turnsAllowed(viewer: TurnsViewer): boolean {
  return viewer.role === "owner" || viewer.role === "admin";
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const clip = (v: unknown, n: number) => String(v ?? "").trim().slice(0, n);

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** A row as the API returns it: camelCase, numbers parsed, JSON columns already decoded. */
export function turnView(row: Record<string, unknown>) {
  return {
    turnId: row.turn_id,
    userId: row.user_id,
    jobId: row.job_id,
    sessionId: row.session_id,
    surface: row.surface,
    lane: row.lane,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    latencyMs: num(row.latency_ms),
    stages: row.stage_ms ?? {},
    promptVersion: row.prompt_version,
    models: row.models ?? [],
    tokensIn: num(row.tokens_in),
    tokensOut: num(row.tokens_out),
    tokensTotal: num(row.tokens_total),
    // numeric comes back as a string on both drivers (arbitrary precision).
    costUsd: num(row.cost_usd),
    toolsOffered: row.tools_offered ?? [],
    toolsCalled: row.tools_called ?? [],
    selectionReasons: row.selection_reasons ?? [],
    guardsFired: row.guards_fired ?? [],
    finishReason: row.finish_reason,
    errorCode: row.error_code,
    ok: row.ok,
    toolLimitHit: row.tool_limit_hit === true,
  };
}

export function callView(row: Record<string, unknown>) {
  return {
    id: num(row.id),
    turnId: row.turn_id,
    tool: row.tool,
    gate: row.gate,
    ms: num(row.ms),
    ok: row.ok,
    errorCode: row.error_code,
    bytes: num(row.result_bytes),
    path: row.path,
    at: row.created_at,
  };
}

/**
 * The read API. Returns { status, body } so the route is a two-liner and every refusal is
 * a number the caller can assert on (403 for a member, 404 for a turn that is not theirs,
 * 400 for a day that is not a day).
 */
export async function readTurns(sql: Sql, viewer: TurnsViewer, q: TurnsQuery): Promise<TurnsAnswer> {
  if (!turnsAllowed(viewer)) {
    return {
      status: 403,
      body: { ok: false, error: "Turn traces are for the account owner or an admin.", code: "forbidden" },
    };
  }
  // Whose turns: the caller's own account unless a platform admin named another.
  let account = viewer.accountId;
  if (q.account && q.account !== viewer.accountId) {
    if (!viewer.platformAdmin) {
      return {
        status: 403,
        body: { ok: false, error: "Only the deployment's admins can read another account's turns.", code: "forbidden" },
      };
    }
    account = clip(q.account, 80);
  }
  const limit = Math.min(Math.max(num(q.limit) ?? 50, 1), 200);

  if (q.turnId) {
    const rows = (await sql`
      SELECT * FROM buzzy_turns WHERE turn_id = ${clip(q.turnId, 80)} AND user_id = ${account} LIMIT 1
    `) as Array<Record<string, unknown>>;
    if (!rows.length) {
      return { status: 404, body: { ok: false, error: "No such turn on this account.", code: "not_found" } };
    }
    const calls = (await sql`
      SELECT id, turn_id, tool, gate, ms, ok, error_code, result_bytes, path, created_at
      FROM buzzy_tool_calls WHERE turn_id = ${clip(q.turnId, 80)} AND user_id = ${account}
      ORDER BY created_at ASC LIMIT ${MAX_CALLS}
    `) as Array<Record<string, unknown>>;
    return { status: 200, body: { ok: true, turn: turnView(rows[0]!), toolCalls: calls.map(callView) } };
  }

  const day = q.day ? clip(q.day, 10) : null;
  if (day && !DAY.test(day)) {
    return { status: 400, body: { ok: false, error: "day must be YYYY-MM-DD", code: "bad_day" } };
  }
  const sessionId = q.sessionId ? clip(q.sessionId, 120) : null;
  const tool = q.tool ? clip(q.tool, 80) : null;
  const guardName = q.guard ? clip(q.guard, 80) : null;
  const errorCode = q.error ? clip(q.error, 80) : null;
  // Containment, not a LIKE over JSON text: the filters must mean "this turn called that
  // tool" (the round, the gate and the failure are beside it in the same object).
  const toolNeedle = tool ? JSON.stringify([{ tool }]) : null;
  const guardNeedle = guardName ? JSON.stringify([guardName]) : null;

  const rows = (await sql`
    SELECT * FROM buzzy_turns
    WHERE user_id = ${account}
      AND (${sessionId}::text IS NULL OR session_id = ${sessionId}::text)
      AND (${day}::date IS NULL
           OR (started_at >= ${day}::date AND started_at < (${day}::date + INTERVAL '1 day')))
      AND (${toolNeedle}::jsonb IS NULL OR tools_called @> ${toolNeedle}::jsonb)
      AND (${guardNeedle}::jsonb IS NULL OR guards_fired @> ${guardNeedle}::jsonb)
      AND (${errorCode}::text IS NULL OR error_code = ${errorCode}::text)
    ORDER BY started_at DESC
    LIMIT ${limit}
  `) as Array<Record<string, unknown>>;

  return {
    status: 200,
    body: {
      ok: true,
      account,
      filters: {
        session: sessionId,
        day,
        tool,
        guard: guardName,
        error: errorCode,
        limit,
      },
      count: rows.length,
      turns: rows.map(turnView),
    },
  };
}

// ── CR-63 AC5 clause A: the daily summary ─────────────────────────────────────
// One day of counts, computed on read. No scheduler, no room post, no new column:
// the aggregation is a single indexed scan over the same rows the list reads.

export interface TurnsSummaryQuery {
  /** YYYY-MM-DD, UTC day boundaries — the same predicate ?day= uses on the list.
   *  Omitted: the current UTC day, computed when the request is served. */
  day?: string | null;
  /** Only honoured for a platform admin: another account's day. */
  account?: string | null;
}

/**
 * The same door as the list, on purpose: owner/admin of the account get 200 scoped
 * to that account, a member or reviewer gets 403, and ?account= is for the
 * deployment's admins (BZ_ADMIN_EMAILS) only. The summary adds no privilege —
 * it counts rows the caller could already read one by one, and names nothing.
 */
export async function readTurnSummary(
  sql: Sql,
  viewer: TurnsViewer,
  q: TurnsSummaryQuery,
): Promise<TurnsAnswer> {
  if (!turnsAllowed(viewer)) {
    return {
      status: 403,
      body: { ok: false, error: "Turn traces are for the account owner or an admin.", code: "forbidden" },
    };
  }
  let account = viewer.accountId;
  if (q.account && q.account !== viewer.accountId) {
    if (!viewer.platformAdmin) {
      return {
        status: 403,
        body: { ok: false, error: "Only the deployment's admins can read another account's turns.", code: "forbidden" },
      };
    }
    account = clip(q.account, 80);
  }
  // Omitted day = today, in UTC, at request time. Same format the list demands.
  const day = q.day ? clip(q.day, 10) : new Date().toISOString().slice(0, 10);
  if (!DAY.test(day)) {
    return { status: 400, body: { ok: false, error: "day must be YYYY-MM-DD", code: "bad_day" } };
  }

  // The day predicate is the list's, verbatim: started_at >= day AND < day + 1 day,
  // so 23:59:59.999Z belongs to its own day and 00:00:00.000Z to the next.
  // Counting rules (docs/trace.md says the same):
  //   errors           ok = false OR error_code set — one turn counts once however many
  //                    of the two are true.
  //   guardFires       guards_fired unnested: one turn with two guards fires twice here
  //                    and once in turns (turnsWithGuards is the per-turn count).
  //   costUsd          the sum of KNOWN costs. null only when the day has turns and
  //                    none of them carries a cost; an empty day is 0, stated in docs.
  const rows = (await sql`
    SELECT
      COUNT(*)::int                                                           AS turns,
      COUNT(*) FILTER (WHERE ok = false OR error_code IS NOT NULL)::int       AS errors,
      COUNT(*) FILTER (WHERE tool_limit_hit)::int                             AS tool_limit_hit,
      COALESCE(SUM(CASE WHEN jsonb_typeof(guards_fired) = 'array'
                        THEN jsonb_array_length(guards_fired) ELSE 0 END), 0)::int AS guard_fires,
      COUNT(*) FILTER (WHERE jsonb_typeof(guards_fired) = 'array'
                       AND jsonb_array_length(guards_fired) > 0)::int          AS turns_with_guards,
      SUM(cost_usd)                                                            AS cost_sum,
      COUNT(*) FILTER (WHERE cost_usd IS NULL)::int                            AS cost_unknown
    FROM buzzy_turns
    WHERE user_id = ${account}
      AND started_at >= ${day}::date
      AND started_at < (${day}::date + INTERVAL '1 day')
  `) as Array<Record<string, unknown>>;

  const row = rows[0] ?? {};
  const turns = num(row.turns) ?? 0;
  const costSum = row.cost_sum === null || row.cost_sum === undefined ? null : num(row.cost_sum);
  // Empty day: nothing ran, so nothing cost anything — 0, not null. A day WITH turns
  // whose costs are all unknown stays unknown: null, never 0 (the rule 0094 set).
  const costUsd = turns === 0 ? 0 : costSum !== null && Number.isFinite(costSum) ? costSum : null;

  return {
    status: 200,
    body: {
      ok: true,
      account,
      day,
      summary: {
        turns,
        errors: num(row.errors) ?? 0,
        toolLimitHit: num(row.tool_limit_hit) ?? 0,
        guardFires: num(row.guard_fires) ?? 0,
        turnsWithGuards: num(row.turns_with_guards) ?? 0,
        costUsd,
        costUnknownTurns: num(row.cost_unknown) ?? 0,
      },
    },
  };
}
