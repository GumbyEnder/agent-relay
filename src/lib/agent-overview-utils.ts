import type { Agent, Mission, MissionColumn, MissionEvent, MissionHistoryEntry, Priority } from "./types";

export const ACTIVE_HEARTBEAT_MS = 15 * 60_000;

export function formatCompact(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "0";
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 2).replace(/\.00$/, "")}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, "")}k`;
  return String(Math.round(n));
}

export function shortAge(ts: number | null | undefined, now: number): string {
  if (!ts) return "—";
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

export function longAge(ts: number | null | undefined, now: number): string {
  if (!ts) return "no heartbeat";
  const s = Math.max(0, Math.floor((now - ts) / 1000));
  if (s < 60) return `${s} second${s === 1 ? "" : "s"} ago`;
  return `${shortAge(ts, now)} ago`;
}

export function cleanFeedText(text: string): string {
  return (text ?? "")
    .replace(/\\n/g, " ")
    .replace(/\\r/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Tags safe to render as chips/labels — CI state already has its own badge. */
export function visibleTags(tags: readonly string[] | null | undefined): string[] {
  return (tags ?? []).filter((t) => Boolean(t && t.trim()) && !/^ci:/i.test(t.trim()));
}

function toRealLines(text: string): string[] {
  return (text ?? "")
    .replace(/\\r\\n/g, "\n")
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\n")
    .split(/\r?\n/);
}

function cleanOptionLabel(s: string): string {
  return s.replace(/\*\*/g, "").trim();
}

/** Explicit reply options written as bullet/numbered option lines in a question. */
export function extractExplicitOptions(question: string): string[] {
  const opts: string[] = [];
  for (const raw of toRealLines(question ?? "")) {
    const trimmed = raw.trim();
    const m = trimmed.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    if (!m) continue;
    const clean = cleanOptionLabel(m[1]!);
    if (clean.length >= 2 && clean.length <= 40 && opts.length < 2) opts.push(clean);
  }
  return opts;
}

/**
 * Strip reply-option lines from a decision question so the text doesn't repeat
 * the quick-reply buttons. Handles real newlines and literal `\n` escapes.
 */
export function stripReplyOptions(question: string): string {
  const text = (question ?? "").replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/\\r/g, "\n");
  const explicit = extractExplicitOptions(question);
  const labels = new Set(explicit.map((l) => l.toLowerCase()));
  const lines = text.split(/\r?\n/);
  const bulletLines = lines
    .map((l) => l.trim().match(/^(?:[-*•]|\d+[.)])\s+(.+)$/))
    .filter((m): m is RegExpMatchArray => Boolean(m) && m![1]!.trim().length <= 48);
  const stripBullets = explicit.length >= 2 || bulletLines.length >= 2;

  const kept = lines.filter((line) => {
    const raw = line.trim();
    if (!raw) return false;
    const bullet = raw.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/);
    const label = cleanOptionLabel(bullet ? bullet[1]! : raw).toLowerCase();
    if (labels.has(label)) return false;
    if (bullet && stripBullets && raw.match(/^(?:[-*•]|\d+[.)])\s+(.+)$/)![1]!.trim().length <= 48) return false;
    return true;
  });
  const joined = cleanFeedText(kept.join(" "));
  return joined || cleanFeedText(text.split(/\r?\n/)[0] ?? "");
}

export function cleanQuestionText(question: string): string {
  return stripReplyOptions(question);
}

export function isNoiseAgent(a: Pick<Agent, "name" | "isDemo">): boolean {
  return Boolean(a.isDemo) || a.name === "operator" || /^(qa[-_]|test[-_]|probe[-_]|e2e[-_]|tmp[-_])/i.test(a.name);
}

/** Only genuinely active agents — recent heartbeat and not demo/QA noise. */
export function isActiveAgent(a: Agent, now: number): boolean {
  if (isNoiseAgent(a) || a.status === "offline") return false;
  return a.lastHeartbeat != null && now - a.lastHeartbeat < ACTIVE_HEARTBEAT_MS;
}

export interface PullRequestRef {
  url: string | null;
  number: string | null;
}

export function extractPullRequest(
  m: Pick<Mission, "artifacts" | "delivery" | "progressNote">,
): PullRequestRef | null {
  for (const art of m.artifacts ?? []) {
    const match = art.match(/https?:\/\/[^\s/]+\/[^\s/]+\/[^\s/]+\/pull\/(\d+)/i);
    if (match) return { url: match[0], number: match[1]! };
  }
  const text = [m.delivery, m.progressNote, ...(m.artifacts ?? [])]
    .filter(Boolean)
    .join(" ");
  const explicit = text.match(/\bPR\s*#(\d+)\b/i);
  if (explicit) return { url: null, number: explicit[1]! };
  return null;
}

/** CI badge only when CI state is explicitly tagged — never invented. */
export function extractCiStatus(
  m: Pick<Mission, "tags" | "artifacts">,
): { label: string; tone: "pass" | "pending" | "fail" } | null {
  const detected = [...(m.tags ?? []), ...(m.artifacts ?? [])].map((t) => t.toLowerCase());
  for (const t of detected) {
    if (["ci:passing", "ci:pass", "ci:success", "checks:passing"].includes(t)) {
      return { label: "Checks passing", tone: "pass" };
    }
    if (["ci:failing", "ci:fail", "ci:failure", "checks:failing"].includes(t)) {
      return { label: "Checks failing", tone: "fail" };
    }
    if (["ci:pending", "ci:running", "checks:pending"].includes(t)) {
      return { label: "Checks running", tone: "pending" };
    }
  }
  return null;
}

export function totalTokens(m: Mission): number {
  return (m.usage?.tokensIn ?? 0) + (m.usage?.tokensOut ?? 0);
}

export function totalCost(m: Mission): number {
  return m.usage?.estimatedUsd ?? 0;
}

export function priorityRank(p: Priority): number {
  return p === "p0" ? 0 : p === "p1" ? 1 : p === "p2" ? 2 : 3;
}

export interface AcceptanceItem {
  text: string;
  checked: boolean;
}

export function parseAcceptance(acceptance: string): AcceptanceItem[] {
  if (!acceptance?.trim()) return [];
  const lines = acceptance
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const items: AcceptanceItem[] = [];
  for (const line of lines) {
    const box = line.match(/^[-*]\s*\[([ xX])\]\s*(.*)$/);
    if (box) {
      if (box[2]!.trim()) items.push({ text: box[2]!.trim(), checked: box[1]!.toLowerCase() === "x" });
      continue;
    }
    const bullet = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (bullet) {
      if (bullet[1]!.trim()) items.push({ text: bullet[1]!.trim(), checked: false });
      continue;
    }
    // Keep prose blocks intact rather than splitting mid-sentence.
    if (items.length === 0 && lines.length === 1) {
      items.push({ text: line, checked: false });
    } else if (items.length > 0) {
      items[items.length - 1]!.text += ` ${line}`;
    } else {
      items.push({ text: line, checked: false });
    }
  }
  return items;
}

/** Up to 2 short quick-reply labels for an open call question. */
export function quickReplies(question: string): string[] {
  const opts: string[] = [];
  for (const raw of toRealLines(question ?? "")) {
    const trimmed = raw.trim();
    if (!/^(?:[-*•]|\d+[.)])\s+/.test(trimmed)) continue;
    const clean = cleanOptionLabel(trimmed.replace(/^(?:[-*•]|\d+[.)])\s+/, ""));
    if (clean.length >= 2 && clean.length <= 34 && opts.length < 2) opts.push(clean);
  }
  if (opts.length >= 2) return opts.slice(0, 2);
  const explicit = extractExplicitOptions(question);
  if (explicit.length >= 2) return explicit.slice(0, 2);
  // Inline "A or B" phrasing with short choices
  const orMatch = (question ?? "").match(/([A-Za-z][A-Za-z0-9 -]{1,24})\s+or\s+([A-Za-z][A-Za-z0-9 -]{1,24})\??$/);
  if (orMatch && question.length < 160) {
    const a = orMatch[1]!.trim();
    const b = orMatch[2]!.trim();
    if (a.split(" ").length <= 3 && b.split(" ").length <= 3) return [a, b];
  }
  return ["Proceed", "Hold for now"];
}

export const MISSION_COLUMN_LABEL: Record<MissionColumn, string> = {
  inbox: "Inbox",
  ready: "Ready",
  running: "Running",
  needs_human: "Needs human",
  review: "Review",
  done: "Done",
  blocked: "Blocked",
};

const GENERIC_MOVE_NOTE = /^(?:move\s*→\s*\w+|claim|created|bulk accept|seeded\b.*|seed\b.*)$/i;

/** Block reason for a Blocked row: block note from the block transition, else progressNote, never Context. */
export function blockReasonFor(
  m: Pick<Mission, "progressNote">,
  history?: readonly Pick<MissionHistoryEntry, "toColumn" | "note" | "at">[],
): string {
  const fromHistory = (history ?? [])
    .filter((h) => h.toColumn === "blocked" && h.note && h.note.trim() && !GENERIC_MOVE_NOTE.test(h.note.trim()))
    .sort((a, b) => b.at - a.at)[0]?.note;
  const raw = cleanFeedText(fromHistory || m.progressNote || "");
  const withoutPrefix = raw.replace(/^blocked:\s*/i, "").trim();
  return withoutPrefix || raw || "No reason given";
}

export interface OverviewTimelineItem {
  id: string;
  at: number;
  agentName: string;
  text: string;
  body?: string;
  comment: boolean;
}

interface InternalTlItem extends OverviewTimelineItem {
  kindTag: string;
  toColumn?: MissionColumn;
  fromColumn?: MissionColumn | null;
}

function stripAgentPrefix(text: string, agentName: string): string {
  const t = text.trim();
  if (agentName && t.toLowerCase().startsWith(`${agentName.toLowerCase()} `)) {
    return t.slice(agentName.length).trim();
  }
  return t;
}

/**
 * Merge events + column history into one deduplicated timeline:
 * - drops history `note: "claim"` rows that sit next to a `mission_claimed` event
 * - collapses `mission_moved` events with their matching column-history row
 * - merges `needs_human` transition history + escalation event into ONE entry
 *   whose question (with reply-option lines stripped) renders once as body text
 */
export function buildOverviewTimeline(opts: {
  missionId: string;
  missionTitle?: string;
  events: readonly MissionEvent[];
  history?: readonly MissionHistoryEntry[];
  resolveAgentName?: (agentId: string | null | undefined) => string | undefined;
}): OverviewTimelineItem[] {
  const { missionId, missionTitle, events, history = [], resolveAgentName } = opts;
  const resolve = (id?: string | null) => (id ? resolveAgentName?.(id) ?? id : undefined);
  const items: InternalTlItem[] = [];

  for (const h of history) {
    if (h.missionId !== missionId) continue;
    const actor = (h.actorName || h.actorId || "operator").trim();
    const note = (h.note ?? "").trim();
    if (h.toColumn === "needs_human") {
      const question = note && !GENERIC_MOVE_NOTE.test(note) ? cleanQuestionText(note) : "";
      items.push({
        id: `h-${h.id}`,
        at: h.at,
        agentName: actor,
        text: note ? "asked for a decision" : `→ ${MISSION_COLUMN_LABEL.needs_human}`,
        body: question || undefined,
        comment: false,
        kindTag: "escalation-history",
        toColumn: h.toColumn,
        fromColumn: h.fromColumn,
      });
      continue;
    }
    if (h.toColumn === "running" && /^claim$/i.test(note)) {
      items.push({
        id: `h-${h.id}`,
        at: h.at,
        agentName: actor,
        text: "claimed",
        comment: false,
        kindTag: "claim-history",
        toColumn: h.toColumn,
      });
      continue;
    }
    const transition = `${h.fromColumn ? MISSION_COLUMN_LABEL[h.fromColumn] : "New"} → ${MISSION_COLUMN_LABEL[h.toColumn]}`;
    const meaningfulNote = note && !GENERIC_MOVE_NOTE.test(note) ? cleanQuestionText(note) : undefined;
    items.push({
      id: `h-${h.id}`,
      at: h.at,
      agentName: actor,
      text: transition,
      body: meaningfulNote || undefined,
      comment: false,
      kindTag: "history",
      toColumn: h.toColumn,
      fromColumn: h.fromColumn,
    });
  }

  const moveEvents: InternalTlItem[] = [];
  for (const ev of events) {
    if (ev.missionId !== missionId) continue;
    const evAgent = resolve(ev.agentId);
    if (ev.kind === "comment") {
      const raw = ev.message ?? "";
      const idx = raw.indexOf(" · ");
      const who = idx > 0 ? raw.slice(0, idx).trim() : (evAgent ?? "operator");
      const body = idx > 0 ? raw.slice(idx + 3) : raw;
      items.push({
        id: ev.id,
        at: ev.at,
        agentName: who,
        text: "commented",
        body: cleanFeedText(body),
        comment: true,
        kindTag: "comment",
      });
      continue;
    }
    if (ev.kind === "mission_claimed") {
      const cleaned = cleanFeedText(ev.message).replace(/\s*·\s*[^·]*$/, "");
      const actor = evAgent ?? cleaned.match(/^(.+?)\s+claimed/)?.[1] ?? "agent";
      const action = stripAgentPrefix(cleaned, actor) || "claimed";
      items.push({
        id: ev.id,
        at: ev.at,
        agentName: actor,
        text: action,
        comment: false,
        kindTag: "claim",
      });
      continue;
    }
    if (ev.kind === "escalation") {
      const rawQ = (ev.message ?? "").replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").replace(/^\s*Needs human\s*·\s*/i, "");
      items.push({
        id: ev.id,
        at: ev.at,
        agentName: evAgent ?? "agent",
        text: "asked for a decision",
        body: cleanQuestionText(rawQ) || undefined,
        comment: false,
        kindTag: "escalation",
      });
      continue;
    }
    if (ev.kind === "mission_moved") {
      const metaFrom = ev.meta?.from as MissionColumn | undefined;
      const metaTo = ev.meta?.to as MissionColumn | undefined;
      let text: string;
      if (metaTo && (metaFrom || metaTo)) {
        text = metaFrom
          ? `${MISSION_COLUMN_LABEL[metaFrom] ?? metaFrom} → ${MISSION_COLUMN_LABEL[metaTo] ?? metaTo}`
          : `→ ${MISSION_COLUMN_LABEL[metaTo] ?? metaTo}`;
      } else {
        text = cleanFeedText(ev.message);
        if (missionTitle && text.endsWith(missionTitle)) text = text.slice(0, -missionTitle.length).replace(/[\s:·-]+$/, "");
      }
      moveEvents.push({
        id: ev.id,
        at: ev.at,
        agentName: evAgent ?? "system",
        text,
        comment: false,
        kindTag: "move-event",
        toColumn: metaTo,
      });
      continue;
    }
    let text = cleanFeedText(ev.message);
    if (missionTitle && text.endsWith(` · ${missionTitle}`)) text = text.slice(0, -(missionTitle.length + 3));
    text = stripAgentPrefix(text, evAgent ?? "") || text;
    items.push({
      id: ev.id,
      at: ev.at,
      agentName: evAgent ?? "system",
      text,
      comment: false,
      kindTag: ev.kind,
    });
  }

  for (const mv of moveEvents) {
    const dup = items.some(
      (it) =>
        it.kindTag === "history" &&
        Math.abs(it.at - mv.at) < 60_000 &&
        (!mv.toColumn || it.toColumn === mv.toColumn),
    );
    if (!dup) items.push(mv);
  }

  items.sort((a, b) => b.at - a.at);

  const out: InternalTlItem[] = [];
  for (const it of items) {
    const dupWindow = 180_000;
    if (
      it.kindTag === "claim-history" &&
      out.some((o) => o.kindTag === "claim" && Math.abs(o.at - it.at) < dupWindow)
    ) continue;
    if (
      it.kindTag === "claim" &&
      out.some((o) => o.kindTag === "claim-history" && Math.abs(o.at - it.at) < dupWindow)
    ) continue;
    if (
      it.kindTag === "escalation-history" &&
      out.some((o) => o.kindTag === "escalation" && Math.abs(o.at - it.at) < dupWindow)
    ) continue;
    if (
      it.kindTag === "escalation" &&
      out.some((o) => o.kindTag === "escalation-history" && Math.abs(o.at - it.at) < dupWindow)
    ) {
      // Prefer the event (carries the exact question even when history note was boilerplate);
      // fill body from history if event had none.
      const prior = out.find((o) => o.kindTag === "escalation-history" && Math.abs(o.at - it.at) < dupWindow)!;
      if (!it.body && prior.body) it.body = prior.body;
      out.splice(out.indexOf(prior), 1);
    }
    // Adjacent identical text+body by same actor (within 60s) collapse to one row
    const last = out.find(
      (o) => o.agentName === it.agentName && o.text === it.text && (o.body ?? "") === (it.body ?? "") && Math.abs(o.at - it.at) < 60_000,
    );
    if (last) continue;
    out.push(it);
  }

  // Second pass — collapse the remaining same-event pairs the existing dedupe
  // misses (reviewer re-review of #965): a single physical event surfaced both
  // as a history transition and as an event row. Each rule only fires on a
  // matching counterpart within a short time window, so distinct legitimate
  // transitions (bulk accept, an unrelated later move) are never merged.
  const dup = 180_000;
  const replyText = (it: InternalTlItem) =>
    it.text.replace(/^human\s*replied\s*[·:]\s*/i, "").replace(/[·:]\s*/i, " ").trim();
  const filtered: InternalTlItem[] = [];
  for (const it of out) {
    // Delivery → the matching transition into Review/Done is the same action.
    if (
      it.kindTag === "history" &&
      (it.toColumn === "review" || it.toColumn === "done") &&
      out.some(
        (o) =>
          o.kindTag === "delivery" &&
          o.agentName === it.agentName &&
          Math.abs(o.at - it.at) < dup,
      )
    ) {
      continue;
    }
    // mission_created → the history row with no fromColumn ("New → …") is the
    // same creation, not a real move by someone.
    if (
      it.kindTag === "history" &&
      it.fromColumn == null &&
      out.some((o) => o.kindTag === "mission_created" && Math.abs(o.at - it.at) < dup)
    ) {
      continue;
    }
    // A human reply moves the mission needs_human → running AND logs the reply;
    // drop the transition row when it carries the same reply text the event does.
    if (
      it.kindTag === "history" &&
      it.fromColumn === "needs_human" &&
      it.toColumn === "running" &&
      out.some(
        (o) =>
          o.kindTag === "human_reply" &&
          Math.abs(o.at - it.at) < dup &&
          replyText(o) === (it.body ?? ""),
      )
    ) {
      continue;
    }
    filtered.push(it);
  }
  filtered.sort((a, b) => b.at - a.at);
  return filtered.map(({ id, at, agentName, text, body, comment }) => ({ id, at, agentName, text, body, comment }));
}
