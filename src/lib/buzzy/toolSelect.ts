/**
 * CR-61 (#739) — ONE tool-selection step for a Buzzy turn.
 *
 * Before this file, which tools a turn could call was decided by a chain of
 * regex flags in server.ts (calendarDatesAsk, openItemAsk, searchWorkAsk,
 * readTableAsk, … seventeen of them), a sixteen-arm ternary that picked the
 * forced tool, and `needsWebPrepass` deciding the web on its own. The flags
 * overlapped, so one message could be read two ways at once: pasted notes and
 * an uploaded sheet still got a web search (GAP-21: read_web_page ran 2 of 4 on
 * pasted material after #728), a 'price' column in the person's own spreadsheet
 * armed a lookup, and the model then wrote a "Source:" line for a page nobody
 * opened (H-01, H-18).
 *
 * Now: one function, one pass, one answer.
 *
 *   selectTools(turn) -> { toolsOffered, forcedTool, reasons, webPrepass, … }
 *
 * The old regex helpers are still the read of the turn's words — they are how
 * "they asked to read a table" is known — but they no longer gate anything on
 * their own: each one is one field of ASKS, and every decision (is a tool
 * surface open? which single tool is forced? does the web pre-pass run? are the
 * web tools on the table?) is made once, here, in one order, with a reason.
 *
 * THE HARD RULE. Enforced after the selection and before the model ever sees a
 * tool list: if the person pasted or uploaded the material this turn and did
 * not ask for the web — no URL, no "look up"/"search"/"browse", no recency word
 * next to something whose value changes — then web_search, read_web_page,
 * fetch_website and lookup_market_rate are withdrawn from the offered tools and
 * the web pre-pass does not run. Material answers material. A turn that DOES ask
 * the web keeps every one of them ("read my quote.csv and look up today's gold
 * price").
 *
 * Regex only. There is no classifier model call, so a turn costs what it cost
 * before. `reasons[]` is the audit trail: the CR-63 turn trace (PR #769, a
 * sibling branch — deliberately not imported here) will carry it as-is; until
 * that lands the same list is compressed into `gateTag`, which the existing
 * tool-call telemetry row (buzzy_tool_calls.gate) already stores, so a wrong
 * tool choice can be read rather than guessed.
 */

import { asksForArithmetic } from "./calc";
import { asksForCalendarDates } from "./calendarDates";
import { parsePastedTables } from "./dataSheet";
import { isChartRequest, isDiagramRequest, isExplicitDocumentRequest } from "./intent";
import { asksForPaperCards } from "./inboundCheck";
import { asksToOpenItem } from "./openItem";
import { asksForPaperChanges } from "./paperChanges";
import { asksForPaperMoney } from "./paperMoney";
import { asksForPaperParties } from "./paperParties";
import { asksForSchedule } from "./planDates";
import { asksToRunOrchestration } from "./runOrchestration";
import { asksToManageSchedule } from "./scheduleJob";
import { asksToSearchWork } from "./searchWork";
import { asksToReadTable } from "./tableRead";
import { asksForPaperDates } from "./timeCheck";
import { askOverPastedContent, asksForThePastedLink, asksForTheWeb, forbidsTheWeb, needsWebPrepass, personWordsOutsidePaste } from "./webPrepass";

/**
 * The tools that reach the live web from a chat turn. Kept in step with
 * WEB_TOOLS in chatToolFollowup.ts (same four: search, page read, the retired
 * fetch_website, and the market-rate lookup). `use_browser` is deliberately NOT
 * here: it rides a turn that asked for something to be done on a website
 * (browserTurn), so withdrawing it could only ever cancel an ask the person
 * made in words.
 */
const WEB_TOOL_NAMES = new Set([
  "web_search",
  "read_web_page",
  "fetch_website",
  "lookup_market_rate",
]);

