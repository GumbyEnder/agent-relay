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

// ── the connect snippet ───────────────────────────────────────────────────
const snippet = connectSnippet("https://devboards.example", first.projectId);
check(snippet.includes(first.projectId), "the snippet names the real board id, not a placeholder board");
check(/\/api\/agent\/agents/.test(snippet), "step 1 registers an agent");
check(/column=ready/.test(snippet), "step 2 reads the ready column");
check(/\/claim/.test(snippet) && /\/deliver/.test(snippet), "and it ends in claim + deliver");
check(!/ark_[A-Za-z0-9]{8,}/.test(snippet), "no real key in the snippet — only the ark_... placeholder");
check(snippet.includes("https://devboards.example/api/agent"), "the origin is the caller's, so the copy works on any deployment");

// ── wiring: the list seeds, the route serves the snippet ─────────────────
const source = readFileSync(new URL("../src/lib/agent-api.server.ts", import.meta.url), "utf8");
check(/await ensureWelcomeBoard\(ctx\.user\.id\);/.test(source), "GET /boards seeds the welcome board for a signed-in person");
check(/if \(ctx\.authRequired && ctx\.user && ctx\.role !== "admin"\) \{/.test(source), "but never for an admin opening other people's boards");
check(/parts\[0\] === "connect" && req\.method === "GET"/.test(source), "GET /connect exists");
check(/project\.ownerUserId !== ctx\.user\.id && ctx\.role !== "admin"/.test(source), "and refuses a board that belongs to someone else");
check(/console\.error\("\[welcome-board\] could not seed:"/.test(source), "a failed seed is logged, not thrown into the board list");

console.log(`\nALL ${passed} WELCOME-BOARD CHECKS PASSED`);
