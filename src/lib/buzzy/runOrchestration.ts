/**
 * CR-39 — "run my weekly research flow": start a saved orchestration from Talk.
 *
 * The runner and its routes already existed (`POST /api/buzzy/graphs/:id/run`,
 * `GET /api/buzzy/runs/:id`, `POST /api/buzzy/runs/:id/approve`, `runner.ts`), and
 * the Orchestrate page could hand a spec to Talk or put it on the board — but a
 * person talking to BeeZilla had no way to say "run that flow". This module is the
 * tool over the SAME store and the SAME runner: no second executor, no new table,
 * no new route, no scheduler. `startRun` is called in process, exactly as the HTTP
 * route calls it.
 *
 * What it may do, and only this:
 *   - `run`: resolve ONE of the person's own saved orchestrations — by its id, or
 *     by a name that matches exactly one of their titles — and call `startRun`.
 *     An ambiguous name is refused WITH the candidates, never "the first one".
 *   - `status`: read one of the person's own runs back (`readRun`) and report its
 *     status in plain words. Read-only.
 *
 * Rules that make it safe to offer a model:
 *   - everything is scoped to `user_id = the signed-in person` (the id comes from
 *     the session, never from the model's arguments): `listGraphs` and `loadGraph`
 *     are user-scoped, so another account's flow can be neither run nor read, and a
 *     foreign id is `unknown_graph` — the same answer as an id that does not exist;
 *   - it never approves anything. A gate stops the run at `awaiting_approval` and
 *     the run stays stopped until the owner approves it through the run route; the
 *     tool cannot resume, and must not say it did;
 *   - it cannot send, publish or charge: this file has no fetch, no provider import
 *     and no money path. The runner's own rules still hold — a web step inside a flow
 *     needs the flow's approval path, and Lockdown refuses a flow with egress steps
 *     before any model call is spent (`startRun` throws and the refusal is returned);
 *   - the detector is tight on purpose: a non-empty tool list is what turns streaming
 *     off for the turn (the SURFACE rule in `server.ts`), so only a message that asks
 *     to run or check a saved flow opens the surface. "Run the cash flow forecast" is
 *     a document, not a flow.
 */

import { listGraphs, loadGraph } from "./graphs";
import { readRun, startRun } from "./runner";

export const RUN_ORCHESTRATION_TOOL = {
  type: "function",
  function: {
    name: "run_orchestration",
    description:
      "Start one of the person's own saved orchestrations (a flow, workflow or pipeline they built on the Orchestrate page), or report on a run they already started. " +
      "Use action `run` with `graph` set to the flow's id or to the name the person says. It resolves only THEIR flows; an unknown or ambiguous name is refused rather than guessed. " +
      "The run stops at the flow's own approval step and stays stopped — never say you approved it or that it continues by itself. " +
      "Use action `status` with `run` (a run_… id) to say where a run got to. " +
      "Nothing is sent, published or charged by this tool; a run's web steps still need the flow's approval path.",
    parameters: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: ["run", "status"],
          description: "run a saved flow, or read the status of a run already started. Defaults to run.",
        },
        graph: {
          type: "string",
          description:
            "For run: the flow to start — its id (gr_…/graph_…) or its name as the person says it (\"weekly research flow\"). Required for run; do not invent a name.",
        },
        run: {
          type: "string",
          description: "For status: the run id (run_…) that was returned when the flow was started.",
        },
      },
      additionalProperties: false,
    },
  },
} as const;

// ── The ask detector ──────────────────────────────────────────────────────

