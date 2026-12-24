/**
 * CR-66 (#744) — tool argument schemas, the no-schema gate, parallel calls, and
 * the per-turn time and money budget.
 *
 * What this pins, in the order the card asks for it:
 *   1. EVERY registered tool has an argument schema, and the gate that says so
 *      fails when one does not (`toolsWithoutSchemas`).
 *   2. A malformed call is repaired or cleanly failed, 10 of 10, and never
 *      throws and never returns ok: true for arguments that did not validate.
 *   3. A comparison-style turn needing more than six rounds runs to completion
 *      under the new ceiling, and no sentence in the budget path says "tool
 *      limit" (the string the old pendingToolError wrote).
 *   4. Three independent calls from one message finish in under 2x the slowest
 *      call, while side-effect tools stay serial.
 *   5. Budget exhaustion asks the model ONCE for a partial answer that names
 *      what is missing.
 *   6. A round stopped BETWEEN batches keeps the results that already ran —
 *      the close-out answers from them (#776 review).
 *
 * Pure: no DB, no network, no model. Run: npx tsx scripts/test-tool-schemas.ts
 */
import { readFileSync } from "node:fs";
import { TOOL_POLICIES, toolCallBatches, runToolCallBatch, isParallelSafe } from "../src/lib/buzzy/toolRegistry";
import {
  TOOL_ARGUMENT_SCHEMAS,
  argumentSchemaFor,
  toolsWithoutSchemas,
  schemasWithoutTools,
  schemaProblems,
  validateArguments,
  checkToolArguments,
  argumentRepairMessage,
} from "../src/lib/buzzy/toolSchemas";
import {
  TOOL_BUDGET,
  turnBudgetFor,
  budgetStopFor,
  budgetCloseOutNote,
  budgetPartialAnswer,
  budgetTrace,
  estimatedCallCents,
} from "../src/lib/buzzy/budget";
import { runToolRound, closeOutMessages } from "../src/lib/buzzy/toolLoop";
import { pendingToolError } from "../src/lib/buzzy/chatToolFollowup";

