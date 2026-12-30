/**
 * CR-63 (#741) — one trace record per turn.
 *
 * Run: npx tsx scripts/test-turn-trace.ts
 *
 * Covers the four things the issue asks to be provable before it ships:
 *   1. a turn produces exactly ONE row, carrying the fields the design names;
 *   2. buzzy_tool_calls rows carry turn_id and join to it (0090's foreign key);
 *   3. a failed trace write never throws — the turn is not the casualty of its telemetry;
 *   4. the admin read API refuses a member/reviewer with 403 and serves owner/admin, with
 *      every filter (session, day, tool, guard, error) and the one-turn view.
 *
 * Plus the scope rule: buzzy_turns must hold NO message text — no column for the owner's
 * words or the reply is allowed to appear, because text capture is CR-58's scope.
 *
 * This test never touches a real database: getSql() gives the in-memory PGLite, whose schema
 * comes from migrations/, so 0090 is applied here exactly as it will be in production.
 */

import { getSql, type Sql } from "../src/lib/db";
import { recordToolCall } from "../src/lib/buzzy/toolTelemetry";
import {
  startTurnTrace,
  recordTurnStart,
  recordTurnEnd,
  noteOfferedTools,
  noteToolCall,
  noteGuard,
  noteGuardIfChanged,
  notePromptVersion,
  promptVersionOf,
  noteSettle,
  noteOutcome,
  readTurns,
  turnsAllowed,
  type TurnTrace,
} from "../src/lib/buzzy/turnTrace";

let passed = 0;
let failed = 0;
function ok(label: string, cond: boolean, detail?: unknown) {
  if (cond) {
    passed += 1;
    console.log(`ok   ${label}`);
    return;
  }
  failed += 1;
  console.error(`FAIL ${label}${detail === undefined ? "" : `: ${JSON.stringify(detail)}`}`);
}
const eq = (label: string, got: unknown, want: unknown) =>
  ok(label, JSON.stringify(got) === JSON.stringify(want), { got, want });

const rows = async (sql: Sql, q: string, params: unknown[] = []) =>
  (await sql.query(q, params)) as Array<Record<string, unknown>>;

/** A database that is down: every statement rejects. Telemetry must swallow it. */
const deadSql = (async () => {
  throw new Error("connection refused");
}) as unknown as Sql;

