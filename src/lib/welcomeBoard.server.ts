/**
 * The board a new account opens on (#222).
 *
 * The activation review measured the funnel: 10 signups, 3 ever created a
 * board, three real users created zero boards and zero missions. Nothing in the
 * product created a board for a person — `ar_projects` rows came from
 * `createProject` (the console's New board button) or from the shared demo seed
 * whose rows have `owner_user_id NULL`. A new account therefore landed on
 * "Shared demo board — create your own from the Boards rail" and had to invent a
 * project before anything on the product could do anything.
 *
 * This gives them one, with three missions that are worth doing, and the exact
 * commands to connect an agent to it.
 *
 * ## Idempotent by construction
 *
 * The project id is derived from the account (`board_welcome_<user>`), and the
 * insert is `on conflict (id) do nothing`. Two simultaneous first visits cannot
 * create two boards, and a rename by the owner is never overwritten on a later
 * visit.
 *
 * The missions are guarded by "this board has no missions yet" rather than by ids,
 * because `createMission` owns id generation and the board's history. That leaves
 * a narrow window: two first visits *at the same instant* could both see zero
 * missions and seed twice. The consequence is a duplicate set of demo missions on
 * one board, never data loss, and both callers are the same person loading their
 * own board twice. If it ever shows up in the wild the fix is a unique partial
 * index on (project_id, title) for the three seed titles — not a lock.
 */
import type { Sql } from "./db";
import { getSql } from "./db";
import { boardOps } from "./board-server";

/** Stable id per account: the same account can never get two welcome boards. */
export function welcomeBoardId(userId: string): string {
  const slug = userId.replace(/[^A-Za-z0-9]/g, "").toLowerCase().slice(0, 16) || "anon";
  return `board_welcome_${slug}`;
}

export function welcomeBoardSlug(userId: string): string {
  return `welcome-${welcomeBoardId(userId).replace(/^board_welcome_/, "")}`;
}

interface SeedMission {
  title: string;
  objective: string;
  acceptance: string;
}

/**
 * Three real jobs, not "hello world". They are the contractor SOW story the
 * product is built around, and each one ends in something a person can look at,
 * so the first visit demonstrates the loop rather than describing it.
 */
export const WELCOME_MISSIONS: readonly SeedMission[] = [
  {
    title: "Measure the fence run",
    objective:
      "Walk the property and record the fence line: total length, gate positions, and anything that needs removing before posts go in. Note the surface (grass, gravel, concrete) in each section.",
    acceptance: "A list of sections with a length in feet for each, and a note of what has to be cleared.",
  },
  {
    title: "Cut the quote",
    objective:
      "Turn the measurements into a one-page quote: posts, panels, concrete and labour, with a total and a validity date.",
    acceptance: "One page a customer can read, with a total and a date the price holds until.",
  },
  {
    title: "Book the install day",
    objective:
      "Pick the install date from the quote, put it in writing to the customer, and list what has to be on site that morning.",
    acceptance: "A dated message to the customer and a short on-site list.",
  },
];

export interface WelcomeBoardResult {
  created: boolean;
  projectId: string;
  seeded: number;
}

/**
 * Give an account its first board, once. Safe to call on every visit: it reads
 * one indexed row and returns.
 */
export async function ensureWelcomeBoard(
  userId: string,
  opts: { displayName?: string | null; sql?: Sql } = {},
): Promise<WelcomeBoardResult> {
  const sql = opts.sql ?? (await getSql());

  // Already owns a board? Done, and do not touch it.
  const owned = (await sql`
    select id from ar_projects
    where owner_user_id = ${userId} and archived_at is null
    order by created_at asc
    limit 1
  `) as Array<{ id: string }>;
  if (owned[0]) return { created: false, projectId: String(owned[0].id), seeded: 0 };

  const projectId = welcomeBoardId(userId);
  const slug = welcomeBoardSlug(userId);
  const firstName = (opts.displayName ?? "").trim().split(/\s+/)[0];
  const name = firstName ? `${firstName}'s board` : "My board";

  // `on conflict (id) do nothing`: a second visit must not rename a board the
  // owner has since called something else. A slug collision with an unrelated
  // project falls back to a suffixed slug rather than failing the visit.
  try {
    await sql`
      insert into ar_projects (id, name, slug, description, owner_user_id, created_at, updated_at)
      values (
        ${projectId}, ${name}, ${slug},
        ${"Your first board. Three jobs are on it — change them, or start your own."},
        ${userId}, now(), now()
      )
      on conflict (id) do nothing
    `;
  } catch {
    await sql`
      insert into ar_projects (id, name, slug, description, owner_user_id, created_at, updated_at)
      values (
        ${projectId}, ${name}, ${`${slug}-${projectId.slice(-4)}`},
        ${"Your first board. Three jobs are on it — change them, or start your own."},
        ${userId}, now(), now()
      )
      on conflict (id) do nothing
    `;
  }

  // Seed only into a board that has nothing yet — see the note at the top about
  // the window this leaves open.
  const countRows = (await sql`
    select count(*)::int as n from ar_missions where project_id = ${projectId}
  `) as Array<{ n: number | string }>;
  if (Number(countRows[0]?.n ?? 0) > 0) return { created: true, projectId, seeded: 0 };

  let seeded = 0;
  for (const m of WELCOME_MISSIONS) {
    await boardOps.createMission({
      title: m.title,
      objective: m.objective,
      acceptance: m.acceptance,
      priority: "p1",
      column: "ready",
      projectId,
      tags: ["welcome"],
    });
    seeded += 1;
  }

  return { created: true, projectId, seeded };
}

/**
 * The "connect your first agent" commands, for one board.
 *
 * These are the same three verbs the protocol documents: register the agent, claim
 * the top mission, deliver it. `key` is a placeholder until the person issues one
 * — the snippet is the instruction, not a credential.
 */
export function connectSnippet(origin: string, projectId: string): string {
  const base = origin.replace(/\/+$/, "");
  return [
    `# 1. Get this board's key: open the board, Agents → Issue key.`,
    `export ARK="ark_..."`,
    ``,
    `# 2. Register the agent on the board`,
    `curl -s -X POST "${base}/api/agent/agents" \\`,
    `  -H "authorization: Bearer $ARK" -H "content-type: application/json" \\`,
    `  -d '{"name":"forge","harness":"claude","project_id":"${projectId}"}'`,
    ``,
    `# 3. Take the top ready mission`,
    `curl -s "${base}/api/agent/missions?column=ready&limit=1&project_id=${projectId}" \\`,
    `  -H "authorization: Bearer $ARK"`,
    `curl -s -X POST "${base}/api/agent/missions/<id>/claim" \\`,
    `  -H "authorization: Bearer $ARK" -H "content-type: application/json" \\`,
    `  -d '{"agent":"forge"}'`,
    ``,
    `# 4. Deliver it`,
    `curl -s -X POST "${base}/api/agent/missions/<id>/deliver" \\`,
    `  -H "authorization: Bearer $ARK" -H "content-type: application/json" \\`,
    `  -d '{"agent":"forge","summary":"…","artifacts":["https://…"]}'`,
  ].join("\n");
}
