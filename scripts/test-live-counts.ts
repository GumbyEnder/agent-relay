/**
 * Live view counters follow the selected board and never another tenant.
 *
 * The board's Inbox column counts ready cards together with inbox cards.
 * Agents count only when they are on that board (membership, key, or the
 * mission they currently hold). Two accounts each get their own boards;
 * one's counts must not move when the other has work, and switching boards
 * must change the numbers.
 *
 *   npx tsx scripts/test-live-counts.ts
 */
process.env.AGENT_RELAY_HUMAN_AUTH = "1";

import { durableBoard, ensureBoardReady } from "../src/lib/board-store.server";
import { handleAgentApiRequest } from "../src/lib/agent-api.server";
import {
  countLiveAgents,
  countLiveAgentsOnBoards,
  laneCounts,
  scopeBoardIds,
} from "../src/lib/live-counts";
import { getSql } from "../src/lib/db";
import type { MissionColumn } from "../src/lib/types";

function assert(c: unknown, m: string): asserts c {
  if (!c) throw new Error(m);
}

type Body = Record<string, unknown>;
type MissionRow = { id: string; projectId: string; column: string };
type AgentRow = { id: string; name?: string; boardIds?: string[] };
type Stats = {
  missions: number;
  agents: number;
  byColumn: Record<string, number>;
  lanes: Record<string, number>;
};

async function sessionHeaders(userId: string): Promise<HeadersInit> {
  const sql = await getSql();
  const token = `tok_live_${userId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const id = `ses_live_${userId}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  await sql`
    insert into "session" (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
    values (${id}, ${token}, ${userId}, now() + interval '1 day', now(), now())
  `;
  return {
    cookie: `better-auth.session_token=${token}`,
    authorization: `Bearer ${token}`,
    origin: "http://localhost:8090",
    host: "localhost:8090",
    "sec-fetch-site": "same-origin",
  };
}

async function read(path: string, headers: HeadersInit): Promise<{ status: number; body: Body }> {
  const res = await handleAgentApiRequest(
    new Request(`http://localhost:8090/api/agent${path}`, { headers }),
  );
  const body = (await res.json()) as Body;
  return { status: res.status, body };
}

function statsOf(body: Body): Stats {
  return body.stats as Stats;
}

function missionsOf(body: Body): MissionRow[] {
  return (body.missions as MissionRow[] | undefined) ?? [];
}

function agentsOf(body: Body): AgentRow[] {
  return (body.agents as AgentRow[] | undefined) ?? [];
}

/** Inbox column on the board is ready cards plus inbox cards. */
function boardColumnCount(missions: MissionRow[], column: MissionColumn | "inbox"): number {
  if (column === "inbox") {
    return missions.filter((m) => m.column === "inbox" || m.column === "ready").length;
  }
  return missions.filter((m) => m.column === column).length;
}