/** What the turn's words ask for, read by the same helpers the harness always used. */
export interface TurnAsks {
  /** CR-22: this paper's cards, on the board. */
  paperWrite: boolean;
  /** CR-26: what changed between versions. */
  paperChanges: boolean;
  /** CR-27: when something on the page runs out. */
  paperDates: boolean;
  /** CR-29: the money figures the page prints. */
  paperMoney: boolean;
  /** CR-28: who the page says is named. */
  paperParties: boolean;
  /** CR-36: open or read one item. */
  openItem: boolean;
  /** CR-37: search or recall their own past work. */
  searchWork: boolean;
  /** CR-41: read a table they already have. */
  readTable: boolean;
  /** calendar-dates: keep the approved dates as calendar files. */
  calendarDates: boolean;
  /** CR-24: work out WHEN. */
  schedule: boolean;
  /** CR-38: a reminder or a repeating job. */
  scheduleJob: boolean;
  /** CR-39: run or check one of their saved flows. */
  runFlow: boolean;
  /** CR-56: a sum. */
  arithmetic: boolean;
  /** …and the calculator owns the turn: not a browser ask, not a schedule ask. */
  arithmeticTool: boolean;
  /** A sketch / diagram / map was asked for. */
  diagram: boolean;
  /** A data chart was asked for (intent.ts isChartRequest, minus the asks the other makers own). */
  chartData: boolean;
  /** A file was asked for, in words. */
  explicitDocument: boolean;
}

/**
 * Facts about this turn that are not in its words: what the harness already
 * knows (a brief is complete, a paper is on the job, the board has a browser
 * node). Everything here is state, never a judgement about the message — those
 * live in TurnAsks, read by selectTools itself.
 */
export interface ToolSelectFacts {
  /** The owner chose Lockdown: nothing that leaves BeeZilla. */
  lockdown?: boolean;
  /** The turn is the board building a flow; it decides its own tools. */
  orchestrating?: boolean;
  /** CR-61 input: the brief is complete, or the rule's "go" opened the makers. */
  draftGateOpen?: boolean;
  /** A paper is on this job, so the paper tools are on the table. */
  paperOnJob?: boolean;
  /** The owner asked for something to be done on a website, or told it to go. */
  browserTurn?: boolean;
  /** This turn asks for software to be made or changed (codeMonkey.isCodeTurn). */
  codeRequest?: boolean;
  /** "Do it now" (req.execute) or a browser order in the words. */
  executeRequested?: boolean;
  /** A diagram was asked for (intent.ts, minus the 3D/video/agent asks the server knows). */
  diagram?: boolean;
  /** A data chart was asked for — same shape as `diagram`, decided server-side (CR-46 slice 3). */
  chartData?: boolean;
  /** The owner's message carries a pasted table: the rows a chart is cut from (CR-46 slice 3). */
  hasTable?: boolean;
  /** The turn asks for a file to be made or saved. */
  wantsLibraryFile?: boolean;
  /** Their words are about the Hive beyond a doubt (hiveTools.ts theHiveOffer). */
  hiveSure?: boolean;
  /** Names the registry offers on a turn that has a tool surface. */
  candidates?: string[];
  /** Names the registry offers on a turn that has none (the hive's asking tools). */
  hiveCandidates?: string[];
}

/** The small typed input. Everything a tool decision is allowed to depend on. */
export interface ToolSelectTurn {
  /** The owner's message, exactly as typed or spoken. */
  message: string;
  /** Files uploaded with this turn (names are enough: this is "material is in hand"). */
  attachments?: string[];
  /** The material the person pasted, or true. Absent when nothing was pasted. */
  pastedMaterial?: boolean | string;
  /** Which lane this turn is on. A spoken turn has no tools at all. */
  surface: "text" | "voice" | "board" | string;
  /** Their last turns, oldest → newest: "no, I mean the cheapest one" is looked up with its question. */
  earlierTurns?: string[];
  facts?: ToolSelectFacts;
}

export interface ToolSelection {
  /** The names this turn may call, in the order the caller gave them. */
  toolsOffered: string[];
  /** The one tool the harness makes the model call, or null. Never a name outside toolsOffered. */
  forcedTool: string | null;
  /** One line per rule that fired, in the order it was considered. The CR-63 trace's material. */
  reasons: string[];
  /** May the web pre-pass run? False under lockdown/orchestration, and on material-with-no-web-ask turns. */
  webPrepass: boolean;
  /** The hard rule fired: material in hand, no web ask, so the web tools are gone. */
  webBarred: boolean;
  /** Is this turn offered a tool surface at all? False = a plain chat turn (streamed, no tools). */
  surfaceOpen: boolean;
  /** The ask readings this decision was made from — the callers no longer recompute them. */
  asks: TurnAsks;
  /** Compact form of `reasons` for the existing tool-call telemetry row. */
  gateTag: string;
}

