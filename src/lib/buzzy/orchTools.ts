/**
 * Which tools an Orchestrate step may name, and what each one touches (CR-35).
 *
 * Before this table, a tool node's `config.tool` was free text that nothing checked:
 * `validateOrchestration` only asked that it was non-empty, `boardToSpec` slugged the
 * card's words into a name, and a run fell through to the generic "produce the work
 * product" model prompt without ever calling a tool. A card titled "Email the
 * subscribers" became a tool called `email_the_subscribers` that no code has.
 *
 * This module is the ONE list. Each tool declares exactly ONE scope:
 *
 *   read           — it fetches or computes and writes nothing. Safe to run alone.
 *   internal-write — it writes the person's own rows (a draft, a board card).
 *   outbound       — it acts outside BeeZilla or spends money (send, publish, call a
 *                    webhook, drive a browser, start work, generate paid media). A flow
 *                    may only reach one through an approval step's `approved` exit.
 *
 * Pure by design: `orchestration.ts` is bundled into `public/buzzy/orchestration.js` by
 * `scripts/build-orchestration-client.mjs`, so importing `toolRegistry` here would drag
 * the provider SDKs into the page. The scope/`sideEffects`/`egress` agreement is held by
 * `scripts/test-orch-tools.ts`, which reads BOTH modules on the server.
 *
 * `runnable: false` means the name is declared so a flow can name it, the Inspector can
 * show it, and a run can refuse it in plain words — never that it can execute. CR-35a
 * declares; CR-35b (the executor) is what makes the first nine run. (This flag is NOT
 * `ToolPolicy.offered`: a chat turn is never offered save_draft, yet a flow step may run it.)
 */

export type OrchToolScope = "read" | "internal-write" | "outbound";

export interface OrchToolSpec {
  /** The exact string a tool node's `config.tool` must hold. */
  name: string;
  scope: OrchToolScope;
  /** true = a Phase 1 step the runner may execute (CR-35b). false = declared only. */
  runnable: boolean;
  /** Plain-language reason a run refuses it. Required whenever runnable is false. */
  withheldReason?: string;
}

