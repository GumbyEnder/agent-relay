import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, HelpCircle, Moon, Plus, Search, Sun } from "lucide-react";
import { useBoard } from "@/lib/store";
import { isActiveAgent, isNoiseAgent } from "@/lib/agent-overview-utils";
import { ALL_BOARDS_ID, isAllBoardsScope } from "@/lib/board-scope";
import { useCurrentUser } from "@/lib/auth/use-current-user";

export type AfoNavView = "overview" | "board" | "agents" | "live";

export function openCommandPalette() {
  window.dispatchEvent(new CustomEvent("ar:open-command-palette"));
}

export function OverviewTopBar({
  activeView,
  onSelectView,
  theme,
  onToggleTheme,
  onNewMission,
  onOpenHelp,
}: {
  activeView: AfoNavView | null;
  onSelectView: (v: AfoNavView) => void;
  theme: "dark" | "light";
  onToggleTheme: () => void;
  onNewMission: () => void;
  onOpenHelp: () => void;
}) {
  const { projects, selectedProjectId, setSelectedProjectId, agents, openUserProfile } = useBoard();
  const user = useCurrentUser();
  const [boardOpen, setBoardOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const boardRef = useRef<HTMLDivElement>(null);
  const accountRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (boardRef.current && !boardRef.current.contains(e.target as Node)) setBoardOpen(false);
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setBoardOpen(false);
        setMenuOpen(false);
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
        .filter((a) => isActiveAgent(a, now))
        .sort((a, b) => b.lastHeartbeat - a.lastHeartbeat)
        .slice(0, 5),
    [agents, now],
  );
  const inactiveCount = useMemo(
    () => agents.filter((a) => !isNoiseAgent(a) && !isActiveAgent(a, now)).length,
    [agents, now],
  );

  const switchBoard = (id: string) => {
    setSelectedProjectId(id);
    setBoardOpen(false);
  };

  const accountInitial = (
    (user?.displayName || "").trim() ||
    (user?.primaryEmail || "").trim() ||
    "?"
  ).slice(0, 1).toUpperCase();

  const navItems: { id: AfoNavView; label: string }[] = [
    { id: "overview", label: "Overview" },
    { id: "board", label: "Missions" },
    { id: "agents", label: "Agents" },
    { id: "live", label: "Activity" },
  ];

  return (
    <header className="topbar" data-testid="afo-topbar">
      <div className="brand">
        <svg className="logo" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="2" y="3" width="20" height="18" rx="5" style={{ fill: "var(--text)", stroke: "none" }} />
          <path d="M8 7v10M12 7v6M16 7v10" style={{ stroke: "var(--bg)", strokeWidth: 2 }} />
        </svg>
        Dev Boards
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
          <span className="ellipsis" style={{ maxWidth: 180 }}>{boardLabel}</span>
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
        {navItems.map((n) => (
          <button
            key={n.id}
            type="button"
            onClick={() => onSelectView(n.id)}
            className={activeView === n.id ? "active" : ""}
            aria-current={activeView === n.id ? "page" : undefined}
          >
            {n.label}
          </button>
        ))}
      </nav>
      <div className="spacer" />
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
      <div className="menu-wrap" ref={accountRef}>
        <button
          type="button"
          className={`avatar a-human account-avatar${menuOpen ? " active" : ""}`}
          title={user?.displayName || user?.primaryEmail || "Account menu"}
          aria-label="Open account menu"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          data-testid="afo-account-button"
          onClick={() => setMenuOpen((o) => !o)}
        >
          {accountInitial}
        </button>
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
            <button type="button" className="menu-item" onClick={() => { setMenuOpen(false); onNewMission(); }}>
              <Plus size={13} /> New mission
            </button>
            <button type="button" className="menu-item" onClick={() => { setMenuOpen(false); onOpenHelp(); }}>
              <HelpCircle size={13} /> Help &amp; shortcuts
            </button>
          </div>
        )}
      </div>
    </header>
  );
}
