/**
 * CR-35 — the step-tool table and the two tool rules in the validator.
 *
 * Hermetic and offline: the table is data, the rules are pure functions and the one
 * fixture read is the existing golden flow.
 *   npx tsx scripts/test-orch-tools.ts
 *
 * What it holds us to:
 *   - the table and TOOL_POLICIES cannot drift: every step tool resolves in the chat
 *     registry (except the four declared-only outbound channels, which have no backend
 *     by design), and its scope agrees with what the registry says it touches;
 *   - the registry cannot grow a tool nobody classified;
 *   - Phase 1 is exactly the nine names in the ticket — a new runnable step is a
 *     deliberate edit, never a side effect;
 *   - an outbound step is blocked unless EVERY path to it passes an approval's
 *     `approved` exit (rejected does not count, needsApproval does not count), across a
 *     plain flow, a rejected-only path, a second unapproved branch, a parallel join and
 *     a loop;
 *   - an unknown name warns and still saves; a real-but-not-yet tool does not warn; a
 *     sub-flow warns because its own steps are not in this spec.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TOOL_POLICIES } from "../src/lib/buzzy/toolRegistry";
import {
  ORCH_TOOLS,
  isKnownOrchTool,
  orchStepToolNames,
  orchToolGroups,
} from "../src/lib/buzzy/orchTools";
import { validateOrchestration } from "../src/lib/buzzy/orchestration";

let pass = 0;
let fail = 0;
const ok = (name: string, fn: () => void) => {
  try {
    fn();
    pass++;
    console.log(`  ok   ${name}`);
  } catch (e) {
    fail++;
    console.log(`  FAIL ${name} — ${(e as Error).message}`);
  }
};
const truthy = (v: unknown, msg = "expected truthy") => {
  if (!v) throw new Error(msg);
};
const eq = (a: unknown, b: unknown, msg = "") => {
  const A = JSON.stringify(a);
  const B = JSON.stringify(b);
  if (A !== B) throw new Error(`${msg} expected ${B}, got ${A}`);
};

// ── a tiny spec builder, so each case reads as the flow it describes ──────────
type Bridge = { node: string; port: string };
const NODE_CONFIG: Record<string, Record<string, unknown>> = {
  start: {},
  end: { outputs: {} },
  agent: { prompt: "Produce the work product." },
  tool: { tool: "web_search" },
  approval: { prompt: "Check this before it goes on." },
  parallel: { mode: "fan-out", maxConcurrency: 2 },
  loop: { until: "1 < 2", maxIterations: 3 },
};
function node(id: string, type: string, config: Record<string, unknown> = {}) {
  return {
    id,
    type,
    name: id.replace(/^n_/, ""),
    x: 0,
    y: 0,
    notes: "",
    config: { ...(NODE_CONFIG[type] || {}), ...config },
  };
}
function link(id: string, from: string, fromPort: string, to: string, toPort = "in", condition: string | null = null) {
  const fromB: Bridge = { node: from, port: fromPort };
  const toB: Bridge = { node: to, port: toPort };
  return { id, from: fromB, to: toB, label: "", condition };
}
function spec(nodes: unknown[], edges: unknown[], entry = "n_start") {
  return {
    schema: "beezilla/orchestration",
    schemaVersion: 1,
    name: "Test flow",
    direction: "TD",
    grid: 16,
    entry,
    params: [],
    policy: { maxConcurrency: 4, budgetSec: 900, onError: "stop" },
    nodes,
    edges,
    meta: {},
  };
}
const codes = (r: ReturnType<typeof validateOrchestration>, code: string) =>
  r.issues.filter((i) => i.code === code);

console.log("step-tool table");

ok("names are unique", () => {
  const seen = new Set<string>();
  for (const t of ORCH_TOOLS) {
    truthy(!seen.has(t.name), `duplicate ${t.name}`);
    seen.add(t.name);
  }
});

ok("every name a flow may run resolves in TOOL_POLICIES", () => {
  const missing = orchStepToolNames().filter((n) => !TOOL_POLICIES.some((p) => p.name === n));
  eq(missing, [], "runnable names with no chat policy:");
});

ok("scope agrees with the registry: read is read-only", () => {
  const wrong = ORCH_TOOLS.filter((t) => t.scope === "read").filter((t) => {
    const p = TOOL_POLICIES.find((x) => x.name === t.name);
    return !p || p.sideEffects !== "read-only";
  });
  eq(wrong.map((t) => t.name), [], "read tools whose policy is not read-only:");
});

ok("scope agrees with the registry: internal-write writes the person's rows and stays inside", () => {
  const writeish = ["writes-account", "writes-own-rows", "render-to-memory"];
  const wrong = ORCH_TOOLS.filter((t) => t.scope === "internal-write").filter((t) => {
    const p = TOOL_POLICIES.find((x) => x.name === t.name);
    return !p || !writeish.includes(p.sideEffects) || p.egress === true;
  });
  eq(wrong.map((t) => t.name), [], "internal-write tools that write nothing or leave BeeZilla:");
});

ok("scope agrees with the registry: outbound either leaves BeeZilla or has no backend at all", () => {
  // CR-39: outbound also covers work that spends money WITHOUT leaving BeeZilla —
  // run_orchestration starts a flow's model calls and is `cost: "metered"`. That is not
  // egress (Lockdown rightly leaves it on; the runner refuses the flow's egress steps
  // itself), so `metered` is accepted here beside `egress: true`. Every such name is
  // still declared-only, which the next-but-one check holds.
  const wrong = ORCH_TOOLS.filter((t) => t.scope === "outbound").filter((t) => {
    const p = TOOL_POLICIES.find((x) => x.name === t.name);
    return p ? p.egress !== true && p.cost !== "metered" : false; // absent from the registry is the declared-only case
  });
  eq(wrong.map((t) => t.name), [], "outbound tools the registry says stay inside:");
});

ok("every chat tool is classified — the registry cannot grow one nobody placed", () => {
  const unclassified = TOOL_POLICIES.map((p) => p.name).filter((n) => !isKnownOrchTool(n));
  eq(unclassified, [], "registry tools missing from the step table:");
});

ok("every declared-only step explains itself in plain words", () => {
  const bare = ORCH_TOOLS.filter((t) => !t.runnable).filter((t) => !String(t.withheldReason || "").trim());
  eq(bare.map((t) => t.name), [], "declared-only tools with no withheldReason:");
});

ok("every outbound step is declared-only in Phase 1", () => {
  const live = ORCH_TOOLS.filter((t) => t.scope === "outbound" && t.runnable);
  eq(live.map((t) => t.name), [], "outbound tools Phase 1 would execute:");
});

ok("Phase 1 is exactly the nine names in the ticket", () => {
  eq(
    orchStepToolNames().slice().sort(),
    [
      "add_idea_board_card",
      "calculate",
      "lookup_market_rate",
      "plan_dates",
      "read_web_page",
      "save_draft",
      "search_inspiration",
      "search_knowledge",
      "web_search",
    ],
    "runnable step tools:",
  );
});

ok("the picker's groups cover every tool exactly once", () => {
  const grouped = orchToolGroups().flatMap((g) => g.tools.map((t) => t.name));
  eq(grouped.slice().sort(), ORCH_TOOLS.map((t) => t.name).slice().sort(), "grouped names:");
  eq(orchToolGroups().map((g) => g.scope), ["read", "internal-write", "outbound"]);
});

ok("the two new writes are declared in the chat registry and never offered there", () => {
  for (const name of ["save_draft", "add_idea_board_card"]) {
    const p = TOOL_POLICIES.find((x) => x.name === name);
    truthy(p, `${name} missing from TOOL_POLICIES`);
    eq(p!.offered, false, `${name} offered to chat turns:`);
    truthy(String(p!.withheldReason || "").length > 10, `${name} has no refusal reason`);
    eq(p!.sideEffects, "writes-account", `${name} sideEffects:`);
    eq(p!.egress === true, false, `${name} egress:`);
  }
});

console.log("validator: a tool step names a real tool");

ok("a read tool saves with no tool issue", () => {
  const r = validateOrchestration(
    spec(
      [node("n_start", "start"), node("n_tool", "tool", { tool: "web_search" }), node("n_end", "end")],
      [link("e1", "n_start", "out", "n_tool"), link("e2", "n_tool", "out", "n_end")],
    ),
  );
  truthy(r.ok, `blocked: ${r.issues.map((i) => i.code).join(",")}`);
  eq(r.issues.filter((i) => ["ORCH021", "ORCH022", "ORCH023"].includes(i.code)).length, 0, "tool issues:");
});

ok("an unknown tool name warns and still saves", () => {
  const r = validateOrchestration(
    spec(
      [node("n_start", "start"), node("n_tool", "tool", { tool: "blog_publish" }), node("n_end", "end")],
      [link("e1", "n_start", "out", "n_tool"), link("e2", "n_tool", "out", "n_end")],
    ),
  );
  truthy(r.ok, "a placeholder must not block the save");
  const hits = codes(r, "ORCH022");
  eq(hits.length, 1, "ORCH022 count:");
  eq(hits[0]!.severity, "warn");
  truthy(/blog_publish/.test(hits[0]!.message), "the message must name the placeholder");
});

ok("a real tool that is only declared does not warn", () => {
  const r = validateOrchestration(
    spec(
      [node("n_start", "start"), node("n_tool", "tool", { tool: "render_document" }), node("n_end", "end")],
      [link("e1", "n_start", "out", "n_tool"), link("e2", "n_tool", "out", "n_end")],
    ),
  );
  truthy(r.ok);
  eq(codes(r, "ORCH022").length, 0, "ORCH022 on a real tool:");
});

console.log("validator: outbound only behind an approval on every path");

ok("an outbound tool with no approval blocks the save", () => {
  const r = validateOrchestration(
    spec(
      [node("n_start", "start"), node("n_tool", "tool", { tool: "send_email" }), node("n_end", "end")],
      [link("e1", "n_start", "out", "n_tool"), link("e2", "n_tool", "out", "n_end")],
    ),
  );
  eq(r.ok, false);
  eq(codes(r, "ORCH021").length, 1, "ORCH021 count:");
  eq(codes(r, "ORCH021")[0]!.severity, "error");
  eq(codes(r, "ORCH021")[0]!.nodeId, "n_tool");
});

ok("needsApproval on the step does not satisfy the rule", () => {
  const r = validateOrchestration(
    spec(
      [node("n_start", "start"), node("n_tool", "tool", { tool: "send_email", needsApproval: true }), node("n_end", "end")],
      [link("e1", "n_start", "out", "n_tool"), link("e2", "n_tool", "out", "n_end")],
    ),
  );
  eq(r.ok, false, "a flag the runner does not enforce yet must not make a save green");
  eq(codes(r, "ORCH021").length, 1);
});

ok("behind an approved exit it saves", () => {
  const r = validateOrchestration(
    spec(
      [node("n_start", "start"), node("n_appr", "approval"), node("n_tool", "tool", { tool: "send_email" }), node("n_end", "end")],
      [
        link("e1", "n_start", "out", "n_appr"),
        link("e2", "n_appr", "approved", "n_tool"),
        link("e3", "n_tool", "out", "n_end"),
        link("e4", "n_appr", "rejected", "n_end"),
      ],
    ),
  );
  truthy(r.ok, `blocked: ${r.issues.filter((i) => i.severity === "error").map((i) => `${i.code} ${i.message}`).join(" | ")}`);
  eq(codes(r, "ORCH021").length, 0);
});

ok("a path through the rejected exit does not count as approval", () => {
  const r = validateOrchestration(
    spec(
      [node("n_start", "start"), node("n_appr", "approval"), node("n_tool", "tool", { tool: "send_email" }), node("n_end", "end")],
      [
        link("e1", "n_start", "out", "n_appr"),
        link("e2", "n_appr", "approved", "n_end"),
        link("e3", "n_appr", "rejected", "n_tool"),
        link("e4", "n_tool", "out", "n_end"),
      ],
    ),
  );
  eq(r.ok, false);
  eq(codes(r, "ORCH021").length, 1);
});

ok("a second, unapproved branch still blocks even when one path is approved", () => {
  const r = validateOrchestration(
    spec(
      [node("n_start", "start"), node("n_appr", "approval"), node("n_tool", "tool", { tool: "send_email" }), node("n_end", "end")],
      [
        link("e1", "n_start", "out", "n_appr"),
        link("e2", "n_appr", "approved", "n_tool"),
        link("e3", "n_start", "out", "n_tool"),
        link("e4", "n_tool", "out", "n_end"),
        link("e5", "n_appr", "rejected", "n_end"),
      ],
    ),
  );
  eq(r.ok, false, "every path must pass the approval, not just one");
  eq(codes(r, "ORCH021").length, 1);
});

ok("a parallel fan-out after the approval passes, and the join does not open a bypass", () => {
  const r = validateOrchestration(
    spec(
      [
        node("n_start", "start"),
        node("n_appr", "approval"),
        node("n_fan", "parallel", { mode: "fan-out" }),
        node("n_tool", "tool", { tool: "send_email" }),
        node("n_agent", "agent"),
        node("n_join", "parallel", { mode: "join", join: "all", output: { name: "output" } }),
        node("n_end", "end"),
      ],
      [
        link("e1", "n_start", "out", "n_appr"),
        link("e2", "n_appr", "approved", "n_fan"),
        link("e3", "n_fan", "out", "n_tool"),
        link("e4", "n_fan", "out", "n_agent"),
        link("e5", "n_tool", "out", "n_join"),
        link("e6", "n_agent", "out", "n_join"),
        link("e7", "n_join", "out", "n_end"),
        link("e8", "n_appr", "rejected", "n_end"),
      ],
    ),
  );
  truthy(r.ok, `blocked: ${r.issues.filter((i) => i.severity === "error").map((i) => `${i.code} ${i.message}`).join(" | ")}`);
  eq(codes(r, "ORCH021").length, 0);
});

ok("a loop body behind the approval passes and its back edge does not reopen the bypass", () => {
  const r = validateOrchestration(
    spec(
      [
        node("n_start", "start"),
        node("n_appr", "approval"),
        node("n_loop", "loop"),
        node("n_tool", "tool", { tool: "send_email" }),
        node("n_end", "end"),
      ],
      [
        link("e1", "n_start", "out", "n_appr"),
        link("e2", "n_appr", "approved", "n_loop"),
        link("e3", "n_loop", "body", "n_tool"),
        link("e4", "n_tool", "out", "n_loop", "back"),
        link("e5", "n_loop", "exit", "n_end"),
        link("e6", "n_appr", "rejected", "n_end"),
      ],
    ),
  );
  truthy(r.ok, `blocked: ${r.issues.filter((i) => i.severity === "error").map((i) => `${i.code} ${i.message}`).join(" | ")}`);
  eq(codes(r, "ORCH021").length, 0);
});

ok("an outbound step inside a loop that exits to the approval still blocks", () => {
  const r = validateOrchestration(
    spec(
      [
        node("n_start", "start"),
        node("n_loop", "loop"),
        node("n_tool", "tool", { tool: "send_email" }),
        node("n_appr", "approval"),
        node("n_end", "end"),
      ],
      [
        link("e1", "n_start", "out", "n_loop"),
        link("e2", "n_loop", "body", "n_tool"),
        link("e3", "n_tool", "out", "n_loop", "back"),
        link("e4", "n_loop", "exit", "n_appr"),
        link("e5", "n_appr", "approved", "n_end"),
        link("e6", "n_appr", "rejected", "n_end"),
      ],
    ),
  );
  eq(r.ok, false, "the approval is after the send, so it approves nothing");
  eq(codes(r, "ORCH021").length, 1);
});

ok("an unreachable outbound step does not add a second error", () => {
  const r = validateOrchestration(
    spec(
      [
        node("n_start", "start"),
        node("n_end", "end"),
        node("n_tool", "tool", { tool: "send_email" }),
      ],
      [link("e1", "n_start", "out", "n_end")],
    ),
  );
  eq(codes(r, "ORCH021").length, 0, "ORCH003 already warns about it");
  truthy(r.issues.some((i) => i.code === "ORCH003"), "expected the unreachable warning");
});

console.log("validator: sub-flows, the honest warning");

ok("a sub-flow warns that its own steps were not checked", () => {
  const r = validateOrchestration(
    spec(
      [
        node("n_start", "start"),
        node("n_sub", "subflow", { ref: { graphId: "Weekly newsletter", revision: null }, output: { name: "output" } }),
        node("n_end", "end"),
      ],
      [link("e1", "n_start", "out", "n_sub"), link("e2", "n_sub", "out", "n_end")],
    ),
  );
  truthy(r.ok, "a warning must not block");
  const hits = codes(r, "ORCH023");
  eq(hits.length, 1, "ORCH023 count:");
  eq(hits[0]!.severity, "warn");
  truthy(/Weekly newsletter/.test(hits[0]!.message), "the message must name the sub-flow");
});

ok("the golden flow gains no new issue", () => {
  const golden = JSON.parse(readFileSync(join(process.cwd(), "scripts/fixtures/orchestration-golden.json"), "utf8"));
  const r = validateOrchestration(golden);
  truthy(r.ok);
  eq(r.issues.filter((i) => ["ORCH021", "ORCH022", "ORCH023"].includes(i.code)).length, 0);
});

ok("the browser bundle carries the table (the picker cannot drift from the server)", () => {
  const js = readFileSync(join(process.cwd(), "public/buzzy/orchestration.js"), "utf8");
  truthy(/ORCH_TOOLS/.test(js), "orchestration.js has no ORCH_TOOLS export");
  truthy(js.includes("add_idea_board_card"), "orchestration.js does not carry the step-tool table");
});

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
