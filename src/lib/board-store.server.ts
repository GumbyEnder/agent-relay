/**
 * Durable board store (Postgres via DATABASE_URL, else PGLite).
 * All agent API + UI paths share this single source of truth.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { getSql as getBaseSql, type Sql } from "./db";
import {
  DEFAULT_PROJECT_ID,
  SEED_AGENTS,
  SEED_CALLS,
  SEED_EVENTS,
  SEED_MISSIONS,
  SEED_PROJECTS,
} from "./seed";
import type {
  Agent,
  AgentKeyTip,
  AgentProfile,
  AgentProfileActivity,
  AgentProfileStats,
  AgentStatus,
  HarnessKind,
  HumanCall,
  Mission,
  MissionColumn,
  MissionEvent,
  MissionHistoryEntry,
  Priority,
  Project,
} from "./types";
import { uid } from "./utils";
import { countByColumn, laneCounts } from "./live-counts";
import type { BoardData, EngineResult } from "./board-engine";
import * as engine from "./board-engine";
import {
  mapGitHubIssueToMission,
  type GitHubIngestInput,
} from "./github-ingest";
import { renderMissionJournalMarkdown } from "./journal";
import {
  createApiKeyMaterial,
  sealApiKeySecret,
  unsealApiKeySecret,
  verifyApiKeyAgainstHashes,
  type ApiKeyRecord,
} from "./api-keys";
import { historyToCsv, historyToJson } from "./audit-export";
import { buildReplyWebhookPayload, dispatchReplyWebhook } from "./reply-webhook";
import { resolveProjectRef } from "./project-ref";
import {
  applyLaneWrite,
  describeViolations,
  laneEnforceActive,
  laneWriteViolations,
  violationsForActor,
  type LaneActorKind,
} from "./lane-rules";

const globalRef = globalThis as typeof globalThis & {
  __arBoardReady__?: Promise<void>;
  /**
   * #226: the process-wide write chain, keyed by the lock constant. It is a Map
   * with one live key (`GLOBAL_LOCK`) only because a keyed per-board variant was
   * built, measured and rejected: the lock is effectively global (see withLock).
   * The win in this change is the write diff, not the lock.
   */
  __arBoardChains__?: Map<string, Promise<unknown>>;
};

// A compound board operation must use the caller's transaction for EVERY board
// read/write, including helpers reached through the facade. Other requests keep
// using the base connection and wait on the normal board lock.
const boardTransaction = new AsyncLocalStorage<Sql>();
function getSql(): Promise<Sql> {
  const tx = boardTransaction.getStore();
  return tx ? Promise.resolve(tx) : getBaseSql();
}

function ts(n: number | null | undefined): Date | null {
  if (n == null) return null;
  return new Date(n);
}

function ms(v: unknown): number | null {
  if (v == null) return null;
  if (v instanceof Date) return v.getTime();
  if (typeof v === "string" || typeof v === "number") {
    const t = new Date(v).getTime();
    return Number.isFinite(t) ? t : null;
  }
  return null;
}

function asJsonArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  if (typeof v === "string") {
    try {
      const p = JSON.parse(v);
      return Array.isArray(p) ? p.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  }
  return [];
}

function rowProject(r: Record<string, unknown>): Project {
  return {
    id: String(r.id),
    name: String(r.name),
    slug: String(r.slug),
    description: String(r.description ?? ""),
    ownerUserId: r.owner_user_id != null ? String(r.owner_user_id) : null,
    archivedAt: ms(r.archived_at),
    createdAt: ms(r.created_at) ?? Date.now(),
    updatedAt: ms(r.updated_at) ?? Date.now(),
  };
}

function rowMissionUsage(raw: unknown): Mission["usage"] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const u = raw as Record<string, unknown>;
  const num = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v)
      ? v
      : typeof v === "string" && v.trim() && Number.isFinite(Number(v))
        ? Number(v)
        : undefined;
  return {
    tokensIn: num(u.tokensIn ?? u.tokens_in),
    tokensOut: num(u.tokensOut ?? u.tokens_out),
    model: u.model != null ? String(u.model) : undefined,
    toolCalls:
      typeof u.toolCalls === "number" || typeof u.tool_calls === "number"
        ? num(u.toolCalls ?? u.tool_calls)
        : u.toolCalls && typeof u.toolCalls === "object"
          ? (u.toolCalls as Record<string, number>)
          : u.tool_calls && typeof u.tool_calls === "object"
            ? (u.tool_calls as Record<string, number>)
            : undefined,
    estimatedUsd: num(u.estimatedUsd ?? u.estimated_usd),
    pricingSource:
      u.pricingSource != null
        ? String(u.pricingSource)
        : u.pricing_source != null
          ? String(u.pricing_source)
          : undefined,
    // The stored blob is the agent's self-reported usage envelope. Individual
    // missions carry up to ~90 KB of raw provider/tool chains, and the board
    // snapshot returns every mission — 136 missions of raw was 11 MB of a
    // 12.6 MB /api/agent/admin response. Keep the envelope only when it is
    // small; the typed fields above are what every surface reads.
    raw: rawUsageWithinBudget(u),
  };
}

/** Raw usage envelope, but only when it is small enough to ship per-mission. */
const RAW_USAGE_BUDGET = 2048;
function rawUsageWithinBudget(u: Record<string, unknown>): Record<string, unknown> | undefined {
  try {
    return JSON.stringify(u).length <= RAW_USAGE_BUDGET ? u : undefined;
  } catch {
    return undefined;
  }
}

function rowMission(r: Record<string, unknown>): Mission {
  return {
    id: String(r.id),
    projectId: String(r.project_id ?? DEFAULT_PROJECT_ID),
    title: String(r.title),
    objective: String(r.objective ?? ""),
    context: String(r.context ?? ""),
    constraints: String(r.constraints_text ?? ""),
    acceptance: String(r.acceptance ?? ""),
    column: String(r.column_id) as MissionColumn,
    priority: String(r.priority ?? "p2") as Priority,
    tags: asJsonArray(r.tags),
    assigneeId: r.assignee_id != null ? String(r.assignee_id) : null,
    claimedBy: r.claimed_by != null ? String(r.claimed_by) : null,
    claimedAt: ms(r.claimed_at),
    lastHeartbeat: ms(r.last_heartbeat),
    progressNote: String(r.progress_note ?? ""),
    artifacts: asJsonArray(r.artifacts),
    createdAt: ms(r.created_at) ?? Date.now(),
    updatedAt: ms(r.updated_at) ?? Date.now(),
    delivery: r.delivery != null ? String(r.delivery) : undefined,
    externalId: r.external_id != null ? String(r.external_id) : null,
    source: r.source != null ? String(r.source) : null,
    usage: rowMissionUsage(r.usage),
  };
}

const SEED_AGENT_IDS = new Set([
  "agent_scout",
  "agent_forge",
  "agent_lens",
  "agent_relay",
  "agent_night",
  "agent_hermes",
  "agent_grok",
  "agent_omp",
  "agent_openclaw",
]);

function rowAgent(r: Record<string, unknown>): Agent {
  const notes = r.notes != null ? String(r.notes) : undefined;
  const id = String(r.id);
  const isDemo =
    r.is_demo === true ||
    r.is_demo === "t" ||
    r.is_demo === 1 ||
    notes === "seed" ||
    SEED_AGENT_IDS.has(id);
  return {
    id,
    name: String(r.name),
    harness: String(r.harness) as HarnessKind,
    role: String(r.role ?? ""),
    status: String(r.status ?? "online") as AgentStatus,
    skills: asJsonArray(r.skills),
    lastHeartbeat: ms(r.last_heartbeat) ?? Date.now(),
    currentMissionId: r.current_mission_id != null ? String(r.current_mission_id) : null,
    notes,
    isDemo: Boolean(isDemo),
  };
}

function rowCall(r: Record<string, unknown>): HumanCall {
  return {
    id: String(r.id),
    missionId: String(r.mission_id),
    agentId: r.agent_id != null ? String(r.agent_id) : null,
    projectId: r.project_id != null ? String(r.project_id) : null,
    question: String(r.question),
    urgency: String(r.urgency ?? "p2") as Priority,
    createdAt: ms(r.created_at) ?? Date.now(),
    resolvedAt: ms(r.resolved_at),
    reply: r.reply != null ? String(r.reply) : null,
  };
}