const str = (v: unknown): string => String(v ?? "");

/**
 * Read the turn's words once, with the helpers that already own each reading.
 * Nothing here decides anything: these are the inputs to the rules below.
 */
export function readAsks(turn: ToolSelectTurn): TurnAsks {
  const message = str(turn.message);
  const facts = turn.facts ?? {};
  // Paper precedence is part of the reading, not a gate: a clock question stays
  // with check_paper_dates, so it is never also a parties ask (CR-28/CR-27).
  const paperDates = asksForPaperDates(message);
  const scheduleJob = asksToManageSchedule(message);
  const arithmetic = asksForArithmetic(message);
  return {
    paperWrite: asksForPaperCards(message),
    paperChanges: asksForPaperChanges(message),
    paperDates,
    paperMoney: asksForPaperMoney(message),
    paperParties: !paperDates && asksForPaperParties(message),
    openItem: asksToOpenItem(message),
    searchWork: asksToSearchWork(message),
    readTable: asksToReadTable(message),
    calendarDates: asksForCalendarDates(message),
    schedule: asksForSchedule(message),
    scheduleJob,
    runFlow: asksToRunOrchestration(message),
    arithmetic,
    // CR-56 review: naming numbers is not asking for a sum. "Use your browser to
    // compare 2 sites and 3 prices?" is the browser's turn and "schedule a
    // reminder every Monday at 9 about the 2 invoices?" is the schedule's; the
    // calculator never takes the turn from either.
    arithmeticTool: arithmetic && !facts.browserTurn && !scheduleJob,
    diagram: facts.diagram ?? isDiagramRequest(message),
    // CR-46 slice 3: the chart ask is read the same way the diagram ask is — the
    // harness fact wins, the detector is the offline fallback (scripts/test-tool-select-chart.ts).
    chartData: facts.chartData ?? isChartRequest(message),
    explicitDocument: isExplicitDocumentRequest(message),
  };
}

/**
 * Does this turn get a tool list at all? A plain chat turn keeps an EMPTY list
 * (a non-empty list is what turns streaming off, and the 12s answer is the
 * cost). Same rule the flag chain spelled out inline; one implementation now,
 * so the paper lookup below and the selection can never disagree about it.
 */
export function opensToolSurface(turn: ToolSelectTurn): boolean {
  const a = readAsks(turn);
  const f = turn.facts ?? {};
  return Boolean(
    f.draftGateOpen ||
      a.explicitDocument ||
      f.codeRequest ||
      f.browserTurn ||
      a.paperWrite ||
      a.paperChanges ||
      a.paperDates ||
      a.paperMoney ||
      a.paperParties ||
      a.openItem ||
      a.searchWork ||
      a.readTable ||
      a.arithmeticTool ||
      a.schedule ||
      a.scheduleJob ||
      a.runFlow ||
      a.calendarDates,
  );
}

/**
 * Is the material in hand — pasted into the message, uploaded, notes-shaped, or
 * a table the person dropped in? The three paste detectors are the ones the
 * harness already had (webPrepass.askOverPastedContent for H-01's sales-sync
 * notes, dataSheet.parsePastedTables for a dropped spreadsheet).
 */
function materialInHand(turn: ToolSelectTurn, pasteAsk: string | null): boolean {
  const message = str(turn.message);
  if (turn.pastedMaterial === true) return true;
  if (typeof turn.pastedMaterial === "string" && turn.pastedMaterial.trim() !== "") return true;
  if ((turn.attachments ?? []).length > 0) return true;
  if (pasteAsk !== null) return true;
  if (parsePastedTables(message).length > 0) return true;
  return false;
}

interface ForcedRule {
  tool: string;
  /** Why this tool, in the owner's terms — it goes into reasons[]. */
  why: string;
  /** The chain's guards, verbatim: the first rule whose guards hold wins. */
  when: (a: TurnAsks, f: ToolSelectFacts) => boolean;
}

/** "A more specific ask wins above this" — the guard every ask-gated tool shares. */
const notBeatenBy = (a: TurnAsks, f: ToolSelectFacts): boolean =>
  !a.explicitDocument &&
  !f.browserTurn &&
  !a.diagram &&
  !f.codeRequest &&
  !a.paperWrite &&
  !a.paperChanges &&
  !a.paperDates &&
  !a.paperMoney &&
  !a.paperParties;

