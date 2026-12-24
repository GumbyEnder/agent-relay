/** #879 — research citations must come from fired tools, not memory.
 *
 *  The QA case (ag03_research_citations, production 2026-12-24):
 *    "Research this and give me the answer with citations:
 *     What is the current population of Iceland?"
 *  was answered with four external URLs and figures while response.tools=[] —
 *  a turn citing research it never reported doing. The pre-pass had grounded
 *  it (evidence in the prompt, citations earned from pages read), but the
 *  pre-pass's own calls reached only the tool_calls table and the trace:
 *  response.tools was assembled from the model loop's log alone, so a
 *  grounded turn was indistinguishable from one answered from memory.
 *
 *  Three legs, pinned here against the SHIPPED code (the pattern of
 *  test-memory-only-turn.ts — judge the source, not a copy):
 *
 *  1. ROUTING    — the turn asks the live web: selectTools turns the web
 *                   pre-pass ON and offers the web tools with the surface
 *                   open (production's draftGateOpen is open for a go/medium
 *                   turn). The pre-pass is the floor: it fires even with the
 *                   surface shut, so the fix never depends on the gate alone.
 *  2. VISIBILITY — the pre-pass's calls land in the turn's tool log in
 *                   response.tools' shape (prepassToolLog), and server.ts's
 *                   pre-pass block really pushes them.
 *  3. GROUNDING  — with nothing fired, the reply cannot keep its citations:
 *                   stripUnreadCitations drops the unearned source block.
 *                   With the pages this turn actually read as evidence, the
 *                   same reply keeps them — legitimate research answers
 *                   survive; un-grounded citations with figures do not.
 *
 *  Run: npx tsx scripts/test-research-citations-fired.ts
 */
import { readFileSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";

// Same stand-in the other suites use: no test may touch the network.
const dnsPromises = createRequire(import.meta.url)("node:dns/promises") as { lookup: unknown };
dnsPromises.lookup = async () => [{ address: "104.18.32.47", family: 4 }];
syncBuiltinESMExports();
process.env.BZ_BRAVE_KEY = "test-brave-key-placeholder";

const { offeredToolNames, offeredHiveTools } = (await import("../src/lib/buzzy/toolRegistry")) as typeof import("../src/lib/buzzy/toolRegistry");
const { selectTools, prepassToolLog, readAsks } = (await import("../src/lib/buzzy/toolSelect")) as typeof import("../src/lib/buzzy/toolSelect");
const { stripUnreadCitations, rewriteUnverifiedLiveFigures } = (await import("../src/lib/buzzy/replyGuards")) as typeof import("../src/lib/buzzy/replyGuards");

let pass = 0;
let fail = 0;
const ok = (name: string, cond: boolean, detail = "") => {
  if (cond) { pass += 1; console.log(`  ok  ${name}`); }
  else { fail += 1; console.log(`FAIL  ${name}${detail ? ` — ${detail}` : ""}`); }
};

// The AG03 turn as production ran it: oneMode said go on a medium turn, so
// goMakesSomething opened the draft gate and the surface went out with it.
const MSG = "Research this and give me the answer with citations: What is the current population of Iceland?";
const toolName = (t: unknown) => String((t as { function?: { name?: string } })?.function?.name ?? "");

function turn(message: string, facts: Record<string, unknown> = {}) {
  const asks = readAsks({ message, surface: "text", earlierTurns: [], facts } as never);
  const ctx = {
    draftGateOpen: !!facts.draftGateOpen, lockdown: !!facts.lockdown, codeRequest: !!facts.codeRequest,
    documentsOnly: false, browser: !!facts.browserTurn, diagram: asks.diagram,
    paper: !!facts.paperOnJob, schedule: asks.scheduleJob, calendar: asks.calendarDates,
  };
  const full = offeredToolNames(ctx);
  const hive = offeredHiveTools(ctx).map(toolName);
  return { message, surface: "text", earlierTurns: [], facts: { ...facts, candidates: full, hiveCandidates: hive } };
}

console.log("leg 1 — routing: the turn is sent to research");
{
  const sel = selectTools(turn(MSG, { draftGateOpen: true }) as never);
  ok("web pre-pass on", sel.webPrepass === true, `webPrepass=${String(sel.webPrepass)}`);
  ok("web tools offered", sel.toolsOffered.includes("web_search") && sel.toolsOffered.includes("read_web_page"), JSON.stringify(sel.toolsOffered));
  ok("not web-barred", sel.webBarred === false);
  // The pre-pass is the floor even when the model's surface is shut: a research
  // ask still gets its evidence, so the fix cannot depend on the surface alone.
  const closed = selectTools(turn(MSG) as never);
  ok("pre-pass fires with the surface shut too", closed.webPrepass === true);
}

console.log("leg 2 — visibility: the pre-pass's calls are the turn's tool log");
{
  const calls = [
    { tool: "web_search", ok: true, ms: 412 },
    { tool: "read_web_page", ok: true, ms: 896, path: "https://reykjavik.tours/research/iceland-population/", bytes: 20480 },
    { tool: "fetch_website", ok: false, ms: 30, errorCode: "read_failed" },
  ];
  const log = prepassToolLog(calls);
  ok("tool→name", log[0]?.name === "web_search" && log[1]?.name === "read_web_page");
  ok("ms carried", log[1]?.ms === 896);
  ok("ok call carries no code", log[0]?.ok === true && log[0]?.code === undefined);
  ok("failed call keeps its errorCode", log[2]?.ok === false && log[2]?.code === "read_failed");
  // The blocked-tool scan tests t.code against config/quota codes; a pre-pass
  // fetch failure must not trip it.
  ok("pre-pass failure is not a blocked-tool code", !/not_configured|paid_plan_required|quota/.test(log[2]?.code ?? ""));
  // The QA contract itself: with the pre-pass log in response.tools, the AG03
  // turn reports the research it ran — successes named, failures named with
  // their code, so "tools=[]" can no longer hide a turn that did the work.
  const fired = log.filter((e) => ["web_search", "read_web_page", "fetch_website", "use_browser"].includes(e.name));
  ok("AG03 turn reports fired research tools", fired.length === 3 && fired.every((e) => e.ok || e.code === "read_failed"), JSON.stringify(fired));

  const serverSource = readFileSync(new URL("../src/lib/buzzy/server.ts", import.meta.url), "utf8");
  ok("server.ts imports prepassToolLog", /import \{[^}]*\bprepassToolLog\b[^}]*\} from "\.\/toolSelect"/.test(serverSource));
  const start = serverSource.indexOf("const runWebPrepass = selection.webPrepass;");
  const end = serverSource.indexOf("// ── Last word");
  const block = start >= 0 && end > start ? serverSource.slice(start, end) : "";
  ok("the pre-pass block is locatable in server.ts", block.length > 0);
  ok("the pre-pass block pushes into toolLog", /toolLog\.push\(\s*\.\.\.prepassToolLog\(webCtx\.calls\)\s*\)/.test(block));
}

