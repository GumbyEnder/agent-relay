/**
 * CR-39 — "run my weekly research flow": start a saved orchestration from Talk.
 *
 * What this proves, in the order the brief asked for it:
 *   1. the ask detector fires on a clear request to run a saved flow ("run my weekly
 *      research flow", "start the onboarding orchestration", "kick off the supplier
 *      pipeline") and on a status question about one ("is my research flow done?",
 *      "how is run_ab12cd going?"), and stays quiet on a document ("run the cash flow
 *      forecast"), an idiom ("go with the flow"), a bare "run the numbers", and on
 *      ordinary chat;
 *   2. policy: registered on the always gate, offered on an ordinary turn's context,
 *      metered (it spends the owner's model calls), starts work, no egress, kept in
 *      Lockdown, with a wall clock and a byte cap;
 *   3. server wiring: the ask opens the tool surface, the call is forced on that turn
 *      and takes precedence over the scheduled-job ask, the tool is told in the prompt,
 *      the executor takes the person from the session and only words from the model,
 *      the result is framed as DATA and clamped, TOOL_ECHO carries the name, the board
 *      card is named, and a run turn still goes (no one-mode choice);
 *   4. the tool module never writes a row itself (the runner does), never calls the
 *      network or a model, and never touches Honey, Drops or a plan;
 *   5. real DB, real migrations (PGlite) and the REAL runner: a flow is started by id
 *      and by exact name; a spoken name matches in either direction; an ambiguous name
 *      is refused WITH the candidates and starts nothing; an unknown name is refused
 *      with what the account holds; a gate stops the run at awaiting_approval and the
 *      step after it does not run until the owner's approve route resumes it; a
 *      foreign graph id and a foreign run id are the same answer as one that does not
 *      exist (negative test); Lockdown refuses a flow with an egress step before any
 *      model call; `status` reads a run back in plain statuses.
 *
 * Runs the REAL module and the REAL tool policy against the REAL migrations on PGlite.
 *
 *   run: npx tsx scripts/test-run-orchestration.ts
 */
import { readFileSync } from "node:fs";
import { getSql } from "@/lib/db";
import { saveOrchestrationGraph } from "@/lib/buzzy/graphs";
import { readRun, resumeRun } from "@/lib/buzzy/runner";
import { asksToRunOrchestration, runOrchestration } from "@/lib/buzzy/runOrchestration";
import { ORCH_SCHEMA, ORCH_SCHEMA_VERSION } from "@/lib/buzzy/orchestration";
import { clampResult, offeredToolNames, policyFor, refusalFor } from "@/lib/buzzy/toolRegistry";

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

const src = (p: string) => readFileSync(p, "utf8");
const serverSrc = src("src/lib/buzzy/server.ts");
const moduleSrc = src("src/lib/buzzy/runOrchestration.ts");

const run = Date.now().toString(36);
const USER = `cr39_${run}`;
const OTHER = `cr39o_${run}`;

// ── spec builders (the same shapes test-orch-run.ts uses) ─────────────────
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

/** start → calculate (no model call) → end. */
function calcFlow(id: string, name: string, extra: N[] = [], extraEdges: unknown[] = []) {
  return piece(id, name, [
    node("n_start", "start", "Start"),
    node("n_calc", "tool", "The sum", { tool: "calculate", args: { expression: "6*7" }, output: { name: "output" } }),
    ...extra,
    node("n_end", "end", "End", { outputs: {} }),
  ], extraEdges);
}