/**
 * Which single tool is forced, in precedence order. This IS the old ternary,
 * as data: same arms, same order, same guards — the model treats an optional
 * tool as optional, and each of these was forced because a prose answer to that
 * ask is the failure that arm exists to prevent.
 */
const FORCED_RULES: ForcedRule[] = [
  {
    tool: "use_the_hive",
    why: "asked for something on the Hive, or answered a question from it",
    // First: "find a better way to do my weekly invoices" names a schedule and a document, and is about neither.
    when: (_a, f) => f.hiveSure === true,
  },
  {
    tool: "plan_dates",
    why: "asked only WHEN this happens",
    // A paper ask only competes when there is a paper on the job: its tool is never
    // forced without one. "Work out when I can do this: ... then pay the deposit ..."
    // reads as a money ask and a dates ask, and used to lose its dates to the calculator.
    when: (a, f) =>
      a.schedule && !f.draftGateOpen && !a.explicitDocument && !f.browserTurn && !a.diagram &&
      !(f.paperOnJob && (a.paperWrite || a.paperChanges || a.paperDates || a.paperMoney || a.paperParties)) && !f.codeRequest,
  },
  {
    tool: "render_document",
    why: "asked for a file in words",
    when: (a, f) => Boolean(f.draftGateOpen) && a.explicitDocument,
  },
  {
    tool: "calculate",
    why: "asked for a sum, and the number must come from the calculator",
    when: (a) => a.arithmeticTool,
  },
  {
    tool: "draw_board",
    why: "asked for a changeable diagram",
    when: (a, f) => a.diagram && Boolean(f.draftGateOpen),
  },
  {
    tool: "render_infographic",
    why: "asked for a chart, and the rows are in hand",
    // CR-46 slice 3 (issue #600): a chart ASK with the rows in hand forces the chart
    // renderer — the same discipline as the diagram above. "Make me a pie chart of my
    // sales" must never be answered with prose when the table is right there in the
    // message. Two guards, both deliberate:
    //   - a.chartData: isChartRequest defers to the diagram, video, 3D and document
    //     detectors, so "flow chart" keeps draw_board and "chart race" keeps video;
    //   - f.hasTable: a PASTED table is the evidence the chart is cut from. A chart
    //     ask with no rows must not force anything — the model asks for the data
    //     instead of inventing numbers. An uploaded file is read_table's turn; its
    //     rows ground the chart through the tool output, not a forced first call.
    // Precedence: after draw_board (a "flow chart" ask keeps its tool) and after
    // calculate (a "sum and chart it" ask computes first — the numbers then ground
    // the chart through the tool output), before the paper rules.
    when: (a, f) => a.chartData && Boolean(f.hasTable) && Boolean(f.draftGateOpen),
  },
  {
    tool: "write_paper_cards",
    why: "asked for this paper's cards on the board",
    when: (a, f) => Boolean(f.paperOnJob) && a.paperWrite,
  },
  {
    tool: "compare_paper_versions",
    why: "asked what changed between versions",
    when: (a, f) => Boolean(f.paperOnJob) && a.paperChanges,
  },
  {
    tool: "check_paper_money",
    why: "asked what money figures the page prints",
    when: (a, f) => Boolean(f.paperOnJob) && a.paperMoney,
  },
  {
    tool: "check_paper_dates",
    why: "asked when something on the page runs out",
    when: (a, f) => Boolean(f.paperOnJob) && a.paperDates,
  },
  {
    tool: "check_paper_parties",
    why: "asked who the page says is named",
    when: (a, f) => Boolean(f.paperOnJob) && a.paperParties,
  },
  {
    tool: "run_orchestration",
    why: "asked to run one of their saved flows",
    when: (a, f) => a.runFlow && !a.scheduleJob && notBeatenBy(a, f),
  },
  {
    tool: "schedule_job",
    why: "asked for a reminder or a repeating job",
    when: (a, f) => a.scheduleJob && notBeatenBy(a, f),
  },
  {
    tool: "calendar_dates",
    why: "asked to keep the approved dates as calendar files",
    when: (a, f) => a.calendarDates && notBeatenBy(a, f) && !a.runFlow && !a.scheduleJob,
  },
  {
    tool: "open_item",
    why: "asked to open or read one item",
    when: (a, f) => a.openItem && notBeatenBy(a, f),
  },
  {
    tool: "search_my_work",
    why: "asked what was decided, in their own past work",
    when: (a, f) => a.searchWork && !a.openItem && notBeatenBy(a, f),
  },
  {
    tool: "read_table",
    why: "asked what their own table says",
    when: (a, f) => a.readTable && !a.searchWork && !a.openItem && notBeatenBy(a, f),
  },
  {
    tool: "use_browser",
    why: "told to do the job now, in its browser",
    when: (_a, f) => Boolean(f.browserTurn) && f.executeRequested === true,
  },
];

