import { useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  Activity,
  BarChart3,
  BookMarked,
  BookOpen,
  Bot,
  CircleHelp,
  Download,
  Inbox,
  LayoutDashboard,
  MessageSquareWarning,
  Palette,
  Plus,
  Radio,
  RotateCcw,
  Search,
  Shield,
} from "lucide-react";
import { Toaster, toast } from "sonner";
import { ActivityFeed } from "@/components/activity-feed";
import { AgentFirstOverview } from "@/components/agent-first-overview";
import { OverviewTopBar, openCommandPalette } from "@/components/overview-topbar";
import { AdminPortal } from "@/components/admin-portal";
import { AgentProfilePanel } from "@/components/agent-profile-panel";
import { AgentsPanel } from "@/components/agents-panel";
import { AnalyticsPanel } from "@/components/analytics-panel";
import { FeedbackPanel } from "@/components/feedback-panel";
import { JournalPanel } from "@/components/journal-panel";
import { UserProfilePanel } from "@/components/user-profile-panel";
import { BoardColumn } from "@/components/board-column";
import { CallsPanel } from "@/components/calls-panel";
import { CommandPalette } from "@/components/command-palette";
import { MissionPanel } from "@/components/mission-panel";
import { NewMissionDialog } from "@/components/new-mission-dialog";
import { ProtocolPanel } from "@/components/protocol-panel";
import { HelpPanel } from "@/components/help-panel";
import { FirstAgentWizard } from "@/components/first-agent-wizard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { filteredMissions, useBoard } from "@/lib/store";
import {
  applyTheme,
  initTheme,
  THEME_IDS,
  THEME_LABELS,
  type ThemeId,
} from "@/lib/theme";
import { COLUMNS, type MissionColumn } from "@/lib/types";
import { laneHint } from "@/lib/board-lane";
import { cn } from "@/lib/utils";
import {
  adjacentColumn,
  matchKeyboardAction,
} from "@/lib/keyboard-ops";
import { agentApi } from "@/lib/api-client";
import { UserButton } from "@/lib/auth/gates";
import { useOperatorMe } from "@/components/operator-gate";
import { ALL_BOARDS_ID, isAllBoardsScope } from "@/lib/board-scope";
import { countLiveAgentsOnBoards, scopeBoardIds } from "@/lib/live-counts";
import { adminPublicUrl } from "@/lib/surface";
import { listStaleMissions, DEFAULT_STALE_HEARTBEAT_MS } from "@/lib/stale-heartbeat";

type MainView =
  | "overview"
  | "board"
  | "live"
  | "calls"
  | "agents"
  | "protocol"
  | "journal"
  | "analytics"
  | "feedback";

const VIEWS: { id: MainView; label: string; icon: typeof Activity }[] = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "board", label: "Board", icon: LayoutDashboard },
  { id: "live", label: "Live", icon: Activity },
  { id: "calls", label: "Calls", icon: MessageSquareWarning },
  { id: "agents", label: "Agents", icon: Bot },
  { id: "protocol", label: "Protocol", icon: BookOpen },
  { id: "analytics", label: "Analytics", icon: BarChart3 },
  { id: "journal", label: "Journal", icon: BookMarked },
  // CR-6 triage. Admin-only: the list is hard-gated server-side too, and the tab
  // is hidden rather than shown-then-403'd.
  { id: "feedback", label: "Feedback", icon: Inbox },
];