function rowEvent(r: Record<string, unknown>): MissionEvent {
  let meta: Record<string, string> | undefined;
  if (r.meta && typeof r.meta === "object" && !Array.isArray(r.meta)) {
    meta = Object.fromEntries(
      Object.entries(r.meta as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
    );
  }
  return {
    id: String(r.id),
    missionId: r.mission_id != null ? String(r.mission_id) : null,
    agentId: r.agent_id != null ? String(r.agent_id) : null,
    projectId: r.project_id != null ? String(r.project_id) : null,
    kind: r.kind as MissionEvent["kind"],
    message: String(r.message),
    at: ms(r.at) ?? Date.now(),
    meta,
  };
}

function rowHistory(r: Record<string, unknown>): MissionHistoryEntry {
  return {
    id: String(r.id),
    missionId: String(r.mission_id),
    projectId: r.project_id != null ? String(r.project_id) : null,
    actorId: r.actor_id != null ? String(r.actor_id) : null,
    actorName: r.actor_name != null ? String(r.actor_name) : null,
    actorKind: (String(r.actor_kind ?? "system") as MissionHistoryEntry["actorKind"]),
    fromColumn: r.from_column != null ? (String(r.from_column) as MissionColumn) : null,
    toColumn: String(r.to_column) as MissionColumn,
    at: ms(r.at) ?? Date.now(),
    note: r.note != null ? String(r.note) : undefined,
    meta:
      r.meta && typeof r.meta === "object" && !Array.isArray(r.meta)
        ? Object.fromEntries(
            Object.entries(r.meta as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
          )
        : undefined,
  };
}

async function ensureBoardAgent(sql: Sql, projectId: string, agentId: string) {
  if (!projectId || !agentId) return;
  await sql`
    insert into ar_board_agents (project_id, agent_id)
    values (${projectId}, ${agentId})
    on conflict do nothing
  `;
}

async function loadBoard(sql: Sql, projectId?: string | null): Promise<BoardData> {
  const [agents, missions, events, calls] = await Promise.all([
    projectId
      ? sql`
          select distinct a.*
          from ar_agents a
          left join ar_board_agents ba
            on ba.agent_id = a.id and ba.project_id = ${projectId}
          left join ar_api_keys k
            on k.agent_id = a.id
            and k.project_id = ${projectId}
            and k.revoked_at is null
          where coalesce(a.is_demo, false) = false
            and (
              ba.agent_id is not null
              or k.agent_id is not null
            )
          order by a.name asc
        `
      : sql`select * from ar_agents where coalesce(is_demo, false) = false order by name asc`,
    projectId
      ? sql`select * from ar_missions where project_id = ${projectId} order by updated_at desc`
      : sql`select * from ar_missions order by updated_at desc`,
    projectId
      ? sql`select * from ar_events where project_id = ${projectId} or project_id is null order by at desc limit 2000`
      : sql`select * from ar_events order by at desc limit 2000`,
    projectId
      ? sql`select * from ar_calls where project_id = ${projectId} or project_id is null order by created_at desc`
      : sql`select * from ar_calls order by created_at desc`,
  ]);
  const missionRows = missions.map((r) => rowMission(r as Record<string, unknown>));
  // Filter calls/events to missions in scope when project set
  const agentRows = agents.map((r) => rowAgent(r as Record<string, unknown>));
  if (projectId) {
    const ids = new Set(missionRows.map((m) => m.id));
    return {
      agents: agentRows,
      missions: missionRows,
      events: events
        .map((r) => rowEvent(r as Record<string, unknown>))
        .filter((e) => !e.missionId || ids.has(e.missionId) || e.projectId === projectId),
      calls: calls
        .map((r) => rowCall(r as Record<string, unknown>))
        .filter((c) => ids.has(c.missionId) || c.projectId === projectId),
    };
  }
  return {
    agents: agentRows,
    missions: missionRows,
    events: events.map((r) => rowEvent(r as Record<string, unknown>)),
    calls: calls.map((r) => rowCall(r as Record<string, unknown>)),
  };
}

/**
 * Missions, events, calls and history for many boards in one round trip.
 * `projectIds` is the caller's allow-list (already ids). Nothing outside that
 * list is selected: a null project_id only comes back when its mission is on
 * one of these boards.
 */
async function loadScopedBoards(sql: Sql, projectIds: string[]): Promise<{
  missions: Mission[];
  events: MissionEvent[];
  calls: HumanCall[];
  history: MissionHistoryEntry[];
}> {
  if (projectIds.length === 0) {
    return { missions: [], events: [], calls: [], history: [] };
  }
  const [missionRows, eventRows, callRows, historyRows] = await Promise.all([
    sql.query(
      `select * from ar_missions
        where project_id = any($1::text[])
        order by updated_at desc`,
      [projectIds],
    ),
    sql.query(
      `select * from ar_events
        where project_id = any($1::text[])
           or mission_id in (
             select id from ar_missions where project_id = any($1::text[])
           )
        order by at desc
        limit 2000`,
      [projectIds],
    ),
    sql.query(
      `select * from ar_calls
        where project_id = any($1::text[])
           or mission_id in (
             select id from ar_missions where project_id = any($1::text[])
           )
        order by created_at desc`,
      [projectIds],
    ),
    sql.query(
      `select * from ar_mission_history
        where project_id = any($1::text[])
           or mission_id in (
             select id from ar_missions where project_id = any($1::text[])
           )
        order by at desc
        limit 150`,
      [projectIds],
    ),
  ]);
  const allow = new Set(projectIds);
  const missions = missionRows
    .map((r) => rowMission(r))
    .filter((m) => allow.has(m.projectId));
  const mid = new Set(missions.map((m) => m.id));
  const events = eventRows
    .map((r) => rowEvent(r))
    .filter(
      (e) =>
        (e.projectId != null && allow.has(e.projectId)) ||
        (e.missionId != null && mid.has(e.missionId)),
    );
  const calls = callRows
    .map((r) => rowCall(r))
    .filter(
      (c) =>
        (c.projectId != null && allow.has(c.projectId)) || mid.has(c.missionId),
    );
  const history = historyRows
    .map((r) => rowHistory(r))
    .filter(
      (h) =>
        (h.projectId != null && allow.has(h.projectId)) || mid.has(h.missionId),
    );
  return { missions, events, calls, history };
}

async function insertAgent(sql: Sql, a: Agent) {
  // Name-unique table: upsert by name so a re-seed / re-register with a fresh
  // id can't trip ar_agents_name_key.
  const existing = await sql`select id from ar_agents where name = ${a.name} limit 1`;
  if (existing[0]) {
    const oldId = (existing[0] as { id: string }).id;
    if (oldId !== a.id) {
      // Engine regenerated the id for this name. Re-point the only FK
      // (ar_board_agents.agent_id) to the new id, then take it.
      await sql`
        update ar_board_agents set agent_id = ${a.id} where agent_id = ${oldId}
      `;
      await sql`update ar_agents set id = ${a.id} where id = ${oldId}`;
    }
    await sql`
      update ar_agents set
        harness = ${a.harness}, role = ${a.role}, status = ${a.status},
        skills = ${JSON.stringify(a.skills)}::jsonb,
        last_heartbeat = ${ts(a.lastHeartbeat)}, current_mission_id = ${a.currentMissionId},
        notes = ${a.notes ?? null}, is_demo = ${a.isDemo === true}, updated_at = now()
      where id = ${a.id}
    `;
    return;
  }
  await sql`
    insert into ar_agents (id, name, harness, role, status, skills, last_heartbeat, current_mission_id, notes, is_demo)
    values (
      ${a.id}, ${a.name}, ${a.harness}, ${a.role}, ${a.status},
      ${JSON.stringify(a.skills)}::jsonb,
      ${ts(a.lastHeartbeat)}, ${a.currentMissionId}, ${a.notes ?? null},
      ${a.isDemo === true}
    )
    on conflict (id) do update set
      name = excluded.name,
      harness = excluded.harness,
      role = excluded.role,
      status = excluded.status,
      skills = excluded.skills,
      last_heartbeat = excluded.last_heartbeat,
      current_mission_id = excluded.current_mission_id,
      notes = excluded.notes,
      is_demo = excluded.is_demo,
      updated_at = now()
  `;
}

async function insertProject(sql: Sql, pr: Project) {
  await sql`
    insert into ar_projects (id, name, slug, description, owner_user_id, created_at, updated_at)
    values (
      ${pr.id},
      ${pr.name},
      ${pr.slug},
      ${pr.description},
      ${pr.ownerUserId ?? null},
      ${ts(pr.createdAt)},
      ${ts(pr.updatedAt)}
    )
    on conflict (id) do update set
      name = excluded.name,
      slug = excluded.slug,
      description = excluded.description,
      owner_user_id = coalesce(excluded.owner_user_id, ar_projects.owner_user_id),
      updated_at = excluded.updated_at
  `;
}

async function insertMission(sql: Sql, m: Mission) {
  const usageJson = m.usage ? JSON.stringify(m.usage) : null;
  await sql`
    insert into ar_missions (
      id, project_id, title, objective, context, constraints_text, acceptance,
      column_id, priority, tags, assignee_id, claimed_by, claimed_at,
      last_heartbeat, progress_note, artifacts, delivery, created_at, updated_at,
      external_id, source, usage
    ) values (
      ${m.id}, ${m.projectId ?? DEFAULT_PROJECT_ID}, ${m.title}, ${m.objective}, ${m.context}, ${m.constraints}, ${m.acceptance},
      ${m.column}, ${m.priority}, ${JSON.stringify(m.tags)}::jsonb,
      ${m.assigneeId}, ${m.claimedBy}, ${ts(m.claimedAt)},
      ${ts(m.lastHeartbeat)}, ${m.progressNote}, ${JSON.stringify(m.artifacts)}::jsonb,
      ${m.delivery ?? null}, ${ts(m.createdAt)}, ${ts(m.updatedAt)},
      ${m.externalId ?? null}, ${m.source ?? null}, ${usageJson}::jsonb
    )
    on conflict (id) do update set
      project_id = excluded.project_id,
      title = excluded.title,
      objective = excluded.objective,
      context = excluded.context,
      constraints_text = excluded.constraints_text,
      acceptance = excluded.acceptance,
      column_id = excluded.column_id,
      priority = excluded.priority,
      tags = excluded.tags,
      assignee_id = excluded.assignee_id,
      claimed_by = excluded.claimed_by,
      claimed_at = excluded.claimed_at,
      last_heartbeat = excluded.last_heartbeat,
      progress_note = excluded.progress_note,
      artifacts = excluded.artifacts,
      delivery = excluded.delivery,
      usage = coalesce(excluded.usage, ar_missions.usage),
      external_id = excluded.external_id,
      source = excluded.source,
      updated_at = excluded.updated_at
  `;
}

async function insertCall(sql: Sql, c: HumanCall) {
  await sql`
    insert into ar_calls (id, mission_id, agent_id, project_id, question, urgency, created_at, resolved_at, reply)
    values (
      ${c.id}, ${c.missionId}, ${c.agentId}, ${c.projectId ?? null}, ${c.question}, ${c.urgency},
      ${ts(c.createdAt)}, ${ts(c.resolvedAt)}, ${c.reply}
    )
    on conflict (id) do update set
      project_id = excluded.project_id,
      resolved_at = excluded.resolved_at,
      reply = excluded.reply
  `;
}

async function insertEvent(sql: Sql, e: MissionEvent) {
  await sql`
    insert into ar_events (id, mission_id, agent_id, project_id, kind, message, at, meta)
    values (
      ${e.id}, ${e.missionId}, ${e.agentId}, ${e.projectId ?? null}, ${e.kind}, ${e.message},
      ${ts(e.at)}, ${e.meta ? JSON.stringify(e.meta) : null}::jsonb
    )
    on conflict (id) do nothing
  `;
}

async function insertHistory(sql: Sql, h: MissionHistoryEntry) {
  await sql`
    insert into ar_mission_history (
      id, mission_id, project_id, actor_id, actor_name, actor_kind,
      from_column, to_column, at, note, meta
    ) values (
      ${h.id}, ${h.missionId}, ${h.projectId ?? null}, ${h.actorId}, ${h.actorName}, ${h.actorKind},
      ${h.fromColumn}, ${h.toColumn}, ${ts(h.at)}, ${h.note ?? null},
      ${h.meta ? JSON.stringify(h.meta) : null}::jsonb
    )
    on conflict (id) do nothing
  `;
}

function historyEntry(opts: {
  missionId: string;
  projectId?: string | null;
  from: MissionColumn | null;
  to: MissionColumn;
  actorId?: string | null;
  actorName?: string | null;
  actorKind?: MissionHistoryEntry["actorKind"];
  note?: string;
  meta?: Record<string, string>;
  at?: number;
}): MissionHistoryEntry {
  return {
    id: uid("hist"),
    missionId: opts.missionId,
    projectId: opts.projectId ?? null,
    actorId: opts.actorId ?? null,
    actorName: opts.actorName ?? null,
    actorKind: opts.actorKind ?? "system",
    fromColumn: opts.from,
    toColumn: opts.to,
    at: opts.at ?? Date.now(),
    note: opts.note,
    meta: opts.meta,
  };
}

/**
 * Write only the rows the engine changed (#226).
 *
 * The engine works on a snapshot, so an untouched mission comes back
 * byte-identical and re-upserting it is pure cost. This used to write **every**
 * mission on every mutation: at 1.2k missions a single heartbeat re-upserted
 * 1,212 rows (12 ms at 38 missions, 230 ms at 1,212 — measured, see
 * scripts/bench-board-write-path.ts). Now the write is proportional to what the
 * turn actually touched.
 *
 * Nothing is deleted here: the old behaviour did not delete either (a removed
 * mission was left in place; demo reset truncates the tables outright), so the
 * diff does not change deletion semantics — it only stops rewriting rows that
 * are already correct.
 */
function sameRow(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  // Key order must not decide whether a row is rewritten: the loader builds rows
  // from SQL columns and the engine builds them from its own objects, so two
  // equal rows can stringify differently. `undefined` is normalised away for the
  // same reason — it means "column absent", not "different value".
  const canon = (v: unknown): string =>
    JSON.stringify(v, (_k, val) => {
      if (val && typeof val === "object" && !Array.isArray(val)) {
        return Object.fromEntries(Object.entries(val as Record<string, unknown>)
          .filter(([, x]) => x !== undefined)
          .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0)));
      }
      return val;
    });
  return canon(a) === canon(b);
}

async function persistBoard(
  sql: Sql,
  before: BoardData,
  next: BoardData,
  history: MissionHistoryEntry[] = [],
) {
  const beforeAgents = new Map(before.agents.map((a) => [a.id, a]));
  for (const a of next.agents) {
    const old = beforeAgents.get(a.id);
    if (old && sameRow(old, a)) continue;
    await insertAgent(sql, a);
  }
  const beforeMissions = new Map(before.missions.map((m) => [m.id, m]));
  for (const m of next.missions) {
    const old = beforeMissions.get(m.id);
    if (old && sameRow(old, m)) continue;
    await insertMission(sql, m);
  }
  const beforeCalls = new Map(before.calls.map((c) => [c.id, c]));
  for (const c of next.calls) {
    const old = beforeCalls.get(c.id);
    if (old && sameRow(old, c)) continue;
    await insertCall(sql, c);
  }
  // Events are append-only and keyed by id; only the new ones are inserted.
  const beforeEvents = new Set(before.events.map((e) => e.id));
  for (const e of next.events) {
    if (beforeEvents.has(e.id)) continue;
    await insertEvent(sql, e);
  }
  for (const h of history) await insertHistory(sql, h);
}

async function ensureProjects(sql: Sql) {
  for (const pr of SEED_PROJECTS) await insertProject(sql, structuredClone(pr));
}

async function seedIfEmpty(sql: Sql) {
  await ensureProjects(sql);
  const rows = await sql`select count(*)::int as c from ar_missions`;
  const c = Number((rows[0] as { c: number }).c ?? 0);
  if (c > 0) return;

  for (const pr of SEED_PROJECTS) await insertProject(sql, structuredClone(pr));
  const board: BoardData = {
    agents: structuredClone(SEED_AGENTS),
    missions: structuredClone(SEED_MISSIONS).map((m) => ({
      ...m,
      projectId: m.projectId ?? DEFAULT_PROJECT_ID,
    })),
    events: structuredClone(SEED_EVENTS),
    calls: structuredClone(SEED_CALLS),
  };
  for (const a of board.agents) await insertAgent(sql, a);
  for (const m of board.missions) await insertMission(sql, m);
  for (const c of board.calls) await insertCall(sql, c);
  for (const e of board.events) await insertEvent(sql, e);

  // Seed history for missions that aren't inbox-only: record current column as initial
  for (const m of board.missions) {
    await insertHistory(
      sql,
      historyEntry({
        missionId: m.id,
        projectId: m.projectId,
        from: null,
        to: m.column,
        actorKind: "system",
        actorName: "seed",
        note: "Seeded mission state",
        at: m.createdAt,
      }),
    );
  }
  await sql`
    insert into ar_meta (key, value) values ('seeded', '1')
    on conflict (key) do update set value = '1'
  `;
}

export async function ensureBoardReady(): Promise<void> {
  if (!globalRef.__arBoardReady__) {
    globalRef.__arBoardReady__ = (async () => {
      const sql = await getSql();
      // Tables come from migrations; if missing (fresh pglite mid-boot), wait for migrate
      try {
        await sql`select 1 from ar_missions limit 1`;
      } catch {
        // migrations may still be applying on first pglite boot — retry once
        await new Promise((r) => setTimeout(r, 200));
        await sql`select 1 from ar_missions limit 1`;
      }
      // Events retention (REVIEW-F9): cold table must exist before journal
      // reads union it. IF NOT EXISTS keeps this idempotent with 0023.
      await sql`create table if not exists ar_events_cold (like ar_events including all)`;
      await seedIfEmpty(sql);
    })().catch((err) => {
      globalRef.__arBoardReady__ = undefined;
      throw err;
    });
  }
  await globalRef.__arBoardReady__;
}

/**
 * Serialize a write (#226).
 *
 * One chain for the whole process, as before. A keyed version (`board:<pid>`
 * for comment/heartbeat/escalate) was built, measured and **rejected**: the
 * verbs are not actually per-board. `heartbeatMission` writes the claiming
 * agent's `lastHeartbeat`, `status` and `currentMissionId` — global rows — so
 * two boards' heartbeats for the same agent must not run concurrently, and
 * `escalateMission` also writes the global `calls` table. The key also had to
 * be resolved by a lock-free SELECT, which can be stale if the mission moves
 * board between the read and the load. Keying it bought nothing measurable
 * (6.0 vs 5.9 ms; 6.3 vs 6.6 ms under a 6x30 storm) and would have traded a
 * real lost-update bug for that nothing. The speed-up in this change is the
 * write diff, not the lock.
 *
 * Keys are per process, like the chain they replaced: two instances still rely
 * on the database for cross-instance serialisation, exactly as before.
 */
const GLOBAL_LOCK = "all";

async function withLock<T>(fn: () => Promise<T>): Promise<T> {
  // The transaction already owns the process lock; queuing a nested board call
  // behind it would deadlock. Its SQL is scoped to that same transaction below.
  if (boardTransaction.getStore()) return fn();
  const chains = (globalRef.__arBoardChains__ ??= new Map());
  const key = GLOBAL_LOCK;
  const prev = chains.get(key) ?? Promise.resolve();
  let release!: () => void;
  const done = new Promise<void>((r) => {
    release = r;
  });
  // Next waiter waits on our "done", not a separate gate that can deadlock.
  const next = prev.then(() => done);
  chains.set(key, next);
  await prev.catch(() => undefined);
  try {
    await ensureBoardReady();
    return await fn();
  } finally {
    release();
    // If nothing queued behind us, drop the entry: otherwise the map holds a
    // dead promise for the life of the process.
    if (chains.get(key) === next) chains.delete(key);
  }
}

/** Resolve board id from id or slug (caller must hold lock / ready DB). */
async function lookupProjectId(sql: Sql, ref: string): Promise<string | null> {
  const t = ref.trim();
  if (!t || t === "all" || t === "*" || t === "__all__") return null;
  const rows = (await sql`
    select id, slug from ar_projects
    where id = ${t} or slug = ${t}
    limit 2
  `) as Array<{ id: string; slug: string }>;
  return resolveProjectRef(
    t,
    rows.map((r) => ({ id: String(r.id), slug: String(r.slug ?? "") })),
  );
}

function actorFromBoard(board: BoardData, agentRef?: string | null) {
  if (!agentRef) return { id: null as string | null, name: null as string | null, kind: "operator" as const };
  const a = engine.resolveAgent(board, agentRef);
  if (!a) return { id: agentRef, name: agentRef, kind: "agent" as const };
  return { id: a.id, name: a.name, kind: "agent" as const };
}

function collectHistory(
  before: BoardData,
  after: BoardData,
  actor: { id: string | null; name: string | null; kind: MissionHistoryEntry["actorKind"] },
  note?: string,
): MissionHistoryEntry[] {
  const prev = new Map(before.missions.map((m) => [m.id, m]));
  const out: MissionHistoryEntry[] = [];
  for (const m of after.missions) {
    const p = prev.get(m.id);
    if (!p) {
      out.push(
        historyEntry({
          missionId: m.id,
          projectId: m.projectId,
          from: null,
          to: m.column,
          actorId: actor.id,
          actorName: actor.name,
          actorKind: actor.kind,
          note: note ?? "created",
        }),
      );
      continue;
    }
    if (p.column !== m.column) {
      out.push(
        historyEntry({
          missionId: m.id,
          projectId: m.projectId,
          from: p.column,
          to: m.column,
          actorId: actor.id,
          actorName: actor.name,
          actorKind: actor.kind,
          note,
          meta: {
            claimedBy: m.claimedBy ?? "",
          },
        }),
      );
    }
  }
  return out;
}