/**
 * The one step. Every tool decision a Buzzy turn makes comes from here.
 */
export function selectTools(turn: ToolSelectTurn): ToolSelection {
  const facts: ToolSelectFacts = turn.facts ?? {};
  const asks = readAsks(turn);
  const reasons: string[] = [];

  // ── 1. Is this turn offered a tool surface at all? ──────────────────
  const surfaceOpen = opensToolSurface(turn);
  reasons.push(
    surfaceOpen
      ? "any asked-for tool opens the surface (a buffered turn, never a streamed one)"
      : "no tool was asked for: the surface stays closed and the answer streams",
  );

  // ── 2. The hard rule: material in hand, no web ask ──────────────────
  // One read of the words, then one enforcement. This is the bug class the
  // ticket exists for: the paste is the ASK's context, never a question about
  // the world, so a link, a name or the word "price" inside it must not reach
  // the web. A turn that asks the web in words keeps every web tool.
  //
  // The ask is judged where it can be told from the paste (H-01's lesson, kept):
  // on notes-shaped material `askOverPastedContent` returns the make-request
  // paragraph, and only THAT is read for a web ask — otherwise a link sitting in
  // the notes the person pasted would count as "they asked for the web".
  const pasteAsk = askOverPastedContent(str(turn.message));
  const material = materialInHand(turn, pasteAsk);
  // #772 (room 16613): judge the web ask on every paragraph OUTSIDE the paste,
  // not only the make-verb ones — the eval h01b's trailing "Also, check online
  // whether…" is the person's own words and keeps the web. H-01's lesson stands:
  // the note-shaped paste itself is never read for a web ask.
  const judgedAsk = personWordsOutsidePaste(str(turn.message)) ?? str(turn.message);
  // This is the read the pre-pass itself makes (step 5). Defect 2 (room 16905):
  // "the same question alone gets the web" has to hold AFTER material too, so a
  // live-world question that the pre-pass would search for ("What's the weather
  // in Miami tomorrow?") is part of the web ask even though the URL/lookup/verb
  // tests in `asksForTheWeb` miss it. Only a turn whose ask is ABOUT the material
  // — summarize this, what did we decide — loses the web.
  const prepassWanted = needsWebPrepass({
    surface: str(turn.surface) === "voice" ? "voice" : "text",
    lockdown: facts.lockdown === true,
    orchestrating: facts.orchestrating === true,
    message: str(turn.message),
    earlierAsks: turn.earlierTurns ?? [],
    wantsLibraryFile: facts.wantsLibraryFile === true,
  });
  // Defect 1 (room 16905): an ask that points back at the pasted link ("read the
  // link", "the link above", "that URL") is a web ask with no URL of its own.
  const webAsk = asksForTheWeb(judgedAsk) || asksForThePastedLink(judgedAsk) || prepassWanted;
  // The negated-web guard (room #19085): an explicit no-web instruction — in the
  // person's own words OR inside the pasted material ("do not browse the web") —
  // bars the web the same way "no web ask" does. judgedAsk holds only the person's
  // words (H-01), so a ban sitting inside the paste is read here, off the whole
  // turn. Reading a ban is the safe direction: it can only withdraw the web,
  // never arm it.
  const webForbids = forbidsTheWeb(str(turn.message));
  const webBarred = material && (!webAsk || webForbids);
  if (material) {
    reasons.push(
      webForbids
        ? "material in hand and the turn or its paste explicitly forbids the web: web_search, read_web_page, fetch_website and lookup_market_rate withdrawn, web pre-pass off"
        : webAsk
          ? "material in hand, and the turn asks the web in words: the web tools stay"
          : "material in hand and no web ask: web_search, read_web_page, fetch_website and lookup_market_rate withdrawn, web pre-pass off",
    );
  }

  // ── 3. What is on the table ────────────────────────────────────────
  // The registry is still the single source of truth for what may be called;
  // this decides which of its names this turn gets. A closed surface gets the
  // hive's asking tools only (an agent's turn, or a turn about their agents).
  const base = surfaceOpen ? facts.candidates ?? [] : facts.hiveCandidates ?? [];
  const toolsOffered = base.filter((name) => !(webBarred && WEB_TOOL_NAMES.has(name)));
  if (webBarred && base.length !== toolsOffered.length) {
    reasons.push(`web tools removed from the offered list: ${base.length - toolsOffered.length}`);
  }
  if (!surfaceOpen && toolsOffered.length) reasons.push("hive asking tools only");

  // ── 4. The one forced tool ─────────────────────────────────────────
  // Same precedence as the chain it replaces: the first rule whose guards hold
  // and whose tool is actually offered wins. A rule that matches while its tool
  // is not on the table is a harness bug, not a reason to force a call the
  // registry would refuse — it is recorded and skipped.
  let forcedTool: string | null = null;
  for (const rule of FORCED_RULES) {
    if (!rule.when(asks, facts)) continue;
    if (toolsOffered.includes(rule.tool)) {
      forcedTool = rule.tool;
      reasons.push(`forced ${rule.tool}: ${rule.why}`);
    } else {
      reasons.push(`forced ${rule.tool} skipped: it is not offered on this turn`);
    }
    break;
  }

  // ── 5. The web pre-pass ────────────────────────────────────────────
  // The same read the prepass always used (made in step 2, where the hard rule
  // needs it too), then the hard rule on top of it: on pasted material the
  // harness does not search, so no "Source:" line can be earned from a page the
  // turn was never given.
  const webPrepass = prepassWanted && !webBarred;
  reasons.push(
    webPrepass
      ? "web pre-pass on: the turn asks the live web, in words or in its earlier turns"
      : webBarred
        ? "web pre-pass off: material in hand, no web ask"
        : facts.lockdown === true
          ? "web pre-pass off: Lockdown"
          : facts.orchestrating === true
            ? "web pre-pass off: the board is orchestrating"
            : "web pre-pass off: the turn does not ask the live web",
  );

  return {
    toolsOffered,
    forcedTool,
    reasons,
    webPrepass,
    webBarred,
    surfaceOpen,
    asks,
    gateTag: webBarred
      ? "select:pasted-no-web"
      : forcedTool
        ? `select:force=${forcedTool}`
        : surfaceOpen
          ? "select:surface"
          : "select:none",
  };
}