export const ORCH_TOOLS: readonly OrchToolSpec[] = Object.freeze([
  // ── read — Phase 1, executable ───────────────────────────────────────
  {
    name: "web_search",
    scope: "read",
    runnable: true,
  },
  {
    name: "read_web_page",
    scope: "read",
    runnable: true,
  },
  {
    name: "search_knowledge",
    scope: "read",
    runnable: true,
  },
  {
    name: "search_inspiration",
    scope: "read",
    runnable: true,
  },
  {
    // CR-36: it opens the person's own card, paper or Library document by id. A flow
    // run has no board description and no job, so a step cannot name an item to open
    // yet; listed so a flow naming it is refused in words, not called unknown.
    name: "open_item",
    scope: "read",
    runnable: false,
    withheldReason: "it opens an item on the person's board or in their Library, and a run has no board to read.",
  },
  {
    // CR-37: it searches the person's own jobs, chats and Library documents. A flow
    // run has no signed-in conversation to search from yet, so it is listed (a flow
    // naming it is refused in words) but not in Phase 1's runnable nine.
    name: "search_my_work",
    scope: "read",
    runnable: false,
    withheldReason: "it searches the person's own chats and documents, and a run has no conversation to search from.",
  },
  {
    // CR-41: reads a CSV/XLSX from the person's Library. A pre-approved flow step
    // has no uploaded file chosen, so it is listed (a flow naming it is refused in
    // words) and kept out of Phase 1's runnable nine.
    name: "read_table",
    scope: "read",
    runnable: false,
    withheldReason: "it reads a spreadsheet the person uploaded or a table on a page, and a run has neither a file nor a page chosen yet.",
  },
  {
    // CR-39: outbound by the table's own definition — it "starts work" and spends the
    // owner's model calls — but declared only: a run may not start another flow (that
    // is how a loop of runs is born), and it has no board or conversation to resolve a
    // flow name from. A step naming it is refused in words.
    name: "run_orchestration",
    scope: "outbound",
    runnable: false,
    withheldReason: "a run cannot start another flow — start it from Talk instead.",
  },
  {
    name: "calculate",
    scope: "read",
    runnable: true,
  },
  {
    name: "plan_dates",
    scope: "read",
    runnable: true,
  },
  {
    name: "lookup_market_rate",
    scope: "read",
    runnable: true,
  },

  // ── read — real tools a flow may not run yet ─────────────────────────
  {
    // Superseded in chat by read_web_page (it fetches, then renders when the page
    // needs JavaScript). Kept listed so a flow naming it is refused by name, with
    // the same reason the chat loop gives.
    name: "fetch_website",
    scope: "read",
    runnable: false,
    withheldReason: "read_web_page replaces it — use that step instead.",
  },
  {
    name: "check_paper",
    scope: "read",
    runnable: false,
    withheldReason: "it needs a paper on a job, and a run has no job.",
  },
  {
    name: "compare_paper_versions",
    scope: "read",
    runnable: false,
    withheldReason: "it needs a paper on a job, and a run has no job.",
  },
  {
    name: "check_paper_dates",
    scope: "read",
    runnable: false,
    withheldReason: "it needs a paper on a job, and a run has no job.",
  },
  {
    name: "check_paper_parties",
    scope: "read",
    runnable: false,
    withheldReason: "it needs a paper on a job, and a run has no job.",
  },
  {
    name: "check_paper_money",
    scope: "read",
    runnable: false,
    withheldReason: "it needs a paper on a job, and a run has no job.",
  },
  {
    name: "ask_bzilla",
    scope: "read",
    runnable: false,
    withheldReason: "it is a question between bots, and a flow step has no conversation to ask in.",
  },
  {
    name: "ask_agent",
    scope: "read",
    runnable: false,
    withheldReason: "it is a question between bots, and a flow step has no conversation to ask in.",
  },

  // ── internal-write — the person's own rows, nothing leaves BeeZilla ──
  {
    // CR-35's first internal write: a draft in the person's Library. A draft is not
    // an accepted version, so a wrong step cannot overwrite what the owner approved.
    name: "save_draft",
    scope: "internal-write",
    runnable: true,
  },
  {
    // Append a card to the person's own Idea Board through the existing
    // revision-checked save, so two computers cannot silently overwrite each other.
    name: "add_idea_board_card",
    scope: "internal-write",
    runnable: true,
  },
  {
    name: "write_paper_cards",
    scope: "internal-write",
    runnable: false,
    withheldReason: "it puts a paper's lines on a board, and a run has no paper.",
  },
  {
    name: "render_document",
    scope: "internal-write",
    runnable: false,
    withheldReason: "rendering a deliverable is not a Phase 1 step; it lands with the runner's deliverable work.",
  },
  {
    // CR-52: it draws the infographic from a typed spec the model writes, through the
    // same renderer the artifact page uses. A pre-approved flow step has no draft open
    // for the owner to look at and no conversation for the picture to land in, so it
    // is listed (a flow naming it is refused in words), not run.
    name: "render_infographic",
    scope: "internal-write",
    runnable: false,
    withheldReason: "it draws a picture from a typed spec, and a run has no draft open to approve it.",
  },
  {
    name: "render_presentation",
    scope: "internal-write",
    runnable: false,
    withheldReason: "rendering a deliverable is not a Phase 1 step; it lands with the runner's deliverable work.",
  },
  {
    name: "render_sheet",
    scope: "internal-write",
    runnable: false,
    withheldReason: "rendering a deliverable is not a Phase 1 step; it lands with the runner's deliverable work.",
  },
  {
    name: "draw_board",
    scope: "internal-write",
    runnable: false,
    withheldReason: "it draws on the conversation's board, and a run has no conversation board.",
  },
  {
    // CR-40 (#594), answer (b): the note a CHAT turn may add to the person's board.
    // The page performs the add beside them (whiteboard.js act "note"), so — like
    // draw_board — a flow run has no board to write on and it stays declared here.
    name: "add_idea_board_note",
    scope: "internal-write",
    runnable: false,
    withheldReason: "it adds a card to the conversation's board, and a run has no conversation board.",
  },
  {
    name: "make_agent",
    scope: "internal-write",
    runnable: false,
    withheldReason: "making an agent is something BeeZilla does on a turn where the person asks for one.",
  },
  {
    name: "use_the_hive",
    scope: "outbound",
    runnable: false,
    withheldReason: "the Hive is asked for in a conversation, where the person can answer what it asks.",
  },
  {
    // CR-38: it creates/lists/cancels one of the person's own scheduled jobs. A flow
    // run has no one to confirm a cadence with, and a scheduled run that schedules
    // itself is a loop nobody asked for — listed so a flow naming it is refused in
    // words, never run.
    name: "schedule_job",
    scope: "internal-write",
    runnable: false,
    withheldReason: "it sets up a repeating job from a conversation, and a run has no one to confirm the cadence with.",
  },
  {
    // calendar-dates (stamped, room 15326): it stages .ics files out of an APPROVED
    // job's own text. A flow run has no approved version to read and no conversation
    // for the files to land in — listed so a flow naming it is refused in words,
    // never run. Nothing outbound lives here: no compose link, no calendar connect.
    name: "calendar_dates",
    scope: "internal-write",
    runnable: false,
    withheldReason: "it takes dates from an approved job in a conversation, and a run has no approved version and no chat to hand files to.",
  },

  // ── outbound — declared now, executable never in Phase 1 ─────────────
  // None of these four has a backend anywhere in the repo: the outbound approval
  // route records `not_sent` because no delivery channel is configured. They are
  // listed so the validator can reason about them and a run can refuse them in
  // plain words. A real channel is CR-42, parked until Shane decides.
  {
    name: "send_email",
    scope: "outbound",
    runnable: false,
    withheldReason: "sending email needs a delivery channel BeeZilla does not have yet (CR-42, parked).",
  },
  {
    name: "send_slack",
    scope: "outbound",
    runnable: false,
    withheldReason: "Slack is not connected; there is no Slack code in BeeZilla yet.",
  },
  {
    name: "publish_post",
    scope: "outbound",
    runnable: false,
    withheldReason: "publishing to a site needs a connected account BeeZilla does not have yet.",
  },
  {
    name: "call_webhook",
    scope: "outbound",
    runnable: false,
    withheldReason: "calling a webhook is a send, and no webhook channel is configured.",
  },
  {
    name: "generate_music",
    scope: "outbound",
    runnable: false,
    withheldReason: "it spends metered provider credit, which a step may not do.",
  },
  {
    name: "generate_video",
    scope: "outbound",
    runnable: false,
    withheldReason: "it spends Honey and plan minutes, which a step may not do.",
  },
  {
    name: "use_browser",
    scope: "outbound",
    runnable: false,
    withheldReason: "it drives a live browser session, which a step may not do.",
  },
  {
    name: "start_code_project",
    scope: "outbound",
    runnable: false,
    withheldReason: "it starts agents building software, which a step may not do.",
  },
]);