async function applyEngine<T>(
  run: (board: BoardData) => EngineResult<T>,
  actorRef?: string | null,
  actorKind: MissionHistoryEntry["actorKind"] = "agent",
  note?: string,
): Promise<EngineResult<T>> {
  return withLock(async () => {
    const sql = await getSql();
    const before = await loadBoard(sql);
    const result = run(before);
    if (!result.ok) return result;
    const actor =
      actorKind === "operator"
        ? { id: actorRef ?? "operator", name: actorRef ?? "operator", kind: "operator" as const }
        : actorFromBoard(before, actorRef);
    if (actorKind === "agent" && actorRef) {
      // keep
    }
    const hist = collectHistory(before, result.board, { ...actor, kind: actorKind }, note);
    await persistBoard(sql, before, result.board, hist);
    return result;
  });
}

/**
 * P3 lane write path — the only place a lane changes.
 *
 * Reads the mission plus its board's `lanes_enforce`, evaluates the resulting
 * row against the eight rule codes (src/lib/lane-rules.ts), refuses with 422
 * when enforcement is active for this board, and writes lane + history + event
 * in one transaction either way (a recorded transition is never a lie).
 */
async function laneTargetRow(sql: Sql, missionId: string) {
  const rows = await sql`
    select m.id, m.project_id, m.column_id, m.lane, m.lane_authority,
           m.evidence_type, m.evidence_ref, m.check_result, m.evidence_missing, m.title,
           coalesce(p.lanes_enforce, false) as lanes_enforce
      from ar_missions m
      left join ar_projects p on p.id = m.project_id
     where m.id = ${missionId}
     limit 1
  `;
  return rows[0] as Record<string, unknown> | undefined;
}

function laneRowOf(row: Record<string, unknown>) {
  return {
    lane: (row.lane as string | null) ?? null,
    column_id: String(row.column_id ?? ""),
    lane_authority: (row.lane_authority as string | null) ?? null,
    evidence_type: (row.evidence_type as string | null) ?? null,
    evidence_ref: (row.evidence_ref as string | null) ?? null,
    check_result: (row.check_result as string | null) ?? null,
    evidence_missing: (row.evidence_missing as string | null) ?? null,
  };
}

/** One lane write. Never touches column_id — columns stay the work axis. */
async function writeLane(
  sql: Sql,
  row: Record<string, unknown>,
  input: Parameters<typeof applyLaneWrite>[1],
  actor: { id: string; kind: import("./lane-rules").LaneActorKind; name?: string },
  opts?: { note?: string; event_kind?: string },
) {
  const missionId = String(row.id);
  const current = laneRowOf(row);
  const next = applyLaneWrite(current, input, actor);
  const violations = laneWriteViolations({ current, next, actorKind: actor.kind });
  // Humans are exempt from enforcement (recorded, not rejected): a human
  // transition that would breach a rule is written and disclosed. Only the
  // rules the database itself cannot represent still bind them, because those
  // would be a 500 instead of a recorded transition.
  const blocking = violationsForActor(violations, actor.kind);
  const exempt = actor.kind === "human";
  const enforceActive = laneEnforceActive(row.lanes_enforce as boolean, process.env);

  if (blocking.length > 0 && enforceActive && !exempt) {
    return {
      ok: false as const,
      status: 422,
      error: `lane_violation: ${describeViolations(blocking)}`,
      code: "lane_violation",
      data: {
        enforce_active: true,
        lane: current.lane,
        requested_lane: next.lane,
        violations: blocking,
      },
    };
  }
  // A human write that the CHECK constraints cannot represent is refused with
  // the same 422 shape rather than surfacing a Postgres error.
  if (blocking.length > 0 && exempt) {
    return {
      ok: false as const,
      status: 422,
      error: `lane_violation: ${describeViolations(blocking)}`,
      code: "lane_violation",
      data: {
        enforce_active: enforceActive,
        lane: current.lane,
        requested_lane: next.lane,
        violations: blocking,
        actor_kind: actor.kind,
      },
    };
  }

  const laneChanged = current.lane !== next.lane;
  await sql`
    update ar_missions set
      lane = ${next.lane},
      lane_authority = ${next.lane_authority},
      lane_changed_at = now(),
      lane_changed_by = ${`${actor.kind}:${actor.id}`},
      evidence_type = ${next.evidence_type},
      evidence_ref = ${next.evidence_ref},
      check_result = ${next.check_result},
      check_output = ${next.check_output ?? null},
      evidence_missing = ${next.evidence_missing},
      updated_at = ${ts(Date.now())}
    where id = ${missionId}
  `;

  if (laneChanged) {
    await sql`
      insert into ar_mission_lane_history (
        id, mission_id, project_id, from_lane, to_lane, authority,
        evidence_type, evidence_ref, check_result, actor_id, actor_kind, note
      ) values (
        ${uid("lanehist")}, ${missionId}, ${(row.project_id as string | null) ?? null},
        ${current.lane}, ${next.lane}, ${next.lane_authority},
        ${next.evidence_type}, ${next.evidence_ref}, ${next.check_result},
        ${actor.id}, ${actor.kind},
        ${
          opts?.note ??
          (exempt && violations.length > 0
            ? `exempt (human): ${violations.map((v) => v.rule_code).join(",")}`
            : null)
        }
      )
    `;
  }

  await insertEvent(sql, {
    id: uid("ev"),
    missionId,
    agentId: null,
    projectId: (row.project_id as string | null) ?? null,
    kind: "note",
    message: laneChanged
      ? `Lane ${current.lane ?? "null"} → ${next.lane} (${actor.kind}:${actor.id})`
      : `Lane write ${next.lane} (${actor.kind}:${actor.id})`,
    at: Date.now(),
    meta: {
      lane_from: String(current.lane),
      lane_to: String(next.lane),
      actor_kind: actor.kind,
      actor_id: actor.id,
      enforce_active: String(enforceActive),
      violations: String(violations.map((v) => v.rule_code).join(",")),
    },
  });

  return {
    ok: true as const,
    data: {
      mission_id: missionId,
      lane: next.lane,
      lane_authority: next.lane_authority,
      evidence_type: next.evidence_type,
      evidence_ref: next.evidence_ref,
      check_result: next.check_result,
      evidence_missing: next.evidence_missing,
      lane_changed: laneChanged,
      enforce_active: enforceActive,
      recorded: laneChanged,
      discarded_violations: enforceActive ? [] : violations,
      exempt_violations: exempt && enforceActive ? violations : [],
    },
  };
}

/**
 * `→ done` coercion (plan §5): a mission that lands in done without an
 * evidence/closed lane would report `column_lane_mismatch`. Coerce it to
 * evidence/unverified with a history row and an event — never to `closed`.
 * Only runs when enforcement is active for that board; a no-op otherwise.
 */
async function coerceDoneLane(
  missionId: string,
  actor: { id: string; kind: import("./lane-rules").LaneActorKind; name?: string },
) {
  return withLock(async () => {
    const sql = await getSql();
    const row = await laneTargetRow(sql, missionId);
    if (!row) return { ok: false as const, code: "mission_not_found" };
    const current = laneRowOf(row);
    if (current.column_id !== "done") return { ok: true as const, coerced: false };
    if (current.lane === "evidence" || current.lane === "closed") {
      return { ok: true as const, coerced: false };
    }
    if (!laneEnforceActive(row.lanes_enforce as boolean, process.env)) {
      return { ok: true as const, coerced: false };
    }
    const result = await writeLane(
      sql,
      row,
      { lane: "evidence", evidence_type: "none", check_result: "unverified" },
      { id: actor.id, kind: "system", name: actor.name },
      { note: `coerced →done from lane ${current.lane ?? "null"}` },
    );
    return { ok: true as const, coerced: result.ok };
  });
}

