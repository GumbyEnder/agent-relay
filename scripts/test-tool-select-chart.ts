/**
 * CR-46 slice 3 (#600) — a chart turn gets a tool.
 *
 * What this pins:
 *
 *   1. the DETECTOR: `isChartRequest` reads a chart ask the way the diagram ask
 *      is read — kind+chart, a make verb, a chart verb. Questions belong to
 *      nobody, and the diagram / video / 3D / document detectors are consulted
 *      FIRST, so "flow chart", "chart race video", "3D model" and "a chart as
 *      a PDF" are somebody else's turn. A bare kind ("I love pie") is not an
 *      ask.
 *   2. readAsks carries `chartData`: the harness fact wins, the detector is the
 *      offline fallback — the same contract the diagram ask has.
 *   3. selectTools' FORCED_RULES: a chart ask + a pasted table + the
 *      deliverable gate open forces `render_infographic`, and the rules that
 *      sit EARLIER in the chain keep their turns — a file ask keeps
 *      render_document, a "flow chart" keeps draw_board, a "sum and chart it"
 *      keeps calculate. A chart ask with no table forces nothing — the tool
 *      stays offered and the gate does the work. A chart ask while the gate is
 *      closed matches NOTHING: the rule's own draftGateOpen guard keeps it
 *      silent, and the tool is not offered on that turn either.
 *   4. the parse the rule reads: `parsePastedTables` is what turns a pasted
 *      table into the harness fact. server.ts parses once (the hoist); tool
 *      selection and the grounding guard read that one parse.
 *
 * The turns here are built the way server.ts builds them: the registry decides
 * what is OFFERED (offeredToolNames on the same ToolContext server.ts passes),
 * and selectTools reads that list from facts.candidates — a selection over an
 * empty table forces nothing, so the offered list is part of every fixture.
 *
 * Run: npx tsx scripts/test-tool-select-chart.ts
 */

// ── The same stand-ins the sibling suite uses ──────────────────────────────
// toolSelect.ts → webPrepass.ts → voiceTools.ts reads the Brave key AT LOAD,
// and the tool registry imports the tool modules, so without these the import
// graph dies on a missing env / DNS before a single assertion runs. Neither is
// reached by this test: the decision is regex-only.
import { createRequire, syncBuiltinESMExports } from "node:module";
const dnsPromises = createRequire(import.meta.url)("node:dns/promises") as { lookup: unknown };
dnsPromises.lookup = async () => [{ address: "104.18.32.47", family: 4 }];
syncBuiltinESMExports();
process.env.BZ_BRAVE_KEY = "test-key-not-real";

// Import ORDER matters — the cycle the registry documents: the registry first,
// then the modules that read it, then the selection.
const { offeredToolNames, offeredHiveTools } = (await import("../src/lib/buzzy/toolRegistry")) as typeof import("../src/lib/buzzy/toolRegistry");
const { selectTools, readAsks } = (await import("../src/lib/buzzy/toolSelect")) as typeof import("../src/lib/buzzy/toolSelect");
const { isChartRequest, isDiagramRequest } = (await import("../src/lib/buzzy/intent")) as typeof import("../src/lib/buzzy/intent");
const { parsePastedTables } = (await import("../src/lib/buzzy/dataSheet")) as typeof import("../src/lib/buzzy/dataSheet");

type ToolContext = import("../src/lib/buzzy/toolRegistry").ToolContext;
type Turn = Parameters<typeof selectTools>[0];
type Facts = NonNullable<Turn["facts"]>;
type Selection = ReturnType<typeof selectTools>;

