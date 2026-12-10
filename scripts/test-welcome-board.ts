/**
 * #222 — a new account opens on a board with work on it.
 *
 * The funnel that filed this: 10 signups, 3 ever created a board, three real
 * users created zero boards and zero missions. Nothing created a board for a
 * person; `ar_projects` rows came only from the New board button or the shared
 * demo seed (owner_user_id NULL), so a new account had to invent a project
 * before the product could do anything at all.
 *
 * This drives `ensureWelcomeBoard` against in-memory PGlite and checks the three
 * things that make it safe to call on every page load:
 *
 *   · a brand-new account gets exactly one board with three missions on it;
 *   · calling it again changes nothing (no second board, no extra missions);
 *   · an account that already owns a board is left completely alone.
 *
 * It also pins the connect snippet and the two wiring points, because the whole
 * point of the seed is that the person is shown how to put an agent on it.
 *
 * Run: `npx tsx scripts/test-welcome-board.ts` (wired into `test:ci`).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ensureBoardReady, boardOps } from "../src/lib/board-server";
import { getSql } from "../src/lib/db";
import { connectSnippet, ensureWelcomeBoard, welcomeBoardId, WELCOME_MISSIONS } from "../src/lib/welcomeBoard.server";

let passed = 0;
function check(ok: boolean, what: string) {
  if (!ok) throw new assert.AssertionError({ message: "FAIL " + what });
  passed += 1;
  console.log("  ok   " + what);
}

await ensureBoardReady();
const sql = await getSql();

const missionsIn = async (projectId: string) => {
  const rows = (await sql`
    select id, title, column_id, tags from ar_missions where project_id = ${projectId}
  `) as Array<{ id: string; title: string; column_id: string; tags: unknown }>;
  return rows;
};
const boardRow = async (projectId: string) => {
  const rows = (await sql`
    select id, name, slug, owner_user_id, archived_at from ar_projects where id = ${projectId} limit 1
  `) as Array<{ id: string; name: string; slug: string; owner_user_id: string | null; archived_at: string | null }>;
  return rows[0] ?? null;
};

// ── a brand-new account ───────────────────────────────────────────────────
const fresh = `user_fresh_${Date.now()}`;
const first = await ensureWelcomeBoard(fresh);
check(first.created === true, "a new account gets a board");
check(first.seeded === WELCOME_MISSIONS.length, `and ${WELCOME_MISSIONS.length} missions are seeded`);
check(first.projectId === welcomeBoardId(fresh), "the board id is derived from the account (stable, not random)");

const board = await boardRow(first.projectId);
check(board !== null, "the board row exists");
check(board!.owner_user_id === fresh, "and the account owns it");
check(board!.name === "My board", "with a name that is not a guess about the person");
check(board!.archived_at === null, "and it is not archived");

const seeded = await missionsIn(first.projectId);
check(seeded.length === 3, `three missions on the board (got ${seeded.length})`);
check(seeded.every((m) => m.column_id === "ready"), "all three sit in Ready, so the board is not empty of work");
check(seeded.every((m) => String(m.tags ?? "").includes("welcome")), "and they are tagged welcome, so they are identifiable later");
check(seeded.some((m) => /fence/i.test(m.title)), "the first job is the fence story the product is built around, not hello-world");

// ── the same account again: a no-op ───────────────────────────────────────
const again = await ensureWelcomeBoard(fresh);
check(again.created === false, "a second visit does not create a second board");
check(again.projectId === first.projectId, "it returns the same board");
check(again.seeded === 0, "and seeds nothing");
const afterSecond = await missionsIn(first.projectId);
check(afterSecond.length === 3, `still three missions, not six (got ${afterSecond.length})`);

// ── a second account gets its own ─────────────────────────────────────────
const other = `user_other_${Date.now()}`;
const second = await ensureWelcomeBoard(other);
check(second.created === true, "another account gets its own board");
check(second.projectId !== first.projectId, "with a different id");
check((await missionsIn(second.projectId)).length === 3, "and its own three missions");
check((await missionsIn(first.projectId)).length === 3, "the first account's board is untouched");

// ── an account that already has a board is left alone ────────────────────
const established = `user_established_${Date.now()}`;
const mine = await boardOps.createProject({ name: "Carpentry", ownerUserId: established, description: "mine" });
const untouched = await ensureWelcomeBoard(established);
check(untouched.created === false, "an account that owns a board is not given a second one");
check(untouched.projectId === mine.id, "the existing board is the answer");
check(untouched.seeded === 0, "and nothing is seeded into it");
const mineRow = await boardRow(mine.id);
check(mineRow!.name === "Carpentry", "its name is unchanged, not overwritten with the welcome name");
check((await missionsIn(mine.id)).length === 0, "and no demo missions were pushed onto a real board");

// ── two accounts must never share a board id ─────────────────────────────
// The first version kept 16 alphanumerics of the user id, so these pairs —
// which differ only in punctuation — produced the same board.
check(
  welcomeBoardId("7d444840-9dc0-11d1-b245-5ffdce74fad2") !==
    welcomeBoardId("7d4448409dc011d1b2455ffdce74fad2"),
  "a UUID and its hyphen-stripped twin are not the same board",
);
check(
  welcomeBoardId("a.b@example.com") !== welcomeBoardId("ab@example.com"),
  "two addresses that differ only in punctuation are not the same board",
);
check(welcomeBoardId(fresh) === welcomeBoardId(fresh), "the id is still stable across calls");
check(
  /^board_welcome_[A-Za-z0-9_-]+$/.test(welcomeBoardId("nasty/id with spaces:and@stuff")),
  "an id that is not url-safe is hashed, not stripped into a shorter one",
);

// ── an id already held by another account is never reused ────────────────
// Simulates the legacy collision: the deterministic id already exists and
// belongs to a different account. The seed must not read `on conflict do
// nothing` as success and write its three missions onto that board.
const victim = `user_legacy_${Date.now()}`;
const squatter = `user_squatter_${Date.now()}`;
const heldId = welcomeBoardId(victim);
await sql`
  insert into ar_projects (id, name, slug, description, owner_user_id, created_at, updated_at)
  values (${heldId}, ${"Squatter's board"}, ${`squatter-${Date.now()}`}, ${""}, ${squatter}, now(), now())
`;
const healed = await ensureWelcomeBoard(victim);
check(healed.created === true, "an account whose id is held still gets a board");
check(healed.projectId !== heldId, "but not the id another account already holds");
const own = await boardRow(healed.projectId);
check(own !== null && own.owner_user_id === victim, "the board it gets is owned by the account");
check(own!.name === "My board", "and named for the visit, not the squatter's name");
check((await missionsIn(heldId)).length === 0, "no welcome missions were written onto the held board");
check((await boardRow(heldId))!.name === "Squatter's board", "the held board is unmodified");
check((await missionsIn(healed.projectId)).length === 3, "its own board still has the three missions");

// ── the connect snippet ───────────────────────────────────────────────────
const snippet = connectSnippet("https://devboards.example", first.projectId);
check(snippet.includes(first.projectId), "the snippet names the real board id, not a placeholder board");
check(/\/api\/agent\/agents/.test(snippet), "step 1 registers an agent");
check(/column=ready/.test(snippet), "step 2 reads the ready column");
check(/\/claim/.test(snippet) && /\/deliver/.test(snippet), "and it ends in claim + deliver");
check(!/ark_[A-Za-z0-9]{8,}/.test(snippet), "no real key in the snippet — only the ark_... placeholder");
check(snippet.includes("https://devboards.example/api/agent"), "the origin is the caller's, so the copy works on any deployment");

// ── the origin the route actually returns ────────────────────────────────
// Railway terminates TLS at the proxy, so `new URL(req.url).origin` is
// `http://app.devboards.ai` on real traffic and the snippet told every agent to
// call http. The route must build the origin from x-forwarded-proto/host.
const { handleAgentApiRequest } = await import("../src/lib/agent-api.server");
const connectRes = await handleAgentApiRequest(
  new Request(
    `http://app.devboards.ai/api/agent/connect?board=${encodeURIComponent(first.projectId)}`,
    { headers: { "x-forwarded-proto": "https", "x-forwarded-host": "app.devboards.ai" } },
  ),
);
const connectBody = (await connectRes.json()) as { ok?: boolean; boardId?: string; snippet?: string };
check(connectRes.status === 200 && typeof connectBody.snippet === "string", "GET /connect answers the caller");
check(connectBody.boardId === first.projectId, "and names the real board id");
check(!/http:\/\//.test(connectBody.snippet!), "no http:// URL is ever handed to an agent");
check(
  connectBody.snippet!.includes("https://app.devboards.ai/api/agent"),
  "the origin is the forwarded https one, not the proxy's http",
);
const openapiRes = await handleAgentApiRequest(
  new Request("http://app.devboards.ai/api/agent/openapi.json", {
    headers: { "x-forwarded-proto": "https", "x-forwarded-host": "app.devboards.ai" },
  }),
);
const openapiBody = (await openapiRes.json()) as { servers?: Array<{ url?: string }> };
check(
  openapiBody.servers?.[0]?.url === "https://app.devboards.ai",
  "openapi servers[0] is https too",
);

// ── wiring: the list seeds, the route serves the snippet ─────────────────
const source = readFileSync(new URL("../src/lib/agent-api.server.ts", import.meta.url), "utf8");
check(/await ensureWelcomeBoard\(ctx\.user\.id\);/.test(source), "GET /boards seeds the welcome board for a signed-in person");
check(/if \(ctx\.authRequired && ctx\.user && ctx\.role !== "admin"\) \{/.test(source), "but never for an admin opening other people's boards");
check(/parts\[0\] === "connect" && req\.method === "GET"/.test(source), "GET /connect exists");
check(/project\.ownerUserId !== ctx\.user\.id && ctx\.role !== "admin"/.test(source), "and refuses a board that belongs to someone else");
check(/console\.error\("\[welcome-board\] could not seed:"/.test(source), "a failed seed is logged, not thrown into the board list");

console.log(`\nALL ${passed} WELCOME-BOARD CHECKS PASSED`);
