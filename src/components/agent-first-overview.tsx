import { useEffect, useMemo, useState } from "react";
import {
  Activity as ActivityIcon,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Circle,
  Clock,
  ExternalLink,
  Filter,
  GitBranch,
  GitPullRequest,
  Inbox as InboxIcon,
  Link2,
  MessageSquareWarning,
  Send,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useBoard } from "@/lib/store";
import { agentApi } from "@/lib/api-client";
import type { Agent, HumanCall, Mission, MissionColumn, Priority } from "@/lib/types";
import {
  blockReasonFor,
  buildOverviewTimeline,
  cleanFeedText,
  cleanQuestionText,
  extractCiStatus,
  extractPullRequest,
  formatCompact,
  isNoiseAgent,
  longAge,
  parseAcceptance,
  priorityRank,
  quickReplies,
  shortAge,
  totalCost,
  totalTokens,
  visibleTags,
} from "@/lib/agent-overview-utils";
import { heartbeatDotTone } from "@/lib/stale-heartbeat";
import { ALL_BOARDS_ID, isAllBoardsScope } from "@/lib/board-scope";
import { MarkdownText } from "./markdown-lite";
import type { AfoNavView } from "./overview-topbar";
import "./agent-first-overview.css";

const STATUS_LABEL: Record<MissionColumn, string> = {
  inbox: "Inbox",
  ready: "Ready",
  running: "Running",
  needs_human: "Needs human",
  review: "Review",
  done: "Done",
  blocked: "Blocked",
};

function PriorityDot({ priority }: { priority: Priority }) {
  const cls = priority === "p0" ? "priority p0" : priority === "p1" ? "priority p1" : "priority";
  return <i className={cls} title={priority.toUpperCase()} aria-label={`Priority ${priority.toUpperCase()}`} />;
}

function AgentAvatar({ agent, label, sm }: { agent?: Agent; label?: string; sm?: boolean }) {
  const name = agent?.name ?? label ?? "?";
  return <span className={`avatar${sm ? " sm" : ""}`}>{name.slice(0, 1).toUpperCase()}</span>;
}

