/**
 * CR-43 (#597) — a saved orchestration's schedule trigger is armed on the internal
 * scheduler, and the armed job fires through startRun and stops at the approval gate.
 *
 * Hermetic like test-orch-run.ts: in-memory PGlite, no network, no model.
 *   npx tsx scripts/test-orch-cron-arm.ts
 *
 * What it holds us to:
 *   - "every Monday at 9am" arms ONE weekly job carrying the graph's id, on the
 *     anchored cadence the schedule_job store already computes (migration 0090);
 *   - "every Monday and Friday at 9am" arms TWO weekly jobs (the #637 gap: the ask
 *     layer returns every weekday named, the store keeps one per row);
 *   - a graph-armed job that comes due starts the flow through startRun — the same
 *     door the Run button uses — and the run stops at the needsApproval gate;
 *   - webhook/event triggers and trigger-less flows arm nothing, and re-saving
 *     without the schedule trigger removes the arm (re-derived every save);
 *   - a schedule the anchor cannot place (a raw cron expression) does not block the
 *     save — the reason comes back instead;
 *   - ordinary prompt jobs still carry no graph arm.
 */
import { getSql } from "../src/lib/db";
import { saveOrchestrationGraph } from "../src/lib/buzzy/graphs";
import { readRun, startRun } from "../src/lib/buzzy/runner";
import { createScheduledJob, dueScheduledJobs } from "../src/lib/buzzy/scheduled";
import { fireOrchestratedJob } from "../src/lib/buzzy/orchSchedule";
import { ORCH_SCHEMA, ORCH_SCHEMA_VERSION } from "../src/lib/buzzy/orchestration";

if (process.env.DATABASE_URL) {
  console.error("refusing to run: DATABASE_URL is set, and this test must not touch a real database.");
  process.exit(1);
}

let pass = 0;
let fail = 0;
const ok = async (name: string, fn: () => Promise<void> | void) => {
  try {
    await fn();
    pass++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    fail++;
    console.log(`  FAIL ${name} — ${(e as Error).message}`);
  }
};
const eq = (a: unknown, b: unknown, msg = "") => {
  const A = JSON.stringify(a);
  const B = JSON.stringify(b);
  if (A !== B) throw new Error(`${msg} expected ${B}, got ${A}`);
};
const truthy = (v: unknown, msg = "expected truthy") => {
  if (!v) throw new Error(msg);
};
const has = (haystack: string, needle: string) => {
  if (!haystack.includes(needle)) throw new Error(`expected "${needle}" in: ${haystack.slice(0, 300)}`);
};

type N = { id: string; type: string; name: string; config?: Record<string, unknown>; x?: number; y?: number };
const node = (id: string, type: string, config: Record<string, unknown> = {}): N =>
  ({ id, type, name: id.replace(/^n_/, ""), config, x: 0, y: 0 });
const edge = (from: string, to: string) => ({ from: { node: from, port: "out" }, to: { node: to, port: "in" } });
function spec(name: string, nodes: N[], params: unknown[] = []) {
  return {
    schema: ORCH_SCHEMA, schemaVersion: ORCH_SCHEMA_VERSION, name, direction: "TD", grid: 16,
    entry: nodes[0]!.id, params,
    policy: { maxConcurrency: 1, budgetSec: 900, onError: "stop" },
    nodes, edges: nodes.slice(1).map((n, i) => edge(nodes[i]!.id, n.id)), meta: {},
  };
}
const schedTrigger = (schedule: string) =>
  node("n_trig", "trigger", { mode: "entry", trigger: { kind: "schedule", schedule } });