/** A verb that starts something. */
const RUN_VERB = /\b(?:run|start|launch|kick\s+off|execute|fire\s+off|set\s+going)\b/i;
/** A saved orchestration, as a civilian names it. */
const FLOW_NOUN = /\b(?:orchestrations?|workflows?|pipelines?|flows?)\b/i;
/** "cash flow", "data flow", "traffic flow" are not saved flows. */
const NOT_A_FLOW = /\b(?:cash|data|traffic|air)[\s-]?flows?\b/gi;
/** "go with the flow" is an idiom, not a request. */
const GO_WITH_THE_FLOW = /\bgo\s+with\s+the\s+flow\b/i;
/** A question about a run that is already going. */
const STATUS_WORD =
  /\b(?:status|running|done|finish(?:ed|ing)?|complet(?:e|ed)|stuck|waiting|paused|stopped|failed|how\s+far|how'?s\s+it\s+going)\b/i;
/** A run id, which is itself an unambiguous "about a run". */
const RUN_ID = /\brun_[a-z0-9]{6,}\b/i;

/**
 * Does this message ASK BEEZILLA TO RUN, OR CHECK, A SAVED ORCHESTRATION?
 *
 * Narrow on purpose: a non-empty tool list is what turns streaming off for the
 * turn (`server.ts`), so only a message that is really about a saved flow may open
 * the surface.
 *   - run: a start verb AND a flow noun — "run my weekly research flow", "start the
 *     onboarding orchestration", "kick off the supplier pipeline";
 *   - status: a flow noun AND a status word — "is my research flow done?", "status
 *     of the onboarding workflow", or a bare run id ("how is run_ab12cd going?").
 * NOT: "run the cash flow forecast" (a document — the flow noun is the money kind),
 * "the deal is going with the flow", "run the numbers", "start a report" (no flow
 * noun at all), or any ordinary sentence that merely contains "run".
 */
export function asksToRunOrchestration(message: string): boolean {
  const m = String(message || "").trim();
  if (!m) return false;
  if (RUN_ID.test(m)) return true;
  if (GO_WITH_THE_FLOW.test(m)) return false;
  // Strip the money/data kinds before looking for a flow noun.
  const stripped = m.replace(NOT_A_FLOW, " ");
  if (!FLOW_NOUN.test(stripped)) return false;
  return RUN_VERB.test(stripped) || STATUS_WORD.test(stripped);
}

// ── The tool entry point ──────────────────────────────────────────────────

export type RunOrchestrationAction = "run" | "status";

export interface RunOrchestrationInput {
  action?: unknown;
  graph?: unknown;
  run?: unknown;
}

export interface RunStepView {
  key: string;
  title: string;
  status: string;
}

export type RunOrchestrationResult =
  | {
      ok: true;
      action: "run" | "status";
      graph: { id: string; title: string };
      runId: string;
      status: string;
      /** True when the run stopped at the flow's own approval step. */
      awaitingApproval: boolean;
      /** The step it is waiting on, when it is waiting. */
      waitingOn?: string;
      /** The route that resumes a stopped run — the OWNER's click, never this tool's. */
      approveUrl: string;
      steps: RunStepView[];
      note?: string;
    }
  | {
      ok: false;
      code: "bad_request" | "unknown_graph" | "ambiguous" | "not_found" | "cannot_run";
      error: string;
      candidates?: string[];
      available?: string[];
    };

function normalizeAction(raw: unknown): RunOrchestrationAction {
  const t = String(raw ?? "").trim().toLowerCase();
  if (!t) return "run";
  if (/^(status|state|check|progress|where)$/.test(t)) return "status";
  return "run";
}

/** One line per candidate: the title, and the id that disambiguates it. */
function label(g: { id: string; title: string }): string {
  return `${g.title} (${g.id})`;
}

type GraphRef = { id: string; title: string };

async function resolveGraph(userId: string, needleRaw: unknown): Promise<
  | { ok: true; graph: GraphRef }
  | { ok: false; code: "bad_request" | "unknown_graph" | "ambiguous"; error: string; candidates?: string[]; available?: string[] }
> {
  const needle = String(needleRaw ?? "").trim().slice(0, 200);
  const mine = await listGraphs(userId, 200);
  const available = mine.slice(0, 20).map(label);

  if (!needle) {
    return {
      ok: false,
      code: "bad_request",
      error: mine.length
        ? "Which flow? Name the one they mean — do not pick one for them."
        : "There are no saved orchestrations on this account yet. Say so plainly; do not invent one.",
      available,
    };
  }
  if (!mine.length) {
    return {
      ok: false,
      code: "unknown_graph",
      error: "There are no saved orchestrations on this account yet. Say so plainly; do not invent one.",
      available,
    };
  }

  // An exact id is a direct hit, and loadGraph proves it belongs to this account.
  const byId = await loadGraph(userId, needle);
  if (byId) return { ok: true, graph: { id: byId.id, title: byId.title } };

  const lower = needle.toLowerCase();
  const exact = mine.filter((g) => g.title.trim().toLowerCase() === lower);
  if (exact.length > 1) {
    return {
      ok: false,
      code: "ambiguous",
      error: "Two saved flows on this account share that name, so none was started. Ask which one they mean, and pass its id.",
      candidates: exact.map(label),
    };
  }
  if (exact.length === 1) return { ok: true, graph: { id: exact[0]!.id, title: exact[0]!.title } };

  // A spoken name is usually not the whole title ("the weekly research flow" for
  // "Weekly research"), so match in either direction — but only when it is unique.
  const partial = mine.filter((g) => {
    const t = g.title.trim().toLowerCase();
    return t.includes(lower) || lower.includes(t);
  });
  if (partial.length > 1) {
    return {
      ok: false,
      code: "ambiguous",
      error:
        "More than one saved flow on this account matches that, so none was started. Name the one they mean from these, and pass its id.",
      candidates: partial.map(label),
    };
  }
  if (partial.length === 1) return { ok: true, graph: { id: partial[0]!.id, title: partial[0]!.title } };

  return {
    ok: false,
    code: "unknown_graph",
    error: `No saved flow on this account matches "${needle}". Say what is on the account instead of starting anything.`,
    available,
  };
}

/** The run's steps, latest attempt per node, in the flow's own order. */
function stepsOf(run: NonNullable<Awaited<ReturnType<typeof readRun>>>): RunStepView[] {
  const latest = new Map<string, { status: string; attempt: number }>();
  for (const r of run.results) {
    const seen = latest.get(r.node_key);
    if (!seen || r.attempt >= seen.attempt) latest.set(r.node_key, { status: r.status, attempt: r.attempt });
  }
  return run.spec.order.slice(0, 40).map((key) => ({
    key,
    title: run.spec.nodes.find((n) => n.key === key)?.title || key,
    status: latest.get(key)?.status ?? "pending",
  }));
}

export async function runOrchestration(
  userId: string,
  input: RunOrchestrationInput,
  /** Injected only so a hermetic test can read the run back; production passes nothing. */
  deps: { readRun?: typeof readRun } = {},
): Promise<RunOrchestrationResult> {
  const action = normalizeAction(input.action);
  const read = deps.readRun ?? readRun;

  if (action === "status") {
    const runId = String(input.run ?? "").trim().slice(0, 64);
    if (!runId) {
      return { ok: false, code: "bad_request", error: "Which run? Give the run id that was returned when it was started." };
    }
    const run = await read(userId, runId);
    if (!run) {
      return { ok: false, code: "not_found", error: "No run with that id on this account. Say so plainly; do not describe one." };
    }
    const steps = stepsOf(run);
    const waiting = steps.find((s) => s.status === "awaiting_approval");
    return {
      ok: true,
      action,
      graph: { id: run.graph_id, title: run.spec.title },
      runId: run.id,
      status: run.status,
      awaitingApproval: run.status === "awaiting_approval",
      ...(waiting ? { waitingOn: waiting.title } : {}),
      approveUrl: `/api/buzzy/runs/${run.id}/approve`,
      steps,
      ...(run.error ? { note: run.error.slice(0, 300) } : {}),
    };
  }

  const resolved = await resolveGraph(userId, input.graph);
  if (!resolved.ok) return resolved;

  let runId: string;
  let status: string;
  try {
    const started = await startRun(userId, resolved.graph.id);
    runId = started.runId;
    status = started.status;
  } catch (e) {
    const msg = (e as Error)?.message || "The flow could not be started.";
    const code: "unknown_graph" | "cannot_run" = /No such graph/i.test(msg) ? "unknown_graph" : "cannot_run";
    return { ok: false, code, error: msg.slice(0, 300) };
  }

  const run = await read(userId, runId);
  const steps = run ? stepsOf(run) : [];
  const waiting = steps.find((s) => s.status === "awaiting_approval");
  return {
    ok: true,
    action,
    graph: resolved.graph,
    runId,
    status,
    awaitingApproval: status === "awaiting_approval",
    ...(waiting ? { waitingOn: waiting.title } : {}),
    approveUrl: `/api/buzzy/runs/${runId}/approve`,
    steps,
    ...(run?.error ? { note: run.error.slice(0, 300) } : {}),
  };
}