function NeedsHumanReplyBox({
  call,
  agentName,
  busy,
  onQuickReply,
  onSendReply,
}: {
  call: HumanCall;
  agentName: string;
  busy: boolean;
  onQuickReply: (callId: string, label: string) => void;
  onSendReply: (callId: string, text: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState("");
  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    await onSendReply(call.id, text);
    setDraft("");
  };
  return (
    <div className="nh-reply" data-testid={`nh-reply-${call.id}`}>
      <div className="nh-question">{cleanQuestionText(call.question)}</div>
      <div className="att-actions nh-quick">
        {quickReplies(call.question).map((label) => (
          <button
            key={label}
            type="button"
            className="btn"
            disabled={busy}
            onClick={() => onQuickReply(call.id, label)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="nh-input-row">
        <input
          className="quick-input"
          style={{ marginBottom: 0, flex: 1 }}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={`Reply to ${agentName}…`}
          aria-label={`Reply to ${agentName}`}
          onKeyDown={(e) => {
            if (e.key === "Enter") void send();
          }}
        />
        <button type="button" className="btn primary" disabled={busy || !draft.trim()} onClick={() => void send()}>
          <Send />Reply
        </button>
      </div>
    </div>
  );
}

export function AgentFirstOverview({
  theme,
  onSelectView,
}: {
  theme: "dark" | "light";
  onToggleTheme?: () => void;
  onSelectView: (v: AfoNavView) => void;
}) {
  const {
    missions,
    agents,
    events,
    calls,
    projects,
    selectedProjectId,
    historyByMission,
    loadHistory,
    moveMission,
    replyToCall,
    refresh,
    openPanel,
  } = useBoard();

  const [now, setNow] = useState(() => Date.now());
  const [detailId, setDetailId] = useState<string | null>(null);
  const [filterOpen, setFilterOpen] = useState(false);
  const [qPrio, setQPrio] = useState<Priority | null>(null);
  const [qAgent, setQAgent] = useState<string | null>(null);
  const [qTag, setQTag] = useState("");
  const [readyLimit, setReadyLimit] = useState(10);
  const [inboxLimit, setInboxLimit] = useState(4);
  const [blockedLimit, setBlockedLimit] = useState(4);
  const [needsExpanded, setNeedsExpanded] = useState(false);
  const [doneOpen, setDoneOpen] = useState(false);
  const [doneLimit, setDoneLimit] = useState(20);
  const [busyIds, setBusyIds] = useState<Record<string, boolean>>({});
  const [requestFor, setRequestFor] = useState<string | null>(null);
  const [requestNote, setRequestNote] = useState("");
  const [commentDraft, setCommentDraft] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 10_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    if (detailId) void loadHistory(detailId);
  }, [detailId, loadHistory]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (filterOpen) setFilterOpen(false);
      else if (detailId) setDetailId(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [filterOpen, detailId]);

  const agentByRef = (ref: string | null | undefined): Agent | undefined =>
    ref ? agents.find((a) => a.id === ref || a.name === ref) : undefined;

  const matchesQueueFilters = (m: Mission) => {
    if (qPrio && m.priority !== qPrio) return false;
    if (qAgent) {
      const a = agentByRef(m.claimedBy ?? m.assigneeId);
      if ((m.claimedBy ?? m.assigneeId) !== qAgent && a?.id !== qAgent && a?.name !== qAgent) return false;
    }
    if (qTag.trim()) {
      const t = qTag.trim().toLowerCase();
      if (!m.tags.some((tag) => tag.toLowerCase().includes(t))) return false;
    }
    return true;
  };

  const scopedOpenCalls = useMemo(() => {
    return calls.filter((c) => {
      if (c.resolvedAt) return false;
      if (isAllBoardsScope(selectedProjectId) || selectedProjectId === ALL_BOARDS_ID) return true;
      const m = missions.find((x) => x.id === c.missionId);
      if (m) return m.projectId === selectedProjectId;
      return c.projectId === selectedProjectId || !c.projectId;
    });
  }, [calls, missions, selectedProjectId]);

  const reviewItems = useMemo(
    () => missions.filter((m) => m.column === "review").sort((a, b) => b.updatedAt - a.updatedAt),
    [missions],
  );
  const runningItems = useMemo(
    () =>
      missions
        .filter((m) => m.column === "running")
        .sort((a, b) => (b.lastHeartbeat ?? b.updatedAt) - (a.lastHeartbeat ?? a.updatedAt)),
    [missions],
  );
  const runningAgentRefs = useMemo(
    () => new Set(runningItems.map((m) => m.claimedBy).filter(Boolean)),
    [runningItems],
  );
  const inactiveAgents = useMemo(
    () => agents.filter((a) => !isNoiseAgent(a) && !runningAgentRefs.has(a.id) && !runningAgentRefs.has(a.name)),
    [agents, runningAgentRefs],
  );

  const queueBase = useMemo(() => missions.filter(matchesQueueFilters), [missions, qPrio, qAgent, qTag]);
  const groupRows = (col: MissionColumn) =>
    queueBase
      .filter((m) => m.column === col)
      .sort((a, b) => priorityRank(a.priority) - priorityRank(b.priority) || b.updatedAt - a.updatedAt);
  const readyRows = groupRows("ready");
  const inboxRows = groupRows("inbox");
  const blockedRows = groupRows("blocked");

  // Load block-transition history for visible Blocked rows so the reason comes
  // from the block note rather than falling back to mission Context.
  const blockedHistoryKey = blockedRows.slice(0, 12).map((m) => m.id).join(",");
  useEffect(() => {
    const ids = blockedHistoryKey ? blockedHistoryKey.split(",") : [];
    for (const id of ids) {
      if (!useBoard.getState().historyByMission[id]) void loadHistory(id);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blockedHistoryKey, loadHistory]);
  const doneRowsAll = useMemo(
    () => missions.filter((m) => m.column === "done").sort((a, b) => b.updatedAt - a.updatedAt),
    [missions],
  );
  const weekMs = 7 * 24 * 3600 * 1000;
  const doneThisWeek = doneRowsAll.filter((m) => now - m.updatedAt < weekMs).length;
  const doneToday = doneRowsAll.filter((m) => now - m.updatedAt < 24 * 3600 * 1000).length;
  const doneBuckets = Array.from({ length: 7 }, (_, i) => {
    const start = now - (6 - i) * 24 * 3600 * 1000 - 12 * 3600 * 1000;
    return doneRowsAll.filter((m) => m.updatedAt >= start && m.updatedAt < start + 24 * 3600 * 1000).length;
  });
  const maxBucket = Math.max(1, ...doneBuckets);
  const sparkPoints = doneBuckets.map((v, i) => {
    const x = 1 + (110 * i) / 6;
    const y = 21 - (18 * v) / maxBucket;
    return `${x.toFixed(1)} ${y.toFixed(1)}`;
  });
  const sparkLine = `M${sparkPoints.join(" L")}`;
  const sparkArea = `${sparkLine} L111 24 L1 24Z`;

  const tokensWeek = useMemo(
    () => missions.filter((m) => now - m.updatedAt < weekMs).reduce((acc, m) => acc + totalTokens(m), 0),
    [missions, now],
  );
  const costWeek = useMemo(
    () => missions.filter((m) => now - m.updatedAt < weekMs).reduce((acc, m) => acc + totalCost(m), 0),
    [missions, now],
  );

  const needsCount = scopedOpenCalls.length + reviewItems.length;
  const detailMission = detailId ? missions.find((m) => m.id === detailId) ?? null : null;
  const activeFilterCount = (qPrio ? 1 : 0) + (qAgent ? 1 : 0) + (qTag.trim() ? 1 : 0);

  const setBusy = (id: string, v: boolean) => setBusyIds((s) => ({ ...s, [id]: v }));

  const onQuickReply = (callId: string, text: string) => {
    setBusy(callId, true);
    replyToCall(callId, text);
    window.setTimeout(() => {
      setBusy(callId, false);
      void refresh();
      if (detailId) void loadHistory(detailId);
      toast.success("Reply sent to agent");
    }, 500);
  };

  const onSendCallReply = async (callId: string, text: string) => {
    setBusy(callId, true);
    try {
      await agentApi.reply(callId, text);
      await refresh();
      if (detailId) await loadHistory(detailId);
      toast.success("Reply sent to agent");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Reply failed");
    } finally {
      setBusy(callId, false);
    }
  };

  const onApprove = (m: Mission) => {
    if (!window.confirm(`Approve "${m.title}" and move Review → Done?`)) return;
    moveMission(m.id, "done");
    toast.success(`Approved · ${m.title}`);
  };

  const onSendRequestChanges = async (m: Mission) => {
    const note = requestNote.trim() || "Changes requested from Review.";
    setBusy(m.id, true);
    try {
      await agentApi.comment(m.id, note, "operator");
      moveMission(m.id, "ready");
      setRequestFor(null);
      setRequestNote("");
      toast.success("Changes requested · returned to Ready");
      void refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not send review note");
    } finally {
      setBusy(m.id, false);
    }
  };

  const onSendComment = async () => {
    if (!detailMission || !commentDraft.trim() || commentBusy) return;
    setCommentBusy(true);
    try {
      await agentApi.comment(detailMission.id, commentDraft.trim(), "operator");
      setCommentDraft("");
      await refresh();
      await loadHistory(detailMission.id);
      toast.success("Comment posted");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Comment failed");
    } finally {
      setCommentBusy(false);
    }
  };

  const openDetail = (id: string) => {
    setDetailId(id);
  };

  const renderQueueRow = (m: Mission, showTag: boolean) => {
    const owner = agentByRef(m.claimedBy ?? m.assigneeId);
    const reason = m.column === "blocked" ? blockReasonFor(m, historyByMission[m.id]) : null;
    const firstTag = visibleTags(m.tags)[0];
    return (
      <div
        key={m.id}
        className={`qrow ${reason ? "has-reason" : ""} ${detailId === m.id ? "active-row" : ""}`}
        role="button"
        tabIndex={0}
        onClick={() => openDetail(m.id)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            openDetail(m.id);
          }
        }}
        data-mission-id={m.id}
      >
        <PriorityDot priority={m.priority} />
        <div className={`ptitle${reason ? " has-reason" : ""}`} title={reason ? `${m.title} — ${reason}` : m.title}>
          <span className="name">{m.title}</span>
          {reason ? <span className="reason">{reason}</span> : null}
        </div>
        {showTag && firstTag ? <span className="tag">{firstTag}</span> : showTag ? <span /> : null}
        <div className="owner" title={owner?.name ?? ""}>
          {owner ? (
            <>
              <AgentAvatar agent={owner} sm />
              <span className="owner-name">{owner.name}</span>
            </>
          ) : null}
        </div>
        <span className="age">{shortAge(m.updatedAt, now)}</span>
      </div>
    );
  };

  const renderGroup = (
    name: string,
    count: number,
    kind: "ready" | "inbox" | "blocked",
    rows: Mission[],
    side: boolean,
    moreLabel?: string,
    onMore?: () => void,
  ) => (
    <>
      <div className="group">
        <span className="chev"><ChevronDown /></span>
        <span className={`status st-${kind}`}>
          {kind === "ready" ? <Circle /> : kind === "inbox" ? <InboxIcon /> : <ActivityIcon />}
        </span>
        <span>{name}</span>
        <span className="count">{count}</span>
        {moreLabel && onMore ? (
          <button type="button" className="text-btn more" onClick={(e) => { e.stopPropagation(); onMore(); }}>
            {moreLabel}
          </button>
        ) : null}
      </div>
      {rows.map((m) => renderQueueRow(m, !side))}
      {rows.length === 0 && <div className="empty-state">Nothing in {name.toLowerCase()}</div>}
    </>
  );

  const renderAttentionCall = (callId: string) => {
    const call = scopedOpenCalls.find((c) => c.id === callId)!;
    const m = missions.find((x) => x.id === call.missionId);
    const agent = agentByRef(call.agentId ?? m?.claimedBy);
    return (
      <article
        key={call.id}
        className="attention-card decision"
        data-testid={`attention-call-${call.id}`}
        onClick={() => openDetail(call.missionId)}
      >
        <div className="att-meta">
          <span className="att-type"><MessageSquareWarning size={14} />Decision</span>
          <span className="dot-sep">/</span>
          <span className="p-label"><PriorityDot priority={call.urgency ?? m?.priority ?? "p1"} />{(call.urgency ?? m?.priority ?? "p1").toUpperCase()}</span>
          <span className="att-author">
            <AgentAvatar agent={agent} label={agent?.name ?? "agent"} sm />
            <span className="author-name">{agent?.name ?? "agent"}</span>
            <span>·</span>
            <span>{shortAge(call.createdAt, now)} ago</span>
          </span>
        </div>
        <div className="att-title">{m?.title ?? "Agent question"}</div>
        <div className="att-body ellipsis" title={cleanQuestionText(call.question)} style={{ display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden", whiteSpace: "normal" }}>
          {cleanQuestionText(call.question)}
        </div>
        <div className="att-actions" onClick={(e) => e.stopPropagation()}>
          {quickReplies(call.question).map((label) => (
            <button
              key={label}
              type="button"
              className="btn"
              disabled={busyIds[call.id]}
              onClick={() => onQuickReply(call.id, label)}
            >
              {label}
            </button>
          ))}
          <button
            type="button"
            className="icon-btn optional"
            style={{ marginLeft: "auto" }}
            title="Open thread"
            aria-label="Open thread"
            onClick={() => openDetail(call.missionId)}
          >
            <Link2 size={14} />
          </button>
        </div>
      </article>
    );
  };

  const renderAttentionReview = (m: Mission) => {
    const agent = agentByRef(m.claimedBy);
    const pr = extractPullRequest(m);
    const ci = extractCiStatus(m);
    return (
      <article
        key={m.id}
        className="attention-card review"
        data-testid={`attention-review-${m.id}`}
        onClick={() => openDetail(m.id)}
      >
        <div className="att-meta">
          <span className="att-type"><CheckCircle2 size={14} />Review</span>
          <span className="dot-sep">/</span>
          <span className="p-label"><PriorityDot priority={m.priority} />{m.priority.toUpperCase()}</span>
          <span className="att-author">
            <AgentAvatar agent={agent} label="?" sm />
            <span className="author-name">{agent?.name ?? "agent"}</span>
            <span>·</span>
            <span>{shortAge(m.updatedAt, now)} ago</span>
          </span>
        </div>
        <div className="att-title">{m.title}</div>
        <div className="att-body" style={{ display: "-webkit-box", WebkitLineClamp: 1, WebkitBoxOrient: "vertical", overflow: "hidden" }}>
          {cleanFeedText(m.delivery || m.progressNote || m.objective)}
        </div>
        {requestFor === m.id ? (
          <div className="att-actions" style={{ display: "block", marginTop: 8 }} onClick={(e) => e.stopPropagation()}>
            <input
              className="quick-input"
              autoFocus
              value={requestNote}
              onChange={(e) => setRequestNote(e.target.value)}
              placeholder="What needs to change?"
              onKeyDown={(e) => {
                if (e.key === "Enter") void onSendRequestChanges(m);
                if (e.key === "Escape") setRequestFor(null);
              }}
            />
            <div style={{ display: "flex", gap: 6 }}>
              <button type="button" className="btn primary" disabled={busyIds[m.id]} onClick={() => void onSendRequestChanges(m)}>Send</button>
              <button type="button" className="btn" onClick={() => setRequestFor(null)}>Cancel</button>
            </div>
          </div>
        ) : (
          <div className="att-actions" onClick={(e) => e.stopPropagation()}>
            {pr ? (
              <span className="pr">
                <GitPullRequest />
                {pr.url ? <a href={pr.url} target="_blank" rel="noopener noreferrer" style={{ color: "inherit" }} onClick={(e) => e.stopPropagation()}>#{pr.number}</a> : `#${pr.number}`}
              </span>
            ) : null}
            {ci ? <span className={`ci ${ci.tone !== "pass" ? "pending" : ""}`}><CheckCircle2 />{ci.label}</span> : null}
            <div style={{ marginLeft: pr || ci ? "auto" : 0, display: "flex", gap: 6 }}>
              <button type="button" className="btn primary" onClick={() => onApprove(m)}>
                <Check />Approve
              </button>
              <button type="button" className="btn" onClick={() => { setRequestFor(m.id); setRequestNote(""); }}>
                Request changes
              </button>
            </div>
          </div>
        )}
      </article>
    );
  };

  const renderDetail = () => {
    if (!detailMission) return null;
    const m = detailMission;
    const agent = agentByRef(m.claimedBy ?? m.assigneeId);
    const pr = extractPullRequest(m);
    const ci = extractCiStatus(m);
    const acceptance = parseAcceptance(m.acceptance);
    const checkedCount = m.column === "done" ? acceptance.length : acceptance.filter((a) => a.checked).length;
    const tokens = totalTokens(m);
    const cost = totalCost(m);
    const tags = visibleTags(m.tags);
    const hbTone = heartbeatDotTone(m, now);
    const artifactItems = (m.artifacts ?? []).filter((a) => !/^ci:/i.test(a.trim()));
    const openCallsForMission = calls.filter((c) => c.missionId === m.id && !c.resolvedAt);
    const tl = buildOverviewTimeline({
      missionId: m.id,
      missionTitle: m.title,
      events,
      history: historyByMission[m.id] ?? [],
      resolveAgentName: (id) => agentByRef(id)?.name,
    });

    return (
      <aside className="detail" aria-label="Mission details" data-testid="afo-detail">
        <div className="detail-top">
          <span className="mono ellipsis">{m.id}</span>
          <span className="spacer" />
          <button
            type="button"
            className="icon-btn"
            title="Copy mission link"
            aria-label="Copy mission link"
            onClick={() => {
              const url = `${window.location.origin}/?view=overview&mission=${encodeURIComponent(m.id)}`;
              void navigator.clipboard?.writeText(url).then(() => toast.success("Mission link copied")).catch(() => undefined);
            }}
          >
            <Link2 size={14} />
          </button>
          <button type="button" className="icon-btn" aria-label="Close details" onClick={() => setDetailId(null)}>
            <X size={14} />
          </button>
        </div>
        <div className="detail-content">
          <div className="status-pill"><ActivityIcon size={13} />{STATUS_LABEL[m.column]}</div>
          <h3>{m.title}</h3>
          <div className="props">
            <div className="k">Priority</div>
            <div className="v">
              <PriorityDot priority={m.priority} />{m.priority.toUpperCase()}
              {tags[0] ? <span className="tag" style={{ marginLeft: 8 }}>{tags[0]}</span> : null}
            </div>
            <div className="k">Agent</div>
            <div className="v">{agent ? <AgentAvatar agent={agent} sm /> : null}{agent?.name ?? (m.claimedBy || "Unclaimed")}</div>
            <div className="k">Heartbeat</div>
            <div className="v">
              {m.lastHeartbeat ? <i className={`live-dot ${hbTone}`} /> : null}
              {longAge(m.lastHeartbeat, now)}
              {m.claimedAt ? <span style={{ color: "var(--muted)" }}>· running for {shortAge(m.claimedAt, now)}</span> : null}
            </div>
            <div className="k">Usage</div>
            <div className="v">
              {tokens ? `${formatCompact(tokens)} tokens` : "No usage yet"}
              {cost ? <><span style={{ color: "var(--muted)" }}>·</span>${cost.toFixed(2)}</> : null}
            </div>
          </div>

          <div className="detail-controls" style={{ display: "flex", gap: 4, marginTop: 10, flexWrap: "wrap" }}>
            <select
              aria-label="Move mission to column"
              className="chip-btn quiet"
              value={m.column}
              onChange={(e) => moveMission(m.id, e.target.value as MissionColumn)}
            >
              {(["inbox", "ready", "running", "needs_human", "review", "done", "blocked"] as MissionColumn[]).map((c) => (
                <option key={c} value={c}>{STATUS_LABEL[c]}</option>
              ))}
            </select>
            <button type="button" className="chip-btn quiet" onClick={() => openPanel("mission", m.id)}>
              Edit / full controls
            </button>
          </div>

          {(m.column === "needs_human" || openCallsForMission.length > 0) && openCallsForMission.length > 0 && (
            <section className="d-section needs-human-box" data-testid="needs-human-reply-section">
              <h4>Needs your reply</h4>
              {openCallsForMission.map((c) => (
                <NeedsHumanReplyBox
                  key={c.id}
                  call={c}
                  agentName={agentByRef(c.agentId ?? m.claimedBy)?.name ?? "agent"}
                  busy={Boolean(busyIds[c.id])}
                  onQuickReply={onQuickReply}
                  onSendReply={onSendCallReply}
                />
              ))}
            </section>
          )}

          <section className="d-section">
            <h4>Objective</h4>
            <MarkdownText text={m.objective || m.context || "No objective written."} />
          </section>

          {acceptance.length > 0 && (
            <section className="d-section">
              <h4>Acceptance criteria <span>{checkedCount} of {acceptance.length}</span></h4>
              <ul className="checklist">
                {acceptance.slice(0, 14).map((item, idx) => {
                  const checked = item.checked || m.column === "done";
                  return (
                    <li key={idx} className={checked ? "checked" : ""}>
                      <span className="check">{checked ? <Check /> : null}</span>
                      <div style={{ minWidth: 0 }}><MarkdownText text={item.text} /></div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          {(pr || m.column === "review") && (
            <section className="d-section">
              <h4>Pull request</h4>
              {pr ? (
                <div className="d-pr">
                  <div className="d-pr-title">
                    <GitPullRequest size={14} />
                    <span className="ellipsis">{pr.url ? <a href={pr.url} target="_blank" rel="noopener noreferrer" style={{ color: "inherit", textDecoration: "none" }}>#{pr.number} · Open pull request</a> : `#${pr.number}`}</span>
                    <span className="spacer" />
                    {pr.url ? <a href={pr.url} target="_blank" rel="noopener noreferrer" aria-label="Open PR"><ExternalLink size={13} /></a> : null}
                  </div>
                  <div className="d-pr-sub">
                    {ci ? <span className={`ci ${ci.tone !== "pass" ? "pending" : ""}`}>{ci.label}</span> : <span style={{ color: "var(--muted)", fontSize: 12 }}>CI status not reported on card</span>}
                  </div>
                </div>
              ) : (
                <div style={{ color: "var(--muted)", fontSize: 12 }}>No pull request linked on this mission.</div>
              )}
            </section>
          )}

          {artifactItems.length > 0 && (
            <section className="d-section" data-testid="afo-artifacts">
              <h4>Artifacts</h4>
              <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                {artifactItems.slice(0, 6).map((a, i) => (
                  <div key={i} className="ellipsis" style={{ fontSize: 12 }}>
                    {/^https?:\/\//.test(a) ? (
                      <a href={a} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)" }}>{a}</a>
                    ) : (
                      <span style={{ color: "var(--text-2)" }}>{cleanFeedText(a)}</span>
                    )}
                  </div>
                ))}
              </div>
            </section>
          )}

          <section className="d-section">
            <h4>Activity</h4>
            <ul className="timeline">
              {tl.slice(0, 24).map((item) => (
                <li key={item.id}>
                  <span className="tl-icon">
                    {item.comment || item.body ? <AgentAvatar label={item.agentName} sm /> : <span className="live-dot muted" />}
                  </span>
                  <div className="tl-text">
                    <span className="tl-time">{shortAge(item.at, now)}</span>
                    <b>{item.agentName}</b> {item.text}
                    {item.body ? (
                      <div className="comment"><MarkdownText text={item.body} /></div>
                    ) : null}
                  </div>
                </li>
              ))}
              {tl.length === 0 && <li style={{ display: "block", color: "var(--muted)" }}>No activity recorded yet.</li>}
            </ul>
          </section>
        </div>
        <div className="composer">
          <div className="composer-inner">
            <textarea
              value={commentDraft}
              onChange={(e) => setCommentDraft(e.target.value)}
              placeholder={`Comment to ${agent?.name ?? "agent thread"}…`}
              aria-label="Comment"
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void onSendComment();
              }}
            />
            <div className="composer-bottom">
              <span>The agent will see your message</span>
              <button type="button" className="send" aria-label="Send comment" disabled={commentBusy || !commentDraft.trim()} onClick={() => void onSendComment()}>
                <Send size={13} />
              </button>
            </div>
          </div>
        </div>
      </aside>
    );
  };

  return (
    <div className={`afo-root afo-embedded${detailMission ? " show-detail" : ""}`} data-theme={theme} data-testid="agent-first-overview">
      <div className="workspace">
        <main>
          <div className="page-head">
            <div className="head-title">
              <h1>Overview</h1>
              <p>Agents manage the board. You make the decisions.</p>
            </div>
            <div className="head-stats">
              {tokensWeek > 0 && <span className="hide-detail"><strong>{formatCompact(tokensWeek)}</strong> tokens this week</span>}
              {costWeek > 0 && <span className="hide-detail"><strong>${costWeek.toFixed(2)}</strong> spent this week</span>}
              <span className="live"><i className="live-dot" />Live</span>
            </div>
          </div>

          <section className="needs" aria-labelledby="afo-needs-title">
            <div className="section-head">
              <h2 id="afo-needs-title">Needs you</h2>
              <span className={`count${needsCount ? " attention" : ""}`}>{needsCount}</span>
              {needsCount > 3 && (
                <button
                  type="button"
                  className="text-btn more-needs"
                  data-testid="needs-more-button"
                  onClick={() => setNeedsExpanded((o) => !o)}
                >
                  {needsExpanded ? "Show fewer" : `+${needsCount - 3} more`}
                </button>
              )}
              <span className="section-note hide-detail">
                {scopedOpenCalls.length} decision{scopedOpenCalls.length === 1 ? "" : "s"} · {reviewItems.length} review{reviewItems.length === 1 ? "" : "s"}
              </span>
            </div>
            {needsCount === 0 ? (
              <div className="panel empty-state">Nothing needs a decision right now. Agents are handling the queue.</div>
            ) : (
              <div className={`attention-grid${needsExpanded ? " expanded" : ""}`}>
                {(needsExpanded ? scopedOpenCalls : scopedOpenCalls.slice(0, 3)).map((c) => renderAttentionCall(c.id))}
                {(needsExpanded ? reviewItems : reviewItems.slice(0, Math.max(0, 3 - Math.min(3, scopedOpenCalls.length)))).map(renderAttentionReview)}
              </div>
            )}
          </section>

          <div className="lower">
            <section className="running" aria-labelledby="afo-running-title">
              <div className="section-head">
                <h2 id="afo-running-title">Now running</h2>
                <span className="count">{runningItems.length}</span>
                <span className="section-note">{inactiveAgents.length} inactive agents</span>
                <button type="button" className="text-btn agents-link" style={{ marginLeft: 6 }} onClick={() => onSelectView("agents")}>
                  View all agents <ChevronRight />
                </button>
              </div>
              <div className="panel running-panel">
                <div className="run-head">
                  <span>Agent</span><span>Mission</span><span>Latest progress</span>
                  <span className="h-beat">Heartbeat</span><span className="hide-run-detail">Elapsed</span>
                  <span className="h-pr">Pull request</span><span className="hide-run-detail">Usage</span>
                  <span className="h-cost right">Cost</span>
                </div>
                {runningItems.map((m) => {
                  const agent = agentByRef(m.claimedBy);
                  const pr = extractPullRequest(m);
                  const ci = extractCiStatus(m);
                  const tokens = totalTokens(m);
                  const cost = totalCost(m);
                  const hbTone = heartbeatDotTone(m, now);
                  return (
                    <article
                      key={m.id}
                      className={`run${detailId === m.id ? " selected-run" : ""}`}
                      tabIndex={0}
                      onClick={() => openDetail(m.id)}
                      onKeyDown={(e) => { if (e.key === "Enter") openDetail(m.id); }}
                      data-mission-id={m.id}
                    >
                      <div className="run-top">
                        <AgentAvatar agent={agent} label={m.claimedBy ?? "?"} />
                        <span className="run-agent ellipsis">{agent?.name ?? m.claimedBy ?? "unclaimed"}</span>
                      </div>
                      <div className={`heartbeat hb-${hbTone}`}><i className={`live-dot ${hbTone}`} />{m.lastHeartbeat ? `${shortAge(m.lastHeartbeat, now)} ago` : "no heartbeat"}</div>
                      <div className="run-main"><div className="run-title">{m.title}</div></div>
                      <div className="run-progress"><ActivityIcon /><span className="ellipsis">{cleanFeedText(m.progressNote || m.objective).slice(0, 120)}</span></div>
                      <div className="run-meta">
                        <span className="elapsed"><Clock size={12} />{m.claimedAt ? shortAge(m.claimedAt, now) : "—"}</span>
                        <span className="run-pr">
                          {pr ? (
                            <span className="pr">
                              <GitBranch size={13} />
                              {pr.url ? <a href={pr.url} target="_blank" rel="noopener noreferrer" style={{ color: "inherit", textDecoration: "none" }} onClick={(e) => e.stopPropagation()}>#{pr.number}</a> : `#${pr.number}`}
                            </span>
                          ) : (
                            <span className="pr"><GitBranch size={13} />No PR yet</span>
                          )}
                          {ci ? <span className={`ci ${ci.tone !== "pass" ? "pending" : ""}`}>{ci.label}</span> : null}
                        </span>
                        <span className="tokens">{tokens ? `${formatCompact(tokens)} tokens` : "—"}</span>
                        <span className="cost">{cost ? `$${cost.toFixed(2)}` : "—"}</span>
                      </div>
                    </article>
                  );
                })}
                {runningItems.length === 0 && <div className="empty-state">No missions running right now.</div>}
              </div>
            </section>

            <section className="queue" aria-labelledby="afo-queue-title">
              <div className="section-head">
                <h2 id="afo-queue-title">Queue</h2>
                <span className="count">{readyRows.length + inboxRows.length + blockedRows.length}</span>
                <div className="priority-legend">
                  <span><i className="priority p1" />High priority</span>
                  <span><i className="priority" />Normal</span>
                </div>
                <div className="menu-wrap">
                  <button type="button" className="filter" onClick={() => setFilterOpen((o) => !o)} aria-expanded={filterOpen}>
                    <Filter />Filter{activeFilterCount ? ` (${activeFilterCount})` : ""}
                  </button>
                  {filterOpen && (
                    <div className="menu-pop filter-pop" role="dialog" aria-label="Queue filters">
                      <div className="menu-label">Priority</div>
                      <div className="filter-row">
                        {(["p0", "p1", "p2", "p3"] as Priority[]).map((p) => (
                          <button key={p} type="button" className={`chip-btn${qPrio === p ? " on" : ""}`} onClick={() => setQPrio(qPrio === p ? null : p)}>{p.toUpperCase()}</button>
                        ))}
                      </div>
                      <div className="menu-label" style={{ marginTop: 8 }}>Agent</div>
                      <div className="filter-row">
                        <select className="chip-btn" value={qAgent ?? ""} onChange={(e) => setQAgent(e.target.value || null)} aria-label="Filter by agent">
                          <option value="">Any agent</option>
                          {agents.filter((a) => !isNoiseAgent(a)).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                        </select>
                      </div>
                      <div className="menu-label" style={{ marginTop: 8 }}>Tag</div>
                      <div className="filter-row">
                        <input className="quick-input" style={{ marginBottom: 0 }} value={qTag} onChange={(e) => setQTag(e.target.value)} placeholder="Filter by tag" />
                      </div>
                      {activeFilterCount > 0 && (
                        <div style={{ marginTop: 10 }}>
                          <button type="button" className="text-btn" onClick={() => { setQPrio(null); setQAgent(null); setQTag(""); }}>Clear filters</button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
              {activeFilterCount > 0 && (
                <div style={{ display: "flex", gap: 6, marginBottom: 8, flexWrap: "wrap" }}>
                  {qPrio && <span className="chip">{qPrio.toUpperCase()}<button type="button" onClick={() => setQPrio(null)} aria-label="Clear priority"><X size={10} /></button></span>}
                  {qAgent && <span className="chip">{agentByRef(qAgent)?.name ?? qAgent}<button type="button" onClick={() => setQAgent(null)} aria-label="Clear agent"><X size={10} /></button></span>}
                  {qTag.trim() && <span className="chip">#{qTag.trim()}<button type="button" onClick={() => setQTag("")} aria-label="Clear tag"><X size={10} /></button></span>}
                </div>
              )}
              <div className="queue-split">
                <div className="panel queue-panel" id="queue-panel">
                  {renderGroup(
                    "Ready",
                    readyRows.length,
                    "ready",
                    readyRows.slice(0, readyLimit),
                    false,
                    readyRows.length > readyLimit ? `View all ${readyRows.length}` : undefined,
                    () => setReadyLimit(readyRows.length),
                  )}
                </div>
                <div className="panel queue-panel" id="queue-side">
                  <div className="qside-scroll">
                    {renderGroup(
                      "Inbox",
                      inboxRows.length,
                      "inbox",
                      inboxRows.slice(0, inboxLimit),
                      true,
                      inboxRows.length > inboxLimit ? `+${inboxRows.length - inboxLimit} more` : undefined,
                      () => setInboxLimit(inboxRows.length),
                    )}
                    {renderGroup(
                      "Blocked",
                      blockedRows.length,
                      "blocked",
                      blockedRows.slice(0, blockedLimit),
                      true,
                      blockedRows.length > blockedLimit ? `+${blockedRows.length - blockedLimit} more` : undefined,
                      () => setBlockedLimit(blockedRows.length),
                    )}
                  </div>
                  {doneOpen && (
                    <div className="done-list">
                      {doneRowsAll.slice(0, doneLimit).map((m) => renderQueueRow(m, false))}
                      {doneRowsAll.length > doneLimit && (
                        <div style={{ padding: 8, textAlign: "center" }}>
                          <button type="button" className="text-btn" onClick={() => setDoneLimit(doneLimit + 20)}>Load more ({doneRowsAll.length - doneLimit} remaining)</button>
                        </div>
                      )}
                    </div>
                  )}
                  <div className="done" role="button" tabIndex={0} aria-expanded={doneOpen} onClick={() => setDoneOpen((o) => !o)}>
                    <span className="chev">{doneOpen ? <ChevronDown /> : <ChevronRight />}</span>
                    <span className="st-done" style={{ display: "flex" }}><CheckCircle2 size={14} /></span>
                    <strong>{doneThisWeek} done this week</strong>
                    <svg className="spark" viewBox="0 0 112 24" preserveAspectRatio="none" aria-label="Completed missions over the last seven days">
                      <path className="area" d={sparkArea} />
                      <path d={sparkLine} />
                    </svg>
                    <span className="done-note">+{doneToday} today</span>
                  </div>
                </div>
              </div>
            </section>
          </div>
        </main>
        {renderDetail()}
      </div>
    </div>
  );
}