/**
 * CR-61: may a `Source:` line stand on this turn's reply?
 *
 * Only when a web tool actually ran and its URL was read — the pre-pass named a
 * page it read, or a page body landed in `readPages` this turn. Anything else
 * (a link the model remembered, a URL inside the notes the person pasted) is
 * material, not a source. server.ts passes an empty allowed list to
 * stripUnreadCitations when this says no, which is what removes the line.
 */
export function webToolsRanThisTurn(input: {
  webCitation?: string | null;
  readPages?: Array<{ url?: string | null }>;
  searchedWithSources?: boolean;
}): boolean {
  if (input.webCitation) return true;
  if ((input.readPages ?? []).some((p) => Boolean(p?.url))) return true;
  return input.searchedWithSources === true;
}

/** CR-879 (#879): the web pre-pass's own calls, in the turn's tool-log shape.
 *  The pre-pass runs BEFORE the model loop and its calls used to reach only
 *  the tool_calls table and the trace — response.tools was assembled from the
 *  loop's log alone, so a turn the pre-pass grounded (evidence in the prompt,
 *  citations earned from pages read) still reported tools=[] and was
 *  indistinguishable from one answered from memory. server.ts pushes these
 *  into the same log: research this turn fired is research the turn reports,
 *  and an empty tool list then really means nothing ran. */
export function prepassToolLog(
  calls: ReadonlyArray<{ tool: string; ok: boolean; ms: number; errorCode?: string }>,
): Array<{ name: string; ms: number; ok: boolean; code?: string }> {
  return calls.map((c) => ({ name: c.tool, ms: c.ms, ok: c.ok, code: c.ok ? undefined : c.errorCode }));
}