const toolNode = (tool: string, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  node("n_tool", "tool", { tool, args, output: { name: "output" }, ...extra });

const U = "u_cr43_arm";

(async () => {
  const sql = await getSql();
  const jobsFor = async (graphId: string) =>
    sql<{ id: string; cadence: string; day_of_week: number | null; day_of_month: number | null; at_minute: number | null; next_run_at: string | null; last_result: string | null }>`
      SELECT id, cadence, day_of_week, day_of_month, at_minute, next_run_at, last_result
      FROM buzzy_scheduled_jobs WHERE graph_id = ${graphId} ORDER BY id`;

  await ok("a schedule trigger arms the graph on the internal scheduler", async () => {
    const saved = await saveOrchestrationGraph(U, spec("Weekly digest", [
      schedTrigger("every Monday at 9am"),
      toolNode("calculate", { expression: "3*14" }, { needsApproval: true }),
      node("n_end", "end", { outputs: { answer: "$n_tool.output" } }),
    ]));
    eq(saved.arm?.armed, 1, "armed:");
    const rows = await jobsFor(saved.id);
    eq(rows.length, 1, "job rows:");
    eq(rows[0]!.cadence, "weekly");
    eq(rows[0]!.day_of_week, 1);
    eq(rows[0]!.at_minute, 540);
    truthy(rows[0]!.next_run_at, "the anchor should have placed a next run");
  });

  await ok("every Monday and Friday arms two weekly jobs (the #637 gap)", async () => {
    const saved = await saveOrchestrationGraph(U, spec("Twice weekly", [
      schedTrigger("every Monday and Friday at 9am"),
      node("n_end", "end", { outputs: {} }),
    ]));
    eq(saved.arm?.armed, 2, "armed:");
    const rows = await jobsFor(saved.id);
    eq(rows.map((r) => r.day_of_week).sort(), [1, 5]);
  });

  await ok("an armed job that comes due fires startRun and stops at the approval gate", async () => {
    const saved = await saveOrchestrationGraph(U, spec("Gated weekly", [
      schedTrigger("every Monday at 9am"),
      toolNode("calculate", { expression: "3*14" }, { needsApproval: true }),
      node("n_end", "end", { outputs: { answer: "$n_tool.output" } }),
    ]));
    await sql`UPDATE buzzy_scheduled_jobs SET next_run_at = now() - interval '1 hour' WHERE graph_id = ${saved.id}`;
    const due = await dueScheduledJobs(sql, 5);
    const job = due.find((j) => j.graph_id === saved.id);
    truthy(job, "the armed job should come due");
    const fired = await fireOrchestratedJob(sql, job!, startRun);
    eq(fired.status, "awaiting_approval", "the run should stop at the gate:");
    const run = await readRun(U, fired.runId);
    truthy(run, "the run should exist");
    const marker = run!.results.find((r) => r.node_key === "n_tool" && r.attempt === 0);
    truthy(marker, "the approval marker should exist");
    eq(marker!.status, "awaiting_approval");
    truthy(
      !run!.results.some((r) => r.node_key === "n_tool" && r.attempt === 1),
      "the tool must not have run before approval",
    );
    const rows = await jobsFor(saved.id);
    has(rows[0]!.last_result ?? "", "orchestration run started");
  });

  await ok("webhook, event and trigger-less flows arm nothing", async () => {
    const w = await saveOrchestrationGraph(U, spec("Webhook flow", [
      node("n_trig", "trigger", { mode: "entry", trigger: { kind: "webhook", webhook: "/hooks/daily" } }),
      node("n_end", "end", { outputs: {} }),
    ]));
    eq(w.arm?.armed, 0, "webhook armed:");
    eq((await jobsFor(w.id)).length, 0, "webhook rows:");
    const e = await saveOrchestrationGraph(U, spec("Event flow", [
      node("n_trig", "trigger", { mode: "entry", trigger: { kind: "event", event: "new-message" } }),
      node("n_end", "end", { outputs: {} }),
    ]));
    eq(e.arm?.armed, 0, "event armed:");
    eq((await jobsFor(e.id)).length, 0, "event rows:");
    const s = await saveOrchestrationGraph(U, spec("Plain flow", [
      node("n_start", "start"),
      node("n_end", "end", { outputs: {} }),
    ]));
    eq(s.arm?.armed, 0, "trigger-less armed:");
    eq((await jobsFor(s.id)).length, 0, "trigger-less rows:");
  });

  await ok("re-saving without the schedule trigger removes the arm", async () => {
    const first = await saveOrchestrationGraph(U, spec("Was scheduled", [
      schedTrigger("every Monday at 9am"),
      node("n_end", "end", { outputs: {} }),
    ]));
    eq(first.arm?.armed, 1, "first armed:");
    eq((await jobsFor(first.id)).length, 1, "first rows:");
    const again = await saveOrchestrationGraph(U, {
      ...spec("Now plain", [node("n_start", "start"), node("n_end", "end", { outputs: {} })]),
      id: first.id,
    });
    eq(again.arm?.armed, 0, "re-armed:");
    eq((await jobsFor(first.id)).length, 0, "old arm removed:");
  });

  await ok("a schedule the anchor cannot place does not block the save", async () => {
    const saved = await saveOrchestrationGraph(U, spec("Cron literal", [
      schedTrigger("0 9 * * 1"),
      node("n_end", "end", { outputs: {} }),
    ]));
    truthy(saved.id, "the save should succeed");
    eq(saved.arm?.armed, 0, "armed:");
    truthy(saved.arm?.reason, "the reason should come back");
    eq((await jobsFor(saved.id)).length, 0, "rows:");
  });

  await ok("an ordinary prompt job still carries no graph arm", async () => {
    const made = await createScheduledJob(sql, U, {
      name: "Prompt job", prompt: "Draft a summary", cadence: "daily", anchor: { atMinute: 540 },
    });
    if (!made.ok) throw new Error(made.error);
    const rows = await sql<{ graph_id: string | null }>`
      SELECT graph_id FROM buzzy_scheduled_jobs WHERE id = ${made.job.id}`;
    eq(rows[0]!.graph_id, null, "graph_id:");
  });

  console.log(`\n${pass} passed, ${fail} failed\n`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});