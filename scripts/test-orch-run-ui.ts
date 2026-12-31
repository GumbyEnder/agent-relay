/**
 * CR-43 (slice 1) — the Orchestrate page's Run control.
 *
 * The Run button starts a saved Phase-1 flow through the existing executor
 * (POST /api/buzzy/graphs/:id/run), shows live status from GET /api/buzzy/runs/:id,
 * offers Approve in place when the run stops at an approval node (posting to
 * POST /api/buzzy/runs/:id/approve), and keeps the run id across a refresh (URL
 * `?run=` and localStorage). This test pins two things:
 *
 *   1. the page actually wires those controls — the button ids, the fetch URLs, the
 *      URL/localStorage persistence, and the plain-language status words (static
 *      checks on public/buzzy/orchestrate.html, like test-run-orchestration.ts);
 *   2. the behaviour the controls rest on, against the REAL migrations on PGlite:
 *      a run starts, moves to awaiting_approval at a gate, the step after the gate
 *      does not run until the owner approves, resume finishes it, and a second
 *      account gets the same answer as a graph that does not exist.
 *
 *   run: npx tsx scripts/test-orch-run-ui.ts
 */
import { readFileSync } from "node:fs";
import { getSql } from "@/lib/db";
import { saveOrchestrationGraph } from "@/lib/buzzy/graphs";
import { readRun, resumeRun, startRun } from "@/lib/buzzy/runner";
import { ORCH_SCHEMA, ORCH_SCHEMA_VERSION } from "@/lib/buzzy/orchestration";

if (process.env.DATABASE_URL) {
  console.error("refusing to run: DATABASE_URL is set, and this test must not touch a real database.");
  process.exit(1);
}