async function main() {
  // ── 1. the ask detector ───────────────────────────────────────────────
  const asks = [
    "run my weekly research flow",
    "Run the weekly research flow",
    "start the onboarding orchestration",
    "kick off the supplier pipeline",
    "run our saved workflow",
    "is my research flow done?",
    "what's the status of the onboarding workflow",
    "how is run_ab12cd going?",
    "did my supplier pipeline finish?",
  ];
  for (const m of asks) check(`asks: ${m}`, asksToRunOrchestration(m));

  const quiet = [
    "run the cash flow forecast for next quarter",
    "draft the cash flow statement",
    "the deal is going with the flow",
    "run the numbers on this quote",
    "start a report on the suppliers",
    "what's the workflow here?",
    "I ran into the supplier yesterday",
    "",
  ];
  for (const m of quiet) check(`quiet: ${m || "(empty)"}`, !asksToRunOrchestration(m));

  // ── 2. policy ─────────────────────────────────────────────────────────
  const pol = policyFor("run_orchestration");
  check("registered", !!pol);
  check("on the always gate", pol?.gate === "always", String(pol?.gate));
  check("offered", pol?.offered === true);
  check("metered — it spends the owner's model calls", pol?.cost === "metered", String(pol?.cost));
  check("starts work", pol?.sideEffects === "starts-work", String(pol?.sideEffects));
  check("no egress of its own (the runner holds the flow's steps)", !pol?.egress);
  check("has a wall clock and a byte cap", (pol?.timeoutMs ?? 0) > 0 && (pol?.maxResultBytes ?? 0) > 0, JSON.stringify(pol));
  check("its wall clock allows a run, not just a reply", (pol?.timeoutMs ?? 0) >= 60_000, String(pol?.timeoutMs));
  check("offered on an ordinary turn's context", offeredToolNames({ draftGateOpen: false }).includes("run_orchestration"));
  check("still offered in Lockdown (the runner refuses egress steps itself)", offeredToolNames({ draftGateOpen: false, lockdown: true }).includes("run_orchestration"));
  check("a live tool has no refusal", refusalFor("run_orchestration", { draftGateOpen: false }) === null);
  const schema = pol?.schema as { function?: { name?: string; parameters?: { properties?: Record<string, unknown> } } };
  check("the schema is the module's", schema?.function?.name === "run_orchestration", JSON.stringify(schema?.function?.name));
  check("it takes action, graph and run", ["action", "graph", "run"].every((k) => !!schema?.function?.parameters?.properties?.[k]));
  check("a result is clamped by policy", /trimmed at 8000/.test(clampResult("run_orchestration", "x".repeat(9000))));

  // ── 3. server wiring ──────────────────────────────────────────────────
  // CR-61 moved the surface decision and the forced-tool ternary from
  // server.ts into toolSelect.ts (opensToolSurface + FORCED_RULES). Guarantees
  // unchanged, pinned at the new home: the run-flow ask opens the tool
  // surface; the forced call is run_orchestration unless the schedule-job ask
  // beats it (same precedence the old ternary carried); and the run_orchestration
  // rule stays ahead of the schedule_job rule in the array, which is what
  // makes "run this flow" win over "remind me about this flow".
  const selSrc = src("src/lib/buzzy/toolSelect.ts");
  const surfaceFn = (selSrc.match(/export function opensToolSurface[\s\S]*?\n\}/) ?? [""])[0];
  check("the ask opens the tool surface", /a\.runFlow \|\|/.test(surfaceFn), surfaceFn.slice(0, 200));
  check(
    "the call is forced on that turn",
    /tool: "run_orchestration",\s*\n\s*why: [^\n]*\n\s*when: \(a, f\) => a\.runFlow && !a\.scheduleJob && notBeatenBy\(a, f\),/.test(selSrc),
    (selSrc.match(/tool: "run_orchestration"[\s\S]{0,220}/) ?? [""])[0],
  );
  check(
    "the forced call comes before the scheduled-job one",
    selSrc.indexOf('tool: "run_orchestration"') < selSrc.indexOf('tool: "schedule_job"'),
    "run_orchestration rule must precede the schedule_job rule in FORCED_RULES",
  );
  check("a run turn goes (no one-mode choice)", /scheduleAsk \|\| scheduleJobAsk \|\| runFlowAsk \? \{ kind: "go"/.test(serverSrc));
  check("the prompt tells the model to call it", /const runFlowRule = runFlowAsk[\s\S]{0,900}run_orchestration now/.test(serverSrc));
  check("the prompt forbids claiming an approval", /const runFlowRule = runFlowAsk[\s\S]{0,1200}have not " \+\n\s*"approved it/.test(serverSrc) || /RUN A FLOW[\s\S]{0,700}you have not/.test(serverSrc));
  check("the prompt rides with the persona", /scheduleJobRule \+ runFlowRule/.test(serverSrc));
  check("the executor runs the tool", /if \(tc\.name === "run_orchestration"\)/.test(serverSrc));
  check("the executor clamps its result", /clampResult\("run_orchestration"/.test(serverSrc));
  // The refusal text is built by refusalWithData (with the candidates it refused with);
  // scripts/test-refusal-data.ts pins the words, this pins that this executor uses it.
  check("the executor refuses through refusalWithData", /refusalWithData\(\s*"run_orchestration"/.test(serverSrc));
  check("the result is framed as the owner's own data", /run_orchestration result \(the owner's own saved flows/.test(serverSrc));
  check("TOOL_ECHO carries the name", /TOOL_ECHO = \/[^\n]*run_orchestration/.test(serverSrc));
  check("the board card is named", /run_orchestration: "Run a saved flow"/.test(serverSrc));

  // ── 4. the module's own promises ──────────────────────────────────────
  check("the tool module never writes a row itself", !/INSERT\s+INTO|UPDATE\s+\w+\s+SET|DELETE\s+FROM/i.test(moduleSrc));
  check("the tool module calls no model and no network", !/\bfetch\s*\(|chatCompletion|createCompletion/.test(moduleSrc));
  check("nothing here touches Honey, Drops or a plan", !/honey|drops|ledger|plan_id|stripe/i.test(moduleSrc), moduleSrc.match(/honey|drops|ledger|plan_id|stripe/i)?.[0] ?? "");
  check("it cannot send or post anything", !/\bsend(Mail|Message|Email)?\s*\(|webhook|publish\(/i.test(moduleSrc));
  check("it never approves or resumes a run", !/\bresumeRun\s*\(/.test(moduleSrc));

  // ── 5. real DB, real migrations, the real runner ──────────────────────
  const sql = await getSql();

  const weekly = await saveOrchestrationGraph(USER, calcFlow("graph_cr39_weekly", "Weekly research"));
  const archive = await saveOrchestrationGraph(USER, calcFlow("graph_cr39_archive", "Weekly research archive"));
  const dupA = await saveOrchestrationGraph(USER, calcFlow("graph_cr39_dupa", "Quarterly close"));
  const dupB = await saveOrchestrationGraph(USER, calcFlow("graph_cr39_dupb", "quarterly close"));
  const gated = await saveOrchestrationGraph(USER, piece("graph_cr39_gated", "Gated flow", [
    node("n_start", "start", "Start"),
    node("n_gate", "approval", "Approve it", { prompt: "Check the draft", approver: "owner" }),
    node("n_calc", "tool", "The sum after the gate", { tool: "calculate", args: { expression: "2+2" }, output: { name: "output" } }),
    node("n_end", "end", "End", { outputs: {} }),
  ], [
    edge("n_start", "n_gate"),
    edge("n_gate", "n_calc", "approved"),
    edge("n_calc", "n_end"),
  ]));
  const webby = await saveOrchestrationGraph(USER, piece("graph_cr39_web", "Web flow", [
    node("n_start", "start", "Start"),
    node("n_web", "tool", "Search", { tool: "web_search", args: { query: "x" }, output: { name: "output" } }),
    node("n_end", "end", "End", { outputs: {} }),
  ]));
  const theirs = await saveOrchestrationGraph(OTHER, calcFlow("graph_cr39_theirs", "Their flow"));
  check("fixtures saved", !!(weekly.id && archive.id && dupA.id && dupB.id && gated.id && webby.id && theirs.id));

  const runsOf = async (user: string) =>
    Number((await sql`SELECT count(*)::int AS n FROM buzzy_graph_runs WHERE user_id = ${user}`)[0]?.n ?? 0);
  const runRow = async (id: string) => (await sql`SELECT id, user_id, graph_id, status FROM buzzy_graph_runs WHERE id = ${id}`)[0] ?? null;

  // 5a. by exact name, the person's words.
  const byName = await runOrchestration(USER, { action: "run", graph: "Weekly research" });
  check("a flow runs when named exactly", byName.ok && byName.runId.startsWith("run_"), JSON.stringify(byName));
  check("the reply names the flow it started", byName.ok && byName.graph.id === weekly.id && byName.graph.title === "Weekly research", JSON.stringify(byName.ok ? byName.graph : byName));
  check("the run row is the person's and the flow's", byName.ok && (await runRow(byName.runId))?.graph_id === weekly.id && (await runRow(byName.ok ? byName.runId : ""))?.user_id === USER);
  check("a read-only flow finishes", byName.ok && byName.status === "done", byName.ok ? byName.status : JSON.stringify(byName));
  check("its steps are reported in order", byName.ok && byName.steps.map((s) => s.key).join() === "n_start,n_calc,n_end", byName.ok ? byName.steps.map((s) => `${s.key}:${s.status}`).join() : "");
  check("nothing is awaiting approval", byName.ok && byName.awaitingApproval === false);

  // 5b. by id.
  const byId = await runOrchestration(USER, { action: "run", graph: archive.id });
  check("a flow runs when given its id", byId.ok && byId.graph.id === archive.id, JSON.stringify(byId.ok ? byId.graph : byId));

  // 5c. a spoken name matches in either direction.
  const spoken = await runOrchestration(USER, { action: "run", graph: "weekly research" });
  check("a spoken name resolves (exact, case-insensitive)", spoken.ok && spoken.graph.id === weekly.id, JSON.stringify(spoken.ok ? spoken.graph : spoken));

  // 5d. ambiguity is refused with candidates and starts nothing.
  const beforeDup = await runsOf(USER);
  const dup = await runOrchestration(USER, { action: "run", graph: "Quarterly close" });
  check("two flows sharing one name are ambiguous", !dup.ok && dup.code === "ambiguous", JSON.stringify(dup));
  check("both candidates are named", !dup.ok && (dup.candidates?.length ?? 0) === 2, JSON.stringify(!dup.ok ? dup.candidates : ""));
  check("an ambiguous name starts nothing", (await runsOf(USER)) === beforeDup, String(await runsOf(USER)));

  const partial = await runOrchestration(USER, { action: "run", graph: "weekly" });
  check("a name matching two flows is ambiguous too", !partial.ok && partial.code === "ambiguous" && (partial.candidates?.length ?? 0) === 2, JSON.stringify(partial));

  // 5e. unknown and foreign are refused with what the account holds.
  const unknown = await runOrchestration(USER, { action: "run", graph: "nonsense flow" });
  check("an unknown name is refused", !unknown.ok && unknown.code === "unknown_graph", JSON.stringify(unknown));
  check("it names what the account does hold", !unknown.ok && (unknown.available?.length ?? 0) >= 4, JSON.stringify(!unknown.ok ? unknown.available : ""));
  const foreign = await runOrchestration(USER, { action: "run", graph: theirs.id });
  check("another account's graph id is unknown, not runnable", !foreign.ok && foreign.code === "unknown_graph", JSON.stringify(foreign));
  const theirRun = await runOrchestration(OTHER, { action: "run", graph: "Their flow" });
  check("the other account's run starts on its own account", theirRun.ok && theirRun.status === "done", JSON.stringify(theirRun.ok ? theirRun.status : theirRun));
  const foreignRun = await runOrchestration(USER, { action: "status", run: theirRun.ok ? theirRun.runId : "run_none" });
  check("another account's run is not readable", !foreignRun.ok && foreignRun.code === "not_found", JSON.stringify(foreignRun));

  // 5f. a gate stops the run and stays stopped until the owner approves.
  const gate = await runOrchestration(USER, { action: "run", graph: "Gated flow" });
  check("a flow with an approval node stops", gate.ok && gate.status === "awaiting_approval", JSON.stringify(gate.ok ? gate.status : gate));
  check("the reply says it is waiting, and on which step", gate.ok && gate.awaitingApproval === true && gate.waitingOn === "Approve it", gate.ok ? JSON.stringify({ a: gate.awaitingApproval, w: gate.waitingOn }) : "");
  const gatedRead = gate.ok ? await readRun(USER, gate.runId) : null;
  check("the step after the gate did not run", !!gatedRead && !gatedRead.results.some((r) => r.node_key === "n_calc"), JSON.stringify(gatedRead?.results.map((r) => `${r.node_key}:${r.status}`)));
  check("the tool did not approve anything", gate.ok && (await runRow(gate.runId))?.status === "awaiting_approval");
  // The owner's own approve route is the only way on — resumeRun is that route's function.
  const resumed = gate.ok ? await resumeRun(USER, gate.runId) : null;
  check("the owner's approval resumes the run", resumed?.status === "done", JSON.stringify(resumed));
  const afterResume = gate.ok ? await readRun(USER, gate.runId) : null;
  check("and the step ran exactly once, after the gate", !!afterResume && afterResume.results.filter((r) => r.node_key === "n_calc" && r.status === "done").length === 1, JSON.stringify(afterResume?.results.map((r) => `${r.node_key}:${r.status}`)));

  // 5g. status reads a run back in plain statuses.
  const status = gate.ok ? await runOrchestration(USER, { action: "status", run: gate.runId }) : null;
  check("status reports the run's own status", !!status && status.ok && status.status === "done", JSON.stringify(status));
  check("status reports no approval waiting once it is done", !!status && status.ok && status.awaitingApproval === false);
  const noRun = await runOrchestration(USER, { action: "status", run: "run_missing0000" });
  check("an unknown run id is refused", !noRun.ok && noRun.code === "not_found", JSON.stringify(noRun));
  const noId = await runOrchestration(USER, { action: "status" });
  check("a status ask with no run id asks which run", !noId.ok && noId.code === "bad_request", JSON.stringify(noId));

  // 5h. Lockdown refuses a flow with an egress step before spending a call.
  await sql`INSERT INTO buzzy_privacy_mode (user_id, mode) VALUES (${USER}, 'lockdown')`;
  const beforeLock = await runsOf(USER);
  const locked = await runOrchestration(USER, { action: "run", graph: "Web flow" });
  check("Lockdown refuses a flow with a web step", !locked.ok && locked.code === "cannot_run", JSON.stringify(locked));
  check("the refusal names the web step", !locked.ok && /web_search/.test(locked.error) && /Lockdown/i.test(locked.error), !locked.ok ? locked.error : "");
  check("and no run row was written", (await runsOf(USER)) === beforeLock, String(await runsOf(USER)));
  await sql`DELETE FROM buzzy_privacy_mode WHERE user_id = ${USER}`;

  // 5i. the flow actually did something real (not a stub): the sum is in the run.
  const finalRun = byName.ok ? await readRun(USER, byName.runId) : null;
  check("the flow's own step output is in the run", !!finalRun && /42/.test(JSON.stringify(finalRun.results.find((r) => r.node_key === "n_calc")?.output)), JSON.stringify(finalRun?.results.find((r) => r.node_key === "n_calc")?.output));

  console.log(`\n${failures === 0 ? "run_orchestration: all checks passed" : `${failures} check(s) FAILED`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
