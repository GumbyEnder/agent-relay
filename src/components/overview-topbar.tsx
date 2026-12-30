import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  Download,
  HelpCircle,
  Menu,
  Moon,
  MoreHorizontal,
  Plus,
  Radio,
  Search,
  Shield,
  SlidersHorizontal,
  Sun,
  X,
} from "lucide-react";
import { useBoard } from "@/lib/store";
import { isActiveAgent, isNoiseAgent } from "@/lib/agent-overview-utils";
import { ALL_BOARDS_ID, isAllBoardsScope } from "@/lib/board-scope";
import { useCurrentUser } from "@/lib/auth/use-current-user";
import type { Agent, Priority } from "@/lib/types";

export type AfoNavView =
  | "overview"
  | "board"
  | "agents"
  | "live"
  | "calls"
  | "analytics"
  | "journal"
  | "protocol"
  | "feedback";

export function openCommandPalette() {
  window.dispatchEvent(new CustomEvent("ar:open-command-palette"));
}

export function OverviewTopBar({
  activeView,
  onSelectView,
  onSelectBoard,
  theme,
  onToggleTheme,
  onNewMission,
  canNewMission = true,
  onOpenHelp,
  onNewBoard,
  canCreateBoard = true,
  onExportAuditCsv,
  adminUrl,
  isAdmin,
  hasFeedbackTab,
  openCalls,
  staleRunningCount,
  onOpenStale,
  search,
  setSearch,
  filterTag,
  setFilterTag,
  filterPriority,
  setFilterPriority,
  filterAgentId,
  setFilterAgent,
  agents,
  isBoardView,
}: {
  activeView: AfoNavView | null;
  onSelectView: (v: AfoNavView) => void;
  onSelectBoard: (id: string) => void;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onNewMission: () => void;
  canNewMission?: boolean;
  onOpenHelp: () => void;
  onNewBoard?: () => void;
  canCreateBoard?: boolean;
  onExportAuditCsv?: () => void;
  adminUrl?: string | null;
  isAdmin?: boolean;
  hasFeedbackTab?: boolean;
  openCalls?: number;
  staleRunningCount?: number;
  onOpenStale?: () => void;
  search?: string;
  setSearch?: (q: string) => void;
  filterTag?: string | null;
  setFilterTag?: (t: string | null) => void;
  filterPriority?: Priority | null;
  setFilterPriority?: (p: Priority | null) => void;
  filterAgentId?: string | null;
  setFilterAgent?: (id: string | null) => void;
  agents?: Agent[];
  isBoardView?: boolean;
}) {
  const { projects, selectedProjectId, openUserProfile } = useBoard();
  const user = useCurrentUser();
  const [boardOpen, setBoardOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false); // account menu
  const [moreOpen, setMoreOpen] = useState(false); // "More" board-tools menu
  const [navOpen, setNavOpen] = useState(false); // mobile nav menu
  const [filterOpen, setFilterOpen] = useState(false); // Missions filter popover
  const [now, setNow] = useState(() => Date.now());
  const boardRef = useRef<HTMLDivElement>(null);
  const accountRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const navRef = useRef<HTMLDivElement>(null);
  const filterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boardRef.current && !boardRef.current.contains(e.target as Node)) setBoardOpen(false);
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) setMenuOpen(false);
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
      if (navRef.current && !navRef.current.contains(e.target as Node)) setNavOpen(false);
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) setFilterOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBoardOpen(false);
        setMenuOpen(false);
        setMoreOpen(false);
        setNavOpen(false);
        setFilterOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, []);

  const activeProjects = useMemo(
    () => projects.filter((p) => !p.archivedAt),
    [projects],
  );
  const selectedProject = activeProjects.find((p) => p.id === selectedProjectId);
  const boardLabel = isAllBoardsScope(selectedProjectId)
    ? "All boards"
    : (selectedProject?.name ?? "Select board");

  const activeAgents = useMemo(
    () =>
      agents
        ?.filter((a) => isActiveAgent(a, now))
        .sort((a, b) => b.lastHeartbeat - a.lastHeartbeat)
        .slice(0, 5) ?? [],
    [agents, now],
  );
  const inactiveCount = useMemo(
    () =>
      (agents ?? []).filter((a) => !isNoiseAgent(a) && !isActiveAgent(a, now)).length,
    [agents, now],
  );

  const switchBoard = (id: string) => {
    onSelectBoard(id);
    setBoardOpen(false);
  };

  const closeMenus = () => {
    setBoardOpen(false);
    setMoreOpen(false);
    setNavOpen(false);
    setFilterOpen(false);
  };

  const accountInitial = (
    (user?.displayName || "").trim() ||
    (user?.primaryEmail || "").trim() ||
    "?"
  ).slice(0, 1).toUpperCase();

  const activeMissionFilters = isBoardView
    ? [
        ...(search?.trim() ? [{ key: "search", label: `“${search.trim()}”`, clear: () => setSearch?.("") }] : []),
        ...(filterTag ? [{ key: "tag", label: `#${filterTag}`, clear: () => setFilterTag?.(null) }] : []),
        ...(filterPriority ? [{ key: "prio", label: filterPriority.toUpperCase(), clear: () => setFilterPriority?.(null) }] : []),
        ...(filterAgentId ? [{ key: "agent", label: agents?.find((a) => a.id === filterAgentId)?.name ?? filterAgentId, clear: () => setFilterAgent?.(null) }] : []),
      ]
    : [];

  const navItems: { id: AfoNavView; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "board", label: "Missions" },
    { id: "agents", label: "Agents" },
    { id: "live", label: "Activity" },
  ];

  // View tabs folded into "More" (regained top-bar parity without a tall header):
  // Calls, Analytics, Journal, Protocol, and (admin-only) Feedback.
  const moreViewItems: { id: AfoNavView; label: string }[] = [
    { id: "calls", label: "Calls" },
    { id: "analytics", label: "Analytics" },
    { id: "journal", label: "Journal" },
    { id: "protocol", label: "Protocol" },
    ...(hasFeedbackTab ? [{ id: "feedback" as const, label: "Feedback" }] : []),
  ];

  const renderNav = (item: { id: AfoNavView; label: string }, close?: boolean) => (
    <button
      key={item.id}
      type="button"
      onClick={() => {
        if (close) closeMenus();
        onSelectView(item.id);
      }}
      className={activeView === item.id ? "active" : ""}
      aria-current={activeView === item.id ? "page" : undefined}
    >
      {item.label}
    </button>
  );

  return (
    <>
    <header className="topbar" data-testid="afo-topbar">
      <div className="brand">
        <svg className="logo" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="2" y="3" width="20" height="18" rx="5" style={{ fill: "var(--text)", stroke: "none" }} />
          <path d="M8 7v10M12 7v6M16 7v10" style={{ stroke: "var(--bg)", strokeWidth: 2 }} />
        </svg>
        <span className="brand-name">Dev Boards</span>
      </div>
      <span className="slash">/</span>
      <div className="menu-wrap" ref={boardRef}>
        <button
          type="button"
          className="board-switch"
          aria-expanded={boardOpen}
          aria-haspopup="menu"
          onClick={() => setBoardOpen((o) => !o)}
        >
          <span className="ellipsis board-label">{boardLabel}</span>
          <ChevronDown size={13} />
        </button>
        {boardOpen && (
          <div className="menu-pop" role="menu" aria-label="Board switcher">
            <div className="menu-label">Boards</div>
            <button
              type="button"
              role="menuitem"
              className={`menu-item ${isAllBoardsScope(selectedProjectId) ? "active" : ""}`}
              onClick={() => switchBoard(ALL_BOARDS_ID)}
            >
              <span style={{ flex: 1 }}>All boards</span>
              {isAllBoardsScope(selectedProjectId) && <Check size={13} />}
            </button>
            {activeProjects.map((p) => (
              <button
                key={p.id}
                type="button"
                role="menuitem"
                className={`menu-item ${selectedProjectId === p.id ? "active" : ""}`}
                onClick={() => switchBoard(p.id)}
              >
                <span className="ellipsis" style={{ flex: 1 }}>{p.name}</span>
                {selectedProjectId === p.id && <Check size={13} />}
              </button>
            ))}
            {activeProjects.length === 0 && (
              <div style={{ padding: "8px 10px", fontSize: 12, color: "var(--muted)" }}>No boards available</div>
            )}
          </div>
        )}
      </div>
      <span className="top-divider" />
      <nav className="nav" aria-label="Board views">
        {navItems.map((n) => renderNav(n))}
      </nav>
      {/* Mobile: nav tabs collapse into this compact menu so the bar never overflows. */}
      <span className="top-divider nav-toggle-divider" />
      <div className="menu-wrap nav-toggle" ref={navRef}>
        <button
          type="button"
          className="icon-btn nav-toggle-btn"
          aria-label="Open view menu"
          aria-haspopup="menu"
          aria-expanded={navOpen}
          onClick={() => setNavOpen((o) => !o)}
        >
          <Menu size={15} />
        </button>
        {navOpen && (
          <div className="menu-pop" role="menu" aria-label="Views">
            {navItems.map((n) => (
              <button
                key={n.id}
                type="button"
                role="menuitem"
                className={`menu-item ${activeView === n.id ? "active" : ""}`}
                onClick={() => {
                  closeMenus();
                  onSelectView(n.id);
                }}
              >
                {n.label}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="spacer" />
      {isBoardView && setSearch && setFilterTag && setFilterPriority && setFilterAgent && agents && (
        <div className="menu-wrap filter-wrap" ref={filterRef}>
          <button
            type="button"
            className={`icon-btn filter-btn${activeMissionFilters.length ? " has-filters" : ""}`}
            aria-label="Missions filters"
            aria-haspopup="menu"
            aria-expanded={filterOpen}
            title={activeMissionFilters.length ? `Active filters: ${activeMissionFilters.map((f) => f.label).join(", ")}` : "Missions search and filters"}
            onClick={() => setFilterOpen((o) => !o)}
          >
            <SlidersHorizontal size={15} />
            {activeMissionFilters.length > 0 && (
              <span className="filter-count" data-testid="missions-filter-count">{activeMissionFilters.length}</span>
            )}
          </button>
          {filterOpen && (
            <div className="menu-pop filter-pop" role="menu" aria-label="Missions filters">
              <div className="menu-label">Search</div>
              <input
                className="search-input"
                placeholder="Search missions…"
                aria-label="Search missions"
                value={search ?? ""}
                onChange={(e) => setSearch(e.target.value)}
              />
              <div className="menu-label">Tag</div>
              <input
                className="search-input"
                placeholder="Filter by tag"
                aria-label="Filter by tag"
                value={filterTag ?? ""}
                onChange={(e) => setFilterTag(e.target.value || null)}
              />
              <div className="menu-label">Priority</div>
              <div className="filter-row">
                {(["p0", "p1", "p2", "p3"] as const).map((p) => (
                  <button
                    key={p}
                    type="button"
                    className={`chip-btn ${filterPriority === p ? "on" : ""}`}
                    onClick={() => setFilterPriority(filterPriority === p ? null : p)}
                  >
                    {p.toUpperCase()}
                  </button>
                ))}
              </div>
              <div className="menu-label">Agent</div>
              <select
                className="search-input"
                aria-label="Filter by agent"
                value={filterAgentId ?? ""}
                onChange={(e) => setFilterAgent(e.target.value || null)}
              >
                <option value="">Any agent</option>
                {(agents ?? []).map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
              <div className="filter-row" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="chip-btn"
                  onClick={() => {
                    setSearch("");
                    setFilterTag(null);
                    setFilterPriority(null);
                    setFilterAgent(null);
                  }}
                >
                  Clear filters
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <button type="button" className="search" onClick={openCommandPalette} title="Search or run a command (⌘K)">
        <Search />
        <span>Search or run a command</span>
        <kbd>⌘ K</kbd>
      </button>
      <span className="top-divider" />
      <button
        type="button"
        className="presence"
        title={`${activeAgents.length} active · ${inactiveCount} inactive or stale hidden`}
        onClick={() => onSelectView("agents")}
      >
        <span className="stack">
          {activeAgents.slice(0, 4).map((a) => (
            <span key={a.id} className="avatar" title={a.name}>
              {a.name.slice(0, 1).toUpperCase()}
            </span>
          ))}
        </span>
        <span>
          <i className="online" />
          {activeAgents.length} active
        </span>
      </button>
      {typeof staleRunningCount === "number" && staleRunningCount > 0 && (
        <button
          type="button"
          className="stale-pill"
          data-testid="afo-stale-pill"
          title={`${staleRunningCount} stale running mission${staleRunningCount === 1 ? "" : "s"} past heartbeat SLA — click to inspect`}
          onClick={() => onOpenStale?.()}
        >
          <Radio size={12} />
          <span>{staleRunningCount}</span>
          <span className="stale-word">stale</span>
        </button>
      )}
      {/* "More" — board tools + secondary view tabs restored from the old shell. */}
      <div className="menu-wrap" ref={moreRef}>
        <button
          type="button"
          className={`icon-btn more-btn${moreOpen ? " active" : ""}`}
          aria-label="More menu"
          aria-haspopup="menu"
          aria-expanded={moreOpen}
          data-testid="afo-more-button"
          onClick={() => setMoreOpen((o) => !o)}
        >
          <MoreHorizontal size={16} />
        </button>
        {moreOpen && (
          <div className="menu-pop right more-pop" role="menu" aria-label="More" data-testid="afo-more-menu">
            {typeof staleRunningCount === "number" && staleRunningCount > 0 && (
              <button
                type="button"
                role="menuitem"
                className="menu-item stale-item"
                onClick={() => {
                  setMoreOpen(false);
                  onOpenStale?.();
                }}
                title="Running missions past heartbeat SLA"
              >
                <Radio size={13} />
                {staleRunningCount} stale running
              </button>
            )}
            {moreViewItems.map((v) => (
              <button
                key={v.id}
                type="button"
                role="menuitem"
                className={`menu-item ${activeView === v.id ? "active" : ""}`}
                data-testid={`more-nav-${v.id}`}
                onClick={() => {
                  setMoreOpen(false);
                  onSelectView(v.id);
                }}
              >
                {v.label}
                {v.id === "calls" && (openCalls ?? 0) > 0 && (
                  <span className="menu-badge">{openCalls}</span>
                )}
              </button>
            ))}
            {onNewBoard && canCreateBoard && (
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                data-testid="more-new-board"
                onClick={() => {
                  setMoreOpen(false);
                  onNewBoard();
                }}
              >
                <Plus size={13} /> New board
              </button>
            )}
            {onExportAuditCsv && (
              <button
                type="button"
                role="menuitem"
                className="menu-item"
                data-testid="more-audit-csv"
                onClick={() => {
                  setMoreOpen(false);
                  onExportAuditCsv();
                }}
              >
                <Download size={13} /> Audit CSV
              </button>
            )}
            {isAdmin && adminUrl && (
              <a
                href={adminUrl}
                target="_blank"
                rel="noreferrer"
                role="menuitem"
                className="menu-item"
                onClick={() => setMoreOpen(false)}
              >
                <Shield size={13} /> Admin
              </a>
            )}
          </div>
        )}
      </div>
      <div className="menu-wrap" ref={accountRef}>
        <div style={{ display: "flex", alignItems: "center", gap: 2 }}>
          <button
            type="button"
            className={`avatar a-human account-avatar${menuOpen ? " active" : ""}`}
            title="Open account"
            aria-label={`Open account${user?.displayName ? ` (${user.displayName})` : ""}`}
            data-testid="afo-account-button"
            onClick={() => { setMenuOpen(false); openUserProfile(); }}
          >
            {accountInitial}
          </button>
          <button
            type="button"
            className="chip-btn quiet account-menu-toggle"
            title="Account menu"
            aria-label="Open account options menu"
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            data-testid="afo-account-menu-button"
            onClick={() => setMenuOpen((o) => !o)}
          >
            <ChevronDown size={12} />
          </button>
        </div>
        {menuOpen && (
          <div className="menu-pop right account-pop" role="menu" aria-label="Account menu" data-testid="afo-account-menu">
            <div className="account-head">
              <div className="account-name ellipsis">{user?.displayName || user?.primaryEmail || "Account"}</div>
              {user?.displayName && user?.primaryEmail ? <div className="account-email ellipsis">{user.primaryEmail}</div> : null}
            </div>
            <button type="button" className="menu-item" onClick={() => { setMenuOpen(false); openUserProfile(); }}>
              Account profile
            </button>
            <button type="button" className="menu-item" onClick={() => { setMenuOpen(false); onToggleTheme(); }} data-testid="afo-account-theme">
              {theme === "dark" ? <Sun size={13} /> : <Moon size={13} />} Switch to {theme === "dark" ? "Light" : "Dark"}
            </button>
            {canNewMission && (
              <button type="button" className="menu-item" onClick={() => { setMenuOpen(false); onNewMission(); }} data-testid="afo-account-new-mission">
                <Plus size={13} /> New mission
              </button>
            )}
            <button type="button" className="menu-item" onClick={() => { setMenuOpen(false); onOpenHelp(); }}>
              <HelpCircle size={13} /> Help &amp; shortcuts
            </button>
          </div>
        )}
      </div>
    </header>
    {activeMissionFilters.length > 0 && (
      <div className="active-filters-bar" data-testid="missions-active-filters">
        <span>Active filters:</span>
        {activeMissionFilters.map((f) => (
          <span key={f.key} className="chip">
            {f.label}
            <button type="button" aria-label={`Clear filter ${f.label}`} onClick={f.clear}>
              <X size={10} />
            </button>
          </span>
        ))}
        <button
          type="button"
          className="text-btn clear-all"
          onClick={() => {
            setSearch?.("");
            setFilterTag?.(null);
            setFilterPriority?.(null);
            setFilterAgent?.(null);
          }}
        >
          Clear all
        </button>
      </div>
    )}
    </>
  );
}