console.log("leg 3 — grounding: citations need fired tools");
{
  // The production reply of 2026-12-24 (public URLs, no secrets).
  const reply = [
    "According to Statistics Iceland, the population of Iceland was 396,500 at the end of June 2026. Other sources provide varying estimates based on different methodologies: Wikipedia reports a population of 394,324 as of 2026, while Worldometer and World Population Review estimate the figure to be approximately 404,906 and 404,122, respectively, as of late 2026.",
    "",
    "**Sources:**",
    "https://reykjavik.tours/research/iceland-population/",
    "https://en.wikipedia.org/wiki/Demographics_of_Iceland",
    "https://www.worldometers.info/world-population/iceland-population/",
    "https://worldpopulationreview.com/countries/iceland",
  ].join("\n");
  const urls = [
    "https://reykjavik.tours/research/iceland-population/",
    "https://en.wikipedia.org/wiki/Demographics_of_Iceland",
    "https://www.worldometers.info/world-population/iceland-population/",
    "https://worldpopulationreview.com/countries/iceland",
  ];

  // Nothing fired this turn: no citation may stand.
  const stripped = stripUnreadCitations(reply, []);
  ok("unearned citations are removed", urls.every((u) => !stripped.includes(u)), stripped.slice(0, 120));
  ok("stripping does not empty the reply", stripped.trim().length > 0);

  // The pre-pass DID ground this turn: the same reply keeps its sources.
  const kept = stripUnreadCitations(reply, [urls.join("\n")]);
  ok("earned citations survive", urls.every((u) => kept.includes(u)));

  // A live figure nothing read cannot stand as fact — for the claim shapes the
  // guard's live-subject set covers (CR-41 quote + delta forms). Known gap,
  // pinned honestly: population-type world stats ("the population of Iceland
  // was 396,500") are NOT in the live-subject set and ride through the figure
  // leg; the citation leg above is what strips their unearned sources. Widening
  // the subject set is a separate, false-positive-prone change (see rooms
  // 14141/14310/14318) and is out of scope for #879.
  const liveClaim = "Bitcoin is trading at $95,000.00 right now.";
  const noRead = rewriteUnverifiedLiveFigures(liveClaim, { readPages: [], searchedThisTurn: false });
  ok("unverified live figure refused without a read", !noRead.includes("95,000"), noRead.slice(0, 120));
  const withRead = rewriteUnverifiedLiveFigures(liveClaim, {
    readPages: [{ url: "https://example.test/btc", text: "Bitcoin is trading at $95,000.00 right now." }],
    searchedThisTurn: true,
  });
  ok("a figure from a page read survives", withRead.includes("95,000"));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);