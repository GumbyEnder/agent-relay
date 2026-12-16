/**
 * CR-61 (#739) — tool selection, one step.
 *
 * What this pins:
 *   1. material in hand + no web ask  => no web tools offered, web pre-pass off;
 *   2. material in hand + "look up the latest" => the web tools stay;
 *   3. a URL in the message => the web tools stay;
 *   4. a spreadsheet with a "price" column, no web ask => no web_search
 *      (GAP-21, the regression this ticket exists for);
 *   5. no "Source:" line when no web tool ran — and still one when a page was
 *      actually read;
 *   6. every tool the old flag chain offered, still offered: the chain that
 *      selectTools replaces is re-implemented below, verbatim, as an oracle, and
 *      compared on the seed turns the CR-41 / H-01 / CR-36..41 tests already use.
 *
 * The oracle is deliberately a separate implementation of the OLD logic (the
 * seventeen flags + the sixteen-arm ternary + needsWebPrepass), so a difference
 * is a difference, not two copies of the same code agreeing with itself.
 *
 * Run: npx tsx scripts/test-tool-select.ts
 */

// voiceTools.ts reads the search key when it loads (webPrepass imports it), and the
// page reader resolves DNS before it fetches. Neither is reached by this test: the
// decision is regex-only. The stand-ins are here so the import graph loads offline.
import { createRequire, syncBuiltinESMExports } from "node:module";
const dnsPromises = createRequire(import.meta.url)("node:dns/promises") as { lookup: unknown };
dnsPromises.lookup = async () => [{ address: "104.18.32.47", family: 4 }];
syncBuiltinESMExports();
process.env.BZ_BRAVE_KEY = "test-key-not-real";

// toolRegistry first: its sheet of policies is initialized before the modules that
// read it (runOrchestration -> runner -> toolRegistry is a cycle server.ts survives
// by importing the registry first, and this test has to do the same).
const { offeredToolNames, offeredHiveTools, refusalFor } = (await import("../src/lib/buzzy/toolRegistry")) as typeof import("../src/lib/buzzy/toolRegistry");
const { selectTools, readAsks, webToolsRanThisTurn } = (await import("../src/lib/buzzy/toolSelect")) as typeof import("../src/lib/buzzy/toolSelect");
const { needsWebPrepass } = (await import("../src/lib/buzzy/webPrepass")) as typeof import("../src/lib/buzzy/webPrepass");
const { stripUnreadCitations } = (await import("../src/lib/buzzy/replyGuards")) as typeof import("../src/lib/buzzy/replyGuards");

type Turn = Parameters<typeof selectTools>[0];
type Facts = NonNullable<Turn["facts"]>;