async function main() {
  // Lane math the column headers use, with no database.
  const lanes = laneCounts({ inbox: 1, ready: 2, running: 4, needs_human: 1 });
  assert(lanes.inbox === 3, `inbox lane is ready+inbox, got ${lanes.inbox}`);
  assert(lanes.running === 4, "running lane is the running column");
  assert(lanes.ready === 2, "ready stays available as the claimable subset");

  // All boards is a set of boards, not "the whole fleet". The fleet also lists
  // agents that belong to no board (legacy/just registered), so an unscoped
  // count shows every agent in the account while the snapshot shows the ones
  // on the selected boards — the tile disagreed with the snapshot in QA of #627.
  const fleetModel = [
    { status: "idle", boardIds: ["b1"] },
    ...Array.from({ length: 6 }, () => ({
      status: "idle",
      boardIds: [] as string[],
    })),
    { isDemo: true, boardIds: ["b1"] },
  ];
  const catalogModel = [{ id: "b1", slug: "one" }];
  const scopeModel = scopeBoardIds(catalogModel, null);
  assert(scopeModel.includes("b1") && scopeModel.includes("one"), "all-boards scope carries id and slug");
  assert(
    countLiveAgentsOnBoards(fleetModel, scopeModel) === 1,
    "all-boards tile counts the agent on the board, not the six with none",
  );
  assert(
    countLiveAgents(fleetModel, { projectIds: null }) === 7,
    "the unscoped fleet count is what the tile used to show (7 agents, 1 on a board)",
  );
  assert(
    countLiveAgentsOnBoards(fleetModel, []) === 0,
    "an empty catalog counts zero, never the whole fleet",
  );
  assert(
    countLiveAgentsOnBoards(
      [{ status: "idle", boardIds: [], currentMissionId: "m1" }],
      scopeModel,
      new Set(["m1"]),
    ) === 1,
    "an agent holding a mission on a visible board still counts",
  );

  await ensureBoardReady();
  const stamp = Date.now().toString(36);
  const userA = await durableBoard.adminCreateUser({
    email: `live-a-${stamp}@example.test`,
    password: "testpass-99",
    name: "Live A",
    role: "operator",
  });
  const userB = await durableBoard.adminCreateUser({
    email: `live-b-${stamp}@example.test`,
    password: "testpass-99",
    name: "Live B",
    role: "operator",
  });

  const boardA1 = await durableBoard.createProject({
    name: `Live A1 ${stamp}`,
    slug: `live-a1-${stamp}`,
    ownerUserId: userA.id,
  });
  const boardA2 = await durableBoard.createProject({
    name: `Live A2 ${stamp}`,
    slug: `live-a2-${stamp}`,
    ownerUserId: userA.id,
  });
  const boardB = await durableBoard.createProject({
    name: `Live B ${stamp}`,
    slug: `live-b-${stamp}`,
    ownerUserId: userB.id,
  });

  async function seed(projectId: string, column: MissionColumn, title: string) {
    const made = await durableBoard.createMission({
      title,
      objective: title,
      projectId,
      column,
    });
    assert(made.ok, `create ${title}`);
  }

  await seed(boardA1.id, "ready", `a1-ready-1-${stamp}`);
  await seed(boardA1.id, "ready", `a1-ready-2-${stamp}`);
  await seed(boardA1.id, "inbox", `a1-inbox-${stamp}`);
  await seed(boardA1.id, "running", `a1-running-${stamp}`);
  await seed(boardA1.id, "needs_human", `a1-human-${stamp}`);
  await seed(boardA2.id, "running", `a2-run-1-${stamp}`);
  await seed(boardA2.id, "running", `a2-run-2-${stamp}`);
  await seed(boardA2.id, "running", `a2-run-3-${stamp}`);
  await seed(boardB.id, "ready", `b-ready-1-${stamp}`);
  await seed(boardB.id, "ready", `b-ready-2-${stamp}`);
  await seed(boardB.id, "ready", `b-ready-3-${stamp}`);
  await seed(boardB.id, "ready", `b-ready-4-${stamp}`);

  const alpha = await durableBoard.registerAgent({
    name: `live-alpha-${stamp}`,
    harness: "custom",
    role: "client",
    projectId: boardA1.id,
  });
  const beta = await durableBoard.registerAgent({
    name: `live-beta-${stamp}`,
    harness: "custom",
    role: "client",
    projectId: boardA2.id,
  });
  const foreign = await durableBoard.registerAgent({
    name: `live-foreign-${stamp}`,
    harness: "custom",
    role: "client",
    projectId: boardB.id,
  });
  assert(alpha.ok && beta.ok && foreign.ok, "agents registered on their own boards");
  // Legacy / just-registered agents can have no board at all. They belong to
  // the fleet, not to any board's count.
  const orphan = await durableBoard.registerAgent({
    name: `live-orphan-${stamp}`,
    harness: "custom",
    role: "client",
  });
  assert(orphan.ok, "an agent with no board still registers");

  const headersA = await sessionHeaders(userA.id);
  const headersB = await sessionHeaders(userB.id);

  const a1 = await read(`/admin?project=${encodeURIComponent(boardA1.id)}`, headersA);
  assert(a1.status === 200 && a1.body.ok === true, `A admin A1 → 200, got ${a1.status}`);
  const a1Stats = statsOf(a1.body);
  const a1Missions = missionsOf(a1.body);
  assert(a1Missions.every((m) => m.projectId === boardA1.id), "A1 snapshot is only board A1");
  assert(a1Stats.byColumn.ready === 2, `A1 ready ${a1Stats.byColumn.ready}`);
  assert(a1Stats.byColumn.inbox === 1, `A1 inbox ${a1Stats.byColumn.inbox}`);
  assert(a1Stats.byColumn.running === 1, `A1 running ${a1Stats.byColumn.running}`);
  assert(a1Stats.byColumn.needs_human === 1, `A1 needs_human ${a1Stats.byColumn.needs_human}`);
  assert(a1Stats.lanes.inbox === 3, `A1 inbox lane matches the board column, got ${a1Stats.lanes.inbox}`);
  assert(a1Stats.lanes.running === 1, `A1 running lane ${a1Stats.lanes.running}`);
  assert(a1Stats.missions === 5, `A1 mission total ${a1Stats.missions}`);

  const boardView = await read(`/board?project=${encodeURIComponent(boardA1.id)}`, headersA);
  assert(boardView.status === 200, `A board A1 → 200, got ${boardView.status}`);
  const shown = missionsOf(boardView.body);
  assert(
    a1Stats.lanes.inbox === boardColumnCount(shown, "inbox"),
    "admin inbox lane matches the board Inbox column",
  );
  assert(
    a1Stats.lanes.running === boardColumnCount(shown, "running"),
    "admin running lane matches the board Running column",
  );
  assert(
    a1Stats.byColumn.needs_human === boardColumnCount(shown, "needs_human"),
    "needs_human matches the board column",
  );

  const a1Agents = agentsOf(a1.body);
  assert(
    a1Agents.some((a) => a.id === alpha.data.agent.id),
    "A1 counts the agent registered on A1",
  );
  assert(
    !a1Agents.some((a) => a.id === beta.data.agent.id),
    "A1 does not count the agent on A's other board",
  );
  assert(
    !a1Agents.some((a) => a.id === foreign.data.agent.id),
    "A1 does not count B's agent",
  );
  assert(a1Stats.agents === a1Agents.length && a1Stats.agents >= 1, "agent counter matches the list");

  const a2 = await read(`/admin?project=${encodeURIComponent(boardA2.id)}`, headersA);
  assert(a2.status === 200, `A admin A2 → 200, got ${a2.status}`);
  const a2Stats = statsOf(a2.body);
  assert(a2Stats.byColumn.running === 3, `switching to A2 shows 3 running, got ${a2Stats.byColumn.running}`);
  assert((a2Stats.byColumn.ready ?? 0) === 0, "A2 has no ready cards");
  assert(a2Stats.lanes.inbox === 0, "A2 inbox lane is empty");
  assert(
    agentsOf(a2.body).some((a) => a.id === beta.data.agent.id),
    "A2 counts beta",
  );
  assert(
    !agentsOf(a2.body).some((a) => a.id === alpha.data.agent.id),
    "A2 does not keep alpha from the previous board",
  );
  assert(
    missionsOf(a2.body).every((m) => m.projectId === boardA2.id),
    "A2 missions are only A2",
  );

  const all = await read("/admin?project=all", headersA);
  assert(all.status === 200, `A admin all → 200, got ${all.status}`);
  const allMissions = missionsOf(all.body);
  assert(
    allMissions.every((m) => m.projectId === boardA1.id || m.projectId === boardA2.id),
    "all-boards for A is only A's boards",
  );
  assert(
    !allMissions.some((m) => m.projectId === boardB.id),
    "all-boards for A excludes B's missions",
  );
  const allAgents = agentsOf(all.body);
  assert(
    allAgents.some((a) => a.id === alpha.data.agent.id) &&
      allAgents.some((a) => a.id === beta.data.agent.id),
    "all-boards lists both of A's agents",
  );
  assert(
    !allAgents.some((a) => a.id === foreign.data.agent.id),
    "all-boards excludes B's agent",
  );
  assert(statsOf(all.body).lanes.running === 4, "all-boards running is A1+A2");
  assert(statsOf(all.body).lanes.inbox === 3, "all-boards inbox lane is only A1's");

  // The Live tile must agree with the snapshot it sits next to, even though the
  // board store's fleet also holds agents that belong to no board.
  const catalog = [
    { id: boardA1.id, slug: boardA1.slug },
    { id: boardA2.id, slug: boardA2.slug },
  ];
  const fleet = await durableBoard.listFleetAgents([boardA1.id, boardA2.id]);
  const tileIds = scopeBoardIds(catalog, null);
  const tileMissions = new Set(allMissions.map((m) => m.id));
  const tileCount = countLiveAgentsOnBoards(fleet, tileIds, tileMissions);
  assert(
    tileCount === allAgents.length,
    `all-boards tile ${tileCount} must equal the snapshot's ${allAgents.length} agents`,
  );
  assert(
    fleet.some((a) => a.id === orphan.data.agent.id),
    "the fleet still lists the agent with no board (the Agents tab needs it)",
  );
  assert(
    countLiveAgents(fleet, { projectIds: null, missionIds: tileMissions }) === tileCount + 1,
    "the unscoped fleet count is one higher — the extra is the agent with no board",
  );
  assert(countLiveAgentsOnBoards(fleet, []) === 0, "an empty board catalog counts no agents");

  const denied = await read(`/admin?project=${encodeURIComponent(boardB.id)}`, headersA);
  assert(denied.status === 404, `A asking for B's board is 404, got ${denied.status}`);

  const asB = await read("/admin?project=all", headersB);
  assert(asB.status === 200, `B admin → 200, got ${asB.status}`);
  const bMissions = missionsOf(asB.body);
  assert(
    bMissions.every((m) => m.projectId === boardB.id),
    "B sees only B's missions",
  );
  assert(statsOf(asB.body).byColumn.ready === 4, `B ready is 4, got ${statsOf(asB.body).byColumn.ready}`);
  assert(
    agentsOf(asB.body).some((a) => a.id === foreign.data.agent.id),
    "B counts their own agent",
  );
  assert(
    !agentsOf(asB.body).some((a) => a.id === alpha.data.agent.id || a.id === beta.data.agent.id),
    "B does not count A's agents",
  );

  const leaked = await durableBoard.adminSnapshot(boardB.id, {
    allowedProjectIds: [boardA1.id],
  });
  assert(leaked.missions.length === 0, "a board outside the allow-list contributes no missions");
  assert(
    !leaked.agents.some((a) => a.id === foreign.data.agent.id),
    "a board outside the allow-list contributes no agents",
  );
  assert(leaked.stats.lanes.inbox === 0 && leaked.stats.lanes.ready === 0, "denied board counts stay 0");

  const closed = await durableBoard.adminSnapshot("all", { allowedProjectIds: [] });
  assert(closed.missions.length === 0 && closed.agents.length === 0, "empty allow-list stays empty");
  assert(
    !closed.missions.some((m) => m.projectId === boardB.id || m.projectId === boardA1.id),
    "empty allow-list does not fail open",
  );

  // A slug in the request, ids in the allow-list.
  const bySlug = await durableBoard.adminSnapshot(boardA1.slug, {
    allowedProjectIds: [boardA1.id, boardA2.id],
  });
  assert(
    bySlug.missions.length === 5 && bySlug.missions.every((m) => m.projectId === boardA1.id),
    "slug request resolves to A1 only",
  );
  assert(bySlug.stats.lanes.inbox === 3 && bySlug.stats.byColumn.running === 1, "slug request keeps A1's counts");
  assert(
    bySlug.agents.some((a) => a.id === alpha.data.agent.id) &&
      !bySlug.agents.some((a) => a.id === beta.data.agent.id || a.id === foreign.data.agent.id),
    "slug request counts only A1's agent",
  );
  const foreignBySlug = await durableBoard.adminSnapshot(boardB.slug, {
    allowedProjectIds: [boardA1.id, boardA2.id],
  });
  assert(
    foreignBySlug.missions.length === 0 &&
      !foreignBySlug.agents.some((a) => a.id === foreign.data.agent.id),
    "another account's slug is not resolved into this allow-list",
  );
  const httpSlug = await read(`/admin?project=${encodeURIComponent(boardA1.slug)}`, headersA);
  assert(httpSlug.status === 200, `A admin by slug → 200, got ${httpSlug.status}`);
  assert(
    missionsOf(httpSlug.body).every((m) => m.projectId === boardA1.id) &&
      statsOf(httpSlug.body).lanes.inbox === 3,
    "HTTP slug request is A1's counts",
  );
  const httpForeignSlug = await read(`/admin?project=${encodeURIComponent(boardB.slug)}`, headersA);
  assert(httpForeignSlug.status === 404, `A admin by B's slug is 404, got ${httpForeignSlug.status}`);

  // Unknown board must not quietly skip membership.
  const missingName = `live-missing-${stamp}`;
  const missingBoard = `missing-board-${stamp}`;
  const bad = await durableBoard.registerAgent({
    name: missingName,
    harness: "custom",
    role: "client",
    projectId: missingBoard,
  });
  assert(bad.ok === false, "registering onto an unknown board is an error");
  if (!bad.ok) {
    assert(bad.status === 404, `unknown board status ${bad.status}`);
    assert(/unknown board/i.test(bad.error), bad.error);
  }
  const sql = await getSql();
  const created = await sql`select id from ar_agents where name = ${missingName}`;
  assert(created.length === 0, "unknown board did not create the agent");
  const httpBad = await handleAgentApiRequest(
    new Request("http://localhost:8090/api/agent/agents", {
      method: "POST",
      headers: { ...headersA, "content-type": "application/json" },
      body: JSON.stringify({
        name: `live-missing-http-${stamp}`,
        harness: "custom",
        role: "client",
        project: missingBoard,
        issueKey: false,
      }),
    }),
  );
  const httpBadBody = (await httpBad.json()) as Body;
  assert(httpBad.status === 404, `POST /agents unknown board → 404, got ${httpBad.status} ${JSON.stringify(httpBadBody)}`);
  assert(
    typeof httpBadBody.error === "string" && /unknown board/i.test(httpBadBody.error),
    `response should name the unknown board, got ${JSON.stringify(httpBadBody)}`,
  );

  // 50 boards, one allow-list read. Before this change the same machine took 88ms
  // (one snapshot per board, plus a full project-table read on the agent fleet).
  const manyOwner = `live-many-${stamp}`;
  const manyIds: string[] = [];
  for (let i = 0; i < 50; i++) {
    const b = await durableBoard.createProject({
      name: `Many ${i} ${stamp}`,
      slug: `many-${i}-${stamp}`,
      ownerUserId: manyOwner,
    });
    manyIds.push(b.id);
    await seed(b.id, "ready", `many-${i}-${stamp}`);
  }
  const t0 = Date.now();
  const many = await durableBoard.adminSnapshot("all", { allowedProjectIds: manyIds });
  const ms = Date.now() - t0;
  assert(many.stats.missions === 50, `50-board snapshot missions ${many.stats.missions}`);
  assert(
    many.missions.every((m) => manyIds.includes(m.projectId)),
    "50-board snapshot stays inside that allow-list",
  );
  assert(!many.missions.some((m) => m.projectId === boardB.id), "50-board snapshot excludes the other account");
  assert(ms < 2000, `50-board snapshot took ${ms}ms`);
  console.log(`✓ 50-board snapshot ${ms}ms (before: 88ms, one snapshot per board)`);

  console.log("✓ live counters match the selected board and stay inside the account");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