let failures = 0;
function check(label: string, condition: boolean, detail?: string) {
  if (condition) {
    console.log(`  ok   ${label}`);
  } else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

const NAMES = TOOL_POLICIES.map((p) => p.name);
type Declaration = { function?: { parameters?: { properties?: Record<string, unknown>; required?: string[] } } };

console.log("1. every registered tool has a schema (the unit-test gate):");
// What a model is told it may say has to get through: a word the schema doesn't know is dropped without a sound.
const dropped = TOOL_POLICIES.flatMap((p) => Object.keys((p.schema as Declaration | undefined)?.function?.parameters?.properties ?? {})
  .filter((k) => argumentSchemaFor(p.name) && !(k in (argumentSchemaFor(p.name)!.properties ?? {}))).map((k) => `${p.name}.${k}`));
check("nothing a tool declares is dropped by its schema", dropped.length === 0, dropped.join(", "));
const missing = toolsWithoutSchemas(NAMES);
check(`all ${NAMES.length} registered tools have a schema`, missing.length === 0, missing.join(", "));
check(
  "the gate really fails for a tool without one",
  toolsWithoutSchemas([...NAMES, "teleport"]).join(",") === "teleport",
  toolsWithoutSchemas([...NAMES, "teleport"]).join(","),
);
check(
  "no schema names a tool nobody registered",
  schemasWithoutTools(NAMES).length === 0,
  schemasWithoutTools(NAMES).join(", "),
);
const shapeProblems = NAMES.flatMap((n) => schemaProblems(n, argumentSchemaFor(n)));
check("every schema is a well-formed object schema", shapeProblems.length === 0, shapeProblems.slice(0, 3).join(" | "));
check("the map is not silently empty", Object.keys(TOOL_ARGUMENT_SCHEMAS).length >= 34, String(Object.keys(TOOL_ARGUMENT_SCHEMAS).length));

// A schema must never be STRICTER than the tool's own declaration: a required
// field the model was never told about would make every honest call fail.
const stricter: string[] = [];
for (const policy of TOOL_POLICIES) {
  const declared = new Set((policy.schema as Declaration).function?.parameters?.required ?? []);
  for (const key of argumentSchemaFor(policy.name)?.required ?? []) {
    if (!declared.has(key)) stricter.push(`${policy.name}.${key}`);
  }
}
check("no schema requires a field the tool's declaration does not", stricter.length === 0, stricter.join(", "));

const wrongType: string[] = [];
for (const policy of TOOL_POLICIES) {
  const props = (policy.schema as Declaration).function?.parameters?.properties ?? {};
  for (const [key, prop] of Object.entries(argumentSchemaFor(policy.name)?.properties ?? {})) {
    const declared = props[key] as { type?: string } | undefined;
    if (declared?.type && prop.type && declared.type !== prop.type) wrongType.push(`${policy.name}.${key}: ${declared.type} vs ${prop.type}`);
  }
}
check("no schema types a field differently from its declaration", wrongType.length === 0, wrongType.join(", "));

console.log("\n2. malformed arguments: repaired or cleanly failed, 10 of 10:");
type Injected = { label: string; tool: string; args: string; expect: "repaired" | "failed" };
const INJECTIONS: Injected[] = [
  { label: "trailing comma", tool: "web_search", args: '{"query": "vat rates",}', expect: "repaired" },
  { label: "code fence", tool: "calculate", args: '```json\n{"expression": "3*1200"}\n```', expect: "repaired" },
  { label: "smart quotes", tool: "web_search", args: "{\u201cquery\u201d: \u201cprices\u201d}", expect: "repaired" },
  { label: "prose wrapper", tool: "calculate", args: 'Here are the arguments: {"expression": "2+2"}', expect: "repaired" },
  { label: "count sent as text", tool: "web_search", args: '{"query": "hoes", "count": "3"}', expect: "repaired" },
  { label: "missing required", tool: "web_search", args: '{"count": 3}', expect: "failed" },
  { label: "empty required string", tool: "read_web_page", args: '{"url": "  "}', expect: "failed" },
  { label: "enum violation", tool: "schedule_job", args: '{"action": "delete-everything"}', expect: "failed" },
  { label: "number out of range", tool: "web_search", args: '{"query": "x", "count": 99}', expect: "failed" },
  { label: "arguments not JSON at all", tool: "calculate", args: "the expression is 2+2", expect: "failed" },
];
let handled = 0;
for (const c of INJECTIONS) {
  let outcome: "repaired" | "failed" | "threw" | "wrong" = "threw";
  let detail = "";
  try {
    const got = checkToolArguments(c.tool, c.args);
    if (got.ok) {
      outcome = got.repaired ? "repaired" : "wrong";
      detail = JSON.stringify(got.value);
    } else {
      outcome = got.code === "invalid" || got.code === "unreadable" ? "failed" : "wrong";
      detail = got.error;
      // A failure must NAME the tool and be precise enough to repair from.
      if (!got.error.startsWith(c.tool) && !got.error.includes(c.tool)) outcome = "wrong";
      if (got.error.trim().length < 20) outcome = "wrong";
    }
  } catch (err) {
    outcome = "threw";
    detail = err instanceof Error ? err.message : String(err);
  }
  check(`${c.label} → ${c.expect}`, outcome === c.expect, `${outcome}: ${detail.slice(0, 120)}`);
  if (outcome === c.expect) handled += 1;
}
check("10 of 10 malformed calls repaired or cleanly failed", handled === 10, `${handled}/10`);

// Repair only what has one reading; a repaired call carries the fixed value, never
// a made-up one.
const repairedSearch = checkToolArguments("web_search", '{"query": "vat rates", "count": "3", "extra": 1}');
check(
  "a repaired call keeps its declared fields and drops the rest",
  repairedSearch.ok && repairedSearch.value.query === "vat rates" && repairedSearch.value.count === 3 && !("extra" in repairedSearch.value),
  JSON.stringify(repairedSearch),
);
const emptyObject = validateArguments("web_search", {});
check("an empty argument object fails with the field named", !emptyObject.ok && /query/.test(emptyObject.error), JSON.stringify(emptyObject));
const noTools = validateArguments("write_paper_cards", {});
check("a tool that takes no arguments accepts {}", noTools.ok === true, JSON.stringify(noTools));
const unknownTool = checkToolArguments("teleport", "{}");
check("an unregistered tool never validates as runnable", !unknownTool.ok, JSON.stringify(unknownTool));

// The repair round wording: one retry, then the call ends cleanly.
const firstTry = argumentRepairMessage("web_search", "query is required and must be text.", 1);
const secondTry = argumentRepairMessage("web_search", "query is required and must be text.", 2);
check("the first failure offers exactly one repair round", /once more/.test(firstTry) && /attempt 1 of 2/.test(firstTry), firstTry);
check("the second failure ends the call without a retry", /will not be retried/.test(secondTry), secondTry);

console.log("\n3. a comparison that needs more than six rounds finishes under the ceiling:");
const comparison = turnBudgetFor({ comparison: true });
check("a comparison turn is bounded by time, not a 6-round cap", comparison.maxRounds === TOOL_BUDGET.maxRounds && comparison.maxRounds > 6, String(comparison.maxRounds));
let legs = 0;
let stoppedAt: string | null = null;
for (let round = 0; round < 8; round++) {
  const stop = budgetStopFor(comparison, comparison.startedAt + round * 250, round, 0);
  if (stop) { stoppedAt = stop; break; }
  legs += 1;
}
check("8 rounds of calculate legs all run", legs === 8 && stoppedAt === null, `${legs} legs, stop=${stoppedAt}`);
check("the eighth leg is still inside the safety ceiling", TOOL_BUDGET.maxRounds >= 8, String(TOOL_BUDGET.maxRounds));
const budgetWords = [budgetCloseOutNote("wall-clock"), budgetCloseOutNote("cost"), budgetCloseOutNote("rounds"), budgetPartialAnswer()].join(" ");
check("no budget sentence says 'tool limit'", !/tool limit/i.test(budgetWords), budgetWords.slice(0, 160));
check("the close-out tells the model to answer from what it has", /Answer the person now/.test(budgetCloseOutNote("wall-clock")));
check("the close-out asks for what is missing", /what is still missing/.test(budgetCloseOutNote("cost")));
check(
  "the old tool-limit sentence is gone from the fallback",
  !/tool limit/i.test(String(pendingToolError([{ name: "web_search" }], ""))),
  String(pendingToolError([{ name: "web_search" }], "")),
);
const serverSource = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
check("server.ts never fails a turn with code tool_limit", !/"tool_limit"/.test(serverSource));
check("server.ts no longer caps rounds at a fixed number", !/toolMax/.test(serverSource));

console.log("\n4. independent calls run together, side effects stay serial:");
check("web_search is parallel-safe", isParallelSafe("web_search"));
check("render_document is not", !isParallelSafe("render_document"));
check("use_browser is not", !isParallelSafe("use_browser"));
check("an unregistered name is never parallel-safe", !isParallelSafe("teleport"));
check(
  "three independent calls form one batch",
  JSON.stringify(toolCallBatches(["web_search", "read_web_page", "calculate"], 4)) === "[[0,1,2]]",
  JSON.stringify(toolCallBatches(["web_search", "read_web_page", "calculate"], 4)),
);
check(
  "a side-effect call gets a batch of its own, in order",
  JSON.stringify(toolCallBatches(["web_search", "render_document", "read_web_page"], 4)) === "[[0],[1],[2]]",
  JSON.stringify(toolCallBatches(["web_search", "render_document", "read_web_page"], 4)),
);
check(
  "a batch never exceeds the concurrency limit",
  JSON.stringify(toolCallBatches(["calculate", "calculate", "calculate", "calculate", "calculate"], 4)) === "[[0,1,2,3],[4]]",
  JSON.stringify(toolCallBatches(["calculate", "calculate", "calculate", "calculate", "calculate"], 4)),
);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const SLOW = 120;
// Three calls that each take SLOW ms. Together they must take about SLOW, not 3x.
const batch = toolCallBatches(["web_search", "read_web_page", "calculate"], TOOL_BUDGET.maxConcurrentCalls)[0]!;
const started = Date.now();
await runToolCallBatch(batch, async () => { await sleep(SLOW); return true; });
const parallelMs = Date.now() - started;
check(
  // 2x, not 1.5x: a scheduler hiccup of 60ms fails 1.5x on a 120ms slowest call
  // (measured 182-189ms vs 180ms on an idle host, 2026-12-16) while 3x serial is
  // still far outside the bound, so parallelism is still what the check proves.
  `three ${SLOW}ms calls finish in under 2x the slowest (${parallelMs}ms < ${SLOW * 2}ms)`,
  parallelMs < SLOW * 2,
  `${parallelMs}ms`,
);

// The other half of the same property: a side-effect tool is never overlapped,
// so three of them take the sum, and no two are ever running at once.
let running = 0;
let peak = 0;
const serialStart = Date.now();
for (const one of toolCallBatches(["render_document", "write_paper_cards", "schedule_job"], 4)) {
  await runToolCallBatch(one, async () => {
    running += 1;
    peak = Math.max(peak, running);
    await sleep(40);
    running -= 1;
    return true;
  });
}
const serialMs = Date.now() - serialStart;
check("side-effect calls never overlap", peak === 1, `peak ${peak}`);
check("side-effect calls are run one after another", serialMs >= 120, `${serialMs}ms`);

console.log("\n5. budget exhaustion asks once, with what the turn has:");
check("a chat turn's default wall clock is the card's 60s", TOOL_BUDGET.wallClockMs === 60_000, String(TOOL_BUDGET.wallClockMs));
check("a browser turn gets a longer clock", TOOL_BUDGET.browserWallClockMs > TOOL_BUDGET.wallClockMs, String(TOOL_BUDGET.browserWallClockMs));
check("a metered call is estimated, a free one is not", estimatedCallCents("metered") > 0 && estimatedCallCents("free") === 0);
const tiny = { ...turnBudgetFor({}), wallClockMs: 50, costCents: 8 };
check("the wall clock stops a slow turn", budgetStopFor(tiny, tiny.startedAt + 60, 0, 0) === "wall-clock");
check("the cost stops an expensive one", budgetStopFor(tiny, tiny.startedAt, 0, 8) === "cost");
check("the round ceiling stops a runaway one", budgetStopFor({ ...tiny, wallClockMs: 1e9, costCents: 1e9 }, tiny.startedAt, TOOL_BUDGET.maxRounds, 0) === "rounds");
check("a turn inside its budget is not stopped", budgetStopFor(turnBudgetFor({}), Date.now(), 1, 4) === null);

// The turn's own close-out: the loop stops, and the model is asked EXACTLY once.
async function simulateTurn(budget: typeof tiny, rounds: number) {
  let asked = 0;
  let messages: string[] = [];
  let stop: ReturnType<typeof budgetStopFor> = null;
  for (let round = 0; round < rounds; round++) {
    stop = budgetStopFor(budget, budget.startedAt + round * 100, round, 0);
    if (stop) break;
  }
  if (stop) {
    asked += 1;
    messages = [budgetCloseOutNote(stop)];
  }
  return { asked, messages, stop };
}
const exhausted = await simulateTurn(tiny, 4);
check("an exhausted turn asks the model once, not per call", exhausted.asked === 1, String(exhausted.asked));
check("the ask is a partial-answer instruction", /using ONLY what the tool results above already say/.test(exhausted.messages[0] ?? ""));
const within = await simulateTurn({ ...turnBudgetFor({}), wallClockMs: 1e9, costCents: 1e9 }, 3);
check("a turn inside its budget is never asked to wrap up", within.asked === 0 && within.stop === null);

const trace = budgetTrace(turnBudgetFor({ comparison: true }), {
  rounds: 8, calls: 9, parallelCalls: 8, estimatedCents: 36, stop: "cost", repairedCalls: 1,
});
check(
  "the trace carries every budget number in one place",
  ["kind", "wallClockMs", "maxRounds", "rounds", "costCents", "estimatedCents", "calls", "stop"].every((k) => k in trace),
  JSON.stringify(trace),
);
check("the trace says which ceiling stopped the turn", trace.stop === "cost", String(trace.stop));

console.log("\n6. a round stopped BETWEEN batches keeps the results that ran (#776 review):");
// The review's scenario, made deterministic: two metered searches share a batch
// (read-only calls batch together), and the side-effect call after them keeps a
// batch of its own. A budget whose cost ceiling is exactly two metered calls
// stops the round between those batches — after the searches already ran.
const roundBudget = { ...turnBudgetFor({}), wallClockMs: 1e9, costCents: estimatedCallCents("metered") * 2 };
const roundCalls = [{ name: "web_search" }, { name: "web_search" }, { name: "schedule_job" }];
check(
  "the fixture really is two batches",
  toolCallBatches(roundCalls.map((c) => c.name), TOOL_BUDGET.maxConcurrentCalls).length === 2,
  JSON.stringify(toolCallBatches(roundCalls.map((c) => c.name), TOOL_BUDGET.maxConcurrentCalls)),
);
const ranInRound: string[] = [];
const midRound = await runToolRound({
  messages: [{ role: "user", content: "find me the lease deadlines" }],
  carried: [],
  reply: { content: "Looking those up.", toolCalls: roundCalls },
  budget: roundBudget,
  iteration: 0,
  toolCents: 0,
  callsRun: 0,
  callsInParallel: 0,
  runToolCall: async (call, index) => {
    ranInRound.push(`${call.name}#${index}`);
    return [{ role: "user", content: `RESULT ${call.name} #${index}: the lease deadlines` }];
  },
});
check("the round stopped between batches, not after them", midRound.stopped === "cost", String(midRound.stopped));
check(
  "the batches before the stop ran — and only those",
  ranInRound.length === 2 && ranInRound.includes("web_search#0") && ranInRound.includes("web_search#1"),
  ranInRound.join(","),
);
check(
  "the round's counters count the calls that ran",
  midRound.callsRun === 2 && midRound.toolCents === estimatedCallCents("metered") * 2,
  `${midRound.callsRun} calls ${midRound.toolCents}c`,
);
const roundText = midRound.followUpMessages.map((m) => m.content).join("\n");
check("the round's follow-up keeps the assistant message that made the calls", roundText.includes("Looking those up."));
check(
  "the round's follow-up keeps every completed result",
  roundText.includes("RESULT web_search #0") && roundText.includes("RESULT web_search #1"),
  roundText.slice(0, 120),
);
check("the follow-up never shows a result for a call that did not run", !roundText.includes("schedule_job"));
// What the person's turn actually sends the model: the close-out is built from
// the round's own follow-up messages, so the results that already ran are in
// front of the model when it is told to answer from them.
const closing = closeOutMessages(midRound.followUpMessages, midRound.stopped);
check(
  "the close-out is the round's follow-up plus one instruction",
  closing.length === midRound.followUpMessages.length + 1 && /using ONLY what the tool results above already say/.test(closing[closing.length - 1]!.content),
);
check(
  "the completed results reach the close-out",
  closing.some((m) => m.content.includes("RESULT web_search #0")) && closing.some((m) => m.content.includes("RESULT web_search #1")),
);
// And the same round with room to breathe completes: every batch runs, no stop.
const openRound = await runToolRound({
  messages: [{ role: "user", content: "find me the lease deadlines" }],
  carried: [],
  reply: { content: "Looking those up.", toolCalls: roundCalls },
  budget: { ...roundBudget, costCents: 1e9 },
  iteration: 0,
  toolCents: 0,
  callsRun: 0,
  callsInParallel: 0,
  runToolCall: async (call, index) => [{ role: "user", content: `RESULT ${call.name} #${index}` }],
});
check("a round inside its budget runs every batch and does not stop", openRound.stopped === null && openRound.callsRun === 3, `${openRound.stopped} ${openRound.callsRun}`);

console.log(failures === 0 ? "\nPASS tool-schemas" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
