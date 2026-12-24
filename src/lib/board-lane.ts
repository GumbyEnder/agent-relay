import { COLUMNS, type Mission, type MissionColumn } from "./types";

/**
 * The hint under a column header, told truthfully.
 *
 * KANBAN-A1 renders `ready` cards inside the Inbox lane, because ready is a
 * triage flag rather than a lifecycle stage (`app-shell.tsx`, `laneMissions`).
 * The static hint "Untriaged missions" then contradicted the Ready chip drawn
 * on those same cards. Measured on a brand-new account's welcome board: all
 * three seeded missions are deliberately created in `ready` (see
 * `welcomeBoard.server.ts` — a person who connects an agent on their first
 * visit must have something claimable), so the first board anyone ever sees
 * showed a lane that said "untriaged" above three cards that were already
 * triaged and claimable.
 *
 * "Untriaged" is a claim about every card in the lane, so it may only be said
 * when none of them is ready. Otherwise the hint states the composition, which
 * is what the lane actually is.
 */
export function laneHint(columnId: MissionColumn, missions: readonly Mission[]): string {
  const base = COLUMNS.find((c) => c.id === columnId)?.hint ?? "";
  if (columnId !== "inbox") return base;

  let ready = 0;
  let untriaged = 0;
  for (const m of missions) {
    if (m.column === "ready") ready += 1;
    else if (m.column === "inbox") untriaged += 1;
  }

  // Nothing to correct: the lane holds only untriaged cards (or nothing).
  if (ready === 0) return base;

  const readyPart = ready === 1 ? "1 ready to claim" : `${ready} ready to claim`;
  if (untriaged === 0) return readyPart;
  return `${readyPart} · ${untriaged === 1 ? "1 untriaged" : `${untriaged} untriaged`}`;
}