export const durableBoard = {
  /** Atomically persist board changes together with the caller's related rows. */
  transaction: <T>(sql: Sql, fn: (tx: Sql) => Promise<T>): Promise<T> =>
    withLock(async () => {
      const current = boardTransaction.getStore();
      if (current) return fn(current);
      if (!sql.transaction) throw new Error("This SQL client does not support board transactions");
      // Acquire the process lock BEFORE opening the transaction: PGlite queues
      // outside queries until commit, so the opposite order can deadlock.
      return sql.transaction((tx) => boardTransaction.run(tx, () => fn(tx)));
    }),

  /** Keep delivery/cost rows stable until the enclosing board transaction commits. */
  lockMissions: async (missionIds: string[]): Promise<void> => {
    const tx = boardTransaction.getStore();
    if (!tx) throw new Error("Mission locks require a board transaction");
    const ids = [...new Set(missionIds.filter(Boolean))];
    if (!ids.length) return;
    // The process queue cannot stop another server's delivery. Row locks also
    // block its mission UPDATE, and a delivery that won the lock is visible to
    // the caller's subsequent reads. Sort so overlapping sets lock consistently.
    await tx.query(
      "SELECT id FROM ar_missions WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE",
      [ids],
    );
  },

  snapshot: (projectId?: string | null) =>
    withLock(async () => {
      const sql = await getSql();
      return loadBoard(sql, projectId);
    }),

  /** One locked read of every board in an allow-list. Ids only; caller resolved slugs. */
  snapshotAllowed: (projectIds: string[]) =>
    withLock(async () => {
      const sql = await getSql();
      return loadScopedBoards(sql, projectIds);
    }),

  /**
   * Full client-agent fleet for the operator UI.
   * Includes non-demo agents that:
   *  - belong to any of the allowed boards, or
   *  - have an active API key on an allowed board, or
   *  - have no board membership yet (legacy / just registered).
   * When allowedProjectIds is null/undefined, returns every non-demo agent (unrestricted).
   * When it is [] (signed-in user with zero readable boards), memberships/keys are empty —
   * never treat empty array as unrestricted (that leaked private boards).
   */
  listFleetAgents: (allowedProjectIds?: string[] | null) =>
    withLock(async () => {
      const sql = await getSql();
      // null = unrestricted; Set (possibly empty) = restricted to those board ids
      const allowed =
        allowedProjectIds == null ? null : new Set(allowedProjectIds);

      const rows = (await sql`
        select * from ar_agents
        where coalesce(is_demo, false) = false
        order by name asc
      `) as Record<string, unknown>[];

      const memberships = (await sql`
        select project_id, agent_id from ar_board_agents
      `) as Array<{ project_id: string; agent_id: string }>;

      const keyRows = (await sql`
        select id, project_id, agent_id, key_prefix, key_suffix, last_used_at, revoked_at
        from ar_api_keys
        where agent_id is not null
      `) as Array<Record<string, unknown>>;

      // Board ids only. ar_board_agents.project_id and ar_api_keys.project_id
      // reference ar_projects.id, so a slug is resolved once on the request
      // (lookupProjectId) rather than by reading every project on each poll.
      const byAgent = new Map<string, string[]>();
      for (const m of memberships) {
        const aid = String(m.agent_id);
        const pid = String(m.project_id);
        if (allowed && !allowed.has(pid)) continue;
        const list = byAgent.get(aid) ?? [];
        if (!list.includes(pid)) list.push(pid);
        byAgent.set(aid, list);
      }

      const keyBoards = new Map<string, string[]>();
      const tipsByAgent = new Map<string, AgentKeyTip[]>();
      for (const k of keyRows) {
        const aid = String(k.agent_id);
        const pid = String(k.project_id);
        const revokedAt = ms(k.revoked_at);
        if (allowed && !allowed.has(pid)) continue;
        if (!revokedAt) {
          const list = keyBoards.get(aid) ?? [];
          if (!list.includes(pid)) list.push(pid);
          keyBoards.set(aid, list);
        }
        const prefix = String(k.key_prefix ?? "");
        const suffixRaw =
          k.key_suffix != null && String(k.key_suffix).trim()
            ? String(k.key_suffix).trim()
            : prefix.slice(-6);
        const tip: AgentKeyTip = {
          id: String(k.id),
          projectId: pid,
          prefix,
          suffix: suffixRaw.slice(-6),
          lastUsedAt: ms(k.last_used_at),
          revokedAt,
        };
        const tips = tipsByAgent.get(aid) ?? [];
        tips.push(tip);
        tipsByAgent.set(aid, tips);
      }

      const agentsOnAnyBoard = new Set(memberships.map((m) => String(m.agent_id)));

      return rows
        .map((r) => {
          const agent = rowAgent(r);
          if (agent.isDemo) return null;
          const boards = byAgent.get(agent.id) ?? [];
          const keyPids = keyBoards.get(agent.id) ?? [];
          const orphan = !agentsOnAnyBoard.has(agent.id);
          if (allowed) {
            const visible =
              boards.length > 0 || keyPids.length > 0 || orphan;
            if (!visible) return null;
          }
          // Membership + active key boards both count as "connected" for UI highlight.
          const connected = [...boards];
          for (const pid of keyPids) {
            if (!connected.includes(pid)) connected.push(pid);
          }
          agent.boardIds = connected;
          const tips = (tipsByAgent.get(agent.id) ?? [])
            .filter((t) => !t.revokedAt)
            .sort(
              (a, b) =>
                (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0) ||
                a.prefix.localeCompare(b.prefix),
            );
          agent.keyTips = tips;
          return agent;
        })
        .filter((a): a is Agent => a != null)
        .sort((a, b) => a.name.localeCompare(b.name));
    }),

  getAgentProfile: (agentRef: string, opts?: { allowedProjectIds?: string[] | null }) =>
    withLock(async (): Promise<AgentProfile | null> => {
      const sql = await getSql();
      const ref = agentRef.trim();
      if (!ref) return null;

      const agentRows = (await sql`
        select * from ar_agents
        where id = ${ref} or lower(name) = ${ref.toLowerCase()}
        limit 1
      `) as Record<string, unknown>[];
      if (!agentRows.length) return null;
      const agent = rowAgent(agentRows[0]!);
      if (agent.isDemo) {
        // still allow profile for demos if asked, but fleet hides them
      }

      // null = unrestricted; empty Set = no board access (do not fail open)
      const allowed =
        opts?.allowedProjectIds == null
          ? null
          : new Set(opts.allowedProjectIds);

      const memberships = (await sql`
        select project_id from ar_board_agents where agent_id = ${agent.id}
      `) as Array<{ project_id: string }>;
      agent.boardIds = memberships
        .map((m) => String(m.project_id))
        .filter((id) => !allowed || allowed.has(id));

      const keyRows = (await sql`
        select id, project_id, key_prefix, key_suffix, last_used_at, revoked_at
        from ar_api_keys
        where agent_id = ${agent.id}
        order by created_at desc
      `) as Array<Record<string, unknown>>;
      const keys: AgentKeyTip[] = [];
      for (const k of keyRows) {
        const pid = String(k.project_id);
        if (allowed && !allowed.has(pid)) continue;
        const prefix = String(k.key_prefix ?? "");
        const suffixRaw =
          k.key_suffix != null && String(k.key_suffix).trim()
            ? String(k.key_suffix).trim()
            : prefix.slice(-6);
        keys.push({
          id: String(k.id),
          projectId: pid,
          prefix,
          suffix: suffixRaw.slice(-6),
          lastUsedAt: ms(k.last_used_at),
          revokedAt: ms(k.revoked_at),
        });
      }
      agent.keyTips = keys.filter((k) => !k.revokedAt);

      const missions = (await sql`
        select * from ar_missions
        where claimed_by = ${agent.id}
           or claimed_by = ${agent.name}
           or assignee_id = ${agent.id}
        order by updated_at desc
      `) as Record<string, unknown>[];
      const missionRows = missions
        .map((r) => rowMission(r))
        .filter((m) => !allowed || allowed.has(m.projectId));

      const activeMissions = missionRows
        .filter((m) => !["done"].includes(m.column))
        .map((m) => ({
          id: m.id,
          title: m.title,
          column: m.column,
          projectId: m.projectId,
          priority: m.priority,
          updatedAt: m.updatedAt,
        }));

      const titleById = new Map(missionRows.map((m) => [m.id, m.title]));
      // Also load titles for events that reference other missions
      const eventRows = (await sql`
        select * from ar_events
        where agent_id = ${agent.id}
           or agent_id = ${agent.name}
        order by at desc
        limit 400
      `) as Record<string, unknown>[];
      let events = eventRows
        .map((r) => rowEvent(r))
        .filter((e) => !allowed || !e.projectId || allowed.has(e.projectId));

      const missingMissionIds = [
        ...new Set(
          events
            .map((e) => e.missionId)
            .filter((id): id is string => !!id && !titleById.has(id)),
        ),
      ];
      if (missingMissionIds.length) {
        for (const mid of missingMissionIds.slice(0, 80)) {
          // Never load titles from private boards outside the caller's readable set.
          const mr = (await sql`
            select id, title, project_id from ar_missions where id = ${mid} limit 1
          `) as Array<{ id: string; title: string; project_id: string }>;
          if (!mr[0]) continue;
          const pid = String(mr[0].project_id);
          if (allowed && !allowed.has(pid)) continue;
          titleById.set(String(mr[0].id), String(mr[0].title));
        }
      }
      // Drop activity that points at missions outside readable boards (no title leak).
      if (allowed) {
        events = events.filter((e) => {
          if (e.projectId) return allowed.has(e.projectId);
          if (e.missionId) return titleById.has(e.missionId);
          return true;
        });
      }

      const calls = (await sql`
        select * from ar_calls
        where agent_id = ${agent.id} or agent_id = ${agent.name}
        order by created_at desc
        limit 100
      `) as Record<string, unknown>[];
      const callRows = calls
        .map((r) => rowCall(r))
        .filter((c) => !allowed || !c.projectId || allowed.has(c.projectId));

      function statsForWindow(hours: number): AgentProfileStats {
        const since = Date.now() - hours * 3600_000;
        const inWin = events.filter((e) => e.at >= since);
        const claims = inWin.filter((e) => e.kind === "mission_claimed").length;
        const heartbeats = inWin.filter(
          (e) => e.kind === "heartbeat" || e.kind === "progress",
        ).length;
        const deliveries = inWin.filter((e) => e.kind === "delivery").length;
        const escalations = inWin.filter((e) => e.kind === "escalation").length;
        const releases = inWin.filter((e) => e.kind === "mission_released").length;
        const missionsDone = inWin.filter(
          (e) =>
            e.kind === "delivery" ||
            (e.kind === "mission_moved" &&
              /done|review/i.test(e.message)),
        ).length;
        const openCalls = callRows.filter(
          (c) => !c.resolvedAt && c.createdAt >= since,
        ).length;
        const lastActivityAt =
          inWin.reduce<number | null>((acc, e) => {
            if (acc == null || e.at > acc) return e.at;
            return acc;
          }, null) ??
          (agent.lastHeartbeat >= since ? agent.lastHeartbeat : null);
        return {
          windowHours: hours,
          claims,
          heartbeats,
          deliveries,
          escalations,
          releases,
          missionsDone,
          openCalls,
          activeMissions: activeMissions.length,
          lastActivityAt,
        };
      }

      const recentActivity: AgentProfileActivity[] = events.slice(0, 40).map((e) => ({
        id: e.id,
        kind: e.kind,
        message: e.message,
        at: e.at,
        missionId: e.missionId,
        missionTitle: e.missionId ? titleById.get(e.missionId) ?? null : null,
        projectId: e.projectId ?? null,
      }));

      return {
        agent,
        keys,
        stats24h: statsForWindow(24),
        stats7d: statsForWindow(24 * 7),
        activeMissions,
        recentActivity,
      };
    }),

  /**
   * First-run probe: does this user own any live board?
   *
   * One indexed row (`ar_projects_owner_idx`, migrations/0006). Deliberately not
   * listProjects(): that path upserts every SEED_PROJECTS row under the store
   * lock, which is a write on a page-load read, and it is unbounded.
   */
  userOwnsAnyBoard: (userId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const owner = userId.trim();
      if (!owner) return false;
      const rows = await sql`
        select 1 from ar_projects
        where owner_user_id = ${owner}
          and archived_at is null
        limit 1
      `;
      return rows.length > 0;
    }),

  listProjects: (opts?: {
    ownerUserId?: string | null;
    includeShared?: boolean;
    admin?: boolean;
    /** Include soft-archived boards (default false for rails). */
    includeArchived?: boolean;
  }) =>
    withLock(async () => {
      const sql = await getSql();
      await ensureProjects(sql);
      const owner = opts?.ownerUserId?.trim() || null;
      const admin = opts?.admin === true;
      // Shared (owner-less) boards: admins always; non-admin operators only when
      // SHARED_BOARDS=1 (demo mode). Keeps QA debris out of every signup's rail.
      const includeShared =
        (opts?.includeShared !== false) &&
        (admin || process.env.SHARED_BOARDS === "1");
      const includeArchived = opts?.includeArchived === true;
      let rows: Record<string, unknown>[];
      if (admin || !owner) {
        rows = (
          includeArchived
            ? await sql`select * from ar_projects order by name asc`
            : await sql`
                select * from ar_projects
                where archived_at is null
                order by name asc
              `
        ) as Record<string, unknown>[];
      } else if (includeShared) {
        rows = (
          includeArchived
            ? await sql`
                select * from ar_projects
                where owner_user_id = ${owner} or owner_user_id is null
                order by
                  case when owner_user_id = ${owner} then 0 else 1 end,
                  name asc
              `
            : await sql`
                select * from ar_projects
                where (owner_user_id = ${owner} or owner_user_id is null)
                  and archived_at is null
                order by
                  case when owner_user_id = ${owner} then 0 else 1 end,
                  name asc
              `
        ) as Record<string, unknown>[];
      } else {
        rows = (
          includeArchived
            ? await sql`
                select * from ar_projects
                where owner_user_id = ${owner}
                order by name asc
              `
            : await sql`
                select * from ar_projects
                where owner_user_id = ${owner}
                  and archived_at is null
                order by name asc
              `
        ) as Record<string, unknown>[];
      }
      return rows.map((r) => rowProject(r));
    }),

  createProject: (input: {
    name: string;
    slug?: string;
    description?: string;
    ownerUserId?: string | null;
  }) =>
    withLock(async () => {
      const sql = await getSql();
      const name = input.name.trim();
      if (!name) throw new Error("name required");
      const baseSlug = (input.slug?.trim() || name)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "") || uid("board");
      // Unique slug: append short suffix if taken
      let slug = baseSlug;
      for (let i = 0; i < 8; i++) {
        const hit = await sql`select id from ar_projects where slug = ${slug} limit 1`;
        if (!hit[0]) break;
        slug = `${baseSlug}-${uid("x").slice(-4)}`;
      }
      const pr: Project = {
        id: uid("board"),
        name,
        slug,
        description: (input.description ?? "").trim(),
        ownerUserId: input.ownerUserId ?? null,
        archivedAt: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      await insertProject(sql, pr);
      return pr;
    }),

  getProject: (projectId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = (await sql`
        select * from ar_projects where id = ${projectId} limit 1
      `) as Record<string, unknown>[];
      return rows[0] ? rowProject(rows[0]) : null;
    }),

  /** Load a single mission by id (no board scope). Callers must enforce tenancy. */
  getMission: (missionId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = (await sql`
        select * from ar_missions where id = ${missionId} limit 1
      `) as Record<string, unknown>[];
      return rows[0] ? rowMission(rows[0]) : null;
    }),

  /** API key row metadata for ownership checks (no secret). */
  getApiKeyMeta: (keyId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = (await sql`
        select id, project_id, agent_id, name, revoked_at
        from ar_api_keys
        where id = ${keyId}
        limit 1
      `) as Record<string, unknown>[];
      if (!rows[0]) return null;
      const x = rows[0];
      return {
        id: String(x.id),
        projectId: String(x.project_id),
        agentId: x.agent_id != null ? String(x.agent_id) : null,
        name: String(x.name ?? ""),
        revokedAt: ms(x.revoked_at),
      };
    }),

  /** Resolve board id from id or slug. */
  resolveProjectId: (ref: string) =>
    withLock(async () => {
      const sql = await getSql();
      return lookupProjectId(sql, ref);
    }),

  /**
   * True if agent may create/poll work on this board:
   * membership in ar_board_agents, or an active API key on that board.
   */
  agentCanAccessBoard: (agentId: string, projectId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const mem = (await sql`
        select 1 from ar_board_agents
        where agent_id = ${agentId} and project_id = ${projectId}
        limit 1
      `) as unknown[];
      if (mem[0]) return true;
      const key = (await sql`
        select 1 from ar_api_keys
        where agent_id = ${agentId}
          and project_id = ${projectId}
          and revoked_at is null
        limit 1
      `) as unknown[];
      return Boolean(key[0]);
    }),

  /** Idempotent board membership for an existing agent. */
  grantBoardAccess: (agentId: string, projectId: string) =>
    withLock(async () => {
      const sql = await getSql();
      await ensureBoardAgent(sql, projectId, agentId);
      return true;
    }),

  /** Remove board membership (does not revoke API keys). */
  revokeBoardAccess: (agentId: string, projectId: string) =>
    withLock(async () => {
      const sql = await getSql();
      await sql`
        delete from ar_board_agents
        where agent_id = ${agentId} and project_id = ${projectId}
      `;
      return true;
    }),

  /** Platform admin: all boards with owner email + counts. */
  listPlatformBoards: (opts?: { includeArchived?: boolean }) =>
    withLock(async () => {
      const sql = await getSql();
      const includeArchived = opts?.includeArchived === true;
      const boards = (
        includeArchived
          ? await sql`select * from ar_projects order by name asc`
          : await sql`
              select * from ar_projects
              where archived_at is null
              order by name asc
            `
      ) as Record<string, unknown>[];
      const users = (await sql`
        select id, name, email from "user"
      `) as Array<Record<string, unknown>>;
      const userMap = new Map(
        users.map((u) => [
          String(u.id),
          {
            name: u.name != null ? String(u.name) : "",
            email: u.email != null ? String(u.email) : null,
          },
        ]),
      );
      const missionCounts = (await sql`
        select project_id, count(*)::int as n,
          count(*) filter (where column_id = 'running')::int as running,
          count(*) filter (where column_id = 'ready')::int as ready
        from ar_missions
        group by project_id
      `) as Array<Record<string, unknown>>;
      const mc = new Map(
        missionCounts.map((r) => [
          String(r.project_id),
          {
            missions: Number(r.n ?? 0),
            running: Number(r.running ?? 0),
            ready: Number(r.ready ?? 0),
          },
        ]),
      );
      const agentCounts = (await sql`
        select project_id, count(*)::int as n from ar_board_agents group by project_id
      `) as Array<{ project_id: string; n: number }>;
      const ac = new Map(agentCounts.map((r) => [String(r.project_id), Number(r.n)]));
      return boards.map((r) => {
        const pr = rowProject(r);
        const owner = pr.ownerUserId ? userMap.get(pr.ownerUserId) : null;
        const counts = mc.get(pr.id) ?? { missions: 0, running: 0, ready: 0 };
        return {
          id: pr.id,
          name: pr.name,
          slug: pr.slug,
          description: pr.description,
          ownerUserId: pr.ownerUserId,
          ownerName: owner?.name ?? null,
          ownerEmail: owner?.email ?? null,
          archivedAt: pr.archivedAt ?? null,
          createdAt: pr.createdAt,
          updatedAt: pr.updatedAt,
          missionCount: counts.missions,
          runningCount: counts.running,
          readyCount: counts.ready,
          agentCount: ac.get(pr.id) ?? 0,
          shared: !pr.ownerUserId,
        };
      });
    }),

  /** Platform admin: agent fleet + key health. */
  listPlatformAgents: () =>
    withLock(async () => {
      const sql = await getSql();
      const agents = (await sql`
        select * from ar_agents
        where coalesce(is_demo, false) = false
        order by name asc
      `) as Record<string, unknown>[];
      const memberships = (await sql`
        select agent_id, project_id from ar_board_agents
      `) as Array<{ agent_id: string; project_id: string }>;
      const byAgent = new Map<string, string[]>();
      for (const m of memberships) {
        const list = byAgent.get(String(m.agent_id)) ?? [];
        list.push(String(m.project_id));
        byAgent.set(String(m.agent_id), list);
      }
      const keys = (await sql`
        select id, agent_id, project_id, key_prefix, key_suffix, created_at, revoked_at, last_used_at, key_ciphertext
        from ar_api_keys
        where agent_id is not null
        order by created_at desc
      `) as Array<Record<string, unknown>>;
      const keysByAgent = new Map<string, Array<Record<string, unknown>>>();
      for (const k of keys) {
        const aid = String(k.agent_id);
        const list = keysByAgent.get(aid) ?? [];
        list.push(k);
        keysByAgent.set(aid, list);
      }
      return agents.map((r) => {
        const a = rowAgent(r);
        const boards = byAgent.get(a.id) ?? [];
        const klist = keysByAgent.get(a.id) ?? [];
        const active = klist.filter((k) => !ms(k.revoked_at));
        const lastKeyUse = active.reduce<number | null>((acc, k) => {
          const t = ms(k.last_used_at);
          if (t == null) return acc;
          if (acc == null || t > acc) return t;
          return acc;
        }, null);
        const orphan = boards.length === 0 && active.length === 0;
        return {
          id: a.id,
          name: a.name,
          harness: a.harness,
          role: a.role,
          status: a.status,
          lastHeartbeat: a.lastHeartbeat,
          currentMissionId: a.currentMissionId,
          boardIds: boards,
          boardCount: boards.length,
          activeKeyCount: active.length,
          totalKeyCount: klist.length,
          revealableKeyCount: active.filter((k) => Boolean(k.key_ciphertext)).length,
          lastKeyUseAt: lastKeyUse,
          orphan,
          keys: active.slice(0, 8).map((k) => ({
            id: String(k.id),
            projectId: String(k.project_id),
            keyPrefix: String(k.key_prefix ?? ""),
            keySuffix: String(k.key_suffix ?? "").slice(-6),
            revealable: Boolean(k.key_ciphertext),
            createdAt: ms(k.created_at),
            lastUsedAt: ms(k.last_used_at),
          })),
        };
      });
    }),

  transferBoardOwnership: (boardId: string, newOwnerUserId: string | null) =>
    withLock(async () => {
      const sql = await getSql();
      const now = Date.now();
      await sql`
        update ar_projects
        set owner_user_id = ${newOwnerUserId}, updated_at = ${ts(now)}
        where id = ${boardId}
      `;
      const rows = (await sql`
        select * from ar_projects where id = ${boardId} limit 1
      `) as Record<string, unknown>[];
      return rows[0] ? rowProject(rows[0]) : null;
    }),

  bulkMoveMissions: (
    missionIds: string[],
    column: MissionColumn,
    actor = "operator",
  ) =>
    withLock(async () => {
      const sql = await getSql();
      let moved = 0;
      for (const id of missionIds) {
        const rows = await sql`select * from ar_missions where id = ${id} limit 1`;
        if (!rows[0]) continue;
        const m = rowMission(rows[0] as Record<string, unknown>);
        if (m.column === column) continue;
        const next: Mission = { ...m, column, updatedAt: Date.now() };
        await insertMission(sql, next);
        await insertEvent(sql, {
          id: uid("ev"),
          missionId: id,
          agentId: null,
          projectId: m.projectId,
          kind: "mission_moved",
          message: `Moved ${m.column} → ${column} · ${m.title}`,
          at: Date.now(),
          meta: { actor, bulk: "1" },
        });
        await insertHistory(sql, {
          id: uid("hist"),
          missionId: id,
          projectId: m.projectId,
          actorId: actor,
          actorName: actor,
          actorKind: "operator",
          fromColumn: m.column,
          toColumn: column,
          at: Date.now(),
          note: "bulk accept",
        });
        moved++;
      }
      return { moved, column };
    }),

  /** Platform admin: list human accounts + roles + board counts. */
  listPlatformUsers: () =>
    withLock(async () => {
      const sql = await getSql();
      const users = (await sql`
        select id, name, email, "emailVerified", "createdAt", "updatedAt"
        from "user"
        order by "createdAt" desc
        limit 500
      `) as Array<Record<string, unknown>>;
      const roles = (await sql`
        select user_id, email, role from ar_operator_roles
      `) as Array<Record<string, unknown>>;
      const roleByUser = new Map<string, string>();
      const roleByEmail = new Map<string, string>();
      for (const r of roles) {
        if (r.user_id != null) roleByUser.set(String(r.user_id), String(r.role));
        if (r.email != null) roleByEmail.set(String(r.email).toLowerCase(), String(r.role));
      }
      const boardCounts = (await sql`
        select owner_user_id as uid, count(*)::int as n
        from ar_projects
        where owner_user_id is not null
          and archived_at is null
        group by owner_user_id
      `) as Array<{ uid: string; n: number }>;
      const boardsByOwner = new Map(boardCounts.map((r) => [String(r.uid), Number(r.n)]));
      const flags = (await sql`
        select user_id, disabled_at, disabled_reason from ar_user_admin
      `) as Array<Record<string, unknown>>;
      const flagByUser = new Map(
        flags.map((f) => [
          String(f.user_id),
          {
            disabledAt: ms(f.disabled_at),
            disabledReason:
              f.disabled_reason != null ? String(f.disabled_reason) : null,
          },
        ]),
      );
      return users.map((u) => {
        const id = String(u.id);
        const email = u.email != null ? String(u.email) : null;
        const role =
          roleByUser.get(id) ??
          (email ? roleByEmail.get(email.toLowerCase()) : null) ??
          null;
        const flag = flagByUser.get(id);
        return {
          id,
          name: u.name != null ? String(u.name) : "",
          email,
          emailVerified: Boolean(u.emailVerified),
          createdAt: ms(u.createdAt) ?? Date.now(),
          updatedAt: ms(u.updatedAt) ?? Date.now(),
          role,
          boardCount: boardsByOwner.get(id) ?? 0,
          disabled: Boolean(flag?.disabledAt),
          disabledAt: flag?.disabledAt ?? null,
          disabledReason: flag?.disabledReason ?? null,
        };
      });
    }),

  /** True when platform admin has disabled this account. */
  isUserDisabled: (userId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = (await sql`
        select disabled_at from ar_user_admin
        where user_id = ${userId} and disabled_at is not null
        limit 1
      `) as Array<{ disabled_at: unknown }>;
      return Boolean(rows[0]);
    }),

  setUserDisabled: (input: {
    userId: string;
    disabled: boolean;
    reason?: string | null;
  }) =>
    withLock(async () => {
      const sql = await getSql();
      const uid = input.userId.trim();
      if (!uid) throw new Error("userId required");
      if (input.disabled) {
        await sql`
          insert into ar_user_admin (user_id, disabled_at, disabled_reason, updated_at)
          values (${uid}, now(), ${input.reason?.trim() || null}, now())
          on conflict (user_id) do update set
            disabled_at = now(),
            disabled_reason = excluded.disabled_reason,
            updated_at = now()
        `;
        // Kill active sessions so a disabled user cannot keep using a cached cookie.
        await sql`delete from "session" where "userId" = ${uid}`;
      } else {
        await sql`
          insert into ar_user_admin (user_id, disabled_at, disabled_reason, updated_at)
          values (${uid}, null, null, now())
          on conflict (user_id) do update set
            disabled_at = null,
            disabled_reason = null,
            updated_at = now()
        `;
      }
      return { userId: uid, disabled: input.disabled };
    }),

  /**
   * Create a human operator account (email/password) for invite flows.
   * Uses Better Auth-compatible password hash on the credential account row.
   */
  adminCreateUser: (input: {
    email: string;
    name?: string;
    password: string;
    role?: string;
    emailVerified?: boolean;
  }) =>
    withLock(async () => {
      const sql = await getSql();
      const email = input.email.trim().toLowerCase();
      if (!email || !email.includes("@")) throw new Error("valid email required");
      if (!input.password || input.password.length < 8) {
        throw new Error("password must be at least 8 characters");
      }
      const existing = (await sql`
        select id from "user" where lower(email) = ${email} limit 1
      `) as Array<{ id: string }>;
      if (existing[0]) throw new Error("user already exists");

      const { hashPassword } = await import("better-auth/crypto");
      const passwordHash = await hashPassword(input.password);
      const userId = uid("usr");
      const name = (input.name?.trim() || email.split("@")[0] || "operator").slice(0, 120);
      const verified = input.emailVerified !== false;
      await sql`
        insert into "user" (id, name, email, "emailVerified", "createdAt", "updatedAt")
        values (${userId}, ${name}, ${email}, ${verified}, now(), now())
      `;
      const accountId = uid("acc");
      await sql`
        insert into "account" (
          id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt"
        )
        values (
          ${accountId}, ${email}, 'credential', ${userId}, ${passwordHash}, now(), now()
        )
      `;
      const role = (input.role?.trim() || "operator") as string;
      if (role === "viewer" || role === "operator" || role === "admin") {
        await sql`
          insert into ar_operator_roles (user_id, email, role, updated_at)
          values (${userId}, ${email}, ${role}, now())
          on conflict (user_id) do update set
            email = excluded.email,
            role = excluded.role,
            updated_at = now()
        `;
      }
      return { id: userId, name, email, role };
    }),

  adminResetUserPassword: (input: { userId: string; password: string }) =>
    withLock(async () => {
      const sql = await getSql();
      const uidIn = input.userId.trim();
      if (!uidIn) throw new Error("userId required");
      if (!input.password || input.password.length < 8) {
        throw new Error("password must be at least 8 characters");
      }
      const users = (await sql`
        select id, email from "user" where id = ${uidIn} limit 1
      `) as Array<{ id: string; email: string }>;
      if (!users[0]) throw new Error("user not found");
      const { hashPassword } = await import("better-auth/crypto");
      const passwordHash = await hashPassword(input.password);
      const email = String(users[0].email);
      const accounts = (await sql`
        select id from "account"
        where "userId" = ${uidIn} and "providerId" = 'credential'
        limit 1
      `) as Array<{ id: string }>;
      if (accounts[0]) {
        await sql`
          update "account"
          set password = ${passwordHash}, "updatedAt" = now()
          where id = ${accounts[0].id}
        `;
      } else {
        await sql`
          insert into "account" (
            id, "accountId", "providerId", "userId", password, "createdAt", "updatedAt"
          )
          values (
            ${uid("acc")}, ${email}, 'credential', ${uidIn}, ${passwordHash}, now(), now()
          )
        `;
      }
      // Force re-login after password reset
      await sql`delete from "session" where "userId" = ${uidIn}`;
      return { userId: uidIn, email };
    }),

  /** Platform admin: aggregate usage/velocity (no private mission bodies). */
  platformUsage: (rangeDays = 7) =>
    withLock(async () => {
      const sql = await getSql();
      const days = Math.max(1, Math.min(90, rangeDays));
      const since = Date.now() - days * 86_400_000;
      const sinceTs = ts(since);

      const byOwner = (await sql`
        select
          p.owner_user_id as owner_id,
          count(distinct p.id)::int as boards,
          count(m.id)::int as missions,
          count(*) filter (where m.column_id = 'done')::int as done,
          count(*) filter (where m.column_id = 'running')::int as running,
          count(*) filter (where m.column_id = 'ready')::int as ready,
          count(*) filter (where m.column_id = 'needs_human')::int as needs_human,
          max(m.updated_at) as last_mission_at
        from ar_projects p
        left join ar_missions m
          on m.project_id = p.id
          and m.updated_at >= ${sinceTs}
        where p.owner_user_id is not null
          and p.archived_at is null
        group by p.owner_user_id
        order by count(m.id) desc nulls last
        limit 200
      `) as Array<Record<string, unknown>>;

      const users = (await sql`
        select id, name, email from "user"
      `) as Array<Record<string, unknown>>;
      const userMap = new Map(
        users.map((u) => [
          String(u.id),
          {
            name: u.name != null ? String(u.name) : "",
            email: u.email != null ? String(u.email) : null,
          },
        ]),
      );

      const byAgent = (await sql`
        select
          a.id as agent_id,
          a.name as agent_name,
          a.status,
          a.last_heartbeat,
          count(*) filter (where e.kind ilike '%claim%')::int as claims,
          count(*) filter (where e.kind ilike '%heartbeat%' or e.kind ilike '%progress%')::int as heartbeats,
          count(*) filter (where e.kind ilike '%deliver%')::int as deliveries,
          count(*) filter (where e.kind ilike '%escalat%' or e.kind ilike '%human%')::int as escalations,
          max(e.at) as last_event_at
        from ar_agents a
        left join ar_events e
          on e.agent_id = a.id
          and e.at >= ${sinceTs}
        where coalesce(a.is_demo, false) = false
        group by a.id, a.name, a.status, a.last_heartbeat
        order by count(e.id) desc nulls last
        limit 200
      `) as Array<Record<string, unknown>>;

      const memberships = (await sql`
        select agent_id, count(*)::int as n from ar_board_agents group by agent_id
      `) as Array<{ agent_id: string; n: number }>;
      const memMap = new Map(memberships.map((r) => [String(r.agent_id), Number(r.n)]));

      const totals = (await sql`
        select
          count(*)::int as missions,
          count(*) filter (where column_id = 'done')::int as done,
          count(*) filter (where column_id = 'running')::int as running,
          count(*) filter (where column_id = 'ready')::int as ready,
          count(*) filter (where column_id = 'needs_human')::int as needs_human
        from ar_missions
        where updated_at >= ${sinceTs}
      `) as Array<Record<string, unknown>>;

      return {
        rangeDays: days,
        since,
        totals: {
          missions: Number(totals[0]?.missions ?? 0),
          done: Number(totals[0]?.done ?? 0),
          running: Number(totals[0]?.running ?? 0),
          ready: Number(totals[0]?.ready ?? 0),
          needsHuman: Number(totals[0]?.needs_human ?? 0),
        },
        users: byOwner.map((r) => {
          const ownerId = r.owner_id != null ? String(r.owner_id) : "";
          const u = userMap.get(ownerId);
          return {
            userId: ownerId,
            name: u?.name ?? "",
            email: u?.email ?? null,
            boards: Number(r.boards ?? 0),
            missions: Number(r.missions ?? 0),
            done: Number(r.done ?? 0),
            running: Number(r.running ?? 0),
            ready: Number(r.ready ?? 0),
            needsHuman: Number(r.needs_human ?? 0),
            lastMissionAt: ms(r.last_mission_at),
          };
        }),
        agents: byAgent.map((r) => ({
          agentId: String(r.agent_id),
          name: String(r.agent_name ?? ""),
          status: String(r.status ?? "offline"),
          lastHeartbeat: ms(r.last_heartbeat),
          boardCount: memMap.get(String(r.agent_id)) ?? 0,
          claims: Number(r.claims ?? 0),
          heartbeats: Number(r.heartbeats ?? 0),
          deliveries: Number(r.deliveries ?? 0),
          escalations: Number(r.escalations ?? 0),
          lastEventAt: ms(r.last_event_at),
        })),
      };
    }),

  archiveProject: (projectId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const now = Date.now();
      await sql`
        update ar_projects
        set archived_at = ${ts(now)}, updated_at = ${ts(now)}
        where id = ${projectId}
      `;
      const rows = (await sql`
        select * from ar_projects where id = ${projectId} limit 1
      `) as Record<string, unknown>[];
      return rows[0] ? rowProject(rows[0]) : null;
    }),

  unarchiveProject: (projectId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const now = Date.now();
      await sql`
        update ar_projects
        set archived_at = null, updated_at = ${ts(now)}
        where id = ${projectId}
      `;
      const rows = (await sql`
        select * from ar_projects where id = ${projectId} limit 1
      `) as Record<string, unknown>[];
      return rows[0] ? rowProject(rows[0]) : null;
    }),

  /**
   * Hard-delete a board and its scoped data (missions, events, calls, history,
   * keys, settings, memberships). Shared seed boards (no owner) refuse unless force.
   */
  deleteProject: (projectId: string, opts?: { force?: boolean }) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = (await sql`
        select * from ar_projects where id = ${projectId} limit 1
      `) as Record<string, unknown>[];
      if (!rows[0]) throw new Error("board not found");
      const pr = rowProject(rows[0]);
      if (
        !opts?.force &&
        (pr.id === "proj_default" || pr.id === "proj_platform" || !pr.ownerUserId)
      ) {
        throw new Error("Cannot delete shared/demo boards — archive instead");
      }

      // Scoped cleanup (order respects FKs where present)
      await sql`delete from ar_mission_history where project_id = ${projectId}`;
      await sql`delete from ar_events where project_id = ${projectId}`;
      await sql`delete from ar_calls where project_id = ${projectId}`;
      await sql`delete from ar_missions where project_id = ${projectId}`;
      await sql`delete from ar_api_keys where project_id = ${projectId}`;
      await sql`delete from ar_project_settings where project_id = ${projectId}`;
      await sql`delete from ar_board_agents where project_id = ${projectId}`;
      await sql`delete from ar_projects where id = ${projectId}`;
      return { id: projectId, name: pr.name };
    }),

  poll: (opts: Parameters<typeof engine.pollMissions>[1]) =>
    withLock(async () => {
      const sql = await getSql();
      const rawProject = opts?.projectId?.trim();
      let projectId = rawProject || undefined;
      if (rawProject) {
        const resolved = await lookupProjectId(sql, rawProject);
        // Unknown slug/id → empty board (do not fall open to all missions)
        if (!resolved) {
          return engine.pollMissions(
            { agents: [], missions: [], events: [], calls: [] },
            { ...opts, projectId: rawProject },
          );
        }
        projectId = resolved;
      }
      // Lazy sweep: demote claims with no heartbeat clock for >6h on running
      // missions (configurable via STALE_CLAIM_RELEASE_HOURS; 0 disables).
      //
      // It DEMOTES to inbox — it must never "release in place". The old version
      // only nulled claimed_by/claimed_at and left column_id='running' and
      // last_heartbeat intact, which stranded 22 missions for 14 months: the
      // classifier saw a stale heartbeat instead of an unowned card, and
      // nothing ever moved the card where a human or agent would see it.
      //
      // The clock is greatest(lastHeartbeat, claimed_at, updated_at) — the same
      // shape as effectiveHeartbeatAt(), plus updated_at. updated_at is NOT NULL
      // and touchMission bumps it on *every* mutation (claim, heartbeat, move,
      // comment, unclaim), so it is the one clock a human gesture also sets:
      // an operator dragging an old card into Running, or replying to a call
      // that returns one, keeps its 6h instead of being snapped back to Inbox on
      // the next poll. `sustained` cards are exempt (see DEFAULT_STALE_POLICY).
      //
      // There is deliberately NO `claimed_by is not null` filter. Unclaim is a
      // published verb (/api/agent/missions/{id}/unclaim) and it leaves the card
      // on running with claimed_by null (board-engine.ts) — i.e. it manufactures
      // exactly the orphan this sweep exists to clear. Filtering on the owner
      // made that dead end reachable from a supported endpoint.
      const staleHours = Number(process.env.STALE_CLAIM_RELEASE_HOURS ?? "6");
      if (staleHours > 0) {
        const now = Date.now();
        const cutoff = new Date(now - staleHours * 3600_000);
        await sql`
          with stranded as (
            select id, project_id, last_heartbeat, claimed_at, updated_at
              from ar_missions
             where column_id = 'running'
               -- tags is NOT NULL DEFAULT '[]', but a malformed legacy value must
               -- not 500 the poll: treat a non-array as "no tags" (i.e. sweepable)
               and not exists (
                     select 1 from jsonb_array_elements_text(
                       case when jsonb_typeof(tags) = 'array' then tags else '[]'::jsonb end
                     ) t
                      where lower(t) = 'sustained'
                   )
               and greatest(last_heartbeat, claimed_at, updated_at) < ${cutoff}
          ), moved as (
            update ar_missions m
               set column_id = 'inbox',
                   claimed_by = null,
                   claimed_at = null,
                   last_heartbeat = null,
                   updated_at = ${ts(now)}
              from stranded s
             where m.id = s.id
               -- Re-check against the row actually being written. The CTE reads
               -- the statement's snapshot, but a concurrent heartbeat/claim makes
               -- the UPDATE re-read the row, and a join on id alone would demote
               -- a card an agent woke up on in the same window.
               and m.column_id = 'running'
               and greatest(m.last_heartbeat, m.claimed_at, m.updated_at) < ${cutoff}
            returning m.id, m.project_id, s.last_heartbeat, s.claimed_at, s.updated_at
          ), hist as (
            insert into ar_mission_history (
              id, mission_id, project_id, actor_id, actor_name, actor_kind,
              from_column, to_column, at, note, meta
            )
            select 'hist_sweep_' || md5(id || ':' || to_char(now(), 'YYYYMMDDHH24MISSUS')),
                   id, project_id, null, 'stale-claim-sweep', 'system',
                   'running', 'inbox', ${ts(now)},
                   'released-by-stale-sweep',
                   jsonb_build_object('lastHeartbeat', last_heartbeat, 'claimedAt', claimed_at, 'updatedAt', updated_at)
              from moved
            on conflict (id) do nothing
            returning id
          )
          insert into ar_events (id, mission_id, agent_id, project_id, kind, message, at, meta)
          select 'ev_sweep_' || md5(id || ':' || to_char(now(), 'YYYYMMDDHH24MISSUS')),
                 id, null, project_id, 'mission_released',
                 ${`Stale claim released — back to inbox after no heartbeat for ${staleHours}h`},
                 ${ts(now)},
                 jsonb_build_object('sweep', 'stale-claim')
            from moved
          on conflict (id) do nothing
        `;
      }
      const board = await loadBoard(sql, projectId ?? null);
      return engine.pollMissions(board, { ...opts, projectId });
    }),

  claim: (missionId: string, agent: string) =>
    withLock(async () => {
      const sql = await getSql();
      // Full agent set so claim can resolve / auto-register clients
      const before = await loadBoard(sql, null);
      const result = engine.claimMission(before, missionId, agent);
      if (!result.ok) return result;
      const hist = collectHistory(before, result.board, {
        id: result.data.agent.id,
        name: result.data.agent.name,
        kind: "agent",
      }, "claim");
      await persistBoard(sql, before, result.board, hist);
      const m = result.board.missions.find((x) => x.id === missionId);
      if (m?.projectId) {
        await ensureBoardAgent(sql, m.projectId, result.data.agent.id);
      }
      return result;
    }),

  unclaim: (
    missionId: string,
    agent: string,
    opts?: { force?: boolean; note?: string },
  ) =>
    applyEngine(
      (b) => engine.unclaimMission(b, missionId, agent, opts),
      agent,
      "agent",
      opts?.note,
    ),

  comment: (missionId: string, agent: string, note: string) =>
    applyEngine(
      (b) => engine.commentMission(b, missionId, agent, note),
      agent,
      "agent",
      note,
    ),

  heartbeat: (missionId: string, agent: string, note?: string) =>
    applyEngine(
      (b) => engine.heartbeatMission(b, missionId, agent, note),
      agent,
      "agent",
      note,
    ),

  escalate: (missionId: string, agent: string, question: string) =>
    applyEngine(
      (b) => engine.escalateMission(b, missionId, agent, question),
      agent,
      "agent",
      question,
    ),

  deliver: (
    missionId: string,
    agent: string,
    summary: string,
    artifacts?: string[],
    usage?: import("./types").MissionUsage | null,
  ) =>
    applyEngine(
      (b) => engine.deliverMission(b, missionId, agent, summary, artifacts, usage),
      agent,
      "agent",
      summary,
    ),

  updateMissionFields: (
    missionId: string,
    patch: Partial<{
      title: string;
      objective: string;
      context: string;
      constraints: string;
      acceptance: string;
      priority: Priority;
      tags: string[];
    }>,
  ) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = await sql`select * from ar_missions where id = ${missionId} limit 1`;
      if (!rows[0]) {
        return {
          ok: false as const,
          status: 404,
          error: "mission not found",
          code: "mission_not_found",
        };
      }
      const m = rowMission(rows[0] as Record<string, unknown>);
      const next: Mission = {
        ...m,
        title: patch.title !== undefined ? patch.title.trim() : m.title,
        objective: patch.objective !== undefined ? patch.objective.trim() : m.objective,
        context: patch.context !== undefined ? patch.context.trim() : m.context,
        constraints:
          patch.constraints !== undefined ? patch.constraints.trim() : m.constraints,
        acceptance:
          patch.acceptance !== undefined ? patch.acceptance.trim() : m.acceptance,
        priority: patch.priority ?? m.priority,
        tags: patch.tags ?? m.tags,
        updatedAt: Date.now(),
      };
      await insertMission(sql, next);
      await insertEvent(sql, {
        id: uid("ev"),
        missionId,
        agentId: null,
        projectId: next.projectId,
        kind: "note",
        message: `Mission updated · ${next.title}`,
        at: Date.now(),
      });
      return { ok: true as const, mission: engine.missionSummary(next) };
    }),

  moveMissionToProject: (missionId: string, targetProjectId: string, actor = "operator") =>
    withLock(async () => {
      const sql = await getSql();
      const rows = await sql`select * from ar_missions where id = ${missionId} limit 1`;
      if (!rows[0]) {
        return {
          ok: false as const,
          status: 404,
          error: "mission not found",
          code: "mission_not_found",
        };
      }
      const m = rowMission(rows[0] as Record<string, unknown>);
      if (m.projectId === targetProjectId) {
        return { ok: true as const, mission: engine.missionSummary(m) };
      }
      const board = await sql`select id from ar_projects where id = ${targetProjectId} limit 1`;
      if (!board[0]) {
        return {
          ok: false as const,
          status: 404,
          error: "board not found",
          code: "board_not_found",
        };
      }
      const from = m.projectId;
      const next: Mission = { ...m, projectId: targetProjectId, updatedAt: Date.now() };
      await insertMission(sql, next);
      await sql`update ar_events set project_id = ${targetProjectId} where mission_id = ${missionId}`;
      await sql`update ar_calls set project_id = ${targetProjectId} where mission_id = ${missionId}`;
      await sql`update ar_mission_history set project_id = ${targetProjectId} where mission_id = ${missionId}`;
      await insertEvent(sql, {
        id: uid("ev"),
        missionId,
        agentId: null,
        projectId: targetProjectId,
        kind: "mission_moved",
        message: `Moved board ${from} → ${targetProjectId} · ${m.title}`,
        at: Date.now(),
        meta: { from_project: from, to_project: targetProjectId, actor },
      });
      await insertHistory(
        sql,
        historyEntry({
          missionId,
          projectId: targetProjectId,
          actorId: actor,
          actorName: actor,
          actorKind: "operator",
          from: m.column,
          to: m.column,
          note: `board ${from} → ${targetProjectId}`,
        }),
      );
      return { ok: true as const, mission: engine.missionSummary(next) };
    }),

  reply: (callId: string, reply: string, operator = "operator") =>
    applyEngine((b) => engine.replyToCall(b, callId, reply), operator, "operator", reply),

  registerAgent: (
    input: Parameters<typeof engine.registerAgent>[1] & { projectId?: string | null },
  ) =>
    withLock(async () => {
      const sql = await getSql();
      const rawProject = input.projectId?.trim();
      let projectId: string | null = null;
      if (rawProject) {
        // Resolve before any write. An unknown id or slug used to skip
        // membership and still return success, so the agent looked registered
        // and then counted as zero on every board.
        projectId = await lookupProjectId(sql, rawProject);
        if (!projectId) {
          return {
            ok: false as const,
            status: 404,
            error: `Unknown board "${rawProject}"`,
            code: "not_found",
          };
        }
      }
      // Full agent list for uniqueness check
      const board = await loadBoard(sql, null);
      const result = engine.registerAgent(board, input);
      if (!result.ok) return result;
      const hist = collectHistory(board, result.board, {
        id: input.name,
        name: input.name,
        kind: "operator",
      }, "register agent");
      await persistBoard(sql, board, result.board, hist);
      if (projectId) await ensureBoardAgent(sql, projectId, result.data.agent.id);
      return result;
    }),

  updateAgent: (
    agentRef: string,
    patch: {
      role?: string;
      skills?: string[];
      status?: import("./types").AgentStatus;
      harness?: import("./types").HarnessKind;
      notes?: string;
    },
  ) =>
    withLock(async () => {
      const sql = await getSql();
      const board = await loadBoard(sql, null);
      const result = engine.updateAgent(board, agentRef, patch);
      if (!result.ok) return result;
      const hist = collectHistory(board, result.board, {
        id: "operator",
        name: "operator",
        kind: "operator",
      }, "update agent");
      await persistBoard(sql, board, result.board, hist);
      return result;
    }),

  /**
   * POST /missions/:id/lane — the P3 write path.
   * `actor` is resolved server-side (session → human, agent key → agent); it is
   * never read from the request body.
   */
  setMissionLane: (
    missionId: string,
    input: {
      lane: string;
      lane_authority?: string | null;
      evidence_type?: string | null;
      evidence_ref?: string | null;
      check_result?: string | null;
      check_output?: string | null;
      evidence_missing?: string | null;
      note?: string;
    },
    actor: { id: string; kind: LaneActorKind; name?: string },
  ) =>
    withLock(async () => {
      const sql = await getSql();
      const row = await laneTargetRow(sql, missionId);
      if (!row) {
        return {
          ok: false as const,
          status: 404,
          error: "mission not found",
          code: "mission_not_found",
        };
      }
      return writeLane(
        sql,
        row,
        {
          lane: input.lane,
          lane_authority: input.lane_authority,
          evidence_type: input.evidence_type,
          evidence_ref: input.evidence_ref,
          check_result: input.check_result,
          check_output: input.check_output,
          evidence_missing: input.evidence_missing,
        },
        actor,
        { note: input.note },
      );
    }),

  moveMission: async (
    missionId: string,
    column: MissionColumn,
    actor = "operator",
    actorKind: LaneActorKind = "human",
  ) => {
    // Running requires a claim: an unclaimed mission in Running breaks the
    // claim/heartbeat model and hides work that no one owns.
    if (column === "running") {
      const sql = await getSql();
      const rows = (await sql`select claimed_by from ar_missions where id = ${missionId} limit 1`) as Array<{ claimed_by: unknown }>;
      const claimedBy = rows[0]?.claimed_by != null ? String(rows[0].claimed_by) : null;
      if (!claimedBy) {
        return {
          ok: false as const,
          status: 422,
          error: "Cannot move to Running without a claim; claim the mission first",
          code: "unclaimed_running",
          data: { mission_id: missionId },
        } as unknown as EngineResult<{ mission: ReturnType<typeof engine.missionSummary> }>;
      }
    }
    // P3 pre-check — a move may not create a lane violation on an enforced
    // board. Evaluated on the row this move would produce, before the engine
    // runs, so a bad agent move is a 422 instead of a board that reads dirty
    // afterwards. Humans are exempt (server-side principal) and instead get
    // the transition recorded; `→ done` is coerced below, never closed.
    if (actorKind !== "human" || column === "done") {
      const verdict = await withLock(async () => {
        const sql = await getSql();
        const row = await laneTargetRow(sql, missionId);
        if (!row) return { ok: true as const };
        if (!laneEnforceActive(row.lanes_enforce as boolean, process.env)) {
          return { ok: true as const };
        }
        const current = laneRowOf(row);
        // `→ done` without an evidence/closed lane is the coercion case, not a
        // rejection: coerceDoneLane stamps evidence/unverified after the move.
        if (column === "done" && current.lane !== "evidence" && current.lane !== "closed") {
          return { ok: true as const };
        }
        const violations = laneWriteViolations({
          current,
          next: { ...current, column_id: column },
          actorKind,
        });
        if (violations.length === 0 || actorKind === "human") return { ok: true as const };
        return {
          ok: false as const,
          status: 422,
          error: `lane_violation: ${describeViolations(violations)}`,
          code: "lane_violation",
          data: {
            enforce_active: true,
            lane: current.lane,
            requested_column: column,
            violations,
          },
        };
      });
      if (!verdict.ok) {
        return verdict as unknown as EngineResult<{ mission: ReturnType<typeof engine.missionSummary> }>;
      }
    }
    const result = await applyEngine(
      (b) => {
        const mission = b.missions.find((m) => m.id === missionId);
        if (!mission) {
          return { ok: false, status: 404, error: `Unknown mission: ${missionId}`, code: "mission_not_found" };
        }
        if (mission.column === column) {
          return { ok: true, board: b, data: { mission: engine.missionSummary(mission) } };
        }
        const nextMissions = b.missions.map((m) =>
          m.id === missionId
            ? {
                ...m,
                column,
                updatedAt: Date.now(),
                ...(column === "ready"
                  ? { claimedBy: null, claimedAt: null }
                  : {}),
              }
            : m,
        );
        const ev = {
            id: uid("ev"),
            at: Date.now(),
            missionId,
            agentId: null as string | null,
            kind: "mission_moved" as const,
            message: `Moved to ${column.replace("_", " ")}: ${mission.title}`,
            meta: { from: mission.column, to: column, actor },
          };
        const events = [ev, ...b.events].slice(0, 200);
        const board = { ...b, missions: nextMissions, events };
        const updated = board.missions.find((m) => m.id === missionId)!;
        return { ok: true, board, data: { mission: engine.missionSummary(updated) } };
      },
      actor,
      actorKind === "human" ? "operator" : "agent",
      `move → ${column}`,
    );
    // P3: done requires an evidence/closed lane. Coerce (never close) when this
    // board is enforced; a coercion failure must not undo the move.
    if (result.ok && column === "done") {
      try {
        await coerceDoneLane(missionId, { id: actor, kind: actorKind, name: actor });
      } catch (e) {
        console.error("[lane] done-coercion failed", missionId, e);
      }
    }
    return result;
  },

  createMission: (input: {
    title: string;
    objective: string;
    context?: string;
    constraints?: string;
    acceptance?: string;
    priority?: Priority;
    tags?: string[];
    column?: MissionColumn;
    projectId?: string;
    /** When set, record agent as creator (client file path). */
    createdByAgentId?: string | null;
    createdByAgentName?: string | null;
  }) =>
    applyEngine(
      (b) => {
        const id = uid("msn");
        const agentId = input.createdByAgentId ?? null;
        const agentLabel =
          input.createdByAgentName?.trim() ||
          input.createdByAgentId?.trim() ||
          null;
        const mission: Mission = {
          id,
          projectId: input.projectId ?? DEFAULT_PROJECT_ID,
          title: input.title.trim(),
          objective: input.objective.trim(),
          context: (input.context ?? "").trim(),
          constraints: (input.constraints ?? "").trim(),
          acceptance: (input.acceptance ?? "").trim(),
          column: input.column ?? "inbox",
          priority: input.priority ?? "p2",
          tags: input.tags ?? [],
          assigneeId: null,
          claimedBy: null,
          claimedAt: null,
          lastHeartbeat: null,
          progressNote: "",
          artifacts: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        const board: BoardData = {
          ...b,
          missions: [mission, ...b.missions],
          events: [
            {
              id: uid("ev"),
              at: Date.now(),
              missionId: id,
              agentId,
              projectId: mission.projectId,
              kind: "mission_created" as const,
              message: agentLabel
                ? `Created by ${agentLabel} · ${mission.title}`
                : `Created · ${mission.title}`,
            },
            ...b.events,
          ].slice(0, 200),
        };
        return { ok: true, board, data: { mission: engine.missionSummary(mission) } };
      },
      input.createdByAgentName ?? input.createdByAgentId ?? "operator",
      input.createdByAgentId || input.createdByAgentName ? "agent" : "operator",
      "created",
    ),

  history: (missionId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = await sql`
        select * from ar_mission_history
        where mission_id = ${missionId}
        order by at asc
      `;
      return rows.map((r) => rowHistory(r as Record<string, unknown>));
    }),

  recentHistory: (limit = 100, projectId?: string | null) =>
    withLock(async () => {
      const sql = await getSql();
      const lim = Math.min(Math.max(limit, 1), 500);
      const rows = projectId
        ? await sql`
            select * from ar_mission_history
            where project_id = ${projectId}
            order by at desc
            limit ${lim}
          `
        : await sql`
            select * from ar_mission_history
            order by at desc
            limit ${lim}
          `;
      return rows.map((r) => rowHistory(r as Record<string, unknown>));
    }),

  adminSnapshot: async (
    projectId?: string | null,
    opts?: { allowedProjectIds?: string[] | null },
  ) => {
    const allBoards = !projectId || projectId === "all";
    // Tenancy: null/undefined allowedProjectIds = unrestricted (open mode / admin-all).
    // [] = signed-in user with zero readable boards — MUST return empty, not all data.
    // Non-empty = those project ids only, for a single board and for all boards.
    // BUG (2026-08-05): `allowed && allowed.length > 0` failed open on [] and leaked
    // every private board to new operators (e.g. re-registered gumbyender@gmail.com).
    // A later gap: the allow-list was applied only when scope was "all", so asking
    // for one board outside the list still returned that board's missions, and the
    // agent count was the caller's whole fleet rather than the selected board.
    const allowed = opts?.allowedProjectIds;
    // A slug is resolved once, with `where id = $ref or slug = $ref`, before
    // the allow-list (which stores ids) is consulted. An unknown ref is empty,
    // not a scan of every board.
    let resolvedId: string | null = null;
    if (!allBoards && projectId) {
      resolvedId = await durableBoard.resolveProjectId(projectId);
    }
    const scope = allBoards ? ("all" as const) : ("board" as const);
    const empty = () => {
      const byColumn: Record<string, number> = {};
      return {
        serverTime: Date.now(),
        agents: [] as Agent[],
        missions: [] as Mission[],
        events: [] as MissionEvent[],
        calls: [] as HumanCall[],
        history: [] as MissionHistoryEntry[],
        stats: {
          missions: 0,
          agents: 0,
          openCalls: 0,
          events: 0,
          history: 0,
          byColumn,
          lanes: laneCounts(byColumn),
          scope,
        },
      };
    };
    if (allBoards && allowed != null && allowed.length === 0) return empty();
    if (!allBoards && (!resolvedId || (allowed != null && !allowed.includes(resolvedId)))) {
      return empty();
    }

    let missions: Mission[] = [];
    let events: MissionEvent[] = [];
    let calls: HumanCall[] = [];
    let history: MissionHistoryEntry[] = [];
    // Signed-in allow-list: one query per table, scoped to those ids.
    // Open mode (allowed null) keeps the single unscoped snapshot.
    if (allowed != null) {
      const ids = allBoards ? allowed : [resolvedId!];
      const packed = await durableBoard.snapshotAllowed(ids);
      missions = packed.missions;
      events = packed.events;
      calls = packed.calls;
      history = packed.history;
    } else {
      const board = await durableBoard.snapshot(allBoards ? null : resolvedId);
      missions = board.missions;
      events = board.events;
      calls = board.calls;
      history = await durableBoard.recentHistory(150, allBoards ? null : resolvedId);
    }

    if (allowed != null) {
      // One board stays that board. The allow-list only decides whether the
      // caller may open it; it must not pull their other boards into the count.
      const scopeIds = allBoards ? allowed : [resolvedId!];
      const allow = new Set(scopeIds);
      missions = missions.filter((m) => allow.has(m.projectId));
      const mid = new Set(missions.map((m) => m.id));
      events = events.filter(
        (e) =>
          (e.projectId != null && allow.has(e.projectId)) ||
          (e.missionId != null && mid.has(e.missionId)),
      );
      calls = calls.filter(
        (c) => (c.projectId && allow.has(c.projectId)) || mid.has(c.missionId),
      );
      history = history.filter(
        (h) => (h.projectId && allow.has(h.projectId)) || mid.has(h.missionId),
      );
    }
    const seenEvents = new Set<string>();
    events = events.filter((e) => {
      if (seenEvents.has(e.id)) return false;
      seenEvents.add(e.id);
      return true;
    });
    const seenCalls = new Set<string>();
    calls = calls.filter((c) => {
      if (seenCalls.has(c.id)) return false;
      seenCalls.add(c.id);
      return true;
    });

    const missionIds = new Set(missions.map((m) => m.id));
    // One board → agents on that board only. All boards → agents on the allow-list
    // (or the whole fleet in open mode). Never another tenant, never the other board.
    let agentBoardIds: string[] | null = null;
    if (!allBoards && resolvedId) {
      agentBoardIds = [resolvedId];
    } else if (allowed != null) {
      agentBoardIds = allowed;
    }
    const fleet = await durableBoard.listFleetAgents(allowed ?? null);
    const idSet = agentBoardIds ? new Set(agentBoardIds) : null;
    const agents = fleet.filter((a) => {
      if (a.isDemo) return false;
      if (!idSet) return true;
      if ((a.boardIds ?? []).some((id) => idSet.has(id))) return true;
      return Boolean(a.currentMissionId && missionIds.has(a.currentMissionId));
    });

    const byColumn = countByColumn(missions);
    return {
      serverTime: Date.now(),
      agents,
      missions,
      events,
      calls,
      history,
      stats: {
        missions: missions.length,
        agents: agents.length,
        openCalls: calls.filter((c) => !c.resolvedAt).length,
        events: events.length,
        history: history.length,
        byColumn,
        lanes: laneCounts(byColumn),
        scope,
      },
    };
  },

  exportActive: () =>
    withLock(async () => {
      const sql = await getSql();
      const board = await loadBoard(sql);
      return engine.exportActive(board);
    }),

  reset: () =>
    withLock(async () => {
      const sql = await getSql();
      await sql`delete from ar_mission_history`;
      await sql`delete from ar_events`;
      await sql`delete from ar_calls`;
      await sql`delete from ar_missions`;
      await sql`delete from ar_agents`;
      await sql`delete from ar_meta where key = 'seeded'`;
      // keep projects table; ensure seed projects exist
      await seedIfEmpty(sql);
      return loadBoard(sql);
    }),

  ingestGitHubIssue: (input: GitHubIngestInput) =>
    withLock(async () => {
      const sql = await getSql();
      await ensureProjects(sql);
      const mapped = mapGitHubIssueToMission(input);
      const resolvedProject = await lookupProjectId(sql, mapped.projectId);
      if (!resolvedProject) {
        throw new Error(
          `Unknown project "${mapped.projectId}" — ingest refuses to create orphaned missions`,
        );
      }
      mapped.projectId = resolvedProject;
      const existing = await sql`
        select * from ar_missions where external_id = ${mapped.externalId} limit 1
      `;
      if (existing[0]) {
        const prev = rowMission(existing[0] as Record<string, unknown>);
        const next: Mission = {
          ...prev,
          title: mapped.title,
          objective: mapped.objective,
          context: mapped.context,
          constraints: mapped.constraints,
          acceptance: mapped.acceptance,
          priority: mapped.priority,
          tags: mapped.tags,
          artifacts: mapped.artifacts.length ? mapped.artifacts : prev.artifacts,
          column: mapped.closed ? "done" : prev.column === "done" && !mapped.closed ? "ready" : prev.column,
          updatedAt: Date.now(),
          source: "github",
          externalId: mapped.externalId,
          projectId: mapped.projectId || prev.projectId,
        };
        // If closed, force done with history
        const hist: MissionHistoryEntry[] = [];
        if (prev.column !== next.column) {
          hist.push(
            historyEntry({
              missionId: next.id,
              projectId: next.projectId,
              from: prev.column,
              to: next.column,
              actorKind: "system",
              actorName: "github",
              note: mapped.closed ? "issue closed" : "issue updated",
            }),
          );
        }
        await insertMission(sql, next);
        for (const h of hist) await insertHistory(sql, h);
        await insertEvent(sql, {
          id: uid("ev"),
          missionId: next.id,
          agentId: null,
          projectId: next.projectId,
          kind: "note",
          message: `GitHub sync · ${mapped.externalId}`,
          at: Date.now(),
        });
        return { created: false, mission: next };
      }

      const mission: Mission = {
        id: uid("msn"),
        projectId: mapped.projectId,
        title: mapped.title,
        objective: mapped.objective,
        context: mapped.context,
        constraints: mapped.constraints,
        acceptance: mapped.acceptance,
        column: mapped.column,
        priority: mapped.priority,
        tags: mapped.tags,
        assigneeId: null,
        claimedBy: null,
        claimedAt: null,
        lastHeartbeat: null,
        progressNote: "",
        artifacts: mapped.artifacts,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        externalId: mapped.externalId,
        source: "github",
      };
      await insertMission(sql, mission);
      await insertHistory(
        sql,
        historyEntry({
          missionId: mission.id,
          projectId: mission.projectId,
          from: null,
          to: mission.column,
          actorKind: "system",
          actorName: "github",
          note: "ingested from GitHub issue",
        }),
      );
      await insertEvent(sql, {
        id: uid("ev"),
        missionId: mission.id,
        agentId: null,
        projectId: mission.projectId,
        kind: "mission_created",
        message: `GitHub issue · ${mapped.externalId} · ${mission.title}`,
        at: Date.now(),
      });
      return { created: true, mission };
    }),

  journalMarkdown: (missionId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = await sql`select * from ar_missions where id = ${missionId} limit 1`;
      if (!rows[0]) return null;
      const mission = rowMission(rows[0] as Record<string, unknown>);
      const histRows = await sql`
        select * from ar_mission_history
        where mission_id = ${missionId}
        order by at asc
      `;
      const history = histRows.map((r) => rowHistory(r as Record<string, unknown>));
      const commentRows = await sql`
        select e.at, e.message, a.name as agent_name
        from (
          select * from ar_events where mission_id = ${missionId} and kind = 'comment'
          union all
          select * from ar_events_cold where mission_id = ${missionId} and kind = 'comment'
        ) e
        left join ar_agents a on a.id = e.agent_id
        order by e.at asc
      `;
      const comments = commentRows.map((r) => {
        const x = r as Record<string, unknown>;
        return {
          at: Number(x.at),
          author: String(x.agent_name ?? "system"),
          text: String(x.message ?? "").replace(/^[^·]*·\s*/, ""),
        };
      });
      return renderMissionJournalMarkdown(mission, history, comments);
    }),

  listApiKeys: (projectId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = await sql`
        select id, project_id, agent_id, name, key_prefix, key_suffix, key_ciphertext,
               created_at, revoked_at, last_used_at
        from ar_api_keys
        where project_id = ${projectId}
        order by created_at desc
      `;
      return rows.map((r) => {
        const x = r as Record<string, unknown>;
        const prefix = String(x.key_prefix ?? "");
        const suffix =
          x.key_suffix != null && String(x.key_suffix).trim()
            ? String(x.key_suffix).trim()
            : prefix.slice(-6);
        return {
          id: String(x.id),
          projectId: String(x.project_id),
          agentId: x.agent_id != null ? String(x.agent_id) : null,
          name: String(x.name ?? ""),
          keyPrefix: prefix,
          keySuffix: suffix.slice(-6),
          revealable: Boolean(x.key_ciphertext),
          createdAt: ms(x.created_at) ?? Date.now(),
          revokedAt: ms(x.revoked_at),
          lastUsedAt: ms(x.last_used_at),
        };
      });
    }),

  listAgentApiKeys: (agentId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = await sql`
        select id, project_id, agent_id, name, key_prefix, key_suffix, key_ciphertext,
               created_at, revoked_at, last_used_at
        from ar_api_keys
        where agent_id = ${agentId}
        order by created_at desc
      `;
      return rows.map((r) => {
        const x = r as Record<string, unknown>;
        const prefix = String(x.key_prefix ?? "");
        const suffix =
          x.key_suffix != null && String(x.key_suffix).trim()
            ? String(x.key_suffix).trim()
            : prefix.slice(-6);
        return {
          id: String(x.id),
          projectId: String(x.project_id),
          agentId: x.agent_id != null ? String(x.agent_id) : null,
          name: String(x.name ?? ""),
          keyPrefix: prefix,
          keySuffix: suffix.slice(-6),
          revealable: Boolean(x.key_ciphertext) && !ms(x.revoked_at),
          createdAt: ms(x.created_at) ?? Date.now(),
          revokedAt: ms(x.revoked_at),
          lastUsedAt: ms(x.last_used_at),
        };
      });
    }),

  revealApiKey: (keyId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = (await sql`
        select id, project_id, agent_id, name, key_prefix, key_suffix, key_ciphertext, revoked_at
        from ar_api_keys
        where id = ${keyId}
        limit 1
      `) as Record<string, unknown>[];
      if (!rows[0]) return null;
      const x = rows[0];
      if (ms(x.revoked_at)) {
        return { ok: false as const, error: "key_revoked" };
      }
      const sealed =
        x.key_ciphertext != null ? String(x.key_ciphertext) : "";
      const secret = unsealApiKeySecret(sealed);
      if (!secret) {
        return {
          ok: false as const,
          error: "not_revealable",
          keyPrefix: String(x.key_prefix ?? ""),
          keySuffix: String(x.key_suffix ?? "").slice(-6) || String(x.key_prefix ?? "").slice(-6),
        };
      }
      return {
        ok: true as const,
        id: String(x.id),
        projectId: String(x.project_id),
        agentId: x.agent_id != null ? String(x.agent_id) : null,
        name: String(x.name ?? ""),
        keyPrefix: String(x.key_prefix ?? ""),
        keySuffix: String(x.key_suffix ?? "").slice(-6),
        secret,
      };
    }),

  createApiKey: (input: { projectId: string; agentId?: string | null; name?: string }) =>
    withLock(async () => {
      const sql = await getSql();
      const mat = createApiKeyMaterial({
        id: uid("key"),
        projectId: input.projectId,
        agentId: input.agentId,
        name: input.name,
      });
      const ciphertext = sealApiKeySecret(mat.secret);
      await sql`
        insert into ar_api_keys (
          id, project_id, agent_id, name, key_prefix, key_suffix, key_hash, key_ciphertext, created_at
        )
        values (
          ${mat.id}, ${mat.projectId}, ${mat.agentId}, ${mat.name},
          ${mat.prefix}, ${mat.suffix}, ${mat.hash}, ${ciphertext}, ${ts(mat.createdAt)}
        )
      `;
      if (mat.agentId) {
        await ensureBoardAgent(sql, mat.projectId, mat.agentId);
      }
      return {
        id: mat.id,
        projectId: mat.projectId,
        agentId: mat.agentId,
        name: mat.name,
        keyPrefix: mat.prefix,
        keySuffix: mat.suffix,
        revealable: true,
        createdAt: mat.createdAt,
        revokedAt: null as number | null,
        lastUsedAt: null as number | null,
        secret: mat.secret,
      };
    }),

  revokeApiKey: (keyId: string) =>
    withLock(async () => {
      const sql = await getSql();
      await sql`
        update ar_api_keys set revoked_at = now() where id = ${keyId} and revoked_at is null
      `;
      return true;
    }),

  verifyPresentedApiKey: (secret: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = await sql`
        select id, project_id, agent_id, key_hash, revoked_at from ar_api_keys
      `;
      const candidates = rows.map((r) => {
        const x = r as Record<string, unknown>;
        return {
          id: String(x.id),
          projectId: String(x.project_id),
          agentId: x.agent_id != null ? String(x.agent_id) : null,
          keyHash: String(x.key_hash),
          revokedAt: ms(x.revoked_at),
        };
      });
      const hit = verifyApiKeyAgainstHashes(secret, candidates);
      if (hit) {
        await sql`update ar_api_keys set last_used_at = now() where id = ${hit.id}`;
      }
      return hit;
    }),

  getOperatorPrefs: (userId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = (await sql`
        select * from ar_operator_prefs where user_id = ${userId} limit 1
      `) as Record<string, unknown>[];
      if (!rows[0]) {
        return { userId, theme: null as string | null, prefs: {} as Record<string, unknown> };
      }
      const x = rows[0];
      const prefs =
        x.prefs && typeof x.prefs === "object" && !Array.isArray(x.prefs)
          ? (x.prefs as Record<string, unknown>)
          : {};
      return {
        userId,
        theme: x.theme != null ? String(x.theme) : null,
        prefs,
      };
    }),

  setOperatorPrefs: (
    userId: string,
    patch: { theme?: string | null; prefs?: Record<string, unknown> },
  ) =>
    withLock(async () => {
      const sql = await getSql();
      const cur = (await sql`
        select * from ar_operator_prefs where user_id = ${userId} limit 1
      `) as Record<string, unknown>[];
      const prev = cur[0] ?? {};
      const theme =
        patch.theme !== undefined
          ? patch.theme
          : prev.theme != null
            ? String(prev.theme)
            : null;
      const prevPrefs =
        prev.prefs && typeof prev.prefs === "object" && !Array.isArray(prev.prefs)
          ? (prev.prefs as Record<string, unknown>)
          : {};
      const prefs = patch.prefs ? { ...prevPrefs, ...patch.prefs } : prevPrefs;
      const prefsJson = JSON.stringify(prefs);
      await sql`
        insert into ar_operator_prefs (user_id, theme, prefs, updated_at)
        values (${userId}, ${theme}, ${prefsJson}::jsonb, now())
        on conflict (user_id) do update set
          theme = excluded.theme,
          prefs = excluded.prefs,
          updated_at = now()
      `;
      return { userId, theme, prefs };
    }),

  getProjectSettings: (projectId: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = await sql`
        select * from ar_project_settings where project_id = ${projectId} limit 1
      `;
      if (!rows[0]) {
        return {
          projectId,
          githubWebhookSecret: null as string | null,
          githubRepo: null as string | null,
          replyWebhookUrl: null as string | null,
          hasGithubSecret: false,
        };
      }
      const x = rows[0] as Record<string, unknown>;
      const secret = x.github_webhook_secret != null ? String(x.github_webhook_secret) : null;
      return {
        projectId,
        githubWebhookSecret: secret,
        githubRepo: x.github_repo != null ? String(x.github_repo) : null,
        replyWebhookUrl: x.reply_webhook_url != null ? String(x.reply_webhook_url) : null,
        hasGithubSecret: Boolean(secret),
      };
    }),

  updateProjectSettings: (
    projectId: string,
    patch: {
      githubWebhookSecret?: string | null;
      githubRepo?: string | null;
      replyWebhookUrl?: string | null;
    },
  ) =>
    withLock(async () => {
      const sql = await getSql();
      const cur = await sql`select * from ar_project_settings where project_id = ${projectId} limit 1`;
      const prev = (cur[0] as Record<string, unknown> | undefined) ?? {};
      const secret =
        patch.githubWebhookSecret !== undefined
          ? patch.githubWebhookSecret
          : prev.github_webhook_secret != null
            ? String(prev.github_webhook_secret)
            : null;
      const repo =
        patch.githubRepo !== undefined
          ? patch.githubRepo
          : prev.github_repo != null
            ? String(prev.github_repo)
            : null;
      const hook =
        patch.replyWebhookUrl !== undefined
          ? patch.replyWebhookUrl
          : prev.reply_webhook_url != null
            ? String(prev.reply_webhook_url)
            : null;
      await sql`
        insert into ar_project_settings (project_id, github_webhook_secret, github_repo, reply_webhook_url, updated_at)
        values (${projectId}, ${secret}, ${repo}, ${hook}, now())
        on conflict (project_id) do update set
          github_webhook_secret = excluded.github_webhook_secret,
          github_repo = excluded.github_repo,
          reply_webhook_url = excluded.reply_webhook_url,
          updated_at = now()
      `;
      return {
        projectId,
        githubWebhookSecret: secret,
        githubRepo: repo,
        replyWebhookUrl: hook,
        hasGithubSecret: Boolean(secret),
      };
    }),

  findMissionByExternalId: (externalId: string, projectId?: string | null) =>
    withLock(async () => {
      const sql = await getSql();
      const ext = externalId.trim();
      if (!ext) return null;
      const rows = projectId
        ? ((await sql`
            select * from ar_missions
            where external_id = ${ext} and project_id = ${projectId}
            order by updated_at desc
            limit 1
          `) as Record<string, unknown>[])
        : ((await sql`
            select * from ar_missions
            where external_id = ${ext}
            order by updated_at desc
            limit 1
          `) as Record<string, unknown>[]);
      return rows[0] ? rowMission(rows[0]) : null;
    }),

  attachMissionArtifact: (missionId: string, url: string, note?: string) =>
    withLock(async () => {
      const sql = await getSql();
      const rows = await sql`select * from ar_missions where id = ${missionId} limit 1`;
      if (!rows[0]) return null;
      const m = rowMission(rows[0] as Record<string, unknown>);
      const artifacts = Array.from(new Set([...m.artifacts, url.trim()].filter(Boolean)));
      const next = { ...m, artifacts, updatedAt: Date.now() };
      await insertMission(sql, next);
      await insertEvent(sql, {
        id: uid("ev"),
        missionId,
        agentId: null,
        projectId: m.projectId,
        kind: "note",
        message: note?.trim() ? `Artifact · ${note.trim()} · ${url}` : `Artifact · ${url}`,
        at: Date.now(),
      });
      return next;
    }),

  exportHistory: (opts: {
    projectId?: string | null;
    missionId?: string | null;
    format: "json" | "csv";
    allowedProjectIds?: string[] | null;
  }) =>
    withLock(async () => {
      const sql = await getSql();
      let rows;
      if (opts.missionId) {
        rows = await sql`
          select * from ar_mission_history where mission_id = ${opts.missionId} order by at asc
        `;
      } else if (opts.projectId) {
        rows = await sql`
          select * from ar_mission_history where project_id = ${opts.projectId} order by at asc
        `;
      } else {
        rows = await sql`select * from ar_mission_history order by at asc limit 5000`;
      }
      let history = rows.map((r) => rowHistory(r as Record<string, unknown>));
      if (opts.allowedProjectIds != null) {
        const allow = new Set(opts.allowedProjectIds);
        history = history.filter((h) => h.projectId != null && allow.has(h.projectId));
      }
      if (opts.format === "csv") return { format: "csv" as const, body: historyToCsv(history), count: history.length };
      return { format: "json" as const, body: historyToJson(history), count: history.length };
    }),

  getOperatorRole: (userId: string, email?: string | null) =>
    withLock(async () => {
      const sql = await getSql();
      const byId = await sql`
        select role from ar_operator_roles where user_id = ${userId} limit 1
      `;
      if (byId[0]) {
        const r = String((byId[0] as Record<string, unknown>).role);
        if (r === "viewer" || r === "operator" || r === "admin") return r as import("./auth/roles").OperatorRole;
      }
      if (email?.trim()) {
        const byEmail = await sql`
          select role from ar_operator_roles where lower(email) = ${email.trim().toLowerCase()} limit 1
        `;
        if (byEmail[0]) {
          const r = String((byEmail[0] as Record<string, unknown>).role);
          if (r === "viewer" || r === "operator" || r === "admin") return r as import("./auth/roles").OperatorRole;
        }
      }
      return null;
    }),

  setOperatorRole: (input: {
    userId: string;
    email?: string | null;
    role: import("./auth/roles").OperatorRole;
  }) =>
    withLock(async () => {
      const sql = await getSql();
      await sql`
        insert into ar_operator_roles (user_id, email, role, updated_at)
        values (
          ${input.userId},
          ${input.email ?? null},
          ${input.role},
          now()
        )
        on conflict (user_id) do update set
          email = excluded.email,
          role = excluded.role,
          updated_at = now()
      `;
      return { userId: input.userId, email: input.email ?? null, role: input.role };
    }),

  /** reply that also dispatches webhook when configured */
  replyToCallWithWebhook: async (callId: string, replyText: string, operator = "operator") => {
    const result = await durableBoard.reply(callId, replyText, operator);
    if (!result.ok) return { result, webhook: null as null | object };
    const missionId = result.data.mission?.id ?? "";
    // Read settings without nesting locks: chain after reply released
    const meta = await withLock(async () => {
      const s = await getSql();
      const calls = await s`select * from ar_calls where id = ${callId} limit 1`;
      const callRow = calls[0] as Record<string, unknown> | undefined;
      let projectId =
        (callRow?.project_id != null ? String(callRow.project_id) : null) ??
        (result.data.mission as { projectId?: string } | null | undefined)?.projectId ??
        null;
      if (!projectId && missionId) {
        const rows = await s`select project_id from ar_missions where id = ${missionId} limit 1`;
        const r = rows[0] as Record<string, unknown> | undefined;
        projectId = r?.project_id != null ? String(r.project_id) : null;
      }
      let replyWebhookUrl: string | null = null;
      if (projectId) {
        const st = await s`select reply_webhook_url from ar_project_settings where project_id = ${projectId} limit 1`;
        const sr = st[0] as Record<string, unknown> | undefined;
        replyWebhookUrl = sr?.reply_webhook_url != null ? String(sr.reply_webhook_url) : null;
      }
      return {
        missionId: missionId || (callRow ? String(callRow.mission_id) : ""),
        projectId,
        agentId: callRow?.agent_id != null ? String(callRow.agent_id) : null,
        replyWebhookUrl,
      };
    });
    let webhook: object | null = null;
    if (meta.replyWebhookUrl) {
      const payload = buildReplyWebhookPayload({
        callId,
        missionId: meta.missionId,
        projectId: meta.projectId,
        reply: replyText,
        agentId: meta.agentId,
      });
      const dispatched = await dispatchReplyWebhook(meta.replyWebhookUrl, payload);
      webhook = { payload, dispatched };
    }
    return { result, webhook };
  },
};