let failures = 0;
function check(label: string, cond: boolean, detail = "") {
  if (cond) console.log(`  ok   ${label}`);
  else {
    failures += 1;
    console.error(`  FAIL ${label}${detail ? "  — " + detail : ""}`);
  }
}
const eq = (label: string, got: unknown, want: unknown) =>
  check(label, Object.is(got, want), `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

/** The registry's names for a turn's facts — the caller's half of the decision, as server.ts does it. */
function candidates(turn: Turn) {
  const asks = readAsks(turn);
  const f = turn.facts ?? {};
  const ctx = {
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

/** A turn as server.ts hands it over: the words, the material, and the facts outside the words. */
function turn(message: string, facts: Facts = {}, extra: Partial<Turn> = {}): Turn {
  const t: Turn = { message, surface: "text", earlierTurns: [], facts, ...extra };
  const c = candidates(t);
  return { ...t, facts: { ...facts, candidates: c.full, hiveCandidates: c.hive } };
}

// ── the OLD chain, verbatim, as an oracle ────────────────────────────────
// Copied from server.ts at 3d4d08d (the base of this branch): the flags, the
// wantsToolSurface line, the sixteen-arm ternary, and needsWebPrepass. If this
// drifts, the comparison is worthless — so it is written as the base wrote it.
function legacy(t: Turn) {
  const a = readAsks(t);
  const f = t.facts ?? {};
  const arithmeticTool = a.arithmeticTool;
  const surfaceOpen = Boolean(
    f.draftGateOpen || a.explicitDocument || f.codeRequest || f.browserTurn ||
    a.paperWrite || a.paperChanges || a.paperDates || a.paperMoney || a.paperParties ||
    a.openItem || a.searchWork || a.readTable || arithmeticTool ||
    a.schedule || a.scheduleJob || a.runFlow || a.calendarDates,
  );
  let forced: string | null = null;
  if (a.schedule && !f.draftGateOpen && !a.explicitDocument && !f.browserTurn && !a.diagram &&
      !a.paperWrite && !a.paperChanges && !a.paperDates && !a.paperMoney && !a.paperParties && !f.codeRequest) forced = "plan_dates";
  else if (f.draftGateOpen && a.explicitDocument) forced = "render_document";
  else if (arithmeticTool) forced = "calculate";
  else if (a.diagram && f.draftGateOpen) forced = "draw_board";
  else if (f.paperOnJob && a.paperWrite) forced = "write_paper_cards";
  else if (f.paperOnJob && a.paperChanges) forced = "compare_paper_versions";
  else if (f.paperOnJob && a.paperMoney) forced = "check_paper_money";
  else if (f.paperOnJob && a.paperDates) forced = "check_paper_dates";
  else if (f.paperOnJob && a.paperParties) forced = "check_paper_parties";
  else if (a.runFlow && !a.scheduleJob && !a.explicitDocument && !f.browserTurn && !a.diagram && !f.codeRequest &&
      !a.paperWrite && !a.paperChanges && !a.paperDates && !a.paperMoney && !a.paperParties) forced = "run_orchestration";
  else if (a.scheduleJob && !a.explicitDocument && !f.browserTurn && !a.diagram && !f.codeRequest &&
      !a.paperWrite && !a.paperChanges && !a.paperDates && !a.paperMoney && !a.paperParties) forced = "schedule_job";
  else if (a.calendarDates && !a.explicitDocument && !f.browserTurn && !a.diagram && !f.codeRequest &&
      !a.paperWrite && !a.paperChanges && !a.paperDates && !a.paperMoney && !a.paperParties && !a.runFlow && !a.scheduleJob) forced = "calendar_dates";
  else if (a.openItem && !a.explicitDocument && !f.browserTurn && !a.diagram && !f.codeRequest &&
      !a.paperWrite && !a.paperChanges && !a.paperDates && !a.paperMoney && !a.paperParties) forced = "open_item";
  else if (a.searchWork && !a.openItem && !a.explicitDocument && !f.browserTurn && !a.diagram && !f.codeRequest &&
      !a.paperWrite && !a.paperChanges && !a.paperDates && !a.paperMoney && !a.paperParties) forced = "search_my_work";
  else if (a.readTable && !a.searchWork && !a.openItem && !a.explicitDocument && !f.browserTurn && !a.diagram && !f.codeRequest &&
      !a.paperWrite && !a.paperChanges && !a.paperDates && !a.paperMoney && !a.paperParties) forced = "read_table";
  else if (f.browserTurn && f.executeRequested) forced = "use_browser";
  const prepass = needsWebPrepass({
    surface: t.surface === "voice" ? "voice" : "text",
    lockdown: f.lockdown === true,
    orchestrating: f.orchestrating === true,
    message: t.message,
    earlierAsks: t.earlierTurns ?? [],
    wantsLibraryFile: f.wantsLibraryFile === true,
  });
  return { surfaceOpen, forced, prepass };
}

const WEB = ["web_search", "read_web_page", "fetch_website", "lookup_market_rate"];
const hasWeb = (names: string[]) => names.some((n) => WEB.includes(n));

// The seed turns. Every quoted line below is from a real run: CR-41's QA CSV,
// H-01's sales-sync paste, CR-36/37/41's asks, CR-56's loaves.
const SALES_SYNC = `My notes from the sales sync:

- Raj: chase the Chinon quote — he wants it next wed
- Dana: the invoice from https://autoaction.app is still unpaid
- Unassigned: onboard the new hire by Friday
- Maria: what should we do about the Q4 numbers?

Please make an action list with owner and due date.`;

const PRICE_SHEET = `order,item,qty,price
1,Chinon 12yo,2,58.00
2,Oak cask,1,44.50
3,Glassware,12,3.25

Read the csv and list every row.`;

// ── 1. pasted material, no web ask ───────────────────────────────────────
console.log("CR-61: material in hand and no web ask — the web tools are gone:");
{
  const s = selectTools(turn(SALES_SYNC, {}, { pastedMaterial: true }));
  check("no web tool is offered", !hasWeb(s.toolsOffered), JSON.stringify(s.toolsOffered));
  eq("the web pre-pass is off", s.webPrepass, false);
  eq("the hard rule names itself", s.webBarred, true);
  check("it says why", s.reasons.some((r) => /withdrawn/.test(r)), s.reasons.join(" | "));
  check("the rest of the surface is untouched", s.toolsOffered.includes("calculate") && s.toolsOffered.includes("search_my_work"), JSON.stringify(s.toolsOffered));
}

// ── 2. pasted material that DOES ask for the latest ──────────────────────
console.log("CR-61: material in hand and a web ask in words — the web tools stay:");
{
  const m = SALES_SYNC.replace(
    "Please make an action list with owner and due date.",
    "Also look up the latest gold price and put it at the top.",
  );
  const s = selectTools(turn(m, {}, { pastedMaterial: true }));
  check("web_search is offered", s.toolsOffered.includes("web_search"), JSON.stringify(s.toolsOffered));
  check("read_web_page is offered", s.toolsOffered.includes("read_web_page"));
  eq("the hard rule does not fire", s.webBarred, false);
  eq("the web pre-pass runs", s.webPrepass, true);
}

// ── 2b. H-01b: the look-up ask is its OWN paragraph (review 16613) ───────
// The defect: the web ask was read only from paragraphs carrying a make verb, so
// "Also, check online whether … is still trading" in its own paragraph was never
// read, the turn was judged web-barred, and an explicit look-up lost the web tools.
console.log("CR-61: an explicit look-up in a trailing paragraph keeps the web tools:");
{
  // The exact text of evals/cases/h01b-pasted-plus-look-up.json.
  const LOOKUP = "\n\n\nAlso, check online whether autoaction.app is still trading and say so next to the invoice item.";
  const H01B =
    "Here are the notes from our sales sync — turn them into an action list with an owner and a due date for each item:\n\n" +
    "- the Chinon quote still hasn't gone out, Raj is chasing it, it was due last Wednesday\n" +
    "- the autoaction.app invoice is unpaid, Dana owns it, it needs paying before Friday\n" +
    "- new-hire onboarding has no owner yet\n" +
    "- Q4 numbers need checking against the ledger, Maria said she'd do it next week\n" +
    "- the website refresh brief is stuck with the agency and nobody has looked at it" +
    LOOKUP;
  const s = selectTools(turn(H01B, {}, { pastedMaterial: true }));
  eq("the hard rule does not fire on H-01b", s.webBarred, false);
  check("web_search is offered", s.toolsOffered.includes("web_search"), JSON.stringify(s.toolsOffered));
  check("read_web_page is offered", s.toolsOffered.includes("read_web_page"), JSON.stringify(s.toolsOffered));
  eq("the web pre-pass runs", s.webPrepass, true);

  // The same paste with the look-up removed is still barred: the fix must not
  // switch the hard rule off for every paste.
  const barred = selectTools(turn(H01B.replace(LOOKUP, ""), {}, { pastedMaterial: true }));
  eq("the same paste without the look-up is still barred", barred.webBarred, true);
  check("and offers no web tool", !hasWeb(barred.toolsOffered), JSON.stringify(barred.toolsOffered));
  eq("and the pre-pass is off", barred.webPrepass, false);

  // The registry is the last gate: a web call the model emits anyway is refused.
  const refused = refusalFor("web_search", { draftGateOpen: false, webBarred: true });
  check("a barred turn refuses web_search by name", !!refused && /not offered on this turn/.test(refused), String(refused));
  const notBarred = refusalFor("web_search", { draftGateOpen: false, webBarred: false });
  eq("an unbarred turn does not refuse it", notBarred, null);
}

// ── 3. a URL in the message ──────────────────────────────────────────────
console.log("CR-61: a URL in the message is an ask for the web:");
{
  const m = SALES_SYNC.replace(
    "Please make an action list with owner and due date.",
    "Read https://autoaction.app and summarize it, then make the list.",
  );
  const s = selectTools(turn(m, {}, { pastedMaterial: true }));
  check("web_search is offered", s.toolsOffered.includes("web_search"), JSON.stringify(s.toolsOffered));
  eq("the hard rule does not fire", s.webBarred, false);
}

// ── 4. GAP-21: a "price" column is not the market ────────────────────────
console.log("CR-61: a price column in the person's own sheet never reaches the web:");
{
  const s = selectTools(turn(PRICE_SHEET, {}, { pastedMaterial: true }));
  check("no web_search", !s.toolsOffered.includes("web_search"), JSON.stringify(s.toolsOffered));
  eq("no web pre-pass", s.webPrepass, false);
  // A sheet read still forces its read when nothing else claims the turn. (The
  // "price" HEADER happens to trip the CR-29 paper-money ask too, which blocked
  // read_table's force before this ticket and still does — the assert below pins
  // that as unchanged rather than pretending it away.)
  eq("a plain read_table ask still forces read_table", selectTools(turn("Read the csv and list every row.", {}, { pastedMaterial: true })).forcedTool, "read_table");
  eq("the price header blocks the force exactly as before", s.forcedTool, legacy(turn(PRICE_SHEET, {}, { pastedMaterial: true })).forced);

  // …and the same sheet as an upload, not a paste.
  const up = selectTools(turn("Read the csv and list every row.", {}, { attachments: ["orders.csv"] }));
  check("an uploaded sheet is material too", !hasWeb(up.toolsOffered), JSON.stringify(up.toolsOffered));
  eq("its pre-pass is off", up.webPrepass, false);
  eq("read_table is forced", up.forcedTool, "read_table");

  // A sheet read that also asks the live market keeps its lookup (case F, room 14032).
  const both = selectTools(turn("Read my quote.csv and compare it with today's gold price.", {}, { attachments: ["quote.csv"] }));
  check("a sheet plus a world ask keeps the web tools", both.toolsOffered.includes("web_search"), JSON.stringify(both.toolsOffered));
  eq("…and its pre-pass", both.webPrepass, true);
}

// ── 5. the "Source:" line ────────────────────────────────────────────────
console.log("CR-61: a Source: line needs a web tool that actually ran:");
{
  const reply = `Here's your action list from the sync notes.\n\n1. Chase the Chinon quote\n2. Pay the autoaction.app invoice\n\nSource: https://autoaction.app/`;
  eq("no web tool ran on a pasted-notes turn", webToolsRanThisTurn({}), false);
  const stripped = stripUnreadCitations(reply, []);
  check("the line is gone when no page was read", !/Source:/.test(stripped), stripped);
  check("the answer itself survives", stripped.includes("Chase the Chinon quote"), stripped);
  eq("a page the pre-pass read is evidence", webToolsRanThisTurn({ webCitation: "https://autoaction.app/" }), true);
  eq("a body read this turn is evidence", webToolsRanThisTurn({ readPages: [{ url: "https://autoaction.app/" }] }), true);
  const kept = stripUnreadCitations(reply, ["https://autoaction.app/"]);
  check("…and the line stands when it was earned", /Source:/.test(kept), kept);
}

