import type { Agent, Mission, Priority } from "./types";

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
  m: Pick<Mission, "tags">,
): { label: string; tone: "pass" | "pending" | "fail" } | null {
  for (const tag of m.tags ?? []) {
    const t = tag.toLowerCase();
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
  for (const raw of (question ?? "").split(/\r?\n/)) {
    const line = raw.trim().replace(/^(?:[-*]|\d+[.)])\s+/, "");
    if (!line || line === raw.trim() && !/^(?:[-*]|\d+[.)])/.test(raw.trim())) continue;
    const clean = line.replace(/\*\*/g, "").trim();
    if (clean.length >= 2 && clean.length <= 34 && opts.length < 2) opts.push(clean);
  }
  if (opts.length >= 2) return opts.slice(0, 2);
  // Inline "A or B" phrasing with short choices
  const orMatch = question.match(/([A-Za-z][A-Za-z0-9 -]{1,24})\s+or\s+([A-Za-z][A-Za-z0-9 -]{1,24})\??$/);
  if (orMatch && question.length < 160) {
    const a = orMatch[1]!.trim();
    const b = orMatch[2]!.trim();
    if (a.split(" ").length <= 3 && b.split(" ").length <= 3) return [a, b];
  }
  return ["Proceed", "Hold for now"];
}