let failures = 0;
function check(label: string, cond: boolean, detail = "") {
  if (cond) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? "  — " + detail : ""}`);
  }
}
// Object.is first (primitives), JSON second — arrays are compared by value, so
// a headers fixture does not fail on reference equality.
const eq = (label: string, got: unknown, want: unknown) =>
  check(label, Object.is(got, want) || JSON.stringify(got) === JSON.stringify(want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

/** The registry's names for a turn's facts — the caller's half of the decision, as server.ts does it. */
function candidates(turn: Turn) {
  const asks = readAsks(turn);
  const f = turn.facts ?? {};
  const ctx: ToolContext = {
    draftGateOpen: !!f.draftGateOpen,
    lockdown: !!f.lockdown,
    codeRequest: !!f.codeRequest,
    documentsOnly: false,
    browser: !!f.browserTurn,
    diagram: asks.diagram,
    paper: !!f.paperOnJob,
    schedule: asks.scheduleJob,
    calendar: asks.calendarDates,
  };
  const name = (t: unknown) => String((t as { function?: { name?: string } })?.function?.name ?? "");
  return { full: offeredToolNames(ctx), hive: offeredHiveTools(ctx).map(name) };
}

const turn = (message: string, facts: Partial<Facts>, extra: Partial<Turn> = {}): Turn =>
  ({ message, surface: "text", facts, ...extra }) as Turn;

/**
 * The one selection, built the way server.ts builds it: facts from the
 * detectors, offered names from the registry on facts.candidates, then the
 * single selectTools call. server.ts computes candidates from the same facts
 * and hands them in — this keeps the test on the real path, not an empty one.
 */
function pick(message: string, facts: Partial<Facts>, extra: Partial<Turn> = {}): Selection {
  const t0 = turn(message, facts, extra);
  const c = candidates(t0);
  return selectTools({ ...t0, facts: { ...t0.facts, candidates: c.full, hiveCandidates: c.hive } });
}

// The rows a chart turn carries — the same shape the grounding guard parses.
const TABLE = "| month | revenue |\n|---|---|\n| Jan | 100 |\n| Feb | 200 |";

// ═══════════════════════════════════════════════════════════════════════════
// 1. The detector
// ═══════════════════════════════════════════════════════════════════════════
console.log("\nisChartRequest — the detector");

// Positive: the kinds and the verbs.
for (const s of [
  "Make me a pie chart of my sales",
  "Chart my monthly revenue as a bar graph",
  "Give me a graph of the trend",
  "Plot this quarter's numbers",
  "Show me a histogram of my sales",
  "Can you make a line chart of my sales?",
  // "3D pie chart" is about how the chart LOOKS (the 3D detector's own docstring
  // says so), so the 3D ask does not own it — the chart ask does.
  "Make a 3D pie chart of my sales",
]) {
  check(`true: ${JSON.stringify(s)}`, isChartRequest(s) === true);
}

// Negative: each one belongs to a detector that is consulted FIRST, or is not
// an ask at all.
for (const s of [
  // A question answers nobody's ask — the diagram detector's own exclusion.
  "How do I make a pie chart in Excel?",
  // Diagram owns flow/org charts: they are shapes, not data plots.
  "Draw me a flow chart of my sales process",
  "Make me an org chart of the team",
  // Video owns the chart race; the recipe is a chart-race-from-your-numbers.
  "Make a chart race video of my sales",
  // An explicit document owns "a chart as a PDF".
  "Make me a pie chart as a PDF",
  // A 3D order owns "3D model" — no chart noun survives the 3D strip.
  "Make a 3D model of my sales",
  // A bare kind is not an ask.
  "I love pie",
  "The bar is closed",
  // Not an ask at all.
  "What's the weather like?",
  "Make me a sandwich",
]) {
  check(`false: ${JSON.stringify(s)}`, isChartRequest(s) === false);
}

// The diagram detector is consulted first and does real work: without it,
// "Draw me a flow chart" would read as a chart ask (make + chart noun).
eq("flow chart is the diagram detector's turn", isDiagramRequest("Draw me a flow chart of my sales process"), true);
eq("…and the chart detector stays out of it", isChartRequest("Draw me a flow chart of my sales process"), false);

// ═══════════════════════════════════════════════════════════════════════════
// 2. readAsks — the fact wins, the detector is the fallback
// ═══════════════════════════════════════════════════════════════════════════
console.log("\nreadAsks — chartData");

eq("a chart ask reads chartData", readAsks(turn("Make me a pie chart of my sales", {})).chartData, true);
eq("the harness fact wins when it says so", readAsks(turn("hello", { chartData: true })).chartData, true);
eq("no ask, no fact → no chartData", readAsks(turn("hello", {})).chartData, false);
eq(
  "a diagram ask does not also read as a chart ask",
  readAsks(turn("Draw me a flow chart of my sales process", {})).diagram,
  true,
);
eq("…and its chartData stays false", readAsks(turn("Draw me a flow chart of my sales process", {})).chartData, false);
eq("a video ask does not read as a chart ask", readAsks(turn("Make a chart race video of my sales", {})).chartData, false);
eq("a question does not read as a chart ask", readAsks(turn("How do I make a pie chart in Excel?", {})).chartData, false);

// ═══════════════════════════════════════════════════════════════════════════
// 3. selectTools — the forced rule and everything around it
// ═══════════════════════════════════════════════════════════════════════════
console.log("\nselectTools — the chart force");

// A. Chart + pasted table + gate open → render_infographic is forced. The
// table rides IN the message, the way server.ts's hoisted parse finds it, and
// the harness fact (chartData: true) is what server.ts passes — the detector
// path is pinned separately in G.
{
  const t = pick(`Make me a pie chart of my sales\n\n${TABLE}`, { chartData: true, hasTable: true, draftGateOpen: true });
  eq("a chart ask with a table in hand forces render_infographic", t.forcedTool, "render_infographic");
  check("the reason says the chart is forced", t.reasons.some((x) => x.startsWith("forced render_infographic:")), t.reasons.join(" | "));
  check("render_infographic is offered on the turn", t.toolsOffered.includes("render_infographic"));
  // The table is material in hand and the turn asks no web → the web tools are
  // barred, which is what the gate tag says.
  eq("the web stays out of a chart turn that has the table", t.gateTag, "select:pasted-no-web");
}

// B. Chart, NO table, gate open → nothing forced; the tool stays offered and
// the gate does the work. A model that ignores the forced tool still delivers.
{
  const t = pick("Make me a pie chart of my sales", { chartData: true, hasTable: false, draftGateOpen: true });
  eq("a chart ask with no table forces nothing", t.forcedTool, null);
  check("render_infographic is still offered (the gate is open)", t.toolsOffered.includes("render_infographic"));
  check("the surface is open", t.surfaceOpen);
  eq("the gate tag is the surface, not a force", t.gateTag, "select:surface");
}

// C. Chart + table, gate CLOSED → the rule never matches: its own draftGateOpen
// guard keeps it silent, and the closed surface offers no tool to force onto.
// (The generic skip branch exists for ask-gated rules whose ask can hold while
// the surface is closed; the chart rule's guard makes that unreachable — this
// pins what actually happens instead.)
{
  const t = pick("Make me a pie chart of my sales", { chartData: true, hasTable: true, draftGateOpen: false });
  eq("a chart turn while the gate is closed forces nothing", t.forcedTool, null);
  check("render_infographic is not offered while the gate is closed", !t.toolsOffered.includes("render_infographic"));
  check(
    "the closed gate keeps the chart rule silent — no force, no skip",
    !t.reasons.some((x) => x.startsWith("forced render_infographic")),
    t.reasons.join(" | "),
  );
}

// D. Priority: a DIAGRAM ask with a table in hand forces draw_board, never
// render_infographic — the diagram rule sits earlier in the chain. server.ts
// computes diagram:false for a video turn and chartData:false here, so the
// facts mirror what the server would hand the selector.
{
  const t = pick("Draw me a flow chart of my sales process", { diagram: true, chartData: false, hasTable: true, draftGateOpen: true });
  eq("a diagram ask forces draw_board, not render_infographic", t.forcedTool, "draw_board");
  check("the reason says the diagram is forced", t.reasons.some((x) => x.startsWith("forced draw_board:")), t.reasons.join(" | "));
}

// E. Priority: arithmetic beats the chart. "Sum … and make a chart" is a
// calculation turn first — the chart is the output, the sum is the ask.
{
  const t = pick(`Sum 120, 340 and 550 and make a chart of the totals\n\n${TABLE}`, { hasTable: true, draftGateOpen: true });
  eq("a sum-and-chart turn forces calculate, not render_infographic", t.forcedTool, "calculate");
}

// F. A video ask is not a chart ask: no chartData (server.ts withholds it when
// the video ask owns the turn), so the chart rule never fires even with a
// table in hand.
{
  const t = pick("Make a chart race video of my sales", { diagram: false, chartData: false, hasTable: true, draftGateOpen: true });
  eq("a video turn forces nothing chart-shaped", t.forcedTool, null);
  check("the chart force never mentions a video turn", !t.reasons.some((x) => x.startsWith("forced render_infographic")), t.reasons.join(" | "));
}

// G. The offline fallback path: the harness has NOT passed chartData, so
// readAsks reads the message itself — the same path server.ts uses when the
// detector is the only reader.
{
  const t = pick(`Make me a pie chart of my sales\n\n${TABLE}`, { hasTable: true, draftGateOpen: true });
  eq("the detector fallback still forces render_infographic", t.forcedTool, "render_infographic");
}

// ═══════════════════════════════════════════════════════════════════════════
// 4. The parse the rule reads
// ═══════════════════════════════════════════════════════════════════════════
console.log("\nparsePastedTables — what hasTable is built from");

{
  const pasted = "| month | revenue |\n|---|---|\n| Jan | 100 |\n| Feb | 200 |";
  const tables = parsePastedTables(pasted);
  check("a pasted table parses", tables.length >= 1, `got ${tables.length}`);
  eq("the headers are the table's headers", tables[0]?.headers, ["month", "revenue"]);
  eq("the rows are the table's rows", tables[0]?.rows?.length, 2);
  eq("prose has no tables", parsePastedTables("How are you doing today?").length, 0);
}

// ── verdict ─────────────────────────────────────────────────────────────────
console.log(failures === 0 ? "\nALL GREEN" : `\n${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);