// ── 6. parity with the old chain ─────────────────────────────────────────
// Every turn here used to get a tool surface (or not) from the flag chain. The
// new decision must agree on all of them: same surface, same forced tool, same
// offered names. The two bug classes above are the only intended differences,
// and none of these turns is one of them.
console.log("CR-61: every old-flag behavior is preserved (oracle = the chain it replaces):");
const PARITY: Array<{ label: string; t: Turn }> = [
  {
    label: "read the csv (CR-41 QA wording)",
    t: turn("What's in qa648-table-1754520000.csv? Read the csv and list every row with its qty and price."),
  },
  { label: "open that item (CR-36)", t: turn("Open that contract and tell me what the price clause says.") },
  { label: "recall their own work (CR-37)", t: turn("What did we decide about the cafe lease?") },
  { label: "keep the dates as calendar files", t: turn("Put these dates in my calendar and give me an .ics.") },
  { label: "a reminder (CR-38)", t: turn("Remind me every Monday at 9 to check the invoices.") },
  { label: "the loaves (CR-56)", t: turn("Loaves at $7, cost $1.45 each, cover $400 rent. How many loaves?") },
  { label: "a diagram over an open draft gate", t: turn("Sketch the funnel for me.", { draftGateOpen: true }) },
  { label: "a document asked for in words", t: turn("Write me a one-page proposal document for the Chinon job.", { draftGateOpen: true }) },
  { label: "a flow to run (CR-39)", t: turn("Run my onboarding flow.") },
  { label: "a paper's money (CR-29)", t: turn("What's the total on this page?", { paperOnJob: true }) },
  { label: "a paper's dates (CR-27)", t: turn("When does this quote expire?", { paperOnJob: true }) },
  { label: "a lookup, no material", t: turn("Search the web for the newest chatgpt plan and cite the source.") },
  { label: "a plain chat turn", t: turn("Thanks, that's helpful.") },
  { label: "a browser turn told to go", t: turn("Go ahead and post it on the site.", { browserTurn: true, executeRequested: true }) },
];
for (const { label, t } of PARITY) {
  const old = legacy(t);
  const now = selectTools(t);
  const okSurface = now.surfaceOpen === old.surfaceOpen;
  const okForced = now.forcedTool === old.forced;
  const legacyList = old.surfaceOpen ? t.facts?.candidates ?? [] : t.facts?.hiveCandidates ?? [];
  const okTools = JSON.stringify([...now.toolsOffered].sort()) === JSON.stringify([...legacyList].sort());
  const okPrepass = now.webPrepass === old.prepass;
  check(
    `${label}`,
    okSurface && okForced && okTools && okPrepass,
    `surface ${now.surfaceOpen}/${old.surfaceOpen}, forced ${now.forcedTool}/${old.forced}, ` +
      `tools ${okTools ? "same" : JSON.stringify(now.toolsOffered)}, prepass ${now.webPrepass}/${old.prepass}`,
  );
}