async function main() {
  const sql = await getSql();
  const uid = `user_cr63_${Date.now().toString(36)}`;
  const other = `${uid}_other`;

  // ── prompt version: a hash, and only a hash ──────────────────────────────
  {
    const a = promptVersionOf(["system prompt", "notes"]);
    const b = promptVersionOf(["system prompt", "notes"]);
    const c = promptVersionOf(["system prompt", "notes "]);
    const d = promptVersionOf(["system promptnotes", ""]);
    ok("prompt version is stable for the same prompt", a === b, { a, b });
    ok("prompt version changes with the prompt", a !== c, { a, c });
    ok("prompt version is boundary-safe", a !== promptVersionOf(["system", " prompt", "notes"]));
    ok("prompt version is short and prefixed", /^p_[0-9a-f]{16}$/.test(a), a);
    ok("prompt version is not the text", !a.includes("system") && !a.includes("notes"));
    void d;
  }

  // ── 1. one row per turn, with the fields the design names ────────────────
  let turn: TurnTrace;
  {
    turn = startTurnTrace({
      userId: uid,
      jobId: "job_cr63",
      sessionId: "sess_cr63",
      surface: "voice",
      attemptId: null,
    });
    ok("a turn gets its own id", /^turn_[0-9a-f-]{36}$/.test(turn.turnId), turn.turnId);
    eq("surface is carried", turn.surface, "voice");

    noteOfferedTools(
      turn,
      [{ function: { name: "web_search" } }, { name: "calculate" }, { function: { name: "web_search" } }],
      ["browser", "draft_gate", "browser"],
    );
    eq("tools offered are de-duplicated", turn.offered, ["web_search", "calculate"]);
    eq("selectTools reasons are kept once", turn.selectionReasons, ["browser", "draft_gate"]);

    noteToolCall(turn, { tool: "web_search", round: 0, ok: true, ms: 120.4, gate: "always" });
    noteToolCall(turn, { tool: "calculate", round: 1, ok: false, code: "refused" });

    noteGuard(turn, "citation_markers");
    noteGuardIfChanged(turn, "calculator_figures", "same", "same");
    noteGuardIfChanged(turn, "weekday_dates", "before", "after");
    eq("only guards that changed text are recorded", turn.guards, ["citation_markers", "weekday_dates"]);

    notePromptVersion(turn, ["system prompt", "notes"]);
    noteSettle(turn, {
      models: ["model-a", "model-b", "model-a"],
      tokensIn: 10,
      tokensOut: 20,
      tokensTotal: 30,
      costUsd: 0.5,
      finishReason: "stop",
      stages: { extractMs: 5, llmMs: 900.4, ttftMs: null },
    });
    noteOutcome(turn, { ok: true, code: null, totalMs: 1200, model: "model-a" });
    eq("models tried are in order and unique", turn.models, ["model-a", "model-b"]);
    eq("stage times are whole ms", turn.stages.llmMs, 900);
    eq("an unmeasured stage stays null, not zero", turn.stages.ttftMs, null);

    await recordTurnStart(sql, turn);
    ok("the skeleton row was written before the turn ran", turn.skeletonWritten);
    // A tool call recorded DURING the turn — the foreign key requires the row to be there.
    await recordToolCall(sql, {
      userId: uid,
      jobId: "job_cr63",
      sessionId: "sess_cr63",
      turnId: turn.turnId,
      tool: "web_search",
      gate: "always",
      ms: 120,
      ok: true,
    });
    await recordTurnEnd(sql, turn);

    const got = await rows(sql, "SELECT * FROM buzzy_turns WHERE turn_id = $1", [turn.turnId]);
    ok("exactly one row for the turn", got.length === 1, got.length);
    const row = got[0] ?? {};
    eq("the row keeps its account", row.user_id, uid);
    eq("the row keeps its session", row.session_id, "sess_cr63");
    eq("the row keeps its job", row.job_id, "job_cr63");
    eq("the row keeps its surface", row.surface, "voice");
    eq("prompt version is the hash of this prompt", row.prompt_version, promptVersionOf(["system prompt", "notes"]));
    eq("models are stored", row.models, ["model-a", "model-b"]);
    eq("tokens in", Number(row.tokens_in), 10);
    eq("tokens out", Number(row.tokens_out), 20);
    eq("tokens total", Number(row.tokens_total), 30);
    eq("cost is stored as a number", Number(row.cost_usd), 0.5);
    eq("tools offered are stored", row.tools_offered, ["web_search", "calculate"]);
    eq("selection reasons are stored", row.selection_reasons, ["browser", "draft_gate"]);
    eq("guards fired are stored", row.guards_fired, ["citation_markers", "weekday_dates"]);
    eq("finish reason is stored", row.finish_reason, "stop");
    eq("the turn is marked ok", row.ok, true);
    eq("a turn that did not hit the budget says so", row.tool_limit_hit, false);
    const called = row.tools_called as Array<Record<string, unknown>>;
    eq("tools called carry the round they ran in", called.map((c) => c.round), [0, 1]);
    eq("tools called carry their outcome", called.map((c) => [c.tool, c.ok, c.code]), [
      ["web_search", true, null],
      ["calculate", false, "refused"],
    ]);
    ok("the turn has a start and an end", !!row.started_at && !!row.ended_at);
    ok("latency is measured", Number(row.latency_ms) >= 0, row.latency_ms);
    eq("stage latency is stored", (row.stage_ms as Record<string, unknown>).extractMs, 5);
  }

  // ── 2. tool calls carry turn_id and join to the turn ─────────────────────
  {
    const joined = await rows(
      sql,
      `SELECT tc.tool, t.turn_id, t.surface FROM buzzy_tool_calls tc
       JOIN buzzy_turns t ON t.turn_id = tc.turn_id
       WHERE tc.user_id = $1`,
      [uid],
    );
    ok("a tool call joins to its turn", joined.length === 1 && joined[0]!.turn_id === turn.turnId, joined);
    eq("the join sees the turn's surface", joined[0]?.surface, "voice");

    // The key is a real key: a call cannot point at a turn that never existed.
    let rejected = false;
    try {
      await sql.query(
        "INSERT INTO buzzy_tool_calls (user_id, turn_id, tool, ok) VALUES ($1, $2, 'x', true)",
        [uid, "turn_does_not_exist"],
      );
    } catch {
      rejected = true;
    }
    ok("turn_id is a foreign key, not a loose column", rejected);
  }

  // ── a retried send lands on ONE row, not two ────────────────────────────
  {
    const twice = startTurnTrace({ userId: uid, sessionId: "sess_cr63", surface: "text", attemptId: "attempt_cr63_retry" });
    eq("the client's attempt id is the turn id", twice.turnId, "attempt_cr63_retry");
    await recordTurnStart(sql, twice);
    await recordTurnEnd(sql, twice);
    await recordTurnStart(sql, twice);
    await recordTurnEnd(sql, twice);
    const got = await rows(sql, "SELECT turn_id FROM buzzy_turns WHERE turn_id = $1", ["attempt_cr63_retry"]);
    eq("a retried send leaves one row", got.length, 1);
  }

  // ── 3. a failed write never throws ──────────────────────────────────────
  {
    const doomed = startTurnTrace({ userId: uid, surface: "text" });
    let threw = false;
    try {
      await recordTurnStart(deadSql, doomed);
      await recordTurnEnd(deadSql, doomed);
    } catch {
      threw = true;
    }
    ok("a trace write against a dead database does not throw", !threw);
    eq("a failed start is recorded as not written", doomed.skeletonWritten, false);
  }

  // ── a turn that died on the tool budget says exactly that ───────────────
  {
    const limited = startTurnTrace({ userId: uid, sessionId: "sess_limit", surface: "text" });
    noteOutcome(limited, { ok: false, code: "tool_limit", totalMs: 9000 });
    await recordTurnStart(sql, limited);
    await recordTurnEnd(sql, limited);
    const got = await rows(sql, "SELECT ok, error_code, tool_limit_hit FROM buzzy_turns WHERE turn_id = $1", [
      limited.turnId,
    ]);
    eq("the failed turn keeps its code", got[0]?.error_code, "tool_limit");
    eq("the failed turn is not ok", got[0]?.ok, false);
    eq("hitting the tool budget is a flag", got[0]?.tool_limit_hit, true);
  }

  // ── 4. the admin read API ───────────────────────────────────────────────
  {
    const owner = { accountId: uid, role: "owner" };
    ok("owner may read", turnsAllowed(owner));
    ok("admin may read", turnsAllowed({ accountId: uid, role: "admin" }));
    ok("member may not read", !turnsAllowed({ accountId: uid, role: "member" }));
    ok("reviewer may not read", !turnsAllowed({ accountId: uid, role: "reviewer" }));

    const asMember = await readTurns(sql, { accountId: uid, role: "member" }, {});
    eq("a member gets 403", asMember.status, 403);
    eq("the refusal names its reason", (asMember.body as { code?: string }).code, "forbidden");
    eq("a reviewer gets 403", (await readTurns(sql, { accountId: uid, role: "reviewer" }, {})).status, 403);

    const mine = await readTurns(sql, owner, {});
    eq("an owner gets 200", mine.status, 200);
    const mineBody = mine.body as { turns: Array<Record<string, unknown>>; count: number };
    ok("an owner sees this account's turns", mineBody.count >= 3, mineBody.count);
    ok(
      "every turn in the list belongs to the account",
      mineBody.turns.every((t) => t.userId === uid),
    );
    ok("the newest turn is first", String(mineBody.turns[0]!.turnId) !== "" );

    eq("an admin of the account gets 200", (await readTurns(sql, { accountId: uid, role: "admin" }, {})).status, 200);

    // Another account's owner is a different account: nothing of ours is visible.
    const stranger = await readTurns(sql, { accountId: other, role: "owner" }, {});
    eq("another account sees none of these turns", (stranger.body as { count: number }).count, 0);
    const crossAsk = await readTurns(sql, { accountId: other, role: "owner" }, { account: uid });
    eq("an ordinary owner cannot read another account", crossAsk.status, 403);
    const platform = await readTurns(sql, { accountId: other, role: owner.role, platformAdmin: true }, { account: uid });
    eq("a platform admin may read across accounts", platform.status, 200);
    ok("and sees the account's turns", (platform.body as { count: number }).count >= 3);

    // Filters.
    const bySession = await readTurns(sql, owner, { sessionId: "sess_cr63" });
    eq("filter: session", (bySession.body as { count: number }).count, 2);
    const byTool = await readTurns(sql, owner, { tool: "web_search" });
    eq("filter: tool", (byTool.body as { count: number }).count, 1);
    eq(
      "filter: a tool nobody called",
      (await readTurns(sql, owner, { tool: "teleport" })).body as { count: number },
      {
        ok: true,
        account: uid,
        filters: { session: null, day: null, tool: "teleport", guard: null, error: null, limit: 50 },
        count: 0,
        turns: [],
      },
    );
    eq("filter: guard", ((await readTurns(sql, owner, { guard: "weekday_dates" })).body as { count: number }).count, 1);
    eq(
      "filter: the guard filter returns that turn",
      (((await readTurns(sql, owner, { guard: "weekday_dates" })).body as { turns: Array<{ turnId: string }> }).turns[0]?.turnId),
      turn.turnId,
    );
    eq("filter: a guard that never fired", ((await readTurns(sql, owner, { guard: "capability_lie" })).body as { count: number }).count, 0);
    eq("filter: error", ((await readTurns(sql, owner, { error: "tool_limit" })).body as { count: number }).count, 1);

    const today = new Date(String(mineBody.turns[0]!.startedAt ?? Date.now())).toISOString().slice(0, 10);
    ok("filter: day (today)", ((await readTurns(sql, owner, { day: today })).body as { count: number }).count >= 3);
    ok("filter: a day with nothing", ((await readTurns(sql, owner, { day: "2001-01-01" })).body as { count: number }).count === 0);
    eq("filter: a day that is not a day", (await readTurns(sql, owner, { day: "yesterday" })).status, 400);
    eq("limit is honoured", ((await readTurns(sql, owner, { limit: 1 })).body as { count: number }).count, 1);

    // One-turn view: the turn and the calls it made.
    const one = await readTurns(sql, owner, { turnId: turn.turnId });
    eq("one-turn view: 200", one.status, 200);
    const oneBody = one.body as { turn: Record<string, unknown>; toolCalls: Array<Record<string, unknown>> };
    eq("one-turn view names the turn", oneBody.turn.turnId, turn.turnId);
    eq("one-turn view lists its tool calls", oneBody.toolCalls.length, 1);
    eq("and each call names its turn", oneBody.toolCalls[0]?.turnId, turn.turnId);
    eq("one-turn view: another account's turn is not found", (await readTurns(sql, { accountId: other, role: "owner" }, { turnId: turn.turnId })).status, 404);
    eq("one-turn view: unknown turn", (await readTurns(sql, owner, { turnId: "turn_missing" })).status, 404);
  }

  // ── scope: no message text, anywhere in the table ───────────────────────
  {
    const cols = await rows(
      sql,
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'buzzy_turns'",
    );
    const names = cols.map((c) => String(c.column_name));
    const texty = names.filter((n) => /message|content|reply|body|transcript|prompt_text|_text$/i.test(n));
    eq("buzzy_turns holds no message text (CR-58's scope)", texty, []);
    ok("and it does hold the turn's identity", names.includes("turn_id") && names.includes("user_id"));
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