const BY_NAME = new Map<string, OrchToolSpec>(ORCH_TOOLS.map((t) => [t.name, t]));

/** The entry for an exact tool name, or undefined when BeeZilla has no such tool. */
export function orchTool(name: string): OrchToolSpec | undefined {
  return BY_NAME.get(String(name ?? "").trim());
}

export function isKnownOrchTool(name: string): boolean {
  return orchTool(name) !== undefined;
}

/** True for a tool that acts outside BeeZilla or spends money (the approval rule's subject). */
export function isOutboundOrchTool(name: string): boolean {
  return orchTool(name)?.scope === "outbound";
}

export function orchToolsFor(scope: OrchToolScope): OrchToolSpec[] {
  return ORCH_TOOLS.filter((t) => t.scope === scope);
}

/** The names a Phase 1 step may use — the closed list the builder prompt is given. */
export function orchStepToolNames(): string[] {
  return ORCH_TOOLS.filter((t) => t.runnable).map((t) => t.name);
}

/** Every name, grouped for a picker. Read tools first, then writes, then outbound. */
export function orchToolGroups(): Array<{ scope: OrchToolScope; tools: OrchToolSpec[] }> {
  return (["read", "internal-write", "outbound"] as const).map((scope) => ({
    scope,
    tools: orchToolsFor(scope),
  }));
}