// ── the two intended differences, stated out loud ────────────────────────
// Everything else above is parity. These are the bug classes the ticket is FOR:
// the old chain gave a pasted-material turn the web tools (GAP-21's read_web_page
// 2-of-4) and let a "Source:" line stand on a page nobody read (H-01/H-18).
console.log("CR-61: the intended differences from the old chain:");
{
  // A make-request over pasted notes, with the surface open the way a "I want to
  // make…" turn opens it: the old chain hands the model the whole read-only web.
  const t = turn(SALES_SYNC, { draftGateOpen: true }, { pastedMaterial: true });
  const old = legacy(t);
  const now = selectTools(t);
  check("old: the web tools were on the table", (t.facts?.candidates ?? []).includes("web_search"));
  check("new: they are not", !now.toolsOffered.includes("web_search"), JSON.stringify(now.toolsOffered));
  check("new: the rest of the offered set is identical", now.toolsOffered.every((n) => (t.facts?.candidates ?? []).includes(n)));
  check("old and new agree the pre-pass is off", old.prepass === now.webPrepass && now.webPrepass === false);

  // The price-column sheet, same shape: the web tools were offered and are not.
  const sheet = turn(PRICE_SHEET, { draftGateOpen: true }, { pastedMaterial: true });
  check("old: a price column still got web_search", (sheet.facts?.candidates ?? []).includes("web_search"));
  check("new: it does not", !selectTools(sheet).toolsOffered.includes("web_search"));
}

// The forced tool must never be a name the turn was not offered.
console.log("CR-61: the forced tool is always one of the offered tools:");
{
  let bad = 0;
  for (const { t } of PARITY) {
    const s = selectTools(t);
    if (s.forcedTool && !s.toolsOffered.includes(s.forcedTool)) bad += 1;
  }
  eq("every forced tool is in toolsOffered", bad, 0);
}

console.log("");
if (failures > 0) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("tool selection: all checks passed");