let failures = 0;
function check(name: string, cond: unknown, detail = "") {
  const ok = Boolean(cond);
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : "  — " + detail}`);
  if (!ok) failures++;
}

const page = readFileSync("public/buzzy/orchestrate.html", "utf8");

// ── 1. the page wires the control ──────────────────────────────────────
check("the toolbar has a Run button", /id="btnRun"/.test(page));
check("the toolbar has an Approve button (hidden until it waits)", /id="btnApprove"/.test(page));
check("the toolbar has a run-status target", /id="runStatus"/.test(page));
check("Run starts through the existing executor", /\/api\/buzzy\/graphs\/"[^"]*\/run/.test(page) || /"\/api\/buzzy\/graphs\/" \+ encodeURIComponent\(graphId\) \+ "\/run"/.test(page));
check("status reads from GET /api/buzzy/runs/:id", page.includes("/api/buzzy/runs/") && page.includes("fetchRun"));
check("Approve posts to the existing resume path", page.includes("/approve") && page.includes("approveNow"));
check("the run id rides in the URL", page.includes('u.set("run"') && page.includes('u.set("graph"'));
check("the run id persists in localStorage", page.includes("bz_orch_active_run"));
check("the status words are plain", ["Waiting for you to approve", "Running", "Failed", "Done"].every((w) => page.includes(w)));

// The inline script is not parsed by vite, so it must compile on its own.
function inlineBlocks(html: string): string[] {
  const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  const out: string[] = [];
  let m;
  while ((m = re.exec(html))) if (!/\bsrc\s*=/.test(m[1] || "")) out.push(m[2]);
  return out;
}
check("every inline script block parses (new Function)", inlineBlocks(page).every((b) => { try { new Function(b); return true; } catch { return false; } }));

// ── spec builders (the same shapes test-run-orchestration.ts uses) ─────
type N = { id: string; type: string; name: string; config?: Record<string, unknown>; x?: number; y?: number };
const node = (id: string, type: string, name: string, config: Record<string, unknown> = {}): N => ({ id, type, name, config, x: 0, y: 0 });
const edge = (from: string, to: string, fromPort = "out") => ({ from: { node: from, port: fromPort }, to: { node: to, port: "in" } });
function piece(id: string, name: string, nodes: N[], edges: unknown[] = []) {
  return {
    schema: ORCH_SCHEMA,
    schemaVersion: ORCH_SCHEMA_VERSION,
    id,
    name,
    direction: "TD",
    grid: 16,
    entry: nodes[0]!.id,
    params: [],
    policy: { maxConcurrency: 1, budgetSec: 900, onError: "stop" },
    nodes,
    edges: edges.length ? edges : nodes.slice(1).map((n, i) => edge(nodes[i]!.id, n.id)),
    meta: {},
  };
}

async function main() {
  const run = Date.now().toString(36);
  const USER = `cr43_${run}`;
  const OTHER = `cr43o_${run}`;

  const sql = await getSql();
  await sql`SELECT 1`;

  // start → calculate → end: runs to done with no model call.
  const calc = await saveOrchestrationGraph(USER, piece("graph_cr43_calc", "Calc flow", [
    node("n_start", "start", "Start"),
    node("n_calc", "tool", "The sum", { tool: "calculate", args: { expression: "6*7" }, output: { name: "output" } }),
    node("n_end", "end", "End", { outputs: {} }),
  ]));

  // start → approval → calculate → end: stops at the gate until the owner approves.
  const gated = await saveOrchestrationGraph(USER, piece("graph_cr43_gated", "Gated flow", [
    node("n_start", "start", "Start"),
    node("n_gate", "approval", "Approve it", { prompt: "Check the draft", approver: "owner" }),
    node("n_calc", "tool", "The sum after the gate", { tool: "calculate", args: { expression: "2+2" }, output: { name: "output" } }),
    node("n_end", "end", "End", { outputs: {} }),
  ], [
    edge("n_start", "n_gate"),
    edge("n_gate", "n_calc", "approved"),
    edge("n_calc", "n_end"),
  ]));
  check("fixtures saved", !!(calc.id && gated.id));

  // ── 2. run starts, and a read-only flow finishes ──────────────────────
  const started = await startRun(USER, calc.id);
  check("a run starts and a read-only flow finishes", started.status === "done", `${started.status} ${started.runId}`);
  check("the start returns a run id", started.runId.startsWith("run_"), started.runId);

  // ── 3. status transitions: running → awaiting_approval at the gate ────
  const gate = await startRun(USER, gated.id);
  check("a flow with an approval node stops", gate.status === "awaiting_approval", String(gate.status));
  const paused = await readRun(USER, gate.runId);
  check("status reads back awaiting_approval", paused?.status === "awaiting_approval", String(paused?.status));
  const awaiting = (paused?.results ?? []).filter((r) => r.status === "awaiting_approval");
  check("exactly the gate is waiting", awaiting.length === 1 && awaiting[0]!.node_key === "n_gate", JSON.stringify(awaiting.map((r) => r.node_key)));
  const awaitingTitle = (awaiting[0]?.output as { title?: string } | null)?.title;
  check("the waiting step is named for the page's words", awaitingTitle === "Approve it", String(awaitingTitle));
  check("the step after the gate did not run yet", !(paused?.results ?? []).some((r) => r.node_key === "n_calc" && r.status === "done"), "n_calc ran early");

  // ── 4. the owner's approval resumes and finishes it ───────────────────
  const resumed = await resumeRun(USER, gate.runId);
  check("the owner's approval resumes the run", resumed.status === "done", String(resumed.status));
  const after = await readRun(USER, gate.runId);
  check("after approval the run is done", after?.status === "done", String(after?.status));
  check("and the step ran exactly once, after the gate", after?.results.filter((r) => r.node_key === "n_calc" && r.status === "done").length === 1, String(after?.results.length));

  // ── 5. ownership: a second account is refused like a missing graph ────
  const theirStart = await startRun(OTHER, gated.id).then(() => "").catch((e: Error) => e.message);
  const missingStart = await startRun(USER, "graph_missing0000").then(() => "").catch((e: Error) => e.message);
  check("a second account gets the same start error as a missing graph", theirStart !== "" && theirStart === missingStart, JSON.stringify({ theirStart, missingStart }));

  check("a second account cannot read the run", (await readRun(OTHER, gate.runId)) === null);
  check("a missing run reads the same as a missing graph's", (await readRun(USER, "run_missing0000")) === null);

  const theirResume = await resumeRun(OTHER, gate.runId).then(() => "").catch((e: Error) => e.message);
  check("a second account cannot resume the run", /No such run/.test(theirResume), theirResume);

  console.log(`\n${failures === 0 ? "orch-run-ui: all checks passed" : `${failures} check(s) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