export function AppShell({
  initialView = "board",
  initialProjectSlug,
}: {
  initialView?: MainView;
  initialProjectSlug?: string;
} = {}) {
  const navigate = useNavigate();
  const state = useBoard();
  const {
    agents,
    events,
    calls,
    projects,
    selectedProjectId,
    lastSingleProjectId,
    panel,
    selectedMissionId,
    selectedAgentId,
    mainView,
    search,
    filterAgentId,
    filterPriority,
    filterTag,
    compact,
    focusColumn,
    setSearch,
    setFilterAgent,
    setFilterPriority,
    setFilterTag,
    setCompact,
    setFocusColumn,
    setMainView,
    setSelectedProjectId,
    openPanel,
    selectMission,
    closePanel,
    moveMission,
    acceptAllReview,
    claimMission,
    simulateAgentTick,
    resetDemo,
    exportActive,
    setHydrated,
    createBoard,
    openMissionOnBoard,
    openUserProfile,
    _hydrated,
  } = state;
  const [opsFeedOpen, setOpsFeedOpen] = useState(false);

  const [mobileFeed, setMobileFeed] = useState(false);
  const [theme, setTheme] = useState<ThemeId>("dark");
  const [themeOpen, setThemeOpen] = useState(false);
  const [newBoardOpen, setNewBoardOpen] = useState(false);
  const [newBoardName, setNewBoardName] = useState("");
  const [newBoardBusy, setNewBoardBusy] = useState(false);
  const [newMissionColumn, setNewMissionColumn] = useState<MissionColumn>("inbox");
  const { me, role, can } = useOperatorMe();
  // The triage tab exists only for an admin; the API refuses everyone else.
  const viewTabs = VIEWS.filter((v) => v.id !== "feedback" || role === "admin");

  const openNewMission = (column: MissionColumn = "inbox") => {
    setNewMissionColumn(column);
    openPanel("new-mission");
  };

  const submitNewBoard = async () => {
    if (!newBoardName.trim() || newBoardBusy) return;
    setNewBoardBusy(true);
    const id = await createBoard({ name: newBoardName.trim() });
    setNewBoardBusy(false);
    if (id) {
      setNewBoardOpen(false);
      setNewBoardName("");
      const p = useBoard.getState().projects.find((x) => x.id === id);
      void navigate({
        to: "/",
        search: (prev) => ({
          ...prev,
          project: p?.slug && p.slug !== "default" ? p.slug : undefined,
        }),
      });
    }
  };

  const missions = useMemo(
    () => filteredMissions({ ...state }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state.missions, state.search, state.filterAgentId, state.filterPriority, state.filterTag],
  );
  const openCalls = calls.filter((c) => !c.resolvedAt).length;

  const sideOpen =
    panel === "mission" ||
    panel === "agents" ||
    panel === "agent" ||
    panel === "user" ||
    panel === "protocol" ||
    panel === "calls" ||
    panel === "help";

  useEffect(() => {
    setTheme(initTheme());
  }, []);

  useEffect(() => {
    if (initialView) setMainView(initialView);
  }, [initialView, setMainView]);

  // Opt-in preview flag: localStorage.setItem("ar.defaultOverview", "1") makes
  // Overview the landing view; default remains the kanban (Missions).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    if (!params.has("view") && window.location.pathname === "/" && localStorage.getItem("ar.defaultOverview") === "1") {
      setMainView("overview");
    }
  }, [setMainView]);

  useEffect(() => {
    if (!initialProjectSlug) return;
    if (initialProjectSlug === "all" || initialProjectSlug === "*") {
      if (selectedProjectId !== ALL_BOARDS_ID) {
        setSelectedProjectId(ALL_BOARDS_ID);
      }
      return;
    }
    if (!projects.length) return;
    const match = projects.find(
      (p) => p.slug === initialProjectSlug || p.id === initialProjectSlug,
    );
    if (match && match.id !== selectedProjectId) {
      setSelectedProjectId(match.id);
    }
    // Note: selectedProjectId is intentionally NOT a dependency. The URL is the
    // authority only on load / when the ?project= param itself changes; once the
    // operator switches boards via the top bar we update both store and URL, and
    // re-running this effect on every selection change would revert that switch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialProjectSlug, projects, setSelectedProjectId]);

  // Back/Forward to a URL with no ?project= must also sync the board to what a
  // fresh load of that URL selects (the default scope), not keep the board we
  // were just viewing. Skip the initial mount so stored hydration wins there.
  const prevProjectSlugRef = useRef<string | undefined>(initialProjectSlug);
  useEffect(() => {
    const prev = prevProjectSlugRef.current;
    prevProjectSlugRef.current = initialProjectSlug;
    if (initialProjectSlug || prev === initialProjectSlug) return;
    const list = useBoard.getState().projects;
    const fallback =
      list.find((p) => p.ownerUserId) ??
      list.find((p) => p.slug === "default" || p.id === "proj_default") ??
      list[0];
    if (fallback && useBoard.getState().selectedProjectId !== fallback.id) {
      setSelectedProjectId(fallback.id);
    }
  }, [initialProjectSlug, setSelectedProjectId]);

  useEffect(() => {
    void useBoard
      .getState()
      .refresh()
      .then(() => setHydrated())
      .catch(() => setHydrated());
    const id = window.setInterval(() => {
      void useBoard.getState().refresh().catch(() => undefined);
    }, 4000);
    return () => window.clearInterval(id);
  }, [setHydrated]);

  useEffect(() => {
    try {
      const d = localStorage.getItem("agent-relay-density");
      if (d === "compact") setCompact(true);
    } catch { /* ignore */ }
  }, [setCompact]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = matchKeyboardAction(e);
      if (!action) return;
      if (action === "escape") {
        closePanel();
        return;
      }
      e.preventDefault();
      if (action === "focus_search") {
        // The command palette is the only search now; `/` opens it.
        openCommandPalette();
        return;
      }
      if (action === "open_board") selectView("board");
      if (action === "open_live") selectView("live");
      if (action === "open_calls") selectView("calls");
      if (action === "compact_toggle") setCompact(!useBoard.getState().compact);
      if (action === "next_column" || action === "prev_column") {
        const cur = (useBoard.getState().focusColumn ?? "ready") as MissionColumn;
        const next = adjacentColumn(cur, action === "next_column" ? 1 : -1);
        setFocusColumn(next);
        toast.message(`Column · ${next.replace(/_/g, " ")}`);
      }
      if (action === "claim_selected") {
        const id = useBoard.getState().selectedMissionId;
        const agent = useBoard.getState().agents.find((a) => !a.currentMissionId && a.status !== "offline");
        if (id && agent) {
          claimMission(id, agent.id);
          toast.message(`Claim · ${agent.name}`);
        } else {
          toast.message("Select a mission and ensure an idle agent");
        }
      }
      if (action === "move_ready" || action === "move_running") {
        const id = useBoard.getState().selectedMissionId;
        if (id) {
          moveMission(id, action === "move_ready" ? "ready" : "running");
          toast.message(`Moved to ${action === "move_ready" ? "ready" : "running"}`);
        }
      }
      if (action === "advance_column" || action === "retreat_column") {
        const id = useBoard.getState().selectedMissionId;
        const m = useBoard.getState().missions.find((x) => x.id === id);
        if (id && m) {
          const next = adjacentColumn(
            m.column,
            action === "advance_column" ? 1 : -1,
          );
          if (next !== m.column) {
            moveMission(id, next);
            toast.message(`Moved · ${next.replace(/_/g, " ")}`);
          }
        } else {
          toast.message("Select a mission first (click a card)");
        }
      }
      if (action === "open_selected") {
        const id = useBoard.getState().selectedMissionId;
        if (id) openPanel("mission", id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [closePanel, claimMission, moveMission, openPanel, setCompact, setFocusColumn]);

  const byColumn = (col: MissionColumn) =>
    missions.filter((m) => m.column === col);

  // KANBAN-A1: Ready is a triage flag, not a lifecycle stage — render ready
  // missions inside the Inbox lane as badged cards. The API columns are
  // unchanged (inbox/ready still exist); this is presentation only.
  const VISUAL_COLUMNS = useMemo(
    () => COLUMNS.filter((c) => c.id !== "ready"),
    [],
  );
  const laneMissions = (id: MissionColumn) =>
    id === "inbox"
      ? [
          ...missions.filter((m) => m.column === "ready"),
          ...missions.filter((m) => m.column === "inbox"),
        ]
      : byColumn(id);
  // Same numbers the column headers show, for the board that is selected now.
  const running = laneMissions("running").length;
  const ready = missions.filter((m) => m.column === "ready").length;
  const inboxLane = laneMissions("inbox").length;
  const scopeIds = scopeBoardIds(
    projects,
    isAllBoardsScope(selectedProjectId) ? null : selectedProjectId,
  );
  const liveAgents = countLiveAgentsOnBoards(
    agents,
    scopeIds,
    new Set(missions.map((m) => m.id)),
  );

  // KANBAN-A2: empty lanes collapse to a rail. State persists per board.
  const collapseKey = `ar.collapse.${selectedProjectId ?? "all"}`;
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      const raw = localStorage.getItem(collapseKey);
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      const raw = localStorage.getItem(collapseKey);
      setCollapsed(raw ? (JSON.parse(raw) as Record<string, boolean>) : {});
    } catch {
      setCollapsed({});
    }
  }, [collapseKey]);
  const toggleCollapse = (id: MissionColumn) =>
    setCollapsed((prev) => {
      const next = { ...prev, [id]: !(prev[id] ?? laneMissions(id).length === 0) };
      try {
        localStorage.setItem(collapseKey, JSON.stringify(next));
      } catch {
        /* ignore quota */
      }
      return next;
    });
  const isCollapsed = (id: MissionColumn) => {
    const explicit = collapsed[id];
    if (explicit !== undefined) return explicit;
    // Auto-collapse empty lanes by default
    return laneMissions(id).length === 0;
  };

  const selectView = (v: MainView) => {
    setMainView(v);
    void navigate({
      to: "/",
      search: (prev) => ({ ...prev, view: v === "board" ? undefined : v }),
    });
  };

  // Top-bar board switcher: update the store AND the URL so the choice sticks
  // (refresh/back/forward land on the same board) and does not get reverted by
  // the ?project= effect above.
  const selectBoard = (id: string) => {
    setSelectedProjectId(id);
    if (isAllBoardsScope(id)) {
      void navigate({ to: "/", search: (prev) => ({ ...prev, project: "all" }) });
      return;
    }
    const p = projects.find((x) => x.id === id);
    void navigate({
      to: "/",
      search: (prev) => ({
        ...prev,
        // Keep ?project=default explicit: a board with legacy slug "default" must
        // not clear the param (which the Back/Forward fallback effect would treat
        // as "reset to default scope" and immediately undo this selection).
        project: p?.slug || (p?.id !== "proj_default" ? p?.id : "default"),
      }),
    });
  };

  const onOpenNewBoard = () => {
    setNewBoardName("");
    setNewBoardOpen(true);
  };

  // Audit CSV export — restored from the old header (it lives in the More menu now).
  const onExportAuditCsv = async () => {
    try {
      const body = await agentApi.exportHistory({
        projectId: isAllBoardsScope(selectedProjectId)
          ? undefined
          : (selectedProjectId ?? undefined),
        format: "csv",
      });
      const text = typeof body === "string" ? body : JSON.stringify(body);
      const blob = new Blob([text], { type: "text/csv" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `history-${Date.now()}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("History CSV exported");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "export failed");
    }
  };

  const onOpenStale = () => {
    selectView("board");
    setFilterPriority(null);
    const first = staleRunning[0];
    if (first) {
      openPanel("mission", first.id);
      toast.message(
        `${staleRunning.length} stale Running (>${Math.round(DEFAULT_STALE_HEARTBEAT_MS / 60_000)}m without heartbeat)`,
      );
    }
  };

  const onTheme = (id: ThemeId) => {
    setTheme(applyTheme(id));
    setThemeOpen(false);
    toast.message(`Theme · ${THEME_LABELS[id]}`);
    void agentApi.setPrefs({ theme: id }).catch(() => {
      /* unsigned / offline — local only */
    });
  };

  // Account theme wins over localStorage when signed in
  useEffect(() => {
    void agentApi
      .getPrefs()
      .then((res) => {
        if (res.theme && THEME_IDS.includes(res.theme as ThemeId)) {
          setTheme(applyTheme(res.theme as ThemeId));
        }
      })
      .catch(() => {
        /* ignore */
      });
  }, []);

  const selectedProject = projects.find((p) => p.id === selectedProjectId);
  // #225: the one place a brand-new board owner can create their first agent
  // and receive its key without an operator. Board owner or admin only — the
  // server's `requireManageKeysOnBoard` refuses everyone else, so the card is
  // hidden rather than shown-then-403'd.
  const firstAgentBoard =
    selectedProject &&
    !isAllBoardsScope(selectedProjectId) &&
    can("write_board") &&
    (role === "admin" || selectedProject.ownerUserId === me?.user?.id)
      ? selectedProject
      : null;
  const agentsOnFirstAgentBoard = firstAgentBoard
    ? agents.filter(
        (a) => !a.isDemo && (a.boardIds ?? []).includes(firstAgentBoard.id),
      ).length
    : 0;
  const staleRunning = useMemo(
    () => listStaleMissions(missions, Date.now()),
    // recompute when missions or tick changes via refresh
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [missions, events.length],
  );

  return (
    <div
      className={cn(
        "flex h-dvh flex-col overflow-hidden bg-bg text-fg",
        compact && "density-compact",
      )}
      data-density={compact ? "compact" : "comfortable"}
    >
      <Toaster
        theme={theme === "light" ? "light" : "dark"}
        position="bottom-right"
        toastOptions={{
          className:
            "!bg-bg-elevated !text-fg !border-border !shadow-[var(--shadow-panel)]",
        }}
      />
      <CommandPalette />
      <NewMissionDialog
        open={panel === "new-mission"}
        defaultColumn={newMissionColumn}
        onOpenChange={(o) => {
          if (o) openNewMission(newMissionColumn);
          else closePanel();
        }}
      />
      {newBoardOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setNewBoardOpen(false)}>
          <div
            className="w-full max-w-md space-y-3 rounded-[var(--radius-lg)] border border-border bg-bg-elevated p-4 shadow-[var(--shadow-panel)]"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-sm font-semibold text-fg">Create a separate board</h2>
            <p className="text-[11px] text-fg-muted">
              Most work stays on one board — only add another when you need isolation.
            </p>
            <Input
              autoFocus
              placeholder="Board name"
              value={newBoardName}
              onChange={(e) => setNewBoardName(e.target.value)}
              className="h-8 text-xs"
              onKeyDown={(e) => {
                if (e.key === "Escape") setNewBoardOpen(false);
                if (e.key === "Enter") {
                  e.preventDefault();
                  void submitNewBoard();
                }
              }}
            />
            <div className="flex gap-2">
              <Button
                size="sm"
                className="h-8 flex-1 text-[11px]"
                disabled={newBoardBusy || !newBoardName.trim()}
                onClick={() => void submitNewBoard()}
              >
                {newBoardBusy ? "…" : "Create board"}
              </Button>
              <Button size="sm" variant="ghost" className="h-8 text-[11px]" onClick={() => setNewBoardOpen(false)}>
                Cancel
              </Button>
            </div>
          </div>
        </div>
      )}

      <div className="afo-root afo-topbar-slot" data-theme={theme === "light" ? "light" : "dark"}>
        <OverviewTopBar
          activeView={mainView as "overview" | "board" | "agents" | "live" | "calls" | "analytics" | "journal" | "protocol" | "feedback"}
          onSelectView={(v) => selectView(v as MainView)}
          onSelectBoard={selectBoard}
          theme={theme === "light" ? "light" : "dark"}
          onToggleTheme={() => onTheme(theme === "light" ? "dark" : "light")}
          onNewMission={() => openNewMission("inbox")}
          canNewMission={can("write_board")}
          onOpenHelp={() => (panel === "help" ? closePanel() : openPanel("help"))}
          onNewBoard={onOpenNewBoard}
          canCreateBoard={can("write_board")}
          onExportAuditCsv={() => void onExportAuditCsv()}
          adminUrl={adminPublicUrl()}
          isAdmin={role === "admin"}
          hasFeedbackTab={role === "admin"}
          openCalls={openCalls}
          staleRunningCount={staleRunning.length}
          onOpenStale={onOpenStale}
          search={search}
          setSearch={setSearch}
          filterTag={filterTag}
          setFilterTag={setFilterTag}
          filterPriority={filterPriority}
          setFilterPriority={setFilterPriority}
          filterAgentId={filterAgentId}
          setFilterAgent={setFilterAgent}
          agents={agents}
          isBoardView={mainView === "board"}
        />
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {mainView === "overview" && (
            <AgentFirstOverview
              theme={theme === "light" ? "light" : "dark"}
              onToggleTheme={() => onTheme(theme === "light" ? "dark" : "light")}
              onSelectView={(v) => selectView(v)}
            />
          )}
          {mainView === "board" && firstAgentBoard ? (
            <FirstAgentWizard
              key={firstAgentBoard.id}
              projectId={firstAgentBoard.id}
              boardName={firstAgentBoard.name}
              connectedAgents={agentsOnFirstAgentBoard}
            />
          ) : null}
          {mainView === "board" && (
            <div className="flex min-h-0 flex-1">
              <main className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden scrollbar-thin">
                <div className="flex h-full gap-2 p-3 sm:gap-3 sm:p-4">
                  {VISUAL_COLUMNS.map((col) => (
                    <BoardColumn
                      key={col.id}
                      columnId={col.id}
                      missions={laneMissions(col.id)}
                      hint={laneHint(col.id, laneMissions(col.id))}
                      collapsed={isCollapsed(col.id)}
                      onToggleCollapse={() => toggleCollapse(col.id)}
                      agents={agents}
                      selectedId={selectedMissionId}
                      showBoardName={isAllBoardsScope(selectedProjectId)}
                      boardNameById={Object.fromEntries(
                        projects.map((pr) => [pr.id, pr.name]),
                      )}
                      onSelect={(id) => selectMission(id)}
                      onOpen={(id) => openPanel("mission", id)}
                      onDropMission={(id, column) => moveMission(id, column)}
                      onDragStart={() => {}}
                      onMoveMission={
                        can("write_board")
                          ? (id, column) => moveMission(id, column)
                          : undefined
                      }
                      onAcceptAllReview={
                        can("write_board") ? () => acceptAllReview() : undefined
                      }
                      onAddMission={
                        can("write_board")
                          ? (column) => {
                              if (isAllBoardsScope(selectedProjectId) && !lastSingleProjectId) {
                                toast.error("Select a board first (or pick one in the rail)");
                                return;
                              }
                              openNewMission(column);
                            }
                          : undefined
                      }
                    />
                  ))}
                </div>
              </main>
              <aside className={opsFeedOpen ? "hidden w-64 shrink-0 border-l border-border bg-bg-elevated/40 xl:block" : "hidden w-11 shrink-0 border-l border-border bg-bg-elevated/40 xl:flex xl:flex-col xl:items-center xl:pt-3"}>
                {opsFeedOpen ? (
                  <div className="relative flex h-full flex-col">
                    <button
                      type="button"
                      className="absolute right-2 top-3 z-10 rounded px-1.5 py-0.5 text-[11px] text-fg-subtle hover:bg-bg-subtle"
                      onClick={() => setOpsFeedOpen(false)}
                      aria-label="Collapse Ops feed"
                    >
                      Hide
                    </button>
                    <ActivityFeed events={events.filter((e) => e.kind !== "agent_registered")} />
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setOpsFeedOpen(true)}
                    title="Show Ops feed"
                    aria-label="Show Ops feed"
                    className="text-[11px] text-fg-muted hover:text-fg"
                    style={{ writingMode: "vertical-rl" }}
                  >
                    Ops feed ({events.filter((e) => e.kind !== "agent_registered").length})
                  </button>
                )}
              </aside>
            </div>
          )}

          {mainView === "live" && (
            <div className="min-h-0 flex-1">
              <AdminPortal
                projectId={
                  isAllBoardsScope(selectedProjectId) ? null : selectedProjectId
                }
                scope={isAllBoardsScope(selectedProjectId) ? "all" : "board"}
                onScopeChange={(s) => {
                  if (s === "all") {
                    setSelectedProjectId(ALL_BOARDS_ID);
                    void navigate({
                      to: "/",
                      search: (prev) => ({ ...prev, project: "all", view: "live" }),
                    });
                    return;
                  }
                  const id =
                    lastSingleProjectId ??
                    projects.find((p) => p.ownerUserId)?.id ??
                    projects[0]?.id ??
                    null;
                  if (!id) {
                    toast.error("No board available");
                    return;
                  }
                  setSelectedProjectId(id);
                  const p = projects.find((x) => x.id === id);
                  void navigate({
                    to: "/",
                    search: (prev) => ({
                      ...prev,
                      view: "live",
                      project:
                        p?.slug && p.slug !== "default" ? p.slug : undefined,
                    }),
                  });
                }}
                boards={projects.map((p) => ({
                  id: p.id,
                  name: p.name,
                  slug: p.slug,
                }))}
                embedded
                onOpenMission={(missionId, boardId) => {
                  openMissionOnBoard(missionId, boardId);
                  void navigate({
                    to: "/",
                    search: (prev) => {
                      const p = projects.find((x) => x.id === (boardId ?? selectedProjectId));
                      return {
                        ...prev,
                        view: "board",
                        project:
                          p?.slug && p.slug !== "default" ? p.slug : undefined,
                      };
                    },
                  });
                }}
              />
            </div>
          )}

          {mainView === "calls" && (
            <div className="min-h-0 flex-1 overflow-hidden">
              <CallsPanel />
            </div>
          )}
          {mainView === "agents" && (
            <div className="min-h-0 flex-1 overflow-hidden">
              <AgentsPanel />
            </div>
          )}
          {mainView === "protocol" && (
            <div className="min-h-0 flex-1 overflow-hidden">
              <ProtocolPanel />
            </div>
          )}
          {mainView === "analytics" && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <AnalyticsPanel />
            </div>
          )}
          {mainView === "journal" && (
            <div className="min-h-0 flex-1 overflow-hidden">
              <JournalPanel />
            </div>
          )}
          {mainView === "feedback" && (
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <FeedbackPanel />
            </div>
          )}
        </div>

        <aside
          className={cn(
            "fixed inset-y-0 right-0 z-40 w-full max-w-md border-l border-border bg-bg-elevated shadow-[var(--shadow-panel)] transition-transform duration-250 ease-[cubic-bezier(0.22,1,0.36,1)] sm:max-w-md",
            sideOpen ? "translate-x-0" : "translate-x-full",
          )}
        >
          {panel === "mission" && selectedMissionId && (
            <MissionPanel missionId={selectedMissionId} />
          )}
          {panel === "agent" && selectedAgentId && (
            <AgentProfilePanel agentId={selectedAgentId} />
          )}
          {panel === "user" && <UserProfilePanel />}
          {panel === "agents" && <AgentsPanel />}
          {panel === "protocol" && <ProtocolPanel />}
          {panel === "calls" && <CallsPanel />}
          {panel === "help" && <HelpPanel onClose={closePanel} />}
        </aside>

        {sideOpen && (
          <button
            type="button"
            className="fixed inset-0 z-30 bg-black/40 xl:bg-black/20"
            aria-label="Close panel"
            onClick={closePanel}
          />
        )}
      </div>

      {mainView === "board" && (
        <div className="border-t border-border xl:hidden">
          <button
            type="button"
            className="flex w-full items-center justify-between px-4 py-2.5 text-left text-xs text-fg-muted"
            onClick={() => setMobileFeed((v) => !v)}
          >
            <span>Ops feed</span>
            <span className="text-fg-subtle">{mobileFeed ? "Hide" : "Show"}</span>
          </button>
          {mobileFeed && (
            <div className="max-h-48 overflow-y-auto border-t border-border scrollbar-thin">
              <ActivityFeed events={events} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
