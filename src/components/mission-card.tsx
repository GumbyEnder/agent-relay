import { useEffect, useState } from "react";
import { MoreHorizontal, Radio } from "lucide-react";
import { RelativeTime } from "@/components/relative-time";
import { visibleTags } from "@/lib/agent-overview-utils";
import type { Agent, Mission } from "@/lib/types";
import { PRIORITY_LABELS } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Slim kanban card (Missions view): single-click opens detail, no inline move arrows. */
export function MissionCard({
  mission,
  agent,
  selected,
  onSelect,
  onOpen,
  onAdvanceReady,
  onDragStart,
  boardName,
}: {
  mission: Mission;
  agent?: Agent;
  selected?: boolean;
  onSelect: () => void;
  onOpen: () => void;
  onDragStart?: (e: React.DragEvent) => void;
  onAdvanceReady?: () => void;
  onAdvanceNext?: () => void;
  boardName?: string | null;
}) {
  const [stale, setStale] = useState(false);

  useEffect(() => {
    const check = () => {
      setStale(
        mission.column === "running" &&
          !!mission.lastHeartbeat &&
          Date.now() - mission.lastHeartbeat > 5 * 60_000,
      );
    };
    check();
    const id = window.setInterval(check, 30_000);
    return () => window.clearInterval(id);
  }, [mission.column, mission.lastHeartbeat]);

  return (
    <article
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData("text/mission-id", mission.id);
        e.dataTransfer.effectAllowed = "move";
        onDragStart?.(e);
      }}
      tabIndex={0}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest("[data-card-action]")) return;
        onSelect();
        onOpen();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          onSelect();
          onOpen();
        }
      }}
      aria-label={`Open mission ${mission.title}`}
      className={cn(
        "group relative rounded-[var(--radius-sm)] bg-bg-elevated px-3 py-2.5 shadow-[var(--shadow-border)] transition-colors hover:bg-bg-subtle hover:shadow-[var(--shadow-border-hover)]",
        selected && "bg-bg-subtle ring-1 ring-border-strong",
        stale && "ring-1 ring-[var(--color-status-human)]",
      )}
    >
      <div className="flex items-center gap-2 text-[11px] text-fg-muted">
        <span className="inline-flex items-center gap-1.5" title={PRIORITY_LABELS[mission.priority]}>
          <span
            className="inline-block h-1.5 w-1.5 rounded-full"
            style={{
              background:
                mission.priority === "p0"
                  ? "var(--color-status-blocked)"
                  : mission.priority === "p1"
                    ? "var(--color-status-human)"
                    : "var(--color-fg-subtle)",
            }}
          />
          {mission.priority.toUpperCase()}
        </span>
        {visibleTags(mission.tags)[0] ? (
          <span className="truncate rounded border border-border px-1.5 py-0.5 text-[10px] text-fg-subtle">
            {visibleTags(mission.tags)[0]}
          </span>
        ) : null}
        {stale ? <span className="text-[10px] text-[var(--color-status-human)]">stale</span> : null}
        <div className="ml-auto flex items-center gap-1">
          {mission.column === "inbox" && onAdvanceReady ? (
            <button
              type="button"
              data-card-action
              className="rounded px-1.5 py-0.5 text-[10px] text-fg-muted hover:bg-bg-hover hover:text-fg"
              onClick={(e) => {
                e.stopPropagation();
                onAdvanceReady();
              }}
            >
              Ready
            </button>
          ) : null}
          <button
            type="button"
            data-card-action
            aria-label="Card actions"
            title="Status and ownership controls"
            className="rounded p-0.5 text-fg-subtle opacity-0 transition-opacity hover:bg-bg-hover hover:text-fg group-hover:opacity-100"
            onClick={(e) => {
              e.stopPropagation();
              onOpen();
            }}
          >
            <MoreHorizontal className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
      <h3 className="mt-1.5 text-[13px] font-medium leading-snug text-fg">{mission.title}</h3>
      {boardName ? <p className="mt-0.5 truncate text-[10px] text-fg-subtle">{boardName}</p> : null}
      <div className="mt-2 flex items-center justify-between gap-2 text-[11px] text-fg-subtle">
        <div className="flex min-w-0 items-center gap-1.5">
          {agent ? (
            <>
              <span className="grid h-4 w-4 shrink-0 place-items-center rounded bg-bg-hover text-[9px] font-semibold text-fg-muted">
                {agent.name.slice(0, 1).toUpperCase()}
              </span>
              <span className="truncate">{agent.name}</span>
            </>
          ) : (
            <span className="text-fg-subtle">
              {mission.column === "done" ? "Unassigned" : "Ready to claim"}
            </span>
          )}
        </div>
        <span className="inline-flex shrink-0 items-center gap-1 tabular">
          {mission.column === "running" ? <Radio className="h-3 w-3 text-status-running" /> : null}
          <RelativeTime ts={mission.lastHeartbeat ?? mission.updatedAt} />
        </span>
      </div>
    </article>
  );
}
