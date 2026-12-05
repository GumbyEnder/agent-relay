/**
 * Live-view counters and the board column headers count the same rows.
 *
 * The board draws Ready cards inside the Inbox lane (KANBAN-A1). A counter that
 * only looks up `byColumn.inbox` therefore shows 0 while the Inbox column shows
 * those cards. Agents belong to a board through membership, an active key
 * (`boardIds`), or the mission they currently hold — not through the caller's
 * whole allow-list.
 */
import type { MissionColumn } from "./types";

/** Columns the board actually renders. Ready is a flag inside Inbox. */
export const BOARD_LANES: readonly MissionColumn[] = [
  "inbox",
  "running",
  "needs_human",
  "review",
  "done",
  "blocked",
];

export function countByColumn(
  missions: readonly { column: string; projectId?: string | null }[],
  projectIds?: readonly string[] | null,
): Record<string, number> {
  const allow = projectIds && projectIds.length ? new Set(projectIds) : null;
  const by: Record<string, number> = {};
  for (const m of missions) {
    if (allow && !allow.has(String(m.projectId ?? ""))) continue;
    const key = m.column || "inbox";
    by[key] = (by[key] ?? 0) + 1;
  }
  return by;
}

/** Header number for one board lane. Inbox includes ready cards. */
export function laneCount(byColumn: Record<string, number>, column: string): number {
  if (column === "inbox") return (byColumn.inbox ?? 0) + (byColumn.ready ?? 0);
  return byColumn[column] ?? 0;
}

/** Lane header counts, plus `ready` for the claimable subset inside Inbox. */
export function laneCounts(byColumn: Record<string, number>): Record<string, number> {
  const lanes: Record<string, number> = {};
  for (const id of BOARD_LANES) lanes[id] = laneCount(byColumn, id);
  lanes.ready = byColumn.ready ?? 0;
  return lanes;
}

export interface LiveAgentRef {
  isDemo?: boolean;
  status?: string;
  boardIds?: readonly string[] | null;
  currentMissionId?: string | null;
}

/**
 * True when this agent is on the given boards: membership or key (`boardIds`),
 * or it currently holds a mission that is on those boards.
 * With no project ids, the caller has already limited the list.
 */
export function agentIsOnBoard(
  agent: LiveAgentRef,
  projectIds: ReadonlySet<string> | null,
  missionIds?: ReadonlySet<string> | null,
): boolean {
  if (agent.isDemo) return false;
  if (!projectIds || projectIds.size === 0) return true;
  if ((agent.boardIds ?? []).some((id) => projectIds.has(id))) return true;
  return Boolean(agent.currentMissionId && missionIds?.has(agent.currentMissionId));
}

/** Live agents on one board (or on the already-scoped list when projectIds is null). */
export function countLiveAgents(
  agents: readonly LiveAgentRef[],
  opts?: {
    projectIds?: readonly string[] | null;
    missionIds?: ReadonlySet<string> | null;
  },
): number {
  const ids =
    opts?.projectIds && opts.projectIds.length ? new Set(opts.projectIds) : null;
  let n = 0;
  for (const a of agents) {
    if (a.isDemo) continue;
    if (a.status === "offline") continue;
    if (agentIsOnBoard(a, ids, opts?.missionIds ?? null)) n += 1;
  }
  return n;
}
